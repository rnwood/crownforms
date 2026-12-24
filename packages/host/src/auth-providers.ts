import crypto from "node:crypto";
import type { IdentityProviderRecord, IdentityProviderType } from "./auth-types";

export interface ResolvedProviderEndpoints {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint?: string;
  jwksUri?: string;
  scopes: string[];
  responseMode: "query" | "form_post";
}

export interface ProviderIdentityClaims {
  subject: string;
  email?: string;
  displayName: string;
  providerRoles: string[];
}

export interface AuthorizationRequest {
  url: string;
  state: string;
  nonce: string;
  codeVerifier: string;
}

export const BUILTIN_PROVIDER_IDS = [
  "fake",
  "google",
  "microsoft-consumer",
  "entra-id",
  "apple",
  "oidc",
  "saml",
] as const;

export const DEFAULT_PROVIDER_SEEDS: readonly IdentityProviderRecord[] = [
  {
    id: "fake",
    type: "fake",
    label: "Fake development login",
    enabled: true,
    sortOrder: 0,
    system: true,
  },
  {
    id: "google",
    type: "google",
    label: "Google",
    enabled: false,
    issuer: "https://accounts.google.com",
    scopes: ["openid", "email", "profile"],
    sortOrder: 10,
    system: true,
  },
  {
    id: "microsoft-consumer",
    type: "microsoft-consumer",
    label: "Microsoft account",
    enabled: false,
    issuer: "https://login.microsoftonline.com/consumers/v2.0",
    scopes: ["openid", "email", "profile"],
    sortOrder: 20,
    system: true,
  },
  {
    id: "entra-id",
    type: "entra-id",
    label: "Microsoft Entra ID",
    enabled: false,
    tenantId: "",
    scopes: ["openid", "email", "profile"],
    sortOrder: 30,
    system: true,
  },
  {
    id: "apple",
    type: "apple",
    label: "Apple",
    enabled: false,
    issuer: "https://appleid.apple.com",
    scopes: ["openid", "name", "email"],
    responseMode: "form_post",
    sortOrder: 40,
    system: true,
  },
  {
    id: "oidc",
    type: "oidc",
    label: "OpenID Connect",
    enabled: false,
    scopes: ["openid", "email", "profile"],
    sortOrder: 50,
    system: true,
  },
  {
    id: "saml",
    type: "saml",
    label: "SAML 2.0",
    enabled: false,
    sortOrder: 60,
    system: true,
  },
];

export function isIdentityProviderType(value: unknown): value is IdentityProviderType {
  return (
    value === "fake" ||
    value === "oidc" ||
    value === "google" ||
    value === "microsoft-consumer" ||
    value === "entra-id" ||
    value === "apple" ||
    value === "saml"
  );
}

export function providerAuthority(provider: IdentityProviderRecord): string | undefined {
  if (provider.type === "microsoft-consumer") return "consumers";
  if (provider.type === "entra-id") {
    const tenant = (provider.tenantId ?? "").trim();
    if (!tenant) return undefined;
    return encodeURIComponent(tenant);
  }
  return undefined;
}

export function providerIssuer(provider: IdentityProviderRecord): string {
  if (provider.type === "entra-id") {
    const authority = providerAuthority(provider);
    return authority ? `https://login.microsoftonline.com/${authority}/v2.0` : "";
  }
  if (provider.type === "microsoft-consumer") return "https://login.microsoftonline.com/consumers/v2.0";
  if (provider.type === "google") return provider.issuer?.trim() || "https://accounts.google.com";
  if (provider.type === "apple") return provider.issuer?.trim() || "https://appleid.apple.com";
  return provider.issuer?.trim() ?? "";
}

function builtinEndpoints(provider: IdentityProviderRecord): Partial<ResolvedProviderEndpoints> {
  if (provider.type === "google") {
    return {
      issuer: providerIssuer(provider),
      authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenEndpoint: "https://oauth2.googleapis.com/token",
      userinfoEndpoint: "https://openidconnect.googleapis.com/v1/userinfo",
      jwksUri: "https://www.googleapis.com/oauth2/v3/certs",
    };
  }
  if (provider.type === "microsoft-consumer" || provider.type === "entra-id") {
    const authority = providerAuthority(provider);
    if (!authority) return {};
    return {
      issuer: providerIssuer(provider),
      authorizationEndpoint: `https://login.microsoftonline.com/${authority}/oauth2/v2.0/authorize`,
      tokenEndpoint: `https://login.microsoftonline.com/${authority}/oauth2/v2.0/token`,
      userinfoEndpoint: "https://graph.microsoft.com/oidc/userinfo",
      jwksUri: `https://login.microsoftonline.com/${authority}/discovery/v2.0/keys`,
    };
  }
  if (provider.type === "apple") {
    return {
      issuer: providerIssuer(provider),
      authorizationEndpoint: "https://appleid.apple.com/auth/authorize",
      tokenEndpoint: "https://appleid.apple.com/auth/token",
      jwksUri: "https://appleid.apple.com/auth/keys",
    };
  }
  return {};
}

function providerScopes(provider: IdentityProviderRecord): string[] {
  if (provider.type === "fake") return [];
  if (provider.scopes && provider.scopes.length > 0) return provider.scopes;
  if (provider.type === "apple") return ["openid", "name", "email"];
  return ["openid", "email", "profile"];
}

export async function resolveProviderEndpoints(
  provider: IdentityProviderRecord,
  fetchImpl: typeof fetch,
): Promise<ResolvedProviderEndpoints> {
  const scopes = providerScopes(provider);
  const responseMode = provider.responseMode ?? "query";
  if (provider.type === "fake" || provider.type === "saml") {
    throw new Error(provider.type === "saml" ? "SAML providers use the SAML 2.0 sign-in flow." : "The fake provider does not use OIDC endpoints.");
  }
  const issuer = providerIssuer(provider);
  if (!issuer) {
    throw new Error(
      provider.type === "entra-id"
        ? "Configure a tenant ID for the Microsoft Entra ID provider."
        : "Configure an issuer or discovery endpoint for this identity provider.",
    );
  }
  const preset = builtinEndpoints(provider);
  let discovered: Partial<ResolvedProviderEndpoints> = {};
  const explicitComplete = Boolean(
    (provider.authorizationEndpoint ?? preset.authorizationEndpoint) &&
      (provider.tokenEndpoint ?? preset.tokenEndpoint),
  );
  if (!explicitComplete) {
    const discoveryUrl = `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
    const response = await fetchImpl(discoveryUrl, { headers: { accept: "application/json" } });
    if (!response.ok) {
      throw new Error(`Could not discover OpenID Connect endpoints (${response.status}) at ${discoveryUrl}.`);
    }
    const body = (await response.json()) as Record<string, unknown>;
    discovered = {
      ...(typeof body.issuer === "string" ? { issuer: body.issuer } : {}),
      ...(typeof body.authorization_endpoint === "string"
        ? { authorizationEndpoint: body.authorization_endpoint }
        : {}),
      ...(typeof body.token_endpoint === "string" ? { tokenEndpoint: body.token_endpoint } : {}),
      ...(typeof body.userinfo_endpoint === "string" ? { userinfoEndpoint: body.userinfo_endpoint } : {}),
      ...(typeof body.jwks_uri === "string" ? { jwksUri: body.jwks_uri } : {}),
    };
  }
  const authorizationEndpoint =
    provider.authorizationEndpoint?.trim() || preset.authorizationEndpoint || discovered.authorizationEndpoint;
  const tokenEndpoint = provider.tokenEndpoint?.trim() || preset.tokenEndpoint || discovered.tokenEndpoint;
  if (!authorizationEndpoint || !tokenEndpoint) {
    throw new Error("The identity provider endpoints could not be resolved. Configure them explicitly or check discovery.");
  }
  return {
    issuer: provider.issuer?.trim() || discovered.issuer || issuer,
    authorizationEndpoint,
    tokenEndpoint,
    ...(provider.userinfoEndpoint?.trim() || preset.userinfoEndpoint || discovered.userinfoEndpoint
      ? {
          userinfoEndpoint:
            provider.userinfoEndpoint?.trim() || preset.userinfoEndpoint || discovered.userinfoEndpoint,
        }
      : {}),
    ...(provider.jwksUri?.trim() || preset.jwksUri || discovered.jwksUri
      ? { jwksUri: provider.jwksUri?.trim() || preset.jwksUri || discovered.jwksUri }
      : {}),
    scopes,
    responseMode,
  };
}

export function buildAuthorizationRequest(
  provider: IdentityProviderRecord,
  endpoints: ResolvedProviderEndpoints,
  redirectUri: string,
): AuthorizationRequest {
  const state = crypto.randomBytes(24).toString("base64url");
  const nonce = crypto.randomBytes(24).toString("base64url");
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  const url = new URL(endpoints.authorizationEndpoint);
  url.searchParams.set("client_id", provider.clientId?.trim() ?? "");
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", endpoints.scopes.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (endpoints.responseMode === "form_post") url.searchParams.set("response_mode", "form_post");
  for (const [key, value] of Object.entries(provider.extraParams ?? {})) {
    if (value !== "") url.searchParams.set(key, value);
  }
  return { url: url.toString(), state, nonce, codeVerifier };
}

export async function exchangeAuthorizationCode(
  provider: IdentityProviderRecord,
  endpoints: ResolvedProviderEndpoints,
  input: { code: string; redirectUri: string; codeVerifier?: string },
  fetchImpl: typeof fetch,
): Promise<{ accessToken?: string; idToken?: string; tokenType?: string }> {
  const form = new URLSearchParams();
  form.set("grant_type", "authorization_code");
  form.set("code", input.code);
  form.set("redirect_uri", input.redirectUri);
  form.set("client_id", provider.clientId?.trim() ?? "");
  if (provider.clientSecret) form.set("client_secret", provider.clientSecret);
  if (input.codeVerifier) form.set("code_verifier", input.codeVerifier);
  const response = await fetchImpl(endpoints.tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: form.toString(),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const error = typeof body.error_description === "string" ? body.error_description : body.error;
    throw new Error(`Identity provider token exchange failed (${response.status})${error ? `: ${String(error)}` : "."}`);
  }
  return {
    ...(typeof body.access_token === "string" ? { accessToken: body.access_token } : {}),
    ...(typeof body.id_token === "string" ? { idToken: body.id_token } : {}),
    ...(typeof body.token_type === "string" ? { tokenType: body.token_type } : {}),
  };
}

interface JwtHeader {
  alg?: string;
  kid?: string;
}

interface JwtPayload {
  iss?: string;
  sub?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  nonce?: string;
  email?: string;
  preferred_username?: string;
  upn?: string;
  name?: string;
  given_name?: string;
  family_name?: string;
  [key: string]: unknown;
}

function decodeJwtPart<T>(part: string): T {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as T;
}

function signatureAlgorithm(header: JwtHeader): { hash: string; dsaEncoding?: "ieee-p1363" } {
  switch (header.alg) {
    case "RS256":
      return { hash: "RSA-SHA256" };
    case "RS384":
      return { hash: "RSA-SHA384" };
    case "RS512":
      return { hash: "RSA-SHA512" };
    case "ES256":
      return { hash: "SHA256", dsaEncoding: "ieee-p1363" };
    case "ES384":
      return { hash: "SHA384", dsaEncoding: "ieee-p1363" };
    case "ES512":
      return { hash: "SHA512", dsaEncoding: "ieee-p1363" };
    default:
      throw new Error(`Unsupported identity token signature algorithm "${header.alg ?? "none"}".`);
  }
}

function issuerAcceptable(provider: IdentityProviderRecord, expected: string, actual: string | undefined): boolean {
  if (!actual) return false;
  if (actual === expected) return true;
  if (
    (provider.type === "microsoft-consumer" || provider.type === "entra-id") &&
    actual.startsWith("https://login.microsoftonline.com/")
  ) {
    return true;
  }
  // Google may return accounts.google.com while discovery issuer has no trailing slash.
  return actual.replace(/\/+$/, "") === expected.replace(/\/+$/, "");
}

async function fetchJwks(uri: string, fetchImpl: typeof fetch): Promise<Array<Record<string, unknown>>> {
  const response = await fetchImpl(uri, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`Could not fetch identity provider signing keys (${response.status}).`);
  const body = (await response.json()) as { keys?: Array<Record<string, unknown>> };
  if (!Array.isArray(body.keys)) throw new Error("Identity provider signing keys response was invalid.");
  return body.keys;
}

export async function verifyIdentityToken(
  provider: IdentityProviderRecord,
  endpoints: ResolvedProviderEndpoints,
  idToken: string,
  expectedNonce: string | undefined,
  fetchImpl: typeof fetch,
): Promise<ProviderIdentityClaims> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("The identity provider returned an invalid ID token.");
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
  const header = decodeJwtPart<JwtHeader>(encodedHeader);
  const payload = decodeJwtPart<JwtPayload>(encodedPayload);
  if (header.alg === "none" || !header.alg) throw new Error("Unsigned identity tokens are not accepted.");
  if (!endpoints.jwksUri) throw new Error("No JWKS URI is configured for the identity provider.");
  const keys = await fetchJwks(endpoints.jwksUri, fetchImpl);
  const candidates = header.kid
    ? keys.filter((key) => key.kid === header.kid)
    : keys.filter((key) => !key.use || key.use === "sig");
  if (candidates.length === 0) throw new Error("No matching signing key was found for the identity token.");
  const signature = Buffer.from(encodedSignature, "base64url");
  const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`);
  const algorithm = signatureAlgorithm(header);
  let verified = false;
  for (const jwk of candidates) {
    try {
      const key = crypto.createPublicKey({ key: jwk, format: "jwk" } as unknown as Parameters<typeof crypto.createPublicKey>[0]);
      const keyOrOptions = algorithm.dsaEncoding
        ? { key, dsaEncoding: algorithm.dsaEncoding }
        : key;
      if (crypto.verify(algorithm.hash, signingInput, keyOrOptions as crypto.VerifyKeyObjectInput, signature)) {
        verified = true;
        break;
      }
    } catch {
      // Try the next candidate key.
    }
  }
  if (!verified) throw new Error("The identity token signature could not be verified.");

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= nowSeconds - 60) {
    throw new Error("The identity token has expired.");
  }
  if (typeof payload.nbf === "number" && payload.nbf > nowSeconds + 60) {
    throw new Error("The identity token is not valid yet.");
  }
  const audience = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
  if (!provider.clientId || !audience.includes(provider.clientId)) {
    throw new Error("The identity token was issued for a different client.");
  }
  if (!issuerAcceptable(provider, endpoints.issuer || providerIssuer(provider), payload.iss)) {
    throw new Error("The identity token issuer did not match the configured provider.");
  }
  if (expectedNonce && payload.nonce !== expectedNonce) {
    throw new Error("The identity token nonce did not match the sign-in request.");
  }
  return identityFromClaims(payload);
}

function extractProviderRoles(claims: Record<string, unknown>): string[] {
  const roles = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === "string" && value.trim() !== "") roles.add(value.trim());
    else if (Array.isArray(value)) for (const item of value) visit(item);
  };
  visit(claims.roles);
  visit(claims.groups);
  visit(claims.role);
  visit(claims["http://schemas.microsoft.com/ws/2008/06/identity/claims/role"]);
  return [...roles];
}

export function identityFromClaims(claims: Record<string, unknown>): ProviderIdentityClaims {
  const subject = claims.sub;
  if (typeof subject !== "string" || subject.trim() === "") {
    throw new Error("The identity provider did not return a subject identifier.");
  }
  const email =
    typeof claims.email === "string" && claims.email.trim() !== ""
      ? claims.email.trim()
      : typeof claims.preferred_username === "string" && claims.preferred_username.includes("@")
        ? claims.preferred_username.trim()
        : typeof claims.upn === "string" && claims.upn.includes("@")
          ? claims.upn.trim()
          : undefined;
  const explicitName = typeof claims.name === "string" ? claims.name.trim() : "";
  const given = typeof claims.given_name === "string" ? claims.given_name.trim() : "";
  const family = typeof claims.family_name === "string" ? claims.family_name.trim() : "";
  const displayName = explicitName || [given, family].filter(Boolean).join(" ") || email || subject;
  return {
    subject,
    ...(email ? { email } : {}),
    displayName: displayName.slice(0, 120),
    providerRoles: extractProviderRoles(claims),
  };
}

export async function fetchUserInfoClaims(
  endpoints: ResolvedProviderEndpoints,
  accessToken: string,
  fetchImpl: typeof fetch,
): Promise<ProviderIdentityClaims> {
  if (!endpoints.userinfoEndpoint) {
    throw new Error("The identity provider did not return an ID token and has no userinfo endpoint.");
  }
  const response = await fetchImpl(endpoints.userinfoEndpoint, {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
  });
  if (!response.ok) throw new Error(`Identity provider userinfo request failed (${response.status}).`);
  const body = (await response.json()) as Record<string, unknown>;
  return identityFromClaims(body);
}
