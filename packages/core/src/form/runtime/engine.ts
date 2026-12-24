import {
  evaluateCrownCondition,
  evaluateCrownFormula,
  type CrownFormulaContext,
  type CrownFormulaFunction,
} from "../expression/formula";
import type {
  FormAction,
  FormChoice,
  FormField,
  FormFlow,
  FormDefinition,
  FormSection,
  FormStage,
  FormValidation,
} from "../model/types";
import { applyFormLocale, isValidTimeZone, translateMessage } from "../i18n";
import {
  OTHER_CHOICE_VALUE,
  fieldAddressFields,
  fieldMatrixConfig,
  fieldOtherLabel,
  fieldRangeConfig,
  fieldRatingConfig,
  isFileFieldType,
  otherFieldKey,
  walkFormFields,
} from "../model/types";
import { resolvePaymentFieldConfig } from "../payment";

export interface FormValidationError {
  key: string;
  fieldKey: string;
  message: string;
  sectionId: string;
  sectionTitle: string;
  targetId: string;
  path?: string;
}

export interface FormSummaryRow {
  key: string;
  label: string;
  value: string;
  sectionId: string;
  sectionTitle: string;
  targetId: string;
}

export interface FormLookupRequest {
  field: FormField;
  lookup: NonNullable<FormField["lookup"]>;
  form: FormDefinition;
  values: Record<string, unknown>;
  /** Evaluated Crown Expression inputs declared on `lookup.inputs`. */
  inputs?: Record<string, unknown>;
  resolve: (path: string) => unknown;
}

export type FormLookupAdapter = (request: FormLookupRequest) => Promise<FormChoice[]> | FormChoice[];

export interface FormEngineOptions {
  initialValues?: Record<string, unknown>;
  tokens?: Record<string, unknown>;
  /** Query-string values for `token(...)` / `querystring:...` defaults. */
  query?: Record<string, unknown>;
  now?: Date | string;
  validateOnInit?: boolean;
  /** Loads choices for fields with a `lookup` descriptor. */
  lookupAdapter?: FormLookupAdapter;
  /** Extra functions available to Crown Expression formulas in this engine. */
  functions?: Record<string, CrownFormulaFunction>;
  /** Display/validation locale; applies the form's matching translation pack. */
  locale?: string;
  /** IANA time zone for zone-aware helpers and display hints. */
  timeZone?: string;
}

/** Runtime overrides applied by a script/API on top of a field's declarative definition. */
export interface FormFieldOverrides {
  visible?: boolean;
  readOnly?: boolean;
  required?: boolean;
  hint?: string;
}

export interface FormFieldValidatorContext {
  field: FormField;
  fieldKey: string;
  sectionId: string;
  values: Record<string, unknown>;
  instance?: SectionScope;
  engine: FormEngine;
}

/**
 * A synchronous script-level validator. Return true/null/undefined to pass, false
 * to fail with the registered message, or one or more error message strings.
 */
export type FormFieldValidator = (
  value: unknown,
  context: FormFieldValidatorContext,
) => boolean | string | string[] | null | undefined | void;

export interface FormSubmitPayload {
  formId: string;
  name: string;
  title: string;
  values: Record<string, unknown>;
  tokens: Record<string, unknown>;
  valid: boolean;
  submittedAt: string;
  reference?: string;
  /** Actions along the active flow path when the form defines a flow. */
  actions?: FormAction[];
  flow?: {
    path: string[];
    /** Active parallel branches in declared order (stage paths exclude the join stage). */
    branches?: Array<{ stageId: string; branchId: string; title?: string; path: string[] }>;
  };
}

export interface FormFlowBranchProgress {
  parallelStageId: string;
  branchId: string;
  title?: string;
  startStageId: string;
  /** All stage ids on this branch path in order (excludes the parallel stage and join stage). */
  path: string[];
  /** Visible form stage ids on this branch path. */
  formStageIds: string[];
}

export interface FormFlowProgress {
  step: number;
  total: number;
  stageId: string;
  formStageIds: string[];
  parallelBranches?: FormFlowBranchProgress[];
}

/** Serializable runtime state used by authoritative servers to persist sessions. */
export interface FormEngineSnapshot {
  values: Record<string, unknown>;
  fieldOverrides: Array<[string, FormFieldOverrides]>;
  sectionOverrides: Array<[string, boolean]>;
  scriptErrors: Array<[string, Array<[string, string]>]>;
  variables: Array<[string, unknown]>;
  lookupChoices: Array<[string, FormChoice[]]>;
  lookupStatus: Array<[string, "idle" | "loading" | "loaded" | "error"]>;
  lookupErrors: Array<[string, string]>;
}

export type SectionScope = Record<string, unknown> | undefined;

function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => cloneValue(item)) as unknown as T;
  if (value && typeof value === "object") {
    if (typeof File !== "undefined" && value instanceof File) return value;
    const output: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) output[key] = cloneValue(child);
    return output as T;
  }
  return value;
}

function isFileLike(value: unknown): value is { name?: string; size?: number; type?: string } {
  // Works with browser File objects and with `{name, size, type}` test doubles.
  return Boolean(value) && typeof value === "object" && ("size" in (value as object) || "name" in (value as object));
}

export function fieldDomId(key: string): string {
  return `form-${key.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

export function isEmptyFieldValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value as Record<string, unknown>).length === 0;
  return false;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_PATTERN = /^\+?[0-9()\-.\s]{7,24}$/;

function isValidWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname.length > 0;
  } catch {
    return false;
  }
}

/** True for choice fields supporting an `allowOther` free-text choice. */
export function isAllowOtherField(field: FormField): boolean {
  return Boolean(field.allowOther) && ["radio", "select", "checkboxes", "checkbox"].includes(field.type);
}

/** True when the field's current selection includes the Other sentinel. */
export function isOtherSelected(field: FormField, value: unknown): boolean {
  if (!isAllowOtherField(field)) return false;
  if (field.type === "checkboxes" || field.type === "checkbox") {
    if (Array.isArray(value)) return value.map(String).includes(OTHER_CHOICE_VALUE);
    return value === OTHER_CHOICE_VALUE || (typeof value === "string" && value.trim() === OTHER_CHOICE_VALUE);
  }
  return value === OTHER_CHOICE_VALUE || (typeof value === "string" && value.trim() === OTHER_CHOICE_VALUE);
}

/**
 * Resolve a field value for output/submission payloads. When Other is selected,
 * the typed companion text replaces the Other sentinel (or the Other label when
 * the text is blank), so payloads never contain `__other` companion keys.
 */
export function resolveAllowOtherValue(field: FormField, value: unknown, otherText: unknown): unknown {
  if (!isAllowOtherField(field) || !isOtherSelected(field, value)) return value;
  const text = typeof otherText === "string" ? otherText.trim() : "";
  const replacement = text || fieldOtherLabel(field);
  if (field.type === "checkboxes" || field.type === "checkbox") {
    const items = Array.isArray(value) ? value.map(String) : [];
    return items.map((item) => (item === OTHER_CHOICE_VALUE ? replacement : item));
  }
  return replacement;
}

/** Validation message when a required allowOther field has Other selected but no text. */
export function otherRequiredMessage(field: FormField): string {
  return `Enter ${fieldOtherLabel(field)} details`;
}

/** Framework-independent runtime for `crownforms/form` forms. */
export class FormEngine {
  readonly form: FormDefinition;
  private values: Record<string, unknown> = {};
  private readonly fields = new Map<string, FormField>();
  private readonly tokens: Record<string, unknown>;
  private readonly query: Record<string, unknown>;
  private readonly now: Date;
  private readonly lookupAdapter?: FormLookupAdapter;
  private readonly lookupChoices = new Map<string, FormChoice[]>();
  private readonly lookupStatus = new Map<string, "idle" | "loading" | "loaded" | "error">();
  private readonly lookupErrors = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly fieldOverrides = new Map<string, FormFieldOverrides>();
  private readonly sectionOverrides = new Map<string, boolean>();
  private readonly validators = new Map<string, Map<string, { validator: FormFieldValidator; message?: string }>>();
  private readonly scriptErrors = new Map<string, Map<string, string>>();
  private readonly variables = new Map<string, unknown>();
  private readonly customFunctions: Record<string, CrownFormulaFunction>;
  private readonly fieldScopes = new Map<string, string[]>();
  /** Active locale used for translated messages and labels. */
  readonly locale: string;
  /** Active IANA time zone (defaults to the form setting, then UTC). */
  readonly timeZone: string;
  private initialValues: Record<string, unknown>;
  private version = 0;

  constructor(form: FormDefinition, options: FormEngineOptions = {}) {
    const requestedLocale = options.locale ?? form.i18n?.locale;
    const baseForm = requestedLocale ? applyFormLocale(form, requestedLocale) : form;
    form = baseForm;
    this.form = form;
    this.locale = requestedLocale ?? "en";
    const requestedZone = options.timeZone ?? form.i18n?.timeZone ?? "UTC";
    this.timeZone = isValidTimeZone(requestedZone) ? requestedZone : "UTC";
    this.tokens = { ...(options.tokens ?? {}) };
    this.query = { ...(options.query ?? {}) };
    this.now = options.now instanceof Date ? options.now : options.now ? new Date(options.now) : new Date();
    this.lookupAdapter = options.lookupAdapter;
    this.customFunctions = { ...(options.functions ?? {}) };
    this.initialValues = cloneValue(options.initialValues ?? {});
    const registerFields = (fields: FormField[], repeaters: string[]): void => {
      for (const field of fields) {
        if (!this.fields.has(field.key)) this.fields.set(field.key, field);
        if (repeaters.length > 0 && !this.fieldScopes.has(field.key)) this.fieldScopes.set(field.key, [...repeaters]);
        if (field.type === "repeater") registerFields(field.children ?? [], [...repeaters, field.key]);
        else if (field.children?.length) registerFields(field.children, repeaters);
      }
    };
    for (const section of form.sections) registerFields(section.fields, []);
    this.applyDefaults();
    for (const [key, value] of Object.entries(this.initialValues)) {
      this.values[key] = cloneValue(this.normalizeValue(this.fields.get(key), value));
    }
    this.refineExpressionDefaults(new Set(Object.keys(this.initialValues)));
  }

  get title(): string {
    return this.form.title ?? this.form.name;
  }

  getVersion(): number {
    return this.version;
  }

  /** Serialize runtime state (values, overrides, variables, script errors and lookups). */
  exportSnapshot(): FormEngineSnapshot {
    return {
      values: cloneValue(this.values),
      fieldOverrides: [...this.fieldOverrides.entries()].map(([key, value]) => [key, { ...value }]),
      sectionOverrides: [...this.sectionOverrides.entries()],
      scriptErrors: [...this.scriptErrors.entries()].map(([key, entries]) => [key, [...entries.entries()]]),
      variables: [...this.variables.entries()].map(([name, value]) => [name, cloneValue(value)]),
      lookupChoices: [...this.lookupChoices.entries()].map(([key, choices]) => [key, cloneValue(choices)]),
      lookupStatus: [...this.lookupStatus.entries()],
      lookupErrors: [...this.lookupErrors.entries()],
    };
  }

  /** Restore a snapshot produced by `exportSnapshot`. Intended for trusted server/session rehydration. */
  restoreSnapshot(snapshot: FormEngineSnapshot): void {
    this.values = cloneValue(snapshot.values ?? {});
    this.fieldOverrides.clear();
    for (const [key, value] of snapshot.fieldOverrides ?? []) this.fieldOverrides.set(key, { ...value });
    this.sectionOverrides.clear();
    for (const [key, value] of snapshot.sectionOverrides ?? []) this.sectionOverrides.set(key, value);
    this.scriptErrors.clear();
    for (const [key, entries] of snapshot.scriptErrors ?? []) this.scriptErrors.set(key, new Map(entries));
    this.variables.clear();
    for (const [name, value] of snapshot.variables ?? []) this.variables.set(name, cloneValue(value));
    this.lookupChoices.clear();
    for (const [key, choices] of snapshot.lookupChoices ?? []) this.lookupChoices.set(key, cloneValue(choices));
    this.lookupStatus.clear();
    for (const [key, status] of snapshot.lookupStatus ?? []) this.lookupStatus.set(key, status);
    this.lookupErrors.clear();
    for (const [key, error] of snapshot.lookupErrors ?? []) this.lookupErrors.set(key, error);
    this.emit();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  hasLookupAdapter(): boolean {
    return Boolean(this.lookupAdapter);
  }

  getFieldChoices(field: FormField): FormChoice[] {
    const base = this.lookupChoices.get(field.key) ?? field.options ?? [];
    if (!isAllowOtherField(field)) return base;
    if (base.some((choice) => choice.value === OTHER_CHOICE_VALUE)) return base;
    return [...base, { label: fieldOtherLabel(field), value: OTHER_CHOICE_VALUE }];
  }

  /** Normalize checkbox group values to arrays (matching the Achieve engine). */
  private normalizeValue(field: FormField | undefined, value: unknown): unknown {
    if (field && (field.type === "checkboxes" || (field.type === "checkbox" && field.allowOther))) {
      if (Array.isArray(value)) return value.map((item) => String(item));
      if (value === null || value === undefined || value === "" || value === false) return [];
      return [String(value)];
    }
    return value;
  }

  getLookupStatus(fieldKey: string): "idle" | "loading" | "loaded" | "error" {
    return this.lookupStatus.get(fieldKey) ?? "idle";
  }

  getLookupError(fieldKey: string): string | undefined {
    return this.lookupErrors.get(fieldKey);
  }

  /**
   * Stable signature of the values a lookup depends on (evaluated Crown
   * Expression inputs plus any declared `dependsOn` fields). The renderer uses
   * this to decide when an onChange lookup should be refreshed.
   */
  getLookupDependencyKey(field: FormField): string {
    if (!field.lookup) return "";
    const inputs: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(field.lookup.inputs ?? {})) {
      inputs[name] = field.lookup.inputModes?.[name] === "expression" ? this.evaluateValue(value) : value;
    }
    const depends: Record<string, unknown> = {};
    for (const key of field.lookup.dependsOn ?? []) depends[key] = this.getValue(key);
    const inputModeKey = JSON.stringify(field.lookup.inputModes ?? {});
    return JSON.stringify({ inputs, depends, inputModeKey });
  }

  async loadFieldLookup(field: FormField, options: { force?: boolean } = {}): Promise<void> {
    if (!field.lookup || !this.lookupAdapter) return;
    const status = this.getLookupStatus(field.key);
    if (!options.force && (status === "loading" || status === "loaded")) return;
    this.lookupStatus.set(field.key, "loading");
    this.lookupErrors.delete(field.key);
    this.emit();
    try {
      const inputs: Record<string, unknown> = {};
      for (const [name, value] of Object.entries(field.lookup.inputs ?? {})) {
        inputs[name] =
          field.lookup.inputModes?.[name] === "expression" ? this.evaluateValue(value) : value;
      }
      const choices = await this.lookupAdapter({
        field,
        lookup: field.lookup,
        form: this.form,
        values: this.getValues(),
        inputs,
        resolve: (path) => this.context().resolve(path),
      });
      this.lookupChoices.set(field.key, choices);
      this.lookupStatus.set(field.key, "loaded");
      const selected = this.getValue(field.key);
      if (selected !== undefined && selected !== null && selected !== "") {
        this.applyLookupResultMapping(field, selected);
      }
    } catch (error) {
      this.lookupErrors.set(field.key, error instanceof Error ? error.message : String(error));
      this.lookupStatus.set(field.key, "error");
    }
    this.emit();
  }

  private emit(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  private literalFieldDefault(field: FormField): unknown {
    if (field.defaultValue !== undefined) return cloneValue(field.defaultValue);
    if (field.type === "checkbox") return field.allowOther ? [] : false;
    if (field.type === "checkboxes" || field.type === "ranking") return [];
    if (isFileFieldType(field.type)) return [];
    if (field.type === "group") return undefined;
    if (field.type === "repeater") return [];
    if (field.type === "matrix" || field.type === "address") return {};
    return undefined;
  }

  private fieldDefaults(field: FormField, scope?: SectionScope): unknown {
    if (typeof field.defaultValueExpression === "string" && field.defaultValueExpression.trim() !== "") {
      const computed = this.evaluateValue(field.defaultValueExpression, scope);
      if (computed !== undefined) return cloneValue(computed);
    }
    return this.literalFieldDefault(field);
  }

  private expressionDefaultFields(fields: FormField[]): FormField[] {
    const result: FormField[] = [];
    const visit = (list: FormField[]): void => {
      for (const field of list) {
        if (field.type === "group") {
          visit(field.children ?? []);
          continue;
        }
        if (field.type === "repeater") continue;
        if (["html", "static", "heading", "divider", "button"].includes(field.type)) continue;
        if (typeof field.defaultValueExpression === "string" && field.defaultValueExpression.trim() !== "") result.push(field);
      }
    };
    visit(fields);
    return result;
  }

  private applyDefaultsToFields(fields: FormField[], target: Record<string, unknown>, scope?: SectionScope): void {
    for (const field of fields) {
      if (field.type === "repeater") {
        if (target[field.key] === undefined) target[field.key] = [];
        else if (!Array.isArray(target[field.key])) target[field.key] = [];
        continue;
      }
      if (field.type === "group") {
        this.applyDefaultsToFields(field.children ?? [], target, scope);
        continue;
      }
      if (["html", "static", "heading", "divider", "button"].includes(field.type)) continue;
      if (target[field.key] === undefined) {
        const value = this.fieldDefaults(field, scope);
        if (value !== undefined) target[field.key] = value;
      }
    }
    // Expression defaults may reference other expression defaults; settle them
    // in repeated passes regardless of field order.
    const expressionFields = this.expressionDefaultFields(fields);
    for (let round = 0; round < 4 && expressionFields.length > 0; round += 1) {
      let changed = false;
      for (const field of expressionFields) {
        const next = this.evaluateValue(field.defaultValueExpression, scope);
        if (next !== undefined && JSON.stringify(next) !== JSON.stringify(target[field.key])) {
          target[field.key] = cloneValue(next);
          changed = true;
        }
      }
      if (!changed) break;
    }
  }

  private applyDefaults(): void {
    this.values = {};
    for (const section of this.form.sections) this.applyDefaultsToFields(section.fields, this.values);
  }

  private refineExpressionDefaults(excluded: Set<string>): void {
    const fields = this.form.sections.flatMap((section) => this.expressionDefaultFields(section.fields));
    for (let round = 0; round < 4 && fields.length > 0; round += 1) {
      let changed = false;
      for (const field of fields) {
        if (excluded.has(field.key)) continue;
        const next = this.evaluateValue(field.defaultValueExpression);
        if (next !== undefined && JSON.stringify(next) !== JSON.stringify(this.values[field.key])) {
          this.values[field.key] = cloneValue(next);
          changed = true;
        }
      }
      if (!changed) break;
    }
  }

  private newRepeatInstance(field: FormField): Record<string, unknown> {
    const instance: Record<string, unknown> = {};
    this.applyDefaultsToFields(field.children ?? [], instance, instance);
    return instance;
  }

  getValues(): Record<string, unknown> {
    return cloneValue(this.values);
  }

  getRawValues(): Record<string, unknown> {
    return this.values;
  }

  getField(key: string): FormField | undefined {
    return this.fields.get(key);
  }

  private valueFromScope(scope: SectionScope, key: string): { found: boolean; value: unknown } {
    if (scope && Object.prototype.hasOwnProperty.call(scope, key)) return { found: true, value: scope[key] };
    if (Object.prototype.hasOwnProperty.call(this.values, key)) return { found: true, value: this.values[key] };
    if (key.includes(".")) {
      let current: unknown = scope && Object.keys(scope).length ? scope : this.values;
      let found = true;
      for (const segment of key.split(".")) {
        if (current && typeof current === "object" && segment in (current as Record<string, unknown>)) {
          current = (current as Record<string, unknown>)[segment];
        } else {
          found = false;
          break;
        }
      }
      if (found) return { found: true, value: current };
    }
    return { found: false, value: undefined };
  }

  private computedSource(field: FormField): string | undefined {
    if (field.type === "calculated" || field.type === "hidden" || field.readOnly) {
      return field.formula ?? field.defaultValueExpression;
    }
    return undefined;
  }

  getValue(key: string, scope?: SectionScope): unknown {
    const field = this.fields.get(key);
    const source = field ? this.computedSource(field) : undefined;
    if (field && source) return this.evaluateValue(source, scope);
    return this.valueFromScope(scope, key).value;
  }

  private applyLookupResultMapping(field: FormField, value: unknown): void {
    const mapping = field.lookup?.resultMapping;
    if (!mapping || value === undefined || value === null || value === "") return;
    const choices = this.getFieldChoices(field);
    if (choices.length === 0) return;
    const selected = Array.isArray(value) ? value : [value];
    const selectedStrings = selected.map((item) => String(item ?? ""));
    const matched = choices.find(
      (choice) => selectedStrings.includes(choice.value) || selectedStrings.includes(choice.label),
    );
    if (!matched) return;
    for (const [target, source] of Object.entries(mapping)) {
      if (!target || !source) continue;
      let mapped: unknown;
      if (source === "label" || source === "display") mapped = matched.label;
      else if (source === "value") mapped = matched.value;
      else mapped = matched.fields?.[source];
      const targetField = this.fields.get(target);
      if (targetField) {
        this.values[target] = cloneValue(this.normalizeValue(targetField, mapped));
      } else {
        this.variables.set(target, cloneValue(mapped));
      }
    }
  }

  setValue(key: string, value: unknown, scope?: SectionScope): void {
    const field = this.fields.get(key);
    const normalized = this.normalizeValue(field, value);
    if (scope) scope[key] = normalized;
    else this.values[key] = normalized;
    if (field?.lookup) this.applyLookupResultMapping(field, normalized);
    this.emit();
  }

  /** Apply several top-level values with a single change notification. */
  setValues(patch: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(patch)) {
      const field = this.fields.get(key);
      const normalized = this.normalizeValue(field, value);
      this.values[key] = cloneValue(normalized);
      if (field?.lookup) this.applyLookupResultMapping(field, normalized);
    }
    this.emit();
  }

  private resolveOutputValues(fields: FormField[], values: Record<string, unknown>): void {
    for (const field of fields) {
      if (field.type === "group") {
        this.resolveOutputValues(field.children ?? [], values);
        continue;
      }
      if (field.type === "repeater") {
        const instances = values[field.key];
        if (Array.isArray(instances)) {
          for (const instance of instances) {
            if (instance && typeof instance === "object") {
              this.resolveOutputValues(field.children ?? [], instance as Record<string, unknown>);
            }
          }
        }
        continue;
      }
      if (!isAllowOtherField(field)) continue;
      const companion = otherFieldKey(field.key);
      const otherText = values[companion];
      if (Object.prototype.hasOwnProperty.call(values, field.key)) {
        values[field.key] = resolveAllowOtherValue(field, values[field.key], otherText);
      }
      delete values[companion];
    }
  }

  /** Values with calculated/hidden/read-only formula fields resolved (including inside repeaters). */
  getResolvedValues(): Record<string, unknown> {
    const values = cloneValue(this.values);
    for (const [key, field] of this.fields) {
      if (this.computedSource(field)) {
        const computed = this.getValue(key);
        if (computed !== undefined) values[key] = cloneValue(computed);
      }
    }
    for (const [key, field] of this.fields) {
      if (field.type === "repeater") values[key] = cloneValue(this.repeaterValuesWithComputed(field));
    }
    for (const section of this.form.sections) this.resolveOutputValues(section.fields, values);
    return values;
  }

  /** Restore default values plus the engine's initial values (or the supplied values). */
  resetValues(values?: Record<string, unknown>): void {
    if (values !== undefined) this.initialValues = cloneValue(values);
    this.applyDefaults();
    for (const [key, value] of Object.entries(this.initialValues)) {
      this.values[key] = cloneValue(this.normalizeValue(this.fields.get(key), value));
    }
    this.refineExpressionDefaults(new Set(Object.keys(this.initialValues)));
    this.emit();
  }

  /** Enclosing repeater keys for a field (outermost first); empty for top-level fields. */
  getFieldRepeaterChain(fieldKey: string): string[] {
    return [...(this.fieldScopes.get(fieldKey) ?? [])];
  }

  /**
   * Scope object for a field inside a repeater, selecting an instance. A number
   * selects the innermost repeater instance (outer levels default to 0); an
   * array supplies outer-to-inner instance indices for nested repeaters.
   */
  getFieldScope(fieldKey: string, instance?: number | number[]): SectionScope {
    const chain = this.fieldScopes.get(fieldKey);
    if (!chain || chain.length === 0) return undefined;
    const indices = Array.isArray(instance) ? instance : [];
    const innermost = typeof instance === "number" ? instance : 0;
    let scope: Record<string, unknown> | undefined;
    for (let depth = 0; depth < chain.length; depth += 1) {
      const repeaterKey = chain[depth]!;
      const list = scope ? scope[repeaterKey] : this.values[repeaterKey];
      const index = indices.length > depth ? indices[depth]! : depth === chain.length - 1 ? innermost : 0;
      const item = Array.isArray(list) ? list[index] : undefined;
      if (!item || typeof item !== "object") return undefined;
      scope = item as Record<string, unknown>;
    }
    return scope;
  }

  /** Set a field value, optionally selecting a repeater instance. Rejects unknown fields/repeater scopes. */
  setFieldValue(fieldKey: string, value: unknown, instance?: number): boolean {
    const field = this.fields.get(fieldKey);
    if (!field) return false;
    const normalized = this.normalizeValue(field, value);
    const chain = this.fieldScopes.get(fieldKey);
    if (chain && chain.length > 0) {
      const scope = this.getFieldScope(fieldKey, instance);
      if (!scope) return false;
      scope[fieldKey] = cloneValue(normalized);
    } else {
      if (instance !== undefined) return false;
      this.values[fieldKey] = cloneValue(normalized);
    }
    if (field.lookup) this.applyLookupResultMapping(field, normalized);
    this.emit();
    return true;
  }

  getRepeaterInstances(key: string): Array<Record<string, unknown>> {
    const field = this.fields.get(key);
    if (!field || field.type !== "repeater") return [];
    const existing = this.values[key];
    if (Array.isArray(existing)) return existing as Array<Record<string, unknown>>;
    const created: Array<Record<string, unknown>> = [];
    this.values[key] = created;
    return created;
  }

  addRepeaterItem(key: string): boolean {
    const field = this.fields.get(key);
    if (!field || field.type !== "repeater") return false;
    const instances = this.getRepeaterInstances(key);
    if (field.maxItems !== undefined && instances.length >= field.maxItems) return false;
    instances.push(this.newRepeatInstance(field));
    this.emit();
    return true;
  }

  removeRepeaterItem(key: string, index: number): boolean {
    const field = this.fields.get(key);
    if (!field || field.type !== "repeater") return false;
    const instances = this.getRepeaterInstances(key);
    if (index < 0 || index >= instances.length) return false;
    if (field.minItems !== undefined && instances.length <= field.minItems) return false;
    instances.splice(index, 1);
    this.emit();
    return true;
  }

  private context(scope?: SectionScope): CrownFormulaContext {
    const resolve = (path: string): unknown => {
      const field = this.fields.get(path);
      const computedSource = field ? this.computedSource(field) : undefined;
      if (field && computedSource) return this.evaluateValue(computedSource, scope);
      if (field?.type === "group") return this.groupValuesWithComputed(field, scope);
      if (scope && Object.prototype.hasOwnProperty.call(scope, path)) return scope[path];
      if (Object.prototype.hasOwnProperty.call(this.values, path)) {
        if (field?.type === "repeater") return this.repeaterValuesWithComputed(field);
        return this.values[path];
      }
      const scoped = this.valueFromScope(scope, path);
      if (scoped.found) return scoped.value;
      if (field?.type === "repeater") return this.repeaterValuesWithComputed(field);
      if (Object.prototype.hasOwnProperty.call(this.tokens, path)) return this.tokens[path];
      return undefined;
    };
    return {
      resolve,
      functions: {
        variable: (args) => {
          const name = args[0];
          if (name === null || name === undefined) return undefined;
          const key = String(name);
          if (this.variables.has(key)) return cloneValue(this.variables.get(key));
          return args.length > 1 ? cloneValue(args[1]) : undefined;
        },
        ...this.customFunctions,
      },
      now: this.now,
      timeZone: this.timeZone,
      resolveToken: (name: string) => {
        const trimmed = String(name ?? "").trim();
        const queryMatch = /^querystring:(.+)$/i.exec(trimmed);
        if (queryMatch) {
          const key = queryMatch[1]!;
          if (Object.prototype.hasOwnProperty.call(this.query, key)) return this.query[key];
          if (Object.prototype.hasOwnProperty.call(this.tokens, key)) return this.tokens[key];
          if (Object.prototype.hasOwnProperty.call(this.tokens, trimmed)) return this.tokens[trimmed];
          return undefined;
        }
        const modifierMatch = /^(.+?):(.+)$/.exec(trimmed);
        if (modifierMatch) {
          const basePath = modifierMatch[1]!;
          const modifier = modifierMatch[2]!;
          const field = this.fields.get(basePath);
          if (field?.lookup || field?.options?.length) {
            const value = resolve(basePath);
            const choices = this.getFieldChoices(field);
            const selected = Array.isArray(value) ? value[0] : value;
            const choice = choices.find(
              (option) => option.value === selected || option.value === String(selected ?? ""),
            );
            if (choice) {
              if (modifier === "display" || modifier === "label") return choice.label;
              if (choice.fields && modifier in choice.fields) return choice.fields[modifier];
            }
          }
        }
        const direct = resolve(trimmed);
        if (direct !== undefined) return direct;
        if (Object.prototype.hasOwnProperty.call(this.query, trimmed)) return this.query[trimmed];
        return this.tokens[trimmed];
      },
      resolveDisplay: (path: string) => {
        const field = this.fields.get(path);
        const value = resolve(path);
        if (field) {
          if (isAllowOtherField(field) && isOtherSelected(field, value)) {
            const otherText = this.getValue(otherFieldKey(field.key), scope);
            const text = typeof otherText === "string" ? otherText.trim() : "";
            return text || fieldOtherLabel(field);
          }
          const choices = this.getFieldChoices(field);
          if (choices.length) {
            const choice = choices.find((option) => option.value === value || option.value === String(value ?? ""));
            if (choice) return choice.label;
          }
        }
        return value;
      },
      resolveLabel: (path: string) => this.fields.get(path)?.label ?? path,
    };
  }

  evaluateCondition(source: string | null | undefined, scope?: SectionScope): boolean {
    return evaluateCrownCondition(source, this.context(scope), true);
  }

  /**
   * Materialise a group/subform container as an object of its non-empty child
   * values. Conditions such as `{Subform} isnt ''` become `notEmpty(Subform)`,
   * so an all-blank group resolves to `{}` (empty) and a filled group resolves
   * to an object with its populated children.
   */
  private groupValuesWithComputed(field: FormField, scope?: SectionScope): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    const hasContent = (value: unknown): boolean => {
      if (value === undefined || value === null || value === "" || value === false) return false;
      if (Array.isArray(value)) return value.length > 0;
      if (typeof value === "object") return Object.keys(value as object).length > 0;
      return true;
    };
    for (const child of field.children ?? []) {
      if (child.type === "group") {
        const nested = this.groupValuesWithComputed(child, scope);
        if (Object.keys(nested).length > 0) result[child.key] = nested;
        continue;
      }
      if (child.type === "repeater") {
        const rows = this.repeaterValuesWithComputed(child);
        if (rows.length > 0) result[child.key] = rows;
        continue;
      }
      if (["html", "static", "heading", "divider", "button"].includes(child.type)) continue;
      const source = this.computedSource(child);
      let value: unknown;
      if (source) {
        value = this.evaluateValue(source, scope);
      } else if (scope && Object.prototype.hasOwnProperty.call(scope, child.key)) {
        value = scope[child.key];
      } else if (Object.prototype.hasOwnProperty.call(this.values, child.key)) {
        value = this.values[child.key];
      } else {
        value = this.fieldDefaults(child, scope);
      }
      if (hasContent(value)) result[child.key] = cloneValue(value);
    }
    return result;
  }

  private repeaterValuesWithComputed(field: FormField): unknown[] {
    const raw = this.values[field.key];
    if (!Array.isArray(raw)) return [];
    return raw.map((entry) => {
      if (!entry || typeof entry !== "object") return entry;
      const instance = { ...(entry as Record<string, unknown>) };
      for (const child of field.children ?? []) {
        const source = this.computedSource(child);
        if (source) {
          const computed = this.evaluateValue(source, instance);
          if (computed !== undefined) instance[child.key] = computed;
        }
      }
      return instance;
    });
  }

  private evaluationDepth = 0;

  evaluateValue(source: string | null | undefined, scope?: SectionScope): unknown {
    if (typeof source !== "string" || source.trim() === "") return undefined;
    if (this.evaluationDepth > 24) return undefined;
    this.evaluationDepth += 1;
    try {
      return evaluateCrownFormula(source, this.context(scope));
    } catch {
      return undefined;
    } finally {
      this.evaluationDepth -= 1;
    }
  }

  isSectionVisible(section: FormSection): boolean {
    const override = this.sectionOverrides.get(section.id);
    if (override !== undefined) return override;
    if (section.visibleWhen && !this.evaluateCondition(section.visibleWhen)) return false;
    return true;
  }

  getVisibleSections(): FormSection[] {
    return this.form.sections.filter((section) => this.isSectionVisible(section));
  }

  isFieldVisible(field: FormField, scope?: SectionScope): boolean {
    const override = this.fieldOverrides.get(field.key)?.visible;
    if (override !== undefined) return override;
    if (field.hidden) return false;
    if (field.visibleWhen && !this.evaluateCondition(field.visibleWhen, scope)) return false;
    return true;
  }

  isFieldRequired(field: FormField, scope?: SectionScope): boolean {
    const override = this.fieldOverrides.get(field.key)?.required;
    if (override !== undefined) return override;
    if (field.required) return true;
    return Boolean(field.requiredWhen && this.evaluateCondition(field.requiredWhen, scope));
  }

  isFieldReadOnly(field: FormField, scope?: SectionScope): boolean {
    const override = this.fieldOverrides.get(field.key)?.readOnly;
    if (override !== undefined) return override;
    if (field.readOnly) return true;
    return Boolean(field.readOnlyWhen && this.evaluateCondition(field.readOnlyWhen, scope));
  }

  getFieldHint(field: FormField): string | undefined {
    const override = this.fieldOverrides.get(field.key)?.hint;
    if (override !== undefined) return override;
    return field.hint ?? field.description;
  }

  /* ---------------------------------------------------------------------- */
  /* Script-level runtime state (used by the JavaScript API)                 */
  /* ---------------------------------------------------------------------- */

  getFieldOverrides(key: string): FormFieldOverrides | undefined {
    const overrides = this.fieldOverrides.get(key);
    return overrides ? { ...overrides } : undefined;
  }

  /** Set or clear runtime overrides for a field. Undefined properties clear their override. */
  setFieldOverride(key: string, patch: FormFieldOverrides): boolean {
    if (!this.fields.has(key)) return false;
    const next: FormFieldOverrides = { ...(this.fieldOverrides.get(key) ?? {}) };
    for (const property of ["visible", "readOnly", "required", "hint"] as const) {
      if (Object.prototype.hasOwnProperty.call(patch, property)) {
        const value = patch[property];
        if (value === undefined) delete next[property];
        else (next as Record<string, unknown>)[property] = value;
      }
    }
    if (Object.keys(next).length === 0) this.fieldOverrides.delete(key);
    else this.fieldOverrides.set(key, next);
    this.emit();
    return true;
  }

  clearFieldOverrides(key?: string): void {
    if (key === undefined) this.fieldOverrides.clear();
    else this.fieldOverrides.delete(key);
    this.emit();
  }

  setSectionVisibleOverride(sectionId: string, visible: boolean | undefined): boolean {
    if (!this.form.sections.some((section) => section.id === sectionId)) return false;
    if (visible === undefined) this.sectionOverrides.delete(sectionId);
    else this.sectionOverrides.set(sectionId, visible);
    this.emit();
    return true;
  }

  getSectionVisibleOverride(sectionId: string): boolean | undefined {
    return this.sectionOverrides.get(sectionId);
  }

  clearSectionOverrides(sectionId?: string): void {
    if (sectionId === undefined) this.sectionOverrides.clear();
    else this.sectionOverrides.delete(sectionId);
    this.emit();
  }

  getVariable(name: string, fallback?: unknown): unknown {
    return this.variables.has(name) ? cloneValue(this.variables.get(name)) : fallback;
  }

  setVariable(name: string, value: unknown): void {
    if (value === undefined) this.variables.delete(name);
    else this.variables.set(name, cloneValue(value));
    this.emit();
  }

  deleteVariable(name: string): void {
    if (this.variables.delete(name)) this.emit();
  }

  getVariables(): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [name, value] of this.variables) result[name] = cloneValue(value);
    return result;
  }

  registerFunction(name: string, fn: CrownFormulaFunction): void {
    this.customFunctions[name] = fn;
    this.emit();
  }

  unregisterFunction(name: string): void {
    delete this.customFunctions[name];
    this.emit();
  }

  getFunctionNames(): string[] {
    return Object.keys(this.customFunctions);
  }

  registerValidator(fieldKey: string, id: string, validator: FormFieldValidator, message?: string): boolean {
    if (!this.fields.has(fieldKey) || !id) return false;
    let entries = this.validators.get(fieldKey);
    if (!entries) {
      entries = new Map();
      this.validators.set(fieldKey, entries);
    }
    entries.set(id, { validator, message });
    return true;
  }

  unregisterValidator(fieldKey: string, id: string): boolean {
    const entries = this.validators.get(fieldKey);
    if (!entries) return false;
    const removed = entries.delete(id);
    if (entries.size === 0) this.validators.delete(fieldKey);
    return removed;
  }

  clearValidators(fieldKey?: string): void {
    if (fieldKey === undefined) this.validators.clear();
    else this.validators.delete(fieldKey);
  }

  getValidatorIds(fieldKey: string): string[] {
    return [...(this.validators.get(fieldKey)?.keys() ?? [])];
  }

  /** Set (or clear, with an empty message) a script-driven validation error on a field. */
  setFieldError(fieldKey: string, message: string, id = "script"): boolean {
    if (!this.fields.has(fieldKey) || !id) return false;
    const trimmed = message.trim();
    if (trimmed === "") return this.clearFieldError(fieldKey, id);
    let entries = this.scriptErrors.get(fieldKey);
    if (!entries) {
      entries = new Map();
      this.scriptErrors.set(fieldKey, entries);
    }
    entries.set(id, trimmed);
    this.emit();
    return true;
  }

  /** Clear one script error (`id` omitted clears every script error on the field). */
  clearFieldError(fieldKey: string, id?: string): boolean {
    const entries = this.scriptErrors.get(fieldKey);
    if (!entries) return false;
    const removed = id === undefined ? (this.scriptErrors.delete(fieldKey), true) : entries.delete(id);
    if (id !== undefined && entries.size === 0) this.scriptErrors.delete(fieldKey);
    if (removed) this.emit();
    return removed;
  }

  clearScriptErrors(fieldKey?: string): void {
    if (fieldKey === undefined) this.scriptErrors.clear();
    else this.scriptErrors.delete(fieldKey);
    this.emit();
  }

  getFieldErrors(fieldKey: string): Record<string, string> {
    const entries = this.scriptErrors.get(fieldKey);
    return entries ? Object.fromEntries(entries) : {};
  }

  /** Script errors as validation errors for preview/summary (does not run declarative validation). */
  getScriptValidationErrors(): FormValidationError[] {
    const errors: FormValidationError[] = [];
    for (const section of this.form.sections) {
      if (!this.isSectionVisible(section)) continue;
      walkFormFields(section.fields, (field) => {
        const entries = this.scriptErrors.get(field.key);
        if (!entries) return;
        for (const message of entries.values()) {
          errors.push({
            key: field.key,
            fieldKey: field.key,
            message,
            sectionId: section.id,
            sectionTitle: section.title,
            targetId: fieldDomId(field.key),
          });
        }
      });
    }
    return errors;
  }

  private scriptValidatorMessages(field: FormField): string[] {
    const entries = this.scriptErrors.get(field.key);
    return entries ? [...entries.values()] : [];
  }

  private customValidatorMessages(field: FormField, value: unknown, scope: SectionScope, sectionId: string): string[] {
    const entries = this.validators.get(field.key);
    if (!entries || entries.size === 0) return [];
    const messages: string[] = [];
    for (const entry of entries.values()) {
      let result: boolean | string | string[] | null | undefined | void;
      try {
        result = entry.validator(value, {
          field,
          fieldKey: field.key,
          sectionId,
          values: this.getValues(),
          instance: scope,
          engine: this,
        });
      } catch (error) {
        messages.push(entry.message ?? (error instanceof Error ? error.message : "Enter a valid value"));
        continue;
      }
      if (result === false) {
        messages.push(entry.message ?? `${field.label || field.key} is not valid`);
      } else if (typeof result === "string" && result.trim() !== "") {
        messages.push(result);
      } else if (Array.isArray(result)) {
        for (const item of result) if (typeof item === "string" && item.trim() !== "") messages.push(item);
      }
    }
    return messages;
  }

  private message(key: string, fallback: string, params?: Record<string, string | number>): string {
    const messages = this.form.metadata?.messages;
    return translateMessage(
      messages && typeof messages === "object" ? (messages as Record<string, unknown>) : undefined,
      key,
      fallback,
      params,
    );
  }

  private requiredMessage(field: FormField): string {
    const label = field.label || field.key;
    if (field.requiredMessage && field.requiredMessage.trim() !== "") {
      return field.requiredMessage;
    }
    if (field.type === "checkbox" && !field.allowOther) {
      return this.message("validation.required.checkbox", `Select ${label} to continue`, { label });
    }
    if (["radio", "checkboxes", "select", "ranking"].includes(field.type) || field.allowOther) {
      return this.message("validation.required.select", `Select ${label}`, { label });
    }
    if (isFileFieldType(field.type)) return this.message("validation.required.upload", `Upload ${label}`, { label });
    if (field.type === "signature") return this.message("validation.required.signature", `Sign ${label}`, { label });
    if (field.type === "rating") return this.message("validation.required.rating", `Choose a rating for ${label}`, { label });
    if (field.type === "matrix") return this.message("validation.required.matrix", `Complete ${label}`, { label });
    if (field.type === "address") return this.message("validation.required.address", `Enter ${label}`, { label });
    return this.message("validation.required", `Enter ${label}`, { label });
  }

  private evaluateValidationBound(expression: string | undefined, fallback: number | string | undefined, scope?: SectionScope): number | undefined {
    if (typeof expression === "string" && expression.trim() !== "") {
      const evaluated = this.evaluateValue(expression, scope);
      if (evaluated !== null && evaluated !== undefined && evaluated !== "") {
        const numeric = Number(evaluated);
        if (Number.isFinite(numeric)) return numeric;
      }
      return undefined;
    }
    if (typeof fallback === "number" && Number.isFinite(fallback)) return fallback;
    if (typeof fallback === "string" && fallback.trim() !== "" && Number.isFinite(Number(fallback))) return Number(fallback);
    return undefined;
  }

  private validateValue(field: FormField, value: unknown, scope?: SectionScope): string | null {
    if (field.type === "group" || field.type === "repeater") return null;
    if (["html", "static", "heading", "divider", "button", "hidden"].includes(field.type)) return null;
    const required = this.isFieldRequired(field, scope);
    if (field.type === "checkbox" && !field.allowOther) {
      if (required && value !== true) return this.requiredMessage(field);
      return null;
    }
    if (required && isEmptyFieldValue(value)) return this.requiredMessage(field);
    if (isEmptyFieldValue(value)) return null;
    if (isAllowOtherField(field) && isOtherSelected(field, value)) {
      const otherText = this.getValue(otherFieldKey(field.key), scope);
      const hasOtherText = typeof otherText === "string" && otherText.trim() !== "";
      if (!hasOtherText && required) {
        return this.message(
          "validation.required.other",
          otherRequiredMessage(field),
          { label: fieldOtherLabel(field) },
        );
      }
    }
    const rules: FormValidation = field.validation ?? {};

    if (rules.custom) {
      if (!this.evaluateCondition(rules.custom, scope)) {
        return this.message("validation.custom", rules.customMessage || "Enter a valid value");
      }
    }
    const text = value === null || value === undefined ? "" : String(value);
    if (rules.pattern) {
      try {
        const flags = (rules.patternFlags ?? "").replace(/[gy]/g, "");
        if (!new RegExp(rules.pattern, flags).test(text)) {
          return this.message("validation.pattern", rules.patternMessage || "Enter a value in the correct format");
        }
      } catch {
        // An invalid configured pattern is a definition problem; do not block submission.
      }
    }
    if (rules.minLength !== undefined && text.length < rules.minLength) {
      return this.message("validation.minLength", rules.minLengthMessage || `Enter at least ${rules.minLength} characters`, {
        min: rules.minLength,
      });
    }
    if (rules.maxLength !== undefined && text.length > rules.maxLength) {
      return this.message("validation.maxLength", rules.maxLengthMessage || `Enter no more than ${rules.maxLength} characters`, {
        max: rules.maxLength,
      });
    }
    if (field.type === "email" && !rules.pattern && !EMAIL_PATTERN.test(text)) {
      return this.message(
        "validation.email",
        rules.patternMessage || "Enter an email address in the correct format, like name@example.com",
      );
    }
    if (field.type === "phone" && !rules.pattern && !PHONE_PATTERN.test(text)) {
      return this.message(
        "validation.phone",
        rules.patternMessage || "Enter a telephone number in the correct format",
      );
    }
    if (field.type === "url" && !rules.pattern && !isValidWebUrl(text)) {
      return this.message(
        "validation.url",
        rules.patternMessage || "Enter a web address in the correct format, like https://example.com",
      );
    }
    if (field.type === "rating") {
      const rating = fieldRatingConfig(field);
      const numericRating = Number(text);
      if (!Number.isFinite(numericRating) || !Number.isInteger(numericRating) || numericRating < rating.min || numericRating > rating.max) {
        return this.message(
          "validation.rating",
          rules.ratingMessage || `Choose a rating between ${rating.min} and ${rating.max}`,
          { min: rating.min, max: rating.max },
        );
      }
    }
    if (field.type === "matrix") {
      const matrix = fieldMatrixConfig(field);
      if (matrix.rows.length > 0 && matrix.columns.length > 0) {
        const answers = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
        for (const row of matrix.rows) {
          const answer = answers[row.value];
          if (isEmptyFieldValue(answer)) {
            return this.message(
              "validation.matrix",
              rules.matrixMessage || `Choose an answer for "${row.label}"`,
              { row: row.label },
            );
          }
        }
      }
    }
    if (field.type === "address") {
      const address = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      for (const subfield of fieldAddressFields(field)) {
        if (subfield.required === false) continue;
        if ((subfield.required === true || ["line1", "town", "postcode"].includes(subfield.key)) && isEmptyFieldValue(address[subfield.key])) {
          return this.message(
            "validation.address",
            rules.addressMessage || `Enter ${subfield.label.toLowerCase()}`,
            { label: subfield.label.toLowerCase() },
          );
        }
      }
    }
    if (field.type === "signature" && typeof value !== "string") {
      return this.message("validation.signature", rules.signatureMessage || "Sign using the signature pad");
    }
    if (field.type === "payment" && typeof value !== "string") {
      return this.message("validation.payment", rules.paymentMessage || "Complete the payment");
    }
    if (field.type === "range" && field.range?.step !== undefined) {
      const numericRange = Number(text);
      const range = fieldRangeConfig(field);
      if (Number.isFinite(numericRange) && range.step > 0) {
        const steps = (numericRange - range.min) / range.step;
        if (Math.abs(steps - Math.round(steps)) > 1e-6) {
          return this.message("validation.step", rules.stepMessage || `Enter a value in steps of ${range.step}`, {
            step: range.step,
          });
        }
      }
    }
    if (rules.min !== undefined || rules.max !== undefined || rules.minExpression !== undefined || rules.maxExpression !== undefined) {
      const numeric = Number(text);
      if (Number.isFinite(numeric)) {
        const min = this.evaluateValidationBound(rules.minExpression, rules.min, scope);
        const max = this.evaluateValidationBound(rules.maxExpression, rules.max, scope);
        if (min !== undefined && numeric < min) {
          return this.message("validation.min", rules.minMessage || `Enter a value of ${min} or more`, { min });
        }
        if (max !== undefined && numeric > max) {
          return this.message("validation.max", rules.maxMessage || `Enter a value of ${max} or less`, { max });
        }
      }
    }
    if (rules.minSelected !== undefined || rules.maxSelected !== undefined || rules.minLength !== undefined || rules.maxLength !== undefined) {
      const selected = Array.isArray(value) ? value.length : 0;
      if (Array.isArray(value)) {
        if (rules.minSelected !== undefined && selected < rules.minSelected) {
          return this.message(
            "validation.minSelected",
            rules.minSelectedMessage || `Select at least ${rules.minSelected} options`,
            { min: rules.minSelected },
          );
        }
        if (rules.maxSelected !== undefined && selected > rules.maxSelected) {
          return this.message(
            "validation.maxSelected",
            rules.maxSelectedMessage || `Select no more than ${rules.maxSelected} options`,
            { max: rules.maxSelected },
          );
        }
      }
    }
    if (isFileFieldType(field.type)) {
      const files = arrayFiles(value);
      if (rules.maxFiles !== undefined && files.length > rules.maxFiles) {
        return rules.maxFilesMessage || `You can upload a maximum of ${rules.maxFiles} files`;
      }
      const acceptRule = rules.accept?.length ? rules.accept : field.type === "image" ? ["image/*"] : [];
      if (acceptRule.length) {
        const accept = acceptRule.map((entry) => entry.trim().toLowerCase());
        for (const file of files) {
          const name = (file.name ?? "").toLowerCase();
          const type = (file.type ?? "").toLowerCase();
          const allowed = accept.some(
            (entry) =>
              (entry.startsWith(".") && name.endsWith(entry)) ||
              (entry.endsWith("/*") && type.startsWith(entry.slice(0, -1))) ||
              type === entry,
          );
          if (!allowed) return rules.fileTypeMessage || "Choose a file in the correct format";
        }
      }
      if (rules.maxFileSizeMb !== undefined) {
        for (const file of files) {
          if (typeof file.size === "number" && file.size > rules.maxFileSizeMb * 1024 * 1024) {
            return rules.maxFileSizeMessage || `The file must be smaller than ${rules.maxFileSizeMb}MB`;
          }
        }
      }
    }
    return null;
  }

  validateField(field: FormField, scope?: SectionScope, section?: FormSection): FormValidationError[] {
    const errors: FormValidationError[] = [];
    const sectionId = section?.id ?? "";
    const sectionTitle = section?.title ?? "";
    if (!this.isFieldVisible(field, scope)) return errors;
    const push = (message: string, key: string = field.key, path?: string): void => {
      errors.push({
        key: `${path ? `${path}.` : ""}${key}`,
        fieldKey: key,
        message,
        sectionId,
        sectionTitle,
        targetId: fieldDomId(key),
        path,
      });
    };

    if (field.type === "group") {
      for (const child of field.children ?? []) {
        errors.push(...this.validateField(child, scope, section));
      }
      for (const message of this.customValidatorMessages(field, this.getValue(field.key, scope), scope, sectionId)) {
        push(message, field.key);
      }
      for (const message of this.scriptValidatorMessages(field)) {
        push(message, field.key);
      }
      return errors;
    }
    if (field.type === "repeater") {
      const instances = Array.isArray(scope ? scope[field.key] : this.values[field.key])
        ? ((scope ? scope[field.key] : this.values[field.key]) as Array<Record<string, unknown>>)
        : [];
      if (this.isFieldRequired(field, scope) && instances.length === 0) {
        push(field.requiredMessage || `Add at least one ${field.label || field.key}`, field.key);
      }
      if (field.minItems !== undefined && instances.length < field.minItems) {
        push(field.minItemsMessage || `Add at least ${field.minItems} ${field.label || field.key}`, field.key);
      }
      if (field.maxItems !== undefined && instances.length > field.maxItems) {
        push(field.maxItemsMessage || `Add no more than ${field.maxItems} ${field.label || field.key}`, field.key);
      }
      instances.forEach((instance, index) => {
        for (const child of field.children ?? []) {
          const childErrors = this.validateField(child, instance, section);
          for (const error of childErrors) {
            errors.push({ ...error, key: `${field.key}[${index}].${error.key}`, path: `${field.key}[${index}]` });
          }
        }
      });
      for (const message of this.customValidatorMessages(field, this.getValue(field.key, scope), scope, sectionId)) {
        push(message, field.key);
      }
      for (const message of this.scriptValidatorMessages(field)) {
        push(message, field.key);
      }
      return errors;
    }
    const value = this.getValue(field.key, scope);
    const message = this.validateValue(field, value, scope);
    if (message) push(message, field.key);
    for (const customMessage of this.customValidatorMessages(field, value, scope, sectionId)) {
      push(customMessage, field.key);
    }
    for (const scriptMessage of this.scriptValidatorMessages(field)) {
      push(scriptMessage, field.key);
    }
    return errors;
  }

  /* ---------------------------------------------------------------------- */
  /* Multi-stage flows                                                       */
  /* ---------------------------------------------------------------------- */

  getFlow(): FormFlow | undefined {
    return this.form.flow;
  }

  getStage(stageId: string | null | undefined): FormStage | undefined {
    if (!stageId) return undefined;
    return this.form.flow?.stages.find((stage) => stage.id === stageId);
  }

  getSection(sectionId: string | null | undefined): FormSection | undefined {
    if (!sectionId) return undefined;
    return this.form.sections.find((section) => section.id === sectionId);
  }

  /** Resolve the next stage id using routes in order, then `next` as fallback. */
  getNextStageId(stageId: string): string | null {
    const stage = this.getStage(stageId);
    if (!stage) return null;
    for (const route of stage.routes ?? []) {
      if (!route.when || this.evaluateCondition(route.when)) return route.next;
    }
    if (stage.type === "condition" && stage.condition && !(stage.routes?.length)) {
      return this.evaluateCondition(stage.condition) ? stage.next ?? null : null;
    }
    return stage.next ?? null;
  }

  private appendFlowPath(
    startStageId: string | null,
    path: FormStage[],
    visited: Set<string>,
    options: { stopBeforeStageId?: string | null; depth?: number } = {},
  ): void {
    const stopBefore = options.stopBeforeStageId ?? null;
    const depth = options.depth ?? 0;
    let current: string | null = startStageId;
    const localSeen = new Set<string>();
    while (current && path.length < 256 && !localSeen.has(current)) {
      if (stopBefore && current === stopBefore && depth > 0) break;
      if (visited.has(current)) break;
      const stage = this.getStage(current);
      if (!stage) break;
      localSeen.add(current);
      visited.add(current);
      path.push(stage);
      if (stage.type === "parallel" && (stage.branches?.length ?? 0) > 0 && depth < 8) {
        const joinId = this.getNextStageId(stage.id);
        for (const branch of stage.branches ?? []) {
          if (!branch || typeof branch.start !== "string" || !branch.start) continue;
          this.appendFlowPath(branch.start, path, visited, { stopBeforeStageId: joinId, depth: depth + 1 });
        }
        current = joinId;
        continue;
      }
      current = this.getNextStageId(stage.id);
    }
  }

  /** Follow the active flow path from a start stage (defaults to `flow.start`), expanding parallel branches in declared order. */
  resolveFlowPath(startStageId?: string): FormStage[] {
    const flow = this.form.flow;
    if (!flow) return [];
    const path: FormStage[] = [];
    this.appendFlowPath(startStageId ?? flow.start, path, new Set<string>(), { depth: 0 });
    return path;
  }

  private collectParallelBranchProgress(path: FormStage[]): FormFlowBranchProgress[] {
    const activeIds = new Set(path.map((stage) => stage.id));
    const progress: FormFlowBranchProgress[] = [];
    for (const stage of path) {
      if (stage.type !== "parallel" || !stage.branches?.length) continue;
      const joinId = this.getNextStageId(stage.id);
      for (const branch of stage.branches) {
        if (!branch || typeof branch.start !== "string" || !branch.start) continue;
        const branchStages: FormStage[] = [];
        this.appendFlowPath(branch.start, branchStages, new Set<string>(), {
          stopBeforeStageId: joinId,
          depth: 1,
        });
        const activeBranchStages = branchStages.filter((candidate) => activeIds.has(candidate.id));
        progress.push({
          parallelStageId: stage.id,
          branchId: branch.id,
          ...(branch.title ? { title: branch.title } : {}),
          startStageId: branch.start,
          path: activeBranchStages.map((candidate) => candidate.id),
          formStageIds: activeBranchStages.filter((candidate) => this.isVisibleFormStage(candidate)).map((candidate) => candidate.id),
        });
      }
    }
    return progress;
  }

  private isVisibleFormStage(stage: FormStage | undefined): boolean {
    if (!stage || stage.type !== "form" || !stage.sectionId) return false;
    const section = this.getSection(stage.sectionId);
    return Boolean(section && this.isSectionVisible(section));
  }

  /** First displayable form stage on the active path, skipping condition/action/parallel stages and expanding branches. */
  getInitialFormStageId(): string | null {
    if (!this.form.flow) return null;
    const path = this.resolveFlowPath();
    const first = path.find((stage) => this.isVisibleFormStage(stage));
    return first?.id ?? null;
  }

  /** Next displayable form stage, skipping non-form stages and walking parallel branches in order; null means check answers/end. */
  getNextFormStageId(afterStageId: string): string | null {
    const path = this.resolveFlowPath();
    const index = path.findIndex((stage) => stage.id === afterStageId);
    if (index >= 0) {
      for (let cursor = index + 1; cursor < path.length; cursor += 1) {
        const stage = path[cursor]!;
        if (this.isVisibleFormStage(stage)) return stage.id;
        if (stage.type === "confirmation" || stage.type === "redirect") return null;
      }
      return null;
    }
    const seen = new Set<string>();
    let current = this.getNextStageId(afterStageId);
    while (current && !seen.has(current) && seen.size < 128) {
      seen.add(current);
      const stage = this.getStage(current);
      if (!stage) return null;
      if (stage.type === "form") return this.isVisibleFormStage(stage) ? stage.id : null;
      if (stage.type === "confirmation" || stage.type === "redirect") return null;
      current = this.getNextStageId(stage.id);
    }
    return null;
  }

  getPreviousFormStageId(stageId: string): string | null {
    const path = this.resolveFlowPath();
    const index = path.findIndex((stage) => stage.id === stageId);
    if (index < 0) return null;
    for (let i = index - 1; i >= 0; i -= 1) {
      const stage = path[i]!;
      if (this.isVisibleFormStage(stage)) return stage.id;
    }
    return null;
  }

  getFlowProgress(stageId?: string): FormFlowProgress | null {
    const flow = this.form.flow;
    if (!flow) return null;
    const path = this.resolveFlowPath();
    let formStageIds = path.filter((stage) => this.isVisibleFormStage(stage)).map((stage) => stage.id);
    if (formStageIds.length === 0) {
      formStageIds = flow.stages.filter((stage) => this.isVisibleFormStage(stage)).map((stage) => stage.id);
    }
    const current = stageId ?? this.getInitialFormStageId() ?? formStageIds[0] ?? "";
    const index = formStageIds.indexOf(current);
    const parallelBranches = this.collectParallelBranchProgress(path).filter((branch) => branch.formStageIds.length > 0);
    return {
      step: index >= 0 ? index + 1 : 1,
      total: Math.max(formStageIds.length, 1),
      stageId: current,
      formStageIds,
      ...(parallelBranches.length > 0 ? { parallelBranches } : {}),
    };
  }

  /** Serializable summary of the active path (linearised branch stages) and active parallel branches. */
  getFlowSummary(): NonNullable<FormSubmitPayload["flow"]> | undefined {
    if (!this.form.flow) return undefined;
    const resolvedPath = this.resolveFlowPath();
    const branches = this.collectParallelBranchProgress(resolvedPath);
    return {
      path: resolvedPath.map((stage) => stage.id),
      ...(branches.length > 0
        ? {
            branches: branches.map((branch) => ({
              stageId: branch.parallelStageId,
              branchId: branch.branchId,
              ...(branch.title ? { title: branch.title } : {}),
              path: branch.path,
            })),
          }
        : {}),
    };
  }

  /** Actions attached to stages on the active path, respecting action `when` guards. */
  getActiveFlowActions(): FormAction[] {
    if (!this.form.flow) return [];
    const actions: FormAction[] = [];
    for (const stage of this.resolveFlowPath()) {
      for (const action of stage.actions ?? []) {
        if (!action.when || this.evaluateCondition(action.when)) actions.push(action);
      }
    }
    return actions;
  }

  validate(): FormValidationError[] {
    const errors: FormValidationError[] = [];
    const flow = this.form.flow;
    const activeSectionIds = flow
      ? new Set(this.resolveFlowPath().filter((stage) => stage.type === "form" && stage.sectionId).map((stage) => stage.sectionId!))
      : null;
    for (const section of this.form.sections) {
      if (activeSectionIds && !activeSectionIds.has(section.id)) continue;
      if (!this.isSectionVisible(section)) continue;
      if (section.validation && !this.evaluateCondition(section.validation)) {
        let sectionMessage = section.validationMessage || `Check ${section.title}`;
        if (section.validationMessageExpression) {
          const evaluated = this.evaluateValue(section.validationMessageExpression);
          if (evaluated !== null && evaluated !== undefined && String(evaluated) !== "") {
            sectionMessage = String(evaluated);
          }
        }
        errors.push({
          key: `section:${section.id}`,
          fieldKey: section.id,
          message: sectionMessage,
          sectionId: section.id,
          sectionTitle: section.title,
          targetId: `form-section-${section.id}`,
        });
      }
      for (const field of section.fields) {
        errors.push(...this.validateField(field, undefined, section));
      }
    }
    return errors;
  }

  validateSection(section: FormSection): FormValidationError[] {
    if (!this.isSectionVisible(section)) return [];
    const errors: FormValidationError[] = [];
    for (const field of section.fields) errors.push(...this.validateField(field, undefined, section));
    return errors;
  }

  displayValue(field: FormField, scope?: SectionScope): string {
    const value = this.getValue(field.key, scope);
    if (isEmptyFieldValue(value)) return "";
    if (field.type === "password") return "••••••••";
    if (field.type === "signature") return "Signed";
    if (field.type === "checkbox" && !field.allowOther) return value === true ? "Yes" : "No";
    if (field.type === "rating") return `${String(value)} / ${fieldRatingConfig(field).max}`;
    if (field.type === "matrix") {
      const matrix = fieldMatrixConfig(field);
      const answers = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      return matrix.rows
        .map((row) => {
          const raw = answers[row.value];
          const values = Array.isArray(raw) ? raw.map(String) : raw !== undefined && raw !== null ? [String(raw)] : [];
          const labels = values
            .map((item) => matrix.columns.find((column) => column.value === item)?.label ?? item)
            .filter(Boolean);
          return labels.length > 0 ? `${row.label}: ${labels.join(", ")}` : "";
        })
        .filter(Boolean)
        .join("; ");
    }
    if (field.type === "address") {
      const address = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      return fieldAddressFields(field)
        .map((subfield) => {
          const raw = address[subfield.key];
          return typeof raw === "string" ? raw.trim() : raw !== undefined && raw !== null ? String(raw).trim() : "";
        })
        .filter(Boolean)
        .join(", ");
    }
    if (field.type === "payment") {
      const payment = resolvePaymentFieldConfig(field.payment, (expression) => this.evaluateValue(expression, scope));
      return payment.amount ? `${payment.currency} ${payment.amount} paid` : "Paid";
    }
    const choices = this.getFieldChoices(field);
    if (choices.length) {
      const otherTextRaw = isAllowOtherField(field) ? this.getValue(otherFieldKey(field.key), scope) : undefined;
      const otherText = typeof otherTextRaw === "string" ? otherTextRaw.trim() : "";
      const otherLabel = fieldOtherLabel(field);
      const values = Array.isArray(value) ? value : [value];
      return values
        .map((item) => {
          const text = String(item ?? "");
          if (isAllowOtherField(field) && text === OTHER_CHOICE_VALUE) {
            return otherText ? `${otherLabel}: ${otherText}` : otherLabel;
          }
          return choices.find((option) => option.value === text)?.label ?? text;
        })
        .join(", ");
    }
    if (Array.isArray(value)) {
      if (value.length && value.every(isFileLike)) return value.map((file) => file.name ?? "File").join(", ");
      return value.map((item) => String(item)).join(", ");
    }
    if (typeof value === "boolean") return value ? "Yes" : "No";
    return String(value);
  }

  getSummary(sectionId?: string): FormSummaryRow[] {
    const rows: FormSummaryRow[] = [];
    const addField = (field: FormField, section: FormSection, scope?: SectionScope, path?: string, parentVisible = true): void => {
      if (!parentVisible || !this.isFieldVisible(field, scope)) return;
      if (field.type === "group") {
        for (const child of field.children ?? []) addField(child, section, scope, path, true);
        return;
      }
      if (field.type === "repeater") {
        const instances = Array.isArray(scope ? scope[field.key] : this.values[field.key])
          ? ((scope ? scope[field.key] : this.values[field.key]) as Array<Record<string, unknown>>)
          : [];
        instances.forEach((instance, index) => {
          for (const child of field.children ?? []) {
            addField(child, section, instance, `${field.key}.${index}`, true);
          }
        });
        return;
      }
      if (["html", "static", "heading", "divider", "button", "hidden"].includes(field.type)) return;
      if (field.summaryExpression && !this.evaluateCondition(field.summaryExpression, scope)) return;
      const display = this.displayValue(field, scope);
      if (display === "") return;
      rows.push({
        key: path ? `${path}.${field.key}` : field.key,
        label: field.label || field.key,
        value: display,
        sectionId: section.id,
        sectionTitle: section.title,
        targetId: fieldDomId(field.key),
      });
    };
    const flowSectionIds = this.form.flow
      ? new Set(this.resolveFlowPath().filter((stage) => stage.type === "form" && stage.sectionId).map((stage) => stage.sectionId!))
      : null;
    for (const section of this.form.sections) {
      if (sectionId && section.id !== sectionId) continue;
      if (flowSectionIds && !flowSectionIds.has(section.id)) continue;
      if (!this.isSectionVisible(section)) continue;
      for (const field of section.fields) addField(field, section);
    }
    return rows;
  }

  buildPayload(valid = true, reference?: string): FormSubmitPayload {
    const flow = this.getFlowSummary();
    const actions = this.getActiveFlowActions();
    const values = this.getResolvedValues();
    return {
      formId: this.form.id,
      name: this.form.name,
      title: this.title,
      values,
      tokens: cloneValue(this.tokens),
      valid,
      submittedAt: this.now.toISOString(),
      ...(reference ? { reference } : {}),
      ...(this.form.flow ? { actions, flow } : {}),
    };
  }
}

function arrayFiles(value: unknown): Array<{ name?: string; size?: number; type?: string }> {
  const list = Array.isArray(value) ? value : [value];
  return list.filter(isFileLike);
}
