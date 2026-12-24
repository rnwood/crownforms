import { useEffect, useState } from "react";
import {
  Button,
  Checkbox,
  Field,
  Input,
  Link as FluentLink,
  Select,
  Text,
  Toolbar,
  ToolbarButton,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { ArrowClockwiseRegular, ArrowDownloadRegular, PlayRegular } from "@fluentui/react-icons";
import type { AdminBackupResponse, AdminFormListItem, AdminOverview } from "../../admin-types";
import type { ExportRun, ExportSchedule } from "../../exports";

interface EmailOutboxItem {
  id: string;
  template: string;
  to: string;
  subject: string;
  status: "pending" | "processing" | "delivered" | "failed";
  attempts: number;
  nextAttemptAt: string;
  deliveredAt?: string;
  lastError?: string;
  createdAt: string;
}

interface PiiRuleDraft {
  field: string;
  strategy: "redact" | "mask" | "hash" | "remove";
  category: string;
  replacement: string;
  visibleChars: string;
  pattern: string;
  reason: string;
}

interface PiiPolicy {
  formId: string;
  rules: Array<{
    field: string;
    strategy: "redact" | "mask" | "hash" | "remove";
    category?: string;
    replacement?: string;
    visibleChars?: number;
    pattern?: string;
    reason?: string;
  }>;
  defaultStrategy: "off" | "redact" | "mask" | "hash";
  redactExports: boolean;
  scanPatterns: Array<"email" | "phone" | "postcode" | "nino" | "card">;
  createdAt: string;
  updatedAt: string;
  updatedBy?: string;
}

interface PiiPolicyReport {
  generatedAt: string;
  filters: { formId?: string; days: number; from: string; to: string };
  summary: {
    policies: number;
    globalPolicy: boolean;
    formsWithPolicy: number;
    formsWithoutPolicy: number;
    formsWithSpecificPolicy: number;
    rules: number;
    byStrategy: Record<string, number>;
    byCategory: Record<string, number>;
    scanPatterns: string[];
    submissionsInScope: number;
  };
  forms: Array<{
    formId: string;
    formTitle: string;
    policyFormId: string | null;
    specificPolicy: boolean;
    ruleCount: number;
    fields: string[];
    strategies: Record<string, number>;
    categories: string[];
    defaultStrategy: string;
    redactExports: boolean;
    scanPatterns: string[];
  }>;
  policies: Array<{
    formId: string;
    ruleCount: number;
    fields: string[];
    strategies: Record<string, number>;
    categories: Record<string, number>;
    defaultStrategy: string;
    redactExports: boolean;
    scanPatterns: string[];
    updatedAt: string;
    updatedBy?: string;
  }>;
  exports: {
    total: number;
    redacted: number;
    unredacted: number;
    failed: number;
    byAction: Record<string, number>;
    byFormat: Record<string, number>;
    lastExportAt: string | null;
    lastExportedBy: string | null;
    redactedFields: Array<{ field: string; count: number }>;
    recent: Array<{
      id: string;
      at: string;
      action: string;
      actorId?: string;
      actorEmail?: string;
      format?: string;
      redacted: boolean;
      count?: number;
      filename?: string;
    }>;
  };
  auditUsage: {
    totalEvents: number;
    byAction: Array<{ action: string; count: number }>;
    topActors: Array<{ actor: string; count: number }>;
    recent: Array<{ id: string; at: string; action: string; actor: string; target?: string; status?: number }>;
  };
}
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
  filters: {
    display: "flex",
    alignItems: "flex-end",
    gap: "12px",
    flexWrap: "wrap",
  },
  exportActions: {
    display: "flex",
    gap: "8px",
    flexWrap: "wrap",
  },
  wide: {
    gridColumn: "1 / -1",
  },
  scheduleList: {
    display: "grid",
    gap: "8px",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  scheduleItem: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    padding: "10px 12px",
  },
  scheduleMeta: {
    display: "grid",
    gap: "2px",
    minWidth: "220px",
  },
});

export function AdminMaintenance({ basePath }: { basePath: string }) {
  const styles = useStyles();
  const { data, loading, error, reload } = useLoader(
    () => adminApi<AdminOverview>(basePath, "/overview"),
    [basePath],
  );
  const { data: audit } = useLoader(
    () =>
      adminApi<{
        items: Array<{
          id: string;
          at: string;
          action: string;
          actorId?: string;
          actorEmail?: string;
          method?: string;
          path?: string;
          status?: number;
        }>;
        total: number;
      }>(basePath, "/audit?limit=25"),
    [basePath],
  );
  const { data: forms } = useLoader(
    () => adminApi<{ forms: AdminFormListItem[] }>(basePath, "/forms"),
    [basePath],
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastBackup, setLastBackup] = useState<AdminBackupResponse | null>(null);
  const [exportFormId, setExportFormId] = useState("");
  const [exportFrom, setExportFrom] = useState("");
  const [exportTo, setExportTo] = useState("");
  const [scheduleName, setScheduleName] = useState("");
  const [scheduleFormat, setScheduleFormat] = useState<"csv" | "json" | "manifest" | "zip">("csv");
  const [scheduleFrequency, setScheduleFrequency] = useState<"manual" | "daily" | "weekly" | "monthly">("manual");
  const [scheduleHour, setScheduleHour] = useState("2");
  const [policyFormId, setPolicyFormId] = useState("*");
  const [policyRules, setPolicyRules] = useState<PiiRuleDraft[]>([]);
  const [policyDefaultStrategy, setPolicyDefaultStrategy] = useState<"off" | "redact" | "mask" | "hash">("off");
  const [policyRedactExports, setPolicyRedactExports] = useState(true);
  const [policyScanPatterns, setPolicyScanPatterns] = useState<string[]>([]);

  const schedulesLoader = useLoader(
    () => adminApi<{ schedules: ExportSchedule[] }>(basePath, "/exports/schedules"),
    [basePath],
  );
  const runsLoader = useLoader(
    () => adminApi<{ runs: ExportRun[] }>(basePath, "/exports/runs?limit=15"),
    [basePath],
  );
  const emailLoader = useLoader(
    () => adminApi<{ items: EmailOutboxItem[] }>(basePath, "/email/outbox?limit=15"),
    [basePath],
  );
  const policiesLoader = useLoader(
    () => adminApi<{ policies: PiiPolicy[] }>(basePath, "/pii/policies"),
    [basePath],
  );
  const reportLoader = useLoader(
    () => adminApi<PiiPolicyReport>(basePath, "/pii/report?days=30"),
    [basePath],
  );

  useEffect(() => {
    const policy = (policiesLoader.data?.policies ?? []).find((candidate) => candidate.formId === policyFormId);
    setPolicyRules(
      (policy?.rules ?? []).map((rule) => ({
        field: rule.field,
        strategy: rule.strategy,
        category: rule.category ?? "",
        replacement: rule.replacement ?? "",
        visibleChars: rule.visibleChars !== undefined ? String(rule.visibleChars) : "",
        pattern: rule.pattern ?? "",
        reason: rule.reason ?? "",
      })),
    );
    setPolicyDefaultStrategy(policy?.defaultStrategy ?? "off");
    setPolicyRedactExports(policy?.redactExports ?? true);
    setPolicyScanPatterns(policy?.scanPatterns ?? []);
  }, [policyFormId, policiesLoader.data]);

  const exportParams = (format: "csv" | "json" | "zip" | "manifest"): URLSearchParams => {
    const params = new URLSearchParams({ format });
    if (exportFormId) params.set("formId", exportFormId);
    if (exportFrom) params.set("from", exportFrom.length === 10 ? `${exportFrom}T00:00:00.000Z` : exportFrom);
    if (exportTo) params.set("to", exportTo.length === 10 ? `${exportTo}T23:59:59.999Z` : exportTo);
    return params;
  };

  const exportUrl = (format: "csv" | "json" | "zip" | "manifest"): string =>
    `${basePath}/admin/api/submissions/export?${exportParams(format).toString()}`;

  const saveSchedule = (): Promise<void> =>
    runAction("schedule-save", async () => {
      const result = await adminApi<{ schedule: ExportSchedule }>(basePath, "/exports/schedules", {
        method: "POST",
        json: {
          name: scheduleName,
          format: scheduleFormat,
          frequency: scheduleFrequency,
          hourUtc: Number(scheduleHour),
          ...(exportFormId ? { formId: exportFormId } : {}),
          ...(exportFrom ? { from: exportFrom.length === 10 ? `${exportFrom}T00:00:00.000Z` : exportFrom } : {}),
          ...(exportTo ? { to: exportTo.length === 10 ? `${exportTo}T23:59:59.999Z` : exportTo } : {}),
        },
      });
      setScheduleName("");
      setNotice(
        result.schedule.nextRunAt
          ? `Saved "${result.schedule.name}". Next run: ${formatDateTime(result.schedule.nextRunAt)}.`
          : `Saved export filter "${result.schedule.name}".`,
      );
      schedulesLoader.reload();
    });

  const runSchedule = (schedule: ExportSchedule): Promise<void> =>
    runAction(`schedule-run-${schedule.id}`, async () => {
      const result = await adminApi<{ run: ExportRun }>(
        basePath,
        `/exports/schedules/${encodeURIComponent(schedule.id)}/run`,
        { method: "POST" },
      );
      setNotice(
        result.run.status === "success"
          ? `Exported "${schedule.name}" (${result.run.rowCount ?? 0} submission${result.run.rowCount === 1 ? "" : "s"}).`
          : `Export "${schedule.name}" failed: ${result.run.error ?? "unknown error"}`,
      );
      schedulesLoader.reload();
      runsLoader.reload();
    });

  const deleteSchedule = (schedule: ExportSchedule): Promise<void> =>
    runAction(`schedule-delete-${schedule.id}`, async () => {
      await adminApi<{ ok: boolean }>(basePath, `/exports/schedules/${encodeURIComponent(schedule.id)}`, {
        method: "DELETE",
      });
      setNotice(`Deleted saved export "${schedule.name}".`);
      schedulesLoader.reload();
      runsLoader.reload();
    });

  const retryEmail = (item: EmailOutboxItem): Promise<void> =>
    runAction(`email-retry-${item.id}`, async () => {
      await adminApi(basePath, `/email/outbox/${encodeURIComponent(item.id)}/retry`, { method: "POST" });
      setNotice(`Queued "${item.subject}" for another delivery attempt.`);
      emailLoader.reload();
    });

  const addPolicyRule = (): void => {
    setPolicyRules((rules) => [
      ...rules,
      { field: "", strategy: "redact", category: "", replacement: "", visibleChars: "", pattern: "", reason: "" },
    ]);
  };
  const updatePolicyRule = (index: number, patch: Partial<PiiRuleDraft>): void => {
    setPolicyRules((rules) => rules.map((rule, ruleIndex) => (ruleIndex === index ? { ...rule, ...patch } : rule)));
  };
  const removePolicyRule = (index: number): void => {
    setPolicyRules((rules) => rules.filter((_, ruleIndex) => ruleIndex !== index));
  };
  const toggleScanPattern = (name: string): void => {
    setPolicyScanPatterns((patterns) =>
      patterns.includes(name) ? patterns.filter((pattern) => pattern !== name) : [...patterns, name],
    );
  };
  const savePiiPolicy = (): Promise<void> =>
    runAction("pii-save", async () => {
      const rules = policyRules
        .filter((rule) => rule.field.trim() !== "")
        .map((rule) => ({
          field: rule.field.trim(),
          strategy: rule.strategy,
          ...(rule.category.trim() ? { category: rule.category.trim() } : {}),
          ...(rule.replacement.trim() ? { replacement: rule.replacement.trim() } : {}),
          ...(rule.visibleChars.trim() !== "" ? { visibleChars: Number(rule.visibleChars) } : {}),
          ...(rule.pattern.trim() ? { pattern: rule.pattern.trim() } : {}),
          ...(rule.reason.trim() ? { reason: rule.reason.trim() } : {}),
        }));
      await adminApi(basePath, `/pii/policies/${encodeURIComponent(policyFormId)}`, {
        method: "PUT",
        json: {
          rules,
          defaultStrategy: policyDefaultStrategy,
          redactExports: policyRedactExports,
          scanPatterns: policyScanPatterns,
        },
      });
      setNotice(`Saved PII policy for ${policyFormId === "*" ? "all forms" : policyFormId}.`);
      policiesLoader.reload();
      reportLoader.reload();
    });
  const deletePiiPolicy = (): Promise<void> =>
    runAction("pii-delete", async () => {
      await adminApi(basePath, `/pii/policies/${encodeURIComponent(policyFormId)}`, { method: "DELETE" });
      setNotice(`Deleted PII policy for ${policyFormId === "*" ? "all forms" : policyFormId}.`);
      policiesLoader.reload();
      reportLoader.reload();
    });
  const auditExportUrl = (format: "json" | "csv"): string =>
    `${basePath}/admin/api/audit/export?${new URLSearchParams({ format }).toString()}`;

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

  const pruneUploads = (): Promise<void> =>
    runAction("uploads", async () => {
      const result = await adminApi<{ removed: number }>(basePath, "/maintenance/prune-uploads", { method: "POST" });
      setNotice(`Removed ${result.removed} expired upload${result.removed === 1 ? "" : "s"} and quarantine record${result.removed === 1 ? "" : "s"}.`);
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

        <Panel
          title="Submission export"
          description="Download submissions or an evidence archive with form and date filters applied on the server."
        >
          <Text className={styles.body}>
            Exports are permission-checked and recorded in the audit log. CSV cells that look like spreadsheet formulas
            are neutralised. The ZIP archive contains <code>submissions.json</code>, <code>manifest.json</code> and every
            referenced upload stored in this host; missing or pruned files are listed in the manifest instead of failing
            the export.
          </Text>
          <div className={styles.filters}>
            <Field label="Form">
              <Select
                value={exportFormId}
                onChange={(event) => setExportFormId(event.target.value)}
              >
                <option value="">All forms</option>
                {(forms?.forms ?? []).map((form) => (
                  <option key={form.id} value={form.id}>
                    {form.title}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Submitted from">
              <Input type="date" value={exportFrom} onChange={(_, data) => setExportFrom(data.value)} />
            </Field>
            <Field label="Submitted to">
              <Input type="date" value={exportTo} onChange={(_, data) => setExportTo(data.value)} />
            </Field>
          </div>
          <div className={styles.exportActions}>
            <Button
              appearance="secondary"
              icon={<ArrowDownloadRegular />}
              onClick={() => {
                window.location.href = exportUrl("csv");
              }}
            >
              Export CSV
            </Button>
            <Button
              appearance="secondary"
              icon={<ArrowDownloadRegular />}
              onClick={() => {
                window.location.href = exportUrl("json");
              }}
            >
              Export JSON
            </Button>
            <Button
              appearance="primary"
              icon={<ArrowDownloadRegular />}
              onClick={() => {
                window.location.href = exportUrl("zip");
              }}
            >
              Download ZIP with files
            </Button>
            <Button
              appearance="secondary"
              icon={<ArrowDownloadRegular />}
              onClick={() => {
                window.location.href = exportUrl("manifest");
              }}
            >
              Export file manifest
            </Button>
          </div>
          {data ? <Text className={styles.hint}>{data.submissions} submitted record{data.submissions === 1 ? "" : "s"} available.</Text> : null}
        </Panel>

        <div className={styles.wide}>
          <Panel
            title="Saved exports and schedules"
            description="Save the current form/date filter as a reusable preset, or schedule recurring CSV/JSON/manifest/ZIP exports."
          >
            <Text className={styles.body}>
              Uses the form and date filters selected in Submission export above. Scheduled files are written to the host
              export directory and listed under recent export runs. Manual presets can be run on demand.
            </Text>
            <div className={styles.filters}>
              <Field label="Name">
                <Input
                  value={scheduleName}
                  placeholder="e.g. Benefits weekly CSV"
                  onChange={(_, data) => setScheduleName(data.value)}
                />
              </Field>
              <Field label="Format">
                <Select
                  value={scheduleFormat}
                  onChange={(event) =>
                    setScheduleFormat(event.target.value as "csv" | "json" | "manifest" | "zip")
                  }
                >
                  <option value="csv">CSV</option>
                  <option value="json">JSON</option>
                  <option value="manifest">File manifest</option>
                  <option value="zip">ZIP with files</option>
                </Select>
              </Field>
              <Field label="Frequency">
                <Select
                  value={scheduleFrequency}
                  onChange={(event) =>
                    setScheduleFrequency(event.target.value as "manual" | "daily" | "weekly" | "monthly")
                  }
                >
                  <option value="manual">Saved filter (manual)</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </Select>
              </Field>
              {scheduleFrequency !== "manual" ? (
                <Field label="Hour (UTC)">
                  <Input
                    type="number"
                    min={0}
                    max={23}
                    value={scheduleHour}
                    onChange={(_, data) => setScheduleHour(data.value)}
                  />
                </Field>
              ) : null}
              <Button
                appearance="primary"
                icon={<ArrowDownloadRegular />}
                onClick={() => void saveSchedule()}
                disabled={busy !== null || scheduleName.trim() === ""}
              >
                {busy === "schedule-save" ? "Saving." : "Save export"}
              </Button>
            </div>
            {schedulesLoader.error ? (
              <ErrorPanel message={schedulesLoader.error} onRetry={schedulesLoader.reload} />
            ) : null}
            {schedulesLoader.loading && !schedulesLoader.data ? (
              <LoadingPanel label="Loading saved exports." />
            ) : null}
            {schedulesLoader.data && schedulesLoader.data.schedules.length === 0 ? (
              <Text className={styles.hint}>No saved exports yet.</Text>
            ) : null}
            {schedulesLoader.data && schedulesLoader.data.schedules.length > 0 ? (
              <ul className={styles.scheduleList}>
                {schedulesLoader.data.schedules.map((schedule) => (
                  <li key={schedule.id} className={styles.scheduleItem}>
                    <div className={styles.scheduleMeta}>
                      <Text weight="semibold">{schedule.name}</Text>
                      <Text className={styles.hint}>
                        {schedule.format.toUpperCase()} |{" "}
                        {schedule.frequency === "manual"
                          ? "Saved filter"
                          : `${schedule.frequency} at ${String(schedule.hourUtc).padStart(2, "0")}:00 UTC`}{" "}
                        | {schedule.formId ?? "All forms"}
                      </Text>
                      <Text className={styles.hint}>
                        {schedule.nextRunAt
                          ? `Next run ${formatDateTime(schedule.nextRunAt)}`
                          : "No automatic schedule"}
                        {schedule.lastRunAt
                          ? ` | Last run ${formatDateTime(schedule.lastRunAt)} (${schedule.lastStatus ?? "unknown"})`
                          : ""}
                      </Text>
                    </div>
                    <div className={styles.exportActions}>
                      <Button
                        size="small"
                        appearance="secondary"
                        onClick={() => void runSchedule(schedule)}
                        disabled={busy !== null}
                      >
                        {busy === `schedule-run-${schedule.id}` ? "Running." : "Run now"}
                      </Button>
                      <Button
                        size="small"
                        appearance="subtle"
                        onClick={() => void deleteSchedule(schedule)}
                        disabled={busy !== null}
                      >
                        Delete
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
            {runsLoader.data && runsLoader.data.runs.length > 0 ? (
              <div>
                <Text weight="semibold">Recent export runs</Text>
                <ul style={{ margin: "6px 0 0", paddingLeft: 18, display: "grid", gap: 4 }}>
                  {runsLoader.data.runs.map((run) => (
                    <li key={run.id} style={{ fontSize: 12 }}>
                      <strong>{run.scheduleName}</strong> ({run.trigger}, {run.format}) - {formatDateTime(run.finishedAt)} -{" "}
                      {run.status === "success" && run.filename ? (
                        <FluentLink
                          href={`${basePath}/admin/api/exports/runs/${encodeURIComponent(run.id)}/download`}
                        >
                          {run.filename}
                        </FluentLink>
                      ) : (
                        <span>{run.error ?? "failed"}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </Panel>
        </div>

        <div className={styles.wide}>
          <Panel
            title="Automatic email outbox"
            description="Queued resume links and case notifications delivered through the configured SMTP email connector with retries."
          >
            {emailLoader.error ? (
              <ErrorPanel message={emailLoader.error} onRetry={emailLoader.reload} />
            ) : null}
            {emailLoader.loading && !emailLoader.data ? <LoadingPanel label="Loading email outbox." /> : null}
            {emailLoader.data && emailLoader.data.items.length === 0 ? (
              <Text className={styles.hint}>No automatic emails queued yet.</Text>
            ) : null}
            {emailLoader.data && emailLoader.data.items.length > 0 ? (
              <ul className={styles.scheduleList}>
                {emailLoader.data.items.map((item) => (
                  <li key={item.id} className={styles.scheduleItem}>
                    <div className={styles.scheduleMeta}>
                      <Text weight="semibold">
                        {item.subject} <span className={styles.hint}>({item.template})</span>
                      </Text>
                      <Text className={styles.hint}>
                        To {item.to} | {item.status} | attempts {item.attempts} |{" "}
                        {formatDateTime(item.deliveredAt ?? item.createdAt)}
                      </Text>
                      {item.lastError ? <Text className={styles.hint}>{item.lastError}</Text> : null}
                    </div>
                    {item.status === "failed" ? (
                      <Button
                        size="small"
                        appearance="secondary"
                        onClick={() => void retryEmail(item)}
                        disabled={busy !== null}
                      >
                        Retry
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </Panel>
        </div>

        <Panel title="Upload retention" description="Remove stored uploads and quarantined files older than the configured retention window.">
          <Text className={styles.body}>
            Rejected uploads are moved to quarantine when a security scanner is configured. Orphaned uploads expire
            according to the host upload retention setting.
          </Text>
          <div>
            <Button
              appearance="secondary"
              icon={<ArrowClockwiseRegular />}
              onClick={() => void pruneUploads()}
              disabled={busy !== null}
            >
              {busy === "uploads" ? "Pruning uploads." : "Prune expired uploads now"}
            </Button>
          </div>
        </Panel>

        <div className={styles.wide}>
          <Panel
            title="PII redaction policies"
            description="Configure per-form field rules, default strategies and free-text scan patterns applied to exports, audit exports and privacy reports."
          >
            <Text className={styles.body}>
              A form-specific policy overrides the global (<code>*</code>) policy; forms without their own policy inherit the global
              one. Field rules match a field key anywhere (<code>email</code>), a dotted path (<code>applicant.email</code>) or a glob
              (<code>contact.*</code>). Strategies: redact, mask (visible trailing characters), hash (SHA-256 prefix) and remove.
            </Text>
            <div className={styles.filters} data-testid="pii-policy-editor">
              <Field label="Policy scope">
                <Select value={policyFormId} onChange={(event) => setPolicyFormId(event.target.value)}>
                  <option value="*">All forms (global default)</option>
                  {(forms?.forms ?? []).map((form) => (
                    <option key={form.id} value={form.id}>
                      {form.title}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Default strategy for unmatched fields">
                <Select
                  value={policyDefaultStrategy}
                  onChange={(event) =>
                    setPolicyDefaultStrategy(event.target.value as "off" | "redact" | "mask" | "hash")
                  }
                >
                  <option value="off">Off (rules and scans only)</option>
                  <option value="redact">Redact</option>
                  <option value="mask">Mask</option>
                  <option value="hash">Hash</option>
                </Select>
              </Field>
              <Checkbox
                label="Redact submission exports automatically"
                checked={policyRedactExports}
                onChange={(_, data) => setPolicyRedactExports(data.checked === true)}
              />
            </div>
            <Field label="Free-text scan patterns">
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                {["email", "phone", "postcode", "nino", "card"].map((pattern) => (
                  <Checkbox
                    key={pattern}
                    label={pattern}
                    checked={policyScanPatterns.includes(pattern)}
                    onChange={() => toggleScanPattern(pattern)}
                  />
                ))}
              </div>
            </Field>
            <div>
              <Text weight="semibold">Field rules ({policyRules.length})</Text>
              {policyRules.length === 0 ? (
                <Text className={styles.hint}>No field rules for this policy yet.</Text>
              ) : (
                <div className={styles.scheduleList}>
                  {policyRules.map((rule, index) => (
                    <div
                      key={index}
                      className={styles.scheduleItem}
                      role="group"
                      aria-label={`PII rule ${index + 1}`}
                    >
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                          gap: "8px",
                          width: "100%",
                        }}
                      >
                        <Field label={`Rule ${index + 1} field`}>
                          <Input
                            value={rule.field}
                            placeholder="email or applicant.email"
                            onChange={(_, data) => updatePolicyRule(index, { field: data.value })}
                          />
                        </Field>
                        <Field label={`Rule ${index + 1} strategy`}>
                          <Select
                            value={rule.strategy}
                            onChange={(event) =>
                              updatePolicyRule(index, {
                                strategy: event.target.value as PiiRuleDraft["strategy"],
                              })
                            }
                          >
                            <option value="redact">Redact</option>
                            <option value="mask">Mask</option>
                            <option value="hash">Hash</option>
                            <option value="remove">Remove</option>
                          </Select>
                        </Field>
                        <Field label={`Rule ${index + 1} category`}>
                          <Input
                            value={rule.category}
                            placeholder="contact or special_category"
                            onChange={(_, data) => updatePolicyRule(index, { category: data.value })}
                          />
                        </Field>
                        <Field label={`Rule ${index + 1} replacement`}>
                          <Input
                            value={rule.replacement}
                            placeholder="[REDACTED]"
                            onChange={(_, data) => updatePolicyRule(index, { replacement: data.value })}
                          />
                        </Field>
                        <Field label={`Rule ${index + 1} visible chars`}>
                          <Input
                            type="number"
                            min={0}
                            max={64}
                            value={rule.visibleChars}
                            placeholder="4"
                            onChange={(_, data) => updatePolicyRule(index, { visibleChars: data.value })}
                          />
                        </Field>
                        <Field label={`Rule ${index + 1} pattern`}>
                          <Input
                            value={rule.pattern}
                            placeholder="Optional regex within string values"
                            onChange={(_, data) => updatePolicyRule(index, { pattern: data.value })}
                          />
                        </Field>
                        <Field label={`Rule ${index + 1} reason`}>
                          <Input
                            value={rule.reason}
                            onChange={(_, data) => updatePolicyRule(index, { reason: data.value })}
                          />
                        </Field>
                      </div>
                      <Button
                        size="small"
                        appearance="subtle"
                        onClick={() => removePolicyRule(index)}
                        disabled={busy !== null}
                      >
                        Remove rule
                      </Button>
                    </div>
                  ))}
                </div>
              )}
              <div className={styles.exportActions}>
                <Button appearance="secondary" onClick={addPolicyRule} disabled={busy !== null}>
                  Add rule
                </Button>
                <Button appearance="primary" onClick={() => void savePiiPolicy()} disabled={busy !== null}>
                  {busy === "pii-save" ? "Saving." : "Save PII policy"}
                </Button>
                <Button
                  appearance="secondary"
                  onClick={() => void deletePiiPolicy()}
                  disabled={
                    busy !== null ||
                    !(policiesLoader.data?.policies ?? []).some((policy) => policy.formId === policyFormId)
                  }
                >
                  {busy === "pii-delete" ? "Deleting." : "Delete policy"}
                </Button>
              </div>
            </div>
            {policiesLoader.error ? (
              <ErrorPanel message={policiesLoader.error} onRetry={policiesLoader.reload} />
            ) : null}
          </Panel>
        </div>

        <div className={styles.wide}>
          <Panel
            title="Audit export and privacy report"
            description="Download structured audit JSON/CSV (global PII policy applied) and review policy coverage, export redaction and audit usage."
          >
            <div className={styles.exportActions}>
              <Button
                appearance="secondary"
                icon={<ArrowDownloadRegular />}
                onClick={() => {
                  window.location.href = auditExportUrl("json");
                }}
              >
                Export audit JSON
              </Button>
              <Button
                appearance="secondary"
                icon={<ArrowDownloadRegular />}
                onClick={() => {
                  window.location.href = auditExportUrl("csv");
                }}
              >
                Export audit CSV
              </Button>
            </div>
            {reportLoader.error ? <ErrorPanel message={reportLoader.error} onRetry={reportLoader.reload} /> : null}
            {reportLoader.loading && !reportLoader.data ? <LoadingPanel label="Loading privacy report." /> : null}
            {reportLoader.data ? (
              <div data-testid="privacy-report" style={{ display: "grid", gap: "12px" }}>
                <dl className={styles.kvGrid}>
                  <KeyValue label="Policies">{reportLoader.data.summary.policies}</KeyValue>
                  <KeyValue label="Forms with policy">{reportLoader.data.summary.formsWithPolicy}</KeyValue>
                  <KeyValue label="Forms without policy">{reportLoader.data.summary.formsWithoutPolicy}</KeyValue>
                  <KeyValue label="Rules">{reportLoader.data.summary.rules}</KeyValue>
                  <KeyValue label="Submissions in scope">{reportLoader.data.summary.submissionsInScope}</KeyValue>
                  <KeyValue label="Redacted exports">{reportLoader.data.exports.redacted}</KeyValue>
                  <KeyValue label="Unredacted exports">{reportLoader.data.exports.unredacted}</KeyValue>
                  <KeyValue label="Failed exports">{reportLoader.data.exports.failed}</KeyValue>
                  <KeyValue label="Last export">
                    {reportLoader.data.exports.lastExportAt
                      ? formatDateTime(reportLoader.data.exports.lastExportAt)
                      : "—"}
                  </KeyValue>
                </dl>
                <div>
                  <Text weight="semibold">Policy coverage by form</Text>
                  {reportLoader.data.forms.length === 0 ? (
                    <Text className={styles.hint}>No forms in this report.</Text>
                  ) : (
                    <table
                      style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}
                      aria-label="PII policy coverage by form"
                    >
                      <thead>
                        <tr>
                          <th align="left">Form</th>
                          <th align="left">Effective policy</th>
                          <th align="left">Rules / fields</th>
                          <th align="left">Default</th>
                          <th align="left">Export redaction</th>
                        </tr>
                      </thead>
                      <tbody>
                        {reportLoader.data.forms.map((form) => (
                          <tr key={form.formId}>
                            <td>{form.formTitle}</td>
                            <td>{form.policyFormId === "*" ? "Global (*)" : form.policyFormId ?? "None"}</td>
                            <td>{form.ruleCount > 0 ? `${form.ruleCount}: ${form.fields.join(", ")}` : "—"}</td>
                            <td>{form.defaultStrategy}</td>
                            <td>{form.redactExports ? "Enabled" : "Off"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
                <div>
                  <Text weight="semibold">Recent export redaction audit</Text>
                  {reportLoader.data.exports.recent.length === 0 ? (
                    <Text className={styles.hint}>No exports audited in this period.</Text>
                  ) : (
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18, display: "grid", gap: 4 }}>
                      {reportLoader.data.exports.recent.slice(0, 8).map((entry) => (
                        <li key={entry.id} style={{ fontSize: 12 }}>
                          <strong>{entry.action}</strong> {entry.format ? `(${entry.format})` : ""} -{" "}
                          {entry.redacted ? "redacted" : "not redacted"} - {entry.actorEmail ?? entry.actorId ?? "system"} -{" "}
                          {formatDateTime(entry.at)}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div>
                  <Text weight="semibold">Audit usage by action</Text>
                  <ul style={{ margin: "6px 0 0", paddingLeft: 18, display: "grid", gap: 2 }}>
                    {reportLoader.data.auditUsage.byAction.slice(0, 8).map((item) => (
                      <li key={item.action} style={{ fontSize: 12 }}>
                        {item.action}: {item.count}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : null}
          </Panel>
        </div>

        <Panel title="Recent audit events" description="Administrative changes, exports and sign-in activity.">
          {audit && audit.items.length > 0 ? (
            <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
              {audit.items.slice(0, 10).map((entry) => (
                <li key={entry.id} style={{ fontSize: 12 }}>
                  <strong>{entry.action}</strong> {entry.method ?? ""} {entry.path ?? ""}{" "}
                  {entry.status !== undefined ? `(${entry.status})` : ""}
                  {entry.actorEmail || entry.actorId ? ` - ${entry.actorEmail ?? entry.actorId}` : ""}
                  {" - "}
                  {formatDateTime(entry.at)}
                </li>
              ))}
            </ul>
          ) : (
            <Text className={styles.hint}>No audit events recorded yet.</Text>
          )}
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
