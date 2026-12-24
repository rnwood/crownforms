import http from "node:http";
import { expect, test } from "@playwright/test";
import { applySoapWsSecurity, decryptSoapWsSecurity } from "../src/soap";

const BASE_URL = "http://127.0.0.1:3102";
const CUSTOMERS_RESPONSE = `<?xml version="1.0"?>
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
    <soap:Fault><faultcode>soap:Server</faultcode><faultstring>Customer service unavailable</faultstring></soap:Fault>
  </soap:Body>
</soap:Envelope>`;
const CREATE_RESPONSE = `<?xml version="1.0"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <CreateResponse xmlns="urn:demo"><CreateResult><CaseId>CASE-9</CaseId><Message>Created via SOAP</Message></CreateResult></CreateResponse>
  </soap:Body>
</soap:Envelope>`;
const WSDL_XML = `<?xml version="1.0"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/"
  xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
  xmlns:tns="urn:demo"
  xmlns:xsd="http://www.w3.org/2001/XMLSchema"
  targetNamespace="urn:demo">
  <wsdl:types>
    <xsd:schema targetNamespace="urn:demo" elementFormDefault="qualified">
      <xsd:element name="GetCustomers" type="tns:GetCustomersRequest"/>
      <xsd:complexType name="GetCustomersRequest"><xsd:sequence><xsd:element name="Name" type="xsd:string"/></xsd:sequence></xsd:complexType>
      <xsd:element name="CreateCase" type="tns:CreateCaseRequest"/>
      <xsd:complexType name="CreateCaseRequest"><xsd:sequence><xsd:element name="Reference" type="xsd:string"/><xsd:element name="Document" type="xsd:base64Binary"/></xsd:sequence></xsd:complexType>
    </xsd:schema>
  </wsdl:types>
  <wsdl:message name="GetCustomersInput"><wsdl:part name="parameters" element="tns:GetCustomers"/></wsdl:message>
  <wsdl:message name="CreateCaseInput"><wsdl:part name="parameters" element="tns:CreateCase"/></wsdl:message>
  <wsdl:portType name="CustomerPortType">
    <wsdl:operation name="GetCustomers"><wsdl:input message="tns:GetCustomersInput"/></wsdl:operation>
    <wsdl:operation name="CreateCase"><wsdl:input message="tns:CreateCaseInput"/></wsdl:operation>
  </wsdl:portType>
  <wsdl:binding name="CustomerSoapBinding" type="tns:CustomerPortType">
    <soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="GetCustomers"><soap:operation soapAction="urn:demo/GetCustomers"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation>
    <wsdl:operation name="CreateCase"><soap:operation soapAction="urn:demo/CreateCase"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="CustomerService"><wsdl:port name="CustomerSoapPort" binding="tns:CustomerSoapBinding"><soap:address location="${"http://127.0.0.1:0/soap"}"/></wsdl:port></wsdl:service>
</wsdl:definitions>`;
const MTOM_UPLOAD_ENVELOPE = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body><MtomUpload xmlns="urn:demo"><Document><xop:Include xmlns:xop="http://www.w3.org/2004/08/xop/include" href="cid:doc1@crownforms"/></Document></MtomUpload></soap:Body>
</soap:Envelope>`;
function mtomMockResponse(): string {
  const base64 = Buffer.from("PDFDATA").toString("base64");
  return [
    "--resp",
    'Content-Type: application/xop+xml; charset=utf-8; type="text/xml"',
    "Content-Transfer-Encoding: 8bit",
    "Content-ID: <root@crownforms>",
    "",
    CUSTOMERS_RESPONSE,
    "--resp",
    "Content-Type: application/pdf",
    "Content-Transfer-Encoding: base64",
    "Content-ID: <doc1@crownforms>",
    'Content-Disposition: attachment; filename="upload.pdf"',
    "",
    base64,
    "--resp--",
    "",
  ].join("\r\n");
}

test.describe("SOAP lookup and connector adapter", () => {
  test("executes SOAP lookups via the admin test endpoint, surfaces faults and previews SOAP connectors safely", async ({
    page,
  }) => {
    const requests: Array<{ body: string; headers: http.IncomingHttpHeaders }> = [];
    const decryptedRequests: string[] = [];
    const e2eEncryptionKey = "e2e-xmlenc-key";
    const server = http.createServer((request, response) => {
      if (request.method !== "POST" || request.url !== "/soap") {
        response.writeHead(404, { "content-type": "text/plain" });
        response.end("not found");
        return;
      }
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        requests.push({ body, headers: request.headers });
        if (String(request.headers.soapaction ?? "").includes("AddrLookup")) {
          const messageId = /<(?:[A-Za-z0-9_.-]+:)?MessageID\b[^>]*>([^<]+)<\/(?:[A-Za-z0-9_.-]+:)?MessageID>/.exec(body)?.[1] ?? "";
          const withHeader = CUSTOMERS_RESPONSE.replace(
            "<soap:Body>",
            `<soap:Header><wsa:RelatesTo xmlns:wsa="http://www.w3.org/2005/08/addressing">${messageId}</wsa:RelatesTo></soap:Header><soap:Body>`,
          );
          response.writeHead(200, { "content-type": "text/xml; charset=utf-8" });
          response.end(withHeader);
        } else if (String(request.headers.soapaction ?? "").includes("EncLookup")) {
          decryptedRequests.push(decryptSoapWsSecurity(body, { symmetricKey: e2eEncryptionKey }));
          response.writeHead(200, { "content-type": "text/xml; charset=utf-8" });
          response.end(applySoapWsSecurity(CUSTOMERS_RESPONSE, { encrypt: { symmetricKey: e2eEncryptionKey } }));
        } else if (body.includes("WssLookup")) {
          response.writeHead(200, { "content-type": "text/xml; charset=utf-8" });
          response.end(CUSTOMERS_RESPONSE);
        } else if (body.includes("MtomUpload")) {
          response.writeHead(200, {
            "content-type":
              'multipart/related; type="application/xop+xml"; boundary="resp"; start="<root@crownforms>"; start-info="text/xml"',
          });
          response.end(mtomMockResponse());
        } else if (body.includes("<Fail>true</Fail>")) {
          response.writeHead(200, { "content-type": "text/xml; charset=utf-8" });
          response.end(FAULT_RESPONSE);
        } else if (body.includes("Create")) {
          response.writeHead(200, { "content-type": "text/xml; charset=utf-8" });
          response.end(CREATE_RESPONSE);
        } else {
          response.writeHead(200, { "content-type": "text/xml; charset=utf-8" });
          response.end(CUSTOMERS_RESPONSE);
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Mock SOAP server did not bind a port.");
    const endpoint = `http://127.0.0.1:${address.port}/soap`;
    const lookupEnvelope = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body><GetCustomers xmlns="urn:demo"><Name>{{inputs.q}}</Name></GetCustomers></soap:Body>
</soap:Envelope>`;
    try {
      const login = await page.request.post(`${BASE_URL}/admin/api/login`, {
        data: { displayName: "SOAP e2e", globalAdmin: true },
      });
      expect(login.ok()).toBeTruthy();

      const lookupConfig = {
        url: endpoint,
        allowPrivate: true,
        auth: { type: "bearer", token: "e2e-soap-token" },
        displayField: "Name",
        valueField: "Id",
        soap: {
          envelope: lookupEnvelope,
          action: "urn:demo/GetCustomers",
          soapVersion: "1.1",
          responsePath: "Envelope.Body.GetCustomersResponse.GetCustomersResult.Customer",
        },
      };
      const saveLookup = await page.request.put(`${BASE_URL}/admin/api/lookups/soap-e2e`, {
        data: { name: "SOAP E2E Lookup", type: "http", enabled: true, config: lookupConfig },
      });
      expect(saveLookup.status()).toBe(200);
      expect(await saveLookup.text()).not.toContain("e2e-soap-token");

      const lookupTest = await page.request.post(`${BASE_URL}/admin/api/lookups/soap-e2e/test`, {
        data: { inputs: { q: "A&B <Ltd>" } },
      });
      expect(lookupTest.status()).toBe(200);
      expect(await lookupTest.json()).toMatchObject({
        choices: [
          { label: "Bristol", value: "1" },
          { label: "Bath", value: "2" },
        ],
      });
      expect(requests).toHaveLength(1);
      expect(requests[0]?.headers.authorization).toBe("Bearer e2e-soap-token");
      expect(requests[0]?.headers["content-type"]).toBe("text/xml; charset=utf-8");
      expect(requests[0]?.headers.soapaction).toBe('"urn:demo/GetCustomers"');
      expect(requests[0]?.body).toContain("<Name>A&amp;B &lt;Ltd&gt;</Name>");

      const failLookup = await page.request.put(`${BASE_URL}/admin/api/lookups/soap-fail`, {
        data: {
          name: "SOAP fault lookup",
          type: "http",
          enabled: true,
          config: {
            ...lookupConfig,
            soap: {
              ...lookupConfig.soap,
              envelope: `<soap:Envelope xmlns:soap="x"><soap:Body><GetCustomers><Fail>true</Fail></GetCustomers></soap:Body></soap:Envelope>`,
            },
          },
        },
      });
      expect(failLookup.status()).toBe(200);
      const faultTest = await page.request.post(`${BASE_URL}/admin/api/lookups/soap-fail/test`, { data: { inputs: {} } });
      expect(faultTest.status()).toBe(502);
      expect(((await faultTest.json()) as { error: { message: string } }).error.message).toMatch(
        /SOAP fault: Customer service unavailable/,
      );

      // Invalid XML envelopes are rejected before saving.
      const invalidLookup = await page.request.put(`${BASE_URL}/admin/api/lookups/soap-bad`, {
        data: {
          name: "Bad SOAP lookup",
          type: "http",
          enabled: true,
          config: { ...lookupConfig, soap: { ...lookupConfig.soap, envelope: "<soap:Envelope><broken>" } },
        },
      });
      expect(invalidLookup.status()).toBe(400);
      expect(((await invalidLookup.json()) as { error: { code: string; message: string } }).error).toMatchObject({
        code: "invalid_config",
      });

      // WSDL operation generation for lookups (envelope/action generated from WSDL + operation).
      const saveWsdlLookup = await page.request.put(`${BASE_URL}/admin/api/lookups/soap-wsdl`, {
        data: {
          name: "SOAP WSDL lookup",
          type: "http",
          enabled: true,
          config: {
            url: endpoint,
            allowPrivate: true,
            displayField: "Name",
            valueField: "Id",
            soap: {
              wsdl: WSDL_XML,
              operation: "GetCustomers",
              responsePath: "Envelope.Body.GetCustomersResponse.GetCustomersResult.Customer",
            },
          },
        },
      });
      expect(saveWsdlLookup.status()).toBe(200);
      const wsdlLookup = await page.request.post(`${BASE_URL}/admin/api/lookups/soap-wsdl/test`, {
        data: { inputs: { Name: "A&B <Ltd>" } },
      });
      expect(wsdlLookup.status()).toBe(200);
      expect(await wsdlLookup.json()).toMatchObject({
        choices: [
          { label: "Bristol", value: "1" },
          { label: "Bath", value: "2" },
        ],
      });
      const wsdlRequest = requests.at(-1)!;
      expect(wsdlRequest.headers.soapaction).toBe('"urn:demo/GetCustomers"');
      expect(wsdlRequest.body).toContain('<GetCustomers xmlns="urn:demo">');
      expect(wsdlRequest.body).toContain("<Name>A&amp;B &lt;Ltd&gt;</Name>");

      // WS-Security UsernameToken/Timestamp headers, secret redaction/restore and preview redaction.
      const wssEnvelope = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body><WssLookup xmlns="urn:demo"><Term>{{inputs.term}}</Term></WssLookup></soap:Body>
</soap:Envelope>`;
      const wssConfig = {
        url: endpoint,
        allowPrivate: true,
        displayField: "Name",
        valueField: "Id",
        soap: {
          envelope: wssEnvelope,
          action: "urn:demo/WssLookup",
          responsePath: "Envelope.Body.GetCustomersResponse.GetCustomersResult.Customer",
          wsSecurity: {
            usernameToken: { username: "ada", password: "lookup-wss-secret", passwordType: "PasswordText" },
            timestamp: true,
          },
        },
      };
      const saveWssLookup = await page.request.put(`${BASE_URL}/admin/api/lookups/soap-wss`, {
        data: { name: "SOAP WSS lookup", type: "http", enabled: true, config: wssConfig },
      });
      expect(saveWssLookup.status()).toBe(200);
      const wssSaveText = await saveWssLookup.text();
      expect(wssSaveText).not.toContain("lookup-wss-secret");
      expect(wssSaveText).toContain('"password":"***"');
      const savedWss = JSON.parse(wssSaveText) as { source: { config: Record<string, unknown> } };
      const resaveWssLookup = await page.request.put(`${BASE_URL}/admin/api/lookups/soap-wss`, {
        data: { name: "SOAP WSS lookup", type: "http", enabled: true, config: savedWss.source.config },
      });
      expect(resaveWssLookup.status()).toBe(200);
      expect(await resaveWssLookup.text()).not.toContain("lookup-wss-secret");
      const wssLookup = await page.request.post(`${BASE_URL}/admin/api/lookups/soap-wss/test`, {
        data: { inputs: { term: "A&B <Ltd>" } },
      });
      expect(wssLookup.status()).toBe(200);
      expect(await wssLookup.json()).toMatchObject({
        choices: [
          { label: "Bristol", value: "1" },
          { label: "Bath", value: "2" },
        ],
      });
      const wssRequest = requests.at(-1)!;
      expect(wssRequest.body).toContain("<wsse:Username>ada</wsse:Username>");
      expect(wssRequest.body).toContain(">lookup-wss-secret</wsse:Password>");
      expect(wssRequest.body).toContain("<wsu:Timestamp");
      expect(wssRequest.body).toContain("<Term>A&amp;B &lt;Ltd&gt;</Term>");

      // WS-Addressing headers and RelatesTo response verification.
      const addrEnvelope = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body><AddrLookup xmlns="urn:demo"><Term>{{inputs.term}}</Term></AddrLookup></soap:Body>
</soap:Envelope>`;
      const saveAddrLookup = await page.request.put(`${BASE_URL}/admin/api/lookups/soap-addressing`, {
        data: {
          name: "SOAP addressing lookup",
          type: "http",
          enabled: true,
          config: {
            url: endpoint,
            allowPrivate: true,
            displayField: "Name",
            valueField: "Id",
            soap: {
              envelope: addrEnvelope,
              action: "urn:demo/AddrLookup",
              responsePath: "Envelope.Body.GetCustomersResponse.GetCustomersResult.Customer",
              wsAddressing: {
                replyTo: "https://reply.mock/ack",
                from: "https://sender.mock",
                mustUnderstand: true,
                verifyRelatesTo: true,
              },
            },
          },
        },
      });
      expect(saveAddrLookup.status()).toBe(200);
      const addrLookup = await page.request.post(`${BASE_URL}/admin/api/lookups/soap-addressing/test`, {
        data: { inputs: { term: "A&B <Ltd>" } },
      });
      expect(addrLookup.status()).toBe(200);
      expect(await addrLookup.json()).toMatchObject({
        choices: [
          { label: "Bristol", value: "1" },
          { label: "Bath", value: "2" },
        ],
      });
      const addrRequest = requests.at(-1)!;
      expect(String(addrRequest.headers.soapaction)).toBe('"urn:demo/AddrLookup"');
      expect(addrRequest.body).toContain(`<wsa:To xmlns:wsa="http://www.w3.org/2005/08/addressing" soap:mustUnderstand="1">${endpoint}</wsa:To>`);
      expect(addrRequest.body).toContain(">urn:demo/AddrLookup</wsa:Action>");
      expect(addrRequest.body).toContain("https://reply.mock/ack");
      expect(addrRequest.body).toContain("https://sender.mock");
      expect(addrRequest.body).toMatch(/<wsa:MessageID[^>]*>urn:uuid:[0-9a-f-]{36}<\/wsa:MessageID>/);
      expect(addrRequest.body).toContain("<Term>A&amp;B &lt;Ltd&gt;</Term>");

      // WS-Security XML encryption: encrypted request Body, encrypted response Body and redacted secrets.
      const encEnvelope = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body><EncLookup xmlns="urn:demo"><Term>{{inputs.term}}</Term></EncLookup></soap:Body>
</soap:Envelope>`;
      const saveEncLookup = await page.request.put(`${BASE_URL}/admin/api/lookups/soap-xmlenc`, {
        data: {
          name: "SOAP XML encryption lookup",
          type: "http",
          enabled: true,
          config: {
            url: endpoint,
            allowPrivate: true,
            displayField: "Name",
            valueField: "Id",
            soap: {
              envelope: encEnvelope,
              action: "urn:demo/EncLookup",
              responsePath: "Envelope.Body.GetCustomersResponse.GetCustomersResult.Customer",
              wsSecurity: {
                usernameToken: { username: "ada", password: "xmlenc-lookup-secret", passwordType: "PasswordText" },
                encrypt: { symmetricKey: e2eEncryptionKey, algorithm: "aes-256-cbc" },
                decrypt: { symmetricKey: e2eEncryptionKey },
              },
            },
          },
        },
      });
      expect(saveEncLookup.status()).toBe(200);
      const encSaveText = await saveEncLookup.text();
      expect(encSaveText).not.toContain("xmlenc-lookup-secret");
      expect(encSaveText).toContain('"password":"***"');
      const encLookup = await page.request.post(`${BASE_URL}/admin/api/lookups/soap-xmlenc/test`, {
        data: { inputs: { term: "A&B <Ltd>" } },
      });
      expect(encLookup.status()).toBe(200);
      expect(await encLookup.json()).toMatchObject({
        choices: [
          { label: "Bristol", value: "1" },
          { label: "Bath", value: "2" },
        ],
      });
      const encRequest = requests.at(-1)!;
      expect(encRequest.body).toContain("EncryptedData");
      expect(encRequest.body).not.toContain("<EncLookup");
      expect(encRequest.body).not.toContain("A&amp;B");
      expect(encRequest.body).toContain("<wsse:Username>ada</wsse:Username>");
      expect(decryptedRequests).toHaveLength(1);
      expect(decryptedRequests[0]).toContain("<Term>A&amp;B &lt;Ltd&gt;</Term>");
      expect(decryptedRequests[0]).toContain("xmlenc-lookup-secret");

      // MTOM/XOP multipart request and response with a base64 attachment.
      const saveMtomLookup = await page.request.put(`${BASE_URL}/admin/api/lookups/soap-mtom`, {
        data: {
          name: "SOAP MTOM lookup",
          type: "http",
          enabled: true,
          config: {
            url: endpoint,
            allowPrivate: true,
            displayField: "Name",
            valueField: "Id",
            soap: {
              envelope: MTOM_UPLOAD_ENVELOPE,
              action: "urn:demo/MtomUpload",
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
        },
      });
      expect(saveMtomLookup.status()).toBe(200);
      const mtomLookup = await page.request.post(`${BASE_URL}/admin/api/lookups/soap-mtom/test`, {
        data: { inputs: { fileBase64: Buffer.from("PDFDATA").toString("base64") } },
      });
      expect(mtomLookup.status()).toBe(200);
      expect(await mtomLookup.json()).toMatchObject({
        choices: [
          { label: "Bristol", value: "1" },
          { label: "Bath", value: "2" },
        ],
      });
      const mtomRequest = requests.at(-1)!;
      expect(String(mtomRequest.headers["content-type"])).toContain("multipart/related");
      expect(String(mtomRequest.headers["content-type"])).toContain("boundary=");
      expect(mtomRequest.body).toContain("Content-ID: <doc1@crownforms>");
      expect(mtomRequest.body).toContain(Buffer.from("PDFDATA").toString("base64"));

      // WSDL operation generation for action connector dry-run previews.
      const saveWsdlConnector = await page.request.put(`${BASE_URL}/admin/api/connectors/soap-wsdl-connector`, {
        data: {
          name: "SOAP WSDL connector",
          type: "http",
          enabled: true,
          config: {
            baseUrl: endpoint,
            allowPrivate: true,
            soap: { wsdl: WSDL_XML, operation: "CreateCase" },
          },
        },
      });
      expect(saveWsdlConnector.status()).toBe(200);
      const wsdlPreview = await page.request.post(`${BASE_URL}/admin/api/connectors/soap-wsdl-connector/test`, {
        data: {
          action: { type: "integration", config: {} },
          sample: { values: { Reference: "REF-E2E", Document: "ZGF0YQ==" }, reference: "REF-E2E" },
        },
      });
      expect(wsdlPreview.status()).toBe(200);
      const wsdlPreviewBody = (await wsdlPreview.json()) as { preview: Record<string, any> };
      expect(wsdlPreviewBody.preview.headers.soapaction ?? wsdlPreviewBody.preview.headers.SOAPAction).toBe(
        '"urn:demo/CreateCase"',
      );
      expect(String(wsdlPreviewBody.preview.body)).toContain("<Reference>REF-E2E</Reference>");
      expect(String(wsdlPreviewBody.preview.body)).toContain("<Document>ZGF0YQ==</Document>");

      const createEnvelope = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body><Create xmlns="urn:demo"><Reference>{{reference}}</Reference><Name>{{payload.values.fullName}}</Name></Create></soap:Body>
</soap:Envelope>`;
      const saveConnector = await page.request.put(`${BASE_URL}/admin/api/connectors/soap-e2e`, {
        data: {
          name: "SOAP E2E Connector",
          type: "http",
          enabled: true,
          config: {
            baseUrl: endpoint,
            allowPrivate: true,
            auth: { type: "bearer", token: "e2e-soap-secret" },
            soap: {
              envelope: createEnvelope,
              action: "urn:demo/Create",
              soapVersion: "1.2",
              responsePath: "Body.CreateResponse.CreateResult",
              wsSecurity: {
                usernameToken: { username: "ada", password: "connector-wss-secret", passwordType: "PasswordText" },
                timestamp: true,
              },
            },
          },
        },
      });
      expect(saveConnector.status()).toBe(200);
      const savedConnectorText = await saveConnector.text();
      expect(savedConnectorText).not.toContain("e2e-soap-secret");
      expect(savedConnectorText).not.toContain("connector-wss-secret");
      expect(savedConnectorText).toContain('"password":"***"');

      const conflict = await page.request.put(`${BASE_URL}/admin/api/connectors/soap-conflict`, {
        data: {
          name: "SOAP conflict",
          type: "http",
          enabled: true,
          config: {
            baseUrl: endpoint,
            allowPrivate: true,
            graphql: { query: "query { ping }" },
            soap: { action: "urn:demo/Create" },
          },
        },
      });
      expect(conflict.status()).toBe(400);
      expect(((await conflict.json()) as { error: { message: string } }).error.message).toMatch(/combine soap and graphql/);

      await page.goto("/admin/connectors", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Actions for SOAP E2E Connector" }).click();
      await page.getByRole("menuitem", { name: "Dry-run connector", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Run dry-run" }).click();
      const previewText = (await dialog.getByLabel("Dry-run preview").textContent()) ?? "";
      expect(previewText).toContain('"method": "POST"');
      expect(previewText).toContain(endpoint);
      expect(previewText).toContain("<Reference>PREVIEW-REF</Reference>");
      expect(previewText).toContain("<Name>Alex Example</Name>");
      expect(previewText).toContain('"type": "bearer"');
      expect(previewText).toContain("<wsse:Username>ada</wsse:Username>");
      expect(previewText).not.toContain("connector-wss-secret");
      expect(previewText).toContain(">***</wsse:Password>");
      expect(previewText).not.toContain("e2e-soap-secret");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
