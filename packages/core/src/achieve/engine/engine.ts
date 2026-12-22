import {
  compileExpression,
  isBuiltinFunctionName,
  type ExpressionContext,
} from "../expressions";
import type {
  AchieveSection,
  FormTree,
  ValueMap,
} from "../types";
import { normalizeFieldValue } from "./choices";
import { computeDefaultValue as computeDefaultValueHelper, looksLikeExpression as looksLikeExpressionHelper } from "./defaults";
import type { EngineHost } from "./host";
import {
  findFieldView as findFieldViewHelper,
  invalidateDependentLookups as invalidateDependentLookupsHelper,
  lookupSignature as lookupSignatureHelper,
  runLookup as runLookupHelper,
  triggerAutomaticLookups as triggerAutomaticLookupsHelper,
} from "./lookups";
import { slugify } from "./model";
import { rebuild as rebuildHelper } from "./snapshot";
import {
  addInstance as addInstanceHelper,
  buildSectionDescriptor as buildSectionDescriptorHelper,
  canAddInstance as canAddInstanceHelper,
  canRemoveInstance as canRemoveInstanceHelper,
  deleteScopeValues as deleteScopeValuesHelper,
  descriptorForRuntimeKey as descriptorForRuntimeKeyHelper,
  initialValueFor as initialValueForHelper,
  initializeScopeValues as initializeScopeValuesHelper,
  isRepeatable as isRepeatableHelper,
  maxRepeats as maxRepeatsHelper,
  minRepeats as minRepeatsHelper,
  newInstanceId as newInstanceIdHelper,
  prepareInstances as prepareInstancesHelper,
  refineExpressionDefaults as refineExpressionDefaultsHelper,
  removeInstance as removeInstanceHelper,
  runtimeKey as runtimeKeyHelper,
  scopeForRuntimeKey as scopeForRuntimeKeyHelper,
  subformScope as subformScopeHelper,
} from "./subforms";
import {
  buildSubmissionPayload as buildSubmissionPayloadHelper,
  buildTokens as buildTokensHelper,
  clearSubmissionState as clearSubmissionStateHelper,
  setSubmissionState as setSubmissionStateHelper,
  submit as submitHelper,
} from "./submission";
import {
  applyTokenModifier as applyTokenModifierHelper,
  buildRowObject as buildRowObjectHelper,
  descriptorOwningScope as descriptorOwningScopeHelper,
  evaluateConditionInScope,
  expressionContext as expressionContextHelper,
  findRootField as findRootFieldHelper,
  firstInstanceKey as firstInstanceKeyHelper,
  resolveRelativePath as resolveRelativePathHelper,
  resolveRuntimePath as resolveRuntimePathHelper,
  resolveSubformValue as resolveSubformValueHelper,
  resolveToken as resolveTokenHelper,
  tokensFor,
} from "./tokens";
import type {
  ChoiceView,
  EngineDiagnostic,
  EngineOptions,
  FieldDescriptor,
  FieldView,
  FormSnapshot,
  LookupState,
  RendererMode,
  SectionDescriptor,
  SectionView,
  SubmissionPayload,
  SubmissionResult,
  SubmissionState,
  SubmitContext,
  ValidationError,
} from "./types";
import {
  clearValidation as clearValidationHelper,
  comparableDate as comparableDateHelper,
  errorsForSection as errorsForSectionHelper,
  evaluateBound as evaluateBoundHelper,
  evaluateComparableBound as evaluateComparableBoundHelper,
  evaluateSelectCondition as evaluateSelectConditionHelper,
  evaluatedBoundLabel as evaluatedBoundLabelHelper,
  validateAll as validateAllHelper,
  validateField as validateFieldHelper,
  validateSection as validateSectionHelper,
} from "./validation";

function engineHost(engine: AchieveFormEngine): EngineHost {
  return engine as unknown as EngineHost;
}

/**
 * Build an ordered runtime snapshot from a definition tree and flat value map.
 * This is a convenience wrapper around {@link AchieveFormEngine}; interactive callers
 * should retain the engine instance.
 */
export function createFormSnapshot(tree: FormTree, options: EngineOptions = {}): FormSnapshot {
  return new AchieveFormEngine(tree, options).getSnapshot();
}

/**
 * Framework-independent runtime for an AchieveForms definition.
 */
export class AchieveFormEngine {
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
  private readonly expressionDefaultOverrides = new Set<string>();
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
      return;
    }
    const customFunctions = this.expressionContext("").functions ?? {};
    for (const name of compiled.functions) {
      if (!isBuiltinFunctionName(name) && !Object.prototype.hasOwnProperty.call(customFunctions, name)) {
        this.addDiagnostic({
          code: "expression-error",
          message: `Unknown function "${name}" in expression "${source}"`,
          fieldKey,
        });
      }
    }
  }

  private buildSectionDescriptor(
    section: AchieveSection,
    keySuffix: string,
    owner: FieldDescriptor | null,
    depth: number,
    formChain: string[],
  ): SectionDescriptor {
    return buildSectionDescriptorHelper(engineHost(this), section, keySuffix, owner, depth, formChain);
  }

  private isRepeatable(descriptor: FieldDescriptor): boolean {
    return isRepeatableHelper(descriptor);
  }

  private minRepeats(descriptor: FieldDescriptor): number {
    return minRepeatsHelper(descriptor);
  }

  private maxRepeats(descriptor: FieldDescriptor): number {
    return maxRepeatsHelper(descriptor);
  }

  private newInstanceId(): string {
    return newInstanceIdHelper(engineHost(this));
  }

  private subformScope(descriptor: FieldDescriptor, parentScope: string, instanceId: string): string {
    return subformScopeHelper(engineHost(this), descriptor, parentScope, instanceId);
  }

  /** Extract repeatable instance ids present in initialValues for any subform. */
  private prepareInstances(): void {
    prepareInstancesHelper(engineHost(this));
  }

  private runtimeKey(descriptor: FieldDescriptor, scope: string): string {
    return runtimeKeyHelper(descriptor, scope);
  }

  private initialValueFor(key: string): { has: boolean; value: unknown } {
    return initialValueForHelper(engineHost(this), key);
  }

  private initializeScopeValues(sections: SectionDescriptor[], scope: string, depth: number): void {
    initializeScopeValuesHelper(engineHost(this), sections, scope, depth);
  }

  /**
   * Expression defaults are evaluated once all literal defaults exist, then
   * recomputed for a few rounds so defaults that reference other expression
   * defaults (for example `{first} + ' ' + {last}`) settle regardless of field
   * order.
   */
  private refineExpressionDefaults(sections: SectionDescriptor[], scope: string, depth: number): void {
    refineExpressionDefaultsHelper(engineHost(this), sections, scope, depth);
  }

  /** Recompute reactive expression defaults for the whole tree (including subform instances). */
  private refreshExpressionDefaults(): void {
    this.refineExpressionDefaults(this.rootSections, "", 0);
  }

  private expressionContext(scope: string): ExpressionContext {
    return expressionContextHelper(engineHost(this), scope);
  }

  private evaluate(expression: string | null | undefined, scope: string, fallback = true): boolean {
    return evaluateConditionInScope(engineHost(this), expression, scope, fallback);
  }

  private looksLikeExpression(source: string): boolean {
    return looksLikeExpressionHelper(source);
  }

  private computeDefaultValue(descriptor: FieldDescriptor, scope: string, key: string): unknown {
    return computeDefaultValueHelper(engineHost(this), descriptor, scope, key);
  }

  // ---------------------------------------------------------------------------
  // Token resolution
  // ---------------------------------------------------------------------------

  tokens(): Record<string, unknown> {
    return tokensFor(engineHost(this));
  }

  private resolveSubformValue(descriptor: FieldDescriptor, parentScope: string): unknown {
    return resolveSubformValueHelper(engineHost(this), descriptor, parentScope);
  }

  private buildRowObject(descriptor: FieldDescriptor, scope: string): Record<string, unknown> {
    return buildRowObjectHelper(engineHost(this), descriptor, scope);
  }

  private firstInstanceKey(descriptor: FieldDescriptor, parentScope: string): string | null {
    return firstInstanceKeyHelper(engineHost(this), descriptor, parentScope);
  }

  private resolveRuntimePath(
    descriptor: FieldDescriptor,
    scope: string,
    segments: string[],
  ): { found: boolean; value: unknown; key?: string; finalDescriptor?: FieldDescriptor } {
    return resolveRuntimePathHelper(engineHost(this), descriptor, scope, segments);
  }

  private resolveRelativePath(scope: string, path: string): { found: boolean; value: unknown; descriptor?: FieldDescriptor; key?: string } {
    return resolveRelativePathHelper(engineHost(this), scope, path);
  }

  /** Find the subform descriptor whose instance(s) use `scope`. */
  private descriptorOwningScope(scope: string): FieldDescriptor | undefined {
    return descriptorOwningScopeHelper(engineHost(this), scope);
  }

  private findRootField(path: string): FieldDescriptor | undefined {
    return findRootFieldHelper(engineHost(this), path);
  }

  private applyTokenModifier(
    value: unknown,
    modifier: string | null,
    descriptor?: FieldDescriptor,
    resolvedKey?: string,
    scope?: string,
  ): unknown {
    return applyTokenModifierHelper(engineHost(this), value, modifier, descriptor, resolvedKey, scope);
  }

  resolveToken(path: string, scope = ""): unknown {
    return resolveTokenHelper(engineHost(this), path, scope);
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
    if (descriptor && this.expressionDefaultKeys.has(key)) {
      // An explicit edit by the user takes precedence over the expression default.
      this.expressionDefaultOverrides.add(key);
    }
    this.values[key] = normalised;
    if (options.touch) this.touched.add(key);
    // Lookup values that depend on inputs should refresh when inputs change.
    this.invalidateDependentLookups(key);
    this.refreshExpressionDefaults();
    this.rebuild(true);
  }

  /** Apply a batch of value updates and recompute dependent expression defaults once. */
  setValues(values: ValueMap, options: { touch?: boolean } = {}): void {
    const changedKeys: string[] = [];
    for (const [key, rawValue] of Object.entries(values)) {
      const descriptor = this.allFields.find((candidate) => candidate.key === key);
      const normalised = descriptor ? normalizeFieldValue(descriptor.field, rawValue) : rawValue;
      if (JSON.stringify(this.values[key]) === JSON.stringify(normalised)) {
        if (options.touch) this.touched.add(key);
        continue;
      }
      if (descriptor && this.expressionDefaultKeys.has(key)) {
        this.expressionDefaultOverrides.add(key);
      }
      this.values[key] = normalised;
      if (options.touch) this.touched.add(key);
      changedKeys.push(key);
    }
    if (changedKeys.length === 0) return;
    for (const key of changedKeys) this.invalidateDependentLookups(key);
    this.refreshExpressionDefaults();
    this.rebuild(true);
  }

  /** Update a value without marking the field as touched (used by host integrations). */
  setValueSilently(key: string, value: unknown): void {
    const descriptor = this.allFields.find((candidate) => candidate.key === key);
    if (descriptor && this.expressionDefaultKeys.has(key)) {
      this.expressionDefaultOverrides.add(key);
    }
    this.values[key] = descriptor ? normalizeFieldValue(descriptor.field, value) : value;
    this.invalidateDependentLookups(key);
    this.refreshExpressionDefaults();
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
    this.expressionDefaultOverrides.clear();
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
    return descriptorForRuntimeKeyHelper(engineHost(this), key);
  }

  canAddInstance(key: string): boolean {
    return canAddInstanceHelper(engineHost(this), key);
  }

  canRemoveInstance(key: string): boolean {
    return canRemoveInstanceHelper(engineHost(this), key);
  }

  addInstance(key: string): string | null {
    return addInstanceHelper(engineHost(this), key);
  }

  removeInstance(key: string, id: string): boolean {
    return removeInstanceHelper(engineHost(this), key, id);
  }

  private deleteScopeValues(scope: string): void {
    deleteScopeValuesHelper(engineHost(this), scope);
  }

  // ---------------------------------------------------------------------------
  // Lookups
  // ---------------------------------------------------------------------------

  private invalidateDependentLookups(changedKey: string): void {
    invalidateDependentLookupsHelper(engineHost(this), changedKey);
  }

  private lookupSignature(view: FieldView): string {
    return lookupSignatureHelper(engineHost(this), view);
  }

  private triggerAutomaticLookups(): void {
    triggerAutomaticLookupsHelper(engineHost(this));
  }

  /** Manually run the lookup attached to a field (button/lookup trigger). */
  async runLookup(fieldKey: string): Promise<boolean> {
    return runLookupHelper(engineHost(this), fieldKey);
  }

  private scopeForRuntimeKey(key: string): string {
    return scopeForRuntimeKeyHelper(key);
  }

  private findFieldView(key: string, sections: SectionView[] = this.snapshot.sections): FieldView | undefined {
    return findFieldViewHelper(engineHost(this), key, sections);
  }

  // ---------------------------------------------------------------------------
  // Snapshot generation
  // ---------------------------------------------------------------------------

  private rebuild(runLookups: boolean): void {
    rebuildHelper(engineHost(this), runLookups);
  }

  private submissionOverride: SubmissionState | null = null;

  private evaluateSelectCondition(source: string, scope: string): boolean {
    return evaluateSelectConditionHelper(engineHost(this), source, scope);
  }

  private validateField(
    descriptor: FieldDescriptor,
    key: string,
    scope: string,
    value: unknown,
    required: boolean,
    choices: ChoiceView[],
  ): string | undefined {
    return validateFieldHelper(engineHost(this), descriptor, key, scope, value, required, choices);
  }

  private evaluateBound(value: unknown, scope: string): number | undefined {
    return evaluateBoundHelper(engineHost(this), value, scope);
  }

  private comparableDate(value: unknown, type: string): number | null {
    return comparableDateHelper(value, type);
  }

  private evaluateComparableBound(value: unknown, scope: string, type: string): number | null {
    return evaluateComparableBoundHelper(engineHost(this), value, scope, type);
  }

  private evaluatedBoundLabel(value: unknown, scope: string): unknown {
    return evaluatedBoundLabelHelper(engineHost(this), value, scope);
  }

  // ---------------------------------------------------------------------------
  // Validation and summary API
  // ---------------------------------------------------------------------------

  /** Reveal and validate every visible field. Returns the complete error list. */
  validateAll(): ValidationError[] {
    return validateAllHelper(engineHost(this));
  }

  /** Reveal and validate one top-level section and all of its subforms. */
  validateSection(sectionKey: string): ValidationError[] {
    return validateSectionHelper(engineHost(this), sectionKey);
  }

  /** Clear visible errors (touched marks are retained for fields edited later). */
  clearValidation(): void {
    clearValidationHelper(engineHost(this));
  }

  errorsForSection(sectionKey: string): ValidationError[] {
    return errorsForSectionHelper(engineHost(this), sectionKey);
  }

  // ---------------------------------------------------------------------------
  // Submission
  // ---------------------------------------------------------------------------

  buildTokens(): Record<string, unknown> {
    return buildTokensHelper(engineHost(this));
  }

  buildSubmissionPayload(): SubmissionPayload {
    return buildSubmissionPayloadHelper(engineHost(this));
  }

  private setSubmissionState(state: SubmissionState): void {
    setSubmissionStateHelper(engineHost(this), state);
  }

  clearSubmissionState(): void {
    clearSubmissionStateHelper(engineHost(this));
  }

  async submit(handler: (context: SubmitContext) => Promise<SubmissionResult | void> | SubmissionResult | void): Promise<{ ok: boolean; errors?: ValidationError[]; result?: SubmissionResult; error?: string }> {
    return submitHelper(engineHost(this), handler);
  }

  /** Stop async lookup callbacks from mutating state after a component unmounts. */
  destroy(): void {
    this.destroyed = true;
    this.listeners.clear();
  }
}
