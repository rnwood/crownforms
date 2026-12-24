import { useState } from "react";
import {
  Button,
  Checkbox,
  Field,
  Input,
  Text,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { EmptyState, ErrorPanel, LoadingPanel, Notice, PageHeader, Panel } from "../components";
import { formatDateTime } from "../format";

const EVENT_OPTIONS = [
  "submission.created",
  "case.created",
  "case.updated",
  "case.assigned",
  "case.escalated",
  "export.run",
] as const;

interface EventSubscription {
  id: string;
  name: string;
  url: string;
  events: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  secretSet: boolean;
  lastSuccessAt?: string;
  lastFailureAt?: string;
}

interface EventDelivery {
  id: string;
  subscriptionId: string;
  eventId: string;
  eventType: string;
  status: "pending" | "processing" | "delivered" | "failed";
  attempts: number;
  nextAttemptAt: string;
  deliveredAt?: string;
  responseStatus?: number;
  lastError?: string;
  createdAt: string;
}

const useStyles = makeStyles({
  stack: { display: "grid", gap: "12px" },
  row: { display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "flex-end" },
  checks: { display: "flex", flexWrap: "wrap", gap: "10px" },
  list: { display: "grid", gap: "8px", margin: 0, padding: 0, listStyle: "none" },
  item: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "10px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    padding: "10px 12px",
  },
  meta: { display: "grid", gap: "2px", minWidth: "240px" },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  code: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    backgroundColor: tokens.colorNeutralBackground3,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    padding: "8px 10px",
    overflowWrap: "anywhere",
  },
  actions: { display: "flex", gap: "6px", flexWrap: "wrap" },
});

export function AdminEvents({ basePath }: { basePath: string }) {
  const styles = useStyles();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [allEvents, setAllEvents] = useState(true);
  const [selectedEvents, setSelectedEvents] = useState<string[]>([]);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [selectedDeliveries, setSelectedDeliveries] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const subscriptionsLoader = useLoader(
    () => adminApi<{ subscriptions: EventSubscription[] }>(basePath, "/events/subscriptions"),
    [basePath],
  );
  const deliveriesLoader = useLoader(
    () => adminApi<{ deliveries: EventDelivery[] }>(basePath, "/events/deliveries?limit=50"),
    [basePath],
  );

  const run = async (key: string, action: () => Promise<void>, success: string): Promise<void> => {
    if (busy) return;
    setBusy(key);
    setNotice(null);
    setActionError(null);
    try {
      await action();
      if (success) setNotice(success);
      subscriptionsLoader.reload();
      deliveriesLoader.reload();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    } finally {
      setBusy(null);
    }
  };

  const createSubscription = (): Promise<void> =>
    run(
      "create",
      async () => {
        const result = await adminApi<{ subscription: EventSubscription; secret?: string }>(
          basePath,
          "/events/subscriptions",
          {
            method: "POST",
            json: {
              name: name.trim(),
              url: url.trim(),
              events: allEvents ? ["*"] : selectedEvents,
            },
          },
        );
        setName("");
        setUrl("");
        setAllEvents(true);
        setSelectedEvents([]);
        setCreatedSecret(result.secret ?? null);
      },
      "Event subscription created.",
    );

  const toggleSubscription = (subscription: EventSubscription): Promise<void> =>
    run(
      `toggle-${subscription.id}`,
      async () => {
        await adminApi(basePath, `/events/subscriptions/${encodeURIComponent(subscription.id)}`, {
          method: "PATCH",
          json: { enabled: !subscription.enabled },
        });
      },
      subscription.enabled ? "Subscription disabled." : "Subscription enabled.",
    );

  const deleteSubscription = (subscription: EventSubscription): Promise<void> =>
    run(
      `delete-${subscription.id}`,
      async () => {
        await adminApi(basePath, `/events/subscriptions/${encodeURIComponent(subscription.id)}`, {
          method: "DELETE",
        });
      },
      "Subscription deleted.",
    );

  const retryDelivery = (delivery: EventDelivery): Promise<void> =>
    run(
      `retry-${delivery.id}`,
      async () => {
        await adminApi(basePath, `/events/deliveries/${encodeURIComponent(delivery.id)}/retry`, {
          method: "POST",
        });
        setSelectedDeliveries((current) => current.filter((id) => id !== delivery.id));
      },
      "Delivery queued for retry.",
    );

  const bulkRetryDeliveries = (ids?: string[]): Promise<void> =>
    run(
      ids ? "bulk-retry-selected" : "bulk-retry-all",
      async () => {
        const result = await adminApi<{ retried: number; skipped: number }>(basePath, "/events/deliveries/bulk-retry", {
          method: "POST",
          json: ids ? { ids } : {},
        });
        setSelectedDeliveries([]);
        setNotice(
          `Queued ${result.retried} failed deliver${result.retried === 1 ? "y" : "ies"} for retry` +
            (result.skipped > 0 ? ` (${result.skipped} skipped).` : "."),
        );
      },
      "",
    );

  const bulkDeleteDeliveries = (ids?: string[]): Promise<void> =>
    run(
      ids ? "bulk-delete-selected" : "bulk-delete-all",
      async () => {
        const result = await adminApi<{ deleted: number }>(basePath, "/events/deliveries/bulk-delete", {
          method: "POST",
          json: ids ? { ids } : { status: "failed" },
        });
        setSelectedDeliveries([]);
        setNotice(`Deleted ${result.deleted} failed deliver${result.deleted === 1 ? "y" : "ies"}.`);
      },
      "",
    );

  const subscriptions = subscriptionsLoader.data?.subscriptions ?? [];
  const deliveries = deliveriesLoader.data?.deliveries ?? [];
  const failedDeliveries = deliveries.filter((delivery) => delivery.status === "failed");
  const selectedFailedCount = failedDeliveries.filter((delivery) => selectedDeliveries.includes(delivery.id)).length;
  const eventNames = new Map(subscriptions.map((item) => [item.id, item.name]));

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Event subscriptions"
        description="Deliver signed webhook events for submissions, cases and scheduled exports with retries and delivery history."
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
      {createdSecret ? (
        <Notice intent="success" onDismiss={() => setCreatedSecret(null)}>
          <Text>
            Copy this secret now; it is shown once. Verify requests using the X-CrownForms-Timestamp and
            X-CrownForms-Signature headers (HMAC-SHA256 over timestamp.body).
          </Text>
          <code className={styles.code}>{createdSecret}</code>
        </Notice>
      ) : null}

      <div className={styles.stack}>
        <Panel
          title="Add subscription"
          description="Target URLs must be public http(s) endpoints. Secrets are write-only and never returned by list endpoints."
        >
          <div className={styles.stack}>
            <div className={styles.row}>
              <Field label="Name">
                <Input
                  value={name}
                  onChange={(_, data) => setName(data.value)}
                  placeholder="e.g. Case management webhook"
                />
              </Field>
              <Field label="Endpoint URL">
                <Input
                  value={url}
                  onChange={(_, data) => setUrl(data.value)}
                  placeholder="https://example.gov.uk/hooks/crownforms"
                  style={{ minWidth: 320 }}
                />
              </Field>
            </div>
            <Field label="Events">
              <div className={styles.checks}>
                <Checkbox
                  label="All events (*)"
                  checked={allEvents}
                  onChange={(_, data) => setAllEvents(Boolean(data.checked))}
                />
                {EVENT_OPTIONS.map((event) => (
                  <Checkbox
                    key={event}
                    label={event}
                    disabled={allEvents}
                    checked={selectedEvents.includes(event)}
                    onChange={(_, data) => {
                      const checked = Boolean(data.checked);
                      setSelectedEvents((current) =>
                        checked ? [...new Set([...current, event])] : current.filter((item) => item !== event),
                      );
                    }}
                  />
                ))}
              </div>
            </Field>
            <div>
              <Button
                appearance="primary"
                onClick={() => void createSubscription()}
                disabled={
                  busy !== null ||
                  name.trim() === "" ||
                  url.trim() === "" ||
                  (!allEvents && selectedEvents.length === 0)
                }
              >
                {busy === "create" ? "Creating." : "Create subscription"}
              </Button>
            </div>
          </div>
        </Panel>

        <Panel title="Subscriptions" description={`${subscriptions.length} configured endpoint${subscriptions.length === 1 ? "" : "s"}.`}>
          {subscriptionsLoader.loading && !subscriptionsLoader.data ? (
            <LoadingPanel label="Loading subscriptions." />
          ) : null}
          {subscriptionsLoader.error ? (
            <ErrorPanel message={subscriptionsLoader.error} onRetry={subscriptionsLoader.reload} />
          ) : null}
          {subscriptionsLoader.data && subscriptions.length === 0 ? (
            <EmptyState title="No event subscriptions yet">
              Create a subscription to receive signed webhook events.
            </EmptyState>
          ) : null}
          {subscriptions.length > 0 ? (
            <ul className={styles.list}>
              {subscriptions.map((subscription) => (
                <li key={subscription.id} className={styles.item}>
                  <div className={styles.meta}>
                    <Text weight="semibold">{subscription.name}</Text>
                    <Text className={styles.muted}>{subscription.url}</Text>
                    <Text className={styles.muted}>
                      {subscription.events.join(", ")} | {subscription.enabled ? "Enabled" : "Disabled"} | secret{" "}
                      {subscription.secretSet ? "set" : "missing"}
                    </Text>
                    <Text className={styles.muted}>
                      {subscription.lastSuccessAt
                        ? `Last success ${formatDateTime(subscription.lastSuccessAt)}`
                        : "No successful delivery yet"}
                      {subscription.lastFailureAt
                        ? ` | Last failure ${formatDateTime(subscription.lastFailureAt)}`
                        : ""}
                    </Text>
                  </div>
                  <div className={styles.actions}>
                    <Button
                      size="small"
                      appearance="secondary"
                      onClick={() => void toggleSubscription(subscription)}
                      disabled={busy !== null}
                    >
                      {subscription.enabled ? "Disable" : "Enable"}
                    </Button>
                    <Button
                      size="small"
                      appearance="subtle"
                      onClick={() => void deleteSubscription(subscription)}
                      disabled={busy !== null}
                    >
                      Delete
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </Panel>

        <Panel title="Recent deliveries" description="Failed deliveries retry with exponential backoff until the attempt limit.">
          {deliveriesLoader.loading && !deliveriesLoader.data ? (
            <LoadingPanel label="Loading deliveries." />
          ) : null}
          {deliveriesLoader.error ? (
            <ErrorPanel message={deliveriesLoader.error} onRetry={deliveriesLoader.reload} />
          ) : null}
          {failedDeliveries.length > 0 ? (
            <div className={styles.actions} style={{ marginBottom: 10 }}>
              <Checkbox
                label={`Select all failed (${failedDeliveries.length})`}
                checked={selectedFailedCount === failedDeliveries.length}
                onChange={(_, data) =>
                  setSelectedDeliveries(data.checked ? failedDeliveries.map((delivery) => delivery.id) : [])
                }
              />
              <Button
                size="small"
                appearance="secondary"
                onClick={() => void bulkRetryDeliveries(selectedDeliveries.filter((id) => failedDeliveries.some((delivery) => delivery.id === id)))}
                disabled={busy !== null || selectedFailedCount === 0}
              >
                Retry selected ({selectedFailedCount})
              </Button>
              <Button
                size="small"
                appearance="secondary"
                onClick={() => void bulkRetryDeliveries()}
                disabled={busy !== null}
              >
                Retry all failed
              </Button>
              <Button
                size="small"
                appearance="subtle"
                onClick={() => void bulkDeleteDeliveries(selectedDeliveries.filter((id) => failedDeliveries.some((delivery) => delivery.id === id)))}
                disabled={busy !== null || selectedFailedCount === 0}
              >
                Delete selected ({selectedFailedCount})
              </Button>
            </div>
          ) : null}
          {deliveriesLoader.data && deliveries.length === 0 ? (
            <Text className={styles.muted}>No webhook deliveries queued yet.</Text>
          ) : null}
          {deliveries.length > 0 ? (
            <ul className={styles.list}>
              {deliveries.map((delivery) => (
                <li key={delivery.id} className={styles.item}>
                  <div className={styles.meta}>
                    {delivery.status === "failed" ? (
                      <Checkbox
                        label={`Select failed delivery ${delivery.eventType} created ${formatDateTime(delivery.createdAt)}`}
                        checked={selectedDeliveries.includes(delivery.id)}
                        onChange={(_, data) =>
                          setSelectedDeliveries((current) =>
                            data.checked
                              ? [...new Set([...current, delivery.id])]
                              : current.filter((id) => id !== delivery.id),
                          )
                        }
                      />
                    ) : null}
                    <Text weight="semibold">
                      {delivery.eventType} - {delivery.status}
                    </Text>
                    <Text className={styles.muted}>
                      {eventNames.get(delivery.subscriptionId) ?? delivery.subscriptionId} | attempts{" "}
                      {delivery.attempts} | created {formatDateTime(delivery.createdAt)}
                      {delivery.deliveredAt ? ` | delivered ${formatDateTime(delivery.deliveredAt)}` : ""}
                    </Text>
                    {delivery.lastError ? (
                      <Text className={styles.muted}>
                        {delivery.responseStatus ? `HTTP ${delivery.responseStatus}: ` : ""}
                        {delivery.lastError}
                      </Text>
                    ) : null}
                  </div>
                  {delivery.status === "failed" ? (
                    <Button
                      size="small"
                      appearance="secondary"
                      onClick={() => void retryDelivery(delivery)}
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
    </div>
  );
}
