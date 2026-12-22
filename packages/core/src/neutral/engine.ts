import {
  evaluateCrownCondition,
  evaluateCrownFormula,
  type CrownFormulaContext,
} from "./formula";
import type {
  NeutralAction,
  NeutralChoice,
  NeutralField,
  NeutralFlow,
  NeutralForm,
  NeutralSection,
  NeutralStage,
  NeutralValidation,
} from "./types";
import { walkNeutralFields } from "./types";

export interface NeutralValidationError {
  key: string;
  fieldKey: string;
  message: string;
  sectionId: string;
  sectionTitle: string;
  targetId: string;
  path?: string;
}

export interface NeutralSummaryRow {
  key: string;
  label: string;
  value: string;
  sectionId: string;
  sectionTitle: string;
  targetId: string;
}

export interface NeutralLookupRequest {
  field: NeutralField;
  lookup: NonNullable<NeutralField["lookup"]>;
  form: NeutralForm;
  values: Record<string, unknown>;
  resolve: (path: string) => unknown;
}

export type NeutralLookupAdapter = (request: NeutralLookupRequest) => Promise<NeutralChoice[]> | NeutralChoice[];

export interface NeutralEngineOptions {
  initialValues?: Record<string, unknown>;
  tokens?: Record<string, unknown>;
  now?: Date | string;
  validateOnInit?: boolean;
  /** Loads choices for fields with a `lookup` descriptor. */
  lookupAdapter?: NeutralLookupAdapter;
}

export interface NeutralSubmitPayload {
  formId: string;
  name: string;
  title: string;
  values: Record<string, unknown>;
  tokens: Record<string, unknown>;
  valid: boolean;
  submittedAt: string;
  reference?: string;
  /** Actions along the active flow path when the form defines a flow. */
  actions?: NeutralAction[];
  flow?: { path: string[] };
}

export interface NeutralFlowProgress {
  step: number;
  total: number;
  stageId: string;
  formStageIds: string[];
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

export function neutralFieldDomId(key: string): string {
  return `neutral-${key.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

export function isEmptyNeutralValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** Framework-neutral runtime for `crownforms/neutral` forms. */
export class NeutralFormEngine {
  readonly form: NeutralForm;
  private values: Record<string, unknown> = {};
  private readonly fields = new Map<string, NeutralField>();
  private readonly tokens: Record<string, unknown>;
  private readonly now: Date;
  private readonly lookupAdapter?: NeutralLookupAdapter;
  private readonly lookupChoices = new Map<string, NeutralChoice[]>();
  private readonly lookupStatus = new Map<string, "idle" | "loading" | "loaded" | "error">();
  private readonly lookupErrors = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  constructor(form: NeutralForm, options: NeutralEngineOptions = {}) {
    this.form = form;
    this.tokens = { ...(options.tokens ?? {}) };
    this.now = options.now instanceof Date ? options.now : options.now ? new Date(options.now) : new Date();
    this.lookupAdapter = options.lookupAdapter;
    for (const section of form.sections) {
      walkNeutralFields(section.fields, (field) => {
        if (!this.fields.has(field.key)) this.fields.set(field.key, field);
      });
    }
    this.applyDefaults();
    if (options.initialValues) {
      for (const [key, value] of Object.entries(options.initialValues)) this.values[key] = cloneValue(value);
    }
  }

  get title(): string {
    return this.form.title ?? this.form.name;
  }

  getVersion(): number {
    return this.version;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  hasLookupAdapter(): boolean {
    return Boolean(this.lookupAdapter);
  }

  getFieldChoices(field: NeutralField): NeutralChoice[] {
    return this.lookupChoices.get(field.key) ?? field.options ?? [];
  }

  getLookupStatus(fieldKey: string): "idle" | "loading" | "loaded" | "error" {
    return this.lookupStatus.get(fieldKey) ?? "idle";
  }

  getLookupError(fieldKey: string): string | undefined {
    return this.lookupErrors.get(fieldKey);
  }

  async loadFieldLookup(field: NeutralField): Promise<void> {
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

  private fieldDefaults(field: NeutralField): unknown {
    if (field.defaultValue !== undefined) return cloneValue(field.defaultValue);
    if (field.type === "checkbox") return false;
    if (field.type === "checkboxes") return [];
    if (field.type === "file") return [];
    if (field.type === "group") return undefined;
    if (field.type === "repeater") return [];
    return undefined;
  }

  private applyDefaultsToFields(fields: NeutralField[], target: Record<string, unknown>): void {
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

  private newRepeatInstance(field: NeutralField): Record<string, unknown> {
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

  getField(key: string): NeutralField | undefined {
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
    const achieve = this.form.metadata?.extensions?.achieve as Record<string, unknown> | undefined;
    const aliases = achieve?.fieldAliases;
    const aliasMap = aliases && typeof aliases === "object" ? (aliases as Record<string, unknown>) : undefined;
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
      if (aliasMap && typeof aliasMap[path] === "string") {
        const alias = aliasMap[path] as string;
        if (alias !== path) return resolve(alias);
      }
      return undefined;
    };
    return {
      resolve,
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

  private repeaterValuesWithComputed(field: NeutralField): unknown[] {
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

  isSectionVisible(section: NeutralSection): boolean {
    if (section.visibleWhen && !this.evaluateCondition(section.visibleWhen)) return false;
    return true;
  }

  getVisibleSections(): NeutralSection[] {
    return this.form.sections.filter((section) => this.isSectionVisible(section));
  }

  isFieldVisible(field: NeutralField, scope?: SectionScope): boolean {
    if (field.hidden) return false;
    if (field.visibleWhen && !this.evaluateCondition(field.visibleWhen, scope)) return false;
    return true;
  }

  isFieldRequired(field: NeutralField, scope?: SectionScope): boolean {
    if (field.required) return true;
    return Boolean(field.requiredWhen && this.evaluateCondition(field.requiredWhen, scope));
  }

  isFieldReadOnly(field: NeutralField, scope?: SectionScope): boolean {
    if (field.readOnly) return true;
    return Boolean(field.readOnlyWhen && this.evaluateCondition(field.readOnlyWhen, scope));
  }

  private requiredMessage(field: NeutralField): string {
    if (field.requiredMessage && field.requiredMessage.trim() !== "") return field.requiredMessage;
    if (field.type === "checkbox") return `Select ${field.label || field.key} to continue`;
    if (["radio", "checkboxes", "select"].includes(field.type)) return `Select ${field.label || field.key}`;
    if (field.type === "file") return `Upload ${field.label || field.key}`;
    return `Enter ${field.label || field.key}`;
  }

  private validateValue(field: NeutralField, value: unknown, scope?: SectionScope): string | null {
    if (field.type === "group" || field.type === "repeater") return null;
    if (["html", "static", "heading", "divider", "button", "hidden"].includes(field.type)) return null;
    const required = this.isFieldRequired(field, scope);
    if (field.type === "checkbox") {
      if (required && value !== true) return this.requiredMessage(field);
      return null;
    }
    if (required && isEmptyNeutralValue(value)) return this.requiredMessage(field);
    if (isEmptyNeutralValue(value)) return null;
    const rules: NeutralValidation = field.validation ?? {};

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

  validateField(field: NeutralField, scope?: SectionScope, section?: NeutralSection): NeutralValidationError[] {
    const errors: NeutralValidationError[] = [];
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
        targetId: neutralFieldDomId(key),
        path,
      });
    };

    if (field.type === "group") {
      for (const child of field.children ?? []) {
        errors.push(...this.validateField(child, scope, section));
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
      return errors;
    }
    const value = this.getValue(field.key, scope);
    const message = this.validateValue(field, value, scope);
    if (message) push(message, field.key);
    return errors;
  }

  /* ---------------------------------------------------------------------- */
  /* Multi-stage flows                                                       */
  /* ---------------------------------------------------------------------- */

  getFlow(): NeutralFlow | undefined {
    return this.form.flow;
  }

  getStage(stageId: string | null | undefined): NeutralStage | undefined {
    if (!stageId) return undefined;
    return this.form.flow?.stages.find((stage) => stage.id === stageId);
  }

  getSection(sectionId: string | null | undefined): NeutralSection | undefined {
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
  resolveFlowPath(startStageId?: string): NeutralStage[] {
    const flow = this.form.flow;
    if (!flow) return [];
    const path: NeutralStage[] = [];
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

  private isVisibleFormStage(stage: NeutralStage | undefined): stage is NeutralStage {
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

  getFlowProgress(stageId?: string): NeutralFlowProgress | null {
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
  getActiveFlowActions(): NeutralAction[] {
    if (!this.form.flow) return [];
    const actions: NeutralAction[] = [];
    for (const stage of this.resolveFlowPath()) {
      for (const action of stage.actions ?? []) {
        if (!action.when || this.evaluateCondition(action.when)) actions.push(action);
      }
    }
    return actions;
  }

  validate(): NeutralValidationError[] {
    const errors: NeutralValidationError[] = [];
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
          targetId: `neutral-section-${section.id}`,
        });
      }
      for (const field of section.fields) {
        errors.push(...this.validateField(field, undefined, section));
      }
    }
    return errors;
  }

  validateSection(section: NeutralSection): NeutralValidationError[] {
    if (!this.isSectionVisible(section)) return [];
    const errors: NeutralValidationError[] = [];
    for (const field of section.fields) errors.push(...this.validateField(field, undefined, section));
    return errors;
  }

  displayValue(field: NeutralField, scope?: SectionScope): string {
    const value = this.getValue(field.key, scope);
    if (isEmptyNeutralValue(value)) return "";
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

  getSummary(sectionId?: string): NeutralSummaryRow[] {
    const rows: NeutralSummaryRow[] = [];
    const addField = (field: NeutralField, section: NeutralSection, scope?: SectionScope, path?: string, parentVisible = true): void => {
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
        targetId: neutralFieldDomId(field.key),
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

  buildPayload(valid = true, reference?: string): NeutralSubmitPayload {
    const flow = this.form.flow ? { path: this.resolveFlowPath().map((stage) => stage.id) } : undefined;
    const actions = this.getActiveFlowActions();
    const values = this.getValues();
    for (const [key, field] of this.fields) {
      if (field.formula && (field.type === "calculated" || field.type === "hidden" || field.readOnly)) {
        const computed = this.getValue(key);
        if (computed !== undefined) values[key] = cloneValue(computed);
      }
    }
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
