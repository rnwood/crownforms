import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { FormDefinition } from "@crownforms/core";

const FORM_ID = "a11y-e2e";

function testDefinition(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: FORM_ID,
    name: "Accessibility test form",
    title: "Accessibility test form",
    description: "A short form used to verify accessible defaults.",
    sections: [
      {
        id: "details",
        title: "Your details",
        fields: [
          {
            key: "first_name",
            type: "text",
            label: "First name",
            required: true,
            requiredMessage: "Enter your first name",
          },
          {
            key: "email",
            type: "text",
            label: "Email address",
            required: true,
            requiredMessage: "Enter your email address",
          },
          {
            key: "postcode",
            type: "text",
            label: "Postcode",
            layout: { labelPosition: "hidden" },
          },
        ],
      },
      {
        id: "preferences",
        title: "Preferences",
        fields: [
          {
            key: "contact",
            type: "radio",
            label: "Contact preference",
            required: true,
            requiredMessage: "Choose a contact preference",
            options: [
              { label: "Email", value: "email" },
              { label: "Phone", value: "phone" },
            ],
          },
        ],
      },
    ],
    submission: {
      continueLabel: "Submit",
      message: "Thanks, your reference is {{0}}.",
    },
  };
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

async function ensurePublicForm(request: APIRequestContext): Promise<void> {
  const login = await request.post("/admin/api/login", {
    data: { displayName: "Accessibility audit", globalAdmin: true },
  });
  expect(login.ok()).toBeTruthy();
  const published = await request.post("/admin/api/forms/publish", {
    data: { definition: testDefinition(), version: `a11y-${Date.now()}` },
  });
  expect(published.ok()).toBeTruthy();
  // Grant anonymous completion only for this audit form so other e2e fixtures keep their access defaults.
  const permissions = await request.get(`/admin/api/permissions?scopeType=form&scopeId=${FORM_ID}`);
  expect(permissions.ok()).toBeTruthy();
  const body = (await permissions.json()) as {
    grants?: Array<{ subjectType: string; subjectId: string; permission: string }>;
  };
  const exists = (body.grants ?? []).some(
    (grant) => grant.subjectType === "team" && grant.subjectId === "anonymous" && grant.permission === "forms.complete",
  );
  if (!exists) {
    const grant = await request.post("/admin/api/permissions", {
      data: {
        scopeType: "form",
        scopeId: FORM_ID,
        subjectType: "team",
        subjectId: "anonymous",
        permission: "forms.complete",
      },
    });
    expect(grant.ok()).toBeTruthy();
  }
}

test.describe("public accessibility defaults", () => {
  test("covers form, validation, check answers and confirmation states with axe, focus and keyboard checks", async ({
    page,
    request,
  }) => {
    await ensurePublicForm(request);
    await page.goto(`/forms/${FORM_ID}`, { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toBeVisible();

    // Landmarks and single logical heading.
    await expect(page.locator("header.govuk-template__header")).toBeVisible();
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.locator("footer.govuk-template__footer")).toBeVisible();
    await expect(page.getByRole("link", { name: "Skip to main content" })).toHaveAttribute("href", "#main-content");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);

    // Autocomplete inference and visually hidden labels.
    await expect(page.getByLabel("First name")).toHaveAttribute("autocomplete", "given-name");
    await expect(page.getByLabel("Email address")).toHaveAttribute("autocomplete", "email");
    await expect(page.getByLabel("Postcode")).toHaveAttribute("autocomplete", "postal-code");
    await expect(page.locator('label[for="form-postcode"]')).toHaveClass(/govuk-visually-hidden/);
    expect(await seriousViolations(page)).toEqual([]);

    // Failed submission focuses a focusable error summary with named close control.
    await page.getByRole("button", { name: "Continue" }).click();
    const summary = page.locator("[role=alert].govuk-error-summary");
    await expect(summary).toBeVisible();
    await expect(summary).toBeFocused();
    await expect(summary).toHaveAttribute("tabindex", "-1");
    const firstError = page.getByLabel("First name");
    await expect(firstError).toHaveAttribute("aria-invalid", "true");
    await expect(firstError).toHaveAttribute("aria-describedby", /form-first_name-error/);
    expect(await seriousViolations(page)).toEqual([]);

    // Escape dismisses the summary; re-validating restores and focuses it; close button also works.
    await page.keyboard.press("Escape");
    await expect(summary).toHaveCount(0);
    await expect(firstError).toHaveAttribute("aria-invalid", "true");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(summary).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Dismiss error summary" })).toBeFocused();
    const closeStyles = await page.getByRole("button", { name: "Dismiss error summary" }).evaluate((element) => {
      const style = getComputedStyle(element);
      return { outline: style.outlineStyle, boxShadow: style.boxShadow, background: style.backgroundColor };
    });
    expect(closeStyles.outline !== "none" || closeStyles.boxShadow !== "none" || closeStyles.background !== "rgba(0, 0, 0, 0)").toBe(true);
    await page.keyboard.press("Enter");
    await expect(summary).toHaveCount(0);

    // Summary links focus the matching control.
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(summary).toBeFocused();
    await summary.getByRole("link", { name: "Enter your first name" }).click();
    await expect(firstError).toBeFocused();

    await firstError.fill("Ada");
    await page.getByLabel("Email address").fill("ada@example.gov.uk");
    await page.getByLabel("Postcode").fill("RG1 1AA");
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.getByRole("heading", { level: 1, name: "Preferences" })).toBeVisible();
    await expect(page.getByRole("group", { name: "Contact preference" })).toBeVisible();
    await page.getByRole("radio", { name: "Email" }).check();
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.getByRole("heading", { level: 1, name: "Check your answers" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Your details" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Preferences" })).toBeVisible();
    await expect(page.locator(".govuk-summary-list")).toHaveCount(2);
    await expect(page.locator(".govuk-summary-list__key")).toContainText(["First name", "Email address", "Postcode", "Contact preference"]);
    expect(await seriousViolations(page)).toEqual([]);

    await page.getByRole("button", { name: "Submit" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Application complete" })).toBeVisible();
    await expect(page.getByText("Thanks, your reference is", { exact: false })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test("passes axe in the embedded form and at a 320px mobile viewport without horizontal scroll", async ({
    page,
    request,
  }) => {
    await ensurePublicForm(request);
    await page.goto(`/embed/forms/${FORM_ID}`, { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toBeVisible();
    await expect(page.locator(".govuk-header")).toHaveCount(0);
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByLabel("First name")).toHaveAttribute("autocomplete", "given-name");
    expect(await seriousViolations(page)).toEqual([]);

    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.locator("[role=alert].govuk-error-summary")).toBeFocused();
    expect(await seriousViolations(page)).toEqual([]);

    // 320px CSS reflow check on both the public and embedded form pages.
    await page.setViewportSize({ width: 320, height: 800 });
    for (const path of [`/forms/${FORM_ID}`, `/embed/forms/${FORM_ID}`]) {
      await page.goto(path, { waitUntil: "networkidle" });
      await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toBeVisible();
      const overflow = await page.evaluate(() => {
        const doc = document.documentElement;
        return Math.max(doc.scrollWidth - doc.clientWidth, document.body.scrollWidth - doc.clientWidth);
      });
      expect(overflow).toBeLessThanOrEqual(1);
      expect(await seriousViolations(page)).toEqual([]);
    }
  });

  test("keeps the admin examples dialog accessible", async ({ page }) => {
    await signIn(page);
    await page.goto("/admin/forms", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Import example" }).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Import an example" })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
  });

  test("keeps the designer condition dialog accessible", async ({ page }) => {
    await signIn(page);
    await page.goto("/admin/forms", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Import example" }).first().click();
    const importDialog = page.getByRole("dialog");
    await importDialog.getByLabel("Filter examples").fill("Housing disrepair enquiry");
    await importDialog.getByRole("listitem").filter({ hasText: "Housing disrepair enquiry" }).first().getByRole("button").click();
    await expect(importDialog.getByRole("heading", { name: "Create mock data sources" })).toBeVisible();
    await importDialog.getByRole("button", { name: "Skip for now" }).click();
    await expect(page).toHaveURL(/\/admin\/designer\?import=1$/);
    await expect(page.locator(".cf-admin-page > header").getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Flow", exact: true })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Form editor", exact: true }).click();

    const showStructure = page.getByRole("button", { name: "Show structure" });
    if ((await showStructure.count()) > 0) await showStructure.click();
    const structure = page.getByRole("tree", { name: "Form structure" });
    await expect(structure).toBeVisible();
    await page.getByLabel("Filter structure").fill("What date?");
    await structure.getByText("What date?", { exact: true }).click();
    await page.getByRole("tab", { name: /Logic & validation/ }).click();
    await page.getByRole("button", { name: "Edit Custom validation condition" }).click();
    const conditionDialog = page.getByRole("dialog");
    await expect(conditionDialog.getByRole("heading", { name: "Edit custom validation condition" })).toBeVisible();
    await expect(
      conditionDialog.getByRole("textbox", { name: "Custom validation condition formula", exact: true }),
    ).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
    await conditionDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(conditionDialog).toHaveCount(0);
  });
});
