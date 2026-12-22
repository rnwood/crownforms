import type { AdminSubmissionDetailResponse } from "../../admin-types";
import { adminApi } from "../api";
import { useLoader } from "../hooks";
import { CopyButton, ErrorPanel, JsonBlock, KeyValue, LoadingPanel, PageHeader, Panel } from "../components";
import { Icon } from "../icons";
import { Link, adminHref } from "../router";
import { formatDateTime, prettyJson } from "../format";

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

export function AdminSubmissionDetail({ basePath, sessionId }: { basePath: string; sessionId: string }) {
  const { data, loading, error, reload } = useLoader(
    () => adminApi<AdminSubmissionDetailResponse>(basePath, `/submissions/${encodeURIComponent(sessionId)}`),
    [basePath, sessionId],
  );

  const backLink = (
    <Link className="cf-link cf-back-link" href={adminHref(basePath, "/submissions")}>
      <Icon name="arrow-left" size={15} />
      Back to submissions
    </Link>
  );

  if (loading && !data) {
    return (
      <div className="cf-admin-page">
        <PageHeader title="Submission details" back={backLink} />
        <LoadingPanel label="Loading submission…" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="cf-admin-page">
        <PageHeader title="Submission details" back={backLink} />
        <ErrorPanel message={error} onRetry={reload} />
      </div>
    );
  }

  if (!data) return null;
  const { submission, formTitle } = data;
  const entries = Object.entries(submission.payload.values ?? {});

  return (
    <div className="cf-admin-page">
      <PageHeader
        title={submission.reference}
        description="Stored authoritative submission payload and confirmation."
        back={backLink}
        actions={
          <button type="button" className="cf-btn cf-btn--secondary" onClick={reload} disabled={loading}>
            <Icon name="refresh" size={16} />
            Refresh
          </button>
        }
      />
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}

      <Panel title="Submission">
        <dl className="cf-kv-grid">
          <KeyValue label="Reference" mono>
            {submission.reference}
          </KeyValue>
          <KeyValue label="Form">
            {formTitle ?? submission.formId}{" "}
            <span className="cf-table-subtle cf-mono">({submission.formId})</span>
          </KeyValue>
          <KeyValue label="Form version">
            <code className="cf-code-chip">{submission.formVersion}</code>
          </KeyValue>
          <KeyValue label="Submitted">{formatDateTime(submission.submittedAt)}</KeyValue>
          <KeyValue label="Session ID" mono>
            {submission.sessionId}
          </KeyValue>
          <KeyValue label="Owner" mono>
            {submission.ownerId}
          </KeyValue>
          <KeyValue label="Idempotency key" mono>
            {submission.idempotencyKey ?? "—"}
          </KeyValue>
          <KeyValue label="Payload submitted at">{formatDateTime(submission.payload.submittedAt)}</KeyValue>
        </dl>
      </Panel>

      <Panel
        title="Confirmation"
        actions={<CopyButton value={prettyJson(submission.confirmation)} label="Copy confirmation" />}
      >
        <JsonBlock value={submission.confirmation} label="Submission confirmation JSON" />
      </Panel>

      <Panel
        title="Submitted values"
        description={`${entries.length} value${entries.length === 1 ? "" : "s"} recorded in the authoritative payload.`}
      >
        {entries.length === 0 ? (
          <p className="cf-muted">No values were recorded.</p>
        ) : (
          <div className="cf-table-wrap">
            <table className="cf-table cf-table--compact">
              <caption className="cf-visually-hidden">Submitted field values</caption>
              <thead>
                <tr>
                  <th scope="col">Field key</th>
                  <th scope="col">Value</th>
                </tr>
              </thead>
              <tbody>
                {entries.map(([key, value]) => (
                  <tr key={key}>
                    <td className="cf-mono">{key}</td>
                    <td className="cf-value-cell">{formatCellValue(value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel
        title="Raw payload JSON"
        description="Includes flow actions, tokens and metadata stored with the submission."
        actions={<CopyButton value={prettyJson(submission.payload)} label="Copy payload JSON" />}
      >
        <JsonBlock value={submission.payload} label="Submission payload JSON" />
      </Panel>
    </div>
  );
}
