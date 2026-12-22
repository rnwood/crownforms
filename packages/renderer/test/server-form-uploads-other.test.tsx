import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createFormAuthorityClient, type FormDefinition, type FormFileValue } from "@crownforms/core";
import {
  FormAuthorityService,
  MemoryFormAuthorityStore,
  createFormAuthorityFetchHandler,
} from "@crownforms/server";
import { ServerFormRenderer } from "../src";
import type { FormUploadsAdapter } from "../src/form/types";

function createTestStack() {
  const onSubmit = vi.fn(async () => ({ reference: "UPL-1", message: "Uploaded." }));
  const service = new FormAuthorityService({
    store: new MemoryFormAuthorityStore(),
    uploads: { maxBytes: 32 },
    now: () => new Date("2026-12-22T12:00:00.000Z"),
    onSubmit,
  });
  const handler = createFormAuthorityFetchHandler(service, {
    principal: (request) => ({ id: request.headers.get("x-user") ?? "alice" }),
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
  const uploads: FormUploadsAdapter = {
    maxBytes: 32,
    async upload(file: File): Promise<FormFileValue> {
      // jsdom's File.arrayBuffer is unavailable in this Vitest environment; the
      // host test covers real multipart FormData while this asserts the renderer
      // adapter -> HTTP endpoint -> server session round-trip.
      const response = await fetchImpl("https://api.test/v1/uploads", {
        method: "POST",
        headers: {
          "x-file-name": encodeURIComponent(file.name),
          "x-file-type": file.type || "application/octet-stream",
        },
        body: new Uint8Array(file.size),
      });
      if (!response.ok) throw new Error((await response.json()).error.message);
      return (await response.json()) as FormFileValue;
    },
    async remove(file: FormFileValue): Promise<void> {
      await fetchImpl(`https://api.test/v1/uploads/${encodeURIComponent(file.id)}`, { method: "DELETE" });
    },
  };
  const client = createFormAuthorityClient({ baseUrl: "https://api.test", fetch: fetchImpl });
  return { service, client, onSubmit, uploads };
}

const uploadDefinition: FormDefinition = {
  format: "crownforms/form",
  version: "1.0",
  id: "uploads",
  name: "uploads",
  flow: {
    start: "upload",
    stages: [
      { id: "upload", title: "Upload", type: "form", sectionId: "upload", next: "done" },
      { id: "done", title: "Done", type: "confirmation" },
    ],
  },
  sections: [
    {
      id: "upload",
      title: "Upload",
      fields: [
        {
          key: "evidence",
          type: "file",
          label: "Evidence",
          required: true,
          validation: { maxFiles: 1, maxFileSizeMb: 1, accept: [".txt"], fileTypeMessage: "Only text files", maxFileSizeMessage: "File too big" },
        },
      ],
    },
  ],
};

describe("ServerFormRenderer uploads", () => {
  it("shows a clear hint when uploads are not configured", async () => {
    const { service, client } = createTestStack();
    await service.publishForm(uploadDefinition, { version: "v1" });
    render(<ServerFormRenderer client={client} formId="uploads" chrome={false} />);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Upload" })).toBeInTheDocument());
    expect(screen.getByText("File uploads are not available in this service")).toBeInTheDocument();
    expect(screen.queryByLabelText("Evidence")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove/ })).not.toBeInTheDocument();
  });

  it("uploads, validates, lists and removes files through the host endpoint", async () => {
    const user = userEvent.setup({ applyAccept: false });
    const { service, client, onSubmit, uploads } = createTestStack();
    await service.publishForm(uploadDefinition, { version: "v1" });
    render(<ServerFormRenderer client={client} formId="uploads" uploads={uploads} chrome={false} />);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Upload" })).toBeInTheDocument());
    const input = screen.getByLabelText("Evidence");
    expect(input).toBeEnabled();
    expect(input).toHaveAttribute("accept", ".txt");

    // Wrong type is rejected locally with accessible feedback.
    await user.upload(input, new File(["x"], "bad.png", { type: "image/png" }));
    expect(await screen.findByText("Only text files")).toBeInTheDocument();
    expect(screen.queryByText("bad.png")).not.toBeInTheDocument();

    // Too large is rejected locally using the adapter/host limit.
    await user.upload(input, new File(["x".repeat(40)], "large.txt", { type: "text/plain" }));
    expect(await screen.findByText("File too big")).toBeInTheDocument();

    await user.upload(input, new File(["hello evidence"], "note.txt", { type: "text/plain" }));
    await waitFor(() => expect(screen.getByText("note.txt")).toBeInTheDocument());
    const remove = screen.getByRole("button", { name: "Remove note.txt" });
    expect(remove).toBeEnabled();

    // Removing clears the uploaded metadata on the server; upload again to submit.
    await user.click(remove);
    await waitFor(() => expect(screen.queryByText("note.txt")).not.toBeInTheDocument());
    await user.upload(input, new File(["hello evidence"], "note.txt", { type: "text/plain" }));
    await waitFor(() => expect(screen.getByText("note.txt")).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Check your answers" })).toBeInTheDocument());
    expect(screen.getByText("note.txt")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Application complete" })).toBeInTheDocument());
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const call = (onSubmit.mock.calls as unknown as Array<[{ payload: { values: { evidence: FormFileValue[] } } }]>)[0]![0];
    const payload = call.payload;
    expect(payload.values.evidence).toEqual([
      expect.objectContaining({ name: "note.txt", size: 14, type: "text/plain" }),
    ]);
    expect(payload.values.evidence[0]!.id).toMatch(/[A-Za-z0-9_-]+/);
  });
});

const otherDefinition: FormDefinition = {
  format: "crownforms/form",
  version: "1.0",
  id: "other",
  name: "other",
  flow: {
    start: "one",
    stages: [
      { id: "one", title: "Other", type: "form", sectionId: "one", next: "done" },
      { id: "done", title: "Done", type: "confirmation" },
    ],
  },
  sections: [
    {
      id: "one",
      title: "Other options",
      fields: [
        {
          key: "source",
          type: "radio",
          label: "Source",
          required: true,
          allowOther: true,
          options: [
            { value: "search", label: "Search" },
            { value: "disabled", label: "Disabled option", disabled: true },
          ],
        },
        {
          key: "conditions",
          type: "checkboxes",
          label: "Conditions",
          allowOther: true,
          otherLabel: "Another condition",
          options: [{ value: "asthma", label: "Asthma" }],
        },
        {
          key: "title",
          type: "select",
          label: "Title",
          allowOther: true,
          options: [{ value: "mr", label: "Mr" }],
        },
      ],
    },
  ],
};

describe("ServerFormRenderer allowOther", () => {
  it("renders Other inputs for radio, checkboxes and select with accessible controls and clean summary/payload", async () => {
    const user = userEvent.setup();
    const { service, client, onSubmit } = createTestStack();
    await service.publishForm(otherDefinition, { version: "v1" });
    render(<ServerFormRenderer client={client} formId="other" chrome={false} />);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Other options" })).toBeInTheDocument());
    expect(screen.getByRole("radio", { name: "Disabled option" })).toBeDisabled();

    const otherRadio = screen.getByRole("radio", { name: "Other" });
    expect(otherRadio).toHaveAttribute("aria-expanded", "false");
    await user.click(otherRadio);
    const radioOther = await screen.findByLabelText("Enter other details");
    expect(otherRadio).toHaveAttribute("aria-expanded", "true");
    expect(otherRadio.getAttribute("aria-controls")).toBeTruthy();
    expect(document.getElementById(otherRadio.getAttribute("aria-controls")!)).not.toBeNull();

    // Required validation requires the companion text when Other is selected.
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect((await screen.findAllByText("Enter Other details")).length).toBeGreaterThanOrEqual(1);
    await user.type(radioOther, "A poster");
    await waitFor(() => expect(screen.queryAllByText("Enter Other details")).toHaveLength(0));

    const otherCheckbox = screen.getByRole("checkbox", { name: "Another condition" });
    await user.click(otherCheckbox);
    const checkboxOther = await screen.findByLabelText("Enter another condition details");
    await user.type(checkboxOther, "Long Covid");

    const title = screen.getByLabelText("Title");
    await user.selectOptions(title, "Other");
    const titleGroup = document.querySelector('[data-server-field-key="title"]') as HTMLElement;
    const selectOther = await within(titleGroup).findByLabelText("Enter other details");
    expect(title).toHaveAttribute("aria-expanded", "true");
    await user.type(selectOther, "Mx");

    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Check your answers" })).toBeInTheDocument());
    expect(screen.getByText("Other: A poster")).toBeInTheDocument();
    expect(screen.getByText("Another condition: Long Covid")).toBeInTheDocument();
    expect(screen.getByText("Other: Mx")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Application complete" })).toBeInTheDocument());
    const call = (onSubmit.mock.calls as unknown as Array<[{ payload: { values: Record<string, unknown> } }]>)[0]![0];
    const payload = call.payload;
    expect(payload.values.source).toBe("A poster");
    expect(payload.values.conditions).toEqual(["Long Covid"]);
    expect(payload.values.title).toBe("Mx");
    expect(JSON.stringify(payload.values)).not.toContain("__other");
  });
});

describe("ServerFormRenderer optional Other", () => {
  it("allows submit with an optional Other selection left blank", async () => {
    const user = userEvent.setup();
    const { service, client } = createTestStack();
    const optionalDefinition: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "optional-other",
      name: "optional-other",
      flow: {
        start: "one",
        stages: [
          { id: "one", title: "One", type: "form", sectionId: "one", next: "done" },
          { id: "done", title: "Done", type: "confirmation" },
        ],
      },
      sections: [
        {
          id: "one",
          title: "One",
          fields: [
            { key: "source", type: "radio", label: "Source", allowOther: true, options: [{ value: "a", label: "A" }] },
          ],
        },
      ],
    };
    await service.publishForm(optionalDefinition, { version: "v1" });
    render(<ServerFormRenderer client={client} formId="optional-other" chrome={false} />);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "One" })).toBeInTheDocument());
    await user.click(screen.getByRole("radio", { name: "Other" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Check your answers" })).toBeInTheDocument());
    expect(screen.getByText("Source")).toBeInTheDocument();
    expect(screen.getByText("Other")).toBeInTheDocument();
  });
});
