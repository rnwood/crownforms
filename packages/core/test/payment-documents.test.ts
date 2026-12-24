import { describe, expect, it, vi } from "vitest";
import {
  buildPaymentValue,
  buildSubmissionPdf,
  currencyMinorUnits,
  formatMinorUnits,
  fromMinorUnits,
  goCardlessPaymentAdapter,
  govUkPayAdapter,
  parsePaymentValue,
  paymentActionTriggerForStatus,
  renderPdfDocument,
  sandboxPaymentAdapter,
  stripePaymentAdapter,
  toMinorUnits,
  verifyHmacSha256,
  verifyPaymentWebhookSignature,
} from "../src";

async function hmac(secret: string, payload: string, encoding: "hex" | "base64" = "hex"): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)));
  if (encoding === "hex") return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return Buffer.from(digest).toString("base64");
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("payment foundations", () => {
  it("normalises currencies, minor units, field values and sandbox intents", async () => {
    expect(currencyMinorUnits("GBP")).toBe(2);
    expect(currencyMinorUnits("jpy")).toBe(0);
    expect(currencyMinorUnits("BHD")).toBe(3);
    expect(toMinorUnits(12.5, "GBP")).toBe(1250);
    expect(toMinorUnits(100, "JPY")).toBe(100);
    expect(fromMinorUnits(1250, "GBP")).toBe(12.5);
    expect(formatMinorUnits(1250, "GBP")).toBe("GBP 12.50");
    expect(formatMinorUnits(500, "JPY")).toBe("JPY 500");

    expect(parsePaymentValue("sandbox:test:25:gbp")).toEqual({ provider: "sandbox", status: "test", amount: "25", currency: "GBP" });
    expect(parsePaymentValue("not-a-payment")).toBeNull();
    expect(paymentActionTriggerForStatus("paid")).toBe("payment.paid");
    expect(paymentActionTriggerForStatus("failed")).toBe("payment.failed");
    expect(paymentActionTriggerForStatus("cancelled")).toBe("payment.cancelled");
    expect(paymentActionTriggerForStatus("canceled")).toBe("payment.cancelled");
    expect(paymentActionTriggerForStatus("refunded")).toBe("payment.refunded");
    expect(paymentActionTriggerForStatus("pending")).toBeUndefined();
    expect(buildPaymentValue("GOV.UK Pay", "paid", 25, "gbp")).toBe("govukpay:paid:25:GBP");
    expect(parsePaymentValue(buildPaymentValue("sandbox", "paid", 12.5, "GBP"))?.amount).toBe("12.5");

    const intent = await sandboxPaymentAdapter.createIntent(
      { amount: 2500, currency: "gbp", reference: "REF-1", description: "Fee", idempotencyKey: "idem-1" },
      {},
    );
    expect(intent).toMatchObject({
      provider: "sandbox",
      amount: 2500,
      currency: "GBP",
      status: "paid",
      reference: "REF-1",
      idempotencyKey: "idem-1",
      testMode: true,
    });
    expect(intent.id).toMatch(/^sandbox_/);
    const pending = await sandboxPaymentAdapter.createIntent({ amount: 100, currency: "GBP", reference: "R", testMode: false }, {});
    expect(pending.status).toBe("pending");
    expect((await sandboxPaymentAdapter.refund?.(intent, undefined, {}))?.status).toBe("refunded");
  });

  it("creates GOV.UK Pay payments and verifies signed webhooks (hex/base64, tamper rejection)", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://pay.example/v1/payments");
      expect(init?.method).toBe("POST");
      const headers = init?.headers as Record<string, string>;
      expect(headers.authorization).toBe("Bearer test-token");
      expect(headers["idempotency-key"]).toBe("idem-govuk");
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body).toMatchObject({ amount: 1550, reference: "PAY-1", description: "Licence fee" });
      expect(body.return_url).toBe("https://forms.example/return");
      return jsonResponse({
        payment_id: "pay_abc123",
        amount: 1550,
        currency: "GBP",
        reference: "PAY-1",
        created_date: "2026-12-24T09:00:00.000Z",
        state: { status: "created" },
        _links: { next_url: { href: "https://pay.example/redirect/pay_abc123" } },
      });
    });
    const intent = await govUkPayAdapter.createIntent(
      {
        amount: 1550,
        currency: "GBP",
        reference: "PAY-1",
        description: "Licence fee",
        returnUrl: "https://forms.example/return",
        idempotencyKey: "idem-govuk",
      },
      { token: "test-token", baseUrl: "https://pay.example/" },
      fetchMock as unknown as typeof fetch,
    );
    expect(intent).toMatchObject({
      id: "pay_abc123",
      provider: "govuk-pay",
      amount: 1550,
      currency: "GBP",
      status: "created",
      redirectUrl: "https://pay.example/redirect/pay_abc123",
      createdAt: "2026-12-24T09:00:00.000Z",
    });

    const failing = vi.fn(async () => jsonResponse({ message: "Invalid token" }, 401));
    await expect(
      govUkPayAdapter.createIntent({ amount: 100, currency: "GBP", reference: "X" }, { token: "bad" }, failing as unknown as typeof fetch),
    ).rejects.toThrow("Invalid token");

    const raw = JSON.stringify({ event_id: "evt-1", event_type: "card_payment_succeeded", resource_id: "pay_abc123" });
    const secret = "whsec_govuk";
    for (const encoding of ["hex", "base64"] as const) {
      const signature = await hmac(secret, raw, encoding);
      expect(
        await verifyPaymentWebhookSignature(
          govUkPayAdapter,
          raw,
          { "pay-signature": signature },
          { webhookSecret: secret },
        ),
      ).toBe(true);
    }
    expect(
      await verifyPaymentWebhookSignature(
        govUkPayAdapter,
        `${raw} tampered`,
        { "pay-signature": await hmac(secret, raw) },
        { webhookSecret: secret },
      ),
    ).toBe(false);
    expect(await verifyHmacSha256(secret, raw, "short", "hex")).toBe(false);

    const event = govUkPayAdapter.parseWebhook(raw, {}, {});
    expect(event).toMatchObject({ id: "evt-1", type: "card_payment_succeeded", intentId: "pay_abc123", status: "paid" });
  });

  it("creates Stripe PaymentIntents, checks Stripe-Signature timestamps and parses events", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://stripe.example/v1/payment_intents");
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer sk_test_123");
      const form = new URLSearchParams(String(init?.body));
      expect(form.get("amount")).toBe("4200");
      expect(form.get("currency")).toBe("gbp");
      expect(form.get("metadata[reference]")).toBe("STRIPE-1");
      expect(form.get("metadata[caseId]")).toBe("CASE-9");
      return jsonResponse({
        id: "pi_123",
        amount: 4200,
        currency: "gbp",
        status: "requires_action",
        client_secret: "pi_123_secret_x",
        next_action: { redirect_to_url: { url: "https://stripe.example/3ds" } },
      });
    });
    const intent = await stripePaymentAdapter.createIntent(
      {
        amount: 4200,
        currency: "GBP",
        reference: "STRIPE-1",
        description: "Application fee",
        metadata: { caseId: "CASE-9" },
        idempotencyKey: "idem-stripe",
      },
      { secret: "sk_test_123", baseUrl: "https://stripe.example" },
      fetchMock as unknown as typeof fetch,
    );
    expect(intent).toMatchObject({
      id: "pi_123",
      provider: "stripe",
      amount: 4200,
      currency: "GBP",
      status: "pending",
      clientSecret: "pi_123_secret_x",
      redirectUrl: "https://stripe.example/3ds",
      testMode: true,
    });

    const raw = JSON.stringify({
      id: "evt_stripe_1",
      type: "payment_intent.succeeded",
      data: { object: { id: "pi_123", amount: 4200, currency: "gbp", status: "succeeded", metadata: { reference: "STRIPE-1" } } },
    });
    const secret = "whsec_stripe";
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = await hmac(secret, `${timestamp}.${raw}`);
    expect(
      await verifyPaymentWebhookSignature(
        stripePaymentAdapter,
        raw,
        { "stripe-signature": `t=${timestamp},v1=${signature}` },
        { webhookSecret: secret },
      ),
    ).toBe(true);
    expect(
      await verifyPaymentWebhookSignature(
        stripePaymentAdapter,
        raw,
        { "stripe-signature": `t=${timestamp - 3600},v1=${signature}` },
        { webhookSecret: secret },
      ),
    ).toBe(false);
    expect(stripePaymentAdapter.verifyWebhook?.(raw, { "stripe-signature": "t=abc,v1=short" }, { webhookSecret: secret })).toBe(false);
    const event = stripePaymentAdapter.parseWebhook(raw, {}, {});
    expect(event).toMatchObject({
      id: "evt_stripe_1",
      type: "payment_intent.succeeded",
      intentId: "pi_123",
      reference: "STRIPE-1",
      amount: 4200,
      currency: "GBP",
      status: "paid",
    });
  });

  it("creates GoCardless redirect flows and parses webhook events", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://gc.example/redirect_flows");
      const body = JSON.parse(String(init?.body)) as { redirect_flows: Record<string, unknown> };
      expect(body.redirect_flows).toMatchObject({
        description: "Direct debit",
        session_token: "idem-gc",
        success_redirect_url: "https://forms.example/done",
      });
      return jsonResponse({ redirect_flows: { id: "RE123", redirect_url: "https://gc.example/flow/RE123" } });
    });
    const intent = await goCardlessPaymentAdapter.createIntent(
      {
        amount: 990,
        currency: "GBP",
        reference: "GC-1",
        description: "Direct debit",
        returnUrl: "https://forms.example/done",
        idempotencyKey: "idem-gc",
      },
      { token: "gc-token", baseUrl: "https://gc.example" },
      fetchMock as unknown as typeof fetch,
    );
    expect(intent).toMatchObject({ id: "RE123", provider: "gocardless", status: "pending", redirectUrl: "https://gc.example/flow/RE123" });

    const raw = JSON.stringify({ events: [{ id: "EV1", resource_type: "payments", action: "paid", links: { payment: "PM1", redirect_flow: "RE123" } }] });
    const secret = "whsec_gc";
    const hex = await hmac(secret, raw);
    expect(await verifyPaymentWebhookSignature(goCardlessPaymentAdapter, raw, { "webhook-signature": hex }, { webhookSecret: secret })).toBe(true);
    expect(goCardlessPaymentAdapter.parseWebhook(raw, {}, {})).toMatchObject({
      id: "EV1",
      provider: "gocardless",
      type: "payments.paid",
      intentId: "RE123",
      status: "paid",
    });
  });
});

describe("PDF and document generation", () => {
  it("generates valid PDF bytes, escapes text, wraps lines and paginates long documents", () => {
    const result = buildSubmissionPdf({
      title: "Application summary",
      formTitle: "Bin permit (test) \\ service",
      reference: "REF/2026 (A)",
      submittedAt: "2026-12-24T10:00:00.000Z",
      rows: [
        { label: "Name", value: "Ada Lovelace \u2014 applicant" },
        { label: "Notes", value: "Line one\nLine two with \u00a325 fee" },
      ],
      footer: "CrownForms evidence copy",
    });
    expect(result.filename).toBe("crownforms-REF-2026-A.pdf");
    const decoded = new TextDecoder().decode(result.bytes);
    expect(decoded.startsWith("%PDF-1.4")).toBe(true);
    expect(decoded.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(decoded).toContain("/Type /Catalog");
    expect(decoded).toContain("/Type /Page");
    expect(decoded).toContain("Helvetica-Bold");
    expect(decoded).toContain("Application summary");
    expect(decoded).toContain("Ada Lovelace - applicant");
    expect(decoded).toContain("GBP 25 fee");
    expect(decoded).toContain("Bin permit \\(test\\) \\\\ service");
    expect(decoded).toContain("xref");
    expect(result.pageCount).toBe(1);
    expect(result.text).toContain("Reference: REF/2026 (A)");
    expect(result.text).toContain("Name: Ada Lovelace");

    const long = renderPdfDocument({
      title: "Long document",
      lines: Array.from({ length: 130 }, (_, index) => `Line ${index + 1}: ${"x".repeat(80)}`),
      footer: "End",
    });
    expect(long.pageCount).toBeGreaterThanOrEqual(3);
    expect(new TextDecoder().decode(long.bytes)).toContain("/Count ");
    expect(renderPdfDocument({ title: "Empty", lines: [] }).pageCount).toBe(1);
  });
});
