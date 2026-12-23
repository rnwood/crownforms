import fs from "node:fs";
import { countFormFields, type FormAction, type FormDefinition, type FormStage } from "@crownforms/core";
import {
  FormAuthorityError,
  type FormAuthorityOutboxEvent,
  type FormAuthorityStore,
  type FormAuthoritySubmissionRecord,
  type FormAuthoritySessionSummary,
  type PublishedFormVersion,
} from "@crownforms/server";
import type { ExamplesCorpus } from "./examples-corpus";
import { collectDefinitionLookupReferences } from "./lookup-usage";
import {
  HostResourceStore,
  executeLookupSource,
  normalizeAliases,
  normalizeConfigObject,
  normalizeResourceId,
  validateActionConnectorConfig,
  validateLookupSourceConfig,
  type ActionConnectorRecord,
  type ActionConnectorType,
  type LookupSourceRecord,
  type LookupSourceType,
} from "./resources";
import { AuthServiceError, type AuthService, type AuthUser } from "./auth-service";
import { PERMISSIONS } from "./auth-permissions";
import type {
  AdminFormAccessSettings,
  IdentityProviderInput,
  PermissionGrantInput,
  PermissionScopeType,
} from "./auth-types";
import type {
  AdminActionConnector,
  AdminActionConnectorListResponse,
  AdminBackupResponse,
  AdminConnectorTestResponse,
  AdminFlowActionSummary,
  AdminFlowRouteSummary,
  AdminFlowStageSummary,
  AdminFlowSummary,
  AdminFormDetailResponse,
  AdminFormListItem,
  AdminFormVersionSummary,
  AdminLookupSource,
  AdminLookupSourceListResponse,
  AdminLookupTestResponse,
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
  auth: AuthService;
  basePath: string;
  databasePath: string;
  startedAt: number;
  now: () => Date;
  publishForm: (
    definition: FormDefinition,
    options?: { version?: string },
  ) => Promise<PublishedFormVersion>;
  processOutboxOnce: () => Promise<number>;
  pruneSessions: () => Promise<number>;
  createBackup: () => Promise<AdminBackupResponse>;
  examples?: ExamplesCorpus | null;
  resources: HostResourceStore;
  database: unknown;
  actionExecutor: ReturnType<typeof import("./resources").createHostActionExecutor>;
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
const GLOBAL_SCOPE_ID = "global";
const IDENTITY_PROVIDER_TYPES = ["fake", "oidc", "google", "microsoft-consumer", "entra-id", "apple"];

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

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return [
    ...new Set(
      value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

function summarizeFlowStage(stage: FormStage): AdminFlowStageSummary {
  const routes: AdminFlowRouteSummary[] = (stage.routes ?? []).map((route) => ({
    ...(route.id ? { id: route.id } : {}),
    ...(route.label ? { label: route.label } : {}),
    ...(route.when ? { when: route.when } : {}),
    next: route.next,
  }));
  const actions: AdminFlowActionSummary[] = (stage.actions ?? []).map((action) => ({
    ...(action.id ? { id: action.id } : {}),
    type: action.type,
    ...(action.title ? { title: action.title } : {}),
    ...(action.when ? { when: action.when } : {}),
    ...(action.connector ? { connector: action.connector } : {}),
    ...(action.phase ? { phase: action.phase } : {}),
  }));
  return {
    id: stage.id,
    title: stage.title || stage.id,
    type: stage.type,
    ...(stage.sectionId ? { sectionId: stage.sectionId } : {}),
    ...(stage.condition ? { condition: stage.condition } : {}),
    next: stage.next ?? null,
    routes,
    actions,
  };
}

function summarizeFlow(definition: FormDefinition): AdminFlowSummary {
  const flow = definition.flow;
  const rawStages = flow?.stages ?? [];
  const stages = rawStages.map(summarizeFlowStage);
  const countType = (type: FormStage["type"]): number => rawStages.filter((stage) => stage.type === type).length;
  const routeCount = stages.reduce((total, stage) => total + stage.routes.length, 0);
  const conditionalRouteCount = stages.reduce(
    (total, stage) => total + stage.routes.filter((route) => Boolean(route.when)).length,
    0,
  );
  const actionCount = stages.reduce((total, stage) => total + stage.actions.length, 0);
  const conditionStageCount = countType("condition");
  const redirectStageCount = countType("redirect");
  const actionStageCount = countType("action");
  const nonConfirmationStages = rawStages.filter((stage) => stage.type !== "confirmation").length;
  return {
    ...(flow?.id ? { id: flow.id } : {}),
    ...(flow?.name ? { name: flow.name } : {}),
    start: flow?.start ?? null,
    stageCount: rawStages.length,
    formStageCount: countType("form"),
    conditionStageCount,
    redirectStageCount,
    actionStageCount,
    confirmationStageCount: countType("confirmation"),
    routeCount,
    conditionalRouteCount,
    actionCount,
    isMultiStage: nonConfirmationStages > 1,
    hasBranching: conditionalRouteCount > 0 || conditionStageCount > 0 || redirectStageCount > 0,
    stages,
  };
}

function countDefinition(definition: FormDefinition): {
  sections: number;
  fields: number;
  flow: AdminFlowSummary;
} {
  const counts = countFormFields(definition);
  return {
    sections: definition.sections.length,
    fields: counts.fields,
    flow: summarizeFlow(definition),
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

function actionSummaryFromData(data: unknown): AdminOutboxActionSummary | undefined {
  if (!data || typeof data !== "object") return undefined;
  const action = (data as { action?: unknown }).action;
  if (!action || typeof action !== "object") return undefined;
  const record = action as Record<string, unknown>;
  const summary: AdminOutboxActionSummary = {};
  if (typeof record.id === "string") summary.id = record.id;
  if (typeof record.type === "string") summary.type = record.type;
  if (typeof record.title === "string") summary.title = record.title;
  if (typeof record.connector === "string") summary.connector = record.connector;
  if (record.phase === "submit" || record.phase === "afterSubmit" || record.phase === "interactive") {
    summary.phase = record.phase;
  }
  return Object.keys(summary).length > 0 ? summary : undefined;
}

function toOutboxItem(event: FormAuthorityOutboxEvent): AdminOutboxEventItem {
  const action = actionSummaryFromData(event.data);
  return { ...event, ...(action ? { action } : {}) };
}

function collectLookupSourceReferences(definition: FormDefinition): string[] {
  const sources: string[] = [];
  const visit = (fields: NonNullable<FormDefinition["sections"][number]["fields"]>): void => {
    for (const field of fields) {
      if (field.lookup?.source) sources.push(field.lookup.source);
      if (field.children?.length) visit(field.children);
    }
  };
  for (const section of definition.sections ?? []) visit(section.fields ?? []);
  return sources;
}

function collectFlowActions(definition: FormDefinition): Array<{ action: FormAction; stageTitle: string }> {
  const result: Array<{ action: FormAction; stageTitle: string }> = [];
  for (const stage of definition.flow?.stages ?? []) {
    for (const action of stage.actions ?? []) result.push({ action, stageTitle: stage.title || stage.id });
  }
  return result;
}

function matchesResourceReference(reference: string, id: string, aliases: string[]): boolean {
  return reference === id || aliases.includes(reference);
}

async function loadResourceUsage(deps: AdminApiDeps): Promise<{
  forms: PublishedFormVersion[];
  sources: Array<Omit<AdminLookupSource, "usedBy"> & { usedBy: string[] }>;
  connectors: Array<Omit<AdminActionConnector, "usedBy"> & { usedBy: string[] }>;
  unmappedAliases: string[];
  unmappedLookups: AdminLookupSourceListResponse["unmappedLookups"];
  unmappedConnectors: AdminActionConnectorListResponse["unmappedConnectors"];
}> {
  const forms = await deps.store.listCurrentFormVersions();
  const rawSources = deps.resources.listLookupSources();
  const rawConnectors = deps.resources.listActionConnectors();
  const sources = rawSources.map((source) => {
    const usedBy = forms
      .filter((published) => collectLookupSourceReferences(published.definition).some((ref) => matchesResourceReference(ref, source.id, source.aliases)))
      .map((published) => published.definition.title ?? published.definition.name ?? published.formId);
    return { ...source, usedBy };
  });
  const connectors = rawConnectors.map((connector) => {
    const usedBy = forms
      .filter((published) =>
        collectFlowActions(published.definition).some(({ action }) =>
          Boolean(action.connector && matchesResourceReference(action.connector, connector.id, connector.aliases)),
        ),
      )
      .map((published) => published.definition.title ?? published.definition.name ?? published.formId);
    return { ...connector, usedBy };
  });
  const aliasSet = new Set<string>();
  for (const source of rawSources) for (const alias of source.aliases) aliasSet.add(alias);
  const unmappedAliases = new Set<string>();
  const unmappedLookupMap = new Map<string, AdminLookupSourceListResponse["unmappedLookups"][number]>();
  for (const published of forms) {
    for (const reference of collectDefinitionLookupReferences(published.definition)) {
      if (rawSources.some((source) => matchesResourceReference(reference.source, source.id, source.aliases))) continue;
      unmappedAliases.add(reference.source);
      if (!aliasSet.has(reference.source)) aliasSet.add(reference.source);
      let entry = unmappedLookupMap.get(reference.source);
      if (!entry) {
        entry = {
          source: reference.source,
          forms: [],
          fields: [],
          propertyNames: [],
        };
        unmappedLookupMap.set(reference.source, entry);
      }
      for (const form of reference.forms) {
        if (!entry.forms.includes(form)) entry.forms.push(form);
      }
      for (const field of reference.fields) {
        if (
          !entry.fields.some(
            (candidate) =>
              candidate.key === field.key &&
              candidate.label === field.label &&
              candidate.formTitle === field.formTitle,
          )
        ) {
          entry.fields.push(field);
        }
      }
      for (const propertyName of reference.propertyNames) {
        if (!entry.propertyNames.includes(propertyName)) entry.propertyNames.push(propertyName);
      }
    }
  }
  const unmappedLookups = [...unmappedLookupMap.values()]
    .map((entry) => ({
      ...entry,
      forms: [...entry.forms].sort((a, b) => a.localeCompare(b)),
    }))
    .sort((a, b) => a.source.localeCompare(b.source));
  const unmappedConnectors: AdminActionConnectorListResponse["unmappedConnectors"] = [];
  for (const published of forms) {
    const formTitle = published.definition.title ?? published.definition.name ?? published.formId;
    for (const { action } of collectFlowActions(published.definition)) {
      const connector = action.connector?.trim() ?? "";
      if (connector) {
        if (!rawConnectors.some((candidate) => matchesResourceReference(connector, candidate.id, candidate.aliases))) {
          unmappedConnectors.push({
            formId: published.formId,
            formTitle,
            action: action.title ?? action.id ?? action.type,
            connector,
          });
        }
        continue;
      }
      if (["email", "webhook", "database", "integration", "custom"].includes(action.type)) {
        unmappedConnectors.push({
          formId: published.formId,
          formTitle,
          action: action.title ?? action.id ?? action.type,
          connector: "(no connector)",
        });
      }
    }
  }
  return { forms, sources, connectors, unmappedAliases: [...unmappedAliases].sort(), unmappedLookups, unmappedConnectors };
}

function toLookupSourceInput(body: Record<string, unknown>, id: string): Omit<LookupSourceRecord, "createdAt" | "updatedAt"> {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) throw new AdminApiError(400, "invalid_body", "A lookup source name is required.");
  const typeRaw = typeof body.type === "string" ? body.type.trim() : "static";
  if (!["static", "sqlite", "http"].includes(typeRaw)) {
    throw new AdminApiError(400, "invalid_type", 'Lookup source type must be "static", "sqlite" or "http".');
  }
  const type = typeRaw as LookupSourceType;
  const config = normalizeConfigObject(body.config);
  try {
    validateLookupSourceConfig(type, config);
  } catch (error) {
    throw new AdminApiError(400, "invalid_config", error instanceof Error ? error.message : String(error));
  }
  const description = typeof body.description === "string" && body.description.trim() ? body.description.trim() : undefined;
  return {
    id,
    name,
    ...(description ? { description } : {}),
    type,
    aliases: normalizeAliases(body.aliases),
    config,
    enabled: body.enabled !== false,
  };
}

function toConnectorInput(body: Record<string, unknown>, id: string): Omit<ActionConnectorRecord, "createdAt" | "updatedAt"> {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) throw new AdminApiError(400, "invalid_body", "A connector name is required.");
  const typeRaw = typeof body.type === "string" ? body.type.trim() : "http";
  if (!["email", "http", "submit"].includes(typeRaw)) {
    throw new AdminApiError(400, "invalid_type", 'Connector type must be "email", "http" or "submit".');
  }
  const type = typeRaw as ActionConnectorType;
  const config = normalizeConfigObject(body.config);
  try {
    validateActionConnectorConfig(type, config);
  } catch (error) {
    throw new AdminApiError(400, "invalid_config", error instanceof Error ? error.message : String(error));
  }
  const description = typeof body.description === "string" && body.description.trim() ? body.description.trim() : undefined;
  return {
    id,
    name,
    ...(description ? { description } : {}),
    type,
    aliases: normalizeAliases(body.aliases),
    config,
    enabled: body.enabled !== false,
  };
}

const VALID_SESSION_STATUSES = new Set(["draft", "submitted"]);
const VALID_OUTBOX_STATUSES = new Set(["pending", "processing", "delivered", "failed"]);

export function createAdminApiHandler(deps: AdminApiDeps): AdminApiHandler {
  const maxBodyBytes = deps.maxBodyBytes ?? 5 * 1024 * 1024;

  const runAuth = <T,>(fn: () => T): T => {
    try {
      return fn();
    } catch (error) {
      if (error instanceof AuthServiceError) {
        throw new AdminApiError(error.status, error.code, error.message);
      }
      throw error;
    }
  };

  const handle = async (request: Request, relativePath: string): Promise<Response> => {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    let subPath = relativePath;
    if (subPath.startsWith(ADMIN_API_PREFIX)) subPath = subPath.slice(ADMIN_API_PREFIX.length) || "/";

    const loadFormTitle = async (
      cache: Map<string, string | undefined>,
      formId: string,
      formVersion: string,
    ): Promise<string | undefined> => {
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

    const toFormListItem = async (published: PublishedFormVersion): Promise<AdminFormListItem> => {
      const definition = published.definition;
      const counts = countDefinition(definition);
      const versions = await deps.store.listFormVersions(published.formId);
      const settings = deps.auth.getFormSettings(published.formId);
      const containerName = settings.containerId
        ? deps.auth.containerNames().get(settings.containerId)
        : undefined;
      return {
        id: definition.id,
        name: definition.name,
        title: definition.title ?? definition.name,
        ...(definition.description ? { description: definition.description } : {}),
        currentVersion: published.version,
        hash: published.hash,
        publishedAt: published.publishedAt,
        versionCount: versions.length,
        sections: counts.sections,
        fields: counts.fields,
        flow: counts.flow,
        anonymousCompletable: deps.auth.isAnonymousAllowed(published.formId),
        containerId: settings.containerId,
        ...(containerName ? { containerName } : {}),
      };
    };

    // ---- Session and fake development login endpoints ----
    if (method === "GET" && subPath === "/session") {
      const user = deps.auth.authenticate(request);
      const body: AdminSessionInfo = {
        authenticated: Boolean(user),
        ...(user ? { user: deps.auth.adminUser(user) } : {}),
        fakeLogin: deps.auth.listPublicProviders().some((provider) => provider.type === "fake"),
        providers: deps.auth.listPublicProviders(),
      };
      return jsonResponse(200, body);
    }
    if (method === "POST" && subPath === "/login") {
      const body = await readJsonBody(request, 16 * 1024);
      const displayName = typeof body.displayName === "string" ? body.displayName : undefined;
      const email = typeof body.email === "string" ? body.email : undefined;
      const globalAdmin = typeof body.globalAdmin === "boolean" ? body.globalAdmin : true;
      let session;
      try {
        session = deps.auth.loginFake({ displayName, email, globalAdmin });
      } catch (error) {
        if (error instanceof AuthServiceError) throw new AdminApiError(error.status, error.code, error.message);
        throw error;
      }
      const info: AdminSessionInfo = {
        authenticated: true,
        user: deps.auth.adminUser(session.user),
        fakeLogin: deps.auth.listPublicProviders().some((provider) => provider.type === "fake"),
        providers: deps.auth.listPublicProviders(),
      };
      return jsonResponse(200, info, { "Set-Cookie": deps.auth.sessionCookie(session.token, request) });
    }
    if (method === "POST" && subPath === "/logout") {
      deps.auth.revokeSession(request);
      return jsonResponse(200, { ok: true }, { "Set-Cookie": deps.auth.clearSessionCookie(request) });
    }

    // ---- All remaining endpoints require an authenticated admin console user ----
    const user = deps.auth.authenticate(request);
    if (!user) throw new AdminApiError(401, "unauthenticated", "Sign in as an administrator to continue.");
    if (!deps.auth.can(user, "admin.access")) {
      throw new AdminApiError(403, "forbidden", "You do not have permission to use the admin area.");
    }
    const requirePermission = (
      permission: string,
      scope?: { formId?: string; containerId?: string | null },
    ): void => {
      if (!deps.auth.can(user, permission, scope)) {
        throw new AdminApiError(403, "forbidden", `You need the "${permission}" permission to do that.`);
      }
    };
    const requireGlobalPermission = (permission: string): void => {
      if (!deps.auth.can(user, permission)) {
        throw new AdminApiError(403, "forbidden", `You need the "${permission}" permission to do that.`);
      }
    };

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

    // ---- Lookup data sources and action connectors ----

    if (method === "GET" && subPath === "/lookups") {
      if (!deps.auth.can(user, "forms.read")) {
        throw new AdminApiError(403, "forbidden", 'You need the "forms.read" permission to view data sources.');
      }
      const usage = await loadResourceUsage(deps);
      const responseBody: AdminLookupSourceListResponse = {
        sources: usage.sources,
        unmappedAliases: usage.unmappedAliases,
        unmappedLookups: usage.unmappedLookups,
      };
      return jsonResponse(200, responseBody);
    }

    let resourceMatch = /^\/lookups\/([^/]+)$/.exec(subPath);
    if (resourceMatch && method === "GET") {
      if (!deps.auth.can(user, "forms.read")) {
        throw new AdminApiError(403, "forbidden", 'You need the "forms.read" permission to view data sources.');
      }
      const id = decodeSegment(resourceMatch[1]!);
      const usage = await loadResourceUsage(deps);
      const source = usage.sources.find((candidate) => candidate.id === id);
      if (!source) throw new AdminApiError(404, "lookup_source_not_found", "The lookup data source was not found.");
      return jsonResponse(200, { source });
    }
    if (resourceMatch && method === "PUT") {
      requireGlobalPermission("data.manage");
      const id = (() => {
        try {
          return normalizeResourceId(decodeSegment(resourceMatch![1]!));
        } catch (error) {
          throw new AdminApiError(400, "invalid_id", error instanceof Error ? error.message : String(error));
        }
      })();
      const body = await readJsonBody(request, 1024 * 1024);
      const input = toLookupSourceInput(body, id);
      const saved = deps.resources.saveLookupSource(input, deps.now().toISOString());
      const usage = await loadResourceUsage(deps);
      const source = usage.sources.find((candidate) => candidate.id === saved.id) ?? { ...saved, usedBy: [] };
      return jsonResponse(200, { source });
    }
    if (resourceMatch && method === "DELETE") {
      requireGlobalPermission("data.manage");
      const id = decodeSegment(resourceMatch[1]!);
      const usage = await loadResourceUsage(deps);
      const source = usage.sources.find((candidate) => candidate.id === id);
      if (!source) throw new AdminApiError(404, "lookup_source_not_found", "The lookup data source was not found.");
      if (source.usedBy.length > 0) {
        throw new AdminApiError(
          409,
          "lookup_source_in_use",
          `This data source is used by ${source.usedBy.length === 1 ? "a service" : `${source.usedBy.length} services`}: ${source.usedBy.join(", ")}.`,
        );
      }
      deps.resources.deleteLookupSource(id);
      return jsonResponse(200, { ok: true });
    }
    resourceMatch = /^\/lookups\/([^/]+)\/test$/.exec(subPath);
    if (resourceMatch && method === "POST") {
      requireGlobalPermission("data.manage");
      const id = decodeSegment(resourceMatch[1]!);
      const source = deps.resources.getLookupSource(id);
      if (!source) throw new AdminApiError(404, "lookup_source_not_found", "The lookup data source was not found.");
      if (!source.enabled) throw new AdminApiError(400, "lookup_source_disabled", "Enable the data source before testing it.");
      const body = await readJsonBody(request, 256 * 1024);
      const inputs =
        body.inputs && typeof body.inputs === "object" && !Array.isArray(body.inputs)
          ? (body.inputs as Record<string, unknown>)
          : {};
      const query =
        body.query && typeof body.query === "object" && !Array.isArray(body.query)
          ? (body.query as Record<string, unknown>)
          : {};
      const lookupOverride =
        body.lookup && typeof body.lookup === "object" && !Array.isArray(body.lookup)
          ? (body.lookup as Record<string, unknown>)
          : undefined;
      try {
        const choices = await executeLookupSource(
          source,
          { ...(lookupOverride ? { lookup: lookupOverride } : {}), inputs, query },
          { db: deps.database },
        );
        const responseBody: AdminLookupTestResponse = { choices };
        return jsonResponse(200, responseBody);
      } catch (error) {
        throw new AdminApiError(502, "lookup_test_failed", error instanceof Error ? error.message : String(error));
      }
    }

    if (method === "GET" && subPath === "/connectors") {
      if (!deps.auth.can(user, "forms.read")) {
        throw new AdminApiError(403, "forbidden", 'You need the "forms.read" permission to view action connectors.');
      }
      const usage = await loadResourceUsage(deps);
      const responseBody: AdminActionConnectorListResponse = {
        connectors: usage.connectors,
        unmappedConnectors: usage.unmappedConnectors,
      };
      return jsonResponse(200, responseBody);
    }
    resourceMatch = /^\/connectors\/([^/]+)$/.exec(subPath);
    if (resourceMatch && method === "GET") {
      if (!deps.auth.can(user, "forms.read")) {
        throw new AdminApiError(403, "forbidden", 'You need the "forms.read" permission to view action connectors.');
      }
      const id = decodeSegment(resourceMatch[1]!);
      const usage = await loadResourceUsage(deps);
      const connector = usage.connectors.find((candidate) => candidate.id === id);
      if (!connector) throw new AdminApiError(404, "connector_not_found", "The action connector was not found.");
      return jsonResponse(200, { connector });
    }
    if (resourceMatch && method === "PUT") {
      requireGlobalPermission("integrations.manage");
      const id = (() => {
        try {
          return normalizeResourceId(decodeSegment(resourceMatch![1]!));
        } catch (error) {
          throw new AdminApiError(400, "invalid_id", error instanceof Error ? error.message : String(error));
        }
      })();
      const body = await readJsonBody(request, 1024 * 1024);
      const input = toConnectorInput(body, id);
      const saved = deps.resources.saveActionConnector(input, deps.now().toISOString());
      const usage = await loadResourceUsage(deps);
      const connector = usage.connectors.find((candidate) => candidate.id === saved.id) ?? { ...saved, usedBy: [] };
      return jsonResponse(200, { connector });
    }
    if (resourceMatch && method === "DELETE") {
      requireGlobalPermission("integrations.manage");
      const id = decodeSegment(resourceMatch[1]!);
      const usage = await loadResourceUsage(deps);
      const connector = usage.connectors.find((candidate) => candidate.id === id);
      if (!connector) throw new AdminApiError(404, "connector_not_found", "The action connector was not found.");
      if (connector.usedBy.length > 0) {
        throw new AdminApiError(
          409,
          "connector_in_use",
          `This connector is used by ${connector.usedBy.length === 1 ? "a service" : `${connector.usedBy.length} services`}: ${connector.usedBy.join(", ")}.`,
        );
      }
      deps.resources.deleteActionConnector(id);
      return jsonResponse(200, { ok: true });
    }
    resourceMatch = /^\/connectors\/([^/]+)\/test$/.exec(subPath);
    if (resourceMatch && method === "POST") {
      requireGlobalPermission("integrations.manage");
      const id = decodeSegment(resourceMatch[1]!);
      const connector = deps.resources.getActionConnector(id);
      if (!connector) throw new AdminApiError(404, "connector_not_found", "The action connector was not found.");
      if (!connector.enabled) throw new AdminApiError(400, "connector_disabled", "Enable the connector before testing it.");
      const body = await readJsonBody(request, 256 * 1024);
      const rawAction =
        body.action && typeof body.action === "object" && !Array.isArray(body.action)
          ? (body.action as Record<string, unknown>)
          : {};
      const defaultType = connector.type === "email" ? "email" : connector.type === "submit" ? "integration" : "webhook";
      const rawModes =
        rawAction.valueModes && typeof rawAction.valueModes === "object" && !Array.isArray(rawAction.valueModes)
          ? (rawAction.valueModes as Record<string, unknown>)
          : {};
      const valueModes: Record<string, "static" | "expression"> = {};
      for (const [key, mode] of Object.entries(rawModes)) {
        if (mode === "static" || mode === "expression") valueModes[key] = mode;
      }
      const action: FormAction = {
        type: typeof rawAction.type === "string" && rawAction.type ? rawAction.type : defaultType,
        ...(typeof rawAction.id === "string" ? { id: rawAction.id } : {}),
        ...(typeof rawAction.title === "string" ? { title: rawAction.title } : {}),
        connector: connector.id,
        ...(connector.type === "submit" ? { phase: "submit" as const } : {}),
        config:
          rawAction.config && typeof rawAction.config === "object" && !Array.isArray(rawAction.config)
            ? (rawAction.config as Record<string, unknown>)
            : {},
        ...(Object.keys(valueModes).length > 0 ? { valueModes } : {}),
      };
      const sample =
        body.sample && typeof body.sample === "object" && !Array.isArray(body.sample)
          ? (body.sample as Record<string, unknown>)
          : {};
      try {
        const result = deps.actionExecutor.previewAction(connector, action, {
          values:
            sample.values && typeof sample.values === "object" && !Array.isArray(sample.values)
              ? (sample.values as Record<string, unknown>)
              : {},
          ...(typeof sample.reference === "string" ? { reference: sample.reference } : {}),
        });
        const responseBody: AdminConnectorTestResponse = { preview: result.preview as Record<string, unknown> };
        return jsonResponse(200, responseBody);
      } catch (error) {
        throw new AdminApiError(400, "connector_test_failed", error instanceof Error ? error.message : String(error));
      }
    }

    // ---- Forms and versions ----

    if (method === "GET" && subPath === "/forms") {
      const current = await deps.store.listCurrentFormVersions();
      const forms: AdminFormListItem[] = [];
      for (const published of current) {
        if (!deps.auth.can(user, "forms.read", { formId: published.formId })) continue;
        forms.push(await toFormListItem(published));
      }
      forms.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
      return jsonResponse(200, { forms });
    }

    if (method === "POST" && subPath === "/forms/publish") {
      const body = await readJsonBody(request, maxBodyBytes);
      if (!body.definition || typeof body.definition !== "object" || Array.isArray(body.definition)) {
        throw new AdminApiError(400, "invalid_body", "Expected { definition: object, version?: string }.");
      }
      const definition = body.definition as FormDefinition;
      const formId = typeof (definition as { id?: unknown }).id === "string" ? definition.id.trim() : "";
      if (formId) requirePermission("forms.publish", { formId });
      else requireGlobalPermission("forms.publish");
      const version = typeof body.version === "string" && body.version.trim() !== "" ? body.version.trim() : undefined;
      let published: PublishedFormVersion;
      try {
        published = await deps.publishForm(definition, version ? { version } : {});
      } catch (error) {
        if (error instanceof FormAuthorityError) {
          throw new AdminApiError(error.status, error.code, error.message, error.details);
        }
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
        form: await toFormListItem(current),
      };
      return jsonResponse(201, response);
    }

    let match = /^\/forms\/([^/]+)$/.exec(subPath);
    if (match && method === "GET") {
      const formId = decodeSegment(match[1]!);
      requirePermission("forms.read", { formId });
      const requestedVersion = url.searchParams.get("version");
      const published = requestedVersion
        ? await deps.store.getFormVersion(formId, requestedVersion)
        : await deps.store.getCurrentFormVersion(formId);
      if (!published) throw new AdminApiError(404, "form_not_found", "The requested form version was not found.");
      const current = await deps.store.getCurrentFormVersion(formId);
      if (!current) throw new AdminApiError(404, "form_not_found", "The form has no current version.");
      const versionsRaw = await deps.store.listFormVersions(formId);
      const response: AdminFormDetailResponse = {
        form: await toFormListItem(current),
        versions: versionsRaw.map((version) => versionSummary(version, current.version)),
        selectedVersion: published.version,
        definition: published.definition,
        settings: deps.auth.getFormSettings(formId),
        grants: deps.auth.listGrants("form", formId),
      };
      return jsonResponse(200, response);
    }

    match = /^\/forms\/([^/]+)\/versions\/([^/]+)\/activate$/.exec(subPath);
    if (match && method === "POST") {
      const formId = decodeSegment(match[1]!);
      const version = decodeSegment(match[2]!);
      requirePermission("forms.publish", { formId });
      const exists = await deps.store.getFormVersion(formId, version);
      if (!exists) throw new AdminApiError(404, "form_not_found", "The requested form version was not found.");
      const activated = await deps.store.setCurrentFormVersion(formId, version, deps.now().toISOString());
      if (!activated) throw new AdminApiError(404, "form_not_found", "The requested form version was not found.");
      const current = await deps.store.getCurrentFormVersion(formId);
      if (!current) throw new AdminApiError(404, "form_not_found", "The form has no current version.");
      return jsonResponse(200, { form: await toFormListItem(current) });
    }

    match = /^\/forms\/([^/]+)\/access$/.exec(subPath);
    if (match && method === "PATCH") {
      const formId = decodeSegment(match[1]!);
      const current = await deps.store.getCurrentFormVersion(formId);
      if (!current) throw new AdminApiError(404, "form_not_found", "The form was not found.");
      requirePermission("forms.write", { formId });
      const body = await readJsonBody(request, 64 * 1024);
      const input: { containerId?: string | null } = {};
      if (body.containerId === null) input.containerId = null;
      else if (typeof body.containerId === "string") input.containerId = body.containerId.trim() || null;
      const settings: AdminFormAccessSettings = runAuth(() => deps.auth.setFormSettings(formId, input));
      return jsonResponse(200, { settings });
    }

    // ---- Submissions, sessions, outbox and maintenance ----

    if (method === "GET" && subPath === "/submissions") {
      const formIdParam = url.searchParams.get("formId")?.trim() || undefined;
      const limit = parsePositiveInt(url.searchParams.get("limit"), 50, 1, 200);
      const offset = parsePositiveInt(url.searchParams.get("offset"), 0, 0, 1_000_000);
      const canReadAll = deps.auth.can(user, "submissions.read");
      let submissions: FormAuthoritySubmissionRecord[];
      let total: number;
      if (canReadAll) {
        const result = await deps.store.listSubmissions({
          ...(formIdParam ? { formId: formIdParam } : {}),
          limit,
          offset,
        });
        submissions = result.items;
        total = result.total;
      } else {
        const current = await deps.store.listCurrentFormVersions();
        const allowedFormIds = new Set(
          current
            .filter((published) => deps.auth.can(user, "submissions.read", { formId: published.formId }))
            .map((published) => published.formId),
        );
        if (formIdParam) {
          if (!allowedFormIds.has(formIdParam)) {
            throw new AdminApiError(
              403,
              "forbidden",
              `You need the "submissions.read" permission for form "${formIdParam}" to do that.`,
            );
          }
          const result = await deps.store.listSubmissions({ formId: formIdParam, limit, offset });
          submissions = result.items;
          total = result.total;
        } else if (allowedFormIds.size === 0) {
          submissions = [];
          total = 0;
        } else {
          const all = await deps.store.listSubmissions({ limit: 1_000_000, offset: 0 });
          const filtered = all.items.filter((submission) => allowedFormIds.has(submission.formId));
          total = filtered.length;
          submissions = filtered.slice(offset, offset + limit);
        }
      }
      const titleCache = new Map<string, string | undefined>();
      const items: AdminSubmissionListItem[] = [];
      for (const submission of submissions) {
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
      const response: AdminSubmissionListResponse = { items, total, limit, offset };
      return jsonResponse(200, response);
    }

    match = /^\/submissions\/([^/]+)$/.exec(subPath);
    if (match && method === "GET") {
      const submission = await deps.store.getSubmission(decodeSegment(match[1]!));
      if (!submission) throw new AdminApiError(404, "submission_not_found", "The requested submission was not found.");
      requirePermission("submissions.read", { formId: submission.formId });
      const formTitle = await loadFormTitle(new Map(), submission.formId, submission.formVersion);
      const response: AdminSubmissionDetailResponse = {
        submission,
        ...(formTitle ? { formTitle } : {}),
      };
      return jsonResponse(200, response);
    }

    if (method === "GET" && subPath === "/sessions") {
      requireGlobalPermission("operations.read");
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
      requireGlobalPermission("operations.read");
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
      requireGlobalPermission("operations.manage");
      const retried = await deps.store.retryOutboxEvent(decodeSegment(match[1]!), deps.now().toISOString());
      if (!retried) throw new AdminApiError(409, "not_retryable", "Only failed outbox events can be retried.");
      return jsonResponse(200, { ok: true });
    }

    if (method === "POST" && subPath === "/outbox/process") {
      requireGlobalPermission("operations.manage");
      const processed = await deps.processOutboxOnce();
      return jsonResponse(200, { processed });
    }

    if (method === "POST" && subPath === "/maintenance/prune-sessions") {
      requireGlobalPermission("operations.manage");
      const removed = await deps.pruneSessions();
      return jsonResponse(200, { removed });
    }

    if (method === "POST" && subPath === "/maintenance/backup") {
      requireGlobalPermission("operations.manage");
      const backup = await deps.createBackup();
      const response: AdminBackupResponse = backup;
      return jsonResponse(200, response);
    }

    // ---- Access control: users, teams, containers, scoped grants and providers ----

    if (method === "GET" && subPath === "/access/meta") {
      return jsonResponse(200, deps.auth.accessMeta());
    }

    if (method === "GET" && subPath === "/users") {
      requireGlobalPermission("access.manage");
      return jsonResponse(200, { users: deps.auth.listUsersDetailed() });
    }

    match = /^\/users\/([^/]+)$/.exec(subPath);
    if (match && method === "PATCH") {
      requireGlobalPermission("access.manage");
      const userId = decodeSegment(match[1]!);
      const body = await readJsonBody(request, 64 * 1024);
      const updated = runAuth(() =>
        deps.auth.updateUser(userId, {
          ...(typeof body.displayName === "string" ? { displayName: body.displayName } : {}),
          ...(typeof body.email === "string" || body.email === null
            ? { email: body.email === null ? null : String(body.email) }
            : {}),
          ...(typeof body.disabled === "boolean" ? { disabled: body.disabled } : {}),
          ...(typeof body.globalAdmin === "boolean" ? { globalAdmin: body.globalAdmin } : {}),
        }),
      );
      return jsonResponse(200, { user: updated });
    }

    if (method === "GET" && subPath === "/teams") {
      requireGlobalPermission("access.manage");
      return jsonResponse(200, { teams: deps.auth.listTeamsDetailed() });
    }

    if (method === "POST" && subPath === "/teams") {
      requireGlobalPermission("access.manage");
      const body = await readJsonBody(request, 128 * 1024);
      const team = runAuth(() =>
        deps.auth.upsertTeam({
          ...(typeof body.name === "string" ? { name: body.name } : {}),
          ...(typeof body.description === "string" ? { description: body.description } : {}),
          ...(Array.isArray(body.memberIds) ? { memberIds: stringList(body.memberIds) ?? [] } : {}),
          ...(typeof body.implicitEnabled === "boolean" ? { implicitEnabled: body.implicitEnabled } : {}),
          ...(Array.isArray(body.implicitProviderIds)
            ? { implicitProviderIds: stringList(body.implicitProviderIds) ?? [] }
            : {}),
          ...(typeof body.implicitRoleClaim === "string" || body.implicitRoleClaim === null
            ? { implicitRoleClaim: body.implicitRoleClaim === null ? null : String(body.implicitRoleClaim) }
            : {}),
        }),
      );
      return jsonResponse(201, { team });
    }

    match = /^\/teams\/([^/]+)$/.exec(subPath);
    if (match && method === "PATCH") {
      requireGlobalPermission("access.manage");
      const teamId = decodeSegment(match[1]!);
      const existing = deps.auth.listTeamsDetailed().find((team) => team.id === teamId);
      if (!existing) throw new AdminApiError(404, "team_not_found", "The team was not found.");
      const body = await readJsonBody(request, 128 * 1024);
      const team = runAuth(() =>
        deps.auth.upsertTeam({
          id: teamId,
          name: typeof body.name === "string" ? body.name : existing.name,
          description: typeof body.description === "string" ? body.description : existing.description,
          ...(Array.isArray(body.memberIds) ? { memberIds: stringList(body.memberIds) ?? [] } : {}),
          ...(typeof body.implicitEnabled === "boolean" ? { implicitEnabled: body.implicitEnabled } : {}),
          ...(Array.isArray(body.implicitProviderIds)
            ? { implicitProviderIds: stringList(body.implicitProviderIds) ?? [] }
            : {}),
          ...(typeof body.implicitRoleClaim === "string" || body.implicitRoleClaim === null
            ? { implicitRoleClaim: body.implicitRoleClaim === null ? null : String(body.implicitRoleClaim) }
            : {}),
        }),
      );
      return jsonResponse(200, { team });
    }
    if (match && method === "DELETE") {
      requireGlobalPermission("access.manage");
      runAuth(() => deps.auth.deleteTeam(decodeSegment(match![1]!)));
      return jsonResponse(200, { ok: true });
    }

    if (method === "GET" && subPath === "/containers") {
      return jsonResponse(200, { containers: deps.auth.listContainersDetailed() });
    }
    if (method === "POST" && subPath === "/containers") {
      requireGlobalPermission("access.manage");
      const body = await readJsonBody(request, 64 * 1024);
      const container = runAuth(() =>
        deps.auth.upsertContainer({
          ...(typeof body.name === "string" ? { name: body.name } : { name: "" }),
          ...(typeof body.description === "string" ? { description: body.description } : {}),
        }),
      );
      return jsonResponse(201, { container });
    }
    match = /^\/containers\/([^/]+)$/.exec(subPath);
    if (match && method === "PATCH") {
      const containerId = decodeSegment(match[1]!);
      const existing = deps.auth.listContainersDetailed().find((container) => container.id === containerId);
      if (!existing) throw new AdminApiError(404, "container_not_found", "The container was not found.");
      requirePermission("access.manage", { containerId });
      const body = await readJsonBody(request, 64 * 1024);
      const container = runAuth(() =>
        deps.auth.upsertContainer({
          id: containerId,
          name: typeof body.name === "string" ? body.name : existing.name,
          description: typeof body.description === "string" ? body.description : existing.description,
        }),
      );
      return jsonResponse(200, { container });
    }
    if (match && method === "DELETE") {
      const containerId = decodeSegment(match[1]!);
      const existing = deps.auth.listContainersDetailed().find((container) => container.id === containerId);
      if (!existing) throw new AdminApiError(404, "container_not_found", "The container was not found.");
      requirePermission("access.manage", { containerId });
      runAuth(() => deps.auth.deleteContainer(containerId));
      return jsonResponse(200, { ok: true });
    }

    const scopeFromBody = (body: Record<string, unknown>): { scopeType: PermissionScopeType; scopeId: string } => {
      const scopeType = (typeof body.scopeType === "string" ? body.scopeType : "") as PermissionScopeType;
      if (scopeType !== "global" && scopeType !== "container" && scopeType !== "form") {
        throw new AdminApiError(400, "invalid_scope", "scopeType must be global, container or form.");
      }
      const scopeId = scopeType === "global" ? GLOBAL_SCOPE_ID : typeof body.scopeId === "string" ? body.scopeId.trim() : "";
      if (!scopeId) throw new AdminApiError(400, "invalid_scope", "scopeId is required.");
      return { scopeType, scopeId };
    };
    const requireScopeManage = async (scopeType: PermissionScopeType, scopeId: string): Promise<void> => {
      if (scopeType === "global") {
        requireGlobalPermission("access.manage");
        return;
      }
      if (scopeType === "container") {
        requirePermission("access.manage", { containerId: scopeId });
        return;
      }
      const form = await deps.store.getCurrentFormVersion(scopeId);
      if (!form) throw new AdminApiError(404, "form_not_found", "The form was not found.");
      requirePermission("access.manage", { formId: scopeId });
    };

    if (method === "GET" && subPath === "/permissions") {
      const scopeType = (url.searchParams.get("scopeType") ?? "") as PermissionScopeType;
      if (scopeType !== "global" && scopeType !== "container" && scopeType !== "form") {
        throw new AdminApiError(400, "invalid_scope", "scopeType must be global, container or form.");
      }
      const scopeId = scopeType === "global" ? GLOBAL_SCOPE_ID : url.searchParams.get("scopeId")?.trim() ?? "";
      if (!scopeId) throw new AdminApiError(400, "invalid_scope", "scopeId is required.");
      return jsonResponse(200, { grants: deps.auth.listGrants(scopeType, scopeId) });
    }
    if (method === "POST" && subPath === "/permissions") {
      const body = await readJsonBody(request, 32 * 1024);
      const { scopeType, scopeId } = scopeFromBody(body);
      await requireScopeManage(scopeType, scopeId);
      const input: PermissionGrantInput = {
        scopeType,
        scopeId,
        subjectType: (typeof body.subjectType === "string" ? body.subjectType : "") as PermissionGrantInput["subjectType"],
        subjectId: typeof body.subjectId === "string" ? body.subjectId.trim() : "",
        permission: typeof body.permission === "string" ? body.permission.trim() : "",
      };
      const grant = runAuth(() => deps.auth.addGrant(input));
      return jsonResponse(201, { grant });
    }
    match = /^\/permissions\/([^/]+)$/.exec(subPath);
    if (match && method === "DELETE") {
      const grantId = decodeSegment(match[1]!);
      const existing = deps.auth.getGrant(grantId);
      if (!existing) throw new AdminApiError(404, "grant_not_found", "The permission grant was not found.");
      await requireScopeManage(existing.scopeType, existing.scopeId);
      runAuth(() => deps.auth.deleteGrant(grantId));
      return jsonResponse(200, { ok: true });
    }

    if (method === "GET" && subPath === "/providers") {
      return jsonResponse(200, {
        providers: deps.auth.listAdminProviders(),
        types: IDENTITY_PROVIDER_TYPES,
      });
    }
    const providerRouteMatch = /^\/providers\/([^/]+)$/.exec(subPath);
    if ((method === "POST" && subPath === "/providers") || (method === "PATCH" && providerRouteMatch)) {
      requireGlobalPermission("access.manage");
      const providerId = providerRouteMatch ? decodeSegment(providerRouteMatch[1]!) : undefined;
      const body = await readJsonBody(request, 64 * 1024);
      const existing = providerId ? deps.auth.getProvider(providerId) : undefined;
      if (providerId && !existing) {
        throw new AdminApiError(404, "provider_not_found", "The identity provider was not found.");
      }
      const input = {
        ...(providerId ? { id: providerId } : typeof body.id === "string" && body.id.trim() ? { id: body.id.trim() } : {}),
        type: (typeof body.type === "string" ? body.type : existing?.type) as IdentityProviderInput["type"],
        ...(typeof body.label === "string" ? { label: body.label } : {}),
        ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
        ...(typeof body.issuer === "string" ? { issuer: body.issuer } : {}),
        ...(typeof body.tenantId === "string" ? { tenantId: body.tenantId } : {}),
        ...(typeof body.clientId === "string" ? { clientId: body.clientId } : {}),
        ...(typeof body.clientSecret === "string" && body.clientSecret !== "" ? { clientSecret: body.clientSecret } : {}),
        ...(Array.isArray(body.scopes)
          ? { scopes: stringList(body.scopes) ?? [] }
          : typeof body.scopes === "string"
            ? { scopes: body.scopes.split(/[\s,]+/).filter(Boolean) }
            : {}),
        ...(typeof body.authorizationEndpoint === "string" ? { authorizationEndpoint: body.authorizationEndpoint } : {}),
        ...(typeof body.tokenEndpoint === "string" ? { tokenEndpoint: body.tokenEndpoint } : {}),
        ...(typeof body.userinfoEndpoint === "string" ? { userinfoEndpoint: body.userinfoEndpoint } : {}),
        ...(typeof body.jwksUri === "string" ? { jwksUri: body.jwksUri } : {}),
        ...(body.responseMode === "query" || body.responseMode === "form_post" ? { responseMode: body.responseMode } : {}),
      };
      const provider = runAuth(() => deps.auth.upsertProvider(input as IdentityProviderInput));
      return jsonResponse(providerId ? 200 : 201, { provider });
    }
    match = /^\/providers\/([^/]+)$/.exec(subPath);
    if (match && method === "DELETE") {
      requireGlobalPermission("access.manage");
      runAuth(() => deps.auth.deleteProvider(decodeSegment(match![1]!)));
      return jsonResponse(200, { ok: true });
    }

    // ---- Read-only sample library and live public form retrieval for Examples ----

    if (subPath === "/examples" || subPath.startsWith("/examples/")) {
      const examples = deps.examples;
      if (!examples) throw new AdminApiError(404, "examples_unavailable", "The sample library is not available.");
      if (method === "GET" && subPath === "/examples/manifest") {
        try {
          return jsonResponse(200, examples.loadManifests());
        } catch (error) {
          throw new AdminApiError(
            500,
            "examples_error",
            error instanceof Error ? error.message : "Could not load the sample library manifests.",
          );
        }
      }
      match = /^\/examples\/form\/([^/]+)$/.exec(subPath);
      if (match && method === "GET") {
        try {
          return jsonResponse(200, examples.loadForm(decodeSegment(match[1]!)));
        } catch (error) {
          if (error instanceof AdminApiError) throw error;
          throw new AdminApiError(
            404,
            "example_not_found",
            error instanceof Error ? error.message : "The example form was not found.",
          );
        }
      }
      match = /^\/examples\/achieve\/([^/]+)$/.exec(subPath);
      if (match && method === "GET") {
        try {
          return jsonResponse(200, examples.loadTree(decodeSegment(match[1]!)));
        } catch (error) {
          if (error instanceof AdminApiError) throw error;
          throw new AdminApiError(
            404,
            "example_not_found",
            error instanceof Error ? error.message : "The example tree was not found.",
          );
        }
      }
      if (method === "POST" && subPath === "/examples/resolve-public") {
        const body = await readJsonBody(request, 16 * 1024);
        const target = typeof body.url === "string" ? body.url.trim() : "";
        if (!/^https?:\/\//i.test(target)) {
          throw new AdminApiError(400, "invalid_url", "Enter a public http(s) Service Designer URL.");
        }
        try {
          return jsonResponse(200, await examples.resolvePublic(target));
        } catch (error) {
          throw new AdminApiError(
            400,
            "resolve_failed",
            error instanceof Error ? error.message : "Could not load the public form.",
          );
        }
      }
      throw new AdminApiError(404, "not_found", "Examples API route not found.");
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
