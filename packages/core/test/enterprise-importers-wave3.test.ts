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

const JIRA_REQUEST_TYPE = {
  requestTypeId: "42",
  requestTypeName: "Laptop request",
  description: "Request a laptop",
  serviceDeskId: "10",
  portal: { name: "IT Help" },
  workflow: { name: "Laptop approval" },
  approvals: [{ name: "Manager approval" }],
  fields: [
    {
      fieldId: "summary",
      name: "Summary",
      required: true,
      fieldType: "com.atlassian.jira.plugin.system.customfieldtypes:textfield",
      description: "Brief summary",
    },
    {
      fieldId: "description",
      name: "Description",
      required: true,
      fieldType: "com.atlassian.jira.plugin.system.customfieldtypes:textarea",
    },
    {
      fieldId: "customfield_10001",
      name: "Favourite service",
      required: true,
      fieldType: "com.atlassian.jira.plugin.system.customfieldtypes:select",
      validValues: [
        { value: "bins", label: "Bins" },
        { value: "roads", label: "Roads" },
      ],
    },
    {
      fieldId: "customfield_10002",
      name: "Services used",
      fieldType: "com.atlassian.jira.plugin.system.customfieldtypes:multicheckboxes",
      validValues: [
        { value: "bins", label: "Bins" },
        { value: "benefits", label: "Benefits" },
      ],
    },
    {
      fieldId: "customfield_10003",
      name: "Laptop model",
      fieldType: "com.atlassian.jira.plugin.system.customfieldtypes:radiobuttons",
      validValues: [
        { value: "standard", label: "Standard" },
        { value: "dev", label: "Developer" },
      ],
    },
    {
      fieldId: "customfield_10004",
      name: "Budget",
      fieldType: "com.atlassian.jira.plugin.system.customfieldtypes:float",
      min: 0,
      max: 5000,
    },
    {
      fieldId: "customfield_10005",
      name: "Delivery date",
      fieldType: "com.atlassian.jira.plugin.system.customfieldtypes:datepicker",
    },
    {
      fieldId: "customfield_10006",
      name: "Justification",
      fieldType: "com.atlassian.jira.plugin.system.customfieldtypes:textarea",
      maxLength: 500,
    },
    {
      fieldId: "customfield_10007",
      name: "Requested for",
      fieldType: "com.atlassian.jira.plugin.system.customfieldtypes:userpicker",
    },
    {
      fieldId: "customfield_10008",
      name: "Region",
      fieldType: "com.atlassian.jira.plugin.system.customfieldtypes:cascadingselect",
      validValues: [{ value: "uk", label: "UK" }],
    },
    {
      fieldId: "customfield_10009",
      name: "Labels",
      fieldType: "com.atlassian.jira.plugin.system.customfieldtypes:labels",
    },
    {
      fieldId: "customfield_10010",
      name: "Evidence",
      fieldType: "com.atlassian.jira.plugin.system.customfieldtypes:fileupload",
      maxFiles: 3,
      maxFileSize: 5,
      accept: [".pdf"],
      multiple: true,
    },
    {
      fieldId: "customfield_10011",
      name: "Priority",
      fieldType: "priority",
      validValues: [
        { value: "high", label: "High" },
        { value: "medium", label: "Medium" },
      ],
    },
    {
      fieldId: "customfield_10012",
      name: "Future",
      fieldType: "com.example:future",
    },
  ],
};

const JIRA_PROFORMA = {
  requestTypeId: "77",
  form: {
    id: "pf-1",
    name: "ProForma request",
    description: "ProForma description",
    sections: [
      {
        name: "About you",
        description: "Your details",
        fields: [
          { id: "f1", type: "text", label: "Your name", required: true },
          { id: "f2", type: "select", label: "Service", options: [{ value: "bins", label: "Bins" }] },
          { id: "f3", type: "file", label: "Evidence" },
        ],
      },
      {
        name: "Feedback",
        fields: [
          { id: "f4", type: "textarea", label: "Comments" },
          { id: "f5", type: "future", label: "Future" },
        ],
      },
    ],
  },
};

const DYNAMICS_DATAVERSE = {
  customerVoice: true,
  msfp_surveyid: "cv-1",
  msfp_name: "Customer Voice survey",
  msfp_description: "Tell us about your experience.",
  msfp_language: "en-GB",
  settings: { theme: "default" },
  scoring: { model: "nps" },
  msfp_questions: [
    {
      msfp_questionid: "q1",
      msfp_questiontype: "Text",
      msfp_questiontext: "Your name",
      msfp_required: true,
      restriction: "text",
      longAnswer: false,
    },
    { msfp_questionid: "q2", msfp_questiontype: "Text", msfp_questiontext: "Comments", longAnswer: true },
    {
      msfp_questionid: "q3",
      msfp_questiontype: "Choice",
      msfp_questiontext: "Favourite service",
      required: true,
      choices: [
        { value: "bins", label: "Bins" },
        { value: "roads", label: "Roads" },
      ],
      allowOther: true,
      branching: { type: "skip" },
    },
    {
      msfp_questionid: "q4",
      msfp_questiontype: "Choice",
      msfp_questiontext: "Services used",
      multipleAnswers: true,
      msfp_choices: [
        { Value: "bins", Text: "Bins" },
        { Value: "benefits", Text: "Benefits" },
      ],
    },
    {
      msfp_questionid: "q5",
      msfp_questiontype: "Choice",
      msfp_questiontext: "District",
      dropdown: true,
      choices: [
        { value: "n", label: "North" },
        { value: "s", label: "South" },
      ],
    },
    {
      msfp_questionid: "q6",
      msfp_questiontype: "Rating",
      msfp_questiontext: "Satisfaction",
      levels: 5,
      symbol: "star",
      labels: ["Poor", "Great"],
    },
    {
      msfp_questionid: "q7",
      msfp_questiontype: "Rating",
      msfp_questiontext: "Emoji",
      levels: 5,
      symbol: "smiley",
    },
    { msfp_questionid: "q8", msfp_questiontype: "NPS", msfp_questiontext: "How likely to recommend?" },
    { msfp_questionid: "q9", msfp_questiontype: "Date", msfp_questiontext: "Visit date" },
    {
      msfp_questionid: "q10",
      msfp_questiontype: "Ranking",
      msfp_questiontext: "Priority",
      choices: [
        { value: "roads", label: "Roads" },
        { value: "bins", label: "Bins" },
      ],
    },
    {
      msfp_questionid: "q11",
      msfp_questiontype: "Likert",
      msfp_questiontext: "Rate services",
      rows: [{ value: "bins", label: "Bins" }],
      columns: [
        { value: "1", label: "Poor" },
        { value: "5", label: "Great" },
      ],
    },
    {
      msfp_questionid: "q12",
      msfp_questiontype: "FileUpload",
      msfp_questiontext: "Evidence",
      maxFiles: 3,
      maxFileSize: 5,
      allowedExtensions: [".pdf", ".png"],
    },
    {
      msfp_questionid: "q13",
      msfp_questiontype: "Text",
      msfp_questiontext: "Age",
      restriction: "number",
      min: 18,
      max: 120,
    },
    { msfp_questionid: "q14", msfp_questiontype: "Text", msfp_questiontext: "Email", restriction: "email" },
    { msfp_questionid: "q15", msfp_questiontype: "FutureType", msfp_questiontext: "Future" },
  ],
};

const DYNAMICS_PAGES = {
  customerVoice: true,
  id: "cv-2",
  name: "Customer Voice pages",
  description: "Pages export",
  pages: [
    {
      id: "p1",
      title: "About you",
      description: "Your details",
      questions: [
        { id: "a1", type: "Text", question: "Your name", required: true },
        { id: "a2", type: "Text", question: "Long answer", longAnswer: true },
        { id: "a3", type: "Number", question: "Age" },
      ],
    },
    {
      id: "p2",
      title: "Feedback",
      questions: [
        { id: "b1", type: "Choice", question: "Favourite service", choices: ["Bins", "Roads"] },
        { id: "b2", type: "NPS", question: "Recommend us?" },
      ],
    },
  ],
};

describe("Jira Service Management importer", () => {
  it("converts request type fields, types, choices and preserves workflow/approvals/settings", () => {
    expect(detectFormFormat(JIRA_REQUEST_TYPE)).toBe("jiraservicemanagement");
    const result = convertToForm(JIRA_REQUEST_TYPE);
    expect(result.sourceFormat).toBe("jiraservicemanagement");
    expect(result.form.id).toBe("42");
    expect(result.form.title).toBe("Laptop request");
    expect(result.form.description).toBe("Request a laptop");
    expect(result.form.sections.map((section) => section.title)).toEqual(["Request details"]);
    expect(result.form.metadata?.source).toMatchObject({
      vendor: "jiraservicemanagement",
      formId: "42",
      formName: "Laptop request",
    });
    expect(result.form.metadata?.extensions?.jiraservicemanagement).toMatchObject({
      requestTypeId: "42",
      serviceDeskId: "10",
      portal: { name: "IT Help" },
      workflow: { name: "Laptop approval" },
      approvals: [{ name: "Manager approval" }],
    });

    const byKey = new Map(allFields(result.form).map((field) => [field.key, field]));
    expect(byKey.get("summary")).toMatchObject({
      type: "text",
      label: "Summary",
      hint: "Brief summary",
      required: true,
    });
    expect(byKey.get("description")).toMatchObject({ type: "textarea", label: "Description", required: true });
    expect(byKey.get("customfield_10001")).toMatchObject({ type: "select", label: "Favourite service", required: true });
    expect(byKey.get("customfield_10001")?.options).toEqual([
      { label: "Bins", value: "bins" },
      { label: "Roads", value: "roads" },
    ]);
    expect(byKey.get("customfield_10002")).toMatchObject({ type: "checkboxes", multiple: true });
    expect(byKey.get("customfield_10002")?.options?.map((option) => option.label)).toEqual(["Bins", "Benefits"]);
    expect(byKey.get("customfield_10003")).toMatchObject({ type: "radio", label: "Laptop model" });
    expect(byKey.get("customfield_10004")).toMatchObject({ type: "number", validation: { min: 0, max: 5000 } });
    expect(byKey.get("customfield_10005")?.type).toBe("date");
    expect(byKey.get("customfield_10006")).toMatchObject({ type: "textarea", validation: { maxLength: 500 } });
    expect(byKey.get("customfield_10007")).toMatchObject({ type: "text", label: "Requested for" });
    expect(byKey.get("customfield_10008")).toMatchObject({ type: "select", label: "Region" });
    expect(byKey.get("customfield_10009")).toMatchObject({ type: "text", label: "Labels" });
    expect(byKey.get("customfield_10010")).toMatchObject({
      type: "file",
      multiple: true,
      validation: { maxFiles: 3, maxFileSizeMb: 5, accept: [".pdf"] },
    });
    expect(byKey.get("customfield_10011")).toMatchObject({ type: "select", label: "Priority" });
    expect(byKey.get("customfield_10012")).toMatchObject({
      type: "text",
      label: "Future",
      extensions: { jiraservicemanagement: expect.objectContaining({ type: "com.example:future" }) },
    });

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "jira-workflow-preserved",
        "jira-approvals-preserved",
        "jira-request-type-settings-preserved",
        "jira-user-picker-preserved",
        "jira-cascading-select-preserved",
        "jira-labels-preserved",
        "jira-system-field-preserved",
        "jira-field-type-unmapped",
      ]),
    );
  });

  it("converts sectioned ProForma forms, round-trips through JSON Forms and rejects malformed exports", () => {
    expect(detectFormFormat(JIRA_PROFORMA)).toBe("jiraservicemanagement");
    const result = convertToForm(JIRA_PROFORMA);
    expect(result.form.id).toBe("77");
    expect(result.form.title).toBe("ProForma request");
    expect(result.form.description).toBe("ProForma description");
    expect(result.form.sections.map((section) => section.title)).toEqual(["About you", "Feedback"]);
    expect(result.form.sections[0]?.description).toBe("Your details");
    const byKey = new Map(allFields(result.form).map((field) => [field.key, field]));
    expect(byKey.get("f1")).toMatchObject({ type: "text", label: "Your name", required: true });
    expect(byKey.get("f2")?.options).toEqual([{ label: "Bins", value: "bins" }]);
    expect(byKey.get("f3")?.type).toBe("file");
    expect(byKey.get("f4")?.type).toBe("textarea");
    expect(byKey.get("f5")).toMatchObject({ type: "text", label: "Future" });
    expect(result.issues.some((issue) => issue.code === "jira-field-type-unmapped")).toBe(true);

    const exported = exportToJsonForms(result.form);
    const reimported = convertToForm({ schema: exported.schema, uischema: exported.uischema });
    expect(reimported.form.title).toBe("ProForma request");
    expect(new Map(allFields(reimported.form).map((field) => [field.key, field])).get("f1")).toMatchObject({
      label: "Your name",
      type: "text",
      required: true,
    });
    expect(() => convertToForm({ fields: [] }, { format: "jiraservicemanagement" })).toThrow(/Jira Service Management imports/i);
  });
});

describe("Dynamics 365 Customer Voice importer", () => {
  it("converts question types, choices, NPS, Likert, uploads and preserves settings/scoring/logic", () => {
    expect(detectFormFormat(DYNAMICS_DATAVERSE)).toBe("dynamicscustomervoice");
    const result = convertToForm(DYNAMICS_DATAVERSE);
    expect(result.sourceFormat).toBe("dynamicscustomervoice");
    expect(result.form.id).toBe("cv-1");
    expect(result.form.title).toBe("Customer Voice survey");
    expect(result.form.description).toBe("Tell us about your experience.");
    expect(result.form.sections.map((section) => section.title)).toEqual(["Questions"]);
    expect(result.form.metadata?.source).toMatchObject({
      vendor: "dynamicscustomervoice",
      formId: "cv-1",
      formName: "Customer Voice survey",
    });
    expect(result.form.metadata?.extensions?.dynamicscustomervoice).toMatchObject({
      formId: "cv-1",
      language: "en-GB",
      scoring: { model: "nps" },
      settings: { settings: { theme: "default" } },
    });
    expect(result.form.metadata?.extensions?.survey).toMatchObject({
      nps: [{ fieldKey: "q8", label: "How likely to recommend?" }],
    });

    const byKey = new Map(allFields(result.form).map((field) => [field.key, field]));
    expect(byKey.get("q1")).toMatchObject({ type: "text", label: "Your name", required: true });
    expect(byKey.get("q2")?.type).toBe("textarea");
    expect(byKey.get("q3")).toMatchObject({ type: "radio", label: "Favourite service", required: true, allowOther: true });
    expect(byKey.get("q3")?.options).toEqual([
      { label: "Bins", value: "bins" },
      { label: "Roads", value: "roads" },
    ]);
    expect(byKey.get("q4")).toMatchObject({ type: "checkboxes", multiple: true });
    expect(byKey.get("q4")?.options?.map((option) => option.label)).toEqual(["Bins", "Benefits"]);
    expect(byKey.get("q5")).toMatchObject({ type: "select", label: "District" });
    expect(byKey.get("q6")).toMatchObject({
      type: "rating",
      rating: { min: 1, max: 5, icon: "star", labels: ["Poor", "Great"] },
    });
    expect(byKey.get("q7")).toMatchObject({ type: "rating", rating: { min: 1, max: 5, icon: "number" } });
    expect(byKey.get("q8")).toMatchObject({ type: "range", range: { min: 0, max: 10, step: 1, showValue: true } });
    expect(byKey.get("q9")?.type).toBe("date");
    expect(byKey.get("q10")).toMatchObject({ type: "ranking" });
    expect(byKey.get("q10")?.options?.map((option) => option.value)).toEqual(["roads", "bins"]);
    expect(byKey.get("q11")).toMatchObject({
      type: "matrix",
      matrix: {
        rows: [{ label: "Bins", value: "bins" }],
        columns: [{ label: "Poor", value: "1" }, { label: "Great", value: "5" }],
        multiple: false,
      },
    });
    expect(byKey.get("q12")).toMatchObject({
      type: "file",
      validation: { maxFiles: 3, maxFileSizeMb: 5, accept: [".pdf", ".png"] },
    });
    expect(byKey.get("q13")).toMatchObject({ type: "number", validation: { min: 18, max: 120 } });
    expect(byKey.get("q14")).toMatchObject({ type: "email", label: "Email" });
    expect(byKey.get("q15")).toMatchObject({
      type: "text",
      label: "Future",
      extensions: { dynamicscustomervoice: expect.objectContaining({ type: "FutureType" }) },
    });

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "dynamics-logic-preserved",
        "dynamics-rating-symbol-approximated",
        "dynamics-customer-voice-question-type-unmapped",
        "dynamics-settings-preserved",
        "dynamics-scoring-preserved",
      ]),
    );
  });

  it("converts multi-page exercises with sections, round-trips and rejects malformed exports", () => {
    expect(detectFormFormat(DYNAMICS_PAGES)).toBe("dynamicscustomervoice");
    const result = convertToForm(DYNAMICS_PAGES);
    expect(result.form.title).toBe("Customer Voice pages");
    expect(result.form.sections.map((section) => section.title)).toEqual(["About you", "Feedback"]);
    expect(result.form.sections[0]?.description).toBe("Your details");
    expect(result.form.metadata?.extensions?.survey).toMatchObject({ nps: [{ fieldKey: "b2", label: "Recommend us?" }] });
    const byKey = new Map(allFields(result.form).map((field) => [field.key, field]));
    expect(byKey.get("a1")).toMatchObject({ type: "text", label: "Your name", required: true });
    expect(byKey.get("a2")?.type).toBe("textarea");
    expect(byKey.get("a3")?.type).toBe("number");
    expect(byKey.get("b1")?.options?.map((option) => option.label)).toEqual(["Bins", "Roads"]);
    expect(byKey.get("b2")?.type).toBe("range");

    const exported = exportToJsonForms(result.form);
    const reimported = convertToForm({ schema: exported.schema, uischema: exported.uischema });
    expect(reimported.form.title).toBe("Customer Voice pages");
    expect(new Map(allFields(reimported.form).map((field) => [field.key, field])).get("a1")).toMatchObject({
      label: "Your name",
      type: "text",
      required: true,
    });
    expect(() => convertToForm({ customerVoice: true, questions: [] }, { format: "dynamicscustomervoice" })).toThrow(
      /Dynamics 365 Customer Voice imports/i,
    );
  });
});
