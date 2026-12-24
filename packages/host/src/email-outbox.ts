import crypto from "node:crypto";
import type { ActionConnectorRecord } from "./resources";
import type { HostAuditLog } from "./security";
import { sendSmtpMessage, type SmtpMessage } from "./smtp";

interface MinimalDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

export type EmailOutboxStatus = "pending" | "processing" | "delivered" | "failed";

export interface EmailOutboxInput {
  template: string;
  to: string;
  toName?: string;
  from?: string;
  replyTo?: string;
  subject: string;
  text: string;
  html?: string;
  metadata?: Record<string, unknown>;
  connectorRef?: string;
  dedupeKey?: string;
}

export interface EmailOutboxRecord {
  id: string;
  connectorRef?: string;
  template: string;
  to: string;
  toName?: string;
  from?: string;
  replyTo?: string;
  subject: string;
  text: string;
  html?: string;
  metadata: Record<string, unknown>;
  dedupeKey?: string;
  status: EmailOutboxStatus;
  attempts: number;
  nextAttemptAt: string;
  lockedAt?: string;
  deliveredAt?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

interface EmailOutboxRow {
  id: string;
  connector_ref: string | null;
  template: string;
  to_email: string;
  to_name: string | null;
  from_email: string | null;
  reply_to: string | null;
  subject: string;
  text_body: string;
  html_body: string | null;
  metadata_json: string;
  dedupe_key: string | null;
  status: string;
  attempts: number;
  next_attempt_at: string;
  locked_at: string | null;
  delivered_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

function normalizeAddress(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`${field} must be an email address.`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 320 || /[\r\n<>]/.test(trimmed) || !/^[^@\s]+@[^@\s]+$/.test(trimmed)) {
    throw new Error(`${field} must be a valid email address.`);
  }
  return trimmed;
}

function normalizeLine(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string") throw new Error(`${field} is required.`);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${field} is required.`);
  if (trimmed.length > maxLength) throw new Error(`${field} is too long.`);
  if (/[\r\n]/.test(trimmed)) throw new Error(`${field} must not contain new lines.`);
  return trimmed;
}

function normalizeBody(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${field} is required.`);
  if (value.length > maxLength) throw new Error(`${field} is too long.`);
  return value;
}

function parseMetadata(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Ignore malformed metadata.
  }
  return {};
}

function rowToRecord(row: EmailOutboxRow): EmailOutboxRecord {
  return {
    id: row.id,
    ...(row.connector_ref ? { connectorRef: row.connector_ref } : {}),
    template: row.template,
    to: row.to_email,
    ...(row.to_name ? { toName: row.to_name } : {}),
    ...(row.from_email ? { from: row.from_email } : {}),
    ...(row.reply_to ? { replyTo: row.reply_to } : {}),
    subject: row.subject,
    text: row.text_body,
    ...(row.html_body ? { html: row.html_body } : {}),
    metadata: parseMetadata(row.metadata_json),
    ...(row.dedupe_key ? { dedupeKey: row.dedupe_key } : {}),
    status: row.status as EmailOutboxStatus,
    attempts: Number(row.attempts),
    nextAttemptAt: row.next_attempt_at,
    ...(row.locked_at ? { lockedAt: row.locked_at } : {}),
    ...(row.delivered_at ? { deliveredAt: row.delivered_at } : {}),
    ...(row.last_error ? { lastError: row.last_error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Durable email outbox used for automatic resume links, case notifications and
 * portal messages. Works with SQLite and the PostgreSQL sync bridge.
 */
export class EmailOutboxStore {
  private readonly db: MinimalDb;

  constructor(database: unknown) {
    this.db = database as MinimalDb;
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS email_outbox (
          id TEXT PRIMARY KEY,
          connector_ref TEXT,
          template TEXT NOT NULL,
          to_email TEXT NOT NULL,
          to_name TEXT,
          from_email TEXT,
          reply_to TEXT,
          subject TEXT NOT NULL,
          text_body TEXT NOT NULL,
          html_body TEXT,
          metadata_json TEXT NOT NULL DEFAULT '{}',
          dedupe_key TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          attempts INTEGER NOT NULL DEFAULT 0,
          next_attempt_at TEXT NOT NULL,
          locked_at TEXT,
          delivered_at TEXT,
          last_error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`,
      )
      .run();
    this.db
      .prepare("CREATE INDEX IF NOT EXISTS email_outbox_due ON email_outbox (status, next_attempt_at)")
      .run();
    this.db
      .prepare(
        "CREATE UNIQUE INDEX IF NOT EXISTS email_outbox_dedupe ON email_outbox (dedupe_key) WHERE dedupe_key IS NOT NULL",
      )
      .run();
  }

  enqueue(input: EmailOutboxInput, now: string): EmailOutboxRecord {
    const template = normalizeLine(input.template, "template", 80);
    const to = normalizeAddress(input.to, "to");
    const subject = normalizeLine(input.subject, "subject", 300);
    const text = normalizeBody(input.text, "text", 200_000);
    const html = input.html !== undefined && input.html !== "" ? normalizeBody(input.html, "html", 400_000) : undefined;
    const from = input.from ? normalizeAddress(input.from, "from") : undefined;
    const replyTo = input.replyTo ? normalizeAddress(input.replyTo, "replyTo") : undefined;
    const dedupeKey = input.dedupeKey?.trim() || undefined;
    if (dedupeKey) {
      const existing = this.getByDedupeKey(dedupeKey);
      if (existing) return existing;
    }
    const id = crypto.randomUUID();
    const metadata = input.metadata ?? {};
    try {
      this.db
        .prepare(
          `INSERT INTO email_outbox
            (id, connector_ref, template, to_email, to_name, from_email, reply_to, subject, text_body, html_body,
             metadata_json, dedupe_key, status, attempts, next_attempt_at, locked_at, delivered_at, last_error,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, NULL, NULL, NULL, ?, ?)`,
        )
        .run(
          id,
          input.connectorRef ?? null,
          template,
          to,
          input.toName?.trim() || null,
          from ?? null,
          replyTo ?? null,
          subject,
          text,
          html ?? null,
          JSON.stringify(metadata),
          dedupeKey ?? null,
          now,
          now,
          now,
        );
    } catch (error) {
      if (dedupeKey) {
        const raced = this.getByDedupeKey(dedupeKey);
        if (raced) return raced;
      }
      throw error;
    }
    return this.get(id)!;
  }

  get(id: string): EmailOutboxRecord | undefined {
    const row = this.db.prepare("SELECT * FROM email_outbox WHERE id = ?").get(id) as EmailOutboxRow | undefined;
    return row ? rowToRecord(row) : undefined;
  }

  getByDedupeKey(dedupeKey: string): EmailOutboxRecord | undefined {
    const row = this.db.prepare("SELECT * FROM email_outbox WHERE dedupe_key = ?").get(dedupeKey) as
      | EmailOutboxRow
      | undefined;
    return row ? rowToRecord(row) : undefined;
  }

  list(options: { status?: EmailOutboxStatus; template?: string; limit?: number } = {}): EmailOutboxRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.status) {
      clauses.push("status = ?");
      params.push(options.status);
    }
    if (options.template) {
      clauses.push("template = ?");
      params.push(options.template);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 100)));
    const rows = this.db
      .prepare(`SELECT * FROM email_outbox ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(...params, limit) as unknown as EmailOutboxRow[];
    return rows.map(rowToRecord);
  }

  claimDue(options: { limit: number; now: string; leaseMs: number }): EmailOutboxRecord[] {
    const limit = Math.max(0, Math.floor(options.limit));
    if (limit === 0) return [];
    const cutoff = new Date(Date.parse(options.now) - Math.max(0, options.leaseMs)).toISOString();
    this.db
      .prepare(
        "UPDATE email_outbox SET status = 'pending', locked_at = NULL, updated_at = ? WHERE status = 'processing' AND locked_at IS NOT NULL AND locked_at <= ?",
      )
      .run(options.now, cutoff);
    const rows = this.db
      .prepare(
        `SELECT * FROM email_outbox
         WHERE status = 'pending' AND next_attempt_at <= ?
         ORDER BY next_attempt_at ASC, created_at ASC, id ASC
         LIMIT ?`,
      )
      .all(options.now, limit) as unknown as EmailOutboxRow[];
    const claim = this.db.prepare(
      "UPDATE email_outbox SET status = 'processing', locked_at = ?, attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'pending'",
    );
    const claimed: EmailOutboxRecord[] = [];
    for (const row of rows) {
      const result = claim.run(options.now, options.now, row.id) as { changes?: number };
      if (Number(result?.changes ?? 0) === 0) continue;
      claimed.push(
        rowToRecord({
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

  complete(id: string, deliveredAt: string): EmailOutboxRecord | undefined {
    this.db
      .prepare(
        "UPDATE email_outbox SET status = 'delivered', delivered_at = ?, locked_at = NULL, last_error = NULL, updated_at = ? WHERE id = ?",
      )
      .run(deliveredAt, deliveredAt, id);
    return this.get(id);
  }

  fail(
    id: string,
    input: { failed: boolean; nextAttemptAt?: string; lastError: string; now: string },
  ): EmailOutboxRecord | undefined {
    if (input.nextAttemptAt !== undefined) {
      this.db
        .prepare(
          "UPDATE email_outbox SET status = ?, locked_at = NULL, last_error = ?, updated_at = ?, next_attempt_at = ? WHERE id = ?",
        )
        .run(
          input.failed ? "failed" : "pending",
          input.lastError.slice(0, 1000),
          input.now,
          input.nextAttemptAt,
          id,
        );
    } else {
      this.db
        .prepare("UPDATE email_outbox SET status = ?, locked_at = NULL, last_error = ?, updated_at = ? WHERE id = ?")
        .run(input.failed ? "failed" : "pending", input.lastError.slice(0, 1000), input.now, id);
    }
    return this.get(id);
  }

  retry(id: string, now: string): EmailOutboxRecord | undefined {
    const existing = this.get(id);
    if (!existing) return undefined;
    this.db
      .prepare(
        `UPDATE email_outbox SET
           status = 'pending', attempts = 0, next_attempt_at = ?, locked_at = NULL, delivered_at = NULL,
           last_error = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .run(now, now, id);
    return this.get(id);
  }
}

function resolveEnvReference(value: unknown): string {
  if (typeof value !== "string") return "";
  const match = /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(value.trim());
  if (!match) return value;
  return process.env[match[1]!] ?? "";
}

/** Build an SMTP message from an email action-connector config and an outbox row. */
export function buildSmtpMessageFromConnector(
  connector: ActionConnectorRecord,
  record: EmailOutboxRecord,
): SmtpMessage {
  const config = connector.config;
  if (typeof config.host !== "string" || !config.host.trim()) {
    throw new Error(`Email connector "${connector.name}" has no SMTP host.`);
  }
  const from = record.from ?? (typeof config.from === "string" ? config.from : "");
  if (!from) throw new Error(`Email connector "${connector.name}" has no from address.`);
  return {
    host: config.host,
    port: Number(config.port ?? 25),
    secure: config.secure === true,
    starttls: config.starttls === true,
    username: typeof config.username === "string" && config.username ? config.username : undefined,
    password:
      typeof config.password === "string" && config.password ? resolveEnvReference(config.password) : undefined,
    from,
    to: [record.to],
    replyTo: record.replyTo ?? (typeof config.replyTo === "string" ? config.replyTo : undefined),
    subject: record.subject,
    text: record.text,
    ...(record.html ? { html: record.html } : {}),
    timeoutMs: Number.isFinite(Number(config.timeoutMs)) ? Number(config.timeoutMs) : 10_000,
  };
}

export interface ProcessEmailOutboxOptions {
  outbox: EmailOutboxStore;
  /** Resolve the connector for a queued message (stored ref or configured/default email connector). */
  resolveConnector: (connectorRef?: string) => ActionConnectorRecord | undefined;
  now: () => Date;
  sendMail?: (message: SmtpMessage) => Promise<void>;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  leaseMs?: number;
  batchSize?: number;
  audit?: HostAuditLog | null;
}

/** Claim and send due outbox emails with SMTP delivery, retries and audit. */
export async function processEmailOutboxOnce(options: ProcessEmailOutboxOptions): Promise<number> {
  const nowDate = options.now();
  const nowIso = nowDate.toISOString();
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? 5));
  const baseDelayMs = Math.max(0, Math.floor(options.baseDelayMs ?? 60_000));
  const maxDelayMs = Math.max(baseDelayMs, Math.floor(options.maxDelayMs ?? 60 * 60 * 1000));
  const sendMail = options.sendMail ?? sendSmtpMessage;
  const records = options.outbox.claimDue({
    limit: options.batchSize ?? 20,
    now: nowIso,
    leaseMs: options.leaseMs ?? 30_000,
  });
  let processed = 0;
  for (const record of records) {
    try {
      const connector = options.resolveConnector(record.connectorRef);
      if (!connector) {
        throw new Error(
          record.connectorRef
            ? `Email connector "${record.connectorRef}" is missing or disabled.`
            : "No enabled email connector is configured.",
        );
      }
      if (connector.type !== "email") {
        throw new Error(`Connector "${connector.id}" is not an email connector.`);
      }
      await sendMail(buildSmtpMessageFromConnector(connector, record));
      options.outbox.complete(record.id, options.now().toISOString());
      processed += 1;
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
      const failed = record.attempts >= maxAttempts;
      const retryDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, record.attempts - 1));
      const nextAttemptAt = failed ? undefined : new Date(nowDate.getTime() + retryDelay).toISOString();
      options.outbox.fail(record.id, {
        failed,
        ...(nextAttemptAt ? { nextAttemptAt } : {}),
        lastError: message,
        now: options.now().toISOString(),
      });
      options.audit?.append(
        {
          action: "email.delivery.failed",
          target: record.id,
          status: 0,
          metadata: {
            template: record.template,
            attempts: record.attempts,
            final: failed,
            connectorRef: record.connectorRef ?? null,
          },
        },
        nowIso,
      );
      processed += 1;
    }
  }
  return processed;
}
