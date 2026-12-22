import { useState } from "react";
import type { AdminBackupResponse, AdminOverview } from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { ErrorPanel, KeyValue, LoadingPanel, Notice, PageHeader, Panel } from "../components";
import { Icon } from "../icons";
import { Link, adminHref } from "../router";
import { formatBytes, formatDateTime, formatDuration } from "../format";

export function AdminMaintenance({ basePath }: { basePath: string }) {
  const { data, loading, error, reload } = useLoader(
    () => adminApi<AdminOverview>(basePath, "/overview"),
    [basePath],
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastBackup, setLastBackup] = useState<AdminBackupResponse | null>(null);

  const runAction = async (key: string, action: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(key);
    setNotice(null);
    setActionError(null);
    try {
      await action();
      reload();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    } finally {
      setBusy(null);
    }
  };

  const createBackup = (): Promise<void> =>
    runAction("backup", async () => {
      const result = await adminApi<AdminBackupResponse>(basePath, "/maintenance/backup", { method: "POST" });
      setLastBackup(result);
      setNotice(`Backup created: ${result.filename} (${formatBytes(result.sizeBytes)}).`);
    });

  const pruneSessions = (): Promise<void> =>
    runAction("prune", async () => {
      const result = await adminApi<{ removed: number }>(basePath, "/maintenance/prune-sessions", { method: "POST" });
      setNotice(`Removed ${result.removed} expired session${result.removed === 1 ? "" : "s"}.`);
    });

  const processOutbox = (): Promise<void> =>
    runAction("outbox", async () => {
      const result = await adminApi<{ processed: number }>(basePath, "/outbox/process", { method: "POST" });
      setNotice(`Processed ${result.processed} outbox event${result.processed === 1 ? "" : "s"}.`);
    });

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Maintenance"
        description="Backups, retention cleanup and outbox processing for the default host."
        actions={
          <button type="button" className="cf-btn cf-btn--secondary" onClick={reload} disabled={loading}>
            <Icon name="refresh" size={16} />
            Refresh
          </button>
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
      {loading && !data ? <LoadingPanel label="Loading system status…" /> : null}

      <div className="cf-maintenance-grid">
        <Panel title="Backups" description="Create a consistent compact copy of the SQLite database using VACUUM INTO.">
          <p className="cf-muted">
            Backups are written to the host&rsquo;s configured backup directory with restricted file permissions. Copy
            them off the server for disaster recovery.
          </p>
          <button
            type="button"
            className="cf-btn cf-btn--primary"
            onClick={() => void createBackup()}
            disabled={busy !== null}
          >
            <Icon name="download" size={16} />
            {busy === "backup" ? "Creating backup…" : "Create backup now"}
          </button>
          {lastBackup ? (
            <div className="cf-inline-result">
              <span className="cf-form-field__label">Last backup</span>
              <code className="cf-code-path">{lastBackup.path}</code>
            </div>
          ) : null}
        </Panel>

        <Panel
          title="Session retention"
          description="Remove draft sessions older than the configured retention window."
        >
          <p className="cf-muted">
            Submitted sessions and submission records are kept unless a submitted-session retention period is configured.
            Session cleanup never deletes stored submissions.
          </p>
          <button
            type="button"
            className="cf-btn cf-btn--secondary"
            onClick={() => void pruneSessions()}
            disabled={busy !== null}
          >
            <Icon name="refresh" size={16} />
            {busy === "prune" ? "Pruning…" : "Prune expired sessions now"}
          </button>
          {data ? (
            <p className="cf-form-field__hint">
              Current sessions: {data.sessions.total} ({data.sessions.draft} draft, {data.sessions.submitted} submitted)
            </p>
          ) : null}
        </Panel>

        <Panel title="Outbox worker" description="Process due pending events immediately instead of waiting for the next poll.">
          <p className="cf-muted">
            Failed events can be inspected and retried from the{" "}
            <Link className="cf-link" href={adminHref(basePath, "/outbox")}>
              outbox monitor
            </Link>
            .
          </p>
          <button
            type="button"
            className="cf-btn cf-btn--secondary"
            onClick={() => void processOutbox()}
            disabled={busy !== null}
          >
            <Icon name="play" size={16} />
            {busy === "outbox" ? "Processing…" : "Process pending events now"}
          </button>
          {data ? (
            <p className="cf-form-field__hint">
              Outbox: {data.outbox.pending} pending · {data.outbox.processing} processing · {data.outbox.delivered} delivered ·{" "}
              {data.outbox.failed} failed
            </p>
          ) : null}
        </Panel>

        <Panel title="System information">
          {data ? (
            <dl className="cf-kv-list">
              <KeyValue label="Database path" mono>
                {data.database.path}
              </KeyValue>
              <KeyValue label="Database size">{formatBytes(data.database.sizeBytes)}</KeyValue>
              <KeyValue label="Node.js">{data.node}</KeyValue>
              <KeyValue label="Uptime">{formatDuration(data.uptimeSeconds)}</KeyValue>
              <KeyValue label="Published forms">{data.forms}</KeyValue>
              <KeyValue label="Submissions">{data.submissions}</KeyValue>
              <KeyValue label="As of">{formatDateTime(new Date().toISOString())}</KeyValue>
            </dl>
          ) : (
            <p className="cf-muted">Loading…</p>
          )}
        </Panel>
      </div>
    </div>
  );
}
