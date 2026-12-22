import { useState } from "react";
import type { AdminOutboxEventItem, AdminOutboxResponse } from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import {
  EmptyState,
  ErrorPanel,
  JsonBlock,
  LoadingPanel,
  Notice,
  PageHeader,
  Panel,
  StatusBadge,
} from "../components";
import { Icon } from "../icons";
import { adminHref, navigate, useLocation } from "../router";
import { formatDateTime, shortId } from "../format";

const STATUS_FILTERS = ["", "pending", "processing", "delivered", "failed"] as const;

export function AdminOutbox({ basePath }: { basePath: string }) {
  const location = useLocation();
  const [status, setStatus] = useState<string>(() => new URLSearchParams(location.search).get("status") ?? "");
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const { data, loading, error, reload } = useLoader(
    () => adminApi<AdminOutboxResponse>(basePath, `/outbox${status ? `?status=${encodeURIComponent(status)}` : ""}`),
    [basePath, status],
  );

  const selectStatus = (next: string): void => {
    setStatus(next);
    setNotice(null);
    setActionError(null);
    navigate(adminHref(basePath, `/outbox${next ? `?status=${encodeURIComponent(next)}` : ""}`), { replace: true });
  };

  const processPending = async (): Promise<void> => {
    if (busyAction) return;
    setBusyAction("process");
    setNotice(null);
    setActionError(null);
    try {
      const result = await adminApi<{ processed: number }>(basePath, "/outbox/process", { method: "POST" });
      setNotice(`Processed ${result.processed} outbox event${result.processed === 1 ? "" : "s"}.`);
      reload();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    } finally {
      setBusyAction(null);
    }
  };

  const retryEvent = async (event: AdminOutboxEventItem): Promise<void> => {
    if (busyAction) return;
    setBusyAction(event.id);
    setNotice(null);
    setActionError(null);
    try {
      await adminApi(basePath, `/outbox/${encodeURIComponent(event.id)}/retry`, { method: "POST" });
      setNotice(`Event ${shortId(event.id, 12)} was reset to pending.`);
      reload();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    } finally {
      setBusyAction(null);
    }
  };

  const counts = data?.counts;
  const totalCount = counts ? counts.pending + counts.processing + counts.delivered + counts.failed : 0;
  const listTotal = data?.items.length ?? 0;

  const filterLabel = (value: string, label: string, count: number): string => `${label} (${count})`;

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Outbox"
        description="Durable flow-action events queued with submissions and processed by the outbox worker."
        actions={
          <>
            <button type="button" className="cf-btn cf-btn--secondary" onClick={reload} disabled={loading}>
              <Icon name="refresh" size={16} />
              Refresh
            </button>
            <button
              type="button"
              className="cf-btn cf-btn--primary"
              onClick={() => void processPending()}
              disabled={busyAction !== null}
            >
              <Icon name="play" size={16} />
              {busyAction === "process" ? "Processing…" : "Process pending now"}
            </button>
          </>
        }
      />

      {notice ? (
        <Notice intent="success" onDismiss={() => setNotice(null)}>
          {notice}
        </Notice>
      ) : null}
      {actionError ? (
        <Notice intent="error" onDismiss={() => setActionError(null)}>
          {actionError}
        </Notice>
      ) : null}
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}

      <Panel>
        <div className="cf-filter-chips" role="group" aria-label="Filter outbox events by status">
          {STATUS_FILTERS.map((value) => {
            const label =
              value === ""
                ? "All"
                : value === "pending"
                  ? "Pending"
                  : value === "processing"
                    ? "Processing"
                    : value === "delivered"
                      ? "Delivered"
                      : "Failed";
            const count =
              value === ""
                ? totalCount
                : value === "pending"
                  ? counts?.pending ?? 0
                  : value === "processing"
                    ? counts?.processing ?? 0
                    : value === "delivered"
                      ? counts?.delivered ?? 0
                      : counts?.failed ?? 0;
            return (
              <button
                key={value || "all"}
                type="button"
                className={`cf-filter-chip${status === value ? " cf-filter-chip--active" : ""}`}
                aria-pressed={status === value}
                onClick={() => selectStatus(value)}
              >
                {filterLabel(value, label, count)}
              </button>
            );
          })}
        </div>

        {loading && !data ? <LoadingPanel label="Loading outbox events…" /> : null}
        {data && data.items.length === 0 ? (
          <EmptyState title="No outbox events">
            {status ? "No events match this status filter." : "Flow actions queued by submissions will appear here."}
          </EmptyState>
        ) : null}
        {data && data.items.length > 0 ? (
          <>
            <div className="cf-table-wrap">
              <table className="cf-table">
                <caption className="cf-visually-hidden">Outbox events</caption>
                <thead>
                  <tr>
                    <th scope="col">Event</th>
                    <th scope="col">Action</th>
                    <th scope="col">Status</th>
                    <th scope="col">Attempts</th>
                    <th scope="col">Created</th>
                    <th scope="col">Available</th>
                    <th scope="col">Last error</th>
                    <th scope="col">
                      <span className="cf-visually-hidden">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((event) => (
                    <tr key={event.id}>
                      <td>
                        <code className="cf-code-chip">{shortId(event.id, 12)}</code>
                        <div className="cf-table-subtle cf-mono" title={event.sessionId}>
                          session {shortId(event.sessionId, 12)}
                        </div>
                      </td>
                      <td>
                        {event.action ? (
                          <>
                            <div className="cf-table-primary">
                              {event.action.title || event.action.type || event.action.id || event.type}
                            </div>
                            <div className="cf-table-subtle">
                              {[event.action.type, event.action.id].filter(Boolean).join(" · ") || event.type}
                            </div>
                          </>
                        ) : (
                          <span className="cf-table-primary">{event.type}</span>
                        )}
                        <details className="cf-event-details">
                          <summary>Payload</summary>
                          <JsonBlock value={event.data} label={`Outbox event ${event.id} payload`} />
                        </details>
                      </td>
                      <td>
                        <StatusBadge status={event.status} />
                      </td>
                      <td>{event.attempts}</td>
                      <td>{formatDateTime(event.createdAt)}</td>
                      <td>{formatDateTime(event.availableAt)}</td>
                      <td className="cf-error-text" title={event.lastError}>
                        {event.lastError ? (event.lastError.length > 80 ? `${event.lastError.slice(0, 80)}…` : event.lastError) : "—"}
                      </td>
                      <td>
                        {event.status === "failed" ? (
                          <button
                            type="button"
                            className="cf-btn cf-btn--secondary cf-btn--small"
                            onClick={() => void retryEvent(event)}
                            disabled={busyAction !== null}
                          >
                            {busyAction === event.id ? "Retrying…" : "Retry"}
                          </button>
                        ) : event.deliveredAt ? (
                          <span className="cf-table-subtle">Delivered {formatDateTime(event.deliveredAt)}</span>
                        ) : (
                          <span className="cf-table-subtle">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="cf-table-footnote">
              Showing {listTotal} event{listTotal === 1 ? "" : "s"}
              {data.items.length >= 100 ? " (latest 100)" : ""} · {totalCount} total recorded.
            </div>
          </>
        ) : null}
      </Panel>
    </div>
  );
}
