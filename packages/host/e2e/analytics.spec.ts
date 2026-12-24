import { expect, test } from "@playwright/test";
import type { FormDefinition } from "@crownforms/core";

function analyticsForm(formId: string): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: formId,
    name: formId,
    title: "Analytics e2e form",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [{ key: "name", type: "text", label: "Name", required: true }],
      },
    ],
    submission: { continueLabel: "Submit", message: "Thanks, your reference is {{0}}." },
  };
}

test("shows submission analytics and event subscription admin pages", async ({ page }) => {
  const formId = `analytics-e2e-${Date.now()}`;
  const login = await page.request.post("/admin/api/login", {
    data: { displayName: "Analytics E2E", globalAdmin: true },
  });
  expect(login.ok()).toBeTruthy();
  const published = await page.request.post("/admin/api/forms/publish", {
    data: { definition: analyticsForm(formId), version: `analytics-${Date.now()}` },
  });
  expect(published.ok()).toBeTruthy();
  const grant = await page.request.post("/admin/api/permissions", {
    data: {
      scopeType: "form",
      scopeId: formId,
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    },
  });
  expect(grant.ok() || grant.status() === 409).toBeTruthy();

  await page.goto(`/forms/${formId}`, { waitUntil: "networkidle" });
  await page.getByLabel("Name").fill("Analytics Applicant");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Application complete" })).toBeVisible();

  // Give the created case a queue/assignee/SLA so the call-centre queue dashboard shows workload.
  const casesResponse = await page.request.get(`/admin/api/cases?formId=${formId}`);
  expect(casesResponse.ok()).toBeTruthy();
  const casesBody = (await casesResponse.json()) as { items: Array<{ id: string }> };
  expect(casesBody.items.length).toBeGreaterThan(0);
  const caseId = casesBody.items[0]!.id;
  const updatedCase = await page.request.patch(`/admin/api/cases/${caseId}`, {
    data: {
      queue: "benefits-team",
      assignedTo: "caseworker@example.gov.uk",
      priority: "high",
      slaDueAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    },
  });
  expect(updatedCase.ok()).toBeTruthy();

  await page.goto("/admin/analytics", { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1, name: "Analytics" })).toBeVisible();
  await expect(page.getByText("Submissions over time")).toBeVisible();
  await expect(page.getByText("Submissions by form")).toBeVisible();
  await expect(page.getByText("Call-centre queue dashboard")).toBeVisible();
  const queueRow = page.getByTestId("queue-row-benefits-team");
  await expect(queueRow).toBeVisible();
  await expect(queueRow).toContainText("benefits-team");
  await expect(queueRow).toContainText("high");
  await expect(page.getByRole("table", { name: "Queue assignee workload" })).toContainText("caseworker@example.gov.uk");
  await expect(page.getByText("SLA and priority")).toBeVisible();
  await expect(page.getByRole("table", { name: "Assignee workload", exact: true })).toContainText(
    "caseworker@example.gov.uk",
  );
  await expect(page.getByText("Cases by status")).toBeVisible();
  await expect(page.getByText("Task workload")).toBeVisible();
  await expect(page.getByRole("cell", { name: /Analytics e2e form/ })).toBeVisible();
  await expect(page.getByText("System health")).toBeVisible();
  await page.getByLabel("Period").selectOption("7");
  await expect(page.getByRole("cell", { name: /Analytics e2e form/ })).toBeVisible();

  await page.goto("/admin/webhooks", { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1, name: "Event subscriptions" })).toBeVisible();
  await expect(page.getByText("Add subscription")).toBeVisible();
  await expect(page.getByText("Recent deliveries")).toBeVisible();

  await page.goto("/admin/maintenance", { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1, name: "Maintenance" })).toBeVisible();
  await expect(page.getByText("Automatic email outbox")).toBeVisible();
  await expect(page.getByText("No automatic emails queued yet.")).toBeVisible();
  await expect(page.getByText("PII redaction policies")).toBeVisible();
  await expect(page.getByText("Audit export and privacy report")).toBeVisible();
  await expect(page.getByText("Export audit JSON")).toBeVisible();
  await expect(page.getByTestId("privacy-report")).toBeVisible();
  await page.getByLabel("Policy scope").selectOption(formId);
  await page.getByRole("button", { name: "Add rule" }).click();
  await page.getByLabel("Rule 1 field").fill("name");
  await page.getByRole("button", { name: "Save PII policy" }).click();
  await expect(page.getByText(`Saved PII policy for ${formId}.`)).toBeVisible();
  await expect(page.getByRole("table", { name: "PII policy coverage by form" })).toContainText(formId);
  await expect(page.getByRole("table", { name: "PII policy coverage by form" })).toContainText("name");
  const auditExport = await page.request.get("/admin/api/audit/export?format=json");
  expect(auditExport.ok()).toBeTruthy();
  const auditBody = (await auditExport.json()) as {
    count: number;
    pii: { applied: boolean };
    entries: Array<{ action: string; metadata?: Record<string, unknown> }>;
  };
  expect(auditBody.entries.some((entry) => entry.action === "pii.policy.update")).toBe(true);
  const report = await page.request.get(`/admin/api/pii/report?days=30&formId=${encodeURIComponent(formId)}`);
  expect(report.ok()).toBeTruthy();
  const reportBody = (await report.json()) as {
    forms: Array<{ formId: string; policyFormId: string | null; fields: string[] }>;
    exports: { total: number; redacted: number };
    auditUsage: { byAction: Array<{ action: string; count: number }> };
  };
  expect(reportBody.forms[0]).toMatchObject({ formId, policyFormId: formId, fields: ["name"] });
  expect(reportBody.exports.total).toBeGreaterThanOrEqual(1);
  expect(reportBody.auditUsage.byAction.some((item) => item.action === "audit.export")).toBe(true);
});
