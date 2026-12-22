import { useState } from "react";
import {
  Button,
  Link as FluentLink,
  Text,
  Toolbar,
  ToolbarButton,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { ArrowClockwiseRegular, ArrowDownloadRegular, PlayRegular } from "@fluentui/react-icons";
import type { AdminBackupResponse, AdminOverview } from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { ErrorPanel, KeyValue, LoadingPanel, Notice, PageHeader, Panel } from "../components";
import { adminHref } from "../router";
import { formatBytes, formatDateTime, formatDuration } from "../format";

const useStyles = makeStyles({
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
    gap: "16px",
    alignItems: "start",
  },
  body: {
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase400,
    margin: 0,
  },
  hint: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    margin: 0,
  },
  backupPath: {
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
  },
  code: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    backgroundColor: tokens.colorNeutralBackground3,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    padding: "8px 10px",
    overflowWrap: "anywhere",
  },
  kvGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
    gap: "12px 18px",
    margin: 0,
  },
});

export function AdminMaintenance({ basePath }: { basePath: string }) {
  const styles = useStyles();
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
          <Toolbar aria-label="Maintenance actions">
            <ToolbarButton icon={<ArrowClockwiseRegular />} onClick={reload} disabled={loading}>
              Refresh
            </ToolbarButton>
          </Toolbar>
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
      {loading && !data ? <LoadingPanel label="Loading system status." /> : null}

      <div className={styles.grid}>
        <Panel title="Backups" description="Create a consistent compact copy of the SQLite database using VACUUM INTO.">
          <Text className={styles.body}>
            Backups are written to the host’s configured backup directory with restricted file permissions. Copy them off
            the server for disaster recovery.
          </Text>
          <div>
            <Button
              appearance="primary"
              icon={<ArrowDownloadRegular />}
              onClick={() => void createBackup()}
              disabled={busy !== null}
            >
              {busy === "backup" ? "Creating backup…" : "Create backup now"}
            </Button>
          </div>
          {lastBackup ? (
            <div className={styles.backupPath}>
              <Text size={200} weight="semibold">Last backup</Text>
              <code className={styles.code}>{lastBackup.path}</code>
            </div>
          ) : null}
        </Panel>

        <Panel title="Session retention" description="Remove draft sessions older than the configured retention window.">
          <Text className={styles.body}>
            Submitted sessions and submission records are kept unless a submitted-session retention period is configured.
            Session cleanup never deletes stored submissions.
          </Text>
          <div>
            <Button
              appearance="secondary"
              icon={<ArrowClockwiseRegular />}
              onClick={() => void pruneSessions()}
              disabled={busy !== null}
            >
              {busy === "prune" ? "Pruning…" : "Prune expired sessions now"}
            </Button>
          </div>
          {data ? (
            <Text className={styles.hint}>
              Current sessions: {data.sessions.total} ({data.sessions.draft} draft, {data.sessions.submitted} submitted)
            </Text>
          ) : null}
        </Panel>

        <Panel title="Outbox worker" description="Process due pending events immediately instead of waiting for the next poll.">
          <Text className={styles.body}>
            Failed events can be inspected and retried from the{" "}
            <FluentLink href={adminHref(basePath, "/outbox")}>outbox monitor</FluentLink>.
          </Text>
          <div>
            <Button
              appearance="secondary"
              icon={<PlayRegular />}
              onClick={() => void processOutbox()}
              disabled={busy !== null}
            >
              {busy === "outbox" ? "Processing…" : "Process pending events now"}
            </Button>
          </div>
          {data ? (
            <Text className={styles.hint}>
              Outbox: {data.outbox.pending} pending · {data.outbox.processing} processing · {data.outbox.delivered} delivered ·{" "}
              {data.outbox.failed} failed
            </Text>
          ) : null}
        </Panel>

        <Panel title="System information">
          {data ? (
            <dl className={styles.kvGrid}>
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
            <Text className={styles.hint}>Loading.</Text>
          )}
        </Panel>
      </div>
    </div>
  );
}
