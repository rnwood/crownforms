import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  CASE_PRIORITIES,
  CASE_STATUSES,
  CASE_TASK_STATUSES,
  buildCrownPdfSummary,
  buildSubmissionSummaryHtml,
  buildSurveyResultsCsv,
  buildSurveyResultsExport,
  caseStatusLabel,
  collectSurveyCapabilityWarnings,
  countFormFields,
  getSurveyCapabilityConfig,
  summariseCrossFormSurveyBenchmarks,
  summariseSurveyResults,
  type CasePriority,
  type CaseStatus,
  type CaseTaskStatus,
  type FormAction,
  type FormDefinition,
  type FormStage,
  type SurveyResponseRecord,
  type SurveyResultsReport,
} from "@crownforms/core";
import {
  FormAuthorityError,
  type FormAuthorityOutboxEvent,
  type FormAuthorityStore,
  type FormAuthoritySubmissionRecord,
  type FormAuthoritySessionSummary,
  type PublishedFormVersion,
  type UploadedFileMetadata,
} from "@crownforms/server";
import type { ExamplesCorpus } from "./examples-corpus";
import { collectDefinitionLookupReferences } from "./lookup-usage";
import {
  HostResourceStore,
  assertSafeHttpUrl,
  discoverGraphQLIntrospection,
  discoverODataMetadata,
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
import type { ODataConfig } from "./odata";
import type { LdapClientFactory } from "./ldap";
import {
  buildOAuth2AuthorizationUrl,
  exchangeOAuth2AuthorizationCode,
  normalizeAuthType,
  normalizeOAuth2GrantType,
  redactAuthProfile,
  validateAuthProfileConfig,
} from "./connector-auth";
import { oauth2ConnectionKey, type OAuth2ConnectionStore } from "./oauth2";
import { createOdkConnector, OdkConnectorError } from "./odk";
import { AuthServiceError, type AuthService, type AuthUser } from "./auth-service";
import { PERMISSIONS } from "./auth-permissions";
import { createConfirmationDocument } from "./evidence";
import { buildSubmissionExport, type SubmissionExportFormat } from "./submission-export";
import {
  validateExportScheduleInput,
  type ExportRun,
  type ExportSchedule,
  type ExportScheduleInput,
  type ExportSchedulePatch,
  type ExportScheduleStore,
} from "./exports";
import type { CaseAnalyticsSummary, CaseDetail, HostCaseStore } from "./cases";
import {
  applyPiiPolicyToValue,
  mergePiiReports,
  validatePiiPolicyInput,
  type PiiExportSummary,
  type PiiPolicy,
  type PiiRedactionReport,
} from "./pii";
import type { PiiPolicyStore } from "./pii";
import type { AnalyticsRollupStore } from "./analytics-rollups";
import type { EmailOutboxStore } from "./email-outbox";
import {
  EVENT_TYPES,
  type EventDeliveryStatus,
  type EventFilter,
  type EventSubscriptionStore,
  type EventType,
} from "./event-subscriptions";
import type { HostAuditEntry, HostAuditLog } from "./security";
import type { ResumeTokenStore } from "./resume";
import type { PaymentStore } from "./payments";
import { normalizeDesignerDraftKey, type DesignerDraftStore } from "./designer-drafts";
import { MfaError, type MfaPolicyOptions, type MfaService } from "./mfa";
import type { PasskeyService } from "./passkeys";
import type {
  AdminCaptchaDefaults,
  AdminFormAccessSettings,
  IdentityProviderInput,
  PermissionGrantInput,
  PermissionScopeType,
} from "./auth-types";
import type {
  AdminActionConnector,
  AdminActionConnectorListResponse,
  AdminAuditListResponse,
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
  databaseDriver?: "sqlite" | "postgres";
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
  audit?: HostAuditLog | null;
  pruneUploads?: () => number | Promise<number>;
  /** Trusted admin-export readers for stored uploads (bytes + metadata). */
  readUpload?: (id: string) => Promise<{ metadata: UploadedFileMetadata; data: Uint8Array } | undefined>;
  readUploadMetadata?: (id: string) => Promise<UploadedFileMetadata | undefined>;
  resumeTokens?: ResumeTokenStore;
  resumeTtlMs?: number;
  paymentStore?: PaymentStore;
  designerDrafts?: DesignerDraftStore;
  refundPayment?: (intentId: string, amount?: number) => Promise<{ refundId: string; status: "refunded" | "pending" }>;
  /** Saved export filters/schedules and scheduled-export run files. */
  cases?: HostCaseStore | null;
  piiPolicies?: PiiPolicyStore | null;
  analyticsRollups?: AnalyticsRollupStore | null;
  exportSchedules?: ExportScheduleStore | null;
  eventSubscriptions?: EventSubscriptionStore | null;
  publishEvent?: (type: EventType, data: Record<string, unknown>) => void;
  webhookAllowPrivate?: boolean;
  emailOutbox?: EmailOutboxStore | null;
  notifyCaseUpdated?: (
    detail: CaseDetail,
    info: { publicMessage?: string; statusChanged: boolean },
  ) => void;
  notifyCaseAssigned?: (
    detail: CaseDetail,
    info: { assignedTo?: string | null; previousAssignedTo?: string },
  ) => void;
  runExportSchedule?: (
    scheduleId: string,
    actor?: { id: string; email?: string },
  ) => Promise<ExportRun | undefined>;
  exportDirectory?: string;
  mfa?: MfaService | null;
  passkeys?: PasskeyService | null;
  mfaPolicy?: MfaPolicyOptions;
  oauth2?: OAuth2ConnectionStore | null;
  resourceFetch?: typeof fetch;
  ldapClientFactory?: LdapClientFactory;
  /** Host-level CAPTCHA defaults shown in admin access settings. */
  captcha?: AdminCaptchaDefaults;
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
const IDENTITY_PROVIDER_TYPES = ["fake", "oidc", "google", "microsoft-consumer", "entra-id", "apple", "saml"];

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

function normalizeReportBoundary(value: string | undefined, end: boolean): string | undefined {
  if (!value) return undefined;
  if (Number.isNaN(Date.parse(value))) {
    throw new AdminApiError(400, "invalid_date", "from and to must be ISO dates or timestamps.");
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T${end ? "23:59:59.999Z" : "00:00:00.000Z"}` : value;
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
  if (typeof record.trigger === "string" && record.trigger.trim() !== "") summary.trigger = record.trigger;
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
    return { ...source, config: redactResourceConfig(source.config), usedBy };
  });
  const connectors = rawConnectors.map((connector) => {
    const usedBy = forms
      .filter((published) =>
        collectFlowActions(published.definition).some(({ action }) =>
          Boolean(action.connector && matchesResourceReference(action.connector, connector.id, connector.aliases)),
        ),
      )
      .map((published) => published.definition.title ?? published.definition.name ?? published.formId);
    return { ...connector, config: redactResourceConfig(connector.config), usedBy };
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

function redactResourceConfig(config: Record<string, unknown>): Record<string, unknown> {
  if (!config || typeof config !== "object" || Array.isArray(config)) return config;
  let output: Record<string, unknown> = config;
  if (typeof config.bindPassword === "string" && config.bindPassword !== "" && !config.bindPassword.startsWith("env:")) {
    output = { ...output, bindPassword: "***" };
  }
  if (config.sasl && typeof config.sasl === "object" && !Array.isArray(config.sasl)) {
    const sasl = { ...(config.sasl as Record<string, unknown>) };
    if (typeof sasl.password === "string" && sasl.password !== "" && !sasl.password.startsWith("env:")) {
      sasl.password = "***";
      output = { ...output, sasl };
    }
  }
  if (config.tls && typeof config.tls === "object" && !Array.isArray(config.tls)) {
    const tls = { ...(config.tls as Record<string, unknown>) };
    let changed = false;
    for (const key of ["key", "passphrase"]) {
      if (typeof tls[key] === "string" && tls[key] !== "" && !String(tls[key]).startsWith("env:")) {
        tls[key] = "***";
        changed = true;
      }
    }
    if (changed) output = { ...output, tls };
  }
  if (config.soap && typeof config.soap === "object" && !Array.isArray(config.soap)) {
    const soap = { ...(config.soap as Record<string, unknown>) };
    let soapChanged = false;
    const wsSecurity = soap.wsSecurity;
    if (wsSecurity && typeof wsSecurity === "object" && !Array.isArray(wsSecurity)) {
      const wss = { ...(wsSecurity as Record<string, unknown>) };
      let wssChanged = false;
      const usernameToken = wss.usernameToken;
      if (usernameToken && typeof usernameToken === "object" && !Array.isArray(usernameToken)) {
        const token = { ...(usernameToken as Record<string, unknown>) };
        if (typeof token.password === "string" && token.password !== "" && !token.password.startsWith("env:")) {
          token.password = "***";
          wss.usernameToken = token;
          wssChanged = true;
        }
      }
      const sign = wss.sign;
      if (sign && typeof sign === "object" && !Array.isArray(sign)) {
        const signConfig = { ...(sign as Record<string, unknown>) };
        let signChanged = false;
        for (const key of ["privateKey", "passphrase"]) {
          if (typeof signConfig[key] === "string" && signConfig[key] !== "" && !String(signConfig[key]).startsWith("env:")) {
            signConfig[key] = "***";
            signChanged = true;
          }
        }
        if (signChanged) {
          wss.sign = signConfig;
          wssChanged = true;
        }
      }
      if (wssChanged) {
        soap.wsSecurity = wss;
        soapChanged = true;
      }
    }
    if (soapChanged) output = { ...output, soap };
  }
  if (config.auth === undefined) return output;
  const redactedAuth = redactAuthProfile(config.auth);
  return redactedAuth !== undefined ? { ...output, auth: redactedAuth } : output;
}

/**
 * Admin clients receive redacted auth secrets (`***`). When a saved resource
 * is edited and submitted back with placeholder values, restore the stored
 * secret for those keys instead of persisting the placeholder.
 */
function restoreRedactedResourceConfig(
  incoming: Record<string, unknown>,
  existing: Record<string, unknown>,
): Record<string, unknown> {
  let output: Record<string, unknown> = incoming;
  if (incoming.bindPassword === "***" && typeof existing.bindPassword === "string") {
    output = { ...output, bindPassword: existing.bindPassword };
  }
  if (
    incoming.sasl &&
    typeof incoming.sasl === "object" &&
    !Array.isArray(incoming.sasl) &&
    existing.sasl &&
    typeof existing.sasl === "object" &&
    !Array.isArray(existing.sasl)
  ) {
    const incomingSasl = { ...(incoming.sasl as Record<string, unknown>) };
    const existingSasl = existing.sasl as Record<string, unknown>;
    if (incomingSasl.password === "***" && typeof existingSasl.password === "string") {
      incomingSasl.password = existingSasl.password;
      output = { ...output, sasl: incomingSasl };
    }
  }
  if (
    incoming.tls &&
    typeof incoming.tls === "object" &&
    !Array.isArray(incoming.tls) &&
    existing.tls &&
    typeof existing.tls === "object" &&
    !Array.isArray(existing.tls)
  ) {
    const incomingTls = { ...(incoming.tls as Record<string, unknown>) };
    const existingTls = existing.tls as Record<string, unknown>;
    let changed = false;
    for (const key of ["key", "passphrase"]) {
      if (incomingTls[key] === "***" && typeof existingTls[key] === "string") {
        incomingTls[key] = existingTls[key];
        changed = true;
      }
    }
    if (changed) output = { ...output, tls: incomingTls };
  }
  if (
    incoming.soap &&
    typeof incoming.soap === "object" &&
    !Array.isArray(incoming.soap) &&
    existing.soap &&
    typeof existing.soap === "object" &&
    !Array.isArray(existing.soap)
  ) {
    const incomingSoap = { ...(incoming.soap as Record<string, unknown>) };
    const existingSoap = existing.soap as Record<string, unknown>;
    let soapChanged = false;
    const incomingWss = incomingSoap.wsSecurity;
    const existingWss = existingSoap.wsSecurity;
    if (
      incomingWss &&
      typeof incomingWss === "object" &&
      !Array.isArray(incomingWss) &&
      existingWss &&
      typeof existingWss === "object" &&
      !Array.isArray(existingWss)
    ) {
      const wss = { ...(incomingWss as Record<string, unknown>) };
      let wssChanged = false;
      const existingWssRecord = existingWss as Record<string, unknown>;
      const incomingToken = wss.usernameToken;
      const existingToken = existingWssRecord.usernameToken;
      if (
        incomingToken &&
        typeof incomingToken === "object" &&
        !Array.isArray(incomingToken) &&
        existingToken &&
        typeof existingToken === "object" &&
        !Array.isArray(existingToken)
      ) {
        const token = { ...(incomingToken as Record<string, unknown>) };
        const existingTokenRecord = existingToken as Record<string, unknown>;
        if (token.password === "***" && typeof existingTokenRecord.password === "string") {
          token.password = existingTokenRecord.password;
          wss.usernameToken = token;
          wssChanged = true;
        }
      }
      const incomingSign = wss.sign;
      const existingSign = existingWssRecord.sign;
      if (
        incomingSign &&
        typeof incomingSign === "object" &&
        !Array.isArray(incomingSign) &&
        existingSign &&
        typeof existingSign === "object" &&
        !Array.isArray(existingSign)
      ) {
        const signConfig = { ...(incomingSign as Record<string, unknown>) };
        const existingSignRecord = existingSign as Record<string, unknown>;
        let signChanged = false;
        for (const key of ["privateKey", "passphrase"]) {
          if (signConfig[key] === "***" && typeof existingSignRecord[key] === "string") {
            signConfig[key] = existingSignRecord[key];
            signChanged = true;
          }
        }
        if (signChanged) {
          wss.sign = signConfig;
          wssChanged = true;
        }
      }
      if (wssChanged) {
        incomingSoap.wsSecurity = wss;
        soapChanged = true;
      }
    }
    if (soapChanged) output = { ...output, soap: incomingSoap };
  }
  const incomingAuth = output.auth;
  const existingAuth = existing.auth;
  if (
    !incomingAuth ||
    typeof incomingAuth !== "object" ||
    Array.isArray(incomingAuth) ||
    !existingAuth ||
    typeof existingAuth !== "object" ||
    Array.isArray(existingAuth)
  ) {
    return output;
  }
  const existingAuthRecord = existingAuth as Record<string, unknown>;
  const restoredAuth: Record<string, unknown> = { ...(incomingAuth as Record<string, unknown>) };
  for (const [key, value] of Object.entries(restoredAuth)) {
    if (value === "***" && typeof existingAuthRecord[key] === "string") {
      restoredAuth[key] = existingAuthRecord[key];
    }
  }
  return { ...output, auth: restoredAuth };
}

function toLookupSourceInput(body: Record<string, unknown>, id: string): Omit<LookupSourceRecord, "createdAt" | "updatedAt"> {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) throw new AdminApiError(400, "invalid_body", "A lookup source name is required.");
  const typeRaw = typeof body.type === "string" ? body.type.trim() : "static";
  if (!["static", "sqlite", "http", "ldap"].includes(typeRaw)) {
    throw new AdminApiError(400, "invalid_type", 'Lookup source type must be "static", "sqlite", "http" or "ldap".');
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
  if (!["email", "http", "submit", "ldap"].includes(typeRaw)) {
    throw new AdminApiError(400, "invalid_type", 'Connector type must be "email", "http", "submit" or "ldap".');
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

function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const raw = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return undefined;
}

function auditActionFor(method: string, subPath: string): string {
  const lower = method.toLowerCase();
  const segments = subPath.split("/").filter(Boolean).map((segment) => decodeURIComponent(segment));
  if (subPath === "/login") return "auth.login";
  if (subPath === "/logout") return "auth.logout";
  const first = segments[0] ?? "root";
  const second = segments[1] ?? "";
  if (first === "forms" && second) {
    const tail = segments[3] ?? "";
    return tail ? `forms.${tail}.${lower}` : `forms.${lower}`;
  }
  if (first === "submissions" && second === "export") return "submissions.export";
  if (first === "access") return `access.${second || "update"}.${lower}`;
  if (first === "themes") return `themes.${lower}`;
  if (first === "maintenance") return `maintenance.${second || "action"}.${lower}`;
  return `${first}.${lower}`;
}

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

    const validateWebhookUrl = async (raw: unknown): Promise<string> => {
      if (typeof raw !== "string" || raw.trim() === "") {
        throw new AdminApiError(400, "invalid_subscription_url", "url is required.");
      }
      let url: URL;
      try {
        url = new URL(raw.trim());
      } catch {
        throw new AdminApiError(400, "invalid_subscription_url", "url must be a valid http(s) URL.");
      }
      try {
        await assertSafeHttpUrl(url, deps.webhookAllowPrivate === true);
      } catch (error) {
        throw new AdminApiError(
          400,
          "invalid_subscription_url",
          error instanceof Error ? error.message : "The webhook URL is not allowed.",
        );
      }
      return url.toString();
    };

    const toFormListItem = async (published: PublishedFormVersion): Promise<AdminFormListItem> => {
      const definition = published.definition;
      const counts = countDefinition(definition);
      const versions = await deps.store.listFormVersions(published.formId);
      const settings = deps.auth.getFormSettings(published.formId);
      const containerName = settings.containerId
        ? deps.auth.containerNames().get(settings.containerId)
        : undefined;
      const themeRecord = settings.themeId ? deps.auth.getThemeRecord(settings.themeId) : undefined;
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
        themeId: settings.themeId ?? null,
        ...(themeRecord ? { themeName: themeRecord.name } : {}),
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
        passkeyLogin: Boolean(deps.mfa && deps.passkeys),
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
        passkeyLogin: Boolean(deps.mfa && deps.passkeys),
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
    const mfaService = deps.mfa ?? null;
    const passkeyService = mfaService ? (deps.passkeys ?? null) : null;
    const mfaPolicy = deps.mfaPolicy ?? {};
    const mfaCookieName = mfaPolicy.cookieName?.trim() || "crownforms_mfa";
    const mfaToken = mfaService ? readCookie(request, mfaCookieName) : undefined;
    const mfaAssertionValid = Boolean(mfaService && mfaToken && mfaService.verifyAssertion(user.id, mfaToken));
    const mfaDetails = (): Record<string, unknown> => {
      if (!mfaService) return { enrolled: false, confirmed: false };
      const status = mfaService.status(user.id);
      const passkeyCount = passkeyService?.count(user.id) ?? 0;
      return {
        enrolled: status.enrolled || passkeyCount > 0,
        confirmed: Boolean(status.confirmed) || passkeyCount > 0,
        passkeys: passkeyCount,
        ...(status.lockedUntil ? { lockedUntil: status.lockedUntil } : {}),
      };
    };
    const mfaRequestOrigin = (): string => {
      try {
        const url = new URL(request.url);
        const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
        const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
        const protocol = forwardedProto || url.protocol.replace(/:$/, "");
        const host = forwardedHost || request.headers.get("host") || url.host;
        return `${protocol}://${host}`;
      } catch {
        return "http://localhost";
      }
    };
    const passkeyContext = (): { expectedOrigin: string; rpID: string } => {
      const expectedOrigin = passkeyService?.configuredExpectedOrigin() || mfaRequestOrigin();
      let rpID = passkeyService?.configuredRpId();
      if (!rpID) {
        try {
          rpID = new URL(expectedOrigin).hostname;
        } catch {
          rpID = "localhost";
        }
      }
      return { expectedOrigin, rpID };
    };
    const mfaCookie = (token: string, maxAgeSeconds: number): string => {
      let secure = false;
      try {
        secure = new URL(request.url).protocol === "https:";
      } catch {
        secure = false;
      }
      if (request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() === "https") secure = true;
      return `${mfaCookieName}=${encodeURIComponent(token)}; Path=${deps.basePath || "/"}; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}${secure ? "; Secure" : ""}`;
    };
    const appendMfaAudit = (action: string, status: number, metadata: Record<string, unknown>, target = user.id): void => {
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action,
          method,
          path: url.pathname,
          target,
          status,
          metadata,
        },
        deps.now().toISOString(),
      );
    };
    const appendOAuth2Audit = (action: string, status: number, metadata: Record<string, unknown>, target = user.id): void => {
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action,
          method,
          path: url.pathname,
          target,
          status,
          metadata,
        },
        deps.now().toISOString(),
      );
    };
    const toMfaAdminError = (error: unknown): AdminApiError => {
      if (error instanceof MfaError) return new AdminApiError(error.status, error.code, error.message, error.details);
      return new AdminApiError(400, "mfa_error", error instanceof Error ? error.message : "MFA operation failed.");
    };
    const isMfaRequiredForUser = (): boolean => {
      if (!mfaService) return false;
      if (mfaPolicy.requiredForGlobalAdmin && user.globalAdmin) return true;
      return (mfaPolicy.requiredForPermissions ?? []).some((permission) => permission === "*" || deps.auth.can(user, permission));
    };
    const requireMfaForPermission = (permission: string): void => {
      if (!mfaService || mfaAssertionValid) return;
      const needsMfa =
        (mfaPolicy.requiredForPermissions ?? []).some((entry) => entry === "*" || entry === permission) ||
        Boolean(mfaPolicy.requiredForGlobalAdmin && user.globalAdmin);
      if (!needsMfa) return;
      throw new AdminApiError(
        403,
        "mfa_required",
        "Verify with multi-factor authentication to perform this action.",
        { ...mfaDetails(), verified: false },
      );
    };
    const requirePermission = (
      permission: string,
      scope?: { formId?: string; containerId?: string | null },
    ): void => {
      if (!deps.auth.can(user, permission, scope)) {
        throw new AdminApiError(403, "forbidden", `You need the "${permission}" permission to do that.`);
      }
      requireMfaForPermission(permission);
    };
    const requireGlobalPermission = (permission: string): void => {
      if (!deps.auth.can(user, permission)) {
        throw new AdminApiError(403, "forbidden", `You need the "${permission}" permission to do that.`);
      }
      requireMfaForPermission(permission);
    };

    // ---- MFA enrolment, step-up verification and policy status ----
    if (method === "GET" && subPath === "/mfa/status") {
      if (!mfaService) {
        return jsonResponse(200, {
          available: false,
          enabled: false,
          enrolled: false,
          confirmed: false,
          required: false,
          verified: false,
          passkeys: [],
          passkeyCount: 0,
        });
      }
      const status = mfaService.status(user.id);
      const passkeys = passkeyService?.list(user.id) ?? [];
      const passkeyCount = passkeys.length;
      const confirmed = status.confirmed || passkeyCount > 0;
      return jsonResponse(200, {
        available: true,
        enabled: confirmed,
        enrolled: status.enrolled || passkeyCount > 0,
        confirmed,
        totpEnrolled: status.enrolled,
        totpConfirmed: status.confirmed,
        passkeyCount,
        passkeys,
        required: isMfaRequiredForUser(),
        verified: mfaAssertionValid,
        recoveryCodesRemaining: mfaService.recoveryCodesRemaining(user.id),
        ...(status.lockedUntil ? { lockedUntil: status.lockedUntil } : {}),
        policy: {
          requiredForPermissions: [...(mfaPolicy.requiredForPermissions ?? [])],
          requiredForGlobalAdmin: Boolean(mfaPolicy.requiredForGlobalAdmin),
        },
      });
    }
    if (method === "POST" && subPath === "/mfa/enroll") {
      if (!mfaService) throw new AdminApiError(404, "mfa_unavailable", "MFA is not enabled on this host.");
      const body = await readJsonBody(request, 8 * 1024);
      const accountName =
        (typeof body.accountName === "string" && body.accountName.trim()) ||
        user.email ||
        user.displayName ||
        user.id;
      let enrollment;
      try {
        enrollment = mfaService.enroll(user.id, accountName);
      } catch (error) {
        throw toMfaAdminError(error);
      }
      appendMfaAudit("mfa.enroll", 200, { accountName });
      return jsonResponse(200, {
        ok: true,
        secret: enrollment.secret,
        otpauthUrl: enrollment.otpauthUrl,
        recoveryCodes: enrollment.recoveryCodes,
      });
    }
    if (method === "POST" && subPath === "/mfa/confirm") {
      if (!mfaService) throw new AdminApiError(404, "mfa_unavailable", "MFA is not enabled on this host.");
      const body = await readJsonBody(request, 8 * 1024);
      const code = typeof body.code === "string" ? body.code.trim() : "";
      if (!code) throw new AdminApiError(400, "mfa_code_required", "Enter an authenticator code to confirm MFA.");
      let status;
      try {
        status = mfaService.confirm(user.id, code);
      } catch (error) {
        throw toMfaAdminError(error);
      }
      const assertion = mfaService.createAssertion(user.id);
      const maxAge = Math.max(0, Math.floor((Date.parse(assertion.expiresAt) - deps.now().getTime()) / 1000));
      appendMfaAudit("mfa.confirm", 200, {});
      return jsonResponse(
        200,
        { ok: true, enabled: true, verified: true, expiresAt: assertion.expiresAt, status },
        { "Set-Cookie": mfaCookie(assertion.token, maxAge) },
      );
    }
    if (method === "POST" && subPath === "/mfa/verify") {
      if (!mfaService) throw new AdminApiError(404, "mfa_unavailable", "MFA is not enabled on this host.");
      const body = await readJsonBody(request, 8 * 1024);
      const code = typeof body.code === "string" ? body.code.trim() : "";
      if (!code) throw new AdminApiError(400, "mfa_code_required", "Enter an authenticator or recovery code.");
      let verified;
      try {
        verified = mfaService.verify(user.id, code);
      } catch (error) {
        throw toMfaAdminError(error);
      }
      const assertion = mfaService.createAssertion(user.id);
      const maxAge = Math.max(0, Math.floor((Date.parse(assertion.expiresAt) - deps.now().getTime()) / 1000));
      appendMfaAudit("mfa.verify", 200, { method: verified.method });
      return jsonResponse(
        200,
        { ok: true, verified: true, method: verified.method, expiresAt: assertion.expiresAt },
        { "Set-Cookie": mfaCookie(assertion.token, maxAge) },
      );
    }
    if (method === "POST" && subPath === "/mfa/disable") {
      if (!mfaService) throw new AdminApiError(404, "mfa_unavailable", "MFA is not enabled on this host.");
      const body = await readJsonBody(request, 8 * 1024);
      const code = typeof body.code === "string" ? body.code.trim() : "";
      if (code) {
        try {
          mfaService.verify(user.id, code);
        } catch (error) {
          throw toMfaAdminError(error);
        }
      } else if (!mfaAssertionValid) {
        throw new AdminApiError(403, "mfa_required", "Verify with MFA before disabling it.", { ...mfaDetails(), verified: false });
      }
      const removed = mfaService.disable(user.id);
      const passkeysRemoved = passkeyService ? passkeyService.removeAll(user.id) : 0;
      appendMfaAudit("mfa.disable", 200, { removed, passkeysRemoved });
      return jsonResponse(200, { ok: true, removed, passkeysRemoved }, { "Set-Cookie": mfaCookie("", 0) });
    }
    if (method === "POST" && subPath === "/mfa/revoke") {
      if (mfaService && mfaToken) mfaService.revokeAssertion(mfaToken);
      return jsonResponse(200, { ok: true }, { "Set-Cookie": mfaCookie("", 0) });
    }
    if (method === "POST" && subPath === "/mfa/recovery-codes/regenerate") {
      if (!mfaService) throw new AdminApiError(404, "mfa_unavailable", "MFA is not enabled on this host.");
      if (!mfaService.status(user.id).confirmed) {
        throw toMfaAdminError(new MfaError(400, "mfa_not_enrolled", "Set up an authenticator app before generating recovery codes."));
      }
      if (!mfaAssertionValid) {
        throw new AdminApiError(403, "mfa_required", "Verify with MFA before regenerating recovery codes.", {
          ...mfaDetails(),
          verified: false,
        });
      }
      let recoveryCodes: string[];
      try {
        recoveryCodes = mfaService.regenerateRecoveryCodes(user.id);
      } catch (error) {
        throw toMfaAdminError(error);
      }
      appendMfaAudit("mfa.recovery_codes.regenerate", 200, { count: recoveryCodes.length });
      return jsonResponse(200, { ok: true, recoveryCodes, recoveryCodesRemaining: recoveryCodes.length });
    }
    const mfaVerifiedIfEnrolled = (action: string): void => {
      const enrolled = Boolean(mfaService?.status(user.id).confirmed) || (passkeyService?.count(user.id) ?? 0) > 0;
      if (enrolled && !mfaAssertionValid) {
        throw new AdminApiError(403, "mfa_required", `Verify with MFA before ${action}.`, {
          ...mfaDetails(),
          verified: false,
        });
      }
    };
    if (method === "POST" && subPath === "/mfa/passkeys/registration/options") {
      if (!mfaService || !passkeyService) throw new AdminApiError(404, "mfa_unavailable", "MFA is not enabled on this host.");
      mfaVerifiedIfEnrolled("adding another passkey");
      const context = passkeyContext();
      let options;
      try {
        options = await passkeyService.registrationOptions(
          user.id,
          user.email || user.displayName || user.id,
          context.rpID,
        );
      } catch (error) {
        throw toMfaAdminError(error);
      }
      return jsonResponse(200, { options });
    }
    if (method === "POST" && subPath === "/mfa/passkeys/registration/verify") {
      if (!mfaService || !passkeyService) throw new AdminApiError(404, "mfa_unavailable", "MFA is not enabled on this host.");
      mfaVerifiedIfEnrolled("adding another passkey");
      const body = await readJsonBody(request, 64 * 1024);
      let result;
      try {
        result = await passkeyService.verifyRegistration(user.id, body.response, passkeyContext(), body.name);
      } catch (error) {
        throw toMfaAdminError(error);
      }
      const headers: Record<string, string> = {};
      let assertion: { token: string; expiresAt: string } | undefined;
      if (!mfaAssertionValid) {
        assertion = mfaService.createAssertion(user.id);
        const maxAge = Math.max(0, Math.floor((Date.parse(assertion.expiresAt) - deps.now().getTime()) / 1000));
        headers["Set-Cookie"] = mfaCookie(assertion.token, maxAge);
      }
      appendMfaAudit("mfa.passkey.register", 200, {
        credentialId: result.passkey.id,
        name: result.passkey.name,
        verified: !mfaAssertionValid,
      });
      return jsonResponse(
        200,
        {
          ok: true,
          passkey: result.passkey,
          passkeys: result.passkeys,
          ...(assertion ? { verified: true, expiresAt: assertion.expiresAt } : {}),
        },
        headers,
      );
    }
    if (method === "POST" && subPath === "/mfa/passkeys/verify/options") {
      if (!mfaService || !passkeyService) throw new AdminApiError(404, "mfa_unavailable", "MFA is not enabled on this host.");
      const context = passkeyContext();
      let options;
      try {
        options = await passkeyService.authenticationOptions(user.id, context.rpID);
      } catch (error) {
        throw toMfaAdminError(error);
      }
      return jsonResponse(200, { options });
    }
    if (method === "POST" && subPath === "/mfa/passkeys/verify") {
      if (!mfaService || !passkeyService) throw new AdminApiError(404, "mfa_unavailable", "MFA is not enabled on this host.");
      const body = await readJsonBody(request, 64 * 1024);
      let result;
      try {
        result = await passkeyService.verifyAuthentication(user.id, body.response, passkeyContext());
      } catch (error) {
        throw toMfaAdminError(error);
      }
      const assertion = mfaService.createAssertion(user.id);
      const maxAge = Math.max(0, Math.floor((Date.parse(assertion.expiresAt) - deps.now().getTime()) / 1000));
      appendMfaAudit("mfa.verify", 200, { method: "passkey", credentialId: result.credentialId });
      return jsonResponse(
        200,
        {
          ok: true,
          verified: true,
          method: "passkey",
          passkey: { id: result.credentialId, name: result.name },
          expiresAt: assertion.expiresAt,
        },
        { "Set-Cookie": mfaCookie(assertion.token, maxAge) },
      );
    }
    const passkeyDeleteMatch = /^\/mfa\/passkeys\/([^/]+)$/.exec(subPath);
    if (method === "DELETE" && passkeyDeleteMatch) {
      if (!mfaService || !passkeyService) throw new AdminApiError(404, "mfa_unavailable", "MFA is not enabled on this host.");
      mfaVerifiedIfEnrolled("removing a passkey");
      let credentialId: string;
      try {
        credentialId = decodeURIComponent(passkeyDeleteMatch[1]!);
      } catch {
        throw new AdminApiError(400, "invalid_passkey", "The passkey identifier is invalid.");
      }
      const removed = passkeyService.remove(user.id, credentialId);
      if (!removed) throw new AdminApiError(404, "passkey_not_found", "That passkey was not found.");
      appendMfaAudit("mfa.passkey.remove", 200, { credentialId });
      return jsonResponse(200, { ok: true, removed: true, passkeys: passkeyService.list(user.id) });
    }

    // Global-admin MFA policy gates all non-MFA admin endpoints until step-up succeeds.
    if (
      mfaService &&
      mfaPolicy.requiredForGlobalAdmin &&
      user.globalAdmin &&
      !mfaAssertionValid &&
      !(subPath === "/mfa" || subPath.startsWith("/mfa/"))
    ) {
      throw new AdminApiError(
        403,
        "mfa_required",
        "Verify with multi-factor authentication to continue.",
        { ...mfaDetails(), verified: false },
      );
    }

    if (method === "GET" && subPath === "/overview") {
      const counts = await deps.store.getAdminCounts();
      let sizeBytes = 0;
      if (deps.databaseDriver !== "postgres" && deps.databasePath !== ":memory:" && !deps.databasePath.startsWith("file:")) {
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
        database: {
          path: deps.databasePath,
          sizeBytes,
          driver: deps.databaseDriver ?? "sqlite",
        },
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
      const existing = deps.resources.getLookupSource(id);
      if (existing) {
        input.config = restoreRedactedResourceConfig(input.config, existing.config);
      }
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
          {
            db: deps.database,
            ...(deps.ldapClientFactory ? { ldapClientFactory: deps.ldapClientFactory } : {}),
            ...(deps.resourceFetch ? { fetchImpl: deps.resourceFetch } : {}),
            ...(deps.oauth2 ? { oauth2Tokens: deps.oauth2 } : {}),
            now: () => deps.now().getTime(),
          },
        );
        const responseBody: AdminLookupTestResponse = { choices };
        return jsonResponse(200, responseBody);
      } catch (error) {
        throw new AdminApiError(502, "lookup_test_failed", error instanceof Error ? error.message : String(error));
      }
    }
    resourceMatch = /^\/lookups\/([^/]+)\/metadata$/.exec(subPath);
    if (resourceMatch && method === "POST") {
      requireGlobalPermission("data.manage");
      const id = decodeSegment(resourceMatch[1]!);
      const source = deps.resources.getLookupSource(id);
      if (!source) throw new AdminApiError(404, "lookup_source_not_found", "The lookup data source was not found.");
      if (!source.enabled) throw new AdminApiError(400, "lookup_source_disabled", "Enable the data source before discovering metadata.");
      if (source.type !== "http") {
        throw new AdminApiError(400, "invalid_lookup_type", "OData metadata discovery requires an HTTP lookup source.");
      }
      const serviceUrl = typeof source.config.url === "string" ? source.config.url.trim() : "";
      if (!serviceUrl) throw new AdminApiError(400, "invalid_config", "HTTP lookup source requires a URL.");
      try {
        const metadata = await discoverODataMetadata(
          {
            url: serviceUrl,
            allowPrivate: source.config.allowPrivate === true,
            ...(typeof source.config.timeoutMs === "number" ? { timeoutMs: source.config.timeoutMs } : {}),
            ...(source.config.headers !== undefined ? { headers: source.config.headers } : {}),
            ...(source.config.auth !== undefined ? { auth: source.config.auth } : {}),
            ...(source.config.odata !== undefined ? { odata: source.config.odata as ODataConfig } : {}),
          },
          {
            fetchImpl: deps.resourceFetch ?? fetch,
            now: () => deps.now().getTime(),
            ...(deps.oauth2 ? { oauth2Tokens: deps.oauth2 } : {}),
            ...(source.config.auth !== undefined
              ? { connectionKey: oauth2ConnectionKey("lookup", source.id, source.config.auth) }
              : {}),
          },
        );
        return jsonResponse(200, { metadata });
      } catch (error) {
        throw new AdminApiError(502, "odata_metadata_failed", error instanceof Error ? error.message : String(error));
      }
    }
    resourceMatch = /^\/lookups\/([^/]+)\/graphql-introspection$/.exec(subPath);
    if (resourceMatch && method === "POST") {
      requireGlobalPermission("data.manage");
      const id = decodeSegment(resourceMatch[1]!);
      const source = deps.resources.getLookupSource(id);
      if (!source) throw new AdminApiError(404, "lookup_source_not_found", "The lookup data source was not found.");
      if (!source.enabled) throw new AdminApiError(400, "lookup_source_disabled", "Enable the data source before introspecting the GraphQL schema.");
      if (source.type !== "http") {
        throw new AdminApiError(400, "invalid_lookup_type", "GraphQL introspection requires an HTTP lookup source.");
      }
      const serviceUrl = typeof source.config.url === "string" ? source.config.url.trim() : "";
      if (!serviceUrl) throw new AdminApiError(400, "invalid_config", "HTTP lookup source requires a URL.");
      try {
        const introspection = await discoverGraphQLIntrospection(
          {
            url: serviceUrl,
            allowPrivate: source.config.allowPrivate === true,
            ...(typeof source.config.timeoutMs === "number" ? { timeoutMs: source.config.timeoutMs } : {}),
            ...(source.config.headers !== undefined ? { headers: source.config.headers } : {}),
            ...(source.config.auth !== undefined ? { auth: source.config.auth } : {}),
          },
          {
            fetchImpl: deps.resourceFetch ?? fetch,
            now: () => deps.now().getTime(),
            ...(deps.oauth2 ? { oauth2Tokens: deps.oauth2 } : {}),
            ...(source.config.auth !== undefined
              ? { connectionKey: oauth2ConnectionKey("lookup", source.id, source.config.auth) }
              : {}),
          },
        );
        return jsonResponse(200, { introspection });
      } catch (error) {
        throw new AdminApiError(
          502,
          "graphql_introspection_failed",
          error instanceof Error ? error.message : String(error),
        );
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
      const existing = deps.resources.getActionConnector(id);
      if (existing) {
        input.config = restoreRedactedResourceConfig(input.config, existing.config);
      }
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
      const defaultType =
        connector.type === "email"
          ? "email"
          : connector.type === "submit"
            ? "integration"
            : connector.type === "ldap"
              ? "integration"
              : "webhook";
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
        ...(typeof rawAction.trigger === "string" &&
        ["submit", "payment.paid", "payment.failed", "payment.cancelled", "payment.refunded"].includes(rawAction.trigger)
          ? { trigger: rawAction.trigger as FormAction["trigger"] }
          : {}),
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
      const surveyWarnings = collectSurveyCapabilityWarnings(published.definition);
      const response: AdminPublishResponse = {
        published: {
          formId: published.formId,
          version: published.version,
          hash: published.hash,
          publishedAt: published.publishedAt,
        },
        form: await toFormListItem(current),
        ...(surveyWarnings.length > 0 ? { surveyWarnings } : {}),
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
      const input: {
        containerId?: string | null;
        themeId?: string | null;
        themePlaceholders?: Record<string, string>;
        captcha?: unknown;
      } = {};
      if (body.containerId === null) input.containerId = null;
      else if (typeof body.containerId === "string") input.containerId = body.containerId.trim() || null;
      if (body.themeId === null) input.themeId = null;
      else if (typeof body.themeId === "string") input.themeId = body.themeId.trim() || null;
      if (body.themePlaceholders && typeof body.themePlaceholders === "object" && !Array.isArray(body.themePlaceholders)) {
        input.themePlaceholders = body.themePlaceholders as Record<string, string>;
      }
      if (body.captcha === null) {
        input.captcha = { mode: "inherit" };
      } else if (body.captcha && typeof body.captcha === "object" && !Array.isArray(body.captcha)) {
        const captchaInput = body.captcha as Record<string, unknown>;
        if (captchaInput.mode === "on" && !deps.captcha?.available) {
          throw new AdminApiError(
            400,
            "captcha_unavailable",
            "CAPTCHA is not configured on this host. Configure captcha before requiring it for a service.",
          );
        }
        input.captcha = captchaInput;
      } else if (body.captcha !== undefined) {
        throw new AdminApiError(
          400,
          "invalid_captcha_settings",
          'CAPTCHA settings must be an object with mode "inherit", "on" or "off".',
        );
      }
      const settings: AdminFormAccessSettings = runAuth(() => deps.auth.setFormSettings(formId, input));
      return jsonResponse(200, { settings });
    }

    // ---- OAuth2 authorization-code connections ----

    const sanitizeAdminReturnTo = (value: unknown, fallback: string): string => {
      if (typeof value !== "string") return fallback;
      const trimmed = value.trim();
      if (
        !trimmed.startsWith("/admin") ||
        trimmed.startsWith("//") ||
        trimmed.includes("\\") ||
        /[\u0000-\u001f]/.test(trimmed)
      ) {
        return fallback;
      }
      return trimmed;
    };
    const redirectToAdmin = (returnTo: string, params: Record<string, string>): Response => {
      const safeReturnTo = sanitizeAdminReturnTo(returnTo, "/admin/connectors");
      const questionIndex = safeReturnTo.indexOf("?");
      const pathPart = questionIndex >= 0 ? safeReturnTo.slice(0, questionIndex) : safeReturnTo;
      const search = new URLSearchParams(questionIndex >= 0 ? safeReturnTo.slice(questionIndex + 1) : "");
      for (const [key, value] of Object.entries(params)) search.set(key, value);
      const query = search.toString();
      const location = `${deps.basePath}${pathPart}${query ? `?${query}` : ""}`;
      return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "no-store" } });
    };
    const oauth2Resource = (
      resourceTypeInput: unknown,
      resourceIdInput: unknown,
    ): {
      resourceType: "connector" | "lookup";
      resource: ActionConnectorRecord | LookupSourceRecord;
      auth: Record<string, unknown>;
      allowPrivate: boolean;
      defaultReturnTo: string;
    } => {
      if (resourceTypeInput !== "connector" && resourceTypeInput !== "lookup") {
        throw new AdminApiError(400, "invalid_resource_type", 'resourceType must be "connector" or "lookup".');
      }
      if (typeof resourceIdInput !== "string" || resourceIdInput.trim() === "") {
        throw new AdminApiError(400, "invalid_resource_id", "resourceId is required.");
      }
      const resourceType = resourceTypeInput;
      const resourceId = resourceIdInput.trim();
      const resource =
        resourceType === "connector" ? deps.resources.getActionConnector(resourceId) : deps.resources.getLookupSource(resourceId);
      if (!resource) {
        throw new AdminApiError(
          404,
          resourceType === "connector" ? "connector_not_found" : "lookup_source_not_found",
          resourceType === "connector"
            ? "The action connector was not found."
            : "The lookup data source was not found.",
        );
      }
      const rawAuth = resource.config.auth;
      if (!rawAuth || typeof rawAuth !== "object" || Array.isArray(rawAuth)) {
        throw new AdminApiError(
          400,
          "oauth2_not_configured",
          `Configure an oauth2 authorization_code auth profile on this ${resourceType} before connecting it.`,
        );
      }
      const auth = rawAuth as Record<string, unknown>;
      try {
        validateAuthProfileConfig(auth);
        if (normalizeAuthType(auth.type) !== "oauth2" || normalizeOAuth2GrantType(auth.grantType) !== "authorization_code") {
          throw new Error("grantType must be authorization_code.");
        }
      } catch (error) {
        throw new AdminApiError(
          400,
          "oauth2_not_configured",
          `Configure an oauth2 authorization_code auth profile on this ${resourceType} before connecting it: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      return {
        resourceType,
        resource,
        auth,
        allowPrivate: resource.config.allowPrivate === true,
        defaultReturnTo: resourceType === "lookup" ? "/admin/data-sources" : "/admin/connectors",
      };
    };
    const oauth2RedirectUri = (auth: Record<string, unknown>): string => {
      const configured = typeof auth.redirectUri === "string" && auth.redirectUri.trim() ? auth.redirectUri.trim() : undefined;
      return configured ?? `${mfaRequestOrigin()}${deps.basePath}/admin/api/oauth2/callback`;
    };

    if (method === "POST" && subPath === "/oauth2/authorize") {
      const body = await readJsonBody(request, 16 * 1024);
      if (body.resourceType !== "connector" && body.resourceType !== "lookup") {
        throw new AdminApiError(400, "invalid_resource_type", 'resourceType must be "connector" or "lookup".');
      }
      requireGlobalPermission(body.resourceType === "lookup" ? "data.manage" : "integrations.manage");
      const store = deps.oauth2 ?? null;
      if (!store) throw new AdminApiError(503, "oauth2_unavailable", "OAuth2 connection storage is not available on this host.");
      const info = oauth2Resource(body.resourceType, body.resourceId);
      const redirectUri = oauth2RedirectUri(info.auth);
      const state = crypto.randomBytes(24).toString("base64url");
      let authorization;
      try {
        authorization = buildOAuth2AuthorizationUrl({ config: info.auth, state, redirectUri });
      } catch (error) {
        throw new AdminApiError(400, "oauth2_config_invalid", error instanceof Error ? error.message : String(error));
      }
      const connectionKey = oauth2ConnectionKey(info.resourceType, info.resource.id, info.auth);
      if (!connectionKey) throw new AdminApiError(400, "oauth2_config_invalid", "Could not derive an OAuth2 connection key.");
      const returnTo = sanitizeAdminReturnTo(body.returnTo, info.defaultReturnTo);
      const ttlMs = 10 * 60 * 1000;
      store.saveAuthorizationRequest({
        state,
        connectionKey,
        resourceType: info.resourceType,
        resourceId: info.resource.id,
        userId: user.id,
        redirectUri,
        ...(authorization.codeVerifier ? { codeVerifier: authorization.codeVerifier } : {}),
        returnTo,
        ttlMs,
      });
      appendOAuth2Audit(
        "oauth2.authorize.start",
        200,
        { resourceType: info.resourceType, resourceId: info.resource.id, returnTo, pkce: Boolean(authorization.codeVerifier) },
        info.resource.id,
      );
      return jsonResponse(200, {
        authorizationUrl: authorization.url,
        state,
        redirectUri,
        expiresInSeconds: Math.floor(ttlMs / 1000),
      });
    }

    if (method === "GET" && subPath === "/oauth2/status") {
      if (!deps.auth.can(user, "forms.read")) {
        throw new AdminApiError(403, "forbidden", 'You need the "forms.read" permission to view OAuth2 connection status.');
      }
      const store = deps.oauth2 ?? null;
      if (!store) throw new AdminApiError(503, "oauth2_unavailable", "OAuth2 connection storage is not available on this host.");
      const info = oauth2Resource(url.searchParams.get("resourceType"), url.searchParams.get("resourceId"));
      const connectionKey = oauth2ConnectionKey(info.resourceType, info.resource.id, info.auth);
      if (!connectionKey) throw new AdminApiError(400, "oauth2_config_invalid", "Could not derive an OAuth2 connection key.");
      return jsonResponse(200, {
        configured: true,
        resourceType: info.resourceType,
        resourceId: info.resource.id,
        ...store.tokenSummary(connectionKey),
      });
    }

    if (method === "POST" && subPath === "/oauth2/disconnect") {
      const body = await readJsonBody(request, 16 * 1024);
      if (body.resourceType !== "connector" && body.resourceType !== "lookup") {
        throw new AdminApiError(400, "invalid_resource_type", 'resourceType must be "connector" or "lookup".');
      }
      requireGlobalPermission(body.resourceType === "lookup" ? "data.manage" : "integrations.manage");
      const store = deps.oauth2 ?? null;
      if (!store) throw new AdminApiError(503, "oauth2_unavailable", "OAuth2 connection storage is not available on this host.");
      const info = oauth2Resource(body.resourceType, body.resourceId);
      const connectionKey = oauth2ConnectionKey(info.resourceType, info.resource.id, info.auth);
      if (!connectionKey) throw new AdminApiError(400, "oauth2_config_invalid", "Could not derive an OAuth2 connection key.");
      const removed = store.deleteOAuth2Token(connectionKey);
      appendOAuth2Audit(
        "oauth2.connection.disconnect",
        200,
        { resourceType: info.resourceType, resourceId: info.resource.id, removed },
        info.resource.id,
      );
      return jsonResponse(200, { ok: true, removed });
    }

    if ((method === "GET" || method === "POST") && subPath === "/oauth2/callback") {
      const store = deps.oauth2 ?? null;
      if (!store) {
        return redirectToAdmin("/admin/connectors", {
          oauth2: "error",
          message: "OAuth2 connection storage is not available on this host.",
        });
      }
      let callbackParams: URLSearchParams;
      if (method === "POST") {
        const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
        if (contentType.includes("application/x-www-form-urlencoded")) {
          const rawBody = await request.text();
          if (rawBody.length > 64 * 1024) {
            throw new AdminApiError(413, "payload_too_large", "The OAuth2 callback body is too large.");
          }
          callbackParams = new URLSearchParams(rawBody);
        } else if (contentType.includes("application/json")) {
          const body = await readJsonBody(request, 64 * 1024);
          callbackParams = new URLSearchParams();
          for (const [key, value] of Object.entries(body)) {
            if (typeof value === "string") callbackParams.set(key, value);
          }
        } else {
          throw new AdminApiError(
            415,
            "unsupported_media_type",
            "OAuth2 form_post callbacks must use application/x-www-form-urlencoded.",
          );
        }
      } else {
        callbackParams = url.searchParams;
      }
      const state = callbackParams.get("state") ?? "";
      const record = state ? store.consumeAuthorizationRequest(state) : undefined;
      if (!record) {
        appendOAuth2Audit("oauth2.authorize.failed", 400, { reason: "invalid_state" }, "oauth2");
        return redirectToAdmin("/admin/connectors", {
          oauth2: "error",
          message: "The OAuth2 authorization request expired or is invalid. Start the connection again.",
        });
      }
      const returnTo = sanitizeAdminReturnTo(
        record.returnTo,
        record.resourceType === "lookup" ? "/admin/data-sources" : "/admin/connectors",
      );
      if (record.userId !== user.id) {
        appendOAuth2Audit(
          "oauth2.authorize.failed",
          400,
          { resourceType: record.resourceType, resourceId: record.resourceId, reason: "user_mismatch" },
          record.resourceId,
        );
        return redirectToAdmin(returnTo, {
          oauth2: "error",
          message: "The OAuth2 authorization request does not belong to the signed-in administrator.",
        });
      }
      const providerError = callbackParams.get("error");
      if (providerError) {
        const detail = callbackParams.get("error_description") || providerError;
        appendOAuth2Audit(
          "oauth2.authorize.denied",
          400,
          { resourceType: record.resourceType, resourceId: record.resourceId, error: providerError },
          record.resourceId,
        );
        return redirectToAdmin(returnTo, { oauth2: "error", message: detail.slice(0, 240) });
      }
      const code = callbackParams.get("code") ?? "";
      if (!code) {
        appendOAuth2Audit(
          "oauth2.authorize.failed",
          400,
          { resourceType: record.resourceType, resourceId: record.resourceId, reason: "missing_code" },
          record.resourceId,
        );
        return redirectToAdmin(returnTo, { oauth2: "error", message: "The OAuth2 authorization response did not include a code." });
      }
      let info;
      try {
        info = oauth2Resource(record.resourceType, record.resourceId);
      } catch (error) {
        const message = error instanceof Error ? error.message : "The OAuth2 resource is no longer available.";
        appendOAuth2Audit(
          "oauth2.authorize.failed",
          400,
          { resourceType: record.resourceType, resourceId: record.resourceId, reason: "resource_changed" },
          record.resourceId,
        );
        return redirectToAdmin(returnTo, { oauth2: "error", message });
      }
      const connectionKey = oauth2ConnectionKey(info.resourceType, info.resource.id, info.auth);
      if (!connectionKey || connectionKey !== record.connectionKey) {
        appendOAuth2Audit(
          "oauth2.authorize.failed",
          400,
          { resourceType: record.resourceType, resourceId: record.resourceId, reason: "config_changed" },
          record.resourceId,
        );
        return redirectToAdmin(returnTo, {
          oauth2: "error",
          message: "The OAuth2 configuration changed while authorizing. Start the connection again.",
        });
      }
      try {
        const token = await exchangeOAuth2AuthorizationCode(
          info.auth,
          {
            code,
            redirectUri: record.redirectUri,
            ...(record.codeVerifier ? { codeVerifier: record.codeVerifier } : {}),
          },
          {
            fetchImpl: deps.resourceFetch ?? fetch,
            timeoutMs: 10_000,
            allowPrivate: info.allowPrivate,
            assertSafeUrl: assertSafeHttpUrl,
            oauth2Tokens: store,
            connectionKey,
            now: () => deps.now().getTime(),
          },
        );
        appendOAuth2Audit(
          "oauth2.authorize.connected",
          200,
          {
            resourceType: info.resourceType,
            resourceId: info.resource.id,
            tokenType: token.tokenType,
            ...(token.expiresAt !== undefined ? { expiresAt: new Date(token.expiresAt).toISOString() } : {}),
            refreshTokenSet: Boolean(token.refreshToken),
          },
          info.resource.id,
        );
        return redirectToAdmin(returnTo, {
          oauth2: "connected",
          resourceType: info.resourceType,
          resourceId: info.resource.id,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "OAuth2 token exchange failed.";
        appendOAuth2Audit(
          "oauth2.authorize.failed",
          502,
          { resourceType: info.resourceType, resourceId: info.resource.id, message: message.slice(0, 240) },
          info.resource.id,
        );
        return redirectToAdmin(returnTo, { oauth2: "error", message: message.slice(0, 240) });
      }
    }

    // ---- Themes ----

    if (method === "GET" && subPath === "/themes") {
      requireGlobalPermission("access.manage");
      return jsonResponse(200, { themes: deps.auth.listThemes() });
    }
    if (method === "POST" && subPath === "/themes") {
      requireGlobalPermission("access.manage");
      const body = await readJsonBody(request, 256 * 1024);
      const theme = runAuth(() => deps.auth.upsertTheme(body));
      return jsonResponse(201, { theme });
    }
    match = /^\/themes\/([^/]+)$/.exec(subPath);
    if (match && method === "GET") {
      requireGlobalPermission("access.manage");
      const themeId = decodeSegment(match[1]!);
      const theme = deps.auth.listThemes().find((candidate) => candidate.id === themeId);
      if (!theme) throw new AdminApiError(404, "theme_not_found", "The theme was not found.");
      return jsonResponse(200, { theme });
    }
    if (match && method === "PATCH") {
      requireGlobalPermission("access.manage");
      const themeId = decodeSegment(match[1]!);
      const existing = deps.auth.listThemes().find((candidate) => candidate.id === themeId);
      if (!existing) throw new AdminApiError(404, "theme_not_found", "The theme was not found.");
      if (existing.builtIn) {
        throw new AdminApiError(400, "built_in_theme", "The default GDS theme cannot be edited. Clone it into a custom theme instead.");
      }
      const body = await readJsonBody(request, 256 * 1024);
      const theme = runAuth(() => deps.auth.upsertTheme({ ...body, id: themeId }));
      return jsonResponse(200, { theme });
    }
    if (match && method === "DELETE") {
      requireGlobalPermission("access.manage");
      const themeId = decodeSegment(match[1]!);
      runAuth(() => deps.auth.deleteTheme(themeId));
      return jsonResponse(200, { ok: true });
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

    match = /^\/submissions\/(?!export$)([^/]+)$/.exec(subPath);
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

    match = /^\/submissions\/([^/]+)\/(pdf|evidence|summary)$/.exec(subPath);
    if (match && method === "GET") {
      const submission = await deps.store.getSubmission(decodeSegment(match[1]!));
      if (!submission) throw new AdminApiError(404, "submission_not_found", "The requested submission was not found.");
      requirePermission("submissions.read", { formId: submission.formId });
      const kind = match[2]!;
      const published = await deps.store.getFormVersion(submission.formId, submission.formVersion);
      const generatedAt = deps.now().toISOString();
      const document = createConfirmationDocument(submission, published?.definition, { generatedAt });
      if (kind === "evidence") {
        deps.audit?.append(
          {
            actorId: user.id,
            ...(user.email ? { actorEmail: user.email } : {}),
            action: "submissions.evidence",
            method,
            path: url.pathname,
            target: submission.sessionId,
            status: 200,
            metadata: {
              formId: submission.formId,
              payloadHash: document.evidence.payloadHash,
              signatureCount: document.evidence.signatureFields.length,
            },
          },
          generatedAt,
        );
        return jsonResponse(200, { evidence: document.evidence });
      }
      if (kind === "summary") {
        const summary = buildSubmissionSummaryHtml({
          definition: published?.definition,
          formTitle: document.title,
          reference: submission.reference,
          submittedAt: submission.submittedAt,
          rows: document.rows,
          payloadHash: document.evidence.payloadHash,
          generatedAt,
        });
        deps.audit?.append(
          {
            actorId: user.id,
            ...(user.email ? { actorEmail: user.email } : {}),
            action: "submissions.summary",
            method,
            path: url.pathname,
            target: submission.sessionId,
            status: 200,
            metadata: {
              formId: submission.formId,
              filename: summary.filename,
              templateApplied: summary.templateApplied,
            },
          },
          generatedAt,
        );
        return new Response(summary.html, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Disposition": `inline; filename="${summary.filename}"`,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      const pdf = buildCrownPdfSummary({
        definition: published?.definition,
        formTitle: document.title,
        reference: submission.reference,
        submittedAt: submission.submittedAt,
        rows: document.rows,
        payloadHash: document.evidence.payloadHash,
        generatedAt,
      });
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "submissions.pdf",
          method,
          path: url.pathname,
          target: submission.sessionId,
          status: 200,
          metadata: {
            formId: submission.formId,
            filename: pdf.filename,
            pages: pdf.pageCount,
            templateApplied: pdf.templateApplied,
          },
        },
        generatedAt,
      );
      return new Response(pdf.bytes as unknown as BodyInit, {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${pdf.filename}"`,
          "Content-Length": String(pdf.bytes.byteLength),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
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

    match = /^\/sessions\/([^/]+)\/resume-link$/.exec(subPath);
    if (match && method === "POST") {
      if (!deps.resumeTokens) {
        throw new AdminApiError(503, "resume_unavailable", "Resume links are not configured for this host.");
      }
      const sessionId = decodeSegment(match[1]!);
      const session = await deps.store.getSession(sessionId);
      if (!session) throw new AdminApiError(404, "session_not_found", "The session was not found.");
      requirePermission("submissions.read", { formId: session.formId });
      if (session.status !== "draft") {
        throw new AdminApiError(409, "session_submitted", "Only draft sessions can be resumed.");
      }
      const body = await readJsonBody(request, 16 * 1024);
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
        throw new AdminApiError(400, "invalid_email", "Enter the applicant's email address to generate a resume link.");
      }
      const created = deps.resumeTokens.create({
        formId: session.formId,
        sessionId: session.id,
        email,
        now: deps.now(),
        ttlMs: deps.resumeTtlMs ?? 7 * 24 * 60 * 60 * 1000,
        createdBy: user.id,
        metadata: { source: "admin", staffAssisted: true },
      });
      const resumePath = `${deps.basePath}/resume/${created.token}`;
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "sessions.resume_link",
          method,
          path: url.pathname,
          target: session.id,
          status: 201,
          metadata: { formId: session.formId, email, staffAssisted: true },
        },
        deps.now().toISOString(),
      );
      return jsonResponse(201, {
        sessionId: session.id,
        formId: session.formId,
        email,
        resumeUrl: resumePath,
        expiresAt: created.record.expiresAt,
        attribution: user.id,
      });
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

    if (method === "POST" && subPath === "/maintenance/prune-uploads") {
      requireGlobalPermission("operations.manage");
      const removed = deps.pruneUploads ? await deps.pruneUploads() : 0;
      return jsonResponse(200, { removed });
    }

    if (method === "GET" && subPath === "/audit") {
      requireGlobalPermission("operations.read");
      if (!deps.audit) return jsonResponse(200, { items: [], total: 0 });
      const limit = parsePositiveInt(url.searchParams.get("limit"), 100, 1, 500);
      const action = url.searchParams.get("action")?.trim() || undefined;
      const actorId = url.searchParams.get("actorId")?.trim() || undefined;
      const since = url.searchParams.get("since")?.trim() || undefined;
      const items = deps.audit.list({
        limit,
        ...(action ? { action } : {}),
        ...(actorId ? { actorId } : {}),
        ...(since ? { since } : {}),
      });
      const response: AdminAuditListResponse = { items, total: deps.audit.count() };
      return jsonResponse(200, response);
    }

    // ---- Structured audit export (JSON/CSV) with global PII policy redaction ----
    if (method === "GET" && subPath === "/audit/export") {
      requireGlobalPermission("operations.read");
      const format = (url.searchParams.get("format") ?? "json").toLowerCase();
      if (format !== "json" && format !== "csv") {
        throw new AdminApiError(400, "invalid_format", 'format must be "json" or "csv".');
      }
      const from = normalizeReportBoundary(url.searchParams.get("from")?.trim() || undefined, false);
      const to = normalizeReportBoundary(url.searchParams.get("to")?.trim() || undefined, true);
      if (from && to && from > to) {
        throw new AdminApiError(400, "invalid_date_range", "from must be before or equal to to.");
      }
      const action = url.searchParams.get("action")?.trim() || undefined;
      const actorId = url.searchParams.get("actorId")?.trim() || undefined;
      const limit = parsePositiveInt(url.searchParams.get("limit"), 5_000, 1, 10_000);
      const redactParam = (url.searchParams.get("redact") ?? "true").trim().toLowerCase();
      const redact = !["false", "0", "no"].includes(redactParam);
      if (!redact && !deps.auth.can(user, "operations.manage")) {
        throw new AdminApiError(
          403,
          "pii_redaction_required",
          "Only users with global operations.manage can export audit entries with redaction bypassed.",
        );
      }
      const exportedAt = deps.now().toISOString();
      const rawEntries = deps.audit
        ? deps.audit.list({
            limit,
            ...(action ? { action } : {}),
            ...(actorId ? { actorId } : {}),
            ...(from ? { since: from } : {}),
            ...(to ? { until: to } : {}),
          })
        : [];
      const entries = rawEntries
        .slice()
        .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
      const globalPolicy = deps.piiPolicies?.getPolicy("*");
      const policies = new Set<string>();
      const reports: PiiRedactionReport[] = [];
      let rowsRedacted = 0;
      let outputEntries: HostAuditEntry[] = entries;
      if (globalPolicy && globalPolicy.redactExports) {
        policies.add(globalPolicy.formId);
        if (redact) {
          outputEntries = entries.map((entry) => {
            const outcome = applyPiiPolicyToValue(entry, globalPolicy);
            if (outcome.report.matches > 0) {
              rowsRedacted += 1;
              reports.push(outcome.report);
            }
            return outcome.value as HostAuditEntry;
          });
        }
      }
      const piiSummary: PiiExportSummary = mergePiiReports(reports, {
        policies,
        bypassed: !redact && policies.size > 0,
        rowsRedacted,
      });
      const filters = {
        ...(action ? { action } : {}),
        ...(actorId ? { actorId } : {}),
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        limit,
      };
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "audit.export",
          method,
          path: url.pathname,
          status: 200,
          metadata: { format, count: outputEntries.length, filters, pii: piiSummary },
        },
        exportedAt,
      );
      if (piiSummary.bypassed) {
        deps.audit?.append(
          {
            actorId: user.id,
            ...(user.email ? { actorEmail: user.email } : {}),
            action: "pii.redaction_bypassed",
            method,
            path: url.pathname,
            target: "audit-export",
            status: 200,
            metadata: { format, count: outputEntries.length, pii: piiSummary },
          },
          exportedAt,
        );
      }
      const stamp = exportedAt.replace(/[:.]/g, "-");
      const headers: Record<string, string> = {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-CrownForms-PII-Redacted": String(piiSummary.applied),
      };
      if (format === "json") {
        return new Response(
          JSON.stringify(
            { exportedAt, count: outputEntries.length, filters, pii: piiSummary, entries: outputEntries },
            null,
            2,
          ),
          {
            status: 200,
            headers: {
              ...headers,
              "Content-Type": "application/json; charset=utf-8",
              "Content-Disposition": `attachment; filename="audit-export-${stamp}.json"`,
            },
          },
        );
      }
      const escapeCsv = (value: unknown): string => {
        let text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
        if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
        return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
      };
      const columns = [
        "id",
        "at",
        "actorId",
        "actorEmail",
        "action",
        "method",
        "path",
        "target",
        "status",
        "metadata",
      ];
      const lines = [columns.join(",")];
      for (const entry of outputEntries) {
        lines.push(
          [
            entry.id,
            entry.at,
            entry.actorId,
            entry.actorEmail,
            entry.action,
            entry.method,
            entry.path,
            entry.target,
            entry.status,
            entry.metadata,
          ]
            .map(escapeCsv)
            .join(","),
        );
      }
      return new Response(`${lines.join("\r\n")}\r\n`, {
        status: 200,
        headers: {
          ...headers,
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="audit-export-${stamp}.csv"`,
        },
      });
    }

    // ---- PII redaction policies and privacy/audit policy reporting ----
    if (method === "GET" && subPath === "/pii/policies") {
      requireGlobalPermission("operations.read");
      return jsonResponse(200, { policies: deps.piiPolicies?.listPolicies() ?? [] });
    }
    const piiPolicyMatch = /^\/pii\/policies\/([^/]+)$/.exec(subPath);
    if (piiPolicyMatch) {
      requireGlobalPermission("operations.manage");
      if (!deps.piiPolicies) {
        throw new AdminApiError(503, "privacy_unavailable", "PII redaction policies are not enabled on this host.");
      }
      const formId = decodeSegment(piiPolicyMatch[1]!);
      if (method === "PUT" || method === "POST") {
        if (formId !== "*") {
          const current = await deps.store.getCurrentFormVersion(formId);
          if (!current) throw new AdminApiError(404, "form_not_found", "The form was not found.");
        }
        const body = await readJsonBody(request, 64 * 1024);
        let input;
        try {
          input = validatePiiPolicyInput(body);
        } catch (error) {
          throw new AdminApiError(
            400,
            "invalid_pii_policy",
            error instanceof Error ? error.message : "Invalid PII policy.",
          );
        }
        const now = deps.now().toISOString();
        const policy = deps.piiPolicies.savePolicy(formId, input, now, user.id);
        const strategies: Record<string, number> = {};
        const categories: string[] = [];
        for (const rule of policy.rules) {
          strategies[rule.strategy] = (strategies[rule.strategy] ?? 0) + 1;
          if (rule.category && !categories.includes(rule.category)) categories.push(rule.category);
        }
        deps.audit?.append(
          {
            actorId: user.id,
            ...(user.email ? { actorEmail: user.email } : {}),
            action: "pii.policy.update",
            method,
            path: url.pathname,
            target: formId,
            status: 200,
            metadata: {
              formId,
              ruleCount: policy.rules.length,
              fields: policy.rules.map((rule) => rule.field),
              strategies,
              categories,
              defaultStrategy: policy.defaultStrategy,
              redactExports: policy.redactExports,
              scanPatterns: policy.scanPatterns,
            },
          },
          now,
        );
        return jsonResponse(200, { policy });
      }
      if (method === "DELETE") {
        const deleted = deps.piiPolicies.deletePolicy(formId);
        if (!deleted) throw new AdminApiError(404, "pii_policy_not_found", "The PII policy was not found.");
        deps.audit?.append(
          {
            actorId: user.id,
            ...(user.email ? { actorEmail: user.email } : {}),
            action: "pii.policy.delete",
            method,
            path: url.pathname,
            target: formId,
            status: 200,
            metadata: { formId },
          },
          deps.now().toISOString(),
        );
        return jsonResponse(200, { ok: true });
      }
    }
    if (method === "GET" && subPath === "/pii/report") {
      requireGlobalPermission("operations.read");
      const formIdParam = url.searchParams.get("formId")?.trim() || undefined;
      const days = parsePositiveInt(url.searchParams.get("days"), 30, 1, 366);
      const fromBoundary = normalizeReportBoundary(url.searchParams.get("from")?.trim() || undefined, false);
      const toBoundary = normalizeReportBoundary(url.searchParams.get("to")?.trim() || undefined, true);
      if (fromBoundary && toBoundary && fromBoundary > toBoundary) {
        throw new AdminApiError(400, "invalid_date_range", "from must be before or equal to to.");
      }
      const nowDate = deps.now();
      const endDate = toBoundary ? new Date(toBoundary) : nowDate;
      const startDate = fromBoundary
        ? new Date(fromBoundary)
        : new Date(Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate() - (days - 1)));
      const effectiveFrom = fromBoundary ?? startDate.toISOString();
      const effectiveTo = toBoundary ?? nowDate.toISOString();
      const allPolicies: PiiPolicy[] = deps.piiPolicies?.listPolicies() ?? [];
      const globalPolicy = allPolicies.find((policy) => policy.formId === "*");
      const countStrategies = (rules: PiiPolicy["rules"]): Record<string, number> => {
        const counts: Record<string, number> = {};
        for (const rule of rules) counts[rule.strategy] = (counts[rule.strategy] ?? 0) + 1;
        return counts;
      };
      const countCategories = (rules: PiiPolicy["rules"]): Record<string, number> => {
        const counts: Record<string, number> = {};
        for (const rule of rules) {
          const key = rule.category ?? "uncategorised";
          counts[key] = (counts[key] ?? 0) + 1;
        }
        return counts;
      };
      const currentForms = await deps.store.listCurrentFormVersions();
      const formTitles = new Map(currentForms.map((published) => [published.formId, published.definition.title ?? published.definition.name]));
      const forms = currentForms
        .filter((published) => !formIdParam || published.formId === formIdParam)
        .map((published) => {
          const specific = allPolicies.find((policy) => policy.formId === published.formId);
          const effective = specific ?? globalPolicy;
          return {
            formId: published.formId,
            formTitle: published.definition.title ?? published.definition.name ?? published.formId,
            policyFormId: effective?.formId ?? null,
            specificPolicy: Boolean(specific),
            ruleCount: effective?.rules.length ?? 0,
            fields: effective?.rules.map((rule) => rule.field) ?? [],
            strategies: countStrategies(effective?.rules ?? []),
            categories: Object.keys(countCategories(effective?.rules ?? [])),
            defaultStrategy: effective?.defaultStrategy ?? "off",
            redactExports: effective?.redactExports ?? false,
            scanPatterns: effective?.scanPatterns ?? [],
          };
        })
        .sort((a, b) => a.formTitle.localeCompare(b.formTitle) || a.formId.localeCompare(b.formId));
      const submissions = await deps.store.listSubmissions({
        ...(formIdParam ? { formId: formIdParam } : {}),
        limit: 1_000_000,
        offset: 0,
      });
      const submissionsInScope = submissions.items.filter(
        (submission) => submission.submittedAt >= effectiveFrom && submission.submittedAt <= effectiveTo,
      ).length;
      const auditEntries = deps.audit
        ? deps.audit.list({ limit: 10_000, since: effectiveFrom, until: effectiveTo })
        : [];
      const totalAuditEvents = deps.audit ? deps.audit.count({ since: effectiveFrom, until: effectiveTo }) : 0;
      const redactActorEmail = (email: string | undefined): string | undefined => {
        if (!email || !globalPolicy) return email;
        const outcome = applyPiiPolicyToValue({ actorEmail: email }, globalPolicy);
        const value = (outcome.value as { actorEmail?: unknown }).actorEmail;
        return typeof value === "string" ? value : email;
      };
      const exportActions = new Set(["submissions.export", "exports.run", "audit.export"]);
      const redactedFieldCounts = new Map<string, number>();
      const exportByAction: Record<string, number> = {};
      const exportByFormat: Record<string, number> = {};
      const exportRecent: Array<Record<string, unknown>> = [];
      let exportTotal = 0;
      let exportRedacted = 0;
      let exportUnredacted = 0;
      let exportFailed = 0;
      let lastExportAt: string | null = null;
      let lastExportedBy: string | null = null;
      for (const entry of auditEntries) {
        if (!exportActions.has(entry.action)) continue;
        const metadata = entry.metadata ?? {};
        const piiRecord =
          metadata.pii && typeof metadata.pii === "object" && !Array.isArray(metadata.pii)
            ? (metadata.pii as Record<string, unknown>)
            : undefined;
        const failed = (entry.status ?? 200) >= 400 || metadata.status === "failed";
        const redacted = !failed && (piiRecord?.applied === true || metadata.piiRedacted === true);
        exportTotal += 1;
        exportByAction[entry.action] = (exportByAction[entry.action] ?? 0) + 1;
        if (failed) exportFailed += 1;
        else if (redacted) exportRedacted += 1;
        else exportUnredacted += 1;
        const format =
          typeof metadata.format === "string"
            ? metadata.format
            : typeof metadata.exportFormat === "string"
              ? metadata.exportFormat
              : undefined;
        if (format) exportByFormat[format] = (exportByFormat[format] ?? 0) + 1;
        const count =
          typeof metadata.count === "number"
            ? metadata.count
            : typeof metadata.rowCount === "number"
              ? metadata.rowCount
              : undefined;
        const filename = typeof metadata.filename === "string" ? metadata.filename : undefined;
        const fields = Array.isArray(piiRecord?.fields)
          ? (piiRecord.fields as unknown[]).filter((field): field is string => typeof field === "string")
          : Array.isArray(metadata.piiRedactedFields)
            ? (metadata.piiRedactedFields as unknown[]).filter((field): field is string => typeof field === "string")
            : [];
        for (const field of fields) redactedFieldCounts.set(field, (redactedFieldCounts.get(field) ?? 0) + 1);
        if (!failed && (lastExportAt === null || entry.at > lastExportAt)) {
          lastExportAt = entry.at;
          lastExportedBy = entry.actorId ?? redactActorEmail(entry.actorEmail) ?? null;
        }
        if (exportRecent.length < 20) {
          exportRecent.push({
            id: entry.id,
            at: entry.at,
            action: entry.action,
            ...(entry.actorId ? { actorId: entry.actorId } : {}),
            ...(entry.actorEmail ? { actorEmail: redactActorEmail(entry.actorEmail) } : {}),
            ...(entry.target ? { target: entry.target } : {}),
            ...(entry.status !== undefined ? { status: entry.status } : {}),
            ...(format ? { format } : {}),
            redacted,
            ...(count !== undefined ? { count } : {}),
            ...(filename ? { filename } : {}),
            ...(fields.length > 0 ? { fields } : {}),
          });
        }
      }
      const actionCounts = new Map<string, number>();
      const actorCounts = new Map<string, number>();
      for (const entry of auditEntries) {
        actionCounts.set(entry.action, (actionCounts.get(entry.action) ?? 0) + 1);
        const actor = entry.actorId ?? redactActorEmail(entry.actorEmail) ?? "system";
        actorCounts.set(actor, (actorCounts.get(actor) ?? 0) + 1);
      }
      const policySummaries = allPolicies.map((policy) => ({
        formId: policy.formId,
        ruleCount: policy.rules.length,
        fields: policy.rules.map((rule) => rule.field),
        strategies: countStrategies(policy.rules),
        categories: countCategories(policy.rules),
        defaultStrategy: policy.defaultStrategy,
        redactExports: policy.redactExports,
        scanPatterns: policy.scanPatterns,
        updatedAt: policy.updatedAt,
        ...(policy.updatedBy ? { updatedBy: policy.updatedBy } : {}),
      }));
      const allRules = allPolicies.flatMap((policy) => policy.rules);
      const overallStrategies = countStrategies(allRules);
      const overallCategories = countCategories(allRules);
      const scanPatterns = [...new Set(allPolicies.flatMap((policy) => policy.scanPatterns))].sort();
      const report = {
        generatedAt: nowDate.toISOString(),
        filters: {
          ...(formIdParam ? { formId: formIdParam } : {}),
          days,
          from: effectiveFrom,
          to: effectiveTo,
        },
        forms,
        policies: policySummaries,
        summary: {
          policies: allPolicies.length,
          globalPolicy: Boolean(globalPolicy),
          formsWithPolicy: forms.filter((form) => form.policyFormId !== null).length,
          formsWithoutPolicy: forms.filter((form) => form.policyFormId === null).length,
          formsWithSpecificPolicy: forms.filter((form) => form.specificPolicy).length,
          rules: allRules.length,
          byStrategy: overallStrategies,
          byCategory: overallCategories,
          scanPatterns,
          submissionsInScope,
        },
        exports: {
          total: exportTotal,
          redacted: exportRedacted,
          unredacted: exportUnredacted,
          failed: exportFailed,
          byAction: exportByAction,
          byFormat: exportByFormat,
          lastExportAt,
          lastExportedBy,
          redactedFields: [...redactedFieldCounts.entries()]
            .map(([field, count]) => ({ field, count }))
            .sort((a, b) => b.count - a.count || a.field.localeCompare(b.field)),
          recent: exportRecent,
        },
        auditUsage: {
          totalEvents: totalAuditEvents,
          byAction: [...actionCounts.entries()]
            .map(([action, count]) => ({ action, count }))
            .sort((a, b) => b.count - a.count || a.action.localeCompare(b.action)),
          topActors: [...actorCounts.entries()]
            .map(([actor, count]) => ({ actor, count }))
            .sort((a, b) => b.count - a.count || a.actor.localeCompare(b.actor))
            .slice(0, 10),
          recent: auditEntries.slice(0, 20).map((entry) => ({
            id: entry.id,
            at: entry.at,
            action: entry.action,
            actor: entry.actorId ?? redactActorEmail(entry.actorEmail) ?? "system",
            ...(entry.target ? { target: entry.target } : {}),
            ...(entry.status !== undefined ? { status: entry.status } : {}),
          })),
        },
        formsTitles: Object.fromEntries(formTitles),
      };
      return jsonResponse(200, report);
    }

    // ---- Designer draft checkpoints (per-user unpublished flow/form recovery) ----
    let designerDraftMatch = /^\/designer\/drafts\/([^/]+)$/.exec(subPath);
    if (designerDraftMatch) {
      const draftStore = deps.designerDrafts;
      if (!draftStore) return jsonResponse(200, { draft: null });
      const rawKey = decodeSegment(designerDraftMatch[1]!);
      let draftKey: string;
      try {
        draftKey = normalizeDesignerDraftKey(rawKey);
      } catch (error) {
        throw new AdminApiError(400, "invalid_draft_key", error instanceof Error ? error.message : "Invalid draft key.");
      }
      const draftFormMatch = /^form:([^:]+):/.exec(draftKey);
      const draftFormId = draftFormMatch?.[1];
      const requireDraftWrite = (): void => {
        if (draftFormId) requirePermission("forms.write", { formId: draftFormId });
        else requireGlobalPermission("forms.write");
      };
      if (method === "GET") {
        requireDraftWrite();
        return jsonResponse(200, { draft: draftStore.getDraft(user.id, draftKey) ?? null });
      }
      if (method === "PUT" || method === "POST") {
        requireDraftWrite();
        const body = await readJsonBody(request, 2 * 1024 * 1024);
        let draft;
        try {
          draft = draftStore.saveDraft(user.id, draftKey, { tree: body.tree, flow: body.flow }, deps.now().toISOString());
        } catch (error) {
          throw new AdminApiError(400, "invalid_designer_draft", error instanceof Error ? error.message : "Invalid designer draft.");
        }
        return jsonResponse(200, { draft });
      }
      if (method === "DELETE") {
        requireDraftWrite();
        const deleted = draftStore.deleteDraft(user.id, draftKey);
        return jsonResponse(200, { ok: true, deleted });
      }
      throw new AdminApiError(405, "method_not_allowed", "Method not allowed.");
    }
    // ---- Payments administration: list intents and refunds ----
    if (method === "GET" && subPath === "/payments") {
      requireGlobalPermission("operations.read");
      if (!deps.paymentStore) return jsonResponse(200, { items: [], total: 0 });
      const limit = parsePositiveInt(url.searchParams.get("limit"), 50, 1, 200);
      const provider = url.searchParams.get("provider")?.trim() || undefined;
      const status = url.searchParams.get("status")?.trim() || undefined;
      const reference = url.searchParams.get("reference")?.trim() || undefined;
      const result = deps.paymentStore.listIntents({
        limit,
        ...(provider ? { provider } : {}),
        ...(status ? { status } : {}),
        ...(reference ? { reference } : {}),
      });
      return jsonResponse(200, { items: result.items, total: result.total });
    }
    match = /^\/payments\/([^/]+)\/refund$/.exec(subPath);
    if (match && method === "POST") {
      requireGlobalPermission("operations.manage");
      if (!deps.refundPayment || !deps.paymentStore) {
        throw new AdminApiError(503, "payments_unavailable", "Payments are not enabled on this host.");
      }
      const intentId = decodeSegment(match[1]!);
      const intent = deps.paymentStore.getIntent(intentId);
      if (!intent) throw new AdminApiError(404, "payment_not_found", "The payment intent was not found.");
      const body = await readJsonBody(request, 16 * 1024);
      let amount: number | undefined;
      if (body.amount !== undefined && body.amount !== null) {
        amount = Number(body.amount);
        if (!Number.isInteger(amount) || amount < 1 || amount > intent.amount) {
          throw new AdminApiError(400, "invalid_amount", "amount must be a positive integer no greater than the original payment.");
        }
      }
      let refund: { refundId: string; status: "refunded" | "pending" };
      try {
        refund = await deps.refundPayment(intentId, amount);
      } catch (error) {
        throw new AdminApiError(
          502,
          "payment_provider_error",
          error instanceof Error ? error.message : "The payment provider rejected the refund.",
        );
      }
      const updated = deps.paymentStore.getIntent(intentId);
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "payments.refund",
          method,
          path: url.pathname,
          target: intentId,
          status: 200,
          metadata: { amount: amount ?? intent.amount, refundId: refund.refundId, status: refund.status },
        },
        deps.now().toISOString(),
      );
      return jsonResponse(200, { refund, intent: updated });
    }

    // ---- Aggregate analytics dashboard ----
    if (method === "GET" && subPath === "/analytics") {
      const days = parsePositiveInt(url.searchParams.get("days"), 30, 1, 366);
      const formIdParam = url.searchParams.get("formId")?.trim() || undefined;
      const fromRaw = url.searchParams.get("from")?.trim() || undefined;
      const toRaw = url.searchParams.get("to")?.trim() || undefined;
      const normalizeBoundary = (value: string | undefined, end: boolean): string | undefined => {
        if (!value) return undefined;
        if (Number.isNaN(Date.parse(value))) {
          throw new AdminApiError(400, "invalid_date", "from and to must be ISO dates or timestamps.");
        }
        return /^\d{4}-\d{2}-\d{2}$/.test(value)
          ? `${value}T${end ? "23:59:59.999Z" : "00:00:00.000Z"}`
          : value;
      };
      const fromBoundary = normalizeBoundary(fromRaw, false);
      const toBoundary = normalizeBoundary(toRaw, true);
      if (fromBoundary && toBoundary && fromBoundary > toBoundary) {
        throw new AdminApiError(400, "invalid_date_range", "from must be before or equal to to.");
      }
      const nowDate = deps.now();
      const endDate = toBoundary ? new Date(toBoundary) : nowDate;
      const startDate = fromBoundary
        ? new Date(fromBoundary)
        : new Date(Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate() - (days - 1)));
      const effectiveFrom = fromBoundary ?? startDate.toISOString();
      const effectiveTo = toBoundary ?? nowDate.toISOString();
      const spanDays =
        Math.floor(
          (Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate()) -
            Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate())) /
            86_400_000,
        ) + 1;
      if (spanDays > 366) {
        throw new AdminApiError(400, "invalid_date_range", "Analytics date ranges cannot exceed 366 days.");
      }
      const canReadAll = deps.auth.can(user, "submissions.read");
      const current = await deps.store.listCurrentFormVersions();
      const formTitles = new Map(current.map((published) => [published.formId, published.definition.title ?? published.definition.name]));
      let allowedFormFilter: Set<string> | null = null;
      if (!canReadAll) {
        allowedFormFilter = new Set(
          current
            .filter((published) => deps.auth.can(user, "submissions.read", { formId: published.formId }))
            .map((published) => published.formId),
        );
        if (formIdParam && !allowedFormFilter.has(formIdParam)) {
          throw new AdminApiError(
            403,
            "forbidden",
            `You need the "submissions.read" permission for form "${formIdParam}" to do that.`,
          );
        }
      }
      const allSubmissions = await deps.store.listSubmissions({
        ...(formIdParam ? { formId: formIdParam } : {}),
        limit: 1_000_000,
        offset: 0,
      });
      const filtered = allSubmissions.items.filter((submission) => {
        if (allowedFormFilter && !allowedFormFilter.has(submission.formId)) return false;
        if (submission.submittedAt < effectiveFrom || submission.submittedAt > effectiveTo) return false;
        return true;
      });
      const byDayMap = new Map<string, number>();
      for (let index = 0; index < spanDays; index += 1) {
        const day = new Date(
          Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate() + index),
        );
        byDayMap.set(day.toISOString().slice(0, 10), 0);
      }
      const byFormMap = new Map<string, number>();
      for (const submission of filtered) {
        const key = submission.submittedAt.slice(0, 10);
        if (byDayMap.has(key)) byDayMap.set(key, (byDayMap.get(key) ?? 0) + 1);
        byFormMap.set(submission.formId, (byFormMap.get(submission.formId) ?? 0) + 1);
      }
      // Merge daily retention rollups for submissions pruned from raw storage.
      const rollupRows = (deps.analyticsRollups?.list({
        fromDay: effectiveFrom.slice(0, 10),
        toDay: effectiveTo.slice(0, 10),
        ...(formIdParam ? { formId: formIdParam } : {}),
      }) ?? []).filter((row) => !allowedFormFilter || allowedFormFilter.has(row.formId));
      let rollupSubmissions = 0;
      const rollupDays = new Set<string>();
      for (const row of rollupRows) {
        if (!byDayMap.has(row.day)) continue;
        byDayMap.set(row.day, (byDayMap.get(row.day) ?? 0) + row.submissions);
        byFormMap.set(row.formId, (byFormMap.get(row.formId) ?? 0) + row.submissions);
        rollupSubmissions += row.submissions;
        rollupDays.add(row.day);
      }
      const submissionsByForm = [...byFormMap.entries()]
        .map(([formId, count]) => ({ formId, formTitle: formTitles.get(formId) ?? formId, count }))
        .sort((a, b) => b.count - a.count || a.formId.localeCompare(b.formId));
      const emptyCaseSummary: CaseAnalyticsSummary = {
        totalCases: 0,
        openCases: 0,
        unassignedCases: 0,
        byStatus: {},
        byPriority: { low: 0, normal: 0, high: 0, urgent: 0 },
        sla: {
          withSla: 0,
          active: 0,
          overdue: 0,
          dueSoon: 0,
          openWithoutSla: 0,
          completedOnTime: 0,
          breached: 0,
          metRate: null,
        },
        tasks: { total: 0, open: 0, inProgress: 0, done: 0, cancelled: 0, overdue: 0 },
        queues: [],
        assignees: [],
      };
      const caseSummary: CaseAnalyticsSummary =
        deps.cases?.analyticsSummary(
          {
            ...(formIdParam ? { formId: formIdParam } : {}),
            from: effectiveFrom,
            to: effectiveTo,
          },
          nowDate.toISOString(),
        ) ?? emptyCaseSummary;
      const casesByStatus: Record<string, number> = {};
      for (const status of CASE_STATUSES) casesByStatus[status] = Number(caseSummary.byStatus[status] ?? 0);
      const surveyReports: SurveyResultsReport[] = [];
      {
        const currentById = new Map(current.map((published) => [published.formId, published]));
        const definitionCache = new Map<string, FormDefinition | undefined>();
        const groups = new Map<string, { definition: FormDefinition; responses: SurveyResponseRecord[] }>();
        for (const submission of filtered) {
          const cacheKey = `${submission.formId}::${submission.formVersion}`;
          let definition: FormDefinition | undefined;
          if (definitionCache.has(cacheKey)) {
            definition = definitionCache.get(cacheKey);
          } else {
            const currentVersion = currentById.get(submission.formId);
            if (currentVersion && currentVersion.version === submission.formVersion) {
              definition = currentVersion.definition;
            } else {
              const versioned = await deps.store.getFormVersion(submission.formId, submission.formVersion);
              definition = versioned?.definition ?? currentVersion?.definition;
            }
            definitionCache.set(cacheKey, definition);
          }
          if (!definition) continue;
          const existing = groups.get(submission.formId);
          const group = existing ?? { definition, responses: [] };
          group.responses.push({
            id: submission.sessionId,
            reference: submission.reference,
            submittedAt: submission.submittedAt,
            values: submission.payload?.values ?? {},
          });
          if (!existing) groups.set(submission.formId, group);
        }
        for (const [reportFormId, group] of groups) {
          const hasSurveyConfig = Object.keys(getSurveyCapabilityConfig(group.definition)).length > 0;
          if (!formIdParam && !hasSurveyConfig && surveyReports.length >= 20) continue;
          surveyReports.push(
            summariseSurveyResults(reportFormId === group.definition.id ? group.definition : { ...group.definition, id: reportFormId }, group.responses, {
              generatedAt: nowDate.toISOString(),
            }),
          );
        }
        surveyReports.sort((a, b) => a.formTitle.localeCompare(b.formTitle) || a.formId.localeCompare(b.formId));
      }
      const analytics: Record<string, unknown> = {
        generatedAt: nowDate.toISOString(),
        filters: {
          days,
          ...(formIdParam ? { formId: formIdParam } : {}),
          from: effectiveFrom,
          to: effectiveTo,
        },
        totals: {
          submissions: filtered.length + rollupSubmissions,
          rolledUpSubmissions: rollupSubmissions,
          forms: submissionsByForm.length,
          cases: caseSummary.totalCases,
          openCases: caseSummary.openCases,
          unassignedCases: caseSummary.unassignedCases,
          slaOverdueCases: caseSummary.sla.overdue,
          openTasks: caseSummary.tasks.open + caseSummary.tasks.inProgress,
          overdueTasks: caseSummary.tasks.overdue,
        },
        submissionsByDay: [...byDayMap.entries()].map(([date, count]) => ({ date, count })),
        submissionsByForm,
        rollups: { submissions: rollupSubmissions, days: [...rollupDays].sort() },
        cases: {
          byStatus: casesByStatus,
          byPriority: caseSummary.byPriority,
          open: caseSummary.openCases,
          unassigned: caseSummary.unassignedCases,
          sla: caseSummary.sla,
          queues: caseSummary.queues,
          assignees: caseSummary.assignees,
        },
        tasks: caseSummary.tasks,
        survey: {
          forms: surveyReports,
          crossForm: summariseCrossFormSurveyBenchmarks(surveyReports, { generatedAt: nowDate.toISOString() }),
        },
      };
      if (deps.auth.can(user, "operations.read")) {
        const counts = await deps.store.getAdminCounts();
        analytics.outbox = {
          pending: counts.outboxPending,
          processing: counts.outboxProcessing,
          delivered: counts.outboxDelivered,
          failed: counts.outboxFailed,
        };
        analytics.auditEventsTotal = deps.audit?.count() ?? 0;
      }
      return jsonResponse(200, analytics);
    }

    if (method === "GET" && subPath === "/analytics/survey/export") {
      const exportDays = parsePositiveInt(url.searchParams.get("days"), 30, 1, 366);
      const exportFormId = url.searchParams.get("formId")?.trim() || undefined;
      const exportFromRaw = url.searchParams.get("from")?.trim() || undefined;
      const exportToRaw = url.searchParams.get("to")?.trim() || undefined;
      const exportBoundary = (value: string | undefined, end: boolean): string | undefined => {
        if (!value) return undefined;
        if (Number.isNaN(Date.parse(value))) {
          throw new AdminApiError(400, "invalid_date", "from and to must be ISO dates or timestamps.");
        }
        return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T${end ? "23:59:59.999Z" : "00:00:00.000Z"}` : value;
      };
      const exportFrom = exportBoundary(exportFromRaw, false);
      const exportTo = exportBoundary(exportToRaw, true);
      if (exportFrom && exportTo && exportFrom > exportTo) {
        throw new AdminApiError(400, "invalid_date_range", "from must be before or equal to to.");
      }
      const exportNow = deps.now();
      const exportEnd = exportTo ? new Date(exportTo) : exportNow;
      const exportStart = exportFrom
        ? new Date(exportFrom)
        : new Date(Date.UTC(exportEnd.getUTCFullYear(), exportEnd.getUTCMonth(), exportEnd.getUTCDate() - (exportDays - 1)));
      const exportEffectiveFrom = exportFrom ?? exportStart.toISOString();
      const exportEffectiveTo = exportTo ?? exportNow.toISOString();
      const exportSpan =
        Math.floor(
          (Date.UTC(exportEnd.getUTCFullYear(), exportEnd.getUTCMonth(), exportEnd.getUTCDate()) -
            Date.UTC(exportStart.getUTCFullYear(), exportStart.getUTCMonth(), exportStart.getUTCDate())) /
            86_400_000,
        ) + 1;
      if (exportSpan > 366) {
        throw new AdminApiError(400, "invalid_date_range", "Survey export date ranges cannot exceed 366 days.");
      }
      const format = (url.searchParams.get("format")?.trim().toLowerCase() || "json") as "json" | "csv";
      if (format !== "json" && format !== "csv") {
        throw new AdminApiError(400, "invalid_format", "format must be json or csv.");
      }
      const canExportAll = deps.auth.can(user, "submissions.read");
      const currentForExport = await deps.store.listCurrentFormVersions();
      let allowedExportForms: Set<string> | null = null;
      if (!canExportAll) {
        allowedExportForms = new Set(
          currentForExport
            .filter((published) => deps.auth.can(user, "submissions.read", { formId: published.formId }))
            .map((published) => published.formId),
        );
        if (exportFormId && !allowedExportForms.has(exportFormId)) {
          throw new AdminApiError(
            403,
            "forbidden",
            `You need the "submissions.read" permission for form "${exportFormId}" to do that.`,
          );
        }
      }
      const exportSubmissions = await deps.store.listSubmissions({
        ...(exportFormId ? { formId: exportFormId } : {}),
        limit: 1_000_000,
        offset: 0,
      });
      const exportFiltered = exportSubmissions.items.filter((submission) => {
        if (allowedExportForms && !allowedExportForms.has(submission.formId)) return false;
        if (exportFormId && submission.formId !== exportFormId) return false;
        return submission.submittedAt >= exportEffectiveFrom && submission.submittedAt <= exportEffectiveTo;
      });
      const currentForExportById = new Map(currentForExport.map((published) => [published.formId, published]));
      const exportDefinitionCache = new Map<string, FormDefinition | undefined>();
      const exportGroups = new Map<string, { definition: FormDefinition; responses: SurveyResponseRecord[] }>();
      const loadExportDefinition = async (formId: string, formVersion: string): Promise<FormDefinition | undefined> => {
        const cacheKey = `${formId}::${formVersion}`;
        if (exportDefinitionCache.has(cacheKey)) return exportDefinitionCache.get(cacheKey);
        const currentVersion = currentForExportById.get(formId);
        let definition: FormDefinition | undefined;
        if (currentVersion && currentVersion.version === formVersion) definition = currentVersion.definition;
        else {
          const versioned = await deps.store.getFormVersion(formId, formVersion);
          definition = versioned?.definition ?? currentVersion?.definition;
        }
        exportDefinitionCache.set(cacheKey, definition);
        return definition;
      };
      for (const submission of exportFiltered) {
        const definition = await loadExportDefinition(submission.formId, submission.formVersion);
        if (!definition) continue;
        const hasSurveyConfig = Object.keys(getSurveyCapabilityConfig(definition)).length > 0;
        if (!exportFormId && !hasSurveyConfig) continue;
        const existing = exportGroups.get(submission.formId);
        const group = existing ?? { definition, responses: [] };
        group.responses.push({
          id: submission.sessionId,
          reference: submission.reference,
          submittedAt: submission.submittedAt,
          values: submission.payload?.values ?? {},
        });
        if (!existing) exportGroups.set(submission.formId, group);
      }
      const generatedAt = exportNow.toISOString();
      const exportReports: SurveyResultsReport[] = [];
      for (const [reportFormId, group] of exportGroups) {
        exportReports.push(
          summariseSurveyResults(
            reportFormId === group.definition.id ? group.definition : { ...group.definition, id: reportFormId },
            group.responses,
            { generatedAt },
          ),
        );
      }
      exportReports.sort((a, b) => a.formTitle.localeCompare(b.formTitle) || a.formId.localeCompare(b.formId));
      const crossForm = summariseCrossFormSurveyBenchmarks(exportReports, { generatedAt });
      const stamp = generatedAt.slice(0, 10);
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "analytics.survey.export",
          method,
          path: url.pathname,
          target: exportFormId ?? "*",
          status: 200,
          metadata: {
            format,
            days: exportDays,
            ...(exportFormId ? { formId: exportFormId } : {}),
            from: exportEffectiveFrom,
            to: exportEffectiveTo,
            forms: exportReports.length,
            responses: exportReports.reduce((sum, report) => sum + report.responses, 0),
            crossFormBenchmarks: crossForm.benchmarks.length,
          },
        },
        generatedAt,
      );
      if (format === "csv") {
        return new Response(buildSurveyResultsCsv(exportReports, crossForm), {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="survey-report-${stamp}.csv"`,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      const exportPayload = buildSurveyResultsExport(exportReports, { generatedAt, crossForm });
      return jsonResponse(200, exportPayload, {
        "Content-Disposition": `attachment; filename="survey-report-${stamp}.json"`,
      });
    }
    if (method === "GET" && subPath === "/analytics/rollups") {
      requireGlobalPermission("operations.read");
      const fromDay = url.searchParams.get("from")?.trim() || undefined;
      const toDay = url.searchParams.get("to")?.trim() || undefined;
      for (const [name, value] of [["from", fromDay], ["to", toDay]] as const) {
        if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
          throw new AdminApiError(400, "invalid_date", `${name} must be a YYYY-MM-DD date.`);
        }
      }
      if (fromDay && toDay && fromDay > toDay) {
        throw new AdminApiError(400, "invalid_date_range", "from must be before or equal to to.");
      }
      const formIdFilter = url.searchParams.get("formId")?.trim() || undefined;
      const rollups =
        deps.analyticsRollups?.list({
          ...(fromDay ? { fromDay } : {}),
          ...(toDay ? { toDay } : {}),
          ...(formIdFilter ? { formId: formIdFilter } : {}),
        }) ?? [];
      return jsonResponse(200, {
        rollups,
        totalSubmissions: rollups.reduce((sum, row) => sum + row.submissions, 0),
      });
    }
    if (method === "POST" && subPath === "/analytics/rollups/prune") {
      requireGlobalPermission("operations.manage");
      if (!deps.analyticsRollups) {
        throw new AdminApiError(503, "analytics_unavailable", "Analytics rollups are not enabled on this host.");
      }
      const body = await readJsonBody(request, 8 * 1024);
      const nowDate = deps.now();
      let beforeDay: string;
      if (body.before !== undefined) {
        if (typeof body.before !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.before.trim())) {
          throw new AdminApiError(400, "invalid_date", "before must be a YYYY-MM-DD date.");
        }
        beforeDay = body.before.trim();
      } else {
        const retentionDays =
          body.retentionDays === undefined ? 365 : parsePositiveInt(String(body.retentionDays), 365, 1, 3650);
        beforeDay = new Date(
          Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate() - retentionDays),
        )
          .toISOString()
          .slice(0, 10);
      }
      const deleted = deps.analyticsRollups.pruneBefore(beforeDay);
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "analytics.rollups.prune",
          method,
          path: url.pathname,
          target: beforeDay,
          status: 200,
          metadata: { beforeDay, deleted },
        },
        nowDate.toISOString(),
      );
      return jsonResponse(200, { beforeDay, deleted });
    }

    // ---- Webhook event subscriptions and delivery queue ----
    if (method === "GET" && subPath === "/events/subscriptions") {
      requireGlobalPermission("operations.read");
      return jsonResponse(200, { subscriptions: deps.eventSubscriptions?.listSubscriptions() ?? [] });
    }
    if (method === "POST" && subPath === "/events/subscriptions") {
      requireGlobalPermission("operations.manage");
      if (!deps.eventSubscriptions) {
        throw new AdminApiError(503, "events_unavailable", "Event subscriptions are not enabled on this host.");
      }
      const body = await readJsonBody(request, 32 * 1024);
      const webhookUrl = await validateWebhookUrl(body.url);
      let created;
      try {
        created = deps.eventSubscriptions.createSubscription(
          {
            name: typeof body.name === "string" ? body.name : "",
            url: webhookUrl,
            ...(body.events !== undefined ? { events: body.events as EventFilter[] } : {}),
            ...(typeof body.secret === "string" && body.secret !== "" ? { secret: body.secret } : {}),
            ...(body.enabled !== undefined ? { enabled: body.enabled !== false } : {}),
          },
          deps.now().toISOString(),
          user.id,
        );
      } catch (error) {
        throw new AdminApiError(
          400,
          "invalid_event_subscription",
          error instanceof Error ? error.message : "Invalid event subscription.",
        );
      }
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "events.subscription.create",
          method,
          path: url.pathname,
          target: created.subscription.id,
          status: 201,
          metadata: {
            name: created.subscription.name,
            url: created.subscription.url,
            events: created.subscription.events,
            enabled: created.subscription.enabled,
            generatedSecret: created.generatedSecret,
          },
        },
        deps.now().toISOString(),
      );
      return jsonResponse(201, {
        subscription: created.subscription,
        ...(created.generatedSecret ? { secret: created.secret } : {}),
      });
    }
    match = /^\/events\/subscriptions\/([^/]+)$/.exec(subPath);
    if (match && method === "PATCH") {
      requireGlobalPermission("operations.manage");
      if (!deps.eventSubscriptions) {
        throw new AdminApiError(503, "events_unavailable", "Event subscriptions are not enabled on this host.");
      }
      const subscriptionId = decodeSegment(match[1]!);
      if (!deps.eventSubscriptions.getSubscription(subscriptionId)) {
        throw new AdminApiError(404, "event_subscription_not_found", "The event subscription was not found.");
      }
      const body = await readJsonBody(request, 32 * 1024);
      const validatedUrl = body.url !== undefined ? await validateWebhookUrl(body.url) : undefined;
      let updated;
      try {
        updated = deps.eventSubscriptions.updateSubscription(
          subscriptionId,
          {
            ...(typeof body.name === "string" ? { name: body.name } : {}),
            ...(validatedUrl !== undefined ? { url: validatedUrl } : {}),
            ...(body.events !== undefined ? { events: body.events as EventFilter[] } : {}),
            ...(typeof body.secret === "string" && body.secret !== "" ? { secret: body.secret } : {}),
            ...(body.enabled !== undefined ? { enabled: body.enabled !== false } : {}),
          },
          deps.now().toISOString(),
        );
      } catch (error) {
        throw new AdminApiError(
          400,
          "invalid_event_subscription",
          error instanceof Error ? error.message : "Invalid event subscription update.",
        );
      }
      if (!updated) throw new AdminApiError(404, "event_subscription_not_found", "The event subscription was not found.");
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "events.subscription.update",
          method,
          path: url.pathname,
          target: subscriptionId,
          status: 200,
          metadata: {
            name: updated.name,
            url: updated.url,
            events: updated.events,
            enabled: updated.enabled,
            secretRotated: typeof body.secret === "string" && body.secret !== "",
          },
        },
        deps.now().toISOString(),
      );
      return jsonResponse(200, { subscription: updated });
    }
    if (match && method === "DELETE") {
      requireGlobalPermission("operations.manage");
      if (!deps.eventSubscriptions) {
        throw new AdminApiError(503, "events_unavailable", "Event subscriptions are not enabled on this host.");
      }
      const subscriptionId = decodeSegment(match[1]!);
      if (!deps.eventSubscriptions.deleteSubscription(subscriptionId)) {
        throw new AdminApiError(404, "event_subscription_not_found", "The event subscription was not found.");
      }
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "events.subscription.delete",
          method,
          path: url.pathname,
          target: subscriptionId,
          status: 200,
          metadata: {},
        },
        deps.now().toISOString(),
      );
      return jsonResponse(200, { ok: true, deleted: true });
    }
    if (method === "GET" && subPath === "/events/deliveries") {
      requireGlobalPermission("operations.read");
      const subscriptionId = url.searchParams.get("subscriptionId")?.trim() || undefined;
      const status = url.searchParams.get("status")?.trim() || undefined;
      if (
        status &&
        !["pending", "processing", "delivered", "failed"].includes(status)
      ) {
        throw new AdminApiError(400, "invalid_status", "status must be pending, processing, delivered or failed.");
      }
      const limit = parsePositiveInt(url.searchParams.get("limit"), 100, 1, 500);
      return jsonResponse(200, {
        deliveries:
          deps.eventSubscriptions?.listDeliveries({
            ...(subscriptionId ? { subscriptionId } : {}),
            ...(status ? { status: status as EventDeliveryStatus } : {}),
            limit,
          }) ?? [],
      });
    }
    if (method === "POST" && subPath === "/events/deliveries/bulk-retry") {
      requireGlobalPermission("operations.manage");
      if (!deps.eventSubscriptions) {
        throw new AdminApiError(503, "events_unavailable", "Event subscriptions are not enabled on this host.");
      }
      const body = await readJsonBody(request, 64 * 1024);
      let ids: string[] | undefined;
      if (body.ids !== undefined) {
        if (!Array.isArray(body.ids)) throw new AdminApiError(400, "invalid_ids", "ids must be an array of delivery ids.");
        ids = body.ids.filter((item): item is string => typeof item === "string" && item.trim() !== "").slice(0, 500);
        if (ids.length === 0) throw new AdminApiError(400, "invalid_ids", "Select at least one failed delivery to retry.");
      }
      const subscriptionId = typeof body.subscriptionId === "string" && body.subscriptionId.trim() ? body.subscriptionId.trim() : undefined;
      if (subscriptionId && !deps.eventSubscriptions.getSubscription(subscriptionId)) {
        throw new AdminApiError(404, "event_subscription_not_found", "The event subscription was not found.");
      }
      const result = deps.eventSubscriptions.retryFailedDeliveries({
        ...(ids ? { ids } : {}),
        ...(subscriptionId ? { subscriptionId } : {}),
        now: deps.now().toISOString(),
      });
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "events.delivery.bulk_retry",
          method,
          path: url.pathname,
          target: subscriptionId ?? "failed",
          status: 200,
          metadata: {
            scope: ids ? "selected" : "all_failed",
            ...(subscriptionId ? { subscriptionId } : {}),
            retried: result.retried,
            skipped: result.skipped,
          },
        },
        deps.now().toISOString(),
      );
      return jsonResponse(200, { retried: result.retried, skipped: result.skipped, ids: result.retriedIds });
    }
    if (method === "POST" && subPath === "/events/deliveries/bulk-delete") {
      requireGlobalPermission("operations.manage");
      if (!deps.eventSubscriptions) {
        throw new AdminApiError(503, "events_unavailable", "Event subscriptions are not enabled on this host.");
      }
      const body = await readJsonBody(request, 64 * 1024);
      let ids: string[] | undefined;
      if (body.ids !== undefined) {
        if (!Array.isArray(body.ids)) throw new AdminApiError(400, "invalid_ids", "ids must be an array of delivery ids.");
        ids = body.ids.filter((item): item is string => typeof item === "string" && item.trim() !== "").slice(0, 500);
        if (ids.length === 0) throw new AdminApiError(400, "invalid_ids", "Select at least one failed delivery to delete.");
      }
      const status = typeof body.status === "string" ? body.status.trim() : "failed";
      if (!["pending", "processing", "delivered", "failed"].includes(status)) {
        throw new AdminApiError(400, "invalid_status", "status must be pending, processing, delivered or failed.");
      }
      if (status !== "failed" && !ids) {
        throw new AdminApiError(400, "invalid_status", "Bulk delete without ids only removes failed deliveries.");
      }
      const subscriptionId = typeof body.subscriptionId === "string" && body.subscriptionId.trim() ? body.subscriptionId.trim() : undefined;
      if (subscriptionId && !deps.eventSubscriptions.getSubscription(subscriptionId)) {
        throw new AdminApiError(404, "event_subscription_not_found", "The event subscription was not found.");
      }
      const result = deps.eventSubscriptions.deleteDeliveries({
        ...(ids ? { ids } : {}),
        ...(subscriptionId ? { subscriptionId } : {}),
        status: status as EventDeliveryStatus,
      });
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "events.delivery.bulk_delete",
          method,
          path: url.pathname,
          target: subscriptionId ?? status,
          status: 200,
          metadata: {
            scope: ids ? "selected" : "all_failed",
            status,
            ...(subscriptionId ? { subscriptionId } : {}),
            deleted: result.deleted,
          },
        },
        deps.now().toISOString(),
      );
      return jsonResponse(200, { deleted: result.deleted, ids: result.deletedIds });
    }
    match = /^\/events\/deliveries\/([^/]+)\/retry$/.exec(subPath);
    if (match && method === "POST") {
      requireGlobalPermission("operations.manage");
      if (!deps.eventSubscriptions) {
        throw new AdminApiError(503, "events_unavailable", "Event subscriptions are not enabled on this host.");
      }
      const deliveryId = decodeSegment(match[1]!);
      const existing = deps.eventSubscriptions.getDelivery(deliveryId);
      if (!existing) throw new AdminApiError(404, "event_delivery_not_found", "The event delivery was not found.");
      if (existing.status !== "failed") {
        throw new AdminApiError(409, "not_retryable", "Only failed event deliveries can be retried.");
      }
      const delivery = deps.eventSubscriptions.retryDelivery(deliveryId, deps.now().toISOString());
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "events.delivery.retry",
          method,
          path: url.pathname,
          target: deliveryId,
          status: 200,
          metadata: { subscriptionId: existing.subscriptionId, eventType: existing.eventType },
        },
        deps.now().toISOString(),
      );
      return jsonResponse(200, { delivery });
    }

    // ---- Automatic email outbox operations ----
    const emailRecordView = (record: {
      id: string;
      connectorRef?: string;
      template: string;
      to: string;
      toName?: string;
      subject: string;
      metadata: Record<string, unknown>;
      status: string;
      attempts: number;
      nextAttemptAt: string;
      deliveredAt?: string;
      lastError?: string;
      createdAt: string;
      updatedAt: string;
    }) => ({
      id: record.id,
      ...(record.connectorRef ? { connectorRef: record.connectorRef } : {}),
      template: record.template,
      to: record.to,
      ...(record.toName ? { toName: record.toName } : {}),
      subject: record.subject,
      metadata: record.metadata,
      status: record.status,
      attempts: record.attempts,
      nextAttemptAt: record.nextAttemptAt,
      ...(record.deliveredAt ? { deliveredAt: record.deliveredAt } : {}),
      ...(record.lastError ? { lastError: record.lastError } : {}),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
    if (method === "GET" && subPath === "/email/outbox") {
      requireGlobalPermission("operations.read");
      const status = url.searchParams.get("status")?.trim() || undefined;
      if (status && !["pending", "processing", "delivered", "failed"].includes(status)) {
        throw new AdminApiError(400, "invalid_status", "status must be pending, processing, delivered or failed.");
      }
      const template = url.searchParams.get("template")?.trim() || undefined;
      const limit = parsePositiveInt(url.searchParams.get("limit"), 50, 1, 200);
      const records =
        deps.emailOutbox?.list({
          ...(status ? { status: status as "pending" | "processing" | "delivered" | "failed" } : {}),
          ...(template ? { template } : {}),
          limit,
        }) ?? [];
      return jsonResponse(200, { items: records.map(emailRecordView) });
    }
    match = /^\/email\/outbox\/([^/]+)\/retry$/.exec(subPath);
    if (match && method === "POST") {
      requireGlobalPermission("operations.manage");
      if (!deps.emailOutbox) {
        throw new AdminApiError(503, "email_outbox_unavailable", "Email delivery is not enabled on this host.");
      }
      const id = decodeSegment(match[1]!);
      const existing = deps.emailOutbox.get(id);
      if (!existing) throw new AdminApiError(404, "email_outbox_not_found", "The queued email was not found.");
      if (existing.status !== "failed") {
        throw new AdminApiError(409, "not_retryable", "Only failed emails can be retried.");
      }
      const retried = deps.emailOutbox.retry(id, deps.now().toISOString());
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "email.outbox.retry",
          method,
          path: url.pathname,
          target: id,
          status: 200,
          metadata: { template: existing.template, attempts: existing.attempts },
        },
        deps.now().toISOString(),
      );
      return jsonResponse(200, { email: retried ? emailRecordView(retried) : null });
    }

    // ---- Case/task operations (staff queue foundation) ----
    const caseDetailResponse = (detail: NonNullable<ReturnType<HostCaseStore["getCaseDetail"]>>) => ({
      case: { ...detail.case, statusLabel: caseStatusLabel(detail.case.status) },
      events: detail.events,
      tasks: detail.tasks,
      escalations: detail.escalations ?? [],
    });
    if (method === "GET" && subPath === "/cases") {
      const canReadAll = deps.auth.can(user, "submissions.read");
      const formIdParam = url.searchParams.get("formId")?.trim() || undefined;
      const statusParam = url.searchParams.get("status")?.trim() || undefined;
      const queueParam = url.searchParams.get("queue")?.trim() || undefined;
      const assignedParam = url.searchParams.get("assignedTo")?.trim() || undefined;
      const priorityParam = url.searchParams.get("priority")?.trim() || undefined;
      const overdueOnly = ["1", "true", "yes"].includes((url.searchParams.get("overdue") ?? "").toLowerCase());
      const limit = parsePositiveInt(url.searchParams.get("limit"), 50, 1, 100);
      const offset = parsePositiveInt(url.searchParams.get("offset"), 0, 0, 1_000_000);
      if (statusParam && !(CASE_STATUSES as readonly string[]).includes(statusParam)) {
        throw new AdminApiError(
          400,
          "invalid_status",
          `status must be one of: ${CASE_STATUSES.join(", ")}.`,
        );
      }
      if (priorityParam && !(CASE_PRIORITIES as readonly string[]).includes(priorityParam)) {
        throw new AdminApiError(
          400,
          "invalid_priority",
          `priority must be one of: ${CASE_PRIORITIES.join(", ")}.`,
        );
      }
      if (!deps.cases) {
        return jsonResponse(200, { items: [], total: 0, limit, offset });
      }
      const caseFilters = {
        ...(queueParam ? { queue: queueParam } : {}),
        ...(assignedParam ? { assignedTo: assignedParam } : {}),
        ...(priorityParam ? { priority: priorityParam } : {}),
        ...(overdueOnly ? { slaOverdue: true, now: deps.now().toISOString() } : {}),
      };
      if (!canReadAll) {
        if (formIdParam) {
          requirePermission("submissions.read", { formId: formIdParam });
          const result = deps.cases.listCases({
            formId: formIdParam,
            ...(statusParam ? { status: statusParam } : {}),
            ...caseFilters,
            limit,
            offset,
          });
          return jsonResponse(200, {
            items: result.items.map((record) => ({ ...record, statusLabel: caseStatusLabel(record.status) })),
            total: result.total,
            limit,
            offset,
          });
        }
        const all = deps.cases.listCases({
          ...(statusParam ? { status: statusParam } : {}),
          ...caseFilters,
          limit: 500,
          offset: 0,
        });
        const filtered = all.items.filter((record) =>
          deps.auth.can(user, "submissions.read", { formId: record.formId }),
        );
        return jsonResponse(200, {
          items: filtered
            .slice(offset, offset + limit)
            .map((record) => ({ ...record, statusLabel: caseStatusLabel(record.status) })),
          total: filtered.length,
          limit,
          offset,
        });
      }
      const result = deps.cases.listCases({
        ...(formIdParam ? { formId: formIdParam } : {}),
        ...(statusParam ? { status: statusParam } : {}),
        ...caseFilters,
        limit,
        offset,
      });
      return jsonResponse(200, {
        items: result.items.map((record) => ({ ...record, statusLabel: caseStatusLabel(record.status) })),
        total: result.total,
        limit,
        offset,
      });
    }
    match = /^\/cases\/([^/]+)$/.exec(subPath);
    if (match && method === "GET") {
      if (!deps.cases) throw new AdminApiError(503, "cases_unavailable", "Cases are not enabled on this host.");
      const caseId = decodeSegment(match[1]!);
      const detail = deps.cases.getCaseDetail(caseId);
      if (!detail) throw new AdminApiError(404, "case_not_found", "The case was not found.");
      requirePermission("submissions.read", { formId: detail.case.formId });
      return jsonResponse(200, caseDetailResponse(detail));
    }
    if (match && method === "PATCH") {
      if (!deps.cases) throw new AdminApiError(503, "cases_unavailable", "Cases are not enabled on this host.");
      const caseId = decodeSegment(match[1]!);
      const existing = deps.cases.getCaseDetail(caseId);
      if (!existing) throw new AdminApiError(404, "case_not_found", "The case was not found.");
      requirePermission("submissions.manage", { formId: existing.case.formId });
      const body = await readJsonBody(request, 32 * 1024);
      const status = body.status;
      if (status !== undefined && (typeof status !== "string" || !(CASE_STATUSES as readonly string[]).includes(status))) {
        throw new AdminApiError(400, "invalid_status", `status must be one of: ${CASE_STATUSES.join(", ")}.`);
      }
      const priority = body.priority;
      if (
        priority !== undefined &&
        (typeof priority !== "string" || !(CASE_PRIORITIES as readonly string[]).includes(priority))
      ) {
        throw new AdminApiError(
          400,
          "invalid_priority",
          `priority must be one of: ${CASE_PRIORITIES.join(", ")}.`,
        );
      }
      let updated;
      try {
        updated = deps.cases.applyStaffUpdate(
          caseId,
          {
            ...(typeof status === "string" ? { status: status as CaseStatus } : {}),
            ...(typeof body.publicMessage === "string" ? { publicMessage: body.publicMessage } : {}),
            ...(typeof body.internalNote === "string" ? { internalNote: body.internalNote } : {}),
            ...(body.queue === null
              ? { queue: null }
              : typeof body.queue === "string"
                ? { queue: body.queue }
                : {}),
            ...(body.assignedTo === null
              ? { assignedTo: null }
              : typeof body.assignedTo === "string"
                ? { assignedTo: body.assignedTo }
                : {}),
            ...(typeof priority === "string" ? { priority: priority as CasePriority } : {}),
            ...(body.slaDueAt === null
              ? { slaDueAt: null }
              : typeof body.slaDueAt === "string"
                ? { slaDueAt: body.slaDueAt }
                : {}),
          },
          { id: user.id, ...(user.email ? { email: user.email } : {}) },
          deps.now().toISOString(),
        );
      } catch (error) {
        throw new AdminApiError(
          400,
          "invalid_case_update",
          error instanceof Error ? error.message : "Invalid case update.",
        );
      }
      if (!updated) throw new AdminApiError(404, "case_not_found", "The case was not found.");
      const assignmentChanged =
        (updated.case.assignedTo ?? undefined) !== (existing.case.assignedTo ?? undefined) ||
        (updated.case.queue ?? undefined) !== (existing.case.queue ?? undefined) ||
        updated.case.priority !== existing.case.priority ||
        (updated.case.slaDueAt ?? undefined) !== (existing.case.slaDueAt ?? undefined);
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "cases.update",
          method,
          path: url.pathname,
          target: caseId,
          status: 200,
          metadata: {
            status: updated.case.status,
            statusChanged: updated.case.status !== existing.case.status,
            publicMessage: typeof body.publicMessage === "string" && body.publicMessage.trim() !== "",
            internalNote: typeof body.internalNote === "string" && body.internalNote.trim() !== "",
            assignmentChanged,
            queue: updated.case.queue ?? null,
            assignedTo: updated.case.assignedTo ?? null,
            priority: updated.case.priority,
            slaDueAt: updated.case.slaDueAt ?? null,
          },
        },
        deps.now().toISOString(),
      );
      deps.publishEvent?.("case.updated", {
        caseId: updated.case.id,
        caseReference: updated.case.reference,
        formId: updated.case.formId,
        formVersion: updated.case.formVersion,
        status: updated.case.status,
        previousStatus: existing.case.status,
        publicMessage: typeof body.publicMessage === "string" && body.publicMessage.trim() !== "",
        internalNote: typeof body.internalNote === "string" && body.internalNote.trim() !== "",
        queue: updated.case.queue ?? null,
        assignedTo: updated.case.assignedTo ?? null,
        priority: updated.case.priority,
        slaDueAt: updated.case.slaDueAt ?? null,
        assignmentChanged,
      });
      if ((updated.case.assignedTo ?? undefined) !== (existing.case.assignedTo ?? undefined)) {
        deps.publishEvent?.("case.assigned", {
          caseId: updated.case.id,
          caseReference: updated.case.reference,
          formId: updated.case.formId,
          assignedTo: updated.case.assignedTo ?? null,
          previousAssignedTo: existing.case.assignedTo ?? null,
          queue: updated.case.queue ?? null,
          priority: updated.case.priority,
          slaDueAt: updated.case.slaDueAt ?? null,
        });
        deps.notifyCaseAssigned?.(updated, {
          assignedTo: updated.case.assignedTo ?? null,
          ...(existing.case.assignedTo ? { previousAssignedTo: existing.case.assignedTo } : {}),
        });
      }
      deps.notifyCaseUpdated?.(updated, {
        ...(typeof body.publicMessage === "string" ? { publicMessage: body.publicMessage } : {}),
        statusChanged: updated.case.status !== existing.case.status,
      });
      return jsonResponse(200, caseDetailResponse(updated));
    }
    match = /^\/cases\/([^/]+)\/tasks$/.exec(subPath);
    if (match && method === "POST") {
      if (!deps.cases) throw new AdminApiError(503, "cases_unavailable", "Cases are not enabled on this host.");
      const caseId = decodeSegment(match[1]!);
      const existing = deps.cases.getCase(caseId);
      if (!existing) throw new AdminApiError(404, "case_not_found", "The case was not found.");
      requirePermission("submissions.manage", { formId: existing.formId });
      const body = await readJsonBody(request, 32 * 1024);
      let task;
      try {
        task = deps.cases.createTask(
          caseId,
          {
            title: typeof body.title === "string" ? body.title : "",
            ...(typeof body.description === "string" ? { description: body.description } : {}),
            ...(typeof body.assignedTo === "string" ? { assignedTo: body.assignedTo } : {}),
            ...(typeof body.dueAt === "string" ? { dueAt: body.dueAt } : {}),
          },
          { id: user.id, ...(user.email ? { email: user.email } : {}) },
          deps.now().toISOString(),
        );
      } catch (error) {
        throw new AdminApiError(
          400,
          "invalid_case_task",
          error instanceof Error ? error.message : "Invalid case task.",
        );
      }
      if (!task) throw new AdminApiError(404, "case_not_found", "The case was not found.");
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "cases.task.create",
          method,
          path: url.pathname,
          target: caseId,
          status: 201,
          metadata: { taskId: task.id, status: task.status },
        },
        deps.now().toISOString(),
      );
      return jsonResponse(201, { task });
    }
    match = /^\/cases\/([^/]+)\/tasks\/([^/]+)$/.exec(subPath);
    if (match && method === "PATCH") {
      if (!deps.cases) throw new AdminApiError(503, "cases_unavailable", "Cases are not enabled on this host.");
      const caseId = decodeSegment(match[1]!);
      const taskId = decodeSegment(match[2]!);
      const existing = deps.cases.getCase(caseId);
      if (!existing) throw new AdminApiError(404, "case_not_found", "The case was not found.");
      requirePermission("submissions.manage", { formId: existing.formId });
      if (!deps.cases.getTask(caseId, taskId)) {
        throw new AdminApiError(404, "case_task_not_found", "The case task was not found.");
      }
      const body = await readJsonBody(request, 32 * 1024);
      const status = body.status;
      if (
        status !== undefined &&
        (typeof status !== "string" || !(CASE_TASK_STATUSES as readonly string[]).includes(status))
      ) {
        throw new AdminApiError(
          400,
          "invalid_task_status",
          `status must be one of: ${CASE_TASK_STATUSES.join(", ")}.`,
        );
      }
      let task;
      try {
        task = deps.cases.updateTask(
          caseId,
          taskId,
          {
            ...(typeof body.title === "string" ? { title: body.title } : {}),
            ...(body.description === null
              ? { description: null }
              : typeof body.description === "string"
                ? { description: body.description }
                : {}),
            ...(typeof status === "string" ? { status: status as CaseTaskStatus } : {}),
            ...(body.assignedTo === null
              ? { assignedTo: null }
              : typeof body.assignedTo === "string"
                ? { assignedTo: body.assignedTo }
                : {}),
            ...(body.dueAt === null
              ? { dueAt: null }
              : typeof body.dueAt === "string"
                ? { dueAt: body.dueAt }
                : {}),
          },
          { id: user.id, ...(user.email ? { email: user.email } : {}) },
          deps.now().toISOString(),
        );
      } catch (error) {
        throw new AdminApiError(
          400,
          "invalid_case_task",
          error instanceof Error ? error.message : "Invalid case task update.",
        );
      }
      if (!task) throw new AdminApiError(404, "case_task_not_found", "The case task was not found.");
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "cases.task.update",
          method,
          path: url.pathname,
          target: caseId,
          status: 200,
          metadata: { taskId: task.id, status: task.status },
        },
        deps.now().toISOString(),
      );
      return jsonResponse(200, { task });
    }

    // ---- Saved export filters, scheduled exports and run downloads ----
    if (method === "GET" && subPath === "/exports/schedules") {
      requireGlobalPermission("operations.read");
      return jsonResponse(200, { schedules: deps.exportSchedules?.listSchedules() ?? [] });
    }
    if (method === "POST" && subPath === "/exports/schedules") {
      requireGlobalPermission("operations.manage");
      if (!deps.exportSchedules) {
        throw new AdminApiError(503, "exports_unavailable", "Saved exports are not enabled on this host.");
      }
      const body = await readJsonBody(request, 16 * 1024);
      let input: ExportScheduleInput;
      try {
        input = validateExportScheduleInput(body as unknown as ExportScheduleInput);
      } catch (error) {
        throw new AdminApiError(
          400,
          "invalid_export_schedule",
          error instanceof Error ? error.message : "Invalid export schedule.",
        );
      }
      const schedule = deps.exportSchedules.createSchedule(input, deps.now().toISOString(), user.id);
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "exports.schedule.create",
          method,
          path: url.pathname,
          target: schedule.id,
          status: 201,
          metadata: {
            name: schedule.name,
            format: schedule.format,
            frequency: schedule.frequency,
            nextRunAt: schedule.nextRunAt,
            ...(schedule.formId ? { formId: schedule.formId } : {}),
          },
        },
        deps.now().toISOString(),
      );
      return jsonResponse(201, { schedule });
    }
    match = /^\/exports\/schedules\/([^/]+)\/run$/.exec(subPath);
    if (match && method === "POST") {
      requireGlobalPermission("operations.manage");
      if (!deps.exportSchedules || !deps.runExportSchedule) {
        throw new AdminApiError(503, "exports_unavailable", "Scheduled exports are not enabled on this host.");
      }
      const scheduleId = decodeSegment(match[1]!);
      if (!deps.exportSchedules.getSchedule(scheduleId)) {
        throw new AdminApiError(404, "export_schedule_not_found", "The export schedule was not found.");
      }
      const run = await deps.runExportSchedule(scheduleId, {
        id: user.id,
        ...(user.email ? { email: user.email } : {}),
      });
      if (!run) throw new AdminApiError(404, "export_schedule_not_found", "The export schedule was not found.");
      return jsonResponse(200, { run });
    }
    match = /^\/exports\/schedules\/([^/]+)$/.exec(subPath);
    if (match && method === "PATCH") {
      requireGlobalPermission("operations.manage");
      if (!deps.exportSchedules) {
        throw new AdminApiError(503, "exports_unavailable", "Saved exports are not enabled on this host.");
      }
      const scheduleId = decodeSegment(match[1]!);
      const body = await readJsonBody(request, 16 * 1024);
      let schedule: ExportSchedule | undefined;
      try {
        schedule = deps.exportSchedules.updateSchedule(
          scheduleId,
          body as unknown as ExportSchedulePatch,
          deps.now().toISOString(),
        );
      } catch (error) {
        throw new AdminApiError(
          400,
          "invalid_export_schedule",
          error instanceof Error ? error.message : "Invalid export schedule.",
        );
      }
      if (!schedule) throw new AdminApiError(404, "export_schedule_not_found", "The export schedule was not found.");
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "exports.schedule.update",
          method,
          path: url.pathname,
          target: schedule.id,
          status: 200,
          metadata: {
            name: schedule.name,
            format: schedule.format,
            frequency: schedule.frequency,
            enabled: schedule.enabled,
            nextRunAt: schedule.nextRunAt,
          },
        },
        deps.now().toISOString(),
      );
      return jsonResponse(200, { schedule });
    }
    if (match && method === "DELETE") {
      requireGlobalPermission("operations.manage");
      if (!deps.exportSchedules) {
        throw new AdminApiError(503, "exports_unavailable", "Saved exports are not enabled on this host.");
      }
      const scheduleId = decodeSegment(match[1]!);
      const deleted = deps.exportSchedules.deleteSchedule(scheduleId);
      if (!deleted) throw new AdminApiError(404, "export_schedule_not_found", "The export schedule was not found.");
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "exports.schedule.delete",
          method,
          path: url.pathname,
          target: scheduleId,
          status: 200,
          metadata: {},
        },
        deps.now().toISOString(),
      );
      return jsonResponse(200, { ok: true, deleted: true });
    }
    if (method === "GET" && subPath === "/exports/runs") {
      requireGlobalPermission("operations.read");
      const scheduleId = url.searchParams.get("scheduleId")?.trim() || undefined;
      const limit = parsePositiveInt(url.searchParams.get("limit"), 50, 1, 200);
      return jsonResponse(200, {
        runs:
          deps.exportSchedules?.listRuns({
            ...(scheduleId ? { scheduleId } : {}),
            limit,
          }) ?? [],
      });
    }
    match = /^\/exports\/runs\/([^/]+)\/download$/.exec(subPath);
    if (match && method === "GET") {
      requireGlobalPermission("operations.read");
      const runId = decodeSegment(match[1]!);
      const run = deps.exportSchedules?.getRun(runId);
      if (!run || !run.filename) {
        throw new AdminApiError(404, "export_run_not_found", "The export run or its output file was not found.");
      }
      if (!deps.exportDirectory || path.basename(run.filename) !== run.filename) {
        throw new AdminApiError(404, "export_run_not_found", "The export run file was not found.");
      }
      const filePath = path.join(deps.exportDirectory, run.filename);
      if (!fs.existsSync(filePath)) {
        throw new AdminApiError(404, "export_run_not_found", "The export run file was not found.");
      }
      const data = fs.readFileSync(filePath);
      const contentType =
        run.format === "zip"
          ? "application/zip"
          : run.format === "csv"
            ? "text/csv; charset=utf-8"
            : "application/json; charset=utf-8";
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "exports.run.download",
          method,
          path: url.pathname,
          target: run.id,
          status: 200,
          metadata: { scheduleId: run.scheduleId, filename: run.filename, format: run.format },
        },
        deps.now().toISOString(),
      );
      return new Response(new Uint8Array(data), {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Content-Disposition": `attachment; filename="${run.filename}"`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    // ---- Bulk submission export and erasure ----
    if (method === "GET" && subPath === "/submissions/export") {
      const format = (url.searchParams.get("format") ?? "csv").toLowerCase();
      if (format !== "csv" && format !== "json" && format !== "manifest" && format !== "zip") {
        throw new AdminApiError(400, "invalid_format", 'format must be "csv", "json", "manifest" or "zip".');
      }
      const formIdParam = url.searchParams.get("formId")?.trim() || undefined;
      const from = url.searchParams.get("from")?.trim() || undefined;
      const to = url.searchParams.get("to")?.trim() || undefined;
      const redactParam = (url.searchParams.get("redact") ?? "true").trim().toLowerCase();
      const redactPii = !["false", "0", "no"].includes(redactParam);
      const canReadAll = deps.auth.can(user, "submissions.read");
      let allowedFormFilter: Set<string> | null = null;
      if (!canReadAll) {
        const current = await deps.store.listCurrentFormVersions();
        allowedFormFilter = new Set(
          current
            .filter((published) => deps.auth.can(user, "submissions.read", { formId: published.formId }))
            .map((published) => published.formId),
        );
        if (formIdParam && !allowedFormFilter.has(formIdParam)) {
          throw new AdminApiError(
            403,
            "forbidden",
            `You need the "submissions.read" permission for form "${formIdParam}" to do that.`,
          );
        }
      }
      if (!redactPii && !deps.auth.can(user, "operations.manage")) {
        throw new AdminApiError(
          403,
          "pii_redaction_required",
          "Only users with global operations.manage can export submissions with PII redaction bypassed.",
        );
      }
      const exportedAt = deps.now().toISOString();
      const result = await buildSubmissionExport({
        store: deps.store,
        format: format as SubmissionExportFormat,
        filters: {
          ...(formIdParam ? { formId: formIdParam } : {}),
          ...(from ? { from } : {}),
          ...(to ? { to } : {}),
        },
        exportedAt,
        allowedFormIds: allowedFormFilter,
        ...(deps.readUpload ? { readUpload: deps.readUpload } : {}),
        ...(deps.readUploadMetadata ? { readUploadMetadata: deps.readUploadMetadata } : {}),
        ...(deps.piiPolicies ? { resolvePiiPolicy: (formId: string) => deps.piiPolicies!.getEffectivePolicy(formId) } : {}),
        ...(redactPii ? {} : { redactPii: false }),
      });
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "submissions.export",
          method,
          path: url.pathname,
          target: result.scope,
          status: 200,
          metadata: result.summary,
        },
        exportedAt,
      );
      if (result.pii.bypassed) {
        deps.audit?.append(
          {
            actorId: user.id,
            ...(user.email ? { actorEmail: user.email } : {}),
            action: "pii.redaction_bypassed",
            method,
            path: url.pathname,
            target: result.scope,
            status: 200,
            metadata: { export: "submissions", format: result.format, count: result.count, pii: result.pii },
          },
          exportedAt,
        );
      }
      return new Response(typeof result.body === "string" ? result.body : new Uint8Array(result.body), {
        status: 200,
        headers: {
          "Content-Type": result.contentType,
          "Content-Disposition": `attachment; filename="${result.filename}"`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "X-CrownForms-PII-Redacted": String(result.pii.applied),
        },
      });
    }

    match = /^\/forms\/([^/]+)\/submissions$/.exec(subPath);
    if (match && method === "DELETE") {
      const formId = decodeSegment(match[1]!);
      requirePermission("submissions.manage", { formId });
      const before = url.searchParams.get("before")?.trim() || undefined;
      const db = deps.database as {
        prepare(sql: string): { run(...params: unknown[]): { changes?: number } };
      };
      let removedSubmissions = 0;
      let removedSessions = 0;
      if (before) {
        removedSubmissions = Number(
          db.prepare("DELETE FROM submissions WHERE form_id = ? AND submitted_at < ?").run(formId, before).changes ?? 0,
        );
        removedSessions = Number(
          db
            .prepare("DELETE FROM sessions WHERE form_id = ? AND status = 'submitted' AND submitted_at < ?")
            .run(formId, before).changes ?? 0,
        );
      } else {
        removedSubmissions = Number(db.prepare("DELETE FROM submissions WHERE form_id = ?").run(formId).changes ?? 0);
        removedSessions = Number(
          db.prepare("DELETE FROM sessions WHERE form_id = ? AND status = 'submitted'").run(formId).changes ?? 0,
        );
      }
      deps.audit?.append(
        {
          actorId: user.id,
          ...(user.email ? { actorEmail: user.email } : {}),
          action: "submissions.erase",
          method,
          path: url.pathname,
          target: formId,
          status: 200,
          metadata: { removedSubmissions, removedSessions, ...(before ? { before } : {}) },
        },
        deps.now().toISOString(),
      );
      return jsonResponse(200, { ok: true, removedSubmissions, removedSessions });
    }

    if (method === "POST" && subPath === "/maintenance/backup") {
      requireGlobalPermission("operations.manage");
      const backup = await deps.createBackup();
      const response: AdminBackupResponse = backup;
      return jsonResponse(200, response);
    }

    // ---- Access control: users, teams, containers, scoped grants and providers ----

    if (method === "GET" && subPath === "/access/meta") {
      const meta = deps.auth.accessMeta();
      return jsonResponse(200, deps.captcha ? { ...meta, captcha: deps.captcha } : meta);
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
          ...(body.themeId === null
            ? { themeId: null }
            : typeof body.themeId === "string"
              ? { themeId: body.themeId.trim() || null }
              : {}),
          ...(body.themePlaceholders && typeof body.themePlaceholders === "object" && !Array.isArray(body.themePlaceholders)
            ? { themePlaceholders: body.themePlaceholders }
            : {}),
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
          ...(body.themeId === null
            ? { themeId: null }
            : typeof body.themeId === "string"
              ? { themeId: body.themeId.trim() || null }
              : {}),
          ...(body.themePlaceholders && typeof body.themePlaceholders === "object" && !Array.isArray(body.themePlaceholders)
            ? { themePlaceholders: body.themePlaceholders }
            : {}),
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
        ...(typeof body.entryPoint === "string" ? { entryPoint: body.entryPoint } : {}),
        ...(typeof body.idpCert === "string" ? { idpCert: body.idpCert } : {}),
        ...(typeof body.idpIssuer === "string" ? { idpIssuer: body.idpIssuer } : {}),
        ...(typeof body.sloUrl === "string" ? { sloUrl: body.sloUrl } : {}),
        ...(typeof body.metadataUrl === "string" ? { metadataUrl: body.metadataUrl } : {}),
        ...(typeof body.audience === "string" ? { audience: body.audience } : {}),
        ...(typeof body.wantAssertionsSigned === "boolean" ? { wantAssertionsSigned: body.wantAssertionsSigned } : {}),
        ...(typeof body.wantAuthnResponseSigned === "boolean" ? { wantAuthnResponseSigned: body.wantAuthnResponseSigned } : {}),
        ...(typeof body.signatureAlgorithm === "string" ? { signatureAlgorithm: body.signatureAlgorithm } : {}),
        ...(typeof body.samlNameIdFormat === "string" ? { samlNameIdFormat: body.samlNameIdFormat } : {}),
        ...(typeof body.acceptedClockSkewMs === "number" ? { acceptedClockSkewMs: body.acceptedClockSkewMs } : {}),
        ...(typeof body.privateKey === "string" && body.privateKey !== "" ? { privateKey: body.privateKey } : {}),
        ...(typeof body.signingCert === "string" ? { signingCert: body.signingCert } : {}),
        ...(typeof body.decryptionPvk === "string" && body.decryptionPvk !== "" ? { decryptionPvk: body.decryptionPvk } : {}),
        ...(typeof body.decryptionCert === "string" ? { decryptionCert: body.decryptionCert } : {}),
        ...(typeof body.roleAttribute === "string" ? { roleAttribute: body.roleAttribute } : {}),
        ...(typeof body.emailAttribute === "string" ? { emailAttribute: body.emailAttribute } : {}),
        ...(typeof body.displayNameAttribute === "string" ? { displayNameAttribute: body.displayNameAttribute } : {}),
        ...(body.extraParams && typeof body.extraParams === "object" && !Array.isArray(body.extraParams)
          ? { extraParams: body.extraParams as Record<string, string> }
          : {}),
      };
      const provider = runAuth(() => deps.auth.upsertProvider(input as IdentityProviderInput));
      return jsonResponse(providerId ? 200 : 201, { provider });
    }
    match = /^\/providers\/([^/]+)\/saml\/metadata$/.exec(subPath);
    if (match && method === "POST") {
      requireGlobalPermission("access.manage");
      const providerId = decodeSegment(match[1]!);
      const body = await readJsonBody(request, 600 * 1024);
      const xml = typeof body.xml === "string" ? body.xml : undefined;
      const url = typeof body.url === "string" ? body.url : undefined;
      try {
        const provider = await deps.auth.importSamlMetadata(providerId, {
          ...(xml !== undefined ? { xml } : {}),
          ...(url !== undefined ? { url } : {}),
        });
        return jsonResponse(200, { provider });
      } catch (error) {
        if (error instanceof AuthServiceError) {
          throw new AdminApiError(error.status, error.code, error.message);
        }
        throw error;
      }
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

    if (subPath === "/odk/forms" || subPath === "/odk/import" || subPath === "/odk/submissions") {
      if (method !== "POST") throw new AdminApiError(405, "method_not_allowed", "Use POST for ODK/Kobo connector operations.");
      const body = await readJsonBody(request, 128 * 1024);
      const connectorConfig = body.connector && typeof body.connector === "object" ? body.connector : body;
      let connector: ReturnType<typeof createOdkConnector>;
      try {
        connector = createOdkConnector({
          ...(connectorConfig as Record<string, unknown>),
          ...(deps.resourceFetch ? { fetch: deps.resourceFetch } : {}),
        } as Parameters<typeof createOdkConnector>[0]);
      } catch (error) {
        throw new AdminApiError(
          400,
          "invalid_odk_config",
          error instanceof Error ? error.message : "Invalid ODK/Kobo connector configuration.",
        );
      }
      try {
        if (subPath === "/odk/forms") {
          const forms = await connector.listForms();
          appendOAuth2Audit("odk.forms.list", 200, { platform: connector.platform, count: forms.length });
          return jsonResponse(200, { platform: connector.platform, forms });
        }
        const formId = typeof body.formId === "string" ? body.formId.trim() : "";
        if (!formId) throw new AdminApiError(400, "invalid_body", "formId is required.");
        if (subPath === "/odk/import") {
          const result = await connector.importForm(formId, {
            ...(typeof body.version === "string" && body.version.trim() ? { version: body.version.trim() } : {}),
          });
          appendOAuth2Audit("odk.form.import", 200, {
            platform: connector.platform,
            formId,
            fields: result.form.sections.reduce((count, section) => count + section.fields.length, 0),
          });
          return jsonResponse(200, result);
        }
        const top = typeof body.top === "number" ? body.top : undefined;
        const skip = typeof body.skip === "number" ? body.skip : undefined;
        const page = await connector.listSubmissions(formId, {
          ...(top !== undefined ? { top } : {}),
          ...(skip !== undefined ? { skip } : {}),
        });
        appendOAuth2Audit("odk.submissions.list", 200, {
          platform: connector.platform,
          formId,
          count: page.submissions.length,
        });
        return jsonResponse(200, page);
      } catch (error) {
        if (error instanceof AdminApiError) throw error;
        if (error instanceof OdkConnectorError) {
          throw new AdminApiError(error.status === 0 ? 502 : error.status, error.code, error.message, error.body);
        }
        throw new AdminApiError(
          502,
          "odk_error",
          error instanceof Error ? error.message : "The ODK/Kobo connector request failed.",
        );
      }
    }

    throw new AdminApiError(404, "not_found", "Admin API route not found.");
  };

  return {
    async fetch(request, relativePath) {
      const method = request.method.toUpperCase();
      const url = new URL(request.url);
      const actor = deps.auth.authenticate(request);
      let response: Response;
      try {
        response = await handle(request, relativePath);
      } catch (error) {
        if (error instanceof AdminApiError) {
          response = errorResponse(error.status, error.code, error.message, error.details);
        } else if (error instanceof FormAuthorityError) {
          response = errorResponse(error.status, error.code, error.message, error.details);
        } else {
          deps.logger?.error("[crownforms] admin API request failed", error);
          response = errorResponse(500, "internal_error", "An unexpected server error occurred.");
        }
      }
      if (deps.audit && method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        let subPath = relativePath;
        if (subPath.startsWith(ADMIN_API_PREFIX)) subPath = subPath.slice(ADMIN_API_PREFIX.length) || "/";
        try {
          deps.audit.append(
            {
              ...(actor ? { actorId: actor.id } : {}),
              ...(actor?.email ? { actorEmail: actor.email } : {}),
              action: auditActionFor(method, subPath),
              method,
              path: url.pathname,
              status: response.status,
            },
            deps.now().toISOString(),
          );
        } catch (error) {
          deps.logger?.error("[crownforms] failed to append audit log entry", error);
        }
      }
      return response;
    },
  };
}
