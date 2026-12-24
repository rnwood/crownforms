import {
  FORM_FORMAT,
  FORM_VERSION,
  toFieldIdentifier,
  uniqueFieldIdentifier,
  type ConversionIssue,
  type ConversionResult,
  type FormChoice,
  type FormDefinition,
  type FormField,
  type FormSection,
  type ImportFormat,
} from "../../model/types";

export interface ImporterContext {
  format: Exclude<ImportFormat, "crownforms" | "unknown">;
  issues: ConversionIssue[];
  sourceUrl?: string;
  retrievedAt?: string;
  now?: Date;
}

export function createImporterContext(
  format: ImporterContext["format"],
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ImporterContext {
  return {
    format,
    issues: [],
    ...(options.sourceUrl ? { sourceUrl: options.sourceUrl } : {}),
    ...(options.retrievedAt ? { retrievedAt: options.retrievedAt } : {}),
    ...(options.now ? { now: options.now } : {}),
  };
}

export function importerIssue(
  ctx: ImporterContext,
  code: string,
  message: string,
  path?: string,
  severity: ConversionIssue["severity"] = "warning",
): void {
  ctx.issues.push({ severity, code, message, ...(path ? { path } : {}) });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function text(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

export function bool(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "yes", "1", "on"].includes(normalized)) return true;
    if (["false", "no", "0", "off"].includes(normalized)) return false;
  }
  if (typeof value === "number") return value !== 0;
  return fallback;
}

export function finiteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

export function normalizeChoices(raw: unknown, ctx: ImporterContext, path: string): FormChoice[] {
  const choices: FormChoice[] = [];
  for (const item of asArray(raw)) {
    if (typeof item === "string" || typeof item === "number") {
      const value = String(item);
      choices.push({ label: value, value });
      continue;
    }
    if (!isRecord(item)) continue;
    const value = text(item.value ?? item.id ?? item.key ?? item.label ?? item.text);
    const label = text(item.text ?? item.label ?? item.title ?? item.value ?? item.id ?? value);
    if (label === "" && value === "") continue;
    const choice: FormChoice = { label: label || value, value: value || label };
    if (item.disabled === true || item.selectable === false) choice.disabled = true;
    const rowFields: Record<string, unknown> = {};
    for (const [key, rawValue] of Object.entries(item)) {
      if (["value", "text", "label", "title", "id", "key", "disabled", "selectable"].includes(key)) continue;
      if (rawValue !== undefined && (typeof rawValue === "string" || typeof rawValue === "number" || typeof rawValue === "boolean")) {
        rowFields[key] = rawValue;
      }
    }
    if (Object.keys(rowFields).length > 0) choice.fields = rowFields;
    choices.push(choice);
  }
  if (choices.length === 0 && raw !== undefined && raw !== null && raw !== "") {
    importerIssue(ctx, "choices-empty", "Choices were present but could not be parsed.", path);
  }
  return choices;
}

export function makeFieldKey(sourceName: unknown, used: Set<string>, fallback = "field"): string {
  const raw = text(sourceName);
  if (raw === "") return uniqueFieldIdentifier(fallback, used, fallback);
  // Preserve a dotted/token-like source key only as the stable normalized identifier.
  return uniqueFieldIdentifier(raw.replace(/[./]+/g, "_"), used, fallback);
}

export function baseField(key: string, type: FormField["type"], label: string, extra: Partial<FormField> = {}): FormField {
  return {
    key,
    type,
    label: label || key,
    ...extra,
  };
}

export function makeSection(id: string, title: string, fields: FormField[], extra: Partial<FormSection> = {}): FormSection {
  return {
    id,
    title: title || "Section 1",
    fields,
    ...extra,
  };
}

export function makeBaseForm(input: {
  id: string;
  name: string;
  title?: string;
  description?: string;
  sections: FormSection[];
  submission?: FormDefinition["submission"];
  flow?: FormDefinition["flow"];
}): FormDefinition {
  return {
    format: FORM_FORMAT,
    version: FORM_VERSION,
    id: input.id,
    name: input.name,
    ...(input.title ? { title: input.title } : {}),
    ...(input.description ? { description: input.description } : {}),
    sections: input.sections,
    ...(input.submission ? { submission: input.submission } : {}),
    ...(input.flow ? { flow: input.flow } : {}),
  };
}

export function safeSlug(value: string, fallback = "imported-form"): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || fallback
  );
}

export function finalizeImportedForm(
  ctx: ImporterContext,
  form: FormDefinition,
  options: { sourceId?: string; sourceName?: string; extensionKey?: string } = {},
): ConversionResult<FormDefinition> {
  const source = form.metadata?.source ?? {};
  const metadata: NonNullable<FormDefinition["metadata"]> = {
    ...(form.metadata ?? {}),
    source: {
      vendor: ctx.format,
      ...(options.sourceId ? { formId: options.sourceId } : {}),
      ...(options.sourceName ? { formName: options.sourceName } : {}),
      ...(ctx.sourceUrl ? { sourceUrl: ctx.sourceUrl } : {}),
      retrievedAt: ctx.retrievedAt ?? (ctx.now ?? new Date()).toISOString(),
      ...source,
    },
    conversion: ctx.issues,
  };
  if (options.extensionKey) {
    const existingExtensions = isRecord(metadata.extensions) ? metadata.extensions : {};
    const existingKey = existingExtensions[options.extensionKey];
    metadata.extensions = {
      ...existingExtensions,
      [options.extensionKey]: {
        ...(isRecord(existingKey) ? existingKey : {}),
      },
    };
  }
  form.metadata = metadata;
  return { form, sourceFormat: ctx.format, issues: ctx.issues };
}

/** Translate source expressions that use `{field}` tokens into Crown Expression identifiers. */
export function translateBracedExpression(
  raw: unknown,
  fieldKeyBySource: Map<string, string>,
  ctx: ImporterContext,
  path: string,
  options: { emptyPredicate?: boolean } = {},
): string | undefined {
  const source = text(raw);
  if (!source) return undefined;
  const unknown = new Set<string>();
  let translated = source.replace(/\{\s*([^{}]+?)\s*\}/g, (_match, name: string) => {
    const key = fieldKeyBySource.get(name) ?? fieldKeyBySource.get(name.trim());
    if (key) return key;
    const normalized = toFieldIdentifier(name, name.replace(/[^A-Za-z0-9_]/g, "_") || "token");
    unknown.add(name);
    return normalized;
  });
  if (options.emptyPredicate !== false) {
    translated = translated
      .replace(/([A-Za-z_][\w.]*|\([^()]+\))\s+notempty\b/gi, "notEmpty($1)")
      .replace(/([A-Za-z_][\w.]*|\([^()]+\))\s+empty\b/gi, "empty($1)");
  }
  // SurveyJS / form-builder truthiness conveniences with exact values.
  translated = translated
    .replace(/\bis\s+not\s+empty\b/gi, "notEmpty")
    .replace(/\bis\s+empty\b/gi, "empty");
  if (unknown.size > 0) {
    importerIssue(
      ctx,
      `${ctx.format}-expression-unknown-field`,
      `Expression referenced unknown field(s) ${[...unknown].map((name) => `"${name}"`).join(", ")}; converted as identifiers where possible.`,
      path,
    );
  }
  return translated.trim() || undefined;
}

export function sourceExpressionLookup(fields: Array<{ source: string; key: string }>): Map<string, string> {
  const map = new Map<string, string>();
  for (const item of fields) {
    if (item.source) map.set(item.source, item.key);
  }
  return map;
}

export function uniqueId(prefix: string, ctx: ImporterContext): string {
  return `${prefix}-${Math.max(1, ctx.issues.length + 1)}`;
}
