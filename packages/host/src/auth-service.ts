import crypto from "node:crypto";
import {
  DEFAULT_GDS_THEME,
  DEFAULT_THEME_ID,
  normaliseTheme,
  type CrownFormsTheme,
} from "@crownforms/core";
import type {
  AccessMeta,
  AdminContainer,
  AdminFormAccessSettings,
  AdminIdentityProvider,
  AdminTeam,
  AdminTheme,
  AdminUserDetail,
  BuiltInTeamKey,
  FormCaptchaSettings,
  IdentityProviderInput,
  IdentityProviderRecord,
  PermissionGrant,
  PermissionGrantInput,
  PermissionScopeType,
  PermissionSubjectType,
  PublicAuthUser,
  PublicIdentityProvider,
  PublicAuthInfo,
} from "./auth-types";
import {
  DEFAULT_PROVIDER_SEEDS,
  BUILTIN_PROVIDER_IDS,
  buildAuthorizationRequest,
  exchangeAuthorizationCode,
  fetchUserInfoClaims,
  isIdentityProviderType,
  providerIssuer,
  resolveProviderEndpoints,
  verifyIdentityToken,
  type ProviderIdentityClaims,
} from "./auth-providers";
import type { Profile } from "@node-saml/node-saml";
import {
  buildSamlAuthorizeUrl,
  buildSamlLogoutResponseUrl,
  buildSamlLogoutUrl,
  buildSamlMetadata,
  parseSamlIdpMetadata,
  validateSamlPostLogoutRequest,
  validateSamlPostLogoutResponse,
  validateSamlPostResponse,
  validateSamlProviderRecord,
  validateSamlRedirectLogout,
} from "./saml";
import {
  BUILT_IN_TEAMS,
  BUILT_IN_TEAM_IDS,
  PERMISSIONS,
  WILDCARD_PERMISSION,
  isKnownPermission,
  isPermissionAllowedAtScope,
  permissionMatches,
} from "./auth-permissions";
import type { SqliteAuthStore, AuthUserRow, GrantRow, TeamRow } from "./auth-store";
import type { AdminUser } from "./admin-types";

export class AuthServiceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AuthServiceError";
  }
}

export interface AuthServiceOptions {
  basePath?: string;
  cookieName?: string;
  sessionTtlMs?: number;
  loginStateTtlMs?: number;
  secureCookies?: boolean;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  providers?: IdentityProviderInput[];
  /** Emails that are automatically added to the built-in Global Admin team when they sign in. */
  globalAdminEmails?: string[];
}

export interface AuthUser {
  id: string;
  providerId: string;
  providerSubject: string;
  email?: string;
  displayName: string;
  providerRoles: string[];
  /** Effective team IDs: explicit membership plus implicit authenticated/IdP-rule membership. */
  teams: string[];
  globalAdmin: boolean;
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
}

export interface AuthSession {
  token: string;
  user: AuthUser;
  expiresAt: string;
}

export interface LoginResult {
  token: string;
  user: AuthUser;
  returnTo: string;
}

interface ParsedCookieSession {
  tokenHash: string;
  token: string;
}

const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_LOGIN_STATE_TTL_MS = 10 * 60 * 1000;
export const GLOBAL_SCOPE_ID = "global";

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

function tokenHash(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function sanitizeReturnTo(value: string | null | undefined, fallback = "/"): string {
  if (!value) return fallback;
  const trimmed = value.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) return fallback;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return fallback;
  return trimmed;
}

function defaultProviderSeeds(): IdentityProviderRecord[] {
  return DEFAULT_PROVIDER_SEEDS.map((provider) => ({
    ...provider,
    ...(provider.scopes ? { scopes: [...provider.scopes] } : {}),
  }));
}

export class AuthService {
  readonly cookieName: string;
  readonly sessionTtlMs: number;
  private readonly store: SqliteAuthStore;
  private readonly basePath: string;
  private readonly loginStateTtlMs: number;
  private readonly secureCookies?: boolean;
  private readonly clock: () => Date;
  private readonly fetchImpl: typeof fetch;
  private readonly globalAdminEmails: Set<string>;

  constructor(store: SqliteAuthStore, options: AuthServiceOptions = {}) {
    this.store = store;
    this.basePath = (options.basePath ?? "").replace(/\/+$/, "");
    this.cookieName = options.cookieName ?? "crownforms_session";
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.loginStateTtlMs = options.loginStateTtlMs ?? DEFAULT_LOGIN_STATE_TTL_MS;
    this.secureCookies = options.secureCookies;
    this.clock = options.now ?? (() => new Date());
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.globalAdminEmails = new Set(
      (options.globalAdminEmails ?? []).map((email) => email.trim().toLowerCase()).filter(Boolean),
    );
    this.seed();
    for (const provider of options.providers ?? []) {
      this.upsertProvider(provider);
    }
  }

  private seed(): void {
    const now = this.now();
    this.store.ensureBuiltInTeams(BUILT_IN_TEAMS, now);
    for (const provider of defaultProviderSeeds()) {
      if (!this.store.getProvider(provider.id)) {
        this.store.upsertProvider(provider, now);
      }
    }
  }

  private now(): string {
    return this.clock().toISOString();
  }

  private publicOrigin(request: Request): string {
    const url = new URL(request.url);
    const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
    const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    const protocol = forwardedProto || url.protocol.replace(/:$/, "");
    const host = forwardedHost || request.headers.get("host") || url.host;
    return `${protocol}://${host}`;
  }

  redirectUri(request: Request, providerId: string): string {
    return `${this.publicOrigin(request)}${this.basePath}/auth/callback/${encodeURIComponent(providerId)}`;
  }

  private secureFor(request: Request): boolean {
    if (this.secureCookies !== undefined) return this.secureCookies;
    const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
    return forwarded === "https" || new URL(request.url).protocol === "https:";
  }

  sessionCookie(token: string, request: Request): string {
    const secure = this.secureFor(request);
    const attributes = [
      `${this.cookieName}=${encodeURIComponent(token)}`,
      `Path=${this.basePath || "/"}`,
      "HttpOnly",
      `SameSite=${secure ? "None" : "Lax"}`,
      `Max-Age=${Math.max(1, Math.floor(this.sessionTtlMs / 1000))}`,
    ];
    if (secure) attributes.push("Secure");
    return attributes.join("; ");
  }

  clearSessionCookie(request: Request): string {
    const secure = this.secureFor(request);
    const attributes = [
      `${this.cookieName}=`,
      `Path=${this.basePath || "/"}`,
      "HttpOnly",
      `SameSite=${secure ? "None" : "Lax"}`,
      "Max-Age=0",
    ];
    if (secure) attributes.push("Secure");
    return attributes.join("; ");
  }

  private sessionFromRequest(request: Request): ParsedCookieSession | null {
    const token = parseCookies(request.headers.get("cookie"))[this.cookieName];
    if (!token || token.length < 16) return null;
    return { token, tokenHash: tokenHash(token) };
  }

  // ---- Users, teams and sessions ----

  private resolveEffectiveTeamIds(row: AuthUserRow): string[] {
    const explicit = this.store.getUserTeamIds(row.id);
    const teams = new Set<string>();
    for (const teamId of explicit) {
      if (teamId !== BUILT_IN_TEAM_IDS.anonymous) teams.add(teamId);
    }
    // All Authenticated Users implicitly contains every signed-in user.
    teams.add(BUILT_IN_TEAM_IDS.authenticated);
    // Teams can opt into implicit membership for users from IdPs, optionally
    // matching an IdP role claim captured from the `roles`/`groups` claims.
    for (const team of this.store.listTeams()) {
      if (team.builtIn === BUILT_IN_TEAM_IDS.authenticated || team.builtIn === BUILT_IN_TEAM_IDS.anonymous) continue;
      if (!team.implicitEnabled) continue;
      if (team.implicitProviderIds.length > 0 && !team.implicitProviderIds.includes(row.providerId)) continue;
      if (team.implicitRoleClaim && !row.providerRoles.includes(team.implicitRoleClaim)) continue;
      teams.add(team.id);
    }
    return [...teams];
  }

  private loadUser(row: AuthUserRow): AuthUser {
    const teams = this.resolveEffectiveTeamIds(row);
    return {
      id: row.id,
      providerId: row.providerId,
      providerSubject: row.providerSubject,
      ...(row.email ? { email: row.email } : {}),
      displayName: row.displayName,
      providerRoles: [...row.providerRoles],
      teams,
      globalAdmin: teams.includes(BUILT_IN_TEAM_IDS.globalAdmin),
      disabled: row.disabled,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      ...(row.lastLoginAt ? { lastLoginAt: row.lastLoginAt } : {}),
    };
  }

  private sessionUser(session: ParsedCookieSession | null): { session: ParsedCookieSession; row: AuthUserRow } | null {
    if (!session) return null;
    const record = this.store.getSession(session.tokenHash);
    if (!record) return null;
    if (Date.parse(record.expiresAt) <= this.clock().getTime()) {
      this.store.deleteSession(session.tokenHash);
      return null;
    }
    const row = this.store.getUser(record.userId);
    if (!row || row.disabled) return null;
    return { session, row };
  }

  authenticate(request: Request): AuthUser | null {
    const active = this.sessionUser(this.sessionFromRequest(request));
    return active ? this.loadUser(active.row) : null;
  }

  currentUser(request: Request): AuthUser | null {
    return this.authenticate(request);
  }

  issueSession(userId: string): AuthSession {
    const nowMs = this.clock().getTime();
    const token = crypto.randomBytes(32).toString("base64url");
    const expiresAt = new Date(nowMs + this.sessionTtlMs).toISOString();
    this.store.deleteExpiredSessions(new Date(nowMs).toISOString());
    this.store.createSession({
      tokenHash: tokenHash(token),
      userId,
      createdAt: new Date(nowMs).toISOString(),
      expiresAt,
    });
    const row = this.store.getUser(userId);
    if (!row) throw new AuthServiceError(404, "user_not_found", "The user record was not found.");
    return { token, user: this.loadUser(row), expiresAt };
  }

  /** Issue a session for an active (existing, non-disabled) user, e.g. after passkey sign-in. */
  issueActiveSession(userId: string): AuthSession {
    const row = this.store.getUser(userId);
    if (!row || row.disabled) {
      throw new AuthServiceError(403, "user_disabled", "This account is disabled or no longer exists.");
    }
    return this.issueSession(userId);
  }

  revokeSession(request: Request): boolean {
    const session = this.sessionFromRequest(request);
    if (!session) return false;
    this.store.deleteSession(session.tokenHash);
    return true;
  }

  publicUser(user: AuthUser): PublicAuthUser {
    return {
      id: user.id,
      displayName: user.displayName,
      ...(user.email ? { email: user.email } : {}),
      providerId: user.providerId,
    };
  }

  private effectiveGlobalPermissions(user: AuthUser): string[] {
    if (user.globalAdmin) return [WILDCARD_PERMISSION];
    return [
      ...new Set(
        this.store
          .listGrantsForScope("global", GLOBAL_SCOPE_ID)
          .filter((grant) => this.subjectMatches(user, grant))
          .map((grant) => grant.permission),
      ),
    ];
  }

  adminUser(user: AuthUser): AdminUser {
    return {
      id: user.id,
      displayName: user.displayName,
      ...(user.email ? { email: user.email } : {}),
      providerId: user.providerId,
      globalAdmin: user.globalAdmin,
      permissions: this.effectiveGlobalPermissions(user),
    };
  }

  private adminUserDetail(row: AuthUserRow): AdminUserDetail {
    const user = this.loadUser(row);
    return {
      id: user.id,
      displayName: user.displayName,
      ...(user.email ? { email: user.email } : {}),
      providerId: user.providerId,
      providerSubject: user.providerSubject,
      providerRoles: [...user.providerRoles],
      teams: [...user.teams],
      globalAdmin: user.globalAdmin,
      permissions: this.effectiveGlobalPermissions(user),
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      ...(user.lastLoginAt ? { lastLoginAt: user.lastLoginAt } : {}),
      disabled: user.disabled,
    };
  }

  // ---- Identity providers ----

  listAdminProviders(): AdminIdentityProvider[] {
    return this.store.listProviders().map((provider) => {
      const { clientSecret, privateKey, decryptionPvk, ...rest } = provider;
      return {
        ...rest,
        clientSecretSet: Boolean(clientSecret),
        privateKeySet: Boolean(privateKey),
        decryptionPvkSet: Boolean(decryptionPvk),
        system: (BUILTIN_PROVIDER_IDS as readonly string[]).includes(provider.id),
      };
    });
  }

  getProvider(id: string): IdentityProviderRecord | undefined {
    return this.store.getProvider(id);
  }

  listEnabledProviders(): IdentityProviderRecord[] {
    return this.store.listProviders().filter((provider) => provider.enabled);
  }

  listPublicProviders(): PublicIdentityProvider[] {
    return this.listEnabledProviders().map((provider) => ({
      id: provider.id,
      label: provider.label,
      type: provider.type,
    }));
  }

  publicAuthInfo(request: Request): PublicAuthInfo {
    const user = this.authenticate(request);
    return {
      providers: this.listPublicProviders(),
      ...(user ? { user: this.publicUser(user) } : {}),
    };
  }

  private defaultIssuerFor(type: IdentityProviderRecord["type"]): string | undefined {
    return DEFAULT_PROVIDER_SEEDS.find((seed) => seed.type === type)?.issuer;
  }

  upsertProvider(input: IdentityProviderInput): AdminIdentityProvider {
    if (!isIdentityProviderType(input.type)) {
      throw new AuthServiceError(400, "invalid_provider_type", "Choose a supported identity provider type.");
    }
    const existing = input.id ? this.store.getProvider(input.id) : undefined;
    const label = (input.label ?? existing?.label ?? "").trim();
    if (!label) throw new AuthServiceError(400, "invalid_provider", "A provider label is required.");
    const id = (input.id ?? existing?.id ?? (slugify(label) || input.type)).trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(id)) {
      throw new AuthServiceError(400, "invalid_provider_id", "Provider IDs use lowercase letters, numbers, hyphens and underscores.");
    }
    if (input.id && existing && existing.type !== input.type) {
      throw new AuthServiceError(400, "provider_type_change", "The provider type cannot be changed after creation.");
    }
    const now = this.now();
    const scopes = input.scopes ?? existing?.scopes ?? DEFAULT_PROVIDER_SEEDS.find((seed) => seed.type === input.type)?.scopes;
    const clientSecret =
      input.clientSecret !== undefined && input.clientSecret !== "" ? input.clientSecret : existing?.clientSecret;
    const responseMode = input.responseMode ?? existing?.responseMode ?? (input.type === "apple" ? "form_post" : "query");
    const mergedString = (inputValue: string | undefined, existingValue: string | undefined): string | undefined => {
      const value = inputValue !== undefined ? inputValue : existingValue;
      return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
    };
    const entryPoint = mergedString(input.entryPoint, existing?.entryPoint);
    const idpCert = mergedString(input.idpCert, existing?.idpCert);
    const idpIssuer = mergedString(input.idpIssuer, existing?.idpIssuer);
    const sloUrl = mergedString(input.sloUrl, existing?.sloUrl);
    const metadataUrl = mergedString(input.metadataUrl, existing?.metadataUrl);
    const audience = mergedString(input.audience, existing?.audience);
    const signatureAlgorithm = mergedString(input.signatureAlgorithm, existing?.signatureAlgorithm);
    const samlNameIdFormat = input.samlNameIdFormat !== undefined ? input.samlNameIdFormat : existing?.samlNameIdFormat;
    const acceptedClockSkewMs = input.acceptedClockSkewMs ?? existing?.acceptedClockSkewMs;
    const privateKey = input.privateKey !== undefined ? mergedString(input.privateKey, undefined) : existing?.privateKey;
    const signingCert = input.signingCert !== undefined ? mergedString(input.signingCert, undefined) : existing?.signingCert;
    const decryptionPvk =
      input.decryptionPvk !== undefined ? mergedString(input.decryptionPvk, undefined) : existing?.decryptionPvk;
    const decryptionCert =
      input.decryptionCert !== undefined ? mergedString(input.decryptionCert, undefined) : existing?.decryptionCert;
    const roleAttribute = mergedString(input.roleAttribute, existing?.roleAttribute);
    const emailAttribute = mergedString(input.emailAttribute, existing?.emailAttribute);
    const displayNameAttribute = mergedString(input.displayNameAttribute, existing?.displayNameAttribute);
    const wantAssertionsSigned =
      input.wantAssertionsSigned !== undefined ? input.wantAssertionsSigned : existing?.wantAssertionsSigned;
    const wantAuthnResponseSigned =
      input.wantAuthnResponseSigned !== undefined ? input.wantAuthnResponseSigned : existing?.wantAuthnResponseSigned;
    const record: IdentityProviderRecord = {
      id,
      type: input.type,
      label: label.slice(0, 120),
      enabled: input.enabled ?? existing?.enabled ?? false,
      ...(input.issuer !== undefined || existing?.issuer !== undefined
        ? { issuer: (input.issuer ?? existing?.issuer ?? "").trim() || undefined }
        : this.defaultIssuerFor(input.type)
          ? { issuer: this.defaultIssuerFor(input.type) }
          : {}),
      ...(input.tenantId !== undefined || existing?.tenantId !== undefined
        ? { tenantId: (input.tenantId ?? existing?.tenantId ?? "").trim() }
        : {}),
      ...(input.clientId !== undefined || existing?.clientId !== undefined
        ? { clientId: (input.clientId ?? existing?.clientId ?? "").trim() }
        : {}),
      ...(clientSecret ? { clientSecret } : {}),
      ...(scopes && scopes.length ? { scopes: [...scopes] } : {}),
      ...(input.authorizationEndpoint !== undefined || existing?.authorizationEndpoint !== undefined
        ? { authorizationEndpoint: (input.authorizationEndpoint ?? existing?.authorizationEndpoint ?? "").trim() || undefined }
        : {}),
      ...(input.tokenEndpoint !== undefined || existing?.tokenEndpoint !== undefined
        ? { tokenEndpoint: (input.tokenEndpoint ?? existing?.tokenEndpoint ?? "").trim() || undefined }
        : {}),
      ...(input.userinfoEndpoint !== undefined || existing?.userinfoEndpoint !== undefined
        ? { userinfoEndpoint: (input.userinfoEndpoint ?? existing?.userinfoEndpoint ?? "").trim() || undefined }
        : {}),
      ...(input.jwksUri !== undefined || existing?.jwksUri !== undefined
        ? { jwksUri: (input.jwksUri ?? existing?.jwksUri ?? "").trim() || undefined }
        : {}),
      ...(responseMode ? { responseMode } : {}),
      ...(input.extraParams ?? existing?.extraParams ? { extraParams: input.extraParams ?? existing?.extraParams } : {}),
      ...(entryPoint ? { entryPoint } : {}),
      ...(idpCert ? { idpCert } : {}),
      ...(idpIssuer ? { idpIssuer } : {}),
      ...(sloUrl ? { sloUrl } : {}),
      ...(metadataUrl ? { metadataUrl } : {}),
      ...(audience ? { audience } : {}),
      ...(wantAssertionsSigned !== undefined ? { wantAssertionsSigned } : {}),
      ...(wantAuthnResponseSigned !== undefined ? { wantAuthnResponseSigned } : {}),
      ...(signatureAlgorithm ? { signatureAlgorithm } : {}),
      ...(samlNameIdFormat !== undefined ? { samlNameIdFormat } : {}),
      ...(acceptedClockSkewMs !== undefined ? { acceptedClockSkewMs } : {}),
      ...(privateKey ? { privateKey } : {}),
      ...(signingCert ? { signingCert } : {}),
      ...(decryptionPvk ? { decryptionPvk } : {}),
      ...(decryptionCert ? { decryptionCert } : {}),
      ...(roleAttribute ? { roleAttribute } : {}),
      ...(emailAttribute ? { emailAttribute } : {}),
      ...(displayNameAttribute ? { displayNameAttribute } : {}),
      sortOrder: input.sortOrder ?? existing?.sortOrder ?? this.store.listProviders().length * 10 + 10,
      system: false,
    };
    if (record.enabled && record.type !== "fake") {
      if (record.type === "saml") {
        try {
          validateSamlProviderRecord(record);
        } catch (error) {
          throw new AuthServiceError(
            400,
            "provider_incomplete",
            error instanceof Error ? error.message : "Configure the SAML provider before enabling it.",
          );
        }
      } else {
        if (!record.clientId) throw new AuthServiceError(400, "provider_incomplete", "Add a client ID before enabling this provider.");
        if (record.type === "entra-id" && !record.tenantId) {
          throw new AuthServiceError(400, "provider_incomplete", "Add a tenant ID for Microsoft Entra ID.");
        }
        if (record.type !== "entra-id" && !providerIssuer(record)) {
          throw new AuthServiceError(400, "provider_incomplete", "Add an issuer before enabling this provider.");
        }
      }
    }
    const saved = this.store.upsertProvider(record, now);
    const { clientSecret: _secret, privateKey: _privateKey, decryptionPvk: _decryptionPvk, ...rest } = saved;
    return {
      ...rest,
      clientSecretSet: Boolean(saved.clientSecret),
      privateKeySet: Boolean(saved.privateKey),
      decryptionPvkSet: Boolean(saved.decryptionPvk),
      system: (BUILTIN_PROVIDER_IDS as readonly string[]).includes(saved.id),
    };
  }

  deleteProvider(id: string): void {
    const provider = this.store.getProvider(id);
    if (!provider) throw new AuthServiceError(404, "provider_not_found", "The identity provider was not found.");
    if ((BUILTIN_PROVIDER_IDS as readonly string[]).includes(id)) {
      throw new AuthServiceError(400, "provider_system", "Built-in providers can be disabled but not deleted.");
    }
    this.store.deleteProvider(id);
  }

  // ---- Sign-in flows ----

  async startLogin(providerId: string, request: Request, returnToInput: string | null | undefined): Promise<string> {
    const provider = this.store.getProvider(providerId);
    if (!provider || !provider.enabled) throw new AuthServiceError(404, "provider_not_found", "This sign-in provider is not available.");
    if (provider.type === "fake") {
      const returnTo = sanitizeReturnTo(returnToInput, `${this.basePath}/`);
      return `${this.basePath}/login?provider=fake&returnTo=${encodeURIComponent(returnTo)}`;
    }
    const redirectUri = this.redirectUri(request, provider.id);
    if (provider.type === "saml") {
      const state = crypto.randomBytes(24).toString("base64url");
      let url: string;
      try {
        url = await buildSamlAuthorizeUrl(provider, redirectUri, state);
      } catch (error) {
        throw new AuthServiceError(
          400,
          "provider_incomplete",
          error instanceof Error ? error.message : "The SAML provider is not configured correctly.",
        );
      }
      const now = this.now();
      this.store.deleteExpiredLoginStates(now);
      this.store.createLoginState({
        state,
        providerId: provider.id,
        returnTo: sanitizeReturnTo(returnToInput, `${this.basePath}/`),
        createdAt: now,
        expiresAt: new Date(this.clock().getTime() + this.loginStateTtlMs).toISOString(),
      });
      return url;
    }
    const endpoints = await resolveProviderEndpoints(provider, this.fetchImpl);
    const authorization = buildAuthorizationRequest(provider, endpoints, redirectUri);
    const now = this.now();
    this.store.deleteExpiredLoginStates(now);
    this.store.createLoginState({
      state: authorization.state,
      providerId: provider.id,
      nonce: authorization.nonce,
      codeVerifier: authorization.codeVerifier,
      returnTo: sanitizeReturnTo(returnToInput, `${this.basePath}/`),
      createdAt: now,
      expiresAt: new Date(this.clock().getTime() + this.loginStateTtlMs).toISOString(),
    });
    return authorization.url;
  }

  private applyConfiguredGlobalAdmin(user: AuthUserRow): void {
    if (user.email && this.globalAdminEmails.has(user.email.toLowerCase())) {
      this.store.addTeamMember(BUILT_IN_TEAM_IDS.globalAdmin, user.id);
    }
  }

  private upsertProviderUser(providerId: string, claims: ProviderIdentityClaims): AuthUserRow {
    const now = this.now();
    let row = this.store.findUserByProvider(providerId, claims.subject);
    if (!row) {
      row = this.store.createUser({
        providerId,
        providerSubject: claims.subject,
        displayName: claims.displayName,
        ...(claims.email ? { email: claims.email } : {}),
        providerRoles: claims.providerRoles,
        now,
      });
    } else {
      this.store.updateUser(
        row.id,
        {
          displayName: claims.displayName,
          ...(claims.email ? { email: claims.email } : {}),
          providerRoles: claims.providerRoles,
          lastLoginAt: now,
        },
        now,
      );
      row = this.store.getUser(row.id)!;
    }
    this.applyConfiguredGlobalAdmin(row);
    return this.store.getUser(row.id)!;
  }

  loginFake(input: {
    displayName?: string;
    email?: string;
    globalAdmin?: boolean;
    providerRoles?: string[];
  }): AuthSession {
    const provider = this.store.getProvider("fake");
    if (!provider || !provider.enabled) {
      throw new AuthServiceError(403, "fake_provider_disabled", "The fake development provider is disabled.");
    }
    let displayName = (input.displayName ?? "").trim().slice(0, 80);
    const email = input.email?.trim().toLowerCase() || undefined;
    if (!displayName && !email) {
      throw new AuthServiceError(400, "invalid_name", "Enter a display name for the fake login.");
    }
    const subject = (email ?? displayName).toLowerCase();
    const now = this.now();
    let row = this.store.findUserByProvider("fake", subject);
    if (!row) {
      row = this.store.createUser({
        providerId: "fake",
        providerSubject: subject,
        displayName: displayName || email || "Fake user",
        ...(email ? { email } : {}),
        providerRoles: input.providerRoles ?? [],
        now,
      });
    } else {
      this.store.updateUser(
        row.id,
        {
          ...(displayName ? { displayName } : {}),
          ...(email ? { email } : {}),
          ...(input.providerRoles !== undefined ? { providerRoles: input.providerRoles } : {}),
          lastLoginAt: now,
        },
        now,
      );
      row = this.store.getUser(row.id)!;
    }
    if (input.globalAdmin === true) {
      this.store.addTeamMember(BUILT_IN_TEAM_IDS.globalAdmin, row.id);
    } else if (input.globalAdmin === false) {
      this.store.removeTeamMember(BUILT_IN_TEAM_IDS.globalAdmin, row.id);
    }
    this.applyConfiguredGlobalAdmin(row);
    this.store.updateUser(row.id, { lastLoginAt: now }, now);
    return this.issueSession(row.id);
  }

  private samlLogoutCallbackUri(request: Request, providerId: string): string {
    return `${this.publicOrigin(request)}${this.basePath}/auth/saml/${encodeURIComponent(providerId)}/slo`;
  }

  /** Build the SP metadata XML for a SAML provider (for exchange with the IdP). */
  samlMetadata(providerId: string, request: Request): string {
    const provider = this.store.getProvider(providerId);
    if (!provider || provider.type !== "saml") {
      throw new AuthServiceError(404, "provider_not_found", "This SAML identity provider was not found.");
    }
    try {
      return buildSamlMetadata(
        provider,
        this.redirectUri(request, provider.id),
        this.samlLogoutCallbackUri(request, provider.id),
      );
    } catch (error) {
      throw new AuthServiceError(
        400,
        "provider_incomplete",
        error instanceof Error ? error.message : "The SAML provider is not configured correctly.",
      );
    }
  }

  /**
   * Import/refresh IdP SSO certificate, endpoints and optional SLO URL from SAML metadata XML
   * or a metadata URL. The URL is persisted on the provider for later refresh.
   */
  async importSamlMetadata(providerId: string, input: { xml?: string; url?: string }): Promise<AdminIdentityProvider> {
    const existing = this.store.getProvider(providerId);
    if (!existing || existing.type !== "saml") {
      throw new AuthServiceError(404, "provider_not_found", "This SAML identity provider was not found.");
    }
    const requestedUrl = typeof input.url === "string" ? input.url.trim() : "";
    const sourceUrl = requestedUrl || (input.xml?.trim() ? "" : (existing.metadataUrl?.trim() ?? ""));
    let xml = typeof input.xml === "string" ? input.xml.trim() : "";
    if (!xml) {
      if (!sourceUrl) {
        throw new AuthServiceError(400, "metadata_required", "Provide SAML metadata XML or an IdP metadata URL.");
      }
      let url: URL;
      try {
        url = new URL(sourceUrl);
      } catch {
        throw new AuthServiceError(400, "invalid_metadata_url", "The IdP metadata URL is not valid.");
      }
      if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new AuthServiceError(400, "invalid_metadata_url", "The IdP metadata URL must use http or https.");
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      let response: Response;
      try {
        response = await this.fetchImpl(url.toString(), {
          method: "GET",
          headers: { accept: "application/samlmetadata+xml, application/xml, text/xml, */*" },
          redirect: "error",
          signal: controller.signal,
        });
      } catch (error) {
        const message = error instanceof Error && error.name === "AbortError"
          ? "The IdP metadata request timed out."
          : error instanceof Error
            ? error.message
            : String(error);
        throw new AuthServiceError(502, "metadata_fetch_failed", `Could not fetch IdP metadata: ${message}`);
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        throw new AuthServiceError(
          502,
          "metadata_fetch_failed",
          `Could not fetch IdP metadata (HTTP ${response.status}).`,
        );
      }
      xml = (await response.text()).trim();
      if (xml.length > 512 * 1024) {
        throw new AuthServiceError(400, "invalid_saml_metadata", "The IdP metadata XML is too large.");
      }
    }
    let parsed;
    try {
      parsed = parseSamlIdpMetadata(xml);
    } catch (error) {
      throw new AuthServiceError(
        400,
        "invalid_saml_metadata",
        error instanceof Error ? error.message : "The IdP metadata XML is not valid.",
      );
    }
    return this.upsertProvider({
      ...existing,
      id: existing.id,
      type: "saml",
      label: existing.label,
      enabled: existing.enabled,
      entryPoint: parsed.entryPoint,
      idpCert: parsed.idpCert,
      ...(parsed.entityId ? { idpIssuer: parsed.entityId } : {}),
      ...(parsed.sloUrl ? { sloUrl: parsed.sloUrl } : {}),
      ...(sourceUrl ? { metadataUrl: sourceUrl } : {}),
      sortOrder: existing.sortOrder,
    });
  }

  /** Return a SAML Single Logout redirect URL for a signed-in SAML user, or null for local logout. */
  async startLogout(
    request: Request,
    user: AuthUser | null,
    returnToInput: string | null | undefined,
  ): Promise<{ redirectUrl?: string; providerId?: string }> {
    if (!user) return {};
    const provider = this.store.getProvider(user.providerId);
    if (!provider || provider.type !== "saml" || !provider.enabled || !provider.sloUrl?.trim()) return {};
    try {
      const relayState = crypto.randomBytes(24).toString("base64url");
      const redirectUrl = await buildSamlLogoutUrl(
        provider,
        this.redirectUri(request, provider.id),
        this.samlLogoutCallbackUri(request, provider.id),
        relayState,
        user.providerSubject,
        provider.samlNameIdFormat,
      );
      const now = this.now();
      this.store.deleteExpiredLoginStates(now);
      this.store.createLoginState({
        state: relayState,
        providerId: provider.id,
        returnTo: sanitizeReturnTo(returnToInput, `${this.basePath}/`),
        createdAt: now,
        expiresAt: new Date(this.clock().getTime() + this.loginStateTtlMs).toISOString(),
      });
      return { redirectUrl, providerId: provider.id };
    } catch {
      return {};
    }
  }

  /**
   * Complete a SAML Single Logout exchange: signed LogoutResponse to our request,
   * or signed IdP-initiated LogoutRequest (POST or Redirect binding).
   */
  async completeSamlLogout(
    providerId: string,
    request: Request,
    input: {
      method: "GET" | "POST";
      rawQuery?: string;
      samlRequest?: string;
      samlResponse?: string;
      relayState?: string;
    },
  ): Promise<{ redirectUrl: string; loggedOut: boolean; idpInitiated: boolean; revokedSessions: number }> {
    const provider = this.store.getProvider(providerId);
    if (!provider || provider.type !== "saml") {
      throw new AuthServiceError(404, "provider_not_found", "This SAML identity provider was not found.");
    }
    const acs = this.redirectUri(request, provider.id);
    const sloCallback = this.samlLogoutCallbackUri(request, provider.id);
    let profile: Profile | null = null;
    let loggedOut = false;
    let relayState = input.relayState?.trim() || undefined;
    try {
      if (input.method === "GET") {
        const rawQuery = (input.rawQuery ?? new URL(request.url).search.replace(/^\?/, "")).trim();
        const params = new URLSearchParams(rawQuery);
        if ((params.has("SAMLRequest") || params.has("SAMLResponse")) && !params.get("Signature")) {
          throw new Error("SAML logout messages must be signed.");
        }
        const result = await validateSamlRedirectLogout(provider, acs, sloCallback, rawQuery);
        profile = result.profile;
        loggedOut = result.loggedOut;
        relayState = result.relayState ?? relayState;
      } else if (input.samlRequest) {
        const result = await validateSamlPostLogoutRequest(provider, acs, sloCallback, input.samlRequest);
        profile = result.profile;
        loggedOut = result.loggedOut;
      } else if (input.samlResponse) {
        const result = await validateSamlPostLogoutResponse(provider, acs, sloCallback, input.samlResponse);
        profile = result.profile;
        loggedOut = result.loggedOut;
      } else {
        throw new Error("SAML logout message is missing.");
      }
    } catch (error) {
      throw new AuthServiceError(
        400,
        "saml_logout_failed",
        error instanceof Error ? `SAML logout could not be verified: ${error.message}` : "SAML logout could not be verified.",
      );
    }
    if (!loggedOut) throw new AuthServiceError(400, "saml_logout_failed", "SAML logout was not successful.");
    if (profile?.nameID) {
      const user = this.store.findUserByProvider(provider.id, profile.nameID);
      const revokedSessions = user ? this.store.deleteSessionsForUser(user.id) : 0;
      if (!provider.sloUrl?.trim()) {
        throw new AuthServiceError(
          400,
          "slo_not_configured",
          "Configure sloUrl (IdP Single Logout URL) before responding to IdP-initiated logout.",
        );
      }
      let responseUrl: string;
      try {
        responseUrl = await buildSamlLogoutResponseUrl(provider, acs, sloCallback, profile, relayState, true);
      } catch (error) {
        throw new AuthServiceError(
          400,
          "saml_logout_failed",
          error instanceof Error ? `Could not build SAML logout response: ${error.message}` : "Could not build SAML logout response.",
        );
      }
      return { redirectUrl: responseUrl, loggedOut: true, idpInitiated: true, revokedSessions };
    }
    const state = relayState ? this.store.consumeLoginState(relayState) : undefined;
    const returnTo =
      state && state.providerId === provider.id ? state.returnTo : sanitizeReturnTo(null, `${this.basePath}/`);
    return { redirectUrl: returnTo, loggedOut: true, idpInitiated: false, revokedSessions: 0 };
  }

  async completeLogin(
    providerId: string,
    request: Request,
    params: {
      code?: string;
      state?: string;
      error?: string;
      errorDescription?: string;
      samlResponse?: string;
      relayState?: string;
    },
  ): Promise<LoginResult> {
    const provider = this.store.getProvider(providerId);
    if (!provider || !provider.enabled) throw new AuthServiceError(404, "provider_not_found", "This sign-in provider is not available.");
    if (params.error) {
      throw new AuthServiceError(400, "login_failed", params.errorDescription || `Sign-in failed: ${params.error}.`);
    }
    if (provider.type === "saml") {
      const relayState = (params.relayState ?? params.state ?? "").trim();
      if (!relayState) throw new AuthServiceError(400, "invalid_state", "The SAML sign-in response is missing its RelayState.");
      const loginState = this.store.consumeLoginState(relayState);
      if (!loginState || loginState.providerId !== providerId) {
        throw new AuthServiceError(400, "invalid_state", "The SAML sign-in request expired or is invalid. Start again.");
      }
      if (Date.parse(loginState.expiresAt) <= this.clock().getTime()) {
        throw new AuthServiceError(400, "expired_state", "The SAML sign-in request expired. Start again.");
      }
      const samlResponse = typeof params.samlResponse === "string" ? params.samlResponse.trim() : "";
      if (!samlResponse) {
        throw new AuthServiceError(400, "missing_saml_response", "The SAML sign-in response did not include a SAMLResponse.");
      }
      let claims: ProviderIdentityClaims;
      try {
        claims = await validateSamlPostResponse(provider, this.redirectUri(request, provider.id), samlResponse, this.store);
      } catch (error) {
        throw new AuthServiceError(
          400,
          "saml_validation_failed",
          error instanceof Error ? `SAML sign-in could not be verified: ${error.message}` : "SAML sign-in could not be verified.",
        );
      }
      const row = this.upsertProviderUser(provider.id, claims);
      const session = this.issueSession(row.id);
      return { token: session.token, user: session.user, returnTo: loginState.returnTo };
    }
    if (!params.state) throw new AuthServiceError(400, "invalid_state", "The sign-in response is missing its state.");
    const loginState = this.store.consumeLoginState(params.state);
    if (!loginState || loginState.providerId !== providerId) {
      throw new AuthServiceError(400, "invalid_state", "The sign-in request expired or is invalid. Start again.");
    }
    if (Date.parse(loginState.expiresAt) <= this.clock().getTime()) {
      throw new AuthServiceError(400, "expired_state", "The sign-in request expired. Start again.");
    }
    if (!params.code) throw new AuthServiceError(400, "missing_code", "The sign-in response did not include an authorization code.");
    const endpoints = await resolveProviderEndpoints(provider, this.fetchImpl);
    const tokens = await exchangeAuthorizationCode(
      provider,
      endpoints,
      {
        code: params.code,
        redirectUri: this.redirectUri(request, provider.id),
        ...(loginState.codeVerifier ? { codeVerifier: loginState.codeVerifier } : {}),
      },
      this.fetchImpl,
    );
    let claims: ProviderIdentityClaims;
    if (tokens.idToken) {
      claims = await verifyIdentityToken(provider, endpoints, tokens.idToken, loginState.nonce, this.fetchImpl);
    } else if (tokens.accessToken) {
      claims = await fetchUserInfoClaims(endpoints, tokens.accessToken, this.fetchImpl);
    } else {
      throw new AuthServiceError(400, "login_failed", "The identity provider did not return an identity token.");
    }
    const row = this.upsertProviderUser(provider.id, claims);
    const session = this.issueSession(row.id);
    return { token: session.token, user: session.user, returnTo: loginState.returnTo };
  }

  // ---- Authorization ----

  private subjectMatches(user: AuthUser, grant: GrantRow): boolean {
    if (grant.subjectType === "user") return grant.subjectId === user.id;
    if (grant.subjectType === "team") return user.teams.includes(grant.subjectId);
    return false;
  }

  can(
    user: AuthUser | null,
    permission: string,
    scope?: { formId?: string; containerId?: string | null },
  ): boolean {
    if (user?.globalAdmin) return true;
    const targets: Array<{ type: PermissionScopeType; id: string }> = [{ type: "global", id: GLOBAL_SCOPE_ID }];
    if (scope?.formId) {
      targets.push({ type: "form", id: scope.formId });
      const settings = this.store.getFormSettings(scope.formId);
      if (settings.containerId) targets.push({ type: "container", id: settings.containerId });
    }
    if (scope?.containerId) targets.push({ type: "container", id: scope.containerId });
    for (const grant of this.store.listGrants()) {
      if (!targets.some((target) => target.type === grant.scopeType && target.id === grant.scopeId)) continue;
      if (user === null) {
        // Anonymous visitors only receive grants made to the built-in Anonymous Users team.
        if (grant.subjectType !== "team" || grant.subjectId !== BUILT_IN_TEAM_IDS.anonymous) continue;
      } else if (!this.subjectMatches(user, grant)) {
        continue;
      }
      if (permissionMatches(grant.permission, permission)) return true;
    }
    return false;
  }

  // ---- Users ----

  listUsersDetailed(): AdminUserDetail[] {
    return this.store.listUsers().map((row) => this.adminUserDetail(row));
  }

  updateUser(
    id: string,
    input: { displayName?: string; email?: string | null; disabled?: boolean; globalAdmin?: boolean },
  ): AdminUserDetail {
    const row = this.store.getUser(id);
    if (!row) throw new AuthServiceError(404, "user_not_found", "The user was not found.");
    const displayName = input.displayName?.trim();
    if (displayName !== undefined && displayName === "") {
      throw new AuthServiceError(400, "invalid_name", "A display name is required.");
    }
    this.store.updateUser(
      id,
      {
        ...(displayName !== undefined ? { displayName: displayName.slice(0, 120) } : {}),
        ...(input.email !== undefined ? { email: input.email ? input.email.trim().toLowerCase() : null } : {}),
        ...(input.disabled !== undefined ? { disabled: input.disabled } : {}),
      },
      this.now(),
    );
    if (input.globalAdmin === true) this.store.addTeamMember(BUILT_IN_TEAM_IDS.globalAdmin, id);
    else if (input.globalAdmin === false) this.store.removeTeamMember(BUILT_IN_TEAM_IDS.globalAdmin, id);
    return this.adminUserDetail(this.store.getUser(id)!);
  }

  // ---- Teams ----

  private teamView(team: TeamRow): AdminTeam {
    const users = new Map(this.store.listUsers().map((user) => [user.id, user]));
    const explicitMemberIds = team.builtIn === BUILT_IN_TEAM_IDS.authenticated || team.builtIn === BUILT_IN_TEAM_IDS.anonymous
      ? []
      : this.store.getTeamMemberIds(team.id);
    return {
      id: team.id,
      name: team.name,
      description: team.description,
      builtIn: team.builtIn,
      memberIds: explicitMemberIds,
      members: explicitMemberIds
        .map((memberId) => users.get(memberId))
        .filter((user): user is AuthUserRow => Boolean(user))
        .map((user) => ({
          id: user.id,
          displayName: user.displayName,
          ...(user.email ? { email: user.email } : {}),
        })),
      implicitEnabled: team.implicitEnabled,
      implicitProviderIds: [...team.implicitProviderIds],
      ...(team.implicitRoleClaim ? { implicitRoleClaim: team.implicitRoleClaim } : {}),
      createdAt: team.createdAt,
      updatedAt: team.updatedAt,
    };
  }

  listTeamsDetailed(): AdminTeam[] {
    const order = new Map<string, number>([
      [BUILT_IN_TEAM_IDS.globalAdmin, 0],
      [BUILT_IN_TEAM_IDS.authenticated, 1],
      [BUILT_IN_TEAM_IDS.anonymous, 2],
    ]);
    return this.store
      .listTeams()
      .map((team) => this.teamView(team))
      .sort((a, b) => {
        const aOrder = a.builtIn ? order.get(a.builtIn) ?? 50 : 100;
        const bOrder = b.builtIn ? order.get(b.builtIn) ?? 50 : 100;
        return aOrder - bOrder || a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      });
  }

  upsertTeam(input: {
    id?: string;
    name?: string;
    description?: string;
    memberIds?: string[];
    implicitEnabled?: boolean;
    implicitProviderIds?: string[];
    implicitRoleClaim?: string | null;
  }): AdminTeam {
    const existing = input.id ? this.store.getTeam(input.id) : undefined;
    if (input.id && !existing) throw new AuthServiceError(404, "team_not_found", "The team was not found.");
    if (existing && (existing.builtIn === BUILT_IN_TEAM_IDS.authenticated || existing.builtIn === BUILT_IN_TEAM_IDS.anonymous)) {
      throw new AuthServiceError(400, "team_builtin", "This built-in team is managed automatically and cannot be edited.");
    }
    const fixedBuiltIn = existing?.builtIn ?? null;
    const name = (input.name ?? existing?.name ?? "").trim();
    if (!name && fixedBuiltIn === null) throw new AuthServiceError(400, "invalid_team", "A team name is required.");
    const id = (input.id ?? slugify(name)).trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(id)) {
      throw new AuthServiceError(400, "invalid_team_id", "Team IDs use lowercase letters, numbers, hyphens and underscores.");
    }
    if (!existing && Object.values(BUILT_IN_TEAM_IDS).includes(id as BuiltInTeamKey)) {
      throw new AuthServiceError(400, "invalid_team_id", "This team ID is reserved for a built-in team.");
    }
    const memberIds = input.memberIds === undefined ? (existing ? this.store.getTeamMemberIds(existing.id) : []) : [...new Set(input.memberIds)];
    for (const userId of memberIds) {
      if (!this.store.getUser(userId)) throw new AuthServiceError(400, "invalid_member", "One of the selected users does not exist.");
    }
    const providers = new Map(this.store.listProviders().map((provider) => [provider.id, provider]));
    const isGlobalAdminTeam = fixedBuiltIn === BUILT_IN_TEAM_IDS.globalAdmin;
    const implicitEnabled = isGlobalAdminTeam ? false : (input.implicitEnabled ?? existing?.implicitEnabled ?? false);
    const implicitProviderIds = isGlobalAdminTeam
      ? []
      : (input.implicitProviderIds ?? existing?.implicitProviderIds ?? []);
    for (const providerId of implicitProviderIds) {
      if (!providers.has(providerId)) throw new AuthServiceError(400, "invalid_provider", "One of the selected identity providers does not exist.");
    }
    const implicitRoleClaim = isGlobalAdminTeam
      ? undefined
      : input.implicitRoleClaim !== undefined
        ? (input.implicitRoleClaim?.trim() || undefined)
        : existing?.implicitRoleClaim;
    const now = this.now();
    const description = (input.description ?? existing?.description ?? "").trim().slice(0, 500);
    const storedName = fixedBuiltIn ? (existing?.name ?? name) : name.slice(0, 120);
    let saved: TeamRow;
    if (existing) {
      this.store.updateTeam(existing.id, {
        name: storedName,
        description,
        implicitEnabled,
        implicitProviderIds,
        ...(implicitRoleClaim ? { implicitRoleClaim } : {}),
        now,
      });
      saved = this.store.getTeam(existing.id)!;
    } else {
      saved = this.store.createTeam({
        id,
        name: storedName,
        description,
        builtIn: null,
        implicitEnabled,
        implicitProviderIds,
        ...(implicitRoleClaim ? { implicitRoleClaim } : {}),
        now,
      });
    }
    if (!fixedBuiltIn || fixedBuiltIn === BUILT_IN_TEAM_IDS.globalAdmin) {
      if (input.memberIds !== undefined || !existing) this.store.setTeamMembers(saved.id, memberIds);
    }
    return this.listTeamsDetailed().find((team) => team.id === saved.id)!;
  }

  deleteTeam(id: string): void {
    const team = this.store.getTeam(id);
    if (!team) throw new AuthServiceError(404, "team_not_found", "The team was not found.");
    if (team.builtIn) throw new AuthServiceError(400, "team_builtin", "Built-in teams cannot be deleted.");
    this.store.deleteTeam(id);
  }

  // ---- Containers ----

  private grantView(grant: GrantRow): PermissionGrant {
    let subjectLabel: string | undefined;
    if (grant.subjectType === "user") subjectLabel = this.store.getUser(grant.subjectId)?.displayName;
    else if (grant.subjectType === "team") subjectLabel = this.store.getTeam(grant.subjectId)?.name;
    return {
      id: grant.id,
      scopeType: grant.scopeType,
      scopeId: grant.scopeId,
      subjectType: grant.subjectType,
      subjectId: grant.subjectId,
      ...(subjectLabel ? { subjectLabel } : {}),
      permission: grant.permission,
      createdAt: grant.createdAt,
    };
  }

  listGrants(scopeType: PermissionScopeType, scopeId: string): PermissionGrant[] {
    return this.store.listGrantsForScope(scopeType, scopeId).map((grant) => this.grantView(grant));
  }

  getGrant(id: string): PermissionGrant | undefined {
    const grant = this.store.getGrant(id);
    return grant ? this.grantView(grant) : undefined;
  }

  listContainersDetailed(): AdminContainer[] {
    return this.store.listContainers().map((container) => ({
      ...container,
      themeId: container.themeId ?? null,
      themePlaceholders: container.themePlaceholders ?? {},
      formCount: this.store.countFormsInContainer(container.id),
      grants: this.listGrants("container", container.id),
    }));
  }

  private normaliseThemePlaceholders(input: unknown): Record<string, string> {
    const output: Record<string, string> = {};
    if (!input || typeof input !== "object" || Array.isArray(input)) return output;
    for (const [rawKey, rawValue] of Object.entries(input as Record<string, unknown>)) {
      const key = rawKey.trim();
      if (!/^[a-zA-Z0-9_.-]+$/.test(key)) {
        throw new AuthServiceError(400, "invalid_theme_placeholder", `Theme placeholder name "${rawKey}" is not valid.`);
      }
      if (typeof rawValue !== "string") {
        throw new AuthServiceError(400, "invalid_theme_placeholder", `Theme placeholder "${key}" must be a string.`);
      }
      output[key] = rawValue.trim().slice(0, 500);
    }
    return output;
  }

  private requireThemeOrNull(themeId: string | null | undefined): void {
    if (themeId === undefined || themeId === null || themeId === "") return;
    if (!this.getThemeRecord(themeId)) {
      throw new AuthServiceError(400, "invalid_theme", "The selected theme was not found.");
    }
  }

  // ---- Themes ----

  listThemes(): AdminTheme[] {
    const formUsage = new Map<string, number>();
    const groupUsage = new Map<string, number>();
    for (const settings of this.store.listFormSettings()) {
      if (settings.themeId) formUsage.set(settings.themeId, (formUsage.get(settings.themeId) ?? 0) + 1);
    }
    for (const container of this.store.listContainers()) {
      if (container.themeId) groupUsage.set(container.themeId, (groupUsage.get(container.themeId) ?? 0) + 1);
    }
    const view = (theme: CrownFormsTheme): AdminTheme => ({
      ...theme,
      usage: {
        forms: formUsage.get(theme.id) ?? 0,
        groups: groupUsage.get(theme.id) ?? 0,
      },
    });
    return [view(DEFAULT_GDS_THEME), ...this.store.listThemes().map((row) => view(normaliseTheme(row.theme, { id: row.id })))];
  }

  getThemeRecord(id: string): CrownFormsTheme | undefined {
    if (id === DEFAULT_THEME_ID) return DEFAULT_GDS_THEME;
    const row = this.store.getTheme(id);
    return row ? normaliseTheme(row.theme, { id: row.id }) : undefined;
  }

  upsertTheme(input: Record<string, unknown> & { id?: string }): AdminTheme {
    const requestedId =
      typeof input.id === "string" && input.id.trim() !== "" ? input.id.trim() : crypto.randomUUID();
    const safeId = requestedId.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
    if (!safeId) throw new AuthServiceError(400, "invalid_theme", "A theme ID is required.");
    if (safeId === DEFAULT_THEME_ID) {
      throw new AuthServiceError(400, "built_in_theme", "The default GDS theme cannot be overwritten. Create a custom theme instead.");
    }
    const rawName = typeof input.name === "string" ? input.name.trim() : "";
    if (!rawName) throw new AuthServiceError(400, "invalid_theme", "A theme name is required.");
    const existing = this.store.getTheme(safeId);
    if (existing && !input.id) {
      // Generated IDs are unique; this is only defensive.
      throw new AuthServiceError(400, "invalid_theme", "A theme with that ID already exists.");
    }
    const now = this.now();
    const theme = normaliseTheme(
      {
        ...(existing ? existing.theme : {}),
        ...input,
        id: safeId,
        name: rawName,
      },
      { id: safeId },
    );
    this.store.upsertTheme(theme, now);
    return this.listThemes().find((candidate) => candidate.id === safeId)!;
  }

  deleteTheme(id: string): void {
    if (id === DEFAULT_THEME_ID) {
      throw new AuthServiceError(400, "built_in_theme", "The default GDS theme cannot be deleted.");
    }
    if (!this.store.deleteTheme(id)) {
      throw new AuthServiceError(404, "theme_not_found", "The theme was not found.");
    }
  }

  // ---- Containers ----

  upsertContainer(input: {
    id?: string;
    name: string;
    description?: string;
    themeId?: string | null;
    themePlaceholders?: unknown;
  }): AdminContainer {
    const name = input.name.trim();
    if (!name) throw new AuthServiceError(400, "invalid_container", "A container name is required.");
    const now = this.now();
    let containerId = input.id;
    const existing = containerId ? this.store.getContainer(containerId) : undefined;
    if (containerId && !existing) throw new AuthServiceError(404, "container_not_found", "The container was not found.");
    this.requireThemeOrNull(input.themeId);
    const themeId =
      input.themeId === undefined
        ? existing?.themeId ?? null
        : input.themeId === null || input.themeId === ""
          ? null
          : input.themeId;
    const themePlaceholders =
      input.themePlaceholders === undefined
        ? existing?.themePlaceholders
        : this.normaliseThemePlaceholders(input.themePlaceholders);
    const description = (input.description ?? existing?.description ?? "").trim().slice(0, 500);
    if (containerId) {
      this.store.updateContainer(containerId, {
        name: name.slice(0, 120),
        description,
        themeId,
        ...(themePlaceholders !== undefined ? { themePlaceholders } : {}),
        now,
      });
    } else {
      containerId = this.store.createContainer({
        name: name.slice(0, 120),
        description,
        themeId,
        ...(themePlaceholders !== undefined ? { themePlaceholders } : {}),
        now,
      }).id;
    }
    return this.listContainersDetailed().find((container) => container.id === containerId)!;
  }

  deleteContainer(id: string): void {
    if (!this.store.getContainer(id)) throw new AuthServiceError(404, "container_not_found", "The container was not found.");
    this.store.deleteContainer(id);
  }

  addGrant(input: PermissionGrantInput): PermissionGrant {
    if (input.scopeType !== "global" && input.scopeType !== "container" && input.scopeType !== "form") {
      throw new AuthServiceError(400, "invalid_scope", "Scope type must be global, container or form.");
    }
    const scopeId = input.scopeType === "global" ? GLOBAL_SCOPE_ID : input.scopeId.trim();
    if (input.scopeType === "global" && input.scopeId !== GLOBAL_SCOPE_ID) {
      throw new AuthServiceError(400, "invalid_scope", "Global grants use the 'global' scope ID.");
    }
    if (input.scopeType === "container" && !this.store.getContainer(scopeId)) {
      throw new AuthServiceError(400, "invalid_scope", "The container was not found.");
    }
    if (input.scopeType === "form" && !scopeId) {
      throw new AuthServiceError(400, "invalid_scope", "A form ID is required.");
    }
    if (input.subjectType !== "user" && input.subjectType !== "team") {
      throw new AuthServiceError(400, "invalid_subject", "Subject type must be user or team.");
    }
    if (input.subjectType === "user" && !this.store.getUser(input.subjectId)) {
      throw new AuthServiceError(400, "invalid_subject", "The selected user was not found.");
    }
    if (input.subjectType === "team" && input.subjectId === BUILT_IN_TEAM_IDS.globalAdmin) {
      throw new AuthServiceError(
        400,
        "invalid_subject",
        "Global Admin implicitly has every permission and cannot be a grant subject.",
      );
    }
    if (input.subjectType === "team" && !this.store.getTeam(input.subjectId)) {
      throw new AuthServiceError(400, "invalid_subject", "The selected team was not found.");
    }
    if (!isKnownPermission(input.permission)) {
      throw new AuthServiceError(400, "invalid_permission", "Choose a valid permission.");
    }
    if (!isPermissionAllowedAtScope(input.permission, input.scopeType)) {
      throw new AuthServiceError(400, "invalid_permission", "That permission cannot be granted at this scope.");
    }
    const grant = this.store.addGrant({ ...input, scopeId, now: this.now() });
    return this.grantView(grant);
  }

  deleteGrant(id: string): void {
    if (!this.store.deleteGrant(id)) throw new AuthServiceError(404, "grant_not_found", "The permission grant was not found.");
  }

  accessMeta(): AccessMeta {
    return {
      users: this.store.listUsers().map((user) => ({
        id: user.id,
        displayName: user.displayName,
        ...(user.email ? { email: user.email } : {}),
      })),
      teams: this.store.listTeams().map((team) => ({ id: team.id, name: team.name, builtIn: team.builtIn })),
      containers: this.store
        .listContainers()
        .map((container) => ({ id: container.id, name: container.name, themeId: container.themeId ?? null })),
      themes: this.listThemes().map((theme) => ({
        id: theme.id,
        name: theme.name,
        ...(theme.description ? { description: theme.description } : {}),
        builtIn: theme.builtIn === true,
      })),
      providers: this.store.listProviders().map((provider) => ({
        id: provider.id,
        label: provider.label,
        type: provider.type,
        enabled: provider.enabled,
      })),
      permissions: [...PERMISSIONS],
    };
  }

  // ---- Form access settings ----

  getFormSettings(formId: string): AdminFormAccessSettings {
    const settings = this.store.getFormSettings(formId);
    return {
      formId,
      containerId: settings.containerId,
      themeId: settings.themeId ?? null,
      themePlaceholders: settings.themePlaceholders ?? {},
      captcha: settings.captcha,
      ...(settings.updatedAt ? { updatedAt: settings.updatedAt } : {}),
    };
  }

  private normaliseFormCaptchaSettings(value: unknown): FormCaptchaSettings {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new AuthServiceError(
        400,
        "invalid_captcha_settings",
        'CAPTCHA settings must be an object with mode "inherit", "on" or "off".',
      );
    }
    const record = value as Record<string, unknown>;
    if (record.mode !== "inherit" && record.mode !== "on" && record.mode !== "off") {
      throw new AuthServiceError(
        400,
        "invalid_captcha_settings",
        'CAPTCHA mode must be "inherit", "on" or "off".',
      );
    }
    const protect: Array<"session" | "submit"> = [];
    if (record.protect !== undefined) {
      if (!Array.isArray(record.protect)) {
        throw new AuthServiceError(400, "invalid_captcha_settings", "CAPTCHA protect must be an array of session/submit actions.");
      }
      for (const entry of record.protect) {
        if (entry !== "session" && entry !== "submit") {
          throw new AuthServiceError(400, "invalid_captcha_settings", 'CAPTCHA protect actions must be "session" or "submit".');
        }
        if (!protect.includes(entry)) protect.push(entry);
      }
    }
    if (record.mode === "on") {
      return { mode: "on", protect: protect.length > 0 ? protect : ["session"] };
    }
    return { mode: record.mode, protect: [] };
  }

  setFormSettings(
    formId: string,
    input: {
      containerId?: string | null;
      themeId?: string | null;
      themePlaceholders?: unknown;
      captcha?: unknown;
    },
  ): AdminFormAccessSettings {
    const current = this.store.getFormSettings(formId);
    const containerId = input.containerId === undefined ? current.containerId : input.containerId;
    if (containerId !== null && !this.store.getContainer(containerId)) {
      throw new AuthServiceError(400, "invalid_container", "The selected container was not found.");
    }
    this.requireThemeOrNull(input.themeId);
    const themeId =
      input.themeId === undefined
        ? current.themeId ?? null
        : input.themeId === null || input.themeId === ""
          ? null
          : input.themeId;
    const themePlaceholders =
      input.themePlaceholders === undefined
        ? current.themePlaceholders ?? {}
        : this.normaliseThemePlaceholders(input.themePlaceholders);
    const captcha =
      input.captcha === undefined ? current.captcha : this.normaliseFormCaptchaSettings(input.captcha);
    this.store.setFormSettings(formId, {
      containerId,
      themeId,
      themePlaceholders,
      captcha,
      now: this.now(),
    });
    return this.getFormSettings(formId);
  }

  ensureFormSettings(formId: string): void {
    this.store.ensureFormSettings(formId, this.now());
  }

  isAnonymousAllowed(formId: string): boolean {
    return this.can(null, "forms.complete", { formId });
  }

  formSettingsMap(): Map<string, AdminFormAccessSettings> {
    const map = new Map<string, AdminFormAccessSettings>();
    for (const settings of this.store.listFormSettings()) {
      map.set(settings.formId, {
        formId: settings.formId,
        containerId: settings.containerId,
        themeId: settings.themeId ?? null,
        themePlaceholders: settings.themePlaceholders ?? {},
        captcha: settings.captcha,
        ...(settings.updatedAt ? { updatedAt: settings.updatedAt } : {}),
      });
    }
    return map;
  }

  containerNames(): Map<string, string> {
    return new Map(this.store.listContainers().map((container) => [container.id, container.name]));
  }
}
