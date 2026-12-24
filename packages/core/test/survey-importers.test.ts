import { describe, expect, it } from "vitest";
import {
  convertToForm,
  detectFormFormat,
  exportToJsonForms,
  type FormField,
} from "../src";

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

const QUALTRICS_QSF = [
  {
    SurveyEntry: {
      SurveyID: "SV_123456",
      SurveyName: "Resident feedback",
      SurveyDescription: "<p>Tell us about local services.</p>",
      SurveyLanguage: "EN",
    },
    SurveyElements: [
      {
        Element: "BL",
        Payload: {
          QuestionOrder: ["QID1", "QID2", "QID3", "QID4", "QID5"],
          Blocks: [
            {
              ID: "BL_1",
              Description: "About you",
              BlockElements: [
                { Type: "Question", QuestionID: "QID1" },
                { Type: "Question", QuestionID: "QID2" },
              ],
            },
            {
              ID: "BL_2",
              Description: "Feedback",
              BlockElements: [
                { Type: "Question", QuestionID: "QID3" },
                { Type: "Question", QuestionID: "QID4" },
                { Type: "Question", QuestionID: "QID5" },
              ],
            },
          ],
        },
      },
      {
        Element: "FL",
        Payload: {
          Flow: [
            { Type: "Block", ID: "BL_1" },
            { Type: "Branch", ID: "BR_1" },
            { Type: "Block", ID: "BL_2" },
          ],
        },
      },
      {
        Element: "SQ",
        PrimaryAttribute: "QID1",
        SecondaryAttribute: "Name",
        Payload: {
          QuestionType: "TE",
          Selector: "SL",
          QuestionText: "<p>Your full name</p>",
          QuestionDescription: "<span>As printed on your letter</span>",
          DataExportTag: "fullName",
          Validation: { Settings: { ForceResponse: "ON" } },
        },
      },
      {
        Element: "SQ",
        PrimaryAttribute: "QID2",
        Payload: {
          QuestionType: "MC",
          Selector: "SMAVR",
          QuestionText: "Services used",
          DataExportTag: "services",
          Choices: {
            "1": { Display: "Bins" },
            "2": { Display: "Roads" },
            "3": { Display: "Other", TextEntry: true },
          },
          ChoiceOrder: ["1", "2", "3"],
        },
      },
      {
        Element: "SQ",
        PrimaryAttribute: "QID3",
        Payload: {
          QuestionType: "Likert",
          QuestionText: "Satisfaction",
          DataExportTag: "satisfaction",
          Answers: { "1": { Display: "Bins" }, "2": { Display: "Roads" } },
          AnswerOrder: ["1", "2"],
          Choices: { "1": { Display: "Poor" }, "2": { Display: "Good" } },
          ChoiceOrder: ["1", "2"],
          DisplayLogic: {
            "0": { LeftOperand: "QID2", Operator: "Selected", RightOperand: "1" },
            Type: "If",
          },
        },
      },
      {
        Element: "SQ",
        PrimaryAttribute: "QID4",
        Payload: {
          QuestionType: "Slider",
          QuestionText: "Rate local services",
          DataExportTag: "score",
          MinValue: 0,
          MaxValue: 10,
          StepSize: 1,
        },
      },
      {
        Element: "SQ",
        PrimaryAttribute: "QID5",
        Payload: {
          QuestionType: "FutureType",
          QuestionText: "Mystery question",
          DataExportTag: "mystery",
        },
      },
      { Element: "SO", Payload: { SurveyOptions: { ProgressBar: "ON" } } },
    ],
  },
];

const SURVEYMONKEY_DETAILS = {
  id: "sm-survey-42",
  title: "Service survey",
  description: "<p>Help us improve local services.</p>",
  language: "en",
  category: "Local services",
  pages: [
    {
      id: "page-1",
      title: "About you",
      description: "<p>Optional intro</p>",
      position: 1,
      questions: [
        {
          id: "1",
          family: "open_ended",
          subtype: "single",
          headings: [{ heading: "Your name", description: "As printed", position: 1 }],
          required: true,
          position: 1,
        },
        {
          id: "2",
          family: "open_ended",
          subtype: "essay",
          headings: [{ heading: "Comments", position: 1 }],
          position: 2,
        },
        {
          id: "3",
          family: "single_choice",
          subtype: "vertical",
          headings: [{ heading: "Favourite service", position: 1 }],
          required: true,
          position: 3,
          answers: [
            { id: "a1", text: "Bins", position: 1 },
            { id: "a2", text: "Roads", position: 2 },
          ],
        },
        {
          id: "4",
          family: "multiple_choice",
          subtype: "vertical",
          headings: [{ heading: "Services used", position: 1 }],
          position: 4,
          answers: [
            { id: "a1", text: "Bins", position: 1 },
            { id: "a2", text: "Roads", position: 2 },
          ],
        },
      ],
    },
    {
      id: "page-2",
      title: "Feedback",
      position: 2,
      questions: [
        {
          id: "5",
          family: "matrix",
          subtype: "rating",
          headings: [{ heading: "Rate each area", position: 1 }],
          position: 1,
          rows: [
            { id: "r1", text: "Bins", position: 1 },
            { id: "r2", text: "Roads", position: 2 },
          ],
          columns: [
            { id: "c1", text: "Poor", position: 1 },
            { id: "c2", text: "Good", position: 2 },
          ],
        },
        {
          id: "6",
          family: "rating",
          subtype: "star",
          headings: [{ heading: "Overall satisfaction", position: 1 }],
          position: 2,
          answers: [
            { id: "1", text: "1", position: 1 },
            { id: "2", text: "2", position: 2 },
            { id: "3", text: "3", position: 3 },
            { id: "4", text: "4", position: 4 },
            { id: "5", text: "5", position: 5 },
          ],
        },
        {
          id: "7",
          family: "ranking",
          subtype: "default",
          headings: [{ heading: "Priority order", position: 1 }],
          position: 3,
          forced_ranking: true,
          answers: [
            { id: "a1", text: "Bins", position: 1 },
            { id: "a2", text: "Roads", position: 2 },
          ],
        },
        {
          id: "8",
          family: "presentation",
          subtype: "image",
          headings: [{ heading: "Thanks", description: "Image intro", position: 1 }],
          position: 4,
        },
        {
          id: "9",
          family: "future_family",
          subtype: "x",
          headings: [{ heading: "Future question", position: 1 }],
          position: 5,
          display_logic: [{ id: "logic-1" }],
          sorting: "random",
        },
        {
          id: "10",
          family: "open_ended",
          subtype: "single",
          headings: [{ heading: "Contact email", position: 1 }],
          position: 6,
          validation: { type: "email" },
        },
        {
          id: "11",
          family: "open_ended",
          subtype: "number",
          headings: [{ heading: "Age", position: 1 }],
          position: 7,
          validation: { type: "integer", min_value: 18, max_value: 120 },
        },
        {
          id: "12",
          family: "dropdown",
          subtype: "menu",
          headings: [{ heading: "District", position: 1 }],
          position: 8,
          answers: [
            { id: "north", text: "North", position: 1 },
            { id: "south", text: "South", position: 2 },
          ],
        },
        {
          id: "13",
          family: "datetime",
          subtype: "date_only",
          headings: [{ heading: "Visit date", position: 1 }],
          position: 9,
        },
        {
          id: "14",
          family: "boolean",
          subtype: "yes_no",
          headings: [{ heading: "Subscribed?", position: 1 }],
          position: 10,
        },
        {
          id: "15",
          family: "slider",
          subtype: "default",
          headings: [{ heading: "Score", position: 1 }],
          position: 11,
          validation: { min_value: 0, max_value: 10 },
        },
        {
          id: "16",
          family: "file_upload",
          subtype: "single",
          headings: [{ heading: "Evidence", position: 1 }],
          position: 12,
        },
      ],
    },
  ],
  collectors: [{ id: "collector-1", name: "Web link" }],
  custom_variables: { source: "web" },
};

describe("Qualtrics QSF importer", () => {
  it("converts blocks, question types, choices, matrices and display logic with preserved warnings", () => {
    expect(detectFormFormat(QUALTRICS_QSF)).toBe("qualtrics");
    const result = convertToForm(QUALTRICS_QSF);
    expect(result.sourceFormat).toBe("qualtrics");
    expect(result.form.id).toBe("sv-123456");
    expect(result.form.title).toBe("Resident feedback");
    expect(result.form.description).toBe("Tell us about local services.");
    expect(result.form.sections.map((section) => section.title)).toEqual(["About you", "Feedback"]);
    expect(result.form.metadata?.source).toMatchObject({
      vendor: "qualtrics",
      formId: "SV_123456",
      formName: "Resident feedback",
    });
    expect(result.form.metadata?.extensions?.qualtrics).toMatchObject({
      surveyId: "SV_123456",
      language: "EN",
      questionOrder: ["QID1", "QID2", "QID3", "QID4", "QID5"],
    });

    const fields = allFields(result.form);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    expect(byKey.get("fullName")).toMatchObject({
      type: "text",
      label: "Your full name",
      hint: "As printed on your letter",
      required: true,
    });
    expect(byKey.get("services")).toMatchObject({
      type: "checkboxes",
      label: "Services used",
      allowOther: true,
    });
    expect(byKey.get("services")?.options?.map((option) => option.label)).toEqual(["Bins", "Roads", "Other"]);
    expect(byKey.get("services")?.options?.map((option) => option.value)).toEqual(["1", "2", "3"]);
    expect(byKey.get("satisfaction")).toMatchObject({
      type: "matrix",
      label: "Satisfaction",
      visibleWhen: "contains(services, '1')",
    });
    expect(byKey.get("satisfaction")?.matrix?.rows.map((row) => row.label)).toEqual(["Bins", "Roads"]);
    expect(byKey.get("satisfaction")?.matrix?.columns.map((column) => column.label)).toEqual(["Poor", "Good"]);
    expect(byKey.get("score")).toMatchObject({
      type: "range",
      range: { min: 0, max: 10, step: 1, showValue: true },
      validation: { min: 0, max: 10 },
    });
    expect(byKey.get("mystery")).toMatchObject({ type: "text", label: "Mystery question" });
    expect((byKey.get("mystery")?.extensions?.qualtrics as Record<string, unknown>)?.questionType).toBe("FutureType");

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toContain("qualtrics-flow-preserved");
    expect(codes).toContain("qualtrics-element-preserved");
    expect(codes).toContain("qualtrics-question-type-unmapped");
    // Every source question is represented in the converted form or an explicit warning.
    expect(fields.map((field) => field.key)).toEqual(
      expect.arrayContaining(["fullName", "services", "satisfaction", "score", "mystery"]),
    );
  });

  it("round-trips the converted survey through JSON Forms export/import", () => {
    const converted = convertToForm(QUALTRICS_QSF).form;
    const exported = exportToJsonForms(converted);
    const reimported = convertToForm({ schema: exported.schema, uischema: exported.uischema });
    expect(reimported.sourceFormat).toBe("jsonforms");
    expect(reimported.form.title).toBe("Resident feedback");
    const fields = allFields(reimported.form);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    expect(byKey.get("fullName")).toMatchObject({ label: "Your full name", required: true, type: "text" });
    expect(byKey.get("services")?.options?.map((option) => option.label)).toEqual(["Bins", "Roads", "Other"]);
    expect(byKey.get("score")).toMatchObject({ type: "number", validation: { min: 0, max: 10 } });
  });

  it("accepts a single QSF object and validates malformed input", () => {
    expect(detectFormFormat(QUALTRICS_QSF[0])).toBe("qualtrics");
    const result = convertToForm(QUALTRICS_QSF[0], { format: "qualtrics" });
    expect(result.form.sections).toHaveLength(2);
    expect(() => convertToForm({ SurveyEntry: {} }, { format: "qualtrics" })).toThrow(/QSF export/i);
  });
});

describe("SurveyMonkey details importer", () => {
  it("converts pages and question families, validations and preserved survey metadata", () => {
    expect(detectFormFormat(SURVEYMONKEY_DETAILS)).toBe("surveymonkey");
    const result = convertToForm(SURVEYMONKEY_DETAILS);
    expect(result.sourceFormat).toBe("surveymonkey");
    expect(result.form.id).toBe("sm-survey-42");
    expect(result.form.title).toBe("Service survey");
    expect(result.form.description).toBe("Help us improve local services.");
    expect(result.form.sections.map((section) => section.title)).toEqual(["About you", "Feedback"]);
    expect(result.form.sections[0]?.description).toBe("Optional intro");
    expect(result.form.metadata?.source).toMatchObject({
      vendor: "surveymonkey",
      formId: "sm-survey-42",
      formName: "Service survey",
    });
    expect(result.form.metadata?.extensions?.surveymonkey).toMatchObject({
      surveyId: "sm-survey-42",
      language: "en",
      category: "Local services",
      pageCount: 2,
      questionCount: 16,
      collectors: [{ id: "collector-1", name: "Web link" }],
      customVariables: { source: "web" },
    });

    const fields = allFields(result.form);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    expect(byKey.get("q1")).toMatchObject({
      type: "text",
      label: "Your name",
      hint: "As printed",
      required: true,
    });
    expect(byKey.get("q2")).toMatchObject({ type: "textarea", label: "Comments" });
    expect(byKey.get("q3")).toMatchObject({ type: "radio", label: "Favourite service", required: true });
    expect(byKey.get("q3")?.options?.map((option) => option.value)).toEqual(["a1", "a2"]);
    expect(byKey.get("q4")).toMatchObject({ type: "checkboxes", label: "Services used" });
    expect(byKey.get("q5")).toMatchObject({ type: "matrix", label: "Rate each area" });
    expect(byKey.get("q5")?.matrix?.rows.map((row) => row.label)).toEqual(["Bins", "Roads"]);
    expect(byKey.get("q5")?.matrix?.columns.map((column) => column.label)).toEqual(["Poor", "Good"]);
    expect(byKey.get("q6")).toMatchObject({
      type: "rating",
      rating: { min: 1, max: 5, icon: "star", labels: ["1", "2", "3", "4", "5"] },
    });
    expect(byKey.get("q7")).toMatchObject({ type: "ranking", label: "Priority order" });
    expect(byKey.get("q7")?.options?.map((option) => option.label)).toEqual(["Bins", "Roads"]);
    expect(byKey.get("q8")).toMatchObject({ type: "static", label: "Thanks", hint: "Image intro" });
    expect(byKey.get("q9")).toMatchObject({
      type: "text",
      label: "Future question",
      extensions: { surveymonkey: expect.objectContaining({ family: "future_family" }) },
    });
    expect(byKey.get("q10")).toMatchObject({ type: "email", label: "Contact email" });
    expect(byKey.get("q11")).toMatchObject({
      type: "number",
      label: "Age",
      validation: { min: 18, max: 120 },
    });
    expect(byKey.get("q12")).toMatchObject({ type: "select", label: "District" });
    expect(byKey.get("q13")).toMatchObject({ type: "date", label: "Visit date" });
    expect(byKey.get("q14")).toMatchObject({ type: "radio", label: "Subscribed?" });
    expect(byKey.get("q14")?.options?.map((option) => option.label)).toEqual(["Yes", "No"]);
    expect(byKey.get("q15")).toMatchObject({
      type: "range",
      range: { min: 0, max: 10, step: 1, showValue: true },
    });
    expect(byKey.get("q16")).toMatchObject({ type: "file", label: "Evidence" });

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toContain("surveymonkey-display-logic-preserved");
    expect(codes).toContain("surveymonkey-randomisation-preserved");
    expect(codes).toContain("surveymonkey-presentation-media-preserved");
    expect(codes).toContain("surveymonkey-forced-ranking-preserved");
    expect(codes).toContain("surveymonkey-question-family-unmapped");
    expect(codes).toContain("surveymonkey-collectors-preserved");
  });

  it("accepts API data envelopes and round-trips through JSON Forms", () => {
    expect(detectFormFormat({ data: SURVEYMONKEY_DETAILS })).toBe("surveymonkey");
    const converted = convertToForm({ data: SURVEYMONKEY_DETAILS }).form;
    const exported = exportToJsonForms(converted);
    const reimported = convertToForm({ schema: exported.schema, uischema: exported.uischema });
    expect(reimported.sourceFormat).toBe("jsonforms");
    expect(reimported.form.title).toBe("Service survey");
    const fields = allFields(reimported.form);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    expect(byKey.get("q1")).toMatchObject({ label: "Your name", type: "text", required: true });
    expect(byKey.get("q3")?.options?.map((option) => option.label)).toEqual(["Bins", "Roads"]);
    expect(() => convertToForm({ pages: [] }, { format: "surveymonkey" })).toThrow(/SurveyMonkey imports/i);
  });
});

const FORMBRICKS_SURVEY = {
  id: "fb-survey-1",
  name: "Resident experience",
  title: { default: "Resident experience" },
  description: { default: "<p>Tell us about your experience.</p>" },
  status: "inProgress",
  type: "link",
  languages: ["en", "cy"],
  triggers: [{ event: "code" }],
  segments: [{ id: "seg-1" }],
  targeting: { rules: [] },
  hiddenFields: { source: "web" },
  questions: [
    {
      id: "q-name",
      type: "openText",
      headline: { default: "Your name" },
      subheader: { default: "As printed" },
      required: true,
      inputType: "text",
      charLimit: { min: 2, max: 80 },
      placeholder: { default: "Ada" },
    },
    { id: "q-email", type: "openText", headline: { default: "Email" }, inputType: "email" },
    { id: "q-notes", type: "openText", headline: { default: "Notes" }, longAnswer: true },
    {
      id: "q-choice",
      type: "multipleChoiceSingle",
      headline: { default: "Favourite service" },
      required: true,
      choices: [
        { id: "bins", label: { default: "Bins" } },
        { id: "roads", label: { default: "Roads" } },
      ],
    },
    {
      id: "q-multi",
      type: "multipleChoiceMulti",
      headline: { default: "Services used" },
      allowOther: true,
      logic: [{ id: "logic-1", condition: "skip" }],
      choices: [
        { id: "benefits", label: { default: "Benefits" } },
        { id: "bins", label: { default: "Bins" } },
      ],
    },
    {
      id: "q-rating",
      type: "rating",
      headline: { default: "Satisfaction" },
      range: 5,
      scale: "star",
      lowerLabel: { default: "Poor" },
      upperLabel: { default: "Great" },
    },
    { id: "q-nps", type: "nps", headline: { default: "Recommend us?" }, range: 10 },
    {
      id: "q-cta",
      type: "cta",
      headline: { default: "Thanks" },
      subheader: { default: "Please complete the survey" },
      buttonLabel: "Start",
      buttonUrl: "https://example.gov.uk/start",
    },
    { id: "q-consent", type: "consent", headline: { default: "I agree" }, required: true },
    {
      id: "q-pictures",
      type: "pictureSelection",
      headline: { default: "Pick an image" },
      allowMulti: true,
      choices: [
        { id: "p1", label: { default: "Bin" }, imageUrl: "https://example.gov.uk/bin.png" },
        { id: "p2", label: { default: "Road" }, imageUrl: "https://example.gov.uk/road.png" },
      ],
    },
    {
      id: "q-file",
      type: "fileUpload",
      headline: { default: "Evidence" },
      allowMultiple: true,
      maxFiles: 3,
      maxSize: 10,
    },
    { id: "q-date", type: "date", headline: { default: "Visit date" } },
    {
      id: "q-matrix",
      type: "matrix",
      headline: { default: "Rate services" },
      rows: [{ id: "bins", label: { default: "Bins" } }],
      columns: [
        { id: "good", label: { default: "Good" } },
        { id: "bad", label: { default: "Bad" } },
      ],
    },
    {
      id: "q-rank",
      type: "ranking",
      headline: { default: "Priority" },
      choices: [
        { id: "roads", label: { default: "Roads" } },
        { id: "bins", label: { default: "Bins" } },
      ],
    },
    {
      id: "q-contact",
      type: "contactInfo",
      headline: { default: "Contact details" },
      email: true,
      phone: true,
      company: false,
      firstName: false,
      lastName: false,
    },
    { id: "q-address", type: "address", headline: { default: "Address" } },
    { id: "q-future", type: "slider", headline: { default: "Future widget" } },
  ],
};

describe("Formbricks survey importer", () => {
  it("converts question types, blocks and localisation with preserved warnings", () => {
    expect(detectFormFormat(FORMBRICKS_SURVEY)).toBe("formbricks");
    const result = convertToForm(FORMBRICKS_SURVEY);
    expect(result.sourceFormat).toBe("formbricks");
    expect(result.form.id).toBe("fb-survey-1");
    expect(result.form.title).toBe("Resident experience");
    expect(result.form.description).toBe("Tell us about your experience.");
    expect(result.form.metadata?.source).toMatchObject({
      vendor: "formbricks",
      formId: "fb-survey-1",
      formName: "Resident experience",
    });
    expect(result.form.metadata?.extensions?.formbricks).toMatchObject({
      surveyId: "fb-survey-1",
      status: "inProgress",
      type: "link",
      languages: ["en", "cy"],
      questionCount: 17,
    });
    expect(result.form.metadata?.extensions?.survey).toMatchObject({
      nps: [{ fieldKey: "q_nps", label: "Recommend us?" }],
    });

    const fields = allFields(result.form);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    expect(byKey.get("q_name")).toMatchObject({
      type: "text",
      label: "Your name",
      hint: "As printed",
      placeholder: "Ada",
      required: true,
      validation: { minLength: 2, maxLength: 80 },
    });
    expect(byKey.get("q_email")).toMatchObject({ type: "email", label: "Email" });
    expect(byKey.get("q_notes")).toMatchObject({ type: "textarea", label: "Notes" });
    expect(byKey.get("q_choice")).toMatchObject({ type: "radio", label: "Favourite service", required: true });
    expect(byKey.get("q_choice")?.options?.map((option) => option.value)).toEqual(["bins", "roads"]);
    expect(byKey.get("q_multi")).toMatchObject({ type: "checkboxes", label: "Services used", allowOther: true });
    expect(byKey.get("q_multi")?.options?.map((option) => option.label)).toEqual(["Benefits", "Bins"]);
    expect(byKey.get("q_rating")).toMatchObject({
      type: "rating",
      rating: { min: 1, max: 5, icon: "star", labels: ["Poor", "Great"] },
    });
    expect(byKey.get("q_nps")).toMatchObject({
      type: "range",
      range: { min: 0, max: 10, step: 1, showValue: true },
    });
    expect(byKey.get("q_cta")).toMatchObject({
      type: "static",
      label: "Thanks",
      content: "Please complete the survey",
    });
    expect(byKey.get("q_consent")).toMatchObject({ type: "checkbox", label: "I agree", required: true });
    expect(byKey.get("q_pictures")).toMatchObject({ type: "checkboxes", label: "Pick an image" });
    expect(byKey.get("q_pictures")?.options?.[0]?.fields).toEqual({ imageUrl: "https://example.gov.uk/bin.png" });
    expect(byKey.get("q_file")).toMatchObject({
      type: "file",
      validation: { maxFiles: 3, maxFileSizeMb: 10 },
    });
    expect(byKey.get("q_date")?.type).toBe("date");
    expect(byKey.get("q_matrix")).toMatchObject({
      type: "matrix",
      matrix: {
        rows: [{ label: "Bins", value: "bins" }],
        columns: [
          { label: "Good", value: "good" },
          { label: "Bad", value: "bad" },
        ],
        multiple: false,
      },
    });
    expect(byKey.get("q_rank")).toMatchObject({ type: "ranking", label: "Priority" });
    expect(byKey.get("q_rank")?.options?.map((option) => option.label)).toEqual(["Roads", "Bins"]);
    expect(byKey.get("q_contact")).toMatchObject({ type: "group", label: "Contact details" });
    expect(byKey.get("q_contact")?.children?.map((child) => child.key)).toEqual(["q_contact_email", "q_contact_phone"]);
    expect(byKey.get("q_address")?.type).toBe("address");
    expect(byKey.get("q_future")).toMatchObject({
      type: "text",
      label: "Future widget",
      extensions: { formbricks: expect.objectContaining({ type: "slider" }) },
    });

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toContain("formbricks-logic-preserved");
    expect(codes).toContain("formbricks-nps-mapped");
    expect(codes).toContain("formbricks-cta-button-preserved");
    expect(codes).toContain("formbricks-picture-selection-preserved");
    expect(codes).toContain("formbricks-question-type-unmapped");
    expect(codes).toContain("formbricks-triggers-preserved");
    expect(codes).toContain("formbricks-segments-preserved");
    expect(codes).toContain("formbricks-targeting-preserved");
    expect(codes).toContain("formbricks-multi-language-preserved");
  });

  it("accepts block-based exports, API data envelopes and round-trips through JSON Forms", () => {
    const blocks = {
      id: "fb-blocks",
      name: "Block survey",
      blocks: [
        {
          id: "block-a",
          name: { default: "Block A" },
          elements: [
            { id: "e1", type: "openText", headline: { default: "Block question" }, required: true },
            {
              id: "e2",
              type: "multipleChoiceSingle",
              headline: { default: "Pick one" },
              choices: [{ id: "one", label: { default: "One" } }],
            },
          ],
        },
      ],
    };
    expect(detectFormFormat(blocks)).toBe("formbricks");
    const fromBlocks = convertToForm(blocks);
    expect(fromBlocks.form.sections.map((section) => section.title)).toEqual(["Block A"]);
    expect(allFields(fromBlocks.form).map((field) => field.key)).toEqual(["e1", "e2"]);

    expect(detectFormFormat({ data: FORMBRICKS_SURVEY })).toBe("formbricks");
    const converted = convertToForm({ data: FORMBRICKS_SURVEY }).form;
    const exported = exportToJsonForms(converted);
    const reimported = convertToForm({ schema: exported.schema, uischema: exported.uischema });
    expect(reimported.sourceFormat).toBe("jsonforms");
    expect(reimported.form.title).toBe("Resident experience");
    const fields = allFields(reimported.form);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    expect(byKey.get("q_name")).toMatchObject({ label: "Your name", type: "text", required: true });
    expect(byKey.get("q_choice")?.options?.map((option) => option.label)).toEqual(["Bins", "Roads"]);
    expect(() => convertToForm({ questions: [] }, { format: "formbricks" })).toThrow(/Formbricks imports/i);
  });
});

const LIMESURVEY_LSS = `<?xml version="1.0" encoding="UTF-8"?>
<document>
  <LimeSurveyDocType>Survey</LimeSurveyDocType>
  <DBVersion>402</DBVersion>
  <languages>
    <language>en</language>
    <language>fr</language>
  </languages>
  <surveys>
    <rows>
      <row>
        <sid>123456</sid>
        <active>Y</active>
        <lang>en</lang>
        <template>fruity</template>
        <anonymized>N</anonymized>
      </row>
    </rows>
  </surveys>
  <surveys_languagesettings>
    <rows>
      <row>
        <surveyls_survey_id>123456</surveyls_survey_id>
        <surveyls_language>en</surveyls_language>
        <surveyls_title>LimeSurvey service</surveyls_title>
        <surveyls_description><![CDATA[<p>Tell us about your experience.</p>]]></surveyls_description>
        <surveyls_welcome><![CDATA[<p>Welcome</p>]]></surveyls_welcome>
        <surveyls_endtext><![CDATA[<p>Thank you</p>]]></surveyls_endtext>
      </row>
      <row>
        <surveyls_survey_id>123456</surveyls_survey_id>
        <surveyls_language>fr</surveyls_language>
        <surveyls_title>Service LimeSurvey</surveyls_title>
      </row>
    </rows>
  </surveys_languagesettings>
  <groups>
    <rows>
      <row><gid>1</gid><group_name>About you</group_name><group_order>1</group_order><description><![CDATA[]]></description><language>en</language></row>
      <row><gid>2</gid><group_name>Feedback</group_name><group_order>2</group_order><description><![CDATA[<p>Your views</p>]]></description><language>en</language></row>
    </rows>
  </groups>
  <questions>
    <rows>
      <row><qid>10</qid><parent_qid>0</parent_qid><gid>1</gid><type>S</type><title>Q1</title><question><![CDATA[<p>Your name</p>]]></question><help><![CDATA[As printed]]></help><mandatory>Y</mandatory><question_order>1</question_order><language>en</language><relevance>1</relevance></row>
      <row><qid>10</qid><parent_qid>0</parent_qid><gid>1</gid><type>S</type><title>Q1</title><question><![CDATA[Votre nom]]></question><help><![CDATA[]]></help><mandatory>Y</mandatory><question_order>1</question_order><language>fr</language><relevance>1</relevance></row>
      <row><qid>11</qid><parent_qid>0</parent_qid><gid>1</gid><type>L</type><title>Q2</title><question><![CDATA[Favourite service]]></question><help><![CDATA[]]></help><mandatory>N</mandatory><question_order>2</question_order><language>en</language><relevance>Q1 != ''</relevance></row>
      <row><qid>12</qid><parent_qid>0</parent_qid><gid>2</gid><type>M</type><title>Q3</title><question><![CDATA[Services used]]></question><help><![CDATA[]]></help><mandatory>N</mandatory><question_order>1</question_order><language>en</language><relevance>1</relevance></row>
      <row><qid>13</qid><parent_qid>0</parent_qid><gid>2</gid><type>T</type><title>Q4</title><question><![CDATA[Comments]]></question><help><![CDATA[]]></help><mandatory>N</mandatory><question_order>2</question_order><language>en</language><relevance>Q1 == 'Ada' and !is_empty(Q2)</relevance></row>
      <row><qid>14</qid><parent_qid>0</parent_qid><gid>2</gid><type>F</type><title>Q5</title><question><![CDATA[Rate each area]]></question><help><![CDATA[]]></help><mandatory>N</mandatory><question_order>3</question_order><language>en</language><relevance>1</relevance></row>
      <row><qid>15</qid><parent_qid>0</parent_qid><gid>2</gid><type>Y</type><title>Q6</title><question><![CDATA[Subscribed?]]></question><help><![CDATA[]]></help><mandatory>Y</mandatory><question_order>4</question_order><language>en</language><relevance>1</relevance></row>
      <row><qid>16</qid><parent_qid>0</parent_qid><gid>2</gid><type>O</type><title>Q7</title><question><![CDATA[List with comment]]></question><help><![CDATA[]]></help><mandatory>N</mandatory><question_order>5</question_order><language>en</language><relevance>1</relevance></row>
      <row><qid>17</qid><parent_qid>0</parent_qid><gid>2</gid><type>K</type><title>Q8</title><question><![CDATA[Numbers]]></question><help><![CDATA[]]></help><mandatory>N</mandatory><question_order>6</question_order><language>en</language><relevance>1</relevance></row>
      <row><qid>18</qid><parent_qid>0</parent_qid><gid>2</gid><type>*</type><title>Q9</title><question><![CDATA[Total]]></question><help><![CDATA[]]></help><mandatory>N</mandatory><question_order>7</question_order><language>en</language><relevance>1</relevance></row>
      <row><qid>19</qid><parent_qid>0</parent_qid><gid>2</gid><type>X</type><title>Q10</title><question><![CDATA[<p>Thank you</p>]]></question><help><![CDATA[]]></help><mandatory>N</mandatory><question_order>8</question_order><language>en</language><relevance>1</relevance></row>
      <row><qid>20</qid><parent_qid>0</parent_qid><gid>2</gid><type>|</type><title>Q11</title><question><![CDATA[Upload evidence]]></question><help><![CDATA[]]></help><mandatory>N</mandatory><question_order>9</question_order><language>en</language><relevance>1</relevance></row>
      <row><qid>21</qid><parent_qid>0</parent_qid><gid>2</gid><type>:</type><title>Q12</title><question><![CDATA[Sign here]]></question><help><![CDATA[]]></help><mandatory>N</mandatory><question_order>10</question_order><language>en</language><relevance>1</relevance></row>
      <row><qid>22</qid><parent_qid>0</parent_qid><gid>2</gid><type>Z</type><title>Q13</title><question><![CDATA[Future type]]></question><help><![CDATA[]]></help><mandatory>N</mandatory><question_order>11</question_order><language>en</language><relevance>1</relevance></row>
      <row><qid>23</qid><parent_qid>0</parent_qid><gid>2</gid><type>N</type><title>Q14</title><question><![CDATA[Unknown logic]]></question><help><![CDATA[]]></help><mandatory>N</mandatory><question_order>12</question_order><language>en</language><relevance>((Q1 == 'Yes' or Q99 == 'X'))</relevance></row>
    </rows>
  </questions>
  <answers>
    <rows>
      <row><qid>11</qid><code><![CDATA[A1]]></code><answer><![CDATA[Bins]]></answer><sortorder>1</sortorder><language>en</language><scale_id>0</scale_id></row>
      <row><qid>11</qid><code><![CDATA[A2]]></code><answer><![CDATA[Roads]]></answer><sortorder>2</sortorder><language>en</language><scale_id>0</scale_id></row>
      <row><qid>12</qid><code><![CDATA[A1]]></code><answer><![CDATA[Bins]]></answer><sortorder>1</sortorder><language>en</language><scale_id>0</scale_id><assessment_value>2</assessment_value></row>
      <row><qid>12</qid><code><![CDATA[A2]]></code><answer><![CDATA[Benefits]]></answer><sortorder>2</sortorder><language>en</language><scale_id>0</scale_id></row>
      <row><qid>14</qid><code><![CDATA[A1]]></code><answer><![CDATA[Poor]]></answer><sortorder>1</sortorder><language>en</language><scale_id>0</scale_id></row>
      <row><qid>14</qid><code><![CDATA[A2]]></code><answer><![CDATA[Good]]></answer><sortorder>2</sortorder><language>en</language><scale_id>0</scale_id></row>
      <row><qid>16</qid><code><![CDATA[A1]]></code><answer><![CDATA[Option A]]></answer><sortorder>1</sortorder><language>en</language><scale_id>0</scale_id></row>
    </rows>
  </answers>
  <subquestions>
    <rows>
      <row><qid>141</qid><parent_qid>14</parent_qid><title>SQ001</title><question><![CDATA[Bins]]></question><question_order>1</question_order><language>en</language></row>
      <row><qid>142</qid><parent_qid>14</parent_qid><title>SQ002</title><question><![CDATA[Roads]]></question><question_order>2</question_order><language>en</language></row>
      <row><qid>171</qid><parent_qid>17</parent_qid><title>SQ001</title><question><![CDATA[First]]></question><question_order>1</question_order><language>en</language></row>
      <row><qid>172</qid><parent_qid>17</parent_qid><title>SQ002</title><question><![CDATA[Second]]></question><question_order>2</question_order><language>en</language></row>
    </rows>
  </subquestions>
  <question_attributes>
    <rows>
      <row><qid>14</qid><attribute>array_filter</attribute><value>1</value><language>en</language></row>
      <row><qid>11</qid><attribute>display_columns</attribute><value>2</value><language>en</language></row>
    </rows>
  </question_attributes>
  <conditions>
    <rows>
      <row><cid>1</cid><qid>15</qid><cqid>11</cqid><cfieldname>123456X11X11</cfieldname><method>==</method><value>A1</value></row>
    </rows>
  </conditions>
  <assessments>
    <rows>
      <row><id>1</id><sid>123456</sid><scope>G</scope><gid>1</gid><name>Score</name><minimum>0</minimum><maximum>10</maximum><active>1</active></row>
    </rows>
  </assessments>
  <quota>
    <rows>
      <row><id>1</id><sid>123456</sid><name>Quota one</name><qlimit>10</qlimit><active>1</active></row>
    </rows>
  </quota>
</document>`;

describe("LimeSurvey .lss importer", () => {
  it("converts groups, question types, answers, subquestions, relevance and conditions with preserved warnings", () => {
    expect(detectFormFormat(LIMESURVEY_LSS)).toBe("limesurvey");
    const result = convertToForm(LIMESURVEY_LSS);
    expect(result.sourceFormat).toBe("limesurvey");
    expect(result.form.id).toBe("123456");
    expect(result.form.title).toBe("LimeSurvey service");
    expect(result.form.description).toBe("Tell us about your experience.");
    expect(result.form.sections.map((section) => section.title)).toEqual(["About you", "Feedback"]);
    expect(result.form.sections[1]?.description).toBe("Your views");
    expect(result.form.metadata?.source).toMatchObject({
      vendor: "limesurvey",
      formId: "123456",
      formName: "LimeSurvey service",
    });
    expect(result.form.metadata?.extensions?.limesurvey).toMatchObject({
      sid: "123456",
      language: "en",
      languages: ["en", "fr"],
      template: "fruity",
      welcome: "Welcome",
      endText: "Thank you",
      questionCount: 14,
      groupCount: 2,
    });

    const fields = allFields(result.form);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    expect(byKey.get("Q1")).toMatchObject({
      type: "text",
      label: "Your name",
      hint: "As printed",
      required: true,
    });
    expect(byKey.get("Q2")).toMatchObject({ type: "radio", label: "Favourite service", visibleWhen: "Q1 != ''" });
    expect(byKey.get("Q2")?.options).toEqual([
      { label: "Bins", value: "A1" },
      { label: "Roads", value: "A2" },
    ]);
    expect(byKey.get("Q3")).toMatchObject({ type: "checkboxes", label: "Services used", multiple: true });
    expect(byKey.get("Q3")?.options?.[0]?.fields).toEqual({ assessmentValue: 2 });
    expect(byKey.get("Q4")).toMatchObject({
      type: "textarea",
      label: "Comments",
      visibleWhen: "Q1 == 'Ada' and notEmpty(Q2)",
    });
    expect(byKey.get("Q5")).toMatchObject({ type: "matrix", label: "Rate each area" });
    expect(byKey.get("Q5")?.matrix?.rows.map((row) => row.label)).toEqual(["Bins", "Roads"]);
    expect(byKey.get("Q5")?.matrix?.columns.map((column) => column.label)).toEqual(["Poor", "Good"]);
    expect(byKey.get("Q5")?.extensions?.limesurvey).toMatchObject({
      attributes: { array_filter: "1" },
      type: "F",
    });
    expect(byKey.get("Q6")).toMatchObject({
      type: "radio",
      label: "Subscribed?",
      required: true,
      visibleWhen: "Q2 == 'A1'",
    });
    expect(byKey.get("Q6")?.options?.map((option) => option.label)).toEqual(["Yes", "No"]);
    expect(byKey.get("Q6")?.extensions?.limesurvey).toMatchObject({
      conditions: [expect.objectContaining({ cqid: "11", method: "==", value: "A1" })],
    });
    expect(byKey.get("Q7")).toMatchObject({ type: "radio", label: "List with comment" });
    expect(byKey.get("Q8")).toMatchObject({ type: "group", label: "Numbers" });
    expect(byKey.get("Q8")?.children?.map((child) => [child.key, child.type, child.label])).toEqual([
      ["Q8_SQ001", "number", "First"],
      ["Q8_SQ002", "number", "Second"],
    ]);
    expect(byKey.get("Q9")).toMatchObject({ type: "calculated", label: "Total" });
    expect(byKey.get("Q10")).toMatchObject({ type: "static", label: "Thank you", content: "Thank you" });
    expect(byKey.get("Q11")?.type).toBe("file");
    expect(byKey.get("Q12")?.type).toBe("signature");
    expect(byKey.get("Q13")).toMatchObject({
      type: "text",
      label: "Future type",
      extensions: { limesurvey: expect.objectContaining({ type: "Z" }) },
    });
    expect(byKey.get("Q14")).toMatchObject({ type: "number", label: "Unknown logic" });
    expect(byKey.get("Q14")?.visibleWhen).toBeUndefined();
    expect((byKey.get("Q14")?.extensions?.limesurvey as Record<string, unknown>)?.raw).toMatchObject({
      relevance: "((Q1 == 'Yes' or Q99 == 'X'))",
    });

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toContain("limesurvey-multi-language-preserved");
    expect(codes).toContain("limesurvey-texts-preserved");
    expect(codes).toContain("limesurvey-question-attributes-preserved");
    expect(codes).toContain("limesurvey-comment-preserved");
    expect(codes).toContain("limesurvey-equation-preserved");
    expect(codes).toContain("limesurvey-conditions-mapped");
    expect(codes).toContain("limesurvey-relevance-preserved");
    expect(codes).toContain("limesurvey-question-type-unmapped");
    expect(codes).toContain("limesurvey-assessments-preserved");
    expect(codes).toContain("limesurvey-quotas-preserved");
  });

  it("round-trips through JSON Forms and validates malformed LimeSurvey documents", () => {
    const converted = convertToForm(LIMESURVEY_LSS).form;
    const exported = exportToJsonForms(converted);
    const reimported = convertToForm({ schema: exported.schema, uischema: exported.uischema });
    expect(reimported.sourceFormat).toBe("jsonforms");
    expect(reimported.form.title).toBe("LimeSurvey service");
    const fields = allFields(reimported.form);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    expect(byKey.get("Q1")).toMatchObject({ label: "Your name", type: "text", required: true });
    expect(byKey.get("Q2")?.options?.map((option) => option.label)).toEqual(["Bins", "Roads"]);

    expect(() => convertToForm({ LimeSurveyDocType: "Survey" }, { format: "limesurvey" })).toThrow(/LimeSurvey imports/i);
    expect(() => convertToForm("<document><LimeSurveyDocType>Survey</LimeSurveyDocType></document>", { format: "limesurvey" })).toThrow(
      /surveys and questions/i,
    );
  });
});
