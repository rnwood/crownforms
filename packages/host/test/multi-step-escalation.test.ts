import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FormDefinition } from "@crownforms/core";
import {
  createCrownFormsHost,
  normalizeCaseEscalationSteps,
  type CaseEscalationStep,
  type CrownFormsHost,
} from "../src";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-escalation-"));
  directories.push(directory);
  return directory;
}

function caseForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "escalation-form",
    name: "escalation-form",
    title: "Escalation form",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [
          { key: "name", type: "text", label: "Name", required: true },
          { key: "email", type: "email", label: "Email", required: true },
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
  const created = await host.service.createSession("escalation-form", principal);
  const sessionId = created.view.sessionId;
  let revision = created.view.revision;
  revision = (await host.service.applyInputs(sessionId, principal, revision, { name: "Applicant", email })).session.revision;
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

const ESCALATION_STEPS: CaseEscalationStep[] = [
  {
    id: "reminder",
    label: "SLA reminder",
    dueOffsetMinutes: -60,
    note: "SLA due in one hour; review the case.",
    notify: false,
    createTask: { title: "Review case before deadline", assignedTo: "caseworker@example.gov.uk" },
  },
  {
    id: "tier1",
    label: "Tier 1",
    dueOffsetMinutes: 0,
    priority: "high",
    queue: "escalation-team",
    note: "Tier 1 escalation: SLA breached.",
  },
  {
    id: "tier2",
    label: "Tier 2",
    dueOffsetMinutes: 60,
    priority: "urgent",
    queue: "duty-managers",
    assignedTo: "manager@example.gov.uk",
    email: "duty@example.gov.uk",
    note: "Tier 2 escalation: duty manager required.",
  },
];

describe("multi-step case escalation policies", () => {
  it("validates and normalises escalation step configuration", () => {
    expect(normalizeCaseEscalationSteps(undefined, "Default note")).toEqual([
      { id: "sla-breach", dueOffsetMinutes: 0, priority: "high", note: "Default note" },
    ]);
    expect(() => normalizeCaseEscalationSteps([{ id: "a", dueOffsetMinutes: 0 }, { id: "a", dueOffsetMinutes: 1 }], "note")).toThrow(/Duplicate/);
    expect(() => normalizeCaseEscalationSteps([{ id: "", dueOffsetMinutes: 0 }], "note")).toThrow(/requires an id/);
    expect(() => normalizeCaseEscalationSteps([{ id: "a", dueOffsetMinutes: Number.NaN }], "note")).toThrow(/dueOffsetMinutes/);
    expect(() => normalizeCaseEscalationSteps([{ id: "a", dueOffsetMinutes: 0, priority: "impossible" as never }], "note")).toThrow(/priority/);
    expect(() => normalizeCaseEscalationSteps([{ id: "a", dueOffsetMinutes: 0, email: "not-an-email" }], "note")).toThrow(/email/);
    expect(() => normalizeCaseEscalationSteps([{ id: "a", dueOffsetMinutes: 0, createTask: { title: "" } }], "note")).toThrow(/createTask/);
    expect(normalizeCaseEscalationSteps(ESCALATION_STEPS, "note")[0]).toMatchObject({
      id: "reminder",
      dueOffsetMinutes: -60,
      notify: false,
      createTask: { title: "Review case before deadline" },
    });
  });

  it("runs reminder, tier 1 and tier 2 steps once each, preserves state across restart and resets when the SLA changes", async () => {
    const directory = tempDirectory();
    const databasePath = path.join(directory, "host.sqlite");
    let now = new Date("2026-12-24T10:30:00.000Z");
    const sent: Array<{ to: string[]; subject: string; text?: string }> = [];
    const customSend = async (message: { to: string[]; subject: string; text?: string }) => {
      sent.push(message);
    };
    const createHost = () =>
      createCrownFormsHost({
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
          escalationSteps: ESCALATION_STEPS,
        },
      });
    let host = createHost();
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
    const submitted = await submitCase(host, "applicant@example.gov.uk", "esc-1");
    const caseRecord = host.cases.getCaseBySessionId(submitted.sessionId)!;
    expect(await host.processEmailOutboxOnce()).toBe(1); // initial case_received email
    sent.length = 0;

    const assigned = host.cases.applyStaffUpdate(
      caseRecord.id,
      {
        assignedTo: "caseworker@example.gov.uk",
        queue: "benefits-team",
        priority: "normal",
        slaDueAt: "2026-12-24T12:00:00.000Z",
      },
      { id: "admin", email: "admin@example.gov.uk" },
      now.toISOString(),
    );
    expect(assigned?.case.slaDueAt).toBe("2026-12-24T12:00:00.000Z");

    // Before the reminder offset: nothing fires.
    expect(await host.processCaseSlaOnce()).toBe(0);

    // Reminder at 11:00 (60 minutes before the 12:00 SLA): task + internal event, no email.
    now = new Date("2026-12-24T11:05:00.000Z");
    expect(await host.processCaseSlaOnce()).toBe(1);
    expect(await host.processCaseSlaOnce()).toBe(0);
    let current = host.cases.getCaseDetail(caseRecord.id)!;
    expect(current.case).toMatchObject({
      priority: "normal",
      queue: "benefits-team",
      assignedTo: "caseworker@example.gov.uk",
      escalatedAt: now.toISOString(),
      escalationNote: "SLA due in one hour; review the case.",
    });
    expect(current.tasks.map((task) => task.title)).toContain("Review case before deadline");
    expect(current.escalations.map((entry) => entry.stepId)).toEqual(["reminder"]);
    expect(current.events.filter((event) => event.type === "escalation")).toHaveLength(1);
    expect(host.emailOutbox.list({ template: "case_escalation" })).toEqual([]);

    // Tier 1 at 12:00: raises priority, reassigns queue and emails the assignee.
    now = new Date("2026-12-24T12:00:30.000Z");
    expect(await host.processCaseSlaOnce()).toBe(1);
    expect(await host.processCaseSlaOnce()).toBe(0);
    current = host.cases.getCaseDetail(caseRecord.id)!;
    expect(current.case).toMatchObject({
      priority: "high",
      queue: "escalation-team",
      assignedTo: "caseworker@example.gov.uk",
    });
    expect(current.escalations.map((entry) => entry.stepId)).toEqual(["reminder", "tier1"]);
    const tier1Email = host.emailOutbox.list({ template: "case_escalation" });
    expect(tier1Email).toHaveLength(1);
    expect(tier1Email[0]).toMatchObject({
      to: "caseworker@example.gov.uk",
      subject: `Case ${caseRecord.reference} escalation: Tier 1`,
    });
    expect(tier1Email[0]?.text).toContain("Tier 1 escalation: SLA breached.");
    expect(tier1Email[0]?.text).toContain("Queue: escalation-team");
    expect(tier1Email[0]?.metadata).toMatchObject({ escalationStepId: "tier1", priority: "high" });
    expect(await host.processEmailOutboxOnce()).toBe(1);
    expect(sent.at(-1)).toMatchObject({ to: ["caseworker@example.gov.uk"], subject: `Case ${caseRecord.reference} escalation: Tier 1` });

    // Tier 2 at 13:00: urgent priority, new queue/assignee and explicit email override.
    now = new Date("2026-12-24T13:05:00.000Z");
    expect(await host.processCaseSlaOnce()).toBe(1);
    expect(await host.processCaseSlaOnce()).toBe(0);
    current = host.cases.getCaseDetail(caseRecord.id)!;
    expect(current.case).toMatchObject({
      priority: "urgent",
      queue: "duty-managers",
      assignedTo: "manager@example.gov.uk",
      escalationNote: "Tier 2 escalation: duty manager required.",
    });
    expect(current.escalations.map((entry) => entry.stepId)).toEqual(["reminder", "tier1", "tier2"]);
    const allEmails = host.emailOutbox.list({ template: "case_escalation" });
    const tier2Email = allEmails.find((item) => item.to === "duty@example.gov.uk");
    expect(tier2Email).toMatchObject({
      subject: `Case ${caseRecord.reference} escalation: Tier 2`,
      metadata: { escalationStepId: "tier2", priority: "urgent", queue: "duty-managers" },
    });
    expect(await host.processEmailOutboxOnce()).toBe(1);
    expect(sent.at(-1)).toMatchObject({ to: ["duty@example.gov.uk"], subject: `Case ${caseRecord.reference} escalation: Tier 2` });

    const events = current.events.filter((event) => event.type === "escalation");
    expect(events.map((event) => event.metadata?.escalationStepId)).toEqual(["reminder", "tier1", "tier2"]);
    expect(events[2]?.metadata).toMatchObject({
      dueOffsetMinutes: 60,
      previousPriority: "high",
      priority: "urgent",
      previousQueue: "escalation-team",
      queue: "duty-managers",
      previousAssignedTo: "caseworker@example.gov.uk",
      assignedTo: "manager@example.gov.uk",
    });

    // Escalation state persists across a restart and does not re-fire.
    await host.close();
    hosts.splice(hosts.indexOf(host), 1);
    host = createHost();
    hosts.push(host);
    now = new Date("2026-12-24T14:00:00.000Z");
    expect(host.cases.listEscalations(caseRecord.id).map((entry) => entry.stepId)).toEqual(["reminder", "tier1", "tier2"]);
    expect(await host.processCaseSlaOnce()).toBe(0);
    expect(host.cases.getCaseDetail(caseRecord.id)!.events.filter((event) => event.type === "escalation")).toHaveLength(3);

    // Changing the SLA clears applied escalation state so a new SLA is tracked from step one.
    const rescheduled = host.cases.applyStaffUpdate(
      caseRecord.id,
      { slaDueAt: "2026-12-24T15:00:00.000Z" },
      { id: "admin" },
      now.toISOString(),
    );
    expect(rescheduled?.case.slaDueAt).toBe("2026-12-24T15:00:00.000Z");
    expect(rescheduled?.case.escalatedAt).toBeUndefined();
    expect(rescheduled?.escalations).toEqual([]);
    // At 14:00 the new reminder offset (-60 minutes from 15:00) is due immediately; tier 1 is not due until 15:00.
    expect(await host.processCaseSlaOnce()).toBe(1);
    expect(host.cases.listEscalations(caseRecord.id).map((entry) => entry.stepId)).toEqual(["reminder"]);
    now = new Date("2026-12-24T15:00:01.000Z");
    expect(await host.processCaseSlaOnce()).toBe(1);
    expect(host.cases.listEscalations(caseRecord.id).map((entry) => entry.stepId)).toEqual(["reminder", "tier1"]);
  }, 30_000);
});
