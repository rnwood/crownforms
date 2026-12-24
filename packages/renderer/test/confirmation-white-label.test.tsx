import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  buildThemeContext,
  createFormAuthorityClient,
  resolveTheme,
  type FormDefinition,
} from "@crownforms/core";
import {
  FormAuthorityService,
  MemoryFormAuthorityStore,
  createFormAuthorityFetchHandler,
} from "@crownforms/server";
import { FormRenderer, ServerFormRenderer, WhiteLabelFormRenderer } from "../src";

function confirmationForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "confirm-custom",
    name: "confirm-custom",
    title: "Blue Badge application",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [{ key: "name", type: "text", label: "Your name", required: true }],
      },
    ],
    submission: {
      confirmationPage: {
        title: "Thanks, {{field:name}}",
        referenceLabel: "Your application reference",
        panelStyle: "plain",
        message: "We received your application {{reference}}.",
        body: "<p>Keep this safe.</p><script>window.evil = 1</script>",
        sections: [
          {
            heading: "What you told us",
            content: "Name: {{field:name}}",
            items: ["Reference {{reference}}", "Next: {{reference}}"],
          },
        ],
        nextSteps: ["Wait for a decision."],
        nextStepsHeading: "Next steps",
        actions: [
          { label: "Visit guidance", href: "https://example.gov.uk/guidance", appearance: "primary" },
          { label: "Back to start", action: "backToStart", appearance: "secondary" },
          { label: "Unsafe link", href: "javascript:alert(1)" },
        ],
        showSubmittedAt: true,
        submittedAtLabel: "Submitted at",
        footer: "Keep {{reference}} for your records.",
      },
    },
  };
}

function whiteLabelTheme(form: FormDefinition) {
  return resolveTheme(
    {
      name: "Acme white label",
      tokens: {
        colors: {
          brand: "#0f766e",
          brandDark: "#115e59",
          buttonBackground: "#0f766e",
          headerBackground: "#0f172a",
          headerText: "#ffffff",
          footerBackground: "#f1f5f9",
        },
        appearance: { rendererStyle: "white-label", headerStyle: "plain", showPhaseBanner: false },
      },
      text: {
        organisationName: "Acme Council",
        serviceName: "{{serviceName}}",
        footerText: "Acme digital services",
      },
    },
    buildThemeContext({ form }),
  );
}

describe("custom confirmation page templates", () => {
  it("renders configured confirmation copy, sections, next steps, safe actions and footer in FormRenderer", async () => {
    const user = userEvent.setup();
    const onBackToStart = vi.fn();
    const onSubmit = vi.fn(async () => ({ reference: "REF-9", message: "Server accepted." }));
    render(
      <FormRenderer
        form={confirmationForm()}
        chrome={false}
        onSubmit={onSubmit}
        onBackToStart={onBackToStart}
        showSummary={false}
      />,
    );
    await user.type(screen.getByLabelText("Your name"), "Ada");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Thanks, Ada" })).toBeInTheDocument());
    expect(screen.getByTestId("confirmation-page")).toHaveAttribute("data-confirmation-template", "true");
    expect(screen.getByTestId("confirmation-panel")).toHaveClass("cf-confirmation-panel--plain");
    expect(screen.getByText("Your application reference")).toBeInTheDocument();
    expect(screen.getByText("REF-9")).toBeInTheDocument();
    expect(screen.getByText("We received your application REF-9.")).toBeInTheDocument();
    expect(screen.getByText("Server accepted.")).toBeInTheDocument();
    const body = document.querySelector(".cf-confirmation-body") as HTMLElement;
    expect(body.innerHTML).toContain("Keep this safe.");
    expect(body.innerHTML).not.toContain("<script");
    expect(screen.getByRole("heading", { level: 2, name: "What you told us" })).toBeInTheDocument();
    expect(screen.getByText("Name: Ada")).toBeInTheDocument();
    expect(screen.getByText("Reference REF-9")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Next steps" })).toBeInTheDocument();
    expect(screen.getByText("Wait for a decision.")).toBeInTheDocument();
    expect(screen.getByText(/Submitted at:/)).toBeInTheDocument();
    expect(screen.getByText("Keep REF-9 for your records.")).toBeInTheDocument();

    const guidance = screen.getByRole("link", { name: "Visit guidance" });
    expect(guidance).toHaveAttribute("href", "https://example.gov.uk/guidance");
    expect(guidance).toHaveClass("govuk-button");
    expect(screen.queryByRole("link", { name: "Unsafe link" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "Back to start" }));
    expect(onBackToStart).toHaveBeenCalledTimes(1);
  });

  it("renders server confirmation templates with case details in a white-label shell", async () => {
    const user = userEvent.setup();
    const definition: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "server-confirm",
      name: "server-confirm",
      title: "Server confirmation service",
      sections: [
        {
          id: "details",
          title: "Details",
          fields: [{ key: "name", type: "text", label: "Your name", required: true }],
        },
      ],
      flow: {
        start: "step-details",
        stages: [
          { id: "step-details", title: "Details", type: "form", sectionId: "details", next: "done" },
          { id: "done", title: "Done", type: "confirmation" },
        ],
      },
      submission: {
        confirmationPage: {
          title: "Request received, {{field:name}}",
          referenceLabel: "Case application reference",
          panelStyle: "plain",
          message: "We have your details.",
          body: "Keep reference {{reference}} safe.",
          showSubmittedAt: true,
          submittedAtLabel: "Submitted at",
          actions: [
            { label: "Check progress", href: "{{caseStatusUrl}}", appearance: "primary" },
            { label: "Return home", action: "backToStart" },
          ],
          footer: "Use {{reference}} when contacting us.",
        },
      },
    };
    const onSubmit = vi.fn(async () => ({
      reference: "REF-9",
      message: "Saved on the server.",
      caseReference: "CASE-ABCDEFGH",
      caseStatus: "received",
      caseStatusUrl: "/case-status",
    }));
    const service = new FormAuthorityService({
      store: new MemoryFormAuthorityStore(),
      now: () => new Date("2026-12-22T12:00:00.000Z"),
      onSubmit,
    });
    const handler = createFormAuthorityFetchHandler(service, {
      principal: (request) => ({ id: request.headers.get("x-user") ?? "" }),
    });
    const fetchImpl: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set("x-user", "alice");
      return handler.fetch(
        new Request(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url, {
          method: init?.method,
          headers,
          ...(init?.body !== undefined ? { body: init.body } : {}),
        }),
      );
    };
    const client = createFormAuthorityClient({ baseUrl: "https://api.test", fetch: fetchImpl });
    await service.publishForm(definition, { version: "v1" });
    const publicDefinition = await service.getPublicDefinition("server-confirm");
    expect(publicDefinition.definition.submission?.confirmationPage).toMatchObject({
      title: "Request received, {{field:name}}",
      panelStyle: "plain",
    });
    const theme = whiteLabelTheme(definition);
    const onBackToStart = vi.fn();
    const { container } = render(
      <ServerFormRenderer
        client={client}
        formId="server-confirm"
        theme={theme}
        onBackToStart={onBackToStart}
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1, name: "Details" })).toBeInTheDocument(),
    );
    expect(container.querySelector(".cf-wl")).not.toBeNull();
    expect(container.querySelector(".govuk-header")).toBeNull();
    expect(container.querySelector(".govuk-phase-banner")).toBeNull();
    expect(screen.getByText("Acme Council")).toBeInTheDocument();
    expect(screen.getByText("Acme digital services")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Your name"), "Ada");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1, name: "Check your answers" })).toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1, name: "Request received, Ada" })).toBeInTheDocument(),
    );
    expect(screen.getByTestId("confirmation-panel")).toHaveClass("cf-wl__panel", "cf-wl__panel--plain");
    expect(screen.getByText("Case application reference")).toBeInTheDocument();
    expect(screen.getByText("REF-9")).toBeInTheDocument();
    expect(screen.getByText(/Your case reference is/).textContent).toContain("CASE-ABCDEFGH");
    expect(screen.getByRole("link", { name: "Track your case" })).toHaveAttribute("href", "/case-status");
    expect(screen.getByText("Saved on the server.")).toBeInTheDocument();
    expect(screen.getByText("Keep reference REF-9 safe.")).toBeInTheDocument();
    expect(screen.getByText(/Submitted at: 2026-12-22/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Check progress" })).toHaveAttribute("href", "/case-status");
    expect(screen.getByText("Use REF-9 when contacting us.")).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "Return home" }));
    expect(onBackToStart).toHaveBeenCalledTimes(1);
  });
});

describe("optional non-GDS / white-label renderer", () => {
  it("renders the neutral shell from theme tokens and keeps the GDS default unchanged", async () => {
    const user = userEvent.setup();
    const form: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "white-label-form",
      name: "white-label-form",
      title: "Acme permit service",
      sections: [
        {
          id: "details",
          title: "Details",
          fields: [{ key: "name", type: "text", label: "Your name", required: true }],
        },
      ],
      submission: { message: "Thanks for applying." },
    };
    const theme = whiteLabelTheme(form);
    const { container, unmount } = render(
      <WhiteLabelFormRenderer
        form={form}
        theme={theme}
        showSummary={false}
        onSubmit={async () => ({ reference: "ACME-1" })}
      />,
    );
    expect(container.querySelector(".cf-wl")).not.toBeNull();
    expect(container.querySelector('[data-renderer="white-label"]')).not.toBeNull();
    expect(container.querySelector(".cf-wl__header")).toHaveClass("cf-wl__header--plain");
    expect(container.querySelector(".govuk-header")).toBeNull();
    expect(container.querySelector(".govuk-footer")).toBeNull();
    expect(container.querySelector(".govuk-phase-banner")).toBeNull();
    expect(screen.getByText("Acme Council")).toBeInTheDocument();
    expect(screen.getByText("Acme permit service")).toBeInTheDocument();
    expect(screen.getByText("Acme digital services")).toBeInTheDocument();
    expect(container.querySelector("style")?.textContent).toContain(".cf-wl__panel");
    expect(container.querySelector("style")?.textContent).toContain("--cf-color-brand: #0f766e");

    await user.type(screen.getByLabelText("Your name"), "Ada");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1, name: "Application complete" })).toBeInTheDocument(),
    );
    expect(screen.getByTestId("confirmation-panel")).toHaveClass("cf-wl__panel");
    expect(container.querySelector(".govuk-panel--confirmation")).toBeNull();
    unmount();

    const gds = render(<FormRenderer form={form} chrome={true} />);
    expect(gds.container.querySelector(".govuk-header")).not.toBeNull();
    expect(gds.container.querySelector(".cf-wl")).toBeNull();
  });
});
