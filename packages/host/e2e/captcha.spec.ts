import { expect, test, type APIRequestContext } from "@playwright/test";
import type { FormDefinition } from "@crownforms/core";

const FORM_ID = "captcha-e2e-form";

function captchaForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: FORM_ID,
    name: "CAPTCHA public form",
    title: "CAPTCHA public form",
    description: "Form protected by the deterministic mock CAPTCHA gate.",
    sections: [
      {
        id: "details",
        title: "Your details",
        fields: [{ key: "name", type: "text", label: "Your name", required: true, requiredMessage: "Enter your name" }],
      },
    ],
    submission: { continueLabel: "Submit", message: "Thanks, your reference is {{0}}." },
  };
}

async function ensureForm(request: APIRequestContext): Promise<void> {
  const login = await request.post("/admin/api/login", {
    data: { displayName: "Captcha e2e", globalAdmin: true },
  });
  expect(login.ok()).toBeTruthy();
  const published = await request.post("/admin/api/forms/publish", {
    data: { definition: captchaForm(), version: "v1" },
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

test.describe("CAPTCHA-protected public form journey", () => {
  test("blocks direct session creation without a token, gates the public UI, and submits after solving the mock CAPTCHA", async ({
    page,
    request,
  }) => {
    await ensureForm(request);
    // Direct API call without the CAPTCHA header is rejected with 403 captcha_required.
    const direct = await request.post(`/v1/forms/${FORM_ID}/sessions`, {
      headers: { "x-crownforms-captcha": "" },
      data: {},
    });
    expect(direct.status()).toBe(403);
    expect(((await direct.json()) as { error: { code: string } }).error.code).toBe("captcha_required");

    await page.goto(`/forms/${FORM_ID}`, { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1, name: "Verify you are human" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toHaveCount(0);
    const checkbox = page.getByRole("checkbox", { name: "Verify you are human" });
    // Click instead of check(): solving the CAPTCHA immediately unmounts the gate checkbox.
    await checkbox.click();

    // Solving the mock CAPTCHA sends the token header on session creation and reveals the form.
    await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toBeVisible({ timeout: 15_000 });
    await page.getByLabel("Your name").fill("Ada Lovelace");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Check your answers" })).toBeVisible();
    await page.getByRole("button", { name: "Submit" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Application complete" })).toBeVisible();
    await expect(page.getByText("Thanks, your reference is", { exact: false })).toBeVisible();
  });

  test("configures per-form CAPTCHA protection from the admin access settings and applies it to the public form", async ({
    page,
  }) => {
    await ensureForm(page.request);
    const login = await page.request.post("/admin/api/login", {
      data: { displayName: "CAPTCHA settings e2e", globalAdmin: true },
    });
    expect(login.ok()).toBeTruthy();

    await page.goto(`/admin/forms/${FORM_ID}`, { waitUntil: "networkidle" });
    const captchaSelect = page.getByLabel("CAPTCHA protection");
    await expect(captchaSelect).toBeVisible();
    await expect(page.getByText(/Host default enforces CAPTCHA \(mock\)/)).toBeVisible();

    // Turn CAPTCHA off for this service only.
    await captchaSelect.selectOption("off");
    await page.getByRole("button", { name: "Save access settings" }).click();
    await expect(page.getByText("Access, CAPTCHA and theme settings saved.")).toBeVisible();
    const saved = await page.request.get(`/admin/api/forms/${FORM_ID}`);
    expect(await saved.json()).toMatchObject({ settings: { captcha: { mode: "off", protect: [] } } });

    await page.goto(`/forms/${FORM_ID}`, { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Verify you are human" })).toHaveCount(0);

    // Re-enable CAPTCHA for this service from the admin UI.
    await page.goto(`/admin/forms/${FORM_ID}`, { waitUntil: "networkidle" });
    await page.getByLabel("CAPTCHA protection").selectOption("on");
    await expect(page.getByRole("checkbox", { name: "Starting a form (creating a session)" })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: "Submitting final answers" })).not.toBeChecked();
    await page.getByRole("button", { name: "Save access settings" }).click();
    await expect(page.getByText("Access, CAPTCHA and theme settings saved.")).toBeVisible();
    const reenabled = await page.request.get(`/admin/api/forms/${FORM_ID}`);
    expect(await reenabled.json()).toMatchObject({ settings: { captcha: { mode: "on", protect: ["session"] } } });

    await page.goto(`/forms/${FORM_ID}`, { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1, name: "Verify you are human" })).toBeVisible();
    await page.getByRole("checkbox", { name: "Verify you are human" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toBeVisible({ timeout: 15_000 });
  });
});
