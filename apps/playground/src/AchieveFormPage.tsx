import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import type { AchieveFormEngine, FormTree, RendererMode, SubmissionResult, SubmitContext } from "@crownforms/core";
import { AchieveForm, GovUkPage } from "@crownforms/renderer";
import { hostLabel, loadCorpusTree, manifest, type RemoteFormResult } from "./corpus";
import { Inspector, type SubmittedRecord } from "./Inspector";
import type { PlaygroundView } from "./App";
import { cloneTree, getDraft, parseDraftSlug } from "@crownforms/designer";

const DesignerPage = lazy(() => import("./DesignerPage").then((module) => ({ default: module.DesignerPage })));

export interface RemoteState {
  result: RemoteFormResult;
  sourceUrl: string;
}

interface AchieveFormPageProps {
  slug: string;
  mode: RendererMode;
  view: PlaygroundView;
  remote: RemoteState | null;
  onModeChange: (mode: RendererMode) => void;
  onViewChange: (view: PlaygroundView) => void;
  onSelectCorpusForm: (slug: string) => void;
  onPreviewSavedDraft: (slug: string) => void;
  onExit: () => void;
}

function modeButtonClass(active: boolean): string {
  return active ? "govuk-button govuk-!-margin-bottom-0" : "govuk-button govuk-button--secondary govuk-!-margin-bottom-0";
}

export function AchieveFormPage({
  slug,
  mode,
  view,
  remote,
  onModeChange,
  onViewChange,
  onSelectCorpusForm,
  onPreviewSavedDraft,
  onExit,
}: AchieveFormPageProps) {
  const [tree, setTree] = useState<FormTree | null>(remote?.result.tree ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [engine, setEngine] = useState<AchieveFormEngine | null>(null);
  const [resetNonce, setResetNonce] = useState(0);
  const [lastSubmission, setLastSubmission] = useState<SubmittedRecord | null>(null);

  const corpusForm = useMemo(() => manifest.forms.find((candidate) => candidate.slug === slug), [slug]);
  const sourceUrl = remote?.sourceUrl ?? corpusForm?.sourceUrl ?? null;
  const retrievedAt = remote?.result.provenance.retrievedAt ?? corpusForm?.retrievedAt ?? null;
  const remoteWarnings = remote?.result.warnings ?? [];

  useEffect(() => {
    const draftId = parseDraftSlug(slug);
    if (draftId) {
      const draft = getDraft(draftId);
      if (draft) {
        setTree(cloneTree(draft.tree));
        setLoadError(null);
      } else {
        setTree(null);
        setLoadError("This saved draft no longer exists in this browser. It may have been deleted or the browser storage was cleared.");
      }
      return;
    }
    if (remote) {
      setTree(remote.result.tree);
      setLoadError(null);
      return;
    }
    let cancelled = false;
    setTree(null);
    setLoadError(null);
    loadCorpusTree(slug)
      .then((loaded) => {
        if (!cancelled) setTree(loaded);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [slug, remote]);

  useEffect(() => {
    if (view === "designer") return;
    document.title = tree ? `${tree.root.formName} – CrownForms playground` : "CrownForms playground";
  }, [tree, view]);

  const query = useMemo(() => {
    if (!sourceUrl) return {};
    try {
      return Object.fromEntries(new URL(sourceUrl).searchParams.entries());
    } catch {
      return {};
    }
  }, [sourceUrl]);

  const engineOptions = useMemo(
    () => ({
      query,
      tokens: { product1: "self" },
    }),
    [query],
  );

  const handleEngineCreated = useCallback((created: AchieveFormEngine) => {
    setEngine(created);
  }, []);

  const handleSubmit = useCallback(async (_context: SubmitContext): Promise<SubmissionResult> => {
    await new Promise((resolve) => window.setTimeout(resolve, 350));
    return {
      reference: `CF-${Date.now().toString().slice(-6)}`,
      message:
        "This is the CrownForms playground. Your answers were validated and processed in your browser only. Nothing was sent to the original council or government service.",
    };
  }, []);

  const handleSubmitted = useCallback((context: SubmitContext, result: SubmissionResult) => {
    setLastSubmission({
      submittedAt: new Date().toISOString(),
      reference: typeof result.reference === "string" ? result.reference : undefined,
      formName: context.payload.submission.formName,
      values: context.values,
      payloadTokens: context.tokens,
    });
  }, []);

  const restart = useCallback(() => {
    setLastSubmission(null);
    setEngine(null);
    setResetNonce((value) => value + 1);
    window.scrollTo(0, 0);
  }, []);

  const switchMode = (next: RendererMode) => {
    if (next === mode) return;
    setLastSubmission(null);
    setEngine(null);
    setResetNonce(0);
    onModeChange(next);
  };

  if (loadError) {
    return (
      <GovUkPage
        serviceName="CrownForms playground"
        phase="alpha"
        phaseText="This is a new service – your feedback will help us to improve it."
        beforeContent={
          <a
            href="/"
            className="govuk-back-link"
            onClick={(event) => {
              event.preventDefault();
              onExit();
            }}
          >
            Back to all forms
          </a>
        }
      >
        <div className="govuk-error-summary" role="alert" aria-labelledby="load-error-title">
          <h1 className="govuk-error-summary__title" id="load-error-title">
            This form could not be loaded
          </h1>
          <div className="govuk-error-summary__body">
            <p className="govuk-body">{loadError}</p>
            <p className="govuk-body">
              <a
                className="govuk-link"
                href="/"
                onClick={(event) => {
                  event.preventDefault();
                  onExit();
                }}
              >
                Return to the list of public forms
              </a>
            </p>
          </div>
        </div>
      </GovUkPage>
    );
  }

  if (!tree) {
    return (
      <GovUkPage
        serviceName="CrownForms playground"
        phase="alpha"
        phaseText="This is a new service – your feedback will help us to improve it."
      >
        <h1 className="govuk-heading-xl" id="cf-form-heading" tabIndex={-1}>
          Loading form…
        </h1>
        <p className="govuk-body" role="status">
          Retrieving the definition and its subforms.
        </p>
      </GovUkPage>
    );
  }

  if (view === "designer") {
    return (
      <Suspense
        fallback={
          <div style={{ padding: 24, fontFamily: "system-ui, sans-serif" }} role="status">
            Loading designer workspace…
          </div>
        }
      >
        <DesignerPage
          slug={slug}
          tree={tree}
          mode={mode}
          sourceUrl={sourceUrl}
          remote={remote}
          onSelectCorpusForm={onSelectCorpusForm}
          onPreviewSavedDraft={onPreviewSavedDraft}
          onModeChange={onModeChange}
          onViewChange={onViewChange}
          onExit={onExit}
        />
      </Suspense>
    );
  }

  const displayName = tree.root.formName || (remote ? "Live public form" : slug);
  const fieldCountLabel = corpusForm
    ? `${corpusForm.fields.toLocaleString("en-GB")} fields in this form, including subforms`
    : "Loaded from a public page";
  void displayName;

  const playgroundBar = (
    <div className="cf-playground-bar">
      <div className="govuk-grid-row">
        <div className="govuk-grid-column-two-thirds">
          <h2 className="govuk-heading-s govuk-!-margin-bottom-2">Playground controls</h2>
          <p className="govuk-body-s govuk-!-margin-bottom-2">
            <strong>{metaLabel(remote, slug)}</strong>
            {sourceUrl ? (
              <>
                {" · "}
                <a className="govuk-link" href={sourceUrl} target="_blank" rel="noreferrer noopener">
                  {hostLabel(sourceUrl)}
                  <span className="govuk-visually-hidden"> (opens in a new tab)</span>
                </a>
              </>
            ) : null}
            {retrievedAt ? <> · retrieved {retrievedAt.slice(0, 10)}</> : null}
            {corpusForm ? <> · {fieldCountLabel}</> : null}
          </p>
          <div className="govuk-button-group govuk-!-margin-bottom-0">
            <button
              type="button"
              className={modeButtonClass(mode === "gds")}
              aria-pressed={mode === "gds"}
              onClick={() => switchMode("gds")}
            >
              GDS default
            </button>
            <button
              type="button"
              className={modeButtonClass(mode === "compatibility")}
              aria-pressed={mode === "compatibility"}
              onClick={() => switchMode("compatibility")}
            >
              Compatibility layout
            </button>
            <button type="button" className="govuk-button govuk-button--secondary govuk-!-margin-bottom-0" onClick={restart}>
              Restart form
            </button>
            <button
              type="button"
              className="govuk-button govuk-button--secondary govuk-!-margin-bottom-0"
              onClick={() => onViewChange("designer")}
            >
              Open designer
            </button>
          </div>
        </div>
        <div className="govuk-grid-column-one-third">
          <p className="govuk-body-s govuk-!-margin-bottom-1">
            <strong>No data leaves your browser.</strong> Submitting uses a local mock handler. The engine exposes{" "}
            <code>onSubmit</code> and lookup adapters for real integrations.
          </p>
          <p className="govuk-body-s govuk-!-margin-bottom-0">
            <a
              className="govuk-link"
              href="#live-state"
              onClick={(event) => {
                event.preventDefault();
                const details = document.getElementById("live-state") as HTMLDetailsElement | null;
                if (!details) return;
                details.open = true;
                details.scrollIntoView({ block: "start" });
                details.querySelector("summary")?.focus();
              }}
            >
              Jump to live state
            </a>
            {" · "}
            <a
              className="govuk-link"
              href="/"
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
                event.preventDefault();
                onExit();
              }}
            >
              All forms
            </a>
          </p>
        </div>
      </div>
      {remoteWarnings.length > 0 ? (
        <div className="govuk-warning-text govuk-!-margin-top-3 govuk-!-margin-bottom-0">
          <span className="govuk-warning-text__icon" aria-hidden="true">
            !
          </span>
          <strong className="govuk-warning-text__text">
            <span className="govuk-visually-hidden">Warning</span>
            {remoteWarnings.length} referenced subform{remoteWarnings.length === 1 ? "" : "s"} could not be retrieved.{" "}
            {remoteWarnings.join(" ")}
          </strong>
        </div>
      ) : null}
    </div>
  );

  return (
    <AchieveForm
      key={`${mode}-${resetNonce}`}
      tree={tree}
      mode={mode}
      engineOptions={engineOptions}
      onSubmit={handleSubmit}
      onSubmitted={handleSubmitted}
      onRestart={restart}
      onEngineCreated={handleEngineCreated}
      backHref="/"
      afterForm={engine ? <Inspector engine={engine} lastSubmission={lastSubmission} /> : null}
      page={{
        serviceName: "CrownForms playground",
        homepageUrl: "https://www.gov.uk/",
        serviceUrl: "/",
        phase: "alpha",
        phaseText: "This is a new service – your feedback will help us to improve it.",
        beforeContent: playgroundBar,
        footerMetaLinks: [
          { text: "All forms", href: "/" },
          { text: "Compatibility matrix", href: "https://github.com/rnwood/crownforms/blob/master/docs/compatibility.md" },
          { text: "Architecture", href: "https://github.com/rnwood/crownforms/blob/master/docs/architecture.md" },
        ],
      }}
    />
  );
}

function metaLabel(remote: RemoteState | null, slug: string): string {
  if (remote) return `Live retrieval · ${remote.result.provenance.apiOrigin}`;
  if (parseDraftSlug(slug)) return "Local designer draft";
  const form = manifest.forms.find((candidate) => candidate.slug === slug);
  if (!form) return displaySlug(slug);
  return `Sample ${form.slug} · ${form.stageName || form.processName || "Public form"}`;
}

function displaySlug(slug: string): string {
  return slug === "live" ? "Live form" : slug;
}
