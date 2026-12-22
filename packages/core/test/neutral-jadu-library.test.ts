import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  NeutralFormEngine,
  compileCrownFormula,
  convertToNeutral,
  detectFormFormat,
  walkNeutralFields,
  type NeutralField,
  type NeutralForm,
} from "../src";

const CORE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIBRARY_DIR = path.resolve(CORE_DIR, "../../corpus/vendor/jadu/library");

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

function convert(name: string) {
  const files = readTree(path.join(LIBRARY_DIR, name));
  return convertToNeutral(files);
}

function formulaSources(form: NeutralForm): string[] {
  const sources: string[] = [];
  for (const section of form.sections) {
    for (const value of [section.visibleWhen, section.validation]) if (value) sources.push(value);
    walkNeutralFields(section.fields, (candidate) => {
      for (const value of [candidate.visibleWhen, candidate.requiredWhen, candidate.readOnlyWhen, candidate.formula]) if (value) sources.push(value);
    });
  }
  for (const stage of form.flow?.stages ?? []) {
    if (stage.condition) sources.push(stage.condition);
    for (const route of stage.routes ?? []) if (route.when) sources.push(route.when);
    for (const action of stage.actions ?? []) if (action.when) sources.push(action.when);
  }
  return sources;
}

describe("real Jadu Library exports (CC BY-SA 4.0)", () => {
  it("converts the Basic Complaints Form with hashed component ids, conditional sections and branching", () => {
    const files = readTree(path.join(LIBRARY_DIR, "basic-complaints"));
    expect(detectFormFormat(files)).toBe("jadu");
    const result = convertToNeutral(files, {
      sourceUrl: "https://github.com/jadu/Library/blob/master/Local%20Government/Corporate/Basic%20Complaints/Basic_Complaints_Form.zip",
    });
    expect(result.sourceFormat).toBe("jadu");
    expect(result.issues.map((issue) => issue.code)).toEqual(["jadu-component-unsupported"]);
    const form = result.form;
    expect(form.name).toBe("Basic Complaints Form");
    expect(form.sections.map((section) => section.title)).toEqual(["Your Details", "Your Complaint"]);
    expect(form.sections[0]!.fields.map((candidate) => `${candidate.key}:${candidate.type}`)).toEqual([
      "First_Name:text",
      "Last_Name:text",
      "Address:unknown",
      "s7863d9926c2d59591ebc335f80563abfd7f10652:group",
      "Email:text",
      "Telephone:text",
      "Preferred_contact_method:select",
    ]);
    expect(field(form, "First_Name")).toMatchObject({ label: "First Name", required: true });
    expect(field(form, "Email").validation).toMatchObject({ pattern: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$" });
    expect(field(form, "Telephone").validation).toMatchObject({ pattern: "^[0-9+()\\-\\s]{7,}$" });
    expect(field(form, "Preferred_contact_method").options?.map((option) => option.value)).toEqual(["email", "telephone", "post"]);
    expect(field(form, "Preferred_contact_method").selectLabel).toBe("Please select");
    const conditional = field(form, "s7863d9926c2d59591ebc335f80563abfd7f10652");
    expect(conditional).toMatchObject({ type: "group", label: "Manual Address", visibleWhen: "text(Address) == '111111'" });
    expect(conditional.children?.map((child) => `${child.key}:${child.type}`)).toEqual([
      "Please_enter_your_full_address_including_postcode:textarea",
    ]);
    expect(field(form, "Address").extensions?.jadu).toMatchObject({
      component: "IntegratedComponent",
      pageId: "432",
      pageSection: "main",
    });
    expect(form.sections[1]!.fields.map((candidate) => candidate.key)).toEqual([
      "Which_area_of_the_council_is_your_contact_related_to",
      "Please_give_details_of_your_complaint",
      "What_would_you_like_us_to_do_next",
    ]);
    expect(form.flow?.start).toBe("stage-page_432");
    expect(form.flow?.stages.map((stage) => `${stage.type}:${stage.title}:${stage.next ?? "end"}`)).toEqual([
      "form:Your Details:stage-page_433",
      "form:Your Complaint:confirmation",
      "confirmation:Confirmation:end",
    ]);
    const engine = new NeutralFormEngine(form);
    expect(engine.getInitialFormStageId()).toBe("stage-page_432");
    expect(engine.getNextFormStageId("stage-page_432")).toBe("stage-page_433");
    expect(engine.evaluateCondition(conditional.visibleWhen)).toBe(false);
    engine.setValue("Address", "111111");
    expect(engine.evaluateValue(conditional.visibleWhen)).toBe(true);
    expect(formulaSources(form).filter((source) => compileCrownFormula(source).error)).toEqual([]);
  });

  it("converts the Antisocial Behaviour report with computed logics, guard rules, placeholders and email actions", () => {
    const result = convert("antisocial-behaviour-report");
    expect(result.issues.map((issue) => issue.code)).toEqual(["jadu-component-unsupported"]);
    const form = result.form;
    expect(form.name).toBe("Antisocial Behaviour Nuisance Report");
    expect(form.sections.map((section) => section.title)).toEqual(["Your Details", "Incident Details", "Additional Details"]);
    const logic = field(form, "logic_Risk_Assessment_Score");
    expect(logic).toMatchObject({ type: "hidden", label: "Risk Assessment Score", readOnly: true });
    expect(logic.formula).toContain("round(number(Who_is_this_incident_affecting)");
    expect(logic.formula).toContain("number(Do_you_know_the_offenders)");
    expect(logic.extensions?.jadu).toMatchObject({ logicId: 349, logicType: "maths", decimalPlaces: 0 });

    // Conditional section with trigger operator.
    const thirdParty = allFields(form).find((candidate) => candidate.type === "group" && candidate.label === "Third Party");
    expect(thirdParty?.visibleWhen).toBe("text(Are_you_completing_this_form_on_behalf_of_someone_else) == 'yes'");
    expect(thirdParty?.children?.map((child) => child.type)).toEqual(["text"]);

    // All question keys come from readable labels instead of Jadu hashes.
    expect(field(form, "First_Name")).toMatchObject({ type: "text", label: "First Name" });
    expect(field(form, "Please_tell_us_the_date_of_the_incident").type).toBe("date");
    expect(field(form, "How_often_are_the_incidents_occurring").type).toBe("select");

    // Rules with question-clause conditions guard their actions.
    expect(form.flow?.start).toBe("stage-page_333");
    expect(form.flow?.stages.map((stage) => `${stage.type}:${stage.next ?? "end"}`)).toEqual([
      "form:stage-page_334",
      "form:stage-page_335",
      "form:confirmation",
      "confirmation:end",
    ]);
    const confirmation = form.flow!.stages.at(-1)!;
    expect(confirmation.type).toBe("confirmation");
    const actions = confirmation.actions ?? [];
    expect(actions.map((action) => `${action.type}:${action.title}:${action.when}`)).toEqual([
      "message:Confirmation (no Email):empty(Email)",
      "email:Internal Notification:empty(Email)",
      "message:Confirmation (with Email):notEmpty(Email)",
      "email:Customer Receipt:notEmpty(Email)",
      "email:Internal Notification:notEmpty(Email)",
    ]);
    expect(actions[1]!.config).toMatchObject({ actionType: "be4e8e2d0338ca30919508fcd48c7041e43bf54a", runtime: "on-submit" });
    expect((actions[1]!.config?.mappings as Record<string, unknown>)["template-to"]).toBe("test@test.test");
    // Placeholders resolve answers and logics to neutral field keys.
    expect(actions[3]!.config?.placeholders).toMatchObject({
      "template-to": [{ field: "0", type: "answer", field_key: "Email" }],
    });
    expect(actions[4]!.config?.placeholders).toMatchObject({
      content: [
        { field: "0", type: "logic", field_key: "logic_Risk_Assessment_Score" },
        { field: "1", type: "variable" },
      ],
    });
    expect(form.submission?.emailRecipients).toEqual(["test@test.test"]);
    expect(form.submission?.replyTo).toBe("test@test.test");
    expect(form.submission?.message).toContain("Thank you for completing this antisocial behaviour nuisance report");

    // Logic value is evaluated by the neutral engine.
    const engine = new NeutralFormEngine(form);
    engine.setValue("Who_is_this_incident_affecting", "4");
    engine.setValue("How_often_are_the_incidents_occurring", "3");
    engine.setValue("How_affected_do_you_feel_by_what_has_happened", "2");
    expect(engine.getValue("logic_Risk_Assessment_Score")).toBe(9);
    expect(formulaSources(form).filter((source) => compileCrownFormula(source).error)).toEqual([]);
  });

  it("converts the Business Grant form with nested conditional sections, repeatables and branching rules", () => {
    const result = convert("business-grant");
    expect(result.issues.map((issue) => issue.code)).toEqual([
      "jadu-validation-code-unknown",
      "jadu-validation-code-unknown",
      "jadu-validation-code-unknown",
    ]);
    const form = result.form;
    expect(form.name).toBe("Coronavirus business grant");
    expect(form.sections.map((section) => section.title)).toEqual([
      "Contact details",
      "Business details",
      "Payment method",
      "Sorry, you cant continue",
      "Small Business/Retail, Hospitality and Leisure Grant Fund",
    ]);
    const conditional = field(form, "s465995a0201147e11dde43b2bf18bce1843fb9d5");
    expect(conditional).toMatchObject({
      type: "group",
      label: "Registered Number",
      visibleWhen: "text(Are_you_a_registered_company_society_or_charity) == 'yes'",
    });
    expect(conditional.children?.map((child) => child.key)).toEqual(["Registered_Company_Society_Charity_Number"]);
    expect(field(form, "s162c197ed5b06e4e80513eb29eee58e01bb50c62").children?.[0]).toMatchObject({ type: "html" });
    const repeater = field(form, "se8bc64ad72be3aab9df8a83520fcc431787eb511");
    expect(repeater).toMatchObject({ type: "repeater", label: "State Aid recieved" });
    expect(repeater.children?.map((child) => `${child.key}:${child.type}`)).toEqual([
      "Amount_of_de_minimis_aid:text",
      "Period_of_de_minimis_aid:text",
      "Organisation_providing_aid:text",
      "Nature_of_aid:text",
    ]);
    expect(field(form, "Correspondence_Postcode").extensions?.jadu).toMatchObject({ validationCode: "6" });

    // Branching: rule 2 ORs two conditions; rule 1 is the default next page.
    expect(form.flow?.start).toBe("stage-page_1330");
    const flow = form.flow!;
    const business = flow.stages.find((stage) => stage.id === "stage-page_1327")!;
    expect(business.next).toBe("stage-page_1328");
    expect(business.routes).toHaveLength(1);
    expect(business.routes![0]).toMatchObject({ next: "stage-page_1329", label: "Rule 2" });
    expect(business.routes![0]!.when).toContain("text(Is_the_property_used_for_personal_use) == 'yes'");
    expect(business.routes![0]!.when).toContain("number(Rateable_value_of_the_property_where_the_grant_is_sought_if_known) >= 51000");
    expect(business.routes![0]!.when).toContain(" or ");
    expect(flow.stages.find((stage) => stage.id === "stage-page_1330")).toMatchObject({ next: "stage-page_1326" });
    expect(flow.stages.find((stage) => stage.id === "stage-page_1329")).toMatchObject({ next: "stage-page_1328" });

    // Engine takes the eligible and dead-end paths from live answers.
    const deadEnd = new NeutralFormEngine(structuredClone(form));
    deadEnd.setValue("Is_the_property_used_for_personal_use", "yes");
    expect(deadEnd.resolveFlowPath().filter((stage) => stage.type === "form").map((stage) => stage.id)).toEqual([
      "stage-page_1330",
      "stage-page_1326",
      "stage-page_1327",
      "stage-page_1329",
      "stage-page_1328",
    ]);
    const eligible = new NeutralFormEngine(structuredClone(form));
    eligible.setValue("Is_the_property_used_for_personal_use", "no");
    eligible.setValue("Rateable_value_of_the_property_where_the_grant_is_sought_if_known", "12000");
    expect(eligible.resolveFlowPath().filter((stage) => stage.type === "form").map((stage) => stage.id)).toEqual([
      "stage-page_1330",
      "stage-page_1326",
      "stage-page_1327",
      "stage-page_1328",
    ]);
    expect(formulaSources(form).filter((source) => compileCrownFormula(source).error)).toEqual([]);
  });
});
