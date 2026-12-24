import { describe, expect, it } from "vitest";
import {
  convertToForm,
  exportToAchieveTreeWithIssues,
  getConfirmationPageTemplate,
  isSafeConfirmationHref,
  normaliseTheme,
  renderThemeCss,
  resolveConfirmationPage,
  type FormDefinition,
} from "../src";

function baseForm(overrides: Partial<FormDefinition> = {}): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "confirm-form",
    name: "confirm-form",
    title: "Blue Badge application",
    sections: [],
    ...overrides,
  };
}

describe("confirmation page templates", () => {
  it("resolves the default GDS confirmation page from form and server messages", () => {
    const form = baseForm({
      submission: { message: "Thanks {{0}} - {{1}} on {{5}} (#HIDDENUNQFORMREFNO#)." },
    });
    const page = resolveConfirmationPage(form, {
      reference: "REF-42",
      submittedAt: "2026-12-24T10:00:00.000Z",
      message: "Server accepted your answers.",
    });
    expect(page).toMatchObject({
      title: "Application complete",
      referenceLabel: "Your reference number",
      showReference: true,
      panelStyle: "confirmation",
      reference: "REF-42",
      templateApplied: false,
      showCaseDetails: true,
      showSubmittedAt: false,
    });
    expect(page.messages).toEqual([
      "Thanks REF-42 - Blue Badge application on 2026-12-24 (REF-42).",
      "Server accepted your answers.",
    ]);
    expect(page.sections).toEqual([]);
    expect(page.actions).toEqual([]);
    expect(page.body).toBeUndefined();
    expect(page.footer).toBeUndefined();

    // Server context first when requested (used by ServerFormRenderer defaults).
    const contextFirst = resolveConfirmationPage(form, {
      reference: "REF-42",
      submittedAt: "2026-12-24T10:00:00.000Z",
      message: "Server accepted your answers.",
      messagePriority: "context",
    });
    expect(contextFirst.messages[0]).toBe("Server accepted your answers.");

    const bare = resolveConfirmationPage(baseForm(), { reference: "REF-1" });
    expect(bare.messages).toEqual([]);
    expect(bare.referenceLabel).toBe("Your reference number");
  });

  it("resolves custom templates with placeholders, sections, actions, case details and footers", () => {
    const form = baseForm({
      submission: {
        message: "Fallback form message",
        confirmationPage: {
          title: "Thanks, {{field:fullName}}",
          referenceLabel: "Your application reference",
          panelStyle: "plain",
          message: "We received {{reference}} for {{formTitle}} on {{date}}.",
          body: "<p>Keep this safe.</p><script>alert(1)</script>",
          sections: [
            { heading: "What you told us", content: "Name: {{field:fullName}}", items: ["Reference {{reference}}", "Urgent: {{field:urgent}}"] },
            { heading: "", items: ["  ", "Second item {{year}}"] },
            { heading: "", content: "", items: [] },
          ],
          nextSteps: ["Wait for a decision.", "  ", "Email {{field:email}}"],
          nextStepsHeading: "What to do next",
          actions: [
            { label: "Visit guidance", href: "https://example.gov.uk/guidance?ref={{reference}}", appearance: "primary" },
            { label: "Return home", action: "backToStart", appearance: "secondary" },
            { label: "Unsafe", href: "javascript:alert(1)" },
            { label: "Relative", href: "/status/{{reference}}" },
            { label: "Mail", href: "mailto:team@example.gov.uk" },
            { label: "", href: "https://ignored.example" },
          ],
          showSubmittedAt: true,
          submittedAtLabel: "Received at",
          footer: "Keep {{reference}} for your records ({{year}}).",
          showCaseDetails: true,
        },
      },
    });
    expect(getConfirmationPageTemplate(form)?.title).toBe("Thanks, {{field:fullName}}");
    const page = resolveConfirmationPage(form, {
      reference: "REF-7",
      submittedAt: "2026-12-24T10:00:00.000Z",
      message: "Server message",
      caseReference: "CASE-ABCDEFGH",
      caseStatus: "in_progress",
      caseStatusUrl: "/case-status",
      values: { fullName: "Ada Lovelace", urgent: true, email: "ada@example.gov.uk" },
    });
    expect(page).toMatchObject({
      title: "Thanks, Ada Lovelace",
      referenceLabel: "Your application reference",
      panelStyle: "plain",
      reference: "REF-7",
      templateApplied: true,
      nextStepsHeading: "What to do next",
      showSubmittedAt: true,
      submittedAtLabel: "Received at",
      caseReference: "CASE-ABCDEFGH",
      caseStatus: "in_progress",
      caseStatusLabel: "In progress",
      caseStatusUrl: "/case-status",
      footer: "Keep REF-7 for your records (2026).",
    });
    expect(page.messages).toEqual([
      "We received REF-7 for Blue Badge application on 2026-12-24.",
      "Fallback form message",
      "Server message",
    ]);
    expect(page.body).toBe("<p>Keep this safe.</p><script>alert(1)</script>");
    expect(page.sections).toEqual([
      {
        heading: "What you told us",
        body: "Name: Ada Lovelace",
        items: ["Reference REF-7", "Urgent: Yes"],
      },
      { items: ["Second item 2026"] },
    ]);
    expect(page.nextSteps).toEqual(["Wait for a decision.", "Email ada@example.gov.uk"]);
    expect(page.actions).toEqual([
      { label: "Visit guidance", href: "https://example.gov.uk/guidance?ref=REF-7", action: "link", appearance: "primary" },
      { label: "Return home", action: "backToStart", appearance: "secondary" },
      { label: "Relative", href: "/status/REF-7", action: "link", appearance: "link" },
      { label: "Mail", href: "mailto:team@example.gov.uk", action: "link", appearance: "link" },
    ]);
  });

  it("supports disabling panel/reference/case details and reading templates from extensions", () => {
    const form = baseForm({
      metadata: {
        extensions: {
          confirmationPage: {
            title: "All done",
            showReference: false,
            panelStyle: "none",
            showCaseDetails: false,
            showCaseStatus: false,
            message: "Template message",
          },
        },
      },
    });
    expect(getConfirmationPageTemplate(form)?.title).toBe("All done");
    const page = resolveConfirmationPage(form, {
      reference: "REF-9",
      message: "Server message",
      caseReference: "CASE-1",
      caseStatus: "received",
      caseStatusUrl: "javascript:alert(1)",
      extra: { teamName: "Blue Badge team" },
    });
    expect(page).toMatchObject({
      title: "All done",
      showReference: false,
      panelStyle: "none",
      showCaseDetails: false,
      templateApplied: true,
    });
    expect(page.caseStatusUrl).toBeUndefined();
    expect(page.messages).toEqual(["Template message", "Server message"]);

    const inline = resolveConfirmationPage(baseForm(), {
      reference: "REF-1",
      caseReference: "CASE-2",
      caseStatusUrl: "https://example.gov.uk/case-status",
      values: {},
    });
    expect(inline.caseReference).toBe("CASE-2");
    expect(inline.caseStatusUrl).toBe("https://example.gov.uk/case-status");
    expect(getConfirmationPageTemplate(null)).toBeUndefined();
  });

  it("round-trips confirmation page templates through Service Designer export and re-import", () => {
    const form = baseForm({
      sections: [
        {
          id: "details",
          title: "Details",
          fields: [{ key: "name", type: "text", label: "Your name" }],
        },
      ],
      submission: {
        message: "Thanks",
        confirmationPage: {
          title: "Thanks, {{field:name}}",
          panelStyle: "plain",
          nextSteps: ["Wait for a decision."],
          actions: [{ label: "Home", href: "/" }],
        },
      },
    });
    const exported = exportToAchieveTreeWithIssues(form);
    expect(exported.tree.root.props.crownFormsConfirmationPage).toEqual(form.submission?.confirmationPage);
    const roundTripped = convertToForm(JSON.parse(JSON.stringify(exported.tree)) as unknown);
    expect(roundTripped.form.submission?.confirmationPage).toEqual(form.submission?.confirmationPage);
    expect(roundTripped.form.submission?.message).toBe("Thanks");
  });

  it("validates safe confirmation action URLs", () => {
    expect(isSafeConfirmationHref("https://example.gov.uk")).toBe(true);
    expect(isSafeConfirmationHref("http://example.gov.uk")).toBe(true);
    expect(isSafeConfirmationHref("/case-status")).toBe(true);
    expect(isSafeConfirmationHref("#top")).toBe(true);
    expect(isSafeConfirmationHref("mailto:team@example.gov.uk")).toBe(true);
    expect(isSafeConfirmationHref("javascript:alert(1)")).toBe(false);
    expect(isSafeConfirmationHref("//evil.example")).toBe(false);
    expect(isSafeConfirmationHref("data:text/html,hi")).toBe(false);
    expect(isSafeConfirmationHref("")).toBe(false);
  });
});

describe("white-label renderer theme option", () => {
  it("normalises rendererStyle on themes and emits white-label scoped CSS", () => {
    const defaultTheme = normaliseTheme({});
    expect(defaultTheme.tokens.appearance.rendererStyle).toBe("gds");
    const white = normaliseTheme({
      name: "Acme",
      tokens: {
        colors: { brand: "#0f766e", buttonBackground: "#0f766e" },
        appearance: { rendererStyle: "white-label", headerStyle: "plain", showPhaseBanner: false, logoUrl: "https://example.test/logo.png" },
      },
      text: { organisationName: "Acme Council", footerText: "Acme digital services" },
    });
    expect(white.tokens.appearance).toMatchObject({
      rendererStyle: "white-label",
      headerStyle: "plain",
      showPhaseBanner: false,
      logoUrl: "https://example.test/logo.png",
    });
    const css = renderThemeCss(white);
    expect(css).toContain("--cf-color-brand: #0f766e");
    expect(css).toContain(".cf-wl {");
    expect(css).toContain(".cf-wl__header");
    expect(css).toContain(".cf-wl .govuk-button");
    expect(css).toContain(".cf-wl__panel");
    const invalid = normaliseTheme({ tokens: { appearance: { rendererStyle: "other" } } });
    expect(invalid.tokens.appearance.rendererStyle).toBe("gds");
  });
});
