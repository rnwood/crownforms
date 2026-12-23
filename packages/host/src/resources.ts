import net from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import { evaluateCrownFormula, type FormAction, type FormChoice, type FormDefinition, type FormLookup, type FormSubmitPayload } from "@crownforms/core";
import {
  FormAuthorityError,
  type FormAuthorityLookupContext,
  type FormAuthoritySubmitActionResult,
  type FormAuthoritySubmitContext,
} from "@crownforms/server";
import { sendSmtpMessage } from "./smtp";

export type LookupSourceType = "static" | "sqlite" | "http";
export type ActionConnectorType = "email" | "http" | "submit";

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

async function fetchJsonWithLimit(
  url: URL,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  maxBytes = 2 * 1024 * 1024,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { ...init, redirect: "manual", signal: controller.signal });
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
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("HTTP lookup source URL must use http or https.");
    await assertSafeHttpUrl(url, config.allowPrivate === true);
    const method = typeof config.method === "string" ? config.method.toUpperCase() : "GET";
    const params: Record<string, unknown> = { ...inputs, ...query };
    const headers = new Headers();
    if (config.headers && typeof config.headers === "object" && !Array.isArray(config.headers)) {
      for (const [key, value] of Object.entries(config.headers as Record<string, unknown>)) {
        const resolved = resolveEnvReference(value);
        if (resolved) headers.set(key, resolved);
      }
    }
    let body: string | undefined;
    if (method === "GET" || method === "HEAD") {
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null || value === "") continue;
        url.searchParams.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
      }
    } else {
      if (!headers.has("content-type")) headers.set("content-type", "application/json");
      body = JSON.stringify(params);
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
    const data = await fetchJsonWithLimit(url, { method, headers, ...(body !== undefined ? { body } : {}) }, timeoutMs, fetchImpl);
    const rows = readResponseRows(data, config.responsePath);
    const displayField = typeof lookup.displayField === "string" && lookup.displayField ? lookup.displayField : typeof config.displayField === "string" && config.displayField ? config.displayField : "label";
    const valueField = typeof lookup.valueField === "string" && lookup.valueField ? lookup.valueField : typeof config.valueField === "string" && config.valueField ? config.valueField : "value";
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
      { db: deps.db, fetchImpl: deps.fetchImpl, cache },
    );
  };
}

/* -------------------------------------------------------------------------- */
/* Action connectors                                                          */
/* -------------------------------------------------------------------------- */

export interface ActionDispatchContext {
  payload: FormSubmitPayload;
  definition: FormDefinition;
  session?: { id: string; formId: string; formVersion: string };
  principal?: { id: string };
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
  const subject =
    renderText(actionConfig.subject, context, "", actionConfigMode(modes, "subject")) ||
    action.title ||
    `Notification from ${context.payload.title || context.payload.name || "CrownForms"}`;
  const bodyValue = actionConfig.body ?? actionConfig.text;
  const bodyKey = actionConfig.body !== undefined ? "body" : "text";
  const text = renderText(bodyValue, context, "", actionConfigMode(modes, bodyKey));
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
): Promise<{ status: number; text: string; json?: unknown }> {
  await assertSafeHttpUrl(request.url, allowPrivate);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(request.url, {
      method: request.method,
      headers: request.headers,
      ...(request.body !== undefined ? { body: request.body } : {}),
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error("Connector request returned a redirect, which is not followed for safety.");
    }
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Connector request failed (${response.status}): ${text.slice(0, 300)}`);
    }
    let json: unknown;
    try {
      json = text.trim() ? (JSON.parse(text) as unknown) : undefined;
    } catch {
      json = undefined;
    }
    return { status: response.status, text, ...(json !== undefined ? { json } : {}) };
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

export interface HostActionExecutorOptions {
  resources: HostResourceStore;
  fetchImpl?: typeof fetch;
  /** Existing host onAction hook used as a fallback for actions without a catalogue connector. */
  onAction?: (action: FormAction, context: FormAuthoritySubmitContext) => Promise<void> | void;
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

  const executeActionWithConnector = async (action: FormAction, context: ActionDispatchContext): Promise<FormAuthoritySubmitActionResult> => {
    const connector = requireConnector(action);
    if (connector.type === "email") {
      const message = renderEmailMessage(connector, action, context);
      await sendSmtpMessage(message);
      return {};
    }
    if (connector.type === "http") {
      const request = buildConnectorRequest(connector, action, context);
      const timeoutMs = readPositiveNumber(connector.config.timeoutMs, 10_000, 60_000);
      await sendConnectorRequest(request, timeoutMs, fetchImpl, connector.config.allowPrivate === true);
      return {};
    }
    if (connector.type === "submit") {
      const request = buildConnectorRequest(connector, action, context);
      const timeoutMs = readPositiveNumber(connector.config.timeoutMs, 15_000, 120_000);
      const response = await sendConnectorRequest(request, timeoutMs, fetchImpl, connector.config.allowPrivate === true);
      return mapSubmitResponse(response.json ?? response.text, (action.config ?? {}).responseMapping);
    }
    throw new Error(`Unsupported action connector type "${String(connector.type)}".`);
  };

  const executeAction = async (action: FormAction, context: FormAuthoritySubmitContext): Promise<void> => {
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
          if (connector.type !== "submit") {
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
    sample: { values?: Record<string, unknown>; reference?: string; definition?: FormDefinition },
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
    const request = buildConnectorRequest(connector, action, context);
    const headers: Record<string, string> = {};
    for (const key of Object.keys(request.headers)) {
      headers[key] = /authorization|token|secret|password|key/i.test(key) ? "***" : request.headers[key]!;
    }
    return {
      connector: { id: connector.id, name: connector.name, type: connector.type },
      preview: {
        method: request.method,
        url: request.url.toString(),
        headers,
        ...(request.body !== undefined
          ? {
              body: (() => {
                try {
                  return JSON.parse(request.body) as unknown;
                } catch {
                  return request.body;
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
    return;
  }
  throw new Error(`Unsupported lookup source type "${String(type)}".`);
}

export function validateActionConnectorConfig(type: ActionConnectorType, config: Record<string, unknown>): void {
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
    return;
  }
  throw new Error(`Unsupported action connector type "${String(type)}".`);
}
