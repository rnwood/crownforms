import { describe, expect, it } from "vitest";
import { convertToForm, detectFormFormat, type FormField } from "../src";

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

describe("Open Forms importer", () => {
  it("converts steps, components, nested layouts, choices, validators, lookups and JSON Logic", () => {
    const source = {
      uuid: "of-uuid-1",
      name: "Open Forms aanvraag",
      slug: "aanvraag",
      internalName: "aanvraag-internal",
      description: "Een openbare aanvraag",
      registration: { plugin: "demo", attribute: "case" },
      payment: { plugin: "demo-pay" },
      steps: [
        {
          slug: "personal",
          formDefinition: {
            name: "Personal details",
            components: [
              { type: "textfield", key: "name", label: "Your name", validate: { required: true, minLength: 2 }, description: "Full name" },
              { type: "email", key: "email", label: "Email address", validate: { required: true } },
              { type: "phoneNumber", key: "phone", label: "Phone number" },
              { type: "date", key: "dob", label: "Date of birth", dateFormat: "dd-MM-yyyy" },
              { type: "time", key: "visitTime", label: "Visit time" },
              { type: "number", key: "amount", label: "Amount", validate: { min: 1, max: 100 } },
              { type: "currency", key: "fee", label: "Fee", defaultValue: 12.5 },
              { type: "bsn", key: "bsn", label: "BSN" },
              { type: "postcode", key: "postcode", label: "Postcode" },
              { type: "password", key: "secret", label: "Password" },
              {
                type: "radio",
                key: "choice",
                label: "Choose one",
                values: [
                  { label: "Bins", value: "bins" },
                  { label: "Roads", value: "roads" },
                ],
                allowOther: true,
                otherLabel: "Another service",
                validate: { required: true },
              },
              { type: "select", key: "country", label: "Country", values: ["UK", "NL"] },
              { type: "selectboxes", key: "services", label: "Services", values: { bins: "Bins", roads: "Roads" } },
              { type: "checkbox", key: "consent", label: "I agree" },
              {
                type: "select",
                key: "dynamic",
                label: "Dynamic",
                dataSrc: "url",
                data: { url: "https://data.example/options" },
              },
              {
                type: "textarea",
                key: "explain",
                label: "Explain",
                logic: [{ action: "show", jsonLogic: { "==": [{ var: "name" }, "Ada"] } }],
              },
              {
                type: "textarea",
                key: "hiddenExplain",
                label: "Hidden explain",
                logic: [{ action: "hide", jsonLogic: { "!=": [{ var: "name" }, "Ada"] } }],
              },
              {
                type: "textarea",
                key: "requiredExplain",
                label: "Required explain",
                logic: [{ action: "require", jsonLogic: { ">": [{ var: "amount" }, 10] } }],
              },
              {
                type: "fieldset",
                key: "addressGroup",
                label: "Address",
                components: [
                  { type: "textfield", key: "street", label: "Street" },
                  { type: "textfield", key: "town", label: "Town" },
                ],
              },
              { type: "columns", key: "cols", label: "Layout", components: [{ type: "fieldset", key: "col1", components: [{ type: "textfield", key: "left", label: "Left" }] }] },
              { type: "file", key: "attachment", label: "Upload evidence", multiple: true, validate: { required: true, maxFiles: 3, maxFileSize: 2 * 1024 * 1024, allowedExtensions: ["pdf", "jpg"] } },
              { type: "signature", key: "signature", label: "Signature" },
              { type: "address", key: "postal", label: "Postal address" },
              { type: "map", key: "location", label: "Location" },
              { type: "range", key: "score", label: "Score", min: 0, max: 10, step: 2, suffix: "points" },
              { type: "rating", key: "rating", label: "Rating" },
              { type: "content", key: "intro", label: "Introduction", html: "<p>Hello</p>" },
              { type: "textfield", key: "prefilled", label: "Prefilled", prefill: { plugin: "profile", attribute: "name" } },
              { type: "futureWidget", key: "future", label: "Future" },
            ],
          },
        },
        {
          slug: "extra",
          title: "Extra",
          components: [
            {
              type: "editgrid",
              key: "items",
              label: "Items",
              addLabel: "Add item",
              minItems: 1,
              maxItems: 3,
              components: [{ type: "textfield", key: "itemName", label: "Item name" }],
            },
          ],
        },
      ],
      confirmation: "<p>Thank you <strong>very much</strong></p>",
    };
    expect(detectFormFormat(source)).toBe("openforms");
    const result = convertToForm(source);
    expect(result.sourceFormat).toBe("openforms");
    expect(result.form.title).toBe("Open Forms aanvraag");
    expect(result.form.description).toBe("Een openbare aanvraag");
    expect(result.form.sections.map((section) => section.title)).toEqual(["Personal details", "Extra"]);
    expect(result.form.submission?.message).toBe("Thank you very much");
    expect(result.form.metadata?.extensions?.openforms).toMatchObject({ uuid: "of-uuid-1", slug: "aanvraag" });

    const fields = allFields(result.form);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    expect(byKey.get("name")).toMatchObject({ type: "text", label: "Your name", hint: "Full name", required: true, validation: { minLength: 2 } });
    expect(byKey.get("email")?.type).toBe("email");
    expect(byKey.get("phone")?.type).toBe("phone");
    expect(byKey.get("dob")?.type).toBe("date");
    expect(byKey.get("visitTime")?.type).toBe("time");
    expect(byKey.get("amount")).toMatchObject({ type: "number", validation: { min: 1, max: 100 } });
    expect(byKey.get("fee")).toMatchObject({ type: "number", defaultValue: 12.5 });
    expect(byKey.get("secret")?.type).toBe("password");
    expect(byKey.get("choice")).toMatchObject({ type: "radio", required: true, allowOther: true, otherLabel: "Another service" });
    expect(byKey.get("choice")?.options?.map((option) => option.value)).toEqual(["bins", "roads"]);
    expect(byKey.get("country")?.options?.map((option) => option.label)).toEqual(["UK", "NL"]);
    expect(byKey.get("services")).toMatchObject({ type: "checkboxes", multiple: true });
    expect(byKey.get("services")?.options).toEqual([
      { label: "Bins", value: "bins" },
      { label: "Roads", value: "roads" },
    ]);
    expect(byKey.get("dynamic")?.lookup).toEqual({ source: "https://data.example/options" });
    expect(byKey.get("explain")?.visibleWhen).toBe("(name == 'Ada')");
    expect(byKey.get("hiddenExplain")?.visibleWhen).toBe("!((name != 'Ada'))");
    expect(byKey.get("requiredExplain")?.requiredWhen).toBe("(amount > 10)");
    expect(byKey.get("addressGroup")).toMatchObject({ type: "group" });
    expect(byKey.get("addressGroup")?.children?.map((child) => child.key)).toEqual(["street", "town"]);
    expect(byKey.get("left")?.label).toBe("Left");
    expect(byKey.get("attachment")).toMatchObject({
      type: "file",
      multiple: true,
      required: true,
      validation: { maxFiles: 3, maxFileSizeMb: 2, accept: [".pdf", ".jpg"] },
    });
    expect(byKey.get("signature")?.type).toBe("signature");
    expect(byKey.get("postal")?.address?.fields?.some((field) => field.key === "postcode")).toBe(true);
    expect(byKey.get("location")?.type).toBe("map");
    expect(byKey.get("score")).toMatchObject({ type: "range", range: { min: 0, max: 10, step: 2, suffix: "points" } });
    expect(byKey.get("rating")?.rating).toMatchObject({ min: 1, max: 5 });
    expect(byKey.get("intro")).toMatchObject({ type: "static", content: "<p>Hello</p>" });
    expect(byKey.get("prefilled")?.extensions?.openforms).toMatchObject({ prefill: { plugin: "profile", attribute: "name" } });
    expect(byKey.get("future")?.type).toBe("unknown");
    expect(byKey.get("items")).toMatchObject({ type: "repeater", minItems: 1, maxItems: 3, addLabel: "Add item" });
    expect(byKey.get("items")?.children?.[0]).toMatchObject({ key: "itemName", label: "Item name" });
    expect(result.issues.some((issue) => issue.code === "openforms-component-unsupported")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "openforms-prefill-preserved")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "openforms-dynamic-options")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "openforms-payment-preserved")).toBe(true);
  });

  it("converts root configuration components and emits warnings for unresolved step references", () => {
    const rootConfig = {
      slug: "config-form",
      name: "Config form",
      configuration: {
        display: "form",
        components: [
          { type: "textfield", key: "first", label: "First" },
          { type: "email", key: "mail", label: "Mail" },
        ],
      },
    };
    expect(detectFormFormat(rootConfig)).toBe("openforms");
    expect(convertToForm(rootConfig).form.sections[0]?.fields.map((field) => field.type)).toEqual(["text", "email"]);

    const unresolved = {
      slug: "unresolved",
      name: "Unresolved",
      steps: [{ slug: "one", formDefinition: "https://api.example/form-definitions/abc" }],
    };
    const result = convertToForm(unresolved);
    expect(result.issues.some((issue) => issue.code === "openforms-step-empty")).toBe(true);
    expect(result.form.sections[0]?.fields).toEqual([]);
  });
});

describe("Microsoft Forms importer", () => {
  it("converts questions, choices, ratings, NPS, Likert matrices, ranking, uploads and preserves branching/quiz metadata", () => {
    const source = {
      id: "ms-form-1",
      title: "Microsoft feedback",
      description: "Tell us what you think",
      quiz: true,
      settings: { isQuiz: true, thankYouMessage: "Thanks from Microsoft Forms" },
      questions: [
        { id: "q1", question: "Your name", type: "Text", required: true, subtitle: "As shown on your letter" },
        { id: "q2", question: "Email", type: "Email", required: true },
        { id: "q3", question: "Details", type: "LongAnswer", placeholder: "Tell us more", maxLength: 500 },
        { id: "q4", question: "Number", type: "Number", min: 1, max: 20 },
        { id: "q5", question: "Preferred day", type: "Date" },
        { id: "q6", question: "Preferred time", type: "Time" },
        {
          id: "q7",
          question: "Favourite service",
          type: "Choice",
          required: true,
          choices: [{ text: "Bins", value: "bins" }, "Roads"],
          allowOther: true,
          branchingLogic: [{ to: "q8" }],
        },
        { id: "q8", question: "Multiple services", type: "MultiSelect", choices: ["Bins", "Roads", "Parks"], multipleAnswers: true },
        { id: "q9", question: "Dropdown", type: "Dropdown", choices: ["A", "B"] },
        { id: "q10", question: "Satisfaction", type: "Rating", min: 1, max: 5, labels: ["Poor", "Poor", "OK", "Good", "Great"] },
        { id: "q11", question: "Recommend us", type: "NPS" },
        { id: "q12", question: "Upload evidence", type: "FileUpload", multiple: true, allowedExtensions: ["pdf", "png"], maxFileSizeMb: 5 },
        { id: "q13", question: "Rank these", type: "Ranking", choices: ["First", "Second", "Third"] },
        {
          id: "q14",
          question: "Rate the service",
          type: "Likert",
          statements: ["Speed", "Clarity"],
          columns: ["Poor", "Fair", "Good"],
          points: 5,
          correctAnswer: "Good",
        },
        { id: "q15", question: "Future widget", type: "DataTable" },
      ],
    };
    expect(detectFormFormat(source)).toBe("microsoftforms");
    const result = convertToForm(source);
    expect(result.sourceFormat).toBe("microsoftforms");
    expect(result.form.title).toBe("Microsoft feedback");
    expect(result.form.submission?.message).toBe("Thanks from Microsoft Forms");
    expect(result.form.metadata?.extensions?.microsoftforms).toMatchObject({ id: "ms-form-1", quiz: true });
    const fields = allFields(result.form);
    const byQuestion = new Map(fields.map((field) => [field.label, field]));
    expect(byQuestion.get("Your name")).toMatchObject({ type: "text", required: true, hint: "As shown on your letter" });
    expect(byQuestion.get("Email")?.type).toBe("email");
    expect(byQuestion.get("Details")).toMatchObject({ type: "textarea", placeholder: "Tell us more", validation: { maxLength: 500 } });
    expect(byQuestion.get("Number")).toMatchObject({ type: "number", validation: { min: 1, max: 20 } });
    expect(byQuestion.get("Preferred day")?.type).toBe("date");
    expect(byQuestion.get("Preferred time")?.type).toBe("time");
    const choice = byQuestion.get("Favourite service")!;
    expect(choice).toMatchObject({ type: "radio", required: true, allowOther: true });
    expect(choice.options).toEqual([{ label: "Bins", value: "bins" }, { label: "Roads", value: "Roads" }]);
    expect(choice.extensions?.microsoftforms).toMatchObject({ branching: [{ to: "q8" }] });
    expect(byQuestion.get("Multiple services")).toMatchObject({ type: "checkboxes", multiple: true });
    expect(byQuestion.get("Dropdown")?.type).toBe("select");
    expect(byQuestion.get("Satisfaction")?.rating).toMatchObject({ min: 1, max: 5, icon: "number", labels: ["Poor", "Poor", "OK", "Good", "Great"] });
    expect(byQuestion.get("Recommend us")?.rating).toMatchObject({ min: 0, max: 10, icon: "number" });
    expect(byQuestion.get("Upload evidence")).toMatchObject({ type: "file", multiple: true, validation: { accept: ["pdf", "png"], maxFileSizeMb: 5 } });
    expect(byQuestion.get("Rank these")).toMatchObject({ type: "ranking" });
    expect(byQuestion.get("Rank these")?.options?.map((option) => option.value)).toEqual(["First", "Second", "Third"]);
    expect(byQuestion.get("Rate the service")).toMatchObject({ type: "matrix" });
    expect(byQuestion.get("Rate the service")?.matrix?.rows.map((row) => row.label)).toEqual(["Speed", "Clarity"]);
    expect(byQuestion.get("Rate the service")?.matrix?.columns.map((column) => column.label)).toEqual(["Poor", "Fair", "Good"]);
    expect(byQuestion.get("Rate the service")?.extensions?.microsoftforms).toMatchObject({ correctAnswer: "Good", points: 5 });
    expect(byQuestion.get("Future widget")?.type).toBe("unknown");
    expect(result.issues.some((issue) => issue.code === "microsoftforms-question-unsupported")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "microsoftforms-branching-preserved")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "microsoftforms-quiz-preserved")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "microsoftforms-quiz-settings")).toBe(true);
  });

  it("supports sectioned exports and default Likert columns", () => {
    const source = {
      formId: "sectioned-form",
      title: "Sectioned",
      sections: [
        {
          id: "s1",
          title: "About you",
          questions: [{ id: "q1", question: "Name", type: "Text", required: true }],
        },
        {
          id: "s2",
          title: "Feedback",
          questions: [{ id: "q2", question: "Agreement", type: "Likert", rows: ["I understood the process"] }],
        },
      ],
    };
    expect(detectFormFormat(source)).toBe("microsoftforms");
    const result = convertToForm(source);
    expect(result.form.sections.map((section) => section.title)).toEqual(["About you", "Feedback"]);
    const matrix = result.form.sections[1]!.fields[0]!;
    expect(matrix.type).toBe("matrix");
    expect(matrix.matrix?.columns.map((column) => column.label)).toEqual(["Strongly disagree", "Disagree", "Neutral", "Agree", "Strongly agree"]);
  });
});

describe("Ninja Forms and Fluent Forms importers", () => {
  it("converts Ninja Forms fields, options, repeaters, uploads and preserves conditions/calculations/actions", () => {
    const source = {
      id: 77,
      title: "Ninja service",
      form_settings: { title: "Ninja service", success_msg: "<p>Thanks from Ninja</p>", description: "Ninja description" },
      actions: [{ type: "email", settings: { to: "team@example.gov.uk" } }],
      fields: [
        { id: 1, type: "textbox", label: "Full name", key: "name", order: 1, required: true, placeholder: "Your name", desc: "As printed" },
        { id: 2, type: "email", label: "Email", key: "email", order: 2, required: 1, conditional: [{ when: { field: "name", eq: "x" }, then: "show" }] },
        { id: 3, type: "radio", label: "Choice", key: "choice", order: 3, options: [{ label: "One", value: "one" }, { label: "Two", value: "two" }] },
        { id: 4, type: "checkbox_list", label: "Services", key: "services", order: 4, options: [{ label: "Bins", value: "bins" }, { label: "Roads", value: "roads" }] },
        { id: 5, type: "select", label: "Country", key: "country", order: 5, options: ["UK", "NL"] },
        { id: 6, type: "file_upload", label: "Upload", key: "upload", order: 6, multiple: true, allowed_file_types: ["pdf", "jpg"] },
        { id: 7, type: "address", label: "Address", key: "address", order: 7 },
        { id: 8, type: "starrating", label: "Rating", key: "rating", order: 8, rating_scale: 5 },
        { id: 9, type: "date", label: "Date", key: "date", order: 9 },
        { id: 10, type: "number", label: "Quantity", key: "qty", order: 10, settings: { calc: "field(9) * 2" } },
        { id: 11, type: "repeater", label: "Items", key: "items", order: 11, min_items: 1, max_items: 2, fields: [{ id: 12, type: "textbox", label: "Item name", key: "itemName", order: 1 }] },
        { id: 13, type: "password", label: "Secret", key: "secret", order: 13 },
        { id: 14, type: "hr", order: 14 },
        { id: 15, type: "submit", label: "Submit" },
        { id: 16, type: "recaptcha", label: "Captcha" },
        { id: 17, type: "future_field", label: "Future", key: "future", order: 17 },
        { id: 18, type: "html", label: "Intro", key: "intro", order: 18, html: "<p>Welcome</p>" },
      ],
    };
    expect(detectFormFormat(source)).toBe("ninjaforms");
    const result = convertToForm(source);
    expect(result.sourceFormat).toBe("ninjaforms");
    expect(result.form.title).toBe("Ninja service");
    expect(result.form.description).toBe("Ninja description");
    expect(result.form.submission?.message).toBe("Thanks from Ninja");
    const fields = allFields(result.form);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    expect(byKey.get("name")).toMatchObject({ type: "text", required: true, placeholder: "Your name", hint: "As printed" });
    expect(byKey.get("email")?.extensions?.ninjaforms).toMatchObject({ conditional: [{ when: { field: "name", eq: "x" }, then: "show" }] });
    expect(byKey.get("choice")?.type).toBe("radio");
    expect(byKey.get("choice")?.options?.map((option) => option.value)).toEqual(["one", "two"]);
    expect(byKey.get("services")).toMatchObject({ type: "checkboxes", multiple: true });
    expect(byKey.get("country")?.type).toBe("select");
    expect(byKey.get("upload")).toMatchObject({ type: "file", multiple: true, validation: { accept: [".pdf", ".jpg"] } });
    expect(byKey.get("address")?.type).toBe("address");
    expect(byKey.get("rating")?.rating).toMatchObject({ min: 1, max: 5, icon: "star" });
    expect(byKey.get("date")?.type).toBe("date");
    expect(byKey.get("qty")?.extensions?.ninjaforms).toMatchObject({ calc: "field(9) * 2" });
    expect(byKey.get("items")).toMatchObject({ type: "repeater", minItems: 1, maxItems: 2 });
    expect(byKey.get("itemName")?.label).toBe("Item name");
    expect(byKey.get("secret")?.type).toBe("password");
    expect(byKey.get("future")?.type).toBe("unknown");
    expect(byKey.get("intro")).toMatchObject({ type: "html", content: "<p>Welcome</p>" });
    expect(fields.some((field) => field.label === "Submit")).toBe(false);
    expect(result.issues.some((issue) => issue.code === "ninjaforms-conditions-preserved")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "ninjaforms-calculation-preserved")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "ninjaforms-actions-preserved")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "ninjaforms-bot-protection-skipped")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "ninjaforms-field-unsupported")).toBe(true);
  });

  it("converts Fluent Forms elements, validation, options, payments and preserves logic warnings", () => {
    const source = {
      title: "Fluent service",
      description: "Fluent description",
      settings: { confirmation_message: "<p>Thanks from Fluent</p>" },
      notifications: [{ type: "email" }],
      fields: [
        {
          element: "input_text",
          attributes: { name: "full_name", placeholder: "Your name" },
          settings: { label: "Full name", help_message: "As printed", required: true, validation_rules: { min_length: 2, max_length: 80 } },
        },
        { element: "input_email", attributes: { name: "email" }, settings: { label: "Email", validation_rules: { required: true } } },
        { element: "textarea", attributes: { name: "details" }, settings: { label: "Details", rows: 4 } },
        { element: "input_number", attributes: { name: "amount" }, settings: { label: "Amount", min: 1, max: 10 } },
        { element: "input_date", attributes: { name: "day" }, settings: { label: "Day" } },
        { element: "input_time", attributes: { name: "visit" }, settings: { label: "Visit time" } },
        {
          element: "input_radio",
          attributes: { name: "choice" },
          settings: {
            label: "Choose",
            options: [{ label: "One", value: "one" }, { label: "Two", value: "two" }],
            conditional_logics: [{ status: "true", logic_groups: [] }],
          },
        },
        { element: "input_checkbox", attributes: { name: "services" }, settings: { label: "Services", options: { bins: "Bins", roads: "Roads" } } },
        { element: "input_select", attributes: { name: "country" }, settings: { label: "Country", options: ["UK", "NL"], is_multi_select: true } },
        { element: "input_file", attributes: { name: "upload" }, settings: { label: "Upload", multiple: true, allowed_file_types: ["PDF", "JPG"], max_file_size: 3 } },
        { element: "payment_method", attributes: { name: "payment" }, settings: { label: "Fee", payment_amount: 12.5, currency: "gbp" } },
        { element: "signature", attributes: { name: "signature" }, settings: { label: "Signature" } },
        { element: "address", attributes: { name: "address" }, settings: { label: "Address" } },
        { element: "rating", attributes: { name: "rating" }, settings: { label: "Rating" } },
        { element: "range", attributes: { name: "score" }, settings: { label: "Score", min: 0, max: 10, step: 2 } },
        { element: "section_break", attributes: { name: "section" }, settings: { label: "About you" } },
        { element: "custom_html", attributes: { name: "intro" }, settings: { html_content: "<p>Intro</p>" } },
        { element: "future_element", attributes: { name: "future" }, settings: { label: "Future" } },
        { element: "submit_button", attributes: {}, settings: {} },
      ],
    };
    expect(detectFormFormat(source)).toBe("fluentforms");
    const result = convertToForm(source);
    expect(result.sourceFormat).toBe("fluentforms");
    expect(result.form.title).toBe("Fluent service");
    expect(result.form.description).toBe("Fluent description");
    expect(result.form.submission?.message).toBe("Thanks from Fluent");
    expect(result.form.metadata?.extensions?.fluentforms).toMatchObject({ notifications: [{ type: "email" }] });
    const fields = allFields(result.form);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    // element keys fall back to attributes.name when settings.name is absent
    const byName = new Map(fields.map((field) => [field.label, field]));
    expect(byName.get("Full name")).toMatchObject({
      type: "text",
      required: true,
      placeholder: "Your name",
      hint: "As printed",
      validation: { minLength: 2, maxLength: 80 },
    });
    expect(byName.get("Email")).toMatchObject({ type: "email", required: true });
    expect(byName.get("Details")?.type).toBe("textarea");
    expect(byName.get("Amount")).toMatchObject({ type: "number", validation: { min: 1, max: 10 } });
    expect(byName.get("Day")?.type).toBe("date");
    expect(byName.get("Visit time")?.type).toBe("time");
    expect(byName.get("Choose")?.type).toBe("radio");
    expect(byName.get("Choose")?.options?.map((option) => option.value)).toEqual(["one", "two"]);
    expect(byName.get("Choose")?.extensions?.fluentforms).toMatchObject({ conditional_logics: [{ status: "true", logic_groups: [] }] });
    expect(byName.get("Services")).toMatchObject({ type: "checkboxes", multiple: true });
    expect(byName.get("Country")).toMatchObject({ type: "select", multiple: true });
    expect(byName.get("Upload")).toMatchObject({ type: "file", multiple: true, validation: { accept: ["PDF", "JPG"], maxFileSizeMb: 3 } });
    expect(byName.get("Fee")?.payment).toMatchObject({ provider: "sandbox", amount: 12.5, currency: "GBP", testMode: true });
    expect(byName.get("Signature")?.type).toBe("signature");
    expect(byName.get("Address")?.type).toBe("address");
    expect(byName.get("Rating")?.rating).toMatchObject({ min: 1, max: 5, icon: "star" });
    expect(byName.get("Score")).toMatchObject({ type: "range", range: { min: 0, max: 10, step: 2 } });
    expect(byName.get("About you")?.type).toBe("heading");
    expect(byName.get("Future")?.type).toBe("unknown");
    const intro = fields.find((field) => field.key === "intro");
    expect(intro?.type).toBe("html");
    expect(intro?.content).toBe("<p>Intro</p>");
    expect(fields.length).toBeGreaterThan(15);
    expect(result.issues.some((issue) => issue.code === "fluentforms-conditions-preserved")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "fluentforms-field-unsupported")).toBe(true);
    expect(result.issues.some((issue) => issue.code === "fluentforms-notifications-preserved")).toBe(true);

    // Fluent Forms also accepts a wrapper with form metadata.
    const wrapped = { form: { title: "Wrapped", fields: [{ element: "input_email", attributes: { name: "email" }, settings: { label: "Email" } }] } };
    expect(detectFormFormat(wrapped)).toBe("fluentforms");
    expect(convertToForm(wrapped).form.sections[0]?.fields[0]?.type).toBe("email");
  });
});
