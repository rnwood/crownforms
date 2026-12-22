import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { FormDefinition, FormFileValue } from "@crownforms/core";
import { FormRenderer } from "../src";
import type { FormUploadsAdapter } from "../src/form/types";

const definition: FormDefinition = {
  format: "crownforms/form",
  version: "1.0",
  id: "library-other-upload",
  name: "library-other-upload",
  sections: [
    {
      id: "one",
      title: "One",
      fields: [
        {
          key: "source",
          type: "radio",
          label: "Source",
          required: true,
          allowOther: true,
          options: [{ value: "search", label: "Search" }],
        },
        {
          key: "title",
          type: "select",
          label: "Title",
          allowOther: true,
          options: [{ value: "mr", label: "Mr" }],
        },
        {
          key: "evidence",
          type: "file",
          label: "Evidence",
          validation: { maxFiles: 2, maxFileSizeMb: 1 },
        },
      ],
    },
  ],
};

describe("FormRenderer allowOther and uploads", () => {
  it("renders Other inputs, validates required companion text and submits a clean payload", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(() => ({ reference: "LOCAL-1" }));
    const uploaded: FormFileValue = { id: "file-1", name: "note.txt", size: 5, type: "text/plain" };
    const uploads: FormUploadsAdapter = {
      async upload() {
        return uploaded;
      },
      async remove() {
        return undefined;
      },
    };
    render(<FormRenderer form={definition} chrome={false} uploads={uploads} onSubmit={onSubmit} />);
    await screen.findByRole("heading", { level: 1, name: "One" });

    const otherRadio = screen.getByRole("radio", { name: "Other" });
    await user.click(otherRadio);
    const radioOther = await screen.findByLabelText("Enter other details");
    expect(otherRadio).toHaveAttribute("aria-expanded", "true");
    expect(otherRadio.getAttribute("aria-controls")).toBeTruthy();

    await user.upload(screen.getByLabelText("Evidence"), new File(["hello"], "note.txt", { type: "text/plain" }));
    await waitFor(() => expect(screen.getByText("note.txt")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Remove note.txt" })).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Title"), "Other");
    const titleGroup = document.querySelector('[data-field-key="title"]') as HTMLElement;
    const selectOther = within(titleGroup).getByLabelText("Enter other details");
    expect(screen.getByLabelText("Title")).toHaveAttribute("aria-expanded", "true");

    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect((await screen.findAllByText("Enter Other details")).length).toBeGreaterThanOrEqual(1);
    await user.type(radioOther, "A poster");
    await user.type(selectOther, "Mx");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("heading", { level: 1, name: "Check your answers" });
    expect(screen.getByText("Other: A poster")).toBeInTheDocument();
    expect(screen.getByText("Other: Mx")).toBeInTheDocument();
    expect(screen.getByText("note.txt")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const call = (onSubmit.mock.calls as unknown as Array<[{ payload: { values: Record<string, unknown> } }]>)[0]![0];
    const payload = call.payload;
    expect(payload.values.source).toBe("A poster");
    expect(payload.values.title).toBe("Mx");
    expect(payload.values.evidence).toEqual([uploaded]);
    expect(JSON.stringify(payload.values)).not.toContain("__other");
  });

  it("shows the unavailable message when no upload adapter is supplied", async () => {
    render(<FormRenderer form={definition} chrome={false} />);
    await screen.findByRole("heading", { level: 1, name: "One" });
    expect(screen.getByText("File uploads are not available in this service")).toBeInTheDocument();
    expect(screen.queryByLabelText("Evidence")).not.toBeInTheDocument();
  });
});
