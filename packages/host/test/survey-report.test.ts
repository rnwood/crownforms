import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { withSurveyCapabilityConfig, type FormDefinition, type SurveyResultsReport } from "@crownforms/core";
import { createCrownFormsHost, type CrownFormsHost } from "../src";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) {
    try {
      await host.close();
    } catch {
      // Ignore already-closed hosts.
    }
  }
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function surveyForm(): FormDefinition {
  return withSurveyCapabilityConfig(
    {
      format: "crownforms/form",
      version: "1.0",
      id: "report-survey",
      name: "report-survey",
      title: "Report survey",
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
            { key: "effort", type: "number", label: "Effort" },
          ],
        },
      ],
    },
    {
      quotas: [{ id: "bins", label: "Bins quota", fieldKey: "service", value: "bins", limit: 2 }],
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
      piping: [{ fieldKey: "effort", label: "Effort for {{name}}" }],
    },
  );
}

describe("host survey results reporting", () => {
  it("includes NPS, scores, quotas, benchmarks and question distributions in analytics", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-survey-report-"));
    directories.push(directory);
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      backupDirectory: path.join(directory, "backups"),
      outbox: false,
      retention: false,
    });
    hosts.push(host);
    await host.publishForm(surveyForm(), { version: "v1" });
    const alice = { id: "alice" };
    const responses = [
      { id: "r1", name: "Ada", service: "bins", satisfaction: "great", npsScore: 10, effort: 4 },
      { id: "r2", name: "Bob", service: "bins", satisfaction: "poor", npsScore: 6, effort: 2 },
      { id: "r3", name: "Cy", service: "roads", satisfaction: "great", npsScore: 8, effort: 4 },
    ];
    for (const response of responses) {
      const result = await host.service.submitOffline("report-survey", alice, {
        clientSubmissionId: response.id,
        values: {
          name: response.name,
          service: response.service,
          satisfaction: response.satisfaction,
          npsScore: response.npsScore,
          effort: response.effort,
        },
        formVersion: "v1",
      });
      expect(result.ok).toBe(true);
    }
    await expect(
      host.service.submitOffline("report-survey", alice, {
        clientSubmissionId: "r4",
        values: { name: "Dee", service: "bins", satisfaction: "great", npsScore: 9, effort: 3 },
        formVersion: "v1",
      }),
    ).rejects.toMatchObject({ status: 409, code: "quota_exceeded" });

    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const login = await fetch(`${baseUrl}/admin/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "Survey Admin", globalAdmin: true }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const analyticsResponse = await fetch(`${baseUrl}/admin/api/analytics?formId=report-survey&days=30`, {
      headers: { cookie },
    });
    expect(analyticsResponse.status).toBe(200);
    const analytics = (await analyticsResponse.json()) as {
      totals: { submissions: number };
      survey: { forms: Array<Record<string, unknown>> };
    };
    expect(analytics.totals.submissions).toBe(3);
    expect(analytics.survey.forms).toHaveLength(1);
    const report = analytics.survey.forms[0] as {
      formId: string;
      formTitle: string;
      responses: number;
      nps: Array<Record<string, unknown>>;
      scores: Array<Record<string, unknown>>;
      quotas: Array<Record<string, unknown>>;
      benchmarks: Array<Record<string, unknown>>;
      questions: Array<Record<string, unknown>>;
      warnings: Array<Record<string, unknown>>;
    };
    expect(report).toMatchObject({ formId: "report-survey", formTitle: "Report survey", responses: 3 });
    expect(report.nps[0]).toMatchObject({
      fieldKey: "npsScore",
      label: "Likelihood to recommend",
      promoters: 1,
      passives: 1,
      detractors: 1,
      score: 0,
      average: 8,
      benchmark: 20,
      benchmarkMet: false,
    });
    expect(report.scores[0]).toMatchObject({
      id: "total",
      label: "Satisfaction score",
      responses: 3,
      average: 3.67,
      min: 1,
      max: 5,
      bands: [
        { id: "low", label: "Low", count: 1, percentage: 33.3 },
        { id: "high", label: "High", count: 2, percentage: 66.7 },
      ],
    });
    expect(report.quotas).toEqual([
      { quotaId: "bins", label: "Bins quota", limit: 2, used: 2, responses: 2, weighted: false, remaining: 0, exceeded: true },
    ]);
    expect(report.benchmarks[0]).toMatchObject({ id: "nps-target", value: 0, target: 0, met: true });
    const satisfaction = report.questions.find((question) => question.fieldKey === "satisfaction") as {
      distribution: Array<{ value: string; count: number; percentage: number }>;
    };
    expect(satisfaction.distribution).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: "great", count: 2, percentage: 66.7 }),
        expect.objectContaining({ value: "poor", count: 1, percentage: 33.3 }),
      ]),
    );
    expect(report.warnings).toEqual([]);
  });

  it("publishes survey question-bank/weighted quota configuration through the admin API with warnings and weighted reporting", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-survey-authoring-"));
    directories.push(directory);
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      backupDirectory: path.join(directory, "backups"),
      outbox: false,
      retention: false,
    });
    hosts.push(host);
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const login = await fetch(`${baseUrl}/admin/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "Survey Author", globalAdmin: true }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;

    const form = surveyForm();
    form.id = "authoring-survey";
    form.name = "authoring-survey";
    form.title = "Authoring survey";
    form.sections[0]!.fields.push({ key: "households", type: "number", label: "Households" });
    form.metadata = {
      ...(form.metadata ?? {}),
      extensions: {
        ...(form.metadata?.extensions ?? {}),
        survey: {
          questionBank: [
            {
              id: "satisfaction-bank",
              label: "How satisfied are you?",
              type: "radio",
              options: [
                { label: "Poor", value: "poor" },
                { label: "Great", value: "great" },
              ],
            },
          ],
          quotas: [
            {
              id: "households",
              label: "Household capacity",
              fieldKey: "service",
              value: "bins",
              limit: 10,
              weightField: "households",
              message: "Households quota full.",
            },
            { id: "bad-weight", operator: "all", limit: 5, weight: 0 },
            { id: "missing-weight-field", operator: "all", limit: 5, weightField: "notAField" },
            { id: "unsupported-operator", fieldKey: "service", operator: "regex", value: "^b", limit: 5 },
            { id: "missing-value", fieldKey: "service", operator: "equals", limit: 5 },
            { id: "invalid-number", fieldKey: "service", operator: "greaterThan", value: "many", limit: 5 },
            { id: "invalid-range", fieldKey: "service", operator: "between", value: ["10", "2"], limit: 5 },
          ],
        },
      },
    };
    const publishResponse = await fetch(`${baseUrl}/admin/api/forms/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ definition: form, version: "v1" }),
    });
    expect(publishResponse.status).toBe(201);
    const publishBody = (await publishResponse.json()) as {
      published: { formId: string };
      surveyWarnings?: Array<{ code: string; path?: string }>;
    };
    expect(publishBody.published.formId).toBe("authoring-survey");
    expect(publishBody.surveyWarnings?.map((warning) => warning.code)).toEqual(
      expect.arrayContaining([
        "survey-quota-invalid-weight",
        "survey-quota-weight-field-missing",
        "survey-quota-operator-unsupported",
        "survey-quota-value-missing",
        "survey-quota-value-invalid",
        "survey-quota-range-invalid",
      ]),
    );
    const detailResponse = await fetch(`${baseUrl}/admin/api/forms/authoring-survey`, { headers: { cookie } });
    expect(detailResponse.status).toBe(200);
    const detail = (await detailResponse.json()) as { definition: FormDefinition };
    const savedSurvey = detail.definition.metadata?.extensions?.survey as Record<string, any>;
    expect(savedSurvey.questionBank).toHaveLength(1);
    expect(savedSurvey.quotas[0]).toMatchObject({ id: "households", weightField: "households", limit: 10 });

    // Publish a clean weighted form version for reporting (remove invalid quotas) and record two responses.
    const clean = withSurveyCapabilityConfig(form, {
      ...savedSurvey,
      quotas: [savedSurvey.quotas[0]],
    });
    await host.publishForm(clean, { version: "v2" });
    for (const [id, households] of [
      ["weighted-1", 6],
      ["weighted-2", 4],
    ] as const) {
      const submitted = await host.service.submitOffline("authoring-survey", { id: "alice" }, {
        clientSubmissionId: id,
        values: { name: "Ada", service: "bins", satisfaction: "great", npsScore: 9, effort: 3, households },
        formVersion: "v2",
      });
      expect(submitted.ok).toBe(true);
    }
    await expect(
      host.service.submitOffline("authoring-survey", { id: "alice" }, {
        clientSubmissionId: "weighted-3",
        values: { name: "Ada", service: "bins", satisfaction: "great", npsScore: 9, effort: 3, households: 1 },
        formVersion: "v2",
      }),
    ).rejects.toMatchObject({ status: 409, code: "quota_exceeded", details: { quotaId: "households", used: 10, limit: 10 } });

    const analyticsResponse = await fetch(`${baseUrl}/admin/api/analytics?formId=authoring-survey&days=30`, {
      headers: { cookie },
    });
    expect(analyticsResponse.status).toBe(200);
    const analytics = (await analyticsResponse.json()) as {
      survey: { forms: Array<{ quotas: Array<Record<string, unknown>> }> };
    };
    expect(analytics.survey.forms[0]?.quotas[0]).toMatchObject({
      quotaId: "households",
      label: "Household capacity",
      used: 10,
      responses: 2,
      weighted: true,
      limit: 10,
      remaining: 0,
      exceeded: true,
    });
  });

  it("reports numeric, exclusion, substring and between quota operators through analytics", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-survey-operators-"));
    directories.push(directory);
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      backupDirectory: path.join(directory, "backups"),
      outbox: false,
      retention: false,
    });
    hosts.push(host);
    const form = withSurveyCapabilityConfig(
      {
        format: "crownforms/form",
        version: "1.0",
        id: "operator-survey",
        name: "operator-survey",
        title: "Operator survey",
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
              { key: "age", type: "number", label: "Age" },
              { key: "comment", type: "textarea", label: "Comment" },
            ],
          },
        ],
      },
      {
        quotas: [
          { id: "adults", label: "Adults", fieldKey: "age", operator: "greaterOrEqual", value: "18", limit: 3 },
          { id: "range", label: "Age range", fieldKey: "age", operator: "between", value: ["18", "65"], limit: 2 },
          { id: "non-bins", fieldKey: "service", operator: "notIn", value: ["bins"], limit: 3 },
          { id: "pothole", fieldKey: "comment", operator: "contains", value: "pothole", limit: 2 },
        ],
      },
    );
    await host.publishForm(form, { version: "v1" });
    const responses = [
      { id: "op-1", values: { name: "Ada", service: "roads", age: 17, comment: "Pothole near school" } },
      { id: "op-2", values: { name: "Bob", service: "bins", age: 35, comment: "Clean" } },
      { id: "op-3", values: { name: "Cy", service: "roads", age: 65, comment: "POTHOLE again" } },
    ];
    for (const response of responses) {
      const submitted = await host.service.submitOffline("operator-survey", { id: "alice" }, {
        clientSubmissionId: response.id,
        values: response.values,
        formVersion: "v1",
      });
      expect(submitted.ok).toBe(true);
    }
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const login = await fetch(`${baseUrl}/admin/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "Operator Admin", globalAdmin: true }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const analyticsResponse = await fetch(`${baseUrl}/admin/api/analytics?formId=operator-survey&days=30`, {
      headers: { cookie },
    });
    expect(analyticsResponse.status).toBe(200);
    const analytics = (await analyticsResponse.json()) as {
      survey: { forms: Array<{ quotas: Array<Record<string, unknown>> }> };
    };
    expect(analytics.survey.forms[0]?.quotas).toEqual([
      { quotaId: "adults", label: "Adults", limit: 3, used: 2, responses: 2, weighted: false, remaining: 1, exceeded: false },
      { quotaId: "range", label: "Age range", limit: 2, used: 2, responses: 2, weighted: false, remaining: 0, exceeded: true },
      { quotaId: "non-bins", limit: 3, used: 2, responses: 2, weighted: false, remaining: 1, exceeded: false },
      { quotaId: "pothole", limit: 2, used: 2, responses: 2, weighted: false, remaining: 0, exceeded: true },
    ]);
  });

  it("reports cross-form survey benchmarks and exports survey JSON/CSV with scoped metrics", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-survey-crossform-"));
    directories.push(directory);
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      backupDirectory: path.join(directory, "backups"),
      outbox: false,
      retention: false,
    });
    hosts.push(host);
    const makeForm = (id: string, title: string): FormDefinition =>
      withSurveyCapabilityConfig(
        {
          format: "crownforms/form",
          version: "1.0",
          id,
          name: id,
          title,
          sections: [
            {
              id: "questions",
              title: "Questions",
              fields: [
                { key: "name", type: "text", label: "Name", required: true },
                { key: "effort", type: "number", label: "Effort" },
              ],
            },
          ],
          submission: { message: "Thanks" },
        },
        {
          benchmarks: [
            {
              id: "effort-target",
              label: "Effort target",
              metric: "question:effort:average",
              target: 3,
              direction: "atLeast",
            },
          ],
        },
      );
    const formA = makeForm("survey-a", "Survey A");
    const formB = makeForm("survey-b", "Survey B");
    await host.publishForm(formA, { version: "v1" });
    await host.publishForm(formB, { version: "v1" });
    const alice = { id: "alice" };
    for (const [formId, clientId, effort] of [
      ["survey-a", "a1", 4],
      ["survey-a", "a2", 4],
      ["survey-b", "b1", 2],
    ] as const) {
      const result = await host.service.submitOffline(formId, alice, {
        clientSubmissionId: clientId,
        values: { name: "Ada", effort },
        formVersion: "v1",
      });
      expect(result.ok).toBe(true);
    }
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const login = await fetch(`${baseUrl}/admin/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "Survey Reporter", globalAdmin: true }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;

    const analyticsResponse = await fetch(`${baseUrl}/admin/api/analytics?days=30`, { headers: { cookie } });
    expect(analyticsResponse.status).toBe(200);
    const analytics = (await analyticsResponse.json()) as {
      survey: {
        forms: SurveyResultsReport[];
        crossForm: {
          metrics: Array<Record<string, any>>;
          benchmarks: Array<Record<string, any>>;
          forms: Array<Record<string, any>>;
        };
      };
    };
    expect(analytics.survey.forms.map((report) => report.formId).sort()).toEqual(["survey-a", "survey-b"]);
    expect(analytics.survey.crossForm.forms).toEqual([
      { formId: "survey-a", formTitle: "Survey A", responses: 2 },
      { formId: "survey-b", formTitle: "Survey B", responses: 1 },
    ]);
    const effortMetric = analytics.survey.crossForm.metrics.find(
      (metric) => metric.metric === "question:effort:average",
    );
    expect(effortMetric).toMatchObject({
      metric: "question:effort:average",
      formsWithValue: 2,
      totalResponses: 3,
      average: 3,
    });
    const rowA = analytics.survey.crossForm.benchmarks.find((row) => row.formId === "survey-a");
    const rowB = analytics.survey.crossForm.benchmarks.find((row) => row.formId === "survey-b");
    expect(rowA).toMatchObject({
      benchmarkId: "effort-target",
      formTitle: "Survey A",
      metric: "question:effort:average",
      value: 4,
      target: 3,
      direction: "atLeast",
      met: true,
      cohortAverage: 3,
      deltaFromCohort: 1,
      cohortMet: true,
      rank: 1,
      formsInCohort: 2,
    });
    expect(rowB).toMatchObject({
      value: 2,
      met: false,
      cohortAverage: 3,
      deltaFromCohort: -1,
      cohortMet: false,
      rank: 2,
      formsInCohort: 2,
    });

    const csvResponse = await fetch(`${baseUrl}/admin/api/analytics/survey/export?format=csv&days=30`, {
      headers: { cookie },
    });
    expect(csvResponse.status).toBe(200);
    expect(csvResponse.headers.get("content-type")).toContain("text/csv");
    expect(csvResponse.headers.get("content-disposition")).toContain('attachment; filename="survey-report-');
    expect(csvResponse.headers.get("content-disposition")).toMatch(/\.csv"$/);
    const csv = await csvResponse.text();
    expect(csv).toContain(
      "recordType,formId,formTitle,metric,itemId,label,value,target,direction,met,responses,details",
    );
    expect(csv).toContain("benchmark,survey-a,Survey A,question:effort:average,effort-target,Effort target,4,3,atLeast,true,2,");
    expect(csv).toContain(
      "cross_form_benchmark,survey-b,Survey B,question:effort:average,effort-target,Effort target,2,3,atLeast,false,1,",
    );
    expect(csv).toContain("cross_form_metric,,,question:effort:average,,,3,,,,3,");

    const jsonResponse = await fetch(`${baseUrl}/admin/api/analytics/survey/export?format=json&days=30`, {
      headers: { cookie },
    });
    expect(jsonResponse.status).toBe(200);
    expect(jsonResponse.headers.get("content-disposition")).toMatch(/survey-report-.*\.json"$/);
    const json = (await jsonResponse.json()) as {
      generatedAt: string;
      formCount: number;
      responseCount: number;
      forms: SurveyResultsReport[];
      crossForm: { benchmarks: Array<{ formId: string; benchmarkId: string; rank: number }> };
    };
    expect(json.formCount).toBe(2);
    expect(json.responseCount).toBe(3);
    expect(json.forms.map((report) => report.formId).sort()).toEqual(["survey-a", "survey-b"]);
    expect(json.crossForm.benchmarks.map((row) => `${row.formId}:${row.benchmarkId}:${row.rank}`)).toEqual([
      "survey-a:effort-target:1",
      "survey-b:effort-target:2",
    ]);

    const filteredCsv = await fetch(
      `${baseUrl}/admin/api/analytics/survey/export?format=csv&days=30&formId=survey-a`,
      { headers: { cookie } },
    );
    expect(filteredCsv.status).toBe(200);
    const filteredText = await filteredCsv.text();
    expect(filteredText).toContain("summary,survey-a,Survey A");
    expect(filteredText).not.toContain("summary,survey-b,Survey B");
    expect((await fetch(`${baseUrl}/admin/api/analytics/survey/export?format=xml`)).status).toBe(401);
    const invalidFormat = await fetch(`${baseUrl}/admin/api/analytics/survey/export?format=xml`, {
      headers: { cookie },
    });
    expect(invalidFormat.status).toBe(400);
    const invalidDate = await fetch(`${baseUrl}/admin/api/analytics/survey/export?from=2026-12-31&to=2026-01-01`, {
      headers: { cookie },
    });
    expect(invalidDate.status).toBe(400);

    const audit = await fetch(`${baseUrl}/admin/api/audit?action=analytics.survey.export&limit=10`, {
      headers: { cookie },
    });
    const auditBody = (await audit.json()) as { items: Array<{ action: string; metadata?: Record<string, unknown> }> };
    expect(auditBody.items.filter((item) => item.action === "analytics.survey.export")).toHaveLength(3);
    expect(auditBody.items.some((item) => item.metadata?.format === "json" && item.metadata?.forms === 2)).toBe(true);
  });

  it("pipes field labels and randomises choices in authoritative session views", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-survey-view-"));
    directories.push(directory);
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      backupDirectory: path.join(directory, "backups"),
      outbox: false,
      retention: false,
    });
    hosts.push(host);
    const form = surveyForm();
    const surveyConfig = (form.metadata?.extensions?.survey as Record<string, unknown>) ?? {};
    form.metadata = {
      ...(form.metadata ?? {}),
      extensions: {
        ...(form.metadata?.extensions ?? {}),
        survey: {
          ...surveyConfig,
          randomisation: [{ fieldKey: "service", seed: "fixed" }],
        },
      },
    };
    await host.publishForm(form, { version: "v1" });
    const created = await host.service.createSession("report-survey", { id: "alice" });
    const nameField = created.view.sections[0]!.fields.find((field) => field.key === "name")!;
    const applied = await host.service.applyInputs(created.view.sessionId, { id: "alice" }, created.view.revision, {
      name: "Ada",
      service: "bins",
    });
    expect(applied.ok).toBe(true);
    const view = await host.service.getSession(created.view.sessionId, { id: "alice" });
    const effort = view.view.sections[0]!.fields.find((field) => field.key === "effort");
    expect(effort?.label).toBe("Effort for Ada");
    const serviceField = view.view.sections[0]!.fields.find((field) => field.key === "service");
    expect(serviceField?.options?.map((option) => option.value)).toHaveLength(2);
    expect(nameField.key).toBe("name");
  });
});
