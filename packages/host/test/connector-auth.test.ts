import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import type http from "node:http";
import type https from "node:https";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormAction } from "@crownforms/core";
import {
  buildOAuth2AuthorizationUrl,
  clearAwsCredentialCache,
  clearOAuth2TokenCache,
  describeAuthProfile,
  exchangeOAuth2AuthorizationCode,
  fetchWithAuthProfile,
  normalizeOAuth2GrantType,
  presignAwsV4Url,
  redactAuthProfile,
  resolveAwsCredentials,
  validateAuthProfileConfig,
} from "../src/connector-auth";
import { OAuth2ConnectionStore, oauth2ConnectionKey } from "../src/oauth2";
import {
  HostResourceStore,
  createHostActionExecutor,
  executeLookupSource,
  validateActionConnectorConfig,
  validateLookupSourceConfig,
} from "../src/resources";

const originalEnv = { ...process.env };

afterEach(() => {
  clearOAuth2TokenCache();
  clearAwsCredentialCache();
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key];
  }
  Object.assign(process.env, originalEnv);
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("auth profile validation and helpers", () => {
  it("validates profile types and required fields", () => {
    expect(() => validateAuthProfileConfig(undefined)).not.toThrow();
    expect(() => validateAuthProfileConfig({ type: "none" })).not.toThrow();
    expect(() => validateAuthProfileConfig({ type: "bearer", token: "env:TOKEN" })).not.toThrow();
    expect(() => validateAuthProfileConfig({ type: "bearer" })).toThrow(/Bearer auth requires/);
    expect(() => validateAuthProfileConfig({ type: "apiKey", value: "secret" })).not.toThrow();
    expect(() => validateAuthProfileConfig({ type: "apiKey" })).toThrow(/API key auth requires/);
    expect(() => validateAuthProfileConfig({ type: "apiKey", value: "k", header: "bad header" })).toThrow(/header name/);
    expect(() => validateAuthProfileConfig({ type: "apiKey", value: "k", queryParam: "bad param" })).toThrow(/queryParam/);
    expect(() => validateAuthProfileConfig({ type: "basic", username: "user", password: "pass" })).not.toThrow();
    expect(() => validateAuthProfileConfig({ type: "basic" })).toThrow(/Basic auth requires/);
    expect(() => validateAuthProfileConfig({ type: "oauth2", tokenUrl: "https://auth.example/token", clientId: "id", clientSecret: "secret" })).not.toThrow();
    expect(() => validateAuthProfileConfig({ type: "oauth2", tokenUrl: "ftp://auth.example/token", clientId: "id", clientSecret: "s" })).toThrow(/http or https/);
    expect(() => validateAuthProfileConfig({ type: "oauth2", tokenUrl: "not a url", clientId: "id", clientSecret: "s" })).toThrow(/invalid/);
    expect(() => validateAuthProfileConfig({ type: "oauth2", tokenUrl: "https://auth.example/token", clientId: "id" })).toThrow(/clientSecret/);
    expect(() => validateAuthProfileConfig({ type: "oauth2", tokenUrl: "https://auth.example/token", clientId: "id", clientSecret: "s", tokenAuthMethod: "weird" })).toThrow(/tokenAuthMethod/);
    expect(() => validateAuthProfileConfig({ type: "mtls", certPem: "cert", keyPem: "key" })).not.toThrow();
    expect(() => validateAuthProfileConfig({ type: "mtls", certPem: "cert" })).toThrow(/certificate and private key/);
    expect(() => validateAuthProfileConfig({ type: "unknown" })).toThrow(/Unsupported auth profile/);
    expect(() => validateAuthProfileConfig("not-an-object")).toThrow(/JSON object/);

    expect(describeAuthProfile({ type: "apiKey", value: "secret", header: "X-Key" })).toEqual({ type: "apiKey", header: "X-Key" });
    expect(describeAuthProfile({ type: "oauth2", tokenUrl: "https://auth.example/token", clientId: "id", clientSecret: "secret", scope: "read" })).toEqual({
      type: "oauth2",
      grantType: "client_credentials",
      tokenUrl: "https://auth.example/token",
      scope: "read",
      tokenAuthMethod: "body",
    });
    expect(JSON.stringify(describeAuthProfile({ type: "bearer", token: "secret-token" }))).not.toContain("secret-token");
    expect(redactAuthProfile({ type: "oauth2", clientSecret: "secret", token: "tok", clientId: "id" })).toEqual({
      type: "oauth2",
      clientSecret: "***",
      token: "***",
      clientId: "id",
    });
    expect(redactAuthProfile({ type: "bearer", token: "env:TOKEN" })).toEqual({ type: "bearer", token: "env:TOKEN" });
  });

  it("applies bearer, basic and API key profiles including env references and query parameters", async () => {
    process.env.CF_AUTH_TOKEN = "token-from-env";
    const calls: Array<{ url: string; headers: Record<string, string>; method?: string }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        ...(init?.method ? { method: init.method } : {}),
      });
      return jsonResponse({ ok: true });
    }) as unknown as typeof fetch;
    const options = { fetchImpl, timeoutMs: 5000, allowPrivate: true };

    await fetchWithAuthProfile(new URL("https://api.example/items"), { headers: { "x-static": "1" } }, { type: "bearer", token: "env:CF_AUTH_TOKEN" }, options);
    expect(calls[0]).toMatchObject({ url: "https://api.example/items" });
    expect(calls[0]?.method).toBeUndefined();
    expect(calls[0]?.headers.authorization).toBe("Bearer token-from-env");
    expect(calls[0]?.headers["x-static"]).toBe("1");

    await fetchWithAuthProfile(new URL("https://api.example/items"), {}, { type: "bearer", token: "raw", prefix: "Token " }, options);
    expect(calls[1]?.headers.authorization).toBe("Token raw");

    await fetchWithAuthProfile(new URL("https://api.example/items"), {}, { type: "basic", username: "svc", password: "p@ss" }, options);
    expect(calls[2]?.headers.authorization).toBe(`Basic ${Buffer.from("svc:p@ss").toString("base64")}`);

    await fetchWithAuthProfile(new URL("https://api.example/items"), {}, { type: "apiKey", value: "k1" }, options);
    expect(calls[3]?.headers["x-api-key"]).toBe("k1");

    await fetchWithAuthProfile(new URL("https://api.example/items"), {}, { type: "apiKey", value: "k2", header: "Authorization-X" }, options);
    expect(calls[4]?.headers["authorization-x"]).toBe("k2");

    await fetchWithAuthProfile(new URL("https://api.example/items?existing=1"), {}, { type: "apiKey", value: "k3", queryParam: "api_key" }, options);
    expect(calls[5]?.url).toBe("https://api.example/items?existing=1&api_key=k3");

    process.env.CF_MISSING_TOKEN = "";
    delete process.env.CF_MISSING_TOKEN;
    await expect(
      fetchWithAuthProfile(new URL("https://api.example/items"), {}, { type: "bearer", token: "env:CF_MISSING_TOKEN" }, options),
    ).rejects.toThrow(/CF_MISSING_TOKEN/);
  });
});

describe("OAuth2 client-credentials adapter", () => {
  it("caches tokens, sends scope/audience/extra params, refreshes on 401 and supports basic token auth", async () => {
    const tokenRequests: Array<{ auth: string | null; body: URLSearchParams }> = [];
    const resourceAuth: Array<string | null> = [];
    let tokenCounter = 0;
    let force401 = false;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://auth.mock/oauth/token") {
        const headers = new Headers(init?.headers);
        tokenRequests.push({ auth: headers.get("authorization"), body: new URLSearchParams(String(init?.body ?? "")) });
        tokenCounter += 1;
        return jsonResponse({ access_token: `tok-${tokenCounter}`, token_type: "Bearer", expires_in: 3600 });
      }
      if (url === "https://api.mock/resource") {
        const headers = new Headers(init?.headers);
        resourceAuth.push(headers.get("authorization"));
        if (force401) {
          force401 = false;
          return new Response("unauthorized", { status: 401 });
        }
        return jsonResponse({ ok: true });
      }
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;
    const options = { fetchImpl, timeoutMs: 5000, allowPrivate: true };
    const auth = {
      type: "oauth2",
      tokenUrl: "https://auth.mock/oauth/token",
      clientId: "client-1",
      clientSecret: "secret-1",
      scope: "forms:read forms:write",
      audience: "https://api.mock",
      extraParams: { resource: "forms" },
    };

    const first = await fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, auth, options);
    expect(first.status).toBe(200);
    expect(tokenRequests).toHaveLength(1);
    expect(tokenRequests[0]?.auth).toBeNull();
    expect(tokenRequests[0]?.body.get("grant_type")).toBe("client_credentials");
    expect(tokenRequests[0]?.body.get("client_id")).toBe("client-1");
    expect(tokenRequests[0]?.body.get("client_secret")).toBe("secret-1");
    expect(tokenRequests[0]?.body.get("scope")).toBe("forms:read forms:write");
    expect(tokenRequests[0]?.body.get("audience")).toBe("https://api.mock");
    expect(tokenRequests[0]?.body.get("resource")).toBe("forms");
    expect(resourceAuth[0]).toBe("Bearer tok-1");

    // Second request reuses the cached token.
    await fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, auth, options);
    expect(tokenRequests).toHaveLength(1);
    expect(resourceAuth[1]).toBe("Bearer tok-1");

    // A 401 triggers exactly one forced token refresh and retry.
    force401 = true;
    const refreshed = await fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, auth, options);
    expect(refreshed.status).toBe(200);
    expect(tokenRequests).toHaveLength(2);
    expect(resourceAuth).toEqual(["Bearer tok-1", "Bearer tok-1", "Bearer tok-1", "Bearer tok-2"]);

    // Basic token-endpoint authentication sends client credentials in the Authorization header.
    clearOAuth2TokenCache();
    const basicAuth = { ...auth, clientId: "basic-client", clientSecret: "basic-secret", tokenAuthMethod: "basic" };
    await fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, basicAuth, options);
    const basicTokenRequest = tokenRequests.at(-1)!;
    expect(basicTokenRequest.auth).toBe(`Basic ${Buffer.from("basic-client:basic-secret").toString("base64")}`);
    expect(basicTokenRequest.body.get("client_secret")).toBeNull();
    expect(basicTokenRequest.body.get("client_id")).toBeNull();

    // Token endpoint failures surface useful errors and reject redirects.
    clearOAuth2TokenCache();
    const failingFetch = vi.fn(async () => jsonResponse({ error: "invalid_client", error_description: "Client authentication failed" }, 401)) as unknown as typeof fetch;
    await expect(
      fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, auth, { ...options, fetchImpl: failingFetch }),
    ).rejects.toThrow(/OAuth2 token request failed \(401\): Client authentication failed/);
    const redirectFetch = vi.fn(async () => new Response("", { status: 302, headers: { location: "https://evil.example/token" } })) as unknown as typeof fetch;
    await expect(
      fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, auth, { ...options, fetchImpl: redirectFetch }),
    ).rejects.toThrow(/redirect/i);
    const missingTokenFetch = vi.fn(async () => jsonResponse({ token_type: "Bearer" })) as unknown as typeof fetch;
    await expect(
      fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, auth, { ...options, fetchImpl: missingTokenFetch }),
    ).rejects.toThrow(/access_token/);
    const timeoutFetch = vi.fn(async () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    }) as unknown as typeof fetch;
    await expect(
      fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, auth, { ...options, fetchImpl: timeoutFetch, timeoutMs: 100 }),
    ).rejects.toThrow(/timed out/);
  });

  it("checks token endpoint URLs with assertSafeUrl and resolves env secrets", async () => {
    process.env.CF_OAUTH_SECRET = "env-secret";
    const assertSafeUrl = vi.fn(async () => {
      throw new Error("private address blocked");
    });
    const fetchImpl = vi.fn(async () => jsonResponse({ access_token: "t" })) as unknown as typeof fetch;
    await expect(
      fetchWithAuthProfile(
        new URL("https://api.mock/resource"),
        {},
        { type: "oauth2", tokenUrl: "https://169.254.169.254/token", clientId: "id", clientSecret: "env:CF_OAUTH_SECRET" },
        { fetchImpl, timeoutMs: 1000, allowPrivate: false, assertSafeUrl },
      ),
    ).rejects.toThrow(/private address blocked/);
    expect(assertSafeUrl).toHaveBeenCalledWith(new URL("https://169.254.169.254/token"), false);
  });
});

describe("mTLS auth profile", () => {
  it("performs https requests with client certificates and passes method, headers, body and TLS options", async () => {
    const captured: Array<{ url: string; options: https.RequestOptions; body: string }> = [];
    const httpsRequestImpl = ((url: URL, options: https.RequestOptions, callback: (res: http.IncomingMessage) => void) => {
      const req = new EventEmitter() as unknown as http.ClientRequest & { chunks: Buffer[] };
      const chunks: Buffer[] = [];
      (req as unknown as { write: (chunk: Buffer | string) => boolean }).write = (chunk) => {
        chunks.push(Buffer.from(chunk));
        return true;
      };
      (req as unknown as { setTimeout: (ms: number, cb?: () => void) => void }).setTimeout = () => undefined;
      (req as unknown as { destroy: (error?: Error) => void }).destroy = (error?: Error) => {
        if (error) req.emit("error", error);
      };
      (req as unknown as { end: () => void }).end = () => {
        captured.push({ url: url.toString(), options, body: Buffer.concat(chunks).toString("utf8") });
        const res = new EventEmitter() as unknown as http.IncomingMessage;
        Object.assign(res, { statusCode: 200, headers: { "content-type": "application/json", "set-cookie": ["a=1; Path=/", "b=2; Path=/"] } });
        queueMicrotask(() => {
          callback(res);
          res.emit("data", Buffer.from('{"ok":true}'));
          res.emit("end");
        });
      };
      return req;
    }) as unknown as typeof https.request;

    const response = await fetchWithAuthProfile(
      new URL("https://mtls.mock/resource"),
      { method: "POST", headers: { "content-type": "application/json", "x-custom": "yes" }, body: '{"hello":"world"}' },
      {
        type: "mtls",
        certPem: "-----BEGIN CERTIFICATE-----CERT",
        keyPem: "-----BEGIN PRIVATE KEY-----KEY",
        caPem: "-----BEGIN CERTIFICATE-----CA",
        passphrase: "secret-passphrase",
        rejectUnauthorized: false,
      },
      { fetchImpl: fetch, timeoutMs: 5000, allowPrivate: true, httpsRequestImpl },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"]);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toBe("https://mtls.mock/resource");
    expect(captured[0]?.body).toBe('{"hello":"world"}');
    expect(captured[0]?.options).toMatchObject({
      method: "POST",
      cert: "-----BEGIN CERTIFICATE-----CERT",
      key: "-----BEGIN PRIVATE KEY-----KEY",
      ca: "-----BEGIN CERTIFICATE-----CA",
      passphrase: "secret-passphrase",
      rejectUnauthorized: false,
      servername: "mtls.mock",
    });
    expect(captured[0]?.options.headers).toMatchObject({
      "content-type": "application/json",
      "x-custom": "yes",
      "content-length": "17",
    });
  });

  it("rejects non-https URLs, missing certificates and invalid body types before making a request", async () => {
    const httpsRequestImpl = vi.fn() as unknown as typeof https.request;
    const options = { fetchImpl: fetch, timeoutMs: 1000, allowPrivate: true, httpsRequestImpl };
    await expect(
      fetchWithAuthProfile(
        new URL("http://mtls.mock/resource"),
        {},
        { type: "mtls", certPem: "c", keyPem: "k" },
        options,
      ),
    ).rejects.toThrow(/requires an https URL/);
    await expect(
      fetchWithAuthProfile(new URL("https://mtls.mock/resource"), {}, { type: "mtls", certPem: "c" }, options),
    ).rejects.toThrow(/certificate and private key/);
    await expect(
      fetchWithAuthProfile(
        new URL("https://mtls.mock/resource"),
        { method: "POST", body: new Blob(["x"]) },
        { type: "mtls", certPem: "c", keyPem: "k" },
        options,
      ),
    ).rejects.toThrow(/support string, URLSearchParams/);
  });
});

describe("OAuth2 authorization-code and refresh-token flow", () => {
  const authorizationCodeAuth = {
    type: "oauth2",
    grantType: "authorization_code",
    authorizationUrl: "https://idp.mock/authorize?tenant=gov",
    tokenUrl: "https://auth.mock/token",
    clientId: "client-1",
    clientSecret: "secret-1",
    scope: "forms:read",
    audience: "https://api.mock",
    extraParams: { extra: "1" },
    tokenAuthMethod: "basic",
    tokenExpirySkewSeconds: 60,
  };

  it("validates, describes and redacts authorization-code profiles and builds authorization URLs", () => {
    expect(normalizeOAuth2GrantType(undefined)).toBe("client_credentials");
    expect(normalizeOAuth2GrantType("authorization-code")).toBe("authorization_code");
    expect(normalizeOAuth2GrantType("client_credentials")).toBe("client_credentials");
    expect(() => normalizeOAuth2GrantType("password")).toThrow(/grantType/);
    expect(() => validateAuthProfileConfig(authorizationCodeAuth)).not.toThrow();
    expect(() =>
      validateAuthProfileConfig({
        type: "oauth2",
        grantType: "authorization_code",
        tokenUrl: "https://auth.mock/token",
        clientId: "c",
        clientSecret: "s",
      }),
    ).toThrow(/authorizationUrl/);
    expect(() =>
      validateAuthProfileConfig({ ...authorizationCodeAuth, authorizationUrl: "ftp://idp.mock/authorize" }),
    ).toThrow(/authorizationUrl must use http or https/);
    expect(() =>
      validateAuthProfileConfig({ ...authorizationCodeAuth, authorizationUrl: "https://user:pass@idp.mock/authorize" }),
    ).toThrow(/must not include credentials/);
    expect(() => validateAuthProfileConfig({ ...authorizationCodeAuth, redirectUri: "not a url" })).toThrow(/redirectUri/);
    expect(() => validateAuthProfileConfig({ ...authorizationCodeAuth, usePkce: "yes" })).toThrow(/usePkce/);
    expect(() => validateAuthProfileConfig({ ...authorizationCodeAuth, authorizationParams: ["prompt"] })).toThrow(
      /authorizationParams/,
    );

    expect(describeAuthProfile(authorizationCodeAuth)).toEqual({
      type: "oauth2",
      grantType: "authorization_code",
      authorizationUrl: "https://idp.mock/authorize?tenant=gov",
      tokenUrl: "https://auth.mock/token",
      scope: "forms:read",
      usePkce: true,
      tokenAuthMethod: "basic",
    });
    expect(
      redactAuthProfile({ ...authorizationCodeAuth, refreshToken: "refresh-secret", accessToken: "access-secret" }),
    ).toMatchObject({
      clientSecret: "***",
      refreshToken: "***",
      accessToken: "***",
    });
    expect(
      redactAuthProfile({ ...authorizationCodeAuth, clientSecret: "env:CLIENT_SECRET", refreshToken: "env:REFRESH" }),
    ).toMatchObject({ clientSecret: "env:CLIENT_SECRET", refreshToken: "env:REFRESH" });

    const built = buildOAuth2AuthorizationUrl({
      config: {
        ...authorizationCodeAuth,
        authorizationParams: { prompt: "consent", access_type: "offline", state: "override", code_challenge: "override" },
      },
      state: "state-1",
      redirectUri: "https://admin.mock/admin/api/oauth2/callback",
    });
    const url = new URL(built.url);
    expect(url.origin + url.pathname).toBe("https://idp.mock/authorize");
    expect(url.searchParams.get("tenant")).toBe("gov");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("client-1");
    expect(url.searchParams.get("redirect_uri")).toBe("https://admin.mock/admin/api/oauth2/callback");
    expect(url.searchParams.get("state")).toBe("state-1");
    expect(url.searchParams.get("scope")).toBe("forms:read");
    expect(url.searchParams.get("audience")).toBe("https://api.mock");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBe(
      crypto.createHash("sha256").update(built.codeVerifier!).digest("base64url"),
    );
    expect(built.codeVerifier).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(built.url).not.toContain("secret-1");

    const noPkce = buildOAuth2AuthorizationUrl({
      config: { ...authorizationCodeAuth, usePkce: false },
      state: "state-2",
      redirectUri: "https://admin.mock/callback",
    });
    expect(noPkce.codeVerifier).toBeUndefined();
    expect(new URL(noPkce.url).searchParams.get("code_challenge")).toBeNull();
    expect(() =>
      buildOAuth2AuthorizationUrl({
        config: { ...authorizationCodeAuth, grantType: "client_credentials" },
        state: "state-3",
        redirectUri: "https://admin.mock/callback",
      }),
    ).toThrow(/authorization_code/);
  });

  it("exchanges codes, stores tokens, refreshes before expiry and on 401, and preserves rotated refresh tokens", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      let now = 1_800_000_000_000;
      const store = new OAuth2ConnectionStore(db, { now: () => now });
      const tokenRequests: Array<{ auth: string | null; body: URLSearchParams }> = [];
      const resourceAuth: string[] = [];
      let resourceStatus = 200;
      let refreshCount = 0;
      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "https://auth.mock/token") {
          const headers = new Headers(init?.headers);
          const body = new URLSearchParams(String(init?.body ?? ""));
          tokenRequests.push({ auth: headers.get("authorization"), body });
          const grant = body.get("grant_type");
          if (grant === "authorization_code") {
            expect(body.get("code")).toBe("code-123");
            expect(body.get("redirect_uri")).toBe("https://admin.mock/admin/api/oauth2/callback");
            expect(body.get("code_verifier")).toBe("verifier-abc");
            expect(body.get("client_id")).toBeNull();
            expect(body.get("client_secret")).toBeNull();
            expect(body.get("scope")).toBe("forms:read");
            expect(body.get("audience")).toBe("https://api.mock");
            expect(body.get("extra")).toBe("1");
            return jsonResponse({
              access_token: "access-1",
              refresh_token: "refresh-1",
              token_type: "Bearer",
              expires_in: 300,
              scope: "forms:read",
            });
          }
          if (grant === "refresh_token") {
            refreshCount += 1;
            if (body.get("refresh_token") === "refresh-1") {
              return jsonResponse({
                access_token: "access-2",
                refresh_token: "refresh-2",
                token_type: "Bearer",
                expires_in: 300,
              });
            }
            // Providers may omit refresh_token on refresh; the previous value must be preserved.
            return jsonResponse({
              access_token: `access-${refreshCount + 2}`,
              token_type: "Bearer",
              expires_in: 300,
            });
          }
          return jsonResponse({ error: "unsupported_grant_type" }, 400);
        }
        if (url === "https://api.mock/resource") {
          const headers = new Headers(init?.headers);
          resourceAuth.push(headers.get("authorization") ?? "");
          if (resourceStatus === 401) {
            resourceStatus = 200;
            return new Response("unauthorized", { status: 401 });
          }
          return jsonResponse({ ok: true });
        }
        return new Response("unexpected", { status: 500 });
      }) as unknown as typeof fetch;

      const connectionKey = oauth2ConnectionKey("connector", "crm", authorizationCodeAuth)!;
      const token = await exchangeOAuth2AuthorizationCode(
        authorizationCodeAuth,
        {
          code: "code-123",
          redirectUri: "https://admin.mock/admin/api/oauth2/callback",
          codeVerifier: "verifier-abc",
        },
        {
          fetchImpl,
          timeoutMs: 5000,
          allowPrivate: true,
          oauth2Tokens: store,
          connectionKey,
          now: () => now,
        },
      );
      expect(token).toMatchObject({
        accessToken: "access-1",
        refreshToken: "refresh-1",
        tokenType: "Bearer",
        scope: "forms:read",
        expiresAt: now + 300_000,
      });
      expect(tokenRequests[0]?.auth).toBe(`Basic ${Buffer.from("client-1:secret-1").toString("base64")}`);
      expect(store.getOAuth2Token(connectionKey)).toMatchObject({
        accessToken: "access-1",
        refreshToken: "refresh-1",
        expiresAt: now + 300_000,
      });
      expect(store.tokenSummary(connectionKey)).toMatchObject({
        connected: true,
        refreshTokenSet: true,
        expired: false,
        tokenType: "Bearer",
        scope: "forms:read",
      });
      expect(JSON.stringify(store.tokenSummary(connectionKey))).not.toContain("access-1");
      expect(JSON.stringify(store.tokenSummary(connectionKey))).not.toContain("refresh-1");

      const requestOptions = {
        fetchImpl,
        timeoutMs: 5000,
        allowPrivate: true,
        oauth2Tokens: store,
        connectionKey,
        now: () => now,
      };
      const first = await fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, authorizationCodeAuth, requestOptions);
      expect(first.status).toBe(200);
      expect(tokenRequests).toHaveLength(1);
      expect(resourceAuth[0]).toBe("Bearer access-1");

      // Advance inside the expiry skew window: refresh before the token actually expires.
      now += 245_000;
      await fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, authorizationCodeAuth, requestOptions);
      expect(tokenRequests).toHaveLength(2);
      expect(tokenRequests[1]?.body.get("grant_type")).toBe("refresh_token");
      expect(tokenRequests[1]?.body.get("refresh_token")).toBe("refresh-1");
      expect(tokenRequests[1]?.body.get("client_id")).toBeNull();
      expect(tokenRequests[1]?.body.get("client_secret")).toBeNull();
      expect(resourceAuth[1]).toBe("Bearer access-2");
      expect(store.getOAuth2Token(connectionKey)).toMatchObject({
        accessToken: "access-2",
        refreshToken: "refresh-2",
      });

      // A 401 forces exactly one refresh and retry even while the cached token is unexpired.
      resourceStatus = 401;
      await fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, authorizationCodeAuth, requestOptions);
      expect(tokenRequests).toHaveLength(3);
      expect(tokenRequests[2]?.body.get("grant_type")).toBe("refresh_token");
      expect(tokenRequests[2]?.body.get("refresh_token")).toBe("refresh-2");
      expect(resourceAuth).toEqual(["Bearer access-1", "Bearer access-2", "Bearer access-2", "Bearer access-4"]);
      expect(store.getOAuth2Token(connectionKey)).toMatchObject({
        accessToken: "access-4",
        refreshToken: "refresh-2",
      });

      // Without a stored grant or external refresh token the failure explains how to authorize.
      const missingKey = oauth2ConnectionKey("lookup", "crm-lookup", authorizationCodeAuth)!;
      const missingOptions = { ...requestOptions, connectionKey: missingKey };
      await expect(
        fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, authorizationCodeAuth, missingOptions),
      ).rejects.toThrow(/authorised connection/i);

      // External env: refresh token fallback seeds the store and uses body client auth.
      process.env.CF_OAUTH_REFRESH = "env-refresh-1";
      const externalConfig = { ...authorizationCodeAuth, refreshToken: "env:CF_OAUTH_REFRESH", tokenAuthMethod: "body" };
      const externalKey = oauth2ConnectionKey("lookup", "crm-lookup", externalConfig)!;
      await fetchWithAuthProfile(
        new URL("https://api.mock/resource"),
        {},
        externalConfig,
        { ...requestOptions, connectionKey: externalKey },
      );
      const lastTokenRequest = tokenRequests.at(-1)!;
      expect(lastTokenRequest.body.get("grant_type")).toBe("refresh_token");
      expect(lastTokenRequest.body.get("refresh_token")).toBe("env-refresh-1");
      expect(lastTokenRequest.body.get("client_id")).toBe("client-1");
      expect(lastTokenRequest.body.get("client_secret")).toBe("secret-1");
      expect(lastTokenRequest.auth).toBeNull();
      expect(store.getOAuth2Token(externalKey)).toMatchObject({
        accessToken: "access-5",
        refreshToken: "env-refresh-1",
      });

      // Exchanging a code with an invalid auth profile or missing code fails clearly.
      await expect(
        exchangeOAuth2AuthorizationCode(
          { ...authorizationCodeAuth, grantType: "client_credentials" },
          { code: "code", redirectUri: "https://admin.mock/callback" },
          { ...requestOptions, oauth2Tokens: store },
        ),
      ).rejects.toThrow(/authorization_code/);
      await expect(
        exchangeOAuth2AuthorizationCode(
          authorizationCodeAuth,
          { code: "  ", redirectUri: "https://admin.mock/callback" },
          { ...requestOptions, oauth2Tokens: store },
        ),
      ).rejects.toThrow(/did not include a code/);
    } finally {
      db.close();
    }
  });

  it("stores single-use authorization requests with expiry and tracks disconnect state", () => {
    const db = new DatabaseSync(":memory:");
    try {
      let now = 1_800_000_000_000;
      const store = new OAuth2ConnectionStore(db, { now: () => now });
      store.saveAuthorizationRequest({
        state: "state-a",
        connectionKey: "connector:crm:abc",
        resourceType: "connector",
        resourceId: "crm",
        userId: "user-1",
        redirectUri: "https://admin.mock/admin/api/oauth2/callback",
        codeVerifier: "verifier-a",
        returnTo: "/admin/connectors",
        ttlMs: 60_000,
      });
      const consumed = store.consumeAuthorizationRequest("state-a");
      expect(consumed).toMatchObject({
        state: "state-a",
        connectionKey: "connector:crm:abc",
        resourceType: "connector",
        resourceId: "crm",
        userId: "user-1",
        redirectUri: "https://admin.mock/admin/api/oauth2/callback",
        codeVerifier: "verifier-a",
        returnTo: "/admin/connectors",
      });
      expect(store.consumeAuthorizationRequest("state-a")).toBeUndefined();

      store.saveAuthorizationRequest({
        state: "state-b",
        connectionKey: "connector:crm:abc",
        resourceType: "connector",
        resourceId: "crm",
        userId: "user-1",
        redirectUri: "https://admin.mock/admin/api/oauth2/callback",
        ttlMs: 60_000,
      });
      now += 61_000;
      expect(store.consumeAuthorizationRequest("state-b")).toBeUndefined();

      store.setOAuth2Token("connector:crm:abc", {
        accessToken: "a1",
        refreshToken: "r1",
        tokenType: "Bearer",
        expiresAt: now + 10_000,
      });
      expect(store.tokenSummary("connector:crm:abc")).toMatchObject({
        connected: true,
        expired: false,
        refreshTokenSet: true,
      });
      // A token refresh response without refresh_token keeps the previous refresh token.
      store.setOAuth2Token("connector:crm:abc", { accessToken: "a2", tokenType: "Bearer", expiresAt: now + 20_000 });
      expect(store.getOAuth2Token("connector:crm:abc")).toMatchObject({
        accessToken: "a2",
        refreshToken: "r1",
      });
      now += 25_000;
      expect(store.tokenSummary("connector:crm:abc")).toMatchObject({ connected: true, expired: true });
      expect(store.deleteOAuth2Token("connector:crm:abc")).toBe(true);
      expect(store.deleteOAuth2Token("connector:crm:abc")).toBe(false);
      expect(store.tokenSummary("connector:crm:abc")).toEqual({ connected: false });
    } finally {
      db.close();
    }
  });
});

describe("AWS Signature Version 4 auth profile", () => {
  it("validates, describes and redacts AWS SigV4 profiles including env references", () => {
    const valid = {
      type: "awsSigV4",
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
      region: "eu-west-2",
      service: "s3",
    };
    expect(() => validateAuthProfileConfig(valid)).not.toThrow();
    expect(() => validateAuthProfileConfig({ ...valid, type: "aws-sigv4" })).not.toThrow();
    expect(() => validateAuthProfileConfig({ ...valid, type: "sigv4" })).not.toThrow();
    expect(() => validateAuthProfileConfig({ ...valid, accessKeyId: undefined })).toThrow(/accessKeyId/);
    expect(() => validateAuthProfileConfig({ ...valid, secretAccessKey: "" })).toThrow(/secretAccessKey/);
    expect(() => validateAuthProfileConfig({ ...valid, region: "" })).toThrow(/region/);
    expect(() => validateAuthProfileConfig({ ...valid, region: "bad region" })).toThrow(/region is invalid/);
    expect(() => validateAuthProfileConfig({ ...valid, service: "" })).toThrow(/service/);
    expect(() => validateAuthProfileConfig({ ...valid, service: "bad/service" })).toThrow(/service is invalid/);
    expect(() => validateAuthProfileConfig({ ...valid, unsignedPayload: "yes" })).toThrow(/unsignedPayload/);
    expect(() => validateAuthProfileConfig({ ...valid, includeContentSha256: 1 })).toThrow(/includeContentSha256/);

    expect(describeAuthProfile(valid)).toEqual({
      type: "awsSigV4",
      region: "eu-west-2",
      service: "s3",
      sessionTokenSet: false,
    });
    expect(
      describeAuthProfile({ ...valid, sessionToken: "env:AWS_SESSION_TOKEN", unsignedPayload: true }),
    ).toEqual({
      type: "awsSigV4",
      region: "eu-west-2",
      service: "s3",
      sessionTokenSet: true,
      unsignedPayload: true,
    });
    expect(JSON.stringify(describeAuthProfile({ ...valid, secretAccessKey: "super-secret" }))).not.toContain(
      "super-secret",
    );
    expect(redactAuthProfile({ ...valid, sessionToken: "session-secret" })).toMatchObject({
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: "***",
      sessionToken: "***",
    });
    expect(
      redactAuthProfile({
        ...valid,
        accessKeyId: "env:AWS_ACCESS_KEY_ID",
        secretAccessKey: "env:AWS_SECRET_ACCESS_KEY",
        sessionToken: "env:AWS_SESSION_TOKEN",
      }),
    ).toMatchObject({
      accessKeyId: "env:AWS_ACCESS_KEY_ID",
      secretAccessKey: "env:AWS_SECRET_ACCESS_KEY",
      sessionToken: "env:AWS_SESSION_TOKEN",
    });
  });

  it("signs a GET request to match the AWS SigV4 get-vanilla test vector", async () => {
    const calls: Array<{ url: string; method?: string; headers: Record<string, string>; body?: string }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        ...(init?.method ? { method: init.method } : {}),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      return jsonResponse({ ok: true });
    }) as unknown as typeof fetch;
    const config = {
      type: "awsSigV4",
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
      region: "us-east-1",
      service: "service",
    };
    await fetchWithAuthProfile(new URL("https://example.amazonaws.com/"), { method: "GET" }, config, {
      fetchImpl,
      timeoutMs: 5000,
      allowPrivate: true,
      now: () => Date.parse("2015-08-30T12:36:00.000Z"),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.headers["x-amz-date"]).toBe("20150830T123600Z");
    expect(calls[0]?.headers["x-amz-content-sha256"]).toBeUndefined();
    expect(calls[0]?.headers.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
    );
  });

  it("signs POST bodies, encoded paths/query ordering, session tokens, S3 payload headers and env secret references", async () => {
    process.env.CF_AWS_ACCESS_KEY = "AKIDEXAMPLE";
    process.env.CF_AWS_SECRET_KEY = "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY";
    process.env.CF_AWS_SESSION = "session-token";
    const calls: Array<{ headers: Record<string, string>; body?: string; method?: string }> = [];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
        ...(init?.method ? { method: init.method } : {}),
      });
      return jsonResponse({ ok: true });
    }) as unknown as typeof fetch;
    const config = {
      type: "awsSigV4",
      accessKeyId: "env:CF_AWS_ACCESS_KEY",
      secretAccessKey: "env:CF_AWS_SECRET_KEY",
      sessionToken: "env:CF_AWS_SESSION",
      region: "eu-west-2",
      service: "s3",
    };
    const body = JSON.stringify({ name: "Ada" });
    const nowMs = Date.parse("2026-12-24T12:00:00.000Z");
    await fetchWithAuthProfile(
      new URL("https://bucket.s3.eu-west-2.amazonaws.com/a%20b/c?z=last&a=first&a=second&empty="),
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-custom": "  spaced   value " },
        body,
      },
      config,
      { fetchImpl, timeoutMs: 5000, allowPrivate: true, now: () => nowMs },
    );
    const headers = calls[0]!.headers;
    const payloadHash = crypto.createHash("sha256").update(body).digest("hex");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.body).toBe(body);
    expect(headers["x-amz-date"]).toBe("20261224T120000Z");
    expect(headers["x-amz-security-token"]).toBe("session-token");
    expect(headers["x-amz-content-sha256"]).toBe(payloadHash);

    const canonicalRequest = [
      "POST",
      "/a%20b/c",
      "a=first&a=second&empty=&z=last",
      [
        "content-type:application/json",
        "host:bucket.s3.eu-west-2.amazonaws.com",
        `x-amz-content-sha256:${payloadHash}`,
        "x-amz-date:20261224T120000Z",
        "x-amz-security-token:session-token",
        "x-custom:spaced value",
        "",
      ].join("\n"),
      "content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token;x-custom",
      payloadHash,
    ].join("\n");
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      "20261224T120000Z",
      "20261224/eu-west-2/s3/aws4_request",
      crypto.createHash("sha256").update(canonicalRequest).digest("hex"),
    ].join("\n");
    const dateKey = crypto
      .createHmac("sha256", "AWS4wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY")
      .update("20261224")
      .digest();
    const regionKey = crypto.createHmac("sha256", dateKey).update("eu-west-2").digest();
    const serviceKey = crypto.createHmac("sha256", regionKey).update("s3").digest();
    const signingKey = crypto.createHmac("sha256", serviceKey).update("aws4_request").digest();
    const signature = crypto.createHmac("sha256", signingKey).update(stringToSign).digest("hex");
    expect(headers.authorization).toBe(
      `AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261224/eu-west-2/s3/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token;x-custom, Signature=${signature}`,
    );

    // Non-S3 services omit x-amz-content-sha256 unless requested; unsigned payloads use UNSIGNED-PAYLOAD.
    await fetchWithAuthProfile(
      new URL("https://api.mock/items"),
      { method: "POST", body: "{}" },
      { ...config, service: "execute-api", unsignedPayload: true, includeContentSha256: true },
      { fetchImpl, timeoutMs: 5000, allowPrivate: true, now: () => nowMs },
    );
    expect(calls[1]?.headers["x-amz-content-sha256"]).toBe("UNSIGNED-PAYLOAD");
    expect(calls[1]?.headers.authorization).toContain("SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token");
    expect(calls[1]?.headers.authorization).toContain(
      `Credential=AKIDEXAMPLE/20261224/eu-west-2/execute-api/aws4_request`,
    );

    // A configured header override for authorization/x-amz-* is replaced by a fresh signature.
    await fetchWithAuthProfile(
      new URL("https://api.mock/items"),
      { headers: { authorization: "stale", "x-amz-date": "stale", "x-amz-content-sha256": "stale" } },
      { ...config, service: "execute-api" },
      { fetchImpl, timeoutMs: 5000, allowPrivate: true, now: () => nowMs },
    );
    expect(calls[2]?.headers["x-amz-date"]).toBe("20261224T120000Z");
    expect(calls[2]?.headers["x-amz-content-sha256"]).toBeUndefined();
    expect(calls[2]?.headers.authorization).toContain("SignedHeaders=host;x-amz-date;x-amz-security-token");

    // Missing env references fail clearly, and unsupported body types are rejected.
    delete process.env.CF_AWS_SECRET_KEY;
    await expect(
      fetchWithAuthProfile(new URL("https://api.mock/items"), {}, config, {
        fetchImpl,
        timeoutMs: 5000,
        allowPrivate: true,
        now: () => nowMs,
      }),
    ).rejects.toThrow(/CF_AWS_SECRET_KEY/);
    await expect(
      fetchWithAuthProfile(
        new URL("https://api.mock/items"),
        { method: "POST", body: new FormData() },
        { ...config, secretAccessKey: "secret" },
        { fetchImpl, timeoutMs: 5000, allowPrivate: true, now: () => nowMs },
      ),
    ).rejects.toThrow(/support string, URLSearchParams/);
  });
});

describe("resource integration for auth profiles", () => {
  it("applies lookup source auth profiles and validates their config", async () => {
    process.env.CF_LOOKUP_KEY = "lookup-secret";
    expect(() =>
      validateLookupSourceConfig("http", { url: "https://lookup.mock/items", auth: { type: "apikey", value: "k" } }),
    ).not.toThrow();
    expect(() =>
      validateLookupSourceConfig("http", { url: "https://lookup.mock/items", auth: { type: "oauth2", tokenUrl: "https://auth.mock/token" } }),
    ).toThrow(/clientId/);

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://lookup.mock/items?q=bri");
      const headers = new Headers(init?.headers);
      expect(headers.get("x-api-key")).toBe("lookup-secret");
      expect(headers.get("x-static")).toBe("1");
      expect(init?.redirect).toBe("manual");
      return jsonResponse([{ label: "Bristol", value: "BRI" }]);
    }) as unknown as typeof fetch;
    const choices = await executeLookupSource(
      {
        id: "secure-lookup",
        name: "Secure lookup",
        type: "http",
        aliases: [],
        config: {
          url: "https://lookup.mock/items",
          allowPrivate: true,
          headers: { "x-static": "1" },
          auth: { type: "apiKey", value: "env:CF_LOOKUP_KEY", header: "X-API-Key" },
        },
        enabled: true,
        createdAt: "2026-12-24T00:00:00.000Z",
        updatedAt: "2026-12-24T00:00:00.000Z",
      },
      { inputs: { q: "bri" } },
      { db: undefined, fetchImpl },
    );
    expect(choices).toMatchObject([{ label: "Bristol", value: "BRI" }]);
    expect(choices).toHaveLength(1);
  });

  it("signs lookup and connector requests with AWS SigV4 through the resource runtime", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const resources = new HostResourceStore(db);
      const now = "2026-12-24T12:00:00.000Z";
      const auth = {
        type: "awsSigV4",
        accessKeyId: "AKIDEXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
        region: "eu-west-2",
        service: "execute-api",
      };
      resources.saveLookupSource(
        {
          id: "aws-lookup",
          name: "AWS lookup",
          type: "http",
          aliases: [],
          config: { url: "https://aws.mock/items", allowPrivate: true, auth },
          enabled: true,
        },
        now,
      );
      resources.saveActionConnector(
        {
          id: "aws-hook",
          name: "AWS hook",
          type: "http",
          aliases: [],
          config: { baseUrl: "https://aws.mock", allowPrivate: true, auth },
          enabled: true,
        },
        now,
      );
      const calls: Array<{ url: string; headers: Record<string, string> }> = [];
      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
        if (url === "https://aws.mock/items") return jsonResponse([]);
        return jsonResponse({ received: true });
      }) as unknown as typeof fetch;
      const nowMs = Date.parse(now);
      await executeLookupSource(
        resources.getLookupSource("aws-lookup")!,
        { inputs: {} },
        { db: undefined, fetchImpl, now: () => nowMs },
      );
      expect(calls[0]?.url).toBe("https://aws.mock/items");
      expect(calls[0]?.headers["x-amz-date"]).toBe("20261224T120000Z");
      expect(calls[0]?.headers.authorization).toMatch(
        /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261224\/eu-west-2\/execute-api\/aws4_request, SignedHeaders=host;x-amz-date, Signature=[0-9a-f]{64}$/,
      );

      const executor = createHostActionExecutor({ resources, fetchImpl, now: () => nowMs });
      await executor.executeActionWithConnector(
        {
          id: "hook",
          type: "http",
          title: "AWS hook",
          connector: "aws-hook",
          config: { path: "/hook", method: "POST" },
        },
        {
          definition: { format: "crownforms/form" as const, version: "1.0" as const, id: "f", name: "f", sections: [] },
          payload: {
            formId: "f",
            name: "f",
            title: "Form",
            values: { name: "Ada" },
            tokens: {},
            valid: true,
            submittedAt: now,
            reference: "REF-1",
          },
        },
      );
      expect(calls[1]?.url).toBe("https://aws.mock/hook");
      expect(calls[1]?.headers["x-amz-date"]).toBe("20261224T120000Z");
      expect(calls[1]?.headers["x-amz-content-sha256"]).toBeUndefined();
      expect(calls[1]?.headers.authorization).toMatch(
        /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261224\/eu-west-2\/execute-api\/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=[0-9a-f]{64}$/,
      );
    } finally {
      db.close();
    }
  });

  it("applies action connector auth profiles, supports action-level overrides and redacts previews", async () => {
    process.env.CF_HOOK_PASSWORD = "hook-password";
    expect(() =>
      validateActionConnectorConfig("http", { baseUrl: "https://hook.mock", auth: { type: "basic", username: "svc", password: "p" } }),
    ).not.toThrow();
    expect(() => validateActionConnectorConfig("http", { baseUrl: "https://hook.mock", auth: { type: "bearer" } })).toThrow(/token/);

    const db = new DatabaseSync(":memory:");
    try {
      const resources = new HostResourceStore(db);
      const now = "2026-12-24T12:00:00.000Z";
      resources.saveActionConnector(
        {
          id: "secure-hook",
          name: "Secure hook",
          type: "http",
          aliases: [],
          config: {
            baseUrl: "https://hook.mock",
            path: "/submit",
            allowPrivate: true,
            auth: { type: "basic", username: "svc", password: "env:CF_HOOK_PASSWORD" },
            headers: { "x-source": "crownforms" },
          },
          enabled: true,
        },
        now,
      );
      const calls: Array<{ url: string; auth: string | null; source: string | null; body: string }> = [];
      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        calls.push({
          url: String(input),
          auth: headers.get("authorization"),
          source: headers.get("x-source"),
          body: String(init?.body ?? ""),
        });
        return jsonResponse({ received: true });
      }) as unknown as typeof fetch;
      const executor = createHostActionExecutor({ resources, fetchImpl });
      const baseAction: FormAction = {
        id: "notify",
        type: "http",
        title: "Notify webhook",
        connector: "secure-hook",
        config: { path: "/submit" },
      };
      const context = {
        definition: { format: "crownforms/form" as const, version: "1.0" as const, id: "f", name: "f", sections: [] },
        payload: {
          formId: "f",
          name: "f",
          title: "Form",
          values: { name: "Ada" },
          tokens: {},
          valid: true,
          submittedAt: now,
          reference: "REF-1",
        },
      };
      await executor.executeActionWithConnector(baseAction, context);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe("https://hook.mock/submit");
      expect(calls[0]?.auth).toBe(`Basic ${Buffer.from("svc:hook-password").toString("base64")}`);
      expect(calls[0]?.source).toBe("crownforms");
      expect(JSON.parse(calls[0]!.body)).toMatchObject({ reference: "REF-1", values: { name: "Ada" } });

      // Action-level auth overrides the connector profile.
      await executor.executeActionWithConnector(
        { ...baseAction, config: { path: "/submit", auth: { type: "bearer", token: "action-token" } } },
        context,
      );
      expect(calls[1]?.auth).toBe("Bearer action-token");

      // Previews describe the auth profile without exposing secrets.
      const connector = resources.getActionConnector("secure-hook")!;
      const preview = executor.previewAction(connector, baseAction, { values: { name: "Ada" } });
      expect(preview.preview).toMatchObject({ auth: { type: "basic" } });
      expect(JSON.stringify(preview)).not.toContain("hook-password");
      expect(JSON.stringify(preview)).not.toContain("c2Vj");
    } finally {
      db.close();
    }
  });
});

describe("AWS SigV4 presigned URLs and credential-provider chains", () => {
  const baseConfig = {
    type: "awsSigV4",
    accessKeyId: "AKIDEXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    region: "eu-west-2",
    service: "s3",
  };
  const metadataJson = (token = "session-token") =>
    JSON.stringify({
      AccessKeyId: "ASIAMETA",
      SecretAccessKey: "meta-secret",
      Token: token,
      Expiration: "2026-12-24T13:00:00.000Z",
    });

  it("validates credential-provider and presign options and describes them safely", () => {
    expect(() => validateAuthProfileConfig({ ...baseConfig, credentialProvider: "env", accessKeyId: undefined, secretAccessKey: undefined })).not.toThrow();
    expect(() => validateAuthProfileConfig({ ...baseConfig, credentialProvider: "sharedFile", accessKeyId: undefined, secretAccessKey: undefined, profile: "gov" })).not.toThrow();
    expect(() => validateAuthProfileConfig({ ...baseConfig, credentialProvider: "ecs", accessKeyId: undefined, secretAccessKey: undefined })).not.toThrow();
    expect(() => validateAuthProfileConfig({ ...baseConfig, credentialProvider: "imds", accessKeyId: undefined, secretAccessKey: undefined })).not.toThrow();
    expect(() => validateAuthProfileConfig({ ...baseConfig, credentialProvider: "chain", accessKeyId: undefined, secretAccessKey: undefined })).not.toThrow();
    expect(() => validateAuthProfileConfig({ ...baseConfig, credentialProvider: "sso" })).toThrow(/credentialProvider/);
    expect(() => validateAuthProfileConfig({ ...baseConfig, credentialProvider: "env", secretAccessKey: undefined })).toThrow(/both accessKeyId and secretAccessKey/);
    expect(() => validateAuthProfileConfig({ ...baseConfig, profile: "" })).toThrow(/profile/);
    expect(() => validateAuthProfileConfig({ ...baseConfig, credentialsFile: "" })).toThrow(/credentialsFile/);
    expect(() => validateAuthProfileConfig({ ...baseConfig, presign: "yes" })).toThrow(/presign must be a boolean/);
    expect(() => validateAuthProfileConfig({ ...baseConfig, presignExpiresSeconds: 0 })).toThrow(/between 1 and 604800/);
    expect(() => validateAuthProfileConfig({ ...baseConfig, presignExpiresSeconds: 604801 })).toThrow(/between 1 and 604800/);
    expect(() => validateAuthProfileConfig({ ...baseConfig, presignExpiresSeconds: 1.5 })).toThrow(/between 1 and 604800/);
    expect(
      describeAuthProfile({
        ...baseConfig,
        accessKeyId: undefined,
        secretAccessKey: undefined,
        credentialProvider: "chain",
        presign: true,
        presignExpiresSeconds: 300,
      }),
    ).toEqual({
      type: "awsSigV4",
      region: "eu-west-2",
      service: "s3",
      sessionTokenSet: false,
      credentialProvider: "chain",
      presign: true,
      presignExpiresSeconds: 300,
    });
    expect(JSON.stringify(describeAuthProfile({ ...baseConfig, profile: "gov" }))).not.toContain("secret");
  });

  it("resolves static, env, shared-file, ECS and IMDS credentials with caching and chain fallback", async () => {
    expect(await resolveAwsCredentials(baseConfig)).toMatchObject({
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: baseConfig.secretAccessKey,
      source: "static",
    });
    expect(
      await resolveAwsCredentials(
        { ...baseConfig, accessKeyId: "env:TEST_AWS_AK", secretAccessKey: "env:TEST_AWS_SK", sessionToken: "env:TEST_AWS_ST" },
        { env: { TEST_AWS_AK: "AKENV", TEST_AWS_SK: "SKENV", TEST_AWS_ST: "STENV" } },
      ),
    ).toEqual({
      accessKeyId: "AKENV",
      secretAccessKey: "SKENV",
      sessionToken: "STENV",
      source: "static",
    });
    await expect(
      resolveAwsCredentials({ ...baseConfig, accessKeyId: "env:TEST_AWS_MISSING" }, { env: {} }),
    ).rejects.toThrow(/TEST_AWS_MISSING/);
    await expect(resolveAwsCredentials({ ...baseConfig, accessKeyId: undefined })).rejects.toThrow(/static credentials require/);

    const envCredentials = await resolveAwsCredentials(
      { type: "awsSigV4", credentialProvider: "env", region: "eu-west-2", service: "s3" },
      { env: { AWS_ACCESS_KEY_ID: "AKENV", AWS_SECRET_ACCESS_KEY: "SKENV", AWS_SESSION_TOKEN: "STENV" } },
    );
    expect(envCredentials).toEqual({
      accessKeyId: "AKENV",
      secretAccessKey: "SKENV",
      sessionToken: "STENV",
      source: "env",
    });
    await expect(
      resolveAwsCredentials(
        { type: "awsSigV4", credentialProvider: "env", region: "eu-west-2", service: "s3" },
        { env: {} },
      ),
    ).rejects.toThrow(/environment credentials are not set/);

    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "crown-aws-creds-"));
    try {
      fs.mkdirSync(path.join(tempHome, ".aws"));
      fs.writeFileSync(
        path.join(tempHome, ".aws", "credentials"),
        [
          "# comment",
          "[default]",
          "aws_access_key_id = AKDEFAULT",
          "aws_secret_access_key = SKDEFAULT",
          "",
          "[profile gov]",
          "aws_access_key_id = AKGOV",
          "aws_secret_access_key = SKGOV",
          "aws_session_token = STGOV",
        ].join("\n"),
      );
      expect(
        await resolveAwsCredentials(
          { type: "awsSigV4", credentialProvider: "sharedFile", region: "eu-west-2", service: "s3" },
          { homeDir: tempHome, env: {} },
        ),
      ).toEqual({ accessKeyId: "AKDEFAULT", secretAccessKey: "SKDEFAULT", source: "sharedFile" });
      expect(
        await resolveAwsCredentials(
          { type: "awsSigV4", credentialProvider: "sharedFile", profile: "gov", region: "eu-west-2", service: "s3" },
          { homeDir: tempHome, env: {} },
        ),
      ).toEqual({
        accessKeyId: "AKGOV",
        secretAccessKey: "SKGOV",
        sessionToken: "STGOV",
        source: "sharedFile",
      });
      expect(
        await resolveAwsCredentials(
          { type: "awsSigV4", credentialProvider: "sharedFile", credentialsFile: "~/.aws/credentials", region: "eu-west-2", service: "s3" },
          { homeDir: tempHome, env: { AWS_PROFILE: "gov" } },
        ),
      ).toMatchObject({ accessKeyId: "AKGOV" });
      await expect(
        resolveAwsCredentials(
          { type: "awsSigV4", credentialProvider: "sharedFile", profile: "missing", region: "eu-west-2", service: "s3" },
          { homeDir: tempHome, env: {} },
        ),
      ).rejects.toThrow(/no profile "missing"/);
      await expect(
        resolveAwsCredentials(
          { type: "awsSigV4", credentialProvider: "sharedFile", credentialsFile: path.join(tempHome, "missing"), region: "eu-west-2", service: "s3" },
          { homeDir: tempHome, env: {} },
        ),
      ).rejects.toThrow(/could not be read/);
    } finally {
      fs.rmSync(tempHome, { recursive: true, force: true });
    }

    const ecsCalls: Array<{ url: string; headers: Record<string, string> }> = [];
    const ecsFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      ecsCalls.push({ url: String(input), headers: Object.fromEntries(new Headers(init?.headers).entries()) });
      return new Response(metadataJson(), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const nowMs = Date.parse("2026-12-24T12:00:00.000Z");
    const ecsEnv = {
      AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: "/v2/credentials/abc",
      AWS_CONTAINER_AUTHORIZATION_TOKEN: "ecs-token",
    };
    const ecsConfig = { type: "awsSigV4", credentialProvider: "ecs", region: "eu-west-2", service: "s3" };
    const ecsFirst = await resolveAwsCredentials(ecsConfig, { fetchImpl: ecsFetch, env: ecsEnv, now: () => nowMs });
    const ecsSecond = await resolveAwsCredentials(ecsConfig, { fetchImpl: ecsFetch, env: ecsEnv, now: () => nowMs });
    expect(ecsFirst).toEqual({
      accessKeyId: "ASIAMETA",
      secretAccessKey: "meta-secret",
      sessionToken: "session-token",
      expiration: "2026-12-24T13:00:00.000Z",
      source: "ecs",
    });
    expect(ecsSecond).toEqual(ecsFirst);
    expect(ecsCalls).toHaveLength(1);
    expect(ecsCalls[0]).toEqual({
      url: "http://169.254.170.2/v2/credentials/abc",
      headers: { accept: "application/json", authorization: "ecs-token" },
    });
    await resolveAwsCredentials(ecsConfig, {
      fetchImpl: ecsFetch,
      env: { AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: "/v2/credentials/abc" },
      now: () => nowMs + 61 * 60_000,
    });
    expect(ecsCalls).toHaveLength(2);
    await expect(
      resolveAwsCredentials(ecsConfig, { fetchImpl: ecsFetch, env: {} }),
    ).rejects.toThrow(/ECS credentials are not configured/);
    await expect(
      resolveAwsCredentials(ecsConfig, {
        fetchImpl: ecsFetch,
        env: { AWS_CONTAINER_CREDENTIALS_FULL_URI: "http://169.254.170.3/creds" },
      }),
    ).rejects.toThrow(/must use https for non-loopback/);
    await expect(
      resolveAwsCredentials(ecsConfig, {
        fetchImpl: ecsFetch,
        env: { AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: "http://evil/x" },
      }),
    ).rejects.toThrow(/absolute path/);

    const imdsCalls: Array<{ url: string; method: string; token?: string }> = [];
    const imdsFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      imdsCalls.push({
        url: String(input),
        method: init?.method ?? "GET",
        ...(headers.get("x-aws-ec2-metadata-token") ? { token: headers.get("x-aws-ec2-metadata-token")! } : {}),
      });
      if (String(input).endsWith("/latest/api/token")) return new Response("imds-token", { status: 200 });
      if (String(input).endsWith("/latest/meta-data/iam/security-credentials/")) return new Response("my-role\n", { status: 200 });
      return new Response(metadataJson("imds-session"), { status: 200 });
    }) as unknown as typeof fetch;
    const imdsConfig = { type: "awsSigV4", credentialProvider: "imds", region: "eu-west-2", service: "s3" };
    const imdsEnv = { AWS_EC2_METADATA_SERVICE_ENDPOINT: "http://127.0.0.1:1338/" };
    const imds = await resolveAwsCredentials(imdsConfig, { fetchImpl: imdsFetch, env: imdsEnv, now: () => nowMs });
    expect(imds).toMatchObject({
      accessKeyId: "ASIAMETA",
      sessionToken: "imds-session",
      source: "imds",
    });
    expect(imdsCalls).toEqual([
      { url: "http://127.0.0.1:1338/latest/api/token", method: "PUT" },
      { url: "http://127.0.0.1:1338/latest/meta-data/iam/security-credentials/", method: "GET", token: "imds-token" },
      {
        url: "http://127.0.0.1:1338/latest/meta-data/iam/security-credentials/my-role",
        method: "GET",
        token: "imds-token",
      },
    ]);
    await resolveAwsCredentials(imdsConfig, { fetchImpl: imdsFetch, env: imdsEnv, now: () => nowMs + 1000 });
    expect(imdsCalls).toHaveLength(3);

    // IMDSv1 fallback when the token endpoint is unavailable.
    imdsCalls.length = 0;
    const imdsV1Fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      imdsCalls.push({ url: String(input), method: init?.method ?? "GET" });
      if (String(input).endsWith("/latest/api/token")) return new Response("denied", { status: 403 });
      if (String(input).endsWith("/latest/meta-data/iam/security-credentials/")) return new Response("role-v1", { status: 200 });
      expect(headers.get("x-aws-ec2-metadata-token")).toBeNull();
      return new Response(metadataJson("v1-session"), { status: 200 });
    }) as unknown as typeof fetch;
    clearAwsCredentialCache();
    expect(
      await resolveAwsCredentials(imdsConfig, {
        fetchImpl: imdsV1Fetch,
        env: { AWS_EC2_METADATA_SERVICE_ENDPOINT: "http://127.0.0.1:1339" },
        now: () => nowMs,
      }),
    ).toMatchObject({ sessionToken: "v1-session" });

    const chainCalls: string[] = [];
    const chainFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      chainCalls.push(String(input));
      if (String(input).endsWith("/latest/api/token")) return new Response("t", { status: 200 });
      if (String(input).endsWith("/latest/meta-data/iam/security-credentials/")) return new Response("chain-role", { status: 200 });
      return new Response(metadataJson("chain-session"), { status: 200 });
    }) as unknown as typeof fetch;
    const chainConfig = { type: "awsSigV4", credentialProvider: "chain", region: "eu-west-2", service: "s3" };
    const chained = await resolveAwsCredentials(chainConfig, {
      fetchImpl: chainFetch,
      env: { AWS_ACCESS_KEY_ID: "AKCHAIN", AWS_SECRET_ACCESS_KEY: "SKCHAIN" },
    });
    expect(chained).toEqual({ accessKeyId: "AKCHAIN", secretAccessKey: "SKCHAIN", source: "env" });
    expect(chainCalls).toHaveLength(0);
    const chainedImds = await resolveAwsCredentials(chainConfig, {
      fetchImpl: chainFetch,
      env: { AWS_EC2_METADATA_SERVICE_ENDPOINT: "http://127.0.0.1:1340" },
      homeDir: os.tmpdir(),
      now: () => nowMs,
    });
    expect(chainedImds).toMatchObject({ source: "imds", sessionToken: "chain-session" });
    const failingFetch = vi.fn(async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    await expect(
      resolveAwsCredentials(chainConfig, {
        fetchImpl: failingFetch,
        env: { AWS_EC2_METADATA_SERVICE_ENDPOINT: "http://127.0.0.1:1341" },
        homeDir: os.tmpdir(),
      }),
    ).rejects.toThrow(/credential provider chain failed: env:/);
    await expect(
      resolveAwsCredentials({ ...baseConfig, credentialProvider: "weird" }),
    ).rejects.toThrow(/Unsupported AWS credentialProvider/);
  });

  it("builds presigned URLs, signs requests with provider credentials and rejects invalid presign options", async () => {
    const nowMs = Date.parse("2026-12-24T12:00:00.000Z");
    const presigned = presignAwsV4Url(
      new URL("https://bucket.s3.eu-west-2.amazonaws.com/a%20b/file.pdf?versionId=2"),
      "GET",
      300,
      baseConfig,
      nowMs,
    );
    expect(presigned.origin + presigned.pathname).toBe("https://bucket.s3.eu-west-2.amazonaws.com/a%20b/file.pdf");
    expect(presigned.searchParams.get("versionId")).toBe("2");
    expect(presigned.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(presigned.searchParams.get("X-Amz-Credential")).toBe(
      "AKIDEXAMPLE/20261224/eu-west-2/s3/aws4_request",
    );
    expect(presigned.searchParams.get("X-Amz-Date")).toBe("20261224T120000Z");
    expect(presigned.searchParams.get("X-Amz-Expires")).toBe("300");
    expect(presigned.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
    expect(presigned.searchParams.get("X-Amz-Security-Token")).toBeNull();
    const signature = presigned.searchParams.get("X-Amz-Signature");
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    // Independently recompute the signature for the canonical query.
    const unsigned = new URL(presigned.toString());
    unsigned.searchParams.delete("X-Amz-Signature");
    const pairs = [...unsigned.searchParams.entries()]
      .map(([name, value]) => [
        encodeURIComponent(name).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`),
        encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`),
      ] as [string, string])
      .sort(([aName, aValue], [bName, bValue]) => (aName === bName ? (aValue < bValue ? -1 : 1) : aName < bName ? -1 : 1));
    const canonicalRequest = [
      "GET",
      "/a%20b/file.pdf",
      pairs.map(([name, value]) => `${name}=${value}`).join("&"),
      "host:bucket.s3.eu-west-2.amazonaws.com\n",
      "host",
      "UNSIGNED-PAYLOAD",
    ].join("\n");
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      "20261224T120000Z",
      "20261224/eu-west-2/s3/aws4_request",
      crypto.createHash("sha256").update(canonicalRequest).digest("hex"),
    ].join("\n");
    const dateKey = crypto.createHmac("sha256", `AWS4${baseConfig.secretAccessKey}`).update("20261224").digest();
    const regionKey = crypto.createHmac("sha256", dateKey).update("eu-west-2").digest();
    const serviceKey = crypto.createHmac("sha256", regionKey).update("s3").digest();
    const signingKey = crypto.createHmac("sha256", serviceKey).update("aws4_request").digest();
    expect(signature).toBe(crypto.createHmac("sha256", signingKey).update(stringToSign).digest("hex"));

    const withToken = presignAwsV4Url(
      new URL("https://bucket.s3.eu-west-2.amazonaws.com/key"),
      "PUT",
      900,
      { ...baseConfig, sessionToken: "session-token" },
      nowMs,
    );
    expect(withToken.searchParams.get("X-Amz-Security-Token")).toBe("session-token");
    expect(presignAwsV4Url(new URL("https://bucket.s3.eu-west-2.amazonaws.com/key"), "GET", 1, baseConfig, nowMs).searchParams.get("X-Amz-Expires")).toBe("1");
    expect(() => presignAwsV4Url(new URL("https://x/"), "GET", 0, baseConfig, nowMs)).toThrow(/between 1 and 604800/);
    expect(() => presignAwsV4Url(new URL("https://x/"), "GET", 604801, baseConfig, nowMs)).toThrow(/between 1 and 604800/);
    expect(() => presignAwsV4Url(new URL("https://x/"), "GET", 60, { ...baseConfig, secretAccessKey: undefined }, nowMs)).toThrow(/requires accessKeyId/);

    const calls: Array<{ url: string; method?: string; headers: Record<string, string>; body?: string }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        ...(init?.method ? { method: init.method } : {}),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    await fetchWithAuthProfile(
      new URL("https://bucket.s3.eu-west-2.amazonaws.com/key?x=1"),
      { method: "PUT", headers: { "content-type": "text/plain" }, body: "payload" },
      { ...baseConfig, presign: true, presignExpiresSeconds: 120, sessionToken: "session-token" },
      { fetchImpl, timeoutMs: 5000, allowPrivate: true, now: () => nowMs },
    );
    const presignedCall = calls[0]!;
    expect(presignedCall.method).toBe("PUT");
    expect(presignedCall.body).toBe("payload");
    expect(presignedCall.url).toContain("X-Amz-Signature=");
    expect(presignedCall.url).toContain("X-Amz-Expires=120");
    expect(presignedCall.url).toContain("X-Amz-Security-Token=session-token");
    expect(presignedCall.headers.authorization).toBeUndefined();
    expect(presignedCall.headers["x-amz-date"]).toBeUndefined();
    expect(presignedCall.headers["content-type"]).toBe("text/plain");

    process.env.AWS_ACCESS_KEY_ID = "AKPROVIDER";
    process.env.AWS_SECRET_ACCESS_KEY = "SKPROVIDER";
    await fetchWithAuthProfile(
      new URL("https://api.mock/items"),
      { method: "GET" },
      { type: "awsSigV4", credentialProvider: "env", region: "eu-west-2", service: "execute-api" },
      { fetchImpl, timeoutMs: 5000, allowPrivate: true, now: () => nowMs },
    );
    expect(calls[1]!.headers.authorization).toContain("Credential=AKPROVIDER/20261224/eu-west-2/execute-api/aws4_request");
    expect(calls[1]!.headers["x-amz-date"]).toBe("20261224T120000Z");
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;
  });
});

describe("OAuth2 form_post response mode and cross-worker refresh lease", () => {
  const authConfig = {
    type: "oauth2",
    grantType: "authorization_code",
    authorizationUrl: "https://auth.mock/authorize",
    tokenUrl: "https://auth.mock/token",
    clientId: "client-1",
    clientSecret: "secret-1",
    redirectUri: "https://admin.mock/admin/api/oauth2/callback",
  };

  it("adds protected response_mode to authorization URLs and validates responseMode", () => {
    const formPost = buildOAuth2AuthorizationUrl({
      config: {
        ...authConfig,
        responseMode: "form_post",
        authorizationParams: { response_mode: "query", prompt: "consent" },
      },
      state: "state-1",
      redirectUri: authConfig.redirectUri,
    });
    const formPostUrl = new URL(formPost.url);
    expect(formPostUrl.searchParams.get("response_mode")).toBe("form_post");
    expect(formPostUrl.searchParams.get("prompt")).toBe("consent");
    expect(formPostUrl.searchParams.get("state")).toBe("state-1");
    const queryMode = buildOAuth2AuthorizationUrl({
      config: { ...authConfig, responseMode: "query" },
      state: "state-2",
      redirectUri: authConfig.redirectUri,
    });
    expect(new URL(queryMode.url).searchParams.get("response_mode")).toBe("query");
    const defaultMode = buildOAuth2AuthorizationUrl({ config: authConfig, state: "state-3", redirectUri: authConfig.redirectUri });
    expect(new URL(defaultMode.url).searchParams.get("response_mode")).toBeNull();
    expect(() => validateAuthProfileConfig({ ...authConfig, responseMode: "fragment" })).toThrow(/responseMode/);
    expect(describeAuthProfile({ ...authConfig, responseMode: "form_post" })).toMatchObject({
      type: "oauth2",
      grantType: "authorization_code",
      responseMode: "form_post",
    });
    // responseMode changes the connection fingerprint so stored grants must be reauthorised.
    expect(oauth2ConnectionKey("connector", "crm", { ...authConfig, responseMode: "form_post" })).not.toBe(
      oauth2ConnectionKey("connector", "crm", authConfig),
    );
  });

  it("waits for another worker's refresh lease, reuses its token and releases leases on failures", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      let now = 1_800_000_000_000;
      const store = new OAuth2ConnectionStore(db, { now: () => now });
      const connectionKey = oauth2ConnectionKey("connector", "crm", authConfig)!;
      store.setOAuth2Token(connectionKey, {
        accessToken: "expired-token",
        refreshToken: "refresh-token",
        tokenType: "Bearer",
        expiresAt: now - 1000,
      });
      expect(store.acquireOAuth2RefreshLease(connectionKey, "other-worker", 30_000)).toBe(true);
      const tokenCalls: string[] = [];
      const resourceTokens: string[] = [];
      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "https://auth.mock/token") {
          tokenCalls.push(String(init?.body ?? ""));
          return jsonResponse({ access_token: "token-from-other-worker", refresh_token: "r2", token_type: "Bearer", expires_in: 3600 });
        }
        if (url === "https://api.mock/resource") {
          resourceTokens.push(new Headers(init?.headers).get("authorization") ?? "");
          return jsonResponse({ ok: true });
        }
        return new Response("unexpected", { status: 500 });
      }) as unknown as typeof fetch;
      // Simulate the lease holder publishing a refreshed token shortly after the waiter starts.
      setTimeout(() => {
        store.setOAuth2Token(connectionKey, {
          accessToken: "token-from-other-worker",
          refreshToken: "r2",
          tokenType: "Bearer",
          expiresAt: now + 600_000,
        });
        store.releaseOAuth2RefreshLease(connectionKey, "other-worker");
      }, 60);
      const response = await fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, authConfig, {
        fetchImpl,
        timeoutMs: 5000,
        allowPrivate: true,
        oauth2Tokens: store,
        connectionKey,
        now: () => now,
      });
      expect(response.status).toBe(200);
      expect(resourceTokens).toEqual(["Bearer token-from-other-worker"]);
      expect(tokenCalls).toHaveLength(0);

      // If the lease is held for too long the waiter fails clearly.
      store.setOAuth2Token(connectionKey, {
        accessToken: "expired-token-2",
        refreshToken: "refresh-token-2",
        tokenType: "Bearer",
        expiresAt: now - 1000,
      });
      expect(store.acquireOAuth2RefreshLease(connectionKey, "stuck-worker", 30_000)).toBe(true);
      await expect(
        fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, authConfig, {
          fetchImpl,
          timeoutMs: 5000,
          allowPrivate: true,
          oauth2Tokens: store,
          connectionKey,
          now: () => now,
        }),
      ).rejects.toThrow(/already in progress/);
      store.releaseOAuth2RefreshLease(connectionKey, "stuck-worker");

      // A failed refresh releases the lease so another worker can retry.
      const failingFetch = vi.fn(async () => new Response("bad", { status: 400 })) as unknown as typeof fetch;
      await expect(
        fetchWithAuthProfile(new URL("https://api.mock/resource"), {}, authConfig, {
          fetchImpl: failingFetch,
          timeoutMs: 5000,
          allowPrivate: true,
          oauth2Tokens: store,
          connectionKey,
          now: () => now,
        }),
      ).rejects.toThrow(/OAuth2 token endpoint|failed \(400\)/);
      expect(store.acquireOAuth2RefreshLease(connectionKey, "next-worker", 5000)).toBe(true);
    } finally {
      db.close();
    }
  });
});
