import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import {
  createAuthoritativeSessionRecord,
  type AuthoritativeSessionRecord,
  type FormDefinition,
  type FormSubmitPayload,
} from "@crownforms/core";
import {
  FormAuthorityVersionConflictError,
  PostgresFormAuthorityStore,
  migrateSqliteAuthorityToPostgres,
  readSqliteAuthoritySnapshot,
  verifySqlitePostgresParity,
  type PostgresQueryable,
} from "../src";

const directories: string[] = [];
const stores: PostgresFormAuthorityStore[] = [];
const databases: PGlite[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-pg-migration-"));
  directories.push(directory);
  return directory;
}

function definition(title = "Benefits application"): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "benefits",
    name: "benefits",
    title,
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [{ key: "name", type: "text", label: "Name", required: true }],
      },
    ],
  };
}

function createSqliteSource(sqlitePath: string): {
  draft: AuthoritativeSessionRecord;
  submitted: AuthoritativeSessionRecord;
} {
  const db = new DatabaseSync(sqlitePath);
  db.exec(`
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
      submitted_at TEXT
    );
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
  `);
  const v1 = definition("Benefits application");
  const v2 = definition("Benefits application v2");
  const insertVersion = db.prepare(
    "INSERT INTO form_versions (form_id, version, hash, definition_json, published_at) VALUES (?, ?, ?, ?, ?)",
  );
  insertVersion.run("benefits", "v1", "hash-v1", JSON.stringify(v1), "2026-12-22T10:00:00.000Z");
  insertVersion.run("benefits", "v2", "hash-v2", JSON.stringify(v2), "2026-12-22T11:00:00.000Z");
  db.prepare("INSERT INTO form_current (form_id, version, updated_at) VALUES (?, ?, ?)").run(
    "benefits",
    "v1",
    "2026-12-22T12:00:00.000Z",
  );
  const draft = createAuthoritativeSessionRecord({
    id: "session-draft",
    definition: v1,
    formVersion: "v1",
    definitionHash: "hash-v1",
    ownerId: "alice",
    now: "2026-12-22T12:00:00.000Z",
  }).session;
  const baseSubmitted = createAuthoritativeSessionRecord({
    id: "session-submitted",
    definition: v1,
    formVersion: "v1",
    definitionHash: "hash-v1",
    ownerId: "bob",
    now: "2026-12-22T12:00:00.000Z",
  }).session;
  const payload: FormSubmitPayload = {
    formId: "benefits",
    name: "benefits",
    title: "Benefits application",
    values: { name: "Bob" },
    tokens: { caseRef: "CASE-1" },
    valid: true,
    submittedAt: "2026-12-22T12:05:00.000Z",
    reference: "REF-1",
  };
  const submitted: AuthoritativeSessionRecord = {
    ...baseSubmitted,
    revision: 3,
    status: "submitted",
    phase: "success",
    updatedAt: "2026-12-22T12:05:00.000Z",
    submittedAt: "2026-12-22T12:05:00.000Z",
    idempotencyKey: "idem-1",
    confirmation: { reference: "REF-1", message: "Thanks" },
    payload,
  };
  const insertSession = db.prepare(
    `INSERT INTO sessions (id, form_id, form_version, owner_id, status, revision, record_json, created_at, updated_at, submitted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const session of [draft, submitted]) {
    insertSession.run(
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
    );
  }
  db.prepare(
    `INSERT INTO submissions (session_id, form_id, form_version, owner_id, reference, idempotency_key, payload_json, confirmation_json, submitted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    submitted.id,
    "benefits",
    "v1",
    "bob",
    "REF-1",
    "idem-1",
    JSON.stringify(payload),
    JSON.stringify(submitted.confirmation),
    submitted.submittedAt!,
  );
  const insertEvent = db.prepare(
    `INSERT INTO outbox_events (id, type, session_id, data_json, created_at, available_at, attempts, status, locked_at, delivered_at, last_error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insertEvent.run(
    "event-1",
    "action",
    submitted.id,
    JSON.stringify({ action: { id: "notify", type: "email" } }),
    "2026-12-22T12:05:00.000Z",
    "2026-12-22T12:05:00.000Z",
    0,
    "pending",
    null,
    null,
    null,
  );
  insertEvent.run(
    "event-2",
    "payment.action",
    draft.id,
    JSON.stringify({ trigger: "payment.paid", payment: { status: "paid" } }),
    "2026-12-22T12:06:00.000Z",
    "2026-12-22T12:06:00.000Z",
    2,
    "delivered",
    null,
    "2026-12-22T12:06:05.000Z",
    null,
  );
  insertEvent.run(
    "event-3",
    "action",
    draft.id,
    JSON.stringify({ action: { id: "failed", type: "webhook" } }),
    "2026-12-22T12:07:00.000Z",
    "2026-12-22T12:17:00.000Z",
    5,
    "failed",
    null,
    null,
    "smtp unavailable",
  );
  insertEvent.run(
    "event-4",
    "action",
    draft.id,
    JSON.stringify({ action: { id: "processing", type: "webhook" } }),
    "2026-12-22T12:08:00.000Z",
    "2026-12-22T12:08:00.000Z",
    1,
    "processing",
    "2026-12-22T12:08:01.000Z",
    null,
    null,
  );
  db.close();
  return { draft, submitted };
}

function createHarness() {
  const db = new PGlite();
  databases.push(db);
  const queryable: PostgresQueryable = {
    async query<Row = Record<string, unknown>>(text: string, params: unknown[] = []) {
      const result = await db.query<Row>(text, params);
      return { rows: result.rows, rowCount: result.affectedRows ?? result.rowCount ?? null };
    },
  };
  return {
    createStore() {
      const store = new PostgresFormAuthorityStore({ client: queryable, useAdvisoryLock: true });
      stores.push(store);
      return store;
    },
  };
}

afterEach(async () => {
  for (const store of stores.splice(0).reverse()) {
    await store.close().catch(() => undefined);
  }
  for (const db of databases.splice(0).reverse()) {
    await db.close().catch(() => undefined);
  }
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("SQLite to PostgreSQL authority migration", () => {
  it("migrates forms, sessions, submissions and outbox state in one verified transaction", async () => {
    const directory = tempDirectory();
    const sqlitePath = path.join(directory, "host.sqlite");
    const source = createSqliteSource(sqlitePath);
    const snapshot = readSqliteAuthoritySnapshot(sqlitePath);
    expect(snapshot.formVersions).toHaveLength(2);
    expect(snapshot.sessions).toHaveLength(2);
    expect(snapshot.submissions).toHaveLength(1);
    expect(snapshot.outboxEvents.map((event) => event.status)).toEqual([
      "pending",
      "delivered",
      "failed",
      "processing",
    ]);

    const target = createHarness().createStore();
    await target.initialize();
    const result = await migrateSqliteAuthorityToPostgres({ sqlitePath, target });
    expect(result.ownsTarget).toBe(false);
    expect(result.verification).toMatchObject({
      ok: true,
      sourceCounts: { formVersions: 2, currentVersions: 1, sessions: 2, submissions: 1, outboxEvents: 4 },
      targetCounts: { formVersions: 2, currentVersions: 1, sessions: 2, submissions: 1, outboxEvents: 4 },
      mismatches: [],
    });

    expect((await target.getCurrentFormVersion("benefits"))?.version).toBe("v1");
    expect((await target.getFormVersion("benefits", "v2"))?.definition.title).toBe("Benefits application v2");
    expect(await target.getSession("session-draft")).toEqual(source.draft);
    expect(await target.getSession("session-submitted")).toEqual(source.submitted);
    expect(await target.getSubmission("session-submitted")).toMatchObject({
      reference: "REF-1",
      idempotencyKey: "idem-1",
      payload: { values: { name: "Bob" } },
      confirmation: { reference: "REF-1" },
    });
    const outbox = await target.listOutboxEvents({ limit: 20 });
    expect(outbox.find((event) => event.id === "event-2")).toMatchObject({
      status: "delivered",
      attempts: 2,
      deliveredAt: "2026-12-22T12:06:05.000Z",
      data: { trigger: "payment.paid" },
    });
    expect(outbox.find((event) => event.id === "event-3")).toMatchObject({
      status: "failed",
      attempts: 5,
      lastError: "smtp unavailable",
    });
    expect(outbox.find((event) => event.id === "event-4")).toMatchObject({
      status: "processing",
      lockedAt: "2026-12-22T12:08:01.000Z",
    });

    // Re-running merge is idempotent and leaves counts unchanged.
    const again = await migrateSqliteAuthorityToPostgres({ sqlitePath, target });
    expect(again.verification.ok).toBe(true);
    expect((await target.getAdminCounts()).sessionsTotal).toBe(2);
    expect((await target.getAdminCounts()).submissions).toBe(1);

    // Replace mode clears target-only rows while restoring the source snapshot.
    await target.saveFormVersion({
      formId: "target-only",
      version: "v1",
      hash: "hash-target-only",
      definition: { ...definition(), id: "target-only", name: "target-only" },
      publishedAt: "2026-12-22T13:00:00.000Z",
    });
    expect(await target.getCurrentFormVersion("target-only")).toBeTruthy();
    const replaced = await migrateSqliteAuthorityToPostgres({ sqlitePath, target, mode: "replace" });
    expect(replaced.verification.ok).toBe(true);
    expect(await target.getFormVersion("target-only", "v1")).toBeUndefined();
    expect((await target.getCurrentFormVersion("benefits"))?.version).toBe("v1");

    // Parity verification catches drift in a target row.
    await target.saveSession({ ...source.draft, revision: source.draft.revision + 1 });
    const drift = await verifySqlitePostgresParity(sqlitePath, target);
    expect(drift.ok).toBe(false);
    expect(drift.mismatches.some((item) => item.includes("session session-draft differs"))).toBe(true);
  }, 20_000);

  it("rejects missing/corrupt sources and conflicting target versions", async () => {
    const directory = tempDirectory();
    const sqlitePath = path.join(directory, "host.sqlite");
    createSqliteSource(sqlitePath);
    const harness = createHarness();
    const target = harness.createStore();
    await target.initialize();

    // Conflict with an existing target version fails before touching other tables.
    await target.saveFormVersion({
      formId: "benefits",
      version: "v1",
      hash: "different-hash",
      definition: definition(),
      publishedAt: "2026-12-22T10:00:00.000Z",
    });
    await expect(migrateSqliteAuthorityToPostgres({ sqlitePath, target })).rejects.toBeInstanceOf(
      FormAuthorityVersionConflictError,
    );
    expect(await target.getSession("session-draft")).toBeUndefined();

    await expect(migrateSqliteAuthorityToPostgres({ sqlitePath: path.join(directory, "missing.sqlite"), target })).rejects.toThrow(
      /not found/i,
    );
    const emptyPath = path.join(directory, "empty.sqlite");
    const empty = new DatabaseSync(emptyPath);
    empty.exec("CREATE TABLE unrelated (id TEXT)");
    empty.close();
    await expect(migrateSqliteAuthorityToPostgres({ sqlitePath: emptyPath, target })).rejects.toThrow(
      /missing CrownForms authority tables/i,
    );
  }, 20_000);
});
