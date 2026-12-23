import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(APP_DIR, "../..");
const OUT_DIR = path.join(ROOT, "docs", "screenshots");
const PORT = Number(process.env.EXPRESSION_SCREENSHOT_PORT || 3217);
const URL = `http://127.0.0.1:${PORT}`;

await fs.mkdir(OUT_DIR, { recursive: true });

const server = spawn(
  process.execPath,
  [
    "dist/cli.js",
    "--port",
    String(PORT),
    "--database",
    ":memory:",
    "--forms",
    "../../corpus/converted/achieve",
    "--corpus",
    "../../corpus",
  ],
  { cwd: APP_DIR, stdio: ["ignore", "pipe", "pipe"] },
);
let serverLog = "";
server.stdout.on("data", (chunk) => {
  serverLog += chunk.toString();
});
server.stderr.on("data", (chunk) => {
  serverLog += chunk.toString();
});

async function waitForServer() {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${URL}/healthz`);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`Host did not start.\n${serverLog}`);
}

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "en-GB" });
const page = await context.newPage();
const consoleErrors = [];
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});
page.on("pageerror", (error) => consoleErrors.push(error.message));

async function capture(name) {
  const file = path.join(OUT_DIR, name);
  await page.waitForTimeout(350);
  await page.screenshot({ path: file });
  console.log("captured", path.relative(ROOT, file));
}

async function setFormula(formula, text) {
  // Do not click: an open completion tooltip overlaps the editor. Focus is
  // retained by the contenteditable and Control+A replaces the draft.
  await formula.focus();
  await formula.press("Control+a");
  await formula.press("Backspace");
  if (text) await formula.pressSequentially(text, { delay: 15 });
}

try {
  await waitForServer();

  await page.goto(`${URL}/admin`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Overview" }).waitFor();

  await page.goto(`${URL}/admin/forms`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Import example" }).first().click();
  const importDialog = page.getByRole("dialog");
  await importDialog.getByLabel("Filter examples").fill("Housing disrepair enquiry");
  await importDialog
    .getByRole("listitem")
    .filter({ hasText: "Housing disrepair enquiry" })
    .first()
    .getByRole("button")
    .click();
  await importDialog.getByRole("heading", { name: "Create mock data sources" }).waitFor();
  await importDialog.getByRole("button", { name: "Skip for now" }).click();
  await page.locator(".cf-admin-page > header").getByRole("heading", { level: 1, name: "Housing disrepair enquiry" }).waitFor();

  // Services open on the flow editor first; switch to the form editor to edit conditions.
  await page.getByRole("tab", { name: "Form editor", exact: true }).click();
  await page.getByRole("button", { name: "Show structure" }).waitFor();

  // Choose a field that already has a display condition.
  await page.getByRole("button", { name: "Show structure" }).click();
  const structure = page.getByRole("tree", { name: "Form structure" });
  await page.getByLabel("Filter structure").fill("What date?");
  await structure.getByText("What date?", { exact: true }).click();
  await page.getByRole("dialog", { name: "Form structure panel" }).waitFor({ state: "detached" });

  await page.getByRole("tab", { name: /Logic & validation/ }).click();
  await page.getByRole("button", { name: "Edit Custom validation condition" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("heading", { name: /Edit custom validation condition/i }).waitFor();
  const formula = dialog.getByRole("textbox", { name: "Custom validation condition formula", exact: true });
  const completions = dialog.getByRole("listbox", { name: "Completions" });

  // 1. Field path completion inside braces.
  await setFormula(formula, "{con");
  await completions.waitFor();
  await capture("46-expression-field-completion.png");

  // 2. Function completion with the parameter list and info panel.
  await setFormula(formula, "{contact} is 'yes' and coun");
  await completions.waitFor();
  await page.waitForTimeout(250);
  await capture("47-expression-function-completion.png");

  // 3. Accept the function: signature help and the first-argument completion.
  await page.keyboard.press("Enter");
  await dialog.getByText("count(value)").first().waitFor();
  await page.waitForTimeout(250);
  await capture("48-expression-signature-help.png");

  // 4. Type the full expression and move the caret onto the function name.
  await setFormula(formula, "{contact} is 'yes' and count({contact})");
  await formula.press("Escape");
  await formula.press("Home");
  for (let index = 0; index < 25; index += 1) await page.keyboard.press("ArrowRight");
  await dialog.getByTestId("expression-context-help").getByText("count(value)").waitFor();
  await capture("49-expression-caret-help.png");

  // 5. Operator completion after a completed value.
  await setFormula(formula, "{contact} is 'yes' a");
  await completions.waitFor();
  await page.waitForTimeout(250);
  await capture("50-expression-operator-completion.png");

  // 6. Restored expression with the caret-help bar on a field.
  await setFormula(formula, "{contact} is 'yes'");
  await formula.press("Home");
  for (let index = 0; index < 4; index += 1) await page.keyboard.press("ArrowRight");
  await dialog
    .getByTestId("expression-context-help")
    .getByText("Have you contacted you landlord?", { exact: true })
    .waitFor();
  await capture("51-expression-field-caret-help.png");
} finally {
  await context.close();
  await browser.close();
  server.kill();
}

if (consoleErrors.length > 0) {
  console.error("Browser console errors:", consoleErrors);
  process.exitCode = 1;
} else {
  console.log("No browser console errors.");
}
