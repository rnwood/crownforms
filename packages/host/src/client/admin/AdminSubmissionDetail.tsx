import {
  Button,

  Text,
  Toolbar,
  ToolbarButton,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { ArrowClockwiseRegular, ArrowLeftRegular, PrintRegular } from "@fluentui/react-icons";
import type { AdminSubmissionDetailResponse } from "../../admin-types";
import { adminApi } from "../api";
import { useLoader } from "../hooks";
import { CopyButton, ErrorPanel, JsonBlock, KeyValue, LoadingPanel, PageHeader, Panel } from "../components";
import { adminHref } from "../router";
import { formatDateTime, prettyJson } from "../format";
import { DataTable, type DataTableColumn } from "./DataTable";

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return "–";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

const useStyles = makeStyles({
  back: {
    color: tokens.colorBrandForegroundLink,
    textDecoration: "none",
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    fontWeight: tokens.fontWeightSemibold,
    fontSize: tokens.fontSizeBase300,
    ":hover": { textDecoration: "underline" },
  },
  kvGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
    gap: "14px 20px",
    margin: 0,
  },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  value: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
});

export function AdminSubmissionDetail({ basePath, sessionId }: { basePath: string; sessionId: string }) {
  const styles = useStyles();
  const { data, loading, error, reload } = useLoader(
    () => adminApi<AdminSubmissionDetailResponse>(basePath, `/submissions/${encodeURIComponent(sessionId)}`),
    [basePath, sessionId],
  );

  const backLink = (
    <a className={styles.back} href={adminHref(basePath, "/submissions")}>
      <ArrowLeftRegular /> Back to submissions
    </a>
  );

  if (loading && !data) {
    return (
      <div className="cf-admin-page">
        <PageHeader title="Submission details" back={backLink} />
        <LoadingPanel label="Loading submission." />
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
  const valueColumns: DataTableColumn<[string, unknown]>[] = [
    {
      id: "key",
      header: "Field key",
      render: ([key]) => <span className={styles.mono}>{key}</span>,
    },
    {
      id: "value",
      header: "Value",
      render: ([, value]) => <span className={styles.value}>{formatCellValue(value)}</span>,
    },
  ];

  return (
    <div className="cf-admin-page">
      <PageHeader
        title={submission.reference}
        description="Stored authoritative submission payload and confirmation."
        back={backLink}
        actions={
          <Toolbar aria-label="Submission actions">
            <ToolbarButton
              icon={<PrintRegular />}
              onClick={() => {
                window.open(
                  `${basePath}/admin/api/submissions/${encodeURIComponent(sessionId)}/summary`,
                  "_blank",
                  "noopener,noreferrer",
                );
              }}
            >
              Print summary
            </ToolbarButton>
            <ToolbarButton
              onClick={() => {
                window.location.href = `${basePath}/admin/api/submissions/${encodeURIComponent(sessionId)}/pdf`;
              }}
            >
              Download PDF
            </ToolbarButton>
            <ToolbarButton icon={<ArrowClockwiseRegular />} onClick={reload} disabled={loading}>
              Refresh
            </ToolbarButton>
          </Toolbar>
        }
      />
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}

      <Panel title="Submission">
        <dl className={styles.kvGrid}>
          <KeyValue label="Reference" mono>
            {submission.reference}
          </KeyValue>
          <KeyValue label="Form">
            {formTitle ?? submission.formId} <Text className={styles.mono}>({submission.formId})</Text>
          </KeyValue>
          <KeyValue label="Form version">
            <code>{submission.formVersion}</code>
          </KeyValue>
          <KeyValue label="Submitted">{formatDateTime(submission.submittedAt)}</KeyValue>
          <KeyValue label="Session ID" mono>
            {submission.sessionId}
          </KeyValue>
          <KeyValue label="Owner" mono>
            {submission.ownerId}
          </KeyValue>
          <KeyValue label="Idempotency key" mono>
            {submission.idempotencyKey ?? "–"}
          </KeyValue>
          <KeyValue label="Payload submitted at">{formatDateTime(submission.payload.submittedAt)}</KeyValue>
        </dl>
      </Panel>

      <Panel title="Confirmation" actions={<CopyButton value={prettyJson(submission.confirmation)} label="Copy confirmation" />}>
        <JsonBlock value={submission.confirmation} label="Submission confirmation JSON" />
      </Panel>

      <Panel
        title="Submitted values"
        description={`${entries.length} value${entries.length === 1 ? "" : "s"} recorded in the authoritative payload.`}
      >
        {entries.length === 0 ? (
          <Text className={styles.muted}>No values were recorded.</Text>
        ) : (
          <DataTable
            ariaLabel="Submitted field values"
            rows={entries}
            getRowKey={([key]) => key}
            columns={valueColumns}
          />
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
