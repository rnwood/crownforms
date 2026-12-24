import crypto from "node:crypto";
import type { HostAuditLog } from "./security";
import { assertSafeHttpUrl } from "./resources";

interface MinimalDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

export const EVENT_TYPES = [
  "submission.created",
  "case.created",
  "case.updated",
  "case.assigned",
  "case.escalated",
  "export.run",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export type EventFilter = EventType | "*";

export interface EventSubscription {
  id: string;
  name: string;
  url: string;
  events: EventFilter[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  secretSet: boolean;
  lastSuccessAt?: string;
  lastFailureAt?: string;
}

export interface EventSubscriptionInput {
  name: string;
  url: string;
  events?: EventFilter[];
  secret?: string;
  enabled?: boolean;
}

export interface EventSubscriptionPatch {
  name?: string;
  url?: string;
  events?: EventFilter[];
  secret?: string;
  enabled?: boolean;
}

export interface EventEnvelope {
  id: string;
  type: string;
  occurredAt: string;
  data: Record<string, unknown>;
}

export type EventDeliveryStatus = "pending" | "processing" | "delivered" | "failed";

export interface EventDelivery {
  id: string;
  subscriptionId: string;
  eventId: string;
  eventType: string;
  payload: EventEnvelope;
  status: EventDeliveryStatus;
  attempts: number;
  nextAttemptAt: string;
  lockedAt?: string;
  deliveredAt?: string;
  responseStatus?: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

interface SubscriptionRow {
  id: string;
  name: string;
  url: string;
  secret: string;
  events_json: string;
  enabled: number;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  last_success_at: string | null;
  last_failure_at: string | null;
}

interface DeliveryRow {
  id: string;
  subscription_id: string;
  event_id: string;
  event_type: string;
  payload_json: string;
  status: string;
  attempts: number;
  next_attempt_at: string;
  locked_at: string | null;
  delivered_at: string | null;
  response_status: number | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

function normalizeName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (name.length < 1 || name.length > 120) throw new Error("name must be 1-120 characters.");
  return name;
}

function normalizeUrl(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > 2048) throw new Error("url must be a valid http(s) URL.");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error("url must be a valid http(s) URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("url must use http or https.");
  }
  if (url.username || url.password) throw new Error("url must not include credentials.");
  return url.toString();
}

function normalizeEvents(value: unknown): EventFilter[] {
  if (value === undefined) return ["*"];
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`events must be a non-empty array of: ${EVENT_TYPES.join(", ")} or "*".`);
  }
  const result: EventFilter[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") throw new Error("events must contain strings.");
    const trimmed = entry.trim();
    if (trimmed === "*") {
      result.length = 0;
      result.push("*");
      break;
    }
    if (!(EVENT_TYPES as readonly string[]).includes(trimmed)) {
      throw new Error(`Unknown event "${trimmed}". Supported: ${EVENT_TYPES.join(", ")}.`);
    }
    if (!result.includes(trimmed as EventFilter)) result.push(trimmed as EventFilter);
  }
  if (result.length === 0) throw new Error("events must not be empty.");
  return result;
}

function normalizeSecret(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new Error("secret must be a string.");
  const secret = value.trim();
  if (secret.length < 16 || secret.length > 256) throw new Error("secret must be 16-256 characters.");
  return secret;
}

function generateSecret(): string {
  return `whsec_${crypto.randomBytes(24).toString("hex")}`;
}

function rowToSubscription(row: SubscriptionRow): EventSubscription {
  let events: EventFilter[] = ["*"];
  try {
    const parsed = JSON.parse(row.events_json) as unknown;
    if (Array.isArray(parsed)) events = normalizeEvents(parsed);
  } catch {
    events = ["*"];
  }
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    events,
    enabled: Number(row.enabled) === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.created_by ? { createdBy: row.created_by } : {}),
    secretSet: Boolean(row.secret),
    ...(row.last_success_at ? { lastSuccessAt: row.last_success_at } : {}),
    ...(row.last_failure_at ? { lastFailureAt: row.last_failure_at } : {}),
  };
}

function rowToDelivery(row: DeliveryRow): EventDelivery {
  let payload: EventEnvelope;
  try {
    payload = JSON.parse(row.payload_json) as EventEnvelope;
  } catch {
    payload = { id: row.event_id, type: row.event_type, occurredAt: row.created_at, data: {} };
  }
  return {
    id: row.id,
    subscriptionId: row.subscription_id,
    eventId: row.event_id,
    eventType: row.event_type,
    payload,
    status: row.status as EventDeliveryStatus,
    attempts: Number(row.attempts),
    nextAttemptAt: row.next_attempt_at,
    ...(row.locked_at ? { lockedAt: row.locked_at } : {}),
    ...(row.delivered_at ? { deliveredAt: row.delivered_at } : {}),
    ...(row.response_status !== null ? { responseStatus: Number(row.response_status) } : {}),
    ...(row.last_error ? { lastError: row.last_error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Compute the `X-CrownForms-Signature` value (`sha256=<hex>` over `timestamp.body`). */
export function signWebhookPayload(secret: string, timestamp: string, body: string): string {
  const digest = crypto.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `sha256=${digest}`;
}

export function verifyWebhookSignature(
  secret: string,
  timestamp: string,
  body: string,
  signature: string,
): boolean {
  const expected = signWebhookPayload(secret, timestamp, body);
  const expectedBuffer = Buffer.from(expected, "utf8");
  const providedBuffer = Buffer.from(signature, "utf8");
  if (expectedBuffer.length !== providedBuffer.length) return false;
  return crypto.timingSafeEqual(expectedBuffer, providedBuffer);
}

/**
 * Webhook event subscriptions and durable delivery queue. Works with SQLite
 * and the PostgreSQL sync bridge.
 */
export class EventSubscriptionStore {
  private readonly db: MinimalDb;

  constructor(database: unknown) {
    this.db = database as MinimalDb;
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS event_subscriptions (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          url TEXT NOT NULL,
          secret TEXT NOT NULL,
          events_json TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          created_by TEXT,
          last_success_at TEXT,
          last_failure_at TEXT
        )`,
      )
      .run();
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS event_deliveries (
          id TEXT PRIMARY KEY,
          subscription_id TEXT NOT NULL,
          event_id TEXT NOT NULL,
          event_type TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          attempts INTEGER NOT NULL DEFAULT 0,
          next_attempt_at TEXT NOT NULL,
          locked_at TEXT,
          delivered_at TEXT,
          response_status INTEGER,
          last_error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (subscription_id, event_id)
        )`,
      )
      .run();
    this.db
      .prepare("CREATE INDEX IF NOT EXISTS event_deliveries_due ON event_deliveries (status, next_attempt_at)")
      .run();
  }

  listSubscriptions(): EventSubscription[] {
    return (
      this.db
        .prepare("SELECT * FROM event_subscriptions ORDER BY lower(name), id")
        .all() as unknown as SubscriptionRow[]
    ).map(rowToSubscription);
  }

  getSubscription(id: string): EventSubscription | undefined {
    const row = this.db.prepare("SELECT * FROM event_subscriptions WHERE id = ?").get(id) as
      | SubscriptionRow
      | undefined;
    return row ? rowToSubscription(row) : undefined;
  }

  /** Internal/worker read including the signing secret. Never expose via admin APIs. */
  getSubscriptionWithSecret(id: string): { subscription: EventSubscription; secret: string } | undefined {
    const row = this.db.prepare("SELECT * FROM event_subscriptions WHERE id = ?").get(id) as
      | SubscriptionRow
      | undefined;
    return row ? { subscription: rowToSubscription(row), secret: row.secret } : undefined;
  }

  createSubscription(
    input: EventSubscriptionInput,
    now: string,
    createdBy?: string,
  ): { subscription: EventSubscription; secret: string; generatedSecret: boolean } {
    const name = normalizeName(input.name);
    const url = normalizeUrl(input.url);
    const events = normalizeEvents(input.events);
    const providedSecret = normalizeSecret(input.secret);
    const secret = providedSecret ?? generateSecret();
    const enabled = input.enabled !== false;
    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO event_subscriptions
          (id, name, url, secret, events_json, enabled, created_at, updated_at, created_by, last_success_at, last_failure_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
      )
      .run(id, name, url, secret, JSON.stringify(events), enabled ? 1 : 0, now, now, createdBy ?? null);
    return {
      subscription: this.getSubscription(id)!,
      secret,
      generatedSecret: providedSecret === undefined,
    };
  }

  updateSubscription(id: string, patch: EventSubscriptionPatch, now: string): EventSubscription | undefined {
    const existing = this.getSubscription(id);
    if (!existing) return undefined;
    const name = patch.name !== undefined ? normalizeName(patch.name) : existing.name;
    const url = patch.url !== undefined ? normalizeUrl(patch.url) : existing.url;
    const events = patch.events !== undefined ? normalizeEvents(patch.events) : existing.events;
    const enabled = patch.enabled !== undefined ? patch.enabled !== false : existing.enabled;
    const secret = normalizeSecret(patch.secret);
    if (secret !== undefined) {
      this.db
        .prepare(
          "UPDATE event_subscriptions SET name = ?, url = ?, events_json = ?, enabled = ?, secret = ?, updated_at = ? WHERE id = ?",
        )
        .run(name, url, JSON.stringify(events), enabled ? 1 : 0, secret, now, id);
    } else {
      this.db
        .prepare(
          "UPDATE event_subscriptions SET name = ?, url = ?, events_json = ?, enabled = ?, updated_at = ? WHERE id = ?",
        )
        .run(name, url, JSON.stringify(events), enabled ? 1 : 0, now, id);
    }
    return this.getSubscription(id);
  }

  deleteSubscription(id: string): boolean {
    this.db.prepare("DELETE FROM event_deliveries WHERE subscription_id = ?").run(id);
    const result = this.db.prepare("DELETE FROM event_subscriptions WHERE id = ?").run(id) as { changes?: number };
    return Number(result?.changes ?? 0) > 0;
  }

  /** Queue an event for every enabled subscription matching its filter. */
  publishEvent(
    type: EventType,
    data: Record<string, unknown>,
    now: string,
    eventId: string = crypto.randomUUID(),
  ): { eventId: string; queued: number } {
    if (!(EVENT_TYPES as readonly string[]).includes(type)) {
      throw new Error(`Unknown event type "${type}".`);
    }
    const payload: EventEnvelope = { id: eventId, type, occurredAt: now, data };
    const payloadJson = JSON.stringify(payload);
    const rows = this.db
      .prepare("SELECT * FROM event_subscriptions WHERE enabled = 1")
      .all() as unknown as SubscriptionRow[];
    let queued = 0;
    for (const row of rows) {
      const subscription = rowToSubscription(row);
      if (!subscription.events.includes("*") && !subscription.events.includes(type)) continue;
      const deliveryId = crypto.randomUUID();
      const result = this.db
        .prepare(
          `INSERT INTO event_deliveries
            (id, subscription_id, event_id, event_type, payload_json, status, attempts, next_attempt_at,
             locked_at, delivered_at, response_status, last_error, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, NULL, NULL, NULL, NULL, ?, ?)
           ON CONFLICT (subscription_id, event_id) DO NOTHING`,
        )
        .run(deliveryId, row.id, eventId, type, payloadJson, now, now, now) as { changes?: number };
      queued += Number(result?.changes ?? 0);
    }
    return { eventId, queued };
  }

  listDeliveries(
    options: { subscriptionId?: string; status?: EventDeliveryStatus; limit?: number } = {},
  ): EventDelivery[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.subscriptionId) {
      clauses.push("subscription_id = ?");
      params.push(options.subscriptionId);
    }
    if (options.status) {
      clauses.push("status = ?");
      params.push(options.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 100)));
    const rows = this.db
      .prepare(`SELECT * FROM event_deliveries ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(...params, limit) as unknown as DeliveryRow[];
    return rows.map(rowToDelivery);
  }

  getDelivery(id: string): EventDelivery | undefined {
    const row = this.db.prepare("SELECT * FROM event_deliveries WHERE id = ?").get(id) as DeliveryRow | undefined;
    return row ? rowToDelivery(row) : undefined;
  }

  claimDueDeliveries(options: { limit: number; now: string; leaseMs: number }): EventDelivery[] {
    const limit = Math.max(0, Math.floor(options.limit));
    if (limit === 0) return [];
    const cutoff = new Date(Date.parse(options.now) - Math.max(0, options.leaseMs)).toISOString();
    this.db
      .prepare(
        "UPDATE event_deliveries SET status = 'pending', locked_at = NULL, updated_at = ? WHERE status = 'processing' AND locked_at IS NOT NULL AND locked_at <= ?",
      )
      .run(options.now, cutoff);
    const rows = this.db
      .prepare(
        `SELECT * FROM event_deliveries
         WHERE status = 'pending' AND next_attempt_at <= ?
         ORDER BY next_attempt_at ASC, created_at ASC, id ASC
         LIMIT ?`,
      )
      .all(options.now, limit) as unknown as DeliveryRow[];
    const claim = this.db.prepare(
      "UPDATE event_deliveries SET status = 'processing', locked_at = ?, attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'pending'",
    );
    const claimed: EventDelivery[] = [];
    for (const row of rows) {
      const result = claim.run(options.now, options.now, row.id) as { changes?: number };
      if (Number(result?.changes ?? 0) === 0) continue;
      claimed.push(
        rowToDelivery({
          ...row,
          status: "processing",
          locked_at: options.now,
          attempts: row.attempts + 1,
          updated_at: options.now,
        }),
      );
    }
    return claimed;
  }

  completeDelivery(
    id: string,
    input: { deliveredAt: string; responseStatus?: number },
  ): EventDelivery | undefined {
    this.db
      .prepare(
        "UPDATE event_deliveries SET status = 'delivered', delivered_at = ?, locked_at = NULL, response_status = ?, last_error = NULL, updated_at = ? WHERE id = ?",
      )
      .run(input.deliveredAt, input.responseStatus ?? null, input.deliveredAt, id);
    const delivery = this.getDelivery(id);
    if (delivery) {
      this.db
        .prepare("UPDATE event_subscriptions SET last_success_at = ? WHERE id = ?")
        .run(input.deliveredAt, delivery.subscriptionId);
    }
    return delivery;
  }

  failDelivery(
    id: string,
    input: {
      attempts: number;
      failed: boolean;
      nextAttemptAt?: string;
      responseStatus?: number;
      lastError: string;
      now: string;
    },
  ): EventDelivery | undefined {
    const existing = this.getDelivery(id);
    if (!existing) return undefined;
    if (input.nextAttemptAt !== undefined) {
      this.db
        .prepare(
          `UPDATE event_deliveries SET
             status = ?, locked_at = NULL, response_status = ?, last_error = ?, updated_at = ?, next_attempt_at = ?
           WHERE id = ?`,
        )
        .run(
          input.failed ? "failed" : "pending",
          input.responseStatus ?? null,
          input.lastError.slice(0, 1000),
          input.now,
          input.nextAttemptAt,
          id,
        );
    } else {
      this.db
        .prepare(
          `UPDATE event_deliveries SET
             status = ?, locked_at = NULL, response_status = ?, last_error = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.failed ? "failed" : "pending",
          input.responseStatus ?? null,
          input.lastError.slice(0, 1000),
          input.now,
          id,
        );
    }
    this.db
      .prepare("UPDATE event_subscriptions SET last_failure_at = ? WHERE id = ?")
      .run(input.now, existing.subscriptionId);
    return this.getDelivery(id);
  }

  retryDelivery(id: string, now: string): EventDelivery | undefined {
    const existing = this.getDelivery(id);
    if (!existing) return undefined;
    this.db
      .prepare(
        `UPDATE event_deliveries SET
           status = 'pending', attempts = 0, next_attempt_at = ?, locked_at = NULL, delivered_at = NULL,
           response_status = NULL, last_error = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .run(now, now, id);
    return this.getDelivery(id);
  }

  /**
   * Bulk retry failed ("dead-letter") deliveries. Either pass explicit `ids`
   * or omit them to retry all failed deliveries (optionally scoped to a
   * subscription). Non-failed deliveries are skipped, never reset.
   */
  retryFailedDeliveries(
    options: { ids?: string[]; subscriptionId?: string; now: string },
  ): { retried: number; skipped: number; retriedIds: string[] } {
    const candidates: DeliveryRow[] = [];
    if (options.ids) {
      const seen = new Set<string>();
      for (const rawId of options.ids) {
        const id = typeof rawId === "string" ? rawId.trim() : "";
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const row = this.db.prepare("SELECT * FROM event_deliveries WHERE id = ?").get(id) as
          | DeliveryRow
          | undefined;
        if (!row) continue;
        if (options.subscriptionId && row.subscription_id !== options.subscriptionId) continue;
        candidates.push(row);
      }
    } else {
      const rows = this.db
        .prepare(
          `SELECT * FROM event_deliveries
           WHERE status = 'failed' ${options.subscriptionId ? "AND subscription_id = ?" : ""}
           ORDER BY created_at ASC, id ASC
           LIMIT 500`,
        )
        .all(...(options.subscriptionId ? [options.subscriptionId] : [])) as unknown as DeliveryRow[];
      candidates.push(...rows);
    }
    let retried = 0;
    let skipped = 0;
    const retriedIds: string[] = [];
    const update = this.db.prepare(
      `UPDATE event_deliveries SET
         status = 'pending', attempts = 0, next_attempt_at = ?, locked_at = NULL, delivered_at = NULL,
         response_status = NULL, last_error = NULL, updated_at = ?
       WHERE id = ? AND status = 'failed'`,
    );
    for (const row of candidates) {
      if (row.status !== "failed") {
        skipped += 1;
        continue;
      }
      const result = update.run(options.now, options.now, row.id) as { changes?: number };
      if (Number(result?.changes ?? 0) > 0) {
        retried += 1;
        retriedIds.push(row.id);
      } else {
        skipped += 1;
      }
    }
    return { retried, skipped, retriedIds };
  }

  /** Bulk delete deliveries (defaults to dead-letter `failed` rows only when explicit ids are omitted). */
  deleteDeliveries(
    options: { ids?: string[]; subscriptionId?: string; status?: EventDeliveryStatus } = {},
  ): { deleted: number; deletedIds: string[] } {
    const status = options.status ?? "failed";
    const deletedIds: string[] = [];
    if (options.ids) {
      const seen = new Set<string>();
      const select = this.db.prepare("SELECT * FROM event_deliveries WHERE id = ?");
      const remove = this.db.prepare("DELETE FROM event_deliveries WHERE id = ?");
      for (const rawId of options.ids) {
        const id = typeof rawId === "string" ? rawId.trim() : "";
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const row = select.get(id) as DeliveryRow | undefined;
        if (!row) continue;
        if (options.subscriptionId && row.subscription_id !== options.subscriptionId) continue;
        if (row.status !== status) continue;
        remove.run(id);
        deletedIds.push(id);
      }
    } else {
      const where = options.subscriptionId ? "WHERE status = ? AND subscription_id = ?" : "WHERE status = ?";
      const rows = this.db
        .prepare(`SELECT id FROM event_deliveries ${where} ORDER BY created_at ASC, id ASC LIMIT 500`)
        .all(...(options.subscriptionId ? [status, options.subscriptionId] : [status])) as unknown as Array<{
        id: string;
      }>;
      const remove = this.db.prepare("DELETE FROM event_deliveries WHERE id = ? AND status = ?");
      for (const row of rows) {
        const result = remove.run(row.id, status) as { changes?: number };
        if (Number(result?.changes ?? 0) > 0) deletedIds.push(row.id);
      }
    }
    return { deleted: deletedIds.length, deletedIds };
  }
}

export interface WebhookDeliveryOptions {
  store: EventSubscriptionStore;
  now: () => Date;
  fetchImpl: typeof fetch;
  allowPrivate?: boolean;
  timeoutMs?: number;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  leaseMs?: number;
  batchSize?: number;
  audit?: HostAuditLog | null;
}

/** Claim and deliver due webhook events with HMAC signing, timeout and exponential retry. */
export async function processEventDeliveriesOnce(options: WebhookDeliveryOptions): Promise<number> {
  const nowDate = options.now();
  const nowIso = nowDate.toISOString();
  const timeoutMs = Math.max(500, Math.floor(options.timeoutMs ?? 10_000));
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? 5));
  const baseDelayMs = Math.max(0, Math.floor(options.baseDelayMs ?? 60_000));
  const maxDelayMs = Math.max(baseDelayMs, Math.floor(options.maxDelayMs ?? 60 * 60 * 1000));
  const deliveries = options.store.claimDueDeliveries({
    limit: options.batchSize ?? 20,
    now: nowIso,
    leaseMs: options.leaseMs ?? 30_000,
  });
  let processed = 0;
  for (const delivery of deliveries) {
    const record = options.store.getSubscriptionWithSecret(delivery.subscriptionId);
    if (!record || !record.subscription.enabled) {
      options.store.failDelivery(delivery.id, {
        attempts: delivery.attempts,
        failed: true,
        lastError: record ? "subscription_disabled" : "subscription_deleted",
        now: nowIso,
      });
      processed += 1;
      continue;
    }
    const body = JSON.stringify(delivery.payload);
    const timestamp = String(Math.floor(nowDate.getTime() / 1000));
    const signature = signWebhookPayload(record.secret, timestamp, body);
    let responseStatus: number | undefined;
    let failure: string | undefined;
    try {
      const url = new URL(record.subscription.url);
      await assertSafeHttpUrl(url, options.allowPrivate === true);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      timer.unref?.();
      try {
        const response = await options.fetchImpl(url.toString(), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "user-agent": "CrownForms-Webhook/1.0",
            "x-crownforms-event": delivery.eventType,
            "x-crownforms-event-id": delivery.eventId,
            "x-crownforms-delivery": delivery.id,
            "x-crownforms-timestamp": timestamp,
            "x-crownforms-signature": signature,
          },
          body,
          redirect: "error",
          signal: controller.signal,
        });
        responseStatus = response.status;
        // Drain the body so sockets are released; contents are intentionally ignored.
        await response.text().catch(() => undefined);
        if (response.status >= 200 && response.status < 300) {
          options.store.completeDelivery(delivery.id, {
            deliveredAt: options.now().toISOString(),
            responseStatus: response.status,
          });
          processed += 1;
          continue;
        }
        failure = `Webhook endpoint returned HTTP ${response.status}.`;
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failure =
        error instanceof Error && error.name === "AbortError"
          ? `Webhook request timed out after ${timeoutMs}ms.`
          : message;
    }
    const failed = delivery.attempts >= maxAttempts;
    const retryDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, delivery.attempts - 1));
    const nextAttemptAt = failed ? undefined : new Date(nowDate.getTime() + retryDelay).toISOString();
    const failedDelivery = options.store.failDelivery(delivery.id, {
      attempts: delivery.attempts,
      failed,
      ...(nextAttemptAt ? { nextAttemptAt } : {}),
      ...(responseStatus !== undefined ? { responseStatus } : {}),
      lastError: (failure ?? "Webhook delivery failed.").slice(0, 1000),
      now: options.now().toISOString(),
    });
    options.audit?.append(
      {
        action: "events.delivery.failed",
        target: delivery.subscriptionId,
        status: responseStatus ?? 0,
        metadata: {
          deliveryId: delivery.id,
          eventId: delivery.eventId,
          eventType: delivery.eventType,
          attempts: delivery.attempts,
          final: failed,
          ...(responseStatus !== undefined ? { responseStatus } : {}),
        },
      },
      nowIso,
    );
    void failedDelivery;
    processed += 1;
  }
  return processed;
}
