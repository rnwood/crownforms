import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(APP_DIR, "../..");
const OUT_DIR = path.join(ROOT, "docs", "screenshots");
const BASE_URL = process.env.PLAYGROUND_URL || "http://127.0.0.1:4173";

await fs.mkdir(OUT_DIR, { recursive: true });

const browser = await chromium.launch();
const consoleErrors = [];

async function newPage(viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: "en-GB" });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message));
  return page;
}

async function shot(page, name, options = {}) {
  const file = path.join(OUT_DIR, name);
  await page.screenshot({ path: file, fullPage: options.fullPage ?? true });
  console.log("captured", path.relative(ROOT, file));
}

async function choose(page, scope, buttonName, optionName) {
  await scope.getByRole("button", { name: buttonName }).click();
  await page.getByRole("menuitemradio", { name: optionName }).click();
}

const desktop = await newPage({ width: 1440, height: 1000 });

// 1. Landing page
await desktop.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
await desktop.getByRole("heading", { level: 1, name: "CrownForms playground" }).waitFor();
await desktop.waitForTimeout(250);
await shot(desktop, "01-landing.png", { fullPage: true });
await shot(desktop, "01-landing-viewport.png", { fullPage: false });

const platformImports = desktop.locator("#platform-imports");
await platformImports.scrollIntoViewIfNeeded();
await desktop.waitForTimeout(250);
await platformImports.screenshot({ path: path.join(OUT_DIR, "17-form-vendor-imports.png") });
console.log("captured docs\\screenshots\\17-form-vendor-imports.png");
await desktop.goto(`${BASE_URL}/#platform-imports`, { waitUntil: "networkidle" });
await desktop.waitForTimeout(250);
await desktop.screenshot({ path: path.join(OUT_DIR, "26-landing-imports.png"), fullPage: true });
console.log("captured docs\\screenshots\\26-landing-imports.png");
await desktop.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });

// 2. Real public form: GDS wizard
await desktop.goto(`${BASE_URL}/?form=form-006`, { waitUntil: "networkidle" });
await desktop.getByRole("heading", { level: 1, name: "Your data" }).waitFor();
await desktop.waitForTimeout(250);
await shot(desktop, "02-gds-wizard-step-1.png");

await desktop.getByRole("button", { name: "Continue" }).click();
await desktop.getByRole("heading", { level: 1, name: "Enquiry details" }).waitFor();
await desktop.waitForTimeout(250);
await shot(desktop, "03-gds-wizard-step-2.png");

// Validation state
await desktop.getByRole("button", { name: "Continue" }).click();
await desktop.locator("#cf-error-summary").waitFor();
await desktop.waitForTimeout(250);
await shot(desktop, "04-gds-wizard-validation.png");

// Fill step 2 and step 3
await desktop.getByLabel("Number and ages of occupants").fill("2 adults, 3 children aged 4, 7 and 10");
await desktop
  .getByLabel("Description of property, number of bedrooms")
  .fill("Three bedroom terraced house, two bedrooms affected by damp");
await desktop
  .getByLabel("Nature and location of the disrepairs eg mould growth in the bathroom")
  .fill("Mould growth on the bathroom ceiling and bedroom window wall");
await desktop.getByRole("radio", { name: "Yes" }).check();
const contactDate = desktop.getByRole("group", { name: "What date?" });
await contactDate.getByLabel("Day").fill("20");
await contactDate.getByLabel("Month").fill("12");
await contactDate.getByLabel("Year").fill("2026");
await desktop.getByLabel("What was your landlord's response?").fill("They said they would arrange a repair visit.");
await desktop.getByRole("button", { name: "Continue" }).click();
await desktop.getByRole("heading", { level: 1, name: "Your details" }).waitFor();
await desktop.getByLabel("First name").fill("Sam");
await desktop.getByLabel("Last name").fill("Taylor");
await desktop.getByLabel("Email address").fill("sam.taylor@example.com");
await desktop.getByLabel("Phone number").fill("01632 960123");
await desktop.getByLabel("House number").fill("12");
await desktop.getByLabel("Street").fill("Test Street");
await desktop.getByLabel("Town").fill("Chester");
await desktop.getByLabel("Postcode").fill("CH1 1AA");
await desktop.waitForTimeout(200);
await shot(desktop, "05-gds-wizard-step-3.png");

await desktop.getByRole("button", { name: "Continue" }).click();
await desktop.getByRole("heading", { level: 1, name: "Check your answers before sending your form" }).waitFor();
await desktop.waitForTimeout(250);
await shot(desktop, "06-gds-check-answers.png");

await desktop.getByRole("button", { name: "Submit" }).click();
await desktop.getByRole("heading", { level: 1, name: "Form submitted" }).waitFor();
await desktop.getByText("Inspect live form state").click();
await desktop.waitForTimeout(250);
await shot(desktop, "07-gds-confirmation.png");

// 3. Designer inspection workspace (Fluent UI 9)
await desktop.goto(`${BASE_URL}/?form=form-006&view=designer`, { waitUntil: "networkidle" });
await desktop.getByText("CrownForms designer").waitFor();
await desktop.waitForTimeout(350);
await shot(desktop, "10-designer-overview.png", { fullPage: false });
const designerTree = desktop.getByRole("tree", { name: "Form structure" });
await desktop.getByLabel("Filter structure").fill("Number and ages of occupants");
await designerTree.getByText("Number and ages of occupants", { exact: true }).click();
await desktop.waitForTimeout(250);
await shot(desktop, "11-designer-field.png", { fullPage: false });
await desktop.getByRole("tab", { name: /Logic & validation/ }).click();
await desktop.waitForTimeout(250);
await shot(desktop, "12-designer-logic.png", { fullPage: false });

await desktop.getByRole("button", { name: "Edit Display condition" }).click();
const conditionDialog = desktop.getByRole("dialog");
await conditionDialog.getByRole("heading", { name: /Edit display condition/i }).waitFor();
await desktop.waitForTimeout(250);
await shot(desktop, "12b-designer-condition-dialog.png", { fullPage: false });

// Inline visual builder with function calls and a nested ANY group.
await conditionDialog.getByRole("button", { name: "Open visual builder for Display condition" }).click();
const builder = conditionDialog.getByRole("region", { name: "Display condition visual builder" });
const rootGroup = builder.getByTestId("builder-group").first();
const firstRule = rootGroup.getByTestId("builder-condition").nth(0);
await choose(desktop, firstRule, "Left operand identifier", /^Have you contacted you landlord\? — \{contact\}$/);
await firstRule.getByLabel("Right operand value").fill("no");
await rootGroup.getByRole("button", { name: "Add nested group" }).click();
const nestedGroup = rootGroup.getByTestId("builder-group").last();
await choose(desktop, nestedGroup, "Group match mode", "Any condition (or)");
const nestedRule = nestedGroup.getByTestId("builder-condition").nth(0);
await choose(desktop, nestedRule, "Left operand type", "Function call");
await choose(desktop, nestedRule, "Left operand argument 1 type", "Identifier (field or token)");
await choose(desktop, nestedRule, "Left operand argument 1 identifier", /^Number and ages of occupants — \{occupant\}$/);
await choose(desktop, nestedRule, "Condition operator", /is greater than \(>\)/);
await nestedRule.getByLabel("Right operand value").fill("5");
await nestedGroup.getByRole("button", { name: "Add condition" }).click();
const nestedCall = nestedGroup.getByTestId("builder-condition").nth(1);
await choose(desktop, nestedCall, "Left operand type", "Function call");
await choose(desktop, nestedCall, "Left operand function", /^startsWith — startsWith\(text, prefix\)/);
await choose(desktop, nestedCall, "Left operand argument 1 type", "Identifier (field or token)");
await choose(desktop, nestedCall, "Left operand argument 1 identifier", /^Postcode — \{landlordDetails\/postcode\}$/);
await nestedCall.getByLabel("Left operand argument 2 value").fill("CH");
await choose(desktop, nestedCall, "Condition operator", /is true \(boolean function result\)/);
await builder.getByTestId("builder-scroll").evaluate((element) => {
  element.scrollTop = 0;
});
await desktop.waitForTimeout(350);
await shot(desktop, "14-designer-visual-builder.png", { fullPage: false });
await builder.getByRole("button", { name: "Cancel" }).click();
await conditionDialog.getByRole("button", { name: "Cancel" }).click();
await desktop.getByRole("dialog").waitFor({ state: "hidden" });

await desktop.getByRole("tab", { name: "Choices" }).click();
await desktop.waitForTimeout(200);
await shot(desktop, "13-designer-choices.png", { fullPage: false });

// New form/service wizard and edits.
await desktop.getByRole("button", { name: "New form" }).click();
const newDialog = desktop.getByRole("dialog");
await newDialog.getByLabel("Form / service name").fill("Blue badge renewal");
await newDialog.getByLabel("Description", { exact: true }).fill("Order a replacement parking badge");
await newDialog.getByRole("button", { name: "Create form" }).click();
await desktop.waitForTimeout(1500);
await desktop.getByRole("tree", { name: "Form structure" }).getByText("Your name", { exact: true }).click();
await desktop.getByLabel("Label", { exact: true }).fill("Full name");
await desktop.getByLabel("Help text", { exact: true }).fill("As shown on your badge");
await desktop.getByRole("button", { name: "Add field", exact: true }).click();
await desktop.waitForTimeout(400);
await desktop.getByLabel("Label", { exact: true }).fill("Badge number");
await choose(desktop, desktop, "Field type", "Number (number)");
await desktop.waitForTimeout(900);
await shot(desktop, "16-designer-new-form.png", { fullPage: false });

// 4. Compatibility layout
await desktop.goto(`${BASE_URL}/?form=form-004&mode=compatibility`, { waitUntil: "networkidle" });
await desktop.getByText(/Compatibility layout is on/).waitFor();
await desktop.waitForTimeout(300);
await shot(desktop, "08-compatibility-form-004.png");

// 4.5 Converted platform: converted Jadu wizard and GOSS handler visibility
await desktop.goto(`${BASE_URL}/?form=form%3Ajadu-blue-badge`, { waitUntil: "networkidle" });
await desktop.getByRole("heading", { level: 1, name: "Your details" }).waitFor();
await desktop.waitForTimeout(300);
await shot(desktop, "18-form-jadu-preview.png", { fullPage: false });

await desktop.getByLabel("Full Name").fill("Ada Lovelace");
await desktop.getByLabel("Email Address").fill("ada@example.gov.uk");
await desktop.getByLabel("Date of Birth").fill("1815-12-10");
await desktop.getByRole("button", { name: "Continue" }).click();
await desktop.getByRole("heading", { level: 1, name: "Your address" }).waitFor();
await desktop.getByLabel("Address Line 1").fill("1 High Street");
await desktop.getByLabel("Postcode").fill("RG1 1AA");
await desktop.getByLabel("Country").selectOption("Wales");
await desktop.getByRole("button", { name: "Continue" }).click();
await desktop.getByRole("heading", { level: 1, name: "Your circumstances" }).waitFor();
await desktop.getByRole("radio", { name: "Yes" }).check();
await desktop.getByRole("checkbox", { name: "PIP" }).check();
await desktop.getByRole("checkbox", { name: "DLA" }).check();
await desktop.getByLabel("Additional information").fill("Needs a blue badge.");
await desktop.getByRole("button", { name: "Continue" }).click();
await desktop.getByRole("heading", { level: 1, name: "Check your answers" }).waitFor();
await desktop.getByRole("button", { name: "Submit" }).click();
await desktop.getByRole("heading", { level: 1, name: "Application complete" }).waitFor();
await desktop.getByText("Submission payload").click();
await desktop.waitForTimeout(300);
await shot(desktop, "20-form-confirmation.png", { fullPage: true });

await desktop.goto(`${BASE_URL}/?form=form%3Agoss-rwrbinorderv2`, { waitUntil: "networkidle" });
await desktop.getByRole("heading", { level: 1, name: "CUSTOMERDETAILS" }).waitFor();
await desktop.getByLabel("Title", { exact: true }).selectOption("Other");
await desktop.getByLabel("Other Title").waitFor();
await desktop.getByLabel("Other Title").scrollIntoViewIfNeeded();
await desktop.waitForTimeout(250);
await shot(desktop, "19-form-goss-visibility.png", { fullPage: false });

// 4.6 Power Pages converted flow and React Flow visual flow designer
await desktop.goto(`${BASE_URL}/?form=form%3Apowerpages-service-application`, { waitUntil: "networkidle" });
await desktop.getByRole("heading", { level: 1, name: "1 - Applicant Details" }).waitFor();
await desktop.waitForTimeout(250);
await shot(desktop, "22-form-powerpages-flow.png", { fullPage: false });
await desktop.getByLabel("Applicant name").fill("Ada Lovelace");
await desktop.getByLabel("Email address").fill("ada@example.gov.uk");
await desktop.getByLabel("Service applied for").selectOption("blue_badge");
await desktop.getByLabel("People in household").fill("3");
await desktop.getByLabel("I am eligible to apply").check();
await desktop.getByLabel("Supporting details").fill("Blue Badge eligibility criteria met");
await desktop.getByRole("button", { name: "Continue" }).click();
await desktop.getByRole("heading", { level: 1, name: "3 - Eligible Details" }).waitFor();
await desktop.getByLabel("Reason for eligibility").fill("Receives qualifying benefit");
await desktop.waitForTimeout(250);
await shot(desktop, "23-form-powerpages-eligible-step.png", { fullPage: false });

await desktop.goto(`${BASE_URL}/?form=form%3Apowerpages-service-application&view=flow`, { waitUntil: "networkidle" });
await desktop.locator(".react-flow__node").filter({ hasText: "2 - Eligible?" }).waitFor();
await desktop.locator(".react-flow__node").filter({ hasText: "2 - Eligible?" }).click();
await desktop.getByLabel("Stage condition formula", { exact: true }).waitFor();
await desktop.waitForTimeout(450);
await shot(desktop, "21-flow-designer-powerpages.png", { fullPage: false });
await desktop.waitForTimeout(250);
await shot(desktop, "25-flow-designer-expression.png", { fullPage: false });

await desktop.goto(`${BASE_URL}/?form=form%3Anew&view=flow`, { waitUntil: "networkidle" });
await desktop.locator(".react-flow__node").filter({ hasText: "Your details" }).waitFor();
await desktop.locator(".react-flow__node").filter({ hasText: "Your details" }).click();
await desktop.getByLabel("Stage title").waitFor();
await desktop.waitForTimeout(450);
await shot(desktop, "24-flow-designer-new-service.png", { fullPage: false });

// 4. Mobile
const mobile = await newPage({ width: 390, height: 844 });
await mobile.goto(`${BASE_URL}/?form=form-006`, { waitUntil: "networkidle" });
await mobile.getByRole("heading", { level: 1, name: "Your data" }).waitFor();
await mobile.getByRole("button", { name: "Continue" }).click();
await mobile.getByRole("heading", { level: 1, name: "Enquiry details" }).waitFor();
await mobile.waitForTimeout(250);
await shot(mobile, "09-mobile-form-006.png");

await browser.close();
if (consoleErrors.length > 0) {
  console.error("Browser console errors:", consoleErrors);
  process.exitCode = 1;
} else {
  console.log("No browser console errors.");
}
