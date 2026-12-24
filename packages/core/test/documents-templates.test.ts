import { describe, expect, it } from "vitest";
import {
  buildCrownPdfSummary,
  buildSubmissionSummaryHtml,
  fieldMapConfig,
  fieldRichTextConfig,
  formatMapCoordinates,
  getPdfSummaryTemplate,
  htmlToSummaryText,
  parseMapCoordinates,
  type FormDefinition,
  type SubmissionDocumentRow,
} from "../src";

const ROWS: SubmissionDocumentRow[] = [
  { key: "fullName", label: "Full name", value: "Ada Lovelace", section: "About you" },
  { key: "email", label: "Email", value: "ada@example.gov.uk", section: "Contact" },
  { key: "subscribed", label: "Subscribed", value: "true", section: "Contact" },
  { key: "dob", label: "Date of birth", value: "2020-01-15", section: "About you" },
  { key: "location", label: "Location", value: "53.0, -2.0", section: "About you" },
  {
    key: "notes",
    label: "Notes",
    value: "<p>Line one <strong>bold</strong></p><ul><li>One</li><li>Two</li></ul><script>window.evil=1</script>",
    section: "About you",
  },
  { key: "secret", label: "Secret", value: "do-not-print", section: "Internal" },
];

function formWithTemplate(template: Record<string, unknown> | undefined): FormDefinition {
  const form: FormDefinition = {
    format: "crownforms/form",
    version: "1.0",
    id: "template-form",
    name: "template-form",
    title: "Blue Badge application",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [
          { key: "location", type: "map", label: "Location", map: { center: { lat: 53, lng: -2 }, zoom: 12, height: 300, step: 0.001 } },
          { key: "notes", type: "richText", label: "Notes", richText: { editor: "wysiwyg", toolbar: ["bold", "bulletList"] } },
        ],
      },
    ],
  };
  if (template) {
    form.metadata = { extensions: { pdfSummary: template } };
  }
  return form;
}

describe("presentation field helpers (map and rich text)", () => {
  it("normalises map coordinates and field configuration", () => {
    expect(parseMapCoordinates("53.0, -2.0")).toEqual({ lat: 53, lng: -2 });
    expect(parseMapCoordinates("53.5 -2.5")).toEqual({ lat: 53.5, lng: -2.5 });
    expect(parseMapCoordinates("91, 0")).toBeUndefined();
    expect(parseMapCoordinates("not coords")).toBeUndefined();
    expect(formatMapCoordinates({ lat: 53.1234567, lng: -2.0000001 }, 6)).toBe("53.123457, -2");
    const form = formWithTemplate(undefined);
    const mapField = form.sections[0]!.fields[0]!;
    expect(fieldMapConfig(mapField)).toEqual({ center: { lat: 53, lng: -2 }, zoom: 12, height: 300, step: 0.001 });
    expect(fieldMapConfig({ key: "m", type: "map", label: "M", map: { zoom: 99, height: 10, step: -1 } })).toMatchObject({
      center: { lat: 54, lng: -2 },
      zoom: 20,
      height: 160,
      step: 0.0005,
    });
  });

  it("normalises rich-text configuration with safe defaults and allowed toolbar commands", () => {
    const form = formWithTemplate(undefined);
    const richField = form.sections[0]!.fields[1]!;
    expect(fieldRichTextConfig(richField)).toEqual({ editor: "wysiwyg", toolbar: ["bold", "bulletList"], sanitize: true });
    expect(fieldRichTextConfig({ key: "r", type: "richText", label: "R" })).toMatchObject({
      editor: "plain",
      toolbar: ["bold", "italic", "underline", "bulletList", "numberList", "clear"],
      sanitize: true,
    });
    expect(
      fieldRichTextConfig({
        key: "r",
        type: "richText",
        label: "R",
        richText: { editor: "wysiwyg", toolbar: ["bold", "unknown" as never, "bold"], maxLength: 120.9 },
      }),
    ).toEqual({ editor: "wysiwyg", toolbar: ["bold"], maxLength: 120, sanitize: true });
  });

  it("converts rich-text HTML to readable summary text without scripts", () => {
    const text = htmlToSummaryText(
      "<h3>Heading</h3><p>First &amp; <strong>best</strong></p><ul><li>One</li><li>Two</li></ul><script>evil()</script>",
    );
    expect(text).toContain("Heading");
    expect(text).toContain("First & best");
    expect(text).toContain("- One");
    expect(text).toContain("- Two");
    expect(text).not.toContain("evil");
    expect(text).not.toContain("<");
    expect(htmlToSummaryText("plain\ntext")).toBe("plain\ntext");
  });
});

describe("printable PDF and HTML summary templates", () => {
  it("reads templates from metadata.extensions.pdfSummary or documents.summaryPdf", () => {
    expect(getPdfSummaryTemplate(formWithTemplate({ title: "Custom" }))).toEqual({ title: "Custom" });
    const alternate: FormDefinition = {
      ...formWithTemplate(undefined),
      metadata: { extensions: { documents: { summaryPdf: { intro: "From documents" } } } },
    };
    expect(getPdfSummaryTemplate(alternate)).toEqual({ intro: "From documents" });
    expect(getPdfSummaryTemplate(null)).toBeUndefined();
  });

  it("builds the default summary PDF when no template is configured", () => {
    const result = buildCrownPdfSummary({
      formTitle: "Blue Badge application",
      reference: "REF/2026 (A)",
      submittedAt: "2026-12-24T10:00:00.000Z",
      rows: [{ label: "Name", value: "Ada Lovelace" }],
      payloadHash: "abc123",
    });
    expect(result.templateApplied).toBe(false);
    expect(result.title).toBe("Blue Badge application - submission summary");
    expect(result.filename).toBe("crownforms-REF-2026-A.pdf");
    expect(result.text).toContain("Form: Blue Badge application");
    expect(result.text).toContain("Reference: REF/2026 (A)");
    expect(result.text).toContain("Submitted: 2026-12-24T10:00:00.000Z");
    expect(result.text).toContain("Name: Ada Lovelace");
    expect(result.text).toContain("Payload SHA-256: abc123");
    const decoded = new TextDecoder().decode(result.bytes);
    expect(decoded.startsWith("%PDF-1.4")).toBe(true);
    expect(decoded).toContain("Blue Badge application - submission summary");
    expect(decoded).toContain("Ada Lovelace");
  });

  it("renders configured fields, placeholders, formats, HTML stripping and footer", () => {
    const form = formWithTemplate({
      title: "{{formTitle}} summary for {{field:fullName}}",
      subtitle: "Reference {{reference}}",
      intro: "Submitted {{submittedAt}}",
      dateFormat: "uk",
      fields: [
        { key: "fullName", label: "Applicant" },
        { key: "subscribed", format: "yesno" },
        { key: "dob", label: "Birth date", format: "date" },
        { key: "location", format: "map" },
        { key: "notes", format: "html" },
      ],
      footer: "Custom footer {{year}} ({{payloadHash}})",
      generatedAt: "2026-12-24T12:00:00.000Z",
    });
    const result = buildCrownPdfSummary({
      definition: form,
      formTitle: "Blue Badge application",
      reference: "REF-1",
      submittedAt: "2026-12-24T10:00:00.000Z",
      rows: ROWS,
      payloadHash: "hash99",
    });
    expect(result.templateApplied).toBe(true);
    expect(result.title).toBe("Blue Badge application summary for Ada Lovelace");
    expect(result.text).toContain("Reference REF-1");
    expect(result.text).toContain("Submitted: 24/12/2026 10:00 UTC");
    expect(result.text).toContain("Applicant: Ada Lovelace");
    expect(result.text).toContain("Subscribed: Yes");
    expect(result.text).toContain("Birth date: 15/01/2020");
    expect(result.text).toContain("Location: 53, -2");
    expect(result.text).toContain("Notes: Line one bold");
    expect(result.text).toContain("- One");
    expect(result.text).toContain("- Two");
    expect(result.text).not.toContain("<strong>");
    expect(result.text).not.toContain("evil");
    expect(result.text).not.toContain("do-not-print");
    expect(result.text).not.toContain("ada@example.gov.uk");
    expect(result.text).toContain("Custom footer 2026 (hash99)");
    expect(result.text).not.toContain("Payload SHA-256: hash99");
    const decoded = new TextDecoder().decode(result.bytes);
    expect(decoded).toContain("Blue Badge application summary for Ada Lovelace");
    expect(decoded).toContain("Custom footer 2026 \\(hash99\\)");
  });

  it("supports excludes, section groupings, blank fields, footers and evidence hash options", () => {
    const form = formWithTemplate({
      excludeFields: ["email"],
      groupBySection: true,
      includeEvidenceHash: false,
    });
    const grouped = buildCrownPdfSummary({
      definition: form,
      formTitle: "Blue Badge application",
      reference: "REF-2",
      rows: ROWS,
      payloadHash: "secret-hash",
    });
    expect(grouped.text).toContain("About you");
    expect(grouped.text).toContain("Contact");
    expect(grouped.text).toContain("Full name: Ada Lovelace");
    expect(grouped.text).not.toContain("Email: ada@example.gov.uk");
    expect(grouped.text).toContain("Secret: do-not-print");
    expect(grouped.text).not.toContain("Payload SHA-256");

    const rowFormatSectionsForm = formWithTemplate({
      showFormTitle: false,
      fields: [
        { key: "consent", label: "Consent given", format: "yesno" },
        { key: "missingField", label: "Missing field" },
      ],
      includeBlank: true,
      footer: "",
    });
    const rowFormatSections = buildCrownPdfSummary({
      definition: rowFormatSectionsForm,
      formTitle: "Blue Badge application",
      rows: [
        { key: "consent", label: "Consent", value: "true" },
        { key: "ignored", label: "Ignored", value: "not-selected" },
      ],
      payloadHash: "ignored",
    });
    expect(rowFormatSections.text).toContain("Consent given: Yes");
    expect(rowFormatSections.text).toContain("Missing field: (blank)");
    expect(rowFormatSections.text).not.toContain("Ignored");
    expect(rowFormatSections.text).not.toContain("Form: Blue Badge application");
    expect(rowFormatSections.text).not.toContain("Payload SHA-256");

    const sectionsForm = formWithTemplate({
      sections: [
        { heading: "Your details", text: "Please check your answers.", fields: ["fullName", "email"] },
        { heading: "Consent", fields: ["consent"] },
      ],
      footer: "",
    });
    const sectioned = buildCrownPdfSummary({
      definition: sectionsForm,
      formTitle: "Blue Badge application",
      rows: [
        { key: "fullName", label: "Full name", value: "Ada Lovelace" },
        { key: "email", label: "Email", value: "ada@example.gov.uk" },
        { key: "consent", label: "Consent", value: "true" },
        { key: "extra", label: "Extra", value: "Appended after sections" },
      ],
      payloadHash: "ignored",
    });
    expect(sectioned.text).toContain("Your details");
    expect(sectioned.text).toContain("Please check your answers.");
    expect(sectioned.text).toContain("Full name: Ada Lovelace");
    expect(sectioned.text).toContain("Email: ada@example.gov.uk");
    expect(sectioned.text).toContain("Consent");
    expect(sectioned.text).toContain("Consent: true");
    expect(sectioned.text).toContain("Extra: Appended after sections");
    expect(sectioned.text).not.toContain("Payload SHA-256");
    expect(sectioned.text.indexOf("Your details")).toBeLessThan(sectioned.text.indexOf("Full name: Ada Lovelace"));
    expect(sectioned.text.indexOf("Full name: Ada Lovelace")).toBeLessThan(sectioned.text.indexOf("Consent"));
    expect(sectioned.text.indexOf("Email: ada@example.gov.uk")).toBeLessThan(sectioned.text.indexOf("Consent"));
    expect(sectioned.text.indexOf("Consent")).toBeLessThan(sectioned.text.indexOf("Extra: Appended after sections"));

    const hashIncluded = buildCrownPdfSummary({
      definition: formWithTemplate({ includeEvidenceHash: true }),
      formTitle: "Blue Badge application",
      rows: [{ key: "fullName", label: "Full name", value: "Ada" }],
      payloadHash: "hash-abc",
    });
    expect(hashIncluded.text).toContain("Payload SHA-256: hash-abc");
  });

  it("builds a printable, escaped HTML summary using the same template", () => {
    const form = formWithTemplate({
      title: "{{formTitle}} summary",
      subtitle: "Reference {{reference}}",
      intro: "Please check your details.",
      sections: [
        { heading: "Your details", fields: ["fullName", "notes"] },
        { heading: "Contact", fields: ["email"] },
      ],
      footer: "Printed for {{reference}}",
    });
    const result = buildSubmissionSummaryHtml({
      definition: form,
      formTitle: "Blue Badge application",
      reference: "REF<3>",
      submittedAt: "2026-12-24T10:00:00.000Z",
      rows: [
        { key: "fullName", label: "Full name", value: "Ada <script>alert(1)</script>" },
        { key: "email", label: "Email", value: "ada@example.gov.uk" },
        { key: "notes", label: "Notes", value: "<b>Bold</b> text" },
      ],
      payloadHash: "hash",
    });
    expect(result.filename).toBe("crownforms-REF-3.html");
    expect(result.templateApplied).toBe(true);
    expect(result.title).toBe("Blue Badge application summary");
    expect(result.html).toContain("<!doctype html>");
    expect(result.html).toContain("@media print");
    expect(result.html).toContain("<h2>Your details</h2>");
    expect(result.html).toContain("<h2>Contact</h2>");
    expect(result.html).toContain("Please check your details.");
    expect(result.html).toContain("Reference: REF&lt;3&gt;");
    expect(result.html).toContain("<dt>Full name</dt><dd>Ada</dd>");
    expect(result.html).not.toContain("<script>alert(1)</script>");
    expect(result.html).not.toContain("&lt;script");
    expect(result.html).toContain("Notes");
    expect(result.html).toContain("Bold text");
    expect(result.html).not.toContain("<b>Bold</b>");
    expect(result.html).toContain("Printed for REF&lt;3&gt;");
  });
});
