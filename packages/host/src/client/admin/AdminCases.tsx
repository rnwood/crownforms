import { useState } from "react";
import {
  Button,
  Checkbox,
  Field,
  Input,
  Select,
  Text,
  Textarea,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  CASE_PRIORITIES,
  CASE_STATUSES,
  caseStatusLabel,
  type CaseEventRecord,
  type CasePriority,
  type CaseRecord,
  type CaseStatus,
  type CaseTaskRecord,
} from "@crownforms/core";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { EmptyState, ErrorPanel, LoadingPanel, Notice, PageHeader, Panel } from "../components";
import { formatDateTime } from "../format";

type CaseListItem = CaseRecord & { statusLabel?: string };

interface CaseListResponse {
  items: CaseListItem[];
  total: number;
}

interface CaseDetailResponse {
  case: CaseListItem;
  events: CaseEventRecord[];
  tasks: CaseTaskRecord[];
  escalations?: Array<{
    caseId: string;
    stepId: string;
    appliedAt: string;
    note?: string;
    details?: Record<string, unknown>;
  }>;
}

const useStyles = makeStyles({
  layout: {
    display: "grid",
    gridTemplateColumns: "minmax(260px, 1fr) minmax(360px, 2fr)",
    gap: "16px",
    alignItems: "start",
    "@media (max-width: 960px)": { gridTemplateColumns: "1fr" },
  },
  list: {
    display: "grid",
    gap: "8px",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  listButton: {
    width: "100%",
    textAlign: "left",
    justifyContent: "flex-start",
    height: "auto",
    padding: "10px 12px",
  },
  selectedButton: {
    border: `2px solid ${tokens.colorBrandStroke1}`,
  },
  meta: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
  },
  stack: { display: "grid", gap: "12px" },
  row: { display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "flex-end" },
  timeline: { margin: 0, paddingLeft: "18px", display: "grid", gap: "6px" },
  task: {
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    alignItems: "center",
    justifyContent: "space-between",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    padding: "8px 10px",
  },
});

function toLocalDateTimeInput(iso?: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}

function fromLocalDateTimeInput(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function AdminCases({ basePath }: { basePath: string }) {
  const styles = useStyles();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [queueFilter, setQueueFilter] = useState("");
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [status, setStatus] = useState<CaseStatus>("received");
  const [priority, setPriority] = useState<CasePriority>("normal");
  const [queue, setQueue] = useState("");
  const [assignedTo, setAssignedTo] = useState("");
  const [slaDueAt, setSlaDueAt] = useState("");
  const [publicMessage, setPublicMessage] = useState("");
  const [internalNote, setInternalNote] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [taskAssignee, setTaskAssignee] = useState("");
  const [taskDue, setTaskDue] = useState("");

  const listQuery = new URLSearchParams({ limit: "100" });
  if (queueFilter.trim()) listQuery.set("queue", queueFilter.trim());
  if (assigneeFilter.trim()) listQuery.set("assignedTo", assigneeFilter.trim());
  if (priorityFilter) listQuery.set("priority", priorityFilter);
  if (overdueOnly) listQuery.set("overdue", "true");
  const listLoader = useLoader(
    () => adminApi<CaseListResponse>(basePath, `/cases?${listQuery.toString()}`),
    [basePath, queueFilter, assigneeFilter, priorityFilter, overdueOnly],
  );
  const detailLoader = useLoader(
    () =>
      selectedId
        ? adminApi<CaseDetailResponse>(basePath, `/cases/${encodeURIComponent(selectedId)}`)
        : Promise.resolve(null),
    [basePath, selectedId],
  );
  const detail = detailLoader.data ?? null;

  const selectCase = (item: CaseListItem): void => {
    setSelectedId(item.id);
    setStatus(item.status);
    setPriority(item.priority ?? "normal");
    setQueue(item.queue ?? "");
    setAssignedTo(item.assignedTo ?? "");
    setSlaDueAt(toLocalDateTimeInput(item.slaDueAt));
    setPublicMessage("");
    setInternalNote("");
    setTaskTitle("");
    setTaskAssignee("");
    setTaskDue("");
    setNotice(null);
    setActionError(null);
  };

  const run = async (key: string, action: () => Promise<void>, success: string): Promise<void> => {
    if (busy) return;
    setBusy(key);
    setNotice(null);
    setActionError(null);
    try {
      await action();
      setNotice(success);
      listLoader.reload();
      detailLoader.reload();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    } finally {
      setBusy(null);
    }
  };

  const saveUpdate = (): Promise<void> =>
    run(
      "case-update",
      async () => {
        if (!detail) return;
        await adminApi<CaseDetailResponse>(basePath, `/cases/${encodeURIComponent(detail.case.id)}`, {
          method: "PATCH",
          json: {
            status,
            priority,
            queue: queue.trim() || null,
            assignedTo: assignedTo.trim() || null,
            slaDueAt: fromLocalDateTimeInput(slaDueAt),
            ...(publicMessage.trim() ? { publicMessage: publicMessage.trim() } : {}),
            ...(internalNote.trim() ? { internalNote: internalNote.trim() } : {}),
          },
        });
        setPublicMessage("");
        setInternalNote("");
      },
      "Case updated and the public timeline refreshed.",
    );

  const addTask = (): Promise<void> =>
    run(
      "task-add",
      async () => {
        if (!detail) return;
        await adminApi<{ task: CaseTaskRecord }>(
          basePath,
          `/cases/${encodeURIComponent(detail.case.id)}/tasks`,
          {
            method: "POST",
            json: {
              title: taskTitle.trim(),
              ...(taskAssignee.trim() ? { assignedTo: taskAssignee.trim() } : {}),
              ...(taskDue ? { dueAt: taskDue } : {}),
            },
          },
        );
        setTaskTitle("");
        setTaskAssignee("");
        setTaskDue("");
      },
      "Task added.",
    );

  const toggleTask = (task: CaseTaskRecord): Promise<void> =>
    run(
      `task-${task.id}`,
      async () => {
        if (!detail) return;
        await adminApi<{ task: CaseTaskRecord }>(
          basePath,
          `/cases/${encodeURIComponent(detail.case.id)}/tasks/${encodeURIComponent(task.id)}`,
          { method: "PATCH", json: { status: task.status === "done" ? "open" : "done" } },
        );
      },
      task.status === "done" ? "Task reopened." : "Task marked done.",
    );

  const items = listLoader.data?.items ?? [];
  const openTasks = detail?.tasks.filter((task) => task.status === "open" || task.status === "in_progress").length ?? 0;

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Cases"
        description="Track submitted cases, publish status updates to applicants and manage internal follow-up tasks."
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
      <div className={styles.layout}>
        <Panel title="Case queue" description="Newest submissions first. Select a case to inspect it.">
          <div className={styles.stack}>
            <div className={styles.row}>
              <Field label="Queue">
                <Input
                  value={queueFilter}
                  onChange={(_, data) => setQueueFilter(data.value)}
                  placeholder="Filter queue"
                  style={{ width: 140 }}
                />
              </Field>
              <Field label="Assigned to">
                <Input
                  value={assigneeFilter}
                  onChange={(_, data) => setAssigneeFilter(data.value)}
                  placeholder="Filter assignee"
                  style={{ width: 170 }}
                />
              </Field>
              <Field label="Priority">
                <Select value={priorityFilter} onChange={(event) => setPriorityFilter(event.target.value)}>
                  <option value="">Any</option>
                  {CASE_PRIORITIES.map((option) => (
                    <option key={option} value={option}>
                      {option.charAt(0).toUpperCase() + option.slice(1)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Checkbox
                label="SLA overdue"
                checked={overdueOnly}
                onChange={(_, data) => setOverdueOnly(Boolean(data.checked))}
              />
            </div>
            {listLoader.loading && !listLoader.data ? <LoadingPanel label="Loading cases." /> : null}
            {listLoader.error ? <ErrorPanel message={listLoader.error} onRetry={listLoader.reload} /> : null}
            {listLoader.data && items.length === 0 ? (
              <EmptyState title="No cases yet">Submitted cases will appear here.</EmptyState>
            ) : null}
            {items.length > 0 ? (
              <ul className={styles.list}>
                {items.map((item) => (
                  <li key={item.id}>
                    <Button
                      appearance={selectedId === item.id ? "primary" : "secondary"}
                      className={`${styles.listButton} ${selectedId === item.id ? styles.selectedButton : ""}`}
                      onClick={() => selectCase(item)}
                    >
                      <span className={styles.stack}>
                        <strong>{item.reference}</strong>
                        <span>{item.formTitle ?? item.formId}</span>
                        <span className={styles.meta}>
                          {caseStatusLabel(item.status)} | {item.priority ?? "normal"}
                          {item.queue ? ` | ${item.queue}` : ""}
                          {item.assignedTo ? ` | ${item.assignedTo}` : ""} | {formatDateTime(item.updatedAt)}
                          {item.slaDueAt ? ` | SLA ${formatDateTime(item.slaDueAt)}` : ""}
                          {item.escalatedAt ? " | ESCALATED" : ""}
                        </span>
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </Panel>

        {!selectedId ? (
          <Panel title="Case detail">
            <Text>Select a case from the queue to view its timeline and tasks.</Text>
          </Panel>
        ) : detailLoader.loading && !detail ? (
          <Panel title="Case detail">
            <LoadingPanel label="Loading case." />
          </Panel>
        ) : detailLoader.error ? (
          <Panel title="Case detail">
            <ErrorPanel message={detailLoader.error} onRetry={detailLoader.reload} />
          </Panel>
        ) : detail ? (
          <div className={styles.stack}>
            <Panel
              title={`Case ${detail.case.reference}`}
              description={`${detail.case.formTitle ?? detail.case.formId} | ${caseStatusLabel(detail.case.status)} | ${
                detail.case.priority
              } priority${detail.case.queue ? ` | queue ${detail.case.queue}` : ""}${
                detail.case.assignedTo ? ` | assigned ${detail.case.assignedTo}` : ""
              }${detail.case.slaDueAt ? ` | SLA ${formatDateTime(detail.case.slaDueAt)}` : ""}${
                detail.case.escalatedAt ? ` | ESCALATED ${formatDateTime(detail.case.escalatedAt)}` : ""
              }${detail.case.contactEmail ? ` | ${detail.case.contactEmail}` : ""}`}
            >
              <div className={styles.stack}>
                <h3 style={{ margin: 0 }}>Update status and assignment</h3>
                <div className={styles.row}>
                  <Field label="Status">
                    <Select value={status} onChange={(event) => setStatus(event.target.value as CaseStatus)}>
                      {CASE_STATUSES.map((option) => (
                        <option key={option} value={option}>
                          {caseStatusLabel(option)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Priority">
                    <Select value={priority} onChange={(event) => setPriority(event.target.value as CasePriority)}>
                      {CASE_PRIORITIES.map((option) => (
                        <option key={option} value={option}>
                          {option.charAt(0).toUpperCase() + option.slice(1)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Queue">
                    <Input
                      value={queue}
                      onChange={(_, data) => setQueue(data.value)}
                      placeholder="e.g. benefits-team"
                    />
                  </Field>
                  <Field label="Assigned to">
                    <Input
                      value={assignedTo}
                      onChange={(_, data) => setAssignedTo(data.value)}
                      placeholder="Team member or email"
                    />
                  </Field>
                  <Field label="SLA due">
                    <Input
                      type="datetime-local"
                      value={slaDueAt}
                      onChange={(_, data) => setSlaDueAt(data.value)}
                    />
                  </Field>
                </div>
                <Field label="Public message (shown to the applicant)" hint="Optional when changing status; recorded on the public timeline.">
                  <Textarea
                    rows={2}
                    value={publicMessage}
                    onChange={(_, data) => setPublicMessage(data.value)}
                    placeholder="e.g. We have received your supporting documents."
                  />
                </Field>
                <Field label="Internal note (staff only)">
                  <Textarea
                    rows={2}
                    value={internalNote}
                    onChange={(_, data) => setInternalNote(data.value)}
                    placeholder="e.g. Check evidence against policy section 4."
                  />
                </Field>
                <div>
                  <Button
                    appearance="primary"
                    onClick={() => void saveUpdate()}
                    disabled={busy !== null}
                  >
                    {busy === "case-update" ? "Saving." : "Save update"}
                  </Button>
                </div>
              </div>
            </Panel>

            <Panel title="Tasks" description={`${openTasks} open task${openTasks === 1 ? "" : "s"}.`}>
              <div className={styles.stack}>
                <div className={styles.row}>
                  <Field label="Task title">
                    <Input
                      value={taskTitle}
                      onChange={(_, data) => setTaskTitle(data.value)}
                      placeholder="e.g. Review supporting documents"
                    />
                  </Field>
                  <Field label="Assigned to">
                    <Input
                      value={taskAssignee}
                      onChange={(_, data) => setTaskAssignee(data.value)}
                      placeholder="Team or email"
                    />
                  </Field>
                  <Field label="Due date">
                    <Input type="date" value={taskDue} onChange={(_, data) => setTaskDue(data.value)} />
                  </Field>
                  <Button
                    appearance="secondary"
                    onClick={() => void addTask()}
                    disabled={busy !== null || taskTitle.trim() === ""}
                  >
                    {busy === "task-add" ? "Adding." : "Add task"}
                  </Button>
                </div>
                {detail.tasks.length === 0 ? (
                  <Text className={styles.meta}>No tasks yet.</Text>
                ) : (
                  detail.tasks.map((task) => (
                    <div key={task.id} className={styles.task}>
                      <div>
                        <strong>{task.title}</strong>
                        <div className={styles.meta}>
                          {task.status}
                          {task.assignedTo ? ` | ${task.assignedTo}` : ""}
                          {task.dueAt ? ` | due ${task.dueAt}` : ""}
                        </div>
                      </div>
                      <Button
                        size="small"
                        appearance="secondary"
                        onClick={() => void toggleTask(task)}
                        disabled={busy !== null}
                      >
                        {busy === `task-${task.id}` ? "Saving." : task.status === "done" ? "Reopen" : "Mark done"}
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </Panel>

            {detail.escalations && detail.escalations.length > 0 ? (
              <Panel
                title="SLA escalation steps"
                description={`${detail.escalations.length} applied step${detail.escalations.length === 1 ? "" : "s"}.`}
              >
                <ol className={styles.timeline}>
                  {detail.escalations.map((entry) => (
                    <li key={`${entry.stepId}-${entry.appliedAt}`}>
                      <strong>{entry.stepId}</strong>
                      {entry.note ? `: ${entry.note}` : ""}
                      <span className={styles.meta}> | {formatDateTime(entry.appliedAt)}</span>
                    </li>
                  ))}
                </ol>
              </Panel>
            ) : null}

            <Panel title="Timeline" description="Public and internal events, newest last.">
              <ol className={styles.timeline}>
                {detail.events.map((event) => (
                  <li key={event.id}>
                    <strong>{event.type.replaceAll("_", " ")}</strong>
                    {event.visibility === "internal" ? " (internal)" : ""}
                    {event.toStatus ? ` -> ${caseStatusLabel(event.toStatus)}` : ""}
                    {event.message ? `: ${event.message}` : ""}
                    <span className={styles.meta}> | {formatDateTime(event.at)}</span>
                  </li>
                ))}
              </ol>
            </Panel>
          </div>
        ) : (
          <Panel title="Case detail">
            <Text>The selected case could not be loaded.</Text>
          </Panel>
        )}
      </div>
    </div>
  );
}
