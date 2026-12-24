import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFormAuthorityClient } from "@crownforms/core";
import { createCrownFormsHost, type CrownFormsHost } from "../src";
import { sampleForm } from "./fixtures";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-resume-"));
  directories.push(directory);
  return directory;
}

function cookiePair(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected a Set-Cookie header.");
  return setCookie.split(";")[0]!;
}

function clientWithCookie(baseUrl: string, cookie: string) {
  const fetchWithCookie: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("cookie", cookie);
    return fetch(input, { ...init, headers });
  };
  return createFormAuthorityClient({ baseUrl, fetch: fetchWithCookie });
}

async function adminLogin(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/admin/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: "Ada Admin" }),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    try {
      await host.close();
    } catch {
      // Ignore cleanup failures after intentional close.
    }
  }
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("save and resume", () => {
  it("creates single-use email magic links that restore the draft across browsers", async () => {
    const directory = tempDirectory();
    let now = new Date("2026-12-24T09:00:00.000Z");
    const onResumeRequest = vi.fn(
      async (_info: {
        formId: string;
        sessionId: string;
        email: string;
        resumeUrl: string;
        expiresAt: string;
        token: string;
      }) => undefined,
    );
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      resume: { ttlMs: 60_000, onResumeRequest },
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
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;

    const home = await fetch(`${baseUrl}/`);
    const cookie = cookiePair(home);
    const anonymousToken = cookie.split("=")[1]!;
    const client = clientWithCookie(baseUrl, cookie);
    const created = await client.createSession("benefits");
    const sessionId = created.view.sessionId;
    const saved = await client.applyInputs(sessionId, created.view.revision, { name: "Ada Lovelace" });
    expect(saved.view.values.name).toBe("Ada Lovelace");

    // Another visitor cannot request a link for someone else's draft.
    const otherCookie = cookiePair(await fetch(`${baseUrl}/`));
    const forbidden = await fetch(`${baseUrl}/resume/request`, {
      method: "POST",
      headers: { cookie: otherCookie, "content-type": "application/json" },
      body: JSON.stringify({ sessionId, email: "attacker@example.gov.uk" }),
    });
    expect(forbidden.status).toBe(403);

    const requestLink = async () => {
      const response = await fetch(`${baseUrl}/resume/request`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ formId: "benefits", sessionId, email: "Ada@Example.gov.uk" }),
      });
      expect(response.status).toBe(200);
      return (await response.json()) as { ok: boolean; resumeUrl: string; expiresAt: string; delivered: boolean };
    };

    const first = await requestLink();
    expect(first.ok).toBe(true);
    expect(first.resumeUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/resume\/[A-Za-z0-9_-]+$/);
    expect(first.delivered).toBe(true);
    expect(onResumeRequest).toHaveBeenCalledTimes(1);
    expect(onResumeRequest.mock.calls[0]?.[0]).toMatchObject({
      formId: "benefits",
      sessionId,
      email: "ada@example.gov.uk",
      resumeUrl: first.resumeUrl,
    });
    // Only a hash of the token is stored, never the plaintext token.
    const stored = host.resumeTokens.listForSession(sessionId);
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored[0])).not.toContain(first.resumeUrl.split("/resume/")[1]!);

    // Open the resume link in a fresh browser (no cookie): restores the anonymous principal.
    const opened = await fetch(first.resumeUrl, { redirect: "manual" });
    expect(opened.status).toBe(302);
    const restoredCookie = cookiePair(opened);
    expect(restoredCookie).toBe(cookie);
    expect(opened.headers.get("location")).toBe(`/forms/benefits?session=${encodeURIComponent(sessionId)}`);
    const resumedClient = clientWithCookie(baseUrl, restoredCookie);
    const resumed = await resumedClient.getSession(sessionId);
    expect(resumed.view.values.name).toBe("Ada Lovelace");
    expect(resumed.view.sessionId).toBe(sessionId);

    // Single-use: reopening the link fails, and a new link can be issued while still a draft.
    expect((await fetch(first.resumeUrl, { redirect: "manual" })).status).toBe(410);

    const second = await requestLink();
    // Expired tokens are rejected (clock advanced beyond the 60s TTL).
    now = new Date("2026-12-24T09:02:00.000Z");
    expect((await fetch(second.resumeUrl, { redirect: "manual" })).status).toBe(410);
    const audit = host.audit?.list({ limit: 50 }) ?? [];
    expect(audit.some((entry) => entry.action === "resume.request")).toBe(true);
    expect(audit.some((entry) => entry.action === "resume.consume")).toBe(true);
    expect(audit.some((entry) => entry.action === "resume.consume_failed")).toBe(true);
    void anonymousToken;
  });

  it("lets staff with submission permission generate an attributed resume link for a draft", async () => {
    const directory = tempDirectory();
    let now = new Date("2026-12-24T10:00:00.000Z");
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      service: { now: () => now },
      onAction: async () => undefined,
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

    const cookie = cookiePair(await fetch(`${baseUrl}/`));
    const client = clientWithCookie(baseUrl, cookie);
    const created = await client.createSession("benefits");
    const sessionId = created.view.sessionId;

    const adminCookie = await adminLogin(baseUrl);
    const missingEmail = await fetch(`${baseUrl}/admin/api/sessions/${sessionId}/resume-link`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(missingEmail.status).toBe(400);

    const linkResponse = await fetch(`${baseUrl}/admin/api/sessions/${sessionId}/resume-link`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@example.gov.uk" }),
    });
    expect(linkResponse.status).toBe(201);
    const link = (await linkResponse.json()) as {
      resumeUrl: string;
      attribution: string;
      sessionId: string;
      expiresAt: string;
    };
    expect(link.sessionId).toBe(sessionId);
    expect(link.resumeUrl).toMatch(/^\/resume\/[A-Za-z0-9_-]+$/);
    expect(link.attribution).toBeTruthy();

    const audit = await fetch(`${baseUrl}/admin/api/audit?action=sessions.resume_link`, {
      headers: { cookie: adminCookie },
    });
    const auditBody = (await audit.json()) as { items: Array<{ action: string; target?: string; metadata: Record<string, unknown> }> };
    expect(auditBody.items[0]).toMatchObject({ action: "sessions.resume_link", target: sessionId });
    expect(auditBody.items[0]?.metadata.staffAssisted).toBe(true);

    const opened = await fetch(`${baseUrl}${link.resumeUrl}`, { redirect: "manual" });
    expect(opened.status).toBe(302);
    expect(opened.headers.get("location")).toBe(`/forms/benefits?session=${encodeURIComponent(sessionId)}`);
    expect(cookiePair(opened)).toBe(cookie);

    // Submitted sessions cannot be resumed.
    let revision = created.view.revision;
    revision = (await client.applyInputs(sessionId, revision, { name: "Ada" })).view.revision;
    revision = (await client.navigate(sessionId, revision, "next")).view.revision;
    revision = (await client.applyInputs(sessionId, revision, { agree: true })).view.revision;
    revision = (await client.navigate(sessionId, revision, "next")).view.revision;
    const submittedResponse = await client.submit(sessionId, revision, "idem-1");
    expect(submittedResponse.view.phase).toBe("success");
    const submitted = await fetch(`${baseUrl}/admin/api/sessions/${sessionId}/resume-link`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@example.gov.uk" }),
    });
    expect([409, 400]).toContain(submitted.status);
  });
});
