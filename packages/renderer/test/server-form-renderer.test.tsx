import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createFormAuthorityClient, type FormDefinition } from "@crownforms/core";
import {
  FormAuthorityService,
  MemoryFormAuthorityStore,
  createFormAuthorityFetchHandler,
} from "@crownforms/server";
import { ServerFormRenderer } from "../src";

const definition: FormDefinition = {
  format: "crownforms/form",
  version: "1.0",
  id: "server-form",
  name: "server-form",
  title: "Server authoritative form",
  sections: [
    {
      id: "details",
      title: "Details",
      fields: [
        {
          key: "intro",
          type: "static",
          label: "Intro",
          content: '<p>Read <strong>this</strong> first.</p><script>window.evil = 1</script>',
        },
        { key: "name", type: "text", label: "Your name", required: true },
        { key: "greeting", type: "calculated", label: "Greeting", formula: 'concat("Hello ", name)' },
      ],
    },
  ],
  flow: {
    start: "step-details",
    stages: [
      { id: "step-details", title: "Details", type: "form", sectionId: "details", next: "done" },
      { id: "done", title: "Done", type: "confirmation" },
    ],
  },
};

function createTestStack() {
  const onSubmit = vi.fn(async () => ({ reference: "REF-9", message: "Saved on the server." }));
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
  return { service, client, onSubmit, fetchImpl };
}

describe("ServerFormRenderer", () => {
  it("renders authoritative view state and submits through the backend API", async () => {
    const user = userEvent.setup();
    const { service, client, onSubmit } = createTestStack();
    await service.publishForm(definition, { version: "v1" });

    const { container } = render(<ServerFormRenderer client={client} formId="server-form" chrome={false} />);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Details" })).toBeInTheDocument());
    const intro = container.querySelector('[data-server-field-key="intro"]') as HTMLElement;
    expect(intro.querySelector("strong")?.textContent).toBe("this");
    expect(intro.innerHTML).not.toContain("<script");
    expect(intro.textContent).not.toContain("<p>");
    expect(screen.getByLabelText("Your name")).toHaveValue("");
    expect(screen.getByLabelText("Greeting")).toHaveValue("Hello ");

    // Validation happens on the server; the error comes back in the authoritative view.
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getAllByText("Enter Your name").length).toBeGreaterThanOrEqual(1));
    expect(screen.getByLabelText("Your name")).toHaveClass("govuk-input--error");

    // Input changes round-trip through the server; calculated values update server-side.
    await user.type(screen.getByLabelText("Your name"), "Ada");
    await waitFor(() => expect(screen.getByLabelText("Greeting")).toHaveValue("Hello Ada"));
    expect(screen.queryByText("Enter Your name")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Check your answers" })).toBeInTheDocument());
    expect(screen.getByText("Ada")).toBeInTheDocument();
    expect(screen.getByText("Hello Ada")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Application complete" })).toBeInTheDocument());
    expect(screen.getByText("REF-9")).toBeInTheDocument();
    expect(screen.getByText("Saved on the server.")).toBeInTheDocument();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("shows the coordinate hint and input mode for map fallback fields", async () => {
    const mapDefinition: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "map-form",
      name: "map-form",
      title: "Map form",
      sections: [
        {
          id: "details",
          title: "Details",
          fields: [{ key: "location", type: "map", label: "Location" }],
        },
      ],
      flow: {
        start: "step-details",
        stages: [
          { id: "step-details", title: "Details", type: "form", sectionId: "details", next: "done" },
          { id: "done", title: "Done", type: "confirmation" },
        ],
      },
    };
    const { service, client } = createTestStack();
    await service.publishForm(mapDefinition, { version: "v1" });
    render(<ServerFormRenderer client={client} formId="map-form" chrome={false} />);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Details" })).toBeInTheDocument());
    const input = screen.getByLabelText("Location");
    expect(input).toHaveAttribute("placeholder", "latitude, longitude");
    expect(input).toHaveAttribute("inputmode", "text");
    const hint = screen.getByText("Enter coordinates as latitude, longitude (for example 53.0, -2.0).");
    expect(hint).toHaveClass("govuk-hint");
    expect(input.getAttribute("aria-describedby")).toContain(hint.getAttribute("id"));
  });

  it("runs lookup triggers, rich result mapping and manual load buttons against the authoritative backend", async () => {
    const user = userEvent.setup();
    const lookupAdapter = vi.fn(
      async ({
        lookup,
        inputs,
      }: {
        lookup: { source?: string };
        inputs?: Record<string, unknown>;
        field: { key: string };
      }) => {
      if (lookup.source === "offices" && inputs?.code === "BS1") {
        return [
          {
            label: "Bristol Office",
            value: "BRI",
            fields: { code: "BRI-001", region: "South West" },
          },
        ];
      }
      return [];
    });
    const service = new FormAuthorityService({
      store: new MemoryFormAuthorityStore(),
      now: () => new Date("2026-12-22T12:00:00.000Z"),
      lookupAdapter,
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
    const lookupDefinition: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "lookup-form",
      name: "lookup-form",
      title: "Lookup form",
      sections: [
        {
          id: "details",
          title: "Details",
          fields: [
            { key: "postcode", type: "text", label: "Postcode" },
            {
              key: "office",
              type: "select",
              label: "Office",
              lookup: {
                source: "offices",
                trigger: "onChange",
                inputs: { code: "postcode" },
                inputModes: { code: "expression" },
                resultMapping: { officeRef: "code" },
                noResultsMessage: "No matching offices",
              },
              options: [],
            },
            { key: "officeRef", type: "text", label: "Office reference" },
            {
              key: "manualOffice",
              type: "select",
              label: "Manual office",
              lookup: { source: "offices", trigger: "manual" },
              options: [],
            },
          ],
        },
      ],
    };
    await service.publishForm(lookupDefinition, { version: "v1" });
    render(<ServerFormRenderer client={client} formId="lookup-form" chrome={false} />);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Details" })).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText("No matching offices")).toBeInTheDocument());
    // The manual lookup only runs when its button is pressed.
    const lookupCallsBeforeManual = lookupAdapter.mock.calls.length;
    expect(lookupAdapter.mock.calls.every(([request]) => request.field.key !== "manualOffice")).toBe(true);
    await user.click(screen.getByRole("button", { name: "Load choices" }));
    await waitFor(() => expect(lookupAdapter.mock.calls.length).toBeGreaterThan(lookupCallsBeforeManual));

    await user.type(screen.getByLabelText("Postcode"), "BS1");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Office" })).toContainElement(
      screen.getByRole("option", { name: "Bristol Office" }),
    ));
    expect(lookupAdapter.mock.calls.some(([request]) => request.inputs?.code === "BS1")).toBe(true);
    await user.selectOptions(screen.getByLabelText("Office"), "BRI");
    await waitFor(() => expect(screen.getByLabelText("Office reference")).toHaveValue("BRI-001"));
  });

  it("resumes an existing server session and exposes the public definition without rules", async () => {
    const { service, client } = createTestStack();
    await service.publishForm(definition, { version: "v1" });
    const created = await client.createSession("server-form");
    expect(JSON.stringify(created.definition)).not.toContain("requiredWhen");
    expect(JSON.stringify(created.definition)).not.toContain("formula");

    render(<ServerFormRenderer client={client} sessionId={created.view.sessionId} chrome={false} />);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Details" })).toBeInTheDocument());
    expect(screen.getByLabelText("Greeting")).toHaveValue("Hello ");
  });
});
