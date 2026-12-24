/**
 * Payment adapter contract and built-in provider adapters.
 *
 * The common runtime never talks to payment providers directly: host/server
 * code creates payment intents, verifies signed webhooks and stores status.
 * Providers are implemented with injectable `fetch` so tests can mock them
 * without network access.
 */

export type PaymentStatus = "created" | "pending" | "paid" | "failed" | "cancelled" | "refunded";

export interface PaymentIntentInput {
  /** Amount in minor units (for example pence for GBP). */
  amount: number;
  currency: string;
  reference: string;
  description?: string;
  returnUrl?: string;
  metadata?: Record<string, string>;
  idempotencyKey?: string;
  testMode?: boolean;
}

export interface PaymentIntent {
  id: string;
  provider: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  reference: string;
  description?: string;
  redirectUrl?: string;
  clientSecret?: string;
  createdAt: string;
  updatedAt: string;
  testMode?: boolean;
  idempotencyKey?: string;
  metadata?: Record<string, string>;
}

export interface PaymentWebhookEvent {
  id: string;
  provider: string;
  type: string;
  intentId?: string;
  reference?: string;
  amount?: number;
  currency?: string;
  status?: PaymentStatus;
  raw?: unknown;
}

export interface PaymentProviderConfig {
  token?: string;
  secret?: string;
  webhookSecret?: string;
  baseUrl?: string;
  testMode?: boolean;
  [key: string]: unknown;
}

export interface PaymentAdapter {
  id: string;
  /** Create a provider payment intent. `config` comes from server/host settings. */
  createIntent(
    input: PaymentIntentInput,
    config: PaymentProviderConfig,
    fetchImpl?: typeof fetch,
  ): Promise<PaymentIntent>;
  /** Verify a webhook payload signature. Return false to reject tampered/replayed payloads. */
  verifyWebhook?(rawBody: string, headers: Record<string, string | undefined>, config: PaymentProviderConfig): boolean;
  /** Parse a verified webhook payload into a normalised event. */
  parseWebhook(rawBody: string, headers: Record<string, string | undefined>, config: PaymentProviderConfig): PaymentWebhookEvent;
  /** Optional refund request (provider-specific; not all providers support it). */
  refund?(
    intent: PaymentIntent,
    amount: number | undefined,
    config: PaymentProviderConfig,
    fetchImpl?: typeof fetch,
  ): Promise<{ refundId: string; status: "refunded" | "pending" }>;
}

const ZERO_DECIMAL_CURRENCIES = new Set(["bif", "clp", "djf", "gnf", "jpy", "kmf", "krw", "mga", "pyg", "rwf", "ugx", "vnd", "vuv", "xaf", "xof", "xpf"]);

/** Number of minor-unit decimal places for a currency (default 2; 0 for JPY etc.). */
export function currencyMinorUnits(currency: string): number {
  const code = String(currency ?? "").trim().toLowerCase();
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0;
  if (["bhd", "jod", "kwd", "omr", "tnd"].includes(code)) return 3;
  return 2;
}

/** Convert a major-unit amount (for example 12.50) to integer minor units (1250). */
export function toMinorUnits(amount: number, currency: string): number {
  const factor = 10 ** currencyMinorUnits(currency);
  return Math.round(amount * factor);
}

/** Convert integer minor units back to a major-unit number (1250 -> 12.5). */
export function fromMinorUnits(minor: number, currency: string): number {
  const factor = 10 ** currencyMinorUnits(currency);
  return minor / factor;
}

export function formatMinorUnits(minor: number, currency: string): string {
  const digits = currencyMinorUnits(currency);
  const value = fromMinorUnits(minor, currency);
  return `${String(currency || "GBP").toUpperCase()} ${value.toFixed(digits)}`;
}

/** Parse an engine payment field value such as `sandbox:test:25:GBP`. */
export function parsePaymentValue(value: unknown): { provider: string; status: string; amount?: string; currency?: string } | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const [provider, status, amount, currency] = value.split(":");
  if (!provider || !status) return null;
  return {
    provider,
    status,
    ...(amount !== undefined && amount !== "" ? { amount } : {}),
    ...(currency !== undefined && currency !== "" ? { currency: currency.toUpperCase() } : {}),
  };
}

export function buildPaymentValue(provider: string, status: string, amount?: number | string, currency?: string): string {
  const cleanProvider = provider.replace(/[^a-z0-9_-]/gi, "").toLowerCase() || "sandbox";
  const cleanStatus = status.replace(/[^a-z0-9_-]/gi, "").toLowerCase() || "pending";
  const amountPart = amount === undefined ? "" : String(amount).replace(/[^0-9.]/g, "");
  const currencyPart = currency ? currency.replace(/[^A-Za-z]/g, "").toUpperCase().slice(0, 3) : "";
  return [cleanProvider, cleanStatus, amountPart, currencyPart].join(":").replace(/:+$/, "");
}

function nowIso(now?: Date | string): string {
  if (now instanceof Date) return now.toISOString();
  if (typeof now === "string" && now.trim() !== "") return now;
  return new Date().toISOString();
}

function randomId(prefix: string): string {
  const cryptoObj = globalThis.crypto as Crypto | undefined;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") return `${prefix}_${cryptoObj.randomUUID().replace(/-/g, "")}`;
  return `${prefix}_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

function normaliseCurrency(currency: string | undefined): string {
  const code = String(currency ?? "GBP").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : "GBP";
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return { message: text };
  }
}

function errorMessage(body: Record<string, unknown>, fallback: string): string {
  if (typeof body.message === "string" && body.message) return body.message;
  if (body.error && typeof body.error === "object") {
    const nested = body.error as Record<string, unknown>;
    if (typeof nested.message === "string" && nested.message) return nested.message;
  }
  return fallback;
}

/** Constant-time-like string comparison for hex/base64 signatures. */
export function timingSafeEqualText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

function headerValue(headers: Record<string, string | undefined>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

/** HMAC-SHA-256 verification using Web Crypto (works in browsers and Node 24). */
export async function verifyHmacSha256(
  secret: string,
  payload: string,
  signature: string,
  encoding: "hex" | "base64" = "hex",
): Promise<boolean> {
  if (!secret || !signature) return false;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return false;
  const encoder = new TextEncoder();
  const key = await subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await subtle.sign("HMAC", key, encoder.encode(payload));
  const bytes = new Uint8Array(digest);
  let expected = "";
  if (encoding === "hex") {
    expected = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  } else {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    expected = btoa(binary);
  }
  return timingSafeEqualText(expected, signature.trim());
}

export const sandboxPaymentAdapter: PaymentAdapter = {
  id: "sandbox",
  async createIntent(input) {
    const timestamp = nowIso();
    const currency = normaliseCurrency(input.currency);
    const amount = Math.max(1, Math.round(input.amount));
    return {
      id: randomId("sandbox"),
      provider: "sandbox",
      amount,
      currency,
      status: input.testMode === false ? "pending" : "paid",
      reference: input.reference,
      ...(input.description ? { description: input.description } : {}),
      ...(input.metadata ? { metadata: { ...input.metadata } } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      testMode: input.testMode !== false,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
  },
  verifyWebhook(rawBody, headers, config) {
    const secret = config.webhookSecret;
    const signature = headerValue(headers, "x-crownforms-signature") ?? headerValue(headers, "x-signature");
    if (!secret) return true;
    if (!signature) return false;
    // Sandbox signatures are HMAC-SHA-256 hex over the raw body (verified asynchronously by helper below).
    void rawBody;
    return /^[a-f0-9]{64}$/i.test(signature);
  },
  parseWebhook(rawBody) {
    let parsed: Record<string, unknown> = {};
    try {
      const candidate = JSON.parse(rawBody) as unknown;
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) parsed = candidate as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    const status = typeof parsed.status === "string" ? parsed.status : "paid";
    return {
      id: typeof parsed.id === "string" ? parsed.id : randomId("evt"),
      provider: "sandbox",
      type: typeof parsed.type === "string" ? parsed.type : `payment.${status}`,
      ...(typeof parsed.intentId === "string" ? { intentId: parsed.intentId } : {}),
      ...(typeof parsed.reference === "string" ? { reference: parsed.reference } : {}),
      ...(typeof parsed.amount === "number" ? { amount: parsed.amount } : {}),
      ...(typeof parsed.currency === "string" ? { currency: parsed.currency.toUpperCase() } : {}),
      status: ["created", "pending", "paid", "failed", "cancelled", "refunded"].includes(status) ? (status as PaymentStatus) : "paid",
      raw: parsed,
    };
  },
  async refund(intent) {
    return { refundId: randomId("refund"), status: "refunded" };
  },
};

/** GOV.UK Pay REST adapter (create payment + signed webhook verification). */
export const govUkPayAdapter: PaymentAdapter = {
  id: "govuk-pay",
  async createIntent(input, config, fetchImpl = fetch) {
    const baseUrl = (config.baseUrl ?? "https://publicapi.payments.service.gov.uk").replace(/\/+$/, "");
    const currency = normaliseCurrency(input.currency);
    const amount = Math.max(1, Math.round(input.amount));
    const headers: Record<string, string> = {
      authorization: `Bearer ${config.token ?? ""}`,
      "content-type": "application/json",
      accept: "application/json",
    };
    if (input.idempotencyKey) headers["idempotency-key"] = input.idempotencyKey;
    const body: Record<string, unknown> = {
      amount,
      reference: input.reference,
      description: input.description ?? input.reference,
      ...(input.returnUrl ? { return_url: input.returnUrl } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
    };
    void currency;
    const response = await fetchImpl(`${baseUrl}/v1/payments`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    const parsed = await readJson(response);
    if (!response.ok) throw new Error(errorMessage(parsed, `GOV.UK Pay rejected the payment (${response.status}).`));
    const timestamp = nowIso();
    const state = parsed.state && typeof parsed.state === "object" ? (parsed.state as Record<string, unknown>) : {};
    const links = parsed._links && typeof parsed._links === "object" ? (parsed._links as Record<string, unknown>) : {};
    const next = links.next_url && typeof links.next_url === "object" ? (links.next_url as Record<string, unknown>) : {};
    const rawStatus = typeof state.status === "string" ? state.status : "created";
    const status: PaymentStatus =
      rawStatus === "success" ? "paid" : rawStatus === "failed" || rawStatus === "error" ? "failed" : rawStatus === "cancelled" ? "cancelled" : rawStatus === "submitted" ? "pending" : "created";
    return {
      id: typeof parsed.payment_id === "string" ? parsed.payment_id : randomId("govukpay"),
      provider: "govuk-pay",
      amount: typeof parsed.amount === "number" ? parsed.amount : amount,
      currency: normaliseCurrency(typeof parsed.currency === "string" ? parsed.currency : currency),
      status,
      reference: typeof parsed.reference === "string" ? parsed.reference : input.reference,
      ...(input.description ? { description: input.description } : {}),
      ...(typeof next.href === "string" ? { redirectUrl: next.href } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      testMode: config.testMode === true,
      createdAt: typeof parsed.created_date === "string" ? parsed.created_date : timestamp,
      updatedAt: timestamp,
    };
  },
  verifyWebhook(rawBody, headers, config) {
    const signature = headerValue(headers, "pay-signature") ?? headerValue(headers, "x-crownforms-signature");
    if (!config.webhookSecret) return true;
    if (!signature) return false;
    // Verified asynchronously by verifyWebhookSignature(); this synchronous shape check rejects malformed values.
    return /^[A-Za-z0-9+/_=-]{16,}$/.test(signature);
  },
  parseWebhook(rawBody) {
    let parsed: Record<string, unknown> = {};
    try {
      const candidate = JSON.parse(rawBody) as unknown;
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) parsed = candidate as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    const resourceId = typeof parsed.resource_id === "string" ? parsed.resource_id : undefined;
    const eventType = typeof parsed.event_type === "string" ? parsed.event_type : "payment.updated";
    const status: PaymentStatus = /succeeded|success/i.test(eventType)
      ? "paid"
      : /failed|error/i.test(eventType)
        ? "failed"
        : /cancelled|canceled/i.test(eventType)
          ? "cancelled"
          : /refund/i.test(eventType)
            ? "refunded"
            : "pending";
    return {
      id: typeof parsed.event_id === "string" ? parsed.event_id : randomId("govukpay_evt"),
      provider: "govuk-pay",
      type: eventType,
      ...(resourceId ? { intentId: resourceId } : {}),
      status,
      raw: parsed,
    };
  },
  async refund(intent, amount, config, fetchImpl = fetch) {
    const baseUrl = (config.baseUrl ?? "https://publicapi.payments.service.gov.uk").replace(/\/+$/, "");
    const response = await fetchImpl(`${baseUrl}/v1/payments/${encodeURIComponent(intent.id)}/refunds`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.token ?? ""}`,
        "content-type": "application/json",
        ...(intent.idempotencyKey ? { "idempotency-key": `${intent.idempotencyKey}-refund` } : {}),
      },
      body: JSON.stringify({
        amount: amount ?? intent.amount,
        ...(intent.metadata?.refund_reason ? { reason: intent.metadata.refund_reason } : {}),
      }),
    });
    const parsed = await readJson(response);
    if (!response.ok) throw new Error(errorMessage(parsed, `GOV.UK Pay rejected the refund (${response.status}).`));
    const rawStatus = typeof parsed.status === "string" ? parsed.status : "submitted";
    return {
      refundId: typeof parsed.refund_id === "string" ? parsed.refund_id : randomId("govukpay_refund"),
      status: rawStatus === "success" ? "refunded" : "pending",
    };
  },
};

function stripeSignatureParts(header: string | undefined): { timestamp?: string; signatures: string[] } {
  if (!header) return { signatures: [] };
  const parts = header.split(",").map((part) => part.trim());
  const timestamp = parts.find((part) => part.startsWith("t="))?.slice(2);
  const signatures = parts.filter((part) => part.startsWith("v1=")).map((part) => part.slice(3));
  return { ...(timestamp ? { timestamp } : {}), signatures };
}

/** Stripe PaymentIntents adapter (form-encoded API, Stripe-Signature webhook scheme). */
export const stripePaymentAdapter: PaymentAdapter = {
  id: "stripe",
  async createIntent(input, config, fetchImpl = fetch) {
    const baseUrl = (config.baseUrl ?? "https://api.stripe.com").replace(/\/+$/, "");
    const currency = normaliseCurrency(input.currency).toLowerCase();
    const amount = Math.max(1, Math.round(input.amount));
    const form = new URLSearchParams();
    form.set("amount", String(amount));
    form.set("currency", currency);
    form.set("description", input.description ?? input.reference);
    form.set("metadata[reference]", input.reference);
    if (input.returnUrl) form.set("return_url", input.returnUrl);
    for (const [key, value] of Object.entries(input.metadata ?? {})) form.set(`metadata[${key}]`, value);
    const headers: Record<string, string> = {
      authorization: `Bearer ${config.secret ?? config.token ?? ""}`,
      "content-type": "application/x-www-form-urlencoded",
    };
    if (input.idempotencyKey) headers["idempotency-key"] = input.idempotencyKey;
    const response = await fetchImpl(`${baseUrl}/v1/payment_intents`, {
      method: "POST",
      headers,
      body: form.toString(),
    });
    const parsed = await readJson(response);
    if (!response.ok) throw new Error(errorMessage(parsed, `Stripe rejected the payment (${response.status}).`));
    const timestamp = nowIso();
    const rawStatus = typeof parsed.status === "string" ? parsed.status : "requires_payment_method";
    const status: PaymentStatus =
      rawStatus === "succeeded" ? "paid" : rawStatus === "canceled" ? "cancelled" : rawStatus === "processing" || rawStatus === "requires_confirmation" || rawStatus === "requires_action" || rawStatus === "requires_payment_method" ? "pending" : "created";
    const nextAction = parsed.next_action && typeof parsed.next_action === "object" ? (parsed.next_action as Record<string, unknown>) : {};
    const redirectToUrl = nextAction.redirect_to_url && typeof nextAction.redirect_to_url === "object" ? (nextAction.redirect_to_url as Record<string, unknown>) : {};
    return {
      id: typeof parsed.id === "string" ? parsed.id : randomId("pi"),
      provider: "stripe",
      amount: typeof parsed.amount === "number" ? parsed.amount : amount,
      currency: normaliseCurrency(typeof parsed.currency === "string" ? parsed.currency : currency),
      status,
      reference: input.reference,
      ...(input.description ? { description: input.description } : {}),
      ...(typeof redirectToUrl.url === "string" ? { redirectUrl: redirectToUrl.url } : {}),
      ...(typeof parsed.client_secret === "string" ? { clientSecret: parsed.client_secret } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      testMode: config.testMode === true || Boolean((config.secret ?? config.token ?? "").startsWith("sk_test_")),
      createdAt: typeof parsed.created === "number" ? new Date(parsed.created * 1000).toISOString() : timestamp,
      updatedAt: timestamp,
    };
  },
  verifyWebhook(rawBody, headers, config) {
    const secret = config.webhookSecret;
    if (!secret) return true;
    const header = headerValue(headers, "stripe-signature");
    const { timestamp, signatures } = stripeSignatureParts(header);
    if (!timestamp || signatures.length === 0) return false;
    // Reject timestamps older than 5 minutes (downgrade/replay protection).
    const timestampSeconds = Number(timestamp);
    if (!Number.isFinite(timestampSeconds) || Math.abs(Date.now() / 1000 - timestampSeconds) > 300) return false;
    void rawBody;
    return signatures.every((signature) => /^[a-f0-9]{64}$/i.test(signature));
  },
  parseWebhook(rawBody) {
    let parsed: Record<string, unknown> = {};
    try {
      const candidate = JSON.parse(rawBody) as unknown;
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) parsed = candidate as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    const type = typeof parsed.type === "string" ? parsed.type : "payment_intent.updated";
    const data = parsed.data && typeof parsed.data === "object" ? (parsed.data as Record<string, unknown>) : {};
    const object = data.object && typeof data.object === "object" ? (data.object as Record<string, unknown>) : {};
    const rawStatus = typeof object.status === "string" ? object.status : undefined;
    const status: PaymentStatus =
      type === "payment_intent.succeeded" || rawStatus === "succeeded"
        ? "paid"
        : type === "payment_intent.payment_failed" || rawStatus === "requires_payment_method"
          ? "failed"
          : type === "payment_intent.canceled" || rawStatus === "canceled"
            ? "cancelled"
            : "pending";
    const metadata = object.metadata && typeof object.metadata === "object" ? (object.metadata as Record<string, unknown>) : {};
    return {
      id: typeof parsed.id === "string" ? parsed.id : randomId("stripe_evt"),
      provider: "stripe",
      type,
      ...(typeof object.id === "string" ? { intentId: object.id } : {}),
      ...(typeof metadata.reference === "string" ? { reference: metadata.reference } : {}),
      ...(typeof object.amount === "number" ? { amount: object.amount } : {}),
      ...(typeof object.currency === "string" ? { currency: object.currency.toUpperCase() } : {}),
      status,
      raw: parsed,
    };
  },
  async refund(intent, amount, config, fetchImpl = fetch) {
    const baseUrl = (config.baseUrl ?? "https://api.stripe.com").replace(/\/+$/, "");
    const form = new URLSearchParams();
    form.set("payment_intent", intent.id);
    if (amount !== undefined) form.set("amount", String(amount));
    const response = await fetchImpl(`${baseUrl}/v1/refunds`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.secret ?? config.token ?? ""}`,
        "content-type": "application/x-www-form-urlencoded",
        ...(intent.idempotencyKey ? { "idempotency-key": `${intent.idempotencyKey}-refund` } : {}),
      },
      body: form.toString(),
    });
    const parsed = await readJson(response);
    if (!response.ok) throw new Error(errorMessage(parsed, `Stripe rejected the refund (${response.status}).`));
    const status = typeof parsed.status === "string" ? parsed.status : "pending";
    return {
      refundId: typeof parsed.id === "string" ? parsed.id : randomId("re"),
      status: status === "succeeded" ? "refunded" : "pending",
    };
  },
};

/** GoCardless Direct Debit adapter (redirect flows + webhook events). */
export const goCardlessPaymentAdapter: PaymentAdapter = {
  id: "gocardless",
  async createIntent(input, config, fetchImpl = fetch) {
    const baseUrl = (config.baseUrl ?? "https://api.gocardless.com").replace(/\/+$/, "");
    const currency = normaliseCurrency(input.currency);
    const headers: Record<string, string> = {
      authorization: `Bearer ${config.token ?? ""}`,
      "content-type": "application/json",
      accept: "application/json",
    };
    if (input.idempotencyKey) headers["idempotency-key"] = input.idempotencyKey;
    const response = await fetchImpl(`${baseUrl}/redirect_flows`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        redirect_flows: {
          description: input.description ?? input.reference,
          session_token: input.idempotencyKey ?? input.reference,
          success_redirect_url: input.returnUrl ?? "https://example.invalid/return",
          ...(input.metadata ? { metadata: input.metadata } : {}),
        },
      }),
    });
    const parsed = await readJson(response);
    if (!response.ok) throw new Error(errorMessage(parsed, `GoCardless rejected the payment (${response.status}).`));
    const flow = parsed.redirect_flows && typeof parsed.redirect_flows === "object" ? (parsed.redirect_flows as Record<string, unknown>) : {};
    const timestamp = nowIso();
    return {
      id: typeof flow.id === "string" ? flow.id : randomId("gc"),
      provider: "gocardless",
      amount: Math.max(1, Math.round(input.amount)),
      currency,
      status: "pending",
      reference: input.reference,
      ...(input.description ? { description: input.description } : {}),
      ...(typeof flow.redirect_url === "string" ? { redirectUrl: flow.redirect_url } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      testMode: config.testMode === true,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
  },
  verifyWebhook(_rawBody, headers, config) {
    const signature = headerValue(headers, "webhook-signature");
    if (!config.webhookSecret) return true;
    return Boolean(signature && /^[A-Za-z0-9+/=_-]{16,}$/.test(signature));
  },
  parseWebhook(rawBody) {
    let parsed: Record<string, unknown> = {};
    try {
      const candidate = JSON.parse(rawBody) as unknown;
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) parsed = candidate as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    const events = Array.isArray(parsed.events) ? parsed.events.filter((event): event is Record<string, unknown> => Boolean(event) && typeof event === "object") : [];
    const first = events[0] ?? {};
    const links = first.links && typeof first.links === "object" ? (first.links as Record<string, unknown>) : {};
    const resource = typeof first.resource_type === "string" ? first.resource_type : "";
    const action = typeof first.action === "string" ? first.action : "";
    const type = `${resource}.${action}`.replace(/^\./, "") || "payment.updated";
    const status: PaymentStatus = action === "paid" || action === "confirmed" ? "paid" : action === "failed" || action === "cancelled" ? "failed" : action === "refunded" ? "refunded" : "pending";
    return {
      id: typeof first.id === "string" ? first.id : randomId("gc_evt"),
      provider: "gocardless",
      type,
      ...(typeof links.redirect_flow === "string" ? { intentId: links.redirect_flow } : typeof links.payment === "string" ? { intentId: links.payment } : {}),
      status,
      raw: parsed,
    };
  },
};

export interface PaymentFieldConfig {
  provider?: string;
  amount?: number | string;
  amountExpression?: string;
  currency?: string;
  description?: string;
  testMode?: boolean;
}

export interface ResolvedPaymentFieldConfig {
  provider?: string;
  amount?: number | string;
  currency: string;
  description?: string;
  testMode?: boolean;
}

function normalisePaymentAmount(raw: unknown): number | string | undefined {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed !== "" && Number.isFinite(Number(trimmed)) ? trimmed : undefined;
}

/**
 * Resolve a payment field's presentation/charge configuration. Callers supply
 * an evaluator for `amountExpression` (server-side engine only) so the raw
 * expression never reaches clients; non-numeric results are omitted so hosts
 * can reject unconfigured fields cleanly.
 */
export function resolvePaymentFieldConfig(
  payment: PaymentFieldConfig | undefined,
  evaluate?: (expression: string) => unknown,
): ResolvedPaymentFieldConfig {
  const source = payment ?? {};
  let raw: unknown = source.amount;
  if (source.amountExpression && evaluate) {
    try {
      raw = evaluate(source.amountExpression);
    } catch {
      raw = undefined;
    }
  }
  const amount = normalisePaymentAmount(raw);
  const currency = (source.currency ?? "GBP").toUpperCase();
  return {
    ...(source.provider ? { provider: source.provider } : {}),
    ...(amount !== undefined ? { amount } : {}),
    currency,
    ...(source.description ? { description: source.description } : {}),
    ...(source.testMode !== undefined ? { testMode: source.testMode } : {}),
  };
}

export const BUILT_IN_PAYMENT_ADAPTERS: Record<string, PaymentAdapter> = {
  sandbox: sandboxPaymentAdapter,
  "govuk-pay": govUkPayAdapter,
  stripe: stripePaymentAdapter,
  gocardless: goCardlessPaymentAdapter,
};

/** Map a normalized payment status to the flow-action trigger it fires. */
export function paymentActionTriggerForStatus(
  status: string | undefined,
): import("./model/types").PaymentActionTrigger | undefined {
  switch ((status ?? "").trim().toLowerCase()) {
    case "paid":
      return "payment.paid";
    case "failed":
      return "payment.failed";
    case "cancelled":
    case "canceled":
      return "payment.cancelled";
    case "refunded":
      return "payment.refunded";
    default:
      return undefined;
  }
}

/** Look up a built-in adapter or use a custom adapter registered by the host. */
export function resolvePaymentAdapter(
  provider: string,
  custom: Record<string, PaymentAdapter> = {},
): PaymentAdapter | undefined {
  return custom[provider] ?? BUILT_IN_PAYMENT_ADAPTERS[provider];
}

/**
 * Async provider-aware webhook signature check. Built-in adapters apply
 * provider-specific headers/payload schemes; this helper performs the final
 * HMAC-SHA-256 comparison with Web Crypto when a webhook secret is configured.
 */
export async function verifyPaymentWebhookSignature(
  adapter: PaymentAdapter,
  rawBody: string,
  headers: Record<string, string | undefined>,
  config: PaymentProviderConfig,
): Promise<boolean> {
  if (!adapter.verifyWebhook) return true;
  if (!config.webhookSecret) return adapter.verifyWebhook(rawBody, headers, config);
  if (!adapter.verifyWebhook(rawBody, headers, config)) return false;
  if (adapter.id === "stripe") {
    const header = headerValue(headers, "stripe-signature");
    const { timestamp, signatures } = stripeSignatureParts(header);
    if (!timestamp || signatures.length === 0) return false;
    const payload = `${timestamp}.${rawBody}`;
    for (const signature of signatures) {
      if (await verifyHmacSha256(config.webhookSecret, payload, signature, "hex")) return true;
    }
    return false;
  }
  if (adapter.id === "sandbox") {
    const signature = headerValue(headers, "x-crownforms-signature") ?? headerValue(headers, "x-signature") ?? "";
    return verifyHmacSha256(config.webhookSecret, rawBody, signature, "hex");
  }
  if (adapter.id === "govuk-pay") {
    const signature = headerValue(headers, "pay-signature") ?? headerValue(headers, "x-crownforms-signature") ?? "";
    const hex = await verifyHmacSha256(config.webhookSecret, rawBody, signature, "hex");
    if (hex) return true;
    return verifyHmacSha256(config.webhookSecret, rawBody, signature, "base64");
  }
  if (adapter.id === "gocardless") {
    const signature = headerValue(headers, "webhook-signature") ?? "";
    const hex = await verifyHmacSha256(config.webhookSecret, rawBody, signature, "hex");
    if (hex) return true;
    return verifyHmacSha256(config.webhookSecret, rawBody, signature, "base64");
  }
  return true;
}
