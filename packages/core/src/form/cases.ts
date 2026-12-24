/** Canonical case statuses shared by the host store, admin UI and public case-status portal. */
export const CASE_STATUSES = [
  "received",
  "in_progress",
  "awaiting_information",
  "decision",
  "closed",
] as const;

export type CaseStatus = (typeof CASE_STATUSES)[number];

export const CASE_STATUS_LABELS: Record<CaseStatus, string> = {
  received: "Received",
  in_progress: "In progress",
  awaiting_information: "Awaiting information",
  decision: "Decision made",
  closed: "Closed",
};

export function isCaseStatus(value: unknown): value is CaseStatus {
  return typeof value === "string" && (CASE_STATUSES as readonly string[]).includes(value);
}

export function caseStatusLabel(status: string): string {
  if (isCaseStatus(status)) return CASE_STATUS_LABELS[status];
  return status
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ") || status;
}

export const CASE_TASK_STATUSES = ["open", "in_progress", "done", "cancelled"] as const;
export type CaseTaskStatus = (typeof CASE_TASK_STATUSES)[number];

export function isCaseTaskStatus(value: unknown): value is CaseTaskStatus {
  return typeof value === "string" && (CASE_TASK_STATUSES as readonly string[]).includes(value);
}

export const CASE_TASK_STATUS_LABELS: Record<CaseTaskStatus, string> = {
  open: "Open",
  in_progress: "In progress",
  done: "Done",
  cancelled: "Cancelled",
};

export const CASE_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type CasePriority = (typeof CASE_PRIORITIES)[number];

export function isCasePriority(value: unknown): value is CasePriority {
  return typeof value === "string" && (CASE_PRIORITIES as readonly string[]).includes(value);
}

export const CASE_PRIORITY_LABELS: Record<CasePriority, string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
  urgent: "Urgent",
};

/** Minimal case/task contract usable by host integrations and custom stores. */
export interface CaseRecord {
  id: string;
  reference: string;
  formId: string;
  formVersion: string;
  formTitle?: string;
  sessionId: string;
  contactEmail?: string;
  status: CaseStatus;
  queue?: string;
  assignedTo?: string;
  priority: CasePriority;
  slaDueAt?: string;
  escalatedAt?: string;
  escalationNote?: string;
  createdAt: string;
  updatedAt: string;
  closedAt?: string;
}

export interface CaseTaskRecord {
  id: string;
  caseId: string;
  title: string;
  description?: string;
  status: CaseTaskStatus;
  assignedTo?: string;
  dueAt?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export type CaseEventVisibility = "public" | "internal";
export type CaseEventType = "created" | "status_changed" | "note" | "assignment" | "escalation" | "task_created" | "task_updated";
export type CaseActorRole = "system" | "staff" | "applicant";

export interface CaseEventRecord {
  id: string;
  caseId: string;
  at: string;
  type: CaseEventType;
  visibility: CaseEventVisibility;
  actorRole: CaseActorRole;
  actorId?: string;
  actorEmail?: string;
  fromStatus?: CaseStatus;
  toStatus?: CaseStatus;
  message?: string;
  metadata?: Record<string, unknown>;
}
