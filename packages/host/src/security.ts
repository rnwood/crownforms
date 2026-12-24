import { randomUUID } from "node:crypto";
import type { FormUploadOptions } from "@crownforms/server";

interface MinimalDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

export interface HostAuditEntryInput {
  actorId?: string;
  actorEmail?: string;
  action: string;
  method?: string;
  path?: string;
  target?: string;
  status?: number;
  metadata?: Record<string, unknown>;
}

export interface HostAuditEntry {
  id: string;
  at: string;
  actorId?: string;
  actorEmail?: string;
  action: string;
  method?: string;
  path?: string;
  target?: string;
  status?: number;
  metadata: Record<string, unknown>;
}

interface AuditRow {
  id: string;
  at: string;
  actor_id: string | null;
  actor_email: string | null;
  action: string;
  method: string | null;
  path: string | null;
  target: string | null;
  status: number | null;
  metadata_json: string;
}

export interface HostAuditListOptions {
  limit?: number;
  action?: string;
  actorId?: string;
  since?: string;
  until?: string;
}

/** Durable SQLite-backed audit trail for administrative and authentication events. */
export class HostAuditLog {
  private readonly db: MinimalDb;

  constructor(database: unknown) {
    this.db = database as MinimalDb;
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS host_audit_log (
          id TEXT PRIMARY KEY,
          at TEXT NOT NULL,
          actor_id TEXT,
          actor_email TEXT,
          action TEXT NOT NULL,
          method TEXT,
          path TEXT,
          target TEXT,
          status INTEGER,
          metadata_json TEXT NOT NULL DEFAULT '{}'
        )`,
      )
      .run();
    this.db.prepare("CREATE INDEX IF NOT EXISTS host_audit_log_at ON host_audit_log (at DESC)").run();
  }

  append(input: HostAuditEntryInput, at: string = new Date().toISOString()): HostAuditEntry {
    const metadata = input.metadata ?? {};
    const entry: HostAuditEntry = {
      id: randomUUID(),
      at,
      ...(input.actorId ? { actorId: input.actorId } : {}),
      ...(input.actorEmail ? { actorEmail: input.actorEmail } : {}),
      action: input.action,
      ...(input.method ? { method: input.method } : {}),
      ...(input.path ? { path: input.path } : {}),
      ...(input.target ? { target: input.target } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      metadata,
    };
    this.db
      .prepare(
        `INSERT INTO host_audit_log (id, at, actor_id, actor_email, action, method, path, target, status, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.at,
        entry.actorId ?? null,
        entry.actorEmail ?? null,
        entry.action,
        entry.method ?? null,
        entry.path ?? null,
        entry.target ?? null,
        entry.status ?? null,
        JSON.stringify(metadata),
      );
    return entry;
  }

  private auditWhere(options: HostAuditListOptions): { where: string; params: unknown[] } {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.action) {
      clauses.push("action = ?");
      params.push(options.action);
    }
    if (options.actorId) {
      clauses.push("actor_id = ?");
      params.push(options.actorId);
    }
    if (options.since) {
      clauses.push("at >= ?");
      params.push(options.since);
    }
    if (options.until) {
      clauses.push("at <= ?");
      params.push(options.until);
    }
    return { where: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "", params };
  }

  list(options: HostAuditListOptions = {}): HostAuditEntry[] {
    const limit = Math.max(1, Math.min(10_000, Math.floor(options.limit ?? 100)));
    const { where, params } = this.auditWhere(options);
    const rows = this.db
      .prepare(`SELECT * FROM host_audit_log ${where} ORDER BY at DESC, rowid DESC LIMIT ?`)
      .all(...params, limit) as unknown as AuditRow[];
    return rows.map((row) => {
      let metadata: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(row.metadata_json) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          metadata = parsed as Record<string, unknown>;
        }
      } catch {
        metadata = {};
      }
      return {
        id: row.id,
        at: row.at,
        ...(row.actor_id ? { actorId: row.actor_id } : {}),
        ...(row.actor_email ? { actorEmail: row.actor_email } : {}),
        action: row.action,
        ...(row.method ? { method: row.method } : {}),
        ...(row.path ? { path: row.path } : {}),
        ...(row.target ? { target: row.target } : {}),
        ...(row.status !== null ? { status: row.status } : {}),
        metadata,
      };
    });
  }

  count(options: HostAuditListOptions = {}): number {
    const { where, params } = this.auditWhere(options);
    const row = this.db.prepare(`SELECT COUNT(*) AS count FROM host_audit_log ${where}`).get(...params) as {
      count?: number;
    };
    return Number(row?.count ?? 0);
  }

  /** Delete entries older than the cutoff ISO timestamp. */
  prune(olderThan: string): number {
    const result = this.db.prepare("DELETE FROM host_audit_log WHERE at < ?").run(olderThan) as { changes?: number };
    return Number(result?.changes ?? 0);
  }
}

export interface HostRateLimitRule {
  windowMs: number;
  max: number;
}

export interface HostRateLimitOptions {
  enabled?: boolean;
  /** Window size in milliseconds for all buckets (default 60 000). */
  windowMs?: number;
  /** Requests per window per client IP for public `/v1` and `/embed/api` routes (default 600). */
  maxRequests?: number;
  /** Requests per window per client IP for `/admin/api` (default 600). */
  adminMaxRequests?: number;
  /** Requests per window per client IP for `/auth/*` (default 120). */
  authMaxRequests?: number;
  /** Requests per window per client IP for upload POSTs (default 60). */
  uploadMaxRequests?: number;
}

export interface HostSecurityOptions {
  /** Same-origin/CSRF checks on state-changing requests. Default true. */
  csrf?:
    | boolean
    | {
        /** Additional trusted origins (for example an admin SPA on another host). */
        allowedOrigins?: string[];
      };
  /** Built-in per-IP fixed-window rate limiting. Default on with generous limits; false disables. */
  rateLimit?: false | HostRateLimitOptions;
  /** Record administrative/auth actions to the SQLite audit log. Default true. */
  audit?: boolean;
  /** Maximum age of audit entries kept by host maintenance pruning. Default 365 days. */
  auditRetentionMs?: number;
  /** Trust `x-forwarded-for` for client IPs in rate limiting (enable behind a reverse proxy). */
  trustProxy?: boolean;
  /** Upload scanner invoked before accepting file bytes; rejected files are quarantined. */
  uploadScanner?: FormUploadOptions["scanner"];
  /** Upload retention age in milliseconds used by host maintenance pruning. */
  uploadRetentionMs?: number;
  /** Emit baseline browser security headers (nosniff, frame options, referrer policy). Default true. */
  securityHeaders?: boolean;
  /** Client-side CSRF token cookie name (double-submit for the admin/public SPA). Default "crownforms_csrf". */
  csrfCookieName?: string;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  resetAt: number;
}

/** Small fixed-window in-memory limiter suitable for single-process deployments and tests. */
export class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, { resetAt: number; count: number }>();
  private lastPrune = 0;

  check(key: string, rule: HostRateLimitRule, nowMs: number = Date.now()): RateLimitDecision {
    const windowMs = Math.max(1, Math.floor(rule.windowMs));
    const max = Math.max(1, Math.floor(rule.max));
    if (nowMs - this.lastPrune > windowMs) {
      for (const [bucketKey, bucket] of this.buckets) {
        if (bucket.resetAt <= nowMs) this.buckets.delete(bucketKey);
      }
      this.lastPrune = nowMs;
    }
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= nowMs) {
      bucket = { resetAt: nowMs + windowMs, count: 0 };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;
    const allowed = bucket.count <= max;
    return {
      allowed,
      limit: max,
      remaining: Math.max(0, max - bucket.count),
      retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((bucket.resetAt - nowMs) / 1000)),
      resetAt: bucket.resetAt,
    };
  }

  reset(): void {
    this.buckets.clear();
  }
}

export type RateLimitBucket = "admin" | "auth" | "upload" | "api";

/** Inspect a request pathname and method for which rate-limit bucket applies. */
export function rateLimitBucket(method: string, relativePath: string): RateLimitBucket | null {
  const upper = method.toUpperCase();
  const mutating = upper !== "GET" && upper !== "HEAD" && upper !== "OPTIONS";
  if (relativePath === "/admin/api" || relativePath.startsWith("/admin/api/")) return "admin";
  if (relativePath.startsWith("/auth/")) return "auth";
  if (mutating && (relativePath === "/case-status" || relativePath === "/v1/case-status")) return "auth";
  if (relativePath === "/case-status" || relativePath === "/v1/case-status") return null;
  if (mutating && (relativePath === "/v1/uploads" || relativePath === "/uploads")) return "upload";
  if (
    relativePath === "/v1" ||
    relativePath.startsWith("/v1/") ||
    relativePath === "/payments" ||
    relativePath.startsWith("/payments/") ||
    relativePath === "/scim" ||
    relativePath.startsWith("/scim/") ||
    relativePath === "/embed/api" ||
    relativePath.startsWith("/embed/api/") ||
    relativePath.startsWith("/uploads/")
  ) {
    return "api";
  }
  return null;
}

function originOf(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Validate same-origin semantics for state-changing requests that rely on
 * cookies. Browsers send Origin (and Sec-Fetch-Site) for cross-site mutations;
 * non-browser API clients usually omit them and are allowed through so bearer
 * or custom-header integrations keep working.
 */
export function checkRequestOrigin(
  request: {
    method?: string;
    url?: string;
    headers: Record<string, string | string[] | undefined>;
  },
  allowedOrigins: string[] = [],
): { allowed: true } | { allowed: false; reason: string } {
  const method = (request.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return { allowed: true };
  const header = (name: string): string | undefined => {
    const value = request.headers[name];
    return Array.isArray(value) ? value[0] : value;
  };
  const fetchSite = header("sec-fetch-site")?.toLowerCase();
  const origin = originOf(header("origin"));
  const referer = originOf(header("referer"));
  const forwardedHost = header("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || header("host") || "localhost";
  const forwardedProto = header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  let requestOrigin: string | null = null;
  try {
    const parsedUrl = request.url ? new URL(request.url, `http://${host}`) : null;
    const protocol = forwardedProto || parsedUrl?.protocol.replace(":", "") || "http";
    if (parsedUrl) requestOrigin = `${protocol}://${parsedUrl.host}`.toLowerCase();
  } catch {
    requestOrigin = null;
  }
  const trusted = new Set<string>();
  if (requestOrigin) trusted.add(requestOrigin);
  const selfHost = header("host")?.toLowerCase();
  if (selfHost) {
    trusted.add(`http://${selfHost}`);
    trusted.add(`https://${selfHost}`);
  }
  for (const entry of allowedOrigins) {
    const parsed = originOf(entry) ?? (entry.toLowerCase().startsWith("http") ? entry.toLowerCase() : null);
    if (parsed) trusted.add(parsed);
  }
  // Explicit cross-site browser requests are rejected unless the origin is trusted.
  if (fetchSite === "cross-site") {
    if (origin && trusted.has(origin)) return { allowed: true };
    return { allowed: false, reason: "Cross-site request blocked by origin policy." };
  }
  const claimed = origin ?? referer;
  if (claimed && !trusted.has(claimed)) {
    return { allowed: false, reason: "Request origin is not allowed." };
  }
  return { allowed: true };
}

/**
 * Generate a random CSRF token, set it as a readable double-submit cookie and
 * compare subsequent `x-crownforms-csrf` headers against it.
 */
export function createCsrfToken(): string {
  return randomUUID().replace(/-/g, "");
}

export function csrfTokensMatch(cookieToken: string | undefined, headerToken: string | undefined): boolean {
  if (!cookieToken || !headerToken) return false;
  if (cookieToken.length < 16 || cookieToken.length !== headerToken.length) return false;
  let diff = 0;
  for (let index = 0; index < cookieToken.length; index += 1) {
    diff |= cookieToken.charCodeAt(index) ^ headerToken.charCodeAt(index);
  }
  return diff === 0;
}

/** Baseline browser security headers applied to host responses. */
export function baselineSecurityHeaders(isEmbed = false): Record<string, string> {
  return {
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    ...(isEmbed ? {} : { "x-frame-options": "SAMEORIGIN" }),
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
  };
}
