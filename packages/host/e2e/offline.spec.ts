import { expect, test, type APIRequestContext } from "@playwright/test";
import type { FormDefinition } from "@crownforms/core";

function offlineDefinition(formId: string): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: formId,
    name: formId,
    title: "Offline field survey",
    sections: [
      {
        id: "details",
        title: "Your details",
        fields: [
          { key: "fullName", type: "text", label: "Full name", required: true },
          { key: "email", type: "email", label: "Email address", required: true },
          { key: "notes", type: "textarea", label: "Notes" },
          { key: "photo", type: "image", label: "Photo" },
        ],
      },
    ],
    submission: { continueLabel: "Submit", message: "Thanks, your reference is {{0}}." },
  };
}

async function ensurePublicForm(request: APIRequestContext, formId: string): Promise<void> {
  const login = await request.post("/admin/api/login", {
    data: { displayName: "Offline E2E", globalAdmin: true },
  });
  expect(login.ok()).toBeTruthy();
  const published = await request.post("/admin/api/forms/publish", {
    data: { definition: offlineDefinition(formId), version: `offline-${Date.now()}` },
  });
  expect(published.ok()).toBeTruthy();
  const grant = await request.post("/admin/api/permissions", {
    data: {
      scopeType: "form",
      scopeId: formId,
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    },
  });
  expect(grant.ok() || grant.status() === 409).toBeTruthy();
}

test("captures an offline submission with an attachment and syncs it idempotently when back online", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const formId = `offline-e2e-${Date.now()}`;
  await ensurePublicForm(page.request, formId);

  await page.goto(`/forms/${formId}`, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toBeVisible();

  // Go offline before entering anything: drafts, edits, uploads and submission
  // are all captured locally on this device.
  await context.setOffline(true);
  await expect(page.locator('[data-offline-status="offline"]')).toBeVisible();

  await page.getByLabel("Full name").fill("Ada Offline");
  await page.getByLabel("Email address").fill("ada.offline@example.gov.uk");
  await page.getByLabel("Notes").fill("Captured while disconnected in the field.");
  await page.getByLabel("Photo").setInputFiles({
    name: "evidence.png",
    mimeType: "image/png",
    buffer: Buffer.from([137, 80, 78, 71, 1, 2, 3, 4]),
  });
  await expect(page.getByText("evidence.png")).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Check your answers" })).toBeVisible();
  await expect(page.getByText("Ada Offline")).toBeVisible();
  await expect(page.getByText("Captured while disconnected in the field.")).toBeVisible();
  await page.getByRole("button", { name: "Submit" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Application complete" })).toBeVisible();
  await expect(page.getByText(/saved on this device|will be sent automatically/i).first()).toBeVisible();
  await expect(page.locator("[data-offline-pending]")).toHaveAttribute("data-offline-pending", "1");

  const queued = await page.evaluate(() => {
    const items = JSON.parse(window.localStorage.getItem("crownforms:offline:submissions:v1") ?? "[]") as Array<{
      id: string;
      status: string;
      values: { fullName?: string; photo?: Array<{ id?: string }> };
    }>;
    return items[0] ?? null;
  });
  expect(queued).toBeTruthy();
  expect(queued?.status).toBe("pending");
  expect(queued?.values.fullName).toBe("Ada Offline");
  const localAttachmentId = queued?.values.photo?.[0]?.id ?? "";
  expect(localAttachmentId).toMatch(/^offline:/);

  // Attachment bytes are stored in IndexedDB until sync.
  const storedBytes = await page.evaluate(async (id: string) => {
    return await new Promise<number>((resolve) => {
      const request = indexedDB.open("crownforms-offline", 1);
      request.onerror = () => resolve(-1);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("blobs", "readonly");
        const get = tx.objectStore("blobs").get(id);
        get.onerror = () => resolve(-1);
        get.onsuccess = () => {
          const value = get.result as unknown;
          const bytes = value instanceof Uint8Array ? value.byteLength : value instanceof ArrayBuffer ? value.byteLength : 0;
          db.close();
          resolve(bytes);
        };
      };
    });
  }, localAttachmentId);
  expect(storedBytes).toBe(8);

  // Reconnect: the online event flushes the queue, uploads the attachment and
  // commits the submission through the idempotent offline endpoint.
  await context.setOffline(false);
  await expect(page.locator('[data-offline-synced="1"]')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => page.evaluate(() => {
    const items = JSON.parse(window.localStorage.getItem("crownforms:offline:submissions:v1") ?? "[]") as Array<{ status: string; reference?: string }>;
    return items[0]?.status;
  })).toBe("synced");

  const submissionsResponse = await page.request.get(`/admin/api/submissions?formId=${encodeURIComponent(formId)}`);
  expect(submissionsResponse.ok()).toBeTruthy();
  const submissions = (await submissionsResponse.json()) as {
    total: number;
    items: Array<{ sessionId: string; idempotencyKey?: string; reference: string }>;
  };
  expect(submissions.total).toBe(1);
  expect(submissions.items[0]?.idempotencyKey).toBe(queued?.id);
  const detailResponse = await page.request.get(
    `/admin/api/submissions/${encodeURIComponent(submissions.items[0]!.sessionId)}`,
  );
  expect(detailResponse.ok()).toBeTruthy();
  const detail = (await detailResponse.json()) as {
    submission: {
      payload: { values: Record<string, unknown> };
      confirmation: { offlineClientSubmissionId?: string; offlineDeviceId?: string };
    };
  };
  expect(detail.submission.confirmation.offlineClientSubmissionId).toBe(queued?.id);
  expect(detail.submission.confirmation.offlineDeviceId).toMatch(/^device-/);
  expect(detail.submission.payload.values).toMatchObject({
    fullName: "Ada Offline",
    email: "ada.offline@example.gov.uk",
    notes: "Captured while disconnected in the field.",
  });
  const uploadedPhoto = (detail.submission.payload.values.photo as Array<{ id: string; name: string }>)[0];
  expect(uploadedPhoto?.name).toBe("evidence.png");
  expect(uploadedPhoto?.id).toBeTruthy();
  expect(uploadedPhoto?.id.startsWith("offline:")).toBe(false);

  // Reloading after sync starts a fresh session rather than replaying the
  // offline confirmation for an already-synced submission.
  await page.goto(`/forms/${formId}`, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toBeVisible();
});
