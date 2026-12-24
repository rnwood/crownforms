import net from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import { Kind, parse as parseGraphQLDocument, type DocumentNode, type OperationDefinitionNode } from "graphql";
import { evaluateCrownFormula, type FormAction, type FormChoice, type FormDefinition, type FormLookup, type FormSubmitPayload } from "@crownforms/core";
import {
  FormAuthorityError,
  type FormAuthorityLookupContext,
  type FormAuthoritySubmitActionResult,
  type FormAuthoritySubmitContext,
} from "@crownforms/server";
import { sendSmtpMessage } from "./smtp";
import {
  assertGraphQLResponse,
  graphQLDataAtPath,
  graphQLIntrospectionPayload,
  graphQLQueryHash,
  graphQLRequestPayload,
  graphQLSubscriptionPayload,
  parseGraphQLIntrospection,
  parseGraphQLSubscriptionSse,
  resolveGraphQLVariables,
  validateGraphQLOperationConfig,
  type GraphQLIntrospectionResult,
  type GraphQLOperationConfig,
  type GraphQLSubscriptionEvent,
} from "./graphql";
import {
  assertODataResponse,
  buildODataBatchRequest,
  buildODataUrl,
  extractODataEtag,
  extractODataNextLink,
  extractODataRows,
  parseODataBatchResponse,
  parseODataMetadata,
  resolveODataMetadataUrl,
  validateODataConfig,
  type ODataBatchOperation,
  type ODataBatchSettings,
  type ODataConfig,
  type ODataMetadata,
  type ODataWriteMethod,
} from "./odata";
import {
  applySoapWsAddressing,
  applySoapWsSecurity,
  buildMtomSoapRequest,
  decryptSoapWsSecurity,
  extractSoapActionResponse,
  extractSoapAddressingMessageId,
  extractSoapRows,
  parseMtomResponse,
  parseSoapResponse,
  redactSoapPreviewBody,
  renderSoapEnvelope,
  resolveSoapAttachments,
  resolveSoapRequestConfig,
  soapRequestHeaders,
  validateSoapConfig,
  verifySoapAddressingResponse,
  verifySoapWsSecuritySignature,
  type ParsedSoapResponse,
  type SoapConfig,
} from "./soap";
import {
  bindLdapClient,
  buildLdapModifyChanges,
  buildLdapSearchControls,
  buildLdapTlsOptions,
  defaultLdapClientFactory,
  ldapEntriesToRows,
  renderLdapFilter,
  validateLdapConfig,
  validateLdapConnectionConfig,
  type LdapClientFactory,
  type LdapConnectionConfig,
} from "./ldap";
import {
  describeAuthProfile,
  fetchWithAuthProfile,
  redactAuthProfile,
  validateAuthProfileConfig,
} from "./connector-auth";
import { oauth2ConnectionKey, type OAuth2TokenStoreLike } from "./oauth2";

export type LookupSourceType = "static" | "sqlite" | "http" | "ldap";
export type ActionConnectorType = "email" | "http" | "submit" | "ldap";

export interface LookupSourceRecord {
  id: string;
  name: string;
  description?: string;
  type: LookupSourceType;
  aliases: string[];
  config: Record<string, unknown>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ActionConnectorRecord {
  id: string;
  name: string;
  description?: string;
  type: ActionConnectorType;
  aliases: string[];
  config: Record<string, unknown>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

interface MinimalDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

interface LookupRow {
  id: string;
  name: string;
  description: string | null;
  type: string;
  aliases_json: string;
  config_json: string;
  enabled: number;
  created_at: string;
  updated_at: string;
}

interface ConnectorRow {
  id: string;
  name: string;
  description: string | null;
  type: string;
  aliases_json: string;
  config_json: string;
  enabled: number;
  created_at: string;
  updated_at: string;
}

function safeJsonObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function safeJsonStringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function lookupFromRow(row: LookupRow): LookupSourceRecord {
  return {
    id: row.id,
    name: row.name,
    ...(row.description ? { description: row.description } : {}),
    type: row.type as LookupSourceType,
    aliases: safeJsonStringArray(row.aliases_json),
    config: safeJsonObject(row.config_json),
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function connectorFromRow(row: ConnectorRow): ActionConnectorRecord {
  return {
    id: row.id,
    name: row.name,
    ...(row.description ? { description: row.description } : {}),
    type: row.type as ActionConnectorType,
    aliases: safeJsonStringArray(row.aliases_json),
    config: safeJsonObject(row.config_json),
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class HostResourceStore {
  private readonly db: MinimalDb;

  constructor(database: unknown) {
    this.db = database as MinimalDb;
    this.db.prepare(`CREATE TABLE IF NOT EXISTS lookup_sources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      type TEXT NOT NULL,
      aliases_json TEXT NOT NULL DEFAULT '[]',
      config_json TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`).run();
    this.db.prepare(`CREATE TABLE IF NOT EXISTS action_connectors (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      type TEXT NOT NULL,
      aliases_json TEXT NOT NULL DEFAULT '[]',
      config_json TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`).run();
  }

  listLookupSources(): LookupSourceRecord[] {
    const rows = this.db.prepare("SELECT * FROM lookup_sources ORDER BY name ASC, id ASC").all() as unknown as LookupRow[];
    return rows.map(lookupFromRow);
  }

  getLookupSource(id: string): LookupSourceRecord | undefined {
    const row = this.db.prepare("SELECT * FROM lookup_sources WHERE id = ?").get(id) as unknown as LookupRow | undefined;
    return row ? lookupFromRow(row) : undefined;
  }

  findLookupSource(source: string): LookupSourceRecord | undefined {
    const trimmed = source.trim();
    if (!trimmed) return undefined;
    const byId = this.getLookupSource(trimmed);
    if (byId) return byId;
    return this.listLookupSources().find((candidate) => candidate.aliases.includes(trimmed));
  }

  saveLookupSource(input: Omit<LookupSourceRecord, "createdAt" | "updatedAt">, now: string): LookupSourceRecord {
    const existing = this.getLookupSource(input.id);
    const createdAt = existing?.createdAt ?? now;
    this.db
      .prepare(
        `INSERT INTO lookup_sources (id, name, description, type, aliases_json, config_json, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, type = excluded.type,
           aliases_json = excluded.aliases_json, config_json = excluded.config_json, enabled = excluded.enabled,
           updated_at = excluded.updated_at`,
      )
      .run(
        input.id,
        input.name,
        input.description ?? null,
        input.type,
        JSON.stringify(input.aliases),
        JSON.stringify(input.config),
        input.enabled ? 1 : 0,
        createdAt,
        now,
      );
    return { ...input, createdAt, updatedAt: now };
  }

  deleteLookupSource(id: string): boolean {
    const result = this.db.prepare("DELETE FROM lookup_sources WHERE id = ?").run(id) as { changes?: number } | undefined;
    return Number(result?.changes ?? 0) > 0;
  }

  listActionConnectors(): ActionConnectorRecord[] {
    const rows = this.db.prepare("SELECT * FROM action_connectors ORDER BY name ASC, id ASC").all() as unknown as ConnectorRow[];
    return rows.map(connectorFromRow);
  }

  getActionConnector(id: string): ActionConnectorRecord | undefined {
    const row = this.db.prepare("SELECT * FROM action_connectors WHERE id = ?").get(id) as unknown as ConnectorRow | undefined;
    return row ? connectorFromRow(row) : undefined;
  }

  findActionConnector(reference: string): ActionConnectorRecord | undefined {
    const trimmed = reference.trim();
    if (!trimmed) return undefined;
    const byId = this.getActionConnector(trimmed);
    if (byId) return byId;
    return this.listActionConnectors().find((candidate) => candidate.aliases.includes(trimmed));
  }

  saveActionConnector(input: Omit<ActionConnectorRecord, "createdAt" | "updatedAt">, now: string): ActionConnectorRecord {
    const existing = this.getActionConnector(input.id);
    const createdAt = existing?.createdAt ?? now;
    this.db
      .prepare(
        `INSERT INTO action_connectors (id, name, description, type, aliases_json, config_json, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, type = excluded.type,
           aliases_json = excluded.aliases_json, config_json = excluded.config_json, enabled = excluded.enabled,
           updated_at = excluded.updated_at`,
      )
      .run(
        input.id,
        input.name,
        input.description ?? null,
        input.type,
        JSON.stringify(input.aliases),
        JSON.stringify(input.config),
        input.enabled ? 1 : 0,
        createdAt,
        now,
      );
    return { ...input, createdAt, updatedAt: now };
  }

  deleteActionConnector(id: string): boolean {
    const result = this.db.prepare("DELETE FROM action_connectors WHERE id = ?").run(id) as { changes?: number } | undefined;
    return Number(result?.changes ?? 0) > 0;
  }
}

/* -------------------------------------------------------------------------- */
/* Lookup sources                                                             */
/* -------------------------------------------------------------------------- */

function resolveEnvReference(value: unknown): string {
  if (typeof value !== "string") return "";
  const match = /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(value.trim());
  if (!match) return value;
  return process.env[match[1]!] ?? "";
}

function getPath(value: unknown, path: string | undefined): unknown {
  if (!path) return value;
  let current = value;
  for (const segment of path.split(".")) {
    if (!segment) continue;
    if (!current || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function normalizeChoiceRow(
  row: unknown,
  displayField: string,
  valueField: string,
): FormChoice | null {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const record = row as Record<string, unknown>;
  const labelRaw = record[displayField] ?? record.label ?? record.name ?? record.title ?? "";
  const valueRaw = record[valueField] ?? record.value ?? record.id ?? labelRaw;
  const label = typeof labelRaw === "string" ? labelRaw : String(labelRaw ?? "");
  const value = typeof valueRaw === "string" ? valueRaw : String(valueRaw ?? "");
  if (!label && !value) return null;
  const explicitFields =
    record.fields && typeof record.fields === "object" && !Array.isArray(record.fields)
      ? (record.fields as Record<string, unknown>)
      : undefined;
  const fields: Record<string, unknown> = { ...(explicitFields ?? {}), ...record };
  delete fields.fields;
  fields[displayField] = label;
  fields[valueField] = value;
  return {
    label: label || value,
    value: value || label,
    ...(record.disabled === true ? { disabled: true } : {}),
    fields,
  };
}

function normalizeChoices(
  rows: unknown,
  displayField: string,
  valueField: string,
  limit: number,
): FormChoice[] {
  const list = Array.isArray(rows) ? rows : [];
  const choices: FormChoice[] = [];
  const seen = new Set<string>();
  for (const row of list) {
    const choice = normalizeChoiceRow(row, displayField, valueField);
    if (!choice) continue;
    const key = `${choice.value}\u0000${choice.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    choices.push(choice);
    if (choices.length >= limit) break;
  }
  return choices;
}

function readResponseRows(data: unknown, responsePath: unknown): unknown {
  if (typeof responsePath === "string" && responsePath.trim() !== "") {
    return getPath(data, responsePath.trim());
  }
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    for (const key of ["rows", "results", "choices", "items", "data", "value"]) {
      if (Array.isArray(record[key])) return record[key];
    }
    return [data];
  }
  return [];
}

function readPositiveNumber(value: unknown, fallback: number, max: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.min(max, Math.floor(value));
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return Math.min(max, Math.floor(parsed));
  }
  return fallback;
}

function isPrivateIpv4(address: string): boolean {
  const parts = address.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && (b === 51 || b === 100)) return true;
  if (a === 203 && b === 0 && parts[2] === 113) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIp(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return isPrivateIpv4(address);
  if (family === 6) {
    const lower = address.toLowerCase();
    if (lower === "::" || lower === "::1") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return isPrivateIpv4(mapped[1]!);
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
    if (mappedHex) {
      const high = parseInt(mappedHex[1]!, 16);
      const low = parseInt(mappedHex[2]!, 16);
      return isPrivateIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
    }
    if (/^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || /^ff/.test(lower)) return true;
    return false;
  }
  return true;
}

/**
 * Blocks SSRF targets (loopback, private networks, link-local/metadata and
 * non-http schemes) unless a connector/lookup explicitly opts into private
 * hosts for on-premise integrations or tests (`allowPrivate: true`).
 */
export async function assertSafeHttpUrl(url: URL, allowPrivate = false): Promise<void> {
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("Outbound HTTP URLs must use http or https.");
  }
  if (url.username || url.password) {
    throw new Error("Outbound HTTP URLs must not include credentials; use headers or env references instead.");
  }
  if (allowPrivate) return;
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostname) throw new Error("Outbound HTTP URL is missing a hostname.");
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new Error(`Outbound HTTP request to "${hostname}" is blocked. Set allowPrivate: true for private hosts.`);
  }
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new Error(`Outbound HTTP request to private address "${hostname}" is blocked. Set allowPrivate: true for private hosts.`);
    }
    return;
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dnsLookup(hostname, { all: true, verbatim: true });
  } catch (error) {
    throw new Error(`Could not resolve host "${hostname}": ${error instanceof Error ? error.message : String(error)}`);
  }
  if (addresses.length === 0) throw new Error(`Could not resolve host "${hostname}".`);
  for (const entry of addresses) {
    if (isPrivateIp(entry.address)) {
      throw new Error(`Outbound HTTP request to "${hostname}" resolves to a private address and is blocked. Set allowPrivate: true for private hosts.`);
    }
  }
}

function assertReadOnlyQuery(query: string): string {
  const trimmed = query.trim().replace(/;+\s*$/, "");
  if (!trimmed) throw new Error("SQLite lookup query is required.");
  if (trimmed.includes(";")) throw new Error("SQLite lookup queries must contain a single statement.");
  if (!/^(select|with)\b/i.test(trimmed)) throw new Error("SQLite lookup queries must be read-only SELECT/WITH queries.");
  if (/\b(insert|update|delete|drop|alter|attach|detach|pragma|vacuum|create|replace|reindex|analyze)\b/i.test(trimmed)) {
    throw new Error("SQLite lookup queries cannot modify the database.");
  }
  return trimmed;
}

interface OAuth2RuntimeContext {
  oauth2Tokens?: OAuth2TokenStoreLike;
  connectionKey?: string;
  now?: () => number;
}

async function fetchJsonWithLimit(
  url: URL,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  maxBytes = 2 * 1024 * 1024,
  auth?: unknown,
  allowPrivate = false,
  oauth2?: OAuth2RuntimeContext,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchWithAuthProfile(url, init, auth, {
      fetchImpl,
      timeoutMs,
      allowPrivate,
      signal: controller.signal,
      assertSafeUrl: assertSafeHttpUrl,
      ...(oauth2?.oauth2Tokens ? { oauth2Tokens: oauth2.oauth2Tokens } : {}),
      ...(oauth2?.connectionKey ? { connectionKey: oauth2.connectionKey } : {}),
      ...(oauth2?.now ? { now: oauth2.now } : {}),
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error("Lookup HTTP request returned a redirect, which is not followed for safety.");
    }
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) throw new Error("Lookup HTTP response was too large.");
    const text = new TextDecoder().decode(buffer);
    if (!response.ok) {
      throw new Error(`Lookup HTTP request failed (${response.status}): ${text.slice(0, 240)}`);
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error("Lookup HTTP response was not valid JSON.");
    }
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`Lookup HTTP request timed out after ${timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export interface LookupSourceRuntimeDeps {
  db: unknown;
  fetchImpl?: typeof fetch;
  cache?: Map<string, { expiresAt: number; choices: FormChoice[] }>;
  oauth2Tokens?: OAuth2TokenStoreLike;
  now?: () => number;
  /** Test/proxy seam for LDAP connections (defaults to a real ldapts Client). */
  ldapClientFactory?: LdapClientFactory;
}

interface LimitedFetchResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
  bytes: Uint8Array;
}

async function fetchBytesWithLimit(
  url: URL,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  maxBytes = 2 * 1024 * 1024,
  auth?: unknown,
  allowPrivate = false,
  oauth2?: OAuth2RuntimeContext,
  label = "SOAP",
): Promise<LimitedFetchResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchWithAuthProfile(url, init, auth, {
      fetchImpl,
      timeoutMs,
      allowPrivate,
      signal: controller.signal,
      assertSafeUrl: assertSafeHttpUrl,
      ...(oauth2?.oauth2Tokens ? { oauth2Tokens: oauth2.oauth2Tokens } : {}),
      ...(oauth2?.connectionKey ? { connectionKey: oauth2.connectionKey } : {}),
      ...(oauth2?.now ? { now: oauth2.now } : {}),
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error(`${label} request returned a redirect, which is not followed for safety.`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error(`${label} response was too large.`);
    const text = new TextDecoder().decode(bytes);
    if (!response.ok) {
      throw new Error(`${label} request failed (${response.status}): ${text.slice(0, 240)}`);
    }
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    return { status: response.status, headers, text, bytes };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`${label} request timed out after ${timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextWithLimit(
  url: URL,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  maxBytes = 2 * 1024 * 1024,
  auth?: unknown,
  allowPrivate = false,
  oauth2?: OAuth2RuntimeContext,
  label = "SOAP",
): Promise<string> {
  return (await fetchBytesWithLimit(url, init, timeoutMs, fetchImpl, maxBytes, auth, allowPrivate, oauth2, label)).text;
}

export interface ODataDiscoverySource {
  url: string;
  allowPrivate?: boolean;
  timeoutMs?: number;
  headers?: unknown;
  auth?: unknown;
  odata?: ODataConfig;
}

export interface ODataDiscoveryDeps {
  fetchImpl?: typeof fetch;
  oauth2Tokens?: OAuth2TokenStoreLike;
  now?: () => number;
  connectionKey?: string;
}

/** Fetch and parse an OData service's XML CSDL `$metadata` document. */
export async function discoverODataMetadata(
  source: ODataDiscoverySource,
  deps: ODataDiscoveryDeps = {},
): Promise<ODataMetadata> {
  const raw = typeof source?.url === "string" ? source.url.trim() : "";
  if (!raw) throw new Error("OData metadata discovery requires a service URL.");
  let baseUrl: URL;
  try {
    baseUrl = new URL(raw);
  } catch {
    throw new Error("OData metadata discovery URL is invalid.");
  }
  if (!["http:", "https:"].includes(baseUrl.protocol)) {
    throw new Error("OData metadata discovery URL must use http or https.");
  }
  const odata = source.odata ? validateODataConfig(source.odata) : {};
  const metadataUrl = resolveODataMetadataUrl(baseUrl, odata);
  const allowPrivate = source.allowPrivate === true;
  await assertSafeHttpUrl(metadataUrl, allowPrivate);
  const headers = new Headers();
  if (source.headers && typeof source.headers === "object" && !Array.isArray(source.headers)) {
    for (const [key, value] of Object.entries(source.headers as Record<string, unknown>)) {
      const resolved = resolveEnvReference(value);
      if (resolved) headers.set(key, resolved);
    }
  }
  if (!headers.has("accept")) headers.set("accept", "application/xml, application/json;q=0.9, */*;q=0.8");
  const timeoutMs = readPositiveNumber(source.timeoutMs, 5000, 60_000);
  const xml = await fetchTextWithLimit(
    metadataUrl,
    { method: "GET", headers },
    timeoutMs,
    deps.fetchImpl ?? fetch,
    undefined,
    source.auth,
    allowPrivate,
    {
      ...(deps.oauth2Tokens ? { oauth2Tokens: deps.oauth2Tokens } : {}),
      ...(deps.connectionKey ? { connectionKey: deps.connectionKey } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    },
    "OData metadata",
  );
  return parseODataMetadata(xml);
}

export interface GraphQLDiscoverySource {
  url: string;
  allowPrivate?: boolean;
  timeoutMs?: number;
  headers?: unknown;
  auth?: unknown;
}

export interface GraphQLDiscoveryDeps {
  fetchImpl?: typeof fetch;
  oauth2Tokens?: OAuth2TokenStoreLike;
  now?: () => number;
  connectionKey?: string;
}

/** Fetch a GraphQL endpoint's schema via an introspection query and convert it to SDL + operation metadata. */
export async function discoverGraphQLIntrospection(
  source: GraphQLDiscoverySource,
  deps: GraphQLDiscoveryDeps = {},
): Promise<GraphQLIntrospectionResult> {
  const raw = typeof source?.url === "string" ? source.url.trim() : "";
  if (!raw) throw new Error("GraphQL introspection discovery requires a service URL.");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("GraphQL introspection discovery URL is invalid.");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("GraphQL introspection discovery URL must use http or https.");
  }
  const allowPrivate = source.allowPrivate === true;
  await assertSafeHttpUrl(url, allowPrivate);
  const headers = new Headers();
  if (source.headers && typeof source.headers === "object" && !Array.isArray(source.headers)) {
    for (const [key, value] of Object.entries(source.headers as Record<string, unknown>)) {
      const resolved = resolveEnvReference(value);
      if (resolved) headers.set(key, resolved);
    }
  }
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  if (!headers.has("accept")) headers.set("accept", "application/json");
  const timeoutMs = readPositiveNumber(source.timeoutMs, 5000, 60_000);
  const text = await fetchTextWithLimit(
    url,
    { method: "POST", headers, body: JSON.stringify(graphQLIntrospectionPayload()) },
    timeoutMs,
    deps.fetchImpl ?? fetch,
    undefined,
    source.auth,
    allowPrivate,
    {
      ...(deps.oauth2Tokens ? { oauth2Tokens: deps.oauth2Tokens } : {}),
      ...(deps.connectionKey ? { connectionKey: deps.connectionKey } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    },
    "GraphQL introspection",
  );
  let payload: unknown;
  try {
    payload = text.trim() ? (JSON.parse(text) as unknown) : undefined;
  } catch {
    throw new Error("GraphQL introspection response was not valid JSON.");
  }
  return parseGraphQLIntrospection(payload);
}

export interface GraphQLSubscriptionOptions {
  url: string;
  query: string;
  operationName?: string;
  variables?: Record<string, unknown>;
  headers?: Record<string, unknown>;
  auth?: unknown;
  allowPrivate?: boolean;
  timeoutMs?: number;
  /** Stop after this many `next` data events (default 1, max 100). */
  maxEvents?: number;
  /** Max bytes per SSE event before failing (default 1MB). */
  maxEventBytes?: number;
  fetchImpl?: typeof fetch;
  oauth2Tokens?: OAuth2TokenStoreLike;
  now?: () => number;
  connectionKey?: string;
}

/**
 * Run a GraphQL subscription over HTTP Server-Sent Events and collect up to `maxEvents`
 * `next` payloads (or until the stream sends `complete` / closes). Injectable fetch and
 * timeout support make this safe for host jobs and tests.
 */
export async function collectGraphQLSubscriptionEvents(
  options: GraphQLSubscriptionOptions,
): Promise<GraphQLSubscriptionEvent[]> {
  const rawUrl = typeof options?.url === "string" ? options.url.trim() : "";
  if (!rawUrl) throw new Error("GraphQL subscription requires a URL.");
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("GraphQL subscription URL is invalid.");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("GraphQL subscription URL must use http or https.");
  }
  const query = typeof options.query === "string" ? options.query.trim() : "";
  if (!query) throw new Error("GraphQL subscription requires a query.");
  let parsedQuery: DocumentNode;
  try {
    parsedQuery = parseGraphQLDocument(query);
  } catch (error) {
    throw new Error(`GraphQL subscription syntax error: ${error instanceof Error ? error.message : String(error)}`);
  }
  const operationName = typeof options.operationName === "string" && options.operationName.trim()
    ? options.operationName.trim()
    : undefined;
  const operations = parsedQuery.definitions.filter(
    (definition): definition is OperationDefinitionNode => definition.kind === Kind.OPERATION_DEFINITION,
  );
  if (operations.length === 0) throw new Error("GraphQL subscription query must contain an operation.");
  let selected: OperationDefinitionNode | undefined;
  if (operationName) {
    const matches = operations.filter((operation) => operation.name?.value === operationName);
    if (matches.length !== 1) {
      throw new Error(`GraphQL subscription operation "${operationName}" was not found exactly once in the query.`);
    }
    selected = matches[0];
  } else {
    if (operations.length > 1) {
      throw new Error("GraphQL subscription query defines multiple operations; set operationName.");
    }
    selected = operations[0];
  }
  if (selected!.operation !== "subscription") {
    throw new Error(`GraphQL subscription query must be a subscription operation (not ${selected!.operation}).`);
  }
  const allowPrivate = options.allowPrivate === true;
  await assertSafeHttpUrl(url, allowPrivate);
  const maxEvents = Math.max(1, Math.min(100, Math.floor(options.maxEvents ?? 1)));
  const maxEventBytes = Math.max(1024, Math.floor(options.maxEventBytes ?? 1024 * 1024));
  const timeoutMs = readPositiveNumber(options.timeoutMs, 5000, 120_000);
  const headers = new Headers();
  if (options.headers && typeof options.headers === "object" && !Array.isArray(options.headers)) {
    for (const [key, value] of Object.entries(options.headers)) {
      if (key.toLowerCase() === "content-type" || key.toLowerCase() === "content-length") continue;
      const resolved = resolveEnvReference(value);
      if (resolved) headers.set(key, resolved);
    }
  }
  headers.set("content-type", "application/json");
  headers.set("accept", "text/event-stream");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchWithAuthProfile(
      url,
      {
        method: "POST",
        headers,
        body: JSON.stringify(graphQLSubscriptionPayload({ query, ...(operationName ? { operationName } : {}) }, options.variables ?? {})),
        signal: controller.signal,
      },
      options.auth,
      {
        fetchImpl: options.fetchImpl ?? fetch,
        timeoutMs,
        allowPrivate,
        signal: controller.signal,
        assertSafeUrl: assertSafeHttpUrl,
        ...(options.oauth2Tokens ? { oauth2Tokens: options.oauth2Tokens } : {}),
        ...(options.connectionKey ? { connectionKey: options.connectionKey } : {}),
        ...(options.now ? { now: options.now } : {}),
      },
    );
    if (response.status >= 300 && response.status < 400) {
      throw new Error("GraphQL subscription request returned a redirect, which is not followed for safety.");
    }
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`GraphQL subscription failed (${response.status}): ${text.slice(0, 240)}`);
    }
    if (!response.body) throw new Error("GraphQL subscription response did not include an event stream.");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const collected: GraphQLSubscriptionEvent[] = [];
    let buffer = "";
    const consume = (block: string): boolean => {
      for (const event of parseGraphQLSubscriptionSse(block)) {
        if (event.event === "complete") return true;
        if (event.errors && event.errors.length > 0) {
          const messages = (event.errors as unknown[]).slice(0, 3).map((entry) => {
            if (entry && typeof entry === "object" && !Array.isArray(entry)) {
              const message = (entry as Record<string, unknown>).message;
              if (typeof message === "string" && message.trim()) return message.trim();
            }
            return "Unknown GraphQL error";
          });
          throw new Error(`GraphQL subscription returned errors: ${messages.join("; ").slice(0, 300)}`);
        }
        if (event.data !== undefined) collected.push(event);
        if (collected.length >= maxEvents) return true;
      }
      return false;
    };
    let done = false;
    while (!done) {
      const result = await reader.read();
      if (result.done) {
        if (buffer.trim()) consume(buffer);
        break;
      }
      buffer += decoder.decode(result.value, { stream: true }).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      if (Buffer.byteLength(buffer, "utf8") > maxEventBytes) {
        throw new Error("GraphQL subscription event exceeded the maximum allowed size.");
      }
      let separator = buffer.indexOf("\n\n");
      while (separator >= 0 && !done) {
        const block = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        if (block.trim()) done = consume(block);
        separator = buffer.indexOf("\n\n");
      }
    }
    await reader.cancel().catch(() => undefined);
    return collected;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`GraphQL subscription timed out after ${timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchODataLookupRows(
  initialUrl: URL,
  headers: Headers,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  allowPrivate: boolean,
  auth: unknown,
  oauth2: OAuth2RuntimeContext,
  odata: ODataConfig,
): Promise<unknown[]> {
  const baseOrigin = initialUrl.origin;
  const maxPages =
    odata.followNextLink === true ? Math.max(1, Math.min(50, Math.floor(odata.maxPages ?? 5))) : 1;
  let url = initialUrl;
  const rows: unknown[] = [];
  for (let page = 0; page < maxPages; page += 1) {
    const data = await fetchJsonWithLimit(
      url,
      { method: "GET", headers },
      timeoutMs,
      fetchImpl,
      undefined,
      auth,
      allowPrivate,
      oauth2,
    );
    rows.push(...extractODataRows(data, odata.responsePath));
    if (page === maxPages - 1) break;
    const nextLink = extractODataNextLink(data);
    if (!nextLink) break;
    let nextUrl: URL;
    try {
      nextUrl = new URL(nextLink, url);
    } catch {
      throw new Error("OData @odata.nextLink is not a valid URL.");
    }
    if (!["http:", "https:"].includes(nextUrl.protocol)) {
      throw new Error("OData @odata.nextLink must use http or https.");
    }
    if (nextUrl.origin !== baseOrigin) {
      throw new Error("OData @odata.nextLink must stay on the same origin as the lookup URL.");
    }
    await assertSafeHttpUrl(nextUrl, allowPrivate);
    url = nextUrl;
  }
  return rows;
}

export async function executeLookupSource(
  source: LookupSourceRecord,
  request: {
    lookup?: Partial<FormLookup>;
    inputs?: Record<string, unknown>;
    query?: Record<string, unknown>;
  },
  deps: LookupSourceRuntimeDeps,
): Promise<FormChoice[]> {
  const config = source.config;
  const lookup = request.lookup ?? {};
  const inputs = request.inputs ?? {};
  const query = request.query ?? {};
  const limit = Math.min(
    5000,
    Math.max(1, Math.floor(Number(lookup.limit ?? config.maxRows ?? 500) || 500)),
  );
  if (source.type === "static") {
    return normalizeChoices(config.rows ?? config.choices ?? [], "label", "value", limit);
  }
  if (source.type === "sqlite") {
    const sql = assertReadOnlyQuery(typeof config.query === "string" ? config.query : "");
    const placeholders = new Set<string>();
    for (const match of sql.matchAll(/[:@$]([A-Za-z_][A-Za-z0-9_]*)/g)) placeholders.add(match[1]!);
    const params: Record<string, unknown> = {};
    for (const key of placeholders) {
      const value = inputs[key] ?? query[key];
      params[key] = value ?? null;
    }
    let rows: unknown[];
    try {
      rows = (deps.db as MinimalDb).prepare(sql).all(params) as unknown[];
    } catch (error) {
      throw new Error(`SQLite lookup query failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const displayField = typeof lookup.displayField === "string" && lookup.displayField ? lookup.displayField : typeof config.displayField === "string" && config.displayField ? config.displayField : "label";
    const valueField = typeof lookup.valueField === "string" && lookup.valueField ? lookup.valueField : typeof config.valueField === "string" && config.valueField ? config.valueField : "value";
    return normalizeChoices(rows, displayField, valueField, limit);
  }
  if (source.type === "http") {
    const baseUrl = typeof config.url === "string" ? config.url.trim() : "";
    if (!baseUrl) throw new Error("HTTP lookup source requires a URL.");
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      throw new Error("HTTP lookup source URL is invalid.");
    }
    if (config.graphql !== undefined && config.odata !== undefined) {
      throw new Error("Lookup source config cannot specify both graphql and odata.");
    }
    if (config.soap !== undefined && (config.graphql !== undefined || config.odata !== undefined)) {
      throw new Error("Lookup source config cannot combine soap with graphql or odata.");
    }
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("HTTP lookup source URL must use http or https.");
    await assertSafeHttpUrl(url, config.allowPrivate === true);
    const headers = new Headers();
    if (config.headers && typeof config.headers === "object" && !Array.isArray(config.headers)) {
      for (const [key, value] of Object.entries(config.headers as Record<string, unknown>)) {
        const resolved = resolveEnvReference(value);
        if (resolved) headers.set(key, resolved);
      }
    }
    let graphqlConfig: GraphQLOperationConfig | undefined;
    let odataConfig: ODataConfig | undefined;
    let soapConfig: SoapConfig | undefined;
    let soapAddressingMessageId: string | undefined;
    let method: string;
    let body: string | undefined;
    if (config.soap !== undefined) {
      const validatedSoap = validateSoapConfig(config.soap, { requireEnvelope: true });
      soapConfig = resolveSoapRequestConfig(validatedSoap, { placeholder: "inputs", requireEnvelope: true }).config;
      method = "POST";
      for (const [name, value] of Object.entries(soapRequestHeaders(soapConfig))) {
        if (!headers.has(name)) headers.set(name, value);
      }
      const soapScope = { ...inputs, ...query, inputs, query };
      const renderedEnvelope = renderSoapEnvelope(soapConfig.envelope ?? "", soapScope);
      const addressedEnvelope = applySoapWsAddressing(renderedEnvelope, soapConfig.wsAddressing, {
        scope: soapScope,
        action: soapConfig.action,
        endpoint: url.toString(),
        ...(soapConfig.soapVersion ? { soapVersion: soapConfig.soapVersion } : {}),
      });
      const requestedSoapMessageId = soapConfig.wsAddressing?.verifyRelatesTo
        ? extractSoapAddressingMessageId(addressedEnvelope)
        : undefined;
      soapAddressingMessageId = requestedSoapMessageId;
      const envelope = applySoapWsSecurity(addressedEnvelope, soapConfig.wsSecurity, {
        scope: soapScope,
        now: deps.now ? deps.now() : Date.now(),
        ...(soapConfig.soapVersion ? { soapVersion: soapConfig.soapVersion } : {}),
      });
      const attachments = resolveSoapAttachments(soapConfig.mtom, soapScope);
      if (attachments.length > 0) {
        const mtom = buildMtomSoapRequest(envelope, attachments, {
          ...(soapConfig.soapVersion ? { soapVersion: soapConfig.soapVersion } : {}),
          ...(soapConfig.action ? { action: soapConfig.action } : {}),
        });
        body = mtom.body;
        headers.set("content-type", mtom.contentType);
        headers.set("accept", "multipart/related, application/xop+xml, application/soap+xml, text/xml");
      } else {
        body = envelope;
      }
    } else if (config.odata !== undefined) {
      odataConfig = validateODataConfig(config.odata);
      method = "GET";
      if (!headers.has("accept")) headers.set("accept", "application/json");
      url = buildODataUrl(url, odataConfig, { inputs, query });
    } else if (config.graphql !== undefined) {
      graphqlConfig = validateGraphQLOperationConfig(config.graphql);
      const graphqlVariables = resolveGraphQLVariables(graphqlConfig, { inputs, query });
      const batchItems = graphqlConfig.batch ?? [];
      const graphqlPayloads: Array<Record<string, unknown>> = [
        graphQLRequestPayload(graphqlConfig, graphqlVariables),
      ];
      for (const item of batchItems) {
        const itemQuery = item.query ?? graphqlConfig.query;
        const itemHash =
          graphqlConfig.persistedQueries?.[graphQLQueryHash(itemQuery)] ??
          (itemQuery === graphqlConfig.query ? graphqlConfig.persistedQueryHash : undefined);
        const itemVariables = item.variables
          ? resolveGraphQLVariables({ ...graphqlConfig, variables: item.variables }, { inputs, query })
          : graphqlVariables;
        graphqlPayloads.push(
          graphQLRequestPayload(
            {
              query: itemQuery,
              ...(item.operationName ? { operationName: item.operationName } : {}),
              ...(itemHash ? { persistedQueryHash: itemHash } : {}),
              ...(itemQuery === graphqlConfig.query && graphqlConfig.persistedQueryOnly
                ? { persistedQueryOnly: true }
                : {}),
            },
            itemVariables,
          ),
        );
      }
      if (graphqlPayloads.length > 1) {
        method = "POST";
        if (!headers.has("content-type")) headers.set("content-type", "application/json");
        if (!headers.has("accept")) headers.set("accept", "application/json");
        body = JSON.stringify(graphqlPayloads);
      } else if (graphqlConfig.method === "GET") {
        method = "GET";
        if (!headers.has("accept")) headers.set("accept", "application/json");
        const payload = graphqlPayloads[0]!;
        for (const [key, value] of Object.entries(payload)) {
          if (value === undefined || value === null) continue;
          url.searchParams.set(key, typeof value === "string" ? value : JSON.stringify(value));
        }
      } else {
        method = "POST";
        if (!headers.has("content-type")) headers.set("content-type", "application/json");
        if (!headers.has("accept")) headers.set("accept", "application/json");
        body = JSON.stringify(graphqlPayloads[0]);
      }
    } else {
      method = typeof config.method === "string" ? config.method.toUpperCase() : "GET";
      const params: Record<string, unknown> = { ...inputs, ...query };
      if (method === "GET" || method === "HEAD") {
        for (const [key, value] of Object.entries(params)) {
          if (value === undefined || value === null || value === "") continue;
          url.searchParams.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
        }
      } else {
        if (!headers.has("content-type")) headers.set("content-type", "application/json");
        body = JSON.stringify(params);
      }
    }
    const timeoutMs = readPositiveNumber(config.timeoutMs, 5000, 60_000);
    const fetchImpl = deps.fetchImpl ?? fetch;
    const ttl = Math.max(0, Number(lookup.cacheSeconds ?? config.cacheSeconds ?? 0) || 0);
    const cacheKey = `${source.id}:${source.updatedAt}:${method}:${url.toString()}:${body ?? ""}:${lookup.displayField ?? ""}:${lookup.valueField ?? ""}:${limit}`;
    const cache = deps.cache;
    if (cache && ttl > 0) {
      const hit = cache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) return hit.choices;
    }
    const oauthContext: OAuth2RuntimeContext = {
      ...(deps.oauth2Tokens ? { oauth2Tokens: deps.oauth2Tokens } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      ...(config.auth !== undefined ? { connectionKey: oauth2ConnectionKey("lookup", source.id, config.auth) } : {}),
    };
    let rows: unknown;
    if (soapConfig) {
      const fetched = await fetchBytesWithLimit(
        url,
        { method, headers, ...(body !== undefined ? { body } : {}) },
        timeoutMs,
        fetchImpl,
        undefined,
        config.auth,
        config.allowPrivate === true,
        oauthContext,
      );
      const contentType = fetched.headers["content-type"] ?? "";
      const xml = contentType.toLowerCase().includes("multipart/related")
        ? parseMtomResponse(contentType, fetched.bytes).envelopeXml
        : fetched.text;
      if (soapConfig.wsSecurity?.verify) {
        verifySoapWsSecuritySignature(xml, soapConfig.wsSecurity.verify);
      }
      if (soapConfig.wsAddressing?.verifyRelatesTo) {
        verifySoapAddressingResponse(xml, soapAddressingMessageId);
      }
      const responseXml = soapConfig.wsSecurity?.decrypt
        ? decryptSoapWsSecurity(xml, soapConfig.wsSecurity.decrypt)
        : xml;
      rows = extractSoapRows(parseSoapResponse(responseXml, "SOAP lookup"), soapConfig.responsePath);
    } else if (odataConfig) {
      rows = await fetchODataLookupRows(
        url,
        headers,
        timeoutMs,
        fetchImpl,
        config.allowPrivate === true,
        config.auth,
        oauthContext,
        odataConfig,
      );
    } else {
      const data = await fetchJsonWithLimit(
        url,
        { method, headers, ...(body !== undefined ? { body } : {}) },
        timeoutMs,
        fetchImpl,
        undefined,
        config.auth,
        config.allowPrivate === true,
        oauthContext,
      );
      rows = graphqlConfig
        ? (() => {
            const batchItems = graphqlConfig.batch ?? [];
            if (batchItems.length > 0) {
              if (!Array.isArray(data)) throw new Error("GraphQL batch response must be a JSON array.");
              const expected = 1 + batchItems.length;
              if (data.length !== expected) {
                throw new Error(`GraphQL batch response expected ${expected} results, got ${data.length}.`);
              }
              const combined: unknown[] = [];
              const configs = [graphqlConfig, ...batchItems];
              for (let index = 0; index < configs.length; index += 1) {
                const item = configs[index]!;
                const payload = data[index];
                assertGraphQLResponse(payload, "GraphQL batch");
                const responsePath = (item.responsePath ?? graphqlConfig.responsePath)?.replace(/^data\./, "");
                const itemRows = readResponseRows(graphQLDataAtPath(payload, responsePath), undefined);
                if (Array.isArray(itemRows)) combined.push(...itemRows);
                else if (itemRows !== undefined) combined.push(itemRows);
              }
              return combined;
            }
            return readResponseRows(graphQLDataAtPath(data), graphqlConfig.responsePath?.replace(/^data\./, ""));
          })()
        : readResponseRows(data, config.responsePath);
    }
    const displayField = typeof lookup.displayField === "string" && lookup.displayField ? lookup.displayField : typeof config.displayField === "string" && config.displayField ? config.displayField : "label";
    const valueField = typeof lookup.valueField === "string" && lookup.valueField ? lookup.valueField : typeof config.valueField === "string" && config.valueField ? config.valueField : "value";
    const choices = normalizeChoices(rows, displayField, valueField, limit);
    if (cache && ttl > 0) {
      if (cache.size > 300) cache.clear();
      cache.set(cacheKey, { choices, expiresAt: Date.now() + ttl * 1000 });
    }
    return choices;
  }
  if (source.type === "ldap") {
    const ldap = validateLdapConfig(config);
    const filter = renderLdapFilter(ldap.filter, { ...inputs, ...query, inputs, query });
    const displayField =
      typeof lookup.displayField === "string" && lookup.displayField ? lookup.displayField : ldap.displayAttribute;
    const valueField =
      typeof lookup.valueField === "string" && lookup.valueField ? lookup.valueField : ldap.valueAttribute;
    const ttl = Math.max(0, Number(lookup.cacheSeconds ?? config.cacheSeconds ?? 0) || 0);
    const cacheKey = `${source.id}:${source.updatedAt}:ldap:${ldap.url}:${ldap.baseDn}:${filter}:${displayField}:${valueField}:${limit}:${JSON.stringify(ldap.paging ?? null)}`;
    const cache = deps.cache;
    if (cache && ttl > 0) {
      const hit = cache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) return hit.choices;
    }
    const factory = deps.ldapClientFactory ?? defaultLdapClientFactory;
    let tlsOptions;
    try {
      tlsOptions = buildLdapTlsOptions(ldap.tls);
    } catch (error) {
      throw new Error(`LDAP lookup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const client = factory({
      url: ldap.url,
      timeout: ldap.timeoutMs,
      connectTimeout: ldap.timeoutMs,
      ...(tlsOptions ? { tlsOptions } : {}),
    });
    let entries: Array<Record<string, unknown>> = [];
    try {
      if (ldap.startTls) {
        if (typeof client.startTLS !== "function") throw new Error("LDAP client does not support startTLS.");
        await client.startTLS(tlsOptions);
      }
      await bindLdapClient(client, ldap);
      const attributes = [...new Set([...(ldap.attributes ?? []), ldap.displayAttribute, ldap.valueAttribute])];
      const searchOptions = {
        scope: ldap.scope,
        filter,
        attributes,
        sizeLimit: limit,
        timeLimit: Math.max(1, Math.ceil(ldap.timeoutMs / 1000)),
      };
      const { controls, sortControl, vlvControl } = buildLdapSearchControls(ldap);
      const assertSortOk = (): void => {
        if (sortControl?.result && sortControl.result.sortResult !== 0) {
          throw new Error(
            `server-side sort failed (result ${sortControl.result.sortResult}${
              sortControl.result.attributeType ? ` for ${sortControl.result.attributeType}` : ""
            }).`,
          );
        }
      };
      if (ldap.paging) {
        if (typeof client.searchPaginated !== "function") {
          throw new Error("LDAP client does not support paged searches.");
        }
        const collected: Array<Record<string, unknown>> = [];
        let pages = 0;
        const pageSize = Math.max(1, Math.min(ldap.paging.pageSize, limit));
        const pagedOptions = {
          ...searchOptions,
          paged: { pageSize },
        };
        const pagesIterable =
          controls.length > 0
            ? client.searchPaginated(ldap.baseDn, pagedOptions, controls)
            : client.searchPaginated(ldap.baseDn, pagedOptions);
        for await (const page of pagesIterable) {
          assertSortOk();
          if (Array.isArray(page.searchEntries)) collected.push(...page.searchEntries);
          pages += 1;
          if (collected.length >= limit || pages >= ldap.paging.maxPages) break;
        }
        assertSortOk();
        entries = collected.slice(0, limit);
      } else {
        const searchResult =
          controls.length > 0
            ? await client.search(ldap.baseDn, searchOptions, controls)
            : await client.search(ldap.baseDn, searchOptions);
        assertSortOk();
        if (ldap.vlv) {
          if (!vlvControl?.result) {
            throw new Error("LDAP VLV response did not include a VLV result control.");
          }
          if (vlvControl.result.virtualListViewResult !== 0) {
            throw new Error(
              `VLV search failed (result ${vlvControl.result.virtualListViewResult}).`,
            );
          }
        }
        entries = Array.isArray(searchResult.searchEntries) ? searchResult.searchEntries : [];
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("LDAP lookup failed:")) throw error;
      throw new Error(`LDAP lookup failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      try {
        await client.unbind();
      } catch {
        // Preserve the original lookup failure, if any.
      }
    }
    const rows = ldapEntriesToRows(entries, ldap.displayAttribute, ldap.valueAttribute, displayField, valueField);
    const choices = normalizeChoices(rows, displayField, valueField, limit);
    if (cache && ttl > 0) {
      if (cache.size > 300) cache.clear();
      cache.set(cacheKey, { choices, expiresAt: Date.now() + ttl * 1000 });
    }
    return choices;
  }
  throw new Error(`Unsupported lookup source type "${String(source.type)}".`);
}

export function createHostLookupAdapter(deps: {
  resources: HostResourceStore;
  db: unknown;
  fetchImpl?: typeof fetch;
  oauth2Tokens?: OAuth2TokenStoreLike;
  now?: () => number;
  ldapClientFactory?: LdapClientFactory;
}): (request: FormAuthorityLookupContext) => Promise<FormChoice[]> {
  const cache = new Map<string, { expiresAt: number; choices: FormChoice[] }>();
  return async (request) => {
    const source = deps.resources.findLookupSource(request.lookup.source);
    if (!source) {
      throw new Error(
        `No lookup data source is configured for "${request.lookup.source}". Add or map it under Data sources.`,
      );
    }
    if (!source.enabled) throw new Error(`Lookup data source "${source.name}" is disabled.`);
    return executeLookupSource(
      source,
      {
        lookup: request.lookup,
        inputs: request.inputs ?? {},
        query: request.query,
      },
      {
        db: deps.db,
        fetchImpl: deps.fetchImpl,
        cache,
        ...(deps.oauth2Tokens ? { oauth2Tokens: deps.oauth2Tokens } : {}),
        ...(deps.now ? { now: deps.now } : {}),
        ...(deps.ldapClientFactory ? { ldapClientFactory: deps.ldapClientFactory } : {}),
      },
    );
  };
}

/* -------------------------------------------------------------------------- */
/* Action connectors                                                          */
/* -------------------------------------------------------------------------- */

export interface ActionPaymentContext {
  id: string;
  provider: string;
  status: string;
  /** Amount in minor units. */
  amount: number;
  /** Amount in major units (for example 30 for GBP 30.00). */
  amountMajor: number;
  currency: string;
  /** Human-formatted amount such as "GBP 30.00". */
  formattedAmount: string;
  reference: string;
  description?: string;
  formId?: string;
  sessionId?: string;
  fieldKey?: string;
  testMode?: boolean;
}

export interface ActionEventContext {
  id?: string;
  type?: string;
  provider?: string;
  status?: string;
}

export interface ActionDispatchContext {
  payload: FormSubmitPayload;
  definition: FormDefinition;
  session?: { id: string; formId: string; formVersion: string };
  principal?: { id: string };
  payment?: ActionPaymentContext;
  event?: ActionEventContext;
}

export interface ActionRuntimeContext extends FormAuthoritySubmitContext {
  payment?: ActionPaymentContext;
  event?: ActionEventContext;
}

function resolveActionPath(context: ActionDispatchContext, path: string): unknown {
  const values = context.payload.values ?? {};
  if (Object.prototype.hasOwnProperty.call(values, path)) return values[path];
  const root: Record<string, unknown> = {
    ...values,
    reference: context.payload.reference,
    formId: context.payload.formId,
    formName: context.payload.name,
    formTitle: context.payload.title,
    payload: context.payload,
    tokens: context.payload.tokens ?? {},
    ...(context.payment ? { payment: context.payment } : {}),
    ...(context.event ? { event: context.event } : {}),
  };
  if (Object.prototype.hasOwnProperty.call(root, path)) return root[path];
  let current: unknown = root;
  for (const segment of path.split(".")) {
    if (!current || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

export function evaluateActionExpression(expression: string, context: ActionDispatchContext): unknown {
  const source = expression.trim();
  if (!source) return undefined;
  try {
    return evaluateCrownFormula(source, {
      resolve: (path) => resolveActionPath(context, path),
    });
  } catch (error) {
    throw new Error(`Action expression "${expression}" failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function actionConfigMode(
  valueModes: Record<string, "static" | "expression"> | undefined,
  key: string,
  fallback: "static" | "expression" = "static",
): "static" | "expression" {
  const mode = valueModes?.[key];
  return mode === "expression" || mode === "static" ? mode : fallback;
}

function renderText(
  expression: unknown,
  context: ActionDispatchContext,
  fallback = "",
  mode: "static" | "expression" = "static",
): string {
  if (typeof expression !== "string" || expression.trim() === "") return fallback;
  const value = mode === "expression" ? evaluateActionExpression(expression, context) : expression;
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function renderAddressList(
  expression: unknown,
  context: ActionDispatchContext,
  mode: "static" | "expression" = "static",
): string[] {
  if (typeof expression !== "string" || expression.trim() === "") return [];
  const value = mode === "expression" ? evaluateActionExpression(expression, context) : expression;
  const list: string[] = [];
  const add = (item: unknown): void => {
    if (Array.isArray(item)) {
      for (const child of item) add(child);
      return;
    }
    if (item === undefined || item === null) return;
    const text = String(item).trim();
    if (!text) return;
    for (const part of text.split(/[,;]+/)) {
      const trimmed = part.trim();
      if (trimmed) list.push(trimmed);
    }
  };
  add(value);
  return list;
}

function renderPayloadFields(
  fields: unknown,
  context: ActionDispatchContext,
  valueModes: Record<string, "static" | "expression"> | undefined,
  keyPrefix: string,
): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return output;
  for (const [key, expression] of Object.entries(fields as Record<string, unknown>)) {
    const mode = actionConfigMode(valueModes, `${keyPrefix}.${key}`, actionConfigMode(valueModes, key));
    if (typeof expression !== "string" || mode !== "expression") {
      output[key] = expression;
      continue;
    }
    output[key] = evaluateActionExpression(expression, context);
  }
  return output;
}

function renderHeaders(
  connectorHeaders: unknown,
  actionHeaders: unknown,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const source of [connectorHeaders, actionHeaders]) {
    if (!source || typeof source !== "object" || Array.isArray(source)) continue;
    for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
      const resolved = resolveEnvReference(value);
      if (resolved) headers[key] = resolved;
    }
  }
  return headers;
}

function combineUrl(baseUrlRaw: string, pathRaw: unknown): URL {
  const baseUrl = baseUrlRaw.trim();
  if (!baseUrl) throw new Error("Connector base URL is required.");
  if (pathRaw !== undefined && pathRaw !== null && typeof pathRaw !== "string") {
    throw new Error("Action path must be text.");
  }
  const path = typeof pathRaw === "string" ? pathRaw.trim() : "";
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//")) {
    throw new Error("Action path must be relative to the connector base URL.");
  }
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const normalizedPath = path.replace(/^\/+/, "");
  let url: URL;
  try {
    url = new URL(normalizedPath, normalizedBase);
  } catch {
    throw new Error("Connector base URL is invalid.");
  }
  const base = new URL(baseUrl);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Connector URL must use http or https.");
  if (url.origin !== base.origin) throw new Error("Action path must stay on the connector's origin.");
  return url;
}

interface LdapActionCommand {
  connection: LdapConnectionConfig;
  operation: "add" | "modify" | "delete";
  dn: string;
  attributes?: Record<string, string[]>;
  changes?: Array<{ operation: "add" | "replace" | "delete"; attribute: string; values: string[] }>;
}

const LDAP_ACTION_ATTRIBUTE_PATTERN = /^[A-Za-z0-9;_.-]+$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function ldapActionTemplateScope(context: ActionDispatchContext): Record<string, unknown> {
  const values = context.payload.values ?? {};
  return {
    ...values,
    values,
    payload: context.payload,
    reference: context.payload.reference,
    formId: context.payload.formId,
    formName: context.payload.name,
    formTitle: context.payload.title,
    tokens: context.payload.tokens ?? {},
    inputs: values,
    query: values,
  };
}

function renderLdapActionTemplate(value: unknown, context: ActionDispatchContext): string {
  if (value === undefined || value === null) return "";
  const text = typeof value === "string" ? value : typeof value === "object" ? JSON.stringify(value) : String(value);
  const scope = ldapActionTemplateScope(context);
  return text.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_match, reference: string) => {
    const resolved = getPath(scope, reference);
    if (resolved === undefined || resolved === null) return "";
    return typeof resolved === "object" ? JSON.stringify(resolved) : String(resolved);
  });
}

function ldapActionAttributeName(value: unknown): string {
  if (typeof value !== "string" || !LDAP_ACTION_ATTRIBUTE_PATTERN.test(value.trim())) {
    throw new Error("LDAP action attribute names must use only letters, numbers, underscores, semicolons, dots or hyphens.");
  }
  return value.trim();
}

function buildLdapActionCommand(
  connector: ActionConnectorRecord,
  action: FormAction,
  context: ActionDispatchContext,
): LdapActionCommand {
  const connection = validateLdapConnectionConfig(connector.config, "LDAP connector");
  const actionConfig = (action.config ?? {}) as Record<string, unknown>;
  const operation = typeof actionConfig.operation === "string" ? actionConfig.operation.trim().toLowerCase() : "";
  if (operation !== "add" && operation !== "modify" && operation !== "delete") {
    throw new Error('LDAP action config requires operation "add", "modify" or "delete".');
  }
  const dn = renderLdapActionTemplate(actionConfig.dn, context).trim();
  if (!dn) throw new Error("LDAP action config requires a dn template.");
  if (dn.length > 2048 || /[\u0000\r\n]/.test(dn)) throw new Error("LDAP action dn is invalid.");
  if (operation === "delete") return { connection, operation, dn };
  if (operation === "add") {
    if (!isPlainRecord(actionConfig.attributes)) {
      throw new Error("LDAP add actions require an attributes object.");
    }
    const attributes: Record<string, string[]> = {};
    for (const [key, rawValue] of Object.entries(actionConfig.attributes)) {
      const attribute = ldapActionAttributeName(key);
      const rawValues = Array.isArray(rawValue) ? rawValue : [rawValue];
      const values = rawValues
        .map((value) => renderLdapActionTemplate(value, context))
        .filter((value) => value.trim() !== "");
      if (values.length === 0) {
        throw new Error(`LDAP add attribute "${attribute}" requires at least one non-empty value.`);
      }
      attributes[attribute] = values;
    }
    if (Object.keys(attributes).length === 0) {
      throw new Error("LDAP add actions require at least one attribute.");
    }
    return { connection, operation, dn, attributes };
  }
  if (!Array.isArray(actionConfig.changes) || actionConfig.changes.length === 0) {
    throw new Error("LDAP modify actions require a non-empty changes array.");
  }
  const changes = actionConfig.changes.map((rawChange, index) => {
    if (!isPlainRecord(rawChange)) {
      throw new Error(`LDAP modify change ${index + 1} must be an object.`);
    }
    const changeOperation =
      typeof rawChange.operation === "string" ? rawChange.operation.trim().toLowerCase() : "";
    if (changeOperation !== "add" && changeOperation !== "replace" && changeOperation !== "delete") {
      throw new Error(`LDAP modify change ${index + 1} operation must be "add", "replace" or "delete".`);
    }
    const attribute = ldapActionAttributeName(rawChange.attribute);
    const rawValues =
      rawChange.values === undefined ? [] : Array.isArray(rawChange.values) ? rawChange.values : [rawChange.values];
    const values = rawValues
      .map((value) => renderLdapActionTemplate(value, context))
      .filter((value) => value.trim() !== "");
    if (changeOperation !== "delete" && values.length === 0) {
      throw new Error(`LDAP modify change ${index + 1} requires at least one value.`);
    }
    return {
      operation: changeOperation as "add" | "replace" | "delete",
      attribute,
      values,
    };
  });
  return { connection, operation, dn, changes };
}

function describeLdapActionCommand(command: LdapActionCommand): Record<string, unknown> {
  return {
    operation: command.operation,
    url: command.connection.url,
    ...(command.connection.bindDn ? { bindDn: command.connection.bindDn } : {}),
    ...(command.connection.bindPassword !== undefined ? { bindPassword: "***" } : {}),
    ...(command.connection.sasl
      ? { sasl: { mechanism: command.connection.sasl.mechanism, passwordSet: command.connection.sasl.password !== undefined } }
      : {}),
    ...(command.connection.startTls ? { startTls: true } : {}),
    dn: command.dn,
    ...(command.attributes ? { attributes: command.attributes } : {}),
    ...(command.changes ? { changes: command.changes } : {}),
  };
}

function buildConnectorRequest(
  connector: ActionConnectorRecord,
  action: FormAction,
  context: ActionDispatchContext,
): { url: URL; method: string; headers: Record<string, string>; body?: string } {
  const config = connector.config;
  const actionConfig = action.config ?? {};
  const pathValue = renderText(actionConfig.path, context, "", actionConfigMode(action.valueModes, "path"));
  const url = combineUrl(typeof config.baseUrl === "string" ? config.baseUrl : "", pathValue);
  const rawMethod =
    renderText(actionConfig.method, context, "", actionConfigMode(action.valueModes, "method")) ||
    (typeof config.method === "string" ? config.method : "") ||
    "POST";
  const method = rawMethod.trim().toUpperCase();
  if (!/^[A-Z]+$/.test(method)) throw new Error(`Action method "${rawMethod}" is not a valid HTTP method.`);
  const headers = renderHeaders(config.headers, actionConfig.headers);
  const queryFields =
    method === "GET" || method === "HEAD"
      ? renderPayloadFields(
          actionConfig.queryFields ?? actionConfig.payloadFields,
          context,
          action.valueModes,
          actionConfig.queryFields !== undefined ? "queryFields" : "payloadFields",
        )
      : {};
  if (method === "GET" || method === "HEAD") {
    for (const [key, value] of Object.entries(queryFields)) {
      if (value === undefined || value === null || value === "") continue;
      url.searchParams.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
    }
    return { url, method, headers };
  }
  let payload: unknown;
  if (typeof actionConfig.bodyExpression === "string" && actionConfig.bodyExpression.trim() !== "") {
    const bodyMode = actionConfigMode(action.valueModes, "bodyExpression", "expression");
    payload = bodyMode === "expression" ? evaluateActionExpression(actionConfig.bodyExpression, context) : actionConfig.bodyExpression;
  } else if (actionConfig.payloadFields) {
    payload = renderPayloadFields(actionConfig.payloadFields, context, action.valueModes, "payloadFields");
  } else {
    payload = {
      formId: context.payload.formId,
      formVersion: context.session?.formVersion,
      reference: context.payload.reference,
      values: context.payload.values,
    };
  }
  const body = typeof payload === "string" ? payload : JSON.stringify(payload ?? null);
  if (!Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
    headers["content-type"] = "application/json";
  }
  return { url, method, headers, body };
}

function buildGraphQLConnectorRequest(
  connector: ActionConnectorRecord,
  action: FormAction,
  context: ActionDispatchContext,
): { url: URL; method: string; headers: Record<string, string>; body?: string; graphql: GraphQLOperationConfig } {
  const config = connector.config;
  const actionConfig = (action.config ?? {}) as Record<string, unknown>;
  const baseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (!baseUrl) throw new Error("Connector base URL is required.");
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("Connector base URL is invalid.");
  }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Connector base URL must use http or https.");
  const headers = renderHeaders(config.headers, actionConfig.headers);
  const baseGraphql = validateGraphQLOperationConfig(config.graphql);
  const actionQuery =
    typeof actionConfig.query === "string" && actionConfig.query.trim() ? actionConfig.query.trim() : undefined;
  const queryOverridden = Boolean(actionQuery && actionQuery !== baseGraphql.query);
  const operationName =
    typeof actionConfig.operationName === "string" && actionConfig.operationName.trim()
      ? actionConfig.operationName.trim()
      : baseGraphql.operationName;
  const methodOverride =
    typeof actionConfig.method === "string" && actionConfig.method.trim() ? actionConfig.method.trim() : undefined;
  const persistedHashOverride =
    typeof actionConfig.persistedQueryHash === "string" && actionConfig.persistedQueryHash.trim()
      ? actionConfig.persistedQueryHash.trim()
      : undefined;
  const persistedOnlyOverride =
    typeof actionConfig.persistedQueryOnly === "boolean" ? actionConfig.persistedQueryOnly : undefined;
  const batchOverride = actionConfig.batch !== undefined ? actionConfig.batch : baseGraphql.batch;
  const inheritedPersistedHash = queryOverridden ? undefined : baseGraphql.persistedQueryHash;
  const effectiveMethod = methodOverride ?? baseGraphql.method;
  const effectivePersistedOnly = persistedOnlyOverride ?? baseGraphql.persistedQueryOnly;
  const effectivePersistedHash = persistedHashOverride ?? inheritedPersistedHash;
  const operation = validateGraphQLOperationConfig({
    query: actionQuery ?? baseGraphql.query,
    ...(operationName ? { operationName } : {}),
    ...(baseGraphql.schema ? { schema: baseGraphql.schema } : {}),
    ...(baseGraphql.persistedQueries ? { persistedQueries: baseGraphql.persistedQueries } : {}),
    ...(effectivePersistedHash ? { persistedQueryHash: effectivePersistedHash } : {}),
    ...(effectivePersistedOnly ? { persistedQueryOnly: effectivePersistedOnly } : {}),
    ...(effectiveMethod ? { method: effectiveMethod } : {}),
    ...(batchOverride ? { batch: batchOverride } : {}),
  });
  let actionVariables: Record<string, unknown> = {};
  if (actionConfig.variables !== undefined) {
    if (typeof actionConfig.variables !== "object" || actionConfig.variables === null || Array.isArray(actionConfig.variables)) {
      throw new Error("GraphQL action variables must be an object.");
    }
    actionVariables = renderPayloadFields(actionConfig.variables, context, action.valueModes, "variables");
  }
  let variables: Record<string, unknown>;
  if (actionConfig.variables !== undefined || baseGraphql.variables !== undefined) {
    variables = { ...(baseGraphql.variables ?? {}), ...actionVariables };
  } else {
    variables = {
      ...(context.payload.values ?? {}),
      ...(context.payload.reference ? { reference: context.payload.reference } : {}),
      formId: context.payload.formId,
    };
  }
  const payloads: Array<Record<string, unknown>> = [graphQLRequestPayload(operation, variables)];
  for (const item of operation.batch ?? []) {
    const itemQuery = item.query ?? operation.query;
    const itemHash =
      operation.persistedQueries?.[graphQLQueryHash(itemQuery)] ??
      (itemQuery === operation.query ? operation.persistedQueryHash : undefined);
    const itemVariables = renderPayloadFields(item.variables, context, action.valueModes, "variables");
    const finalItemVariables = item.variables
      ? { ...variables, ...itemVariables }
      : variables;
    payloads.push(
      graphQLRequestPayload(
        {
          query: itemQuery,
          ...(item.operationName ? { operationName: item.operationName } : {}),
          ...(itemHash ? { persistedQueryHash: itemHash } : {}),
          ...(itemQuery === operation.query && operation.persistedQueryOnly
            ? { persistedQueryOnly: true }
            : {}),
        },
        finalItemVariables,
      ),
    );
  }
  if (operation.method === "GET") {
    if (!Object.keys(headers).some((key) => key.toLowerCase() === "accept")) {
      headers.accept = "application/json";
    }
    const payload = payloads[0]!;
    for (const [key, value] of Object.entries(payload)) {
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, typeof value === "string" ? value : JSON.stringify(value));
    }
    return { url, method: "GET", headers, graphql: operation };
  }
  if (!Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
    headers["content-type"] = "application/json";
  }
  if (!Object.keys(headers).some((key) => key.toLowerCase() === "accept")) {
    headers.accept = "application/json";
  }
  return {
    url,
    method: "POST",
    headers,
    body: JSON.stringify(payloads.length > 1 ? payloads : payloads[0]),
    graphql: operation,
  };
}

function buildSoapConnectorRequest(
  connector: ActionConnectorRecord,
  action: FormAction,
  context: ActionDispatchContext,
): { url: URL; method: string; headers: Record<string, string>; body: string; soap: SoapConfig } {
  const config = connector.config;
  const actionConfig = (action.config ?? {}) as Record<string, unknown>;
  const baseSoap = validateSoapConfig(config.soap ?? {});
  const actionSoap = actionConfig.soap !== undefined ? validateSoapConfig(actionConfig.soap) : {};
  const mergedSoap = validateSoapConfig({
    ...((actionSoap.envelope ?? baseSoap.envelope) ? { envelope: actionSoap.envelope ?? baseSoap.envelope } : {}),
    ...((actionSoap.action ?? baseSoap.action) ? { action: actionSoap.action ?? baseSoap.action } : {}),
    ...((actionSoap.soapVersion ?? baseSoap.soapVersion)
      ? { soapVersion: actionSoap.soapVersion ?? baseSoap.soapVersion }
      : {}),
    ...((actionSoap.responsePath ?? baseSoap.responsePath)
      ? { responsePath: actionSoap.responsePath ?? baseSoap.responsePath }
      : {}),
    ...((actionSoap.wsdl ?? baseSoap.wsdl) ? { wsdl: actionSoap.wsdl ?? baseSoap.wsdl } : {}),
    ...((actionSoap.operation ?? baseSoap.operation) ? { operation: actionSoap.operation ?? baseSoap.operation } : {}),
    ...(actionSoap.mtom !== undefined
      ? { mtom: actionSoap.mtom }
      : baseSoap.mtom !== undefined
        ? { mtom: baseSoap.mtom }
        : {}),
    ...(actionSoap.wsSecurity !== undefined
      ? { wsSecurity: actionSoap.wsSecurity }
      : baseSoap.wsSecurity !== undefined
        ? { wsSecurity: baseSoap.wsSecurity }
        : {}),
    ...(actionSoap.wsAddressing !== undefined
      ? { wsAddressing: actionSoap.wsAddressing }
      : baseSoap.wsAddressing !== undefined
        ? { wsAddressing: baseSoap.wsAddressing }
        : {}),
  });
  const resolved = resolveSoapRequestConfig(mergedSoap, { placeholder: "payload", requireEnvelope: true });
  const soap = resolved.config;
  if (!soap.envelope) {
    throw new Error(
      "SOAP connector action requires an envelope XML template (set config.soap.envelope or config.soap.wsdl/operation on the connector or action).",
    );
  }
  const baseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (!baseUrl) throw new Error("SOAP connector requires a baseUrl (SOAP endpoint).");
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("Connector base URL is invalid.");
  }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Connector base URL must use http or https.");
  const headers = renderHeaders(config.headers, actionConfig.headers);
  for (const [name, value] of Object.entries(soapRequestHeaders(soap))) {
    if (!Object.keys(headers).some((key) => key.toLowerCase() === name.toLowerCase())) headers[name] = value;
  }
  const values = context.payload.values ?? {};
  const scope: Record<string, unknown> = {
    ...values,
    values,
    payload: context.payload,
    reference: context.payload.reference,
    formId: context.payload.formId,
    formName: context.payload.name,
    formTitle: context.payload.title,
    tokens: context.payload.tokens ?? {},
    inputs: values,
    query: values,
  };
  const renderedEnvelope = renderSoapEnvelope(soap.envelope, scope);
  const addressedEnvelope = applySoapWsAddressing(renderedEnvelope, soap.wsAddressing, {
    scope,
    action: soap.action,
    endpoint: url.toString(),
    ...(soap.soapVersion ? { soapVersion: soap.soapVersion } : {}),
  });
  const envelope = applySoapWsSecurity(addressedEnvelope, soap.wsSecurity, {
    scope,
    ...(soap.soapVersion ? { soapVersion: soap.soapVersion } : {}),
  });
  const attachments = resolveSoapAttachments(soap.mtom, scope);
  if (attachments.length > 0) {
    const mtom = buildMtomSoapRequest(envelope, attachments, {
      ...(soap.soapVersion ? { soapVersion: soap.soapVersion } : {}),
      ...(soap.action ? { action: soap.action } : {}),
    });
    const mtomHeaders: Record<string, string> = { ...headers };
    for (const key of Object.keys(mtomHeaders)) {
      if (key.toLowerCase() === "content-type" || key.toLowerCase() === "accept") delete mtomHeaders[key];
    }
    mtomHeaders["content-type"] = mtom.contentType;
    mtomHeaders.accept = "multipart/related, application/xop+xml, application/soap+xml, text/xml";
    return { url, method: "POST", headers: mtomHeaders, body: mtom.body, soap };
  }
  return { url, method: "POST", headers, body: envelope, soap };
}

interface ODataConnectorRequest {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body?: string;
  odata: { batch: boolean };
}

function headerKey(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase();
  return Object.keys(headers).find((key) => key.toLowerCase() === target);
}

function buildODataConnectorRequest(
  connector: ActionConnectorRecord,
  action: FormAction,
  context: ActionDispatchContext,
): ODataConnectorRequest {
  const config = connector.config;
  const actionConfig = (action.config ?? {}) as Record<string, unknown>;
  const baseOData = config.odata !== undefined ? validateODataConfig(config.odata, { allowWrite: true }) : {};
  const actionOData =
    actionConfig.odata !== undefined ? validateODataConfig(actionConfig.odata, { allowWrite: true }) : {};
  const odata: ODataConfig = { ...baseOData, ...actionOData };
  const entitySet = odata.entitySet;
  if (!entitySet) {
    throw new Error("OData connector requires odata.entitySet on the connector or action.");
  }
  const baseUrlRaw = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (!baseUrlRaw) throw new Error("OData connector requires a baseUrl (service root).");
  let baseUrl: URL;
  try {
    baseUrl = new URL(baseUrlRaw);
  } catch {
    throw new Error("Connector base URL is invalid.");
  }
  if (!["http:", "https:"].includes(baseUrl.protocol)) throw new Error("Connector base URL must use http or https.");
  const suffix = renderText(actionConfig.path, context, "", actionConfigMode(action.valueModes, "path")).trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(suffix) || suffix.startsWith("//")) {
    throw new Error("OData action path must be relative to the OData service root.");
  }
  if (/[\r\n]/.test(suffix) || suffix.split("/").some((segment) => segment === "..")) {
    throw new Error("OData action path must not contain newlines or .. segments.");
  }
  const entityPath = `${entitySet}${suffix}`;
  const encodedPath = encodeURI(entityPath).replace(/#/g, "%23");
  const methodRaw =
    renderText(actionConfig.method, context, "", actionConfigMode(action.valueModes, "method")) ||
    odata.method ||
    "POST";
  const method = methodRaw.trim().toUpperCase() as ODataWriteMethod;
  if (!["POST", "PATCH", "PUT", "DELETE"].includes(method)) {
    throw new Error(`OData action method "${methodRaw}" must be POST, PATCH, PUT or DELETE.`);
  }
  let payload: unknown;
  if (typeof actionConfig.bodyExpression === "string" && actionConfig.bodyExpression.trim() !== "") {
    const bodyMode = actionConfigMode(action.valueModes, "bodyExpression", "expression");
    payload =
      bodyMode === "expression"
        ? evaluateActionExpression(actionConfig.bodyExpression, context)
        : actionConfig.bodyExpression;
  } else if (actionConfig.payloadFields) {
    payload = renderPayloadFields(actionConfig.payloadFields, context, action.valueModes, "payloadFields");
  } else {
    payload = context.payload.values ?? {};
  }
  const body =
    method === "DELETE" || payload === undefined
      ? undefined
      : typeof payload === "string"
        ? payload
        : JSON.stringify(payload ?? null);
  const headers = renderHeaders(config.headers, actionConfig.headers);
  const explicitAcceptKey = headerKey(headers, "accept");
  if (!explicitAcceptKey) headers.accept = "application/json";
  if (body !== undefined && !headerKey(headers, "content-type")) headers["content-type"] = "application/json";
  const effectiveIfMatch = actionOData.ifMatch !== undefined ? actionOData.ifMatch : baseOData.ifMatch;
  if (effectiveIfMatch !== undefined) {
    const existingIfMatchKey = headerKey(headers, "if-match");
    if (effectiveIfMatch === null) {
      if (existingIfMatchKey) delete headers[existingIfMatchKey];
    } else {
      const resolved = renderText(
        effectiveIfMatch,
        context,
        "",
        actionConfigMode(action.valueModes, "odata.ifMatch"),
      ).trim();
      if (!resolved) throw new Error("OData ifMatch expression did not resolve to an entity tag.");
      headers[existingIfMatchKey ?? "If-Match"] = resolved;
    }
  }
  const batchValue = actionOData.batch !== undefined ? actionOData.batch : baseOData.batch;
  const batchEnabled =
    batchValue === true ||
    (typeof batchValue === "object" && batchValue !== null && !Array.isArray(batchValue));
  if (batchEnabled) {
    const batchSettings: ODataBatchSettings =
      typeof batchValue === "object" && batchValue !== null ? batchValue : {};
    const operationHeaders: Record<string, string> = {};
    const operationContentType = headerKey(headers, "content-type");
    if (operationContentType) operationHeaders["Content-Type"] = headers[operationContentType]!;
    const operationIfMatch = headerKey(headers, "if-match");
    if (operationIfMatch) operationHeaders["If-Match"] = headers[operationIfMatch]!;
    const operation: ODataBatchOperation = {
      method,
      url: encodedPath,
      headers: operationHeaders,
      ...(body !== undefined ? { body } : {}),
    };
    const batch = buildODataBatchRequest([operation], { atomic: batchSettings.atomic !== false });
    const serviceRoot = new URL(baseUrl.toString());
    serviceRoot.search = "";
    serviceRoot.hash = "";
    if (!serviceRoot.pathname.endsWith("/")) serviceRoot.pathname = `${serviceRoot.pathname}/`;
    const batchUrl = new URL("$batch", serviceRoot);
    const batchHeaders: Record<string, string> = { ...headers };
    if (operationIfMatch) delete batchHeaders[operationIfMatch];
    const batchContentType = headerKey(batchHeaders, "content-type");
    if (batchContentType) delete batchHeaders[batchContentType];
    batchHeaders["content-type"] = batch.contentType;
    if (!explicitAcceptKey) batchHeaders.accept = "multipart/mixed";
    if (
      batchSettings.continueOnError === true &&
      batchSettings.atomic === false &&
      !headerKey(batchHeaders, "prefer")
    ) {
      batchHeaders.Prefer = "odata.continue-on-error";
    }
    return { url: batchUrl, method: "POST", headers: batchHeaders, body: batch.body, odata: { batch: true } };
  }
  const url = combineUrl(baseUrlRaw, encodedPath);
  return { url, method, headers, ...(body !== undefined ? { body } : {}), odata: { batch: false } };
}

function parseSoapConnectorResponse(
  response: { text: string; headers: Record<string, string>; bytes?: Uint8Array },
  label = "SOAP connector",
  soap?: SoapConfig,
  expectedMessageId?: string,
): ParsedSoapResponse {
  const contentType = response.headers["content-type"] ?? "";
  if (contentType.toLowerCase().includes("multipart/related")) {
    const parsed = parseMtomResponse(contentType, response.bytes ?? response.text);
    if (soap?.wsSecurity?.verify) verifySoapWsSecuritySignature(parsed.envelopeXml, soap.wsSecurity.verify);
    if (soap?.wsAddressing?.verifyRelatesTo) verifySoapAddressingResponse(parsed.envelopeXml, expectedMessageId);
    const envelopeXml = soap?.wsSecurity?.decrypt
      ? decryptSoapWsSecurity(parsed.envelopeXml, soap.wsSecurity.decrypt)
      : parsed.envelopeXml;
    return parseSoapResponse(envelopeXml, label);
  }
  if (soap?.wsSecurity?.verify) verifySoapWsSecuritySignature(response.text, soap.wsSecurity.verify);
  if (soap?.wsAddressing?.verifyRelatesTo) verifySoapAddressingResponse(response.text, expectedMessageId);
  const envelopeXml = soap?.wsSecurity?.decrypt
    ? decryptSoapWsSecurity(response.text, soap.wsSecurity.decrypt)
    : response.text;
  return parseSoapResponse(envelopeXml, label);
}

function parseGraphQLConnectorResponse(response: { text: string; json?: unknown }): unknown {
  let parsed: unknown;
  if (response.json !== undefined) {
    parsed = response.json;
  } else {
    try {
      parsed = JSON.parse(response.text) as unknown;
    } catch {
      throw new Error("GraphQL connector response was not valid JSON.");
    }
  }
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) throw new Error("GraphQL connector batch response was empty.");
    for (const entry of parsed) assertGraphQLResponse(entry, "GraphQL connector");
    return parsed;
  }
  return assertGraphQLResponse(parsed, "GraphQL connector");
}

function emailTextLine(value: unknown): string {
  return String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

/**
 * Built-in receipt/failure/refund email copy for payment-triggered actions when
 * the action does not configure its own subject or body.
 */
export function buildDefaultPaymentEmail(
  action: FormAction,
  context: ActionDispatchContext,
): { subject: string; text: string } | undefined {
  const trigger = action.trigger;
  if (!trigger || !trigger.startsWith("payment.")) return undefined;
  const payment = context.payment;
  const status = emailTextLine(payment?.status ?? trigger.slice("payment.".length));
  const reference = emailTextLine(payment?.reference);
  const amount = emailTextLine(payment?.formattedAmount);
  const provider = emailTextLine(payment?.provider);
  const formTitle = emailTextLine(context.payload.title || context.payload.name || "CrownForms");
  const heading =
    trigger === "payment.paid"
      ? "Payment received"
      : trigger === "payment.refunded"
        ? "Refund processed"
        : trigger === "payment.failed"
          ? "Payment failed"
          : "Payment cancelled";
  const subjectPrefix =
    trigger === "payment.paid"
      ? "Payment receipt"
      : trigger === "payment.refunded"
        ? "Refund confirmation"
        : trigger === "payment.failed"
          ? "Payment failed"
          : "Payment cancelled";
  const intro =
    trigger === "payment.paid"
      ? "Thank you. Your payment has been received."
      : trigger === "payment.refunded"
        ? "Your payment has been refunded."
        : trigger === "payment.failed"
          ? "Your payment could not be completed. No payment was taken."
          : "Your payment was cancelled. No payment was taken.";
  const lines = [heading, "", intro, "", `Form: ${formTitle}`];
  if (reference) {
    lines.push(`${trigger === "payment.refunded" ? "Original payment reference" : "Payment reference"}: ${reference}`);
  }
  if (amount) {
    const amountLabel =
      trigger === "payment.refunded" ? "Amount refunded" : trigger === "payment.paid" ? "Amount paid" : "Amount";
    lines.push(`${amountLabel}: ${amount}`);
  }
  lines.push(`Status: ${status}`);
  if (provider) lines.push(`Provider: ${provider}`);
  if (trigger === "payment.paid") lines.push("", "Keep this email as your receipt.");
  else if (trigger === "payment.refunded") lines.push("", "Keep this email as confirmation of your refund.");
  else lines.push("", "You can return to the form to try again.");
  return {
    subject: reference ? `${subjectPrefix} ${reference}` : subjectPrefix,
    text: lines.join("\n"),
  };
}

function renderEmailMessage(
  connector: ActionConnectorRecord,
  action: FormAction,
  context: ActionDispatchContext,
) {
  const config = connector.config;
  const actionConfig = action.config ?? {};
  const modes = action.valueModes;
  const to = renderAddressList(actionConfig.to, context, actionConfigMode(modes, "to"));
  const cc = renderAddressList(actionConfig.cc, context, actionConfigMode(modes, "cc"));
  const bcc = renderAddressList(actionConfig.bcc, context, actionConfigMode(modes, "bcc"));
  const paymentDefaults = buildDefaultPaymentEmail(action, context);
  const subject =
    renderText(actionConfig.subject, context, "", actionConfigMode(modes, "subject")) ||
    paymentDefaults?.subject ||
    action.title ||
    `Notification from ${context.payload.title || context.payload.name || "CrownForms"}`;
  const bodyValue = actionConfig.body ?? actionConfig.text;
  const bodyKey = actionConfig.body !== undefined ? "body" : "text";
  const text =
    renderText(bodyValue, context, "", actionConfigMode(modes, bodyKey)) || paymentDefaults?.text || "";
  const html = renderText(actionConfig.html, context, "", actionConfigMode(modes, "html"));
  const from =
    renderText(actionConfig.from, context, "", actionConfigMode(modes, "from")) ||
    (typeof config.from === "string" ? config.from : "");
  if (!from) throw new Error(`Email connector "${connector.name}" has no from address.`);
  if (to.length === 0) throw new Error(`Email action "${action.title ?? action.id ?? action.type}" has no recipients.`);
  if (!text && !html) throw new Error(`Email action "${action.title ?? action.id ?? action.type}" has no body.`);
  const host = typeof config.host === "string" ? config.host : "";
  const port = Number(config.port ?? 25);
  return {
    host,
    port,
    secure: config.secure === true,
    starttls: config.starttls === true,
    username: typeof config.username === "string" && config.username ? config.username : undefined,
    password: typeof config.password === "string" && config.password ? resolveEnvReference(config.password) : undefined,
    from,
    to,
    cc,
    bcc,
    replyTo:
      renderText(actionConfig.replyTo, context, "", actionConfigMode(modes, "replyTo")) ||
      (typeof config.replyTo === "string" ? config.replyTo : undefined),
    subject,
    text: text || undefined,
    html: html || undefined,
    timeoutMs: readPositiveNumber(config.timeoutMs, 10_000, 60_000),
  };
}

async function sendConnectorRequest(
  request: { url: URL; method: string; headers: Record<string, string>; body?: string },
  timeoutMs: number,
  fetchImpl: typeof fetch,
  allowPrivate = false,
  auth?: unknown,
  oauth2?: OAuth2RuntimeContext,
): Promise<{ status: number; text: string; json?: unknown; headers: Record<string, string>; bytes: Uint8Array }> {
  await assertSafeHttpUrl(request.url, allowPrivate);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchWithAuthProfile(
      request.url,
      {
        method: request.method,
        headers: request.headers,
        ...(request.body !== undefined ? { body: request.body } : {}),
        redirect: "manual",
        signal: controller.signal,
      },
      auth,
      {
        fetchImpl,
        timeoutMs,
        allowPrivate,
        signal: controller.signal,
        assertSafeUrl: assertSafeHttpUrl,
        ...(oauth2?.oauth2Tokens ? { oauth2Tokens: oauth2.oauth2Tokens } : {}),
        ...(oauth2?.connectionKey ? { connectionKey: oauth2.connectionKey } : {}),
        ...(oauth2?.now ? { now: oauth2.now } : {}),
      },
    );
    if (response.status >= 300 && response.status < 400) {
      throw new Error("Connector request returned a redirect, which is not followed for safety.");
    }
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    if (!response.ok) {
      throw new Error(`Connector request failed (${response.status}): ${text.slice(0, 300)}`);
    }
    let json: unknown;
    try {
      json = text.trim() ? (JSON.parse(text) as unknown) : undefined;
    } catch {
      json = undefined;
    }
    return { status: response.status, text, ...(json !== undefined ? { json } : {}), headers, bytes };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`Connector request timed out after ${timeoutMs}ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function mapSubmitResponse(
  response: unknown,
  responseMapping: unknown,
): FormAuthoritySubmitActionResult {
  const result: FormAuthoritySubmitActionResult = {};
  if (!responseMapping || typeof responseMapping !== "object" || Array.isArray(responseMapping)) return result;
  const tokens: Record<string, unknown> = {};
  const values: Record<string, unknown> = {};
  const confirmation: Record<string, unknown> = {};
  for (const [target, sourcePath] of Object.entries(responseMapping as Record<string, unknown>)) {
    if (typeof sourcePath !== "string" || !sourcePath.trim()) continue;
    const mapped = getPath(response, sourcePath.trim());
    if (mapped === undefined) continue;
    tokens[target] = mapped;
    if (target === "reference") {
      confirmation.reference = String(mapped);
    } else if (target === "message") {
      confirmation.message = String(mapped);
    } else if (target === "redirectUrl" || target === "redirect") {
      confirmation.redirectUrl = String(mapped);
    } else {
      values[target] = mapped;
    }
  }
  if (Object.keys(tokens).length > 0) result.tokens = tokens;
  if (Object.keys(values).length > 0) result.values = values;
  if (Object.keys(confirmation).length > 0) result.confirmation = confirmation;
  return result;
}

function processODataConnectorResponse(
  request: ODataConnectorRequest,
  response: { status: number; text: string; json?: unknown; headers: Record<string, string> },
): { payload?: unknown; etag?: string } {
  if (request.odata.batch) {
    const parts = parseODataBatchResponse(response.headers["content-type"] ?? "", response.text);
    if (parts.length === 0) throw new Error("OData batch response did not contain any response parts.");
    const failed = parts.find((part) => part.status < 200 || part.status >= 300);
    if (failed) {
      let message = failed.text.trim();
      try {
        if (failed.body !== undefined) assertODataResponse(failed.body, "OData batch");
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      throw new Error(`OData batch operation failed (${failed.status}): ${(message || "no response body").slice(0, 300)}`);
    }
    const partPayloads = parts.map((part) => ({
      status: part.status,
      ...(part.statusText ? { statusText: part.statusText } : {}),
      headers: part.headers,
      ...(part.body !== undefined ? { body: part.body } : {}),
      text: part.text,
      ...(part.etag ? { etag: part.etag } : {}),
    }));
    const first = parts[0]!;
    const etag = first.etag ?? extractODataEtag(first.headers, first.body);
    return {
      payload: { parts: partPayloads, body: first.body, ...(etag ? { etag } : {}) },
      ...(etag ? { etag } : {}),
    };
  }
  const payload = response.json !== undefined ? response.json : response.text;
  assertODataResponse(payload, "OData connector");
  const etag = extractODataEtag(response.headers, response.json);
  return { payload, ...(etag ? { etag } : {}) };
}

function addODataEtagToken(
  result: FormAuthoritySubmitActionResult,
  etag: string | undefined,
): FormAuthoritySubmitActionResult {
  if (!etag) return result;
  return { ...result, tokens: { ...(result.tokens ?? {}), etag } };
}

export interface HostActionExecutorOptions {
  resources: HostResourceStore;
  fetchImpl?: typeof fetch;
  /** Existing host onAction hook used as a fallback for actions without a catalogue connector. */
  onAction?: (action: FormAction, context: ActionRuntimeContext) => Promise<void> | void;
  /** Shared OAuth2 token store for authorization-code connector profiles. */
  oauth2Tokens?: OAuth2TokenStoreLike;
  now?: () => number;
  /** Test/proxy seam for LDAP action connectors (defaults to a real ldapts Client). */
  ldapClientFactory?: LdapClientFactory;
}

export function createHostActionExecutor(options: HostActionExecutorOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const resolveConnector = (action: FormAction): ActionConnectorRecord | undefined => {
    const reference = action.connector?.trim() || "";
    if (!reference) return undefined;
    return options.resources.findActionConnector(reference);
  };
  const requireConnector = (action: FormAction): ActionConnectorRecord => {
    const reference = action.connector?.trim() || "";
    if (!reference) {
      throw new Error(
        `Action "${action.title ?? action.id ?? action.type}" has no connector configured. Assign an action connector in the flow editor.`,
      );
    }
    const connector = options.resources.findActionConnector(reference);
    if (!connector) {
      throw new Error(`Action connector "${reference}" is not configured.`);
    }
    if (!connector.enabled) throw new Error(`Action connector "${reference}" is disabled.`);
    return connector;
  };

  const executeLdapAction = async (
    connector: ActionConnectorRecord,
    action: FormAction,
    context: ActionDispatchContext,
  ): Promise<void> => {
    const command = buildLdapActionCommand(connector, action, context);
    let tlsOptions;
    try {
      tlsOptions = buildLdapTlsOptions(command.connection.tls);
    } catch (error) {
      throw new Error(`LDAP action failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const factory = options.ldapClientFactory ?? defaultLdapClientFactory;
    const client = factory({
      url: command.connection.url,
      timeout: command.connection.timeoutMs,
      connectTimeout: command.connection.timeoutMs,
      ...(tlsOptions ? { tlsOptions } : {}),
    });
    try {
      if (command.connection.startTls) {
        if (typeof client.startTLS !== "function") throw new Error("LDAP client does not support startTLS.");
        await client.startTLS(tlsOptions);
      }
      await bindLdapClient(client, command.connection);
      if (command.operation === "add") {
        if (typeof client.add !== "function") throw new Error("LDAP client does not support add operations.");
        await client.add(command.dn, command.attributes ?? {});
      } else if (command.operation === "modify") {
        if (typeof client.modify !== "function") throw new Error("LDAP client does not support modify operations.");
        await client.modify(command.dn, buildLdapModifyChanges(command.changes ?? []));
      } else {
        if (typeof client.del !== "function") throw new Error("LDAP client does not support delete operations.");
        await client.del(command.dn);
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("LDAP action failed:")) throw error;
      throw new Error(`LDAP action failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      try {
        await client.unbind();
      } catch {
        // Preserve the original action failure, if any.
      }
    }
  };

  const executeActionWithConnector = async (action: FormAction, context: ActionDispatchContext): Promise<FormAuthoritySubmitActionResult> => {
    const connector = requireConnector(action);
    if (connector.type === "ldap") {
      await executeLdapAction(connector, action, context);
      return {};
    }
    if (connector.type === "email") {
      const message = renderEmailMessage(connector, action, context);
      await sendSmtpMessage(message);
      return {};
    }
    if (connector.type === "http") {
      const actionConfigRecord = (action.config ?? {}) as Record<string, unknown>;
      const isSoap = connector.config.soap !== undefined;
      const isGraphQL = !isSoap && connector.config.graphql !== undefined;
      const isOData =
        !isSoap &&
        !isGraphQL &&
        (connector.config.odata !== undefined || actionConfigRecord.odata !== undefined);
      const request = isSoap
        ? buildSoapConnectorRequest(connector, action, context)
        : isGraphQL
          ? buildGraphQLConnectorRequest(connector, action, context)
          : isOData
            ? buildODataConnectorRequest(connector, action, context)
            : buildConnectorRequest(connector, action, context);
      const timeoutMs = readPositiveNumber(connector.config.timeoutMs, 10_000, 60_000);
      const auth = actionConfigRecord.auth ?? connector.config.auth;
      const response = await sendConnectorRequest(
        request,
        timeoutMs,
        fetchImpl,
        connector.config.allowPrivate === true,
        auth,
        {
          ...(options.oauth2Tokens ? { oauth2Tokens: options.oauth2Tokens } : {}),
          ...(options.now ? { now: options.now } : {}),
          ...(auth !== undefined ? { connectionKey: oauth2ConnectionKey("connector", connector.id, auth) } : {}),
        },
      );
      const soapRequestConfig = isSoap && "soap" in request ? (request as { soap: SoapConfig }).soap : undefined;
      const soapMessageIdForResponse = soapRequestConfig?.wsAddressing?.verifyRelatesTo
        ? extractSoapAddressingMessageId(request.body ?? "")
        : undefined;
      if (isSoap) parseSoapConnectorResponse(response, "SOAP connector", soapRequestConfig, soapMessageIdForResponse);
      else if (isGraphQL) parseGraphQLConnectorResponse(response);
      else if (isOData) processODataConnectorResponse(request as ODataConnectorRequest, response);
      return {};
    }
    if (connector.type === "submit") {
      const actionConfigRecord = (action.config ?? {}) as Record<string, unknown>;
      const isSoap = connector.config.soap !== undefined;
      const isGraphQL = !isSoap && connector.config.graphql !== undefined;
      const isOData =
        !isSoap &&
        !isGraphQL &&
        (connector.config.odata !== undefined || actionConfigRecord.odata !== undefined);
      let request: { url: URL; method: string; headers: Record<string, string>; body?: string };
      let soapResponsePath: string | undefined;
      let soapConfigForResponse: SoapConfig | undefined;
      let soapMessageIdForResponse: string | undefined;
      let odataRequest: ODataConnectorRequest | undefined;
      if (isSoap) {
        const soapRequest = buildSoapConnectorRequest(connector, action, context);
        request = soapRequest;
        soapResponsePath = soapRequest.soap.responsePath;
        soapConfigForResponse = soapRequest.soap;
        if (soapRequest.soap.wsAddressing?.verifyRelatesTo) {
          soapMessageIdForResponse = extractSoapAddressingMessageId(soapRequest.body);
        }
      } else if (isGraphQL) {
        request = buildGraphQLConnectorRequest(connector, action, context);
      } else if (isOData) {
        odataRequest = buildODataConnectorRequest(connector, action, context);
        request = odataRequest;
      } else {
        request = buildConnectorRequest(connector, action, context);
      }
      const timeoutMs = readPositiveNumber(connector.config.timeoutMs, 15_000, 120_000);
      const auth = actionConfigRecord.auth ?? connector.config.auth;
      const response = await sendConnectorRequest(
        request,
        timeoutMs,
        fetchImpl,
        connector.config.allowPrivate === true,
        auth,
        {
          ...(options.oauth2Tokens ? { oauth2Tokens: options.oauth2Tokens } : {}),
          ...(options.now ? { now: options.now } : {}),
          ...(auth !== undefined ? { connectionKey: oauth2ConnectionKey("connector", connector.id, auth) } : {}),
        },
      );
      if (isSoap) {
        const payload = extractSoapActionResponse(
          parseSoapConnectorResponse(response, "SOAP connector", soapConfigForResponse, soapMessageIdForResponse),
          soapResponsePath,
        );
        return mapSubmitResponse(payload, (action.config ?? {}).responseMapping);
      }
      if (isGraphQL) {
        const payload = parseGraphQLConnectorResponse(response);
        return mapSubmitResponse(payload, actionConfigRecord.responseMapping);
      }
      if (isOData && odataRequest) {
        const handled = processODataConnectorResponse(odataRequest, response);
        const mapped = mapSubmitResponse(handled.payload, actionConfigRecord.responseMapping);
        return addODataEtagToken(mapped, handled.etag);
      }
      return mapSubmitResponse(response.json ?? response.text, actionConfigRecord.responseMapping);
    }
    throw new Error(`Unsupported action connector type "${String(connector.type)}".`);
  };

  const executeAction = async (action: FormAction, context: ActionRuntimeContext): Promise<void> => {
    if (action.connector) {
      const connector = resolveConnector(action);
      if (connector?.type === "submit") {
        throw new Error(`Submit connector "${connector.id}" must run during submission (set phase to "submit").`);
      }
      await executeActionWithConnector(action, context);
      return;
    }
    if (["message", "redirect", "save", "setValue"].includes(action.type)) return;
    if (options.onAction) {
      await options.onAction(action, context);
      return;
    }
    throw new Error(
      `No action handler is configured for action "${action.title ?? action.id ?? action.type}" (${action.type}). Assign an action connector or configure onAction.`,
    );
  };

  const executeSubmitActions = async (
    actions: FormAction[],
    context: FormAuthoritySubmitContext,
  ): Promise<FormAuthoritySubmitActionResult> => {
    const combined: FormAuthoritySubmitActionResult = {
      tokens: {},
      values: {},
      confirmation: {},
    };
    for (const action of actions) {
      try {
        let result: FormAuthoritySubmitActionResult;
        if (action.connector) {
          const connector = requireConnector(action);
          if (connector.type !== "submit" && connector.type !== "ldap") {
            throw new Error(`Connector "${connector.id}" is not a submit connector.`);
          }
          result = await executeActionWithConnector(action, context);
        } else if (options.onAction) {
          await options.onAction(action, context);
          result = {};
        } else {
          throw new Error(`Submit action "${action.title ?? action.id ?? action.type}" has no connector configured.`);
        }
        if (result.tokens) combined.tokens = { ...(combined.tokens ?? {}), ...result.tokens };
        if (result.values) combined.values = { ...(combined.values ?? {}), ...result.values };
        if (result.confirmation) combined.confirmation = { ...(combined.confirmation ?? {}), ...result.confirmation };
      } catch (error) {
        if ((action.config ?? {}).onError === "continue") continue;
        const message = error instanceof Error ? error.message : String(error);
        throw new FormAuthorityError(502, "submit_action_failed", message);
      }
    }
    return combined;
  };

  const previewAction = (
    connector: ActionConnectorRecord,
    action: FormAction,
    sample: {
      values?: Record<string, unknown>;
      reference?: string;
      definition?: FormDefinition;
      payment?: ActionPaymentContext;
      event?: ActionEventContext;
    },
  ): Record<string, unknown> => {
    const definition: FormDefinition =
      sample.definition ??
      ({
        format: "crownforms/form",
        version: "1.0",
        id: "preview",
        name: "preview",
        title: "Preview",
        sections: [],
      } as FormDefinition);
    const paymentTrigger = action.trigger?.startsWith("payment.") ? action.trigger : undefined;
    const samplePayment: ActionPaymentContext | undefined =
      sample.payment ??
      (paymentTrigger
        ? {
            id: "PREVIEW-PAYMENT",
            provider: "sandbox",
            status: paymentTrigger.slice("payment.".length),
            amount: 2500,
            amountMajor: 25,
            currency: "GBP",
            formattedAmount: "GBP 25.00",
            reference: sample.reference ?? "PREVIEW-REF",
            formId: definition.id,
          }
        : undefined);
    const sampleEvent: ActionEventContext | undefined =
      sample.event ??
      (paymentTrigger
        ? {
            id: "PREVIEW-EVENT",
            type: `preview.${paymentTrigger}`,
            provider: samplePayment?.provider ?? "sandbox",
            status: samplePayment?.status,
          }
        : undefined);
    const context: ActionDispatchContext = {
      definition,
      payload: {
        formId: definition.id,
        name: definition.name,
        title: definition.title ?? definition.name,
        values: sample.values ?? {},
        tokens: {},
        valid: true,
        submittedAt: new Date().toISOString(),
        reference: sample.reference ?? "PREVIEW-REF",
      },
      ...(samplePayment ? { payment: samplePayment } : {}),
      ...(sampleEvent ? { event: sampleEvent } : {}),
    };
    if (connector.type === "email") {
      const message = renderEmailMessage(connector, action, context);
      return {
        connector: { id: connector.id, name: connector.name, type: connector.type },
        preview: {
          from: message.from,
          to: message.to,
          cc: message.cc,
          bcc: message.bcc,
          replyTo: message.replyTo,
          subject: message.subject,
          text: message.text,
          html: message.html,
        },
      };
    }
    if (connector.type === "ldap") {
      return {
        connector: { id: connector.id, name: connector.name, type: connector.type },
        preview: describeLdapActionCommand(buildLdapActionCommand(connector, action, context)),
      };
    }
    const previewActionConfig = (action.config ?? {}) as Record<string, unknown>;
    const previewIsOData =
      connector.config.odata !== undefined || previewActionConfig.odata !== undefined;
    const request =
      connector.config.soap !== undefined
        ? buildSoapConnectorRequest(connector, action, context)
        : connector.config.graphql !== undefined
          ? buildGraphQLConnectorRequest(connector, action, context)
          : previewIsOData
            ? buildODataConnectorRequest(connector, action, context)
            : buildConnectorRequest(connector, action, context);
    const isSoapPreview = connector.config.soap !== undefined;
    const auth = previewActionConfig.auth ?? connector.config.auth;
    const safeAuth = redactAuthProfile(auth);
    const headers: Record<string, string> = {};
    for (const key of Object.keys(request.headers)) {
      headers[key] = /authorization|token|secret|password|key/i.test(key) ? "***" : request.headers[key]!;
    }
    const previewBody = request.body !== undefined ? (isSoapPreview ? redactSoapPreviewBody(request.body) : request.body) : undefined;
    return {
      connector: { id: connector.id, name: connector.name, type: connector.type },
      preview: {
        method: request.method,
        url: request.url.toString(),
        ...(safeAuth !== undefined ? { auth: describeAuthProfile(safeAuth) } : {}),
        headers,
        ...(previewBody !== undefined
          ? {
              body: (() => {
                try {
                  return JSON.parse(previewBody) as unknown;
                } catch {
                  return previewBody;
                }
              })(),
            }
          : {}),
      },
    };
  };

  return { executeAction, executeSubmitActions, previewAction, executeActionWithConnector };
}

/* -------------------------------------------------------------------------- */
/* Validation / admin helpers                                                 */
/* -------------------------------------------------------------------------- */

export function normalizeResourceId(value: unknown): string {
  const id = typeof value === "string" ? value.trim() : "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id)) {
    throw new Error("Resource IDs must start with a letter or number and use only letters, numbers, dots, hyphens or underscores.");
  }
  return id;
}

export function normalizeAliases(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

export function normalizeConfigObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

export function validateLookupSourceConfig(type: LookupSourceType, config: Record<string, unknown>): void {
  if (type === "static") {
    if (!Array.isArray(config.rows)) throw new Error("Static lookup sources require a rows array.");
    return;
  }
  if (type === "sqlite") {
    assertReadOnlyQuery(typeof config.query === "string" ? config.query : "");
    return;
  }
  if (type === "ldap") {
    validateLdapConfig(config);
    return;
  }
  if (type === "http") {
    const raw = typeof config.url === "string" ? config.url.trim() : "";
    if (!raw) throw new Error("HTTP lookup sources require a URL.");
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error("HTTP lookup source URL is invalid.");
    }
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("HTTP lookup source URL must use http or https.");
    validateAuthProfileConfig(config.auth);
    if (config.graphql !== undefined && config.odata !== undefined) {
      throw new Error("HTTP lookup source config cannot specify both graphql and odata.");
    }
    if (config.graphql !== undefined) {
      if (config.graphql !== undefined && config.odata !== undefined) {
        throw new Error("HTTP lookup source config cannot specify both graphql and odata.");
      }
      validateGraphQLOperationConfig(config.graphql);
    }
    if (config.soap !== undefined && (config.graphql !== undefined || config.odata !== undefined)) {
      throw new Error("HTTP lookup source config cannot combine soap with graphql or odata.");
    }
    if (config.odata !== undefined) validateODataConfig(config.odata);
    if (config.soap !== undefined) validateSoapConfig(config.soap, { requireEnvelope: true });
    return;
  }
  throw new Error(`Unsupported lookup source type "${String(type)}".`);
}

export function validateActionConnectorConfig(type: ActionConnectorType, config: Record<string, unknown>): void {
  if (type === "ldap") {
    validateLdapConnectionConfig(config, "LDAP connector");
    return;
  }
  if (type === "email") {
    if (typeof config.host !== "string" || !config.host.trim()) throw new Error("Email connectors require an SMTP host.");
    if (typeof config.from !== "string" || !config.from.trim()) throw new Error("Email connectors require a from address.");
    return;
  }
  if (type === "http" || type === "submit") {
    const raw = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
    if (!raw) throw new Error(`${type === "submit" ? "Submit" : "HTTP"} connectors require a base URL.`);
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error("Connector base URL is invalid.");
    }
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("Connector base URL must use http or https.");
    validateAuthProfileConfig(config.auth);
    if (config.odata !== undefined) {
      validateODataConfig(config.odata, { allowWrite: true });
    }
    if (config.soap !== undefined && config.graphql !== undefined) {
      throw new Error("Action connector config cannot combine soap and graphql.");
    }
    if (config.soap !== undefined && config.odata !== undefined) {
      throw new Error("Action connector config cannot combine soap and odata.");
    }
    if (config.graphql !== undefined && config.odata !== undefined) {
      throw new Error("Action connector config cannot combine graphql and odata.");
    }
    if (config.soap !== undefined) validateSoapConfig(config.soap);
    if (config.graphql !== undefined) validateGraphQLOperationConfig(config.graphql);
    return;
  }
  throw new Error(`Unsupported action connector type "${String(type)}".`);
}
