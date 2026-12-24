import { expect, test } from "@playwright/test";

const BASE_URL = "http://127.0.0.1:3102";

test.describe("AWS SigV4 connector profile in admin previews", () => {
  test("shows the safe SigV4 description in a dry-run preview without leaking signing secrets", async ({ page }) => {
    await page.goto("/admin", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();

    const save = await page.request.put(`${BASE_URL}/admin/api/connectors/e2e-sigv4`, {
      data: {
        name: "AWS SigV4 E2E",
        type: "http",
        enabled: true,
        config: {
          baseUrl: "https://execute-api.eu-west-2.amazonaws.com",
          allowPrivate: true,
          headers: { "x-source": "crownforms" },
          auth: {
            type: "awsSigV4",
            accessKeyId: "AKIAEXAMPLEKEY",
            secretAccessKey: "super-secret-signing-key",
            sessionToken: "super-secret-session-token",
            region: "eu-west-2",
            service: "execute-api",
            includeContentSha256: true,
          },
        },
      },
    });
    expect(save.status()).toBe(200);
    const saved = await save.text();
    // Admin write responses must not echo secret signing material either.
    expect(saved).not.toContain("super-secret-signing-key");
    expect(saved).not.toContain("super-secret-session-token");

    await page.goto("/admin/connectors", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Actions for AWS SigV4 E2E" }).click();
    await page.getByRole("menuitem", { name: "Dry-run connector", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Dry-run AWS SigV4 E2E" })).toBeVisible();
    await dialog.getByRole("button", { name: "Run dry-run" }).click();

    const preview = dialog.getByLabel("Dry-run preview");
    await expect(preview).toBeVisible();
    const previewText = (await preview.textContent()) ?? "";
    expect(previewText).toContain('"type": "awsSigV4"');
    expect(previewText).toContain('"region": "eu-west-2"');
    expect(previewText).toContain('"service": "execute-api"');
    expect(previewText).toContain('"sessionTokenSet": true');
    expect(previewText).toContain('"includeContentSha256": true');
    expect(previewText).toContain('"x-source": "crownforms"');
    expect(previewText).not.toContain("super-secret-signing-key");
    expect(previewText).not.toContain("super-secret-session-token");
    expect(previewText).not.toContain("AKIAEXAMPLEKEY");
  });
});
