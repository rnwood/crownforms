import { describe, expect, it } from "vitest";
import {
  convertContactForm7,
  convertHubSpotForms,
  convertToForm,
  detectFormFormat,
  looksLikeContactForm7,
  looksLikeHubSpotForms,
} from "../src";

const CF7_TEMPLATE = `<h1>Report a street problem</h1>
<p><label> Your name
    [text* your-name autocomplete:name] </label></p>
<p><label> Your email address
    [email* your-email] </label></p>
<p><label> Phone
    [tel your-phone placeholder "07123 456789"] </label></p>
<p><label> What is it about?
    [select* issue-type include_blank "Pothole|pothole" "Street light|light" "Fly tipping"] </label></p>
<p><label> Extra details
    [textarea details 20x5 placeholder "Tell us more"] </label></p>
<p>[checkbox services class:services "Roads" "Lighting" "Waste"]</p>
<p>[radio contact-pref "Email" "Phone"]</p>
<p>[acceptance* terms] I accept the privacy notice [/acceptance]</p>
<p>[file photo limit:5mb]</p>
<p>[hidden source default_get]</p>
<p>[quiz quiz-1 "What colour is the sky?" "Blue"]</p>
<p>[recaptcha]</p>
<p>[submit "Send report"]</p>`;

const HUBSPOT_FORM = {
  id: "hs-123",
  name: "Street works permit",
  portalId: 42,
  submitButtonText: "Request permit",
  redirectUrl: "https://example.gov.uk/thanks",
  configuration: { language: "en" },
  legalConsentOptions: { consent: { communicationConsentText: "We will contact you." } },
  fieldGroups: [
    {
      name: "contactinformation",
      label: "Contact information",
      fields: [
        { name: "firstname", label: "First name", fieldType: "single_line_text", required: true, placeholder: "Ada" },
        { name: "email", label: "Email address", fieldType: "email", required: true, description: "We reply by email." },
        { name: "phone", label: "Phone", fieldType: "phonenumber" },
        { name: "website", label: "Website", fieldType: "url" },
        { name: "notes", label: "Notes", fieldType: "multi_line_text" },
        {
          name: "permit_type",
          label: "Permit type",
          fieldType: "dropdown",
          required: true,
          options: [
            { label: "Scaffolding", value: "scaffold", displayOrder: 1 },
            { label: "Skip", value: "skip", displayOrder: 0 },
          ],
        },
      ],
    },
    {
      name: "emptygroup",
      label: "Empty group",
      fields: [],
    },
    {
      name: "details",
      label: "Extra details",
      fields: [
        { name: "services", label: "Services", fieldType: "checkboxes", options: [{ label: "Roads", value: "roads" }, { label: "Lighting", value: "lighting" }] },
        { name: "start_date", label: "Start date", fieldType: "date" },
        { name: "start_time", label: "Start time", fieldType: "datetime" },
        { name: "agree", label: "I agree", fieldType: "legal_consent", required: true },
        { name: "upload", label: "Plan", fieldType: "file" },
        { name: "score", label: "Risk score", fieldType: "calculation", calculationFormula: "a + b" },
        { name: "mystery", label: "Mystery", fieldType: "future_widget" },
      ],
    },
  ],
};

describe("Contact Form 7 long-tail importer", () => {
  it("detects and converts WPCF7 shortcode templates into fields with labels, choices and preserved metadata", () => {
    expect(looksLikeContactForm7(CF7_TEMPLATE)).toBe(true);
    expect(looksLikeContactForm7({ content: CF7_TEMPLATE, title: "Custom title" })).toBe(true);
    expect(looksLikeContactForm7("plain text with [link](https://example.gov.uk)")).toBe(false);
    expect(looksLikeContactForm7("<p>Hello [text]</p>")).toBe(false);
    expect(looksLikeContactForm7('{"content":"[text* name]"}')).toBe(false);
    expect(detectFormFormat(CF7_TEMPLATE)).toBe("contactform7");
    expect(detectFormFormat({ content: CF7_TEMPLATE })).toBe("contactform7");

    const result = convertContactForm7(CF7_TEMPLATE);
    expect(result.sourceFormat).toBe("contactform7");
    expect(result.form.title).toBe("Report a street problem");
    expect(result.form.metadata?.source).toMatchObject({ vendor: "contactform7", formId: "report-a-street-problem" });
    expect(result.form.metadata?.extensions).toMatchObject({
      contactform7: { template: CF7_TEMPLATE },
    });
    const fields = result.form.sections[0]!.fields;
    expect(fields.map((field) => [field.key, field.type, field.label, field.required ?? false])).toEqual([
      ["your_name", "text", "Your name", true],
      ["your_email", "email", "Your email address", true],
      ["your_phone", "phone", "Phone", false],
      ["issue_type", "select", "What is it about?", true],
      ["details", "textarea", "Extra details", false],
      ["services", "checkboxes", "Services", false],
      ["contact_pref", "radio", "Contact pref", false],
      ["terms", "checkbox", "Terms", true],
      ["photo", "file", "Photo", false],
      ["source", "hidden", "Source", false],
    ]);
    expect(fields[2]).toMatchObject({ placeholder: "07123 456789" });
    expect(fields[3]!.options).toEqual([
      { label: "Pothole", value: "pothole" },
      { label: "Street light", value: "light" },
      { label: "Fly tipping", value: "Fly tipping" },
    ]);
    expect(fields[4]).toMatchObject({ placeholder: "Tell us more" });
    expect(fields[5]).toMatchObject({
      multiple: true,
      options: [
        { label: "Roads", value: "Roads" },
        { label: "Lighting", value: "Lighting" },
        { label: "Waste", value: "Waste" },
      ],
    });
    expect(fields[7]!.extensions).toMatchObject({ cf7: { tag: "acceptance", shortcode: "[acceptance* terms]" } });
    expect(fields[8]!.extensions).toMatchObject({ cf7: { fileLimit: 5 } });
    expect(fields[9]!.extensions).toMatchObject({ cf7: { tag: "hidden" } });
    expect(fields[9]!.defaultValue).toBeUndefined();
    const issueCodes = result.issues.map((issue) => issue.code);
    expect(issueCodes).toEqual(
      expect.arrayContaining([
        "cf7-option-flag",
        "cf7-quiz-unsupported",
        "cf7-recaptcha-preserved",
        "cf7-hidden-dynamic",
      ]),
    );

    const objectResult = convertContactForm7({ content: "<p>[text* full-name]</p>", title: "Custom title" });
    expect(objectResult.form.title).toBe("Custom title");
    expect(objectResult.form.id).toBe("custom-title");
    expect(objectResult.form.sections[0]!.fields[0]).toMatchObject({ key: "full_name", type: "text", required: true });
    expect(() => convertContactForm7("")).toThrow(/non-empty form template/);
    expect(() => convertContactForm7("[submit \"Send\"]")).toThrow(/did not contain any supported form fields/);
    expect(() => convertContactForm7({})).toThrow(/non-empty form template/);

    const viaConvert = convertToForm({ content: "<p>[email contact-email]</p>" });
    expect(viaConvert.sourceFormat).toBe("contactform7");
    expect(viaConvert.form.sections[0]!.fields[0]).toMatchObject({ key: "contact_email", type: "email" });
    const unsupportedText = convertContactForm7("[text* name] [mystery-tag foo]");
    expect(unsupportedText.issues.map((issue) => issue.code)).toContain("cf7-shortcode-unsupported");
    const unknownField = convertContactForm7("[mysterytype* value]");
    expect(unknownField.form.sections[0]!.fields[0]).toMatchObject({ key: "value", type: "unknown" });
    expect(unknownField.issues.map((issue) => issue.code)).toContain("cf7-shortcode-unsupported");
    const radioWithFlags = convertContactForm7('[radio colour "Red|r" "Blue"]');
    expect(radioWithFlags.form.sections[0]!.fields[0]!.options).toEqual([
      { label: "Red", value: "r" },
      { label: "Blue", value: "Blue" },
    ]);
    const selectMultiple = convertContactForm7('[select* tags multiple "One" "Two"]');
    expect(selectMultiple.form.sections[0]!.fields[0]).toMatchObject({ multiple: true, required: true });
    const checkboxSingle = convertContactForm7("[checkbox opt-in]");
    expect(checkboxSingle.form.sections[0]!.fields[0]!.type).toBe("checkbox");
    expect(convertContactForm7('[checkbox opt-in "Yes|yes"]').form.sections[0]!.fields[0]!.type).toBe("checkboxes");
    expect(convertContactForm7("[range score min:1 max:10]").form.sections[0]!.fields[0]!.type).toBe("number");
    expect(convertContactForm7("[date dob]").form.sections[0]!.fields[0]!.type).toBe("date");
    expect(convertContactForm7("[url site]").form.sections[0]!.fields[0]!.type).toBe("url");
    expect(convertContactForm7("[number qty]").form.sections[0]!.fields[0]!.type).toBe("number");
    expect(convertContactForm7("[select blank]").form.sections[0]!.fields[0]!.options).toBeUndefined();
    expect(convertContactForm7("[hidden token abc123]").form.sections[0]!.fields[0]!.defaultValue).toBe("abc123");
  });
});

describe("HubSpot Forms long-tail importer", () => {
  it("detects and converts field groups, options, validation metadata and unknown types", () => {
    expect(looksLikeHubSpotForms(HUBSPOT_FORM)).toBe(true);
    expect(looksLikeHubSpotForms({ form: HUBSPOT_FORM })).toBe(true);
    expect(looksLikeHubSpotForms({ fields: [{ name: "email", fieldType: "email" }], portalId: 42 })).toBe(true);
    expect(looksLikeHubSpotForms({ fields: [{ name: "email", fieldType: "email" }] })).toBe(false);
    expect(looksLikeHubSpotForms({ name: "Not HubSpot", fieldGroups: [] })).toBe(false);
    expect(looksLikeHubSpotForms({ name: "Plain JSON", fields: [{ label: "Name" }] })).toBe(false);
    expect(detectFormFormat(HUBSPOT_FORM)).toBe("hubspotforms");

    const result = convertHubSpotForms(HUBSPOT_FORM);
    expect(result.sourceFormat).toBe("hubspotforms");
    expect(result.form.title).toBe("Street works permit");
    expect(result.form.metadata?.source).toMatchObject({ vendor: "hubspotforms", formId: "hs-123" });
    expect(result.form.metadata?.extensions).toMatchObject({
      hubspotforms: {
        formId: "hs-123",
        portalId: 42,
        submitButtonText: "Request permit",
        redirectUrl: "https://example.gov.uk/thanks",
        configuration: { language: "en" },
      },
    });
    expect(result.form.sections.map((section) => section.title)).toEqual(["Contact information", "Extra details"]);
    const firstSection = result.form.sections[0]!.fields;
    expect(firstSection.map((field) => [field.key, field.type, field.required ?? false])).toEqual([
      ["firstname", "text", true],
      ["email", "email", true],
      ["phone", "phone", false],
      ["website", "url", false],
      ["notes", "textarea", false],
      ["permit_type", "select", true],
    ]);
    expect(firstSection[0]).toMatchObject({ placeholder: "Ada" });
    expect(firstSection[1]).toMatchObject({ hint: "We reply by email." });
    // Options are sorted by displayOrder (Skip first) and displayOrder is stripped from choices.
    expect(firstSection[5]!.options).toEqual([
      { label: "Skip", value: "skip" },
      { label: "Scaffolding", value: "scaffold" },
    ]);
    const secondSection = result.form.sections[1]!.fields;
    expect(secondSection.map((field) => [field.key, field.type])).toEqual([
      ["services", "checkboxes"],
      ["start_date", "date"],
      ["start_time", "date"],
      ["agree", "checkbox"],
      ["upload", "file"],
      ["score", "number"],
      ["mystery", "unknown"],
    ]);
    expect(secondSection[0]).toMatchObject({
      multiple: true,
      options: [
        { label: "Roads", value: "roads" },
        { label: "Lighting", value: "lighting" },
      ],
    });
    expect(secondSection[3]).toMatchObject({ required: true });
    expect(secondSection[5]!.extensions).toMatchObject({
      hubspot: { fieldType: "calculation", calculationFormula: "a + b" },
    });
    expect(result.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        "hubspot-empty-groups-skipped",
        "hubspot-field-type-mapped",
      ]),
    );
    expect(result.issues.find((issue) => issue.message.includes("future_widget"))?.message).toMatch(/unknown field/);
    expect(result.issues.find((issue) => issue.message.includes("datetime"))?.message).toMatch(/date field/);
    expect(result.issues.find((issue) => issue.message.includes("calculation"))?.message).toMatch(/calculation logic/);

    // Wrapped { form } export and flat fields[] definitions are accepted.
    const wrapped = convertHubSpotForms({ form: { name: "Wrapped", fieldGroups: [{ fields: [{ name: "email", fieldType: "email", label: "Email" }] }] } });
    expect(wrapped.form.title).toBe("Wrapped");
    expect(wrapped.form.sections[0]!.fields[0]).toMatchObject({ key: "email", type: "email" });
    const flat = convertHubSpotForms({ name: "Flat", fields: [{ name: "full_name", type: "text", required: true }] });
    expect(flat.form.sections[0]!.fields[0]).toMatchObject({ key: "full_name", type: "text", required: true });
    const single = convertHubSpotForms({ name: "Single", fields: [{ name: "x", fieldType: "unknown" }] });
    expect(single.form.sections[0]!.fields[0]!.type).toBe("unknown");
    const withEmptyName = convertHubSpotForms({ name: "No names", fields: [{ fieldType: "text", label: "Missing name" }, { name: "ok", fieldType: "text" }] });
    expect(withEmptyName.form.sections[0]!.fields.map((field) => field.key)).toEqual(["ok"]);
    expect(withEmptyName.issues.map((issue) => issue.code)).toContain("hubspot-field-name-missing");
    expect(() => convertHubSpotForms({})).toThrow(/must be a form definition object/);
    expect(() => convertHubSpotForms({ name: "Empty", fieldGroups: [{ fields: [] }] })).toThrow(/did not contain any fields/);
    expect(() => convertHubSpotForms({ form: { name: "No fields" } })).toThrow(/must be a form definition object/);

    const viaConvert = convertToForm(JSON.stringify(HUBSPOT_FORM));
    expect(viaConvert.sourceFormat).toBe("hubspotforms");
    expect(viaConvert.form.name).toMatch(/^street-works-permit/);

    const rawFieldTypes = [
      ["single_line_text", "text"],
      ["multi_line_text", "textarea"],
      ["email", "email"],
      ["phonenumber", "phone"],
      ["number", "number"],
      ["url", "url"],
      ["date", "date"],
      ["dropdown", "select"],
      ["radio", "radio"],
      ["checkboxes", "checkboxes"],
      ["booleancheckbox", "checkbox"],
      ["consent", "checkbox"],
      ["file", "file"],
      ["hidden", "hidden"],
      ["score", "number"],
      ["something_new", "unknown"],
    ] as const;
    for (const [hubspotType, crownType] of rawFieldTypes) {
      const converted = convertHubSpotForms({ name: hubspotType, fields: [{ name: "field", fieldType: hubspotType }] });
      expect(converted.form.sections[0]!.fields[0]!.type).toBe(crownType);
    }
    const booleanish = convertHubSpotForms({
      name: "Booleans",
      fields: [
        { name: "a", fieldType: "text", required: "yes", hidden: true, readOnly: true, defaultValue: "x" },
        { name: "b", fieldType: "radio", options: [{ label: "Only label" }, { label: "", value: "v" }, { label: "", value: "" }] },
      ],
    });
    expect(booleanish.form.sections[0]!.fields[0]).toMatchObject({ required: true, readOnly: true, defaultValue: "x" });
    expect(booleanish.form.sections[0]!.fields[0]!.extensions).toMatchObject({ hubspot: { hidden: true } });
    expect(booleanish.form.sections[0]!.fields[1]!.options).toEqual([
      { label: "Only label", value: "Only label" },
      { label: "v", value: "v" },
    ]);
    expect(convertHubSpotForms({ name: "Checkbox", fields: [{ name: "c", fieldType: "checkbox" }] }).form.sections[0]!.fields[0]!.type).toBe("checkbox");
    expect(convertHubSpotForms({ name: "Radio", fields: [{ name: "r", fieldType: "radio", options: [] }] }).form.sections[0]!.fields[0]!.options).toBeUndefined();
  });
});
