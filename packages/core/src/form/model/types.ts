/**
 * CrownForms common form model (crownforms/form v1).
 *
 * This is the canonical authoring/runtime model. AchieveForms, Jadu and GOSS
 * documents are converted into this model on load/import. Formulas use the
 * converted Crown Expression language and never contain vendor-specific
 * token syntax.
 *
 * Fields may be nested (`group`, `repeater`). Field keys are flat identifiers
 * that are valid Crown Expression identifiers; use `toFieldIdentifier` when
 * converting vendor names.
 */

import type { ScriptPlan } from "../script/plan";

export const FORM_FORMAT = "crownforms/form" as const;
export const FORM_VERSION = "1.0" as const;

export type FormFieldType =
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

export interface FormChoice {
  label: string;
  value: string;
  disabled?: boolean;
  /** Additional columns returned by a rich lookup row (also exposed as field:modifier tokens). */
  fields?: Record<string, unknown>;
}

/**
 * Canonical metadata retained for a file uploaded through a host upload
 * endpoint. File field values are arrays of these metadata references; raw
 * bytes are never stored in form values or submission payloads.
 */
export interface FormFileValue {
  id: string;
  name: string;
  size: number;
  type: string;
}

/** Choice value used for an `allowOther` free-text choice. */
export const OTHER_CHOICE_VALUE = "Other";
/** Suffix used for the internal companion value of an `allowOther` field. */
export const OTHER_FIELD_SUFFIX = "__other";

/** Companion value key storing the typed free-text answer for an `allowOther` field. */
export function otherFieldKey(fieldKey: string): string {
  return `${fieldKey}${OTHER_FIELD_SUFFIX}`;
}

/** Resolve the companion key suffix back to its base field key, if the key is a companion key. */
export function allowOtherBaseKey(key: string): string | undefined {
  if (!key.endsWith(OTHER_FIELD_SUFFIX)) return undefined;
  const base = key.slice(0, -OTHER_FIELD_SUFFIX.length);
  return base === "" ? undefined : base;
}

/** Default label for the generated "Other" choice. */
export function fieldOtherLabel(field: Pick<FormField, "otherLabel">): string {
  return typeof field.otherLabel === "string" && field.otherLabel.trim() !== "" ? field.otherLabel.trim() : OTHER_CHOICE_VALUE;
}

export interface FormValidation {
  /** Converted expression: field is valid while this is true. */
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
  /** Crown Expression bounds; take precedence over static min/max numeric values. */
  minExpression?: string;
  maxExpression?: string;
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

export interface FormField {
  /** Stable identifier used by the converted formula language and converter. */
  key: string;
  type: FormFieldType;
  label: string;
  hint?: string;
  placeholder?: string;
  defaultValue?: unknown;
  /** Converted Crown Expression for an expression-based default value. */
  defaultValueExpression?: string;
  /** Optional input prefix/suffix preserved from vendor definitions. */
  prefix?: string;
  suffix?: string;
  required?: boolean;
  requiredMessage?: string;
  readOnly?: boolean;
  hidden?: boolean;
  /** Converted expression controlling visibility. */
  visibleWhen?: string;
  /** Converted expression controlling effective required state. */
  requiredWhen?: string;
  /** Converted expression controlling effective read-only state. */
  readOnlyWhen?: string;
  /** Converted expression for a `calculated` field's value. */
  formula?: string;
  summary?: boolean;
  /** Converted Crown Expression controlling whether the field is included in the summary when true. */
  summaryExpression?: string;
  options?: FormChoice[];
  multiple?: boolean;
  allowOther?: boolean;
  /** Label for the generated "Other" choice when `allowOther` is true (default "Other"). */
  otherLabel?: string;
  selectLabel?: string;
  content?: string;
  /** Alternative text for HTML/static blocks. */
  description?: string;
  /** Nested fields for group/repeater containers. */
  children?: FormField[];
  minItems?: number;
  maxItems?: number;
  minItemsMessage?: string;
  maxItemsMessage?: string;
  addLabel?: string;
  removeLabel?: string;
  validation?: FormValidation;
  /** Presentation hints; converted renderers may ignore them. */
  layout?: { width?: string; labelPosition?: "above" | "inline" | "hidden" | "top" | "left" | "right" | "bottom"; displayStyle?: string; rows?: number; columns?: number };
  /** Dynamic choices are loaded by a host adapter using this lookup request. */
  lookup?: FormLookup;
  /** Vendor-specific extras preserved for traceability and future adapters. */
  extensions?: Record<string, unknown>;
}

export interface FormLookup {
  /** Lookup/data-source identifier or name understood by the host adapter. */
  source: string;
  /** Optional field used for labels; defaults to the adapter's convention. */
  displayField?: string;
  /** Optional field used as the submitted value. */
  valueField?: string;
  /** Optional filters/parameters passed through to the adapter. */
  parameters?: Record<string, unknown>;
  /** When the host/client should request the lookup. */
  trigger?: "initial" | "onChange" | "manual" | "once";
  /** Lookup inputs evaluated against the current form values and passed to the source. Strings are static unless their mode is "expression". */
  inputs?: Record<string, string>;
  /** Per-input mode. Missing entries are treated as static values. */
  inputModes?: Record<string, "static" | "expression">;
  /** Field keys whose values affect the lookup result. */
  dependsOn?: string[];
  /** Map selected lookup row fields to form fields or variables: { target: "sourceField" }. */
  resultMapping?: Record<string, string>;
  /** Maximum number of choices to return. */
  limit?: number;
  /** Optional lookup-specific cache TTL override in seconds. */
  cacheSeconds?: number;
  /** Message to show when the source returns no choices. */
  noResultsMessage?: string;
  [key: string]: unknown;
}

export interface FormSection {
  id: string;
  title: string;
  description?: string;
  /** Converted expression controlling section visibility. */
  visibleWhen?: string;
  /** Converted expression: section is valid while this is true. */
  validation?: string;
  validationMessage?: string;
  /** Converted Crown Expression returning the section validation message when it fails. */
  validationMessageExpression?: string;
  fields: FormField[];
  extensions?: Record<string, unknown>;
}

export interface FormSubmissionConfig {
  /** Confirmation message shown after a successful submission. */
  message?: string;
  continueLabel?: string;
  redirectUrl?: string;
  api?: string;
  emailRecipients?: string[];
  replyTo?: string;
}

export type FormStageType = "form" | "condition" | "redirect" | "action" | "confirmation";

export interface FormRoute {
  id?: string;
  /** Crown Expression; when omitted the route is the default branch. */
  when?: string;
  /** Target stage id. */
  next: string;
  label?: string;
  extensions?: Record<string, unknown>;
}

export type FormActionType =
  | "email"
  | "message"
  | "redirect"
  | "webhook"
  | "database"
  | "save"
  | "integration"
  | "setValue"
  | "custom"
  | (string & {});

export interface FormAction {
  id?: string;
  type: FormActionType;
  title?: string;
  /** Optional Crown Expression guard for this action. */
  when?: string;
  /** Optional host action connector ID (email/http/submit). */
  connector?: string;
  /** When this action runs relative to submission. Defaults to afterSubmit (or submit for submit connectors). */
  phase?: "submit" | "afterSubmit" | "interactive";
  config?: Record<string, unknown>;
  /**
   * Per-config-field value mode. Config strings are static values unless a key
   * (for example "subject" or "payloadFields.reference") is marked "expression".
   */
  valueModes?: Record<string, "static" | "expression">;
}

/**
 * A general multi-stage service/flow. Form stages reference `sections[id]`
 * via `sectionId`. Condition, redirect and action stages are evaluated by the
 * common runtime without rendering a page.
 */
export interface FormStage {
  id: string;
  title: string;
  type: FormStageType;
  sectionId?: string;
  /** For condition stages (also mirrored into routes for uniform evaluation). */
  condition?: string;
  /** Evaluated in order; the first matching route wins; a route without `when` is the default. */
  routes?: FormRoute[];
  /** Default next stage when no route matches. Null/absent is terminal. */
  next?: string | null;
  actions?: FormAction[];
  config?: Record<string, unknown>;
  extensions?: Record<string, unknown>;
  layout?: { x: number; y: number };
}

export interface FormFlow {
  id?: string;
  name?: string;
  start: string;
  stages: FormStage[];
  metadata?: Record<string, unknown>;
}

export interface FormDefinition {
  format: typeof FORM_FORMAT;
  version: typeof FORM_VERSION;
  id: string;
  name: string;
  /** Human title; falls back to `name` when omitted. */
  title?: string;
  description?: string;
  sections: FormSection[];
  /** Optional first-class submit configuration for form-native forms. */
  submission?: FormSubmissionConfig;
  /** Multi-stage service/flow (forms, conditions, redirects, actions). */
  flow?: FormFlow;
  metadata?: {
    source?: {
      vendor: "crownforms" | "achieveforms" | "jadu" | "goss" | "powerpages" | "unknown";
      formId?: string;
      formName?: string;
      version?: string;
      retrievedAt?: string;
      sourceUrl?: string;
    };
    tags?: string[];
    /** Conversion issues are copied here so a saved converted form is self-describing. */
    conversion?: ConversionIssue[];
    /** Mapped vendor JavaScript plans targeting the FormApi (never raw executable scripts). */
    scripts?: ScriptPlan[];
    extensions?: Record<string, unknown>;
    [key: string]: unknown;
  };
}

export type ImportFormat = "crownforms" | "achieveforms" | "jadu" | "goss" | "powerpages" | "unknown";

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

/** Shared by converters and the common runtime. */
export function isFormDefinition(value: unknown): value is FormDefinition {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<FormDefinition>;
  return candidate.format === FORM_FORMAT && Array.isArray(candidate.sections);
}

/**
 * Turn any vendor field/token name into a stable Crown Expression identifier.
 * Examples: `do_you_receive_any_benefits?` -> `do_you_receive_any_benefits`,
 * `{landlordDetails/postcode}` -> `landlordDetails_postcode`, `querystring:name`
 * -> `querystring_name`. Empty names become `field`.
 */
export function toFieldIdentifier(raw: string, fallback = "field"): string {
  let value = String(raw ?? "").trim();
  value = value.replace(/^\{|\}$/g, "");
  value = value.replace(/[^A-Za-z0-9_]+/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  if (!value) return fallback;
  if (/^[0-9]/.test(value)) value = `_${value}`;
  return value;
}

/** Unique identifier helper for a form/section scope. */
export function uniqueFieldIdentifier(raw: string, used: Set<string>, fallback = "field"): string {
  const base = toFieldIdentifier(raw, fallback);
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

/** Walk all fields in a converted form (depth-first, including container children). */
export function walkFormFields(
  fields: FormField[],
  visit: (field: FormField, parents: FormField[]) => void,
  parents: FormField[] = [],
): void {
  for (const field of fields) {
    visit(field, parents);
    if (field.children?.length) walkFormFields(field.children, visit, [...parents, field]);
  }
}

export function countFormFields(form: FormDefinition): { sections: number; fields: number; inputFields: number; fieldsByType: Record<string, number> } {
  let fields = 0;
  let inputFields = 0;
  const fieldsByType: Record<string, number> = {};
  for (const section of form.sections) {
    walkFormFields(section.fields, (field) => {
      fields += 1;
      fieldsByType[field.type] = (fieldsByType[field.type] ?? 0) + 1;
      if (!["group", "repeater", "html", "static", "heading", "divider"].includes(field.type)) inputFields += 1;
    });
  }
  return { sections: form.sections.length, fields, inputFields, fieldsByType };
}
