import { describe, expect, it } from "vitest";
import { convertToForm, detectFormFormat, exportToJsonForms, type FormField } from "../src";

function flatten(fields: FormField[]): FormField[] {
  const all: FormField[] = [];
  for (const field of fields) {
    all.push(field);
    if (field.children) all.push(...flatten(field.children));
  }
  return all;
}

function allFields(form: ReturnType<typeof convertToForm>["form"]): FormField[] {
  return form.sections.flatMap((section) => flatten(section.fields));
}

const FORMASSEMBLY_XML = `<?xml version="1.0" encoding="UTF-8"?>
<form version="3" id="fa-form-1">
  <title>FormAssembly service</title>
  <description>Tell us what you need.</description>
  <page>
    <name>About you</name>
    <field id="tfa_1" type="text">
      <title>Full name</title>
      <description>As printed</description>
      <placeholder>Ada</placeholder>
      <required>true</required>
      <minlength>2</minlength>
      <maxlength>80</maxlength>
    </field>
    <field id="tfa_2" type="email"><title>Email</title><required>true</required></field>
    <field id="tfa_3" type="textarea"><title>Comments</title></field>
    <field id="tfa_4" type="name"><title>Applicant name</title><required>true</required></field>
    <field id="tfa_5" type="date"><title>Visit date</title></field>
  </page>
  <page>
    <name>Feedback</name>
    <description>Your views</description>
    <field id="tfa_6" type="radio">
      <title>Favourite service</title>
      <required>true</required>
      <option value="bins">Bins</option>
      <option value="roads">Roads</option>
    </field>
    <field id="tfa_7" type="checkboxes">
      <title>Services used</title>
      <options>Bins
Benefits</options>
    </field>
    <field id="tfa_8" type="select">
      <title>District</title>
      <option value="n">North</option>
      <option value="s">South</option>
    </field>
    <field id="tfa_9" type="number"><title>Age</title><min>18</min><max>120</max></field>
    <field id="tfa_10" type="file"><title>Evidence</title><types>pdf,png</types><max_size>5</max_size><multiple>true</multiple></field>
    <field id="tfa_11" type="signature"><title>Signature</title></field>
    <field id="tfa_12" type="address"><title>Address</title></field>
    <field id="tfa_13" type="matrix">
      <title>Rate areas</title>
      <rowchoices>Bins
Roads</rowchoices>
      <columnchoices>Poor
Good</columnchoices>
    </field>
    <field id="tfa_14" type="payment"><title>Fee</title><amount>12.5</amount><currency>gbp</currency></field>
    <field id="tfa_15" type="creditcard"><title>Card details</title></field>
    <field id="tfa_16" type="calculation"><title>Double age</title><calculation>{tfa_9} * 2</calculation></field>
    <field id="tfa_17" type="hidden"><title>Source</title><default>web</default></field>
    <field id="tfa_18" type="html"><title>Intro</title><content><![CDATA[<p>Please answer carefully.</p>]]></content></field>
    <field id="tfa_19" type="future_type"><title>Future field</title></field>
    <field id="tfa_20" type="text"><title>Prefilled</title><prefill>contact.email</prefill><connector>salesforce</connector><logic>value == 1</logic></field>
  </page>
</form>`;

const FORMASSEMBLY_JSON = {
  formAssembly: true,
  form_id: "fa-json-1",
  name: "FormAssembly JSON service",
  description: "JSON export",
  fields: [
    { id: "q1", type: "text", label: "Your name", required: true },
    {
      id: "q2",
      type: "radio",
      label: "Pick one",
      options: [
        { label: "Alpha", value: "a" },
        { label: "Beta", value: "b" },
      ],
    },
    { id: "q3", type: "nps", label: "Recommend us?" },
    { id: "q4", type: "future_type", label: "Future" },
  ],
  submit: { confirmation: "Thanks" },
};

const FORMSTACK_FORM = {
  id: 42,
  name: "Formstack service",
  description: "Tell us what you think.",
  submit_button_title: "Send survey",
  success_message: "Thanks from Formstack.",
  use_ssl: 1,
  notifications: [{ name: "Admin notification" }],
  theme: "default",
  fields: [
    { id: 1, type: "section", heading: "About you", text: "Your details" },
    {
      id: 2,
      type: "text",
      label: "Full name",
      required: 1,
      description: "As printed",
      placeholder: "Ada",
      minlength: 2,
      maxlength: 80,
    },
    { id: 3, type: "email", label: "Email", required: "1" },
    { id: 4, type: "textarea", label: "Comments" },
    { id: 5, type: "name", label: "Applicant name", required: 1, show_prefix: 1, show_middle: 1, show_suffix: 1 },
    { id: 6, type: "address", label: "Address", show_country: 1 },
    { id: 7, type: "datetime", label: "Appointment" },
    { id: 8, type: "number", label: "Age", min_value: 18, max_value: 120 },
    { id: 9, type: "number", label: "Score", use_slider: 1, min_value: 0, max_value: 10 },
    { id: 10, type: "section", break: 1, heading: "Feedback" },
    {
      id: 11,
      type: "select",
      label: "District",
      options: [
        { label: "North", value: "n" },
        { label: "South", value: "s" },
      ],
    },
    {
      id: 12,
      type: "radio",
      label: "Favourite service",
      required: 1,
      options: "Bins\nRoads",
      option_other: 1,
      option_rand: 1,
    },
    {
      id: 13,
      type: "checkbox",
      label: "Services used",
      options: [
        { label: "Bins", value: "bins" },
        { label: "Benefits", value: "benefits" },
      ],
    },
    {
      id: 14,
      type: "matrix",
      label: "Rate areas",
      rowchoices: "Bins\nRoads",
      columnchoices: "Poor\nGood",
      rowchoices_rand: 1,
    },
    { id: 15, type: "file", label: "Evidence", types: "pdf,png", multiple: 1, max_size: 5 },
    { id: 16, type: "signature", label: "Signature" },
    { id: 17, type: "product", label: "Fee", unit_price: 12.5, currency: "pound" },
    { id: 18, type: "creditcard", label: "Card details" },
    { id: 19, type: "richtext", label: "Intro", text: "<p>Please answer carefully.</p>" },
    { id: 20, type: "embed", label: "Map widget", text: "<script>alert(1)</script>" },
    { id: 21, type: "calculation", label: "Double age", calculation: "{9} * 2" },
    { id: 22, type: "future_widget", label: "Future widget" },
    { id: 23, type: "hidden", label: "Source", default_value: "web" },
    { id: 24, type: "singlecheckbox", label: "I agree", required: 1 },
    { id: 25, type: "phone", label: "Phone" },
  ],
};

describe("FormAssembly importer", () => {
  it("converts FormAssembly XML pages, fields, choices, complex fields and preserved metadata", () => {
    expect(detectFormFormat(FORMASSEMBLY_XML)).toBe("formassembly");
    const result = convertToForm(FORMASSEMBLY_XML);
    expect(result.sourceFormat).toBe("formassembly");
    expect(result.form.id).toBe("fa-form-1");
    expect(result.form.title).toBe("FormAssembly service");
    expect(result.form.description).toBe("Tell us what you need.");
    expect(result.form.sections.map((section) => section.title)).toEqual(["About you", "Feedback"]);
    expect(result.form.sections[1]?.description).toBe("Your views");
    expect(result.form.metadata?.source).toMatchObject({ vendor: "formassembly", formId: "fa-form-1", formName: "FormAssembly service" });
    expect(result.form.metadata?.extensions?.formassembly).toMatchObject({ kind: "xml", formId: "fa-form-1" });

    const byKey = new Map(allFields(result.form).map((field) => [field.key, field]));
    expect(byKey.get("tfa_1")).toMatchObject({
      type: "text",
      label: "Full name",
      hint: "As printed",
      placeholder: "Ada",
      required: true,
      validation: { minLength: 2, maxLength: 80 },
    });
    expect(byKey.get("tfa_2")).toMatchObject({ type: "email", required: true });
    expect(byKey.get("tfa_3")?.type).toBe("textarea");
    expect(byKey.get("tfa_4")).toMatchObject({ type: "group", label: "Applicant name", required: true });
    expect(byKey.get("tfa_4")?.children?.map((child) => [child.key, child.label, child.required])).toEqual([
      ["tfa_4_firstName", "First name", true],
      ["tfa_4_lastName", "Last name", true],
    ]);
    expect(byKey.get("tfa_5")?.type).toBe("date");
    expect(byKey.get("tfa_6")).toMatchObject({ type: "radio", label: "Favourite service", required: true });
    expect(byKey.get("tfa_6")?.options).toEqual([
      { label: "Bins", value: "bins" },
      { label: "Roads", value: "roads" },
    ]);
    expect(byKey.get("tfa_7")).toMatchObject({ type: "checkboxes", multiple: true });
    expect(byKey.get("tfa_7")?.options?.map((option) => option.label)).toEqual(["Bins", "Benefits"]);
    expect(byKey.get("tfa_8")).toMatchObject({ type: "select", label: "District" });
    expect(byKey.get("tfa_9")).toMatchObject({ type: "number", validation: { min: 18, max: 120 } });
    expect(byKey.get("tfa_10")).toMatchObject({
      type: "file",
      multiple: true,
      validation: { accept: [".pdf", ".png"], maxFileSizeMb: 5 },
    });
    expect(byKey.get("tfa_11")?.type).toBe("signature");
    expect(byKey.get("tfa_12")?.type).toBe("address");
    expect(byKey.get("tfa_13")).toMatchObject({
      type: "matrix",
      matrix: {
        rows: [{ label: "Bins", value: "Bins" }, { label: "Roads", value: "Roads" }],
        columns: [{ label: "Poor", value: "Poor" }, { label: "Good", value: "Good" }],
        multiple: false,
      },
    });
    expect(byKey.get("tfa_14")).toMatchObject({
      type: "payment",
      payment: { provider: "sandbox", amount: 12.5, currency: "GBP", description: "Fee" },
    });
    expect(byKey.get("tfa_15")).toMatchObject({ type: "payment", payment: { provider: "sandbox", currency: "GBP" } });
    expect(byKey.get("tfa_16")).toMatchObject({
      type: "calculated",
      extensions: { formassembly: expect.objectContaining({ calculation: "{tfa_9} * 2" }) },
    });
    expect(byKey.get("tfa_17")).toMatchObject({ type: "hidden", defaultValue: "web" });
    expect(byKey.get("tfa_18")).toMatchObject({ type: "static", label: "Intro", content: "<p>Please answer carefully.</p>" });
    expect(byKey.get("tfa_19")).toMatchObject({
      type: "text",
      label: "Future field",
      extensions: { formassembly: expect.objectContaining({ type: "future_type" }) },
    });
    expect(byKey.get("tfa_20")).toMatchObject({
      type: "text",
      extensions: {
        formassembly: expect.objectContaining({ prefill: "contact.email", connector: "salesforce", logic: "value == 1" }),
      },
    });

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "formassembly-creditcard-mapped",
        "formassembly-calculation-preserved",
        "formassembly-field-type-unmapped",
        "formassembly-prefill-preserved",
        "formassembly-connector-preserved",
        "formassembly-logic-preserved",
      ]),
    );
  });

  it("supports FormAssembly JSON exports, xml_data envelopes, round-trip and malformed input", () => {
    expect(detectFormFormat(FORMASSEMBLY_JSON)).toBe("formassembly");
    const result = convertToForm(FORMASSEMBLY_JSON);
    expect(result.form.id).toBe("fa-json-1");
    expect(result.form.title).toBe("FormAssembly JSON service");
    expect(result.form.metadata?.extensions?.formassembly).toMatchObject({ kind: "json", formId: "fa-json-1" });
    expect(result.form.metadata?.extensions?.survey).toMatchObject({
      nps: [{ fieldKey: "q3", label: "Recommend us?" }],
    });
    const byKey = new Map(allFields(result.form).map((field) => [field.key, field]));
    expect(byKey.get("q1")).toMatchObject({ type: "text", label: "Your name", required: true });
    expect(byKey.get("q2")?.options?.map((option) => option.label)).toEqual(["Alpha", "Beta"]);
    expect(byKey.get("q3")).toMatchObject({ type: "range", range: { min: 0, max: 10, step: 1, showValue: true } });
    expect(byKey.get("q4")).toMatchObject({ type: "text", label: "Future" });
    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(expect.arrayContaining(["formassembly-field-type-unmapped", "formassembly-settings-preserved"]));

    // FormAssembly API objects may embed the XML export in xml_data.
    const envelope = { id: 99, name: "Envelope form", xml_data: FORMASSEMBLY_XML };
    expect(detectFormFormat(envelope)).toBe("formassembly");
    const fromEnvelope = convertToForm({ data: envelope });
    expect(fromEnvelope.form.title).toBe("FormAssembly service");
    expect(fromEnvelope.form.metadata?.extensions?.formassembly).toMatchObject({ kind: "xml" });

    const roundTrip = convertToForm(FORMASSEMBLY_JSON);
    const exported = exportToJsonForms(roundTrip.form);
    const reimported = convertToForm({ schema: exported.schema, uischema: exported.uischema });
    expect(reimported.form.title).toBe("FormAssembly JSON service");
    expect(new Map(allFields(reimported.form).map((field) => [field.key, field])).get("q1")).toMatchObject({
      label: "Your name",
      type: "text",
      required: true,
    });
    expect(() => convertToForm({ hello: "world" }, { format: "formassembly" })).toThrow(/FormAssembly imports/i);
  });
});

describe("Formstack importer", () => {
  it("converts sections, field types, complex fields, validation and preserved settings/logic", () => {
    expect(detectFormFormat(FORMSTACK_FORM)).toBe("formstack");
    const result = convertToForm(FORMSTACK_FORM);
    expect(result.sourceFormat).toBe("formstack");
    expect(result.form.id).toBe("42");
    expect(result.form.title).toBe("Formstack service");
    expect(result.form.description).toBe("Tell us what you think.");
    expect(result.form.submission).toEqual({ continueLabel: "Send survey", message: "Thanks from Formstack." });
    expect(result.form.sections.map((section) => section.title)).toEqual(["About you", "Feedback"]);
    expect(result.form.sections[0]?.description).toBe("Your details");
    expect(result.form.metadata?.source).toMatchObject({ vendor: "formstack", formId: "42", formName: "Formstack service" });
    expect(result.form.metadata?.extensions?.formstack).toMatchObject({
      formId: "42",
      useSsl: 1,
      notifications: [{ name: "Admin notification" }],
      theme: "default",
    });
    expect(result.form.metadata?.extensions?.survey).toMatchObject({
      randomisation: [{ fieldKey: "_12", mode: "shuffle" }],
    });

    const byLabel = new Map(allFields(result.form).map((field) => [field.label, field]));
    expect(byLabel.get("Full name")).toMatchObject({
      key: "_2",
      type: "text",
      hint: "As printed",
      placeholder: "Ada",
      required: true,
      validation: { minLength: 2, maxLength: 80 },
    });
    expect(byLabel.get("Email")).toMatchObject({ key: "_3", type: "email", required: true });
    expect(byLabel.get("Comments")?.type).toBe("textarea");
    expect(byLabel.get("Applicant name")).toMatchObject({ type: "group", required: true });
    expect(byLabel.get("Applicant name")?.children?.map((child) => child.label)).toEqual([
      "Prefix",
      "First name",
      "Middle name",
      "Last name",
      "Suffix",
    ]);
    expect(byLabel.get("Address")?.type).toBe("address");
    expect(byLabel.get("Appointment")?.type).toBe("datetime");
    expect(byLabel.get("Age")).toMatchObject({ type: "number", validation: { min: 18, max: 120 } });
    expect(byLabel.get("Score")).toMatchObject({
      type: "range",
      range: { min: 0, max: 10, step: 1, showValue: true },
    });
    expect(byLabel.get("District")?.options).toEqual([
      { label: "North", value: "n" },
      { label: "South", value: "s" },
    ]);
    expect(byLabel.get("Favourite service")).toMatchObject({ type: "radio", required: true, allowOther: true });
    expect(byLabel.get("Favourite service")?.options?.map((option) => option.label)).toEqual(["Bins", "Roads"]);
    expect(byLabel.get("Services used")).toMatchObject({ type: "checkboxes", multiple: true });
    expect(byLabel.get("Services used")?.options?.map((option) => option.value)).toEqual(["bins", "benefits"]);
    expect(byLabel.get("Rate areas")).toMatchObject({
      type: "matrix",
      matrix: {
        rows: [{ label: "Bins", value: "Bins" }, { label: "Roads", value: "Roads" }],
        columns: [{ label: "Poor", value: "Poor" }, { label: "Good", value: "Good" }],
        multiple: false,
      },
    });
    expect(byLabel.get("Evidence")).toMatchObject({
      type: "file",
      multiple: true,
      validation: { accept: [".pdf", ".png"], maxFileSizeMb: 5 },
    });
    expect(byLabel.get("Signature")?.type).toBe("signature");
    expect(byLabel.get("Fee")).toMatchObject({
      type: "payment",
      payment: { provider: "sandbox", amount: 12.5, currency: "GBP", description: "Fee" },
    });
    expect(byLabel.get("Card details")).toMatchObject({ type: "payment", payment: { provider: "sandbox", currency: "GBP" } });
    expect(byLabel.get("Intro")).toMatchObject({ type: "static", content: "<p>Please answer carefully.</p>" });
    expect(byLabel.get("Map widget")).toMatchObject({
      type: "static",
      content: "Embedded content preserved from Formstack; replace with an approved CrownForms block.",
    });
    expect(byLabel.get("Double age")).toMatchObject({
      type: "calculated",
      extensions: { formstack: expect.objectContaining({ raw: expect.objectContaining({ calculation: "{9} * 2" }) }) },
    });
    expect(byLabel.get("Future widget")).toMatchObject({
      type: "text",
      extensions: { formstack: expect.objectContaining({ type: "future_widget" }) },
    });
    expect(byLabel.get("Source")).toMatchObject({ type: "hidden", defaultValue: "web" });
    expect(byLabel.get("I agree")).toMatchObject({ type: "checkbox", required: true });
    expect(byLabel.get("Phone")?.type).toBe("phone");

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "formstack-randomisation-mapped",
        "formstack-randomisation-preserved",
        "formstack-embed-preserved",
        "formstack-creditcard-mapped",
        "formstack-calculation-preserved",
        "formstack-field-type-unmapped",
        "formstack-settings-preserved",
      ]),
    );
    const serialized = JSON.stringify(result.form);
    expect(serialized).toContain("<script>alert(1)</script>");
    expect(byLabel.get("Map widget")?.content).not.toContain("<script>");
  });

  it("round-trips Formstack JSON through JSON Forms and rejects malformed exports", () => {
    const converted = convertToForm({ data: FORMSTACK_FORM });
    expect(converted.form.title).toBe("Formstack service");
    const exported = exportToJsonForms(converted.form);
    const reimported = convertToForm({ schema: exported.schema, uischema: exported.uischema });
    expect(reimported.form.title).toBe("Formstack service");
    const byKey = new Map(allFields(reimported.form).map((field) => [field.key, field]));
    expect(byKey.get("_2")).toMatchObject({ label: "Full name", type: "text", required: true });
    expect(byKey.get("_12")?.options?.map((option) => option.label)).toEqual(["Bins", "Roads"]);
    expect(() => convertToForm({ fields: [] }, { format: "formstack" })).toThrow(/Formstack imports/i);
  });
});
