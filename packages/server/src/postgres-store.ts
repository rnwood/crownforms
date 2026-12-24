import crypto from "node:crypto";
import pg from "pg";
import type {
  AuthoritativeSessionRecord,
  FormDefinition,
  FormSubmitPayload,
  AuthoritativeConfirmation,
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
} from "./store";

export interface PostgresQueryResult<Row = Record<string, unknown>> {
  rows: Row[];
  rowCount: number | null;
}

export interface PostgresQueryable {
  query<Row = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<PostgresQueryResult<Row>>;
}

export interface PostgresClientLike extends PostgresQueryable {
  release?(): void;
}

export interface PostgresPoolLike extends PostgresQueryable {
  connect(): Promise<PostgresClientLike>;
  end?(): Promise<void>;
}

export interface AuthorityMigrationSnapshot {
  formVersions: PublishedFormVersion[];
  currentVersions: Array<{ formId: string; version: string; updatedAt: string }>;
  sessions: AuthoritativeSessionRecord[];
  submissions: FormAuthoritySubmissionRecord[];
  outboxEvents: FormAuthorityOutboxEvent[];
}

export interface PostgresFormAuthorityStoreOptions {
  /** PostgreSQL connection string (creates and owns a pg Pool). */
  connectionString?: string;
  /** Existing pg Pool (or pg-mem pool adapter). Preferred for multi-worker deployments. */
  pool?: PostgresPoolLike;
  /** Existing single client/queryable (simplest for tests/embedded use). */
  client?: PostgresQueryable;
  /** Maximum pg pool size when `connectionString` is used (default 10). */
  max?: number;
  /** Run schema migrations on first operation (default true). */
  migrate?: boolean;
  /**
   * Use a PostgreSQL transaction-scoped advisory lock while migrating so
   * multiple workers starting together do not race schema changes (default true).
   */
  useAdvisoryLock?: boolean;
  /**
   * Use `FOR UPDATE SKIP LOCKED` when claiming outbox events (default true).
   * Disable only for SQL emulators that do not implement row locking syntax.
   */
  useSkipLocked?: boolean;
  /** Optional SSL setting passed to pg Pool when connectionString is used. */
  ssl?: boolean | Record<string, unknown>;
}

export interface PostgresMigration {
  version: number;
  name: string;
  statements: readonly string[];
}

const MIGRATION_LOCK_KEY = 941_733_512;

/**
 * Versioned PostgreSQL schema migrations for the authoritative store. Written
 * for standard PostgreSQL (9.5+) and intentionally uses TEXT ISO timestamps so
 * ordering/comparison matches the SQLite implementation.
 */
export const POSTGRES_MIGRATIONS: readonly PostgresMigration[] = [
  {
    version: 1,
    name: "form_authority_core",
    statements: [
      `CREATE TABLE IF NOT EXISTS form_versions (
        form_id TEXT NOT NULL,
        version TEXT NOT NULL,
        hash TEXT NOT NULL,
        definition_json TEXT NOT NULL,
        published_at TEXT NOT NULL,
        PRIMARY KEY (form_id, version)
      )`,
      `CREATE TABLE IF NOT EXISTS form_current (
        form_id TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (form_id, version) REFERENCES form_versions(form_id, version)
      )`,
      `CREATE INDEX IF NOT EXISTS form_current_version_idx ON form_current (version)`,
      `CREATE TABLE IF NOT EXISTS sessions (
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
        FOREIGN KEY (form_id, form_version) REFERENCES form_versions(form_id, version)
      )`,
      `CREATE INDEX IF NOT EXISTS sessions_owner_idx ON sessions (owner_id)`,
      `CREATE INDEX IF NOT EXISTS sessions_status_updated_idx ON sessions (status, updated_at)`,
      `CREATE TABLE IF NOT EXISTS submissions (
        session_id TEXT PRIMARY KEY,
        form_id TEXT NOT NULL,
        form_version TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        reference TEXT NOT NULL,
        idempotency_key TEXT,
        payload_json TEXT NOT NULL,
        confirmation_json TEXT NOT NULL,
        submitted_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS submissions_form_idx ON submissions (form_id, submitted_at)`,
      `CREATE INDEX IF NOT EXISTS submissions_reference_idx ON submissions (reference)`,
      `CREATE TABLE IF NOT EXISTS outbox_events (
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
      )`,
      `CREATE INDEX IF NOT EXISTS outbox_events_pending_idx ON outbox_events (status, available_at, created_at)`,
      `CREATE INDEX IF NOT EXISTS outbox_events_session_idx ON outbox_events (session_id)`,
    ],
  },
];

interface FormVersionRow {
  form_id: string;
  version: string;
  hash: string;
  definition_json: string;
  published_at: string;
}

interface SessionRecordRow {
  record_json: string;
}

interface SessionListRow {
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
  attempts: number | string;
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

function toOutboxEvent(row: OutboxRow): FormAuthorityOutboxEvent {
  return {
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
  };
}

function affected(result: PostgresQueryResult<unknown>): number {
  return result.rowCount ?? result.rows.length;
}

/**
 * PostgreSQL-backed FormAuthorityStore for horizontally scaled deployments.
 *
 * - Uses `pg` Pool clients and per-call transactions; optimistic revision
 *   checks, atomic submission/idempotency/outbox commits and `FOR UPDATE SKIP
 *   LOCKED` outbox claims make multiple host workers safe against the same DB.
 * - Runs versioned schema migrations guarded by a transaction-scoped advisory
 *   lock so concurrent worker startups do not race DDL.
 * - Rows use the same JSON payload shapes as the SQLite store so the authority
 *   service, admin API and store conformance tests work against either backend.
 */
export class PostgresFormAuthorityStore implements FormAuthorityStore {
  private readonly pool: PostgresPoolLike | null;
  private readonly singleClient: PostgresQueryable | null;
  private readonly ownsPool: boolean;
  private readonly useAdvisoryLock: boolean;
  private readonly useSkipLocked: boolean;
  private readonly ready: Promise<void>;
  private closed = false;

  constructor(options: PostgresFormAuthorityStoreOptions) {
    if (!options.pool && !options.client && !options.connectionString) {
      throw new Error("PostgresFormAuthorityStore requires a connectionString, pool or client.");
    }
    if (options.pool && options.client) {
      throw new Error("Provide either `pool` or `client`, not both.");
    }
    this.useAdvisoryLock = options.useAdvisoryLock !== false;
    this.useSkipLocked = options.useSkipLocked !== false;
    if (options.pool) {
      this.pool = options.pool;
      this.singleClient = null;
      this.ownsPool = false;
    } else if (options.client) {
      this.pool = null;
      this.singleClient = options.client;
      this.ownsPool = false;
    } else if (options.connectionString) {
      this.pool = new pg.Pool({
        connectionString: options.connectionString,
        max: Math.max(1, Math.floor(options.max ?? 10)),
        ...(options.ssl !== undefined ? { ssl: options.ssl as never } : {}),
      }) as unknown as PostgresPoolLike;
      this.singleClient = null;
      this.ownsPool = true;
    } else {
      // Unreachable due to validation above.
      this.pool = null;
      this.singleClient = null;
      this.ownsPool = false;
    }
    this.ready = options.migrate === false ? Promise.resolve() : this.runMigrations();
  }

  /** Wait for schema migrations (normally called implicitly by every method). */
  async initialize(): Promise<this> {
    this.assertOpen();
    await this.ready;
    return this;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("PostgresFormAuthorityStore is closed.");
  }

  private async query<Row = Record<string, unknown>>(
    q: PostgresQueryable,
    text: string,
    params: unknown[] = [],
  ): Promise<PostgresQueryResult<Row>> {
    const result = await q.query<Row>(text, params);
    return { rows: result.rows ?? [], rowCount: result.rowCount ?? null };
  }

  private async transactionInternal<T>(fn: (q: PostgresQueryable) => Promise<T>): Promise<T> {
    if (this.pool) {
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn(client);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // Preserve the original error.
        }
        throw error;
      } finally {
        client.release?.();
      }
    }
    const client = this.singleClient!;
    await client.query("BEGIN");
    try {
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original error.
      }
      throw error;
    }
  }

  private async withTransaction<T>(fn: (q: PostgresQueryable) => Promise<T>): Promise<T> {
    this.assertOpen();
    await this.ready;
    return this.transactionInternal(fn);
  }

  /** Run `fn` on the pool/client after waiting for migrations (read query helper). */
  private async withQuery<T>(fn: (q: PostgresQueryable) => Promise<T>): Promise<T> {
    this.assertOpen();
    await this.ready;
    const q: PostgresQueryable = this.pool ?? this.singleClient!;
    return fn(q);
  }

  private async runMigrations(): Promise<void> {
    await this.transactionInternal(async (q) => {
      await this.query(
        q,
        `CREATE TABLE IF NOT EXISTS crownforms_schema_migrations (
          version INTEGER NOT NULL,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL,
          PRIMARY KEY (version)
        )`,
      );
      if (this.useAdvisoryLock) {
        await this.query(q, "SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK_KEY]);
      }
      const appliedRows = await this.query<{ version: number | string }>(
        q,
        "SELECT version FROM crownforms_schema_migrations ORDER BY version ASC",
      );
      const applied = new Set(appliedRows.rows.map((row) => Number(row.version)));
      for (const migration of POSTGRES_MIGRATIONS) {
        if (applied.has(migration.version)) continue;
        for (const statement of migration.statements) {
          await this.query(q, statement);
        }
        await this.query(
          q,
          "INSERT INTO crownforms_schema_migrations (version, name, applied_at) VALUES ($1, $2, $3) ON CONFLICT (version) DO NOTHING",
          [migration.version, migration.name, new Date().toISOString()],
        );
      }
    });
  }

  /** List the schema migration versions applied to this database. */
  async appliedMigrations(): Promise<Array<{ version: number; name: string; appliedAt: string }>> {
    return this.withQuery(async (q) => {
      const result = await this.query<{ version: number | string; name: string; applied_at: string }>(
        q,
        "SELECT version, name, applied_at FROM crownforms_schema_migrations ORDER BY version ASC",
      );
      return result.rows.map((row) => ({
        version: Number(row.version),
        name: row.name,
        appliedAt: row.applied_at,
      }));
    });
  }

  /** Simple connectivity check (`SELECT 1`). */
  async ping(): Promise<boolean> {
    return this.withQuery(async (q) => {
      const result = await this.query<{ value: number | string }>(q, "SELECT 1 AS value");
      return result.rows.length === 1;
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.ownsPool && this.pool?.end) await this.pool.end();
  }

  async saveFormVersion(record: PublishedFormVersion): Promise<void> {
    await this.withTransaction(async (q) => {
      const existing = await this.query<{ hash: string }>(
        q,
        "SELECT hash FROM form_versions WHERE form_id = $1 AND version = $2",
        [record.formId, record.version],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].hash !== record.hash) {
          throw new FormAuthorityVersionConflictError(record.formId, record.version);
        }
        return;
      }
      await this.query(
        q,
        "INSERT INTO form_versions (form_id, version, hash, definition_json, published_at) VALUES ($1, $2, $3, $4, $5)",
        [record.formId, record.version, record.hash, JSON.stringify(record.definition), record.publishedAt],
      );
      await this.query(
        q,
        `INSERT INTO form_current (form_id, version, updated_at) VALUES ($1, $2, $3)
         ON CONFLICT (form_id) DO UPDATE SET version = EXCLUDED.version, updated_at = EXCLUDED.updated_at`,
        [record.formId, record.version, record.publishedAt],
      );
    });
  }

  async getFormVersion(formId: string, version: string): Promise<PublishedFormVersion | undefined> {
    return this.withQuery(async (q) => {
      const result = await this.query<FormVersionRow>(
        q,
        "SELECT form_id, version, hash, definition_json, published_at FROM form_versions WHERE form_id = $1 AND version = $2",
        [formId, version],
      );
      return result.rows[0] ? toPublishedFormVersion(result.rows[0]) : undefined;
    });
  }

  async getCurrentFormVersion(formId: string): Promise<PublishedFormVersion | undefined> {
    return this.withQuery(async (q) => {
      const result = await this.query<FormVersionRow>(
        q,
        `SELECT v.form_id, v.version, v.hash, v.definition_json, v.published_at
         FROM form_current c
         JOIN form_versions v ON v.form_id = c.form_id AND v.version = c.version
         WHERE c.form_id = $1`,
        [formId],
      );
      return result.rows[0] ? toPublishedFormVersion(result.rows[0]) : undefined;
    });
  }

  async listCurrentFormVersions(): Promise<PublishedFormVersion[]> {
    return this.withQuery(async (q) => {
      const result = await this.query<FormVersionRow>(
        q,
        `SELECT v.form_id, v.version, v.hash, v.definition_json, v.published_at
         FROM form_current c
         JOIN form_versions v ON v.form_id = c.form_id AND v.version = c.version
         ORDER BY v.form_id ASC`,
      );
      return result.rows.map(toPublishedFormVersion);
    });
  }

  async listFormVersions(formId: string): Promise<PublishedFormVersion[]> {
    return this.withQuery(async (q) => {
      const result = await this.query<FormVersionRow>(
        q,
        `SELECT form_id, version, hash, definition_json, published_at
         FROM form_versions WHERE form_id = $1
         ORDER BY published_at DESC, version ASC`,
        [formId],
      );
      return result.rows.map(toPublishedFormVersion);
    });
  }

  async setCurrentFormVersion(formId: string, version: string, updatedAt: string): Promise<boolean> {
    return this.withTransaction(async (q) => {
      const existing = await this.query(
        q,
        "SELECT 1 AS found FROM form_versions WHERE form_id = $1 AND version = $2",
        [formId, version],
      );
      if (existing.rows.length === 0) return false;
      await this.query(
        q,
        `INSERT INTO form_current (form_id, version, updated_at) VALUES ($1, $2, $3)
         ON CONFLICT (form_id) DO UPDATE SET version = EXCLUDED.version, updated_at = EXCLUDED.updated_at`,
        [formId, version, updatedAt],
      );
      return true;
    });
  }

  async createSession(record: AuthoritativeSessionRecord): Promise<void> {
    await this.withQuery(async (q) => {
      await this.query(
        q,
        `INSERT INTO sessions
          (id, form_id, form_version, owner_id, status, revision, record_json, created_at, updated_at, submitted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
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
        ],
      );
    });
  }

  async getSession(sessionId: string): Promise<AuthoritativeSessionRecord | undefined> {
    return this.withQuery(async (q) => {
      const result = await this.query<SessionRecordRow>(q, "SELECT record_json FROM sessions WHERE id = $1", [sessionId]);
      return result.rows[0] ? (JSON.parse(result.rows[0].record_json) as AuthoritativeSessionRecord) : undefined;
    });
  }

  async saveSession(record: AuthoritativeSessionRecord, options: FormAuthoritySaveSessionOptions = {}): Promise<boolean> {
    return this.withQuery(async (q) => {
      const baseParams = [
        record.formId,
        record.formVersion,
        record.ownerId,
        record.status,
        record.revision,
        JSON.stringify(record),
        record.updatedAt,
        record.submittedAt ?? null,
      ];
      const result =
        options.expectedRevision !== undefined
          ? await this.query<{ id: string }>(
              q,
              `UPDATE sessions SET form_id = $1, form_version = $2, owner_id = $3, status = $4, revision = $5,
                 record_json = $6, updated_at = $7, submitted_at = $8
               WHERE id = $9 AND revision = $10 RETURNING id`,
              [...baseParams, record.id, options.expectedRevision],
            )
          : await this.query<{ id: string }>(
              q,
              `UPDATE sessions SET form_id = $1, form_version = $2, owner_id = $3, status = $4, revision = $5,
                 record_json = $6, updated_at = $7, submitted_at = $8
               WHERE id = $9 RETURNING id`,
              [...baseParams, record.id],
            );
      return result.rows.length > 0;
    });
  }

  async commitSubmission(record: AuthoritativeSessionRecord, commit: FormAuthoritySubmissionCommit): Promise<boolean> {
    return this.withTransaction(async (q) => {
      const update = await this.query<{ id: string }>(
        q,
        `UPDATE sessions SET form_id = $1, form_version = $2, owner_id = $3, status = $4, revision = $5,
           record_json = $6, updated_at = $7, submitted_at = $8
         WHERE id = $9 AND revision = $10 AND status = 'draft' RETURNING id`,
        [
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
        ],
      );
      if (update.rows.length === 0) return false;
      const submission = commit.submission;
      await this.query(
        q,
        `INSERT INTO submissions
          (session_id, form_id, form_version, owner_id, reference, idempotency_key, payload_json, confirmation_json, submitted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          submission.sessionId,
          submission.formId,
          submission.formVersion,
          submission.ownerId,
          submission.reference,
          submission.idempotencyKey ?? null,
          JSON.stringify(submission.payload),
          JSON.stringify(submission.confirmation),
          submission.submittedAt,
        ],
      );
      for (const input of commit.outbox ?? []) {
        const id = input.id ?? crypto.randomUUID();
        const createdAt = submission.submittedAt;
        await this.query(
          q,
          `INSERT INTO outbox_events
            (id, type, session_id, data_json, created_at, available_at, attempts, status)
           VALUES ($1, $2, $3, $4, $5, $6, 0, 'pending')`,
          [id, input.type, input.sessionId, JSON.stringify(input.data ?? null), createdAt, input.availableAt ?? createdAt],
        );
      }
      return true;
    });
  }

  async getSubmission(sessionId: string): Promise<FormAuthoritySubmissionRecord | undefined> {
    return this.withQuery(async (q) => {
      const result = await this.query<SubmissionRow>(
        q,
        `SELECT session_id, form_id, form_version, owner_id, reference, idempotency_key, payload_json, confirmation_json, submitted_at
         FROM submissions WHERE session_id = $1`,
        [sessionId],
      );
      return result.rows[0] ? toSubmissionRecord(result.rows[0]) : undefined;
    });
  }

  /**
   * Import a full authority snapshot (forms, sessions, submissions, outbox) in one
   * transaction. Used by SQLite→PostgreSQL migration and restore drills. Existing
   * mismatched form versions fail atomically; identical data is idempotent.
   */
  async importAuthoritySnapshot(
    snapshot: AuthorityMigrationSnapshot,
    options: { mode?: "merge" | "replace" } = {},
  ): Promise<void> {
    await this.withTransaction(async (q) => {
      if (options.mode === "replace") {
        await this.query(q, "DELETE FROM outbox_events");
        await this.query(q, "DELETE FROM submissions");
        await this.query(q, "DELETE FROM sessions");
        await this.query(q, "DELETE FROM form_current");
        await this.query(q, "DELETE FROM form_versions");
      }
      for (const record of snapshot.formVersions) {
        const inserted = await this.query<{ hash: string }>(
          q,
          `INSERT INTO form_versions (form_id, version, hash, definition_json, published_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (form_id, version) DO NOTHING
           RETURNING hash`,
          [record.formId, record.version, record.hash, JSON.stringify(record.definition), record.publishedAt],
        );
        if (inserted.rows.length === 0) {
          const existing = await this.query<{ hash: string }>(
            q,
            "SELECT hash FROM form_versions WHERE form_id = $1 AND version = $2",
            [record.formId, record.version],
          );
          if (!existing.rows[0]) {
            throw new Error(`Could not import form version ${record.formId}@${record.version}.`);
          }
          if (existing.rows[0].hash !== record.hash) {
            throw new FormAuthorityVersionConflictError(record.formId, record.version);
          }
        }
      }
      for (const current of snapshot.currentVersions) {
        await this.query(
          q,
          `INSERT INTO form_current (form_id, version, updated_at)
           VALUES ($1, $2, $3)
           ON CONFLICT (form_id) DO UPDATE SET version = EXCLUDED.version, updated_at = EXCLUDED.updated_at`,
          [current.formId, current.version, current.updatedAt],
        );
      }
      for (const session of snapshot.sessions) {
        await this.query(
          q,
          `INSERT INTO sessions (id, form_id, form_version, owner_id, status, revision, record_json, created_at, updated_at, submitted_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (id) DO UPDATE SET
             form_id = EXCLUDED.form_id,
             form_version = EXCLUDED.form_version,
             owner_id = EXCLUDED.owner_id,
             status = EXCLUDED.status,
             revision = EXCLUDED.revision,
             record_json = EXCLUDED.record_json,
             created_at = EXCLUDED.created_at,
             updated_at = EXCLUDED.updated_at,
             submitted_at = EXCLUDED.submitted_at`,
          [
            session.id,
            session.formId,
            session.formVersion,
            session.ownerId,
            session.status,
            session.revision,
            JSON.stringify(session),
            session.createdAt,
            session.updatedAt,
            session.submittedAt ?? null,
          ],
        );
      }
      for (const submission of snapshot.submissions) {
        await this.query(
          q,
          `INSERT INTO submissions
            (session_id, form_id, form_version, owner_id, reference, idempotency_key, payload_json, confirmation_json, submitted_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (session_id) DO UPDATE SET
             form_id = EXCLUDED.form_id,
             form_version = EXCLUDED.form_version,
             owner_id = EXCLUDED.owner_id,
             reference = EXCLUDED.reference,
             idempotency_key = EXCLUDED.idempotency_key,
             payload_json = EXCLUDED.payload_json,
             confirmation_json = EXCLUDED.confirmation_json,
             submitted_at = EXCLUDED.submitted_at`,
          [
            submission.sessionId,
            submission.formId,
            submission.formVersion,
            submission.ownerId,
            submission.reference,
            submission.idempotencyKey ?? null,
            JSON.stringify(submission.payload),
            JSON.stringify(submission.confirmation),
            submission.submittedAt,
          ],
        );
      }
      for (const event of snapshot.outboxEvents) {
        await this.query(
          q,
          `INSERT INTO outbox_events
            (id, type, session_id, data_json, created_at, available_at, attempts, status, locked_at, delivered_at, last_error)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (id) DO UPDATE SET
             type = EXCLUDED.type,
             session_id = EXCLUDED.session_id,
             data_json = EXCLUDED.data_json,
             created_at = EXCLUDED.created_at,
             available_at = EXCLUDED.available_at,
             attempts = EXCLUDED.attempts,
             status = EXCLUDED.status,
             locked_at = EXCLUDED.locked_at,
             delivered_at = EXCLUDED.delivered_at,
             last_error = EXCLUDED.last_error`,
          [
            event.id,
            event.type,
            event.sessionId,
            JSON.stringify(event.data ?? null),
            event.createdAt,
            event.availableAt,
            event.attempts,
            event.status,
            event.lockedAt ?? null,
            event.deliveredAt ?? null,
            event.lastError ?? null,
          ],
        );
      }
    });
  }

  async enqueueOutboxEvent(input: FormAuthorityOutboxEventInput, now: string): Promise<FormAuthorityOutboxEvent> {    return this.withQuery(async (q) => {
      const id = input.id ?? crypto.randomUUID();
      const inserted = await this.query<OutboxRow>(
        q,
        `INSERT INTO outbox_events
          (id, type, session_id, data_json, created_at, available_at, attempts, status)
         VALUES ($1, $2, $3, $4, $5, $6, 0, 'pending')
         ON CONFLICT (id) DO NOTHING
         RETURNING *`,
        [id, input.type, input.sessionId, JSON.stringify(input.data ?? null), now, input.availableAt ?? now],
      );
      if (inserted.rows[0]) return toOutboxEvent(inserted.rows[0]);
      const existing = await this.query<OutboxRow>(q, "SELECT * FROM outbox_events WHERE id = $1", [id]);
      if (!existing.rows[0]) throw new Error(`Outbox event "${id}" could not be stored.`);
      return toOutboxEvent(existing.rows[0]);
    });
  }

  async claimOutboxEvents(options: FormAuthorityOutboxClaimOptions): Promise<FormAuthorityOutboxEvent[]> {
    const limit = Math.max(0, Math.floor(options.limit));
    if (limit === 0) return [];
    const parsedNow = Date.parse(options.now);
    if (Number.isNaN(parsedNow)) throw new Error(`Invalid ISO timestamp "${options.now}".`);
    const leaseCutoff = new Date(parsedNow - Math.max(0, options.leaseMs)).toISOString();
    return this.withTransaction(async (q) => {
      await this.query(
        q,
        "UPDATE outbox_events SET status = 'pending', locked_at = NULL WHERE status = 'processing' AND locked_at IS NOT NULL AND locked_at <= $1",
        [leaseCutoff],
      );
      const lockClause = this.useSkipLocked ? " FOR UPDATE SKIP LOCKED" : "";
      const candidates = await this.query<OutboxRow>(
        q,
        `SELECT * FROM outbox_events
         WHERE status = 'pending' AND available_at <= $1
         ORDER BY available_at ASC, created_at ASC, id ASC
         LIMIT $2${lockClause}`,
        [options.now, limit],
      );
      const claimed: FormAuthorityOutboxEvent[] = [];
      for (const row of candidates.rows) {
        const updated = await this.query<OutboxRow>(
          q,
          `UPDATE outbox_events
           SET status = 'processing', locked_at = $1, attempts = attempts + 1
           WHERE id = $2 AND status = 'pending'
           RETURNING *`,
          [options.now, row.id],
        );
        if (updated.rows[0]) claimed.push(toOutboxEvent(updated.rows[0]));
      }
      return claimed;
    });
  }

  async completeOutboxEvent(eventId: string, now: string): Promise<void> {
    await this.withQuery(async (q) => {
      await this.query(
        q,
        "UPDATE outbox_events SET status = 'delivered', delivered_at = $1, locked_at = NULL, last_error = NULL WHERE id = $2",
        [now, eventId],
      );
    });
  }

  async failOutboxEvent(eventId: string, failure: FormAuthorityOutboxFailure): Promise<void> {
    const status = failure.attempts >= failure.maxAttempts ? "failed" : "pending";
    await this.withQuery(async (q) => {
      await this.query(
        q,
        "UPDATE outbox_events SET status = $1, attempts = $2, available_at = $3, locked_at = NULL, last_error = $4 WHERE id = $5",
        [status, failure.attempts, failure.availableAt, failure.lastError, eventId],
      );
    });
  }

  async summarizeSubmissionsBefore(cutoff: string): Promise<FormAuthorityRetentionRollup[]> {
    return this.withQuery(async (q) => {
      const result = await this.query<{ day: string; form_id: string; count: string | number }>(
        q,
        `SELECT substr(submitted_at, 1, 10) AS day, form_id, COUNT(*) AS count
         FROM submissions
         WHERE submitted_at < $1
         GROUP BY substr(submitted_at, 1, 10), form_id
         ORDER BY day ASC, form_id ASC`,
        [cutoff],
      );
      return result.rows
        .filter((row) => typeof row.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.day))
        .map((row) => ({ day: row.day, formId: row.form_id, count: Number(row.count) }));
    });
  }

  async deleteSubmissionsBefore(cutoff: string): Promise<number> {
    return this.withQuery(async (q) => {
      const result = await this.query<{ session_id: string }>(
        q,
        "DELETE FROM submissions WHERE submitted_at < $1 RETURNING session_id",
        [cutoff],
      );
      return result.rows.length;
    });
  }

  async deleteSessionsBefore(cutoff: string, options: FormAuthorityDeleteSessionsOptions = {}): Promise<number> {
    return this.withQuery(async (q) => {
      const result = options.status
        ? await this.query<{ id: string }>(
            q,
            "DELETE FROM sessions WHERE updated_at < $1 AND status = $2 RETURNING id",
            [cutoff, options.status],
          )
        : await this.query<{ id: string }>(q, "DELETE FROM sessions WHERE updated_at < $1 RETURNING id", [cutoff]);
      return result.rows.length;
    });
  }

  async listSubmissions(
    options: FormAuthorityListSubmissionsOptions = {},
  ): Promise<FormAuthorityListResult<FormAuthoritySubmissionRecord>> {
    return this.withQuery(async (q) => {
      const offset = Math.max(0, Math.floor(options.offset ?? 0));
      const limit = Math.max(0, Math.floor(options.limit ?? 50));
      const where = options.formId ? "WHERE form_id = $1" : "";
      const params = options.formId ? [options.formId] : [];
      const total = await this.query<{ count: number | string }>(q, `SELECT COUNT(*) AS count FROM submissions ${where}`, params);
      const limitIndex = params.length + 1;
      const offsetIndex = params.length + 2;
      const rows = await this.query<SubmissionRow>(
        q,
        `SELECT session_id, form_id, form_version, owner_id, reference, idempotency_key,
                payload_json, confirmation_json, submitted_at
         FROM submissions ${where}
         ORDER BY submitted_at DESC, session_id DESC
         LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
        [...params, limit, offset],
      );
      return { items: rows.rows.map(toSubmissionRecord), total: Number(total.rows[0]?.count ?? 0) };
    });
  }

  async listSessions(
    options: FormAuthorityListSessionsOptions = {},
  ): Promise<FormAuthorityListResult<FormAuthoritySessionSummary>> {
    return this.withQuery(async (q) => {
      const offset = Math.max(0, Math.floor(options.offset ?? 0));
      const limit = Math.max(0, Math.floor(options.limit ?? 50));
      const where = options.status ? "WHERE status = $1" : "";
      const params = options.status ? [options.status] : [];
      const total = await this.query<{ count: number | string }>(q, `SELECT COUNT(*) AS count FROM sessions ${where}`, params);
      const limitIndex = params.length + 1;
      const offsetIndex = params.length + 2;
      const rows = await this.query<SessionListRow>(
        q,
        `SELECT id, form_id, form_version, owner_id, status, revision, created_at, updated_at, submitted_at, record_json
         FROM sessions ${where}
         ORDER BY updated_at DESC, id DESC
         LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
        [...params, limit, offset],
      );
      const items = rows.rows.map((row): FormAuthoritySessionSummary => {
        let phase: AuthoritativeSessionRecord["phase"] = "form";
        try {
          phase = (JSON.parse(row.record_json) as { phase?: AuthoritativeSessionRecord["phase"] }).phase ?? "form";
        } catch {
          // Fall back to default for corrupt record.
        }
        return {
          id: row.id,
          formId: row.form_id,
          formVersion: row.form_version,
          ownerId: row.owner_id,
          status: row.status,
          revision: Number(row.revision),
          phase,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          ...(row.submitted_at ? { submittedAt: row.submitted_at } : {}),
        };
      });
      return { items, total: Number(total.rows[0]?.count ?? 0) };
    });
  }

  async listOutboxEvents(options: FormAuthorityListOutboxOptions = {}): Promise<FormAuthorityOutboxEvent[]> {
    return this.withQuery(async (q) => {
      const limit = Math.max(0, Math.floor(options.limit ?? 100));
      const rows = options.status
        ? await this.query<OutboxRow>(
            q,
            "SELECT * FROM outbox_events WHERE status = $1 ORDER BY created_at DESC, id DESC LIMIT $2",
            [options.status, limit],
          )
        : await this.query<OutboxRow>(q, "SELECT * FROM outbox_events ORDER BY created_at DESC, id DESC LIMIT $1", [limit]);
      return rows.rows.map(toOutboxEvent);
    });
  }

  async retryOutboxEvent(eventId: string, now: string): Promise<boolean> {
    return this.withQuery(async (q) => {
      const result = await this.query<{ id: string }>(
        q,
        `UPDATE outbox_events
         SET status = 'pending', attempts = 0, available_at = $1, locked_at = NULL,
             delivered_at = NULL, last_error = NULL
         WHERE id = $2 AND status = 'failed' RETURNING id`,
        [now, eventId],
      );
      return result.rows.length > 0;
    });
  }

  async getAdminCounts(): Promise<FormAuthorityAdminCounts> {
    return this.withQuery(async (q) => {
      const forms = await this.query<{ count: number | string }>(q, "SELECT COUNT(*) AS count FROM form_current");
      const sessions = await this.query<{ total: number | string; draft: number | string; submitted: number | string }>(
        q,
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END), 0) AS draft,
                COALESCE(SUM(CASE WHEN status = 'submitted' THEN 1 ELSE 0 END), 0) AS submitted
         FROM sessions`,
      );
      const submissions = await this.query<{ count: number | string }>(q, "SELECT COUNT(*) AS count FROM submissions");
      const outboxRows = await this.query<{ status: string; count: number | string }>(
        q,
        "SELECT status, COUNT(*) AS count FROM outbox_events GROUP BY status",
      );
      const sessionRow = sessions.rows[0];
      const counts: FormAuthorityAdminCounts = {
        forms: Number(forms.rows[0]?.count ?? 0),
        sessionsTotal: Number(sessionRow?.total ?? 0),
        sessionsDraft: Number(sessionRow?.draft ?? 0),
        sessionsSubmitted: Number(sessionRow?.submitted ?? 0),
        submissions: Number(submissions.rows[0]?.count ?? 0),
        outboxPending: 0,
        outboxProcessing: 0,
        outboxDelivered: 0,
        outboxFailed: 0,
      };
      for (const row of outboxRows.rows) {
        if (row.status === "pending") counts.outboxPending = Number(row.count);
        else if (row.status === "processing") counts.outboxProcessing = Number(row.count);
        else if (row.status === "delivered") counts.outboxDelivered = Number(row.count);
        else if (row.status === "failed") counts.outboxFailed = Number(row.count);
      }
      return counts;
    });
  }
}

/** Create and initialise a PostgreSQL store (migrations completed before resolve). */
export async function createPostgresFormAuthorityStore(
  options: PostgresFormAuthorityStoreOptions,
): Promise<PostgresFormAuthorityStore> {
  const store = new PostgresFormAuthorityStore(options);
  await store.initialize();
  return store;
}
