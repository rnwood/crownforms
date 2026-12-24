import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FormDefinition } from "@crownforms/core";
import { createCrownFormsHost, type CrownFormsHost } from "../src";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-pdf-template-"));
  directories.push(directory);
  return directory;
}

function cookiePair(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected a Set-Cookie header.");
  return setCookie.split(";")[0]!;
}

async function adminLogin(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/admin/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: "PDF Admin", globalAdmin: true }),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

function templatedForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "pdf-template-form",
    name: "pdf-template-form",
    title: "Blue Badge template form",
    sections: [
      {
        id: "details",
        title: "Application details",
        fields: [
          { key: "fullName", type: "text", label: "Full name", required: true },
          { key: "email", type: "email", label: "Email", required: true },
          { key: "subscribed", type: "checkbox", label: "Subscribe to updates" },
          { key: "notes", type: "richText", label: "Notes", richText: { editor: "wysiwyg", toolbar: ["bold", "bulletList"] } },
          { key: "location", type: "map", label: "Location" },
          { key: "secret", type: "text", label: "Internal secret" },
        ],
      },
    ],
    metadata: {
      extensions: {
        pdfSummary: {
          title: "{{formTitle}} summary for {{field:fullName}}",
          subtitle: "Reference {{reference}}",
          intro: "Submitted {{submittedAt}}",
          dateFormat: "uk",
          showFormTitle: false,
          excludeFields: ["secret"],
          fields: [
            { key: "fullName", label: "Applicant" },
            { key: "subscribed", label: "Updates", format: "yesno" },
            { key: "location", format: "map" },
            { key: "notes", format: "html" },
            { key: "email" },
          ],
          footer: "CrownForms printable summary ({{year}}) - {{payloadHash}}",
        },
      },
    },
  };
}

async function submitTemplateForm(host: CrownFormsHost): Promise<{ sessionId: string; reference: string }> {
  host.auth.addGrant({
    scopeType: "global",
    scopeId: "global",
    subjectType: "team",
    subjectId: "anonymous",
    permission: "forms.complete",
  });
  await host.publishForm(templatedForm(), { version: "v1" });
  const principal = { id: "anon-pdf-1" };
  const created = await host.service.createSession("pdf-template-form", principal);
  const sessionId = created.view.sessionId;
  let revision = created.view.revision;
  const applied = await host.service.applyInputs(sessionId, principal, revision, {
    fullName: "Ada Lovelace",
    email: "ada@example.gov.uk",
    subscribed: true,
    notes: "<p>Hello <strong>Ada</strong></p><script>window.evil=1</script>",
    location: "53.123456, -2.654321",
    secret: "do-not-print",
  });
  expect(applied.ok).toBe(true);
  revision = applied.session.revision;
  const navigated = await host.service.navigate(sessionId, principal, revision, "next");
  expect(navigated.ok).toBe(true);
  revision = navigated.session.revision;
  const submitted = await host.service.submit(sessionId, principal, revision, "pdf-template-1");
  expect(submitted.ok).toBe(true);
  return { sessionId, reference: String(submitted.session.confirmation?.reference ?? "") };
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    await host.close().catch(() => undefined);
  }
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("printable summary templates in the default host", () => {
  it("renders templated PDF and printable HTML summaries with audit metadata and permission checks", async () => {
    const directory = tempDirectory();
    const now = new Date("2026-12-24T10:00:00.000Z");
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
    const { sessionId, reference } = await submitTemplateForm(host);
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;

    // Unauthenticated summary/PDF routes are rejected.
    expect((await fetch(`${baseUrl}/admin/api/submissions/${sessionId}/pdf`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/admin/api/submissions/${sessionId}/summary`)).status).toBe(401);

    const cookie = await adminLogin(baseUrl);
    const pdfResponse = await fetch(`${baseUrl}/admin/api/submissions/${sessionId}/pdf`, {
      headers: { cookie },
    });
    expect(pdfResponse.status).toBe(200);
    expect(pdfResponse.headers.get("content-type")).toBe("application/pdf");
    expect(pdfResponse.headers.get("content-disposition")).toMatch(/attachment; filename="crownforms-.*\.pdf"/);
    const decoded = new TextDecoder().decode(new Uint8Array(await pdfResponse.arrayBuffer()));
    expect(decoded.startsWith("%PDF-1.4")).toBe(true);
    expect(decoded).toContain("Blue Badge template form summary for Ada Lovelace");
    expect(decoded).toContain(`Reference: ${reference}`);
    expect(decoded).toContain("Submitted: 24/12/2026 10:00 UTC");
    expect(decoded).toContain("Applicant: Ada Lovelace");
    expect(decoded).toContain("Updates: Yes");
    expect(decoded).toContain("Location: 53.123456, -2.654321");
    expect(decoded).toContain("Notes: Hello Ada");
    expect(decoded).toContain("Email: ada@example.gov.uk");
    expect(decoded).toContain("CrownForms printable summary \\(2026\\) -");
    expect(decoded).not.toContain("<strong>");
    expect(decoded).not.toContain("window.evil");
    expect(decoded).not.toContain("Internal secret");
    expect(decoded).not.toContain("do-not-print");

    const htmlResponse = await fetch(`${baseUrl}/admin/api/submissions/${sessionId}/summary`, {
      headers: { cookie },
    });
    expect(htmlResponse.status).toBe(200);
    expect(htmlResponse.headers.get("content-type")).toContain("text/html");
    expect(htmlResponse.headers.get("content-disposition")).toMatch(/inline; filename="crownforms-.*\.html"/);
    const html = await htmlResponse.text();
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("@media print");
    expect(html).toContain("<h1>Blue Badge template form summary for Ada Lovelace</h1>");
    expect(html).toContain("<dt>Applicant</dt><dd>Ada Lovelace</dd>");
    expect(html).toContain("<dt>Updates</dt><dd>Yes</dd>");
    expect(html).toContain("<dt>Location</dt><dd>53.123456, -2.654321</dd>");
    expect(html).toContain("<dd>Hello Ada</dd>");
    expect(html).toContain("<dt>Email</dt><dd>ada@example.gov.uk</dd>");
    expect(html).toContain("CrownForms printable summary (2026) - ");
    expect(html).not.toContain("<script>window.evil");
    expect(html).not.toContain("do-not-print");
    expect(html).not.toContain("<dt>Internal secret</dt>");

    const audit = host.audit?.list({ limit: 50 }) ?? [];
    const pdfAudit = audit.find((entry) => entry.action === "submissions.pdf" && entry.target === sessionId);
    expect(pdfAudit?.metadata).toMatchObject({ formId: "pdf-template-form", templateApplied: true, pages: 1 });
    const summaryAudit = audit.find((entry) => entry.action === "submissions.summary" && entry.target === sessionId);
    expect(summaryAudit?.metadata).toMatchObject({
      formId: "pdf-template-form",
      filename: expect.stringMatching(/^crownforms-.*\.html$/),
      templateApplied: true,
    });
  });
});
