import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAuthoritativeSessionRecord,
  type AuthoritativeSessionRecord,
  type FormSubmitPayload,
} from "@crownforms/core";
import {
  FormAuthorityVersionConflictError,
  hashFormDefinition,
  type FormAuthorityOutboxEventInput,
} from "@crownforms/server";
import { SqliteFormAuthorityStore } from "../src";
import { sampleForm } from "./fixtures";

const directories: string[] = [];
const stores: SqliteFormAuthorityStore[] = [];

function tempDatabase(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-store-"));
  directories.push(directory);
  return path.join(directory, "forms.sqlite");
}

function openStore(filename: string): SqliteFormAuthorityStore {
  const store = new SqliteFormAuthorityStore({ filename });
  stores.push(store);
  return store;
}

function publishedVersion(definition = sampleForm()) {
  return {
    formId: definition.id,
    version: "v1",
    hash: hashFormDefinition(definition),
    definition,
    publishedAt: "2026-12-22T12:00:00.000Z",
  };
}

function createSessionRecord(id = "session-1"): AuthoritativeSessionRecord {
  const definition = sampleForm();
  return createAuthoritativeSessionRecord({
    id,
    definition,
    formVersion: "v1",
    definitionHash: hashFormDefinition(definition),
    ownerId: "alice",
    now: "2026-12-22T12:00:00.000Z",
  }).session;
}

function submittedRecord(record: AuthoritativeSessionRecord, idempotencyKey: string): AuthoritativeSessionRecord {
  const payload: FormSubmitPayload = {
    formId: record.formId,
    name: "benefits",
    title: "Benefits application",
    values: { name: "Ada" },
    tokens: {},
    valid: true,
    submittedAt: "2026-12-22T12:00:05.000Z",
    reference: "REF-1",
    actions: [{ id: "notify", type: "email", title: "Notify team", config: { to: "team@example.gov.uk" } }],
  };
  return {
    ...record,
    revision: record.revision + 1,
    status: "submitted",
    phase: "success",
    updatedAt: "2026-12-22T12:00:05.000Z",
    submittedAt: "2026-12-22T12:00:05.000Z",
    idempotencyKey,
    confirmation: { reference: "REF-1", message: "Thanks" },
    payload,
  };
}

afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.close();
    } catch {
      // Already closed by a test.
    }
  }
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("SqliteFormAuthorityStore", () => {
  it("migrates, publishes immutable versions atomically and persists across reopen", () => {
    const filename = tempDatabase();
    const store = openStore(filename);
    const definition = sampleForm();
    const record = publishedVersion(definition);
    store.saveFormVersion(record);

    expect(store.getFormVersion("benefits", "v1")).toEqual(record);
    expect(store.getCurrentFormVersion("benefits")).toEqual(record);
    expect(store.listCurrentFormVersions()).toEqual([record]);

    // Re-publishing identical content is idempotent; different content conflicts.
    expect(() => store.saveFormVersion(record)).not.toThrow();
    expect(() =>
      store.saveFormVersion({ ...record, hash: "different", definition: { ...definition, title: "Changed" } }),
    ).toThrow(FormAuthorityVersionConflictError);

    // Publishing a second version updates the current pointer.
    const v2 = {
      ...publishedVersion({ ...definition, title: "Benefits application v2" }),
      version: "v2",
      hash: "hash-v2",
      publishedAt: "2026-12-22T13:00:00.000Z",
    };
    store.saveFormVersion(v2);
    expect(store.getCurrentFormVersion("benefits")?.version).toBe("v2");
    expect(store.getFormVersion("benefits", "v1")?.definition.title).toBe("Benefits application");

    const session = createSessionRecord();
    store.createSession(session);
    expect(store.getSession(session.id)).toEqual(session);

    store.close();
    const reopened = openStore(filename);
    expect(reopened.getCurrentFormVersion("benefits")?.version).toBe("v2");
    expect(reopened.getSession(session.id)?.ownerId).toBe("alice");

    const raw = new DatabaseSync(filename);
    try {
      const versionRow = raw.prepare("PRAGMA user_version").get() as { user_version: number };
      const journal = raw.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
      expect(versionRow.user_version).toBe(1);
      expect(journal.journal_mode).toBe("wal");
    } finally {
      raw.close();
    }
  });

  it("uses optimistic revision checks for session saves", () => {
    const store = openStore(tempDatabase());
    store.saveFormVersion(publishedVersion());
    const session = createSessionRecord();
    store.createSession(session);

    expect(store.saveSession({ ...session, revision: 2 }, { expectedRevision: 7 })).toBe(false);
    expect(store.getSession(session.id)?.revision).toBe(1);

    const updated = { ...session, revision: 2, updatedAt: "2026-12-22T12:00:01.000Z" };
    expect(store.saveSession(updated, { expectedRevision: 1 })).toBe(true);
    expect(store.getSession(session.id)?.revision).toBe(2);
    // A second writer using the stale revision is rejected.
    expect(store.saveSession({ ...updated, revision: 3 }, { expectedRevision: 1 })).toBe(false);
    expect(store.getSession(session.id)?.revision).toBe(2);
  });

  it("commits submissions, idempotency keys and outbox events atomically", () => {
    const store = openStore(tempDatabase());
    store.saveFormVersion(publishedVersion());
    const session = createSessionRecord();
    store.createSession(session);
    const submitted = submittedRecord(session, "idem-1");
    const outbox: FormAuthorityOutboxEventInput[] = [
      {
        id: "event-1",
        type: "action",
        sessionId: session.id,
        data: { action: { id: "notify", type: "email" } },
      },
      {
        id: "event-2",
        type: "action",
        sessionId: session.id,
        data: { action: { id: "audit", type: "custom" } },
      },
    ];
    const committed = store.commitSubmission(submitted, {
      expectedRevision: session.revision,
      submission: {
        sessionId: session.id,
        formId: session.formId,
        formVersion: session.formVersion,
        ownerId: session.ownerId,
        reference: "REF-1",
        idempotencyKey: "idem-1",
        payload: submitted.payload!,
        confirmation: submitted.confirmation!,
        submittedAt: submitted.submittedAt!,
      },
      outbox,
    });
    expect(committed).toBe(true);
    expect(store.getSession(session.id)?.status).toBe("submitted");
    expect(store.getSession(session.id)?.idempotencyKey).toBe("idem-1");
    const submission = store.getSubmission(session.id);
    expect(submission?.reference).toBe("REF-1");
    expect(submission?.payload.values).toEqual({ name: "Ada" });

    // A second commit from the old revision cannot overwrite the submission.
    expect(
      store.commitSubmission(submittedRecord(session, "idem-2"), {
        expectedRevision: session.revision,
        submission: {
          sessionId: session.id,
          formId: session.formId,
          formVersion: session.formVersion,
          ownerId: session.ownerId,
          reference: "REF-2",
          payload: submitted.payload!,
          confirmation: { reference: "REF-2" },
          submittedAt: submitted.submittedAt!,
        },
      }),
    ).toBe(false);
    expect(store.getSubmission(session.id)?.reference).toBe("REF-1");

    const claimed = store.claimOutboxEvents({ limit: 10, now: "2026-12-22T12:00:05.000Z", leaseMs: 1000 });
    expect(claimed.map((event) => event.id)).toEqual(["event-1", "event-2"]);
    expect(claimed.every((event) => event.status === "processing" && event.attempts === 1)).toBe(true);
    // While the lease is active nothing else is claimed.
    expect(store.claimOutboxEvents({ limit: 10, now: "2026-12-22T12:00:05.500Z", leaseMs: 1000 })).toEqual([]);
    // After the lease expires the events return to pending and retry.
    const retried = store.claimOutboxEvents({ limit: 10, now: "2026-12-22T12:00:07.000Z", leaseMs: 1000 });
    expect(retried.map((event) => event.id)).toEqual(["event-1", "event-2"]);
    expect(retried[0]?.attempts).toBe(2);

    store.completeOutboxEvent("event-1", "2026-12-22T12:00:07.500Z");
    store.failOutboxEvent("event-2", {
      now: "2026-12-22T12:00:07.500Z",
      attempts: 2,
      availableAt: "2026-12-22T12:00:08.000Z",
      lastError: "smtp unavailable",
      maxAttempts: 3,
    });
    expect(store.claimOutboxEvents({ limit: 10, now: "2026-12-22T12:00:08.000Z", leaseMs: 1000 }).map((event) => event.id)).toEqual([
      "event-2",
    ]);
    store.failOutboxEvent("event-2", {
      now: "2026-12-22T12:00:08.500Z",
      attempts: 3,
      availableAt: "2026-12-22T12:00:09.000Z",
      lastError: "smtp unavailable",
      maxAttempts: 3,
    });
    expect(store.claimOutboxEvents({ limit: 10, now: "2026-12-22T12:00:20.000Z", leaseMs: 1000 })).toEqual([]);
  });

  it("rolls back the whole submission transaction if outbox persistence fails", () => {
    const store = openStore(tempDatabase());
    store.saveFormVersion(publishedVersion());
    const session = createSessionRecord();
    store.createSession(session);
    const submitted = submittedRecord(session, "idem-rollback");
    const duplicateEvent: FormAuthorityOutboxEventInput = {
      id: "duplicate",
      type: "action",
      sessionId: session.id,
      data: { action: { type: "email" } },
    };
    expect(() =>
      store.commitSubmission(submitted, {
        expectedRevision: session.revision,
        submission: {
          sessionId: session.id,
          formId: session.formId,
          formVersion: session.formVersion,
          ownerId: session.ownerId,
          reference: "REF-1",
          idempotencyKey: "idem-rollback",
          payload: submitted.payload!,
          confirmation: submitted.confirmation!,
          submittedAt: submitted.submittedAt!,
        },
        outbox: [duplicateEvent, duplicateEvent],
      }),
    ).toThrow();
    expect(store.getSession(session.id)?.status).toBe("draft");
    expect(store.getSubmission(session.id)).toBeUndefined();
    expect(store.claimOutboxEvents({ limit: 10, now: "2026-12-22T12:00:05.000Z", leaseMs: 1000 })).toEqual([]);
  });

  it("prunes sessions by age/status and backs up a consistent database", () => {
    const filename = tempDatabase();
    const store = openStore(filename);
    const definition = sampleForm();
    store.saveFormVersion(publishedVersion(definition));

    const oldDraft = createSessionRecord("old-draft");
    const recentDraft = { ...createSessionRecord("recent-draft"), updatedAt: "2026-12-22T12:09:00.000Z" };
    const oldSubmitted = {
      ...submittedRecord(createSessionRecord("old-submitted"), "idem-old"),
      updatedAt: "2026-12-20T12:00:00.000Z",
      submittedAt: "2026-12-20T12:00:00.000Z",
    };
    store.createSession(oldDraft);
    store.createSession(recentDraft);
    store.createSession(oldSubmitted);

    expect(store.deleteSessionsBefore("2026-12-22T12:05:00.000Z", { status: "draft" })).toBe(1);
    expect(store.getSession("old-draft")).toBeUndefined();
    expect(store.getSession("recent-draft")).toBeDefined();
    expect(store.getSession("old-submitted")).toBeDefined();

    expect(store.deleteSessionsBefore("2026-12-21T00:00:00.000Z", { status: "submitted" })).toBe(1);
    expect(store.getSession("old-submitted")).toBeUndefined();

    const backupDirectory = tempDatabase();
    const backupPath = path.join(path.dirname(backupDirectory), "backup.sqlite");
    store.backup(backupPath);
    expect(fs.existsSync(backupPath)).toBe(true);
    expect(() => store.backup(backupPath)).toThrow(/already exists/);
    const backupDb = new DatabaseSync(backupPath, { readOnly: true });
    try {
      const forms = backupDb.prepare("SELECT COUNT(*) AS count FROM form_versions").get() as { count: number };
      expect(forms.count).toBe(1);
      const sessions = backupDb.prepare("SELECT COUNT(*) AS count FROM sessions").get() as { count: number };
      expect(sessions.count).toBe(1);
    } finally {
      backupDb.close();
    }
  });
});
