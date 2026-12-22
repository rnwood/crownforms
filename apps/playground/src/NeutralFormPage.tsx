import { useCallback, useEffect, useState } from "react";
import { countNeutralFields, type NeutralForm, type NeutralFormApi, type NeutralSubmitPayload } from "@crownforms/core";
import { GovUkPage, NeutralFormRenderer, type NeutralSubmitResult } from "@crownforms/renderer";
import {
  VENDOR_LABELS,
  loadNeutralCorpusForm,
  neutralIdFromSlug,
  neutralManifest,
  type NeutralCorpusEntry,
} from "./corpus";
import { getFlowDraft } from "./flow-store";

interface NeutralFormPageProps {
  slug: string;
  onExit: () => void;
}

interface NeutralSubmissionRecord {
  reference?: string;
  result: NeutralSubmitResult;
  payload: NeutralSubmitPayload;
}

function localDraftEntry(form: NeutralForm, id: string): NeutralCorpusEntry {
  const counts = countNeutralFields(form);
  const issues = (form.metadata?.conversion ?? []).map((issue) => ({ ...issue }));
  const issueCounts: Record<string, number> = {};
  for (const issue of issues) issueCounts[issue.code] = (issueCounts[issue.code] ?? 0) + 1;
  return {
    id,
    vendor: "crownforms",
    kind: "local-flow-draft",
    name: form.name,
    title: form.title ?? form.name,
    raw: "localStorage",
    neutral: "localStorage",
    rawSha256: "",
    neutralSha256: "",
    sections: form.sections.length,
    fields: counts.fields,
    inputFields: counts.inputFields,
    fieldsByType: counts.fieldsByType,
    formulas: 0,
    formulaErrors: [],
    issueCounts,
    issues,
  };
}

export function NeutralFormPage({ slug, onExit }: NeutralFormPageProps) {
  const id = neutralIdFromSlug(slug);
  const localDraftId = id.startsWith("local:") ? id.slice("local:".length) : null;
  const entry: NeutralCorpusEntry | undefined = neutralManifest.entries.find((candidate) => candidate.id === id);
  const [form, setForm] = useState<NeutralForm | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [lastSubmission, setLastSubmission] = useState<NeutralSubmissionRecord | null>(null);

  useEffect(() => {
    let cancelled = false;
    setForm(null);
    setLoadError(null);
    setLastSubmission(null);
    const load = async (): Promise<NeutralForm> => {
      if (localDraftId !== null) {
        const draft = getFlowDraft(localDraftId);
        if (!draft) throw new Error(`This saved flow draft (${localDraftId}) no longer exists in this browser.`);
        return draft;
      }
      if (!entry) throw new Error(`No form named "${id}" was found in the sample library.`);
      return loadNeutralCorpusForm(entry.id);
    };
    load()
      .then((loaded) => {
        if (!cancelled) setForm(loaded);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [entry, id, localDraftId]);

  useEffect(() => {
    if (form) document.title = `${form.title ?? form.name} - CrownForms preview`;
  }, [form]);

  const restart = useCallback(() => {
    setLastSubmission(null);
    setResetKey((value) => value + 1);
    window.scrollTo(0, 0);
  }, []);

  const handleSubmit = useCallback(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 350));
    return {
      reference: `CF-${Date.now().toString().slice(-6)}`,
      message:
        "This preview runs entirely in your browser. Your answers were validated by the CrownForms runtime; nothing was sent to the original council or government service.",
    };
  }, []);

  if (loadError) {
    return (
      <GovUkPage
        serviceName="CrownForms playground"
        phase="alpha"
        phaseText="This is a new service - your feedback will help us to improve it."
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
        <div className="govuk-error-summary" role="alert" aria-labelledby="neutral-load-error-title">
          <h1 className="govuk-error-summary__title" id="neutral-load-error-title">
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
                Return to the list of forms
              </a>
            </p>
          </div>
        </div>
      </GovUkPage>
    );
  }

  if (!form) {
    return (
      <GovUkPage
        serviceName="CrownForms playground"
        phase="alpha"
        phaseText="This is a new service - your feedback will help us to improve it."
      >
        <h1 className="govuk-heading-xl">Loading form.</h1>
        <p className="govuk-body" role="status">
          Loading the converted form definition.
        </p>
      </GovUkPage>
    );
  }

  const displayEntry: NeutralCorpusEntry = entry ?? localDraftEntry(form, id);
  const vendorLabel =
    displayEntry.vendor === "crownforms"
      ? form.metadata?.source?.vendor
        ? `Saved draft · ${VENDOR_LABELS[form.metadata.source.vendor] ?? form.metadata.source.vendor}`
        : "Saved draft"
      : VENDOR_LABELS[displayEntry.vendor] ?? displayEntry.vendor;
  const playgroundBar = (
    <div className="cf-playground-bar">
      <div className="govuk-grid-row">
        <div className="govuk-grid-column-two-thirds">
          <h2 className="govuk-heading-s govuk-!-margin-bottom-2">Preview controls</h2>
          <p className="govuk-body-s govuk-!-margin-bottom-2">
            <strong>{vendorLabel}</strong> converted on load to <code>crownforms/neutral v{neutralManifest.version}</code> ·{" "}
            {displayEntry.sections} sections · {displayEntry.fields} fields · {displayEntry.formulas} Crown Expression formulas
            {displayEntry.formulas === 0 ? " (no formulas in this source)" : ""}
          </p>
          <div className="govuk-button-group govuk-!-margin-bottom-0">
            <button type="button" className="govuk-button govuk-button--secondary govuk-!-margin-bottom-0" onClick={restart}>
              Restart form
            </button>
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
            <a className="govuk-link" href="#neutral-submission">
              Skip to submitted data
            </a>
          </div>
        </div>
        <div className="govuk-grid-column-one-third">
          <p className="govuk-body-s govuk-!-margin-bottom-1">
            <strong>Common format.</strong> The source definition is kept untouched; conversion happens in the browser
            using the adapter for the source platform.
          </p>
          <p className="govuk-body-s govuk-!-margin-bottom-0">
            {displayEntry.issues.length > 0
              ? `${displayEntry.issues.length} conversion warning${displayEntry.issues.length === 1 ? "" : "s"} preserved in the conversion metadata.`
              : "No conversion warnings for this source."}
          </p>
        </div>
      </div>
    </div>
  );

  const submissionPanel = (
    <details id="neutral-submission" className="govuk-details govuk-!-margin-top-6">
      <summary className="govuk-details__summary">
        <span className="govuk-details__summary-text">Submission payload</span>
      </summary>
      <div className="govuk-details__text">
        {lastSubmission ? (
          <>
            <p className="govuk-body-s">
              <strong>Reference:</strong> {lastSubmission.reference ?? "not supplied"} · <strong>Valid:</strong>{" "}
              {String(lastSubmission.payload.valid)} · <strong>Submitted:</strong> {lastSubmission.payload.submittedAt}
            </p>
            <pre className="cf-json" tabIndex={0} style={{ whiteSpace: "pre-wrap", overflowX: "auto" }}>
              {JSON.stringify(lastSubmission.payload, null, 2)}
            </pre>
          </>
        ) : (
          <p className="govuk-body-s">
            Complete the form and submit it to inspect the submission payload. Nothing leaves your browser.
          </p>
        )}
      </div>
    </details>
  );

  return (
    <NeutralFormRenderer
      key={resetKey}
      form={form}
      onSubmit={handleSubmit}
      onReady={(api: NeutralFormApi) => {
        (window as unknown as { crownForms?: NeutralFormApi }).crownForms = api;
      }}
      onSubmitted={(context, result) => {
        setLastSubmission({ reference: result.reference, result, payload: context.payload });
      }}
      onBackToStart={onExit}
      backHref="/"
      afterForm={submissionPanel}
      page={{
        serviceName: "CrownForms playground",
        homepageUrl: "https://www.gov.uk/",
        serviceUrl: "/",
        phase: "alpha",
        phaseText: "This is a new service - your feedback will help us to improve it.",
        beforeContent: playgroundBar,
        footerMetaLinks: [
          { text: "All forms", href: "/" },
          { text: "Format notes", href: "https://github.com/rnwood/crownforms/blob/master/docs/form-format.md" },
          { text: "Architecture", href: "https://github.com/rnwood/crownforms/blob/master/docs/architecture.md" },
        ],
      }}
    />
  );
}
