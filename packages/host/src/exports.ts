import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FormAuthorityStore, UploadedFileMetadata } from "@crownforms/server";
import type { HostAuditLog } from "./security";
import type { PiiPolicy } from "./pii";
import {
  buildSubmissionExport,
  safeFilename,
  type SubmissionExportFormat,
  type SubmissionExportFilters,
} from "./submission-export";

interface MinimalDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

export type ExportScheduleFrequency = "manual" | "daily" | "weekly" | "monthly";
export type ExportRunTrigger = "manual" | "scheduled";
export type ExportRunStatus = "success" | "failed";

export interface ExportSchedule {
  id: string;
  name: string;
  format: SubmissionExportFormat;
  formId?: string;
  from?: string;
  to?: string;
  frequency: ExportScheduleFrequency;
  hourUtc: number;
  dayOfWeek?: number;
  dayOfMonth?: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  nextRunAt: string | null;
  lastRunAt?: string;
  lastStatus?: ExportRunStatus;
  lastError?: string;
}

export interface ExportScheduleInput {
  name: string;
  format: SubmissionExportFormat;
  formId?: string;
  from?: string;
  to?: string;
  frequency?: ExportScheduleFrequency;
  hourUtc?: number;
  dayOfWeek?: number;
  dayOfMonth?: number;
  enabled?: boolean;
}

export type ExportSchedulePatch = Partial<ExportScheduleInput>;

export interface ExportRun {
  id: string;
  scheduleId: string;
  scheduleName: string;
  trigger: ExportRunTrigger;
  format: SubmissionExportFormat;
  status: ExportRunStatus;
  startedAt: string;
  finishedAt: string;
  filename?: string;
  sizeBytes?: number;
  rowCount?: number;
  filesIncluded?: number;
  filesMissing?: number;
  error?: string;
  createdBy?: string;
}

interface ScheduleRow {
  id: string;
  name: string;
  format: string;
  form_id: string | null;
  from_ts: string | null;
  to_ts: string | null;
  frequency: string;
  hour_utc: number;
  day_of_week: number | null;
  day_of_month: number | null;
  enabled: number;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: string | null;
  last_error: string | null;
}

interface RunRow {
  id: string;
  schedule_id: string;
  schedule_name: string;
  trigger_type: string;
  format: string;
  status: string;
  started_at: string;
  finished_at: string;
  filename: string | null;
  size_bytes: number | null;
  row_count: number | null;
  files_included: number | null;
  files_missing: number | null;
  error: string | null;
  created_by: string | null;
}

const EXPORT_FORMATS: readonly SubmissionExportFormat[] = ["csv", "json", "manifest", "zip"];
const EXPORT_FREQUENCIES: readonly ExportScheduleFrequency[] = ["manual", "daily", "weekly", "monthly"];

function normalizeIsoFilter(value: unknown, field: "from" | "to"): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`${field} must be an ISO timestamp or date string.`);
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  if (trimmed.length > 64 || Number.isNaN(Date.parse(trimmed))) {
    throw new Error(`${field} must be an ISO timestamp or date string.`);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return field === "from" ? `${trimmed}T00:00:00.000Z` : `${trimmed}T23:59:59.999Z`;
  }
  return trimmed;
}

function normalizeScheduleFields(input: ExportScheduleInput): {
  name: string;
  format: SubmissionExportFormat;
  formId?: string;
  from?: string;
  to?: string;
  frequency: ExportScheduleFrequency;
  hourUtc: number;
  dayOfWeek?: number;
  dayOfMonth?: number;
  enabled: boolean;
} {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 1 || name.length > 120) throw new Error("name must be 1-120 characters.");
  const format = input.format;
  if (!EXPORT_FORMATS.includes(format)) throw new Error('format must be "csv", "json", "manifest" or "zip".');
  const formId = typeof input.formId === "string" && input.formId.trim() !== "" ? input.formId.trim() : undefined;
  if (formId && formId.length > 180) throw new Error("formId is too long.");
  const from = normalizeIsoFilter(input.from, "from");
  const to = normalizeIsoFilter(input.to, "to");
  const frequency = input.frequency ?? "manual";
  if (!EXPORT_FREQUENCIES.includes(frequency)) {
    throw new Error('frequency must be "manual", "daily", "weekly" or "monthly".');
  }
  const hourUtc = input.hourUtc ?? 2;
  if (!Number.isInteger(hourUtc) || hourUtc < 0 || hourUtc > 23) {
    throw new Error("hourUtc must be an integer between 0 and 23.");
  }
  let dayOfWeek = input.dayOfWeek;
  let dayOfMonth = input.dayOfMonth;
  if (frequency === "weekly") {
    dayOfWeek = dayOfWeek ?? 1;
    if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) {
      throw new Error("dayOfWeek must be an integer between 0 (Sunday) and 6 (Saturday).");
    }
  } else {
    dayOfWeek = undefined;
  }
  if (frequency === "monthly") {
    dayOfMonth = dayOfMonth ?? 1;
    if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 28) {
      throw new Error("dayOfMonth must be an integer between 1 and 28.");
    }
  } else {
    dayOfMonth = undefined;
  }
  const enabled = input.enabled !== false;
  return {
    name,
    format,
    ...(formId ? { formId } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    frequency,
    hourUtc,
    ...(dayOfWeek !== undefined ? { dayOfWeek } : {}),
    ...(dayOfMonth !== undefined ? { dayOfMonth } : {}),
    enabled,
  };
}

/** Compute the next UTC run for a schedule, or null for disabled/manual schedules. */
export function computeNextExportRun(
  schedule: Pick<ExportSchedule, "enabled" | "frequency" | "hourUtc" | "dayOfWeek" | "dayOfMonth">,
  from: Date,
): string | null {
  if (!schedule.enabled || schedule.frequency === "manual") return null;
  const hour = schedule.hourUtc;
  if (schedule.frequency === "daily") {
    const candidate = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), hour, 0, 0, 0));
    if (candidate.getTime() <= from.getTime()) candidate.setUTCDate(candidate.getUTCDate() + 1);
    return candidate.toISOString();
  }
  if (schedule.frequency === "weekly") {
    const targetDay = schedule.dayOfWeek ?? 1;
    const candidate = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), hour, 0, 0, 0));
    const daysAhead = (targetDay - candidate.getUTCDay() + 7) % 7;
    candidate.setUTCDate(candidate.getUTCDate() + daysAhead);
    if (candidate.getTime() <= from.getTime()) candidate.setUTCDate(candidate.getUTCDate() + 7);
    return candidate.toISOString();
  }
  // monthly
  const day = schedule.dayOfMonth ?? 1;
  const candidate = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), day, hour, 0, 0, 0));
  if (candidate.getTime() <= from.getTime()) {
    candidate.setUTCFullYear(from.getUTCFullYear(), from.getUTCMonth() + 1, day);
  }
  return candidate.toISOString();
}

export function validateExportScheduleInput(input: ExportScheduleInput): ExportScheduleInput {
  return normalizeScheduleFields(input);
}

function rowToSchedule(row: ScheduleRow): ExportSchedule {
  return {
    id: row.id,
    name: row.name,
    format: row.format as SubmissionExportFormat,
    ...(row.form_id ? { formId: row.form_id } : {}),
    ...(row.from_ts ? { from: row.from_ts } : {}),
    ...(row.to_ts ? { to: row.to_ts } : {}),
    frequency: row.frequency as ExportScheduleFrequency,
    hourUtc: Number(row.hour_utc),
    ...(row.day_of_week !== null ? { dayOfWeek: Number(row.day_of_week) } : {}),
    ...(row.day_of_month !== null ? { dayOfMonth: Number(row.day_of_month) } : {}),
    enabled: Number(row.enabled) === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.created_by ? { createdBy: row.created_by } : {}),
    nextRunAt: row.next_run_at,
    ...(row.last_run_at ? { lastRunAt: row.last_run_at } : {}),
    ...(row.last_status ? { lastStatus: row.last_status as ExportRunStatus } : {}),
    ...(row.last_error ? { lastError: row.last_error } : {}),
  };
}

function rowToRun(row: RunRow): ExportRun {
  return {
    id: row.id,
    scheduleId: row.schedule_id,
    scheduleName: row.schedule_name,
    trigger: row.trigger_type as ExportRunTrigger,
    format: row.format as SubmissionExportFormat,
    status: row.status as ExportRunStatus,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    ...(row.filename ? { filename: row.filename } : {}),
    ...(row.size_bytes !== null ? { sizeBytes: Number(row.size_bytes) } : {}),
    ...(row.row_count !== null ? { rowCount: Number(row.row_count) } : {}),
    ...(row.files_included !== null ? { filesIncluded: Number(row.files_included) } : {}),
    ...(row.files_missing !== null ? { filesMissing: Number(row.files_missing) } : {}),
    ...(row.error ? { error: row.error } : {}),
    ...(row.created_by ? { createdBy: row.created_by } : {}),
  };
}

/**
 * Synchronous store for saved export filters and scheduled exports. Works with
 * SQLite and the PostgreSQL sync bridge (no SQLite-only SQL).
 */
export class ExportScheduleStore {
  private readonly db: MinimalDb;

  constructor(database: unknown) {
    this.db = database as MinimalDb;
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS export_schedules (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          format TEXT NOT NULL,
          form_id TEXT,
          from_ts TEXT,
          to_ts TEXT,
          frequency TEXT NOT NULL,
          hour_utc INTEGER NOT NULL DEFAULT 2,
          day_of_week INTEGER,
          day_of_month INTEGER,
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          created_by TEXT,
          next_run_at TEXT,
          last_run_at TEXT,
          last_status TEXT,
          last_error TEXT
        )`,
      )
      .run();
    this.db
      .prepare("CREATE INDEX IF NOT EXISTS export_schedules_due ON export_schedules (enabled, next_run_at)")
      .run();
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS export_runs (
          id TEXT PRIMARY KEY,
          schedule_id TEXT NOT NULL,
          schedule_name TEXT NOT NULL,
          trigger_type TEXT NOT NULL,
          format TEXT NOT NULL,
          status TEXT NOT NULL,
          started_at TEXT NOT NULL,
          finished_at TEXT NOT NULL,
          filename TEXT,
          size_bytes INTEGER,
          row_count INTEGER,
          files_included INTEGER,
          files_missing INTEGER,
          error TEXT,
          created_by TEXT
        )`,
      )
      .run();
    this.db
      .prepare("CREATE INDEX IF NOT EXISTS export_runs_schedule ON export_runs (schedule_id, started_at DESC)")
      .run();
  }

  listSchedules(): ExportSchedule[] {
    return (
      this.db.prepare("SELECT * FROM export_schedules ORDER BY lower(name), id").all() as unknown as ScheduleRow[]
    ).map(rowToSchedule);
  }

  getSchedule(id: string): ExportSchedule | undefined {
    const row = this.db.prepare("SELECT * FROM export_schedules WHERE id = ?").get(id) as ScheduleRow | undefined;
    return row ? rowToSchedule(row) : undefined;
  }

  createSchedule(input: ExportScheduleInput, now: string, createdBy?: string): ExportSchedule {
    const normalized = normalizeScheduleFields(input);
    const id = crypto.randomUUID();
    const nextRunAt = normalized.enabled
      ? computeNextExportRun(
          {
            enabled: normalized.enabled,
            frequency: normalized.frequency,
            hourUtc: normalized.hourUtc,
            ...(normalized.dayOfWeek !== undefined ? { dayOfWeek: normalized.dayOfWeek } : {}),
            ...(normalized.dayOfMonth !== undefined ? { dayOfMonth: normalized.dayOfMonth } : {}),
          },
          new Date(now),
        )
      : null;
    this.db
      .prepare(
        `INSERT INTO export_schedules
          (id, name, format, form_id, from_ts, to_ts, frequency, hour_utc, day_of_week, day_of_month, enabled,
           created_at, updated_at, created_by, next_run_at, last_run_at, last_status, last_error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`,
      )
      .run(
        id,
        normalized.name,
        normalized.format,
        normalized.formId ?? null,
        normalized.from ?? null,
        normalized.to ?? null,
        normalized.frequency,
        normalized.hourUtc,
        normalized.dayOfWeek ?? null,
        normalized.dayOfMonth ?? null,
        normalized.enabled ? 1 : 0,
        now,
        now,
        createdBy ?? null,
        nextRunAt,
      );
    return this.getSchedule(id)!;
  }

  updateSchedule(id: string, patch: ExportSchedulePatch, now: string): ExportSchedule | undefined {
    const existing = this.getSchedule(id);
    if (!existing) return undefined;
    const merged: ExportScheduleInput = {
      name: patch.name ?? existing.name,
      format: patch.format ?? existing.format,
      ...(patch.formId !== undefined ? { formId: patch.formId } : existing.formId ? { formId: existing.formId } : {}),
      ...(patch.from !== undefined ? { from: patch.from } : existing.from ? { from: existing.from } : {}),
      ...(patch.to !== undefined ? { to: patch.to } : existing.to ? { to: existing.to } : {}),
      frequency: patch.frequency ?? existing.frequency,
      hourUtc: patch.hourUtc ?? existing.hourUtc,
      ...(patch.dayOfWeek !== undefined
        ? { dayOfWeek: patch.dayOfWeek }
        : existing.dayOfWeek !== undefined
          ? { dayOfWeek: existing.dayOfWeek }
          : {}),
      ...(patch.dayOfMonth !== undefined
        ? { dayOfMonth: patch.dayOfMonth }
        : existing.dayOfMonth !== undefined
          ? { dayOfMonth: existing.dayOfMonth }
          : {}),
      enabled: patch.enabled ?? existing.enabled,
    };
    // Explicit null clears a filter in PATCH bodies.
    if ((patch as { formId?: unknown }).formId === null) delete merged.formId;
    if ((patch as { from?: unknown }).from === null) delete merged.from;
    if ((patch as { to?: unknown }).to === null) delete merged.to;
    const normalized = normalizeScheduleFields(merged);
    const nextRunAt = normalized.enabled
      ? computeNextExportRun(
          {
            enabled: normalized.enabled,
            frequency: normalized.frequency,
            hourUtc: normalized.hourUtc,
            ...(normalized.dayOfWeek !== undefined ? { dayOfWeek: normalized.dayOfWeek } : {}),
            ...(normalized.dayOfMonth !== undefined ? { dayOfMonth: normalized.dayOfMonth } : {}),
          },
          new Date(now),
        )
      : null;
    this.db
      .prepare(
        `UPDATE export_schedules SET
           name = ?, format = ?, form_id = ?, from_ts = ?, to_ts = ?, frequency = ?, hour_utc = ?,
           day_of_week = ?, day_of_month = ?, enabled = ?, updated_at = ?, next_run_at = ?
         WHERE id = ?`,
      )
      .run(
        normalized.name,
        normalized.format,
        normalized.formId ?? null,
        normalized.from ?? null,
        normalized.to ?? null,
        normalized.frequency,
        normalized.hourUtc,
        normalized.dayOfWeek ?? null,
        normalized.dayOfMonth ?? null,
        normalized.enabled ? 1 : 0,
        now,
        nextRunAt,
        id,
      );
    return this.getSchedule(id);
  }

  deleteSchedule(id: string): boolean {
    const result = this.db.prepare("DELETE FROM export_schedules WHERE id = ?").run(id) as { changes?: number };
    return Number(result?.changes ?? 0) > 0;
  }

  listDueSchedules(now: string): ExportSchedule[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM export_schedules
           WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
           ORDER BY next_run_at ASC, id ASC`,
        )
        .all(now) as unknown as ScheduleRow[]
    ).map(rowToSchedule);
  }

  /** Atomically advance next_run_at only if it still equals the expected value. */
  claimScheduleRun(id: string, expectedNextRunAt: string, nextRunAt: string): boolean {
    const result = this.db
      .prepare(
        "UPDATE export_schedules SET next_run_at = ? WHERE id = ? AND enabled = 1 AND next_run_at = ?",
      )
      .run(nextRunAt, id, expectedNextRunAt) as { changes?: number };
    return Number(result?.changes ?? 0) > 0;
  }

  recordRunResult(
    id: string,
    result: { at: string; status: ExportRunStatus; error?: string; nextRunAt?: string | null },
  ): void {
    if (result.nextRunAt !== undefined) {
      this.db
        .prepare(
          "UPDATE export_schedules SET last_run_at = ?, last_status = ?, last_error = ?, next_run_at = ? WHERE id = ?",
        )
        .run(result.at, result.status, result.error ?? null, result.nextRunAt, id);
      return;
    }
    this.db
      .prepare("UPDATE export_schedules SET last_run_at = ?, last_status = ?, last_error = ? WHERE id = ?")
      .run(result.at, result.status, result.error ?? null, id);
  }

  createRun(run: ExportRun): ExportRun {
    this.db
      .prepare(
        `INSERT INTO export_runs
          (id, schedule_id, schedule_name, trigger_type, format, status, started_at, finished_at,
           filename, size_bytes, row_count, files_included, files_missing, error, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.id,
        run.scheduleId,
        run.scheduleName,
        run.trigger,
        run.format,
        run.status,
        run.startedAt,
        run.finishedAt,
        run.filename ?? null,
        run.sizeBytes ?? null,
        run.rowCount ?? null,
        run.filesIncluded ?? null,
        run.filesMissing ?? null,
        run.error ?? null,
        run.createdBy ?? null,
      );
    return this.getRun(run.id)!;
  }

  getRun(id: string): ExportRun | undefined {
    const row = this.db.prepare("SELECT * FROM export_runs WHERE id = ?").get(id) as RunRow | undefined;
    return row ? rowToRun(row) : undefined;
  }

  listRuns(options: { scheduleId?: string; limit?: number } = {}): ExportRun[] {
    const limit = Math.max(1, Math.min(1000, Math.floor(options.limit ?? 50)));
    const rows = options.scheduleId
      ? (this.db
          .prepare("SELECT * FROM export_runs WHERE schedule_id = ? ORDER BY started_at DESC, id DESC LIMIT ?")
          .all(options.scheduleId, limit) as unknown as RunRow[])
      : (this.db
          .prepare("SELECT * FROM export_runs ORDER BY started_at DESC, id DESC LIMIT ?")
          .all(limit) as unknown as RunRow[]);
    return rows.map(rowToRun);
  }

  deleteRun(id: string): boolean {
    const result = this.db.prepare("DELETE FROM export_runs WHERE id = ?").run(id) as { changes?: number };
    return Number(result?.changes ?? 0) > 0;
  }
}

export interface RunExportScheduleDeps {
  schedules: ExportScheduleStore;
  store: Required<Pick<FormAuthorityStore, "listSubmissions" | "getFormVersion">>;
  directory: string;
  now: () => Date;
  readUpload?: (id: string) => Promise<{ metadata: UploadedFileMetadata; data: Uint8Array } | undefined>;
  readUploadMetadata?: (id: string) => Promise<UploadedFileMetadata | undefined>;
  resolvePiiPolicy?: (formId: string) => PiiPolicy | undefined;
  audit?: HostAuditLog | null;
}

/** Execute a saved export immediately, write its archive under `directory`, and record the run. */
export async function runExportSchedule(
  deps: RunExportScheduleDeps,
  schedule: ExportSchedule,
  trigger: ExportRunTrigger,
  actor?: { id: string; email?: string },
): Promise<ExportRun> {
  const startedAt = deps.now().toISOString();
  const runId = crypto.randomUUID();
  try {
    fs.mkdirSync(deps.directory, { recursive: true, mode: 0o700 });
    const filters: SubmissionExportFilters = {
      ...(schedule.formId ? { formId: schedule.formId } : {}),
      ...(schedule.from ? { from: schedule.from } : {}),
      ...(schedule.to ? { to: schedule.to } : {}),
    };
    const result = await buildSubmissionExport({
      store: deps.store,
      format: schedule.format,
      filters,
      exportedAt: startedAt,
      ...(deps.readUpload ? { readUpload: deps.readUpload } : {}),
      ...(deps.readUploadMetadata ? { readUploadMetadata: deps.readUploadMetadata } : {}),
      ...(deps.resolvePiiPolicy ? { resolvePiiPolicy: deps.resolvePiiPolicy } : {}),
    });
    const bytes = typeof result.body === "string" ? Buffer.from(result.body, "utf8") : Buffer.from(result.body);
    const baseName = `schedule-${safeFilename(schedule.id)}-${result.filename}`;
    let filename = baseName;
    let suffix = 1;
    while (fs.existsSync(path.join(deps.directory, filename))) {
      const dot = baseName.lastIndexOf(".");
      filename = dot > 0 ? `${baseName.slice(0, dot)}-${suffix}${baseName.slice(dot)}` : `${baseName}-${suffix}`;
      suffix += 1;
    }
    fs.writeFileSync(path.join(deps.directory, filename), bytes, { mode: 0o600 });
    const finishedAt = deps.now().toISOString();
    const run = deps.schedules.createRun({
      id: runId,
      scheduleId: schedule.id,
      scheduleName: schedule.name,
      trigger,
      format: schedule.format,
      status: "success",
      startedAt,
      finishedAt,
      filename,
      sizeBytes: bytes.byteLength,
      rowCount: result.count,
      ...(result.manifest
        ? { filesIncluded: result.manifest.filesIncluded, filesMissing: result.manifest.filesMissing }
        : {}),
      ...(actor ? { createdBy: actor.id } : {}),
    });
    deps.schedules.recordRunResult(schedule.id, {
      at: finishedAt,
      status: "success",
    });
    deps.audit?.append(
      {
        ...(actor?.id ? { actorId: actor.id } : {}),
        ...(actor?.email ? { actorEmail: actor.email } : {}),
        action: "exports.run",
        target: schedule.id,
        status: 200,
        metadata: {
          scheduleId: schedule.id,
          scheduleName: schedule.name,
          trigger,
          format: schedule.format,
          status: "success",
          filename,
          sizeBytes: bytes.byteLength,
          count: result.count,
          pii: result.pii,
          ...(result.manifest
            ? { filesIncluded: result.manifest.filesIncluded, filesMissing: result.manifest.filesMissing }
            : {}),
        },
      },
      finishedAt,
    );
    return run;
  } catch (error) {
    const finishedAt = deps.now().toISOString();
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    const run = deps.schedules.createRun({
      id: runId,
      scheduleId: schedule.id,
      scheduleName: schedule.name,
      trigger,
      format: schedule.format,
      status: "failed",
      startedAt,
      finishedAt,
      error: message,
      ...(actor ? { createdBy: actor.id } : {}),
    });
    deps.schedules.recordRunResult(schedule.id, {
      at: finishedAt,
      status: "failed",
      error: message,
    });
    deps.audit?.append(
      {
        ...(actor?.id ? { actorId: actor.id } : {}),
        ...(actor?.email ? { actorEmail: actor.email } : {}),
        action: "exports.run",
        target: schedule.id,
        status: 500,
        metadata: {
          scheduleId: schedule.id,
          scheduleName: schedule.name,
          trigger,
          format: schedule.format,
          status: "failed",
          error: message,
        },
      },
      finishedAt,
    );
    return run;
  }
}
