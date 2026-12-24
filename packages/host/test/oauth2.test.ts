import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormAction } from "@crownforms/core";
import { createCrownFormsHost, oauth2ConnectionKey, type CrownFormsHost } from "../src";
import { createHostActionExecutor, executeLookupSource } from "../src/resources";
import { OAuth2ConnectionStore } from "../src/oauth2";

const hosts: CrownFormsHost[] = [];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function createHost(resources?: { fetch?: typeof fetch }, extra: { oauth2EncryptionKey?: string } = {}) {
  const host = createCrownFormsHost({
    databasePath: ":memory:",
    outbox: false,
    retention: false,
    ...(resources ? { resources } : {}),
    ...(extra.oauth2EncryptionKey ? { oauth2EncryptionKey: extra.oauth2EncryptionKey } : {}),
  });
  hosts.push(host);
  const listening = await host.listen(0, "127.0.0.1");
  return { host, baseUrl: `http://127.0.0.1:${listening.port}` };
}

async function adminLogin(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/admin/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: "Ada Admin", email: "ada@example.gov.uk" }),
  });
  expect(response.status).toBe(200);
  return (response.headers.get("set-cookie") ?? "").split(";")[0]!;
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    try {
      await host.close();
    } catch {
      // Ignore cleanup failures after intentional close.
    }
  }
});

describe("OAuth2 form_post callbacks, encrypted token storage and refresh leases", () => {
  it("supports response_mode=form_post callbacks with encrypted tokens/PKCE storage", async () => {
    const tokenRequests: URLSearchParams[] = [];
    const resourceTokens: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://auth.mock/token") {
        const body = new URLSearchParams(String(init?.body ?? ""));
        tokenRequests.push(body);
        return jsonResponse({
          access_token: "access-form-post",
          refresh_token: "refresh-form-post",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "forms:read",
        });
      }
      if (url === "https://api.mock/resource") {
        resourceTokens.push(new Headers(init?.headers).get("authorization") ?? "");
        return jsonResponse({ ok: true });
      }
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;
    const { host, baseUrl } = await createHost({ fetch: fetchImpl }, { oauth2EncryptionKey: "form-post-test-key" });
    expect(host.oauth2.encryptedAtRest).toBe(true);
    const cookie = await adminLogin(baseUrl);
    const auth = {
      type: "oauth2",
      grantType: "authorization_code",
      responseMode: "form_post",
      authorizationUrl: "https://auth.mock/authorize",
      tokenUrl: "https://auth.mock/token",
      clientId: "client-post",
      clientSecret: "secret-post",
    };
    const saveConnector = await fetch(`${baseUrl}/admin/api/connectors/oauth-post`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({
        name: "Form post connector",
        type: "http",
        enabled: true,
        config: { baseUrl: "https://api.mock", allowPrivate: true, auth },
      }),
    });
    expect(saveConnector.status).toBe(200);
    expect(await saveConnector.text()).not.toContain("secret-post");
    const authorize = await fetch(`${baseUrl}/admin/api/oauth2/authorize`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({ resourceType: "connector", resourceId: "oauth-post" }),
    });
    expect(authorize.status).toBe(200);
    const authorizeBody = (await authorize.json()) as { authorizationUrl: string; state: string };
    expect(authorizeBody.authorizationUrl).toContain("response_mode=form_post");
    expect(authorizeBody.authorizationUrl).toContain("code_challenge_method=S256");

    // The pending PKCE verifier is encrypted at rest.
    const pending = host.store.database
      .prepare("SELECT code_verifier FROM oauth2_authorization_requests WHERE state = ?")
      .get(authorizeBody.state) as { code_verifier: string };
    expect(pending.code_verifier.startsWith("enc:v1:")).toBe(true);

    // Cross-site form_post callback: CSRF origin exemption, urlencoded body and admin cookie.
    const badContentType = await fetch(`${baseUrl}/admin/api/oauth2/callback`, {
      method: "POST",
      headers: { cookie, "content-type": "text/plain", origin: "https://auth.mock" },
      body: "code=x&state=y",
      redirect: "manual",
    });
    expect(badContentType.status).toBe(415);

    const callback = await fetch(`${baseUrl}/admin/api/oauth2/callback`, {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://auth.mock",
      },
      body: new URLSearchParams({ code: "form-code-1", state: authorizeBody.state }).toString(),
      redirect: "manual",
    });
    expect(callback.status).toBe(302);
    const location = callback.headers.get("location") ?? "";
    expect(location).toContain("oauth2=connected");
    expect(tokenRequests).toHaveLength(1);
    expect(tokenRequests[0]!.get("grant_type")).toBe("authorization_code");
    expect(tokenRequests[0]!.get("code")).toBe("form-code-1");
    expect(tokenRequests[0]!.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]+$/);

    const connectionKey = oauth2ConnectionKey("connector", "oauth-post", auth)!;
    expect(host.oauth2.getOAuth2Token(connectionKey)).toMatchObject({
      accessToken: "access-form-post",
      refreshToken: "refresh-form-post",
      tokenType: "Bearer",
      scope: "forms:read",
    });
    const rawRow = host.store.database
      .prepare("SELECT access_token, refresh_token FROM oauth2_tokens WHERE connection_key = ?")
      .get(connectionKey) as { access_token: string; refresh_token: string };
    expect(rawRow.access_token.startsWith("enc:v1:")).toBe(true);
    expect(rawRow.refresh_token.startsWith("enc:v1:")).toBe(true);
    expect(rawRow.access_token).not.toContain("access-form-post");
    expect(rawRow.refresh_token).not.toContain("refresh-form-post");
    const rawDbText = JSON.stringify(host.store.database.prepare("SELECT * FROM oauth2_tokens").all());
    expect(rawDbText).not.toContain("access-form-post");
    expect(rawDbText).not.toContain("refresh-form-post");
    expect(host.oauth2.tokenSummary(connectionKey)).toMatchObject({
      connected: true,
      refreshTokenSet: true,
      scope: "forms:read",
    });
    // Wrong or missing keys fail with descriptive errors instead of returning ciphertext.
    expect(() => new OAuth2ConnectionStore(host.store.database, { encryptionKey: "wrong-key" }).getOAuth2Token(connectionKey)).toThrow(
      /could not be decrypted/,
    );
    expect(() => new OAuth2ConnectionStore(host.store.database).getOAuth2Token(connectionKey)).toThrow(
      /no encryption key is configured/,
    );

    // A stored encrypted grant is decrypted when applied at runtime.
    const status = await fetch(`${baseUrl}/admin/api/oauth2/status?resourceType=connector&resourceId=oauth-post`, {
      headers: { cookie },
    });
    expect(status.status).toBe(200);
    expect((await status.json()) as Record<string, unknown>).toMatchObject({ configured: true, connected: true });
    const requestOptions = {
      fetchImpl,
      timeoutMs: 5000,
      allowPrivate: true,
      oauth2Tokens: host.oauth2,
      connectionKey,
      now: () => Date.now(),
    };
    const { fetchWithAuthProfile } = await import("../src/connector-auth");
    await fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, auth, requestOptions);
    expect(resourceTokens[0]).toBe("Bearer access-form-post");

    // Provider error form_post responses redirect with a sanitized error message.
    const authorizeAgain = await fetch(`${baseUrl}/admin/api/oauth2/authorize`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({ resourceType: "connector", resourceId: "oauth-post" }),
    });
    const secondState = ((await authorizeAgain.json()) as { state: string }).state;
    const denied = await fetch(`${baseUrl}/admin/api/oauth2/callback`, {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded", origin: "https://auth.mock" },
      body: new URLSearchParams({ state: secondState, error: "access_denied", error_description: "User cancelled" }).toString(),
      redirect: "manual",
    });
    expect(denied.status).toBe(302);
    expect(denied.headers.get("location")).toContain("oauth2=error");
  });

  it("encrypts secrets at rest in OAuth2ConnectionStore and manages refresh leases", () => {
    const db = new DatabaseSync(":memory:");
    try {
      let now = 1_800_000_000_000;
      const store = new OAuth2ConnectionStore(db, { encryptionKey: "unit-test-key", now: () => now });
      expect(store.encryptedAtRest).toBe(true);
      store.setOAuth2Token("connector:crm:abc", {
        accessToken: "secret-access",
        refreshToken: "secret-refresh",
        tokenType: "Bearer",
        expiresAt: now + 60_000,
        scope: "read",
      });
      const raw = db
        .prepare("SELECT access_token, refresh_token FROM oauth2_tokens WHERE connection_key = ?")
        .get("connector:crm:abc") as { access_token: string; refresh_token: string };
      expect(raw.access_token.startsWith("enc:v1:")).toBe(true);
      expect(raw.refresh_token.startsWith("enc:v1:")).toBe(true);
      expect(JSON.stringify(raw)).not.toContain("secret-");
      expect(store.getOAuth2Token("connector:crm:abc")).toEqual({
        accessToken: "secret-access",
        refreshToken: "secret-refresh",
        tokenType: "Bearer",
        expiresAt: now + 60_000,
        scope: "read",
      });
      // Updating access token without refresh token reuses and re-encrypts the previous refresh token.
      store.setOAuth2Token("connector:crm:abc", { accessToken: "secret-access-2", tokenType: "Bearer" });
      expect(store.getOAuth2Token("connector:crm:abc")).toMatchObject({
        accessToken: "secret-access-2",
        refreshToken: "secret-refresh",
        scope: "read",
      });
      store.saveAuthorizationRequest({
        state: "enc-state",
        connectionKey: "connector:crm:abc",
        resourceType: "connector",
        resourceId: "crm",
        userId: "user-1",
        redirectUri: "https://admin.mock/callback",
        codeVerifier: "pkce-verifier-plain",
        returnTo: "/admin/connectors",
        ttlMs: 60_000,
      });
      const pending = db
        .prepare("SELECT code_verifier FROM oauth2_authorization_requests WHERE state = ?")
        .get("enc-state") as { code_verifier: string };
      expect(pending.code_verifier.startsWith("enc:v1:")).toBe(true);
      expect(pending.code_verifier).not.toContain("pkce-verifier-plain");
      expect(store.consumeAuthorizationRequest("enc-state")).toMatchObject({ codeVerifier: "pkce-verifier-plain" });

      // A store without a key reads legacy plaintext rows but rejects encrypted ciphertext.
      db.prepare(
        "INSERT INTO oauth2_tokens (connection_key, access_token, refresh_token, token_type, expires_at, scope, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run("connector:legacy:abc", "plain-access", null, "Bearer", null, null, now);
      expect(store.getOAuth2Token("connector:legacy:abc")).toMatchObject({ accessToken: "plain-access" });
      const plainStore = new OAuth2ConnectionStore(db, { now: () => now });
      expect(plainStore.encryptedAtRest).toBe(false);
      expect(plainStore.getOAuth2Token("connector:legacy:abc")).toMatchObject({ accessToken: "plain-access" });
      expect(() => plainStore.getOAuth2Token("connector:crm:abc")).toThrow(/no encryption key is configured/);
      expect(() => new OAuth2ConnectionStore(db, { encryptionKey: "different-key", now: () => now }).getOAuth2Token("connector:crm:abc")).toThrow(
        /could not be decrypted/,
      );
      // Tampered ciphertext fails authentication.
      const encrypted = raw.access_token;
      db.prepare("UPDATE oauth2_tokens SET access_token = ? WHERE connection_key = ?").run(`${encrypted.slice(0, -4)}AAAA`, "connector:crm:abc");
      expect(() => store.getOAuth2Token("connector:crm:abc")).toThrow(/could not be decrypted/);

      expect(store.acquireOAuth2RefreshLease("lease-key", "worker-1", 5000)).toBe(true);
      expect(store.acquireOAuth2RefreshLease("lease-key", "worker-2", 5000)).toBe(false);
      store.releaseOAuth2RefreshLease("lease-key", "worker-2");
      expect(store.acquireOAuth2RefreshLease("lease-key", "worker-2", 5000)).toBe(false);
      store.releaseOAuth2RefreshLease("lease-key", "worker-1");
      expect(store.acquireOAuth2RefreshLease("lease-key", "worker-2", 5000)).toBe(true);
      now += 6000;
      expect(store.acquireOAuth2RefreshLease("lease-key", "worker-3", 5000)).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe("OAuth2 authorization-code connector and lookup flow", () => {
  it("authorizes a connector and lookup, stores tokens privately, executes resources, reports errors and disconnects", async () => {
    const tokenEndpointCalls: Array<{ auth: string | null; body: URLSearchParams }> = [];
    const resourceAuth: string[] = [];
    let expectedChallenge = "";
    let codeVerifierSeen = "";
    let baseUrl = "";
    let accessCounter = 1;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://auth.mock/token") {
        const headers = new Headers(init?.headers);
        const body = new URLSearchParams(String(init?.body ?? ""));
        tokenEndpointCalls.push({ auth: headers.get("authorization"), body });
        const grant = body.get("grant_type");
        if (grant === "authorization_code") {
          expect(body.get("code")).toBe("provider-code-1");
          expect(body.get("redirect_uri")).toBe(`${baseUrl}/admin/api/oauth2/callback`);
          expect(body.get("client_id")).toBe("client-1");
          expect(body.get("client_secret")).toBe("secret-1");
          expect(body.get("extra")).toBe("1");
          const verifier = body.get("code_verifier") ?? "";
          codeVerifierSeen = verifier;
          expect(verifier).not.toBe("");
          expect(crypto.createHash("sha256").update(verifier).digest("base64url")).toBe(expectedChallenge);
          return jsonResponse({
            access_token: "access-1",
            refresh_token: "refresh-1",
            token_type: "Bearer",
            expires_in: 3600,
            scope: "forms:read",
          });
        }
        if (grant === "refresh_token") {
          accessCounter += 1;
          expect(body.get("refresh_token")).toBe("refresh-1");
          return jsonResponse({ access_token: `access-${accessCounter}`, token_type: "Bearer", expires_in: 3600 });
        }
        return jsonResponse({ error: "unsupported_grant_type" }, 400);
      }
      if (url === "https://api.mock/items" || url === "https://api.mock/items?q=oauth-lookup") {
        const headers = new Headers(init?.headers);
        resourceAuth.push(headers.get("authorization") ?? "");
        return jsonResponse([{ label: "Connected", value: "ok" }]);
      }
      return new Response(`unexpected ${url}`, { status: 500 });
    }) as unknown as typeof fetch;

    const { host, baseUrl: hostUrl } = await createHost({ fetch: fetchImpl });
    baseUrl = hostUrl;
    const cookie = await adminLogin(baseUrl);
    const authConfig = {
      type: "oauth2",
      grantType: "authorization_code",
      authorizationUrl: "https://idp.mock/authorize",
      tokenUrl: "https://auth.mock/token",
      clientId: "client-1",
      clientSecret: "secret-1",
      scope: "forms:read",
      extraParams: { extra: "1" },
      authorizationParams: { prompt: "consent" },
    };
    const putConnector = await fetch(`${baseUrl}/admin/api/connectors/oauth-crm`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        name: "OAuth CRM",
        type: "http",
        enabled: true,
        config: {
          baseUrl: "https://api.mock",
          method: "GET",
          allowPrivate: true,
          auth: authConfig,
        },
      }),
    });
    expect(putConnector.status).toBe(200);
    const putConnectorText = await putConnector.text();
    const putConnectorBody = JSON.parse(putConnectorText) as {
      connector: { config: Record<string, unknown> & { auth?: Record<string, unknown> } };
    };
    expect(putConnectorBody.connector.config.auth).toMatchObject({
      type: "oauth2",
      grantType: "authorization_code",
      clientSecret: "***",
    });
    expect(putConnectorText).not.toContain("secret-1");
    expect((host.resources.getActionConnector("oauth-crm")?.config.auth as Record<string, unknown>).clientSecret).toBe(
      "secret-1",
    );
    const putLookup = await fetch(`${baseUrl}/admin/api/lookups/oauth-lookup`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        name: "OAuth lookup",
        type: "http",
        enabled: true,
        config: { url: "https://api.mock/items", allowPrivate: true, auth: authConfig },
      }),
    });
    expect(putLookup.status).toBe(200);

    const statusBefore = (await (
      await fetch(`${baseUrl}/admin/api/oauth2/status?resourceType=connector&resourceId=oauth-crm`, {
        headers: { cookie },
      })
    ).json()) as Record<string, unknown>;
    expect(statusBefore).toMatchObject({ configured: true, connected: false });

    // ---- Connector authorization ----
    const authorizeResponse = await fetch(`${baseUrl}/admin/api/oauth2/authorize`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ resourceType: "connector", resourceId: "oauth-crm" }),
    });
    expect(authorizeResponse.status).toBe(200);
    const authorization = (await authorizeResponse.json()) as {
      authorizationUrl: string;
      state: string;
      redirectUri: string;
      expiresInSeconds: number;
    };
    const authorizationUrl = new URL(authorization.authorizationUrl);
    expect(authorizationUrl.origin + authorizationUrl.pathname).toBe("https://idp.mock/authorize");
    expect(authorizationUrl.searchParams.get("response_type")).toBe("code");
    expect(authorizationUrl.searchParams.get("client_id")).toBe("client-1");
    expect(authorizationUrl.searchParams.get("redirect_uri")).toBe(`${baseUrl}/admin/api/oauth2/callback`);
    expect(authorizationUrl.searchParams.get("scope")).toBe("forms:read");
    expect(authorizationUrl.searchParams.get("prompt")).toBe("consent");
    expect(authorizationUrl.searchParams.get("state")).toBe(authorization.state);
    expect(authorization.redirectUri).toBe(`${baseUrl}/admin/api/oauth2/callback`);
    expect(authorization.expiresInSeconds).toBe(600);
    expect(authorization.authorizationUrl).not.toContain("secret-1");
    expectedChallenge = authorizationUrl.searchParams.get("code_challenge") ?? "";
    expect(expectedChallenge).not.toBe("");

    const callback = await fetch(
      `${baseUrl}/admin/api/oauth2/callback?code=provider-code-1&state=${encodeURIComponent(authorization.state)}`,
      { headers: { cookie }, redirect: "manual" },
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe(
      "/admin/connectors?oauth2=connected&resourceType=connector&resourceId=oauth-crm",
    );
    expect(codeVerifierSeen).not.toBe("");
    expect(tokenEndpointCalls).toHaveLength(1);
    expect(tokenEndpointCalls[0]?.auth).toBeNull();
    expect(tokenEndpointCalls[0]?.body.get("grant_type")).toBe("authorization_code");
    expect(tokenEndpointCalls[0]?.body.get("redirect_uri")).toBe(`${baseUrl}/admin/api/oauth2/callback`);

    const statusResponse = await fetch(`${baseUrl}/admin/api/oauth2/status?resourceType=connector&resourceId=oauth-crm`, {
      headers: { cookie },
    });
    const statusText = await statusResponse.text();
    expect(JSON.parse(statusText)).toMatchObject({
      configured: true,
      connected: true,
      tokenType: "Bearer",
      refreshTokenSet: true,
      scope: "forms:read",
      expired: false,
    });
    expect(statusText).not.toContain("access-1");
    expect(statusText).not.toContain("refresh-1");
    expect(statusText).not.toContain("secret-1");
    const connectionKey = oauth2ConnectionKey("connector", "oauth-crm", authConfig)!;
    expect(host.oauth2.getOAuth2Token(connectionKey)).toMatchObject({
      accessToken: "access-1",
      refreshToken: "refresh-1",
    });

    // The stored grant is used by action connectors without contacting the token endpoint again.
    const executor = createHostActionExecutor({ resources: host.resources, fetchImpl, oauth2Tokens: host.oauth2 });
    const action: FormAction = {
      id: "sync",
      type: "http",
      title: "Sync CRM",
      connector: "oauth-crm",
      config: { path: "/items", method: "GET" },
    };
    const context = {
      definition: { format: "crownforms/form" as const, version: "1.0" as const, id: "f", name: "f", sections: [] },
      payload: {
        formId: "f",
        name: "f",
        title: "Form",
        values: {},
        tokens: {},
        valid: true,
        submittedAt: "2026-12-24T12:00:00.000Z",
        reference: "REF-1",
      },
    };
    await executor.executeActionWithConnector(action, context);
    expect(resourceAuth.at(-1)).toBe("Bearer access-1");
    expect(tokenEndpointCalls).toHaveLength(1);

    // Lists return redacted auth secrets; saving a redacted config back preserves the stored secret.
    const listResponse = await fetch(`${baseUrl}/admin/api/connectors`, { headers: { cookie } });
    const listText = await listResponse.text();
    expect(listText).not.toContain("secret-1");
    expect(listText).toContain('"clientSecret":"***"');
    const resave = await fetch(`${baseUrl}/admin/api/connectors/oauth-crm`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        name: "OAuth CRM",
        type: "http",
        enabled: true,
        config: { ...putConnectorBody.connector.config, timeoutMs: 12_000 },
      }),
    });
    expect(resave.status).toBe(200);
    const resaveText = await resave.text();
    expect(resaveText).not.toContain("secret-1");
    expect(resaveText).toContain('"clientSecret":"***"');
    const resavedConnector = host.resources.getActionConnector("oauth-crm")!;
    expect((resavedConnector.config.auth as Record<string, unknown>).clientSecret).toBe("secret-1");
    expect(resavedConnector.config.timeoutMs).toBe(12_000);
    expect(host.oauth2.getOAuth2Token(connectionKey)?.accessToken).toBe("access-1");

    // Replaying the callback (consumed state) fails safely and returns to the admin page.
    const replay = await fetch(
      `${baseUrl}/admin/api/oauth2/callback?code=provider-code-1&state=${encodeURIComponent(authorization.state)}`,
      { headers: { cookie }, redirect: "manual" },
    );
    expect(replay.status).toBe(302);
    const replayLocation = new URL(replay.headers.get("location") ?? "", baseUrl);
    expect(replayLocation.pathname).toBe("/admin/connectors");
    expect(replayLocation.searchParams.get("oauth2")).toBe("error");
    expect(replayLocation.searchParams.get("message")).toMatch(/expired or is invalid/i);

    // ---- Lookup source authorization ----
    const lookupAuthorizeResponse = await fetch(`${baseUrl}/admin/api/oauth2/authorize`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        resourceType: "lookup",
        resourceId: "oauth-lookup",
        returnTo: "/admin/data-sources",
      }),
    });
    expect(lookupAuthorizeResponse.status).toBe(200);
    const lookupAuthorization = (await lookupAuthorizeResponse.json()) as { authorizationUrl: string; state: string };
    expectedChallenge = new URL(lookupAuthorization.authorizationUrl).searchParams.get("code_challenge") ?? "";
    const lookupCallback = await fetch(
      `${baseUrl}/admin/api/oauth2/callback?code=provider-code-1&state=${encodeURIComponent(lookupAuthorization.state)}`,
      { headers: { cookie }, redirect: "manual" },
    );
    expect(lookupCallback.status).toBe(302);
    expect(lookupCallback.headers.get("location")).toBe(
      "/admin/data-sources?oauth2=connected&resourceType=lookup&resourceId=oauth-lookup",
    );
    const lookupSource = host.resources.getLookupSource("oauth-lookup")!;
    const choices = await executeLookupSource(
      lookupSource,
      { lookup: { source: "oauth-lookup" } },
      { db: undefined, fetchImpl, oauth2Tokens: host.oauth2 },
    );
    expect(choices).toMatchObject([{ label: "Connected", value: "ok" }]);
    expect(resourceAuth.at(-1)).toBe("Bearer access-1");

    // ---- Provider denial returns to the requested admin path with an error ----
    const deniedAuthorize = await fetch(`${baseUrl}/admin/api/oauth2/authorize`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        resourceType: "connector",
        resourceId: "oauth-crm",
        returnTo: "/admin/connectors?tab=oauth",
      }),
    });
    expect(deniedAuthorize.status).toBe(200);
    const deniedAuthorization = (await deniedAuthorize.json()) as { state: string };
    const deniedCallback = await fetch(
      `${baseUrl}/admin/api/oauth2/callback?error=access_denied&error_description=${encodeURIComponent("User denied access")}&state=${encodeURIComponent(deniedAuthorization.state)}`,
      { headers: { cookie }, redirect: "manual" },
    );
    expect(deniedCallback.status).toBe(302);
    const deniedLocation = new URL(deniedCallback.headers.get("location") ?? "", baseUrl);
    expect(deniedLocation.pathname).toBe("/admin/connectors");
    expect(deniedLocation.searchParams.get("tab")).toBe("oauth");
    expect(deniedLocation.searchParams.get("oauth2")).toBe("error");
    expect(deniedLocation.searchParams.get("message")).toBe("User denied access");

    // ---- Disconnect removes the stored token ----
    const disconnect = await fetch(`${baseUrl}/admin/api/oauth2/disconnect`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ resourceType: "connector", resourceId: "oauth-crm" }),
    });
    expect(disconnect.status).toBe(200);
    expect(await disconnect.json()).toMatchObject({ ok: true, removed: true });
    const statusAfter = (await (
      await fetch(`${baseUrl}/admin/api/oauth2/status?resourceType=connector&resourceId=oauth-crm`, {
        headers: { cookie },
      })
    ).json()) as Record<string, unknown>;
    expect(statusAfter).toMatchObject({ configured: true, connected: false });
    await expect(executor.executeActionWithConnector(action, context)).rejects.toThrow(
      /OAuth2 authorization_code grant requires an authorised connection/i,
    );

    // ---- Validation and access errors ----
    const invalidType = await fetch(`${baseUrl}/admin/api/oauth2/authorize`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ resourceType: "theme", resourceId: "x" }),
    });
    expect(invalidType.status).toBe(400);
    expect(((await invalidType.json()) as { error: { code: string } }).error.code).toBe("invalid_resource_type");

    const putLegacy = await fetch(`${baseUrl}/admin/api/connectors/legacy-connector`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        name: "Legacy connector",
        type: "http",
        enabled: true,
        config: {
          baseUrl: "https://api.mock",
          allowPrivate: true,
          auth: { type: "oauth2", tokenUrl: "https://auth.mock/token", clientId: "c", clientSecret: "s" },
        },
      }),
    });
    expect(putLegacy.status).toBe(200);
    const notConfigured = await fetch(`${baseUrl}/admin/api/oauth2/authorize`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ resourceType: "connector", resourceId: "legacy-connector" }),
    });
    expect(notConfigured.status).toBe(400);
    expect(((await notConfigured.json()) as { error: { code: string } }).error.code).toBe("oauth2_not_configured");

    const unauthenticatedCallback = await fetch(
      `${baseUrl}/admin/api/oauth2/callback?code=x&state=y`,
      { redirect: "manual" },
    );
    expect(unauthenticatedCallback.status).toBe(401);

    const auditEntries = host.audit?.list({ limit: 60 }) ?? [];
    const actions = auditEntries.map((entry) => entry.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "oauth2.authorize.start",
        "oauth2.authorize.connected",
        "oauth2.authorize.denied",
        "oauth2.authorize.failed",
        "oauth2.connection.disconnect",
      ]),
    );
    const auditJson = JSON.stringify(auditEntries);
    expect(auditJson).not.toContain("secret-1");
    expect(auditJson).not.toContain("access-1");
    expect(auditJson).not.toContain("refresh-1");
  });
});
