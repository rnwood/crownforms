import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCrownFormsHost,
  type CrownFormsHost,
  type CrownFormsHostOptions,
} from "../src";
import { sampleForm } from "./fixtures";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-admin-"));
  directories.push(directory);
  return directory;
}

function createTestHost(overrides: Partial<CrownFormsHostOptions> = {}) {
  const directory = tempDirectory();
  const databasePath = overrides.databasePath ?? path.join(directory, "host.sqlite");
  let now = new Date("2026-12-22T12:00:00.000Z");
  const onAction = vi.fn(async () => undefined);
  const onSubmit = vi.fn(async () => ({ reference: "HOST-123", message: "Received by host." }));
  const { service: serviceOverrides, ...rest } = overrides;
  const host = createCrownFormsHost({
    databasePath,
    backupDirectory: path.join(directory, "backups"),
    outbox: {
      autoStart: false,
      batchSize: 10,
      leaseMs: 1000,
      maxAttempts: 3,
      baseDelayMs: 100,
      maxDelayMs: 1000,
    },
    retention: { autoStart: false, draftMaxAgeMs: 1000, submittedMaxAgeMs: false },
    ...rest,
    onAction: rest.onAction ?? onAction,
    service: {
      now: () => now,
      onSubmit,
      context: () => ({ tokens: { caseRef: "CASE-1" } }),
      ...serviceOverrides,
    },
  });
  hosts.push(host);
  return {
    host,
    directory,
    databasePath,
    onAction,
    onSubmit,
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
    },
  };
}

function cookiePair(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected a Set-Cookie header.");
  return setCookie.split(";")[0]!;
}

async function call(
  baseUrl: string,
  pathname: string,
  init: RequestInit = {},
  cookie?: string,
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (cookie) headers.set("cookie", cookie);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  return fetch(`${baseUrl}${pathname}`, { ...init, headers });
}

async function adminLogin(baseUrl: string, prefix = ""): Promise<string> {
  const response = await call(baseUrl, `${prefix}/admin/api/login`, {
    method: "POST",
    body: JSON.stringify({ displayName: "Ada Admin" }),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

async function completeByService(host: CrownFormsHost, principal = { id: "alice" }) {
  const created = await host.service.createSession("benefits", principal);
  const sessionId = created.view.sessionId;
  let revision = created.view.revision;
  revision = (await host.service.applyInputs(sessionId, principal, revision, { name: "Ada" })).session.revision;
  revision = (await host.service.navigate(sessionId, principal, revision, "next")).session.revision;
  revision = (await host.service.applyInputs(sessionId, principal, revision, { agree: true })).session.revision;
  revision = (await host.service.navigate(sessionId, principal, revision, "next")).session.revision;
  const submitted = await host.service.submit(sessionId, principal, revision, "idem-service");
  return { sessionId, submitted };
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

describe("default host admin", () => {
  it("serves admin SPA routes and runs the fake role login/logout flow", async () => {
    const { host } = createTestHost();
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;

    const page = await call(baseUrl, "/admin");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(await page.text()).toContain("<title>CrownForms admin</title>");
    expect((await call(baseUrl, "/admin/forms", { method: "GET" })).status).toBe(200);
    expect((await call(baseUrl, "/admin/api/session")).status).toBe(200);

    const anonymousSession = (await (await call(baseUrl, "/admin/api/session")).json()) as {
      authenticated: boolean;
      roles?: unknown;
      fakeLogin: boolean;
      providers?: Array<{ id: string; type: string }>;
    };
    expect(anonymousSession.authenticated).toBe(false);
    expect(anonymousSession.fakeLogin).toBe(true);
    expect(anonymousSession.roles).toBeUndefined();
    expect(anonymousSession.providers?.map((provider) => provider.id)).toContain("fake");

    const unauth = await call(baseUrl, "/admin/api/overview");
    expect(unauth.status).toBe(401);
    expect(((await unauth.json()) as { error: { code: string } }).error.code).toBe("unauthenticated");

    const badLogin = await call(baseUrl, "/admin/api/login", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(badLogin.status).toBe(400);
    expect(((await badLogin.json()) as { error: { code: string } }).error.code).toBe("invalid_name");
    expect(badLogin.headers.get("set-cookie")).toBeNull();

    const login = await call(baseUrl, "/admin/api/login", {
      method: "POST",
      body: JSON.stringify({ displayName: "Ada Admin" }),
    });
    expect(login.status).toBe(200);
    const setCookie = login.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("crownforms_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    const cookie = cookiePair(login);
    const loginBody = (await login.json()) as {
      authenticated: boolean;
      user: { displayName: string; globalAdmin: boolean; permissions: string[] };
    };
    expect(loginBody).toMatchObject({
      authenticated: true,
      user: { displayName: "Ada Admin", globalAdmin: true, permissions: ["*"] },
    });

    // A fake user who is not a Global Admin has no admin console permissions by default.
    const nonAdminLogin = await call(baseUrl, "/admin/api/login", {
      method: "POST",
      body: JSON.stringify({ displayName: "Scoped User", globalAdmin: false }),
    });
    expect(nonAdminLogin.status).toBe(200);
    const nonAdminCookie = cookiePair(nonAdminLogin);
    const nonAdminBody = (await nonAdminLogin.json()) as {
      user: { globalAdmin: boolean; permissions: string[] };
    };
    expect(nonAdminBody.user).toMatchObject({ globalAdmin: false, permissions: [] });
    expect((await call(baseUrl, "/admin/api/overview", {}, nonAdminCookie)).status).toBe(403);

    const authedSession = (await (await call(baseUrl, "/admin/api/session", {}, cookie)).json()) as {
      authenticated: boolean;
      user: { displayName: string };
    };
    expect(authedSession.authenticated).toBe(true);
    expect(authedSession.user.displayName).toBe("Ada Admin");

    const overview = await call(baseUrl, "/admin/api/overview", {}, cookie);
    expect(overview.status).toBe(200);
    const overviewBody = (await overview.json()) as {
      forms: number;
      sessions: { total: number };
      submissions: number;
      outbox: { failed: number };
      database: { path: string };
    };
    expect(overviewBody.forms).toBe(1);
    expect(overviewBody.sessions.total).toBe(0);
    expect(overviewBody.submissions).toBe(0);
    expect(overviewBody.outbox.failed).toBe(0);
    expect(overviewBody.database.path).toContain("host.sqlite");

    const logout = await call(baseUrl, "/admin/api/logout", { method: "POST" }, cookie);
    expect(logout.status).toBe(200);
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await call(baseUrl, "/admin/api/overview", {}, cookie)).status).toBe(401);
    const afterLogout = (await (await call(baseUrl, "/admin/api/session", {}, cookie)).json()) as {
      authenticated: boolean;
    };
    expect(afterLogout.authenticated).toBe(false);
  });

  it("disables admin routes when admin is false", async () => {
    const { host } = createTestHost({ admin: false });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    expect((await call(baseUrl, "/admin")).status).toBe(404);
    expect((await call(baseUrl, "/admin/api/session")).status).toBe(404);
    expect((await call(baseUrl, "/healthz")).status).toBe(200);
  });

  it("manages published forms, versions, activation and validation errors", async () => {
    const { host } = createTestHost();
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);

    const listResponse = await call(baseUrl, "/admin/api/forms", {}, cookie);
    expect(listResponse.status).toBe(200);
    const list = (await listResponse.json()) as {
      forms: Array<{
        id: string;
        title: string;
        currentVersion: string;
        versionCount: number;
        fields: number;
        flow: {
          start: string | null;
          stageCount: number;
          formStageCount: number;
          confirmationStageCount: number;
          actionCount: number;
          isMultiStage: boolean;
          hasBranching: boolean;
          stages: Array<{ id: string; title: string; type: string; sectionId?: string; actions: Array<{ id?: string; type: string }> }>;
        };
      }>;
    };
    expect(list.forms).toHaveLength(1);
    expect(list.forms[0]).toMatchObject({
      id: "benefits",
      title: "Benefits application",
      currentVersion: "v1",
      versionCount: 1,
      fields: 7,
      flow: {
        start: "step-details",
        stageCount: 3,
        formStageCount: 2,
        confirmationStageCount: 1,
        actionCount: 1,
        isMultiStage: true,
        hasBranching: false,
      },
    });
    expect(list.forms[0]!.flow.stages.map((stage) => `${stage.type}:${stage.title}`)).toEqual([
      "form:Details",
      "form:Confirm",
      "confirmation:Done",
    ]);
    expect(list.forms[0]!.flow.stages[2]!.actions).toEqual([
      expect.objectContaining({ id: "notify", type: "email" }),
    ]);

    const detailResponse = await call(baseUrl, "/admin/api/forms/benefits", {}, cookie);
    expect(detailResponse.status).toBe(200);
    const detail = (await detailResponse.json()) as {
      selectedVersion: string;
      definition: { title: string };
      versions: Array<{ version: string; isCurrent: boolean; flow: { stageCount: number; actionCount: number } }>;
    };
    expect(detail.selectedVersion).toBe("v1");
    expect(detail.definition.title).toBe("Benefits application");
    expect(detail.versions).toEqual([
      expect.objectContaining({
        version: "v1",
        isCurrent: true,
        flow: expect.objectContaining({ stageCount: 3, actionCount: 1 }),
      }),
    ]);

    const v2Definition = { ...sampleForm(), title: "Benefits application v2" };
    const publish = await call(baseUrl, "/admin/api/forms/publish", {
      method: "POST",
      body: JSON.stringify({ definition: v2Definition, version: "v2" }),
    }, cookie);
    expect(publish.status).toBe(201);
    const publishBody = (await publish.json()) as {
      published: { formId: string; version: string; hash: string; publishedAt: string };
      form: { currentVersion: string; versionCount: number; title: string };
    };
    expect(publishBody.published).toMatchObject({ formId: "benefits", version: "v2" });
    expect(publishBody.form).toMatchObject({ currentVersion: "v2", versionCount: 2, title: "Benefits application v2" });

    const duplicate = await call(baseUrl, "/admin/api/forms/publish", {
      method: "POST",
      body: JSON.stringify({ definition: { ...v2Definition, title: "Different content" }, version: "v2" }),
    }, cookie);
    expect(duplicate.status).toBe(409);
    expect(((await duplicate.json()) as { error: { code: string } }).error.code).toBe("version_exists");

    const invalid = await call(baseUrl, "/admin/api/forms/publish", {
      method: "POST",
      body: JSON.stringify({ definition: { hello: "world" }, version: "v3" }),
    }, cookie);
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as { error: { code: string } }).error.code).toBe("invalid_definition");

    const badJson = await call(baseUrl, "/admin/api/forms/publish", {
      method: "POST",
      body: "{",
    }, cookie);
    expect(badJson.status).toBe(400);
    expect(((await badJson.json()) as { error: { code: string } }).error.code).toBe("invalid_json");

    // Activate the older version; new sessions pin the newly-current version.
    const activate = await call(baseUrl, "/admin/api/forms/benefits/versions/v1/activate", { method: "POST" }, cookie);
    expect(activate.status).toBe(200);
    expect(((await activate.json()) as { form: { currentVersion: string } }).form.currentVersion).toBe("v1");
    const currentDetail = (await (await call(baseUrl, "/admin/api/forms/benefits", {}, cookie)).json()) as {
      selectedVersion: string;
      definition: { title: string };
      form: { currentVersion: string };
      versions: Array<{ version: string; isCurrent: boolean }>;
    };
    expect(currentDetail.selectedVersion).toBe("v1");
    expect(currentDetail.definition.title).toBe("Benefits application");
    expect(currentDetail.form.currentVersion).toBe("v1");
    expect(currentDetail.versions).toHaveLength(2);
    expect(currentDetail.versions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ version: "v2", isCurrent: false }),
        expect.objectContaining({ version: "v1", isCurrent: true }),
      ]),
    );

    const oldDetail = (await (
      await call(baseUrl, "/admin/api/forms/benefits?version=v2", {}, cookie)
    ).json()) as { selectedVersion: string; definition: { title: string } };
    expect(oldDetail.selectedVersion).toBe("v2");
    expect(oldDetail.definition.title).toBe("Benefits application v2");

    const pinned = await host.service.createSession("benefits", { id: "alice" });
    expect(pinned.view.formVersion).toBe("v1");

    expect((await call(baseUrl, "/admin/api/forms/missing", {}, cookie)).status).toBe(404);
    expect((await call(baseUrl, "/admin/api/forms/benefits/versions/missing/activate", { method: "POST" }, cookie)).status).toBe(404);
  });

  it("lists submissions/sessions, retries failed outbox events and runs maintenance actions", async () => {
    const onAction = vi.fn().mockRejectedValueOnce(new Error("smtp down")).mockResolvedValue(undefined);
    const { host, advance } = createTestHost({
      onAction,
      outbox: {
        autoStart: false,
        batchSize: 10,
        leaseMs: 1000,
        maxAttempts: 1,
        baseDelayMs: 100,
        maxDelayMs: 1000,
      },
    });
    await host.publishForm(sampleForm(), { version: "v1" });
    const completed = await completeByService(host);
    expect(completed.submitted.ok).toBe(true);
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);

    const overview = (await (await call(baseUrl, "/admin/api/overview", {}, cookie)).json()) as {
      forms: number;
      sessions: { total: number; draft: number; submitted: number };
      submissions: number;
      outbox: { pending: number; failed: number };
    };
    expect(overview).toMatchObject({
      forms: 1,
      sessions: { total: 1, draft: 0, submitted: 1 },
      submissions: 1,
      outbox: { pending: 1, failed: 0 },
    });

    const submissionsResponse = await call(baseUrl, "/admin/api/submissions", {}, cookie);
    expect(submissionsResponse.status).toBe(200);
    const submissions = (await submissionsResponse.json()) as {
      total: number;
      items: Array<{ sessionId: string; reference: string; formTitle?: string; formVersion: string }>;
    };
    expect(submissions.total).toBe(1);
    expect(submissions.items[0]).toMatchObject({
      sessionId: completed.sessionId,
      reference: "HOST-123",
      formTitle: "Benefits application",
      formVersion: "v1",
    });
    const filtered = (await (
      await call(baseUrl, "/admin/api/submissions?formId=other", {}, cookie)
    ).json()) as { total: number; items: unknown[] };
    expect(filtered).toMatchObject({ total: 0, items: [] });

    const submissionDetail = await call(baseUrl, `/admin/api/submissions/${completed.sessionId}`, {}, cookie);
    expect(submissionDetail.status).toBe(200);
    const detailBody = (await submissionDetail.json()) as {
      submission: { reference: string; payload: { values: Record<string, unknown> } };
      formTitle: string;
    };
    expect(detailBody.submission.reference).toBe("HOST-123");
    expect(detailBody.submission.payload.values.name).toBe("Ada");
    expect(detailBody.formTitle).toBe("Benefits application");
    expect((await call(baseUrl, "/admin/api/submissions/missing", {}, cookie)).status).toBe(404);

    const sessions = (await (await call(baseUrl, "/admin/api/sessions", {}, cookie)).json()) as {
      total: number;
      items: Array<{ id: string; status: string; formTitle?: string }>;
    };
    expect(sessions.total).toBe(1);
    expect(sessions.items[0]).toMatchObject({
      id: completed.sessionId,
      status: "submitted",
      formTitle: "Benefits application",
    });
    expect((await call(baseUrl, "/admin/api/sessions?status=draft", {}, cookie)).status).toBe(200);
    expect((await call(baseUrl, "/admin/api/sessions?status=bad", {}, cookie)).status).toBe(400);

    const outboxPending = (await (await call(baseUrl, "/admin/api/outbox", {}, cookie)).json()) as {
      counts: { pending: number; failed: number };
      items: Array<{ id: string; status: string; action?: { type?: string; title?: string } }>;
    };
    expect(outboxPending.counts.pending).toBe(1);
    expect(outboxPending.items[0]).toMatchObject({
      status: "pending",
      action: { type: "email", title: "Notify team" },
    });
    const eventId = outboxPending.items[0]!.id;

    const processFailure = await call(baseUrl, "/admin/api/outbox/process", { method: "POST" }, cookie);
    expect(processFailure.status).toBe(200);
    expect((await processFailure.json()) as { processed: number }).toEqual({ processed: 0 });
    expect(onAction).toHaveBeenCalledTimes(1);
    const failedList = (await (await call(baseUrl, "/admin/api/outbox?status=failed", {}, cookie)).json()) as {
      counts: { pending: number; failed: number };
      items: Array<{ id: string; attempts: number; lastError?: string }>;
    };
    expect(failedList.counts).toMatchObject({ pending: 0, failed: 1 });
    expect(failedList.items[0]).toMatchObject({ id: eventId, attempts: 1, lastError: "smtp down" });

    const retry = await call(baseUrl, `/admin/api/outbox/${encodeURIComponent(eventId)}/retry`, { method: "POST" }, cookie);
    expect(retry.status).toBe(200);
    const pendingAfterRetry = (await (await call(baseUrl, "/admin/api/outbox?status=pending", {}, cookie)).json()) as {
      items: Array<{ id: string; attempts: number }>;
    };
    expect(pendingAfterRetry.items[0]).toMatchObject({ id: eventId, attempts: 0 });

    const processSuccess = await call(baseUrl, "/admin/api/outbox/process", { method: "POST" }, cookie);
    expect((await processSuccess.json()) as { processed: number }).toEqual({ processed: 1 });
    expect(onAction).toHaveBeenCalledTimes(2);
    expect((await call(baseUrl, `/admin/api/outbox/${encodeURIComponent(eventId)}/retry`, { method: "POST" }, cookie)).status).toBe(409);

    // Admin-created draft session then retention cleanup through maintenance.
    const draft = await host.service.createSession("benefits", { id: "bob" });
    advance(2000);
    const prune = await call(baseUrl, "/admin/api/maintenance/prune-sessions", { method: "POST" }, cookie);
    expect(prune.status).toBe(200);
    expect((await prune.json()) as { removed: number }).toEqual({ removed: 1 });
    await expect(host.service.getSession(draft.view.sessionId, { id: "bob" })).rejects.toMatchObject({ status: 404 });

    const backup = await call(baseUrl, "/admin/api/maintenance/backup", { method: "POST" }, cookie);
    expect(backup.status).toBe(200);
    const backupBody = (await backup.json()) as { path: string; filename: string; sizeBytes: number };
    expect(backupBody.filename).toMatch(/^crownforms-.*\.sqlite$/);
    expect(backupBody.sizeBytes).toBeGreaterThan(0);
    expect(fs.existsSync(backupBody.path)).toBe(true);
    expect(backupBody.path).toContain(path.join("backups", "crownforms-"));
  });

  it("mounts admin pages and APIs under basePath with a scoped admin cookie", async () => {
    const { host } = createTestHost({ basePath: "/crownforms" });
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;

    expect((await call(baseUrl, "/admin")).status).toBe(404);
    const page = await call(baseUrl, "/crownforms/admin/forms");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("/crownforms/assets/host-client.js");
    expect((await call(baseUrl, "/crownforms/admin/api/session")).status).toBe(200);
    expect((await call(baseUrl, "/admin/api/session")).status).toBe(404);

    const cookie = await adminLogin(baseUrl, "/crownforms");
    expect(cookie).toMatch(/^crownforms_session=/);
    const login = await call(baseUrl, "/crownforms/admin/api/login", {
      method: "POST",
      body: JSON.stringify({ displayName: "Other Admin" }),
    });
    expect(login.headers.get("set-cookie")).toContain("Path=/crownforms");
    expect((await call(baseUrl, "/crownforms/admin/api/overview", {}, cookie)).status).toBe(200);
  });

  it("expires fake admin sessions according to the configured TTL", async () => {
    let now = new Date("2026-12-22T12:00:00.000Z");
    const { host } = createTestHost({
      admin: { sessionTtlMs: 1000 },
      service: { now: () => now },
    });
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminLogin(baseUrl);
    expect((await call(baseUrl, "/admin/api/overview", {}, cookie)).status).toBe(200);
    now = new Date(now.getTime() + 1500);
    expect((await call(baseUrl, "/admin/api/overview", {}, cookie)).status).toBe(401);
    expect((await call(baseUrl, "/admin/api/session", {}, cookie)).status).toBe(200);
  });
});
