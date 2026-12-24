import { createHash, randomBytes, randomUUID } from "node:crypto";

interface MinimalDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

export interface ResumeTokenRecord {
  id: string;
  formId: string;
  sessionId: string;
  email: string;
  createdAt: string;
  expiresAt: string;
  usedAt?: string;
  createdBy?: string;
  metadata: Record<string, unknown>;
}

interface ResumeTokenRow {
  id: string;
  token_hash: string;
  form_id: string;
  session_id: string;
  email: string;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  created_by: string | null;
  metadata_json: string;
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * SQLite store for single-use save-and-resume magic link tokens. Only a
 * SHA-256 hash of each token is stored; the plaintext exists only in the link.
 */
export class ResumeTokenStore {
  private readonly db: MinimalDb;

  constructor(database: unknown) {
    this.db = database as MinimalDb;
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS resume_tokens (
          id TEXT PRIMARY KEY,
          token_hash TEXT NOT NULL UNIQUE,
          form_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          email TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          used_at TEXT,
          created_by TEXT,
          metadata_json TEXT NOT NULL DEFAULT '{}'
        )`,
      )
      .run();
    this.db.prepare("CREATE INDEX IF NOT EXISTS resume_tokens_session ON resume_tokens (session_id)").run();
  }

  create(input: {
    formId: string;
    sessionId: string;
    email: string;
    now: Date;
    ttlMs: number;
    createdBy?: string;
    metadata?: Record<string, unknown>;
  }): { record: ResumeTokenRecord; token: string } {
    const token = randomBytes(32).toString("base64url");
    const id = randomUUID();
    const createdAt = input.now.toISOString();
    const expiresAt = new Date(input.now.getTime() + Math.max(1, input.ttlMs)).toISOString();
    const metadata = input.metadata ?? {};
    this.db
      .prepare(
        `INSERT INTO resume_tokens (id, token_hash, form_id, session_id, email, created_at, expires_at, used_at, created_by, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        id,
        hashToken(token),
        input.formId,
        input.sessionId,
        input.email.toLowerCase(),
        createdAt,
        expiresAt,
        input.createdBy ?? null,
        JSON.stringify(metadata),
      );
    return {
      token,
      record: {
        id,
        formId: input.formId,
        sessionId: input.sessionId,
        email: input.email.toLowerCase(),
        createdAt,
        expiresAt,
        ...(input.createdBy ? { createdBy: input.createdBy } : {}),
        metadata,
      },
    };
  }

  /**
   * Validate and consume a token atomically. Returns the record on first use;
   * undefined for unknown, expired, already-used or malformed tokens.
   */
  consume(token: string, now: Date): ResumeTokenRecord | undefined {
    if (typeof token !== "string" || token.length < 20 || token.length > 256) return undefined;
    const tokenHash = hashToken(token);
    const row = this.db
      .prepare("SELECT * FROM resume_tokens WHERE token_hash = ?")
      .get(tokenHash) as ResumeTokenRow | undefined;
    if (!row) return undefined;
    if (row.used_at) return undefined;
    if (row.expires_at <= now.toISOString()) return undefined;
    const usedAt = now.toISOString();
    const result = this.db
      .prepare("UPDATE resume_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL")
      .run(usedAt, row.id) as { changes?: number };
    if (Number(result?.changes ?? 0) !== 1) return undefined;
    return this.rowToRecord(row, usedAt);
  }

  /** Inspect a token without consuming it (for diagnostics/tests). */
  peek(token: string): ResumeTokenRecord | undefined {
    if (typeof token !== "string" || token.length < 20 || token.length > 256) return undefined;
    const row = this.db
      .prepare("SELECT * FROM resume_tokens WHERE token_hash = ?")
      .get(hashToken(token)) as ResumeTokenRow | undefined;
    return row ? this.rowToRecord(row) : undefined;
  }

  listForSession(sessionId: string): ResumeTokenRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM resume_tokens WHERE session_id = ? ORDER BY created_at DESC")
      .all(sessionId) as unknown as ResumeTokenRow[];
    return rows.map((row) => this.rowToRecord(row));
  }

  /** Delete tokens past their expiry or consumed more than `usedRetentionMs` ago. */
  prune(now: Date, usedRetentionMs = 24 * 60 * 60 * 1000): number {
    const usedCutoff = new Date(now.getTime() - usedRetentionMs).toISOString();
    const result = this.db
      .prepare("DELETE FROM resume_tokens WHERE expires_at < ? OR (used_at IS NOT NULL AND used_at < ?)")
      .run(now.toISOString(), usedCutoff) as { changes?: number };
    return Number(result?.changes ?? 0);
  }

  private rowToRecord(row: ResumeTokenRow, usedAtOverride?: string): ResumeTokenRecord {
    let metadata: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(row.metadata_json) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) metadata = parsed as Record<string, unknown>;
    } catch {
      metadata = {};
    }
    const usedAt = usedAtOverride ?? row.used_at ?? undefined;
    return {
      id: row.id,
      formId: row.form_id,
      sessionId: row.session_id,
      email: row.email,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      ...(usedAt ? { usedAt } : {}),
      ...(row.created_by ? { createdBy: row.created_by } : {}),
      metadata,
    };
  }
}
