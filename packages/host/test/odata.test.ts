import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { FormAction } from "@crownforms/core";
import {
  assertODataResponse,
  buildODataBatchRequest,
  buildODataFilterExpression,
  buildODataUrl,
  extractODataEtag,
  extractODataNextLink,
  extractODataRows,
  findODataEntitySet,
  parseODataBatchResponse,
  parseODataMetadata,
  resolveODataMetadataUrl,
  validateODataConfig,
} from "../src/odata";
import {
  HostResourceStore,
  createHostActionExecutor,
  discoverODataMetadata,
  executeLookupSource,
  validateActionConnectorConfig,
  validateLookupSourceConfig,
} from "../src/resources";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("OData config validation and query helpers", () => {
  it("validates config, builds encoded query/filter URLs with typed literals and extracts OData envelopes", () => {
    const raw = {
      entitySet: " Customers ",
      query: { $top: 20, $select: "id,name", $filter: "active eq true", $orderby: "name asc" },
      filters: [
        { field: "name", operator: "contains", value: "{{inputs.q}}" },
        { field: "active", value: true },
        { field: "code", operator: "eq", value: "O'Hara" },
        { field: "score", operator: "ge", value: 10 },
        { field: "skipped", operator: "eq", value: "{{inputs.missing}}" },
      ],
      responsePath: " value ",
      followNextLink: true,
      maxPages: 3,
    };
    const config = validateODataConfig(raw);
    expect(config).toEqual({
      entitySet: "Customers",
      query: { $top: "20", $select: "id,name", $filter: "active eq true", $orderby: "name asc" },
      filters: [
        { field: "name", operator: "contains", value: "{{inputs.q}}" },
        { field: "active", operator: "eq", value: true },
        { field: "code", operator: "eq", value: "O'Hara" },
        { field: "score", operator: "ge", value: 10 },
        { field: "skipped", operator: "eq", value: "{{inputs.missing}}" },
      ],
      responsePath: "value",
      followNextLink: true,
      maxPages: 3,
    });

    expect(validateODataConfig({ query: { $filter: "  " }, filters: [] })).toEqual({});
    expect(() => validateODataConfig(null)).toThrow(/JSON object/);
    expect(() => validateODataConfig({ entitySet: "../admin" })).toThrow(/entitySet/);
    expect(() => validateODataConfig({ entitySet: 12 })).toThrow(/entitySet must be a string/);
    expect(() => validateODataConfig({ query: [] })).toThrow(/query must be a JSON object/);
    expect(() => validateODataConfig({ query: { $expand: ["a"] } })).toThrow(/must be a string, number or boolean/);
    expect(() => validateODataConfig({ query: { filter: "x" } })).toThrow(/not supported/);
    expect(() => validateODataConfig({ filters: {} })).toThrow(/filters must be an array/);
    expect(() => validateODataConfig({ filters: ["x"] })).toThrow(/filter 1 must be an object/);
    expect(() => validateODataConfig({ filters: [{ field: "bad field", value: "x" }] })).toThrow(/field is invalid/);
    expect(() => validateODataConfig({ filters: [{ field: "name", operator: "like", value: "x" }] })).toThrow(/operator must be one of/);
    expect(() => validateODataConfig({ filters: [{ field: "name", value: { nested: true } }] })).toThrow(/value must be/);
    expect(() => validateODataConfig({ followNextLink: "yes" })).toThrow(/followNextLink/);
    expect(() => validateODataConfig({ maxPages: 0 })).toThrow(/maxPages/);
    expect(() => validateODataConfig({ maxPages: 51 })).toThrow(/maxPages/);
    expect(() => validateODataConfig({ responsePath: 5 })).toThrow(/responsePath/);

    const filter = buildODataFilterExpression(config.filters, {
      inputs: { q: "O'Hara" },
      query: {},
    });
    expect(filter).toBe(
      "contains(name,'O''Hara') and active eq true and code eq 'O''Hara' and score ge 10",
    );
    expect(buildODataFilterExpression([], { inputs: {} })).toBe("");

    const url = buildODataUrl(
      new URL("https://odata.mock/service/Customers?existing=1"),
      { ...config, entitySet: "Orders" },
      { inputs: { q: "O'Hara" }, query: { limit: 5 } },
    );
    expect(url.origin + url.pathname).toBe("https://odata.mock/service/Customers/Orders");
    expect(url.searchParams.get("existing")).toBe("1");
    expect(url.searchParams.get("$top")).toBe("20");
    expect(url.searchParams.get("$select")).toBe("id,name");
    expect(url.searchParams.get("$orderby")).toBe("name asc");
    expect(url.searchParams.get("$filter")).toBe(
      "(active eq true) and (contains(name,'O''Hara') and active eq true and code eq 'O''Hara' and score ge 10)",
    );
    expect(url.searchParams.get("$top")).not.toContain("{{");
    expect(url.searchParams.has("skipped")).toBe(false);

    const templated = buildODataUrl(
      new URL("https://odata.mock/service/Customers"),
      {
        query: {
          $top: "{{query.limit}}",
          $skip: "{{inputs.missing}}",
          $filter: "startswith(name,'{{inputs.prefix}}')",
        },
      },
      { inputs: { prefix: "Br" }, query: { limit: 7 } },
    );
    expect(templated.searchParams.get("$top")).toBe("7");
    expect(templated.searchParams.has("$skip")).toBe(false);
    expect(templated.searchParams.get("$filter")).toBe("startswith(name,'Br')");

    expect(extractODataRows({ value: [{ id: "1" }] })).toEqual([{ id: "1" }]);
    expect(extractODataRows({ value: [{ id: "1" }] }, "value")).toEqual([{ id: "1" }]);
    expect(extractODataRows({ d: { results: [{ id: "2" }] } })).toEqual([{ id: "2" }]);
    expect(extractODataRows([{ id: "3" }])).toEqual([{ id: "3" }]);
    expect(extractODataRows({ id: "single" })).toEqual([{ id: "single" }]);
    expect(extractODataRows({ "@odata.context": "x" })).toEqual([]);
    expect(extractODataRows({ nested: { items: [{ id: "4" }] } }, "nested.items")).toEqual([{ id: "4" }]);
    expect(assertODataResponse({ value: [] })).toEqual({ value: [] });
    expect(() => assertODataResponse({ error: { code: "Bad", message: "Boom" } })).toThrow(
      /OData returned an error: Boom/,
    );
    expect(() => assertODataResponse({ "odata.error": { message: { value: "Legacy boom" } } })).toThrow(
      /OData returned an error: Legacy boom/,
    );
    expect(extractODataNextLink({ "@odata.nextLink": "https://odata.mock/next?$skiptoken=a" })).toBe(
      "https://odata.mock/next?$skiptoken=a",
    );
    expect(extractODataNextLink({ value: [] })).toBeUndefined();
  });
});

describe("OData lookup source adapter", () => {
  it("sends GET requests with query/filter options, follows same-origin next links up to maxPages, caches and handles error envelopes", async () => {
    const config = {
      url: "https://odata.mock/service/Customers",
      allowPrivate: true,
      headers: { "x-static": "1" },
      auth: { type: "bearer", token: "odata-token" },
      displayField: "name",
      valueField: "id",
      cacheSeconds: 60,
      odata: {
        query: { $select: "id,name,active", $orderby: "name asc", $top: "{{query.limit}}" },
        filters: [
          { field: "name", operator: "contains", value: "{{inputs.q}}" },
          { field: "active", operator: "eq", value: true },
        ],
        followNextLink: true,
        maxPages: 3,
      },
    };
    expect(() => validateLookupSourceConfig("http", config)).not.toThrow();
    expect(() =>
      validateLookupSourceConfig("http", { ...config, odata: { query: { filter: "x" } } }),
    ).toThrow(/not supported/);
    expect(() =>
      validateLookupSourceConfig("http", {
        ...config,
        graphql: { query: "query { ping }" },
      }),
    ).toThrow(/both graphql and odata/);
    expect(() =>
      validateActionConnectorConfig("http", {
        baseUrl: "https://odata.mock/service",
        odata: { query: { $top: "1" } },
      }),
    ).not.toThrow();
    expect(() =>
      validateActionConnectorConfig("http", {
        baseUrl: "https://odata.mock/service",
        odata: { entitySet: "Cases", method: "TRACE" },
      }),
    ).toThrow(/method must be/);
    expect(() =>
      validateActionConnectorConfig("http", {
        baseUrl: "https://odata.mock/service",
        odata: { entitySet: "Cases", method: "PATCH", batch: true, ifMatch: "*" },
      }),
    ).not.toThrow();
    expect(() =>
      validateActionConnectorConfig("http", {
        baseUrl: "https://odata.mock/service",
        graphql: { query: "query { ping }" },
        odata: { entitySet: "Cases" },
      }),
    ).toThrow(/combine graphql and odata/);
    expect(() =>
      validateLookupSourceConfig("http", {
        url: "https://odata.mock/service",
        odata: { entitySet: "Cases", method: "POST" },
      }),
    ).toThrow(/write options/);

    const calls: Array<{ url: URL; headers: Record<string, string>; method?: string }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof URL ? input : new URL(String(input));
      calls.push({
        url,
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        ...(init?.method ? { method: init.method } : {}),
      });
      if (url.searchParams.get("$skiptoken") === "page2") {
        return jsonResponse({ value: [{ id: "b2", name: "Brighton" }] });
      }
      if ((url.searchParams.get("$filter") ?? "").includes("oops")) {
        return jsonResponse({ error: { code: "BadRequest", message: "Invalid filter" } });
      }
      return jsonResponse({
        "@odata.context": "https://odata.mock/service/$metadata#Customers",
        value: [{ id: "b1", name: "Bristol" }],
        "@odata.nextLink": "https://odata.mock/service/Customers?$skiptoken=page2",
      });
    }) as unknown as typeof fetch;
    const cache = new Map();
    const source = {
      id: "odata-customers",
      name: "OData customers",
      type: "http" as const,
      aliases: [],
      config,
      enabled: true,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    };
    const choices = await executeLookupSource(
      source,
      { inputs: { q: "bri" }, query: { limit: 2 } },
      { db: undefined, fetchImpl, cache },
    );
    expect(choices).toMatchObject([
      { label: "Bristol", value: "b1" },
      { label: "Brighton", value: "b2" },
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      method: "GET",
      headers: {
        accept: "application/json",
        "x-static": "1",
        authorization: "Bearer odata-token",
      },
    });
    expect(calls[0]!.url.origin + calls[0]!.url.pathname).toBe("https://odata.mock/service/Customers");
    expect(calls[0]!.url.searchParams.get("$top")).toBe("2");
    expect(calls[0]!.url.searchParams.get("$select")).toBe("id,name,active");
    expect(calls[0]!.url.searchParams.get("$orderby")).toBe("name asc");
    expect(calls[0]!.url.searchParams.get("$filter")).toBe("contains(name,'bri') and active eq true");
    expect(calls[1]!.url.searchParams.get("$skiptoken")).toBe("page2");

    // Cache hits use the original resolved OData URL.
    await executeLookupSource(source, { inputs: { q: "bri" }, query: { limit: 2 } }, { db: undefined, fetchImpl, cache });
    expect(calls).toHaveLength(2);

    // OData error envelopes fail clearly.
    await expect(
      executeLookupSource(source, { inputs: { q: "oops" }, query: { limit: 2 } }, { db: undefined, fetchImpl }),
    ).rejects.toThrow(/OData returned an error: Invalid filter/);

    // Without followNextLink only the first page is requested.
    const firstPageOnly = await executeLookupSource(
      { ...source, config: { ...config, odata: { ...config.odata, followNextLink: false } } },
      { inputs: { q: "bri" }, query: { limit: 2 } },
      { db: undefined, fetchImpl },
    );
    expect(firstPageOnly).toMatchObject([{ label: "Bristol", value: "b1" }]);
    expect(calls).toHaveLength(4); // 2 initial pages + 1 error call + 1 first-page-only call

    // Cross-origin next links are rejected and SSRF checks still apply.
    const foreignNext = vi.fn(async () =>
      jsonResponse({
        value: [{ id: "x", name: "X" }],
        "@odata.nextLink": "https://evil.example/service/Customers?$skiptoken=x",
      }),
    ) as unknown as typeof fetch;
    await expect(
      executeLookupSource(source, { inputs: { q: "bri" }, query: { limit: 1 } }, { db: undefined, fetchImpl: foreignNext }),
    ).rejects.toThrow(/same origin/);
  });

  it("validates OData write options for connectors while rejecting writes on lookup configs", () => {
    const writeConfig = validateODataConfig(
      {
        entitySet: "Cases",
        method: "patch",
        batch: { atomic: false, continueOnError: true },
        ifMatch: 'W/"1"',
        metadataUrl: "$metadata",
      },
      { allowWrite: true },
    );
    expect(writeConfig).toEqual({
      entitySet: "Cases",
      method: "PATCH",
      batch: { atomic: false, continueOnError: true },
      ifMatch: 'W/"1"',
      metadataUrl: "$metadata",
    });
    expect(validateODataConfig({ entitySet: "Cases", batch: true }, { allowWrite: true })).toMatchObject({
      batch: true,
    });
    expect(validateODataConfig({ entitySet: "Cases", ifMatch: null }, { allowWrite: true })).toMatchObject({
      ifMatch: null,
    });
    expect(() => validateODataConfig({ entitySet: "Cases", method: "POST" })).toThrow(/write options/);
    expect(() => validateODataConfig({ entitySet: "Cases", batch: true })).toThrow(/write options/);
    expect(() => validateODataConfig({ entitySet: "Cases", ifMatch: "*" })).toThrow(/write options/);
    expect(() => validateODataConfig({ entitySet: "Cases", metadataUrl: " " })).toThrow(/metadataUrl/);
    expect(() => validateODataConfig({ entitySet: "Cases", metadataUrl: "http://x\n//y" })).toThrow(/metadataUrl/);
    expect(() => validateODataConfig({ entitySet: "Cases", method: "GET" }, { allowWrite: true })).toThrow(/method must be/);
    expect(() =>
      validateODataConfig({ entitySet: "Cases", batch: { atomic: "yes" } }, { allowWrite: true }),
    ).toThrow(/batch.atomic/);
    expect(() =>
      validateODataConfig({ entitySet: "Cases", batch: { unknown: true } }, { allowWrite: true }),
    ).toThrow(/batch settings/);
    expect(() =>
      validateODataConfig({ entitySet: "Cases", batch: "yes" }, { allowWrite: true }),
    ).toThrow(/batch must be/);
    expect(() => validateODataConfig({ entitySet: "Cases", ifMatch: "" }, { allowWrite: true })).toThrow(/ifMatch/);
    expect(() => validateODataConfig({ entitySet: "Cases", ifMatch: "a\nb" }, { allowWrite: true })).toThrow(/ifMatch/);
    expect(() => validateODataConfig({ entitySet: "Cases", ifMatch: 5 }, { allowWrite: true })).toThrow(/ifMatch/);
  });
});

const metadataXml = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="CrownForms.OData" Alias="CF" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="CaseBase">
        <Key><PropertyRef Name="id"/></Key>
        <Property Name="id" Type="Edm.Int32" Nullable="false"/>
        <Property Name="title" Type="Edm.String" MaxLength="120"/>
      </EntityType>
      <EntityType Name="Case" BaseType="CF.CaseBase">
        <Property Name="status" Type="Edm.String" Nullable="false"/>
        <NavigationProperty Name="notes" Type="Collection(CF.Note)" Partner="case"/>
      </EntityType>
      <EntityType Name="Note">
        <Key><PropertyRef Name="noteId"/></Key>
        <Property Name="noteId" Type="Edm.Guid" Nullable="false"/>
        <Property Name="case" Type="CF.Case"/>
      </EntityType>
      <ComplexType Name="Address">
        <Property Name="line1" Type="Edm.String"/>
        <Property Name="postcode" Type="Edm.String" MaxLength="10"/>
      </ComplexType>
      <Action Name="CloseCase" IsBound="true"/>
      <Function Name="FindCases"><ReturnType Type="Collection(CF.Case)"/></Function>
      <EntityContainer Name="Container">
        <EntitySet Name="Cases" EntityType="CF.Case"/>
        <EntitySet Name="Notes" EntityType="CF.Note"/>
        <Singleton Name="CurrentCase" Type="CF.Case"/>
        <ActionImport Name="CloseCaseAction" Action="CF.CloseCase"/>
        <FunctionImport Name="FindCasesImport" Function="CF.FindCases"/>
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

const writeContext = {
  definition: {
    format: "crownforms/form" as const,
    version: "1.0" as const,
    id: "f",
    name: "f",
    title: "Form",
    sections: [],
  },
  payload: {
    formId: "f",
    name: "f",
    title: "Form",
    values: { id: 42, fullName: "Alex", count: 2, etagValue: 'W/"v2"' },
    tokens: {},
    valid: true,
    submittedAt: "2026-12-24T00:00:00.000Z",
    reference: "REF-1",
  },
};

function odataConnector(
  overrides: Partial<Parameters<HostResourceStore["saveActionConnector"]>[0]> = {},
): Parameters<HostResourceStore["saveActionConnector"]>[0] {
  return {
    id: "odata-submit",
    name: "OData submit",
    type: "submit",
    aliases: [],
    enabled: true,
    config: {
      baseUrl: "https://odata.mock/odata",
      allowPrivate: true,
      headers: { "x-static": "1" },
      auth: { type: "bearer", token: "odata-token" },
      odata: { entitySet: "Cases", ifMatch: "*" },
    },
    ...overrides,
  };
}

describe("OData metadata discovery", () => {
  it("parses CSDL metadata with inheritance, aliases, containers and operations", () => {
    const metadata = parseODataMetadata(metadataXml);
    expect(metadata).toMatchObject({
      version: "4.0",
      schemas: ["CrownForms.OData"],
      actions: ["CloseCase"],
      functions: ["FindCases"],
      functionImports: ["FindCasesImport"],
      actionImports: ["CloseCaseAction"],
    });
    const cases = findODataEntitySet(metadata, "/Cases");
    expect(cases).toMatchObject({
      name: "Cases",
      entityType: "CF.Case",
      entityTypeName: "Case",
      keys: ["id"],
    });
    expect(cases?.properties.map((property) => property.name)).toEqual(["id", "title", "status"]);
    expect(cases?.properties[0]).toMatchObject({ name: "id", type: "Edm.Int32", nullable: false, key: true });
    expect(cases?.properties[1]).toMatchObject({ name: "title", type: "Edm.String", maxLength: 120 });
    expect(cases?.properties[2]).toMatchObject({ name: "status", nullable: false });
    expect(cases?.navigationProperties).toEqual([
      { name: "notes", type: "CrownForms.OData.Note", collection: true, partner: "case" },
    ]);
    expect(findODataEntitySet(metadata, "Missing")).toBeUndefined();
    expect(metadata.singletons).toEqual([
      { name: "CurrentCase", entityType: "CF.Case", entityTypeName: "Case" },
    ]);
    expect(metadata.complexTypes).toEqual([
      {
        namespace: "CrownForms.OData",
        name: "Address",
        fullName: "CrownForms.OData.Address",
        properties: [
          { name: "line1", type: "Edm.String" },
          { name: "postcode", type: "Edm.String", maxLength: 10 },
        ],
      },
    ]);
    expect(metadata.entityTypes.find((type) => type.name === "Case")).toMatchObject({
      fullName: "CrownForms.OData.Case",
      keys: ["id"],
    });
    expect(() => parseODataMetadata("")).toThrow(/empty/);
    expect(() => parseODataMetadata("<not-xml")).toThrow(/invalid/);
    expect(() => parseODataMetadata("<Edmx></Edmx>")).toThrow(/DataServices/);
    expect(() => parseODataMetadata("<Edmx><DataServices /></Edmx>")).toThrow(/DataServices/);
    expect(() => parseODataMetadata("<Edmx><DataServices><Schema /></DataServices></Edmx>")).toThrow(/Schema/);
  });

  it("resolves metadata URLs and fetches metadata with auth/headers and error handling", async () => {
    expect(resolveODataMetadataUrl("https://odata.mock/service/Customers", { entitySet: "Customers" }).toString()).toBe(
      "https://odata.mock/service/$metadata",
    );
    expect(resolveODataMetadataUrl("https://odata.mock/service/", {}).toString()).toBe(
      "https://odata.mock/service/$metadata",
    );
    expect(resolveODataMetadataUrl("https://odata.mock/service/$metadata").toString()).toBe(
      "https://odata.mock/service/$metadata",
    );
    expect(
      resolveODataMetadataUrl("https://odata.mock/other/api", { metadataUrl: "/service/$metadata" }).toString(),
    ).toBe("https://odata.mock/service/$metadata");
    expect(
      resolveODataMetadataUrl("https://odata.mock/service/Customers", { metadataUrl: "$metadata" }).toString(),
    ).toBe("https://odata.mock/service/$metadata");
    expect(() =>
      resolveODataMetadataUrl("https://odata.mock/service", { metadataUrl: "https://evil.example/$metadata" }),
    ).toThrow(/same origin/);
    expect(() =>
      resolveODataMetadataUrl("https://odata.mock/service", { metadataUrl: "ftp://odata.mock/$metadata" }),
    ).toThrow(/http or https/);
    expect(() => resolveODataMetadataUrl("ftp://odata.mock/service")).toThrow(/http or https/);

    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
      });
      return new Response(metadataXml, { status: 200, headers: { "content-type": "application/xml" } });
    }) as unknown as typeof fetch;
    const metadata = await discoverODataMetadata(
      {
        url: "https://odata.mock/service/Customers",
        allowPrivate: true,
        timeoutMs: 2000,
        headers: { "x-meta": "1" },
        auth: { type: "bearer", token: "metadata-token" },
        odata: { entitySet: "Customers" },
      },
      { fetchImpl },
    );
    expect(metadata.entitySets.map((set) => set.name)).toEqual(["Cases", "Notes"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: "https://odata.mock/service/$metadata",
      headers: {
        accept: "application/xml, application/json;q=0.9, */*;q=0.8",
        "x-meta": "1",
        authorization: "Bearer metadata-token",
      },
    });

    const failingFetch = vi.fn(async () =>
      new Response("not found", { status: 404 }),
    ) as unknown as typeof fetch;
    await expect(
      discoverODataMetadata(
        { url: "https://odata.mock/service", allowPrivate: true },
        { fetchImpl: failingFetch },
      ),
    ).rejects.toThrow(/OData metadata request failed \(404\)/);
    await expect(discoverODataMetadata({ url: "" })).rejects.toThrow(/requires a service URL/);
  });
});

describe("OData batch, ETag and action-write support", () => {
  it("builds and parses OData batch requests/responses and extracts ETags", () => {
    const atomic = buildODataBatchRequest(
      [
        {
          method: "PATCH",
          url: "Cases(42)",
          headers: { "Content-Type": "application/json", "If-Match": 'W/"v1"' },
          body: '{"title":"Updated"}',
        },
      ],
      { boundary: "batch_test", changesetBoundary: "changeset_test", atomic: true },
    );
    expect(atomic.contentType).toBe("multipart/mixed; boundary=batch_test");
    expect(atomic.changesetBoundary).toBe("changeset_test");
    expect(atomic.body).toContain("--batch_test\r\nContent-Type: multipart/mixed; boundary=changeset_test");
    expect(atomic.body).toContain(
      'PATCH Cases(42) HTTP/1.1\r\nContent-Type: application/json\r\nIf-Match: W/"v1"\r\n\r\n{"title":"Updated"}',
    );
    expect(atomic.body.endsWith("--changeset_test--\r\n--batch_test--\r\n")).toBe(true);

    const nonAtomic = buildODataBatchRequest(
      [
        { method: "POST", url: "Cases", body: '{"a":1}' },
        { method: "DELETE", url: "Cases(1)" },
      ],
      { boundary: "b", atomic: false },
    );
    expect(nonAtomic.changesetBoundary).toBeUndefined();
    expect(nonAtomic.body).toContain("--b\r\nContent-Type: application/http");
    expect(nonAtomic.body).toContain("POST Cases HTTP/1.1\r\nContent-Type: application/json\r\n\r\n{\"a\":1}");
    expect(nonAtomic.body).toContain("DELETE Cases(1) HTTP/1.1");
    expect(nonAtomic.body.endsWith("--b--\r\n")).toBe(true);
    expect(() => buildODataBatchRequest([])).toThrow(/at least one operation/);
    expect(() => buildODataBatchRequest([{ method: "POST", url: "https://evil.example/x" }])).toThrow(/relative path/);
    expect(() => buildODataBatchRequest([{ method: "TRACE" as never, url: "Cases" }])).toThrow(/not supported/);
    expect(() =>
      buildODataBatchRequest([{ method: "POST", url: "Cases" }], { boundary: "--bad" }),
    ).toThrow(/boundary/);

    const batchResponse = [
      "--batchresp",
      "Content-Type: application/http",
      "Content-Transfer-Encoding: binary",
      "",
      "HTTP/1.1 200 OK",
      "Content-Type: application/json",
      'ETag: W/"batch1"',
      "",
      '{"id":9,"name":"Updated"}',
      "--batchresp",
      "Content-Type: application/http",
      "",
      "HTTP/1.1 204 No Content",
      'ETag: W/"batch2"',
      "",
      "",
      "--batchresp--",
      "",
    ].join("\r\n");
    const parts = parseODataBatchResponse('multipart/mixed; boundary="batchresp"', batchResponse);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatchObject({
      status: 200,
      statusText: "OK",
      etag: 'W/"batch1"',
      body: { id: 9, name: "Updated" },
      headers: { "content-type": "application/json", etag: 'W/"batch1"' },
    });
    expect(parts[1]).toMatchObject({ status: 204, statusText: "No Content", etag: 'W/"batch2"' });

    const nestedResponse = [
      "--outer",
      "Content-Type: multipart/mixed; boundary=inner",
      "",
      "--inner",
      "Content-Type: application/http",
      "",
      "HTTP/1.1 201 Created",
      "Content-Type: application/json",
      "",
      '{"id":1}',
      "--inner--",
      "--outer--",
      "",
    ].join("\r\n");
    expect(parseODataBatchResponse("multipart/mixed; boundary=outer", nestedResponse)).toEqual([
      expect.objectContaining({ status: 201, statusText: "Created", body: { id: 1 } }),
    ]);
    expect(() => parseODataBatchResponse("application/json", "")).toThrow(/boundary/);
    expect(() =>
      parseODataBatchResponse(
        "multipart/mixed; boundary=x",
        "--x\r\nContent-Type: application/http\r\n\r\nNOT HTTP\r\n--x--\r\n",
      ),
    ).toThrow(/status line/);

    expect(extractODataEtag(new Headers({ ETag: 'W/"header"' }), {})).toBe('W/"header"');
    expect(extractODataEtag({ ETag: "W/\"record\"" })).toBe('W/"record"');
    expect(extractODataEtag({}, { "@odata.etag": 'W/"body"' })).toBe('W/"body"');
    expect(extractODataEtag({}, { d: { "@odata.etag": 'W/"legacy"' } })).toBe('W/"legacy"');
    expect(extractODataEtag({}, { id: 1 })).toBeUndefined();
  });

  it("executes OData PATCH/DELETE writes with If-Match, ETag tokens, previews and error envelopes", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const now = "2026-12-24T00:00:00.000Z";
      const resources = new HostResourceStore(db);
      resources.saveActionConnector(odataConnector(), now);
      resources.saveActionConnector(odataConnector({ id: "odata-http", name: "OData HTTP", type: "http" }), now);
      const calls: Array<{
        url: string;
        method?: string;
        headers: Record<string, string>;
        body?: string;
      }> = [];
      const responses = [
        new Response(JSON.stringify({ id: 9001, title: "Updated" }), {
          status: 200,
          headers: { "content-type": "application/json", etag: 'W/"v9"' },
        }),
        new Response(null, { status: 204, headers: { etag: 'W/"del1"' } }),
        new Response(JSON.stringify({ error: { message: "Boom" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
        new Response(null, { status: 204 }),
      ];
      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          ...(init?.method ? { method: init.method } : {}),
          headers: Object.fromEntries(new Headers(init?.headers).entries()),
          ...(typeof init?.body === "string" ? { body: init.body } : {}),
        });
        return responses.shift() ?? new Response(null, { status: 500 });
      }) as unknown as typeof fetch;
      const executor = createHostActionExecutor({ resources, fetchImpl });
      const action: FormAction = {
        id: "update-case",
        type: "submit",
        title: "Update case",
        connector: "odata-submit",
        valueModes: {
          path: "expression",
          "odata.ifMatch": "expression",
          "payloadFields.title": "expression",
          "payloadFields.households": "expression",
        },
        config: {
          path: "concat('(', text(id), ')')",
          odata: { method: "PATCH", ifMatch: "etagValue" },
          payloadFields: { title: "fullName", households: "count" },
          responseMapping: { reference: "id", title: "title" },
        },
      };
      const result = await executor.executeActionWithConnector(action, writeContext);
      expect(calls[0]).toMatchObject({
        url: "https://odata.mock/odata/Cases(42)",
        method: "PATCH",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-static": "1",
          authorization: "Bearer odata-token",
          "if-match": 'W/"v2"',
        },
        body: '{"title":"Alex","households":2}',
      });
      expect(result).toEqual({
        tokens: { reference: 9001, title: "Updated", etag: 'W/"v9"' },
        values: { title: "Updated" },
        confirmation: { reference: "9001" },
      });

      const deleteAction: FormAction = {
        ...action,
        config: { ...action.config, odata: { method: "DELETE", ifMatch: null } },
      };
      const deleted = await executor.executeActionWithConnector(deleteAction, writeContext);
      expect(calls[1]).toMatchObject({
        url: "https://odata.mock/odata/Cases(42)",
        method: "DELETE",
      });
      expect(calls[1]!.headers["if-match"]).toBeUndefined();
      expect(calls[1]!.body).toBeUndefined();
      expect(deleted).toEqual({ tokens: { etag: 'W/"del1"' } });

      await expect(executor.executeActionWithConnector(action, writeContext)).rejects.toThrow(
        /OData connector returned an error: Boom/,
      );

      // HTTP connectors execute OData writes without response mapping.
      const httpResult = await executor.executeActionWithConnector(
        { ...action, type: "http", connector: "odata-http", config: { ...action.config, responseMapping: undefined } },
        writeContext,
      );
      expect(httpResult).toEqual({});
      expect(calls[3]).toMatchObject({
        url: "https://odata.mock/odata/Cases(42)",
        method: "PATCH",
      });
      expect(calls[3]!.body).toBe('{"title":"Alex","households":2}');

      const preview = executor.previewAction(resources.getActionConnector("odata-submit")!, action, {
        values: writeContext.payload.values,
        reference: "REF-1",
      });
      expect(preview.preview).toMatchObject({
        method: "PATCH",
        url: "https://odata.mock/odata/Cases(42)",
        auth: { type: "bearer" },
        headers: { "If-Match": 'W/"v2"', "x-static": "1" },
        body: { title: "Alex", households: 2 },
      });
      expect(JSON.stringify(preview)).not.toContain("odata-token");

      await expect(
        executor.executeActionWithConnector(
          {
            ...action,
            config: { ...action.config, odata: { method: "PATCH", ifMatch: "missingEtag" }, responseMapping: undefined },
            valueModes: { ...action.valueModes, "odata.ifMatch": "expression" },
          },
          writeContext,
        ),
      ).rejects.toThrow(/OData ifMatch expression did not resolve to an entity tag/);
    } finally {
      db.close();
    }
  });

  it("executes atomic OData $batch writes and reports batch part failures", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const now = "2026-12-24T00:00:00.000Z";
      const resources = new HostResourceStore(db);
      resources.saveActionConnector(
        odataConnector({
          id: "odata-batch",
          config: {
            baseUrl: "https://odata.mock/odata",
            allowPrivate: true,
            headers: { "x-static": "1" },
            auth: { type: "bearer", token: "batch-token" },
            odata: { entitySet: "Cases", batch: { atomic: true }, ifMatch: "*" },
          },
        }),
        now,
      );
      const batchBody = [
        "--batchresp",
        "Content-Type: application/http",
        "Content-Transfer-Encoding: binary",
        "",
        "HTTP/1.1 201 Created",
        "Content-Type: application/json",
        'ETag: W/"batch-v1"',
        "",
        '{"id":10,"title":"Created"}',
        "--batchresp--",
        "",
      ].join("\r\n");
      const failedBatchBody = [
        "--batchresp",
        "Content-Type: application/http",
        "",
        "HTTP/1.1 409 Conflict",
        "Content-Type: application/json",
        "",
        '{"error":{"message":"Conflict"}}',
        "--batchresp--",
        "",
      ].join("\r\n");
      const calls: Array<{ url: string; method?: string; headers: Record<string, string>; body?: string }> = [];
      const responses = [
        new Response(batchBody, {
          status: 200,
          headers: { "content-type": "multipart/mixed; boundary=batchresp" },
        }),
        new Response(failedBatchBody, {
          status: 200,
          headers: { "content-type": "multipart/mixed; boundary=batchresp" },
        }),
      ];
      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          ...(init?.method ? { method: init.method } : {}),
          headers: Object.fromEntries(new Headers(init?.headers).entries()),
          ...(typeof init?.body === "string" ? { body: init.body } : {}),
        });
        return responses.shift() ?? new Response(null, { status: 500 });
      }) as unknown as typeof fetch;
      const executor = createHostActionExecutor({ resources, fetchImpl });
      const action: FormAction = {
        id: "create-case",
        type: "submit",
        title: "Create case",
        connector: "odata-batch",
        valueModes: { "payloadFields.title": "expression" },
        config: {
          odata: { method: "POST" },
          payloadFields: { title: "fullName" },
          responseMapping: { reference: "body.id", message: "body.title" },
        },
      };
      const result = await executor.executeActionWithConnector(action, writeContext);
      expect(calls[0]).toMatchObject({
        url: "https://odata.mock/odata/$batch",
        method: "POST",
        headers: {
          "x-static": "1",
          authorization: "Bearer batch-token",
          accept: "multipart/mixed",
        },
      });
      expect(calls[0]!.headers["content-type"]).toMatch(/^multipart\/mixed; boundary=batch_/);
      expect(calls[0]!.headers["if-match"]).toBeUndefined();
      expect(calls[0]!.body).toContain("Content-Type: multipart/mixed; boundary=changeset_");
      expect(calls[0]!.body).toContain("POST Cases HTTP/1.1");
      expect(calls[0]!.body).toContain("If-Match: *");
      expect(calls[0]!.body).toContain('{"title":"Alex"}');
      expect(result).toEqual({
        tokens: { reference: 10, message: "Created", etag: 'W/"batch-v1"' },
        confirmation: { reference: "10", message: "Created" },
      });

      await expect(executor.executeActionWithConnector(action, writeContext)).rejects.toThrow(
        /OData batch operation failed \(409\): OData batch returned an error: Conflict/,
      );

      const nonAtomicPreview = executor.previewAction(
        resources.getActionConnector("odata-batch")!,
        {
          ...action,
          config: { ...action.config, odata: { method: "POST", batch: { atomic: false, continueOnError: true } } },
        },
        { values: writeContext.payload.values, reference: "REF-1" },
      );
      expect(nonAtomicPreview.preview).toMatchObject({
        method: "POST",
        url: "https://odata.mock/odata/$batch",
        auth: { type: "bearer" },
      });
      const nonAtomicPreviewMap = nonAtomicPreview.preview as Record<string, unknown>;
      const previewHeaders = nonAtomicPreviewMap.headers as Record<string, string>;
      expect(previewHeaders["content-type"]).toMatch(/^multipart\/mixed; boundary=batch_/);
      expect(previewHeaders.Prefer).toBe("odata.continue-on-error");
      expect(String(nonAtomicPreviewMap.body)).toContain("--batch_");
      expect(String(nonAtomicPreviewMap.body)).not.toContain("changeset_");
      expect(JSON.stringify(nonAtomicPreview)).not.toContain("batch-token");
    } finally {
      db.close();
    }
  });
});
