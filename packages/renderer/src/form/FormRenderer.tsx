import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type MouseEvent,
} from "react";
import {
  FormApi,
  FormEngine,
  attachScriptPlans,
  resolveConfirmationPage,
  walkFormFields,
  whiteLabelBaseCss,
  type FormApiHost,
  type FormField,
  type FormPhase,
  type FormSection,
  type FormValidationError,
  type ScriptPlanRunner,
} from "@crownforms/core";
import { GovUkPage } from "../layout/GovUkPage";
import { WhiteLabelPage } from "../layout/WhiteLabelPage";
import { GovUkAlert, GovUkSummaryList } from "../components/GovUkComponents";
import { ConfirmationPage } from "./ConfirmationPage";
import type { FormElement, FormRendererProps, FormSubmitContext, FormSubmitResult, Phase } from "./types";
import { localReference, scrollToTop } from "./helpers";
import { findFieldError, mergeValidationErrors } from "./FormValidation";
import {
  bindFormApi,
  createFormApiHost,
  getFormApi,
  useFormApiNotifications,
} from "./host";
import { renderFormField, type FormFieldRenderContext } from "./FormField";
import { renderErrorSummary } from "./FormSummary";

export function FormRenderer({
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
  autoRunScripts = true,
  scriptProviders,
  uploads,
  uploadAdapter,
  geocode = null,
  rendererStyle,
  theme,
}: FormRendererProps) {
  const uploadsAdapter = uploads ?? uploadAdapter ?? null;
  const effectiveTheme = theme ?? page?.theme;
  const effectiveRendererStyle = rendererStyle ?? effectiveTheme?.tokens.appearance.rendererStyle ?? "gds";
  const initialValues = engineOptions?.initialValues;
  const tokens = engineOptions?.tokens;
  const now = engineOptions?.now;
  const lookupAdapter = engineOptions?.lookupAdapter;
  const functions = engineOptions?.functions;
  const locale = engineOptions?.locale;
  const timeZone = engineOptions?.timeZone;
  const engine = useMemo(
    () =>
      new FormEngine(form, {
        initialValues,
        tokens,
        now,
        validateOnInit: engineOptions?.validateOnInit,
        lookupAdapter,
        functions,
        ...(locale ? { locale } : {}),
        ...(timeZone ? { timeZone } : {}),
      }),
    [form, initialValues, tokens, now, engineOptions?.validateOnInit, lookupAdapter, functions, locale, timeZone],
  );
  const subscribe = useCallback((listener: () => void) => engine.subscribe(listener), [engine]);
  const getSnapshot = useCallback(() => engine.getVersion(), [engine]);
  const renderVersion = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const [phase, setPhase] = useState<Phase>(initialPhase);
  const [step, setStep] = useState(0);
  const [currentStageId, setCurrentStageId] = useState<string | null>(null);
  const [errors, setErrors] = useState<FormValidationError[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<FormSubmitResult | null>(null);
  const [submittedAt, setSubmittedAt] = useState<string>("");
  const [dismissedErrorKey, setDismissedErrorKey] = useState<string | null>(null);
  const [errorFocusSignal, setErrorFocusSignal] = useState(0);
  const [submitErrorDismissed, setSubmitErrorDismissed] = useState(false);
  const errorSummaryId = useRef(`form-error-summary-${form.id.replace(/[^A-Za-z0-9_-]/g, "-")}`).current;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const phaseRef = useRef<FormPhase>(phase);
  const stageRef = useRef<string | null>(null);
  const resultRef = useRef<Record<string, unknown> | null>(null);
  const handlersRef = useRef<{ next: () => void; previous: () => void; submit: () => Promise<void> }>({
    next: () => undefined,
    previous: () => undefined,
    submit: async () => undefined,
  });
  const onReadyRef = useRef(onReady);
  const apiRefPropRef = useRef(apiRef);
  const scriptProvidersRef = useRef(scriptProviders);
  const autoRunScriptsRef = useRef(autoRunScripts);
  const scriptRunnerRef = useRef<ScriptPlanRunner | null>(null);
  onReadyRef.current = onReady;
  apiRefPropRef.current = apiRef;
  scriptProvidersRef.current = scriptProviders;
  autoRunScriptsRef.current = autoRunScripts;
  const host = useMemo<FormApiHost>(
    () =>
      createFormApiHost({
        phaseRef,
        stageRef,
        resultRef,
        handlersRef,
        setErrors,
        setPhase,
        setCurrentStageId,
      }),
    [],
  );
  const api = useMemo(() => new FormApi(engine, host), [engine, host]);

  useEffect(() => {
    const node = rootRef.current as FormElement | null;
    const registeredProviders = Object.keys(scriptProvidersRef.current ?? {});
    for (const [namespace, provider] of Object.entries(scriptProvidersRef.current ?? {})) {
      api.registerScriptProvider(namespace, provider);
    }
    const unbind = bindFormApi({
      api,
      apiRef: apiRefPropRef.current,
      root: node,
      onReady: onReadyRef.current,
    });
    const plans = form.metadata?.scripts ?? [];
    const runner = autoRunScriptsRef.current && plans.length > 0 ? attachScriptPlans(api, plans) : null;
    scriptRunnerRef.current = runner;
    return () => {
      if (runner) {
        runner.dispose();
        if (scriptRunnerRef.current === runner) scriptRunnerRef.current = null;
      }
      for (const namespace of registeredProviders) api.unregisterScriptProvider(namespace);
      unbind();
    };
  }, [api]);

  useEffect(() => {
    setPhase(initialPhase);
    setStep(0);
    setCurrentStageId(null);
    setErrors([]);
    setSubmitting(false);
    setSubmitError(null);
    setSubmitErrorDismissed(false);
    setDismissedErrorKey(null);
    setErrorFocusSignal(0);
    setResult(null);
    setSubmittedAt("");
    // Reset only when a new engine/form is supplied.
  }, [engine, initialPhase]);

  useEffect(() => {
    if (!engine.hasLookupAdapter()) return;
    for (const section of form.sections) {
      if (!engine.isSectionVisible(section)) continue;
      walkFormFields(section.fields, (field) => {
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
    if (displayErrors.length === 0) {
      setDismissedErrorKey(null);
      return;
    }
    // Move focus when errors first appear, but not when typing clears one of
    // several errors (that would steal focus from the input being edited).
    if (!hadErrors) {
      const target = document.getElementById(errorSummaryId);
      if (target instanceof HTMLElement) target.focus({ preventScroll: true });
    }
  }, [displayErrorKey, errorSummaryId, displayErrors.length]);
  useEffect(() => {
    if (errorFocusSignal === 0) return;
    const target = document.getElementById(errorSummaryId);
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
  }, [errorFocusSignal, errorSummaryId]);
  const flow = form.flow;
  const visibleSections = engine.getVisibleSections();
  const safeStep = Math.min(step, Math.max(visibleSections.length - 1, 0));
  const initialFormStageId = flow ? engine.getInitialFormStageId() : null;
  const activeStageId = flow ? currentStageId ?? initialFormStageId : null;
  const activeStage = activeStageId ? engine.getStage(activeStageId) : undefined;
  const flowSection = activeStage?.sectionId ? engine.getSection(activeStage.sectionId) : undefined;
  const currentSection: FormSection | undefined = flow ? flowSection : visibleSections[safeStep];
  const flowProgress = flow ? engine.getFlowProgress(activeStageId ?? undefined) : null;
  const displayedStep = flow ? flowProgress?.step ?? 1 : safeStep + 1;
  const displayedTotal = flow ? flowProgress?.total ?? 0 : visibleSections.length;
  const flowPreviousStage = flow && activeStageId ? engine.getPreviousFormStageId(activeStageId) : null;
  const readOnly = (field: FormField, scope?: Record<string, unknown>): boolean => engine.isFieldReadOnly(field, scope);
  const fieldError = (key: string, fieldKey: string, scopePrefix?: string) =>
    findFieldError(displayErrors, key, fieldKey, scopePrefix);

  // Expose the latest renderer state/navigation to the JavaScript API host.
  phaseRef.current = phase;
  stageRef.current = activeStageId;
  resultRef.current = result as Record<string, unknown> | null;

  useFormApiNotifications({ api, phase, activeStageId, flowProgress, displayErrorKey, displayErrors });
  const handleContinue = (event?: FormEvent): void => {
    event?.preventDefault();
    scriptRunnerRef.current?.run("validate");
    if (!currentSection) {
      if (flow && activeStageId) {
        const nextStage = engine.getNextFormStageId(activeStageId);
        if (nextStage) {
          setCurrentStageId(nextStage);
          scrollToTop();
          return;
        }
      }
      if (showSummary) setPhase("check");
      return;
    }
    const sectionErrors = engine.validateSection(currentSection);
    if (sectionErrors.length > 0) {
      setDismissedErrorKey(null);
      setErrors(sectionErrors);
      setErrorFocusSignal((value) => value + 1);
      return;
    }
    setErrors([]);
    if (flow) {
      const nextStage = activeStageId ? engine.getNextFormStageId(activeStageId) : null;
      if (nextStage) {
        setCurrentStageId(nextStage);
        scrollToTop();
      } else if (showSummary) {
        setPhase("check");
        scrollToTop();
      } else {
        void handleSubmit();
      }
      return;
    }
    if (safeStep < visibleSections.length - 1) {
      setStep(safeStep + 1);
      scrollToTop();
    } else if (showSummary) {
      setPhase("check");
      scrollToTop();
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
      scrollToTop();
      return;
    }
    if (flow) {
      if (flowPreviousStage) {
        setCurrentStageId(flowPreviousStage);
        scrollToTop();
        return;
      }
      if (onBackToStart) onBackToStart();
      return;
    }
    if (safeStep > 0) {
      setStep(safeStep - 1);
      scrollToTop();
      return;
    }
    if (onBackToStart) onBackToStart();
  };

  const handleSubmit = async (): Promise<void> => {
    scriptRunnerRef.current?.run("validate");
    const validationErrors = engine.validate();
    if (validationErrors.length > 0) {
      setDismissedErrorKey(null);
      setErrors(validationErrors);
      setErrorFocusSignal((value) => value + 1);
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
      scrollToTop();
      return;
    }
    scriptRunnerRef.current?.run("submit");
    setSubmitting(true);
    setSubmitError(null);
    setSubmitErrorDismissed(false);
    const context: FormSubmitContext = { payload: engine.buildPayload(true), engine, form };
    api.notify("submit", { payload: context.payload });
    try {
      const outcome = (await onSubmit?.(context)) ?? {};
      const finalResult: FormSubmitResult = {
        ...outcome,
        reference: outcome.reference ?? localReference(),
      };
      const at = new Date().toISOString();
      setResult(finalResult);
      setSubmittedAt(at);
      setErrors([]);
      setPhase("success");
      scrollToTop();
      onSubmitted?.(context, finalResult);
      api.notify("submitted", { payload: context.payload, result: finalResult as Record<string, unknown> });
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : String(error));
      setSubmitErrorDismissed(false);
    } finally {
      setSubmitting(false);
    }
  };

  handlersRef.current = { next: () => handleContinue(), previous: () => handleBack(), submit: handleSubmit };
  const fieldRenderContext: FormFieldRenderContext = {
    engine,
    api,
    activeStageId,
    onAction,
    displayErrors,
    errors,
    setErrors,
    readOnly,
    fieldError,
    uploads: uploadsAdapter,
    geocode,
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

  const showErrorSummary = displayErrors.length > 0 && dismissedErrorKey !== displayErrorKey;
  const errorSummary = showErrorSummary
    ? renderErrorSummary(displayErrors, errorSummaryId, () => setDismissedErrorKey(displayErrorKey))
    : null;
  const confirmationPage =
    phase === "success"
      ? resolveConfirmationPage(form, {
          ...(result?.reference !== undefined && result.reference !== null
            ? { reference: String(result.reference) }
            : {}),
          ...(typeof result?.message === "string" ? { message: result.message } : {}),
          submittedAt,
          values: engine.getResolvedValues(),
        })
      : null;
  const inner = (
      <div data-form-render-version={renderVersion} data-form-id={form.id} ref={rootRef}>
        {beforeForm}
        {phase === "success" && confirmationPage ? (
          <>
            {errorSummary}
            <ConfirmationPage
              page={confirmationPage}
              onBackToStart={onBackToStart}
              backHref={backHref}
              variant={effectiveRendererStyle === "white-label" ? "white-label" : "gds"}
            />
          </>
        ) : phase === "check" ? (
          <>
            {backLink}
            {errorSummary}
            {submitError && !submitErrorDismissed ? (
              <GovUkAlert
                id="cf-submit-error-alert"
                role={showErrorSummary ? "status" : "alert"}
                onDismiss={() => setSubmitErrorDismissed(true)}
              >
                <p className="govuk-body">{submitError}</p>
              </GovUkAlert>
            ) : null}
            <h1 className="govuk-heading-xl">Check your answers</h1>
            {visibleSections.map((section) => {
              const rows = engine.getSummary(section.id);
              if (rows.length === 0) return null;
              const sectionIndex = visibleSections.findIndex((candidate) => candidate.id === section.id);
              const sectionError = displayErrors.find((error) => error.sectionId === section.id);
              return (
                <div
                  key={section.id}
                  className="cf-form-summary-section"
                  id={`form-section-${section.id}`}
                  tabIndex={-1}
                >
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
                        scrollToTop();
                      },
                    }))}
                  />
                </div>
              );
            })}
            <button type="button" className="govuk-button" data-module="govuk-button" id="form-submit" onClick={() => void handleSubmit()} disabled={submitting} aria-disabled={submitting ? true : undefined}>
              {submitting ? "Submitting." : form.submission?.continueLabel ?? "Submit"}
            </button>
          </>
        ) : (
          <form onSubmit={handleContinue} noValidate>
            {backLink}
            {errorSummary}
            {displayedTotal > 1 ? (
              <div className="govuk-caption-l cf-form-step" aria-live="polite">
                Step {displayedStep} of {displayedTotal}
              </div>
            ) : null}
            {currentSection ? (
              <>
                <h1
                  className="govuk-heading-xl"
                  id={`form-section-${currentSection.id}`}
                  tabIndex={-1}
                >
                  {currentSection.title || form.title || form.name}
                </h1>
                {currentSection.description ? <p className="govuk-body-l">{currentSection.description}</p> : null}
                {displayedStep === 1 && !currentSection.description && form.description && (flow ? displayedTotal > 1 : form.sections.length > 1) ? (
                  <p className="govuk-body-l">{form.description}</p>
                ) : null}
                {currentSection.fields.map((field) => renderFormField(field, fieldRenderContext))}
                <button type="submit" className="govuk-button" data-module="govuk-button" id="form-continue">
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

  const whiteLabel = effectiveRendererStyle === "white-label";
  if (!chrome) {
    const main = (
      <main
        id={page?.mainId ?? "main-content"}
        className={whiteLabel ? "cf-wl__main" : `govuk-main-wrapper ${page?.mainClasses ?? ""}`.trim()}
      >
        {whiteLabel ? <div className="cf-wl__container">{inner}</div> : inner}
      </main>
    );
    const wrapperClass = whiteLabel ? "cf-theme cf-wl cf-wl--embed" : "cf-theme";
    const styleText = effectiveTheme?.css ?? (whiteLabel ? whiteLabelBaseCss() : null);
    return effectiveTheme || whiteLabel ? (
      <div
        className={wrapperClass}
        data-theme-id={effectiveTheme?.id}
        data-renderer={whiteLabel ? "white-label" : undefined}
        data-cf-header-style={effectiveTheme?.tokens.appearance.headerStyle}
        lang={effectiveTheme?.text.lang}
        dir={effectiveTheme?.text.direction}
      >
        {styleText ? <style>{styleText}</style> : null}
        {main}
      </div>
    ) : main;
  }
  const serviceName = page?.serviceName ?? form.title ?? form.name;
  if (whiteLabel) {
    return (
      <WhiteLabelPage
        serviceName={serviceName}
        organisationName={effectiveTheme?.text.organisationName}
        productName={page?.productName ?? effectiveTheme?.text.productName}
        footerText={effectiveTheme?.text.footerText}
        footerLinks={effectiveTheme?.text.footerLinks}
        homepageUrl={page?.homepageUrl ?? effectiveTheme?.text.homepageUrl}
        serviceUrl={page?.serviceUrl ?? effectiveTheme?.text.serviceUrl}
        skipLinkText={page?.skipLinkText ?? effectiveTheme?.text.skipLinkText}
        mainId={page?.mainId}
        beforeContent={page?.beforeContent}
        theme={effectiveTheme}
      >
        {inner}
      </WhiteLabelPage>
    );
  }
  return (
    <GovUkPage
      phase="alpha"
      phaseText="This is a new service - your feedback will help us to improve it."
      {...page}
      theme={effectiveTheme}
      serviceName={serviceName}
    >
      {inner}
    </GovUkPage>
  );
}

export type { FormRendererProps as FormProps };
export { getFormApi };
