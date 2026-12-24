import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { convertToForm, getCaseAutomationConfig, type FormDefinition } from "@crownforms/core";
import { createCrownFormsHost, type CrownFormsHost } from "../src";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.resolve(TEST_DIR, "../../../corpus/vendor/service-designer/process-case.json");
const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-process-case-"));
  directories.push(directory);
  return directory;
}

function processForm(): FormDefinition {
  const doc = JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8")) as unknown;
  return convertToForm(doc).form;
}

async function submitProcessForm(
  host: CrownFormsHost,
  principal: { id: string },
  idem: string,
): Promise<{ sessionId: string; result: Awaited<ReturnType<CrownFormsHost["service"]["submit"]>> }> {
  const created = await host.service.createSession("AF_Process_blue_badge_0001", principal);
  const sessionId = created.view.sessionId;
  let revision = created.view.revision;
  let response = await host.service.applyInputs(sessionId, principal, revision, {
    FullName: "Ada Lovelace",
    Email: "ada@example.gov.uk",
    NeedsAssistance: "No",
  });
  expect(response.ok).toBe(true);
  revision = response.session.revision;
  let nav = await host.service.navigate(sessionId, principal, revision, "next");
  expect(nav.ok).toBe(true);
  expect(nav.view.sectionId).toBe("AF_Stage_evidence_evidence");
  revision = nav.session.revision;
  nav = await host.service.navigate(sessionId, principal, revision, "next");
  expect(nav.ok).toBe(true);
  expect(nav.view.phase).toBe("check");
  revision = nav.session.revision;
  response = await host.service.submit(sessionId, principal, revision, idem);
  expect(response.ok).toBe(true);
  return { sessionId, result: response };
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    await host.close().catch(() => undefined);
  }
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("Service Designer process case automation in the default host", () => {
  it("applies form-level case settings, initial tasks and per-form escalation steps to the host case store", async () => {
    let now = new Date("2026-12-24T10:00:00.000Z");
    const host = createCrownFormsHost({
      databasePath: path.join(tempDirectory(), "host.sqlite"),
      outbox: false,
      retention: false,
      onAction: async () => undefined,
      service: { now: () => now },
      webhooks: { autoStart: false },
      scheduledExports: { autoStart: false, directory: path.join(tempDirectory(), "exports") },
      caseAutomation: {
        autoStart: false,
        escalationEmail: "ops@example.gov.uk",
        escalationSteps: [{ id: "global-only", dueOffsetMinutes: 0, priority: "urgent" }],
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
    const form = processForm();
    const config = getCaseAutomationConfig(form)!;
    expect(config.escalationSteps).toHaveLength(4);
    await host.publishForm(form, { version: "v1" });

    const principal = { id: "anon-process-1" };
    const { sessionId, result } = await submitProcessForm(host, principal, "process-submit-1");
    expect(result.view.confirmation?.caseReference).toMatch(/^CASE-/);
    expect(result.session.payload?.flow?.path).toEqual([
      "stage-AF_Stage_intake",
      "stage-AF_Stage_evidence",
      "stage-AF_Stage_check",
      "stage-AF_Stage_review",
      "stage-AF_Stage_timer",
      "stage-AF_Stage_integration",
      "stage-AF_Stage_done",
    ]);

    const record = host.cases.getCaseBySessionId(sessionId)!;
    expect(record).toMatchObject({
      formId: "AF_Process_blue_badge_0001",
      formVersion: "v1",
      queue: "blue-badge-team",
      priority: "normal",
      slaDueAt: "2026-12-26T10:00:00.000Z",
      status: "received",
    });
    let detail = host.cases.getCaseDetail(record.id)!;
    expect(detail.tasks.map((task) => `${task.title}|${task.assignedTo}|${task.dueAt}`).sort()).toEqual(
      [
        "Check eligibility evidence|benefits@example.gov.uk|2026-12-25T10:00:00.000Z",
        "Review case|blue-badge-team@example.gov.uk|2026-12-25T10:00:00.000Z",
        "Send decision letter|benefits@example.gov.uk|2026-12-26T12:00:00.000Z",
      ].sort(),
    );
    const assignedEvent = detail.events.find((event) => event.type === "assignment");
    expect(assignedEvent).toMatchObject({
      visibility: "internal",
      actorRole: "system",
      message: expect.stringContaining("Case automation applied"),
      metadata: expect.objectContaining({
        source: "caseAutomation",
        sourceProcessId: "AF-Process-blue-badge-0001",
        caseType: "BlueBadge",
        queue: "blue-badge-team",
        priority: "normal",
        slaDueAt: "2026-12-26T10:00:00.000Z",
      }),
    });

    // Re-applying the automation (or idempotent submission replay) does not duplicate tasks.
    host.cases.applyCaseAutomation(record.id, config, { id: "system" }, now.toISOString());
    detail = host.cases.getCaseDetail(record.id)!;
    expect(detail.tasks).toHaveLength(3);
    expect(detail.events.filter((event) => event.type === "assignment")).toHaveLength(1);

    // Before the first per-form escalation (-24h from SLA due): nothing fires, and the global policy is not used.
    expect(await host.processCaseSlaOnce()).toBe(0);
    expect(detail.escalations).toEqual([]);

    // Chase timer at 2026-12-25T10:00Z (computed from afterCreatedMinutes 1440 - slaMinutes 2880 = -1440).
    now = new Date("2026-12-25T10:00:30.000Z");
    expect(await host.processCaseSlaOnce()).toBe(1);
    expect(await host.processCaseSlaOnce()).toBe(0);
    detail = host.cases.getCaseDetail(record.id)!;
    expect(detail.escalations.map((entry) => entry.stepId)).toEqual(["chase-timer"]);
    expect(detail.tasks.map((task) => task.title)).toContain("Chase applicant for evidence");
    expect(detail.escalations.some((entry) => entry.stepId === "global-only")).toBe(false);

    // Reminder 60 minutes before the SLA due time; creates the reminder task.
    now = new Date("2026-12-26T09:05:00.000Z");
    expect(await host.processCaseSlaOnce()).toBe(1);
    detail = host.cases.getCaseDetail(record.id)!;
    expect(detail.escalations.map((entry) => entry.stepId)).toEqual(["chase-timer", "reminder"]);
    expect(detail.tasks.find((task) => task.title === "Review case before deadline")).toMatchObject({
      assignedTo: "blue-badge-team@example.gov.uk",
      status: "open",
    });
    expect(detail.case.priority).toBe("normal");

    // SLA breach at the due time: escalates priority/queue and creates a follow-up task due in 120 minutes.
    now = new Date("2026-12-26T10:00:30.000Z");
    expect(await host.processCaseSlaOnce()).toBe(1);
    detail = host.cases.getCaseDetail(record.id)!;
    expect(detail.escalations.map((entry) => entry.stepId)).toEqual(["chase-timer", "reminder", "breach"]);
    expect(detail.case).toMatchObject({
      priority: "urgent",
      queue: "escalations-team",
      escalationNote: "SLA expired; escalate to the duty officer.",
    });
    expect(detail.tasks.find((task) => task.title === "Escalated review")).toMatchObject({
      assignedTo: "duty-officer@example.gov.uk",
      dueAt: "2026-12-26T12:00:30.000Z",
    });

    // Overdue decision-letter task at SLA due + 24h; priority raising never lowers urgent.
    now = new Date("2026-12-27T10:00:30.000Z");
    expect(await host.processCaseSlaOnce()).toBe(1);
    expect(await host.processCaseSlaOnce()).toBe(0);
    detail = host.cases.getCaseDetail(record.id)!;
    expect(detail.escalations.map((entry) => entry.stepId)).toEqual([
      "chase-timer",
      "reminder",
      "breach",
      "letter-overdue",
    ]);
    expect(detail.case.priority).toBe("urgent");
    expect(detail.tasks.find((task) => task.title === "Chase decision letter")).toMatchObject({
      assignedTo: "team-leader@example.gov.uk",
      status: "open",
    });
    expect(detail.events.filter((event) => event.type === "escalation")).toHaveLength(4);
  });

  it("keeps the global escalation policy for forms without process case automation", async () => {
    let now = new Date("2026-12-24T10:00:00.000Z");
    const host = createCrownFormsHost({
      databasePath: path.join(tempDirectory(), "host.sqlite"),
      outbox: false,
      retention: false,
      onAction: async () => undefined,
      service: { now: () => now },
      webhooks: { autoStart: false },
      scheduledExports: { autoStart: false, directory: path.join(tempDirectory(), "exports") },
      caseAutomation: {
        autoStart: false,
        escalationEmail: "ops@example.gov.uk",
        escalationSteps: [{ id: "global-only", dueOffsetMinutes: 0, priority: "high", note: "Global escalation." }],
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
    const form: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "plain-case",
      name: "plain-case",
      title: "Plain case",
      sections: [{ id: "details", title: "Details", fields: [{ key: "name", type: "text", label: "Name" }] }],
    };
    await host.publishForm(form, { version: "v1" });
    const principal = { id: "anon-plain-1" };
    const created = await host.service.createSession("plain-case", principal);
    const sessionId = created.view.sessionId;
    let revision = created.view.revision;
    revision = (await host.service.applyInputs(sessionId, principal, revision, { name: "Grace" })).session.revision;
    revision = (await host.service.navigate(sessionId, principal, revision, "next")).session.revision;
    const submitted = await host.service.submit(sessionId, principal, revision, "plain-1");
    expect(submitted.ok).toBe(true);
    const record = host.cases.getCaseBySessionId(sessionId)!;
    expect(record.queue).toBeUndefined();
    expect(record.slaDueAt).toBeUndefined();
    // No process policy: the global policy only runs once an SLA due time exists.
    host.cases.applyStaffUpdate(
      record.id,
      { slaDueAt: "2026-12-24T12:00:00.000Z" },
      { id: "admin" },
      now.toISOString(),
    );
    now = new Date("2026-12-24T12:00:30.000Z");
    expect(await host.processCaseSlaOnce()).toBe(1);
    const detail = host.cases.getCaseDetail(record.id)!;
    expect(detail.escalations.map((entry) => entry.stepId)).toEqual(["global-only"]);
    expect(detail.case.priority).toBe("high");
  });
});
