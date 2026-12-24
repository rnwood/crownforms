import { isCasePriority, type CasePriority } from "./cases";
import type { FormDefinition } from "./model/types";

/**
 * Declarative case/task automation embedded in a converted form definition
 * (`metadata.extensions.caseAutomation`). The default host applies the case
 * defaults and initial tasks when a submission creates a case, and uses the
 * escalation policy for SLA processing. Importers (for example the Service
 * Designer process converter) write this shape; hand-authored forms may too.
 */
export interface CaseAutomationTaskDefinition {
  id?: string;
  title: string;
  description?: string;
  assignedTo?: string;
  queue?: string;
  priority?: CasePriority;
  /** Task due time in minutes relative to the case creation time. */
  dueOffsetMinutes?: number;
  /** Absolute ISO due date/timestamp. Takes precedence over `dueOffsetMinutes`. */
  dueAt?: string;
  extensions?: Record<string, unknown>;
}

export interface CaseAutomationEscalationTask {
  title: string;
  description?: string;
  assignedTo?: string;
  /** Follow-up task due time in minutes relative to when the escalation step fires. */
  dueOffsetMinutes?: number;
  dueAt?: string;
}

export interface CaseAutomationEscalationStepDefinition {
  id: string;
  label?: string;
  /** Minutes relative to the case SLA due time (negative before due, positive after due). */
  dueOffsetMinutes: number;
  note?: string;
  priority?: CasePriority;
  queue?: string | null;
  assignedTo?: string | null;
  email?: string;
  notify?: boolean;
  createTask?: CaseAutomationEscalationTask;
}

export interface CaseAutomationStageMapping {
  stageId: string;
  title?: string;
  kind?: string;
  sectionIds?: string[];
  taskIds?: string[];
  caseStatus?: string;
  sourceStageId?: string;
}

export interface CaseAutomationConfig {
  sourceProcessId?: string;
  sourceProcessName?: string;
  caseType?: string;
  queue?: string;
  assignedTo?: string;
  priority?: CasePriority;
  /** SLA duration in minutes from case creation. */
  slaMinutes?: number;
  tasks: CaseAutomationTaskDefinition[];
  escalationSteps: CaseAutomationEscalationStepDefinition[];
  /** Source vendor status name to canonical CrownForms case status. */
  statusMapping?: Record<string, string>;
  stageMap?: Record<string, CaseAutomationStageMapping>;
  extensions?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function cloneExtensions(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  try {
    return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function normalizeTask(raw: unknown): CaseAutomationTaskDefinition | undefined {
  if (!isRecord(raw)) return undefined;
  const title = text(raw.title, 200);
  if (!title) return undefined;
  const description = text(raw.description, 4000);
  const assignedTo = text(raw.assignedTo, 160);
  const queue = text(raw.queue, 120);
  const priority = raw.priority !== undefined && isCasePriority(raw.priority) ? raw.priority : undefined;
  const dueOffsetMinutes = finiteNumber(raw.dueOffsetMinutes);
  const dueAt = typeof raw.dueAt === "string" && !Number.isNaN(Date.parse(raw.dueAt)) ? raw.dueAt : undefined;
  const extensions = cloneExtensions(raw.extensions);
  return {
    ...(typeof raw.id === "string" && raw.id.trim() ? { id: raw.id.trim().slice(0, 160) } : {}),
    title,
    ...(description ? { description } : {}),
    ...(assignedTo ? { assignedTo } : {}),
    ...(queue ? { queue } : {}),
    ...(priority ? { priority } : {}),
    ...(dueOffsetMinutes !== undefined ? { dueOffsetMinutes } : {}),
    ...(dueAt ? { dueAt } : {}),
    ...(extensions ? { extensions } : {}),
  };
}

function normalizeEscalationStep(raw: unknown): CaseAutomationEscalationStepDefinition | undefined {
  if (!isRecord(raw)) return undefined;
  const id = text(raw.id, 80);
  const dueOffsetMinutes = finiteNumber(raw.dueOffsetMinutes);
  if (!id || dueOffsetMinutes === undefined || dueOffsetMinutes < -525_600 || dueOffsetMinutes > 525_600) {
    return undefined;
  }
  const label = text(raw.label, 120);
  const note = text(raw.note, 1000);
  const priority = raw.priority !== undefined && isCasePriority(raw.priority) ? raw.priority : undefined;
  const email = text(raw.email, 320);
  let createTask: CaseAutomationEscalationTask | undefined;
  if (isRecord(raw.createTask)) {
    const title = text(raw.createTask.title, 200);
    if (title) {
      const description = text(raw.createTask.description, 4000);
      const assignedTo = text(raw.createTask.assignedTo, 160);
      const taskDueOffset = finiteNumber(raw.createTask.dueOffsetMinutes);
      const dueAt =
        typeof raw.createTask.dueAt === "string" && !Number.isNaN(Date.parse(raw.createTask.dueAt))
          ? raw.createTask.dueAt
          : undefined;
      createTask = {
        title,
        ...(description ? { description } : {}),
        ...(assignedTo ? { assignedTo } : {}),
        ...(taskDueOffset !== undefined ? { dueOffsetMinutes: taskDueOffset } : {}),
        ...(dueAt ? { dueAt } : {}),
      };
    }
  }
  return {
    id,
    ...(label ? { label } : {}),
    dueOffsetMinutes,
    ...(note ? { note } : {}),
    ...(priority ? { priority } : {}),
    ...(raw.queue === null ? { queue: null } : typeof raw.queue === "string" && raw.queue.trim() ? { queue: raw.queue.trim().slice(0, 120) } : {}),
    ...(raw.assignedTo === null
      ? { assignedTo: null }
      : typeof raw.assignedTo === "string" && raw.assignedTo.trim()
        ? { assignedTo: raw.assignedTo.trim().slice(0, 160) }
        : {}),
    ...(email ? { email } : {}),
    ...(typeof raw.notify === "boolean" ? { notify: raw.notify } : {}),
    ...(createTask ? { createTask } : {}),
  };
}

function normalizeStageMap(raw: unknown): Record<string, CaseAutomationStageMapping> | undefined {
  if (!isRecord(raw)) return undefined;
  const output: Record<string, CaseAutomationStageMapping> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isRecord(value) || typeof value.stageId !== "string" || !value.stageId.trim()) continue;
    const sectionIds = Array.isArray(value.sectionIds)
      ? value.sectionIds.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
      : undefined;
    const taskIds = Array.isArray(value.taskIds)
      ? value.taskIds.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
      : undefined;
    output[key] = {
      stageId: value.stageId.trim(),
      ...(typeof value.title === "string" && value.title.trim() ? { title: value.title.trim() } : {}),
      ...(typeof value.kind === "string" && value.kind.trim() ? { kind: value.kind.trim() } : {}),
      ...(sectionIds && sectionIds.length ? { sectionIds } : {}),
      ...(taskIds && taskIds.length ? { taskIds } : {}),
      ...(typeof value.caseStatus === "string" && value.caseStatus.trim() ? { caseStatus: value.caseStatus.trim() } : {}),
      ...(typeof value.sourceStageId === "string" && value.sourceStageId.trim()
        ? { sourceStageId: value.sourceStageId.trim() }
        : {}),
    };
  }
  return Object.keys(output).length > 0 ? output : undefined;
}

/**
 * Normalise raw case automation metadata. Unknown/invalid entries are dropped
 * (the converter/host leaves the original vendor payload in extensions).
 */
export function normalizeCaseAutomationConfig(raw: unknown): CaseAutomationConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const tasks = Array.isArray(raw.tasks)
    ? raw.tasks.map(normalizeTask).filter((task): task is CaseAutomationTaskDefinition => Boolean(task))
    : [];
  const escalationSteps = Array.isArray(raw.escalationSteps)
    ? raw.escalationSteps
        .map(normalizeEscalationStep)
        .filter((step): step is CaseAutomationEscalationStepDefinition => Boolean(step))
    : [];
  const statusMapping: Record<string, string> = {};
  if (isRecord(raw.statusMapping)) {
    for (const [key, value] of Object.entries(raw.statusMapping)) {
      if (key.trim() && typeof value === "string" && value.trim()) statusMapping[key.trim()] = value.trim();
    }
  }
  const stageMap = normalizeStageMap(raw.stageMap);
  const extensions = cloneExtensions(raw.extensions);
  const sourceProcessId = text(raw.sourceProcessId, 200);
  const sourceProcessName = text(raw.sourceProcessName, 200);
  const caseType = text(raw.caseType, 160);
  const queue = text(raw.queue, 120);
  const assignedTo = text(raw.assignedTo, 160);
  const priority = raw.priority !== undefined && isCasePriority(raw.priority) ? raw.priority : undefined;
  const slaMinutesRaw = finiteNumber(raw.slaMinutes);
  const slaMinutes = slaMinutesRaw !== undefined && slaMinutesRaw >= 0 ? slaMinutesRaw : undefined;
  return {
    ...(sourceProcessId ? { sourceProcessId } : {}),
    ...(sourceProcessName ? { sourceProcessName } : {}),
    ...(caseType ? { caseType } : {}),
    ...(queue ? { queue } : {}),
    ...(assignedTo ? { assignedTo } : {}),
    ...(priority ? { priority } : {}),
    ...(slaMinutes !== undefined ? { slaMinutes } : {}),
    tasks,
    escalationSteps,
    ...(Object.keys(statusMapping).length > 0 ? { statusMapping } : {}),
    ...(stageMap ? { stageMap } : {}),
    ...(extensions ? { extensions } : {}),
  };
}

/** Read the normalised case automation configuration from a form definition, if present. */
export function getCaseAutomationConfig(definition: FormDefinition | null | undefined): CaseAutomationConfig | undefined {
  return normalizeCaseAutomationConfig(definition?.metadata?.extensions?.caseAutomation);
}

/** True when the configuration has anything for the host to apply at case creation or SLA time. */
export function hasCaseAutomationEffects(config: CaseAutomationConfig | undefined): boolean {
  if (!config) return false;
  return Boolean(
    config.queue ||
      config.assignedTo ||
      config.priority ||
      config.slaMinutes !== undefined ||
      config.tasks.length > 0 ||
      config.escalationSteps.length > 0,
  );
}
