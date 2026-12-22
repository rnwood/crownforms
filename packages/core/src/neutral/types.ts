/**
 * CrownForms neutral form model (crownforms/neutral v1).
 *
 * This is the canonical authoring/runtime model. AchieveForms, Jadu and GOSS
 * documents are converted into this model on load/import. Formulas use the
 * neutral Crown Expression language and never contain vendor-specific
 * token syntax.
 *
 * Fields may be nested (`group`, `repeater`). Field keys are flat identifiers
 * that are valid Crown Expression identifiers; use `toNeutralIdentifier` when
 * converting vendor names.
 */

export const NEUTRAL_FORMAT = "crownforms/neutral" as const;
export const NEUTRAL_VERSION = "1.0" as const;

export type NeutralFieldType =
  | "text"
  | "textarea"
  | "number"
  | "date"
  | "datetime"
  | "time"
  | "radio"
  | "checkboxes"
  | "checkbox"
  | "select"
  | "file"
  | "hidden"
  | "html"
  | "static"
  | "heading"
  | "divider"
  | "calculated"
  | "group"
  | "repeater"
  | "richText"
  | "map"
  | "button"
  | "lookup"
  | "unknown";

export interface NeutralChoice {
  label: string;
  value: string;
  disabled?: boolean;
}

export interface NeutralValidation {
  /** Neutral expression: field is valid while this is true. */
  custom?: string;
  customMessage?: string;
  pattern?: string;
  patternFlags?: string;
  patternMessage?: string;
  minLength?: number;
  maxLength?: number;
  minLengthMessage?: string;
  maxLengthMessage?: string;
  min?: number | string;
  max?: number | string;
  minMessage?: string;
  maxMessage?: string;
  minSelected?: number;
  maxSelected?: number;
  minSelectedMessage?: string;
  maxSelectedMessage?: string;
  accept?: string[];
  maxFiles?: number;
  maxFileSizeMb?: number;
  fileTypeMessage?: string;
  maxFilesMessage?: string;
  maxFileSizeMessage?: string;
}

export interface NeutralField {
  /** Stable identifier used by the neutral formula language and converter. */
  key: string;
  type: NeutralFieldType;
  label: string;
  hint?: string;
  placeholder?: string;
  defaultValue?: unknown;
  required?: boolean;
  requiredMessage?: string;
  readOnly?: boolean;
  hidden?: boolean;
  /** Neutral expression controlling visibility. */
  visibleWhen?: string;
  /** Neutral expression controlling effective required state. */
  requiredWhen?: string;
  /** Neutral expression controlling effective read-only state. */
  readOnlyWhen?: string;
  /** Neutral expression for a `calculated` field's value. */
  formula?: string;
  summary?: boolean;
  options?: NeutralChoice[];
  multiple?: boolean;
  allowOther?: boolean;
  selectLabel?: string;
  content?: string;
  /** Alternative text for HTML/static blocks. */
  description?: string;
  /** Nested fields for group/repeater containers. */
  children?: NeutralField[];
  minItems?: number;
  maxItems?: number;
  minItemsMessage?: string;
  maxItemsMessage?: string;
  addLabel?: string;
  removeLabel?: string;
  validation?: NeutralValidation;
  /** Presentation hints; neutral renderers may ignore them. */
  layout?: { width?: string; labelPosition?: "above" | "inline" | "hidden"; displayStyle?: string; rows?: number; columns?: number };
  /** Vendor-specific extras preserved for traceability and future adapters. */
  extensions?: Record<string, unknown>;
}

export interface NeutralSection {
  id: string;
  title: string;
  description?: string;
  /** Neutral expression controlling section visibility. */
  visibleWhen?: string;
  /** Neutral expression: section is valid while this is true. */
  validation?: string;
  validationMessage?: string;
  fields: NeutralField[];
  extensions?: Record<string, unknown>;
}

export interface NeutralSubmissionConfig {
  /** Confirmation message shown after a successful submission. */
  message?: string;
  continueLabel?: string;
  redirectUrl?: string;
  api?: string;
  emailRecipients?: string[];
  replyTo?: string;
}

export interface NeutralForm {
  format: typeof NEUTRAL_FORMAT;
  version: typeof NEUTRAL_VERSION;
  id: string;
  name: string;
  /** Human title; falls back to `name` when omitted. */
  title?: string;
  description?: string;
  sections: NeutralSection[];
  /** Optional first-class submit configuration for neutral-native forms. */
  submission?: NeutralSubmissionConfig;
  metadata?: {
    source?: {
      vendor: "crownforms" | "achieveforms" | "jadu" | "goss" | "unknown";
      formId?: string;
      formName?: string;
      version?: string;
      retrievedAt?: string;
      sourceUrl?: string;
    };
    tags?: string[];
    /** Conversion issues are copied here so a saved neutral form is self-describing. */
    conversion?: ConversionIssue[];
    extensions?: Record<string, unknown>;
    [key: string]: unknown;
  };
}

export type ImportFormat = "neutral" | "achieveforms" | "jadu" | "goss" | "unknown";

export interface ConversionIssue {
  severity: "warning" | "error";
  code: string;
  message: string;
  path?: string;
}

export interface ConversionResult<T> {
  form: T;
  sourceFormat: ImportFormat;
  issues: ConversionIssue[];
}

/** Shared by converters and the neutral runtime. */
export function isNeutralForm(value: unknown): value is NeutralForm {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<NeutralForm>;
  return candidate.format === NEUTRAL_FORMAT && Array.isArray(candidate.sections);
}

/**
 * Turn any vendor field/token name into a stable Crown Expression identifier.
 * Examples: `do_you_receive_any_benefits?` -> `do_you_receive_any_benefits`,
 * `{landlordDetails/postcode}` -> `landlordDetails_postcode`, `querystring:name`
 * -> `querystring_name`. Empty names become `field`.
 */
export function toNeutralIdentifier(raw: string, fallback = "field"): string {
  let value = String(raw ?? "").trim();
  value = value.replace(/^\{|\}$/g, "");
  value = value.replace(/[^A-Za-z0-9_]+/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  if (!value) return fallback;
  if (/^[0-9]/.test(value)) value = `_${value}`;
  return value;
}

/** Unique identifier helper for a form/section scope. */
export function uniqueNeutralIdentifier(raw: string, used: Set<string>, fallback = "field"): string {
  const base = toNeutralIdentifier(raw, fallback);
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

/** Walk all fields in a neutral form (depth-first, including container children). */
export function walkNeutralFields(
  fields: NeutralField[],
  visit: (field: NeutralField, parents: NeutralField[]) => void,
  parents: NeutralField[] = [],
): void {
  for (const field of fields) {
    visit(field, parents);
    if (field.children?.length) walkNeutralFields(field.children, visit, [...parents, field]);
  }
}

export function countNeutralFields(form: NeutralForm): { sections: number; fields: number; inputFields: number; fieldsByType: Record<string, number> } {
  let fields = 0;
  let inputFields = 0;
  const fieldsByType: Record<string, number> = {};
  for (const section of form.sections) {
    walkNeutralFields(section.fields, (field) => {
      fields += 1;
      fieldsByType[field.type] = (fieldsByType[field.type] ?? 0) + 1;
      if (!["group", "repeater", "html", "static", "heading", "divider"].includes(field.type)) inputFields += 1;
    });
  }
  return { sections: form.sections.length, fields, inputFields, fieldsByType };
}
