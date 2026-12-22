import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCrownFormsHost, type CrownFormsHost, type CrownFormsHostOptions } from "../src";
import { sampleForm } from "./fixtures";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];
const servers: http.Server[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-auth-"));
  directories.push(directory);
  return directory;
}

function createHost(overrides: Partial<CrownFormsHostOptions> = {}) {
  const directory = tempDirectory();
  const host = createCrownFormsHost({
    databasePath: path.join(directory, "host.sqlite"),
    backupDirectory: path.join(directory, "backups"),
    outbox: false,
    retention: false,
    ...overrides,
  });
  hosts.push(host);
  return { host, directory };
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    try {
      await host.close();
    } catch {
      // Ignore cleanup failures.
    }
  }
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function cookiePair(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected a Set-Cookie header.");
  return setCookie.split(";")[0]!;
}

function otherForm() {
  return { ...sampleForm(), id: "other", name: "other", title: "Other form" };
}

function thirdForm() {
  return { ...sampleForm(), id: "third", name: "third", title: "Third form" };
}

async function adminLogin(baseUrl: string, displayName = "Ada Admin"): Promise<string> {
  const response = await fetch(`${baseUrl}/admin/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName }),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

async function publicFakeLogin(baseUrl: string, displayName: string, returnTo = "/"): Promise<{ cookie: string }> {
  const response = await fetch(`${baseUrl}/auth/fake`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ displayName, returnTo }).toString(),
  });
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe(returnTo);
  return { cookie: cookiePair(response) };
}

async function jsonRequest(
  baseUrl: string,
  pathname: string,
  options: { method?: string; cookie?: string; body?: unknown } = {},
): Promise<{ response: Response; body: Record<string, unknown> }> {
  const headers = new Headers();
  if (options.cookie) headers.set("cookie", options.cookie);
  if (options.body !== undefined) headers.set("content-type", "application/json");
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await response.text();
  return { response, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

describe("login, built-in principals and scoped access control", () => {
  it("requires login by default and allows opt-in anonymous completion or an Anonymous Users grant", async () => {
    const { host } = createHost();
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;

    const pageRedirect = await fetch(`${baseUrl}/forms/benefits`, { redirect: "manual" });
    expect(pageRedirect.status).toBe(302);
    expect(pageRedirect.headers.get("location")).toBe("/login?returnTo=%2Fforms%2Fbenefits");
    const loginPage = await fetch(`${baseUrl}/login?returnTo=%2Fforms%2Fbenefits`);
    expect(loginPage.status).toBe(200);
    const loginHtml = await loginPage.text();
    expect(loginHtml).toContain('"page":"login"');
    expect(loginHtml).toContain('"id":"fake"');

    const deniedSession = await fetch(`${baseUrl}/v1/forms/benefits/sessions`, { method: "POST" });
    expect(deniedSession.status).toBe(401);
    expect(((await deniedSession.json()) as { error: { code: string } }).error.code).toBe("login_required");
    expect((await fetch(`${baseUrl}/v1/forms/benefits/current`)).status).toBe(401);
    const deniedEmbed = await fetch(`${baseUrl}/embed/api/v1/forms/benefits/sessions`, { method: "POST" });
    expect(deniedEmbed.status).toBe(401);

    const embedPage = await fetch(`${baseUrl}/embed/forms/benefits`);
    expect(embedPage.status).toBe(200);
    expect(await embedPage.text()).toContain('"requireLogin":true');

    const { cookie } = await publicFakeLogin(baseUrl, "Public User", "/forms/benefits");
    const sessionInfo = await fetch(`${baseUrl}/auth/session`, { headers: { cookie } });
    const sessionBody = (await sessionInfo.json()) as { authenticated: boolean; user: { id: string; displayName: string } };
    expect(sessionBody.authenticated).toBe(true);
    expect(sessionBody.user.displayName).toBe("Public User");

    const allowedPage = await fetch(`${baseUrl}/forms/benefits`, { headers: { cookie }, redirect: "manual" });
    expect(allowedPage.status).toBe(200);
    const created = await fetch(`${baseUrl}/v1/forms/benefits/sessions`, { method: "POST", headers: { cookie } });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { view: { sessionId: string } };
    expect((await fetch(`${baseUrl}/v1/forms/benefits/sessions`, { method: "POST" })).status).toBe(401);
    const ownerRecord = await host.store.getSession(createdBody.view.sessionId);
    expect(ownerRecord?.ownerId).toBe(`user:${sessionBody.user.id}`);

    const adminCookie = await adminLogin(baseUrl);

    // A form-scope grant to the built-in Anonymous Users team allows public completion.
    const anonymousGrant = await jsonRequest(baseUrl, "/admin/api/permissions", {
      method: "POST",
      cookie: adminCookie,
      body: {
        scopeType: "form",
        scopeId: "benefits",
        subjectType: "team",
        subjectId: "anonymous",
        permission: "forms.complete",
      },
    });
    expect(anonymousGrant.response.status).toBe(201);
    expect((await fetch(`${baseUrl}/v1/forms/benefits/sessions`, { method: "POST" })).status).toBe(201);
    const anonymousEmbed = await fetch(`${baseUrl}/embed/forms/benefits`);
    expect(await anonymousEmbed.text()).not.toContain('"requireLogin":true');

    const removed = await jsonRequest(baseUrl, `/admin/api/permissions/${(anonymousGrant.body.grant as { id: string }).id}`, {
      method: "DELETE",
      cookie: adminCookie,
    });
    expect(removed.response.status).toBe(200);
    expect((await fetch(`${baseUrl}/v1/forms/benefits/sessions`, { method: "POST" })).status).toBe(401);

    // Per-form anonymous settings have been removed: the legacy property is ignored
    // and completion is controlled only by grants to the Anonymous Users team.
    const ignoredSetting = await jsonRequest(baseUrl, "/admin/api/forms/benefits/access", {
      method: "PATCH",
      cookie: adminCookie,
      body: { allowAnonymous: true },
    });
    expect(ignoredSetting.response.status).toBe(200);
    expect(ignoredSetting.body.settings).toMatchObject({ formId: "benefits", containerId: null });
    expect(ignoredSetting.body.settings).not.toHaveProperty("allowAnonymous");
    expect((await fetch(`${baseUrl}/v1/forms/benefits/sessions`, { method: "POST" })).status).toBe(401);

    // A top-level grant to Anonymous Users also allows anonymous completion.
    const globalAnonymousGrant = await jsonRequest(baseUrl, "/admin/api/permissions", {
      method: "POST",
      cookie: adminCookie,
      body: {
        scopeType: "global",
        scopeId: "global",
        subjectType: "team",
        subjectId: "anonymous",
        permission: "forms.complete",
      },
    });
    expect(globalAnonymousGrant.response.status).toBe(201);
    expect((await fetch(`${baseUrl}/forms/benefits`, { redirect: "manual" })).status).toBe(200);
    expect((await fetch(`${baseUrl}/v1/forms/benefits/sessions`, { method: "POST" })).status).toBe(201);
    const anonymousEmbedAfter = await fetch(`${baseUrl}/embed/forms/benefits`);
    expect(await anonymousEmbedAfter.text()).not.toContain('"requireLogin":true');
    const globalRemoved = await jsonRequest(
      baseUrl,
      `/admin/api/permissions/${(globalAnonymousGrant.body.grant as { id: string }).id}`,
      { method: "DELETE", cookie: adminCookie },
    );
    expect(globalRemoved.response.status).toBe(200);
    expect((await fetch(`${baseUrl}/v1/forms/benefits/sessions`, { method: "POST" })).status).toBe(401);
  });

  it("enforces built-in teams, implicit IdP membership and container, team and per-form grants", async () => {
    const { host } = createHost();
    await host.publishForm(sampleForm(), { version: "v1" });
    await host.publishForm(otherForm(), { version: "v1" });
    await host.publishForm(thirdForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const adminCookie = await adminLogin(baseUrl);

    const bobSession = host.auth.loginFake({
      displayName: "Bob Builder",
      email: "bob@example.gov.uk",
      providerRoles: ["housing-officer"],
    });
    const bobCookie = `crownforms_session=${encodeURIComponent(bobSession.token)}`;
    const bob = bobSession.user;
    host.auth.loginFake({ displayName: "Sue Other", providerRoles: ["other"] });

    // Authenticated user has no privileges by default.
    expect((await jsonRequest(baseUrl, "/admin/api/overview", { cookie: bobCookie })).response.status).toBe(403);

    // Granting admin.access to a built-in principal (All Authenticated Users) reaches every signed-in user.
    const authenticatedAdmin = await jsonRequest(baseUrl, "/admin/api/permissions", {
      method: "POST",
      cookie: adminCookie,
      body: {
        scopeType: "global",
        scopeId: "global",
        subjectType: "team",
        subjectId: "authenticated",
        permission: "admin.access",
      },
    });
    expect(authenticatedAdmin.response.status).toBe(201);
    expect((await jsonRequest(baseUrl, "/admin/api/overview", { cookie: bobCookie })).response.status).toBe(200);
    expect((await jsonRequest(baseUrl, "/admin/api/forms", { cookie: bobCookie })).body.forms).toEqual([]);

    // Global Admin is implicit and cannot be a grant subject.
    const globalAdminGrant = await jsonRequest(baseUrl, "/admin/api/permissions", {
      method: "POST",
      cookie: adminCookie,
      body: {
        scopeType: "global",
        scopeId: "global",
        subjectType: "team",
        subjectId: "global-admin",
        permission: "forms.read",
      },
    });
    expect(globalAdminGrant.response.status).toBe(400);
    expect((globalAdminGrant.body.error as { code: string }).code).toBe("invalid_subject");

    // A custom team with no explicit members but an implicit IdP + role-claim rule.
    const teamResponse = await jsonRequest(baseUrl, "/admin/api/teams", {
      method: "POST",
      cookie: adminCookie,
      body: {
        name: "Housing team",
        description: "Housing forms",
        memberIds: [],
        implicitEnabled: true,
        implicitProviderIds: ["fake"],
        implicitRoleClaim: "housing-officer",
      },
    });
    expect(teamResponse.response.status).toBe(201);
    const team = teamResponse.body.team as {
      id: string;
      memberIds: string[];
      implicitEnabled: boolean;
      implicitProviderIds: string[];
      implicitRoleClaim?: string;
    };
    expect(team).toMatchObject({
      id: "housing-team",
      memberIds: [],
      implicitEnabled: true,
      implicitProviderIds: ["fake"],
      implicitRoleClaim: "housing-officer",
    });

    const usersResponse = await jsonRequest(baseUrl, "/admin/api/users", { cookie: adminCookie });
    const users = usersResponse.body.users as Array<{
      id: string;
      displayName: string;
      providerRoles: string[];
      teams: string[];
      globalAdmin: boolean;
    }>;
    const bobRecord = users.find((user) => user.id === bob.id);
    const sueRecord = users.find((user) => user.displayName === "Sue Other");
    expect(bobRecord).toMatchObject({ displayName: "Bob Builder", providerRoles: ["housing-officer"], globalAdmin: false });
    expect(bobRecord?.teams).toEqual(expect.arrayContaining(["authenticated", "housing-team"]));
    expect(sueRecord?.teams).toContain("authenticated");
    expect(sueRecord?.teams).not.toContain("housing-team");

    const container = await jsonRequest(baseUrl, "/admin/api/containers", {
      method: "POST",
      cookie: adminCookie,
      body: { name: "Housing", description: "Housing services" },
    });
    expect(container.response.status).toBe(201);
    const containerId = (container.body.container as { id: string }).id;

    const access = await jsonRequest(baseUrl, "/admin/api/forms/benefits/access", {
      method: "PATCH",
      cookie: adminCookie,
      body: { containerId },
    });
    expect(access.response.status).toBe(200);
    expect(access.body.settings).toMatchObject({ formId: "benefits", containerId });
    expect(access.body.settings).not.toHaveProperty("allowAnonymous");

    // Container grants to the implicitly-joined team.
    for (const permission of ["forms.read", "forms.write", "forms.publish"]) {
      const grant = await jsonRequest(baseUrl, "/admin/api/permissions", {
        method: "POST",
        cookie: adminCookie,
        body: { scopeType: "container", scopeId: containerId, subjectType: "team", subjectId: team.id, permission },
      });
      expect(grant.response.status).toBe(201);
    }
    // Item grant directly to Bob on another form.
    const itemGrant = await jsonRequest(baseUrl, "/admin/api/permissions", {
      method: "POST",
      cookie: adminCookie,
      body: { scopeType: "form", scopeId: "other", subjectType: "user", subjectId: bob.id, permission: "forms.read" },
    });
    expect(itemGrant.response.status).toBe(201);

    const invalidScopePermission = await jsonRequest(baseUrl, "/admin/api/permissions", {
      method: "POST",
      cookie: adminCookie,
      body: { scopeType: "form", scopeId: "other", subjectType: "user", subjectId: bob.id, permission: "operations.manage" },
    });
    expect(invalidScopePermission.response.status).toBe(400);
    expect((invalidScopePermission.body.error as { code: string }).code).toBe("invalid_permission");

    const visible = await jsonRequest(baseUrl, "/admin/api/forms", { cookie: bobCookie });
    expect(visible.response.status).toBe(200);
    expect((visible.body.forms as Array<{ id: string }>).map((form) => form.id).sort()).toEqual(["benefits", "other"]);
    expect((await jsonRequest(baseUrl, "/admin/api/forms/benefits", { cookie: bobCookie })).response.status).toBe(200);
    expect((await jsonRequest(baseUrl, "/admin/api/forms/other", { cookie: bobCookie })).response.status).toBe(200);
    expect((await jsonRequest(baseUrl, "/admin/api/forms/third", { cookie: bobCookie })).response.status).toBe(403);
    // Global access management still requires access.manage.
    expect((await jsonRequest(baseUrl, "/admin/api/users", { cookie: bobCookie })).response.status).toBe(403);

    const deniedPublishOutside = await jsonRequest(baseUrl, "/admin/api/forms/publish", {
      method: "POST",
      cookie: bobCookie,
      body: { definition: thirdForm(), version: "v2" },
    });
    expect(deniedPublishOutside.response.status).toBe(403);

    const allowedPublish = await jsonRequest(baseUrl, "/admin/api/forms/publish", {
      method: "POST",
      cookie: bobCookie,
      body: { definition: sampleForm(), version: "v2" },
    });
    expect(allowedPublish.response.status).toBe(201);

    const accessAgain = await jsonRequest(baseUrl, "/admin/api/forms/benefits/access", {
      method: "PATCH",
      cookie: bobCookie,
      body: { containerId },
    });
    expect(accessAgain.response.status).toBe(200);
    expect(accessAgain.body.settings).toMatchObject({ formId: "benefits", containerId });

    const grants = await jsonRequest(baseUrl, `/admin/api/permissions?scopeType=container&scopeId=${containerId}`, {
      cookie: adminCookie,
    });
    expect((grants.body.grants as Array<{ permission: string }>).map((grant) => grant.permission).sort()).toEqual([
      "forms.publish",
      "forms.read",
      "forms.write",
    ]);
    const readGrant = (grants.body.grants as Array<{ id: string; permission: string }>).find(
      (grant) => grant.permission === "forms.read",
    )!;
    const removed = await jsonRequest(baseUrl, `/admin/api/permissions/${readGrant.id}`, {
      method: "DELETE",
      cookie: adminCookie,
    });
    expect(removed.response.status).toBe(200);
    const afterRemoval = await jsonRequest(baseUrl, "/admin/api/forms", { cookie: bobCookie });
    expect((afterRemoval.body.forms as Array<{ id: string }>).map((form) => form.id)).toEqual(["other"]);
    expect((await jsonRequest(baseUrl, "/admin/api/forms/benefits", { cookie: bobCookie })).response.status).toBe(403);
    // Bob's direct form grant on "other" still works.
    expect((await jsonRequest(baseUrl, "/admin/api/forms/other", { cookie: bobCookie })).response.status).toBe(200);

    // Changing the role-claim rule immediately removes implicit membership and team-granted access.
    const updatedTeam = await jsonRequest(baseUrl, `/admin/api/teams/${team.id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { implicitRoleClaim: "manager" },
    });
    expect(updatedTeam.response.status).toBe(200);
    expect((updatedTeam.body.team as { implicitRoleClaim?: string }).implicitRoleClaim).toBe("manager");
    const afterRuleChange = await jsonRequest(baseUrl, "/admin/api/forms", { cookie: bobCookie });
    expect((afterRuleChange.body.forms as Array<{ id: string }>).map((form) => form.id)).toEqual(["other"]);

    // Built-in automatic teams cannot be edited or deleted.
    const editAuthenticated = await jsonRequest(baseUrl, "/admin/api/teams/authenticated", {
      method: "PATCH",
      cookie: adminCookie,
      body: { description: "changed" },
    });
    expect(editAuthenticated.response.status).toBe(400);
    const deleteAnonymous = await jsonRequest(baseUrl, "/admin/api/teams/anonymous", {
      method: "DELETE",
      cookie: adminCookie,
    });
    expect(deleteAnonymous.response.status).toBe(400);
  });

  it("manages Global Admin membership through the built-in team, user patch and configured emails", async () => {
    const { host } = createHost({ auth: { globalAdminEmails: ["boss@example.gov.uk"] } });
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const adminCookie = await adminLogin(baseUrl);

    const dave = host.auth.loginFake({ displayName: "Dave", email: "dave@example.gov.uk" });
    const daveCookie = `crownforms_session=${encodeURIComponent(dave.token)}`;
    expect(dave.user.globalAdmin).toBe(false);
    expect(dave.user.teams).toContain("authenticated");
    expect((await jsonRequest(baseUrl, "/admin/api/users", { cookie: daveCookie })).response.status).toBe(403);

    const promoted = await jsonRequest(baseUrl, `/admin/api/users/${dave.user.id}`, {
      method: "PATCH",
      cookie: adminCookie,
      body: { globalAdmin: true },
    });
    expect(promoted.response.status).toBe(200);
    expect(promoted.body.user).toMatchObject({ globalAdmin: true });
    expect((promoted.body.user as { teams: string[] }).teams).toEqual(expect.arrayContaining(["global-admin", "authenticated"]));
    expect((await jsonRequest(baseUrl, "/admin/api/users", { cookie: daveCookie })).response.status).toBe(200);
    expect((await jsonRequest(baseUrl, "/admin/api/users", { cookie: daveCookie })).body.users).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: dave.user.id, globalAdmin: true })]),
    );

    // Global Admin membership can also be edited from the built-in team's member list.
    const beforeTeamUpdate = await jsonRequest(baseUrl, "/admin/api/users", { cookie: adminCookie });
    const adaAdmin = (beforeTeamUpdate.body.users as Array<{ id: string; displayName: string }>).find(
      (user) => user.displayName === "Ada Admin",
    );
    expect(adaAdmin).toBeDefined();
    const teamUpdate = await jsonRequest(baseUrl, "/admin/api/teams/global-admin", {
      method: "PATCH",
      cookie: adminCookie,
      body: { memberIds: [adaAdmin!.id] },
    });
    expect(teamUpdate.response.status).toBe(200);
    expect((teamUpdate.body.team as { memberIds: string[] }).memberIds).toEqual([adaAdmin!.id]);
    expect((await jsonRequest(baseUrl, "/admin/api/users", { cookie: daveCookie })).response.status).toBe(403);

    const boss = host.auth.loginFake({ displayName: "Boss", email: "boss@example.gov.uk" });
    expect(boss.user.globalAdmin).toBe(true);
    const bossCookie = `crownforms_session=${encodeURIComponent(boss.token)}`;
    expect((await jsonRequest(baseUrl, "/admin/api/users", { cookie: bossCookie })).response.status).toBe(200);

    // Fake admin login can opt out of Global Admin for testing scoped access.
    const nonAdminLogin = await jsonRequest(baseUrl, "/admin/api/login", {
      method: "POST",
      body: { displayName: "Non Admin", globalAdmin: false },
    });
    expect(nonAdminLogin.response.status).toBe(200);
    expect(nonAdminLogin.body.user).toMatchObject({ displayName: "Non Admin", globalAdmin: false, permissions: [] });
    const nonAdminCookie = cookiePair(nonAdminLogin.response);
    expect((await jsonRequest(baseUrl, "/admin/api/overview", { cookie: nonAdminCookie })).response.status).toBe(403);
    const nonAdminUsers = await jsonRequest(baseUrl, "/admin/api/users", { cookie: adminCookie });
    const nonAdminRecord = (nonAdminUsers.body.users as Array<{ displayName: string; teams: string[] }>).find(
      (user) => user.displayName === "Non Admin",
    );
    expect(nonAdminRecord?.teams).toContain("authenticated");
    expect(nonAdminRecord?.teams).not.toContain("global-admin");
  });

  it("configures identity providers without default roles and completes an OIDC login with implicit team membership", async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "mock-key", use: "sig", alg: "RS256" };
    let nonce = "";
    const idTokenFor = (issuer: string): string => {
      const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "mock-key" })).toString("base64url");
      const now = Math.floor(Date.now() / 1000);
      const payload = Buffer.from(
        JSON.stringify({
          iss: issuer,
          sub: "oidc-user-1",
          aud: "client-1",
          exp: now + 600,
          iat: now,
          nonce,
          email: "ada@example.gov.uk",
          name: "Ada OIDC",
          roles: ["viewer", "editor"],
        }),
      ).toString("base64url");
      const signature = crypto.sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey).toString("base64url");
      return `${header}.${payload}.${signature}`;
    };
    const mockServer = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/jwks") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ keys: [jwk] }));
        return;
      }
      if (url.pathname === "/token" && req.method === "POST") {
        const chunks: Buffer[] = [];
        req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        req.on("end", () => {
          const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
          res.writeHead(200, { "content-type": "application/json" });
          if (form.get("code") !== "test-code" || form.get("client_secret") !== "secret-1" || !form.get("code_verifier")) {
            res.end(JSON.stringify({ error: "invalid_grant" }));
            return;
          }
          const issuer = `http://127.0.0.1:${mockPort}/issuer`;
          res.end(JSON.stringify({ access_token: "access-1", token_type: "Bearer", id_token: idTokenFor(issuer) }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
    servers.push(mockServer);
    const address = mockServer.address();
    const mockPort = typeof address === "object" && address ? address.port : 0;
    const mockOrigin = `http://127.0.0.1:${mockPort}`;
    const issuer = `${mockOrigin}/issuer`;

    const { host } = createHost();
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const adminCookie = await adminLogin(baseUrl);

    const providers = await jsonRequest(baseUrl, "/admin/api/providers", { cookie: adminCookie });
    expect(providers.response.status).toBe(200);
    const seeded = providers.body.providers as Array<Record<string, unknown>>;
    expect(seeded.map((provider) => provider.id)).toEqual(
      expect.arrayContaining(["fake", "oidc", "google", "microsoft-consumer", "entra-id", "apple"]),
    );
    expect(seeded.find((provider) => provider.id === "fake")).toMatchObject({ enabled: true, system: true });
    expect(seeded.every((provider) => !("clientSecret" in provider))).toBe(true);
    expect(seeded.every((provider) => !("defaultRoles" in provider))).toBe(true);

    const googleUpdate = await jsonRequest(baseUrl, "/admin/api/providers/google", {
      method: "PATCH",
      cookie: adminCookie,
      body: {
        type: "google",
        label: "Google",
        enabled: false,
        clientId: "google-client",
        clientSecret: "google-secret",
        defaultRoles: ["ignored-legacy-value"],
      },
    });
    expect(googleUpdate.response.status).toBe(200);
    expect(googleUpdate.body.provider).toMatchObject({
      id: "google",
      clientId: "google-client",
      clientSecretSet: true,
    });
    expect(googleUpdate.body.provider).not.toHaveProperty("defaultRoles");
    expect(googleUpdate.body.provider).not.toHaveProperty("clientSecret");
    expect(
      (await jsonRequest(baseUrl, "/admin/api/providers/google", { method: "DELETE", cookie: adminCookie })).response.status,
    ).toBe(400);

    const custom = await jsonRequest(baseUrl, "/admin/api/providers", {
      method: "POST",
      cookie: adminCookie,
      body: {
        id: "mock",
        type: "oidc",
        label: "Mock OIDC",
        enabled: true,
        clientId: "client-1",
        clientSecret: "secret-1",
        issuer,
        authorizationEndpoint: `${mockOrigin}/authorize`,
        tokenEndpoint: `${mockOrigin}/token`,
        jwksUri: `${mockOrigin}/jwks`,
        scopes: ["openid", "email", "profile"],
      },
    });
    expect(custom.response.status).toBe(201);

    // Team matched implicitly by OIDC provider and the "editor" role claim.
    const teamResponse = await jsonRequest(baseUrl, "/admin/api/teams", {
      method: "POST",
      cookie: adminCookie,
      body: {
        name: "OIDC editors",
        description: "Editors from the mock provider",
        memberIds: [],
        implicitEnabled: true,
        implicitProviderIds: ["mock"],
        implicitRoleClaim: "editor",
      },
    });
    expect(teamResponse.response.status).toBe(201);
    const teamId = (teamResponse.body.team as { id: string }).id;
    for (const permission of ["admin.access", "forms.read"]) {
      const grant = await jsonRequest(baseUrl, "/admin/api/permissions", {
        method: "POST",
        cookie: adminCookie,
        body: { scopeType: "global", scopeId: "global", subjectType: "team", subjectId: teamId, permission },
      });
      expect(grant.response.status).toBe(201);
    }

    const start = await fetch(`${baseUrl}/auth/login/mock?returnTo=%2Fforms%2Fbenefits`, { redirect: "manual" });
    expect(start.status).toBe(302);
    const authorize = new URL(start.headers.get("location")!);
    expect(authorize.origin + authorize.pathname).toBe(`${mockOrigin}/authorize`);
    expect(authorize.searchParams.get("client_id")).toBe("client-1");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("redirect_uri")).toBe(`http://127.0.0.1:${listening.port}/auth/callback/mock`);
    const state = authorize.searchParams.get("state")!;
    nonce = authorize.searchParams.get("nonce")!;

    const callback = await fetch(`${baseUrl}/auth/callback/mock?code=test-code&state=${encodeURIComponent(state)}`, {
      redirect: "manual",
    });
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/forms/benefits");
    const cookie = cookiePair(callback);
    const session = await jsonRequest(baseUrl, "/auth/session", { cookie });
    expect(session.body).toMatchObject({
      authenticated: true,
      user: { displayName: "Ada OIDC", email: "ada@example.gov.uk", providerId: "mock" },
    });

    const usersResponse = await jsonRequest(baseUrl, "/admin/api/users", { cookie: adminCookie });
    const ada = (usersResponse.body.users as Array<{ displayName: string; providerRoles: string[]; teams: string[]; globalAdmin: boolean }>).find(
      (user) => user.displayName === "Ada OIDC",
    );
    expect(ada).toMatchObject({
      providerRoles: ["viewer", "editor"],
      globalAdmin: false,
    });
    expect(ada?.teams).toEqual(expect.arrayContaining(["authenticated", teamId]));

    const adminSession = await jsonRequest(baseUrl, "/admin/api/session", { cookie });
    expect(adminSession.body).toMatchObject({
      authenticated: true,
      user: { displayName: "Ada OIDC", globalAdmin: false },
    });
    const formsList = await jsonRequest(baseUrl, "/admin/api/forms", { cookie });
    expect(formsList.response.status).toBe(200);
    expect((formsList.body.forms as Array<{ id: string }>).map((form) => form.id)).toEqual(["benefits"]);
  });
});
