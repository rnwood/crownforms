import crypto from "node:crypto";
import type { AdminRoleInfo, AdminUser } from "./admin-types";

/** Roles available to the fake development login. Admin is the first role. */
export const ADMIN_ROLES: readonly AdminRoleInfo[] = [
  {
    id: "admin",
    label: "Administrator",
    description: "Manage forms, versions, submissions, outbox, sessions and maintenance.",
  },
];

export interface FakeAdminSessionRecord {
  token: string;
  user: AdminUser;
  createdAt: number;
  expiresAt: number;
}

export interface FakeAdminAuthOptions {
  cookieName?: string;
  cookiePath?: string;
  sessionTtlMs?: number;
  secureCookies?: boolean;
  now?: () => Date;
}

export class AdminAuthError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "AdminAuthError";
    this.code = code;
  }
}

function parseCookies(header: string | null): Record<string, string> {
  if (!header) return {};
  const cookies: Record<string, string> = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const raw = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(raw);
    } catch {
      cookies[name] = raw;
    }
  }
  return cookies;
}

/**
 * In-memory fake login/session manager for the default host admin UI.
 * Replace with real authentication (OIDC/SSO/session) before production use.
 */
export class FakeAdminAuth {
  readonly cookieName: string;
  readonly roles = ADMIN_ROLES;
  private readonly cookiePath: string;
  private readonly sessionTtlMs: number;
  private readonly secureCookies?: boolean;
  private readonly now: () => Date;
  private readonly sessions = new Map<string, FakeAdminSessionRecord>();

  constructor(options: FakeAdminAuthOptions = {}) {
    this.cookieName = options.cookieName ?? "crownforms_admin";
    this.cookiePath = options.cookiePath || "/";
    this.sessionTtlMs = options.sessionTtlMs ?? 12 * 60 * 60 * 1000;
    this.secureCookies = options.secureCookies;
    this.now = options.now ?? (() => new Date());
  }

  get sessionTtlSeconds(): number {
    return Math.max(1, Math.floor(this.sessionTtlMs / 1000));
  }

  private secureFor(request: Request): boolean {
    if (this.secureCookies !== undefined) return this.secureCookies;
    const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
    return forwarded === "https" || new URL(request.url).protocol === "https:";
  }

  private tokenFromRequest(request: Request): string | null {
    const token = parseCookies(request.headers.get("cookie"))[this.cookieName];
    return token && token.length >= 16 ? token : null;
  }

  authenticate(request: Request): AdminUser | null {
    const token = this.tokenFromRequest(request);
    if (!token) return null;
    const session = this.sessions.get(token);
    if (!session) return null;
    if (Date.parse(this.now().toISOString()) >= session.expiresAt) {
      this.sessions.delete(token);
      return null;
    }
    return { ...session.user };
  }

  issue(roleId: string, displayName?: string): FakeAdminSessionRecord {
    const role = this.roles.find((candidate) => candidate.id === roleId);
    if (!role) throw new AdminAuthError("invalid_role", "Choose a valid role.");
    const nowMs = this.now().getTime();
    const token = crypto.randomBytes(32).toString("base64url");
    const trimmed = typeof displayName === "string" ? displayName.trim().slice(0, 80) : "";
    const user: AdminUser = {
      id: `fake-${role.id}-${crypto.randomUUID().slice(0, 8)}`,
      role: role.id,
      roleLabel: role.label,
      displayName: trimmed || role.label,
    };
    const session: FakeAdminSessionRecord = {
      token,
      user,
      createdAt: nowMs,
      expiresAt: nowMs + this.sessionTtlMs,
    };
    this.sessions.set(token, session);
    return session;
  }

  revoke(request: Request): void {
    const token = this.tokenFromRequest(request);
    if (token) this.sessions.delete(token);
  }

  cookie(token: string, request: Request): string {
    const attributes = [
      `${this.cookieName}=${encodeURIComponent(token)}`,
      `Path=${this.cookiePath}`,
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${this.sessionTtlSeconds}`,
    ];
    if (this.secureFor(request)) attributes.push("Secure");
    return attributes.join("; ");
  }

  clearCookie(request: Request): string {
    const attributes = [
      `${this.cookieName}=`,
      `Path=${this.cookiePath}`,
      "HttpOnly",
      "SameSite=Lax",
      "Max-Age=0",
    ];
    if (this.secureFor(request)) attributes.push("Secure");
    return attributes.join("; ");
  }
}
