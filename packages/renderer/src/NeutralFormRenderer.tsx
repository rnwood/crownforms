import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  NeutralFormApi,
  NeutralFormEngine,
  neutralFieldDomId,
  walkNeutralFields,
  type NeutralEngineOptions,
  type NeutralField,
  type NeutralForm,
  type NeutralFormApiHost,
  type NeutralFormPhase,
  type NeutralSection,
  type NeutralSubmitPayload,
  type NeutralValidationError,
} from "@crownforms/core";
import { sanitizeFormHtml } from "./FormRenderer";
import { GovUkPage, type GovUkPageProps } from "./layout/GovUkPage";
import { GovUkErrorSummary, GovUkPanel, GovUkSummaryList } from "./components/GovUkComponents";

export interface NeutralSubmitContext {
  payload: NeutralSubmitPayload;
  engine: NeutralFormEngine;
  form: NeutralForm;
}

export interface NeutralSubmitResult {
  reference?: string;
  message?: string;
  redirectUrl?: string;
  [key: string]: unknown;
}

export interface NeutralFormRendererProps {
  form: NeutralForm;
  engineOptions?: Omit<NeutralEngineOptions, "now"> & { now?: Date | string };
  /** Render the GOV.UK page chrome. Defaults to true. */
  chrome?: boolean;
  /** Props for the GOV.UK page chrome. */
  page?: Partial<Omit<GovUkPageProps, "children">>;
  /** Show the check-your-answers step before submitting. Defaults to true. */
  showSummary?: boolean;
  /** Skip straight to confirmation (useful in tests/storybook). */
  initialPhase?: "form" | "check";
  onSubmit?: (context: NeutralSubmitContext) => Promise<NeutralSubmitResult | void> | NeutralSubmitResult | void;
  onSubmitted?: (context: NeutralSubmitContext, result: NeutralSubmitResult) => void;
  onBackToStart?: () => void;
  backHref?: string;
  beforeForm?: ReactNode;
  afterForm?: ReactNode;
  /** Called when a neutral `button` field is activated. */
  onAction?: (field: NeutralField, engine: NeutralFormEngine) => void;
  /** Called once per engine with the bound JavaScript API (`NeutralFormApi`). */
  onReady?: (api: NeutralFormApi) => void;
  /** Receives the bound JavaScript API; cleared when the renderer unmounts. */
  apiRef?: RefObject<NeutralFormApi | null>;
}

/** DOM root carrying the bound `neutralFormApi` property. */
export interface NeutralFormElement extends HTMLElement {
  neutralFormApi?: NeutralFormApi;
}

/** Find the JavaScript API bound to a rendered form (by element, container or selector). */
export function getNeutralFormApi(target?: Element | Document | string | null): NeutralFormApi | undefined {
  if (typeof document === "undefined") return undefined;
  let element: Element | null = null;
  if (typeof target === "string") element = document.querySelector(target);
  else if (target && "querySelector" in target && !(target instanceof Element)) element = target.querySelector("[data-neutral-form-id]");
  else if (target) element = target;
  else element = document.querySelector("[data-neutral-form-id]");
  const direct = (element as NeutralFormElement | null)?.neutralFormApi;
  if (direct) return direct;
  const nested = element?.querySelector?.("[data-neutral-form-id]");
  return (nested as NeutralFormElement | null)?.neutralFormApi;
}

function mergeValidationErrors(primary: NeutralValidationError[], secondary: NeutralValidationError[]): NeutralValidationError[] {
  if (secondary.length === 0) return primary;
  const seen = new Set(primary.map((error) => `${error.fieldKey}|${error.path ?? ""}|${error.message}`));
  const merged = [...primary];
  for (const error of secondary) {
    const key = `${error.fieldKey}|${error.path ?? ""}|${error.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(error);
    }
  }
  return merged;
}

type Phase = "form" | "check" | "success";

function localReference(): string {
  return `CF-${Date.now().toString().slice(-6)}`;
}

function readValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

function interpolateMessage(template: string, form: NeutralForm, reference: string, submittedAt: string): string {
  return template
    .replaceAll("{{0}}", reference)
    .replaceAll("#HIDDENUNQFORMREFNO#", reference)
    .replaceAll("{{1}}", form.title ?? form.name)
    .replaceAll("{{5}}", submittedAt.slice(0, 10));
}

function messageHasMarkup(message: string): boolean {
  return /<\/?[a-z][\s\S]*>/i.test(message);
}

export function NeutralFormRenderer({
  form,
  engineOptions,
  chrome = true,
  page,
  showSummary = true,
  initialPhase = "form",
  onSubmit,
  onSubmitted,
  onBackToStart,
  backHref = "/",
  beforeForm,
  afterForm,
  onAction,
  onReady,
  apiRef,
}: NeutralFormRendererProps) {
  const initialValues = engineOptions?.initialValues;
  const tokens = engineOptions?.tokens;
  const now = engineOptions?.now;
  const lookupAdapter = engineOptions?.lookupAdapter;
  const functions = engineOptions?.functions;
  const engine = useMemo(
    () => new NeutralFormEngine(form, { initialValues, tokens, now, validateOnInit: engineOptions?.validateOnInit, lookupAdapter, functions }),
    [form, initialValues, tokens, now, engineOptions?.validateOnInit, lookupAdapter, functions],
  );
  const subscribe = useCallback((listener: () => void) => engine.subscribe(listener), [engine]);
  const getSnapshot = useCallback(() => engine.getVersion(), [engine]);
  const renderVersion = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const [phase, setPhase] = useState<Phase>(initialPhase);
  const [step, setStep] = useState(0);
  const [currentStageId, setCurrentStageId] = useState<string | null>(null);
  const [errors, setErrors] = useState<NeutralValidationError[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<NeutralSubmitResult | null>(null);
  const [submittedAt, setSubmittedAt] = useState<string>("");
  const errorSummaryId = useRef(`neutral-error-summary-${form.id.replace(/[^A-Za-z0-9_-]/g, "-")}`).current;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const phaseRef = useRef<NeutralFormPhase>(phase);
  const stageRef = useRef<string | null>(null);
  const resultRef = useRef<Record<string, unknown> | null>(null);
  const handlersRef = useRef<{ next: () => void; previous: () => void; submit: () => Promise<void> }>({
    next: () => undefined,
    previous: () => undefined,
    submit: async () => undefined,
  });
  const onReadyRef = useRef(onReady);
  const apiRefPropRef = useRef(apiRef);
  onReadyRef.current = onReady;
  apiRefPropRef.current = apiRef;
  const host = useMemo<NeutralFormApiHost>(
    () => ({
      getPhase: () => phaseRef.current,
      getStageId: () => stageRef.current,
      getResult: () => resultRef.current,
      goToStage: (stageId: string) => {
        setErrors([]);
        setPhase("form");
        setCurrentStageId(stageId);
        if (typeof window !== "undefined") window.scrollTo(0, 0);
      },
      next: () => handlersRef.current.next(),
      previous: () => handlersRef.current.previous(),
      submit: () => handlersRef.current.submit(),
      valuesChanged: (changed: string[]) => {
        if (changed.length === 0) return;
        setErrors((current) => {
          const next = current.filter(
            (error) => !changed.some((key) => error.key === key || error.fieldKey === key || error.key.startsWith(`${key}[`) || error.key.startsWith(`${key}.`)),
          );
          return next.length === current.length ? current : next;
        });
      },
    }),
    [],
  );
  const api = useMemo(() => new NeutralFormApi(engine, host), [engine, host]);

  useEffect(() => {
    const propRef = apiRefPropRef.current;
    if (propRef) propRef.current = api;
    const node = rootRef.current as NeutralFormElement | null;
    if (node) node.neutralFormApi = api;
    onReadyRef.current?.(api);
    return () => {
      if (propRef && propRef.current === api) propRef.current = null;
      if (node && node.neutralFormApi === api) delete node.neutralFormApi;
      api.dispose();
    };
  }, [api]);

  useEffect(() => {
    setPhase(initialPhase);
    setStep(0);
    setCurrentStageId(null);
    setErrors([]);
    setSubmitting(false);
    setSubmitError(null);
    setResult(null);
    setSubmittedAt("");
    // Reset only when a new engine/form is supplied.
  }, [engine, initialPhase]);

  useEffect(() => {
    if (!engine.hasLookupAdapter()) return;
    for (const section of form.sections) {
      if (!engine.isSectionVisible(section)) continue;
      walkNeutralFields(section.fields, (field) => {
        if (field.lookup && engine.getLookupStatus(field.key) === "idle") {
          void engine.loadFieldLookup(field);
        }
      });
    }
  }, [engine, renderVersion, form]);

  const scriptErrors = engine.getScriptValidationErrors();
  const displayErrors = mergeValidationErrors(errors, scriptErrors);
  const displayErrorKey = displayErrors.map((error) => `${error.key}|${error.fieldKey}|${error.message}`).join("||");
  const previousErrorCount = useRef(0);
  useEffect(() => {
    const hadErrors = previousErrorCount.current > 0;
    previousErrorCount.current = displayErrors.length;
    // Move focus when errors first appear, but not when typing clears one of
    // several errors (that would steal focus from the input being edited).
    if (displayErrors.length > 0 && !hadErrors) {
      const target = document.getElementById(errorSummaryId);
      if (target instanceof HTMLElement) target.focus({ preventScroll: true });
    }
  }, [displayErrorKey, errorSummaryId]);

  const scrollTop = (): void => {
    if (typeof window !== "undefined") window.scrollTo(0, 0);
  };

  const flow = form.flow;
  const visibleSections = engine.getVisibleSections();
  const safeStep = Math.min(step, Math.max(visibleSections.length - 1, 0));
  const initialFormStageId = flow ? engine.getInitialFormStageId() : null;
  const activeStageId = flow ? currentStageId ?? initialFormStageId : null;
  const activeStage = activeStageId ? engine.getStage(activeStageId) : undefined;
  const flowSection = activeStage?.sectionId ? engine.getSection(activeStage.sectionId) : undefined;
  const currentSection: NeutralSection | undefined = flow ? flowSection : visibleSections[safeStep];
  const flowProgress = flow ? engine.getFlowProgress(activeStageId ?? undefined) : null;
  const displayedStep = flow ? flowProgress?.step ?? 1 : safeStep + 1;
  const displayedTotal = flow ? flowProgress?.total ?? 0 : visibleSections.length;
  const flowPreviousStage = flow && activeStageId ? engine.getPreviousFormStageId(activeStageId) : null;
  const readOnly = (field: NeutralField, scope?: Record<string, unknown>): boolean => engine.isFieldReadOnly(field, scope);
  const fieldError = (key: string, fieldKey: string, scopePrefix?: string): NeutralValidationError | undefined => {
    const expected = scopePrefix ? `${scopePrefix}.${key}` : key;
    return displayErrors.find((error) => error.key === expected) ?? displayErrors.find((error) => error.fieldKey === fieldKey && (scopePrefix ? error.path === scopePrefix : !error.path));
  };

  // Expose the latest renderer state/navigation to the JavaScript API host.
  phaseRef.current = phase;
  stageRef.current = activeStageId;
  resultRef.current = result as Record<string, unknown> | null;

  const previousPhaseRef = useRef<NeutralFormPhase>(phase);
  useEffect(() => {
    if (previousPhaseRef.current === phase) return;
    api.notify("phaseChange", { phase, previousPhase: previousPhaseRef.current });
    previousPhaseRef.current = phase;
  }, [phase, api]);
  const previousStageRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (previousStageRef.current === activeStageId) return;
    const previousStageId = previousStageRef.current ?? null;
    previousStageRef.current = activeStageId;
    api.notify("stageChange", { stageId: activeStageId, previousStageId, progress: flowProgress });
  }, [activeStageId, api]);
  const previousValidationKeyRef = useRef("");
  useEffect(() => {
    if (previousValidationKeyRef.current === displayErrorKey) return;
    previousValidationKeyRef.current = displayErrorKey;
    api.notify("validation", { errors: displayErrors });
  }, [displayErrorKey, api]);

  const handleContinue = (event?: FormEvent): void => {
    event?.preventDefault();
    if (!currentSection) {
      if (flow && activeStageId) {
        const nextStage = engine.getNextFormStageId(activeStageId);
        if (nextStage) {
          setCurrentStageId(nextStage);
          scrollTop();
          return;
        }
      }
      if (showSummary) setPhase("check");
      return;
    }
    const sectionErrors = engine.validateSection(currentSection);
    if (sectionErrors.length > 0) {
      setErrors(sectionErrors);
      return;
    }
    setErrors([]);
    if (flow) {
      const nextStage = activeStageId ? engine.getNextFormStageId(activeStageId) : null;
      if (nextStage) {
        setCurrentStageId(nextStage);
        scrollTop();
      } else if (showSummary) {
        setPhase("check");
        scrollTop();
      } else {
        void handleSubmit();
      }
      return;
    }
    if (safeStep < visibleSections.length - 1) {
      setStep(safeStep + 1);
      scrollTop();
    } else if (showSummary) {
      setPhase("check");
      scrollTop();
    } else {
      void handleSubmit();
    }
  };

  const handleBack = (event?: MouseEvent): void => {
    event?.preventDefault();
    setErrors([]);
    if (phase === "check") {
      setPhase("form");
      if (flow && !activeStageId) {
        const formStageIds = flowProgress?.formStageIds ?? [];
        const last = formStageIds[formStageIds.length - 1];
        if (last) setCurrentStageId(last);
      }
      if (!flow) setStep(Math.max(visibleSections.length - 1, 0));
      scrollTop();
      return;
    }
    if (flow) {
      if (flowPreviousStage) {
        setCurrentStageId(flowPreviousStage);
        scrollTop();
        return;
      }
      if (onBackToStart) onBackToStart();
      return;
    }
    if (safeStep > 0) {
      setStep(safeStep - 1);
      scrollTop();
      return;
    }
    if (onBackToStart) onBackToStart();
  };

  const handleSubmit = async (): Promise<void> => {
    const validationErrors = engine.validate();
    if (validationErrors.length > 0) {
      setErrors(validationErrors);
      setPhase("form");
      const first = validationErrors[0]!;
      if (flow) {
        const errorStage = flow.stages.find((stage) => stage.type === "form" && stage.sectionId === first.sectionId);
        if (errorStage) setCurrentStageId(errorStage.id);
        else setCurrentStageId(engine.getInitialFormStageId());
      } else {
        const index = visibleSections.findIndex((section) => section.id === first.sectionId);
        if (index >= 0) setStep(index);
      }
      scrollTop();
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    const context: NeutralSubmitContext = { payload: engine.buildPayload(true), engine, form };
    api.notify("submit", { payload: context.payload });
    try {
      const outcome = (await onSubmit?.(context)) ?? {};
      const finalResult: NeutralSubmitResult = {
        ...outcome,
        reference: outcome.reference ?? localReference(),
      };
      const at = new Date().toISOString();
      setResult(finalResult);
      setSubmittedAt(at);
      setErrors([]);
      setPhase("success");
      scrollTop();
      onSubmitted?.(context, finalResult);
      api.notify("submitted", { payload: context.payload, result: finalResult as Record<string, unknown> });
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  handlersRef.current = { next: () => handleContinue(), previous: () => handleBack(), submit: handleSubmit };

  const renderSummaryMessage = (): ReactNode => {
    const reference = result?.reference ?? "";
    const template = form.submission?.message;
    if (!template) return null;
    const interpolated = interpolateMessage(template, form, reference, submittedAt);
    if (messageHasMarkup(interpolated)) {
      return <div className="govuk-body cf-neutral-message" dangerouslySetInnerHTML={{ __html: sanitizeFormHtml(interpolated) }} />;
    }
    return <p className="govuk-body cf-neutral-message">{interpolated}</p>;
  };

  const renderErrorSummary = (): ReactNode => {
    if (displayErrors.length === 0) return null;
    return (
      <GovUkErrorSummary
        id={errorSummaryId}
        errors={displayErrors.map((error) => ({ text: error.message, href: `#${error.targetId}` }))}
        onErrorClick={() => undefined}
      />
    );
  };

  const describedBy = (id: string, hint?: string, error?: string): string | undefined => {
    const ids = [hint ? `${id}-hint` : "", error ? `${id}-error` : ""].filter(Boolean);
    return ids.length ? ids.join(" ") : undefined;
  };

  const renderField = (field: NeutralField, scope?: Record<string, unknown>, scopePrefix?: string, instanceIndex?: number): ReactNode => {
    if (!engine.isFieldVisible(field, scope)) return null;
    const error = fieldError(field.key, field.key, scopePrefix);
    const fieldReadOnly = readOnly(field, scope);
    const value = engine.getValue(field.key, scope);
    const baseId = neutralFieldDomId(field.key);
    const id = scopePrefix ? `${baseId}-${scopePrefix.replace(/[^A-Za-z0-9]+/g, "-")}` : baseId;
    const hint = engine.getFieldHint(field);
    const hintId = `${id}-hint`;
    const errorId = `${id}-error`;
    const aria = describedBy(id, hint, error?.message);
    const keySuffix = scopePrefix ?? "";
    const wrapperKey = `${field.key}${keySuffix ? `-${keySuffix}` : ""}`;
    const labelText = field.label || field.key;
    const hiddenLabel = field.layout?.labelPosition === "hidden";
    const hintNode = hint ? (
      <div className="govuk-hint" id={hintId} key="hint">
        {hint}
      </div>
    ) : null;
    const errorNode = error ? (
      <p className="govuk-error-message" id={errorId} key="error">
        <span className="govuk-visually-hidden">Error:</span> {error.message}
      </p>
    ) : null;
    const errorClass = error ? " govuk-form-group--error" : "";
    const inputErrorClass = error ? " govuk-input--error" : "";
    const update = (next: unknown): void => {
      engine.setValue(field.key, next, scope);
      if (errors.length > 0) {
        const expectedKey = scopePrefix ? `${scopePrefix}.${field.key}` : field.key;
        setErrors((current) =>
          current.filter((candidate) => !(candidate.key === expectedKey || (candidate.fieldKey === field.key && (scopePrefix ? candidate.path === scopePrefix : !candidate.path)))),
        );
      }
    };
    const textInputClass = `govuk-input${inputErrorClass}`;
    const choices = engine.getFieldChoices(field);
    const lookupStatus = field.lookup ? engine.getLookupStatus(field.key) : undefined;
    const lookupError = field.lookup ? engine.getLookupError(field.key) : undefined;
    const lookupMessage =
      lookupStatus === "loading"
        ? "Loading choices."
        : lookupError
          ? `Could not load choices: ${lookupError}`
          : field.lookup && choices.length === 0 && lookupStatus === "idle" && !engine.hasLookupAdapter()
            ? "Choices for this field require a lookup adapter."
            : null;
    const lookupNode = lookupMessage ? (
      <p className={lookupError ? "govuk-error-message" : "govuk-hint"}>{lookupMessage}</p>
    ) : null;

    if (field.type === "html") {
      return (
        <div key={wrapperKey} className="cf-neutral-html govuk-body" data-field-key={field.key}>
          {field.label ? <h2 className="govuk-heading-m">{field.label}</h2> : null}
          <div dangerouslySetInnerHTML={{ __html: sanitizeFormHtml(field.content ?? "") }} />
        </div>
      );
    }
    if (field.type === "static") {
      return (
        <div key={wrapperKey} className="cf-neutral-static govuk-body" data-field-key={field.key}>
          {field.content ? field.content.split("\n").map((line, index) => <p key={index} className="govuk-body">{line}</p>) : <p className="govuk-body">{field.label}</p>}
        </div>
      );
    }
    if (field.type === "heading") {
      return (
        <h2 key={wrapperKey} className="govuk-heading-m" data-field-key={field.key}>
          {field.label}
        </h2>
      );
    }
    if (field.type === "divider") {
      return <hr key={wrapperKey} className="govuk-section-break govuk-section-break--l govuk-section-break--visible" data-field-key={field.key} />;
    }
    if (field.type === "hidden") {
      return <input key={wrapperKey} type="hidden" id={id} name={field.key} value={readValue(value)} readOnly />;
    }
    if (field.type === "group") {
      const children = (field.children ?? []).map((child) => renderField(child, scope, scopePrefix, instanceIndex));
      if (!field.label) {
        return (
          <div key={wrapperKey} className="cf-neutral-group" data-field-key={field.key}>
            {children}
          </div>
        );
      }
      return (
        <fieldset key={wrapperKey} className="govuk-fieldset cf-neutral-group" data-field-key={field.key}>
          <legend className={`govuk-fieldset__legend govuk-fieldset__legend--m${hiddenLabel ? " govuk-visually-hidden" : ""}`}>{field.label}</legend>
          {children}
        </fieldset>
      );
    }
    if (field.type === "repeater") {
      const instances = engine.getRepeaterInstances(field.key);
      const canAdd = field.maxItems === undefined || instances.length < field.maxItems;
      const canRemove = instances.length > (field.minItems ?? 0);
      const groupError = displayErrors.find((candidate) => candidate.key === (scopePrefix ? `${scopePrefix}.${field.key}` : field.key) && candidate.fieldKey === field.key);
      return (
        <div key={wrapperKey} className={`govuk-form-group${groupError ? " govuk-form-group--error" : ""} cf-neutral-repeater`} data-field-key={field.key}>
          <fieldset className="govuk-fieldset">
            <legend className="govuk-fieldset__legend govuk-fieldset__legend--m">{labelText}</legend>
            {hintNode}
            {groupError ? (
              <p className="govuk-error-message" id={`${id}-error`}>
                <span className="govuk-visually-hidden">Error:</span> {groupError.message}
              </p>
            ) : null}
            {instances.map((instance, index) => (
              <div className="cf-neutral-repeater__item" key={index} data-repeater-index={index}>
                <h3 className="govuk-heading-s">{(field.label || "Item") + " " + (index + 1)}</h3>
                {(field.children ?? []).map((child) => renderField(child, instance, `${field.key}[${index}]`, index))}
                {canRemove ? (
                  <button
                    type="button"
                    className="govuk-button govuk-button--warning govuk-button--secondary govuk-!-margin-bottom-4"
                    onClick={() => engine.removeRepeaterItem(field.key, index)}
                  >
                    {field.removeLabel ?? "Remove"}
                  </button>
                ) : null}
              </div>
            ))}
            {canAdd ? (
              <button
                type="button"
                className="govuk-button govuk-button--secondary"
                onClick={() => engine.addRepeaterItem(field.key)}
              >
                {field.addLabel ?? "Add another"}
              </button>
            ) : null}
          </fieldset>
        </div>
      );
    }
    if (field.type === "button") {
      return (
        <div key={wrapperKey} className="govuk-form-group">
          <button
            type="button"
            className="govuk-button govuk-button--secondary"
            id={id}
            data-field-key={field.key}
            onClick={() => {
              api.notify("action", { field, stageId: activeStageId });
              onAction?.(field, engine);
            }}
          >
            {labelText}
          </button>
        </div>
      );
    }

    const legend = hiddenLabel ? null : (
      <legend className="govuk-fieldset__legend govuk-fieldset__legend--m">{labelText}</legend>
    );

    if (field.type === "radio") {
      const selected = readValue(value);
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-neutral-field`} data-field-key={field.key}>
          <fieldset className="govuk-fieldset" aria-describedby={aria}>
            {legend}
            {hintNode}
            {errorNode}
            {lookupNode}
            <div className="govuk-radios" data-module="govuk-radios">
              {choices.map((option, index) => {
                const optionId = `${id}-${index}`;
                return (
                  <div className="govuk-radios__item" key={option.value}>
                    <input
                      className="govuk-radios__input"
                      id={optionId}
                      name={field.key}
                      type="radio"
                      value={option.value}
                      checked={selected === option.value}
                      disabled={fieldReadOnly || option.disabled}
                      aria-describedby={aria}
                      onChange={() => update(option.value)}
                    />
                    <label className="govuk-label govuk-radios__label" htmlFor={optionId}>
                      {option.label}
                    </label>
                  </div>
                );
              })}
            </div>
          </fieldset>
        </div>
      );
    }

    if (field.type === "checkboxes") {
      const selected = Array.isArray(value) ? value.map(String) : [];
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-neutral-field`} data-field-key={field.key}>
          <fieldset className="govuk-fieldset" aria-describedby={aria}>
            {legend}
            {hintNode}
            {errorNode}
            {lookupNode}
            <div className="govuk-checkboxes" data-module="govuk-checkboxes">
              {choices.map((option, index) => {
                const optionId = `${id}-${index}`;
                return (
                  <div className="govuk-checkboxes__item" key={option.value}>
                    <input
                      className="govuk-checkboxes__input"
                      id={optionId}
                      name={field.key}
                      type="checkbox"
                      value={option.value}
                      checked={selected.includes(option.value)}
                      disabled={fieldReadOnly || option.disabled}
                      aria-describedby={aria}
                      onChange={(event) => {
                        const next = new Set(selected);
                        if (event.currentTarget.checked) next.add(option.value);
                        else next.delete(option.value);
                        update([...next]);
                      }}
                    />
                    <label className="govuk-label govuk-checkboxes__label" htmlFor={optionId}>
                      {option.label}
                    </label>
                  </div>
                );
              })}
            </div>
          </fieldset>
        </div>
      );
    }

    if (field.type === "checkbox") {
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-neutral-field`} data-field-key={field.key}>
          <div className="govuk-checkboxes" data-module="govuk-checkboxes">
            <div className="govuk-checkboxes__item">
              <input
                key="control"
                className="govuk-checkboxes__input"
                id={id}
                name={field.key}
                type="checkbox"
                checked={value === true}
                disabled={fieldReadOnly}
                aria-describedby={aria}
                onChange={(event) => update(event.currentTarget.checked)}
              />
              <label className="govuk-label govuk-checkboxes__label" htmlFor={id} key="label">
                {labelText}
              </label>
              {hint ? (
                <div className="govuk-hint govuk-checkboxes__hint" id={hintId} key="hint">
                  {hint}
                </div>
              ) : null}
              {error ? (
                <p className="govuk-error-message" id={errorId} key="error">
                  <span className="govuk-visually-hidden">Error:</span> {error.message}
                </p>
              ) : null}
            </div>
          </div>
        </div>
      );
    }

    if (field.type === "select") {
      const selected = field.multiple && Array.isArray(value) ? value.map(String) : readValue(value);
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-neutral-field`} data-field-key={field.key}>
          {hiddenLabel ? null : (
            <label className="govuk-label" htmlFor={id} key="label">
              {labelText}
            </label>
          )}
          {hintNode}
          {errorNode}
          {lookupNode}
          <select
            key="control"
            className={`govuk-select${error ? " govuk-select--error" : ""}`}
            id={id}
            name={field.key}
            value={selected}
            multiple={field.multiple}
            disabled={fieldReadOnly}
            aria-describedby={aria}
            aria-invalid={error ? true : undefined}
            onChange={(event) => {
              if (field.multiple) update(Array.from(event.currentTarget.selectedOptions).map((option) => option.value));
              else update(event.currentTarget.value);
            }}
          >
            {!field.multiple ? <option value="">{field.selectLabel ?? "Select an option"}</option> : null}
            {choices.map((option) => (
              <option key={option.value} value={option.value} disabled={option.disabled}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      );
    }

    if (field.type === "textarea" || field.type === "richText") {
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-neutral-field`} data-field-key={field.key}>
          {hiddenLabel ? null : (
            <label className="govuk-label" htmlFor={id} key="label">
              {labelText}
            </label>
          )}
          {hintNode}
          {errorNode}
          <textarea
            key="control"
            className={`govuk-textarea${error ? " govuk-textarea--error" : ""}`}
            id={id}
            name={field.key}
            rows={field.layout?.rows ?? 5}
            value={readValue(value)}
            disabled={fieldReadOnly}
            aria-describedby={aria}
            aria-invalid={error ? true : undefined}
            onChange={(event) => update(event.currentTarget.value)}
          />
        </div>
      );
    }

    if (field.type === "file") {
      const files = Array.isArray(value) ? value : [];
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-neutral-field`} data-field-key={field.key}>
          {hiddenLabel ? null : (
            <label className="govuk-label" htmlFor={id} key="label">
              {labelText}
            </label>
          )}
          {hintNode}
          {errorNode}
          <input
            key="control"
            className={`govuk-file-upload${error ? " govuk-file-upload--error" : ""}`}
            id={id}
            name={field.key}
            type="file"
            accept={field.validation?.accept?.join(",")}
            multiple={(field.validation?.maxFiles ?? 1) > 1}
            disabled={fieldReadOnly}
            aria-describedby={aria}
            aria-invalid={error ? true : undefined}
            onChange={(event: ChangeEvent<HTMLInputElement>) => update(Array.from(event.currentTarget.files ?? []))}
          />
          {files.length > 0 ? (
            <ul className="govuk-list govuk-list--bullet govuk-!-margin-top-2">
              {files.map((file, index) => (
                <li key={index}>{typeof file === "object" && file && "name" in file ? String((file as { name?: unknown }).name ?? "File") : String(file)}</li>
              ))}
            </ul>
          ) : null}
        </div>
      );
    }

    // text, number, date, datetime, time, calculated, lookup, map and unknown
    const inputType =
      field.type === "date"
        ? "date"
        : field.type === "datetime"
          ? "datetime-local"
          : field.type === "time"
            ? "time"
            : field.type === "number"
              ? "text"
              : "text";
    const inputMode = field.type === "number" ? "decimal" : field.type === "map" ? "text" : undefined;
    const computed = field.type === "calculated";
    const displayValue = computed && typeof value === "number" ? String(value) : readValue(value);
    const placeholder = field.placeholder ?? (field.type === "map" ? "latitude, longitude" : undefined);
    const inputHint =
      field.type === "map" && !hint ? "Enter coordinates as latitude, longitude (for example 53.0, -2.0)." : hint;
    return (
      <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-neutral-field`} data-field-key={field.key}>
        {hiddenLabel ? null : (
          <label className="govuk-label" htmlFor={id} key="label">
            {labelText}
          </label>
        )}
        {inputHint ? (
          <div className="govuk-hint" id={hintId} key="hint">
            {inputHint}
          </div>
        ) : null}
        {errorNode}
        <input
          key="control"
          className={textInputClass}
          id={id}
          name={field.key}
          type={inputType}
          inputMode={inputMode}
          value={displayValue}
          placeholder={placeholder}
          readOnly={fieldReadOnly || computed}
          disabled={fieldReadOnly && !computed}
          aria-describedby={aria}
          aria-invalid={error ? true : undefined}
          onChange={(event) => update(event.currentTarget.value)}
        />
      </div>
    );
  };

  const backVisible =
    phase !== "success" &&
    (phase === "check" || (flow ? Boolean(flowPreviousStage || onBackToStart || backHref) : safeStep > 0 || Boolean(onBackToStart || backHref)));
  const backLink = backVisible ? (
    <a href={backHref} className="govuk-back-link" onClick={(event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      handleBack(event);
    }}>
      Back
    </a>
  ) : null;

  const inner = (
      <div data-neutral-render-version={renderVersion} data-neutral-form-id={form.id} ref={rootRef}>
        {beforeForm}
        {phase === "success" ? (
          <>
            {renderErrorSummary()}
            <GovUkPanel title="Application complete">
              <p className="govuk-body">Your reference number</p>
              <p className="govuk-body">
                <strong>{result?.reference}</strong>
              </p>
            </GovUkPanel>
            {renderSummaryMessage()}
            {result?.message && result.message !== form.submission?.message ? <p className="govuk-body">{result.message}</p> : null}
            {onBackToStart ? (
              <p className="govuk-body">
                <a className="govuk-link" href="/" onClick={(event) => { event.preventDefault(); onBackToStart(); }}>
                  Return to the playground
                </a>
              </p>
            ) : null}
          </>
        ) : phase === "check" ? (
          <>
            {backLink}
            {renderErrorSummary()}
            {submitError ? (
              <div className="govuk-error-summary" role="alert">
                <h2 className="govuk-error-summary__title">There is a problem</h2>
                <div className="govuk-error-summary__body">
                  <p className="govuk-body">{submitError}</p>
                </div>
              </div>
            ) : null}
            <h1 className="govuk-heading-xl">Check your answers</h1>
            {visibleSections.map((section) => {
              const rows = engine.getSummary(section.id);
              if (rows.length === 0) return null;
              const sectionIndex = visibleSections.findIndex((candidate) => candidate.id === section.id);
              const sectionError = displayErrors.find((error) => error.sectionId === section.id);
              return (
                <div key={section.id} className="cf-neutral-summary-section">
                  <h2 className="govuk-heading-m">{section.title}</h2>
                  {sectionError ? <p className="govuk-error-message">{sectionError.message}</p> : null}
                  <GovUkSummaryList
                    rows={rows.map((row) => ({
                      key: row.key,
                      label: row.label,
                      value: row.value,
                      changeHref: "#",
                      visuallyHiddenChangeText: row.label,
                      onChange: () => {
                        setErrors([]);
                        setPhase("form");
                        if (flow) {
                          const stage = flow.stages.find((candidate) => candidate.type === "form" && candidate.sectionId === section.id);
                          if (stage) setCurrentStageId(stage.id);
                        } else {
                          setStep(sectionIndex >= 0 ? sectionIndex : 0);
                        }
                        scrollTop();
                      },
                    }))}
                  />
                </div>
              );
            })}
            <button type="button" className="govuk-button" data-module="govuk-button" id="neutral-submit" onClick={() => void handleSubmit()} disabled={submitting} aria-disabled={submitting ? true : undefined}>
              {submitting ? "Submitting." : form.submission?.continueLabel ?? "Submit"}
            </button>
          </>
        ) : (
          <form onSubmit={handleContinue} noValidate>
            {backLink}
            {renderErrorSummary()}
            {displayedTotal > 1 ? (
              <div className="govuk-caption-l cf-neutral-step" aria-live="polite">
                Step {displayedStep} of {displayedTotal}
              </div>
            ) : null}
            {currentSection ? (
              <>
                <h1 className="govuk-heading-xl">{currentSection.title || form.title || form.name}</h1>
                {currentSection.description ? <p className="govuk-body-l">{currentSection.description}</p> : null}
                {displayedStep === 1 && !currentSection.description && form.description && (flow ? displayedTotal > 1 : form.sections.length > 1) ? (
                  <p className="govuk-body-l">{form.description}</p>
                ) : null}
                {currentSection.fields.map((field) => renderField(field))}
                <button type="submit" className="govuk-button" data-module="govuk-button" id="neutral-continue">
                  Continue
                </button>
              </>
            ) : (
              <>
                <h1 className="govuk-heading-xl">{form.title ?? form.name}</h1>
                <p className="govuk-body">This form has no visible questions.</p>
                <button type="button" className="govuk-button" onClick={() => void handleSubmit()}>
                  {form.submission?.continueLabel ?? "Submit"}
                </button>
              </>
            )}
          </form>
        )}
        {afterForm}
      </div>
  );

  if (!chrome) {
    return (
      <main id={page?.mainId ?? "main-content"} className={`govuk-main-wrapper ${page?.mainClasses ?? ""}`.trim()}>
        {inner}
      </main>
    );
  }
  const serviceName = page?.serviceName ?? form.title ?? form.name;
  return (
    <GovUkPage
      phase="alpha"
      phaseText="This is a new service - your feedback will help us to improve it."
      {...page}
      serviceName={serviceName}
    >
      {inner}
    </GovUkPage>
  );
}

export type { NeutralFormRendererProps as NeutralFormProps };
