import type { ConversionIssue, FormChoice, FormDefinition, FormField, FormSection } from "./model/types";

/* -------------------------------------------------------------------------- */
/* Configuration                                                              */
/* -------------------------------------------------------------------------- */

export interface SurveyQuestionBankItem {
  id: string;
  label: string;
  type: FormField["type"];
  key?: string;
  hint?: string;
  placeholder?: string;
  required?: boolean;
  options?: FormChoice[];
  validation?: FormField["validation"];
  range?: FormField["range"];
  rating?: FormField["rating"];
  matrix?: FormField["matrix"];
  allowOther?: boolean;
  otherLabel?: string;
  content?: string;
  description?: string;
}

export interface SurveyPipingRule {
  fieldKey: string;
  label?: string;
  hint?: string;
  content?: string;
  placeholder?: string;
}

export const SURVEY_QUOTA_OPERATORS = [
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
] as const;

export type SurveyQuotaOperator = (typeof SURVEY_QUOTA_OPERATORS)[number];

export function isSurveyQuotaOperator(value: unknown): value is SurveyQuotaOperator {
  return typeof value === "string" && (SURVEY_QUOTA_OPERATORS as readonly string[]).includes(value);
}

export interface SurveyQuotaRule {
  id: string;
  label?: string;
  /** Field whose answer activates the quota. Optional for operator "all". */
  fieldKey?: string;
  /**
   * Defaults to "all" when value is omitted, "in" for array values, otherwise "equals".
   * Negative operators (notEquals/notIn/notContains) require an answered field;
   * numeric operators compare numeric answers (between is inclusive).
   */
  operator?: SurveyQuotaOperator;
  value?: string | string[];
  /** Maximum number of weighted matching units allowed. */
  limit: number;
  /**
   * Weight contributed by each matching response (default 1). With weight 1
   * (the default) limits count responses exactly as before.
   */
  weight?: number;
  /**
   * Optional numeric field key whose value weights each matching response
   * (for example household size or seats). Non-numeric/missing values fall
   * back to `weight` (default 1). When set, `limit` is compared against the
   * weighted sum instead of the response count.
   */
  weightField?: string;
  enabled?: boolean;
  /** Message shown to respondents when the quota is full. */
  message?: string;
}

export interface SurveyRandomisationRule {
  fieldKey: string;
  mode?: "shuffle";
  /** Optional fixed seed. Defaults to the session id + field key so order is stable per session. */
  seed?: string;
}

export interface SurveyScoreBand {
  id: string;
  label?: string;
  min: number;
  max: number;
}

export interface SurveyScoringRule {
  id: string;
  label?: string;
  type: "choice" | "numeric";
  fieldKey: string;
  /** Choice value -> points (for type "choice"). */
  choices?: Record<string, number>;
  /** Multiplier applied to the summed points/value (default 1). */
  weight?: number;
  /** Maximum achievable score for percentage calculations. */
  max?: number;
  bands?: SurveyScoreBand[];
}

export interface SurveyNpsConfig {
  fieldKey: string;
  label?: string;
  /** Promoters are scores >= promotersMin (default 9). */
  promotersMin?: number;
  /** Detractors are scores <= detractorsMax (default 6). */
  detractorsMax?: number;
  /** Optional target NPS score for benchmark comparison. */
  benchmark?: number;
}

export interface SurveyBenchmarkRule {
  id: string;
  /**
   * Metric identifier: `responses`, `nps:<fieldKey>`, `score:<ruleId>`,
   * `score:<ruleId>:percentage`, `question:<fieldKey>:average`.
   */
  metric: string;
  target: number;
  direction?: "atLeast" | "atMost";
  label?: string;
}

export interface SurveyCapabilityConfig {
  questionBank?: SurveyQuestionBankItem[];
  piping?: SurveyPipingRule[];
  quotas?: SurveyQuotaRule[];
  randomisation?: SurveyRandomisationRule[];
  scoring?: SurveyScoringRule[];
  nps?: SurveyNpsConfig[];
  benchmarks?: SurveyBenchmarkRule[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Read the survey capability configuration stored in `form.metadata.extensions.survey`. */
export function getSurveyCapabilityConfig(form: FormDefinition | undefined): SurveyCapabilityConfig {
  const raw = form?.metadata?.extensions?.survey;
  return isRecord(raw) ? (raw as SurveyCapabilityConfig) : {};
}

/** Attach/replace the survey capability configuration on a form (returns a new form). */
export function withSurveyCapabilityConfig(form: FormDefinition, config: SurveyCapabilityConfig): FormDefinition {
  const next = cloneJson(form);
  const metadata = next.metadata ?? {};
  const extensions = isRecord(metadata.extensions) ? metadata.extensions : {};
  next.metadata = {
    ...metadata,
    extensions: { ...extensions, survey: cloneJson(config) },
  };
  return next;
}

function walkFields(fields: FormField[], visit: (field: FormField) => void): void {
  for (const field of fields) {
    visit(field);
    if (field.children?.length) walkFields(field.children, visit);
  }
}

function allFields(form: FormDefinition): FormField[] {
  const fields: FormField[] = [];
  for (const section of form.sections) walkFields(section.fields, (field) => fields.push(field));
  return fields;
}

/** Merge inferred NPS field keys (for example from a survey importer) into the survey config. */
export function withSurveyNpsFields(
  form: FormDefinition,
  fields: Array<{ fieldKey: string; label?: string }>,
): FormDefinition {
  if (fields.length === 0) return form;
  const config = getSurveyCapabilityConfig(form);
  const existing = config.nps ?? [];
  const known = new Set(existing.map((entry) => entry.fieldKey));
  const merged = [
    ...existing,
    ...fields
      .filter((entry) => entry.fieldKey && !known.has(entry.fieldKey))
      .map((entry) => ({ fieldKey: entry.fieldKey, ...(entry.label ? { label: entry.label } : {}) })),
  ];
  if (merged.length === existing.length) return form;
  return withSurveyCapabilityConfig(form, { ...config, nps: merged });
}

/* -------------------------------------------------------------------------- */
/* Question bank                                                              */
/* -------------------------------------------------------------------------- */

/** Instantiate a field from a question-bank item with optional overrides. */
export function createFieldFromSurveyQuestionBankItem(
  item: SurveyQuestionBankItem,
  overrides: Partial<FormField> & { key?: string } = {},
): FormField {
  const {
    id: _id,
    label,
    type,
    hint,
    placeholder,
    required,
    options,
    validation,
    range,
    rating,
    matrix,
    allowOther,
    otherLabel,
    content,
    description,
    ...rest
  } = item;
  void _id;
  void rest;
  const field: FormField = {
    key: overrides.key ?? item.key ?? item.id,
    type,
    label,
  };
  if (hint !== undefined) field.hint = hint;
  if (placeholder !== undefined) field.placeholder = placeholder;
  if (required !== undefined) field.required = required;
  if (options !== undefined) field.options = cloneJson(options);
  if (validation !== undefined) field.validation = cloneJson(validation);
  if (range !== undefined) field.range = cloneJson(range);
  if (rating !== undefined) field.rating = cloneJson(rating);
  if (matrix !== undefined) field.matrix = cloneJson(matrix);
  if (allowOther !== undefined) field.allowOther = allowOther;
  if (otherLabel !== undefined) field.otherLabel = otherLabel;
  if (content !== undefined) field.content = content;
  if (description !== undefined) field.description = description;
  Object.assign(field, overrides);
  if (overrides.key !== undefined) field.key = overrides.key;
  if (overrides.label !== undefined) field.label = overrides.label;
  return field;
}

/**
 * Expand placeholder fields carrying `extensions.survey.bankItemId` using the
 * configured question bank. Placeholder key/label/hint/placeholder/required/
 * summary/extensions win; the bank supplies type/options/validation/config.
 */
export function expandSurveyQuestionBank(form: FormDefinition): { form: FormDefinition; issues: ConversionIssue[] } {
  const config = getSurveyCapabilityConfig(form);
  const issues: ConversionIssue[] = [];
  const bank = new Map<string, SurveyQuestionBankItem>();
  for (const item of config.questionBank ?? []) {
    if (!item || typeof item.id !== "string" || item.id.trim() === "") continue;
    if (bank.has(item.id)) {
      issues.push({
        severity: "warning",
        code: "survey-question-bank-duplicate",
        message: `Question bank item "${item.id}" is defined more than once; the first definition is used.`,
        path: "metadata.extensions.survey.questionBank",
      });
      continue;
    }
    bank.set(item.id, item);
  }
  if (bank.size === 0) return { form, issues };
  const next = cloneJson(form);
  const expandFields = (fields: FormField[]): FormField[] =>
    fields.map((field) => {
      const surveyExt = isRecord(field.extensions?.survey) ? field.extensions.survey : undefined;
      const bankItemId = typeof surveyExt?.bankItemId === "string" ? surveyExt.bankItemId : undefined;
      let resolved = field;
      if (bankItemId) {
        const item = bank.get(bankItemId);
        if (!item) {
          issues.push({
            severity: "warning",
            code: "survey-question-bank-missing",
            message: `Question "${field.key}" references missing question bank item "${bankItemId}"; the placeholder field was kept.`,
            path: `fields.${field.key}`,
          });
        } else {
          const base = createFieldFromSurveyQuestionBankItem(item, { key: field.key });
          const mergedExtensions = isRecord(base.extensions) ? base.extensions : {};
          resolved = {
            ...base,
            ...field,
            key: field.key,
            label: field.label && field.label !== field.key ? field.label : base.label,
            type: base.type,
            options: field.options ?? base.options,
            validation: field.validation ?? base.validation,
            range: field.range ?? base.range,
            rating: field.rating ?? base.rating,
            matrix: field.matrix ?? base.matrix,
            extensions: {
              ...mergedExtensions,
              ...(field.extensions ?? {}),
              survey: { ...(isRecord(field.extensions?.survey) ? field.extensions.survey : {}), bankItemId },
            },
          };
          delete (resolved.extensions!.survey as Record<string, unknown>).bankItemId;
        }
      }
      if (!resolved.label) resolved = { ...resolved, label: resolved.key };
      if (resolved.children?.length) resolved = { ...resolved, children: expandFields(resolved.children) };
      return resolved;
    });
  next.sections = next.sections.map((section) => ({ ...section, fields: expandFields(section.fields) }));
  return { form: next, issues };
}

/* -------------------------------------------------------------------------- */
/* Piping                                                                     */
/* -------------------------------------------------------------------------- */

export function formatSurveyValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(formatSurveyValue).filter(Boolean).join(", ");
  if (typeof value === "object") {
    return Object.values(value as Record<string, unknown>)
      .map(formatSurveyValue)
      .filter(Boolean)
      .join(", ");
  }
  return String(value);
}

export interface SurveyPipingContext {
  values: Record<string, unknown>;
  scores?: Record<string, SurveyScoreResult>;
  nps?: SurveyNpsResult[] | Record<string, SurveyNpsResult>;
}

/**
 * Interpolate `{{fieldKey}}`, `{{field:fieldKey}}`, `{{score:ruleId}}`,
 * `{{score:ruleId:percentage}}` and `{{nps:fieldKey}}` tokens in survey text.
 * Unknown tokens are left intact so authoring mistakes remain visible.
 */
export function interpolateSurveyText(template: string, context: SurveyPipingContext): string {
  if (!template || !template.includes("{{")) return template;
  return template.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, rawToken: string) => {
    const token = rawToken.trim();
    if (token.startsWith("score:")) {
      const [, ruleId, part] = token.split(":");
      const score = ruleId ? context.scores?.[ruleId] : undefined;
      if (!score) return match;
      if (part === "percentage") return score.percentage !== undefined ? `${score.percentage}%` : "—";
      if (part === "band") return score.band?.label ?? score.band?.id ?? "—";
      return String(score.value);
    }
    if (token.startsWith("nps:")) {
      const fieldKey = token.slice("nps:".length);
      const result = Array.isArray(context.nps)
        ? context.nps.find((entry) => entry.fieldKey === fieldKey)
        : context.nps?.[fieldKey];
      return result ? String(result.score) : match;
    }
    const fieldKey = token.startsWith("field:") ? token.slice("field:".length) : token;
    if (fieldKey in context.values) return formatSurveyValue(context.values[fieldKey]);
    return match;
  });
}

export function resolveSurveyFieldPiping(
  field: FormField,
  rules: SurveyPipingRule[] | undefined,
  context: SurveyPipingContext,
): Partial<Pick<FormField, "label" | "hint" | "content" | "placeholder">> {
  const matches = (rules ?? []).filter((rule) => rule && rule.fieldKey === field.key);
  if (matches.length === 0) return {};
  const result: Partial<Pick<FormField, "label" | "hint" | "content" | "placeholder">> = {};
  for (const rule of matches) {
    if (rule.label !== undefined) result.label = interpolateSurveyText(rule.label, context);
    if (rule.hint !== undefined) result.hint = interpolateSurveyText(rule.hint, context);
    if (rule.content !== undefined) result.content = interpolateSurveyText(rule.content, context);
    if (rule.placeholder !== undefined) result.placeholder = interpolateSurveyText(rule.placeholder, context);
  }
  return result;
}

/** Apply piping rules to a cloned form definition using submitted/current values. */
export function applySurveyPiping(
  form: FormDefinition,
  values: Record<string, unknown>,
  config?: SurveyCapabilityConfig,
): FormDefinition {
  const resolvedConfig = config ?? getSurveyCapabilityConfig(form);
  const rules = resolvedConfig.piping ?? [];
  if (rules.length === 0) return form;
  const context: SurveyPipingContext = {
    values,
    scores: computeSurveyScores(resolvedConfig.scoring, values),
    nps: computeSurveyNps(resolvedConfig.nps, [values]),
  };
  const next = cloneJson(form);
  const visit = (fields: FormField[]): void => {
    for (const field of fields) {
      const override = resolveSurveyFieldPiping(field, rules, context);
      if (override.label !== undefined) field.label = override.label;
      if (override.hint !== undefined) field.hint = override.hint;
      if (override.content !== undefined) field.content = override.content;
      if (override.placeholder !== undefined) field.placeholder = override.placeholder;
      if (field.children?.length) visit(field.children);
    }
  };
  for (const section of next.sections) visit(section.fields);
  return next;
}

/* -------------------------------------------------------------------------- */
/* Randomisation                                                              */
/* -------------------------------------------------------------------------- */

function hashSeed(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function nextRandom(state: { value: number }): number {
  // Mulberry32 deterministic PRNG.
  state.value = (state.value + 0x6d2b79f5) >>> 0;
  let value = state.value;
  value = Math.imul(value ^ (value >>> 15), value | 1);
  value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
  return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
}

/** Deterministic Fisher-Yates shuffle driven by a string seed. */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  const output = [...items];
  const state = { value: hashSeed(seed) || 1 };
  for (let index = output.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(nextRandom(state) * (index + 1));
    const current = output[index]!;
    output[index] = output[swapIndex]!;
    output[swapIndex] = current;
  }
  return output;
}

export function randomiseSurveyChoices(
  fieldKey: string,
  choices: FormChoice[],
  rules: SurveyRandomisationRule[] | undefined,
  sessionSeed = "session",
): FormChoice[] {
  const rule = (rules ?? []).find((candidate) => candidate && candidate.fieldKey === fieldKey && (candidate.mode ?? "shuffle") === "shuffle");
  if (!rule || choices.length <= 1) return choices;
  return seededShuffle(choices, rule.seed ? `${rule.seed}:${fieldKey}` : `${sessionSeed}:${fieldKey}`);
}

/** Apply configured option randomisation to a cloned form (deterministic for a seed). */
export function applySurveyRandomisation(form: FormDefinition, seed = "session"): FormDefinition {
  const config = getSurveyCapabilityConfig(form);
  const rules = config.randomisation ?? [];
  if (rules.length === 0) return form;
  const next = cloneJson(form);
  const visit = (fields: FormField[]): void => {
    for (const field of fields) {
      if (field.options?.length) field.options = randomiseSurveyChoices(field.key, field.options, rules, seed);
      if (field.children?.length) visit(field.children);
    }
  };
  for (const section of next.sections) visit(section.fields);
  return next;
}

/* -------------------------------------------------------------------------- */
/* Quotas                                                                     */
/* -------------------------------------------------------------------------- */

function stringValues(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item) => item !== null && item !== undefined).map(String);
  if (value === null || value === undefined) return [];
  if (typeof value === "object") return Object.values(value as Record<string, unknown>).map(String);
  return [String(value)];
}

/** True when a quota uses static or field-based weighting (not plain counting). */
export function isWeightedSurveyQuota(rule: SurveyQuotaRule): boolean {
  return rule.weightField !== undefined || (rule.weight !== undefined && finiteNumber(rule.weight) !== 1);
}

/**
 * Weight contributed by one response to a quota. Plain quotas contribute 1.
 * Static `weight` multiplies each match; `weightField` sums a numeric field
 * value per match (falling back to `weight`/1 when missing or non-numeric).
 */
export function surveyQuotaWeight(values: Record<string, unknown>, rule: SurveyQuotaRule): number {
  const fallback = (() => {
    const weight = finiteNumber(rule.weight);
    return weight !== undefined && weight > 0 ? weight : 1;
  })();
  if (rule.weightField) {
    const raw = values?.[rule.weightField];
    const value = finiteNumber(raw);
    if (value === undefined) return fallback;
    return value < 0 ? 0 : value;
  }
  return fallback;
}

function quotaOperator(rule: SurveyQuotaRule): SurveyQuotaOperator {
  if (rule.operator) return rule.operator;
  if (rule.value === undefined) return "all";
  return Array.isArray(rule.value) ? "in" : "equals";
}

function hasQuotaAnswer(raw: unknown): boolean {
  if (raw === null || raw === undefined) return false;
  if (typeof raw === "string") return raw.trim() !== "";
  if (Array.isArray(raw)) return raw.length > 0;
  if (typeof raw === "object") return Object.keys(raw as Record<string, unknown>).length > 0;
  return true;
}

function quotaStringTargets(rule: SurveyQuotaRule): string[] {
  if (Array.isArray(rule.value)) return rule.value.map(String);
  if (rule.value === undefined) return [];
  return [String(rule.value)];
}

function quotaNumericValues(raw: unknown): number[] {
  const candidates = Array.isArray(raw)
    ? raw
    : raw !== null && typeof raw === "object"
      ? Object.values(raw as Record<string, unknown>)
      : [raw];
  return candidates
    .map((entry) => finiteNumber(entry))
    .filter((entry): entry is number => entry !== undefined);
}

function quotaNumericTarget(rule: SurveyQuotaRule): number | undefined {
  const targets = Array.isArray(rule.value) ? rule.value : rule.value !== undefined ? [rule.value] : [];
  if (targets.length !== 1) return undefined;
  return finiteNumber(targets[0]);
}

function quotaBetweenTargets(rule: SurveyQuotaRule): [number, number] | undefined {
  const raw = Array.isArray(rule.value)
    ? rule.value
    : typeof rule.value === "string"
      ? rule.value.split(",")
      : [];
  if (raw.length !== 2) return undefined;
  const min = finiteNumber(raw[0]);
  const max = finiteNumber(raw[1]);
  if (min === undefined || max === undefined || min > max) return undefined;
  return [min, max];
}

/** True when a submission's values match the quota's activation rule. */
export function valuesMatchSurveyQuota(values: Record<string, unknown>, rule: SurveyQuotaRule): boolean {
  if (rule.operator !== undefined && !isSurveyQuotaOperator(rule.operator)) return false;
  const operator = quotaOperator(rule);
  if (operator === "all") return true;
  if (!rule.fieldKey) return false;
  const raw = values?.[rule.fieldKey];
  if (operator === "exists") return hasQuotaAnswer(raw);
  if (operator === "notExists") return !hasQuotaAnswer(raw);
  if (operator === "greaterThan" || operator === "greaterOrEqual" || operator === "lessThan" || operator === "lessOrEqual") {
    const target = quotaNumericTarget(rule);
    if (target === undefined) return false;
    const numbers = quotaNumericValues(raw);
    if (numbers.length === 0) return false;
    if (operator === "greaterThan") return numbers.some((value) => value > target);
    if (operator === "greaterOrEqual") return numbers.some((value) => value >= target);
    if (operator === "lessThan") return numbers.some((value) => value < target);
    return numbers.some((value) => value <= target);
  }
  if (operator === "between") {
    const range = quotaBetweenTargets(rule);
    if (!range) return false;
    return quotaNumericValues(raw).some((value) => value >= range[0] && value <= range[1]);
  }
  const actual = stringValues(raw);
  const targets = quotaStringTargets(rule);
  if (targets.length === 0) return false;
  if (operator === "equals" || operator === "in") {
    return actual.some((value) => targets.includes(value));
  }
  if (operator === "notEquals" || operator === "notIn") {
    return hasQuotaAnswer(raw) && !actual.some((value) => targets.includes(value));
  }
  if (operator === "contains" || operator === "notContains") {
    const lowered = targets.map((target) => target.toLowerCase()).filter((target) => target !== "");
    if (lowered.length === 0) return false;
    const contains = actual.some((value) => {
      const candidate = value.toLowerCase();
      return lowered.some((target) => candidate.includes(target));
    });
    if (operator === "contains") return contains;
    return hasQuotaAnswer(raw) && !contains;
  }
  return false;
}

export interface SurveyQuotaOutcome {
  quotaId: string;
  label?: string;
  matched: boolean;
  limit: number;
  /** Weighted usage before this response (same as count for unweighted quotas). */
  used: number;
  /** Weight contributed by the candidate response when matched. */
  weight: number;
  /** True when the quota uses weight/weightField rather than plain counting. */
  weighted: boolean;
  remaining: number;
  exceeded: boolean;
  message?: string;
}

/**
 * Evaluate quota rules for a candidate submission. `usedByQuota` is the
 * weighted usage (sum of weights of already-committed matching submissions)
 * per quota id.
 */
export function evaluateSurveyQuotas(
  quotas: SurveyQuotaRule[] | undefined,
  values: Record<string, unknown>,
  usedByQuota: Record<string, number>,
): SurveyQuotaOutcome[] {
  return (quotas ?? [])
    .filter((rule) => rule && rule.enabled !== false)
    .map((rule) => {
      const matched = valuesMatchSurveyQuota(values, rule);
      const weighted = isWeightedSurveyQuota(rule);
      const weight = surveyQuotaWeight(values, rule);
      const used = Math.max(0, Number(usedByQuota[rule.id] ?? 0));
      const limit = Math.max(0, Math.floor(Number(rule.limit) || 0));
      const exceeds = matched && (used >= limit || used + weight > limit + 1e-9);
      return {
        quotaId: rule.id,
        ...(rule.label ? { label: rule.label } : {}),
        matched,
        limit,
        used,
        weight,
        weighted,
        remaining: Math.max(0, limit - used),
        exceeded: exceeds,
        ...(rule.message ? { message: rule.message } : {}),
      };
    });
}

export interface SurveyQuotaStatus {
  quotaId: string;
  label?: string;
  limit: number;
  /** Weighted usage (equals matching response count when unweighted). */
  used: number;
  /** Number of matching responses (before weighting). */
  responses: number;
  weighted: boolean;
  remaining: number;
  exceeded: boolean;
  message?: string;
}

/** Current usage for every configured quota across a set of response values. */
export function summariseSurveyQuotas(
  quotas: SurveyQuotaRule[] | undefined,
  responses: Array<{ values: Record<string, unknown> }>,
): SurveyQuotaStatus[] {
  return (quotas ?? [])
    .filter((rule) => rule && rule.enabled !== false)
    .map((rule) => {
      const matching = responses.filter((response) => valuesMatchSurveyQuota(response.values, rule));
      const used = matching.reduce((sum, response) => sum + surveyQuotaWeight(response.values, rule), 0);
      const limit = Math.max(0, Math.floor(Number(rule.limit) || 0));
      return {
        quotaId: rule.id,
        ...(rule.label ? { label: rule.label } : {}),
        limit,
        used,
        responses: matching.length,
        weighted: isWeightedSurveyQuota(rule),
        remaining: Math.max(0, limit - used),
        exceeded: used >= limit,
        ...(rule.message ? { message: rule.message } : {}),
      };
    });
}

/* -------------------------------------------------------------------------- */
/* Scoring and NPS                                                            */
/* -------------------------------------------------------------------------- */

export interface SurveyScoreBandResult {
  id: string;
  label?: string;
}

export interface SurveyScoreResult {
  id: string;
  label?: string;
  value: number;
  max?: number;
  percentage?: number;
  band?: SurveyScoreBandResult;
}

function round(value: number, places = 2): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function scoreBand(bands: SurveyScoreBand[] | undefined, value: number): SurveyScoreBandResult | undefined {
  for (const band of bands ?? []) {
    if (value >= band.min && value <= band.max) return { id: band.id, ...(band.label ? { label: band.label } : {}) };
  }
  return undefined;
}

/** Compute all configured scoring rules for one response's values. */
export function computeSurveyScores(
  rules: SurveyScoringRule[] | undefined,
  values: Record<string, unknown>,
): Record<string, SurveyScoreResult> {
  const results: Record<string, SurveyScoreResult> = {};
  for (const rule of rules ?? []) {
    if (!rule || !rule.id) continue;
    const weight = finiteNumber(rule.weight) ?? 1;
    const raw = values?.[rule.fieldKey];
    let base = 0;
    if (rule.type === "choice") {
      const selected = stringValues(raw);
      for (const value of selected) base += finiteNumber(rule.choices?.[value]) ?? 0;
    } else {
      base = finiteNumber(raw) ?? 0;
    }
    const value = round(base * weight, 4);
    let max: number | undefined;
    if (finiteNumber(rule.max) !== undefined) {
      max = finiteNumber(rule.max);
    } else if (rule.type === "choice" && rule.choices) {
      const positives = Object.values(rule.choices).map((score) => finiteNumber(score) ?? 0).filter((score) => score > 0);
      if (positives.length > 0) {
        max = round((Array.isArray(raw) ? positives.reduce((sum, score) => sum + score, 0) : Math.max(...positives)) * weight, 4);
      }
    }
    const result: SurveyScoreResult = {
      id: rule.id,
      ...(rule.label ? { label: rule.label } : {}),
      value,
      ...(max !== undefined && max > 0 ? { max, percentage: round((value / max) * 100, 1) } : {}),
      ...(scoreBand(rule.bands, value) ? { band: scoreBand(rule.bands, value) } : {}),
    };
    results[rule.id] = result;
  }
  return results;
}

export interface SurveyNpsResult {
  fieldKey: string;
  label?: string;
  responses: number;
  promoters: number;
  passives: number;
  detractors: number;
  /** Net Promoter Score from -100 to +100. */
  score: number;
  average: number;
  min: number;
  max: number;
  benchmark?: number;
  benchmarkMet?: boolean;
}

/** Compute NPS metrics for each configured NPS field over one or more responses. */
export function computeSurveyNps(
  configs: SurveyNpsConfig[] | undefined,
  valuesList: Array<Record<string, unknown>> | Record<string, unknown>,
): Record<string, SurveyNpsResult> {
  const responses = Array.isArray(valuesList) ? valuesList : [valuesList];
  const results: Record<string, SurveyNpsResult> = {};
  for (const config of configs ?? []) {
    if (!config || !config.fieldKey) continue;
    const promotersMin = finiteNumber(config.promotersMin) ?? 9;
    const detractorsMax = finiteNumber(config.detractorsMax) ?? 6;
    const scores: number[] = [];
    for (const response of responses) {
      const score = finiteNumber(response?.[config.fieldKey]);
      if (score !== undefined) scores.push(score);
    }
    let promoters = 0;
    let passives = 0;
    let detractors = 0;
    for (const score of scores) {
      if (score >= promotersMin) promoters += 1;
      else if (score <= detractorsMax) detractors += 1;
      else passives += 1;
    }
    const total = scores.length;
    const nps = total > 0 ? round(((promoters - detractors) / total) * 100, 1) : 0;
    const average = total > 0 ? round(scores.reduce((sum, score) => sum + score, 0) / total, 2) : 0;
    const benchmark = finiteNumber(config.benchmark);
    results[config.fieldKey] = {
      fieldKey: config.fieldKey,
      ...(config.label ? { label: config.label } : {}),
      responses: total,
      promoters,
      passives,
      detractors,
      score: nps,
      average,
      min: total > 0 ? Math.min(...scores) : 0,
      max: total > 0 ? Math.max(...scores) : 0,
      ...(benchmark !== undefined ? { benchmark, benchmarkMet: nps >= benchmark } : {}),
    };
  }
  return results;
}

/* -------------------------------------------------------------------------- */
/* Survey results reporting                                                   */
/* -------------------------------------------------------------------------- */

export interface SurveyResponseRecord {
  id?: string;
  reference?: string;
  submittedAt?: string;
  values: Record<string, unknown>;
}

export interface SurveyQuestionDistribution {
  value: string;
  label: string;
  count: number;
  percentage: number;
}

export interface SurveyQuestionSummary {
  fieldKey: string;
  label: string;
  type: FormField["type"];
  answered: number;
  missing: number;
  average?: number;
  min?: number;
  max?: number;
  distribution: SurveyQuestionDistribution[];
}

export interface SurveyScoreSummary {
  id: string;
  label?: string;
  fieldKey: string;
  type: "choice" | "numeric";
  responses: number;
  average: number;
  averagePercentage?: number;
  min: number;
  max: number;
  bands: Array<{ id: string; label?: string; count: number; percentage: number }>;
}

export interface SurveyBenchmarkResult {
  id: string;
  label?: string;
  metric: string;
  value?: number;
  target: number;
  direction: "atLeast" | "atMost";
  met?: boolean;
}

export interface SurveyResultsReport {
  formId: string;
  formTitle: string;
  generatedAt?: string;
  responses: number;
  questions: SurveyQuestionSummary[];
  nps: SurveyNpsResult[];
  scores: SurveyScoreSummary[];
  quotas: SurveyQuotaStatus[];
  benchmarks: SurveyBenchmarkResult[];
  warnings: ConversionIssue[];
}

function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value as Record<string, unknown>).length === 0;
  return false;
}

function reportableFields(form: FormDefinition): Array<{ field: FormField; section: FormSection }> {
  const output: Array<{ field: FormField; section: FormSection }> = [];
  const visit = (fields: FormField[], section: FormSection): void => {
    for (const field of fields) {
      if (field.type === "group") {
        visit(field.children ?? [], section);
        continue;
      }
      if (field.type === "repeater") continue;
      if (["html", "static", "heading", "divider", "button", "hidden", "calculated"].includes(field.type)) continue;
      output.push({ field, section });
    }
  };
  for (const section of form.sections) visit(section.fields, section);
  return output;
}

function questionSummary(field: FormField, responses: SurveyResponseRecord[]): SurveyQuestionSummary {
  let answered = 0;
  const numericValues: number[] = [];
  const counts = new Map<string, number>();
  const optionValues = new Set((field.options ?? []).map((option) => String(option.value)));
  for (const response of responses) {
    const value = response.values?.[field.key];
    if (isEmptyValue(value)) continue;
    answered += 1;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (field.options?.length) counts.set(String(item), (counts.get(String(item)) ?? 0) + 1);
        const numeric = finiteNumber(item);
        if (numeric !== undefined) numericValues.push(numeric);
      }
    } else if (typeof value === "object") {
      // Structured fields (matrix/address) are counted as answered; scalar distribution is not meaningful.
    } else {
      if (field.options?.length) counts.set(String(value), (counts.get(String(value)) ?? 0) + 1);
      else if (["rating", "range", "number"].includes(field.type)) counts.set(String(value), (counts.get(String(value)) ?? 0) + 1);
      const numeric = finiteNumber(value);
      if (numeric !== undefined) numericValues.push(numeric);
    }
  }
  let distribution: SurveyQuestionDistribution[] = [];
  if (field.options?.length) {
    distribution = field.options.map((option) => {
      const count = counts.get(String(option.value)) ?? 0;
      return {
        value: String(option.value),
        label: option.label,
        count,
        percentage: answered > 0 ? round((count / answered) * 100, 1) : 0,
      };
    });
    for (const [value, count] of counts) {
      if (!optionValues.has(value)) {
        distribution.push({ value, label: value, count, percentage: answered > 0 ? round((count / answered) * 100, 1) : 0 });
      }
    }
  } else if (counts.size > 0) {
    distribution = [...counts.entries()]
      .map(([value, count]) => ({
        value,
        label: value,
        count,
        percentage: answered > 0 ? round((count / answered) * 100, 1) : 0,
      }))
      .sort((a, b) => (finiteNumber(a.value) ?? 0) - (finiteNumber(b.value) ?? 0) || a.value.localeCompare(b.value));
  }
  const summary: SurveyQuestionSummary = {
    fieldKey: field.key,
    label: field.label || field.key,
    type: field.type,
    answered,
    missing: responses.length - answered,
    distribution,
  };
  if (numericValues.length > 0) {
    summary.average = round(numericValues.reduce((sum, value) => sum + value, 0) / numericValues.length, 2);
    summary.min = Math.min(...numericValues);
    summary.max = Math.max(...numericValues);
  }
  return summary;
}

function scoreSummaries(
  rules: SurveyScoringRule[] | undefined,
  responses: SurveyResponseRecord[],
): SurveyScoreSummary[] {
  return (rules ?? [])
    .filter((rule) => rule && rule.id)
    .map((rule) => {
      const values: number[] = [];
      const percentages: number[] = [];
      const bandCounts = new Map<string, number>();
      for (const response of responses) {
        const score = computeSurveyScores([rule], response.values)[rule.id];
        if (!score) continue;
        values.push(score.value);
        if (score.percentage !== undefined) percentages.push(score.percentage);
        if (score.band) bandCounts.set(score.band.id, (bandCounts.get(score.band.id) ?? 0) + 1);
      }
      const total = values.length;
      return {
        id: rule.id,
        ...(rule.label ? { label: rule.label } : {}),
        fieldKey: rule.fieldKey,
        type: rule.type,
        responses: total,
        average: total > 0 ? round(values.reduce((sum, value) => sum + value, 0) / total, 2) : 0,
        ...(percentages.length > 0
          ? { averagePercentage: round(percentages.reduce((sum, value) => sum + value, 0) / percentages.length, 1) }
          : {}),
        min: total > 0 ? Math.min(...values) : 0,
        max: total > 0 ? Math.max(...values) : 0,
        bands: (rule.bands ?? []).map((band) => {
          const count = bandCounts.get(band.id) ?? 0;
          return {
            id: band.id,
            ...(band.label ? { label: band.label } : {}),
            count,
            percentage: total > 0 ? round((count / total) * 100, 1) : 0,
          };
        }),
      };
    });
}

/**
 * Validate survey capability references/configuration and return actionable
 * warnings (unresolved fields, duplicate ids, malformed rules).
 */
export function collectSurveyCapabilityWarnings(form: FormDefinition): ConversionIssue[] {
  const config = getSurveyCapabilityConfig(form);
  const warnings: ConversionIssue[] = [];
  const fieldKeys = new Set(allFields(form).map((field) => field.key));
  const push = (code: string, message: string, path: string): void => {
    warnings.push({ severity: "warning", code, message, path });
  };
  const checkDuplicateIds = (label: string, items: Array<{ id?: unknown }> | undefined, path: string): void => {
    const seen = new Set<string>();
    for (const item of items ?? []) {
      const id = typeof item?.id === "string" ? item.id : "";
      if (!id) {
        push(`survey-${label}-invalid-id`, `A survey ${label} rule is missing a string id.`, path);
        continue;
      }
      if (seen.has(id)) push(`survey-${label}-duplicate-id`, `Duplicate survey ${label} id "${id}".`, `${path}.${id}`);
      seen.add(id);
    }
  };
  checkDuplicateIds("question-bank", config.questionBank, "metadata.extensions.survey.questionBank");
  checkDuplicateIds("quota", config.quotas, "metadata.extensions.survey.quotas");
  checkDuplicateIds("scoring", config.scoring, "metadata.extensions.survey.scoring");
  checkDuplicateIds("benchmark", config.benchmarks, "metadata.extensions.survey.benchmarks");

  for (const [index, quota] of (config.quotas ?? []).entries()) {
    const path = `metadata.extensions.survey.quotas[${index}]`;
    if (!Number.isFinite(quota.limit) || quota.limit <= 0) {
      push("survey-quota-invalid-limit", `Quota "${quota.id}" must have a positive limit.`, path);
    }
    if (quota.operator !== undefined && !isSurveyQuotaOperator(quota.operator)) {
      push(
        "survey-quota-operator-unsupported",
        `Quota "${quota.id}" uses unsupported operator "${String(quota.operator)}".`,
        path,
      );
    }
    const operator = quotaOperator(quota);
    if (operator !== "all" && (!quota.fieldKey || !fieldKeys.has(quota.fieldKey))) {
      push("survey-quota-field-missing", `Quota "${quota.id}" references missing field "${quota.fieldKey ?? ""}".`, path);
    }
    if (isSurveyQuotaOperator(operator)) {
      const targetValues = Array.isArray(quota.value)
        ? quota.value.map(String)
        : quota.value !== undefined
          ? [String(quota.value)]
          : [];
      if (
        ["equals", "notEquals", "in", "notIn", "contains", "notContains"].includes(operator) &&
        (targetValues.length === 0 || targetValues.every((value) => value.trim() === ""))
      ) {
        push(
          "survey-quota-value-missing",
          `Quota "${quota.id}" with operator "${operator}" requires at least one value.`,
          path,
        );
      }
      if (["greaterThan", "greaterOrEqual", "lessThan", "lessOrEqual"].includes(operator)) {
        if (quotaNumericTarget(quota) === undefined) {
          push(
            "survey-quota-value-invalid",
            `Quota "${quota.id}" with operator "${operator}" requires a single numeric value.`,
            path,
          );
        }
      }
      if (operator === "between" && quotaBetweenTargets(quota) === undefined) {
        push(
          "survey-quota-range-invalid",
          `Quota "${quota.id}" with operator "between" requires two numeric values with minimum <= maximum.`,
          path,
        );
      }
    }
    if (quota.weight !== undefined) {
      const weight = finiteNumber(quota.weight);
      if (weight === undefined || weight <= 0) {
        push(
          "survey-quota-invalid-weight",
          `Quota "${quota.id}" weight must be a positive number (default 1).`,
          path,
        );
      }
    }
    if (quota.weightField !== undefined) {
      if (!quota.weightField || !fieldKeys.has(quota.weightField)) {
        push(
          "survey-quota-weight-field-missing",
          `Quota "${quota.id}" weight field "${quota.weightField ?? ""}" was not found in the form.`,
          path,
        );
      }
    }
  }
  for (const [index, rule] of (config.scoring ?? []).entries()) {
    const path = `metadata.extensions.survey.scoring[${index}]`;
    if (!fieldKeys.has(rule.fieldKey)) {
      push("survey-scoring-field-missing", `Scoring rule "${rule.id}" references missing field "${rule.fieldKey}".`, path);
    }
    if (rule.type === "choice" && !rule.choices) {
      push("survey-scoring-choices-missing", `Choice scoring rule "${rule.id}" has no choice score map.`, path);
    }
  }
  for (const [index, nps] of (config.nps ?? []).entries()) {
    if (!fieldKeys.has(nps.fieldKey)) {
      push("survey-nps-field-missing", `NPS configuration references missing field "${nps.fieldKey}".`, `metadata.extensions.survey.nps[${index}]`);
    }
  }
  for (const [index, rule] of (config.piping ?? []).entries()) {
    if (!fieldKeys.has(rule.fieldKey)) {
      push("survey-piping-field-missing", `Piping rule references missing field "${rule.fieldKey}".`, `metadata.extensions.survey.piping[${index}]`);
    }
  }
  for (const [index, rule] of (config.randomisation ?? []).entries()) {
    if (!fieldKeys.has(rule.fieldKey)) {
      push("survey-randomisation-field-missing", `Randomisation rule references missing field "${rule.fieldKey}".`, `metadata.extensions.survey.randomisation[${index}]`);
    }
    if (rule.mode !== undefined && rule.mode !== "shuffle") {
      push("survey-randomisation-mode-unsupported", `Randomisation mode "${String(rule.mode)}" is not supported; "shuffle" is used.`, `metadata.extensions.survey.randomisation[${index}]`);
    }
  }
  for (const [index, rule] of (config.benchmarks ?? []).entries()) {
    if (!rule.metric || typeof rule.metric !== "string") {
      push("survey-benchmark-metric-missing", "Benchmark rule is missing a metric identifier.", `metadata.extensions.survey.benchmarks[${index}]`);
    }
  }
  return warnings;
}

function benchmarkMetricValue(
  metric: string,
  responses: SurveyResponseRecord[],
  questions: SurveyQuestionSummary[],
  nps: SurveyNpsResult[],
  scores: SurveyScoreSummary[],
): number | undefined {
  if (metric === "responses") return responses.length;
  if (metric.startsWith("nps:")) return nps.find((entry) => entry.fieldKey === metric.slice(4))?.score;
  if (metric.startsWith("score:")) {
    const rest = metric.slice("score:".length);
    if (rest.endsWith(":percentage")) {
      const id = rest.slice(0, -":percentage".length);
      return scores.find((entry) => entry.id === id)?.averagePercentage;
    }
    const summary = scores.find((entry) => entry.id === rest);
    return summary?.average;
  }
  if (metric.startsWith("question:")) {
    const rest = metric.slice("question:".length);
    if (rest.endsWith(":average")) {
      const key = rest.slice(0, -":average".length);
      return questions.find((question) => question.fieldKey === key)?.average;
    }
  }
  return undefined;
}

/**
 * Produce survey results reporting (question distributions, NPS, scoring,
 * quota usage and benchmark comparisons) for a form and its submissions.
 */
export function summariseSurveyResults(
  form: FormDefinition,
  responses: SurveyResponseRecord[],
  options: { generatedAt?: string; config?: SurveyCapabilityConfig } = {},
): SurveyResultsReport {
  const config = options.config ?? getSurveyCapabilityConfig(form);
  const normalised = responses.map((response) => ({
    ...response,
    values: isRecord(response.values) ? response.values : {},
  }));
  const questions = reportableFields(form).map(({ field }) => questionSummary(field, normalised));
  const nps = Object.values(computeSurveyNps(config.nps, normalised.map((response) => response.values))).sort((a, b) =>
    a.fieldKey.localeCompare(b.fieldKey),
  );
  const scores = scoreSummaries(config.scoring, normalised);
  const quotas = summariseSurveyQuotas(config.quotas, normalised);
  const warnings = collectSurveyCapabilityWarnings(form);
  const benchmarks: SurveyBenchmarkResult[] = (config.benchmarks ?? [])
    .filter((rule) => rule && rule.id && rule.metric)
    .map((rule) => {
      const value = benchmarkMetricValue(rule.metric, normalised, questions, nps, scores);
      const direction = rule.direction ?? "atLeast";
      return {
        id: rule.id,
        ...(rule.label ? { label: rule.label } : {}),
        metric: rule.metric,
        ...(value !== undefined ? { value } : {}),
        target: rule.target,
        direction,
        ...(value !== undefined ? { met: direction === "atLeast" ? value >= rule.target : value <= rule.target } : {}),
      };
    });
  for (const benchmark of benchmarks) {
    if (benchmark.value === undefined) {
      warnings.push({
        severity: "warning",
        code: "survey-benchmark-metric-unresolved",
        message: `Benchmark "${benchmark.id}" metric "${benchmark.metric}" could not be resolved from the survey configuration/responses.`,
        path: `metadata.extensions.survey.benchmarks.${benchmark.id}`,
      });
    }
  }
  return {
    formId: form.id,
    formTitle: form.title ?? form.name,
    ...(options.generatedAt ? { generatedAt: options.generatedAt } : {}),
    responses: normalised.length,
    questions,
    nps,
    scores,
    quotas,
    benchmarks,
    warnings,
  };
}

/* -------------------------------------------------------------------------- */
/* Cross-form survey benchmarks and export reporting                          */
/* -------------------------------------------------------------------------- */

export interface SurveyCrossFormMetricValue {
  formId: string;
  formTitle: string;
  responses: number;
  value?: number;
}

export interface SurveyCrossFormMetricSummary {
  metric: string;
  formsWithValue: number;
  totalResponses: number;
  average?: number;
  min?: SurveyCrossFormMetricValue;
  max?: SurveyCrossFormMetricValue;
  forms: SurveyCrossFormMetricValue[];
}

export interface SurveyCrossFormBenchmarkRow {
  benchmarkId: string;
  label?: string;
  metric: string;
  formId: string;
  formTitle: string;
  responses: number;
  value?: number;
  target: number;
  direction: "atLeast" | "atMost";
  met?: boolean;
  cohortAverage?: number;
  deltaFromCohort?: number;
  /** Whether the form meets/exceeds the cross-form cohort average in its configured direction. */
  cohortMet?: boolean;
  /** Direction-aware rank across forms sharing the same metric (1 = best; ties share a rank). */
  rank?: number;
  formsInCohort: number;
}

export interface SurveyCrossFormBenchmarkReport {
  generatedAt?: string;
  forms: Array<{ formId: string; formTitle: string; responses: number }>;
  metrics: SurveyCrossFormMetricSummary[];
  benchmarks: SurveyCrossFormBenchmarkRow[];
}

function surveyMetricValuesForReport(report: SurveyResultsReport): Record<string, number> {
  const values: Record<string, number> = { responses: report.responses };
  for (const item of report.nps) values[`nps:${item.fieldKey}`] = item.score;
  for (const score of report.scores) {
    values[`score:${score.id}`] = score.average;
    if (score.averagePercentage !== undefined) values[`score:${score.id}:percentage`] = score.averagePercentage;
  }
  for (const question of report.questions) {
    if (question.average !== undefined) values[`question:${question.fieldKey}:average`] = question.average;
  }
  for (const benchmark of report.benchmarks) {
    if (benchmark.value !== undefined && values[benchmark.metric] === undefined) {
      values[benchmark.metric] = benchmark.value;
    }
  }
  return values;
}

/**
 * Compare survey benchmarks and metrics across multiple forms. Metrics with
 * the same identifier (for example `nps:npsScore`, `score:total`,
 * `question:effort:average`, `responses`) form a cohort; each benchmark row is
 * compared with the cohort average and direction-aware rank.
 */
export function summariseCrossFormSurveyBenchmarks(
  reports: SurveyResultsReport[],
  options: { generatedAt?: string } = {},
): SurveyCrossFormBenchmarkReport {
  const reportValues = reports.map((report) => ({
    report,
    values: surveyMetricValuesForReport(report),
  }));
  const metricNames = new Set<string>();
  for (const item of reportValues) {
    for (const metric of Object.keys(item.values)) metricNames.add(metric);
  }
  const metrics: SurveyCrossFormMetricSummary[] = [];
  for (const metric of [...metricNames].sort()) {
    const forms: SurveyCrossFormMetricValue[] = reportValues
      .filter((item) => item.values[metric] !== undefined)
      .map((item) => ({
        formId: item.report.formId,
        formTitle: item.report.formTitle,
        responses: item.report.responses,
        value: item.values[metric],
      }));
    if (forms.length === 0) continue;
    const numeric = forms.map((entry) => entry.value!).filter((value) => Number.isFinite(value));
    let min: SurveyCrossFormMetricValue | undefined;
    let max: SurveyCrossFormMetricValue | undefined;
    for (const entry of forms) {
      if (min === undefined || (entry.value ?? 0) < (min.value ?? 0)) min = entry;
      if (max === undefined || (entry.value ?? 0) > (max.value ?? 0)) max = entry;
    }
    metrics.push({
      metric,
      formsWithValue: numeric.length,
      totalResponses: forms.reduce((sum, entry) => sum + entry.responses, 0),
      ...(numeric.length > 0 ? { average: round(numeric.reduce((sum, value) => sum + value, 0) / numeric.length, 2) } : {}),
      ...(min ? { min } : {}),
      ...(max ? { max } : {}),
      forms,
    });
  }
  const metricByName = new Map(metrics.map((entry) => [entry.metric, entry]));
  const benchmarks: SurveyCrossFormBenchmarkRow[] = [];
  for (const report of reports) {
    for (const benchmark of report.benchmarks) {
      const metricSummary = metricByName.get(benchmark.metric);
      const average = metricSummary?.average;
      const value = benchmark.value;
      const deltaFromCohort =
        value !== undefined && average !== undefined ? round(value - average, 2) : undefined;
      const cohortMet =
        value !== undefined && average !== undefined
          ? benchmark.direction === "atLeast"
            ? value >= average
            : value <= average
          : undefined;
      let rank: number | undefined;
      if (value !== undefined && metricSummary) {
        const betterCount = metricSummary.forms.filter((entry) => {
          if (entry.value === undefined) return false;
          return benchmark.direction === "atLeast" ? entry.value > value : entry.value < value;
        }).length;
        rank = betterCount + 1;
      }
      benchmarks.push({
        benchmarkId: benchmark.id,
        ...(benchmark.label ? { label: benchmark.label } : {}),
        metric: benchmark.metric,
        formId: report.formId,
        formTitle: report.formTitle,
        responses: report.responses,
        ...(value !== undefined ? { value } : {}),
        target: benchmark.target,
        direction: benchmark.direction,
        ...(benchmark.met !== undefined ? { met: benchmark.met } : {}),
        ...(average !== undefined ? { cohortAverage: average } : {}),
        ...(deltaFromCohort !== undefined ? { deltaFromCohort } : {}),
        ...(cohortMet !== undefined ? { cohortMet } : {}),
        ...(rank !== undefined ? { rank } : {}),
        formsInCohort: metricSummary?.formsWithValue ?? 0,
      });
    }
  }
  return {
    ...(options.generatedAt ? { generatedAt: options.generatedAt } : {}),
    forms: reports.map((report) => ({
      formId: report.formId,
      formTitle: report.formTitle,
      responses: report.responses,
    })),
    metrics,
    benchmarks,
  };
}

export interface SurveyResultsExport {
  generatedAt: string;
  formCount: number;
  responseCount: number;
  forms: SurveyResultsReport[];
  crossForm: SurveyCrossFormBenchmarkReport;
}

/** Build the JSON payload for a survey-specific export (forms + cross-form benchmarks). */
export function buildSurveyResultsExport(
  reports: SurveyResultsReport[],
  options: { generatedAt?: string; crossForm?: SurveyCrossFormBenchmarkReport } = {},
): SurveyResultsExport {
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  return {
    generatedAt,
    formCount: reports.length,
    responseCount: reports.reduce((sum, report) => sum + report.responses, 0),
    forms: reports,
    crossForm: options.crossForm ?? summariseCrossFormSurveyBenchmarks(reports, { generatedAt }),
  };
}

function surveyCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const raw = typeof value === "string" ? value : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/**
 * Flatten survey reports into a tidy CSV (recordType, form, metric, value,
 * target, status, responses, details) including cross-form metric and
 * benchmark rows for spreadsheet/BI export.
 */
export function buildSurveyResultsCsv(
  reports: SurveyResultsReport[],
  crossFormReport?: SurveyCrossFormBenchmarkReport,
): string {
  const crossForm = crossFormReport ?? summariseCrossFormSurveyBenchmarks(reports);
  const columns = [
    "recordType",
    "formId",
    "formTitle",
    "metric",
    "itemId",
    "label",
    "value",
    "target",
    "direction",
    "met",
    "responses",
    "details",
  ];
  const rows: Array<Array<unknown>> = [columns];
  const detailJson = (value: unknown): string => JSON.stringify(value ?? {});
  for (const report of reports) {
    rows.push(["summary", report.formId, report.formTitle, "responses", "responses", "Responses", report.responses, "", "", "", report.responses, detailJson({ generatedAt: report.generatedAt })]);
    for (const nps of report.nps) {
      rows.push([
        "nps",
        report.formId,
        report.formTitle,
        `nps:${nps.fieldKey}`,
        nps.fieldKey,
        nps.label ?? nps.fieldKey,
        nps.score,
        nps.benchmark ?? "",
        nps.benchmark !== undefined ? "atLeast" : "",
        nps.benchmarkMet ?? "",
        nps.responses,
        detailJson({
          promoters: nps.promoters,
          passives: nps.passives,
          detractors: nps.detractors,
          average: nps.average,
          min: nps.min,
          max: nps.max,
        }),
      ]);
    }
    for (const score of report.scores) {
      rows.push([
        "score",
        report.formId,
        report.formTitle,
        `score:${score.id}`,
        score.id,
        score.label ?? score.id,
        score.average,
        "",
        "",
        "",
        score.responses,
        detailJson({
          averagePercentage: score.averagePercentage,
          min: score.min,
          max: score.max,
          bands: score.bands,
        }),
      ]);
    }
    for (const quota of report.quotas) {
      rows.push([
        "quota",
        report.formId,
        report.formTitle,
        `quota:${quota.quotaId}`,
        quota.quotaId,
        quota.label ?? quota.quotaId,
        quota.used,
        quota.limit,
        "atMost",
        !quota.exceeded,
        quota.responses,
        detailJson({
          weighted: quota.weighted,
          remaining: quota.remaining,
          exceeded: quota.exceeded,
          ...(quota.message ? { message: quota.message } : {}),
        }),
      ]);
    }
    for (const benchmark of report.benchmarks) {
      rows.push([
        "benchmark",
        report.formId,
        report.formTitle,
        benchmark.metric,
        benchmark.id,
        benchmark.label ?? benchmark.id,
        benchmark.value ?? "",
        benchmark.target,
        benchmark.direction,
        benchmark.met ?? "",
        report.responses,
        "",
      ]);
    }
    for (const question of report.questions) {
      rows.push([
        "question",
        report.formId,
        report.formTitle,
        `question:${question.fieldKey}:average`,
        question.fieldKey,
        question.label,
        question.average ?? "",
        "",
        "",
        "",
        question.answered,
        detailJson({
          type: question.type,
          missing: question.missing,
          min: question.min,
          max: question.max,
          distribution: question.distribution,
        }),
      ]);
    }
  }
  for (const metric of crossForm.metrics) {
    rows.push([
      "cross_form_metric",
      "",
      "",
      metric.metric,
      "",
      "",
      metric.average ?? "",
      "",
      "",
      "",
      metric.totalResponses,
      detailJson({
        formsWithValue: metric.formsWithValue,
        min: metric.min,
        max: metric.max,
        forms: metric.forms,
      }),
    ]);
  }
  for (const benchmark of crossForm.benchmarks) {
    rows.push([
      "cross_form_benchmark",
      benchmark.formId,
      benchmark.formTitle,
      benchmark.metric,
      benchmark.benchmarkId,
      benchmark.label ?? benchmark.benchmarkId,
      benchmark.value ?? "",
      benchmark.target,
      benchmark.direction,
      benchmark.met ?? "",
      benchmark.responses,
      detailJson({
        cohortAverage: benchmark.cohortAverage,
        deltaFromCohort: benchmark.deltaFromCohort,
        cohortMet: benchmark.cohortMet,
        rank: benchmark.rank,
        formsInCohort: benchmark.formsInCohort,
      }),
    ]);
  }
  return `${rows.map((row) => row.map((cell) => surveyCsvCell(cell)).join(",")).join("\r\n")}\r\n`;
}
