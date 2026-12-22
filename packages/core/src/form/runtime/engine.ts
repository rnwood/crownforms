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
import { walkFormFields } from "../model/types";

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
  resolve: (path: string) => unknown;
}

export type FormLookupAdapter = (request: FormLookupRequest) => Promise<FormChoice[]> | FormChoice[];

export interface FormEngineOptions {
  initialValues?: Record<string, unknown>;
  tokens?: Record<string, unknown>;
  now?: Date | string;
  validateOnInit?: boolean;
  /** Loads choices for fields with a `lookup` descriptor. */
  lookupAdapter?: FormLookupAdapter;
  /** Extra functions available to Crown Expression formulas in this engine. */
  functions?: Record<string, CrownFormulaFunction>;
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
  flow?: { path: string[] };
}

export interface FormFlowProgress {
  step: number;
  total: number;
  stageId: string;
  formStageIds: string[];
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
  return false;
}

/** Framework-independent runtime for `crownforms/form` forms. */
export class FormEngine {
  readonly form: FormDefinition;
  private values: Record<string, unknown> = {};
  private readonly fields = new Map<string, FormField>();
  private readonly tokens: Record<string, unknown>;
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
  private initialValues: Record<string, unknown>;
  private version = 0;

  constructor(form: FormDefinition, options: FormEngineOptions = {}) {
    this.form = form;
    this.tokens = { ...(options.tokens ?? {}) };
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
    for (const [key, value] of Object.entries(this.initialValues)) this.values[key] = cloneValue(value);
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
    return this.lookupChoices.get(field.key) ?? field.options ?? [];
  }

  getLookupStatus(fieldKey: string): "idle" | "loading" | "loaded" | "error" {
    return this.lookupStatus.get(fieldKey) ?? "idle";
  }

  getLookupError(fieldKey: string): string | undefined {
    return this.lookupErrors.get(fieldKey);
  }

  async loadFieldLookup(field: FormField): Promise<void> {
    if (!field.lookup || !this.lookupAdapter) return;
    const status = this.getLookupStatus(field.key);
    if (status === "loading" || status === "loaded") return;
    this.lookupStatus.set(field.key, "loading");
    this.lookupErrors.delete(field.key);
    this.emit();
    try {
      const choices = await this.lookupAdapter({
        field,
        lookup: field.lookup,
        form: this.form,
        values: this.getValues(),
        resolve: (path) => this.context().resolve(path),
      });
      this.lookupChoices.set(field.key, choices);
      this.lookupStatus.set(field.key, "loaded");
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

  private fieldDefaults(field: FormField): unknown {
    if (field.defaultValue !== undefined) return cloneValue(field.defaultValue);
    if (field.type === "checkbox") return false;
    if (field.type === "checkboxes") return [];
    if (field.type === "file") return [];
    if (field.type === "group") return undefined;
    if (field.type === "repeater") return [];
    return undefined;
  }

  private applyDefaultsToFields(fields: FormField[], target: Record<string, unknown>): void {
    for (const field of fields) {
      if (field.type === "repeater") {
        if (target[field.key] === undefined) target[field.key] = [];
        else if (!Array.isArray(target[field.key])) target[field.key] = [];
        continue;
      }
      if (field.type === "group") {
        this.applyDefaultsToFields(field.children ?? [], target);
        continue;
      }
      if (["html", "static", "heading", "divider", "button"].includes(field.type)) continue;
      if (target[field.key] === undefined) {
        const value = this.fieldDefaults(field);
        if (value !== undefined) target[field.key] = value;
      }
    }
  }

  private applyDefaults(): void {
    this.values = {};
    for (const section of this.form.sections) this.applyDefaultsToFields(section.fields, this.values);
  }

  private newRepeatInstance(field: FormField): Record<string, unknown> {
    const instance: Record<string, unknown> = {};
    this.applyDefaultsToFields(field.children ?? [], instance);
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

  getValue(key: string, scope?: SectionScope): unknown {
    const field = this.fields.get(key);
    if (field?.formula && (field.type === "calculated" || field.type === "hidden" || field.readOnly)) {
      return this.evaluateValue(field.formula, scope);
    }
    return this.valueFromScope(scope, key).value;
  }

  setValue(key: string, value: unknown, scope?: SectionScope): void {
    if (scope) scope[key] = value;
    else this.values[key] = value;
    this.emit();
  }

  /** Apply several top-level values with a single change notification. */
  setValues(patch: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(patch)) this.values[key] = cloneValue(value);
    this.emit();
  }

  /** Values with calculated/hidden/read-only formula fields resolved (including inside repeaters). */
  getResolvedValues(): Record<string, unknown> {
    const values = this.getValues();
    for (const [key, field] of this.fields) {
      if (field.formula && (field.type === "calculated" || field.type === "hidden" || field.readOnly)) {
        const computed = this.getValue(key);
        if (computed !== undefined) values[key] = cloneValue(computed);
      }
    }
    for (const [key, field] of this.fields) {
      if (field.type === "repeater") values[key] = cloneValue(this.repeaterValuesWithComputed(field));
    }
    return values;
  }

  /** Restore default values plus the engine's initial values (or the supplied values). */
  resetValues(values?: Record<string, unknown>): void {
    if (values !== undefined) this.initialValues = cloneValue(values);
    this.applyDefaults();
    for (const [key, value] of Object.entries(this.initialValues)) this.values[key] = cloneValue(value);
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
    const chain = this.fieldScopes.get(fieldKey);
    if (chain && chain.length > 0) {
      const scope = this.getFieldScope(fieldKey, instance);
      if (!scope) return false;
      scope[fieldKey] = cloneValue(value);
    } else {
      if (instance !== undefined) return false;
      this.values[fieldKey] = cloneValue(value);
    }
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
      if (scope && Object.prototype.hasOwnProperty.call(scope, path)) return scope[path];
      if (Object.prototype.hasOwnProperty.call(this.values, path)) {
        const field = this.fields.get(path);
        if (field?.type === "repeater") return this.repeaterValuesWithComputed(field);
        return this.values[path];
      }
      const scoped = this.valueFromScope(scope, path);
      if (scoped.found) return scoped.value;
      const field = this.fields.get(path);
      if (field?.formula && (field.type === "calculated" || field.type === "hidden" || field.readOnly)) {
        return this.evaluateValue(field.formula, scope);
      }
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
      resolveToken: (name: string) => {
        const direct = resolve(name);
        if (direct !== undefined) return direct;
        return this.tokens[name];
      },
      resolveDisplay: (path: string) => {
        const field = this.fields.get(path);
        const value = resolve(path);
        if (field) {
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

  private repeaterValuesWithComputed(field: FormField): unknown[] {
    const raw = this.values[field.key];
    if (!Array.isArray(raw)) return [];
    return raw.map((entry) => {
      if (!entry || typeof entry !== "object") return entry;
      const instance = { ...(entry as Record<string, unknown>) };
      for (const child of field.children ?? []) {
        if (child.formula && (child.type === "calculated" || child.type === "hidden" || child.readOnly)) {
          const computed = this.evaluateValue(child.formula, instance);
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

  private requiredMessage(field: FormField): string {
    if (field.requiredMessage && field.requiredMessage.trim() !== "") return field.requiredMessage;
    if (field.type === "checkbox") return `Select ${field.label || field.key} to continue`;
    if (["radio", "checkboxes", "select"].includes(field.type)) return `Select ${field.label || field.key}`;
    if (field.type === "file") return `Upload ${field.label || field.key}`;
    return `Enter ${field.label || field.key}`;
  }

  private validateValue(field: FormField, value: unknown, scope?: SectionScope): string | null {
    if (field.type === "group" || field.type === "repeater") return null;
    if (["html", "static", "heading", "divider", "button", "hidden"].includes(field.type)) return null;
    const required = this.isFieldRequired(field, scope);
    if (field.type === "checkbox") {
      if (required && value !== true) return this.requiredMessage(field);
      return null;
    }
    if (required && isEmptyFieldValue(value)) return this.requiredMessage(field);
    if (isEmptyFieldValue(value)) return null;
    const rules: FormValidation = field.validation ?? {};

    if (rules.custom) {
      if (!this.evaluateCondition(rules.custom, scope)) {
        return rules.customMessage || "Enter a valid value";
      }
    }
    const text = value === null || value === undefined ? "" : String(value);
    if (rules.pattern) {
      try {
        const flags = (rules.patternFlags ?? "").replace(/[gy]/g, "");
        if (!new RegExp(rules.pattern, flags).test(text)) {
          return rules.patternMessage || "Enter a value in the correct format";
        }
      } catch {
        // An invalid configured pattern is a definition problem; do not block submission.
      }
    }
    if (rules.minLength !== undefined && text.length < rules.minLength) {
      return rules.minLengthMessage || `Enter at least ${rules.minLength} characters`;
    }
    if (rules.maxLength !== undefined && text.length > rules.maxLength) {
      return rules.maxLengthMessage || `Enter no more than ${rules.maxLength} characters`;
    }
    if (rules.min !== undefined || rules.max !== undefined) {
      const numeric = Number(text);
      if (Number.isFinite(numeric)) {
        if (rules.min !== undefined && Number.isFinite(Number(rules.min)) && numeric < Number(rules.min)) {
          return rules.minMessage || `Enter a value of ${rules.min} or more`;
        }
        if (rules.max !== undefined && Number.isFinite(Number(rules.max)) && numeric > Number(rules.max)) {
          return rules.maxMessage || `Enter a value of ${rules.max} or less`;
        }
      }
    }
    if (rules.minSelected !== undefined || rules.maxSelected !== undefined || rules.minLength !== undefined || rules.maxLength !== undefined) {
      const selected = Array.isArray(value) ? value.length : 0;
      if (Array.isArray(value)) {
        if (rules.minSelected !== undefined && selected < rules.minSelected) {
          return rules.minSelectedMessage || `Select at least ${rules.minSelected} options`;
        }
        if (rules.maxSelected !== undefined && selected > rules.maxSelected) {
          return rules.maxSelectedMessage || `Select no more than ${rules.maxSelected} options`;
        }
      }
    }
    if (field.type === "file") {
      const files = arrayFiles(value);
      if (rules.maxFiles !== undefined && files.length > rules.maxFiles) {
        return rules.maxFilesMessage || `You can upload a maximum of ${rules.maxFiles} files`;
      }
      if (rules.accept?.length) {
        const accept = rules.accept.map((entry) => entry.trim().toLowerCase());
        for (const file of files) {
          const name = (file.name ?? "").toLowerCase();
          const type = (file.type ?? "").toLowerCase();
          const allowed = accept.some((entry) => (entry.startsWith(".") ? name.endsWith(entry) : entry.endsWith("/*") ? type.startsWith(entry.slice(0, -1)) : type === entry));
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

  /** Follow the active flow path from a start stage (defaults to `flow.start`). */
  resolveFlowPath(startStageId?: string): FormStage[] {
    const flow = this.form.flow;
    if (!flow) return [];
    const path: FormStage[] = [];
    const seen = new Set<string>();
    let current: string | null = startStageId ?? flow.start;
    while (current && !seen.has(current) && path.length < 128) {
      const stage = this.getStage(current);
      if (!stage) break;
      seen.add(current);
      path.push(stage);
      current = this.getNextStageId(stage.id);
    }
    return path;
  }

  private isVisibleFormStage(stage: FormStage | undefined): stage is FormStage {
    if (!stage || stage.type !== "form" || !stage.sectionId) return false;
    const section = this.getSection(stage.sectionId);
    return Boolean(section && this.isSectionVisible(section));
  }

  /** First displayable form stage on the active path, skipping condition/action stages. */
  getInitialFormStageId(): string | null {
    const flow = this.form.flow;
    if (!flow) return null;
    const seen = new Set<string>();
    let current: string | null = flow.start;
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

  /** Next displayable form stage, skipping condition/action stages; null means check answers/end. */
  getNextFormStageId(afterStageId: string): string | null {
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
    return {
      step: index >= 0 ? index + 1 : 1,
      total: Math.max(formStageIds.length, 1),
      stageId: current,
      formStageIds,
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
        errors.push({
          key: `section:${section.id}`,
          fieldKey: section.id,
          message: section.validationMessage || `Check ${section.title}`,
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
    if (field.type === "checkbox") return value === true ? "Yes" : "No";
    const choices = this.getFieldChoices(field);
    if (choices.length) {
      const values = Array.isArray(value) ? value : [value];
      return values
        .map((item) => choices.find((option) => option.value === String(item) || option.value === String(item ?? ""))?.label ?? String(item))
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
    const flow = this.form.flow ? { path: this.resolveFlowPath().map((stage) => stage.id) } : undefined;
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
