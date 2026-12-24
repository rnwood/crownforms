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

const TALLY_FORM = {
  id: "tally-1",
  name: "Tally resident survey",
  status: "published",
  settings: { description: "Tell us what you think", submitButtonText: "Send" },
  blocks: [
    { id: "b-title", type: "FORM_TITLE", payload: { text: "Tally resident survey" } },
    { id: "b-intro", type: "TEXT", payload: { html: "<p>Please answer carefully.</p>" } },
    {
      id: "b-name",
      type: "INPUT_TEXT",
      payload: { name: "fullName", text: "Full name", description: "As printed", placeholder: "Ada", required: true, minLength: 2, maxLength: 80 },
    },
    { id: "b-email", type: "INPUT_EMAIL", payload: { name: "email", text: "Email", required: true } },
    { id: "b-page", type: "PAGE_BREAK", payload: { title: "Feedback" } },
    { id: "b-number", type: "INPUT_NUMBER", payload: { name: "age", text: "Age", min: 18, max: 120 } },
    { id: "b-long", type: "TEXTAREA", payload: { name: "comments", text: "Comments" } },
    {
      id: "b-choice",
      type: "MULTIPLE_CHOICE",
      payload: {
        name: "service",
        text: "Favourite service",
        required: true,
        options: [
          { id: "bins", text: "Bins" },
          { id: "roads", text: "Roads", image: "roads.png" },
        ],
        allowOther: true,
        conditionalLogic: [{ when: "..." }],
      },
    },
    {
      id: "b-multi",
      type: "CHECKBOXES",
      payload: { name: "services", text: "Services used", options: [{ id: "bins", text: "Bins" }, { id: "benefits", text: "Benefits" }] },
    },
    { id: "b-drop", type: "DROPDOWN", payload: { name: "district", text: "District", options: [{ id: "n", text: "North" }, { id: "s", text: "South" }] } },
    { id: "b-rating", type: "RATING", payload: { name: "satisfaction", text: "Satisfaction", max: 5, icon: "star", labels: ["Poor", "Great"] } },
    { id: "b-scale", type: "LINEAR_SCALE", payload: { name: "recommend", text: "Recommend us?", min: 0, max: 10, step: 1, suffix: "/10" } },
    { id: "b-nps", type: "NPS", payload: { name: "npsScore", text: "Likelihood to recommend?" } },
    {
      id: "b-file",
      type: "FILE_UPLOAD",
      payload: { name: "evidence", text: "Evidence", multiple: true, maxFiles: 3, maxFileSize: 5, accept: [".pdf", ".png"] },
    },
    { id: "b-sig", type: "SIGNATURE", payload: { name: "signature", text: "Signature" } },
    { id: "b-hidden", type: "HIDDEN_FIELDS", payload: { fields: [{ name: "utm_source", value: "web" }] } },
    { id: "b-calc", type: "CALCULATED_FIELDS", payload: { calculatedFields: [{ name: "doubleAge", label: "Double age", formula: "{age} * 2" }] } },
    { id: "b-payment", type: "PAYMENT", payload: { name: "fee", text: "Fee", amount: 12.5, currency: "gbp" } },
    {
      id: "b-matrix",
      type: "MATRIX",
      payload: {
        name: "rateAreas",
        text: "Rate each area",
        rows: [{ id: "bins", text: "Bins" }],
        columns: [{ id: "good", text: "Good" }, { id: "bad", text: "Bad" }],
      },
    },
    { id: "b-ranking", type: "RANKING", payload: { name: "priority", text: "Priority", options: [{ id: "roads", text: "Roads" }, { id: "bins", text: "Bins" }] } },
    { id: "b-group", type: "QUESTION_GROUP", payload: { name: "household", text: "Household" }, questionGroupUuid: "grp-1" },
    { id: "b-member", type: "INPUT_TEXT", payload: { name: "memberName", text: "Member name" }, questionGroupUuid: "grp-1" },
    { id: "b-future", type: "FUTURE_BLOCK", payload: { name: "future", text: "Future block" } },
  ],
};

const FILLOUT_FORM = {
  id: "fillout-1",
  name: "Fillout resident survey",
  description: "Help us improve services.",
  settings: { theme: "light", redirectUrl: "https://example.gov.uk/thanks" },
  logic: [{ type: "jump", target: "step-2" }],
  steps: [
    {
      id: "step-1",
      name: "About you",
      elements: [
        {
          id: "e-name",
          type: "ShortAnswer",
          name: "fullName",
          title: "Full name",
          description: "As printed",
          placeholder: "Ada",
          required: true,
          minLength: 2,
          maxLength: 80,
        },
        { id: "e-email", type: "Email", name: "email", title: "Email", required: true },
        { id: "e-long", type: "LongAnswer", name: "comments", title: "Comments" },
        { id: "e-number", type: "Number", name: "age", title: "Age", min: 18, max: 120 },
        { id: "e-date", type: "Date", name: "visitDate", title: "Visit date" },
        { id: "e-heading", type: "Heading", name: "heading", title: "Please answer" },
      ],
    },
    {
      id: "step-2",
      name: "Feedback",
      elements: [
        {
          id: "e-choice",
          type: "MultipleChoice",
          name: "service",
          title: "Favourite service",
          required: true,
          options: [{ id: "bins", label: "Bins" }, { id: "roads", label: "Roads" }],
          allowOther: true,
          logic: [{ when: "..." }],
        },
        { id: "e-drop", type: "Dropdown", name: "district", title: "District", options: [{ id: "n", label: "North" }] },
        {
          id: "e-multi",
          type: "MultipleSelect",
          name: "services",
          title: "Services used",
          options: [{ id: "bins", label: "Bins" }, { id: "benefits", label: "Benefits" }],
        },
        { id: "e-consent", type: "Checkbox", name: "consent", title: "I agree", required: true },
        { id: "e-rating", type: "StarRating", name: "satisfaction", title: "Satisfaction", max: 5 },
        { id: "e-scale", type: "OpinionScale", name: "recommend", title: "Recommend?", min: 0, max: 10 },
        { id: "e-nps", type: "NPS", name: "npsScore", title: "How likely to recommend?" },
        {
          id: "e-file",
          type: "FileUpload",
          name: "evidence",
          title: "Evidence",
          multiple: true,
          accept: ["image/*"],
          maxFiles: 3,
          maxFileSize: 5,
        },
        { id: "e-sig", type: "Signature", name: "signature", title: "Signature" },
        { id: "e-address", type: "Address", name: "address", title: "Address" },
        {
          id: "e-matrix",
          type: "Matrix",
          name: "rateAreas",
          title: "Rate areas",
          rows: [{ id: "bins", label: "Bins" }],
          columns: [{ id: "good", label: "Good" }, { id: "bad", label: "Bad" }],
        },
        { id: "e-ranking", type: "Ranking", name: "priority", title: "Priority", options: [{ id: "roads", label: "Roads" }, { id: "bins", label: "Bins" }] },
        { id: "e-payment", type: "Payment", name: "fee", title: "Fee", amount: 12.5, currency: "gbp" },
        { id: "e-calc", type: "Calculation", name: "doubleAge", title: "Double age", formula: "age * 2" },
        { id: "e-future", type: "FutureWidget", name: "future", title: "Future widget" },
      ],
    },
  ],
};

const COGNITO_FORM = {
  Name: "Cognito resident survey",
  Key: "cognito-1",
  Description: "Tell us what you think.",
  ConfirmationMessage: "Thanks for completing.",
  SubmitButtonText: "Send survey",
  Settings: { Theme: "default" },
  Fields: [
    {
      Id: "f1",
      Key: "fullName",
      Type: "Text",
      Label: "Full name",
      Description: "As printed",
      Placeholder: "Ada",
      Required: true,
      MinLength: 2,
      MaxLength: 80,
    },
    { Id: "f2", Key: "email", Type: "Email", Label: "Email", Required: true },
    { Id: "f3", Key: "comments", Type: "Textarea", Label: "Comments" },
    { Id: "f4", Key: "age", Type: "Number", Label: "Age", Min: 18, Max: 120 },
    {
      Id: "f5",
      Key: "service",
      Type: "Choice",
      Label: "Favourite service",
      Required: true,
      Options: [{ Value: "bins", Text: "Bins" }, { Value: "roads", Text: "Roads" }],
      AllowOther: true,
      Visibility: { Field: "fullName", Operator: "IsNotEmpty" },
    },
    { Id: "f6", Key: "district", Type: "Dropdown", Label: "District", Options: [{ Value: "n", Text: "North" }] },
    {
      Id: "f7",
      Key: "services",
      Type: "Checkboxes",
      Label: "Services used",
      Options: [{ Value: "bins", Text: "Bins" }, { Value: "benefits", Text: "Benefits" }],
    },
    { Id: "f8", Key: "satisfaction", Type: "Rating", Label: "Satisfaction", Max: 5, Icon: "star" },
    { Id: "f9", Key: "recommend", Type: "LinearScale", Label: "Recommend?", Min: 0, Max: 10 },
    { Id: "f10", Key: "npsScore", Type: "NPS", Label: "How likely to recommend?" },
    {
      Id: "f11",
      Key: "evidence",
      Type: "FileUpload",
      Label: "Evidence",
      Multiple: true,
      MaxFiles: 3,
      MaxFileSize: 5,
      AllowedExtensions: [".pdf", ".png"],
    },
    { Id: "f12", Key: "signature", Type: "Signature", Label: "Signature" },
    { Id: "f13", Key: "address", Type: "Address", Label: "Address" },
    {
      Id: "f14",
      Key: "rateAreas",
      Type: "Matrix",
      Label: "Rate areas",
      Rows: [{ Value: "bins", Text: "Bins" }],
      Columns: [{ Value: "good", Text: "Good" }, { Value: "bad", Text: "Bad" }],
    },
    {
      Id: "f15",
      Key: "priority",
      Type: "Ranking",
      Label: "Priority",
      Items: [{ Value: "roads", Text: "Roads" }, { Value: "bins", Text: "Bins" }],
    },
    { Id: "f16", Key: "fee", Type: "Payment", Label: "Fee", Amount: 12.5, Currency: "gbp" },
    { Id: "f17", Key: "doubleAge", Type: "Calculation", Label: "Double age", Formula: "Age * 2" },
    { Id: "f18", Key: "intro", Type: "Content", Label: "Intro", Content: "<p>Please answer carefully.</p>" },
    {
      Id: "f19",
      Key: "members",
      Type: "RepeatingSection",
      Label: "Household members",
      MinItems: 1,
      MaxItems: 3,
      Fields: [
        { Id: "f19a", Key: "memberName", Type: "Text", Label: "Member name", Required: true },
        { Id: "f19b", Key: "memberAge", Type: "Number", Label: "Member age" },
      ],
    },
    { Id: "f20", Key: "future", Type: "FutureWidget", Label: "Future widget" },
  ],
};

describe("Tally form importer", () => {
  it("converts blocks, pages, choices, calculations, groups, hidden fields, payments and future blocks", () => {
    expect(detectFormFormat(TALLY_FORM)).toBe("tally");
    const result = convertToForm(TALLY_FORM);
    expect(result.sourceFormat).toBe("tally");
    expect(result.form.id).toBe("tally-1");
    expect(result.form.title).toBe("Tally resident survey");
    expect(result.form.description).toBe("Tell us what you think");
    expect(result.form.sections.map((section) => section.title)).toEqual(["Page 1", "Feedback"]);
    expect(result.form.metadata?.source).toMatchObject({ vendor: "tally", formId: "tally-1", formName: "Tally resident survey" });
    expect(result.form.metadata?.extensions?.tally).toMatchObject({ formId: "tally-1", status: "published", blockCount: 23 });
    expect(result.form.metadata?.extensions?.survey).toMatchObject({ nps: [{ fieldKey: "npsScore", label: "Likelihood to recommend?" }] });

    const fields = allFields(result.form);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    expect(fields[0]).toMatchObject({ type: "static", content: "<p>Please answer carefully.</p>" });
    expect(byKey.get("fullName")).toMatchObject({
      type: "text",
      label: "Full name",
      hint: "As printed",
      placeholder: "Ada",
      required: true,
      validation: { minLength: 2, maxLength: 80 },
    });
    expect(byKey.get("email")).toMatchObject({ type: "email", required: true });
    expect(byKey.get("age")).toMatchObject({ type: "number", validation: { min: 18, max: 120 } });
    expect(byKey.get("comments")?.type).toBe("textarea");
    expect(byKey.get("service")).toMatchObject({ type: "radio", label: "Favourite service", required: true, allowOther: true });
    expect(byKey.get("service")?.options).toEqual([
      { label: "Bins", value: "bins" },
      { label: "Roads", value: "roads", fields: { image: "roads.png" } },
    ]);
    expect(byKey.get("services")).toMatchObject({ type: "checkboxes", multiple: true });
    expect(byKey.get("district")).toMatchObject({ type: "select", label: "District" });
    expect(byKey.get("satisfaction")).toMatchObject({
      type: "rating",
      rating: { min: 1, max: 5, icon: "star", labels: ["Poor", "Great"] },
    });
    expect(byKey.get("recommend")).toMatchObject({
      type: "range",
      range: { min: 0, max: 10, step: 1, showValue: true, suffix: "/10" },
    });
    expect(byKey.get("npsScore")).toMatchObject({ type: "range", range: { min: 0, max: 10, step: 1, showValue: true } });
    expect(byKey.get("evidence")).toMatchObject({
      type: "file",
      multiple: true,
      validation: { maxFiles: 3, maxFileSizeMb: 5, accept: [".pdf", ".png"] },
    });
    expect(byKey.get("signature")?.type).toBe("signature");
    expect(byKey.get("utm_source")).toMatchObject({ type: "hidden", defaultValue: "web" });
    expect(byKey.get("doubleAge")).toMatchObject({ type: "calculated", formula: "age * 2" });
    expect(byKey.get("fee")).toMatchObject({
      type: "payment",
      payment: { provider: "sandbox", amount: 12.5, currency: "GBP", description: "Fee" },
    });
    expect(byKey.get("rateAreas")).toMatchObject({
      type: "matrix",
      matrix: {
        rows: [{ label: "Bins", value: "bins" }],
        columns: [{ label: "Good", value: "good" }, { label: "Bad", value: "bad" }],
        multiple: false,
      },
    });
    expect(byKey.get("priority")).toMatchObject({ type: "ranking" });
    expect(byKey.get("priority")?.options?.map((option) => option.value)).toEqual(["roads", "bins"]);
    expect(byKey.get("household")).toMatchObject({ type: "group", label: "Household" });
    expect(byKey.get("household")?.children?.map((child) => child.key)).toEqual(["memberName"]);
    expect(byKey.get("future")).toMatchObject({
      type: "text",
      label: "Future block",
      extensions: { tally: expect.objectContaining({ type: "FUTURE_BLOCK" }) },
    });

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "tally-settings-preserved",
        "tally-logic-preserved",
        "tally-question-group-preserved",
        "tally-block-type-unmapped",
      ]),
    );
  });

  it("round-trips Tally JSON through JSON Forms and rejects malformed exports", () => {
    const converted = convertToForm({ data: TALLY_FORM });
    expect(converted.form.title).toBe("Tally resident survey");
    const exported = exportToJsonForms(converted.form);
    const reimported = convertToForm({ schema: exported.schema, uischema: exported.uischema });
    expect(reimported.sourceFormat).toBe("jsonforms");
    expect(reimported.form.title).toBe("Tally resident survey");
    const byKey = new Map(allFields(reimported.form).map((field) => [field.key, field]));
    expect(byKey.get("fullName")).toMatchObject({ label: "Full name", type: "text", required: true });
    expect(byKey.get("service")?.options?.map((option) => option.label)).toEqual(["Bins", "Roads"]);
    expect(() => convertToForm({ blocks: [] }, { format: "tally" })).toThrow(/Tally imports/i);
  });
});

describe("Fillout form importer", () => {
  it("converts steps, element types, options, validation, sections, settings and future elements", () => {
    expect(detectFormFormat(FILLOUT_FORM)).toBe("fillout");
    const result = convertToForm(FILLOUT_FORM);
    expect(result.sourceFormat).toBe("fillout");
    expect(result.form.id).toBe("fillout-1");
    expect(result.form.title).toBe("Fillout resident survey");
    expect(result.form.description).toBe("Help us improve services.");
    expect(result.form.sections.map((section) => section.title)).toEqual(["About you", "Feedback"]);
    expect(result.form.metadata?.source).toMatchObject({ vendor: "fillout", formId: "fillout-1", formName: "Fillout resident survey" });
    expect(result.form.metadata?.extensions?.fillout).toMatchObject({ formId: "fillout-1", stepCount: 2 });
    expect(result.form.metadata?.extensions?.survey).toMatchObject({ nps: [{ fieldKey: "npsScore", label: "How likely to recommend?" }] });

    const byKey = new Map(allFields(result.form).map((field) => [field.key, field]));
    expect(byKey.get("fullName")).toMatchObject({
      type: "text",
      label: "Full name",
      hint: "As printed",
      placeholder: "Ada",
      required: true,
      validation: { minLength: 2, maxLength: 80 },
    });
    expect(byKey.get("email")).toMatchObject({ type: "email", required: true });
    expect(byKey.get("comments")?.type).toBe("textarea");
    expect(byKey.get("age")).toMatchObject({ type: "number", validation: { min: 18, max: 120 } });
    expect(byKey.get("visitDate")?.type).toBe("date");
    expect(byKey.get("heading")).toMatchObject({ type: "static", content: "Please answer" });
    expect(byKey.get("service")).toMatchObject({ type: "radio", label: "Favourite service", required: true, allowOther: true });
    expect(byKey.get("service")?.options).toEqual([
      { label: "Bins", value: "bins" },
      { label: "Roads", value: "roads" },
    ]);
    expect(byKey.get("district")).toMatchObject({ type: "select", label: "District" });
    expect(byKey.get("services")).toMatchObject({ type: "checkboxes", multiple: true });
    expect(byKey.get("consent")).toMatchObject({ type: "checkbox", label: "I agree", required: true });
    expect(byKey.get("satisfaction")).toMatchObject({ type: "rating", rating: { min: 1, max: 5, icon: "star" } });
    expect(byKey.get("recommend")).toMatchObject({ type: "range", range: { min: 0, max: 10, step: 1, showValue: true } });
    expect(byKey.get("npsScore")).toMatchObject({ type: "range", range: { min: 0, max: 10, step: 1, showValue: true } });
    expect(byKey.get("evidence")).toMatchObject({
      type: "image",
      multiple: true,
      image: { multiple: true },
      validation: { maxFiles: 3, maxFileSizeMb: 5, accept: ["image/*"] },
    });
    expect(byKey.get("signature")?.type).toBe("signature");
    expect(byKey.get("address")?.type).toBe("address");
    expect(byKey.get("rateAreas")).toMatchObject({
      type: "matrix",
      matrix: { rows: [{ label: "Bins", value: "bins" }], columns: [{ label: "Good", value: "good" }, { label: "Bad", value: "bad" }], multiple: false },
    });
    expect(byKey.get("priority")).toMatchObject({ type: "ranking" });
    expect(byKey.get("fee")).toMatchObject({ type: "payment", payment: { amount: 12.5, currency: "GBP", description: "Fee" } });
    expect(byKey.get("doubleAge")).toMatchObject({
      type: "calculated",
      extensions: { fillout: expect.objectContaining({ raw: expect.objectContaining({ formula: "age * 2" }) }) },
    });
    expect(byKey.get("future")).toMatchObject({
      type: "text",
      label: "Future widget",
      extensions: { fillout: expect.objectContaining({ type: "FutureWidget" }) },
    });

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "fillout-settings-preserved",
        "fillout-logic-preserved",
        "fillout-calculation-preserved",
        "fillout-element-type-unmapped",
      ]),
    );
  });

  it("supports flat elements, JSON Forms round-trip and malformed input rejection", () => {
    const flat = {
      id: "flat-fillout",
      name: "Flat Fillout form",
      elements: [
        { id: "e1", type: "ShortAnswer", name: "name", title: "Your name", required: true },
        { id: "e2", type: "YesNo", name: "consent", title: "Do you consent?" },
      ],
    };
    expect(detectFormFormat(flat)).toBe("fillout");
    const converted = convertToForm({ data: flat });
    expect(converted.form.title).toBe("Flat Fillout form");
    expect(converted.form.sections).toHaveLength(1);
    expect(allFields(converted.form).map((field) => field.key)).toEqual(["name", "consent"]);
    expect(allFields(converted.form)[1]?.options?.map((option) => option.label)).toEqual(["Yes", "No"]);
    const exported = exportToJsonForms(converted.form);
    const reimported = convertToForm({ schema: exported.schema, uischema: exported.uischema });
    expect(reimported.form.title).toBe("Flat Fillout form");
    expect(new Map(allFields(reimported.form).map((field) => [field.key, field])).get("name")).toMatchObject({
      label: "Your name",
      type: "text",
      required: true,
    });
    expect(() => convertToForm({ steps: [] }, { format: "fillout" })).toThrow(/Fillout imports/i);
  });
});

describe("Cognito Forms importer", () => {
  it("converts fields, sections/repeaters, payment, calculations, settings and future types", () => {
    expect(detectFormFormat(COGNITO_FORM)).toBe("cognitoforms");
    const result = convertToForm(COGNITO_FORM);
    expect(result.sourceFormat).toBe("cognitoforms");
    expect(result.form.id).toBe("cognito-1");
    expect(result.form.title).toBe("Cognito resident survey");
    expect(result.form.description).toBe("Tell us what you think.");
    expect(result.form.submission).toEqual({ message: "Thanks for completing.", continueLabel: "Send survey" });
    expect(result.form.metadata?.source).toMatchObject({ vendor: "cognitoforms", formId: "cognito-1", formName: "Cognito resident survey" });
    expect(result.form.metadata?.extensions?.cognitoforms).toMatchObject({ formId: "cognito-1", key: "cognito-1", fieldCount: 20 });
    expect(result.form.metadata?.extensions?.survey).toMatchObject({ nps: [{ fieldKey: "npsScore", label: "How likely to recommend?" }] });

    const byKey = new Map(allFields(result.form).map((field) => [field.key, field]));
    expect(byKey.get("fullName")).toMatchObject({
      type: "text",
      label: "Full name",
      hint: "As printed",
      placeholder: "Ada",
      required: true,
      validation: { minLength: 2, maxLength: 80 },
    });
    expect(byKey.get("email")).toMatchObject({ type: "email", required: true });
    expect(byKey.get("comments")?.type).toBe("textarea");
    expect(byKey.get("age")).toMatchObject({ type: "number", validation: { min: 18, max: 120 } });
    expect(byKey.get("service")).toMatchObject({ type: "radio", label: "Favourite service", required: true, allowOther: true });
    expect(byKey.get("service")?.options).toEqual([
      { label: "Bins", value: "bins" },
      { label: "Roads", value: "roads" },
    ]);
    expect(byKey.get("district")).toMatchObject({ type: "select", label: "District" });
    expect(byKey.get("services")).toMatchObject({ type: "checkboxes", multiple: true });
    expect(byKey.get("satisfaction")).toMatchObject({ type: "rating", rating: { min: 1, max: 5, icon: "star" } });
    expect(byKey.get("recommend")).toMatchObject({ type: "range", range: { min: 0, max: 10, step: 1, showValue: true } });
    expect(byKey.get("npsScore")).toMatchObject({ type: "range", range: { min: 0, max: 10, step: 1, showValue: true } });
    expect(byKey.get("evidence")).toMatchObject({
      type: "file",
      multiple: true,
      validation: { maxFiles: 3, maxFileSizeMb: 5, accept: [".pdf", ".png"] },
    });
    expect(byKey.get("signature")?.type).toBe("signature");
    expect(byKey.get("address")?.type).toBe("address");
    expect(byKey.get("rateAreas")).toMatchObject({
      type: "matrix",
      matrix: { rows: [{ label: "Bins", value: "bins" }], columns: [{ label: "Good", value: "good" }, { label: "Bad", value: "bad" }], multiple: false },
    });
    expect(byKey.get("priority")).toMatchObject({ type: "ranking" });
    expect(byKey.get("priority")?.options?.map((option) => option.value)).toEqual(["roads", "bins"]);
    expect(byKey.get("fee")).toMatchObject({ type: "payment", payment: { amount: 12.5, currency: "GBP", description: "Fee" } });
    expect(byKey.get("doubleAge")).toMatchObject({
      type: "calculated",
      label: "Double age",
      extensions: { cognitoforms: expect.objectContaining({ type: "Calculation", raw: expect.objectContaining({ Formula: "Age * 2" }) }) },
    });
    expect(byKey.get("intro")).toMatchObject({ type: "static", label: "Intro", content: "<p>Please answer carefully.</p>" });
    expect(byKey.get("members")).toMatchObject({ type: "repeater", label: "Household members", minItems: 1, maxItems: 3 });
    expect(byKey.get("members")?.children?.map((child) => child.key)).toEqual(["memberName", "memberAge"]);
    expect(byKey.get("future")).toMatchObject({
      type: "text",
      label: "Future widget",
      extensions: { cognitoforms: expect.objectContaining({ type: "FutureWidget" }) },
    });

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "cognitoforms-settings-preserved",
        "cognitoforms-logic-preserved",
        "cognitoforms-calculation-preserved",
        "cognitoforms-field-type-unmapped",
      ]),
    );
  });

  it("supports Sections exports, JSON Forms round-trip and malformed input rejection", () => {
    const sectioned = {
      Name: "Sectioned Cognito form",
      Key: "cognito-sections",
      Sections: [
        {
          Id: "s1",
          Title: "Group one",
          Description: "First group",
          Fields: [
            { Id: "a", Key: "name", Type: "Text", Label: "Name", Required: true },
            { Id: "b", Key: "colour", Type: "Choice", Label: "Colour", Options: [{ Value: "red", Text: "Red" }, { Value: "blue", Text: "Blue" }] },
          ],
        },
      ],
    };
    expect(detectFormFormat(sectioned)).toBe("cognitoforms");
    const converted = convertToForm({ data: sectioned });
    expect(converted.form.title).toBe("Sectioned Cognito form");
    expect(converted.form.sections.map((section) => section.title)).toEqual(["Group one"]);
    expect(converted.form.sections[0]?.description).toBe("First group");
    expect(allFields(converted.form).map((field) => field.key)).toEqual(["name", "colour"]);

    const roundTrip = convertToForm(COGNITO_FORM);
    const exported = exportToJsonForms(roundTrip.form);
    const reimported = convertToForm({ schema: exported.schema, uischema: exported.uischema });
    expect(reimported.form.title).toBe("Cognito resident survey");
    const byKey = new Map(allFields(reimported.form).map((field) => [field.key, field]));
    expect(byKey.get("fullName")).toMatchObject({ label: "Full name", type: "text", required: true });
    expect(byKey.get("service")?.options?.map((option) => option.label)).toEqual(["Bins", "Roads"]);
    expect(() => convertToForm({ Fields: [] }, { format: "cognitoforms" })).toThrow(/Cognito Forms imports/i);
  });
});
