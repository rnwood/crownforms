import crypto from "node:crypto";

interface MinimalDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

export interface OAuth2TokenSet {
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  /** Absolute expiry time in epoch milliseconds; omitted when the provider did not specify one. */
  expiresAt?: number;
  scope?: string;
}

export interface OAuth2TokenStoreLike {
  getOAuth2Token(connectionKey: string): OAuth2TokenSet | undefined;
  setOAuth2Token(connectionKey: string, token: OAuth2TokenSet): void;
  deleteOAuth2Token(connectionKey: string): void;
  /** Optional cross-worker lease preventing concurrent authorization-code refresh (SQLite store implements this). */
  acquireOAuth2RefreshLease?(connectionKey: string, owner: string, ttlMs: number): boolean;
  releaseOAuth2RefreshLease?(connectionKey: string, owner: string): void;
}

export interface OAuth2TokenSummary {
  connected: boolean;
  tokenType?: string;
  expiresAt?: number;
  expired?: boolean;
  refreshTokenSet?: boolean;
  scope?: string;
  updatedAt?: string;
}

export interface OAuth2AuthorizationRequest {
  state: string;
  connectionKey: string;
  resourceType: "connector" | "lookup";
  resourceId: string;
  userId: string;
  redirectUri: string;
  codeVerifier?: string;
  returnTo?: string;
  createdAt: number;
  expiresAt: number;
}

export interface OAuth2AuthorizationRequestInput {
  state: string;
  connectionKey: string;
  resourceType: "connector" | "lookup";
  resourceId: string;
  userId: string;
  redirectUri: string;
  codeVerifier?: string;
  returnTo?: string;
  ttlMs: number;
}

interface TokenRow {
  connection_key: string;
  access_token: string;
  refresh_token: string | null;
  token_type: string;
  expires_at: number | null;
  scope: string | null;
  updated_at: number;
}

interface AuthorizationRequestRow {
  state: string;
  connection_key: string;
  resource_type: string;
  resource_id: string;
  user_id: string;
  redirect_uri: string;
  code_verifier: string | null;
  return_to: string | null;
  created_at: number;
  expires_at: number;
}


/**
 * SQLite-backed store for interactive OAuth2 authorization-code grants and
 * single-use authorization requests (state/PKCE verifier). Tokens never leave
 * the host except to the token endpoint and are never returned by admin APIs.
 * When `encryptionKey` is configured, access/refresh tokens and PKCE code
 * verifiers are encrypted at rest with AES-256-GCM (`enc:v1:` format).
 */
export class OAuth2ConnectionStore implements OAuth2TokenStoreLike {
  private readonly db: MinimalDb;
  private readonly now: () => number;

  constructor(database: unknown, options: { now?: () => number; encryptionKey?: string | Buffer } = {}) {
    this.db = database as MinimalDb;
    this.now = options.now ?? (() => Date.now());
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS oauth2_tokens (
          connection_key TEXT PRIMARY KEY,
          access_token TEXT NOT NULL,
          refresh_token TEXT,
          token_type TEXT NOT NULL DEFAULT 'Bearer',
          expires_at INTEGER,
          scope TEXT,
          updated_at INTEGER NOT NULL
        )`,
      )
      .run();
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS oauth2_authorization_requests (
          state TEXT PRIMARY KEY,
          connection_key TEXT NOT NULL,
          resource_type TEXT NOT NULL,
          resource_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          redirect_uri TEXT NOT NULL,
          code_verifier TEXT,
          return_to TEXT,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        )`,
      )
      .run();
    this.db
      .prepare("CREATE INDEX IF NOT EXISTS oauth2_auth_requests_expires ON oauth2_authorization_requests (expires_at)")
      .run();
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS oauth2_refresh_leases (
          connection_key TEXT PRIMARY KEY,
          owner TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        )`,
      )
      .run();
    this.encryptionKey = options.encryptionKey
      ? crypto
          .createHash("sha256")
          .update(typeof options.encryptionKey === "string" ? options.encryptionKey : Buffer.from(options.encryptionKey))
          .digest()
      : undefined;
  }

  private readonly encryptionKey?: Buffer;

  /** True when tokens are encrypted (AES-256-GCM) before being written to SQLite. */
  get encryptedAtRest(): boolean {
    return Boolean(this.encryptionKey);
  }

  private encryptSecret(value: string, aad: string): string {
    if (!this.encryptionKey) return value;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.encryptionKey, iv);
    cipher.setAAD(Buffer.from(aad, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `enc:v1:${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
  }

  private decryptSecret(value: string, aad: string): string {
    if (!value.startsWith("enc:v1:")) return value;
    if (!this.encryptionKey) {
      throw new Error("OAuth2 token is encrypted at rest but no encryption key is configured.");
    }
    const parts = value.split(":");
    if (parts.length !== 5) throw new Error("OAuth2 encrypted token has an unsupported format.");
    try {
      const iv = Buffer.from(parts[2]!, "base64");
      const tag = Buffer.from(parts[3]!, "base64");
      const ciphertext = Buffer.from(parts[4]!, "base64");
      const decipher = crypto.createDecipheriv("aes-256-gcm", this.encryptionKey, iv);
      decipher.setAAD(Buffer.from(aad, "utf8"));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    } catch {
      throw new Error("OAuth2 encrypted token could not be decrypted (wrong encryption key or corrupted data).");
    }
  }

  private rowToToken(row: TokenRow): OAuth2TokenSet {
    const aad = `oauth2_tokens:${row.connection_key}`;
    return {
      accessToken: this.decryptSecret(row.access_token, aad),
      ...(row.refresh_token ? { refreshToken: this.decryptSecret(row.refresh_token, aad) } : {}),
      tokenType: row.token_type,
      ...(row.expires_at !== null ? { expiresAt: Number(row.expires_at) } : {}),
      ...(row.scope ? { scope: row.scope } : {}),
    };
  }

  private rowToAuthorizationRequest(row: AuthorizationRequestRow): OAuth2AuthorizationRequest {
    return {
      state: row.state,
      connectionKey: row.connection_key,
      resourceType: row.resource_type === "lookup" ? "lookup" : "connector",
      resourceId: row.resource_id,
      userId: row.user_id,
      redirectUri: row.redirect_uri,
      ...(row.code_verifier
        ? { codeVerifier: this.decryptSecret(row.code_verifier, `oauth2_auth_request:${row.state}`) }
        : {}),
      ...(row.return_to ? { returnTo: row.return_to } : {}),
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
    };
  }

  getOAuth2Token(connectionKey: string): OAuth2TokenSet | undefined {
    const row = this.db.prepare("SELECT * FROM oauth2_tokens WHERE connection_key = ?").get(connectionKey) as
      | TokenRow
      | undefined;
    return row ? this.rowToToken(row) : undefined;
  }

  setOAuth2Token(connectionKey: string, token: OAuth2TokenSet): void {
    const existing = this.getOAuth2Token(connectionKey);
    const refreshToken = token.refreshToken ?? existing?.refreshToken ?? null;
    const aad = `oauth2_tokens:${connectionKey}`;
    this.db
      .prepare(
        `INSERT INTO oauth2_tokens (connection_key, access_token, refresh_token, token_type, expires_at, scope, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (connection_key) DO UPDATE SET
           access_token = excluded.access_token,
           refresh_token = excluded.refresh_token,
           token_type = excluded.token_type,
           expires_at = excluded.expires_at,
           scope = excluded.scope,
           updated_at = excluded.updated_at`,
      )
      .run(
        connectionKey,
        this.encryptSecret(token.accessToken, aad),
        refreshToken ? this.encryptSecret(refreshToken, aad) : null,
        token.tokenType || "Bearer",
        token.expiresAt ?? null,
        token.scope ?? existing?.scope ?? null,
        this.now(),
      );
  }

  deleteOAuth2Token(connectionKey: string): boolean {
    const result = this.db.prepare("DELETE FROM oauth2_tokens WHERE connection_key = ?").run(connectionKey) as {
      changes?: number;
    };
    return Number(result?.changes ?? 0) > 0;
  }

  tokenSummary(connectionKey: string): OAuth2TokenSummary {
    const row = this.db.prepare("SELECT * FROM oauth2_tokens WHERE connection_key = ?").get(connectionKey) as
      | TokenRow
      | undefined;
    if (!row) return { connected: false };
    const expiresAt = row.expires_at !== null ? Number(row.expires_at) : undefined;
    return {
      connected: true,
      tokenType: row.token_type,
      ...(expiresAt !== undefined ? { expiresAt, expired: expiresAt <= this.now() } : {}),
      refreshTokenSet: Boolean(row.refresh_token),
      ...(row.scope ? { scope: row.scope } : {}),
      updatedAt: new Date(Number(row.updated_at)).toISOString(),
    };
  }

  saveAuthorizationRequest(input: OAuth2AuthorizationRequestInput): OAuth2AuthorizationRequest {
    const createdAt = this.now();
    const expiresAt = createdAt + Math.max(60_000, Math.floor(input.ttlMs));
    this.pruneExpiredAuthorizationRequests();
    this.db
      .prepare(
        `INSERT INTO oauth2_authorization_requests
          (state, connection_key, resource_type, resource_id, user_id, redirect_uri, code_verifier, return_to, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.state,
        input.connectionKey,
        input.resourceType,
        input.resourceId,
        input.userId,
        input.redirectUri,
        input.codeVerifier
          ? this.encryptSecret(input.codeVerifier, `oauth2_auth_request:${input.state}`)
          : null,
        input.returnTo ?? null,
        createdAt,
        expiresAt,
      );
    return {
      state: input.state,
      connectionKey: input.connectionKey,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      userId: input.userId,
      redirectUri: input.redirectUri,
      ...(input.codeVerifier ? { codeVerifier: input.codeVerifier } : {}),
      ...(input.returnTo ? { returnTo: input.returnTo } : {}),
      createdAt,
      expiresAt,
    };
  }

  consumeAuthorizationRequest(state: string): OAuth2AuthorizationRequest | undefined {
    const row = this.db
      .prepare("SELECT * FROM oauth2_authorization_requests WHERE state = ?")
      .get(state) as AuthorizationRequestRow | undefined;
    this.db.prepare("DELETE FROM oauth2_authorization_requests WHERE state = ?").run(state);
    if (!row) return undefined;
    if (Number(row.expires_at) <= this.now()) return undefined;
    return this.rowToAuthorizationRequest(row);
  }

  pruneExpiredAuthorizationRequests(): number {
    const result = this.db
      .prepare("DELETE FROM oauth2_authorization_requests WHERE expires_at <= ?")
      .run(this.now()) as { changes?: number };
    return Number(result?.changes ?? 0);
  }

  /** Try to acquire a short-lived cross-worker refresh lease for an authorization-code grant. */
  acquireOAuth2RefreshLease(connectionKey: string, owner: string, ttlMs: number): boolean {
    const now = this.now();
    this.db.prepare("DELETE FROM oauth2_refresh_leases WHERE connection_key = ? AND expires_at <= ?").run(connectionKey, now);
    const result = this.db
      .prepare("INSERT OR IGNORE INTO oauth2_refresh_leases (connection_key, owner, expires_at) VALUES (?, ?, ?)")
      .run(connectionKey, owner, now + Math.max(1000, Math.floor(ttlMs))) as { changes?: number };
    return Number(result?.changes ?? 0) > 0;
  }

  /** Release a refresh lease held by `owner` (no-op if another worker holds it). */
  releaseOAuth2RefreshLease(connectionKey: string, owner: string): void {
    this.db
      .prepare("DELETE FROM oauth2_refresh_leases WHERE connection_key = ? AND owner = ?")
      .run(connectionKey, owner);
  }
}

/**
 * Derive the storage key for an authorization-code grant from the resource
 * identity and the non-secret parts of the auth profile. Changing endpoints,
 * client ID, redirect URI, scope or audience requires a fresh authorization.
 */
export function oauth2ConnectionKey(
  resourceType: "connector" | "lookup",
  resourceId: string,
  authConfig: unknown,
): string | undefined {
  if (!authConfig || typeof authConfig !== "object" || Array.isArray(authConfig)) return undefined;
  const config = authConfig as Record<string, unknown>;
  const pick = (key: string): unknown => config[key];
  const fingerprint = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        type: typeof config.type === "string" ? config.type.trim().toLowerCase() : "",
        grantType: typeof config.grantType === "string" ? config.grantType.trim().toLowerCase() : "",
        authorizationUrl: typeof pick("authorizationUrl") === "string" ? pick("authorizationUrl") : "",
        tokenUrl: typeof pick("tokenUrl") === "string" ? pick("tokenUrl") : "",
        clientId: typeof pick("clientId") === "string" ? pick("clientId") : "",
        redirectUri: typeof pick("redirectUri") === "string" ? pick("redirectUri") : "",
        scope: typeof pick("scope") === "string" ? pick("scope") : "",
        audience: typeof pick("audience") === "string" ? pick("audience") : "",
        responseMode: typeof pick("responseMode") === "string" ? pick("responseMode") : "",
      }),
    )
    .digest("hex")
    .slice(0, 16);
  return `${resourceType}:${resourceId}:${fingerprint}`;
}
