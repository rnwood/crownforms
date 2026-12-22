import fs from "node:fs";
import {
  countFormFields,
  type FormDefinition,
} from "@crownforms/core";
import {
  FormAuthorityError,
  type FormAuthorityOutboxEvent,
  type FormAuthorityStore,
  type FormAuthoritySubmissionRecord,
  type FormAuthoritySessionSummary,
  type PublishedFormVersion,
} from "@crownforms/server";
import type { FakeAdminAuth } from "./admin-auth";
import type {
  AdminBackupResponse,
  AdminFormDetailResponse,
  AdminFormListItem,
  AdminFormVersionSummary,
  AdminOutboxActionSummary,
  AdminOutboxEventItem,
  AdminOutboxResponse,
  AdminOverview,
  AdminPublishResponse,
  AdminSessionInfo,
  AdminSessionListItem,
  AdminSessionListResponse,
  AdminSubmissionDetailResponse,
  AdminSubmissionListItem,
  AdminSubmissionListResponse,
} from "./admin-types";

type AdminStore = FormAuthorityStore &
  Required<
    Pick<
      FormAuthorityStore,
      | "listCurrentFormVersions"
      | "listFormVersions"
      | "setCurrentFormVersion"
      | "listSubmissions"
      | "listSessions"
      | "listOutboxEvents"
      | "retryOutboxEvent"
      | "getAdminCounts"
      | "getSubmission"
    >
  >;

export interface AdminApiDeps {
  store: AdminStore;
  auth: FakeAdminAuth;
  basePath: string;
  databasePath: string;
  startedAt: number;
  now: () => Date;
  publishForm: (definition: FormDefinition, options?: { version?: string }) => Promise<PublishedFormVersion>;
  processOutboxOnce: () => Promise<number>;
  pruneSessions: () => Promise<number>;
  createBackup: () => Promise<AdminBackupResponse>;
  maxBodyBytes?: number;
  logger?: Pick<Console, "error">;
}

export interface AdminApiHandler {
  fetch(request: Request, relativePath: string): Promise<Response>;
}

class AdminApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "AdminApiError";
  }
}

const ADMIN_API_PREFIX = "/admin/api";

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
}

function errorResponse(status: number, code: string, message: string, details?: unknown): Response {
  return jsonResponse(status, {
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  });
}

async function readJsonBody(request: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const contentLength = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new AdminApiError(413, "payload_too_large", "The request body is too large.");
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new AdminApiError(413, "payload_too_large", "The request body is too large.");
  }
  if (text.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new AdminApiError(400, "invalid_json", "The request body must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AdminApiError(400, "invalid_body", "The request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new AdminApiError(400, "invalid_path", "Invalid URL encoding in path.");
  }
}

function parsePositiveInt(value: string | null, fallback: number, min: number, max: number): number {
  if (value === null || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

function countDefinition(definition: FormDefinition): { sections: number; fields: number; stages: number; actions: number } {
  const counts = countFormFields(definition);
  const stages = definition.flow?.stages ?? [];
  return {
    sections: definition.sections.length,
    fields: counts.fields,
    stages: stages.length,
    actions: stages.reduce((total, stage) => total + (stage.actions?.length ?? 0), 0),
  };
}

function versionSummary(version: PublishedFormVersion, currentVersion: string | undefined): AdminFormVersionSummary {
  const counts = countDefinition(version.definition);
  return {
    version: version.version,
    hash: version.hash,
    publishedAt: version.publishedAt,
    isCurrent: version.version === currentVersion,
    ...counts,
  };
}

async function formListItem(store: AdminStore, store_definition: PublishedFormVersion): Promise<AdminFormListItem> {
  const definition = store_definition.definition;
  const counts = countDefinition(definition);
  const versions = await store.listFormVersions(store_definition.formId);
  return {
    id: definition.id,
    name: definition.name,
    title: definition.title ?? definition.name,
    ...(definition.description ? { description: definition.description } : {}),
    currentVersion: store_definition.version,
    hash: store_definition.hash,
    publishedAt: store_definition.publishedAt,
    versionCount: versions.length,
    sections: counts.sections,
    fields: counts.fields,
    stages: counts.stages,
  };
}

function actionSummaryFromData(data: unknown): AdminOutboxActionSummary | undefined {
  if (!data || typeof data !== "object") return undefined;
  const action = (data as { action?: unknown }).action;
  if (!action || typeof action !== "object") return undefined;
  const record = action as Record<string, unknown>;
  const summary: AdminOutboxActionSummary = {};
  if (typeof record.id === "string") summary.id = record.id;
  if (typeof record.type === "string") summary.type = record.type;
  if (typeof record.title === "string") summary.title = record.title;
  return Object.keys(summary).length > 0 ? summary : undefined;
}

function toOutboxItem(event: FormAuthorityOutboxEvent): AdminOutboxEventItem {
  const action = actionSummaryFromData(event.data);
  return { ...event, ...(action ? { action } : {}) };
}

const VALID_SESSION_STATUSES = new Set(["draft", "submitted"]);
const VALID_OUTBOX_STATUSES = new Set(["pending", "processing", "delivered", "failed"]);

export function createAdminApiHandler(deps: AdminApiDeps): AdminApiHandler {
  const maxBodyBytes = deps.maxBodyBytes ?? 5 * 1024 * 1024;

  const loadFormTitle = async (cache: Map<string, string | undefined>, formId: string, formVersion: string): Promise<string | undefined> => {
    const key = `${formId}@${formVersion}`;
    if (cache.has(key)) return cache.get(key);
    let title: string | undefined;
    try {
      const published = await deps.store.getFormVersion(formId, formVersion);
      if (published) title = published.definition.title ?? published.definition.name;
    } catch {
      title = undefined;
    }
    cache.set(key, title);
    return title;
  };

  const handle = async (request: Request, relativePath: string): Promise<Response> => {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    let subPath = relativePath;
    if (subPath.startsWith(ADMIN_API_PREFIX)) subPath = subPath.slice(ADMIN_API_PREFIX.length) || "/";

    // ---- Fake login/session endpoints ----
    if (method === "GET" && subPath === "/session") {
      const user = deps.auth.authenticate(request);
      const body: AdminSessionInfo = {
        authenticated: Boolean(user),
        ...(user ? { user } : {}),
        roles: [...deps.auth.roles],
        fakeLogin: true,
      };
      return jsonResponse(200, body);
    }
    if (method === "POST" && subPath === "/login") {
      const body = await readJsonBody(request, 16 * 1024);
      const roleId = typeof body.role === "string" ? body.role : "";
      const displayName = typeof body.displayName === "string" ? body.displayName : undefined;
      let session;
      try {
        session = deps.auth.issue(roleId, displayName);
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "invalid_role") {
          throw new AdminApiError(400, "invalid_role", "Choose a valid role.");
        }
        throw error;
      }
      const info: AdminSessionInfo = {
        authenticated: true,
        user: session.user,
        roles: [...deps.auth.roles],
        fakeLogin: true,
      };
      return jsonResponse(200, info, { "Set-Cookie": deps.auth.cookie(session.token, request) });
    }
    if (method === "POST" && subPath === "/logout") {
      deps.auth.revoke(request);
      return jsonResponse(200, { ok: true }, { "Set-Cookie": deps.auth.clearCookie(request) });
    }

    // ---- All remaining endpoints require the admin role ----
    const user = deps.auth.authenticate(request);
    if (!user) throw new AdminApiError(401, "unauthenticated", "Sign in as an administrator to continue.");
    if (user.role !== "admin") throw new AdminApiError(403, "forbidden", "You do not have permission to use the admin area.");

    if (method === "GET" && subPath === "/overview") {
      const counts = await deps.store.getAdminCounts();
      let sizeBytes = 0;
      if (deps.databasePath !== ":memory:" && !deps.databasePath.startsWith("file:")) {
        try {
          sizeBytes = fs.statSync(deps.databasePath).size;
        } catch {
          sizeBytes = 0;
        }
      }
      const overview: AdminOverview = {
        forms: counts.forms,
        sessions: {
          total: counts.sessionsTotal,
          draft: counts.sessionsDraft,
          submitted: counts.sessionsSubmitted,
        },
        submissions: counts.submissions,
        outbox: {
          pending: counts.outboxPending,
          processing: counts.outboxProcessing,
          delivered: counts.outboxDelivered,
          failed: counts.outboxFailed,
        },
        database: { path: deps.databasePath, sizeBytes },
        node: process.version,
        uptimeSeconds: Math.max(0, Math.floor((deps.now().getTime() - deps.startedAt) / 1000)),
      };
      return jsonResponse(200, overview);
    }

    if (method === "GET" && subPath === "/forms") {
      const current = await deps.store.listCurrentFormVersions();
      const forms = await Promise.all(current.map((published) => formListItem(deps.store, published)));
      forms.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
      return jsonResponse(200, { forms });
    }

    if (method === "POST" && subPath === "/forms/publish") {
      const body = await readJsonBody(request, maxBodyBytes);
      if (!body.definition || typeof body.definition !== "object" || Array.isArray(body.definition)) {
        throw new AdminApiError(400, "invalid_body", "Expected { definition: object, version?: string }.");
      }
      const version = typeof body.version === "string" && body.version.trim() !== "" ? body.version.trim() : undefined;
      let published: PublishedFormVersion;
      try {
        published = await deps.publishForm(body.definition as FormDefinition, version ? { version } : {});
      } catch (error) {
        if (error instanceof FormAuthorityError) throw new AdminApiError(error.status, error.code, error.message, error.details);
        throw error;
      }
      const current = await deps.store.getCurrentFormVersion(published.formId);
      if (!current) throw new AdminApiError(500, "internal_error", "The published form could not be reloaded.");
      const response: AdminPublishResponse = {
        published: {
          formId: published.formId,
          version: published.version,
          hash: published.hash,
          publishedAt: published.publishedAt,
        },
        form: await formListItem(deps.store, current),
      };
      return jsonResponse(201, response);
    }

    let match = /^\/forms\/([^/]+)$/.exec(subPath);
    if (match && method === "GET") {
      const formId = decodeSegment(match[1]!);
      const requestedVersion = url.searchParams.get("version");
      const published = requestedVersion
        ? await deps.store.getFormVersion(formId, requestedVersion)
        : await deps.store.getCurrentFormVersion(formId);
      if (!published) throw new AdminApiError(404, "form_not_found", "The requested form version was not found.");
      const current = await deps.store.getCurrentFormVersion(formId);
      if (!current) throw new AdminApiError(404, "form_not_found", "The form has no current version.");
      const versionsRaw = await deps.store.listFormVersions(formId);
      const response: AdminFormDetailResponse = {
        form: await formListItem(deps.store, current),
        versions: versionsRaw.map((version) => versionSummary(version, current.version)),
        selectedVersion: published.version,
        definition: published.definition,
      };
      return jsonResponse(200, response);
    }

    match = /^\/forms\/([^/]+)\/versions\/([^/]+)\/activate$/.exec(subPath);
    if (match && method === "POST") {
      const formId = decodeSegment(match[1]!);
      const version = decodeSegment(match[2]!);
      const exists = await deps.store.getFormVersion(formId, version);
      if (!exists) throw new AdminApiError(404, "form_not_found", "The requested form version was not found.");
      const activated = await deps.store.setCurrentFormVersion(formId, version, deps.now().toISOString());
      if (!activated) throw new AdminApiError(404, "form_not_found", "The requested form version was not found.");
      const current = await deps.store.getCurrentFormVersion(formId);
      if (!current) throw new AdminApiError(404, "form_not_found", "The form has no current version.");
      return jsonResponse(200, { form: await formListItem(deps.store, current) });
    }

    if (method === "GET" && subPath === "/submissions") {
      const formId = url.searchParams.get("formId")?.trim() || undefined;
      const limit = parsePositiveInt(url.searchParams.get("limit"), 50, 1, 200);
      const offset = parsePositiveInt(url.searchParams.get("offset"), 0, 0, 1_000_000);
      const result = await deps.store.listSubmissions({ ...(formId ? { formId } : {}), limit, offset });
      const titleCache = new Map<string, string | undefined>();
      const items: AdminSubmissionListItem[] = [];
      for (const submission of result.items) {
        const formTitle = await loadFormTitle(titleCache, submission.formId, submission.formVersion);
        items.push({
          sessionId: submission.sessionId,
          formId: submission.formId,
          ...(formTitle ? { formTitle } : {}),
          formVersion: submission.formVersion,
          ownerId: submission.ownerId,
          reference: submission.reference,
          ...(submission.idempotencyKey ? { idempotencyKey: submission.idempotencyKey } : {}),
          submittedAt: submission.submittedAt,
        });
      }
      const response: AdminSubmissionListResponse = { items, total: result.total, limit, offset };
      return jsonResponse(200, response);
    }

    match = /^\/submissions\/([^/]+)$/.exec(subPath);
    if (match && method === "GET") {
      const submission = await deps.store.getSubmission(decodeSegment(match[1]!));
      if (!submission) throw new AdminApiError(404, "submission_not_found", "The requested submission was not found.");
      const formTitle = await loadFormTitle(new Map(), submission.formId, submission.formVersion);
      const response: AdminSubmissionDetailResponse = {
        submission,
        ...(formTitle ? { formTitle } : {}),
      };
      return jsonResponse(200, response);
    }

    if (method === "GET" && subPath === "/sessions") {
      const statusParam = url.searchParams.get("status")?.trim() ?? "";
      if (statusParam && !VALID_SESSION_STATUSES.has(statusParam)) {
        throw new AdminApiError(400, "invalid_status", 'status must be "draft" or "submitted".');
      }
      const limit = parsePositiveInt(url.searchParams.get("limit"), 50, 1, 200);
      const offset = parsePositiveInt(url.searchParams.get("offset"), 0, 0, 1_000_000);
      const result = await deps.store.listSessions({
        ...(statusParam ? { status: statusParam as "draft" | "submitted" } : {}),
        limit,
        offset,
      });
      const titleCache = new Map<string, string | undefined>();
      const items: AdminSessionListItem[] = [];
      for (const session of result.items as FormAuthoritySessionSummary[]) {
        const formTitle = await loadFormTitle(titleCache, session.formId, session.formVersion);
        items.push({ ...session, ...(formTitle ? { formTitle } : {}) });
      }
      const response: AdminSessionListResponse = { items, total: result.total, limit, offset };
      return jsonResponse(200, response);
    }

    if (method === "GET" && subPath === "/outbox") {
      const statusParam = url.searchParams.get("status")?.trim() ?? "";
      if (statusParam && !VALID_OUTBOX_STATUSES.has(statusParam)) {
        throw new AdminApiError(400, "invalid_status", "status is not a valid outbox state.");
      }
      const limit = parsePositiveInt(url.searchParams.get("limit"), 100, 1, 500);
      const events = await deps.store.listOutboxEvents({
        ...(statusParam ? { status: statusParam as FormAuthorityOutboxEvent["status"] } : {}),
        limit,
      });
      const counts = await deps.store.getAdminCounts();
      const response: AdminOutboxResponse = {
        items: events.map(toOutboxItem),
        counts: {
          pending: counts.outboxPending,
          processing: counts.outboxProcessing,
          delivered: counts.outboxDelivered,
          failed: counts.outboxFailed,
        },
      };
      return jsonResponse(200, response);
    }

    match = /^\/outbox\/([^/]+)\/retry$/.exec(subPath);
    if (match && method === "POST") {
      const retried = await deps.store.retryOutboxEvent(decodeSegment(match[1]!), deps.now().toISOString());
      if (!retried) throw new AdminApiError(409, "not_retryable", "Only failed outbox events can be retried.");
      return jsonResponse(200, { ok: true });
    }

    if (method === "POST" && subPath === "/outbox/process") {
      const processed = await deps.processOutboxOnce();
      return jsonResponse(200, { processed });
    }

    if (method === "POST" && subPath === "/maintenance/prune-sessions") {
      const removed = await deps.pruneSessions();
      return jsonResponse(200, { removed });
    }

    if (method === "POST" && subPath === "/maintenance/backup") {
      const backup = await deps.createBackup();
      const response: AdminBackupResponse = backup;
      return jsonResponse(200, response);
    }

    throw new AdminApiError(404, "not_found", "Admin API route not found.");
  };

  return {
    async fetch(request, relativePath) {
      try {
        return await handle(request, relativePath);
      } catch (error) {
        if (error instanceof AdminApiError) {
          return errorResponse(error.status, error.code, error.message, error.details);
        }
        if (error instanceof FormAuthorityError) {
          return errorResponse(error.status, error.code, error.message, error.details);
        }
        deps.logger?.error("[crownforms] admin API request failed", error);
        return errorResponse(500, "internal_error", "An unexpected server error occurred.");
      }
    },
  };
}
