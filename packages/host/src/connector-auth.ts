import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import type http from "node:http";
import type { OAuth2TokenSet, OAuth2TokenStoreLike } from "./oauth2";

export type AuthProfileType = "none" | "bearer" | "apiKey" | "basic" | "oauth2" | "awsSigV4" | "mtls";
export type OAuth2GrantType = "client_credentials" | "authorization_code";

export interface AuthProfileConfig {
  type: AuthProfileType | string;
  // bearer
  token?: string;
  prefix?: string;
  // apiKey
  header?: string;
  queryParam?: string;
  value?: string;
  // basic
  username?: string;
  password?: string;
  // oauth2
  grantType?: OAuth2GrantType | string;
  tokenUrl?: string;
  authorizationUrl?: string;
  redirectUri?: string;
  clientId?: string;
  clientSecret?: string;
  scope?: string;
  audience?: string;
  extraParams?: Record<string, string>;
  authorizationParams?: Record<string, string>;
  tokenAuthMethod?: "body" | "basic";
  tokenExpirySkewSeconds?: number;
  usePkce?: boolean;
  /** OAuth2 authorization response mode: query (default) or form_post (POST callback form). */
  responseMode?: "query" | "form_post";
  /** Optional externally-issued refresh token fallback when no stored authorization exists. */
  refreshToken?: string;
  // AWS Signature Version 4
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  region?: string;
  service?: string;
  unsignedPayload?: boolean;
  includeContentSha256?: boolean;
  /** Credential source when accessKeyId/secretAccessKey are not configured: env, sharedFile, ecs, imds or chain. */
  credentialProvider?: "env" | "sharedFile" | "ecs" | "imds" | "chain" | string;
  /** Profile name for sharedFile credentials (default AWS_PROFILE or "default"). */
  profile?: string;
  /** Explicit shared credentials file path (default AWS_SHARED_CREDENTIALS_FILE or ~/.aws/credentials). */
  credentialsFile?: string;
  /** Return a presigned query-string URL instead of an Authorization header. */
  presign?: boolean;
  /** Presigned URL lifetime in seconds (default 900, max 604800). */
  presignExpiresSeconds?: number;
  // mTLS
  certPem?: string;
  keyPem?: string;
  caPem?: string;
  certPath?: string;
  keyPath?: string;
  caPath?: string;
  passphrase?: string;
  rejectUnauthorized?: boolean;
}

export interface AuthFetchOptions {
  fetchImpl: typeof fetch;
  timeoutMs: number;
  allowPrivate: boolean;
  /** URL safety check (SSRF blocking) applied to OAuth2 token endpoints too. */
  assertSafeUrl?: (url: URL, allowPrivate: boolean) => Promise<void>;
  signal?: AbortSignal | null;
  /** Test seam for mTLS requests (defaults to node:https.request). */
  httpsRequestImpl?: typeof https.request;
  /** Durable store for OAuth2 authorization-code tokens (keyed by `connectionKey`). */
  oauth2Tokens?: OAuth2TokenStoreLike;
  /** Connection key identifying the resource/auth-profile token in `oauth2Tokens`. */
  connectionKey?: string;
  /** Clock seam (epoch ms), defaults to Date.now. */
  now?: () => number;
}

const AUTH_TYPES = new Set<AuthProfileType>(["none", "bearer", "apiKey", "basic", "oauth2", "awsSigV4", "mtls"]);
const tokenCache = new Map<string, { accessToken: string; tokenType: string; expiresAt: number }>();
const inflightTokens = new Map<string, Promise<{ accessToken: string; tokenType: string; expiresAt: number }>>();

export function clearOAuth2TokenCache(): void {
  tokenCache.clear();
  inflightTokens.clear();
}

export function normalizeOAuth2GrantType(value: unknown): OAuth2GrantType {
  const raw = String(value ?? "client_credentials").trim().toLowerCase();
  switch (raw) {
    case "":
    case "client_credentials":
    case "client-credentials":
    case "clientcredentials":
      return "client_credentials";
    case "authorization_code":
    case "authorization-code":
    case "authorizationcode":
    case "auth_code":
    case "auth-code":
    case "code":
      return "authorization_code";
    default:
      throw new Error('OAuth2 grantType must be "client_credentials" or "authorization_code".');
  }
}

export function normalizeAuthType(value: unknown): AuthProfileType {
  const raw = String(value ?? "none").trim().toLowerCase();
  switch (raw) {
    case "":
    case "none":
      return "none";
    case "bearer":
    case "token":
      return "bearer";
    case "apikey":
    case "api-key":
    case "api_key":
      return "apiKey";
    case "basic":
    case "httpbasic":
    case "http-basic":
      return "basic";
    case "oauth2":
    case "oauth2-client-credentials":
    case "client_credentials":
    case "client-credentials":
      return "oauth2";
    case "awssigv4":
    case "aws-sigv4":
    case "aws_sigv4":
    case "sigv4":
    case "aws":
      return "awsSigV4";
    case "mtls":
    case "mutual-tls":
    case "client-certificate":
      return "mtls";
    default:
      throw new Error(`Unsupported auth profile type "${String(value)}". Use none, bearer, apiKey, basic, oauth2, awsSigV4 or mtls.`);
  }
}

function asAuthRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("auth profile must be a JSON object.");
  return raw as Record<string, unknown>;
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function resolveEnvValue(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined;
  const match = /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(value.trim());
  if (!match) return value;
  const envValue = process.env[match[1]!];
  if (envValue === undefined) throw new Error(`Environment variable "${match[1]}" for auth profile ${field} is not set.`);
  return envValue;
}

/** Validate an `auth` config object; throws descriptive errors for missing secrets/URLs. */
export function validateAuthProfileConfig(raw: unknown): void {
  if (raw === undefined || raw === null) return;
  const config = asAuthRecord(raw);
  const type = normalizeAuthType(config.type);
  if (type === "none") return;
  if (type === "bearer") {
    if (!stringField(config, "token")) throw new Error('Bearer auth requires "token" (literal or env:VAR).');
    return;
  }
  if (type === "apiKey") {
    const value = stringField(config, "value") ?? stringField(config, "token");
    if (!value) throw new Error('API key auth requires "value" (or "token"), literal or env:VAR.');
    const header = stringField(config, "header");
    const queryParam = stringField(config, "queryParam");
    if (header && !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(header)) throw new Error("API key auth header name is invalid.");
    if (queryParam && !/^[A-Za-z0-9_.~-]+$/.test(queryParam)) throw new Error("API key auth queryParam name is invalid.");
    return;
  }
  if (type === "basic") {
    if (!stringField(config, "username")) throw new Error('Basic auth requires "username" (literal or env:VAR).');
    if (config.password === undefined && config.username === undefined) throw new Error("Basic auth requires a password.");
    return;
  }
  if (type === "oauth2") {
    const tokenUrl = stringField(config, "tokenUrl");
    if (!tokenUrl) throw new Error("OAuth2 auth requires a tokenUrl.");
    let parsed: URL;
    try {
      parsed = new URL(tokenUrl);
    } catch {
      throw new Error("OAuth2 tokenUrl is invalid.");
    }
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("OAuth2 tokenUrl must use http or https.");
    if (!stringField(config, "clientId")) throw new Error("OAuth2 auth requires a clientId.");
    if (!stringField(config, "clientSecret")) throw new Error("OAuth2 auth requires a clientSecret.");
    const method = stringField(config, "tokenAuthMethod");
    if (method && method !== "body" && method !== "basic") throw new Error('OAuth2 tokenAuthMethod must be "body" or "basic".');
    const grantType = normalizeOAuth2GrantType(config.grantType);
    if (grantType === "authorization_code") {
      const authorizationUrl = stringField(config, "authorizationUrl");
      if (!authorizationUrl) throw new Error("OAuth2 authorization_code grant requires an authorizationUrl.");
      let authParsed: URL;
      try {
        authParsed = new URL(authorizationUrl);
      } catch {
        throw new Error("OAuth2 authorizationUrl is invalid.");
      }
      if (!["http:", "https:"].includes(authParsed.protocol)) {
        throw new Error("OAuth2 authorizationUrl must use http or https.");
      }
      if (authParsed.username || authParsed.password) {
        throw new Error("OAuth2 authorizationUrl must not include credentials.");
      }
      const redirectUri = stringField(config, "redirectUri");
      if (redirectUri) {
        let redirectParsed: URL;
        try {
          redirectParsed = new URL(redirectUri);
        } catch {
          throw new Error("OAuth2 redirectUri is invalid.");
        }
        if (!["http:", "https:"].includes(redirectParsed.protocol)) {
          throw new Error("OAuth2 redirectUri must use http or https.");
        }
      }
      if (config.usePkce !== undefined && typeof config.usePkce !== "boolean") {
        throw new Error("OAuth2 usePkce must be a boolean.");
      }
      if (config.responseMode !== undefined && config.responseMode !== "query" && config.responseMode !== "form_post") {
        throw new Error('OAuth2 responseMode must be "query" or "form_post".');
      }
      if (
        config.authorizationParams !== undefined &&
        (typeof config.authorizationParams !== "object" ||
          config.authorizationParams === null ||
          Array.isArray(config.authorizationParams))
      ) {
        throw new Error("OAuth2 authorizationParams must be a JSON object.");
      }
    }
    return;
  }
  if (type === "awsSigV4") {
    const credentialProvider = stringField(config, "credentialProvider");
    if (credentialProvider !== undefined) {
      const allowed = ["env", "sharedFile", "ecs", "imds", "chain", "static"];
      if (!allowed.includes(credentialProvider)) {
        throw new Error(
          'AWS SigV4 credentialProvider must be "env", "sharedFile", "ecs", "imds", "chain" or "static".',
        );
      }
    }
    const hasAccessKey = Boolean(stringField(config, "accessKeyId"));
    const hasSecretKey = Boolean(stringField(config, "secretAccessKey"));
    if (credentialProvider === undefined || credentialProvider === "static") {
      if (!hasAccessKey) throw new Error('AWS SigV4 auth requires "accessKeyId" (literal or env:VAR) or credentialProvider.');
      if (!hasSecretKey) throw new Error('AWS SigV4 auth requires "secretAccessKey" (literal or env:VAR).');
    } else {
      if (hasAccessKey !== hasSecretKey) {
        throw new Error("AWS SigV4 auth requires both accessKeyId and secretAccessKey when static keys are supplied.");
      }
    }
    if (config.profile !== undefined && (typeof config.profile !== "string" || !config.profile.trim())) {
      throw new Error("AWS SigV4 profile must be a non-empty string.");
    }
    if (config.credentialsFile !== undefined && (typeof config.credentialsFile !== "string" || !config.credentialsFile.trim())) {
      throw new Error("AWS SigV4 credentialsFile must be a non-empty path.");
    }
    const region = stringField(config, "region");
    if (!region) throw new Error("AWS SigV4 auth requires a region.");
    if (!/^[A-Za-z0-9-]+$/.test(region)) throw new Error("AWS SigV4 region is invalid.");
    const service = stringField(config, "service");
    if (!service) throw new Error("AWS SigV4 auth requires a service (for example s3, execute-api or lambda).");
    if (!/^[A-Za-z0-9-]+$/.test(service)) throw new Error("AWS SigV4 service is invalid.");
    if (config.unsignedPayload !== undefined && typeof config.unsignedPayload !== "boolean") {
      throw new Error("AWS SigV4 unsignedPayload must be a boolean.");
    }
    if (config.includeContentSha256 !== undefined && typeof config.includeContentSha256 !== "boolean") {
      throw new Error("AWS SigV4 includeContentSha256 must be a boolean.");
    }
    if (config.presign !== undefined && typeof config.presign !== "boolean") {
      throw new Error("AWS SigV4 presign must be a boolean.");
    }
    if (config.presignExpiresSeconds !== undefined) {
      const expires = config.presignExpiresSeconds;
      if (typeof expires !== "number" || !Number.isInteger(expires) || expires < 1 || expires > 604800) {
        throw new Error("AWS SigV4 presignExpiresSeconds must be an integer between 1 and 604800.");
      }
    }
    return;
  }
  if (type === "mtls") {
    const hasCert = Boolean(stringField(config, "certPem") ?? stringField(config, "certPath"));
    const hasKey = Boolean(stringField(config, "keyPem") ?? stringField(config, "keyPath"));
    if (!hasCert || !hasKey) throw new Error("mTLS auth requires a client certificate and private key (certPem/certPath and keyPem/keyPath).");
  }
}

/** Safe, non-secret description of an auth profile for previews/admin display. */
export function describeAuthProfile(raw: unknown): Record<string, unknown> | undefined {
  if (raw === undefined || raw === null) return undefined;
  const config = asAuthRecord(raw);
  const type = normalizeAuthType(config.type);
  if (type === "none") return { type };
  if (type === "apiKey") {
    return {
      type,
      ...(stringField(config, "header") ? { header: stringField(config, "header") } : { header: "X-API-Key" }),
      ...(stringField(config, "queryParam") ? { queryParam: stringField(config, "queryParam") } : {}),
    };
  }
  if (type === "basic") return { type };
  if (type === "oauth2") {
    const grantType = normalizeOAuth2GrantType(config.grantType);
    return {
      type,
      grantType,
      ...(stringField(config, "authorizationUrl") ? { authorizationUrl: stringField(config, "authorizationUrl") } : {}),
      ...(stringField(config, "tokenUrl") ? { tokenUrl: stringField(config, "tokenUrl") } : {}),
      ...(stringField(config, "scope") ? { scope: stringField(config, "scope") } : {}),
      ...(grantType === "authorization_code" ? { usePkce: config.usePkce !== false } : {}),
      ...(config.responseMode === "form_post" ? { responseMode: "form_post" } : {}),
      tokenAuthMethod: stringField(config, "tokenAuthMethod") ?? "body",
    };
  }
  if (type === "awsSigV4") {
    return {
      type,
      region: stringField(config, "region"),
      service: stringField(config, "service"),
      sessionTokenSet: Boolean(stringField(config, "sessionToken")),
      ...(stringField(config, "credentialProvider") ? { credentialProvider: stringField(config, "credentialProvider") } : {}),
      ...(stringField(config, "profile") ? { profile: stringField(config, "profile") } : {}),
      ...(config.unsignedPayload === true ? { unsignedPayload: true } : {}),
      ...(config.includeContentSha256 === true ? { includeContentSha256: true } : {}),
      ...(config.presign === true ? { presign: true } : {}),
      ...(typeof config.presignExpiresSeconds === "number"
        ? { presignExpiresSeconds: config.presignExpiresSeconds }
        : {}),
    };
  }
  if (type === "mtls") {
    return {
      type,
      ...(stringField(config, "certPath") ? { certPath: stringField(config, "certPath") } : { cert: "inline" }),
    };
  }
  return { type };
}

/** Redact secret fields from auth profile configs before returning them to admin clients. */
export function redactAuthProfile(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const config = { ...(raw as Record<string, unknown>) };
  for (const key of [
    "token",
    "value",
    "password",
    "clientSecret",
    "refreshToken",
    "accessToken",
    "codeVerifier",
    "idToken",
    "secretAccessKey",
    "sessionToken",
    "keyPem",
    "caPem",
    "passphrase",
  ]) {
    if (typeof config[key] === "string" && config[key] !== "" && !String(config[key]).startsWith("env:")) {
      config[key] = "***";
    }
  }
  if (typeof config.certPem === "string" && config.certPem !== "" && !config.certPem.startsWith("env:")) config.certPem = "***";
  return config;
}

function oauthExpirySkewMs(config: Record<string, unknown>): number {
  const skewRaw = Number(config.tokenExpirySkewSeconds);
  return (Number.isFinite(skewRaw) && skewRaw >= 0 ? skewRaw : 60) * 1000;
}

function oauthCacheKey(config: Record<string, unknown>, tokenUrl: string, clientId: string, clientSecret: string): string {
  const extra = JSON.stringify(config.extraParams ?? {});
  const secretHash = crypto.createHash("sha256").update(clientSecret).digest("hex").slice(0, 16);
  return [tokenUrl, clientId, secretHash, stringField(config, "scope") ?? "", stringField(config, "audience") ?? "", extra, stringField(config, "tokenAuthMethod") ?? "body"].join("|");
}

interface RawOAuth2TokenResponse {
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  expiresAt?: number;
  scope?: string;
}

function resolveOAuth2Endpoint(config: Record<string, unknown>): {
  tokenUrlText: string;
  clientId: string;
  clientSecret: string;
} {
  const tokenUrlText = resolveEnvValue(stringField(config, "tokenUrl"), "tokenUrl");
  if (!tokenUrlText) throw new Error("OAuth2 auth requires a tokenUrl.");
  const clientId = resolveEnvValue(stringField(config, "clientId"), "clientId");
  if (!clientId) throw new Error("OAuth2 auth requires a clientId.");
  const clientSecret = resolveEnvValue(stringField(config, "clientSecret"), "clientSecret");
  if (!clientSecret) throw new Error("OAuth2 auth requires a clientSecret.");
  return { tokenUrlText, clientId, clientSecret };
}

async function requestOAuth2Token(
  config: Record<string, unknown>,
  options: AuthFetchOptions,
  grantType: string,
  extraBody?: Record<string, string | undefined>,
): Promise<RawOAuth2TokenResponse> {
  const { tokenUrlText, clientId, clientSecret } = resolveOAuth2Endpoint(config);
  let tokenUrl: URL;
  try {
    tokenUrl = new URL(tokenUrlText);
  } catch {
    throw new Error("OAuth2 tokenUrl is invalid.");
  }
  if (!["http:", "https:"].includes(tokenUrl.protocol)) throw new Error("OAuth2 tokenUrl must use http or https.");
  if (options.assertSafeUrl) await options.assertSafeUrl(tokenUrl, options.allowPrivate);
  const method = stringField(config, "tokenAuthMethod") ?? "body";
  const body = new URLSearchParams();
  body.set("grant_type", grantType);
  if (method !== "basic") {
    body.set("client_id", clientId);
    body.set("client_secret", clientSecret);
  }
  const scope = stringField(config, "scope");
  const audience = stringField(config, "audience");
  if (scope) body.set("scope", scope);
  if (audience) body.set("audience", audience);
  const reservedTokenParams = new Set([
    "grant_type",
    "client_id",
    "client_secret",
    "code",
    "redirect_uri",
    "code_verifier",
    "refresh_token",
  ]);
  if (config.extraParams && typeof config.extraParams === "object" && !Array.isArray(config.extraParams)) {
    for (const [name, value] of Object.entries(config.extraParams as Record<string, unknown>)) {
      if (reservedTokenParams.has(name)) continue;
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") body.set(name, String(value));
    }
  }
  if (extraBody) {
    for (const [name, value] of Object.entries(extraBody)) {
      if (value !== undefined) body.set(name, value);
    }
  }
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    accept: "application/json",
  };
  if (method === "basic") {
    headers.authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
  }
  const controller = new AbortController();
  const timeoutMs = Math.max(100, Math.min(options.timeoutMs || 10_000, 15_000));
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await options.fetchImpl(tokenUrl, {
      method: "POST",
      headers,
      body: body.toString(),
      redirect: "manual",
      signal: controller.signal,
    });
    const text = await response.text();
    if (text.length > 64 * 1024) throw new Error("OAuth2 token response was too large.");
    if (response.status >= 300 && response.status < 400) {
      throw new Error("OAuth2 token endpoint returned a redirect, which is not followed for safety.");
    }
    let parsed: Record<string, unknown> = {};
    try {
      const candidate = JSON.parse(text) as unknown;
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) parsed = candidate as Record<string, unknown>;
    } catch {
      throw new Error("OAuth2 token endpoint returned invalid JSON.");
    }
    if (!response.ok) {
      const detail = typeof parsed.error_description === "string" ? parsed.error_description : typeof parsed.error === "string" ? parsed.error : `HTTP ${response.status}`;
      throw new Error(`OAuth2 token request failed (${response.status}): ${detail.slice(0, 240)}`);
    }
    const accessToken = typeof parsed.access_token === "string" ? parsed.access_token : "";
    if (!accessToken) throw new Error("OAuth2 token response did not include an access_token.");
    const tokenType = typeof parsed.token_type === "string" && parsed.token_type.trim() ? parsed.token_type.trim() : "Bearer";
    const refreshToken = typeof parsed.refresh_token === "string" && parsed.refresh_token.trim() ? parsed.refresh_token : undefined;
    const expiresInRaw = Number(parsed.expires_in);
    const expiresIn = Number.isFinite(expiresInRaw) && expiresInRaw > 0 ? expiresInRaw : undefined;
    const now = options.now ? options.now() : Date.now();
    const expiresAt = expiresIn !== undefined ? now + expiresIn * 1000 : undefined;
    const scopeValue = typeof parsed.scope === "string" && parsed.scope.trim() ? parsed.scope : undefined;
    return {
      accessToken,
      ...(refreshToken ? { refreshToken } : {}),
      tokenType,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(scopeValue ? { scope: scopeValue } : {}),
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`OAuth2 token request timed out after ${timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function getOAuth2Token(
  config: Record<string, unknown>,
  options: AuthFetchOptions,
  force = false,
): Promise<{ accessToken: string; tokenType: string; expiresAt: number }> {
  const { tokenUrlText, clientId, clientSecret } = resolveOAuth2Endpoint(config);
  let tokenUrl: URL;
  try {
    tokenUrl = new URL(tokenUrlText);
  } catch {
    throw new Error("OAuth2 tokenUrl is invalid.");
  }
  if (!["http:", "https:"].includes(tokenUrl.protocol)) throw new Error("OAuth2 tokenUrl must use http or https.");
  if (options.assertSafeUrl) await options.assertSafeUrl(tokenUrl, options.allowPrivate);
  const key = oauthCacheKey(config, tokenUrl.toString(), clientId, clientSecret);
  const now = options.now ? options.now() : Date.now();
  const cached = tokenCache.get(key);
  if (!force && cached && cached.expiresAt > now) return cached;
  if (!force) {
    const pending = inflightTokens.get(key);
    if (pending) return pending;
  }
  const run = (async () => {
    try {
      const response = await requestOAuth2Token(config, options, "client_credentials");
      const skewMs = oauthExpirySkewMs(config);
      const effectiveExpiresAt = response.expiresAt !== undefined ? response.expiresAt - skewMs : now + 3600_000 - skewMs;
      const token = { accessToken: response.accessToken, tokenType: response.tokenType, expiresAt: effectiveExpiresAt };
      tokenCache.set(key, token);
      return token;
    } finally {
      inflightTokens.delete(key);
    }
  })();
  inflightTokens.set(key, run);
  return run;
}

async function getStoredOAuth2Token(
  config: Record<string, unknown>,
  options: AuthFetchOptions,
  force = false,
): Promise<{ accessToken: string; tokenType: string; expiresAt?: number }> {
  const store = options.oauth2Tokens;
  const connectionKey = options.connectionKey;
  const stored = store && connectionKey ? store.getOAuth2Token(connectionKey) : undefined;
  const now = options.now ? options.now() : Date.now();
  const skewMs = oauthExpirySkewMs(config);
  if (!force && stored?.accessToken) {
    const valid = stored.expiresAt === undefined || stored.expiresAt - skewMs > now;
    if (valid) {
      return {
        accessToken: stored.accessToken,
        tokenType: stored.tokenType || "Bearer",
        ...(stored.expiresAt !== undefined ? { expiresAt: stored.expiresAt } : {}),
      };
    }
  }
  const refreshToken = stored?.refreshToken ?? resolveEnvValue(stringField(config, "refreshToken"), "refreshToken");
  if (!refreshToken) {
    throw new Error(
      "OAuth2 authorization_code grant requires an authorised connection. Complete the OAuth2 authorization flow first (or configure refreshToken).",
    );
  }
  const isFresh = (candidate: OAuth2TokenSet | undefined): candidate is OAuth2TokenSet =>
    Boolean(candidate?.accessToken) && (candidate!.expiresAt === undefined || candidate!.expiresAt - skewMs > now);
  const storeSupportsLease =
    Boolean(store && connectionKey) &&
    typeof store?.acquireOAuth2RefreshLease === "function" &&
    typeof store?.releaseOAuth2RefreshLease === "function";
  const leaseOwner = crypto.randomBytes(8).toString("hex");
  let leaseAcquired = !storeSupportsLease;
  if (storeSupportsLease && store && connectionKey) {
    leaseAcquired = store.acquireOAuth2RefreshLease!(connectionKey, leaseOwner, 30_000);
    if (!leaseAcquired) {
      // Another worker is refreshing; wait briefly for it to publish a fresh token.
      for (let attempt = 0; attempt < 12 && !leaseAcquired; attempt += 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
        const latest = store.getOAuth2Token(connectionKey);
        if (latest && latest.accessToken !== stored?.accessToken && isFresh(latest)) {
          return {
            accessToken: latest.accessToken,
            tokenType: latest.tokenType || "Bearer",
            ...(latest.expiresAt !== undefined ? { expiresAt: latest.expiresAt } : {}),
          };
        }
        leaseAcquired = store.acquireOAuth2RefreshLease!(connectionKey, leaseOwner, 30_000);
      }
      if (!leaseAcquired) {
        throw new Error("OAuth2 token refresh is already in progress for this connection; retry shortly.");
      }
    }
  }
  try {
    // After waiting/acquiring the lease another worker may already have refreshed the token.
    if (store && connectionKey && stored?.accessToken) {
      const latest = store.getOAuth2Token(connectionKey);
      if (latest && latest.accessToken !== stored.accessToken && isFresh(latest)) {
        return {
          accessToken: latest.accessToken,
          tokenType: latest.tokenType || "Bearer",
          ...(latest.expiresAt !== undefined ? { expiresAt: latest.expiresAt } : {}),
        };
      }
    }
    const response = await requestOAuth2Token(config, options, "refresh_token", { refresh_token: refreshToken });
    const expiresAt = response.expiresAt ?? now + 3600_000;
    const scope = response.scope ?? stored?.scope;
    const token: OAuth2TokenSet = {
      accessToken: response.accessToken,
      refreshToken: response.refreshToken ?? refreshToken,
      tokenType: response.tokenType,
      expiresAt,
      ...(scope ? { scope } : {}),
    };
    if (store && connectionKey) store.setOAuth2Token(connectionKey, token);
    return { accessToken: token.accessToken, tokenType: token.tokenType, expiresAt: token.expiresAt };
  } finally {
    if (storeSupportsLease && store && connectionKey) {
      store.releaseOAuth2RefreshLease!(connectionKey, leaseOwner);
    }
  }
}

/** Build an OAuth2 authorization-code URL (optionally with PKCE S256); returns the generated code verifier. */
export function buildOAuth2AuthorizationUrl(input: {
  config: unknown;
  state: string;
  redirectUri: string;
}): { url: string; state: string; codeVerifier?: string } {
  const config = asAuthRecord(input.config);
  validateAuthProfileConfig(config);
  if (normalizeAuthType(config.type) !== "oauth2") throw new Error("OAuth2 authorization requires an oauth2 auth profile.");
  if (normalizeOAuth2GrantType(config.grantType) !== "authorization_code") {
    throw new Error("OAuth2 authorization requires grantType authorization_code.");
  }
  if (!input.state.trim()) throw new Error("OAuth2 authorization requires a state value.");
  const authorizationUrlText = resolveEnvValue(stringField(config, "authorizationUrl"), "authorizationUrl");
  if (!authorizationUrlText) throw new Error("OAuth2 authorization_code grant requires an authorizationUrl.");
  let url: URL;
  try {
    url = new URL(authorizationUrlText);
  } catch {
    throw new Error("OAuth2 authorizationUrl is invalid.");
  }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("OAuth2 authorizationUrl must use http or https.");
  if (url.username || url.password) throw new Error("OAuth2 authorizationUrl must not include credentials.");
  let redirectUrl: URL;
  try {
    redirectUrl = new URL(input.redirectUri);
  } catch {
    throw new Error("OAuth2 redirectUri is invalid.");
  }
  if (!["http:", "https:"].includes(redirectUrl.protocol)) throw new Error("OAuth2 redirectUri must use http or https.");
  const clientId = resolveEnvValue(stringField(config, "clientId"), "clientId")!;
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  const scope = stringField(config, "scope");
  if (scope) url.searchParams.set("scope", scope);
  const audience = stringField(config, "audience");
  if (audience) url.searchParams.set("audience", audience);
  let codeVerifier: string | undefined;
  if (config.usePkce !== false) {
    codeVerifier = crypto.randomBytes(32).toString("base64url");
    const challenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
  }
  const protectedParams = new Set([
    "response_type",
    "client_id",
    "redirect_uri",
    "state",
    "response_mode",
    "code_challenge",
    "code_challenge_method",
  ]);
  if (config.responseMode === "form_post") {
    url.searchParams.set("response_mode", "form_post");
  } else if (config.responseMode === "query") {
    url.searchParams.set("response_mode", "query");
  }
  if (config.authorizationParams && typeof config.authorizationParams === "object" && !Array.isArray(config.authorizationParams)) {
    for (const [name, value] of Object.entries(config.authorizationParams as Record<string, unknown>)) {
      if (protectedParams.has(name)) continue;
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        url.searchParams.set(name, String(value));
      }
    }
  }
  return { url: url.toString(), state: input.state, ...(codeVerifier ? { codeVerifier } : {}) };
}

/** Exchange an authorization code for tokens, store them under `connectionKey`, and return the token set. */
export async function exchangeOAuth2AuthorizationCode(
  configRaw: unknown,
  params: { code: string; redirectUri: string; codeVerifier?: string },
  options: AuthFetchOptions & { connectionKey: string; oauth2Tokens: OAuth2TokenStoreLike },
): Promise<OAuth2TokenSet> {
  const config = asAuthRecord(configRaw);
  validateAuthProfileConfig(config);
  if (normalizeOAuth2GrantType(config.grantType) !== "authorization_code") {
    throw new Error("OAuth2 code exchange requires grantType authorization_code.");
  }
  if (!params.code.trim()) throw new Error("OAuth2 authorization response did not include a code.");
  const response = await requestOAuth2Token(config, options, "authorization_code", {
    code: params.code,
    redirect_uri: params.redirectUri,
    ...(params.codeVerifier ? { code_verifier: params.codeVerifier } : {}),
  });
  const now = options.now ? options.now() : Date.now();
  const token: OAuth2TokenSet = {
    accessToken: response.accessToken,
    ...(response.refreshToken ? { refreshToken: response.refreshToken } : {}),
    tokenType: response.tokenType,
    expiresAt: response.expiresAt ?? now + 3600_000,
    ...(response.scope ? { scope: response.scope } : {}),
  };
  options.oauth2Tokens.setOAuth2Token(options.connectionKey, token);
  return token;
}


function resolvePemValue(value: string | undefined, pathValue: string | undefined, field: string): string | undefined {
  if (value) {
    const resolved = resolveEnvValue(value, field) ?? "";
    return resolved.includes("-----BEGIN") ? resolved.replace(/\\n/g, "\n") : resolved;
  }
  if (pathValue) {
    const file = resolveEnvValue(pathValue, `${field}Path`)!;
    try {
      return fs.readFileSync(file, "utf8");
    } catch (error) {
      throw new Error(`Could not read mTLS ${field} file "${file}": ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return undefined;
}

function isBodyInitBytes(body: BodyInit | null | undefined): { buffer?: Buffer; error?: string } {
  if (body === undefined || body === null) return {};
  if (typeof body === "string") return { buffer: Buffer.from(body, "utf8") };
  if (body instanceof URLSearchParams) return { buffer: Buffer.from(body.toString(), "utf8") };
  if (body instanceof Uint8Array) return { buffer: Buffer.from(body) };
  if (body instanceof ArrayBuffer) return { buffer: Buffer.from(new Uint8Array(body)) };
  return { error: "Signed requests support string, URLSearchParams, Uint8Array or ArrayBuffer bodies." };
}

function awsUriEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function awsCanonicalPath(pathname: string): string {
  const path = pathname && pathname.length > 0 ? pathname : "/";
  return path
    .split("/")
    .map((segment) => {
      let decoded = segment;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        // Keep malformed percent sequences as-is and encode them literally.
      }
      return awsUriEncode(decoded);
    })
    .join("/");
}

function awsCanonicalQuery(searchParams: URLSearchParams): string {
  const pairs: Array<[string, string]> = [];
  for (const [name, value] of searchParams.entries()) {
    pairs.push([awsUriEncode(name), awsUriEncode(value)]);
  }
  pairs.sort(([nameA, valueA], [nameB, valueB]) => {
    if (nameA !== nameB) return nameA < nameB ? -1 : 1;
    if (valueA !== valueB) return valueA < valueB ? -1 : 1;
    return 0;
  });
  return pairs.map(([name, value]) => `${name}=${value}`).join("&");
}

function awsCanonicalHeaderValue(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function sha256Hex(value: string | Buffer): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function hmacSha256(key: string | Buffer, value: string): Buffer {
  return crypto.createHmac("sha256", key).update(value).digest();
}

const AWS_UNSIGNED_HEADERS = new Set([
  "authorization",
  "connection",
  "expect",
  "transfer-encoding",
  "upgrade",
  "user-agent",
  "content-length",
  "accept-encoding",
]);

/**
 * Sign an outgoing HTTP request with AWS Signature Version 4 (Authorization
 * header, `x-amz-date`, optional `x-amz-security-token` and `x-amz-content-sha256`).
 */
export function signAwsV4Request(
  url: URL,
  method: string,
  headersInput: Headers,
  bodyBytes: Buffer | undefined,
  config: Record<string, unknown>,
  nowMs: number,
): Headers {
  const accessKeyId = resolveEnvValue(stringField(config, "accessKeyId"), "accessKeyId") ?? "";
  const secretAccessKey = resolveEnvValue(stringField(config, "secretAccessKey"), "secretAccessKey") ?? "";
  const sessionToken = resolveEnvValue(stringField(config, "sessionToken"), "sessionToken");
  const region = stringField(config, "region") ?? "";
  const service = stringField(config, "service") ?? "";
  if (!accessKeyId || !secretAccessKey || !region || !service) {
    throw new Error("AWS SigV4 auth requires accessKeyId, secretAccessKey, region and service.");
  }
  const amzDate = new Date(nowMs).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const headers = new Headers(headersInput);
  headers.delete("authorization");
  headers.delete("x-amz-date");
  headers.delete("x-amz-content-sha256");
  headers.delete("x-amz-security-token");
  const unsignedPayload = config.unsignedPayload === true;
  const payloadHash = unsignedPayload ? "UNSIGNED-PAYLOAD" : sha256Hex(bodyBytes ?? Buffer.alloc(0));
  headers.set("x-amz-date", amzDate);
  if (sessionToken) headers.set("x-amz-security-token", sessionToken);
  if (config.includeContentSha256 === true || service.toLowerCase() === "s3") {
    headers.set("x-amz-content-sha256", payloadHash);
  }
  const canonicalHeadersMap = new Map<string, string>();
  headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (AWS_UNSIGNED_HEADERS.has(lower)) return;
    canonicalHeadersMap.set(lower, awsCanonicalHeaderValue(value));
  });
  canonicalHeadersMap.set("host", url.host);
  const sortedHeaderNames = [...canonicalHeadersMap.keys()].sort();
  const canonicalHeaders = sortedHeaderNames.map((name) => `${name}:${canonicalHeadersMap.get(name)}\n`).join("");
  const signedHeaders = sortedHeaderNames.join(";");
  const canonicalRequest = [
    method.toUpperCase(),
    awsCanonicalPath(url.pathname),
    awsCanonicalQuery(url.searchParams),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");
  const dateKey = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const regionKey = hmacSha256(dateKey, region);
  const serviceKey = hmacSha256(regionKey, service);
  const signingKey = hmacSha256(serviceKey, "aws4_request");
  const signature = crypto.createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  headers.set(
    "authorization",
    `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  );
  return headers;
}

export interface ResolvedAwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  /** Credential expiration timestamp (ISO string) when returned by a metadata service. */
  expiration?: string;
  /** Which provider produced the credentials (static, env, sharedFile, ecs or imds). */
  source: string;
}

export interface AwsCredentialOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  timeoutMs?: number;
}

const awsCredentialCache = new Map<string, { credentials: ResolvedAwsCredentials; expiresAt: number }>();

/** Clear cached ECS/IMDS AWS credentials (tests, rotation). */
export function clearAwsCredentialCache(): void {
  awsCredentialCache.clear();
}

function resolveEnvValueWith(value: string | undefined, field: string, env: NodeJS.ProcessEnv): string | undefined {
  if (value === undefined) return undefined;
  const match = /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(value.trim());
  if (!match) return value;
  const envValue = env[match[1]!];
  if (envValue === undefined) throw new Error(`Environment variable "${match[1]}" for auth profile ${field} is not set.`);
  return envValue;
}

function awsCredentialsFromMetadata(payload: unknown, source: string): ResolvedAwsCredentials {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error(`AWS ${source} credentials response was not a JSON object.`);
  }
  const record = payload as Record<string, unknown>;
  const pick = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return undefined;
  };
  const accessKeyId = pick("AccessKeyId", "accessKeyId");
  const secretAccessKey = pick("SecretAccessKey", "secretAccessKey");
  const sessionToken = pick("Token", "SessionToken", "sessionToken");
  const expiration = pick("Expiration", "expiration");
  if (!accessKeyId || !secretAccessKey) {
    throw new Error(`AWS ${source} credentials response is missing AccessKeyId or SecretAccessKey.`);
  }
  return {
    accessKeyId,
    secretAccessKey,
    ...(sessionToken ? { sessionToken } : {}),
    ...(expiration ? { expiration } : {}),
    source,
  };
}

function cacheExpiry(credentials: ResolvedAwsCredentials, nowMs: number): number {
  if (credentials.expiration) {
    const parsed = Date.parse(credentials.expiration);
    if (Number.isFinite(parsed)) return Math.max(nowMs, parsed - 60_000);
  }
  return nowMs + 5 * 60_000;
}

function parseAwsSharedCredentials(content: string): Map<string, Map<string, string>> {
  const sections = new Map<string, Map<string, string>>();
  let current: Map<string, string> | undefined;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const section = /^\[([^\]]+)\]$/.exec(line);
    if (section) {
      let name = section[1]!.trim();
      if (name.startsWith("profile ")) name = name.slice("profile ".length).trim();
      current = sections.get(name) ?? new Map<string, string>();
      sections.set(name, current);
      continue;
    }
    if (!current) continue;
    const equals = line.indexOf("=");
    if (equals <= 0) continue;
    const key = line.slice(0, equals).trim();
    const value = line.slice(equals + 1).trim();
    if (key) current.set(key, value);
  }
  return sections;
}

/**
 * Resolve AWS SigV4 credentials from static config, environment variables,
 * the shared credentials file, ECS container credentials or EC2 IMDSv2
 * (with IMDSv1 fallback), or a chain of those providers.
 */
export async function resolveAwsCredentials(
  configInput: unknown,
  options: AwsCredentialOptions = {},
): Promise<ResolvedAwsCredentials> {
  const config = asAuthRecord(configInput);
  const env = options.env ?? process.env;
  const nowMs = options.now ? options.now() : Date.now();
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  const provider = stringField(config, "credentialProvider") ?? "static";

  const resolveStatic = async (): Promise<ResolvedAwsCredentials> => {
    const accessKeyId = resolveEnvValueWith(stringField(config, "accessKeyId"), "accessKeyId", env);
    const secretAccessKey = resolveEnvValueWith(stringField(config, "secretAccessKey"), "secretAccessKey", env);
    const sessionToken = resolveEnvValueWith(stringField(config, "sessionToken"), "sessionToken", env);
    if (!accessKeyId || !secretAccessKey) {
      throw new Error("AWS SigV4 static credentials require accessKeyId and secretAccessKey.");
    }
    return {
      accessKeyId,
      secretAccessKey,
      ...(sessionToken ? { sessionToken } : {}),
      source: "static",
    };
  };

  const resolveEnv = async (): Promise<ResolvedAwsCredentials> => {
    const accessKeyId = env.AWS_ACCESS_KEY_ID?.trim();
    const secretAccessKey = env.AWS_SECRET_ACCESS_KEY?.trim();
    const sessionToken = env.AWS_SESSION_TOKEN?.trim();
    if (!accessKeyId || !secretAccessKey) {
      throw new Error("AWS environment credentials are not set (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY).");
    }
    return {
      accessKeyId,
      secretAccessKey,
      ...(sessionToken ? { sessionToken } : {}),
      source: "env",
    };
  };

  const resolveSharedFile = async (): Promise<ResolvedAwsCredentials> => {
    const home = options.homeDir ?? os.homedir();
    const explicitFile = resolveEnvValueWith(stringField(config, "credentialsFile"), "credentialsFile", env);
    const envFile = env.AWS_SHARED_CREDENTIALS_FILE?.trim();
    let filePath = explicitFile ?? (envFile || path.join(home, ".aws", "credentials"));
    if (filePath === "~" || filePath.startsWith("~/") || filePath.startsWith("~\\")) {
      filePath = path.join(home, filePath.slice(1));
    } else if (!path.isAbsolute(filePath)) {
      filePath = path.resolve(home, filePath);
    }
    let content: string;
    try {
      content = fs.readFileSync(filePath, "utf8");
    } catch {
      throw new Error(`AWS shared credentials file could not be read: ${filePath}`);
    }
    const profile =
      resolveEnvValueWith(stringField(config, "profile"), "profile", env) ??
      (env.AWS_PROFILE?.trim() || "default");
    const section = parseAwsSharedCredentials(content).get(profile);
    if (!section) throw new Error(`AWS shared credentials file has no profile "${profile}".`);
    const accessKeyId = section.get("aws_access_key_id");
    const secretAccessKey = section.get("aws_secret_access_key");
    const sessionToken = section.get("aws_session_token");
    if (!accessKeyId || !secretAccessKey) {
      throw new Error(`AWS shared credentials profile "${profile}" is missing aws_access_key_id or aws_secret_access_key.`);
    }
    return {
      accessKeyId,
      secretAccessKey,
      ...(sessionToken ? { sessionToken } : {}),
      source: "sharedFile",
    };
  };

  const resolveEcs = async (): Promise<ResolvedAwsCredentials> => {
    const relative = env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI?.trim();
    const full = env.AWS_CONTAINER_CREDENTIALS_FULL_URI?.trim();
    let target: string;
    if (relative) {
      if (!relative.startsWith("/") || relative.includes("://")) {
        throw new Error("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI must be an absolute path.");
      }
      target = `http://169.254.170.2${relative}`;
    } else if (full) {
      let parsed: URL;
      try {
        parsed = new URL(full);
      } catch {
        throw new Error("AWS_CONTAINER_CREDENTIALS_FULL_URI is not a valid URL.");
      }
      if (!["http:", "https:"].includes(parsed.protocol)) {
        throw new Error("AWS_CONTAINER_CREDENTIALS_FULL_URI must use http or https.");
      }
      const host = parsed.hostname.toLowerCase();
      if (
        parsed.protocol === "http:" &&
        !["169.254.170.2", "127.0.0.1", "localhost", "::1", "[::1]"].includes(host)
      ) {
        throw new Error("AWS_CONTAINER_CREDENTIALS_FULL_URI must use https for non-loopback hosts.");
      }
      target = parsed.toString();
    } else {
      throw new Error("ECS credentials are not configured (AWS_CONTAINER_CREDENTIALS_RELATIVE_URI / FULL_URI).");
    }
    const cacheKey = `ecs:${target}:${env.AWS_CONTAINER_AUTHORIZATION_TOKEN ?? ""}`;
    const cached = awsCredentialCache.get(cacheKey);
    if (cached && cached.expiresAt > nowMs) return cached.credentials;
    const headers: Record<string, string> = { accept: "application/json" };
    const authToken = env.AWS_CONTAINER_AUTHORIZATION_TOKEN?.trim();
    if (authToken) headers.authorization = authToken;
    const response = await fetchImpl(target, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`AWS ECS credentials request failed (${response.status}).`);
    let payload: unknown;
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      throw new Error("AWS ECS credentials response was not valid JSON.");
    }
    const credentials = awsCredentialsFromMetadata(payload, "ecs");
    awsCredentialCache.set(cacheKey, { credentials, expiresAt: cacheExpiry(credentials, nowMs) });
    return credentials;
  };

  const resolveImds = async (): Promise<ResolvedAwsCredentials> => {
    const base = (env.AWS_EC2_METADATA_SERVICE_ENDPOINT?.trim() || "http://169.254.169.254").replace(/\/+$/, "");
    let baseUrl: URL;
    try {
      baseUrl = new URL(base);
    } catch {
      throw new Error("AWS_EC2_METADATA_SERVICE_ENDPOINT is not a valid URL.");
    }
    if (!["http:", "https:"].includes(baseUrl.protocol)) {
      throw new Error("AWS_EC2_METADATA_SERVICE_ENDPOINT must use http or https.");
    }
    const cacheKey = `imds:${base}`;
    const cached = awsCredentialCache.get(cacheKey);
    if (cached && cached.expiresAt > nowMs) return cached.credentials;
    let token: string | undefined;
    try {
      const tokenResponse = await fetchImpl(`${base}/latest/api/token`, {
        method: "PUT",
        headers: { "x-aws-ec2-metadata-token-ttl-seconds": "21600" },
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (tokenResponse.ok) {
        const tokenText = (await tokenResponse.text()).trim();
        if (tokenText) token = tokenText;
      }
    } catch {
      token = undefined;
    }
    const tokenHeaders: Record<string, string> = token ? { "x-aws-ec2-metadata-token": token } : {};
    const roleResponse = await fetchImpl(`${base}/latest/meta-data/iam/security-credentials/`, {
      method: "GET",
      headers: tokenHeaders,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const roleText = await roleResponse.text();
    if (!roleResponse.ok) throw new Error(`AWS IMDS role lookup failed (${roleResponse.status}).`);
    const role = roleText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (!role) throw new Error("AWS IMDS did not return an instance role.");
    const credResponse = await fetchImpl(
      `${base}/latest/meta-data/iam/security-credentials/${encodeURIComponent(role)}`,
      {
        method: "GET",
        headers: tokenHeaders,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    const credText = await credResponse.text();
    if (!credResponse.ok) throw new Error(`AWS IMDS credentials request failed (${credResponse.status}).`);
    let payload: unknown;
    try {
      payload = JSON.parse(credText) as unknown;
    } catch {
      throw new Error("AWS IMDS credentials response was not valid JSON.");
    }
    const credentials = awsCredentialsFromMetadata(payload, "imds");
    awsCredentialCache.set(cacheKey, { credentials, expiresAt: cacheExpiry(credentials, nowMs) });
    return credentials;
  };

  if (provider === "static") return resolveStatic();
  if (provider === "env") return resolveEnv();
  if (provider === "sharedFile") return resolveSharedFile();
  if (provider === "ecs") return resolveEcs();
  if (provider === "imds") return resolveImds();
  if (provider === "chain") {
    const attempts: Array<{ name: string; run: () => Promise<ResolvedAwsCredentials> }> = [];
    if (stringField(config, "accessKeyId") && stringField(config, "secretAccessKey")) {
      attempts.push({ name: "static", run: resolveStatic });
    }
    attempts.push({ name: "env", run: resolveEnv });
    attempts.push({ name: "sharedFile", run: resolveSharedFile });
    if (env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI?.trim() || env.AWS_CONTAINER_CREDENTIALS_FULL_URI?.trim()) {
      attempts.push({ name: "ecs", run: resolveEcs });
    }
    attempts.push({ name: "imds", run: resolveImds });
    const failures: string[] = [];
    for (const attempt of attempts) {
      try {
        return await attempt.run();
      } catch (error) {
        failures.push(`${attempt.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    throw new Error(`AWS credential provider chain failed: ${failures.join("; ").slice(0, 600)}`);
  }
  throw new Error(`Unsupported AWS credentialProvider "${provider}".`);
}

/**
 * Create an AWS SigV4 presigned URL (query-string authentication, e.g. S3 GET/PUT).
 * Signs the `host` header with `UNSIGNED-PAYLOAD` and an `X-Amz-Expires` lifetime.
 */
export function presignAwsV4Url(
  url: URL,
  method: string,
  expiresSeconds: number,
  config: Record<string, unknown>,
  nowMs: number,
): URL {
  const accessKeyId = resolveEnvValue(stringField(config, "accessKeyId"), "accessKeyId") ?? "";
  const secretAccessKey = resolveEnvValue(stringField(config, "secretAccessKey"), "secretAccessKey") ?? "";
  const sessionToken = resolveEnvValue(stringField(config, "sessionToken"), "sessionToken");
  const region = stringField(config, "region") ?? "";
  const service = stringField(config, "service") ?? "";
  if (!accessKeyId || !secretAccessKey || !region || !service) {
    throw new Error("AWS SigV4 presigning requires accessKeyId, secretAccessKey, region and service.");
  }
  if (!Number.isInteger(expiresSeconds) || expiresSeconds < 1 || expiresSeconds > 604800) {
    throw new Error("AWS SigV4 presignExpiresSeconds must be an integer between 1 and 604800.");
  }
  const amzDate = new Date(nowMs).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const presigned = new URL(url.toString());
  presigned.searchParams.delete("X-Amz-Signature");
  presigned.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
  presigned.searchParams.set("X-Amz-Credential", `${accessKeyId}/${credentialScope}`);
  presigned.searchParams.set("X-Amz-Date", amzDate);
  presigned.searchParams.set("X-Amz-Expires", String(expiresSeconds));
  presigned.searchParams.set("X-Amz-SignedHeaders", "host");
  if (sessionToken) presigned.searchParams.set("X-Amz-Security-Token", sessionToken);
  const canonicalRequest = [
    method.toUpperCase(),
    awsCanonicalPath(presigned.pathname),
    awsCanonicalQuery(presigned.searchParams),
    `host:${presigned.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");
  const dateKey = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const regionKey = hmacSha256(dateKey, region);
  const serviceKey = hmacSha256(regionKey, service);
  const signingKey = hmacSha256(serviceKey, "aws4_request");
  const signature = crypto.createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  presigned.searchParams.set("X-Amz-Signature", signature);
  return presigned;
}

function performMtlsRequest(url: URL, init: RequestInit, config: Record<string, unknown>, options: AuthFetchOptions): Promise<Response> {
  return new Promise((resolve, reject) => {
    if (url.protocol !== "https:") {
      reject(new Error("mTLS auth requires an https URL."));
      return;
    }
    let cert: string | undefined;
    let key: string | undefined;
    let ca: string | undefined;
    try {
      cert = resolvePemValue(stringField(config, "certPem"), stringField(config, "certPath"), "cert");
      key = resolvePemValue(stringField(config, "keyPem"), stringField(config, "keyPath"), "key");
      ca = resolvePemValue(stringField(config, "caPem"), stringField(config, "caPath"), "ca");
    } catch (error) {
      reject(error);
      return;
    }
    if (!cert || !key) {
      reject(new Error("mTLS auth requires a client certificate and private key."));
      return;
    }
    const passphrase = resolveEnvValue(stringField(config, "passphrase"), "passphrase");
    const body = isBodyInitBytes(init.body);
    if (body.error) {
      reject(new Error(body.error));
      return;
    }
    const headers: Record<string, string> = {};
    const sourceHeaders = new Headers(init.headers ?? undefined);
    if (body.buffer && !sourceHeaders.has("content-length")) sourceHeaders.set("content-length", String(body.buffer.byteLength));
    sourceHeaders.forEach((value, name) => {
      headers[name] = value;
    });
    const method = (init.method ?? "GET").toUpperCase();
    const requestOptions: https.RequestOptions = {
      method,
      headers,
      cert,
      key,
      ...(ca ? { ca } : {}),
      ...(passphrase ? { passphrase } : {}),
      rejectUnauthorized: config.rejectUnauthorized !== false,
      servername: url.hostname,
    };
    let settled = false;
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    let req: http.ClientRequest;
    try {
      const requestFn = options.httpsRequestImpl ?? https.request;
      req = requestFn(url, requestOptions, (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        const maxBytes = 10 * 1024 * 1024;
        res.on("data", (chunk: Buffer | string) => {
          const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
          total += buffer.byteLength;
          if (total > maxBytes) {
            res.destroy();
            req.destroy();
            fail(new Error("mTLS connector response was too large."));
            return;
          }
          chunks.push(buffer);
        });
        res.on("error", (error) => fail(error));
        res.on("end", () => {
          if (settled) return;
          settled = true;
          const responseHeaders = new Headers();
          for (const [name, value] of Object.entries(res.headers ?? {})) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const item of value) responseHeaders.append(name, item);
            } else {
              responseHeaders.set(name, value);
            }
          }
          const status = res.statusCode ?? 502;
          const buffer = Buffer.concat(chunks);
          const nullBody = status === 204 || status === 205 || status === 304;
          resolve(new Response(nullBody ? null : buffer, { status, headers: responseHeaders }));
        });
      });
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    req.on("error", (error) => fail(error));
    const timeoutMs = Math.max(100, options.timeoutMs || 10_000);
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`mTLS connector request timed out after ${timeoutMs}ms.`));
    });
    if (options.signal) {
      if (options.signal.aborted) {
        req.destroy(new Error("mTLS connector request was aborted."));
      } else {
        options.signal.addEventListener("abort", () => req.destroy(new Error("mTLS connector request was aborted.")), { once: true });
      }
    }
    if (body.buffer) req.write(body.buffer);
    req.end();
  });
}

/**
 * Execute a fetch/HTTPS request with a connector/lookup auth profile applied.
 * Redirects are never followed (prevents credential leakage); OAuth2 client
 * credentials tokens are cached until shortly before expiry and refreshed once
 * on a 401 response.
 */
export async function fetchWithAuthProfile(
  url: URL,
  init: RequestInit,
  authRaw: unknown,
  options: AuthFetchOptions,
): Promise<Response> {
  const effectiveSignal = options.signal ?? init.signal ?? undefined;
  const baseInit: RequestInit = {
    ...init,
    redirect: "manual",
    ...(effectiveSignal ? { signal: effectiveSignal } : {}),
  };
  if (authRaw === undefined || authRaw === null) {
    return options.fetchImpl(url, baseInit);
  }
  const config = asAuthRecord(authRaw);
  const type = normalizeAuthType(config.type);
  if (type === "none") return options.fetchImpl(url, baseInit);
  validateAuthProfileConfig(config);
  const headers = new Headers(init.headers ?? undefined);
  const requestUrl = new URL(url.toString());
  if (type === "bearer") {
    const token = resolveEnvValue(stringField(config, "token"), "token") ?? "";
    const prefix = typeof config.prefix === "string" ? config.prefix : "Bearer ";
    headers.set("authorization", `${prefix}${token}`);
    return options.fetchImpl(requestUrl, { ...baseInit, headers });
  }
  if (type === "basic") {
    const username = resolveEnvValue(stringField(config, "username"), "username") ?? "";
    const password = resolveEnvValue(typeof config.password === "string" ? config.password : "", "password") ?? "";
    headers.set("authorization", `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`);
    return options.fetchImpl(requestUrl, { ...baseInit, headers });
  }
  if (type === "apiKey") {
    const value = resolveEnvValue(stringField(config, "value") ?? stringField(config, "token"), "value") ?? "";
    const queryParam = stringField(config, "queryParam");
    if (queryParam) requestUrl.searchParams.set(queryParam, value);
    else headers.set(stringField(config, "header") ?? "X-API-Key", value);
    return options.fetchImpl(requestUrl, { ...baseInit, headers });
  }
  if (type === "oauth2") {
    const grantType = normalizeOAuth2GrantType(config.grantType);
    const applyToken = (value: { accessToken: string; tokenType: string }): void => {
      const tokenType = value.tokenType.trim() || "Bearer";
      headers.set("authorization", `${tokenType} ${value.accessToken}`);
    };
    let token =
      grantType === "authorization_code"
        ? await getStoredOAuth2Token(config, options)
        : await getOAuth2Token(config, options);
    applyToken(token);
    let response = await options.fetchImpl(requestUrl, { ...baseInit, headers });
    if (response.status === 401) {
      if (grantType === "authorization_code") {
        token = await getStoredOAuth2Token(config, options, true);
      } else {
        tokenCache.delete(
          oauthCacheKey(
            config,
            resolveEnvValue(stringField(config, "tokenUrl"), "tokenUrl")!,
            resolveEnvValue(stringField(config, "clientId"), "clientId")!,
            resolveEnvValue(stringField(config, "clientSecret"), "clientSecret")!,
          ),
        );
        token = await getOAuth2Token(config, options, true);
      }
      applyToken(token);
      response = await options.fetchImpl(requestUrl, { ...baseInit, headers });
    }
    return response;
  }
  if (type === "awsSigV4") {
    const body = isBodyInitBytes(baseInit.body);
    if (body.error) throw new Error(body.error);
    const credentials = await resolveAwsCredentials(config, {
      fetchImpl: options.fetchImpl,
      ...(options.now ? { now: options.now } : {}),
      timeoutMs: options.timeoutMs,
    });
    const effectiveConfig: Record<string, unknown> = {
      ...config,
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
      sessionToken: credentials.sessionToken,
    };
    const nowMs = options.now ? options.now() : Date.now();
    if (config.presign === true) {
      const expires =
        typeof config.presignExpiresSeconds === "number" && Number.isInteger(config.presignExpiresSeconds)
          ? config.presignExpiresSeconds
          : 900;
      const presigned = presignAwsV4Url(
        requestUrl,
        baseInit.method ?? "GET",
        expires,
        effectiveConfig,
        nowMs,
      );
      return options.fetchImpl(presigned, { ...baseInit, headers });
    }
    const signedHeaders = signAwsV4Request(
      requestUrl,
      baseInit.method ?? "GET",
      headers,
      body.buffer,
      effectiveConfig,
      nowMs,
    );
    return options.fetchImpl(requestUrl, { ...baseInit, headers: signedHeaders });
  }
  if (type === "mtls") {
    return performMtlsRequest(requestUrl, { ...baseInit, headers }, config, options);
  }
  throw new Error(`Unsupported auth profile type "${type}".`);
}
