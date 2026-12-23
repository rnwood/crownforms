import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { toPublicFormDefinition, type FormDefinition } from "@crownforms/core";
import {
  FormAuthorityService,
  createFormAuthorityFetchHandler,
  type FormAuthorityHttpHandler,
  type FormAuthorityHttpOptions,
  type FormAuthorityOutboxEvent,
  type FormAuthorityServiceOptions,
  type FormUploadOptions,
  type PublishedFormVersion,
} from "@crownforms/server";
import {
  SqliteFormAuthorityStore,
  type SqliteFormAuthorityStoreOptions,
} from "./sqlite-store";
import { createAdminApiHandler, type AdminApiHandler } from "./admin-api";
import { SqliteAuthStore } from "./auth-store";
import { AuthService, AuthServiceError, sanitizeReturnTo } from "./auth-service";
import type { IdentityProviderInput } from "./auth-types";
import type { PublicAuthInfo } from "./auth-types";
import { createExamplesCorpus } from "./examples-corpus";
import type { AdminBackupResponse } from "./admin-types";
import {
  HostResourceStore,
  createHostActionExecutor,
  createHostLookupAdapter,
} from "./resources";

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

export interface CrownFormsHostOptions {
  /** SQLite database path (or ":memory:"). */
  databasePath: string;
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
  resources?: { fetch?: typeof fetch };
  /** Durable action outbox worker; false runs actions inline with no queue. */
  outbox?: CrownFormsOutboxOptions | false;
  /** Session retention cleanup; false disables automatic pruning. */
  retention?: CrownFormsRetentionOptions | false;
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
  /** Directory for admin-triggered SQLite backups. Default: database directory/backups. */
  backupDirectory?: string;
  /** Sample library for the admin Examples section; false disables it. */
  examples?: false | { corpusDirectory?: string };
  /** Anonymous principal cookie name (default "crownforms_user"). */
  cookieName?: string;
  /** Force the Secure cookie attribute (auto-detected from x-forwarded-proto otherwise). */
  secureCookies?: boolean;
  sqlite?: Omit<SqliteFormAuthorityStoreOptions, "filename">;
  logger?: Pick<Console, "error" | "warn">;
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
  readonly basePath: string;
  publishForm(definition: FormDefinition, options?: { version?: string }): Promise<PublishedFormVersion>;
  publishFormsFromDirectory(directory: string, options?: { version?: string }): Promise<PublishedFormVersion[]>;
  createServer(): http.Server;
  listen(port?: number, hostname?: string): Promise<CrownFormsListenResult>;
  close(): Promise<void>;
  backup(destination: string): Promise<void>;
  createBackup(): Promise<AdminBackupResponse>;
  pruneSessions(): Promise<number>;
  processOutboxOnce(): Promise<number>;
  startOutbox(): void;
  stopOutbox(): void;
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

interface BootstrapConfig {
  basePath: string;
  forms: BootstrapForm[];
  formId?: string;
  embed?: boolean;
  page?: "login";
  requireLogin?: boolean;
  auth?: PublicAuthInfo;
  uploads?: { enabled: boolean; maxBytes?: number; allowedTypes?: string[] };
}

function renderHostHtml(bootstrap: BootstrapConfig, title = "CrownForms", options: { devReload?: boolean } = {}): string {
  const assetBase = `${bootstrap.basePath}/assets`;
  const bodyClass = bootstrap.embed ? "govuk-template__body cf-embed-page" : "govuk-template__body";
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
<html lang="en" class="govuk-template${bootstrap.embed ? " cf-embed-html" : ""}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="theme-color" content="#1d70b8" />
    <meta name="description" content="CrownForms hosted forms." />
    <title>${escapeHtml(title)}</title>
    <link rel="icon" type="image/png" href="${escapeHtml(assetBase)}/crownforms-mark.png" />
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
  if (!options || typeof options.databasePath !== "string" || options.databasePath.trim() === "") {
    throw new Error("createCrownFormsHost requires a databasePath.");
  }
  const basePath = normalizeBasePath(options.basePath);
  const devReload = process.env.CROWN_FORMS_DEV_RELOAD === "1";
  const processBootId = randomUUID();
  const cookieName = options.cookieName ?? DEFAULT_COOKIE_NAME;
  if (!/^[A-Za-z0-9_-]+$/.test(cookieName)) throw new Error(`Invalid cookie name "${cookieName}".`);
  const logger = options.logger ?? console;
  const clock = options.service?.now ?? (() => new Date());
  const startedAt = Date.now();
  const adminEnabled = options.admin !== false;
  const adminOptions = typeof options.admin === "object" ? options.admin : {};
  const authOptions = options.auth ?? {};
  const authCookieName = authOptions.cookieName ?? adminOptions.cookieName ?? "crownforms_session";
  if (!/^[A-Za-z0-9_-]+$/.test(authCookieName)) throw new Error(`Invalid auth session cookie name "${authCookieName}".`);
  const backupDirectory =
    options.backupDirectory ??
    path.join(
      path.dirname(path.resolve(options.databasePath === ":memory:" ? path.join(process.cwd(), "crownforms.memory.sqlite") : options.databasePath)),
      "backups",
    );
  const store = new SqliteFormAuthorityStore({ filename: options.databasePath, ...options.sqlite });
  if (!isAuthoritativeHostStore(store)) throw new Error("The default host requires a store with submission and outbox support.");
  const resources = new HostResourceStore(store.database);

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
          ...(options.uploads.directory || options.databasePath === ":memory:"
            ? {}
            : {
                directory: path.join(
                  path.dirname(path.resolve(options.databasePath)),
                  "uploads",
                ),
              }),
        };
  const actionExecutor = createHostActionExecutor({
    resources,
    fetchImpl: options.resources?.fetch,
    onAction: options.onAction,
  });
  const service = new FormAuthorityService({
    ...serviceOptions,
    lookupAdapter:
      serviceOptions.lookupAdapter ??
      createHostLookupAdapter({ resources, db: store.database, fetchImpl: options.resources?.fetch }),
    onSubmit:
      serviceOptions.onSubmit ??
      ((context) =>
        context.definition.submission?.message ? { message: context.definition.submission.message } : undefined),
    submitActions: actionExecutor.executeSubmitActions,
    onAction: actionExecutor.executeAction,
    store,
    actionMode: outboxEnabled ? "outbox" : "inline",
    uploads: uploadOptions,
  });
  const authorityHandler = createFormAuthorityFetchHandler(service, {
    principal: options.principal ?? publicPrincipalFor(cookieName),
    basePath,
  });
  const embedCookieName = `${cookieName}_embed`;
  const embedAuthorityHandler = createFormAuthorityFetchHandler(service, {
    principal: options.principal ?? publicPrincipalFor(embedCookieName),
    basePath: `${basePath}/embed/api`,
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

  const renderBootstrap = async (authRequest?: Request): Promise<BootstrapConfig> => {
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
    return {
      basePath,
      forms,
      ...(authRequest ? { auth: auth.publicAuthInfo(authRequest) } : {}),
      ...(service.uploadsEnabled ? { uploads: service.uploadCapabilities } : {}),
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
        let params: { code?: string; state?: string; error?: string; errorDescription?: string };
        if (method === "GET") {
          const code = url.searchParams.get("code");
          const state = url.searchParams.get("state");
          const error = url.searchParams.get("error");
          const errorDescription = url.searchParams.get("error_description");
          params = {
            ...(code ? { code } : {}),
            ...(state ? { state } : {}),
            ...(error ? { error } : {}),
            ...(errorDescription ? { errorDescription } : {}),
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
          };
        }
        const result = await auth.completeLogin(providerId, webRequest, params);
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
        sendRedirect(response, 302, returnTo, { "Set-Cookie": auth.sessionCookie(session.token, webRequest) });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Sign-in failed.";
        sendRedirect(response, 302, `${basePath}/login?error=${encodeURIComponent(message)}`);
      }
      return;
    }
    if ((method === "GET" || method === "POST") && relativePath === "/auth/logout") {
      auth.revokeSession(webRequest);
      const returnTo = sanitizeReturnTo(url.searchParams.get("returnTo"), `${basePath}/`);
      sendRedirect(response, 302, returnTo, { "Set-Cookie": auth.clearSessionCookie(webRequest) });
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
      const bootstrap = await renderBootstrap(webRequest);
      bootstrap.formId = formId;
      bootstrap.embed = true;
      if (published && !auth.isAnonymousAllowed(formId) && !sessionUser) {
        bootstrap.requireLogin = true;
      }
      const form = bootstrap.forms.find((candidate) => candidate.id === formId);
      const html = renderHostHtml(
        bootstrap,
        form ? `${form.title} - CrownForms` : "Form not found - CrownForms",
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
      const bootstrap = await renderBootstrap(webRequest);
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
          bootstrap.formId = formId;
        } catch {
          // Leave formId unset; the client will show a missing-form message.
        }
      }
      const html = renderHostHtml(bootstrap, "CrownForms", { devReload });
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
    void handleRequest(request, response).catch((error: unknown) => {
      logger.error?.("[crownforms] host request failed", error);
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
          await service.dispatchOutboxEvent(event);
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
      void processOutboxOnce().catch((error: unknown) => {
        if (!closed) logger.error?.("[crownforms] outbox worker failed", error);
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
    return removed;
  };

  const startRetention = (): void => {
    if (!retentionOptions || retentionTimer || closed) return;
    if (retentionOptions.draftMaxAgeMs === false && retentionOptions.submittedMaxAgeMs === false) return;
    retentionTimer = setInterval(() => {
      void pruneSessions().catch((error: unknown) => {
        if (!closed) logger.error?.("[crownforms] session retention cleanup failed", error);
      });
    }, retentionOptions.intervalMs);
    retentionTimer.unref?.();
  };

  const stopRetention = (): void => {
    if (!retentionTimer) return;
    clearInterval(retentionTimer);
    retentionTimer = null;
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
      databasePath: options.databasePath,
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
      logger,
    });
  }

  const host: CrownFormsHost = {
    store,
    resources,
    service,
    auth,
    handler: authorityHandler,
    nodeHandler,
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
    pruneSessions,
    processOutboxOnce,
    startOutbox,
    stopOutbox,
    startRetention,
    stopRetention,
  };

  if (outboxOptions?.autoStart) startOutbox();
  if (retentionOptions?.autoStart) startRetention();
  return host;
}

export { SqliteFormAuthorityStore };
export type { SqliteFormAuthorityStoreOptions };
