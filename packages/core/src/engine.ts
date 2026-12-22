import {
  compileExpression,
  evaluateCondition,
  evaluateNode,
  interpolateString,
  isTruthy,
  toComparableString,
  type ExpressionContext,
} from "./expressions";
import type {
  AchieveChoice,
  AchieveField,
  AchieveFieldProps,
  AchieveForm,
  AchieveSection,
  FormTree,
  ValueMap,
} from "./types";

export type RendererMode = "gds" | "compatibility";

export interface LookupRequest {
  lookupId: string;
  fieldKey: string;
  templateKey: string;
  fieldType: string;
  value: unknown;
  values: ValueMap;
  resolveToken: (path: string) => unknown;
}

export interface LookupAdapter {
  lookup(request: LookupRequest): Promise<AchieveChoice[]>;
}

export interface LookupState {
  status: "idle" | "loading" | "loaded" | "error";
  choices: AchieveChoice[];
  error?: string;
}

export interface EngineDiagnostic {
  code:
    | "expression-error"
    | "unsupported-field"
    | "missing-subform"
    | "missing-lookup-adapter"
    | "lookup-error"
    | "default-error"
    | "subform-cycle";
  message: string;
  fieldKey?: string;
}

export interface EngineOptions {
  initialValues?: ValueMap;
  /** External tokens such as product1, case_ref, user_fullname. */
  tokens?: Record<string, unknown>;
  /** Query-string style tokens accessed as `{querystring:name}`. */
  query?: Record<string, string>;
  /** Fixed clock for deterministic tests and server rendering. */
  now?: Date | string;
  lookupAdapter?: LookupAdapter;
  mode?: RendererMode;
  validateOnInit?: boolean;
  /** Called whenever values, visibility, errors or submission state changes. */
  onChange?: (snapshot: FormSnapshot) => void;
}

export interface ChoiceView {
  label: string;
  /** String form value used by inputs and bound to token comparisons. */
  value: string;
}

export interface SubformInstanceView {
  /** Empty string for non-repeatable subforms. */
  id: string;
  scope: string;
  sections: SectionView[];
}

export interface FieldView {
  key: string;
  templateKey: string;
  domId: string;
  focusTargetId: string;
  dataName: string;
  type: string;
  label: string;
  rawLabel: string;
  hint: string;
  visible: boolean;
  required: boolean;
  readOnly: boolean;
  value: unknown;
  error?: string;
  choices: ChoiceView[];
  props: AchieveFieldProps;
  sectionKey: string;
  topSectionKey: string;
  depth: number;
  /** For subform fields. */
  instances?: SubformInstanceView[];
  repeatable?: boolean;
  minimumRepeats?: number;
  maximumRepeats?: number;
  canAdd?: boolean;
  canRemove?: boolean;
  lookupStatus?: LookupState["status"];
  lookupError?: string;
  lookupTrigger?: string;
  missingSubform?: string;
}

export interface SectionView {
  key: string;
  templateKey: string;
  title: string;
  visible: boolean;
  fields: FieldView[];
  error?: string;
  errorDomId: string;
  topSectionKey: string;
  depth: number;
}

export interface ValidationError {
  key: string;
  message: string;
  targetId: string;
  sectionKey: string;
  topSectionKey: string;
}

export interface SummaryItem {
  key: string;
  label: string;
  value: string;
  sectionKey: string;
  topSectionKey: string;
  targetId: string;
}

export type SubmissionStatus = "idle" | "submitting" | "success" | "error";

export interface SubmissionResult {
  reference?: string;
  message?: string;
  redirectUrl?: string;
  [key: string]: unknown;
}

export interface SubmissionState {
  status: SubmissionStatus;
  result?: SubmissionResult;
  error?: string;
}

export interface SubmissionPayload {
  submission: {
    formId?: string;
    formName: string;
    formDefinition: AchieveForm;
    formValues: ValueMap;
    tokens: Record<string, unknown>;
    created: string;
    product: "CrownForms";
    mode: RendererMode;
  };
}

export interface SubmitContext {
  values: ValueMap;
  tokens: Record<string, unknown>;
  payload: SubmissionPayload;
  snapshot: FormSnapshot;
}

export interface FormSnapshot {
  version: number;
  formId?: string;
  name: string;
  description: string;
  mode: RendererMode;
  sections: SectionView[];
  values: ValueMap;
  errors: Record<string, string>;
  errorList: ValidationError[];
  summary: SummaryItem[];
  submission: SubmissionState;
  diagnostics: EngineDiagnostic[];
  /** Visible sections in document order. */
  visibleSections: SectionView[];
  /** Whether `validateAll` or `validateSection` has revealed errors. */
  validationActive: boolean;
}

interface SectionDescriptor {
  key: string;
  section: AchieveSection;
  fields: FieldDescriptor[];
  owner: FieldDescriptor | null;
}

interface FieldDescriptor {
  key: string;
  dataName: string;
  field: AchieveField;
  parent: FieldDescriptor | null;
  owner: FieldDescriptor | null;
  depth: number;
  children: FieldDescriptor[];
  sections: SectionDescriptor[];
}

const VALIDATION_MASK_RE = /^\/([\s\S]*)\/([a-z]*)$/;
const TOKEN_RE = /\{([^{}]+)\}/g;
const ANSWERABLE_EXCLUDED = new Set(["html", "staticText", "line", "button", "subform", "autoLookup"]);

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "item"
  );
}

export function domIdFor(value: string): string {
  return `cf-${value.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "")}`;
}

export function parseBooleanProp(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value.trim().toLowerCase() === "true" || value.trim() === "1";
  return false;
}

function parseNonNegativeInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.floor(value);
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : undefined;
}

function stripTrailingZeroes(value: number): string {
  return Number.isInteger(value) ? String(value) : String(value).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

function formatPounds(value: number): string {
  return `£${value.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function toDateInputValue(value: unknown): string {
  const text = toComparableString(value).trim();
  if (!text) return "";
  const uk = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (uk) return `${uk[3]}-${uk[2]!.padStart(2, "0")}-${uk[1]!.padStart(2, "0")}`;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  return iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : "";
}

function toTimeInputValue(value: unknown): string {
  const text = toComparableString(value).trim();
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(text);
  if (!match) return "";
  return `${match[1]!.padStart(2, "0")}:${match[2]}${match[3] ? `:${match[3]}` : ""}`;
}

function isoDateFromDate(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function nowIso(now: Date): string {
  return `${isoDateFromDate(now)}T${String(now.getUTCHours()).padStart(2, "0")}:${String(now.getUTCMinutes()).padStart(2, "0")}:${String(now.getUTCSeconds()).padStart(2, "0")}`;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatTime(now: Date): string {
  return `${pad2(now.getUTCHours())}:${pad2(now.getUTCMinutes())}:${pad2(now.getUTCSeconds())}`;
}

function isEmptyValue(field: AchieveField, value: unknown): boolean {
  const singleCheckbox = isSingleCheckbox(field);
  if (singleCheckbox) return value !== true;
  if (Array.isArray(value)) return value.length === 0;
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  return false;
}

export function isSingleCheckbox(field: AchieveField): boolean {
  if (field.type !== "checkbox") return false;
  const choices = field.props.listOfValues;
  return Array.isArray(choices) && choices.length === 1;
}

export function getChoices(field: AchieveField, lookupChoices?: AchieveChoice[]): ChoiceView[] {
  const source = lookupChoices && lookupChoices.length > 0 ? lookupChoices : field.props.listOfValues;
  if (!Array.isArray(source)) return [];
  return source.map((choice) => ({
    label: toComparableString(choice.label ?? choice.value ?? ""),
    value: choice.value === null || choice.value === undefined ? "" : String(choice.value),
  }));
}

export function getFieldDataName(field: AchieveField): string {
  return (field.props.dataName || "").trim();
}

export function getFieldLabel(field: AchieveField): string {
  return (field.props.label || field.props.dataName || "Question").trim();
}

function getSectionTitle(section: AchieveSection): string {
  return section.name || "Section";
}

function placeholderMessage(
  template: string | null | undefined,
  fallback: string,
  replacements: Record<string, string | number | undefined>,
): string {
  let message = template && template.trim() ? template : fallback;
  for (const [key, value] of Object.entries(replacements)) {
    message = message.replaceAll(key, value === undefined ? "" : String(value));
  }
  return message;
}

function regexFromMask(mask: string): RegExp | null {
  const trimmed = mask.trim();
  const literal = VALIDATION_MASK_RE.exec(trimmed);
  try {
    if (literal) {
      const flags = literal[2]!.replace(/[gy]/g, "");
      return new RegExp(literal[1]!, flags);
    }
    return new RegExp(trimmed);
  } catch {
    return null;
  }
}

function canonicaliseChoiceValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

function emptyValueFor(field: AchieveField): unknown {
  switch (field.type) {
    case "checkbox":
      return isSingleCheckbox(field) ? false : [];
    case "select":
      return parseBooleanProp(field.props.allowMultiple) ? [] : "";
    case "upload":
      return [];
    case "text":
    case "textarea":
    case "richText":
    case "radio":
    case "date":
    case "datetime":
    case "time":
    case "number":
    case "autoLookup":
    case "mapSingle":
    case "mapMultiple":
      return "";
    default:
      return undefined;
  }
}

function normalizeFieldValue(field: AchieveField, value: unknown): unknown {
  switch (field.type) {
    case "checkbox":
      if (isSingleCheckbox(field)) return value === true || value === "true" || value === "on" || value === 1;
      if (Array.isArray(value)) return value.map(canonicaliseChoiceValue);
      if (value === null || value === undefined || value === "") return [];
      return [canonicaliseChoiceValue(value)];
    case "radio":
      return value === null || value === undefined ? "" : canonicaliseChoiceValue(value);
    case "select":
      if (parseBooleanProp(field.props.allowMultiple)) {
        if (Array.isArray(value)) return value.map(canonicaliseChoiceValue);
        return value === null || value === undefined || value === "" ? [] : [canonicaliseChoiceValue(value)];
      }
      return value === null || value === undefined ? "" : canonicaliseChoiceValue(value);
    case "number": {
      if (value === null || value === undefined || value === "") return "";
      if (typeof value === "number") return Number.isFinite(value) ? value : "";
      const parsed = Number(String(value).replace(/,/g, "").trim());
      return Number.isFinite(parsed) && /^[+-]?[\d,]*\.?\d+(?:[eE][+-]?\d+)?$/.test(String(value).trim()) ? parsed : value;
    }
    case "upload": {
      if (Array.isArray(value)) return value;
      if (value === null || value === undefined || value === "") return [];
      return [value];
    }
    case "subform":
      return undefined;
    default:
      return value;
  }
}

function valueForSummary(field: AchieveField, value: unknown, choices: ChoiceView[]): string {
  if (isEmptyValue(field, value)) return "Not answered";
  if (field.type === "checkbox" && isSingleCheckbox(field)) return value === true ? "Yes" : "No";
  if (Array.isArray(value)) {
    if (value.length > 0 && typeof value[0] === "object" && value[0] !== null && "name" in (value[0] as object)) {
      return value.map((file) => toComparableString((file as { name?: unknown }).name)).join(", ");
    }
    return value
      .map((item) => choices.find((choice) => choice.value === canonicaliseChoiceValue(item))?.label ?? toComparableString(item))
      .join(", ");
  }
  if (field.type === "radio" || field.type === "select") {
    return choices.find((choice) => choice.value === canonicaliseChoiceValue(value))?.label ?? toComparableString(value);
  }
  if (field.type === "number" && typeof value === "number") {
    const places = parseNonNegativeInt(field.props.decimalPlaces);
    let formatted = places !== undefined ? value.toFixed(places) : stripTrailingZeroes(value);
    if (field.props.prefix) formatted = `${field.props.prefix}${formatted}`;
    if (field.props.suffix) formatted = `${formatted}${field.props.suffix}`;
    return formatted;
  }
  return toComparableString(value);
}

/**
 * Build an ordered runtime snapshot from a definition tree and flat value map.
 * This is a convenience wrapper around {@link FormEngine}; interactive callers
 * should retain the engine instance.
 */
export function createFormSnapshot(tree: FormTree, options: EngineOptions = {}): FormSnapshot {
  return new FormEngine(tree, options).getSnapshot();
}

/**
 * Framework-neutral runtime for an AchieveForms definition.
 */
export class FormEngine {
  readonly tree: FormTree;
  readonly mode: RendererMode;

  private readonly options: EngineOptions;
  private readonly rootFields: FieldDescriptor[] = [];
  private readonly rootSections: SectionDescriptor[] = [];
  private readonly descriptorsByTemplate = new Map<string, FieldDescriptor>();
  private readonly sectionsByTemplate = new Map<string, SectionDescriptor>();
  private readonly allFields: FieldDescriptor[] = [];
  private readonly rootFieldsByName = new Map<string, FieldDescriptor>();
  private readonly values: ValueMap;
  private readonly initialValues: ValueMap;
  private readonly instances: Record<string, string[]> = {};
  private readonly touched = new Set<string>();
  private readonly lookupStates: Record<string, LookupState> = {};
  private readonly lookupSignatures = new Map<string, string>();
  private readonly expressionDefaultKeys = new Set<string>();
  private readonly diagnostics = new Map<string, EngineDiagnostic>();
  private instanceCounter = 0;
  private listeners = new Set<() => void>();
  private snapshot!: FormSnapshot;
  private version = 0;
  private submitAttempted = false;
  private validationActive = false;
  private destroyed = false;
  private now: Date;
  private readonly initialNow: Date;

  constructor(tree: FormTree, options: EngineOptions = {}) {
    this.tree = tree;
    this.options = options;
    this.mode = options.mode ?? "gds";
    this.now = this.parseNow(options.now);
    this.initialNow = new Date(this.now.getTime());
    this.values = { ...(options.initialValues ?? {}) };
    this.initialValues = { ...(options.initialValues ?? {}) };

    const root = tree.root;
    for (let sectionIndex = 0; sectionIndex < (root.sections ?? []).length; sectionIndex += 1) {
      const section = root.sections[sectionIndex]!;
      const sectionDescriptor = this.buildSectionDescriptor(
        section,
        `s${sectionIndex + 1}-${slugify(section.name)}`,
        null,
        0,
        [root.props?.id ?? "root"],
      );
      this.rootSections.push(sectionDescriptor);
      for (const field of sectionDescriptor.fields) this.rootFields.push(field);
    }
    for (const field of this.rootFields) {
      if (!this.rootFieldsByName.has(field.dataName)) this.rootFieldsByName.set(field.dataName, field);
    }

    this.prepareInstances();
    this.initializeScopeValues(this.rootSections, "", 0);
    this.refineExpressionDefaults(this.rootSections, "", 0);
    // Vendor `validateOnInit` does not mean "show errors on first paint": the
    // GDS renderer reveals errors on touch or submit. Hosts can still force
    // immediate error display through options.validateOnInit.
    this.validationActive = Boolean(options.validateOnInit);
    this.rebuild(false);
    this.triggerAutomaticLookups();
  }

  private parseNow(value: Date | string | undefined): Date {
    if (value instanceof Date) return new Date(value.getTime());
    if (typeof value === "string") {
      const parsed = new Date(value);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
    return new Date();
  }

  addDiagnostic(diagnostic: EngineDiagnostic): void {
    const key = `${diagnostic.code}|${diagnostic.fieldKey ?? ""}|${diagnostic.message}`;
    if (!this.diagnostics.has(key)) this.diagnostics.set(key, diagnostic);
  }

  private warnExpression(source: string, fieldKey?: string): void {
    const compiled = compileExpression(source);
    if (compiled.error) {
      this.addDiagnostic({
        code: "expression-error",
        message: compiled.error.message,
        fieldKey,
      });
    }
  }

  private buildSectionDescriptor(
    section: AchieveSection,
    keySuffix: string,
    owner: FieldDescriptor | null,
    depth: number,
    formChain: string[],
  ): SectionDescriptor {
    const key = owner ? `${owner.key}/${keySuffix}` : keySuffix;
    const descriptor: SectionDescriptor = { key, section, fields: [], owner };
    this.sectionsByTemplate.set(key, descriptor);
    const fields = Array.isArray(section.fields) ? section.fields : [];
    for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex += 1) {
      const field = fields[fieldIndex]!;
      const dataName = getFieldDataName(field) || `field${fieldIndex + 1}`;
      const fieldKey = owner ? `${owner.key}/${dataName}` : dataName;
      const fieldDescriptor: FieldDescriptor = {
        key: fieldKey,
        dataName,
        field,
        parent: owner,
        owner,
        depth,
        children: [],
        sections: [],
      };
      descriptor.fields.push(fieldDescriptor);
      this.allFields.push(fieldDescriptor);
      this.descriptorsByTemplate.set(fieldKey, fieldDescriptor);
      if (field.type === "subform") {
        const formId = String(field.props.formId ?? "").trim();
        const subform = formId ? this.tree.subforms?.[formId] : undefined;
        if (!subform) {
          this.addDiagnostic({
            code: "missing-subform",
            fieldKey,
            message: `Subform ${formId || "(no form id)"} for "${getFieldLabel(field)}" is not available.`,
          });
          continue;
        }
        if (formChain.includes(formId) || depth >= 12) {
          this.addDiagnostic({
            code: "subform-cycle",
            fieldKey,
            message: `Subform ${formId} forms a cycle or exceeds the nesting limit.`,
          });
          continue;
        }
        const nextChain = [...formChain, formId];
        for (let subIndex = 0; subIndex < (subform.sections ?? []).length; subIndex += 1) {
          const subSection = subform.sections[subIndex]!;
          const subDescriptor = this.buildSectionDescriptor(
            subSection,
            `s${subIndex + 1}-${slugify(subSection.name)}`,
            fieldDescriptor,
            depth + 1,
            nextChain,
          );
          fieldDescriptor.sections.push(subDescriptor);
          fieldDescriptor.children.push(...subDescriptor.fields);
        }
      }
      if (field.type !== "subform" && !KNOWN_FIELD_TYPES.has(field.type)) {
        this.addDiagnostic({
          code: "unsupported-field",
          fieldKey,
          message: `Field type "${field.type}" has no native GDS renderer; it will render as an unsupported field.`,
        });
      }
    }
    return descriptor;
  }

  private isRepeatable(descriptor: FieldDescriptor): boolean {
    return descriptor.field.type === "subform" && parseBooleanProp(descriptor.field.props.repeatable);
  }

  private minRepeats(descriptor: FieldDescriptor): number {
    if (!this.isRepeatable(descriptor)) return 1;
    const explicit = parseNonNegativeInt(descriptor.field.props.minimumRepeats);
    if (explicit !== undefined) return explicit;
    return parseBooleanProp(descriptor.field.props.mandatory) ? 1 : 0;
  }

  private maxRepeats(descriptor: FieldDescriptor): number {
    if (!this.isRepeatable(descriptor)) return 1;
    return parseNonNegativeInt(descriptor.field.props.maximumRepeats) ?? Number.POSITIVE_INFINITY;
  }

  private newInstanceId(): string {
    this.instanceCounter += 1;
    return String(this.instanceCounter);
  }

  private subformScope(descriptor: FieldDescriptor, parentScope: string, instanceId: string): string {
    const key = this.runtimeKey(descriptor, parentScope);
    return this.isRepeatable(descriptor) ? `${key}#${instanceId}` : key;
  }

  /** Extract repeatable instance ids present in initialValues for any subform. */
  private prepareInstances(): void {
    for (const descriptor of this.allFields) {
      if (descriptor.field.type !== "subform" || !this.isRepeatable(descriptor)) continue;
      const ids = new Set<string>();
      // Scan initial value keys for `<runtimeKey>#<id>/...`.
      const keys = Object.keys(this.initialValues);
      for (const key of keys) {
        // The runtime key has `#id` immediately after the subform's dataName.
        const marker = `${descriptor.key}#`;
        // Runtime keys inside repeatable ancestors include #ids, which do not
        // appear in template keys. Check both direct and instance-bearing keys.
        if (key === descriptor.key || key.startsWith(`${descriptor.key}/`) || key.startsWith(marker)) {
          const rest = key.slice(descriptor.key.length);
          const match = /^#([^/]+)/.exec(rest);
          if (match) ids.add(match[1]!);
        } else if (descriptor.parent && descriptor.parent.key !== descriptor.key) {
          const idx = key.indexOf(`/${descriptor.dataName}#`);
          const parentPart = descriptor.parent.key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const pattern = new RegExp(`(?:^|/)${parentPart}(?:#[^/]+)?/${descriptor.dataName}#([^/]+)`);
          const match = pattern.exec(key);
          if (match) ids.add(match[1]!);
          void parentPart;
        }
      }
      const existing = this.instances[descriptor.key] ?? [];
      existing.push(...ids);
      this.instances[descriptor.key] = [...new Set(existing)];
    }
    // Initialise runtime paths recursively so nested repeatables discovered from
    // initial values get their instance lists too.
    const seed = (
      sections: SectionDescriptor[],
      scope: string,
      parentRepeatableTemplate: string | null,
    ): void => {
      void parentRepeatableTemplate;
      for (const section of sections) {
        for (const field of section.fields) {
          if (field.field.type !== "subform") continue;
          const runtimeKey = this.runtimeKey(field, scope);
          if (this.isRepeatable(field)) {
            const ids = new Set<string>(this.instances[runtimeKey] ?? this.instances[field.key] ?? []);
            const preferredOrder: string[] = [];
            for (const key of Object.keys(this.initialValues)) {
              const idx = key.indexOf(`${field.dataName}#`);
              if (idx >= 0 && (idx === 0 || key[idx - 1] === "/")) {
                const match = /^#([^/]+)/.exec(key.slice(idx + field.dataName.length));
                if (match) preferredOrder.push(match[1]!);
              }
            }
            for (const id of preferredOrder) ids.add(id);
            const min = this.minRepeats(field);
            while (ids.size < min) ids.add(this.newInstanceId());
            this.instances[runtimeKey] = [...ids];
            for (const id of this.instances[runtimeKey]!) {
              seed(field.sections, `${runtimeKey}#${id}`, field.key);
            }
          } else {
            seed(field.sections, runtimeKey, field.key);
          }
        }
      }
    };
    seed(this.rootSections, "", null);
  }

  private runtimeKey(descriptor: FieldDescriptor, scope: string): string {
    return scope ? `${scope}/${descriptor.dataName}` : descriptor.dataName;
  }

  private initialValueFor(key: string): { has: boolean; value: unknown } {
    if (Object.prototype.hasOwnProperty.call(this.values, key)) {
      return { has: true, value: this.values[key] };
    }
    return { has: false, value: undefined };
  }

  private initializeScopeValues(sections: SectionDescriptor[], scope: string, depth: number): void {
    if (depth > 12) return;
    for (const section of sections) {
      for (const descriptor of section.fields) {
        const key = this.runtimeKey(descriptor, scope);
        if (descriptor.field.type === "subform") {
          if (!this.tree.subforms?.[descriptor.field.props.formId ?? ""] && !descriptor.sections.length) continue;
          if (this.isRepeatable(descriptor)) {
            const ids = this.instances[key] ?? [];
            const min = this.minRepeats(descriptor);
            while (ids.length < min) ids.push(this.newInstanceId());
            this.instances[key] = ids;
            for (const id of ids) {
              this.initializeScopeValues(descriptor.sections, `${key}#${id}`, depth + 1);
            }
          } else {
            this.initializeScopeValues(descriptor.sections, key, depth + 1);
          }
          continue;
        }
        const initial = this.initialValueFor(key);
        if (initial.has) {
          this.values[key] = normalizeFieldValue(descriptor.field, initial.value);
        } else {
          const defaultValue = this.computeDefaultValue(descriptor, scope, key);
          if (defaultValue !== undefined) this.values[key] = defaultValue;
          else {
            const emptyValue = emptyValueFor(descriptor.field);
            if (emptyValue !== undefined) this.values[key] = emptyValue;
          }
        }
      }
    }
  }

  /**
   * Expression defaults are evaluated once all literal defaults exist, then
   * recomputed for a few rounds so defaults that reference other expression
   * defaults (for example `{first} + ' ' + {last}`) settle regardless of field
   * order.
   */
  private refineExpressionDefaults(sections: SectionDescriptor[], scope: string, depth: number): void {
    if (depth > 12) return;
    for (let round = 0; round < 4; round += 1) {
      let changed = false;
      const visit = (list: SectionDescriptor[], currentScope: string, currentDepth: number): void => {
        if (currentDepth > 12) return;
        for (const section of list) {
          for (const descriptor of section.fields) {
            const key = this.runtimeKey(descriptor, currentScope);
            if (descriptor.field.type === "subform") {
              if (this.isRepeatable(descriptor)) {
                for (const id of this.instances[key] ?? []) visit(descriptor.sections, `${key}#${id}`, currentDepth + 1);
              } else {
                visit(descriptor.sections, key, currentDepth + 1);
              }
              continue;
            }
            if (!this.expressionDefaultKeys.has(key)) continue;
            const next = this.computeDefaultValue(descriptor, currentScope, key);
            const nextValue = next === undefined ? emptyValueFor(descriptor.field) : next;
            if (JSON.stringify(nextValue) !== JSON.stringify(this.values[key])) {
              this.values[key] = nextValue;
              changed = true;
            }
          }
        }
      };
      visit(sections, scope, depth);
      if (!changed) break;
    }
  }

  private expressionContext(scope: string): ExpressionContext {
    return {
      resolveToken: (path) => this.resolveToken(path, scope),
      now: this.now,
      functions: {
        now: () => this.now.toISOString(),
        today: () => isoDateFromDate(this.now),
      },
    };
  }

  private evaluate(expression: string | null | undefined, scope: string, fallback = true): boolean {
    if (typeof expression !== "string" || expression.trim() === "") return fallback;
    const result = evaluateCondition(expression, this.expressionContext(scope), fallback);
    return result;
  }

  private looksLikeExpression(source: string): boolean {
    if (source.includes("{")) return true;
    if (/^\s*(?:if|count|dayname|startswith|endswith|trim|upperstr|lowerstr|replaceall|replace|concat|sum|round|floor|ceil|abs|min|max|length|dateformat|datediff|substr|substring)\s*\(/i.test(source)) {
      return true;
    }
    return false;
  }

  private computeDefaultValue(descriptor: FieldDescriptor, scope: string, key: string): unknown {
    void key;
    const field = descriptor.field;
    const props = field.props;
    if (field.type === "subform") return undefined;
    if (field.type === "html" || field.type === "staticText" || field.type === "line" || field.type === "button") {
      return undefined;
    }
    const defaultType = (props.defaultType || "").trim().toLowerCase();
    let rawValue: unknown;
    let expressionSource: string | null = null;
    let malformedExpression = false;

    if (defaultType === "today") {
      rawValue = isoDateFromDate(this.now);
    } else if (defaultType === "text") {
      const preferred = typeof props.defaultValueText === "string" && props.defaultValueText.trim() !== ""
        ? props.defaultValueText
        : typeof props.defaultValue === "string"
          ? props.defaultValue
          : null;
      if (preferred !== null) {
        if (this.looksLikeExpression(preferred)) expressionSource = preferred;
        else rawValue = preferred;
      }
    } else if (defaultType === "specific") {
      rawValue = props.defaultValue ?? "";
    } else {
      const textDefault = typeof props.defaultValueText === "string" && props.defaultValueText.trim() !== "" ? props.defaultValueText : null;
      const valueDefault = props.defaultValue;
      if (typeof valueDefault === "string" && this.looksLikeExpression(valueDefault)) {
        expressionSource = valueDefault;
      } else if (textDefault && (valueDefault === null || valueDefault === undefined || valueDefault === "")) {
        if (this.looksLikeExpression(textDefault)) expressionSource = textDefault;
        else rawValue = textDefault;
      } else {
        rawValue = valueDefault;
      }
    }

    if (expressionSource !== null) {
      const compiled = compileExpression(expressionSource);
      if (compiled.ast) {
        // A bare token, literal or call expression is intended as an expression
        // for defaultValueText; for defaultValue we only use expressions that
        // contain tokens or function calls.
        const isPlainTextDefault =
          !props.defaultValueText && defaultType !== "text" && compiled.tokens.length === 0 && compiled.functions.length === 0;
        if (isPlainTextDefault) {
          rawValue = expressionSource;
        } else {
          this.expressionDefaultKeys.add(key);
          try {
            rawValue = evaluateNode(compiled.ast, this.expressionContext(scope));
          } catch (error) {
            this.addDiagnostic({
              code: "default-error",
              fieldKey: descriptor.key,
              message: `Default value expression "${expressionSource}" failed: ${error instanceof Error ? error.message : String(error)}`,
            });
            rawValue = props.defaultValue ?? "";
          }
        }
      } else if (defaultType === "text" && !expressionSource.includes("{")) {
        rawValue = expressionSource;
      } else {
        if (compiled.error) {
          this.addDiagnostic({
            code: "expression-error",
            fieldKey: descriptor.key,
            message: `Default value: ${compiled.error.message}`,
          });
        }
        rawValue = expressionSource;
        malformedExpression = true;
      }
    }

    if (rawValue === undefined || rawValue === null) {
      if (field.type === "checkbox" && !isSingleCheckbox(field)) return [];
      return undefined;
    }
    if (Array.isArray(rawValue)) {
      return normalizeFieldValue(field, [...rawValue]);
    }
    if (typeof rawValue === "string" && rawValue.includes("{") && defaultType !== "specific" && !malformedExpression) {
      rawValue = interpolateString(rawValue, (path) => this.resolveToken(path, scope));
    }
    const normalised = normalizeFieldValue(field, rawValue);
    if (field.type === "checkbox" && !isSingleCheckbox(field) && !Array.isArray(normalised)) {
      return normalised === "" || normalised === false ? [] : [canonicaliseChoiceValue(normalised)];
    }
    return normalised;
  }

  // ---------------------------------------------------------------------------
  // Token resolution
  // ---------------------------------------------------------------------------

  tokens(): Record<string, unknown> {
    const base: Record<string, unknown> = {
      product1: "self",
      product: "crownforms",
      form_name: this.tree.root.formName,
      form_id: this.tree.root.props?.id ?? "",
      today: isoDateFromDate(this.now),
      current_date: isoDateFromDate(this.now),
      current_time: formatTime(this.now),
    };
    return { ...base, ...(this.options.tokens ?? {}) };
  }

  private resolveSubformValue(descriptor: FieldDescriptor, parentScope: string): unknown {
    const runtimeKey = this.runtimeKey(descriptor, parentScope);
    if (this.isRepeatable(descriptor)) {
      const ids = this.instances[runtimeKey] ?? [];
      return ids.map((id) => this.buildRowObject(descriptor, `${runtimeKey}#${id}`));
    }
    return this.buildRowObject(descriptor, runtimeKey);
  }

  private buildRowObject(descriptor: FieldDescriptor, scope: string): Record<string, unknown> {
    const row: Record<string, unknown> = {};
    for (const child of descriptor.children) {
      const key = this.runtimeKey(child, scope);
      if (child.field.type === "subform") {
        row[child.dataName] = this.resolveSubformValue(child, scope);
      } else {
        row[child.dataName] = this.values[key] ?? "";
      }
    }
    return row;
  }

  private firstInstanceKey(descriptor: FieldDescriptor, parentScope: string): string | null {
    const key = this.runtimeKey(descriptor, parentScope);
    if (!this.isRepeatable(descriptor)) return key;
    const ids = this.instances[key] ?? [];
    return ids.length > 0 ? `${key}#${ids[0]}` : null;
  }

  private resolveRuntimePath(
    descriptor: FieldDescriptor,
    scope: string,
    segments: string[],
  ): { found: boolean; value: unknown; key?: string; finalDescriptor?: FieldDescriptor } {
    let currentDescriptor = descriptor;
    let currentKey = this.runtimeKey(descriptor, scope);
    let isSubformLeaf = descriptor.field.type === "subform";
    // When descending into a repeatable subform, tokens address its first
    // instance (e.g. `{items/name}` resolves the first item's name).
    if (isSubformLeaf && segments.length > 0 && this.isRepeatable(currentDescriptor)) {
      const ids = this.instances[currentKey] ?? [];
      if (ids.length === 0) return { found: true, value: [], key: currentKey, finalDescriptor: currentDescriptor };
      currentKey = `${currentKey}#${ids[0]}`;
    }
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]!;
      if (!isSubformLeaf) return { found: false, value: undefined };
      const child = currentDescriptor.children.find((candidate) => candidate.dataName === segment && candidate.parent === currentDescriptor);
      if (!child) return { found: false, value: undefined };
      currentKey = `${currentKey}/${segment}`;
      currentDescriptor = child;
      isSubformLeaf = child.field.type === "subform";
      if (child.field.type === "subform" && this.isRepeatable(child) && index < segments.length - 1) {
        const ids = this.instances[currentKey] ?? [];
        if (ids.length === 0) {
          return { found: true, value: [], key: currentKey, finalDescriptor: child };
        }
        currentKey = `${currentKey}#${ids[0]}`;
      }
    }
    if (isSubformLeaf) {
      // The token refers to a subform value. Build a row (or an array of rows)
      // from the resolved runtime key.
      if (this.isRepeatable(currentDescriptor)) {
        const ids = this.instances[currentKey] ?? [];
        return {
          found: true,
          value: ids.map((id) => this.buildRowObject(currentDescriptor, `${currentKey}#${id}`)),
          key: currentKey,
          finalDescriptor: currentDescriptor,
        };
      }
      return {
        found: true,
        value: this.buildRowObject(currentDescriptor, currentKey),
        key: currentKey,
        finalDescriptor: currentDescriptor,
      };
    }
    return { found: true, value: this.values[currentKey], key: currentKey, finalDescriptor: currentDescriptor };
  }

  private resolveRelativePath(scope: string, path: string): { found: boolean; value: unknown; descriptor?: FieldDescriptor; key?: string } {
    if (!scope) return { found: false, value: undefined };
    const segments = path.split("/");
    let currentScope = scope;
    let currentDescriptor: FieldDescriptor | undefined;
    let currentKey = "";
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]!;
      if (index === 0) {
        // Find the field within the subform that owns this scope.
        const ownerDesc = this.descriptorOwningScope(currentScope);
        if (!ownerDesc) return { found: false, value: undefined };
        currentDescriptor = ownerDesc.children.find((candidate) => candidate.dataName === segment && candidate.parent === ownerDesc);
        if (!currentDescriptor) return { found: false, value: undefined };
        currentKey = `${currentScope}/${segment}`;
      } else {
        if (!currentDescriptor || currentDescriptor.field.type !== "subform") return { found: false, value: undefined };
        const child = currentDescriptor.children.find((candidate) => candidate.dataName === segment && candidate.parent === currentDescriptor);
        if (!child) return { found: false, value: undefined };
        currentDescriptor = child;
        currentKey = `${currentKey}/${segment}`;
      }
      if (currentDescriptor.field.type === "subform" && this.isRepeatable(currentDescriptor)) {
        const ids = this.instances[currentKey] ?? [];
        if (indicesRemain(segments, index)) {
          if (ids.length === 0) return { found: false, value: undefined };
          currentKey = `${currentKey}#${ids[0]}`;
          currentScope = currentKey;
        }
      } else if (currentDescriptor.field.type === "subform") {
        currentScope = currentKey;
      }
    }
    if (!currentDescriptor) return { found: false, value: undefined };
    if (currentDescriptor.field.type === "subform") {
      return { found: true, value: this.resolveSubformValue(currentDescriptor, currentScope), descriptor: currentDescriptor, key: currentKey };
    }
    void currentScope;
    return { found: true, value: this.values[currentKey], descriptor: currentDescriptor, key: currentKey };
  }

  /** Find the subform descriptor whose instance(s) use `scope`. */
  private descriptorOwningScope(scope: string): FieldDescriptor | undefined {
    // Template key of the owning subform is the scope with #ids removed.
    const template = scope.replace(/#[^/]+/g, "");
    const descriptor = this.descriptorsByTemplate.get(template);
    return descriptor?.field.type === "subform" ? descriptor : undefined;
  }

  private findRootField(path: string): FieldDescriptor | undefined {
    const first = path.split("/")[0] ?? "";
    return this.rootFieldsByName.get(first);
  }

  private applyTokenModifier(
    value: unknown,
    modifier: string | null,
    descriptor?: FieldDescriptor,
    resolvedKey?: string,
    scope?: string,
  ): unknown {
    if (!modifier) return value;
    const lower = modifier.toLowerCase();
    if (lower === "value" || lower === "select") return value;
    if (lower === "display" || lower === "label") {
      if (lower === "label" && (value === undefined || value === null || value === "")) {
        return descriptor ? interpolateString(getFieldLabel(descriptor.field), (p) => this.resolveToken(p, scope ?? "")) : "";
      }
      if (!descriptor) return toComparableString(value);
      const lookupChoices = resolvedKey ? this.lookupStates[resolvedKey]?.choices : undefined;
      const choices = getChoices(descriptor.field, lookupChoices);
      if (choices.length === 0) return toComparableString(value);
      const toLabel = (item: unknown) => choices.find((choice) => choice.value === canonicaliseChoiceValue(item))?.label ?? toComparableString(item);
      if (Array.isArray(value)) return value.map(toLabel).join(", ");
      if (value === "" || value === null || value === undefined) return "";
      return toLabel(value);
    }
    if (resolvedKey) {
      const derived = this.values[`${resolvedKey}:${modifier}`];
      if (derived !== undefined) return derived;
    }
    return value;
  }

  resolveToken(path: string, scope = ""): unknown {
    let cleaned = path.trim();
    if (cleaned.startsWith("#")) cleaned = cleaned.slice(1);
    if (!cleaned) return "";

    // Query-string tokens.
    const queryMatch = /^querystring:(.+)$/i.exec(cleaned);
    if (queryMatch) return this.options.query?.[queryMatch[1]!] ?? "";

    const colon = cleaned.indexOf(":");
    const base = colon >= 0 ? cleaned.slice(0, colon).trim() : cleaned;
    const modifier = colon >= 0 ? cleaned.slice(colon + 1).trim() : null;

    // Built-in time tokens always win over field lookups.
    const builtin = this.tokens();
    if (!this.findRootField(base.split("/")[0] ?? "") && Object.prototype.hasOwnProperty.call(builtin, base)) {
      return this.applyTokenModifier(builtin[base], modifier);
    }
    if ((base === "today" || base === "current_time" || base === "current_date") && !this.findRootField(base)) {
      return this.applyTokenModifier(builtin[base], modifier);
    }

    // 1. Relative resolution inside the current subform scope.
    const relative = this.resolveRelativePath(scope, base);
    if (relative.found) {
      return this.applyTokenModifier(relative.value, modifier, relative.descriptor, relative.key, scope);
    }

    // 2. Root-level field or subform path.
    const segments = base.split("/");
    const rootDescriptor = this.findRootField(base);
    if (rootDescriptor) {
      const resolved = this.resolveRuntimePath(rootDescriptor, "", segments.slice(1));
      if (resolved.found) {
        return this.applyTokenModifier(resolved.value, modifier, resolved.finalDescriptor, resolved.key, "");
      }
    }

    // 3. Extra tokens supplied by the host.
    if (Object.prototype.hasOwnProperty.call(builtin, base)) {
      return this.applyTokenModifier(builtin[base], modifier);
    }

    // 4. Derived/map tokens stored directly, e.g. `address:lat`.
    if (modifier) {
      const direct = this.values[`${base}:${modifier}`];
      if (direct !== undefined) return direct;
    }
    return "";
  }

  // ---------------------------------------------------------------------------
  // Public state API
  // ---------------------------------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): FormSnapshot => this.snapshot;

  private notify(): void {
    for (const listener of this.listeners) listener();
    this.options.onChange?.(this.snapshot);
  }

  getValue(key: string): unknown {
    return this.values[key];
  }

  allValues(): ValueMap {
    return { ...this.values };
  }

  setValue(key: string, value: unknown, options: { touch?: boolean } = {}): void {
    const descriptor = this.allFields.find((candidate) => candidate.key === key);
    const normalised = descriptor ? normalizeFieldValue(descriptor.field, value) : value;
    if (JSON.stringify(this.values[key]) === JSON.stringify(normalised)) {
      if (options.touch) this.touched.add(key);
      return;
    }
    this.values[key] = normalised;
    if (options.touch) this.touched.add(key);
    // Lookup values that depend on inputs should refresh when inputs change.
    this.invalidateDependentLookups(key);
    this.rebuild(true);
  }

  /** Update a value without marking the field as touched (used by host integrations). */
  setValueSilently(key: string, value: unknown): void {
    const descriptor = this.allFields.find((candidate) => candidate.key === key);
    this.values[key] = descriptor ? normalizeFieldValue(descriptor.field, value) : value;
    this.invalidateDependentLookups(key);
    this.rebuild(true);
  }

  touch(key: string): void {
    if (this.touched.has(key)) return;
    this.touched.add(key);
    this.rebuild(false);
  }

  reset(initialValues?: ValueMap): void {
    for (const key of Object.keys(this.values)) delete this.values[key];
    Object.assign(this.values, initialValues ?? this.initialValues);
    this.expressionDefaultKeys.clear();
    this.submitAttempted = false;
    this.validationActive = false;
    this.submissionOverride = { status: "idle" };
    this.touched.clear();
    for (const key of Object.keys(this.instances)) delete this.instances[key];
    for (const key of Object.keys(this.lookupStates)) delete this.lookupStates[key];
    this.lookupSignatures.clear();
    this.diagnostics.clear();
    this.instanceCounter = 0;
    this.now = new Date(this.initialNow.getTime());
    this.prepareInstances();
    this.initializeScopeValues(this.rootSections, "", 0);
    this.refineExpressionDefaults(this.rootSections, "", 0);
    this.rebuild(false);
    this.triggerAutomaticLookups();
  }

  // ---------------------------------------------------------------------------
  // Repeatable subforms
  // ---------------------------------------------------------------------------

  private descriptorForRuntimeKey(key: string): FieldDescriptor | undefined {
    // Repeatable subform runtime keys are `.../name#id`; their descriptor key
    // is the same without `#id`.
    const templateKey = key.replace(/#[^/]+/g, "");
    const descriptor = this.descriptorsByTemplate.get(templateKey);
    if (descriptor) return descriptor;
    // A runtime key may include a repeatable ancestor and a non-subform child.
    // Resolve the nearest ancestor subform by trimming trailing segments.
    const segments = templateKey.split("/");
    while (segments.length > 0) {
      const candidate = this.descriptorsByTemplate.get(segments.join("/"));
      if (candidate?.field.type === "subform") return candidate;
      segments.pop();
    }
    return undefined;
  }

  canAddInstance(key: string): boolean {
    const descriptor = this.descriptorForRuntimeKey(key);
    if (!descriptor || !this.isRepeatable(descriptor)) return false;
    if (parseBooleanProp(descriptor.field.props.disableAdd)) return false;
    const ids = this.instances[key] ?? [];
    return ids.length < this.maxRepeats(descriptor);
  }

  canRemoveInstance(key: string): boolean {
    const descriptor = this.descriptorForRuntimeKey(key);
    if (!descriptor || !this.isRepeatable(descriptor)) return false;
    if (parseBooleanProp(descriptor.field.props.disableDelete)) return false;
    const ids = this.instances[key] ?? [];
    return ids.length > this.minRepeats(descriptor);
  }

  addInstance(key: string): string | null {
    if (!this.canAddInstance(key)) return null;
    const descriptor = this.descriptorForRuntimeKey(key);
    if (!descriptor) return null;
    const id = this.newInstanceId();
    const ids = this.instances[key] ?? (this.instances[key] = []);
    ids.push(id);
    const scope = `${key}#${id}`;
    this.initializeScopeValues(descriptor.sections, scope, descriptor.depth + 1);
    this.refineExpressionDefaults(descriptor.sections, scope, descriptor.depth + 1);
    this.touched.add(key);
    this.touched.add(scope);
    this.rebuild(true);
    return id;
  }

  removeInstance(key: string, id: string): boolean {
    if (!this.canRemoveInstance(key)) return false;
    const ids = this.instances[key];
    if (!ids || !ids.includes(id)) return false;
    const scope = `${key}#${id}`;
    this.instances[key] = ids.filter((candidate) => candidate !== id);
    this.deleteScopeValues(scope);
    this.touched.add(key);
    this.rebuild(true);
    return true;
  }

  private deleteScopeValues(scope: string): void {
    const prefix = `${scope}/`;
    const hashPrefix = `${scope}#`;
    for (const key of Object.keys(this.values)) {
      if (key === scope || key.startsWith(prefix) || key.startsWith(hashPrefix)) delete this.values[key];
    }
    for (const key of Object.keys(this.instances)) {
      if (key === scope || key.startsWith(prefix) || key.startsWith(hashPrefix)) delete this.instances[key];
    }
    for (const key of Object.keys(this.lookupStates)) {
      if (key === scope || key.startsWith(prefix) || key.startsWith(hashPrefix)) delete this.lookupStates[key];
    }
    for (const key of [...this.touched]) {
      if (key === scope || key.startsWith(prefix) || key.startsWith(hashPrefix)) this.touched.delete(key);
    }
  }

  // ---------------------------------------------------------------------------
  // Lookups
  // ---------------------------------------------------------------------------

  private invalidateDependentLookups(changedKey: string): void {
    if (!this.options.lookupAdapter) return;
    for (const descriptor of this.allFields) {
      if (descriptor.field.type !== "subform" && descriptor.field.props.lookup) {
        const condition = (descriptor.field.props.lookupCondition || "").toLowerCase();
        if (condition === "once" || condition === "onbutton") continue;
        // Clear signatures so candidates are re-evaluated after rebuild.
        for (const key of [...this.lookupSignatures.keys()]) {
          if (key === changedKey || key.startsWith(`${changedKey}#`) || key.includes(descriptor.dataName)) {
            this.lookupSignatures.delete(key);
          }
        }
      }
    }
  }

  private lookupSignature(view: FieldView): string {
    const parts: unknown[] = [];
    if (typeof view.value === "string" || typeof view.value === "number") parts.push(view.value);
    const condition = view.props.displayCondition || "";
    for (const match of condition.matchAll(TOKEN_RE)) parts.push(this.resolveToken(match[1]!, view.key.split("/").slice(0, -1).join("/")));
    const tokens = view.props.lookupDependencies ?? view.props.conditionInputs ?? null;
    if (tokens) parts.push(JSON.stringify(tokens));
    return JSON.stringify(parts);
  }

  private triggerAutomaticLookups(): void {
    if (!this.options.lookupAdapter || this.destroyed) return;
    const adapter = this.options.lookupAdapter;
    const candidates: Array<{ view: FieldView; scope: string }> = [];
    const collect = (sections: SectionView[], scope: string): void => {
      for (const section of sections) {
        if (!section.visible) continue;
        for (const field of section.fields) {
          if (!field.visible) continue;
          if (field.type === "subform" && field.instances) {
            for (const instance of field.instances) collect(instance.sections, instance.scope);
            continue;
          }
          if (field.props.lookup) candidates.push({ view: field, scope });
        }
      }
    };
    collect(this.snapshot.sections, "");
    for (const { view, scope } of candidates) {
      const lookupId = toComparableString(view.props.lookup).trim();
      if (!lookupId) continue;
      const trigger = (view.props.lookupCondition || "").trim().toLowerCase();
      if (trigger === "onbutton") continue;
      const existing = this.lookupStates[view.key];
      const signature = this.lookupSignature(view);
      const previousSignature = this.lookupSignatures.get(view.key);
      const shouldConsult =
        (view.type === "autoLookup" || view.props.listSource === "lookup" || view.type === "radio" || view.type === "checkbox" || view.type === "select") &&
        (trigger !== "oninputchange" || view.type === "autoLookup");
      const needsLookup = !existing || (existing.status === "idle" && previousSignature !== signature);
      const retryOnChange = previousSignature !== undefined && previousSignature !== signature && trigger !== "once" && trigger !== "onbutton";
      if (!shouldConsult || (!needsLookup && !retryOnChange)) continue;
      if (existing && existing.status === "loading") continue;
      this.lookupSignatures.set(view.key, signature);
      this.lookupStates[view.key] = { status: "loading", choices: existing?.choices ?? [] };
      void adapter
        .lookup({
          lookupId,
          fieldKey: view.key,
          templateKey: view.templateKey,
          fieldType: view.type,
          value: view.value,
          values: this.allValues(),
          resolveToken: (path) => this.resolveToken(path, scope),
        })
        .then((choices) => {
          this.lookupStates[view.key] = {
            status: "loaded",
            choices: Array.isArray(choices) ? choices : [],
          };
          this.rebuild(true);
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          this.lookupStates[view.key] = { status: "error", choices: existing?.choices ?? [], error: message };
          this.addDiagnostic({ code: "lookup-error", fieldKey: view.key, message: `Lookup "${lookupId}" failed: ${message}` });
          this.rebuild(false);
        });
    }
  }

  /** Manually run the lookup attached to a field (button/lookup trigger). */
  async runLookup(fieldKey: string): Promise<boolean> {
    if (!this.options.lookupAdapter) return false;
    const descriptor = this.allFields.find((candidate) => candidate.key === fieldKey);
    if (!descriptor || !descriptor.field.props.lookup) return false;
    const view = this.findFieldView(fieldKey);
    const scope = this.scopeForRuntimeKey(fieldKey);
    if (!view) return false;
    const existing = this.lookupStates[fieldKey];
    if (existing?.status === "loading") return false;
    this.lookupSignatures.set(fieldKey, this.lookupSignature(view));
    this.lookupStates[fieldKey] = { status: "loading", choices: existing?.choices ?? [] };
    this.rebuild(false);
    try {
      const choices = await this.options.lookupAdapter.lookup({
        lookupId: toComparableString(descriptor.field.props.lookup),
        fieldKey,
        templateKey: descriptor.key,
        fieldType: descriptor.field.type,
        value: this.values[fieldKey],
        values: this.allValues(),
        resolveToken: (path) => this.resolveToken(path, scope),
      });
      this.lookupStates[fieldKey] = { status: "loaded", choices: choices ?? [] };
      this.rebuild(false);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.lookupStates[fieldKey] = { status: "error", choices: existing?.choices ?? [], error: message };
      this.addDiagnostic({ code: "lookup-error", fieldKey, message: `Lookup "${descriptor.field.props.lookup}" failed: ${message}` });
      this.rebuild(false);
      return false;
    }
  }

  private scopeForRuntimeKey(key: string): string {
    const index = key.lastIndexOf("/");
    return index < 0 ? "" : key.slice(0, index);
  }

  private findFieldView(key: string, sections: SectionView[] = this.snapshot.sections): FieldView | undefined {
    for (const section of sections) {
      for (const field of section.fields) {
        if (field.key === key) return field;
        if (field.instances) {
          for (const instance of field.instances) {
            const found = this.findFieldView(key, instance.sections);
            if (found) return found;
          }
        }
      }
    }
    return undefined;
  }

  // ---------------------------------------------------------------------------
  // Snapshot generation
  // ---------------------------------------------------------------------------

  private rebuild(runLookups: boolean): void {
    if (this.destroyed) return;
    const errors: Record<string, string> = {};
    const errorList: ValidationError[] = [];
    const summaryCandidates: Array<
      SummaryItem & { explicit: boolean; answerable: boolean; required: boolean; answered: boolean }
    > = [];
    const diagnostics = [...this.diagnostics.values()];

    const buildSections = (
      sections: SectionDescriptor[],
      scope: string,
      topSectionKey: string | null,
      depth: number,
      parentVisible: boolean,
      ancestorLabelPrefix: string,
    ): SectionView[] =>
      sections.map((sectionDescriptor) => {
        const sectionKey = scope ? `${scope}::${sectionDescriptor.key}` : sectionDescriptor.key;
        const errorDomId = `${domIdFor(sectionKey)}-section-error`;
        let visible = parentVisible;
        if (visible) {
          visible = !parseBooleanProp(sectionDescriptor.section.props?.hidden) && this.evaluate(sectionDescriptor.section.props?.displayCondition, scope, true);
        }
        const topKey = topSectionKey ?? sectionKey;
        const fields = sectionDescriptor.fields.map((fieldDescriptor) =>
          buildField(fieldDescriptor, scope, visible, sectionKey, topKey, depth, ancestorLabelPrefix),
        );
        let error: string | undefined;
        const sectionValidation = sectionDescriptor.section.props?.validation;
        if (visible && typeof sectionValidation === "string" && sectionValidation.trim() !== "") {
          const showSectionError =
            this.validationActive || this.submitAttempted || this.touched.has(sectionKey) || this.touched.has(sectionDescriptor.key);
          if (showSectionError) {
            if (!this.evaluate(sectionValidation, scope, true)) {
              error = interpolateString(
                sectionDescriptor.section.props?.validationMessage || "This section is invalid",
                (path) => this.resolveToken(path, scope),
              );
              this.warnExpression(sectionValidation, sectionDescriptor.key);
            }
          }
        }
        return {
          key: sectionKey,
          templateKey: sectionDescriptor.key,
          title: interpolateString(getSectionTitle(sectionDescriptor.section), (path) => this.resolveToken(path, scope)),
          visible,
          fields,
          error,
          errorDomId,
          topSectionKey: topKey,
          depth,
        };
      });

    const collectSummary = (field: FieldView, labelPrefix: string): void => {
      if (!field.visible || field.type === "subform" || field.instances) return;
      const explicit = parseBooleanProp(field.props.summaryField) || parseBooleanProp(field.props.showInSummary);
      const answerable = !ANSWERABLE_EXCLUDED.has(field.type);
      if (!explicit && !answerable) return;
      const label = labelPrefix ? `${labelPrefix} - ${field.label}` : field.label;
      const rawValue = field.value;
      const answered =
        typeof rawValue === "boolean"
          ? rawValue
          : Array.isArray(rawValue)
            ? rawValue.length > 0
            : rawValue !== null && rawValue !== undefined && String(rawValue).trim() !== "";
      summaryCandidates.push({
        key: field.key,
        label,
        value: valueForSummary(
          { type: field.type, props: field.props } as AchieveField,
          field.value,
          field.choices,
        ),
        sectionKey: field.sectionKey,
        topSectionKey: field.topSectionKey,
        targetId: field.focusTargetId,
        explicit,
        answerable,
        required: field.required,
        answered,
      });
    };

    const buildField = (
      descriptor: FieldDescriptor,
      scope: string,
      parentVisible: boolean,
      sectionKey: string,
      topSectionKey: string,
      depth: number,
      labelPrefix: string,
    ): FieldView => {
      const field = descriptor.field;
      const props = field.props;
      const key = this.runtimeKey(descriptor, scope);
      const domId = domIdFor(key);
      const rawLabel = getFieldLabel(field);
      const label = interpolateString(rawLabel, (path) => this.resolveToken(path, scope));
      const hint = interpolateString(
        typeof props.helpText === "string" ? props.helpText : "",
        (path) => this.resolveToken(path, scope),
      );
      let visible = parentVisible;
      if (visible && parseBooleanProp(props.hidden)) visible = false;
      if (visible && !this.evaluate(props.displayCondition, scope, true)) visible = false;
      if (visible && typeof props.selectCondition === "string" && props.selectCondition.trim() !== "") {
        if (!this.evaluateSelectCondition(props.selectCondition, scope)) visible = false;
      }
      const readOnly = parseBooleanProp(props.readOnly) || this.evaluate(props.readonlyCondition, scope, false);
      const required =
        visible &&
        field.type !== "autoLookup" &&
        (parseBooleanProp(props.mandatory) || this.evaluate(props.mandatoryCondition, scope, false));
      const value = field.type === "subform" ? undefined : this.values[key];
      const lookupState = this.lookupStates[key];
      const choices = getChoices(field, lookupState?.choices);
      const showError = visible && (this.validationActive || this.submitAttempted || this.touched.has(key));
      const focusTargetId =
        field.type === "date"
          ? `${domId}-day`
          : field.type === "datetime"
            ? `${domId}-day`
            : field.type === "time"
              ? `${domId}-hour`
              : (field.type === "radio" || field.type === "checkbox") && choices.length > 1
                ? `${domId}-1`
                : domId;

      const view: FieldView = {
        key,
        templateKey: descriptor.key,
        domId,
        focusTargetId,
        dataName: descriptor.dataName,
        type: field.type,
        label,
        rawLabel,
        hint,
        visible,
        required,
        readOnly,
        value,
        choices,
        props,
        sectionKey,
        topSectionKey,
        depth,
        lookupStatus: lookupState?.status,
        lookupError: lookupState?.error,
        lookupTrigger: typeof props.lookupCondition === "string" ? props.lookupCondition : undefined,
      };

      if (field.type === "subform") {
        const formId = (props.formId || "").trim();
        const subform = formId ? this.tree.subforms?.[formId] : undefined;
        if (!subform || descriptor.sections.length === 0) {
          view.missingSubform = formId || "unknown";
          view.instances = [];
          view.error = showError ? interpolateString(props.mandatoryMessage || "This subform could not be loaded", (p) => this.resolveToken(p, scope)) : undefined;
        } else {
          const min = this.minRepeats(descriptor);
          const max = this.maxRepeats(descriptor);
          let ids: string[];
          if (this.isRepeatable(descriptor)) {
            ids = this.instances[key] ?? [];
            const minMessage = interpolateString(
              props.minimumRepeatsMessage || props.mandatoryMessage || "Add at least _min_ entry",
              (p) => this.resolveToken(p, scope),
            ).replaceAll("_min_", String(min));
            const maxMessage = interpolateString(
              props.maximumRepeatsMessage || "Add no more than _max_ entries",
              (p) => this.resolveToken(p, scope),
            ).replaceAll("_max_", String(Number.isFinite(max) ? max : ""));
            if (showError) {
              if (ids.length < min) view.error = minMessage;
              else if (ids.length > max) view.error = maxMessage;
            }
          } else {
            ids = [""];
          }
          view.repeatable = this.isRepeatable(descriptor);
          view.minimumRepeats = min;
          view.maximumRepeats = Number.isFinite(max) ? max : undefined;
          view.canAdd = this.canAddInstance(key);
          view.canRemove = this.canRemoveInstance(key);
          view.instances = ids.map((id) => {
            const instanceScope = this.isRepeatable(descriptor) ? `${key}#${id}` : key;
            // Internal-looking subform labels (for example `customerDetails`)
            // make poor summary prefixes; only use human-readable labels.
            const readableLabel = /\s/.test(label) && !/^[a-z][A-Za-z0-9]*[A-Z]/.test(label) ? label : "";
            const instanceLabelPrefix = this.isRepeatable(descriptor)
              ? `${labelPrefix ? `${labelPrefix} - ` : ""}${readableLabel || label || descriptor.dataName} ${ids.indexOf(id) + 1}`
              : readableLabel
                ? labelPrefix
                  ? `${labelPrefix} - ${readableLabel}`
                  : readableLabel
                : labelPrefix;
            const sections = buildSections(
              descriptor.sections,
              instanceScope,
              topSectionKey,
              depth + 1,
              visible,
              instanceLabelPrefix,
            );
            return { id, scope: instanceScope, sections };
          });
        }
      } else if (showError) {
        const error = this.validateField(descriptor, key, scope, value, required, choices);
        if (error) view.error = error;
      }

      if (field.type !== "subform") {
        if (key in (this.values as object)) {
          // nothing; value already available
        }
        collectSummary(view, labelPrefix);
      }
      if (view.error) errors[key] = view.error;
      return view;
    };

    const sections = buildSections(this.rootSections, "", null, 0, true, "");

    const flattenErrors = (list: SectionView[]): void => {
      for (const section of list) {
        if (!section.visible) continue;
        if (section.error) {
          errorList.push({
            key: `section:${section.key}`,
            message: section.error,
            targetId: section.errorDomId,
            sectionKey: section.key,
            topSectionKey: section.topSectionKey,
          });
          errors[`section:${section.key}`] = section.error;
        }
        for (const field of section.fields) {
          if (!field.visible) continue;
          if (field.error) {
            errorList.push({
              key: field.key,
              message: field.error,
              targetId: field.focusTargetId,
              sectionKey: field.sectionKey,
              topSectionKey: field.topSectionKey,
            });
          }
          if (field.instances) {
            for (const instance of field.instances) flattenErrors(instance.sections);
          }
        }
      }
    };
    flattenErrors(sections);

    const explicitSummary = summaryCandidates.filter((candidate) => candidate.explicit);
    // When a form declares no summary fields at all, show the questions the
    // user had to answer (or did answer) instead of every optional field.
    const fallbackSummary = summaryCandidates.filter((candidate) => candidate.answerable && (candidate.required || candidate.answered));
    const summarySource = explicitSummary.length > 0 ? explicitSummary : fallbackSummary;
    const summary: SummaryItem[] = summarySource.map(
      ({ explicit: _explicit, answerable: _answerable, required: _required, answered: _answered, ...item }) => item,
    );

    const submission =
      this.snapshot && !["idle", "error"].includes(this.snapshot.submission.status) && this.snapshot.submission.status === "submitting"
        ? this.snapshot.submission
        : this.snapshot?.submission ?? { status: "idle" as const };
    // Preserve explicit success/error states set via submit helpers.
    const preservedSubmission = this.submissionOverride ?? submission;

    this.version += 1;
    this.snapshot = {
      version: this.version,
      formId: this.tree.root.props?.id,
      name: this.tree.root.formName,
      description: this.tree.root.formDescription ?? "",
      mode: this.mode,
      sections,
      values: { ...this.values },
      errors,
      errorList,
      summary,
      submission: preservedSubmission,
      diagnostics,
      visibleSections: sections.filter((section) => section.visible),
      validationActive: this.validationActive,
    };
    this.notify();
    if (runLookups) this.triggerAutomaticLookups();
  }

  private submissionOverride: SubmissionState | null = null;

  private evaluateSelectCondition(source: string, scope: string): boolean {
    const trimmed = source.trim();
    // AchieveForms select conditions look like `{'fieldName':['Option A','Option B']}`.
    const mapping = /^\{\s*(['"])([^'"]+)\1\s*:\s*\[([^\]]*)\]\s*\}$/.exec(trimmed);
    if (mapping) {
      const fieldName = mapping[2]!;
      const values = [...mapping[3]!.matchAll(/(['"])(.*?)\1/g)].map((match) => match[2]!);
      const current = this.resolveToken(fieldName, scope);
      const selected = Array.isArray(current) ? current.map(toComparableString) : [toComparableString(current)];
      if (values.length === 0) return selected.some((value) => value !== "");
      return values.some((value) => selected.includes(value));
    }
    return this.evaluate(trimmed, scope, true);
  }

  private validateField(
    descriptor: FieldDescriptor,
    key: string,
    scope: string,
    value: unknown,
    required: boolean,
    choices: ChoiceView[],
  ): string | undefined {
    const field = descriptor.field;
    const props = field.props;
    const type = field.type;
    if (type === "autoLookup") return undefined;
    const interpolate = (template: string | null | undefined, fallback: string): string =>
      interpolateString(template && template.trim() ? template : fallback, (path) => this.resolveToken(path, scope));

    if (required && isEmptyValue(field, value)) {
      return interpolate(props.mandatoryMessage, "This field is required");
    }
    // Choice-count rules apply to optional fields too (for example "select at
    // least one" on a field that is not otherwise mandatory).
    if (type === "checkbox" || type === "select") {
      const count = Array.isArray(value) ? value.length : isEmptyValue(field, value) ? 0 : 1;
      const minChoices = parseNonNegativeInt(props.minimumChoices);
      const maxChoices = parseNonNegativeInt(props.maximumChoices);
      if (minChoices !== undefined && count < minChoices) {
        return interpolate(props.minimumChoicesMessage || "Select at least _min_value_ choices", "Select at least _min_value_ choices").replaceAll(
          "_min_value_",
          String(minChoices),
        );
      }
      if (maxChoices !== undefined && count > maxChoices) {
        return interpolate(props.maximumChoicesMessage || "Select no more than _max_value_ choices", "Select no more than _max_value_ choices").replaceAll(
          "_max_value_",
          String(maxChoices),
        );
      }
    }
    if (isEmptyValue(field, value)) {
      // Masks and length checks skip blank optional values.
      return undefined;
    }

    const text = toComparableString(value);

    // Length rules (text-like fields).
    if (["text", "textarea", "richText"].includes(type) || typeof props.minimumLength === "number" || typeof props.maximumLength === "number") {
      if (Array.isArray(value)) {
        // No length validation for arrays.
      } else {
        const min = parseNonNegativeInt(props.minimumLength);
        const max = parseNonNegativeInt(props.maximumLength);
        if (min !== undefined && min > 0 && text.length < min) {
          return interpolate(props.minimumLengthMessage || "Enter at least _min_length_ characters", "Enter at least _min_length_ characters").replaceAll(
            "_min_length_",
            String(min),
          ).replaceAll("_min_", String(min));
        }
        if (max !== undefined && max > 0 && text.length > max) {
          return interpolate(props.maximumLengthMessage || "Enter no more than _max_length_ characters", "Enter no more than _max_length_ characters").replaceAll(
            "_max_length_",
            String(max),
          ).replaceAll("_max_", String(max));
        }
      }
    }

    // Regex validation masks.
    const rawMask = props.validationMask === "_custom_regex_" ? props._custom_regex_ : props.validationMask;
    if (typeof rawMask === "string" && rawMask.trim() !== "") {
      const regex = regexFromMask(rawMask);
      if (regex) {
        if (!regex.test(text)) {
          const maskValue =
            props.validationMaskMessageValue && props.validationMaskMessageValue !== "Select..."
              ? props.validationMaskMessageValue
              : rawMask;
          const template = props.validationMaskMessage || "Please input text of the format: _validation_mask_";
          const message = interpolate(template, template).replaceAll("_validation_mask_", toComparableString(maskValue));
          return message;
        }
      } else {
        this.addDiagnostic({ code: "expression-error", fieldKey: descriptor.key, message: `Invalid validation mask "${rawMask}"` });
      }
    }

    // Numeric bounds.
    if (type === "number") {
      const numeric = typeof value === "number" ? value : toFiniteNumber(value);
      if (numeric !== null) {
        const min = this.evaluateBound(props.minimumValue, scope);
        const max = this.evaluateBound(props.maximumValue, scope);
        if (min !== undefined && numeric < min) {
          return interpolate(props.minimumValueMessage || "The value must be _min_value_ or more", "The value must be _min_value_ or more").replaceAll(
            "_min_value_",
            toComparableString(this.evaluatedBoundLabel(props.minimumValue, scope)),
          );
        }
        if (max !== undefined && numeric > max) {
          return interpolate(props.maximumValueMessage || "The value must be _max_value_ or less", "The value must be _max_value_ or less").replaceAll(
            "_max_value_",
            toComparableString(this.evaluatedBoundLabel(props.maximumValue, scope)),
          );
        }
      }
    }

    // Date and time bounds.
    if (type === "date" || type === "datetime") {
      if (!isValidDateInput(text, type)) {
        return interpolate(
          props.dateFormatMessage || (type === "datetime" ? "Enter a valid date and time" : "Enter a valid date"),
          type === "datetime" ? "Enter a valid date and time" : "Enter a valid date",
        );
      }
      const comparable = this.comparableDate(value, type);
      const min = this.evaluateComparableBound(props.minimumValue, scope, type);
      const max = this.evaluateComparableBound(props.maximumValue, scope, type);
      if (comparable !== null) {
        if (min !== null && comparable < min) {
          return interpolate(
            props.minimumValueMessage || "Enter a date on or after _min_value_",
            "Enter a date on or after _min_value_",
          ).replaceAll("_min_value_", toComparableString(this.evaluatedBoundLabel(props.minimumValue, scope)));
        }
        if (max !== null && comparable > max) {
          return interpolate(
            props.maximumValueMessage || "Enter a date on or before _max_value_",
            "Enter a date on or before _max_value_",
          ).replaceAll("_max_value_", toComparableString(this.evaluatedBoundLabel(props.maximumValue, scope)));
        }
      }
    }
    if (type === "time") {
      const timeMatch = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text);
      const validTime =
        timeMatch !== null && Number(timeMatch[1]) <= 23 && Number(timeMatch[2]) <= 59 && Number(timeMatch[3] ?? 0) <= 59;
      if (!validTime) {
        return interpolate(props.timeFormatMessage || "Enter a valid time", "Enter a valid time");
      }
    }

    // Upload rules.
    if (type === "upload") {
      const files = Array.isArray(value) ? value : [];
      const maxCount = parseNonNegativeInt(props.maximumNumberOfFiles);
      if (maxCount !== undefined && files.length > maxCount) {
        return interpolate(props.maximumNumberOfFilesMessage || "You can upload a maximum of _max_files_ files", "You can upload a maximum of _max_files_ files").replaceAll(
          "_max_files_",
          String(maxCount),
        );
      }
      const maxSizeMb = parseNonNegativeInt(props.maximumFileSize);
      if (maxSizeMb !== undefined && maxSizeMb > 0) {
        for (const file of files) {
          const size = (file as { size?: unknown })?.size;
          if (typeof size === "number" && size > maxSizeMb * 1024 * 1024) {
            return interpolate(
              props.maximumFileSizeMessage || "Each file must be smaller than _max_size_ MB",
              "Each file must be smaller than _max_size_ MB",
            ).replaceAll("_max_size_", String(maxSizeMb));
          }
        }
      }
      const extensions = Array.isArray(props.fileType) ? props.fileType : [];
      if (extensions.length > 0) {
        for (const file of files) {
          const name = (file as { name?: unknown })?.name;
          if (typeof name === "string") {
            const leaf = name.toLowerCase();
            const accepted = extensions.some((extension) => leaf.endsWith(String(extension).replace(/^\./, ".").toLowerCase()) || leaf.endsWith(String(extension).toLowerCase()));
            if (!accepted) {
              return interpolate(props.fileTypeMessage || "The selected file must be a _file_type_", "The selected file must be a _file_type_").replaceAll(
                "_file_type_",
                extensions.join(", "),
              );
            }
          }
        }
      }
    }

    // Custom validation expression: the field is valid when the expression is true.
    if (typeof props.validationCondition === "string" && props.validationCondition.trim() !== "") {
      this.warnExpression(props.validationCondition, descriptor.key);
      if (!this.evaluate(props.validationCondition, scope, true)) {
        return interpolate(props.validationConditionMessage || "This field is invalid", "This field is invalid");
      }
    }

    return undefined;
  }

  private evaluateBound(value: unknown, scope: string): number | undefined {
    if (value === null || value === undefined || value === "") return undefined;
    if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    if (trimmed === "") return undefined;
    if (this.looksLikeExpression(trimmed)) {
      const compiled = compileExpression(trimmed);
      if (compiled.ast) {
        try {
          const evaluated = evaluateNode(compiled.ast, this.expressionContext(scope));
          const numeric = toFiniteNumber(evaluated);
          if (numeric !== null) return numeric;
        } catch {
          // fall through
        }
      }
    }
    return toFiniteNumber(trimmed) ?? undefined;
  }

  private comparableDate(value: unknown, type: string): number | null {
    const text = toComparableString(value).trim();
    if (!text) return null;
    if (type === "datetime") {
      const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(text);
      if (match) return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6] ?? 0));
      return null;
    }
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
    if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    const uk = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
    if (uk) return Date.UTC(Number(uk[3]), Number(uk[2]) - 1, Number(uk[1]));
    return null;
  }

  private evaluateComparableBound(value: unknown, scope: string, type: string): number | null {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value !== "string") return this.comparableDate(value, type);
    const trimmed = value.trim();
    if (trimmed === "") return null;
    if (trimmed.includes("{") || trimmed.includes("(")) {
      const compiled = compileExpression(trimmed);
      if (compiled.ast) {
        try {
          const evaluated = evaluateNode(compiled.ast, this.expressionContext(scope));
          const comparable = this.comparableDate(evaluated, type);
          if (comparable !== null) return comparable;
        } catch {
          // fall through to literal parsing
        }
      }
    }
    return this.comparableDate(trimmed, type);
  }

  private evaluatedBoundLabel(value: unknown, scope: string): unknown {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    if (trimmed.includes("{") || trimmed.includes("(")) {
      const compiled = compileExpression(trimmed);
      if (compiled.ast) {
        try {
          return evaluateNode(compiled.ast, this.expressionContext(scope));
        } catch {
          return value;
        }
      }
    }
    return value;
  }

  // ---------------------------------------------------------------------------
  // Validation and summary API
  // ---------------------------------------------------------------------------

  /** Reveal and validate every visible field. Returns the complete error list. */
  validateAll(): ValidationError[] {
    this.submitAttempted = true;
    this.validationActive = true;
    this.rebuild(false);
    return this.snapshot.errorList;
  }

  /** Reveal and validate one top-level section and all of its subforms. */
  validateSection(sectionKey: string): ValidationError[] {
    const section = this.snapshot.sections.find((candidate) => candidate.key === sectionKey);
    if (!section) return [];
    this.touched.add(section.key);
    const markFields = (fields: FieldView[]): void => {
      for (const field of fields) {
        this.touched.add(field.key);
        if (field.instances) {
          for (const instance of field.instances) {
            for (const childSection of instance.sections) {
              this.touched.add(childSection.key);
              markFields(childSection.fields);
            }
          }
        }
      }
    };
    markFields(section.fields);
    this.rebuild(false);
    return this.snapshot.errorList.filter((error) => error.topSectionKey === sectionKey);
  }

  /** Clear visible errors (touched marks are retained for fields edited later). */
  clearValidation(): void {
    this.submitAttempted = false;
    this.validationActive = false;
    this.touched.clear();
    this.rebuild(false);
  }

  errorsForSection(sectionKey: string): ValidationError[] {
    return this.snapshot.errorList.filter((error) => error.topSectionKey === sectionKey);
  }

  // ---------------------------------------------------------------------------
  // Submission
  // ---------------------------------------------------------------------------

  buildTokens(): Record<string, unknown> {
    const tokens = this.tokens();
    for (const descriptor of this.rootFields) {
      if (descriptor.field.type === "subform") continue;
      tokens[descriptor.dataName] = this.values[descriptor.dataName] ?? "";
    }
    for (const [key, value] of Object.entries(this.values)) {
      if (!key.includes("/") && !key.includes("#")) tokens[key] = value;
    }
    return tokens;
  }

  buildSubmissionPayload(): SubmissionPayload {
    const formValues: ValueMap = {};
    for (const [key, value] of Object.entries(this.values)) {
      formValues[key] = Array.isArray(value) ? [...value] : value;
    }
    return {
      submission: {
        formId: this.tree.root.props?.id,
        formName: this.tree.root.formName,
        formDefinition: this.tree.root,
        formValues,
        tokens: this.buildTokens(),
        created: `${isoDateFromDate(this.now)} ${formatTime(this.now)}`,
        product: "CrownForms",
        mode: this.mode,
      },
    };
  }

  private setSubmissionState(state: SubmissionState): void {
    this.submissionOverride = state;
    // Rebuild while preserving the override.
    this.rebuild(false);
  }

  clearSubmissionState(): void {
    this.submissionOverride = { status: "idle" };
    this.rebuild(false);
  }

  async submit(handler: (context: SubmitContext) => Promise<SubmissionResult | void> | SubmissionResult | void): Promise<{ ok: boolean; errors?: ValidationError[]; result?: SubmissionResult; error?: string }> {
    const errors = this.validateAll();
    if (errors.length > 0) {
      return { ok: false, errors };
    }
    this.submissionOverride = null;
    this.setSubmissionState({ status: "submitting" });
    try {
      const payload = this.buildSubmissionPayload();
      const result = (await handler({
        values: this.allValues(),
        tokens: this.buildTokens(),
        payload,
        snapshot: this.snapshot,
      })) ?? {};
      this.setSubmissionState({ status: "success", result });
      return { ok: true, result };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setSubmissionState({ status: "error", error: message });
      return { ok: false, error: message };
    }
  }

  /** Stop async lookup callbacks from mutating state after a component unmounts. */
  destroy(): void {
    this.destroyed = true;
    this.listeners.clear();
  }
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isValidDateInput(text: string, type: "date" | "datetime" | string): boolean {
  if (type === "datetime") {
    const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text.trim());
    if (!match) return false;
    return (
      isValidCalendarDate(Number(match[1]), Number(match[2]), Number(match[3])) &&
      Number(match[4]) <= 23 &&
      Number(match[5]) <= 59 &&
      Number(match[6] ?? 0) <= 59
    );
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (iso) return isValidCalendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const uk = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text.trim());
  if (uk) return isValidCalendarDate(Number(uk[3]), Number(uk[2]), Number(uk[1]));
  return false;
}

function indicesRemain(segments: string[], index: number): boolean {
  return index < segments.length - 1;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

const KNOWN_FIELD_TYPES = new Set([
  "text",
  "textarea",
  "richText",
  "html",
  "staticText",
  "radio",
  "checkbox",
  "select",
  "date",
  "datetime",
  "time",
  "number",
  "upload",
  "subform",
  "autoLookup",
  "button",
  "line",
  "mapSingle",
  "mapMultiple",
]);

export { KNOWN_FIELD_TYPES };
export { formatPounds, toDateInputValue, toTimeInputValue, nowIso };
