import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FormEngine,
  compileCrownFormula,
  convertAllToNeutral,
  convertToNeutral,
  detectFormFormat,
  evaluateCrownFormula,
  exportNeutralToAchieveTree,
  exportNeutralToPowerPages,
  exportNeutralToPowerPagesZip,
  formatAchieveExpression,
  parseCrownFormula,
  type NeutralField,
  type NeutralForm,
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
  const result: NeutralField[] = [];
  const walk = (fields: NeutralField[]): void => {
    for (const field of fields) {
      result.push(field);
      if (field.children) walk(field.children);
    }
  };
  for (const section of form.sections) walk(section.fields);
  return result;
}

const syntheticForms = convertAllToNeutral(readTree(path.join(CORPUS_DIR, "vendor/power-pages/synthetic-metadata"))).map((result) => result.form);
const contact = syntheticForms.find((form) => form.name === "Contact Us")!;
const application = syntheticForms.find((form) => form.name === "Service Application")!;

describe("neutral reverse export", () => {
  it("exports neutral expressions and forms to AchieveForms trees that convert back and run", () => {
    expect(formatAchieveExpression(parseCrownFormula("status == 'open' and amount > 100"))).toBe("(({status}) is ('open')) and (({amount}) > (100))");
    expect(formatAchieveExpression(parseCrownFormula("not (description == 'x')"))).toBe("not (({description}) is ('x'))");
    expect(formatAchieveExpression(parseCrownFormula("lower(name) == 'ada'"))).toBe("(lowerstr({name})) is ('ada')");
    expect(formatAchieveExpression(parseCrownFormula("notEmpty(code)"))).toBe("({code}) hasvaluelist");

    const exported = exportNeutralToAchieveTree(contact);
    expect(exported.root.formName).toBe("Contact Us");
    expect(exported.root.sections).toHaveLength(1);
    expect(exported.root.sections[0]!.fields.map((field) => `${field.props.dataName}:${field.type}`)).toEqual([
      "firstname:text",
      "lastname:text",
      "emailaddress1:text",
      "telephone2:text",
      "pqvd_service:select",
      "description:textarea",
      "pqvd_consent:checkbox",
    ]);
    const firstname = exported.root.sections[0]!.fields[0]!;
    expect(firstname.props).toMatchObject({ label: "First name", mandatory: true, mandatoryMessage: "Enter your first name" });
    const lastname = exported.root.sections[0]!.fields[1]!;
    expect(lastname.props.validationMask).toBe("/^[A-Za-z -]+$/");
    expect(lastname.props.validationMaskMessage).toBe("Use letters, spaces and hyphens only");
    const service = exported.root.sections[0]!.fields[4]!;
    expect(service.props.listOfValues?.map((option) => [option.value, option.label])).toEqual([
      ["bins", "Bins and recycling"],
      ["housing", "Housing"],
      ["council_tax", "Council tax"],
    ]);
    const roundTripped = convertToNeutral(exported);
    expect(roundTripped.issues.filter((issue) => issue.severity === "error")).toEqual([]);
    expect(roundTripped.form.sections[0]!.fields.map((field) => field.key)).toEqual([
      "firstname",
      "lastname",
      "emailaddress1",
      "telephone2",
      "pqvd_service",
      "description",
      "pqvd_consent",
    ]);
    expect(roundTripped.form.sections[0]!.fields[1]!.validation?.pattern).toBe("^[A-Za-z -]+$");
    expect(roundTripped.form.sections[0]!.fields[4]!.options).toHaveLength(3);

    // The exported tree is accepted by the existing AchieveForms runtime.
    const engine = new FormEngine(exported, { validateOnInit: false });
    const snapshot = engine.getSnapshot();
    expect(snapshot.sections.length).toBeGreaterThanOrEqual(1);
    expect(snapshot.sections[0]!.fields.length).toBe(7);
  });

  it("exports nested groups, repeaters, conditions and repeat limits to AchieveForms", () => {
    const form: NeutralForm = {
      format: "crownforms/neutral",
      version: "1.0",
      id: "export-nested",
      name: "Export nested",
      sections: [
        {
          id: "main",
          title: "Main",
          fields: [
            {
              key: "status",
              type: "select",
              label: "Status",
              options: [
                { value: "open", label: "Open" },
                { value: "closed", label: "Closed" },
              ],
            },
            {
              key: "amount",
              type: "number",
              label: "Amount",
              visibleWhen: "status == 'open' and amount > 100",
              validation: { min: 0, max: 1000, minMessage: "Too small", maxMessage: "Too large" },
            },
            {
              key: "items",
              type: "repeater",
              label: "Items",
              minItems: 1,
              maxItems: 3,
              children: [{ key: "item_name", type: "text", label: "Item name", required: true }],
            },
            {
              key: "profile",
              type: "group",
              label: "Profile",
              children: [{ key: "note", type: "textarea", label: "Note" }],
            },
          ],
        },
      ],
    };
    const tree = exportNeutralToAchieveTree(form);
    expect(Object.keys(tree.subforms)).toHaveLength(2);
    const amount = tree.root.sections[0]!.fields[1]!;
    expect(amount.props.displayCondition).toContain("{status}");
    expect(amount.props.displayCondition).toContain("{amount}");
    expect(amount.props.minimumValue).toBe(0);
    expect(amount.props.maximumValue).toBe(1000);
    const repeater = tree.root.sections[0]!.fields[2]!;
    expect(repeater.type).toBe("subform");
    expect(repeater.props).toMatchObject({ repeatable: true, minimumRepeats: 1, maximumRepeats: 3 });
    const roundTripped = convertToNeutral(tree).form;
    const fields = allFields(roundTripped);
    const roundAmount = fields.find((field) => field.key === "amount")!;
    expect(roundAmount.visibleWhen).toBe("text(status) == text('open') and amount > 100");
    expect(compileCrownFormula(roundAmount.visibleWhen!).error).toBeUndefined();
    expect(evaluateCrownFormula(roundAmount.visibleWhen!, { resolve: (name) => (name === "status" ? "open" : name === "amount" ? 200 : undefined) })).toBe(true);
    expect(evaluateCrownFormula(roundAmount.visibleWhen!, { resolve: (name) => (name === "status" ? "open" : name === "amount" ? 50 : undefined) })).toBe(false);
    const roundRepeater = fields.find((field) => field.type === "repeater")!;
    expect(roundRepeater).toMatchObject({ minItems: 1, maxItems: 3 });
    expect(roundRepeater.children?.map((child) => child.key)).toEqual(["item_name"]);
    expect(fields.some((field) => field.type === "group" && field.children?.[0]?.key === "note")).toBe(true);
  });

  it("exports Power Pages basics, multistep forms, conditions, redirects and metadata as a re-importable package", () => {
    const basic = exportNeutralToPowerPages(contact);
    expect(basic.issues).toEqual([]);
    expect(Object.keys(basic.files).sort()).toEqual([
      "basic-forms/contact-us/contact-us.basicform.basicformmetadata.yml",
      "basic-forms/contact-us/contact-us.basicform.yml",
      "entity-schema.json",
    ]);
    const reimportedBasic = convertAllToNeutral(basic.files);
    expect(reimportedBasic).toHaveLength(1);
    const basicForm = reimportedBasic[0]!.form;
    expect(basicForm.name).toBe("Contact Us");
    expect(basicForm.sections[0]!.fields.map((field) => `${field.key}:${field.type}`)).toEqual([
      "firstname:text",
      "lastname:text",
      "emailaddress1:text",
      "telephone2:text",
      "pqvd_service:select",
      "description:textarea",
      "pqvd_consent:checkbox",
    ]);
    expect(basicForm.sections[0]!.fields[0]).toMatchObject({ label: "First name", required: true, requiredMessage: "Enter your first name" });
    expect(basicForm.sections[0]!.fields[1]!.validation).toMatchObject({ pattern: "^[A-Za-z -]+$", patternMessage: "Use letters, spaces and hyphens only" });
    expect(basicForm.sections[0]!.fields[4]!.options?.map((option) => option.value)).toEqual(["bins", "housing", "council_tax"]);
    expect(basicForm.flow?.stages.map((stage) => stage.type)).toEqual(["form", "confirmation"]);
    expect(basicForm.flow?.stages.at(-1)?.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "message", config: { message: "Thank you for submitting Contact Us." } }),
        expect.objectContaining({ type: "redirect", config: expect.objectContaining({ url: "https://example.gov.uk/thank-you" }) }),
      ]),
    );
    expect(basicForm.submission).toMatchObject({ continueLabel: "Send enquiry", redirectUrl: "https://example.gov.uk/thank-you" });

    const advanced = exportNeutralToPowerPages(application);
    expect(advanced.issues).toEqual([]);
    expect(Object.keys(advanced.files).some((file) => file.endsWith(".advancedform.yml"))).toBe(true);
    expect(Object.keys(advanced.files).filter((file) => file.endsWith(".advancedformstep.yml"))).toHaveLength(4);
    expect(Object.keys(advanced.files).filter((file) => file.endsWith(".advancedformmetadata.yml")).length).toBeGreaterThanOrEqual(2);
    const reimportedAdvanced = convertToNeutral(advanced.files).form;
    expect(reimportedAdvanced.name).toBe("Service Application");
    expect(reimportedAdvanced.flow?.stages.map((stage) => `${stage.type}:${stage.title}`)).toEqual([
      "form:1 - Applicant Details",
      "condition:2 - Eligible?",
      "form:3 - Eligible Details",
      "redirect:4 - Not Eligible",
      "confirmation:Confirmation",
    ]);
    expect(allFields(reimportedAdvanced).map((field) => `${field.key}:${field.type}`)).toEqual([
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
    expect(reimportedAdvanced.sections[0]!.fields[0]).toMatchObject({ label: "Applicant name", required: true, requiredMessage: "Enter the applicant name" });
    expect(reimportedAdvanced.sections[0]!.fields[2]!.validation).toMatchObject({ min: 1, max: 10 });
    expect(reimportedAdvanced.sections[0]!.fields[6]!.defaultValue).toBe("APP-001");
    const condition = reimportedAdvanced.flow!.stages[1]!;
    expect(condition.condition).toBe("pqvd_eligible == true");
    expect(condition.routes?.map((route) => `${route.when ?? "default"}->${route.next}`)).toEqual([
      `pqvd_eligible == true->${reimportedAdvanced.flow!.stages[2]!.id}`,
      `default->${reimportedAdvanced.flow!.stages[3]!.id}`,
    ]);
    const redirect = reimportedAdvanced.flow!.stages[3]!;
    expect(redirect.actions?.[0]).toMatchObject({ type: "redirect", config: expect.objectContaining({ url: "https://example.gov.uk/not-eligible" }) });
    expect(allFields(reimportedAdvanced).every((field) => !field.formula || compileCrownFormula(field.formula).error === undefined)).toBe(true);
    // Re-export of the re-imported package is stable in structure.
    const secondExport = exportNeutralToPowerPages(reimportedAdvanced);
    expect(secondExport.issues).toEqual([]);
    expect(Object.keys(secondExport.files).filter((file) => file.endsWith(".advancedformstep.yml"))).toHaveLength(4);

    // Power Pages ZIP export can be converted back directly as a package.
    const zip = exportNeutralToPowerPagesZip(application);
    expect(detectFormFormat(zip)).toBe("powerpages");
    const fromZip = convertToNeutral(zip);
    expect(fromZip.form.name).toBe("Service Application");
    expect(fromZip.form.flow?.stages.map((stage) => stage.type)).toEqual(["form", "condition", "form", "redirect", "confirmation"]);
  });
});
