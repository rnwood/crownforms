import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";

async function chooseMenu(page: Page, scope: Locator, buttonName: string, optionName: string | RegExp) {
  await scope.getByRole("button", { name: buttonName }).click();
  await page.getByRole("menuitemradio", { name: optionName }).click();
}

async function seriousViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return results.violations.filter((violation) => violation.impact === "critical" || violation.impact === "serious");
}

test.describe("CrownForms playground", () => {
  test("landing page lists the public corpus and passes automated accessibility checks", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle("CrownForms playground");
    await expect(page.getByRole("heading", { level: 1, name: "CrownForms playground" })).toBeVisible();
    await expect(page.getByText("public forms", { exact: true })).toBeVisible();
    await expect(page.locator(".cf-corpus-table tbody tr")).toHaveCount(17);
    await expect(page.getByRole("link", { name: "Submit a new Highways request", exact: true })).toBeVisible();

    // Filtering is an accessible, live-region status.
    const filter = page.getByLabel("Filter forms");
    await filter.fill("school meals");
    await expect(page.getByRole("status").filter({ hasText: "Showing 1 of 17 forms" })).toBeVisible();
    await filter.fill("");
    await expect(page.getByRole("status").filter({ hasText: "Showing 17 of 17 forms" })).toBeVisible();

    // GOV.UK chrome is present and interactive.
    await expect(page.locator(".govuk-header__logotype")).toBeVisible();
    await expect(page.locator(".govuk-phase-banner")).toContainText("alpha");
    await expect(page.locator(".govuk-footer")).toContainText("Open Government Licence v3.0");

    expect(await seriousViolations(page)).toEqual([]);
  });

  test("opens a corpus form through client-side navigation and preserves deep links", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "Request a new or replacement bin", exact: true }).click();
    await expect(page).toHaveURL(/\/\?form=form-004$/);
    await expect(page.getByRole("heading", { level: 1, name: "Request details" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Playground controls" })).toBeVisible();
    await expect(page.getByText(/Sample form-004/)).toBeVisible();

    // Deep link loads directly.
    await page.goto("/?form=form-004");
    await expect(page.getByRole("heading", { level: 1, name: "Request details" })).toBeVisible();

    // Browser back returns to the landing page.
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1, name: "CrownForms playground" })).toBeVisible();

    // Unknown corpus ID shows a recoverable error page.
    await page.goto("/?form=does-not-exist");
    await expect(page.getByRole("heading", { name: "This form could not be loaded" })).toBeVisible();
    await page.getByRole("link", { name: "Return to the list of public forms" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "CrownForms playground" })).toBeVisible();
  });

  test("completes a real three-section public form, including subforms, validation, summary and confirmation", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/?form=form-006");
    await expect(page).toHaveTitle(/Housing disrepair enquiry/);
    await expect(page.getByRole("heading", { level: 1, name: "Your data" })).toBeVisible();
    await expect(page.getByText("Section 1 of 3")).toBeVisible();

    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Enquiry details" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Landlord or agent details" })).toBeVisible();
    await expect(page.getByRole("group", { name: "Landlord or agent details" })).toBeVisible();

    // This section has no Phase 1 axe issues in the live browser.
    expect(await seriousViolations(page)).toEqual([]);

    // Validation focuses the error summary and describes invalid controls.
    await page.getByRole("button", { name: "Continue" }).click();
    const errorSummary = page.locator("#cf-error-summary");
    await expect(errorSummary).toBeVisible();
    await expect(errorSummary).toBeFocused();
    await expect(errorSummary.getByRole("link", { name: "Number and ages of occupants" })).toBeVisible();
    await expect(page.getByLabel("Number and ages of occupants")).toHaveAttribute("aria-invalid", "true");

    await page.getByLabel("Number and ages of occupants").fill("2 adults, 3 children aged 4, 7 and 10");
    await page
      .getByLabel("Description of property, number of bedrooms")
      .fill("Three bedroom terraced house, two bedrooms affected by damp");
    await page
      .getByLabel("Nature and location of the disrepairs eg mould growth in the bathroom")
      .fill("Mould growth on the bathroom ceiling and bedroom window wall");
    await page.getByRole("radio", { name: "Yes" }).check();
    // Selecting Yes reveals conditional date and textarea fields in the real definition.
    const contactDate = page.getByRole("group", { name: "What date?" });
    await contactDate.getByLabel("Day").fill("20");
    await contactDate.getByLabel("Month").fill("12");
    await contactDate.getByLabel("Year").fill("2026");
    await page.getByLabel("What was your landlord's response?").fill("They said they would arrange a repair visit.");

    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toBeVisible();
    await expect(page.getByText("Section 3 of 3")).toBeVisible();

    await page.getByLabel("First name").fill("Sam");
    await page.getByLabel("Last name").fill("Taylor");
    await page.getByLabel("Email address").fill("sam.taylor@example.com");
    await page.getByLabel("Phone number").fill("01632 960123");
    await page.getByLabel("House number").fill("12");
    await page.getByLabel("Street").fill("Test Street");
    await page.getByLabel("Town").fill("Chester");
    await page.getByLabel("Postcode").fill("CH1 1AA");

    // Back and forward keep answers.
    await page.getByRole("link", { name: "Back" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Enquiry details" })).toBeVisible();
    await expect(page.getByLabel("Number and ages of occupants")).toHaveValue("2 adults, 3 children aged 4, 7 and 10");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();

    // Check your answers.
    await expect(page.getByRole("heading", { level: 1, name: "Check your answers before sending your form" })).toBeVisible();
    const summaryList = page.locator(".cf-summary-section");
    await expect(summaryList.getByText("Three bedroom terraced house, two bedrooms affected by damp", { exact: true })).toBeVisible();
    await expect(summaryList.getByText("CH1 1AA", { exact: true })).toBeVisible();
    await expect(summaryList.getByText("Not answered")).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Change/ }).first()).toBeVisible();

    // Changing an answer returns to the owning section.
    await page.getByRole("link", { name: "Change First name" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toBeVisible();
    await page.getByLabel("Town").fill("Ellesmere Port");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Check your answers before sending your form" })).toBeVisible();
    await expect(page.locator(".cf-summary-section").getByText("Ellesmere Port", { exact: true })).toBeVisible();

    // Submit -> confirmation panel and local mock reference.
    await page.getByRole("button", { name: "Submit" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Form submitted" })).toBeVisible();
    await expect(page.locator(".govuk-panel--confirmation")).toContainText(/CF-\d{6}/);
    await expect(page.getByText(/Nothing was sent to the original council/)).toBeVisible();

    // The live state inspector remains available on the confirmation page.
    await page.getByText("Inspect live form state").click();
    await expect(page.locator("#live-state")).toContainText("Last local submission");
    await expect(page.locator("#live-state")).toContainText("Housing disrepair enquiry");

    // Start again resets the form.
    await page.getByRole("button", { name: "Start again" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Your data" })).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByLabel("Number and ages of occupants")).toHaveValue("");
  });

  test("edits an existing form with highlighted formulas, autocomplete and a visual expression builder", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/?form=form-006&view=designer");
    await expect(page.getByText("CrownForms designer")).toBeVisible();
    await expect(page.getByText("Editing local copy")).toBeVisible();
    await expect(page.getByText(/Full designer — edits stay in this browser/)).toBeVisible();
    await expect(page.getByText("Housing disrepair enquiry").first()).toBeVisible();

    // The structure tree exposes sections, fields and subform children.
    const structure = page.getByRole("tree", { name: "Form structure" });
    await expect(structure).toBeVisible();
    await expect(structure.getByText("Enquiry details", { exact: true })).toBeVisible();
    await expect(structure.getByText("Landlord or agent details", { exact: true })).toBeVisible();

    // Filter to a conditional field and edit it through the Fluent inspector.
    const filter = page.getByLabel("Filter structure");
    await filter.fill("What date?");
    await structure.getByText("What date?", { exact: true }).click();
    const labelInput = page.getByLabel("Label", { exact: true });
    await expect(labelInput).toHaveValue("What date?");
    await expect(labelInput).not.toHaveAttribute("readonly");
    await expect(page.getByLabel("Data name", { exact: true })).toHaveValue("date");
    await expect(page.getByRole("button", { name: "Field type" })).toContainText("Date (date)");

    // Conditions show only the current formula until the edit dialog is opened.
    await page.getByRole("tab", { name: /Logic & validation/ }).click();
    const conditionCard = page.locator('[data-condition-key="displayCondition"]');
    await expect(conditionCard.getByText("Display condition", { exact: true })).toBeVisible();
    await expect(conditionCard.getByLabel("Display condition current formula")).toHaveText("{contact} is 'yes'");
    await expect(page.getByRole("textbox", { name: "Display condition formula", exact: true })).toHaveCount(0);
    await expect(page.locator('[data-condition-key]')).toHaveCount(4);

    // Dialog edits are draft until applied; Cancel discards changes.
    await page.getByRole("button", { name: "Edit Mandatory condition" }).click();
    const cancelDialog = page.getByRole("dialog");
    await cancelDialog.getByRole("textbox", { name: "Mandatory condition formula", exact: true }).fill("{contact} is 'yes'");
    await cancelDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(cancelDialog).toHaveCount(0);
    await expect(page.locator('[data-condition-key="mandatoryCondition"]').getByText("Not set", { exact: true })).toBeVisible();

    // A saved condition updates its card summary and can be removed in the dialog.
    await page.getByRole("button", { name: "Edit Read-only condition" }).click();
    const readOnlyDialog = page.getByRole("dialog");
    await readOnlyDialog.getByRole("textbox", { name: "Read-only condition formula", exact: true }).fill("{contact} is 'no'");
    await readOnlyDialog.getByRole("button", { name: "Apply condition" }).click();
    const readOnlyCard = page.locator('[data-condition-key="readonlyCondition"]');
    await expect(readOnlyCard.getByLabel("Read-only condition current formula")).toHaveText("{contact} is 'no'");
    await page.getByRole("button", { name: "Edit Read-only condition" }).click();
    const removeDialog = page.getByRole("dialog");
    await removeDialog.getByRole("button", { name: "Remove condition" }).click();
    await expect(removeDialog).toHaveCount(0);
    await expect(readOnlyCard.getByText("Not set", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Edit Display condition" }).click();
    const conditionDialog = page.getByRole("dialog");
    await expect(conditionDialog.getByRole("heading", { name: "Edit display condition" })).toBeVisible();

    // Formula editor in the dialog: highlighted syntax, validation, live preview.
    const formula = conditionDialog.getByRole("textbox", { name: "Display condition formula", exact: true });
    await expect(formula).toHaveValue('{contact} is \'yes\'');
    await expect(conditionDialog.locator(".expr-token").first()).toHaveText("{contact}");
    await expect(conditionDialog.locator(".expr-keyword").first()).toHaveText("is");
    await expect(conditionDialog.locator(".expr-string").first()).toHaveText("'yes'");
    await expect(conditionDialog.getByText("Valid expression")).toBeVisible();
    await expect(conditionDialog.getByText(/Currently: false/)).toBeVisible();

    // Context-aware token autocomplete ranks path matches and inserts with Enter.
    await formula.click();
    await formula.fill("{con");
    const suggestionList = page.getByRole("listbox", { name: "Display condition suggestions" });
    await expect(suggestionList).toBeVisible();
    await expect(suggestionList.getByRole("option").first()).toContainText("{contact}");
    await page.keyboard.press("Enter");
    await expect(formula).toHaveValue("{contact}");
    await page.keyboard.type(" is 'yes'");
    await expect(formula).toHaveValue("{contact} is 'yes'");

    // Function autocomplete outside braces after an operator.
    await formula.fill("{contact} is 'yes' a");
    await expect(suggestionList.getByRole("option").first()).toContainText("and");
    await page.keyboard.press("Escape");
    await formula.fill("{contact} is 'yes'");

    // Integrated formula help inserts tokens and functions at the caret.
    const helpTabs = conditionDialog.getByRole("tablist", { name: "Display condition formula help" });
    await helpTabs.getByRole("tab", { name: "Functions" }).click();
    await expect(conditionDialog.getByText("if(condition, whenTrue, whenFalse)").first()).toBeVisible();
    await helpTabs.getByRole("tab", { name: "Fields & tokens" }).click();
    await expect(conditionDialog.getByRole("button", { name: "{contact}", exact: true }).first()).toBeVisible();

    // Visual builder: edit an existing rule inline in the dialog, then add
    // function operands and a nested ANY group inside the top-level ALL group.
    await conditionDialog.getByRole("button", { name: "Open visual builder for Display condition" }).click();
    const dialog = conditionDialog.getByRole("region", { name: "Display condition visual builder" });
    await expect(dialog.getByRole("heading", { name: /Visual expression builder/ })).toBeVisible();
    const rootGroup = dialog.getByTestId("builder-group").first();
    const firstCondition = rootGroup.getByTestId("builder-condition").nth(0);
    await expect(firstCondition.getByRole("button", { name: "Left operand identifier" })).toContainText("contact");
    await expect(firstCondition.getByRole("button", { name: "Condition operator" })).toContainText("is (is)");
    await expect(firstCondition.getByLabel("Right operand value")).toHaveValue("yes");
    await firstCondition.getByLabel("Right operand value").fill("no");

    // Second root condition: count({contact}) > '0' using a function call with an identifier argument.
    await rootGroup.getByRole("button", { name: "Add condition" }).click();
    const secondCondition = rootGroup.getByTestId("builder-condition").nth(1);
    await chooseMenu(page, secondCondition, "Left operand type", "Function call");
    await expect(secondCondition.getByRole("button", { name: "Left operand function" })).toContainText("count");
    await chooseMenu(page, secondCondition, "Left operand argument 1 type", "Identifier (field or token)");
    await chooseMenu(
      page,
      secondCondition,
      "Left operand argument 1 identifier",
      /^Have you contacted you landlord\? — \{contact\}$/,
    );
    await chooseMenu(page, secondCondition, "Condition operator", /is greater than \(>\)/);
    await secondCondition.getByLabel("Right operand value").fill("0");

    // Nested ANY group inside the root ALL group.
    await rootGroup.getByRole("button", { name: "Add nested group" }).click();
    const nestedGroup = rootGroup.getByTestId("builder-group").last();
    await chooseMenu(page, nestedGroup, "Group match mode", "Any condition (or)");
    const thirdCondition = nestedGroup.getByTestId("builder-condition").nth(0);
    await chooseMenu(
      page,
      thirdCondition,
      "Left operand identifier",
      /^Number and ages of occupants — \{occupant\}$/,
    );
    await chooseMenu(page, thirdCondition, "Condition operator", /contains \(ignore case\) \(icontains\)/);
    await thirdCondition.getByLabel("Right operand value").fill("child");

    // Boolean function call as a condition: startsWith({landlordDetails/postcode}, 'CH').
    await nestedGroup.getByRole("button", { name: "Add condition" }).click();
    const fourthCondition = nestedGroup.getByTestId("builder-condition").nth(1);
    await chooseMenu(page, fourthCondition, "Left operand type", "Function call");
    await chooseMenu(page, fourthCondition, "Left operand function", /^startsWith — startsWith\(text, prefix\)/);
    await chooseMenu(page, fourthCondition, "Left operand argument 1 type", "Identifier (field or token)");
    await chooseMenu(
      page,
      fourthCondition,
      "Left operand argument 1 identifier",
      /^Postcode — \{landlordDetails\/postcode\}$/,
    );
    await fourthCondition.getByLabel("Left operand argument 2 value").fill("CH");
    await chooseMenu(page, fourthCondition, "Condition operator", /is true \(boolean function result\)/);

    const generated =
      "({contact} is 'no' and count({contact}) > '0' and ({occupant} icontains 'child' or startsWith({landlordDetails/postcode}, 'CH')))";
    await expect(dialog.getByLabel("Generated expression")).toHaveValue(generated);
    await dialog.getByRole("button", { name: "Apply expression" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(formula).toHaveValue(generated);
    await expect(conditionDialog.getByText("Valid expression")).toBeVisible();
    await expect(conditionDialog.locator(".expr-function").first()).toHaveText("count");
    await expect(conditionDialog.locator(".expr-function").nth(1)).toHaveText("startsWith");
    await expect(conditionDialog.locator(".expr-keyword").first()).toHaveText("is");

    // Applying the dialog updates the simple formula summary on the condition card.
    await conditionDialog.getByRole("button", { name: "Apply condition" }).click();
    await expect(conditionDialog).toHaveCount(0);
    await expect(conditionCard.getByLabel("Display condition current formula")).toHaveText(generated);
    await expect(page.getByRole("textbox", { name: "Display condition formula", exact: true })).toHaveCount(0);

    // JSON tab reflects the edited expression and remains read-only.
    await page.getByRole("tab", { name: "JSON" }).click();
    await expect(page.getByLabel("Raw definition JSON")).toHaveValue(/count\(\{contact\}\)/);
    await expect(page.getByLabel("Raw definition JSON")).toHaveValue(/startsWith\(\{landlordDetails\/postcode\}, 'CH'\)/);
    await expect(page.getByLabel("Raw definition JSON")).toHaveAttribute("readonly", "");

    // Choices tab: rename a stored choice label and add a new choice.
    await filter.fill("contact");
    await structure.getByText("Have you contacted you landlord?", { exact: true }).click();
    await page.getByRole("tab", { name: "Choices" }).click();
    await expect(page.getByLabel("Choice 1 label")).toHaveValue("Yes");
    await expect(page.getByLabel("Choice 2 value")).toHaveValue("no");
    await page.getByLabel("Choice 2 label").fill("No, not yet");
    await page.getByRole("button", { name: "Add choice" }).click();
    await expect(page.getByLabel("Choice 3 value")).toHaveValue("option3");
    await page.getByRole("button", { name: "Delete choice 3" }).click();
    await expect(page.getByLabel("Choice 3 value")).toHaveCount(0);

    // Subform references can be edited through the same inspector.
    await filter.fill("Landlord or agent details");
    await structure.getByText("Landlord or agent details", { exact: true }).click();
    await page.getByRole("tab", { name: "Overview" }).click();
    await expect(page.getByLabel("Subform display name", { exact: true })).toHaveValue(
      "SF Non-Mandatory Customer Details (Master External)",
    );
    await expect(page.getByRole("button", { name: "Subform definition" })).toContainText("SF Non-Mandatory Customer Details");
    await expect(page.getByRole("switch", { name: "Repeatable (multiple entries)" })).not.toBeChecked();

    // The Fluent mode switch updates the GDS preview without losing the designer.
    await page.getByRole("tab", { name: "Compatibility" }).click();
    await expect(page).toHaveURL(/mode=compatibility/);
    await expect(page.getByTestId("live-preview").locator(".cf-mode-compatibility")).toBeVisible();

    // Previewing a dirty definition auto-saves a draft and preserves the chosen mode.
    await page.getByRole("button", { name: "Preview form" }).click();
    await expect(page).toHaveURL(/form=draft/);
    await expect(page).not.toHaveURL(/view=designer/);
    await expect(page.locator(".cf-mode-compatibility")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Housing disrepair enquiry" })).toBeVisible();
    await expect(page.getByText("Local designer draft")).toBeVisible();

    // From preview, the "Open designer" control returns to the saved draft.
    await page.getByRole("button", { name: "Open designer" }).click();
    await expect(page).toHaveURL(/view=designer/);
    await expect(page.getByText("CrownForms designer")).toBeVisible();
    await expect(page.getByText("Draft saved")).toBeVisible();
    await page.getByRole("tab", { name: "GDS default" }).click();
    await expect(page).not.toHaveURL(/mode=compatibility/);
    await page.getByRole("button", { name: "Preview form" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Your data" })).toBeVisible();
    await expect(page.locator(".cf-mode-compatibility")).toHaveCount(0);
  });

  test("inspects the current preview form instance inside the designer preview panel", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/?form=form-006&view=designer");
    await expect(page.getByText("CrownForms designer")).toBeVisible();
    const preview = page.getByTestId("live-preview");
    await expect(preview).toBeVisible();

    // Enter data in the live preview instance, including a conditional field.
    await preview.getByLabel("Number and ages of occupants").fill("2 adults, 3 children");
    await preview.getByRole("radio", { name: "Yes" }).check();
    await expect(preview.getByRole("group", { name: "What date?" })).toBeVisible();

    // The inspector replaces the preview area and reads the same preview engine instance.
    await page.getByRole("button", { name: "Inspect live form state" }).click();
    await expect(preview).toBeHidden();
    const inspector = page.getByTestId("designer-live-state");
    await expect(inspector).toBeVisible();
    await expect(page.getByText("Current preview form instance")).toBeVisible();
    await expect(inspector).toContainText("sections visible");
    const values = inspector.getByLabel("Current form values as JSON");
    await expect(values).toContainText('"occupant": "2 adults, 3 children"');
    await expect(values).toContainText('"contact": "yes"');
    await expect(page.getByRole("button", { name: "Back to live preview" })).toBeVisible();

    // Returning to live preview keeps the current answers.
    await page.getByRole("button", { name: "Back to live preview" }).click();
    await expect(preview).toBeVisible();
    await expect(preview.getByLabel("Number and ages of occupants")).toHaveValue("2 adults, 3 children");
    await expect(preview.getByRole("group", { name: "What date?" })).toBeVisible();

    // Reset preview from the inspector returns to a clean preview.
    await page.getByRole("button", { name: "Inspect live form state" }).click();
    await page.getByRole("button", { name: "Reset preview" }).click();
    await expect(preview).toBeVisible();
    await expect(inspector).toHaveCount(0);
    await expect(preview.getByLabel("Number and ages of occupants")).toHaveValue("");
  });

  test("creates a new form/service, edits fields, saves a draft, reloads it and previews it", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/?form=form-006&view=designer");
    await expect(page.getByText("CrownForms designer")).toBeVisible();

    await page.getByRole("button", { name: "New form" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "New form or service" })).toBeVisible();
    await dialog.getByLabel("Form / service name").fill("Blue badge renewal");
    await dialog.getByLabel("Description").fill("Order a replacement parking badge");
    await dialog.getByRole("button", { name: "Create form" }).click();

    await expect(page).toHaveURL(/form=draft/);
    await expect(page.getByText("Draft saved")).toBeVisible();
    await expect(page.getByText("Blue badge renewal").first()).toBeVisible();
    const structure = page.getByRole("tree", { name: "Form structure" });
    await expect(structure.getByText("Your name", { exact: true })).toBeVisible();

    // Edit the generated starter question.
    await structure.getByText("Your name", { exact: true }).click();
    await page.getByLabel("Label", { exact: true }).fill("Full name");
    await page.getByLabel("Help text", { exact: true }).fill("As shown on your badge");
    await page.getByRole("switch", { name: "Required (mandatory)" }).click();

    // Add another field, rename it and change its type.
    await page.getByRole("button", { name: "Add field", exact: true }).click();
    await page.getByLabel("Label", { exact: true }).fill("Badge number");
    await page.getByRole("button", { name: "Field type" }).click();
    await page.getByRole("menuitemradio", { name: "Number (number)" }).click();
    await page.getByRole("tab", { name: /Logic & validation/ }).click();
    const mandatoryConditionCard = page.locator('[data-condition-key="mandatoryCondition"]');
    await expect(mandatoryConditionCard.getByText("Not set", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Edit Mandatory condition" }).click();
    const conditionDialog = page.getByRole("dialog");
    await expect(
      conditionDialog.getByRole("textbox", { name: "Mandatory condition formula", exact: true }),
    ).toBeVisible();
    await conditionDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(conditionDialog).toHaveCount(0);

    // Live preview reflects both edits.
    const preview = page.getByTestId("live-preview");
    await expect(preview.getByText("Full name", { exact: true })).toBeVisible();
    await expect(preview.getByText("Badge number", { exact: true })).toBeVisible();
    await expect(preview.getByText("As shown on your badge", { exact: true })).toBeVisible();

    // Save, reload from local draft storage, and confirm persistence.
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByText("Draft saved").first()).toBeVisible();
    await page.reload();
    await expect(page.getByText("CrownForms designer")).toBeVisible();
    await expect(page.getByTestId("live-preview").getByText("Full name", { exact: true })).toBeVisible();
    await expect(page.getByTestId("live-preview").getByText("Badge number", { exact: true })).toBeVisible();
    await expect(structure.getByText("Full name", { exact: true })).toBeVisible();

    // Export produces a portable JSON tree, and preview opens as a normal GDS page.
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("blue-badge-renewal.achieve.json");

    await page.getByRole("button", { name: "Preview form" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Blue badge renewal" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Full name" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Badge number" })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test("switches to compatibility layout, honours source hints and submits on one page", async ({ page }) => {
    await page.goto("/?form=form-003");
    await expect(page.getByRole("heading", { level: 1, name: "Your bin collection" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue" })).toBeVisible();

    await page.getByRole("button", { name: "Compatibility layout" }).click();
    await expect(page).toHaveURL(/mode=compatibility/);
    await expect(page.locator(".cf-mode-compatibility")).toBeVisible();
    await expect(page.getByText(/Compatibility layout is on/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Submit" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue" })).toHaveCount(0);
    await expect(page.getByLabel("Postcode", { exact: true })).toBeVisible();

    // Switching back returns to the GDS wizard without leaving the page.
    await page.getByRole("button", { name: "GDS default" }).click();
    await expect(page).not.toHaveURL(/mode=compatibility/);
    await expect(page.getByRole("button", { name: "Continue" })).toBeVisible();

    // Compatibility mode on a multi-section form shows all sections.
    await page.goto("/?form=form-004&mode=compatibility");
    await expect(page.locator(".cf-mode-compatibility")).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Request details" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Your details" })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test("converts GOSS and Jadu definitions into the common model and completes a common-format wizard", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    const imports = page.locator("#platform-imports");
    await expect(imports.getByRole("heading", { name: "GOSS, Jadu and Power Pages imports in the common format" })).toBeVisible();
    await expect(imports.getByRole("link", { name: "Online Self Assessment", exact: true })).toBeVisible();
    await expect(imports.getByRole("link", { name: "Order replacement bins, boxes, bags and caddies - Beta", exact: true })).toBeVisible();
    await expect(imports.getByRole("link", { name: "Blue Badge Application", exact: true })).toBeVisible();
    await expect(imports.getByRole("link", { name: "Service Application", exact: true })).toBeVisible();
    await expect(imports.getByText(/Converted totals: 28 forms/)).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);

    await imports.getByRole("link", { name: "Blue Badge Application", exact: true }).click();
    await expect(page).toHaveURL(/\/\?form=form%3Ajadu-blue-badge$/);
    await expect(page).toHaveTitle(/Blue Badge Application - CrownForms preview/);
    await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toBeVisible();
    await expect(page.getByText("Jadu XFP converted on load to crownforms/form v1.0")).toBeVisible();
    await expect(page.getByRole("button", { name: "Restart form" })).toBeVisible();
    expect(
      await page.evaluate(
        () => typeof (window as unknown as { crownForms?: { setFieldValue?: unknown } }).crownForms?.setFieldValue,
      ),
    ).toBe("function");
    expect(await page.evaluate(() => document.querySelector("[data-form-id]") !== null)).toBe(true);

    await page.getByRole("button", { name: "Continue" }).click();
    const summary = page.locator(".govuk-error-summary");
    await expect(summary).toBeVisible();
    await expect(summary).toBeFocused();
    await expect(summary.getByRole("link", { name: "Enter Full Name" })).toBeVisible();
    await expect(page.getByLabel("Full Name")).toHaveClass(/govuk-input--error/);

    await page.getByLabel("Full Name").fill("Ada Lovelace");
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { crownForms?: { getFieldValue: (key: string) => unknown } }).crownForms?.getFieldValue(
            "full_name",
          ),
      ),
    ).toBe("Ada Lovelace");
    await page.getByLabel("Email Address").fill("ada@example.gov.uk");
    await page.getByLabel("Date of Birth").fill("1815-12-10");
    await expect(summary).toHaveCount(0);
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.getByRole("heading", { level: 1, name: "Your address" })).toBeVisible();
    await page.getByLabel("Address Line 1").fill("1 High Street");
    await page.getByLabel("Postcode").fill("RG1 1AA");
    await page.getByLabel("Country").selectOption("Wales");
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.getByRole("heading", { level: 1, name: "Your circumstances" })).toBeVisible();
    await page.getByRole("radio", { name: "Yes" }).check();
    await page.getByRole("checkbox", { name: "PIP" }).check();
    await page.getByRole("checkbox", { name: "DLA" }).check();
    await page.getByLabel("Additional information").fill("Needs a blue badge.");
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.getByRole("heading", { level: 1, name: "Check your answers" })).toBeVisible();
    await expect(page.getByText("Ada Lovelace")).toBeVisible();
    await expect(page.getByText("Wales")).toBeVisible();
    await expect(page.getByText("PIP, DLA")).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);

    await page.getByRole("button", { name: "Submit" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Application complete" })).toBeVisible();
    await expect(page.getByText(/^CF-\d{6}$/)).toBeVisible();
    await expect(page.getByText("This preview runs entirely in your browser.")).toBeVisible();
    await page.getByText("Submission payload").click();
    await expect(page.locator("#form-submission pre")).toContainText('"full_name": "Ada Lovelace"');
    await expect(page.locator("#form-submission pre")).toContainText('"which_benefits_do_you_receive"');
    expect(await seriousViolations(page)).toEqual([]);
  });

  test("renders converted GOSS iCM forms with handler-derived visibility", async ({ page }) => {
    await page.goto(`/?form=${encodeURIComponent("form:goss-rwrbinorderv2")}`);
    await expect(page.getByRole("heading", { level: 1, name: "CUSTOMERDETAILS" })).toBeVisible();
    await expect(page.getByText(/GOSS iCM converted on load/)).toBeVisible();
    await expect(page.getByLabel("Other Title")).toHaveCount(0);
    await page.getByLabel("Title", { exact: true }).selectOption("Other");
    await expect(page.getByLabel("Other Title")).toBeVisible();
    await page.getByLabel("Title", { exact: true }).selectOption("Mr");
    await expect(page.getByLabel("Other Title")).toHaveCount(0);
    expect(await seriousViolations(page)).toEqual([]);

    await page.goto(`/?form=${encodeURIComponent("form:goss-cchsonlineassesmentv2")}`);
    await expect(page.getByRole("heading", { level: 1, name: "Questions" })).toBeVisible();
    await expect(page.getByText("Getting ready to go in")).toHaveCount(0);
    await page.getByRole("checkbox", { name: "Planning for a stay in hospital" }).check();
    await expect(page.getByText("Getting ready to go in")).toBeVisible();
  });

  test("visualises converted Power Pages flows in the React Flow designer and edits conditions", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/?form=form%3Apowerpages-service-application&view=flow");
    await expect(page.getByRole("heading", { level: 1, name: "Service Application" })).toBeVisible();
    await expect(page.getByTestId(/^flow-node-/)).toHaveCount(5);
    await expect(page.locator(".react-flow__node").filter({ hasText: "1 - Applicant Details" })).toBeVisible();
    const conditionNode = page.locator(".react-flow__node").filter({ hasText: "2 - Eligible?" });
    await expect(conditionNode).toBeVisible();
    // Rendered as a clean top-to-bottom flow with non-overlapping stage cards and separate edges.
    await expect(page.locator(".react-flow__edge")).toHaveCount(4);
    const boxes = await page.locator(".react-flow__node").evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      }),
    );
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlapX = a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1;
        const overlapY = a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1;
        expect(overlapX && overlapY, `nodes ${i} and ${j} overlap`).toBe(false);
      }
    }
    await conditionNode.click();
    await expect(page.getByLabel("Stage condition formula", { exact: true })).toHaveValue("pqvd_eligible == true");
    await expect(page.getByLabel("Route 1 condition formula", { exact: true })).toHaveValue("pqvd_eligible == true");
    await expect(page.getByRole("button", { name: "Open visual builder for Stage condition" })).toBeVisible();
    await expect(page.getByText("Valid expression").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Power Pages schema" })).toBeVisible();
    await page.getByLabel("Stage title").fill("2 - Eligibility check");
    await expect(page.locator(".react-flow__node").filter({ hasText: "2 - Eligibility check" })).toBeVisible();
    await page.getByLabel("Stage condition formula", { exact: true }).fill("pqvd_eligible == true and pqvd_householdsize > 0");
    await expect(page.getByLabel("Route 1 condition formula", { exact: true })).toHaveValue("pqvd_eligible == true and pqvd_householdsize > 0");

    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export form JSON" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("22222222-2222-4222-8222-222222222222.crownforms.json");

    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByText(/Draft saved/)).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test("builds a common multi-stage service with fields, a condition and an action in React Flow", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/");
    await page.getByRole("link", { name: "New service flow (React Flow)" }).click();
    await expect(page).toHaveURL(/form=form%3Anew&view=flow/);
    await expect(page.locator(".react-flow__node")).toHaveCount(2);

    const formNode = page.locator(".react-flow__node").filter({ hasText: "Your details" });
    await formNode.click();
    await expect(page.getByLabel("Stage title")).toHaveValue("Your details");
    await page.getByLabel("Stage title").fill("Your details and eligibility");
    await expect(formNode).toContainText("Your details and eligibility");
    await expect(page.getByLabel("Field 1 label")).toHaveValue("Your name");
    await page.getByLabel("Field 1 label").fill("Applicant name");
    await page.getByRole("button", { name: "Add field", exact: true }).click();
    await page.getByLabel("Field 2 label").fill("Additional details");

    await page.getByRole("button", { name: "Add condition", exact: true }).click();
    await expect(page.locator(".react-flow__node")).toHaveCount(3);
    await page.getByLabel("Stage title").fill("Eligibility check");
    await page.getByLabel("Stage condition formula", { exact: true }).fill("full_name != ''");
    await expect(page.getByText("Valid expression").first()).toBeVisible();
    await page.getByRole("button", { name: "Open visual builder for Stage condition" }).click();
    await expect(page.getByText(/Visual expression builder/)).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();

    const inspector = page.getByRole("complementary", { name: "Flow inspector" });
    await page.locator(".react-flow__node").filter({ hasText: "Confirmation" }).click();
    await inspector.getByRole("button", { name: "Add action", exact: true }).click();
    await inspector.getByRole("button", { name: "Action 1 type" }).click();
    await page.getByRole("menuitemradio", { name: "message", exact: true }).click();
    await inspector.getByLabel("Action 1 message").fill("Your application has been received.");

    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByText(/Draft saved/)).toBeVisible();
    await page.getByRole("button", { name: "Preview flow" }).click();
    await expect(page).toHaveURL(/form=form%3Alocal%3A/);
    await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toBeVisible();
    await page.getByLabel("Applicant name").fill("Ada Lovelace");
    await page.getByLabel("Additional details").fill("Prefers email contact");
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.getByRole("heading", { level: 1, name: "Check your answers" })).toBeVisible();
    await expect(page.getByText("Ada Lovelace")).toBeVisible();
    await expect(page.getByText("Prefers email contact")).toBeVisible();
    await page.getByRole("button", { name: "Submit" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Application complete" })).toBeVisible();
    await expect(page.getByText("Thank you for submitting New service.")).toBeVisible();
    await page.getByText("Submission payload").click();
    await expect(page.locator("#form-submission pre")).toContainText('"type": "message"');
    await expect(page.locator("#form-submission pre")).toContainText("Your application has been received.");
    await expect(page.locator("#form-submission pre")).toContainText("stage-condition-1");
    expect(await seriousViolations(page)).toEqual([]);
  });

  test("imports a common-format JSON definition into the React Flow designer and jumps to implementation warnings", async ({ page }) => {
    await page.goto("/?form=form%3Anew&view=flow");
    await expect(page.locator(".react-flow__node")).toHaveCount(2);
    const imported = {
      format: "crownforms/form",
      version: "1.0",
      id: "imported-service",
      name: "Imported service",
      title: "Imported service",
      sections: [
        {
          id: "imported_section",
          title: "Imported step",
          fields: [{ key: "applicant", type: "text", label: "Applicant", visibleWhen: "coords(applicant) != ''" }],
        },
      ],
      flow: {
        start: "imported_stage",
        stages: [
          { id: "imported_stage", title: "Imported step", type: "form", sectionId: "imported_section", next: "done" },
          { id: "done", title: "Done", type: "confirmation" },
        ],
      },
      metadata: {
        scripts: [
          {
            language: "crownforms/form-script/1",
            source: { vendor: "powerpages", scriptName: "custom.js", fieldKey: "applicant", path: "basic-forms/custom.js" },
            trigger: "change",
            statements: [],
            unmapped: ["unsupportedCall(applicant);"],
            issues: [],
          },
        ],
      },
    };
    await page.getByLabel("Import form JSON file").setInputFiles({
      name: "imported.form.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(imported)),
    });
    await expect(page.getByRole("heading", { level: 1, name: "Imported service" })).toBeVisible();
    await expect(page.getByText("Imported imported.form.json")).toBeVisible();
    await expect(page.locator(".react-flow__node")).toHaveCount(2);
    await expect(page.locator(".react-flow__node").filter({ hasText: "Imported step" })).toBeVisible();

    // Unimplemented formula functions and script calls are listed with jump links.
    const warnings = page.getByRole("region", { name: /Implementation warnings/ });
    await expect(warnings).toBeVisible();
    await expect(warnings.getByText('Implementation warnings (2)')).toBeVisible();
    await expect(warnings.getByText('Unimplemented function "coords" in visibility condition')).toBeVisible();
    await expect(warnings.getByText("unsupportedCall(applicant);", { exact: false })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);

    const functionWarning = warnings.locator("li").filter({ hasText: 'Unimplemented function "coords"' });
    await functionWarning.getByRole("button", { name: /Show in designer: Question "Applicant"/ }).click();
    await expect(page.locator(".cf-flow-card--warning")).toContainText("applicant");
    await expect(page.locator(".cf-flow-card--warning")).toBeFocused();
    await expect(page.getByRole("heading", { level: 2, name: "Imported step" })).toBeVisible();

    const scriptWarning = warnings.locator("li").filter({ hasText: "unsupportedCall(applicant);" });
    await scriptWarning.getByRole("button", { name: /Show in designer: Script "custom.js"/ }).click();
    await expect(warnings.locator(".cf-flow-warning--active")).toContainText("unsupportedCall(applicant);");
    await expect(page.locator(".cf-flow-card--warning")).toContainText("applicant");
  });

  test("works on a narrow mobile viewport without horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?form=form-006");
    await expect(page.getByRole("heading", { level: 1, name: "Your data" })).toBeVisible();
    const overflow = await page.evaluate(() => {
      const doc = document.documentElement;
      // Allow small rounding differences only.
      return doc.scrollWidth - doc.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(1);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Enquiry details" })).toBeVisible();
    await expect(page.getByLabel("Number and ages of occupants")).toBeVisible();
    const formOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(formOverflow).toBeLessThanOrEqual(1);
  });

  test("loads a live public AchieveForms definition through the playground server middleware", async ({ page }) => {
    test.skip(!!process.env.CI, "Live public network retrieval is opt-in outside CI.");
    const liveUrl =
      "https://form.education.gov.uk/en/AchieveForms/?form_uri=sandbox-publish://AF-Process-9904102b-8833-4c1b-a77a-19c528d9f473/AF-Stage-4b8c5a2a-a2a6-42eb-b542-a07cc50bed83/definition.json&redirectlink=%2Fen&cancelRedirectLink=%2Fen&consentMessage=yes";
    await page.goto("/");
    await page.getByLabel("Public AchieveForms page URL").fill(liveUrl);
    await page.getByRole("button", { name: "Load public form" }).click();
    await expect(page).toHaveURL(/form=live/, { timeout: 30_000 });
    await expect(page.getByRole("heading", { level: 1, name: "Accessibility statement for Achieve forms" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText(/Live retrieval/)).toBeVisible();
  });
});
