import { afterEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import {
  createAuthoritativeSessionRecord,
  type AuthoritativeSessionRecord,
  type FormSubmitPayload,
} from "@crownforms/core";
import {
  FormAuthorityService,
  FormAuthorityVersionConflictError,
  PostgresFormAuthorityStore,
  hashFormDefinition,
  type FormAuthorityOutboxEventInput,
  type PostgresQueryable,
} from "../src";

function sampleDefinition() {
  return {
    format: "crownforms/form" as const,
    version: "1.0" as const,
    id: "benefits",
    name: "benefits",
    title: "Benefits application",
    description: "Apply for a benefit.",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [
          { key: "name", type: "text" as const, label: "Name", required: true },
          { key: "amount", type: "number" as const, label: "Amount", defaultValue: "10" },
          { key: "agree", type: "checkbox" as const, label: "I agree", required: true },
        ],
      },
    ],
  };
}

function publishedVersion(definition = sampleDefinition(), version = "v1") {
  return {
    formId: definition.id,
    version,
    hash: hashFormDefinition(definition),
    definition,
    publishedAt: "2026-12-22T12:00:00.000Z",
  };
}

function createSessionRecord(id = "session-1", ownerId = "alice"): AuthoritativeSessionRecord {
  const definition = sampleDefinition();
  return createAuthoritativeSessionRecord({
    id,
    definition,
    formVersion: "v1",
    definitionHash: hashFormDefinition(definition),
    ownerId,
    now: "2026-12-22T12:00:00.000Z",
  }).session;
}

function submittedRecord(record: AuthoritativeSessionRecord, idempotencyKey: string): AuthoritativeSessionRecord {
  const payload: FormSubmitPayload = {
    formId: record.formId,
    name: "benefits",
    title: "Benefits application",
    values: { name: "Ada", agree: true },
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

interface Harness {
  db: PGlite;
  createStore(options?: { useSkipLocked?: boolean }): PostgresFormAuthorityStore;
}

const stores: PostgresFormAuthorityStore[] = [];
const databases: PGlite[] = [];

function createHarness(): Harness {
  const db = new PGlite();
  databases.push(db);
  // Real PostgreSQL (compiled to WASM) behind a pg-like queryable adapter.
  const queryable: PostgresQueryable = {
    async query<Row = Record<string, unknown>>(text: string, params: unknown[] = []) {
      const result = await db.query<Row>(text, params);
      return {
        rows: result.rows,
        rowCount: result.affectedRows ?? result.rowCount ?? null,
      };
    },
  };
  return {
    db,
    createStore(options = {}) {
      const store = new PostgresFormAuthorityStore({
        client: queryable,
        // Real PostgreSQL supports both advisory locks and SKIP LOCKED.
        useAdvisoryLock: true,
        useSkipLocked: options.useSkipLocked ?? true,
      });
      stores.push(store);
      return store;
    },
  };
}

afterEach(async () => {
  for (const store of stores.splice(0)) {
    try {
      await store.close();
    } catch {
      // Ignore cleanup errors.
    }
  }
  for (const db of databases.splice(0)) {
    try {
      await db.close();
    } catch {
      // Ignore cleanup errors.
    }
  }
});

describe("PostgresFormAuthorityStore conformance", () => {
  it("applies migrations and publishes immutable versions atomically", async () => {
    const harness = createHarness();
    const store = harness.createStore();
    await store.initialize();
    expect(await store.ping()).toBe(true);
    expect(await store.appliedMigrations()).toEqual([
      expect.objectContaining({ version: 1, name: "form_authority_core" }),
    ]);

    const definition = sampleDefinition();
    const record = publishedVersion(definition);
    await store.saveFormVersion(record);
    expect(await store.getFormVersion("benefits", "v1")).toEqual(record);
    expect(await store.getCurrentFormVersion("benefits")).toEqual(record);
    expect(await store.listCurrentFormVersions()).toEqual([record]);

    // Re-publishing identical content is idempotent; different content conflicts.
    await expect(store.saveFormVersion(record)).resolves.toBeUndefined();
    await expect(store.saveFormVersion({ ...record, hash: "different" })).rejects.toBeInstanceOf(
      FormAuthorityVersionConflictError,
    );

    const v2 = {
      ...publishedVersion({ ...definition, title: "Benefits application v2" }, "v2"),
      publishedAt: "2026-12-22T13:00:00.000Z",
    };
    await store.saveFormVersion(v2);
    expect((await store.getCurrentFormVersion("benefits"))?.version).toBe("v2");
    expect((await store.getFormVersion("benefits", "v1"))?.definition.title).toBe("Benefits application");
    expect((await store.listFormVersions("benefits")).map((item) => item.version)).toEqual(["v2", "v1"]);
    expect(await store.setCurrentFormVersion("benefits", "v1", "2026-12-22T14:00:00.000Z")).toBe(true);
    expect((await store.getCurrentFormVersion("benefits"))?.version).toBe("v1");
    expect(await store.setCurrentFormVersion("benefits", "missing", "2026-12-22T14:00:00.000Z")).toBe(false);

    // Migrations are idempotent across a second worker/store connected to the same database.
    const second = harness.createStore();
    await second.initialize();
    expect((await second.getCurrentFormVersion("benefits"))?.version).toBe("v1");
    expect(await second.appliedMigrations()).toHaveLength(1);
  });

  it("uses optimistic revision checks for session saves and supports session CRUD", async () => {
    const harness = createHarness();
    const store = harness.createStore();
    await store.saveFormVersion(publishedVersion());
    const session = createSessionRecord();
    await store.createSession(session);
    expect(await store.getSession(session.id)).toEqual(session);
    await expect(store.createSession(session)).rejects.toThrow();

    expect(await store.saveSession({ ...session, revision: 2 }, { expectedRevision: 7 })).toBe(false);
    expect((await store.getSession(session.id))?.revision).toBe(1);
    const updated = { ...session, revision: 2, updatedAt: "2026-12-22T12:00:01.000Z" };
    expect(await store.saveSession(updated, { expectedRevision: 1 })).toBe(true);
    expect((await store.getSession(session.id))?.revision).toBe(2);
    expect(await store.saveSession({ ...updated, revision: 3 }, { expectedRevision: 1 })).toBe(false);
    expect((await store.getSession(session.id))?.revision).toBe(2);

    expect(await store.deleteSessionsBefore("2026-12-22T12:00:02.000Z", { status: "draft" })).toBe(1);
    expect(await store.getSession(session.id)).toBeUndefined();
  });

  it("commits submissions, idempotency keys and outbox events atomically and rolls back failures", async () => {
    const harness = createHarness();
    const store = harness.createStore();
    await store.saveFormVersion(publishedVersion());
    const session = createSessionRecord();
    await store.createSession(session);
    const submitted = submittedRecord(session, "idem-1");
    const outbox: FormAuthorityOutboxEventInput[] = [
      { id: "event-1", type: "action", sessionId: session.id, data: { action: { id: "notify", type: "email" } } },
      { id: "event-2", type: "action", sessionId: session.id, data: { action: { id: "audit", type: "custom" } } },
    ];
    const committed = await store.commitSubmission(submitted, {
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
    expect((await store.getSession(session.id))?.status).toBe("submitted");
    expect((await store.getSession(session.id))?.idempotencyKey).toBe("idem-1");
    const submission = await store.getSubmission(session.id);
    expect(submission?.reference).toBe("REF-1");
    expect(submission?.payload.values).toEqual({ name: "Ada", agree: true });

    // A second commit from the old revision cannot overwrite the submission.
    expect(
      await store.commitSubmission(submittedRecord(session, "idem-2"), {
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
    expect((await store.getSubmission(session.id))?.reference).toBe("REF-1");

    // Duplicate outbox ids roll back the whole commit (session, submission and events).
    const rollbackSession = createSessionRecord("session-rollback");
    await store.createSession(rollbackSession);
    const rollbackSubmitted = submittedRecord(rollbackSession, "idem-rollback");
    const duplicateEvent: FormAuthorityOutboxEventInput = {
      id: "duplicate",
      type: "action",
      sessionId: rollbackSession.id,
      data: { action: { type: "email" } },
    };
    await expect(
      store.commitSubmission(rollbackSubmitted, {
        expectedRevision: rollbackSession.revision,
        submission: {
          sessionId: rollbackSession.id,
          formId: rollbackSession.formId,
          formVersion: rollbackSession.formVersion,
          ownerId: rollbackSession.ownerId,
          reference: "REF-ROLLBACK",
          idempotencyKey: "idem-rollback",
          payload: rollbackSubmitted.payload!,
          confirmation: rollbackSubmitted.confirmation!,
          submittedAt: rollbackSubmitted.submittedAt!,
        },
        outbox: [duplicateEvent, duplicateEvent],
      }),
    ).rejects.toThrow();
    expect((await store.getSession(rollbackSession.id))?.status).toBe("draft");
    expect(await store.getSubmission(rollbackSession.id)).toBeUndefined();
  });

  it("claims outbox events with leases, retries, failures, completion and listing", async () => {
    const harness = createHarness();
    const store = harness.createStore();
    await store.saveFormVersion(publishedVersion());
    const session = createSessionRecord();
    await store.createSession(session);
    const submitted = submittedRecord(session, "idem-lease");
    await store.commitSubmission(submitted, {
      expectedRevision: session.revision,
      submission: {
        sessionId: session.id,
        formId: session.formId,
        formVersion: session.formVersion,
        ownerId: session.ownerId,
        reference: "REF-LEASE",
        idempotencyKey: "idem-lease",
        payload: submitted.payload!,
        confirmation: submitted.confirmation!,
        submittedAt: submitted.submittedAt!,
      },
      outbox: [
        { id: "event-1", type: "action", sessionId: session.id, data: { n: 1 } },
        { id: "event-2", type: "action", sessionId: session.id, data: { n: 2 } },
      ],
    });

    const claimed = await store.claimOutboxEvents({ limit: 10, now: "2026-12-22T12:00:05.000Z", leaseMs: 1000 });
    expect(claimed.map((event) => event.id)).toEqual(["event-1", "event-2"]);
    expect(claimed.every((event) => event.status === "processing" && event.attempts === 1)).toBe(true);
    expect(claimed[0]?.lockedAt).toBe("2026-12-22T12:00:05.000Z");

    // While the lease is active nothing else is claimed.
    expect(await store.claimOutboxEvents({ limit: 10, now: "2026-12-22T12:00:05.500Z", leaseMs: 1000 })).toEqual([]);
    // After the lease expires the events return to pending and are retried with incremented attempts.
    const retried = await store.claimOutboxEvents({ limit: 10, now: "2026-12-22T12:00:07.000Z", leaseMs: 1000 });
    expect(retried.map((event) => event.id)).toEqual(["event-1", "event-2"]);
    expect(retried[0]?.attempts).toBe(2);

    await store.completeOutboxEvent("event-1", "2026-12-22T12:00:07.500Z");
    await store.failOutboxEvent("event-2", {
      now: "2026-12-22T12:00:07.500Z",
      attempts: 2,
      availableAt: "2026-12-22T12:00:08.000Z",
      lastError: "smtp unavailable",
      maxAttempts: 3,
    });
    const afterFail = await store.listOutboxEvents({ status: "pending" });
    expect(afterFail.map((event) => event.id)).toEqual(["event-2"]);
    expect(afterFail[0]).toMatchObject({ attempts: 2, availableAt: "2026-12-22T12:00:08.000Z", lastError: "smtp unavailable" });
    expect((await store.listOutboxEvents({ status: "delivered" })).map((event) => event.id)).toEqual(["event-1"]);

    expect((await store.claimOutboxEvents({ limit: 10, now: "2026-12-22T12:00:08.000Z", leaseMs: 1000 })).map((event) => event.id)).toEqual([
      "event-2",
    ]);
    await store.failOutboxEvent("event-2", {
      now: "2026-12-22T12:00:08.500Z",
      attempts: 3,
      availableAt: "2026-12-22T12:00:09.000Z",
      lastError: "smtp unavailable",
      maxAttempts: 3,
    });
    expect(await store.claimOutboxEvents({ limit: 10, now: "2026-12-22T12:00:20.000Z", leaseMs: 1000 })).toEqual([]);
    expect((await store.listOutboxEvents({ status: "failed" })).map((event) => event.id)).toEqual(["event-2"]);

    expect(await store.retryOutboxEvent("event-2", "2026-12-22T12:00:25.000Z")).toBe(true);
    expect(await store.retryOutboxEvent("event-2", "2026-12-22T12:00:25.000Z")).toBe(false);
    expect(await store.retryOutboxEvent("missing", "2026-12-22T12:00:25.000Z")).toBe(false);
    const retriedByAdmin = await store.claimOutboxEvents({ limit: 10, now: "2026-12-22T12:00:25.000Z", leaseMs: 1000 });
    expect(retriedByAdmin).toHaveLength(1);
    expect(retriedByAdmin[0]).toMatchObject({ id: "event-2", attempts: 1, status: "processing" });

    expect(await store.claimOutboxEvents({ limit: 0, now: "2026-12-22T12:00:25.000Z", leaseMs: 1000 })).toEqual([]);
    await expect(store.claimOutboxEvents({ limit: 1, now: "not-a-date", leaseMs: 1000 })).rejects.toThrow(/Invalid ISO timestamp/);

    const standalone = await store.enqueueOutboxEvent(
      {
        id: "payment-event-1",
        type: "payment.action",
        sessionId: session.id,
        data: { action: { id: "receipt" }, payment: { status: "paid" } },
      },
      "2026-12-22T12:00:26.000Z",
    );
    expect(standalone).toMatchObject({
      id: "payment-event-1",
      type: "payment.action",
      sessionId: session.id,
      status: "pending",
      attempts: 0,
      createdAt: "2026-12-22T12:00:26.000Z",
    });
    const duplicateStandalone = await store.enqueueOutboxEvent(
      { id: "payment-event-1", type: "payment.action", sessionId: session.id, data: { changed: true } },
      "2026-12-22T12:00:27.000Z",
    );
    expect(duplicateStandalone).toEqual(standalone);
    expect((await store.listOutboxEvents({ status: "pending" })).find((event) => event.id === "payment-event-1")).toMatchObject({
      data: { action: { id: "receipt" }, payment: { status: "paid" } },
    });
  });

  it("lets multiple worker stores claim distinct outbox events without duplicates", async () => {
    const harness = createHarness();
    const workerA = harness.createStore();
    await workerA.initialize();
    const workerB = harness.createStore();
    await workerB.initialize();
    await workerA.saveFormVersion(publishedVersion());
    const session = createSessionRecord();
    await workerA.createSession(session);
    const submitted = submittedRecord(session, "idem-workers");
    const events: FormAuthorityOutboxEventInput[] = Array.from({ length: 12 }, (_, index) => ({
      id: `event-${String(index + 1).padStart(2, "0")}`,
      type: "action",
      sessionId: session.id,
      data: { index },
    }));
    await workerA.commitSubmission(submitted, {
      expectedRevision: session.revision,
      submission: {
        sessionId: session.id,
        formId: session.formId,
        formVersion: session.formVersion,
        ownerId: session.ownerId,
        reference: "REF-WORKERS",
        idempotencyKey: "idem-workers",
        payload: submitted.payload!,
        confirmation: submitted.confirmation!,
        submittedAt: submitted.submittedAt!,
      },
      outbox: events,
    });

    // Two worker stores polling the same database must claim disjoint event sets.
    // (PGlite exposes one connection, so these calls are sequential; the live
    // PostgreSQL test below exercises parallel pools with FOR UPDATE SKIP LOCKED.)
    const batchA = await workerA.claimOutboxEvents({ limit: 5, now: "2026-12-22T12:00:06.000Z", leaseMs: 5000 });
    const batchB = await workerB.claimOutboxEvents({ limit: 5, now: "2026-12-22T12:00:06.000Z", leaseMs: 5000 });
    expect(batchA).toHaveLength(5);
    expect(batchB).toHaveLength(5);
    const ids = [...batchA.map((event) => event.id), ...batchB.map((event) => event.id)];
    expect(new Set(ids).size).toBe(10);

    // Remaining events are claimable by a third worker; nothing is left pending.
    const workerC = harness.createStore();
    await workerC.initialize();
    const batchC = await workerC.claimOutboxEvents({ limit: 12, now: "2026-12-22T12:00:06.500Z", leaseMs: 5000 });
    const allIds = [...ids, ...batchC.map((event) => event.id)];
    expect(batchC).toHaveLength(2);
    expect(new Set(allIds).size).toBe(12);
    expect(allIds.sort()).toEqual(events.map((event) => event.id!).sort());
    // A fourth poll finds no pending event while all leases are active.
    const workerD = harness.createStore();
    await workerD.initialize();
    expect(await workerD.claimOutboxEvents({ limit: 12, now: "2026-12-22T12:00:07.000Z", leaseMs: 5000 })).toEqual([]);

    // Worker crash/failover: after leases expire a new worker reclaims unfinished events.
    const failover = await workerD.claimOutboxEvents({ limit: 20, now: "2026-12-22T12:00:20.000Z", leaseMs: 5000 });
    expect(failover).toHaveLength(12);
    expect(failover.every((event) => event.attempts === 2)).toBe(true);
  });

  it("lists submissions/sessions with filters and pagination and reports admin counts", async () => {
    const harness = createHarness();
    const store = harness.createStore();
    await store.saveFormVersion(publishedVersion());
    for (const [index, id] of ["session-1", "session-2", "session-3"].entries()) {
      const session = {
        ...createSessionRecord(id),
        updatedAt: `2026-12-22T12:00:0${index}.000Z`,
      };
      await store.createSession(session);
    }
    const base = createSessionRecord("session-1");
    for (const [index, id] of ["session-1", "session-2"].entries()) {
      const session = await store.getSession(id);
      const submitted = submittedRecord(session!, `idem-${index}`);
      await store.commitSubmission(submitted, {
        expectedRevision: session!.revision,
        submission: {
          sessionId: id,
          formId: session!.formId,
          formVersion: session!.formVersion,
          ownerId: session!.ownerId,
          reference: `REF-${index + 1}`,
          idempotencyKey: `idem-${index}`,
          payload: submitted.payload!,
          confirmation: submitted.confirmation!,
          submittedAt: `2026-12-22T12:01:0${index}.000Z`,
        },
        outbox: [{ id: `outbox-${index}`, type: "action", sessionId: id, data: { index } }],
      });
    }
    // The session-2 submission timestamp is later than session-1; force distinct order.
    const byForm = await store.listSubmissions({ formId: "benefits", limit: 1, offset: 0 });
    expect(byForm.total).toBe(2);
    expect(byForm.items).toHaveLength(1);
    const page2 = await store.listSubmissions({ formId: "benefits", limit: 1, offset: 1 });
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0]?.sessionId).not.toBe(byForm.items[0]?.sessionId);
    expect((await store.listSubmissions({ formId: "other" })).total).toBe(0);

    const drafts = await store.listSessions({ status: "draft" });
    expect(drafts.total).toBe(1);
    expect(drafts.items[0]).toMatchObject({ id: "session-3", status: "draft", phase: "form" });
    const submittedSessions = await store.listSessions({ status: "submitted", limit: 1, offset: 0 });
    expect(submittedSessions.total).toBe(2);
    expect(submittedSessions.items).toHaveLength(1);
    expect(submittedSessions.items[0]?.submittedAt).toBeTruthy();

    const counts = await store.getAdminCounts();
    expect(counts).toEqual({
      forms: 1,
      sessionsTotal: 3,
      sessionsDraft: 1,
      sessionsSubmitted: 2,
      submissions: 2,
      outboxPending: 2,
      outboxProcessing: 0,
      outboxDelivered: 0,
      outboxFailed: 0,
    });
    expect(base.id).toBe("session-1");

    expect(await store.deleteSessionsBefore("2026-12-22T12:00:02.500Z", { status: "draft" })).toBe(1);
    expect(await store.getSession("session-3")).toBeUndefined();
    expect((await store.listSessions()).total).toBe(2);
  });

  it("works as the authoritative FormAuthorityService store for publish/session/input/submit flows", async () => {
    const harness = createHarness();
    const store = harness.createStore();
    const service = new FormAuthorityService({
      store,
      now: () => new Date("2026-12-22T12:00:00.000Z"),
      uploads: false,
    });
    const published = await service.publishForm(sampleDefinition(), { version: "v1" });
    expect(published.formId).toBe("benefits");
    const principal = { id: "alice" };
    const created = await service.createSession("benefits", principal);
    const applied = await service.applyInputs(created.view.sessionId, principal, created.view.revision, {
      name: "Ada",
      agree: true,
      amount: "15",
    });
    expect(applied.ok).toBe(true);
    const submitted = await service.submit(created.view.sessionId, principal, applied.session.revision, "idem-service");
    expect(submitted.ok).toBe(true);
    const stored = await store.getSubmission(created.view.sessionId);
    expect(stored?.reference).toBeTruthy();
    expect(stored?.payload.values).toMatchObject({ name: "Ada", agree: true, amount: "15" });
    expect((await store.getAdminCounts())).toMatchObject({ forms: 1, submissions: 1, sessionsSubmitted: 1 });
  });
});
