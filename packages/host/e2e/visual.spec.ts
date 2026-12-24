import { expect, test, type APIRequestContext } from "@playwright/test";
import type { FormDefinition } from "@crownforms/core";

const FORM_ID = "visual-regression-e2e";

function visualForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: FORM_ID,
    name: "Visual regression form",
    title: "Visual regression form",
    description: "Stable public form journey used for screenshot baselines.",
    sections: [
      {
        id: "details",
        title: "Your details",
        fields: [
          { key: "first_name", type: "text", label: "First name", required: true, requiredMessage: "Enter your first name" },
          { key: "email", type: "email", label: "Email address", required: true, requiredMessage: "Enter your email address" },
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
    submission: { continueLabel: "Submit", message: "Thanks, your reference is {{0}}." },
  };
}

async function ensureVisualForm(request: APIRequestContext): Promise<void> {
  const login = await request.post("/admin/api/login", {
    data: { displayName: "Visual baseline", globalAdmin: true },
  });
  expect(login.ok()).toBeTruthy();
  const published = await request.post("/admin/api/forms/publish", {
    data: { definition: visualForm(), version: `visual-${Date.now()}` },
  });
  expect(published.ok()).toBeTruthy();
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

test.use({ viewport: { width: 1280, height: 900 } });

test.describe("public form visual regression baselines", () => {
  test("captures stable public form, validation error and check-answers states", async ({ page, request }) => {
    await ensureVisualForm(request);
    await page.goto(`/forms/${FORM_ID}`, { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toBeVisible();
    await expect(page).toHaveScreenshot("public-form.png", { fullPage: true, animations: "disabled" });

    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.locator("[role=alert].govuk-error-summary")).toBeVisible();
    await expect(page).toHaveScreenshot("validation-error.png", { fullPage: true, animations: "disabled" });

    await page.getByLabel("First name").fill("Ada");
    await page.getByLabel("Email address").fill("ada@example.gov.uk");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Preferences" })).toBeVisible();
    await page.getByRole("radio", { name: "Email" }).check();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Check your answers" })).toBeVisible();
    await expect(page).toHaveScreenshot("check-answers.png", { fullPage: true, animations: "disabled" });
  });
});
