import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FormEngine,
  convertToForm,
  detectFormFormat,
  walkFormFields,
  type FormDefinition,
  type FormField,
} from "../src";

const CORE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(CORE_DIR, "../..");
const DRUPAL_FIXTURE = path.join(ROOT, "corpus", "vendor", "drupal", "webform", "street-works-permit.yml");
const FORMBUILDER_FIXTURE = path.join(ROOT, "corpus", "vendor", "jquery-form-builder", "contact-us.json");
const FORMIDABLE_FIXTURE = path.join(ROOT, "corpus", "vendor", "formidable-forms", "street-works-enquiry.json");
const ORBEON_FIXTURE = path.join(ROOT, "corpus", "vendor", "orbeon-forms", "street-works-permit.xhtml");
const TYPEBOT_FIXTURE = path.join(ROOT, "corpus", "vendor", "typebot", "street-works-chatbot.json");

function fieldsByKey(form: FormDefinition): Map<string, FormField> {
  const map = new Map<string, FormField>();
  for (const section of form.sections) {
    walkFormFields(section.fields, (field) => map.set(field.key, field));
  }
  return map;
}

describe("Drupal Webform YAML importer", () => {
  it("detects and converts the Drupal Webform YAML fixture with containers, options, states and preserved features", () => {
    const yaml = fs.readFileSync(DRUPAL_FIXTURE, "utf8");
    expect(detectFormFormat(yaml)).toBe("drupalwebform");

    const result = convertToForm(yaml);
    expect(result.sourceFormat).toBe("drupalwebform");
    const form = result.form;
    expect(form).toMatchObject({
      id: "street-works-permit",
      name: "Street works permit",
      title: "Street works permit",
      description: "Apply for a permit to work on the highway.",
      submission: {
        continueLabel: "Send permit application",
        confirmationPage: { body: "<p>Thanks, your reference is [webform_submission:values]</p>" },
      },
    });
    expect(form.metadata?.source).toMatchObject({
      vendor: "drupalwebform",
      formId: "street-works-permit",
      formName: "Street works permit",
    });
    expect(form.sections.map((section) => [section.id, section.title])).toEqual([
      ["form", "Form"],
      ["section-works-details", "Works details"],
    ]);
    expect(form.sections[1]?.description).toBe("Tell us about the works.");

    const fields = fieldsByKey(form);
    expect(fields.get("applicant_name")).toMatchObject({
      type: "text",
      label: "Full name",
      required: true,
      placeholder: "e.g. Ada Lovelace",
      validation: { maxLength: 100 },
    });
    expect(fields.get("email")).toMatchObject({ type: "email", required: true });
    expect(fields.get("contact_method")).toMatchObject({
      type: "radio",
      label: "Preferred contact method",
      options: [
        { label: "Email", value: "email" },
        { label: "Phone", value: "phone" },
      ],
    });
    expect(fields.get("phone")).toMatchObject({
      type: "phone",
      visibleWhen: 'contact_method == "phone"',
      requiredWhen: 'contact_method == "phone"',
    });
    expect(fields.get("work_type")).toMatchObject({
      type: "select",
      required: true,
      placeholder: "Choose a type",
      options: [
        { label: "Resurfacing", value: "resurfacing" },
        { label: "Signing and lighting", value: "signing" },
      ],
    });
    expect(fields.get("start_date")).toMatchObject({ type: "date", dateFormat: "d/m/Y" });
    expect(fields.get("duration_days")).toMatchObject({
      type: "number",
      validation: { min: 1, max: 90 },
    });
    expect(fields.get("description")).toMatchObject({ type: "textarea", validation: { maxLength: 500 } });
    expect(fields.get("plan")).toMatchObject({
      type: "file",
      validation: { accept: [".pdf", ".png", ".jpg"] },
    });
    expect(fields.get("agree")).toMatchObject({ type: "checkbox", required: true });
    expect(fields.get("notes")).toMatchObject({ type: "hidden", label: "Internal score", defaultValue: "0" });
    expect(fields.get("signature")).toMatchObject({ type: "signature" });
    expect(fields.get("legacy_widget")).toMatchObject({
      type: "repeater",
      label: "Legacy addresses",
      minItems: 1,
      maxItems: 3,
    });
    expect(fields.get("legacy_widget")?.children?.map((child) => child.key)).toEqual(["address_line"]);
    expect(fields.get("custom_unknown")).toMatchObject({ type: "unknown", label: "Fancy widget" });
    expect(fields.has("actions")).toBe(false);

    // Raw Drupal config, handlers, access and confirmation settings are preserved.
    const extension = form.metadata?.extensions?.drupalWebform as Record<string, any>;
    expect(extension.id).toBe("street-works-permit");
    expect(extension.status).toBe("open");
    expect(extension.category).toBe("Highways");
    expect(extension.handlers.email_notification).toMatchObject({ id: "email", status: true });
    expect(extension.access.create.roles).toEqual(["anonymous"]);
    expect(extension.actionElements.actions["#submit__label"]).toBe("Send permit application");
    expect(extension.raw.elements).toContain("applicant_name");
    expect(fields.get("applicant_name")?.extensions?.drupalWebform).toMatchObject({
      sourceKey: "applicant_name",
      elementType: "textfield",
    });
    expect(fields.get("custom_unknown")?.extensions?.drupalWebform).toMatchObject({
      raw: { "#type": "fancy_widget", "#title": "Fancy widget" },
    });

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "drupalwebform-field-unsupported",
        "drupalwebform-computed-preserved",
        "drupalwebform-composite-approximated",
        "drupalwebform-handler-preserved",
        "drupalwebform-access-preserved",
        "drupalwebform-category-preserved",
      ]),
    );
    expect(codes.filter((code) => code === "drupalwebform-handler-preserved")).toHaveLength(2);
    expect(result.issues.every((issue) => issue.severity === "warning")).toBe(true);
    expect(form.metadata?.conversion?.length).toBe(result.issues.length);

    // The converted form instantiates and evaluates the translated #states condition.
    const engine = new FormEngine(form, { now: "2026-12-24T10:00:00Z" });
    expect(engine.isFieldVisible(fields.get("applicant_name")!)).toBe(true);
    expect(engine.isFieldVisible(fields.get("phone")!)).toBe(false);
  });

  it("accepts a parsed config object with elements mapping, optgroups and simple states", () => {
    const result = convertToForm({
      id: "feedback",
      title: "Feedback",
      elements: {
        topic: {
          "#type": "select",
          "#title": "Topic",
          "#options": {
            Bins: { refuse: "Refuse", recycling: "Recycling" },
          },
        },
        subscribed: {
          "#type": "checkbox",
          "#title": "Subscribe",
        },
        email: {
          "#type": "email",
          "#title": "Email",
          "#states": {
            visible: [{ ':input[name="subscribed"]': { checked: true } }],
            required: [{ ':input[name="subscribed"]': { checked: true } }],
          },
        },
        rating: { "#type": "rating", "#title": "Rate us", "#max": 10 },
        range: { "#type": "range", "#title": "Score", "#min": 0, "#max": 100, "#step": 5 },
        map: { "#type": "geolocation", "#title": "Location" },
        rich: { "#type": "webform_rich_text", "#title": "Comments" },
        markup: { "#type": "markup", "#title": "Intro", "#markup": "<p>Hello</p>" },
        group: {
          "#type": "fieldset",
          "#title": "Nested",
          inner: { "#type": "textfield", "#title": "Inner" },
        },
      },
      settings: { confirmation_message: "Thanks for your feedback." },
    }, { format: "drupalwebform" });
    expect(detectFormFormat((result.form.metadata?.extensions?.drupalWebform as Record<string, unknown>)?.raw)).toBe(
      "drupalwebform",
    );
    const fields = fieldsByKey(result.form);
    expect(fields.get("topic")?.options).toEqual([
      { label: "Refuse", value: "refuse", fields: { group: "Bins" } },
      { label: "Recycling", value: "recycling", fields: { group: "Bins" } },
    ]);
    expect(fields.get("subscribed")).toMatchObject({ type: "checkbox" });
    expect(fields.get("email")).toMatchObject({
      visibleWhen: "subscribed == true",
      requiredWhen: "subscribed == true",
    });
    expect(fields.get("rating")).toMatchObject({ type: "rating", rating: { min: 1, max: 10, icon: "star" } });
    expect(fields.get("range")).toMatchObject({
      type: "range",
      range: { min: 0, max: 100, step: 5 },
      validation: { min: 0, max: 100 },
    });
    expect(fields.get("map")).toMatchObject({ type: "map" });
    expect(fields.get("rich")).toMatchObject({ type: "richText", richText: { editor: "plain" } });
    expect(fields.get("markup")).toMatchObject({ type: "html", content: "<p>Hello</p>" });
    expect(result.form.sections.map((section) => [section.id, section.title])).toEqual([
      ["form", "Form"],
      ["section-group", "Nested"],
    ]);
    expect(fields.get("inner")).toMatchObject({ type: "text", label: "Inner" });
    expect(result.form.submission?.message).toBe("Thanks for your feedback.");
    expect(result.issues.map((issue) => issue.code)).toContain("drupalwebform-optgroup-flattened");
    expect(result.issues.some((issue) => issue.code === "drupalwebform-states-preserved")).toBe(false);
    expect(new FormEngine(result.form).getVisibleSections().length).toBeGreaterThan(0);
  });

  it("ignores non-Drupal YAML/JSON and reports malformed elements", () => {
    expect(detectFormFormat("id: not-a-webform\ntitle: Something\n")).toBe("unknown");
    expect(() => convertToForm({ id: "x", elements: 123 }, { format: "drupalwebform" })).toThrow(/elements/i);
  });
});

describe("jQuery formBuilder JSON importer", () => {
  it("detects and converts the formBuilder fixture with controls, choices, defaults and warnings", () => {
    const fixture = JSON.parse(fs.readFileSync(FORMBUILDER_FIXTURE, "utf8")) as unknown;
    expect(detectFormFormat(fixture)).toBe("jqueryformbuilder");

    const result = convertToForm(fixture);
    expect(result.sourceFormat).toBe("jqueryformbuilder");
    const form = result.form;
    expect(form).toMatchObject({
      id: "jqueryformbuilder-contact-us",
      name: "Contact us",
      title: "Contact us",
      submission: { message: "Thanks, we received your enquiry." },
    });
    expect(form.metadata?.source).toMatchObject({
      vendor: "jqueryformbuilder",
      formId: "jqueryformbuilder-contact-us",
      formName: "Contact us",
    });
    expect(form.sections).toHaveLength(1);

    const fields = fieldsByKey(form);
    const heading = [...fields.values()].find((field) => field.type === "heading");
    expect(heading).toMatchObject({ label: "Your details" });
    expect(fields.get("fullName")).toMatchObject({
      type: "text",
      label: "Full name",
      required: true,
      placeholder: "e.g. Ada Lovelace",
      validation: { maxLength: 80 },
      extensions: { formBuilder: { type: "text", subtype: "text", name: "fullName" } },
    });
    expect(fields.get("email")).toMatchObject({ type: "email", required: true });
    expect(fields.get("subject")).toMatchObject({
      type: "select",
      required: true,
      placeholder: "Choose a subject",
      options: [
        { label: "Bins", value: "bins" },
        { label: "Housing", value: "housing" },
      ],
    });
    expect(fields.get("contactMethod")).toMatchObject({
      type: "radio",
      allowOther: true,
      otherLabel: "Other method",
      options: [
        { label: "Email", value: "email" },
        { label: "Phone", value: "phone" },
      ],
    });
    expect(fields.get("services")).toMatchObject({
      type: "checkboxes",
      multiple: true,
      defaultValue: ["refuse"],
    });
    expect(fields.get("consent")).toMatchObject({
      type: "checkbox",
      required: true,
      defaultValue: false,
      extensions: { formBuilder: { toggle: true } },
    });
    expect(fields.get("details")).toMatchObject({
      type: "textarea",
      required: true,
      layout: { rows: 4 },
      validation: { maxLength: 500 },
    });
    expect(fields.get("houseNumber")).toMatchObject({
      type: "number",
      validation: { min: 1, max: 9999 },
    });
    expect(fields.get("incidentDate")).toMatchObject({
      type: "date",
      extensions: { formBuilder: { subtype: "date" } },
    });
    expect(fields.get("photo")).toMatchObject({
      type: "file",
      multiple: true,
      validation: { accept: [".jpg", ".png"] },
    });
    const staticField = [...fields.values()].find((field) => field.type === "static");
    expect(staticField).toMatchObject({ content: "We use your details to handle your enquiry." });
    expect(fields.get("submitBtn")).toMatchObject({ type: "button", label: "Send enquiry" });
    expect(fields.get("ward")).toMatchObject({ type: "text", label: "Ward" });
    expect(fields.get("mystery")).toMatchObject({ type: "unknown", label: "Mystery widget" });

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "jqueryformbuilder-button-preserved",
        "jqueryformbuilder-autocomplete-preserved",
        "jqueryformbuilder-field-unsupported",
      ]),
    );
    expect(result.issues.every((issue) => issue.severity === "warning")).toBe(true);
    expect((form.metadata?.extensions?.formBuilder as Record<string, any>).rawItems).toHaveLength(15);
    expect(new FormEngine(form).getVisibleSections().length).toBeGreaterThan(0);
  });

  it("accepts a raw array, object option maps, optgroups, duplicate names and empty formData", () => {
    const result = convertToForm([
      {
        type: "select",
        name: "colour",
        label: "Colour",
        values: {
          red: "Red",
          blue: "Blue",
        },
      },
      {
        type: "checkbox-group",
        name: "fruit",
        label: "Fruit",
        values: [{ label: "Apples", values: { gala: "Gala", bramley: "Bramley" } }],
        other: true,
      },
      { type: "text", name: "colour", label: "Second colour", required: true },
      { type: "text", name: "colour", label: "Third colour" },
      { type: "range", name: "score", label: "Score", min: 0, max: 10, step: 2 },
      { type: "color", name: "tint", label: "Tint" },
      { type: "radio-group", name: "choice", label: "Choice", values: { Group: { a: "A" } } },
      { type: "checkbox", name: "terms", label: "Terms", selected: true },
      { type: "paragraph", name: "intro", label: "Read this first" },
    ]);
    expect(result.sourceFormat).toBe("jqueryformbuilder");
    const fields = fieldsByKey(result.form);
    expect(fields.get("colour")).toMatchObject({
      type: "select",
      options: [
        { label: "Red", value: "red" },
        { label: "Blue", value: "blue" },
      ],
    });
    expect(fields.get("fruit")).toMatchObject({
      type: "checkboxes",
      allowOther: true,
      options: [
        { label: "Gala", value: "gala", fields: { group: "Apples" } },
        { label: "Bramley", value: "bramley", fields: { group: "Apples" } },
      ],
    });
    expect(fields.get("colour_2")).toMatchObject({ type: "text", label: "Second colour", required: true });
    expect(fields.get("colour_3")).toMatchObject({ type: "text", label: "Third colour" });
    expect(fields.get("score")).toMatchObject({
      type: "range",
      range: { min: 0, max: 10, step: 2 },
      validation: { min: 0, max: 10 },
    });
    expect(fields.get("tint")).toMatchObject({ type: "text" });
    expect(fields.get("choice")).toMatchObject({
      type: "radio",
      options: [{ label: "A", value: "a", fields: { group: "Group" } }],
    });
    expect(fields.get("terms")).toMatchObject({ type: "checkbox", defaultValue: true });
    const staticField = [...fields.values()].find((field) => field.type === "static");
    expect(staticField?.content).toBe("Read this first");
    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "jqueryformbuilder-optgroup-flattened",
        "jqueryformbuilder-color-approximated",
      ]),
    );

    expect(detectFormFormat({ formData: [] })).toBe("jqueryformbuilder");
    expect(convertToForm({ formData: [] }).form.sections[0]?.fields).toEqual([]);
    expect(() => convertToForm({ formData: [{ label: "no type" }] }, { format: "jqueryformbuilder" })).not.toThrow();
  });

  it("does not misclassify Ninja/Fluent exports or plain JSON", () => {
    expect(detectFormFormat({ title: "Not formBuilder", fields: [{ type: "text", label: "Name", settings: {} }] })).not.toBe(
      "jqueryformbuilder",
    );
    expect(detectFormFormat({ hello: "world" })).toBe("unknown");
  });
});

describe("Formidable Forms JSON importer", () => {
  it("detects and converts the Formidable Forms REST form+fields fixture with conditions and preserved features", () => {
    const fixture = JSON.parse(fs.readFileSync(FORMIDABLE_FIXTURE, "utf8")) as unknown;
    expect(detectFormFormat(fixture)).toBe("formidableforms");

    const result = convertToForm(fixture);
    expect(result.sourceFormat).toBe("formidableforms");
    const form = result.form;
    expect(form).toMatchObject({
      id: "formidableforms-streetworks",
      name: "Street works enquiry",
      title: "Street works enquiry",
      description: "Report a problem with street works.",
      submission: {
        continueLabel: "Send enquiry",
        confirmationPage: { body: "<p>Thanks, we received your street works enquiry.</p>" },
      },
    });
    expect(form.metadata?.source).toMatchObject({
      vendor: "formidableforms",
      formId: "86",
      formName: "Street works enquiry",
    });
    expect(form.sections.map((section) => [section.id, section.title])).toEqual([["form", "Form"]]);
    const extension = form.metadata?.extensions?.formidableForms as Record<string, any>;
    expect(extension).toMatchObject({
      id: "86",
      formKey: "streetworks",
      status: "published",
      createdAt: "2026-12-24 09:00:00",
    });
    expect(extension.options.success_action).toBe("message");
    expect(extension.actions[0]).toMatchObject({ id: "email-notification", action: "email" });
    expect(extension.raw.form_key).toBe("streetworks");

    const fields = fieldsByKey(form);
    expect([...fields.keys()]).toEqual([
      "fullname",
      "email",
      "enquiry_type",
      "contact_method",
      "phone",
      "services",
      "consent",
      "details",
      "location",
      "photo",
      "severity",
      "rating",
      "date_seen",
      "total_cost",
      "repeater_people",
      "person_name",
      "legacy_widget",
      "heading_one",
      "hidden_ref",
    ]);
    expect(fields.get("fullname")).toMatchObject({
      type: "text",
      label: "Full name",
      required: true,
      requiredMessage: "Please enter your full name.",
      placeholder: "e.g. Ada Lovelace",
      validation: { maxLength: 80 },
      extensions: { formidableForms: { id: "101", fieldKey: "fullname", type: "text" } },
    });
    expect(fields.get("email")).toMatchObject({
      type: "email",
      required: true,
      hint: "We will use this to contact you.",
    });
    expect(fields.get("enquiry_type")).toMatchObject({
      type: "select",
      required: true,
      placeholder: "Choose an enquiry type",
      options: [
        { label: "Roadworks", value: "roadworks" },
        { label: "Street lighting", value: "lighting" },
      ],
    });
    expect(fields.get("contact_method")).toMatchObject({
      type: "radio",
      options: [
        { label: "Email", value: "email" },
        { label: "Phone", value: "phone" },
      ],
    });
    expect(fields.get("phone")).toMatchObject({
      type: "phone",
      placeholder: "07700 900123",
      visibleWhen: 'contact_method == "phone"',
    });
    expect(fields.get("services")).toMatchObject({
      type: "checkboxes",
      multiple: true,
      allowOther: true,
      otherLabel: "Another service",
      options: [
        { label: "Refuse", value: "refuse" },
        { label: "Recycling", value: "recycling" },
        { label: "Other", value: "other" },
      ],
    });
    expect(fields.get("consent")).toMatchObject({ type: "checkbox", required: true });
    expect(fields.get("details")).toMatchObject({
      type: "textarea",
      required: true,
      hint: "Include any reference numbers or landmarks.",
      placeholder: "Tell us what happened",
      layout: { rows: 4 },
      validation: { maxLength: 500 },
    });
    expect(fields.get("location")).toMatchObject({ type: "address" });
    expect(fields.get("location")?.address?.fields?.map((subfield) => subfield.key)).toEqual([
      "address1",
      "address2",
      "city",
      "state",
      "zip",
      "country",
    ]);
    expect(fields.get("photo")).toMatchObject({
      type: "file",
      multiple: true,
      validation: { accept: [".jpg", ".jpeg", ".png", ".pdf"] },
    });
    expect(fields.get("severity")).toMatchObject({
      type: "range",
      defaultValue: "5",
      range: { min: 1, max: 10, step: 1 },
      validation: { min: 1, max: 10 },
    });
    expect(fields.get("rating")).toMatchObject({ type: "rating", rating: { min: 1, max: 5, icon: "star" } });
    expect(fields.get("date_seen")).toMatchObject({ type: "date", dateFormat: "d/m/Y" });
    expect(fields.get("total_cost")).toMatchObject({ type: "number", readOnly: true });
    expect(fields.get("repeater_people")).toMatchObject({
      type: "repeater",
      label: "People involved",
      minItems: 1,
      maxItems: 3,
      children: [{ key: "person_name", type: "text", label: "Person name" }],
    });
    expect(fields.get("legacy_widget")).toMatchObject({ type: "unknown", label: "Legacy widget" });
    expect(fields.get("heading_one")).toMatchObject({ type: "heading", label: "More about you" });
    expect(fields.get("hidden_ref")).toMatchObject({ type: "hidden", defaultValue: "web" });
    expect(fields.has("captcha")).toBe(false);

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "formidableforms-action-preserved",
        "formidableforms-calculation-preserved",
        "formidableforms-unique-preserved",
        "formidableforms-captcha-skipped",
        "formidableforms-field-unsupported",
        "formidableforms-repeater-approximated",
      ]),
    );
    expect(result.issues.every((issue) => issue.severity === "warning")).toBe(true);
    expect(form.metadata?.conversion?.length).toBe(result.issues.length);

    const engine = new FormEngine(form, { now: "2026-12-24T10:00:00Z" });
    expect(engine.isFieldVisible(fields.get("phone")!)).toBe(false);
    engine.setValue("contact_method", "phone");
    expect(engine.isFieldVisible(fields.get("phone")!)).toBe(true);
  });

  it("accepts keyed forms maps, embedded fields arrays, redirect settings and compound/unsupported conditions", () => {
    const allForms = {
      "3qshv": {
        id: "40",
        form_key: "contact",
        name: "Contact us",
        description: "",
        options: {
          submit_value: "Go",
          success_action: "redirect",
          success_url: "https://example.org/thanks",
        },
        fields: [
          { id: "5", field_key: "topic", name: "Topic", type: "select", field_order: "2", required: "0", options: { bins: "Bins", streets: "Streets" }, field_options: { multiple: 1 } },
          { id: "4", field_key: "enquiry", name: "Enquiry", type: "text", field_order: "1", required: "1", field_options: { other: "0" } },
          {
            id: "6",
            field_key: "details",
            name: "Details",
            type: "textarea",
            field_order: "3",
            required: "0",
            field_options: {
              show_hide: "hide",
              any_all: "any",
              hide_field: ["5", "missing_id"],
              hide_field_cond: ["LIKE", "=="],
              hide_opt: ["urgent", "x"],
            },
          },
          {
            id: "7",
            field_key: "notes",
            name: "Notes",
            type: "text",
            field_order: "4",
            required: "0",
            field_options: {
              show_hide: "show",
              any_all: "all",
              hide_field: ["4"],
              hide_field_cond: ["!="],
              hide_opt: ["none"],
            },
          },
          { id: "8", field_key: "colour", name: "Colour", type: "color", field_order: "5", required: "0", field_options: {} },
          { id: "9", field_key: "search_field", name: "Lookup", type: "autocomplete", field_order: "6", required: "0", field_options: { form_select: "12", autopopulate_value: true } },
          { id: "10", field_key: "person", name: "Person", type: "name", field_order: "7", required: "0", field_options: {} },
          { id: "11", field_key: "amount", name: "Amount", type: "product", field_order: "8", required: "0", field_options: { price: 12.5, currency: "gbp" } },
          { id: "12", field_key: "summary", name: "Summary", type: "html", field_order: "9", required: "0", description: "<p>Read this first.</p>", field_options: {} },
          { id: "13", field_key: "gap", name: "Divider", type: "divider", field_order: "10", required: "0", field_options: {} },
        ],
      },
      "other1": {
        id: "41",
        form_key: "other",
        name: "Other form",
        options: {},
      },
    };
    expect(detectFormFormat(allForms)).toBe("formidableforms");
    const result = convertToForm(allForms);
    expect(result.form).toMatchObject({
      id: "formidableforms-contact",
      name: "Contact us",
      submission: {
        continueLabel: "Go",
        redirectUrl: "https://example.org/thanks",
      },
    });
    expect(result.issues.map((issue) => issue.code)).toContain("formidableforms-multiple-forms");
    const fields = fieldsByKey(result.form);
    expect([...fields.keys()].slice(0, 2)).toEqual(["enquiry", "topic"]);
    expect(fields.get("topic")).toMatchObject({
      type: "select",
      multiple: true,
      options: [
        { label: "Bins", value: "bins" },
        { label: "Streets", value: "streets" },
      ],
    });
    expect(fields.get("details")?.visibleWhen).toBeUndefined();
    expect(result.issues.map((issue) => issue.code)).toContain("formidableforms-conditional-preserved");
    expect(fields.get("notes")).toMatchObject({ visibleWhen: 'enquiry != "none"' });
    expect(fields.get("colour")).toMatchObject({ type: "text" });
    expect(fields.get("search_field")).toMatchObject({ type: "text" });
    expect(fields.get("person")).toMatchObject({ type: "text" });
    expect(fields.get("amount")).toMatchObject({
      type: "payment",
      readOnly: true,
      payment: { provider: "sandbox", currency: "GBP", amount: 12.5, testMode: true },
    });
    expect(fields.get("summary")).toMatchObject({ type: "html", content: "<p>Read this first.</p>" });
    expect(fields.get("gap")).toMatchObject({ type: "divider" });
    expect(result.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        "formidableforms-color-approximated",
        "formidableforms-autocomplete-approximated",
        "formidableforms-composite-approximated",
        "formidableforms-payment-approximated",
      ]),
    );
    expect(new FormEngine(result.form).getVisibleSections().length).toBeGreaterThan(0);
  });

  it("handles single-form records with keyed fields and rejects unrelated JSON", () => {
    const single = {
      id: "53",
      form_key: "single",
      name: "Single",
      options: {},
      fields: {
        atkg5: {
          id: "686",
          field_key: "atkg5",
          name: "Dropdown",
          type: "select",
          options: [
            { label: "", value: "" },
            { label: "Option 1", value: "Option 1" },
          ],
          field_order: "0",
          required: "0",
          field_options: { placeholder: "Pick one" },
        },
      },
    };
    expect(detectFormFormat(single)).toBe("formidableforms");
    const result = convertToForm(single);
    expect(result.form.sections[0]?.fields).toMatchObject([
      {
        key: "atkg5",
        type: "select",
        label: "Dropdown",
        placeholder: "Pick one",
        options: [{ label: "Option 1", value: "Option 1" }],
      },
    ]);
    expect(detectFormFormat({ title: "Plain", fields: [{ type: "text", name: "Name" }] })).not.toBe("formidableforms");
    expect(detectFormFormat({ element: "input_text", fields: [{ element: "input_text", attributes: {}, settings: {} }] })).not.toBe(
      "formidableforms",
    );
    expect(() => convertToForm({ hello: "world" }, { format: "formidableforms" })).toThrow(/Formidable Forms/i);
  });
});

describe("Orbeon Forms XForms XML importer", () => {
  it("detects and converts the Orbeon Forms XHTML fixture with sections, nested groups, repeats and preserved features", () => {
    const xml = fs.readFileSync(ORBEON_FIXTURE, "utf8");
    expect(detectFormFormat(xml)).toBe("orbeonforms");

    const result = convertToForm(xml);
    expect(result.sourceFormat).toBe("orbeonforms");
    const form = result.form;
    expect(form).toMatchObject({
      id: "orbeonforms-street-works-permit",
      name: "Street works permit",
      title: "Street works permit",
      description: "Apply for a permit to work on the highway.",
    });
    expect(form.metadata?.source).toMatchObject({
      vendor: "orbeonforms",
      formId: "street-works-permit",
      formName: "Street works permit",
    });
    expect(form.sections.map((section) => [section.id, section.title])).toEqual([
      ["section-section-applicant", "Your details"],
      ["section-section-works", "Works details"],
    ]);
    expect(form.sections[1]?.description).toBe("Tell us about the works.");

    const fields = fieldsByKey(form);
    expect(fields.get("applicant_name")).toMatchObject({
      type: "text",
      label: "Full name",
      hint: "Use your legal name",
      required: true,
      requiredMessage: "Enter your full name",
      defaultValue: "Ada Lovelace",
      validation: { custom: "length(applicant_name) > 1" },
      extensions: {
        orbeonForms: {
          control: "input",
          bindId: "applicant-name-bind",
          bindName: "applicant-name",
          resourceKey: "applicant-name",
        },
      },
    });
    expect(fields.get("email")).toMatchObject({
      type: "text",
      required: true,
      requiredMessage: "Enter a valid email address",
      validation: { custom: 'contains(email, "@")' },
    });
    expect(fields.get("contact_method")).toMatchObject({
      type: "radio",
      label: "Preferred contact method",
      options: [
        { label: "Email", value: "email" },
        { label: "Phone", value: "phone" },
      ],
    });
    expect(fields.get("phone")).toMatchObject({
      type: "text",
      hint: "Include the area code",
      visibleWhen: 'contact_method == "phone"',
    });
    expect(fields.get("works_type")).toMatchObject({
      type: "select",
      label: "Type of works",
      required: true,
      options: [
        { label: "Resurfacing", value: "resurfacing" },
        { label: "Signing and lighting", value: "signing" },
      ],
    });
    expect(fields.get("start_date")).toMatchObject({ type: "date", dateFormat: "d/m/Y" });
    expect(fields.get("duration_days")).toMatchObject({
      type: "number",
      validation: { custom: "duration_days > 0 and duration_days <= 90" },
    });
    expect(fields.get("description")).toMatchObject({
      type: "textarea",
      hint: "Keep it under 500 characters",
    });
    expect(fields.get("rich_notes")).toMatchObject({ type: "richText", richText: { editor: "plain" } });
    expect(fields.get("site_plan")).toMatchObject({
      type: "file",
      hint: "Upload a PDF or image",
      extensions: { orbeonForms: { control: "upload" } },
    });
    expect(fields.get("repeat_people")).toMatchObject({
      type: "repeater",
      label: "People involved",
      children: [
        { key: "person_name", type: "text", label: "Person name" },
        { key: "person_role", type: "text", label: "Role" },
      ],
    });
    expect(fields.get("hidden_ref")).toMatchObject({ type: "hidden", defaultValue: "web" });
    expect(fields.get("legacy_widget")).toMatchObject({
      type: "unknown",
      label: "Legacy widget",
      extensions: { orbeonForms: { control: "legacy-widget" } },
    });
    expect(fields.get("guidance")).toMatchObject({ type: "html", label: "" });
    expect(fields.get("guidance")?.content).toContain("Read the guidance");
    expect(fields.get("guidance")?.content).toContain("You can find more information on the council website.");
    expect(fields.get("site_details")).toMatchObject({
      type: "group",
      label: "Site details",
      children: [
        { key: "location", type: "text", label: "Site location" },
        {
          key: "needs_access",
          type: "select",
          label: "Access needed?",
          options: [
            { label: "Yes", value: "true" },
            { label: "No", value: "false" },
          ],
        },
      ],
    });
    expect(fields.get("total_cost")).toMatchObject({
      type: "number",
      label: "Estimated cost",
      readOnly: true,
      extensions: { orbeonForms: { bindOnly: true } },
    });
    expect(fields.get("total_cost")?.formula).toBeUndefined();

    const extension = form.metadata?.extensions?.orbeonForms as Record<string, any>;
    expect(extension).toMatchObject({
      formName: "street-works-permit",
      applicationName: "highways",
      language: "en",
      wizard: "true",
      wizardMode: "strict",
    });
    expect(extension.languages).toEqual(["en", "fr"]);
    expect(extension.resources).toHaveLength(2);
    expect(extension.binds.length).toBeGreaterThan(10);
    expect(extension.instanceDefaults["applicant-name"]).toBe("Ada Lovelace");
    expect(extension.instanceDefaults["hidden-ref"]).toBe("web");
    expect(extension.source).toContain("fr-form-instance");
    expect(extension.metadata.description).toBe("Apply for a permit to work on the highway.");

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "orbeonforms-translations-preserved",
        "orbeonforms-trigger-skipped",
        "orbeonforms-control-unsupported",
        "orbeonforms-calculation-preserved",
      ]),
    );
    expect(codes).not.toContain("orbeonforms-expression-preserved");
    expect(codes).not.toContain("orbeonforms-relevant-preserved");
    expect(result.issues.every((issue) => issue.severity === "warning")).toBe(true);
    expect(form.metadata?.conversion?.length).toBe(result.issues.length);

    const engine = new FormEngine(form, { now: "2026-12-24T10:00:00Z" });
    expect(engine.isFieldVisible(fields.get("phone")!)).toBe(false);
    engine.setValue("contact_method", "phone");
    expect(engine.isFieldVisible(fields.get("phone")!)).toBe(true);
  });

  it("handles inline choices, datatables, deferred conditions, requiredWhen and unsupported expressions", () => {
    const xml = `<xh:html xmlns:xh="http://www.w3.org/1999/xhtml" xmlns:xf="http://www.w3.org/2002/xforms" xmlns:fr="http://orbeon.org/oxf/xml/form-runner">
      <xh:head>
        <xh:title>Mini form</xh:title>
        <xf:model>
          <xf:instance id="fr-form-instance"><form><choice/><subscribe/><email/><age/><mystery/><when/><table><item/></table></form></xf:instance>
          <xf:bind id="fr-form-binds" ref="instance('fr-form-instance')">
            <xf:bind id="choice-bind" name="choice" type="xf:string"/>
            <xf:bind id="subscribe-bind" name="subscribe" type="xf:boolean"/>
            <xf:bind id="email-bind" name="email" type="xf:string" required="$subscribe = true()"/>
            <xf:bind id="age-bind" name="age" type="xf:integer"/>
            <xf:bind id="mystery-bind" name="mystery" type="xf:string" relevant="instance('other')/foo = 'bar'"/>
            <xf:bind id="when-bind" name="when" type="xf:string" relevant="$choice = 'a' and $age &gt;= 18 and not($subscribe = false())"/>
            <xf:bind id="table-bind" name="table">
              <xf:bind id="item-bind" name="item" type="xf:string"/>
            </xf:bind>
          </xf:bind>
          <xf:instance id="fr-form-resources">
            <resources><resource xml:lang="en">
              <choice><label>Choice</label><hint/></choice>
              <subscribe><label>Subscribe</label></subscribe>
              <email><label>Email</label></email>
              <age><label>Age</label></age>
              <mystery><label>Mystery</label></mystery>
              <when><label>When</label></when>
              <table><label>Items</label></table>
              <item><label>Item</label></item>
            </resource></resources>
          </xf:instance>
        </xf:model>
      </xh:head>
      <xh:body><fr:view><fr:body>
        <fr:grid>
          <fr:section id="main-section" bind="choice-bind">
            <xf:select1 id="choice-control" bind="choice-bind">
              <xf:item><xf:label>Alpha</xf:label><xf:value>a</xf:value></xf:item>
              <xf:item><xf:label>Beta</xf:label><xf:value>b</xf:value></xf:item>
            </xf:select1>
            <xf:input id="age-control" bind="age-bind"/>
            <xf:input id="email-control" bind="email-bind"/>
            <xf:input id="when-control" bind="when-bind"/>
            <xf:input id="mystery-control" bind="mystery-bind"/>
            <xf:input id="subscribe-control" bind="subscribe-bind" appearance="xxf:hidden"/>
            <xf:select1 id="dynamic-control" bind="mystery-bind"><xf:itemset ref="instance('choices')/item"><xf:label ref="label"/><xf:value ref="value"/></xf:itemset></xf:select1>
          </fr:section>
          <fr:datatable id="items-table" bind="table-bind">
            <fr:grid><xh:tr><xh:td><xf:input id="item-control" bind="item-bind"/></xh:td></xh:tr></fr:grid>
          </fr:datatable>
          <xf:trigger id="save-trigger"><xf:label>Save</xf:label></xf:trigger>
        </fr:grid>
      </fr:body></fr:view></xh:body>
    </xh:html>`;
    expect(detectFormFormat(xml)).toBe("orbeonforms");
    const result = convertToForm(xml);
    expect(result.sourceFormat).toBe("orbeonforms");
    const fields = fieldsByKey(result.form);
    expect(fields.get("choice")).toMatchObject({
      type: "radio",
      options: [
        { label: "Alpha", value: "a" },
        { label: "Beta", value: "b" },
      ],
    });
    expect(fields.get("email")).toMatchObject({ requiredWhen: "subscribe == true" });
    expect(fields.get("when")).toMatchObject({
      visibleWhen: 'choice == "a" and age >= 18 and not(subscribe == false)',
    });
    expect(fields.get("mystery")?.visibleWhen).toBeUndefined();
    expect(fields.get("subscribe")).toMatchObject({ type: "hidden" });
    expect(fields.get("table")).toMatchObject({
      type: "repeater",
      children: [{ key: "item", type: "text", label: "Item" }],
    });
    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "orbeonforms-relevant-preserved",
        "orbeonforms-dynamic-options-preserved",
        "orbeonforms-datatable-approximated",
        "orbeonforms-trigger-skipped",
      ]),
    );
    // The dynamic itemset control shares the mystery bind; the original unknown itemset is preserved.
    expect(result.issues.some((issue) => issue.code === "orbeonforms-field-unsupported")).toBe(false);
    expect(new FormEngine(result.form).getVisibleSections().length).toBeGreaterThan(0);
  });

  it("does not misclassify other XML and rejects non-XML input", () => {
    expect(detectFormFormat("<root><item>hello</item></root>")).toBe("unknown");
    expect(
      detectFormFormat(
        '<xh:html xmlns:xh="http://www.w3.org/1999/xhtml" xmlns:xf="http://www.w3.org/2002/xforms"><xh:head><xf:model><xf:instance><form><a/></form></xf:instance></xf:model></xh:head><xh:body><xf:input ref="a"/></xh:body></xh:html>',
      ),
    ).not.toBe("orbeonforms");
    expect(() => convertToForm({ not: "xml" }, { format: "orbeonforms" })).toThrow(/XML/i);
    expect(() => convertToForm("<not-xml", { format: "orbeonforms" })).toThrow(/Orbeon/i);
  });
});

describe("Typebot JSON importer", () => {
  it("detects and converts the Typebot fixture into sections, fields, stages and preserved graph metadata", () => {
    const fixture = JSON.parse(fs.readFileSync(TYPEBOT_FIXTURE, "utf8")) as unknown;
    expect(detectFormFormat(fixture)).toBe("typebot");

    const result = convertToForm(fixture);
    expect(result.sourceFormat).toBe("typebot");
    const form = result.form;
    expect(form).toMatchObject({
      id: "typebot-street-works-bot",
      name: "Street works chatbot",
      title: "Street works chatbot",
      description: "Chatbot for street works reports.",
    });
    expect(form.metadata?.source).toMatchObject({
      vendor: "typebot",
      formId: "street-works-bot",
      formName: "Street works chatbot",
    });
    expect(form.sections.map((section) => [section.id, section.title])).toEqual([
      ["section-group-details", "Your details"],
      ["section-group-works", "Works details"],
      ["section-group-done", "Summary"],
    ]);
    const stages = form.flow?.stages ?? [];
    expect(stages.map((stage) => stage.id)).toEqual([
      "stage-section-group-details",
      "stage-section-group-works",
      "stage-section-group-done",
      "done",
    ]);
    expect(stages[0]).toMatchObject({ type: "form", sectionId: "section-group-details", next: "stage-section-group-works" });
    expect(stages[1]).toMatchObject({ type: "form", sectionId: "section-group-works", next: "stage-section-group-done" });
    expect(stages[2]).toMatchObject({ type: "form", sectionId: "section-group-done", next: "done" });
    expect(stages[3]).toMatchObject({ id: "done", type: "confirmation" });
    expect(form.flow?.start).toBe("stage-section-group-details");

    const fields = fieldsByKey(form);
    const messageField = fields.get("message_msg_name");
    expect(messageField).toMatchObject({ type: "html", label: "" });
    expect(messageField?.content).toBe("<p>What is your full name?</p>");
    expect(fields.get("fullName")).toMatchObject({
      type: "text",
      label: "Full name",
      required: true,
      placeholder: "e.g. Ada Lovelace",
      extensions: {
        typebot: {
          blockId: "input-name",
          blockType: "text input",
          variableId: "var-fullName",
          variableName: "fullName",
          buttonLabel: "Send",
          options: { inputMode: "text" },
        },
      },
    });
    expect(fields.get("email")).toMatchObject({
      type: "email",
      label: "Email",
      required: true,
      placeholder: "name@example.org",
    });
    expect(fields.get("contactMethod")).toMatchObject({
      type: "radio",
      label: "Contact method",
      required: true,
      options: [
        { label: "Email", value: "email", fields: { typebotItemId: "item-email" } },
        { label: "Phone", value: "phone", fields: { typebotItemId: "item-phone" } },
      ],
      extensions: { typebot: { buttonLabel: "Continue" } },
    });
    expect(fields.get("phone")).toMatchObject({
      type: "phone",
      label: "Phone",
      placeholder: "07700 900123",
      extensions: { typebot: { options: { defaultCountryCode: "GB" } } },
    });
    expect(fields.get("durationDays")).toMatchObject({
      type: "number",
      label: "Duration days",
      required: true,
      validation: { min: 1, max: 90 },
    });
    expect(fields.get("startDate")).toMatchObject({ type: "date", label: "Start date", dateFormat: "dd/MM/yyyy" });
    expect(fields.get("satisfaction")).toMatchObject({
      type: "rating",
      label: "Satisfaction",
      rating: { min: 1, max: 5, icon: "star" },
    });
    expect(fields.get("sitePlan")).toMatchObject({
      type: "file",
      label: "Site plan",
      required: true,
      multiple: true,
      validation: { accept: ["image/png", "application/pdf"] },
      extensions: { typebot: { capture: "environment", visibility: "Public" } },
    });
    expect(fields.get("services")).toMatchObject({
      type: "checkboxes",
      label: "Services",
      required: true,
      multiple: true,
      options: [
        { label: "Refuse", value: "refuse", fields: { typebotItemId: "item-refuse" } },
        { label: "Recycling", value: "recycling", fields: { typebotItemId: "item-recycling" } },
        { label: "Other", value: "other", fields: { typebotItemId: "item-other" } },
      ],
    });
    expect(fields.get("siteType")).toMatchObject({
      type: "radio",
      label: "Site type",
      required: true,
      options: [
        {
          label: "Road",
          value: "road",
          fields: { image: "https://example.org/road.png", description: "Carriageway or pavement", typebotItemId: "site-road" },
        },
        {
          label: "Verge",
          value: "verge",
          fields: { image: "https://example.org/verge.png", description: "Grass or verge", typebotItemId: "site-verge" },
        },
      ],
    });
    expect(fields.get("media_media_photo")?.content).toContain("https://example.org/site-example.png");
    expect(fields.get("description")).toMatchObject({
      type: "textarea",
      label: "Description",
      required: true,
      placeholder: "Tell us what happened",
    });
    expect(fields.get("permitFee")).toMatchObject({
      type: "payment",
      label: "Permit fee",
      readOnly: true,
      payment: { provider: "sandbox", currency: "GBP", amount: 35, testMode: true },
    });
    expect(fields.get("message_msg_thanks")?.content).toBe("<p>Thanks, we have your street works report.</p>");
    expect(fields.get("media_media_audio")?.content).toContain("https://example.org/thanks.mp3");
    expect(fields.has("unknown-block")).toBe(false);
    expect(fields.has("end-wait")).toBe(false);

    const extension = form.metadata?.extensions?.typebot as Record<string, any>;
    expect(extension).toMatchObject({
      id: "street-works-bot",
      name: "Street works chatbot",
      version: "6.1",
      orderedGroupIds: ["group-details", "group-works", "group-done"],
      startGroupId: "group-details",
      branching: true,
    });
    expect(extension.groups).toHaveLength(3);
    expect(extension.edges).toHaveLength(5);
    expect(extension.variables).toHaveLength(13);
    expect(extension.theme.general.background.content).toBe("#f3f2f1");
    expect(extension.settings.metadata.title).toBe("Street works chatbot");
    expect(extension.raw.id).toBe("street-works-bot");
    expect(extension.blockSummary.some((entry: Record<string, unknown>) => entry.type === "Code" && entry.mappedFieldKey === undefined)).toBe(true);

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "typebot-branching-preserved",
        "typebot-display-condition-preserved",
        "typebot-media-preserved",
        "typebot-picture-choice-approximated",
        "typebot-payment-approximated",
        "typebot-set-variable-preserved",
        "typebot-code-preserved",
        "typebot-condition-preserved",
        "typebot-redirect-preserved",
        "typebot-block-preserved",
        "typebot-block-unsupported",
      ]),
    );
    expect(result.issues.every((issue) => issue.severity === "warning")).toBe(true);
    expect(form.metadata?.conversion?.length).toBe(result.issues.length);
    expect(new FormEngine(form).getVisibleSections().length).toBe(3);
  });

  it("handles wrapped Typebot exports, branching order, input modes, cards, dynamic options and date ranges", () => {
    const typebot = {
      id: "branch-bot",
      name: "Branching bot",
      events: [{ id: "evt", type: "start", outgoingEdgeId: "e-start" }],
      groups: [
        {
          id: "group-c",
          title: "Last step",
          blocks: [{ id: "finish", type: "text", content: { plainText: "Finished" } }],
        },
        {
          id: "group-a",
          title: "Start step",
          blocks: [
            { id: "start-a", type: "start", label: "Start", outgoingEdgeId: "e-start" },
            { id: "email-input", type: "text input", options: { variableId: "v-email", inputMode: "email", isRequired: true } },
            { id: "long-input", type: "text input", options: { variableId: "v-notes", isLong: true } },
            { id: "num-input", type: "text input", options: { variableId: "v-count", inputMode: "decimal" } },
            { id: "choice-a", type: "choice input", options: { variableId: "v-branch", isRequired: true, dynamicVariableId: "v-options" }, items: [] },
            { id: "cards-a", type: "cards", options: { variableId: "v-card" }, items: [{ id: "card-1", title: "Card one", description: "First card", internalValue: "one" }, { id: "card-2", title: "Card two", internalValue: "two", paths: [{ id: "p1", text: "Open" }] }] },
            { id: "date-range", type: "date input", options: { variableId: "v-range", hasTime: true, isRange: true, min: "2026-01-01", max: "2026-12-31" } },
            { id: "time-input", type: "time input", options: { variableId: "v-time", format: "HH:mm" } },
            { id: "rating-zero", type: "rating input", options: { variableId: "v-rating", startsAt: 0, length: 10, customIcon: "heart" } },
            { id: "wait-a", type: "Wait", options: { secondsToWaitFor: "1" } },
            { id: "webhook-a", type: "Webhook", options: { webhook: { url: "https://example.org/hook" } } },
            { id: "custom-widget", type: "Custom Widget", options: {} },
          ],
          edges: [],
        },
        {
          id: "group-b",
          title: "Middle step",
          blocks: [{ id: "url-input", type: "url input", options: { variableId: "v-url" } }],
        },
      ],
      edges: [
        { id: "e-start", from: { eventId: "evt" }, to: { groupId: "group-a", blockId: "start-a" } },
        { id: "e-a-b", from: { groupId: "group-a", blockId: "choice-a", itemId: "one" }, to: { groupId: "group-b", blockId: "url-input" } },
        { id: "e-a-c", from: { groupId: "group-a", blockId: "choice-a", itemId: "two" }, to: { groupId: "group-c", blockId: "finish" } },
        { id: "e-b-c", from: { groupId: "group-b", blockId: "url-input" }, to: { groupId: "group-c", blockId: "finish" } },
      ],
      variables: [
        { id: "v-email", name: "emailAddress" },
        { id: "v-notes", name: "notes" },
        { id: "v-count", name: "count" },
        { id: "v-branch", name: "branch" },
        { id: "v-card", name: "card" },
        { id: "v-range", name: "range" },
        { id: "v-time", name: "time" },
        { id: "v-rating", name: "rating" },
        { id: "v-url", name: "website" },
      ],
      settings: { metadata: { title: "Branching bot" } },
    };
    expect(detectFormFormat({ typebot })).toBe("typebot");
    const result = convertToForm({ typebot });
    expect(result.sourceFormat).toBe("typebot");
    expect(result.form).toMatchObject({ id: "typebot-branch-bot", name: "Branching bot", title: "Branching bot" });
    expect(result.form.sections.map((section) => section.title)).toEqual(["Start step", "Middle step", "Last step"]);
    const fields = fieldsByKey(result.form);
    expect(fields.get("emailAddress")).toMatchObject({ type: "email", label: "Email address", required: true });
    expect(fields.get("notes")).toMatchObject({ type: "textarea", label: "Notes" });
    expect(fields.get("count")).toMatchObject({ type: "number", label: "Count" });
    expect(fields.get("branch")).toMatchObject({ type: "radio", label: "Branch" });
    expect(fields.get("branch")?.options).toBeUndefined();
    expect(fields.get("card")).toMatchObject({
      type: "radio",
      label: "Card",
      options: [
        { label: "Card one", value: "one", fields: { description: "First card", typebotItemId: "card-1" } },
        { label: "Card two", value: "two", fields: { typebotItemId: "card-2" } },
      ],
    });
    expect(fields.get("range")).toMatchObject({
      type: "datetime",
      label: "Range",
      validation: { min: "2026-01-01", max: "2026-12-31" },
    });
    expect(fields.get("time")).toMatchObject({ type: "time", label: "Time", timeFormat: "HH:mm" });
    expect(fields.get("rating")).toMatchObject({
      type: "rating",
      rating: { min: 0, max: 9, icon: "heart" },
    });
    expect(fields.get("website")).toMatchObject({ type: "url", label: "Website" });

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "typebot-branching-preserved",
        "typebot-options-missing",
        "typebot-dynamic-options-preserved",
        "typebot-cards-approximated",
        "typebot-date-range-preserved",
        "typebot-block-preserved",
        "typebot-integration-preserved",
        "typebot-block-unsupported",
      ]),
    );
    expect((result.form.metadata?.extensions?.typebot as Record<string, any>).orderedGroupIds).toEqual([
      "group-a",
      "group-b",
      "group-c",
    ]);
    expect(new FormEngine(result.form).getVisibleSections().length).toBe(3);
  });

  it("does not misclassify unrelated group/block JSON and rejects invalid input", () => {
    expect(detectFormFormat({ groups: [{ id: "g", blocks: [{ type: "text", content: { plainText: "hi" } }] }] })).toBe("unknown");
    expect(detectFormFormat({ hello: "world" })).toBe("unknown");
    expect(() => convertToForm({ groups: [] }, { format: "typebot" })).toThrow(/Typebot/i);
    expect(() => convertToForm("not json", { format: "typebot" })).toThrow(/Typebot/i);
  });
});
