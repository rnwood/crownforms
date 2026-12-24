import { XMLParser, XMLValidator } from "fast-xml-parser";

export type ODataFilterOperator =
  | "eq"
  | "ne"
  | "gt"
  | "ge"
  | "lt"
  | "le"
  | "contains"
  | "startswith"
  | "endswith";

export interface ODataFilter {
  field: string;
  operator?: ODataFilterOperator;
  value: string | number | boolean | null;
}

export type ODataWriteMethod = "POST" | "PATCH" | "PUT" | "DELETE";

export interface ODataBatchSettings {
  /** Wrap operations in an atomic changeset (default true). */
  atomic?: boolean;
  /** Send Prefer: odata.continue-on-error when using non-atomic batch requests. */
  continueOnError?: boolean;
}

export interface ODataBatchOperation {
  method: ODataWriteMethod | "GET";
  /** Path relative to the OData service root (e.g. `Cases('1')`). */
  url: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface ODataBatchResponsePart {
  status: number;
  statusText?: string;
  headers: Record<string, string>;
  text: string;
  body?: unknown;
  etag?: string;
}

export interface ODataMetadataProperty {
  name: string;
  type: string;
  nullable?: boolean;
  maxLength?: number;
  precision?: number;
  scale?: number;
  key?: boolean;
}

export interface ODataMetadataNavigationProperty {
  name: string;
  type: string;
  collection?: boolean;
  partner?: string;
}

export interface ODataMetadataEntityType {
  namespace?: string;
  name: string;
  fullName: string;
  keys: string[];
  properties: ODataMetadataProperty[];
  navigationProperties: ODataMetadataNavigationProperty[];
}

export interface ODataMetadataComplexType {
  namespace?: string;
  name: string;
  fullName: string;
  properties: ODataMetadataProperty[];
}

export interface ODataMetadataEntitySet {
  name: string;
  entityType: string;
  entityTypeName?: string;
  keys: string[];
  properties: ODataMetadataProperty[];
  navigationProperties: ODataMetadataNavigationProperty[];
}

export interface ODataMetadataSingleton {
  name: string;
  entityType: string;
  entityTypeName?: string;
}

export interface ODataMetadata {
  version?: string;
  schemas: string[];
  entityTypes: ODataMetadataEntityType[];
  complexTypes: ODataMetadataComplexType[];
  entitySets: ODataMetadataEntitySet[];
  singletons: ODataMetadataSingleton[];
  functionImports: string[];
  actionImports: string[];
  actions: string[];
  functions: string[];
}

export interface ODataConfig {
  /** Optional entity set path appended to the configured service/collection URL. */
  entitySet?: string;
  /** OData system query options (keys must start with `$` and be supported options); values support templates. */
  query?: Record<string, string>;
  /** Structured filters joined with `and`; values support `{{inputs.x}}`/`{{query.x}}` templates. */
  filters?: ODataFilter[];
  /** Optional dot path to the rows in the JSON response; otherwise `value`/`d.results`/array is used. */
  responsePath?: string;
  /** Follow same-origin `@odata.nextLink` URLs (default false). */
  followNextLink?: boolean;
  /** Maximum pages fetched when followNextLink is true (default 5, max 50). */
  maxPages?: number;
  /** Optional same-origin URL (absolute or relative) used for `$metadata` discovery. */
  metadataUrl?: string;
  /** Write method for OData action connectors (lookup configs reject write options; default POST). */
  method?: ODataWriteMethod;
  /** Wrap action writes in `$batch`; object controls atomic changeset/continue-on-error. */
  batch?: boolean | ODataBatchSettings;
  /** `If-Match` entity tag for optimistic concurrency; `null` clears a connector default, `*` matches any. */
  ifMatch?: string | null;
}

const ODATA_QUERY_OPTIONS = new Set([
  "$filter",
  "$select",
  "$orderby",
  "$top",
  "$skip",
  "$expand",
  "$count",
  "$search",
  "$apply",
  "$compute",
  "$format",
]);

const ODATA_FILTER_OPERATORS = new Set<ODataFilterOperator>([
  "eq",
  "ne",
  "gt",
  "ge",
  "lt",
  "le",
  "contains",
  "startswith",
  "endswith",
]);

const ENTITY_SET_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*(?:\/[A-Za-z_][A-Za-z0-9_]*)*$/;
const FIELD_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export interface ODataValidationOptions {
  /** Allow action-write options (method/batch/ifMatch); lookup configs reject them. */
  allowWrite?: boolean;
}

/** Validate and normalise an `odata` config object (lookup by default; use `allowWrite` for action connectors). */
export function validateODataConfig(raw: unknown, options: ODataValidationOptions = {}): ODataConfig {
  if (!isRecord(raw)) throw new Error("OData config must be a JSON object.");
  const allowWrite = options.allowWrite === true;
  const entitySetRaw = typeof raw.entitySet === "string" ? raw.entitySet.trim() : "";
  if (raw.entitySet !== undefined && typeof raw.entitySet !== "string") {
    throw new Error("OData entitySet must be a string.");
  }
  if (entitySetRaw && !ENTITY_SET_PATTERN.test(entitySetRaw)) {
    throw new Error("OData entitySet must be a simple relative entity-set path (letters, numbers, underscores).");
  }
  let query: Record<string, string> | undefined;
  if (raw.query !== undefined) {
    if (!isRecord(raw.query)) throw new Error("OData query must be a JSON object of system query options.");
    query = {};
    for (const [key, value] of Object.entries(raw.query)) {
      if (!ODATA_QUERY_OPTIONS.has(key)) {
        throw new Error(`OData query option "${key}" is not supported. Use $filter, $select, $orderby, $top, $skip, $expand, $count, $search, $apply, $compute or $format.`);
      }
      if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
        throw new Error(`OData query option "${key}" must be a string, number or boolean.`);
      }
      const text = String(value).trim();
      if (text !== "") query[key] = String(value);
    }
  }
  let filters: ODataFilter[] | undefined;
  if (raw.filters !== undefined) {
    if (!Array.isArray(raw.filters)) throw new Error("OData filters must be an array.");
    filters = raw.filters.map((entry, index) => {
      if (!isRecord(entry)) throw new Error(`OData filter ${index + 1} must be an object.`);
      const field = typeof entry.field === "string" ? entry.field.trim() : "";
      if (!field || !FIELD_PATTERN.test(field)) {
        throw new Error(`OData filter ${index + 1} field is invalid.`);
      }
      const operator = entry.operator === undefined ? "eq" : entry.operator;
      if (typeof operator !== "string" || !ODATA_FILTER_OPERATORS.has(operator as ODataFilterOperator)) {
        throw new Error(
          `OData filter ${index + 1} operator must be one of ${[...ODATA_FILTER_OPERATORS].join(", ")}.`,
        );
      }
      const value = entry.value;
      if (
        typeof value !== "string" &&
        typeof value !== "number" &&
        typeof value !== "boolean" &&
        value !== null
      ) {
        throw new Error(`OData filter ${index + 1} value must be a string, number, boolean or null.`);
      }
      return { field, operator: operator as ODataFilterOperator, value };
    });
  }
  if (raw.followNextLink !== undefined && typeof raw.followNextLink !== "boolean") {
    throw new Error("OData followNextLink must be a boolean.");
  }
  let maxPages: number | undefined;
  if (raw.maxPages !== undefined) {
    if (typeof raw.maxPages !== "number" || !Number.isFinite(raw.maxPages) || raw.maxPages < 1 || raw.maxPages > 50) {
      throw new Error("OData maxPages must be between 1 and 50.");
    }
    maxPages = Math.floor(raw.maxPages);
  }
  const responsePathRaw = typeof raw.responsePath === "string" ? raw.responsePath.trim() : "";
  if (raw.responsePath !== undefined && typeof raw.responsePath !== "string") {
    throw new Error("OData responsePath must be a string.");
  }
  let metadataUrl: string | undefined;
  if (raw.metadataUrl !== undefined) {
    if (typeof raw.metadataUrl !== "string") throw new Error("OData metadataUrl must be a string.");
    const trimmed = raw.metadataUrl.trim();
    if (!trimmed || trimmed.length > 2000 || /[\r\n]/.test(trimmed)) {
      throw new Error("OData metadataUrl must be a non-empty URL or relative path without newlines.");
    }
    metadataUrl = trimmed;
  }
  const hasWriteOption = raw.method !== undefined || raw.batch !== undefined || raw.ifMatch !== undefined;
  if (hasWriteOption && !allowWrite) {
    throw new Error(
      "OData lookup config does not support write options (method, batch, ifMatch). Configure them on an action connector's odata config instead.",
    );
  }
  let method: ODataWriteMethod | undefined;
  if (raw.method !== undefined) {
    if (typeof raw.method !== "string") throw new Error("OData method must be POST, PATCH, PUT or DELETE.");
    const normalized = raw.method.trim().toUpperCase();
    if (!["POST", "PATCH", "PUT", "DELETE"].includes(normalized)) {
      throw new Error("OData method must be POST, PATCH, PUT or DELETE.");
    }
    method = normalized as ODataWriteMethod;
  }
  let batch: boolean | ODataBatchSettings | undefined;
  if (raw.batch !== undefined) {
    if (typeof raw.batch === "boolean") {
      batch = raw.batch;
    } else if (isRecord(raw.batch)) {
      const settings: ODataBatchSettings = {};
      for (const key of Object.keys(raw.batch)) {
        if (key !== "atomic" && key !== "continueOnError") {
          throw new Error("OData batch settings support only atomic and continueOnError booleans.");
        }
      }
      if (raw.batch.atomic !== undefined) {
        if (typeof raw.batch.atomic !== "boolean") throw new Error("OData batch.atomic must be a boolean.");
        settings.atomic = raw.batch.atomic;
      }
      if (raw.batch.continueOnError !== undefined) {
        if (typeof raw.batch.continueOnError !== "boolean") {
          throw new Error("OData batch.continueOnError must be a boolean.");
        }
        settings.continueOnError = raw.batch.continueOnError;
      }
      batch = settings;
    } else {
      throw new Error("OData batch must be a boolean or an object with atomic/continueOnError booleans.");
    }
  }
  let ifMatch: string | null | undefined;
  if (raw.ifMatch !== undefined) {
    if (raw.ifMatch === null) {
      ifMatch = null;
    } else if (typeof raw.ifMatch === "string") {
      const trimmed = raw.ifMatch.trim();
      if (!trimmed || /[\r\n]/.test(trimmed) || trimmed.length > 1024) {
        throw new Error("OData ifMatch must be a non-empty ETag string (or null to clear it).");
      }
      ifMatch = trimmed;
    } else {
      throw new Error("OData ifMatch must be a string or null.");
    }
  }
  return {
    ...(entitySetRaw ? { entitySet: entitySetRaw } : {}),
    ...(query && Object.keys(query).length > 0 ? { query } : {}),
    ...(filters && filters.length > 0 ? { filters } : {}),
    ...(responsePathRaw ? { responsePath: responsePathRaw } : {}),
    ...(raw.followNextLink === true ? { followNextLink: true } : {}),
    ...(maxPages !== undefined ? { maxPages } : {}),
    ...(metadataUrl !== undefined ? { metadataUrl } : {}),
    ...(method !== undefined ? { method } : {}),
    ...(batch !== undefined ? { batch } : {}),
    ...(ifMatch !== undefined ? { ifMatch } : {}),
  };
}

function lookupPath(root: unknown, path: string): unknown {
  let current: unknown = root;
  for (const segment of path.split(".")) {
    if (!segment) continue;
    if (!current || typeof current !== "object") return undefined;
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return undefined;
      current = current[index];
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function templateValue(
  value: unknown,
  scope: { inputs: Record<string, unknown>; query: Record<string, unknown> },
): unknown {
  if (typeof value === "string") {
    const full = /^\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}$/.exec(value);
    if (full) {
      const reference = full[1]!;
      if (reference.startsWith("inputs.")) return lookupPath(scope.inputs, reference.slice("inputs.".length));
      if (reference.startsWith("query.")) return lookupPath(scope.query, reference.slice("query.".length));
      return lookupPath(scope.inputs, reference) ?? lookupPath(scope.query, reference);
    }
    return value.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_match, reference: string) => {
      const resolved = reference.startsWith("inputs.")
        ? lookupPath(scope.inputs, reference.slice("inputs.".length))
        : reference.startsWith("query.")
          ? lookupPath(scope.query, reference.slice("query.".length))
          : (lookupPath(scope.inputs, reference) ?? lookupPath(scope.query, reference));
      if (resolved === undefined || resolved === null) return "";
      return typeof resolved === "object" ? JSON.stringify(resolved) : String(resolved);
    });
  }
  return value;
}

function odataLiteral(value: string | number | boolean | null): string {
  if (value === null) return "null";
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return `'${value.replace(/'/g, "''")}'`;
}

/** Resolve and build the OData `$filter` expression from structured filters. */
export function buildODataFilterExpression(
  filters: ODataFilter[] | undefined,
  context: { inputs?: Record<string, unknown>; query?: Record<string, unknown> },
): string {
  if (!filters || filters.length === 0) return "";
  const scope = { inputs: context.inputs ?? {}, query: context.query ?? {} };
  const expressions: string[] = [];
  for (const filter of filters) {
    const resolved = templateValue(filter.value, scope);
    if (resolved === undefined) continue;
    const operator = filter.operator ?? "eq";
    if (operator === "contains" || operator === "startswith" || operator === "endswith") {
      const text = resolved === null ? "" : typeof resolved === "object" ? JSON.stringify(resolved) : String(resolved);
      expressions.push(`${operator}(${filter.field},${odataLiteral(text)})`);
    } else {
      if (typeof resolved === "string" || typeof resolved === "number" || typeof resolved === "boolean" || resolved === null) {
        expressions.push(`${filter.field} ${operator} ${odataLiteral(resolved)}`);
      } else {
        expressions.push(`${filter.field} ${operator} ${odataLiteral(JSON.stringify(resolved))}`);
      }
    }
  }
  return expressions.join(" and ");
}

/** Build the final URL for an OData lookup request (entity set appended, query options templated, filters merged). */
export function buildODataUrl(
  baseUrl: URL,
  config: ODataConfig,
  context: { inputs?: Record<string, unknown>; query?: Record<string, unknown> },
): URL {
  const url = new URL(baseUrl.toString());
  if (config.entitySet) {
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/${config.entitySet}`;
  }
  const scope = { inputs: context.inputs ?? {}, query: context.query ?? {} };
  const resolvedQuery: Record<string, string> = {};
  if (config.query) {
    for (const [key, value] of Object.entries(config.query)) {
      const resolved = templateValue(value, scope);
      if (resolved === undefined || resolved === null) continue;
      const text = typeof resolved === "object" ? JSON.stringify(resolved) : String(resolved);
      if (text.trim() === "") continue;
      resolvedQuery[key] = text;
    }
  }
  const filterExpression = buildODataFilterExpression(config.filters, scope);
  if (filterExpression) {
    resolvedQuery.$filter = resolvedQuery.$filter
      ? `(${resolvedQuery.$filter}) and (${filterExpression})`
      : filterExpression;
  }
  for (const [key, value] of Object.entries(resolvedQuery)) {
    url.searchParams.set(key, value);
  }
  return url;
}

/** Validate an OData JSON payload and throw a descriptive error for OData error envelopes. */
export function assertODataResponse(payload: unknown, label = "OData"): unknown {
  if (!isRecord(payload)) return payload;
  const errorValue = payload.error ?? (isRecord(payload["odata.error"]) ? payload["odata.error"] : undefined);
  if (errorValue !== undefined) {
    let message = "OData request failed.";
    if (typeof errorValue === "string") message = errorValue;
    else if (isRecord(errorValue) && typeof errorValue.message === "string") message = errorValue.message;
    else if (isRecord(errorValue) && isRecord(errorValue.message) && typeof errorValue.message.value === "string") {
      message = errorValue.message.value;
    }
    throw new Error(`${label} returned an error: ${message.slice(0, 300)}`);
  }
  return payload;
}

/** Extract rows from an OData collection response (`value`, `d.results`, array or configured path). */
export function extractODataRows(payload: unknown, responsePath?: string): unknown[] {
  const safe = assertODataResponse(payload);
  let value: unknown;
  if (responsePath && responsePath.trim()) {
    value = lookupPath(safe, responsePath.replace(/^(?:data|d)\./, ""));
  } else if (Array.isArray(safe)) {
    value = safe;
  } else if (isRecord(safe)) {
    if (safe.value !== undefined) value = safe.value;
    else if (isRecord(safe.d) && safe.d.results !== undefined) value = safe.d.results;
    else if (safe.d !== undefined) value = safe.d;
    else if (safe.results !== undefined) value = safe.results;
    else if (Object.keys(safe).some((key) => !key.startsWith("@"))) value = safe;
  }
  if (Array.isArray(value)) return value;
  if (isRecord(value)) return [value];
  return [];
}

/** Return a same-origin continuation link from an OData v4 response, if present. */
export function extractODataNextLink(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined;
  const next = payload["@odata.nextLink"] ?? payload["odata.nextLink"];
  return typeof next === "string" && next.trim() ? next.trim() : undefined;
}

const ODATA_METADATA_PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
});

function recordArray(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  return isRecord(value) ? [value] : [];
}

function attrString(node: Record<string, unknown>, name: string): string | undefined {
  const value = node[`@_${name}`];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function attrBoolean(node: Record<string, unknown>, name: string): boolean | undefined {
  const value = attrString(node, name);
  if (value === undefined) return undefined;
  if (value.toLowerCase() === "true") return true;
  if (value.toLowerCase() === "false") return false;
  return undefined;
}

function attrNumber(node: Record<string, unknown>, name: string): number | undefined {
  const value = attrString(node, name);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseMetadataProperties(node: Record<string, unknown>, keys: string[]): ODataMetadataProperty[] {
  return recordArray(node.Property).flatMap((property) => {
    const name = attrString(property, "Name");
    if (!name) return [];
    const nullable = attrBoolean(property, "Nullable");
    const maxLength = attrNumber(property, "MaxLength");
    const precision = attrNumber(property, "Precision");
    const scale = attrNumber(property, "Scale");
    return [
      {
        name,
        type: attrString(property, "Type") ?? "Edm.String",
        ...(nullable !== undefined ? { nullable } : {}),
        ...(maxLength !== undefined ? { maxLength } : {}),
        ...(precision !== undefined ? { precision } : {}),
        ...(scale !== undefined ? { scale } : {}),
        ...(keys.includes(name) ? { key: true } : {}),
      },
    ];
  });
}

function parseMetadataNavigation(node: Record<string, unknown>): ODataMetadataNavigationProperty[] {
  return recordArray(node.NavigationProperty).flatMap((navigation) => {
    const name = attrString(navigation, "Name");
    if (!name) return [];
    const rawType = attrString(navigation, "Type") ?? "";
    const collectionMatch = /^Collection\((.*)\)$/.exec(rawType);
    const type = collectionMatch ? collectionMatch[1]! : rawType;
    const partner = attrString(navigation, "Partner");
    return [
      {
        name,
        type,
        ...(collectionMatch ? { collection: true } : {}),
        ...(partner ? { partner } : {}),
      },
    ];
  });
}

/** Parse an OData XML CSDL ($metadata) document into entity sets, entity/complex types and operations. */
export function parseODataMetadata(xml: string): ODataMetadata {
  if (typeof xml !== "string" || xml.trim() === "") {
    throw new Error("OData metadata XML is empty.");
  }
  const validation = XMLValidator.validate(xml);
  if (validation !== true) {
    throw new Error(`OData metadata XML is invalid: ${validation.err?.msg ?? "malformed XML"}`);
  }
  const parsed = ODATA_METADATA_PARSER.parse(xml) as unknown;
  if (!isRecord(parsed)) throw new Error("OData metadata XML is invalid.");
  const edmx = isRecord(parsed.Edmx) ? parsed.Edmx : parsed;
  const dataServices = recordArray(edmx.DataServices).find(isRecord);
  if (!dataServices) {
    throw new Error("OData metadata XML does not contain a CSDL DataServices element.");
  }
  const schemaNodes = recordArray(dataServices.Schema);
  if (schemaNodes.length === 0) {
    throw new Error("OData metadata XML does not contain any CSDL Schema elements.");
  }
  const version = attrString(edmx, "Version");
  const schemas: string[] = [];
  const aliasToNamespace = new Map<string, string>();
  const rawTypes: Array<{ type: ODataMetadataEntityType; baseType?: string }> = [];
  const complexTypes: ODataMetadataComplexType[] = [];
  const rawEntitySets: Array<{ name: string; entityType: string }> = [];
  const rawSingletons: Array<{ name: string; entityType: string }> = [];
  const functionImports: string[] = [];
  const actionImports: string[] = [];
  const actions: string[] = [];
  const functions: string[] = [];

  for (const schema of schemaNodes) {
    const namespace = attrString(schema, "Namespace");
    const alias = attrString(schema, "Alias");
    if (namespace && alias) aliasToNamespace.set(alias, namespace);
    const schemaName = namespace ?? alias;
    if (schemaName) schemas.push(schemaName);

    for (const typeNode of recordArray(schema.EntityType)) {
      const name = attrString(typeNode, "Name");
      if (!name) continue;
      const keys = recordArray(typeNode.Key)
        .flatMap((key) => recordArray(key.PropertyRef))
        .map((ref) => attrString(ref, "Name"))
        .filter((key): key is string => Boolean(key));
      const properties = parseMetadataProperties(typeNode, keys);
      const navigationProperties = parseMetadataNavigation(typeNode);
      const baseType = attrString(typeNode, "BaseType");
      rawTypes.push({
        type: {
          ...(namespace ? { namespace } : {}),
          name,
          fullName: namespace ? `${namespace}.${name}` : name,
          keys,
          properties,
          navigationProperties,
        },
        ...(baseType ? { baseType } : {}),
      });
    }
    for (const complexNode of recordArray(schema.ComplexType)) {
      const name = attrString(complexNode, "Name");
      if (!name) continue;
      complexTypes.push({
        ...(namespace ? { namespace } : {}),
        name,
        fullName: namespace ? `${namespace}.${name}` : name,
        properties: parseMetadataProperties(complexNode, []),
      });
    }
    for (const action of recordArray(schema.Action)) {
      const name = attrString(action, "Name");
      if (name) actions.push(name);
    }
    for (const fn of recordArray(schema.Function)) {
      const name = attrString(fn, "Name");
      if (name) functions.push(name);
    }
    for (const container of recordArray(schema.EntityContainer)) {
      for (const set of recordArray(container.EntitySet)) {
        const name = attrString(set, "Name");
        const entityType = attrString(set, "EntityType");
        if (name && entityType) rawEntitySets.push({ name, entityType });
      }
      for (const singleton of recordArray(container.Singleton)) {
        const name = attrString(singleton, "Name");
        const entityType = attrString(singleton, "Type");
        if (name && entityType) rawSingletons.push({ name, entityType });
      }
      for (const fn of recordArray(container.FunctionImport)) {
        const name = attrString(fn, "Name");
        if (name) functionImports.push(name);
      }
      for (const action of recordArray(container.ActionImport)) {
        const name = attrString(action, "Name");
        if (name) actionImports.push(name);
      }
    }
  }

  const normalizeTypeName = (typeName: string): string => {
    const clean = typeName.replace(/^Collection\((.*)\)$/, "$1").trim();
    const dot = clean.indexOf(".");
    if (dot > 0) {
      const qualifier = clean.slice(0, dot);
      const local = clean.slice(dot + 1);
      const namespace = aliasToNamespace.get(qualifier);
      if (namespace) return `${namespace}.${local}`;
    }
    return clean;
  };
  const typeByFullName = new Map(rawTypes.map((entry) => [entry.type.fullName, entry.type]));
  const baseByFullName = new Map<string, string>();
  for (const entry of rawTypes) {
    if (entry.baseType) baseByFullName.set(entry.type.fullName, normalizeTypeName(entry.baseType));
  }
  const resolveTypeRef = (typeName: string): ODataMetadataEntityType | undefined => {
    const normalized = normalizeTypeName(typeName);
    const direct = typeByFullName.get(normalized);
    if (direct) return direct;
    return rawTypes
      .map((entry) => entry.type)
      .find((type) => type.name === normalized || type.fullName.endsWith(`.${normalized}`));
  };
  const resolvedTypes = new Map<string, ODataMetadataEntityType>();
  const resolveType = (type: ODataMetadataEntityType, seen = new Set<string>()): ODataMetadataEntityType => {
    const cached = resolvedTypes.get(type.fullName);
    if (cached) return cached;
    if (seen.has(type.fullName)) return type;
    seen.add(type.fullName);
    const baseName = baseByFullName.get(type.fullName);
    const baseTypeDefinition = baseName ? typeByFullName.get(baseName) ?? resolveTypeRef(baseName) : undefined;
    const base = baseTypeDefinition ? resolveType(baseTypeDefinition, seen) : undefined;
    const propertyMap = new Map<string, ODataMetadataProperty>();
    for (const property of base?.properties ?? []) propertyMap.set(property.name, property);
    for (const property of type.properties) propertyMap.set(property.name, property);
    const navigationMap = new Map<string, ODataMetadataNavigationProperty>();
    const normalizeNavigation = (navigation: ODataMetadataNavigationProperty): ODataMetadataNavigationProperty => ({
      ...navigation,
      type: normalizeTypeName(navigation.type),
    });
    for (const navigation of base?.navigationProperties ?? []) {
      navigationMap.set(navigation.name, normalizeNavigation(navigation));
    }
    for (const navigation of type.navigationProperties) {
      navigationMap.set(navigation.name, normalizeNavigation(navigation));
    }
    const keys = type.keys.length > 0 ? [...type.keys] : [...(base?.keys ?? [])];
    const merged: ODataMetadataEntityType = {
      ...type,
      keys,
      properties: [...propertyMap.values()],
      navigationProperties: [...navigationMap.values()],
    };
    resolvedTypes.set(type.fullName, merged);
    return merged;
  };
  const entityTypes = rawTypes.map((entry) => resolveType(entry.type));
  const entitySets: ODataMetadataEntitySet[] = rawEntitySets.map((set) => {
    const type = resolveTypeRef(set.entityType);
    const resolved = type ? resolveType(type) : undefined;
    return {
      name: set.name,
      entityType: set.entityType,
      ...(resolved ? { entityTypeName: resolved.name } : {}),
      keys: resolved ? [...resolved.keys] : [],
      properties: resolved ? [...resolved.properties] : [],
      navigationProperties: resolved ? [...resolved.navigationProperties] : [],
    };
  });
  const singletons: ODataMetadataSingleton[] = rawSingletons.map((singleton) => {
    const type = resolveTypeRef(singleton.entityType);
    return {
      name: singleton.name,
      entityType: singleton.entityType,
      ...(type ? { entityTypeName: type.name } : {}),
    };
  });
  return {
    ...(version ? { version } : {}),
    schemas,
    entityTypes,
    complexTypes,
    entitySets,
    singletons,
    functionImports,
    actionImports,
    actions,
    functions,
  };
}

/** Find an entity set by name (leading slash tolerated). */
export function findODataEntitySet(metadata: ODataMetadata, name: string): ODataMetadataEntitySet | undefined {
  const target = name.trim().replace(/^\/+/, "");
  return metadata.entitySets.find((set) => set.name === target);
}

/** Resolve the `$metadata` URL for an OData service/lookup URL (same-origin discovery only). */
export function resolveODataMetadataUrl(
  baseUrl: URL | string,
  config: Pick<ODataConfig, "metadataUrl" | "entitySet"> = {},
): URL {
  const input = baseUrl instanceof URL ? new URL(baseUrl.toString()) : new URL(baseUrl);
  if (!["http:", "https:"].includes(input.protocol)) {
    throw new Error("OData metadata URL must use http or https.");
  }
  const originalOrigin = input.origin;
  const explicit = config.metadataUrl?.trim();
  if (explicit) {
    let resolved: URL;
    try {
      resolved = new URL(explicit, input);
    } catch {
      throw new Error("OData metadataUrl is not a valid URL or relative path.");
    }
    if (!["http:", "https:"].includes(resolved.protocol)) {
      throw new Error("OData metadataUrl must use http or https.");
    }
    if (resolved.origin !== originalOrigin) {
      throw new Error("OData metadataUrl must stay on the same origin as the lookup URL.");
    }
    return resolved;
  }
  input.search = "";
  input.hash = "";
  if (input.pathname.endsWith("/$metadata")) return input;
  if (config.entitySet) {
    const suffix = `/${config.entitySet.replace(/^\/+|\/+$/g, "")}`;
    if (input.pathname.endsWith(suffix)) {
      input.pathname = input.pathname.slice(0, -suffix.length) || "/";
    } else {
      const marker = `${suffix}/`;
      const index = input.pathname.indexOf(marker);
      if (index >= 0) input.pathname = input.pathname.slice(0, index) || "/";
    }
  }
  if (!input.pathname.endsWith("/")) input.pathname = `${input.pathname}/`;
  return new URL("$metadata", input);
}

const BOUNDARY_PATTERN = /^[A-Za-z0-9'()+_,\-./:=? ]{1,70}$/;

function batchBoundary(value: string | undefined, prefix: string): string {
  if (value !== undefined) {
    const trimmed = value.trim();
    if (!BOUNDARY_PATTERN.test(trimmed) || trimmed.startsWith("--")) {
      throw new Error("OData batch boundary contains invalid characters or is too long.");
    }
    return trimmed;
  }
  const random =
    globalThis.crypto?.randomUUID?.().replace(/-/g, "") ??
    `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `${prefix}_${random}`;
}

/** Build an OData `$batch` multipart/mixed request body (single or multiple operations). */
export function buildODataBatchRequest(
  operations: ODataBatchOperation[],
  options: { boundary?: string; changesetBoundary?: string; atomic?: boolean } = {},
): { contentType: string; body: string; boundary: string; changesetBoundary?: string } {
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new Error("OData batch requires at least one operation.");
  }
  for (const operation of operations) {
    if (!["GET", "POST", "PATCH", "PUT", "DELETE"].includes(operation.method)) {
      throw new Error(`OData batch operation method "${String(operation.method)}" is not supported.`);
    }
    if (!operation.url || /[\r\n]/.test(operation.url) || /^[a-z][a-z0-9+.-]*:/i.test(operation.url)) {
      throw new Error("OData batch operation url must be a relative path without newlines.");
    }
  }
  const boundary = batchBoundary(options.boundary, "batch");
  const atomic = options.atomic !== false;
  const crlf = "\r\n";
  const lines: string[] = [];
  const renderOperation = (operation: ODataBatchOperation, contentId: number): void => {
    lines.push("Content-Type: application/http");
    lines.push("Content-Transfer-Encoding: binary");
    lines.push(`Content-ID: ${contentId}`);
    lines.push("");
    lines.push(`${operation.method} ${operation.url} HTTP/1.1`);
    const headers = { ...(operation.headers ?? {}) };
    if (operation.body !== undefined && !Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
      headers["Content-Type"] = "application/json";
    }
    for (const [key, value] of Object.entries(headers)) {
      if (/[\r\n]/.test(key) || /[\r\n]/.test(value)) {
        throw new Error("OData batch headers must not contain newlines.");
      }
      lines.push(`${key}: ${value}`);
    }
    lines.push("");
    if (operation.body !== undefined) lines.push(operation.body);
  };
  if (atomic) {
    const changesetBoundary = batchBoundary(options.changesetBoundary, "changeset");
    lines.push(`--${boundary}`);
    lines.push(`Content-Type: multipart/mixed; boundary=${changesetBoundary}`);
    lines.push("");
    operations.forEach((operation, index) => {
      lines.push(`--${changesetBoundary}`);
      renderOperation(operation, index + 1);
    });
    lines.push(`--${changesetBoundary}--`);
    lines.push(`--${boundary}--`);
    lines.push("");
    return {
      contentType: `multipart/mixed; boundary=${boundary}`,
      body: lines.join(crlf),
      boundary,
      changesetBoundary,
    };
  }
  operations.forEach((operation, index) => {
    lines.push(`--${boundary}`);
    renderOperation(operation, index + 1);
  });
  lines.push(`--${boundary}--`);
  lines.push("");
  return {
    contentType: `multipart/mixed; boundary=${boundary}`,
    body: lines.join(crlf),
    boundary,
  };
}

function extractMultipartBoundary(contentType: string): string | undefined {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const boundary = match?.[1] ?? match?.[2];
  return boundary?.trim() || undefined;
}

function parseHeaderLines(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name) headers[name] = value;
  }
  return headers;
}

function parseBatchHttpPayload(text: string): ODataBatchResponsePart {
  const normalized = text.replace(/^\r?\n+/, "");
  const firstLineEnd = normalized.search(/\r?\n/);
  const statusLine = firstLineEnd >= 0 ? normalized.slice(0, firstLineEnd) : normalized;
  const rest = firstLineEnd >= 0 ? normalized.slice(firstLineEnd).replace(/^\r?\n/, "") : "";
  const statusMatch = /^HTTP\/\d(?:\.\d)?\s+(\d{3})(?:\s+(.*))?$/i.exec(statusLine.trim());
  if (!statusMatch) throw new Error(`OData batch part has an invalid HTTP status line: ${statusLine.slice(0, 80)}`);
  const headerEnd = rest.search(/\r?\n\r?\n/);
  const headerText = headerEnd >= 0 ? rest.slice(0, headerEnd) : rest;
  const bodyText = headerEnd >= 0 ? rest.slice(headerEnd).replace(/^\r?\n\r?\n/, "") : "";
  const headers = parseHeaderLines(headerText);
  const contentType = headers["content-type"] ?? "";
  let body: unknown;
  const trimmedBody = bodyText.trim();
  if (trimmedBody && (contentType.includes("json") || trimmedBody.startsWith("{") || trimmedBody.startsWith("["))) {
    try {
      body = JSON.parse(trimmedBody) as unknown;
    } catch {
      body = undefined;
    }
  }
  const etag = headers.etag || undefined;
  return {
    status: Number(statusMatch[1]),
    ...(statusMatch[2] ? { statusText: statusMatch[2].trim() } : {}),
    headers,
    text: bodyText,
    ...(body !== undefined ? { body } : {}),
    ...(etag ? { etag } : {}),
  };
}

function parseBatchMultipart(body: string, boundary: string, depth: number): ODataBatchResponsePart[] {
  if (depth > 4) throw new Error("OData batch response is nested too deeply.");
  const parts: ODataBatchResponsePart[] = [];
  const delimiter = `--${boundary}`;
  for (const segment of body.split(delimiter).slice(1)) {
    if (segment.startsWith("--")) break;
    const trimmed = segment.replace(/^\r?\n/, "");
    const headerEnd = trimmed.search(/\r?\n\r?\n/);
    if (headerEnd < 0) continue;
    const partHeaders = parseHeaderLines(trimmed.slice(0, headerEnd));
    const partBody = trimmed
      .slice(headerEnd)
      .replace(/^\r?\n\r?\n/, "")
      .replace(/\r?\n$/, "");
    const contentType = partHeaders["content-type"] ?? "";
    if (contentType.toLowerCase().includes("multipart/mixed")) {
      const nestedBoundary = extractMultipartBoundary(contentType);
      if (!nestedBoundary) throw new Error("OData batch part is missing a multipart boundary.");
      parts.push(...parseBatchMultipart(partBody, nestedBoundary, depth + 1));
      continue;
    }
    parts.push(parseBatchHttpPayload(partBody));
  }
  return parts;
}

/** Parse an OData `$batch` multipart/mixed response into HTTP response parts. */
export function parseODataBatchResponse(contentType: string, body: string): ODataBatchResponsePart[] {
  if (typeof contentType !== "string" || typeof body !== "string") {
    throw new Error("OData batch response requires a content type and body.");
  }
  const boundary = extractMultipartBoundary(contentType);
  if (!boundary) throw new Error("OData batch response is missing a multipart boundary.");
  return parseBatchMultipart(body, boundary, 0);
}

/** Extract an entity tag from response headers or an OData response body (`ETag`, `@odata.etag`). */
export function extractODataEtag(
  headers: Headers | Record<string, string | undefined>,
  payload?: unknown,
): string | undefined {
  let headerValue: string | undefined;
  if (headers instanceof Headers) headerValue = headers.get("etag") ?? undefined;
  else {
    const key = Object.keys(headers).find((name) => name.toLowerCase() === "etag");
    headerValue = key ? headers[key] : undefined;
  }
  const cleanHeader = typeof headerValue === "string" ? headerValue.trim() : "";
  if (cleanHeader) return cleanHeader;
  const readFrom = (value: unknown): string | undefined => {
    if (!isRecord(value)) return undefined;
    const direct = value["@odata.etag"] ?? value["odata.etag"];
    if (typeof direct === "string" && direct.trim()) return direct.trim();
    if (isRecord(value.d) && typeof value.d["@odata.etag"] === "string") return value.d["@odata.etag"].trim();
    return undefined;
  };
  return readFrom(payload);
}
