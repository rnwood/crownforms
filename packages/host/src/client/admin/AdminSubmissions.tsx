import { useState } from "react";
import {
  Field,
  Select,
  Text,
  Toolbar,
  ToolbarButton,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { ArrowClockwiseRegular, EyeRegular } from "@fluentui/react-icons";
import type { AdminFormListItem, AdminSubmissionListResponse } from "../../admin-types";
import { adminApi } from "../api";
import { useLoader } from "../hooks";
import { EmptyState, ErrorPanel, LoadingPanel, PageHeader, Pagination, Panel } from "../components";
import { Link, adminHref, navigate } from "../router";
import { formatDateTime, shortId } from "../format";
import { DataTable, type DataTableColumn } from "./DataTable";
import { RowActionsMenu } from "./GridActions";

const PAGE_SIZE = 25;

const useStyles = makeStyles({
  filters: {
    display: "flex",
    alignItems: "flex-end",
    gap: "12px",
    flexWrap: "wrap",
  },
  title: {
    color: tokens.colorBrandForegroundLink,
    fontFamily: tokens.fontFamilyMonospace,
    fontWeight: tokens.fontWeightSemibold,
    textDecoration: "none",
    ":hover": { textDecoration: "underline" },
  },
  primary: { fontWeight: tokens.fontWeightSemibold },
  subtle: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
});

export function AdminSubmissions({ basePath }: { basePath: string }) {
  const styles = useStyles();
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
  const submissionHref = (sessionId: string): string =>
    adminHref(basePath, `/submissions/${encodeURIComponent(sessionId)}`);

  const columns: DataTableColumn<AdminSubmissionListResponse["items"][number]>[] = [
    {
      id: "reference",
      header: "Reference",
      render: (submission) => (
        <>
          <Link
            className={styles.title}
            href={submissionHref(submission.sessionId)}
          >
            {submission.reference}
          </Link>
          <div className={styles.subtle}>{shortId(submission.sessionId, 14)}</div>
        </>
      ),
    },
    {
      id: "form",
      header: "Form",
      render: (submission) => (
        <>
          <div className={styles.primary}>{submission.formTitle ?? submission.formId}</div>
          <div className={styles.subtle}>
            <span className={styles.mono}>{submission.formId}</span> · version{" "}
            <code>{submission.formVersion}</code>
          </div>
        </>
      ),
    },
    { id: "submitted", header: "Submitted", render: (submission) => formatDateTime(submission.submittedAt) },
    {
      id: "owner",
      header: "Owner",
      render: (submission) => (
        <span className={styles.mono} title={submission.ownerId}>
          {shortId(submission.ownerId, 12)}
        </span>
      ),
    },
    {
      id: "idem",
      header: "Idempotency key",
      render: (submission) => <span className={styles.mono}>{submission.idempotencyKey ?? "–"}</span>,
    },
    {
      id: "actions",
      header: <span className="cf-visually-hidden">Actions</span>,
      render: (submission) => (
        <RowActionsMenu
          label={submission.reference}
          actions={[
            {
              id: "view",
              label: "View submission",
              icon: <EyeRegular />,
              onSelect: () => navigate(submissionHref(submission.sessionId)),
            },
          ]}
        />
      ),
    },
  ];

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Submissions"
        description="Completed submissions stored by the authoritative service."
        actions={
          <Toolbar aria-label="Submissions actions">
            <ToolbarButton icon={<ArrowClockwiseRegular />} onClick={reload} disabled={loading}>
              Refresh
            </ToolbarButton>
          </Toolbar>
        }
      />

      <Panel>
        <div className={styles.filters}>
          <Field label="Form">
            <Select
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
            </Select>
          </Field>
          <Text size={200} style={{ color: tokens.colorNeutralForeground3, paddingBottom: 6 }}>
            {data ? `${total} submission${total === 1 ? "" : "s"}` : "Loading…"}
          </Text>
        </div>

        {loading && !data ? <LoadingPanel label="Loading submissions." /> : null}
        {error ? <ErrorPanel message={error} onRetry={reload} /> : null}

        {data && data.items.length === 0 ? (
          <EmptyState title="No submissions found">
            {formId ? "No submissions have been stored for this form." : "Completed submissions will appear here."}
          </EmptyState>
        ) : null}

        {data && data.items.length > 0 ? (
          <>
            <DataTable
              ariaLabel="Stored submissions"
              rows={data.items}
              getRowKey={(submission) => submission.sessionId}
              columns={columns}
              onRowActivate={(submission) => navigate(submissionHref(submission.sessionId))}
            />
            <Pagination
              offset={offset}
              pageSize={PAGE_SIZE}
              total={total}
              onPrevious={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              onNext={() => setOffset(offset + PAGE_SIZE)}
            />
          </>
        ) : null}
      </Panel>
    </div>
  );
}
