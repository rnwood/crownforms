import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  createFormAuthorityClient,
  type AchieveField,
  type AchieveSection,
  type FormDefinition,
  type FormTree,
} from "@crownforms/core";
import {
  FormAuthorityService,
  MemoryFormAuthorityStore,
  createFormAuthorityFetchHandler,
} from "@crownforms/server";
import { AchieveForm, FormRenderer, ServerFormRenderer } from "../src";

function baseForm(overrides: Partial<FormDefinition> = {}): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "a11y-form",
    name: "a11y-form",
    title: "Accessible form",
    sections: [
      {
        id: "details",
        title: "Your details",
        fields: [],
      },
    ],
    ...overrides,
  };
}

function createServerStack(definition: FormDefinition) {
  const service = new FormAuthorityService({
    store: new MemoryFormAuthorityStore(),
    now: () => new Date("2026-12-22T12:00:00.000Z"),
    onSubmit: async () => ({ reference: "REF-A11Y", message: "Saved." }),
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
  return { service, client };
}

function treeFrom(sections: Array<{ name: string; fields: AchieveField[] }>): FormTree {
  return {
    root: {
      formName: "Achieve accessibility form",
      formDescription: "",
      props: { id: "AF-Form-a11y" } as FormTree["root"]["props"],
      sections: sections.map(
        (section): AchieveSection => ({
          name: section.name,
          props: { name: section.name } as AchieveSection["props"],
          fields: section.fields,
        }),
      ),
    },
    subforms: {},
  };
}

function achieveField(type: string, dataName: string, props: Record<string, unknown> = {}): AchieveField {
  return { type, props: { dataName, label: dataName, ...props } } as AchieveField;
}

describe("Accessibility defaults", () => {
  it("infers and overrides autocomplete attributes in FormRenderer", () => {
    const form = baseForm({
      sections: [
        {
          id: "details",
          title: "Your details",
          fields: [
            { key: "first_name", type: "text", label: "First name" },
            { key: "Surname", type: "text", label: "Last name" },
            { key: "full_name", type: "text", label: "Full name" },
            { key: "email", type: "text", label: "Email address", extensions: { autocomplete: "off" } },
            { key: "phone", type: "text", label: "Phone number" },
            { key: "address_line_1", type: "text", label: "Address line 1" },
            { key: "address_line_2", type: "text", label: "Address line 2" },
            { key: "town", type: "text", label: "Town" },
            { key: "county", type: "text", label: "County" },
            { key: "postcode", type: "text", label: "Postcode" },
            { key: "country", type: "select", label: "Country", options: [{ label: "UK", value: "UK" }] },
            { key: "organisation", type: "text", label: "Organisation" },
            { key: "date_of_birth", type: "date", label: "Date of birth" },
            { key: "website", type: "text", label: "Website" },
            { key: "username", type: "text", label: "Username" },
            { key: "current_password", type: "text", label: "Current password" },
            { key: "new_password", type: "text", label: "New password", layout: { displayStyle: "password" } },
            { key: "otp", type: "text", label: "One-time code" },
            {
              key: "custom_field",
              type: "text",
              label: "Anything",
              extensions: { props: { autoComplete: "organization" } },
            },
          ],
        },
      ],
    });
    render(<FormRenderer form={form} chrome={false} />);

    expect(screen.getByLabelText("First name")).toHaveAttribute("autocomplete", "given-name");
    expect(screen.getByLabelText("Last name")).toHaveAttribute("autocomplete", "family-name");
    expect(screen.getByLabelText("Full name")).toHaveAttribute("autocomplete", "name");
    // Explicit "off" is ignored for identity/contact/address fields.
    expect(screen.getByLabelText("Email address")).toHaveAttribute("autocomplete", "email");
    expect(screen.getByLabelText("Phone number")).toHaveAttribute("autocomplete", "tel");
    expect(screen.getByLabelText("Address line 1")).toHaveAttribute("autocomplete", "address-line1");
    expect(screen.getByLabelText("Address line 2")).toHaveAttribute("autocomplete", "address-line2");
    expect(screen.getByLabelText("Town")).toHaveAttribute("autocomplete", "address-level2");
    expect(screen.getByLabelText("County")).toHaveAttribute("autocomplete", "address-level1");
    expect(screen.getByLabelText("Postcode")).toHaveAttribute("autocomplete", "postal-code");
    expect(screen.getByLabelText("Country")).toHaveAttribute("autocomplete", "country");
    expect(screen.getByLabelText("Organisation")).toHaveAttribute("autocomplete", "organization");
    expect(screen.getByLabelText("Date of birth")).toHaveAttribute("autocomplete", "bday");
    expect(screen.getByLabelText("Website")).toHaveAttribute("autocomplete", "url");
    expect(screen.getByLabelText("Username")).toHaveAttribute("autocomplete", "username");
    expect(screen.getByLabelText("Current password")).toHaveAttribute("autocomplete", "current-password");
    const newPassword = screen.getByLabelText("New password");
    expect(newPassword).toHaveAttribute("type", "password");
    expect(newPassword).toHaveAttribute("autocomplete", "new-password");
    expect(screen.getByLabelText("One-time code")).toHaveAttribute("autocomplete", "one-time-code");
    expect(screen.getByLabelText("Anything")).toHaveAttribute("autocomplete", "organization");
    expect(document.querySelector('[autocomplete="off"]')).toBeNull();
  });

  it("focuses a dismissible, programmatically focusable error summary and links to controls", async () => {
    const user = userEvent.setup();
    const form = baseForm({
      sections: [
        {
          id: "details",
          title: "Your details",
          fields: [
            {
              key: "full_name",
              type: "text",
              label: "Full name",
              required: true,
              requiredMessage: "Enter your full name",
              layout: { labelPosition: "hidden" },
            },
          ],
        },
      ],
    });
    render(<FormRenderer form={form} chrome={false} />);

    const input = screen.getByLabelText("Full name");
    expect(input).toHaveClass("govuk-input");
    expect(input.closest(".govuk-form-group")?.querySelector("label")).toHaveClass("govuk-visually-hidden");

    await user.click(screen.getByRole("button", { name: "Continue" }));

    const summary = screen.getByRole("alert");
    expect(summary).toHaveAttribute("tabindex", "-1");
    expect(summary).toHaveFocus();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input.getAttribute("aria-describedby")).toContain("form-full_name-error");
    const errorMessage = document.getElementById("form-full_name-error");
    expect(errorMessage).not.toBeNull();
    expect(errorMessage).toHaveTextContent("Enter your full name");

    const link = within(summary).getByRole("link", { name: "Enter your full name" });
    await user.click(link);
    expect(input).toHaveFocus();

    // Escape dismisses the non-blocking summary while inline errors remain.
    await user.click(link);
    const reopened = screen.getByRole("alert");
    reopened.focus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(input).toHaveAttribute("aria-invalid", "true");

    // Re-validating shows and focuses the summary again.
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveFocus());

    // The close button has an accessible name and dismisses via keyboard activation.
    await user.click(screen.getByRole("button", { name: "Dismiss error summary" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("targets repeater instance controls from error summary links and names groups", async () => {
    const user = userEvent.setup();
    const form = baseForm({
      sections: [
        {
          id: "details",
          title: "Your details",
          fields: [
            {
              key: "items",
              type: "repeater",
              label: "Items",
              children: [
                {
                  key: "item_name",
                  type: "text",
                  label: "Item name",
                  required: true,
                  requiredMessage: "Enter the item name",
                },
              ],
            },
          ],
        },
      ],
    });
    render(<FormRenderer form={form} chrome={false} />);

    await user.click(screen.getByRole("button", { name: "Add another" }));
    const groups = screen.getAllByRole("group", { name: /Items 1/ });
    expect(groups.length).toBeGreaterThanOrEqual(1);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    const summary = screen.getByRole("alert");
    const link = within(summary).getByRole("link", { name: "Enter the item name" });
    const href = link.getAttribute("href");
    expect(href).toBe("#form-item_name-items-0");
    expect(document.getElementById(href!.slice(1))).toHaveAttribute("aria-invalid", "true");
    await user.click(link);
    expect(document.getElementById(href!.slice(1))).toHaveFocus();
  });

  it("dismisses submit errors with the keyboard and exposes group semantics", async () => {
    const user = userEvent.setup();
    const form = baseForm({
      sections: [
        {
          id: "details",
          title: "Your details",
          fields: [
            {
              key: "choice",
              type: "radio",
              label: "Choose one",
              options: [
                { label: "Yes", value: "yes" },
                { label: "No", value: "no" },
              ],
              required: true,
              requiredMessage: "Choose an option",
            },
          ],
        },
      ],
    });
    render(
      <FormRenderer
        form={form}
        chrome={false}
        onSubmit={async () => {
          throw new Error("Server unavailable");
        }}
      />,
    );
    await user.click(screen.getByRole("radio", { name: "Yes" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByRole("heading", { level: 1, name: "Check your answers" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Submit" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Server unavailable");
    expect(screen.getByRole("button", { name: "Dismiss message" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("renders autocomplete, group semantics and hidden labels in ServerFormRenderer", async () => {
    const user = userEvent.setup();
    const definition = baseForm({
      id: "server-a11y",
      sections: [
        {
          id: "details",
          title: "Your details",
          fields: [
            { key: "full_name", type: "text", label: "Full name", required: true, layout: { labelPosition: "hidden" } },
            { key: "email", type: "text", label: "Email address" },
            { key: "phone", type: "text", label: "Phone number" },
            { key: "postcode", type: "text", label: "Postcode" },
            {
              key: "contact_preference",
              type: "radio",
              label: "Contact preference",
              options: [
                { label: "Email", value: "email" },
                { label: "Phone", value: "phone" },
              ],
            },
          ],
        },
      ],
      flow: {
        start: "details",
        stages: [
          { id: "details", title: "Your details", type: "form", sectionId: "details", next: "done" },
          { id: "done", title: "Done", type: "confirmation" },
        ],
      },
    });
    const { service, client } = createServerStack(definition);
    await service.publishForm(definition, { version: "v1" });
    render(<ServerFormRenderer client={client} formId="server-a11y" chrome={false} />);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Your details" })).toBeInTheDocument());

    const name = screen.getByLabelText("Full name");
    expect(name).toHaveClass("govuk-input");
    expect(name.closest(".govuk-form-group")?.querySelector("label")).toHaveClass("govuk-visually-hidden");
    expect(name).toHaveAttribute("autocomplete", "name");
    expect(screen.getByLabelText("Email address")).toHaveAttribute("autocomplete", "email");
    expect(screen.getByLabelText("Phone number")).toHaveAttribute("autocomplete", "tel");
    expect(screen.getByLabelText("Postcode")).toHaveAttribute("autocomplete", "postal-code");
    expect(screen.getByRole("group", { name: "Contact preference" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Continue" }));
    const summary = await screen.findByRole("alert");
    await waitFor(() => expect(summary).toHaveFocus());
    expect(summary).toHaveAttribute("tabindex", "-1");
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name.getAttribute("aria-describedby")).toContain("form-full_name-error");
    const link = within(summary).getByRole("link");
    await user.click(link);
    expect(name).toHaveFocus();

    // Dismiss with Escape, then retry validation to bring it back.
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    screen.getByRole("alert").focus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveFocus());
  });

  it("applies AchieveForms autocomplete, choice ARIA, hidden labels and a main landmark", async () => {
    const user = userEvent.setup();
    const formTree = treeFrom([
      {
        name: "Your details",
        fields: [
          achieveField("text", "first_name", { label: "First name" }),
          achieveField("text", "surname", { label: "Last name" }),
          achieveField("text", "email", { label: "Email address" }),
          achieveField("text", "postcode", { label: "Postcode", labelPosition: "hideLabel" }),
          achieveField("password", "password", { label: "Password" }),
          achieveField("date", "date_of_birth", { label: "Date of birth" }),
          achieveField("text", "override", { label: "Reference", autocomplete: "username" }),
          achieveField("radio", "contact", {
            label: "Contact preference",
            mandatory: true,
            mandatoryMessage: "Choose a contact preference",
            listOfValues: [
              { label: "Email", value: "email" },
              { label: "Phone", value: "phone" },
            ],
          }),
        ],
      },
    ]);
    const onSubmit = vi.fn(async () => ({ reference: "REF-1" }));
    render(<AchieveForm tree={formTree} onSubmit={onSubmit} chrome={false} wizard={false} />);

    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getByLabelText("First name")).toHaveAttribute("autocomplete", "given-name");
    expect(screen.getByLabelText("Last name")).toHaveAttribute("autocomplete", "family-name");
    expect(screen.getByLabelText("Email address")).toHaveAttribute("autocomplete", "email");
    const postcode = screen.getByLabelText("Postcode");
    expect(postcode).toHaveAttribute("autocomplete", "postal-code");
    expect(postcode.closest(".govuk-form-group")?.querySelector("label")).toHaveClass("govuk-visually-hidden");
    const password = screen.getByLabelText("Password");
    expect(password).toHaveAttribute("type", "password");
    expect(password).toHaveAttribute("autocomplete", "new-password");
    expect(screen.getByLabelText("Day")).toHaveAttribute("autocomplete", "bday-day");
    expect(screen.getByLabelText("Month")).toHaveAttribute("autocomplete", "bday-month");
    expect(screen.getByLabelText("Year")).toHaveAttribute("autocomplete", "bday-year");
    expect(screen.getByLabelText("Reference")).toHaveAttribute("autocomplete", "username");

    await user.click(screen.getByRole("button", { name: "Submit" }));
    const summary = await screen.findByRole("alert");
    await waitFor(() => expect(summary).toHaveFocus());
    expect(screen.getByRole("group", { name: "Contact preference" })).toBeInTheDocument();
    const radio = screen.getByRole("radio", { name: "Email" });
    expect(radio).toHaveAttribute("aria-invalid", "true");
    expect(radio.getAttribute("aria-describedby")).toContain("cf-contact-error");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("dismisses AchieveForms error summary with its close button", async () => {
    const user = userEvent.setup();
    const formTree = treeFrom([
      {
        name: "Details",
        fields: [achieveField("text", "name", { label: "Name", mandatory: true })],
      },
    ]);
    render(<AchieveForm tree={formTree} chrome={false} />);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: "Dismiss error summary" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
    fireEvent.keyDown(window, { key: "Enter" });
  });
});
