import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import { AchieveFormEngine, type ValidationError } from "@crownforms/core";
import { GovUkErrorSummary } from "../components/GovUkComponents";
import { GovUkPage, type GovUkPageProps } from "../layout/GovUkPage";
import { cx, errorSummaryText } from "./helpers";
import type { AchieveFormProps, AchieveFormRendererProps } from "./types";
import { HiddenPreview, SectionFields } from "./AchieveFieldRenderer";
import { AnswersSummary } from "./summary";
import { ConfirmationView, FormHeading } from "./views";
import { createSubmitContext, defaultEngineOptions, defaultSubmitHandler } from "./submission";

export function AchieveFormRenderer({
  tree,
  engineOptions,
  mode: modeProp,
  chrome = true,
  page,
  className,
  engine: externalEngine,
  onSubmit,
  onSubmitted,
  onAction,
  renderMap,
  wizard,
  showSummary = true,
  showHidden = false,
  previewSelection = false,
  previewSelectedField,
  previewSelectedSection,
  backHref,
  onRestart,
  onEngineCreated,
  beforeForm,
  afterForm,
  theme,
}: AchieveFormRendererProps) {
  const mode = modeProp ?? externalEngine?.mode ?? "gds";
  const internalEngine = useMemo(
    () => (externalEngine ? null : new AchieveFormEngine(tree, defaultEngineOptions(engineOptions, mode))),
    [tree, externalEngine, engineOptions, mode],
  );
  const engine = externalEngine ?? internalEngine!;
  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
  const useWizard = wizard ?? mode === "gds";
  const showSummaryStage = useWizard && showSummary;

  useEffect(() => {
    onEngineCreated?.(engine);
  }, [engine, onEngineCreated]);

  const [activeSectionKey, setActiveSectionKey] = useState<string | null>(null);
  const [stage, setStage] = useState<"form" | "summary" | "confirmation">("form");
  const [focusSignal, setFocusSignal] = useState(0);
  const [focusTarget, setFocusTarget] = useState<"error" | "heading" | null>(null);
  const [dismissedErrorSignature, setDismissedErrorSignature] = useState<string | null>(null);
  const [pendingFocusHref, setPendingFocusHref] = useState<string | null>(null);
  const [lastEngine, setLastEngine] = useState(engine);
  const snapshotVersionRef = useRef(snapshot.version);

  // Reset navigation state if the engine instance changes (e.g. new form/mode).
  if (lastEngine !== engine) {
    setLastEngine(engine);
    setActiveSectionKey(null);
    setStage("form");
    setFocusSignal(0);
    setDismissedErrorSignature(null);
    setPendingFocusHref(null);
  }
  snapshotVersionRef.current = snapshot.version;

  useEffect(() => {
    if (focusSignal === 0) return;
    if (focusTarget === "error") {
      const summary = document.getElementById("cf-error-summary");
      if (summary) {
        summary.focus({ preventScroll: true });
        summary.scrollIntoView({ block: "start" });
      }
    } else if (focusTarget === "heading") {
      const heading = document.getElementById("cf-form-heading");
      if (heading) {
        heading.focus({ preventScroll: true });
        window.scrollTo({ top: 0, behavior: "auto" });
      }
    }
  }, [focusSignal, focusTarget]);

  useEffect(() => {
    if (!pendingFocusHref) return;
    const target = document.getElementById(pendingFocusHref.replace(/^#/, ""));
    if (target) {
      target.scrollIntoView({ block: "center" });
      target.focus({ preventScroll: true });
    }
    setPendingFocusHref(null);
  }, [pendingFocusHref, stage, activeSectionKey]);

  const visibleSections = snapshot.visibleSections;
  const sectionsToRender = showHidden ? snapshot.sections : visibleSections;
  const activeSection =
    visibleSections.find((section) => section.key === activeSectionKey) ?? visibleSections[0] ?? null;

  // If a conditional section disappears, fall back to the first visible section.
  useEffect(() => {
    if (!useWizard || stage !== "form") return;
    if (!activeSectionKey) return;
    if (!visibleSections.some((section) => section.key === activeSectionKey)) {
      setActiveSectionKey(visibleSections[0]?.key ?? null);
    }
  }, [useWizard, stage, activeSectionKey, visibleSections]);

  const pageChrome = {
    serviceName: tree.root.formName || "Complete the form",
    phase: "alpha",
    ...(page ?? {}),
    ...(theme ? { theme } : {}),
  } as Omit<GovUkPageProps, "children">;
  const { beforeContent: pageBeforeContent, ...restPage } = pageChrome;

  const currentErrors: ValidationError[] = useWizard
    ? stage === "form"
      ? snapshot.errorList.filter((error) => error.topSectionKey === activeSection?.key)
      : snapshot.errorList
    : snapshot.errorList;

  const showErrorSummary = currentErrors.length > 0 || (stage === "summary" && snapshot.submission.status === "error");
  const summaryErrorItems = currentErrors.map((error) => ({
    text: errorSummaryText(error, snapshot),
    href: `#${error.targetId}`,
  }));
  if (stage === "summary" && snapshot.submission.status === "error" && snapshot.submission.error) {
    summaryErrorItems.push({
      text: `We could not submit your form: ${snapshot.submission.error}`,
      href: "#cf-submit-error",
    });
  }
  const errorSignature = summaryErrorItems.map((item) => `${item.href}|${item.text}`).join("||");
  const errorSummaryVisible = showErrorSummary && dismissedErrorSignature !== errorSignature;

  const triggerFocus = (target: "error" | "heading") => {
    if (target === "error") setDismissedErrorSignature(null);
    setFocusTarget(target);
    setFocusSignal((value) => value + 1);
  };

  const goToStage = (next: "form" | "summary" | "confirmation", nextSectionKey?: string) => {
    setStage(next);
    if (nextSectionKey !== undefined) setActiveSectionKey(nextSectionKey);
    if (next !== "confirmation") {
      // Focus is moved after the new stage renders.
      requestAnimationFrame(() => triggerFocus("heading"));
    }
  };

  const handleContinue = () => {
    if (!activeSection) {
      if (showSummaryStage) goToStage("summary");
      else void handleSubmit();
      return;
    }
    const errors = engine.validateSection(activeSection.key);
    if (errors.length > 0) {
      triggerFocus("error");
      return;
    }
    const after = engine.getSnapshot();
    const visible = after.visibleSections;
    const index = visible.findIndex((section) => section.key === activeSection.key);
    const next = index >= 0 ? visible[index + 1] : undefined;
    if (next) {
      goToStage("form", next.key);
    } else if (showSummaryStage) {
      goToStage("summary");
    } else {
      void handleSubmit();
    }
  };

  const handleSubmit = async () => {
    const errors = engine.validateAll();
    if (errors.length > 0) {
      if (useWizard) {
        const firstTopKey = errors[0]?.topSectionKey;
        const firstSection = engine.getSnapshot().visibleSections.find((section) => section.key === firstTopKey);
        setStage("form");
        setActiveSectionKey(firstSection?.key ?? activeSection?.key ?? null);
      }
      triggerFocus("error");
      return;
    }
    const handler = onSubmit ?? defaultSubmitHandler;
    const outcome = await engine.submit(handler);
    if (outcome.ok) {
      const context = createSubmitContext(engine);
      setStage("confirmation");
      onSubmitted?.(context, outcome.result ?? {});
    } else {
      if (useWizard && stage === "form") {
        // Errors are now visible on the current form stage.
        triggerFocus("error");
      } else {
        triggerFocus("error");
      }
    }
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (useWizard) {
      if (stage === "form") handleContinue();
      else void handleSubmit();
    } else {
      void handleSubmit();
    }
  };

  const handleBack = () => {
    if (stage === "summary") {
      const last = engine.getSnapshot().visibleSections.at(-1);
      goToStage("form", last?.key);
      return;
    }
    if (stage === "confirmation") return;
    const index = visibleSections.findIndex((section) => section.key === activeSection?.key);
    if (index > 0) {
      goToStage("form", visibleSections[index - 1]!.key);
    } else if (backHref) {
      window.location.assign(backHref);
    }
  };

  const handleChangeFromSummary = (sectionKey: string) => {
    if (!useWizard || mode !== "gds") return;
    setStage("form");
    const firstSection = engine.getSnapshot().visibleSections.find((section) => section.key === sectionKey);
    setActiveSectionKey(firstSection?.key ?? sectionKey);
    requestAnimationFrame(() => triggerFocus("heading"));
  };

  const currentIndex = activeSection ? visibleSections.findIndex((section) => section.key === activeSection.key) : -1;
  const showWizardBack = useWizard && (stage === "summary" || currentIndex > 0);
  const showStaticBack = Boolean(backHref) && stage !== "confirmation" && !showWizardBack;
  const submitting = snapshot.submission.status === "submitting";
  const totalVisible = visibleSections.length;

  const mainContent = (
    <div className={cx("cf-form", `cf-mode-${mode}`, !useWizard && "cf-single-page")}>
      {beforeForm}
      {stage === "confirmation" ? (
        <ConfirmationView
          formName={snapshot.name}
          submission={snapshot.submission}
          onRestart={onRestart}
        />
      ) : (
        <>
          {showWizardBack || showStaticBack ? (
            <a
              href={showStaticBack && backHref ? backHref : "#"}
              className="govuk-back-link"
              onClick={
                showWizardBack
                  ? (event) => {
                      event.preventDefault();
                      handleBack();
                    }
                  : undefined
              }
            >
              Back
            </a>
          ) : null}

          {errorSummaryVisible ? (
            <GovUkErrorSummary
              errors={summaryErrorItems}
              id="cf-error-summary"
              onDismiss={() => setDismissedErrorSignature(errorSignature)}
              onErrorClick={(href) => {
                if (href === "#cf-submit-error") return;
                if (useWizard && stage === "summary") {
                  const error = currentErrors.find((candidate) => `#${candidate.targetId}` === href);
                  if (error) {
                    const targetSection = engine
                      .getSnapshot()
                      .visibleSections.find((section) => section.key === error.topSectionKey);
                    if (targetSection) {
                      setStage("form");
                      setActiveSectionKey(targetSection.key);
                      setPendingFocusHref(href);
                    }
                  }
                }
              }}
            />
          ) : null}

          {stage === "summary" ? (
            <form onSubmit={handleFormSubmit} noValidate>
              <span className="govuk-caption-xl">{snapshot.name}</span>
              <h1 className="govuk-heading-xl" id="cf-form-heading" tabIndex={-1}>
                Check your answers before sending your form
              </h1>
              {snapshot.submission.status === "error" ? (
                <div className="govuk-form-group govuk-form-group--error" id="cf-submit-error" tabIndex={-1}>
                  <p className="govuk-error-message">
                    <span className="govuk-visually-hidden">Error:</span>{" "}
                    {snapshot.submission.error || "We could not submit your form. Try again."}
                  </p>
                </div>
              ) : null}
              <AnswersSummary
                snapshot={snapshot}
                interactive={mode === "gds"}
                onChange={(sectionKey) => handleChangeFromSummary(sectionKey)}
              />
              <div className="govuk-button-group govuk-!-margin-top-6">
                <button
                  type="submit"
                  className="govuk-button"
                  data-module="govuk-button"
                  disabled={submitting}
                  aria-disabled={submitting ? true : undefined}
                >
                  {submitting ? "Sending…" : "Submit"}
                </button>
              </div>
            </form>
          ) : useWizard ? (
            <form onSubmit={handleFormSubmit} noValidate>
              <FormHeading
                formName={snapshot.name}
                formDescription={snapshot.description}
                section={activeSection}
                totalVisible={totalVisible}
                currentIndex={Math.max(currentIndex, 0)}
              />
              {activeSection ? (
                <SectionFields
                  section={activeSection}
                  engine={engine}
                  mode={mode}
                  renderMap={renderMap}
                  onAction={onAction}
                  showHidden={showHidden}
                  previewSelection={previewSelection}
                  previewSelectedField={previewSelectedField}
                  previewSelectedSection={previewSelectedSection}
                />
              ) : (
                <p className="govuk-body">This form has no visible sections.</p>
              )}
              <div className="govuk-button-group govuk-!-margin-top-6">
                <button type="submit" className="govuk-button" data-module="govuk-button">
                  Continue
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleFormSubmit} noValidate>
              <h1 className="govuk-heading-xl" id="cf-form-heading" tabIndex={-1}>
                {snapshot.name}
              </h1>
              {snapshot.description ? <p className="govuk-body-l">{snapshot.description}</p> : null}
              {sectionsToRender.map((section) => {
                const isHidden = !section.visible;
                const isSingleVisibleGds =
                  !showHidden &&
                  !previewSelection &&
                  !isHidden &&
                  mode === "gds" &&
                  totalVisible === 1 &&
                  section.key === visibleSections[0]?.key;
                const selectedSection = previewSelectedSection === section.templateKey;
                const content = isSingleVisibleGds ? (
                  <SectionFields
                    section={section}
                    engine={engine}
                    mode={mode}
                    renderMap={renderMap}
                    onAction={onAction}
                    showHidden={showHidden}
                    previewSelection={previewSelection}
                    previewSelectedField={previewSelectedField}
                    previewSelectedSection={previewSelectedSection}
                  />
                ) : (
                  <section
                    aria-labelledby={`${section.errorDomId}-heading`}
                    className={`cf-preview-section${selectedSection ? " cf-preview-section--selected" : ""}`}
                    data-cf-section-template={
                      showHidden || previewSelection ? section.templateKey : undefined
                    }
                    data-preview-selected={selectedSection ? "true" : undefined}
                  >
                    <h2 className="govuk-heading-l" id={`${section.errorDomId}-heading`}>
                      {section.title}
                    </h2>
                    {section.error ? (
                      <div className="govuk-form-group govuk-form-group--error" id={section.errorDomId}>
                        <p className="govuk-error-message">
                          <span className="govuk-visually-hidden">Error:</span> {section.error}
                        </p>
                      </div>
                    ) : null}
                    <SectionFields
                      section={section}
                      engine={engine}
                      mode={mode}
                      renderMap={renderMap}
                      onAction={onAction}
                      showHidden={showHidden}
                      previewSelection={previewSelection}
                      previewSelectedField={previewSelectedField}
                      previewSelectedSection={previewSelectedSection}
                    />
                  </section>
                );
                if (isHidden) {
                  return (
                    <HiddenPreview key={section.key} kind="Section" reason={section.hiddenReason}>
                      {content}
                    </HiddenPreview>
                  );
                }
                return <Fragment key={section.key}>{content}</Fragment>;
              })}
              {showSummaryStage ? (
                <section className="cf-summary-section" aria-labelledby="cf-inline-summary-heading">
                  <h2 className="govuk-heading-l" id="cf-inline-summary-heading">
                    Check your answers
                  </h2>
                  <AnswersSummary snapshot={snapshot} interactive={false} />
                </section>
              ) : null}
              {snapshot.submission.status === "error" ? (
                <div className="govuk-form-group govuk-form-group--error" id="cf-submit-error" tabIndex={-1}>
                  <p className="govuk-error-message">
                    <span className="govuk-visually-hidden">Error:</span>{" "}
                    {snapshot.submission.error || "We could not submit your form. Try again."}
                  </p>
                </div>
              ) : null}
              <div className="govuk-button-group govuk-!-margin-top-6">
                <button
                  type="submit"
                  className="govuk-button"
                  data-module="govuk-button"
                  disabled={submitting}
                  aria-disabled={submitting ? true : undefined}
                >
                  {submitting ? "Sending…" : "Submit"}
                </button>
              </div>
            </form>
          )}
        </>
      )}
      {afterForm}
    </div>
  );

  if (!chrome) {
    const main = (
      <main className={className} id="main-content">
        {mainContent}
      </main>
    );
    return theme ? (
      <div
        className="cf-theme"
        data-theme-id={theme.id}
        data-cf-header-style={theme.tokens.appearance.headerStyle}
        lang={theme.text.lang}
        dir={theme.text.direction}
      >
        <style>{theme.css}</style>
        {main}
      </div>
    ) : main;
  }

  return (
    <GovUkPage
      {...restPage}
      theme={theme ?? restPage.theme}
      beforeContent={
        <>
          {pageBeforeContent}
          {mode === "compatibility" && stage !== "confirmation" ? (
            <div className="govuk-inset-text cf-compat-notice">
              Compatibility layout is on. Service Designer layout hints are honoured; wording and controls still use GOV.UK
              Design System styles.
            </div>
          ) : null}
        </>
      }
    >
      <div className={className}>{mainContent}</div>
    </GovUkPage>
  );
}

/**
 * Full-page form component with GOV.UK chrome enabled by default.
 * This is the public convenience name for `AchieveFormRenderer`.
 */
export function AchieveForm(props: AchieveFormProps) {
  return <AchieveFormRenderer {...props} />;
}


export type { AchieveFormEngine as AchieveFormEngineType, FormSnapshot, LookupAdapter } from "@crownforms/core";
export type { AchieveFormProps, AchieveFormRendererProps, AchieveRenderMapContext } from "./types";
