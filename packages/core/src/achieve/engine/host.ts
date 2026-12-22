import type { ExpressionContext } from "../expressions";
import type { FormTree, ValueMap } from "../types";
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

export type SubmitHandler = (context: SubmitContext) => Promise<SubmissionResult | void> | SubmissionResult | void;

/**
 * Internal view of the engine instance shared with helper modules. The class
 * keeps its fields private in the public declaration; helpers operate on this
 * structural view of the same runtime object.
 */
export interface EngineHost {
  readonly tree: FormTree;
  readonly mode: RendererMode;
  readonly options: EngineOptions;
  readonly rootFields: FieldDescriptor[];
  readonly rootSections: SectionDescriptor[];
  readonly descriptorsByTemplate: Map<string, FieldDescriptor>;
  readonly sectionsByTemplate: Map<string, SectionDescriptor>;
  readonly allFields: FieldDescriptor[];
  readonly rootFieldsByName: Map<string, FieldDescriptor>;
  readonly values: ValueMap;
  readonly initialValues: ValueMap;
  readonly instances: Record<string, string[]>;
  readonly touched: Set<string>;
  readonly lookupStates: Record<string, LookupState>;
  readonly lookupSignatures: Map<string, string>;
  readonly expressionDefaultKeys: Set<string>;
  readonly expressionDefaultOverrides: Set<string>;
  readonly diagnostics: Map<string, EngineDiagnostic>;
  instanceCounter: number;
  readonly listeners: Set<() => void>;
  snapshot: FormSnapshot;
  version: number;
  submitAttempted: boolean;
  validationActive: boolean;
  destroyed: boolean;
  now: Date;
  readonly initialNow: Date;
  submissionOverride: SubmissionState | null;

  addDiagnostic(diagnostic: EngineDiagnostic): void;
  allValues(): ValueMap;
  warnExpression(source: string, fieldKey?: string): void;
  notify(): void;
  rebuild(runLookups: boolean): void;

  expressionContext(scope: string): ExpressionContext;
  evaluate(expression: string | null | undefined, scope: string, fallback?: boolean): boolean;
  looksLikeExpression(source: string): boolean;
  computeDefaultValue(descriptor: FieldDescriptor, scope: string, key: string): unknown;

  tokens(): Record<string, unknown>;
  resolveSubformValue(descriptor: FieldDescriptor, parentScope: string): unknown;
  buildRowObject(descriptor: FieldDescriptor, scope: string): Record<string, unknown>;
  firstInstanceKey(descriptor: FieldDescriptor, parentScope: string): string | null;
  resolveRuntimePath(
    descriptor: FieldDescriptor,
    scope: string,
    segments: string[],
  ): { found: boolean; value: unknown; key?: string; finalDescriptor?: FieldDescriptor };
  resolveRelativePath(
    scope: string,
    path: string,
  ): { found: boolean; value: unknown; descriptor?: FieldDescriptor; key?: string };
  descriptorOwningScope(scope: string): FieldDescriptor | undefined;
  findRootField(path: string): FieldDescriptor | undefined;
  applyTokenModifier(
    value: unknown,
    modifier: string | null,
    descriptor?: FieldDescriptor,
    resolvedKey?: string,
    scope?: string,
  ): unknown;
  resolveToken(path: string, scope?: string): unknown;

  invalidateDependentLookups(changedKey: string): void;
  lookupSignature(view: FieldView): string;
  triggerAutomaticLookups(): void;
  runLookup(fieldKey: string): Promise<boolean>;
  scopeForRuntimeKey(key: string): string;
  findFieldView(key: string, sections?: SectionView[]): FieldView | undefined;

  evaluateSelectCondition(source: string, scope: string): boolean;
  validateField(
    descriptor: FieldDescriptor,
    key: string,
    scope: string,
    value: unknown,
    required: boolean,
    choices: ChoiceView[],
  ): string | undefined;
  evaluateBound(value: unknown, scope: string): number | undefined;
  comparableDate(value: unknown, type: string): number | null;
  evaluateComparableBound(value: unknown, scope: string, type: string): number | null;
  evaluatedBoundLabel(value: unknown, scope: string): unknown;

  validateAll(): ValidationError[];
  validateSection(sectionKey: string): ValidationError[];
  clearValidation(): void;
  errorsForSection(sectionKey: string): ValidationError[];

  buildTokens(): Record<string, unknown>;
  buildSubmissionPayload(): SubmissionPayload;
  setSubmissionState(state: SubmissionState): void;
  clearSubmissionState(): void;
  submit(
    handler: SubmitHandler,
  ): Promise<{ ok: boolean; errors?: ValidationError[]; result?: SubmissionResult; error?: string }>;

  descriptorForRuntimeKey(key: string): FieldDescriptor | undefined;
  canAddInstance(key: string): boolean;
  canRemoveInstance(key: string): boolean;
  addInstance(key: string): string | null;
  removeInstance(key: string, id: string): boolean;
  deleteScopeValues(scope: string): void;

  isRepeatable(descriptor: FieldDescriptor): boolean;
  minRepeats(descriptor: FieldDescriptor): number;
  maxRepeats(descriptor: FieldDescriptor): number;
  newInstanceId(): string;
  subformScope(descriptor: FieldDescriptor, parentScope: string, instanceId: string): string;
  runtimeKey(descriptor: FieldDescriptor, scope: string): string;
  initialValueFor(key: string): { has: boolean; value: unknown };
  prepareInstances(): void;
  initializeScopeValues(sections: SectionDescriptor[], scope: string, depth: number): void;
  refineExpressionDefaults(sections: SectionDescriptor[], scope: string, depth: number): void;
  buildSectionDescriptor(
    section: SectionDescriptor["section"],
    keySuffix: string,
    owner: FieldDescriptor | null,
    depth: number,
    formChain: string[],
  ): SectionDescriptor;
}
