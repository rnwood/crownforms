import type { FormChoice, FormDefinition, FormField, FormFileValue, FormSection, FormStage, FormValidation } from "../model/types";
import { allowOtherBaseKey, fieldOtherLabel, otherFieldKey, walkFormFields } from "../model/types";
import { FormApi } from "../runtime/api";
import {
  FormEngine,
  fieldDomId,
  isAllowOtherField,
  resolveAllowOtherValue,
  type FormEngineSnapshot,
  type FormSubmitPayload,
  type FormSummaryRow,
  type FormValidationError,
} from "../runtime/engine";
import { attachScriptPlans, type ScriptPlanRunner } from "../script";
import type {
  AuthoritativeContext,
  AuthoritativeFieldView,
  AuthoritativeMutationResult,
  AuthoritativePhase,
  AuthoritativeRejection,
  AuthoritativeSectionView,
  AuthoritativeSessionRecord,
  AuthoritativeViewState,
  PublicFormDefinition,
} from "./types";

function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => clone(item)) as unknown as T;
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) output[key] = clone(child);
    return output as T;
  }
  return value;
}

export interface AuthorityRuntime {
  engine: FormEngine;
  api: FormApi;
  runner: ScriptPlanRunner;
  dispose(): void;
}

/** Create a server-side (or trusted host-side) runtime from a definition and optional snapshot. */
export function createAuthorityRuntime(
  definition: FormDefinition,
  options: { context?: AuthoritativeContext; snapshot?: FormEngineSnapshot; runInitial?: boolean } = {},
): AuthorityRuntime {
  const context = options.context ?? {};
  const engine = new FormEngine(definition, {
    tokens: clone(context.tokens ?? {}),
    now: context.now,
    functions: context.functions,
  });
  if (options.snapshot) engine.restoreSnapshot(options.snapshot);
  const api = new FormApi(engine);
  const runner = attachScriptPlans(api, definition.metadata?.scripts ?? [], {
    runInitial: options.runInitial === true,
  });
  return {
    engine,
    api,
    runner,
    dispose() {
      runner.dispose();
      api.dispose();
    },
  };
}

const DISPLAY_FIELD_TYPES = new Set(["html", "static", "heading", "divider", "button"]);

function isDisplayField(field: FormField): boolean {
  return DISPLAY_FIELD_TYPES.has(field.type);
}

function isWritableField(field: FormField): boolean {
  if (isDisplayField(field) || field.type === "hidden" || field.type === "calculated" || field.type === "group") return false;
  if (field.readOnly) return false;
  return true;
}

function findChildField(field: FormField, key: string): FormField | undefined {
  let found: FormField | undefined;
  walkFormFields(field.children ?? [], (candidate) => {
    if (!found && candidate.key === key) found = candidate;
  });
  return found;
}

function isJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 20) return false;
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.every((item) => isJsonValue(item, depth + 1));
  if (typeof value === "object") {
    return Object.values(value as Record<string, unknown>).every((item) => isJsonValue(item, depth + 1));
  }
  return false;
}

const SAFE_VALIDATION_KEYS: Array<keyof FormValidation> = [
  "pattern",
  "patternFlags",
  "patternMessage",
  "minLength",
  "maxLength",
  "minLengthMessage",
  "maxLengthMessage",
  "min",
  "max",
  "minMessage",
  "maxMessage",
  "minSelected",
  "maxSelected",
  "minSelectedMessage",
  "maxSelectedMessage",
  "accept",
  "maxFiles",
  "maxFileSizeMb",
  "fileTypeMessage",
  "maxFilesMessage",
  "maxFileSizeMessage",
];

/** Public, non-expression validation limits used for client-side hints and file upload feedback. */
function publicValidation(validation: FormValidation | undefined): FormValidation | undefined {
  if (!validation) return undefined;
  const output: FormValidation = {};
  for (const key of SAFE_VALIDATION_KEYS) {
    const value = validation[key];
    if (value !== undefined) (output as Record<string, unknown>)[key] = clone(value);
  }
  return Object.keys(output).length > 0 ? output : undefined;
}

function sanitizeFileMetadata(value: unknown): { id: string; name: string; size: number; type: string } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.trim() === "") return undefined;
  if (record.name !== undefined && typeof record.name !== "string") return undefined;
  if (record.type !== undefined && typeof record.type !== "string") return undefined;
  const size = record.size;
  if (size !== undefined && (typeof size !== "number" || !Number.isFinite(size) || size < 0)) return undefined;
  return {
    id: record.id.trim(),
    name: typeof record.name === "string" ? record.name : "",
    size: typeof size === "number" ? size : 0,
    type: typeof record.type === "string" ? record.type : "",
  };
}

function sanitizeFileValue(
  field: FormField,
  value: unknown,
): { ok: true; value: FormFileValue[] } | { ok: false; code: string; message: string } {
  if (!Array.isArray(value)) {
    return { ok: false, code: "invalid_upload", message: `${field.label || field.key} must be a list of uploaded file references` };
  }
  const output: FormFileValue[] = [];
  for (const item of value) {
    const metadata = sanitizeFileMetadata(item);
    if (!metadata) {
      return { ok: false, code: "invalid_upload", message: `Invalid file reference for ${field.label || field.key}` };
    }
    output.push(metadata);
  }
  return { ok: true, value: output };
}

function sanitizeRepeaterEntries(
  field: FormField,
  value: unknown,
): { ok: true; value: Array<Record<string, unknown>> } | { ok: false; code: string; message: string } {
  if (!Array.isArray(value)) return { ok: false, code: "invalid_value", message: `${field.label || field.key} must be a list of items` };
  const output: Array<Record<string, unknown>> = [];
  for (const [index, rawEntry] of value.entries()) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      return { ok: false, code: "invalid_value", message: `Item ${index + 1} of ${field.label || field.key} is not an object` };
    }
    const entry: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(rawEntry as Record<string, unknown>)) {
      const child = findChildField(field, childKey);
      if (!child) {
        const baseKey = allowOtherBaseKey(childKey);
        const baseChild = baseKey ? findChildField(field, baseKey) : undefined;
        if (baseChild && isAllowOtherField(baseChild) && isWritableField(baseChild)) {
          if (typeof childValue !== "string") {
            return { ok: false, code: "invalid_value", message: `Invalid value for ${childKey}` };
          }
          entry[childKey] = childValue;
          continue;
        }
        return { ok: false, code: "unknown_field", message: `Unknown field "${childKey}" in ${field.key}` };
      }
      if (!isWritableField(child)) {
        // Known calculated/read-only/display children are ignored; the server recomputes them.
        continue;
      }
      if (child.type === "repeater") {
        const nested = sanitizeRepeaterEntries(child, childValue);
        if (!nested.ok) return nested;
        entry[childKey] = nested.value;
      } else if (child.type === "file") {
        const sanitized = sanitizeFileValue(child, childValue);
        if (!sanitized.ok) return sanitized;
        entry[childKey] = sanitized.value;
      } else {
        if (!isJsonValue(childValue)) return { ok: false, code: "invalid_value", message: `Invalid value for ${childKey}` };
        entry[childKey] = clone(childValue);
      }
    }
    output.push(entry);
  }
  return { ok: true, value: output };
}

function visibleValuesForFields(
  fields: FormField[],
  engine: FormEngine,
  scope: Record<string, unknown> | undefined,
  output: Record<string, unknown>,
): void {
  for (const field of fields) {
    if (field.type === "hidden" || !engine.isFieldVisible(field, scope)) continue;
    if (isDisplayField(field)) continue;
    if (field.type === "group") {
      visibleValuesForFields(field.children ?? [], engine, scope, output);
      continue;
    }
    if (field.type === "repeater") {
      const instances = engine.getRepeaterInstances(field.key);
      output[field.key] = instances.map((instance) => {
        const itemValues: Record<string, unknown> = {};
        visibleValuesForFields(field.children ?? [], engine, instance, itemValues);
        return itemValues;
      });
      continue;
    }
    const rawValue = engine.getValue(field.key, scope);
    if (rawValue === undefined) continue;
    if (isAllowOtherField(field)) {
      const otherText = engine.getValue(otherFieldKey(field.key), scope);
      output[field.key] = clone(resolveAllowOtherValue(field, rawValue, otherText));
      continue;
    }
    output[field.key] = clone(rawValue);
  }
}

/** Visible, server-resolved values only; hidden fields and display fields are excluded. */
export function collectAuthoritativeValues(definition: FormDefinition, engine: FormEngine): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const section of definition.sections) {
    if (!engine.isSectionVisible(section)) continue;
    visibleValuesForFields(section.fields, engine, undefined, output);
  }
  return output;
}

function fieldErrorsFor(session: AuthoritativeSessionRecord, fieldKey: string): string[] {
  return (session.errors ?? []).filter((error) => error.fieldKey === fieldKey).map((error) => error.message);
}

function lookupTriggerFor(field: FormField): "initial" | "onChange" | "manual" | "once" {
  const explicit = field.lookup?.trigger;
  if (explicit === "initial" || explicit === "onChange" || explicit === "manual" || explicit === "once") return explicit;
  const legacy = field.lookup?.parameters?.lookupCondition;
  if (legacy === "once") return "once";
  if (legacy === "onButton") return "manual";
  if (typeof legacy === "string" && legacy.trim() !== "") return "onChange";
  return "initial";
}

function buildFieldView(field: FormField, engine: FormEngine, session: AuthoritativeSessionRecord, scope?: Record<string, unknown>): AuthoritativeFieldView {
  const visible = field.type === "hidden" ? false : engine.isFieldVisible(field, scope);
  const legacyNoResults = field.lookup?.parameters?.noResultsMessage;
  const noResultsMessage =
    field.lookup?.noResultsMessage ??
    (typeof legacyNoResults === "string" && legacyNoResults.trim() ? legacyNoResults : undefined);
  const base: AuthoritativeFieldView = {
    key: field.key,
    type: field.type,
    label: field.label || field.key,
    hint: visible ? engine.getFieldHint(field) : undefined,
    visible,
    required: visible ? engine.isFieldRequired(field, scope) : false,
    readOnly: visible ? engine.isFieldReadOnly(field, scope) : false,
    errors: visible ? fieldErrorsFor(session, field.key) : [],
    ...(field.lookup
      ? {
          lookup: true,
          lookupTrigger: lookupTriggerFor(field),
          lookupDependencyKey: engine.getLookupDependencyKey(field),
          ...(noResultsMessage ? { lookupNoResultsMessage: noResultsMessage } : {}),
        }
      : {}),
    ...(field.placeholder ? { placeholder: field.placeholder } : {}),
    ...(field.layout ? { layout: { ...field.layout } } : {}),
  };
  if (!visible) return base;
  if (field.type === "group") {
    return {
      ...base,
      children: (field.children ?? []).map((child) => buildFieldView(child, engine, session, scope)),
    };
  }
  if (field.type === "repeater") {
    const instances = engine.getRepeaterInstances(field.key);
    return {
      ...base,
      ...(field.addLabel ? { addLabel: field.addLabel } : {}),
      ...(field.removeLabel ? { removeLabel: field.removeLabel } : {}),
      ...(field.minItems !== undefined ? { minItems: field.minItems } : {}),
      ...(field.maxItems !== undefined ? { maxItems: field.maxItems } : {}),
      children: (field.children ?? []).map((child) => buildFieldView(child, engine, session, undefined)),
      instances: instances.map((instance, index) => ({
        index,
        fields: (field.children ?? []).map((child) => buildFieldView(child, engine, session, instance)),
      })),
    };
  }
  const choices = engine.getFieldChoices(field);
  const validation = publicValidation(field.validation);
  const otherValue = isAllowOtherField(field) ? engine.getValue(otherFieldKey(field.key), scope) : undefined;
  return {
    ...base,
    value: clone(engine.getValue(field.key, scope)),
    ...(field.content !== undefined ? { content: field.content } : {}),
    ...(field.description !== undefined ? { description: field.description } : {}),
    ...(choices.length > 0 ? { options: choices } : {}),
    ...(field.multiple ? { multiple: true } : {}),
    ...(isAllowOtherField(field)
      ? {
          allowOther: true,
          otherLabel: fieldOtherLabel(field),
          ...(typeof otherValue === "string" ? { otherValue } : {}),
        }
      : {}),
    ...(validation ? { validation } : {}),
    ...(field.selectLabel ? { selectLabel: field.selectLabel } : {}),
  };
}

/** Build the authoritative view state from a session and an in-memory engine. */
export function buildAuthoritativeView(
  session: AuthoritativeSessionRecord,
  definition: FormDefinition,
  engine: FormEngine,
): AuthoritativeViewState {
  const visibleSections = engine.getVisibleSections();
  const sections: AuthoritativeSectionView[] = definition.sections.map((section) => {
    const visible = engine.isSectionVisible(section);
    return {
      id: section.id,
      title: section.title,
      ...(section.description ? { description: section.description } : {}),
      visible,
      fields: visible ? section.fields.map((field) => buildFieldView(field, engine, session)) : [],
    };
  });

  let stageId: string | null = null;
  let sectionId: string | null = null;
  let step = 0;
  let totalSteps = Math.max(visibleSections.length, 1);
  let progress = null as AuthoritativeViewState["progress"];
  if (session.phase === "form") {
    if (definition.flow) {
      stageId = session.stageId ?? engine.getInitialFormStageId();
      const stage = stageId ? engine.getStage(stageId) : undefined;
      sectionId = stage?.sectionId ?? null;
      progress = engine.getFlowProgress(stageId ?? undefined);
      step = progress?.step ?? 1;
      totalSteps = progress?.total ?? 1;
    } else {
      step = Math.max(0, Math.min(session.step, Math.max(visibleSections.length - 1, 0)));
      sectionId = visibleSections[step]?.id ?? null;
      totalSteps = Math.max(visibleSections.length, 1);
    }
  } else if (definition.flow) {
    stageId = session.stageId;
    progress = stageId ? engine.getFlowProgress(stageId) : null;
  }

  const view: AuthoritativeViewState = {
    sessionId: session.id,
    revision: session.revision,
    status: session.status,
    formId: session.formId,
    formVersion: session.formVersion,
    definitionHash: session.definitionHash,
    phase: session.phase,
    stageId,
    sectionId,
    step: definition.flow ? step : step + 1,
    totalSteps,
    progress,
    sections,
    values: session.phase === "success" ? {} : collectAuthoritativeValues(definition, engine),
    errors: clone(session.errors ?? []),
  };
  if (session.phase === "check") {
    view.summary = engine.getSummary();
  }
  if (session.phase === "success") {
    if (session.confirmation) view.confirmation = clone(session.confirmation);
    if (session.payload) {
      // Keep only the safe confirmation fields; raw submission values remain server-side.
      view.summary = undefined;
    }
  }
  return view;
}

/** Rehydrate an engine from a stored snapshot and build its view (no script execution). */
export function renderAuthoritativeView(
  session: AuthoritativeSessionRecord,
  definition: FormDefinition,
  context: AuthoritativeContext = {},
): AuthoritativeViewState {
  const engine = new FormEngine(definition, {
    tokens: clone(context.tokens ?? {}),
    now: context.now ?? session.updatedAt,
    functions: context.functions,
  });
  engine.restoreSnapshot(session.engineState);
  return buildAuthoritativeView(session, definition, engine);
}

export function createAuthoritativeSessionRecord(params: {
  id: string;
  definition: FormDefinition;
  formVersion: string;
  definitionHash: string;
  ownerId: string;
  context?: AuthoritativeContext;
  now?: string;
}): { session: AuthoritativeSessionRecord; view: AuthoritativeViewState } {
  const now = params.now ?? new Date().toISOString();
  const runtime = createAuthorityRuntime(params.definition, { context: params.context, runInitial: true });
  const stageId = params.definition.flow ? runtime.engine.getInitialFormStageId() : null;
  const session: AuthoritativeSessionRecord = {
    id: params.id,
    formId: params.definition.id,
    formVersion: params.formVersion,
    definitionHash: params.definitionHash,
    ownerId: params.ownerId,
    revision: 1,
    status: "draft",
    phase: "form",
    stageId,
    step: 0,
    engineState: runtime.engine.exportSnapshot(),
    inputs: {},
    errors: [],
    createdAt: now,
    updatedAt: now,
  };
  const view = buildAuthoritativeView(session, params.definition, runtime.engine);
  runtime.dispose();
  return { session, view };
}

/**
 * Apply client input changes to a draft session. Calculated, hidden, read-only,
 * display and unknown fields are rejected; all conditions/calculations and
 * mapped scripts are re-evaluated server-side. The whole request is atomic.
 */
export function applyAuthoritativeInputs(
  session: AuthoritativeSessionRecord,
  definition: FormDefinition,
  changes: Record<string, unknown>,
  context: AuthoritativeContext = {},
  now = new Date().toISOString(),
): AuthoritativeMutationResult {
  if (session.status === "submitted") {
    return {
      ok: false,
      session,
      view: renderAuthoritativeView(session, definition, context),
      rejected: [{ fieldKey: "*", code: "session_submitted", message: "This session has already been submitted." }],
    };
  }
  const runtime = createAuthorityRuntime(definition, { context, snapshot: session.engineState, runInitial: false });
  const activeFieldKeys = (() => {
    if (session.phase !== "form") return new Set<string>();
    let section: FormSection | undefined;
    if (definition.flow) {
      const stageId = session.stageId ?? runtime.engine.getInitialFormStageId();
      const stage = stageId ? runtime.engine.getStage(stageId) : undefined;
      section = stage?.sectionId ? runtime.engine.getSection(stage.sectionId) : undefined;
    } else {
      const visible = runtime.engine.getVisibleSections();
      section = visible[Math.max(0, Math.min(session.step, Math.max(visible.length - 1, 0)))];
    }
    const keys = new Set<string>();
    if (section) walkFormFields(section.fields, (field) => keys.add(field.key));
    return keys;
  })();
  const rejected: AuthoritativeRejection[] = [];
  const accepted: Array<{ fieldKey: string; value: unknown }> = [];
  for (const [fieldKey, rawValue] of Object.entries(changes ?? {})) {
    let field = runtime.engine.getField(fieldKey);
    let companionOf: string | undefined;
    if (!field) {
      const baseKey = allowOtherBaseKey(fieldKey);
      const base = baseKey ? runtime.engine.getField(baseKey) : undefined;
      if (base && isAllowOtherField(base)) {
        field = base;
        companionOf = baseKey;
      }
    }
    if (!field) {
      rejected.push({ fieldKey, code: "unknown_field", message: `Unknown field "${fieldKey}".` });
      continue;
    }
    if (session.phase !== "form" || !activeFieldKeys.has(field.key)) {
      rejected.push({
        fieldKey,
        code: "field_not_on_current_step",
        message: `"${fieldKey}" is not on the active form step.`,
      });
      continue;
    }
    if (!isWritableField(field)) {
      rejected.push({ fieldKey, code: "field_not_writable", message: `"${fieldKey}" is calculated, read-only or display-only and cannot be changed.` });
      continue;
    }
    if (!runtime.engine.isFieldVisible(field)) {
      rejected.push({ fieldKey, code: "field_hidden", message: `"${fieldKey}" is not visible in the current form state.` });
      continue;
    }
    if (runtime.engine.isFieldReadOnly(field)) {
      rejected.push({ fieldKey, code: "field_read_only", message: `"${fieldKey}" is read-only in the current form state.` });
      continue;
    }
    if (companionOf) {
      if (typeof rawValue !== "string") {
        rejected.push({ fieldKey, code: "invalid_value", message: `Invalid value for "${fieldKey}".` });
        continue;
      }
      accepted.push({ fieldKey, value: rawValue });
      continue;
    }
    if (field.type === "repeater") {
      const sanitized = sanitizeRepeaterEntries(field, rawValue);
      if (!sanitized.ok) {
        rejected.push({ fieldKey, code: sanitized.code, message: sanitized.message });
        continue;
      }
      accepted.push({ fieldKey, value: sanitized.value });
      continue;
    }
    if (field.type === "file") {
      const sanitized = sanitizeFileValue(field, rawValue);
      if (!sanitized.ok) {
        rejected.push({ fieldKey, code: sanitized.code, message: sanitized.message });
        continue;
      }
      accepted.push({ fieldKey, value: sanitized.value });
      continue;
    }
    if (!isJsonValue(rawValue) || (typeof rawValue === "object" && rawValue !== null && !Array.isArray(rawValue))) {
      rejected.push({ fieldKey, code: "invalid_value", message: `Invalid value for "${fieldKey}".` });
      continue;
    }
    accepted.push({ fieldKey, value: clone(rawValue) });
  }

  if (rejected.length > 0) {
    const view = buildAuthoritativeView(session, definition, runtime.engine);
    runtime.dispose();
    return { ok: false, session, view, rejected };
  }

  for (const { fieldKey, value } of accepted) {
    if (allowOtherBaseKey(fieldKey)) {
      // Companion values share the base field's error key so a later validation
      // pass clears/reports errors against the visible choice control.
      runtime.engine.setValue(fieldKey, value);
      continue;
    }
    const applied = runtime.api.setFieldValue(fieldKey, value);
    if (!applied) {
      rejected.push({ fieldKey, code: "invalid_value", message: `Could not apply "${fieldKey}".` });
    }
  }
  if (rejected.length > 0) {
    const view = buildAuthoritativeView(session, definition, runtime.engine);
    runtime.dispose();
    return { ok: false, session, view, rejected };
  }

  const acceptedKeys = new Set(accepted.map((entry) => entry.fieldKey));
  for (const key of [...acceptedKeys]) {
    const baseKey = allowOtherBaseKey(key);
    if (baseKey) acceptedKeys.add(baseKey);
  }
  const nextSession: AuthoritativeSessionRecord = {
    ...clone(session),
    revision: session.revision + 1,
    updatedAt: now,
    engineState: runtime.engine.exportSnapshot(),
    inputs: { ...clone(session.inputs), ...Object.fromEntries(accepted.map((entry) => [entry.fieldKey, clone(entry.value)])) },
    errors: (session.errors ?? []).filter((error) => {
      for (const key of acceptedKeys) {
        if (error.fieldKey === key || error.key === key || error.key.startsWith(`${key}[`) || error.key.startsWith(`${key}.`)) return false;
      }
      return true;
    }),
  };
  const view = buildAuthoritativeView(nextSession, definition, runtime.engine);
  runtime.dispose();
  return { ok: true, session: nextSession, view };
}

function filterErrors(errors: FormValidationError[]): FormValidationError[] {
  return errors.map((error) => ({ ...error }));
}

/** Server-authoritative validation + navigation command. */
export function navigateAuthoritativeSession(
  session: AuthoritativeSessionRecord,
  definition: FormDefinition,
  action: "next" | "previous" | "goToStage",
  options: { targetStageId?: string; context?: AuthoritativeContext; now?: string } = {},
): AuthoritativeMutationResult {
  const context = options.context ?? {};
  const now = options.now ?? new Date().toISOString();
  if (session.status === "submitted") {
    return {
      ok: false,
      session,
      view: renderAuthoritativeView(session, definition, context),
      rejected: [{ fieldKey: "*", code: "session_submitted", message: "This session has already been submitted." }],
    };
  }
  const runtime = createAuthorityRuntime(definition, { context, snapshot: session.engineState, runInitial: false });
  let next: AuthoritativeSessionRecord = { ...clone(session), updatedAt: now, errors: [] };
  const bad = (code: string, message: string, status?: number): AuthoritativeMutationResult => ({
    ok: false,
    session: next,
    view: buildAuthoritativeView(next, definition, runtime.engine),
    rejected: [{ fieldKey: "*", code, message }],
    ...(status ? {} : {}),
  });

  if (action === "previous") {
    if (next.phase === "check") {
      next.phase = "form";
      next.errors = [];
    } else if (next.phase === "form") {
      if (definition.flow) {
        const currentStage = next.stageId ?? runtime.engine.getInitialFormStageId();
        const previous = currentStage ? runtime.engine.getPreviousFormStageId(currentStage) : null;
        if (!previous) {
          runtime.dispose();
          return bad("at_start", "There is no previous step.");
        }
        next.stageId = previous;
      } else {
        const visible = runtime.engine.getVisibleSections();
        if (next.step <= 0) {
          runtime.dispose();
          return bad("at_start", "There is no previous step.");
        }
        next.step = Math.min(next.step - 1, Math.max(visible.length - 1, 0));
      }
      next.errors = [];
    } else {
      runtime.dispose();
      return bad("invalid_navigation", "Cannot go back after submission.");
    }
    next.revision = session.revision + 1;
    next.engineState = runtime.engine.exportSnapshot();
    const view = buildAuthoritativeView(next, definition, runtime.engine);
    runtime.dispose();
    return { ok: true, session: next, view };
  }

  if (action === "goToStage") {
    if (!definition.flow || next.phase !== "form") {
      runtime.dispose();
      return bad("invalid_navigation", "Stage navigation is only available for active flow form steps.");
    }
    const targetStageId = options.targetStageId;
    const targetStage = targetStageId ? runtime.engine.getStage(targetStageId) : undefined;
    if (!targetStage || targetStage.type !== "form" || !targetStage.sectionId) {
      runtime.dispose();
      return bad("stage_not_available", "The requested stage is not available.");
    }
    const section = runtime.engine.getSection(targetStage.sectionId);
    if (!section || !runtime.engine.isSectionVisible(section)) {
      runtime.dispose();
      return bad("stage_not_available", "The requested stage is not visible on the active flow path.");
    }
    const path = runtime.engine.resolveFlowPath().filter((stage: FormStage) => stage.type === "form" && runtime.engine.isSectionVisible(runtime.engine.getSection(stage.sectionId!)!));
    const currentStageId = next.stageId ?? runtime.engine.getInitialFormStageId();
    const currentIndex = path.findIndex((stage) => stage.id === currentStageId);
    const targetIndex = path.findIndex((stage) => stage.id === targetStageId);
    if (targetIndex < 0 || currentIndex < 0 || targetIndex > currentIndex) {
      runtime.dispose();
      return bad("stage_not_available", "Stages can only be revisited; use next to advance through the flow.");
    }
    next.stageId = targetStage.id;
    next.errors = [];
    next.revision = session.revision + 1;
    next.engineState = runtime.engine.exportSnapshot();
    const view = buildAuthoritativeView(next, definition, runtime.engine);
    runtime.dispose();
    return { ok: true, session: next, view };
  }

  // action === "next"
  if (next.phase === "check") {
    runtime.dispose();
    return bad("invalid_navigation", "Already at the check-your-answers step; submit or go back.");
  }
  if (next.phase !== "form") {
    runtime.dispose();
    return bad("invalid_navigation", "Navigation is not available after submission.");
  }

  runtime.runner.run("validate");
  const flow = definition.flow;
  const activeStageId = flow ? next.stageId ?? runtime.engine.getInitialFormStageId() : null;
  const visible = runtime.engine.getVisibleSections();
  const currentSection: FormSection | undefined = flow
    ? runtime.engine.getSection(runtime.engine.getStage(activeStageId ?? undefined)?.sectionId)
    : visible[Math.max(0, Math.min(next.step, Math.max(visible.length - 1, 0)))];
  let errors: FormValidationError[] = [];
  if (currentSection) errors = runtime.engine.validateSection(currentSection);
  if (errors.length === 0) {
    // Section passed; also ensure no other active script errors block advancing.
    errors = runtime.engine.validate().filter((error) => error.fieldKey && currentSection?.fields.some((field) => field.key === error.fieldKey));
  }
  if (errors.length > 0) {
    next.errors = filterErrors(errors);
    next.revision = session.revision + 1;
    next.engineState = runtime.engine.exportSnapshot();
    const view = buildAuthoritativeView(next, definition, runtime.engine);
    runtime.dispose();
    return { ok: false, session: next, view, errors: clone(errors) };
  }
  next.errors = [];
  if (flow) {
    const nextStage = activeStageId ? runtime.engine.getNextFormStageId(activeStageId) : null;
    if (nextStage) {
      next.stageId = nextStage;
    } else {
      next.phase = "check";
      next.stageId = activeStageId ?? null;
    }
  } else if (next.step < visible.length - 1) {
    next.step += 1;
  } else {
    next.phase = "check";
  }
  next.revision = session.revision + 1;
  next.engineState = runtime.engine.exportSnapshot();
  const view = buildAuthoritativeView(next, definition, runtime.engine);
  runtime.dispose();
  return { ok: true, session: next, view };
}

export interface AuthoritativeSubmissionEvaluation {
  ok: boolean;
  errors: FormValidationError[];
  payload?: FormSubmitPayload;
  engineState: FormEngineSnapshot;
  view: AuthoritativeViewState;
}

/**
 * Validate and compute the authoritative submission payload without marking the
 * session submitted. The service calls onSubmit/actions, then commits success.
 */
export function evaluateAuthoritativeSubmission(
  session: AuthoritativeSessionRecord,
  definition: FormDefinition,
  context: AuthoritativeContext = {},
  now = new Date().toISOString(),
): AuthoritativeSubmissionEvaluation {
  const runtime = createAuthorityRuntime(definition, { context, snapshot: session.engineState, runInitial: false });
  runtime.runner.run("validate");
  let errors = runtime.engine.validate();
  if (errors.length === 0) {
    runtime.runner.run("submit");
    errors = runtime.engine.validate();
  }
  const candidate: AuthoritativeSessionRecord = {
    ...clone(session),
    engineState: runtime.engine.exportSnapshot(),
    errors: filterErrors(errors),
  };
  const view = buildAuthoritativeView(candidate, definition, runtime.engine);
  if (errors.length > 0) {
    runtime.dispose();
    return { ok: false, errors: clone(errors), engineState: candidate.engineState, view };
  }
  const payload = runtime.engine.buildPayload(true);
  payload.values = collectAuthoritativeValues(definition, runtime.engine);
  payload.tokens = clone(context.tokens ?? {});
  payload.submittedAt = now;
  runtime.dispose();
  return { ok: true, errors: [], payload, engineState: candidate.engineState, view };
}

/** Strip rules, formulas, scripts and private metadata from a definition for the browser. */
export function toPublicFormDefinition(definition: FormDefinition): PublicFormDefinition {
  const cleanField = (field: FormField): FormField | null => {
    // Hidden fields are server-only and are omitted entirely.
    if (field.type === "hidden" || field.hidden) return null;
    const next: FormField = {
      key: field.key,
      type: field.type,
      label: field.label,
    };
    if (field.hint) next.hint = field.hint;
    if (field.placeholder) next.placeholder = field.placeholder;
    if (field.required && !field.requiredWhen) next.required = true;
    if (field.readOnly && !field.readOnlyWhen) next.readOnly = true;
    // Defaults are server state (they may contain prefills or hidden data); never send them in the definition.
    if (field.summary) next.summary = true;
    if (field.options) next.options = clone(field.options);
    if (field.multiple) next.multiple = true;
    if (field.allowOther) {
      next.allowOther = true;
      next.otherLabel = fieldOtherLabel(field);
    }
    if (field.requiredMessage) next.requiredMessage = field.requiredMessage;
    const validation = publicValidation(field.validation);
    if (validation) next.validation = validation;
    if (field.selectLabel) next.selectLabel = field.selectLabel;
    if (field.content !== undefined) next.content = field.content;
    if (field.description !== undefined) next.description = field.description;
    if (field.minItems !== undefined) next.minItems = field.minItems;
    if (field.maxItems !== undefined) next.maxItems = field.maxItems;
    if (field.minItemsMessage) next.minItemsMessage = field.minItemsMessage;
    if (field.maxItemsMessage) next.maxItemsMessage = field.maxItemsMessage;
    if (field.addLabel) next.addLabel = field.addLabel;
    if (field.removeLabel) next.removeLabel = field.removeLabel;
    if (field.layout) next.layout = { ...field.layout };
    if (field.lookup) {
      // Do not expose backend lookup source/parameters; choices come from the lookup endpoint.
      next.lookup = { source: "server" };
    }
    if (field.type === "calculated") {
      next.readOnly = true;
    }
    if (field.children?.length) {
      next.children = field.children.map(cleanField).filter((child): child is FormField => child !== null);
    }
    return next;
  };
  return {
    format: definition.format,
    version: definition.version,
    id: definition.id,
    name: definition.name,
    ...(definition.title ? { title: definition.title } : {}),
    ...(definition.description ? { description: definition.description } : {}),
    ...(definition.submission
      ? {
          submission: {
            ...(definition.submission.message ? { message: definition.submission.message } : {}),
            ...(definition.submission.continueLabel ? { continueLabel: definition.submission.continueLabel } : {}),
          },
        }
      : {}),
    sections: definition.sections.map((section) => ({
      id: section.id,
      title: section.title,
      ...(section.description ? { description: section.description } : {}),
      fields: section.fields.map(cleanField).filter((field): field is FormField => field !== null),
    })),
    ...(definition.flow
      ? {
          flow: {
            ...(definition.flow.id ? { id: definition.flow.id } : {}),
            ...(definition.flow.name ? { name: definition.flow.name } : {}),
            start: definition.flow.start,
            stages: definition.flow.stages.map((stage) => ({
              id: stage.id,
              title: stage.title,
              type: stage.type,
              ...(stage.sectionId ? { sectionId: stage.sectionId } : {}),
            })),
          },
        }
      : {}),
  };
}

export function filterVisibleErrors(errors: FormValidationError[], definition: FormDefinition): FormValidationError[] {
  void definition;
  return filterErrors(errors);
}

export { fieldDomId };
