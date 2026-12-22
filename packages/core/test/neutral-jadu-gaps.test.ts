import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  NeutralFormEngine,
  compileCrownFormula,
  convertToNeutral,
  walkNeutralFields,
  type NeutralField,
  type NeutralForm,
} from "../src";

const CORE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JADU_DIR = path.resolve(CORE_DIR, "../../corpus/vendor/jadu");
const LIBRARY_DIR = path.join(JADU_DIR, "library");

const TEXT = "7d7527893d7f786c9073e6a651a9c26181d9a661";
const HIDDEN = "204deffae05ef305ebf8d0999cffaa428e7c6e56";
const DATE = "51128cb652b0e7d12d391781cffde80d4e26ca8b";

function readTree(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[path.relative(dir, full).replaceAll("\\", "/")] = fs.readFileSync(full, "utf8");
    }
  };
  walk(dir);
  return files;
}

function allFields(form: NeutralForm): NeutralField[] {
  const fields: NeutralField[] = [];
  for (const section of form.sections) walkNeutralFields(section.fields, (field) => fields.push(field));
  return fields;
}

function field(form: NeutralForm, key: string): NeutralField {
  const found = allFields(form).find((candidate) => candidate.key === key);
  if (!found) throw new Error(`Missing field ${key} in ${form.name}`);
  return found;
}

function formulaSources(form: NeutralForm): string[] {
  const sources: string[] = [];
  for (const section of form.sections) {
    for (const value of [section.visibleWhen, section.validation]) if (value) sources.push(value);
    walkNeutralFields(section.fields, (candidate) => {
      for (const value of [candidate.visibleWhen, candidate.requiredWhen, candidate.readOnlyWhen, candidate.formula]) {
        if (value) sources.push(value);
      }
    });
  }
  for (const stage of form.flow?.stages ?? []) {
    if (stage.condition) sources.push(stage.condition);
    for (const route of stage.routes ?? []) if (route.when) sources.push(route.when);
    for (const action of stage.actions ?? []) if (action.when) sources.push(action.when);
  }
  return sources;
}

interface TestQuestion {
  name: string;
  text: string;
  guid: string;
  number?: number;
  settings?: Array<{ name: string; value: unknown }>;
}

function q(name: string, text: string, guid: string, settings: Array<{ name: string; value: unknown }> = []): TestQuestion {
  return { name, text, guid, number: 1, settings };
}

function librarySection(
  name: string,
  title: string,
  questions: TestQuestion[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    name,
    title,
    showTitle: false,
    hideInitially: false,
    triggerQuestionName: null,
    triggerQuestionSecondaryField: null,
    triggerQuestionSection: null,
    triggerOperator: null,
    triggerAnswerValue: null,
    isRepeatableQuestion: false,
    repeatableQuestionSettings: [],
    structure: JSON.stringify(questions.map((question) => ({ type: "question", name: question.name }))),
    questions,
    clauseType: null,
    data: null,
    ...extra,
  };
}

function libraryTemplate(id: number, title: string, sections: Record<string, unknown>[]): string {
  return JSON.stringify({
    id,
    isFormSpecific: true,
    version: { metadata: { id, title, instructions: "" }, sections },
  });
}

function libraryPage(id: number, templateID: number, title: string): Record<string, unknown> {
  return { id, templateID, metadata: { id, title, instructions: "" } };
}

function branchRow(
  pageID: string | number,
  goToPageID: string | number | null,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    pageID,
    questionName: null,
    sectionName: null,
    questionPageID: null,
    questionSecondaryField: null,
    logicID: null,
    ruleNumber: 1,
    conditionNumber: 1,
    conditionOptionID: null,
    conditionOperator: null,
    conditionLiteralValue: null,
    conditionLiteralValueTwo: null,
    goToPageID,
    clauseType: null,
    data: null,
    ...extra,
  };
}

function baseFiles(pages: Record<string, unknown>[], branching: Record<string, unknown>[], templates: Record<string, string>): Record<string, string> {
  const files: Record<string, string> = {
    "form.json": JSON.stringify({ title: "Jadu gap fixture", metadata: { id: "1", itemID: "1" } }),
    "structure/pages.json": JSON.stringify(pages),
    "structure/branching.json": JSON.stringify(branching),
  };
  for (const [name, content] of Object.entries(templates)) files[`page-templates/${name}`] = content;
  return files;
}

describe("Jadu converter gaps", () => {
  it("applies answer, logic and variable prefills and preserves prefill metadata", () => {
    const files = baseFiles(
      [libraryPage(10, 100, "Source Page"), libraryPage(20, 200, "Target Page")],
      [branchRow("Start", 10), branchRow(10, 20), branchRow(20, "Confirmation")],
      {
        "100-Source.json": libraryTemplate(100, "Source Page", [
          librarySection("main", "main", [
            q("qsource", "Source Answer", TEXT),
            q("qdefault", "Default Answer", TEXT, [{ name: "default_value", value: "Static Default" }]),
          ]),
        ]),
        "200-Target.json": libraryTemplate(200, "Target Page", [
          librarySection("main", "main", [
            q("qhidden_ans", "Answer Hidden", HIDDEN),
            q("qtext_ans", "Answer Text", TEXT),
            q("qhidden_logic", "Logic Hidden", HIDDEN),
            q("qtext_var", "Variable Text", TEXT),
            q("qhidden_var", "Variable Hidden", HIDDEN),
            q("qconditional", "Conditional Prefill", TEXT),
            q("qsecondary", "Secondary Target", TEXT),
            q("qunknownsource", "Unknown Source Target", TEXT),
          ]),
        ]),
      },
    );
    files["misc/logics/score.json"] = JSON.stringify({
      id: 5,
      name: "Total Score",
      type: "maths",
      formula: JSON.stringify(["1", "+", "2"]),
      decimalPlaces: null,
      inputs: [],
    });
    files["misc/prefills.json"] = JSON.stringify([
      {
        pageID: "20",
        sectionName: "main",
        questionName: "qhidden_ans",
        questionSecondaryField: "",
        sourceType: "answer",
        sourceValue: "10-main-qsource",
        sourceSecondaryField: null,
      },
      {
        pageID: "20",
        sectionName: "main",
        questionName: "qtext_ans",
        questionSecondaryField: "",
        sourceType: "answer",
        sourceValue: "10-main-qdefault",
        sourceSecondaryField: null,
      },
      {
        pageID: "20",
        sectionName: "main",
        questionName: "qhidden_logic",
        questionSecondaryField: "",
        sourceType: "logic",
        sourceValue: "5",
        sourceSecondaryField: null,
      },
      {
        pageID: "20",
        sectionName: "main",
        questionName: "qtext_var",
        questionSecondaryField: "",
        sourceType: "variable",
        sourceValue: "Jadu\\XFormsPro\\Bundle\\StandardFormComponentBundle\\VariableDefinition\\UserAccountForenameDefinition",
        sourceSecondaryField: null,
      },
      {
        pageID: "20",
        sectionName: "main",
        questionName: "qhidden_var",
        questionSecondaryField: "",
        sourceType: "variable",
        sourceValue: "a51f75f842295797c320f63e990e72bbc67368cf",
        sourceSecondaryField: null,
      },
      {
        pageID: "20",
        sectionName: "main",
        questionName: "qconditional",
        questionSecondaryField: "",
        sourceType: "answer",
        sourceValue: "10-main-qsource",
        sourceSecondaryField: null,
        clearable: true,
        condition: "answer == 'yes'",
      },
      {
        pageID: "20",
        sectionName: "main",
        questionName: "qsecondary",
        questionSecondaryField: "data_0_0",
        sourceType: "answer",
        sourceValue: "10-main-qsource",
        sourceSecondaryField: null,
      },
      {
        pageID: "20",
        sectionName: "main",
        questionName: "qunknownsource",
        questionSecondaryField: "",
        sourceType: "url",
        sourceValue: "reference",
        sourceSecondaryField: null,
      },
      {
        pageID: "20",
        sectionName: "main",
        questionName: "qmissing",
        questionSecondaryField: "",
        sourceType: "answer",
        sourceValue: "10-main-qsource",
        sourceSecondaryField: null,
      },
    ]);

    const result = convertToNeutral(files);
    expect(result.issues.map((issue) => issue.code)).toEqual([
      "jadu-prefill-secondary-field",
      "jadu-prefill-source-unsupported",
      "jadu-prefill-target-missing",
    ]);
    const form = result.form;

    expect(field(form, "qhidden_ans").formula).toBe("qsource");
    expect(field(form, "qtext_ans")).toMatchObject({ defaultValue: "Static Default" });
    expect(field(form, "qtext_ans").formula).toBeUndefined();
    expect(field(form, "qhidden_logic").formula).toBe("logic_Total_Score");
    expect(field(form, "qtext_var").formula).toBe("token('User - Forename')");
    expect(field(form, "qhidden_var").formula).toBe("token('User - Email')");

    expect(field(form, "qconditional").formula).toBeUndefined();
    expect(field(form, "qconditional").defaultValue).toBeUndefined();
    expect(field(form, "qsecondary").formula).toBeUndefined();
    expect(field(form, "qunknownsource").formula).toBeUndefined();

    const hiddenExtension = field(form, "qhidden_ans").extensions?.jadu as Record<string, unknown>;
    expect(hiddenExtension.prefills).toEqual([
      expect.objectContaining({
        targetKey: "qhidden_ans",
        sourceType: "answer",
        sourceValue: "10-main-qsource",
        sourceKey: "qsource",
        expression: "qsource",
        applied: "formula",
      }),
    ]);
    const conditionalExtension = field(form, "qconditional").extensions?.jadu as Record<string, unknown>;
    expect((conditionalExtension.prefills as Array<Record<string, unknown>>)[0]).toMatchObject({
      applied: "metadata",
      reason: "conditional",
      clearable: true,
    });

    const jaduMeta = form.metadata?.extensions?.jadu as Record<string, unknown>;
    expect(jaduMeta.prefills).toHaveLength(9);
    expect(jaduMeta.prefillResolutions).toHaveLength(9);
    expect((jaduMeta.prefillResolutions as Array<Record<string, unknown>>)[0]).toMatchObject({
      targetKey: "qhidden_ans",
      applied: "formula",
    });
    expect((jaduMeta.prefillResolutions as Array<Record<string, unknown>>)[5]).toMatchObject({
      targetKey: "qconditional",
      applied: "metadata",
      reason: "conditional",
      clearable: true,
    });

    const engine = new NeutralFormEngine(form, { tokens: { "User - Email": "user@example.test" } });
    engine.setValue("qsource", "Alice");
    expect(engine.getValue("qhidden_ans")).toBe("Alice");
    expect(engine.getValue("qhidden_logic")).toBe(3);
    expect(engine.getValue("qhidden_var")).toBe("user@example.test");
    expect(engine.getValue("qtext_ans")).toBe("Static Default");

    expect(formulaSources(form).filter((source) => compileCrownFormula(source).error)).toEqual([]);
  });

  it("translates date, day-of-week and time branch clauses and keeps channel/page clauses disabled", () => {
    const pages = [1, 2, 3, 4, 5, 6, 7, 8].map((id) => libraryPage(id, 100 + id, `Page ${id}`));
    const templates: Record<string, string> = {
      "101-Page_1.json": libraryTemplate(101, "Page 1", [
        librarySection("main", "main", [q("qdate", "Incident Date", DATE)]),
      ]),
    };
    for (let id = 2; id <= 8; id += 1) {
      templates[`${100 + id}-Page_${id}.json`] = libraryTemplate(100 + id, `Page ${id}`, [
        librarySection("main", "main", [q(`qpage${id}`, `Page ${id} answer`, TEXT)]),
      ]);
    }
    const branching = [
      branchRow("Start", 1),
      branchRow(1, 2, { ruleNumber: 1 }),
      branchRow(1, 3, {
        ruleNumber: 2,
        clauseType: "DateClauseType",
        data: JSON.stringify({ question: "1-main-qdate", action: "before", answer: "2026-01-01" }),
      }),
      branchRow(1, 4, {
        ruleNumber: 3,
        clauseType: "DateClauseType",
        data: JSON.stringify({ date: "today", action: "after", value: "01/01/2020" }),
      }),
      branchRow(1, 5, {
        ruleNumber: 4,
        clauseType: "DayClauseType",
        data: JSON.stringify({ action: "equal", day: "Monday" }),
      }),
      branchRow(1, 6, {
        ruleNumber: 5,
        clauseType: "TimeClauseType",
        data: JSON.stringify({ action: "after", value: "9:00" }),
      }),
      branchRow(1, 7, {
        ruleNumber: 6,
        clauseType: "ChannelClauseType",
        data: JSON.stringify({ channel: "front-end" }),
      }),
      branchRow(1, 8, {
        ruleNumber: 7,
        clauseType: "fb06270f7c212baabc8749ffc36e49dc8f321548",
        data: JSON.stringify({ page: "2", action: "visited" }),
      }),
    ];
    const files = baseFiles(pages, branching, templates);
    const result = convertToNeutral(files);
    expect(result.issues.map((issue) => issue.code)).toEqual([
      "jadu-branch-untranslated",
      "jadu-branch-untranslated",
    ]);
    const form = result.form;
    const stage = form.flow!.stages.find((candidate) => candidate.id === "stage-page_1")!;
    expect(stage.next).toBe("stage-page_2");
    const routeTo = (next: string) => stage.routes!.find((route) => route.next === next)!;
    expect(routeTo("stage-page_3").when).toBe(
      "formatDate(qdate, 'yyyy-MM-dd') < formatDate('2026-01-01', 'yyyy-MM-dd')",
    );
    expect(routeTo("stage-page_4").when).toBe(
      "formatDate(today(), 'yyyy-MM-dd') > formatDate('01/01/2020', 'yyyy-MM-dd')",
    );
    expect(routeTo("stage-page_5").when).toBe("lower(dayName(today())) == 'monday'");
    expect(routeTo("stage-page_6").when).toBe("formatDate(now(), 'HH:mm') > '09:00'");
    expect(routeTo("stage-page_7")).toMatchObject({ when: "false" });
    expect(routeTo("stage-page_8")).toMatchObject({ when: "false" });
    expect(routeTo("stage-page_7").extensions?.jadu).toMatchObject({ untranslated: true });
    expect(formulaSources(form).filter((source) => compileCrownFormula(source).error)).toEqual([]);

    const matching = new NeutralFormEngine(form, { now: new Date("2026-12-21T10:30:00Z") });
    matching.setValue("qdate", "2025-12-31");
    expect(matching.evaluateCondition(routeTo("stage-page_3").when)).toBe(true);
    expect(matching.evaluateCondition(routeTo("stage-page_4").when)).toBe(true);
    expect(matching.evaluateCondition(routeTo("stage-page_5").when)).toBe(true);
    expect(matching.evaluateCondition(routeTo("stage-page_6").when)).toBe(true);

    const nonMatching = new NeutralFormEngine(form, { now: new Date("2019-12-20T08:00:00Z") });
    nonMatching.setValue("qdate", "2026-06-01");
    expect(nonMatching.evaluateCondition(routeTo("stage-page_3").when)).toBe(false);
    expect(nonMatching.evaluateCondition(routeTo("stage-page_4").when)).toBe(false);
    expect(nonMatching.evaluateCondition(routeTo("stage-page_5").when)).toBe(false);
    expect(nonMatching.evaluateCondition(routeTo("stage-page_6").when)).toBe(false);
  });

  it("supports the builder shape for prefills, section clauses and date branching", () => {
    const textComponent = "Jadu\\XFormsPro\\Bundle\\StandardFormComponentBundle\\Component\\TextField\\TextFieldComponent";
    const dateComponent = "Jadu\\XFormsPro\\Bundle\\StandardFormComponentBundle\\Component\\Date\\DateComponent";
    const files: Record<string, string> = {
      "form.json": JSON.stringify({
        title: "Builder gap fixture",
        metadata: { id: "2", itemID: "2" },
        embeddable: false,
      }),
      "structure/pages.json": JSON.stringify([
        { id: 500, templateID: 1000, metadata: { id: 1, title: "Details", instructions: "" } },
        { id: 501, templateID: 1010, metadata: { id: 2, title: "Next", instructions: "" } },
      ]),
      "structure/branching.json": JSON.stringify([
        branchRow("Start", 500),
        branchRow(500, 501, { ruleNumber: 1 }),
        branchRow(500, "Confirmation", {
          ruleNumber: 2,
          clauseType: "DateClauseType",
          data: JSON.stringify({ question: "event_date", action: "before", answer: "2030-01-01" }),
        }),
      ]),
      "misc/prefills.json": JSON.stringify([
        {
          pageID: "500",
          sectionName: "main",
          questionName: "other_name",
          questionSecondaryField: "",
          sourceType: "answer",
          sourceValue: "500-main-full_name",
          sourceSecondaryField: null,
        },
      ]),
      "page-templates/1000-Details.json": JSON.stringify({
        id: 1000,
        liveVersion: {
          metadata: { id: 1, title: "Details", instructions: "" },
          pageSections: [
            {
              name: "main",
              title: "main",
              questions: [
                { componentGUID: textComponent, name: "full_name", title: "Full Name", discr: "question", settings: [] },
                { componentGUID: textComponent, name: "other_name", title: "Other Name", discr: "question", settings: [] },
                { componentGUID: dateComponent, name: "event_date", title: "Event Date", discr: "question", settings: [] },
              ],
              structure: JSON.stringify([
                { type: "question", name: "full_name" },
                { type: "question", name: "other_name" },
                { type: "question", name: "event_date" },
                { type: "section", name: "s_cond" },
              ]),
            },
            {
              name: "s_cond",
              title: "Conditional Section",
              clauseType: "DateClauseType",
              data: JSON.stringify({ question: "event_date", action: "after", answer: "2025-01-01" }),
              hideInitially: true,
              questions: [
                { componentGUID: textComponent, name: "conditional_note", title: "Conditional Note", discr: "question", settings: [] },
              ],
              structure: JSON.stringify([{ type: "question", name: "conditional_note" }]),
            },
          ],
        },
      }),
      "page-templates/1010-Next.json": JSON.stringify({
        id: 1010,
        liveVersion: {
          metadata: { id: 2, title: "Next", instructions: "" },
          pageSections: [
            {
              name: "main",
              title: "main",
              questions: [
                { componentGUID: textComponent, name: "next_field", title: "Next Field", discr: "question", settings: [] },
              ],
              structure: JSON.stringify([{ type: "question", name: "next_field" }]),
            },
          ],
        },
      }),
    };

    const result = convertToNeutral(files);
    expect(result.issues).toEqual([]);
    const form = result.form;
    expect(field(form, "other_name").formula).toBe("full_name");
    expect(field(form, "s_cond").visibleWhen).toBe(
      "formatDate(event_date, 'yyyy-MM-dd') > formatDate('2025-01-01', 'yyyy-MM-dd')",
    );
    const stage = form.flow!.stages.find((candidate) => candidate.id === "stage-page_500")!;
    expect(stage.next).toBe("stage-page_501");
    expect(stage.routes).toHaveLength(1);
    expect(stage.routes![0]).toMatchObject({
      next: "confirmation",
      when: "formatDate(event_date, 'yyyy-MM-dd') < formatDate('2030-01-01', 'yyyy-MM-dd')",
    });
    expect(formulaSources(form).filter((source) => compileCrownFormula(source).error)).toEqual([]);
  });

  it("keeps real Jadu corpus fixtures converting with the same or fewer warnings", () => {
    const fixtures: Array<{ name: string; dir: string; baseline: number }> = [
      { name: "blue-badge", dir: path.join(JADU_DIR, "blue-badge"), baseline: 0 },
      { name: "basic-complaints", dir: path.join(LIBRARY_DIR, "basic-complaints"), baseline: 1 },
      { name: "antisocial-behaviour-report", dir: path.join(LIBRARY_DIR, "antisocial-behaviour-report"), baseline: 1 },
      { name: "business-grant", dir: path.join(LIBRARY_DIR, "business-grant"), baseline: 3 },
    ];
    for (const fixture of fixtures) {
      const result = convertToNeutral(readTree(fixture.dir));
      expect(result.issues.filter((issue) => issue.severity === "error"), fixture.name).toEqual([]);
      expect(result.issues.length, fixture.name).toBeLessThanOrEqual(fixture.baseline);
      expect(
        result.issues.filter(
          (issue) => issue.code.startsWith("jadu-prefill") || issue.code === "jadu-branch-untranslated",
        ),
        fixture.name,
      ).toEqual([]);
      expect(formulaSources(result.form).filter((source) => compileCrownFormula(source).error), fixture.name).toEqual([]);
    }
  });
});
