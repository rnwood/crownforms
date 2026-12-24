import { expect, test } from "@playwright/test";
import type { FormDefinition } from "@crownforms/core";

function surveyDefinition(formId: string): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: formId,
    name: formId,
    title: "Survey e2e form",
    sections: [
      {
        id: "questions",
        title: "Questions",
        fields: [
          { key: "name", type: "text", label: "Name", required: true },
          {
            key: "service",
            type: "radio",
            label: "Service",
            required: true,
            options: [
              { label: "Bins", value: "bins" },
              { label: "Roads", value: "roads" },
            ],
          },
          {
            key: "satisfaction",
            type: "radio",
            label: "Satisfaction",
            options: [
              { label: "Poor", value: "poor" },
              { label: "Great", value: "great" },
            ],
          },
          { key: "npsScore", type: "range", label: "Recommend us?", range: { min: 0, max: 10, step: 1, showValue: true } },
        ],
      },
    ],
    metadata: {
      extensions: {
        survey: {
          quotas: [{ id: "bins", label: "Bins quota", fieldKey: "service", value: "bins", limit: 3 }],
          scoring: [
            {
              id: "total",
              label: "Satisfaction score",
              type: "choice",
              fieldKey: "satisfaction",
              choices: { poor: 1, great: 5 },
              max: 5,
              bands: [
                { id: "low", label: "Low", min: 0, max: 2 },
                { id: "high", label: "High", min: 3, max: 5 },
              ],
            },
          ],
          nps: [{ fieldKey: "npsScore", label: "Likelihood to recommend", benchmark: 20 }],
          benchmarks: [{ id: "nps-target", label: "NPS target", metric: "nps:npsScore", target: 0 }],
        },
      },
    },
    submission: { continueLabel: "Submit", message: "Thanks, your reference is {{0}}." },
  };
}

test("renders survey results reporting with NPS, scoring, quota usage and distributions", async ({ page }) => {
  const formId = `survey-e2e-${Date.now()}`;
  const login = await page.request.post("/admin/api/login", {
    data: { displayName: "Survey E2E", globalAdmin: true },
  });
  expect(login.ok()).toBeTruthy();
  const published = await page.request.post("/admin/api/forms/publish", {
    data: { definition: surveyDefinition(formId), version: `survey-${Date.now()}` },
  });
  expect(published.ok()).toBeTruthy();
  const publishedVersion = ((await published.json()) as { version: string }).version;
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

  // Loading the public form establishes the anonymous principal cookie used for submissions.
  await page.goto(`/forms/${formId}`, { waitUntil: "networkidle" });
  for (const response of [
    { id: "e2e-r1", name: "Ada", service: "bins", satisfaction: "great", npsScore: 10 },
    { id: "e2e-r2", name: "Bob", service: "roads", satisfaction: "poor", npsScore: 6 },
  ]) {
    const submitted = await page.request.post(`/v1/forms/${encodeURIComponent(formId)}/offline-submissions`, {
      data: {
        clientSubmissionId: response.id,
        formVersion: publishedVersion,
        values: {
          name: response.name,
          service: response.service,
          satisfaction: response.satisfaction,
          npsScore: response.npsScore,
        },
      },
    });
    expect(submitted.ok()).toBeTruthy();
  }

  await page.goto("/admin/analytics", { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { name: "Survey results", level: 2 })).toBeVisible();
  const panel = page.locator('section[aria-label="Survey results for Survey e2e form"]').first();
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("Survey results: Survey e2e form (2 responses)");
  await expect(panel).toContainText("Net Promoter Score");
  await expect(panel).toContainText("Likelihood to recommend");
  await expect(panel).toContainText("0");
  await expect(panel).toContainText("Satisfaction score");
  await expect(panel).toContainText("3 (60%)");
  await expect(panel).toContainText("Bins quota");
  await expect(panel).toContainText("Great: 1 (50%)");
  await expect(panel).toContainText("NPS target");
  const crossForm = page.locator('section[aria-label="Cross-form survey benchmarks"]').first();
  await expect(crossForm).toBeVisible();
  await expect(crossForm).toContainText("Cross-form benchmarks");
  await expect(crossForm).toContainText("Benchmark comparison");
  await expect(crossForm).toContainText("Metric cohorts");
  await expect(crossForm).toContainText("nps:npsScore");
  await expect(crossForm).toContainText("#1 of 1");
  await expect(page.getByRole("link", { name: "Export survey CSV" })).toHaveAttribute(
    "href",
    /\/admin\/api\/analytics\/survey\/export\?days=30&format=csv$/,
  );
  await expect(page.getByRole("link", { name: "Export survey JSON" })).toHaveAttribute(
    "href",
    /\/admin\/api\/analytics\/survey\/export\?days=30&format=json$/,
  );
});
