import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { convertAllToForm, convertToForm, type FormDefinition, type FormLookupAdapter } from "@crownforms/core";
import { FormRenderer, type FormSubmitContext } from "../src";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const CORPUS_DIR = path.resolve(TEST_DIR, "../../../corpus");

function readTree(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[path.relative(dir, full).replaceAll("\\", "/")] = fs.readFileSync(full, "utf8");
    }
  };
  walk(dir);
  return files;
}

function loadJaduForm(): FormDefinition {
  return convertToForm(readTree(path.join(CORPUS_DIR, "vendor/jadu/blue-badge"))).form;
}

function loadGossForm(name: "CCHSONLINEASSESMENTV2" | "RWRBINORDERV2"): FormDefinition {
  return convertToForm(fs.readFileSync(path.join(CORPUS_DIR, `vendor/goss/forms/form_${name}.xml`), "utf8"), {
    sourceUrl: "https://github.com/west-berkshire-council/goss-icm-forms",
  }).form;
}

describe("FormRenderer", () => {
  it("renders the converted Jadu package as a GDS wizard and submits converted values", async () => {
    const user = userEvent.setup();
    const form = loadJaduForm();
    const onSubmit = vi.fn(async (_context: FormSubmitContext) => ({ reference: "REF-42", message: "Handled locally by the playground." }));
    render(<FormRenderer form={form} page={{ serviceName: "CrownForms playground" }} onSubmit={onSubmit} />);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Your details");
    expect(screen.getByText("Step 1 of 3")).toBeInTheDocument();
    expect(screen.getByLabelText("Full Name")).toHaveClass("govuk-input");
    expect(screen.getByText("Enter your full name as it appears on your ID")).toHaveClass("govuk-hint");

    await user.click(screen.getByRole("button", { name: "Continue" }));
    const summary = screen.getByRole("alert");
    expect(summary).toHaveTextContent("There is a problem");
    expect(summary).toHaveTextContent("Enter Full Name");
    expect(summary).toHaveTextContent("Enter Email Address");
    expect(summary).toHaveTextContent("Enter Date of Birth");
    expect(summary.querySelector('a[href="#form-full_name"]')).not.toBeNull();
    expect(screen.getByLabelText("Full Name")).toHaveClass("govuk-input--error");
    expect(screen.getByLabelText("Full Name")).toHaveAttribute("aria-invalid", "true");

    await user.type(screen.getByLabelText("Full Name"), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email Address"), "ada@example.gov.uk");
    fireEvent.change(screen.getByLabelText("Date of Birth"), { target: { value: "1815-12-10" } });
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Your address");
    expect(screen.getByText("Step 2 of 3")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Address Line 1"), "1 High Street");
    await user.type(screen.getByLabelText("Postcode"), "RG1 1AA");
    await user.selectOptions(screen.getByLabelText("Country"), "Wales");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Your circumstances");
    await user.click(screen.getByLabelText("Yes"));
    await user.click(screen.getByLabelText("PIP"));
    await user.click(screen.getByLabelText("DLA"));
    await user.type(screen.getByLabelText("Additional information"), "Needs a blue badge.");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Check your answers");
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByText("1 High Street")).toBeInTheDocument();
    expect(screen.getByText("Wales")).toBeInTheDocument();
    expect(screen.getByText("PIP, DLA")).toBeInTheDocument();
    expect(screen.getByText("Needs a blue badge.")).toBeInTheDocument();
    expect(screen.queryByText("Proof of Identity")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Application complete" })).toBeInTheDocument());
    expect(screen.getByText("REF-42")).toBeInTheDocument();
    expect(screen.getByText("Handled locally by the playground.")).toBeInTheDocument();
    expect(document.querySelector(".cf-form-message")?.textContent).toContain("Blue Badge Application");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const context = onSubmit.mock.calls[0]![0];
    expect(context.payload).toMatchObject({
      formId: "100",
      name: "Blue Badge Application",
      valid: true,
    });
    expect(context.payload.values).toMatchObject({
      full_name: "Ada Lovelace",
      email_address: "ada@example.gov.uk",
      date_of_birth: "1815-12-10",
      address_line_1: "1 High Street",
      postcode: "RG1 1AA",
      country: "Wales",
      do_you_receive_any_benefits: "Yes",
      which_benefits_do_you_receive: ["PIP", "DLA"],
      additional_information: "Needs a blue badge.",
    });
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });

  it("supports conditional visibility, repeaters, validation and back navigation", async () => {
    const user = userEvent.setup();
    const form: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "conditional-test",
      name: "Conditional test",
      sections: [
        {
          id: "details",
          title: "Your details",
          fields: [
            {
              key: "contact",
              type: "radio",
              label: "May we contact you?",
              required: true,
              requiredMessage: "Select whether we may contact you",
              options: [
                { value: "yes", label: "Yes" },
                { value: "no", label: "No" },
              ],
            },
            {
              key: "email",
              type: "text",
              label: "Email address",
              hint: "We will only use this to reply",
              required: true,
              visibleWhen: "contact == 'yes'",
              validation: { pattern: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$", patternMessage: "Enter a valid email address" },
            },
            {
              key: "items",
              type: "repeater",
              label: "Items",
              minItems: 1,
              maxItems: 2,
              required: true,
              addLabel: "Add item",
              removeLabel: "Remove item",
              children: [{ key: "item_name", type: "text", label: "Item name", required: true }],
            },
          ],
        },
        {
          id: "review",
          title: "Review",
          fields: [{ key: "comments", type: "textarea", label: "Comments", hint: "Optional" }],
        },
      ],
    };
    const onSubmit = vi.fn(async (_context: FormSubmitContext) => ({ reference: "LOCAL-1" }));
    render(<FormRenderer form={form} chrome={false} onSubmit={onSubmit} />);

    expect(screen.queryByLabelText("Email address")).toBeNull();
    await user.click(screen.getByLabelText("Yes"));
    expect(screen.getByLabelText("Email address")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter Email address");
    expect(screen.getByRole("alert")).toHaveTextContent("Add at least one Items");

    await user.type(screen.getByLabelText("Email address"), "not-an-email");
    await user.click(screen.getByRole("button", { name: "Add item" }));
    expect(screen.getByRole("heading", { name: "Items 1", level: 3 })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove item" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a valid email address");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter Item name");

    await user.clear(screen.getByLabelText("Email address"));
    await user.type(screen.getByLabelText("Email address"), "test@example.gov.uk");
    await user.type(screen.getByLabelText("Item name"), "Widget");
    await user.click(screen.getByRole("button", { name: "Add item" }));
    expect(screen.getByRole("heading", { name: "Items 2", level: 3 })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add item" })).toBeNull();
    await user.type(screen.getAllByLabelText("Item name")[1]!, "Gadget");
    expect(screen.getAllByRole("button", { name: "Remove item" })).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Review");
    await user.click(screen.getByRole("link", { name: "Back" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Your details");
    expect(screen.getByLabelText("Email address")).toHaveValue("test@example.gov.uk");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Check your answers");
    expect(screen.getByText("test@example.gov.uk")).toBeInTheDocument();
    expect(screen.getAllByText("Widget").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Gadget").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Application complete" })).toBeInTheDocument());
    expect(screen.getByText("LOCAL-1")).toBeInTheDocument();
    expect(onSubmit.mock.calls[0]![0].payload.values).toMatchObject({
      contact: "yes",
      email: "test@example.gov.uk",
      items: [{ item_name: "Widget" }, { item_name: "Gadget" }],
    });
  });

  it("keeps hidden labels accessible and scopes repeater radio/checkbox names", async () => {
    const user = userEvent.setup();
    const form: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "hidden-label-repeater-test",
      name: "Hidden label repeater test",
      sections: [
        {
          id: "details",
          title: "Your details",
          fields: [
            {
              key: "secret",
              type: "text",
              label: "Secret label",
              layout: { labelPosition: "hidden" },
            },
            {
              key: "secret_select",
              type: "select",
              label: "Secret select",
              layout: { labelPosition: "hidden" },
              options: [{ value: "a", label: "A" }],
            },
            {
              key: "items",
              type: "repeater",
              label: "Items",
              minItems: 0,
              addLabel: "Add item",
              children: [
                {
                  key: "choice",
                  type: "radio",
                  label: "Choice",
                  options: [
                    { value: "a", label: "Alpha" },
                    { value: "b", label: "Beta" },
                  ],
                },
                {
                  key: "flags",
                  type: "checkboxes",
                  label: "Flags",
                  options: [
                    { value: "1", label: "One" },
                    { value: "2", label: "Two" },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const { container } = render(<FormRenderer form={form} chrome={false} />);
    const secretLabel = screen.getByText("Secret label", { selector: "label" });
    expect(secretLabel).toHaveClass("govuk-visually-hidden");
    expect(screen.getByLabelText("Secret label")).toBeInTheDocument();
    expect(screen.getByText("Secret select", { selector: "label" })).toHaveClass("govuk-visually-hidden");

    await user.click(screen.getByRole("button", { name: "Add item" }));
    await user.click(screen.getByRole("button", { name: "Add item" }));
    const radios = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radios).toHaveLength(4);
    expect(new Set(radios.map((input) => input.getAttribute("name"))).size).toBe(2);
    const checkboxes = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    expect(checkboxes).toHaveLength(4);
    expect(new Set(checkboxes.map((input) => input.getAttribute("name"))).size).toBe(2);

    await user.click(radios[0]!);
    expect(radios[0]).toBeChecked();
    expect(radios[2]).not.toBeChecked();
  });

  it("renders converted GOSS forms, including conditional options and fields", async () => {
    const user = userEvent.setup();
    const cchs = loadGossForm("CCHSONLINEASSESMENTV2");
    const { unmount } = render(<FormRenderer form={cchs} chrome={false} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Questions");
    expect(screen.getByLabelText("Planning for a stay in hospital")).not.toBeChecked();
    expect(screen.queryByText("Getting ready to go in")).toBeNull();
    await user.click(screen.getByLabelText("Planning for a stay in hospital"));
    expect(screen.getByText("Getting ready to go in")).toBeVisible();
    unmount();

    const rwr = loadGossForm("RWRBINORDERV2");
    render(<FormRenderer form={rwr} chrome={false} onSubmit={async () => ({ reference: "GOSS-1" })} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("CUSTOMERDETAILS");
    expect(screen.queryByLabelText("Other Title")).toBeNull();
    await user.selectOptions(screen.getByLabelText("Title"), "Other");
    expect(screen.getByLabelText("Other Title")).toBeInTheDocument();
    await user.type(screen.getByLabelText("First Name"), "Grace");
    await user.type(screen.getByLabelText("Last Name"), "Hopper");
    await user.type(screen.getByLabelText("Email"), "grace@example.gov.uk");
    expect(screen.queryByText("Find")).toBeNull();
    await user.click(screen.getByLabelText("I've read and agree to the terms and conditions"));
    await user.type(screen.getByLabelText("Postcode"), "RG1 1AA");
    await user.type(screen.getByLabelText("Address Line 1"), "1 High Street");
    await user.type(screen.getByLabelText("Town / City"), "Reading");
    await user.click(screen.getByRole("radio", { name: "No" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("REQUEST");
  });

  it("runs a Power Pages multistep flow, follows condition branches and submits active actions", async () => {
    const user = userEvent.setup();
    const files = readTree(path.join(CORPUS_DIR, "vendor/power-pages/synthetic-metadata"));
    const forms = convertAllToForm(files).map((result) => result.form);
    const application = forms.find((candidate) => candidate.name === "Service Application")!;
    const onSubmit = vi.fn(async (_context: FormSubmitContext) => ({ reference: "APP-1" }));
    const { unmount } = render(<FormRenderer form={structuredClone(application)} chrome={false} onSubmit={onSubmit} />);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("1 - Applicant Details");
    expect(screen.queryByText(/Step 1 of/)).toBeNull(); // only one reachable form stage until eligibility is true
    expect(screen.getByLabelText("Reference")).toHaveValue("APP-001");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter the applicant name");

    await user.type(screen.getByLabelText("Applicant name"), "Ada Lovelace");
    await user.type(screen.getByLabelText("Email address"), "ada@example.gov.uk");
    await user.selectOptions(screen.getByLabelText("Service applied for"), "blue_badge");
    await user.type(screen.getByLabelText("People in household"), "11");
    await user.click(screen.getByLabelText("I am eligible to apply"));
    expect(screen.getByText("Step 1 of 2")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Supporting details"), "Needs a replacement badge");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a number between 1 and 10");
    await user.clear(screen.getByLabelText("People in household"));
    await user.type(screen.getByLabelText("People in household"), "3");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("3 - Eligible Details");
    expect(screen.getByText("Step 2 of 2")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Reason for eligibility"), "Receives qualifying benefit");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Check your answers");
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByText("Blue Badge")).toBeInTheDocument();
    expect(screen.getByText("Receives qualifying benefit")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Application complete" })).toBeInTheDocument());
    const payload = onSubmit.mock.calls[0]![0].payload;
    expect(payload.flow?.path).toHaveLength(4);
    expect(payload.flow?.path).toContain("confirmation");
    expect(payload.actions).toEqual([expect.objectContaining({ type: "message", config: { message: expect.stringContaining("Thank you for your application") } })]);
    expect(payload.values.pqvd_reference).toBe("APP-001");
    expect(payload.values.pqvd_eligible).toBe(true);
    unmount();

    const ineligibleSubmit = vi.fn(async (_context: FormSubmitContext) => ({ reference: "APP-2" }));
    render(<FormRenderer form={structuredClone(application)} chrome={false} onSubmit={ineligibleSubmit} />);
    await user.type(screen.getByLabelText("Applicant name"), "Bob Smith");
    await user.type(screen.getByLabelText("Email address"), "bob@example.gov.uk");
    await user.selectOptions(screen.getByLabelText("Service applied for"), "library_card");
    await user.type(screen.getByLabelText("Supporting details"), "Not eligible");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Check your answers");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Application complete" })).toBeInTheDocument());
    const ineligiblePayload = ineligibleSubmit.mock.calls[0]![0].payload;
    expect(ineligiblePayload.flow?.path.at(-1)).toBeTruthy();
    expect(ineligiblePayload.actions).toEqual([
      expect.objectContaining({ type: "redirect", config: expect.objectContaining({ url: "https://example.gov.uk/not-eligible" }) }),
    ]);
  });

  it("loads select options through a lookup adapter and shows a helpful message without one", async () => {
    const user = userEvent.setup();
    const form: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "lookup-render",
      name: "Lookup render",
      sections: [
        {
          id: "main",
          title: "Choose a city",
          fields: [
            {
              key: "city",
              type: "select",
              label: "City",
              required: true,
              lookup: { source: "cities" },
            },
          ],
        },
      ],
    };
    const lookupAdapter: FormLookupAdapter = async () => [
      { value: "leeds", label: "Leeds" },
      { value: "york", label: "York" },
    ];
    const onSubmit = vi.fn(async (_context: FormSubmitContext) => ({ reference: "CITY-1" }));
    const { unmount } = render(<FormRenderer form={form} chrome={false} engineOptions={{ lookupAdapter }} onSubmit={onSubmit} />);
    await waitFor(() => expect(screen.getByRole("option", { name: "Leeds" })).toBeInTheDocument());
    expect(screen.getByRole("option", { name: "York" })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("City"), "york");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("Check your answers")).toBeInTheDocument();
    expect(screen.getByText("York")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0].payload.values.city).toBe("york");
    unmount();

    render(<FormRenderer form={form} chrome={false} />);
    expect(screen.getByText("Choices for this field require a lookup adapter.")).toBeInTheDocument();
  });

  it("renders sanitised HTML in static content and preserves plain text line breaks", () => {
    const form: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "static-content",
      name: "static-content",
      sections: [
        {
          id: "main",
          title: "Static content",
          fields: [
            {
              key: "rich",
              type: "static",
              label: "Rich content",
              content:
                '<div><p>Read <strong>this</strong> first.</p><script>window.evil = 1</script><a href="javascript:alert(1)" onclick="alert(2)">bad link</a></div>',
            },
            { key: "plain", type: "static", label: "Plain content", content: "Line one\nLine two" },
          ],
        },
      ],
    };
    const { container } = render(<FormRenderer form={form} chrome={false} />);
    const rich = container.querySelector('[data-field-key="rich"]') as HTMLElement;
    expect(rich.querySelector("strong")?.textContent).toBe("this");
    expect(rich.innerHTML).not.toContain("<script");
    expect(rich.innerHTML).not.toContain("onclick");
    expect(rich.innerHTML).not.toContain("javascript:");
    expect(rich.textContent).not.toContain("<div>");

    const plain = container.querySelector('[data-field-key="plain"]') as HTMLElement;
    expect(plain.querySelectorAll("p")).toHaveLength(2);
    expect(plain.textContent).toContain("Line one");
    expect(plain.textContent).toContain("Line two");
    expect(plain.textContent).not.toContain("<p>");
  });

  it("walks parallel flow branches in order, joins once and submits branch paths", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async (_context: FormSubmitContext) => ({ reference: "PAR-1" }));
    const form: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "parallel-render",
      name: "parallel-render",
      title: "Parallel application",
      sections: [
        { id: "a", title: "Team A", fields: [{ key: "a", type: "text", label: "A value" }] },
        { id: "b", title: "Team B", fields: [{ key: "b", type: "text", label: "B value" }] },
        { id: "join", title: "Join", fields: [{ key: "joined", type: "text", label: "Joined" }] },
      ],
      flow: {
        start: "parallel",
        stages: [
          {
            id: "parallel",
            title: "Both teams",
            type: "parallel",
            branches: [
              { id: "ba", title: "Branch A", start: "sa" },
              { id: "bb", title: "Branch B", start: "sb" },
            ],
            next: "sjoin",
          },
          { id: "sa", title: "Team A", type: "form", sectionId: "a", next: "sjoin" },
          { id: "sb", title: "Team B", type: "form", sectionId: "b", next: "sjoin" },
          { id: "sjoin", title: "Join", type: "form", sectionId: "join", next: "confirmation" },
          { id: "confirmation", title: "Confirmation", type: "confirmation", next: null },
        ],
      },
      submission: { message: "Application complete" },
    };
    render(<FormRenderer form={form} chrome={false} onSubmit={onSubmit} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Team A");
    expect(screen.getByText("Step 1 of 3")).toBeInTheDocument();
    await user.type(screen.getByLabelText("A value"), "alpha");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Team B");
    expect(screen.getByText("Step 2 of 3")).toBeInTheDocument();
    await user.type(screen.getByLabelText("B value"), "beta");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Join");
    expect(screen.getByText("Step 3 of 3")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Joined"), "both");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Check your answers");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Application complete" })).toBeInTheDocument());
    const payload = onSubmit.mock.calls[0]![0].payload;
    expect(payload.flow).toEqual({
      path: ["parallel", "sa", "sb", "sjoin", "confirmation"],
      branches: [
        { stageId: "parallel", branchId: "ba", title: "Branch A", path: ["sa"] },
        { stageId: "parallel", branchId: "bb", title: "Branch B", path: ["sb"] },
      ],
    });
    expect(payload.values).toMatchObject({ a: "alpha", b: "beta", joined: "both" });
  });

  it("supports server rendering without browser globals and suppresses chrome when requested", () => {
    const form = loadJaduForm();
    const html = renderToStaticMarkup(<FormRenderer form={form} chrome={false} />);
    expect(html).toContain("Your details");
    expect(html).toContain("Full Name");
    expect(html).toContain("File uploads are not available in this service");
    expect(html).not.toContain("govuk-header");
    const withChrome = renderToStaticMarkup(<FormRenderer form={form} page={{ serviceName: "Converted service" }} />);
    expect(withChrome).toContain("Converted service");
    expect(withChrome).toContain("govuk-header");
    expect(withChrome).toContain("govuk-phase-banner");
    expect((withChrome.match(/<main\b/g) ?? []).length).toBe(1);
  });
});
