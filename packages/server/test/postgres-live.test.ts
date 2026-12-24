import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import {
  createAuthoritativeSessionRecord,
  type AuthoritativeSessionRecord,
} from "@crownforms/core";
import {
  PostgresFormAuthorityStore,
  hashFormDefinition,
  type FormAuthorityOutboxEventInput,
} from "../src";

/**
 * Optional live PostgreSQL conformance test. Set CROWN_FORMS_TEST_DATABASE_URL
 * to an ephemeral/dedicated test database (never a production database) to run
 * real multi-connection SKIP LOCKED and migration-advisory-lock checks.
 * Skipped by default when no database URL is provided.
 */
const connectionString = process.env.CROWN_FORMS_TEST_DATABASE_URL;

function sampleDefinition() {
  return {
    format: "crownforms/form" as const,
    version: "1.0" as const,
    id: "pg-live-form",
    name: "pg-live-form",
    title: "Live PostgreSQL form",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [{ key: "name", type: "text" as const, label: "Name", required: true }],
      },
    ],
  };
}

describe.skipIf(!connectionString)("live PostgreSQL PostgresFormAuthorityStore", () => {
  let adminPool: pg.Pool;

  beforeAll(async () => {
    adminPool = new pg.Pool({ connectionString });
    // Dedicated ephemeral test database: ensure migrations exist, then clear data tables.
    const bootstrap = new PostgresFormAuthorityStore({ connectionString, max: 2 });
    await bootstrap.initialize();
    await bootstrap.close();
    await adminPool.query(
      "TRUNCATE outbox_events, submissions, sessions, form_current, form_versions RESTART IDENTITY CASCADE",
    );
  });

  afterAll(async () => {
    if (!adminPool) return;
    await adminPool.query(
      "TRUNCATE outbox_events, submissions, sessions, form_current, form_versions RESTART IDENTITY CASCADE",
    );
    await adminPool.end();
  });

  it("migrates concurrently across workers and claims outbox events in parallel without duplicates", async () => {
    // Two independent pools/workers start together; migrations must be serialised safely.
    const workerA = new PostgresFormAuthorityStore({ connectionString, max: 4 });
    const workerB = new PostgresFormAuthorityStore({ connectionString, max: 4 });
    const workerC = new PostgresFormAuthorityStore({ connectionString, max: 4 });
    try {
      await Promise.all([workerA.initialize(), workerB.initialize(), workerC.initialize()]);
      expect((await workerA.appliedMigrations()).map((migration) => migration.version)).toContain(1);

      const definition = sampleDefinition();
      const hash = hashFormDefinition(definition);
      await workerA.saveFormVersion({
        formId: definition.id,
        version: "v1",
        hash,
        definition,
        publishedAt: "2026-12-22T12:00:00.000Z",
      });
      const session: AuthoritativeSessionRecord = createAuthoritativeSessionRecord({
        id: "pg-live-session",
        definition,
        formVersion: "v1",
        definitionHash: hash,
        ownerId: "alice",
        now: "2026-12-22T12:00:00.000Z",
      }).session;
      await workerA.createSession(session);
      const submitted: AuthoritativeSessionRecord = {
        ...session,
        revision: 2,
        status: "submitted",
        phase: "success",
        updatedAt: "2026-12-22T12:00:05.000Z",
        submittedAt: "2026-12-22T12:00:05.000Z",
        confirmation: { reference: "PG-LIVE-1" },
        payload: {
          formId: definition.id,
          name: definition.name,
          title: definition.title,
          values: { name: "Ada" },
          tokens: {},
          valid: true,
          submittedAt: "2026-12-22T12:00:05.000Z",
          reference: "PG-LIVE-1",
        },
      };
      const events: FormAuthorityOutboxEventInput[] = Array.from({ length: 20 }, (_, index) => ({
        id: `pg-event-${String(index + 1).padStart(2, "0")}`,
        type: "action",
        sessionId: session.id,
        data: { index },
      }));
      const committed = await workerA.commitSubmission(submitted, {
        expectedRevision: session.revision,
        submission: {
          sessionId: session.id,
          formId: session.formId,
          formVersion: session.formVersion,
          ownerId: session.ownerId,
          reference: "PG-LIVE-1",
          payload: submitted.payload!,
          confirmation: submitted.confirmation!,
          submittedAt: submitted.submittedAt!,
        },
        outbox: events,
      });
      expect(committed).toBe(true);

      // Three workers claim concurrently from separate connections. SKIP LOCKED
      // guarantees every event is delivered to exactly one claim.
      const batches = await Promise.all([
        workerA.claimOutboxEvents({ limit: 8, now: "2026-12-22T12:00:06.000Z", leaseMs: 5000 }),
        workerB.claimOutboxEvents({ limit: 8, now: "2026-12-22T12:00:06.000Z", leaseMs: 5000 }),
        workerC.claimOutboxEvents({ limit: 8, now: "2026-12-22T12:00:06.000Z", leaseMs: 5000 }),
      ]);
      const claimedIds = batches.flatMap((batch) => batch.map((event) => event.id));
      expect(claimedIds).toHaveLength(20);
      expect(new Set(claimedIds).size).toBe(20);
      expect(claimedIds.sort()).toEqual(events.map((event) => event.id!).sort());
      expect(batches.every((batch) => batch.every((event) => event.attempts === 1 && event.status === "processing"))).toBe(true);
      expect(await workerA.claimOutboxEvents({ limit: 20, now: "2026-12-22T12:00:06.500Z", leaseMs: 5000 })).toEqual([]);

      // Lease expiry failover across workers.
      const reclaimed = await workerB.claimOutboxEvents({ limit: 20, now: "2026-12-22T12:00:12.000Z", leaseMs: 5000 });
      expect(reclaimed).toHaveLength(20);
      expect(reclaimed.every((event) => event.attempts === 2)).toBe(true);
    } finally {
      await Promise.all([workerA.close(), workerB.close(), workerC.close()]);
    }
  });
});
