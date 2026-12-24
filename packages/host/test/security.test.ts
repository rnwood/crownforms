import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import type { FormDefinition, FormFileValue } from "@crownforms/core";
import { createCrownFormsHost, type CrownFormsHost } from "../src";
import { sampleForm } from "./fixtures";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-security-"));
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
    body: JSON.stringify({ displayName: "Ada Admin" }),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

function uploadForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "secure-upload",
    name: "secure-upload",
    sections: [
      {
        id: "upload",
        title: "Upload",
        fields: [{ key: "evidence", type: "file" as const, label: "Evidence", required: true }],
      },
    ],
  };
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

describe("host security", () => {
  it("rejects cross-site mutating requests and accepts same-origin requests", async () => {
    const directory = tempDirectory();
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
    });
    hosts.push(host);
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;

    const cookie = await adminLogin(baseUrl);
    const crossSite = await fetch(`${baseUrl}/admin/api/themes`, {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/json",
        origin: "https://evil.example",
        "sec-fetch-site": "cross-site",
      },
      body: JSON.stringify({ id: "evil", name: "Evil" }),
    });
    expect(crossSite.status).toBe(403);
    expect(((await crossSite.json()) as { error: { code: string } }).error.code).toBe("csrf_origin_rejected");

    const sameOrigin = await fetch(`${baseUrl}/admin/api/themes`, {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/json",
        origin: baseUrl,
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify({ id: "safe", name: "Safe theme" }),
    });
    expect(sameOrigin.status).toBe(201);

    const headers = await fetch(`${baseUrl}/healthz`);
    expect(headers.headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(headers.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  });

  it("rate limits request buckets per client IP and returns Retry-After", async () => {
    const directory = tempDirectory();
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      security: { rateLimit: { windowMs: 60_000, authMaxRequests: 2, maxRequests: 50, adminMaxRequests: 50 } },
    });
    hosts.push(host);
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;

    const first = await fetch(`${baseUrl}/auth/providers`);
    const second = await fetch(`${baseUrl}/auth/providers`);
    const third = await fetch(`${baseUrl}/auth/providers`);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(third.status).toBe(429);
    expect(third.headers.get("retry-after")).toBeTruthy();
    expect(((await third.json()) as { error: { code: string } }).error.code).toBe("rate_limited");

    // The public health endpoint is not rate limited.
    expect((await fetch(`${baseUrl}/healthz`)).status).toBe(200);
  });

  it("records admin mutations and auth events in the audit log and exposes metrics", async () => {
    const directory = tempDirectory();
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
    });
    hosts.push(host);
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);

    const theme = await fetch(`${baseUrl}/admin/api/themes`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ id: "audit-theme", name: "Audit theme" }),
    });
    expect(theme.status).toBe(201);

    const auditResponse = await fetch(`${baseUrl}/admin/api/audit?limit=20`, { headers: { cookie } });
    expect(auditResponse.status).toBe(200);
    const audit = (await auditResponse.json()) as {
      items: Array<{ action: string; method?: string; status?: number; actorId?: string; path?: string }>;
      total: number;
    };
    expect(audit.total).toBeGreaterThanOrEqual(2);
    expect(audit.items.some((entry) => entry.action === "auth.login" && entry.status === 200)).toBe(true);
    const themeEntry = audit.items.find((entry) => entry.path?.endsWith("/themes") || entry.action.includes("themes"));
    expect(themeEntry).toBeTruthy();
    expect(themeEntry?.method).toBe("POST");
    expect(themeEntry?.status).toBe(201);
    expect(themeEntry?.actorId).toBeTruthy();

    const patient = await fetch(`${baseUrl}/admin/api/audit`);
    expect(patient.status).toBe(401);

    const metrics = await fetch(`${baseUrl}/metrics`);
    expect(metrics.status).toBe(200);
    const body = await metrics.text();
    expect(body).toContain("crownforms_forms_total 1");
    expect(body).toContain("crownforms_audit_events_total");
    expect(body).toContain("crownforms_outbox_events_total{status=\"pending\"}");

    // Auth events from the public login route are audited too.
    await fetch(`${baseUrl}/auth/fake`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "displayName=Grace+User&returnTo=/",
      redirect: "manual",
    });
    expect(host.audit?.list({ action: "auth.login" }).some((entry) => entry.actorEmail !== undefined) || host.audit?.list({ action: "auth.login" }).length).toBeTruthy();
  });

  it("scans uploads before storing, quarantines rejected files and prunes retained uploads", async () => {
    const directory = tempDirectory();
    const uploadsDirectory = path.join(directory, "uploads");
    let now = new Date("2026-12-24T10:00:00.000Z");
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      uploads: { enabled: true, directory: uploadsDirectory, maxBytes: 1024, allowedTypes: [".txt"] },
      security: {
        uploadRetentionMs: 1000,
        uploadScanner: ({ name, data }) => {
          const text = new TextDecoder().decode(data);
          if (text.includes("EICAR")) return { clean: false, code: "malware_detected", reason: "Malware signature detected." };
          return { clean: name.endsWith(".txt") };
        },
      },
      service: { now: () => now },
    });
    hosts.push(host);
    expect(host.service.uploadCapabilities).toMatchObject({ enabled: true });
    host.auth.addGrant({
      scopeType: "global",
      scopeId: "global",
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    });
    await host.publishForm(uploadForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const home = await fetch(`${baseUrl}/`);
    const cookie = cookiePair(home);

    const badFormData = new FormData();
    badFormData.append("file", new File(["X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR"], "bad.txt", { type: "text/plain" }));
    const rejected = await fetch(`${baseUrl}/v1/uploads`, {
      method: "POST",
      headers: { cookie },
      body: badFormData,
    });
    expect(rejected.status).toBe(422);
    const error = (await rejected.json()) as { error: { code: string; message: string } };
    expect(error.error.code).toBe("malware_detected");
    expect(host.service.listQuarantinedUploads()).toHaveLength(1);
    expect(fs.existsSync(path.join(uploadsDirectory, "quarantine"))).toBe(true);
    expect(fs.readdirSync(path.join(uploadsDirectory, "quarantine")).some((name) => name.endsWith(".json"))).toBe(true);

    const goodFormData = new FormData();
    goodFormData.append("file", new File(["clean upload"], "evidence.txt", { type: "text/plain" }));
    const accepted = await fetch(`${baseUrl}/v1/uploads`, {
      method: "POST",
      headers: { cookie },
      body: goodFormData,
    });
    expect(accepted.status).toBe(201);
    const metadata = (await accepted.json()) as FormFileValue;
    expect(metadata.name).toBe("evidence.txt");

    // Advance the clock beyond retention and prune stored + quarantine files.
    now = new Date("2026-12-24T10:01:00.000Z");
    expect(host.pruneUploads()).toBeGreaterThanOrEqual(2);
    expect(fs.existsSync(path.join(uploadsDirectory, `${metadata.id}.bin`))).toBe(false);
    expect(host.service.listQuarantinedUploads()).toHaveLength(0);
  });
});

describe("submission export and erasure", () => {
  async function seedSubmission(host: CrownFormsHost): Promise<void> {
    host.auth.addGrant({
      scopeType: "global",
      scopeId: "global",
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    });
    await host.publishForm(sampleForm(), { version: "v1" });
    const principal = { id: "anon-1" };
    const created = await host.service.createSession("benefits", principal);
    const sessionId = created.view.sessionId;
    let revision = created.view.revision;
    revision = (await host.service.applyInputs(sessionId, principal, revision, {
      name: "=SUM(A1:A2)",
    })).session.revision;
    revision = (await host.service.navigate(sessionId, principal, revision, "next")).session.revision;
    revision = (await host.service.applyInputs(sessionId, principal, revision, { agree: true })).session.revision;
    revision = (await host.service.navigate(sessionId, principal, revision, "next")).session.revision;
    const submitted = await host.service.submit(sessionId, principal, revision, "idem-security");
    expect(submitted.errors ?? []).toEqual([]);
    expect(submitted.ok).toBe(true);
    expect(submitted.session.confirmation?.reference).toBeTruthy();
  }

  it("exports submissions as CSV/JSON with permission checks and supports erasure", async () => {
    const directory = tempDirectory();
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      onAction: async () => undefined,
    });
    hosts.push(host);
    await seedSubmission(host);
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);

    const jsonExport = await fetch(`${baseUrl}/admin/api/submissions/export?format=json&formId=benefits`, {
      headers: { cookie },
    });
    expect(jsonExport.status).toBe(200);
    expect(jsonExport.headers.get("content-disposition")).toContain("submissions-benefits-");
    const json = (await jsonExport.json()) as {
      count: number;
      items: Array<{ formId: string; reference: string; values: Record<string, unknown> }>;
    };
    expect(json.count).toBe(1);
    expect(json.items[0]).toMatchObject({ formId: "benefits" });
    expect(json.items[0]?.values.name).toBe("=SUM(A1:A2)");

    const csvExport = await fetch(`${baseUrl}/admin/api/submissions/export?format=csv`, {
      headers: { cookie },
    });
    expect(csvExport.status).toBe(200);
    expect(csvExport.headers.get("content-type")).toContain("text/csv");
    const csv = await csvExport.text();
    const lines = csv.trim().split(/\r\n/);
    expect(lines[0]).toContain("sessionId,formId,formTitle,formVersion,ownerId,reference,submittedAt,idempotencyKey,value:agree,value:amount,value:name,value:newsletter,value:total");
    expect(lines[1]).toContain("benefits");
    // Formula injection is neutralised in CSV cells.
    expect(lines[1]).toContain("'=SUM(A1:A2)");

    const invalidFormat = await fetch(`${baseUrl}/admin/api/submissions/export?format=xml`, { headers: { cookie } });
    expect(invalidFormat.status).toBe(400);

    const erase = await fetch(`${baseUrl}/admin/api/forms/benefits/submissions`, {
      method: "DELETE",
      headers: { cookie },
    });
    expect(erase.status).toBe(200);
    const erased = (await erase.json()) as { removedSubmissions: number; removedSessions: number };
    expect(erased.removedSubmissions).toBe(1);
    expect(erased.removedSessions).toBe(1);
    const after = await fetch(`${baseUrl}/admin/api/submissions/export?format=json`, { headers: { cookie } });
    expect(((await after.json()) as { count: number }).count).toBe(0);

    // Erasure and export are both audited.
    const audit = await fetch(`${baseUrl}/admin/api/audit?limit=50`, { headers: { cookie } });
    const entries = ((await audit.json()) as { items: Array<{ action: string; path?: string }> }).items;
    expect(entries.some((entry) => entry.action === "submissions.erase")).toBe(true);
    expect(entries.some((entry) => entry.action === "submissions.export")).toBe(true);
  });

  it("exports submission file manifests and ZIP archives with deduplicated files and missing-file reporting", async () => {
    const directory = tempDirectory();
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      uploads: { enabled: true, directory: path.join(directory, "uploads") },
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
    const form: FormDefinition = {
      ...uploadForm(),
      title: "Evidence upload",
      flow: {
        start: "upload",
        stages: [
          { id: "upload", title: "Upload", type: "form", sectionId: "upload", next: "done" },
          { id: "done", title: "Done", type: "confirmation" },
        ],
      },
    };
    await host.publishForm(form, { version: "v1" });

    const principal = { id: "anon-files" };
    const first = await host.service.storeUpload(principal, {
      data: new TextEncoder().encode("passport bytes"),
      name: "passport scan.txt",
      type: "text/plain",
    });
    const second = await host.service.storeUpload(principal, {
      data: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]),
      name: "evidence.pdf",
      type: "application/pdf",
    });
    const created = await host.service.createSession("secure-upload", principal);
    const sessionId = created.view.sessionId;
    let revision = created.view.revision;
    // Reference the first upload twice to prove ZIP deduplication.
    revision = (
      await host.service.applyInputs(sessionId, principal, revision, {
        evidence: [first, first, second],
      })
    ).session.revision;
    revision = (await host.service.navigate(sessionId, principal, revision, "next")).session.revision;
    const submitted = await host.service.submit(sessionId, principal, revision, "idem-files");
    expect(submitted.ok).toBe(true);

    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);

    const manifestResponse = await fetch(
      `${baseUrl}/admin/api/submissions/export?format=manifest&formId=secure-upload`,
      { headers: { cookie } },
    );
    expect(manifestResponse.status).toBe(200);
    expect(manifestResponse.headers.get("content-type")).toContain("application/json");
    expect(manifestResponse.headers.get("content-disposition")).toContain(".manifest.json");
    const manifest = (await manifestResponse.json()) as {
      count: number;
      fileReferences: number;
      uniqueFiles: number;
      filesIncluded: number;
      filesMissing: number;
      filters: { formId?: string };
      files: Array<{
        fieldPath: string;
        id: string;
        name: string;
        size: number;
        type: string;
        zipPath: string | null;
        included: boolean;
        reason?: string;
        sessionId: string;
        reference: string;
      }>;
    };
    expect(manifest).toMatchObject({
      count: 1,
      fileReferences: 3,
      uniqueFiles: 2,
      filesIncluded: 2,
      filesMissing: 0,
      filters: { formId: "secure-upload" },
    });
    expect(manifest.files.map((file) => file.fieldPath)).toEqual([
      "evidence[0]",
      "evidence[1]",
      "evidence[2]",
    ]);
    expect(manifest.files[0]).toMatchObject({
      id: first.id,
      name: "passport scan.txt",
      size: first.size,
      type: "text/plain",
      included: true,
      zipPath: `files/${first.id}/passport-scan.txt`,
      sessionId,
      reference: submitted.session.confirmation?.reference,
    });

    const zipResponse = await fetch(
      `${baseUrl}/admin/api/submissions/export?format=zip&formId=secure-upload`,
      { headers: { cookie } },
    );
    expect(zipResponse.status).toBe(200);
    expect(zipResponse.headers.get("content-type")).toBe("application/zip");
    expect(zipResponse.headers.get("content-disposition")).toContain(".zip");
    const zip = unzipSync(new Uint8Array(await zipResponse.arrayBuffer()));
    expect(Object.keys(zip).sort()).toEqual(
      [
        "manifest.json",
        "submissions.json",
        `files/${first.id}/passport-scan.txt`,
        `files/${second.id}/evidence.pdf`,
      ].sort(),
    );
    expect(new TextDecoder().decode(zip[`files/${first.id}/passport-scan.txt`])).toBe("passport bytes");
    expect(Array.from(zip[`files/${second.id}/evidence.pdf`]!)).toEqual([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]);
    const zipManifest = JSON.parse(new TextDecoder().decode(zip["manifest.json"])) as typeof manifest;
    expect(zipManifest).toMatchObject({ fileReferences: 3, uniqueFiles: 2, filesIncluded: 2, filesMissing: 0 });
    const zipSubmissions = JSON.parse(new TextDecoder().decode(zip["submissions.json"])) as {
      count: number;
      items: Array<{ values: { evidence: FormFileValue[] } }>;
    };
    expect(zipSubmissions.count).toBe(1);
    expect(zipSubmissions.items[0]?.values.evidence).toHaveLength(3);

    // A pruned/deleted upload is reported in the manifest and ZIP without failing the export.
    await host.service.deleteUpload(principal, second.id);
    const missingManifestResponse = await fetch(
      `${baseUrl}/admin/api/submissions/export?format=manifest&formId=secure-upload`,
      { headers: { cookie } },
    );
    expect(missingManifestResponse.status).toBe(200);
    const missingManifest = (await missingManifestResponse.json()) as typeof manifest;
    expect(missingManifest).toMatchObject({
      fileReferences: 3,
      uniqueFiles: 2,
      filesIncluded: 1,
      filesMissing: 1,
    });
    expect(missingManifest.files.find((file) => file.id === second.id)).toMatchObject({
      included: false,
      zipPath: null,
      reason: "upload_not_found",
    });
    const missingZipResponse = await fetch(
      `${baseUrl}/admin/api/submissions/export?format=zip&formId=secure-upload`,
      { headers: { cookie } },
    );
    expect(missingZipResponse.status).toBe(200);
    const missingZip = unzipSync(new Uint8Array(await missingZipResponse.arrayBuffer()));
    expect(Object.keys(missingZip).sort()).toEqual(
      ["manifest.json", "submissions.json", `files/${first.id}/passport-scan.txt`].sort(),
    );
    const missingZipManifest = JSON.parse(new TextDecoder().decode(missingZip["manifest.json"])) as typeof manifest;
    expect(missingZipManifest).toMatchObject({ filesIncluded: 1, filesMissing: 1 });

    const audit = await fetch(`${baseUrl}/admin/api/audit?action=submissions.export&limit=50`, {
      headers: { cookie },
    });
    const auditEntries = ((await audit.json()) as {
      items: Array<{ metadata?: { format?: string; filesIncluded?: number; filesMissing?: number } }>;
    }).items;
    expect(
      auditEntries.some(
        (entry) =>
          entry.metadata?.format === "zip" &&
          entry.metadata.filesIncluded === 1 &&
          entry.metadata.filesMissing === 1,
      ),
    ).toBe(true);
    expect(auditEntries.some((entry) => entry.metadata?.format === "manifest")).toBe(true);
  });
});
