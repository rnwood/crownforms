import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createCrownFormsHost,
  type CrownFormsHost,
  type StructuredLogEntry,
} from "../src";
import { sampleForm } from "./fixtures";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    await host.close().catch(() => undefined);
  }
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

function createLoggedHost(): { host: CrownFormsHost; entries: StructuredLogEntry[] } {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-logging-"));
  directories.push(directory);
  const entries: StructuredLogEntry[] = [];
  const host = createCrownFormsHost({
    databasePath: path.join(directory, "host.sqlite"),
    backupDirectory: path.join(directory, "backups"),
    outbox: {
      autoStart: false,
      intervalMs: 1000,
      batchSize: 5,
      leaseMs: 1000,
      maxAttempts: 2,
      baseDelayMs: 10,
      maxDelayMs: 100,
    },
    retention: { autoStart: false, draftMaxAgeMs: 1000, submittedMaxAgeMs: false },
    scheduledExports: { autoStart: false },
    webhooks: { autoStart: false },
    email: { autoStart: false },
    caseAutomation: { autoStart: false },
    logging: {
      level: "debug",
      format: "json",
      service: "host-test",
      sink: (_line, entry) => entries.push(entry),
    },
  });
  hosts.push(host);
  host.auth.addGrant({
    scopeType: "global",
    scopeId: "global",
    subjectType: "team",
    subjectId: "anonymous",
    permission: "forms.complete",
  });
  return { host, entries };
}

describe("host structured logging and tracing", () => {
  it("traces HTTP requests, propagates W3C trace context and redacts sensitive paths", async () => {
    const { host, entries } = createLoggedHost();
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const incomingTraceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const incomingParent = "00f067aa0ba902b7";
    const incomingTraceparent = `00-${incomingTraceId}-${incomingParent}-01`;

    const health = await fetch(`${baseUrl}/healthz`, {
      headers: { traceparent: incomingTraceparent, "x-request-id": "req-health-1" },
    });
    expect(health.status).toBe(200);
    expect(health.headers.get("x-crownforms-trace-id")).toBe(incomingTraceId);
    const healthTraceparent = health.headers.get("traceparent") ?? "";
    expect(healthTraceparent).toMatch(new RegExp(`^00-${incomingTraceId}-[0-9a-f]{16}-01$`));
    const healthOuter = entries.find(
      (entry) =>
        entry.message === "span.end" &&
        entry.operation === "http.request" &&
        entry.path === "/healthz" &&
        entry.status === 200,
    );
    expect(healthOuter).toMatchObject({
      service: "host-test",
      level: "info",
      kind: "server",
      method: "GET",
      path: "/healthz",
      status: 200,
      traceId: incomingTraceId,
      parentSpanId: incomingParent,
      requestId: "req-health-1",
    });
    expect(healthTraceparent.split("-")[2]).toBe(healthOuter?.spanId);

    // A /v1 request through the host creates a child authority span linked to the host request span.
    const apiTraceId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const apiParent = "bbbbbbbbbbbbbbbb";
    const apiResponse = await fetch(`${baseUrl}/v1/forms/benefits/current`, {
      headers: { traceparent: `00-${apiTraceId}-${apiParent}-01`, "x-request-id": "req-api-1" },
    });
    expect(apiResponse.status).toBe(200);
    expect(apiResponse.headers.get("x-crownforms-trace-id")).toBe(apiTraceId);
    const apiSpans = entries.filter(
      (entry) =>
        entry.message === "span.end" &&
        entry.operation === "http.request" &&
        entry.path === "/v1/forms/benefits/current" &&
        entry.traceId === apiTraceId,
    );
    expect(apiSpans).toHaveLength(2);
    const hostSpan = apiSpans.find((entry) => entry.parentSpanId === apiParent);
    expect(hostSpan).toMatchObject({
      status: 200,
      level: "info",
      method: "GET",
      requestId: "req-api-1",
    });
    expect(hostSpan?.spanId).toMatch(/^[0-9a-f]{16}$/);
    const authoritySpan = apiSpans.find((entry) => entry.spanId !== hostSpan?.spanId);
    expect(authoritySpan).toMatchObject({
      kind: "server",
      method: "GET",
      path: "/v1/forms/benefits/current",
      status: 200,
      traceId: apiTraceId,
      parentSpanId: hostSpan?.spanId,
    });

    const resume = await fetch(`${baseUrl}/resume/super-secret-resume-token`, { redirect: "manual" });
    expect(resume.status).toBeLessThan(500);
    expect(entries.some((entry) => entry.path === "/resume/[redacted]")).toBe(true);
    expect(entries.some((entry) => JSON.stringify(entry).includes("super-secret-resume-token"))).toBe(false);
  });

  it("traces each background worker execution with duration, worker name and processed count", async () => {
    const { host, entries } = createLoggedHost();
    await host.publishForm(sampleForm(), { version: "v1" });

    expect(await host.processOutboxOnce()).toBe(0);
    expect(await host.processScheduledExportsOnce()).toBe(0);
    expect(await host.processEventDeliveriesOnce()).toBe(0);
    expect(await host.processEmailOutboxOnce()).toBe(0);
    expect(await host.processCaseSlaOnce()).toBe(0);
    expect(await host.pruneSessions()).toBe(0);

    const workerSpans = entries.filter(
      (entry) => entry.message === "span.end" && typeof entry.operation === "string" && entry.operation.startsWith("worker."),
    );
    const byOperation = new Map(workerSpans.map((entry) => [entry.operation, entry]));
    for (const worker of [
      "outbox",
      "scheduled_exports",
      "event_deliveries",
      "email_outbox",
      "case_sla",
      "retention",
    ]) {
      const span = byOperation.get(`worker.${worker}`);
      expect(span, `missing worker span for ${worker}`).toMatchObject({
        service: "host-test",
        kind: "internal",
        worker,
        processed: 0,
        status: "ok",
        level: "info",
      });
      expect(span?.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(span?.spanId).toMatch(/^[0-9a-f]{16}$/);
      expect(typeof span?.durationMs).toBe("number");
    }
  });
});
