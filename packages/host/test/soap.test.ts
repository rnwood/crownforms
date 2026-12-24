import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { FormAction } from "@crownforms/core";
import {
  applySoapWsAddressing,
  applySoapWsSecurity,
  buildMtomSoapRequest,
  decryptSoapWsSecurity,
  extractSoapAddressingMessageId,
  escapeXml,
  extractSoapActionResponse,
  extractSoapRows,
  findWsdlOperation,
  generateSoapEnvelopeFromWsdl,
  normalizeSoapContentId,
  parseMtomResponse,
  parseSoapResponse,
  parseWsdl,
  redactSoapPreviewBody,
  renderSoapEnvelope,
  resolveSoapAttachments,
  resolveSoapRequestConfig,
  soapRequestHeaders,
  validateSoapConfig,
  validateSoapMtomConfig,
  validateSoapWsAddressingConfig,
  validateSoapWsSecurityConfig,
  verifySoapAddressingResponse,
  verifySoapWsSecuritySignature,
} from "../src/soap";
import {
  HostResourceStore,
  createHostActionExecutor,
  executeLookupSource,
  validateActionConnectorConfig,
  validateLookupSourceConfig,
} from "../src/resources";

function xmlResponse(xml: string, status = 200): Response {
  return new Response(xml, { status, headers: { "content-type": "text/xml; charset=utf-8" } });
}

const CUSTOMERS_RESPONSE = `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <GetCustomersResponse xmlns="urn:demo">
      <GetCustomersResult>
        <Customer><Id>1</Id><Name>Bristol</Name></Customer>
        <Customer><Id>2</Id><Name>Bath</Name></Customer>
      </GetCustomersResult>
    </GetCustomersResponse>
  </soap:Body>
</soap:Envelope>`;

const FAULT_RESPONSE = `<?xml version="1.0"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <soap:Fault>
      <faultcode>soap:Server</faultcode>
      <faultstring>Customer service unavailable</faultstring>
    </soap:Fault>
  </soap:Body>
</soap:Envelope>`;

const FAULT_12_RESPONSE = `<?xml version="1.0"?>
<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope">
  <soap:Body>
    <soap:Fault>
      <soap:Code><soap:Value>soap:Receiver</soap:Value></soap:Code>
      <soap:Reason><soap:Text xml:lang="en">Bad SOAP 1.2 request</soap:Text></soap:Reason>
    </soap:Fault>
  </soap:Body>
</soap:Envelope>`;

const CREATE_RESPONSE = `<?xml version="1.0"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <CreateResponse xmlns="urn:demo">
      <CreateResult><CaseId>CASE-9</CaseId><Message>Created via SOAP</Message></CreateResult>
    </CreateResponse>
  </soap:Body>
</soap:Envelope>`;

const LOOKUP_ENVELOPE = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <GetCustomers xmlns="urn:demo"><Name>{{inputs.q}}</Name><Limit>{{query.limit}}</Limit></GetCustomers>
  </soap:Body>
</soap:Envelope>`;

const CREATE_ENVELOPE = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <Create xmlns="urn:demo"><Reference>{{reference}}</Reference><Name>{{payload.values.name}}</Name></Create>
  </soap:Body>
</soap:Envelope>`;

describe("SOAP config validation and XML helpers", () => {
  it("validates SOAP config/envelopes, escapes templates, builds versioned headers and extracts rows/actions/faults", () => {
    const config = validateSoapConfig(
      {
        envelope: `<soap:Envelope xmlns:soap="x"><soap:Body><Get><Id>{{inputs.id}}</Id></Get></soap:Body></soap:Envelope>`,
        action: " urn:Get ",
        soapVersion: "1.2",
        responsePath: " Envelope.Body.GetResponse ",
      },
      { requireEnvelope: true },
    );
    expect(config).toEqual({
      envelope: `<soap:Envelope xmlns:soap="x"><soap:Body><Get><Id>{{inputs.id}}</Id></Get></soap:Body></soap:Envelope>`,
      action: "urn:Get",
      soapVersion: "1.2",
      responsePath: "Envelope.Body.GetResponse",
    });
    expect(validateSoapConfig({ action: "urn:OnlyAction" })).toEqual({ action: "urn:OnlyAction" });
    expect(() => validateSoapConfig({}, { requireEnvelope: true })).toThrow(/requires an envelope/);
    expect(() => validateSoapConfig(null)).toThrow(/JSON object/);
    expect(() => validateSoapConfig({ envelope: 5 })).toThrow(/envelope must be an XML string/);
    expect(() => validateSoapConfig({ envelope: "<Envelope><Body></Envelope>" })).toThrow(/envelope XML is invalid/);
    expect(() => validateSoapConfig({ envelope: "<Envelope/>", action: 5 })).toThrow(/action must be a string/);
    expect(() => validateSoapConfig({ envelope: "<Envelope/>", soapVersion: "1.3" })).toThrow(/soapVersion/);
    expect(() => validateSoapConfig({ envelope: "<Envelope/>", responsePath: 1 })).toThrow(/responsePath/);

    expect(escapeXml(`A&B <tag attr="x" 'y'>`)).toBe("A&amp;B &lt;tag attr=&quot;x&quot; &apos;y&apos;&gt;");
    const template = `<q>{{inputs.q}}</q><n>{{query.limit}}</n><missing>{{inputs.missing}}</missing><obj>{{inputs.obj}}</obj>`;
    const rendered = renderSoapEnvelope(template, {
      inputs: { q: `A&B <Ltd>`, obj: { x: 1 } },
      query: { limit: 5 },
    });
    expect(rendered).toBe(
      `<q>A&amp;B &lt;Ltd&gt;</q><n>5</n><missing></missing><obj>{&quot;x&quot;:1}</obj>`,
    );

    expect(soapRequestHeaders({ action: "urn:Get" })).toEqual({
      "content-type": "text/xml; charset=utf-8",
      accept: "text/xml, application/soap+xml",
      SOAPAction: '"urn:Get"',
    });
    expect(soapRequestHeaders({ action: "urn:Get", soapVersion: "1.2" })).toEqual({
      "content-type": 'application/soap+xml; charset=utf-8; action="urn:Get"',
      accept: "application/soap+xml, text/xml",
    });

    const parsed = parseSoapResponse(CUSTOMERS_RESPONSE, "SOAP lookup");
    const pathRows = extractSoapRows(parsed, "Envelope.Body.GetCustomersResponse.GetCustomersResult.Customer");
    expect(pathRows).toEqual([
      { Id: "1", Name: "Bristol" },
      { Id: "2", Name: "Bath" },
    ]);
    expect(extractSoapRows(parsed)).toHaveLength(2);
    expect(extractSoapRows(parsed, "Body.GetCustomersResponse.GetCustomersResult.Customer.0")).toEqual([
      { Id: "1", Name: "Bristol" },
    ]);
    expect(() => extractSoapRows(parsed, "Envelope.Body.Missing")).toThrow(/response path "Envelope.Body.Missing" was not found/);
    expect(() => parseSoapResponse(FAULT_RESPONSE)).toThrow(/SOAP fault: Customer service unavailable/);
    expect(() => parseSoapResponse(FAULT_12_RESPONSE)).toThrow(/SOAP fault: Bad SOAP 1\.2 request/);
    expect(() => parseSoapResponse("<not-xml")).toThrow(/invalid XML/);
    expect(() => parseSoapResponse("   ")).toThrow(/empty SOAP response/);

    const create = parseSoapResponse(CREATE_RESPONSE);
    expect(extractSoapActionResponse(create, "Body.CreateResponse.CreateResult")).toEqual({
      CaseId: "CASE-9",
      Message: "Created via SOAP",
    });
    expect(extractSoapActionResponse(create)).toMatchObject({ Envelope: { Body: expect.any(Object) } });
  });
});

describe("SOAP lookup source adapter", () => {
  it("posts generated SOAP envelopes with SOAP headers/auth, extracts response rows and surfaces SOAP faults", async () => {
    const config = {
      url: "https://soap.mock/CustomerService",
      allowPrivate: true,
      headers: { "x-static": "1" },
      auth: { type: "bearer", token: "soap-token" },
      displayField: "Name",
      valueField: "Id",
      soap: {
        envelope: LOOKUP_ENVELOPE,
        action: "urn:demo/GetCustomers",
        soapVersion: "1.1",
        responsePath: "Envelope.Body.GetCustomersResponse.GetCustomersResult.Customer",
      },
    };
    expect(() => validateLookupSourceConfig("http", config)).not.toThrow();
    expect(() =>
      validateLookupSourceConfig("http", { ...config, soap: { envelope: "<bad>" } }),
    ).toThrow(/envelope XML is invalid/);
    expect(() =>
      validateLookupSourceConfig("http", { ...config, graphql: { query: "query { ping }" } }),
    ).toThrow(/combine soap/);

    const calls: Array<{ url: string; method?: string; headers: Record<string, string>; body: string }> = [];
    const responses: Response[] = [
      xmlResponse(CUSTOMERS_RESPONSE),
      xmlResponse(FAULT_RESPONSE),
      new Response("not xml", { status: 200, headers: { "content-type": "text/xml" } }),
    ];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        ...(init?.method ? { method: init.method } : {}),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: String(init?.body ?? ""),
      });
      return responses.shift() ?? xmlResponse(CUSTOMERS_RESPONSE);
    }) as unknown as typeof fetch;
    const source = {
      id: "soap-customers",
      name: "SOAP customers",
      type: "http" as const,
      aliases: [],
      config,
      enabled: true,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    };
    const choices = await executeLookupSource(
      source,
      { inputs: { q: "A&B <Ltd>" }, query: { limit: 5 } },
      { db: undefined, fetchImpl },
    );
    expect(choices).toMatchObject([
      { label: "Bristol", value: "1" },
      { label: "Bath", value: "2" },
    ]);
    expect(calls[0]).toMatchObject({
      url: "https://soap.mock/CustomerService",
      method: "POST",
      headers: {
        "content-type": "text/xml; charset=utf-8",
        accept: "text/xml, application/soap+xml",
        soapaction: '"urn:demo/GetCustomers"',
        "x-static": "1",
        authorization: "Bearer soap-token",
      },
    });
    expect(calls[0]?.body).toContain("<Name>A&amp;B &lt;Ltd&gt;</Name>");
    expect(calls[0]?.body).toContain("<Limit>5</Limit>");

    await expect(
      executeLookupSource(source, { inputs: { q: "x" }, query: { limit: 5 } }, { db: undefined, fetchImpl }),
    ).rejects.toThrow(/SOAP fault: Customer service unavailable/);
    await expect(
      executeLookupSource(source, { inputs: { q: "x" }, query: { limit: 5 } }, { db: undefined, fetchImpl }),
    ).rejects.toThrow(/invalid XML/);
  });
});

describe("SOAP action connector adapter", () => {
  it("executes HTTP and submit SOAP connectors with envelope templating, faults, response mapping and safe previews", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const resources = new HostResourceStore(db);
      const now = "2026-12-24T12:00:00.000Z";
      const httpConfig = {
        baseUrl: "https://soap.mock/Service",
        allowPrivate: true,
        headers: { "x-trace": "1" },
        auth: { type: "bearer", token: "secret-soap-token" },
        soap: { envelope: CREATE_ENVELOPE, action: "urn:demo/Create", soapVersion: "1.1" },
      };
      const submitConfig = {
        baseUrl: "https://soap.mock/Service",
        allowPrivate: true,
        soap: {
          envelope: CREATE_ENVELOPE,
          action: "urn:demo/Create",
          soapVersion: "1.2",
          responsePath: "Body.CreateResponse.CreateResult",
        },
      };
      expect(() => validateActionConnectorConfig("http", httpConfig)).not.toThrow();
      expect(() => validateActionConnectorConfig("submit", submitConfig)).not.toThrow();
      expect(() =>
        validateActionConnectorConfig("http", { ...httpConfig, soap: { envelope: "<bad" } }),
      ).toThrow(/envelope XML is invalid/);
      expect(() =>
        validateActionConnectorConfig("http", { ...httpConfig, graphql: { query: "query { ping }" } }),
      ).toThrow(/combine soap and graphql/);
      expect(() => validateActionConnectorConfig("http", { baseUrl: "https://soap.mock", soap: {} })).not.toThrow();
      resources.saveActionConnector(
        { id: "soap-http", name: "SOAP notify", type: "http", aliases: [], config: httpConfig, enabled: true },
        now,
      );
      resources.saveActionConnector(
        { id: "soap-submit", name: "SOAP submit", type: "submit", aliases: [], config: submitConfig, enabled: true },
        now,
      );
      resources.saveActionConnector(
        { id: "soap-empty", name: "SOAP no envelope", type: "http", aliases: [], config: { baseUrl: "https://soap.mock/Service", allowPrivate: true, soap: { action: "urn:x" } }, enabled: true },
        now,
      );

      const calls: Array<{ url: string; method?: string; headers: Record<string, string>; body: string }> = [];
      const responses: Response[] = [
        xmlResponse(CREATE_RESPONSE),
        xmlResponse(CREATE_RESPONSE),
        xmlResponse(CREATE_RESPONSE),
        xmlResponse(FAULT_RESPONSE),
      ];
      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          ...(init?.method ? { method: init.method } : {}),
          headers: Object.fromEntries(new Headers(init?.headers).entries()),
          body: String(init?.body ?? ""),
        });
        return responses.shift() ?? xmlResponse(CREATE_RESPONSE);
      }) as unknown as typeof fetch;
      const executor = createHostActionExecutor({ resources, fetchImpl });
      const context = {
        definition: { format: "crownforms/form" as const, version: "1.0" as const, id: "f", name: "f", title: "Form", sections: [] },
        payload: {
          formId: "f",
          name: "f",
          title: "Form",
          values: { name: "Ada & Bob" },
          tokens: {},
          valid: true,
          submittedAt: now,
          reference: "REF-9",
        },
      };
      const httpAction: FormAction = {
        id: "notify",
        type: "http",
        title: "Notify",
        connector: "soap-http",
        config: {},
      };
      await executor.executeActionWithConnector(httpAction, context);
      expect(calls[0]).toMatchObject({
        url: "https://soap.mock/Service",
        method: "POST",
        headers: {
          "content-type": "text/xml; charset=utf-8",
          soapaction: '"urn:demo/Create"',
          "x-trace": "1",
          authorization: "Bearer secret-soap-token",
        },
      });
      expect(calls[0]?.body).toContain("<Reference>REF-9</Reference>");
      expect(calls[0]?.body).toContain("<Name>Ada &amp; Bob</Name>");

      const submitAction: FormAction = {
        id: "create",
        type: "submit",
        title: "Create",
        connector: "soap-submit",
        config: { responseMapping: { reference: "CaseId", message: "Message" } },
      };
      const result = await executor.executeActionWithConnector(submitAction, context);
      expect(calls[1]).toMatchObject({
        headers: {
          "content-type": 'application/soap+xml; charset=utf-8; action="urn:demo/Create"',
        },
      });
      expect(result).toEqual({
        tokens: { reference: "CASE-9", message: "Created via SOAP" },
        confirmation: { reference: "CASE-9", message: "Created via SOAP" },
      });

      // Action-level soap overrides are supported and validated.
      await expect(
        executor.executeActionWithConnector(
          {
            ...httpAction,
            config: {
              soap: {
                envelope: `<soap:Envelope xmlns:soap="x"><soap:Body><Other>{{reference}}</Other></soap:Body></soap:Envelope>`,
                action: "urn:demo/Other",
              },
            },
          },
          context,
        ),
      ).resolves.toEqual({});
      expect(calls[2]?.headers.soapaction).toBe('"urn:demo/Other"');
      expect(calls[2]?.body).toContain("<Other>REF-9</Other>");

      await expect(executor.executeActionWithConnector(httpAction, context)).rejects.toThrow(
        /SOAP fault: Customer service unavailable/,
      );

      const preview = executor.previewAction(resources.getActionConnector("soap-http")!, httpAction, {
        values: { name: "Ada" },
        reference: "REF-2",
      });
      expect(preview.preview).toMatchObject({
        method: "POST",
        url: "https://soap.mock/Service",
        auth: { type: "bearer" },
      });
      const previewBody = String((preview.preview as { body?: unknown }).body ?? "");
      expect(previewBody).toContain("<Reference>REF-2</Reference>");
      expect(previewBody).toContain("<Name>Ada</Name>");
      expect(JSON.stringify(preview)).not.toContain("secret-soap-token");

      await expect(
        executor.executeActionWithConnector(
          { ...httpAction, connector: "soap-empty", config: {} },
          context,
        ),
      ).rejects.toThrow(/requires an envelope XML template/);
    } finally {
      db.close();
    }
  });
});

const WSDL_XML = `<?xml version="1.0" encoding="UTF-8"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/"
  xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
  xmlns:tns="urn:demo"
  xmlns:xsd="http://www.w3.org/2001/XMLSchema"
  targetNamespace="urn:demo">
  <wsdl:types>
    <xsd:schema targetNamespace="urn:demo" elementFormDefault="qualified">
      <xsd:element name="GetCustomers" type="tns:GetCustomersRequest"/>
      <xsd:complexType name="GetCustomersRequest">
        <xsd:sequence>
          <xsd:element name="Name" type="xsd:string" minOccurs="0"/>
          <xsd:element name="Limit" type="xsd:int"/>
          <xsd:element name="Filter">
            <xsd:complexType>
              <xsd:sequence><xsd:element name="Region" type="xsd:string"/></xsd:sequence>
            </xsd:complexType>
          </xsd:element>
        </xsd:sequence>
      </xsd:complexType>
      <xsd:element name="GetCustomersResponse" type="tns:GetCustomersResponseType"/>
      <xsd:complexType name="GetCustomersResponseType">
        <xsd:sequence><xsd:element name="Customer" type="tns:Customer" maxOccurs="unbounded"/></xsd:sequence>
      </xsd:complexType>
      <xsd:complexType name="Customer">
        <xsd:sequence>
          <xsd:element name="Id" type="xsd:string"/>
          <xsd:element name="Name" type="xsd:string"/>
        </xsd:sequence>
      </xsd:complexType>
      <xsd:element name="CreateCase" type="tns:CreateCaseRequest"/>
      <xsd:complexType name="CreateCaseRequest">
        <xsd:sequence>
          <xsd:element name="Reference" type="xsd:string"/>
          <xsd:element name="Document" type="xsd:base64Binary"/>
        </xsd:sequence>
      </xsd:complexType>
    </xsd:schema>
  </wsdl:types>
  <wsdl:message name="GetCustomersInput"><wsdl:part name="parameters" element="tns:GetCustomers"/></wsdl:message>
  <wsdl:message name="GetCustomersOutput"><wsdl:part name="parameters" element="tns:GetCustomersResponse"/></wsdl:message>
  <wsdl:message name="CreateCaseInput"><wsdl:part name="parameters" element="tns:CreateCase"/></wsdl:message>
  <wsdl:portType name="CustomerPortType">
    <wsdl:operation name="GetCustomers">
      <wsdl:input message="tns:GetCustomersInput"/>
      <wsdl:output message="tns:GetCustomersOutput"/>
    </wsdl:operation>
    <wsdl:operation name="CreateCase"><wsdl:input message="tns:CreateCaseInput"/></wsdl:operation>
  </wsdl:portType>
  <wsdl:binding name="CustomerSoapBinding" type="tns:CustomerPortType">
    <soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="GetCustomers">
      <soap:operation soapAction="urn:demo/GetCustomers"/>
      <wsdl:input><soap:body use="literal"/></wsdl:input>
      <wsdl:output><soap:body use="literal"/></wsdl:output>
    </wsdl:operation>
    <wsdl:operation name="CreateCase">
      <soap:operation soapAction="urn:demo/CreateCase" style="document"/>
      <wsdl:input><soap:body use="literal" parts="parameters"/></wsdl:input>
    </wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="CustomerService">
    <wsdl:port name="CustomerSoapPort" binding="tns:CustomerSoapBinding">
      <soap:address location="https://soap.mock/Service"/>
    </wsdl:port>
  </wsdl:service>
</wsdl:definitions>`;

function mtomResponse(boundary: string, envelope: string, attachmentBase64: string): { contentType: string; body: Uint8Array } {
  const body = Buffer.from(
    [
      `--${boundary}`,
      'Content-Type: application/xop+xml; charset=utf-8; type="text/xml"',
      "Content-Transfer-Encoding: 8bit",
      "Content-ID: <root@crownforms>",
      "",
      envelope,
      `--${boundary}`,
      "Content-Type: application/pdf",
      "Content-Transfer-Encoding: base64",
      "Content-ID: <doc1@crownforms>",
      'Content-Disposition: attachment; filename="document.pdf"',
      "",
      attachmentBase64,
      `--${boundary}--`,
      "",
    ].join("\r\n"),
    "utf8",
  );
  return {
    contentType: `multipart/related; type="application/xop+xml"; boundary="${boundary}"; start="<root@crownforms>"; start-info="text/xml"`,
    body: new Uint8Array(body),
  };
}

describe("SOAP WSDL parsing and operation generation", () => {
  it("parses WSDL 1.1 services, operations, SOAP actions, schema fields and generates envelopes", () => {
    const wsdl = parseWsdl(WSDL_XML);
    expect(wsdl).toMatchObject({
      targetNamespace: "urn:demo",
      services: [
        {
          name: "CustomerService",
          ports: [
            {
              name: "CustomerSoapPort",
              binding: "CustomerSoapBinding",
              endpointUrl: "https://soap.mock/Service",
              soapVersion: "1.1",
            },
          ],
        },
      ],
    });
    expect(wsdl.operations.map((operation) => operation.name)).toEqual(["GetCustomers", "CreateCase"]);
    const getCustomers = findWsdlOperation(wsdl, "GetCustomers");
    expect(getCustomers).toMatchObject({
      soapAction: "urn:demo/GetCustomers",
      soapVersion: "1.1",
      style: "document",
      endpointUrl: "https://soap.mock/Service",
      serviceName: "CustomerService",
      portName: "CustomerSoapPort",
      bindingName: "CustomerSoapBinding",
      portTypeName: "CustomerPortType",
    });
    expect(getCustomers.input).toMatchObject({
      element: "GetCustomers",
      namespace: "urn:demo",
      fields: [
        { name: "Name", type: "string", minOccurs: "0" },
        { name: "Limit", type: "int" },
        { name: "Filter", children: [{ name: "Region", type: "string" }] },
      ],
    });
    expect(getCustomers.output).toMatchObject({
      element: "GetCustomersResponse",
      namespace: "urn:demo",
      fields: [
        {
          name: "Customer",
          repeatable: true,
          maxOccurs: "unbounded",
          children: [
            { name: "Id", type: "string" },
            { name: "Name", type: "string" },
          ],
        },
      ],
    });

    const generated = generateSoapEnvelopeFromWsdl(WSDL_XML, "GetCustomers", { placeholder: "inputs" });
    expect(generated.operation.name).toBe("GetCustomers");
    expect(generated.soapAction).toBe("urn:demo/GetCustomers");
    expect(generated.soapVersion).toBe("1.1");
    expect(generated.endpointUrl).toBe("https://soap.mock/Service");
    expect(generated.envelope).toContain('<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">');
    expect(generated.envelope).toContain('<GetCustomers xmlns="urn:demo">');
    expect(generated.envelope).toContain("<Name>{{inputs.Name}}</Name>");
    expect(generated.envelope).toContain("<Limit>{{inputs.Limit}}</Limit>");
    expect(generated.envelope).toContain("<Filter>");
    expect(generated.envelope).toContain("<Region>{{inputs.Filter.Region}}</Region>");

    const configured = validateSoapConfig({ wsdl: WSDL_XML, operation: "GetCustomers" }, { requireEnvelope: true });
    expect(configured).toEqual({ wsdl: WSDL_XML, operation: "GetCustomers" });
    const resolved = resolveSoapRequestConfig(configured, { placeholder: "payload", requireEnvelope: true });
    expect(resolved.config).toMatchObject({
      action: "urn:demo/GetCustomers",
      soapVersion: "1.1",
      operation: "GetCustomers",
    });
    expect(resolved.config.envelope).toContain("<Name>{{payload.values.Name}}</Name>");
    expect(resolved.config.envelope).toContain("<Region>{{payload.values.Filter.Region}}</Region>");
    expect(resolved.operation?.name).toBe("GetCustomers");
    const override = resolveSoapRequestConfig(
      { wsdl: WSDL_XML, operation: "GetCustomers", action: "urn:override", soapVersion: "1.2" },
      { placeholder: "empty" },
    );
    expect(override.config.action).toBe("urn:override");
    expect(override.config.soapVersion).toBe("1.2");
    expect(override.config.envelope).toContain("http://www.w3.org/2003/05/soap-envelope");

    expect(() => validateSoapConfig({ wsdl: WSDL_XML })).toThrow(/requires operation/);
    expect(() => validateSoapConfig({ wsdl: WSDL_XML, operation: "Missing" })).toThrow(/was not found/);
    expect(() => validateSoapConfig({ wsdl: "<not-wsdl" })).toThrow(/SOAP wsdl is invalid/);
    expect(() => validateSoapConfig({ operation: "GetCustomers" })).toThrow(/requires a wsdl/);
    expect(() => findWsdlOperation(WSDL_XML, "Missing")).toThrow(/was not found/);
    expect(() => parseWsdl("")).toThrow(/empty/);
    expect(() => parseWsdl("<root/>")).toThrow(/definitions/);
  });

  it("executes SOAP lookups and submit actions using WSDL-generated envelopes", async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: String(init?.body ?? ""),
      });
      return xmlResponse(String(init?.body ?? "").includes("<GetCustomers") ? CUSTOMERS_RESPONSE : CREATE_RESPONSE);
    }) as unknown as typeof fetch;
    const lookupSource = {
      id: "wsdl-lookup",
      name: "WSDL lookup",
      type: "http" as const,
      aliases: [],
      config: {
        url: "https://soap.mock/Service",
        allowPrivate: true,
        displayField: "Name",
        valueField: "Id",
        soap: {
          wsdl: WSDL_XML,
          operation: "GetCustomers",
          responsePath: "Envelope.Body.GetCustomersResponse.GetCustomersResult.Customer",
        },
      },
      enabled: true,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    };
    expect(() => validateLookupSourceConfig("http", lookupSource.config)).not.toThrow();
    const choices = await executeLookupSource(
      lookupSource,
      { inputs: { Name: "A&B <Ltd>", Limit: 5, Filter: { Region: "South" } } },
      { db: undefined, fetchImpl },
    );
    expect(choices).toMatchObject([
      { label: "Bristol", value: "1" },
      { label: "Bath", value: "2" },
    ]);
    expect(calls[0]?.headers).toMatchObject({
      "content-type": "text/xml; charset=utf-8",
      soapaction: '"urn:demo/GetCustomers"',
    });
    expect(calls[0]?.body).toContain("<Name>A&amp;B &lt;Ltd&gt;</Name>");
    expect(calls[0]?.body).toContain("<Limit>5</Limit>");
    expect(calls[0]?.body).toContain("<Region>South</Region>");

    const db = new DatabaseSync(":memory:");
    try {
      const resources = new HostResourceStore(db);
      resources.saveActionConnector(
        {
          id: "wsdl-submit",
          name: "WSDL submit",
          type: "submit",
          aliases: [],
          enabled: true,
          config: {
            baseUrl: "https://soap.mock/Service",
            allowPrivate: true,
            soap: {
              wsdl: WSDL_XML,
              operation: "CreateCase",
              responsePath: "Body.CreateResponse.CreateResult",
            },
          },
        },
        "2026-12-24T00:00:00.000Z",
      );
      const executor = createHostActionExecutor({ resources, fetchImpl });
      const context = {
        definition: { format: "crownforms/form" as const, version: "1.0" as const, id: "f", name: "f", title: "Form", sections: [] },
        payload: {
          formId: "f",
          name: "f",
          title: "Form",
          values: { Reference: "REF-9", Document: "ZGF0YQ==" },
          tokens: {},
          valid: true,
          submittedAt: "2026-12-24T00:00:00.000Z",
          reference: "REF-9",
        },
      };
      const result = await executor.executeActionWithConnector(
        {
          id: "create",
          type: "submit",
          title: "Create",
          connector: "wsdl-submit",
          config: { responseMapping: { reference: "CaseId", message: "Message" } },
        },
        context,
      );
      expect(calls[1]?.headers).toMatchObject({ soapaction: '"urn:demo/CreateCase"' });
      expect(calls[1]?.body).toContain("<Reference>REF-9</Reference>");
      expect(calls[1]?.body).toContain("<Document>ZGF0YQ==</Document>");
      expect(result).toEqual({
        tokens: { reference: "CASE-9", message: "Created via SOAP" },
        confirmation: { reference: "CASE-9", message: "Created via SOAP" },
      });
    } finally {
      db.close();
    }
  });
});

describe("SOAP MTOM attachments", () => {
  it("validates MTOM config, resolves base64/data-URL attachments, builds multipart requests and parses responses", () => {
    expect(normalizeSoapContentId("doc1")).toBe("doc1@crownforms");
    expect(normalizeSoapContentId("<doc@example>")).toBe("doc@example");
    expect(validateSoapMtomConfig(true)).toEqual({ enabled: true });
    expect(validateSoapMtomConfig(false)).toEqual({ enabled: false });
    expect(validateSoapMtomConfig({ enabled: true })).toEqual({ enabled: true });
    expect(() => validateSoapMtomConfig("yes")).toThrow(/boolean or JSON object/);
    expect(() => validateSoapMtomConfig({ enabled: "yes" })).toThrow(/enabled/);
    expect(() => validateSoapMtomConfig({ attachments: {} })).toThrow(/attachments must be an array/);
    expect(() => validateSoapMtomConfig({ attachments: ["x"] })).toThrow(/attachment 1 must be a JSON object/);
    expect(() => validateSoapMtomConfig({ attachments: [{ contentType: "", content: "x" }] })).toThrow(/contentType/);
    expect(() => validateSoapMtomConfig({ attachments: [{ contentType: "text/plain", content: "" }] })).toThrow(/base64 content/);
    expect(() =>
      validateSoapMtomConfig({ attachments: [{ contentType: "text/plain", content: "eA==", filename: "bad\nname" }] }),
    ).toThrow(/filename/);
    expect(() =>
      validateSoapMtomConfig({ attachments: [{ contentType: "text/plain", content: "eA==", contentId: "bad id" }] }),
    ).toThrow(/contentId/);

    const mtom = validateSoapMtomConfig({
      enabled: true,
      attachments: [
        {
          contentId: "doc1",
          contentType: "application/pdf",
          content: "{{payload.values.fileBase64}}",
          filename: "{{payload.values.fileName}}",
        },
        { contentType: "text/plain", content: "data:text/plain;base64,SGVsbG8=" },
      ],
    });
    expect(mtom?.attachments?.[0]?.contentId).toBe("doc1@crownforms");
    const pdfBase64 = Buffer.from("PDFDATA").toString("base64");
    const resolvedAttachments = resolveSoapAttachments(mtom, {
      payload: { values: { fileBase64: `data:application/pdf;base64,${pdfBase64}`, fileName: "permit.pdf" } },
    });
    expect(resolvedAttachments).toEqual([
      {
        contentId: "doc1@crownforms",
        contentType: "application/pdf",
        base64: pdfBase64,
        filename: "permit.pdf",
      },
      {
        contentId: "attachment2@crownforms",
        contentType: "text/plain",
        base64: "SGVsbG8=",
      },
    ]);
    expect(() =>
      resolveSoapAttachments(
        { enabled: true, attachments: [{ contentType: "text/plain", content: "not base64!!" }] },
        {},
      ),
    ).toThrow(/must be base64/);
    expect(resolveSoapAttachments({ enabled: false, attachments: mtom?.attachments }, {})).toEqual([]);
    expect(resolveSoapAttachments({ enabled: true }, {})).toEqual([]);

    const envelope = '<soap:Envelope xmlns:soap="x"><soap:Body><Doc/></soap:Body></soap:Envelope>';
    const request = buildMtomSoapRequest(envelope, resolvedAttachments, {
      boundary: "mtom_test",
      rootContentId: "root@crownforms",
      soapVersion: "1.1",
    });
    expect(request.contentType).toBe(
      'multipart/related; type="application/xop+xml"; boundary="mtom_test"; start="<root@crownforms>"; start-info="text/xml"',
    );
    expect(request.body).toContain("Content-Type: application/xop+xml; charset=utf-8; type=\"text/xml\"");
    expect(request.body).toContain("Content-ID: <root@crownforms>");
    expect(request.body).toContain(envelope);
    expect(request.body).toContain("Content-Type: application/pdf");
    expect(request.body).toContain("Content-Transfer-Encoding: base64");
    expect(request.body).toContain("Content-ID: <doc1@crownforms>");
    expect(request.body).toContain('Content-Disposition: attachment; filename="permit.pdf"');
    expect(request.body).toContain(pdfBase64);
    expect(request.body.endsWith("--mtom_test--\r\n")).toBe(true);
    expect(() => buildMtomSoapRequest("", resolvedAttachments)).toThrow(/requires a SOAP envelope/);
    expect(() => buildMtomSoapRequest(envelope, [])).toThrow(/at least one attachment/);
    expect(() =>
      buildMtomSoapRequest(envelope, resolvedAttachments, { boundary: "--bad" }),
    ).toThrow(/boundary/);

    const response = mtomResponse("resp", CUSTOMERS_RESPONSE, pdfBase64);
    const parsed = parseMtomResponse(response.contentType, response.body);
    expect(parsed.envelopeXml).toBe(CUSTOMERS_RESPONSE);
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0]).toMatchObject({
      contentId: "doc1@crownforms",
      contentType: "application/pdf",
      contentTransferEncoding: "base64",
      filename: "document.pdf",
      text: "PDFDATA",
    });
    expect(Buffer.from(parsed.attachments[0]!.content).toString("utf8")).toBe("PDFDATA");
    expect(() => parseMtomResponse("text/xml", "")).toThrow(/missing a multipart\/related boundary/);
    expect(() =>
      parseMtomResponse('multipart/related; boundary="empty"', "--empty--\r\n"),
    ).toThrow(/did not contain any parts/);
  });

  it("sends and parses MTOM attachments for lookups and submit actions", async () => {
    const pdfBase64 = Buffer.from("PDFDATA").toString("base64");
    const uploadEnvelope = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <Upload xmlns="urn:demo">
      <Document><xop:Include xmlns:xop="http://www.w3.org/2004/08/xop/include" href="cid:doc1@crownforms"/></Document>
    </Upload>
  </soap:Body>
</soap:Envelope>`;
    const actionEnvelope = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <Create xmlns="urn:demo">
      <Reference>{{reference}}</Reference>
      <Document><xop:Include xmlns:xop="http://www.w3.org/2004/08/xop/include" href="cid:doc1@crownforms"/></Document>
    </Create>
  </soap:Body>
</soap:Envelope>`;
    const calls: Array<{ headers: Record<string, string>; body: string }> = [];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: String(init?.body ?? ""),
      });
      const responseEnvelope = calls.length === 1 ? CUSTOMERS_RESPONSE : CREATE_RESPONSE;
      const mtom = mtomResponse("resp", responseEnvelope, pdfBase64);
      return new Response(mtom.body as unknown as BodyInit, {
        status: 200,
        headers: { "content-type": mtom.contentType },
      });
    }) as unknown as typeof fetch;
    const lookupSource = {
      id: "soap-mtom-lookup",
      name: "SOAP MTOM lookup",
      type: "http" as const,
      aliases: [],
      config: {
        url: "https://soap.mock/Upload",
        allowPrivate: true,
        displayField: "Name",
        valueField: "Id",
        soap: {
          envelope: uploadEnvelope,
          action: "urn:demo/Upload",
          responsePath: "Envelope.Body.GetCustomersResponse.GetCustomersResult.Customer",
          mtom: {
            enabled: true,
            attachments: [
              {
                contentId: "doc1",
                contentType: "application/pdf",
                content: "{{inputs.fileBase64}}",
                filename: "upload.pdf",
              },
            ],
          },
        },
      },
      enabled: true,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    };
    expect(() => validateLookupSourceConfig("http", lookupSource.config)).not.toThrow();
    const choices = await executeLookupSource(
      lookupSource,
      { inputs: { fileBase64: pdfBase64 } },
      { db: undefined, fetchImpl },
    );
    expect(choices).toMatchObject([
      { label: "Bristol", value: "1" },
      { label: "Bath", value: "2" },
    ]);
    expect(calls[0]?.headers["content-type"]).toContain("multipart/related");
    expect(calls[0]?.headers["content-type"]).toContain("boundary=");
    expect(calls[0]?.headers.accept).toContain("multipart/related");
    expect(calls[0]?.headers.soapaction).toBe('"urn:demo/Upload"');
    expect(calls[0]?.body).toContain("Content-ID: <doc1@crownforms>");
    expect(calls[0]?.body).toContain(pdfBase64);
    expect(calls[0]?.body).toContain("<xop:Include");

    await expect(
      executeLookupSource(
        {
          ...lookupSource,
          config: {
            ...lookupSource.config,
            soap: {
              ...lookupSource.config.soap,
              mtom: {
                enabled: true,
                attachments: [{ contentType: "text/plain", content: "{{inputs.missing}}" }],
              },
            },
          },
        },
        { inputs: {} },
        { db: undefined, fetchImpl },
      ),
    ).rejects.toThrow(/must be base64/);

    const db = new DatabaseSync(":memory:");
    try {
      const resources = new HostResourceStore(db);
      resources.saveActionConnector(
        {
          id: "soap-mtom-submit",
          name: "SOAP MTOM submit",
          type: "submit",
          aliases: [],
          enabled: true,
          config: {
            baseUrl: "https://soap.mock/Create",
            allowPrivate: true,
            soap: {
              envelope: actionEnvelope,
              action: "urn:demo/Create",
              soapVersion: "1.2",
              responsePath: "Body.CreateResponse.CreateResult",
              mtom: {
                enabled: true,
                attachments: [
                  {
                    contentId: "doc1@crownforms",
                    contentType: "application/pdf",
                    content: "{{payload.values.fileBase64}}",
                    filename: "permit.pdf",
                  },
                ],
              },
            },
          },
        },
        "2026-12-24T00:00:00.000Z",
      );
      const executor = createHostActionExecutor({ resources, fetchImpl });
      const context = {
        definition: { format: "crownforms/form" as const, version: "1.0" as const, id: "f", name: "f", title: "Form", sections: [] },
        payload: {
          formId: "f",
          name: "f",
          title: "Form",
          values: { fileBase64: pdfBase64 },
          tokens: {},
          valid: true,
          submittedAt: "2026-12-24T00:00:00.000Z",
          reference: "REF-9",
        },
      };
      const result = await executor.executeActionWithConnector(
        {
          id: "create",
          type: "submit",
          title: "Create",
          connector: "soap-mtom-submit",
          config: { responseMapping: { reference: "CaseId", message: "Message" } },
        },
        context,
      );
      expect(calls[1]?.headers["content-type"]).toContain("multipart/related");
      expect(calls[1]?.headers["content-type"]).toContain("start-info");
      expect(calls[1]?.body).toContain("Content-ID: <doc1@crownforms>");
      expect(calls[1]?.body).toContain(pdfBase64);
      expect(calls[1]?.body).toContain("<Reference>REF-9</Reference>");
      expect(result).toEqual({
        tokens: { reference: "CASE-9", message: "Created via SOAP" },
        confirmation: { reference: "CASE-9", message: "Created via SOAP" },
      });
    } finally {
      db.close();
    }
  });
});

describe("SOAP WS-Security UsernameToken, Timestamp and XMLDSig", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const { publicKey: otherPublicKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  it("validates WS-Security configs and builds UsernameToken/Timestamp headers", () => {
    expect(validateSoapWsSecurityConfig(undefined)).toBeUndefined();
    expect(validateSoapWsSecurityConfig(false)).toBeUndefined();
    expect(() => validateSoapWsSecurityConfig("yes")).toThrow(/must be a JSON object/);
    expect(() => validateSoapWsSecurityConfig({})).toThrow(/must configure usernameToken/);
    expect(() => validateSoapConfig({ envelope: "<Envelope/>", wsSecurity: {} })).toThrow(/must configure/);
    expect(() =>
      validateSoapWsSecurityConfig({ usernameToken: { username: "" } }),
    ).toThrow(/requires a username/);
    expect(() =>
      validateSoapWsSecurityConfig({ usernameToken: { username: "ada", passwordType: "PasswordDigest" } }),
    ).toThrow(/PasswordDigest requires a password/);
    expect(() =>
      validateSoapWsSecurityConfig({ usernameToken: { username: "ada", passwordType: "Other" } }),
    ).toThrow(/passwordType/);
    expect(() =>
      validateSoapWsSecurityConfig({ usernameToken: { username: "ada", includeNonce: "yes" } }),
    ).toThrow(/includeNonce/);
    expect(() => validateSoapWsSecurityConfig({ usernameToken: { username: "ada", password: 5 } })).toThrow(/password must be a string/);
    expect(() => validateSoapWsSecurityConfig({ timestamp: { ttlSeconds: 0 } })).toThrow(/ttlSeconds/);
    expect(() => validateSoapWsSecurityConfig({ timestamp: { ttlSeconds: 90000 } })).toThrow(/ttlSeconds/);
    expect(() => validateSoapWsSecurityConfig({ timestamp: "yes" })).toThrow(/boolean or JSON object/);
    expect(() => validateSoapWsSecurityConfig({ timestamp: { created: "not-a-date" } })).toThrow(/created/);
    expect(() => validateSoapWsSecurityConfig({ sign: true })).toThrow(/privateKey/);
    expect(() => validateSoapWsSecurityConfig({ sign: { privateKey: "key", signatureAlgorithm: "md5" } })).toThrow(/signatureAlgorithm/);
    expect(() => validateSoapWsSecurityConfig({ sign: { privateKey: "key", digestAlgorithm: "md5" } })).toThrow(/digestAlgorithm/);
    expect(() => validateSoapWsSecurityConfig({ sign: { privateKeyPath: 5 } })).toThrow(/privateKeyPath/);
    expect(() => validateSoapWsSecurityConfig({ verify: true })).toThrow(/requires certificate/);
    expect(() => validateSoapWsSecurityConfig({ verify: {} })).toThrow(/requires certificate/);
    expect(() => validateSoapWsSecurityConfig({ verify: { certificate: 5 } })).toThrow(/certificate/);
    expect(() => validateSoapWsSecurityConfig({ verify: { certificate: "cert", signatureAlgorithm: "md5" } })).toThrow(
      /signatureAlgorithm/,
    );
    expect(validateSoapWsSecurityConfig({ timestamp: true })).toEqual({ timestamp: true });
    expect(
      validateSoapWsSecurityConfig({
        usernameToken: { username: "ada", password: "secret", passwordType: "PasswordText" },
        timestamp: { ttlSeconds: 120, created: "2026-12-24T12:00:00.000Z" },
        verify: { publicKey },
      }),
    ).toMatchObject({
      usernameToken: { username: "ada", password: "secret", passwordType: "PasswordText" },
      timestamp: { ttlSeconds: 120, created: "2026-12-24T12:00:00.000Z" },
      verify: { publicKey: publicKey.trim() },
    });

    const envelope = '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><Ping/></soap:Body></soap:Envelope>';
    expect(applySoapWsSecurity(envelope, undefined)).toBe(envelope);
    expect(applySoapWsSecurity(envelope, { verify: { publicKey } })).toBe(envelope);

    process.env.CF_SOAP_WSS_USER = "svc-user";
    process.env.CF_SOAP_WSS_PASS = "p<a&ss";
    const textSecured = applySoapWsSecurity(
      envelope,
      {
        usernameToken: { username: "env:CF_SOAP_WSS_USER", password: "env:CF_SOAP_WSS_PASS", passwordType: "PasswordText" },
        timestamp: { ttlSeconds: 120, created: "{{created}}" },
      },
      { scope: { created: "2026-12-24T12:00:00.000Z" }, now: Date.parse("2026-12-24T12:00:00.000Z") },
    );
    expect(textSecured).toContain('<soap:Header><wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"');
    expect(textSecured).toContain('soap:mustUnderstand="1"');
    expect(textSecured).toContain("<wsu:Timestamp");
    expect(textSecured).toContain("<wsu:Created>2026-12-24T12:00:00.000Z</wsu:Created>");
    expect(textSecured).toContain("<wsu:Expires>2026-12-24T12:02:00.000Z</wsu:Expires>");
    expect(textSecured).toContain("<wsse:Username>svc-user</wsse:Username>");
    expect(textSecured).toContain("PasswordText");
    expect(textSecured).toContain(">p&lt;a&amp;ss</wsse:Password>");
    expect(textSecured.indexOf("<soap:Header>")).toBeLessThan(textSecured.indexOf("<soap:Body>"));
    expect(() => validateSoapConfig({ envelope, wsSecurity: { usernameToken: { username: "env:CF_SOAP_WSS_MISSING" } } })).not.toThrow();
    delete process.env.CF_SOAP_WSS_USER;
    delete process.env.CF_SOAP_WSS_PASS;

    // Existing Header content is preserved and SOAP 1.2 uses mustUnderstand="true"; env prefix supported.
    const envEnvelope = '<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope"><env:Header><h:Marker xmlns:h="urn:h"/></env:Header><env:Body><Ping/></env:Body></env:Envelope>';
    const envSecured = applySoapWsSecurity(
      envEnvelope,
      { usernameToken: { username: "ada", password: "pw", includeCreated: false, includeNonce: false } },
      { soapVersion: "1.2" },
    );
    expect(envSecured).toContain('<env:Header><h:Marker xmlns:h="urn:h"/><wsse:Security');
    expect(envSecured).toContain('env:mustUnderstand="true"');
    expect(envSecured).not.toContain("wsu:Created");
    expect(envSecured).not.toContain("wsse:Nonce");

    // PasswordDigest hashes nonce + created + password in SHA-1 base64.
    const digestSecured = applySoapWsSecurity(
      envelope,
      { usernameToken: { username: "ada", password: "digest-password", passwordType: "PasswordDigest" } },
      { now: Date.parse("2026-12-24T12:00:00.000Z") },
    );
    const nonceMatch = /<wsse:Nonce[^>]*>([^<]+)<\/wsse:Nonce>/.exec(digestSecured);
    const createdMatch = /<wsu:Created>([^<]+)<\/wsu:Created>/.exec(digestSecured);
    const digestMatch = /<wsse:Password Type="[^"]*PasswordDigest">([^<]+)<\/wsse:Password>/.exec(digestSecured);
    expect(nonceMatch?.[1]).toBeTruthy();
    expect(createdMatch?.[1]).toBe("2026-12-24T12:00:00.000Z");
    expect(digestMatch?.[1]).toBe(
      crypto
        .createHash("sha1")
        .update(Buffer.concat([
          Buffer.from(nonceMatch![1]!, "base64"),
          Buffer.from(createdMatch![1]!, "utf8"),
          Buffer.from("digest-password", "utf8"),
        ]))
        .digest("base64"),
    );
    expect(digestSecured).not.toContain("digest-password");
    expect(() =>
      applySoapWsSecurity(envelope, { timestamp: { created: "{{created}}" } }, { scope: { created: "not-a-date" } }),
    ).toThrow(/not a valid date-time/);
    expect(() =>
      applySoapWsSecurity(envelope, { usernameToken: { username: "env:CF_SOAP_WSS_MISSING" } }),
    ).toThrow(/CF_SOAP_WSS_MISSING/);
  });

  it("signs SOAP bodies with XMLDSig, verifies response signatures and redacts preview secrets", async () => {
    const envelope = '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><Upload xmlns="urn:demo"><Name>Ada</Name></Upload></soap:Body></soap:Envelope>';
    const secured = applySoapWsSecurity(envelope, {
      usernameToken: { username: "ada", password: "signing-password", passwordType: "PasswordText", includeNonce: true },
      timestamp: true,
      sign: { privateKey, includeKeyInfo: false },
    }, { now: Date.parse("2026-12-24T12:00:00.000Z") });
    expect(secured).toContain("<wsse:Security");
    expect(secured).toContain("UsernameToken");
    expect(secured).toContain("Signature");
    expect(secured).toContain("<Name>Ada</Name>");
    const securityStart = secured.indexOf("<wsse:Security");
    const securityEnd = secured.indexOf("</wsse:Security>");
    const signatureIndex = secured.indexOf("SignatureValue");
    expect(signatureIndex).toBeGreaterThan(securityStart);
    expect(signatureIndex).toBeLessThan(securityEnd);
    expect(secured.indexOf("</wsse:Security>")).toBeLessThan(secured.indexOf("<soap:Body"));

    expect(verifySoapWsSecuritySignature(secured, { publicKey }, { signatureAlgorithm: "rsa-sha256" })).toBe(true);
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "crown-soap-wss-"));
    try {
      const publicKeyPath = path.join(tempDir, "public.pem");
      fs.writeFileSync(publicKeyPath, publicKey);
      expect(verifySoapWsSecuritySignature(secured, { publicKeyPath })).toBe(true);
      const privateKeyPath = path.join(tempDir, "private.pem");
      fs.writeFileSync(privateKeyPath, privateKey);
      const fromFile = applySoapWsSecurity(envelope, {
        sign: { privateKeyPath, includeKeyInfo: false },
      });
      expect(verifySoapWsSecuritySignature(fromFile, { publicKey })).toBe(true);
      expect(() =>
        applySoapWsSecurity(envelope, { sign: { privateKeyPath: path.join(tempDir, "missing.pem") } }),
      ).toThrow(/Could not read SOAP wsSecurity\.sign\.privateKey file/);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }

    // Tampering with the signed body or using the wrong key fails verification.
    const tampered = secured.replace("<Name>Ada</Name>", "<Name>Eve</Name>");
    expect(() => verifySoapWsSecuritySignature(tampered, { publicKey })).toThrow(/signature verification failed/i);
    expect(() => verifySoapWsSecuritySignature(secured, { publicKey: otherPublicKey })).toThrow(
      /signature verification failed/i,
    );
    expect(() => verifySoapWsSecuritySignature(envelope, { publicKey })).toThrow(/signature verification failed/i);
    expect(() => verifySoapWsSecuritySignature("", { publicKey })).toThrow(/requires XML/i);
    expect(verifySoapWsSecuritySignature(secured, false)).toBe(true);

    // Dry-run preview bodies redact PasswordText and Nonce values.
    const redacted = redactSoapPreviewBody(secured);
    expect(redacted).not.toContain("signing-password");
    expect(redacted).toContain(">***</wsse:Password>");
    expect(redacted).toMatch(/<wsse:Nonce[^>]*>\*\*\*<\/wsse:Nonce>/);

    // Lookup runtime sends WS-Security headers and verifies signed responses; unsigned responses fail.
    const signedCustomers = applySoapWsSecurity(CUSTOMERS_RESPONSE, { sign: { privateKey, includeKeyInfo: false } });
    const bodies: string[] = [];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      bodies.push(body);
      if (body.includes("<Fail>true</Fail>")) return xmlResponse(CUSTOMERS_RESPONSE);
      return xmlResponse(signedCustomers);
    }) as unknown as typeof fetch;
    const lookup = {
      id: "soap-wss-lookup",
      name: "SOAP WSS lookup",
      type: "http" as const,
      aliases: [],
      config: {
        url: "https://soap.mock/Wss",
        allowPrivate: true,
        displayField: "Name",
        valueField: "Id",
        soap: {
          envelope: "<soap:Envelope xmlns:soap=\"http://schemas.xmlsoap.org/soap/envelope/\"><soap:Body><Find xmlns=\"urn:demo\"><Term>{{inputs.term}}</Term></Find></soap:Body></soap:Envelope>",
          action: "urn:demo/Find",
          responsePath: "Envelope.Body.GetCustomersResponse.GetCustomersResult.Customer",
          wsSecurity: {
            usernameToken: { username: "ada", password: "lookup-secret", passwordType: "PasswordText" },
            timestamp: true,
            verify: { publicKey },
          },
        },
      },
      enabled: true,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    };
    expect(() => validateLookupSourceConfig("http", lookup.config)).not.toThrow();
    const choices = await executeLookupSource(
      lookup,
      { inputs: { term: "A&B" }, lookup: { source: "soap-wss-lookup", limit: 10 } } as never,
      { db: undefined, fetchImpl, now: () => Date.parse("2026-12-24T12:00:00.000Z") },
    );
    expect(choices).toMatchObject([
      { label: "Bristol", value: "1" },
      { label: "Bath", value: "2" },
    ]);
    expect(bodies[0]).toContain("<wsse:Username>ada</wsse:Username>");
    expect(bodies[0]).toContain(">lookup-secret</wsse:Password>");
    expect(bodies[0]).toContain("<Term>A&amp;B</Term>");
    expect(bodies[0]).toContain("<wsu:Timestamp");

    const unsignedLookup = {
      ...lookup,
      config: { ...lookup.config, soap: { ...lookup.config.soap, envelope: lookup.config.soap.envelope.replaceAll("Term", "Fail") } },
    };
    await expect(
      executeLookupSource(
        unsignedLookup,
        { inputs: { term: "true" }, lookup: { source: "soap-wss-lookup", limit: 10 } } as never,
        { db: undefined, fetchImpl, now: () => Date.parse("2026-12-24T12:00:00.000Z") },
      ),
    ).rejects.toThrow(/signature verification failed/i);

    // Connector action signing + preview redaction keeps passwords out of admin previews.
    const db = new DatabaseSync(":memory:");
    try {
      const resources = new HostResourceStore(db);
      resources.saveActionConnector(
        {
          id: "soap-wss-submit",
          name: "SOAP WSS submit",
          type: "submit",
          aliases: [],
          enabled: true,
          config: {
            baseUrl: "https://soap.mock/Wss",
            allowPrivate: true,
            soap: {
              envelope: "<soap:Envelope xmlns:soap=\"http://schemas.xmlsoap.org/soap/envelope/\"><soap:Body><Create xmlns=\"urn:demo\"><Reference>{{reference}}</Reference></Create></soap:Body></soap:Envelope>",
              action: "urn:demo/Create",
              responsePath: "Body.CreateResponse.CreateResult",
              wsSecurity: {
                usernameToken: { username: "ada", password: "action-secret", passwordType: "PasswordText" },
                timestamp: true,
                sign: { privateKey, includeKeyInfo: false },
                verify: { publicKey },
              },
            },
          },
        },
        "2026-12-24T00:00:00.000Z",
      );
      const action = {
        id: "create",
        type: "submit" as const,
        title: "Create",
        connector: "soap-wss-submit",
        config: { responseMapping: { reference: "CaseId", message: "Message" } },
      };
      const actionCalls: string[] = [];
      const actionFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        actionCalls.push(String(init?.body ?? ""));
        const signed = applySoapWsSecurity(CREATE_RESPONSE, { sign: { privateKey, includeKeyInfo: false } });
        return xmlResponse(signed);
      }) as unknown as typeof fetch;
      const executor = createHostActionExecutor({ resources, fetchImpl: actionFetch });
      const preview = executor.previewAction(resources.getActionConnector("soap-wss-submit")!, action, {
        values: { reference: "REF-1" },
        reference: "REF-1",
      });
      const previewBody = String((preview.preview as { body?: unknown }).body ?? "");
      expect(previewBody).toContain("<wsse:Username>ada</wsse:Username>");
      expect(previewBody).toContain("<Reference>REF-1</Reference>");
      expect(previewBody).not.toContain("action-secret");
      expect(previewBody).toContain(">***</wsse:Password>");
      expect(JSON.stringify(preview)).not.toContain("action-secret");

      const context = {
        definition: { format: "crownforms/form" as const, version: "1.0" as const, id: "f", name: "f", title: "Form", sections: [] },
        payload: {
          formId: "f",
          name: "f",
          title: "Form",
          values: {},
          tokens: {},
          valid: true,
          submittedAt: "2026-12-24T00:00:00.000Z",
          reference: "REF-1",
        },
      };
      const result = await executor.executeActionWithConnector(action, context);
      expect(actionCalls[0]).toContain("UsernameToken");
      expect(actionCalls[0]).toContain("action-secret");
      expect(actionCalls[0]).toContain("<Reference>REF-1</Reference>");
      expect(result).toEqual({
        tokens: { reference: "CASE-9", message: "Created via SOAP" },
        confirmation: { reference: "CASE-9", message: "Created via SOAP" },
      });
      const httpAction = { ...action, type: "http" as const };
      await executor.executeActionWithConnector(
        { ...httpAction, config: {} },
        context,
      );
      expect(actionCalls[1]).toContain("UsernameToken");

      // An unsigned connector response fails verification.
      const unsignedFetch = vi.fn(async () => xmlResponse(CREATE_RESPONSE)) as unknown as typeof fetch;
      const unsignedExecutor = createHostActionExecutor({ resources, fetchImpl: unsignedFetch });
      await expect(
        unsignedExecutor.executeActionWithConnector(action, context),
      ).rejects.toThrow(/signature verification failed/i);
    } finally {
      db.close();
    }
  });
});

describe("SOAP WS-Security XML encryption and decryption", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const { privateKey: otherPrivateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const envelope = '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><Create xmlns="urn:demo"><Name>Ada</Name><Ref>A&amp;B</Ref></Create></soap:Body></soap:Envelope>';
  const symmetricKey = "unit-test-symmetric-secret";

  it("validates encryption/decryption configs and rejects incomplete options", () => {
    expect(validateSoapWsSecurityConfig({ encrypt: { symmetricKey } })).toEqual({ encrypt: { symmetricKey } });
    expect(validateSoapWsSecurityConfig({ decrypt: { symmetricKey } })).toEqual({ decrypt: { symmetricKey } });
    expect(validateSoapWsSecurityConfig({ decrypt: { privateKey: "pem" } })).toEqual({ decrypt: { privateKey: "pem" } });
    expect(validateSoapWsSecurityConfig({ encrypt: { recipientPublicKey: publicKey } })).toMatchObject({
      encrypt: { recipientPublicKey: publicKey.trim() },
    });
    expect(() => validateSoapWsSecurityConfig({ encrypt: true })).toThrow(/requires symmetricKey/);
    expect(() => validateSoapWsSecurityConfig({ encrypt: {} })).toThrow(/requires symmetricKey/);
    expect(() => validateSoapWsSecurityConfig({ encrypt: "yes" })).toThrow(/boolean or JSON object/);
    expect(() => validateSoapWsSecurityConfig({ encrypt: { symmetricKey: 5 } })).toThrow(/symmetricKey must be a string/);
    expect(() => validateSoapWsSecurityConfig({ encrypt: { symmetricKey, algorithm: "aes128" } })).toThrow(/algorithm/);
    expect(() => validateSoapWsSecurityConfig({ encrypt: { symmetricKey, keyTransport: "raw" } })).toThrow(/keyTransport/);
    expect(() => validateSoapWsSecurityConfig({ encrypt: { symmetricKey, id: "bad id" } })).toThrow(/valid XML ID/);
    expect(() => validateSoapWsSecurityConfig({ decrypt: true })).toThrow(/requires privateKey/);
    expect(() => validateSoapWsSecurityConfig({ decrypt: {} })).toThrow(/requires privateKey/);
    expect(() => validateSoapWsSecurityConfig({ decrypt: { symmetricKey: 5 } })).toThrow(/symmetricKey must be a string/);
    expect(() => validateSoapWsSecurityConfig({ decrypt: { privateKeyPath: 5 } })).toThrow(/privateKeyPath must be a string/);
    expect(() => validateSoapConfig({ envelope, wsSecurity: { encrypt: {} } })).toThrow(/requires symmetricKey/);
  });

  it("encrypts and decrypts SOAP Bodies with symmetric AES-256-CBC/GCM and key formats", () => {
    expect(applySoapWsSecurity(envelope, { decrypt: { symmetricKey } })).toBe(envelope);

    const cbcEncrypted = applySoapWsSecurity(envelope, { encrypt: { symmetricKey, id: "enc-1" } });
    expect(cbcEncrypted).toContain("<xenc:EncryptedData");
    expect(cbcEncrypted).toContain('Type="http://www.w3.org/2001/04/xmlenc#Content"');
    expect(cbcEncrypted).toContain('Id="enc-1"');
    expect(cbcEncrypted).toContain('Algorithm="http://www.w3.org/2001/04/xmlenc#aes256-cbc"');
    expect(cbcEncrypted).toContain("crownforms-shared-key");
    expect(cbcEncrypted).not.toContain("<Create");
    expect(cbcEncrypted).not.toContain("Ada");
    expect(cbcEncrypted).not.toContain("<wsse:Security");
    const decrypted = decryptSoapWsSecurity(cbcEncrypted, { symmetricKey });
    expect(decrypted).toContain("<Create");
    expect(decrypted).toContain("<Name>Ada</Name>");
    expect(decrypted).toContain("<Ref>A&amp;B</Ref>");
    expect(decrypted).not.toContain("EncryptedData");
    expect(decrypted).toContain("http://schemas.xmlsoap.org/soap/envelope/");
    expect(() => decryptSoapWsSecurity(decrypted, { symmetricKey })).toThrow(/no EncryptedData element was found/);

    const gcmEncrypted = applySoapWsSecurity(envelope, { encrypt: { symmetricKey, algorithm: "aes-256-gcm" } });
    expect(gcmEncrypted).toContain("http://www.w3.org/2009/xmlenc11#aes256-gcm");
    expect(gcmEncrypted).not.toContain("Ada");
    expect(decryptSoapWsSecurity(gcmEncrypted, { symmetricKey })).toContain("<Name>Ada</Name>");
    const originalCipher = /<xenc:EncryptedData[\s\S]*?<xenc:CipherData><xenc:CipherValue>([^<]+)<\/xenc:CipherValue>/.exec(gcmEncrypted)![1]!;
    const tampered = gcmEncrypted.replace(originalCipher, originalCipher.slice(0, -4) + "AAAA");
    expect(() => decryptSoapWsSecurity(tampered, { symmetricKey })).toThrow(/SOAP WS-Security decryption failed/);
    expect(() => decryptSoapWsSecurity(cbcEncrypted, { symmetricKey: "wrong-secret" })).toThrow(/decryption failed/);
    expect(() => decryptSoapWsSecurity(gcmEncrypted, { symmetricKey: "wrong-secret" })).toThrow(/decryption failed/);

    const rawKey = crypto.randomBytes(32);
    for (const format of ["hex:" + rawKey.toString("hex"), "base64:" + rawKey.toString("base64")]) {
      const encrypted = applySoapWsSecurity(envelope, { encrypt: { symmetricKey: format } });
      expect(decryptSoapWsSecurity(encrypted, { symmetricKey: format })).toContain("<Name>Ada</Name>");
    }
    expect(() => applySoapWsSecurity(envelope, { encrypt: { symmetricKey: "hex:abcd" } })).toThrow(/must decode to 32 bytes/);
    expect(() => applySoapWsSecurity(envelope, { encrypt: { symmetricKey: "base64:AAAA" } })).toThrow(/must decode to 32 bytes/);
    process.env.CF_SOAP_XMLENC_KEY = "env-encryption-secret";
    const envEncrypted = applySoapWsSecurity(envelope, { encrypt: { symmetricKey: "env:CF_SOAP_XMLENC_KEY" } });
    expect(decryptSoapWsSecurity(envEncrypted, { symmetricKey: "env:CF_SOAP_XMLENC_KEY" })).toContain("<Name>Ada</Name>");
    delete process.env.CF_SOAP_XMLENC_KEY;
    expect(() => applySoapWsSecurity(envelope, { encrypt: { symmetricKey: "env:CF_SOAP_XMLENC_KEY_MISSING" } })).toThrow(/CF_SOAP_XMLENC_KEY_MISSING/);

    expect(() => decryptSoapWsSecurity("", { symmetricKey })).toThrow(/requires XML/);
    expect(() => decryptSoapWsSecurity("<not-xml", { symmetricKey })).toThrow(/decryption failed/);
    expect(() => decryptSoapWsSecurity(cbcEncrypted, { privateKey })).toThrow(/no EncryptedKey was present and no symmetricKey/);
    const unsupported = cbcEncrypted.replace("http://www.w3.org/2001/04/xmlenc#aes256-cbc", "http://example.test/unknown");
    expect(() => decryptSoapWsSecurity(unsupported, { symmetricKey })).toThrow(/unsupported XML encryption algorithm/);
    expect(() => decryptSoapWsSecurity(envelope, { symmetricKey })).toThrow(/no EncryptedData element was found/);
  });

  it("encrypts with RSA-OAEP or RSA-1.5 EncryptedKey and decrypts with the private key", () => {
    for (const keyTransport of ["rsa-oaep-mgf1p", "rsa-1_5"] as const) {
      const encrypted = applySoapWsSecurity(envelope, {
        encrypt: { recipientPublicKey: publicKey, keyTransport },
      });
      expect(encrypted).toContain("<xenc:EncryptedKey>");
      expect(encrypted).toContain(keyTransport === "rsa-1_5" ? "rsa-1_5" : "rsa-oaep-mgf1p");
      expect(encrypted).not.toContain("Ada");
      const decrypted = decryptSoapWsSecurity(encrypted, { privateKey });
      expect(decrypted).toContain("<Name>Ada</Name>");
      expect(decrypted).toContain("<Ref>A&amp;B</Ref>");
      expect(() => decryptSoapWsSecurity(encrypted, { privateKey: otherPrivateKey })).toThrow(
        /could not decrypt the EncryptedKey|SOAP WS-Security decryption failed/,
      );
      expect(() => decryptSoapWsSecurity(encrypted, { symmetricKey: "ignored-shared-key" })).toThrow(
        /requires privateKey or privateKeyPath/,
      );
    }
    const wrappedKey = "wrapped-content-key";
    const rsaWithKey = applySoapWsSecurity(envelope, {
      encrypt: { recipientPublicKey: publicKey, symmetricKey: wrappedKey, algorithm: "aes-256-gcm" },
    });
    expect(rsaWithKey).toContain("aes256-gcm");
    expect(decryptSoapWsSecurity(rsaWithKey, { privateKey })).toContain("<Name>Ada</Name>");
    expect(() =>
      applySoapWsSecurity(envelope, { encrypt: { recipientPublicKeyPath: "C:/definitely/missing/public.pem" } }),
    ).toThrow(/Could not read SOAP wsSecurity.encrypt.recipientPublicKey file/);
  });

  it("combines header, encryption and signature; verifies encrypted envelopes before decryption", () => {
    const secured = applySoapWsSecurity(envelope, {
      usernameToken: { username: "ada", password: "encrypt-sign-secret" },
      timestamp: true,
      encrypt: { symmetricKey },
      sign: { privateKey, includeKeyInfo: false },
    });
    expect(secured).toContain("UsernameToken");
    expect(secured).toContain("EncryptedData");
    expect(secured).toContain("SignatureValue");
    expect(secured).not.toContain("<Name>Ada</Name>");
    expect(verifySoapWsSecuritySignature(secured, { publicKey })).toBe(true);
    const decrypted = decryptSoapWsSecurity(secured, { symmetricKey });
    expect(decrypted).toContain("<Name>Ada</Name>");
    expect(decrypted).toContain("<wsse:Username>ada</wsse:Username>");
    expect(decrypted).toContain("encrypt-sign-secret");
    const cipherMatch = /<xenc:EncryptedData[\s\S]*?<xenc:CipherData><xenc:CipherValue>([^<]+)<\/xenc:CipherValue>/.exec(secured)!;
    const tampered = secured.replace(cipherMatch[1]!, cipherMatch[1]!.slice(0, -4) + "AAAA");
    expect(() => verifySoapWsSecuritySignature(tampered, { publicKey })).toThrow(/signature verification failed/i);
  });

  it("decrypts encrypted responses in lookup and submit connector runtime after signature verification", async () => {
    const responseEncrypted = (xml: string) => applySoapWsSecurity(xml, { encrypt: { symmetricKey } });
    const inspectBodies: string[] = [];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      inspectBodies.push(body);
      if (body.includes("<Fail>true</Fail>")) return xmlResponse(CUSTOMERS_RESPONSE);
      return xmlResponse(responseEncrypted(CUSTOMERS_RESPONSE));
    }) as unknown as typeof fetch;
    const lookup = {
      id: "soap-enc-lookup",
      name: "SOAP encrypted lookup",
      type: "http" as const,
      aliases: [],
      config: {
        url: "https://soap.mock/Encrypted",
        allowPrivate: true,
        displayField: "Name",
        valueField: "Id",
        soap: {
          envelope: '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><TermSearch xmlns="urn:demo"><Term>{{inputs.term}}</Term></TermSearch></soap:Body></soap:Envelope>',
          action: "urn:demo/TermSearch",
          responsePath: "Envelope.Body.GetCustomersResponse.GetCustomersResult.Customer",
          wsSecurity: {
            usernameToken: { username: "ada", password: "lookup-xmlenc-secret" },
            encrypt: { symmetricKey },
            decrypt: { symmetricKey },
          },
        },
      },
      enabled: true,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    };
    expect(() => validateLookupSourceConfig("http", lookup.config)).not.toThrow();
    const choices = await executeLookupSource(
      lookup,
      { inputs: { term: "A&B <Ltd>" }, lookup: { source: "soap-enc-lookup", limit: 10 } } as never,
      { db: undefined, fetchImpl },
    );
    expect(choices).toMatchObject([
      { label: "Bristol", value: "1" },
      { label: "Bath", value: "2" },
    ]);
    expect(inspectBodies[0]).toContain("EncryptedData");
    expect(inspectBodies[0]).not.toContain("<TermSearch");
    expect(inspectBodies[0]).not.toContain("A&amp;B");
    expect(inspectBodies[0]).toContain("<wsse:Username>ada</wsse:Username>");
    const decryptedRequest = decryptSoapWsSecurity(inspectBodies[0]!, { symmetricKey });
    expect(decryptedRequest).toContain("<Term>A&amp;B &lt;Ltd&gt;</Term>");

    const plainFetch = vi.fn(async () => xmlResponse(CUSTOMERS_RESPONSE)) as unknown as typeof fetch;
    await expect(
      executeLookupSource(
        lookup,
        { inputs: { term: "A&B" }, lookup: { source: "soap-enc-lookup", limit: 10 } } as never,
        { db: undefined, fetchImpl: plainFetch },
      ),
    ).rejects.toThrow(/no EncryptedData element was found/);

    const signedEncryptedResponse = applySoapWsSecurity(CUSTOMERS_RESPONSE, {
      encrypt: { symmetricKey },
      sign: { privateKey, includeKeyInfo: false },
    });
    const signedFetch = vi.fn(async () => xmlResponse(signedEncryptedResponse)) as unknown as typeof fetch;
    const signedLookup = {
      ...lookup,
      config: {
        ...lookup.config,
        soap: {
          ...lookup.config.soap,
          wsSecurity: {
            encrypt: { symmetricKey },
            decrypt: { symmetricKey },
            verify: { publicKey },
          },
        },
      },
    };
    await expect(
      executeLookupSource(
        signedLookup,
        { inputs: { term: "A&B" }, lookup: { source: "soap-enc-lookup", limit: 10 } } as never,
        { db: undefined, fetchImpl: signedFetch },
      ),
    ).resolves.toHaveLength(2);
    const tamperedFetch = vi.fn(async () =>
      xmlResponse(
        signedEncryptedResponse.replace(
          /(<xenc:CipherData><xenc:CipherValue>)([^<]+)/,
          (_match, prefix: string, value: string) => prefix + value.slice(0, -4) + "AAAA",
        ),
      ),
    ) as unknown as typeof fetch;
    await expect(
      executeLookupSource(
        signedLookup,
        { inputs: { term: "A&B" }, lookup: { source: "soap-enc-lookup", limit: 10 } } as never,
        { db: undefined, fetchImpl: tamperedFetch },
      ),
    ).rejects.toThrow(/signature verification failed/i);

    const db = new DatabaseSync(":memory:");
    try {
      const resources = new HostResourceStore(db);
      resources.saveActionConnector(
        {
          id: "soap-enc-submit",
          name: "SOAP encrypted submit",
          type: "submit",
          aliases: [],
          enabled: true,
          config: {
            baseUrl: "https://soap.mock/Encrypted",
            allowPrivate: true,
            soap: {
              envelope: '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><Create xmlns="urn:demo"><Reference>{{reference}}</Reference></Create></soap:Body></soap:Envelope>',
              action: "urn:demo/Create",
              responsePath: "Body.CreateResponse.CreateResult",
              wsSecurity: {
                usernameToken: { username: "ada", password: "action-xmlenc-secret" },
                encrypt: { symmetricKey },
                decrypt: { symmetricKey },
              },
            },
          },
        },
        "2026-12-24T00:00:00.000Z",
      );
      const action = {
        id: "create",
        type: "submit" as const,
        title: "Create",
        connector: "soap-enc-submit",
        config: { responseMapping: { reference: "CaseId", message: "Message" } },
      };
      const actionRequestBodies: string[] = [];
      const actionFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        actionRequestBodies.push(String(init?.body ?? ""));
        return xmlResponse(responseEncrypted(CREATE_RESPONSE));
      }) as unknown as typeof fetch;
      const executor = createHostActionExecutor({ resources, fetchImpl: actionFetch });
      const preview = executor.previewAction(resources.getActionConnector("soap-enc-submit")!, action, {
        values: { reference: "REF-ENC" },
        reference: "REF-ENC",
      });
      const previewBody = String((preview.preview as { body?: unknown }).body ?? "");
      expect(previewBody).toContain("EncryptedData");
      expect(previewBody).not.toContain("<Reference>REF-ENC</Reference>");
      expect(previewBody).not.toContain("action-xmlenc-secret");
      expect(previewBody).toContain(">***</wsse:Password>");

      const context = {
        definition: { format: "crownforms/form" as const, version: "1.0" as const, id: "f", name: "f", title: "Form", sections: [] },
        payload: {
          formId: "f",
          name: "f",
          title: "Form",
          values: {},
          tokens: {},
          valid: true,
          submittedAt: "2026-12-24T00:00:00.000Z",
          reference: "REF-ENC",
        },
      };
      const result = await executor.executeActionWithConnector(action, context);
      expect(actionRequestBodies[0]).toContain("EncryptedData");
      expect(decryptSoapWsSecurity(actionRequestBodies[0]!, { symmetricKey })).toContain("<Reference>REF-ENC</Reference>");
      expect(result).toEqual({
        tokens: { reference: "CASE-9", message: "Created via SOAP" },
        confirmation: { reference: "CASE-9", message: "Created via SOAP" },
      });
      const actionFetch2 = vi.fn(async () => xmlResponse(responseEncrypted(CREATE_RESPONSE))) as unknown as typeof fetch;
      const executor2 = createHostActionExecutor({ resources, fetchImpl: actionFetch2 });
      await expect(
        executor2.executeActionWithConnector({ ...action, type: "http" as const, config: {} }, context),
      ).resolves.toEqual({});
      const plainFetch = vi.fn(async () => xmlResponse(CREATE_RESPONSE)) as unknown as typeof fetch;
      const executor3 = createHostActionExecutor({ resources, fetchImpl: plainFetch });
      await expect(executor3.executeActionWithConnector(action, context)).rejects.toThrow(
        /no EncryptedData element was found/,
      );
    } finally {
      db.close();
    }
  });
});

describe("SOAP WS-Addressing headers", () => {
  const envelope = '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><Ping xmlns="urn:demo"/></soap:Body></soap:Envelope>';
  const WSA = "http://www.w3.org/2005/08/addressing";

  it("validates WS-Addressing configs and builds standard/submission headers", () => {
    expect(validateSoapWsAddressingConfig(undefined)).toBeUndefined();
    expect(validateSoapWsAddressingConfig(false)).toBeUndefined();
    expect(validateSoapWsAddressingConfig(true)).toEqual({});
    expect(() => validateSoapWsAddressingConfig("yes")).toThrow(/boolean or JSON object/);
    expect(() => validateSoapWsAddressingConfig({ namespace: "2.0" })).toThrow(/namespace/);
    expect(() => validateSoapWsAddressingConfig({ to: "" })).toThrow(/to must be a non-empty string/);
    expect(() => validateSoapWsAddressingConfig({ action: 5 })).toThrow(/action must be a non-empty string/);
    expect(() => validateSoapWsAddressingConfig({ messageId: "bad\nid" })).toThrow(/control characters/);
    expect(() => validateSoapWsAddressingConfig({ replyTo: "" })).toThrow(/replyTo must be a non-empty string/);
    expect(() => validateSoapWsAddressingConfig({ replyTo: 5 })).toThrow(/replyTo must be a non-empty string/);
    expect(() => validateSoapWsAddressingConfig({ mustUnderstand: "yes" })).toThrow(/mustUnderstand must be a boolean/);
    expect(() => validateSoapWsAddressingConfig({ verifyRelatesTo: 1 })).toThrow(/verifyRelatesTo must be a boolean/);
    expect(
      validateSoapWsAddressingConfig({
        namespace: "submission",
        to: "https://example.mock/service",
        action: "urn:demo/Ping",
        from: "https://sender.mock",
        messageId: "urn:uuid:fixed",
        replyTo: false,
        faultTo: "https://fault.mock",
        relatesTo: "urn:uuid:prev",
        mustUnderstand: true,
        verifyRelatesTo: true,
      }),
    ).toEqual({
      namespace: "submission",
      to: "https://example.mock/service",
      action: "urn:demo/Ping",
      from: "https://sender.mock",
      messageId: "urn:uuid:fixed",
      replyTo: false,
      faultTo: "https://fault.mock",
      relatesTo: "urn:uuid:prev",
      mustUnderstand: true,
      verifyRelatesTo: true,
    });
    expect(() => validateSoapConfig({ envelope, wsAddressing: { namespace: "bad" } })).toThrow(/namespace/);

    expect(applySoapWsAddressing(envelope, undefined, { action: "urn:x", endpoint: "https://x" })).toBe(envelope);
    const addressed = applySoapWsAddressing(
      envelope,
      {
        to: "https://example.mock/service",
        action: "urn:demo/Ping?x=1&y=2",
        from: "https://sender.mock",
        messageId: "urn:uuid:fixed-1",
        replyTo: "https://reply.mock/ack",
        faultTo: "https://fault.mock/ack",
        relatesTo: "urn:uuid:previous",
        mustUnderstand: true,
      },
      { soapVersion: "1.1" },
    );
    expect(addressed).toContain(`<soap:Header>`);
    expect(addressed).toContain(`<wsa:To xmlns:wsa="${WSA}" soap:mustUnderstand="1">https://example.mock/service</wsa:To>`);
    expect(addressed).toContain(`<wsa:Action xmlns:wsa="${WSA}" soap:mustUnderstand="1">urn:demo/Ping?x=1&amp;y=2</wsa:Action>`);
    expect(addressed).toContain(`<wsa:MessageID xmlns:wsa="${WSA}" soap:mustUnderstand="1">urn:uuid:fixed-1</wsa:MessageID>`);
    expect(addressed).toContain(`<wsa:ReplyTo xmlns:wsa="${WSA}" soap:mustUnderstand="1"><wsa:Address>https://reply.mock/ack</wsa:Address></wsa:ReplyTo>`);
    expect(addressed).toContain(`<wsa:From xmlns:wsa="${WSA}" soap:mustUnderstand="1"><wsa:Address>https://sender.mock</wsa:Address></wsa:From>`);
    expect(addressed).toContain(`<wsa:FaultTo xmlns:wsa="${WSA}" soap:mustUnderstand="1"><wsa:Address>https://fault.mock/ack</wsa:Address></wsa:FaultTo>`);
    expect(addressed).toContain(`<wsa:RelatesTo xmlns:wsa="${WSA}" soap:mustUnderstand="1">urn:uuid:previous</wsa:RelatesTo>`);
    expect(addressed).toContain("<soap:Header>");
    expect(addressed.indexOf("<wsa:To")).toBeLessThan(addressed.indexOf("<soap:Body>"));
    expect(extractSoapAddressingMessageId(addressed)).toBe("urn:uuid:fixed-1");

    // Defaults: generated UUID MessageID, anonymous ReplyTo and options action/endpoint; SOAP 1.2 mustUnderstand.
    const defaults = applySoapWsAddressing(envelope, { mustUnderstand: true }, {
      action: "urn:demo/Ping",
      endpoint: "https://endpoint.mock/soap",
      soapVersion: "1.2",
    });
    const generatedId = extractSoapAddressingMessageId(defaults);
    expect(generatedId).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    expect(defaults).toContain(`<wsa:To xmlns:wsa="${WSA}" soap:mustUnderstand="true">https://endpoint.mock/soap</wsa:To>`);
    expect(defaults).toContain(`<wsa:ReplyTo xmlns:wsa="${WSA}" soap:mustUnderstand="true"><wsa:Address>${WSA}/anonymous</wsa:Address></wsa:ReplyTo>`);
    expect(extractSoapAddressingMessageId(envelope)).toBeUndefined();
    expect(extractSoapAddressingMessageId("")).toBeUndefined();

    // replyTo: false omits the header; templates resolve from scope; submission namespace has its own anonymous role.
    const noReply = applySoapWsAddressing(
      envelope,
      { action: "urn:{{name}}/Ping", to: "{{endpoint}}", replyTo: false, messageId: "urn:uuid:{{ticket}}", namespace: "submission" },
      { scope: { name: "demo", endpoint: "https://scoped.mock/soap?x=1&y=2", ticket: "abc" } },
    );
    expect(noReply).toContain('xmlns:wsa="http://schemas.xmlsoap.org/ws/2004/08/addressing"');
    expect(noReply).toContain(">urn:demo/Ping</wsa:Action>");
    expect(noReply).toContain(">https://scoped.mock/soap?x=1&amp;y=2</wsa:To>");
    expect(noReply).not.toContain("ReplyTo");
    expect(extractSoapAddressingMessageId(noReply)).toBe("urn:uuid:abc");
    const submissionAnonymous = applySoapWsAddressing(envelope, { action: "urn:demo/Ping", to: "https://x.mock", namespace: "submission" });
    expect(submissionAnonymous).toContain("http://schemas.xmlsoap.org/ws/2004/08/addressing/role/anonymous");

    // Existing headers are preserved, env-prefixed envelopes stay valid, and addressing + WS-Security coexist.
    const envEnvelope = '<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope"><env:Header><h:Marker xmlns:h="urn:h"/></env:Header><env:Body><Ping/></env:Body></env:Envelope>';
    const envAddressed = applySoapWsAddressing(
      envEnvelope,
      { action: "urn:demo/Ping", to: "https://x.mock", mustUnderstand: true, messageId: "urn:uuid:env-1" },
      { soapVersion: "1.2" },
    );
    expect(envAddressed).toContain('<env:Header><h:Marker xmlns:h="urn:h"/><wsa:To');
    expect(envAddressed).toContain('env:mustUnderstand="true"');
    const combined = applySoapWsSecurity(envAddressed, {
      usernameToken: { username: "ada", password: "addressing-secret" },
    });
    expect(combined.indexOf("wsa:To")).toBeLessThan(combined.indexOf("wsse:Security"));
    expect(combined).toContain("wsse:UsernameToken");
    expect(redactSoapPreviewBody(combined)).not.toContain("addressing-secret");

    expect(() => applySoapWsAddressing(envelope, {}, { endpoint: "https://x.mock" })).toThrow(/requires an action/);
    expect(() => applySoapWsAddressing(envelope, {}, { action: "urn:x" })).toThrow(/requires a To address/);
    expect(() => applySoapWsAddressing(envelope, {}, { action: "  ", endpoint: "https://x" })).toThrow(/requires an action/);
    expect(() => applySoapWsAddressing(envelope, { action: "{{missing}}", to: "https://x" }, { scope: {} })).toThrow(/resolved to an empty value/);
    expect(() =>
      applySoapWsAddressing(envelope, { action: "urn:x", to: "{{bad}}", messageId: "urn:uuid:1" }, { scope: { bad: "bad\nvalue" } }),
    ).toThrow(/control characters/);
    expect(
      applySoapWsAddressing('<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body/></soap:Envelope>', {
        action: "urn:x",
        to: "https://x",
      }),
    ).toContain("<wsa:To");

    // Response RelatesTo verification.
    const responseWithRelates = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Header><wsa:RelatesTo xmlns:wsa="${WSA}">urn:uuid:req-1</wsa:RelatesTo></soap:Header><soap:Body><Ok/></soap:Body></soap:Envelope>`;
    expect(() => verifySoapAddressingResponse(responseWithRelates, "urn:uuid:req-1")).not.toThrow();
    expect(() => verifySoapAddressingResponse(envelope, "urn:uuid:req-1")).toThrow(/did not include a RelatesTo/);
    expect(() => verifySoapAddressingResponse(responseWithRelates, "urn:uuid:other")).toThrow(/did not match/);
    expect(() => verifySoapAddressingResponse(responseWithRelates, undefined)).toThrow(/requires the request MessageID/);
    expect(() => verifySoapAddressingResponse("", "urn:uuid:req-1")).toThrow(/requires XML/);
    expect(() =>
      verifySoapAddressingResponse(
        `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Header><wsa:RelatesTo xmlns:wsa="${WSA}">urn:uuid:old</wsa:RelatesTo><wsa:RelatesTo xmlns:wsa="${WSA}">urn:uuid:req-2</wsa:RelatesTo></soap:Header><soap:Body/></soap:Envelope>`,
        "urn:uuid:req-2",
      ),
    ).not.toThrow();
  });

  it("sends addressing headers in lookups and verifies response RelatesTo", async () => {
    const requests: string[] = [];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      requests.push(body);
      const messageId = extractSoapAddressingMessageId(body) ?? "";
      if (body.includes("<Tag>mismatch</Tag>")) {
        return xmlResponse(`<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Header><wsa:RelatesTo xmlns:wsa="${WSA}">urn:uuid:someone-else</wsa:RelatesTo></soap:Header><soap:Body><GetCustomersResponse xmlns="urn:demo"><GetCustomersResult><Customer><Id>1</Id><Name>Bristol</Name></Customer></GetCustomersResult></GetCustomersResponse></soap:Body></soap:Envelope>`);
      }
      if (body.includes("<Tag>missing</Tag>")) return xmlResponse(CUSTOMERS_RESPONSE);
      return xmlResponse(`<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Header><wsa:RelatesTo xmlns:wsa="${WSA}">${messageId}</wsa:RelatesTo><wsa:Action xmlns:wsa="${WSA}">urn:demo/GetCustomersResponse</wsa:Action></soap:Header><soap:Body><GetCustomersResponse xmlns="urn:demo"><GetCustomersResult><Customer><Id>1</Id><Name>Bristol</Name></Customer><Customer><Id>2</Id><Name>Bath</Name></Customer></GetCustomersResult></GetCustomersResponse></soap:Body></soap:Envelope>`);
    }) as unknown as typeof fetch;
    const lookup = {
      id: "soap-wsa-lookup",
      name: "SOAP WSA lookup",
      type: "http" as const,
      aliases: [],
      config: {
        url: "https://soap.mock/Addressing",
        allowPrivate: true,
        displayField: "Name",
        valueField: "Id",
        soap: {
          envelope: "<soap:Envelope xmlns:soap=\"http://schemas.xmlsoap.org/soap/envelope/\"><soap:Body><Tag>{{inputs.tag}}</Tag></soap:Body></soap:Envelope>",
          action: "urn:demo/GetCustomers",
          responsePath: "Envelope.Body.GetCustomersResponse.GetCustomersResult.Customer",
          wsAddressing: {
            replyTo: "https://reply.mock/ack",
            from: "https://sender.mock",
            mustUnderstand: true,
            verifyRelatesTo: true,
          },
        },
      },
      enabled: true,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    };
    expect(() => validateLookupSourceConfig("http", lookup.config)).not.toThrow();
    const choices = await executeLookupSource(
      lookup,
      { inputs: { tag: "ok" }, lookup: { source: "soap-wsa-lookup", limit: 10 } } as never,
      { db: undefined, fetchImpl },
    );
    expect(choices).toMatchObject([
      { label: "Bristol", value: "1" },
      { label: "Bath", value: "2" },
    ]);
    expect(requests[0]).toContain('<wsa:To xmlns:wsa="http://www.w3.org/2005/08/addressing" soap:mustUnderstand="1">https://soap.mock/Addressing</wsa:To>');
    expect(requests[0]).toContain(">urn:demo/GetCustomers</wsa:Action>");
    expect(requests[0]).toContain("https://reply.mock/ack");
    expect(requests[0]).toContain("https://sender.mock");
    expect(extractSoapAddressingMessageId(requests[0]!)).toMatch(/^urn:uuid:/);

    for (const [tag, pattern] of [
      ["mismatch", /did not match/],
      ["missing", /did not include a RelatesTo/],
    ] as const) {
      await expect(
        executeLookupSource(
          lookup,
          { inputs: { tag }, lookup: { source: "soap-wsa-lookup", limit: 10 } } as never,
          { db: undefined, fetchImpl },
        ),
      ).rejects.toThrow(pattern);
    }

    // WS-Addressing and XML encryption combine; RelatesTo in the response header is still verified.
    const encFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = String(init?.body ?? "");
      const messageId = extractSoapAddressingMessageId(body)!;
      const plainResponse = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Header><wsa:RelatesTo xmlns:wsa="${WSA}">${messageId}</wsa:RelatesTo></soap:Header><soap:Body><GetCustomersResponse xmlns="urn:demo"><GetCustomersResult><Customer><Id>1</Id><Name>Bristol</Name></Customer></GetCustomersResult></GetCustomersResponse></soap:Body></soap:Envelope>`;
      return xmlResponse(applySoapWsSecurity(plainResponse, { encrypt: { symmetricKey: "wsa-encrypt-key" } }));
    }) as unknown as typeof fetch;
    const encryptedLookup = {
      ...lookup,
      config: {
        ...lookup.config,
        soap: {
          ...lookup.config.soap,
          wsSecurity: {
            encrypt: { symmetricKey: "wsa-encrypt-key" },
            decrypt: { symmetricKey: "wsa-encrypt-key" },
          },
        },
      },
    };
    const encryptedChoices = await executeLookupSource(
      encryptedLookup,
      { inputs: { tag: "ok" }, lookup: { source: "soap-wsa-lookup", limit: 10 } } as never,
      { db: undefined, fetchImpl: encFetch },
    );
    expect(encryptedChoices).toMatchObject([{ label: "Bristol", value: "1" }]);
  });

  it("adds addressing headers to action connectors, previews and overrides", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const resources = new HostResourceStore(db);
      resources.saveActionConnector(
        {
          id: "soap-wsa-submit",
          name: "SOAP WSA submit",
          type: "submit",
          aliases: [],
          enabled: true,
          config: {
            baseUrl: "https://soap.mock/Addressing",
            allowPrivate: true,
            soap: {
              envelope: "<soap:Envelope xmlns:soap=\"http://schemas.xmlsoap.org/soap/envelope/\"><soap:Body><Create xmlns=\"urn:demo\"><Reference>{{reference}}</Reference></Create></soap:Body></soap:Envelope>",
              action: "urn:demo/Create",
              responsePath: "Body.CreateResponse.CreateResult",
              wsAddressing: {
                action: "urn:demo/BaseCreate",
                from: "https://sender.mock",
                mustUnderstand: true,
                verifyRelatesTo: true,
              },
            },
          },
        },
        "2026-12-24T00:00:00.000Z",
      );
      const action = {
        id: "create",
        type: "submit" as const,
        title: "Create",
        connector: "soap-wsa-submit",
        config: { responseMapping: { reference: "CaseId", message: "Message" } },
      };
      const bodies: string[] = [];
      const actionFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = String(init?.body ?? "");
        bodies.push(body);
        const messageId = extractSoapAddressingMessageId(body) ?? "";
        return xmlResponse(`<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Header><wsa:RelatesTo xmlns:wsa="${WSA}">${messageId}</wsa:RelatesTo></soap:Header><soap:Body><CreateResponse xmlns="urn:demo"><CreateResult><CaseId>CASE-9</CaseId><Message>Created via SOAP</Message></CreateResult></CreateResponse></soap:Body></soap:Envelope>`);
      }) as unknown as typeof fetch;
      const executor = createHostActionExecutor({ resources, fetchImpl: actionFetch });
      const preview = executor.previewAction(resources.getActionConnector("soap-wsa-submit")!, action, {
        values: { reference: "REF-WSA" },
        reference: "REF-WSA",
      });
      const previewBody = String((preview.preview as { body?: unknown }).body ?? "");
      expect(previewBody).toContain("urn:demo/BaseCreate");
      expect(previewBody).toContain(">https://soap.mock/Addressing</wsa:To>");
      expect(previewBody).toContain("<wsa:MessageID");
      expect(previewBody).toContain("soap:mustUnderstand=\"1\"");
      expect(previewBody).toContain("<Reference>REF-WSA</Reference>");

      const context = {
        definition: { format: "crownforms/form" as const, version: "1.0" as const, id: "f", name: "f", title: "Form", sections: [] },
        payload: {
          formId: "f",
          name: "f",
          title: "Form",
          values: {},
          tokens: {},
          valid: true,
          submittedAt: "2026-12-24T00:00:00.000Z",
          reference: "REF-WSA",
        },
      };
      const result = await executor.executeActionWithConnector(action, context);
      expect(bodies[0]).toContain(">urn:demo/BaseCreate</wsa:Action>");
      expect(bodies[0]).toContain("https://sender.mock");
      expect(result).toEqual({
        tokens: { reference: "CASE-9", message: "Created via SOAP" },
        confirmation: { reference: "CASE-9", message: "Created via SOAP" },
      });

      // Action-level soap.wsAddressing overrides the connector config and omits ReplyTo.
      const overrideAction = {
        ...action,
        config: {
          ...action.config,
          soap: { wsAddressing: { action: "urn:demo/OverrideCreate", replyTo: false } },
        },
      };
      const overridePreview = executor.previewAction(resources.getActionConnector("soap-wsa-submit")!, overrideAction, {
        values: { reference: "REF-OV" },
        reference: "REF-OV",
      });
      const overrideBody = String((overridePreview.preview as { body?: unknown }).body ?? "");
      expect(overrideBody).toContain(">urn:demo/OverrideCreate</wsa:Action>");
      expect(overrideBody).not.toContain("ReplyTo");
      await expect(executor.executeActionWithConnector(overrideAction, context)).resolves.toMatchObject({
        tokens: { reference: "CASE-9" },
      });

      // Mismatched response RelatesTo fails the connector action.
      const mismatchFetch = vi.fn(async () =>
        xmlResponse(`<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Header><wsa:RelatesTo xmlns:wsa="${WSA}">urn:uuid:other</wsa:RelatesTo></soap:Header><soap:Body><CreateResponse xmlns="urn:demo"><CreateResult><CaseId>CASE-9</CaseId><Message>Created via SOAP</Message></CreateResult></CreateResponse></soap:Body></soap:Envelope>`),
      ) as unknown as typeof fetch;
      const failingExecutor = createHostActionExecutor({ resources, fetchImpl: mismatchFetch });
      await expect(failingExecutor.executeActionWithConnector(action, context)).rejects.toThrow(/did not match/);

      // HTTP-phase action connector also adds addressing headers and verifies RelatesTo.
      await expect(executor.executeActionWithConnector({ ...action, type: "http" as const, config: {} }, context)).resolves.toEqual({});
      expect(bodies[1]).toContain("urn:demo/OverrideCreate");
      expect(bodies[2]).toContain("urn:demo/BaseCreate");
      // Removing verifyRelatesTo lets an unlinked response through.
      resources.saveActionConnector(
        {
          id: "soap-wsa-noverify",
          name: "SOAP WSA no verify",
          type: "submit",
          aliases: [],
          enabled: true,
          config: {
            baseUrl: "https://soap.mock/Addressing",
            allowPrivate: true,
            soap: {
              envelope: "<soap:Envelope xmlns:soap=\"http://schemas.xmlsoap.org/soap/envelope/\"><soap:Body><Create xmlns=\"urn:demo\"><Reference>{{reference}}</Reference></Create></soap:Body></soap:Envelope>",
              action: "urn:demo/Create",
              responsePath: "Body.CreateResponse.CreateResult",
              wsAddressing: true,
            },
          },
        },
        "2026-12-24T00:00:00.000Z",
      );
      const noVerifyAction = { ...action, connector: "soap-wsa-noverify" };
      const noVerifyPreview = executor.previewAction(resources.getActionConnector("soap-wsa-noverify")!, noVerifyAction, {
        values: {},
        reference: "REF-NV",
      });
      const noVerifyBody = String((noVerifyPreview.preview as { body?: unknown }).body ?? "");
      expect(noVerifyBody).toContain(">urn:demo/Create</wsa:Action>");
      expect(noVerifyBody).toContain(WSA);
      expect(noVerifyBody).not.toContain("ReplyTo\">");
    } finally {
      db.close();
    }
  });
});
