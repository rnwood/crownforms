import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  compileCrownFormula,
  convertToNeutral,
  detectFormFormat,
  evaluateCrownFormula,
  jaduFilesToNeutral,
  jaduZipToNeutral,
  walkNeutralFields,
  type NeutralField,
  type NeutralForm,
} from "../src";
import { exportNeutralToGoss, exportNeutralToGossXml } from "../src/neutral/goss-export";
import { exportNeutralToJaduFiles, exportNeutralToJaduZip } from "../src/neutral/jadu-export";

const EMAIL_PATTERN = "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$";
const PHONE_PATTERN = "^[0-9+()\\-\\s]{7,}$";

function allFields(form: NeutralForm): NeutralField[] {
  const fields: NeutralField[] = [];
  for (const section of form.sections) walkNeutralFields(section.fields, (field) => fields.push(field));
  return fields;
}

function findField(form: NeutralForm, key: string): NeutralField {
  const found = allFields(form).find((field) => field.key === key);
  if (!found) throw new Error(`Missing field ${key}`);
  return found;
}

function issueCodes(issues: Array<{ code: string }>): string[] {
  return [...new Set(issues.map((issue) => issue.code))].sort();
}

const gossForm: NeutralForm = {
  format: "crownforms/neutral",
  version: "1.0",
  id: "goss-test",
  name: "Goss Test",
  title: "Goss Test",
  description: "A & B <test> ]]> end",
  sections: [
    {
      id: "applicant",
      title: "Applicant details",
      fields: [
        {
          key: "full_name",
          type: "text",
          label: "Full name",
          hint: "As on passport",
          defaultValue: "Ada",
          required: true,
          requiredMessage: "Enter your name",
          validation: { pattern: "^[A-Za-z ]+$", patternMessage: "Letters only", maxLength: 50, maxLengthMessage: "Too long" },
        },
        { key: "bio", type: "textarea", label: "Bio", layout: { rows: 4, columns: 30 }, validation: { maxLength: 200 } },
        { key: "age", type: "number", label: "Age", validation: { min: 18, max: 120 } },
        {
          key: "status",
          type: "select",
          label: "Status",
          selectLabel: "Choose one",
          required: true,
          options: [
            { value: "open", label: "Open" },
            { value: "closed", label: "Closed" },
          ],
        },
        {
          key: "contact",
          type: "radio",
          label: "Contact method",
          layout: { displayStyle: "inline" },
          options: [
            { value: "email", label: "Email" },
            { value: "post", label: "Post" },
          ],
        },
        { key: "agree", type: "checkbox", label: "I agree", required: true, defaultValue: true },
        { key: "secret", type: "hidden", label: "Secret", defaultValue: "xyz" },
        { key: "notes", type: "static", label: "Notes", content: "Bring ID ]]> & <tag>" },
        { key: "intro", type: "html", label: "Intro", content: "<b>Hello</b>" },
        { key: "divider", type: "divider", label: "" },
        { key: "heading", type: "heading", label: "Section heading" },
        {
          key: "details",
          type: "group",
          label: "Details",
          children: [{ key: "other", type: "text", label: "Other", visibleWhen: "status == 'open'" }],
        },
        {
          key: "reason",
          type: "textarea",
          label: "Reason",
          visibleWhen: "status != 'closed'",
          requiredWhen: "agree",
          readOnlyWhen: "status == 'open'",
        },
      ],
    },
    {
      id: "confirm",
      title: "Confirm",
      fields: [{ key: "summary", type: "calculated", label: "Summary", formula: "number(age) + 1", readOnly: true }],
    },
  ],
  submission: {
    message: "Thanks!",
    continueLabel: "Send",
    emailRecipients: ["team@example.gov.uk"],
    replyTo: "noreply@example.gov.uk",
    redirectUrl: "https://example.gov.uk/done",
  },
  flow: {
    id: "goss-test-flow",
    start: "applicant",
    stages: [
      { id: "applicant", title: "Applicant details", type: "form", sectionId: "applicant", next: "confirm" },
      { id: "confirm", title: "Confirm", type: "form", sectionId: "confirm", next: "confirmation" },
      {
        id: "confirmation",
        title: "Confirmation",
        type: "confirmation",
        next: null,
        actions: [
          { id: "msg", type: "message", title: "Thanks", config: { message: "Thanks for applying" } },
          {
            id: "mail",
            type: "email",
            title: "Email service",
            config: {
              to: "team@example.gov.uk",
              from: "noreply@example.gov.uk",
              subject: "Application",
              body: "We received it",
            },
          },
          { id: "db", type: "database", title: "Save", config: { name: "SAVE_RECORD", properties: "CaseRecord" } },
          { id: "custom", type: "custom", title: "Notify", config: { name: "NOTIFY_TEAM", properties: "TeamClass" } },
        ],
      },
    ],
  },
};

describe("GOSS reverse export", () => {
  it("round-trips fields, choices, validation, visibility, formulas and actions", () => {
    const exported = exportNeutralToGoss(gossForm);
    const xml = exportNeutralToGossXml(gossForm);
    expect(xml).toBe(exported.xml);
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<icm version="');
    expect(xml).toContain("<![CDATA[");
    // The CDATA payload never contains a raw terminator sequence.
    const cdata = /<!\[CDATA\[([\s\S]*?)\]\]>/.exec(xml)![1]!;
    expect(cdata).not.toContain("]]>");
    expect(cdata).toContain("]]\\u003e");

    expect(detectFormFormat(xml)).toBe("goss");
    const result = convertToNeutral(xml);
    expect(result.sourceFormat).toBe("goss");
    expect(result.issues.filter((issue) => issue.severity === "error")).toEqual([]);
    const form = result.form;

    expect(form.id).toBe("goss-test");
    expect(form.name).toBe("Goss Test");
    expect(form.title).toBe("Goss Test");
    expect(form.description).toBe("A & B <test> ]]> end");
    expect(form.sections.map((section) => section.id)).toEqual(["applicant", "confirm"]);
    expect(form.sections.map((section) => section.title)).toEqual(["Applicant details", "Confirm"]);

    const fullName = findField(form, "full_name");
    expect(fullName).toMatchObject({
      type: "text",
      label: "Full name",
      hint: "As on passport",
      defaultValue: "Ada",
      required: true,
      requiredMessage: "Enter your name",
    });
    expect(fullName.validation).toMatchObject({ pattern: "^[A-Za-z ]+$", maxLength: 50 });

    expect(findField(form, "bio")).toMatchObject({ type: "textarea", layout: { rows: 4, columns: 30 } });
    expect(findField(form, "bio").validation?.maxLength).toBe(200);
    // GOSS has no native number type; the value is preserved as text with a warning.
    expect(findField(form, "age").type).toBe("text");
    expect(exported.issues.map((issue) => issue.code)).toContain("goss-export-field-type-degraded");
    expect(exported.issues.map((issue) => issue.code)).toContain("goss-export-validation-range-unsupported");

    const status = findField(form, "status");
    expect(status.type).toBe("select");
    expect(status.selectLabel).toBe("Choose one");
    expect(status.required).toBe(true);
    expect(status.options?.map((option) => [option.value, option.label])).toEqual([
      ["open", "Open"],
      ["closed", "Closed"],
    ]);
    const contact = findField(form, "contact");
    expect(contact.type).toBe("radio");
    expect(contact.layout?.displayStyle).toBe("inline");
    expect(contact.options?.map((option) => option.value)).toEqual(["email", "post"]);

    expect(findField(form, "agree")).toMatchObject({ type: "checkbox", required: true, defaultValue: true });
    expect(findField(form, "secret")).toMatchObject({ type: "hidden", hidden: true, defaultValue: "xyz" });
    expect(findField(form, "notes")).toMatchObject({ type: "static", label: "Notes", content: "Bring ID ]]> & <tag>" });
    expect(findField(form, "intro")).toMatchObject({ type: "html", label: "Intro", content: "<b>Hello</b>" });
    expect(findField(form, "divider").type).toBe("divider");
    expect(findField(form, "heading")).toMatchObject({ type: "heading", label: "Section heading" });

    const details = findField(form, "details");
    expect(details.type).toBe("group");
    expect(details.children?.map((child) => child.key)).toEqual(["other"]);
    expect(findField(form, "other").visibleWhen).toBe("status == 'open'");
    expect(findField(form, "reason").visibleWhen).toBe("status != 'closed'");

    const summary = findField(form, "summary");
    expect(summary.formula).toBeDefined();
    expect(summary.formula).toContain("age");
    expect(compileCrownFormula(summary.formula!).error).toBeUndefined();
    expect(evaluateCrownFormula(summary.formula!, { resolve: (name) => (name === "age" ? 4 : undefined) })).toBe("5");

    expect(form.submission).toMatchObject({
      message: "Thanks!",
      continueLabel: "Send",
      emailRecipients: ["team@example.gov.uk"],
      replyTo: "noreply@example.gov.uk",
    });
    expect(form.submission?.redirectUrl).toBeUndefined();

    const actions = form.flow!.stages.at(-1)!.actions ?? [];
    expect(actions.map((action) => action.type)).toEqual(["message", "message", "email", "database", "custom", "custom"]);
    expect(actions.filter((action) => action.type === "message").map((action) => action.config?.message)).toEqual([
      "Thanks for applying",
      "Thanks!",
    ]);
    expect(actions.find((action) => action.type === "email")?.config).toMatchObject({
      to: "team@example.gov.uk",
      from: "noreply@example.gov.uk",
      subject: "Application",
      body: "We received it",
    });
    expect(actions.find((action) => action.type === "database")?.config).toMatchObject({
      name: "SAVE_RECORD",
      properties: "CaseRecord",
      rawType: "ACTIONDATABASE",
    });
    expect(actions.find((action) => action.type === "custom" && action.config?.rawType === "ACTIONCUSTOM")?.config).toMatchObject({
      name: "NOTIFY_TEAM",
      properties: "TeamClass",
      rawType: "ACTIONCUSTOM",
    });
    expect(actions.find((action) => action.config?.rawType === "ACTIONREDIRECT")?.config).toMatchObject({
      properties: "https://example.gov.uk/done",
      rawType: "ACTIONREDIRECT",
    });

    const codes = issueCodes(exported.issues);
    expect(codes).toContain("goss-export-required-when-unsupported");
    expect(codes).toContain("goss-export-readonly-when-unsupported");
    expect(codes).toContain("goss-export-action-type-approximated");
    // Deterministic output for the same input.
    expect(exportNeutralToGossXml(gossForm)).toBe(xml);
  });

  it("warns deterministically about unsupported flow and field features", () => {
    const form: NeutralForm = {
      format: "crownforms/neutral",
      version: "1.0",
      id: "goss-unsupported",
      name: "Goss Unsupported",
      sections: [
        {
          id: "main",
          title: "Main",
          visibleWhen: "agree == true",
          fields: [
            { key: "agree", type: "checkbox", label: "Agree" },
            {
              key: "items",
              type: "repeater",
              label: "Items",
              minItems: 1,
              maxItems: 2,
              children: [{ key: "name", type: "text", label: "Name" }],
            },
            { key: "go", type: "button", label: "Go" },
            { key: "code", type: "text", label: "Code", requiredWhen: "agree", readOnlyWhen: "agree" },
          ],
        },
      ],
      flow: {
        start: "check",
        stages: [
          {
            id: "check",
            title: "Check",
            type: "condition",
            condition: "agree == true",
            routes: [
              { when: "agree == true", next: "main" },
              { next: "confirmation" },
            ],
          },
          { id: "main", title: "Main", type: "form", sectionId: "main", next: "confirmation" },
          {
            id: "confirmation",
            title: "Confirmation",
            type: "confirmation",
            next: null,
            actions: [
              { id: "hook", type: "webhook", title: "Webhook", config: { url: "https://example.gov.uk/hook" } },
              { id: "redir", type: "redirect", title: "Redirect", config: { url: "https://example.gov.uk/bye" } },
            ],
          },
        ],
      },
    };
    const exported = exportNeutralToGoss(form);
    const codes = issueCodes(exported.issues);
    expect(codes).toEqual(
      expect.arrayContaining([
        "goss-export-section-visibility-unsupported",
        "goss-export-repeater-flattened",
        "goss-export-button-omitted",
        "goss-export-required-when-unsupported",
        "goss-export-readonly-when-unsupported",
        "goss-export-flow-stage-unsupported",
        "goss-export-flow-routes-unsupported",
        "goss-export-flow-condition-unsupported",
        "goss-export-flow-start-unsupported",
        "goss-export-action-type-approximated",
      ]),
    );

    const roundTripped = convertToNeutral(exported.xml).form;
    expect(roundTripped.sections.map((section) => section.title)).toEqual(["Main"]);
    const items = findField(roundTripped, "items");
    expect(items.type).toBe("group");
    expect(items.children?.map((child) => child.key)).toEqual(["name"]);
    expect(findField(roundTripped, "code").type).toBe("text");
    expect(allFields(roundTripped).find((field) => field.key === "go")).toBeUndefined();
    const actions = roundTripped.flow!.stages.at(-1)!.actions ?? [];
    expect(actions.map((action) => action.config?.rawType)).toEqual(["ACTIONWEBHOOK", "ACTIONREDIRECT"]);
    expect(actions.every((action) => action.type === "custom")).toBe(true);
  });
});

const jaduForm: NeutralForm = {
  format: "crownforms/neutral",
  version: "1.0",
  id: "form-42",
  name: "Detailed form",
  title: "Detailed form",
  description: "A detailed form",
  sections: [
    {
      id: "page_details",
      title: "Your details",
      description: "Tell us about you",
      fields: [
        {
          key: "full_name",
          type: "text",
          label: "Full name",
          hint: "As on ID",
          placeholder: "Jane Doe",
          defaultValue: "Ada",
          required: true,
          requiredMessage: "Name required",
          validation: { maxLength: 80, maxLengthMessage: "Too long" },
        },
        { key: "email", type: "text", label: "Email", validation: { pattern: EMAIL_PATTERN, patternMessage: "Bad email" } },
        { key: "phone", type: "text", label: "Phone", validation: { pattern: PHONE_PATTERN } },
        { key: "dob", type: "date", label: "Date of birth", validation: { min: "1900-01-01", max: "2020-12-31" } },
        { key: "age", type: "number", label: "Age" },
        { key: "bio", type: "textarea", label: "Bio", layout: { rows: 4, columns: 30 } },
        {
          key: "title",
          type: "select",
          label: "Title",
          selectLabel: "Choose",
          options: [
            { value: "mr", label: "Mr" },
            { value: "other", label: "Other" },
          ],
        },
        {
          key: "contact",
          type: "radio",
          label: "Contact",
          options: [
            { value: "email", label: "Email" },
            { value: "post", label: "Post" },
          ],
        },
        {
          key: "interests",
          type: "checkboxes",
          label: "Interests",
          options: [
            { value: "bins", label: "Bins" },
            { value: "roads", label: "Roads" },
          ],
        },
        { key: "agree", type: "checkbox", label: "Agree", required: true },
        { key: "upload", type: "file", label: "Upload", validation: { maxFiles: 2, accept: ["pdf", "png"] } },
        { key: "secret", type: "hidden", label: "Secret", defaultValue: "abc" },
        { key: "notes", type: "html", label: "Notes", content: "<p>Read this</p>" },
        { key: "static_note", type: "static", label: "Static", content: "Static text" },
        { key: "divider", type: "divider", label: "" },
        { key: "extra", type: "text", label: "Extra", visibleWhen: "text(title) == 'mr'" },
        {
          key: "manual",
          type: "group",
          label: "Manual address",
          visibleWhen: "text(title) == 'other'",
          children: [{ key: "address", type: "textarea", label: "Address", required: true }],
        },
        {
          key: "items",
          type: "repeater",
          label: "Items",
          minItems: 1,
          maxItems: 3,
          addLabel: "Add item",
          children: [{ key: "item_name", type: "text", label: "Item name", required: true }],
        },
        { key: "total", type: "calculated", label: "Total", formula: "number(age) * 2" },
        { key: "label", type: "calculated", label: "Label", formula: "concat(text(full_name), ' - ', text(email))" },
      ],
    },
    {
      id: "page_more",
      title: "More info",
      fields: [{ key: "comments", type: "textarea", label: "Comments", visibleWhen: "text(contact) == 'email'" }],
    },
  ],
  submission: {
    message: "Thanks for your details",
    emailRecipients: ["team@example.gov.uk"],
    replyTo: "noreply@example.gov.uk",
    continueLabel: "Submit",
  },
  flow: {
    id: "form-42-flow",
    start: "stage-page_details",
    stages: [
      {
        id: "stage-page_details",
        title: "Your details",
        type: "form",
        sectionId: "page_details",
        next: "stage-page_more",
        routes: [
          { when: "text(contact) == 'email'", next: "stage-page_more", label: "Email route" },
          { when: "number(age) >= 18", next: "confirmation", label: "Adult" },
        ],
      },
      { id: "stage-page_more", title: "More info", type: "form", sectionId: "page_more", next: "confirmation" },
      {
        id: "confirmation",
        title: "Confirmation",
        type: "confirmation",
        next: null,
        actions: [
          {
            id: "msg",
            type: "message",
            title: "Submission message",
            when: "notEmpty(email)",
            config: { message: "Thanks for your details" },
          },
          {
            id: "mail",
            type: "email",
            title: "Email team",
            when: "notEmpty(email)",
            config: {
              actionType: "Jadu\\XFormsPro\\Form\\Rules\\Actions\\Email\\EmailActionType",
              mappings: {
                "template-to": "team@example.gov.uk",
                "template-from": "noreply@example.gov.uk",
                "template-subject": "New {{0}}",
                content: "Body {{0}} {{1}}",
              },
              placeholders: {
                "template-subject": [{ field: "0", type: "answer", field_key: "full_name" }],
                content: [
                  { field: "0", type: "answer", field_key: "full_name" },
                  { field: "1", type: "logic", field_key: "total" },
                ],
              },
              ruleTitle: "On Submit",
              runtime: "on-submit",
            },
          },
          {
            id: "case",
            type: "integration",
            title: "Create case",
            when: "text(contact) == 'post'",
            config: { caseType: "BlueBadge", mappings: { "case-type": "BlueBadge" } },
          },
        ],
      },
    ],
  },
};

describe("Jadu reverse export", () => {
  it("round-trips a builder package with fields, sections, branching, logics and actions", () => {
    const exported = exportNeutralToJaduFiles(jaduForm);
    const paths = Object.keys(exported.files).sort();
    expect(paths).toContain("form.json");
    expect(paths).toContain("structure/pages.json");
    expect(paths).toContain("structure/branching.json");
    expect(paths.filter((path) => path.startsWith("page-templates/"))).toHaveLength(2);
    expect(paths.filter((path) => path.startsWith("actions/templates/"))).toHaveLength(3);
    expect(paths.filter((path) => path.startsWith("actions/rules/"))).toHaveLength(2);
    expect(paths.filter((path) => path.startsWith("misc/logics/"))).toHaveLength(2);
    expect(paths).not.toContain("misc/placeholders.json");

    expect(detectFormFormat(exported.files)).toBe("jadu");
    const result = jaduFilesToNeutral(exported.files);
    expect(result.issues.filter((issue) => issue.severity === "error")).toEqual([]);
    const form = result.form;

    expect(form.id).toBe("form-42");
    expect(form.name).toBe("Detailed form");
    expect(form.title).toBe("Detailed form");
    expect(form.description).toBe("A detailed form");
    expect(form.sections.map((section) => section.id)).toEqual(["page_details", "page_more"]);
    expect(form.sections.map((section) => section.title)).toEqual(["Your details", "More info"]);
    expect(form.sections[0]!.description).toBe("Tell us about you");

    const fullName = findField(form, "full_name");
    expect(fullName).toMatchObject({
      type: "text",
      label: "Full name",
      hint: "As on ID",
      placeholder: "Jane Doe",
      defaultValue: "Ada",
      required: true,
      requiredMessage: "Name required",
    });
    expect(fullName.validation).toMatchObject({ maxLength: 80, maxLengthMessage: "Too long" });

    expect(findField(form, "email").validation).toMatchObject({ pattern: EMAIL_PATTERN, patternMessage: "Bad email" });
    expect(findField(form, "phone").validation).toMatchObject({ pattern: PHONE_PATTERN });
    expect(findField(form, "dob")).toMatchObject({ type: "date", validation: { min: "1900-01-01", max: "2020-12-31" } });
    expect(findField(form, "age").type).toBe("text");
    expect(findField(form, "bio")).toMatchObject({ type: "textarea", layout: { rows: 4, columns: 30 } });

    const title = findField(form, "title");
    expect(title.type).toBe("select");
    expect(title.selectLabel).toBe("Choose");
    expect(title.options?.map((option) => [option.value, option.label])).toEqual([
      ["mr", "Mr"],
      ["other", "Other"],
    ]);
    expect(findField(form, "contact")).toMatchObject({ type: "radio" });
    expect(findField(form, "interests").options?.map((option) => option.value)).toEqual(["bins", "roads"]);
    expect(findField(form, "agree")).toMatchObject({ type: "checkboxes", required: true });
    expect(findField(form, "agree").options).toHaveLength(1);
    expect(findField(form, "upload").validation).toMatchObject({ maxFiles: 2, accept: ["pdf", "png"] });
    expect(findField(form, "secret")).toMatchObject({ type: "hidden", hidden: true, defaultValue: "abc" });
    expect(findField(form, "notes")).toMatchObject({ type: "html", label: "Notes", content: "<p>Read this</p>" });
    expect(findField(form, "static_note")).toMatchObject({ type: "html", label: "Static", content: "Static text" });

    // A field-level condition becomes a conditional nested section.
    const extraWrapper = allFields(form).find((field) => field.type === "group" && field.children?.some((child) => child.key === "extra"));
    expect(extraWrapper).toMatchObject({ visibleWhen: "text(title) == 'mr'" });
    expect(extraWrapper!.children!.map((child) => child.key)).toEqual(["extra"]);

    const manual = findField(form, "manual");
    expect(manual).toMatchObject({ type: "group", label: "Manual address", visibleWhen: "text(title) == 'other'" });
    expect(manual.children?.[0]).toMatchObject({ key: "address", type: "textarea", required: true });

    const repeater = findField(form, "items");
    expect(repeater).toMatchObject({ type: "repeater", label: "Items", minItems: 1, maxItems: 3, addLabel: "Add item" });
    expect(repeater.children?.[0]).toMatchObject({ key: "item_name", type: "text", required: true });

    const total = findField(form, "logic_Total");
    expect(total).toMatchObject({ type: "hidden", label: "Total", hidden: true, readOnly: true });
    expect(total.formula).toContain("age");
    expect(compileCrownFormula(total.formula!).error).toBeUndefined();
    expect(evaluateCrownFormula(total.formula!, { resolve: (name) => (name === "age" ? 5 : undefined) })).toBe(10);
    const labelLogic = findField(form, "logic_Label");
    expect(labelLogic.formula).toBe("concat(text(full_name), ' - ', text(email))");
    expect(compileCrownFormula(labelLogic.formula!).error).toBeUndefined();

    const flow = form.flow!;
    expect(flow.start).toBe("stage-page_details");
    expect(flow.stages.map((stage) => `${stage.type}:${stage.title}`)).toEqual([
      "form:Your details",
      "form:More info",
      "confirmation:Confirmation",
    ]);
    const first = flow.stages[0]!;
    expect(first.next).toBe("stage-page_more");
    expect(first.routes?.map((route) => `${route.when}->${route.next}`)).toEqual([
      "text(contact) == 'email'->stage-page_more",
      "number(age) >= 18->confirmation",
    ]);
    expect(flow.stages[1]!.next).toBe("confirmation");

    const actions = flow.stages.at(-1)!.actions ?? [];
    expect(actions.map((action) => `${action.type}:${action.title}`)).toEqual([
      "message:Submission message",
      "email:Email team",
      "integration:Create case",
    ]);
    expect(actions[0]!.when).toBe("notEmpty(email)");
    expect(actions[0]!.config?.mappings).toMatchObject({ content: "Thanks for your details" });
    expect(actions[1]!.when).toBe("notEmpty(email)");
    expect(actions[1]!.config?.mappings).toMatchObject({
      "template-to": "team@example.gov.uk",
      "template-from": "noreply@example.gov.uk",
      "template-subject": "New {{0}}",
      content: "Body {{0}} {{1}}",
    });
    expect(actions[1]!.config?.placeholders).toMatchObject({
      "template-subject": [{ field: "0", type: "answer", field_key: "full_name" }],
      content: [
        { field: "0", type: "answer", field_key: "full_name" },
        { field: "1", type: "logic", field_key: "logic_Total" },
      ],
    });
    expect(actions[2]!.when).toBe("text(contact) == 'post'");
    expect(actions[2]!.config?.mappings).toMatchObject({ "case-type": "BlueBadge" });

    expect(form.submission).toMatchObject({
      message: "Thanks for your details",
      emailRecipients: ["team@example.gov.uk"],
      replyTo: "noreply@example.gov.uk",
      continueLabel: "Submit",
    });

    const codes = issueCodes(exported.issues);
    expect(codes).toEqual(
      expect.arrayContaining([
        "jadu-export-field-type-degraded",
        "jadu-export-field-omitted",
      ]),
    );
    expect(codes).not.toContain("jadu-export-validation-unsupported");
    expect(codes).not.toContain("jadu-export-formula-unsupported");

    // Deterministic files and ZIP export that converts back directly.
    const second = exportNeutralToJaduFiles(jaduForm);
    expect(second.files).toEqual(exported.files);
    const zip = exportNeutralToJaduZip(jaduForm);
    expect(zip).toBeInstanceOf(Uint8Array);
    expect(detectFormFormat(zip)).toBe("jadu");
    const fromZip = jaduZipToNeutral(zip);
    expect(fromZip.form.name).toBe("Detailed form");
    expect(fromZip.form.sections.map((section) => section.title)).toEqual(["Your details", "More info"]);
    expect(fromZip.form.flow?.stages[0]!.routes).toHaveLength(2);
    expect(convertToNeutral(zip).form.id).toBe("form-42");
  });

  it("warns deterministically about unsupported validation, flow stages and action types", () => {
    const form: NeutralForm = {
      format: "crownforms/neutral",
      version: "1.0",
      id: "jadu-unsupported",
      name: "Jadu Unsupported",
      sections: [
        {
          id: "page_1",
          title: "Page",
          fields: [
            { key: "agree", type: "checkbox", label: "Agree" },
            {
              key: "code",
              type: "text",
              label: "Code",
              requiredWhen: "agree",
              readOnlyWhen: "agree",
              validation: { custom: "notEmpty(code)", minLength: 2, pattern: "^custom$", patternMessage: "Custom" },
            },
            { key: "go", type: "button", label: "Go" },
            { key: "mystery", type: "unknown", label: "Mystery" },
            { key: "divider", type: "divider", label: "" },
          ],
        },
      ],
      flow: {
        start: "check",
        stages: [
          {
            id: "check",
            title: "Check",
            type: "condition",
            condition: "agree == true",
            routes: [
              { when: "agree == true", next: "page_1" },
              { next: "confirmation" },
            ],
          },
          { id: "page_1", title: "Page", type: "form", sectionId: "page_1", next: "confirmation" },
          {
            id: "confirmation",
            title: "Confirmation",
            type: "confirmation",
            next: null,
            actions: [
              { id: "hook", type: "webhook", title: "Webhook", config: { url: "https://example.gov.uk/hook" } },
              { id: "redir", type: "redirect", title: "Redirect", config: { url: "https://example.gov.uk/bye" } },
            ],
          },
        ],
      },
    };
    const exported = exportNeutralToJaduFiles(form);
    const codes = issueCodes(exported.issues);
    expect(codes).toEqual(
      expect.arrayContaining([
        "jadu-export-field-type-degraded",
        "jadu-export-field-omitted",
        "jadu-export-required-when-unsupported",
        "jadu-export-readonly-when-unsupported",
        "jadu-export-validation-unsupported",
        "jadu-export-flow-stage-unsupported",
        "jadu-export-flow-condition-unsupported",
        "jadu-export-action-type-approximated",
        "jadu-export-start-unsupported",
      ]),
    );

    const result = jaduFilesToNeutral(exported.files);
    const roundTripped = result.form;
    expect(roundTripped.sections.map((section) => section.title)).toEqual(["Page"]);
    expect(roundTripped.sections[0]!.id).toBe("page_1");
    expect(findField(roundTripped, "code").type).toBe("text");
    expect(allFields(roundTripped).find((field) => field.key === "go")).toBeUndefined();
    expect(allFields(roundTripped).find((field) => field.key === "divider")).toBeUndefined();
    expect(findField(roundTripped, "mystery")).toMatchObject({ type: "unknown", label: "Mystery" });
    expect(result.issues.map((issue) => issue.code)).toContain("jadu-component-unsupported");
    const actions = roundTripped.flow!.stages.at(-1)!.actions ?? [];
    expect(actions.map((action) => `${action.type}:${action.title}`)).toEqual(["custom:Webhook", "custom:Redirect"]);
    expect(actions[0]!.config?.mappings).toMatchObject({ url: "https://example.gov.uk/hook" });
    expect(actions[1]!.config?.mappings).toMatchObject({ url: "https://example.gov.uk/bye" });
  });
});

const CORE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS_DIR = path.resolve(CORE_DIR, "../../corpus");

describe("committed GOSS and Jadu neutral snapshots", () => {
  it("re-imports every exported GOSS and Jadu snapshot without conversion errors", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, "neutral/manifest.json"), "utf8")) as {
      entries: Array<{ id: string; vendor: string; neutral: string }>;
    };
    const entries = manifest.entries.filter((entry) => entry.vendor === "goss" || entry.vendor === "jadu");
    expect(entries.length).toBeGreaterThanOrEqual(6);
    for (const entry of entries) {
      const form = JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, "neutral", entry.neutral), "utf8")) as NeutralForm;
      if (entry.vendor === "goss") {
        const exported = exportNeutralToGoss(form);
        const reimported = convertToNeutral(exported.xml);
        expect(reimported.sourceFormat, entry.id).toBe("goss");
        expect(reimported.issues.filter((issue) => issue.severity === "error"), entry.id).toEqual([]);
        expect(reimported.form.sections.length, entry.id).toBeGreaterThan(0);
        expect(allFields(reimported.form).length, entry.id).toBeGreaterThan(0);
        assertFormulasCompile(reimported.form, entry.id);
      } else {
        const exported = exportNeutralToJaduFiles(form);
        const reimported = jaduFilesToNeutral(exported.files);
        expect(reimported.issues.filter((issue) => issue.severity === "error"), entry.id).toEqual([]);
        expect(reimported.form.sections.length, entry.id).toBeGreaterThan(0);
        expect(allFields(reimported.form).length, entry.id).toBeGreaterThan(0);
        assertFormulasCompile(reimported.form, entry.id);
      }
    }
  });
});

function assertFormulasCompile(form: NeutralForm, label: string): void {
  const sources: string[] = [];
  for (const section of form.sections) {
    for (const value of [section.visibleWhen, section.validation]) if (value) sources.push(value);
    for (const field of section.fields) {
      walkNeutralFields([field], (candidate) => {
        for (const value of [candidate.visibleWhen, candidate.requiredWhen, candidate.readOnlyWhen, candidate.formula, candidate.validation?.custom]) {
          if (value) sources.push(value);
        }
      });
    }
  }
  for (const stage of form.flow?.stages ?? []) {
    if (stage.condition) sources.push(stage.condition);
    for (const route of stage.routes ?? []) if (route.when) sources.push(route.when);
    for (const action of stage.actions ?? []) if (action.when) sources.push(action.when);
  }
  for (const source of sources) {
    expect(compileCrownFormula(source).error, `${label}: ${source}`).toBeUndefined();
  }
}
