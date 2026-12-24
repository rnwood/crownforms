import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeNextExportRun,
  createCrownFormsHost,
  type CrownFormsHost,
  type ExportRun,
  type ExportSchedule,
} from "../src";
import { sampleForm } from "./fixtures";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-export-schedules-"));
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
): Promise<{ response: Response; body: Record<string, unknown> }> {
  const headers = new Headers();
  if (options.cookie) headers.set("cookie", options.cookie);
  if (options.body !== undefined) headers.set("content-type", "application/json");
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await response.text();
  return { response, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

async function adminLogin(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/admin/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: "Exports Admin" }),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

async function seedBenefitSubmission(host: CrownFormsHost, name: string): Promise<void> {
  host.auth.addGrant({
    scopeType: "global",
    scopeId: "global",
    subjectType: "team",
    subjectId: "anonymous",
    permission: "forms.complete",
  });
  const principal = { id: `anon-${name}` };
  const created = await host.service.createSession("benefits", principal);
  const sessionId = created.view.sessionId;
  let revision = created.view.revision;
  revision = (await host.service.applyInputs(sessionId, principal, revision, { name })).session.revision;
  revision = (await host.service.navigate(sessionId, principal, revision, "next")).session.revision;
  revision = (await host.service.applyInputs(sessionId, principal, revision, { agree: true })).session.revision;
  revision = (await host.service.navigate(sessionId, principal, revision, "next")).session.revision;
  const submitted = await host.service.submit(sessionId, principal, revision, `idem-${name}`);
  expect(submitted.ok).toBe(true);
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    await host.close().catch(() => undefined);
  }
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("export schedule helpers", () => {
  it("computes deterministic UTC daily, weekly and monthly runs and null for manual/disabled", () => {
    const from = new Date("2026-12-24T10:00:00.000Z"); // Thursday
    expect(
      computeNextExportRun(
        { enabled: true, frequency: "manual", hourUtc: 2 },
        from,
      ),
    ).toBeNull();
    expect(
      computeNextExportRun(
        { enabled: false, frequency: "daily", hourUtc: 2 },
        from,
      ),
    ).toBeNull();
    expect(
      computeNextExportRun(
        { enabled: true, frequency: "daily", hourUtc: 3 },
        from,
      ),
    ).toBe("2026-12-25T03:00:00.000Z");
    expect(
      computeNextExportRun(
        { enabled: true, frequency: "daily", hourUtc: 3 },
        new Date("2026-12-24T02:59:59.000Z"),
      ),
    ).toBe("2026-12-24T03:00:00.000Z");
    // Weekly defaults to Monday; 2026-12-24 is Thursday, so next Monday is 28 Dec.
    expect(
      computeNextExportRun(
        { enabled: true, frequency: "weekly", hourUtc: 2, dayOfWeek: 1 },
        from,
      ),
    ).toBe("2026-12-28T02:00:00.000Z");
    // Monthly on the 1st at 02:00 UTC rolls into January.
    expect(
      computeNextExportRun(
        { enabled: true, frequency: "monthly", hourUtc: 2, dayOfMonth: 1 },
        from,
      ),
    ).toBe("2027-01-01T02:00:00.000Z");
  });
});

describe("saved export filters and scheduled exports", () => {
  it("saves filters, runs exports on demand, downloads files, schedules due runs and records audit history", async () => {
    const directory = tempDirectory();
    const exportsDirectory = path.join(directory, "exports");
    let now = new Date("2026-12-24T10:00:00.000Z");
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      onAction: async () => undefined,
      scheduledExports: { autoStart: false, directory: exportsDirectory },
      service: { now: () => now },
    });
    hosts.push(host);
    await host.publishForm(sampleForm(), { version: "v1" });
    await seedBenefitSubmission(host, "Ada");
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);

    const initial = await jsonRequest(baseUrl, "/admin/api/exports/schedules", { cookie });
    expect(initial.response.status).toBe(200);
    expect(initial.body.schedules).toEqual([]);

    // Validation errors are reported cleanly.
    const invalid = await jsonRequest(baseUrl, "/admin/api/exports/schedules", {
      method: "POST",
      cookie,
      body: { name: "", format: "xml", frequency: "hourly", hourUtc: 99 },
    });
    expect(invalid.response.status).toBe(400);
    expect(JSON.stringify(invalid.body)).toContain("invalid_export_schedule");

    // Save a manual filter (form-scoped CSV preset).
    const createdManual = await jsonRequest(baseUrl, "/admin/api/exports/schedules", {
      method: "POST",
      cookie,
      body: {
        name: "Benefits manual CSV",
        format: "csv",
        formId: "benefits",
        from: "2026-12-01",
        to: "2026-12-31",
        frequency: "manual",
      },
    });
    expect(createdManual.response.status).toBe(201);
    const manual = createdManual.body.schedule as ExportSchedule;
    expect(manual).toMatchObject({
      name: "Benefits manual CSV",
      format: "csv",
      formId: "benefits",
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-31T23:59:59.999Z",
      frequency: "manual",
      enabled: true,
      nextRunAt: null,
    });

    // Run on demand; file is written and downloadable through the admin API.
    const runResponse = await jsonRequest(
      baseUrl,
      `/admin/api/exports/schedules/${encodeURIComponent(manual.id)}/run`,
      { method: "POST", cookie },
    );
    expect(runResponse.response.status).toBe(200);
    const run = runResponse.body.run as ExportRun;
    expect(run).toMatchObject({
      scheduleId: manual.id,
      trigger: "manual",
      format: "csv",
      status: "success",
      rowCount: 1,
    });
    expect(run.filename).toMatch(/\.csv$/);
    expect(run.sizeBytes).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(exportsDirectory, run.filename!))).toBe(true);

    const download = await fetch(
      `${baseUrl}/admin/api/exports/runs/${encodeURIComponent(run.id)}/download`,
      { headers: { cookie } },
    );
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toContain("text/csv");
    expect(download.headers.get("content-disposition")).toContain(run.filename!);
    const csv = await download.text();
    expect(csv).toContain("value:name");
    expect(csv).toContain("Ada");

    const afterManual = await jsonRequest(
      baseUrl,
      `/admin/api/exports/schedules?formId=benefits`,
      { cookie },
    );
    // Listing does not need a filter param; schedule still exists with last-run state.
    expect(afterManual.response.status).toBe(200);
    const listed = (afterManual.body.schedules as ExportSchedule[]).find((item) => item.id === manual.id)!;
    expect(listed.lastStatus).toBe("success");
    expect(listed.lastRunAt).toBe("2026-12-24T10:00:00.000Z");
    expect(listed.nextRunAt).toBeNull();

    // Patch into a daily schedule at 03:00 UTC.
    const patched = await jsonRequest(
      baseUrl,
      `/admin/api/exports/schedules/${encodeURIComponent(manual.id)}`,
      {
        method: "PATCH",
        cookie,
        body: { name: "Benefits daily JSON", format: "json", frequency: "daily", hourUtc: 3 },
      },
    );
    expect(patched.response.status).toBe(200);
    const daily = patched.body.schedule as ExportSchedule;
    expect(daily).toMatchObject({
      name: "Benefits daily JSON",
      format: "json",
      frequency: "daily",
      hourUtc: 3,
      nextRunAt: "2026-12-25T03:00:00.000Z",
    });

    // Nothing runs before the due time.
    now = new Date("2026-12-25T02:59:00.000Z");
    expect(await host.processScheduledExportsOnce()).toBe(0);
    const beforeDue = await jsonRequest(baseUrl, "/admin/api/exports/runs?scheduleId=" + manual.id, { cookie });
    expect((beforeDue.body.runs as ExportRun[]).every((item) => item.trigger === "manual")).toBe(true);

    // At 03:00:01 UTC the daily JSON export runs once and advances nextRunAt.
    now = new Date("2026-12-25T03:00:01.000Z");
    expect(await host.processScheduledExportsOnce()).toBe(1);
    expect(await host.processScheduledExportsOnce()).toBe(0);
    const runs = await jsonRequest(baseUrl, `/admin/api/exports/runs?scheduleId=${encodeURIComponent(manual.id)}`, {
      cookie,
    });
    const scheduledRuns = (runs.body.runs as ExportRun[]).filter((item) => item.trigger === "scheduled");
    expect(scheduledRuns).toHaveLength(1);
    expect(scheduledRuns[0]).toMatchObject({ format: "json", status: "success", rowCount: 1 });
    expect(scheduledRuns[0]?.filename).toMatch(/\.json$/);
    const scheduledDownload = await fetch(
      `${baseUrl}/admin/api/exports/runs/${encodeURIComponent(scheduledRuns[0]!.id)}/download`,
      { headers: { cookie } },
    );
    expect(scheduledDownload.status).toBe(200);
    expect((await scheduledDownload.json()) as { count: number }).toMatchObject({ count: 1 });
    const afterScheduled = await jsonRequest(baseUrl, "/admin/api/exports/schedules", { cookie });
    expect((afterScheduled.body.schedules as ExportSchedule[]).find((item) => item.id === manual.id)?.nextRunAt).toBe(
      "2026-12-26T03:00:00.000Z",
    );

    // Disabling removes nextRunAt; re-enabling schedules from the new clock.
    const disabled = await jsonRequest(
      baseUrl,
      `/admin/api/exports/schedules/${encodeURIComponent(manual.id)}`,
      { method: "PATCH", cookie, body: { enabled: false } },
    );
    expect((disabled.body.schedule as ExportSchedule).nextRunAt).toBeNull();
    const reenabled = await jsonRequest(
      baseUrl,
      `/admin/api/exports/schedules/${encodeURIComponent(manual.id)}`,
      { method: "PATCH", cookie, body: { enabled: true } },
    );
    expect((reenabled.body.schedule as ExportSchedule).nextRunAt).toBe("2026-12-26T03:00:00.000Z");

    // Deleting the schedule removes it but keeps run history available.
    const deleted = await jsonRequest(
      baseUrl,
      `/admin/api/exports/schedules/${encodeURIComponent(manual.id)}`,
      { method: "DELETE", cookie },
    );
    expect(deleted.response.status).toBe(200);
    const missingRun = await jsonRequest(
      baseUrl,
      `/admin/api/exports/schedules/${encodeURIComponent(manual.id)}/run`,
      { method: "POST", cookie },
    );
    expect(missingRun.response.status).toBe(404);
    const remainingRuns = await jsonRequest(baseUrl, "/admin/api/exports/runs?limit=50", { cookie });
    expect((remainingRuns.body.runs as ExportRun[]).length).toBeGreaterThanOrEqual(2);

    const audit = await jsonRequest(baseUrl, "/admin/api/audit?limit=100", { cookie });
    const actions = (audit.body.items as Array<{ action: string }>).map((item) => item.action);
    expect(actions).toContain("exports.schedule.create");
    expect(actions).toContain("exports.schedule.update");
    expect(actions).toContain("exports.schedule.delete");
    expect(actions.filter((action) => action === "exports.run").length).toBeGreaterThanOrEqual(2);
    expect(actions).toContain("exports.run.download");
  });

  it("records failed runs and fails cleanly when the export directory cannot be created", async () => {
    const directory = tempDirectory();
    const blockedPath = path.join(directory, "blocked");
    fs.writeFileSync(blockedPath, "not a directory");
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      scheduledExports: { autoStart: false, directory: path.join(blockedPath, "exports") },
    });
    hosts.push(host);
    await host.publishForm(sampleForm(), { version: "v1" });
    const schedule = host.exportSchedules.createSchedule(
      { name: "Broken export", format: "csv", frequency: "manual" },
      "2026-12-24T10:00:00.000Z",
    );
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);

    const runResponse = await jsonRequest(
      baseUrl,
      `/admin/api/exports/schedules/${encodeURIComponent(schedule.id)}/run`,
      { method: "POST", cookie },
    );
    expect(runResponse.response.status).toBe(200);
    const run = runResponse.body.run as ExportRun;
    expect(run).toMatchObject({ status: "failed", trigger: "manual", format: "csv" });
    expect(run.error).toBeTruthy();
    expect(run.filename).toBeUndefined();

    const listed = await jsonRequest(baseUrl, "/admin/api/exports/schedules", { cookie });
    expect((listed.body.schedules as ExportSchedule[]).find((item) => item.id === schedule.id)).toMatchObject({
      lastStatus: "failed",
      lastError: run.error,
    });
    const download = await fetch(
      `${baseUrl}/admin/api/exports/runs/${encodeURIComponent(run.id)}/download`,
      { headers: { cookie } },
    );
    expect(download.status).toBe(404);
  });
});
