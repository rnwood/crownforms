import { useState } from "react";
import type { AdminSessionListResponse } from "../../admin-types";
import { adminApi } from "../api";
import { useLoader } from "../hooks";
import { EmptyState, ErrorPanel, LoadingPanel, PageHeader, Panel, StatusBadge } from "../components";
import { Icon } from "../icons";
import { adminHref, navigate, useLocation } from "../router";
import { formatDateTime, shortId } from "../format";

const PAGE_SIZE = 25;

export function AdminSessions({ basePath }: { basePath: string }) {
  const location = useLocation();
  const initialStatus = new URLSearchParams(location.search).get("status") ?? "";
  const [status, setStatus] = useState(["", "draft", "submitted"].includes(initialStatus) ? initialStatus : "");
  const [offset, setOffset] = useState(0);

  const { data, loading, error, reload } = useLoader(
    () =>
      adminApi<AdminSessionListResponse>(
        basePath,
        `/sessions?limit=${PAGE_SIZE}&offset=${offset}${status ? `&status=${encodeURIComponent(status)}` : ""}`,
      ),
    [basePath, offset, status],
  );

  const total = data?.total ?? 0;
  const canPrev = offset > 0;
  const canNext = offset + PAGE_SIZE < total;

  const selectStatus = (next: string): void => {
    setStatus(next);
    setOffset(0);
    navigate(adminHref(basePath, `/sessions${next ? `?status=${encodeURIComponent(next)}` : ""}`), { replace: true });
  };

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Sessions"
        description="Authoritative form sessions pinned to a form version. Retention cleanup removes old draft sessions."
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
            <span className="cf-form-field__label">Status</span>
            <select className="cf-select" value={status} onChange={(event) => selectStatus(event.target.value)}>
              <option value="">All statuses</option>
              <option value="draft">Draft</option>
              <option value="submitted">Submitted</option>
            </select>
          </label>
          <span className="cf-filter-summary">
            {data ? `${total} session${total === 1 ? "" : "s"}` : "Loading…"}
          </span>
        </div>

        {loading && !data ? <LoadingPanel label="Loading sessions…" /> : null}
        {error ? <ErrorPanel message={error} onRetry={reload} /> : null}
        {data && data.items.length === 0 ? (
          <EmptyState title="No sessions found">
            {status ? "No sessions match this status filter." : "New form sessions will appear here."}
          </EmptyState>
        ) : null}
        {data && data.items.length > 0 ? (
          <>
            <div className="cf-table-wrap">
              <table className="cf-table">
                <caption className="cf-visually-hidden">Form sessions</caption>
                <thead>
                  <tr>
                    <th scope="col">Session</th>
                    <th scope="col">Form</th>
                    <th scope="col">Status</th>
                    <th scope="col">Rev / phase</th>
                    <th scope="col">Owner</th>
                    <th scope="col">Created</th>
                    <th scope="col">Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((session) => (
                    <tr key={session.id}>
                      <td>
                        <span className="cf-mono cf-table-title" title={session.id}>
                          {shortId(session.id, 14)}
                        </span>
                      </td>
                      <td>
                        <div className="cf-table-primary">{session.formTitle ?? session.formId}</div>
                        <div className="cf-table-subtle">
                          <span className="cf-mono">{session.formId}</span> · version{" "}
                          <code className="cf-code-chip">{session.formVersion}</code>
                        </div>
                      </td>
                      <td>
                        <StatusBadge status={session.status} />
                      </td>
                      <td>
                        rev {session.revision} · {session.phase}
                      </td>
                      <td className="cf-mono cf-table-subtle" title={session.ownerId}>
                        {shortId(session.ownerId, 12)}
                      </td>
                      <td>{formatDateTime(session.createdAt)}</td>
                      <td>
                        {formatDateTime(session.updatedAt)}
                        {session.submittedAt ? (
                          <div className="cf-table-subtle">Submitted {formatDateTime(session.submittedAt)}</div>
                        ) : null}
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
