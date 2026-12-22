import http from "node:http";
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

async function signIn(page: Page): Promise<void> {
  await page.goto("/admin", { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Sign in", level: 1 }).waitFor();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("heading", { name: "Overview", level: 1 }).waitFor();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function openImportDialog(page: Page) {
  await page.goto("/admin/forms", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Import example" }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Import an example" })).toBeVisible();
  return dialog;
}

async function importExample(page: Page, title: string): Promise<void> {
  const dialog = await openImportDialog(page);
  await dialog.getByLabel("Filter examples").fill(title);
  await dialog.getByRole("listitem").filter({ hasText: title }).first().getByRole("button").click();
  await expect(page).toHaveURL(/\/admin\/designer\?import=1$/);
  await expect(page.locator(".cf-admin-page > header").getByRole("heading", { level: 1, name: title })).toBeVisible();
  await expect(page.getByText(new RegExp(`Imported ${escapeRegExp(title)}`))).toBeVisible();
}

async function openStructure(page: Page): Promise<Locator> {
  const tree = page.getByRole("tree", { name: "Form structure" });
  if ((await tree.count()) === 0) {
    await page.getByRole("button", { name: "Show structure" }).click();
  }
  await expect(tree).toBeVisible();
  return tree;
}

async function closeStructure(page: Page): Promise<void> {
  const close = page.getByRole("button", { name: "Close structure" });
  if (await close.isVisible().catch(() => false)) {
    await close.click();
    await expect(page.getByRole("tree", { name: "Form structure" })).toHaveCount(0);
  }
}

async function selectInStructure(page: Page, filter: string, label: string): Promise<void> {
  const tree = await openStructure(page);
  await page.getByLabel("Filter structure").fill(filter);
  await tree.getByText(label, { exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Form structure panel" })).toHaveCount(0);
}

test.describe("CrownForms host admin and design", () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test("shows containers and forms in one tree grid, imports examples through a dialog and passes accessibility checks", async ({
    page,
  }) => {
    await page.goto("/admin/forms", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1, name: "Forms & containers" })).toBeVisible();
    const grid = page.getByRole("treegrid", { name: "Containers and forms" });
    await expect(grid).toBeVisible();
    const sampleRow = grid.getByRole("row").filter({ hasText: "Request a new or replacement bin" }).first();
    await expect(sampleRow.getByRole("link", { name: "Request a new or replacement bin" })).toBeVisible();
    await expect(sampleRow).toHaveAttribute("aria-level", "1");
    await expect(sampleRow.getByRole("img", { name: "Signed-in users can complete" })).toBeVisible();
    await expect(sampleRow.getByRole("img", { name: "Anonymous users can complete" })).toHaveCount(0);
    await expect(sampleRow).not.toContainText("AF-Form-");
    await expect(sampleRow).not.toContainText("sections");
    await expect(page.getByRole("button", { name: "Publish JSON" })).toHaveCount(0);
    expect(await seriousViolations(page)).toEqual([]);

    // Examples live in a dialog and are not previewed or published until imported.
    const dialog = await openImportDialog(page);
    await expect(dialog.getByRole("tab", { name: /Sample library/ })).toBeVisible();
    await dialog.getByLabel("Filter examples").fill("school meals");
    await expect(dialog.getByRole("button", { name: /Apply for free school meals/ }).first()).toBeVisible();
    await dialog.getByLabel("Filter examples").fill("Blue Badge Application");
    await expect(dialog.getByRole("button", { name: /Blue Badge Application/ }).first()).toBeVisible();
    await dialog.getByRole("tab", { name: "Public URL" }).click();
    await expect(dialog.getByLabel("Public AchieveForms page URL")).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);

    await importExample(page, "Housing disrepair enquiry");
    await page.getByRole("button", { name: "Show structure" }).click();
    await expect(page.getByRole("tree", { name: "Form structure" })).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Form structure panel" })).toBeVisible();
    await page.getByRole("button", { name: "Close structure" }).click();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test("collapses the admin sidebar to an icon rail and remembers the preference", async ({ page }) => {
    const sidebar = page.locator('aside[aria-label="Admin sidebar"]');
    await expect(page.locator(".cf-admin-shell")).not.toHaveClass(/cf-admin-shell--collapsed/);
    await page.getByRole("button", { name: "Collapse navigation" }).click();
    await expect(page.locator(".cf-admin-shell")).toHaveClass(/cf-admin-shell--collapsed/);
    await expect
      .poll(async () => (await sidebar.boundingBox())?.width ?? 999)
      .toBeLessThanOrEqual(60);
    const collapsedLogo = sidebar.getByRole("link", { name: "CrownForms admin overview" });
    await expect(collapsedLogo).toBeVisible();
    const expandButton = page.getByRole("button", { name: "Expand navigation" });
    const logoBox = await collapsedLogo.boundingBox();
    const expandBoxCollapsed = await expandButton.boundingBox();
    expect(logoBox?.y ?? 999).toBeLessThan(expandBoxCollapsed?.y ?? 0);
    await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
    const railLink = sidebar.getByRole("link", { name: "Forms & containers", exact: true });
    await expect(railLink).toBeVisible();
    const railBox = await railLink.boundingBox();
    expect(railBox?.width ?? 999).toBeLessThan(80);

    await page.reload({ waitUntil: "networkidle" });
    await expect(page.locator(".cf-admin-shell")).toHaveClass(/cf-admin-shell--collapsed/);
    await page.getByRole("button", { name: "Expand navigation" }).click();
    await expect(page.locator(".cf-admin-shell")).not.toHaveClass(/cf-admin-shell--collapsed/);
    await expect(sidebar.getByRole("link", { name: "CrownForms admin overview" })).toBeVisible();
    await expect(sidebar.getByRole("button", { name: "Sign out" })).toBeVisible();
    const expandedLink = sidebar.getByRole("link", { name: "Forms & containers", exact: true });
    await expect
      .poll(async () => (await expandedLink.boundingBox())?.width ?? 0)
      .toBeGreaterThan(120);

    // Selecting an item in the expanded navbar collapses it to the icon rail.
    await sidebar.getByRole("link", { name: "Submissions", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/submissions$/);
    await expect(page.locator(".cf-admin-shell")).toHaveClass(/cf-admin-shell--collapsed/);
  });

  test("manages built-in principals, top-level grants, implicit team membership, containers and identity providers in admin", async ({
    page,
  }) => {
    await page.goto("/admin/access", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Permissions & access", level: 1 })).toBeVisible();
    await expect(page.getByText("All Authenticated Users", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Anonymous Users", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Global Admin", { exact: true }).first()).toBeVisible();

    // Top-level grant to a built-in team using the shared scoped grant editor.
    const grantsTable = page.getByRole("table", { name: "Scoped permission grants" });
    await page.getByLabel("Grant to").selectOption("team");
    await page.getByLabel("User or principal").selectOption("authenticated");
    await page.getByLabel("Permission", { exact: true }).selectOption("forms.read");
    await page.getByRole("button", { name: "Add grant" }).click();
    const topLevelGrant = grantsTable.locator("tbody tr").filter({ hasText: "All Authenticated Users" });
    await expect(topLevelGrant).toContainText("forms.read");
    await topLevelGrant.getByRole("button", { name: /^Actions for / }).click();
    await page.getByRole("menuitem", { name: "Remove grant" }).click();
    await expect(grantsTable.locator("tbody tr").filter({ hasText: "All Authenticated Users" })).toHaveCount(0);

    await page.goto("/admin/people", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "People & teams", level: 1 })).toBeVisible();
    const teamName = `Team ${Date.now()}`;
    await page.getByRole("button", { name: "New team" }).first().click();
    const teamDialog = page.getByRole("dialog");
    await teamDialog.getByLabel(/^Team name/).fill(teamName);
    await teamDialog
      .getByRole("checkbox", { name: /Automatically add users who sign in through the selected identity providers/ })
      .check();
    await teamDialog.getByRole("group", { name: "Identity providers" }).getByRole("checkbox").first().check();
    await teamDialog.getByLabel(/Role claim value \(optional\)/).fill("reviewer");
    await teamDialog.getByRole("button", { name: "Save team" }).click();
    await expect(teamDialog).toHaveCount(0);
    await page.getByRole("tab", { name: /Teams/ }).click();
    const teamsTable = page.getByRole("table", { name: "Teams" });
    const teamRow = teamsTable.locator("tbody tr").filter({ hasText: teamName }).first();
    await expect(teamRow).toBeVisible();
    await expect(teamRow).toContainText('with role claim "reviewer"');

    await page.goto("/admin/providers", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Identity providers", level: 1 })).toBeVisible();
    for (const label of ["Fake development login", "Google", "Microsoft account", "Microsoft Entra ID", "Apple", "OpenID Connect"]) {
      await expect(page.getByRole("table", { name: "Identity providers" }).getByText(label, { exact: true }).first()).toBeVisible();
    }
  });

  test("embeds a published form via iframe and web component and shows instructions in admin", async ({ page }) => {
    const embedFormId = "AF-Form-50962086-ab0d-417f-855b-8958e60d3dcc";

    await page.goto(`/embed/forms/${embedFormId}`, { waitUntil: "networkidle" });
    await expect(page.getByRole("button", { name: "Continue" })).toBeVisible();
    await expect(page.locator(".govuk-header")).toHaveCount(0);
    await expect(page.locator("body")).toHaveClass(/cf-embed-page/);

    // Load the web component on a same-site parent page from a real local HTTP server.
    const parentServer = http.createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(
        `<!doctype html><html><head><title>Parent</title></head><body><h1>Parent page</h1><script src="http://127.0.0.1:3102/embed/crownforms-form.js" defer></script><crownforms-form form-id="${embedFormId}" title="Embedded test form"></crownforms-form></body></html>`,
      );
    });
    await new Promise<void>((resolve) => parentServer.listen(3112, "127.0.0.1", () => resolve()));
    try {
      await page.goto("http://127.0.0.1:3112/", { waitUntil: "networkidle" });
      await expect
        .poll(() => page.frames().some((frame) => frame.url().includes(`/embed/forms/${embedFormId}`)))
        .toBe(true);
      const embedFrame = page.frames().find((frame) => frame.url().includes(`/embed/forms/${embedFormId}`))!;
      await expect(embedFrame.getByRole("button", { name: "Continue" })).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const iframe = document.querySelector("crownforms-form")?.shadowRoot?.querySelector("iframe");
            return iframe ? (iframe as HTMLIFrameElement).style.height : "";
          }),
        )
        .not.toBe("");
      await expect
        .poll(() =>
          page.evaluate(() => {
            const iframe = document.querySelector("crownforms-form")?.shadowRoot?.querySelector("iframe");
            return iframe?.getAttribute("title") ?? "";
          }),
        )
        .toBe("Embedded test form");
    } finally {
      await new Promise<void>((resolve) => parentServer.close(() => resolve()));
    }

    // Admin tree grid shows Embed instructions for each form.
    await page.goto("/admin/forms", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1, name: "Forms & containers" })).toBeVisible();
    const row = page.getByRole("row").filter({ hasText: "Request a new or replacement bin" }).first();
    await row.getByRole("button", { name: /^Actions for / }).click();
    await page.getByRole("menuitem", { name: "Embed" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: /Embed/ })).toBeVisible();
    await expect(dialog.locator(".cf-embed-snippet__code")).toContainText(`/embed/forms/${embedFormId}`);
    await dialog.getByRole("tab", { name: "Web component" }).click();
    await expect(dialog.locator(".cf-embed-snippet__code")).toContainText("/embed/crownforms-form.js");
    await expect(dialog.locator(".cf-embed-snippet__code")).toContainText('<crownforms-form form-id="AF-Form-');
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toHaveCount(0);
  });

  test("opens the designer by default and switches versions, embeds and moves forms from the tree grid", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });

    // Importing an example creates an unpublished form in the designer.
    await importExample(page, "Housing disrepair enquiry");
    const importedTitle = `Imported housing ${Date.now()}`;
    const newFormId = `imported-housing-${Date.now()}`;
    await page.getByRole("tab", { name: "Form details" }).click();
    await page.getByLabel("Form / service name").fill(importedTitle);
    await page.getByLabel("New form ID").fill(newFormId);
    await page.getByLabel("New version label (optional)").fill("v1");
    await page.getByRole("button", { name: "Publish new version" }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/designer\\?form=${newFormId}&published=v1`));
    await expect(page.getByText("Version v1 was published.")).toBeVisible();

    // Embed is a tab in the designer.
    await page.getByRole("tab", { name: "Embed" }).click();
    await expect(page.locator(".cf-embed-snippet__code")).toContainText(`/embed/forms/${newFormId}`);

    // Publish a second version, then base the editor on the older v1 and make it current.
    await page.getByRole("tab", { name: "Form details" }).click();
    await page.getByLabel("New version label (optional)").fill("v2");
    await page.getByRole("button", { name: "Publish new version" }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/designer\\?form=${newFormId}&published=v2`));
    await page.getByRole("tab", { name: "Versions (2)" }).click();
    const versionHistory = page.getByRole("table", { name: new RegExp(`Version history for ${escapeRegExp(importedTitle)}`) });
    await expect(versionHistory).toContainText("v1");
    const v1Row = versionHistory.getByRole("row").filter({ hasText: "v1" }).first();
    await v1Row.getByRole("button", { name: "Actions for version v1" }).click();
    await page.getByRole("menuitem", { name: "Open in designer" }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/designer\\?form=${newFormId}&version=v1`));
    await page.getByRole("tab", { name: "Form details" }).click();
    await expect(page.getByText("Editing v1 (older)")).toBeVisible();

    await page.getByRole("tab", { name: "Versions (2)" }).click();
    const olderRow = page.getByRole("row").filter({ hasText: "v1" }).first();
    await olderRow.getByRole("button", { name: "Actions for version v1" }).click();
    await page.getByRole("menuitem", { name: "Make current" }).click();
    await expect(page.getByText("Version v1 is now the current version for new sessions.")).toBeVisible();

    // The combined tree grid opens the designer by default and has its own actions.
    await page.goto("/admin/forms", { waitUntil: "networkidle" });
    const grid = page.getByRole("treegrid", { name: "Containers and forms" });
    const importedRow = grid.getByRole("row").filter({ hasText: importedTitle }).first();
    await expect(importedRow.getByRole("link", { name: importedTitle })).toBeVisible();
    await importedRow.getByRole("button", { name: /^Actions for / }).click();
    await page.getByRole("menuitem", { name: "Versions" }).click();
    const gridVersionsDialog = page.getByRole("dialog");
    await expect(gridVersionsDialog.getByRole("heading", { name: `Versions — ${importedTitle}` })).toBeVisible();
    await expect(gridVersionsDialog).toContainText("v1");
    await gridVersionsDialog.getByRole("button", { name: "Done" }).click();
    await expect(gridVersionsDialog).toHaveCount(0);

    // Create a container, manage its grants and move a form into it.
    const containerName = `Housing ${Date.now()}`;
    await page.getByRole("button", { name: "New container" }).first().click();
    const containerDialog = page.getByRole("dialog");
    await containerDialog.getByLabel(/^Container name/).fill(containerName);
    await containerDialog.getByRole("button", { name: "Save container" }).click();
    await expect(containerDialog).toHaveCount(0);
    const containerRow = grid.getByRole("row").filter({ hasText: containerName }).first();
    await expect(containerRow).toBeVisible();

    await containerRow.getByRole("button", { name: /^Actions for container / }).click();
    await page.getByRole("menuitem", { name: "Container permissions" }).click();
    const permissionsDialog = page.getByRole("dialog");
    await expect(permissionsDialog.getByRole("heading", { name: `Container permissions — ${containerName}` })).toBeVisible();
    await permissionsDialog.getByLabel("Grant to").selectOption("team");
    await permissionsDialog.getByLabel("User or principal").selectOption("anonymous");
    await permissionsDialog.getByLabel("Permission", { exact: true }).selectOption("forms.complete");
    await permissionsDialog.getByRole("button", { name: "Add grant" }).click();
    await expect(permissionsDialog.getByRole("table", { name: "Scoped permission grants" })).toContainText(
      "forms.complete",
    );
    await permissionsDialog.getByRole("button", { name: "Done" }).click();
    await expect(permissionsDialog).toHaveCount(0);

    await importedRow.getByRole("button", { name: /^Actions for / }).click();
    await page.getByRole("menuitem", { name: "Move to container" }).click();
    const moveDialog = page.getByRole("dialog");
    await moveDialog.getByLabel("Container").selectOption({ label: containerName });
    await moveDialog.getByRole("button", { name: "Move form" }).click();
    await expect(moveDialog).toHaveCount(0);
    await expect(
      page.getByText(new RegExp(`Moved "${escapeRegExp(importedTitle)}" to container "${escapeRegExp(containerName)}"`)),
    ).toBeVisible();
    const movedRow = grid.getByRole("row").filter({ hasText: importedTitle }).first();
    await expect(movedRow).toHaveAttribute("aria-level", "2");

    await containerRow
      .getByRole("button", { name: new RegExp(`Collapse container ${escapeRegExp(containerName)}`) })
      .click();
    await expect(grid.getByRole("row").filter({ hasText: importedTitle })).toHaveCount(0);

    // Grid actions also open the designer and its access dialog.
    await page.goto("/admin/forms", { waitUntil: "networkidle" });
    const targetRow = page.getByRole("row").filter({ hasText: "Request a new or replacement bin" }).first();
    await targetRow.getByRole("gridcell").nth(1).click();
    await expect(page).toHaveURL(/\/admin\/designer\?form=/);
    await expect(page.getByRole("tab", { name: "Access & settings" })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);

    // Form access shows inherited container grants with a link to edit them.
    await page.goto(`/admin/forms/${newFormId}`, { waitUntil: "networkidle" });
    await expect(page.getByText("Inherited permissions", { exact: true })).toBeVisible();
    await expect(page.getByRole("list", { name: "Container inherited permissions" })).toContainText("forms.complete");
    await page.getByRole("link", { name: "Edit container permissions" }).click();
    await expect(page).toHaveURL(new RegExp("/admin/forms\\?containerPermissions="));
    const inheritedDialog = page.getByRole("dialog");
    await expect(inheritedDialog.getByRole("heading", { name: `Container permissions — ${containerName}` })).toBeVisible();
    await expect(inheritedDialog.getByRole("table", { name: "Scoped permission grants" })).toContainText("forms.complete");
  });

  test("edits an existing form with highlighted formulas, autocomplete and a visual expression builder", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await importExample(page, "Housing disrepair enquiry");

    // The structure overlay exposes sections, fields and subform children.
    const structure = await openStructure(page);
    await expect(structure.getByText("Enquiry details", { exact: true })).toBeVisible();
    await expect(structure.getByText("Landlord or agent details", { exact: true })).toBeVisible();

    // Filter to a conditional field and edit it through the Fluent inspector.
    await page.getByLabel("Filter structure").fill("What date?");
    await structure.getByText("What date?", { exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Form structure panel" })).toHaveCount(0);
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

    // Visual builder: switch modes inside the same condition dialog, edit an existing rule,
    // then add function operands and a nested ANY group inside the top-level ALL group.
    await conditionDialog.getByRole("tab", { name: "Visual builder" }).click();
    const dialog = conditionDialog.getByRole("region", { name: "Display condition visual builder" });
    await expect(dialog).toBeVisible();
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
    // Switching back to formula mode keeps the builder's generated expression on the same draft.
    await conditionDialog.getByRole("tab", { name: "Formula editor" }).click();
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
    await selectInStructure(page, "contact", "Have you contacted you landlord?");
    await page.getByRole("tab", { name: "Choices" }).click();
    await expect(page.getByLabel("Choice 1 label")).toHaveValue("Yes");
    await expect(page.getByLabel("Choice 2 value")).toHaveValue("no");
    await page.getByLabel("Choice 2 label").fill("No, not yet");
    await page.getByRole("button", { name: "Add choice" }).click();
    await expect(page.getByLabel("Choice 3 value")).toHaveValue("option3");
    await page.getByRole("button", { name: "Delete choice 3" }).click();
    await expect(page.getByLabel("Choice 3 value")).toHaveCount(0);

    // Subform references can be edited through the same inspector.
    await selectInStructure(page, "Landlord or agent details", "Landlord or agent details");
    await page.getByRole("tab", { name: "Overview" }).click();
    await expect(page.getByLabel("Subform display name", { exact: true })).toHaveValue(
      "SF Non-Mandatory Customer Details (Master External)",
    );
    await expect(page.getByRole("button", { name: "Subform definition" })).toContainText("SF Non-Mandatory Customer Details");
    await expect(page.getByRole("switch", { name: "Repeatable (multiple entries)" })).not.toBeChecked();

  });

  test("inspects the current preview form instance inside the designer preview panel", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await importExample(page, "Housing disrepair enquiry");
    const preview = page.getByTestId("live-preview");
    await expect(preview).toBeVisible();

    // Elements hidden at runtime are still rendered in preview with a subtle icon and tooltip.
    const whatDateHidden = preview.locator(".cf-preview-hidden").filter({ hasText: "What date?" }).first();
    await expect(whatDateHidden).toBeVisible();
    const hiddenIcon = whatDateHidden.getByRole("button", { name: /Field hidden at runtime\./ });
    await expect(hiddenIcon).toBeVisible();
    await hiddenIcon.hover();
    await expect(whatDateHidden.getByRole("tooltip")).toContainText("Display condition is false");

    // Hidden fields are shown by default and can be toggled off/on from the preview header.
    const hiddenToggle = page.getByRole("switch", { name: "Show hidden fields" });
    await expect(hiddenToggle).toBeChecked();
    await hiddenToggle.click();
    await expect(hiddenToggle).not.toBeChecked();
    await expect(preview.locator(".cf-preview-hidden")).toHaveCount(0);
    await hiddenToggle.click();
    await expect(hiddenToggle).toBeChecked();
    await expect(whatDateHidden).toBeVisible();

    // Clicking a preview field or section selects it in the structure panel and highlights it in the preview.
    await preview.getByLabel("Number and ages of occupants").click();
    await expect(page.getByLabel("Label", { exact: true })).toHaveValue("Number and ages of occupants");
    await expect(preview.locator(".cf-preview-field--selected")).toContainText("Number and ages of occupants");
    const fieldStructure = await openStructure(page);
    await expect(fieldStructure.locator('[aria-current="true"]').filter({ hasText: "Number and ages of occupants" })).toBeVisible();
    await closeStructure(page);
    await preview.getByRole("heading", { name: "Enquiry details", exact: true }).first().click();
    await expect(page.getByLabel("Section name")).toHaveValue("Enquiry details");
    await expect(preview.locator(".cf-preview-section--selected")).toContainText("Enquiry details");
    const sectionStructure = await openStructure(page);
    await expect(sectionStructure.locator('[aria-current="true"]').filter({ hasText: "Enquiry details" })).toBeVisible();
    await closeStructure(page);

    // Enter data in the live preview instance, including a conditional field.
    await preview.getByLabel("Number and ages of occupants").fill("2 adults, 3 children");
    await preview.getByRole("radio", { name: "Yes" }).check();
    await expect(preview.locator(".cf-preview-hidden").filter({ hasText: "What date?" })).toHaveCount(0);
    await expect(preview.getByRole("group", { name: "What date?" })).toBeVisible();

    // The inspector replaces the preview area and reads the same preview engine instance.
    await page.getByRole("button", { name: "Inspect live form state" }).click();
    await expect(preview).toBeHidden();
    const inspector = page.getByTestId("designer-live-state");
    await expect(inspector).toBeVisible();
    await expect(page.getByText("Live form state", { exact: true })).toBeVisible();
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

  test("creates a new form in the designer, edits fields, exports the tree and publishes it", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/admin/forms", { waitUntil: "networkidle" });
    await page.getByRole("link", { name: "New form" }).first().click();
    await expect(page).toHaveURL(/\/admin\/designer\?new=1$/);
    await expect(page.locator(".cf-admin-page > header").getByRole("heading", { level: 1, name: "New form" })).toBeVisible();

    await page.getByRole("tab", { name: "Form details" }).click();
    await page.getByLabel("Form / service name").fill("Blue badge renewal");
    await page.getByLabel("Description").fill("Order a replacement parking badge");
    await page.getByRole("tab", { name: "Designer" }).click();

    await selectInStructure(page, "", "Your name");

    // Edit the generated starter question.
    await page.getByLabel("Label", { exact: true }).fill("Full name");
    await page.getByLabel("Help text", { exact: true }).fill("As shown on your badge");
    await page.getByRole("switch", { name: "Required (mandatory)" }).click();

    // Add another field from the preview toolbar, rename it and change its type.
    await page.getByRole("button", { name: "Add field", exact: true }).click();
    await page.getByLabel("Label", { exact: true }).fill("Badge number");
    await page.getByRole("button", { name: "Field type" }).click();
    await page.getByRole("menuitemradio", { name: "Number (number)" }).click();

    // Live preview reflects the edits.
    const preview = page.getByTestId("live-preview");
    await expect(preview.getByText("Full name", { exact: true })).toBeVisible();
    await expect(preview.getByText("Badge number", { exact: true })).toBeVisible();
    await expect(preview.getByText("As shown on your badge", { exact: true })).toBeVisible();

    // Export produces a portable JSON tree.
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export tree" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("blue-badge-renewal.achieve.json");

    // Publish and open the live public form.
    await page.getByRole("tab", { name: "Form details" }).click();
    await page.getByLabel("New form ID").fill("blue-badge-renewal");
    await page.getByRole("button", { name: "Publish new version" }).click();
    await expect(page).toHaveURL(/\/admin\/designer\?form=blue-badge-renewal&published=/);
    await expect(page.getByText(/Version .* was published\./)).toBeVisible();
    await expect(page.locator(".cf-admin-page > header").getByRole("heading", { level: 1, name: "Blue badge renewal" })).toBeVisible();

    await page.goto("/forms/blue-badge-renewal", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1, name: "Section 1" })).toBeVisible();
    await expect(page.getByText("Blue badge renewal").first()).toBeVisible();
    await expect(page.getByText("Full name", { exact: true })).toBeVisible();
    await expect(page.getByText("Badge number", { exact: true })).toBeVisible();
    await expect(page.getByText("As shown on your badge", { exact: true })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test("moves sections in the designer and updates their order", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await importExample(page, "Housing disrepair enquiry");
    await selectInStructure(page, "", "Enquiry details");

    const sectionName = page.getByLabel("Section name");
    await expect(sectionName).toHaveValue("Enquiry details");
    await page.getByRole("button", { name: "Move section up", exact: true }).click();
    // After moving the section, the selected node and the tree order follow it.
    await expect(sectionName).toHaveValue("Enquiry details");
    await expect(page.getByLabel("Section name")).toBeVisible();
    const tree = await openStructure(page);
    const labels = await tree.locator("span").allTextContents();
    expect(labels.indexOf("Enquiry details")).toBeLessThan(labels.indexOf("Your data"));
    await closeStructure(page);
    await page.getByRole("button", { name: "Move section down", exact: true }).click();
    const treeAfter = await openStructure(page);
    const labelsAfter = await treeAfter.locator("span").allTextContents();
    expect(labelsAfter.indexOf("Your data")).toBeLessThan(labelsAfter.indexOf("Enquiry details"));
  });

  test("works on a narrow mobile viewport without horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/admin/forms", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1, name: "Forms & containers" })).toBeVisible();
    const overflow = await page.evaluate(() => {
      const doc = document.documentElement;
      return doc.scrollWidth - doc.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test("loads a live public AchieveForms definition into the designer from the import dialog", async ({ page }) => {
    test.skip(!!process.env.CI, "Live public network retrieval is opt-in outside CI.");
    const liveUrl =
      "https://form.education.gov.uk/en/AchieveForms/?form_uri=sandbox-publish://AF-Process-9904102b-8833-4c1b-a77a-19c528d9f473/AF-Stage-4b8c5a2a-a2a6-42eb-b542-a07cc50bed83/definition.json&redirectlink=%2Fen&cancelRedirectLink=%2Fen&consentMessage=yes";
    const dialog = await openImportDialog(page);
    await dialog.getByRole("tab", { name: "Public URL" }).click();
    await dialog.getByLabel("Public AchieveForms page URL").fill(liveUrl);
    await dialog.getByRole("button", { name: "Fetch and import" }).click();
    await expect(page).toHaveURL(/\/admin\/designer\?import=1$/, { timeout: 30_000 });
    await expect(page.getByRole("heading", { level: 1, name: /Accessibility statement for Achieve forms - form designer/ })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText(/Imported form\.education\.gov\.uk/)).toBeVisible();
  });
});
