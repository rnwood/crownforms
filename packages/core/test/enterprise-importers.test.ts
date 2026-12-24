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

const SERVICENOW_CATALOG = {
  sys_id: "sn-cat-1",
  title: "Laptop request",
  short_description: "Request a standard laptop",
  description: "Complete the form to request a laptop.",
  table: "sc_cat_item",
  category: "Hardware",
  variables: [
    {
      sys_id: "v1",
      name: "requested_for",
      label: "Requested for",
      type: "reference",
      mandatory: true,
      order: 100,
      help_text: "Who needs it?",
      reference_table: "sys_user",
    },
    {
      sys_id: "v2",
      name: "laptop_model",
      label: "Laptop model",
      type: "select_box",
      mandatory: true,
      order: 200,
      choices: [
        { label: "Standard", value: "standard" },
        { label: "Developer", value: "dev" },
      ],
    },
    { sys_id: "v3", name: "justification", label: "Justification", type: "multi_line_text", order: 300, max_length: 500 },
    { sys_id: "v4", name: "delivery_date", label: "Delivery date", type: "date", order: 400 },
    { sys_id: "v5", name: "accessories", label: "Accessories", type: "multi_select", order: 500, choices: ["Dock", "Mouse", "Headset"] },
    { sys_id: "v6", name: "urgent", label: "Urgent?", type: "checkbox", order: 600 },
    { sys_id: "v7", name: "budget", label: "Budget", type: "numeric_scale", order: 700, scale_min: 0, scale_max: 10 },
    {
      sys_id: "v8",
      name: "cost_centre",
      label: "Cost centre",
      type: "single_line_text",
      order: 800,
      default_value: "CC-100",
      required: true,
      min_length: 2,
      max_length: 20,
    },
    { sys_id: "v9", name: "manager_email", label: "Manager email", type: "email", order: 900 },
    { sys_id: "v10", name: "equipment_photo", label: "Photo", type: "attachment", order: 1000, max_files: 2, max_size: 5 },
    { sys_id: "v11", name: "notes_info", label: "<p>We will contact your manager.</p>", type: "label", order: 1100 },
    { sys_id: "v12", name: "group_start", label: "Delivery details", type: "container_start", order: 1200 },
    { sys_id: "v13", name: "building", label: "Building", type: "single_line_text", order: 1300 },
    { sys_id: "v14", name: "floor", label: "Floor", type: "integer", order: 1400 },
    { sys_id: "v15", name: "group_end", type: "container_end", order: 1500 },
    { sys_id: "v16", name: "signature", label: "Signature", type: "signature", order: 1600 },
    { sys_id: "v17", name: "future", label: "Future variable", type: "future_type", order: 1700 },
    { sys_id: "v18", name: "ip", label: "IP address", type: "ip_address", order: 1800 },
  ],
  client_scripts: [{ name: "onLoad", script: "alert(1)" }],
  ui_policies: [{ short_description: "Require justification for dev laptops" }],
  approvals: [{ name: "Manager approval" }],
  workflow: { name: "Laptop workflow" },
};

const SERVICENOW_FLOW = {
  sys_id: "sn-flow-1",
  name: "Laptop approval flow",
  description: "Flow used to approve laptop requests.",
  trigger: { type: "service_catalog", table: "sc_req_item" },
  stages: [{ name: "Approval" }],
  actions: [
    { name: "Ask for approval", type: "approval" },
    { name: "Send email", type: "email" },
    { name: "Run script", type: "script" },
  ],
};

const SALESFORCE_FLOW = {
  id: "sf-case-intake",
  label: "Case intake flow",
  description: "Intake for resident cases.",
  apiVersion: 60,
  processType: "Flow",
  status: "Active",
  start: { triggerType: "RecordAfterSave", object: "Case", conditions: [{ field: "Status", operator: "Equals", value: "New" }] },
  screens: [
    {
      name: "Screen_About",
      label: "About you",
      description: "Your details",
      fields: [
        {
          name: "Full_Name",
          fieldText: "Full name",
          fieldType: "InputField",
          dataType: "String",
          isRequired: true,
          helpText: "As printed",
          placeholder: "Ada",
          minLength: 2,
          maxLength: 80,
        },
        { name: "Email", fieldText: "Email", fieldType: "InputField", dataType: "Email", isRequired: true },
        { name: "Phone", fieldText: "Phone", fieldType: "InputField", dataType: "Phone" },
        { name: "Notes", fieldText: "Notes", fieldType: "LargeTextArea", dataType: "String" },
        { name: "Age", fieldText: "Age", fieldType: "InputField", dataType: "Number", min: 18, max: 120 },
        { name: "VisitDate", fieldText: "Visit date", fieldType: "InputField", dataType: "Date" },
        { name: "Consent", fieldText: "I consent", fieldType: "Checkbox", dataType: "Boolean", isRequired: true },
      ],
    },
    {
      name: "Screen_Feedback",
      label: "Feedback",
      fields: [
        {
          name: "Service",
          fieldText: "Favourite service",
          fieldType: "Dropdown",
          dataType: "String",
          isRequired: true,
          options: [
            { label: "Bins", value: "bins" },
            { label: "Roads", value: "roads" },
          ],
          isMultiSelect: false,
        },
        {
          name: "Services",
          fieldText: "Services used",
          fieldType: "MultiSelectCheckboxes",
          dataType: "String",
          options: [
            { label: "Bins", value: "bins" },
            { label: "Benefits", value: "benefits" },
          ],
        },
        { name: "Rating", fieldText: "Satisfaction", fieldType: "Rating", dataType: "Number", max: 5 },
        { name: "Skill", fieldText: "Rate service", fieldType: "Slider", dataType: "Number", min: 0, max: 10 },
        {
          name: "Evidence",
          fieldText: "Evidence",
          fieldType: "FileUpload",
          dataType: "String",
          maxFiles: 3,
          maxFileSize: 5,
          accept: [".pdf"],
        },
        { name: "Signature", fieldText: "Signature", fieldType: "Signature", dataType: "String" },
        {
          name: "Lookup",
          fieldText: "Account",
          fieldType: "Lookup",
          dataType: "String",
          visibilityRule: { formula: "true" },
        },
        { name: "NPS", fieldText: "How likely to recommend?", fieldType: "NPS", dataType: "Number" },
        { name: "Heading", fieldText: "Intro", fieldType: "DisplayText", dataType: "String" },
        { name: "Future", fieldText: "Future field", fieldType: "FutureWidget", dataType: "String" },
      ],
    },
  ],
  variables: [{ name: "varRecordId", dataType: "String", isInput: true }],
  formulas: [{ name: "Formula_1", expression: "NOW()" }],
  decisions: [{ name: "Decision_1", label: "Is eligible?" }],
  assignments: [{ name: "Assign_1" }],
  loops: [],
  actionCalls: [{ name: "Send_Email", actionName: "SendEmail" }],
  recordUpdates: [{ name: "Update_Case" }],
  scripts: [{ name: "Custom JS", script: "console.log('x')" }],
};

const SALESFORCE_OMNI = {
  OmniProcessType: "OmniScript",
  name: "ServiceOmniScript",
  omniProcessId: "omni-1",
  label: "Apply for a service",
  description: "OmniScript intake",
  elements: [
    {
      type: "Step",
      name: "stepAbout",
      label: "About you",
      elements: [
        {
          type: "Text",
          name: "fullName",
          propSetMap: { label: "Full name", required: true, helpText: "As printed", placeholder: "Ada", minLength: 2, maxLength: 80 },
        },
        { type: "Email", name: "email", label: "Email", required: true },
        { type: "Telephone", name: "phone", label: "Phone" },
        { type: "Text Area", name: "comments", label: "Comments" },
        { type: "Date", name: "visitDate", label: "Visit date" },
        { type: "Date/Time", name: "appointment", label: "Appointment" },
      ],
    },
    {
      type: "Step",
      name: "stepFeedback",
      label: "Feedback",
      elements: [
        {
          type: "Single Select",
          name: "service",
          propSetMap: {
            label: "Favourite service",
            required: true,
            options: [
              { label: "Bins", value: "bins" },
              { label: "Roads", value: "roads" },
            ],
            allowOther: true,
            rules: [{ condition: "..." }],
          },
        },
        {
          type: "Multi Select",
          name: "services",
          label: "Services used",
          options: [
            { label: "Bins", value: "bins" },
            { label: "Benefits", value: "benefits" },
          ],
        },
        { type: "Checkbox", name: "consent", label: "I agree", required: true },
        { type: "Number", name: "age", label: "Age", min: 18, max: 120 },
        { type: "Star Rating", name: "satisfaction", label: "Satisfaction", max: 5 },
        { type: "Range", name: "score", label: "Score", min: 0, max: 10 },
        { type: "NPS", name: "npsScore", label: "How likely to recommend?" },
        { type: "File", name: "evidence", label: "Evidence", multiple: true, maxFiles: 3, maxFileSize: 5 },
        { type: "Signature", name: "signature", label: "Signature" },
        { type: "Address", name: "address", label: "Address" },
        {
          type: "Block",
          name: "block1",
          label: "More details",
          elements: [
            { type: "Text", name: "reference", label: "Reference" },
            { type: "Yes No", name: "callback", label: "Call back?" },
          ],
        },
        { type: "Approval", name: "approval", label: "Manager approval" },
        { type: "Set Values", name: "setValues", label: "Set values" },
        { type: "Future Element", name: "future", label: "Future element" },
      ],
    },
  ],
  script: "console.log('vendor script')",
  approval: { steps: ["manager"] },
};

describe("ServiceNow importer", () => {
  it("converts catalog item variables, groups, choices, validation and preserves scripts/policies/approvals", () => {
    expect(detectFormFormat(SERVICENOW_CATALOG)).toBe("servicenow");
    const result = convertToForm(SERVICENOW_CATALOG);
    expect(result.sourceFormat).toBe("servicenow");
    expect(result.form.id).toBe("sn-cat-1");
    expect(result.form.title).toBe("Laptop request");
    expect(result.form.description).toBe("Complete the form to request a laptop.");
    expect(result.form.metadata?.source).toMatchObject({ vendor: "servicenow", formId: "sn-cat-1", formName: "Laptop request" });
    expect(result.form.metadata?.extensions?.servicenow).toMatchObject({
      kind: "catalogItem",
      sysId: "sn-cat-1",
      table: "sc_cat_item",
      category: "Hardware",
      clientScripts: [expect.objectContaining({ name: "onLoad" })],
      uiPolicies: [expect.objectContaining({ short_description: "Require justification for dev laptops" })],
      approvals: [expect.objectContaining({ name: "Manager approval" })],
      workflow: { name: "Laptop workflow" },
    });

    const fields = allFields(result.form);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    expect(byKey.get("requested_for")).toMatchObject({
      type: "text",
      label: "Requested for",
      hint: "Who needs it?",
      required: true,
      extensions: { servicenow: expect.objectContaining({ type: "reference" }) },
    });
    expect(byKey.get("laptop_model")).toMatchObject({ type: "select", label: "Laptop model", required: true });
    expect(byKey.get("laptop_model")?.options).toEqual([
      { label: "Standard", value: "standard" },
      { label: "Developer", value: "dev" },
    ]);
    expect(byKey.get("justification")).toMatchObject({ type: "textarea", validation: { maxLength: 500 } });
    expect(byKey.get("delivery_date")?.type).toBe("date");
    expect(byKey.get("accessories")).toMatchObject({ type: "checkboxes", multiple: true });
    expect(byKey.get("accessories")?.options?.map((option) => option.value)).toEqual(["Dock", "Mouse", "Headset"]);
    expect(byKey.get("urgent")).toMatchObject({ type: "checkbox", label: "Urgent?" });
    expect(byKey.get("budget")).toMatchObject({ type: "range", range: { min: 0, max: 10, step: 1, showValue: true } });
    expect(byKey.get("cost_centre")).toMatchObject({
      type: "text",
      defaultValue: "CC-100",
      required: true,
      validation: { minLength: 2, maxLength: 20 },
    });
    expect(byKey.get("manager_email")).toMatchObject({ type: "email", label: "Manager email" });
    expect(byKey.get("equipment_photo")).toMatchObject({
      type: "file",
      validation: { maxFiles: 2, maxFileSizeMb: 5 },
    });
    expect(byKey.get("notes_info")).toMatchObject({
      type: "static",
      label: "We will contact your manager.",
      content: "<p>We will contact your manager.</p>",
    });
    expect(byKey.get("group_start")).toMatchObject({ type: "group", label: "Delivery details" });
    expect(byKey.get("group_start")?.children?.map((child) => [child.key, child.type])).toEqual([
      ["building", "text"],
      ["floor", "number"],
    ]);
    expect(byKey.get("signature")?.type).toBe("signature");
    expect(byKey.get("future")).toMatchObject({
      type: "text",
      label: "Future variable",
      extensions: { servicenow: expect.objectContaining({ type: "future_type" }) },
    });
    expect(byKey.get("ip")).toMatchObject({ type: "text", label: "IP address" });

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "servicenow-reference-preserved",
        "servicenow-variable-type-unmapped",
        "servicenow-variable-type-approximated",
        "servicenow-scripts-preserved",
        "servicenow-ui-policies-preserved",
        "servicenow-approvals-preserved",
        "servicenow-workflow-preserved",
      ]),
    );
  });

  it("converts Flow Designer exports as preserved metadata with warnings and round-trips catalog items", () => {
    expect(detectFormFormat(SERVICENOW_FLOW)).toBe("servicenow");
    const flow = convertToForm({ flow: SERVICENOW_FLOW });
    expect(flow.sourceFormat).toBe("servicenow");
    expect(flow.form.title).toBe("Laptop approval flow");
    expect(flow.form.sections[0]?.fields[0]).toMatchObject({
      type: "static",
      content: expect.stringContaining("3 actions"),
    });
    expect(flow.form.metadata?.extensions?.servicenow).toMatchObject({
      kind: "flow",
      actions: expect.arrayContaining([expect.objectContaining({ name: "Ask for approval" })]),
      triggers: [{ type: "service_catalog", table: "sc_req_item" }],
      stages: [{ name: "Approval" }],
    });
    const codes = flow.issues.map((issue) => issue.code);
    expect(codes).toEqual(expect.arrayContaining(["servicenow-flow-import-preserved", "servicenow-scripts-preserved"]));

    const converted = convertToForm(SERVICENOW_CATALOG);
    const exported = exportToJsonForms(converted.form);
    const reimported = convertToForm({ schema: exported.schema, uischema: exported.uischema });
    expect(reimported.form.title).toBe("Laptop request");
    const byKey = new Map(allFields(reimported.form).map((field) => [field.key, field]));
    expect(byKey.get("cost_centre")).toMatchObject({ label: "Cost centre", type: "text", required: true });
    expect(byKey.get("laptop_model")?.options?.map((option) => option.label)).toEqual(["Standard", "Developer"]);
    expect(() => convertToForm({ sys_id: "x", variables: [] }, { format: "servicenow" })).toThrow(/ServiceNow imports/i);
  });
});

describe("Salesforce importer", () => {
  it("converts Screen Flow fields, choices, validation and preserves logic/actions/variables/scripts", () => {
    expect(detectFormFormat(SALESFORCE_FLOW)).toBe("salesforce");
    const result = convertToForm(SALESFORCE_FLOW);
    expect(result.sourceFormat).toBe("salesforce");
    expect(result.form.id).toBe("sf-case-intake");
    expect(result.form.title).toBe("Case intake flow");
    expect(result.form.description).toBe("Intake for resident cases.");
    expect(result.form.sections.map((section) => section.title)).toEqual(["About you", "Feedback"]);
    expect(result.form.sections[0]?.description).toBe("Your details");
    expect(result.form.metadata?.source).toMatchObject({ vendor: "salesforce", formId: "sf-case-intake", formName: "Case intake flow" });
    expect(result.form.metadata?.extensions?.salesforce).toMatchObject({
      kind: "flow",
      id: "sf-case-intake",
      processType: "Flow",
      apiVersion: 60,
      start: expect.objectContaining({ triggerType: "RecordAfterSave", object: "Case" }),
      decisions: [expect.objectContaining({ name: "Decision_1" })],
      assignments: [expect.objectContaining({ name: "Assign_1" })],
      formulas: [expect.objectContaining({ name: "Formula_1" })],
      actionCalls: [expect.objectContaining({ name: "Send_Email" })],
      recordUpdates: [expect.objectContaining({ name: "Update_Case" })],
      scripts: [expect.objectContaining({ name: "Custom JS" })],
    });
    expect(result.form.metadata?.extensions?.survey).toMatchObject({
      nps: [{ fieldKey: "NPS", label: "How likely to recommend?" }],
    });

    const byKey = new Map(allFields(result.form).map((field) => [field.key, field]));
    expect(byKey.get("Full_Name")).toMatchObject({
      type: "text",
      label: "Full name",
      hint: "As printed",
      placeholder: "Ada",
      required: true,
      validation: { minLength: 2, maxLength: 80 },
    });
    expect(byKey.get("Email")).toMatchObject({ type: "email", required: true });
    expect(byKey.get("Phone")?.type).toBe("phone");
    expect(byKey.get("Notes")?.type).toBe("textarea");
    expect(byKey.get("Age")).toMatchObject({ type: "number", validation: { min: 18, max: 120 } });
    expect(byKey.get("VisitDate")?.type).toBe("date");
    expect(byKey.get("Consent")).toMatchObject({ type: "checkbox", required: true });
    expect(byKey.get("Service")).toMatchObject({ type: "select", label: "Favourite service", required: true });
    expect(byKey.get("Service")?.options).toEqual([
      { label: "Bins", value: "bins" },
      { label: "Roads", value: "roads" },
    ]);
    expect(byKey.get("Services")).toMatchObject({ type: "checkboxes", multiple: true });
    expect(byKey.get("Rating")).toMatchObject({ type: "rating", rating: { min: 1, max: 5, icon: "star" } });
    expect(byKey.get("Skill")).toMatchObject({ type: "range", range: { min: 0, max: 10, step: 1, showValue: true } });
    expect(byKey.get("Evidence")).toMatchObject({
      type: "file",
      validation: { maxFiles: 3, maxFileSizeMb: 5, accept: [".pdf"] },
    });
    expect(byKey.get("Signature")?.type).toBe("signature");
    expect(byKey.get("Lookup")).toMatchObject({
      type: "text",
      label: "Account",
      extensions: { salesforce: expect.objectContaining({ fieldType: "Lookup" }) },
    });
    expect(byKey.get("NPS")).toMatchObject({ type: "range", range: { min: 0, max: 10, step: 1, showValue: true } });
    expect(byKey.get("Heading")).toMatchObject({ type: "static", label: "Intro", content: "Intro" });
    expect(byKey.get("Future")).toMatchObject({
      type: "text",
      label: "Future field",
      extensions: { salesforce: expect.objectContaining({ fieldType: "FutureWidget" }) },
    });

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "salesforce-flow-start-preserved",
        "salesforce-flow-logic-preserved",
        "salesforce-flow-actions-preserved",
        "salesforce-flow-variables-preserved",
        "salesforce-script-preserved",
        "salesforce-flow-lookup-preserved",
        "salesforce-flow-field-type-unmapped",
      ]),
    );
  });

  it("converts OmniScript steps, blocks, element types, approvals and rejects malformed exports", () => {
    expect(detectFormFormat(SALESFORCE_OMNI)).toBe("salesforce");
    const result = convertToForm(SALESFORCE_OMNI);
    expect(result.sourceFormat).toBe("salesforce");
    expect(result.form.id).toBe("omni-1");
    expect(result.form.title).toBe("Apply for a service");
    expect(result.form.description).toBe("OmniScript intake");
    expect(result.form.sections.map((section) => section.title)).toEqual(["About you", "Feedback"]);
    expect(result.form.metadata?.source).toMatchObject({ vendor: "salesforce", formId: "omni-1", formName: "Apply for a service" });
    expect(result.form.metadata?.extensions?.salesforce).toMatchObject({
      kind: "omniscript",
      id: "omni-1",
      omniProcessType: "OmniScript",
      script: "console.log('vendor script')",
      approval: { steps: ["manager"] },
    });
    expect(result.form.metadata?.extensions?.survey).toMatchObject({
      nps: [{ fieldKey: "npsScore", label: "How likely to recommend?" }],
    });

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
    expect(byKey.get("phone")?.type).toBe("phone");
    expect(byKey.get("comments")?.type).toBe("textarea");
    expect(byKey.get("visitDate")?.type).toBe("date");
    expect(byKey.get("appointment")?.type).toBe("datetime");
    expect(byKey.get("service")).toMatchObject({ type: "select", label: "Favourite service", required: true, allowOther: true });
    expect(byKey.get("service")?.options).toEqual([
      { label: "Bins", value: "bins" },
      { label: "Roads", value: "roads" },
    ]);
    expect(byKey.get("services")).toMatchObject({ type: "checkboxes", multiple: true });
    expect(byKey.get("consent")).toMatchObject({ type: "checkbox", required: true });
    expect(byKey.get("age")).toMatchObject({ type: "number", validation: { min: 18, max: 120 } });
    expect(byKey.get("satisfaction")).toMatchObject({ type: "rating", rating: { min: 1, max: 5, icon: "star" } });
    expect(byKey.get("score")).toMatchObject({ type: "range", range: { min: 0, max: 10, step: 1, showValue: true } });
    expect(byKey.get("npsScore")).toMatchObject({ type: "range", range: { min: 0, max: 10, step: 1, showValue: true } });
    expect(byKey.get("evidence")).toMatchObject({ type: "file", multiple: true, validation: { maxFiles: 3, maxFileSizeMb: 5 } });
    expect(byKey.get("signature")?.type).toBe("signature");
    expect(byKey.get("address")?.type).toBe("address");
    expect(byKey.get("block1")).toMatchObject({ type: "group", label: "More details" });
    expect(byKey.get("block1")?.children?.map((child) => [child.key, child.type])).toEqual([
      ["reference", "text"],
      ["callback", "radio"],
    ]);
    expect(byKey.get("callback")?.options?.map((option) => option.label)).toEqual(["Yes", "No"]);
    expect(byKey.get("approval")).toMatchObject({
      type: "static",
      label: "Manager approval",
      content: "Approval step: Manager approval",
    });
    expect(byKey.get("setValues")).toMatchObject({
      type: "calculated",
      hidden: true,
      extensions: { salesforce: expect.objectContaining({ type: "Set Values" }) },
    });
    expect(byKey.get("future")).toMatchObject({
      type: "text",
      label: "Future element",
      extensions: { salesforce: expect.objectContaining({ type: "Future Element" }) },
    });

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "salesforce-logic-preserved",
        "salesforce-approval-preserved",
        "salesforce-logic-preserved",
        "salesforce-omniscript-element-unmapped",
        "salesforce-script-preserved",
      ]),
    );

    const exported = exportToJsonForms(result.form);
    const reimported = convertToForm({ schema: exported.schema, uischema: exported.uischema });
    expect(reimported.form.title).toBe("Apply for a service");
    expect(new Map(allFields(reimported.form).map((field) => [field.key, field])).get("fullName")).toMatchObject({
      label: "Full name",
      type: "text",
      required: true,
    });
    expect(() => convertToForm({ elements: [] }, { format: "salesforce" })).toThrow(/Salesforce imports/i);
  });
});
