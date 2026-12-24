import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import {
  SAML,
  ValidateInResponseTo,
  type CacheProvider,
  type Profile,
  type SamlConfig,
  type SignatureAlgorithm,
} from "@node-saml/node-saml";
import type { IdentityProviderRecord } from "./auth-types";
import type { ProviderIdentityClaims } from "./auth-providers";

/** Durable store used to atomically remember every accepted SAML assertion ID until it expires. */
export interface SamlReplayStore {
  claimSamlReplay(cacheKey: string, value: string, expiresAtMs: number): boolean;
}

function replayCacheProvider(store: SamlReplayStore): CacheProvider {
  return {
    saveAsync: async () => null,
    getAsync: async () => null,
    removeAsync: async () => null,
    consumeAsync: async () => null,
    saveIfAbsentAsync: async (key, value, expiresAtMs) => store.claimSamlReplay(key, value, expiresAtMs),
  };
}

function resolvePem(value: string | undefined, field: string, allowFile = true): string | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  const envMatch = /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(raw);
  let resolved: string;
  if (envMatch) {
    const envValue = process.env[envMatch[1]!];
    if (envValue === undefined || envValue.trim() === "") {
      throw new Error(`Environment variable "${envMatch[1]}" for SAML ${field} is not set.`);
    }
    resolved = envValue;
  } else if (raw.includes("\\n") && raw.includes("-----BEGIN")) {
    resolved = raw.replace(/\\n/g, "\n");
  } else {
    resolved = raw;
  }
  if (!resolved.trim().startsWith("-----BEGIN") && allowFile) {
    const candidate = path.resolve(resolved.trim());
    if (resolved.length <= 512 && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      try {
        return fs.readFileSync(candidate, "utf8");
      } catch (error) {
        throw new Error(`Could not read SAML ${field} file "${candidate}": ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return resolved.replace(/\\n/g, "\n");
}

function assertSafeUrl(value: string | undefined, field: string): string {
  const raw = value?.trim() ?? "";
  if (!raw) throw new Error(`SAML provider requires ${field}.`);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`SAML ${field} is not a valid URL.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`SAML ${field} must use http or https.`);
  }
  return url.toString();
}

function assertSafeEntryPoint(entryPoint: string | undefined): string {
  return assertSafeUrl(entryPoint, "entryPoint (IdP SSO URL)");
}

function spEntityId(provider: IdentityProviderRecord): string {
  return provider.issuer?.trim() || `crownforms:${provider.id}`;
}

export function buildSamlOptions(
  provider: IdentityProviderRecord,
  callbackUrl: string,
  replayStore?: SamlReplayStore,
  logoutCallbackUrl?: string,
): SamlConfig {
  if (provider.type !== "saml") throw new Error("Provider is not a SAML identity provider.");
  const entryPoint = assertSafeEntryPoint(provider.entryPoint);
  const issuer = spEntityId(provider);
  const logoutUrl = provider.sloUrl?.trim()
    ? assertSafeUrl(provider.sloUrl, "sloUrl (IdP Single Logout URL)")
    : undefined;
  const idpCert = resolvePem(provider.idpCert, "idpCert");
  if (!idpCert) throw new Error("SAML provider requires idpCert (the IdP signing certificate PEM, env:VAR or file path).");
  const privateKey = resolvePem(provider.privateKey, "privateKey");
  const publicCert = resolvePem(provider.signingCert, "signingCert");
  const decryptionPvk = resolvePem(provider.decryptionPvk, "decryptionPvk");
  const identifierFormat = provider.samlNameIdFormat === undefined ? undefined : provider.samlNameIdFormat || null;
  return {
    callbackUrl,
    entryPoint,
    issuer,
    idpCert,
    audience: provider.audience?.trim() || issuer,
    ...(provider.idpIssuer?.trim() ? { idpIssuer: provider.idpIssuer.trim() } : {}),
    wantAssertionsSigned: provider.wantAssertionsSigned !== false,
    wantAuthnResponseSigned: provider.wantAuthnResponseSigned === true,
    validateInResponseTo: ValidateInResponseTo.never,
    acceptedClockSkewMs: Math.max(0, Math.floor(provider.acceptedClockSkewMs ?? 5000)),
    ...(identifierFormat !== undefined ? { identifierFormat } : {}),
    ...(provider.signatureAlgorithm ? { signatureAlgorithm: provider.signatureAlgorithm as SignatureAlgorithm } : {}),
    ...(privateKey ? { privateKey } : {}),
    ...(publicCert ? { publicCert } : {}),
    ...(decryptionPvk ? { decryptionPvk } : {}),
    ...(provider.extraParams ? { additionalParams: provider.extraParams } : {}),
    ...(logoutUrl ? { logoutUrl, ...(logoutCallbackUrl ? { logoutCallbackUrl } : {}) } : {}),
    ...(replayStore
      ? { cacheProvider: replayCacheProvider(replayStore), rejectReplayedAssertions: true }
      : {}),
  };
}

function createSaml(provider: IdentityProviderRecord, callbackUrl: string, logoutCallbackUrl?: string): SAML {
  return new SAML(buildSamlOptions(provider, callbackUrl, undefined, logoutCallbackUrl));
}

export async function buildSamlAuthorizeUrl(
  provider: IdentityProviderRecord,
  callbackUrl: string,
  relayState: string,
): Promise<string> {
  const saml = createSaml(provider, callbackUrl);
  return saml.getAuthorizeUrlAsync(relayState, undefined);
}

export function buildSamlMetadata(
  provider: IdentityProviderRecord,
  callbackUrl: string,
  logoutCallbackUrl?: string,
): string {
  const saml = createSaml(provider, callbackUrl, logoutCallbackUrl);
  const decryptionCert = resolvePem(provider.decryptionCert, "decryptionCert") ?? null;
  const signingCert = resolvePem(provider.signingCert, "signingCert") ?? null;
  return saml.generateServiceProviderMetadata(decryptionCert, signingCert);
}

export async function buildSamlLogoutUrl(
  provider: IdentityProviderRecord,
  callbackUrl: string,
  logoutCallbackUrl: string,
  relayState: string,
  nameID: string,
  nameIDFormat?: string,
): Promise<string> {
  if (!provider.sloUrl?.trim()) throw new Error("SAML provider has no Single Logout URL configured.");
  const saml = createSaml(provider, callbackUrl, logoutCallbackUrl);
  const profile = {
    issuer: spEntityId(provider),
    nameID,
    nameIDFormat: nameIDFormat?.trim() || "urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified",
  } as Profile;
  return saml.getLogoutUrlAsync(profile, relayState, {});
}

export async function validateSamlPostLogoutRequest(
  provider: IdentityProviderRecord,
  callbackUrl: string,
  logoutCallbackUrl: string,
  samlRequestBase64: string,
): Promise<{ profile: Profile; loggedOut: boolean }> {
  if (!samlRequestBase64 || samlRequestBase64.length > 512 * 1024) {
    throw new Error("SAML logout request is missing or too large.");
  }
  const saml = createSaml(provider, callbackUrl, logoutCallbackUrl);
  const result = await saml.validatePostRequestAsync({ SAMLRequest: samlRequestBase64 });
  if (!result.loggedOut || !result.profile) throw new Error("SAML logout request was not valid.");
  return { profile: result.profile, loggedOut: true };
}

export async function validateSamlPostLogoutResponse(
  provider: IdentityProviderRecord,
  callbackUrl: string,
  logoutCallbackUrl: string,
  samlResponseBase64: string,
): Promise<{ profile: Profile | null; loggedOut: boolean }> {
  if (!samlResponseBase64 || samlResponseBase64.length > 512 * 1024) {
    throw new Error("SAML logout response is missing or too large.");
  }
  const saml = createSaml(provider, callbackUrl, logoutCallbackUrl);
  const result = await saml.validatePostResponseAsync({ SAMLResponse: samlResponseBase64 });
  return { profile: result.profile, loggedOut: result.loggedOut };
}

export async function validateSamlRedirectLogout(
  provider: IdentityProviderRecord,
  callbackUrl: string,
  logoutCallbackUrl: string,
  rawQuery: string,
): Promise<{ profile: Profile | null; loggedOut: boolean; relayState?: string }> {
  if (!rawQuery || rawQuery.length > 512 * 1024) throw new Error("SAML logout message is missing or too large.");
  const saml = createSaml(provider, callbackUrl, logoutCallbackUrl);
  const result = await saml.validateRedirectAsync(rawQuery);
  return {
    profile: result.profile,
    loggedOut: result.loggedOut,
    ...(result.relayState ? { relayState: result.relayState } : {}),
  };
}

export async function buildSamlLogoutResponseUrl(
  provider: IdentityProviderRecord,
  callbackUrl: string,
  logoutCallbackUrl: string,
  logoutRequest: Profile,
  relayState: string | undefined,
  success = true,
): Promise<string> {
  if (!provider.sloUrl?.trim()) throw new Error("SAML provider has no Single Logout URL configured.");
  const saml = createSaml(provider, callbackUrl, logoutCallbackUrl);
  return saml.getLogoutResponseUrlAsync(logoutRequest, relayState ?? "", {}, success);
}

const METADATA_PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
});

export interface ParsedSamlIdpMetadata {
  entityId?: string;
  entryPoint: string;
  idpCert: string;
  sloUrl?: string;
}

function metadataRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function metadataArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function metadataText(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const text = metadataText(item);
      if (text) return text;
    }
    return undefined;
  }
  const record = metadataRecord(value);
  if (!record) return undefined;
  const text = record["#text"];
  return typeof text === "string" ? text.trim() || undefined : metadataText(text);
}

function metadataAttribute(record: Record<string, unknown>, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = record[`@_${name}`] ?? record[name];
    const text = metadataText(value);
    if (text) return text;
  }
  return undefined;
}

function normaliseSamlCertificate(raw: string): string {
  const base64 = raw
    .replace(/-----[^-]+-----/g, "")
    .replace(/\s+/g, "");
  if (!base64 || !/^[A-Za-z0-9+/=]+$/.test(base64)) throw new Error("SAML metadata certificate is not valid base64.");
  const lines = base64.match(/.{1,64}/g) ?? [base64];
  const pem = `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----`;
  try {
    new crypto.X509Certificate(pem);
  } catch (error) {
    throw new Error(`SAML metadata signing certificate is invalid: ${error instanceof Error ? error.message : String(error)}`);
  }
  return pem;
}

function entityDescriptorCandidates(root: unknown): Record<string, unknown>[] {
  const record = metadataRecord(root);
  if (!record) return [];
  const direct = metadataRecord(record.EntityDescriptor);
  if (direct) return [direct];
  if (Array.isArray(record.EntityDescriptor)) {
    return record.EntityDescriptor.map(metadataRecord).filter((item): item is Record<string, unknown> => Boolean(item));
  }
  const entities = metadataRecord(record.EntitiesDescriptor);
  if (!entities) return [];
  return metadataArray(entities.EntityDescriptor)
    .map(metadataRecord)
    .filter((item): item is Record<string, unknown> => Boolean(item));
}

/**
 * Parse the subset of SAML 2.0 IdP metadata needed for sign-in and Single Logout:
 * entity ID, HTTP-Redirect SSO endpoint, active signing certificate and optional SLO URL.
 */
export function parseSamlIdpMetadata(xml: string): ParsedSamlIdpMetadata {
  const raw = typeof xml === "string" ? xml.trim() : "";
  if (!raw) throw new Error("SAML metadata XML is empty.");
  if (raw.length > 512 * 1024) throw new Error("SAML metadata XML is too large.");
  let parsed: unknown;
  try {
    parsed = METADATA_PARSER.parse(raw) as unknown;
  } catch (error) {
    throw new Error(`SAML metadata XML is invalid: ${error instanceof Error ? error.message : String(error)}`);
  }
  const withIdp = entityDescriptorCandidates(parsed)
    .map((descriptor) => ({ descriptor, idp: metadataArray(descriptor.IDPSSODescriptor).map(metadataRecord).find(Boolean) }))
    .filter((entry): entry is { descriptor: Record<string, unknown>; idp: Record<string, unknown> } => Boolean(entry.idp));
  if (withIdp.length === 0) {
    throw new Error("SAML metadata must include an IDPSSODescriptor.");
  }
  const { descriptor, idp } = withIdp[0]!;
  const entityId = metadataAttribute(descriptor, "entityID", "entityId");
  const keyDescriptors = metadataArray(idp.KeyDescriptor).map(metadataRecord).filter((item): item is Record<string, unknown> => Boolean(item));
  const signingKeys = keyDescriptors.filter((key) => {
    const use = metadataAttribute(key, "use");
    return !use || use.toLowerCase() === "signing";
  });
  let idpCert: string | undefined;
  for (const key of [...signingKeys, ...keyDescriptors]) {
    const keyInfo = metadataRecord(key.KeyInfo);
    const x509Data = metadataArray(keyInfo?.X509Data).map(metadataRecord).filter((item): item is Record<string, unknown> => Boolean(item));
    for (const data of x509Data) {
      const certText = metadataText(data.X509Certificate);
      if (certText) {
        idpCert = normaliseSamlCertificate(certText);
        break;
      }
    }
    if (idpCert) break;
  }
  if (!idpCert) throw new Error("SAML metadata has no X509 signing certificate.");
  const ssoServices = metadataArray(idp.SingleSignOnService).map(metadataRecord).filter((item): item is Record<string, unknown> => Boolean(item));
  const redirectSso = ssoServices.find((service) =>
    (metadataAttribute(service, "Binding") ?? "").endsWith("HTTP-Redirect"),
  );
  const chosenSso = redirectSso ?? ssoServices.find((service) => metadataAttribute(service, "Location"));
  const entryPointRaw = chosenSso ? metadataAttribute(chosenSso, "Location") : undefined;
  if (!entryPointRaw) throw new Error("SAML metadata has no SingleSignOnService Location.");
  const entryPoint = assertSafeUrl(entryPointRaw, "SingleSignOnService Location");
  const sloServices = metadataArray(idp.SingleLogoutService).map(metadataRecord).filter((item): item is Record<string, unknown> => Boolean(item));
  const redirectSlo = sloServices.find((service) =>
    (metadataAttribute(service, "Binding") ?? "").endsWith("HTTP-Redirect"),
  );
  const chosenSlo = redirectSlo ?? sloServices.find((service) => metadataAttribute(service, "Location"));
  const sloRaw = chosenSlo ? metadataAttribute(chosenSlo, "Location") : undefined;
  let sloUrl: string | undefined;
  if (sloRaw) {
    try {
      sloUrl = assertSafeUrl(sloRaw, "SingleLogoutService Location");
    } catch {
      sloUrl = undefined;
    }
  }
  return {
    ...(entityId ? { entityId } : {}),
    entryPoint,
    idpCert,
    ...(sloUrl ? { sloUrl } : {}),
  };
}

function profileAttribute(profile: Profile, exact: string | undefined, fallbacks: string[]): unknown {
  const attributes =
    profile.attributes && typeof profile.attributes === "object"
      ? (profile.attributes as Record<string, unknown>)
      : undefined;
  const candidates = [exact, ...fallbacks].filter((name): name is string => typeof name === "string" && name.length > 0);
  for (const name of candidates) {
    const value = profile[name] ?? attributes?.[name];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function firstString(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const text = firstString(item);
      if (text) return text;
    }
  }
  if (value && typeof value === "object" && "value" in value) {
    return firstString((value as { value?: unknown }).value);
  }
  return undefined;
}

function stringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => stringList(item));
  if (typeof value === "string") return value.split(/[,;]+/).map((entry) => entry.trim()).filter(Boolean);
  if (typeof value === "number") return [String(value)];
  return [];
}

export function profileToClaims(provider: IdentityProviderRecord, profile: Profile): ProviderIdentityClaims {
  const nameID = typeof profile.nameID === "string" ? profile.nameID.trim() : "";
  if (!nameID) throw new Error("SAML assertion did not include a NameID subject.");
  const emailCandidates = [
    "email",
    "mail",
    "urn:oid:0.9.2342.19200300.100.1.3",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress",
  ];
  const displayNameCandidates = [
    "displayName",
    "name",
    "cn",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name",
  ];
  const roleCandidates = [
    "roles",
    "groups",
    "role",
    "http://schemas.microsoft.com/ws/2008/06/identity/claims/role",
  ];
  const email = firstString(profileAttribute(profile, provider.emailAttribute, emailCandidates));
  const combinedName = [firstString(profile.givenName), firstString(profile.sn)].filter(Boolean).join(" ");
  const displayName =
    firstString(profileAttribute(profile, provider.displayNameAttribute, displayNameCandidates)) ||
    combinedName ||
    email ||
    nameID;
  const providerRoles = stringList(profileAttribute(profile, provider.roleAttribute, roleCandidates));
  return {
    subject: nameID,
    displayName: displayName || nameID,
    ...(email ? { email: email.toLowerCase() } : {}),
    providerRoles,
  };
}

export async function validateSamlPostResponse(
  provider: IdentityProviderRecord,
  callbackUrl: string,
  samlResponseBase64: string,
  replayStore: SamlReplayStore,
): Promise<ProviderIdentityClaims> {
  if (!samlResponseBase64 || samlResponseBase64.length > 512 * 1024) {
    throw new Error("SAML response is missing or too large.");
  }
  const saml = new SAML(buildSamlOptions(provider, callbackUrl, replayStore));
  const result = await saml.validatePostResponseAsync({ SAMLResponse: samlResponseBase64 });
  if (result.loggedOut || !result.profile) {
    throw new Error("SAML response did not contain an authenticated assertion.");
  }
  return profileToClaims(provider, result.profile);
}

/** Validate that a SAML provider has enough configuration before enabling it. */
export function validateSamlProviderRecord(provider: IdentityProviderRecord): void {
  if (provider.type !== "saml") return;
  assertSafeEntryPoint(provider.entryPoint);
  const idpCert = resolvePem(provider.idpCert, "idpCert");
  if (!idpCert) throw new Error("Add an IdP signing certificate (idpCert) before enabling this SAML provider.");
  if (!provider.issuer?.trim()) {
    // A fallback issuer is derived from the provider ID; no hard failure.
  }
}
