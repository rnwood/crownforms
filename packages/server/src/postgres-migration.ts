import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import type * as NodeSqlite from "node:sqlite";
import type {
  AuthoritativeSessionRecord,
  FormDefinition,
  FormSubmitPayload,
} from "@crownforms/core";
import {
  PostgresFormAuthorityStore,
  type AuthorityMigrationSnapshot,
  type PostgresFormAuthorityStoreOptions,
  type PostgresQueryable,
} from "./postgres-store";
import {
  FormAuthorityVersionConflictError,
  type FormAuthorityOutboxEvent,
  type FormAuthoritySubmissionRecord,
  type PublishedFormVersion,
} from "./store";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as typeof NodeSqlite;

interface FormVersionRow {
  form_id: string;
  version: string;
  hash: string;
  definition_json: string;
  published_at: string;
}

interface CurrentVersionRow {
  form_id: string;
  version: string;
  updated_at: string;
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

export interface AuthorityMigrationCounts {
  formVersions: number;
  currentVersions: number;
  sessions: number;
  submissions: number;
  outboxEvents: number;
}

export interface AuthorityMigrationVerification {
  ok: boolean;
  sourceCounts: AuthorityMigrationCounts;
  targetCounts: AuthorityMigrationCounts;
  mismatches: string[];
}

export interface SqlitePostgresMigrationOptions {
  /** Path to the SQLite host database (or a compact `host.backup()` copy). */
  sqlitePath: string;
  /** Existing initialized store; when omitted a new store is created from the connection options. */
  target?: PostgresFormAuthorityStore;
  connectionString?: string;
  client?: PostgresQueryable;
  pool?: PostgresFormAuthorityStoreOptions["pool"];
  max?: number;
  ssl?: PostgresFormAuthorityStoreOptions["ssl"];
  useSkipLocked?: boolean;
  useAdvisoryLock?: boolean;
  migrate?: boolean;
  /** `merge` (default) upserts snapshot rows; `replace` truncates authority tables first. */
  mode?: "merge" | "replace";
  /** Skip post-migration parity verification (default false). */
  skipVerify?: boolean;
}

export interface SqlitePostgresMigrationResult {
  target: PostgresFormAuthorityStore;
  /** True when this function created the target and the caller should close it. */
  ownsTarget: boolean;
  verification: AuthorityMigrationVerification;
}

const REQUIRED_TABLES = ["form_versions", "form_current", "sessions", "submissions", "outbox_events"] as const;

/** Read the SQLite authoritative tables into a transportable snapshot. */
export function readSqliteAuthoritySnapshot(sqlitePathInput: string): AuthorityMigrationSnapshot {
  if (typeof sqlitePathInput !== "string" || sqlitePathInput.trim() === "") {
    throw new Error("sqlitePath is required.");
  }
  const sqlitePath = sqlitePathInput === ":memory:" ? sqlitePathInput : path.resolve(sqlitePathInput);
  if (sqlitePath !== ":memory:" && !fs.existsSync(sqlitePath)) {
    throw new Error(`SQLite database not found: ${sqlitePath}`);
  }
  const db = new DatabaseSync(sqlitePath, { readOnly: sqlitePath !== ":memory:" });
  try {
    const existing = new Set(
      (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as unknown as Array<{ name: string }>
      ).map((row) => row.name),
    );
    const missing = REQUIRED_TABLES.filter((table) => !existing.has(table));
    if (missing.length > 0) {
      throw new Error(`SQLite database is missing CrownForms authority tables: ${missing.join(", ")}`);
    }
    const formVersions = (
      db
        .prepare(
          "SELECT form_id, version, hash, definition_json, published_at FROM form_versions ORDER BY form_id, version",
        )
        .all() as unknown as FormVersionRow[]
    ).map(
      (row): PublishedFormVersion => ({
        formId: row.form_id,
        version: row.version,
        hash: row.hash,
        definition: JSON.parse(row.definition_json) as FormDefinition,
        publishedAt: row.published_at,
      }),
    );
    const currentVersions = (
      db.prepare("SELECT form_id, version, updated_at FROM form_current ORDER BY form_id").all() as unknown as CurrentVersionRow[]
    ).map((row) => ({ formId: row.form_id, version: row.version, updatedAt: row.updated_at }));
    const sessions = (
      db.prepare("SELECT record_json FROM sessions ORDER BY id").all() as unknown as SessionRow[]
    ).map((row) => JSON.parse(row.record_json) as AuthoritativeSessionRecord);
    const submissions = (
      db
        .prepare(
          `SELECT session_id, form_id, form_version, owner_id, reference, idempotency_key,
                  payload_json, confirmation_json, submitted_at
           FROM submissions ORDER BY session_id`,
        )
        .all() as unknown as SubmissionRow[]
    ).map(
      (row): FormAuthoritySubmissionRecord => ({
        sessionId: row.session_id,
        formId: row.form_id,
        formVersion: row.form_version,
        ownerId: row.owner_id,
        reference: row.reference,
        ...(row.idempotency_key !== null ? { idempotencyKey: row.idempotency_key } : {}),
        payload: JSON.parse(row.payload_json) as FormSubmitPayload,
        confirmation: JSON.parse(row.confirmation_json) as FormAuthoritySubmissionRecord["confirmation"],
        submittedAt: row.submitted_at,
      }),
    );
    const outboxEvents = (
      db.prepare("SELECT * FROM outbox_events ORDER BY id").all() as unknown as OutboxRow[]
    ).map(
      (row): FormAuthorityOutboxEvent => ({
        id: row.id,
        type: row.type,
        sessionId: row.session_id,
        data: JSON.parse(row.data_json) as unknown,
        createdAt: row.created_at,
        availableAt: row.available_at,
        attempts: Number(row.attempts),
        status: row.status,
        ...(row.locked_at !== null ? { lockedAt: row.locked_at } : {}),
        ...(row.delivered_at !== null ? { deliveredAt: row.delivered_at } : {}),
        ...(row.last_error !== null ? { lastError: row.last_error } : {}),
      }),
    );
    return { formVersions, currentVersions, sessions, submissions, outboxEvents };
  } finally {
    db.close();
  }
}

export function summariseAuthoritySnapshot(snapshot: AuthorityMigrationSnapshot): AuthorityMigrationCounts {
  return {
    formVersions: snapshot.formVersions.length,
    currentVersions: snapshot.currentVersions.length,
    sessions: snapshot.sessions.length,
    submissions: snapshot.submissions.length,
    outboxEvents: snapshot.outboxEvents.length,
  };
}

/** Compare SQLite authority rows with a PostgreSQL target store (idempotent restore/migration drill). */
export async function verifySqlitePostgresParity(
  sqlitePath: string,
  target: PostgresFormAuthorityStore,
): Promise<AuthorityMigrationVerification> {
  const source = readSqliteAuthoritySnapshot(sqlitePath);
  const sourceCounts = summariseAuthoritySnapshot(source);
  const mismatches: string[] = [];
  for (const record of source.formVersions) {
    const targetRecord = await target.getFormVersion(record.formId, record.version);
    if (!targetRecord) mismatches.push(`form_version ${record.formId}@${record.version} is missing in PostgreSQL`);
    else if (!isDeepStrictEqual(targetRecord, record)) mismatches.push(`form_version ${record.formId}@${record.version} differs in PostgreSQL`);
  }
  for (const current of source.currentVersions) {
    const targetCurrent = await target.getCurrentFormVersion(current.formId);
    if (!targetCurrent) mismatches.push(`current form version for ${current.formId} is missing in PostgreSQL`);
    else if (targetCurrent.version !== current.version) {
      mismatches.push(`current form version for ${current.formId} is ${targetCurrent.version}, expected ${current.version}`);
    }
  }
  for (const session of source.sessions) {
    const targetSession = await target.getSession(session.id);
    if (!targetSession) mismatches.push(`session ${session.id} is missing in PostgreSQL`);
    else if (!isDeepStrictEqual(targetSession, session)) mismatches.push(`session ${session.id} differs in PostgreSQL`);
  }
  for (const submission of source.submissions) {
    const targetSubmission = await target.getSubmission(submission.sessionId);
    if (!targetSubmission) mismatches.push(`submission ${submission.sessionId} is missing in PostgreSQL`);
    else if (!isDeepStrictEqual(targetSubmission, submission)) mismatches.push(`submission ${submission.sessionId} differs in PostgreSQL`);
  }
  const targetOutbox = await target.listOutboxEvents({ limit: Math.max(100, source.outboxEvents.length + 10) });
  const targetById = new Map(targetOutbox.map((event) => [event.id, event]));
  for (const event of source.outboxEvents) {
    const targetEvent = targetById.get(event.id);
    if (!targetEvent) mismatches.push(`outbox event ${event.id} is missing in PostgreSQL`);
    else if (!isDeepStrictEqual(targetEvent, event)) mismatches.push(`outbox event ${event.id} differs in PostgreSQL`);
  }
  const targetCounts: AuthorityMigrationCounts = {
    formVersions: source.formVersions.length - mismatches.filter((item) => item.startsWith("form_version ")).length,
    currentVersions: source.currentVersions.length - mismatches.filter((item) => item.startsWith("current form version ")).length,
    sessions: source.sessions.length - mismatches.filter((item) => item.startsWith("session ")).length,
    submissions: source.submissions.length - mismatches.filter((item) => item.startsWith("submission ")).length,
    outboxEvents: source.outboxEvents.length - mismatches.filter((item) => item.startsWith("outbox event ")).length,
  };
  return { ok: mismatches.length === 0, sourceCounts, targetCounts, mismatches };
}

/**
 * Migrate authoritative SQLite rows into PostgreSQL (one transaction), then verify
 * parity. Re-running against the same source and target is idempotent.
 */
export async function migrateSqliteAuthorityToPostgres(
  options: SqlitePostgresMigrationOptions,
): Promise<SqlitePostgresMigrationResult> {
  const snapshot = readSqliteAuthoritySnapshot(options.sqlitePath);
  const ownsTarget = !options.target;
  const target =
    options.target ??
    new PostgresFormAuthorityStore({
      ...(options.connectionString ? { connectionString: options.connectionString } : {}),
      ...(options.client ? { client: options.client } : {}),
      ...(options.pool ? { pool: options.pool } : {}),
      ...(options.max !== undefined ? { max: options.max } : {}),
      ...(options.ssl !== undefined ? { ssl: options.ssl } : {}),
      ...(options.useSkipLocked !== undefined ? { useSkipLocked: options.useSkipLocked } : {}),
      ...(options.useAdvisoryLock !== undefined ? { useAdvisoryLock: options.useAdvisoryLock } : {}),
      ...(options.migrate !== undefined ? { migrate: options.migrate } : {}),
    });
  try {
    if (ownsTarget) await target.initialize();
    for (const record of snapshot.formVersions) {
      const existing = await target.getFormVersion(record.formId, record.version);
      if (existing && existing.hash !== record.hash) {
        throw new FormAuthorityVersionConflictError(record.formId, record.version);
      }
    }
    await target.importAuthoritySnapshot(snapshot, { mode: options.mode ?? "merge" });
    const verification = options.skipVerify
      ? {
          ok: true,
          sourceCounts: summariseAuthoritySnapshot(snapshot),
          targetCounts: summariseAuthoritySnapshot(snapshot),
          mismatches: [] as string[],
        }
      : await verifySqlitePostgresParity(options.sqlitePath, target);
    if (!verification.ok) {
      throw new Error(`PostgreSQL migration verification failed: ${verification.mismatches.join("; ")}`);
    }
    return { target, ownsTarget, verification };
  } catch (error) {
    if (ownsTarget) await target.close().catch(() => undefined);
    throw error;
  }
}
