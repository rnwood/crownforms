import { useState } from "react";
import type { AdminFormListItem, AdminSubmissionListResponse } from "../../admin-types";
import { adminApi } from "../api";
import { useLoader } from "../hooks";
import { EmptyState, ErrorPanel, LoadingPanel, PageHeader, Panel } from "../components";
import { Icon } from "../icons";
import { Link, adminHref } from "../router";
import { formatDateTime, shortId } from "../format";

const PAGE_SIZE = 25;

export function AdminSubmissions({ basePath }: { basePath: string }) {
  const [formId, setFormId] = useState("");
  const [offset, setOffset] = useState(0);

  const formsLoader = useLoader(
    () => adminApi<{ forms: AdminFormListItem[] }>(basePath, "/forms"),
    [basePath],
  );
  const { data, loading, error, reload } = useLoader(
    () =>
      adminApi<AdminSubmissionListResponse>(
        basePath,
        `/submissions?limit=${PAGE_SIZE}&offset=${offset}${formId ? `&formId=${encodeURIComponent(formId)}` : ""}`,
      ),
    [basePath, offset, formId],
  );

  const total = data?.total ?? 0;
  const canPrev = offset > 0;
  const canNext = offset + PAGE_SIZE < total;

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Submissions"
        description="Completed submissions stored by the authoritative service."
        actions={
          <button type="button" className="cf-btn cf-btn--secondary" onClick={reload} disabled={loading}>
            <Icon name="refresh" size={16} />
            Refresh
          </button>
        }
      />

      <Panel>
        <div className="cf-filter-bar">
          <label className="cf-form-field cf-form-field--inline">
            <span className="cf-form-field__label">Form</span>
            <select
              className="cf-select"
              value={formId}
              onChange={(event) => {
                setFormId(event.target.value);
                setOffset(0);
              }}
            >
              <option value="">All forms</option>
              {(formsLoader.data?.forms ?? []).map((form) => (
                <option key={form.id} value={form.id}>
                  {form.title}
                </option>
              ))}
            </select>
          </label>
          <span className="cf-filter-summary">
            {data ? `${total} submission${total === 1 ? "" : "s"}` : "Loading…"}
          </span>
        </div>

        {loading && !data ? <LoadingPanel label="Loading submissions…" /> : null}
        {error ? <ErrorPanel message={error} onRetry={reload} /> : null}

        {data && data.items.length === 0 ? (
          <EmptyState title="No submissions found">
            {formId ? "No submissions have been stored for this form." : "Completed submissions will appear here."}
          </EmptyState>
        ) : null}

        {data && data.items.length > 0 ? (
          <>
            <div className="cf-table-wrap">
              <table className="cf-table">
                <caption className="cf-visually-hidden">Stored submissions</caption>
                <thead>
                  <tr>
                    <th scope="col">Reference</th>
                    <th scope="col">Form</th>
                    <th scope="col">Submitted</th>
                    <th scope="col">Owner</th>
                    <th scope="col">Idempotency key</th>
                    <th scope="col">
                      <span className="cf-visually-hidden">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((submission) => (
                    <tr key={submission.sessionId}>
                      <td>
                        <Link
                          className="cf-link cf-table-title cf-mono"
                          href={adminHref(basePath, `/submissions/${encodeURIComponent(submission.sessionId)}`)}
                        >
                          {submission.reference}
                        </Link>
                        <div className="cf-table-subtle cf-mono" title={submission.sessionId}>
                          {shortId(submission.sessionId, 14)}
                        </div>
                      </td>
                      <td>
                        <div className="cf-table-primary">{submission.formTitle ?? submission.formId}</div>
                        <div className="cf-table-subtle">
                          <span className="cf-mono">{submission.formId}</span> · version{" "}
                          <code className="cf-code-chip">{submission.formVersion}</code>
                        </div>
                      </td>
                      <td>{formatDateTime(submission.submittedAt)}</td>
                      <td className="cf-mono cf-table-subtle" title={submission.ownerId}>
                        {shortId(submission.ownerId, 12)}
                      </td>
                      <td className="cf-mono cf-table-subtle">{submission.idempotencyKey ?? "—"}</td>
                      <td>
                        <Link
                          className="cf-btn cf-btn--secondary cf-btn--small"
                          href={adminHref(basePath, `/submissions/${encodeURIComponent(submission.sessionId)}`)}
                        >
                          View
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="cf-pagination">
              <button
                type="button"
                className="cf-btn cf-btn--secondary cf-btn--small"
                disabled={!canPrev}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                Previous
              </button>
              <span className="cf-pagination__summary">
                Showing {offset + 1}–{Math.min(offset + PAGE_SIZE, total)} of {total}
              </span>
              <button
                type="button"
                className="cf-btn cf-btn--secondary cf-btn--small"
                disabled={!canNext}
                onClick={() => setOffset(offset + PAGE_SIZE)}
              >
                Next
              </button>
            </div>
          </>
        ) : null}
      </Panel>
    </div>
  );
}
