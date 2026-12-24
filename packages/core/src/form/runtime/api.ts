import type { CrownFormulaFunction } from "../expression/formula";
import {
  FormEngine,
  type FormFieldOverrides,
  type FormFieldValidator,
  type FormFlowProgress,
  type FormSubmitPayload,
  type FormValidationError,
} from "./engine";
import type { FormField, FormDefinition, FormSection, FormStage } from "../model/types";
import { walkFormFields } from "../model/types";
import type { ScriptPlan, ScriptProvider, ScriptTrigger } from "../script/plan";

export type FormPhase = "form" | "check" | "success";

export interface FormFieldState {
  key: string;
  field: FormField;
  value: unknown;
  visible: boolean;
  required: boolean;
  readOnly: boolean;
  hint?: string;
  overrides: FormFieldOverrides;
  /** Script-level errors currently attached to the field. */
  errors: string[];
}

export interface FormChangeEvent {
  values: Record<string, unknown>;
  changed: string[];
}

export interface FormFieldChangeEvent {
  fieldKey: string;
  value: unknown;
  values: Record<string, unknown>;
}

export interface FormStateEvent {
  version: number;
  values: Record<string, unknown>;
}

export interface FormVariableChangeEvent {
  name: string;
  value: unknown;
  variables: Record<string, unknown>;
}

export interface FormStageChangeEvent {
  stageId: string | null;
  previousStageId: string | null;
  progress: FormFlowProgress | null;
}

export interface FormPhaseChangeEvent {
  phase: FormPhase;
  previousPhase: FormPhase;
}

export interface FormValidationEvent {
  errors: FormValidationError[];
}

export interface FormSubmitEvent {
  payload: FormSubmitPayload;
}

export interface FormSubmittedEvent {
  payload: FormSubmitPayload;
  result: Record<string, unknown> | null;
}

export interface FormActionEvent {
  field: FormField;
  stageId: string | null;
}

export interface FormScriptExecutedEvent {
  plan: ScriptPlan;
  trigger: ScriptTrigger;
  results: unknown[];
  errors: string[];
}

export interface FormApiEventMap {
  change: FormChangeEvent;
  fieldChange: FormFieldChangeEvent;
  stateChange: FormStateEvent;
  variableChange: FormVariableChangeEvent;
  stageChange: FormStageChangeEvent;
  phaseChange: FormPhaseChangeEvent;
  validation: FormValidationEvent;
  submit: FormSubmitEvent;
  submitted: FormSubmittedEvent;
  action: FormActionEvent;
  scriptExecuted: FormScriptExecutedEvent;
}

export type FormApiEventName = keyof FormApiEventMap;
export type FormApiListener<T> = (payload: T) => void;

/**
 * Navigation/phase bridge supplied by a renderer (for example
 * `FormRenderer`) so scripts can drive multi-stage flows and submission.
 */
export interface FormApiHost {
  getPhase(): FormPhase;
  getStageId(): string | null;
  getResult(): Record<string, unknown> | null;
  goToStage(stageId: string): void;
  next(): void;
  previous(): void;
  submit(): Promise<void> | void;
  /** Optional notification so a bound renderer can clear stale validation errors for changed fields. */
  valuesChanged?(changed: string[]): void;
}

function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => clone(item)) as unknown as T;
  if (value && typeof value === "object") {
    if (typeof File !== "undefined" && value instanceof File) return value;
    if (value instanceof Date) return new Date(value.getTime()) as unknown as T;
    const output: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) output[key] = clone(child);
    return output as T;
  }
  return value;
}

function fingerprint(value: unknown): string {
  try {
    return (
      JSON.stringify(value, (_key, item: unknown) => {
        if (item instanceof Date) return { __date: item.toISOString() };
        if (
          item &&
          typeof item === "object" &&
          typeof (item as { name?: unknown }).name === "string" &&
          typeof (item as { size?: unknown }).size === "number"
        ) {
          const file = item as { name: string; size: number; type?: string; lastModified?: number };
          return { __file: file.name, size: file.size, type: file.type ?? "", lastModified: file.lastModified ?? null };
        }
        return item;
      }) ?? "undefined"
    );
  } catch {
    return String(value);
  }
}

/**
 * Framework-independent JavaScript API for a CrownForms form.
 *
 * It wraps a `FormEngine` (values, state, repeaters, validation,
 * variables, custom functions) and optionally a renderer host (phase, flow
 * navigation, submission). Bind it with `FormRenderer`'s `onReady` /
 * `apiRef` props or the DOM `formApi` property.
 */
export interface FormApiOptions {
  /** Optional host implementations for exotic platform script calls (`providerCall` plan entries). */
  providers?: Record<string, ScriptProvider>;
}

export class FormApi {
  readonly engine: FormEngine;
  private readonly host?: FormApiHost;
  private readonly listeners = new Map<string, Set<FormApiListener<unknown>>>();
  private readonly providers = new Map<string, ScriptProvider>();
  private readonly engineUnsubscribe: () => void;
  private lastRaw = new Map<string, string>();
  private disposed = false;

  constructor(engine: FormEngine, host?: FormApiHost, options: FormApiOptions = {}) {
    this.engine = engine;
    this.host = host;
    for (const [namespace, provider] of Object.entries(options.providers ?? {})) {
      if (namespace && provider) this.providers.set(namespace, provider);
    }
    this.lastRaw = this.snapshotRaw();
    this.engineUnsubscribe = engine.subscribe(() => this.handleEngineChange());
  }

  /* ---------------------------------------------------------------------- */
  /* Script providers (host extension point for exotic platform APIs)       */
  /* ---------------------------------------------------------------------- */

  registerScriptProvider(namespace: string, provider: ScriptProvider): boolean {
    if (!namespace || !provider) return false;
    this.providers.set(namespace, provider);
    return true;
  }

  unregisterScriptProvider(namespace: string): boolean {
    return this.providers.delete(namespace);
  }

  getScriptProviderNames(): string[] {
    return [...this.providers.keys()];
  }

  /** Invoke a host-provided provider method for exotic platform script calls. */
  callScriptProvider(namespace: string, method: string, args: unknown[] = []): unknown {
    const provider = this.providers.get(namespace);
    if (!provider) throw new Error(`No script provider registered for "${namespace}"`);
    const fn = provider[method];
    if (typeof fn !== "function") throw new Error(`Unknown script provider method "${namespace}.${method}"`);
    return fn(...args);
  }

  /* ---------------------------------------------------------------------- */
  /* Form metadata and runtime state                                        */
  /* ---------------------------------------------------------------------- */

  get form(): FormDefinition {
    return this.engine.form;
  }

  get version(): number {
    return this.engine.getVersion();
  }

  get phase(): FormPhase {
    return this.host?.getPhase() ?? "form";
  }

  get currentStageId(): string | null {
    return this.host?.getStageId() ?? null;
  }

  getResult(): Record<string, unknown> | null {
    const result = this.host?.getResult() ?? null;
    return result ? clone(result) : null;
  }

  getField(key: string): FormField | undefined {
    return this.engine.getField(key);
  }

  getSection(sectionId: string | null | undefined): FormSection | undefined {
    return this.engine.getSection(sectionId);
  }

  getSections(): FormSection[] {
    return this.engine.form.sections;
  }

  getStage(stageId?: string | null): FormStage | undefined {
    return this.engine.getStage(stageId === undefined ? this.currentStageId : stageId);
  }

  getFlowProgress(): FormFlowProgress | null {
    if (!this.form.flow) return null;
    return this.engine.getFlowProgress(this.currentStageId ?? undefined);
  }

  /* ---------------------------------------------------------------------- */
  /* Values                                                                 */
  /* ---------------------------------------------------------------------- */

  /** Value of a field, resolving calculated formulas. Fields in a repeater default to instance 0. */
  getFieldValue(fieldKey: string, instance?: number | number[]): unknown {
    const scope = this.engine.getFieldScope(fieldKey, instance);
    if (this.engine.getFieldRepeaterChain(fieldKey).length > 0 && !scope) return undefined;
    return clone(this.engine.getValue(fieldKey, scope));
  }

  /** Alias of `getFieldValue`. */
  getValue(fieldKey: string, instance?: number | number[]): unknown {
    return this.getFieldValue(fieldKey, instance);
  }

  /** Values of a field across every instance of its enclosing repeater. */
  getFieldValues(fieldKey: string): unknown[] {
    const instances = this.fieldInstanceCount(fieldKey);
    if (instances === 0) return [];
    const values: unknown[] = [];
    for (let index = 0; index < instances; index += 1) {
      const indices = this.engine.getFieldRepeaterChain(fieldKey).length > 1 ? this.instanceIndicesFor(fieldKey, index) : undefined;
      values.push(this.getFieldValue(fieldKey, indices ?? index));
    }
    return values;
  }

  /** Set a field value (optionally selecting a repeater instance). Returns false for unknown fields/scopes. */
  setFieldValue(fieldKey: string, value: unknown, instance?: number): boolean {
    return this.engine.setFieldValue(fieldKey, value, instance);
  }

  /** Alias of `setFieldValue` for top-level fields. */
  setValue(fieldKey: string, value: unknown): boolean {
    return this.engine.setFieldValue(fieldKey, value);
  }

  /** Restore a field to its default value (or clear it when it has none). */
  clearFieldValue(fieldKey: string, instance?: number): boolean {
    const field = this.engine.getField(fieldKey);
    if (!field) return false;
    if (field.type === "repeater") return this.engine.setFieldValue(fieldKey, [], instance);
    if (field.type === "checkbox") return this.engine.setFieldValue(fieldKey, field.defaultValue ?? false, instance);
    if (field.type === "checkboxes" || field.type === "ranking" || field.type === "file" || field.type === "image") {
      return this.engine.setFieldValue(fieldKey, field.defaultValue ?? [], instance);
    }
    if (field.type === "matrix" || field.type === "address") {
      return this.engine.setFieldValue(fieldKey, field.defaultValue ?? {}, instance);
    }
    return this.engine.setFieldValue(fieldKey, field.defaultValue, instance);
  }

  /** All values with calculated, hidden and read-only formula fields resolved. */
  getValues(): Record<string, unknown> {
    return clone(this.engine.getResolvedValues());
  }

  /** Alias of `getValues` (GOSS-style page values). */
  getPageValues(): Record<string, unknown> {
    return this.getValues();
  }

  /** Raw stored values (without evaluating formula fields). */
  getRawValues(): Record<string, unknown> {
    return this.engine.getValues();
  }

  /** Apply several top-level values at once. */
  setValues(patch: Record<string, unknown>): void {
    this.engine.setValues(patch);
  }

  /** Alias of `setValues`. */
  setPageValues(patch: Record<string, unknown>): void {
    this.setValues(patch);
  }

  /** Values of fields belonging to one section. */
  getSectionValues(sectionId: string): Record<string, unknown> {
    const section = this.engine.getSection(sectionId);
    const values: Record<string, unknown> = {};
    if (!section) return values;
    const seen = new Set<string>();
    walkFormFields(section.fields, (field) => {
      if (seen.has(field.key)) return;
      seen.add(field.key);
      if (["html", "static", "heading", "divider", "button"].includes(field.type)) return;
      values[field.key] = this.getFieldValue(field.key);
    });
    return values;
  }

  /** Reset all values to defaults plus the engine's initial values (or the supplied values). */
  resetValues(values?: Record<string, unknown>): void {
    this.engine.resetValues(values);
  }

  /* ---------------------------------------------------------------------- */
  /* Field and section state                                                */
  /* ---------------------------------------------------------------------- */

  getFieldState(fieldKey: string, instance?: number): FormFieldState | undefined {
    const field = this.engine.getField(fieldKey);
    if (!field) return undefined;
    const scope = this.engine.getFieldScope(fieldKey, instance);
    return {
      key: field.key,
      field,
      value: clone(this.engine.getValue(fieldKey, scope)),
      visible: this.engine.isFieldVisible(field, scope),
      required: this.engine.isFieldRequired(field, scope),
      readOnly: this.engine.isFieldReadOnly(field, scope),
      hint: this.engine.getFieldHint(field),
      overrides: this.engine.getFieldOverrides(fieldKey) ?? {},
      errors: Object.values(this.engine.getFieldErrors(fieldKey)),
    };
  }

  isFieldVisible(fieldKey: string, instance?: number): boolean {
    const field = this.engine.getField(fieldKey);
    return field ? this.engine.isFieldVisible(field, this.engine.getFieldScope(fieldKey, instance)) : false;
  }

  isFieldRequired(fieldKey: string, instance?: number): boolean {
    const field = this.engine.getField(fieldKey);
    return field ? this.engine.isFieldRequired(field, this.engine.getFieldScope(fieldKey, instance)) : false;
  }

  isFieldReadOnly(fieldKey: string, instance?: number): boolean {
    const field = this.engine.getField(fieldKey);
    return field ? this.engine.isFieldReadOnly(field, this.engine.getFieldScope(fieldKey, instance)) : false;
  }

  getFieldOverrides(fieldKey: string): FormFieldOverrides | undefined {
    return this.engine.getFieldOverrides(fieldKey);
  }

  /** Override one or more state flags. Pass `undefined` for a flag to fall back to declarative rules. */
  setFieldState(fieldKey: string, patch: FormFieldOverrides): boolean {
    return this.engine.setFieldOverride(fieldKey, patch);
  }

  setFieldVisible(fieldKey: string, visible: boolean | undefined): boolean {
    return this.engine.setFieldOverride(fieldKey, { visible });
  }

  showField(fieldKey: string): boolean {
    return this.setFieldVisible(fieldKey, true);
  }

  hideField(fieldKey: string): boolean {
    return this.setFieldVisible(fieldKey, false);
  }

  setFieldRequired(fieldKey: string, required: boolean | undefined): boolean {
    return this.engine.setFieldOverride(fieldKey, { required });
  }

  showFieldRequired(fieldKey: string): boolean {
    return this.setFieldRequired(fieldKey, true);
  }

  hideFieldRequired(fieldKey: string): boolean {
    return this.setFieldRequired(fieldKey, false);
  }

  setFieldReadOnly(fieldKey: string, readOnly: boolean | undefined): boolean {
    return this.engine.setFieldOverride(fieldKey, { readOnly });
  }

  disableField(fieldKey: string): boolean {
    return this.setFieldReadOnly(fieldKey, true);
  }

  enableField(fieldKey: string): boolean {
    return this.setFieldReadOnly(fieldKey, false);
  }

  setFieldHint(fieldKey: string, hint: string | undefined): boolean {
    return this.engine.setFieldOverride(fieldKey, { hint });
  }

  /** Remove a script hint override so the field's declarative hint applies again. */
  clearFieldHint(fieldKey: string): boolean {
    return this.engine.setFieldOverride(fieldKey, { hint: undefined });
  }

  clearFieldState(fieldKey?: string): void {
    this.engine.clearFieldOverrides(fieldKey);
  }

  getVisibleSections(): FormSection[] {
    return this.engine.getVisibleSections();
  }

  isSectionVisible(sectionId: string): boolean {
    const section = this.engine.getSection(sectionId);
    return section ? this.engine.isSectionVisible(section) : false;
  }

  setSectionVisible(sectionId: string, visible: boolean | undefined): boolean {
    return this.engine.setSectionVisibleOverride(sectionId, visible);
  }

  showSection(sectionId: string): boolean {
    return this.setSectionVisible(sectionId, true);
  }

  hideSection(sectionId: string): boolean {
    return this.setSectionVisible(sectionId, false);
  }

  clearSectionState(sectionId?: string): void {
    this.engine.clearSectionOverrides(sectionId);
  }

  /* ---------------------------------------------------------------------- */
  /* Repeaters                                                              */
  /* ---------------------------------------------------------------------- */

  private fieldInstanceCount(fieldKey: string): number {
    if (!this.engine.getField(fieldKey)) return 0;
    const chain = this.engine.getFieldRepeaterChain(fieldKey);
    if (chain.length === 0) return 1;
    let count = 1;
    for (const repeaterKey of chain) {
      const field = this.engine.getField(repeaterKey);
      if (!field || field.type !== "repeater") return 0;
      // Nested repeaters use the first outer instance as the representative list.
      const items = this.engine.getRepeaterInstances(repeaterKey);
      count *= items.length;
      if (items.length === 0) return 0;
    }
    return count;
  }

  /** Instance indices for each enclosing repeater at a flat position (outer-to-inner). */
  private instanceIndicesFor(fieldKey: string, flatIndex: number): number[] {
    const chain = this.engine.getFieldRepeaterChain(fieldKey);
    const counts: number[] = [];
    let items: Array<Record<string, unknown>> = [];
    for (let depth = 0; depth < chain.length; depth += 1) {
      const repeaterKey = chain[depth]!;
      if (depth === 0) {
        items = this.engine.getRepeaterInstances(repeaterKey) as Array<Record<string, unknown>>;
      } else {
        const child = items[0]?.[repeaterKey];
        items = Array.isArray(child) ? (child as Array<Record<string, unknown>>) : [];
      }
      counts.push(items.length);
    }
    const indices: number[] = new Array(chain.length).fill(0);
    let remainder = flatIndex;
    for (let depth = chain.length - 1; depth >= 0; depth -= 1) {
      const count = Math.max(counts[depth] ?? 1, 1);
      indices[depth] = remainder % count;
      remainder = Math.floor(remainder / count);
    }
    return indices;
  }

  getRepeaterCount(repeaterKey: string): number {
    const field = this.engine.getField(repeaterKey);
    if (!field || field.type !== "repeater") return 0;
    return this.engine.getRepeaterInstances(repeaterKey).length;
  }

  getRepeaterItems(repeaterKey: string): Array<Record<string, unknown>> {
    const field = this.engine.getField(repeaterKey);
    if (!field || field.type !== "repeater") return [];
    const resolved = this.engine.getResolvedValues()[repeaterKey];
    return Array.isArray(resolved) ? clone(resolved as Array<Record<string, unknown>>) : [];
  }

  getRepeaterItem(repeaterKey: string, index: number): Record<string, unknown> | undefined {
    const items = this.getRepeaterItems(repeaterKey);
    return items[index];
  }

  addRepeaterItem(repeaterKey: string): boolean {
    return this.engine.addRepeaterItem(repeaterKey);
  }

  removeRepeaterItem(repeaterKey: string, index: number): boolean {
    return this.engine.removeRepeaterItem(repeaterKey, index);
  }

  /** Replace all instances of a repeater. */
  setRepeaterItems(repeaterKey: string, items: Array<Record<string, unknown>>): boolean {
    const field = this.engine.getField(repeaterKey);
    if (!field || field.type !== "repeater" || !Array.isArray(items)) return false;
    return this.engine.setFieldValue(repeaterKey, items);
  }

  clearRepeater(repeaterKey: string): boolean {
    return this.setRepeaterItems(repeaterKey, []);
  }

  /* ---------------------------------------------------------------------- */
  /* Validation                                                             */
  /* ---------------------------------------------------------------------- */

  /** Validate every visible section on the active path. */
  validate(): FormValidationError[] {
    return this.engine.validate();
  }

  /** Alias of `validate`. */
  getErrors(): FormValidationError[] {
    return this.validate();
  }

  validateField(fieldKey: string, instance?: number): FormValidationError[] {
    const field = this.engine.getField(fieldKey);
    if (!field) return [];
    return this.engine.validateField(field, this.engine.getFieldScope(fieldKey, instance), this.findFieldSection(fieldKey));
  }

  validateSection(sectionOrId: string | FormSection): FormValidationError[] {
    const section = typeof sectionOrId === "string" ? this.engine.getSection(sectionOrId) : sectionOrId;
    return section ? this.engine.validateSection(section) : [];
  }

  private findFieldSection(fieldKey: string): FormSection | undefined {
    for (const section of this.form.sections) {
      let found = false;
      walkFormFields(section.fields, (field) => {
        if (field.key === fieldKey) found = true;
      });
      if (found) return section;
    }
    return undefined;
  }

  /** Attach a script-level error to a field (displayed and included in `validate`). */
  setError(fieldKey: string, message: string, id = "script"): boolean {
    return this.engine.setFieldError(fieldKey, message, id);
  }

  clearError(fieldKey: string, id?: string): boolean {
    return this.engine.clearFieldError(fieldKey, id);
  }

  clearErrors(fieldKey?: string): void {
    this.engine.clearScriptErrors(fieldKey);
  }

  getFieldErrors(fieldKey: string): Record<string, string> {
    return this.engine.getFieldErrors(fieldKey);
  }

  addValidator(fieldKey: string, id: string, validator: FormFieldValidator, message?: string): boolean {
    return this.engine.registerValidator(fieldKey, id, validator, message);
  }

  removeValidator(fieldKey: string, id: string): boolean {
    return this.engine.unregisterValidator(fieldKey, id);
  }

  clearValidators(fieldKey?: string): void {
    this.engine.clearValidators(fieldKey);
  }

  getValidatorIds(fieldKey: string): string[] {
    return this.engine.getValidatorIds(fieldKey);
  }

  /* ---------------------------------------------------------------------- */
  /* Expressions, variables and custom functions                            */
  /* ---------------------------------------------------------------------- */

  evaluateExpression(source: string): unknown {
    return clone(this.engine.evaluateValue(source));
  }

  evaluateCondition(source: string): boolean {
    return this.engine.evaluateCondition(source);
  }

  getVariable(name: string, fallback?: unknown): unknown {
    return clone(this.engine.getVariable(name, clone(fallback)));
  }

  getVariables(): Record<string, unknown> {
    return this.engine.getVariables();
  }

  setVariable(name: string, value: unknown): void {
    this.engine.setVariable(name, value);
    this.notify("variableChange", { name, value: this.getVariable(name), variables: this.getVariables() });
  }

  deleteVariable(name: string): void {
    const existed = this.engine.getVariables()[name] !== undefined;
    this.engine.deleteVariable(name);
    if (existed) this.notify("variableChange", { name, value: undefined, variables: this.getVariables() });
  }

  setVariables(patch: Record<string, unknown>): void {
    for (const [name, value] of Object.entries(patch)) this.setVariable(name, value);
  }

  clearVariables(): void {
    for (const name of Object.keys(this.engine.getVariables())) this.deleteVariable(name);
  }

  registerFunction(name: string, fn: CrownFormulaFunction): boolean {
    if (!name || typeof fn !== "function") return false;
    this.engine.registerFunction(name, fn);
    return true;
  }

  unregisterFunction(name: string): void {
    this.engine.unregisterFunction(name);
  }

  getFunctionNames(): string[] {
    return this.engine.getFunctionNames();
  }

  /* ---------------------------------------------------------------------- */
  /* Flow navigation and submission (requires a renderer host)              */
  /* ---------------------------------------------------------------------- */

  /** Navigate to a visible form stage in the current flow. Returns false when unavailable. */
  goToStage(stageId: string): boolean {
    if (!this.host || !this.form.flow) return false;
    const stage = this.engine.getStage(stageId);
    if (!stage || stage.type !== "form" || !stage.sectionId) return false;
    const section = this.engine.getSection(stage.sectionId);
    if (!section || !this.engine.isSectionVisible(section)) return false;
    this.host.goToStage(stageId);
    return true;
  }

  /** Run the renderer's Continue action (validates the current section/stage and advances). */
  next(): boolean {
    if (!this.host) return false;
    this.host.next();
    return true;
  }

  /** Run the renderer's Back action. */
  previous(): boolean {
    if (!this.host) return false;
    this.host.previous();
    return true;
  }

  /** Run the renderer's Submit action (validates everything and calls `onSubmit`). */
  submit(): Promise<void> | void {
    return this.host?.submit();
  }

  /* ---------------------------------------------------------------------- */
  /* Events                                                                 */
  /* ---------------------------------------------------------------------- */

  on<K extends FormApiEventName>(event: K, listener: FormApiListener<FormApiEventMap[K]>): () => void;
  on(event: string, listener: FormApiListener<unknown>): () => void;
  on(event: string, listener: FormApiListener<never> | FormApiListener<unknown>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const entry = listener as FormApiListener<unknown>;
    set.add(entry);
    return () => this.off(event, entry);
  }

  once<K extends FormApiEventName>(event: K, listener: FormApiListener<FormApiEventMap[K]>): () => void;
  once(event: string, listener: FormApiListener<unknown>): () => void;
  once(event: string, listener: FormApiListener<never> | FormApiListener<unknown>): () => void {
    const entry = listener as FormApiListener<unknown>;
    const unsubscribe = this.on(event, (payload: unknown) => {
      unsubscribe();
      entry(payload);
    });
    return unsubscribe;
  }

  off<K extends FormApiEventName>(event: K, listener: FormApiListener<FormApiEventMap[K]>): void;
  off(event: string, listener: FormApiListener<unknown>): void;
  off(event: string, listener: FormApiListener<never> | FormApiListener<unknown>): void {
    this.listeners.get(event)?.delete(listener as FormApiListener<unknown>);
  }

  /**
   * Dispatch an event to listeners. Renderer bindings and host integrations use
   * this for lifecycle events; applications may also emit custom events.
   */
  notify<K extends FormApiEventName>(event: K, payload: FormApiEventMap[K]): void;
  notify(event: string, payload?: unknown): void;
  notify(event: string, payload?: unknown): void {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return;
    for (const listener of [...set]) {
      try {
        listener(payload);
      } catch (error) {
        // A failing listener must not break the form engine or other listeners.
        if (typeof console !== "undefined") console.error(`FormApi listener for "${event}" failed`, error);
      }
    }
  }

  /** Remove the engine subscription and every listener. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.engineUnsubscribe();
    this.listeners.clear();
  }

  private snapshotRaw(): Map<string, string> {
    const snapshot = new Map<string, string>();
    for (const [key, value] of Object.entries(this.engine.getValues())) snapshot.set(key, fingerprint(value));
    return snapshot;
  }

  private handleEngineChange(): void {
    if (this.disposed) return;
    const nextRaw = this.snapshotRaw();
    const changed: string[] = [];
    for (const key of new Set([...this.lastRaw.keys(), ...nextRaw.keys()])) {
      if (this.lastRaw.get(key) !== nextRaw.get(key)) changed.push(key);
    }
    this.lastRaw = nextRaw;
    const values = this.engine.getResolvedValues();
    if (changed.length > 0) {
      this.host?.valuesChanged?.(changed);
      this.notify("change", { values, changed });
      for (const fieldKey of changed) {
        this.notify("fieldChange", { fieldKey, value: this.getFieldValue(fieldKey), values });
      }
    }
    this.notify("stateChange", { version: this.engine.getVersion(), values });
  }
}

export function createFormApi(engine: FormEngine, host?: FormApiHost, options: FormApiOptions = {}): FormApi {
  return new FormApi(engine, host, options);
}
