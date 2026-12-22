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

async function capture(page, name, fullPage = false) {
  const file = path.join(OUT_DIR, name);
  await page.screenshot({ path: file, fullPage });
  console.log("captured", path.relative(ROOT, file));
}

// Seed a public submission and a draft session on the running host.
const publicContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "en-GB" });
const publicPage = await publicContext.newPage();
watch(publicPage);
await publicPage.goto(`${HOST_URL}/forms/benefits`, { waitUntil: "networkidle" });
await publicPage.getByRole("heading", { level: 1, name: "Details" }).waitFor();
await publicPage.getByLabel("Full name").fill("Ada Lovelace");
await publicPage.getByLabel("Amount").fill("25");
await publicPage.getByRole("checkbox", { name: "Add newsletter" }).check();
await publicPage.getByLabel("Extra details").fill("Leave with a neighbour");
await publicPage.waitForTimeout(600);
await capture(publicPage, "27-host-public-form.png");
await publicPage.getByRole("button", { name: "Continue" }).click();
await publicPage.getByRole("heading", { level: 1, name: "Confirm" }).waitFor();
await publicPage.getByRole("checkbox", { name: "I agree" }).check();
await publicPage.getByRole("button", { name: "Continue" }).click();
await publicPage.getByRole("heading", { level: 1, name: "Check your answers" }).waitFor();
await publicPage.getByRole("button", { name: "Submit" }).click();
await publicPage.getByRole("heading", { level: 1, name: "Application complete" }).waitFor();
await capture(publicPage, "28-host-public-confirmation.png");
// Leave a draft session for the sessions screen.
await publicPage.goto(`${HOST_URL}/forms/benefits`, { waitUntil: "networkidle" });
await publicPage.getByLabel("Full name").fill("Draft applicant");
await publicPage.waitForTimeout(500);
await publicContext.close();
// Allow the outbox worker to deliver the seeded action.
await new Promise((resolve) => setTimeout(resolve, 2500));

const adminContext = await browser.newContext({ viewport: { width: 1600, height: 1100 }, locale: "en-GB" });
const page = await adminContext.newPage();
watch(page);
await page.goto(`${HOST_URL}/admin`, { waitUntil: "networkidle" });
await page.getByRole("heading", { level: 1, name: "Sign in" }).waitFor();
await capture(page, "29-host-admin-login.png");
await page.getByRole("button", { name: /Sign in as Administrator/ }).click();
await page.getByRole("heading", { level: 1, name: "Overview" }).waitFor();
await page.waitForTimeout(400);
await capture(page, "30-host-admin-overview.png", true);

await page.getByRole("link", { name: "Form designer" }).click();
await page.getByRole("heading", { level: 1, name: "Form designer" }).waitFor();
await page.waitForTimeout(250);
await capture(page, "31-host-admin-designer-home.png");

const designerRow = page.locator(".cf-table tbody tr").filter({ hasText: "Housing disrepair enquiry" });
await designerRow.getByRole("link", { name: /Open in designer/ }).click();
await page.getByRole("heading", { name: /Housing disrepair enquiry — form designer/ }).waitFor();
const structure = page.getByRole("tree", { name: "Form structure" });
await structure.waitFor();
await page.getByLabel("Filter structure").fill("What date?");
await structure.getByText("What date?", { exact: true }).click();
await page.waitForTimeout(400);
await capture(page, "32-host-admin-form-designer.png");
await page.getByRole("tab", { name: /Logic & validation/ }).click();
await page.locator('[data-condition-key="displayCondition"]').waitFor();
await page.waitForTimeout(250);
await capture(page, "33-host-admin-designer-conditions.png");
await page.getByRole("button", { name: "Edit Display condition" }).click();
const conditionDialog = page.getByRole("dialog");
await conditionDialog.getByRole("heading", { name: /Edit display condition/i }).waitFor();
await page.waitForTimeout(250);
await capture(page, "34-host-admin-designer-condition-dialog.png");
await conditionDialog.getByRole("button", { name: "Open visual builder for Display condition" }).click();
const builder = conditionDialog.getByRole("region", { name: "Display condition visual builder" });
await builder.waitFor();
await page.waitForTimeout(300);
await capture(page, "35-host-admin-designer-visual-builder.png");
await builder.getByRole("button", { name: "Cancel" }).click();
await conditionDialog.getByRole("button", { name: "Cancel" }).click();

await page.getByRole("link", { name: "Forms & versions" }).click();
await page.getByRole("heading", { level: 1, name: "Forms & versions" }).waitFor();
await page.waitForTimeout(250);
await capture(page, "36-host-admin-forms.png");
const formsRow = page.locator(".cf-table tbody tr").filter({ hasText: "Benefits application" });
await formsRow.getByRole("link", { name: "Manage" }).click();
await page.getByRole("heading", { level: 1, name: "Benefits application" }).waitFor();
await page.waitForTimeout(250);
await capture(page, "37-host-admin-form-versions.png");

await page.getByRole("link", { name: "Submissions" }).click();
await page.getByRole("heading", { level: 1, name: "Submissions" }).waitFor();
await page.waitForTimeout(300);
await capture(page, "38-host-admin-submissions.png");
await page.locator(".cf-table tbody tr").first().getByRole("link", { name: "View" }).click();
await page.getByText("Submitted values").waitFor();
await page.waitForTimeout(250);
await capture(page, "39-host-admin-submission-detail.png");

await page.getByRole("link", { name: "Outbox" }).click();
await page.getByRole("heading", { level: 1, name: "Outbox" }).waitFor();
await page.waitForTimeout(300);
await capture(page, "40-host-admin-outbox.png");

await page.getByRole("link", { name: "Sessions" }).click();
await page.getByRole("heading", { level: 1, name: "Sessions" }).waitFor();
await page.waitForTimeout(300);
await capture(page, "41-host-admin-sessions.png");

await page.getByRole("link", { name: "Maintenance" }).click();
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
