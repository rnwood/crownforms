import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(APP_DIR, "../..");
const OUT_DIR = path.join(ROOT, "docs", "screenshots");
const HOST_URL = (process.env.HOST_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");

await fs.mkdir(OUT_DIR, { recursive: true });
const browser = await chromium.launch();
const consoleErrors = [];

function watch(page) {
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message));
}

async function goto(page, url) {
  await page.goto(`${HOST_URL}${url}`, { waitUntil: "domcontentloaded" });
}

async function capture(page, name, fullPage = false) {
  const file = path.join(OUT_DIR, name);
  await page.screenshot({ path: file, fullPage });
  console.log("captured", path.relative(ROOT, file));
}

// Seed a public submission and a draft session on the running host.
const publicContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "en-GB" });
const publicPage = await publicContext.newPage();
watch(publicPage);
await goto(publicPage, "/forms/11111111-1111-4111-8111-111111111111");
if (publicPage.url().includes("/login")) {
  await publicPage.locator("#fake-display-name").fill("Ada Lovelace");
  await publicPage.getByRole("button", { name: "Continue with fake development login" }).click();
  await publicPage.waitForURL(/\/forms\/11111111-1111-4111-8111-111111111111$/);
}
await publicPage.getByRole("heading", { level: 1, name: "Contact Us" }).waitFor();
await publicPage.getByLabel("First name").fill("Ada");
await publicPage.getByLabel("Last name").fill("Lovelace");
await publicPage.getByLabel("Email address").fill("ada@example.gov.uk");
await publicPage.getByLabel("Mobile phone").fill("07700 900123");
await publicPage.getByLabel("Which service is this about?").selectOption({ label: "Bins and recycling" });
await publicPage.getByLabel("How can we help?").fill("My bin was not collected on Monday.");
await publicPage.getByRole("checkbox", { name: "I agree to be contacted about this enquiry" }).check();
await publicPage.waitForTimeout(500);
await capture(publicPage, "27-host-public-form.png");
await publicPage.getByRole("button", { name: "Continue" }).click();
await publicPage.getByRole("heading", { level: 1, name: "Check your answers" }).waitFor();
await publicPage.waitForTimeout(300);
await capture(publicPage, "28b-host-public-check-answers.png");
await publicPage.getByRole("button", { name: "Send enquiry" }).click();
await publicPage.waitForFunction(() => document.querySelector("h1")?.textContent !== "Check your answers");
await publicPage.waitForTimeout(400);
await capture(publicPage, "28-host-public-confirmation.png");
// Leave a draft session for the sessions screen.
await goto(publicPage, "/forms/11111111-1111-4111-8111-111111111111");
await publicPage.getByLabel("First name").fill("Draft applicant");
await publicPage.waitForTimeout(500);
await publicContext.close();
// Allow the outbox worker to deliver the seeded action.
await new Promise((resolve) => setTimeout(resolve, 2500));

const adminContext = await browser.newContext({ viewport: { width: 1600, height: 1100 }, locale: "en-GB" });
const page = await adminContext.newPage();
watch(page);
await goto(page, "/admin");
await page.getByRole("heading", { level: 1, name: "Sign in" }).waitFor();
await capture(page, "29-host-admin-login.png");
await page.getByRole("button", { name: "Sign in", exact: true }).click();
await page.getByRole("heading", { level: 1, name: "Overview" }).waitFor();
await page.waitForTimeout(400);
await capture(page, "30-host-admin-overview.png", true);

await goto(page, "/admin/forms");
await page.getByRole("heading", { level: 1, name: "Services & flows" }).waitFor();
await page.waitForTimeout(300);
await capture(page, "31-host-admin-forms-containers.png");

// Complete row action list behind the … menu.
await page.getByRole("button", { name: /^Actions for / }).first().click();
await page.getByRole("menuitem").first().waitFor();
await page.waitForTimeout(150);
await capture(page, "31c-host-admin-row-actions.png");
await page.keyboard.press("Escape");

// Collapsed sidebar rail.
await page.getByRole("button", { name: "Collapse navigation" }).click();
await page.waitForTimeout(200);
await capture(page, "31d-host-admin-sidebar-collapsed.png");
await page.getByRole("button", { name: "Expand navigation" }).click();

// Import an example through the dialog into the designer.
await page.getByRole("button", { name: "Import example" }).first().click();
const importDialog = page.getByRole("dialog");
await importDialog.getByRole("heading", { name: "Import an example" }).waitFor();
await page.waitForTimeout(250);
await capture(page, "31b-host-admin-import-example.png");
await importDialog.getByLabel("Filter examples").fill("Housing disrepair enquiry");
await importDialog.getByRole("listitem").filter({ hasText: "Housing disrepair enquiry" }).first().getByRole("button").click();
await page.locator(".cf-admin-page > header").getByRole("heading", { level: 1, name: "Housing disrepair enquiry" }).waitFor();
await page.getByRole("heading", { level: 2, name: "Flow editor" }).waitFor();
await page.getByTestId("flow-canvas").waitFor();
await page.getByRole("group", { name: /^Flow step 1:/ }).waitFor();
await page.waitForTimeout(600);
await capture(page, "32a-host-admin-flow-editor.png");

// Show a condition step selected in the flow editor's step inspector.
await page.getByRole("button", { name: "Add condition stage" }).click();
const flowInspector = page.getByRole("complementary", { name: "Flow inspector" });
await flowInspector.getByRole("heading", { level: 2, name: "Condition" }).waitFor();
await flowInspector.getByLabel("Step title").fill("Eligibility check");
const stepCondition = flowInspector.getByRole("textbox", { name: "Step condition" });
await stepCondition.click();
await stepCondition.fill("contact == 'yes'");
await flowInspector.getByRole("button", { name: "Add route", exact: true }).click();
await page.waitForTimeout(500);
await capture(page, "32e-host-admin-flow-step-editor.png");

// Open the form editor from the flow editor and capture the Service Designer workspace.
await page.getByRole("tab", { name: "Form editor", exact: true }).click();
await page.getByRole("button", { name: "Show structure" }).waitFor();
await page.waitForTimeout(500);
await capture(page, "32-host-admin-form-designer.png");

// Structure overlay, click-to-select and preview highlight.
await page.getByRole("button", { name: "Show structure" }).click();
const structure = page.getByRole("tree", { name: "Form structure" });
await structure.waitFor();
await page.waitForTimeout(250);
await capture(page, "32c-host-admin-designer-structure.png");
await page.getByLabel("Filter structure").fill("What date?");
await structure.getByText("What date?", { exact: true }).click();
await page.getByRole("dialog", { name: "Form structure panel" }).waitFor({ state: "detached" });
await page.waitForTimeout(1100);
await capture(page, "32b-host-admin-form-designer-field.png");

await page.getByRole("tab", { name: /Logic & validation/ }).click();
await page.locator('[data-condition-key="displayCondition"]').waitFor();
await page.waitForTimeout(250);
await capture(page, "33-host-admin-designer-conditions.png");
await page.getByRole("button", { name: "Edit Display condition" }).click();
const conditionDialog = page.getByRole("dialog");
await conditionDialog.getByRole("heading", { name: /Edit display condition/i }).waitFor();
await page.waitForTimeout(250);
await capture(page, "34-host-admin-designer-condition-dialog.png");
await conditionDialog.getByRole("tab", { name: "Visual builder" }).click();
const builder = conditionDialog.getByRole("region", { name: "Display condition visual builder" });
await builder.waitFor();
await page.waitForTimeout(300);
await capture(page, "35-host-admin-designer-visual-builder.png");
await conditionDialog.getByRole("tab", { name: "Formula editor" }).click();
await conditionDialog.getByRole("button", { name: "Cancel" }).click();

// Designer tabs for details, versions, access, settings and embed.
await page.getByRole("tab", { name: "Form details" }).click();
await page.waitForTimeout(250);
await capture(page, "37-host-admin-form-details.png");
await page.getByRole("tab", { name: /Versions/ }).click();
await page.waitForTimeout(250);
await capture(page, "37d-host-admin-form-versions.png");
await page.getByRole("tab", { name: "Embed" }).click();
await page.waitForTimeout(250);
await capture(page, "37b-host-admin-designer-embed.png");
await page.getByRole("tab", { name: "Access & settings" }).click();
await page.waitForTimeout(250);
await capture(page, "37c-host-admin-designer-access.png");

// Built-in principals, scoped grants, people/teams and identity providers.
await goto(page, "/admin/access");
await page.getByRole("heading", { level: 1, name: "Permissions & access" }).waitFor();
await page.waitForTimeout(300);
await capture(page, "43-host-admin-permissions.png");
await goto(page, "/admin/people");
await page.getByRole("heading", { level: 1, name: "People & teams" }).waitFor();
await page.waitForTimeout(300);
await capture(page, "44-host-admin-people-teams.png");
await page.getByRole("tab", { name: /^Teams/ }).click();
await page.waitForTimeout(250);
await capture(page, "44b-host-admin-teams.png");
await goto(page, "/admin/providers");
await page.getByRole("heading", { level: 1, name: "Identity providers" }).waitFor();
await page.waitForTimeout(300);
await capture(page, "45-host-admin-identity-providers.png");

await goto(page, "/admin/submissions");
await page.getByRole("heading", { level: 1, name: "Submissions" }).waitFor();
await page.waitForTimeout(300);
await capture(page, "38-host-admin-submissions.png");
await page.getByRole("table", { name: "Stored submissions" }).getByRole("row").nth(1).getByRole("cell").nth(1).click();
await page.getByText("Submitted values").waitFor();
await page.waitForTimeout(250);
await capture(page, "39-host-admin-submission-detail.png");

await goto(page, "/admin/outbox");
await page.getByRole("heading", { level: 1, name: "Outbox" }).waitFor();
await page.waitForTimeout(300);
await capture(page, "40-host-admin-outbox.png");

await goto(page, "/admin/sessions");
await page.getByRole("heading", { level: 1, name: "Sessions" }).waitFor();
await page.waitForTimeout(300);
await capture(page, "41-host-admin-sessions.png");

await goto(page, "/admin/maintenance");
await page.getByRole("heading", { level: 1, name: "Maintenance" }).waitFor();
await page.waitForTimeout(350);
await capture(page, "42-host-admin-maintenance.png");

await adminContext.close();
await browser.close();
if (consoleErrors.length > 0) {
  console.error("Browser console errors:", consoleErrors);
  process.exitCode = 1;
} else {
  console.log("No browser console errors.");
}
