import { expect, test } from "@playwright/test";

test.describe("Designer undo/redo and draft recovery", () => {
  test("undoes and redoes edits, saves a server checkpoint and recovers it after local storage is cleared", async ({ page }) => {
    const formId = "designer-draft-e2e";
    const login = await page.request.post("/admin/api/login", {
      data: { displayName: "Designer draft e2e", globalAdmin: true },
    });
    expect(login.ok()).toBeTruthy();
    const published = await page.request.post("/admin/api/forms/publish", {
      data: {
        version: "v1",
        definition: {
          format: "crownforms/form",
          version: "1.0",
          id: formId,
          name: formId,
          title: "Designer draft e2e",
          sections: [
            {
              id: "details",
              title: "Details",
              fields: [{ key: "name", type: "text", label: "Name" }],
            },
          ],
        },
      },
    });
    expect(published.ok()).toBeTruthy();

    await page.goto(`/admin/designer?form=${formId}`, { waitUntil: "networkidle" });
    await expect(page.getByRole("tab", { name: "Form details" })).toBeVisible();
    await page.getByRole("tab", { name: "Form details" }).click();
    const nameInput = page.getByLabel("Form / service name");
    await expect(nameInput).toHaveValue("Designer draft e2e");

    // Undo/redo restores tree edits.
    await nameInput.fill("Designer draft e2e updated");
    await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Redo" })).toBeDisabled();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(nameInput).toHaveValue("Designer draft e2e");
    await expect(page.getByRole("button", { name: "Redo" })).toBeEnabled();
    await page.getByRole("button", { name: "Redo" }).click();
    await expect(nameInput).toHaveValue("Designer draft e2e updated");

    // The debounced checkpoint reaches the per-user server draft store.
    await expect(page.getByTestId("designer-draft-status")).toContainText("Draft saved", { timeout: 10_000 });

    // Clear browser storage and reload: the server checkpoint is restored instead.
    await page.evaluate(() => window.localStorage.clear());
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByText("Recovered your saved draft from the server. Reset to discard it.")).toBeVisible();
    await page.getByRole("tab", { name: "Form details" }).click();
    await expect(page.getByLabel("Form / service name")).toHaveValue("Designer draft e2e updated");

    // Reset discards the saved draft and restores the loaded version.
    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Reset" }).click();
    await expect(page.getByLabel("Form / service name")).toHaveValue("Designer draft e2e");
    await expect(page.getByText("Restored the loaded definition and discarded the saved draft.")).toBeVisible();

    const cleared = await page.request.get(`/admin/api/designer/drafts/${encodeURIComponent(`form:${formId}:v1`)}`);
    expect(cleared.ok()).toBeTruthy();
    expect(await cleared.json()).toEqual({ draft: null });
  });
});
