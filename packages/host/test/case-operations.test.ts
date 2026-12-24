import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FormDefinition } from "@crownforms/core";
import {
  createCrownFormsHost,
  type CaseDetail,
  type CrownFormsHost,
  type EventDelivery,
} from "../src";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-case-ops-"));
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
    body: JSON.stringify({ displayName: "Case Ops Admin" }),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

function caseForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "case-ops",
    name: "case-ops",
    title: "Case operations form",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [
          { key: "name", type: "text", label: "Name", required: true },
          { key: "email", type: "email", label: "Email address", required: true },
        ],
      },
    ],
    flow: {
      start: "details",
      stages: [
        { id: "details", title: "Details", type: "form", sectionId: "details", next: "done" },
        { id: "done", title: "Done", type: "confirmation" },
      ],
    },
  };
}

async function submitCase(host: CrownFormsHost, email: string, idem: string): Promise<{ sessionId: string; reference: string }> {
  const principal = { id: `anon-${idem}` };
  const created = await host.service.createSession("case-ops", principal);
  const sessionId = created.view.sessionId;
  let revision = created.view.revision;
  revision = (
    await host.service.applyInputs(sessionId, principal, revision, { name: "Applicant", email })
  ).session.revision;
  revision = (await host.service.navigate(sessionId, principal, revision, "next")).session.revision;
  const submitted = await host.service.submit(sessionId, principal, revision, idem);
  expect(submitted.ok).toBe(true);
  return { sessionId, reference: String(submitted.session.confirmation?.reference) };
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    await host.close().catch(() => undefined);
  }
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("case queues, assignment, SLA escalation and staff notifications", () => {
  it("assigns/filters cases, notifies assignees, escalates overdue SLAs once and persists escalation state across restart", async () => {
    const directory = tempDirectory();
    const databasePath = path.join(directory, "host.sqlite");
    let now = new Date("2026-12-24T10:00:00.000Z");
    const sent: Array<{ to: string[]; subject: string; text?: string; replyTo?: string }> = [];
    const customSend = async (message: { to: string[]; subject: string; text?: string; replyTo?: string }) => {
      sent.push(message);
    };
    const host = createCrownFormsHost({
      databasePath,
      outbox: false,
      retention: false,
      onAction: async () => undefined,
      service: { now: () => now },
      webhooks: { autoStart: false },
      scheduledExports: { autoStart: false, directory: path.join(directory, "exports") },
      email: {
        connector: "ops-email",
        baseUrl: "https://forms.example.test",
        autoStart: false,
        maxAttempts: 2,
        baseDelayMs: 1000,
        sendMail: customSend,
      },
      caseAutomation: {
        autoStart: false,
        escalationEmail: "escalations@example.gov.uk",
        escalationNote: "Case SLA expired; escalate to the duty manager.",
      },
    });
    hosts.push(host);
    host.resources.saveActionConnector(
      {
        id: "ops-email",
        name: "Ops SMTP",
        type: "email",
        aliases: [],
        enabled: true,
        config: { host: "smtp.example.test", port: 25, from: "forms@example.gov.uk" },
      },
      now.toISOString(),
    );
    host.auth.addGrant({
      scopeType: "global",
      scopeId: "global",
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    });
    await host.publishForm(caseForm(), { version: "v1" });
    const first = await submitCase(host, "first@example.gov.uk", "ops-1");
    const second = await submitCase(host, "second@example.gov.uk", "ops-2");
    const firstCase = host.cases.getCaseBySessionId(first.sessionId)!;
    const secondCase = host.cases.getCaseBySessionId(second.sessionId)!;
    // Deliver the two automatic case_received acknowledgements first.
    expect(await host.processEmailOutboxOnce()).toBe(2);
    sent.length = 0;

    const subscription = host.eventSubscriptions.createSubscription(
      {
        name: "Ops events",
        url: "https://example.gov.uk/hook",
        events: ["case.assigned", "case.escalated"],
      },
      now.toISOString(),
    ).subscription;

    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);

    // Assign queue/owner/priority/SLA and add an internal note.
    const assigned = await jsonRequest(baseUrl, `/admin/api/cases/${encodeURIComponent(firstCase.id)}`, {
      method: "PATCH",
      cookie,
      body: {
        queue: "benefits-team",
        assignedTo: "caseworker@example.gov.uk",
        priority: "normal",
        slaDueAt: "2026-12-24T12:00:00.000Z",
        internalNote: "Assign to benefits team.",
      },
    });
    expect(assigned.response.status).toBe(200);
    const assignedDetail = assigned.body as CaseDetail;
    expect(assignedDetail.case).toMatchObject({
      queue: "benefits-team",
      assignedTo: "caseworker@example.gov.uk",
      priority: "normal",
      slaDueAt: "2026-12-24T12:00:00.000Z",
    });
    const assignmentEvent = assignedDetail.events.find((event) => event.type === "assignment")!;
    expect(assignmentEvent).toMatchObject({
      visibility: "internal",
      actorRole: "staff",
      metadata: {
        queue: "benefits-team",
        assignedTo: "caseworker@example.gov.uk",
        priority: "normal",
        slaDueAt: "2026-12-24T12:00:00.000Z",
      },
    });
    expect(assignmentEvent.message).toContain("Queue set to benefits-team");

    // Assignment queues an email to the email-lookalike assignee and publishes case.assigned.
    const assignedEmails = host.emailOutbox.list({ template: "case_assigned" });
    expect(assignedEmails).toHaveLength(1);
    expect(assignedEmails[0]).toMatchObject({
      to: "caseworker@example.gov.uk",
      subject: `Case ${firstCase.reference} assigned to you`,
    });
    expect(assignedEmails[0]?.text).toContain("Queue: benefits-team");
    expect(assignedEmails[0]?.text).toContain("https://forms.example.test/admin/cases");
    expect(await host.processEmailOutboxOnce()).toBe(1);
    expect(sent.at(-1)).toMatchObject({ to: ["caseworker@example.gov.uk"] });
    const assignedDeliveries = host.eventSubscriptions
      .listDeliveries({ subscriptionId: subscription.id })
      .filter((delivery) => delivery.eventType === "case.assigned");
    expect(assignedDeliveries).toHaveLength(1);
    expect(assignedDeliveries[0]?.payload.data).toMatchObject({
      caseId: firstCase.id,
      caseReference: firstCase.reference,
      assignedTo: "caseworker@example.gov.uk",
      previousAssignedTo: null,
      queue: "benefits-team",
      priority: "normal",
      slaDueAt: "2026-12-24T12:00:00.000Z",
    });

    // Queue/assignee/priority/overdue filters and validation.
    const matched = await jsonRequest(
      baseUrl,
      `/admin/api/cases?queue=benefits-team&assignedTo=caseworker@example.gov.uk&priority=normal`,
      { cookie },
    );
    expect(matched.response.status).toBe(200);
    expect(matched.body.total).toBe(1);
    expect(matched.body.items[0]).toMatchObject({
      id: firstCase.id,
      queue: "benefits-team",
      assignedTo: "caseworker@example.gov.uk",
      priority: "normal",
    });
    expect((await jsonRequest(baseUrl, "/admin/api/cases?queue=other-queue", { cookie })).body.total).toBe(0);
    expect((await jsonRequest(baseUrl, "/admin/api/cases?assignedTo=other@example.gov.uk", { cookie })).body.total).toBe(0);
    expect((await jsonRequest(baseUrl, "/admin/api/cases?priority=urgent", { cookie })).body.total).toBe(0);
    const badPriorityFilter = await jsonRequest(baseUrl, "/admin/api/cases?priority=impossible", { cookie });
    expect(badPriorityFilter.response.status).toBe(400);
    expect(badPriorityFilter.body.error.code).toBe("invalid_priority");
    const badPriorityUpdate = await jsonRequest(baseUrl, `/admin/api/cases/${encodeURIComponent(firstCase.id)}`, {
      method: "PATCH",
      cookie,
      body: { priority: "impossible" },
    });
    expect(badPriorityUpdate.response.status).toBe(400);
    expect(badPriorityUpdate.body.error.code).toBe("invalid_priority");

    // Not due yet: worker does nothing and the overdue filter is empty.
    expect(await host.processCaseSlaOnce()).toBe(0);
    expect((await jsonRequest(baseUrl, "/admin/api/cases?overdue=true", { cookie })).body.total).toBe(0);

    // Second case gets an SLA with no email assignee to exercise the fallback escalationEmail.
    const secondUpdate = await jsonRequest(baseUrl, `/admin/api/cases/${encodeURIComponent(secondCase.id)}`, {
      method: "PATCH",
      cookie,
      body: { slaDueAt: "2026-12-24T12:00:00.000Z", queue: "benefits-team" },
    });
    expect(secondUpdate.response.status).toBe(200);

    // After the SLA expires both cases escalate exactly once, notify staff and publish case.escalated.
    now = new Date("2026-12-24T12:00:01.000Z");
    const overdueList = await jsonRequest(baseUrl, "/admin/api/cases?overdue=true", { cookie });
    expect(overdueList.body.total).toBe(2);
    expect(await host.processCaseSlaOnce()).toBe(2);
    expect(await host.processCaseSlaOnce()).toBe(0);

    const escalatedFirst = host.cases.getCase(firstCase.id)!;
    expect(escalatedFirst).toMatchObject({
      escalatedAt: now.toISOString(),
      escalationNote: "Case SLA expired; escalate to the duty manager.",
      priority: "high",
      queue: "benefits-team",
      assignedTo: "caseworker@example.gov.uk",
    });
    const firstDetail = host.cases.getCaseDetail(firstCase.id)!;
    const escalationEvents = firstDetail.events.filter((event) => event.type === "escalation");
    expect(escalationEvents).toHaveLength(1);
    expect(escalationEvents[0]).toMatchObject({
      visibility: "internal",
      message: "Case SLA expired; escalate to the duty manager.",
      metadata: { queue: "benefits-team", assignedTo: "caseworker@example.gov.uk", priority: "high" },
    });

    const escalationEmails = host.emailOutbox.list({ template: "case_escalation" });
    expect(escalationEmails).toHaveLength(2);
    expect(escalationEmails.find((item) => item.to === "caseworker@example.gov.uk")).toMatchObject({
      subject: `Case ${firstCase.reference} SLA escalated`,
    });
    expect(escalationEmails.find((item) => item.to === "escalations@example.gov.uk")).toMatchObject({
      subject: `Case ${secondCase.reference} SLA escalated`,
    });
    expect(await host.processEmailOutboxOnce()).toBe(2);
    expect(sent.some((message) => message.to.includes("caseworker@example.gov.uk") && message.subject.includes("SLA escalated"))).toBe(true);
    expect(sent.some((message) => message.to.includes("escalations@example.gov.uk"))).toBe(true);

    const escalationDeliveries = host.eventSubscriptions
      .listDeliveries({ subscriptionId: subscription.id })
      .filter((delivery) => delivery.eventType === "case.escalated");
    expect(escalationDeliveries).toHaveLength(2);
    expect(escalationDeliveries.find((item) => item.payload.data.caseId === firstCase.id)?.payload.data).toMatchObject({
      caseReference: firstCase.reference,
      priority: "high",
      queue: "benefits-team",
      assignedTo: "caseworker@example.gov.uk",
      slaDueAt: "2026-12-24T12:00:00.000Z",
      escalationNote: "Case SLA expired; escalate to the duty manager.",
    });

    // Escalation is internal: the public portal does not expose queue/assignee/priority/escalation note.
    const publicLookup = await jsonRequest(baseUrl, "/case-status", {
      method: "POST",
      body: { reference: firstCase.reference, email: "first@example.gov.uk" },
    });
    expect(publicLookup.response.status).toBe(200);
    expect(JSON.stringify(publicLookup.body)).not.toContain("benefits-team");
    expect(JSON.stringify(publicLookup.body)).not.toContain("caseworker@example.gov.uk");
    expect(JSON.stringify(publicLookup.body)).not.toContain("duty manager");

    const audit = await jsonRequest(baseUrl, "/admin/api/audit?limit=100", { cookie });
    const actions = (audit.body.items as Array<{ action: string }>).map((item) => item.action);
    expect(actions).toContain("cases.sla.escalated");
    expect(actions).toContain("cases.update");

    // Escalation state survives a restart and is not escalated again.
    await host.close();
    hosts.splice(hosts.indexOf(host), 1);
    const restarted = createCrownFormsHost({
      databasePath,
      outbox: false,
      retention: false,
      service: { now: () => now },
      webhooks: { autoStart: false },
      scheduledExports: { autoStart: false, directory: path.join(directory, "exports") },
      email: { connector: "ops-email", autoStart: false, sendMail: customSend },
      caseAutomation: { autoStart: false, escalationEmail: "escalations@example.gov.uk" },
    });
    hosts.push(restarted);
    expect(restarted.cases.listOverdueSlaCases(now.toISOString())).toEqual([]);
    expect(restarted.cases.getCase(firstCase.id)).toMatchObject({
      escalatedAt: now.toISOString(),
      priority: "high",
      assignedTo: "caseworker@example.gov.uk",
    });
    expect(await restarted.processCaseSlaOnce()).toBe(0);
    expect(restarted.cases.getCaseDetail(firstCase.id)!.events.filter((event) => event.type === "escalation")).toHaveLength(1);
    // Restored email outbox rows and event deliveries remain queryable.
    expect(restarted.eventSubscriptions.listDeliveries({ subscriptionId: subscription.id }).length).toBeGreaterThanOrEqual(3);
    expect(restarted.emailOutbox.list({ template: "case_escalation" })).toHaveLength(2);
  }, 30_000);
});
