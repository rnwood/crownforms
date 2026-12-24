import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type * as NodeSqlite from "node:sqlite";
import type {
  AuthoritativeConfirmation,
  AuthoritativeSessionRecord,
  FormDefinition,
  FormSubmitPayload,
} from "@crownforms/core";
import {
  FormAuthorityVersionConflictError,
  type FormAuthorityAdminCounts,
  type FormAuthorityDeleteSessionsOptions,
  type FormAuthorityListOutboxOptions,
  type FormAuthorityListResult,
  type FormAuthorityListSessionsOptions,
  type FormAuthorityListSubmissionsOptions,
  type FormAuthorityOutboxClaimOptions,
  type FormAuthorityOutboxEvent,
  type FormAuthorityOutboxEventInput,
  type FormAuthorityOutboxFailure,
  type FormAuthorityRetentionRollup,
  type FormAuthoritySaveSessionOptions,
  type FormAuthoritySessionSummary,
  type FormAuthorityStore,
  type FormAuthoritySubmissionCommit,
  type FormAuthoritySubmissionRecord,
  type PublishedFormVersion,
} from "@crownforms/server";

/** Minimal synchronous statement surface shared by `node:sqlite` and the PostgreSQL sync bridge. */
export interface SqliteCompatibleStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): unknown;
}

/** Minimal synchronous database surface used by the default host stores. */
export interface SqliteCompatibleDatabase {
  prepare(sql: string): SqliteCompatibleStatement;
  exec(sql: string): unknown;
  close(): void;
}

export interface SqliteFormAuthorityStoreOptions {
  /** SQLite database path, or ":memory:" for an in-memory database. */
  filename: string;
  /**
   * Optional pre-opened synchronous database connection (for example the
   * PostgreSQL sync bridge). When supplied, `filename` is used for display and
   * backup-directory defaults only and no SQLite file is opened.
   */
  database?: SqliteCompatibleDatabase;
  /** Milliseconds to wait for a write lock (default 5000). */
  busyTimeoutMs?: number;
  /** WAL synchronous mode (default "FULL" for authoritative writes). */
  synchronous?: "FULL" | "NORMAL";
}

// tsup/esbuild rewrites `node:` imports for built-in modules; load node:sqlite
// through createRequire so the emitted ESM keeps the required `node:` prefix.
const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as typeof NodeSqlite;

const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE form_versions (
    form_id TEXT NOT NULL,
    version TEXT NOT NULL,
    hash TEXT NOT NULL,
    definition_json TEXT NOT NULL,
    published_at TEXT NOT NULL,
    PRIMARY KEY (form_id, version)
  );

  CREATE TABLE form_current (
    form_id TEXT PRIMARY KEY,
    version TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (form_id, version) REFERENCES form_versions (form_id, version)
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    form_id TEXT NOT NULL,
    form_version TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    status TEXT NOT NULL,
    revision INTEGER NOT NULL,
    record_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    submitted_at TEXT,
    FOREIGN KEY (form_id, form_version) REFERENCES form_versions (form_id, version)
  );

  CREATE INDEX sessions_owner_idx ON sessions (owner_id);
  CREATE INDEX sessions_status_updated_idx ON sessions (status, updated_at);

  CREATE TABLE submissions (
    session_id TEXT PRIMARY KEY,
    form_id TEXT NOT NULL,
    form_version TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    reference TEXT NOT NULL,
    idempotency_key TEXT,
    payload_json TEXT NOT NULL,
    confirmation_json TEXT NOT NULL,
    submitted_at TEXT NOT NULL
  );

  CREATE INDEX submissions_form_idx ON submissions (form_id, submitted_at);
  CREATE INDEX submissions_reference_idx ON submissions (reference);

  CREATE TABLE outbox_events (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    session_id TEXT NOT NULL,
    data_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    available_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    locked_at TEXT,
    delivered_at TEXT,
    last_error TEXT
  );

  CREATE INDEX outbox_events_pending_idx ON outbox_events (status, available_at, created_at);
  `,
];

interface FormVersionRow {
  form_id: string;
  version: string;
  hash: string;
  definition_json: string;
  published_at: string;
}

interface SessionRow {
  record_json: string;
}

interface SubmissionRow {
  session_id: string;
  form_id: string;
  form_version: string;
  owner_id: string;
  reference: string;
  idempotency_key: string | null;
  payload_json: string;
  confirmation_json: string;
  submitted_at: string;
}

interface OutboxRow {
  id: string;
  type: string;
  session_id: string;
  data_json: string;
  created_at: string;
  available_at: string;
  attempts: number;
  status: FormAuthorityOutboxEvent["status"];
  locked_at: string | null;
  delivered_at: string | null;
  last_error: string | null;
}

function toPublishedFormVersion(row: FormVersionRow): PublishedFormVersion {
  return {
    formId: row.form_id,
    version: row.version,
    hash: row.hash,
    definition: JSON.parse(row.definition_json) as FormDefinition,
    publishedAt: row.published_at,
  };
}

function toSubmissionRecord(row: SubmissionRow): FormAuthoritySubmissionRecord {
  return {
    sessionId: row.session_id,
    formId: row.form_id,
    formVersion: row.form_version,
    ownerId: row.owner_id,
    reference: row.reference,
    ...(row.idempotency_key !== null ? { idempotencyKey: row.idempotency_key } : {}),
    payload: JSON.parse(row.payload_json) as FormSubmitPayload,
    confirmation: JSON.parse(row.confirmation_json) as AuthoritativeConfirmation,
    submittedAt: row.submitted_at,
  };
}

function toOutboxEvent(row: OutboxRow, overrides: Partial<FormAuthorityOutboxEvent> = {}): FormAuthorityOutboxEvent {
  return {
    id: row.id,
    type: row.type,
    sessionId: row.session_id,
    data: JSON.parse(row.data_json) as unknown,
    createdAt: row.created_at,
    availableAt: row.available_at,
    attempts: row.attempts,
    status: row.status,
    ...(row.locked_at !== null ? { lockedAt: row.locked_at } : {}),
    ...(row.delivered_at !== null ? { deliveredAt: row.delivered_at } : {}),
    ...(row.last_error !== null ? { lastError: row.last_error } : {}),
    ...overrides,
  };
}

/**
 * SQLite-backed authoritative store for the default CrownForms host.
 *
 * Uses Node's built-in `node:sqlite` (WAL + foreign keys), optimistic revision
 * checks, transactional submission/idempotency/outbox commits and built-in
 * schema migrations. Not intended for multi-process writers or network shares;
 * use a PostgreSQL adapter for horizontally scaled deployments.
 */
export class SqliteFormAuthorityStore implements FormAuthorityStore {
  readonly filename: string;
  private readonly db: NodeSqlite.DatabaseSync;
  private closed = false;

  /** Shared SQLite connection used by host auth/access tables. */
  get database(): NodeSqlite.DatabaseSync {
    this.assertOpen();
    return this.db;
  }

  constructor(options: SqliteFormAuthorityStoreOptions | string) {
    const opts = typeof options === "string" ? { filename: options } : options;
    const filename = opts.filename;
    this.filename = filename;
    if (opts.database) {
      // Synchronous bridge (for example PostgreSQL); dialect translation and
      // connection handling live in the bridge itself.
      this.db = opts.database as unknown as NodeSqlite.DatabaseSync;
    } else if (filename !== ":memory:" && !filename.startsWith("file:")) {
      const resolved = path.resolve(filename);
      fs.mkdirSync(path.dirname(resolved), { recursive: true, mode: 0o700 });
      // Create with restrictive permissions before SQLite writes any data.
      const fd = fs.openSync(resolved, "a", 0o600);
      fs.closeSync(fd);
      try {
        fs.chmodSync(resolved, 0o600);
      } catch {
        // Best effort on platforms without POSIX file modes.
      }
      this.db = new DatabaseSync(resolved);
    } else {
      this.db = new DatabaseSync(filename);
    }
    const busyTimeout = Math.max(0, Math.floor(opts.busyTimeoutMs ?? 5000));
    this.db.exec(`PRAGMA busy_timeout = ${busyTimeout};`);
    this.db.exec("PRAGMA foreign_keys = ON;");
    const synchronous = opts.synchronous ?? "FULL";
    if (synchronous !== "FULL" && synchronous !== "NORMAL") throw new Error(`Unsupported synchronous mode "${String(synchronous)}".`);
    this.db.exec(`PRAGMA synchronous = ${synchronous};`);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.migrate();
  }

  private migrate(): void {
    const row = this.db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
    const current = Number(row?.user_version ?? 0);
    for (let index = current; index < MIGRATIONS.length; index += 1) {
      this.transaction(() => {
        this.db.exec(MIGRATIONS[index]!);
        this.db.exec(`PRAGMA user_version = ${index + 1};`);
      });
    }
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback errors so the original failure is reported.
      }
      throw error;
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("SqliteFormAuthorityStore is closed.");
  }

  /** Run `VACUUM INTO` to create a compact consistent backup at a new path. */
  backup(destination: string): void {
    this.assertOpen();
    const resolved = path.resolve(destination);
    if (fs.existsSync(resolved)) throw new Error(`Backup destination already exists: ${resolved}`);
    fs.mkdirSync(path.dirname(resolved), { recursive: true, mode: 0o700 });
    const escaped = resolved.replaceAll("'", "''");
    this.db.exec(`VACUUM INTO '${escaped}';`);
    try {
      fs.chmodSync(resolved, 0o600);
    } catch {
      // Best effort.
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  saveFormVersion(record: PublishedFormVersion): void {
    this.assertOpen();
    this.transaction(() => {
      const existing = this.db
        .prepare("SELECT hash FROM form_versions WHERE form_id = ? AND version = ?")
        .get(record.formId, record.version) as { hash: string } | undefined;
      if (existing) {
        if (existing.hash !== record.hash) throw new FormAuthorityVersionConflictError(record.formId, record.version);
        return;
      }
      this.db
        .prepare(
          "INSERT INTO form_versions (form_id, version, hash, definition_json, published_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(record.formId, record.version, record.hash, JSON.stringify(record.definition), record.publishedAt);
      this.db
        .prepare(
          `INSERT INTO form_current (form_id, version, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(form_id) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at`,
        )
        .run(record.formId, record.version, record.publishedAt);
    });
  }

  getFormVersion(formId: string, version: string): PublishedFormVersion | undefined {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT form_id, version, hash, definition_json, published_at FROM form_versions WHERE form_id = ? AND version = ?")
      .get(formId, version) as FormVersionRow | undefined;
    return row ? toPublishedFormVersion(row) : undefined;
  }

  getCurrentFormVersion(formId: string): PublishedFormVersion | undefined {
    this.assertOpen();
    const row = this.db
      .prepare(
        `SELECT v.form_id, v.version, v.hash, v.definition_json, v.published_at
         FROM form_current c
         JOIN form_versions v ON v.form_id = c.form_id AND v.version = c.version
         WHERE c.form_id = ?`,
      )
      .get(formId) as FormVersionRow | undefined;
    return row ? toPublishedFormVersion(row) : undefined;
  }

  listCurrentFormVersions(): PublishedFormVersion[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT v.form_id, v.version, v.hash, v.definition_json, v.published_at
         FROM form_current c
         JOIN form_versions v ON v.form_id = c.form_id AND v.version = c.version
         ORDER BY v.form_id ASC`,
      )
      .all() as unknown as FormVersionRow[];
    return rows.map(toPublishedFormVersion);
  }

  listFormVersions(formId: string): PublishedFormVersion[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT form_id, version, hash, definition_json, published_at
         FROM form_versions WHERE form_id = ?
         ORDER BY published_at DESC, version ASC`,
      )
      .all(formId) as unknown as FormVersionRow[];
    return rows.map(toPublishedFormVersion);
  }

  setCurrentFormVersion(formId: string, version: string, updatedAt: string): boolean {
    this.assertOpen();
    return this.transaction(() => {
      const existing = this.db
        .prepare("SELECT 1 AS found FROM form_versions WHERE form_id = ? AND version = ?")
        .get(formId, version) as { found: number } | undefined;
      if (!existing) return false;
      this.db
        .prepare(
          `INSERT INTO form_current (form_id, version, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(form_id) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at`,
        )
        .run(formId, version, updatedAt);
      return true;
    });
  }

  createSession(record: AuthoritativeSessionRecord): void {
    this.assertOpen();
    this.db
      .prepare(
        `INSERT INTO sessions
          (id, form_id, form_version, owner_id, status, revision, record_json, created_at, updated_at, submitted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.formId,
        record.formVersion,
        record.ownerId,
        record.status,
        record.revision,
        JSON.stringify(record),
        record.createdAt,
        record.updatedAt,
        record.submittedAt ?? null,
      );
  }

  getSession(sessionId: string): AuthoritativeSessionRecord | undefined {
    this.assertOpen();
    const row = this.db.prepare("SELECT record_json FROM sessions WHERE id = ?").get(sessionId) as SessionRow | undefined;
    return row ? (JSON.parse(row.record_json) as AuthoritativeSessionRecord) : undefined;
  }

  saveSession(record: AuthoritativeSessionRecord, options: FormAuthoritySaveSessionOptions = {}): boolean {
    this.assertOpen();
    const params = [
      record.formId,
      record.formVersion,
      record.ownerId,
      record.status,
      record.revision,
      JSON.stringify(record),
      record.updatedAt,
      record.submittedAt ?? null,
    ] as const;
    const result =
      options.expectedRevision !== undefined
        ? this.db
            .prepare(
              `UPDATE sessions SET form_id = ?, form_version = ?, owner_id = ?, status = ?, revision = ?,
                 record_json = ?, updated_at = ?, submitted_at = ?
               WHERE id = ? AND revision = ?`,
            )
            .run(...params, record.id, options.expectedRevision)
        : this.db
            .prepare(
              `UPDATE sessions SET form_id = ?, form_version = ?, owner_id = ?, status = ?, revision = ?,
                 record_json = ?, updated_at = ?, submitted_at = ?
               WHERE id = ?`,
            )
            .run(...params, record.id);
    return Number(result.changes) > 0;
  }

  commitSubmission(record: AuthoritativeSessionRecord, commit: FormAuthoritySubmissionCommit): boolean {
    this.assertOpen();
    return this.transaction(() => {
      const update = this.db
        .prepare(
          `UPDATE sessions SET form_id = ?, form_version = ?, owner_id = ?, status = ?, revision = ?,
             record_json = ?, updated_at = ?, submitted_at = ?
           WHERE id = ? AND revision = ? AND status = 'draft'`,
        )
        .run(
          record.formId,
          record.formVersion,
          record.ownerId,
          record.status,
          record.revision,
          JSON.stringify(record),
          record.updatedAt,
          record.submittedAt ?? null,
          record.id,
          commit.expectedRevision,
        );
      if (Number(update.changes) === 0) return false;
      const submission = commit.submission;
      this.db
        .prepare(
          `INSERT INTO submissions
            (session_id, form_id, form_version, owner_id, reference, idempotency_key, payload_json, confirmation_json, submitted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          submission.sessionId,
          submission.formId,
          submission.formVersion,
          submission.ownerId,
          submission.reference,
          submission.idempotencyKey ?? null,
          JSON.stringify(submission.payload),
          JSON.stringify(submission.confirmation),
          submission.submittedAt,
        );
      const insertEvent = this.db.prepare(
        `INSERT INTO outbox_events
          (id, type, session_id, data_json, created_at, available_at, attempts, status)
         VALUES (?, ?, ?, ?, ?, ?, 0, 'pending')`,
      );
      for (const input of commit.outbox ?? []) {
        const id = input.id ?? crypto.randomUUID();
        const createdAt = submission.submittedAt;
        insertEvent.run(id, input.type, input.sessionId, JSON.stringify(input.data ?? null), createdAt, input.availableAt ?? createdAt);
      }
      return true;
    });
  }

  getSubmission(sessionId: string): FormAuthoritySubmissionRecord | undefined {
    this.assertOpen();
    const row = this.db
      .prepare(
        `SELECT session_id, form_id, form_version, owner_id, reference, idempotency_key, payload_json, confirmation_json, submitted_at
         FROM submissions WHERE session_id = ?`,
      )
      .get(sessionId) as SubmissionRow | undefined;
    return row ? toSubmissionRecord(row) : undefined;
  }

  enqueueOutboxEvent(input: FormAuthorityOutboxEventInput, now: string): FormAuthorityOutboxEvent {
    this.assertOpen();
    const id = input.id ?? crypto.randomUUID();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO outbox_events
          (id, type, session_id, data_json, created_at, available_at, attempts, status)
         VALUES (?, ?, ?, ?, ?, ?, 0, 'pending')`,
      )
      .run(id, input.type, input.sessionId, JSON.stringify(input.data ?? null), now, input.availableAt ?? now);
    const row = this.db.prepare("SELECT * FROM outbox_events WHERE id = ?").get(id) as OutboxRow | undefined;
    if (!row) throw new Error(`Outbox event "${id}" could not be stored.`);
    return toOutboxEvent(row);
  }

  claimOutboxEvents(options: FormAuthorityOutboxClaimOptions): FormAuthorityOutboxEvent[] {
    this.assertOpen();
    const limit = Math.max(0, Math.floor(options.limit));
    if (limit === 0) return [];
    const parsedNow = Date.parse(options.now);
    if (Number.isNaN(parsedNow)) throw new Error(`Invalid ISO timestamp "${options.now}".`);
    const leaseCutoff = new Date(parsedNow - Math.max(0, options.leaseMs)).toISOString();
    return this.transaction(() => {
      this.db
        .prepare(
          "UPDATE outbox_events SET status = 'pending', locked_at = NULL WHERE status = 'processing' AND locked_at IS NOT NULL AND locked_at <= ?",
        )
        .run(leaseCutoff);
      const rows = this.db
        .prepare(
          `SELECT * FROM outbox_events
           WHERE status = 'pending' AND available_at <= ?
           ORDER BY available_at ASC, created_at ASC, id ASC
           LIMIT ?`,
        )
        .all(options.now, limit) as unknown as OutboxRow[];
      const claim = this.db.prepare(
        "UPDATE outbox_events SET status = 'processing', locked_at = ?, attempts = attempts + 1 WHERE id = ? AND status = 'pending'",
      );
      return rows.map((row) => {
        const result = claim.run(options.now, row.id);
        if (Number(result.changes) === 0) return null;
        return toOutboxEvent(row, {
          status: "processing",
          lockedAt: options.now,
          attempts: row.attempts + 1,
        });
      }).filter((event): event is FormAuthorityOutboxEvent => event !== null);
    });
  }

  completeOutboxEvent(eventId: string, now: string): void {
    this.assertOpen();
    this.db
      .prepare("UPDATE outbox_events SET status = 'delivered', delivered_at = ?, locked_at = NULL, last_error = NULL WHERE id = ?")
      .run(now, eventId);
  }

  failOutboxEvent(eventId: string, failure: FormAuthorityOutboxFailure): void {
    this.assertOpen();
    const status = failure.attempts >= failure.maxAttempts ? "failed" : "pending";
    this.db
      .prepare("UPDATE outbox_events SET status = ?, attempts = ?, available_at = ?, locked_at = NULL, last_error = ? WHERE id = ?")
      .run(status, failure.attempts, failure.availableAt, failure.lastError, eventId);
  }

  summarizeSubmissionsBefore(cutoff: string): FormAuthorityRetentionRollup[] {
    this.assertOpen();
    const rows = this.db
      .prepare(
        `SELECT substr(submitted_at, 1, 10) AS day, form_id, COUNT(*) AS count
         FROM submissions
         WHERE submitted_at < ?
         GROUP BY substr(submitted_at, 1, 10), form_id
         ORDER BY day ASC, form_id ASC`,
      )
      .all(cutoff) as Array<{ day: string; form_id: string; count: number }>;
    return rows
      .filter((row) => typeof row.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.day))
      .map((row) => ({ day: row.day, formId: row.form_id, count: Number(row.count) }));
  }

  deleteSubmissionsBefore(cutoff: string): number {
    this.assertOpen();
    const result = this.db.prepare("DELETE FROM submissions WHERE submitted_at < ?").run(cutoff) as { changes?: number };
    return Number(result?.changes ?? 0);
  }

  deleteSessionsBefore(cutoff: string, options: FormAuthorityDeleteSessionsOptions = {}): number {
    this.assertOpen();
    const result = options.status
      ? this.db.prepare("DELETE FROM sessions WHERE updated_at < ? AND status = ?").run(cutoff, options.status)
      : this.db.prepare("DELETE FROM sessions WHERE updated_at < ?").run(cutoff);
    return Number(result.changes);
  }

  listSubmissions(
    options: FormAuthorityListSubmissionsOptions = {},
  ): FormAuthorityListResult<FormAuthoritySubmissionRecord> {
    this.assertOpen();
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const limit = Math.max(0, Math.floor(options.limit ?? 50));
    const where = options.formId ? "WHERE form_id = ?" : "";
    const params = options.formId ? [options.formId] : [];
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS count FROM submissions ${where}`)
      .get(...params) as { count: number };
    const rows = this.db
      .prepare(
        `SELECT session_id, form_id, form_version, owner_id, reference, idempotency_key,
                payload_json, confirmation_json, submitted_at
         FROM submissions ${where}
         ORDER BY submitted_at DESC, session_id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as unknown as SubmissionRow[];
    return { items: rows.map(toSubmissionRecord), total: Number(totalRow.count) };
  }

  listSessions(
    options: FormAuthorityListSessionsOptions = {},
  ): FormAuthorityListResult<FormAuthoritySessionSummary> {
    this.assertOpen();
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const limit = Math.max(0, Math.floor(options.limit ?? 50));
    const where = options.status ? "WHERE status = ?" : "";
    const params = options.status ? [options.status] : [];
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS count FROM sessions ${where}`)
      .get(...params) as { count: number };
    const rows = this.db
      .prepare(
        `SELECT id, form_id, form_version, owner_id, status, revision, created_at, updated_at, submitted_at, record_json
         FROM sessions ${where}
         ORDER BY updated_at DESC, id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as unknown as Array<{
      id: string;
      form_id: string;
      form_version: string;
      owner_id: string;
      status: AuthoritativeSessionRecord["status"];
      revision: number;
      created_at: string;
      updated_at: string;
      submitted_at: string | null;
      record_json: string;
    }>;
    const items = rows.map((row): FormAuthoritySessionSummary => {
      let phase: AuthoritativeSessionRecord["phase"] = "form";
      try {
        phase = (JSON.parse(row.record_json) as { phase?: AuthoritativeSessionRecord["phase"] }).phase ?? "form";
      } catch {
        // Fall back to the default phase for a corrupt record.
      }
      return {
        id: row.id,
        formId: row.form_id,
        formVersion: row.form_version,
        ownerId: row.owner_id,
        status: row.status,
        revision: row.revision,
        phase,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        ...(row.submitted_at ? { submittedAt: row.submitted_at } : {}),
      };
    });
    return { items, total: Number(totalRow.count) };
  }

  listOutboxEvents(options: FormAuthorityListOutboxOptions = {}): FormAuthorityOutboxEvent[] {
    this.assertOpen();
    const limit = Math.max(0, Math.floor(options.limit ?? 100));
    const rows = options.status
      ? (this.db
          .prepare("SELECT * FROM outbox_events WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT ?")
          .all(options.status, limit) as unknown as OutboxRow[])
      : (this.db
          .prepare("SELECT * FROM outbox_events ORDER BY created_at DESC, id DESC LIMIT ?")
          .all(limit) as unknown as OutboxRow[]);
    return rows.map((row) => toOutboxEvent(row));
  }

  retryOutboxEvent(eventId: string, now: string): boolean {
    this.assertOpen();
    const result = this.db
      .prepare(
        `UPDATE outbox_events
         SET status = 'pending', attempts = 0, available_at = ?, locked_at = NULL,
             delivered_at = NULL, last_error = NULL
         WHERE id = ? AND status = 'failed'`,
      )
      .run(now, eventId);
    return Number(result.changes) > 0;
  }

  getAdminCounts(): FormAuthorityAdminCounts {
    this.assertOpen();
    const forms = this.db.prepare("SELECT COUNT(*) AS count FROM form_current").get() as { count: number };
    const sessions = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END), 0) AS draft,
                COALESCE(SUM(CASE WHEN status = 'submitted' THEN 1 ELSE 0 END), 0) AS submitted
         FROM sessions`,
      )
      .get() as { total: number; draft: number; submitted: number };
    const submissions = this.db.prepare("SELECT COUNT(*) AS count FROM submissions").get() as { count: number };
    const outboxRows = this.db
      .prepare("SELECT status, COUNT(*) AS count FROM outbox_events GROUP BY status")
      .all() as Array<{ status: string; count: number }>;
    const counts: FormAuthorityAdminCounts = {
      forms: Number(forms.count),
      sessionsTotal: Number(sessions.total),
      sessionsDraft: Number(sessions.draft),
      sessionsSubmitted: Number(sessions.submitted),
      submissions: Number(submissions.count),
      outboxPending: 0,
      outboxProcessing: 0,
      outboxDelivered: 0,
      outboxFailed: 0,
    };
    for (const row of outboxRows) {
      if (row.status === "pending") counts.outboxPending = Number(row.count);
      else if (row.status === "processing") counts.outboxProcessing = Number(row.count);
      else if (row.status === "delivered") counts.outboxDelivered = Number(row.count);
      else if (row.status === "failed") counts.outboxFailed = Number(row.count);
    }
    return counts;
  }
}
