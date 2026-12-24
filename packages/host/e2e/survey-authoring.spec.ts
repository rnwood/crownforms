import { expect, test } from "@playwright/test";

test("authors a survey question bank item and weighted quota in the designer and publishes them", async ({ page }) => {
  const formId = `survey-authoring-e2e-${Date.now()}`;
  const login = await page.request.post("/admin/api/login", {
    data: { displayName: "Survey authoring e2e", globalAdmin: true },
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
        title: "Survey authoring e2e",
        sections: [
          {
            id: "questions",
            title: "Questions",
            fields: [
              { key: "service", type: "radio", label: "Service", options: [{ label: "Bins", value: "bins" }] },
              { key: "households", type: "number", label: "Households" },
              { key: "age", type: "number", label: "Age" },
              { key: "comment", type: "textarea", label: "Comment" },
            ],
          },
        ],
      },
    },
  });
  expect(published.ok()).toBeTruthy();

  await page.goto(`/admin/designer?form=${formId}`, { waitUntil: "networkidle" });
  await page.getByRole("tab", { name: "Form details" }).click();
  await expect(page.getByTestId("admin-survey-editor")).toBeVisible();

  // Add a reusable question-bank item.
  await page.getByRole("button", { name: "Add question bank item" }).click();
  await page.getByLabel("Question ID").fill("satisfaction-bank");
  await page.getByLabel("Question label").fill("How satisfied are you?");
  await page.getByLabel("Question type").selectOption("radio");
  await page.getByLabel("Question choices").fill("Poor|poor\nGreat|great");
  await page.getByLabel("Required").check();
  await page.getByRole("button", { name: "Save question" }).click();
  const surveyEditor = page.getByTestId("admin-survey-editor");
  await expect(surveyEditor).toContainText("How satisfied are you?");
  await expect(surveyEditor).toContainText("ID: satisfaction-bank");

  // Insert a concrete field from the question-bank item into the form.
  await surveyEditor.getByRole("button", { name: "Add to form" }).click();
  await expect(page.getByText(/Added "How satisfied are you\?" to the form as field "satisfaction_bank"/)).toBeVisible();

  // Add a weighted quota using a numeric weight field.
  await page.getByRole("button", { name: "Add quota" }).click();
  await page.getByLabel("Quota ID").fill("households");
  await page.getByLabel("Quota label").fill("Household capacity");
  await page.getByLabel("Quota limit").fill("10");
  await page.getByLabel("Quota field").selectOption("service");
  await page.getByLabel("Quota operator").selectOption("equals");
  await page.getByLabel("Quota value").fill("bins");
  await page.getByLabel("Quota weight field").selectOption("households");
  // The weight field list is filtered to numeric fields.
  await expect(page.getByLabel("Quota weight field").locator('option[value="service"]')).toHaveCount(0);
  await page.getByLabel("Quota message").fill("Household quota is full.");
  await page.getByRole("button", { name: "Save quota" }).click();
  await expect(surveyEditor).toContainText("Household capacity");
  await expect(surveyEditor).toContainText("weighted by sum of households");

  // Duplicate quota IDs are rejected inline before saving.
  await page.getByRole("button", { name: "Add quota" }).click();
  await page.getByLabel("Quota ID").fill("households");
  await page.getByLabel("Quota limit").fill("5");
  await page.getByLabel("Quota field").selectOption("service");
  await page.getByLabel("Quota operator").selectOption("equals");
  await page.getByLabel("Quota value").fill("bins");
  await page.getByRole("button", { name: "Save quota" }).click();
  await expect(surveyEditor.getByRole("alert")).toContainText('A quota with ID "households" already exists.');
  await page.getByRole("button", { name: "Cancel" }).click();

  // Numeric between operator with inline range validation and a readable summary.
  await page.getByRole("button", { name: "Add quota" }).click();
  await page.getByLabel("Quota ID").fill("working-age");
  await page.getByLabel("Quota label").fill("Working-age capacity");
  await page.getByLabel("Quota limit").fill("25");
  await page.getByLabel("Quota field").selectOption("age");
  await page.getByLabel("Quota operator").selectOption("between");
  await expect(surveyEditor).toContainText("Range (min, max)");
  await page.getByLabel("Quota value").fill("70, 18");
  await page.getByRole("button", { name: "Save quota" }).click();
  await expect(surveyEditor.getByRole("alert")).toContainText("minimum <= maximum");
  await page.getByLabel("Quota value").fill("18, 65");
  await page.getByRole("button", { name: "Save quota" }).click();
  await expect(surveyEditor).toContainText("age between 18 and 65 (inclusive)");

  // New substring and exclusion operators expose grouped choices and tailored summaries.
  await page.getByRole("button", { name: "Add quota" }).click();
  await page.getByLabel("Quota ID").fill("pothole-comments");
  await page.getByLabel("Quota label").fill("Pothole comments");
  await page.getByLabel("Quota limit").fill("3");
  await page.getByLabel("Quota field").selectOption("comment");
  await page.getByLabel("Quota operator").selectOption("contains");
  await page.getByLabel("Quota value").fill("pothole");
  await page.getByRole("button", { name: "Save quota" }).click();
  await expect(surveyEditor).toContainText('comment contains "pothole"');

  await page.getByRole("button", { name: "Add quota" }).click();
  await page.getByLabel("Quota ID").fill("non-bins");
  await page.getByLabel("Quota label").fill("Non-bins");
  await page.getByLabel("Quota limit").fill("5");
  await page.getByLabel("Quota field").selectOption("service");
  await page.getByLabel("Quota operator").selectOption("notIn");
  await page.getByLabel("Quota value").fill("bins");
  await page.getByRole("button", { name: "Save quota" }).click();
  await expect(surveyEditor).toContainText("service is none of bins");

  // General survey settings are preserved while editing question bank/quotas.
  await page.getByRole("button", { name: "Publish new version" }).click();
  await page.waitForURL(/\/admin\/designer\?form=.*&published=/, { timeout: 15_000 });

  const detailResponse = await page.request.get(`/admin/api/forms/${encodeURIComponent(formId)}`);
  expect(detailResponse.ok()).toBeTruthy();
  const detail = (await detailResponse.json()) as {
    definition: {
      sections: Array<{ fields: Array<{ key: string; type: string; label: string; required?: boolean; options?: unknown[] }> }>;
      metadata?: { extensions?: { survey?: Record<string, any> } };
    };
  };
  expect(detail.definition.sections[0]?.fields).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        key: "satisfaction_bank",
        type: "radio",
        label: "How satisfied are you?",
        required: true,
      }),
    ]),
  );
  const survey = detail.definition.metadata?.extensions?.survey;
  expect(survey?.questionBank).toEqual([
    {
      id: "satisfaction-bank",
      label: "How satisfied are you?",
      type: "radio",
      required: true,
      options: [
        { label: "Poor", value: "poor" },
        { label: "Great", value: "great" },
      ],
    },
  ]);
  expect(survey?.quotas).toEqual([
    {
      id: "households",
      label: "Household capacity",
      fieldKey: "service",
      operator: "equals",
      limit: 10,
      enabled: true,
      value: "bins",
      weightField: "households",
      message: "Household quota is full.",
    },
    {
      id: "working-age",
      label: "Working-age capacity",
      fieldKey: "age",
      operator: "between",
      limit: 25,
      enabled: true,
      value: ["18", "65"],
    },
    {
      id: "pothole-comments",
      label: "Pothole comments",
      fieldKey: "comment",
      operator: "contains",
      limit: 3,
      enabled: true,
      value: "pothole",
    },
    {
      id: "non-bins",
      label: "Non-bins",
      fieldKey: "service",
      operator: "notIn",
      limit: 5,
      enabled: true,
      value: ["bins"],
    },
  ]);
});
