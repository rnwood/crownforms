import fs from "node:fs";
import type tls from "node:tls";
import {
  Attribute,
  Ber,
  BerWriter,
  Change,
  Client,
  Control,
  ServerSideSortingRequestControl,
  type BerReader,
} from "ldapts";

export type LdapScope = "base" | "one" | "sub";

export interface LdapSaslConfig {
  mechanism: string;
  password?: string;
}

export interface LdapSortConfig {
  attribute: string;
  orderingRule?: string;
  reverseOrder?: boolean;
}

export interface LdapVlvConfig {
  beforeCount: number;
  afterCount: number;
  /** 1-based offset target (mutually exclusive with assertionValue). */
  offset?: number;
  contentCount?: number;
  /** Assertion-value target (greaterThanOrEqual, mutually exclusive with offset). */
  assertionValue?: string;
  contextId?: string;
  critical: boolean;
}

export interface LdapPagingConfig {
  pageSize: number;
  maxPages: number;
}

export interface LdapConnectionConfig {
  url: string;
  bindDn?: string;
  bindPassword?: string;
  sasl?: LdapSaslConfig;
  timeoutMs: number;
  startTls?: boolean;
  tls?: LdapTlsConfig;
}

export interface LdapTlsConfig {
  ca?: string;
  caPath?: string;
  cert?: string;
  certPath?: string;
  key?: string;
  keyPath?: string;
  passphrase?: string;
  rejectUnauthorized?: boolean;
  servername?: string;
}

export interface LdapConfig extends LdapConnectionConfig {
  baseDn: string;
  filter: string;
  scope: LdapScope;
  attributes?: string[];
  displayAttribute: string;
  valueAttribute: string;
  paging?: LdapPagingConfig;
  sort?: LdapSortConfig[];
  vlv?: LdapVlvConfig;
}

export interface LdapAttributeChange {
  operation: "add" | "replace" | "delete";
  attribute: string;
  values: string[];
}

export interface LdapClientLike {
  bind(dn: string, password?: string): Promise<void>;
  bindSASL?(mechanism: string, password?: string): Promise<void>;
  search(
    baseDN: string,
    options?: Record<string, unknown>,
    controls?: unknown,
  ): Promise<{ searchEntries?: Array<Record<string, unknown>>; searchReferences?: string[] }>;
  searchPaginated?(
    baseDN: string,
    options?: Record<string, unknown>,
    controls?: unknown,
  ): AsyncIterable<{ searchEntries?: Array<Record<string, unknown>>; searchReferences?: string[] }>;
  add?(dn: string, attributes: Record<string, string[] | string>): Promise<void>;
  modify?(dn: string, changes: Change[]): Promise<void>;
  del?(dn: string): Promise<void>;
  startTLS?(options?: tls.ConnectionOptions): Promise<void>;
  unbind(): Promise<void>;
}

export type LdapClientFactory = (options: {
  url: string;
  timeout?: number;
  connectTimeout?: number;
  tlsOptions?: tls.ConnectionOptions;
}) => LdapClientLike;

export const defaultLdapClientFactory: LdapClientFactory = (options) =>
  new Client(options as ConstructorParameters<typeof Client>[0]) as unknown as LdapClientLike;

const LDAP_ATTRIBUTE_PATTERN = /^[A-Za-z0-9;_.-]+$/;
const LDAP_SCOPES = new Set<LdapScope>(["base", "one", "sub"]);
const LDAP_SASL_MECHANISMS = new Set(["EXTERNAL", "PLAIN", "DIGEST-MD5", "SCRAM-SHA-1"]);
const LDAP_UNSUPPORTED_SASL_MECHANISMS = new Set(["GSSAPI", "KERBEROS", "GSS-SPNEGO"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validateFilterTemplate(filter: string): void {
  const substituted = filter.replace(/\{\{[^{}]+\}\}/g, "x");
  let depth = 0;
  let inQuotes = false;
  for (let index = 0; index < substituted.length; index += 1) {
    const char = substituted[index]!;
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (char === "'") {
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) continue;
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth < 0) throw new Error("LDAP filter has unbalanced parentheses.");
    }
  }
  if (depth !== 0) throw new Error("LDAP filter has unbalanced parentheses.");
  if (inQuotes) throw new Error("LDAP filter has an unterminated quote.");
}

function validateAttributes(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`LDAP ${field} must be an array of attribute names.`);
  const output: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !LDAP_ATTRIBUTE_PATTERN.test(entry.trim())) {
      throw new Error(`LDAP ${field} contains an invalid attribute name.`);
    }
    if (!output.includes(entry.trim())) output.push(entry.trim());
  }
  return output.length > 0 ? output : undefined;
}

function validateAttribute(value: unknown, field: string, fallback: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !LDAP_ATTRIBUTE_PATTERN.test(value.trim())) {
    throw new Error(`LDAP ${field} must be a valid attribute name.`);
  }
  return value.trim();
}

function validateTls(raw: unknown): LdapTlsConfig | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) throw new Error("LDAP tls must be a JSON object.");
  const output: LdapTlsConfig = {};
  for (const key of ["ca", "caPath", "cert", "certPath", "key", "keyPath", "passphrase", "servername"] as const) {
    const value = raw[key];
    if (value !== undefined) {
      if (typeof value !== "string") throw new Error(`LDAP tls.${key} must be a string.`);
      const trimmed = value.trim();
      if (trimmed) output[key] = trimmed;
    }
  }
  if (raw.rejectUnauthorized !== undefined) {
    if (typeof raw.rejectUnauthorized !== "boolean") throw new Error("LDAP tls.rejectUnauthorized must be a boolean.");
    output.rejectUnauthorized = raw.rejectUnauthorized;
  }
  return Object.keys(output).length > 0 ? output : undefined;
}

/** Validate and normalise shared LDAP connection settings (connectors and lookups). */
export function validateLdapConnectionConfig(raw: unknown, label = "LDAP"): LdapConnectionConfig {
  if (!isRecord(raw)) throw new Error(`${label} config must be a JSON object.`);
  const urlRaw = typeof raw.url === "string" ? raw.url.trim() : "";
  if (!urlRaw) throw new Error(`${label} requires a url (ldap:// or ldaps://).`);
  let url: URL;
  try {
    url = new URL(urlRaw);
  } catch {
    throw new Error("LDAP URL is invalid.");
  }
  if (url.protocol !== "ldap:" && url.protocol !== "ldaps:") {
    throw new Error("LDAP URL must use ldap:// or ldaps://.");
  }
  if (url.username || url.password) {
    throw new Error("LDAP URL must not include credentials; use bindDn/bindPassword instead.");
  }
  if (!url.hostname) throw new Error("LDAP URL is missing a hostname.");
  if ((url.pathname && url.pathname !== "/") || url.search || url.hash) {
    throw new Error("LDAP URL must contain only scheme, host and optional port (put search settings in config).");
  }
  if (raw.bindDn !== undefined && typeof raw.bindDn !== "string") throw new Error("LDAP bindDn must be a string.");
  const bindDn = typeof raw.bindDn === "string" && raw.bindDn.trim() ? raw.bindDn.trim() : undefined;
  if (raw.bindPassword !== undefined && typeof raw.bindPassword !== "string") {
    throw new Error("LDAP bindPassword must be a string.");
  }
  const bindPassword = typeof raw.bindPassword === "string" ? raw.bindPassword : undefined;
  let timeoutMs = 5000;
  if (raw.timeoutMs !== undefined) {
    if (typeof raw.timeoutMs !== "number" || !Number.isFinite(raw.timeoutMs) || raw.timeoutMs < 100 || raw.timeoutMs > 60_000) {
      throw new Error("LDAP timeoutMs must be between 100 and 60000.");
    }
    timeoutMs = Math.floor(raw.timeoutMs);
  }
  if (raw.startTls !== undefined && typeof raw.startTls !== "boolean") {
    throw new Error("LDAP startTls must be a boolean.");
  }
  let sasl: LdapSaslConfig | undefined;
  if (raw.sasl !== undefined) {
    if (!isRecord(raw.sasl)) throw new Error("LDAP sasl must be a JSON object.");
    const mechanismRaw = typeof raw.sasl.mechanism === "string" ? raw.sasl.mechanism.trim().toUpperCase() : "";
    if (!mechanismRaw) throw new Error('LDAP sasl requires a mechanism (EXTERNAL, PLAIN, DIGEST-MD5 or SCRAM-SHA-1).');
    if (LDAP_UNSUPPORTED_SASL_MECHANISMS.has(mechanismRaw)) {
      throw new Error(
        `LDAP sasl mechanism "${mechanismRaw}" (Kerberos/GSSAPI) is not supported by the bundled ldapts client; use EXTERNAL, PLAIN, DIGEST-MD5 or SCRAM-SHA-1.`,
      );
    }
    if (!LDAP_SASL_MECHANISMS.has(mechanismRaw)) {
      throw new Error(
        `LDAP sasl mechanism must be one of EXTERNAL, PLAIN, DIGEST-MD5 or SCRAM-SHA-1 (received "${mechanismRaw}").`,
      );
    }
    if (raw.sasl.password !== undefined && typeof raw.sasl.password !== "string") {
      throw new Error("LDAP sasl.password must be a string (literal or env:VAR).");
    }
    const password = typeof raw.sasl.password === "string" ? raw.sasl.password : undefined;
    if (mechanismRaw === "EXTERNAL" && password !== undefined && password.trim() !== "") {
      throw new Error("LDAP sasl EXTERNAL authentication does not take a password.");
    }
    if (mechanismRaw !== "EXTERNAL" && (!password || !password.trim())) {
      throw new Error(`LDAP sasl ${mechanismRaw} authentication requires sasl.password.`);
    }
    if (bindDn || bindPassword !== undefined) {
      throw new Error("LDAP config cannot combine sasl with bindDn/bindPassword.");
    }
    sasl = { mechanism: mechanismRaw, ...(password !== undefined && mechanismRaw !== "EXTERNAL" ? { password } : {}) };
  }
  const startTls = raw.startTls === true;
  if (startTls && url.protocol === "ldaps:") throw new Error("LDAP startTls is only valid with ldap:// URLs.");
  const tls = validateTls(raw.tls);
  if (tls && url.protocol === "ldap:" && !startTls) {
    throw new Error("LDAP tls options require ldaps:// or startTls: true.");
  }
  return {
    url: url.toString(),
    ...(bindDn ? { bindDn } : {}),
    ...(bindPassword !== undefined ? { bindPassword } : {}),
    ...(sasl ? { sasl } : {}),
    timeoutMs,
    ...(startTls ? { startTls: true } : {}),
    ...(tls ? { tls } : {}),
  };
}

/** Validate and normalise an `ldap` lookup source config. */
export function validateLdapConfig(raw: unknown): LdapConfig {
  if (!isRecord(raw)) throw new Error("LDAP lookup config must be a JSON object.");
  const connection = validateLdapConnectionConfig(raw, "LDAP lookup source");
  const baseDn = typeof raw.baseDn === "string" ? raw.baseDn.trim() : "";
  if (!baseDn) throw new Error("LDAP lookup source requires a baseDn.");
  if (baseDn.length > 2048 || /[\u0000\r\n]/.test(baseDn)) throw new Error("LDAP baseDn is invalid.");
  let filter = "(objectClass=*)";
  if (raw.filter !== undefined) {
    if (typeof raw.filter !== "string") throw new Error("LDAP filter must be a string.");
    const trimmed = raw.filter.trim();
    if (!trimmed) throw new Error("LDAP filter must not be empty.");
    validateFilterTemplate(trimmed);
    filter = trimmed;
  }
  let scope: LdapScope = "sub";
  if (raw.scope !== undefined) {
    if (typeof raw.scope !== "string" || !LDAP_SCOPES.has(raw.scope as LdapScope)) {
      throw new Error('LDAP scope must be "base", "one" or "sub".');
    }
    scope = raw.scope as LdapScope;
  }
  const attributes = validateAttributes(raw.attributes, "attributes");
  const displayAttribute = validateAttribute(raw.displayAttribute, "displayAttribute", "cn");
  const valueAttribute = validateAttribute(raw.valueAttribute, "valueAttribute", "uid");
  let paging: LdapPagingConfig | undefined;
  if (raw.paging !== undefined && raw.paging !== false) {
    if (raw.paging === true) {
      paging = { pageSize: 100, maxPages: 10 };
    } else if (isRecord(raw.paging)) {
      const pageSize = raw.paging.pageSize ?? 100;
      const maxPages = raw.paging.maxPages ?? 10;
      if (typeof pageSize !== "number" || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) {
        throw new Error("LDAP paging.pageSize must be an integer between 1 and 1000.");
      }
      if (typeof maxPages !== "number" || !Number.isInteger(maxPages) || maxPages < 1 || maxPages > 50) {
        throw new Error("LDAP paging.maxPages must be an integer between 1 and 50.");
      }
      paging = { pageSize, maxPages };
    } else {
      throw new Error("LDAP paging must be true, false or an object with pageSize and maxPages.");
    }
  }
  let sort: LdapSortConfig[] | undefined;
  if (raw.sort !== undefined) {
    const entries = Array.isArray(raw.sort) ? raw.sort : [raw.sort];
    if (entries.length === 0) throw new Error("LDAP sort must specify at least one attribute.");
    sort = entries.map((entry) => {
      let attribute = "";
      let orderingRule: string | undefined;
      let reverseOrder = false;
      if (typeof entry === "string") {
        attribute = entry.trim();
      } else if (isRecord(entry)) {
        attribute = typeof entry.attribute === "string" ? entry.attribute.trim() : "";
        if (entry.orderingRule !== undefined) {
          if (typeof entry.orderingRule !== "string" || !/^[A-Za-z0-9.;_.-]+$/.test(entry.orderingRule.trim())) {
            throw new Error("LDAP sort.orderingRule must be a valid rule name or OID.");
          }
          orderingRule = entry.orderingRule.trim();
        }
        if (entry.reverseOrder !== undefined) {
          if (typeof entry.reverseOrder !== "boolean") throw new Error("LDAP sort.reverseOrder must be a boolean.");
          reverseOrder = entry.reverseOrder;
        }
      } else {
        throw new Error("LDAP sort entries must be attribute names or objects with attribute/orderingRule/reverseOrder.");
      }
      if (!attribute || !LDAP_ATTRIBUTE_PATTERN.test(attribute)) {
        throw new Error("LDAP sort.attribute must be a valid attribute name.");
      }
      return {
        attribute,
        ...(orderingRule ? { orderingRule } : {}),
        ...(reverseOrder ? { reverseOrder: true } : {}),
      };
    });
  }
  let vlv: LdapVlvConfig | undefined;
  if (raw.vlv !== undefined && raw.vlv !== false) {
    if (!isRecord(raw.vlv)) throw new Error("LDAP vlv must be a JSON object with offset or assertionValue.");
    const validateCount = (name: string, value: unknown, fallback: number): number => {
      const effective = value === undefined ? fallback : value;
      if (typeof effective !== "number" || !Number.isInteger(effective) || effective < 0 || effective > 1000) {
        throw new Error(`LDAP vlv.${name} must be an integer between 0 and 1000.`);
      }
      return effective;
    };
    const beforeCount = validateCount("beforeCount", raw.vlv.beforeCount, 0);
    const afterCount = validateCount("afterCount", raw.vlv.afterCount, 0);
    const hasOffset = raw.vlv.offset !== undefined;
    const hasAssertion = raw.vlv.assertionValue !== undefined;
    if (hasOffset === hasAssertion) {
      throw new Error("LDAP vlv requires exactly one of offset or assertionValue.");
    }
    let offset: number | undefined;
    if (hasOffset) {
      const offsetRaw = raw.vlv.offset;
      if (
        typeof offsetRaw !== "number" ||
        !Number.isInteger(offsetRaw) ||
        offsetRaw < 1 ||
        offsetRaw > 2_147_483_647
      ) {
        throw new Error("LDAP vlv.offset must be a positive integer.");
      }
      offset = offsetRaw;
    }
    let assertionValue: string | undefined;
    if (hasAssertion) {
      const assertionRaw = raw.vlv.assertionValue;
      if (
        typeof assertionRaw !== "string" ||
        !assertionRaw ||
        assertionRaw.length > 1024 ||
        assertionRaw.includes("\u0000")
      ) {
        throw new Error("LDAP vlv.assertionValue must be a non-empty string without NUL characters.");
      }
      assertionValue = assertionRaw;
    }
    let contentCount: number | undefined;
    if (raw.vlv.contentCount !== undefined) {
      const count = raw.vlv.contentCount;
      if (typeof count !== "number" || !Number.isInteger(count) || count < 0 || count > 2_147_483_647) {
        throw new Error("LDAP vlv.contentCount must be a non-negative integer.");
      }
      contentCount = count;
    }
    let contextId: string | undefined;
    if (raw.vlv.contextId !== undefined) {
      if (typeof raw.vlv.contextId !== "string" || raw.vlv.contextId.length > 1024 || raw.vlv.contextId.includes("\u0000")) {
        throw new Error("LDAP vlv.contextId must be a string without NUL characters.");
      }
      contextId = raw.vlv.contextId || undefined;
    }
    if (raw.vlv.critical !== undefined && typeof raw.vlv.critical !== "boolean") {
      throw new Error("LDAP vlv.critical must be a boolean.");
    }
    if (!sort || sort.length === 0) throw new Error("LDAP vlv requires a sort configuration.");
    if (paging) throw new Error("LDAP vlv cannot be combined with paging; use vlv.offset or paging.");
    vlv = {
      beforeCount,
      afterCount,
      ...(offset !== undefined ? { offset } : {}),
      ...(assertionValue !== undefined ? { assertionValue } : {}),
      ...(contentCount !== undefined ? { contentCount } : {}),
      ...(contextId ? { contextId } : {}),
      critical: raw.vlv.critical !== false,
    };
  }
  return {
    ...connection,
    baseDn,
    filter,
    scope,
    ...(attributes ? { attributes } : {}),
    displayAttribute,
    valueAttribute,
    ...(paging ? { paging } : {}),
    ...(sort ? { sort } : {}),
    ...(vlv ? { vlv } : {}),
  };
}

export interface LdapVlvRequestValue {
  beforeCount: number;
  afterCount: number;
  target:
    | { type: "byOffset"; offset: number; contentCount: number }
    | { type: "greaterThanOrEqual"; assertionValue: string };
  contextId?: string;
}

export interface LdapVlvResponseValue {
  targetPosition?: number;
  contentCount?: number;
  virtualListViewResult: number;
  contextId?: string;
}

/**
 * LDAP Virtual List View request control (draft-ietf-ldapext-ldapv3-vlv, OID
 * 2.16.840.1.113730.3.4.9). The response control (2.16.840.1.113730.3.4.10)
 * is parsed back onto `result` on the same instance.
 */
export class LdapVlvRequestControl extends Control {
  static type = "2.16.840.1.113730.3.4.9";
  static responseType = "2.16.840.1.113730.3.4.10";
  value: LdapVlvRequestValue;
  result?: LdapVlvResponseValue;

  constructor(options: { value: LdapVlvRequestValue; critical?: boolean }) {
    super(LdapVlvRequestControl.type, {
      critical: options.critical === true,
      responseType: LdapVlvRequestControl.responseType,
    });
    this.value = options.value;
  }

  override writeControl(writer: BerWriter): void {
    this.result = undefined;
    const controlWriter = new BerWriter();
    controlWriter.startSequence();
    controlWriter.writeInt(this.value.beforeCount);
    controlWriter.writeInt(this.value.afterCount);
    if (this.value.target.type === "byOffset") {
      controlWriter.startSequence(0xa0);
      controlWriter.writeInt(this.value.target.offset);
      controlWriter.writeInt(this.value.target.contentCount);
      controlWriter.endSequence();
    } else {
      controlWriter.writeString(this.value.target.assertionValue, 0x81);
    }
    if (this.value.contextId) controlWriter.writeString(this.value.contextId);
    controlWriter.endSequence();
    writer.writeBuffer(controlWriter.buffer, 0x04);
  }

  override parseControl(reader: BerReader): void {
    if (!reader.readSequence()) return;
    const targetPosition = reader.readInt();
    const contentCount = reader.readInt();
    const virtualListViewResult = reader.readEnumeration() ?? 0;
    let contextId: string | undefined;
    if (reader.remain > 0) {
      const value = reader.readString(Ber.OctetString);
      if (value) contextId = value;
    }
    this.result = {
      ...(targetPosition !== null ? { targetPosition } : {}),
      ...(contentCount !== null ? { contentCount } : {}),
      virtualListViewResult,
      ...(contextId ? { contextId } : {}),
    };
  }
}

/** Build server-side sort and VLV controls for an LDAP lookup search. */
export function buildLdapSearchControls(config: Pick<LdapConfig, "sort" | "vlv">): {
  controls: Control[];
  sortControl?: ServerSideSortingRequestControl;
  vlvControl?: LdapVlvRequestControl;
} {
  const controls: Control[] = [];
  let sortControl: ServerSideSortingRequestControl | undefined;
  if (config.sort && config.sort.length > 0) {
    sortControl = new ServerSideSortingRequestControl({
      value: config.sort.map((entry) => ({
        attributeType: entry.attribute,
        ...(entry.orderingRule ? { orderingRule: entry.orderingRule } : {}),
        ...(entry.reverseOrder !== undefined ? { reverseOrder: entry.reverseOrder } : {}),
      })),
    });
    controls.push(sortControl);
  }
  let vlvControl: LdapVlvRequestControl | undefined;
  if (config.vlv) {
    const { vlv } = config;
    const target =
      vlv.offset !== undefined
        ? ({ type: "byOffset", offset: vlv.offset, contentCount: vlv.contentCount ?? 0 } as const)
        : ({ type: "greaterThanOrEqual", assertionValue: vlv.assertionValue ?? "" } as const);
    vlvControl = new LdapVlvRequestControl({
      critical: vlv.critical,
      value: {
        beforeCount: vlv.beforeCount,
        afterCount: vlv.afterCount,
        target,
        ...(vlv.contextId ? { contextId: vlv.contextId } : {}),
      },
    });
    controls.push(vlvControl);
  }
  return {
    controls,
    ...(sortControl ? { sortControl } : {}),
    ...(vlvControl ? { vlvControl } : {}),
  };
}

/** Bind an LDAP client using simple bind or a configured SASL mechanism (resolving env secrets). */
export async function bindLdapClient(
  client: LdapClientLike,
  connection: Pick<LdapConnectionConfig, "bindDn" | "bindPassword" | "sasl">,
): Promise<void> {
  if (connection.sasl) {
    const { mechanism } = connection.sasl;
    const password = connection.sasl.password !== undefined ? resolveLdapEnvValue(connection.sasl.password, "sasl.password") : "";
    if (typeof client.bindSASL === "function") {
      await client.bindSASL(mechanism, password);
    } else {
      // ldapts Client.bind() routes known SASL mechanisms to bindSASL automatically.
      await client.bind(mechanism, password);
    }
    return;
  }
  const bindDn = connection.bindDn ? resolveLdapEnvValue(connection.bindDn, "bindDn") : "";
  const bindPassword = connection.bindPassword !== undefined ? resolveLdapEnvValue(connection.bindPassword, "bindPassword") : "";
  await client.bind(bindDn, bindPassword);
}

/** Build ldapts modify Change objects (exported for tests/custom clients). */
export function buildLdapModifyChanges(changes: LdapAttributeChange[]): Change[] {
  return changes.map(
    (change) =>
      new Change({
        operation: change.operation,
        modification: new Attribute({ type: change.attribute, values: change.values }),
      }),
  );
}

/** Escape a value for safe use inside an LDAP filter per RFC 4515. */
export function escapeLdapFilterValue(value: string): string {
  return value
    .replace(/\\/g, "\\5c")
    .replace(/\*/g, "\\2a")
    .replace(/\(/g, "\\28")
    .replace(/\)/g, "\\29")
    .replace(/\u0000/g, "\\00");
}

function lookupPath(root: unknown, path: string): unknown {
  let current: unknown = root;
  for (const segment of path.split(".")) {
    if (!segment) continue;
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** Render an LDAP filter template, escaping substituted values. */
export function renderLdapFilter(template: string, scope: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_match, reference: string) => {
    const value = lookupPath(scope, reference);
    if (value === undefined || value === null) return "";
    if (Array.isArray(value)) return value.map((entry) => escapeLdapFilterValue(String(entry))).join("");
    if (typeof value === "object") return escapeLdapFilterValue(JSON.stringify(value));
    return escapeLdapFilterValue(String(value));
  });
}

/** Resolve `env:VAR` references strictly for LDAP credentials/TLS material. */
export function resolveLdapEnvValue(value: string, field: string): string {
  const match = /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(value.trim());
  if (!match) return value;
  const envValue = process.env[match[1]!];
  if (envValue === undefined || envValue === "") {
    throw new Error(`Environment variable "${match[1]}" for LDAP ${field} is not set.`);
  }
  return envValue;
}

function resolvePemLike(value: string | undefined, pathValue: string | undefined, field: string): string | undefined {
  if (value) {
    const resolved = resolveLdapEnvValue(value, `tls.${field}`);
    return resolved.includes("-----BEGIN") ? resolved.replace(/\\n/g, "\n") : resolved;
  }
  if (pathValue) {
    const file = resolveLdapEnvValue(pathValue, `tls.${field}Path`);
    try {
      return fs.readFileSync(file, "utf8");
    } catch (error) {
      throw new Error(`Could not read LDAP tls.${field} file "${file}": ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return undefined;
}

/** Build Node TLS options from LDAP TLS config (inline PEM/env or file paths). */
export function buildLdapTlsOptions(config: LdapTlsConfig | undefined): tls.ConnectionOptions | undefined {
  if (!config) return undefined;
  const ca = resolvePemLike(config.ca, config.caPath, "ca");
  const cert = resolvePemLike(config.cert, config.certPath, "cert");
  const key = resolvePemLike(config.key, config.keyPath, "key");
  const passphrase = config.passphrase ? resolveLdapEnvValue(config.passphrase, "tls.passphrase") : undefined;
  const servername = config.servername ? resolveLdapEnvValue(config.servername, "tls.servername") : undefined;
  const output: tls.ConnectionOptions = {
    ...(ca ? { ca } : {}),
    ...(cert ? { cert } : {}),
    ...(key ? { key } : {}),
    ...(passphrase ? { passphrase } : {}),
    ...(servername ? { servername } : {}),
    ...(config.rejectUnauthorized !== undefined ? { rejectUnauthorized: config.rejectUnauthorized } : {}),
  };
  return Object.keys(output).length > 0 ? output : undefined;
}

function entryValueText(value: unknown): string {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const text = entryValueText(entry);
      if (text !== "") return text;
    }
    return "";
  }
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  if (value instanceof Uint8Array) return Buffer.from(value).toString("utf8");
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

export function ldapEntryAttribute(entry: Record<string, unknown>, attribute: string): string {
  const target = attribute.toLowerCase();
  const key = Object.keys(entry).find((candidate) => candidate.toLowerCase() === target);
  if (!key) return "";
  return entryValueText(entry[key]);
}

/** Convert LDAP search entries to rows keyed by the configured display/value fields. */
export function ldapEntriesToRows(
  entries: Array<Record<string, unknown>>,
  displayAttribute: string,
  valueAttribute: string,
  displayField: string,
  valueField: string,
): Array<Record<string, unknown>> {
  return entries.map((entry) => {
    const displayValue = ldapEntryAttribute(entry, displayAttribute);
    const valueValue = ldapEntryAttribute(entry, valueAttribute);
    const row: Record<string, unknown> = {};
    for (const key of Object.keys(entry)) {
      if (key === "dn") continue;
      row[key] = ldapEntryAttribute(entry, key);
    }
    row[displayAttribute] = displayValue;
    row[valueAttribute] = valueValue;
    row[displayField] = displayValue;
    row[valueField] = valueValue;
    row.label = displayValue;
    row.value = valueValue;
    return row;
  });
}
