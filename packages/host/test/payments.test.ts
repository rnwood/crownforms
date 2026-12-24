import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormAction, FormDefinition } from "@crownforms/core";
import { createCrownFormsHost, type CrownFormsHost, type CrownFormsHostOptions } from "../src";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-payments-"));
  directories.push(directory);
  return directory;
}

function cookiePair(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected a Set-Cookie header.");
  return setCookie.split(";")[0]!;
}

async function adminLogin(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/admin/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: "Ada Admin" }),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

async function hmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function createHost(overrides: Partial<CrownFormsHostOptions> = {}) {
  const directory = tempDirectory();
  const host = createCrownFormsHost({
    databasePath: path.join(directory, "host.sqlite"),
    outbox: false,
    retention: false,
    ...overrides,
  });
  hosts.push(host);
  return host;
}

function signableForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "docs",
    name: "docs",
    title: "Evidence form",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [
          { key: "name", type: "text", label: "Name", required: true },
          { key: "notes", type: "textarea", label: "Notes" },
          { key: "signature", type: "signature", label: "Signature", required: true },
        ],
      },
    ],
  };
}

function checkoutForm(options: {
  id?: string;
  provider?: string;
  amount?: number;
  amountExpression?: string;
  omitAmount?: boolean;
  testMode?: boolean;
  actions?: FormAction[];
} = {}): FormDefinition {
  const id = options.id ?? "checkout";
  const payment = {
    ...(options.provider ? { provider: options.provider } : {}),
    ...(options.omitAmount
      ? {}
      : options.amountExpression
        ? { amountExpression: options.amountExpression }
        : { amount: options.amount ?? 25 }),
    currency: "GBP",
    description: "Licence fee",
    ...(options.testMode !== undefined ? { testMode: options.testMode } : {}),
  };
  const definition: FormDefinition = {
    format: "crownforms/form",
    version: "1.0",
    id,
    name: id,
    title: "Payment checkout",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [
          { key: "quantity", type: "number", label: "Quantity", required: true },
          { key: "fee", type: "payment", label: "Licence fee", required: true, payment },
          { key: "name", type: "text", label: "Name" },
        ],
      },
    ],
    submission: { message: "Submitted." },
  };
  if (options.actions && options.actions.length > 0) {
    definition.flow = {
      start: "details",
      stages: [
        { id: "details", title: "Details", type: "form", sectionId: "details", next: "done" },
        { id: "done", title: "Done", type: "confirmation", actions: options.actions },
      ],
    };
  }
  return definition;
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    try {
      await host.close();
    } catch {
      // Ignore cleanup failures after intentional close.
    }
  }
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("host payments", () => {
  it("creates idempotent sandbox intents, validates input and serves public status", async () => {
    const host = createHost();
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;

    const invalidAmount = await fetch(`${baseUrl}/v1/payments/intents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amount: 12.5, currency: "GBP", reference: "BAD" }),
    });
    expect(invalidAmount.status).toBe(400);
    expect(((await invalidAmount.json()) as { error: { code: string } }).error.code).toBe("invalid_amount");

    const invalidCurrency = await fetch(`${baseUrl}/v1/payments/intents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amount: 100, currency: "POUNDS" }),
    });
    expect(invalidCurrency.status).toBe(400);

    const invalidReturn = await fetch(`${baseUrl}/v1/payments/intents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amount: 100, returnUrl: "javascript:alert(1)" }),
    });
    expect(invalidReturn.status).toBe(400);

    const unknownProvider = await fetch(`${baseUrl}/v1/payments/intents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amount: 100, provider: "not-a-provider" }),
    });
    expect(unknownProvider.status).toBe(400);
    expect(((await unknownProvider.json()) as { error: { code: string } }).error.code).toBe("unknown_payment_provider");

    const created = await fetch(`${baseUrl}/v1/payments/intents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        amount: 2500,
        currency: "gbp",
        reference: "PAY-1",
        description: "Licence fee",
        idempotencyKey: "idem-1",
        metadata: { caseId: "CASE-9", ignoredObject: { x: 1 } },
        formId: "benefits",
      }),
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as {
      intent: { id: string; provider: string; amount: number; currency: string; status: string; reference: string; metadata: Record<string, string> };
      reused?: boolean;
    };
    expect(body.intent).toMatchObject({
      provider: "sandbox",
      amount: 2500,
      currency: "GBP",
      status: "paid",
      reference: "PAY-1",
      metadata: { caseId: "CASE-9" },
    });
    expect(body.reused).toBeUndefined();

    // Same idempotency key returns the existing intent without calling the provider twice.
    const duplicate = await fetch(`${baseUrl}/v1/payments/intents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amount: 2500, currency: "GBP", reference: "PAY-1", idempotencyKey: "idem-1" }),
    });
    expect(duplicate.status).toBe(200);
    const duplicateBody = (await duplicate.json()) as { intent: { id: string }; reused: boolean };
    expect(duplicateBody).toMatchObject({ reused: true, intent: { id: body.intent.id } });
    expect(host.payments.listIntents().total).toBe(1);

    const status = await fetch(`${baseUrl}/v1/payments/${body.intent.id}`);
    expect(status.status).toBe(200);
    const statusBody = (await status.json()) as { intent: Record<string, unknown> };
    expect(statusBody.intent.status).toBe("paid");
    expect(statusBody.intent.clientSecret).toBeUndefined();
    expect((await fetch(`${baseUrl}/v1/payments/does-not-exist`)).status).toBe(404);
  });

  it("uses configured providers with mock fetch, verifies signed webhooks, updates status and blocks replays/tampering", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe("https://stripe.mock/v1/payment_intents");
      return new Response(
        JSON.stringify({
          id: "pi_host_1",
          amount: 4200,
          currency: "gbp",
          status: "requires_action",
          client_secret: "pi_host_1_secret",
          next_action: { redirect_to_url: { url: "https://stripe.mock/3ds" } },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const secret = "whsec_host_test";
    const host = createHost({
      payments: {
        defaultProvider: "stripe",
        providers: { stripe: { secret: "sk_test_host", webhookSecret: secret, baseUrl: "https://stripe.mock" } },
        fetch: fetchMock as unknown as typeof fetch,
      },
    });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;

    const created = await fetch(`${baseUrl}/payments/intents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amount: 4200, currency: "GBP", reference: "STRIPE-1" }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      intent: { id: string; provider: string; status: string; redirectUrl: string; clientSecret?: string };
    };
    expect(createdBody.intent).toMatchObject({
      id: "pi_host_1",
      provider: "stripe",
      status: "pending",
      redirectUrl: "https://stripe.mock/3ds",
    });
    // Client secret is not returned by public APIs but is stored for server-side confirmation flows.
    expect(createdBody.intent.clientSecret).toBeUndefined();
    expect(host.payments.getIntent("pi_host_1")?.clientSecret).toBe("pi_host_1_secret");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const raw = JSON.stringify({
      id: "evt_host_1",
      type: "payment_intent.succeeded",
      data: { object: { id: "pi_host_1", amount: 4200, currency: "gbp", status: "succeeded", metadata: { reference: "STRIPE-1" } } },
    });
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = await hmacHex(secret, `${timestamp}.${raw}`);
    const headers = { "content-type": "application/json", "stripe-signature": `t=${timestamp},v1=${signature}` };

    const tampered = await fetch(`${baseUrl}/v1/payments/webhooks/stripe`, {
      method: "POST",
      headers,
      body: `${raw} `,
    });
    expect(tampered.status).toBe(401);
    expect(((await tampered.json()) as { error: { code: string } }).error.code).toBe("invalid_signature");

    const staleTimestamp = timestamp - 3600;
    const staleSignature = await hmacHex(secret, `${staleTimestamp}.${raw}`);
    const stale = await fetch(`${baseUrl}/v1/payments/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": `t=${staleTimestamp},v1=${staleSignature}` },
      body: raw,
    });
    expect(stale.status).toBe(401);

    const delivered = await fetch(`${baseUrl}/v1/payments/webhooks/stripe`, {
      method: "POST",
      headers,
      body: raw,
    });
    expect(delivered.status).toBe(200);
    const deliveredBody = (await delivered.json()) as { ok: boolean; duplicate: boolean; event: { status: string; intentId: string } };
    expect(deliveredBody).toMatchObject({ ok: true, duplicate: false, event: { status: "paid", intentId: "pi_host_1" } });
    expect(host.payments.getIntent("pi_host_1")?.status).toBe("paid");

    // Replaying the identical event is acknowledged but does not reapply the transition.
    const replay = await fetch(`${baseUrl}/v1/payments/webhooks/stripe`, { method: "POST", headers, body: raw });
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as { duplicate: boolean }).duplicate).toBe(true);
    expect(host.payments.listEvents({ provider: "stripe" })).toHaveLength(1);

    // An event for an unknown intent is stored without crashing.
    const unknownRaw = JSON.stringify({ id: "evt_unknown", type: "payment_intent.payment_failed", data: { object: { id: "pi_missing" } } });
    const unknownSig = await hmacHex(secret, `${timestamp}.${unknownRaw}`);
    const unknown = await fetch(`${baseUrl}/v1/payments/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": `t=${timestamp},v1=${unknownSig}` },
      body: unknownRaw,
    });
    expect(unknown.status).toBe(200);
    expect(host.payments.listEvents({ provider: "stripe" })).toHaveLength(2);

    const audit = host.audit?.list({ limit: 20 }).map((entry) => entry.action) ?? [];
    expect(audit).toEqual(expect.arrayContaining(["payment.intent_created", "payment.webhook", "payment.webhook_rejected"]));
  });

  it("lists intents and processes refunds through scoped admin endpoints", async () => {
    const host = createHost();
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const adminCookie = await adminLogin(baseUrl);

    const created = await fetch(`${baseUrl}/v1/payments/intents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amount: 2500, currency: "GBP", reference: "REFUND-1" }),
    });
    const createdBody = (await created.json()) as { intent: { id: string } };
    const intentId = createdBody.intent.id;

    expect((await fetch(`${baseUrl}/admin/api/payments`)).status).toBe(401);
    const list = await fetch(`${baseUrl}/admin/api/payments?provider=sandbox`, { headers: { cookie: adminCookie } });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { items: Array<{ id: string }>; total: number };
    expect(listBody.total).toBe(1);
    expect(listBody.items[0]?.id).toBe(intentId);

    const overRefund = await fetch(`${baseUrl}/admin/api/payments/${intentId}/refund`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ amount: 99999 }),
    });
    expect(overRefund.status).toBe(400);

    const refund = await fetch(`${baseUrl}/admin/api/payments/${intentId}/refund`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ amount: 1000 }),
    });
    expect(refund.status).toBe(200);
    const refundBody = (await refund.json()) as {
      refund: { refundId: string; status: string };
      intent: { status: string };
    };
    expect(refundBody.refund.status).toBe("refunded");
    expect(refundBody.refund.refundId).toContain("refund");
    expect(refundBody.intent.status).toBe("refunded");
    expect(host.audit?.list({ action: "payments.refund" }).length).toBeGreaterThanOrEqual(1);
    // Host helper is available programmatically too.
    expect((await host.refundPayment(intentId)).status).toBe("refunded");
    await expect(host.refundPayment("missing")).rejects.toThrow(/not found/i);

    const audit = await fetch(`${baseUrl}/admin/api/audit?action=payments.refund`, { headers: { cookie: adminCookie } });
    expect(((await audit.json()) as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(1);
  });

  it("creates session-scoped payment-field intents, derives amounts server-side and enforces ownership", async () => {
    const host = createHost();
    host.auth.addGrant({
      scopeType: "global",
      scopeId: "global",
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    });
    await host.publishForm(checkoutForm({ amountExpression: "quantity * 10" }), { version: "v1" });
    await host.publishForm(checkoutForm({ id: "bad-payment", omitAmount: true }), { version: "v1" });
    const principal = { id: "owner-token-123" };
    const created = await host.service.createSession("checkout", principal);
    const sessionId = created.view.sessionId;
    const applied = await host.service.applyInputs(sessionId, principal, created.view.revision, { quantity: "3" });
    expect(applied.ok).toBe(true);
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const endpoint = `${baseUrl}/v1/sessions/${sessionId}/payment-intents`;
    const headers = { cookie: "crownforms_user=owner-token-123", "content-type": "application/json" };

    const invalidReturn = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ fieldKey: "fee", returnUrl: "javascript:alert(1)" }),
    });
    expect(invalidReturn.status).toBe(400);

    const bodyPayload = {
      fieldKey: "fee",
      returnUrl: "https://forms.example/return?session=1",
      idempotencyKey: "checkout-idem-1",
      // Client-supplied amount/provider/currency are ignored in favour of the server-side field config.
      amount: 1,
      currency: "USD",
      provider: "stripe",
    };
    const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify(bodyPayload) });
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      intent: {
        id: string;
        provider: string;
        amount: number;
        currency: string;
        status: string;
        reference: string;
        description: string;
        clientSecret?: string;
      };
    };
    expect(body.intent).toMatchObject({
      provider: "sandbox",
      amount: 3000,
      currency: "GBP",
      status: "paid",
      description: "Licence fee",
    });
    expect(body.intent.reference).toMatch(/^PAY-/);
    expect(body.intent.clientSecret).toBeUndefined();
    expect(host.payments.getIntent(body.intent.id)).toMatchObject({
      formId: "checkout",
      sessionId,
      fieldKey: "fee",
      amount: 3000,
      currency: "GBP",
      metadata: {
        formId: "checkout",
        sessionId,
        fieldKey: "fee",
      },
    });

    const replay = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify(bodyPayload) });
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as { intent: { id: string }; reused: boolean };
    expect(replayBody).toMatchObject({ reused: true, intent: { id: body.intent.id } });
    expect(host.payments.listIntents().total).toBe(1);

    const status = await fetch(`${baseUrl}/v1/payments/${body.intent.id}`);
    expect(status.status).toBe(200);
    const statusBody = (await status.json()) as { intent: Record<string, unknown> };
    expect(statusBody.intent.status).toBe("paid");
    expect(statusBody.intent.clientSecret).toBeUndefined();

    const otherUser = await fetch(endpoint, {
      method: "POST",
      headers: { cookie: "crownforms_user=other-token-999", "content-type": "application/json" },
      body: JSON.stringify({ fieldKey: "fee" }),
    });
    expect(otherUser.status).toBe(403);
    expect(((await otherUser.json()) as { error: { code: string } }).error.code).toBe("forbidden");

    const anonymous = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fieldKey: "fee" }),
    });
    expect(anonymous.status).toBe(401);

    const missingField = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({}) });
    expect(missingField.status).toBe(400);
    expect(((await missingField.json()) as { error: { code: string } }).error.code).toBe("missing_field_key");

    const notPayment = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ fieldKey: "name" }) });
    expect(notPayment.status).toBe(400);
    expect(((await notPayment.json()) as { error: { code: string } }).error.code).toBe("not_a_payment_field");

    // Invalid payment-field configuration is rejected instead of charging a default amount.
    const badCreated = await host.service.createSession("bad-payment", principal);
    const bad = await fetch(`${baseUrl}/v1/sessions/${badCreated.view.sessionId}/payment-intents`, {
      method: "POST",
      headers,
      body: JSON.stringify({ fieldKey: "fee" }),
    });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe("invalid_payment_config");

    // Submitted sessions cannot start another checkout.
    const paid = await host.service.applyInputs(sessionId, principal, applied.session.revision, {
      fee: "sandbox:paid:30:GBP",
      name: "Ada Lovelace",
    });
    expect(paid.ok).toBe(true);
    const submitted = await host.service.submit(sessionId, principal, paid.session.revision, "idem-checkout-submit");
    expect(submitted.ok).toBe(true);
    const afterSubmit = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ fieldKey: "fee" }) });
    expect(afterSubmit.status).toBe(409);
    expect(((await afterSubmit.json()) as { error: { code: string } }).error.code).toBe("session_submitted");

    const html = await (await fetch(`${baseUrl}/forms/checkout`)).text();
    expect(html).toContain('"payments":{"enabled":true}');
    expect(host.audit?.list({ action: "payment.intent_created" }).length).toBeGreaterThanOrEqual(1);
  });

  it("routes session intents through the field's configured provider and supports embed API cookies", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://stripe.mock/v1/payment_intents");
      expect(init?.method).toBe("POST");
      const sent = new URLSearchParams(String(init?.body));
      expect(sent.get("amount")).toBe("4250");
      expect(sent.get("currency")).toBe("gbp");
      expect(sent.get("return_url")).toBe("https://forms.example/return");
      return new Response(
        JSON.stringify({
          id: "pi_embed_1",
          amount: 4250,
          currency: "gbp",
          status: "requires_action",
          client_secret: "pi_embed_1_secret",
          next_action: { redirect_to_url: { url: "https://stripe.mock/3ds" } },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const host = createHost({
      payments: {
        providers: { stripe: { secret: "sk_test_host", baseUrl: "https://stripe.mock" } },
        fetch: fetchMock as unknown as typeof fetch,
      },
    });
    host.auth.addGrant({
      scopeType: "global",
      scopeId: "global",
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    });
    await host.publishForm(checkoutForm({ id: "stripe-checkout", provider: "stripe", amount: 42.5 }), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;

    const sessionResponse = await fetch(`${baseUrl}/embed/api/v1/forms/stripe-checkout/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(sessionResponse.status).toBe(201);
    const embedCookie = cookiePair(sessionResponse);
    expect(embedCookie.startsWith("crownforms_user_embed=")).toBe(true);
    const sessionId = ((await sessionResponse.json()) as { view: { sessionId: string } }).view.sessionId;

    const created = await fetch(`${baseUrl}/embed/api/v1/sessions/${sessionId}/payment-intents`, {
      method: "POST",
      headers: { cookie: embedCookie, "content-type": "application/json" },
      body: JSON.stringify({ fieldKey: "fee", returnUrl: "https://forms.example/return" }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      intent: { id: string; provider: string; amount: number; currency: string; status: string; redirectUrl: string; clientSecret?: string };
    };
    expect(createdBody.intent).toMatchObject({
      id: "pi_embed_1",
      provider: "stripe",
      amount: 4250,
      currency: "GBP",
      status: "pending",
      redirectUrl: "https://stripe.mock/3ds",
    });
    expect(createdBody.intent.clientSecret).toBeUndefined();
    expect(host.payments.getIntent("pi_embed_1")?.clientSecret).toBe("pi_embed_1_secret");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const status = await fetch(`${baseUrl}/embed/api/v1/payments/pi_embed_1`);
    expect(status.status).toBe(200);
    const statusBody = (await status.json()) as { intent: Record<string, unknown> };
    expect(statusBody.intent).toMatchObject({ status: "pending", provider: "stripe" });
    expect(statusBody.intent.clientSecret).toBeUndefined();

    const embedHtml = await (await fetch(`${baseUrl}/embed/forms/stripe-checkout`)).text();
    expect(embedHtml).toContain('"payments":{"enabled":true}');
  });

  it("queues payment and refund webhook-driven outbox actions with payment expression context", async () => {
    const onAction = vi.fn(async () => undefined);
    const host = createHost({
      onAction,
      outbox: { autoStart: false, batchSize: 10, leaseMs: 1000, maxAttempts: 1, baseDelayMs: 100, maxDelayMs: 1000 },
      payments: { providers: { sandbox: { webhookSecret: "sandbox-webhook-secret" } } },
    });
    host.auth.addGrant({
      scopeType: "global",
      scopeId: "global",
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    });
    const actions: FormAction[] = [
      { id: "receipt", type: "email", title: "Send receipt", trigger: "payment.paid", config: { to: "applicant@example.gov.uk", body: "Receipt" } },
      { id: "failed", type: "email", title: "Payment failed", trigger: "payment.failed" },
      { id: "refunded", type: "email", title: "Refund receipt", trigger: "payment.refunded" },
    ];
    await host.publishForm(
      checkoutForm({ id: "action-pay", amountExpression: "quantity * 10", testMode: false, actions }),
      { version: "v1" },
    );
    const principal = { id: "owner-token-123" };
    const created = await host.service.createSession("action-pay", principal);
    const sessionId = created.view.sessionId;
    const applied = await host.service.applyInputs(sessionId, principal, created.view.revision, { quantity: "3" });
    expect(applied.ok).toBe(true);
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const cookie = "crownforms_user=owner-token-123";
    const createIntent = async (targetSessionId: string, idempotencyKey: string) => {
      const response = await fetch(`${baseUrl}/v1/sessions/${targetSessionId}/payment-intents`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ fieldKey: "fee", idempotencyKey }),
      });
      expect(response.status).toBe(201);
      return ((await response.json()) as { intent: { id: string; reference: string; status: string; amount: number } }).intent;
    };
    const sendSandboxWebhook = async (payload: Record<string, unknown>) => {
      const raw = JSON.stringify(payload);
      const signature = await hmacHex("sandbox-webhook-secret", raw);
      return fetch(`${baseUrl}/v1/payments/webhooks/sandbox`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-crownforms-signature": signature },
        body: raw,
      });
    };

    const intent = await createIntent(sessionId, "action-idem-1");
    expect(intent).toMatchObject({ status: "pending", amount: 3000 });
    expect(host.store.listOutboxEvents!()).toHaveLength(0);

    const paidRaw = {
      id: "evt_paid_1",
      type: "payment.succeeded",
      status: "paid",
      intentId: intent.id,
      reference: intent.reference,
      amount: 3000,
      currency: "GBP",
    };
    const paid = await sendSandboxWebhook(paidRaw);
    expect(paid.status).toBe(200);
    expect(await paid.json()).toMatchObject({ ok: true, duplicate: false, event: { status: "paid", intentId: intent.id } });
    let events = host.store.listOutboxEvents!();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "payment.action",
      sessionId,
      status: "pending",
      data: {
        trigger: "payment.paid",
        action: { id: "receipt", trigger: "payment.paid" },
        payment: {
          id: intent.id,
          provider: "sandbox",
          status: "paid",
          amount: 3000,
          amountMajor: 30,
          currency: "GBP",
          formattedAmount: "GBP 30.00",
          reference: intent.reference,
          formId: "action-pay",
          sessionId,
          fieldKey: "fee",
        },
        event: { id: "evt_paid_1", type: "payment.succeeded", provider: "sandbox", status: "paid" },
      },
    });
    expect((events[0]!.data as { payload: { values: Record<string, unknown> } }).payload.values.quantity).toBe("3");

    // Signed replay and same-status events do not enqueue duplicate actions.
    const replay = await sendSandboxWebhook(paidRaw);
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as { duplicate: boolean }).duplicate).toBe(true);
    const sameStatus = await sendSandboxWebhook({ ...paidRaw, id: "evt_paid_same_status" });
    expect(sameStatus.status).toBe(200);
    expect(host.store.listOutboxEvents!()).toHaveLength(1);

    expect(await host.processOutboxOnce()).toBe(1);
    expect(onAction).toHaveBeenCalledTimes(1);
    const [receiptAction, receiptContext] = onAction.mock.calls[0] as unknown as [
      FormAction,
      {
        payment: Record<string, unknown>;
        event: Record<string, unknown>;
        payload: { values: Record<string, unknown> };
        principal: { id: string };
      },
    ];
    expect(receiptAction).toMatchObject({ id: "receipt", trigger: "payment.paid" });
    expect(receiptContext.payment).toMatchObject({
      id: intent.id,
      provider: "sandbox",
      status: "paid",
      amount: 3000,
      amountMajor: 30,
      formattedAmount: "GBP 30.00",
      reference: intent.reference,
      formId: "action-pay",
      sessionId,
      fieldKey: "fee",
    });
    expect(receiptContext.event).toMatchObject({
      id: "evt_paid_1",
      type: "payment.succeeded",
      provider: "sandbox",
      status: "paid",
    });
    expect(receiptContext.payload.values.quantity).toBe("3");
    expect(receiptContext.principal.id).toBe("owner-token-123");
    expect(host.store.listOutboxEvents!().find((event) => event.type === "payment.action")?.status).toBe("delivered");

    // A failed payment webhook queues the failed action instead of the receipt action.
    const created2 = await host.service.createSession("action-pay", principal);
    const session2 = created2.view.sessionId;
    expect((await host.service.applyInputs(session2, principal, created2.view.revision, { quantity: "1" })).ok).toBe(true);
    const intent2 = await createIntent(session2, "action-idem-2");
    const failed = await sendSandboxWebhook({
      id: "evt_fail_1",
      type: "payment.failed",
      status: "failed",
      intentId: intent2.id,
      reference: intent2.reference,
    });
    expect(failed.status).toBe(200);
    const failedEvents = host.store.listOutboxEvents!().filter((event) => event.type === "payment.action" && event.status === "pending");
    expect(failedEvents).toHaveLength(1);
    expect(failedEvents[0]).toMatchObject({
      sessionId: session2,
      data: {
        trigger: "payment.failed",
        action: { id: "failed", trigger: "payment.failed" },
        payment: { id: intent2.id, status: "failed", amount: 1000, amountMajor: 10 },
      },
    });
    expect(await host.processOutboxOnce()).toBe(1);
    expect(onAction).toHaveBeenCalledTimes(2);
    const failedCall = onAction.mock.calls[1] as unknown as [FormAction, { payment: Record<string, unknown>; event: Record<string, unknown> }];
    expect(failedCall[0]).toMatchObject({ id: "failed", trigger: "payment.failed" });
    expect(failedCall[1].payment).toMatchObject({ id: intent2.id, status: "failed", amount: 1000, amountMajor: 10 });
    expect(failedCall[1].event).toMatchObject({ id: "evt_fail_1", type: "payment.failed", provider: "sandbox", status: "failed" });

    // Refunds queue the refund action once with the refund event details.
    const refund = await host.refundPayment(intent.id, 1000);
    expect(refund.status).toBe("refunded");
    const refundEvents = host.store.listOutboxEvents!().filter((event) => event.type === "payment.action" && event.status === "pending");
    expect(refundEvents).toHaveLength(1);
    expect(refundEvents[0]).toMatchObject({
      sessionId,
      data: {
        trigger: "payment.refunded",
        action: { id: "refunded", trigger: "payment.refunded" },
        payment: { id: intent.id, status: "refunded", amount: 3000, amountMajor: 30 },
        event: { id: refund.refundId, type: "refund", provider: "sandbox", status: "refunded" },
      },
    });
    expect(await host.processOutboxOnce()).toBe(1);
    expect(onAction).toHaveBeenCalledTimes(3);
    const refundCall = onAction.mock.calls[2] as unknown as [FormAction, { payment: Record<string, unknown>; event: Record<string, unknown> }];
    expect(refundCall[0]).toMatchObject({ id: "refunded", trigger: "payment.refunded" });
    expect(refundCall[1].payment).toMatchObject({ id: intent.id, status: "refunded", amountMajor: 30 });
    expect(refundCall[1].event).toMatchObject({ id: refund.refundId, type: "refund", provider: "sandbox", status: "refunded" });

    // Payment-triggered actions are not executed again during normal submission.
    const current = await host.store.getSession(sessionId);
    expect(current).toBeDefined();
    const paidInputs = await host.service.applyInputs(sessionId, principal, current!.revision, {
      fee: "sandbox:paid:30:GBP",
    });
    expect(paidInputs.ok).toBe(true);
    const check = await host.service.navigate(sessionId, principal, paidInputs.session.revision, "next");
    expect(check.ok).toBe(true);
    const submitted = await host.service.submit(sessionId, principal, check.session.revision, "idem-action-submit");
    expect(submitted.ok).toBe(true);
    expect(onAction).toHaveBeenCalledTimes(3);
    expect(host.store.listOutboxEvents!().filter((event) => event.status === "pending")).toHaveLength(0);
    expect(host.audit?.list({ action: "payment.action_queued" }).length).toBe(3);
  });

  it("queues payment actions for immediately paid sandbox intents", async () => {
    const onAction = vi.fn(async () => undefined);
    const host = createHost({
      onAction,
      outbox: { autoStart: false, batchSize: 10, leaseMs: 1000, maxAttempts: 1, baseDelayMs: 100, maxDelayMs: 1000 },
    });
    host.auth.addGrant({
      scopeType: "global",
      scopeId: "global",
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    });
    await host.publishForm(
      checkoutForm({
        id: "instant-pay",
        amount: 25,
        actions: [{ id: "instant-receipt", type: "email", title: "Instant receipt", trigger: "payment.paid" }],
      }),
      { version: "v1" },
    );
    const principal = { id: "owner-token-123" };
    const created = await host.service.createSession("instant-pay", principal);
    const sessionId = created.view.sessionId;
    expect((await host.service.applyInputs(sessionId, principal, created.view.revision, { quantity: "1" })).ok).toBe(true);
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const response = await fetch(`${baseUrl}/v1/sessions/${sessionId}/payment-intents`, {
      method: "POST",
      headers: { cookie: "crownforms_user=owner-token-123", "content-type": "application/json" },
      body: JSON.stringify({ fieldKey: "fee", idempotencyKey: "instant-idem" }),
    });
    expect(response.status).toBe(201);
    const intent = ((await response.json()) as { intent: { id: string; status: string; amount: number } }).intent;
    expect(intent).toMatchObject({ status: "paid", amount: 2500 });
    const pending = host.store.listOutboxEvents!().filter((event) => event.type === "payment.action" && event.status === "pending");
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      sessionId,
      data: {
        trigger: "payment.paid",
        action: { id: "instant-receipt", trigger: "payment.paid" },
        payment: { id: intent.id, status: "paid", amount: 2500, amountMajor: 25 },
        event: { id: `${intent.id}:created`, type: "payment.intent_created", provider: "sandbox", status: "paid" },
      },
    });
    expect(await host.processOutboxOnce()).toBe(1);
    expect(onAction).toHaveBeenCalledTimes(1);
    const [action, context] = onAction.mock.calls[0] as unknown as [
      FormAction,
      { payment: Record<string, unknown>; event: Record<string, unknown>; principal: { id: string } },
    ];
    expect(action).toMatchObject({ id: "instant-receipt", trigger: "payment.paid" });
    expect(context.payment).toMatchObject({ id: intent.id, status: "paid", amount: 2500, amountMajor: 25 });
    expect(context.event).toMatchObject({ type: "payment.intent_created", provider: "sandbox", status: "paid" });
    expect(context.principal.id).toBe("owner-token-123");
  });

  it("can disable payment routes explicitly", async () => {
    const host = createHost({ payments: false });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const response = await fetch(`${baseUrl}/v1/payments/intents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amount: 100 }),
    });
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("payments_disabled");
    const sessionResponse = await fetch(`${baseUrl}/v1/sessions/missing/payment-intents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fieldKey: "fee" }),
    });
    expect(sessionResponse.status).toBe(404);
    expect(((await sessionResponse.json()) as { error: { code: string } }).error.code).toBe("payments_disabled");
    const html = await (await fetch(`${baseUrl}/`)).text();
    expect(html).not.toContain('"payments":{"enabled":true}');
  });
});

describe("submission documents and e-signature evidence", () => {
  it("issues hash evidence and a downloadable PDF for a signed submission with audit entries", async () => {
    const host = createHost();
    await host.publishForm(signableForm(), { version: "v1" });
    const principal = { id: "applicant-1" };
    const created = await host.service.createSession("docs", principal);
    const applied = await host.service.applyInputs(created.view.sessionId, principal, created.view.revision, {
      name: "Ada Lovelace",
      notes: "Application (signed) \\ copy",
      signature: "data:image/png;base64,AAAA",
    });
    expect(applied.ok).toBe(true);
    const submitted = await host.service.submit(created.view.sessionId, principal, applied.session.revision, "idem-docs");
    expect(submitted.ok).toBe(true);
    const sessionId = created.view.sessionId;

    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const adminCookie = await adminLogin(baseUrl);

    const evidenceResponse = await fetch(`${baseUrl}/admin/api/submissions/${sessionId}/evidence`, {
      headers: { cookie: adminCookie },
    });
    expect(evidenceResponse.status).toBe(200);
    const evidenceBody = (await evidenceResponse.json()) as {
      evidence: {
        algorithm: string;
        payloadHash: string;
        confirmationHash: string;
        valuesDigest: string;
        reference: string;
        signatureFields: Array<{ fieldKey: string; label: string; hash: string; algorithm: string }>;
      };
    };
    expect(evidenceBody.evidence.algorithm).toBe("sha256");
    expect(evidenceBody.evidence.payloadHash).toMatch(/^[a-f0-9]{64}$/);
    expect(evidenceBody.evidence.confirmationHash).toMatch(/^[a-f0-9]{64}$/);
    expect(evidenceBody.evidence.valuesDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(evidenceBody.evidence.reference).toBeTruthy();
    expect(evidenceBody.evidence.signatureFields).toHaveLength(1);
    expect(evidenceBody.evidence.signatureFields[0]).toMatchObject({ fieldKey: "signature", label: "Signature", algorithm: "sha256" });
    expect(evidenceBody.evidence.signatureFields[0]?.hash).toMatch(/^[a-f0-9]{64}$/);

    const pdfResponse = await fetch(`${baseUrl}/admin/api/submissions/${sessionId}/pdf`, {
      headers: { cookie: adminCookie },
    });
    expect(pdfResponse.status).toBe(200);
    expect(pdfResponse.headers.get("content-type")).toBe("application/pdf");
    expect(pdfResponse.headers.get("content-disposition")).toMatch(/attachment; filename="crownforms-.*\.pdf"/);
    const bytes = new Uint8Array(await pdfResponse.arrayBuffer());
    const decoded = new TextDecoder().decode(bytes);
    expect(decoded.startsWith("%PDF-1.4")).toBe(true);
    expect(decoded.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(decoded).toContain("Evidence form - submission summary");
    expect(decoded).toContain("Name: Ada Lovelace");
    expect(decoded).toContain("Notes: Application \\(signed\\) \\\\ copy");
    expect(decoded).toContain("Signed \\(SHA-256");
    expect(decoded).toContain(evidenceBody.evidence.payloadHash.slice(0, 16));

    // Without an admin session the evidence/PDF routes are not reachable.
    expect((await fetch(`${baseUrl}/admin/api/submissions/${sessionId}/pdf`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/admin/api/submissions/${sessionId}/evidence`)).status).toBe(401);

    const audit = host.audit?.list({ limit: 20 }) ?? [];
    expect(audit.some((entry) => entry.action === "submissions.evidence")).toBe(true);
    expect(audit.some((entry) => entry.action === "submissions.pdf")).toBe(true);
    const pdfAudit = audit.find((entry) => entry.action === "submissions.pdf");
    expect(pdfAudit?.metadata).toMatchObject({ formId: "docs" });
  });
});
