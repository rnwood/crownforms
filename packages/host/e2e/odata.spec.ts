import http from "node:http";
import { expect, test } from "@playwright/test";

const BASE_URL = "http://127.0.0.1:3102";

const ODATA_METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="CrownForms.E2E" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="Customer">
        <Key><PropertyRef Name="id"/></Key>
        <Property Name="id" Type="Edm.String" Nullable="false"/>
        <Property Name="name" Type="Edm.String"/>
      </EntityType>
      <EntityType Name="Case">
        <Key><PropertyRef Name="id"/></Key>
        <Property Name="id" Type="Edm.Int32" Nullable="false"/>
        <Property Name="title" Type="Edm.String"/>
      </EntityType>
      <EntityContainer Name="Container">
        <EntitySet Name="Customers" EntityType="CrownForms.E2E.Customer"/>
        <EntitySet Name="Cases" EntityType="CrownForms.E2E.Case"/>
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

test.describe("OData lookup adapter", () => {
  test("executes a paginated OData lookup, discovers metadata and previews OData writes/batches", async ({
    page,
  }) => {
    const requests: Array<{ url: URL; auth: string | null }> = [];
    const metadataRequests: Array<{ url: URL; auth: string | null }> = [];
    const server = http.createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method === "GET" && url.pathname === "/service/$metadata") {
        metadataRequests.push({ url, auth: request.headers.authorization ?? null });
        response.writeHead(200, { "content-type": "application/xml; charset=utf-8" });
        response.end(ODATA_METADATA);
        return;
      }
      if (request.method !== "GET" || url.pathname !== "/service/Customers") {
        response.writeHead(404, { "content-type": "text/plain" });
        response.end("not found");
        return;
      }
      requests.push({ url, auth: request.headers.authorization ?? null });
      if ((url.searchParams.get("$filter") ?? "").includes("fail")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { code: "BadRequest", message: "Invalid OData filter" } }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      if (url.searchParams.get("$skiptoken") === "page-2") {
        response.end(JSON.stringify({ value: [{ id: "b2", name: "Brighton" }] }));
        return;
      }
      response.end(
        JSON.stringify({
          "@odata.context": "https://example.test/service/$metadata#Customers",
          value: [{ id: "b1", name: "Bristol" }],
          "@odata.nextLink": "/service/Customers?$skiptoken=page-2",
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Mock OData server did not bind a port.");
    const root = `http://127.0.0.1:${address.port}/service/Customers`;
    try {
      const login = await page.request.post(`${BASE_URL}/admin/api/login`, {
        data: { displayName: "OData e2e", globalAdmin: true },
      });
      expect(login.ok()).toBeTruthy();

      const config = {
        url: root,
        allowPrivate: true,
        auth: { type: "bearer", token: "e2e-odata-token" },
        displayField: "name",
        valueField: "id",
        odata: {
          query: { $select: "id,name", $top: "{{query.limit}}", $orderby: "name asc" },
          filters: [{ field: "name", operator: "contains", value: "{{inputs.q}}" }],
          followNextLink: true,
          maxPages: 3,
          metadataUrl: "/service/$metadata",
        },
      };
      const save = await page.request.put(`${BASE_URL}/admin/api/lookups/odata-e2e`, {
        data: { name: "OData E2E Lookup", type: "http", enabled: true, config },
      });
      expect(save.status()).toBe(200);
      expect(await save.text()).not.toContain("e2e-odata-token");

      const result = await page.request.post(`${BASE_URL}/admin/api/lookups/odata-e2e/test`, {
        data: { inputs: { q: "bri" }, query: { limit: 2 } },
      });
      expect(result.status()).toBe(200);
      expect(await result.json()).toEqual({
        choices: [
          { label: "Bristol", value: "b1", fields: { id: "b1", name: "Bristol" } },
          { label: "Brighton", value: "b2", fields: { id: "b2", name: "Brighton" } },
        ],
      });
      expect(requests).toHaveLength(2);
      expect(requests[0]?.auth).toBe("Bearer e2e-odata-token");
      expect(requests[0]?.url.searchParams.get("$filter")).toBe("contains(name,'bri')");
      expect(requests[0]?.url.searchParams.get("$select")).toBe("id,name");
      expect(requests[0]?.url.searchParams.get("$orderby")).toBe("name asc");
      expect(requests[0]?.url.searchParams.get("$top")).toBe("2");
      expect(requests[1]?.url.searchParams.get("$skiptoken")).toBe("page-2");

      const errorResult = await page.request.post(`${BASE_URL}/admin/api/lookups/odata-e2e/test`, {
        data: { inputs: { q: "fail" }, query: { limit: 2 } },
      });
      expect(errorResult.status()).toBe(502);
      expect(((await errorResult.json()) as { error: { message: string } }).error.message).toMatch(
        /OData returned an error: Invalid OData filter/,
      );

      const invalid = await page.request.put(`${BASE_URL}/admin/api/lookups/odata-bad`, {
        data: {
          name: "Bad OData lookup",
          type: "http",
          enabled: true,
          config: { url: root, allowPrivate: true, odata: { query: { filter: "bad" } } },
        },
      });
      expect(invalid.status()).toBe(400);
      expect(((await invalid.json()) as { error: { code: string } }).error.code).toBe("invalid_config");

      const bothProtocols = await page.request.put(`${BASE_URL}/admin/api/lookups/odata-both`, {
        data: {
          name: "Both protocols",
          type: "http",
          enabled: true,
          config: {
            url: root,
            allowPrivate: true,
            graphql: { query: "query { ping }" },
            odata: { query: { $top: "1" } },
          },
        },
      });
      expect(bothProtocols.status()).toBe(400);
      expect(((await bothProtocols.json()) as { error: { message: string } }).error.message).toMatch(
        /both graphql and odata/,
      );

      // OData metadata discovery through the admin API ($metadata + same-origin auth).
      const metadataResponse = await page.request.post(`${BASE_URL}/admin/api/lookups/odata-e2e/metadata`);
      expect(metadataResponse.status()).toBe(200);
      const metadataBody = (await metadataResponse.json()) as {
        metadata: { entitySets: Array<{ name: string; keys: string[]; properties: Array<{ name: string }> }> };
      };
      expect(metadataBody.metadata.entitySets).toEqual([
        expect.objectContaining({ name: "Customers", keys: ["id"] }),
        expect.objectContaining({ name: "Cases", keys: ["id"] }),
      ]);
      expect(metadataBody.metadata.entitySets[0]?.properties.map((property) => property.name)).toEqual(["id", "name"]);
      expect(metadataRequests).toHaveLength(1);
      expect(metadataRequests[0]?.auth).toBe("Bearer e2e-odata-token");

      // OData action connector previews: PATCH with If-Match/ETag expression and $batch multipart.
      const serviceRoot = `${root.slice(0, root.lastIndexOf("/"))}`;
      const connectorSave = await page.request.put(`${BASE_URL}/admin/api/connectors/odata-e2e-http`, {
        data: {
          name: "OData E2E submit",
          type: "http",
          enabled: true,
          config: {
            baseUrl: serviceRoot,
            allowPrivate: true,
            auth: { type: "bearer", token: "e2e-connector-token" },
            odata: { entitySet: "Cases", ifMatch: "*" },
          },
        },
      });
      expect(connectorSave.status()).toBe(200);
      expect(await connectorSave.text()).not.toContain("e2e-connector-token");
      const preview = await page.request.post(`${BASE_URL}/admin/api/connectors/odata-e2e-http/test`, {
        data: {
          action: {
            type: "webhook",
            config: {
              method: "PATCH",
              path: "concat('(', text(id), ')')",
              odata: { ifMatch: 'W/"e2e"' },
              payloadFields: { title: "fullName" },
            },
            valueModes: { path: "expression", "payloadFields.title": "expression" },
          },
          sample: { values: { id: 42, fullName: "Ada" }, reference: "REF-E2E" },
        },
      });
      expect(preview.status()).toBe(200);
      const previewText = await preview.text();
      expect(previewText).not.toContain("e2e-connector-token");
      const previewBody = JSON.parse(previewText) as { preview: Record<string, any> };
      expect(previewBody.preview).toMatchObject({
        method: "PATCH",
        url: `${serviceRoot}/Cases(42)`,
        auth: { type: "bearer" },
        body: { title: "Ada" },
      });
      expect(previewBody.preview.headers["If-Match"]).toBe('W/"e2e"');

      const batchPreview = await page.request.post(`${BASE_URL}/admin/api/connectors/odata-e2e-http/test`, {
        data: {
          action: {
            type: "webhook",
            config: {
              odata: { method: "POST", batch: { atomic: true } },
              payloadFields: { title: "fullName" },
            },
            valueModes: { "payloadFields.title": "expression" },
          },
          sample: { values: { fullName: "Ada" }, reference: "REF-E2E" },
        },
      });
      expect(batchPreview.status()).toBe(200);
      const batchPreviewBody = (await batchPreview.json()) as { preview: Record<string, any> };
      expect(batchPreviewBody.preview).toMatchObject({
        method: "POST",
        url: `${serviceRoot}/$batch`,
      });
      expect(batchPreviewBody.preview.headers["content-type"]).toMatch(/^multipart\/mixed; boundary=batch_/);
      expect(String(batchPreviewBody.preview.body)).toContain("POST Cases HTTP/1.1");
      expect(batchPreviewBody.preview.headers["If-Match"]).toBeUndefined();

      const invalidConnector = await page.request.put(`${BASE_URL}/admin/api/connectors/odata-bad`, {
        data: {
          name: "Bad OData connector",
          type: "http",
          enabled: true,
          config: {
            baseUrl: serviceRoot,
            allowPrivate: true,
            odata: { entitySet: "Cases", method: "TRACE" },
          },
        },
      });
      expect(invalidConnector.status()).toBe(400);
      expect(((await invalidConnector.json()) as { error: { message: string } }).error.message).toMatch(
        /method must be/,
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
