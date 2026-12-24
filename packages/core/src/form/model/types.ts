import type { FormTranslations, FormI18nOptions } from "../i18n";

export type { FormTranslations, FormI18nOptions } from "../i18n";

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
  | "email"
  | "phone"
  | "url"
  | "password"
  | "number"
  | "range"
  | "date"
  | "datetime"
  | "time"
  | "radio"
  | "checkboxes"
  | "checkbox"
  | "select"
  | "ranking"
  | "rating"
  | "matrix"
  | "address"
  | "signature"
  | "payment"
  | "file"
  | "image"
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
  /** Range/rating/step-specific message overrides. */
  stepMessage?: string;
  ratingMessage?: string;
  matrixMessage?: string;
  addressMessage?: string;
  signatureMessage?: string;
  paymentMessage?: string;
}

export interface FormMapCenter {
  lat: number;
  lng: number;
}

export interface FormMapConfig {
  /** Initial map centre (default UK centre 54.0, -2.0). */
  center?: FormMapCenter;
  /** Initial zoom 1-20 (default 10); controls the span shown by the native map picker. */
  zoom?: number;
  /** Map picker height in pixels (160-600, default 260). */
  height?: number;
  /** Keyboard/button coordinate step in degrees (default 0.0005). */
  step?: number;
  /** Accessible label for the address/postcode geocoding search, when a host geocode adapter is supplied. */
  geocodeLabel?: string;
  [key: string]: unknown;
}

export type FormRichTextToolbarCommand =
  | "bold"
  | "italic"
  | "underline"
  | "bulletList"
  | "numberList"
  | "clear";

export interface FormRichTextConfig {
  /** `plain` keeps the accessible textarea (default); `wysiwyg` shows the formatting toolbar and preview. */
  editor?: "plain" | "wysiwyg";
  /** Enabled formatting commands when `editor` is `wysiwyg`. */
  toolbar?: FormRichTextToolbarCommand[];
  /** Maximum plain-text characters (optional; non-destructive hint for authors). */
  maxLength?: number;
  /** Sanitise HTML (always enforced; retained for explicit authoring config). */
  sanitize?: boolean;
}

export interface FormField {
  /** Stable identifier used by the converted formula language and converter. */
  key: string;
  type: FormFieldType;
  label: string;
  hint?: string;
  placeholder?: string;
  /** Display/input format hint for date fields (for example "dd/MM/yyyy"). */
  dateFormat?: string;
  /** Display/input format hint for time fields (for example "HH:mm"). */
  timeFormat?: string;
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
  /** Native range/slider configuration. Bounds fall back to validation min/max. */
  range?: { min?: number; max?: number; step?: number; showValue?: boolean; suffix?: string };
  /** Star/number rating or scale configuration. */
  rating?: { min?: number; max?: number; icon?: "star" | "heart" | "number"; labels?: string[] };
  /** Matrix/grid row and column configuration. */
  matrix?: { rows: FormChoice[]; columns: FormChoice[]; multiple?: boolean };
  /** Address subfields; values are stored as a map keyed by subfield key. */
  address?: {
    fields?: Array<{ key: string; label: string; placeholder?: string; required?: boolean; autocomplete?: string }>;
    lookup?: FormLookup;
  };
  /** Signature pad configuration; signature values are image data URLs. */
  signature?: { height?: number; penColor?: string; backgroundColor?: string };
  /** Payment presentation/configuration for a payment field. Amount may use an expression. */
  payment?: {
    provider?: string;
    amount?: number | string;
    amountExpression?: string;
    currency?: string;
    description?: string;
    testMode?: boolean;
  };
  /** Image upload configuration (single or multiple images). */
  image?: { multiple?: boolean; camera?: boolean; accept?: string; maxBytes?: number };
  /** Native accessible map picker configuration; values remain `"latitude, longitude"` strings. */
  map?: FormMapConfig;
  /** Rich-text input presentation; `editor: "wysiwyg"` enables the accessible formatting toolbar and sanitised HTML value. */
  richText?: FormRichTextConfig;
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

export interface FormConfirmationAction {
  label: string;
  /** Link target (supports confirmation placeholders); relative or http(s)/mailto/# URLs. */
  href?: string;
  /** `link` (default) or `backToStart` to invoke the host back/start callback. */
  action?: "link" | "backToStart";
  appearance?: "primary" | "secondary" | "link";
}

export interface FormConfirmationSection {
  heading?: string;
  /** Supports placeholders and safe HTML markup. */
  content?: string;
  items?: string[];
}

/** Customisable post-submission confirmation page template (GDS defaults apply when omitted). */
export interface FormConfirmationPageTemplate {
  title?: string;
  referenceLabel?: string;
  showReference?: boolean;
  /** `confirmation` (GDS coloured panel, default), `plain` (neutral panel) or `none` (heading only). */
  panelStyle?: "confirmation" | "plain" | "none";
  /** Overrides the confirmation message (placeholders supported). */
  message?: string;
  /** Content below the panel/reference/messages (plain text or safe HTML, placeholders supported). */
  body?: string;
  sections?: FormConfirmationSection[];
  nextSteps?: string[];
  nextStepsHeading?: string;
  actions?: FormConfirmationAction[];
  showSubmittedAt?: boolean;
  submittedAtLabel?: string;
  /** Show host case reference/status link when present (default true). */
  showCaseDetails?: boolean;
  footer?: string;
}

export interface FormSubmissionConfig {
  /** Confirmation message shown after a successful submission. */
  message?: string;
  continueLabel?: string;
  redirectUrl?: string;
  api?: string;
  emailRecipients?: string[];
  replyTo?: string;
  /** Optional custom confirmation page template. */
  confirmationPage?: FormConfirmationPageTemplate;
}

export type FormStageType = "form" | "condition" | "redirect" | "action" | "confirmation" | "parallel";

/** One branch of a parallel stage. Branches are visited in declared order before joining at the parallel stage's next/routes target. */
export interface FormParallelBranch {
  id: string;
  title?: string;
  /** First stage of this branch (must not be the parallel stage itself). */
  start: string;
}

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

export type PaymentActionTrigger =
  | "payment.paid"
  | "payment.failed"
  | "payment.cancelled"
  | "payment.refunded";

export type FormActionTrigger = "submit" | PaymentActionTrigger;

export interface FormAction {
  id?: string;
  type: FormActionType;
  title?: string;
  /** Optional Crown Expression guard for this action. */
  when?: string;
  /** Optional host action connector ID (email/http/submit). */
  connector?: string;
  /** When this action runs: normal submission (default) or a payment lifecycle event from a webhook/refund. */
  trigger?: FormActionTrigger;
  /** When this action runs relative to submission. Defaults to afterSubmit (or submit for submit connectors). Ignored for payment triggers. */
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
  /**
   * For `parallel` stages: branches whose stages are all active before the
   * flow converges at this stage's `next`/route target. Branch stages are
   * linearised in declared branch order for rendering, validation and actions.
   */
  branches?: FormParallelBranch[];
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
  /** Localisation defaults (locale, IANA time zone, date/time format hints). */
  i18n?: FormI18nOptions;
  /** Translation packs keyed by locale; apply with `applyFormLocale`. */
  translations?: FormTranslations;
  metadata?: {
    source?: {
      vendor:
        | "crownforms"
        | "achieveforms"
        | "jadu"
        | "goss"
        | "powerpages"
        | "surveyjs"
        | "formio"
        | "typeform"
        | "jotform"
        | "googleforms"
        | "jsonforms"
        | "wpforms"
        | "gravityforms"
        | "openforms"
        | "microsoftforms"
        | "ninjaforms"
        | "fluentforms"
        | "qualtrics"
        | "surveymonkey"
        | "formbricks"
        | "limesurvey"
        | "tally"
        | "fillout"
        | "cognitoforms"
        | "servicenow"
        | "salesforce"
        | "formassembly"
        | "formstack"
        | "jiraservicemanagement"
        | "dynamicscustomervoice"
        | "drupalwebform"
        | "jqueryformbuilder"
        | "formidableforms"
        | "orbeonforms"
        | "typebot"
        | "contactform7"
        | "hubspotforms"
        | "xlsform"
        | "unknown";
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

export type ImportFormat =
  | "crownforms"
  | "achieveforms"
  | "jadu"
  | "goss"
  | "powerpages"
  | "surveyjs"
  | "formio"
  | "typeform"
  | "jotform"
  | "googleforms"
  | "jsonforms"
  | "wpforms"
  | "gravityforms"
  | "openforms"
  | "microsoftforms"
  | "ninjaforms"
  | "fluentforms"
  | "qualtrics"
  | "surveymonkey"
  | "formbricks"
  | "limesurvey"
  | "tally"
  | "fillout"
  | "cognitoforms"
  | "servicenow"
  | "salesforce"
  | "formassembly"
  | "formstack"
  | "jiraservicemanagement"
  | "dynamicscustomervoice"
  | "drupalwebform"
  | "jqueryformbuilder"
  | "formidableforms"
  | "orbeonforms"
  | "typebot"
  | "contactform7"
  | "hubspotforms"
  | "xlsform"
  | "unknown";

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
export interface AddressSubfield {
  key: string;
  label: string;
  placeholder?: string;
  required?: boolean;
  autocomplete?: string;
}

export const DEFAULT_ADDRESS_FIELDS: readonly AddressSubfield[] = [
  { key: "line1", label: "Address line 1", required: true, autocomplete: "address-line1" },
  { key: "line2", label: "Address line 2", autocomplete: "address-line2" },
  { key: "town", label: "Town or city", required: true, autocomplete: "address-level2" },
  { key: "postcode", label: "Postcode", required: true, autocomplete: "postal-code" },
  { key: "country", label: "Country", autocomplete: "country-name" },
];

export const DEFAULT_MAP_CENTER: FormMapCenter = { lat: 54.0, lng: -2.0 };

/** Parse a `"latitude, longitude"` value into finite WGS84 coordinates. */
export function parseMapCoordinates(value: unknown): FormMapCenter | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const match = /^\s*(-?\d+(?:\.\d+)?)\s*(?:,|\s)\s*(-?\d+(?:\.\d+)?)\s*$/.exec(String(value));
  if (!match) return undefined;
  const lat = Number(match[1]);
  const lng = Number(match[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return undefined;
  }
  return { lat, lng };
}

/** Format coordinates as a stable `"latitude, longitude"` string. */
export function formatMapCoordinates(center: FormMapCenter, precision = 6): string {
  const lat = Number(center.lat.toFixed(precision));
  const lng = Number(center.lng.toFixed(precision));
  return `${lat === 0 ? 0 : lat}, ${lng === 0 ? 0 : lng}`;
}

export function fieldMapConfig(field: FormField): {
  center: FormMapCenter;
  zoom: number;
  height: number;
  step: number;
  geocodeLabel?: string;
} {
  const rawCenter = field.map?.center;
  const center =
    rawCenter &&
    Number.isFinite(rawCenter.lat) &&
    Number.isFinite(rawCenter.lng) &&
    rawCenter.lat >= -90 &&
    rawCenter.lat <= 90 &&
    rawCenter.lng >= -180 &&
    rawCenter.lng <= 180
      ? { lat: rawCenter.lat, lng: rawCenter.lng }
      : { ...DEFAULT_MAP_CENTER };
  const zoomRaw = field.map?.zoom;
  const zoom = typeof zoomRaw === "number" && Number.isFinite(zoomRaw) ? Math.min(20, Math.max(1, zoomRaw)) : 10;
  const heightRaw = field.map?.height;
  const height = typeof heightRaw === "number" && Number.isFinite(heightRaw) ? Math.min(600, Math.max(160, heightRaw)) : 260;
  const stepRaw = field.map?.step;
  const step = typeof stepRaw === "number" && Number.isFinite(stepRaw) && stepRaw > 0 ? Math.min(10, stepRaw) : 0.0005;
  return {
    center,
    zoom,
    height,
    step,
    ...(typeof field.map?.geocodeLabel === "string" && field.map.geocodeLabel.trim()
      ? { geocodeLabel: field.map.geocodeLabel.trim() }
      : {}),
  };
}

export const DEFAULT_RICH_TEXT_TOOLBAR: readonly FormRichTextToolbarCommand[] = [
  "bold",
  "italic",
  "underline",
  "bulletList",
  "numberList",
  "clear",
];

export function fieldRichTextConfig(field: FormField): {
  editor: "plain" | "wysiwyg";
  toolbar: FormRichTextToolbarCommand[];
  maxLength?: number;
  sanitize: boolean;
} {
  const editor = field.richText?.editor === "wysiwyg" ? "wysiwyg" : "plain";
  const allowed = new Set<string>(DEFAULT_RICH_TEXT_TOOLBAR);
  const configured = Array.isArray(field.richText?.toolbar)
    ? field.richText.toolbar.filter((command): command is FormRichTextToolbarCommand => allowed.has(command))
    : [];
  const toolbar = configured.length > 0 ? [...new Set(configured)] : [...DEFAULT_RICH_TEXT_TOOLBAR];
  const maxLengthRaw = field.richText?.maxLength;
  const maxLength =
    typeof maxLengthRaw === "number" && Number.isFinite(maxLengthRaw) && maxLengthRaw > 0
      ? Math.floor(maxLengthRaw)
      : undefined;
  return {
    editor,
    toolbar,
    ...(maxLength !== undefined ? { maxLength } : {}),
    sanitize: field.richText?.sanitize !== false,
  };
}

export function fieldAddressFields(field: FormField): AddressSubfield[] {
  const configured = field.address?.fields;
  if (configured && configured.length > 0) return configured.map((item) => ({ ...item }));
  return DEFAULT_ADDRESS_FIELDS.map((item) => ({ ...item }));
}

export function fieldRangeConfig(field: FormField): {
  min: number;
  max: number;
  step: number;
  showValue: boolean;
  suffix: string;
} {
  const validation = field.validation ?? {};
  const rawMin = field.range?.min ?? (typeof validation.min === "number" ? validation.min : undefined) ?? 0;
  const rawMax = field.range?.max ?? (typeof validation.max === "number" ? validation.max : undefined) ?? 100;
  const rawStep = field.range?.step ?? 1;
  return {
    min: Number.isFinite(rawMin) ? rawMin : 0,
    max: Number.isFinite(rawMax) && rawMax > (Number.isFinite(rawMin) ? rawMin : 0) ? rawMax : (Number.isFinite(rawMin) ? rawMin : 0) + 100,
    step: Number.isFinite(rawStep) && rawStep > 0 ? rawStep : 1,
    showValue: field.range?.showValue !== false,
    suffix: field.range?.suffix ?? "",
  };
}

export function fieldRatingConfig(field: FormField): {
  min: number;
  max: number;
  icon: "star" | "heart" | "number";
  labels: string[];
} {
  const min = Number.isFinite(field.rating?.min) ? Math.trunc(field.rating!.min!) : 1;
  const maxRaw = Number.isFinite(field.rating?.max) ? Math.trunc(field.rating!.max!) : 5;
  const max = maxRaw >= min ? maxRaw : min + 4;
  const icon: "star" | "heart" | "number" =
    field.rating?.icon === "heart" || field.rating?.icon === "star" || field.rating?.icon === "number"
      ? field.rating.icon
      : "star";
  return { min, max, icon, labels: field.rating?.labels ?? [] };
}

export function fieldMatrixConfig(field: FormField): {
  rows: FormChoice[];
  columns: FormChoice[];
  multiple: boolean;
} {
  return {
    rows: field.matrix?.rows ?? [],
    columns: field.matrix?.columns ?? [],
    multiple: field.matrix?.multiple === true,
  };
}

export function isFileFieldType(type: FormFieldType): boolean {
  return type === "file" || type === "image";
}

export function isInputFieldType(type: FormFieldType): boolean {
  return ![
    "hidden",
    "html",
    "static",
    "heading",
    "divider",
    "calculated",
    "group",
    "repeater",
    "unknown",
  ].includes(type);
}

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
