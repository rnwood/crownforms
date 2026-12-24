import crypto from "node:crypto";
import {
  CASE_PRIORITIES,
  CASE_STATUSES,
  CASE_TASK_STATUSES,
  caseStatusLabel,
  isCasePriority,
  isCaseStatus,
  isCaseTaskStatus,
  walkFormFields,
  type CaseActorRole,
  type CaseAutomationConfig,
  type CaseEventRecord,
  type CaseEventType,
  type CaseEventVisibility,
  type CasePriority,
  type CaseRecord,
  type CaseStatus,
  type CaseTaskRecord,
  type CaseTaskStatus,
  type FormDefinition,
} from "@crownforms/core";

interface MinimalDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

interface CaseRow {
  id: string;
  reference: string;
  form_id: string;
  form_version: string;
  form_title: string | null;
  session_id: string;
  contact_email: string | null;
  status: string;
  queue: string | null;
  assigned_to: string | null;
  priority: string | null;
  sla_due_at: string | null;
  escalated_at: string | null;
  escalation_note: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

interface EscalationRow {
  case_id: string;
  step_id: string;
  applied_at: string;
  note: string | null;
  details_json: string | null;
}

function rowToEscalation(row: EscalationRow): CaseEscalationRecord {
  let details: Record<string, unknown> | undefined;
  if (row.details_json) {
    try {
      const parsed = JSON.parse(row.details_json) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) details = parsed as Record<string, unknown>;
    } catch {
      details = undefined;
    }
  }
  return {
    caseId: row.case_id,
    stepId: row.step_id,
    appliedAt: row.applied_at,
    ...(row.note ? { note: row.note } : {}),
    ...(details ? { details } : {}),
  };
}

interface TaskRow {
  id: string;
  case_id: string;
  title: string;
  description: string | null;
  status: string;
  assigned_to: string | null;
  due_at: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

interface EventRow {
  id: string;
  case_id: string;
  at: string;
  type: string;
  visibility: string;
  actor_role: string;
  actor_id: string | null;
  actor_email: string | null;
  from_status: string | null;
  to_status: string | null;
  message: string | null;
  metadata_json: string | null;
}

export interface CaseActor {
  id?: string;
  email?: string;
}

export interface EnsureCaseInput {
  sessionId: string;
  formId: string;
  formVersion: string;
  formTitle?: string;
  contactEmail?: string;
  now: string;
}

export interface CaseStaffUpdateInput {
  status?: CaseStatus;
  publicMessage?: string;
  internalNote?: string;
  queue?: string | null;
  assignedTo?: string | null;
  priority?: CasePriority;
  slaDueAt?: string | null;
}

export interface CaseTaskInput {
  title: string;
  description?: string;
  assignedTo?: string;
  dueAt?: string;
}

export interface CaseTaskPatch {
  title?: string;
  description?: string | null;
  status?: CaseTaskStatus;
  assignedTo?: string | null;
  dueAt?: string | null;
}

export interface CaseEscalationStepTask {
  title: string;
  description?: string;
  assignedTo?: string;
  /** Follow-up task due time in minutes relative to when the step fires. */
  dueOffsetMinutes?: number;
  dueAt?: string;
}

/** One step of a multi-step SLA escalation policy. */
export interface CaseEscalationStep {
  id: string;
  label?: string;
  /** Minutes relative to the case SLA due time (negative = before due, positive = after due). */
  dueOffsetMinutes: number;
  /** Note recorded on the internal timeline and in the notification. */
  note?: string;
  /** Raise priority to this value when higher than the case's current priority. */
  priority?: CasePriority;
  /** Reassign queue when set (null clears). */
  queue?: string | null;
  /** Reassign owner when set (null clears). */
  assignedTo?: string | null;
  /** Optional notification recipient override (defaults to assignee email, then escalationEmail). */
  email?: string;
  /** Set false to suppress the escalation email for this step (default true). */
  notify?: boolean;
  /** Optional internal task created when the step fires. */
  createTask?: CaseEscalationStepTask;
}

export interface CaseEscalationRecord {
  caseId: string;
  stepId: string;
  appliedAt: string;
  note?: string;
  details?: Record<string, unknown>;
}

export interface CaseDetail {
  case: CaseRecord;
  events: CaseEventRecord[];
  tasks: CaseTaskRecord[];
  /** Applied SLA escalation steps in application order. */
  escalations: CaseEscalationRecord[];
}

const PRIORITY_RANK: Record<CasePriority, number> = { low: 0, normal: 1, high: 2, urgent: 3 };

/**
 * Validate and normalise a multi-step escalation policy. When omitted, a
 * single legacy step at SLA due time raises low/normal priority to high.
 */
export function normalizeCaseEscalationSteps(
  steps: CaseEscalationStep[] | undefined,
  defaultNote: string,
): CaseEscalationStep[] {
  const source =
    Array.isArray(steps) && steps.length > 0
      ? steps
      : [{ id: "sla-breach", dueOffsetMinutes: 0, priority: "high" as const, note: defaultNote }];
  const seen = new Set<string>();
  return source.map((raw, index) => {
    if (!raw || typeof raw !== "object") throw new Error(`Escalation step ${index + 1} must be an object.`);
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!id || id.length > 80) throw new Error(`Escalation step ${index + 1} requires an id of 1-80 characters.`);
    if (seen.has(id)) throw new Error(`Duplicate escalation step id "${id}".`);
    seen.add(id);
    if (typeof raw.dueOffsetMinutes !== "number" || !Number.isFinite(raw.dueOffsetMinutes)) {
      throw new Error(`Escalation step "${id}" requires a finite dueOffsetMinutes.`);
    }
    if (raw.dueOffsetMinutes < -525_600 || raw.dueOffsetMinutes > 525_600) {
      throw new Error(`Escalation step "${id}" dueOffsetMinutes must be between -525600 and 525600.`);
    }
    const note = (typeof raw.note === "string" ? raw.note.trim() : "").slice(0, 1000) || defaultNote || `Case SLA escalation step "${id}".`;
    if (raw.priority !== undefined && !isCasePriority(raw.priority)) {
      throw new Error(`Escalation step "${id}" priority must be one of: ${CASE_PRIORITIES.join(", ")}.`);
    }
    const queue =
      raw.queue === null ? null : typeof raw.queue === "string" ? raw.queue.trim().slice(0, 120) || null : undefined;
    const assignedTo =
      raw.assignedTo === null
        ? null
        : typeof raw.assignedTo === "string"
          ? raw.assignedTo.trim().slice(0, 160) || null
          : undefined;
    const email = typeof raw.email === "string" && raw.email.trim() !== "" ? raw.email.trim().slice(0, 320) : undefined;
    if (email !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error(`Escalation step "${id}" email must be a valid email address.`);
    }
    let createTask: CaseEscalationStepTask | undefined;
    if (raw.createTask !== undefined) {
      const title = typeof raw.createTask?.title === "string" ? raw.createTask.title.trim() : "";
      if (!title || title.length > 200) throw new Error(`Escalation step "${id}" createTask.title must be 1-200 characters.`);
      const description =
        typeof raw.createTask.description === "string" ? raw.createTask.description.trim().slice(0, 4000) : undefined;
      if (raw.createTask.dueAt !== undefined && Number.isNaN(Date.parse(raw.createTask.dueAt))) {
        throw new Error(`Escalation step "${id}" createTask.dueAt must be an ISO date/timestamp.`);
      }
      if (
        raw.createTask.dueOffsetMinutes !== undefined &&
        (typeof raw.createTask.dueOffsetMinutes !== "number" ||
          !Number.isFinite(raw.createTask.dueOffsetMinutes) ||
          raw.createTask.dueOffsetMinutes < -525_600 ||
          raw.createTask.dueOffsetMinutes > 525_600)
      ) {
        throw new Error(`Escalation step "${id}" createTask.dueOffsetMinutes must be between -525600 and 525600.`);
      }
      createTask = {
        title,
        ...(description ? { description } : {}),
        ...(typeof raw.createTask.assignedTo === "string" && raw.createTask.assignedTo.trim()
          ? { assignedTo: raw.createTask.assignedTo.trim().slice(0, 160) }
          : {}),
        ...(typeof raw.createTask.dueOffsetMinutes === "number"
          ? { dueOffsetMinutes: raw.createTask.dueOffsetMinutes }
          : {}),
        ...(typeof raw.createTask.dueAt === "string" ? { dueAt: raw.createTask.dueAt } : {}),
      };
    }
    return {
      id,
      ...(typeof raw.label === "string" && raw.label.trim() ? { label: raw.label.trim().slice(0, 120) } : {}),
      dueOffsetMinutes: raw.dueOffsetMinutes,
      note,
      ...(raw.priority !== undefined ? { priority: raw.priority } : {}),
      ...(queue !== undefined ? { queue } : {}),
      ...(assignedTo !== undefined ? { assignedTo } : {}),
      ...(email !== undefined ? { email } : {}),
      ...(raw.notify !== undefined ? { notify: raw.notify !== false } : {}),
      ...(createTask !== undefined ? { createTask } : {}),
    };
  });
}

export interface CaseListOptions {
  formId?: string;
  status?: CaseStatus | string;
  queue?: string;
  assignedTo?: string;
  priority?: CasePriority | string;
  slaOverdue?: boolean;
  now?: string;
  limit?: number;
  offset?: number;
}

export interface PublicCaseView {
  reference: string;
  status: CaseStatus;
  statusLabel: string;
  formTitle?: string;
  submittedAt: string;
  updatedAt: string;
  closedAt?: string;
  timeline: Array<{
    at: string;
    type: CaseEventType;
    message?: string;
    fromStatus?: CaseStatus;
    toStatus?: CaseStatus;
  }>;
  tasks: { total: number; open: number; done: number };
}

const CASE_STATUS_TITLES: Record<CaseStatus, string> = {
  received: "Case received",
  in_progress: "Case in progress",
  awaiting_information: "Awaiting information",
  decision: "Decision made",
  closed: "Case closed",
};

function normalizeEmail(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const email = value.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 320 ? email : undefined;
}

/** Extract a contact email from the published form's email fields, falling back to the principal email. */
export function extractCaseContactEmail(
  definition: FormDefinition | undefined,
  values: Record<string, unknown> | undefined,
  principalEmail?: string,
): string | undefined {
  const emailKeys = new Set<string>();
  if (definition) {
    for (const section of definition.sections) {
      walkFormFields(section.fields, (field) => {
        if (
          field.type === "email" ||
          /email/i.test(field.key) ||
          (typeof field.label === "string" && /email/i.test(field.label))
        ) {
          emailKeys.add(field.key);
        }
      });
    }
  }
  const search = (value: unknown, key: string): string | undefined => {
    if (typeof value === "string") {
      if (emailKeys.has(key) || /email/i.test(key)) return normalizeEmail(value);
      return undefined;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = search(item, key);
        if (found) return found;
      }
      return undefined;
    }
    if (value && typeof value === "object") {
      for (const [nestedKey, nested] of Object.entries(value as Record<string, unknown>)) {
        const found = search(nested, nestedKey);
        if (found) return found;
      }
    }
    return undefined;
  };
  return search(values ?? {}, "") ?? normalizeEmail(principalEmail);
}

function generateCaseReference(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(8);
  let code = "";
  for (const byte of bytes) code += alphabet[byte % alphabet.length];
  return `CASE-${code}`;
}

function rowToCase(row: CaseRow): CaseRecord {
  return {
    id: row.id,
    reference: row.reference,
    formId: row.form_id,
    formVersion: row.form_version,
    ...(row.form_title ? { formTitle: row.form_title } : {}),
    sessionId: row.session_id,
    ...(row.contact_email ? { contactEmail: row.contact_email } : {}),
    status: isCaseStatus(row.status) ? row.status : "received",
    ...(row.queue ? { queue: row.queue } : {}),
    ...(row.assigned_to ? { assignedTo: row.assigned_to } : {}),
    priority: isCasePriority(row.priority) ? row.priority : "normal",
    ...(row.sla_due_at ? { slaDueAt: row.sla_due_at } : {}),
    ...(row.escalated_at ? { escalatedAt: row.escalated_at } : {}),
    ...(row.escalation_note ? { escalationNote: row.escalation_note } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.closed_at ? { closedAt: row.closed_at } : {}),
  };
}

function rowToTask(row: TaskRow): CaseTaskRecord {
  return {
    id: row.id,
    caseId: row.case_id,
    title: row.title,
    ...(row.description ? { description: row.description } : {}),
    status: isCaseTaskStatus(row.status) ? row.status : "open",
    ...(row.assigned_to ? { assignedTo: row.assigned_to } : {}),
    ...(row.due_at ? { dueAt: row.due_at } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
  };
}

function rowToEvent(row: EventRow): CaseEventRecord {
  let metadata: Record<string, unknown> | undefined;
  if (row.metadata_json) {
    try {
      const parsed = JSON.parse(row.metadata_json) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        metadata = parsed as Record<string, unknown>;
      }
    } catch {
      metadata = undefined;
    }
  }
  return {
    id: row.id,
    caseId: row.case_id,
    at: row.at,
    type: row.type as CaseEventType,
    visibility: row.visibility === "public" ? "public" : "internal",
    actorRole: (row.actor_role as CaseActorRole) || "system",
    ...(row.actor_id ? { actorId: row.actor_id } : {}),
    ...(row.actor_email ? { actorEmail: row.actor_email } : {}),
    ...(row.from_status && isCaseStatus(row.from_status) ? { fromStatus: row.from_status } : {}),
    ...(row.to_status && isCaseStatus(row.to_status) ? { toStatus: row.to_status } : {}),
    ...(row.message ? { message: row.message } : {}),
    ...(metadata ? { metadata } : {}),
  };
}

/**
 * Case/task foundation store for the default host. Tracks applicant-visible
 * case status/timeline alongside internal staff tasks. Uses SQL compatible with
 * both SQLite and the PostgreSQL sync bridge.
 */
export interface CaseSlaSummary {
  /** Cases in scope with an SLA due timestamp. */
  withSla: number;
  /** Active cases (received/in_progress/awaiting_information) with an SLA due timestamp. */
  active: number;
  /** Active cases with an SLA due timestamp in the past. */
  overdue: number;
  /** Active cases with an SLA due within the next 60 minutes. */
  dueSoon: number;
  /** Active cases with no SLA due timestamp. */
  openWithoutSla: number;
  /** Completed/decided cases completed at or before their SLA due time. */
  completedOnTime: number;
  /** Completed/decided cases completed after their SLA due time. */
  breached: number;
  /** Percentage of completed SLA cases completed on time (0-100), or null when none completed. */
  metRate: number | null;
}

export interface CaseQueueAssigneeWorkload {
  assignee: string;
  totalCases: number;
  openCases: number;
  overdueCases: number;
  openTasks: number;
  overdueTasks: number;
}

export interface CaseQueueSummary {
  /** Queue name, or null for cases with no queue. */
  queue: string | null;
  total: number;
  open: number;
  unassigned: number;
  byStatus: Record<string, number>;
  byPriority: Record<CasePriority, number>;
  sla: CaseSlaSummary;
  openTasks: number;
  overdueTasks: number;
  assignees: CaseQueueAssigneeWorkload[];
}

export interface CaseAssigneeSummary {
  assignee: string;
  queues: string[];
  totalCases: number;
  openCases: number;
  overdueCases: number;
  byPriority: Record<CasePriority, number>;
  openTasks: number;
  overdueTasks: number;
  /** Earliest future due time among open assigned tasks. */
  nextDueAt: string | null;
  /** Earliest SLA due time among active assigned cases. */
  nextSlaDueAt: string | null;
}

export interface CaseAnalyticsSummary {
  totalCases: number;
  openCases: number;
  unassignedCases: number;
  byStatus: Record<string, number>;
  byPriority: Record<CasePriority, number>;
  sla: CaseSlaSummary;
  tasks: { total: number; open: number; inProgress: number; done: number; cancelled: number; overdue: number };
  queues: CaseQueueSummary[];
  assignees: CaseAssigneeSummary[];
}

const ACTIVE_CASE_STATUSES: ReadonlySet<string> = new Set(["received", "in_progress", "awaiting_information"]);
const CASE_SLA_DUE_SOON_MS = 60 * 60 * 1000;

interface CaseSlaCounters {
  withSla: number;
  activeWithSla: number;
  overdue: number;
  dueSoon: number;
  openWithoutSla: number;
  completedOnTime: number;
  breached: number;
}

interface QueueAssigneeCounters {
  totalCases: number;
  openCases: number;
  overdueCases: number;
  openTasks: number;
  overdueTasks: number;
}

interface QueueAnalyticsBucket {
  queue: string | null;
  total: number;
  open: number;
  unassigned: number;
  byStatus: Record<string, number>;
  byPriority: Record<CasePriority, number>;
  sla: CaseSlaCounters;
  openTasks: number;
  overdueTasks: number;
  assignees: Map<string, QueueAssigneeCounters>;
}

interface GlobalAssigneeCounters extends QueueAssigneeCounters {
  assignee: string;
  queues: Set<string>;
  byPriority: Record<CasePriority, number>;
  nextDueAt: string | null;
  nextSlaDueAt: string | null;
}

function emptyPriorityCounts(): Record<CasePriority, number> {
  return { low: 0, normal: 0, high: 0, urgent: 0 };
}

function emptyCaseStatusCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const status of CASE_STATUSES) counts[status] = 0;
  return counts;
}

function emptySlaCounters(): CaseSlaCounters {
  return { withSla: 0, activeWithSla: 0, overdue: 0, dueSoon: 0, openWithoutSla: 0, completedOnTime: 0, breached: 0 };
}

function finalizeSlaSummary(counters: CaseSlaCounters): CaseSlaSummary {
  const finished = counters.completedOnTime + counters.breached;
  return {
    withSla: counters.withSla,
    active: counters.activeWithSla,
    overdue: counters.overdue,
    dueSoon: counters.dueSoon,
    openWithoutSla: counters.openWithoutSla,
    completedOnTime: counters.completedOnTime,
    breached: counters.breached,
    metRate: finished > 0 ? Math.round((counters.completedOnTime / finished) * 100) : null,
  };
}

export class HostCaseStore {
  private readonly db: MinimalDb;

  constructor(database: unknown) {
    this.db = database as MinimalDb;
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS host_cases (
          id TEXT PRIMARY KEY,
          reference TEXT NOT NULL UNIQUE,
          form_id TEXT NOT NULL,
          form_version TEXT NOT NULL,
          form_title TEXT,
          session_id TEXT NOT NULL UNIQUE,
          contact_email TEXT,
          status TEXT NOT NULL DEFAULT 'received',
          queue TEXT,
          assigned_to TEXT,
          priority TEXT NOT NULL DEFAULT 'normal',
          sla_due_at TEXT,
          escalated_at TEXT,
          escalation_note TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          closed_at TEXT
        )`,
      )
      .run();
    this.ensureColumn("host_cases", "queue", "TEXT");
    this.ensureColumn("host_cases", "assigned_to", "TEXT");
    this.ensureColumn("host_cases", "priority", "TEXT NOT NULL DEFAULT 'normal'");
    this.ensureColumn("host_cases", "sla_due_at", "TEXT");
    this.ensureColumn("host_cases", "escalated_at", "TEXT");
    this.ensureColumn("host_cases", "escalation_note", "TEXT");
    this.db
      .prepare("CREATE INDEX IF NOT EXISTS host_cases_form_status ON host_cases (form_id, status)")
      .run();
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS host_case_events (
          id TEXT PRIMARY KEY,
          case_id TEXT NOT NULL,
          at TEXT NOT NULL,
          type TEXT NOT NULL,
          visibility TEXT NOT NULL DEFAULT 'internal',
          actor_role TEXT NOT NULL DEFAULT 'system',
          actor_id TEXT,
          actor_email TEXT,
          from_status TEXT,
          to_status TEXT,
          message TEXT,
          metadata_json TEXT
        )`,
      )
      .run();
    this.db
      .prepare("CREATE INDEX IF NOT EXISTS host_case_events_case ON host_case_events (case_id, at)")
      .run();
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS host_case_tasks (
          id TEXT PRIMARY KEY,
          case_id TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT,
          status TEXT NOT NULL DEFAULT 'open',
          assigned_to TEXT,
          due_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT
        )`,
      )
      .run();
    this.db
      .prepare("CREATE INDEX IF NOT EXISTS host_case_tasks_case ON host_case_tasks (case_id, status)")
      .run();
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS host_case_escalations (
          case_id TEXT NOT NULL,
          step_id TEXT NOT NULL,
          applied_at TEXT NOT NULL,
          note TEXT,
          details_json TEXT,
          PRIMARY KEY (case_id, step_id)
        )`,
      )
      .run();
    this.db
      .prepare("CREATE INDEX IF NOT EXISTS host_case_escalations_case ON host_case_escalations (case_id, applied_at)")
      .run();
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>;
    if (!columns.some((item) => item.name === column)) {
      this.db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
    }
  }

  private appendEvent(event: {
    caseId: string;
    at: string;
    type: CaseEventType;
    visibility: CaseEventVisibility;
    actorRole: CaseActorRole;
    actor?: CaseActor;
    fromStatus?: CaseStatus;
    toStatus?: CaseStatus;
    message?: string;
    metadata?: Record<string, unknown>;
  }): CaseEventRecord {
    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO host_case_events
          (id, case_id, at, type, visibility, actor_role, actor_id, actor_email, from_status, to_status, message, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        event.caseId,
        event.at,
        event.type,
        event.visibility,
        event.actorRole,
        event.actor?.id ?? null,
        event.actor?.email ?? null,
        event.fromStatus ?? null,
        event.toStatus ?? null,
        event.message ?? null,
        event.metadata ? JSON.stringify(event.metadata) : null,
      );
    return this.getEvent(id)!;
  }

  private getEvent(id: string): CaseEventRecord | undefined {
    const row = this.db.prepare("SELECT * FROM host_case_events WHERE id = ?").get(id) as EventRow | undefined;
    return row ? rowToEvent(row) : undefined;
  }

  /** Create a case for a submitted session once (idempotent per session). */
  ensureCaseForSubmission(input: EnsureCaseInput): CaseRecord {
    const existing = this.getCaseBySessionId(input.sessionId);
    if (existing) return existing;
    let reference = generateCaseReference();
    for (let attempt = 0; attempt < 10 && this.getCaseByReference(reference); attempt += 1) {
      reference = generateCaseReference();
    }
    const id = crypto.randomUUID();
    const status: CaseStatus = "received";
    try {
      this.db
        .prepare(
          `INSERT INTO host_cases
            (id, reference, form_id, form_version, form_title, session_id, contact_email, status, created_at, updated_at, closed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          id,
          reference,
          input.formId,
          input.formVersion,
          input.formTitle ?? null,
          input.sessionId,
          normalizeEmail(input.contactEmail) ?? null,
          status,
          input.now,
          input.now,
        );
    } catch (error) {
      const raced = this.getCaseBySessionId(input.sessionId);
      if (raced) return raced;
      throw error;
    }
    this.appendEvent({
      caseId: id,
      at: input.now,
      type: "created",
      visibility: "public",
      actorRole: "system",
      toStatus: status,
      message: CASE_STATUS_TITLES[status],
    });
    return this.getCase(id)!;
  }

  getCase(id: string): CaseRecord | undefined {
    const row = this.db.prepare("SELECT * FROM host_cases WHERE id = ?").get(id) as CaseRow | undefined;
    return row ? rowToCase(row) : undefined;
  }

  getCaseBySessionId(sessionId: string): CaseRecord | undefined {
    const row = this.db.prepare("SELECT * FROM host_cases WHERE session_id = ?").get(sessionId) as CaseRow | undefined;
    return row ? rowToCase(row) : undefined;
  }

  getCaseByReference(reference: string): CaseRecord | undefined {
    const normalized = reference.trim().toUpperCase();
    if (!normalized) return undefined;
    const row = this.db.prepare("SELECT * FROM host_cases WHERE reference = ?").get(normalized) as CaseRow | undefined;
    return row ? rowToCase(row) : undefined;
  }

  listCases(options: CaseListOptions = {}): { items: CaseRecord[]; total: number } {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.formId) {
      clauses.push("form_id = ?");
      params.push(options.formId);
    }
    if (options.status) {
      clauses.push("status = ?");
      params.push(options.status);
    }
    if (options.queue) {
      clauses.push("queue = ?");
      params.push(options.queue);
    }
    if (options.assignedTo) {
      clauses.push("assigned_to = ?");
      params.push(options.assignedTo);
    }
    if (options.priority) {
      clauses.push("priority = ?");
      params.push(options.priority);
    }
    if (options.slaOverdue) {
      clauses.push("sla_due_at IS NOT NULL AND sla_due_at < ? AND status NOT IN ('closed', 'decision')");
      params.push(options.now ?? new Date().toISOString());
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 50)));
    const rows = this.db
      .prepare(`SELECT * FROM host_cases ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as unknown as CaseRow[];
    const countRow = this.db.prepare(`SELECT COUNT(*) AS count FROM host_cases ${where}`).get(...params) as
      | { count?: number }
      | undefined;
    return { items: rows.map(rowToCase), total: Number(countRow?.count ?? 0) };
  }

  listEvents(caseId: string, visibility?: CaseEventVisibility): CaseEventRecord[] {
    const rows = visibility
      ? (this.db
          .prepare("SELECT * FROM host_case_events WHERE case_id = ? AND visibility = ? ORDER BY at ASC, rowid ASC")
          .all(caseId, visibility) as unknown as EventRow[])
      : (this.db
          .prepare("SELECT * FROM host_case_events WHERE case_id = ? ORDER BY at ASC, rowid ASC")
          .all(caseId) as unknown as EventRow[]);
    return rows.map(rowToEvent);
  }

  getTask(caseId: string, taskId: string): CaseTaskRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM host_case_tasks WHERE case_id = ? AND id = ?")
      .get(caseId, taskId) as TaskRow | undefined;
    return row ? rowToTask(row) : undefined;
  }

  listTasks(caseId: string): CaseTaskRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM host_case_tasks WHERE case_id = ? ORDER BY created_at ASC, id ASC")
      .all(caseId) as unknown as TaskRow[];
    return rows.map(rowToTask);
  }

  getCaseDetail(caseId: string): CaseDetail | undefined {
    const record = this.getCase(caseId);
    if (!record) return undefined;
    return {
      case: record,
      events: this.listEvents(caseId),
      tasks: this.listTasks(caseId),
      escalations: this.listEscalations(caseId),
    };
  }

  /** Applied escalation steps for a case in application order. */
  listEscalations(caseId: string): CaseEscalationRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM host_case_escalations WHERE case_id = ? ORDER BY applied_at ASC, step_id ASC")
      .all(caseId) as unknown as EscalationRow[];
    return rows.map(rowToEscalation);
  }

  applyStaffUpdate(
    caseId: string,
    input: CaseStaffUpdateInput,
    actor: CaseActor,
    now: string,
  ): CaseDetail | undefined {
    const existing = this.getCase(caseId);
    if (!existing) return undefined;
    const publicMessage = typeof input.publicMessage === "string" ? input.publicMessage.trim() : "";
    const internalNote = typeof input.internalNote === "string" ? input.internalNote.trim() : "";
    if (publicMessage.length > 4000 || internalNote.length > 4000) {
      throw new Error("Messages must be 4000 characters or fewer.");
    }
    if (input.status !== undefined && !isCaseStatus(input.status)) {
      throw new Error(`status must be one of: ${CASE_STATUSES.join(", ")}.`);
    }
    if (input.priority !== undefined && !isCasePriority(input.priority)) {
      throw new Error(`priority must be one of: ${CASE_PRIORITIES.join(", ")}.`);
    }
    const nextQueue =
      input.queue === null
        ? null
        : typeof input.queue === "string"
          ? input.queue.trim().slice(0, 120) || null
          : (existing.queue ?? null);
    if (nextQueue && nextQueue.length > 120) throw new Error("queue must be 120 characters or fewer.");
    const nextAssigned =
      input.assignedTo === null
        ? null
        : typeof input.assignedTo === "string"
          ? input.assignedTo.trim().slice(0, 160) || null
          : (existing.assignedTo ?? null);
    const nextPriority = input.priority ?? existing.priority;
    let nextSla: string | null;
    if (input.slaDueAt === null) {
      nextSla = null;
    } else if (typeof input.slaDueAt === "string") {
      const trimmed = input.slaDueAt.trim();
      if (trimmed === "") nextSla = null;
      else {
        if (Number.isNaN(Date.parse(trimmed))) throw new Error("slaDueAt must be an ISO date/timestamp.");
        nextSla = trimmed;
      }
    } else {
      nextSla = existing.slaDueAt ?? null;
    }
    const statusChanged = input.status !== undefined && input.status !== existing.status;
    const assignmentChanged =
      (nextQueue ?? undefined) !== (existing.queue ?? undefined) ||
      (nextAssigned ?? undefined) !== (existing.assignedTo ?? undefined) ||
      nextPriority !== existing.priority ||
      (nextSla ?? undefined) !== (existing.slaDueAt ?? undefined);
    if (!statusChanged && !publicMessage && !internalNote && !assignmentChanged) {
      throw new Error("Provide a status, message, note or assignment change.");
    }
    const nextStatus = statusChanged ? input.status! : existing.status;
    const closedAt = nextStatus === "closed" ? (existing.closedAt ?? now) : null;
    const slaChanged = (nextSla ?? undefined) !== (existing.slaDueAt ?? undefined);
    if (slaChanged) {
      this.db.prepare("DELETE FROM host_case_escalations WHERE case_id = ?").run(caseId);
    }
    const nextEscalatedAt = slaChanged ? null : (existing.escalatedAt ?? null);
    const nextEscalationNote = slaChanged ? null : (existing.escalationNote ?? null);
    this.db
      .prepare(
        `UPDATE host_cases SET
           status = ?, queue = ?, assigned_to = ?, priority = ?, sla_due_at = ?, closed_at = ?,
           escalated_at = ?, escalation_note = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextStatus,
        nextQueue,
        nextAssigned,
        nextPriority,
        nextSla,
        closedAt,
        nextEscalatedAt,
        nextEscalationNote,
        now,
        caseId,
      );
    if (statusChanged) {
      this.appendEvent({
        caseId,
        at: now,
        type: "status_changed",
        visibility: "public",
        actorRole: "staff",
        actor,
        fromStatus: existing.status,
        toStatus: nextStatus,
        ...(publicMessage ? { message: publicMessage } : { message: CASE_STATUS_TITLES[nextStatus] }),
      });
    } else if (publicMessage) {
      this.appendEvent({
        caseId,
        at: now,
        type: "note",
        visibility: "public",
        actorRole: "staff",
        actor,
        message: publicMessage,
        ...(input.status ? { toStatus: input.status } : {}),
      });
    }
    if (internalNote) {
      this.appendEvent({
        caseId,
        at: now,
        type: "note",
        visibility: "internal",
        actorRole: "staff",
        actor,
        message: internalNote,
      });
    }
    if (assignmentChanged) {
      const changes: string[] = [];
      if ((nextQueue ?? undefined) !== (existing.queue ?? undefined)) {
        changes.push(nextQueue ? `Queue set to ${nextQueue}` : "Queue cleared");
      }
      if ((nextAssigned ?? undefined) !== (existing.assignedTo ?? undefined)) {
        changes.push(nextAssigned ? `Assigned to ${nextAssigned}` : "Assignment cleared");
      }
      if (nextPriority !== existing.priority) changes.push(`Priority set to ${nextPriority}`);
      if ((nextSla ?? undefined) !== (existing.slaDueAt ?? undefined)) {
        changes.push(nextSla ? `SLA due ${nextSla}` : "SLA cleared");
      }
      this.appendEvent({
        caseId,
        at: now,
        type: "assignment",
        visibility: "internal",
        actorRole: "staff",
        actor,
        message: changes.join("; "),
        metadata: {
          queue: nextQueue,
          assignedTo: nextAssigned,
          priority: nextPriority,
          slaDueAt: nextSla,
        },
      });
    }
    return this.getCaseDetail(caseId);
  }

  createTask(caseId: string, input: CaseTaskInput, actor: CaseActor, now: string): CaseTaskRecord | undefined {
    const existingCase = this.getCase(caseId);
    if (!existingCase) return undefined;
    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (title.length < 1 || title.length > 200) throw new Error("Task title must be 1-200 characters.");
    const description = typeof input.description === "string" ? input.description.trim() : "";
    if (description.length > 4000) throw new Error("Task description must be 4000 characters or fewer.");
    const assignedTo = typeof input.assignedTo === "string" ? input.assignedTo.trim().slice(0, 160) : "";
    let dueAt: string | undefined;
    if (typeof input.dueAt === "string" && input.dueAt.trim() !== "") {
      if (Number.isNaN(Date.parse(input.dueAt.trim()))) throw new Error("dueAt must be an ISO date/timestamp.");
      dueAt = input.dueAt.trim();
    }
    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO host_case_tasks
          (id, case_id, title, description, status, assigned_to, due_at, created_at, updated_at, completed_at)
         VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, NULL)`,
      )
      .run(id, caseId, title, description || null, assignedTo || null, dueAt ?? null, now, now);
    this.db.prepare("UPDATE host_cases SET updated_at = ? WHERE id = ?").run(now, caseId);
    this.appendEvent({
      caseId,
      at: now,
      type: "task_created",
      visibility: "internal",
      actorRole: "staff",
      actor,
      message: `Task created: ${title}`,
      metadata: { taskId: id },
    });
    return this.getTask(caseId, id)!;
  }

  updateTask(
    caseId: string,
    taskId: string,
    patch: CaseTaskPatch,
    actor: CaseActor,
    now: string,
  ): CaseTaskRecord | undefined {
    const existing = this.getTask(caseId, taskId);
    if (!existing) return undefined;
    const title =
      patch.title !== undefined
        ? typeof patch.title === "string"
          ? patch.title.trim()
          : ""
        : existing.title;
    if (title.length < 1 || title.length > 200) throw new Error("Task title must be 1-200 characters.");
    const description =
      patch.description !== undefined
        ? typeof patch.description === "string"
          ? patch.description.trim()
          : ""
        : (existing.description ?? "");
    if (description.length > 4000) throw new Error("Task description must be 4000 characters or fewer.");
    const status = patch.status ?? existing.status;
    if (!isCaseTaskStatus(status)) {
      throw new Error(`status must be one of: ${CASE_TASK_STATUSES.join(", ")}.`);
    }
    const assignedTo =
      patch.assignedTo !== undefined
        ? typeof patch.assignedTo === "string"
          ? patch.assignedTo.trim().slice(0, 160)
          : ""
        : (existing.assignedTo ?? "");
    let dueAt: string | undefined;
    if (patch.dueAt !== undefined) {
      if (patch.dueAt !== null && patch.dueAt.trim() !== "") {
        if (Number.isNaN(Date.parse(patch.dueAt))) throw new Error("dueAt must be an ISO date/timestamp.");
        dueAt = patch.dueAt.trim();
      }
    } else {
      dueAt = existing.dueAt;
    }
    const completedAt = status === "done" ? (existing.completedAt ?? now) : null;
    this.db
      .prepare(
        `UPDATE host_case_tasks SET
           title = ?, description = ?, status = ?, assigned_to = ?, due_at = ?, updated_at = ?, completed_at = ?
         WHERE case_id = ? AND id = ?`,
      )
      .run(title, description || null, status, assignedTo || null, dueAt ?? null, now, completedAt, caseId, taskId);
    this.db.prepare("UPDATE host_cases SET updated_at = ? WHERE id = ?").run(now, caseId);
    this.appendEvent({
      caseId,
      at: now,
      type: "task_updated",
      visibility: "internal",
      actorRole: "staff",
      actor,
      message: `Task updated: ${title} (${status})`,
      metadata: { taskId, status },
    });
    return this.getTask(caseId, taskId);
  }

  /** Cases whose SLA is overdue and not yet escalated (excludes closed/decided cases). */
  listOverdueSlaCases(now: string, limit = 50): CaseRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM host_cases
         WHERE sla_due_at IS NOT NULL AND sla_due_at < ? AND escalated_at IS NULL
           AND status NOT IN ('closed', 'decision')
         ORDER BY sla_due_at ASC, id ASC
         LIMIT ?`,
      )
      .all(now, Math.max(1, Math.min(200, Math.floor(limit)))) as unknown as CaseRow[];
    return rows.map(rowToCase);
  }

  /** Mark a case as SLA-escalated, raise low/normal priority to high and append an internal event. */
  escalateCase(caseId: string, note: string, actor: CaseActor, now: string): CaseDetail | undefined {
    const existing = this.getCase(caseId);
    if (!existing) return undefined;
    if (existing.escalatedAt) return this.getCaseDetail(caseId);
    const escalationNote = (typeof note === "string" ? note.trim() : "").slice(0, 1000) || "Case SLA expired.";
    const previousPriority = existing.priority;
    const priority: CasePriority =
      previousPriority === "low" || previousPriority === "normal" ? "high" : previousPriority;
    this.db
      .prepare(
        "UPDATE host_cases SET escalated_at = ?, escalation_note = ?, priority = ?, updated_at = ? WHERE id = ?",
      )
      .run(now, escalationNote, priority, now, caseId);
    this.appendEvent({
      caseId,
      at: now,
      type: "escalation",
      visibility: "internal",
      actorRole: "staff",
      actor,
      message: escalationNote,
      metadata: {
        slaDueAt: existing.slaDueAt ?? null,
        queue: existing.queue ?? null,
        assignedTo: existing.assignedTo ?? null,
        previousPriority,
        priority,
      },
    });
    return this.getCaseDetail(caseId);
  }

  /**
   * Apply declarative case automation (queue/priority/SLA/initial tasks) from
   * a published definition's `metadata.extensions.caseAutomation`. Intended to
   * run once when a submission creates a case; existing tasks with the same
   * title are not duplicated, so replays are safe.
   */
  applyCaseAutomation(
    caseId: string,
    config: CaseAutomationConfig,
    actor: CaseActor,
    now: string,
  ): CaseDetail | undefined {
    const existing = this.getCase(caseId);
    if (!existing) return undefined;
    const nextQueue =
      typeof config.queue === "string" && config.queue.trim() ? config.queue.trim().slice(0, 120) : (existing.queue ?? null);
    const nextAssigned =
      typeof config.assignedTo === "string" && config.assignedTo.trim()
        ? config.assignedTo.trim().slice(0, 160)
        : (existing.assignedTo ?? null);
    const nextPriority = config.priority && isCasePriority(config.priority) ? config.priority : existing.priority;
    let nextSla = existing.slaDueAt ?? null;
    if (!nextSla && typeof config.slaMinutes === "number" && Number.isFinite(config.slaMinutes) && config.slaMinutes >= 0) {
      const createdMs = Date.parse(existing.createdAt);
      if (!Number.isNaN(createdMs)) nextSla = new Date(createdMs + config.slaMinutes * 60_000).toISOString();
    }
    const changed =
      (nextQueue ?? undefined) !== (existing.queue ?? undefined) ||
      (nextAssigned ?? undefined) !== (existing.assignedTo ?? undefined) ||
      nextPriority !== existing.priority ||
      (nextSla ?? undefined) !== (existing.slaDueAt ?? undefined);
    if (changed) {
      const slaChanged = (nextSla ?? undefined) !== (existing.slaDueAt ?? undefined);
      if (slaChanged) this.db.prepare("DELETE FROM host_case_escalations WHERE case_id = ?").run(caseId);
      this.db
        .prepare(
          `UPDATE host_cases SET
             queue = ?, assigned_to = ?, priority = ?, sla_due_at = ?,
             escalated_at = ?, escalation_note = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextQueue,
          nextAssigned,
          nextPriority,
          nextSla,
          slaChanged ? null : (existing.escalatedAt ?? null),
          slaChanged ? null : (existing.escalationNote ?? null),
          now,
          caseId,
        );
      const changes: string[] = [];
      if ((nextQueue ?? undefined) !== (existing.queue ?? undefined)) {
        changes.push(nextQueue ? `Queue set to ${nextQueue}` : "Queue cleared");
      }
      if ((nextAssigned ?? undefined) !== (existing.assignedTo ?? undefined)) {
        changes.push(nextAssigned ? `Assigned to ${nextAssigned}` : "Assignment cleared");
      }
      if (nextPriority !== existing.priority) changes.push(`Priority set to ${nextPriority}`);
      if (slaChanged) changes.push(nextSla ? `SLA due ${nextSla}` : "SLA cleared");
      this.appendEvent({
        caseId,
        at: now,
        type: "assignment",
        visibility: "internal",
        actorRole: "system",
        actor,
        message: `Case automation applied: ${changes.join("; ")}`,
        metadata: {
          source: "caseAutomation",
          ...(config.sourceProcessId ? { sourceProcessId: config.sourceProcessId } : {}),
          ...(config.caseType ? { caseType: config.caseType } : {}),
          queue: nextQueue,
          assignedTo: nextAssigned,
          priority: nextPriority,
          slaDueAt: nextSla,
        },
      });
    }
    const existingTasks = this.listTasks(caseId);
    const knownTitles = new Set(existingTasks.map((task) => task.title.trim().toLowerCase()));
    for (const task of config.tasks ?? []) {
      const title = typeof task.title === "string" ? task.title.trim().slice(0, 200) : "";
      if (!title || knownTitles.has(title.toLowerCase())) continue;
      let dueAt = task.dueAt;
      if (!dueAt && typeof task.dueOffsetMinutes === "number" && Number.isFinite(task.dueOffsetMinutes)) {
        const createdMs = Date.parse(existing.createdAt);
        if (!Number.isNaN(createdMs)) dueAt = new Date(createdMs + task.dueOffsetMinutes * 60_000).toISOString();
      }
      try {
        const created = this.createTask(
          caseId,
          {
            title,
            ...(task.description ? { description: task.description } : {}),
            ...(task.assignedTo ? { assignedTo: task.assignedTo } : {}),
            ...(dueAt ? { dueAt } : {}),
          },
          actor,
          now,
        );
        if (created) knownTitles.add(title.toLowerCase());
      } catch {
        // Invalid task metadata is skipped; the case automation details remain in the definition.
      }
    }
    return this.getCaseDetail(caseId);
  }

  /** Open cases with an SLA due time (used by multi-step escalation policies). */
  listSlaCandidateCases(limit = 200): CaseRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM host_cases
         WHERE sla_due_at IS NOT NULL AND status NOT IN ('closed', 'decision')
         ORDER BY sla_due_at ASC, id ASC
         LIMIT ?`,
      )
      .all(Math.max(1, Math.min(500, Math.floor(limit)))) as unknown as CaseRow[];
    return rows.map(rowToCase);
  }

  /**
   * Apply one step of a multi-step escalation policy exactly once. Persists the
   * applied step, updates priority/queue/assignment, appends an internal
   * timeline event and optionally creates a follow-up task.
   */
  applyEscalationStep(
    caseId: string,
    step: CaseEscalationStep,
    actor: CaseActor,
    now: string,
  ): { detail: CaseDetail; applied: boolean; escalation: CaseEscalationRecord; task?: CaseTaskRecord } | undefined {
    const existing = this.getCase(caseId);
    if (!existing) return undefined;
    const appliedRow = this.db
      .prepare("SELECT * FROM host_case_escalations WHERE case_id = ? AND step_id = ?")
      .get(caseId, step.id) as EscalationRow | undefined;
    if (appliedRow) {
      return {
        detail: this.getCaseDetail(caseId)!,
        applied: false,
        escalation: rowToEscalation(appliedRow),
      };
    }
    const escalationNote = (typeof step.note === "string" ? step.note.trim() : "").slice(0, 1000) || "Case SLA expired.";
    const previousPriority = existing.priority;
    const previousQueue = existing.queue ?? null;
    const previousAssignedTo = existing.assignedTo ?? null;
    let priority: CasePriority = previousPriority;
    if (step.priority && PRIORITY_RANK[step.priority] > PRIORITY_RANK[previousPriority]) {
      priority = step.priority;
    }
    const queue = step.queue !== undefined ? step.queue : previousQueue;
    const assignedTo = step.assignedTo !== undefined ? step.assignedTo : previousAssignedTo;
    this.db
      .prepare(
        `UPDATE host_cases
         SET queue = ?, assigned_to = ?, priority = ?, escalated_at = COALESCE(escalated_at, ?), escalation_note = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(queue, assignedTo, priority, now, escalationNote, now, caseId);
    const details: Record<string, unknown> = {
      slaDueAt: existing.slaDueAt ?? null,
      dueOffsetMinutes: step.dueOffsetMinutes,
      ...(step.label ? { stepLabel: step.label } : {}),
      previousPriority,
      priority,
      previousQueue,
      queue,
      previousAssignedTo,
      assignedTo,
    };
    this.db
      .prepare(
        `INSERT INTO host_case_escalations (case_id, step_id, applied_at, note, details_json)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(caseId, step.id, now, escalationNote, JSON.stringify(details));
    this.appendEvent({
      caseId,
      at: now,
      type: "escalation",
      visibility: "internal",
      actorRole: "staff",
      actor,
      message: escalationNote,
      metadata: { escalationStepId: step.id, ...details },
    });
    let escalationTaskInput: CaseTaskInput | undefined;
    if (step.createTask) {
      let taskDueAt = step.createTask.dueAt;
      if (!taskDueAt && typeof step.createTask.dueOffsetMinutes === "number") {
        const nowMs = Date.parse(now);
        if (!Number.isNaN(nowMs)) taskDueAt = new Date(nowMs + step.createTask.dueOffsetMinutes * 60_000).toISOString();
      }
      escalationTaskInput = {
        title: step.createTask.title,
        ...(step.createTask.description ? { description: step.createTask.description } : {}),
        ...(step.createTask.assignedTo ? { assignedTo: step.createTask.assignedTo } : {}),
        ...(taskDueAt ? { dueAt: taskDueAt } : {}),
      };
    }
    const task = escalationTaskInput ? this.createTask(caseId, escalationTaskInput, actor, now) : undefined;
    const escalation: CaseEscalationRecord = {
      caseId,
      stepId: step.id,
      appliedAt: now,
      note: escalationNote,
      details,
    };
    return { detail: this.getCaseDetail(caseId)!, applied: true, escalation, ...(task ? { task } : {}) };
  }

  /**
   * Aggregate case/task counts plus queue, SLA/priority and assignee workload
   * breakdowns for the admin analytics/call-centre dashboard. Active cases are
   * those not in `decision` or `closed`; SLA "due soon" means due within the
   * next 60 minutes. Completed cases count as on-time/breached using
   * `closedAt ?? updatedAt` against `slaDueAt`.
   */
  analyticsSummary(
    options: { formId?: string; from?: string; to?: string } = {},
    now: string = new Date().toISOString(),
  ): CaseAnalyticsSummary {
    const nowMs = Date.parse(now);
    const referenceNow = Number.isNaN(nowMs) ? Date.now() : nowMs;
    const dueSoonMs = referenceNow + CASE_SLA_DUE_SOON_MS;
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.formId) {
      clauses.push("form_id = ?");
      params.push(options.formId);
    }
    if (options.from) {
      clauses.push("created_at >= ?");
      params.push(options.from);
    }
    if (options.to) {
      clauses.push("created_at <= ?");
      params.push(options.to);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const caseRows = this.db
      .prepare(
        `SELECT id, status, queue, assigned_to, priority, sla_due_at, created_at, updated_at, closed_at
         FROM host_cases ${where}`,
      )
      .all(...params) as unknown as Array<{
      id: string;
      status: string;
      queue: string | null;
      assigned_to: string | null;
      priority: string;
      sla_due_at: string | null;
      created_at: string;
      updated_at: string;
      closed_at: string | null;
    }>;
    const taskWhere =
      clauses.length > 0
        ? `WHERE ${clauses
            .map((clause) => clause.replace(/\bform_id\b/g, "c.form_id").replace(/\bcreated_at\b/g, "c.created_at"))
            .join(" AND ")}`
        : "";
    const taskRows = this.db
      .prepare(
        `SELECT t.status AS status, t.assigned_to AS assigned_to, t.due_at AS due_at,
                c.queue AS case_queue
         FROM host_case_tasks t
         LEFT JOIN host_cases c ON c.id = t.case_id
         ${taskWhere}`,
      )
      .all(...params) as unknown as Array<{
      status: string;
      assigned_to: string | null;
      due_at: string | null;
      case_queue: string | null;
    }>;

    const buckets = new Map<string, QueueAnalyticsBucket>();
    const ensureBucket = (queue: string | null): QueueAnalyticsBucket => {
      const key = queue ?? "";
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          queue,
          total: 0,
          open: 0,
          unassigned: 0,
          byStatus: emptyCaseStatusCounts(),
          byPriority: emptyPriorityCounts(),
          sla: emptySlaCounters(),
          openTasks: 0,
          overdueTasks: 0,
          assignees: new Map(),
        };
        buckets.set(key, bucket);
      }
      return bucket;
    };
    const ensureBucketAssignee = (bucket: QueueAnalyticsBucket, assignee: string): QueueAssigneeCounters => {
      let entry = bucket.assignees.get(assignee);
      if (!entry) {
        entry = { totalCases: 0, openCases: 0, overdueCases: 0, openTasks: 0, overdueTasks: 0 };
        bucket.assignees.set(assignee, entry);
      }
      return entry;
    };
    const globalAssignees = new Map<string, GlobalAssigneeCounters>();
    const ensureGlobalAssignee = (assignee: string): GlobalAssigneeCounters => {
      let entry = globalAssignees.get(assignee);
      if (!entry) {
        entry = {
          assignee,
          queues: new Set(),
          totalCases: 0,
          openCases: 0,
          overdueCases: 0,
          byPriority: emptyPriorityCounts(),
          openTasks: 0,
          overdueTasks: 0,
          nextDueAt: null,
          nextSlaDueAt: null,
        };
        globalAssignees.set(assignee, entry);
      }
      return entry;
    };

    const byStatus = emptyCaseStatusCounts();
    const byPriority = emptyPriorityCounts();
    const overallSla = emptySlaCounters();
    let totalCases = 0;
    let openCases = 0;
    let unassignedCases = 0;

    for (const row of caseRows) {
      totalCases += 1;
      const queue = row.queue && row.queue.trim() ? row.queue.trim() : null;
      const bucket = ensureBucket(queue);
      bucket.total += 1;
      byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
      bucket.byStatus[row.status] = (bucket.byStatus[row.status] ?? 0) + 1;
      const priority: CasePriority = isCasePriority(row.priority) ? row.priority : "normal";
      byPriority[priority] += 1;
      bucket.byPriority[priority] += 1;
      const active = ACTIVE_CASE_STATUSES.has(row.status);
      const assigned = row.assigned_to && row.assigned_to.trim() ? row.assigned_to.trim() : null;
      if (active) {
        openCases += 1;
        bucket.open += 1;
        if (!assigned) {
          unassignedCases += 1;
          bucket.unassigned += 1;
        }
      }
      const dueMs = row.sla_due_at ? Date.parse(row.sla_due_at) : Number.NaN;
      const hasSla = !Number.isNaN(dueMs);
      if (hasSla) {
        overallSla.withSla += 1;
        bucket.sla.withSla += 1;
      }
      let slaOverdue = false;
      if (active) {
        if (!hasSla) {
          overallSla.openWithoutSla += 1;
          bucket.sla.openWithoutSla += 1;
        } else {
          overallSla.activeWithSla += 1;
          bucket.sla.activeWithSla += 1;
          if (dueMs < referenceNow) {
            slaOverdue = true;
            overallSla.overdue += 1;
            bucket.sla.overdue += 1;
          } else if (dueMs <= dueSoonMs) {
            overallSla.dueSoon += 1;
            bucket.sla.dueSoon += 1;
          }
        }
      } else if (hasSla) {
        const completedMs = Date.parse(row.closed_at ?? row.updated_at ?? row.created_at);
        if (!Number.isNaN(completedMs) && completedMs <= dueMs) {
          overallSla.completedOnTime += 1;
          bucket.sla.completedOnTime += 1;
        } else if (!Number.isNaN(completedMs)) {
          overallSla.breached += 1;
          bucket.sla.breached += 1;
        }
      }
      if (assigned) {
        const workload = ensureBucketAssignee(bucket, assigned);
        workload.totalCases += 1;
        if (active) workload.openCases += 1;
        if (active && slaOverdue) workload.overdueCases += 1;
        const global = ensureGlobalAssignee(assigned);
        global.queues.add(queue ?? "Unassigned");
        global.totalCases += 1;
        global.byPriority[priority] += 1;
        if (active) global.openCases += 1;
        if (active && slaOverdue) global.overdueCases += 1;
        if (active && hasSla && (global.nextSlaDueAt === null || dueMs < Date.parse(global.nextSlaDueAt))) {
          global.nextSlaDueAt = new Date(dueMs).toISOString();
        }
      }
    }

    const tasks = { total: 0, open: 0, inProgress: 0, done: 0, cancelled: 0, overdue: 0 };
    for (const row of taskRows) {
      tasks.total += 1;
      if (row.status === "open") tasks.open += 1;
      else if (row.status === "in_progress") tasks.inProgress += 1;
      else if (row.status === "done") tasks.done += 1;
      else if (row.status === "cancelled") tasks.cancelled += 1;
      const taskOpen = row.status === "open" || row.status === "in_progress";
      const dueMs = row.due_at ? Date.parse(row.due_at) : Number.NaN;
      const overdue = taskOpen && !Number.isNaN(dueMs) && dueMs < referenceNow;
      if (overdue) tasks.overdue += 1;
      const queue = row.case_queue && row.case_queue.trim() ? row.case_queue.trim() : null;
      const bucket = ensureBucket(queue);
      if (taskOpen) bucket.openTasks += 1;
      if (overdue) bucket.overdueTasks += 1;
      const assigned = row.assigned_to && row.assigned_to.trim() ? row.assigned_to.trim() : null;
      if (assigned) {
        const workload = ensureBucketAssignee(bucket, assigned);
        if (taskOpen) workload.openTasks += 1;
        if (overdue) workload.overdueTasks += 1;
        const global = ensureGlobalAssignee(assigned);
        global.queues.add(queue ?? "Unassigned");
        if (taskOpen) global.openTasks += 1;
        if (overdue) global.overdueTasks += 1;
        if (taskOpen && !Number.isNaN(dueMs) && dueMs >= referenceNow && (global.nextDueAt === null || dueMs < Date.parse(global.nextDueAt))) {
          global.nextDueAt = new Date(dueMs).toISOString();
        }
      }
    }

    const queues: CaseQueueSummary[] = [...buckets.values()]
      .map((bucket) => ({
        queue: bucket.queue,
        total: bucket.total,
        open: bucket.open,
        unassigned: bucket.unassigned,
        byStatus: bucket.byStatus,
        byPriority: bucket.byPriority,
        sla: finalizeSlaSummary(bucket.sla),
        openTasks: bucket.openTasks,
        overdueTasks: bucket.overdueTasks,
        assignees: [...bucket.assignees.entries()]
          .map(([assignee, workload]) => ({ assignee, ...workload }))
          .sort(
            (a, b) =>
              b.openCases + b.openTasks - (a.openCases + a.openTasks) ||
              b.totalCases - a.totalCases ||
              a.assignee.localeCompare(b.assignee),
          ),
      }))
      .sort(
        (a, b) =>
          Number(a.queue === null) - Number(b.queue === null) ||
          b.open - a.open ||
          b.total - a.total ||
          (a.queue ?? "").localeCompare(b.queue ?? ""),
      );
    const assignees: CaseAssigneeSummary[] = [...globalAssignees.values()]
      .map((entry) => ({
        assignee: entry.assignee,
        queues: [...entry.queues].sort(),
        totalCases: entry.totalCases,
        openCases: entry.openCases,
        overdueCases: entry.overdueCases,
        byPriority: entry.byPriority,
        openTasks: entry.openTasks,
        overdueTasks: entry.overdueTasks,
        nextDueAt: entry.nextDueAt,
        nextSlaDueAt: entry.nextSlaDueAt,
      }))
      .sort(
        (a, b) =>
          b.openCases + b.openTasks - (a.openCases + a.openTasks) ||
          b.overdueCases + b.overdueTasks - (a.overdueCases + a.overdueTasks) ||
          a.assignee.localeCompare(b.assignee),
      );

    return {
      totalCases,
      openCases,
      unassignedCases,
      byStatus,
      byPriority,
      sla: finalizeSlaSummary(overallSla),
      tasks,
      queues,
      assignees,
    };
  }

  /** Match a reference + email pair for the public portal (email is stored lower-case). */
  findCaseForApplicant(reference: string, email: string): CaseRecord | undefined {
    const record = this.getCaseByReference(reference);
    if (!record) return undefined;
    const normalized = normalizeEmail(email);
    if (!normalized || !record.contactEmail) return undefined;
    const expected = Buffer.from(record.contactEmail, "utf8");
    const provided = Buffer.from(normalized, "utf8");
    if (expected.length !== provided.length) return undefined;
    return crypto.timingSafeEqual(expected, provided) ? record : undefined;
  }

  publicCaseView(record: CaseRecord): PublicCaseView {
    const events = this.listEvents(record.id, "public").map((event) => ({
      at: event.at,
      type: event.type,
      ...(event.message ? { message: event.message } : {}),
      ...(event.fromStatus ? { fromStatus: event.fromStatus } : {}),
      ...(event.toStatus ? { toStatus: event.toStatus } : {}),
    }));
    const tasks = this.listTasks(record.id);
    const publicUpdatedAt = events.length > 0 ? events[events.length - 1]!.at : record.updatedAt;
    return {
      reference: record.reference,
      status: record.status,
      statusLabel: caseStatusLabel(record.status),
      ...(record.formTitle ? { formTitle: record.formTitle } : {}),
      submittedAt: record.createdAt,
      updatedAt: publicUpdatedAt,
      ...(record.closedAt ? { closedAt: record.closedAt } : {}),
      timeline: events,
      tasks: {
        total: tasks.length,
        open: tasks.filter((task) => task.status === "open" || task.status === "in_progress").length,
        done: tasks.filter((task) => task.status === "done").length,
      },
    };
  }
}

export type { CaseEventRecord, CaseRecord, CaseTaskRecord };
