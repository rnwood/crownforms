import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  NeutralFormEngine,
  compileCrownFormula,
  convertAllToNeutral,
  convertToNeutral,
  detectFormFormat,
  evaluateCrownFormula,
  translateSimpleCondition,
  walkNeutralFields,
  type NeutralField,
  type NeutralForm,
  type NeutralLookupAdapter,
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

function allFormulas(form: NeutralForm): string[] {
  const sources: string[] = [];
  for (const section of form.sections) {
    for (const value of [section.visibleWhen, section.validation]) if (value) sources.push(value);
    walkNeutralFields(section.fields, (candidate) => {
      for (const value of [candidate.visibleWhen, candidate.requiredWhen, candidate.readOnlyWhen, candidate.formula, candidate.validation?.custom]) {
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

const starterFiles = readTree(path.join(CORPUS_DIR, "vendor/power-pages/starter-portal"));
const syntheticFiles = readTree(path.join(CORPUS_DIR, "vendor/power-pages/synthetic-metadata"));
const starterResults = convertAllToNeutral(starterFiles);
const syntheticResults = convertAllToNeutral(syntheticFiles);
const jaduFiles = readTree(path.join(CORPUS_DIR, "vendor/jadu/blue-badge"));

describe("Power Pages import", () => {
  it("converts the real starter-portal ALM sample: basic forms and a conditional multistep form", () => {
    expect(detectFormFormat(starterFiles)).toBe("powerpages");
    expect(starterResults.map((result) => result.form.name).sort()).toEqual(["Application", "Job posting", "New ticket"]);
    const application = starterResults.find((result) => result.form.name === "Application")!.form;
    expect(application.metadata?.source).toMatchObject({ vendor: "powerpages", formId: "68d12175-06d5-eb11-bacc-00224820eeac" });
    expect(application.flow?.stages.map((stage) => stage.type)).toEqual(["form", "condition", "form", "confirmation"]);
    const [personal, condition, employment, confirmation] = application.flow!.stages;
    expect(personal).toMatchObject({ title: "01 - Personal Information", type: "form", sectionId: "step_01_Personal_Information" });
    expect(condition).toMatchObject({ title: "02 - Condition", type: "condition", condition: "ce_currentlyemployed == true" });
    expect(condition!.routes).toHaveLength(1);
    expect(condition!.routes![0]).toMatchObject({ when: "ce_currentlyemployed == true", next: employment!.id });
    expect(employment).toMatchObject({ title: "03 - Employment Information", type: "form", next: "confirmation" });
    expect(confirmation).toMatchObject({ id: "confirmation", type: "confirmation" });
    expect(application.flow?.start).toBe(personal!.id);
    expect(application.sections.map((section) => section.title)).toEqual(["01 - Personal Information", "03 - Employment Information"]);
    expect(allFields(application)).toHaveLength(0); // the ALM sample has no Dataverse form metadata
    expect(application.metadata?.extensions?.powerPages).toMatchObject({ kind: "advancedform", startStep: "bceefe80-f5e7-eb11-bacb-000d3a1b79d2" });

    const job = starterResults.find((result) => result.form.name === "Job posting")!.form;
    expect(job.flow?.stages.map((stage) => stage.type)).toEqual(["form", "confirmation"]);
    expect(job.sections[0]).toMatchObject({ id: "form", title: "Job posting" });
    expect(job.metadata?.extensions?.powerPages).toMatchObject({ kind: "basicform", targetEntity: "ce_job", formName: "Information" });
    expect(convertToNeutral(starterFiles).issues.map((issue) => issue.code)).toContain("powerpages-multiple-forms");
    expect(starterResults.flatMap((result) => result.issues.filter((issue) => issue.severity === "error"))).toEqual([]);
  });

  it("converts metadata, entity schema, fields, prepopulation, conditions and redirect actions", () => {
    expect(syntheticResults.map((result) => result.form.name).sort()).toEqual(["Contact Us", "Service Application"]);
    const contact = syntheticResults.find((result) => result.form.name === "Contact Us")!.form;
    const contactFields = allFields(contact);
    expect(contactFields.map((candidate) => `${candidate.key}:${candidate.type}`)).toEqual([
      "firstname:text",
      "lastname:text",
      "emailaddress1:text",
      "telephone2:text",
      "pqvd_service:select",
      "description:textarea",
      "pqvd_consent:checkbox",
    ]);
    expect(field(contact, "firstname")).toMatchObject({ label: "First name", required: true, requiredMessage: "Enter your first name" });
    expect(field(contact, "lastname").validation).toMatchObject({ pattern: "^[A-Za-z -]+$", patternMessage: "Use letters, spaces and hyphens only" });
    expect(field(contact, "emailaddress1")).toMatchObject({ label: "Email address", hint: "We will reply to this address", required: true });
    expect(field(contact, "emailaddress1").validation).toMatchObject({ pattern: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$", patternMessage: "Enter a valid email address" });
    expect(field(contact, "pqvd_service").options?.map((option) => [option.value, option.label])).toEqual([
      ["bins", "Bins and recycling"],
      ["housing", "Housing"],
      ["council_tax", "Council tax"],
    ]);
    expect(field(contact, "pqvd_service").requiredMessage).toBe("Select a service");
    expect(field(contact, "pqvd_consent")).toMatchObject({ label: "I agree to be contacted about this enquiry", required: true });
    expect(contact.submission).toMatchObject({ continueLabel: "Send enquiry", redirectUrl: "https://example.gov.uk/thank-you" });
    expect(contact.sections[0]!.description).toBe("Tell us how we can help and we will get back to you.");
    expect(contact.flow?.stages.at(-1)?.actions).toEqual([
      expect.objectContaining({ type: "redirect", config: expect.objectContaining({ url: "https://example.gov.uk/thank-you" }) }),
    ]);

    const applicationResult = syntheticResults.find((result) => result.form.name === "Service Application")!;
    const application = applicationResult.form;
    expect(applicationResult.issues).toEqual([]);
    const step1 = application.sections[0]!;
    expect(allFields(application).map((candidate) => `${candidate.key}:${candidate.type}`)).toEqual([
      "pqvd_applicantname:text",
      "pqvd_email:text",
      "pqvd_householdsize:number",
      "pqvd_service:select",
      "pqvd_eligible:checkbox",
      "pqvd_details:textarea",
      "pqvd_reference:text",
      "pqvd_reason:textarea",
      "pqvd_startdate:datetime",
    ]);
    expect(field(application, "pqvd_applicantname")).toMatchObject({ required: true, label: "Applicant name", requiredMessage: "Enter the applicant name" });
    expect(field(application, "pqvd_email").hint).toBe("We will send updates to this address");
    expect(field(application, "pqvd_email").validation?.patternMessage).toBe("Enter a valid email address");
    expect(field(application, "pqvd_householdsize").validation).toMatchObject({ min: 1, max: 10, minMessage: "Enter a number between 1 and 10", maxMessage: "Enter a number between 1 and 10" });
    expect(field(application, "pqvd_service").options?.map((option) => option.label)).toEqual(["Blue Badge", "Resident parking permit", "Library card"]);
    expect(field(application, "pqvd_reference").defaultValue).toBe("APP-001");
    expect(field(application, "pqvd_reason")).toMatchObject({ required: true, requiredMessage: "Explain why you are eligible" });
    expect(field(application, "pqvd_startdate").hint).toBe("Choose the date you would like the service to start");
    expect(step1.description).toBe("Tell us about the service you need.");

    const stages = application.flow!.stages;
    expect(stages.map((stage) => `${stage.type}:${stage.title}`)).toEqual([
      "form:1 - Applicant Details",
      "condition:2 - Eligible?",
      "form:3 - Eligible Details",
      "redirect:4 - Not Eligible",
      "confirmation:Confirmation",
    ]);
    const condition = stages[1]!;
    expect(condition.condition).toBe("pqvd_eligible == true");
    expect(condition.routes).toEqual([
      expect.objectContaining({ when: "pqvd_eligible == true", next: stages[2]!.id }),
      expect.objectContaining({ next: stages[3]!.id }),
    ]);
    expect(condition.routes![1]!.when).toBeUndefined();
    expect(stages[3]!.actions).toEqual([
      expect.objectContaining({ type: "redirect", config: expect.objectContaining({ url: "https://example.gov.uk/not-eligible", customQueryString: "source=service-application" }) }),
    ]);
    expect(stages[2]!.actions?.[0]).toMatchObject({ type: "message", config: { message: expect.stringContaining("Thank you for your application") } });
    expect(application.submission?.message).toContain("Thank you for your application");
    expect(allFormulas(application).every((source) => compileCrownFormula(source).error === undefined)).toBe(true);
    expect(application.metadata?.extensions?.powerPages).toMatchObject({ kind: "advancedform", webFormId: "22222222-2222-4222-8222-222222222222" });
  });

  it("translates simple Power Pages / branching condition syntax", () => {
    expect(translateSimpleCondition("pqvd_eligible == true").expression).toBe("pqvd_eligible == true");
    expect(translateSimpleCondition("statuscode = 100000002 and not(pqvd_blocked)").expression).toBe("statuscode == 100000002 and not pqvd_blocked");
    expect(translateSimpleCondition("contains(pqvd_code, 'ABC') or (ce_householdsize >= 2 && ce_householdsize < 10)").expression).toBe(
      "contains(pqvd_code, 'ABC') or ce_householdsize >= 2 and ce_householdsize < 10",
    );
    // Official Power Pages condition grammar: & | !, LIKE (=*, ==*, ~=, !=*) and wildcards.
    expect(translateSimpleCondition("new_categorycode = 750101 & (gendercode = 2 | gendercode = 3)").expression).toBe(
      "new_categorycode == 750101 and (gendercode == 2 or gendercode == 3)",
    );
    expect(translateSimpleCondition("! (statuscode = 100000002)").expression).toBe("not (statuscode == 100000002)");
    const like = translateSimpleCondition("new_name =* 'Jane*' & code !=* 'X*'");
    expect(like.issues).toEqual([]);
    expect(like.expression).toBe("matches(text(new_name), '/^Jane.*$/i') and not matches(text(code), '/^X.*$/i')");
    expect(compileCrownFormula(like.expression!).error).toBeUndefined();
    expect(evaluateCrownFormula(like.expression!, { resolve: (name) => (name === "new_name" ? "Jane Doe" : name === "code" ? "ABC" : undefined) })).toBe(true);
    expect(evaluateCrownFormula(like.expression!, { resolve: (name) => (name === "new_name" ? "Janet" : name === "code" ? "X1" : undefined) })).toBe(false);
    expect(translateSimpleCondition("name ~= 'A*C'").expression).toBe("matches(text(name), '/^A.*C$/i')");
    const badLike = translateSimpleCondition("name =* otherfield");
    expect(badLike.expression).toBeUndefined();
    const bad = translateSimpleCondition("pqvd_flag === true");
    expect(bad.expression).toBeUndefined();
    expect(bad.issues[0]?.message).toContain("Could not translate condition");
  });
});

describe("multi-stage flows, lookups, adapters and runtime gaps", () => {
  it("evaluates Power Pages flow branches and collects actions on the active path", () => {
    const application = syntheticResults.find((result) => result.form.name === "Service Application")!.form;
    const engine = new NeutralFormEngine(structuredClone(application));
    const start = engine.getInitialFormStageId()!;
    expect(engine.getStage(start)?.title).toBe("1 - Applicant Details");
    expect(engine.getFlowProgress(start)).toMatchObject({ step: 1, total: 1 });
    engine.setValue("pqvd_applicantname", "Ada Lovelace");
    engine.setValue("pqvd_email", "ada@example.gov.uk");
    engine.setValue("pqvd_service", "blue_badge");
    engine.setValue("pqvd_eligible", true);
    engine.setValue("pqvd_reason", "Blue Badge eligibility criteria met");
    const next = engine.getNextFormStageId(start)!;
    expect(engine.getStage(next)?.title).toBe("3 - Eligible Details");
    expect(engine.getFlowProgress(next)).toMatchObject({ step: 2, total: 2 });
    expect(engine.validate()).toEqual([]);
    expect(engine.getActiveFlowActions().map((action) => action.type)).toEqual(["message"]);
    const payload = engine.buildPayload(true, "REF-1");
    expect(payload.flow?.path).toEqual([start, application.flow!.stages[1]!.id, next, "confirmation"]);
    expect(payload.actions?.[0]).toMatchObject({ type: "message", config: { message: expect.stringContaining("Thank you for your application") } });

    const ineligible = new NeutralFormEngine(structuredClone(application));
    ineligible.setValue("pqvd_applicantname", "Bob");
    ineligible.setValue("pqvd_email", "bob@example.gov.uk");
    ineligible.setValue("pqvd_service", "library_card");
    ineligible.setValue("pqvd_eligible", false);
    expect(ineligible.getNextFormStageId(ineligible.getInitialFormStageId()!)).toBeNull();
    expect(ineligible.resolveFlowPath().map((stage) => `${stage.type}:${stage.title}`)).toEqual([
      "form:1 - Applicant Details",
      "condition:2 - Eligible?",
      "redirect:4 - Not Eligible",
    ]);
    expect(ineligible.getActiveFlowActions()).toEqual([
      expect.objectContaining({ type: "redirect", config: expect.objectContaining({ url: "https://example.gov.uk/not-eligible" }) }),
    ]);
    expect(ineligible.validate()).toEqual([]);
    expect(ineligible.buildPayload(true).actions?.[0]?.type).toBe("redirect");

    const contact = syntheticResults.find((result) => result.form.name === "Contact Us")!.form;
    const contactEngine = new NeutralFormEngine(structuredClone(contact));
    expect(contactEngine.getActiveFlowActions()).toEqual([
      expect.objectContaining({ type: "redirect", config: expect.objectContaining({ url: "https://example.gov.uk/thank-you" }) }),
    ]);
  });

  it("supports Jadu branching routes, repeatable page sections and ZIP package extraction", () => {
    const branching = [
      { pageID: "Start", clause: null, ruleNumber: 1, conditionNumber: 1, goToPageID: "500" },
      { pageID: "500", clause: "full_name == 'Ada'", ruleNumber: 1, conditionNumber: 1, goToPageID: "502" },
      { pageID: "500", clause: null, ruleNumber: 1, conditionNumber: 2, goToPageID: "501" },
      { pageID: "501", clause: null, ruleNumber: 1, conditionNumber: 1, goToPageID: "Confirmation" },
      { pageID: "502", clause: null, ruleNumber: 1, conditionNumber: 1, goToPageID: "Confirmation" },
    ];
    const template = JSON.parse(jaduFiles["page-templates/1020-Your_circumstances.json"]!) as {
      liveVersion: { pageSections: Array<Record<string, unknown>> };
    };
    template.liveVersion.pageSections[0]!.isRepeatableQuestion = "Yes";
    const modified: Record<string, string> = {
      ...jaduFiles,
      "structure/branching.json": JSON.stringify(branching),
      "page-templates/1020-Your_circumstances.json": JSON.stringify(template),
    };
    const converted = convertToNeutral(modified);
    expect(converted.issues).toEqual([]);
    const form = converted.form;
    const firstStage = form.flow!.stages.find((stage) => stage.sectionId === "page_500")!;
    expect(firstStage.next).toBe("stage-page_501");
    expect(firstStage.routes).toEqual([
      expect.objectContaining({ when: "full_name == 'Ada'", next: "stage-page_502", label: "full_name == 'Ada'" }),
    ]);
    const circumstances = form.sections.find((section) => section.id === "page_502")!;
    expect(circumstances.fields).toHaveLength(1);
    expect(circumstances.fields[0]).toMatchObject({ type: "repeater", label: "Items" });
    expect(circumstances.fields[0]!.children?.map((child) => child.type)).toEqual(["radio", "checkboxes", "textarea"]);
    expect(converted.issues.some((issue) => issue.code === "jadu-repeatable-section")).toBe(false);

    const adaEngine = new NeutralFormEngine(structuredClone(form));
    adaEngine.setValue("full_name", "Ada");
    expect(adaEngine.resolveFlowPath().filter((stage) => stage.type === "form").map((stage) => stage.sectionId)).toEqual(["page_500", "page_502"]);
    const bobEngine = new NeutralFormEngine(structuredClone(form));
    bobEngine.setValue("full_name", "Bob");
    expect(bobEngine.resolveFlowPath().filter((stage) => stage.type === "form").map((stage) => stage.sectionId)).toEqual(["page_500", "page_501"]);

    const zipped = zipSync(Object.fromEntries(Object.entries(jaduFiles).map(([file, content]) => [file, strToU8(content)])));
    expect(detectFormFormat(zipped)).toBe("jadu");
    const unzipped = convertToNeutral(zipped);
    expect(unzipped.form.name).toBe("Blue Badge Application");
    expect(unzipped.form.sections.map((section) => section.title)).toEqual(["Your details", "Your address", "Your circumstances"]);
  });

  it("loads dynamic choices through a neutral lookup adapter", async () => {
    const form: NeutralForm = {
      format: "crownforms/neutral",
      version: "1.0",
      id: "lookup-test",
      name: "Lookup test",
      sections: [
        {
          id: "main",
          title: "Main",
          fields: [
            {
              key: "city",
              type: "select",
              label: "City",
              required: true,
              lookup: { source: "cities", parameters: { country: "gb" } },
            },
          ],
        },
      ],
    };
    const requests: unknown[] = [];
    const adapter: NeutralLookupAdapter = async (request) => {
      requests.push({ source: request.lookup.source, values: request.values });
      return [
        { value: "leeds", label: "Leeds" },
        { value: "york", label: "York" },
      ];
    };
    const engine = new NeutralFormEngine(form, { lookupAdapter: adapter });
    const cityField = field(form, "city");
    expect(engine.getLookupStatus("city")).toBe("idle");
    expect(engine.getFieldChoices(cityField)).toEqual([]);
    await engine.loadFieldLookup(cityField);
    expect(requests).toEqual([{ source: "cities", values: {} }]);
    expect(engine.getLookupStatus("city")).toBe("loaded");
    expect(engine.getFieldChoices(cityField)).toEqual([
      { value: "leeds", label: "Leeds" },
      { value: "york", label: "York" },
    ]);
    engine.setValue("city", "york");
    expect(engine.getSummary()[0]).toMatchObject({ label: "City", value: "York" });
    await engine.loadFieldLookup(cityField);
    expect(requests).toHaveLength(1);

    const failing = new NeutralFormEngine(form, {
      lookupAdapter: async () => {
        throw new Error("Network down");
      },
    });
    await failing.loadFieldLookup(cityField);
    expect(failing.getLookupStatus("city")).toBe("error");
    expect(failing.getLookupError("city")).toBe("Network down");
    expect(failing.getFieldChoices(cityField)).toEqual([]);
    expect(failing.validate()[0]).toMatchObject({ fieldKey: "city", message: "Select City" });
  });

  it("resolves nested AchieveForms subform token aliases", () => {
    const tree = {
      root: {
        formName: "Alias test",
        props: { id: "AF-Form-root" },
        sections: [
          {
            name: "Main",
            props: {},
            fields: [
              {
                type: "subform",
                props: { dataName: "Choose_Address", label: "Choose address", formId: "AF-Form-address", repeatable: false },
              },
              { type: "text", props: { dataName: "summary", label: "Summary", displayCondition: "{Choose_Address:flat} is 'High Street'" } },
            ],
          },
        ],
      },
      subforms: {
        "AF-Form-address": {
          formName: "Address subform",
          props: { id: "AF-Form-address" },
          sections: [{ name: "Address", props: {}, fields: [{ type: "text", props: { dataName: "flat", label: "Flat" } }] }],
        },
      },
    };
    const { form } = convertToNeutral(tree);
    const aliasMap = (form.metadata?.extensions as Record<string, unknown>).achieve as Record<string, unknown>;
    expect(aliasMap.fieldAliases).toMatchObject({ Choose_Address_flat: "flat" });
    expect(field(form, "summary").visibleWhen).toBe("text(Choose_Address_flat) == text('High Street')");
    const engine = new NeutralFormEngine(structuredClone(form));
    expect(engine.isFieldVisible(field(form, "summary"))).toBe(false);
    engine.setValue("flat", "High Street");
    expect(engine.isFieldVisible(field(form, "summary"))).toBe(true);
  });

  it("supports repeater calculations, cross-instance aggregates and computed hidden fields", () => {
    const form: NeutralForm = {
      format: "crownforms/neutral",
      version: "1.0",
      id: "aggregate-test",
      name: "Aggregate test",
      sections: [
        {
          id: "main",
          title: "Main",
          fields: [
            {
              key: "items",
              type: "repeater",
              label: "Items",
              children: [
                { key: "qty", type: "number", label: "Quantity", required: true },
                { key: "price", type: "number", label: "Price", required: true },
                { key: "lineTotal", type: "calculated", label: "Line total", formula: "number(qty) * number(price)" },
              ],
            },
            { key: "total", type: "calculated", label: "Grand total", formula: "sumBy(items, 'lineTotal')" },
            { key: "average", type: "calculated", label: "Average price", formula: "avgBy(items, 'price')" },
            { key: "highest", type: "calculated", label: "Highest price", formula: "maxBy(items, 'price')" },
            { key: "names", type: "calculated", label: "Names", formula: "joinBy(items, 'qty', ', ')" },
            { key: "count", type: "calculated", label: "Count", formula: "countBy(items, 'qty')" },
            { key: "hiddenComputed", type: "hidden", label: "Computed", formula: "concat(text(total), ' GBP')" },
            { key: "nullable", type: "hidden", label: "Nullable", formula: "empty(items) ? 'none' : 'some'" },
          ],
        },
      ],
    };
    const engine = new NeutralFormEngine(structuredClone(form));
    engine.addRepeaterItem("items");
    engine.addRepeaterItem("items");
    const [first, second] = engine.getRepeaterInstances("items");
    first!.qty = 2;
    first!.price = 5;
    second!.qty = 3;
    second!.price = 10;
    expect(engine.getValue("lineTotal", first)).toBe(10);
    expect(engine.getValue("lineTotal", second)).toBe(30);
    expect(engine.getValue("total")).toBe(40);
    expect(engine.getValue("average")).toBe(7.5);
    expect(engine.getValue("highest")).toBe(10);
    expect(engine.getValue("names")).toBe("2, 3");
    expect(engine.getValue("count")).toBe(2);
    expect(engine.getValue("hiddenComputed")).toBe("40 GBP");
    expect(engine.getValue("nullable")).toBe("some");
    const payload = engine.buildPayload(true);
    expect(payload.values.total).toBe(40);
    expect(payload.values.hiddenComputed).toBe("40 GBP");
    expect(evaluateCrownFormula("valuesBy(items, 'qty')", { resolve: (name) => (name === "items" ? [{ qty: 2 }, { qty: 3 }] : undefined) })).toEqual([2, 3]);
  });

  it("computes GOSS updateFieldValue assignments through the neutral engine", () => {
    const rwr = convertToNeutral(fs.readFileSync(path.join(CORPUS_DIR, "vendor/goss/forms/form_RWRBINORDERV2.xml"), "utf8")).form;
    const engine = new NeutralFormEngine(structuredClone(rwr));
    expect(engine.getValue("EMAILCCTO")).toBe("");
    engine.setValue("EMAIL", "ada@example.gov.uk");
    engine.setValue("FIELD143", true);
    expect(engine.getValue("EMAILCCTO")).toBe("ada@example.gov.uk");
    expect(engine.buildPayload(true).values.EMAILCCTO).toBe("ada@example.gov.uk");
    engine.setValue("FIELD143", false);
    expect(engine.getValue("EMAILCCTO")).toBe("");
  });
});
