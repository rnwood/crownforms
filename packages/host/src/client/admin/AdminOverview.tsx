import type { AdminOverview as OverviewData } from "../../admin-types";
import { adminApi } from "../api";
import { useLoader } from "../hooks";
import { ErrorPanel, KeyValue, LoadingPanel, PageHeader, Panel, StatusBadge } from "../components";
import { Icon } from "../icons";
import { Link, adminHref } from "../router";
import { formatBytes, formatDuration } from "../format";

export function AdminOverview({ basePath }: { basePath: string }) {
  const { data, loading, error, reload } = useLoader(
    () => adminApi<OverviewData>(basePath, "/overview"),
    [basePath],
  );

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Overview"
        description="Operational summary for this CrownForms host."
        actions={
          <>
            <button type="button" className="cf-btn cf-btn--secondary" onClick={reload} disabled={loading}>
              <Icon name="refresh" size={16} />
              Refresh
            </button>
            <Link className="cf-btn cf-btn--primary" href={adminHref(basePath, "/forms/publish")}>
              <Icon name="plus" size={16} />
              Publish a form
            </Link>
          </>
        }
      />
      {loading && !data ? <LoadingPanel label="Loading overview…" /> : null}
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}
      {data ? (
        <>
          <div className="cf-stat-grid">
            <Link className="cf-stat-card" href={adminHref(basePath, "/forms")}>
              <span className="cf-stat-card__label">Published forms</span>
              <span className="cf-stat-card__value">{data.forms}</span>
              <span className="cf-stat-card__meta">Current immutable versions</span>
            </Link>
            <Link className="cf-stat-card" href={adminHref(basePath, "/submissions")}>
              <span className="cf-stat-card__label">Submissions</span>
              <span className="cf-stat-card__value">{data.submissions}</span>
              <span className="cf-stat-card__meta">Stored completed submissions</span>
            </Link>
            <Link className="cf-stat-card" href={adminHref(basePath, "/sessions?status=draft")}>
              <span className="cf-stat-card__label">Draft sessions</span>
              <span className="cf-stat-card__value">{data.sessions.draft}</span>
              <span className="cf-stat-card__meta">{data.sessions.total} sessions in total</span>
            </Link>
            <Link className="cf-stat-card" href={adminHref(basePath, "/sessions?status=submitted")}>
              <span className="cf-stat-card__label">Submitted sessions</span>
              <span className="cf-stat-card__value">{data.sessions.submitted}</span>
              <span className="cf-stat-card__meta">Pinned to submitted state</span>
            </Link>
            <Link className="cf-stat-card" href={adminHref(basePath, "/outbox")}>
              <span className="cf-stat-card__label">Outbox pending</span>
              <span className="cf-stat-card__value">{data.outbox.pending + data.outbox.processing}</span>
              <span className="cf-stat-card__meta">Pending or processing actions</span>
            </Link>
            <Link
              className={`cf-stat-card${data.outbox.failed > 0 ? " cf-stat-card--danger" : ""}`}
              href={adminHref(basePath, "/outbox?status=failed")}
            >
              <span className="cf-stat-card__label">Outbox failed</span>
              <span className="cf-stat-card__value">{data.outbox.failed}</span>
              <span className="cf-stat-card__meta">{data.outbox.delivered} delivered</span>
            </Link>
          </div>

          <div className="cf-dashboard-grid">
            <Panel title="System" description="Host and database runtime information.">
              <dl className="cf-kv-list">
                <KeyValue label="Database" mono>
                  {data.database.path}
                </KeyValue>
                <KeyValue label="Database size">{formatBytes(data.database.sizeBytes)}</KeyValue>
                <KeyValue label="Node.js">{data.node}</KeyValue>
                <KeyValue label="Uptime">{formatDuration(data.uptimeSeconds)}</KeyValue>
                <KeyValue label="Host mode">
                  <StatusBadge status="info" label="Fake login enabled" />
                </KeyValue>
              </dl>
            </Panel>

            <Panel title="Outbox health" description="Flow actions queued on submission.">
              <ul className="cf-mini-list">
                <li>
                  <span>Pending</span>
                  <StatusBadge status="pending" label={`${data.outbox.pending} pending`} />
                </li>
                <li>
                  <span>Processing</span>
                  <StatusBadge status="processing" label={`${data.outbox.processing} processing`} />
                </li>
                <li>
                  <span>Delivered</span>
                  <StatusBadge status="delivered" label={`${data.outbox.delivered} delivered`} />
                </li>
                <li>
                  <span>Failed</span>
                  <StatusBadge status="failed" label={`${data.outbox.failed} failed`} />
                </li>
              </ul>
              <Link className="cf-link cf-small-link" href={adminHref(basePath, "/outbox")}>
                Open outbox monitor →
              </Link>
            </Panel>

            <Panel title="Quick actions" description="Common administration tasks.">
              <div className="cf-quick-actions">
                <Link className="cf-quick-action" href={adminHref(basePath, "/forms/publish")}>
                  <Icon name="plus" size={16} /> Publish a new form version
                </Link>
                <Link className="cf-quick-action" href={adminHref(basePath, "/submissions")}>
                  <Icon name="submissions" size={16} /> Browse submissions
                </Link>
                <Link className="cf-quick-action" href={adminHref(basePath, "/maintenance")}>
                  <Icon name="maintenance" size={16} /> Backups &amp; retention
                </Link>
                <a className="cf-quick-action" href={`${basePath}/`} target="_blank" rel="noreferrer">
                  <Icon name="external" size={16} /> Open public forms site
                </a>
              </div>
            </Panel>
          </div>
        </>
      ) : null}
    </div>
  );
}
