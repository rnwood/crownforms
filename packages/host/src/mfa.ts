import crypto from "node:crypto";

interface MinimalDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

export class MfaError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "MfaError";
  }
}

export interface MfaOptions {
  now?: () => Date;
  /** Issuer label shown in authenticator apps (default "CrownForms"). */
  issuer?: string;
  /** TOTP validity window in 30-second steps (default 1 = +/-30s). */
  window?: number;
  /** Step-up assertion lifetime in ms (default 8 hours). */
  stepUpTtlMs?: number;
  /** Failed attempts before temporary lockout (default 5). */
  maxFailedAttempts?: number;
  /** Lockout duration in ms (default 15 minutes). */
  lockoutMs?: number;
  /** Number of recovery codes generated at enrolment (default 8). */
  recoveryCodeCount?: number;
}

export interface MfaPolicyOptions {
  /** Admin permissions that require a valid MFA step-up assertion (use "*" for all). */
  requiredForPermissions?: string[];
  /** Require MFA step-up for global administrators on all non-MFA admin endpoints. */
  requiredForGlobalAdmin?: boolean;
  /** Cookie name carrying the step-up assertion token (default "crownforms_mfa"). */
  cookieName?: string;
}

export interface MfaStatus {
  enrolled: boolean;
  confirmed: boolean;
  lockedUntil?: string;
}

export interface MfaEnrollment {
  secret: string;
  otpauthUrl: string;
  recoveryCodes: string[];
}

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648 base32 encode without padding (TOTP secret format). */
export function base32Encode(data: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

/** RFC 4648 base32 decode (case-insensitive; ignores spaces/hyphens/padding). */
export function base32Decode(text: string): Buffer {
  const clean = String(text ?? "").toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of clean) {
    const index = BASE32_ALPHABET.indexOf(character);
    if (index < 0) throw new MfaError(400, "invalid_mfa_secret", "The MFA secret is not valid base32.");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** Generate a random base32 TOTP secret (default 20 bytes / 160 bits). */
export function generateTotpSecret(bytes = 20): string {
  return base32Encode(crypto.randomBytes(Math.max(10, Math.floor(bytes))));
}

function hotp(secret: string, counter: number, digits: number): string {
  const key = base32Decode(secret);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac("sha1", key).update(buffer).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/** Generate a TOTP code for a timestamp (ms) using SHA-1/30s/6 digits by default. */
export function totpCode(secret: string, timeMs: number = Date.now(), options: { digits?: number; period?: number } = {}): string {
  const digits = Math.max(6, Math.min(10, Math.floor(options.digits ?? 6)));
  const period = Math.max(1, Math.floor(options.period ?? 30));
  const counter = Math.floor(timeMs / 1000 / period);
  return hotp(secret, counter, digits);
}

/** Verify a TOTP code within the allowed time-step window. */
export function verifyTotpCode(
  secret: string,
  code: string,
  timeMs: number = Date.now(),
  options: { digits?: number; period?: number; window?: number } = {},
): boolean {
  const clean = String(code ?? "").replace(/[\s-]/g, "");
  const digits = Math.max(6, Math.min(10, Math.floor(options.digits ?? 6)));
  if (!new RegExp(`^\\d{${digits}}$`).test(clean)) return false;
  const window = Math.max(0, Math.min(10, Math.floor(options.window ?? 1)));
  const periodMs = Math.max(1, Math.floor(options.period ?? 30)) * 1000;
  let valid = false;
  for (let offset = -window; offset <= window; offset += 1) {
    const candidate = totpCode(secret, timeMs + offset * periodMs, { digits, period: Math.floor(periodMs / 1000) });
    const left = Buffer.from(clean);
    const right = Buffer.from(candidate);
    if (left.length === right.length && crypto.timingSafeEqual(left, right)) valid = true;
  }
  return valid;
}

/** Build an `otpauth://totp/...` provisioning URI for authenticator apps. */
export function buildOtpauthUrl(input: { secret: string; issuer?: string; accountName: string; digits?: number; period?: number }): string {
  const issuer = input.issuer?.trim() || "CrownForms";
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(input.accountName)}`;
  const params = new URLSearchParams({
    secret: input.secret,
    issuer,
    algorithm: "SHA1",
    digits: String(input.digits ?? 6),
    period: String(input.period ?? 30),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export function normalizeRecoveryCode(code: string): string {
  return String(code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function hashRecoveryCode(code: string): string {
  return crypto.createHash("sha256").update(normalizeRecoveryCode(code)).digest("hex");
}

/** Generate human-readable single-use recovery codes (XXXXX-XXXXX). */
export function generateRecoveryCodes(count = 8): string[] {
  const codes: string[] = [];
  const seen = new Set<string>();
  while (codes.length < Math.max(1, Math.floor(count))) {
    const raw = base32Encode(crypto.randomBytes(7)).slice(0, 10);
    const formatted = `${raw.slice(0, 5)}-${raw.slice(5)}`;
    if (seen.has(raw)) continue;
    seen.add(raw);
    codes.push(formatted);
  }
  return codes;
}

function hashAssertionToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

interface FactorRow {
  user_id: string;
  secret: string;
  confirmed_at: string | null;
  failed_attempts: number;
  locked_until: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * TOTP MFA factors, single-use recovery codes and short-lived step-up
 * assertions stored in the host auth database. TOTP verification follows
 * RFC 6238 (SHA-1, 30s, 6 digits, +/-1 step by default).
 */
export class MfaService {
  private readonly db: MinimalDb;
  private readonly now: () => Date;
  private readonly issuer: string;
  private readonly window: number;
  private readonly stepUpTtlMs: number;
  private readonly maxFailedAttempts: number;
  private readonly lockoutMs: number;
  private readonly recoveryCodeCount: number;

  constructor(database: unknown, options: MfaOptions = {}) {
    this.db = database as MinimalDb;
    this.now = options.now ?? (() => new Date());
    this.issuer = options.issuer ?? "CrownForms";
    this.window = Math.max(0, Math.min(10, Math.floor(options.window ?? 1)));
    this.stepUpTtlMs = Math.max(60_000, Math.floor(options.stepUpTtlMs ?? 8 * 60 * 60 * 1000));
    this.maxFailedAttempts = Math.max(1, Math.floor(options.maxFailedAttempts ?? 5));
    this.lockoutMs = Math.max(1000, Math.floor(options.lockoutMs ?? 15 * 60 * 1000));
    this.recoveryCodeCount = Math.max(1, Math.floor(options.recoveryCodeCount ?? 8));
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS auth_mfa_factors (
          user_id TEXT PRIMARY KEY,
          secret TEXT NOT NULL,
          confirmed_at TEXT,
          failed_attempts INTEGER NOT NULL DEFAULT 0,
          locked_until TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`,
      )
      .run();
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS auth_mfa_recovery_codes (
          user_id TEXT NOT NULL,
          code_hash TEXT NOT NULL,
          used_at TEXT,
          PRIMARY KEY (user_id, code_hash)
        )`,
      )
      .run();
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS auth_mfa_assertions (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL
        )`,
      )
      .run();
    this.db.prepare("CREATE INDEX IF NOT EXISTS auth_mfa_assertions_user ON auth_mfa_assertions (user_id, expires_at)").run();
  }

  private factor(userId: string): FactorRow | undefined {
    return this.db.prepare("SELECT * FROM auth_mfa_factors WHERE user_id = ?").get(userId) as FactorRow | undefined;
  }

  status(userId: string): MfaStatus {
    const row = this.factor(userId);
    if (!row) return { enrolled: false, confirmed: false };
    const lockedUntil = row.locked_until && row.locked_until > this.now().toISOString() ? row.locked_until : undefined;
    return {
      enrolled: true,
      confirmed: Boolean(row.confirmed_at),
      ...(lockedUntil ? { lockedUntil } : {}),
    };
  }

  /** Start enrollment: returns secret, otpauth URL and single-use recovery codes. */
  enroll(userId: string, accountName?: string): MfaEnrollment {
    if (!userId) throw new MfaError(400, "invalid_user", "A user is required.");
    const existing = this.factor(userId);
    if (existing?.confirmed_at) {
      throw new MfaError(409, "mfa_already_enrolled", "MFA is already enabled for this user. Disable it before enrolling again.");
    }
    const now = this.now().toISOString();
    const secret = generateTotpSecret(20);
    const recoveryCodes = generateRecoveryCodes(this.recoveryCodeCount);
    this.db.prepare("DELETE FROM auth_mfa_recovery_codes WHERE user_id = ?").run(userId);
    this.db
      .prepare(
        `INSERT INTO auth_mfa_factors (user_id, secret, confirmed_at, failed_attempts, locked_until, created_at, updated_at)
         VALUES (?, ?, NULL, 0, NULL, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET secret = excluded.secret, confirmed_at = NULL, failed_attempts = 0, locked_until = NULL, updated_at = excluded.updated_at`,
      )
      .run(userId, secret, now, now);
    const insertCode = this.db.prepare("INSERT INTO auth_mfa_recovery_codes (user_id, code_hash, used_at) VALUES (?, ?, NULL)");
    for (const code of recoveryCodes) insertCode.run(userId, hashRecoveryCode(code));
    return {
      secret,
      otpauthUrl: buildOtpauthUrl({ secret, issuer: this.issuer, accountName: accountName || userId }),
      recoveryCodes,
    };
  }

  private assertNotLocked(row: FactorRow): void {
    if (row.locked_until && row.locked_until > this.now().toISOString()) {
      throw new MfaError(429, "mfa_locked", "Too many failed MFA attempts. Try again later.", { lockedUntil: row.locked_until });
    }
  }

  private recordFailure(userId: string): never {
    const row = this.factor(userId);
    if (!row) throw new MfaError(400, "mfa_not_enrolled", "MFA is not set up for this user.");
    const attempts = Number(row.failed_attempts ?? 0) + 1;
    const now = this.now();
    const lockedUntil = attempts >= this.maxFailedAttempts ? new Date(now.getTime() + this.lockoutMs).toISOString() : null;
    this.db
      .prepare("UPDATE auth_mfa_factors SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE user_id = ?")
      .run(attempts, lockedUntil, now.toISOString(), userId);
    if (lockedUntil) {
      throw new MfaError(429, "mfa_locked", "Too many failed MFA attempts. Try again later.", { lockedUntil });
    }
    throw new MfaError(401, "mfa_invalid_code", "The authentication code is invalid.");
  }

  private resetFailures(userId: string): void {
    this.db
      .prepare("UPDATE auth_mfa_factors SET failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE user_id = ?")
      .run(this.now().toISOString(), userId);
  }

  /** Confirm a pending enrollment with a valid TOTP code; enables MFA for the user. */
  confirm(userId: string, code: string): MfaStatus {
    const row = this.factor(userId);
    if (!row) throw new MfaError(400, "mfa_not_enrolled", "MFA is not set up for this user.");
    if (row.confirmed_at) throw new MfaError(409, "mfa_already_confirmed", "MFA is already confirmed for this user.");
    this.assertNotLocked(row);
    if (!verifyTotpCode(row.secret, code, this.now().getTime(), { window: this.window })) {
      this.recordFailure(userId);
    }
    const now = this.now().toISOString();
    this.db
      .prepare("UPDATE auth_mfa_factors SET confirmed_at = ?, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE user_id = ?")
      .run(now, now, userId);
    return this.status(userId);
  }

  /** Verify a TOTP or single-use recovery code for step-up or sensitive operations. */
  verify(userId: string, code: string): { ok: true; method: "totp" | "recovery" } {
    const row = this.factor(userId);
    if (!row || !row.confirmed_at) throw new MfaError(400, "mfa_not_enrolled", "MFA is not enabled for this user.");
    this.assertNotLocked(row);
    const normalized = normalizeRecoveryCode(code);
    if (normalized.length >= 8) {
      const hash = hashRecoveryCode(normalized);
      const found = this.db
        .prepare("SELECT 1 AS found FROM auth_mfa_recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL")
        .get(userId, hash) as { found: number } | undefined;
      if (found) {
        this.db
          .prepare("UPDATE auth_mfa_recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ?")
          .run(this.now().toISOString(), userId, hash);
        this.resetFailures(userId);
        return { ok: true, method: "recovery" };
      }
    }
    if (!verifyTotpCode(row.secret, code, this.now().getTime(), { window: this.window })) {
      this.recordFailure(userId);
    }
    this.resetFailures(userId);
    return { ok: true, method: "totp" };
  }

  /** Disable MFA and remove recovery codes/assertions for the user. */
  disable(userId: string): boolean {
    const existing = this.factor(userId);
    this.db.prepare("DELETE FROM auth_mfa_factors WHERE user_id = ?").run(userId);
    this.db.prepare("DELETE FROM auth_mfa_recovery_codes WHERE user_id = ?").run(userId);
    this.clearAssertions(userId);
    return Boolean(existing);
  }

  /** Create a random step-up assertion token (stored hashed) after successful MFA verification. */
  createAssertion(userId: string): { token: string; expiresAt: string } {
    const now = this.now();
    const token = crypto.randomBytes(32).toString("base64url");
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + this.stepUpTtlMs).toISOString();
    this.db.prepare("DELETE FROM auth_mfa_assertions WHERE user_id = ? AND expires_at <= ?").run(userId, createdAt);
    this.db
      .prepare("INSERT INTO auth_mfa_assertions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(hashAssertionToken(token), userId, createdAt, expiresAt);
    return { token, expiresAt };
  }

  verifyAssertion(userId: string, token: string | undefined): boolean {
    if (!userId || !token) return false;
    const row = this.db
      .prepare("SELECT expires_at FROM auth_mfa_assertions WHERE token_hash = ? AND user_id = ?")
      .get(hashAssertionToken(token), userId) as { expires_at: string } | undefined;
    if (!row) return false;
    if (row.expires_at <= this.now().toISOString()) {
      this.db.prepare("DELETE FROM auth_mfa_assertions WHERE token_hash = ?").run(hashAssertionToken(token));
      return false;
    }
    return true;
  }

  revokeAssertion(token: string | undefined): void {
    if (!token) return;
    this.db.prepare("DELETE FROM auth_mfa_assertions WHERE token_hash = ?").run(hashAssertionToken(token));
  }

  clearAssertions(userId: string): void {
    this.db.prepare("DELETE FROM auth_mfa_assertions WHERE user_id = ?").run(userId);
  }

  /** Remove expired step-up assertions; returns number deleted. */
  pruneExpired(): number {
    const now = this.now().toISOString();
    const result = this.db.prepare("DELETE FROM auth_mfa_assertions WHERE expires_at <= ?").run(now) as { changes?: number };
    return Number(result?.changes ?? 0);
  }

  /** Replace all recovery codes with a freshly generated single-use set (requires a confirmed factor). */
  regenerateRecoveryCodes(userId: string): string[] {
    const row = this.factor(userId);
    if (!row || !row.confirmed_at) {
      throw new MfaError(400, "mfa_not_enrolled", "MFA is not enabled for this user.");
    }
    const codes = generateRecoveryCodes(this.recoveryCodeCount);
    this.db.prepare("DELETE FROM auth_mfa_recovery_codes WHERE user_id = ?").run(userId);
    const insertCode = this.db.prepare("INSERT INTO auth_mfa_recovery_codes (user_id, code_hash, used_at) VALUES (?, ?, NULL)");
    for (const code of codes) insertCode.run(userId, hashRecoveryCode(code));
    return codes;
  }

  /** Current unspent recovery code count for status/UX. */
  recoveryCodesRemaining(userId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM auth_mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL")
      .get(userId) as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }
}
