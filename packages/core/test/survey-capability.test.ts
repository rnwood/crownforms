import { describe, expect, it } from "vitest";
import {
  applySurveyPiping,
  applySurveyRandomisation,
  buildSurveyResultsCsv,
  buildSurveyResultsExport,
  collectSurveyCapabilityWarnings,
  computeSurveyNps,
  computeSurveyScores,
  createAuthoritativeSessionRecord,
  createFieldFromSurveyQuestionBankItem,
  evaluateSurveyQuotas,
  expandSurveyQuestionBank,
  getSurveyCapabilityConfig,
  interpolateSurveyText,
  isSurveyQuotaOperator,
  isWeightedSurveyQuota,
  randomiseSurveyChoices,
  renderAuthoritativeView,
  SURVEY_QUOTA_OPERATORS,
  seededShuffle,
  summariseCrossFormSurveyBenchmarks,
  summariseSurveyQuotas,
  summariseSurveyResults,
  surveyQuotaWeight,
  valuesMatchSurveyQuota,
  withSurveyCapabilityConfig,
  type FormDefinition,
  type SurveyCapabilityConfig,
  type SurveyQuotaRule,
} from "../src";

function baseForm(config: SurveyCapabilityConfig): FormDefinition {
  return withSurveyCapabilityConfig(
    {
      format: "crownforms/form",
      version: "1.0",
      id: "resident-survey",
      name: "resident-survey",
      title: "Resident survey",
      sections: [
        {
          id: "questions",
          title: "Questions",
          fields: [
            { key: "name", type: "text", label: "Your name", required: true },
            {
              key: "satisfaction",
              type: "radio",
              label: "Satisfaction",
              options: [
                { label: "Poor", value: "poor" },
                { label: "OK", value: "ok" },
                { label: "Great", value: "great" },
              ],
            },
            {
              key: "services",
              type: "checkboxes",
              label: "Services used",
              options: [
                { label: "Bins", value: "bins" },
                { label: "Benefits", value: "benefits" },
                { label: "Roads", value: "roads" },
              ],
            },
            { key: "npsScore", type: "range", label: "Recommend us?", range: { min: 0, max: 10, step: 1, showValue: true } },
            { key: "effort", type: "number", label: "Effort" },
            { key: "summary", type: "static", label: "Summary", content: "Original" },
          ],
        },
      ],
    },
    config,
  );
}

const sampleConfig: SurveyCapabilityConfig = {
  questionBank: [
    {
      id: "nps-0-10",
      label: "How likely are you to recommend us?",
      type: "range",
      range: { min: 0, max: 10, step: 1, showValue: true },
    },
    {
      id: "satisfaction-3",
      label: "Satisfaction",
      type: "radio",
      options: [
        { label: "Poor", value: "poor" },
        { label: "Great", value: "great" },
      ],
    },
    { id: "duplicate", label: "One", type: "text" },
    { id: "duplicate", label: "Two", type: "text" },
  ],
  piping: [
    { fieldKey: "summary", content: "Thanks {{name}}: NPS {{nps:npsScore}}, score {{score:total}}" },
    { fieldKey: "satisfaction", label: "{{name}}, how satisfied are you?" },
  ],
  quotas: [
    { id: "bins-only", label: "Bins service", fieldKey: "services", value: "bins", limit: 2, message: "Bins quota full" },
    { id: "great-service", fieldKey: "satisfaction", operator: "in", value: ["great"], limit: 1 },
    { id: "all-responses", operator: "all", limit: 100 },
    { id: "has-name", fieldKey: "name", operator: "exists", limit: 100 },
    { id: "bad-limit", fieldKey: "missingField", value: "x", limit: 0 },
  ],
  randomisation: [{ fieldKey: "services", seed: "fixed" }, { fieldKey: "missingField" }, { fieldKey: "services", mode: "rotate" as never }],
  scoring: [
    {
      id: "total",
      label: "Satisfaction score",
      type: "choice",
      fieldKey: "satisfaction",
      choices: { poor: 1, ok: 3, great: 5 },
      weight: 1,
      bands: [
        { id: "low", label: "Low", min: 0, max: 2 },
        { id: "high", label: "High", min: 3, max: 5 },
      ],
    },
    {
      id: "effort",
      label: "Effort score",
      type: "numeric",
      fieldKey: "effort",
      weight: 2,
      max: 20,
    },
    {
      id: "servicePoints",
      type: "choice",
      fieldKey: "services",
      choices: { bins: 1, benefits: 2, roads: 1 },
      weight: 1,
    },
  ],
  nps: [{ fieldKey: "npsScore", label: "Likelihood to recommend", benchmark: 20 }],
  benchmarks: [
    { id: "nps-target", label: "NPS target", metric: "nps:npsScore", target: 0, direction: "atLeast" },
    { id: "score-avg", metric: "score:effort", target: 7 },
    { id: "score-pct", metric: "score:effort:percentage", target: 35 },
    { id: "question-avg", metric: "question:effort:average", target: 3 },
    { id: "unknown", metric: "nps:missing", target: 0 },
  ],
};

describe("survey capability pack: question bank and piping", () => {
  it("expands question-bank placeholders while preserving overrides and reporting missing items", () => {
    const form = baseForm({
      questionBank: sampleConfig.questionBank,
      piping: [],
      quotas: [],
      randomisation: [],
      scoring: [],
      nps: [],
      benchmarks: [],
    });
    form.sections[0]!.fields = [
      {
        key: "recommend",
        type: "text",
        label: "Recommendation",
        hint: "Local hint",
        extensions: { survey: { bankItemId: "nps-0-10" } },
      },
      {
        key: "mystery",
        type: "text",
        label: "",
        extensions: { survey: { bankItemId: "not-in-bank" } },
      },
      { key: "plain", type: "text", label: "Plain" },
    ];
    const expanded = expandSurveyQuestionBank(form);
    const fields = expanded.form.sections[0]!.fields;
    expect(fields[0]).toMatchObject({
      key: "recommend",
      type: "range",
      label: "Recommendation",
      hint: "Local hint",
      range: { min: 0, max: 10, step: 1, showValue: true },
    });
    expect((fields[0]!.extensions?.survey as Record<string, unknown>)?.bankItemId).toBeUndefined();
    expect(fields[1]).toMatchObject({ key: "mystery", type: "text", label: "mystery" });
    expect(fields[2]).toMatchObject({ key: "plain", type: "text", label: "Plain" });
    expect(expanded.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["survey-question-bank-duplicate", "survey-question-bank-missing"]),
    );
    const standalone = createFieldFromSurveyQuestionBankItem(sampleConfig.questionBank![1]!, {
      key: "custom",
      label: "Custom satisfaction",
    });
    expect(standalone).toMatchObject({
      key: "custom",
      label: "Custom satisfaction",
      type: "radio",
      options: [
        { label: "Poor", value: "poor" },
        { label: "Great", value: "great" },
      ],
    });
  });

  it("interpolates piping tokens and applies them to forms and authoritative views", () => {
    expect(
      interpolateSurveyText("Thanks {{name}}, {{field:name}} / {{score:total}} / {{nps:npsScore}} / {{missing}}", {
        values: { name: "Ada" },
        scores: { total: { id: "total", value: 5, max: 5, percentage: 100, band: { id: "high", label: "High" } } },
        nps: [{ fieldKey: "npsScore", label: "NPS", responses: 1, promoters: 1, passives: 0, detractors: 0, score: 100, average: 10, min: 10, max: 10 }],
      }),
    ).toBe("Thanks Ada, Ada / 5 / 100 / {{missing}}");
    const form = baseForm(sampleConfig);
    const piped = applySurveyPiping(form, { name: "Ada", npsScore: 9, satisfaction: "great" });
    const fields = piped.sections[0]!.fields;
    expect(fields.find((field) => field.key === "satisfaction")?.label).toBe("Ada, how satisfied are you?");
    expect(fields.find((field) => field.key === "summary")?.content).toBe("Thanks Ada: NPS 100, score 5");
    // The original definition is unchanged.
    expect(form.sections[0]!.fields.find((field) => field.key === "summary")?.content).toBe("Original");

    const sessionForm = baseForm(sampleConfig);
    const created = createAuthoritativeSessionRecord({
      id: "session-piping",
      definition: sessionForm,
      formVersion: "v1",
      definitionHash: "hash",
      ownerId: "alice",
      now: "2026-12-24T12:00:00.000Z",
    });
    const session = {
      ...created.session,
      engineState: { ...created.session.engineState, values: { name: "Ada", npsScore: 9, satisfaction: "great", effort: 3 } },
    };
    const view = renderAuthoritativeView(session, sessionForm);
    const viewFields = view.sections[0]!.fields;
    expect(viewFields.find((field) => field.key === "satisfaction")?.label).toBe("Ada, how satisfied are you?");
    expect(viewFields.find((field) => field.key === "summary")?.content).toBe("Thanks Ada: NPS 100, score 5");
  });
});

describe("survey capability pack: randomisation, quotas, scoring and reporting", () => {
  it("shuffles choices deterministically without losing options", () => {
    const items = ["a", "b", "c", "d", "e"];
    const first = seededShuffle(items, "seed-1");
    expect(seededShuffle(items, "seed-1")).toEqual(first);
    expect([...first].sort()).toEqual(items);
    expect(items).toEqual(["a", "b", "c", "d", "e"]);
    const form = baseForm(sampleConfig);
    const choices = form.sections[0]!.fields.find((field) => field.key === "services")!.options!;
    expect(randomiseSurveyChoices("services", choices, undefined, "session")).toEqual(choices);
    const expected = seededShuffle(choices, "fixed:services");
    expect(randomiseSurveyChoices("services", choices, sampleConfig.randomisation, "session").map((c) => c.value)).toEqual(
      expected.map((c) => c.value),
    );
    expect(applySurveyRandomisation(form, "seed-x").sections[0]!.fields.find((field) => field.key === "services")?.options?.map((c) => c.value)).toEqual(
      seededShuffle(choices, "fixed:services").map((c) => c.value),
    );

    const created = createAuthoritativeSessionRecord({
      id: "session-fixed",
      definition: form,
      formVersion: "v1",
      definitionHash: "hash",
      ownerId: "alice",
      now: "2026-12-24T12:00:00.000Z",
    });
    const view = renderAuthoritativeView(created.session, form);
    expect(view.sections[0]!.fields.find((field) => field.key === "services")?.options?.map((c) => c.value)).toEqual(
      seededShuffle(choices, "fixed:services").map((c) => c.value),
    );
  });

  it("matches quota rules across scalar/array/global operators and reports usage", () => {
    const quotas: SurveyQuotaRule[] = sampleConfig.quotas!;
    expect(valuesMatchSurveyQuota({ services: ["bins", "roads"] }, quotas[0]!)).toBe(true);
    expect(valuesMatchSurveyQuota({ services: ["roads"] }, quotas[0]!)).toBe(false);
    expect(valuesMatchSurveyQuota({ satisfaction: "great" }, quotas[1]!)).toBe(true);
    expect(valuesMatchSurveyQuota({ satisfaction: "poor" }, quotas[1]!)).toBe(false);
    expect(valuesMatchSurveyQuota({}, quotas[2]!)).toBe(true);
    expect(valuesMatchSurveyQuota({ name: "Ada" }, quotas[3]!)).toBe(true);
    expect(valuesMatchSurveyQuota({ name: "" }, quotas[3]!)).toBe(false);
    const outcomes = evaluateSurveyQuotas(quotas, { services: ["bins"], satisfaction: "great" }, {
      "bins-only": 1,
      "great-service": 1,
      "all-responses": 0,
      "has-name": 0,
      "bad-limit": 0,
    });
    expect(outcomes.find((outcome) => outcome.quotaId === "bins-only")).toMatchObject({
      matched: true,
      used: 1,
      limit: 2,
      remaining: 1,
      exceeded: false,
    });
    expect(outcomes.find((outcome) => outcome.quotaId === "great-service")).toMatchObject({
      matched: true,
      used: 1,
      limit: 1,
      remaining: 0,
      exceeded: true,
    });
    const usage = summariseSurveyQuotas(quotas.slice(0, 4), [
      { values: { services: ["bins"], satisfaction: "great", name: "Ada" } },
      { values: { services: ["roads"], satisfaction: "poor", name: "Bob" } },
    ]);
    expect(usage.find((quota) => quota.quotaId === "bins-only")).toMatchObject({ used: 1, remaining: 1, exceeded: false });
    expect(usage.find((quota) => quota.quotaId === "great-service")).toMatchObject({ used: 1, remaining: 0, exceeded: true });
    expect(usage.find((quota) => quota.quotaId === "all-responses")).toMatchObject({ used: 2, remaining: 98 });
  });

  it("supports negation, substring, numeric and between quota operators with validation warnings", () => {
    expect(SURVEY_QUOTA_OPERATORS).toEqual(
      expect.arrayContaining([
        "equals",
        "notEquals",
        "in",
        "notIn",
        "exists",
        "notExists",
        "contains",
        "notContains",
        "greaterThan",
        "greaterOrEqual",
        "lessThan",
        "lessOrEqual",
        "between",
        "all",
      ]),
    );
    expect(isSurveyQuotaOperator("between")).toBe(true);
    expect(isSurveyQuotaOperator("regex")).toBe(false);
    const quotas: SurveyQuotaRule[] = [
      { id: "not-bins", fieldKey: "services", operator: "notEquals", value: "bins", limit: 10 },
      { id: "not-bins-roads", fieldKey: "services", operator: "notIn", value: ["bins", "roads"], limit: 10 },
      { id: "missing-name", fieldKey: "name", operator: "notExists", limit: 10 },
      { id: "has-name", fieldKey: "name", operator: "exists", limit: 10 },
      { id: "comment-pothole", fieldKey: "comment", operator: "contains", value: "pothole", limit: 10 },
      { id: "comment-no-pothole", fieldKey: "comment", operator: "notContains", value: ["pothole", "flood"], limit: 10 },
      { id: "age-over-17", fieldKey: "age", operator: "greaterThan", value: "17", limit: 10 },
      { id: "age-18-plus", fieldKey: "age", operator: "greaterOrEqual", value: "18", limit: 10 },
      { id: "age-under-65", fieldKey: "age", operator: "lessThan", value: "65", limit: 10 },
      { id: "age-64-max", fieldKey: "age", operator: "lessOrEqual", value: "64", limit: 10 },
      { id: "age-range", fieldKey: "age", operator: "between", value: ["18", "65"], limit: 10 },
      { id: "age-range-string", fieldKey: "age", operator: "between", value: "18, 65", limit: 10 },
    ];
    const byId = new Map(quotas.map((quota) => [quota.id, quota]));
    const matches = (id: string, values: Record<string, unknown>): boolean =>
      valuesMatchSurveyQuota(values, byId.get(id)!);

    expect(matches("not-bins", { services: ["roads"] })).toBe(true);
    expect(matches("not-bins", { services: ["bins", "roads"] })).toBe(false);
    expect(matches("not-bins", {})).toBe(false);
    expect(matches("not-bins", { services: "" })).toBe(false);
    expect(matches("not-bins-roads", { services: ["benefits"] })).toBe(true);
    expect(matches("not-bins-roads", { services: ["roads"] })).toBe(false);
    expect(matches("not-bins-roads", { services: ["bins", "benefits"] })).toBe(false);
    expect(matches("not-bins-roads", {})).toBe(false);

    expect(matches("missing-name", {})).toBe(true);
    expect(matches("missing-name", { name: "   " })).toBe(true);
    expect(matches("missing-name", { name: [] })).toBe(true);
    expect(matches("missing-name", { name: "Ada" })).toBe(false);
    expect(matches("has-name", { name: "Ada" })).toBe(true);
    expect(matches("has-name", { name: " " })).toBe(false);

    expect(matches("comment-pothole", { comment: "There is a Pothole near the school" })).toBe(true);
    expect(matches("comment-pothole", { comment: ["clean", "POTHOLES"] })).toBe(true);
    expect(matches("comment-pothole", { comment: "no issue" })).toBe(false);
    expect(matches("comment-pothole", {})).toBe(false);
    expect(matches("comment-no-pothole", { comment: "no issue" })).toBe(true);
    expect(matches("comment-no-pothole", { comment: "FLOOD warning" })).toBe(false);
    expect(matches("comment-no-pothole", { comment: "pothole" })).toBe(false);
    expect(matches("comment-no-pothole", {})).toBe(false);

    expect(matches("age-over-17", { age: 18 })).toBe(true);
    expect(matches("age-over-17", { age: "17" })).toBe(false);
    expect(matches("age-over-17", { age: "not a number" })).toBe(false);
    expect(matches("age-over-17", {})).toBe(false);
    expect(matches("age-18-plus", { age: "18" })).toBe(true);
    expect(matches("age-18-plus", { age: 17 })).toBe(false);
    expect(matches("age-under-65", { age: 64 })).toBe(true);
    expect(matches("age-under-65", { age: 65 })).toBe(false);
    expect(matches("age-64-max", { age: 64 })).toBe(true);
    expect(matches("age-64-max", { age: 65 })).toBe(false);
    expect(matches("age-range", { age: 18 })).toBe(true);
    expect(matches("age-range", { age: 65 })).toBe(true);
    expect(matches("age-range", { age: 17 })).toBe(false);
    expect(matches("age-range", { age: 66 })).toBe(false);
    expect(matches("age-range-string", { age: "65" })).toBe(true);
    expect(matches("age-range-string", { age: "18" })).toBe(true);
    expect(matches("age-range-string", { age: "66" })).toBe(false);
    expect(matches("age-over-17", { age: [10, 70] })).toBe(true);
    expect(matches("age-range", { age: [10, 70] })).toBe(false);
    expect(
      valuesMatchSurveyQuota(
        { name: "Ada" },
        { id: "unsupported", fieldKey: "name", operator: "regex" as never, value: "^A", limit: 1 },
      ),
    ).toBe(false);

    const usage = summariseSurveyQuotas(quotas.slice(0, 4), [
      { values: { services: ["bins"], name: "Ada" } },
      { values: { services: ["roads"] } },
      { values: { services: ["benefits"], name: "" } },
    ]);
    expect(usage.find((quota) => quota.quotaId === "not-bins")).toMatchObject({ responses: 2, used: 2 });
    expect(usage.find((quota) => quota.quotaId === "not-bins-roads")).toMatchObject({ responses: 1, used: 1 });
    expect(usage.find((quota) => quota.quotaId === "missing-name")).toMatchObject({ responses: 2, used: 2 });
    expect(usage.find((quota) => quota.quotaId === "has-name")).toMatchObject({ responses: 1, used: 1 });

    const warningForm = baseForm({
      quotas: [
        { id: "bad-operator", fieldKey: "name", operator: "regex" as never, value: "^A", limit: 5 },
        { id: "missing-value", fieldKey: "name", operator: "equals", limit: 5 },
        { id: "bad-number", fieldKey: "effort", operator: "greaterThan", value: "many", limit: 5 },
        { id: "bad-range-order", fieldKey: "effort", operator: "between", value: ["65", "18"], limit: 5 },
        { id: "bad-range-values", fieldKey: "effort", operator: "between", value: "18", limit: 5 },
        { id: "valid-range", fieldKey: "effort", operator: "between", value: "18, 65", limit: 5 },
        { id: "valid-not-in", fieldKey: "name", operator: "notIn", value: ["Ada", "Bob"], limit: 5 },
      ],
    });
    const warnings = collectSurveyCapabilityWarnings(warningForm);
    const codes = warnings.map((warning) => warning.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "survey-quota-operator-unsupported",
        "survey-quota-value-missing",
        "survey-quota-value-invalid",
        "survey-quota-range-invalid",
      ]),
    );
    expect(warnings.filter((warning) => warning.code === "survey-quota-range-invalid")).toHaveLength(2);
    const warnedPaths = new Set(warnings.map((warning) => warning.path));
    expect(warnedPaths.has("metadata.extensions.survey.quotas[5]")).toBe(false);
    expect(warnedPaths.has("metadata.extensions.survey.quotas[6]")).toBe(false);
  });

  it("supports weighted quotas with static weights and numeric weight fields", () => {
    const quotas: SurveyQuotaRule[] = [
      { id: "seats", fieldKey: "services", value: "bins", limit: 10, weight: 2 },
      { id: "households", fieldKey: "services", value: "bins", limit: 10, weightField: "households" },
      { id: "flat", fieldKey: "services", value: "roads", limit: 2 },
    ];
    expect(isWeightedSurveyQuota(quotas[0]!)).toBe(true);
    expect(isWeightedSurveyQuota(quotas[1]!)).toBe(true);
    expect(isWeightedSurveyQuota(quotas[2]!)).toBe(false);
    expect(surveyQuotaWeight({}, quotas[0]!)).toBe(2);
    expect(surveyQuotaWeight({ households: 4.5 }, quotas[1]!)).toBe(4.5);
    expect(surveyQuotaWeight({ households: "3" }, quotas[1]!)).toBe(3);
    expect(surveyQuotaWeight({}, quotas[1]!)).toBe(1);
    expect(surveyQuotaWeight({ households: "abc" }, quotas[1]!)).toBe(1);
    expect(surveyQuotaWeight({ households: -2 }, quotas[1]!)).toBe(0);
    expect(surveyQuotaWeight({ households: 5 }, { ...quotas[1]!, weight: 2 })).toBe(5);

    const outcomes = evaluateSurveyQuotas(
      quotas,
      { services: ["bins"], households: 4 },
      { seats: 8, households: 7, flat: 0 },
    );
    expect(outcomes.find((outcome) => outcome.quotaId === "seats")).toMatchObject({
      matched: true,
      used: 8,
      weight: 2,
      weighted: true,
      limit: 10,
      remaining: 2,
      exceeded: false,
    });
    expect(outcomes.find((outcome) => outcome.quotaId === "households")).toMatchObject({
      matched: true,
      used: 7,
      weight: 4,
      weighted: true,
      limit: 10,
      remaining: 3,
      exceeded: true,
    });
    expect(outcomes.find((outcome) => outcome.quotaId === "flat")).toMatchObject({
      matched: false,
      weighted: false,
      exceeded: false,
    });

    const usage = summariseSurveyQuotas(quotas, [
      { values: { services: ["bins"], households: 4 } },
      { values: { services: ["bins"], households: 2.5 } },
      { values: { services: ["roads"] } },
    ]);
    expect(usage.find((quota) => quota.quotaId === "seats")).toMatchObject({
      used: 4,
      responses: 2,
      weighted: true,
      remaining: 6,
      exceeded: false,
    });
    expect(usage.find((quota) => quota.quotaId === "households")).toMatchObject({
      used: 6.5,
      responses: 2,
      weighted: true,
      remaining: 3.5,
      exceeded: false,
    });
    expect(usage.find((quota) => quota.quotaId === "flat")).toMatchObject({
      used: 1,
      responses: 1,
      weighted: false,
      remaining: 1,
    });

    const warningForm = baseForm({
      quotas: [
        { id: "bad-weight", operator: "all", limit: 5, weight: 0 },
        { id: "missing-field", operator: "all", limit: 5, weightField: "missingWeight" },
        { id: "valid-weight", fieldKey: "effort", value: "4", limit: 10, weight: 2, weightField: "effort" },
      ],
    });
    const codes = collectSurveyCapabilityWarnings(warningForm).map((warning) => warning.code);
    expect(codes).toEqual(
      expect.arrayContaining(["survey-quota-invalid-weight", "survey-quota-weight-field-missing"]),
    );
    expect(codes.filter((code) => code === "survey-quota-weight-field-missing")).toHaveLength(1);
  });

  it("computes choice/numeric scores, bands, NPS and survey results reports", () => {
    const scores = computeSurveyScores(sampleConfig.scoring, {
      satisfaction: "great",
      effort: 4,
      services: ["bins", "benefits"],
    });
    expect(scores.total).toEqual({
      id: "total",
      label: "Satisfaction score",
      value: 5,
      max: 5,
      percentage: 100,
      band: { id: "high", label: "High" },
    });
    expect(scores.effort).toEqual({ id: "effort", label: "Effort score", value: 8, max: 20, percentage: 40 });
    expect(scores.servicePoints).toMatchObject({ id: "servicePoints", value: 3, max: 4, percentage: 75 });

    const nps = computeSurveyNps(sampleConfig.nps, [10, 9, 8, 6, 3].map((score) => ({ npsScore: score })));
    expect(nps.npsScore).toMatchObject({
      fieldKey: "npsScore",
      responses: 5,
      promoters: 2,
      passives: 1,
      detractors: 2,
      score: 0,
      average: 7.2,
      min: 3,
      max: 10,
      benchmark: 20,
      benchmarkMet: false,
    });

    const form = baseForm(sampleConfig);
    const report = summariseSurveyResults(
      form,
      [
        { id: "1", reference: "R1", values: { name: "Ada", satisfaction: "great", services: ["bins", "benefits"], npsScore: 10, effort: 4 } },
        { id: "2", reference: "R2", values: { name: "Bob", satisfaction: "poor", services: ["roads"], npsScore: 6, effort: 2 } },
        { id: "3", reference: "R3", values: { name: "Cy", satisfaction: "ok", services: ["bins"], npsScore: 8, effort: 4 } },
      ],
      { generatedAt: "2026-12-24T12:00:00.000Z" },
    );
    expect(report).toMatchObject({
      formId: "resident-survey",
      formTitle: "Resident survey",
      generatedAt: "2026-12-24T12:00:00.000Z",
      responses: 3,
    });
    expect(report.nps[0]).toMatchObject({ fieldKey: "npsScore", promoters: 1, passives: 1, detractors: 1, score: 0 });
    expect(report.scores.find((score) => score.id === "total")).toMatchObject({
      responses: 3,
      average: 3,
      min: 1,
      max: 5,
      bands: [
        { id: "low", label: "Low", count: 1, percentage: 33.3 },
        { id: "high", label: "High", count: 2, percentage: 66.7 },
      ],
    });
    expect(report.scores.find((score) => score.id === "effort")).toMatchObject({
      average: 6.67,
      averagePercentage: 33.3,
      min: 4,
      max: 8,
    });
    expect(report.quotas.find((quota) => quota.quotaId === "bins-only")).toMatchObject({
      used: 2,
      limit: 2,
      remaining: 0,
      exceeded: true,
    });
    const satisfaction = report.questions.find((question) => question.fieldKey === "satisfaction");
    expect(satisfaction).toMatchObject({ answered: 3, missing: 0, label: "Satisfaction" });
    expect(satisfaction?.distribution.find((item) => item.value === "great")).toMatchObject({ label: "Great", count: 1, percentage: 33.3 });
    const effort = report.questions.find((question) => question.fieldKey === "effort");
    expect(effort).toMatchObject({ answered: 3, average: 3.33, min: 2, max: 4 });
    expect(report.benchmarks.find((benchmark) => benchmark.id === "nps-target")).toMatchObject({ value: 0, target: 0, met: true });
    expect(report.benchmarks.find((benchmark) => benchmark.id === "score-avg")).toMatchObject({ value: 6.67, target: 7, met: false });
    expect(report.benchmarks.find((benchmark) => benchmark.id === "score-pct")).toMatchObject({ value: 33.3, target: 35, met: false });
    expect(report.benchmarks.find((benchmark) => benchmark.id === "question-avg")).toMatchObject({ value: 3.33, target: 3, met: true });
    expect(report.benchmarks.find((benchmark) => benchmark.id === "unknown")).toMatchObject({ target: 0 });
    expect(report.benchmarks.find((benchmark) => benchmark.id === "unknown")?.met).toBeUndefined();
    const warningCodes = report.warnings.map((warning) => warning.code);
    expect(warningCodes).toEqual(
      expect.arrayContaining([
        "survey-question-bank-duplicate-id",
        "survey-quota-invalid-limit",
        "survey-quota-field-missing",
        "survey-randomisation-field-missing",
        "survey-randomisation-mode-unsupported",
        "survey-benchmark-metric-unresolved",
      ]),
    );
    expect(collectSurveyCapabilityWarnings(form).length).toBeGreaterThan(0);
    expect(getSurveyCapabilityConfig(form).quotas?.length).toBe(5);
  });

  it("compares benchmarks across forms and exports survey-specific JSON/CSV reports", () => {
    const makeForm = (id: string, title: string): FormDefinition => {
      const form = baseForm({
        scoring: [
          { id: "effort", label: "Effort score", type: "numeric", fieldKey: "effort", weight: 2, max: 20 },
        ],
        nps: [{ fieldKey: "npsScore", label: "NPS", benchmark: 20 }],
        benchmarks: [
          { id: "effort-target", label: "Effort target", metric: "score:effort", target: 7, direction: "atLeast" },
          { id: "effort-avg-max", label: "Average effort max", metric: "question:effort:average", target: 3, direction: "atMost" },
          { id: "nps-target", label: "NPS target", metric: "nps:npsScore", target: 20, direction: "atLeast" },
        ],
      });
      form.id = id;
      form.title = title;
      form.name = id;
      return form;
    };
    const formA = makeForm("survey-a", "Survey A");
    const formB = makeForm("survey-b", "Survey B");
    const reportA = summariseSurveyResults(
      formA,
      [
        { id: "a1", values: { name: "Ada", effort: 4, npsScore: 10 } },
        { id: "a2", values: { name: "Bob", effort: 4, npsScore: 9 } },
      ],
      { generatedAt: "2026-12-24T12:00:00.000Z" },
    );
    const reportB = summariseSurveyResults(
      formB,
      [{ id: "b1", values: { name: "Cy", effort: 2, npsScore: 6 } }],
      { generatedAt: "2026-12-24T12:00:00.000Z" },
    );
    const cross = summariseCrossFormSurveyBenchmarks([reportA, reportB], {
      generatedAt: "2026-12-24T12:00:00.000Z",
    });
    expect(cross.forms).toEqual([
      { formId: "survey-a", formTitle: "Survey A", responses: 2 },
      { formId: "survey-b", formTitle: "Survey B", responses: 1 },
    ]);
    const effortMetric = cross.metrics.find((metric) => metric.metric === "score:effort");
    expect(effortMetric).toMatchObject({
      metric: "score:effort",
      formsWithValue: 2,
      totalResponses: 3,
      average: 6,
    });
    expect(effortMetric?.min).toMatchObject({ formId: "survey-b", formTitle: "Survey B", value: 4 });
    expect(effortMetric?.max).toMatchObject({ formId: "survey-a", formTitle: "Survey A", value: 8 });
    const effortAvg = cross.metrics.find((metric) => metric.metric === "question:effort:average");
    expect(effortAvg).toMatchObject({ formsWithValue: 2, average: 3, totalResponses: 3 });
    expect(cross.metrics.some((metric) => metric.metric === "nps:npsScore" && metric.formsWithValue === 2)).toBe(true);
    expect(cross.metrics.some((metric) => metric.metric === "responses" && metric.average === 1.5)).toBe(true);

    const effortTargetA = cross.benchmarks.find(
      (row) => row.formId === "survey-a" && row.benchmarkId === "effort-target",
    );
    const effortTargetB = cross.benchmarks.find(
      (row) => row.formId === "survey-b" && row.benchmarkId === "effort-target",
    );
    expect(effortTargetA).toMatchObject({
      metric: "score:effort",
      value: 8,
      target: 7,
      direction: "atLeast",
      met: true,
      cohortAverage: 6,
      deltaFromCohort: 2,
      cohortMet: true,
      rank: 1,
      formsInCohort: 2,
      responses: 2,
    });
    expect(effortTargetB).toMatchObject({
      value: 4,
      met: false,
      cohortAverage: 6,
      deltaFromCohort: -2,
      cohortMet: false,
      rank: 2,
      formsInCohort: 2,
    });
    // atMost direction ranks lower values as better and flips cohort status accordingly.
    const avgMaxA = cross.benchmarks.find(
      (row) => row.formId === "survey-a" && row.benchmarkId === "effort-avg-max",
    );
    const avgMaxB = cross.benchmarks.find(
      (row) => row.formId === "survey-b" && row.benchmarkId === "effort-avg-max",
    );
    expect(avgMaxA).toMatchObject({
      value: 4,
      target: 3,
      direction: "atMost",
      met: false,
      cohortAverage: 3,
      deltaFromCohort: 1,
      cohortMet: false,
      rank: 2,
    });
    expect(avgMaxB).toMatchObject({
      value: 2,
      target: 3,
      direction: "atMost",
      met: true,
      cohortAverage: 3,
      deltaFromCohort: -1,
      cohortMet: true,
      rank: 1,
    });
    const npsA = cross.benchmarks.find((row) => row.formId === "survey-a" && row.benchmarkId === "nps-target");
    expect(npsA).toMatchObject({ metric: "nps:npsScore", value: 100, met: true, rank: 1 });
    expect(cross.benchmarks).toHaveLength(6);

    const exported = buildSurveyResultsExport([reportA, reportB], {
      generatedAt: "2026-12-24T12:00:00.000Z",
      crossForm: cross,
    });
    expect(exported).toMatchObject({
      generatedAt: "2026-12-24T12:00:00.000Z",
      formCount: 2,
      responseCount: 3,
    });
    expect(exported.forms).toHaveLength(2);
    expect(exported.crossForm).toEqual(cross);

    const csv = buildSurveyResultsCsv([reportA, reportB], cross);
    const lines = csv.trim().split(/\r?\n/);
    expect(lines[0]).toBe(
      "recordType,formId,formTitle,metric,itemId,label,value,target,direction,met,responses,details",
    );
    expect(csv).toContain("summary,survey-a,Survey A,responses,responses,Responses,2,,,,2,");
    expect(lines.some((line) => line.startsWith("nps,survey-a,Survey A,nps:npsScore,npsScore"))).toBe(true);
    expect(lines.some((line) => line.startsWith("score,survey-a,Survey A,score:effort,effort,Effort score,8"))).toBe(
      true,
    );
    expect(lines.some((line) => line.startsWith("benchmark,survey-a,Survey A,score:effort,effort-target,Effort target,8,7,atLeast,true,2,"))).toBe(
      true,
    );
    expect(lines.some((line) => line.startsWith("cross_form_benchmark,survey-a,Survey A,score:effort,effort-target,Effort target,8,7,atLeast,true,2,"))).toBe(
      true,
    );
    expect(lines.some((line) => line.startsWith("cross_form_metric,,,score:effort,,,6,,,,3,"))).toBe(true);
    expect(lines.some((line) => line.startsWith("question,survey-a,Survey A,question:effort:average,effort,Effort,4"))).toBe(
      true,
    );
  });
});
