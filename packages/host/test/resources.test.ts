import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormAction, FormDefinition } from "@crownforms/core";
import { createCrownFormsHost, type CrownFormsHost, type CrownFormsHostOptions } from "../src";
import {
  HostResourceStore,
  createHostActionExecutor,
  createHostLookupAdapter,
  evaluateActionExpression,
  executeLookupSource,
  normalizeAliases,
  normalizeResourceId,
  validateActionConnectorConfig,
  validateLookupSourceConfig,
  type ActionConnectorRecord,
  type LookupSourceRecord,
} from "../src/resources";
import { sendSmtpMessage } from "../src/smtp";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-resources-"));
  directories.push(directory);
  return directory;
}

function createHost(overrides: Partial<CrownFormsHostOptions> = {}) {
  const directory = tempDirectory();
  const host = createCrownFormsHost({
    databasePath: path.join(directory, "host.sqlite"),
    backupDirectory: path.join(directory, "backups"),
    outbox: { autoStart: false, batchSize: 10, leaseMs: 1000, maxAttempts: 1, baseDelayMs: 100, maxDelayMs: 1000 },
    retention: false,
    ...overrides,
  });
  hosts.push(host);
  return host;
}

function lookupRecord(overrides: Partial<LookupSourceRecord> = {}): Omit<LookupSourceRecord, "createdAt" | "updatedAt"> {
  return {
    id: "lookup",
    name: "Lookup",
    type: "static",
    aliases: [],
    config: {},
    enabled: true,
    ...overrides,
  };
}

function connectorRecord(
  overrides: Partial<ActionConnectorRecord> = {},
): Omit<ActionConnectorRecord, "createdAt" | "updatedAt"> {
  return {
    id: "connector",
    name: "Connector",
    type: "http",
    aliases: [],
    config: {},
    enabled: true,
    ...overrides,
  };
}

function action(overrides: Partial<FormAction> = {}): FormAction {
  return { id: "act", type: "email", title: "Test action", ...overrides };
}

const dispatchContext = {
  definition: {
    format: "crownforms/form",
    version: "1.0",
    id: "test",
    name: "test",
    title: "Test form",
    sections: [],
  } satisfies FormDefinition,
  payload: {
    formId: "test",
    name: "test",
    title: "Test form",
    reference: "APP-42",
    values: { fullName: "Alex Example", count: 2 },
    tokens: {},
    valid: true,
    submittedAt: "2026-12-22T12:00:00.000Z",
  },
  session: { id: "session-1", formId: "test", formVersion: "v1" },
};

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    try {
      await host.close();
    } catch {
      // Ignore cleanup failures.
    }
  }
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
  delete process.env.CF_TEST_TOKEN;
  delete process.env.CF_TEST_SMTP_PASSWORD;
  delete process.env.API_TOKEN;
});

describe("host resource catalogue", () => {
  it("stores lookup sources and connectors with aliases and validates identifiers/config", () => {
    const db = new DatabaseSync(":memory:");
    const store = new HostResourceStore(db);
    const now = "2026-12-22T12:00:00.000Z";
    store.saveLookupSource(
      lookupRecord({
        id: "offices",
        name: "Offices",
        aliases: ["legacyOffices", "offices_v2"],
        config: { rows: [{ label: "Bristol", value: "BRI" }] },
      }),
      now,
    );
    const lookup = store.findLookupSource("legacyOffices");
    expect(lookup).toMatchObject({ id: "offices", name: "Offices", aliases: ["legacyOffices", "offices_v2"] });
    expect(store.findLookupSource("offices_v2")?.id).toBe("offices");
    expect(store.findLookupSource("missing")).toBeUndefined();

    // Updating keeps the original creation time.
    store.saveLookupSource(
      lookupRecord({
        id: "offices",
        name: "Offices updated",
        aliases: ["legacyOffices", "offices_v2"],
        config: { rows: [{ label: "Bristol", value: "BRI" }] },
      }),
      "2026-12-23T12:00:00.000Z",
    );
    expect(store.getLookupSource("offices")).toMatchObject({
      name: "Offices updated",
      createdAt: now,
      updatedAt: "2026-12-23T12:00:00.000Z",
    });

    store.saveActionConnector(
      connectorRecord({
        id: "cases",
        name: "Cases API",
        type: "submit",
        aliases: ["legacyCases"],
        config: { baseUrl: "https://api.example.gov.uk" },
      }),
      now,
    );
    expect(store.findActionConnector("legacyCases")?.id).toBe("cases");
    expect(store.listActionConnectors()).toHaveLength(1);
    expect(store.deleteLookupSource("offices")).toBe(true);
    expect(store.deleteLookupSource("offices")).toBe(false);
    db.close();

    expect(normalizeResourceId(" Good_ID-1 ")).toBe("Good_ID-1");
    expect(() => normalizeResourceId("bad id")).toThrow();
    expect(normalizeAliases([" a ", "a", "", "b"])).toEqual(["a", "b"]);
    expect(() => validateLookupSourceConfig("static", {})).toThrow(/rows array/);
    expect(() => validateLookupSourceConfig("sqlite", { query: "DELETE FROM users" })).toThrow(/read-only/);
    expect(() => validateLookupSourceConfig("http", { url: "ftp://example.com" })).toThrow(/http or https/);
    expect(() => validateActionConnectorConfig("email", { host: "", from: "" })).toThrow(/SMTP host/);
    expect(() => validateActionConnectorConfig("http", { baseUrl: "file:///etc/passwd" })).toThrow(/http or https/);
  });
});

describe("lookup runtime", () => {
  it("executes static lookups with rich fields and limits", async () => {
    const db = new DatabaseSync(":memory:");
    const store = new HostResourceStore(db);
    const now = "2026-12-22T12:00:00.000Z";
    store.saveLookupSource(
      lookupRecord({
        id: "offices",
        name: "Offices",
        type: "static",
        config: {
          rows: [
            { label: "Bristol", value: "BRI", code: "BRI-001", fields: { region: "South West" } },
            { label: "Leeds", value: "LDS", code: "LDS-001" },
            { label: "Leeds duplicate", value: "LDS2" },
          ],
        },
      }),
      now,
    );
    const choices = await executeLookupSource(store.getLookupSource("offices")!, { lookup: { limit: 2 } }, { db });
    expect(choices).toHaveLength(2);
    expect(choices[0]).toMatchObject({
      label: "Bristol",
      value: "BRI",
      fields: { code: "BRI-001", region: "South West", label: "Bristol", value: "BRI" },
    });
    db.close();
  });

  it("executes parameterised read-only SQLite lookups", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE offices (code TEXT PRIMARY KEY, name TEXT, region TEXT)");
    db.prepare("INSERT INTO offices (code, name, region) VALUES (?, ?, ?)").run("BRI", "Bristol Office", "South West");
    db.prepare("INSERT INTO offices (code, name, region) VALUES (?, ?, ?)").run("LDS", "Leeds Office", "Yorkshire");
    const store = new HostResourceStore(db);
    store.saveLookupSource(
      lookupRecord({
        id: "offices-sql",
        name: "Offices SQL",
        type: "sqlite",
        config: {
          query: "SELECT code AS value, name AS label, region FROM offices WHERE code = :code OR name LIKE :term",
        },
      }),
      "2026-12-22T12:00:00.000Z",
    );
    const source = store.getLookupSource("offices-sql")!;
    const adapter = createHostLookupAdapter({ resources: store, db });
    const choices = await adapter({
      field: { key: "office", type: "select", label: "Office", lookup: { source: "offices-sql" } },
      lookup: { source: "offices-sql" },
      form: { sections: [] } as never,
      values: {},
      inputs: { code: "BRI", term: "nothing" },
      resolve: () => undefined,
      session: {} as never,
      principal: { id: "test" },
      query: {},
    });
    expect(choices).toEqual([
      expect.objectContaining({ label: "Bristol Office", value: "BRI", fields: expect.objectContaining({ region: "South West" }) }),
    ]);

    await expect(
      executeLookupSource(source, { inputs: {} }, { db }).then(() => undefined),
    ).resolves.toBeUndefined();
    const invalid = { ...source, config: { query: "SELECT 1; DROP TABLE offices" } };
    await expect(executeLookupSource(invalid, {}, { db })).rejects.toThrow(/single statement/);
    expect(() => validateLookupSourceConfig("sqlite", { query: "UPDATE offices SET name = 'x'" })).toThrow(/read-only/);
    db.close();
  });

  it("executes HTTP lookups, maps response fields, caches by inputs and blocks SSRF targets by default", async () => {
    const db = new DatabaseSync(":memory:");
    const store = new HostResourceStore(db);
    store.saveLookupSource(
      lookupRecord({
        id: "remote",
        name: "Remote",
        type: "http",
        config: {
          url: "http://127.0.0.1:8765/offices",
          method: "GET",
          responsePath: "results",
          displayField: "name",
          valueField: "code",
          cacheSeconds: 60,
          headers: { Authorization: "env:CF_TEST_TOKEN" },
        },
      }),
      "2026-12-22T12:00:00.000Z",
    );
    const source = store.getLookupSource("remote")!;
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          results: [
            { code: "BRI", name: "Bristol Office", region: "South West" },
            { code: "LDS", name: "Leeds Office", region: "Yorkshire" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    await expect(executeLookupSource(source, { inputs: { code: "BRI" } }, { db, fetchImpl: fetchMock as typeof fetch })).rejects.toThrow(
      /blocked/,
    );
    expect(fetchMock).not.toHaveBeenCalled();

    process.env.CF_TEST_TOKEN = "secret-token";
    const safeSource = { ...source, config: { ...source.config, allowPrivate: true } };
    const cache = new Map();
    const first = await executeLookupSource(
      safeSource,
      { inputs: { code: "BRI" }, lookup: { limit: 1 } },
      { db, fetchImpl: fetchMock as typeof fetch, cache },
    );
    expect(first).toEqual([
      {
        label: "Bristol Office",
        value: "BRI",
        fields: { code: "BRI", name: "Bristol Office", region: "South West" },
      },
    ]);
    const [requestUrl, requestInit] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(requestUrl.toString()).toContain("/offices?code=BRI");
    expect(requestInit.method).toBe("GET");
    expect(new Headers(requestInit.headers).get("Authorization")).toBe("secret-token");
    expect(requestInit.redirect).toBe("manual");

    const cached = await executeLookupSource(
      safeSource,
      { inputs: { code: "BRI" }, lookup: { limit: 1 } },
      { db, fetchImpl: fetchMock as typeof fetch, cache },
    );
    expect(cached).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const postSource = { ...safeSource, config: { ...safeSource.config, method: "POST", responsePath: undefined } };
    await executeLookupSource(
      postSource,
      { inputs: { code: "LDS" } },
      { db, fetchImpl: fetchMock as typeof fetch },
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, postInit] = fetchMock.mock.calls[1] as unknown as [URL, RequestInit];
    expect(JSON.parse(String(postInit.body))).toEqual({ code: "LDS" });
    expect(new Headers(postInit.headers).get("content-type")).toBe("application/json");
    db.close();
  });
});

describe("action connectors", () => {
  it("renders and dry-runs expressions without sending, redacting secret headers", () => {
    const db = new DatabaseSync(":memory:");
    const store = new HostResourceStore(db);
    store.saveActionConnector(
      connectorRecord({
        id: "webhook",
        name: "Webhook",
        type: "http",
        config: {
          baseUrl: "https://api.example.gov.uk",
          headers: { Authorization: "env:CF_TEST_TOKEN", "X-Static": "yes" },
        },
      }),
      "2026-12-22T12:00:00.000Z",
    );
    store.saveActionConnector(
      connectorRecord({
        id: "email-conn",
        name: "Email",
        type: "email",
        config: { host: "smtp.example.gov.uk", from: "forms@example.gov.uk" },
      }),
      "2026-12-22T12:00:00.000Z",
    );
    process.env.CF_TEST_TOKEN = "preview-secret";
    const executor = createHostActionExecutor({ resources: store });
    const webhook = store.getActionConnector("webhook")!;
    const webhookPreview = executor.previewAction(
      webhook,
      action({
        type: "webhook",
        connector: "webhook",
        valueModes: {
          "payloadFields.reference": "expression",
          "payloadFields.name": "expression",
          "payloadFields.doubled": "expression",
        },
        config: {
          path: "/submit",
          payloadFields: {
            reference: "reference",
            name: "text(fullName)",
            doubled: "count * 2",
          },
        },
      }),
      { values: { fullName: "Alex", count: 2 }, reference: "APP-9" },
    );
    expect(webhookPreview.preview).toMatchObject({
      method: "POST",
      url: "https://api.example.gov.uk/submit",
      body: { reference: "APP-9", name: "Alex", doubled: 4 },
    });
    expect((webhookPreview.preview as { headers: Record<string, string> }).headers.Authorization).toBe("***");

    const dynamicPreview = executor.previewAction(
      webhook,
      action({
        type: "webhook",
        connector: "webhook",
        valueModes: {
          path: "expression",
          method: "expression",
          "payloadFields.name": "expression",
        },
        config: {
          path: "concat('/people/', text(fullName))",
          method: "'put'",
          payloadFields: { name: "text(fullName)" },
        },
      }),
      { values: { fullName: "alex" }, reference: "APP-9" },
    );
    expect(dynamicPreview.preview).toMatchObject({
      method: "PUT",
      url: "https://api.example.gov.uk/people/alex",
      body: { name: "alex" },
    });

    const email = store.getActionConnector("email-conn")!;
    const emailPreview = executor.previewAction(
      email,
      action({
        connector: "email-conn",
        valueModes: { to: "expression", cc: "expression", subject: "expression", body: "expression" },
        config: {
          to: "'team@example.gov.uk'",
          cc: "['a@example.gov.uk', 'b@example.gov.uk']",
          subject: "concat('Submitted ', text(reference))",
          body: "concat('Name: ', text(fullName))",
        },
      }),
      { values: { fullName: "Alex" }, reference: "APP-10" },
    );
    expect(emailPreview.preview).toMatchObject({
      from: "forms@example.gov.uk",
      to: ["team@example.gov.uk"],
      cc: ["a@example.gov.uk", "b@example.gov.uk"],
      subject: "Submitted APP-10",
      text: "Name: Alex",
    });

    // Static values are used literally by default; no expression quoting is required.
    const staticPreview = executor.previewAction(
      email,
      action({
        connector: "email-conn",
        config: {
          to: "plain@example.gov.uk, second@example.gov.uk",
          subject: "Static subject with + and @ signs",
          body: "Literal body text",
        },
      }),
      { values: {}, reference: "APP-11" },
    );
    expect(staticPreview.preview).toMatchObject({
      to: ["plain@example.gov.uk", "second@example.gov.uk"],
      subject: "Static subject with + and @ signs",
      text: "Literal body text",
    });

    // Payment-triggered email actions render built-in receipt/failure/refund templates when subject/body are omitted.
    const paidReceipt = executor.previewAction(
      email,
      action({
        type: "email",
        connector: "email-conn",
        trigger: "payment.paid",
        title: "Email notification",
        valueModes: { to: "expression" },
        config: { to: "email" },
      }),
      { values: { email: "ada@example.gov.uk" }, reference: "PAY-70" },
    );
    expect(paidReceipt.preview).toMatchObject({
      from: "forms@example.gov.uk",
      to: ["ada@example.gov.uk"],
      subject: "Payment receipt PAY-70",
    });
    const paidText = String((paidReceipt.preview as { text?: string }).text ?? "");
    expect(paidText).toContain("Payment received");
    expect(paidText).toContain("Thank you. Your payment has been received.");
    expect(paidText).toContain("Form: Preview");
    expect(paidText).toContain("Payment reference: PAY-70");
    expect(paidText).toContain("Amount paid: GBP 25.00");
    expect(paidText).toContain("Status: paid");
    expect(paidText).toContain("Provider: sandbox");
    expect(paidText).toContain("Keep this email as your receipt.");

    const refundEmail = executor.previewAction(
      email,
      action({ connector: "email-conn", trigger: "payment.refunded", config: { to: "ada@example.gov.uk" } }),
      { reference: "PAY-71" },
    );
    expect(refundEmail.preview).toMatchObject({ subject: "Refund confirmation PAY-71" });
    const refundText = String((refundEmail.preview as { text?: string }).text ?? "");
    expect(refundText).toContain("Refund processed");
    expect(refundText).toContain("Amount refunded: GBP 25.00");
    expect(refundText).toContain("Keep this email as confirmation of your refund.");

    for (const [trigger, subject, heading] of [
      ["payment.failed", "Payment failed PAY-72", "Payment failed"],
      ["payment.cancelled", "Payment cancelled PAY-72", "Payment cancelled"],
    ] as const) {
      const outcomeEmail = executor.previewAction(
        email,
        action({ connector: "email-conn", trigger, config: { to: "ada@example.gov.uk" } }),
        { reference: "PAY-72" },
      );
      expect(outcomeEmail.preview).toMatchObject({ subject });
      const outcomeText = String((outcomeEmail.preview as { text?: string }).text ?? "");
      expect(outcomeText).toContain(heading);
      expect(outcomeText).toContain("No payment was taken.");
      expect(outcomeText).toContain("You can return to the form to try again.");
    }

    const customReceipt = executor.previewAction(
      email,
      action({
        connector: "email-conn",
        trigger: "payment.paid",
        config: { to: "custom@example.gov.uk", subject: "Custom receipt", body: "Thanks for paying" },
      }),
      { reference: "PAY-73" },
    );
    expect(customReceipt.preview).toMatchObject({
      to: ["custom@example.gov.uk"],
      subject: "Custom receipt",
      text: "Thanks for paying",
    });
    db.close();
  });

  it("exposes payment and event values to action expressions", () => {
    const context = {
      ...dispatchContext,
      payment: {
        id: "pi_1",
        provider: "stripe",
        status: "paid",
        amount: 3000,
        amountMajor: 30,
        currency: "GBP",
        formattedAmount: "GBP 30.00",
        reference: "PAY-1",
        description: "Licence fee",
        formId: "test",
        sessionId: "session-1",
        fieldKey: "fee",
        testMode: false,
      },
      event: { id: "evt_1", type: "payment_intent.succeeded", provider: "stripe", status: "paid" },
    };
    expect(
      evaluateActionExpression("concat(payment.status, ' ', payment.formattedAmount, ' ', payment.reference)", context),
    ).toBe("paid GBP 30.00 PAY-1");
    expect(evaluateActionExpression("concat(event.type, ':', payment.fieldKey)", context)).toBe(
      "payment_intent.succeeded:fee",
    );
    expect(evaluateActionExpression("payment.amountMajor * 2", context)).toBe(60);
  });

  it("fails clearly for unconfigured, disabled, missing, and mis-phased actions", async () => {
    const db = new DatabaseSync(":memory:");
    const store = new HostResourceStore(db);
    store.saveActionConnector(
      connectorRecord({ id: "disabled", name: "Disabled", enabled: false, config: { baseUrl: "http://127.0.0.1" } }),
      "2026-12-22T12:00:00.000Z",
    );
    store.saveActionConnector(
      connectorRecord({
        id: "submit",
        name: "Submit",
        type: "submit",
        config: { baseUrl: "http://127.0.0.1:9", allowPrivate: true },
      }),
      "2026-12-22T12:00:00.000Z",
    );
    const executor = createHostActionExecutor({ resources: store });
    const context = { ...dispatchContext, view: {} as never } as never;
    await expect(executor.executeAction(action({ type: "email" }), context)).rejects.toThrow(
      /No action handler is configured/,
    );
    await expect(executor.executeAction(action({ connector: "missing" }), context)).rejects.toThrow(/is not configured/);
    await expect(executor.executeAction(action({ connector: "disabled" }), context)).rejects.toThrow(/is disabled/);
    await expect(executor.executeAction(action({ connector: "submit", type: "integration" }), context)).rejects.toThrow(
      /must run during submission/,
    );
    await expect(executor.executeAction(action({ type: "message" }), context)).resolves.toBeUndefined();
    await expect(executor.executeAction(action({ type: "save" }), context)).resolves.toBeUndefined();
    db.close();
  });

  it("executes HTTP payloads and synchronous submit response mappings", async () => {
    const db = new DatabaseSync(":memory:");
    const store = new HostResourceStore(db);
    store.saveActionConnector(
      connectorRecord({
        id: "api",
        name: "API",
        type: "http",
        config: { baseUrl: "http://127.0.0.1:9000", allowPrivate: true },
      }),
      "2026-12-22T12:00:00.000Z",
    );
    store.saveActionConnector(
      connectorRecord({
        id: "submit-api",
        name: "Submit API",
        type: "submit",
        config: { baseUrl: "http://127.0.0.1:9000", allowPrivate: true },
      }),
      "2026-12-22T12:00:00.000Z",
    );
    const fetchMock = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/cases")) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({ reference: "APP-42", name: "Alex Example" });
        return new Response(JSON.stringify({ caseRef: "CASE-99", message: "Accepted by case system" }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const executor = createHostActionExecutor({ resources: store, fetchImpl: fetchMock as typeof fetch });
    const context = { ...dispatchContext, view: {} as never } as never;

    await executor.executeAction(
      action({
        type: "webhook",
        connector: "api",
        valueModes: { "payloadFields.reference": "expression", "payloadFields.name": "expression" },
        config: {
          path: "/events",
          payloadFields: { reference: "reference", name: "fullName" },
        },
      }),
      context,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("http://127.0.0.1:9000/events");

    const result = await executor.executeSubmitActions(
      [
        action({
          type: "integration",
          connector: "submit-api",
          phase: "submit",
          valueModes: { "payloadFields.reference": "expression", "payloadFields.name": "expression" },
          config: {
            path: "/cases",
            payloadFields: { reference: "reference", name: "fullName" },
            responseMapping: { reference: "caseRef", message: "message" },
          },
        }),
      ],
      context,
    );
    expect(result.confirmation).toEqual({ reference: "CASE-99", message: "Accepted by case system" });
    expect(result.tokens).toEqual({ reference: "CASE-99", message: "Accepted by case system" });
    db.close();
  });

  it("sends SMTP email messages through a local SMTP server", async () => {
    const messages: string[] = [];
    const recipients: string[] = [];
    const server = net.createServer((socket) => {
      socket.write("220 localhost ESMTP\r\n");
      let buffer = "";
      let inData = false;
      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        for (;;) {
          if (inData) {
            const terminator = buffer.indexOf("\r\n.\r\n");
            if (terminator < 0) return;
            messages.push(buffer.slice(0, terminator));
            buffer = buffer.slice(terminator + 5);
            inData = false;
            socket.write("250 2.0.0 queued\r\n");
            continue;
          }
          const newline = buffer.indexOf("\r\n");
          if (newline < 0) return;
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 2);
          if (line.startsWith("EHLO")) socket.write("250-localhost\r\n250 AUTH PLAIN\r\n");
          else if (line.startsWith("AUTH PLAIN")) socket.write("235 2.7.0 ok\r\n");
          else if (line.startsWith("MAIL FROM")) socket.write("250 2.1.0 ok\r\n");
          else if (line.startsWith("RCPT TO")) {
            recipients.push(line);
            socket.write("250 2.1.5 ok\r\n");
          } else if (line === "DATA") {
            inData = true;
            socket.write("354 end with dot\r\n");
          } else if (line.startsWith("QUIT")) {
            socket.write("221 2.0.0 bye\r\n");
            socket.end();
          } else socket.write("250 ok\r\n");
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    let db: DatabaseSync | null = null;
    try {
      await sendSmtpMessage({
        host: "127.0.0.1",
        port,
        from: "forms@example.gov.uk",
        to: ["team@example.gov.uk"],
        cc: ["cc@example.gov.uk"],
        subject: "New submission APP-42",
        text: "Name: Alex Example",
        html: "<p>Name: Alex Example</p>",
      });
      db = new DatabaseSync(":memory:");
      const store = new HostResourceStore(db);
      store.saveActionConnector(
        connectorRecord({
          id: "local-email",
          name: "Local email",
          type: "email",
          config: { host: "127.0.0.1", port, from: "forms@example.gov.uk" },
        }),
        "2026-12-22T12:00:00.000Z",
      );
      const executor = createHostActionExecutor({ resources: store });
      await executor.executeAction(
        action({
          connector: "local-email",
          trigger: "payment.paid",
          title: "Email notification",
          config: { to: "payer@example.gov.uk" },
        }),
        {
          ...dispatchContext,
          payment: {
            id: "pi_99",
            provider: "sandbox",
            status: "paid",
            amount: 3000,
            amountMajor: 30,
            currency: "GBP",
            formattedAmount: "GBP 30.00",
            reference: "PAY-99",
            fieldKey: "fee",
          },
          event: { id: "evt_99", type: "payment.succeeded", provider: "sandbox", status: "paid" },
          view: {},
        } as never,
      );
    } finally {
      db?.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    expect(recipients).toEqual([
      "RCPT TO:<team@example.gov.uk>",
      "RCPT TO:<cc@example.gov.uk>",
      "RCPT TO:<payer@example.gov.uk>",
    ]);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain("Subject: New submission APP-42");
    expect(messages[0]).toContain("Name: Alex Example");
    expect(messages[0]).toContain("multipart/alternative");
    expect(messages[1]).toContain("Subject: Payment receipt PAY-99");
    expect(messages[1]).toContain("Amount paid: GBP 30.00");
    expect(messages[1]).toContain("Keep this email as your receipt.");
  });
});

describe("Phase 1 host integration and admin API", () => {
  async function adminCookie(baseUrl: string): Promise<string> {
    const login = await fetch(`${baseUrl}/admin/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ displayName: "Ada Admin" }),
    });
    expect(login.status).toBe(200);
    return (login.headers.get("set-cookie") ?? "").split(";")[0]!;
  }

  it("manages lookups and connectors through admin APIs, maps aliases and reports unmapped references", async () => {
    const host = createHost();
    const now = "2026-12-22T12:00:00.000Z";
    const definition: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "lookup-service",
      name: "lookup-service",
      title: "Lookup service",
      sections: [
        {
          id: "s1",
          title: "Details",
          fields: [
            {
              key: "office",
              type: "select",
              label: "Office",
              lookup: { source: "legacyOfficeLookup" },
              options: [],
            },
          ],
        },
      ],
      flow: {
        start: "s1",
        stages: [
          {
            id: "s1",
            title: "Details",
            type: "form",
            sectionId: "s1",
            actions: [
              { id: "notify", type: "webhook", title: "Notify team", connector: "legacyTeamWebhook" },
              { id: "email", type: "email", title: "Unconfigured email" },
            ],
          },
        ],
      },
    };
    await host.publishForm(definition, { version: "v1" });
    host.resources.saveLookupSource(
      lookupRecord({
        id: "offices",
        name: "Offices",
        config: { rows: [{ label: "Bristol", value: "BRI", code: "BRI-001" }] },
      }),
      now,
    );
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = await adminCookie(baseUrl);
    const headers = { cookie, "content-type": "application/json" };

    const initialLookups = (await (await fetch(`${baseUrl}/admin/api/lookups`, { headers: { cookie } })).json()) as {
      sources: Array<{ id: string; usedBy: string[] }>;
      unmappedAliases: string[];
      unmappedLookups: Array<{
        source: string;
        forms: string[];
        fields: Array<{ key: string; label: string }>;
        propertyNames: string[];
      }>;
    };
    expect(initialLookups.sources).toHaveLength(1);
    expect(initialLookups.unmappedAliases).toEqual(["legacyOfficeLookup"]);
    expect(initialLookups.unmappedLookups).toEqual([
      expect.objectContaining({
        source: "legacyOfficeLookup",
        forms: ["Lookup service"],
        fields: [expect.objectContaining({ key: "office", label: "Office" })],
      }),
    ]);

    // Map the imported alias to the existing source.
    const mapped = await fetch(`${baseUrl}/admin/api/lookups/offices`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        name: "Offices",
        type: "static",
        enabled: true,
        aliases: ["legacyOfficeLookup"],
        config: { rows: [{ label: "Bristol", value: "BRI", code: "BRI-001" }] },
      }),
    });
    expect(mapped.status).toBe(200);
    const mappedBody = (await mapped.json()) as { source: { usedBy: string[]; aliases: string[] } };
    expect(mappedBody.source.usedBy).toEqual(["Lookup service"]);
    expect(mappedBody.source.aliases).toEqual(["legacyOfficeLookup"]);

    const afterMapping = (await (await fetch(`${baseUrl}/admin/api/lookups`, { headers: { cookie } })).json()) as {
      unmappedAliases: string[];
    };
    expect(afterMapping.unmappedAliases).toEqual([]);

    const lookupTest = await fetch(`${baseUrl}/admin/api/lookups/offices/test`, {
      method: "POST",
      headers,
      body: JSON.stringify({ inputs: {}, lookup: { limit: 5 } }),
    });
    expect(lookupTest.status).toBe(200);
    expect(((await lookupTest.json()) as { choices: unknown[] }).choices).toEqual([
      expect.objectContaining({ label: "Bristol", value: "BRI" }),
    ]);

    const deleteInUse = await fetch(`${baseUrl}/admin/api/lookups/offices`, { method: "DELETE", headers: { cookie } });
    expect(deleteInUse.status).toBe(409);
    expect(((await deleteInUse.json()) as { error: { code: string } }).error.code).toBe("lookup_source_in_use");

    process.env.API_TOKEN = "admin-secret";
    const initialConnectors = (await (
      await fetch(`${baseUrl}/admin/api/connectors`, { headers: { cookie } })
    ).json()) as {
      unmappedConnectors: Array<{ formTitle: string; action: string; connector: string }>;
    };
    expect(initialConnectors.unmappedConnectors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ formTitle: "Lookup service", action: "Notify team", connector: "legacyTeamWebhook" }),
        expect.objectContaining({ formTitle: "Lookup service", action: "Unconfigured email", connector: "(no connector)" }),
      ]),
    );

    const createConnector = await fetch(`${baseUrl}/admin/api/connectors/webhook`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        name: "Team webhook",
        type: "http",
        enabled: true,
        aliases: ["legacyTeamWebhook"],
        config: { baseUrl: "https://api.example.gov.uk", headers: { Authorization: "env:API_TOKEN" } },
      }),
    });
    expect(createConnector.status).toBe(200);
    const dryRun = await fetch(`${baseUrl}/admin/api/connectors/webhook/test`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: {
          type: "webhook",
          config: { path: "/notify", payloadFields: { reference: "reference" } },
          valueModes: { "payloadFields.reference": "expression" },
        },
        sample: { reference: "APP-7", values: { fullName: "Alex" } },
      }),
    });
    expect(dryRun.status).toBe(200);
    const preview = (await dryRun.json()) as { preview: { url: string; headers: Record<string, string>; body: unknown } };
    expect(preview.preview.url).toBe("https://api.example.gov.uk/notify");
    expect(preview.preview.headers.Authorization).toBe("***");
    expect(preview.preview.body).toEqual({ reference: "APP-7" });

    // Trigger passes through the admin dry-run API so receipt defaults can be previewed.
    const createEmail = await fetch(`${baseUrl}/admin/api/connectors/receipt-email`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        name: "Receipt email",
        type: "email",
        enabled: true,
        config: { host: "smtp.example.gov.uk", from: "forms@example.gov.uk" },
      }),
    });
    expect(createEmail.status).toBe(200);
    const receiptDryRun = await fetch(`${baseUrl}/admin/api/connectors/receipt-email/test`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: { type: "email", trigger: "payment.paid", config: { to: "ada@example.gov.uk" } },
        sample: { reference: "PAY-77", values: {} },
      }),
    });
    expect(receiptDryRun.status).toBe(200);
    const receiptPreview = (await receiptDryRun.json()) as { preview: { subject: string; text: string } };
    expect(receiptPreview.preview.subject).toBe("Payment receipt PAY-77");
    expect(receiptPreview.preview.text).toContain("Amount paid: GBP 25.00");

    // Invalid configs and IDs are rejected with clear 400s.
    const badConnector = await fetch(`${baseUrl}/admin/api/connectors/bad`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ name: "Bad", type: "http", config: { baseUrl: "not-a-url" } }),
    });
    expect(badConnector.status).toBe(400);
    const badId = await fetch(`${baseUrl}/admin/api/lookups/bad%20id`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ name: "Bad", type: "static", config: { rows: [] } }),
    });
    expect(badId.status).toBe(400);
  });

  it("runs submit-phase connectors before confirmation and only queues after-submit actions", async () => {
    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      expect(String(input)).toBe("http://127.0.0.1:9010/cases");
      return new Response(JSON.stringify({ caseRef: "CASE-777", message: "Created" }), { status: 200 });
    });
    const host = createHost({ resources: { fetch: fetchMock as typeof fetch } });
    const now = "2026-12-22T12:00:00.000Z";
    host.resources.saveActionConnector(
      connectorRecord({
        id: "cases",
        name: "Cases",
        type: "submit",
        config: { baseUrl: "http://127.0.0.1:9010", allowPrivate: true },
      }),
      now,
    );
    host.resources.saveActionConnector(
      connectorRecord({
        id: "notify",
        name: "Notify",
        type: "http",
        config: { baseUrl: "http://127.0.0.1:9010", allowPrivate: true },
      }),
      now,
    );
    const definition: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "submit-flow",
      name: "submit-flow",
      title: "Submit flow",
      sections: [{ id: "main", title: "Main", fields: [{ key: "fullName", type: "text", label: "Full name" }] }],
      flow: {
        start: "main",
        stages: [
          {
            id: "main",
            title: "Main",
            type: "form",
            sectionId: "main",
            next: "done",
            actions: [
              {
                id: "create-case",
                type: "integration",
                connector: "cases",
                phase: "submit",
                valueModes: { "payloadFields.reference": "expression", "payloadFields.name": "expression" },
                config: {
                  path: "/cases",
                  payloadFields: { reference: "reference", name: "fullName" },
                  responseMapping: { reference: "caseRef", message: "message" },
                },
              },
              {
                id: "notify",
                type: "webhook",
                connector: "notify",
                phase: "afterSubmit",
                valueModes: { "payloadFields.reference": "expression" },
                config: { path: "/notify", payloadFields: { reference: "reference" } },
              },
            ],
          },
          { id: "done", title: "Done", type: "confirmation" },
        ],
      },
    };
    await host.publishForm(definition, { version: "v1" });
    const principal = { id: "alice" };
    const created = await host.service.createSession("submit-flow", principal);
    const sessionId = created.view.sessionId;
    const applied = await host.service.applyInputs(sessionId, principal, created.view.revision, { fullName: "Alex" });
    const submitted = await host.service.submit(sessionId, principal, applied.session.revision, "submit-flow-1");
    expect(submitted.ok).toBe(true);
    expect(submitted.view.confirmation).toMatchObject({ reference: "CASE-777", message: "Created" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(submitted.session.payload).toMatchObject({ reference: "CASE-777" });

    const events = await host.store.listOutboxEvents({ limit: 10 });
    expect(events).toHaveLength(1);
    expect((events[0]!.data as { action?: FormAction }).action).toMatchObject({
      id: "notify",
      phase: "afterSubmit",
      connector: "notify",
    });
  });

  it("fails outbox dispatch when no action handler is configured", async () => {
    const host = createHost({ resources: { fetch: async () => new Response("{}", { status: 200 }) } });
    const now = "2026-12-22T12:00:00.000Z";
    host.resources.saveActionConnector(
      connectorRecord({
        id: "notify",
        name: "Notify",
        type: "http",
        config: { baseUrl: "http://127.0.0.1:9010", allowPrivate: true },
      }),
      now,
    );
    const definition: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "after-submit-flow",
      name: "after-submit-flow",
      title: "After submit flow",
      sections: [{ id: "main", title: "Main", fields: [{ key: "fullName", type: "text", label: "Full name" }] }],
      flow: {
        start: "main",
        stages: [
          {
            id: "main",
            title: "Main",
            type: "form",
            sectionId: "main",
            actions: [
              {
                id: "missing",
                type: "webhook",
                connector: "not-connected",
                phase: "afterSubmit",
                config: { path: "/notify" },
              },
            ],
          },
        ],
      },
    };
    await host.publishForm(definition, { version: "v1" });
    const created = await host.service.createSession("after-submit-flow", { id: "alice" });
    const submitted = await host.service.submit(created.view.sessionId, { id: "alice" }, created.view.revision);
    expect(submitted.ok).toBe(true);
    expect(await host.processOutboxOnce()).toBe(0);
    const failed = await host.store.listOutboxEvents({ status: "failed", limit: 10 });
    expect(failed).toHaveLength(1);
    expect(failed[0]!.lastError).toContain("not-connected");
  });
});
