import { expect, test, type APIRequestContext } from "@playwright/test";
import type { FormDefinition } from "@crownforms/core";

function caseDefinition(formId: string): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: formId,
    name: formId,
    title: "Case tracking test form",
    sections: [
      {
        id: "details",
        title: "Your details",
        fields: [
          { key: "fullName", type: "text", label: "Full name", required: true },
          { key: "email", type: "email", label: "Email address", required: true },
        ],
      },
    ],
    submission: { continueLabel: "Submit", message: "Thanks, your reference is {{0}}." },
  };
}

async function ensurePublicForm(request: APIRequestContext, formId: string): Promise<void> {
  const login = await request.post("/admin/api/login", {
    data: { displayName: "Case E2E", globalAdmin: true },
  });
  expect(login.ok()).toBeTruthy();
  const published = await request.post("/admin/api/forms/publish", {
    data: { definition: caseDefinition(formId), version: `case-${Date.now()}` },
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

test("submits a form, tracks the case publicly and updates status/tasks from the admin Cases page", async ({ page }) => {
  test.setTimeout(120_000);
  const formId = `case-e2e-${Date.now()}`;
  await ensurePublicForm(page.request, formId);

  await page.goto(`/forms/${formId}`, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1, name: "Your details" })).toBeVisible();
  await page.getByLabel("Full name").fill("Ada Applicant");
  await page.getByLabel("Email address").fill("ada.applicant@example.gov.uk");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your answers" })).toBeVisible();
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Application complete" })).toBeVisible();
  const caseReferenceText = (await page.getByText(/Your case reference is/).textContent()) ?? "";
  const caseReference = /CASE-[A-Z2-9]{8}/.exec(caseReferenceText)?.[0];
  expect(caseReference).toBeTruthy();

  await page.getByRole("link", { name: "Track your case" }).click();
  await expect(page).toHaveURL(/\/case-status$/);
  await page.getByLabel("Case reference").fill(caseReference!);
  await page.getByLabel("Email address").fill("ada.applicant@example.gov.uk");
  await page.getByRole("button", { name: "Check case status" }).click();
  const publicResult = page.locator("#cf-case-status-result");
  await expect(publicResult).toBeVisible();
  await expect(publicResult).toContainText("Received");
  await expect(publicResult).toContainText("Case received");

  // Staff queue: open the case, publish a status update with a message and an internal note.
  await page.goto("/admin/cases", { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1, name: "Cases" })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(caseReference!) }).click();
  await expect(page.getByRole("heading", { name: new RegExp(`Case ${caseReference!}`) })).toBeVisible();
  const detailPanel = page.locator(".fui-Card").filter({
    has: page.getByRole("heading", { name: new RegExp(`Case ${caseReference!}`) }),
  });
  await page.getByLabel("Status").selectOption("in_progress");
  await detailPanel.getByLabel("Priority").selectOption("high");
  await detailPanel.getByLabel("Queue").fill("benefits-team");
  await detailPanel.getByLabel("Assigned to").fill("caseworker@example.gov.uk");
  await page.getByLabel(/Public message/).fill("We are reviewing your application.");
  await page.getByLabel(/Internal note/).fill("Check supporting evidence.");
  await page.getByRole("button", { name: "Save update" }).click();
  await expect(page.getByText("Case updated and the public timeline refreshed.")).toBeVisible();
  await expect(page.getByText("We are reviewing your application.")).toBeVisible();
  await expect(detailPanel.getByLabel("Queue")).toHaveValue("benefits-team");
  await expect(detailPanel.getByLabel("Assigned to").first()).toHaveValue("caseworker@example.gov.uk");
  await expect(page.getByText(/Queue set to benefits-team/)).toBeVisible();

  // Add and complete an internal task.
  await page.getByLabel("Task title").fill("Review supporting documents");
  await page.getByPlaceholder("Team or email").fill("team@example.gov.uk");
  await page.getByRole("button", { name: "Add task" }).click();
  await expect(page.getByText("Task added.")).toBeVisible();
  await expect(page.getByText("Review supporting documents", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Mark done" }).click();
  await expect(page.getByText("Task marked done.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();

  // Public portal shows the new status, public message and task aggregate, but no internal data.
  await page.goto("/case-status", { waitUntil: "networkidle" });
  await page.getByLabel("Case reference").fill(caseReference!);
  await page.getByLabel("Email address").fill("ada.applicant@example.gov.uk");
  await page.getByRole("button", { name: "Check case status" }).click();
  await expect(publicResult).toBeVisible();
  await expect(publicResult).toContainText("In progress");
  await expect(publicResult).toContainText("We are reviewing your application.");
  await expect(publicResult).toContainText("1 of 1 completed");
  await expect(page.getByText("Check supporting evidence.")).toHaveCount(0);
  await expect(page.getByText("Review supporting documents")).toHaveCount(0);
  await expect(page.getByText("team@example.gov.uk")).toHaveCount(0);
  await expect(page.getByText("benefits-team")).toHaveCount(0);
  await expect(page.getByText("caseworker@example.gov.uk")).toHaveCount(0);

  // Wrong email is rejected with the generic error.
  await page.getByLabel("Email address").fill("someone.else@example.gov.uk");
  await page.getByRole("button", { name: "Check case status" }).click();
  await expect(page.locator("#cf-case-status-error")).toContainText("No case matches that reference and email address.");
});
