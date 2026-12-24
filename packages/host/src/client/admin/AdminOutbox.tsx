import { useState } from "react";
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Badge,
  Button,
  Text,
  Toolbar,
  ToolbarButton,
  ToggleButton,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { ArrowClockwiseRegular, ArrowSyncRegular, PlayRegular } from "@fluentui/react-icons";
import type {
  AdminActionConnectorListResponse,
  AdminOutboxEventItem,
  AdminOutboxResponse,
} from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { EmptyState, ErrorPanel, JsonBlock, LoadingPanel, Notice, PageHeader, Panel, StatusBadge } from "../components";
import { adminHref, navigate, useLocation } from "../router";
import { formatDateTime, shortId } from "../format";
import { DataTable, type DataTableColumn } from "./DataTable";
import { RowActionsMenu } from "./GridActions";

const STATUS_FILTERS = ["", "pending", "processing", "delivered", "failed"] as const;

const useStyles = makeStyles({
  filters: {
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
  },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  primary: { fontWeight: tokens.fontWeightSemibold },
  subtle: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  errorText: { color: tokens.colorPaletteRedForeground1, fontSize: tokens.fontSizeBase200, overflowWrap: "anywhere" },
  accordion: { marginTop: "4px" },
});

export function AdminOutbox({ basePath }: { basePath: string }) {
  const styles = useStyles();
  const location = useLocation();
  const [status, setStatus] = useState<string>(() => new URLSearchParams(location.search).get("status") ?? "");
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const { data, loading, error, reload } = useLoader(
    () => adminApi<AdminOutboxResponse>(basePath, `/outbox${status ? `?status=${encodeURIComponent(status)}` : ""}`),
    [basePath, status],
  );
  const { data: connectorCatalog } = useLoader<AdminActionConnectorListResponse>(
    () => adminApi<AdminActionConnectorListResponse>(basePath, "/connectors").catch(() => ({ connectors: [], unmappedConnectors: [] })),
    [basePath],
  );
  const connectorName = (reference: string | undefined): string | undefined => {
    if (!reference) return undefined;
    const match = connectorCatalog?.connectors.find(
      (connector) => connector.id === reference || connector.aliases.includes(reference),
    );
    return match ? `${match.name} (${match.type})` : reference;
  };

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
  const countFor = (value: string): number =>
    value === ""
      ? totalCount
      : value === "pending"
        ? counts?.pending ?? 0
        : value === "processing"
          ? counts?.processing ?? 0
          : value === "delivered"
            ? counts?.delivered ?? 0
            : counts?.failed ?? 0;
  const labels: Record<string, string> = {
    "": "All",
    pending: "Pending",
    processing: "Processing",
    delivered: "Delivered",
    failed: "Failed",
  };

  const columns: DataTableColumn<AdminOutboxEventItem>[] = [
    {
      id: "event",
      header: "Event",
      render: (event) => (
        <>
          <code>{shortId(event.id, 12)}</code>
          <div className={styles.mono} title={event.sessionId}>
            session {shortId(event.sessionId, 12)}
          </div>
        </>
      ),
    },
    {
      id: "action",
      header: "Flow action",
      render: (event) => (
        <>
          {event.action ? (
            <>
              <div className={styles.primary}>
                {event.action.title || event.action.type || event.action.id || event.type}
              </div>
              <div className={styles.subtle}>
                {[event.action.type, event.action.id].filter(Boolean).join(" / ") || event.type}
              </div>
              <div className={styles.subtle}>
                {event.action.connector
                  ? `Connector: ${connectorName(event.action.connector)}`
                  : "No connector"}
                {event.action.trigger ? ` - Trigger: ${event.action.trigger}` : ""}
                {event.action.phase ? ` - Phase: ${event.action.phase}` : ""}
              </div>
              <div>
                <Badge appearance="outline" size="small">
                  {event.action.trigger
                    ? event.action.trigger
                    : event.action.phase === "submit"
                      ? "Submit (synchronous)"
                      : event.action.phase === "interactive"
                        ? "Interactive"
                        : "After submit"}
                </Badge>
              </div>
            </>
          ) : (
            <span className={styles.primary}>{event.type}</span>
          )}
          <Accordion collapsible className={styles.accordion}>
            <AccordionItem value="payload">
              <AccordionHeader size="small">Payload</AccordionHeader>
              <AccordionPanel>
                <JsonBlock value={event.data} label={`Outbox event ${event.id} payload`} />
              </AccordionPanel>
            </AccordionItem>
          </Accordion>
        </>
      ),
    },
    { id: "status", header: "Status", render: (event) => <StatusBadge status={event.status} /> },
    { id: "attempts", header: "Attempts", render: (event) => event.attempts },
    { id: "created", header: "Created", render: (event) => formatDateTime(event.createdAt) },
    { id: "available", header: "Available", render: (event) => formatDateTime(event.availableAt) },
    {
      id: "error",
      header: "Last error",
      render: (event) =>
        event.lastError ? (
          <span className={styles.errorText} title={event.lastError}>
            {event.lastError.length > 80 ? `${event.lastError.slice(0, 80)}…` : event.lastError}
          </span>
        ) : (
          <span className={styles.subtle}>–</span>
        ),
    },
    {
      id: "actionButton",
      header: <span className="cf-visually-hidden">Actions</span>,
      render: (event) =>
        event.status === "failed" ? (
          <RowActionsMenu
            label={`outbox event ${shortId(event.id, 12)}`}
            actions={[
              {
                id: "retry",
                label: "Retry event",
                icon: <ArrowSyncRegular />,
                onSelect: () => void retryEvent(event),
                disabled: busyAction !== null,
              },
            ]}
          />
        ) : event.deliveredAt ? (
          <span className={styles.subtle}>Delivered {formatDateTime(event.deliveredAt)}</span>
        ) : (
          <span className={styles.subtle}>–</span>
        ),
    },
  ];

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Outbox"
        description="Durable flow-action events queued with submissions and processed by the outbox worker."
        actions={
          <Toolbar aria-label="Outbox actions">
            <ToolbarButton icon={<ArrowClockwiseRegular />} onClick={reload} disabled={loading}>
              Refresh
            </ToolbarButton>
            <Button
              appearance="primary"
              icon={<PlayRegular />}
              onClick={() => void processPending()}
              disabled={busyAction !== null}
            >
              {busyAction === "process" ? "Processing…" : "Process pending now"}
            </Button>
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

      <Panel>
        <div className={styles.filters} role="group" aria-label="Filter outbox events by status">
          {STATUS_FILTERS.map((value) => (
            <ToggleButton
              key={value || "all"}
              size="small"
              appearance={status === value ? "primary" : "secondary"}
              checked={status === value}
              onClick={() => selectStatus(value)}
            >
              {labels[value]} ({countFor(value)})
            </ToggleButton>
          ))}
        </div>

        {loading && !data ? <LoadingPanel label="Loading outbox events." /> : null}
        {data && data.items.length === 0 ? (
          <EmptyState title="No outbox events">
            {status ? "No events match this status filter." : "Flow actions queued by submissions will appear here."}
          </EmptyState>
        ) : null}
        {data && data.items.length > 0 ? (
          <>
            <DataTable
              ariaLabel="Outbox events"
              rows={data.items}
              getRowKey={(event) => event.id}
              columns={columns}
              onRowActivate={(event) => {
                if (event.status === "failed") void retryEvent(event);
              }}
            />
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
              Showing {listTotal} event{listTotal === 1 ? "" : "s"}
              {data.items.length >= 100 ? " (latest 100)" : ""} · {totalCount} total recorded.
            </Text>
          </>
        ) : null}
      </Panel>
    </div>
  );
}
