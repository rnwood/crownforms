import type { PaymentIntent, PaymentStatus, PaymentWebhookEvent } from "@crownforms/core";

interface MinimalDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

export interface StoredPaymentIntent extends PaymentIntent {
  formId?: string;
  sessionId?: string;
  fieldKey?: string;
}

export interface PaymentEventRecord {
  id: number;
  provider: string;
  eventId: string;
  type: string;
  intentId?: string;
  payload: unknown;
  signatureValid: boolean;
  receivedAt: string;
}

interface IntentRow {
  id: string;
  provider: string;
  amount: number;
  currency: string;
  status: string;
  reference: string;
  description: string | null;
  form_id: string | null;
  session_id: string | null;
  field_key: string | null;
  redirect_url: string | null;
  client_secret: string | null;
  test_mode: number | null;
  idempotency_key: string | null;
  metadata_json: string;
  created_at: string;
  updated_at: string;
}

interface EventRow {
  id: number;
  provider: string;
  event_id: string;
  type: string;
  intent_id: string | null;
  payload_json: string;
  signature_valid: number;
  received_at: string;
}

function parseMetadata(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const output: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "string") output[key] = value;
      }
      return output;
    }
  } catch {
    // Ignore malformed metadata.
  }
  return {};
}

function rowToIntent(row: IntentRow): StoredPaymentIntent {
  return {
    id: row.id,
    provider: row.provider,
    amount: row.amount,
    currency: row.currency,
    status: row.status as PaymentStatus,
    reference: row.reference,
    ...(row.description ? { description: row.description } : {}),
    ...(row.form_id ? { formId: row.form_id } : {}),
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    ...(row.field_key ? { fieldKey: row.field_key } : {}),
    ...(row.redirect_url ? { redirectUrl: row.redirect_url } : {}),
    ...(row.client_secret ? { clientSecret: row.client_secret } : {}),
    ...(row.test_mode !== null ? { testMode: Boolean(row.test_mode) } : {}),
    ...(row.idempotency_key ? { idempotencyKey: row.idempotency_key } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    metadata: parseMetadata(row.metadata_json),
  };
}

function rowToEvent(row: EventRow): PaymentEventRecord {
  let payload: unknown = null;
  try {
    payload = JSON.parse(row.payload_json) as unknown;
  } catch {
    payload = row.payload_json;
  }
  return {
    id: row.id,
    provider: row.provider,
    eventId: row.event_id,
    type: row.type,
    ...(row.intent_id ? { intentId: row.intent_id } : {}),
    payload,
    signatureValid: Boolean(row.signature_valid),
    receivedAt: row.received_at,
  };
}

/** SQLite-backed payment intents and webhook event ledger. */
export class PaymentStore {
  private readonly db: MinimalDb;

  constructor(database: unknown) {
    this.db = database as MinimalDb;
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS payment_intents (
          id TEXT PRIMARY KEY,
          provider TEXT NOT NULL,
          amount INTEGER NOT NULL,
          currency TEXT NOT NULL,
          status TEXT NOT NULL,
          reference TEXT NOT NULL,
          description TEXT,
          form_id TEXT,
          session_id TEXT,
          field_key TEXT,
          redirect_url TEXT,
          client_secret TEXT,
          test_mode INTEGER,
          idempotency_key TEXT,
          metadata_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`,
      )
      .run();
    this.db
      .prepare(
        `CREATE UNIQUE INDEX IF NOT EXISTS payment_intents_idempotency
         ON payment_intents (provider, idempotency_key)
         WHERE idempotency_key IS NOT NULL`,
      )
      .run();
    this.db.prepare("CREATE INDEX IF NOT EXISTS payment_intents_reference ON payment_intents (reference)").run();
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS payment_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          provider TEXT NOT NULL,
          event_id TEXT NOT NULL,
          type TEXT NOT NULL,
          intent_id TEXT,
          payload_json TEXT NOT NULL,
          signature_valid INTEGER NOT NULL DEFAULT 1,
          received_at TEXT NOT NULL,
          UNIQUE (provider, event_id)
        )`,
      )
      .run();
  }

  findByIdempotency(provider: string, idempotencyKey: string): StoredPaymentIntent | undefined {
    const row = this.db
      .prepare("SELECT * FROM payment_intents WHERE provider = ? AND idempotency_key = ?")
      .get(provider, idempotencyKey) as IntentRow | undefined;
    return row ? rowToIntent(row) : undefined;
  }

  saveIntent(intent: StoredPaymentIntent): StoredPaymentIntent {
    this.db
      .prepare(
        `INSERT INTO payment_intents (id, provider, amount, currency, status, reference, description, form_id, session_id, field_key, redirect_url, client_secret, test_mode, idempotency_key, metadata_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        intent.id,
        intent.provider,
        intent.amount,
        intent.currency,
        intent.status,
        intent.reference,
        intent.description ?? null,
        intent.formId ?? null,
        intent.sessionId ?? null,
        intent.fieldKey ?? null,
        intent.redirectUrl ?? null,
        intent.clientSecret ?? null,
        intent.testMode === undefined ? null : intent.testMode ? 1 : 0,
        intent.idempotencyKey ?? null,
        JSON.stringify(intent.metadata ?? {}),
        intent.createdAt,
        intent.updatedAt,
      );
    return this.getIntent(intent.id)!;
  }

  getIntent(id: string): StoredPaymentIntent | undefined {
    const row = this.db.prepare("SELECT * FROM payment_intents WHERE id = ?").get(id) as IntentRow | undefined;
    return row ? rowToIntent(row) : undefined;
  }

  findByIdentity(provider: string, intentId?: string, reference?: string): StoredPaymentIntent | undefined {
    if (intentId) {
      const byProviderId = this.db
        .prepare("SELECT * FROM payment_intents WHERE provider = ? AND id = ?")
        .get(provider, intentId) as IntentRow | undefined;
      if (byProviderId) return rowToIntent(byProviderId);
    }
    if (reference) {
      const row = this.db
        .prepare("SELECT * FROM payment_intents WHERE provider = ? AND reference = ? ORDER BY created_at DESC LIMIT 1")
        .get(provider, reference) as IntentRow | undefined;
      if (row) return rowToIntent(row);
    }
    return undefined;
  }

  updateStatus(id: string, status: PaymentStatus, updatedAt: string): StoredPaymentIntent | undefined {
    this.db.prepare("UPDATE payment_intents SET status = ?, updated_at = ? WHERE id = ?").run(status, updatedAt, id);
    return this.getIntent(id);
  }

  listIntents(options: { limit?: number; provider?: string; status?: string; reference?: string } = {}): { items: StoredPaymentIntent[]; total: number } {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.provider) {
      clauses.push("provider = ?");
      params.push(options.provider);
    }
    if (options.status) {
      clauses.push("status = ?");
      params.push(options.status);
    }
    if (options.reference) {
      clauses.push("reference = ?");
      params.push(options.reference);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 50)));
    const totalRow = this.db.prepare(`SELECT COUNT(*) AS count FROM payment_intents ${where}`).get(...params) as { count: number };
    const rows = this.db
      .prepare(`SELECT * FROM payment_intents ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(...params, limit) as unknown as IntentRow[];
    return { items: rows.map(rowToIntent), total: Number(totalRow.count) };
  }

  /** Record a webhook event. Returns false when `(provider, eventId)` was already processed (replay). */
  recordEvent(provider: string, event: PaymentWebhookEvent, rawPayload: unknown, receivedAt: string, signatureValid = true): boolean {
    try {
      this.db
        .prepare(
          `INSERT INTO payment_events (provider, event_id, type, intent_id, payload_json, signature_valid, received_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          provider,
          event.id,
          event.type,
          event.intentId ?? null,
          JSON.stringify(rawPayload ?? event.raw ?? null),
          signatureValid ? 1 : 0,
          receivedAt,
        );
      return true;
    } catch {
      // Unique constraint (or storage failure) means the event was already accepted.
      return false;
    }
  }

  listEvents(options: { limit?: number; provider?: string; intentId?: string } = {}): PaymentEventRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.provider) {
      clauses.push("provider = ?");
      params.push(options.provider);
    }
    if (options.intentId) {
      clauses.push("intent_id = ?");
      params.push(options.intentId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 100)));
    const rows = this.db
      .prepare(`SELECT * FROM payment_events ${where} ORDER BY received_at DESC, id DESC LIMIT ?`)
      .all(...params, limit) as unknown as EventRow[];
    return rows.map(rowToEvent);
  }
}
