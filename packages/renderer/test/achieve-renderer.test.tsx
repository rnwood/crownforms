import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { AchieveField, AchieveSection, FormTree, SubmitContext } from "@crownforms/core";
import { AchieveForm } from "../src";

function field(type: string, dataName: string, props: Record<string, unknown> = {}): AchieveField {
  return { type, props: { dataName, label: dataName, ...props } } as AchieveField;
}

function section(name: string, fields: AchieveField[], props: Record<string, unknown> = {}): AchieveSection {
  return { name, props: props as AchieveSection["props"], fields };
}

function tree(sections: AchieveSection[], subforms: Record<string, unknown> = {}, name = "Test service form"): FormTree {
  return {
    root: {
      formName: name,
      formDescription: "",
      props: { id: "AF-Form-test" } as FormTree["root"]["props"],
      sections,
    },
    subforms: subforms as FormTree["subforms"],
  };
}

describe("AchieveForm GDS chrome and wizard", () => {
  it("renders canonical GOV.UK page chrome by default", () => {
    const { container } = render(
      <AchieveForm
        tree={tree([section("Your details", [field("text", "name", { label: "Your name" })])])}
        page={{
          serviceName: "Apply for a thing",
          serviceUrl: "/apply",
          phase: "beta",
          phaseText: "This is a beta service.",
          homepageUrl: "https://www.gov.uk/",
        }}
      />,
    );
    const skip = screen.getByText("Skip to main content");
    expect(skip).toHaveAttribute("href", "#main-content");
    expect(skip).toHaveClass("govuk-skip-link");

    const header = container.querySelector(".govuk-header");
    expect(header).not.toBeNull();
    expect(header?.querySelector(".govuk-header__logotype")).not.toBeNull();
    expect(container.querySelector(".govuk-service-navigation__service-name")?.textContent).toContain("Apply for a thing");
    expect(container.querySelector(".govuk-phase-banner")?.textContent).toContain("beta");
    expect(container.querySelector(".govuk-phase-banner")?.textContent).toContain("This is a beta service.");
    expect(container.querySelector("main#main-content.govuk-main-wrapper")).not.toBeNull();
    expect(container.querySelector(".govuk-footer")?.textContent).toContain("Open Government Licence v3.0");
    expect(container.querySelector(".govuk-footer__crown")).not.toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Test service form");
    expect(screen.getByRole("button", { name: "Continue" })).toHaveClass("govuk-button");
    expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
  });

  it("moves through sections, validates, shows check answers and submits", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async (_context: SubmitContext) => ({ reference: "REF-42", message: "We will be in touch." }));
    const formTree = tree([
      section("Your details", [
        field("text", "name", {
          label: "Your name",
          helpText: "As it appears on your passport",
          mandatory: true,
          mandatoryMessage: "Enter your full name",
          summaryField: true,
        }),
      ]),
      section("Your address", [
        field("text", "address", {
          label: "Address line 1",
          mandatory: true,
          summaryField: true,
        }),
      ]),
    ]);

    let submitted: { context: SubmitContext; result: { reference?: string } } | undefined;
    render(
      <AchieveForm
        tree={formTree}
        onSubmit={onSubmit}
        onSubmitted={(context, result) => {
          submitted = { context, result };
        }}
      />,
    );

    // Section 1
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Your details");
    expect(within(screen.getByRole("main")).getByText("Test service form")).toHaveClass("govuk-caption-xl");
    expect(screen.getByText("Section 1 of 2")).toBeInTheDocument();
    const nameInput = screen.getByLabelText("Your name");
    expect(nameInput).toHaveClass("govuk-input");
    expect(nameInput).toHaveAccessibleDescription("As it appears on your passport");
    expect(screen.queryByText("Back")).toBeNull();

    // Try to continue with an empty required field.
    await user.click(screen.getByRole("button", { name: "Continue" }));
    const summary = await screen.findByRole("alert");
    expect(summary).toHaveAttribute("id", "cf-error-summary");
    expect(within(summary).getByRole("link", { name: "Enter your full name" })).toHaveAttribute("href", "#cf-name");
    expect(screen.getByText("Enter your full name", { selector: ".govuk-error-message" })).toBeInTheDocument();
    expect(nameInput).toHaveAttribute("aria-invalid", "true");
    expect(nameInput).toHaveAccessibleDescription(/Enter your full name/);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Your details");
    expect(onSubmit).not.toHaveBeenCalled();

    // Fix the error and continue.
    await user.type(nameInput, "Sam Taylor");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Your address" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Section 2 of 2")).toBeInTheDocument();

    // Back navigates to the previous section without losing answers.
    await user.click(screen.getByText("Back"));
    expect(await screen.findByRole("heading", { level: 1, name: "Your details" })).toBeInTheDocument();
    expect(screen.getByLabelText("Your name")).toHaveValue("Sam Taylor");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    // Section 2 validation and answer.
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("alert");
    const addressInput = screen.getByLabelText("Address line 1");
    await user.type(addressInput, "1 Test Street");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    // Check your answers
    expect(
      await screen.findByRole("heading", { level: 1, name: "Check your answers before sending your form" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Sam Taylor")).toBeInTheDocument();
    expect(screen.getByText("1 Test Street")).toBeInTheDocument();
    const changeLinks = screen.getAllByRole("link", { name: /Change/ });
    expect(changeLinks).toHaveLength(2);

    // Change returns to the relevant section.
    await user.click(changeLinks[0]!);
    expect(await screen.findByRole("heading", { level: 1, name: "Your details" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("heading", { level: 1, name: "Your address" });
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("heading", { level: 1, name: "Check your answers before sending your form" });

    // Submit
    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Form submitted" }),
    ).toBeInTheDocument();
    expect(screen.getByText("REF-42")).toBeInTheDocument();
    expect(screen.getByText("We will be in touch.")).toBeInTheDocument();
    const submittedContext = onSubmit.mock.calls[0]![0];
    expect(submittedContext.values).toMatchObject({ name: "Sam Taylor", address: "1 Test Street" });
    expect(submittedContext.payload.submission.formValues).toMatchObject({ name: "Sam Taylor", address: "1 Test Street" });
    expect(submittedContext.payload.submission.formName).toBe("Test service form");
    await waitFor(() => expect(submitted?.result.reference).toBe("REF-42"));
  });

  it("renders every section on one page in compatibility mode and submits directly", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((_context: SubmitContext) => ({ reference: "COMPAT-1" }));
    const formTree = tree([
      section("Your details", [field("text", "name", { label: "Your name", mandatory: true })]),
      section("Your address", [field("text", "address", { label: "Address", mandatory: true })]),
    ]);
    const { container } = render(<AchieveForm tree={formTree} mode="compatibility" onSubmit={onSubmit} />);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Test service form");
    expect(screen.getByRole("heading", { level: 2, name: "Your details" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Your address" })).toBeInTheDocument();
    expect(screen.getByText(/Compatibility layout is on/)).toBeInTheDocument();
    expect(container.querySelector(".cf-mode-compatibility")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Submit" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();

    await user.type(screen.getByLabelText("Your name"), "Alex");
    await user.type(screen.getByLabelText("Address"), "2 Test Road");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0]![0].values).toMatchObject({ name: "Alex", address: "2 Test Road" });
    expect(await screen.findByRole("heading", { name: "Form submitted" })).toBeInTheDocument();
  });

  it("keeps the user on check answers and reports a failed submission", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => {
      throw new Error("The service is unavailable");
    });
    render(
      <AchieveForm
        tree={tree([section("Details", [field("text", "name", { label: "Name", mandatory: true, summaryField: true })])])}
        onSubmit={onSubmit}
      />,
    );
    await user.type(screen.getByLabelText("Name"), "Jo");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("heading", { name: "Check your answers before sending your form" });
    await user.click(screen.getByRole("button", { name: "Submit" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("We could not submit your form");
    expect(alert.textContent).toContain("The service is unavailable");
    expect(screen.getByRole("heading", { name: "Check your answers before sending your form" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Form submitted" })).toBeNull();
  });
});

describe("AchieveForm field rendering", () => {
  it("renders GDS controls, conditional content, rich text sanitisation and dates", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(() => ({ reference: "FIELDS-1" }));
    const formTree = tree([
      section("All fields", [
        field("html", "intro", {
          content:
            '<p onclick="alert(1)">Read <strong>this</strong> first.</p><script>alert("xss")</script><a href="javascript:alert(2)" id="bad-link">Bad link</a><a href="https://gov.uk" id="good-link">Good link</a>',
        }),
        field("radio", "contact", {
          label: "How should we contact you?",
          helpText: "Choose one option",
          mandatory: true,
          listOfValues: [
            { label: "Email", value: "email" },
            { label: "Phone", value: "phone" },
          ],
        }),
        field("text", "email", {
          label: "Email address",
          helpText: "We will only use this to contact you",
          displayCondition: "{contact} is 'email'",
          mandatoryCondition: "{contact} is 'email'",
          validationMask: "/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/",
          validationMaskMessage: "Enter an email address in the correct format, like name@example.com",
        }),
        field("radio", "source", {
          label: "Where did you hear about us?",
          allowOther: true,
          listOfValues: [
            { label: "Search engine", value: "search" },
            { label: "Friend", value: "friend" },
          ],
        }),
        field("checkbox", "colours", {
          label: "Which colours do you like?",
          helpText: "Select all that apply",
          mandatory: true,
          minimumChoices: "1",
          minimumChoicesMessage: "Select at least one colour",
          listOfValues: [
            { label: "Red", value: "red" },
            { label: "Blue", value: "blue" },
            { label: "Green", value: "green" },
          ],
        }),
        field("checkbox", "terms", {
          label: "I agree to the terms",
          mandatory: true,
          listOfValues: [{ label: "I agree to the terms", value: "yes" }],
        }),
        field("select", "country", {
          label: "Country",
          selectLabel: "Select a country",
          listOfValues: [
            { label: "England", value: "england" },
            { label: "Wales", value: "wales" },
          ],
        }),
        field("date", "dob", { label: "Date of birth", helpText: "For example, 27 3 2007" }),
        field("datetime", "appointment", { label: "Appointment date and time" }),
        field("time", "callbackTime", { label: "Callback time" }),
        field("number", "amount", { label: "Amount", prefix: "£", suffix: " per month" }),
        field("textarea", "notes", { label: "Additional notes", lengthCount: true, maximumLength: "20" }),
        field("richText", "rich", { label: "Rich notes" }),
        field("mapSingle", "location", { label: "Location" }),
        field("mapMultiple", "locations", { label: "Locations" }),
        field("line", "divider", {}),
      ]),
    ]);

    const { container } = render(<AchieveForm tree={formTree} onSubmit={onSubmit} chrome={false} wizard={false} />);

    // Sanitised HTML content: dangerous nodes and attributes are removed.
    const content = container.querySelector("[data-field-type='html']") as HTMLElement;
    expect(content.innerHTML).toContain("Read <strong>this</strong> first.");
    expect(content.innerHTML).not.toContain("<script");
    expect(content.innerHTML).not.toContain("onclick");
    expect(content.innerHTML).not.toContain("javascript:");
    expect(content.querySelector("#bad-link")).toBeNull();
    expect(within(content).getByRole("link", { name: "Good link" })).toHaveAttribute("href", "https://gov.uk");

    // Conditional field starts hidden, then is revealed by the radio choice.
    expect(screen.queryByLabelText("Email address")).toBeNull();
    await user.click(screen.getByRole("radio", { name: "Email" }));
    const email = await screen.findByLabelText("Email address");
    expect(email).toHaveClass("govuk-input");
    expect(email).toHaveAttribute("aria-describedby");
    expect(email.getAttribute("aria-describedby")).toContain("hint");

    // "Other" conditional input appears only when Other is selected.
    expect(screen.queryByLabelText("Enter other details")).toBeNull();
    await user.click(screen.getByRole("radio", { name: "Other" }));
    const other = await screen.findByLabelText("Enter other details");
    await user.type(other, "A poster");
    await user.click(screen.getByRole("radio", { name: "Search engine" }));
    expect(screen.queryByLabelText("Enter other details")).toBeNull();

    // Checkbox groups and single checkboxes.
    await user.click(screen.getByRole("checkbox", { name: "Red" }));
    await user.click(screen.getByRole("checkbox", { name: "Green" }));
    expect(screen.getByRole("checkbox", { name: "Red" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "I agree to the terms" })).not.toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: "I agree to the terms" }));

    // Select.
    const country = screen.getByLabelText("Country");
    expect(country).toHaveClass("govuk-select");
    expect(country).toHaveValue("");
    await user.selectOptions(country, "Wales");
    expect(country).toHaveValue("wales");

    // Date, datetime and time controls are split into labelled GDS inputs.
    const dobGroup = screen.getByRole("group", { name: "Date of birth" });
    await user.type(within(dobGroup).getByLabelText("Day"), "2");
    await user.type(within(dobGroup).getByLabelText("Month"), "1");
    await user.type(within(dobGroup).getByLabelText("Year"), "1990");
    expect(dobGroup.querySelectorAll(".govuk-date-input__item")).toHaveLength(3);

    const datetimeGroup = screen.getByRole("group", { name: "Appointment date and time" });
    const dtInputs = within(datetimeGroup).getAllByRole("textbox");
    await user.type(dtInputs[0]!, "25");
    await user.type(dtInputs[1]!, "12");
    await user.type(dtInputs[2]!, "2026");
    await user.type(dtInputs[3]!, "14");
    await user.type(dtInputs[4]!, "30");

    const timeGroup = screen.getByRole("group", { name: "Callback time" });
    const timeInputs = within(timeGroup).getAllByRole("textbox");
    await user.type(timeInputs[0]!, "09");
    await user.type(timeInputs[1]!, "45");

    // Number prefixes/suffixes.
    const amount = screen.getByLabelText("Amount");
    expect(amount).toHaveAttribute("inputmode", "decimal");
    expect(amount.parentElement).toHaveClass("govuk-input__wrapper");
    expect(amount.parentElement?.querySelector(".govuk-input__prefix")?.textContent).toBe("£");
    expect(amount.parentElement?.querySelector(".govuk-input__suffix")?.textContent).toBe(" per month");
    await user.type(amount, "12.50");

    // Character count.
    const notes = screen.getByLabelText("Additional notes");
    expect(screen.getByText("You have 20 characters remaining")).toBeInTheDocument();
    await user.type(notes, "Hello");
    expect(screen.getByText("You have 15 characters remaining")).toBeInTheDocument();
    expect(screen.getByText("You have 15 characters remaining")).toHaveAttribute("aria-live", "polite");

    // Rich text fallback and maps.
    expect(screen.getByLabelText("Rich notes").tagName).toBe("TEXTAREA");
    expect(screen.getByLabelText("Location").tagName).toBe("INPUT");
    expect(screen.getByLabelText("Locations").tagName).toBe("TEXTAREA");
    expect(container.querySelector(".govuk-section-break")).not.toBeNull();

    // Email condition is empty at submit -> validation; fill it and try again.
    await user.click(screen.getByRole("button", { name: "Submit" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Email address");
    await user.type(screen.getByLabelText("Email address"), "not-an-email");
    fireEvent.blur(screen.getByLabelText("Email address"));
    expect(screen.getByText(/Enter an email address in the correct format/, { selector: ".govuk-error-message" })).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Email address"));
    await user.type(screen.getByLabelText("Email address"), "sam@example.com");
    await user.click(screen.getByRole("button", { name: "Submit" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const values = (onSubmit.mock.calls[0] as unknown as [SubmitContext])[0].values;
    expect(values).toMatchObject({
      contact: "email",
      email: "sam@example.com",
      source: "search",
      source__other: "A poster",
      colours: ["red", "green"],
      terms: true,
      country: "wales",
      dob: "1990-01-02",
      appointment: "2026-12-25T14:30",
      callbackTime: "09:45",
      amount: 12.5,
      notes: "Hello",
      location: "",
      locations: "",
    });
  });

  it("supports adding and removing repeatable subform instances", async () => {
    const user = userEvent.setup();
    const itemForm = {
      formName: "Item",
      props: { id: "AF-Form-item" },
      sections: [
        section("Item details", [
          field("text", "itemName", { label: "Item name", summaryField: true }),
          field("number", "cost", { label: "Cost", prefix: "£" }),
        ]),
      ],
    };
    const formTree = tree(
      [
        section("Items", [
          field("subform", "items", {
            label: "Items",
            formId: "AF-Form-item",
            repeatable: true,
            minimumRepeats: "0",
            maximumRepeats: "2",
            buttonText: "Add another item",
            mandatory: true,
            minimumRepeatsMessage: "Add at least one item",
          }),
        ]),
      ],
      { "AF-Form-item": itemForm },
    );
    const { container } = render(<AchieveForm tree={formTree} chrome={false} />);
    expect(screen.getByText("No items have been added yet.")).toBeInTheDocument();
    const addButton = screen.getByRole("button", { name: "Add another item" });
    await user.click(addButton);
    expect(screen.getByRole("heading", { level: 3, name: "Items 1" })).toBeInTheDocument();
    const nameInputs = screen.getAllByLabelText("Item name");
    await user.type(nameInputs[0]!, "Widget");
    expect(container.querySelector(".cf-repeat-instance")).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Add another item" }));
    expect(screen.getByRole("heading", { level: 3, name: "Items 2" })).toBeInTheDocument();
    const updated = screen.getAllByLabelText("Item name");
    await user.type(updated[1]!, "Sprocket");
    expect(screen.queryByRole("button", { name: "Add another item" })).toBeNull(); // max 2 reached

    await user.click(screen.getByRole("button", { name: /Remove Items 2/ }));
    expect(screen.queryByRole("heading", { level: 3, name: "Items 2" })).toBeNull();
    expect(screen.getAllByLabelText("Item name")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Add another item" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("heading", { name: "Check your answers before sending your form" })).toBeInTheDocument();
    expect(screen.getByText("Widget")).toBeInTheDocument();
  });

  it("shows an accessible lookup error without losing the form", async () => {
    const formTree = tree([
      section("Lookup", [
        field("select", "district", {
          label: "District",
          listSource: "lookup",
          lookup: "broken",
          lookupCondition: "once",
        }),
      ]),
    ]);
    render(
      <AchieveForm
        tree={formTree}
        chrome={false}
        engineOptions={{ lookupAdapter: { lookup: async () => Promise.reject(new Error("Lookup offline")) } }}
      />,
    );
    expect(await screen.findByText(/We could not load options/)).toBeInTheDocument();
    expect(screen.getByText(/Lookup offline/)).toBeInTheDocument();
    expect(screen.getByLabelText("District")).toHaveClass("govuk-select");
  });

  it("marks sections and fields hidden at runtime when showHidden is enabled", () => {
    const form = tree([
      section("Visible section", [
        field("text", "show", { label: "Show details" }),
        field("text", "conditional", { label: "Conditional detail", displayCondition: "{show} is 'yes'" }),
        field("text", "alwaysHidden", { label: "Always hidden question", hidden: true }),
      ]),
      section(
        "Conditional section",
        [field("text", "inside_hidden", { label: "Inside hidden section" })],
        { displayCondition: "{show} is 'yes'" },
      ),
    ]);

    const hiddenPreview = render(
      <AchieveForm tree={form} showHidden wizard={false} chrome={false} showSummary={false} />,
    );
    expect(screen.getByText("Conditional detail")).toBeInTheDocument();
    expect(screen.getByText("Always hidden question")).toBeInTheDocument();
    expect(screen.getByText("Inside hidden section")).toBeInTheDocument();
    const markers = hiddenPreview.container.querySelectorAll(".cf-preview-hidden");
    expect(markers).toHaveLength(3);
    expect(screen.getAllByRole("button", { name: /Field hidden at runtime\./ })).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "Section hidden at runtime. Display condition is false: {show} is 'yes'" }),
    ).toBeInTheDocument();
    const conditionIcons = screen.getAllByRole("button", {
      name: /Display condition is false: \{show\} is 'yes'/,
    });
    expect(conditionIcons).toHaveLength(2);
    expect(screen.getByRole("button", { name: /Marked hidden in the form definition\./ })).toBeInTheDocument();
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    fireEvent.mouseEnter(conditionIcons[0]!);
    expect(screen.getByRole("tooltip")).toHaveTextContent("Display condition is false: {show} is 'yes'");
    hiddenPreview.unmount();

    const normal = render(<AchieveForm tree={form} wizard={false} chrome={false} showSummary={false} />);
    expect(normal.container.querySelectorAll(".cf-preview-hidden")).toHaveLength(0);
    expect(screen.queryByText("Conditional detail")).not.toBeInTheDocument();
    expect(screen.queryByText("Always hidden question")).not.toBeInTheDocument();
    expect(screen.queryByText("Conditional section")).not.toBeInTheDocument();
  });
});

describe("AchieveForm renderer field type and scoping fixes", () => {
  it("renders hidden, password, range and spacer fields explicitly", () => {
    let engineRef: import("@crownforms/core").AchieveFormEngine | undefined;
    const formTree = tree([
      section("All fields", [
        field("hidden", "hiddenValue", { label: "Hidden value", defaultValue: "kept", defaultType: "specific" }),
        field("password", "secret", { label: "Password" }),
        field("range", "volume", {
          label: "Volume",
          minimum: "0",
          maximum: "10",
          stepValue: "2",
          defaultValue: "4",
          defaultType: "specific",
        }),
        field("spacer", "gap", { label: "Spacer", height: "16" }),
      ]),
    ]);
    const { container } = render(
      <AchieveForm
        tree={formTree}
        chrome={false}
        wizard={false}
        showSummary={false}
        onEngineCreated={(engine) => {
          engineRef = engine;
        }}
      />,
    );

    // Hidden fields render no control but keep their engine value.
    expect(screen.queryByLabelText("Hidden value")).toBeNull();
    expect(engineRef?.getValue("hiddenValue")).toBe("kept");

    const password = screen.getByLabelText("Password");
    expect(password).toHaveAttribute("type", "password");
    expect(password).toHaveAttribute("autocomplete", "new-password");

    const range = screen.getByLabelText("Volume");
    expect(range).toHaveAttribute("type", "range");
    expect(range).toHaveAttribute("min", "0");
    expect(range).toHaveAttribute("max", "10");
    expect(range).toHaveAttribute("step", "2");
    expect(range).toHaveValue("4");
    expect(container.querySelector(".cf-range__value")?.textContent).toBe("4");
    fireEvent.change(range, { target: { value: "8" } });
    expect(container.querySelector(".cf-range__value")?.textContent).toBe("8");
    expect(engineRef?.getValue("volume")).toBe("8");

    const spacer = container.querySelector(".cf-spacer") as HTMLElement | null;
    expect(spacer).not.toBeNull();
    expect(spacer?.style.height).toBe("16px");
  });

  it("scopes radio and checkbox names across repeatable subform instances", async () => {
    const user = userEvent.setup();
    const itemForm = {
      formName: "Item",
      props: { id: "AF-Form-item" },
      sections: [
        section("Item", [
          field("radio", "choice", {
            label: "Choice",
            listOfValues: [
              { label: "Alpha", value: "a" },
              { label: "Beta", value: "b" },
            ],
          }),
          field("checkbox", "flags", {
            label: "Flags",
            listOfValues: [
              { label: "One", value: "1" },
              { label: "Two", value: "2" },
            ],
          }),
        ]),
      ],
    };
    const formTree = tree(
      [
        section("Items", [
          field("subform", "items", {
            label: "Items",
            formId: "AF-Form-item",
            repeatable: true,
            minimumRepeats: "2",
            maximumRepeats: "2",
          }),
        ]),
      ],
      { "AF-Form-item": itemForm },
    );
    const { container } = render(<AchieveForm tree={formTree} chrome={false} wizard={false} showSummary={false} />);

    const radios = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    expect(radios).toHaveLength(4);
    expect(new Set(radios.map((input) => input.getAttribute("name"))).size).toBe(2);
    await user.click(radios[0]!);
    expect(radios[0]).toBeChecked();
    expect(radios[2]).not.toBeChecked();

    const checkboxes = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    expect(checkboxes).toHaveLength(4);
    expect(new Set(checkboxes.map((input) => input.getAttribute("name"))).size).toBe(2);
  });

  it("targets the rendered first radio input for single-choice radio errors", async () => {
    const user = userEvent.setup();
    const formTree = tree([
      section("One", [
        field("radio", "only", {
          label: "Only choice",
          mandatory: true,
          mandatoryMessage: "Choose the option",
          listOfValues: [{ label: "Yes", value: "yes" }],
        }),
      ]),
    ]);
    render(<AchieveForm tree={formTree} chrome={false} />);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    const summary = await screen.findByRole("alert");
    const link = within(summary).getByRole("link", { name: "Choose the option" });
    const targetId = link.getAttribute("href")!.slice(1);
    const target = document.getElementById(targetId);
    expect(target).not.toBeNull();
    expect(target?.getAttribute("type")).toBe("radio");
    expect(targetId).toBe("cf-only-1");
  });

  it("treats a single checkbox with allowOther as a checkbox group", async () => {
    const user = userEvent.setup();
    const formTree = tree([
      section("One", [
        field("checkbox", "singleOther", {
          label: "Single with other",
          allowOther: true,
          listOfValues: [{ label: "Only option", value: "only" }],
        }),
      ]),
    ]);
    render(<AchieveForm tree={formTree} chrome={false} wizard={false} />);
    const option = await screen.findByRole("checkbox", { name: "Only option" });
    const other = screen.getByRole("checkbox", { name: "Other" });
    await user.click(option);
    await user.click(other);
    expect(option).toBeChecked();
    expect(other).toBeChecked();
  });
});
