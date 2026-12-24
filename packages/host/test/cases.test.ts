import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FormDefinition } from "@crownforms/core";
import {
  createCrownFormsHost,
  type CrownFormsHost,
  type CaseDetail,
  type PublicCaseView,
} from "../src";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-cases-"));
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
    body: JSON.stringify({ displayName: "Case Admin" }),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

function caseForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "case-application",
    name: "case-application",
    title: "Case application",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [
          { key: "fullName", type: "text", label: "Full name", required: true },
          { key: "email", type: "email", label: "Email address", required: true },
          { key: "reason", type: "textarea", label: "Reason" },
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

async function submitCase(
  host: CrownFormsHost,
  input: { name: string; email: string; idem: string },
): Promise<{ caseReference: string; reference: string; sessionId: string }> {
  const principal = { id: `anon-${input.idem}` };
  const created = await host.service.createSession("case-application", principal);
  const sessionId = created.view.sessionId;
  let revision = created.view.revision;
  revision = (
    await host.service.applyInputs(sessionId, principal, revision, {
      fullName: input.name,
      email: input.email,
      reason: "Test application",
    })
  ).session.revision;
  revision = (await host.service.navigate(sessionId, principal, revision, "next")).session.revision;
  const submitted = await host.service.submit(sessionId, principal, revision, input.idem);
  expect(submitted.ok).toBe(true);
  const confirmation = submitted.session.confirmation!;
  expect(confirmation.caseReference).toMatch(/^CASE-[A-Z2-9]{8}$/);
  expect(confirmation.caseStatus).toBe("received");
  expect(confirmation.caseStatusUrl).toBe("/case-status");
  return {
    caseReference: String(confirmation.caseReference),
    reference: confirmation.reference,
    sessionId,
  };
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    await host.close().catch(() => undefined);
  }
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("cases, tasks and public case-status portal", () => {
  it("creates a case on submission and exposes verified public status, staff updates and tasks", async () => {
    const directory = tempDirectory();
    let now = new Date("2026-12-24T10:00:00.000Z");
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      onAction: async () => undefined,
      service: { now: () => now },
    });
    hosts.push(host);
    host.auth.addGrant({
      scopeType: "global",
      scopeId: "global",
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    });
    await host.publishForm(caseForm(), { version: "v1" });
    const first = await submitCase(host, {
      name: "Ada Applicant",
      email: "Applicant@Example.gov.uk",
      idem: "case-idem-1",
    });
    now = new Date("2026-12-24T10:05:00.000Z");
    const second = await submitCase(host, {
      name: "Grace Other",
      email: "other@example.gov.uk",
      idem: "case-idem-2",
    });
    expect(host.cases.listCases({ formId: "case-application" }).total).toBe(2);
    // Case creation is idempotent per session, so replaying the stored confirmation does not duplicate it.
    const stored = await host.service.getSession(first.sessionId, { id: "anon-case-idem-1" });
    expect(stored.view.confirmation?.caseReference).toBe(first.caseReference);
    expect(host.cases.getCaseBySessionId(first.sessionId)?.contactEmail).toBe("applicant@example.gov.uk");

    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);

    const page = await fetch(`${baseUrl}/case-status`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(await page.text()).toContain('"page":"case-status"');

    // Public portal requires both the reference and matching email; failures are generic.
    const noAuthAdmin = await fetch(`${baseUrl}/admin/api/cases`);
    expect(noAuthAdmin.status).toBe(401);
    const invalidEmail = await jsonRequest(baseUrl, "/case-status", {
      method: "POST",
      body: { reference: first.caseReference, email: "not-an-email" },
    });
    expect(invalidEmail.response.status).toBe(400);
    const wrongEmail = await jsonRequest(baseUrl, "/case-status", {
      method: "POST",
      body: { reference: first.caseReference, email: "wrong@example.gov.uk" },
    });
    expect(wrongEmail.response.status).toBe(404);
    expect(wrongEmail.body.error.code).toBe("case_not_found");
    const wrongReference = await jsonRequest(baseUrl, "/case-status", {
      method: "POST",
      body: { reference: "CASE-NOTREAL1", email: "applicant@example.gov.uk" },
    });
    expect(wrongReference.response.status).toBe(404);
    expect(JSON.stringify(wrongReference.body)).not.toContain("applicant@example.gov.uk");

    const publicLookup = await jsonRequest(baseUrl, "/case-status", {
      method: "POST",
      body: { reference: first.caseReference.toLowerCase(), email: " APPLICANT@example.gov.uk " },
    });
    expect(publicLookup.response.status).toBe(200);
    const publicView = publicLookup.body.case as PublicCaseView;
    expect(publicView).toMatchObject({
      reference: first.caseReference,
      status: "received",
      statusLabel: "Received",
      formTitle: "Case application",
    });
    expect(publicView.timeline).toHaveLength(1);
    expect(publicView.timeline[0]).toMatchObject({ type: "created", message: "Case received", toStatus: "received" });
    expect(JSON.stringify(publicView)).not.toContain("applicant@example.gov.uk");
    // The /v1 alias works as well.
    expect(
      (
        await jsonRequest(baseUrl, "/v1/case-status", {
          method: "POST",
          body: { reference: first.caseReference, email: "applicant@example.gov.uk" },
        })
      ).response.status,
    ).toBe(200);

    // Staff list/detail APIs require submissions.read and return labelled cases.
    const list = await jsonRequest(baseUrl, "/admin/api/cases?status=received&limit=10", { cookie });
    expect(list.response.status).toBe(200);
    expect(list.body.total).toBe(2);
    const listed = (list.body.items as Array<Record<string, any>>).find(
      (item) => item.reference === first.caseReference,
    )!;
    expect(listed).toMatchObject({ statusLabel: "Received", formId: "case-application", sessionId: first.sessionId });
    const detail = await jsonRequest(baseUrl, `/admin/api/cases/${encodeURIComponent(listed.id)}`, { cookie });
    expect(detail.response.status).toBe(200);
    expect((detail.body as CaseDetail).events).toHaveLength(1);
    expect((detail.body as CaseDetail).tasks).toEqual([]);

    // Staff update publishes a status event and records an internal note.
    now = new Date("2026-12-24T11:00:00.000Z");
    const update = await jsonRequest(baseUrl, `/admin/api/cases/${encodeURIComponent(listed.id)}`, {
      method: "PATCH",
      cookie,
      body: {
        status: "in_progress",
        publicMessage: "We are reviewing your application.",
        internalNote: "Check supporting evidence.",
      },
    });
    expect(update.response.status).toBe(200);
    const updated = update.body as CaseDetail & { case: { statusLabel: string } };
    expect(updated.case).toMatchObject({ status: "in_progress", statusLabel: "In progress", updatedAt: now.toISOString() });
    expect(updated.events.some((event) => event.visibility === "public" && event.message === "We are reviewing your application.")).toBe(true);
    const internal = updated.events.find((event) => event.visibility === "internal")!;
    expect(internal.message).toBe("Check supporting evidence.");

    // Public view reflects the new status/message but never leaks internal notes.
    const afterUpdate = await jsonRequest(baseUrl, "/case-status", {
      method: "POST",
      body: { reference: first.caseReference, email: "applicant@example.gov.uk" },
    });
    const afterView = afterUpdate.body.case as PublicCaseView;
    expect(afterView).toMatchObject({ status: "in_progress", statusLabel: "In progress" });
    expect(afterView.timeline.some((event) => event.message === "We are reviewing your application.")).toBe(true);
    expect(JSON.stringify(afterView)).not.toContain("Check supporting evidence.");

    // Tasks: create, list, complete; public portal gets only aggregate task counts.
    const taskResponse = await jsonRequest(baseUrl, `/admin/api/cases/${encodeURIComponent(listed.id)}/tasks`, {
      method: "POST",
      cookie,
      body: { title: "Review documents", assignedTo: "team@example.gov.uk", dueAt: "2026-12-30" },
    });
    expect(taskResponse.response.status).toBe(201);
    const task = taskResponse.body.task as { id: string; status: string; title: string };
    expect(task).toMatchObject({ title: "Review documents", status: "open" });
    const badTask = await jsonRequest(baseUrl, `/admin/api/cases/${encodeURIComponent(listed.id)}/tasks`, {
      method: "POST",
      cookie,
      body: { title: "" },
    });
    expect(badTask.response.status).toBe(400);
    const completeTask = await jsonRequest(
      baseUrl,
      `/admin/api/cases/${encodeURIComponent(listed.id)}/tasks/${encodeURIComponent(task.id)}`,
      { method: "PATCH", cookie, body: { status: "done" } },
    );
    expect(completeTask.response.status).toBe(200);
    expect(completeTask.body.task).toMatchObject({ status: "done", completedAt: now.toISOString() });
    const afterTasks = await jsonRequest(baseUrl, "/case-status", {
      method: "POST",
      body: { reference: first.caseReference, email: "applicant@example.gov.uk" },
    });
    expect((afterTasks.body.case as PublicCaseView).tasks).toEqual({ total: 1, open: 0, done: 1 });
    expect(JSON.stringify(afterTasks.body)).not.toContain("Review documents");
    expect(JSON.stringify(afterTasks.body)).not.toContain("team@example.gov.uk");

    // Invalid status/task transitions and missing resources fail cleanly.
    const invalidStatus = await jsonRequest(baseUrl, `/admin/api/cases/${encodeURIComponent(listed.id)}`, {
      method: "PATCH",
      cookie,
      body: { status: "not_a_status" },
    });
    expect(invalidStatus.response.status).toBe(400);
    const missingCase = await jsonRequest(baseUrl, "/admin/api/cases/does-not-exist", { cookie });
    expect(missingCase.response.status).toBe(404);
    const missingTask = await jsonRequest(
      baseUrl,
      `/admin/api/cases/${encodeURIComponent(listed.id)}/tasks/does-not-exist`,
      { method: "PATCH", cookie, body: { status: "done" } },
    );
    expect(missingTask.response.status).toBe(404);

    // Closing records closedAt and publishes the final status.
    now = new Date("2026-12-24T12:00:00.000Z");
    const closed = await jsonRequest(baseUrl, `/admin/api/cases/${encodeURIComponent(listed.id)}`, {
      method: "PATCH",
      cookie,
      body: { status: "closed", publicMessage: "Your application has been approved." },
    });
    expect(closed.body.case).toMatchObject({ status: "closed", closedAt: now.toISOString() });

    // The second case is untouched by updates to the first.
    const secondLookup = await jsonRequest(baseUrl, "/case-status", {
      method: "POST",
      body: { reference: second.caseReference, email: "other@example.gov.uk" },
    });
    expect((secondLookup.body.case as PublicCaseView).status).toBe("received");

    const audit = await jsonRequest(baseUrl, "/admin/api/audit?limit=100", { cookie });
    const actions = (audit.body.items as Array<{ action: string }>).map((entry) => entry.action);
    expect(actions).toContain("case.status.lookup");
    expect(actions).toContain("cases.update");
    expect(actions).toContain("cases.task.create");
    expect(actions).toContain("cases.task.update");
  }, 30_000);
});
