import {
  Kind,
  buildClientSchema,
  buildSchema,
  getIntrospectionQuery,
  parse,
  print,
  printSchema,
  validate,
  type DocumentNode,
  type GraphQLObjectType,
  type GraphQLSchema,
  type IntrospectionQuery,
  type OperationDefinitionNode,
} from "graphql";
import { createHash } from "node:crypto";

export type GraphQLRequestMethod = "POST" | "GET";

export interface GraphQLBatchOperation {
  /** Operation query text; defaults to the primary config query. */
  query?: string;
  operationName?: string;
  variables?: Record<string, unknown>;
  responsePath?: string;
}

export interface GraphQLOperationConfig {
  query: string;
  operationName?: string;
  variables?: Record<string, unknown>;
  /** Optional GraphQL SDL schema used to validate the query at save and runtime. */
  schema?: string;
  /** Optional dot path (relative to `data`) to the rows/value returned by a GraphQL lookup. */
  responsePath?: string;
  /** HTTP transport: POST JSON (default) or GET query parameters (query operations only). */
  method?: GraphQLRequestMethod;
  /** Allow-list of SHA-256 query hashes to query text for persisted queries. */
  persistedQueries?: Record<string, string>;
  /** Persisted query hash to send in extensions.persistedQuery.sha256Hash. */
  persistedQueryHash?: string;
  /** Omit the query text and send only the allow-listed persisted query hash. */
  persistedQueryOnly?: boolean;
  /** Additional operations appended to the primary operation in one JSON batch request (POST only). */
  batch?: GraphQLBatchOperation[];
}

const schemaCache = new Map<string, GraphQLSchema>();

function formatErrors(errors: ReadonlyArray<{ message: string }>): string {
  return errors
    .slice(0, 3)
    .map((error) => error.message.replace(/\s+/g, " ").trim())
    .join("; ")
    .slice(0, 400);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** SHA-256 hex digest used for GraphQL persisted-query allow-lists. */
export function graphQLQueryHash(query: string): string {
  return createHash("sha256").update(query.trim(), "utf8").digest("hex");
}

/** Build a GraphQL over HTTP request payload (query/operationName/variables/extensions). */
export function graphQLRequestPayload(
  config: Pick<GraphQLOperationConfig, "query" | "operationName" | "persistedQueryHash" | "persistedQueryOnly">,
  variables: Record<string, unknown> = {},
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (config.persistedQueryOnly !== true) payload.query = config.query;
  if (config.operationName) payload.operationName = config.operationName;
  payload.variables = variables;
  if (config.persistedQueryHash) {
    payload.extensions = {
      persistedQuery: { version: 1, sha256Hash: config.persistedQueryHash },
    };
  }
  return payload;
}

function validateParsedOperation(
  query: string,
  operationName: string | undefined,
  schema: string | undefined,
): OperationDefinitionNode {
  let document: DocumentNode;
  try {
    document = parse(query);
  } catch (error) {
    throw new Error(`GraphQL query syntax error: ${error instanceof Error ? error.message : String(error)}`);
  }
  const operations = document.definitions.filter(
    (definition): definition is OperationDefinitionNode => definition.kind === Kind.OPERATION_DEFINITION,
  );
  if (operations.length === 0) throw new Error("GraphQL query must contain an operation.");
  let selected: OperationDefinitionNode | undefined;
  if (operationName) {
    const matches = operations.filter((operation) => operation.name?.value === operationName);
    if (matches.length === 0) {
      throw new Error(`GraphQL operation "${operationName}" was not found in the query.`);
    }
    if (matches.length > 1) {
      throw new Error(`GraphQL operation "${operationName}" is defined more than once.`);
    }
    selected = matches[0];
  } else {
    if (operations.length > 1) {
      throw new Error("GraphQL query defines multiple operations; set operationName or provide a single operation.");
    }
    selected = operations[0];
  }
  if (schema) {
    let compiled = schemaCache.get(schema);
    if (!compiled) {
      try {
        compiled = buildSchema(schema);
      } catch (error) {
        throw new Error(`GraphQL schema error: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (schemaCache.size > 50) schemaCache.clear();
      schemaCache.set(schema, compiled);
    }
    const errors = validate(compiled, document);
    if (errors.length > 0) {
      throw new Error(`GraphQL query validation failed: ${formatErrors(errors)}`);
    }
  }
  return selected!;
}

/** Normalise and validate a `graphql` operation config object (throw descriptive errors). */
export function validateGraphQLOperationConfig(raw: unknown): GraphQLOperationConfig {
  if (!isRecord(raw)) throw new Error("GraphQL config must be a JSON object.");

  let persistedQueries: Record<string, string> | undefined;
  if (raw.persistedQueries !== undefined) {
    if (!isRecord(raw.persistedQueries)) {
      throw new Error("GraphQL persistedQueries must be a JSON object mapping SHA-256 hashes to query text.");
    }
    persistedQueries = {};
    for (const [hash, value] of Object.entries(raw.persistedQueries)) {
      if (!/^[0-9a-f]{64}$/.test(hash)) {
        throw new Error(`GraphQL persistedQueries hash "${hash}" must be a lowercase SHA-256 hex digest.`);
      }
      if (typeof value !== "string" || !value.trim()) {
        throw new Error(`GraphQL persistedQueries["${hash}"] must be non-empty query text.`);
      }
      const queryText = value.trim();
      if (graphQLQueryHash(queryText) !== hash) {
        throw new Error(`GraphQL persistedQueries hash "${hash}" does not match the SHA-256 of its query text.`);
      }
      // Registry entries are also syntax/schema validated below.
      validateParsedOperation(queryText, undefined, typeof raw.schema === "string" && raw.schema.trim() ? raw.schema : undefined);
      persistedQueries[hash] = queryText;
    }
  }

  let persistedQueryHash: string | undefined;
  if (raw.persistedQueryHash !== undefined) {
    if (typeof raw.persistedQueryHash !== "string" || !/^[0-9a-f]{64}$/i.test(raw.persistedQueryHash.trim())) {
      throw new Error("GraphQL persistedQueryHash must be a 64-character SHA-256 hex digest.");
    }
    persistedQueryHash = raw.persistedQueryHash.trim().toLowerCase();
  }
  if (raw.persistedQueryOnly !== undefined && typeof raw.persistedQueryOnly !== "boolean") {
    throw new Error("GraphQL persistedQueryOnly must be a boolean.");
  }
  const persistedQueryOnly = raw.persistedQueryOnly === true;

  let method: GraphQLRequestMethod | undefined;
  if (raw.method !== undefined) {
    if (typeof raw.method !== "string") throw new Error('GraphQL method must be "POST" or "GET".');
    const normalized = raw.method.trim().toUpperCase();
    if (normalized !== "POST" && normalized !== "GET") {
      throw new Error('GraphQL method must be "POST" or "GET".');
    }
    method = normalized;
  }

  if (persistedQueries && persistedQueryHash && !persistedQueries[persistedQueryHash]) {
    throw new Error(`GraphQL persistedQueryHash "${persistedQueryHash}" is not in the persistedQueries allow-list.`);
  }
  const queryRaw = typeof raw.query === "string" ? raw.query.trim() : "";
  if (raw.query !== undefined && typeof raw.query !== "string") {
    throw new Error("GraphQL query must be a string.");
  }
  const query =
    queryRaw ||
    (persistedQueryHash && persistedQueries?.[persistedQueryHash] ? persistedQueries[persistedQueryHash] : "");
  if (!query) throw new Error("GraphQL config requires a non-empty query.");

  const operationNameRaw = typeof raw.operationName === "string" ? raw.operationName.trim() : "";
  const operationName = operationNameRaw || undefined;
  if (raw.variables !== undefined && !isRecord(raw.variables)) {
    throw new Error("GraphQL variables must be a JSON object.");
  }
  const variables = raw.variables !== undefined ? (raw.variables as Record<string, unknown>) : undefined;
  const schema = typeof raw.schema === "string" && raw.schema.trim() ? raw.schema : undefined;
  const responsePathRaw = typeof raw.responsePath === "string" ? raw.responsePath.trim() : "";
  const responsePath = responsePathRaw || undefined;

  const selected = validateParsedOperation(query, operationName, schema);

  if (persistedQueries) {
    if (persistedQueryHash) {
      if (!persistedQueries[persistedQueryHash]) {
        throw new Error(`GraphQL persistedQueryHash "${persistedQueryHash}" is not in the persistedQueries allow-list.`);
      }
      if (persistedQueries[persistedQueryHash] !== query) {
        throw new Error("GraphQL query does not match the allow-listed query for persistedQueryHash.");
      }
    } else {
      const matchedHash = Object.keys(persistedQueries).find((hash) => persistedQueries[hash] === query);
      if (!matchedHash) throw new Error("GraphQL query is not in the persistedQueries allow-list.");
      persistedQueryHash = matchedHash;
    }
  } else if (persistedQueryHash && graphQLQueryHash(query) !== persistedQueryHash) {
    throw new Error("GraphQL persistedQueryHash does not match the SHA-256 of the query.");
  }
  if (persistedQueryOnly && !persistedQueryHash) {
    throw new Error("GraphQL persistedQueryOnly requires persistedQueryHash (or a persistedQueries allow-list entry).");
  }

  let batch: GraphQLBatchOperation[] | undefined;
  if (raw.batch !== undefined) {
    if (!Array.isArray(raw.batch) || raw.batch.length === 0) {
      throw new Error("GraphQL batch must be a non-empty array of operations.");
    }
    batch = raw.batch.map((entry, index) => {
      if (!isRecord(entry)) throw new Error(`GraphQL batch operation ${index + 1} must be a JSON object.`);
      if (entry.query !== undefined && typeof entry.query !== "string") {
        throw new Error(`GraphQL batch operation ${index + 1} query must be a string.`);
      }
      const explicitQuery = typeof entry.query === "string" ? entry.query.trim() : "";
      const itemQuery = explicitQuery || query;
      if (entry.variables !== undefined && !isRecord(entry.variables)) {
        throw new Error(`GraphQL batch operation ${index + 1} variables must be a JSON object.`);
      }
      const itemOperationName = typeof entry.operationName === "string" && entry.operationName.trim() ? entry.operationName.trim() : undefined;
      if (entry.responsePath !== undefined && typeof entry.responsePath !== "string") {
        throw new Error(`GraphQL batch operation ${index + 1} responsePath must be a string.`);
      }
      if (itemQuery !== query || (itemOperationName && itemOperationName !== operationName)) {
        validateParsedOperation(itemQuery, itemOperationName, schema);
      }
      if (persistedQueries && itemQuery !== query && !persistedQueries[graphQLQueryHash(itemQuery)]) {
        throw new Error(`GraphQL batch operation ${index + 1} query is not in the persistedQueries allow-list.`);
      }
      const itemResponsePath = typeof entry.responsePath === "string" ? entry.responsePath.trim() : "";
      return {
        ...(explicitQuery ? { query: itemQuery } : {}),
        ...(itemOperationName ? { operationName: itemOperationName } : {}),
        ...(entry.variables !== undefined ? { variables: entry.variables as Record<string, unknown> } : {}),
        ...(itemResponsePath ? { responsePath: itemResponsePath } : {}),
      };
    });
  }

  if (method === "GET" && batch && batch.length > 0) {
    throw new Error("GraphQL GET requests cannot include batch operations; use POST for batches.");
  }
  if (persistedQueryOnly && batch && batch.length > 0) {
    throw new Error("GraphQL persistedQueryOnly cannot be combined with batch operations.");
  }
  if (method === "GET" && selected.operation !== "query") {
    throw new Error(`GraphQL GET requests can only run query operations (not ${selected.operation}).`);
  }

  return {
    query,
    ...(operationName ? { operationName } : {}),
    ...(variables ? { variables } : {}),
    ...(schema ? { schema } : {}),
    ...(responsePath ? { responsePath } : {}),
    ...(method ? { method } : {}),
    ...(persistedQueries ? { persistedQueries } : {}),
    ...(persistedQueryHash ? { persistedQueryHash } : {}),
    ...(persistedQueryOnly ? { persistedQueryOnly: true } : {}),
    ...(batch ? { batch } : {}),
  };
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

function templateValue(value: unknown, scope: { inputs: Record<string, unknown>; query: Record<string, unknown> }): unknown {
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
  if (Array.isArray(value)) return value.map((entry) => templateValue(entry, scope));
  if (isRecord(value)) {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) output[key] = templateValue(entry, scope);
    return output;
  }
  return value;
}

/**
 * Build GraphQL variables for a lookup source. When `config.variables` is set,
 * string values support `{{inputs.field}}`, `{{query.field}}` and `{{field}}`
 * references (plus inline replacements); otherwise lookup inputs/query values
 * are passed directly as variables.
 */
export function resolveGraphQLVariables(
  config: GraphQLOperationConfig,
  context: { inputs?: Record<string, unknown>; query?: Record<string, unknown> },
): Record<string, unknown> {
  const inputs = context.inputs ?? {};
  const query = context.query ?? {};
  const variables: Record<string, unknown> = {};
  if (config.variables) {
    for (const [name, value] of Object.entries(config.variables)) {
      variables[name] = templateValue(value, { inputs, query });
    }
  } else {
    Object.assign(variables, inputs, query);
  }
  return variables;
}

export interface GraphQLResponsePayload {
  data?: unknown;
  errors?: unknown;
}

/** Validate the outer GraphQL response shape and throw on any GraphQL errors. */
export function assertGraphQLResponse(payload: unknown, label = "GraphQL"): GraphQLResponsePayload {
  if (!isRecord(payload)) throw new Error(`${label} response was not a JSON object.`);
  const record = payload as Record<string, unknown>;
  if (Array.isArray(record.errors) && record.errors.length > 0) {
    const messages = record.errors.slice(0, 3).map((entry) => {
      if (isRecord(entry) && typeof entry.message === "string" && entry.message.trim()) return entry.message.trim();
      return "Unknown GraphQL error";
    });
    throw new Error(`${label} returned errors: ${messages.join("; ").slice(0, 300)}`);
  }
  return record as GraphQLResponsePayload;
}

export interface GraphQLSchemaArgument {
  name: string;
  type: string;
  defaultValue?: string;
  description?: string;
}

export interface GraphQLSchemaOperation {
  kind: "query" | "mutation" | "subscription";
  name: string;
  description?: string;
  deprecated: boolean;
  deprecationReason?: string;
  arguments: GraphQLSchemaArgument[];
  returnType: string;
}

export interface GraphQLIntrospectionResult {
  /** SDL schema printed from the introspection result (usable as `graphql.schema`). */
  schema: string;
  operations: GraphQLSchemaOperation[];
  queryType?: string;
  mutationType?: string;
  subscriptionType?: string;
  types: string[];
}

function compileGraphQLSchema(schema: string): GraphQLSchema {
  let compiled = schemaCache.get(schema);
  if (!compiled) {
    try {
      compiled = buildSchema(schema);
    } catch (error) {
      throw new Error(`GraphQL schema error: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (schemaCache.size > 50) schemaCache.clear();
    schemaCache.set(schema, compiled);
  }
  return compiled;
}

function listOperationsFromSchema(schema: GraphQLSchema): GraphQLSchemaOperation[] {
  const operations: GraphQLSchemaOperation[] = [];
  const roots: Array<{ kind: GraphQLSchemaOperation["kind"]; type: GraphQLObjectType | null | undefined }> = [
    { kind: "query", type: schema.getQueryType() },
    { kind: "mutation", type: schema.getMutationType() },
    { kind: "subscription", type: schema.getSubscriptionType() },
  ];
  for (const root of roots) {
    if (!root.type) continue;
    const fields = root.type.getFields();
    for (const field of Object.values(fields)) {
      operations.push({
        kind: root.kind,
        name: field.name,
        ...(field.description ? { description: field.description } : {}),
        deprecated: Boolean(field.deprecationReason),
        ...(field.deprecationReason ? { deprecationReason: field.deprecationReason } : {}),
        arguments: field.args.map((argument) => {
          // graphql 17 stores parsed defaults on `default.literal`; earlier versions expose `defaultValue`.
          const legacy = argument as unknown as {
            defaultValue?: unknown;
            default?: { literal?: Parameters<typeof print>[0] };
          };
          const fallbackLiteral = legacy.default?.literal ? print(legacy.default.literal) : undefined;
          const defaultValue =
            legacy.defaultValue !== undefined
              ? String(legacy.defaultValue)
              : fallbackLiteral !== undefined
                ? fallbackLiteral
                : undefined;
          return {
            name: argument.name,
            type: argument.type.toString(),
            ...(defaultValue !== undefined ? { defaultValue } : {}),
            ...(argument.description ? { description: argument.description } : {}),
          };
        }),
        returnType: field.type.toString(),
      });
    }
  }
  return operations;
}

/** List query/mutation/subscription operations declared in GraphQL SDL. */
export function listGraphQLSchemaOperations(schema: string): GraphQLSchemaOperation[] {
  if (typeof schema !== "string" || !schema.trim()) return [];
  return listOperationsFromSchema(compileGraphQLSchema(schema));
}

/** Build the standard GraphQL introspection request payload. */
export function graphQLIntrospectionPayload(): { query: string } {
  return {
    query: getIntrospectionQuery({
      descriptions: true,
      schemaDescription: true,
      specifiedByUrl: true,
      directiveIsRepeatable: true,
      inputValueDeprecation: true,
    }),
  };
}

/** Convert a GraphQL introspection response (`{ data: { __schema } }` or `{ __schema }`) into SDL and operation metadata. */
export function parseGraphQLIntrospection(payload: unknown): GraphQLIntrospectionResult {
  if (!isRecord(payload)) throw new Error("GraphQL introspection response must be a JSON object.");
  const container = isRecord(payload.data) ? (assertGraphQLResponse(payload, "GraphQL introspection").data as unknown) : payload;
  if (!isRecord(container) || !isRecord(container.__schema)) {
    throw new Error("GraphQL introspection response is missing __schema.");
  }
  const rawSchema = container.__schema as Record<string, unknown>;
  if (!Array.isArray(rawSchema.types) || !isRecord(rawSchema.queryType) || typeof rawSchema.queryType.name !== "string") {
    throw new Error("GraphQL introspection result is invalid: missing types or queryType.");
  }
  let schema: GraphQLSchema;
  try {
    schema = buildClientSchema(container as unknown as IntrospectionQuery);
  } catch (error) {
    throw new Error(
      `GraphQL introspection result is invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const sdl = printSchema(schema);
  const queryType = schema.getQueryType()?.name;
  const mutationType = schema.getMutationType()?.name;
  const subscriptionType = schema.getSubscriptionType()?.name;
  const types = Object.values(schema.getTypeMap())
    .filter((type) => !type.name.startsWith("__"))
    .map((type) => type.name)
    .sort();
  return {
    schema: sdl,
    operations: listOperationsFromSchema(schema),
    ...(queryType ? { queryType } : {}),
    ...(mutationType ? { mutationType } : {}),
    ...(subscriptionType ? { subscriptionType } : {}),
    types,
  };
}

export interface GraphQLSubscriptionEvent {
  /** SSE event name (`next`, `complete`, `error`, or omitted). */
  event?: string;
  /** Parsed GraphQL payload for `next` events (`{ data?, errors? }`). */
  data?: unknown;
  errors?: unknown[];
  /** Raw SSE event block. */
  raw: string;
}

/** Parse GraphQL-over-SSE subscription chunks (`event: next` / `data: {...}` blocks). */
export function parseGraphQLSubscriptionSse(chunk: string): GraphQLSubscriptionEvent[] {
  if (typeof chunk !== "string" || !chunk.trim()) return [];
  const normalized = chunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const events: GraphQLSubscriptionEvent[] = [];
  for (const block of normalized.split(/\n\n+/)) {
    const dataLines: string[] = [];
    let eventName: string | undefined;
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon >= 0 ? line.slice(0, colon) : line;
      let value = colon >= 0 ? line.slice(colon + 1) : "";
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") eventName = value.trim() || undefined;
      else if (field === "data") dataLines.push(value);
    }
    if (dataLines.length === 0 && !eventName) continue;
    const rawData = dataLines.join("\n");
    let data: unknown;
    if (rawData.trim()) {
      try {
        data = JSON.parse(rawData) as unknown;
      } catch {
        data = rawData;
      }
    }
    const errors = isRecord(data) && Array.isArray(data.errors) ? (data.errors as unknown[]) : undefined;
    events.push({
      ...(eventName ? { event: eventName } : {}),
      ...(data !== undefined ? { data } : {}),
      ...(errors ? { errors } : {}),
      raw: block,
    });
  }
  return events;
}

/** Build a GraphQL subscription request payload (query + optional operationName + variables). */
export function graphQLSubscriptionPayload(
  config: Pick<GraphQLOperationConfig, "query" | "operationName">,
  variables: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    query: config.query,
    ...(config.operationName ? { operationName: config.operationName } : {}),
    variables,
  };
}

/** Validate a GraphQL response and return its `data` value (optionally at a dot path). */
export function graphQLDataAtPath(payload: unknown, responsePath?: string): unknown {
  const record = assertGraphQLResponse(payload);
  let current: unknown = record.data;
  if (!responsePath) return current;
  const path = responsePath.replace(/^data\./, "");
  for (const segment of path.split(".")) {
    if (!segment) continue;
    current = lookupPath(current, segment);
  }
  return current;
}
