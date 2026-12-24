import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCrownFormsHost, createOdkConnector, OdkConnectorError, validateOdkConnectorConfig, type CrownFormsHost } from "../src";

const XFORM_XML = `<?xml version="1.0" encoding="UTF-8"?>
<h:html xmlns:h="http://www.w3.org/1999/xhtml" xmlns="http://www.w3.org/2002/xforms">
  <h:head>
    <h:title>Field survey</h:title>
    <model>
      <instance><data id="field-survey"><name/><age/></data></instance>
      <bind nodeset="/data/name" type="string" required="true()"/>
      <bind nodeset="/data/age" type="int"/>
    </model>
  </h:head>
  <h:body>
    <input ref="/data/name"><label>Your name</label></input>
    <input ref="/data/age"><label>Age</label></input>
  </h:body>
</h:html>`;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function xmlResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "application/xml" } });
}

function mockFetch(handler: (url: URL, init: RequestInit) => Response | Promise<Response>): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    return handler(url, init ?? {});
  }) as unknown as typeof fetch;
}

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) {
    try {
      await host.close();
    } catch {
      // Ignore already-closed hosts.
    }
  }
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("ODK Central / KoboToolbox connector", () => {
  it("validates connector configuration", () => {
    expect(() => validateOdkConnectorConfig(null)).toThrow(/configuration must be an object/i);
    expect(() => validateOdkConnectorConfig({ platform: "other", baseUrl: "https://example.org" })).toThrow(/platform/i);
    expect(() => validateOdkConnectorConfig({ platform: "odk-central", baseUrl: "not a url" })).toThrow(/baseUrl is invalid/i);
    expect(() => validateOdkConnectorConfig({ platform: "kobo", baseUrl: "ftp://example.org" })).toThrow(/http or https/i);
    expect(() => validateOdkConnectorConfig({ platform: "odk-central", baseUrl: "https://example.org", projectId: "" })).toThrow(/projectId/i);
    expect(() => validateOdkConnectorConfig({ platform: "kobo", baseUrl: "https://example.org", token: 42 })).toThrow(/token/i);
    expect(() => validateOdkConnectorConfig({ platform: "kobo", baseUrl: "https://example.org", timeoutMs: 0 })).toThrow(/timeoutMs/i);
    expect(() => createOdkConnector({ platform: "kobo", baseUrl: "https://example.org", auth: { type: "oauth2", tokenUrl: "ftp://bad" } })).toThrow();
  });

  it("discovers, imports and exchanges submissions with ODK Central", async () => {
    const calls: Array<{ url: string; method: string; auth: string | null; body?: unknown }> = [];
    const fetchImpl = mockFetch(async (url, init) => {
      const headers = new Headers(init.headers);
      calls.push({ url: url.toString(), method: init.method ?? "GET", auth: headers.get("authorization"), ...(typeof init.body === "string" ? { body: JSON.parse(init.body) } : {}) });
      if (url.pathname === "/v1/projects/7/forms") {
        return jsonResponse([
          { projectId: 7, xmlFormId: "household", name: "Household survey", version: "2026.1" },
        ]);
      }
      if (url.pathname === "/v1/projects/7/forms/household.xml") {
        return xmlResponse(XFORM_XML);
      }
      if (url.pathname === "/v1/projects/7/forms/household.svc/Submissions") {
        return jsonResponse({
          value: [
            {
              __id: "uuid:sub-1",
              instanceID: "uuid:sub-1",
              __system: { submissionDate: "2026-12-24T09:00:00.000Z", submitterId: "5", reviewState: "approved" },
              name: "Ada",
              age: 36,
            },
          ],
          "@odata.count": 10,
        });
      }
      if (url.pathname === "/v1/projects/7/forms/household/submissions" && init.method === "POST") {
        return jsonResponse({ id: "sub-2", instanceId: "uuid:new-sub" }, 201);
      }
      return jsonResponse({ message: "Not found" }, 404);
    });
    const connector = createOdkConnector({
      platform: "odk-central",
      baseUrl: "https://central.example.org/",
      projectId: 7,
      token: "central-token",
      fetch: fetchImpl,
    });

    const forms = await connector.listForms();
    expect(forms).toHaveLength(1);
    expect(forms[0]).toMatchObject({ id: "household", name: "Household survey", version: "2026.1", xmlFormId: "household", projectId: "7" });
    expect(calls[0]).toMatchObject({
      url: "https://central.example.org/v1/projects/7/forms",
      method: "GET",
      auth: "Bearer central-token",
    });

    const exported = await connector.getFormXml("household", { version: "2026.1" });
    expect(exported.xml).toContain("<h:title>Field survey</h:title>");
    expect(calls[1]?.url).toBe("https://central.example.org/v1/projects/7/forms/household.xml?version=2026.1");

    const imported = await connector.importForm("household", { version: "2026.1", retrievedAt: "2026-12-24T10:00:00.000Z" });
    expect(imported.sourceFormat).toBe("xlsform");
    expect(imported.form.id).toBe("field-survey");
    expect(imported.form.title).toBe("Field survey");
    const fields = imported.form.sections.flatMap((section) => section.fields);
    expect(fields.map((field) => [field.key, field.type, field.label])).toEqual([
      ["name", "text", "Your name"],
      ["age", "number", "Age"],
    ]);
    expect(imported.form.metadata?.source).toMatchObject({
      vendor: "xlsform",
      formId: "field-survey",
      sourceUrl: "https://central.example.org/v1/projects/7/forms/household/versions/2026.1",
      retrievedAt: "2026-12-24T10:00:00.000Z",
    });
    expect(imported.form.metadata?.extensions?.odk).toEqual({
      platform: "odk-central",
      baseUrl: "https://central.example.org",
      projectId: "7",
      formId: "household",
      version: "2026.1",
    });

    const page = await connector.listSubmissions("household", { top: 2, skip: 4 });
    expect(calls.at(-1)?.url).toBe(
      "https://central.example.org/v1/projects/7/forms/household.svc/Submissions?$top=2&$skip=4&$count=true",
    );
    expect(page).toMatchObject({ total: 10, nextSkip: 5 });
    expect(page.submissions).toEqual([
      {
        id: "uuid:sub-1",
        formId: "household",
        instanceId: "uuid:sub-1",
        submittedAt: "2026-12-24T09:00:00.000Z",
        submitterId: "5",
        status: "approved",
        values: { name: "Ada", age: 36 },
        raw: expect.objectContaining({ __id: "uuid:sub-1" }),
      },
    ]);

    const pushed = await connector.pushSubmission("household", {
      instanceId: "uuid:new-sub",
      submittedAt: "2026-12-24T11:00:00.000Z",
      deviceId: "tablet-1",
      values: { name: "Ada", age: 36 },
    });
    expect(pushed).toMatchObject({ accepted: true, id: "sub-2", instanceId: "uuid:new-sub" });
    expect(calls.at(-1)).toMatchObject({
      url: "https://central.example.org/v1/projects/7/forms/household/submissions",
      method: "POST",
      body: {
        submission: {
          xmlFormId: "household",
          instanceId: "uuid:new-sub",
          submittedAt: "2026-12-24T11:00:00.000Z",
          deviceId: "tablet-1",
          fields: { name: "Ada", age: 36 },
        },
      },
    });
  });

  it("discovers, imports and exchanges submissions with KoboToolbox", async () => {
    const calls: Array<{ url: string; method: string; auth: string | null; body?: unknown }> = [];
    const fetchImpl = mockFetch(async (url, init) => {
      const headers = new Headers(init.headers);
      calls.push({ url: url.toString(), method: init.method ?? "GET", auth: headers.get("authorization"), ...(typeof init.body === "string" ? { body: JSON.parse(init.body) } : {}) });
      if (url.pathname === "/api/v2/assets") {
        return jsonResponse({ results: [{ uid: "asset-1", name: "Kobo field survey", version_id: "v9" }] });
      }
      if (url.pathname === "/api/v2/assets/asset-1.xform") {
        return xmlResponse(XFORM_XML);
      }
      if (url.pathname === "/api/v2/assets/asset-1/submissions/") {
        if (init.method === "POST") return jsonResponse({ _id: 9, _uuid: "uuid:kobo-new" }, 201);
        return jsonResponse({
          results: [
            {
              _id: 1,
              _uuid: "uuid-kobo-1",
              _submission_time: "2026-12-24T09:30:00.000Z",
              _submitted_by: "fieldworker",
              _status: "submitted",
              name: "Ada",
              age: 36,
            },
          ],
          count: 1,
        });
      }
      return jsonResponse({ detail: "Not found" }, 404);
    });
    const connector = createOdkConnector({
      platform: "kobo",
      baseUrl: "https://kf.kobotoolbox.org",
      token: "kobo-token",
      fetch: fetchImpl,
    });

    const forms = await connector.listForms();
    expect(forms[0]).toMatchObject({ id: "asset-1", name: "Kobo field survey", version: "v9" });
    expect(calls[0]).toMatchObject({
      url: "https://kf.kobotoolbox.org/api/v2/assets?asset_type=survey&limit=100",
      auth: "Token kobo-token",
    });

    const imported = await connector.importForm("asset-1");
    expect(imported.form.title).toBe("Field survey");
    expect(imported.form.metadata?.extensions?.odk).toEqual({
      platform: "kobo",
      baseUrl: "https://kf.kobotoolbox.org",
      formId: "asset-1",
    });

    const page = await connector.listSubmissions("asset-1", { top: 2, skip: 0 });
    expect(calls.at(-1)?.url).toBe(
      "https://kf.kobotoolbox.org/api/v2/assets/asset-1/submissions/?format=json&limit=2&start=0",
    );
    expect(page).toMatchObject({ total: 1 });
    expect(page.nextSkip).toBeUndefined();
    expect(page.submissions[0]).toMatchObject({
      id: "1",
      formId: "asset-1",
      instanceId: "uuid-kobo-1",
      submittedAt: "2026-12-24T09:30:00.000Z",
      submitterId: "fieldworker",
      status: "submitted",
      values: { name: "Ada", age: 36 },
    });

    const pushed = await connector.pushSubmission("asset-1", {
      instanceId: "uuid:kobo-new",
      values: { name: "Ada" },
      submittedAt: "2026-12-24T11:30:00.000Z",
      deviceId: "tablet-2",
    });
    expect(pushed).toMatchObject({ accepted: true, id: "9", instanceId: "uuid:kobo-new" });
    expect(calls.at(-1)?.body).toEqual({
      submission: {
        name: "Ada",
        meta: { instanceID: "uuid:kobo-new", deviceId: "tablet-2" },
        _submission_time: "2026-12-24T11:30:00.000Z",
      },
    });
  });

  it("surfaces remote HTTP errors as OdkConnectorError", async () => {
    const fetchImpl = mockFetch(async () => jsonResponse({ message: "Could not authenticate" }, 401));
    const connector = createOdkConnector({
      platform: "odk-central",
      baseUrl: "https://central.example.org",
      token: "bad-token",
      fetch: fetchImpl,
    });
    await expect(connector.listForms()).rejects.toMatchObject({
      name: "OdkConnectorError",
      status: 401,
      code: "odk_http_401",
      message: "Could not authenticate",
    });
    await expect(connector.listForms()).rejects.toBeInstanceOf(OdkConnectorError);
  });

  it("is wired into the admin API for discovery, import and submission listing", async () => {
    const fetchImpl = mockFetch(async (url, init) => {
      if (url.pathname === "/v1/projects/1/forms") {
        return jsonResponse([{ projectId: 1, xmlFormId: "household", name: "Household survey", version: "v1" }]);
      }
      if (url.pathname === "/v1/projects/1/forms/household.xml") return xmlResponse(XFORM_XML);
      if (url.pathname === "/v1/projects/1/forms/household.svc/Submissions") {
        return jsonResponse({ value: [{ __id: "uuid:1", instanceID: "uuid:1", name: "Ada" }], "@odata.count": 1 });
      }
      return jsonResponse({ message: "Not found" }, 404);
    });
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-odk-"));
    directories.push(directory);
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      backupDirectory: path.join(directory, "backups"),
      outbox: { autoStart: false, batchSize: 10, leaseMs: 1000, maxAttempts: 1, baseDelayMs: 100, maxDelayMs: 1000 },
      retention: false,
      resources: { fetch: fetchImpl },
    });
    hosts.push(host);
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const login = await fetch(`${baseUrl}/admin/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "ODK Admin" }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const connector = { platform: "odk-central", baseUrl: "https://central.example.org", projectId: "1", token: "admin-token" };
    const post = (pathname: string, body: unknown) =>
      fetch(`${baseUrl}${pathname}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      });

    const forms = await post("/admin/api/odk/forms", { connector });
    expect(forms.status).toBe(200);
    expect(await forms.json()).toMatchObject({
      platform: "odk-central",
      forms: [{ id: "household", name: "Household survey", version: "v1" }],
    });

    const imported = await post("/admin/api/odk/import", { connector, formId: "household" });
    expect(imported.status).toBe(200);
    const importedBody = await imported.json();
    expect(importedBody).toMatchObject({
      sourceFormat: "xlsform",
      form: { id: "field-survey", title: "Field survey" },
    });
    expect(importedBody.form.metadata.extensions.odk).toMatchObject({ platform: "odk-central", formId: "household" });

    const submissions = await post("/admin/api/odk/submissions", { connector, formId: "household", top: 5 });
    expect(submissions.status).toBe(200);
    expect(await submissions.json()).toMatchObject({
      total: 1,
      submissions: [{ id: "uuid:1", values: { name: "Ada" } }],
    });

    const invalid = await post("/admin/api/odk/forms", { connector: { platform: "odk-central", baseUrl: "ftp://bad" } });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error.code).toBe("invalid_odk_config");
  });
});
