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
import { ArrowClockwiseRegular } from "@fluentui/react-icons";
import type { AdminSessionListResponse } from "../../admin-types";
import { adminApi } from "../api";
import { useLoader } from "../hooks";
import { EmptyState, ErrorPanel, LoadingPanel, PageHeader, Pagination, Panel, StatusBadge } from "../components";
import { adminHref, navigate, useLocation } from "../router";
import { formatDateTime, shortId } from "../format";
import { DataTable, type DataTableColumn } from "./DataTable";

const PAGE_SIZE = 25;

const useStyles = makeStyles({
  filters: {
    display: "flex",
    alignItems: "flex-end",
    gap: "12px",
    flexWrap: "wrap",
  },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  primary: { fontWeight: tokens.fontWeightSemibold },
  subtle: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
});

export function AdminSessions({ basePath }: { basePath: string }) {
  const styles = useStyles();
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

  const selectStatus = (next: string): void => {
    setStatus(next);
    setOffset(0);
    navigate(adminHref(basePath, `/sessions${next ? `?status=${encodeURIComponent(next)}` : ""}`), { replace: true });
  };

  const columns: DataTableColumn<AdminSessionListResponse["items"][number]>[] = [
    {
      id: "session",
      header: "Session",
      render: (session) => (
        <span className={styles.mono} title={session.id}>
          {shortId(session.id, 14)}
        </span>
      ),
    },
    {
      id: "form",
      header: "Form",
      render: (session) => (
        <>
          <div className={styles.primary}>{session.formTitle ?? session.formId}</div>
          <div className={styles.subtle}>
            <span className={styles.mono}>{session.formId}</span> · version <code>{session.formVersion}</code>
          </div>
        </>
      ),
    },
    { id: "status", header: "Status", render: (session) => <StatusBadge status={session.status} /> },
    { id: "revision", header: "Rev / phase", render: (session) => `rev ${session.revision} · ${session.phase}` },
    {
      id: "owner",
      header: "Owner",
      render: (session) => (
        <span className={styles.mono} title={session.ownerId}>
          {shortId(session.ownerId, 12)}
        </span>
      ),
    },
    { id: "created", header: "Created", render: (session) => formatDateTime(session.createdAt) },
    {
      id: "updated",
      header: "Updated",
      render: (session) => (
        <>
          <div>{formatDateTime(session.updatedAt)}</div>
          {session.submittedAt ? (
            <div className={styles.subtle}>Submitted {formatDateTime(session.submittedAt)}</div>
          ) : null}
        </>
      ),
    },
  ];

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Sessions"
        description="Authoritative form sessions pinned to a form version. Retention cleanup removes old draft sessions."
        actions={
          <Toolbar aria-label="Sessions actions">
            <ToolbarButton icon={<ArrowClockwiseRegular />} onClick={reload} disabled={loading}>
              Refresh
            </ToolbarButton>
          </Toolbar>
        }
      />
      <Panel>
        <div className={styles.filters}>
          <Field label="Status">
            <Select value={status} onChange={(event) => selectStatus(event.target.value)}>
              <option value="">All statuses</option>
              <option value="draft">Draft</option>
              <option value="submitted">Submitted</option>
            </Select>
          </Field>
          <Text size={200} style={{ color: tokens.colorNeutralForeground3, paddingBottom: 6 }}>
            {data ? `${total} session${total === 1 ? "" : "s"}` : "Loading…"}
          </Text>
        </div>

        {loading && !data ? <LoadingPanel label="Loading sessions." /> : null}
        {error ? <ErrorPanel message={error} onRetry={reload} /> : null}
        {data && data.items.length === 0 ? (
          <EmptyState title="No sessions found">
            {status ? "No sessions match this status filter." : "New form sessions will appear here."}
          </EmptyState>
        ) : null}
        {data && data.items.length > 0 ? (
          <>
            <DataTable
              ariaLabel="Form sessions"
              rows={data.items}
              getRowKey={(session) => session.id}
              columns={columns}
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
