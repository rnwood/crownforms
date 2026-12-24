import crypto from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  type WebAuthnCredential,
} from "@simplewebauthn/server";
import { MfaError } from "./mfa";

interface MinimalDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

export interface PasskeyServiceOptions {
  now?: () => Date;
  /** Relying party name shown by authenticators (default "CrownForms"). */
  rpName?: string;
  /** Relying party ID (default taken from the request hostname by the admin API). */
  rpId?: string;
  /** Expected WebAuthn origin (default taken from the request origin by the admin API). */
  expectedOrigin?: string;
  /** WebAuthn challenge lifetime in ms (default 5 minutes). */
  challengeTtlMs?: number;
  /** Maximum passkeys per user (default 10). */
  maxPasskeysPerUser?: number;
  /** Requested WebAuthn attestation conveyance (default "none"). */
  attestationType?: "none" | "direct" | "enterprise";
  /** Optional allow-list of authenticator AAGUIDs accepted during registration. */
  allowedAaguids?: string[];
  /** Optional allow-list of attestation statement formats accepted during registration (e.g. packed, tpm, none). */
  allowedAttestationFormats?: string[];
}

export interface PasskeyAttestationPolicy {
  allowedAaguids?: string[];
  allowedAttestationFormats?: string[];
}

/**
 * Enforce configured AAGUID / attestation-format allow-lists. Empty lists allow
 * any authenticator; matching is case-insensitive.
 */
export function checkPasskeyAttestationPolicy(
  info: { fmt: string; aaguid: string },
  policy: PasskeyAttestationPolicy,
): void {
  const allowedAaguids = (policy.allowedAaguids ?? []).map((value) => value.trim().toLowerCase()).filter(Boolean);
  const allowedFormats = (policy.allowedAttestationFormats ?? []).map((value) => value.trim().toLowerCase()).filter(Boolean);
  const fmt = String(info.fmt ?? "").trim().toLowerCase();
  const aaguid = String(info.aaguid ?? "").trim().toLowerCase();
  if (allowedFormats.length > 0 && !allowedFormats.includes(fmt)) {
    throw new MfaError(
      400,
      "passkey_attestation_rejected",
      `This passkey attestation format "${fmt || "unknown"}" is not allowed by the host policy.`,
    );
  }
  if (allowedAaguids.length > 0 && !allowedAaguids.includes(aaguid)) {
    throw new MfaError(
      400,
      "passkey_attestation_rejected",
      "This authenticator model is not allowed by the host's passkey attestation policy.",
    );
  }
}

export interface PasskeySummary {
  id: string;
  name: string;
  deviceType: "singleDevice" | "multiDevice";
  backedUp: boolean;
  transports: string[];
  createdAt: string;
  lastUsedAt?: string;
}

export interface PasskeyVerificationContext {
  expectedOrigin: string;
  rpID: string;
}

interface PasskeyRow {
  credential_id: string;
  user_id: string;
  public_key: string;
  counter: number;
  transports_json: string;
  device_type: string;
  backed_up: number;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

interface ChallengeRow {
  challenge: string;
  expires_at: string;
}

function parseTransports(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string").slice(0, 8) : [];
  } catch {
    return [];
  }
}

function publicKeyBytes(publicKey: Uint8Array | ArrayBuffer | Buffer): Buffer {
  if (Buffer.isBuffer(publicKey)) return publicKey;
  if (publicKey instanceof ArrayBuffer) return Buffer.from(new Uint8Array(publicKey));
  return Buffer.from(publicKey);
}

function toSummary(row: PasskeyRow): PasskeySummary {
  return {
    id: row.credential_id,
    name: row.name,
    deviceType: row.device_type === "multiDevice" ? "multiDevice" : "singleDevice",
    backedUp: Boolean(row.backed_up),
    transports: parseTransports(row.transports_json),
    createdAt: row.created_at,
    ...(row.last_used_at ? { lastUsedAt: row.last_used_at } : {}),
  };
}

function sanitizeName(value: unknown): string {
  const text = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  return text.slice(0, 80);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validateRegistrationResponse(value: unknown): RegistrationResponseJSON {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.rawId !== "string" ||
    value.type !== "public-key" ||
    !isRecord(value.response) ||
    typeof value.response.clientDataJSON !== "string" ||
    typeof value.response.attestationObject !== "string"
  ) {
    throw new MfaError(400, "passkey_invalid_response", "The passkey registration response is invalid.");
  }
  return value as unknown as RegistrationResponseJSON;
}

function validateAuthenticationResponse(value: unknown): AuthenticationResponseJSON {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.rawId !== "string" ||
    value.type !== "public-key" ||
    !isRecord(value.response) ||
    typeof value.response.clientDataJSON !== "string" ||
    typeof value.response.authenticatorData !== "string" ||
    typeof value.response.signature !== "string"
  ) {
    throw new MfaError(400, "passkey_invalid_response", "The passkey sign-in response is invalid.");
  }
  return value as unknown as AuthenticationResponseJSON;
}

/**
 * WebAuthn/passkey MFA factors backed by the host auth database.
 * Credentials are scoped by user; challenges are single-use and short lived.
 */
export class PasskeyService {
  private readonly db: MinimalDb;
  private readonly now: () => Date;
  private readonly rpName: string;
  private readonly rpId?: string;
  private readonly expectedOrigin?: string;
  private readonly challengeTtlMs: number;
  private readonly maxPasskeysPerUser: number;
  private readonly attestationType: "none" | "direct" | "enterprise";
  private readonly allowedAaguids: string[];
  private readonly allowedAttestationFormats: string[];

  constructor(database: unknown, options: PasskeyServiceOptions = {}) {
    this.db = database as MinimalDb;
    this.now = options.now ?? (() => new Date());
    this.rpName = options.rpName?.trim() || "CrownForms";
    this.rpId = options.rpId?.trim() || undefined;
    this.expectedOrigin = options.expectedOrigin?.trim() || undefined;
    this.challengeTtlMs = Math.max(30_000, Math.floor(options.challengeTtlMs ?? 5 * 60 * 1000));
    this.maxPasskeysPerUser = Math.max(1, Math.min(20, Math.floor(options.maxPasskeysPerUser ?? 10)));
    const attestationType = options.attestationType ?? "none";
    if (attestationType !== "none" && attestationType !== "direct" && attestationType !== "enterprise") {
      throw new Error('Passkey attestationType must be "none", "direct" or "enterprise".');
    }
    this.attestationType = attestationType;
    this.allowedAaguids = (options.allowedAaguids ?? []).map((value) => value.trim().toLowerCase()).filter(Boolean);
    this.allowedAttestationFormats = (options.allowedAttestationFormats ?? [])
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean);
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS auth_passkeys (
          credential_id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          public_key TEXT NOT NULL,
          counter INTEGER NOT NULL DEFAULT 0,
          transports_json TEXT NOT NULL DEFAULT '[]',
          device_type TEXT NOT NULL DEFAULT 'singleDevice',
          backed_up INTEGER NOT NULL DEFAULT 0,
          name TEXT NOT NULL,
          created_at TEXT NOT NULL,
          last_used_at TEXT
        )`,
      )
      .run();
    this.db.prepare("CREATE INDEX IF NOT EXISTS auth_passkeys_user ON auth_passkeys (user_id, created_at)").run();
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS auth_webauthn_challenges (
          user_id TEXT NOT NULL,
          flow TEXT NOT NULL,
          challenge TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          PRIMARY KEY (user_id, flow)
        )`,
      )
      .run();
  }

  configuredRpId(): string | undefined {
    return this.rpId;
  }

  configuredExpectedOrigin(): string | undefined {
    return this.expectedOrigin;
  }

  private rows(userId: string): PasskeyRow[] {
    return this.db
      .prepare("SELECT * FROM auth_passkeys WHERE user_id = ? ORDER BY created_at ASC, credential_id ASC")
      .all(userId) as PasskeyRow[];
  }

  list(userId: string): PasskeySummary[] {
    return this.rows(userId).map(toSummary);
  }

  count(userId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM auth_passkeys WHERE user_id = ?")
      .get(userId) as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  private storeChallenge(
    userId: string,
    flow: "registration" | "authentication" | "login",
    challenge: string,
  ): void {
    const now = this.now();
    const expiresAt = new Date(now.getTime() + this.challengeTtlMs).toISOString();
    this.db.prepare("DELETE FROM auth_webauthn_challenges WHERE expires_at <= ?").run(now.toISOString());
    this.db
      .prepare(
        `INSERT INTO auth_webauthn_challenges (user_id, flow, challenge, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id, flow) DO UPDATE SET challenge = excluded.challenge, expires_at = excluded.expires_at`,
      )
      .run(userId, flow, challenge, expiresAt);
  }

  private consumeChallenge(userId: string, flow: "registration" | "authentication" | "login"): string {
    const row = this.db
      .prepare("SELECT challenge, expires_at FROM auth_webauthn_challenges WHERE user_id = ? AND flow = ?")
      .get(userId, flow) as ChallengeRow | undefined;
    this.db.prepare("DELETE FROM auth_webauthn_challenges WHERE user_id = ? AND flow = ?").run(userId, flow);
    if (!row) {
      throw new MfaError(400, "passkey_challenge_expired", "This passkey request has expired or was already used. Start again.");
    }
    if (row.expires_at <= this.now().toISOString()) {
      throw new MfaError(400, "passkey_challenge_expired", "This passkey request has expired or was already used. Start again.");
    }
    return row.challenge;
  }

  async registrationOptions(
    userId: string,
    accountName: string,
    rpID: string,
  ): Promise<PublicKeyCredentialCreationOptionsJSON> {
    if (!userId) throw new MfaError(400, "invalid_user", "A user is required.");
    const existing = this.rows(userId);
    if (existing.length >= this.maxPasskeysPerUser) {
      throw new MfaError(
        409,
        "passkey_limit_reached",
        `You can register up to ${this.maxPasskeysPerUser} passkeys. Remove one before adding another.`,
      );
    }
    const idBytes = Buffer.from(userId, "utf8");
    const userID = idBytes.length <= 64 ? new Uint8Array(idBytes) : new Uint8Array(Buffer.from(userId).subarray(0, 64));
    const options = await generateRegistrationOptions({
      rpName: this.rpName,
      rpID,
      userName: accountName || userId,
      userDisplayName: accountName || userId,
      userID,
      timeout: 60_000,
      attestationType: this.attestationType,
      excludeCredentials: existing.map((row) => ({
        id: row.credential_id,
        ...(parseTransports(row.transports_json).length ? { transports: parseTransports(row.transports_json) } : {}),
      })),
      authenticatorSelection: {
        residentKey: "preferred",
        userVerification: "preferred",
      },
    });
    this.storeChallenge(userId, "registration", options.challenge);
    return options;
  }

  async verifyRegistration(
    userId: string,
    responseRaw: unknown,
    context: PasskeyVerificationContext,
    nameInput?: unknown,
  ): Promise<{ passkey: PasskeySummary; passkeys: PasskeySummary[] }> {
    const response = validateRegistrationResponse(responseRaw);
    const expectedChallenge = this.consumeChallenge(userId, "registration");
    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response,
        expectedChallenge,
        expectedOrigin: context.expectedOrigin,
        expectedRPID: context.rpID,
        requireUserVerification: true,
      });
    } catch (error) {
      throw new MfaError(
        400,
        "passkey_verification_failed",
        `The passkey could not be verified: ${error instanceof Error ? error.message : "verification failed"}`,
      );
    }
    if (!verification.verified || !verification.registrationInfo) {
      throw new MfaError(400, "passkey_verification_failed", "The passkey could not be verified.");
    }
    const info = verification.registrationInfo;
    checkPasskeyAttestationPolicy(
      { fmt: info.fmt, aaguid: info.aaguid },
      { allowedAaguids: this.allowedAaguids, allowedAttestationFormats: this.allowedAttestationFormats },
    );
    const credential = info.credential;
    const existing = this.db
      .prepare("SELECT user_id FROM auth_passkeys WHERE credential_id = ?")
      .get(credential.id) as { user_id: string } | undefined;
    if (existing) {
      throw new MfaError(409, "passkey_exists", "This passkey is already registered.");
    }
    const count = this.count(userId);
    if (count >= this.maxPasskeysPerUser) {
      throw new MfaError(
        409,
        "passkey_limit_reached",
        `You can register up to ${this.maxPasskeysPerUser} passkeys. Remove one before adding another.`,
      );
    }
    const now = this.now().toISOString();
    const name = sanitizeName(nameInput) || `Passkey ${count + 1}`;
    const transports = Array.isArray(credential.transports)
      ? credential.transports.filter((entry): entry is string => typeof entry === "string").slice(0, 8)
      : [];
    const publicKey = publicKeyBytes(credential.publicKey).toString("base64url");
    this.db
      .prepare(
        `INSERT INTO auth_passkeys
          (credential_id, user_id, public_key, counter, transports_json, device_type, backed_up, name, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        credential.id,
        userId,
        publicKey,
        Number.isFinite(credential.counter) ? Math.max(0, Math.floor(credential.counter)) : 0,
        JSON.stringify(transports),
        info.credentialDeviceType === "multiDevice" ? "multiDevice" : "singleDevice",
        info.credentialBackedUp ? 1 : 0,
        name,
        now,
      );
    const row = this.db
      .prepare("SELECT * FROM auth_passkeys WHERE credential_id = ?")
      .get(credential.id) as PasskeyRow;
    return { passkey: toSummary(row), passkeys: this.list(userId) };
  }

  async authenticationOptions(userId: string, rpID: string): Promise<PublicKeyCredentialRequestOptionsJSON> {
    const rows = this.rows(userId);
    if (rows.length === 0) {
      throw new MfaError(400, "passkey_not_enrolled", "Add a passkey to your account before verifying with one.");
    }
    const options = await generateAuthenticationOptions({
      rpID,
      timeout: 60_000,
      userVerification: "preferred",
      allowCredentials: rows.map((row) => ({
        id: row.credential_id,
        ...(parseTransports(row.transports_json).length ? { transports: parseTransports(row.transports_json) } : {}),
      })),
    });
    this.storeChallenge(userId, "authentication", options.challenge);
    return options;
  }

  async verifyAuthentication(
    userId: string,
    responseRaw: unknown,
    context: PasskeyVerificationContext,
  ): Promise<{ ok: true; method: "passkey"; credentialId: string; name: string }> {
    const response = validateAuthenticationResponse(responseRaw);
    const expectedChallenge = this.consumeChallenge(userId, "authentication");
    const row = this.db
      .prepare("SELECT * FROM auth_passkeys WHERE credential_id = ? AND user_id = ?")
      .get(response.id, userId) as PasskeyRow | undefined;
    if (!row) {
      throw new MfaError(401, "passkey_invalid", "That passkey is not registered for this account.");
    }
    const transports = parseTransports(row.transports_json);
    const credential: WebAuthnCredential = {
      id: row.credential_id,
      publicKey: new Uint8Array(Buffer.from(row.public_key, "base64url")),
      counter: Number(row.counter),
      ...(transports.length ? { transports } : {}),
    };
    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge,
        expectedOrigin: context.expectedOrigin,
        expectedRPID: context.rpID,
        credential,
        requireUserVerification: true,
      });
    } catch (error) {
      throw new MfaError(
        401,
        "passkey_invalid",
        `The passkey could not be verified: ${error instanceof Error ? error.message : "verification failed"}`,
      );
    }
    if (!verification.verified) {
      throw new MfaError(401, "passkey_invalid", "The passkey could not be verified.");
    }
    const now = this.now().toISOString();
    this.db
      .prepare("UPDATE auth_passkeys SET counter = ?, last_used_at = ? WHERE credential_id = ? AND user_id = ?")
      .run(Math.max(0, Math.floor(verification.authenticationInfo.newCounter)), now, row.credential_id, userId);
    return { ok: true, method: "passkey", credentialId: row.credential_id, name: row.name };
  }

  /** Begin a discoverable-credential passkey sign-in (usernameless; works for public/admin login pages). */
  async loginOptions(rpID: string): Promise<{ requestId: string; options: PublicKeyCredentialRequestOptionsJSON }> {
    const requestId = crypto.randomBytes(24).toString("base64url");
    const options = await generateAuthenticationOptions({
      rpID,
      timeout: 60_000,
      userVerification: "preferred",
    });
    this.storeChallenge(`login:${requestId}`, "login", options.challenge);
    return { requestId, options };
  }

  /**
   * Verify a passkey login assertion by credential ID, update the signature
   * counter/last-used timestamp and return the owning user ID. Callers must
   * still check account status and issue the session.
   */
  async verifyLogin(
    requestId: string,
    responseRaw: unknown,
    context: PasskeyVerificationContext,
  ): Promise<{ userId: string; credentialId: string; name: string }> {
    if (!requestId || !/^[A-Za-z0-9_-]{16,128}$/.test(requestId)) {
      throw new MfaError(400, "passkey_challenge_expired", "This passkey sign-in request is invalid or expired. Start again.");
    }
    const response = validateAuthenticationResponse(responseRaw);
    const expectedChallenge = this.consumeChallenge(`login:${requestId}`, "login");
    const row = this.db.prepare("SELECT * FROM auth_passkeys WHERE credential_id = ?").get(response.id) as
      | PasskeyRow
      | undefined;
    if (!row) {
      throw new MfaError(401, "passkey_invalid", "That passkey is not registered on this host.");
    }
    const transports = parseTransports(row.transports_json);
    const credential: WebAuthnCredential = {
      id: row.credential_id,
      publicKey: new Uint8Array(Buffer.from(row.public_key, "base64url")),
      counter: Number(row.counter),
      ...(transports.length ? { transports } : {}),
    };
    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge,
        expectedOrigin: context.expectedOrigin,
        expectedRPID: context.rpID,
        credential,
        requireUserVerification: true,
      });
    } catch (error) {
      throw new MfaError(
        401,
        "passkey_invalid",
        `The passkey could not be verified: ${error instanceof Error ? error.message : "verification failed"}`,
      );
    }
    if (!verification.verified) {
      throw new MfaError(401, "passkey_invalid", "The passkey could not be verified.");
    }
    const now = this.now().toISOString();
    this.db
      .prepare("UPDATE auth_passkeys SET counter = ?, last_used_at = ? WHERE credential_id = ?")
      .run(Math.max(0, Math.floor(verification.authenticationInfo.newCounter)), now, row.credential_id);
    return { userId: row.user_id, credentialId: row.credential_id, name: row.name };
  }

  remove(userId: string, credentialId: string): boolean {
    const result = this.db
      .prepare("DELETE FROM auth_passkeys WHERE credential_id = ? AND user_id = ?")
      .run(credentialId, userId) as { changes?: number };
    return Number(result?.changes ?? 0) > 0;
  }

  /** Remove every passkey and pending challenge for a user (used when MFA is disabled). */
  removeAll(userId: string): number {
    const result = this.db.prepare("DELETE FROM auth_passkeys WHERE user_id = ?").run(userId) as { changes?: number };
    this.db.prepare("DELETE FROM auth_webauthn_challenges WHERE user_id = ?").run(userId);
    return Number(result?.changes ?? 0);
  }

  /** Delete expired challenges and return how many were removed. */
  pruneExpiredChallenges(): number {
    const result = this.db
      .prepare("DELETE FROM auth_webauthn_challenges WHERE expires_at <= ?")
      .run(this.now().toISOString()) as { changes?: number };
    return Number(result?.changes ?? 0);
  }
}
