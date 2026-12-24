import { DatabaseSync } from "node:sqlite";
import { buildSchema, introspectionFromSchema } from "graphql";
import { describe, expect, it, vi } from "vitest";
import type { FormAction } from "@crownforms/core";
import {
  assertGraphQLResponse,
  graphQLDataAtPath,
  graphQLIntrospectionPayload,
  graphQLQueryHash,
  graphQLRequestPayload,
  graphQLSubscriptionPayload,
  listGraphQLSchemaOperations,
  parseGraphQLIntrospection,
  parseGraphQLSubscriptionSse,
  resolveGraphQLVariables,
  validateGraphQLOperationConfig,
} from "../src/graphql";
import {
  HostResourceStore,
  collectGraphQLSubscriptionEvents,
  createHostActionExecutor,
  discoverGraphQLIntrospection,
  executeLookupSource,
  validateActionConnectorConfig,
  validateLookupSourceConfig,
} from "../src/resources";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const SEARCH_SCHEMA = `
  type Query { search(q: String!): SearchResult! }
  type SearchResult { items: [Item!]! }
  type Item { id: ID! label: String! }
`;
const SEARCH_QUERY = `query Search($q: String!) { search(q: $q) { items { id label } } }`;
const ACTION_SCHEMA = `
  type Query { ping: String }
  type Mutation {
    send(reference: String!, name: String!): SendResult!
    createCase(reference: String!, name: String!): CaseResult!
  }
  type SendResult { ok: Boolean! }
  type CaseResult { id: ID! message: String! }
`;
const SEND_QUERY = `mutation Send($reference: String!, $name: String!) { send(reference: $reference, name: $name) { ok } }`;
const CREATE_QUERY = `mutation Create($reference: String!, $name: String!) { createCase(reference: $reference, name: $name) { id message } }`;

describe("GraphQL operation validation and helpers", () => {
  it("validates query syntax, operation selection, optional SDL schema and variable templates", () => {
    expect(
      validateGraphQLOperationConfig({
        query: `  ${SEARCH_QUERY}  `,
        schema: SEARCH_SCHEMA,
        variables: { q: "x" },
        responsePath: "  search.items  ",
      }),
    ).toEqual({
      query: SEARCH_QUERY,
      schema: SEARCH_SCHEMA,
      variables: { q: "x" },
      responsePath: "search.items",
    });
    expect(() => validateGraphQLOperationConfig(null)).toThrow(/JSON object/);
    expect(() => validateGraphQLOperationConfig({})).toThrow(/non-empty query/);
    expect(() => validateGraphQLOperationConfig({ query: "   " })).toThrow(/non-empty query/);
    expect(() => validateGraphQLOperationConfig({ query: "query { " })).toThrow(/syntax error/i);
    expect(() => validateGraphQLOperationConfig({ query: "fragment F on Query { ping }" })).toThrow(
      /must contain an operation/i,
    );
    expect(() => validateGraphQLOperationConfig({ query: "query A { a } query B { b }" })).toThrow(
      /multiple operations/i,
    );
    expect(() =>
      validateGraphQLOperationConfig({ query: "query A { a } query B { b }", operationName: "B" }),
    ).not.toThrow();
    expect(() => validateGraphQLOperationConfig({ query: "query A { a }", operationName: "B" })).toThrow(/not found/i);
    expect(() =>
      validateGraphQLOperationConfig({ query: "query A { a } query A { b }", operationName: "A" }),
    ).toThrow(/defined more than once/i);
    expect(() => validateGraphQLOperationConfig({ query: SEARCH_QUERY, variables: [] })).toThrow(
      /variables must be a JSON object/i,
    );
    expect(() => validateGraphQLOperationConfig({ query: "query { missing }", schema: SEARCH_SCHEMA })).toThrow(
      /GraphQL query validation failed/,
    );
    expect(() =>
      validateGraphQLOperationConfig({ query: SEARCH_QUERY, schema: SEARCH_SCHEMA, operationName: "Other" }),
    ).toThrow(/not found/i);
    expect(() => validateGraphQLOperationConfig({ query: "query { ping }", schema: "type Query {" })).toThrow(
      /GraphQL schema error/,
    );
    expect(() =>
      validateGraphQLOperationConfig({ query: "query ($q: String!) { search(q: $q) { items { id } } }" }),
    ).not.toThrow();

    const inputs = { q: "bri", code: "X" };
    const query = { limit: 10 };
    expect(
      resolveGraphQLVariables(
        {
          query: SEARCH_QUERY,
          variables: {
            q: "{{inputs.q}}",
            limit: "{{query.limit}}",
            code: "prefix-{{inputs.code}}",
            nested: { raw: "{{inputs.q}}", list: ["{{query.limit}}", 5, true] },
          },
        },
        { inputs, query },
      ),
    ).toEqual({
      q: "bri",
      limit: 10,
      code: "prefix-X",
      nested: { raw: "bri", list: [10, 5, true] },
    });
    expect(resolveGraphQLVariables({ query: SEARCH_QUERY }, { inputs, query })).toEqual({
      q: "bri",
      code: "X",
      limit: 10,
    });
    expect(
      resolveGraphQLVariables({ query: SEARCH_QUERY, variables: { q: "{{missing}}" } }, { inputs: {}, query: {} }).q,
    ).toBeUndefined();

    expect(assertGraphQLResponse({ data: { ok: true } })).toEqual({ data: { ok: true } });
    expect(() => assertGraphQLResponse("nope")).toThrow(/not a JSON object/);
    expect(() => assertGraphQLResponse({ errors: [{ message: "Nope" }, { message: "Also bad" }] })).toThrow(
      /GraphQL returned errors: Nope; Also bad/,
    );
    expect(graphQLDataAtPath({ data: { search: { items: [1, 2] } } })).toEqual({ search: { items: [1, 2] } });
    expect(graphQLDataAtPath({ data: { search: { items: [1, 2] } } }, "search.items")).toEqual([1, 2]);
    expect(graphQLDataAtPath({ data: { search: { items: [1, 2] } } }, "data.search.items")).toEqual([1, 2]);
    expect(graphQLDataAtPath({ data: null })).toBeNull();
    expect(() => graphQLDataAtPath({ data: {}, errors: [{ message: "Denied" }] })).toThrow(/Denied/);
  });

  it("validates GET transport, persisted-query allow-lists, extensions and batch operations", () => {
    const searchHash = graphQLQueryHash(SEARCH_QUERY);
    const sendHash = graphQLQueryHash(SEND_QUERY);
    expect(searchHash).toMatch(/^[0-9a-f]{64}$/);
    expect(validateGraphQLOperationConfig({ query: SEARCH_QUERY, method: "get" })).toMatchObject({
      query: SEARCH_QUERY,
      method: "GET",
    });
    expect(() => validateGraphQLOperationConfig({ query: SEARCH_QUERY, method: "PUT" })).toThrow(/POST.*GET/);
    expect(() => validateGraphQLOperationConfig({ query: SEND_QUERY, schema: ACTION_SCHEMA, method: "GET" })).toThrow(
      /GET requests can only run query operations/,
    );
    expect(() => validateGraphQLOperationConfig({ query: 5 })).toThrow(/query must be a string/);

    const persisted = validateGraphQLOperationConfig({
      persistedQueries: { [searchHash]: SEARCH_QUERY },
      persistedQueryHash: searchHash,
      persistedQueryOnly: true,
      method: "GET",
      schema: SEARCH_SCHEMA,
    });
    expect(persisted).toMatchObject({
      query: SEARCH_QUERY,
      method: "GET",
      persistedQueryHash: searchHash,
      persistedQueryOnly: true,
    });
    expect(graphQLRequestPayload(persisted, { q: "bri" })).toEqual({
      extensions: { persistedQuery: { version: 1, sha256Hash: searchHash } },
      variables: { q: "bri" },
    });
    expect(graphQLRequestPayload(persisted, { q: "bri" })).not.toHaveProperty("query");
    expect(graphQLRequestPayload({ query: SEARCH_QUERY, operationName: "Search" }, { q: "bri" })).toEqual({
      query: SEARCH_QUERY,
      operationName: "Search",
      variables: { q: "bri" },
    });
    const autoPersisted = validateGraphQLOperationConfig({
      query: SEARCH_QUERY,
      persistedQueries: { [searchHash]: SEARCH_QUERY, [sendHash]: SEND_QUERY },
      schema: undefined,
    });
    expect(autoPersisted.persistedQueryHash).toBe(searchHash);
    expect(() =>
      validateGraphQLOperationConfig({ query: SEARCH_QUERY, persistedQueryHash: sendHash }),
    ).toThrow(/does not match the SHA-256/);
    expect(() =>
      validateGraphQLOperationConfig({
        query: SEARCH_QUERY,
        persistedQueries: { [sendHash]: SEND_QUERY },
      }),
    ).toThrow(/not in the persistedQueries allow-list/);
    expect(() =>
      validateGraphQLOperationConfig({
        persistedQueries: { [searchHash]: SEARCH_QUERY },
        persistedQueryHash: sendHash,
      }),
    ).toThrow(/not in the persistedQueries allow-list/);
    expect(() =>
      validateGraphQLOperationConfig({ persistedQueries: { ["A".repeat(64)]: SEARCH_QUERY } }),
    ).toThrow(/lowercase SHA-256/);
    expect(() =>
      validateGraphQLOperationConfig({ persistedQueries: { [searchHash]: CREATE_QUERY } }),
    ).toThrow(/does not match the SHA-256/);
    const invalidQuery = "query { ";
    expect(() =>
      validateGraphQLOperationConfig({
        persistedQueries: { [graphQLQueryHash(invalidQuery)]: invalidQuery },
      }),
    ).toThrow(/syntax error/);
    expect(() =>
      validateGraphQLOperationConfig({ query: SEARCH_QUERY, persistedQueryOnly: true }),
    ).toThrow(/persistedQueryOnly requires persistedQueryHash/);
    expect(() =>
      validateGraphQLOperationConfig({ persistedQueries: "bad" }),
    ).toThrow(/persistedQueries must be a JSON object/);

    const secondQuery = `query SearchTwo($q: String!) { search(q: $q) { items { id } } }`;
    const batch = validateGraphQLOperationConfig({
      query: SEARCH_QUERY,
      schema: SEARCH_SCHEMA,
      method: "POST",
      batch: [
        { variables: { q: "bath" }, responsePath: "search.items" },
        { query: secondQuery, variables: { q: "oxford" }, operationName: "SearchTwo" },
      ],
      persistedQueries: { [searchHash]: SEARCH_QUERY, [graphQLQueryHash(secondQuery)]: secondQuery },
    });
    expect(batch.batch).toEqual([
      { variables: { q: "bath" }, responsePath: "search.items" },
      { query: secondQuery, operationName: "SearchTwo", variables: { q: "oxford" } },
    ]);
    expect(() => validateGraphQLOperationConfig({ query: SEARCH_QUERY, batch: [] })).toThrow(/non-empty array/);
    expect(() => validateGraphQLOperationConfig({ query: SEARCH_QUERY, batch: ["x"] })).toThrow(/must be a JSON object/);
    expect(() =>
      validateGraphQLOperationConfig({
        query: SEARCH_QUERY,
        schema: SEARCH_SCHEMA,
        batch: [{ query: "query { missing }" }],
      }),
    ).toThrow(/validation failed/);
    expect(() =>
      validateGraphQLOperationConfig({ query: SEARCH_QUERY, method: "GET", batch: [{ variables: {} }] }),
    ).toThrow(/GET requests cannot include batch/);
    expect(() =>
      validateGraphQLOperationConfig({
        persistedQueries: { [searchHash]: SEARCH_QUERY },
        persistedQueryHash: searchHash,
        persistedQueryOnly: true,
        batch: [{ variables: {} }],
      }),
    ).toThrow(/persistedQueryOnly cannot be combined with batch/);
    expect(() =>
      validateGraphQLOperationConfig({
        query: SEARCH_QUERY,
        persistedQueries: { [searchHash]: SEARCH_QUERY },
        batch: [{ query: "query Other { ping }" }],
      }),
    ).toThrow(/batch operation 1 query is not in the persistedQueries allow-list/);
  });
});

describe("GraphQL lookup source adapter", () => {
  it("validates config, sends a POST query with templated variables, maps response paths, caches and fails on GraphQL errors", async () => {
    const config = {
      url: "https://graphql.mock/graphql",
      allowPrivate: true,
      headers: { "x-static": "1" },
      auth: { type: "bearer", token: "graphql-token" },
      displayField: "label",
      valueField: "id",
      cacheSeconds: 60,
      graphql: {
        query: SEARCH_QUERY,
        schema: SEARCH_SCHEMA,
        variables: { q: "{{inputs.q}}" },
        responsePath: "search.items",
      },
    };
    expect(() => validateLookupSourceConfig("http", config)).not.toThrow();
    expect(() =>
      validateLookupSourceConfig("http", { ...config, graphql: { query: "query { " } }),
    ).toThrow(/syntax error/i);
    expect(() =>
      validateLookupSourceConfig("http", { ...config, graphql: { query: "query { nope }", schema: SEARCH_SCHEMA } }),
    ).toThrow(/validation failed/i);

    const calls: Array<{ url: string; method?: string; headers: Record<string, string>; body: unknown }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      calls.push({
        url: String(input),
        ...(init?.method ? { method: init.method } : {}),
        headers,
        body: JSON.parse(String(init?.body ?? "{}")) as unknown,
      });
      return jsonResponse({
        data: { search: { items: [{ id: "b1", label: "Bristol" }, { id: "b2", label: "Bath" }] } },
      });
    });
    const fetchImpl = fetchMock as unknown as typeof fetch;
    const cache = new Map();
    const source = {
      id: "graphql-search",
      name: "GraphQL search",
      type: "http" as const,
      aliases: [],
      config,
      enabled: true,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    };
    const first = await executeLookupSource(
      source,
      { inputs: { q: "bri" } },
      { db: undefined, fetchImpl, cache },
    );
    expect(first).toMatchObject([
      { label: "Bristol", value: "b1" },
      { label: "Bath", value: "b2" },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: "https://graphql.mock/graphql",
      method: "POST",
      body: { query: SEARCH_QUERY, variables: { q: "bri" } },
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "x-static": "1",
        authorization: "Bearer graphql-token",
      },
    });

    // Repeated inputs are served from the resource cache.
    await executeLookupSource(source, { inputs: { q: "bri" } }, { db: undefined, fetchImpl, cache });
    expect(calls).toHaveLength(1);
    await executeLookupSource(source, { inputs: { q: "lon" } }, { db: undefined, fetchImpl, cache });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toMatchObject({ query: SEARCH_QUERY, variables: { q: "lon" } });

    fetchMock.mockResolvedValueOnce(
      jsonResponse({ data: null, errors: [{ message: "Denied" }, { message: "Bad filter" }] }),
    );
    await expect(
      executeLookupSource(source, { inputs: { q: "oops" } }, { db: undefined, fetchImpl }),
    ).rejects.toThrow(/GraphQL returned errors: Denied; Bad filter/);
  });

  it("passes inputs directly as variables when no variables map is configured", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body ?? "{}"))).toEqual({
        query: SEARCH_QUERY,
        variables: { q: "bri", limit: 2 },
      });
      return jsonResponse({ data: { search: { items: [{ id: "b1", label: "Bristol" }] } } });
    }) as unknown as typeof fetch;
    const choices = await executeLookupSource(
      {
        id: "graphql-direct",
        name: "GraphQL direct",
        type: "http",
        aliases: [],
        config: {
          url: "https://graphql.mock/graphql",
          allowPrivate: true,
          graphql: { query: SEARCH_QUERY, schema: SEARCH_SCHEMA, responsePath: "search.items" },
        },
        enabled: true,
        createdAt: "2026-12-24T00:00:00.000Z",
        updatedAt: "2026-12-24T00:00:00.000Z",
      },
      { inputs: { q: "bri" }, query: { limit: 2 } },
      { db: undefined, fetchImpl },
    );
    expect(choices).toMatchObject([{ label: "Bristol", value: "b1" }]);
  });

  it("supports GraphQL GET transport and persisted-query allow-lists for lookups", async () => {
    const hash = graphQLQueryHash(SEARCH_QUERY);
    const calls: Array<{ url: URL; method?: string; headers: Record<string, string>; body?: string }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: input instanceof URL ? input : new URL(String(input)),
        ...(init?.method ? { method: init.method } : {}),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      return jsonResponse({ data: { search: { items: [{ id: "b1", label: "Bristol" }] } } });
    }) as unknown as typeof fetch;
    const persistedSource = {
      id: "graphql-get-persisted",
      name: "GraphQL GET persisted",
      type: "http" as const,
      aliases: [],
      config: {
        url: "https://graphql.mock/graphql",
        allowPrivate: true,
        headers: { "x-static": "1" },
        auth: { type: "bearer", token: "graphql-get-token" },
        displayField: "label",
        valueField: "id",
        cacheSeconds: 60,
        graphql: {
          persistedQueries: { [hash]: SEARCH_QUERY },
          persistedQueryHash: hash,
          persistedQueryOnly: true,
          method: "GET",
          variables: { q: "{{inputs.q}}" },
          responsePath: "search.items",
        },
      },
      enabled: true,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    };
    expect(() => validateLookupSourceConfig("http", persistedSource.config)).not.toThrow();
    const cache = new Map();
    const persistedChoices = await executeLookupSource(
      persistedSource,
      { inputs: { q: "bri" } },
      { db: undefined, fetchImpl, cache },
    );
    expect(persistedChoices).toMatchObject([{ label: "Bristol", value: "b1" }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "GET",
      headers: {
        accept: "application/json",
        "x-static": "1",
        authorization: "Bearer graphql-get-token",
      },
    });
    expect(calls[0]!.body).toBeUndefined();
    expect(calls[0]!.url.pathname).toBe("/graphql");
    expect(calls[0]!.url.searchParams.get("query")).toBeNull();
    expect(calls[0]!.url.searchParams.get("variables")).toBe('{"q":"bri"}');
    expect(JSON.parse(calls[0]!.url.searchParams.get("extensions") ?? "{}")).toEqual({
      persistedQuery: { version: 1, sha256Hash: hash },
    });
    await executeLookupSource(persistedSource, { inputs: { q: "bri" } }, { db: undefined, fetchImpl, cache });
    expect(calls).toHaveLength(1);

    const plainGetSource = {
      ...persistedSource,
      id: "graphql-get-plain",
      config: {
        url: "https://graphql.mock/graphql",
        allowPrivate: true,
        displayField: "label",
        valueField: "id",
        graphql: {
          query: SEARCH_QUERY,
          schema: SEARCH_SCHEMA,
          variables: { q: "{{inputs.q}}" },
          responsePath: "search.items",
          method: "GET",
        },
      },
    };
    await executeLookupSource(plainGetSource, { inputs: { q: "bri" } }, { db: undefined, fetchImpl });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ method: "GET" });
    expect(calls[1]!.url.searchParams.get("query")).toBe(SEARCH_QUERY);
    expect(calls[1]!.url.searchParams.get("variables")).toBe('{"q":"bri"}');
    expect(calls[1]!.url.searchParams.has("extensions")).toBe(false);
  });

  it("batches GraphQL lookup operations into one POST array request and validates every result", async () => {
    const secondQuery = `query SearchTwo($q: String!) { search(q: $q) { items { id label } } }`;
    const calls: Array<{ body: unknown; url: string; method?: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        ...(init?.method ? { method: init.method } : {}),
        body: JSON.parse(String(init?.body ?? "{}")) as unknown,
      });
      return jsonResponse([
        { data: { search: { items: [{ id: "b1", label: "Bristol" }] } } },
        { data: { search: { items: [{ id: "b2", label: "Bath" }] } } },
        { data: { search: { items: [{ id: "b3", label: "Oxford" }] } } },
      ]);
    });
    const fetchImpl = fetchMock as unknown as typeof fetch;
    const source = {
      id: "graphql-batch",
      name: "GraphQL batch",
      type: "http" as const,
      aliases: [],
      config: {
        url: "https://graphql.mock/graphql",
        allowPrivate: true,
        displayField: "label",
        valueField: "id",
        graphql: {
          query: SEARCH_QUERY,
          schema: SEARCH_SCHEMA,
          variables: { q: "{{inputs.q}}" },
          responsePath: "search.items",
          batch: [
            { variables: { q: "bath" } },
            { query: secondQuery, variables: { q: "oxford" }, responsePath: "search.items" },
          ],
        },
      },
      enabled: true,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    };
    expect(() => validateLookupSourceConfig("http", source.config)).not.toThrow();
    const choices = await executeLookupSource(source, { inputs: { q: "bri" } }, { db: undefined, fetchImpl });
    expect(choices).toMatchObject([
      { label: "Bristol", value: "b1" },
      { label: "Bath", value: "b2" },
      { label: "Oxford", value: "b3" },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: "https://graphql.mock/graphql", method: "POST" });
    expect(calls[0]!.body).toEqual([
      { query: SEARCH_QUERY, variables: { q: "bri" } },
      { query: SEARCH_QUERY, variables: { q: "bath" } },
      { query: secondQuery, variables: { q: "oxford" } },
    ]);

    fetchMock.mockResolvedValueOnce(
      jsonResponse([
        { data: { search: { items: [] } } },
        { data: null, errors: [{ message: "Bath unavailable" }] },
        { data: { search: { items: [] } } },
      ]),
    );
    await expect(
      executeLookupSource(source, { inputs: { q: "bri" } }, { db: undefined, fetchImpl }),
    ).rejects.toThrow(/GraphQL batch returned errors: Bath unavailable/);
    fetchMock.mockResolvedValueOnce(jsonResponse([{ data: { search: { items: [] } } }]));
    await expect(
      executeLookupSource(source, { inputs: { q: "bri" } }, { db: undefined, fetchImpl }),
    ).rejects.toThrow(/expected 3 results, got 1/);
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { search: { items: [] } } }));
    await expect(
      executeLookupSource(source, { inputs: { q: "bri" } }, { db: undefined, fetchImpl }),
    ).rejects.toThrow(/must be a JSON array/);
  });
});

describe("GraphQL action connector adapter", () => {
  it("runs HTTP and submit GraphQL connectors, maps submit responses, previews safely and throws on GraphQL errors", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const resources = new HostResourceStore(db);
      const now = "2026-12-24T12:00:00.000Z";
      const httpConfig = {
        baseUrl: "https://graphql.mock/graphql",
        allowPrivate: true,
        headers: { "x-trace": "1" },
        auth: { type: "bearer", token: "secret-token" },
        graphql: { query: SEND_QUERY, schema: ACTION_SCHEMA, variables: { reference: "REF-1" } },
      };
      const submitConfig = {
        baseUrl: "https://graphql.mock/graphql",
        allowPrivate: true,
        graphql: { query: CREATE_QUERY, schema: ACTION_SCHEMA },
      };
      const invalidConfig = {
        ...httpConfig,
        graphql: { query: "mutation { send { ok } }", schema: ACTION_SCHEMA },
      };
      expect(() => validateActionConnectorConfig("http", httpConfig)).not.toThrow();
      expect(() => validateActionConnectorConfig("submit", submitConfig)).not.toThrow();
      expect(() => validateActionConnectorConfig("http", invalidConfig)).toThrow(/validation failed/i);
      resources.saveActionConnector(
        { id: "gql-http", name: "GraphQL notify", type: "http", aliases: [], config: httpConfig, enabled: true },
        now,
      );
      resources.saveActionConnector(
        { id: "gql-submit", name: "GraphQL submit", type: "submit", aliases: [], config: submitConfig, enabled: true },
        now,
      );

      const calls: Array<{ url: string; method?: string; headers: Record<string, string>; body: unknown }> = [];
      const responses: Response[] = [
        jsonResponse({ data: { send: { ok: true } } }),
        jsonResponse({ data: { createCase: { id: "CASE-123", message: "Created" } } }),
        jsonResponse({ data: null, errors: [{ message: "Name required" }] }),
      ];
      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          ...(init?.method ? { method: init.method } : {}),
          headers: Object.fromEntries(new Headers(init?.headers).entries()),
          body: JSON.parse(String(init?.body ?? "{}")) as unknown,
        });
        return responses.shift() ?? jsonResponse({ data: {} });
      }) as unknown as typeof fetch;
      const executor = createHostActionExecutor({ resources, fetchImpl });
      const context = {
        definition: { format: "crownforms/form" as const, version: "1.0" as const, id: "f", name: "f", title: "Form", sections: [] },
        payload: {
          formId: "f",
          name: "f",
          title: "Form",
          values: { name: "Ada" },
          tokens: {},
          valid: true,
          submittedAt: now,
          reference: "REF-9",
        },
      };
      const action: FormAction = {
        id: "notify",
        type: "http",
        title: "Notify",
        connector: "gql-http",
        config: { variables: { name: "Ada" } },
      };
      await executor.executeActionWithConnector(action, context);
      expect(calls[0]).toMatchObject({
        url: "https://graphql.mock/graphql",
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "x-trace": "1",
          authorization: "Bearer secret-token",
        },
        body: { query: SEND_QUERY, variables: { reference: "REF-1", name: "Ada" } },
      });

      // Submit connector defaults variables to submitted values/reference/formId and maps the GraphQL response.
      const submitAction: FormAction = {
        id: "create",
        type: "submit",
        title: "Create case",
        connector: "gql-submit",
        config: { responseMapping: { reference: "data.createCase.id", message: "data.createCase.message" } },
      };
      const result = await executor.executeActionWithConnector(submitAction, context);
      expect(calls[1]).toMatchObject({
        url: "https://graphql.mock/graphql",
        method: "POST",
        body: {
          query: CREATE_QUERY,
          variables: { name: "Ada", reference: "REF-9", formId: "f" },
        },
      });
      expect(result).toEqual({
        tokens: { reference: "CASE-123", message: "Created" },
        confirmation: { reference: "CASE-123", message: "Created" },
      });

      // Action-level query override is validated against the connector schema.
      await expect(
        executor.executeActionWithConnector(
          { ...action, config: { query: "mutation { unknownField }" } },
          context,
        ),
      ).rejects.toThrow(/GraphQL query validation failed/);

      // GraphQL errors from the server fail the action with a clear message.
      await expect(executor.executeActionWithConnector(submitAction, context)).rejects.toThrow(
        /GraphQL connector returned errors: Name required/,
      );

      const preview = executor.previewAction(
        resources.getActionConnector("gql-http")!,
        action,
        { values: { name: "Ada" }, reference: "REF-2" },
      );
      expect(preview.preview).toMatchObject({
        method: "POST",
        url: "https://graphql.mock/graphql",
        auth: { type: "bearer" },
        body: { query: SEND_QUERY, variables: { reference: "REF-1", name: "Ada" } },
      });
      expect(JSON.stringify(preview)).not.toContain("secret-token");
    } finally {
      db.close();
    }
  });

  it("runs GET, persisted-query allow-list and batch GraphQL action operations", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const resources = new HostResourceStore(db);
      const now = "2026-12-24T12:00:00.000Z";
      const searchHash = graphQLQueryHash(SEARCH_QUERY);
      const batchQuery = `mutation BatchCreate($reference: String!, $name: String!) { createCase(reference: $reference, name: $name) { id message } }`;
      resources.saveActionConnector(
        {
          id: "gql-get",
          name: "GraphQL GET submit",
          type: "submit",
          aliases: [],
          enabled: true,
          config: {
            baseUrl: "https://graphql.mock/graphql",
            allowPrivate: true,
            headers: { "x-trace": "1" },
            auth: { type: "bearer", token: "get-token" },
            graphql: {
              persistedQueries: { [searchHash]: SEARCH_QUERY },
              persistedQueryHash: searchHash,
              persistedQueryOnly: true,
              method: "GET",
              variables: { q: "bri" },
              responsePath: "search.items",
            },
          },
        },
        now,
      );
      resources.saveActionConnector(
        {
          id: "gql-batch",
          name: "GraphQL batch submit",
          type: "submit",
          aliases: [],
          enabled: true,
          config: {
            baseUrl: "https://graphql.mock/graphql",
            allowPrivate: true,
            graphql: {
              query: batchQuery,
              schema: ACTION_SCHEMA,
              variables: { reference: "REF-1", name: "One" },
              batch: [{ variables: { reference: "REF-2", name: "Two" } }],
            },
          },
        },
        now,
      );
      resources.saveActionConnector(
        {
          id: "gql-allow",
          name: "GraphQL allow-list",
          type: "http",
          aliases: [],
          enabled: true,
          config: {
            baseUrl: "https://graphql.mock/graphql",
            allowPrivate: true,
            graphql: {
              query: SEARCH_QUERY,
              persistedQueries: { [searchHash]: SEARCH_QUERY },
              method: "GET",
            },
          },
        },
        now,
      );
      const calls: Array<{
        url: URL;
        method?: string;
        headers: Record<string, string>;
        body?: string;
      }> = [];
      const responses: Response[] = [
        jsonResponse({ data: { search: { items: [{ id: "b1", label: "Bristol" }] } } }),
        jsonResponse([
          { data: { createCase: { id: "CASE-1", message: "First" } } },
          { data: { createCase: { id: "CASE-2", message: "Second" } } },
        ]),
        jsonResponse([
          { data: { createCase: { id: "CASE-1", message: "First" } } },
          { data: null, errors: [{ message: "Second failed" }] },
        ]),
      ];
      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: input instanceof URL ? input : new URL(String(input)),
          ...(init?.method ? { method: init.method } : {}),
          headers: Object.fromEntries(new Headers(init?.headers).entries()),
          ...(typeof init?.body === "string" ? { body: init.body } : {}),
        });
        return responses.shift() ?? jsonResponse({});
      }) as unknown as typeof fetch;
      const executor = createHostActionExecutor({ resources, fetchImpl });
      const context = {
        definition: { format: "crownforms/form" as const, version: "1.0" as const, id: "f", name: "f", title: "Form", sections: [] },
        payload: {
          formId: "f",
          name: "f",
          title: "Form",
          values: { name: "Ada" },
          tokens: {},
          valid: true,
          submittedAt: now,
          reference: "REF-9",
        },
      };
      const getAction: FormAction = {
        id: "lookup",
        type: "submit",
        title: "Lookup",
        connector: "gql-get",
        config: { responseMapping: { message: "data.search.items.0.label" } },
      };
      const getResult = await executor.executeActionWithConnector(getAction, context);
      expect(getResult).toEqual({
        tokens: { message: "Bristol" },
        confirmation: { message: "Bristol" },
      });
      expect(calls[0]).toMatchObject({
        method: "GET",
        headers: {
          accept: "application/json",
          "x-trace": "1",
          authorization: "Bearer get-token",
        },
      });
      expect(calls[0]!.body).toBeUndefined();
      expect(calls[0]!.url.searchParams.get("query")).toBeNull();
      expect(calls[0]!.url.searchParams.get("variables")).toBe('{"q":"bri"}');
      expect(JSON.parse(calls[0]!.url.searchParams.get("extensions") ?? "{}")).toEqual({
        persistedQuery: { version: 1, sha256Hash: searchHash },
      });

      const getPreview = executor.previewAction(resources.getActionConnector("gql-get")!, getAction, {
        values: {},
        reference: "REF-1",
      });
      expect(getPreview.preview).toMatchObject({
        method: "GET",
        auth: { type: "bearer" },
        headers: { "x-trace": "1" },
      });
      const previewUrl = new URL(String((getPreview.preview as Record<string, unknown>).url));
      expect(previewUrl.searchParams.get("extensions")).toContain(searchHash);
      expect((getPreview.preview as Record<string, unknown>).body).toBeUndefined();
      expect(JSON.stringify(getPreview)).not.toContain("get-token");

      const batchAction: FormAction = {
        id: "batch",
        type: "submit",
        title: "Batch",
        connector: "gql-batch",
        config: {
          variables: { name: "Ada" },
          responseMapping: {
            reference: "1.data.createCase.id",
            message: "1.data.createCase.message",
            firstId: "0.data.createCase.id",
          },
        },
      };
      const batchResult = await executor.executeActionWithConnector(batchAction, context);
      expect(calls[1]).toMatchObject({
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
      });
      expect(JSON.parse(calls[1]!.body ?? "null")).toEqual([
        { query: batchQuery, variables: { reference: "REF-1", name: "Ada" } },
        { query: batchQuery, variables: { reference: "REF-2", name: "Two" } },
      ]);
      expect(batchResult).toEqual({
        tokens: { reference: "CASE-2", message: "Second", firstId: "CASE-1" },
        values: { firstId: "CASE-1" },
        confirmation: { reference: "CASE-2", message: "Second" },
      });

      await expect(executor.executeActionWithConnector(batchAction, context)).rejects.toThrow(
        /GraphQL connector returned errors: Second failed/,
      );

      const allowAction: FormAction = {
        id: "allow",
        type: "http",
        title: "Allow",
        connector: "gql-allow",
        config: { query: "query Other { ping }" },
      };
      await expect(executor.executeActionWithConnector(allowAction, context)).rejects.toThrow(
        /not in the persistedQueries allow-list/,
      );
    } finally {
      db.close();
    }
  });
});

describe("GraphQL introspection import and subscription event stream", () => {
  const SCHEMA = `
    """Root queries"""
    type Query {
      """Search customers"""
      search(q: String!, limit: Int = 10): [Customer!]!
      ping: String
    }
    type Mutation {
      createCase(reference: String!): CaseResult!
    }
    type Subscription {
      caseUpdated(reference: String!): CaseUpdate!
    }
    type Customer { id: ID! label: String! }
    type CaseResult { id: ID! message: String }
    type CaseUpdate { id: ID! status: String! }
  `;

  it("converts introspection responses into SDL, operation metadata and validates errors", () => {
    const payload = graphQLIntrospectionPayload();
    expect(payload.query).toContain("__schema");
    expect(payload.query).toContain("subscriptionType");

    const schema = buildSchema(SCHEMA);
    const result = parseGraphQLIntrospection({ data: introspectionFromSchema(schema) });
    expect(result.queryType).toBe("Query");
    expect(result.mutationType).toBe("Mutation");
    expect(result.subscriptionType).toBe("Subscription");
    expect(result.schema).toContain("type Query");
    expect(result.schema).toContain("search(q: String!, limit: Int = 10): [Customer!]!");
    expect(result.types).toEqual(
      expect.arrayContaining(["Query", "Mutation", "Subscription", "Customer", "CaseUpdate"]),
    );
    const search = result.operations.find((operation) => operation.kind === "query" && operation.name === "search");
    expect(search).toMatchObject({
      description: "Search customers",
      deprecated: false,
      returnType: "[Customer!]!",
      arguments: [
        { name: "q", type: "String!" },
        { name: "limit", type: "Int", defaultValue: "10" },
      ],
    });
    expect(result.operations.map((operation) => `${operation.kind}:${operation.name}`)).toEqual([
      "query:search",
      "query:ping",
      "mutation:createCase",
      "subscription:caseUpdated",
    ]);
    // The printed SDL is usable as graphql.schema for validation.
    expect(
      validateGraphQLOperationConfig({
        query: "query Search($q: String!) { search(q: $q) { id label } }",
        schema: result.schema,
      }).schema,
    ).toContain("type Query");
    // Direct __schema payload (without data wrapper) is accepted too.
    expect(parseGraphQLIntrospection({ __schema: (introspectionFromSchema(schema) as { __schema: unknown }).__schema }).queryType).toBe("Query");
    expect(listGraphQLSchemaOperations(SCHEMA).filter((operation) => operation.kind === "mutation")).toHaveLength(1);
    expect(listGraphQLSchemaOperations("type Query { ping: String }")).toEqual([
      { kind: "query", name: "ping", deprecated: false, arguments: [], returnType: "String" },
    ]);
    expect(listGraphQLSchemaOperations("")).toEqual([]);

    expect(() => parseGraphQLIntrospection("nope")).toThrow(/must be a JSON object/);
    expect(() => parseGraphQLIntrospection({ data: { __schema: null } })).toThrow(/missing __schema/);
    expect(() => parseGraphQLIntrospection({ data: { __schema: { types: [] } } })).toThrow(/introspection result is invalid/);
    expect(() =>
      parseGraphQLIntrospection({ data: { __schema: null }, errors: [{ message: "Introspection is disabled" }] }),
    ).toThrow(/returned errors: Introspection is disabled/);
    expect(() => parseGraphQLIntrospection({ data: null, errors: [] })).toThrow(/missing __schema/);
  });

  it("discovers GraphQL schemas through a POST introspection request", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return jsonResponse({ data: introspectionFromSchema(buildSchema(SCHEMA)) });
    }) as unknown as typeof fetch;
    const result = await discoverGraphQLIntrospection(
      {
        url: "https://graphql.mock/graphql",
        headers: { "x-test": "1" },
        allowPrivate: true,
      },
      { fetchImpl },
    );
    expect(result.operations.map((operation) => operation.name)).toContain("search");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://graphql.mock/graphql");
    expect(calls[0]!.init.method).toBe("POST");
    expect(new Headers(calls[0]!.init.headers).get("content-type")).toBe("application/json");
    expect(new Headers(calls[0]!.init.headers).get("x-test")).toBe("1");
    expect(JSON.parse(String(calls[0]!.init.body)).query).toContain("__schema");

    await expect(discoverGraphQLIntrospection({ url: "" })).rejects.toThrow(/requires a service URL/);
    await expect(discoverGraphQLIntrospection({ url: "not a url" })).rejects.toThrow(/URL is invalid/);
    await expect(discoverGraphQLIntrospection({ url: "ftp://x" })).rejects.toThrow(/http or https/);
    await expect(
      discoverGraphQLIntrospection(
        { url: "https://graphql.mock/graphql", allowPrivate: true },
        { fetchImpl: vi.fn(async () => new Response("not json", { status: 200 })) as unknown as typeof fetch },
      ),
    ).rejects.toThrow(/not valid JSON/);
  });

  it("parses GraphQL SSE events and collects subscription events from a streaming response", async () => {
    const events = parseGraphQLSubscriptionSse(
      [
        ": keep-alive",
        "",
        "event: next",
        'data: {"data":{"caseUpdated":{"id":"1","status":"open"}}}',
        "",
        "event: next",
        "data: {\"data\":{\"caseUpdated\":{\"id\":\"1\",",
        "data: \"status\":\"closed\"}}}",
        "",
        "event: complete",
        "",
      ].join("\n"),
    );
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({ event: "next", data: { data: { caseUpdated: { id: "1", status: "open" } } } });
    expect(events[1]!.data).toEqual({ data: { caseUpdated: { id: "1", status: "closed" } } });
    expect(events[2]!.event).toBe("complete");
    expect(parseGraphQLSubscriptionSse("")).toEqual([]);

    const subscription = `subscription CaseUpdated($reference: String!) { caseUpdated(reference: $reference) { id status } }`;
    expect(
      graphQLSubscriptionPayload({ query: subscription, operationName: "CaseUpdated" }, { reference: "REF-1" }),
    ).toEqual({ query: subscription, operationName: "CaseUpdated", variables: { reference: "REF-1" } });

    const encoder = new TextEncoder();
    const sseBody = [
      'event: next\ndata: {"data":{"caseUpdated":{"id":"1","status":"open"}}}\n\n',
      'event: next\ndata: {"data":{"caseUpdated":{"id":"1","status":"closed"}}}\n\n',
      'event: next\ndata: {"data":{"caseUpdated":{"id":"1","status":"third"}}}\n\n',
      "event: complete\n\n",
    ];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of sseBody) controller.enqueue(encoder.encode(chunk));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const collected = await collectGraphQLSubscriptionEvents({
      url: "https://graphql.mock/subscriptions",
      allowPrivate: true,
      query: subscription,
      operationName: "CaseUpdated",
      variables: { reference: "REF-1" },
      maxEvents: 2,
      fetchImpl,
    });
    expect(collected).toHaveLength(2);
    expect(collected[0]!.data).toEqual({ data: { caseUpdated: { id: "1", status: "open" } } });
    expect(collected[1]!.data).toEqual({ data: { caseUpdated: { id: "1", status: "closed" } } });
    const init = (fetchImpl as unknown as { mock: { calls: Array<[unknown, RequestInit]> } }).mock.calls[0]![1]!;
    expect(new Headers(init.headers).get("accept")).toBe("text/event-stream");
    expect(JSON.parse(String(init.body))).toEqual({
      query: subscription,
      operationName: "CaseUpdated",
      variables: { reference: "REF-1" },
    });

    const errorFetch = vi.fn(async () =>
      new Response('event: next\ndata: {"errors":[{"message":"Subscription failed"}]}\n\n', {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    ) as unknown as typeof fetch;
    await expect(
      collectGraphQLSubscriptionEvents({
        url: "https://graphql.mock/subscriptions",
      allowPrivate: true,
        query: subscription,
        variables: { reference: "REF-1" },
        fetchImpl: errorFetch,
      }),
    ).rejects.toThrow(/returned errors: Subscription failed/);

    await expect(
      collectGraphQLSubscriptionEvents({ url: "", query: subscription }),
    ).rejects.toThrow(/requires a URL/);
    await expect(
      collectGraphQLSubscriptionEvents({ url: "https://graphql.mock/s",
        allowPrivate: true, query: "" }),
    ).rejects.toThrow(/requires a query/);
    await expect(
      collectGraphQLSubscriptionEvents({ url: "https://graphql.mock/s",
        allowPrivate: true, query: "subscription {" }),
    ).rejects.toThrow(/syntax error/);
    await expect(
      collectGraphQLSubscriptionEvents({ url: "https://graphql.mock/s",
        allowPrivate: true, query: "query Q { ping }" }),
    ).rejects.toThrow(/must be a subscription operation/);
    await expect(
      collectGraphQLSubscriptionEvents({
        url: "https://graphql.mock/s",
        allowPrivate: true,
        query: "subscription A { a } subscription B { b }",
      }),
    ).rejects.toThrow(/defines multiple operations/);
    await expect(
      collectGraphQLSubscriptionEvents({
        url: "https://graphql.mock/s",
        allowPrivate: true,
        query: "subscription A { a }",
        operationName: "Missing",
      }),
    ).rejects.toThrow(/not found exactly once/);
    await expect(
      collectGraphQLSubscriptionEvents({
        url: "https://graphql.mock/s",
        allowPrivate: true,
        query: subscription,
        fetchImpl: vi.fn(async () => new Response("bad", { status: 500 })) as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/failed \(500\)/);
    await expect(
      collectGraphQLSubscriptionEvents({
        url: "https://graphql.mock/s",
        allowPrivate: true,
        query: subscription,
        fetchImpl: vi.fn(async () => new Response(null, { status: 200 })) as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/did not include an event stream/);
  });
});
