import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createCrownFormsHost,
  verifyWebhookSignature,
  type CrownFormsHost,
  type EventDelivery,
  type EventSubscription,
} from "../src";
import { sampleForm } from "./fixtures";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-analytics-events-"));
  directories.push(directory);
  return directory;
}

function cookiePair(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected a Set-Cookie header.");
  return setCookie.split(";")[0]!;
}

async function jsonRequest(
  baseUrl: string,
  pathname: string,
  options: { method?: string; cookie?: string; body?: unknown } = {},
): Promise<{ response: Response; body: Record<string, any> }> {
  const headers = new Headers();
  if (options.cookie) headers.set("cookie", options.cookie);
  if (options.body !== undefined) headers.set("content-type", "application/json");
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await response.text();
  return { response, body: text ? (JSON.parse(text) as Record<string, any>) : {} };
}

async function adminLogin(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/admin/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: "Analytics Admin" }),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

async function seedSubmission(host: CrownFormsHost, idem: string, name = "Ada"): Promise<string> {
  const principal = { id: `anon-${idem}` };
  const created = await host.service.createSession("benefits", principal);
  const sessionId = created.view.sessionId;
  let revision = created.view.revision;
  revision = (await host.service.applyInputs(sessionId, principal, revision, { name })).session.revision;
  revision = (await host.service.navigate(sessionId, principal, revision, "next")).session.revision;
  revision = (await host.service.applyInputs(sessionId, principal, revision, { agree: true })).session.revision;
  revision = (await host.service.navigate(sessionId, principal, revision, "next")).session.revision;
  const submitted = await host.service.submit(sessionId, principal, revision, idem);
  expect(submitted.ok).toBe(true);
  return sessionId;
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    await host.close().catch(() => undefined);
  }
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("aggregate analytics dashboard", () => {
  it("aggregates submissions, cases, tasks and system health with filters and permission checks", async () => {
    const directory = tempDirectory();
    let now = new Date("2026-12-23T10:00:00.000Z");
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      onAction: async () => undefined,
      service: { now: () => now },
      webhooks: { autoStart: false },
      scheduledExports: { autoStart: false, directory: path.join(directory, "exports") },
    });
    hosts.push(host);
    host.auth.addGrant({
      scopeType: "global",
      scopeId: "global",
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    });
    await host.publishForm(sampleForm(), { version: "v1" });
    await seedSubmission(host, "a1", "Ada");
    await seedSubmission(host, "a2", "Grace");
    now = new Date("2026-12-24T10:00:00.000Z");
    await seedSubmission(host, "a3", "Linus");

    const cases = host.cases.listCases({ formId: "benefits" }).items;
    expect(cases).toHaveLength(3);
    const reviewed = cases[0]!;
    host.cases.applyStaffUpdate(
      reviewed.id,
      { status: "in_progress", publicMessage: "Reviewing" },
      { id: "staff-1" },
      now.toISOString(),
    );
    host.cases.createTask(
      reviewed.id,
      { title: "Overdue review", dueAt: "2026-12-20T00:00:00.000Z" },
      { id: "staff-1" },
      now.toISOString(),
    );
    host.cases.createTask(reviewed.id, { title: "Completed check" }, { id: "staff-1" }, now.toISOString());
    const detail = host.cases.getCaseDetail(reviewed.id)!;
    const completedTask = detail.tasks.find((task) => task.title === "Completed check")!;
    host.cases.updateTask(
      reviewed.id,
      completedTask.id,
      { status: "done" },
      { id: "staff-1" },
      now.toISOString(),
    );

    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);

    const unauth = await fetch(`${baseUrl}/admin/api/analytics`);
    expect(unauth.status).toBe(401);

    const response = await jsonRequest(baseUrl, "/admin/api/analytics?days=2&formId=benefits", { cookie });
    expect(response.response.status).toBe(200);
    expect(response.body.totals).toMatchObject({
      submissions: 3,
      forms: 1,
      cases: 3,
      openTasks: 1,
      overdueTasks: 1,
    });
    expect(response.body.submissionsByDay).toEqual([
      { date: "2026-12-23", count: 2 },
      { date: "2026-12-24", count: 1 },
    ]);
    expect(response.body.submissionsByForm).toEqual([
      { formId: "benefits", formTitle: "Benefits application", count: 3 },
    ]);
    expect(response.body.cases.byStatus).toMatchObject({
      received: 2,
      in_progress: 1,
      awaiting_information: 0,
      decision: 0,
      closed: 0,
    });
    expect(response.body.tasks).toMatchObject({
      total: 2,
      open: 1,
      inProgress: 0,
      done: 1,
      cancelled: 0,
      overdue: 1,
    });
    expect(response.body.outbox).toMatchObject({ pending: 0, processing: 0, delivered: 0, failed: 0 });
    expect(typeof response.body.auditEventsTotal).toBe("number");
    expect(response.body.filters).toMatchObject({
      days: 2,
      formId: "benefits",
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T10:00:00.000Z",
    });

    const singleDay = await jsonRequest(
      baseUrl,
      "/admin/api/analytics?from=2026-12-24&to=2026-12-24&formId=benefits",
      { cookie },
    );
    expect(singleDay.body.totals).toMatchObject({ submissions: 1, cases: 1 });
    expect(singleDay.body.submissionsByDay).toEqual([{ date: "2026-12-24", count: 1 }]);

    const noFormMatch = await jsonRequest(baseUrl, "/admin/api/analytics?formId=missing", { cookie });
    expect(noFormMatch.body.totals).toMatchObject({ submissions: 0, forms: 0, cases: 0 });

    const badDate = await jsonRequest(baseUrl, "/admin/api/analytics?from=not-a-date", { cookie });
    expect(badDate.response.status).toBe(400);
    expect(badDate.body.error.code).toBe("invalid_date");
    const reversed = await jsonRequest(
      baseUrl,
      "/admin/api/analytics?from=2026-12-24&to=2026-12-01",
      { cookie },
    );
    expect(reversed.response.status).toBe(400);
    expect(reversed.body.error.code).toBe("invalid_date_range");
    const tooLong = await jsonRequest(
      baseUrl,
      "/admin/api/analytics?from=2025-01-01&to=2026-12-24",
      { cookie },
    );
    expect(tooLong.response.status).toBe(400);
    expect(tooLong.body.error.code).toBe("invalid_date_range");
  });
});

describe("analytics retention rollups", () => {
  it("rolls up pruned submissions into analytics totals and supports rollup listing/pruning", async () => {
    const directory = tempDirectory();
    let now = new Date("2026-12-20T10:00:00.000Z");
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: { autoStart: false, intervalMs: 3_600_000, draftMaxAgeMs: false, submittedMaxAgeMs: 24 * 60 * 60 * 1000, submissionsMaxAgeMs: 24 * 60 * 60 * 1000 },
      onAction: async () => undefined,
      service: { now: () => now },
      webhooks: { autoStart: false },
      scheduledExports: { autoStart: false, directory: path.join(directory, "exports") },
    });
    hosts.push(host);
    host.auth.addGrant({
      scopeType: "global",
      scopeId: "global",
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    });
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);

    await seedSubmission(host, "rollup-old");
    expect(host.analyticsRollups.list()).toEqual([]);

    now = new Date("2026-12-25T10:00:00.000Z");
    expect(await host.pruneSessions()).toBe(1);
    expect(host.analyticsRollups.list()).toEqual([
      { day: "2026-12-20", formId: "benefits", submissions: 1, updatedAt: "2026-12-25T10:00:00.000Z" },
    ]);
    // A second prune does not double count.
    expect(await host.pruneSessions()).toBe(0);
    expect(host.analyticsRollups.list()[0]?.submissions).toBe(1);

    await seedSubmission(host, "rollup-new");
    const analytics = await jsonRequest(baseUrl, "/admin/api/analytics?from=2026-12-20&to=2026-12-25&days=30", { cookie });
    expect(analytics.response.status).toBe(200);
    expect(analytics.body.totals).toMatchObject({ submissions: 2, rolledUpSubmissions: 1 });
    expect(analytics.body.submissionsByDay).toEqual([
      { date: "2026-12-20", count: 1 },
      { date: "2026-12-21", count: 0 },
      { date: "2026-12-22", count: 0 },
      { date: "2026-12-23", count: 0 },
      { date: "2026-12-24", count: 0 },
      { date: "2026-12-25", count: 1 },
    ]);
    expect(analytics.body.submissionsByForm).toEqual([{ formId: "benefits", formTitle: "Benefits application", count: 2 }]);
    expect(analytics.body.rollups).toEqual({ submissions: 1, days: ["2026-12-20"] });

    const rollups = await jsonRequest(baseUrl, "/admin/api/analytics/rollups?from=2026-12-20&to=2026-12-25&formId=benefits", { cookie });
    expect(rollups.response.status).toBe(200);
    expect(rollups.body.totalSubmissions).toBe(1);
    expect(rollups.body.rollups).toHaveLength(1);
    expect((await jsonRequest(baseUrl, "/admin/api/analytics/rollups?from=bad", { cookie })).response.status).toBe(400);
    expect((await jsonRequest(baseUrl, "/admin/api/analytics/rollups")).response.status).toBe(401);

    const badPrune = await jsonRequest(baseUrl, "/admin/api/analytics/rollups/prune", {
      method: "POST",
      cookie,
      body: { before: "20-12-2026" },
    });
    expect(badPrune.response.status).toBe(400);
    const pruned = await jsonRequest(baseUrl, "/admin/api/analytics/rollups/prune", {
      method: "POST",
      cookie,
      body: { before: "2026-12-21" },
    });
    expect(pruned.response.status).toBe(200);
    expect(pruned.body).toEqual({ beforeDay: "2026-12-21", deleted: 1 });
    expect(host.analyticsRollups.list()).toEqual([]);
    const afterPrune = await jsonRequest(baseUrl, "/admin/api/analytics?from=2026-12-20&to=2026-12-25&days=30", { cookie });
    expect(afterPrune.body.totals).toMatchObject({ submissions: 1, rolledUpSubmissions: 0 });

    const audit = await jsonRequest(baseUrl, "/admin/api/audit?limit=100", { cookie });
    const actions = (audit.body.items as Array<{ action: string }>).map((item) => item.action);
    expect(actions).toContain("analytics.rollups.prune");
  });

  it("defaults rollup pruning to retentionDays relative to the host clock", async () => {
    const directory = tempDirectory();
    const now = new Date("2026-12-25T10:00:00.000Z");
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      onAction: async () => undefined,
      service: { now: () => now },
      webhooks: { autoStart: false },
      scheduledExports: { autoStart: false, directory: path.join(directory, "exports") },
    });
    hosts.push(host);
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);
    host.analyticsRollups.addSubmissions(
      [
        { day: "2024-01-01", formId: "benefits", count: 2 },
        { day: "2026-01-01", formId: "benefits", count: 3 },
      ],
      now.toISOString(),
    );
    const pruned = await jsonRequest(baseUrl, "/admin/api/analytics/rollups/prune", {
      method: "POST",
      cookie,
      body: { retentionDays: 365 },
    });
    expect(pruned.response.status).toBe(200);
    expect(pruned.body).toEqual({ beforeDay: "2025-12-25", deleted: 1 });
    expect(host.analyticsRollups.list().map((row) => row.day)).toEqual(["2026-01-01"]);
  });
});

describe("webhook event subscriptions", () => {
  it("creates signed subscriptions, delivers/retries events, records failures and supports retry/rotation/deletion", async () => {
    const directory = tempDirectory();
    let now = new Date("2026-12-24T10:00:00.000Z");
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    let failNext = true;
    let alwaysFail = false;
    const customFetch: typeof fetch = async (input, init) => {
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      calls.push({ url: String(input), headers, body: String(init?.body ?? "") });
      if (alwaysFail) return new Response("unavailable", { status: 503 });
      if (failNext) {
        failNext = false;
        return new Response("temporary failure", { status: 500 });
      }
      return new Response("ok", { status: 200 });
    };
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      onAction: async () => undefined,
      service: { now: () => now },
      webhooks: {
        autoStart: false,
        allowPrivate: true,
        fetch: customFetch,
        maxAttempts: 3,
        baseDelayMs: 1000,
        maxDelayMs: 5000,
        batchSize: 10,
      },
      scheduledExports: { autoStart: false, directory: path.join(directory, "exports") },
    });
    hosts.push(host);
    host.auth.addGrant({
      scopeType: "global",
      scopeId: "global",
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    });
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);

    expect((await fetch(`${baseUrl}/admin/api/events/subscriptions`)).status).toBe(401);
    const badUrl = await jsonRequest(baseUrl, "/admin/api/events/subscriptions", {
      method: "POST",
      cookie,
      body: { name: "Bad", url: "ftp://example.test/hook", events: ["*"] },
    });
    expect(badUrl.response.status).toBe(400);
    expect(badUrl.body.error.code).toBe("invalid_subscription_url");
    const badEvent = await jsonRequest(baseUrl, "/admin/api/events/subscriptions", {
      method: "POST",
      cookie,
      body: { name: "Bad", url: "http://127.0.0.1:4321/hook", events: ["not.an.event"] },
    });
    expect(badEvent.response.status).toBe(400);
    expect(badEvent.body.error.code).toBe("invalid_event_subscription");

    const created = await jsonRequest(baseUrl, "/admin/api/events/subscriptions", {
      method: "POST",
      cookie,
      body: {
        name: "Integration webhook",
        url: "http://127.0.0.1:4321/hook",
        events: ["submission.created", "case.created", "case.updated", "export.run"],
      },
    });
    expect(created.response.status).toBe(201);
    const subscription = created.body.subscription as EventSubscription;
    const secret = created.body.secret as string;
    expect(secret).toMatch(/^whsec_[0-9a-f]{48}$/);
    expect(subscription).toMatchObject({
      name: "Integration webhook",
      url: "http://127.0.0.1:4321/hook",
      enabled: true,
      secretSet: true,
    });
    expect(JSON.stringify(subscription)).not.toContain(secret);
    const list = await jsonRequest(baseUrl, "/admin/api/events/subscriptions", { cookie });
    expect(JSON.stringify(list.body)).not.toContain(secret);

    // A submission publishes both submission.created and case.created.
    const sessionId = await seedSubmission(host, "event-a1");
    const queued = host.eventSubscriptions.listDeliveries({ subscriptionId: subscription.id });
    expect(queued).toHaveLength(2);
    expect(new Set(queued.map((item) => item.eventType))).toEqual(new Set(["submission.created", "case.created"]));

    // First delivery fails with HTTP 500 and schedules a retry; the other succeeds.
    expect(await host.processEventDeliveriesOnce()).toBe(2);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(
        verifyWebhookSignature(
          secret,
          call.headers["x-crownforms-timestamp"]!,
          call.body,
          call.headers["x-crownforms-signature"]!,
        ),
      ).toBe(true);
      const payload = JSON.parse(call.body) as { id: string; type: string; occurredAt: string; data: Record<string, unknown> };
      expect(call.headers["x-crownforms-event"]).toBe(payload.type);
      expect(call.headers["x-crownforms-event-id"]).toBe(payload.id);
      expect(payload.occurredAt).toBe("2026-12-24T10:00:00.000Z");
      if (payload.type === "submission.created") {
        expect(payload.data).toMatchObject({ formId: "benefits", sessionId, reference: expect.any(String) });
        expect(payload.data.caseReference).toMatch(/^CASE-/);
      } else {
        expect(payload.data).toMatchObject({ formId: "benefits", status: "received" });
      }
    }
    const firstPass = host.eventSubscriptions.listDeliveries({ subscriptionId: subscription.id });
    expect(firstPass.filter((item) => item.status === "delivered")).toHaveLength(1);
    const pending = firstPass.find((item) => item.status === "pending")!;
    expect(pending).toMatchObject({ attempts: 1, responseStatus: 500 });
    expect(pending.lastError).toContain("HTTP 500");

    // Retry after the backoff succeeds.
    now = new Date("2026-12-24T10:00:01.000Z");
    expect(await host.processEventDeliveriesOnce()).toBe(1);
    expect(calls).toHaveLength(3);
    expect(host.eventSubscriptions.listDeliveries({ subscriptionId: subscription.id }).every((item) => item.status === "delivered")).toBe(true);
    const afterSuccess = await jsonRequest(baseUrl, "/admin/api/events/subscriptions", { cookie });
    expect((afterSuccess.body.subscriptions as EventSubscription[])[0]?.lastSuccessAt).toBe(now.toISOString());

    // Case status update publishes case.updated.
    const caseRecord = host.cases.getCaseBySessionId(sessionId)!;
    const caseUpdate = await jsonRequest(baseUrl, `/admin/api/cases/${encodeURIComponent(caseRecord.id)}`, {
      method: "PATCH",
      cookie,
      body: { status: "in_progress", publicMessage: "Reviewing" },
    });
    expect(caseUpdate.response.status).toBe(200);
    expect(await host.processEventDeliveriesOnce()).toBe(1);
    const caseUpdateCall = calls.at(-1)!;
    const caseUpdatePayload = JSON.parse(caseUpdateCall.body) as { type: string; data: Record<string, unknown> };
    expect(caseUpdatePayload.type).toBe("case.updated");
    expect(caseUpdatePayload.data).toMatchObject({
      caseId: caseRecord.id,
      caseReference: caseRecord.reference,
      status: "in_progress",
      previousStatus: "received",
    });

    // Manual scheduled export run publishes export.run.
    const exportRun = await jsonRequest(baseUrl, "/admin/api/exports/schedules", {
      method: "POST",
      cookie,
      body: { name: "Webhook export", format: "csv", frequency: "manual", formId: "benefits" },
    });
    expect(exportRun.response.status).toBe(201);
    const schedule = exportRun.body.schedule as { id: string };
    expect(
      (
        await jsonRequest(baseUrl, `/admin/api/exports/schedules/${encodeURIComponent(schedule.id)}/run`, {
          method: "POST",
          cookie,
        })
      ).response.status,
    ).toBe(200);
    expect(await host.processEventDeliveriesOnce()).toBe(1);
    expect((JSON.parse(calls.at(-1)!.body) as { type: string }).type).toBe("export.run");

    // Secret rotation: subsequent deliveries sign with the new secret.
    const rotated = await jsonRequest(baseUrl, `/admin/api/events/subscriptions/${encodeURIComponent(subscription.id)}`, {
      method: "PATCH",
      cookie,
      body: { secret: "new-secret-value-123456" },
    });
    expect(rotated.response.status).toBe(200);
    expect(JSON.stringify(rotated.body)).not.toContain("new-secret-value-123456");

    // Repeated failure exhausts attempts, records a failed delivery and can be retried.
    alwaysFail = true;
    await jsonRequest(baseUrl, `/admin/api/cases/${encodeURIComponent(caseRecord.id)}`, {
      method: "PATCH",
      cookie,
      body: { status: "awaiting_information", publicMessage: "Need more information" },
    });
    expect(await host.processEventDeliveriesOnce()).toBe(1);
    now = new Date("2026-12-24T10:00:02.000Z");
    expect(await host.processEventDeliveriesOnce()).toBe(1);
    now = new Date("2026-12-24T10:00:04.000Z");
    expect(await host.processEventDeliveriesOnce()).toBe(1);
    const failedDelivery = host.eventSubscriptions
      .listDeliveries({ subscriptionId: subscription.id })
      .find((item) => item.status === "failed")!;
    expect(failedDelivery).toMatchObject({ attempts: 3, responseStatus: 503 });
    expect(failedDelivery.lastError).toContain("HTTP 503");
    const rotatedCall = calls.at(-1)!;
    expect(
      verifyWebhookSignature(
        "new-secret-value-123456",
        rotatedCall.headers["x-crownforms-timestamp"]!,
        rotatedCall.body,
        rotatedCall.headers["x-crownforms-signature"]!,
      ),
    ).toBe(true);

    const retry = await jsonRequest(
      baseUrl,
      `/admin/api/events/deliveries/${encodeURIComponent(failedDelivery.id)}/retry`,
      { method: "POST", cookie },
    );
    expect(retry.response.status).toBe(200);
    expect(retry.body.delivery).toMatchObject({ status: "pending", attempts: 0 });
    alwaysFail = false;
    expect(await host.processEventDeliveriesOnce()).toBe(1);
    expect(host.eventSubscriptions.getDelivery(failedDelivery.id)?.status).toBe("delivered");

    // Disabling prevents new deliveries; deleting removes pending deliveries.
    const disabled = await jsonRequest(baseUrl, `/admin/api/events/subscriptions/${encodeURIComponent(subscription.id)}`, {
      method: "PATCH",
      cookie,
      body: { enabled: false },
    });
    expect(disabled.body.subscription.enabled).toBe(false);
    const beforeDisable = host.eventSubscriptions.listDeliveries({ subscriptionId: subscription.id }).length;
    await jsonRequest(baseUrl, `/admin/api/cases/${encodeURIComponent(caseRecord.id)}`, {
      method: "PATCH",
      cookie,
      body: { status: "decision" },
    });
    expect(host.eventSubscriptions.listDeliveries({ subscriptionId: subscription.id }).length).toBe(beforeDisable);

    const deliveriesAdmin = await jsonRequest(baseUrl, "/admin/api/events/deliveries?limit=50", { cookie });
    expect(deliveriesAdmin.response.status).toBe(200);
    expect((deliveriesAdmin.body.deliveries as EventDelivery[]).length).toBeGreaterThan(0);
    const invalidStatus = await jsonRequest(baseUrl, "/admin/api/events/deliveries?status=bogus", { cookie });
    expect(invalidStatus.response.status).toBe(400);

    const deleted = await jsonRequest(baseUrl, `/admin/api/events/subscriptions/${encodeURIComponent(subscription.id)}`, {
      method: "DELETE",
      cookie,
    });
    expect(deleted.response.status).toBe(200);
    expect(host.eventSubscriptions.listDeliveries({ subscriptionId: subscription.id })).toEqual([]);
    const missingRetry = await jsonRequest(
      baseUrl,
      `/admin/api/events/deliveries/${encodeURIComponent(failedDelivery.id)}/retry`,
      { method: "POST", cookie },
    );
    expect(missingRetry.response.status).toBe(404);

    const audit = await jsonRequest(baseUrl, "/admin/api/audit?limit=100", { cookie });
    const actions = (audit.body.items as Array<{ action: string }>).map((item) => item.action);
    expect(actions).toContain("events.subscription.create");
    expect(actions).toContain("events.subscription.update");
    expect(actions).toContain("events.subscription.delete");
    expect(actions).toContain("events.delivery.retry");
    expect(actions).toContain("events.delivery.failed");
  }, 30_000);

  it("supports bulk retry and delete for dead-letter webhook deliveries with audit", async () => {
    const directory = tempDirectory();
    const now = new Date("2026-12-24T10:00:00.000Z");
    const nowIso = now.toISOString();
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      onAction: async () => undefined,
      service: { now: () => now },
      webhooks: { autoStart: false },
      scheduledExports: { autoStart: false, directory: path.join(directory, "exports") },
    });
    hosts.push(host);
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);
    const created = await jsonRequest(baseUrl, "/admin/api/events/subscriptions", {
      method: "POST",
      cookie,
      body: { name: "Bulk hook", url: "https://example.com/hook", events: ["*"] },
    });
    expect(created.response.status).toBe(201);
    const subscription = created.body.subscription as EventSubscription;
    const publishDelivery = (): EventDelivery => {
      host.eventSubscriptions.publishEvent("submission.created", { at: nowIso }, nowIso);
      const [claimed] = host.eventSubscriptions.claimDueDeliveries({ limit: 1, now: nowIso, leaseMs: 30_000 });
      return claimed!;
    };
    const fail = (delivery: EventDelivery): void => {
      host.eventSubscriptions.failDelivery(delivery.id, {
        attempts: delivery.attempts,
        failed: true,
        responseStatus: 503,
        lastError: "down",
        now: nowIso,
      });
    };
    const d1 = publishDelivery();
    const d2 = publishDelivery();
    const d3 = publishDelivery();
    fail(d1);
    fail(d2);
    host.eventSubscriptions.completeDelivery(d3.id, { deliveredAt: nowIso, responseStatus: 200 });

    expect((await jsonRequest(baseUrl, "/admin/api/events/deliveries/bulk-retry", { method: "POST", body: {} })).response.status).toBe(401);
    const badIds = await jsonRequest(baseUrl, "/admin/api/events/deliveries/bulk-retry", {
      method: "POST",
      cookie,
      body: { ids: "not-an-array" },
    });
    expect(badIds.response.status).toBe(400);
    expect(badIds.body.error.code).toBe("invalid_ids");
    const emptyIds = await jsonRequest(baseUrl, "/admin/api/events/deliveries/bulk-delete", {
      method: "POST",
      cookie,
      body: { ids: [] },
    });
    expect(emptyIds.response.status).toBe(400);
    const missingSubscription = await jsonRequest(baseUrl, "/admin/api/events/deliveries/bulk-retry", {
      method: "POST",
      cookie,
      body: { subscriptionId: "missing" },
    });
    expect(missingSubscription.response.status).toBe(404);
    const invalidBulkDeleteStatus = await jsonRequest(baseUrl, "/admin/api/events/deliveries/bulk-delete", {
      method: "POST",
      cookie,
      body: { status: "pending" },
    });
    expect(invalidBulkDeleteStatus.response.status).toBe(400);
    expect(invalidBulkDeleteStatus.body.error.code).toBe("invalid_status");

    const retrySelected = await jsonRequest(baseUrl, "/admin/api/events/deliveries/bulk-retry", {
      method: "POST",
      cookie,
      body: { ids: [d1.id, d3.id] },
    });
    expect(retrySelected.response.status).toBe(200);
    expect(retrySelected.body).toMatchObject({ retried: 1, skipped: 1, ids: [d1.id] });
    expect(host.eventSubscriptions.getDelivery(d1.id)).toMatchObject({ status: "pending", attempts: 0 });
    expect(host.eventSubscriptions.getDelivery(d2.id)?.status).toBe("failed");
    expect(host.eventSubscriptions.getDelivery(d3.id)?.status).toBe("delivered");

    const deleteSelected = await jsonRequest(baseUrl, "/admin/api/events/deliveries/bulk-delete", {
      method: "POST",
      cookie,
      body: { ids: [d1.id, d2.id] },
    });
    expect(deleteSelected.response.status).toBe(200);
    expect(deleteSelected.body).toMatchObject({ deleted: 1, ids: [d2.id] });
    expect(host.eventSubscriptions.getDelivery(d1.id)?.status).toBe("pending");
    expect(host.eventSubscriptions.getDelivery(d2.id)).toBeUndefined();

    // Re-claim d1 (pending retry) plus a fresh delivery, fail both, then bulk retry all failed.
    host.eventSubscriptions.publishEvent("submission.created", { at: nowIso, n: 4 }, nowIso);
    const d1Again = host.eventSubscriptions.claimDueDeliveries({ limit: 10, now: nowIso, leaseMs: 30_000 });
    expect(d1Again).toHaveLength(2);
    expect(d1Again.map((item) => item.id)).toContain(d1.id);
    fail(d1Again[0]!);
    fail(d1Again[1]!);
    const retryAll = await jsonRequest(baseUrl, "/admin/api/events/deliveries/bulk-retry", {
      method: "POST",
      cookie,
      body: { subscriptionId: subscription.id },
    });
    expect(retryAll.response.status).toBe(200);
    expect(retryAll.body.retried).toBe(2);
    expect(host.eventSubscriptions.getDelivery(d3.id)?.status).toBe("delivered");

    // Claim both retried deliveries, fail one again, then bulk delete all failed (no ids).
    const claimRetried = host.eventSubscriptions.claimDueDeliveries({ limit: 10, now: nowIso, leaseMs: 30_000 });
    expect(claimRetried).toHaveLength(2);
    fail(claimRetried[0]!);
    host.eventSubscriptions.completeDelivery(claimRetried[1]!.id, { deliveredAt: nowIso, responseStatus: 200 });
    const deleteAll = await jsonRequest(baseUrl, "/admin/api/events/deliveries/bulk-delete", {
      method: "POST",
      cookie,
      body: {},
    });
    expect(deleteAll.response.status).toBe(200);
    expect(deleteAll.body).toMatchObject({ deleted: 1, ids: [claimRetried[0]!.id] });
    expect(host.eventSubscriptions.getDelivery(claimRetried[0]!.id)).toBeUndefined();
    expect(host.eventSubscriptions.getDelivery(d3.id)?.status).toBe("delivered");

    const audit = await jsonRequest(baseUrl, "/admin/api/audit?limit=100", { cookie });
    const actions = (audit.body.items as Array<{ action: string }>).map((item) => item.action);
    expect(actions.filter((action) => action === "events.delivery.bulk_retry")).toHaveLength(2);
    expect(actions.filter((action) => action === "events.delivery.bulk_delete")).toHaveLength(2);
  }, 30_000);
});
