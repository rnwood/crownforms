import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_LOAD_SOAK_TARGETS,
  LOAD_TEST_FORM_ID,
  buildLoadSoakHostArgs,
  createCrownFormsHost,
  createLoadTestForm,
  evaluateLoadSoakTargets,
  formatLoadSoakMarkdown,
  formatLoadSoakSummary,
  parseLoadSoakDuration,
  runLoadSoak,
  summarizeLatencies,
  type CrownFormsHost,
} from "../src";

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

async function startTestHost(postgres = false): Promise<{ host: CrownFormsHost; baseUrl: string }> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-load-soak-test-"));
  directories.push(directory);
  const host = createCrownFormsHost({
    ...(postgres
      ? { postgres: { pglite: true, pgliteDataDir: path.join(directory, "pgdata") } }
      : { databasePath: path.join(directory, "host.sqlite") }),
    backupDirectory: path.join(directory, "backups"),
    outbox: false,
    retention: false,
    scheduledExports: { autoStart: false, directory: path.join(directory, "exports") },
    webhooks: { autoStart: false },
    email: { autoStart: false },
    caseAutomation: { autoStart: false },
    logging: { format: "silent" },
  });
  hosts.push(host);
  host.auth.addGrant({
    scopeType: "global",
    scopeId: "global",
    subjectType: "team",
    subjectId: "anonymous",
    permission: "forms.complete",
  });
  await host.publishForm(createLoadTestForm(), { version: "v1" });
  const listening = await host.listen(0, "127.0.0.1");
  return { host, baseUrl: `http://127.0.0.1:${listening.port}` };
}

describe("load and soak harness", () => {
  it("summarizes nearest-rank percentiles, parses durations and evaluates targets/spawn args", () => {
    expect(summarizeLatencies([])).toEqual({
      count: 0,
      minMs: 0,
      meanMs: 0,
      p50Ms: 0,
      p90Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      maxMs: 0,
    });
    expect(summarizeLatencies([100, 10, 90, 20, 80, 30, 70, 40, 60, 50])).toEqual({
      count: 10,
      minMs: 10,
      meanMs: 55,
      p50Ms: 50,
      p90Ms: 90,
      p95Ms: 100,
      p99Ms: 100,
      maxMs: 100,
    });
    expect(parseLoadSoakDuration("500ms")).toBe(500);
    expect(parseLoadSoakDuration("2.5s")).toBe(2500);
    expect(parseLoadSoakDuration("5m")).toBe(300_000);
    expect(parseLoadSoakDuration("1h")).toBe(3_600_000);
    expect(parseLoadSoakDuration(250)).toBe(250);
    expect(() => parseLoadSoakDuration("soon")).toThrow(/Invalid/);

    const failed = evaluateLoadSoakTargets(
      { errorRate: 0.02, rps: 1.5, p95Ms: 1200, journeyP95Ms: 4000 },
      { maxErrorRate: 0.01, minRps: 5, p95Ms: 1000, journeyP95Ms: 5000 },
    );
    expect(failed.status).toBe("failed");
    expect(failed.checks).toHaveLength(4);
    expect(failed.checks.map((check) => [check.metric, check.passed])).toEqual([
      ["errorRate", false],
      ["p95Ms", false],
      ["journeyP95Ms", true],
      ["rps", false],
    ]);
    expect(failed.failures).toHaveLength(3);
    const passed = evaluateLoadSoakTargets(
      { errorRate: 0, rps: 10, p95Ms: 100, journeyP95Ms: 500 },
      { maxErrorRate: 0.01, minRps: 5, p95Ms: 250, journeyP95Ms: 1000 },
    );
    expect(passed.status).toBe("passed");
    expect(passed.failures).toEqual([]);
    expect(evaluateLoadSoakTargets({ errorRate: 0, rps: 0, p95Ms: 0, journeyP95Ms: 0 }, null)).toEqual({
      status: "disabled",
      configured: {},
      checks: [],
      failures: [],
    });
    expect(DEFAULT_LOAD_SOAK_TARGETS.health.p95Ms).toBe(250);
    expect(DEFAULT_LOAD_SOAK_TARGETS.form.p95Ms).toBe(1500);

    expect(createLoadTestForm().id).toBe(LOAD_TEST_FORM_ID);
    expect(createLoadTestForm("custom-load").id).toBe("custom-load");
    const sqliteArgs = buildLoadSoakHostArgs({
      formsDirectory: "/tmp/forms",
      port: 4321,
      databasePath: "/tmp/load.sqlite",
    });
    expect(sqliteArgs).toEqual(
      expect.arrayContaining(["--port", "4321", "--forms", "/tmp/forms", "--database", "/tmp/load.sqlite"]),
    );
    expect(sqliteArgs).toContain("--log-level");
    const pgArgs = buildLoadSoakHostArgs({
      formsDirectory: "/tmp/forms",
      port: 4321,
      postgresUrl: "postgres://user:pass@db.example/crownforms",
      postgresSsl: true,
      postgresNoVerify: true,
      hostLogLevel: "silent",
    });
    expect(pgArgs).toEqual(
      expect.arrayContaining([
        "--postgres-url",
        "postgres://user:pass@db.example/crownforms",
        "--postgres-ssl",
        "--postgres-no-verify",
        "--log-format",
        "silent",
      ]),
    );
    expect(pgArgs).not.toContain("--database");
    expect(() => buildLoadSoakHostArgs({ formsDirectory: "/tmp/forms", port: 4321 })).toThrow(
      /databasePath/,
    );
  });

  it("reports repeated HTTP failures, status counts and error details without throwing", async () => {
    const fakeFetch = (async () => new Response("unavailable", { status: 503 })) as typeof fetch;
    const report = await runLoadSoak({
      baseUrl: "http://load.test",
      scenario: "health",
      concurrency: 1,
      durationMs: 5000,
      maxJourneys: 2,
      targets: null,
      fetchImpl: fakeFetch,
    });
    expect(report.kind).toBe("crownforms.load-soak");
    expect(report.schemaVersion).toBe(1);
    expect(report.requests).toMatchObject({
      total: 2,
      ok: 0,
      failed: 2,
      errorRate: 1,
    });
    expect(report.requests.byStatus).toEqual({ "503": 2 });
    expect(report.requests.byStep["health:healthz"]).toMatchObject({
      step: "health:healthz",
      count: 2,
      ok: 0,
      failed: 2,
      errorRate: 1,
      statuses: { "503": 2 },
    });
    expect(report.journeys).toMatchObject({
      total: 2,
      completed: 0,
      failed: 2,
      healthCompleted: 0,
      healthFailed: 2,
      formCompleted: 0,
      formFailed: 0,
    });
    expect(report.errors).toEqual([
      {
        step: "health:healthz",
        status: 503,
        message: "expected HTTP 200, got 503",
        count: 2,
      },
    ]);
    expect(report.targets.status).toBe("disabled");
    expect(formatLoadSoakSummary(report)).toContain("health:healthz [503] x2");
  });

  it("runs form, health, mixed and threshold-gated scenarios against the SQLite default host", async () => {
    const { host, baseUrl } = await startTestHost();
    const formReport = await runLoadSoak({
      baseUrl,
      scenario: "form",
      concurrency: 2,
      durationMs: 15_000,
      maxJourneys: 4,
      targets: null,
      label: "sqlite-form",
      requestTimeoutMs: 10_000,
    });
    expect(formReport).toMatchObject({
      kind: "crownforms.load-soak",
      label: "sqlite-form",
      scenario: "form",
      formId: "load-test",
      baseUrl,
      config: { concurrency: 2, durationMs: 15_000, maxJourneys: 4 },
      targets: { status: "disabled" },
    });
    expect(formReport.requests).toMatchObject({ total: 28, ok: 28, failed: 0, errorRate: 0 });
    expect(formReport.requests.byStatus).toEqual({ "200": 24, "201": 4 });
    expect(Object.keys(formReport.requests.byStep).sort()).toEqual([
      "form:createSession",
      "form:definition",
      "form:navigateCheck",
      "form:navigateDetails",
      "form:patchConfirm",
      "form:patchDetails",
      "form:submit",
    ]);
    for (const step of Object.values(formReport.requests.byStep)) {
      expect(step).toMatchObject({ count: 4, ok: 4, failed: 0, errorRate: 0 });
      expect(step.p95Ms).toBeGreaterThanOrEqual(step.minMs);
      expect(step.meanMs).toBeGreaterThanOrEqual(step.minMs);
    }
    expect(formReport.journeys).toMatchObject({
      total: 4,
      completed: 4,
      failed: 0,
      formCompleted: 4,
      formFailed: 0,
      healthCompleted: 0,
      healthFailed: 0,
    });
    expect(formReport.latencyMs.count).toBe(28);
    expect(formReport.journeyLatencyMs.count).toBe(4);
    expect(formReport.formJourneyLatencyMs.count).toBe(4);
    expect(formReport.environment.cpuCount).toBeGreaterThan(0);
    expect(formReport.errors).toEqual([]);
    expect((await host.store.getAdminCounts()).submissions).toBe(4);

    const summary = formatLoadSoakSummary(formReport);
    expect(summary).toContain("CrownForms load/soak — form [sqlite-form] — targets DISABLED");
    expect(summary).toContain("form:submit count=4 ok=4 failed=0");
    expect(summary).toContain("Targets: DISABLED");
    expect(summary).toContain("Errors: none");
    const markdown = formatLoadSoakMarkdown(formReport);
    expect(markdown).toContain("# CrownForms load/soak report — form (sqlite-form)");
    expect(markdown).toContain("| form:submit | 4 | 4 | 0 |");
    expect(markdown).toContain("Target checks were disabled");

    const healthReport = await runLoadSoak({
      baseUrl,
      scenario: "health",
      concurrency: 2,
      durationMs: 10_000,
      maxJourneys: 3,
      targets: null,
    });
    expect(healthReport.requests).toMatchObject({ total: 3, ok: 3, failed: 0 });
    expect(healthReport.requests.byStatus).toEqual({ "200": 3 });
    expect(healthReport.requests.byStep["health:healthz"]).toMatchObject({ count: 3, ok: 3 });
    expect(healthReport.journeys).toMatchObject({
      total: 3,
      completed: 3,
      formCompleted: 0,
      healthCompleted: 3,
    });

    const mixedReport = await runLoadSoak({
      baseUrl,
      scenario: "mixed",
      concurrency: 1,
      durationMs: 15_000,
      maxJourneys: 4,
      targets: null,
    });
    expect(mixedReport.journeys).toMatchObject({
      total: 4,
      completed: 4,
      failed: 0,
      formCompleted: 3,
      healthCompleted: 1,
    });
    expect(mixedReport.requests.total).toBe(3 * 7 + 1);
    expect(mixedReport.requests.failed).toBe(0);
    expect((await host.store.getAdminCounts()).submissions).toBe(7);

    const gated = await runLoadSoak({
      baseUrl,
      scenario: "health",
      concurrency: 1,
      durationMs: 5000,
      maxJourneys: 1,
      targets: { maxErrorRate: 0, p95Ms: 60_000, journeyP95Ms: 60_000, minRps: 0 },
    });
    expect(gated.targets.status).toBe("passed");
    expect(gated.targets.checks).toHaveLength(4);
    expect(gated.targets.failures).toEqual([]);
  });

  it("stops after the configured duration without maxJourneys and honours think time", async () => {
    const { baseUrl } = await startTestHost();
    const report = await runLoadSoak({
      baseUrl,
      scenario: "health",
      concurrency: 1,
      durationMs: 120,
      thinkTimeMs: 20,
      targets: null,
    });
    expect(report.config.maxJourneys).toBeUndefined();
    expect(report.config).toMatchObject({ concurrency: 1, durationMs: 120, thinkTimeMs: 20 });
    expect(report.durationMs).toBeGreaterThanOrEqual(100);
    expect(report.requests.total).toBeGreaterThan(0);
    expect(report.requests.failed).toBe(0);
    expect(report.journeys.completed).toBe(report.journeys.total);
    expect(report.journeys.healthCompleted).toBe(report.requests.total);
  });

  it("runs the form scenario against the default host on PostgreSQL (PGlite)", async () => {
    const { host, baseUrl } = await startTestHost(true);
    const report = await runLoadSoak({
      baseUrl,
      scenario: "form",
      concurrency: 2,
      durationMs: 30_000,
      maxJourneys: 2,
      targets: null,
      requestTimeoutMs: 25_000,
    });
    expect(report.requests).toMatchObject({ total: 14, ok: 14, failed: 0, errorRate: 0 });
    expect(report.requests.byStatus).toEqual({ "200": 12, "201": 2 });
    expect(report.journeys).toMatchObject({
      total: 2,
      completed: 2,
      failed: 0,
      formCompleted: 2,
      formFailed: 0,
    });
    expect(report.errors).toEqual([]);
    expect((await host.store.getAdminCounts()).submissions).toBe(2);
  }, 60_000);
});
