import { useEffect, useState, type FormEvent } from "react";
import { GovUkAlert, GovUkPage, GovUkPanel } from "@crownforms/renderer";
import type { BootstrapConfig } from "./bootstrap";

interface PublicCaseStatus {
  reference: string;
  status: string;
  statusLabel: string;
  formTitle?: string;
  submittedAt: string;
  updatedAt: string;
  closedAt?: string;
  timeline: Array<{ at: string; type: string; message?: string; toStatus?: string }>;
  tasks: { total: number; open: number; done: number };
}

function formatTimestamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
}

export function PublicCaseStatusPage({ bootstrap }: { bootstrap: BootstrapConfig }) {
  const [reference, setReference] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PublicCaseStatus | null>(null);

  useEffect(() => {
    document.title = "Track a case - CrownForms";
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const response = await fetch(`${bootstrap.basePath}/case-status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ reference, email }),
      });
      const parsed = (await response.json().catch(() => ({}))) as {
        case?: PublicCaseStatus;
        error?: { message?: string };
      };
      if (!response.ok || !parsed.case) {
        setError(parsed.error?.message ?? "The case could not be found.");
        return;
      }
      setResult(parsed.case);
    } catch {
      setError("The case status service could not be reached. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <GovUkPage
      serviceName="CrownForms"
      phase="beta"
      phaseText="This is a new service - your feedback will help us to improve it."
      theme={bootstrap.theme}
      footerMetaLinks={[]}
    >
      <div className="govuk-grid-row">
        <div className="govuk-grid-column-two-thirds">
          <h1 className="govuk-heading-xl">Track a case</h1>
          <p className="govuk-body">
            Enter the case reference from your confirmation and the email address you used in your application.
          </p>
          {error ? (
            <GovUkAlert id="cf-case-status-error" title="Case not found" role="alert">
              <p className="govuk-body">{error}</p>
            </GovUkAlert>
          ) : null}
          <form onSubmit={(event) => void submit(event)} noValidate={false}>
            <div className="govuk-form-group">
              <label className="govuk-label" htmlFor="cf-case-reference">
                Case reference
              </label>
              <input
                className="govuk-input govuk-input--width-20"
                id="cf-case-reference"
                name="reference"
                type="text"
                autoComplete="off"
                required
                value={reference}
                onChange={(event) => setReference(event.target.value)}
              />
            </div>
            <div className="govuk-form-group">
              <label className="govuk-label" htmlFor="cf-case-email">
                Email address
              </label>
              <input
                className="govuk-input govuk-input--width-30"
                id="cf-case-email"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>
            <button type="submit" className="govuk-button" disabled={busy}>
              {busy ? "Checking status." : "Check case status"}
            </button>
          </form>
          {result ? (
            <section aria-live="polite" id="cf-case-status-result">
              <GovUkPanel title={result.statusLabel}>
                <p className="govuk-body">Case reference</p>
                <p className="govuk-body">
                  <strong>{result.reference}</strong>
                </p>
              </GovUkPanel>
              <dl className="govuk-summary-list">
                {result.formTitle ? (
                  <div className="govuk-summary-list__row">
                    <dt className="govuk-summary-list__key">Form</dt>
                    <dd className="govuk-summary-list__value">{result.formTitle}</dd>
                  </div>
                ) : null}
                <div className="govuk-summary-list__row">
                  <dt className="govuk-summary-list__key">Submitted</dt>
                  <dd className="govuk-summary-list__value">{formatTimestamp(result.submittedAt)}</dd>
                </div>
                <div className="govuk-summary-list__row">
                  <dt className="govuk-summary-list__key">Last updated</dt>
                  <dd className="govuk-summary-list__value">{formatTimestamp(result.updatedAt)}</dd>
                </div>
                {result.tasks.total > 0 ? (
                  <div className="govuk-summary-list__row">
                    <dt className="govuk-summary-list__key">Checks</dt>
                    <dd className="govuk-summary-list__value">
                      {result.tasks.done} of {result.tasks.total} completed
                    </dd>
                  </div>
                ) : null}
              </dl>
              <h2 className="govuk-heading-m">Case progress</h2>
              {result.timeline.length === 0 ? (
                <p className="govuk-body">No updates have been published yet.</p>
              ) : (
                <ol className="govuk-list govuk-list--number">
                  {result.timeline.map((event, index) => (
                    <li key={`${event.at}-${index}`}>
                      <strong>{event.message ?? event.toStatus ?? event.type}</strong>{" "}
                      <span className="govuk-hint govuk-!-display-inline">{formatTimestamp(event.at)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          ) : null}
          <p className="govuk-body govuk-!-margin-top-6">
            <a className="govuk-link" href={`${bootstrap.basePath}/`}>
              Return to the list of forms
            </a>
          </p>
        </div>
      </div>
    </GovUkPage>
  );
}
