import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FormEngine,
  compileCrownFormula,
  convertToForm,
  countFormFields,
  detectFormFormat,
  evaluateCrownFormula,
  walkFormFields,
  type FormField,
  type FormDefinition,
  type FormSection,
} from "../src";

const CORE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS_DIR = path.resolve(CORE_DIR, "../../corpus");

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

function achievementTrees(): Array<{ file: string; tree: unknown }> {
  return fs
    .readdirSync(path.join(CORPUS_DIR, "forms"))
    .filter((file) => file.endsWith(".tree.json"))
    .sort()
    .map((file) => ({ file, tree: JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, "forms", file), "utf8")) }));
}

function allFields(form: FormDefinition): FormField[] {
  const fields: FormField[] = [];
  for (const section of form.sections) walkFormFields(section.fields, (field) => fields.push(field));
  return fields;
}

function field(form: FormDefinition, key: string): FormField {
  const found = allFields(form).find((candidate) => candidate.key === key);
  if (!found) throw new Error(`Missing converted field ${key}`);
  return found;
}

function formulaSources(form: FormDefinition): string[] {
  const sources: string[] = [];
  for (const section of form.sections) {
    if (section.visibleWhen) sources.push(section.visibleWhen);
    if (section.validation) sources.push(section.validation);
    walkFormFields(section.fields, (candidate) => {
      for (const source of [candidate.visibleWhen, candidate.requiredWhen, candidate.readOnlyWhen, candidate.formula, candidate.validation?.custom]) {
        if (source) sources.push(source);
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

const gOssCchsSource = fs.readFileSync(path.join(CORPUS_DIR, "vendor/goss/forms/form_CCHSONLINEASSESMENTV2.xml"), "utf8");
const gossRwrbinSource = fs.readFileSync(path.join(CORPUS_DIR, "vendor/goss/forms/form_RWRBINORDERV2.xml"), "utf8");
const jaduFiles = readTree(path.join(CORPUS_DIR, "vendor/jadu/blue-badge"));
const jaduResult = convertToForm(jaduFiles, { sourceUrl: "https://github.com/rf00132/JaduAutomatedFormBuilder" });
const gossCchsResult = convertToForm(gOssCchsSource);
const gossRwrbinResult = convertToForm(gossRwrbinSource);

describe("converted model and vendor conversion", () => {
  it("detects and converts GOSS iCM XML exports", () => {
    expect(detectFormFormat(gOssCchsSource)).toBe("goss");
    expect(gossCchsResult.sourceFormat).toBe("goss");
    const cchs = gossCchsResult.form;
    expect(cchs.format).toBe("crownforms/form");
    expect(cchs.name).toBe("CCHSONLINEASSESMENTV2");
    expect(cchs.title).toBe("Online Self Assessment");
    expect(cchs.sections.map((section) => section.title)).toEqual(["Questions", "Summary"]);
    const counts = countFormFields(cchs);
    expect(counts.fields).toBe(134);
    expect(counts.fieldsByType.checkbox).toBe(41);
    expect(counts.fieldsByType.group).toBe(49);
    expect(counts.fieldsByType.html).toBe(34);
    expect(counts.fieldsByType.divider).toBe(7);
    expect(countFormFields(cchs).inputFields).toBe(42);
    // 7 field handlers + 1 page init handler were translated into 48 visibility rules.
    expect(formulaSources(cchs)).toHaveLength(48);
    expect(formulaSources(cchs).every((source) => compileCrownFormula(source).error === undefined)).toBe(true);
    expect(field(cchs, "Q1OPTIONS").visibleWhen).toBe("MQ1 == true");
    expect(field(cchs, "MQ2").type).toBe("checkbox");
    expect(field(cchs, "MQ1").label).toBe("Planning for a stay in hospital");
    expect(cchs.submission?.continueLabel).toBe("Submit");
    expect(cchs.submission?.message).toBeUndefined();
    expect(cchs.metadata?.extensions?.goss).toMatchObject({
      access: "PUBLIC",
      family: "DEFAULTV2",
      icmVersion: "10.0.2.0",
    });
    expect(gossCchsResult.issues.map((entry) => entry.code).sort()).toEqual(["goss-form-init-script", "goss-script-button"]);
  });

  it("translates GOSS handlers symbolically, including nested and checkbox conditions", () => {
    const rwr = gossRwrbinResult.form;
    expect(rwr.name).toBe("RWRBINORDERV2");
    expect(rwr.sections.map((section) => section.title)).toEqual(["CUSTOMERDETAILS", "REQUEST", "CONFIRMATION"]);
    const counts = countFormFields(rwr);
    expect(counts.fields).toBe(81);
    expect(counts.fieldsByType).toMatchObject({ text: 12, textarea: 6, select: 8, radio: 1, checkbox: 9, hidden: 1 });
    expect(formulaSources(rwr)).toHaveLength(18);
    expect(formulaSources(rwr).every((source) => compileCrownFormula(source).error === undefined)).toBe(true);
    expect(field(rwr, "OTHERSPECIFY").visibleWhen).toBe("TITLE == 'Other'");
    expect(field(rwr, "ADDRESSLBL").visibleWhen).toBe("POSTCODE != ''");
    expect(field(rwr, "FIELD170").visibleWhen).toBe("BOXGLASS == true");
    expect(field(rwr, "FIELD171").visibleWhen).toBe("FIELD170 == 'Other'");
    expect(field(rwr, "FIELD117").visibleWhen).toBe("BOXCARD == true");
    expect(field(rwr, "FIELD108").visibleWhen).toBe("BAG == true");
    expect(field(rwr, "FIELD156").visibleWhen).toContain("FIELD125 == 'Other'");
    // Initial visibility computed by the page handler: RECENTLYMOVED === "NO" hides CADDYVERTYES.
    const caddyYes = field(rwr, "CADDYVERTYES");
    const caddyNo = field(rwr, "CADDYVERTNO");
    expect(caddyYes.visibleWhen).toBe("not (RECENTLYMOVED == 'NO')");
    expect(caddyNo.visibleWhen).toBe("RECENTLYMOVED == 'NO'");

    expect(rwr.submission?.continueLabel).toBe("Submit");
    expect(rwr.submission?.message).toContain("Thanks for your request");
    expect(rwr.submission?.emailRecipients).toContain("digital@westberks.gov.uk");

    const country = field(rwr, "TITLE");
    expect(country.options?.map((option) => option.label)).toEqual(["Mr", "Mrs", "Miss", "Ms", "Other"]);
    expect(country.required).toBe(true);
    expect(country.requiredMessage).toBe("Please select Title");
    const reason = field(rwr, "FIELD170");
    expect(reason.options?.map((option) => option.label)).toContain("Other (Please enter below)");
    expect(field(rwr, "EMAIL").validation).toMatchObject({ pattern: expect.any(String), patternMessage: "Please enter a valid Email address" });
    expect(field(rwr, "OTHERSPECIFY").validation?.maxLength).toBe(255);
    expect(field(rwr, "FIELD171").layout).toMatchObject({ rows: 3, columns: 20 });
    expect(field(rwr, "HIDDENUNQFORMREFNO")).toMatchObject({ type: "hidden", hidden: true });
    expect(field(rwr, "FIELD171").type).toBe("textarea");

    const codes = gossRwrbinResult.issues.map((entry) => entry.code).sort();
    expect(codes).toEqual(["goss-form-init-script", "goss-handler-target-missing", "goss-script-button"]);
    // helper.updateFieldValue is translated into a computed field rather than an unsupported handler.
    const computed = field(rwr, "EMAILCCTO");
    expect(computed.formula).toBe("FIELD143 == true ? text(EMAIL) : text('')");
    expect(computed.readOnly).toBe(true);
    expect(computed.extensions?.goss).toMatchObject({ computedByHandler: true });
    expect(rwr.flow?.stages.map((stage) => stage.type)).toEqual(["form", "form", "form", "confirmation"]);
    expect(rwr.flow?.stages.at(-1)?.actions?.map((action) => action.type)).toEqual(expect.arrayContaining(["email", "database"]));
  });

  it("converts Jadu XFP packages with page order, choices, settings and actions", () => {
    expect(detectFormFormat(jaduFiles)).toBe("jadu");
    expect(jaduResult.sourceFormat).toBe("jadu");
    expect(jaduResult.issues).toEqual([]);
    const form = jaduResult.form;
    expect(form.id).toBe("100");
    expect(form.name).toBe("Blue Badge Application");
    expect(form.sections.map((section) => section.title)).toEqual(["Your details", "Your address", "Your circumstances"]);
    const counts = countFormFields(form);
    expect(counts.fields).toBe(10);
    expect(counts.fieldsByType).toMatchObject({ text: 4, date: 1, file: 1, select: 1, radio: 1, checkboxes: 1, textarea: 1 });
    expect(field(form, "full_name")).toMatchObject({ type: "text", label: "Full Name", required: true, hint: "Enter your full name as it appears on your ID" });
    expect(field(form, "email_address").validation).toMatchObject({ patternMessage: "Enter a valid email address" });
    expect(field(form, "date_of_birth").type).toBe("date");
    expect(field(form, "proof_of_identity")).toMatchObject({ type: "file" });
    expect(field(form, "country").options?.map((option) => [option.value, option.label])).toEqual([
      ["England", "England"],
      ["Scotland", "Scotland"],
      ["Wales", "Wales"],
      ["Northern_Ireland", "Northern Ireland"],
    ]);
    expect(field(form, "country").selectLabel).toBe("Please select...");
    expect(field(form, "country").hint).toBe("Choose your country");
    expect(field(form, "do_you_receive_any_benefits").options?.map((option) => option.value)).toEqual(["Yes", "No"]);
    expect(field(form, "which_benefits_do_you_receive").options?.map((option) => option.label)).toEqual([
      "Universal Credit",
      "PIP",
      "DLA",
      "Attendance Allowance",
    ]);
    expect(field(form, "additional_information").layout).toMatchObject({ rows: 4, columns: 40 });
    expect(form.submission?.message).toContain("Thank you for submitting");
    expect(form.submission?.emailRecipients).toContain("blue.badge@example.gov.uk");
    expect(form.submission?.replyTo).toBe("noreply@email.co.uk");
    expect(form.metadata?.source).toMatchObject({ vendor: "jadu", sourceUrl: "https://github.com/rf00132/JaduAutomatedFormBuilder" });
    expect(form.metadata?.extensions?.jadu).toMatchObject({ templateIds: [1000, 1010, 1020] });
    expect(form.flow?.stages.map((stage) => stage.type)).toEqual(["form", "form", "form", "confirmation"]);
    expect(form.flow?.stages[0]).toMatchObject({ next: "stage-page_501", sectionId: "page_500" });
    expect(form.flow?.stages.at(-1)?.actions?.map((action) => action.type)).toEqual(["message", "email", "email"]);
  });

  it("converts every AchieveForms corpus tree and all of its formulas to the converted model", () => {
    const trees = achievementTrees();
    expect(trees).toHaveLength(17);
    let totalFields = 0;
    let totalFormulas = 0;
    const errorCodes = new Set<string>();
    for (const { file, tree } of trees) {
      const result = convertToForm(tree);
      expect(result.sourceFormat, file).toBe("achieveforms");
      expect(result.form.format).toBe("crownforms/form");
      for (const issue of result.issues) if (issue.severity === "error") errorCodes.add(`${file}:${issue.code}:${issue.message}`);
      totalFields += countFormFields(result.form).fields;
      const formulas = formulaSources(result.form);
      totalFormulas += formulas.length;
      for (const source of formulas) {
        const compiled = compileCrownFormula(source);
        expect(compiled.error, `${file}: ${source}`).toBeUndefined();
      }
    }
    // Subforms are expanded into nested group/repeater fields, so the converted
    // field count exceeds the raw corpus field count.
    expect(totalFields).toBeGreaterThanOrEqual(2800);
    expect(totalFormulas).toBeGreaterThanOrEqual(1050);
    expect([...errorCodes]).toEqual([]);
  });

  it("maps AchieveForms field types, options, validation, repeaters and conditions", () => {
    const tree = JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, "forms/form-004.tree.json"), "utf8"));
    const { form } = convertToForm(tree);
    const counts = countFormFields(form);
    expect(counts.fields).toBe(167);
    expect(counts.fieldsByType.group).toBeGreaterThan(0);
    const fields = allFields(form);
    expect(fields.some((candidate) => candidate.type === "radio" && (candidate.options?.length ?? 0) > 0)).toBe(true);
    expect(fields.some((candidate) => candidate.type === "select")).toBe(true);
    expect(fields.some((candidate) => candidate.type === "file")).toBe(true);
    // Single and multiple checkboxes are mapped across the corpus as a whole.
    const allFormFields = achievementTrees().flatMap(({ tree: candidateTree }) => allFields(convertToForm(candidateTree).form));
    expect(allFormFields.some((candidate) => candidate.type === "checkbox")).toBe(true);
    expect(allFormFields.some((candidate) => candidate.type === "checkboxes")).toBe(true);
    const repeated = fields.filter((candidate) => candidate.type === "repeater");
    expect(repeated.length).toBeGreaterThan(0);
    expect(repeated.every((candidate) => (candidate.children?.length ?? 0) > 0)).toBe(true);
    expect(repeated.some((candidate) => candidate.minItems !== undefined || candidate.maxItems !== undefined)).toBe(true);

    const conditionalField = fields.find((candidate) => candidate.visibleWhen && candidate.validation);
    expect(conditionalField).toBeDefined();
    for (const source of formulaSources(form)) expect(compileCrownFormula(source).error).toBeUndefined();
  });

  it("preserves AchieveForms semantics during formula translation", () => {
    const tree = {
      root: {
        formName: "Expression semantics",
        props: {},
        sections: [
          {
            name: "One",
            props: { displayCondition: "{a} or {b} and {c}" },
            fields: [
              { type: "text", props: { dataName: "a", displayCondition: "{a} is 'x'" } },
              { type: "text", props: { dataName: "b", displayCondition: "{b} icontains 'HELLO'" } },
              { type: "text", props: { dataName: "c", displayCondition: "{c} > 5" } },
              { type: "text", props: { dataName: "d", displayCondition: "{d} hasvaluelist" } },
              { type: "text", props: { dataName: "e", displayCondition: "{e} in 'one,two'" } },
              { type: "text", props: { dataName: "f", displayCondition: "{f} matches '^ab'" } },
              { type: "text", props: { dataName: "g", displayCondition: "{g} + 1 = 3" } },
              { type: "text", props: { dataName: "h", displayCondition: "if({h} is 'x', {h} icontains 'X', false)" } },
              { type: "text", props: { dataName: "i", displayCondition: "not ({i} is not 'y')" } },
              { type: "text", props: { dataName: "j", displayCondition: "count({j}) > 1" } },
              { type: "text", props: { dataName: "k", displayCondition: "dayName('2026-12-22') is 'Tuesday'" } },
              { type: "text", props: { dataName: "l", displayCondition: "{a} contains 'hello' and {a} noticontains 'world'" } },
            ],
          },
        ],
      },
      subforms: {},
    };
    const { form, issues } = convertToForm(tree);
    expect(issues).toEqual([]);
    const ctx = (values: Record<string, unknown>) => ({ resolve: (name: string) => values[name], now: new Date("2026-12-22T00:00:00Z") });
    const evalWhen = (key: string, values: Record<string, unknown>): boolean => Boolean(evaluateCrownFormula(field(form, key).visibleWhen!, ctx(values)));

    expect(form.sections[0]!.visibleWhen).toBe("(a or b) and c");
    expect(evalWhen("a", { a: "x", b: false, c: true })).toBe(true);
    expect(evalWhen("a", { a: "y", b: false, c: true })).toBe(false);
    expect(evalWhen("b", { b: "say hello", c: 6 })).toBe(true);
    expect(evalWhen("c", { c: "6" })).toBe(true);
    expect(evalWhen("c", { c: "4" })).toBe(false);
    expect(evalWhen("d", { d: "filled" })).toBe(true);
    expect(evalWhen("d", { d: "" })).toBe(false);
    expect(evalWhen("e", { e: "two" })).toBe(true);
    expect(evalWhen("e", { e: "three" })).toBe(false);
    expect(evalWhen("f", { f: "abc" })).toBe(true);
    expect(evalWhen("f", { f: "zzz" })).toBe(false);
    expect(evalWhen("g", { g: "2" })).toBe(true);
    expect(evalWhen("g", { g: "3" })).toBe(false);
    expect(evalWhen("h", { h: "x" })).toBe(true);
    expect(evalWhen("i", { i: "y" })).toBe(true);
    expect(evalWhen("j", { j: ["a", "b"] })).toBe(true);
    expect(evalWhen("j", { j: "ab" })).toBe(false);
    expect(evalWhen("k", {})).toBe(true);
    expect(evalWhen("l", { a: "hello there" })).toBe(true);
    expect(evalWhen("l", { a: "hello world" })).toBe(false);
    // Display/label/query-string token mapping
    const tokenTree = {
      root: {
        formName: "Tokens",
        props: {},
        sections: [
          {
            name: "One",
            fields: [
              { type: "text", props: { dataName: "choice", displayCondition: "{choice:display} is 'Shown' and {querystring:mode} is 'test'" } },
            ],
          },
        ],
      },
      subforms: {},
    };
    const tokenForm = convertToForm(tokenTree).form;
    expect(field(tokenForm, "choice").visibleWhen).toBe("text(display(choice)) == text('Shown') and text(token('mode')) == text('test')");
    expect(compileCrownFormula(field(tokenForm, "choice").visibleWhen!).error).toBeUndefined();
  });
});

describe("FormEngine", () => {
  it("validates required fields, patterns and choices from a converted Jadu form", () => {
    const form = jaduResult.form!;
    const engine = new FormEngine(structuredClone(form), { now: "2026-12-22T10:30:00Z" });
    const errors = engine.validate();
    const keys = errors.map((error) => error.fieldKey);
    expect(keys).toContain("full_name");
    expect(keys).toContain("email_address");
    expect(keys).toContain("country");
    expect(keys).toContain("do_you_receive_any_benefits");
    expect(keys).not.toContain("proof_of_identity");
    engine.setValue("full_name", "Ada Lovelace");
    engine.setValue("email_address", "not-an-email");
    engine.setValue("address_line_1", "1 High Street");
    engine.setValue("postcode", "RG1 1AA");
    engine.setValue("country", "England");
    engine.setValue("do_you_receive_any_benefits", "Yes");
    engine.setValue("date_of_birth", "1815-12-10");
    let after = engine.validate();
    expect(after.find((error) => error.fieldKey === "email_address")?.message).toBe("Enter a valid email address");
    engine.setValue("email_address", "ada@example.gov.uk");
    after = engine.validate();
    expect(after).toEqual([]);

    engine.setValue("which_benefits_do_you_receive", ["Universal_Credit", "PIP"]);
    engine.setValue("additional_information", "Line one\nLine two");
    const summary = engine.getSummary();
    expect(summary.find((row) => row.label === "Country")?.value).toBe("England");
    expect(summary.find((row) => row.label === "Which benefits do you receive?")?.value).toBe("Universal Credit, PIP");
    expect(summary.find((row) => row.label === "Do you receive any benefits?")?.value).toBe("Yes");
    const payload = engine.buildPayload(true, "CF-TEST");
    expect(payload).toMatchObject({
      formId: "100",
      name: "Blue Badge Application",
      valid: true,
      reference: "CF-TEST",
      submittedAt: "2026-12-22T10:30:00.000Z",
    });
    expect(payload.values.full_name).toBe("Ada Lovelace");
    expect(payload.values.do_you_receive_any_benefits).toBe("Yes");
  });

  it("evaluates GOSS visibility, required state and nested field visibility", () => {
    const cchs = structuredClone(gossCchsResult.form!);
    const engine = new FormEngine(cchs);
    const get = (key: string): FormField => field(cchs, key);
    expect(engine.isFieldVisible(get("Q1OPTIONS"))).toBe(false);
    engine.setValue("MQ1", true);
    expect(engine.isFieldVisible(get("Q1OPTIONS"))).toBe(true);
    const summary = cchs.sections.find((section) => section.title === "Summary")!;
    expect(engine.isFieldVisible(get("MSUM1"))).toBe(true);
    engine.setValue("MQ1", false);
    expect(engine.isFieldVisible(get("MSUM1"))).toBe(false);
    expect(engine.isFieldVisible(get("Q1OPTIONS"))).toBe(false);
    engine.setValue("MQ2", true);
    expect(engine.isFieldVisible(get("MSUM2"))).toBe(true);

    const rwr = structuredClone(gossRwrbinResult.form!);
    const rwrEngine = new FormEngine(rwr);
    expect(rwrEngine.isFieldVisible(field(rwr, "OTHERSPECIFY"))).toBe(false);
    expect(rwrEngine.validate().some((error) => error.fieldKey === "TITLE")).toBe(true);
    rwrEngine.setValue("TITLE", "Other");
    expect(rwrEngine.isFieldVisible(field(rwr, "OTHERSPECIFY"))).toBe(true);
    rwrEngine.setValue("POSTCODE", "RG1");
    expect(rwrEngine.isFieldVisible(field(rwr, "ADDRESSLBL"))).toBe(true);
    expect(rwrEngine.isFieldVisible(field(rwr, "FIELD171"))).toBe(false);
    rwrEngine.setValue("FIELD170", "Other");
    expect(rwrEngine.isFieldVisible(field(rwr, "FIELD171"))).toBe(true);
  });

  it("supports groups, repeaters, calculations, custom conditions and summary rows", () => {
    const section: FormSection = {
      id: "main",
      title: "Main",
      fields: [
        { key: "quantity", type: "number", label: "Quantity", required: true, validation: { min: 1, max: 10 } },
        { key: "price", type: "number", label: "Price", required: true },
        {
          key: "total",
          type: "calculated",
          label: "Total",
          formula: "number(quantity) * number(price)",
          visibleWhen: "notEmpty(quantity) and notEmpty(price)",
          summary: true,
        },
        { key: "agree", type: "checkbox", label: "I agree", required: true, visibleWhen: "number(quantity) >= 5" },
        { key: "note", type: "textarea", label: "Note", readOnlyWhen: "agree" },
        {
          key: "items",
          type: "repeater",
          label: "Items",
          minItems: 1,
          maxItems: 2,
          required: true,
          children: [
            { key: "name", type: "text", label: "Item name", required: true },
            { key: "size", type: "radio", label: "Size", required: true, options: [{ value: "s", label: "Small" }, { value: "l", label: "Large" }] },
          ],
        },
      ],
    };
    const form: FormDefinition = { format: "crownforms/form", version: "1.0", id: "test", name: "Test", sections: [section] };
    const engine = new FormEngine(form);
    let errors = engine.validate();
    expect(errors.map((error) => error.fieldKey)).toEqual(["quantity", "price", "items", "items"]);
    engine.setValue("quantity", 5);
    engine.setValue("price", 4);
    expect(engine.isFieldVisible(field(form, "total"))).toBe(true);
    expect(engine.getValue("total")).toBe(20);
    expect(engine.isFieldRequired(field(form, "agree"))).toBe(true);
    expect(engine.isFieldVisible(field(form, "agree"))).toBe(true);
    expect(engine.validate().some((error) => error.fieldKey === "agree")).toBe(true);
    engine.setValue("agree", true);
    expect(engine.isFieldReadOnly(field(form, "note"))).toBe(true);

    expect(engine.addRepeaterItem("items")).toBe(true);
    expect(engine.addRepeaterItem("items")).toBe(true);
    expect(engine.addRepeaterItem("items")).toBe(false);
    const instances = engine.getRepeaterInstances("items");
    instances[0]!.name = "Widget";
    instances[0]!.size = "s";
    instances[1]!.name = "Gadget";
    errors = engine.validate();
    expect(errors.some((error) => error.fieldKey === "size")).toBe(true);
    expect(errors.some((error) => error.key.includes("items[1]"))).toBe(true);
    instances[1]!.size = "l";

    engine.setValue("note", "Leave at door");
    const summary = engine.getSummary();
    expect(summary.map((row) => `${row.label}=${row.value}`)).toEqual(
      expect.arrayContaining(["Quantity=5", "Price=4", "Total=20", "I agree=Yes", "Item name=Widget", "Size=Small", "Item name=Gadget", "Size=Large"]),
    );
    expect(engine.buildPayload(true).values.total).toBe(20);
  });

  it("reads committed converted corpus snapshots and manifest", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, "converted/manifest.json"), "utf8")) as {
      totals: { forms: number; fields: number; formulas: number; formulaErrors: number; byVendor: Record<string, number> };
      entries: Array<{ id: string; vendor: string; form: string; fields: number; formulas: number; formSha256: string }>;
    };
    expect(manifest.totals.forms).toBe(33);
    expect(manifest.totals.byVendor).toEqual({
      achieveforms: 17,
      goss: 2,
      jadu: 4,
      powerpages: 5,
      drupalwebform: 1,
      jqueryformbuilder: 1,
      formidableforms: 1,
      orbeonforms: 1,
      typebot: 1,
    });
    expect(manifest.totals.formulaErrors).toBe(0);
    expect(manifest.totals.fields).toBeGreaterThanOrEqual(3000);
    for (const entry of manifest.entries) {
      const file = path.join(CORPUS_DIR, "converted", entry.form);
      expect(fs.existsSync(file), entry.form).toBe(true);
      const form = JSON.parse(fs.readFileSync(file, "utf8")) as FormDefinition;
      expect(form.format).toBe("crownforms/form");
      expect(countFormFields(form).fields).toBe(entry.fields);
      expect(formulaSources(form)).toHaveLength(entry.formulas);
      for (const source of formulaSources(form)) expect(compileCrownFormula(source).error).toBeUndefined();
    }
    // Snapshot output is deterministic for the checked-in inputs.
    const seeds: Array<[string, FormDefinition]> = [
      ["goss-cchsonlineassesmentv2", gossCchsResult.form],
      ["goss-rwrbinorderv2", gossRwrbinResult.form],
      ["jadu-blue-badge", jaduResult.form],
    ];
    for (const [id, seed] of seeds) {
      const snapshot = JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, "converted", manifest.entries.find((entry) => entry.id === id)!.form), "utf8"));
      expect(seed.sections.length).toBe(snapshot.sections.length);
      expect(seed.metadata?.conversion?.length ?? 0).toBe(snapshot.metadata?.conversion?.length ?? 0);
    }
  });
});
