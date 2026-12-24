import { createHash } from "node:crypto";
import http from "node:http";
import { buildSchema, introspectionFromSchema } from "graphql";
import { expect, test } from "@playwright/test";

const BASE_URL = "http://127.0.0.1:3102";
const SCHEMA = `
  type Query { search(q: String!): SearchResult! }
  type Mutation { createCase(reference: String!, name: String!): CaseResult! }
  type SearchResult { items: [Item!]! }
  type Item { id: ID! label: String! }
  type CaseResult { id: ID! message: String! }
`;
const SEARCH_QUERY = `query Search($q: String!) { search(q: $q) { items { id label } } }`;
const CREATE_QUERY = `mutation Create($reference: String!, $name: String!) { createCase(reference: $reference, name: $name) { id message } }`;
const SEARCH_QUERY_HASH = createHash("sha256").update(SEARCH_QUERY).digest("hex");

type MockGraphQLBody = {
  query?: string;
  variables?: Record<string, unknown>;
  extensions?: { persistedQuery?: { sha256Hash?: string } };
};

test.describe("GraphQL lookup and connector adapter", () => {
  test("validates GraphQL configs, executes lookup GET/batch operations and previews a GraphQL connector", async ({
    page,
  }) => {
    const requests: Array<{
      method: string;
      url: URL;
      body: MockGraphQLBody | MockGraphQLBody[];
      auth: string | null;
    }> = [];
    const respondFor = (body: MockGraphQLBody) => {
      if (body.query?.includes("__schema")) {
        return { data: introspectionFromSchema(buildSchema(SCHEMA)) };
      }
      if (body.query?.includes("search") || body.extensions?.persistedQuery?.sha256Hash) {
        if (body.variables?.q === "bad") {
          return { data: null, errors: [{ message: "Search is unavailable" }] };
        }
        return {
          data: { search: { items: [{ id: "bri", label: "Bristol" }, { id: "lon", label: "London" }] } },
        };
      }
      return { data: { createCase: { id: "CASE-777", message: "Created via GQL" } } };
    };
    const server = http.createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/graphql" || (request.method !== "POST" && request.method !== "GET")) {
        response.writeHead(404, { "content-type": "text/plain" });
        response.end("not found");
        return;
      }
      const finish = (parsed: MockGraphQLBody | MockGraphQLBody[]) => {
        requests.push({ method: request.method ?? "GET", url, body: parsed, auth: request.headers.authorization ?? null });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(Array.isArray(parsed) ? parsed.map(respondFor) : respondFor(parsed)));
      };
      if (request.method === "GET") {
        const variables = url.searchParams.get("variables");
        const extensions = url.searchParams.get("extensions");
        finish({
          ...(url.searchParams.get("query") ? { query: url.searchParams.get("query")! } : {}),
          ...(variables ? { variables: JSON.parse(variables) as Record<string, unknown> } : {}),
          ...(extensions ? { extensions: JSON.parse(extensions) as MockGraphQLBody["extensions"] } : {}),
        });
        return;
      }
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as
          | MockGraphQLBody
          | MockGraphQLBody[];
        finish(parsed);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Mock GraphQL server did not bind a port.");
    const endpoint = `http://127.0.0.1:${address.port}/graphql`;
    try {
      const login = await page.request.post(`${BASE_URL}/admin/api/login`, {
        data: { displayName: "GraphQL e2e", globalAdmin: true },
      });
      expect(login.ok()).toBeTruthy();

      const lookupConfig = {
        url: endpoint,
        allowPrivate: true,
        auth: { type: "bearer", token: "e2e-gql-token" },
        displayField: "label",
        valueField: "id",
        graphql: {
          query: SEARCH_QUERY,
          schema: SCHEMA,
          variables: { q: "{{inputs.q}}" },
          responsePath: "search.items",
        },
      };
      const saveLookup = await page.request.put(`${BASE_URL}/admin/api/lookups/gql-e2e`, {
        data: { name: "GraphQL E2E Lookup", type: "http", enabled: true, config: lookupConfig },
      });
      expect(saveLookup.status()).toBe(200);
      const saveText = await saveLookup.text();
      expect(saveText).not.toContain("e2e-gql-token");
      expect(saveText).toContain('"token":"***"');

      const lookupTest = await page.request.post(`${BASE_URL}/admin/api/lookups/gql-e2e/test`, {
        data: { inputs: { q: "bri" } },
      });
      expect(lookupTest.status()).toBe(200);
      expect(await lookupTest.json()).toMatchObject({
        choices: [
          { label: "Bristol", value: "bri" },
          { label: "London", value: "lon" },
        ],
      });
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        auth: "Bearer e2e-gql-token",
        body: { query: SEARCH_QUERY, variables: { q: "bri" } },
      });

      const lookupError = await page.request.post(`${BASE_URL}/admin/api/lookups/gql-e2e/test`, {
        data: { inputs: { q: "bad" } },
      });
      expect(lookupError.status()).toBe(502);
      expect(((await lookupError.json()) as { error: { message: string } }).error.message).toMatch(
        /GraphQL returned errors: Search is unavailable/,
      );

      // Introspection discovery route imports the schema SDL and operation metadata.
      const introspectionResponse = await page.request.post(
        `${BASE_URL}/admin/api/lookups/gql-e2e/graphql-introspection`,
      );
      expect(introspectionResponse.status()).toBe(200);
      const introspectionBody = (await introspectionResponse.json()) as {
        introspection: {
          schema: string;
          queryType: string;
          mutationType: string;
          operations: Array<{ kind: string; name: string; arguments: Array<{ name: string; type: string }> }>;
          types: string[];
        };
      };
      expect(introspectionBody.introspection).toMatchObject({
        queryType: "Query",
        mutationType: "Mutation",
      });
      expect(introspectionBody.introspection.schema).toContain("type Query");
      expect(introspectionBody.introspection.schema).toContain("search(q: String!): SearchResult!");
      expect(introspectionBody.introspection.operations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "query", name: "search", arguments: [{ name: "q", type: "String!" }] }),
          expect.objectContaining({ kind: "mutation", name: "createCase" }),
        ]),
      );
      expect(introspectionBody.introspection.types).toEqual(expect.arrayContaining(["Query", "Item", "CaseResult"]));
      const introspectionRequest = requests.at(-1)!;
      expect(introspectionRequest.auth).toBe("Bearer e2e-gql-token");
      expect(String(introspectionRequest.body && !Array.isArray(introspectionRequest.body) && introspectionRequest.body.query)).toContain(
        "__schema",
      );
      const missingIntrospection = await page.request.post(
        `${BASE_URL}/admin/api/lookups/missing/graphql-introspection`,
      );
      expect(missingIntrospection.status()).toBe(404);

      // Invalid GraphQL query/schema combinations are rejected when saving resources.
      const invalidLookup = await page.request.put(`${BASE_URL}/admin/api/lookups/gql-bad`, {
        data: {
          name: "Bad GraphQL lookup",
          type: "http",
          enabled: true,
          config: {
            url: endpoint,
            allowPrivate: true,
            graphql: { query: "query { missingField }", schema: SCHEMA },
          },
        },
      });
      expect(invalidLookup.status()).toBe(400);
      const invalidBody = (await invalidLookup.json()) as { error: { code: string; message: string } };
      expect(invalidBody.error.code).toBe("invalid_config");
      expect(invalidBody.error.message).toMatch(/GraphQL query validation failed/i);

      // GET transport with a persisted-query allow-list and hash-only extension.
      const saveGetLookup = await page.request.put(`${BASE_URL}/admin/api/lookups/gql-e2e-get`, {
        data: {
          name: "GraphQL GET persisted lookup",
          type: "http",
          enabled: true,
          config: {
            url: endpoint,
            allowPrivate: true,
            auth: { type: "bearer", token: "e2e-get-token" },
            displayField: "label",
            valueField: "id",
            graphql: {
              persistedQueries: { [SEARCH_QUERY_HASH]: SEARCH_QUERY },
              persistedQueryHash: SEARCH_QUERY_HASH,
              persistedQueryOnly: true,
              method: "GET",
              schema: SCHEMA,
              variables: { q: "{{inputs.q}}" },
              responsePath: "search.items",
            },
          },
        },
      });
      expect(saveGetLookup.status()).toBe(200);
      expect(await saveGetLookup.text()).not.toContain("e2e-get-token");
      const getLookup = await page.request.post(`${BASE_URL}/admin/api/lookups/gql-e2e-get/test`, {
        data: { inputs: { q: "bri" } },
      });
      expect(getLookup.status()).toBe(200);
      expect(await getLookup.json()).toMatchObject({
        choices: [
          { label: "Bristol", value: "bri" },
          { label: "London", value: "lon" },
        ],
      });
      const getRequest = requests.at(-1)!;
      expect(getRequest.method).toBe("GET");
      expect(getRequest.auth).toBe("Bearer e2e-get-token");
      expect(getRequest.url.searchParams.get("query")).toBeNull();
      expect(getRequest.url.searchParams.get("variables")).toBe('{"q":"bri"}');
      expect(JSON.parse(getRequest.url.searchParams.get("extensions") ?? "{}")).toEqual({
        persistedQuery: { version: 1, sha256Hash: SEARCH_QUERY_HASH },
      });
      expect(Array.isArray(getRequest.body)).toBe(false);
      expect((getRequest.body as { query?: string }).query).toBeUndefined();

      const invalidGetMutation = await page.request.put(`${BASE_URL}/admin/api/lookups/gql-bad-get`, {
        data: {
          name: "Bad GraphQL GET mutation",
          type: "http",
          enabled: true,
          config: {
            url: endpoint,
            allowPrivate: true,
            graphql: { query: CREATE_QUERY, schema: SCHEMA, method: "GET" },
          },
        },
      });
      expect(invalidGetMutation.status()).toBe(400);
      expect(((await invalidGetMutation.json()) as { error: { message: string } }).error.message).toMatch(
        /GET requests can only run query operations/,
      );

      // Batched GraphQL preview sends a JSON array with per-item variables.
      const saveBatchConnector = await page.request.put(`${BASE_URL}/admin/api/connectors/gql-e2e-batch`, {
        data: {
          name: "GraphQL batch connector",
          type: "http",
          enabled: true,
          config: {
            baseUrl: endpoint,
            allowPrivate: true,
            graphql: {
              query: CREATE_QUERY,
              schema: SCHEMA,
              variables: { reference: "REF-1" },
              batch: [{ variables: { reference: "REF-2", name: "Batch" } }],
            },
          },
        },
      });
      expect(saveBatchConnector.status()).toBe(200);
      const batchPreview = await page.request.post(`${BASE_URL}/admin/api/connectors/gql-e2e-batch/test`, {
        data: { action: { type: "webhook", config: {} }, sample: { values: { name: "Ada" }, reference: "REF-9" } },
      });
      expect(batchPreview.status()).toBe(200);
      const batchPreviewBody = (await batchPreview.json()) as {
        preview: { method: string; url: string; body: Array<{ query: string; variables: Record<string, unknown> }> };
      };
      expect(batchPreviewBody.preview).toMatchObject({ method: "POST", url: endpoint });
      expect(batchPreviewBody.preview.body).toHaveLength(2);
      expect(batchPreviewBody.preview.body[0]).toMatchObject({
        query: CREATE_QUERY,
        variables: { reference: "REF-1" },
      });
      expect(batchPreviewBody.preview.body[1]).toMatchObject({
        query: CREATE_QUERY,
        variables: { reference: "REF-2", name: "Batch" },
      });

      // GraphQL JSON is accepted by the connector config and shown safely in the dry-run preview.
      const saveConnector = await page.request.put(`${BASE_URL}/admin/api/connectors/gql-e2e`, {
        data: {
          name: "GraphQL E2E Connector",
          type: "http",
          enabled: true,
          config: {
            baseUrl: endpoint,
            allowPrivate: true,
            auth: { type: "bearer", token: "e2e-secret-token" },
            graphql: {
              query: CREATE_QUERY,
              schema: SCHEMA,
              variables: { reference: "REF-1" },
            },
          },
        },
      });
      expect(saveConnector.status()).toBe(200);
      expect(await saveConnector.text()).not.toContain("e2e-secret-token");

      await page.goto("/admin/connectors", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Actions for GraphQL E2E Connector" }).click();
      await page.getByRole("menuitem", { name: "Dry-run connector", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("heading", { name: "Dry-run GraphQL E2E Connector" })).toBeVisible();
      await dialog.getByRole("button", { name: "Run dry-run" }).click();
      const preview = dialog.getByLabel("Dry-run preview");
      await expect(preview).toBeVisible();
      const previewText = (await preview.textContent()) ?? "";
      expect(previewText).toContain('"method": "POST"');
      expect(previewText).toContain(endpoint);
      expect(previewText).toContain("createCase(reference: $reference, name: $name)");
      expect(previewText).toContain('"reference": "REF-1"');
      expect(previewText).toContain('"type": "bearer"');
      expect(previewText).not.toContain("e2e-secret-token");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
