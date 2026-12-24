import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FormDefinition } from "@crownforms/core";
import {
  createCrownFormsHost,
  type CrownFormsHost,
  type EmailOutboxRecord,
} from "../src";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];
const servers: net.Server[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-email-outbox-"));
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
    body: JSON.stringify({ displayName: "Email Admin" }),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

function emailForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "email-notifications",
    name: "email-notifications",
    title: "Email notifications form",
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

async function startLocalSmtp(): Promise<{
  port: number;
  messages: string[];
  recipients: string[];
}> {
  const messages: string[] = [];
  const recipients: string[] = [];
  const server = net.createServer((socket) => {
    socket.write("220 localhost ESMTP\r\n");
    let buffer = "";
    let inData = false;
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        if (inData) {
          const terminator = buffer.indexOf("\r\n.\r\n");
          if (terminator < 0) return;
          messages.push(buffer.slice(0, terminator));
          buffer = buffer.slice(terminator + 5);
          inData = false;
          socket.write("250 2.0.0 queued\r\n");
          continue;
        }
        const newline = buffer.indexOf("\r\n");
        if (newline < 0) return;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 2);
        if (line.startsWith("EHLO")) socket.write("250-localhost\r\n250 AUTH PLAIN\r\n");
        else if (line.startsWith("AUTH PLAIN")) socket.write("235 2.7.0 ok\r\n");
        else if (line.startsWith("MAIL FROM")) socket.write("250 2.1.0 ok\r\n");
        else if (line.startsWith("RCPT TO")) {
          recipients.push(line);
          socket.write("250 2.1.5 ok\r\n");
        } else if (line === "DATA") {
          inData = true;
          socket.write("354 end with dot\r\n");
        } else if (line.startsWith("QUIT")) {
          socket.write("221 2.0.0 bye\r\n");
          socket.end();
        } else socket.write("250 ok\r\n");
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { port, messages, recipients };
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    await host.close().catch(() => undefined);
  }
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("automatic SMTP email outbox", () => {
  it("delivers resume links and case received/update notifications through an SMTP action connector", async () => {
    const directory = tempDirectory();
    const smtp = await startLocalSmtp();
    let now = new Date("2026-12-24T10:00:00.000Z");
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      onAction: async () => undefined,
      service: { now: () => now },
      webhooks: { autoStart: false },
      scheduledExports: { autoStart: false, directory: path.join(directory, "exports") },
      email: {
        connector: "local-email",
        baseUrl: "https://forms.example.test",
        autoStart: false,
        maxAttempts: 2,
        baseDelayMs: 1000,
      },
    });
    hosts.push(host);
    host.resources.saveActionConnector(
      {
        id: "local-email",
        name: "Local SMTP",
        type: "email",
        aliases: ["smtp-local"],
        enabled: true,
        config: {
          host: "127.0.0.1",
          port: smtp.port,
          from: "forms@example.gov.uk",
          replyTo: "support@example.gov.uk",
        },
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
    await host.publishForm(emailForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;

    // Resume request queues an SMTP email when no custom resume hook is configured.
    const home = await fetch(`${baseUrl}/`);
    const anonCookie = cookiePair(home);
    const created = await fetch(`${baseUrl}/v1/forms/email-notifications/sessions`, {
      method: "POST",
      headers: { cookie: anonCookie, "content-type": "application/json" },
      body: "{}",
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { view: { sessionId: string } };
    const sessionId = createdBody.view.sessionId;
    const resumeRequest = await fetch(`${baseUrl}/resume/request`, {
      method: "POST",
      headers: { cookie: anonCookie, "content-type": "application/json" },
      body: JSON.stringify({ formId: "email-notifications", sessionId, email: "Applicant@Example.gov.uk" }),
    });
    expect(resumeRequest.status).toBe(200);
    const resumeBody = (await resumeRequest.json()) as {
      delivered: boolean;
      resumeUrl: string;
      expiresAt: string;
    };
    expect(resumeBody.delivered).toBe(true);
    const resumeEmails = host.emailOutbox.list({ template: "resume_link" });
    expect(resumeEmails).toHaveLength(1);
    expect(resumeEmails[0]).toMatchObject({
      to: "applicant@example.gov.uk",
      connectorRef: "local-email",
      status: "pending",
      subject: "Resume your Email notifications form application",
    });
    expect(resumeEmails[0]?.text).toContain(resumeBody.resumeUrl);
    expect(await host.processEmailOutboxOnce()).toBe(1);
    expect(host.emailOutbox.get(resumeEmails[0]!.id)?.status).toBe("delivered");
    expect(smtp.recipients.some((line) => line.includes("RCPT TO:<applicant@example.gov.uk>"))).toBe(true);
    expect(smtp.messages.some((message) => message.includes(resumeBody.resumeUrl))).toBe(true);

    // Submit a case: case_received is queued and includes the public portal link.
    const principal = { id: "anon-email" };
    const serviceSession = await host.service.createSession("email-notifications", principal);
    let revision = serviceSession.view.revision;
    revision = (
      await host.service.applyInputs(serviceSession.view.sessionId, principal, revision, {
        name: "Ada Applicant",
        email: "case.applicant@example.gov.uk",
      })
    ).session.revision;
    revision = (await host.service.navigate(serviceSession.view.sessionId, principal, revision, "next")).session.revision;
    const submitted = await host.service.submit(
      serviceSession.view.sessionId,
      principal,
      revision,
      "email-case-1",
    );
    expect(submitted.ok).toBe(true);
    const caseReference = String(submitted.session.confirmation?.caseReference);
    const caseEmails = host.emailOutbox.list({ template: "case_received" });
    expect(caseEmails).toHaveLength(1);
    expect(caseEmails[0]).toMatchObject({
      to: "case.applicant@example.gov.uk",
      subject: `Case received: ${caseReference}`,
      status: "pending",
    });
    expect(caseEmails[0]?.text).toContain(`https://forms.example.test/case-status`);
    expect(caseEmails[0]?.text).toContain(caseReference);
    now = new Date("2026-12-24T10:01:00.000Z");
    expect(await host.processEmailOutboxOnce()).toBe(1);
    expect(smtp.messages.some((message) => message.includes(caseReference))).toBe(true);

    // Staff status/public message update queues a case_update email; internal-only note does not.
    const adminCookie = await adminLogin(baseUrl);
    const caseRecord = host.cases.getCaseBySessionId(serviceSession.view.sessionId)!;
    const update = await jsonRequest(baseUrl, `/admin/api/cases/${encodeURIComponent(caseRecord.id)}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { status: "in_progress", publicMessage: "We are reviewing your application." },
    });
    expect(update.response.status).toBe(200);
    const updateEmails = host.emailOutbox.list({ template: "case_update" });
    expect(updateEmails).toHaveLength(1);
    expect(updateEmails[0]).toMatchObject({
      to: "case.applicant@example.gov.uk",
      subject: `Case ${caseReference} update: In progress`,
    });
    expect(updateEmails[0]?.text).toContain("We are reviewing your application.");
    expect(updateEmails[0]?.text).toContain("https://forms.example.test/case-status");
    expect(updateEmails[0]?.html).toContain('href="https://forms.example.test/case-status"');
    now = new Date("2026-12-24T10:02:00.000Z");
    expect(await host.processEmailOutboxOnce()).toBe(1);
    expect(smtp.messages.some((message) => message.includes("We are reviewing your application."))).toBe(true);

    const internalOnly = await jsonRequest(baseUrl, `/admin/api/cases/${encodeURIComponent(caseRecord.id)}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { internalNote: "Internal only audit note" },
    });
    expect(internalOnly.response.status).toBe(200);
    expect(host.emailOutbox.list({ template: "case_update" })).toHaveLength(1);
    expect(smtp.messages.some((message) => message.includes("Internal only audit note"))).toBe(false);
  }, 30_000);

  it("retries failed SMTP deliveries with backoff, marks exhaustion failed and exposes admin outbox/retry APIs", async () => {
    const directory = tempDirectory();
    let now = new Date("2026-12-24T10:00:00.000Z");
    const sent: Array<{ to: string[]; subject: string; text?: string; replyTo?: string }> = [];
    let failRetryOnce = true;
    let failPermanent = true;
    const customSend = async (message: { to: string[]; subject: string; text?: string; replyTo?: string }) => {
      sent.push(message);
      if (message.to.includes("retry@example.gov.uk") && failRetryOnce) {
        failRetryOnce = false;
        throw new Error("SMTP 421 temporary failure");
      }
      if (message.to.includes("failed@example.gov.uk") && failPermanent) {
        throw new Error("SMTP 550 mailbox unavailable");
      }
    };
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      service: { now: () => now },
      webhooks: { autoStart: false },
      scheduledExports: { autoStart: false, directory: path.join(directory, "exports") },
      email: {
        connector: "smtp-test",
        autoStart: false,
        maxAttempts: 2,
        baseDelayMs: 1000,
        maxDelayMs: 5000,
        sendMail: customSend,
      },
    });
    hosts.push(host);
    host.resources.saveActionConnector(
      {
        id: "smtp-test",
        name: "Test SMTP",
        type: "email",
        aliases: [],
        enabled: true,
        config: { host: "smtp.example.test", port: 2525, from: "forms@example.gov.uk" },
      },
      now.toISOString(),
    );

    const retryRecord = host.emailOutbox.enqueue(
      {
        template: "resume_link",
        to: "retry@example.gov.uk",
        subject: "Resume your application",
        text: "Resume link: https://forms.example.test/resume/token-1",
      },
      now.toISOString(),
    );
    const failedRecord = host.emailOutbox.enqueue(
      {
        template: "case_update",
        to: "failed@example.gov.uk",
        subject: "Case update",
        text: "Case update body",
        dedupeKey: "dedupe-test",
      },
      now.toISOString(),
    );
    // Dedupe keys return the existing queued record.
    expect(
      host.emailOutbox.enqueue(
        { template: "case_update", to: "failed@example.gov.uk", subject: "Ignored", text: "Ignored", dedupeKey: "dedupe-test" },
        now.toISOString(),
      ).id,
    ).toBe(failedRecord.id);

    expect(await host.processEmailOutboxOnce()).toBe(2);
    expect(host.emailOutbox.get(retryRecord.id)).toMatchObject({
      status: "pending",
      attempts: 1,
      lastError: "SMTP 421 temporary failure",
    });
    expect(host.emailOutbox.get(failedRecord.id)).toMatchObject({
      status: "pending",
      attempts: 1,
      lastError: "SMTP 550 mailbox unavailable",
    });

    now = new Date("2026-12-24T10:00:01.000Z");
    expect(await host.processEmailOutboxOnce()).toBe(2);
    expect(host.emailOutbox.get(retryRecord.id)).toMatchObject({ status: "delivered", attempts: 2 });
    expect(host.emailOutbox.get(failedRecord.id)).toMatchObject({
      status: "failed",
      attempts: 2,
      lastError: "SMTP 550 mailbox unavailable",
    });
    expect(sent.find((item) => item.to.includes("retry@example.gov.uk"))).toMatchObject({
      subject: "Resume your application",
      replyTo: undefined,
    });

    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    expect((await fetch(`${baseUrl}/admin/api/email/outbox`)).status).toBe(401);
    const cookie = await adminLogin(baseUrl);
    const list = await jsonRequest(baseUrl, "/admin/api/email/outbox?limit=10", { cookie });
    expect(list.response.status).toBe(200);
    const items = list.body.items as Array<Record<string, any>>;
    expect(items).toHaveLength(2);
    expect(JSON.stringify(list.body)).not.toContain("Resume link: https://forms.example.test/resume/token-1");
    expect(JSON.stringify(list.body)).not.toContain("Case update body");
    const failedList = await jsonRequest(baseUrl, "/admin/api/email/outbox?status=failed", { cookie });
    expect(failedList.body.items).toHaveLength(1);
    expect(failedList.body.items[0]).toMatchObject({
      id: failedRecord.id,
      template: "case_update",
      status: "failed",
      attempts: 2,
      lastError: "SMTP 550 mailbox unavailable",
    });
    const invalidStatus = await jsonRequest(baseUrl, "/admin/api/email/outbox?status=bogus", { cookie });
    expect(invalidStatus.response.status).toBe(400);

    const retryResponse = await jsonRequest(
      baseUrl,
      `/admin/api/email/outbox/${encodeURIComponent(failedRecord.id)}/retry`,
      { method: "POST", cookie },
    );
    expect(retryResponse.response.status).toBe(200);
    expect(retryResponse.body.email).toMatchObject({ id: failedRecord.id, status: "pending", attempts: 0 });
    const notRetryable = await jsonRequest(
      baseUrl,
      `/admin/api/email/outbox/${encodeURIComponent(retryRecord.id)}/retry`,
      { method: "POST", cookie },
    );
    expect(notRetryable.response.status).toBe(409);
    expect((await jsonRequest(baseUrl, "/admin/api/email/outbox/missing/retry", { method: "POST", cookie })).response.status).toBe(404);

    failPermanent = false;
    expect(await host.processEmailOutboxOnce()).toBe(1);
    expect(host.emailOutbox.get(failedRecord.id)?.status).toBe("delivered");

    const audit = await jsonRequest(baseUrl, "/admin/api/audit?limit=100", { cookie });
    const actions = (audit.body.items as Array<{ action: string }>).map((item) => item.action);
    expect(actions).toContain("email.delivery.failed");
    expect(actions).toContain("email.outbox.retry");
  }, 30_000);
});
