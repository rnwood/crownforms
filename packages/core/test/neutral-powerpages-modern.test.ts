import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  convertAllToNeutral,
  convertToNeutral,
  detectFormFormat,
  exportNeutralToPowerPages,
  exportNeutralToPowerPagesZip,
  walkNeutralFields,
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
  const fields: NeutralField[] = [];
  for (const section of form.sections) walkNeutralFields(section.fields, (field) => fields.push(field));
  return fields;
}

const syntheticFiles = readTree(path.join(CORPUS_DIR, "vendor/power-pages/synthetic-metadata"));
const syntheticResults = convertAllToNeutral(syntheticFiles);
const contact = syntheticResults.find((result) => result.form.name === "Contact Us")!.form;
const application = syntheticResults.find((result) => result.form.name === "Service Application")!.form;

const modernContact: Record<string, string> = {
  "basic-forms/modern-contact/modern-contact.basicform.yml": [
    "id: 44444444-4444-4444-8444-444444444444",
    "name: Modern contact",
    "entityname: contact",
    "formname: Contact",
    "mode: 100000000",
    "successmessage: '[{\"LCID\":1033,\"Value\":\"Thanks from modern\"}]'",
    "submitbuttontext: '[{\"LCID\":1033,\"Value\":\"Send now\"}]'",
    "redirecturl: https://example.gov.uk/modern-thanks",
    "instructions: '[{\"LCID\":1033,\"Value\":\"Modern instructions\"}]'",
    "",
  ].join("\n"),
  // Modern metadata without the parent lookup: associated by folder.
  "basic-forms/modern-contact/modern-contact.basicform.basicformmetadata.yml": [
    "- id: 44444444-4444-4444-8444-444444444401",
    "  attributelogicalname: fullname",
    "  type: Attribute",
    "  label: '[{\"LCID\":1033,\"Value\":\"Full name\"}]'",
    "  fieldisrequired: true",
    "  requiredfieldvalidationerrormessage: '[{\"LCID\":1033,\"Value\":\"Enter your full name\"}]'",
    "- id: 44444444-4444-4444-8444-444444444402",
    "  attributelogicalname: emailaddress1",
    "  type: 100000000",
    "  label: '[{\"LCID\":1033,\"Value\":\"Email address\"}]'",
    "  useattributedescriptionproperty: true",
    "- id: 44444444-4444-4444-8444-444444444403",
    "  attributelogicalname: description",
    "  type: 100000000",
    "  label: '[{\"LCID\":1033,\"Value\":\"Details\"}]'",
    "  validationregularexpression: '^[A-Za-z ]+$'",
    "  validationregularexpressionerrormessage: '[{\"LCID\":1033,\"Value\":\"Letters only\"}]'",
    "",
  ].join("\n"),
  "entity-schema.json": JSON.stringify(
    {
      entities: {
        contact: {
          displayName: "Contact",
          attributes: {
            fullname: { type: "String", displayName: "Full Name", maxLength: 80 },
            emailaddress1: { type: "String", displayName: "Email", description: "We reply here" },
            description: { type: "Memo", displayName: "Description" },
          },
        },
      },
    },
    null,
    2,
  ),
};

const modernMultistep: Record<string, string> = {
  // Structures as `content` as the enhanced data model export can wrap it, with
  // steps nested under webFormSteps rather than in separate files.
  "advanced-forms/modern-flow/modern-flow.advancedform.yml": [
    "id: 55555555-5555-4555-8555-555555555555",
    "name: Modern flow",
    "startstep: step-1-id",
    "progressindicatorenabled: true",
    "content:",
    "  webFormSteps:",
    "    - id: step-1-id",
    "      name: First step",
    "      type: LoadForm",
    "      targetentitylogicalname: contact",
    "      formname: Contact",
    "      nextstep: step-2-id",
    "      metadata:",
    "        - id: meta-1",
    "          attributelogicalname: fullname",
    "          type: Attribute",
    "          label: '[{\"LCID\":1033,\"Value\":\"Full name\"}]'",
    "          fieldisrequired: true",
    "    - id: step-2-id",
    "      name: Eligible?",
    "      type: condition",
    "      condition: ce_eligible == true",
    "      nextstep: step-3-id",
    "      conditiondefaultnextstep: step-4-id",
    "    - id: step-3-id",
    "      name: More details",
    "      type: load_tab",
    "      targetentitylogicalname: contact",
    "      formname: Contact",
    "      mode: 100000002",
    "      metadata:",
    "        - id: meta-2",
    "          attributelogicalname: description",
    "          label: '[{\"LCID\":1033,\"Value\":\"More details\"}]'",
    "          type: 100000000",
    "    - id: step-4-id",
    "      name: Not eligible",
    "      type: redirect",
    "      redirecturl: https://example.gov.uk/not-eligible",
    "",
  ].join("\n"),
  "entity-schema.json": modernContact["entity-schema.json"]!,
};

describe("Power Pages modern (enhanced data model) schema", () => {
  it("exports classic and modern packages for the same form and re-imports both", () => {
    const classic = exportNeutralToPowerPages(contact);
    const modern = exportNeutralToPowerPages(contact, { schema: "modern" });
    expect(classic.schema).toBe("classic");
    expect(modern.schema).toBe("modern");
    expect(classic.issues).toEqual([]);
    expect(modern.issues).toEqual([]);
    const classicYaml = classic.files["basic-forms/contact-us/contact-us.basicform.yml"]!;
    const modernYaml = modern.files["basic-forms/contact-us/contact-us.basicform.yml"]!;
    expect(classicYaml).toMatch(/^adx_entityformid:/m);
    expect(modernYaml).not.toMatch(/^\s*adx_/m);
    expect(modernYaml).toMatch(/^id: [0-9a-f-]{36}$/m);
    const modernId = /^id: (.+)$/m.exec(modernYaml)![1]!.trim();
    expect(modernYaml).toMatch(/^entityname: crownforms_/m);
    expect(modernYaml).toMatch(/^formname: Contact Us$/m);
    const modernMeta = modern.files["basic-forms/contact-us/contact-us.basicform.basicformmetadata.yml"]!;
    expect(modernMeta).not.toMatch(/^\s*adx_/m);
    expect(modernMeta).toContain(`entityform: ${modernId}`);
    expect(modernMeta).toMatch(/^\s+attributelogicalname: firstname$/m);

    // Re-import of the modern package reproduces fields, options and flow.
    const reimported = convertAllToNeutral(modern.files);
    expect(reimported).toHaveLength(1);
    const form = reimported[0]!.form;
    expect(form.name).toBe("Contact Us");
    expect(allFields(form).map((field) => `${field.key}:${field.type}`)).toEqual(
      allFields(contact).map((field) => `${field.key}:${field.type}`),
    );
    expect(allFields(form).map((field) => field.label)).toEqual(allFields(contact).map((field) => field.label));
    expect(form.flow?.stages.map((stage) => stage.type)).toEqual(["form", "confirmation"]);
    expect(form.submission).toMatchObject({
      continueLabel: "Send enquiry",
      redirectUrl: "https://example.gov.uk/thank-you",
      message: "Thank you for submitting Contact Us.",
    });

    // Advanced (multistep) package: modern keys, conditions, redirects and metadata survive.
    const modernAdvanced = exportNeutralToPowerPages(application, { schema: "modern" });
    expect(modernAdvanced.issues).toEqual([]);
    const advancedYaml = modernAdvanced.files["advanced-forms/service-application/service-application.advancedform.yml"]!;
    expect(advancedYaml).not.toMatch(/^\s*adx_/m);
    expect(advancedYaml).toMatch(/^id: [0-9a-f-]{36}$/m);
    expect(advancedYaml).toMatch(/^startstep: [0-9a-f-]{36}$/m);
    const stepFiles = Object.entries(modernAdvanced.files).filter(([file]) => file.endsWith(".advancedformstep.yml"));
    expect(stepFiles).toHaveLength(4);
    for (const [, yaml] of stepFiles) expect(yaml).not.toMatch(/^\s*adx_/m);
    const reimportedAdvanced = convertToNeutral(modernAdvanced.files).form;
    expect(reimportedAdvanced.name).toBe("Service Application");
    expect(reimportedAdvanced.flow?.stages.map((stage) => stage.type)).toEqual(["form", "condition", "form", "redirect", "confirmation"]);
    expect(allFields(reimportedAdvanced).map((field) => `${field.key}:${field.type}`)).toEqual(
      allFields(application).map((field) => `${field.key}:${field.type}`),
    );

    // ZIP export in modern shape detects and converts as a package.
    const zip = exportNeutralToPowerPagesZip(application, { schema: "modern" });
    expect(detectFormFormat(zip)).toBe("powerpages");
    expect(convertToNeutral(zip).form.flow?.stages.map((stage) => stage.type)).toEqual([
      "form",
      "condition",
      "form",
      "redirect",
      "confirmation",
    ]);
  });

  it("converts a modern basic form with flat content keys, string option values and folder-linked metadata", () => {
    expect(detectFormFormat(modernContact)).toBe("powerpages");
    const results = convertAllToNeutral(modernContact);
    expect(results).toHaveLength(1);
    const form = results[0]!.form;
    expect(results[0]!.issues).toEqual([]);
    expect(form.name).toBe("Modern contact");
    expect(form.submission).toMatchObject({
      continueLabel: "Send now",
      redirectUrl: "https://example.gov.uk/modern-thanks",
      message: "Thanks from modern",
    });
    expect(form.sections[0]!.description).toBe("Modern instructions");
    expect(allFields(form).map((field) => `${field.key}:${field.type}`)).toEqual([
      "fullname:text",
      "emailaddress1:text",
      "description:textarea",
    ]);
    const fullname = allFields(form)[0]!;
    expect(fullname).toMatchObject({ label: "Full name", required: true, requiredMessage: "Enter your full name" });
    expect(fullname.validation).toMatchObject({ maxLength: 80 });
    const email = allFields(form)[1]!;
    expect(email).toMatchObject({ label: "Email address", hint: "We reply here" });
    const description = allFields(form)[2]!;
    expect(description.validation).toMatchObject({ pattern: "^[A-Za-z ]+$", patternMessage: "Letters only" });
    expect(form.flow?.stages.map((stage) => stage.type)).toEqual(["form", "confirmation"]);
    const actions = form.flow?.stages.at(-1)?.actions ?? [];
    expect(actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "message", config: { message: "Thanks from modern" } }),
        expect.objectContaining({ type: "redirect", config: expect.objectContaining({ url: "https://example.gov.uk/modern-thanks" }) }),
      ]),
    );
  });

  it("converts a modern multistep form with nested webFormSteps, content wrapper, embedded metadata and string step types", () => {
    const results = convertAllToNeutral(modernMultistep);
    expect(results).toHaveLength(1);
    const result = results[0]!;
    expect(result.issues).toEqual([]);
    const form = result.form;
    expect(form.name).toBe("Modern flow");
    expect(form.flow?.stages.map((stage) => `${stage.type}:${stage.title}`)).toEqual([
      "form:First step",
      "condition:Eligible?",
      "form:More details",
      "redirect:Not eligible",
      "confirmation:Confirmation",
    ]);
    const [first, condition, more, redirect] = form.flow!.stages;
    expect(form.flow?.start).toBe(first!.id);
    expect(first).toMatchObject({ type: "form", sectionId: form.sections[0]!.id });
    expect(condition).toMatchObject({ type: "condition", condition: "ce_eligible == true" });
    expect(condition!.routes).toEqual([
      expect.objectContaining({ when: "ce_eligible == true", next: more!.id }),
      expect.objectContaining({ next: redirect!.id }),
    ]);
    expect(more).toMatchObject({ type: "form", sectionId: form.sections[1]!.id, next: "confirmation" });
    expect(redirect!.actions?.[0]).toMatchObject({
      type: "redirect",
      config: expect.objectContaining({ url: "https://example.gov.uk/not-eligible" }),
    });
    expect(form.sections).toHaveLength(2);
    expect(allFields(form).map((field) => `${field.key}:${field.type}:${field.label}`)).toEqual([
      "fullname:text:Full name",
      "description:textarea:More details",
    ]);
    expect(allFields(form)[0]).toMatchObject({ required: true });
  });
});
