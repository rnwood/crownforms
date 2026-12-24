import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCrownFormsHost, type CrownFormsHost } from "../src";
import { sampleForm } from "./fixtures";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-queue-dashboard-"));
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
    body: JSON.stringify({ displayName: "Queue Dashboard Admin" }),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

async function seedSubmission(host: CrownFormsHost, formId: string, idem: string): Promise<string> {
  const principal = { id: `anon-${idem}` };
  const created = await host.service.createSession(formId, principal);
  const sessionId = created.view.sessionId;
  let revision = created.view.revision;
  revision = (await host.service.applyInputs(sessionId, principal, revision, { name: "Applicant" })).session.revision;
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

describe("call-centre queue dashboards", () => {
  it("aggregates queue, SLA, priority and assignee workload with form/date filters", async () => {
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
    host.auth.addGrant({
      scopeType: "global",
      scopeId: "global",
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    });
    await host.publishForm(sampleForm(), { version: "v1" });
    await host.publishForm({ ...sampleForm(), id: "other-form", name: "other-form", title: "Other form" }, { version: "v1" });

    const caseA = host.cases.getCaseBySessionId(await seedSubmission(host, "benefits", "q-a"))!;
    const caseB = host.cases.getCaseBySessionId(await seedSubmission(host, "benefits", "q-b"))!;
    const caseC = host.cases.getCaseBySessionId(await seedSubmission(host, "benefits", "q-c"))!;
    const caseD = host.cases.getCaseBySessionId(await seedSubmission(host, "benefits", "q-d"))!;
    const caseE = host.cases.getCaseBySessionId(await seedSubmission(host, "benefits", "q-e"))!;
    const caseF = host.cases.getCaseBySessionId(await seedSubmission(host, "benefits", "q-f"))!;
    const caseG = host.cases.getCaseBySessionId(await seedSubmission(host, "other-form", "q-g"))!;

    host.cases.applyStaffUpdate(
      caseA.id,
      {
        status: "in_progress",
        queue: "benefits-team",
        assignedTo: "alice@example.gov.uk",
        priority: "high",
        slaDueAt: "2026-12-24T10:30:00.000Z",
      },
      { id: "admin" },
      nowIso,
    );
    host.cases.applyStaffUpdate(
      caseB.id,
      {
        queue: "benefits-team",
        assignedTo: null,
        priority: "normal",
        slaDueAt: "2026-12-24T09:00:00.000Z",
      },
      { id: "admin" },
      nowIso,
    );
    host.cases.applyStaffUpdate(
      caseC.id,
      {
        status: "closed",
        queue: "benefits-team",
        assignedTo: "alice@example.gov.uk",
        priority: "urgent",
        slaDueAt: "2026-12-23T10:00:00.000Z",
      },
      { id: "admin" },
      nowIso,
    );
    host.cases.applyStaffUpdate(
      caseD.id,
      {
        status: "in_progress",
        queue: "housing",
        assignedTo: "bob@example.gov.uk",
        priority: "low",
        slaDueAt: "2026-12-25T10:00:00.000Z",
      },
      { id: "admin" },
      nowIso,
    );
    host.cases.applyStaffUpdate(
      caseE.id,
      { status: "in_progress", priority: "normal" },
      { id: "admin" },
      nowIso,
    );
    host.cases.applyStaffUpdate(
      caseF.id,
      {
        status: "closed",
        queue: "housing",
        assignedTo: "carol@example.gov.uk",
        priority: "normal",
        slaDueAt: "2026-12-24T11:00:00.000Z",
      },
      { id: "admin" },
      nowIso,
    );
    host.cases.applyStaffUpdate(
      caseG.id,
      {
        queue: "other-queue",
        assignedTo: "zoe@example.gov.uk",
        priority: "high",
        slaDueAt: "2026-12-24T10:20:00.000Z",
      },
      { id: "admin" },
      nowIso,
    );

    host.cases.createTask(
      caseA.id,
      { title: "Overdue evidence check", assignedTo: "alice@example.gov.uk", dueAt: "2026-12-24T08:00:00.000Z" },
      { id: "admin" },
      nowIso,
    );
    host.cases.createTask(
      caseA.id,
      { title: "Call applicant", assignedTo: "alice@example.gov.uk", dueAt: "2026-12-24T12:00:00.000Z" },
      { id: "admin" },
      nowIso,
    );
    const doneTask = host.cases.createTask(
      caseA.id,
      { title: "Completed check", assignedTo: "alice@example.gov.uk" },
      { id: "admin" },
      nowIso,
    )!;
    host.cases.updateTask(caseA.id, doneTask.id, { status: "done" }, { id: "admin" }, nowIso);
    host.cases.createTask(
      caseB.id,
      { title: "Review unassigned case", assignedTo: "bob@example.gov.uk", dueAt: "2026-12-24T08:30:00.000Z" },
      { id: "admin" },
      nowIso,
    );
    host.cases.createTask(
      caseD.id,
      { title: "Housing assessment", assignedTo: "bob@example.gov.uk", dueAt: "2026-12-26T10:00:00.000Z" },
      { id: "admin" },
      nowIso,
    );

    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);

    const response = await jsonRequest(baseUrl, "/admin/api/analytics?days=2&formId=benefits", { cookie });
    expect(response.response.status).toBe(200);
    const body = response.body;

    expect(body.totals).toMatchObject({
      submissions: 6,
      forms: 1,
      cases: 6,
      openCases: 4,
      unassignedCases: 2,
      slaOverdueCases: 1,
      openTasks: 4,
      overdueTasks: 2,
    });
    expect(body.cases.byPriority).toEqual({ low: 1, normal: 3, high: 1, urgent: 1 });
    expect(body.cases.open).toBe(4);
    expect(body.cases.unassigned).toBe(2);
    expect(body.cases.sla).toEqual({
      withSla: 5,
      active: 3,
      overdue: 1,
      dueSoon: 1,
      openWithoutSla: 1,
      completedOnTime: 1,
      breached: 1,
      metRate: 50,
    });
    expect(body.tasks).toMatchObject({
      total: 5,
      open: 4,
      inProgress: 0,
      done: 1,
      cancelled: 0,
      overdue: 2,
    });

    expect(body.cases.queues.map((queue: { queue: string | null }) => queue.queue)).toEqual([
      "benefits-team",
      "housing",
      null,
    ]);
    const benefitsQueue = body.cases.queues[0];
    expect(benefitsQueue).toMatchObject({
      total: 3,
      open: 2,
      unassigned: 1,
      byPriority: { low: 0, normal: 1, high: 1, urgent: 1 },
      byStatus: { received: 1, in_progress: 1, awaiting_information: 0, decision: 0, closed: 1 },
      openTasks: 3,
      overdueTasks: 2,
      sla: {
        withSla: 3,
        active: 2,
        overdue: 1,
        dueSoon: 1,
        openWithoutSla: 0,
        completedOnTime: 0,
        breached: 1,
        metRate: 0,
      },
    });
    expect(benefitsQueue.assignees).toEqual([
      {
        assignee: "alice@example.gov.uk",
        totalCases: 2,
        openCases: 1,
        overdueCases: 0,
        openTasks: 2,
        overdueTasks: 1,
      },
      {
        assignee: "bob@example.gov.uk",
        totalCases: 0,
        openCases: 0,
        overdueCases: 0,
        openTasks: 1,
        overdueTasks: 1,
      },
    ]);
    const housingQueue = body.cases.queues[1];
    expect(housingQueue).toMatchObject({
      total: 2,
      open: 1,
      unassigned: 0,
      byPriority: { low: 1, normal: 1, high: 0, urgent: 0 },
      openTasks: 1,
      overdueTasks: 0,
      sla: {
        withSla: 2,
        active: 1,
        overdue: 0,
        dueSoon: 0,
        openWithoutSla: 0,
        completedOnTime: 1,
        breached: 0,
        metRate: 100,
      },
    });
    expect(housingQueue.assignees.map((entry: { assignee: string }) => entry.assignee)).toEqual([
      "bob@example.gov.uk",
      "carol@example.gov.uk",
    ]);
    const unassignedQueue = body.cases.queues[2];
    expect(unassignedQueue).toMatchObject({
      queue: null,
      total: 1,
      open: 1,
      unassigned: 1,
      byPriority: { low: 0, normal: 1, high: 0, urgent: 0 },
      openTasks: 0,
      overdueTasks: 0,
      assignees: [],
      sla: {
        withSla: 0,
        active: 0,
        overdue: 0,
        dueSoon: 0,
        openWithoutSla: 1,
        completedOnTime: 0,
        breached: 0,
        metRate: null,
      },
    });

    expect(body.cases.assignees.map((entry: { assignee: string }) => entry.assignee)).toEqual([
      "alice@example.gov.uk",
      "bob@example.gov.uk",
      "carol@example.gov.uk",
    ]);
    expect(body.cases.assignees[0]).toMatchObject({
      assignee: "alice@example.gov.uk",
      queues: ["benefits-team"],
      totalCases: 2,
      openCases: 1,
      overdueCases: 0,
      byPriority: { low: 0, normal: 0, high: 1, urgent: 1 },
      openTasks: 2,
      overdueTasks: 1,
      nextDueAt: "2026-12-24T12:00:00.000Z",
      nextSlaDueAt: "2026-12-24T10:30:00.000Z",
    });
    expect(body.cases.assignees[1]).toMatchObject({
      assignee: "bob@example.gov.uk",
      queues: ["benefits-team", "housing"],
      totalCases: 1,
      openCases: 1,
      overdueCases: 0,
      byPriority: { low: 1, normal: 0, high: 0, urgent: 0 },
      openTasks: 2,
      overdueTasks: 1,
      nextDueAt: "2026-12-26T10:00:00.000Z",
      nextSlaDueAt: "2026-12-25T10:00:00.000Z",
    });
    expect(body.cases.assignees[2]).toMatchObject({
      assignee: "carol@example.gov.uk",
      queues: ["housing"],
      totalCases: 1,
      openCases: 0,
      overdueCases: 0,
      byPriority: { low: 0, normal: 1, high: 0, urgent: 0 },
      openTasks: 0,
      overdueTasks: 0,
      nextDueAt: null,
      nextSlaDueAt: null,
    });

    // Unfiltered analytics include the other form's queue and assignee.
    const all = await jsonRequest(baseUrl, "/admin/api/analytics?days=2", { cookie });
    expect(all.response.status).toBe(200);
    expect(all.body.totals).toMatchObject({ submissions: 7, cases: 7, openCases: 5, unassignedCases: 2 });
    const otherQueue = all.body.cases.queues.find((queue: { queue: string | null }) => queue.queue === "other-queue");
    expect(otherQueue).toMatchObject({
      total: 1,
      open: 1,
      unassigned: 0,
      sla: { withSla: 1, active: 1, overdue: 0, dueSoon: 1, metRate: null },
      assignees: [{ assignee: "zoe@example.gov.uk", openCases: 1, totalCases: 1, openTasks: 0, overdueTasks: 0 }],
    });
    expect(all.body.cases.assignees.find((entry: { assignee: string }) => entry.assignee === "zoe@example.gov.uk")).toMatchObject({
      queues: ["other-queue"],
      openCases: 1,
      nextSlaDueAt: "2026-12-24T10:20:00.000Z",
    });

    // Date filtering excludes cases created outside the window from queue/workload roll-ups.
    const emptyWindow = await jsonRequest(baseUrl, "/admin/api/analytics?from=2026-12-01&to=2026-12-02", { cookie });
    expect(emptyWindow.response.status).toBe(200);
    expect(emptyWindow.body.cases.queues).toEqual([]);
    expect(emptyWindow.body.cases.assignees).toEqual([]);
    expect(emptyWindow.body.cases.sla).toMatchObject({ withSla: 0, overdue: 0, metRate: null });
  });

  it("reports empty queue dashboards when there are no cases", async () => {
    const directory = tempDirectory();
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      onAction: async () => undefined,
      service: { now: () => new Date("2026-12-24T10:00:00.000Z") },
      webhooks: { autoStart: false },
      scheduledExports: { autoStart: false, directory: path.join(directory, "exports") },
    });
    hosts.push(host);
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);
    const response = await jsonRequest(baseUrl, "/admin/api/analytics?days=7", { cookie });
    expect(response.response.status).toBe(200);
    expect(response.body.totals).toMatchObject({ cases: 0, openCases: 0, unassignedCases: 0, slaOverdueCases: 0 });
    expect(response.body.cases).toMatchObject({
      byPriority: { low: 0, normal: 0, high: 0, urgent: 0 },
      open: 0,
      unassigned: 0,
      queues: [],
      assignees: [],
      sla: {
        withSla: 0,
        active: 0,
        overdue: 0,
        dueSoon: 0,
        openWithoutSla: 0,
        completedOnTime: 0,
        breached: 0,
        metRate: null,
      },
    });
  });
});
