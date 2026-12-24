import crypto from "node:crypto";

interface MinimalDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

export const PII_REDACTION_STRATEGIES = ["redact", "mask", "hash", "remove"] as const;
export type PiiRedactionStrategy = (typeof PII_REDACTION_STRATEGIES)[number];

export const PII_DEFAULT_STRATEGIES = ["off", "redact", "mask", "hash"] as const;
export type PiiDefaultStrategy = (typeof PII_DEFAULT_STRATEGIES)[number];

export const PII_SCAN_PATTERNS = ["email", "phone", "postcode", "nino", "card"] as const;
export type PiiScanPatternName = (typeof PII_SCAN_PATTERNS)[number];

export interface PiiFieldRule {
  /** Field key/path or glob (`email`, `applicant.email`, `contact.*`, `*email*`). */
  field: string;
  strategy: PiiRedactionStrategy;
  /** Optional category label (e.g. contact, health, special_category). */
  category?: string;
  /** Replacement text for `redact` (default `[REDACTED]` or `[REDACTED:<category>]`). */
  replacement?: string;
  /** Visible trailing characters for `mask` (default 4, 0-64). */
  visibleChars?: number;
  /** Optional regular expression applied within matching string values instead of whole-value strategy. */
  pattern?: string;
  /** Audit/report reason for redacting this field. */
  reason?: string;
}

export interface PiiPolicyInput {
  rules?: PiiFieldRule[];
  defaultStrategy?: PiiDefaultStrategy;
  /** Redact submission exports automatically when this policy applies (default true). */
  redactExports?: boolean;
  /** Built-in free-text patterns scanned in every string value (`email`, `phone`, `postcode`, `nino`, `card`). */
  scanPatterns?: PiiScanPatternName[];
}

export interface PiiPolicy {
  /** `*` for the global default policy, or a form id for a form-specific override. */
  formId: string;
  rules: PiiFieldRule[];
  defaultStrategy: PiiDefaultStrategy;
  redactExports: boolean;
  scanPatterns: PiiScanPatternName[];
  createdAt: string;
  updatedAt: string;
  updatedBy?: string;
}

interface PolicyRow {
  form_id: string;
  rules_json: string;
  default_strategy: string;
  redact_exports: number;
  scan_patterns_json: string;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

function normalizeStrategy(value: unknown): PiiRedactionStrategy | undefined {
  return typeof value === "string" && (PII_REDACTION_STRATEGIES as readonly string[]).includes(value)
    ? (value as PiiRedactionStrategy)
    : undefined;
}

function normalizeDefaultStrategy(value: unknown): PiiDefaultStrategy {
  return typeof value === "string" && (PII_DEFAULT_STRATEGIES as readonly string[]).includes(value)
    ? (value as PiiDefaultStrategy)
    : "off";
}

function normalizeScanPatterns(value: unknown): PiiScanPatternName[] {
  if (!Array.isArray(value)) return [];
  const output: PiiScanPatternName[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const name = entry.trim().toLowerCase();
    if ((PII_SCAN_PATTERNS as readonly string[]).includes(name) && !output.includes(name as PiiScanPatternName)) {
      output.push(name as PiiScanPatternName);
    }
  }
  return output;
}

/** Validate and normalise a PII policy request body. Throws descriptive errors for invalid rules. */
export function validatePiiPolicyInput(input: unknown): PiiPolicyInput {
  if (!isRecord(input)) throw new Error("PII policy must be a JSON object.");
  const rawRules = input.rules ?? [];
  if (!Array.isArray(rawRules)) throw new Error("rules must be an array.");
  if (rawRules.length > 200) throw new Error("rules cannot contain more than 200 entries.");
  const rules: PiiFieldRule[] = [];
  rawRules.forEach((raw, index) => {
    if (!isRecord(raw)) throw new Error(`Rule ${index + 1} must be an object.`);
    const field = normalizeText(raw.field, 200);
    if (!field) throw new Error(`Rule ${index + 1} requires a field key, path or glob.`);
    const strategy = normalizeStrategy(raw.strategy);
    if (!strategy) {
      throw new Error(`Rule ${index + 1} strategy must be one of: ${PII_REDACTION_STRATEGIES.join(", ")}.`);
    }
    const category = normalizeText(raw.category, 80);
    const replacement = normalizeText(raw.replacement, 100);
    const reason = normalizeText(raw.reason, 240);
    let visibleChars: number | undefined;
    if (raw.visibleChars !== undefined) {
      if (
        typeof raw.visibleChars !== "number" ||
        !Number.isInteger(raw.visibleChars) ||
        raw.visibleChars < 0 ||
        raw.visibleChars > 64
      ) {
        throw new Error(`Rule ${index + 1} visibleChars must be an integer between 0 and 64.`);
      }
      visibleChars = raw.visibleChars;
    }
    const pattern = normalizeText(raw.pattern, 300);
    if (pattern) {
      if (/\(\?<?[=!]/.test(pattern) || pattern.length > 300) {
        throw new Error(`Rule ${index + 1} pattern is not supported (lookarounds are not allowed).`);
      }
      try {
        new RegExp(pattern, "g");
      } catch {
        throw new Error(`Rule ${index + 1} pattern is not a valid regular expression.`);
      }
    }
    rules.push({
      field,
      strategy,
      ...(category ? { category } : {}),
      ...(replacement ? { replacement } : {}),
      ...(visibleChars !== undefined ? { visibleChars } : {}),
      ...(pattern ? { pattern } : {}),
      ...(reason ? { reason } : {}),
    });
  });
  if (
    input.defaultStrategy !== undefined &&
    (typeof input.defaultStrategy !== "string" ||
      !(PII_DEFAULT_STRATEGIES as readonly string[]).includes(input.defaultStrategy))
  ) {
    throw new Error(`defaultStrategy must be one of: ${PII_DEFAULT_STRATEGIES.join(", ")}.`);
  }
  if (input.redactExports !== undefined && typeof input.redactExports !== "boolean") {
    throw new Error("redactExports must be a boolean.");
  }
  if (input.scanPatterns !== undefined && !Array.isArray(input.scanPatterns)) {
    throw new Error("scanPatterns must be an array.");
  }
  if (Array.isArray(input.scanPatterns)) {
    for (const entry of input.scanPatterns) {
      if (
        typeof entry !== "string" ||
        !(PII_SCAN_PATTERNS as readonly string[]).includes(entry.trim().toLowerCase())
      ) {
        throw new Error(`scanPatterns entries must be one of: ${PII_SCAN_PATTERNS.join(", ")}.`);
      }
    }
  }
  return {
    rules,
    defaultStrategy: normalizeDefaultStrategy(input.defaultStrategy),
    redactExports: input.redactExports !== false,
    scanPatterns: normalizeScanPatterns(input.scanPatterns),
  };
}

function rowToPolicy(row: PolicyRow): PiiPolicy {
  let rules: PiiFieldRule[] = [];
  try {
    const parsed = JSON.parse(row.rules_json) as unknown;
    if (Array.isArray(parsed)) rules = parsed as PiiFieldRule[];
  } catch {
    rules = [];
  }
  let scanPatterns: PiiScanPatternName[] = [];
  try {
    scanPatterns = normalizeScanPatterns(JSON.parse(row.scan_patterns_json) as unknown);
  } catch {
    scanPatterns = [];
  }
  return {
    formId: row.form_id,
    rules,
    defaultStrategy: normalizeDefaultStrategy(row.default_strategy),
    redactExports: Number(row.redact_exports) !== 0,
    scanPatterns,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.updated_by ? { updatedBy: row.updated_by } : {}),
  };
}

/** Durable per-form/global PII redaction policies (SQLite and PostgreSQL sync bridge compatible). */
export class PiiPolicyStore {
  private readonly db: MinimalDb;

  constructor(database: unknown) {
    this.db = database as MinimalDb;
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS host_pii_policies (
          form_id TEXT PRIMARY KEY,
          rules_json TEXT NOT NULL DEFAULT '[]',
          default_strategy TEXT NOT NULL DEFAULT 'off',
          redact_exports INTEGER NOT NULL DEFAULT 1,
          scan_patterns_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          updated_by TEXT
        )`,
      )
      .run();
  }

  listPolicies(): PiiPolicy[] {
    const rows = this.db
      .prepare("SELECT * FROM host_pii_policies ORDER BY CASE WHEN form_id = '*' THEN 0 ELSE 1 END, form_id ASC")
      .all() as unknown as PolicyRow[];
    return rows.map(rowToPolicy);
  }

  getPolicy(formId: string): PiiPolicy | undefined {
    const row = this.db.prepare("SELECT * FROM host_pii_policies WHERE form_id = ?").get(formId) as
      | PolicyRow
      | undefined;
    return row ? rowToPolicy(row) : undefined;
  }

  /** Form-specific policy if configured, otherwise the global `*` policy. */
  getEffectivePolicy(formId: string): PiiPolicy | undefined {
    return this.getPolicy(formId) ?? this.getPolicy("*");
  }

  savePolicy(
    formId: string,
    input: PiiPolicyInput,
    now: string,
    actorId?: string,
  ): PiiPolicy {
    const normalizedId = formId.trim();
    if (!normalizedId || normalizedId.length > 180) throw new Error("formId must be 1-180 characters.");
    const normalized = validatePiiPolicyInput(input);
    const existing = this.getPolicy(normalizedId);
    const createdAt = existing?.createdAt ?? now;
    this.db
      .prepare(
        `INSERT INTO host_pii_policies
          (form_id, rules_json, default_strategy, redact_exports, scan_patterns_json, created_at, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(form_id) DO UPDATE SET
           rules_json = excluded.rules_json,
           default_strategy = excluded.default_strategy,
           redact_exports = excluded.redact_exports,
           scan_patterns_json = excluded.scan_patterns_json,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by`,
      )
      .run(
        normalizedId,
        JSON.stringify(normalized.rules ?? []),
        normalized.defaultStrategy ?? "off",
        normalized.redactExports === false ? 0 : 1,
        JSON.stringify(normalized.scanPatterns ?? []),
        createdAt,
        now,
        actorId ?? null,
      );
    return this.getPolicy(normalizedId)!;
  }

  deletePolicy(formId: string): boolean {
    const result = this.db.prepare("DELETE FROM host_pii_policies WHERE form_id = ?").run(formId) as {
      changes?: number;
    };
    return Number(result?.changes ?? 0) > 0;
  }
}

/* -------------------------------------------------------------------------- */
/* Redaction engine                                                           */
/* -------------------------------------------------------------------------- */

const BUILTIN_SCAN_PATTERNS: Record<PiiScanPatternName, RegExp> = {
  email: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
  phone: /(?<![\w+])(?:\+?\d[\d\s().-]{8,}\d)(?!\w)/g,
  postcode:
    /\b(?:GIR\s?0AA|(?:[A-PR-UWYZ][0-9]{1,2}|[A-PR-UWYZ][A-HK-Y][0-9]{1,2}|[A-PR-UWYZ][0-9][A-HJKPS-UW]|[A-PR-UWYZ][A-HK-Y][0-9][ABEHMNPRVWXY])\s?[0-9][ABD-HJLNP-UW-Z]{2})\b/gi,
  nino: /\b[A-CEGHJ-PR-TW-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/gi,
  card: /\b\d(?:[ -]?\d){12,18}\b/g,
};

export interface PiiRedactionReport {
  matches: number;
  fields: string[];
  byField: Record<string, number>;
  strategies: Record<string, number>;
  patterns: Record<string, number>;
  removed: number;
}

export interface PiiRedactionOutcome {
  value: unknown;
  report: PiiRedactionReport;
}

function emptyReport(): PiiRedactionReport {
  return { matches: 0, fields: [], byField: {}, strategies: {}, patterns: {}, removed: 0 };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globToRegExp(glob: string): RegExp | null {
  if (!/[*?]/.test(glob)) return null;
  const source = glob
    .split("")
    .map((char) => (char === "*" ? ".*" : char === "?" ? "." : escapeRegExp(char)))
    .join("");
  return new RegExp(`^${source}$`, "i");
}

function isNumericSegment(segment: string): boolean {
  return /^\d+$/.test(segment);
}

function normalizedPath(path: string[]): string[] {
  return path.filter((segment) => !isNumericSegment(segment));
}

function matchRule(policy: PiiPolicy, path: string[]): PiiFieldRule | undefined {
  const location = normalizedPath(path);
  if (location.length === 0) return undefined;
  const leaf = location[location.length - 1]!;
  const dotted = location.join(".");
  const candidates = new Set([leaf.toLowerCase(), dotted.toLowerCase(), path.join(".").toLowerCase()]);
  for (const rule of policy.rules) {
    const field = rule.field.trim().replace(/\//g, ".");
    if (!field) continue;
    if (field === "*") return rule;
    const lower = field.toLowerCase();
    if (candidates.has(lower)) return rule;
    const regex = globToRegExp(field);
    if (regex && [...candidates].some((candidate) => regex.test(candidate))) return rule;
  }
  return undefined;
}

function replacementFor(rule: Pick<PiiFieldRule, "replacement" | "category">): string {
  if (rule.replacement) return rule.replacement;
  return rule.category ? `[REDACTED:${rule.category}]` : "[REDACTED]";
}

function hashValue(value: unknown): string {
  const input = typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value);
  return `sha256:${crypto.createHash("sha256").update(input).digest("hex").slice(0, 16)}`;
}

function maskString(value: string, visibleChars = 4): string {
  if (value.length === 0) return "";
  if (visibleChars <= 0 || value.length <= visibleChars) return "*".repeat(value.length);
  return `${"*".repeat(value.length - visibleChars)}${value.slice(-visibleChars)}`;
}

function applyStrategyToPrimitive(
  value: unknown,
  strategy: PiiRedactionStrategy | Exclude<PiiDefaultStrategy, "off">,
  options: { replacement?: string; category?: string; visibleChars?: number },
): unknown {
  if (strategy === "redact") return replacementFor(options);
  if (strategy === "mask") {
    if (value === null || value === undefined) return replacementFor(options);
    if (typeof value === "object") return replacementFor(options);
    return maskString(typeof value === "string" ? value : String(value), options.visibleChars ?? 4);
  }
  if (strategy === "hash") return hashValue(value);
  return value;
}

function applyStrategyDeep(
  value: unknown,
  strategy: PiiRedactionStrategy,
  options: { replacement?: string; category?: string; visibleChars?: number },
): unknown {
  if (strategy === "remove") return undefined;
  if (Array.isArray(value)) return value.map((item) => applyStrategyDeep(item, strategy, options));
  if (isRecord(value)) {
    const output: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      output[key] = applyStrategyDeep(child, strategy, options);
    }
    return output;
  }
  return applyStrategyToPrimitive(value, strategy, options);
}

function recordField(report: PiiRedactionReport, path: string[], count: number): void {
  const key = normalizedPath(path).join(".") || path.join(".");
  if (!key) return;
  if (!report.byField[key]) report.fields.push(key);
  report.byField[key] = (report.byField[key] ?? 0) + count;
}

function replacePatternInString(
  value: string,
  pattern: RegExp,
  replacement: string,
): { value: string; count: number } {
  let count = 0;
  const regex = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  const output = value.replace(regex, () => {
    count += 1;
    return replacement;
  });
  return { value: output, count };
}

function applyPatternDeep(
  value: unknown,
  pattern: RegExp,
  replacement: string,
): { value: unknown; count: number } {
  if (typeof value === "string") return replacePatternInString(value, pattern, replacement);
  if (Array.isArray(value)) {
    let count = 0;
    const output = value.map((item) => {
      const result = applyPatternDeep(item, pattern, replacement);
      count += result.count;
      return result.value;
    });
    return { value: output, count };
  }
  if (isRecord(value)) {
    let count = 0;
    const output: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      const result = applyPatternDeep(child, pattern, replacement);
      count += result.count;
      output[key] = result.value;
    }
    return { value: output, count };
  }
  return { value, count: 0 };
}

function scanBuiltInPatterns(
  value: string,
  policy: PiiPolicy,
  report: PiiRedactionReport,
  path: string[],
): string {
  if (policy.scanPatterns.length === 0) return value;
  let output = value;
  for (const name of policy.scanPatterns) {
    const regex = BUILTIN_SCAN_PATTERNS[name];
    if (!regex) continue;
    const result = replacePatternInString(output, regex, `[REDACTED:${name}]`);
    if (result.count > 0) {
      output = result.value;
      report.matches += result.count;
      report.patterns[name] = (report.patterns[name] ?? 0) + result.count;
      recordField(report, path, result.count);
    }
  }
  return output;
}

function transformNode(
  value: unknown,
  policy: PiiPolicy,
  path: string[],
  report: PiiRedactionReport,
): { removed: boolean; value?: unknown } {
  const rule = matchRule(policy, path);
  if (rule) {
    const fieldPath = normalizedPath(path);
    const fieldCount = 1;
    if (rule.pattern) {
      let regex: RegExp;
      try {
        regex = new RegExp(rule.pattern, "g");
      } catch {
        regex = /$^/g;
      }
      const result = applyPatternDeep(value, regex, replacementFor(rule));
      if (result.count > 0) {
        report.matches += result.count;
        recordField(report, fieldPath, fieldCount);
        report.strategies[rule.strategy] = (report.strategies[rule.strategy] ?? 0) + 1;
        report.patterns[`rule:${rule.field}`] = (report.patterns[`rule:${rule.field}`] ?? 0) + result.count;
      }
      return { removed: false, value: result.value };
    }
    if (rule.strategy === "remove") {
      report.matches += 1;
      report.removed += 1;
      recordField(report, fieldPath, fieldCount);
      report.strategies.remove = (report.strategies.remove ?? 0) + 1;
      return { removed: true };
    }
    report.matches += 1;
    recordField(report, fieldPath, fieldCount);
    report.strategies[rule.strategy] = (report.strategies[rule.strategy] ?? 0) + 1;
    return {
      removed: false,
      value: applyStrategyDeep(value, rule.strategy, {
        ...(rule.replacement ? { replacement: rule.replacement } : {}),
        ...(rule.category ? { category: rule.category } : {}),
        ...(rule.visibleChars !== undefined ? { visibleChars: rule.visibleChars } : {}),
      }),
    };
  }

  if (Array.isArray(value)) {
    const output: unknown[] = [];
    for (const [index, item] of value.entries()) {
      const result = transformNode(item, policy, [...path, String(index)], report);
      if (!result.removed) output.push(result.value);
    }
    return { removed: false, value: output };
  }
  if (isRecord(value)) {
    const output: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      const result = transformNode(child, policy, [...path, key], report);
      if (!result.removed) output[key] = result.value;
    }
    return { removed: false, value: output };
  }

  if (typeof value === "string") {
    if (policy.defaultStrategy !== "off") {
      report.matches += 1;
      recordField(report, path, 1);
      report.strategies[policy.defaultStrategy] = (report.strategies[policy.defaultStrategy] ?? 0) + 1;
      return { removed: false, value: applyStrategyToPrimitive(value, policy.defaultStrategy, {}) };
    }
    return { removed: false, value: scanBuiltInPatterns(value, policy, report, path) };
  }
  if (policy.defaultStrategy !== "off" && value !== null && value !== undefined) {
    report.matches += 1;
    recordField(report, path, 1);
    report.strategies[policy.defaultStrategy] = (report.strategies[policy.defaultStrategy] ?? 0) + 1;
    return { removed: false, value: applyStrategyToPrimitive(value, policy.defaultStrategy, {}) };
  }
  return { removed: false, value };
}

/**
 * Apply a PII policy to an arbitrary JSON value (submission values, tokens, audit
 * entries). Returns a transformed deep copy and a PII-safe report of field paths,
 * counts and strategies (never the original values).
 */
export function applyPiiPolicyToValue(value: unknown, policy: PiiPolicy | undefined): PiiRedactionOutcome {
  if (!policy) return { value, report: emptyReport() };
  const report = emptyReport();
  if (isRecord(value)) {
    const output: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      const result = transformNode(child, policy, [key], report);
      if (!result.removed) output[key] = result.value;
    }
    return { value: output, report };
  }
  const result = transformNode(value, policy, [], report);
  return { value: result.removed ? undefined : result.value, report };
}

/** Merge per-row redaction reports into an export-level summary. */
export interface PiiExportSummary {
  applied: boolean;
  bypassed: boolean;
  policies: string[];
  rowsRedacted: number;
  matches: number;
  fields: string[];
  byField: Record<string, number>;
  strategies: Record<string, number>;
  patterns: Record<string, number>;
}

export function mergePiiReports(
  reports: PiiRedactionReport[],
  options: { policies: Iterable<string>; bypassed?: boolean; rowsRedacted?: number },
): PiiExportSummary {
  const fields = new Set<string>();
  const byField: Record<string, number> = {};
  const strategies: Record<string, number> = {};
  const patterns: Record<string, number> = {};
  let matches = 0;
  let rowsWithMatches = 0;
  for (const report of reports) {
    if (report.matches > 0) rowsWithMatches += 1;
    matches += report.matches;
    for (const field of report.fields) {
      fields.add(field);
      byField[field] = (byField[field] ?? 0) + (report.byField[field] ?? 0);
    }
    for (const [strategy, count] of Object.entries(report.strategies)) {
      strategies[strategy] = (strategies[strategy] ?? 0) + count;
    }
    for (const [pattern, count] of Object.entries(report.patterns)) {
      patterns[pattern] = (patterns[pattern] ?? 0) + count;
    }
  }
  const policyList = [...new Set(options.policies)].sort();
  const rowsRedacted = options.rowsRedacted ?? rowsWithMatches;
  return {
    applied: rowsRedacted > 0 || (policyList.length > 0 && !options.bypassed),
    bypassed: options.bypassed === true,
    policies: policyList,
    rowsRedacted,
    matches,
    fields: [...fields].sort(),
    byField,
    strategies,
    patterns,
  };
}
