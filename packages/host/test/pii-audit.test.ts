import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { FormDefinition } from "@crownforms/core";
import {
  PiiPolicyStore,
  applyPiiPolicyToValue,
  createCrownFormsHost,
  validatePiiPolicyInput,
  type CrownFormsHost,
  type PiiPolicy,
} from "../src";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-pii-audit-"));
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

async function login(baseUrl: string, data: Record<string, unknown> = { displayName: "PII Admin", globalAdmin: true }): Promise<string> {
  const response = await fetch(`${baseUrl}/admin/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

function privacyForm(formId: string): FormDefinition {
  const sections =
    formId === "privacy-form"
      ? [
          {
            id: "details",
            title: "Details",
            fields: [
              { key: "name", type: "text" as const, label: "Name", required: true },
              { key: "email", type: "text" as const, label: "Email", required: true },
              { key: "phone", type: "text" as const, label: "Phone" },
              { key: "notes", type: "textarea" as const, label: "Notes" },
              { key: "reference", type: "text" as const, label: "Reference" },
            ],
          },
        ]
      : [
          {
            id: "details",
            title: "Details",
            fields: [
              { key: "name", type: "text" as const, label: "Name", required: true },
              { key: "email", type: "text" as const, label: "Email", required: true },
              { key: "notes", type: "textarea" as const, label: "Notes" },
            ],
          },
        ];
  return {
    format: "crownforms/form",
    version: "1.0",
    id: formId,
    name: formId,
    title: formId === "privacy-form" ? "Privacy form" : "Fallback form",
    sections,
  };
}

async function submitForm(
  host: CrownFormsHost,
  formId: string,
  principalId: string,
  values: Record<string, unknown>,
  idem: string,
): Promise<string> {
  const principal = { id: principalId };
  const created = await host.service.createSession(formId, principal);
  const sessionId = created.view.sessionId;
  let revision = created.view.revision;
  const applied = await host.service.applyInputs(sessionId, principal, revision, values);
  expect(applied.ok).toBe(true);
  revision = applied.session.revision;
  const navigated = await host.service.navigate(sessionId, principal, revision, "next");
  expect(navigated.ok).toBe(true);
  revision = navigated.session.revision;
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

describe("PII policy validation and redaction engine", () => {
  it("validates rules and strategies", () => {
    expect(() => validatePiiPolicyInput({ rules: "nope" })).toThrow(/rules must be an array/);
    expect(() => validatePiiPolicyInput({ rules: [{ field: "email", strategy: "scramble" }] })).toThrow(/strategy/);
    expect(() => validatePiiPolicyInput({ rules: [{ field: "email", strategy: "mask", visibleChars: 100 }] })).toThrow(
      /visibleChars/,
    );
    expect(() => validatePiiPolicyInput({ rules: [{ field: "email", strategy: "redact", pattern: "(?=x)" }] })).toThrow(
      /lookarounds/,
    );
    expect(() => validatePiiPolicyInput({ scanPatterns: ["face"] })).toThrow(/scanPatterns/);
    expect(() => validatePiiPolicyInput({ defaultStrategy: "destroy" })).toThrow(/defaultStrategy/);
    const valid = validatePiiPolicyInput({
      rules: [
        { field: "email", strategy: "hash" },
        { field: "phone", strategy: "mask", visibleChars: 3, category: "contact" },
      ],
      defaultStrategy: "off",
      redactExports: false,
      scanPatterns: ["email", "postcode"],
    });
    expect(valid).toMatchObject({ defaultStrategy: "off", redactExports: false, scanPatterns: ["email", "postcode"] });
    expect(valid.rules).toHaveLength(2);
  });

  it("redacts values using field rules, globs, patterns, defaults and built-in scans", () => {
    const policy = validatePiiPolicyInput({
      rules: [
        { field: "name", strategy: "redact", category: "identity", replacement: "[NAME]" },
        { field: "applicant.email", strategy: "hash" },
        { field: "contact.*", strategy: "mask", visibleChars: 2 },
        { field: "items.secret", strategy: "remove" },
        { field: "reference", strategy: "redact", pattern: "REF-\\d+", replacement: "[REF]" },
        { field: "freeText", strategy: "redact", pattern: "CASE-[A-Z0-9]+", replacement: "[CASE]" },
        { field: "consent", strategy: "mask", visibleChars: 1 },
      ],
      scanPatterns: ["email", "postcode", "phone", "nino", "card"],
    });
    const policyValue: PiiPolicy = {
      formId: "*",
      ...policy,
      rules: policy.rules ?? [],
      defaultStrategy: policy.defaultStrategy ?? "off",
      redactExports: policy.redactExports ?? true,
      scanPatterns: policy.scanPatterns ?? [],
      createdAt: "2026-12-24T10:00:00.000Z",
      updatedAt: "2026-12-24T10:00:00.000Z",
    };
    const { value, report } = applyPiiPolicyToValue(
      {
        name: "Ada Lovelace",
        email: "top@example.gov.uk",
        applicant: { email: "ada@example.gov.uk", name: "Ada" },
        contact: { phone: "07700 900123" },
        consent: "yes",
        reference: "REF-1234",
        freeText: "See CASE-AB12 and CASE-CD34 for this applicant.",
        items: [
          { label: "first", secret: "shh", note: "email hidden@example.gov.uk" },
          { label: "second", secret: "keep" },
        ],
        other: "NINO AB 12 34 56 C at SW1A 1AA, call 07700 900123",
      },
      policyValue,
    ) as unknown as { value: Record<string, any>; report: any };
    expect(value.name).toBe("[NAME]");
    expect(value.email).toBe("[REDACTED:email]"); // leaf `email` does not match the dotted rule; built-in scan applies
    expect(value.applicant.email).toMatch(/^sha256:[0-9a-f]{16}$/);
    expect(value.applicant.name).toBe("[NAME]"); // leaf rule `name` applies at any depth
    expect(value.contact.phone).toBe("**********23");
    expect(value.consent).toBe("**s");
    expect(value.reference).toBe("[REF]");
    expect(value.freeText).toBe("See [CASE] and [CASE] for this applicant.");
    expect(value.items[0].secret).toBeUndefined();
    expect(value.items[0].label).toBe("first");
    expect(value.items[0].note).not.toContain("hidden@example.gov.uk");
    expect(value.items[0].note).toContain("[REDACTED:email]");
    // Paths ignore array indexes, so `items.secret` removes the property from every item.
    expect(value.items[1].secret).toBeUndefined();
    expect(value.items[1].label).toBe("second");
    expect(value.other).not.toContain("AB 12 34 56 C");
    expect(value.other).toContain("[REDACTED:nino]");
    expect(value.other).toContain("[REDACTED:postcode]");
    expect(value.other).toContain("[REDACTED:phone]");
    expect(report.matches).toBeGreaterThan(0);
    expect(report.byField.name).toBe(1);
    expect(report.byField["applicant.name"]).toBe(1);
    expect(report.byField["applicant.email"]).toBe(1);
    expect(report.byField["items.secret"]).toBe(2);
    expect(report.strategies).toMatchObject({ redact: expect.any(Number), hash: 1, mask: expect.any(Number), remove: 2 });
    expect(report.patterns).toMatchObject({
      "rule:reference": 1,
      "rule:freeText": 2,
      email: expect.any(Number),
      postcode: 1,
      nino: 1,
      phone: expect.any(Number),
    });
    expect(report.fields).toEqual(
      expect.arrayContaining(["name", "applicant.name", "applicant.email", "items.secret", "reference"]),
    );

    // Default strategy applies to unmatched primitives only.
    const defaultPolicy: PiiPolicy = {
      ...policyValue,
      rules: [],
      scanPatterns: [],
      defaultStrategy: "hash",
    };
    const defaulted = applyPiiPolicyToValue({ a: "x", nested: { b: 42 } }, defaultPolicy).value as Record<string, any>;
    expect(defaulted.a).toMatch(/^sha256:[0-9a-f]{16}$/);
    expect(defaulted.nested.b).toMatch(/^sha256:[0-9a-f]{16}$/);
    expect(applyPiiPolicyToValue({ a: "x" }, undefined).value).toEqual({ a: "x" });
  });

  it("stores global and form-specific policies with fallback and deletion", () => {
    const store = new PiiPolicyStore(new DatabaseSync(":memory:"));
    expect(store.getEffectivePolicy("form-a")).toBeUndefined();
    const global = store.savePolicy(
      "*",
      { rules: [{ field: "notes", strategy: "remove" }], scanPatterns: ["email"] },
      "2026-12-24T10:00:00.000Z",
      "admin",
    );
    expect(global.formId).toBe("*");
    expect(store.getEffectivePolicy("form-a")?.formId).toBe("*");
    const specific = store.savePolicy(
      "form-a",
      { rules: [{ field: "name", strategy: "redact" }], redactExports: false },
      "2026-12-24T10:05:00.000Z",
      "admin",
    );
    expect(specific).toMatchObject({ formId: "form-a", redactExports: false, updatedBy: "admin" });
    expect(store.getEffectivePolicy("form-a")?.formId).toBe("form-a");
    expect(store.getEffectivePolicy("form-b")?.formId).toBe("*");
    expect(store.listPolicies().map((policy) => policy.formId)).toEqual(["*", "form-a"]);
    expect(store.deletePolicy("form-a")).toBe(true);
    expect(store.deletePolicy("form-a")).toBe(false);
    expect(store.getEffectivePolicy("form-a")?.formId).toBe("*");
  });
});

describe("PII redaction policies, redacted exports and audit reporting", () => {
  it("redacts submission exports, supports audited bypass, exports structured audit and reports policy coverage", async () => {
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
    await host.publishForm(privacyForm("privacy-form"), { version: "v1" });
    await host.publishForm(privacyForm("fallback-form"), { version: "v1" });
    await submitForm(
      host,
      "privacy-form",
      "anon-p1",
      {
        name: "Ada Lovelace",
        email: "ada@example.gov.uk",
        phone: "07700 900123",
        notes: "Email ada@example.gov.uk or post SW1A 1AA",
        reference: "REF-100",
      },
      "privacy-1",
    );
    await submitForm(
      host,
      "privacy-form",
      "anon-p2",
      {
        name: "Grace Hopper",
        email: "grace@example.gov.uk",
        phone: "07700 900456",
        notes: "Email grace@example.gov.uk or post EC1A 1BB",
        reference: "REF-200",
      },
      "privacy-2",
    );
    await submitForm(
      host,
      "fallback-form",
      "anon-p3",
      { name: "Linus Torvalds", email: "linus@example.gov.uk", notes: "Fallback notes" },
      "privacy-3",
    );
    // Seed an audit entry containing contact details for audit-export redaction checks.
    host.audit?.append(
      {
        actorEmail: "officer@example.gov.uk",
        action: "test.contact_note",
        target: "case-1",
        status: 200,
        metadata: { email: "inside@example.gov.uk", note: "Call officer@example.gov.uk" },
      },
      nowIso,
    );

    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await login(baseUrl);

    // Policies start empty; invalid input and unknown forms are rejected.
    expect((await jsonRequest(baseUrl, "/admin/api/pii/policies", { cookie })).body).toEqual({ policies: [] });
    const invalidPolicy = await jsonRequest(baseUrl, "/admin/api/pii/policies/privacy-form", {
      method: "PUT",
      cookie,
      body: { rules: [{ field: "email", strategy: "destroy" }] },
    });
    expect(invalidPolicy.response.status).toBe(400);
    expect(invalidPolicy.body.error.code).toBe("invalid_pii_policy");
    const missingForm = await jsonRequest(baseUrl, "/admin/api/pii/policies/nope", {
      method: "PUT",
      cookie,
      body: { rules: [{ field: "email", strategy: "redact" }] },
    });
    expect(missingForm.response.status).toBe(404);

    // Form-specific rules override the global default policy.
    const specificPolicy = await jsonRequest(baseUrl, "/admin/api/pii/policies/privacy-form", {
      method: "PUT",
      cookie,
      body: {
        rules: [
          { field: "name", strategy: "redact", category: "identity", reason: "Applicant name" },
          { field: "email", strategy: "hash" },
          { field: "phone", strategy: "mask", visibleChars: 3 },
          { field: "reference", strategy: "redact", pattern: "REF-\\d+", replacement: "[REF]" },
        ],
        defaultStrategy: "off",
        redactExports: true,
        scanPatterns: ["email", "postcode"],
      },
    });
    expect(specificPolicy.response.status).toBe(200);
    expect(specificPolicy.body.policy).toMatchObject({
      formId: "privacy-form",
      defaultStrategy: "off",
      redactExports: true,
      scanPatterns: ["email", "postcode"],
    });
    expect(specificPolicy.body.policy.rules).toHaveLength(4);
    const globalPolicy = await jsonRequest(baseUrl, "/admin/api/pii/policies/%2A", {
      method: "PUT",
      cookie,
      body: {
        rules: [
          { field: "notes", strategy: "remove" },
          { field: "actorEmail", strategy: "redact", category: "operator" },
        ],
        scanPatterns: ["email"],
      },
    });
    expect(globalPolicy.response.status).toBe(200);
    expect(globalPolicy.body.policy.formId).toBe("*");
    expect((await jsonRequest(baseUrl, "/admin/api/pii/policies", { cookie })).body.policies).toHaveLength(2);

    // Redacted JSON export of the form-specific policy.
    const jsonExport = await fetch(`${baseUrl}/admin/api/submissions/export?format=json&formId=privacy-form`, {
      headers: { cookie },
    });
    expect(jsonExport.status).toBe(200);
    expect(jsonExport.headers.get("x-crownforms-pii-redacted")).toBe("true");
    const jsonBody = (await jsonExport.json()) as {
      count: number;
      pii: Record<string, any>;
      items: Array<{ values: Record<string, any> }>;
    };
    expect(jsonBody.count).toBe(2);
    expect(jsonBody.pii).toMatchObject({
      applied: true,
      bypassed: false,
      policies: ["privacy-form"],
      rowsRedacted: 2,
    });
    expect(jsonBody.pii.fields).toEqual(expect.arrayContaining(["name", "email", "phone", "notes", "reference"]));
    expect(jsonBody.pii.byField).toMatchObject({ name: 2, email: 2, phone: 2, notes: 4, reference: 2 });
    expect(jsonBody.pii.strategies).toMatchObject({ redact: 4, hash: 2, mask: 2 });
    expect(jsonBody.pii.patterns).toMatchObject({ "rule:reference": 2, email: 2, postcode: 2 });
    const ada = jsonBody.items.find((item) => item.values.name === "[REDACTED:identity]");
    expect(ada).toBeTruthy();
    for (const item of jsonBody.items) {
      expect(item.values.name).toBe("[REDACTED:identity]");
      expect(item.values.email).toMatch(/^sha256:[0-9a-f]{16}$/);
      expect(item.values.phone).toMatch(/^\*+[0-9]{3}$/);
      expect(item.values.notes).toContain("[REDACTED:email]");
      expect(item.values.notes).toContain("[REDACTED:postcode]");
      expect(item.values.reference).toBe("[REF]");
      expect(JSON.stringify(item.values)).not.toContain("@example.gov.uk");
      expect(JSON.stringify(item.values)).not.toContain("SW1A 1AA");
      expect(JSON.stringify(item.values)).not.toContain("REF-");
    }

    // CSV and manifest exports apply the same redaction and include PII metadata in the manifest.
    const csvResponse = await fetch(`${baseUrl}/admin/api/submissions/export?format=csv&formId=privacy-form`, {
      headers: { cookie },
    });
    expect(csvResponse.status).toBe(200);
    const csvText = await csvResponse.text();
    expect(csvText).toContain("[REDACTED:identity]");
    expect(csvText).toContain("[REDACTED:email]");
    expect(csvText).toContain("[REF]");
    expect(csvText).not.toContain("Ada Lovelace");
    expect(csvText).not.toContain("ada@example.gov.uk");
    expect(csvText).not.toContain("SW1A 1AA");
    const manifestResponse = await fetch(`${baseUrl}/admin/api/submissions/export?format=manifest&formId=privacy-form`, {
      headers: { cookie },
    });
    const manifest = (await manifestResponse.json()) as { pii: Record<string, any>; count: number };
    expect(manifest.count).toBe(2);
    expect(manifest.pii).toMatchObject({ applied: true, policies: ["privacy-form"], rowsRedacted: 2 });

    // A form without a specific policy falls back to the global `*` policy.
    const fallbackExport = await fetch(`${baseUrl}/admin/api/submissions/export?format=json&formId=fallback-form`, {
      headers: { cookie },
    });
    const fallbackBody = (await fallbackExport.json()) as {
      pii: Record<string, any>;
      items: Array<{ values: Record<string, any> }>;
    };
    expect(fallbackBody.pii).toMatchObject({ applied: true, policies: ["*"], rowsRedacted: 1 });
    expect(fallbackBody.items[0]!.values.name).toBe("Linus Torvalds");
    expect(fallbackBody.items[0]!.values.notes).toBeUndefined();
    expect(fallbackBody.items[0]!.values.email).toBe("[REDACTED:email]");

    // Global admin can bypass submission redaction; the bypass is audited.
    const bypassExport = await fetch(
      `${baseUrl}/admin/api/submissions/export?format=json&formId=privacy-form&redact=false`,
      { headers: { cookie } },
    );
    expect(bypassExport.status).toBe(200);
    expect(bypassExport.headers.get("x-crownforms-pii-redacted")).toBe("false");
    const bypassBody = (await bypassExport.json()) as {
      pii: Record<string, any>;
      items: Array<{ values: Record<string, any> }>;
    };
    expect(bypassBody.pii).toMatchObject({ applied: false, bypassed: true, policies: ["privacy-form"] });
    expect(bypassBody.items.map((item) => item.values.email).sort()).toEqual([
      "ada@example.gov.uk",
      "grace@example.gov.uk",
    ]);

    // A user without operations permissions cannot bypass redaction or manage policies.
    const limitedCookie = await login(baseUrl, { displayName: "Limited User", globalAdmin: false });
    const limitedExport = await fetch(
      `${baseUrl}/admin/api/submissions/export?format=json&formId=privacy-form&redact=false`,
      { headers: { cookie: limitedCookie } },
    );
    expect(limitedExport.status).toBe(403);
    const limitedPolicies = await fetch(`${baseUrl}/admin/api/pii/policies`, { headers: { cookie: limitedCookie } });
    expect(limitedPolicies.status).toBe(403);

    // Structured audit export (JSON + CSV): global policy redacts actorEmail and scanned email metadata.
    const auditJson = await jsonRequest(baseUrl, "/admin/api/audit/export?format=json", { cookie });
    expect(auditJson.response.status).toBe(200);
    expect(auditJson.body.pii).toMatchObject({ applied: true, policies: ["*"] });
    expect(auditJson.body.pii.fields).toEqual(expect.arrayContaining(["actorEmail"]));
    const seeded = (auditJson.body.entries as Array<Record<string, any>>).find(
      (entry) => entry.action === "test.contact_note",
    );
    expect(seeded).toMatchObject({
      actorEmail: "[REDACTED:operator]",
      metadata: {
        email: "[REDACTED:email]",
        note: "Call [REDACTED:email]",
      },
    });
    expect(JSON.stringify(auditJson.body.entries)).not.toContain('"inside@example.gov.uk"');
    expect(auditJson.body.entries.some((entry: { action: string }) => entry.action === "audit.export")).toBe(false);
    const auditCsv = await fetch(`${baseUrl}/admin/api/audit/export?format=csv`, { headers: { cookie } });
    expect(auditCsv.status).toBe(200);
    const auditCsvText = await auditCsv.text();
    expect(auditCsvText).toContain("test.contact_note");
    expect(auditCsvText).not.toContain("inside@example.gov.uk");
    expect(auditCsvText).not.toContain("officer@example.gov.uk");
    expect(auditCsvText).toContain("[REDACTED:operator]");
    expect(auditCsvText).toContain("[REDACTED:email]");

    // Privacy policy and audit usage report.
    const reportResponse = await jsonRequest(baseUrl, "/admin/api/pii/report?days=7", { cookie });
    expect(reportResponse.response.status).toBe(200);
    const report = reportResponse.body;
    expect(report.summary).toMatchObject({
      policies: 2,
      globalPolicy: true,
      formsWithPolicy: 2,
      formsWithoutPolicy: 0,
      formsWithSpecificPolicy: 1,
      rules: 6,
      byStrategy: { redact: 3, hash: 1, mask: 1, remove: 1 },
      byCategory: { identity: 1, operator: 1, uncategorised: 4 },
      scanPatterns: ["email", "postcode"],
      submissionsInScope: 3,
    });
    expect(report.forms).toEqual([
      expect.objectContaining({
        formId: "fallback-form",
        policyFormId: "*",
        specificPolicy: false,
        fields: ["notes", "actorEmail"],
      }),
      expect.objectContaining({
        formId: "privacy-form",
        policyFormId: "privacy-form",
        specificPolicy: true,
        fields: ["name", "email", "phone", "reference"],
      }),
    ]);
    expect(report.exports.total).toBeGreaterThanOrEqual(6);
    expect(report.exports.redacted).toBeGreaterThanOrEqual(4);
    expect(report.exports.unredacted).toBeGreaterThanOrEqual(1);
    expect(report.exports.byFormat).toMatchObject({ json: expect.any(Number), csv: expect.any(Number), manifest: 1 });
    expect(report.exports.redactedFields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "name", count: expect.any(Number) }),
        expect.objectContaining({ field: "email", count: expect.any(Number) }),
        expect.objectContaining({ field: "notes", count: expect.any(Number) }),
      ]),
    );
    expect(report.exports.recent.some((entry: { action: string }) => entry.action === "audit.export")).toBe(true);
    expect(report.auditUsage.totalEvents).toBeGreaterThan(0);
    expect(report.auditUsage.byAction).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: "pii.policy.update" }),
        expect.objectContaining({ action: "submissions.export" }),
        expect.objectContaining({ action: "pii.redaction_bypassed" }),
      ]),
    );
    expect(report.auditUsage.recent.length).toBeGreaterThan(0);
    // The report itself never contains raw submission PII.
    expect(JSON.stringify(report)).not.toContain("Ada Lovelace");
    expect(JSON.stringify(report)).not.toContain("ada@example.gov.uk");
    expect(JSON.stringify(report)).not.toContain("officer@example.gov.uk");

    // Deleting the form-specific policy makes the form fall back to the global policy in the report.
    const deleted = await jsonRequest(baseUrl, "/admin/api/pii/policies/privacy-form", { method: "DELETE", cookie });
    expect(deleted.response.status).toBe(200);
    expect((await jsonRequest(baseUrl, "/admin/api/pii/policies/privacy-form", { method: "DELETE", cookie })).response.status).toBe(404);
    const afterDelete = await jsonRequest(baseUrl, "/admin/api/pii/report?days=7&formId=privacy-form", { cookie });
    expect(afterDelete.body.forms).toEqual([
      expect.objectContaining({ formId: "privacy-form", policyFormId: "*", specificPolicy: false, fields: ["notes", "actorEmail"] }),
    ]);
    expect(afterDelete.body.summary).toMatchObject({ formsWithSpecificPolicy: 0, formsWithPolicy: 1 });
  });

  it("applies PII policies to scheduled exports and records the redaction in export audit metadata", async () => {
    const directory = tempDirectory();
    const exportDirectory = path.join(directory, "exports");
    const now = new Date("2026-12-24T10:00:00.000Z");
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      onAction: async () => undefined,
      service: { now: () => now },
      webhooks: { autoStart: false },
      scheduledExports: { autoStart: false, directory: exportDirectory },
    });
    hosts.push(host);
    host.auth.addGrant({
      scopeType: "global",
      scopeId: "global",
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    });
    await host.publishForm(privacyForm("scheduled-privacy"), { version: "v1" });
    await submitForm(
      host,
      "scheduled-privacy",
      "anon-s1",
      { name: "Scheduled Applicant", email: "scheduled@example.gov.uk", notes: "Secret note" },
      "scheduled-1",
    );
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await login(baseUrl);
    const policy = await jsonRequest(baseUrl, "/admin/api/pii/policies/scheduled-privacy", {
      method: "PUT",
      cookie,
      body: {
        rules: [
          { field: "name", strategy: "redact", category: "identity" },
          { field: "email", strategy: "hash" },
          { field: "notes", strategy: "remove" },
        ],
      },
    });
    expect(policy.response.status).toBe(200);
    const created = await jsonRequest(baseUrl, "/admin/api/exports/schedules", {
      method: "POST",
      cookie,
      body: { name: "Privacy schedule", format: "json", formId: "scheduled-privacy", frequency: "manual" },
    });
    expect(created.response.status).toBe(201);
    const run = await jsonRequest(
      baseUrl,
      `/admin/api/exports/schedules/${encodeURIComponent(created.body.schedule.id)}/run`,
      { method: "POST", cookie },
    );
    expect(run.response.status).toBe(200);
    expect(run.body.run).toMatchObject({ status: "success", format: "json", rowCount: 1 });
    const exported = JSON.parse(fs.readFileSync(path.join(exportDirectory, run.body.run.filename), "utf8")) as {
      pii: Record<string, any>;
      items: Array<{ values: Record<string, any> }>;
    };
    expect(exported.pii).toMatchObject({ applied: true, policies: ["scheduled-privacy"], rowsRedacted: 1 });
    expect(exported.items[0]!.values.name).toBe("[REDACTED:identity]");
    expect(exported.items[0]!.values.email).toMatch(/^sha256:[0-9a-f]{16}$/);
    expect(exported.items[0]!.values.notes).toBeUndefined();

    const audit = await jsonRequest(baseUrl, "/admin/api/audit?action=exports.run&limit=10", { cookie });
    const entry = (audit.body.items as Array<{ metadata: Record<string, any> }>)[0]!;
    expect(entry.metadata.pii).toMatchObject({ applied: true, policies: ["scheduled-privacy"], rowsRedacted: 1 });
    const report = await jsonRequest(baseUrl, "/admin/api/pii/report?days=7&formId=scheduled-privacy", { cookie });
    expect(report.body.exports).toMatchObject({ total: 1, redacted: 1, unredacted: 0, failed: 0 });
    expect(report.body.exports.byAction).toMatchObject({ "exports.run": 1 });
    expect(report.body.exports.byFormat).toMatchObject({ json: 1 });
  });
});
