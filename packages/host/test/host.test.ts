import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFormAuthorityClient,
  FormAuthorityClientError,
  type AuthoritativeSessionResponse,
} from "@crownforms/core";
import {
  createCrownFormsHost,
  type CrownFormsHost,
  type CrownFormsHostOptions,
} from "../src";
import { sampleForm } from "./fixtures";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-host-"));
  directories.push(directory);
  return directory;
}

function createTestHost(overrides: Partial<CrownFormsHostOptions> = {}) {
  const directory = tempDirectory();
  const databasePath = overrides.databasePath ?? path.join(directory, "host.sqlite");
  let now = new Date("2026-12-22T12:00:00.000Z");
  const onAction = vi.fn(async () => undefined);
  const onSubmit = vi.fn(async () => ({ reference: "HOST-123", message: "Received by host." }));
  const { service: serviceOverrides, ...rest } = overrides;
  const host = createCrownFormsHost({
    databasePath,
    outbox: {
      autoStart: false,
      intervalMs: 20,
      batchSize: 10,
      leaseMs: 1000,
      maxAttempts: 3,
      baseDelayMs: 100,
      maxDelayMs: 1000,
    },
    retention: { autoStart: false, draftMaxAgeMs: 1000, submittedMaxAgeMs: false },
    ...rest,
    onAction: rest.onAction ?? onAction,
    service: {
      now: () => now,
      onSubmit,
      context: () => ({ tokens: { caseRef: "CASE-1" } }),
      ...serviceOverrides,
    },
  });
  host.auth.addGrant({
    scopeType: "global",
    scopeId: "global",
    subjectType: "team",
    subjectId: "anonymous",
    permission: "forms.complete",
  });
  hosts.push(host);
  return {
    host,
    directory,
    databasePath,
    onAction: (rest.onAction as typeof onAction | undefined) ?? onAction,
    onSubmit: (serviceOverrides?.onSubmit as typeof onSubmit | undefined) ?? onSubmit,
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
    },
    setNow(value: Date) {
      now = value;
    },
    now: () => now,
  };
}

function cookiePair(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected a Set-Cookie header.");
  return setCookie.split(";")[0]!;
}

function clientWithCookie(baseUrl: string, cookie: string) {
  const fetchWithCookie: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("cookie", cookie);
    return fetch(input, { ...init, headers });
  };
  return createFormAuthorityClient({ baseUrl, fetch: fetchWithCookie });
}

async function completeByService(host: CrownFormsHost, principal = { id: "alice" }) {
  const created = await host.service.createSession("benefits", principal);
  const sessionId = created.view.sessionId;
  let revision = created.view.revision;
  const name = await host.service.applyInputs(sessionId, principal, revision, { name: "Ada" });
  revision = name.session.revision;
  const details = await host.service.navigate(sessionId, principal, revision, "next");
  revision = details.session.revision;
  const agree = await host.service.applyInputs(sessionId, principal, revision, { agree: true });
  revision = agree.session.revision;
  const check = await host.service.navigate(sessionId, principal, revision, "next");
  revision = check.session.revision;
  const submitted = await host.service.submit(sessionId, principal, revision, "idem-service");
  return { sessionId, submitted, revision };
}

function readOutboxRows(databasePath: string) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return db
      .prepare("SELECT id, status, attempts, available_at, delivered_at, last_error FROM outbox_events ORDER BY id")
      .all() as Array<{
      id: string;
      status: string;
      attempts: number;
      available_at: string;
      delivered_at: string | null;
      last_error: string | null;
    }>;
  } finally {
    db.close();
  }
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    try {
      await host.close();
    } catch {
      // Ignore cleanup failures after intentional close.
    }
  }
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("CrownForms default host", () => {
  it("serves the UI, cookie principal, authoritative API, SQLite submissions and outbox lifecycle", async () => {
    const { host, databasePath, onAction, onSubmit } = createTestHost();
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    expect(listening.url).toBe(baseUrl);

    const home = await fetch(`${baseUrl}/`);
    expect(home.status).toBe(200);
    expect(home.headers.get("cache-control")).toBe("no-store");
    const html = await home.text();
    expect(html).toContain('id="crownforms-bootstrap"');
    expect(html).toContain("/assets/host-client.js");
    expect(html).toContain('/assets/host-client.css');
    expect(html).toContain('"id":"benefits"');
    expect(html).toContain("Benefits application");
    // Only public safe metadata reaches the bootstrap; rules and values do not.
    expect(html).not.toContain("visibleWhen");
    expect(html).not.toContain("formula");
    expect(html).not.toContain("hidden-value");
    const cookie = cookiePair(home);
    expect(cookie).toMatch(/^crownforms_user=/);
    expect(home.headers.get("set-cookie")).toContain("HttpOnly");
    expect(home.headers.get("set-cookie")).toContain("SameSite=Lax");
    const token = decodeURIComponent(cookie.slice("crownforms_user=".length));

    const formPage = await fetch(`${baseUrl}/forms/benefits`, { headers: { cookie } });
    expect(formPage.status).toBe(200);
    expect(await formPage.text()).toContain('"formId":"benefits"');
    expect(formPage.headers.get("set-cookie")).toBeNull();

    const health = await fetch(`${baseUrl}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok", forms: 1 });

    // Direct handler calls require a principal; HTTP browser requests receive an anonymous cookie.
    expect((await host.handler.fetch(new Request("https://host.test/v1/forms/benefits/current"))).status).toBe(401);
    const anonymous = await fetch(`${baseUrl}/v1/forms/benefits/current`);
    expect(anonymous.status).toBe(200);
    expect(anonymous.headers.get("set-cookie")).toContain("crownforms_user=");
    const otherCookie = cookiePair(anonymous);
    expect(otherCookie).not.toBe(cookie);

    const client = clientWithCookie(baseUrl, cookie);
    const definition = await client.getDefinition("benefits");
    expect(definition.version).toBe("v1");
    expect(JSON.stringify(definition.definition)).not.toContain("visibleWhen");
    expect(JSON.stringify(definition.definition)).not.toContain("formula");

    const created = await client.createSession("benefits");
    const sessionId = created.view.sessionId;
    expect(created.view.values.total).toBe(20);
    expect(created.view.values.secret).toBeUndefined();
    expect(created.view.stageId).toBe("step-details");

    const otherClient = clientWithCookie(baseUrl, otherCookie);
    await expect(otherClient.getSession(sessionId)).rejects.toMatchObject({ status: 403, code: "forbidden" });

    // Calculated/read-only inputs are rejected atomically.
    await expect(client.applyInputs(sessionId, created.view.revision, { total: 99 })).rejects.toMatchObject({
      status: 422,
      code: "input_rejected",
    });
    const named = await client.applyInputs(sessionId, created.view.revision, { name: "Ada" });
    expect(named.view.values.name).toBe("Ada");
    expect(named.view.values.total).toBe(20);
    const paid = await client.applyInputs(sessionId, named.view.revision, { amount: "25" });
    expect(paid.view.values.total).toBe(50);

    const next = await client.navigate(sessionId, paid.view.revision, "next");
    expect(next.view.stageId).toBe("step-confirm");
    await expect(client.navigate(sessionId, next.view.revision, "next")).rejects.toMatchObject({
      status: 422,
      code: "validation_failed",
    });
    const current = await client.getSession(sessionId);
    expect(current.view.errors.length).toBeGreaterThan(0);
    const agreed = await client.applyInputs(sessionId, current.view.revision, { agree: true });
    const check = await client.navigate(sessionId, agreed.view.revision, "next");
    expect(check.view.phase).toBe("check");

    const submitted = await client.submit(sessionId, check.view.revision, "idem-http");
    expect(submitted.view.phase).toBe("success");
    expect(submitted.view.confirmation?.reference).toBe("HOST-123");
    expect(submitted.view.confirmation?.message).toBe("Received by host.");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onAction).not.toHaveBeenCalled();
    const submission = host.store.getSubmission(sessionId);
    expect(submission?.reference).toBe("HOST-123");
    expect(submission?.idempotencyKey).toBe("idem-http");
    expect(submission?.payload.values).toMatchObject({ name: "Ada", amount: "25", total: 50 });
    expect(submission?.payload.values.secret).toBeUndefined();
    expect(submission?.payload.values.extra).toBeUndefined();
    expect(readOutboxRows(databasePath)).toEqual([
      expect.objectContaining({ status: "pending", attempts: 0, last_error: null }),
    ]);

    // The outbox worker dispatches the action with the original owner context once.
    expect(await host.processOutboxOnce()).toBe(1);
    expect(onAction).toHaveBeenCalledTimes(1);
    const [action, actionContext] = onAction.mock.calls[0] as unknown as [
      { id: string; type: string },
      { principal: { id: string }; payload: { reference: string }; session: { id: string } },
    ];
    expect(action).toMatchObject({ id: "notify", type: "email" });
    expect(actionContext.principal.id).toBe(token);
    expect(actionContext.payload.reference).toBe("HOST-123");
    expect(actionContext.session.id).toBe(sessionId);
    expect(readOutboxRows(databasePath)[0]).toMatchObject({ status: "delivered", attempts: 1 });
    expect(await host.processOutboxOnce()).toBe(0);

    // Replaying the same idempotency key does not re-run submit or actions; different key/submitted edits conflict.
    const replay = await client.submit(sessionId, submitted.view.revision, "idem-http");
    expect(replay.view.confirmation?.reference).toBe("HOST-123");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledTimes(1);
    await expect(client.submit(sessionId, submitted.view.revision, "different-key")).rejects.toMatchObject({
      status: 409,
      code: "already_submitted",
    });
    await expect(client.applyInputs(sessionId, submitted.view.revision, { name: "Grace" })).rejects.toMatchObject({
      status: 409,
      code: "session_submitted",
    });

    // State survives a host restart with the same SQLite database.
    await host.close();
    const restarted = createCrownFormsHost({
      databasePath,
      outbox: { autoStart: false },
      retention: false,
    });
    hosts.push(restarted);
    const resumed = await restarted.handler.fetch(
      new Request(`https://host.test/v1/sessions/${encodeURIComponent(sessionId)}`, {
        headers: { cookie },
      }),
    );
    expect(resumed.status).toBe(200);
    const resumedBody = (await resumed.json()) as AuthoritativeSessionResponse;
    expect(resumedBody.view.phase).toBe("success");
    expect(resumedBody.view.confirmation?.reference).toBe("HOST-123");
  });

  it("mounts API, UI and assets under a base path and scopes the cookie", async () => {
    const { host } = createTestHost({ basePath: "/crownforms" });
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const origin = `http://127.0.0.1:${listening.port}`;
    expect(listening.url).toBe(`${origin}/crownforms`);

    expect((await fetch(`${origin}/healthz`)).status).toBe(404);
    expect((await fetch(`${origin}/crownforms/healthz`)).status).toBe(200);
    const home = await fetch(`${origin}/crownforms/`);
    expect(home.status).toBe(200);
    const html = await home.text();
    expect(html).toContain("/crownforms/assets/host-client.js");
    expect(home.headers.get("set-cookie")).toContain("Path=/crownforms");
    const cookie = cookiePair(home);
    expect((await fetch(`${origin}/crownforms/v1/forms/benefits/current`, { headers: { cookie } })).status).toBe(200);
    expect((await fetch(`${origin}/v1/forms/benefits/current`, { headers: { cookie } })).status).toBe(404);
  });

  it("retries failed outbox actions with backoff and marks them delivered", async () => {
    const onAction = vi
      .fn()
      .mockRejectedValueOnce(new Error("smtp down"))
      .mockRejectedValueOnce(new Error("still down"))
      .mockResolvedValueOnce(undefined);
    const { host, databasePath, advance } = createTestHost({
      onAction,
      outbox: {
        autoStart: false,
        batchSize: 10,
        leaseMs: 1000,
        maxAttempts: 3,
        baseDelayMs: 100,
        maxDelayMs: 1000,
      },
    });
    await host.publishForm(sampleForm(), { version: "v1" });
    const completed = await completeByService(host);
    expect(completed.submitted.ok).toBe(true);
    expect(onAction).not.toHaveBeenCalled();

    expect(await host.processOutboxOnce()).toBe(0);
    expect(onAction).toHaveBeenCalledTimes(1);
    let rows = readOutboxRows(databasePath);
    expect(rows[0]).toMatchObject({
      status: "pending",
      attempts: 1,
      available_at: "2026-12-22T12:00:00.100Z",
      last_error: "smtp down",
    });

    // Not due yet.
    expect(await host.processOutboxOnce()).toBe(0);
    expect(onAction).toHaveBeenCalledTimes(1);

    advance(100);
    expect(await host.processOutboxOnce()).toBe(0);
    expect(onAction).toHaveBeenCalledTimes(2);
    rows = readOutboxRows(databasePath);
    expect(rows[0]).toMatchObject({
      status: "pending",
      attempts: 2,
      available_at: "2026-12-22T12:00:00.300Z",
      last_error: "still down",
    });

    advance(200);
    expect(await host.processOutboxOnce()).toBe(1);
    expect(onAction).toHaveBeenCalledTimes(3);
    rows = readOutboxRows(databasePath);
    expect(rows[0]).toMatchObject({
      status: "delivered",
      attempts: 3,
      delivered_at: "2026-12-22T12:00:00.300Z",
      last_error: null,
    });
    expect(await host.processOutboxOnce()).toBe(0);
  });

  it("marks outbox actions failed after maxAttempts", async () => {
    const onAction = vi.fn().mockRejectedValue(new Error("permanent failure"));
    const { host, databasePath, advance } = createTestHost({
      onAction,
      outbox: {
        autoStart: false,
        batchSize: 10,
        leaseMs: 1000,
        maxAttempts: 2,
        baseDelayMs: 100,
        maxDelayMs: 1000,
      },
    });
    await host.publishForm(sampleForm(), { version: "v1" });
    await completeByService(host);
    expect(await host.processOutboxOnce()).toBe(0);
    advance(100);
    expect(await host.processOutboxOnce()).toBe(0);
    expect(onAction).toHaveBeenCalledTimes(2);
    expect(readOutboxRows(databasePath)[0]).toMatchObject({
      status: "failed",
      attempts: 2,
      last_error: "permanent failure",
    });
    advance(10_000);
    expect(await host.processOutboxOnce()).toBe(0);
    expect(onAction).toHaveBeenCalledTimes(2);
  });

  it("rejects stale concurrent input commands instead of losing updates", async () => {
    const { host } = createTestHost({
      service: {
        context: async () => {
          await new Promise((resolve) => setTimeout(resolve, 15));
          return { tokens: { caseRef: "CASE-1" } };
        },
      },
    });
    await host.publishForm(sampleForm(), { version: "v1" });
    const principal = { id: "alice" };
    const created = await host.service.createSession("benefits", principal);
    const sessionId = created.view.sessionId;
    const results = await Promise.allSettled([
      host.service.applyInputs(sessionId, principal, created.view.revision, { name: "Ada" }),
      host.service.applyInputs(sessionId, principal, created.view.revision, { name: "Grace" }),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const reason = (rejected[0] as PromiseRejectedResult).reason as { status?: number; code?: string; view?: { revision: number } };
    expect(reason).toMatchObject({ status: 409, code: "revision_conflict" });
    expect(reason.view?.revision).toBe(2);
    const winner = (fulfilled[0] as PromiseFulfilledResult<{ session: { inputs: Record<string, unknown> } }>).value;
    const stored = await host.service.getSession(sessionId, principal);
    expect(stored.view.revision).toBe(2);
    expect(stored.view.values.name).toBe(winner.session.inputs.name);
    expect(["Ada", "Grace"]).toContain(stored.view.values.name);
  });

  it("prunes old sessions by retention policy while keeping submissions and backups", async () => {
    const { host, advance, onSubmit } = createTestHost({
      retention: { autoStart: false, draftMaxAgeMs: 1000, submittedMaxAgeMs: 5000 },
    });
    await host.publishForm(sampleForm(), { version: "v1" });
    const completed = await completeByService(host);
    expect(completed.submitted.ok).toBe(true);
    const principal = { id: "bob" };
    const draft = await host.service.createSession("benefits", principal);

    advance(2000);
    // Draft is older than 1s; submitted session is only 2s old (limit 5s).
    expect(await host.pruneSessions()).toBe(1);
    await expect(host.service.getSession(draft.view.sessionId, principal)).rejects.toMatchObject({
      status: 404,
      code: "session_not_found",
    });
    expect(host.store.getSubmission(completed.sessionId)?.reference).toBe("HOST-123");
    expect((await host.service.getSession(completed.sessionId, { id: "alice" })).view.phase).toBe("success");

    advance(4000);
    expect(await host.pruneSessions()).toBe(1);
    await expect(host.service.getSession(completed.sessionId, { id: "alice" })).rejects.toMatchObject({
      status: 404,
      code: "session_not_found",
    });
    // Submission history survives session expiry; onSubmit/outbox can still be inspected.
    expect(host.store.getSubmission(completed.sessionId)?.payload.values.name).toBe("Ada");
    expect(onSubmit).toHaveBeenCalledTimes(1);

    const backupPath = path.join(path.dirname(host.store.filename), "backup.sqlite");
    await host.backup(backupPath);
    expect(fs.existsSync(backupPath)).toBe(true);
    const backupDb = new DatabaseSync(backupPath, { readOnly: true });
    try {
      const count = backupDb.prepare("SELECT COUNT(*) AS count FROM submissions").get() as { count: number };
      expect(count.count).toBe(1);
    } finally {
      backupDb.close();
    }
  });

  it("supports custom principal callbacks and inline actions without the cookie flow", async () => {
    const onAction = vi.fn(async () => undefined);
    const { host } = createTestHost({
      outbox: false,
      retention: false,
      onAction,
      principal: (request) => {
        const user = request.headers.get("x-user");
        return user ? { id: user } : null;
      },
    });
    await host.publishForm(sampleForm(), { version: "v1" });
    const call = (pathName: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set("x-user", "custom-user");
      if (init.body) headers.set("content-type", "application/json");
      return host.handler.fetch(new Request(`https://host.test${pathName}`, { ...init, headers }));
    };
    const create = await call("/v1/forms/benefits/sessions", { method: "POST", body: "{}" });
    expect(create.status).toBe(201);
    const created = (await create.json()) as AuthoritativeSessionResponse;
    const sessionId = created.view.sessionId;
    let revision = created.view.revision;
    const patch = async (changes: Record<string, unknown>) => {
      const response = await call(`/v1/sessions/${sessionId}`, {
        method: "PATCH",
        body: JSON.stringify({ revision, changes }),
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as AuthoritativeSessionResponse;
      revision = body.view.revision;
    };
    const navigate = async (action: "next") => {
      const response = await call(`/v1/sessions/${sessionId}/navigation`, {
        method: "POST",
        body: JSON.stringify({ revision, action }),
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as AuthoritativeSessionResponse;
      revision = body.view.revision;
    };
    await patch({ name: "Inline" });
    await navigate("next");
    await patch({ agree: true });
    await navigate("next");
    const submit = await call(`/v1/sessions/${sessionId}/submit`, {
      method: "POST",
      body: JSON.stringify({ revision, idempotencyKey: "inline-idem" }),
    });
    expect(submit.status).toBe(200);
    expect(onAction).toHaveBeenCalledTimes(1);
    // Inline mode does not queue outbox events.
    expect(readOutboxRows(host.store.filename)).toEqual([]);
    expect(host.store.getSubmission(sessionId)?.reference).toBe("HOST-123");
    expect(new FormAuthorityClientError(409, "x", "message").status).toBe(409);
  });
});
