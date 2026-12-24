import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  FormEngine,
  buildThemeContext,
  caseStatusLabel,
  getCaseAutomationConfig,
  formatMinorUnits,
  fromMinorUnits,
  paymentActionTriggerForStatus,
  renderAuthoritativeView,
  resolvePaymentAdapter,
  resolvePaymentFieldConfig,
  resolveTheme,
  DEFAULT_GDS_THEME,
  captchaProviderScriptUrl,
  normalizeCaptchaProvider,
  toMinorUnits,
  toPublicFormDefinition,
  verifyCaptchaToken,
  verifyPaymentWebhookSignature,
  type AuthoritativeSessionRecord,
  type CaptchaVerifyResult,
  type FormAction,
  type FormDefinition,
  type FormSubmitPayload,
  type PaymentActionTrigger,
  type PaymentAdapter,
  type PaymentIntentInput,
  type PaymentProviderConfig,
  type PaymentStatus,
  type ResolvedTheme,
  type ThemePlaceholderValues,
} from "@crownforms/core";
import {
  FormAuthorityService,
  createFormAuthorityFetchHandler,
  createStructuredLogger,
  formatTraceparent,
  type CrownFormsLogger,
  type CrownFormsLoggingOptions,
  type FormAuthorityHttpHandler,
  type FormAuthorityHttpOptions,
  type FormAuthorityOutboxEvent,
  type FormAuthorityServiceOptions,
  type FormUploadOptions,
  type PublishedFormVersion,
} from "@crownforms/server";
import {
  SqliteFormAuthorityStore,
  type SqliteCompatibleDatabase,
  type SqliteFormAuthorityStoreOptions,
} from "./sqlite-store";
import { PostgresSyncDatabase } from "./postgres-database";
import { createAdminApiHandler, type AdminApiHandler } from "./admin-api";
import { SqliteAuthStore } from "./auth-store";
import { ResumeTokenStore } from "./resume";
import { OAuth2ConnectionStore } from "./oauth2";
import { PaymentStore, type StoredPaymentIntent } from "./payments";
import { DesignerDraftStore } from "./designer-drafts";
import { PiiPolicyStore } from "./pii";
import { AnalyticsRollupStore } from "./analytics-rollups";
import {
  ExportScheduleStore,
  computeNextExportRun,
  runExportSchedule,
  type ExportRun,
  type ExportSchedule,
} from "./exports";
import {
  HostCaseStore,
  extractCaseContactEmail,
  normalizeCaseEscalationSteps,
  type CaseDetail,
  type CaseEscalationStep,
} from "./cases";
import {
  EmailOutboxStore,
  processEmailOutboxOnce,
  type EmailOutboxInput,
  type EmailOutboxRecord,
} from "./email-outbox";
import type { SmtpMessage } from "./smtp";
import {
  EventSubscriptionStore,
  processEventDeliveriesOnce,
  type EventType,
} from "./event-subscriptions";
import { createScimHandler, type ScimHandler, type ScimOptions } from "./scim";
import { MfaError, MfaService, type MfaOptions, type MfaPolicyOptions } from "./mfa";
import { PasskeyService } from "./passkeys";
import type { LdapClientFactory } from "./ldap";
import { AuthService, AuthServiceError, sanitizeReturnTo } from "./auth-service";
import type { FormCaptchaSettings, IdentityProviderInput } from "./auth-types";
import type { PublicAuthInfo } from "./auth-types";
import { createExamplesCorpus } from "./examples-corpus";
import type { AdminBackupResponse } from "./admin-types";
import {
  HostResourceStore,
  createHostActionExecutor,
  createHostLookupAdapter,
  type ActionConnectorRecord,
  type ActionEventContext,
  type ActionPaymentContext,
  type ActionRuntimeContext,
} from "./resources";
import {
  FixedWindowRateLimiter,
  HostAuditLog,
  baselineSecurityHeaders,
  checkRequestOrigin,
  rateLimitBucket,
  type RateLimitBucket,
  type HostRateLimitRule,
  type HostSecurityOptions,
} from "./security";

export interface CrownFormsOutboxOptions {
  autoStart?: boolean;
  intervalMs?: number;
  batchSize?: number;
  leaseMs?: number;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export interface CrownFormsRetentionOptions {
  autoStart?: boolean;
  intervalMs?: number;
  /** Inactive draft session max age; false disables draft pruning. Default 7 days. */
  draftMaxAgeMs?: number | false;
  /** Submitted session max age; false (default) keeps submitted sessions. */
  submittedMaxAgeMs?: number | false;
  /**
   * Raw submission record max age. When set, pruned submissions are rolled up
   * into `analytics_daily_rollups` first so aggregate analytics keep history.
   * false (default) keeps submission history.
   */
  submissionsMaxAgeMs?: number | false;
}

export interface CrownFormsScheduledExportOptions {
  /** Start the interval worker when the host is created (default true). */
  autoStart?: boolean;
  /** Scheduler poll interval in milliseconds (default 60 000). */
  intervalMs?: number;
  /** Directory where scheduled/saved export files are written (default `exports/` beside the SQLite DB or cwd). */
  directory?: string;
}

export interface CrownFormsWebhookOptions {
  /** Start the webhook delivery worker when the host is created (default true). */
  autoStart?: boolean;
  /** Worker poll interval in milliseconds (default 5000). */
  intervalMs?: number;
  /** Allow localhost/private addresses for webhook targets (tests/private networks; default false). */
  allowPrivate?: boolean;
  /** Per-delivery HTTP timeout in milliseconds (default 10 000). */
  timeoutMs?: number;
  /** Maximum attempts before a delivery is marked failed (default 5). */
  maxAttempts?: number;
  /** Initial retry delay in milliseconds (default 60 000, exponential backoff). */
  baseDelayMs?: number;
  /** Maximum retry delay in milliseconds (default 1 hour). */
  maxDelayMs?: number;
  /** Lease duration for processing deliveries (default 30 000). */
  leaseMs?: number;
  /** Deliveries processed per poll (default 20). */
  batchSize?: number;
  /** Custom fetch implementation for tests/proxies. */
  fetch?: typeof fetch;
}

export interface CrownFormsEmailOptions {
  /** Email action connector id/name/alias used for automatic notifications (default: first enabled email connector). */
  connector?: string;
  from?: string;
  replyTo?: string;
  /** Public base URL used in emailed links (e.g. https://forms.example.gov.uk); defaults to relative links. */
  baseUrl?: string;
  /** Start the email outbox worker when the host is created (default true). */
  autoStart?: boolean;
  /** Worker poll interval in milliseconds (default 5000). */
  intervalMs?: number;
  /** Maximum attempts before an email is marked failed (default 5). */
  maxAttempts?: number;
  /** Initial retry delay in milliseconds (default 60 000, exponential backoff). */
  baseDelayMs?: number;
  /** Maximum retry delay in milliseconds (default 1 hour). */
  maxDelayMs?: number;
  /** Lease duration for processing records (default 30 000). */
  leaseMs?: number;
  /** Emails processed per poll (default 20). */
  batchSize?: number;
  /** Custom mail sender for tests/proxies (default `sendSmtpMessage`). */
  sendMail?: (message: SmtpMessage) => Promise<void>;
}

export interface CrownFormsCaseAutomationOptions {
  /** Start the SLA escalation worker when the host is created (default true). */
  autoStart?: boolean;
  /** SLA poll interval in milliseconds (default 60 000). */
  intervalMs?: number;
  /** Optional staff email for SLA escalations when a case has no email assignee. */
  escalationEmail?: string;
  /** Default escalation note recorded on the case timeline and notification. */
  escalationNote?: string;
  /**
   * Ordered multi-step SLA escalation policy. Each step fires once when the
   * case reaches `slaDueAt + dueOffsetMinutes`. Omitted = single legacy step
   * at due time raising low/normal priority to high.
   */
  escalationSteps?: CaseEscalationStep[];
}

export interface CrownFormsCaptchaOptions {
  /** Set false to disable CAPTCHA without removing configuration. */
  enabled?: boolean;
  /** turnstile | recaptcha | hcaptcha | mock */
  provider: string;
  /** Public site key embedded in the browser widget. */
  siteKey: string;
  /** Server-side verification secret (required for non-mock providers unless `verify` is supplied). */
  secret?: string;
  /** Override the provider siteverify URL (proxy/tests). */
  verifyUrl?: string;
  /** Optional expected hostname to reject tokens issued for other sites. */
  expectedHostname?: string;
  /** Optional expected action (Turnstile/reCAPTCHA v3). */
  expectedAction?: string;
  /** Optional minimum score for score-based providers (reCAPTCHA v3). */
  minScore?: number;
  /** Default true: enforce tokens on protected API actions. */
  required?: boolean;
  /** API actions protected by CAPTCHA (default ["session"]). */
  protect?: Array<"session" | "submit">;
  /** Request header carrying the CAPTCHA token (default "x-crownforms-captcha"). */
  tokenHeader?: string;
  /** Override the widget script URL (self-hosted/proxy/CSP). */
  scriptUrl?: string;
  /** Verification request timeout in ms (default 8000). */
  timeoutMs?: number;
  /** Optional fetch implementation for provider verification (tests/proxies). */
  fetch?: typeof fetch;
  /** Optional custom verification hook (takes precedence over provider HTTP verification). */
  verify?: (input: {
    token: string;
    remoteIp?: string;
    action: "session" | "submit";
    formId?: string;
  }) => Promise<boolean | CaptchaVerifyResult> | boolean | CaptchaVerifyResult;
}

export interface CrownFormsMfaOptions extends MfaOptions, MfaPolicyOptions {
  /** Set false to disable MFA without removing configuration. */
  enabled?: boolean;
  /** WebAuthn relying party ID for passkeys (defaults to the admin request hostname). */
  passkeyRpId?: string;
  /** WebAuthn relying party name shown by authenticators (defaults to the MFA issuer or "CrownForms"). */
  passkeyRpName?: string;
  /** Expected WebAuthn origin, e.g. https://forms.example.gov.uk (defaults to the admin request origin). */
  passkeyOrigin?: string;
  /** Maximum passkeys per user (default 10). */
  maxPasskeysPerUser?: number;
  /** Attestation conveyance requested during registration: none (default), direct or enterprise. */
  passkeyAttestationType?: "none" | "direct" | "enterprise";
  /** Optional allow-list of authenticator AAGUIDs accepted during passkey registration. */
  passkeyAllowedAaguids?: string[];
  /** Optional allow-list of attestation formats accepted during passkey registration (e.g. packed, tpm, none). */
  passkeyAllowedAttestationFormats?: string[];
}

export interface CrownFormsPaymentsOptions {
  /** Payment provider used when an intent request omits `provider` (default "sandbox"). */
  defaultProvider?: string;
  /** Provider credentials/options keyed by provider id (for example stripe, govuk-pay, gocardless). */
  providers?: Record<string, PaymentProviderConfig>;
  /** Custom adapters keyed by provider id; overrides/adds to the built-in sandbox, GOV.UK Pay, Stripe and GoCardless adapters. */
  adapters?: Record<string, PaymentAdapter>;
  /** Optional fetch implementation for provider API calls (tests/proxies). */
  fetch?: typeof fetch;
}

export interface CrownFormsResumeOptions {
  /** Save-and-resume magic link lifetime in milliseconds (default 7 days). */
  ttlMs?: number;
  /** Include the generated resume URL in the `/resume/request` response (default true for built-in UX). */
  exposeLink?: boolean;
  /** Optional delivery hook (for example send an email) called when a resume link is requested. */
  onResumeRequest?: (info: {
    formId: string;
    sessionId: string;
    email: string;
    resumeUrl: string;
    expiresAt: string;
    token: string;
  }) => Promise<void> | void;
}

export interface CrownFormsAuthOptions {
  /** Session cookie name for signed-in users (default "crownforms_session"). */
  cookieName?: string;
  /** Session lifetime in milliseconds (default 7 days). */
  sessionTtlMs?: number;
  /** Force the Secure cookie attribute (auto-detected from HTTPS/forwarded proto otherwise). */
  secureCookies?: boolean;
  /** Seed/update configurable identity providers from host configuration. */
  providers?: IdentityProviderInput[];
  /** Emails automatically added to the built-in Global Admin team when they sign in. */
  globalAdminEmails?: string[];
  /** Custom fetch implementation for provider discovery/token requests (tests/proxies). */
  fetch?: typeof fetch;
}

export interface CrownFormsPostgresOptions {
  /** PostgreSQL connection string; ignored when `database` or `pglite` is supplied. */
  connectionString?: string;
  /** Enable TLS for the PostgreSQL connection. */
  ssl?: boolean;
  /** TLS certificate verification (default true when `ssl` is enabled). */
  rejectUnauthorized?: boolean;
  /** Pre-created synchronous database bridge (tests/advanced integrations). */
  database?: SqliteCompatibleDatabase;
  /** Use an embedded PGlite database (tests/development; not for production). */
  pglite?: boolean;
  pgliteDataDir?: string;
  /** Per-request worker timeout in milliseconds (default 30 000). */
  timeoutMs?: number;
}

export interface CrownFormsHostOptions {
  /**
   * SQLite database path (or ":memory:"). Ignored when `postgres` is supplied.
   * Defaults to ":memory:" when `postgres` is configured.
   */
  databasePath?: string;
  /**
   * Run the whole default host (authority + auth/access/theme/payment/resume/
   * audit/designer-draft/oauth2/MFA/passkey/SCIM operational tables) on
   * PostgreSQL through a synchronous worker bridge. Omit to keep the default
   * SQLite store.
   */
  postgres?: CrownFormsPostgresOptions;
  /** URL prefix for the whole host (API, assets and pages). Default "". */
  basePath?: string;
  /**
   * Custom authentication callback for the authoritative /v1 API. When omitted
   * the host uses its configured login sessions (with an anonymous fallback
   * for forms where the Anonymous Users built-in team has forms.complete access).
   */
  principal?: FormAuthorityHttpOptions["principal"];
  /** Built-in Global Admin, All Authenticated Users and Anonymous Users teams, users, containers, scoped grants and identity provider configuration. */
  auth?: CrownFormsAuthOptions;
  /**
   * File upload storage. Omit (or set false) to disable uploads and show a hint in
   * the renderer. When supplied, bytes are stored under `directory` (default:
   * `uploads/` beside the SQLite database, or in memory for ":memory:").
   */
  uploads?: false | FormUploadOptions;
  /** Authority service options except the store/action mode/uploads managed by the host. */
  service?: Omit<FormAuthorityServiceOptions, "store" | "actionMode" | "onAction" | "uploads">;
  /** Flow action handler (inline when outbox is disabled, otherwise called by the worker). */
  onAction?: FormAuthorityServiceOptions["onAction"];
  /** Optional fetch implementation for host HTTP lookups and action connectors (tests/proxies). */
  resources?: { fetch?: typeof fetch; ldapClientFactory?: LdapClientFactory };
  /** Durable action outbox worker; false runs actions inline with no queue. */
  outbox?: CrownFormsOutboxOptions | false;
  /** Session retention cleanup; false disables automatic pruning. */
  retention?: CrownFormsRetentionOptions | false;
  /** Saved export filters and scheduled CSV/JSON/manifest/ZIP exports. */
  scheduledExports?: CrownFormsScheduledExportOptions;
  /** Event subscription webhook delivery worker (HMAC signing, retries). */
  webhooks?: CrownFormsWebhookOptions;
  /** Automatic SMTP email outbox for resume links and case notifications. */
  email?: CrownFormsEmailOptions;
  /** Staff case queue automation: SLA escalation checks and notifications. */
  caseAutomation?: CrownFormsCaseAutomationOptions;
  /** Serve the built-in browser application. Default true. */
  ui?: boolean;
  /**
   * Built-in admin area with fake role login (admin only for now). Enabled by
   * default for the default host; set false to disable /admin routes.
   */
  admin?:
    | false
    | {
        sessionTtlMs?: number;
        cookieName?: string;
      };
  /** SQLite tokens and PKCE verifiers are encrypted with AES-256-GCM when an OAuth2 encryption key is configured. */
  oauth2EncryptionKey?: string;
  /** Directory for admin-triggered SQLite backups. Default: database directory/backups. */
  backupDirectory?: string;
  /** Sample library for the admin Examples section; false disables it. */
  examples?: false | { corpusDirectory?: string };
  /** Anonymous principal cookie name (default "crownforms_user"). */
  cookieName?: string;
  /** Force the Secure cookie attribute (auto-detected from x-forwarded-proto otherwise). */
  secureCookies?: boolean;
  /** Built-in CSRF/origin checks, rate limiting, audit logging, upload scanning and security headers. */
  security?: HostSecurityOptions;
  /** Save-and-resume magic link options. */
  resume?: CrownFormsResumeOptions;
  /** Payment providers; set false to disable payment intent and webhook routes. Default: sandbox provider enabled. */
  payments?: false | CrownFormsPaymentsOptions;
  /** Bot protection / CAPTCHA configuration; disabled when omitted or false. */
  captcha?: false | CrownFormsCaptchaOptions;
  /** SCIM 2.0 provisioning (Users/Groups) mounted under `${basePath}/scim/v2`; disabled when omitted or false. */
  scim?: false | ScimOptions;
  /** TOTP MFA, recovery codes and step-up policy hooks; disabled when omitted or false. */
  mfa?: false | CrownFormsMfaOptions;
  sqlite?: Omit<SqliteFormAuthorityStoreOptions, "filename">;
  /**
   * Structured JSON/pretty/silent logging and W3C trace propagation for host
   * requests and background workers. Default: JSON lines at info level.
   */
  logging?: CrownFormsLoggingOptions;
  /**
   * Custom logger. Pass a `CrownFormsLogger` from `createStructuredLogger` to
   * keep structured JSON and tracing, or a console-like error/warn logger to
   * adapt existing integrations.
   */
  logger?: CrownFormsLogger | Pick<Console, "error" | "warn">;
}

export interface CrownFormsListenResult {
  port: number;
  hostname: string;
  url: string;
  server: http.Server;
}

export interface CrownFormsHost {
  readonly store: SqliteFormAuthorityStore;
  readonly resources: HostResourceStore;
  readonly service: FormAuthorityService;
  readonly auth: AuthService;
  /** Authority Fetch handler (mount in your own framework or call from nodeHandler). */
  readonly handler: FormAuthorityHttpHandler;
  /** Full host Node request listener: /v1 API, built-in UI, /assets and /healthz. */
  readonly nodeHandler: http.RequestListener;
  /** Structured logger used by the host (requests, workers and diagnostics). */
  readonly logger: CrownFormsLogger;
  readonly basePath: string;
  publishForm(definition: FormDefinition, options?: { version?: string }): Promise<PublishedFormVersion>;
  publishFormsFromDirectory(directory: string, options?: { version?: string }): Promise<PublishedFormVersion[]>;
  createServer(): http.Server;
  listen(port?: number, hostname?: string): Promise<CrownFormsListenResult>;
  close(): Promise<void>;
  backup(destination: string): Promise<void>;
  createBackup(): Promise<AdminBackupResponse>;
  pruneSessions(): Promise<number>;
  /** Remove stored uploads older than the configured upload retention window. */
  pruneUploads(): number;
  /** Async upload retention pruning that also supports object-storage backends. */
  pruneUploadsAsync(): Promise<number>;
  /** Case/task store created for submissions and managed by staff. */
  readonly cases: HostCaseStore;
  /** Per-form/global PII redaction policies applied to exports and audit exports. */
  readonly piiPolicies: PiiPolicyStore;
  /** Daily submission rollups retained after raw session retention pruning. */
  readonly analyticsRollups: AnalyticsRollupStore;
  /** Remove stored analytics rollups strictly before a YYYY-MM-DD day. */
  pruneAnalyticsRollups(beforeDay: string): number;
  /** SQLite-backed administrative/auth audit log (null when `security.audit` is false). */
  readonly audit: HostAuditLog | null;
  /** Single-use save-and-resume token store. */
  readonly resumeTokens: ResumeTokenStore;
  /** Payment intent/event store for the built-in payment routes. */
  readonly payments: PaymentStore;
  /** OAuth2 authorization-code connection/token store (tokens are never returned by admin APIs). */
  readonly oauth2: OAuth2ConnectionStore;
  /** TOTP MFA/step-up service (null unless `mfa` is configured). */
  readonly mfa: MfaService | null;
  /** WebAuthn/passkey service sharing the MFA configuration (null unless `mfa` is configured). */
  readonly passkeys: PasskeyService | null;
  refundPayment(intentId: string, amount?: number): Promise<{ refundId: string; status: "refunded" | "pending" }>;
  processOutboxOnce(): Promise<number>;
  startOutbox(): void;
  stopOutbox(): void;
  /** Saved export filters and scheduled export runs (SQLite/PostgreSQL-backed). */
  readonly exportSchedules: ExportScheduleStore;
  processScheduledExportsOnce(): Promise<number>;
  startScheduledExports(): void;
  stopScheduledExports(): void;
  /** Webhook event subscriptions and durable delivery queue. */
  readonly eventSubscriptions: EventSubscriptionStore;
  processEventDeliveriesOnce(): Promise<number>;
  startEventDeliveries(): void;
  stopEventDeliveries(): void;
  /** Durable SMTP email outbox for resume links and case notifications. */
  readonly emailOutbox: EmailOutboxStore;
  processEmailOutboxOnce(): Promise<number>;
  startEmailOutbox(): void;
  stopEmailOutbox(): void;
  /** Check case SLAs, escalate overdue cases and notify staff. */
  processCaseSlaOnce(): Promise<number>;
  startCaseSla(): void;
  stopCaseSla(): void;
  startRetention(): void;
  stopRetention(): void;
}

const DEFAULT_COOKIE_NAME = "crownforms_user";
const DEFAULT_COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;
const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_DAY_MS = 24 * ONE_HOUR_MS;

function normalizeBasePath(value: string | undefined): string {
  if (!value) return "";
  let base = value.trim();
  if (!base.startsWith("/")) base = `/${base}`;
  base = base.replace(/\/+$/, "");
  return base === "/" ? "" : base;
}

function parseCookies(header: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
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

function isCookieToken(value: string | undefined): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,160}$/.test(value);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

interface BootstrapForm {
  id: string;
  title: string;
  description?: string;
  version: string;
  anonymousCompletable?: boolean;
}

interface BootstrapCaptcha {
  provider: string;
  siteKey: string;
  required: boolean;
  protect: Array<"session" | "submit">;
  tokenHeader: string;
  scriptUrl?: string;
  expectedAction?: string;
}

interface BootstrapConfig {
  basePath: string;
  forms: BootstrapForm[];
  formId?: string;
  embed?: boolean;
  page?: "login" | "case-status";
  requireLogin?: boolean;
  auth?: PublicAuthInfo;
  uploads?: { enabled: boolean; maxBytes?: number; allowedTypes?: string[] };
  captcha?: BootstrapCaptcha;
  payments?: { enabled: boolean };
  theme?: ResolvedTheme;
}

function renderHostHtml(bootstrap: BootstrapConfig, title = "CrownForms", options: { devReload?: boolean } = {}): string {
  const assetBase = `${bootstrap.basePath}/assets`;
  const bodyClass = bootstrap.embed ? "govuk-template__body cf-embed-page" : "govuk-template__body";
  const theme = bootstrap.theme;
  const htmlLang = theme?.text.lang || "en";
  const htmlDir = theme?.text.direction || "ltr";
  const faviconUrl = theme?.tokens.appearance.faviconUrl || `${assetBase}/crownforms-mark.png`;
  const themeColor = theme?.tokens.colors.brand || "#1d70b8";
  const devReloadScript = options.devReload
    ? `
    <script>
      (function () {
        var current = null;
        var url = ${scriptJson(`${bootstrap.basePath}/__dev/token`)};
        function poll() {
          fetch(url, { cache: "no-store" })
            .then(function (response) { return response.ok ? response.text() : null; })
            .then(function (token) {
              if (!token) return;
              if (current === null) current = token;
              else if (token !== current) window.location.reload();
            })
            .catch(function () {});
        }
        poll();
        window.setInterval(poll, 500);
      })();
    </script>`
    : "";
  return `<!doctype html>
<html lang="${escapeHtml(htmlLang)}" dir="${escapeHtml(htmlDir)}" class="govuk-template${bootstrap.embed ? " cf-embed-html" : ""}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="theme-color" content="${escapeHtml(themeColor)}" />
    <meta name="description" content="CrownForms hosted forms." />
    <title>${escapeHtml(title)}</title>
    <link rel="icon" type="image/png" href="${escapeHtml(faviconUrl)}" />
    <link rel="manifest" href="${escapeHtml(`${bootstrap.basePath}/manifest.webmanifest`)}" />
    <link rel="stylesheet" href="${escapeHtml(assetBase)}/host-client.css" />
  </head>
  <body class="${bodyClass}">
    <div id="root"></div>
    <noscript>JavaScript is required to complete this form.</noscript>
    <script id="crownforms-bootstrap" type="application/json">${scriptJson(bootstrap)}</script>
    <script type="module" src="${escapeHtml(assetBase)}/host-client.js"></script>${devReloadScript}
  </body>
</html>
`;
}

async function nodeRequestToFetch(
  request: http.IncomingMessage,
  extraHeaders: Record<string, string>,
): Promise<Request> {
  const host = request.headers.host ?? "localhost";
  const url = new URL(request.url ?? "/", `http://${host}`);
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    if (name.toLowerCase() === "cookie" && extraHeaders.cookie !== undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  const method = request.method ?? "GET";
  const init: RequestInit & { duplex?: "half" } = { method, headers };
  if (method !== "GET" && method !== "HEAD") {
    init.body = Readable.toWeb(request as unknown as Readable) as unknown as BodyInit;
    init.duplex = "half";
  }
  return new Request(url, init);
}

async function writeFetchResponse(
  fetchResponse: Response,
  response: http.ServerResponse,
  extraSetCookies: string[] = [],
): Promise<void> {
  response.statusCode = fetchResponse.status;
  const cookies: string[] = [];
  if (typeof fetchResponse.headers.getSetCookie === "function") cookies.push(...fetchResponse.headers.getSetCookie());
  fetchResponse.headers.forEach((value, name) => {
    if (name.toLowerCase() === "set-cookie") return;
    response.setHeader(name, value);
  });
  cookies.push(...extraSetCookies);
  if (cookies.length > 0) response.setHeader("set-cookie", cookies);
  const body = Buffer.from(await fetchResponse.arrayBuffer());
  response.end(body);
}

function sendText(response: http.ServerResponse, status: number, body: string, headers: Record<string, string> = {}): void {
  response.statusCode = status;
  response.setHeader("content-type", "text/plain; charset=utf-8");
  response.setHeader("cache-control", "no-store");
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
  response.end(body);
}

function sendJson(response: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.statusCode = status;
  response.setHeader("content-type", "application/json; charset=utf-8");
  response.setHeader("cache-control", "no-store");
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
  response.end(JSON.stringify(body));
}

function sendRedirect(
  response: http.ServerResponse,
  status: number,
  location: string,
  headers: Record<string, string> = {},
): void {
  response.statusCode = status;
  response.setHeader("location", location);
  response.setHeader("cache-control", "no-store");
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
  response.end();
}

function nodeHeadersToHeaders(headers: http.IncomingHttpHeaders): Headers {
  const result = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined) result.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return result;
}

async function readNodeBody(request: http.IncomingMessage, maxBytes = 64 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += buffer.byteLength;
    if (total > maxBytes) throw new Error("Request body is too large.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function listFormFiles(directory: string): string[] {
  const found: string[] = [];
  const visit = (current: string): void => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) visit(fullPath);
      else if (entry.isFile() && entry.name.endsWith(".form.json")) found.push(fullPath);
    }
  };
  visit(directory);
  return found.sort();
}

function isAuthoritativeHostStore(store: SqliteFormAuthorityStore): store is SqliteFormAuthorityStore {
  return typeof store.commitSubmission === "function" && typeof store.claimOutboxEvents === "function";
}

/**
 * Create the default CrownForms host: SQLite store, authoritative service,
 * authenticated API handler, optional built-in browser UI, durable action
 * outbox worker and session retention cleanup.
 */
export function createCrownFormsHost(options: CrownFormsHostOptions): CrownFormsHost {
  if (!options) throw new Error("createCrownFormsHost requires options.");
  const postgresMode = Boolean(options.postgres);
  if (!postgresMode && (!options.databasePath || options.databasePath.trim() === "")) {
    throw new Error("createCrownFormsHost requires a databasePath (or a postgres configuration).");
  }
  const databasePath = options.databasePath ?? ":memory:";
  const basePath = normalizeBasePath(options.basePath);
  const devReload = process.env.CROWN_FORMS_DEV_RELOAD === "1";
  const processBootId = randomUUID();
  const cookieName = options.cookieName ?? DEFAULT_COOKIE_NAME;
  if (!/^[A-Za-z0-9_-]+$/.test(cookieName)) throw new Error(`Invalid cookie name "${cookieName}".`);
  const isStructuredLogger = (candidate: unknown): candidate is CrownFormsLogger =>
    Boolean(
      candidate &&
        typeof candidate === "object" &&
        typeof (candidate as CrownFormsLogger).startSpan === "function" &&
        typeof (candidate as CrownFormsLogger).child === "function",
    );
  const legacyLogger = options.logger && !isStructuredLogger(options.logger) ? options.logger : undefined;
  const logger: CrownFormsLogger =
    options.logger && isStructuredLogger(options.logger)
      ? options.logger
      : createStructuredLogger({
          ...(options.logging ?? {}),
          ...(legacyLogger
            ? {
                sink: (line: string, entry) => {
                  if (entry.level === "error") legacyLogger.error?.(line, entry.error ?? "");
                  else if (entry.level === "warn") legacyLogger.warn?.(line, entry.error ?? "");
                },
              }
            : {}),
        });
  const traceWorker = async <T>(worker: string, task: () => Promise<T>): Promise<T> => {
    const span = logger.startSpan(`worker.${worker}`, { kind: "internal", fields: { worker } });
    try {
      const result = await task();
      span.end({
        worker,
        ...(typeof result === "number" ? { processed: result } : {}),
        ...(typeof result === "boolean" ? { ok: result } : {}),
      });
      return result;
    } catch (error) {
      span.fail(error, { worker });
      span.end({ worker, status: "error" }, "error");
      throw error;
    }
  };
  const clock = options.service?.now ?? (() => new Date());
  const startedAt = Date.now();
  const adminEnabled = options.admin !== false;
  const adminOptions = typeof options.admin === "object" ? options.admin : {};
  const authOptions = options.auth ?? {};
  const authCookieName = authOptions.cookieName ?? adminOptions.cookieName ?? "crownforms_session";
  if (!/^[A-Za-z0-9_-]+$/.test(authCookieName)) throw new Error(`Invalid auth session cookie name "${authCookieName}".`);
  const dataAnchorPath =
    databasePath === ":memory:" ? path.join(process.cwd(), "crownforms.memory.sqlite") : databasePath;
  const backupDirectory =
    options.backupDirectory ?? path.join(path.dirname(path.resolve(dataAnchorPath)), "backups");
  const postgresDatabase = options.postgres
    ? options.postgres.database ??
      new PostgresSyncDatabase({
        ...(options.postgres.connectionString ? { connectionString: options.postgres.connectionString } : {}),
        ...(options.postgres.ssl !== undefined ? { ssl: options.postgres.ssl } : {}),
        ...(options.postgres.rejectUnauthorized !== undefined
          ? { rejectUnauthorized: options.postgres.rejectUnauthorized }
          : {}),
        ...(options.postgres.pglite ? { pglite: true } : {}),
        ...(options.postgres.pgliteDataDir ? { pgliteDataDir: options.postgres.pgliteDataDir } : {}),
        ...(options.postgres.timeoutMs !== undefined ? { timeoutMs: options.postgres.timeoutMs } : {}),
        applicationName: "crownforms-host",
      })
    : null;
  const store = new SqliteFormAuthorityStore({
    filename: databasePath,
    ...options.sqlite,
    ...(postgresDatabase ? { database: postgresDatabase } : {}),
  });
  if (!isAuthoritativeHostStore(store)) throw new Error("The default host requires a store with submission and outbox support.");
  const resources = new HostResourceStore(store.database);
  const oauth2EncryptionKey =
    options.oauth2EncryptionKey?.trim() || process.env.CROWNFORMS_OAUTH2_ENCRYPTION_KEY?.trim() || undefined;
  const oauth2Tokens = new OAuth2ConnectionStore(store.database, {
    now: () => clock().getTime(),
    ...(oauth2EncryptionKey ? { encryptionKey: oauth2EncryptionKey } : {}),
  });
  const securityOptions = options.security ?? {};
  const csrfEnabled = securityOptions.csrf !== false;
  const csrfAllowedOrigins =
    typeof securityOptions.csrf === "object" ? (securityOptions.csrf.allowedOrigins ?? []) : [];
  const auditLog = securityOptions.audit === false ? null : new HostAuditLog(store.database);
  const resumeTokens = new ResumeTokenStore(store.database);
  const resumeOptions = options.resume ?? {};
  const resumeTtlMs = Math.max(60_000, Math.floor(resumeOptions.ttlMs ?? 7 * 24 * 60 * 60 * 1000));
  const paymentsOptions = options.payments === false ? null : (options.payments ?? {});
  const paymentStore = new PaymentStore(store.database);
  const designerDrafts = new DesignerDraftStore(store.database);
  const exportSchedules = new ExportScheduleStore(store.database);
  const cases = new HostCaseStore(store.database);
  const piiPolicies = new PiiPolicyStore(store.database);
  const analyticsRollups = new AnalyticsRollupStore(store.database);
  const eventSubscriptions = new EventSubscriptionStore(store.database);
  const publishHostEvent = (type: EventType, data: Record<string, unknown>): void => {
    try {
      eventSubscriptions.publishEvent(type, data, clock().toISOString());
    } catch (error) {
      logger.warn?.("[crownforms] event subscription enqueue failed", error);
    }
  };
  const emailOutbox = new EmailOutboxStore(store.database);
  const resolveEmailConnector = (connectorRef?: string): ActionConnectorRecord | undefined => {
    const reference = connectorRef ?? options.email?.connector;
    if (reference) {
      const connector = resources.findActionConnector(reference);
      return connector && connector.type === "email" && connector.enabled ? connector : undefined;
    }
    return resources.listActionConnectors().find((connector) => connector.type === "email" && connector.enabled);
  };
  const emailLink = (pathname: string): string => {
    const base = (options.email?.baseUrl ?? "").replace(/\/+$/, "");
    return `${base}${basePath}${pathname}`;
  };
  const enqueueHostEmail = (input: Omit<EmailOutboxInput, "connectorRef">): EmailOutboxRecord | null => {
    const connector = resolveEmailConnector();
    if (!connector) return null;
    try {
      return emailOutbox.enqueue(
        {
          ...input,
          connectorRef: connector.id,
          ...(input.from ?? options.email?.from ? { from: input.from ?? options.email?.from } : {}),
          ...(input.replyTo ?? options.email?.replyTo ? { replyTo: input.replyTo ?? options.email?.replyTo } : {}),
        },
        clock().toISOString(),
      );
    } catch (error) {
      logger.warn?.("[crownforms] email could not be queued", error);
      return null;
    }
  };
  const notifyCaseUpdated = (
    detail: CaseDetail,
    info: { publicMessage?: string; statusChanged: boolean },
  ): void => {
    const record = detail.case;
    if (!record.contactEmail) return;
    const publicMessage = info.publicMessage?.trim();
    if (!info.statusChanged && !publicMessage) return;
    const portalUrl = emailLink("/case-status");
    const formTitle = record.formTitle ?? record.formId;
    const label = caseStatusLabel(record.status);
    const text = `Hello,\n\nYour ${formTitle} case ${record.reference} is now: ${label}.${
      publicMessage ? `\n\n${publicMessage}` : ""
    }\n\nTrack your case: ${portalUrl}\n`;
    const html = `<p>Hello,</p><p>Your ${escapeHtml(formTitle)} case <strong>${escapeHtml(
      record.reference,
    )}</strong> is now: <strong>${escapeHtml(label)}</strong>.</p>${
      publicMessage ? `<p>${escapeHtml(publicMessage).replace(/\n/g, "<br>")}</p>` : ""
    }<p><a href="${escapeHtml(portalUrl)}">Track your case</a></p>`;
    enqueueHostEmail({
      template: "case_update",
      to: record.contactEmail,
      subject: `Case ${record.reference} update: ${label}`,
      text,
      html,
      metadata: {
        caseId: record.id,
        caseReference: record.reference,
        formId: record.formId,
        status: record.status,
      },
      dedupeKey: `case-update:${record.id}:${detail.case.updatedAt}`,
    });
  };
  const notifyCaseAssigned = (
    detail: CaseDetail,
    info: { assignedTo?: string | null; previousAssignedTo?: string },
  ): void => {
    const assignee = info.assignedTo?.trim();
    if (!assignee || assignee === info.previousAssignedTo) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(assignee)) return;
    const record = detail.case;
    const adminUrl = emailLink("/admin/cases");
    const formTitle = record.formTitle ?? record.formId;
    enqueueHostEmail({
      template: "case_assigned",
      to: assignee,
      subject: `Case ${record.reference} assigned to you`,
      text: `Hello,\n\nCase ${record.reference} (${formTitle}) has been assigned to you.\n\nQueue: ${
        record.queue ?? "unassigned"
      }\nPriority: ${record.priority}${record.slaDueAt ? `\nSLA due: ${record.slaDueAt}` : ""}\n\nOpen the case: ${adminUrl}\n`,
      html: `<p>Hello,</p><p>Case <strong>${escapeHtml(record.reference)}</strong> (${escapeHtml(
        formTitle,
      )}) has been assigned to you.</p><p>Queue: ${escapeHtml(record.queue ?? "unassigned")}<br>Priority: ${escapeHtml(
        record.priority,
      )}${record.slaDueAt ? `<br>SLA due: ${escapeHtml(record.slaDueAt)}` : ""}</p><p><a href="${escapeHtml(
        adminUrl,
      )}">Open the case</a></p>`,
      metadata: {
        caseId: record.id,
        caseReference: record.reference,
        assignedTo: assignee,
        queue: record.queue ?? null,
        priority: record.priority,
      },
      dedupeKey: `case-assigned:${record.id}:${detail.case.updatedAt}`,
    });
  };
  const mfaOptions = options.mfa === false ? null : options.mfa;
  const mfaService =
    mfaOptions && mfaOptions.enabled !== false
      ? new MfaService(store.database, {
          now: clock,
          ...(mfaOptions.issuer ? { issuer: mfaOptions.issuer } : {}),
          ...(mfaOptions.window !== undefined ? { window: mfaOptions.window } : {}),
          ...(mfaOptions.stepUpTtlMs !== undefined ? { stepUpTtlMs: mfaOptions.stepUpTtlMs } : {}),
          ...(mfaOptions.maxFailedAttempts !== undefined ? { maxFailedAttempts: mfaOptions.maxFailedAttempts } : {}),
          ...(mfaOptions.lockoutMs !== undefined ? { lockoutMs: mfaOptions.lockoutMs } : {}),
          ...(mfaOptions.recoveryCodeCount !== undefined ? { recoveryCodeCount: mfaOptions.recoveryCodeCount } : {}),
        })
      : null;
  const mfaApiPolicy: MfaPolicyOptions | undefined = mfaService
    ? {
        requiredForPermissions: mfaOptions?.requiredForPermissions ?? [],
        requiredForGlobalAdmin: mfaOptions?.requiredForGlobalAdmin === true,
        ...(mfaOptions?.cookieName ? { cookieName: mfaOptions.cookieName } : {}),
      }
    : undefined;
  const passkeyService = mfaService
    ? new PasskeyService(store.database, {
        now: clock,
        ...(mfaOptions?.passkeyRpName || mfaOptions?.issuer ? { rpName: mfaOptions.passkeyRpName ?? mfaOptions.issuer } : {}),
        ...(mfaOptions?.passkeyRpId ? { rpId: mfaOptions.passkeyRpId } : {}),
        ...(mfaOptions?.passkeyOrigin ? { expectedOrigin: mfaOptions.passkeyOrigin } : {}),
        ...(mfaOptions?.maxPasskeysPerUser !== undefined ? { maxPasskeysPerUser: mfaOptions.maxPasskeysPerUser } : {}),
        ...(mfaOptions?.passkeyAttestationType ? { attestationType: mfaOptions.passkeyAttestationType } : {}),
        ...(mfaOptions?.passkeyAllowedAaguids ? { allowedAaguids: mfaOptions.passkeyAllowedAaguids } : {}),
        ...(mfaOptions?.passkeyAllowedAttestationFormats
          ? { allowedAttestationFormats: mfaOptions.passkeyAllowedAttestationFormats }
          : {}),
      })
    : null;
  const paymentConfigFor = (provider: string): PaymentProviderConfig => paymentsOptions?.providers?.[provider] ?? {};
  const paymentAdapterFor = (provider: string): PaymentAdapter | undefined =>
    resolvePaymentAdapter(provider, paymentsOptions?.adapters ?? {});
  const paymentPublic = (intent: StoredPaymentIntent): Record<string, unknown> => {
    const { clientSecret: _clientSecret, ...safe } = intent;
    return safe;
  };
  const performPaymentIntent = async (input: {
    adapter: PaymentAdapter;
    amount: number;
    currency: string;
    reference: string;
    description?: string;
    returnUrl?: string;
    metadata: Record<string, string>;
    idempotencyKey?: string;
    testMode?: boolean;
    formId?: string;
    sessionId?: string;
    fieldKey?: string;
    method: string;
    path: string;
  }): Promise<{ status: number; body: Record<string, unknown> }> => {
    if (input.idempotencyKey) {
      const existing = paymentStore.findByIdempotency(input.adapter.id, input.idempotencyKey);
      if (existing) return { status: 200, body: { intent: paymentPublic(existing), reused: true } };
    }
    const providerInput: PaymentIntentInput = {
      amount: input.amount,
      currency: input.currency,
      reference: input.reference,
      ...(input.description ? { description: input.description } : {}),
      ...(input.returnUrl ? { returnUrl: input.returnUrl } : {}),
      ...(Object.keys(input.metadata).length > 0 ? { metadata: input.metadata } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      ...(input.testMode !== undefined ? { testMode: input.testMode } : {}),
    };
    let providerIntent;
    try {
      providerIntent = await input.adapter.createIntent(providerInput, paymentConfigFor(input.adapter.id), paymentsOptions?.fetch);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The payment provider rejected the request.";
      auditLogin("payment.intent_failed", {
        method: input.method,
        path: input.path,
        status: 502,
        metadata: { provider: input.adapter.id, reference: input.reference },
      });
      return { status: 502, body: { error: { code: "payment_provider_error", message: message.slice(0, 500) } } };
    }
    const timestamp = clock().toISOString();
    const record: StoredPaymentIntent = {
      ...providerIntent,
      provider: input.adapter.id,
      amount: input.amount,
      currency: input.currency,
      reference: input.reference,
      ...(input.description ? { description: input.description } : {}),
      ...(input.formId ? { formId: input.formId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.fieldKey ? { fieldKey: input.fieldKey } : {}),
      ...(input.testMode !== undefined ? { testMode: input.testMode } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      metadata: { ...input.metadata, ...(providerIntent.metadata ?? {}) },
      createdAt: providerIntent.createdAt || timestamp,
      updatedAt: timestamp,
    };
    let saved: StoredPaymentIntent;
    try {
      saved = paymentStore.saveIntent(record);
    } catch (error) {
      if (input.idempotencyKey) {
        const existing = paymentStore.findByIdempotency(input.adapter.id, input.idempotencyKey);
        if (existing) return { status: 200, body: { intent: paymentPublic(existing), reused: true } };
      }
      logger.error?.("[crownforms] failed to save payment intent", error);
      return { status: 500, body: { error: { code: "payment_storage_error", message: "Could not store the payment intent." } } };
    }
    auditLogin("payment.intent_created", {
      method: input.method,
      path: input.path,
      status: 201,
      target: saved.id,
      metadata: { provider: saved.provider, amount: saved.amount, currency: saved.currency, reference: saved.reference },
    });
    const trigger = paymentActionTriggerForStatus(saved.status);
    if (trigger && saved.sessionId) {
      try {
        await enqueuePaymentActions({
          intent: saved,
          trigger,
          event: { id: `${saved.id}:created`, type: "payment.intent_created", provider: saved.provider, status: saved.status },
          now: timestamp,
        });
      } catch (error) {
        logger.error?.("[crownforms] failed to queue payment actions", error);
      }
    }
    return { status: 201, body: { intent: paymentPublic(saved) } };
  };
  const captchaInput = options.captcha === false ? null : options.captcha;
  const captchaProvider = captchaInput ? normalizeCaptchaProvider(captchaInput.provider) : "mock";
  const captchaProtect: Array<"session" | "submit"> = Array.from(
    new Set((captchaInput?.protect ?? ["session"]).filter((action): action is "session" | "submit" => action === "session" || action === "submit")),
  );
  if (captchaProtect.length === 0) captchaProtect.push("session");
  const captchaTokenHeader = (captchaInput?.tokenHeader ?? "x-crownforms-captcha").trim().toLowerCase();
  const captchaBootstrap: BootstrapCaptcha | undefined =
    captchaInput && captchaInput.enabled !== false && typeof captchaInput.siteKey === "string" && captchaInput.siteKey.trim() !== ""
      ? {
          provider: captchaProvider,
          siteKey: captchaInput.siteKey.trim(),
          required: captchaInput.required !== false,
          protect: captchaProtect,
          tokenHeader: captchaTokenHeader,
          ...(captchaInput.expectedAction ? { expectedAction: captchaInput.expectedAction } : {}),
          ...(captchaInput.scriptUrl ?? captchaProviderScriptUrl(captchaProvider)
            ? { scriptUrl: captchaInput.scriptUrl ?? captchaProviderScriptUrl(captchaProvider) }
            : {}),
        }
      : undefined;
  if (
    captchaBootstrap &&
    captchaProvider !== "mock" &&
    !(captchaInput && (captchaInput.secret || captchaInput.verify))
  ) {
    throw new Error("captcha.secret (or a custom captcha.verify function) is required for non-mock CAPTCHA providers.");
  }
  const adminCaptchaDefaults = {
    available: Boolean(captchaBootstrap),
    ...(captchaBootstrap ? { provider: captchaBootstrap.provider } : {}),
    required: Boolean(captchaBootstrap?.required),
    protect: captchaBootstrap?.protect ?? captchaProtect,
  };
  let readFormCaptchaSettings: ((formId: string) => FormCaptchaSettings) | null = null;
  const effectiveFormCaptcha = (formId?: string): BootstrapCaptcha | undefined => {
    if (!captchaBootstrap) return undefined;
    const settings = formId && readFormCaptchaSettings ? readFormCaptchaSettings(formId) : undefined;
    if (settings?.mode === "off") return undefined;
    if (settings?.mode === "on") {
      return {
        ...captchaBootstrap,
        required: true,
        protect: settings.protect.length > 0 ? settings.protect : ["session"],
      };
    }
    return {
      ...captchaBootstrap,
      required: captchaBootstrap.required,
      protect: captchaProtect,
    };
  };
  const verifyHostCaptcha = async (
    request: http.IncomingMessage,
    action: "session" | "submit",
    formId?: string,
  ): Promise<
    | { ok: true }
    | { ok: false; code: "captcha_required" | "captcha_failed"; message: string; errorCodes?: string[]; provider: string }
  > => {
    if (!captchaBootstrap || !captchaInput) return { ok: true };
    const formCaptcha = formId && readFormCaptchaSettings ? readFormCaptchaSettings(formId) : undefined;
    if (formCaptcha?.mode === "off") return { ok: true };
    const effectiveRequired = formCaptcha?.mode === "on" ? true : captchaBootstrap.required;
    const effectiveProtect =
      formCaptcha?.mode === "on"
        ? formCaptcha.protect.length > 0
          ? formCaptcha.protect
          : (["session"] as Array<"session" | "submit">)
        : captchaProtect;
    if (!effectiveRequired || !effectiveProtect.includes(action)) return { ok: true };
    const rawHeader = request.headers[captchaTokenHeader];
    const token = String((Array.isArray(rawHeader) ? rawHeader[0] : rawHeader) ?? "").trim();
    if (!token) {
      return {
        ok: false,
        code: "captcha_required",
        message: "Complete the CAPTCHA verification to continue.",
        provider: captchaProvider,
      };
    }
    const forwarded = securityOptions.trustProxy
      ? String(request.headers["x-forwarded-for"] ?? "").split(",")[0]?.trim()
      : undefined;
    const remoteIp = forwarded || request.socket.remoteAddress || undefined;
    let result: CaptchaVerifyResult;
    try {
      if (captchaInput.verify) {
        const custom = await captchaInput.verify({
          token,
          ...(remoteIp ? { remoteIp } : {}),
          action,
          ...(formId ? { formId } : {}),
        });
        result =
          typeof custom === "boolean"
            ? { success: custom, provider: captchaProvider, ...(custom ? {} : { errorCodes: ["custom-verification-failed"] }) }
            : custom;
      } else {
        result = await verifyCaptchaToken(captchaProvider, {
          token,
          ...(remoteIp ? { remoteIp } : {}),
          config: {
            secret: captchaInput.secret ?? "",
            ...(captchaInput.verifyUrl ? { verifyUrl: captchaInput.verifyUrl } : {}),
            ...(captchaInput.expectedHostname ? { expectedHostname: captchaInput.expectedHostname } : {}),
            ...(captchaInput.expectedAction ? { expectedAction: captchaInput.expectedAction } : {}),
            ...(captchaInput.minScore !== undefined ? { minScore: captchaInput.minScore } : {}),
            ...(captchaInput.timeoutMs !== undefined ? { timeoutMs: captchaInput.timeoutMs } : {}),
          },
          fetchImpl: captchaInput.fetch ?? options.resources?.fetch,
        });
      }
    } catch {
      result = { success: false, provider: captchaProvider, errorCodes: ["verification-error"] };
    }
    if (!result.success) {
      return {
        ok: false,
        code: "captcha_failed",
        message: "CAPTCHA verification failed. Please try again.",
        ...(result.errorCodes ? { errorCodes: result.errorCodes } : {}),
        provider: captchaProvider,
      };
    }
    return { ok: true };
  };
  const securityHeadersEnabled = securityOptions.securityHeaders !== false;
  const rateLimiter = new FixedWindowRateLimiter();
  const rateLimitConfig =
    securityOptions.rateLimit === false
      ? null
      : {
          windowMs: securityOptions.rateLimit?.windowMs ?? 60_000,
          admin: securityOptions.rateLimit?.adminMaxRequests ?? 600,
          auth: securityOptions.rateLimit?.authMaxRequests ?? 120,
          upload: securityOptions.rateLimit?.uploadMaxRequests ?? 60,
          api: securityOptions.rateLimit?.maxRequests ?? 600,
          enabled: securityOptions.rateLimit?.enabled !== false,
        };
  const rateLimitRuleFor = (bucket: RateLimitBucket): HostRateLimitRule | null => {
    if (!rateLimitConfig || !rateLimitConfig.enabled) return null;
    return {
      windowMs: rateLimitConfig.windowMs,
      max:
        bucket === "admin"
          ? rateLimitConfig.admin
          : bucket === "auth"
            ? rateLimitConfig.auth
            : bucket === "upload"
              ? rateLimitConfig.upload
              : rateLimitConfig.api,
    };
  };
  const auditRetentionMs = Math.max(
    0,
    securityOptions.auditRetentionMs ?? 365 * 24 * 60 * 60 * 1000,
  );
  const csrfCookieName = securityOptions.csrfCookieName ?? "crownforms_csrf";
  const auditLogin = (
    action: string,
    details: {
      actorId?: string;
      actorEmail?: string;
      method?: string;
      path?: string;
      target?: string;
      status?: number;
      metadata?: Record<string, unknown>;
    },
  ): void => {
    if (!auditLog) return;
    try {
      auditLog.append(
        {
          action,
          ...(details.actorId ? { actorId: details.actorId } : {}),
          ...(details.actorEmail ? { actorEmail: details.actorEmail } : {}),
          ...(details.method ? { method: details.method } : {}),
          ...(details.path ? { path: details.path } : {}),
          ...(details.target ? { target: details.target } : {}),
          ...(details.status !== undefined ? { status: details.status } : {}),
          ...(details.metadata ? { metadata: details.metadata } : {}),
        },
        clock().toISOString(),
      );
    } catch {
      // Audit logging must never break the request path.
    }
  };

  const outboxEnabled = options.outbox !== false;
  const outboxOptions = outboxEnabled
    ? {
        autoStart: true,
        intervalMs: 2000,
        batchSize: 20,
        leaseMs: 30_000,
        maxAttempts: 5,
        baseDelayMs: 1000,
        maxDelayMs: 60_000,
        ...(typeof options.outbox === "object" ? options.outbox : {}),
      }
    : null;

  const retentionOptions = options.retention === false
    ? null
    : {
        autoStart: true,
        intervalMs: ONE_HOUR_MS,
        draftMaxAgeMs: 7 * ONE_DAY_MS,
        submittedMaxAgeMs: false as number | false,
        ...(typeof options.retention === "object" ? options.retention : {}),
      };

  const scheduledExportOptions = {
    autoStart: options.scheduledExports?.autoStart ?? true,
    intervalMs: Math.max(1_000, Math.floor(options.scheduledExports?.intervalMs ?? 60_000)),
    directory: options.scheduledExports?.directory
      ? path.resolve(options.scheduledExports.directory)
      : path.join(path.dirname(path.resolve(dataAnchorPath)), "exports"),
  };

  const webhookOptions = {
    autoStart: options.webhooks?.autoStart ?? true,
    intervalMs: Math.max(1_000, Math.floor(options.webhooks?.intervalMs ?? 5_000)),
    allowPrivate: options.webhooks?.allowPrivate === true,
    timeoutMs: Math.max(500, Math.floor(options.webhooks?.timeoutMs ?? 10_000)),
    maxAttempts: Math.max(1, Math.floor(options.webhooks?.maxAttempts ?? 5)),
    baseDelayMs: Math.max(0, Math.floor(options.webhooks?.baseDelayMs ?? 60_000)),
    maxDelayMs: Math.max(0, Math.floor(options.webhooks?.maxDelayMs ?? 60 * 60 * 1000)),
    leaseMs: Math.max(0, Math.floor(options.webhooks?.leaseMs ?? 30_000)),
    batchSize: Math.max(1, Math.floor(options.webhooks?.batchSize ?? 20)),
    fetchImpl: options.webhooks?.fetch ?? options.resources?.fetch ?? fetch,
  };

  const emailOptions = {
    autoStart: options.email?.autoStart ?? true,
    intervalMs: Math.max(1_000, Math.floor(options.email?.intervalMs ?? 5_000)),
    maxAttempts: Math.max(1, Math.floor(options.email?.maxAttempts ?? 5)),
    baseDelayMs: Math.max(0, Math.floor(options.email?.baseDelayMs ?? 60_000)),
    maxDelayMs: Math.max(0, Math.floor(options.email?.maxDelayMs ?? 60 * 60 * 1000)),
    leaseMs: Math.max(0, Math.floor(options.email?.leaseMs ?? 30_000)),
    batchSize: Math.max(1, Math.floor(options.email?.batchSize ?? 20)),
    sendMail: options.email?.sendMail,
  };

  const caseEscalationNote =
    options.caseAutomation?.escalationNote ?? "Case SLA has expired and requires attention.";
  const caseAutomationOptions = {
    autoStart: options.caseAutomation?.autoStart ?? true,
    intervalMs: Math.max(1_000, Math.floor(options.caseAutomation?.intervalMs ?? 60_000)),
    escalationEmail: options.caseAutomation?.escalationEmail,
    escalationNote: caseEscalationNote,
    escalationSteps: normalizeCaseEscalationSteps(options.caseAutomation?.escalationSteps, caseEscalationNote),
  };

  const authStore = new SqliteAuthStore(store.database);
  const auth = new AuthService(authStore, {
    basePath,
    cookieName: authCookieName,
    sessionTtlMs: authOptions.sessionTtlMs ?? adminOptions.sessionTtlMs ?? 7 * ONE_DAY_MS,
    ...(authOptions.secureCookies !== undefined
      ? { secureCookies: authOptions.secureCookies }
      : options.secureCookies !== undefined
        ? { secureCookies: options.secureCookies }
        : {}),
    now: clock,
    ...(authOptions.fetch ? { fetchImpl: authOptions.fetch } : {}),
    ...(authOptions.providers ? { providers: authOptions.providers } : {}),
    ...(authOptions.globalAdminEmails ? { globalAdminEmails: authOptions.globalAdminEmails } : {}),
  });
  readFormCaptchaSettings = (formId) => auth.getFormSettings(formId).captcha;
  const scimOptions = options.scim === false ? null : options.scim;
  if (scimOptions && scimOptions.enabled !== false && (!scimOptions.bearerToken || scimOptions.bearerToken.trim() === "")) {
    throw new Error("scim.bearerToken is required when SCIM provisioning is enabled.");
  }
  const scimHandler: ScimHandler | null =
    scimOptions && scimOptions.enabled !== false
      ? createScimHandler(
          {
            auth,
            authStore,
            database: store.database,
            now: clock,
            basePath,
            audit: (action, event) => {
              try {
                auditLog?.append({ ...event, action }, clock().toISOString());
              } catch {
                // Audit failures must not break SCIM provisioning.
              }
            },
            logger,
          },
          scimOptions,
        )
      : null;
  const usingDefaultPrincipal = !options.principal;
  const publicPrincipalFor = (anonymousCookieName: string): FormAuthorityHttpOptions["principal"] => (request) => {
    const user = auth.authenticate(request);
    if (user) {
      return {
        id: `user:${user.id}`,
        displayName: user.displayName,
        ...(user.email ? { email: user.email } : {}),
        providerId: user.providerId,
        teams: user.teams,
      };
    }
    const token = parseCookies(request.headers.get("cookie"))[anonymousCookieName];
    return isCookieToken(token) ? { id: token } : null;
  };
  const serviceOptions = options.service ?? {};
  const uploadOptions: false | FormUploadOptions =
    options.uploads === undefined || options.uploads === false || options.uploads.enabled === false
      ? false
      : {
          ...options.uploads,
          ...(securityOptions.uploadScanner
            ? { scanner: options.uploads.scanner ?? securityOptions.uploadScanner }
            : {}),
          ...(securityOptions.uploadRetentionMs !== undefined && options.uploads.retentionMs === undefined
            ? { retentionMs: securityOptions.uploadRetentionMs }
            : {}),
          ...(options.uploads.storage ||
          options.uploads.directory ||
          (!postgresMode && databasePath === ":memory:")
            ? {}
            : {
                directory: path.join(path.dirname(path.resolve(dataAnchorPath)), "uploads"),
              }),
        };
  const actionExecutor = createHostActionExecutor({
    resources,
    fetchImpl: options.resources?.fetch,
    onAction: options.onAction,
    oauth2Tokens,
    now: () => clock().getTime(),
    ...(options.resources?.ldapClientFactory ? { ldapClientFactory: options.resources.ldapClientFactory } : {}),
  });
  const service = new FormAuthorityService({
    ...serviceOptions,
    lookupAdapter:
      serviceOptions.lookupAdapter ??
      createHostLookupAdapter({
        resources,
        db: store.database,
        fetchImpl: options.resources?.fetch,
        oauth2Tokens,
        now: () => clock().getTime(),
        ...(options.resources?.ldapClientFactory ? { ldapClientFactory: options.resources.ldapClientFactory } : {}),
      }),
    onSubmit: async (context) => {
      const outcome = serviceOptions.onSubmit
        ? await serviceOptions.onSubmit(context)
        : context.definition.submission?.message
          ? { message: context.definition.submission.message }
          : undefined;
      try {
        const existedBefore = Boolean(cases.getCaseBySessionId(context.session.id));
        const caseRecord = cases.ensureCaseForSubmission({
          sessionId: context.session.id,
          formId: context.session.formId,
          formVersion: context.session.formVersion,
          formTitle: context.definition.title ?? context.definition.name,
          contactEmail: extractCaseContactEmail(
            context.definition,
            context.payload.values,
            typeof context.principal.email === "string" ? context.principal.email : undefined,
          ),
          now: clock().toISOString(),
        });
        if (!existedBefore) {
          const automation = getCaseAutomationConfig(context.definition);
          if (automation) {
            try {
              cases.applyCaseAutomation(caseRecord.id, automation, { id: "system" }, clock().toISOString());
            } catch (automationError) {
              logger.warn?.("[crownforms] case automation could not be applied", automationError);
            }
          }
        }
        const currentCase = cases.getCase(caseRecord.id) ?? caseRecord;
        return {
          ...(outcome ?? {}),
          caseReference: currentCase.reference,
          caseStatus: currentCase.status,
          caseStatusUrl: `${basePath}/case-status`,
        };
      } catch (error) {
        logger.warn?.("[crownforms] case record could not be created", error);
        return outcome;
      }
    },
    onSubmitted: (context) => {
      const caseRecord = cases.getCaseBySessionId(context.session.id);
      publishHostEvent("submission.created", {
        formId: context.session.formId,
        formVersion: context.session.formVersion,
        sessionId: context.session.id,
        reference: context.submission.reference,
        ...(caseRecord ? { caseReference: caseRecord.reference } : {}),
      });
      if (caseRecord) {
        publishHostEvent("case.created", {
          caseId: caseRecord.id,
          caseReference: caseRecord.reference,
          formId: caseRecord.formId,
          formVersion: caseRecord.formVersion,
          status: caseRecord.status,
        });
        if (caseRecord.contactEmail) {
          const portalUrl = emailLink("/case-status");
          const formTitle = caseRecord.formTitle ?? caseRecord.formId;
          enqueueHostEmail({
            template: "case_received",
            to: caseRecord.contactEmail,
            subject: `Case received: ${caseRecord.reference}`,
            text: `Hello,\n\nWe have received your ${formTitle} submission.\n\nYour case reference is ${caseRecord.reference}.\n\nYou can track progress at: ${portalUrl}\n\nKeep your case reference and email address to hand.\n`,
            html: `<p>Hello,</p><p>We have received your ${escapeHtml(
              formTitle,
            )} submission.</p><p>Your case reference is <strong>${escapeHtml(
              caseRecord.reference,
            )}</strong>.</p><p><a href="${escapeHtml(portalUrl)}">Track your case</a></p>`,
            metadata: {
              caseId: caseRecord.id,
              caseReference: caseRecord.reference,
              formId: caseRecord.formId,
            },
            dedupeKey: `case-received:${caseRecord.id}`,
          });
        }
      }
    },
    submitActions: actionExecutor.executeSubmitActions,
    onAction: actionExecutor.executeAction,
    store,
    actionMode: outboxEnabled ? "outbox" : "inline",
    uploads: uploadOptions,
  });

  const buildPaymentActionPayload = (
    session: AuthoritativeSessionRecord,
    definition: FormDefinition,
    engine: FormEngine,
    reference: string,
    now: string,
  ): FormSubmitPayload => {
    if (session.payload) return session.payload;
    return {
      formId: session.formId,
      name: definition.name,
      title: definition.title ?? definition.name,
      values: engine.getResolvedValues(),
      tokens: {},
      valid: session.status === "submitted",
      submittedAt: session.submittedAt ?? now,
      ...(reference ? { reference } : {}),
      ...(definition.flow
        ? {
            actions: engine.getActiveFlowActions(),
            flow: engine.getFlowSummary() ?? { path: engine.resolveFlowPath().map((stage) => stage.id) },
          }
        : {}),
    };
  };

  const buildPaymentActionContext = (intent: StoredPaymentIntent): ActionPaymentContext => {
    const currency = (intent.currency || "GBP").toUpperCase();
    return {
      id: intent.id,
      provider: intent.provider,
      status: intent.status,
      amount: intent.amount,
      amountMajor: fromMinorUnits(intent.amount, currency),
      currency,
      formattedAmount: formatMinorUnits(intent.amount, currency),
      reference: intent.reference,
      ...(intent.description ? { description: intent.description } : {}),
      ...(intent.formId ? { formId: intent.formId } : {}),
      ...(intent.sessionId ? { sessionId: intent.sessionId } : {}),
      ...(intent.fieldKey ? { fieldKey: intent.fieldKey } : {}),
      ...(intent.testMode !== undefined ? { testMode: intent.testMode } : {}),
    };
  };

  const enqueuePaymentActions = async (params: {
    intent: StoredPaymentIntent;
    trigger: PaymentActionTrigger;
    event?: ActionEventContext;
    now: string;
  }): Promise<number> => {
    const { intent, trigger, now } = params;
    if (!intent.sessionId) return 0;
    const session = await store.getSession(intent.sessionId);
    if (!session) return 0;
    const published = await store.getFormVersion(session.formId, session.formVersion);
    if (!published) return 0;
    const engine = new FormEngine(published.definition, { now });
    engine.restoreSnapshot(session.engineState);
    const actions = engine.getActiveFlowActions().filter((action) => action.trigger === trigger);
    if (actions.length === 0) return 0;
    const payment = buildPaymentActionContext(intent);
    const payload = buildPaymentActionPayload(session, published.definition, engine, payment.reference, now);
    const eventInfo: ActionEventContext = {
      provider: intent.provider,
      status: intent.status,
      ...(params.event ?? {}),
    };
    const eventKey = params.event?.id ?? `${intent.id}:${trigger}`;
    let count = 0;
    for (const [index, action] of actions.entries()) {
      if (outboxEnabled) {
        if (!store.enqueueOutboxEvent) {
          logger.warn?.("[crownforms] outbox store cannot enqueue payment actions; skipping.");
          continue;
        }
        await store.enqueueOutboxEvent(
          {
            id: `payment:${eventKey}:${index}:${action.id ?? action.type}`.slice(0, 200),
            type: "payment.action",
            sessionId: session.id,
            data: { action, payload, payment, event: eventInfo, trigger },
          },
          now,
        );
        count += 1;
      } else {
        const context: ActionRuntimeContext = {
          session,
          definition: published.definition,
          principal: { id: session.ownerId },
          payload,
          view: renderAuthoritativeView(session, published.definition),
          payment,
          event: eventInfo,
        };
        await actionExecutor.executeAction(action, context);
        count += 1;
      }
    }
    if (count > 0) {
      auditLogin("payment.action_queued", {
        target: intent.id,
        metadata: {
          provider: intent.provider,
          trigger,
          count,
          queued: outboxEnabled,
          ...(eventInfo.id ? { eventId: eventInfo.id } : {}),
          ...(eventInfo.type ? { eventType: eventInfo.type } : {}),
        },
      });
    }
    return count;
  };

  const executePaymentOutboxEvent = async (event: FormAuthorityOutboxEvent): Promise<void> => {
    const data = event.data as
      | {
          action?: FormAction;
          payload?: FormSubmitPayload;
          payment?: ActionPaymentContext;
          event?: ActionEventContext;
        }
      | null
      | undefined;
    if (!data?.action) throw new Error(`Payment outbox event "${event.id}" has no action.`);
    const session = await store.getSession(event.sessionId);
    if (!session) throw new Error(`Outbox event "${event.id}" references missing session "${event.sessionId}".`);
    const published = await store.getFormVersion(session.formId, session.formVersion);
    if (!published) throw new Error(`Outbox event "${event.id}" references a missing form version.`);
    const payment: ActionPaymentContext = data.payment ?? {
      id: "unknown",
      provider: "unknown",
      status: "unknown",
      amount: 0,
      amountMajor: 0,
      currency: "GBP",
      formattedAmount: "GBP 0.00",
      reference: "",
    };
    let payload = data.payload;
    if (!payload) {
      const engine = new FormEngine(published.definition, { now: event.createdAt });
      engine.restoreSnapshot(session.engineState);
      payload = buildPaymentActionPayload(session, published.definition, engine, payment.reference, event.createdAt);
    }
    await actionExecutor.executeAction(data.action, {
      session,
      definition: published.definition,
      principal: { id: session.ownerId },
      payload,
      view: renderAuthoritativeView(session, published.definition),
      payment,
      ...(data.event ? { event: data.event } : {}),
    });
  };

  const authorityHandler = createFormAuthorityFetchHandler(service, {
    principal: options.principal ?? publicPrincipalFor(cookieName),
    basePath,
    logger,
  });
  const embedCookieName = `${cookieName}_embed`;
  const embedAuthorityHandler = createFormAuthorityFetchHandler(service, {
    principal: options.principal ?? publicPrincipalFor(embedCookieName),
    basePath: `${basePath}/embed/api`,
    logger,
  });

  const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
  const assetCandidates = [
    path.resolve(moduleDirectory, "client"),
    path.resolve(moduleDirectory, "../dist/client"),
  ];
  const readAsset = (filename: string): Buffer | null => {
    for (const directory of assetCandidates) {
      const candidate = path.join(directory, filename);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return fs.readFileSync(candidate);
    }
    return null;
  };

  let server: http.Server | null = null;
  let closed = false;
  let outboxTimer: NodeJS.Timeout | null = null;
  let outboxRunning = false;
  let scheduledExportsTimer: NodeJS.Timeout | null = null;
  let scheduledExportsRunning = false;
  let webhookTimer: NodeJS.Timeout | null = null;
  let webhookRunning = false;
  let emailTimer: NodeJS.Timeout | null = null;
  let emailRunning = false;
  let caseSlaTimer: NodeJS.Timeout | null = null;
  let caseSlaRunning = false;
  let retentionTimer: NodeJS.Timeout | null = null;
  let adminApi: AdminApiHandler | null = null;

  const isSecureRequest = (request: http.IncomingMessage): boolean => {
    const forwardedProto = String(request.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim().toLowerCase();
    return options.secureCookies ?? forwardedProto === "https";
  };

  const cookieAttribute = (
    request: http.IncomingMessage,
    name: string,
    value: string,
    sameSite: "Lax" | "None" = "Lax",
  ): string => {
    const secure = isSecureRequest(request);
    const cookiePath = basePath || "/";
    // SameSite=None is only honoured by browsers together with Secure; fall back
    // to Lax on plain HTTP so local same-site embedding still works.
    const site = sameSite === "None" && secure ? "None; Secure" : `Lax${secure ? "; Secure" : ""}`;
    return `${name}=${encodeURIComponent(value)}; Path=${cookiePath}; HttpOnly; SameSite=${site}; Max-Age=${DEFAULT_COOKIE_MAX_AGE_SECONDS}`;
  };

  const defaultCookieHeadersFor = (
    request: http.IncomingMessage,
    name: string,
    sameSite: "Lax" | "None" = "Lax",
  ): { extraHeaders: Record<string, string>; setCookies: string[] } => {
    if (!usingDefaultPrincipal) return { extraHeaders: {}, setCookies: [] };
    const existing = request.headers.cookie ?? "";
    const parsed = parseCookies(existing);
    let token = parsed[name];
    let setCookies: string[] = [];
    if (!isCookieToken(token)) {
      token = randomUUID();
      setCookies = [cookieAttribute(request, name, token, sameSite)];
    }
    const cookieHeader = existing
      ? `${existing}; ${name}=${encodeURIComponent(token)}`
      : `${name}=${encodeURIComponent(token)}`;
    return { extraHeaders: { cookie: cookieHeader }, setCookies };
  };

  const defaultCookieHeaders = (
    request: http.IncomingMessage,
  ): { extraHeaders: Record<string, string>; setCookies: string[] } => defaultCookieHeadersFor(request, cookieName);
  const embedCookieHeaders = (
    request: http.IncomingMessage,
  ): { extraHeaders: Record<string, string>; setCookies: string[] } =>
    defaultCookieHeadersFor(request, embedCookieName, "None");

  const resolveHostTheme = async (formId?: string): Promise<ResolvedTheme | undefined> => {
    if (!formId) return undefined;
    const published = await store.getCurrentFormVersion(formId);
    const settings = auth.getFormSettings(formId);
    const container = settings.containerId ? authStore.getContainer(settings.containerId) : undefined;
    const serviceTheme = settings.themeId ? auth.getThemeRecord(settings.themeId) : undefined;
    const groupTheme = container?.themeId ? auth.getThemeRecord(container.themeId) : undefined;
    const selectedTheme = serviceTheme ?? groupTheme ?? DEFAULT_GDS_THEME;
    const placeholders: ThemePlaceholderValues = {
      ...(container?.themePlaceholders ?? {}),
      ...(settings.themePlaceholders ?? {}),
    };
    const context = buildThemeContext({
      form: published?.definition,
      formId,
      groupName: container?.name,
      placeholders,
      phase: selectedTheme.text.phase ?? "beta",
      now: clock(),
    });
    const resolved = resolveTheme(selectedTheme, {
      ...context,
      inherited: serviceTheme ? "service" : groupTheme ? "group" : "default",
      themeId: selectedTheme.id,
      themeName: selectedTheme.name,
    });
    return resolved;
  };

  const renderBootstrap = async (
    authRequest?: Request,
    options: { formId?: string } = {},
  ): Promise<BootstrapConfig> => {
    const versions = (await store.listCurrentFormVersions?.()) ?? [];
    const forms: BootstrapForm[] = versions
      .map((published) => {
        const definition = toPublicFormDefinition(published.definition);
        return {
          id: definition.id,
          title: definition.title ?? definition.name,
          ...(definition.description ? { description: definition.description } : {}),
          version: published.version,
          anonymousCompletable: auth.isAnonymousAllowed(definition.id),
        };
      })
      .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    const theme = await resolveHostTheme(options.formId);
    const captcha = effectiveFormCaptcha(options.formId);
    const authInfo = authRequest ? auth.publicAuthInfo(authRequest) : undefined;
    return {
      basePath,
      forms,
      ...(authInfo ? { auth: passkeyService ? { ...authInfo, passkeyLogin: true } : authInfo } : {}),
      ...(service.uploadsEnabled ? { uploads: service.uploadCapabilities } : {}),
      ...(captcha ? { captcha } : {}),
      ...(paymentsOptions ? { payments: { enabled: true } } : {}),
      ...(theme ? { theme } : {}),
    };
  };

  const handleRequest = async (request: http.IncomingMessage, response: http.ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    const method = (request.method ?? "GET").toUpperCase();
    const pathname = url.pathname;
    let relativePath = pathname;
    if (basePath) {
      if (pathname === basePath) relativePath = "/";
      else if (pathname.startsWith(`${basePath}/`)) relativePath = pathname.slice(basePath.length);
      else {
        sendText(response, 404, "Not found.");
        return;
      }
    }

    if (securityHeadersEnabled) {
      for (const [name, value] of Object.entries(baselineSecurityHeaders(relativePath.startsWith("/embed/")))) {
        response.setHeader(name, value);
      }
    }
    const mutating = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
    // SAML Single Logout POST binding is a signed IdP-initiated form post, not a cookie-CSRF candidate.
    const isSamlSloRoute = /^\/auth\/saml\/[^/]+\/slo$/.test(relativePath);
    // OAuth2 response_mode=form_post callbacks are cross-site provider POSTs protected by single-use state + admin cookie.
    const isOAuth2FormPostCallback = /^\/admin\/api\/oauth2\/callback$/.test(relativePath);
    if (csrfEnabled && mutating && !isSamlSloRoute && !isOAuth2FormPostCallback) {
      const originCheck = checkRequestOrigin(request, csrfAllowedOrigins);
      if (!originCheck.allowed) {
        sendJson(response, 403, {
          error: { code: "csrf_origin_rejected", message: originCheck.reason },
        });
        return;
      }
    }
    const rateBucket = rateLimitBucket(method, relativePath);
    if (rateBucket) {
      const rule = rateLimitRuleFor(rateBucket);
      if (rule) {
        const bucket = rateBucket;
        const forwarded = securityOptions.trustProxy
          ? String(request.headers["x-forwarded-for"] ?? "").split(",")[0]?.trim()
          : undefined;
        const clientIp = forwarded || request.socket.remoteAddress || "unknown";
        const decision = rateLimiter.check(`${bucket}:${clientIp}`, rule, Date.now());
        response.setHeader("x-ratelimit-limit", String(decision.limit));
        response.setHeader("x-ratelimit-remaining", String(decision.remaining));
        if (!decision.allowed) {
          response.setHeader("retry-after", String(decision.retryAfterSeconds));
          sendJson(response, 429, {
            error: {
              code: "rate_limited",
              message: "Too many requests. Please try again shortly.",
            },
          });
          return;
        }
      }
    }

    const webRequest = new Request(url.toString(), { headers: nodeHeadersToHeaders(request.headers) });
    const sessionUser = auth.authenticate(webRequest);

    if ((method === "GET" || method === "HEAD") && relativePath === "/healthz") {
      const body = JSON.stringify({ status: "ok", forms: (await store.listCurrentFormVersions?.())?.length ?? 0 });
      response.statusCode = 200;
      response.setHeader("content-type", "application/json; charset=utf-8");
      response.setHeader("cache-control", "no-store");
      response.end(method === "HEAD" ? undefined : body);
      return;
    }

    if ((method === "GET" || method === "HEAD") && relativePath === "/readyz") {
      try {
        const counts = await store.getAdminCounts();
        const body = JSON.stringify({ status: "ready", database: "ok", forms: counts.forms ?? 0 });
        response.statusCode = 200;
        response.setHeader("content-type", "application/json; charset=utf-8");
        response.setHeader("cache-control", "no-store");
        response.end(method === "HEAD" ? undefined : body);
      } catch (error) {
        logger.warn?.("[crownforms] readiness check failed", error);
        const body = JSON.stringify({ status: "not_ready", database: "error" });
        response.statusCode = 503;
        response.setHeader("content-type", "application/json; charset=utf-8");
        response.setHeader("cache-control", "no-store");
        response.end(method === "HEAD" ? undefined : body);
      }
      return;
    }

    if ((method === "GET" || method === "HEAD") && relativePath === "/metrics") {
      const counts = await store.getAdminCounts();
      const lines = [
        "# HELP crownforms_forms_total Number of published forms with a current version.",
        "# TYPE crownforms_forms_total gauge",
        `crownforms_forms_total ${counts.forms}`,
        "# HELP crownforms_sessions_total Sessions grouped by status.",
        "# TYPE crownforms_sessions_total gauge",
        `crownforms_sessions_total{status="draft"} ${counts.sessionsDraft}`,
        `crownforms_sessions_total{status="submitted"} ${counts.sessionsSubmitted}`,
        "# HELP crownforms_submissions_total Submitted records.",
        "# TYPE crownforms_submissions_total gauge",
        `crownforms_submissions_total ${counts.submissions}`,
        "# HELP crownforms_outbox_events_total Outbox events grouped by status.",
        "# TYPE crownforms_outbox_events_total gauge",
        `crownforms_outbox_events_total{status="pending"} ${counts.outboxPending}`,
        `crownforms_outbox_events_total{status="processing"} ${counts.outboxProcessing}`,
        `crownforms_outbox_events_total{status="delivered"} ${counts.outboxDelivered}`,
        `crownforms_outbox_events_total{status="failed"} ${counts.outboxFailed}`,
        "# HELP crownforms_audit_events_total Audit log entries stored.",
        "# TYPE crownforms_audit_events_total gauge",
        `crownforms_audit_events_total ${auditLog ? auditLog.count() : 0}`,
        "# HELP crownforms_uptime_seconds Host process uptime in seconds.",
        "# TYPE crownforms_uptime_seconds gauge",
        `crownforms_uptime_seconds ${Math.max(0, Math.floor((Date.now() - startedAt) / 1000))}`,
        "",
      ];
      response.statusCode = 200;
      response.setHeader("content-type", "text/plain; version=0.0.4; charset=utf-8");
      response.setHeader("cache-control", "no-store");
      response.end(method === "HEAD" ? undefined : lines.join("\n"));
      return;
    }

    const requestOrigin = (): string => {
      const forwardedProto = String(request.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim().toLowerCase();
      const protocol = forwardedProto || (isSecureRequest(request) ? "https" : "http");
      const hostHeader = String(request.headers["x-forwarded-host"] ?? request.headers.host ?? "localhost")
        .split(",")[0]!
        .trim();
      return `${protocol}://${hostHeader}`;
    };
    const passkeyRequestContext = (): { expectedOrigin: string; rpID: string } => {
      const origin = passkeyService?.configuredExpectedOrigin() || requestOrigin();
      let rpID = passkeyService?.configuredRpId();
      if (!rpID) {
        try {
          rpID = new URL(origin).hostname;
        } catch {
          rpID = "localhost";
        }
      }
      return { expectedOrigin: origin, rpID };
    };

    // ---- Save and resume: public request link + single-use resume link ----
    if (method === "POST" && (relativePath === "/resume/request" || relativePath === "/v1/resume/request")) {
      let payload: Record<string, unknown> = {};
      try {
        const raw = await readNodeBody(request, 16 * 1024);
        const parsed = JSON.parse(raw.toString("utf8") || "{}") as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
      } catch {
        sendJson(response, 400, { error: { code: "invalid_json", message: "The request body must be valid JSON." } });
        return;
      }
      const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
      const formIdInput = typeof payload.formId === "string" ? payload.formId.trim() : "";
      const sessionIdInput = typeof payload.sessionId === "string" ? payload.sessionId.trim() : "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
        sendJson(response, 400, { error: { code: "invalid_email", message: "Enter a valid email address." } });
        return;
      }
      const anonymousToken = isCookieToken(parseCookies(request.headers.cookie ?? null)[cookieName])
        ? parseCookies(request.headers.cookie ?? null)[cookieName]!
        : undefined;
      const principal: { id: string; displayName?: string; email?: string; providerId?: string; teams?: string[] } | null =
        sessionUser
          ? {
              id: `user:${sessionUser.id}`,
              displayName: sessionUser.displayName,
              ...(sessionUser.email ? { email: sessionUser.email } : {}),
              providerId: sessionUser.providerId,
              teams: sessionUser.teams,
            }
          : anonymousToken
            ? { id: anonymousToken }
            : null;
      if (!principal) {
        sendJson(response, 400, { error: { code: "missing_principal", message: "Open the form before requesting a resume link." } });
        return;
      }
      let session = sessionIdInput ? await store.getSession(sessionIdInput) : undefined;
      if (sessionIdInput && !session) {
        sendJson(response, 404, { error: { code: "session_not_found", message: "The draft was not found." } });
        return;
      }
      if (session && session.ownerId !== principal.id) {
        // Perhaps the session was created by an older anonymous cookie value on this browser.
        if (!sessionUser && anonymousToken && session.ownerId !== anonymousToken) {
          sendJson(response, 403, { error: { code: "forbidden", message: "You do not have access to this draft." } });
          return;
        }
        if (sessionUser) {
          sendJson(response, 403, { error: { code: "forbidden", message: "You do not have access to this draft." } });
          return;
        }
      }
      if (session && session.status !== "draft") {
        sendJson(response, 409, { error: { code: "session_submitted", message: "This form has already been submitted." } });
        return;
      }
      if (!session) {
        if (!formIdInput) {
          sendJson(response, 400, { error: { code: "invalid_request", message: "Provide a formId or sessionId." } });
          return;
        }
        try {
          const created = await service.createSession(formIdInput, principal);
          session = await store.getSession(created.view.sessionId);
        } catch (error) {
          const status = error instanceof Error && "status" in error ? Number((error as { status?: number }).status ?? 400) : 400;
          sendJson(response, status >= 400 && status < 600 ? status : 400, {
            error: { code: "session_create_failed", message: error instanceof Error ? error.message : "Could not start a draft." },
          });
          return;
        }
      }
      if (!session) {
        sendJson(response, 500, { error: { code: "session_create_failed", message: "Could not start a draft." } });
        return;
      }
      const created = resumeTokens.create({
        formId: session.formId,
        sessionId: session.id,
        email,
        now: clock(),
        ttlMs: resumeTtlMs,
        createdBy: principal.id,
        metadata: { source: "public" },
      });
      const resumeUrl = `${requestOrigin()}${basePath}/resume/${created.token}`;
      let resumeDelivered = false;
      let resumeDeliveryChannel = "none";
      if (resumeOptions.onResumeRequest) {
        try {
          await resumeOptions.onResumeRequest({
            formId: session.formId,
            sessionId: session.id,
            email,
            resumeUrl,
            expiresAt: created.record.expiresAt,
            token: created.token,
          });
          resumeDelivered = true;
          resumeDeliveryChannel = "hook";
        } catch (error) {
          logger.warn?.("[crownforms] resume link delivery hook failed", error);
        }
      }
      if (!resumeDelivered) {
        let resumeFormTitle = session.formId;
        try {
          const published = await store.getFormVersion(session.formId, session.formVersion);
          resumeFormTitle = published?.definition.title ?? published?.definition.name ?? session.formId;
        } catch {
          // Fall back to the form id in the email.
        }
        const queued = enqueueHostEmail({
          template: "resume_link",
          to: email,
          ...(sessionUser?.displayName ? { toName: sessionUser.displayName } : {}),
          subject: `Resume your ${resumeFormTitle} application`,
          text: `Hello,\n\nUse this single-use link to resume your ${resumeFormTitle} application:\n\n${resumeUrl}\n\nThis link expires at ${created.record.expiresAt}.\n\nIf you did not request this, you can ignore this email.\n`,
          html: `<p>Hello,</p><p>Use this single-use link to resume your ${escapeHtml(
            resumeFormTitle,
          )} application:</p><p><a href="${escapeHtml(resumeUrl)}">Resume your application</a></p><p>This link expires at ${escapeHtml(
            created.record.expiresAt,
          )}.</p><p>If you did not request this, you can ignore this email.</p>`,
          metadata: {
            formId: session.formId,
            sessionId: session.id,
            expiresAt: created.record.expiresAt,
          },
        });
        if (queued) {
          resumeDelivered = true;
          resumeDeliveryChannel = "smtp_outbox";
        }
      }
      auditLogin("resume.request", {
        ...(sessionUser ? { actorId: `user:${sessionUser.id}`, ...(sessionUser.email ? { actorEmail: sessionUser.email } : {}) } : {}),
        method,
        path: relativePath,
        status: 200,
        metadata: {
          formId: session.formId,
          sessionId: session.id,
          delivered: resumeDelivered,
          deliveryChannel: resumeDeliveryChannel,
        },
      });
      sendJson(response, 200, {
        ok: true,
        expiresAt: created.record.expiresAt,
        delivered: resumeDelivered,
        ...(resumeOptions.exposeLink === false ? {} : { resumeUrl }),
      });
      return;
    }

    // ---- Public case status lookup (case reference + email verification) ----
    if (method === "POST" && (relativePath === "/case-status" || relativePath === "/v1/case-status")) {
      let payload: Record<string, unknown> = {};
      try {
        const raw = await readNodeBody(request, 16 * 1024);
        const parsed = JSON.parse(raw.toString("utf8") || "{}") as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
      } catch {
        sendJson(response, 400, { error: { code: "invalid_json", message: "The request body must be valid JSON." } });
        return;
      }
      const reference = typeof payload.reference === "string" ? payload.reference.trim() : "";
      const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
      if (!reference || !email) {
        sendJson(response, 400, {
          error: { code: "missing_fields", message: "Enter your case reference and email address." },
        });
        return;
      }
      if (reference.length > 80 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
        sendJson(response, 400, {
          error: { code: "invalid_request", message: "Enter a valid case reference and email address." },
        });
        return;
      }
      const found = cases.findCaseForApplicant(reference, email);
      if (!found) {
        auditLogin("case.status.lookup", {
          method,
          path: relativePath,
          status: 404,
          metadata: { outcome: "not_found" },
        });
        sendJson(response, 404, {
          error: { code: "case_not_found", message: "No case matches that reference and email address." },
        });
        return;
      }
      auditLogin("case.status.lookup", {
        method,
        path: relativePath,
        status: 200,
        metadata: { outcome: "found", caseReference: found.reference, formId: found.formId },
      });
      sendJson(response, 200, { case: cases.publicCaseView(found) });
      return;
    }

    // ---- Payments: session payment-field checkout intents ----
    const sessionPaymentIntentMatch = /^(?:\/embed\/api)?(?:\/v1)?\/sessions\/([^/]+)\/payment-intents$/.exec(relativePath);
    if (method === "POST" && sessionPaymentIntentMatch) {
      if (!paymentsOptions) {
        sendJson(response, 404, { error: { code: "payments_disabled", message: "Payments are not enabled on this host." } });
        return;
      }
      let sessionId: string;
      try {
        sessionId = decodeURIComponent(sessionPaymentIntentMatch[1]!);
      } catch {
        sendJson(response, 400, { error: { code: "invalid_session_id", message: "Invalid form session id." } });
        return;
      }
      let payload: Record<string, unknown> = {};
      try {
        const raw = await readNodeBody(request, 16 * 1024);
        const parsed = JSON.parse(raw.toString("utf8") || "{}") as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
      } catch {
        sendJson(response, 400, { error: { code: "invalid_json", message: "The request body must be valid JSON." } });
        return;
      }
      const fieldKey = typeof payload.fieldKey === "string" ? payload.fieldKey.trim() : "";
      if (!fieldKey) {
        sendJson(response, 400, { error: { code: "missing_field_key", message: "fieldKey is required." } });
        return;
      }
      const session = await store.getSession(sessionId);
      if (!session) {
        sendJson(response, 404, { error: { code: "session_not_found", message: "The form session was not found." } });
        return;
      }
      const isEmbedRoute = relativePath.startsWith("/embed/api/");
      let principalId: string | null = null;
      if (options.principal) {
        try {
          const principalHeaders = new Headers();
          for (const [name, value] of Object.entries(request.headers)) {
            if (value !== undefined) principalHeaders.set(name, Array.isArray(value) ? value.join(", ") : value);
          }
          const principalRequest = new Request(new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`), {
            method,
            headers: principalHeaders,
          });
          const principal = await options.principal(principalRequest);
          principalId = principal?.id ?? null;
        } catch {
          principalId = null;
        }
      } else if (sessionUser) {
        principalId = `user:${sessionUser.id}`;
      } else {
        const cookies = parseCookies(request.headers.cookie ?? null);
        const anonymousToken = cookies[isEmbedRoute ? embedCookieName : cookieName];
        if (isCookieToken(anonymousToken)) principalId = anonymousToken;
      }
      if (!principalId) {
        sendJson(response, 401, { error: { code: "unauthenticated", message: "Open the form in this browser before paying." } });
        return;
      }
      if (session.ownerId !== principalId) {
        sendJson(response, 403, { error: { code: "forbidden", message: "You do not have access to this draft." } });
        return;
      }
      if (session.status !== "draft") {
        sendJson(response, 409, { error: { code: "session_submitted", message: "This form has already been submitted." } });
        return;
      }
      const published = await store.getFormVersion(session.formId, session.formVersion);
      if (!published) {
        sendJson(response, 404, { error: { code: "form_not_found", message: "The form definition was not found." } });
        return;
      }
      const engine = new FormEngine(published.definition, { now: clock() });
      engine.restoreSnapshot(session.engineState);
      const field = engine.getField(fieldKey);
      if (!field || field.type !== "payment") {
        sendJson(response, 400, {
          error: { code: "not_a_payment_field", message: `Field "${fieldKey}" is not a payment field on this form.` },
        });
        return;
      }
      if (!engine.isFieldVisible(field)) {
        sendJson(response, 403, { error: { code: "field_hidden", message: `Field "${fieldKey}" is not visible in the current form state.` } });
        return;
      }
      if (engine.isFieldReadOnly(field)) {
        sendJson(response, 403, { error: { code: "field_read_only", message: `Field "${fieldKey}" is read-only in the current form state.` } });
        return;
      }
      const payment = resolvePaymentFieldConfig(field.payment, (expression) => engine.evaluateValue(expression));
      const providerId = payment.provider || paymentsOptions.defaultProvider || "sandbox";
      const adapter = paymentAdapterFor(providerId);
      if (!adapter) {
        sendJson(response, 400, {
          error: { code: "unknown_payment_provider", message: `Payment provider "${providerId}" is not configured.` },
        });
        return;
      }
      if (!/^[A-Z]{3}$/.test(payment.currency)) {
        sendJson(response, 400, { error: { code: "invalid_payment_config", message: "The payment field currency is not valid." } });
        return;
      }
      const majorAmount = payment.amount !== undefined ? Number(payment.amount) : NaN;
      if (!Number.isFinite(majorAmount) || majorAmount <= 0 || majorAmount > 1_000_000) {
        sendJson(response, 400, {
          error: { code: "invalid_payment_config", message: `Payment field "${fieldKey}" has no valid amount configured.` },
        });
        return;
      }
      const amount = toMinorUnits(majorAmount, payment.currency);
      if (!Number.isInteger(amount) || amount < 1 || amount > 100_000_000) {
        sendJson(response, 400, {
          error: { code: "invalid_payment_config", message: `Payment field "${fieldKey}" resolves to an invalid amount.` },
        });
        return;
      }
      const returnUrlRaw = typeof payload.returnUrl === "string" ? payload.returnUrl.trim() : "";
      let returnUrl: string | undefined;
      if (returnUrlRaw) {
        try {
          const parsedUrl = new URL(returnUrlRaw);
          if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") throw new Error("protocol");
          returnUrl = parsedUrl.toString();
        } catch {
          sendJson(response, 400, { error: { code: "invalid_return_url", message: "returnUrl must be an http(s) URL." } });
          return;
        }
      }
      const idempotencyKey = typeof payload.idempotencyKey === "string" && payload.idempotencyKey.trim() !== ""
        ? payload.idempotencyKey.trim().slice(0, 200)
        : undefined;
      const reference = `PAY-${randomUUID().slice(0, 8).toUpperCase()}`;
      const result = await performPaymentIntent({
        adapter,
        amount,
        currency: payment.currency,
        reference,
        ...(payment.description ? { description: payment.description.slice(0, 500) } : {}),
        ...(returnUrl ? { returnUrl } : {}),
        metadata: { formId: session.formId, sessionId: session.id, fieldKey },
        ...(idempotencyKey ? { idempotencyKey } : {}),
        ...(payment.testMode !== undefined ? { testMode: payment.testMode } : {}),
        formId: session.formId,
        sessionId: session.id,
        fieldKey,
        method,
        path: relativePath,
      });
      sendJson(response, result.status, result.body);
      return;
    }

    // ---- Payments: intents, signed webhooks and public status ----
    const paymentIntentMatch = /^(?:\/v1)?\/payments\/intents$/.exec(relativePath);
    if (method === "POST" && paymentIntentMatch) {
      if (!paymentsOptions) {
        sendJson(response, 404, { error: { code: "payments_disabled", message: "Payments are not enabled on this host." } });
        return;
      }
      let payload: Record<string, unknown> = {};
      try {
        const raw = await readNodeBody(request, 32 * 1024);
        const parsed = JSON.parse(raw.toString("utf8") || "{}") as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
      } catch {
        sendJson(response, 400, { error: { code: "invalid_json", message: "The request body must be valid JSON." } });
        return;
      }
      const providerId = (typeof payload.provider === "string" && payload.provider.trim()) || paymentsOptions.defaultProvider || "sandbox";
      const adapter = paymentAdapterFor(providerId);
      if (!adapter) {
        sendJson(response, 400, {
          error: { code: "unknown_payment_provider", message: `Payment provider "${providerId}" is not configured.` },
        });
        return;
      }
      const currency = typeof payload.currency === "string" ? payload.currency.trim().toUpperCase() : "GBP";
      if (!/^[A-Z]{3}$/.test(currency)) {
        sendJson(response, 400, { error: { code: "invalid_currency", message: "currency must be a three-letter ISO code." } });
        return;
      }
      const rawAmount = payload.amount;
      const majorAmount = payload.amountMajor;
      let amount: number;
      if (typeof rawAmount === "number" || (typeof rawAmount === "string" && rawAmount.trim() !== "")) {
        amount = Number(rawAmount);
        if (!Number.isInteger(amount) || amount < 1 || amount > 100_000_000) {
          sendJson(response, 400, {
            error: { code: "invalid_amount", message: "amount must be a positive integer in minor units (for example pence)." },
          });
          return;
        }
      } else if (typeof majorAmount === "number" && Number.isFinite(majorAmount) && majorAmount > 0) {
        amount = toMinorUnits(majorAmount, currency);
        if (amount < 1) {
          sendJson(response, 400, { error: { code: "invalid_amount", message: "amountMajor is too small." } });
          return;
        }
        if (majorAmount > 1_000_000) {
          sendJson(response, 400, { error: { code: "invalid_amount", message: "amountMajor is too large." } });
          return;
        }
      } else {
        sendJson(response, 400, {
          error: { code: "invalid_amount", message: "Provide a positive integer amount (minor units) or amountMajor." },
        });
        return;
      }
      const referenceRaw = typeof payload.reference === "string" ? payload.reference.trim() : "";
      const reference = (referenceRaw || `PAY-${randomUUID().slice(0, 8).toUpperCase()}`).slice(0, 120);
      const description = typeof payload.description === "string" ? payload.description.trim().slice(0, 500) : undefined;
      const returnUrlRaw = typeof payload.returnUrl === "string" ? payload.returnUrl.trim() : "";
      let returnUrl: string | undefined;
      if (returnUrlRaw) {
        try {
          const parsedUrl = new URL(returnUrlRaw);
          if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") throw new Error("protocol");
          returnUrl = parsedUrl.toString();
        } catch {
          sendJson(response, 400, { error: { code: "invalid_return_url", message: "returnUrl must be an http(s) URL." } });
          return;
        }
      }
      const metadata: Record<string, string> = {};
      if (payload.metadata && typeof payload.metadata === "object" && !Array.isArray(payload.metadata)) {
        for (const [key, value] of Object.entries(payload.metadata as Record<string, unknown>)) {
          if (key.length <= 64 && (typeof value === "string" || typeof value === "number" || typeof value === "boolean")) {
            metadata[key] = String(value).slice(0, 500);
          }
        }
      }
      const idempotencyKey = typeof payload.idempotencyKey === "string" && payload.idempotencyKey.trim() !== ""
        ? payload.idempotencyKey.trim().slice(0, 200)
        : undefined;
      const testMode = typeof payload.testMode === "boolean" ? payload.testMode : undefined;
      const formIdValue = typeof payload.formId === "string" && payload.formId.trim() ? payload.formId.trim().slice(0, 160) : undefined;
      const sessionIdValue = typeof payload.sessionId === "string" && payload.sessionId.trim() ? payload.sessionId.trim().slice(0, 160) : undefined;
      const fieldKeyValue = typeof payload.fieldKey === "string" && payload.fieldKey.trim() ? payload.fieldKey.trim().slice(0, 160) : undefined;
      const result = await performPaymentIntent({
        adapter,
        amount,
        currency,
        reference,
        ...(description ? { description } : {}),
        ...(returnUrl ? { returnUrl } : {}),
        metadata,
        ...(idempotencyKey ? { idempotencyKey } : {}),
        ...(testMode !== undefined ? { testMode } : {}),
        ...(formIdValue ? { formId: formIdValue } : {}),
        ...(sessionIdValue ? { sessionId: sessionIdValue } : {}),
        ...(fieldKeyValue ? { fieldKey: fieldKeyValue } : {}),
        method,
        path: relativePath,
      });
      sendJson(response, result.status, result.body);
      return;
    }

    const paymentWebhookMatch = /^(?:\/v1)?\/payments\/webhooks\/([^/]+)$/.exec(relativePath);
    if (method === "POST" && paymentWebhookMatch) {
      if (!paymentsOptions) {
        sendJson(response, 404, { error: { code: "payments_disabled", message: "Payments are not enabled on this host." } });
        return;
      }
      let providerId: string;
      try {
        providerId = decodeURIComponent(paymentWebhookMatch[1]!);
      } catch {
        sendJson(response, 400, { error: { code: "invalid_provider", message: "Invalid payment provider." } });
        return;
      }
      const adapter = paymentAdapterFor(providerId);
      if (!adapter) {
        sendJson(response, 404, { error: { code: "unknown_payment_provider", message: "Unknown payment provider." } });
        return;
      }
      let rawBody: string;
      try {
        rawBody = (await readNodeBody(request, 512 * 1024)).toString("utf8");
      } catch {
        sendJson(response, 413, { error: { code: "payload_too_large", message: "The webhook payload is too large." } });
        return;
      }
      const headerRecord: Record<string, string | undefined> = {};
      for (const [name, value] of Object.entries(request.headers)) {
        headerRecord[name] = Array.isArray(value) ? value.join(", ") : value;
      }
      const config = paymentConfigFor(adapter.id);
      let signatureValid = false;
      try {
        signatureValid = await verifyPaymentWebhookSignature(adapter, rawBody, headerRecord, config);
      } catch {
        signatureValid = false;
      }
      if (!signatureValid) {
        auditLogin("payment.webhook_rejected", {
          method,
          path: relativePath,
          status: 401,
          metadata: { provider: adapter.id },
        });
        sendJson(response, 401, { error: { code: "invalid_signature", message: "Webhook signature verification failed." } });
        return;
      }
      let event;
      try {
        event = adapter.parseWebhook(rawBody, headerRecord, config);
      } catch {
        sendJson(response, 400, { error: { code: "invalid_webhook_payload", message: "Could not parse the webhook payload." } });
        return;
      }
      if (!event || typeof event.id !== "string" || event.id.trim() === "") {
        sendJson(response, 400, { error: { code: "invalid_webhook_payload", message: "Webhook payload is missing an event id." } });
        return;
      }
      const receivedAt = clock().toISOString();
      let rawPayload: unknown;
      try {
        rawPayload = JSON.parse(rawBody) as unknown;
      } catch {
        rawPayload = rawBody;
      }
      const fresh = paymentStore.recordEvent(adapter.id, event, rawPayload, receivedAt, true);
      if (!fresh) {
        sendJson(response, 200, { ok: true, duplicate: true });
        return;
      }
      const intent = paymentStore.findByIdentity(adapter.id, event.intentId, event.reference);
      let updatedIntent: StoredPaymentIntent | undefined;
      const previousStatus = intent?.status;
      if (intent && event.status) {
        updatedIntent = paymentStore.updateStatus(intent.id, event.status, receivedAt);
      }
      auditLogin("payment.webhook", {
        method,
        path: relativePath,
        status: 200,
        ...(intent ? { target: intent.id } : {}),
        metadata: {
          provider: adapter.id,
          eventId: event.id,
          type: event.type,
          ...(event.status ? { status: event.status } : {}),
          ...(updatedIntent ? { previousStatus } : {}),
        },
      });
      if (updatedIntent && previousStatus !== updatedIntent.status) {
        const trigger = paymentActionTriggerForStatus(updatedIntent.status);
        if (trigger) {
          try {
            await enqueuePaymentActions({
              intent: updatedIntent,
              trigger,
              event: {
                id: event.id,
                type: event.type,
                provider: adapter.id,
                ...(event.status ? { status: event.status } : {}),
              },
              now: receivedAt,
            });
          } catch (error) {
            logger.error?.("[crownforms] failed to queue payment webhook actions", error);
          }
        }
      }
      sendJson(response, 200, {
        ok: true,
        duplicate: false,
        event: {
          id: event.id,
          provider: adapter.id,
          type: event.type,
          ...(event.status ? { status: event.status } : {}),
          ...(intent ? { intentId: intent.id } : {}),
        },
      });
      return;
    }

    const paymentStatusMatch = /^(?:\/embed\/api)?(?:\/v1)?\/payments\/(?!intents$|webhooks$)([^/]+)$/.exec(relativePath);
    if (method === "GET" && paymentStatusMatch) {
      if (!paymentsOptions) {
        sendJson(response, 404, { error: { code: "payments_disabled", message: "Payments are not enabled on this host." } });
        return;
      }
      let intentId: string;
      try {
        intentId = decodeURIComponent(paymentStatusMatch[1]!);
      } catch {
        sendJson(response, 400, { error: { code: "invalid_intent_id", message: "Invalid payment intent id." } });
        return;
      }
      const intent = paymentStore.getIntent(intentId);
      if (!intent) {
        sendJson(response, 404, { error: { code: "payment_not_found", message: "The payment intent was not found." } });
        return;
      }
      sendJson(response, 200, { intent: paymentPublic(intent) });
      return;
    }

    const resumeMatch = /^\/resume\/([^/]+)$/.exec(relativePath);
    if (method === "GET" && resumeMatch) {
      let token: string;
      try {
        token = decodeURIComponent(resumeMatch[1]!);
      } catch {
        sendText(response, 400, "Invalid resume link.");
        return;
      }
      const record = resumeTokens.consume(token, clock());
      if (!record) {
        auditLogin("resume.consume_failed", { method, path: relativePath, status: 410 });
        sendText(response, 410, "This resume link is invalid, has expired or has already been used. Return to the form to start again.");
        return;
      }
      const session = await store.getSession(record.sessionId);
      if (!session || session.status !== "draft") {
        sendText(response, 410, "This draft is no longer available to resume.");
        return;
      }
      const target = `${basePath}/forms/${encodeURIComponent(session.formId)}?session=${encodeURIComponent(session.id)}`;
      auditLogin("resume.consume", {
        method,
        path: relativePath,
        status: 302,
        metadata: { formId: session.formId, sessionId: session.id, requestedBy: record.createdBy ?? "" },
      });
      if (session.ownerId.startsWith("user:")) {
        sendRedirect(response, 302, `${basePath}/login?returnTo=${encodeURIComponent(target)}`);
        return;
      }
      if (isCookieToken(session.ownerId)) {
        const secure = isSecureRequest(request);
        const cookiePath = basePath || "/";
        const cookie = `${cookieName}=${encodeURIComponent(session.ownerId)}; Path=${cookiePath}; HttpOnly; SameSite=Lax; Max-Age=${DEFAULT_COOKIE_MAX_AGE_SECONDS}${secure ? "; Secure" : ""}`;
        sendRedirect(response, 302, target, { "Set-Cookie": cookie });
        return;
      }
      sendRedirect(response, 302, target);
      return;
    }

    if (devReload && method === "GET" && relativePath === "/__dev/token") {
      let token = "";
      try {
        token = fs.readFileSync(path.resolve(moduleDirectory, "client", ".dev-reload"), "utf8").trim();
      } catch {
        token = "";
      }
      response.statusCode = 200;
      response.setHeader("content-type", "text/plain; charset=utf-8");
      response.setHeader("cache-control", "no-store");
      response.end(`${processBootId}:${token}`);
      return;
    }

    // ---- Public authentication routes ----
    if (method === "GET" && relativePath === "/auth/providers") {
      sendJson(response, 200, { providers: auth.listPublicProviders() });
      return;
    }
    if (method === "GET" && relativePath === "/auth/session") {
      sendJson(response, 200, {
        authenticated: Boolean(sessionUser),
        ...(sessionUser ? { user: auth.publicUser(sessionUser) } : {}),
      });
      return;
    }
    if (method === "POST" && relativePath === "/auth/passkeys/options") {
      if (!passkeyService) {
        sendJson(response, 404, {
          error: { code: "passkey_unavailable", message: "Passkey sign-in is not enabled on this host." },
        });
        return;
      }
      try {
        const context = passkeyRequestContext();
        const login = await passkeyService.loginOptions(context.rpID);
        sendJson(response, 200, { requestId: login.requestId, options: login.options });
      } catch (error) {
        const status = error instanceof MfaError ? error.status : 400;
        const code = error instanceof MfaError ? error.code : "passkey_unavailable";
        sendJson(response, status, {
          error: { code, message: error instanceof Error ? error.message : "Could not start passkey sign-in." },
        });
      }
      return;
    }
    if (method === "POST" && relativePath === "/auth/passkeys/callback") {
      if (!passkeyService) {
        sendJson(response, 404, {
          error: { code: "passkey_unavailable", message: "Passkey sign-in is not enabled on this host." },
        });
        return;
      }
      try {
        const raw = await readNodeBody(request, 64 * 1024);
        let payload: Record<string, unknown> = {};
        if (String(request.headers["content-type"] ?? "").includes("application/json")) {
          const parsed = JSON.parse(raw.toString("utf8") || "{}") as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
        } else {
          const fields = new URLSearchParams(raw.toString("utf8"));
          payload = {
            requestId: fields.get("requestId") ?? "",
            response: (() => {
              try {
                return JSON.parse(fields.get("response") ?? "null") as unknown;
              } catch {
                return null;
              }
            })(),
          };
        }
        const result = await passkeyService.verifyLogin(
          typeof payload.requestId === "string" ? payload.requestId : "",
          payload.response,
          passkeyRequestContext(),
        );
        const session = auth.issueActiveSession(result.userId);
        auditLogin("auth.login", {
          actorId: session.user.id,
          ...(session.user.email ? { actorEmail: session.user.email } : {}),
          method,
          path: relativePath,
          status: 200,
          metadata: { provider: "passkey", credentialId: result.credentialId },
        });
        sendJson(
          response,
          200,
          { authenticated: true, user: auth.publicUser(session.user), expiresAt: session.expiresAt },
          { "Set-Cookie": auth.sessionCookie(session.token, webRequest) },
        );
      } catch (error) {
        const status =
          error instanceof MfaError
            ? error.status
            : error instanceof AuthServiceError
              ? error.status
              : error instanceof SyntaxError
                ? 400
                : 400;
        const code =
          error instanceof MfaError
            ? error.code
            : error instanceof AuthServiceError
              ? error.code
              : "passkey_login_failed";
        sendJson(response, status, {
          error: { code, message: error instanceof Error ? error.message : "Passkey sign-in failed." },
        });
      }
      return;
    }
    const loginMatch = /^\/auth\/login\/([^/]+)$/.exec(relativePath);
    if (method === "GET" && loginMatch) {
      let providerId: string;
      try {
        providerId = decodeURIComponent(loginMatch[1]!);
      } catch {
        sendRedirect(response, 302, `${basePath}/login?error=${encodeURIComponent("Invalid sign-in provider.")}`);
        return;
      }
      try {
        const location = await auth.startLogin(providerId, webRequest, url.searchParams.get("returnTo"));
        sendRedirect(response, 302, location);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not start sign-in.";
        sendRedirect(response, 302, `${basePath}/login?error=${encodeURIComponent(message)}`);
      }
      return;
    }
    const samlMetadataMatch = /^\/auth\/saml\/([^/]+)\/metadata$/.exec(relativePath);
    if (method === "GET" && samlMetadataMatch) {
      try {
        const providerId = decodeURIComponent(samlMetadataMatch[1]!);
        const xml = auth.samlMetadata(providerId, webRequest);
        response.statusCode = 200;
        response.setHeader("content-type", "application/samlmetadata+xml; charset=utf-8");
        response.setHeader("cache-control", "no-store");
        response.end(xml);
      } catch (error) {
        const status = error instanceof AuthServiceError ? error.status : 400;
        const message = error instanceof Error ? error.message : "Could not build SAML metadata.";
        sendText(response, status, message);
      }
      return;
    }
    const samlSloMatch = /^\/auth\/saml\/([^/]+)\/slo$/.exec(relativePath);
    if ((method === "GET" || method === "POST") && samlSloMatch) {
      let providerId: string;
      try {
        providerId = decodeURIComponent(samlSloMatch[1]!);
      } catch {
        sendRedirect(response, 302, `${basePath}/login?error=${encodeURIComponent("Invalid SAML provider.")}`);
        return;
      }
      try {
        let samlRequest: string | undefined;
        let samlResponse: string | undefined;
        let relayState: string | undefined;
        if (method === "POST") {
          const raw = await readNodeBody(request, 512 * 1024);
          let fields: Record<string, string> = {};
          if (String(request.headers["content-type"] ?? "").includes("application/json")) {
            const parsed = JSON.parse(raw.toString("utf8") || "{}") as Record<string, unknown>;
            for (const [key, value] of Object.entries(parsed)) {
              if (typeof value === "string") fields[key] = value;
            }
          } else {
            fields = Object.fromEntries(new URLSearchParams(raw.toString("utf8")).entries());
          }
          samlRequest = fields.SAMLRequest?.trim() || undefined;
          samlResponse = fields.SAMLResponse?.trim() || undefined;
          relayState = fields.RelayState?.trim() || undefined;
        }
        const result = await auth.completeSamlLogout(providerId, webRequest, {
          method,
          rawQuery: url.search.replace(/^\?/, ""),
          ...(samlRequest ? { samlRequest } : {}),
          ...(samlResponse ? { samlResponse } : {}),
          ...(relayState ? { relayState } : {}),
        });
        auditLogin("auth.saml_logout", {
          ...(sessionUser ? { actorId: `user:${sessionUser.id}` } : {}),
          ...(sessionUser?.email ? { actorEmail: sessionUser.email } : {}),
          method,
          path: relativePath,
          status: 302,
          metadata: {
            provider: providerId,
            idpInitiated: result.idpInitiated,
            revokedSessions: result.revokedSessions,
          },
        });
        sendRedirect(response, 302, result.redirectUrl, { "Set-Cookie": auth.clearSessionCookie(webRequest) });
      } catch (error) {
        const message = error instanceof Error ? error.message : "SAML logout failed.";
        sendRedirect(response, 302, `${basePath}/login?error=${encodeURIComponent(message)}`);
      }
      return;
    }
    const callbackMatch = /^\/auth\/callback\/([^/]+)$/.exec(relativePath);
    if ((method === "GET" || method === "POST") && callbackMatch) {
      let providerId: string;
      try {
        providerId = decodeURIComponent(callbackMatch[1]!);
      } catch {
        sendRedirect(response, 302, `${basePath}/login?error=${encodeURIComponent("Invalid sign-in provider.")}`);
        return;
      }
      try {
        let params: {
          code?: string;
          state?: string;
          error?: string;
          errorDescription?: string;
          samlResponse?: string;
          relayState?: string;
        };
        if (method === "GET") {
          const code = url.searchParams.get("code");
          const state = url.searchParams.get("state");
          const error = url.searchParams.get("error");
          const errorDescription = url.searchParams.get("error_description");
          const samlResponse = url.searchParams.get("SAMLResponse");
          const relayState = url.searchParams.get("RelayState");
          params = {
            ...(code ? { code } : {}),
            ...(state ? { state } : {}),
            ...(error ? { error } : {}),
            ...(errorDescription ? { errorDescription } : {}),
            ...(samlResponse ? { samlResponse } : {}),
            ...(relayState ? { relayState } : {}),
          };
        } else {
          const raw = await readNodeBody(request);
          let fields: Record<string, string> = {};
          if (String(request.headers["content-type"] ?? "").includes("application/json")) {
            const parsed = JSON.parse(raw.toString("utf8") || "{}") as Record<string, unknown>;
            for (const [key, value] of Object.entries(parsed)) if (typeof value === "string") fields[key] = value;
          } else {
            fields = Object.fromEntries(new URLSearchParams(raw.toString("utf8")).entries());
          }
          params = {
            ...(fields.code ? { code: fields.code } : {}),
            ...(fields.state ? { state: fields.state } : {}),
            ...(fields.error ? { error: fields.error } : {}),
            ...(fields.error_description ? { errorDescription: fields.error_description } : {}),
            ...(fields.SAMLResponse ? { samlResponse: fields.SAMLResponse } : {}),
            ...(fields.RelayState ? { relayState: fields.RelayState } : {}),
          };
        }
        const result = await auth.completeLogin(providerId, webRequest, params);
        auditLogin("auth.login", {
          actorId: result.user.id,
          ...(result.user.email ? { actorEmail: result.user.email } : {}),
          method,
          path: relativePath,
          status: 302,
          metadata: { provider: providerId },
        });
        sendRedirect(response, 302, result.returnTo, {
          "Set-Cookie": auth.sessionCookie(result.token, webRequest),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Sign-in failed.";
        sendRedirect(response, 302, `${basePath}/login?error=${encodeURIComponent(message)}`);
      }
      return;
    }
    if (method === "POST" && relativePath === "/auth/fake") {
      try {
        const raw = await readNodeBody(request);
        let fields: Record<string, string> = {};
        if (String(request.headers["content-type"] ?? "").includes("application/json")) {
          const parsed = JSON.parse(raw.toString("utf8") || "{}") as Record<string, unknown>;
          for (const [key, value] of Object.entries(parsed)) if (typeof value === "string") fields[key] = value;
        } else {
          fields = Object.fromEntries(new URLSearchParams(raw.toString("utf8")).entries());
        }
        const returnTo = sanitizeReturnTo(fields.returnTo, `${basePath}/`);
        const session = auth.loginFake({
          ...(fields.displayName ? { displayName: fields.displayName } : {}),
          ...(fields.email ? { email: fields.email } : {}),
        });
        auditLogin("auth.login", {
          actorId: session.user.id,
          ...(session.user.email ? { actorEmail: session.user.email } : {}),
          method,
          path: relativePath,
          status: 302,
          metadata: { provider: "fake" },
        });
        sendRedirect(response, 302, returnTo, { "Set-Cookie": auth.sessionCookie(session.token, webRequest) });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Sign-in failed.";
        sendRedirect(response, 302, `${basePath}/login?error=${encodeURIComponent(message)}`);
      }
      return;
    }
    if ((method === "GET" || method === "POST") && relativePath === "/auth/logout") {
      const currentUser = auth.authenticate(webRequest);
      const returnTo = sanitizeReturnTo(url.searchParams.get("returnTo"), `${basePath}/`);
      const samlLogout = await auth.startLogout(webRequest, currentUser, returnTo);
      auth.revokeSession(webRequest);
      auditLogin("auth.logout", {
        ...(currentUser ? { actorId: currentUser.id } : {}),
        ...(currentUser?.email ? { actorEmail: currentUser.email } : {}),
        method,
        path: relativePath,
        status: 302,
        ...(samlLogout.redirectUrl
          ? { metadata: { provider: samlLogout.providerId ?? "", samlLogout: true } }
          : {}),
      });
      sendRedirect(response, 302, samlLogout.redirectUrl ?? returnTo, { "Set-Cookie": auth.clearSessionCookie(webRequest) });
      return;
    }

    if (
      (method === "GET" || method === "HEAD") &&
      options.ui !== false &&
      relativePath === "/embed/crownforms-form.js"
    ) {
      const body = readAsset("crownforms-form.js");
      if (!body) {
        sendText(response, 404, "Embed script not found. Build @crownforms/host before serving the UI.");
        return;
      }
      response.statusCode = 200;
      response.setHeader("content-type", "text/javascript; charset=utf-8");
      response.setHeader("cache-control", "public, max-age=300");
      response.setHeader("access-control-allow-origin", "*");
      response.end(method === "HEAD" ? undefined : body);
      return;
    }

    if ((method === "GET" || method === "HEAD") && relativePath === "/manifest.webmanifest") {
      const manifest = {
        name: "CrownForms",
        short_name: "CrownForms",
        start_url: basePath ? `${basePath}/` : "/",
        scope: basePath ? `${basePath}/` : "/",
        display: "standalone",
        background_color: "#ffffff",
        theme_color: options.ui === false ? "#1d70b8" : "#1d70b8",
        icons: [
          {
            src: `${basePath}/assets/crownforms-logo.png`,
            sizes: "any",
            type: "image/png",
          },
        ],
      };
      response.statusCode = 200;
      response.setHeader("content-type", "application/manifest+json; charset=utf-8");
      response.setHeader("cache-control", "no-cache");
      response.end(method === "HEAD" ? undefined : JSON.stringify(manifest));
      return;
    }

    if ((method === "GET" || method === "HEAD") && relativePath === "/sw.js") {
      const body = readAsset("sw.js");
      if (!body) {
        sendText(response, 404, "Offline service worker not found. Build @crownforms/host before serving the UI.");
        return;
      }
      response.statusCode = 200;
      response.setHeader("content-type", "text/javascript; charset=utf-8");
      response.setHeader("cache-control", "no-cache");
      response.setHeader("service-worker-allowed", "/");
      response.end(method === "HEAD" ? undefined : body);
      return;
    }

    if ((method === "GET" || method === "HEAD") && relativePath.startsWith("/assets/")) {
      const filename = relativePath.slice("/assets/".length);
      const isHostAsset =
        filename === "host-client.js" ||
        filename === "host-client.css" ||
        filename === "crownforms-logo.png" ||
        filename === "crownforms-mark.png";
      const isGovukAsset =
        (filename.startsWith("fonts/") || filename.startsWith("images/")) &&
        !filename.includes("..") &&
        !filename.includes("\\");
      if (!isHostAsset && !isGovukAsset) {
        sendText(response, 404, "Not found.");
        return;
      }
      const body = readAsset(filename);
      if (!body) {
        sendText(response, 404, "Host asset not found. Build @crownforms/host before serving the UI.");
        return;
      }
      const extension = path.extname(filename).toLowerCase();
      const contentType =
        extension === ".js"
          ? "text/javascript; charset=utf-8"
          : extension === ".css"
            ? "text/css; charset=utf-8"
            : extension === ".woff2"
              ? "font/woff2"
              : extension === ".woff"
                ? "font/woff"
                : extension === ".svg"
                  ? "image/svg+xml"
                  : extension === ".png"
                    ? "image/png"
                    : extension === ".ico"
                      ? "image/x-icon"
                      : "application/octet-stream";
      response.statusCode = 200;
      response.setHeader("content-type", contentType);
      response.setHeader("cache-control", isHostAsset ? "no-cache" : "public, max-age=86400");
      response.end(method === "HEAD" ? undefined : body);
      return;
    }

    if (relativePath === "/scim" || relativePath.startsWith("/scim/")) {
      if (!scimHandler) {
        sendText(response, 404, "Not found.");
        return;
      }
      const fetchRequest = await nodeRequestToFetch(request, {});
      const fetchResponse = await scimHandler.fetch(fetchRequest, relativePath);
      await writeFetchResponse(fetchResponse, response);
      return;
    }

    if (relativePath === "/admin/api" || relativePath.startsWith("/admin/api/")) {
      if (!adminEnabled || !adminApi) {
        sendText(response, 404, "Not found.");
        return;
      }
      const fetchRequest = await nodeRequestToFetch(request, {});
      const fetchResponse = await adminApi.fetch(fetchRequest, relativePath);
      await writeFetchResponse(fetchResponse, response);
      return;
    }

    const resolveApiFormId = async (path: string): Promise<string | null> => {
      let normalized = path;
      if (normalized === "/embed/api") normalized = "/";
      else if (normalized.startsWith("/embed/api/")) normalized = normalized.slice("/embed/api".length);
      let match = /^\/v1\/forms\/([^/]+)\/(?:current|sessions)$/.exec(normalized);
      if (!match) match = /^\/v1\/forms\/([^/]+)\/versions\/[^/]+$/.exec(normalized);
      if (match) {
        try {
          return decodeURIComponent(match[1]!);
        } catch {
          return null;
        }
      }
      match = /^\/v1\/sessions\/([^/]+)(?:\/|$)/.exec(normalized);
      if (match) {
        try {
          const session = await store.getSession(decodeURIComponent(match[1]!));
          return session?.formId ?? null;
        } catch {
          return null;
        }
      }
      return null;
    };
    const apiRequiresLogin = async (path: string): Promise<boolean> => {
      const formId = await resolveApiFormId(path);
      if (!formId || auth.isAnonymousAllowed(formId)) return false;
      if (sessionUser) return false;
      if (options.principal) {
        const identity = await options.principal(webRequest);
        if (identity) return false;
      }
      return true;
    };
    const isEmbedApi = relativePath === "/embed/api" || relativePath.startsWith("/embed/api/");
    const isUploadPath = relativePath === "/uploads" || relativePath.startsWith("/uploads/");
    if (
      (isEmbedApi && options.ui !== false) ||
      relativePath === "/v1" ||
      relativePath.startsWith("/v1/") ||
      isUploadPath
    ) {
      if (await apiRequiresLogin(relativePath)) {
        sendJson(response, 401, {
          error: { code: "login_required", message: "Sign in with an identity provider to complete this form." },
        });
        return;
      }
      if (captchaBootstrap && captchaInput) {
        const authorityPath = isEmbedApi ? relativePath.slice("/embed/api".length) || "/" : relativePath;
        let captchaAction: "session" | "submit" | null = null;
        let captchaFormId: string | undefined;
        const sessionCreateMatch = /^\/v1\/forms\/([^/]+)\/sessions$/.exec(authorityPath);
        if (method === "POST" && sessionCreateMatch) {
          captchaAction = "session";
          try {
            captchaFormId = decodeURIComponent(sessionCreateMatch[1]!);
          } catch {
            captchaFormId = undefined;
          }
        } else if (method === "POST" && /^\/v1\/sessions\/[^/]+\/submit$/.test(authorityPath)) {
          const submitMatch = /^\/v1\/sessions\/([^/]+)\/submit$/.exec(authorityPath);
          captchaAction = "submit";
          if (submitMatch) {
            try {
              const session = await store.getSession(decodeURIComponent(submitMatch[1]!));
              captchaFormId = session?.formId;
            } catch {
              captchaFormId = undefined;
            }
          }
        }
        if (captchaAction) {
          const captchaCheck = await verifyHostCaptcha(request, captchaAction, captchaFormId);
          if (!captchaCheck.ok) {
            auditLogin(captchaCheck.code === "captcha_required" ? "captcha.required" : "captcha.failed", {
              method,
              path: relativePath,
              status: 403,
              metadata: {
                provider: captchaCheck.provider,
                action: captchaAction,
                ...(captchaFormId ? { formId: captchaFormId } : {}),
                ...(captchaCheck.errorCodes ? { errorCodes: captchaCheck.errorCodes } : {}),
              },
            });
            sendJson(response, 403, {
              error: {
                code: captchaCheck.code,
                message: captchaCheck.message,
                ...(captchaCheck.errorCodes ? { details: { errorCodes: captchaCheck.errorCodes } } : {}),
              },
            });
            return;
          }
          auditLogin("captcha.verified", {
            method,
            path: relativePath,
            status: 200,
            metadata: { provider: captchaProvider, action: captchaAction, ...(captchaFormId ? { formId: captchaFormId } : {}) },
          });
        }
      }
      const { extraHeaders, setCookies } = isEmbedApi ? embedCookieHeaders(request) : defaultCookieHeaders(request);
      const fetchRequest = await nodeRequestToFetch(request, extraHeaders);
      const fetchResponse = await (isEmbedApi ? embedAuthorityHandler : authorityHandler).fetch(fetchRequest);
      await writeFetchResponse(fetchResponse, response, setCookies);
      return;
    }

    if (
      adminEnabled &&
      options.ui !== false &&
      (method === "GET" || method === "HEAD") &&
      (relativePath === "/admin" || relativePath.startsWith("/admin/"))
    ) {
      const bootstrap = await renderBootstrap(webRequest);
      const html = renderHostHtml(bootstrap, "CrownForms admin", { devReload });
      response.statusCode = 200;
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.setHeader("cache-control", "no-store");
      response.end(method === "HEAD" ? undefined : html);
      return;
    }

    if (
      (method === "GET" || method === "HEAD") &&
      options.ui !== false &&
      (relativePath === "/login" || relativePath === "/login/")
    ) {
      const bootstrap = await renderBootstrap(webRequest);
      bootstrap.page = "login";
      const html = renderHostHtml(bootstrap, "Sign in - CrownForms", { devReload });
      response.statusCode = 200;
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.setHeader("cache-control", "no-store");
      response.end(method === "HEAD" ? undefined : html);
      return;
    }

    if (
      (method === "GET" || method === "HEAD") &&
      options.ui !== false &&
      (relativePath === "/case-status" || relativePath === "/case-status/")
    ) {
      const bootstrap = await renderBootstrap(webRequest);
      bootstrap.page = "case-status";
      const html = renderHostHtml(bootstrap, "Track a case - CrownForms", { devReload });
      response.statusCode = 200;
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.setHeader("cache-control", "no-store");
      response.end(method === "HEAD" ? undefined : html);
      return;
    }

    const embedFormMatch = /^\/embed\/forms\/([^/]+)\/?$/.exec(relativePath);
    if (
      (method === "GET" || method === "HEAD") &&
      options.ui !== false &&
      embedFormMatch
    ) {
      let formId: string;
      try {
        formId = decodeURIComponent(embedFormMatch[1]!);
      } catch {
        sendText(response, 400, "Invalid form ID.");
        return;
      }
      const published = await store.getCurrentFormVersion(formId);
      const bootstrap = await renderBootstrap(webRequest, { formId });
      bootstrap.formId = formId;
      bootstrap.embed = true;
      if (published && !auth.isAnonymousAllowed(formId) && !sessionUser) {
        bootstrap.requireLogin = true;
      }
      const form = bootstrap.forms.find((candidate) => candidate.id === formId);
      const html = renderHostHtml(
        bootstrap,
        form ? bootstrap.theme?.documentTitle || `${form.title} - CrownForms` : "Form not found - CrownForms",
        { devReload },
      );
      response.statusCode = 200;
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.setHeader("cache-control", "no-store");
      response.setHeader("content-security-policy", "frame-ancestors *");
      response.end(method === "HEAD" ? undefined : html);
      return;
    }

    if (
      (method === "GET" || method === "HEAD") &&
      options.ui !== false &&
      (relativePath === "/" || relativePath === "/index.html" || relativePath.startsWith("/forms/"))
    ) {
      const { setCookies } = defaultCookieHeaders(request);
      const formMatch = /^\/forms\/([^/]+)\/?$/.exec(relativePath);
      let requestedFormId: string | undefined;
      if (formMatch) {
        try {
          const formId = decodeURIComponent(formMatch[1]!);
          const published = await store.getCurrentFormVersion(formId);
          if (published && !auth.isAnonymousAllowed(formId) && !sessionUser) {
            sendRedirect(
              response,
              302,
              `${basePath}/login?returnTo=${encodeURIComponent(`${pathname}${url.search}`)}`,
            );
            return;
          }
          requestedFormId = formId;
        } catch {
          // Leave formId unset; the client will show a missing-form message.
        }
      }
      const bootstrap = await renderBootstrap(webRequest, requestedFormId ? { formId: requestedFormId } : {});
      if (requestedFormId) bootstrap.formId = requestedFormId;
      const html = renderHostHtml(bootstrap, bootstrap.theme?.documentTitle || "CrownForms", { devReload });
      response.statusCode = 200;
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.setHeader("cache-control", "no-store");
      if (setCookies.length > 0) response.setHeader("set-cookie", setCookies);
      response.end(method === "HEAD" ? undefined : html);
      return;
    }

    sendText(response, 404, "Not found.");
  };

  const nodeHandler: http.RequestListener = (request, response) => {
    const method = (request.method ?? "GET").toUpperCase();
    let rawPath = "/";
    try {
      rawPath = new URL(request.url ?? "/", "http://localhost").pathname;
    } catch {
      rawPath = (request.url ?? "/").split("?")[0] || "/";
    }
    // Avoid persisting single-use resume tokens or other path secrets in logs/traces.
    const logPath = rawPath
      .replace(/\/resume\/[^/]+/g, "/resume/[redacted]")
      .replace(/\/__dev\/token$/g, "/__dev/[redacted]");
    const headerValue = (name: string): string | undefined => {
      const value = request.headers[name];
      if (Array.isArray(value)) return value[0];
      return typeof value === "string" ? value : undefined;
    };
    const traceparent = headerValue("traceparent");
    const traceId =
      headerValue("x-crownforms-trace-id") ?? headerValue("x-request-id") ?? undefined;
    const requestId = headerValue("x-request-id")?.trim() || undefined;
    // Always create a root request span; when structured logging is silent or
    // logSpans is disabled this is cheap and still gives nested /v1 handlers a
    // consistent W3C traceparent to continue.
    const span = logger.startSpan("http.request", {
      kind: "server",
      ...(traceparent ? { traceparent } : {}),
      ...(traceId ? { traceId } : {}),
      fields: { method, path: logPath },
    });
    const outgoingTraceparent = formatTraceparent({
      traceId: span.traceId,
      spanId: span.spanId,
      sampled: span.sampled,
    });
    // The authority handler runs inside this request; propagate this span as its parent.
    request.headers.traceparent = outgoingTraceparent;
    request.headers["x-crownforms-trace-id"] = span.traceId;
    response.setHeader("x-crownforms-trace-id", span.traceId);
    response.setHeader("traceparent", outgoingTraceparent);
    let completed = false;
    const completeSpan = (): void => {
      if (completed) return;
      completed = true;
      const status = response.statusCode;
      span.end(
        { method, path: logPath, status, ...(requestId ? { requestId } : {}) },
        status >= 500 ? "error" : status >= 400 ? "warn" : "info",
      );
    };
    response.once("finish", completeSpan);
    response.once("close", completeSpan);
    void handleRequest(request, response).catch((error: unknown) => {
      logger.error("[crownforms] host request failed", error, {
        method,
        path: logPath,
        ...(requestId ? { requestId } : {}),
      });
      span.fail(error, { method, path: logPath });
      if (!response.headersSent) {
        response.statusCode = 500;
        response.setHeader("content-type", "application/json; charset=utf-8");
        response.setHeader("cache-control", "no-store");
        response.end(JSON.stringify({ error: { code: "internal_error", message: "An unexpected server error occurred." } }));
      } else {
        response.end();
      }
    });
  };

  const processOutboxOnce = async (): Promise<number> => {
    if (!outboxOptions || outboxRunning) return 0;
    outboxRunning = true;
    try {
      const events: FormAuthorityOutboxEvent[] = await store.claimOutboxEvents!({
        limit: outboxOptions.batchSize,
        now: clock().toISOString(),
        leaseMs: outboxOptions.leaseMs,
      });
      let processed = 0;
      for (const event of events) {
        try {
          if (event.type === "payment.action") {
            await executePaymentOutboxEvent(event);
          } else {
            await service.dispatchOutboxEvent(event);
          }
          await store.completeOutboxEvent!(event.id, clock().toISOString());
          processed += 1;
        } catch (error) {
          const attempts = event.attempts;
          const delay = Math.min(
            outboxOptions.maxDelayMs,
            outboxOptions.baseDelayMs * 2 ** Math.max(0, attempts - 1),
          );
          const availableAt = new Date(clock().getTime() + delay).toISOString();
          const message = error instanceof Error ? error.message : String(error);
          await store.failOutboxEvent!(event.id, {
            now: clock().toISOString(),
            attempts,
            availableAt,
            lastError: message.slice(0, 2000),
            maxAttempts: outboxOptions.maxAttempts,
          });
          logger.warn?.(
            `[crownforms] outbox event ${event.id} failed (attempt ${attempts}/${outboxOptions.maxAttempts}): ${message}`,
          );
        }
      }
      return processed;
    } finally {
      outboxRunning = false;
    }
  };

  const startOutbox = (): void => {
    if (!outboxOptions || outboxTimer || closed) return;
    outboxTimer = setInterval(() => {
      void traceWorker("outbox", processOutboxOnce).catch((error: unknown) => {
        if (!closed) logger.error("[crownforms] outbox worker failed", error);
      });
    }, outboxOptions.intervalMs);
    outboxTimer.unref?.();
  };

  const stopOutbox = (): void => {
    if (!outboxTimer) return;
    clearInterval(outboxTimer);
    outboxTimer = null;
  };

  const pruneSessions = async (): Promise<number> => {
    if (!retentionOptions) return 0;
    const nowMs = clock().getTime();
    let removed = 0;
    if (retentionOptions.draftMaxAgeMs !== false) {
      const cutoff = new Date(nowMs - retentionOptions.draftMaxAgeMs).toISOString();
      removed += await store.deleteSessionsBefore(cutoff, { status: "draft" });
    }
    if (retentionOptions.submittedMaxAgeMs !== false) {
      const cutoff = new Date(nowMs - retentionOptions.submittedMaxAgeMs).toISOString();
      removed += await store.deleteSessionsBefore(cutoff, { status: "submitted" });
    }
    if (retentionOptions.submissionsMaxAgeMs !== false && retentionOptions.submissionsMaxAgeMs !== undefined) {
      const cutoff = new Date(nowMs - retentionOptions.submissionsMaxAgeMs).toISOString();
      const rollups = store.summarizeSubmissionsBefore
        ? await store.summarizeSubmissionsBefore(cutoff)
        : [];
      const removedSubmissions = store.deleteSubmissionsBefore
        ? await store.deleteSubmissionsBefore(cutoff)
        : 0;
      if (removedSubmissions > 0 && rollups.length > 0) {
        analyticsRollups.addSubmissions(rollups, clock().toISOString());
      }
    }
    return removed;
  };

  const pruneAnalyticsRollups = (beforeDay: string): number => analyticsRollups.pruneBefore(beforeDay);

  const startRetention = (): void => {
    if (!retentionOptions || retentionTimer || closed) return;
    if (
      retentionOptions.draftMaxAgeMs === false &&
      retentionOptions.submittedMaxAgeMs === false &&
      (retentionOptions.submissionsMaxAgeMs === false || retentionOptions.submissionsMaxAgeMs === undefined)
    )
      return;
    retentionTimer = setInterval(() => {
      void traceWorker("retention", pruneSessions).catch((error: unknown) => {
        if (!closed) logger.error("[crownforms] session retention cleanup failed", error);
      });
    }, retentionOptions.intervalMs);
    retentionTimer.unref?.();
  };

  const stopRetention = (): void => {
    if (!retentionTimer) return;
    clearInterval(retentionTimer);
    retentionTimer = null;
  };

  const executeExportSchedule = async (
    schedule: ExportSchedule,
    trigger: "manual" | "scheduled",
    actor?: { id: string; email?: string },
  ): Promise<ExportRun> => {
    const run = await runExportSchedule(
      {
        schedules: exportSchedules,
        store,
        directory: scheduledExportOptions.directory,
        now: clock,
        readUpload: (id) => service.readStoredUpload(id),
        readUploadMetadata: (id) => service.readStoredUploadMetadata(id),
        resolvePiiPolicy: (formId) => piiPolicies.getEffectivePolicy(formId),
        audit: auditLog,
      },
      schedule,
      trigger,
      actor,
    );
    publishHostEvent("export.run", {
      runId: run.id,
      scheduleId: schedule.id,
      scheduleName: schedule.name,
      trigger,
      format: run.format,
      status: run.status,
      rowCount: run.rowCount ?? 0,
      ...(run.filename ? { filename: run.filename } : {}),
    });
    return run;
  };

  const runSavedExport = async (
    scheduleId: string,
    actor?: { id: string; email?: string },
  ): Promise<ExportRun | undefined> => {
    const schedule = exportSchedules.getSchedule(scheduleId);
    if (!schedule) return undefined;
    return executeExportSchedule(schedule, "manual", actor);
  };

  const processScheduledExportsOnce = async (): Promise<number> => {
    if (scheduledExportsRunning) return 0;
    scheduledExportsRunning = true;
    try {
      const nowDate = clock();
      const nowIso = nowDate.toISOString();
      const due = exportSchedules.listDueSchedules(nowIso);
      let processed = 0;
      for (const schedule of due) {
        if (!schedule.nextRunAt) continue;
        const nextRunAt = computeNextExportRun(schedule, nowDate);
        if (!nextRunAt) continue;
        if (!exportSchedules.claimScheduleRun(schedule.id, schedule.nextRunAt, nextRunAt)) continue;
        const run = await executeExportSchedule(schedule, "scheduled");
        processed += 1;
        if (run.status === "failed") {
          logger.warn?.(
            `[crownforms] scheduled export "${schedule.name}" failed: ${run.error ?? "unknown error"}`,
          );
        }
      }
      return processed;
    } finally {
      scheduledExportsRunning = false;
    }
  };

  const startScheduledExports = (): void => {
    if (scheduledExportsTimer || closed) return;
    scheduledExportsTimer = setInterval(() => {
      void traceWorker("scheduled_exports", processScheduledExportsOnce).catch((error: unknown) => {
        if (!closed) logger.error("[crownforms] scheduled export worker failed", error);
      });
    }, scheduledExportOptions.intervalMs);
    scheduledExportsTimer.unref?.();
  };

  const stopScheduledExports = (): void => {
    if (!scheduledExportsTimer) return;
    clearInterval(scheduledExportsTimer);
    scheduledExportsTimer = null;
  };

  const processEventDeliveriesNow = async (): Promise<number> => {
    if (webhookRunning) return 0;
    webhookRunning = true;
    try {
      return await processEventDeliveriesOnce({
        store: eventSubscriptions,
        now: clock,
        fetchImpl: webhookOptions.fetchImpl,
        allowPrivate: webhookOptions.allowPrivate,
        timeoutMs: webhookOptions.timeoutMs,
        maxAttempts: webhookOptions.maxAttempts,
        baseDelayMs: webhookOptions.baseDelayMs,
        maxDelayMs: webhookOptions.maxDelayMs,
        leaseMs: webhookOptions.leaseMs,
        batchSize: webhookOptions.batchSize,
        audit: auditLog,
      });
    } finally {
      webhookRunning = false;
    }
  };

  const startEventDeliveries = (): void => {
    if (webhookTimer || closed) return;
    webhookTimer = setInterval(() => {
      void traceWorker("event_deliveries", processEventDeliveriesNow).catch((error: unknown) => {
        if (!closed) logger.error("[crownforms] webhook delivery worker failed", error);
      });
    }, webhookOptions.intervalMs);
    webhookTimer.unref?.();
  };

  const stopEventDeliveries = (): void => {
    if (!webhookTimer) return;
    clearInterval(webhookTimer);
    webhookTimer = null;
  };

  const processEmailOutboxNow = async (): Promise<number> => {
    if (emailRunning) return 0;
    emailRunning = true;
    try {
      return await processEmailOutboxOnce({
        outbox: emailOutbox,
        resolveConnector: (connectorRef) => resolveEmailConnector(connectorRef),
        now: clock,
        ...(emailOptions.sendMail ? { sendMail: emailOptions.sendMail } : {}),
        maxAttempts: emailOptions.maxAttempts,
        baseDelayMs: emailOptions.baseDelayMs,
        maxDelayMs: emailOptions.maxDelayMs,
        leaseMs: emailOptions.leaseMs,
        batchSize: emailOptions.batchSize,
        audit: auditLog,
      });
    } finally {
      emailRunning = false;
    }
  };

  const startEmailOutbox = (): void => {
    if (emailTimer || closed) return;
    emailTimer = setInterval(() => {
      void traceWorker("email_outbox", processEmailOutboxNow).catch((error: unknown) => {
        if (!closed) logger.error("[crownforms] email outbox worker failed", error);
      });
    }, emailOptions.intervalMs);
    emailTimer.unref?.();
  };

  const stopEmailOutbox = (): void => {
    if (!emailTimer) return;
    clearInterval(emailTimer);
    emailTimer = null;
  };

  const processCaseSlaNow = async (): Promise<number> => {
    if (caseSlaRunning) return 0;
    caseSlaRunning = true;
    try {
      const nowDate = clock();
      const nowIso = nowDate.toISOString();
      const globalSteps = caseAutomationOptions.escalationSteps;
      const candidates = cases.listSlaCandidateCases(200);
      let processed = 0;
      for (const record of candidates) {
        if (!record.slaDueAt) continue;
        const dueMs = Date.parse(record.slaDueAt);
        if (Number.isNaN(dueMs)) continue;
        let steps = globalSteps;
        try {
          const published = await store.getFormVersion(record.formId, record.formVersion);
          const automation = published ? getCaseAutomationConfig(published.definition) : undefined;
          if (automation && automation.escalationSteps.length > 0) {
            steps = normalizeCaseEscalationSteps(
              automation.escalationSteps as CaseEscalationStep[],
              caseAutomationOptions.escalationNote,
            );
          }
        } catch (error) {
          logger.warn?.("[crownforms] case escalation policy could not be loaded", error);
        }
        const applied = new Set(cases.listEscalations(record.id).map((entry) => entry.stepId));
        for (const [stepIndex, step] of steps.entries()) {
          if (applied.has(step.id)) continue;
          const stepDueMs = dueMs + step.dueOffsetMinutes * 60_000;
          if (nowDate.getTime() < stepDueMs) continue;
          const note = step.note ?? caseAutomationOptions.escalationNote;
          const result = cases.applyEscalationStep(
            record.id,
            step,
            { id: "system", ...(caseAutomationOptions.escalationEmail ? { email: caseAutomationOptions.escalationEmail } : {}) },
            nowIso,
          );
          if (!result || !result.applied) continue;
          const detail = result.detail;
          processed += 1;
          const escalationTaskId = result.task?.id;
          publishHostEvent("case.escalated", {
            caseId: detail.case.id,
            caseReference: detail.case.reference,
            formId: detail.case.formId,
            status: detail.case.status,
            priority: detail.case.priority,
            queue: detail.case.queue ?? null,
            assignedTo: detail.case.assignedTo ?? null,
            slaDueAt: detail.case.slaDueAt ?? null,
            escalationNote: note,
            escalationStepId: step.id,
            escalationStepLabel: step.label ?? null,
            escalationIndex: stepIndex,
            escalationTotal: steps.length,
            dueOffsetMinutes: step.dueOffsetMinutes,
            ...(escalationTaskId ? { taskId: escalationTaskId } : {}),
          });
          auditLog?.append(
            {
              action: "cases.sla.escalated",
              target: detail.case.id,
              status: 200,
              metadata: {
                caseReference: detail.case.reference,
                formId: detail.case.formId,
                priority: detail.case.priority,
                queue: detail.case.queue ?? null,
                assignedTo: detail.case.assignedTo ?? null,
                slaDueAt: detail.case.slaDueAt ?? null,
                escalationStepId: step.id,
                dueOffsetMinutes: step.dueOffsetMinutes,
                ...(escalationTaskId ? { taskId: escalationTaskId } : {}),
              },
            },
            nowIso,
          );
          if (step.notify === false) continue;
          const assigneeEmail =
            detail.case.assignedTo && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(detail.case.assignedTo)
              ? detail.case.assignedTo
              : undefined;
          const recipient = step.email ?? assigneeEmail ?? caseAutomationOptions.escalationEmail;
          if (recipient) {
            const adminUrl = emailLink("/admin/cases");
            const formTitle = detail.case.formTitle ?? detail.case.formId;
            const defaultLegacyStep = steps.length === 1 && step.id === "sla-breach";
            const subject = defaultLegacyStep
              ? `Case ${detail.case.reference} SLA escalated`
              : `Case ${detail.case.reference} escalation: ${step.label ?? step.id}`;
            enqueueHostEmail({
              template: "case_escalation",
              to: recipient,
              subject,
              text: `Case ${detail.case.reference} (${formTitle}) has passed its SLA due time (${
                detail.case.slaDueAt ?? "not set"
              }).\n\n${note}\n\nEscalation step: ${step.label ?? step.id}${
                escalationTaskId ? `\nTask created: ${escalationTaskId}` : ""
              }\nQueue: ${detail.case.queue ?? "unassigned"}\nPriority: ${
                detail.case.priority
              }\n\nOpen the case: ${adminUrl}\n`,
              html: `<p>Case <strong>${escapeHtml(detail.case.reference)}</strong> (${escapeHtml(
                formTitle,
              )}) has passed its SLA due time (${escapeHtml(detail.case.slaDueAt ?? "not set")}).</p><p>${escapeHtml(
                note,
              )}</p><p>Escalation step: ${escapeHtml(step.label ?? step.id)}</p><p>Queue: ${escapeHtml(
                detail.case.queue ?? "unassigned",
              )}<br>Priority: ${escapeHtml(
                detail.case.priority,
              )}</p><p><a href="${escapeHtml(adminUrl)}">Open the case</a></p>`,
              metadata: {
                caseId: detail.case.id,
                caseReference: detail.case.reference,
                queue: detail.case.queue ?? null,
                assignedTo: detail.case.assignedTo ?? null,
                priority: detail.case.priority,
                slaDueAt: detail.case.slaDueAt ?? null,
                escalationStepId: step.id,
                ...(escalationTaskId ? { taskId: escalationTaskId } : {}),
              },
              dedupeKey: defaultLegacyStep
                ? `case-escalation:${detail.case.id}`
                : `case-escalation:${detail.case.id}:${step.id}`,
            });
          }
        }
      }
      return processed;
    } finally {
      caseSlaRunning = false;
    }
  };

  const startCaseSla = (): void => {
    if (caseSlaTimer || closed) return;
    caseSlaTimer = setInterval(() => {
      void traceWorker("case_sla", processCaseSlaNow).catch((error: unknown) => {
        if (!closed) logger.error("[crownforms] case SLA worker failed", error);
      });
    }, caseAutomationOptions.intervalMs);
    caseSlaTimer.unref?.();
  };

  const stopCaseSla = (): void => {
    if (!caseSlaTimer) return;
    clearInterval(caseSlaTimer);
    caseSlaTimer = null;
  };

  const createBackup = async (): Promise<AdminBackupResponse> => {
    fs.mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
    const stamp = clock().toISOString().replace(/[:.]/g, "-");
    let filename = `crownforms-${stamp}.sqlite`;
    let destination = path.join(backupDirectory, filename);
    let suffix = 1;
    while (fs.existsSync(destination)) {
      filename = `crownforms-${stamp}-${suffix}.sqlite`;
      destination = path.join(backupDirectory, filename);
      suffix += 1;
    }
    store.backup(destination);
    const stats = fs.statSync(destination);
    return { path: destination, filename, sizeBytes: stats.size };
  };

  const publishFormInternal = async (
    definition: FormDefinition,
    publishOptions: { version?: string } = {},
  ): Promise<PublishedFormVersion> => {
    const published = await service.publishForm(
      definition,
      publishOptions.version ? { version: publishOptions.version } : {},
    );
    auth.ensureFormSettings(published.formId);
    return published;
  };

  const refundPayment = async (
    intentId: string,
    amount?: number,
  ): Promise<{ refundId: string; status: "refunded" | "pending" }> => {
    if (!paymentsOptions) throw new Error("Payments are not enabled on this host.");
    const intent = paymentStore.getIntent(intentId);
    if (!intent) throw new Error("Payment intent not found.");
    const adapter = paymentAdapterFor(intent.provider);
    if (!adapter?.refund) throw new Error(`Payment provider "${intent.provider}" does not support refunds.`);
    if (amount !== undefined && (!Number.isInteger(amount) || amount < 1 || amount > intent.amount)) {
      throw new Error("Refund amount must be a positive integer no greater than the original amount.");
    }
    const result = await adapter.refund(intent, amount, paymentConfigFor(intent.provider), paymentsOptions.fetch);
    const nextStatus: PaymentStatus = result.status === "refunded" ? "refunded" : intent.status;
    const updated = paymentStore.updateStatus(intent.id, nextStatus, clock().toISOString());
    if (updated && updated.status !== intent.status) {
      const trigger = paymentActionTriggerForStatus(updated.status);
      if (trigger) {
        try {
          await enqueuePaymentActions({
            intent: updated,
            trigger,
            event: { id: result.refundId, type: "refund", provider: intent.provider, status: result.status },
            now: clock().toISOString(),
          });
        } catch (error) {
          logger.error?.("[crownforms] failed to queue refund actions", error);
        }
      }
    }
    auditLogin("payment.refund", {
      metadata: { intentId: intent.id, provider: intent.provider, amount: amount ?? intent.amount, status: result.status },
    });
    return result;
  };

  if (adminEnabled) {
    const examplesCorpus =
      options.examples === false
        ? null
        : createExamplesCorpus(
            typeof options.examples === "object" && options.examples.corpusDirectory
              ? { directory: options.examples.corpusDirectory }
              : {},
          );
    adminApi = createAdminApiHandler({
      store,
      auth,
      basePath,
      databasePath: postgresMode ? "postgres" : databasePath,
      databaseDriver: postgresMode ? "postgres" : "sqlite",
      startedAt,
      now: clock,
      publishForm: (definition, publishOptions = {}) => publishFormInternal(definition, publishOptions),
      processOutboxOnce,
      pruneSessions,
      createBackup,
      examples: examplesCorpus,
      resources,
      database: store.database,
      actionExecutor,
      audit: auditLog,
      pruneUploads: () => service.pruneUploadsAsync(),
      readUpload: (id) => service.readStoredUpload(id),
      readUploadMetadata: (id) => service.readStoredUploadMetadata(id),
      resumeTokens,
      resumeTtlMs,
      paymentStore,
      designerDrafts,
      refundPayment,
      cases,
      piiPolicies,
      analyticsRollups,
      exportSchedules,
      eventSubscriptions,
      publishEvent: publishHostEvent,
      webhookAllowPrivate: webhookOptions.allowPrivate,
      emailOutbox,
      notifyCaseUpdated,
      notifyCaseAssigned,
      runExportSchedule: runSavedExport,
      exportDirectory: scheduledExportOptions.directory,
      mfa: mfaService,
      passkeys: passkeyService,
      mfaPolicy: mfaApiPolicy,
      oauth2: oauth2Tokens,
      resourceFetch: options.resources?.fetch,
      ldapClientFactory: options.resources?.ldapClientFactory,
      captcha: adminCaptchaDefaults,
      logger,
    });
  }

  const host: CrownFormsHost = {
    store,
    resources,
    cases,
    piiPolicies,
    service,
    auth,
    handler: authorityHandler,
    nodeHandler,
    logger,
    basePath,
    async publishForm(definition, publishOptions = {}) {
      return publishFormInternal(definition, publishOptions);
    },
    async publishFormsFromDirectory(directory, publishOptions = {}) {
      const resolved = path.resolve(directory);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        throw new Error(`Forms directory does not exist: ${resolved}`);
      }
      const published: PublishedFormVersion[] = [];
      for (const file of listFormFiles(resolved)) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
        } catch (error) {
          throw new Error(`Could not parse form file ${file}: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error(`Form file ${file} does not contain a JSON object.`);
        }
        published.push(await publishFormInternal(parsed as FormDefinition, publishOptions));
      }
      return published;
    },
    createServer() {
      return http.createServer(nodeHandler);
    },
    listen(port = 3000, hostname = "127.0.0.1") {
      if (closed) return Promise.reject(new Error("This CrownForms host has been closed."));
      if (server) return Promise.reject(new Error("This CrownForms host is already listening."));
      return new Promise<CrownFormsListenResult>((resolve, reject) => {
        const listeningServer = http.createServer(nodeHandler);
        const onError = (error: Error): void => {
          listeningServer.removeListener("listening", onListening);
          reject(error);
        };
        const onListening = (): void => {
          listeningServer.removeListener("error", onError);
          server = listeningServer;
          const address = listeningServer.address();
          const actualPort = address && typeof address === "object" ? address.port : port;
          const displayHost = hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname;
          resolve({
            port: actualPort,
            hostname,
            url: `http://${displayHost}:${actualPort}${basePath}`,
            server: listeningServer,
          });
        };
        listeningServer.once("error", onError);
        listeningServer.once("listening", onListening);
        listeningServer.listen(port, hostname);
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      stopOutbox();
      stopRetention();
      stopScheduledExports();
      stopEventDeliveries();
      stopEmailOutbox();
      stopCaseSla();
      const currentServer = server;
      server = null;
      if (currentServer) {
        await new Promise<void>((resolve) => {
          currentServer.close(() => resolve());
        });
      }
      store.close();
    },
    async backup(destination) {
      store.backup(destination);
    },
    createBackup,
    pruneSessions: () => traceWorker("retention", pruneSessions),
    pruneUploads() {
      return service.pruneUploads();
    },
    pruneUploadsAsync() {
      return service.pruneUploadsAsync();
    },
    get audit() {
      return auditLog;
    },
    resumeTokens,
    payments: paymentStore,
    oauth2: oauth2Tokens,
    mfa: mfaService,
    passkeys: passkeyService,
    refundPayment,
    processOutboxOnce: () => traceWorker("outbox", processOutboxOnce),
    startOutbox,
    stopOutbox,
    exportSchedules,
    analyticsRollups,
    pruneAnalyticsRollups,
    processScheduledExportsOnce: () => traceWorker("scheduled_exports", processScheduledExportsOnce),
    startScheduledExports,
    stopScheduledExports,
    eventSubscriptions,
    processEventDeliveriesOnce: () => traceWorker("event_deliveries", processEventDeliveriesNow),
    startEventDeliveries,
    stopEventDeliveries,
    emailOutbox,
    processEmailOutboxOnce: () => traceWorker("email_outbox", processEmailOutboxNow),
    startEmailOutbox,
    stopEmailOutbox,
    processCaseSlaOnce: () => traceWorker("case_sla", processCaseSlaNow),
    startCaseSla,
    stopCaseSla,
    startRetention,
    stopRetention,
  };

  if (outboxOptions?.autoStart) startOutbox();
  if (retentionOptions?.autoStart) startRetention();
  if (scheduledExportOptions.autoStart) startScheduledExports();
  if (webhookOptions.autoStart) startEventDeliveries();
  if (emailOptions.autoStart) startEmailOutbox();
  if (caseAutomationOptions.autoStart) startCaseSla();
  return host;
}

export { SqliteFormAuthorityStore };
export type { SqliteFormAuthorityStoreOptions };
