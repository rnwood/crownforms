import { describe, expect, it } from "vitest";
import {
  convertToForm,
  detectFormFormat,
  exportToJsonForms,
  type FormField,
  type FormSection,
} from "../src";

function allFields(form: ReturnType<typeof convertToForm>["form"]): FormField[] {
  const fields: FormField[] = [];
  const visit = (list: FormField[]): void => {
    for (const field of list) {
      fields.push(field);
      if (field.children) visit(field.children);
    }
  };
  for (const section of form.sections) visit(section.fields);
  return fields;
}

describe("SurveyJS importer", () => {
  it("converts pages, questions, choices, conditions, panels and matrices", () => {
    const source = {
      title: "Resident feedback",
      description: "Tell us about your experience",
      pages: [
        {
          name: "page1",
          title: "About you",
          elements: [
            { type: "text", name: "fullName", title: "Full name", isRequired: true },
            { type: "text", name: "contact", title: "Email", inputType: "email", visibleIf: "{age} >= 18" },
            { type: "radiogroup", name: "age", title: "Age band", choices: ["Under 18", "18 or over"], showOtherItem: true },
          ],
        },
        {
          name: "page2",
          title: "Feedback",
          elements: [
            { type: "rating", name: "satisfaction", title: "Satisfaction", rateMin: 1, rateMax: 5 },
            { type: "matrix", name: "service", title: "Service quality", rows: ["Bins", "Recycling"], columns: ["Poor", "Good"] },
            {
              type: "paneldynamic",
              name: "visits",
              title: "Visits",
              minPanelCount: 1,
              maxPanelCount: 3,
              templateElements: [
                { type: "text", name: "date", title: "Visit date" },
                { type: "checkbox", name: "issues", title: "Issues", choices: ["Missed", "Damaged"] },
              ],
            },
            { type: "signaturepad", name: "signature", title: "Declaration" },
          ],
        },
      ],
    };
    expect(detectFormFormat(source)).toBe("surveyjs");
    const result = convertToForm(source);
    expect(result.sourceFormat).toBe("surveyjs");
    expect(result.form.title).toBe("Resident feedback");
    expect(result.form.sections.map((section) => section.title)).toEqual(["About you", "Feedback"]);
    const fields = allFields(result.form);
    expect(fields.find((field) => field.key === "fullName")?.required).toBe(true);
    expect(fields.find((field) => field.key === "contact")?.type).toBe("email");
    expect(fields.find((field) => field.key === "contact")?.visibleWhen).toBe("age >= 18");
    expect(fields.find((field) => field.key === "age")?.allowOther).toBe(true);
    expect(fields.find((field) => field.key === "age")?.options?.map((option) => option.label)).toEqual(["Under 18", "18 or over"]);
    expect(fields.find((field) => field.key === "satisfaction")?.rating).toMatchObject({ min: 1, max: 5 });
    expect(fields.find((field) => field.key === "service")?.matrix?.rows.map((row) => row.label)).toEqual(["Bins", "Recycling"]);
    const visits = fields.find((field) => field.key === "visits")!;
    expect(visits.type).toBe("repeater");
    expect(visits.minItems).toBe(1);
    expect(visits.maxItems).toBe(3);
    expect(visits.children?.map((child) => child.key)).toEqual(["date", "issues"]);
    expect(fields.find((field) => field.key === "signature")?.type).toBe("signature");
    expect(result.issues.some((issue) => issue.code === "surveyjs-question-unsupported")).toBe(false);
  });

  it("preserves unsupported question types and calculated values with warnings", () => {
    const source = {
      title: "Advanced",
      elements: [
        { type: "futureWidget", name: "future", title: "Future" },
        { type: "expression", name: "total", title: "Total", expression: "{a} + {b}" },
      ],
      calculatedValues: [{ name: "score", expression: "{a} * 2" }],
      triggers: [{ type: "complete", expression: "{a} > 2" }],
    };
    expect(detectFormFormat(source)).toBe("surveyjs");
    const result = convertToForm(source);
    const fields = allFields(result.form);
    expect(fields.find((field) => field.key === "future")?.type).toBe("unknown");
    expect(fields.find((field) => field.key === "total")?.formula).toBe("a + b");
    expect(result.issues.some((issue) => issue.code === "surveyjs-question-unsupported")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "surveyjs-calculated-values")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "surveyjs-triggers")).toBe(true);
    expect(result.form.metadata?.source?.vendor).toBe("surveyjs");
    expect(result.form.metadata?.conversion).toEqual(result.issues);
  });
});

describe("Form.io importer", () => {
  it("converts components, nested panels, data grids, survey matrices and conditions", () => {
    const source = {
      title: "Report an issue",
      name: "reportIssue",
      display: "form",
      components: [
        { type: "textfield", key: "fullName", label: "Full name", validate: { required: true, minLength: 2 } },
        { type: "email", key: "email", label: "Email" },
        {
          type: "radio",
          key: "category",
          label: "Category",
          values: [
            { label: "Roads", value: "roads" },
            { label: "Bins", value: "bins" },
          ],
          validate: { required: true },
        },
        {
          type: "panel",
          key: "extra",
          title: "Extra details",
          components: [
            { type: "textarea", key: "details", label: "Details", conditional: { show: true, when: "category", eq: "bins" } },
            { type: "signature", key: "signedBy", label: "Signature" },
          ],
        },
        {
          type: "datagrid",
          key: "items",
          label: "Items",
          validateRow: { min: 1, max: 3 },
          components: [{ type: "textfield", key: "itemName", label: "Item name" }],
        },
        {
          type: "survey",
          key: "quality",
          label: "Quality",
          questions: [{ label: "Speed", value: "speed" }],
          values: [{ label: "Good", value: "good" }, { label: "Poor", value: "poor" }],
        },
      ],
    };
    expect(detectFormFormat(source)).toBe("formio");
    const result = convertToForm(source);
    expect(result.form.title).toBe("Report an issue");
    const fields = allFields(result.form);
    expect(fields.find((field) => field.key === "fullName")?.required).toBe(true);
    expect(fields.find((field) => field.key === "email")?.type).toBe("email");
    expect(fields.find((field) => field.key === "category")?.options?.map((option) => option.value)).toEqual(["roads", "bins"]);
    const details = fields.find((field) => field.key === "details")!;
    expect(details.visibleWhen).toBe("category == 'bins'");
    const panel = fields.find((field) => field.key === "extra")!;
    expect(panel.type).toBe("group");
    expect(panel.children?.map((child) => child.key)).toEqual(["details", "signedBy"]);
    const grid = fields.find((field) => field.key === "items")!;
    expect(grid.type).toBe("repeater");
    expect(grid.minItems).toBe(1);
    expect(grid.maxItems).toBe(3);
    expect(grid.children?.[0]?.label).toBe("Item name");
    const quality = fields.find((field) => field.key === "quality")!;
    expect(quality.type).toBe("matrix");
    expect(quality.matrix?.rows).toHaveLength(1);
    expect(quality.matrix?.columns.map((column) => column.label)).toEqual(["Good", "Poor"]);
  });
});

describe("mainstream builder importers", () => {
  it("converts Typeform fields, choices, ratings, payment and preserves logic", () => {
    const source = {
      id: "tf-1",
      title: "Customer survey",
      fields: [
        { id: "f1", ref: "name", title: "Your name", type: "short_text", validations: { required: true } },
        { id: "f2", ref: "email", title: "Email", type: "email" },
        { id: "f3", ref: "rating", title: "Rating", type: "rating", properties: { steps: 5 } },
        {
          id: "f4",
          ref: "choices",
          title: "Favourite service",
          type: "multiple_choice",
          properties: { choices: [{ id: "a", ref: "a", label: "Bins" }, { id: "b", ref: "b", label: "Planning" }], allow_other_choice: true },
          validations: { required: true },
        },
        { id: "f5", ref: "pay", title: "Fee", type: "payment", properties: { amount: 12.5, currency: "gbp" } },
      ],
      logic: [{ type: "field", ref: "choices", actions: [{ action: "jump", details: { to: { value: "end" } } }] }],
      thankyou_screens: [{ title: "Thanks for completing the survey" }],
    };
    expect(detectFormFormat(source)).toBe("typeform");
    const result = convertToForm(source);
    const fields = allFields(result.form);
    expect(fields.find((field) => field.key === "name")?.required).toBe(true);
    expect(fields.find((field) => field.key === "email")?.type).toBe("email");
    expect(fields.find((field) => field.key === "rating")?.rating).toMatchObject({ min: 1, max: 5 });
    const choices = fields.find((field) => field.key === "choices")!;
    expect(choices.type).toBe("radio");
    expect(choices.allowOther).toBe(true);
    expect(choices.options?.map((option) => option.label)).toEqual(["Bins", "Planning"]);
    expect(fields.find((field) => field.key === "pay")?.payment).toMatchObject({ amount: 12.5, currency: "GBP" });
    expect(result.form.submission?.message).toBe("Thanks for completing the survey");
    expect(result.issues.some((issue) => issue.code === "typeform-logic-preserved")).toBe(true);
    expect(result.form.metadata?.extensions?.typeform).toBeTruthy();
  });

  it("converts Jotform question maps and conditional logic metadata", () => {
    const source = {
      id: "jot-1",
      title: "Jotform application",
      properties: { thanktext: "Thank you for applying" },
      questions: {
        "1": { qid: "1", name: "fullname", text: "Your name", type: "control_textbox", order: "1", required: "Yes" },
        "2": { qid: "2", name: "service", text: "Service", type: "control_radio", order: "2", options: "Bins|Planning", required: "No" },
        "3": { qid: "3", name: "docs", text: "Documents", type: "control_fileupload", order: "3" },
        "4": { qid: "4", name: "sign", text: "Signature", type: "control_signature", order: "4" },
        "5": { qid: "5", name: "future", text: "Future", type: "control_future", order: "5", conditionalLogic: { fields: [] } },
      },
    };
    expect(detectFormFormat(source)).toBe("jotform");
    const result = convertToForm(source);
    const fields = allFields(result.form);
    expect(fields.map((field) => field.key)).toEqual(["fullname", "service", "docs", "sign", "future"]);
    expect(fields[0]?.required).toBe(true);
    expect(fields[1]?.options?.map((option) => option.label)).toEqual(["Bins", "Planning"]);
    expect(fields[2]?.type).toBe("file");
    expect(fields[3]?.type).toBe("signature");
    expect(fields[4]?.type).toBe("unknown");
    expect(result.issues.some((issue) => issue.code === "jotform-conditions-preserved")).toBe(true);
    expect(result.form.submission?.message).toBe("Thank you for applying");
  });

  it("converts WPForms and Gravity Forms exports including conditional logic and confirmations", () => {
    const wpforms = {
      id: 42,
      fields: [
        { id: 1, type: "text", label: "Full name", required: 1 },
        { id: 2, type: "radio", label: "Choice", choices: [{ label: "One", value: "one" }, { label: "Two", value: "two" }], required: 1 },
        {
          id: 3,
          type: "textarea",
          label: "Explain",
          conditional_logic: { status: "enable", logic: [[{ field_id: "2", operator: "is", value: "two" }]] },
        },
        { id: 4, type: "name", label: "Contact name", format: "first-last" },
        { id: 5, type: "address", label: "Address" },
        { id: 6, type: "file-upload", label: "Upload", extensions: "jpg,jpeg,gif,png,pdf" },
        { id: 7, type: "payment-single", label: "Fee", payment_amount: "15.00", currency: "GBP" },
      ],
      settings: { form_title: "WPForm service", form_desc: "Tell us more", confirmation_message: "<p>Received - thanks</p>" },
    };
    expect(detectFormFormat(wpforms)).toBe("wpforms");
    const wpResult = convertToForm(wpforms);
    expect(wpResult.form.title).toBe("WPForm service");
    expect(wpResult.form.description).toBe("Tell us more");
    expect(wpResult.form.submission?.message).toBe("Received - thanks");
    const wpFields = allFields(wpResult.form);
    expect(wpFields.find((field) => field.key === "Explain")?.visibleWhen).toBe("Choice == 'two'");
    expect(wpFields.find((field) => field.key === "Contact_name")?.type).toBe("group");
    expect(wpFields.find((field) => field.key === "Address")?.type).toBe("address");
    expect(wpFields.find((field) => field.key === "Upload")?.validation?.accept).toEqual(["jpg", "jpeg", "gif", "png", "pdf"]);
    expect(wpFields.find((field) => field.key === "Fee")?.payment).toMatchObject({ amount: "15.00", currency: "GBP" });

    const gravity = [
      {
        id: 7,
        title: "Gravity service",
        fields: [
          { id: 1, type: "text", label: "Reference", isRequired: true },
          { id: 2, type: "select", label: "Type", choices: [{ text: "A", value: "a" }, { text: "B", value: "b" }] },
          {
            id: 3,
            type: "textarea",
            label: "Extra",
            conditionalLogic: { actionType: "show", logicType: "all", enabled: true, rules: [{ fieldId: 2, operator: "is", value: "b" }] },
          },
          { id: 4, type: "name", label: "Applicant", inputs: [{ id: "4.3", label: "First" }, { id: "4.6", label: "Last" }] },
          { id: 5, type: "list", label: "Items", choices: [{ text: "Name" }, { text: "Quantity" }], maxRows: 4 },
        ],
        confirmations: [{ id: "1", isDefault: true, message: "All done" }],
        notifications: [{ id: "n1" }],
      },
    ];
    expect(detectFormFormat(gravity)).toBe("gravityforms");
    const gResult = convertToForm(gravity);
    expect(gResult.sourceFormat).toBe("gravityforms");
    const gFields = allFields(gResult.form);
    expect(gFields.find((field) => field.key === "Reference")?.required).toBe(true);
    expect(gFields.find((field) => field.key === "Extra")?.visibleWhen).toBe("Type == 'b'");
    expect(gFields.find((field) => field.key === "Applicant")?.children?.map((child) => child.label)).toEqual(["First", "Last"]);
    expect(gFields.find((field) => field.key === "Items")?.type).toBe("repeater");
    expect(gFields.find((field) => field.key === "Items")?.maxItems).toBe(4);
    expect(gResult.form.submission?.message).toBe("All done");
    expect(gResult.issues.some((issue) => issue.code === "gravityforms-notifications-preserved")).toBe(true);
  });

  it("converts Google Forms items, grids, scale and page breaks", () => {
    const source = {
      formId: "gf-1",
      info: { title: "Google survey", description: "Feedback" },
      items: [
        {
          itemId: "i1",
          title: "Name",
          questionItem: { question: { questionId: "q1", required: true, textQuestion: {} } },
        },
        {
          itemId: "i2",
          title: "Colour",
          questionItem: {
            question: {
              questionId: "q2",
              required: false,
              choiceQuestion: { type: "CHECKBOX", options: [{ value: "Red" }, { value: "Blue" }, { value: "Other", isOther: true }] },
            },
          },
        },
        { itemId: "p1", pageBreakItem: {} },
        {
          itemId: "i3",
          title: "Satisfaction",
          questionItem: { question: { questionId: "q3", scaleQuestion: { low: 1, high: 5, lowLabel: "Low", highLabel: "High" } } },
        },
        {
          itemId: "i4",
          title: "Rate these",
          questionGroupItem: {
            grid: { columns: { type: "RADIO", options: [{ value: "Good" }, { value: "Bad" }] } },
            questions: [{ rowQuestion: { title: "Service" } }, { rowQuestion: { title: "Speed" } }],
          },
        },
        {
          itemId: "i5",
          title: "Upload",
          questionItem: { question: { questionId: "q5", fileUploadQuestion: { folderId: "folder" } } },
        },
        { itemId: "i6", title: "Info", textItem: {} },
      ],
    };
    expect(detectFormFormat(source)).toBe("googleforms");
    const result = convertToForm(source);
    expect(result.form.title).toBe("Google survey");
    expect(result.form.sections.length).toBe(2);
    const fields = allFields(result.form);
    expect(fields.find((field) => field.key === "Name")?.required).toBe(true);
    const colour = fields.find((field) => field.key === "Colour")!;
    expect(colour.type).toBe("checkboxes");
    expect(colour.allowOther).toBe(true);
    expect(colour.options?.map((option) => option.value)).toEqual(["Red", "Blue"]);
    expect(fields.find((field) => field.key === "Satisfaction")?.rating).toMatchObject({ min: 1, max: 5 });
    const grid = fields.find((field) => field.key === "Rate_these")!;
    expect(grid.type).toBe("matrix");
    expect(grid.matrix?.rows.map((row) => row.label)).toEqual(["Service", "Speed"]);
    expect(fields.find((field) => field.key === "Upload")?.type).toBe("file");
    expect(result.issues.some((issue) => issue.code === "googleforms-media-preserved")).toBe(true);
  });

  it("imports and exports JSON Schema / JSON Forms", () => {
    const schema = {
      schema: {
        type: "object",
        title: "JSON Schema form",
        description: "Schema driven",
        required: ["name", "age"],
        properties: {
          name: { type: "string", title: "Your name", minLength: 2 },
          age: { type: "integer", title: "Age", minimum: 18, maximum: 120 },
          email: { type: "string", format: "email", title: "Email" },
          colour: { type: "string", title: "Colour", enum: ["red", "blue"] },
          newsletter: { type: "boolean", title: "Newsletter" },
          tags: { type: "array", title: "Tags", items: { type: "string", enum: ["a", "b"] } },
          address: {
            type: "object",
            title: "Address",
            properties: { line1: { type: "string", title: "Line 1", minLength: 3 }, postcode: { type: "string", title: "Postcode" } },
          },
        },
      },
      uischema: {
        type: "VerticalLayout",
        elements: [{ type: "Control", scope: "#/properties/name", label: "Full name" }],
      },
    };
    expect(detectFormFormat(schema)).toBe("jsonforms");
    const result = convertToForm(schema);
    const fields = allFields(result.form);
    expect(fields.find((field) => field.key === "name")).toMatchObject({ label: "Full name", required: true, type: "text" });
    expect(fields.find((field) => field.key === "age")?.validation).toMatchObject({ min: 18, max: 120 });
    expect(fields.find((field) => field.key === "email")?.type).toBe("email");
    expect(fields.find((field) => field.key === "colour")?.options?.map((option) => option.value)).toEqual(["red", "blue"]);
    expect(fields.find((field) => field.key === "newsletter")?.type).toBe("checkbox");
    expect(fields.find((field) => field.key === "tags")?.type).toBe("checkboxes");
    expect(fields.find((field) => field.key === "address")?.type).toBe("group");

    const exported = exportToJsonForms(result.form);
    expect(exported.schema.type).toBe("object");
    expect((exported.schema.properties as Record<string, unknown>).email).toMatchObject({ type: "string", format: "email" });
    const roundTrip = convertToForm({ schema: exported.schema, uischema: exported.uischema });
    expect(allFields(roundTrip.form).find((field) => field.key === "email")?.type).toBe("email");
  });

  it("supports a generic Action-style form field matrix in fixtures", () => {
    // Ensure sections are structurally valid across importers.
    const result = convertToForm({
      title: "Contacts",
      elements: [{ type: "text", name: "name", title: "Name" }],
    });
    const section: FormSection = result.form.sections[0]!;
    expect(section.fields).toHaveLength(1);
    expect(section.fields[0]?.key).toBe("name");
  });
});
