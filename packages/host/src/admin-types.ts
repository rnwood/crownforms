import type { ConversionIssue, FormDefinition, FormStageType } from "@crownforms/core";
import type {
  FormAuthorityOutboxEvent,
  FormAuthoritySessionSummary,
  FormAuthoritySubmissionRecord,
} from "@crownforms/server";
import type { AdminFormAccessSettings, PermissionGrant, PublicIdentityProvider } from "./auth-types";

export interface AdminUser {
  id: string;
  displayName: string;
  email?: string;
  providerId?: string;
  globalAdmin: boolean;
  permissions: string[];
}

export interface AdminPasskey {
  id: string;
  name: string;
  deviceType: "singleDevice" | "multiDevice";
  backedUp: boolean;
  transports: string[];
  createdAt: string;
  lastUsedAt?: string;
}

export interface AdminMfaStatus {
  available: boolean;
  enabled: boolean;
  enrolled: boolean;
  confirmed: boolean;
  required: boolean;
  verified: boolean;
  recoveryCodesRemaining?: number;
  lockedUntil?: string;
  totpEnrolled?: boolean;
  totpConfirmed?: boolean;
  passkeys?: AdminPasskey[];
  passkeyCount?: number;
  policy?: {
    requiredForPermissions: string[];
    requiredForGlobalAdmin: boolean;
  };
}

export interface AdminSessionInfo {
  authenticated: boolean;
  user?: AdminUser;
  fakeLogin: boolean;
  providers?: PublicIdentityProvider[];
  passkeyLogin?: boolean;
}

export interface AdminOverview {
  forms: number;
  sessions: {
    total: number;
    draft: number;
    submitted: number;
  };
  submissions: number;
  outbox: {
    pending: number;
    processing: number;
    delivered: number;
    failed: number;
  };
  database: {
    path: string;
    sizeBytes: number;
    driver?: "sqlite" | "postgres";
  };
  node: string;
  uptimeSeconds: number;
}

export interface AdminFlowRouteSummary {
  id?: string;
  label?: string;
  when?: string;
  next: string;
}

export interface AdminFlowActionSummary {
  id?: string;
  type: string;
  title?: string;
  when?: string;
  connector?: string;
  phase?: "submit" | "afterSubmit" | "interactive";
}

export interface AdminFlowStageSummary {
  id: string;
  title: string;
  type: FormStageType;
  sectionId?: string;
  condition?: string;
  next?: string | null;
  routes: AdminFlowRouteSummary[];
  actions: AdminFlowActionSummary[];
}

/** Summary of a service's flow (`form.flow`), used by admin lists, versions and the Flow tab. */
export interface AdminFlowSummary {
  id?: string;
  name?: string;
  start: string | null;
  stageCount: number;
  formStageCount: number;
  conditionStageCount: number;
  redirectStageCount: number;
  actionStageCount: number;
  confirmationStageCount: number;
  routeCount: number;
  conditionalRouteCount: number;
  actionCount: number;
  isMultiStage: boolean;
  hasBranching: boolean;
  stages: AdminFlowStageSummary[];
}

export interface AdminFormVersionSummary {
  version: string;
  hash: string;
  publishedAt: string;
  isCurrent: boolean;
  sections: number;
  fields: number;
  flow: AdminFlowSummary;
}

export interface AdminFormListItem {
  id: string;
  name: string;
  title: string;
  description?: string;
  currentVersion: string;
  hash: string;
  publishedAt: string;
  versionCount: number;
  sections: number;
  fields: number;
  flow: AdminFlowSummary;
  anonymousCompletable?: boolean;
  containerId?: string | null;
  containerName?: string;
  themeId?: string | null;
  themeName?: string;
}

export interface AdminFormDetailResponse {
  form: AdminFormListItem;
  versions: AdminFormVersionSummary[];
  selectedVersion: string;
  definition: FormDefinition;
  settings?: AdminFormAccessSettings;
  grants?: PermissionGrant[];
}

export interface AdminPublishResponse {
  published: {
    formId: string;
    version: string;
    hash: string;
    publishedAt: string;
  };
  form: AdminFormListItem;
  /** Survey configuration warnings (missing fields, invalid weights, etc.) for the published version. */
  surveyWarnings?: ConversionIssue[];
}

export interface AdminSubmissionListItem {
  sessionId: string;
  formId: string;
  formTitle?: string;
  formVersion: string;
  ownerId: string;
  reference: string;
  idempotencyKey?: string;
  submittedAt: string;
}

export interface AdminSubmissionListResponse {
  items: AdminSubmissionListItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface AdminSubmissionDetailResponse {
  submission: FormAuthoritySubmissionRecord;
  formTitle?: string;
}

export interface AdminSessionListItem extends FormAuthoritySessionSummary {
  formTitle?: string;
}

export interface AdminSessionListResponse {
  items: AdminSessionListItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface AdminOutboxActionSummary {
  id?: string;
  type?: string;
  title?: string;
  connector?: string;
  trigger?: string;
  phase?: "submit" | "afterSubmit" | "interactive";
}

export interface AdminLookupSource {
  id: string;
  name: string;
  description?: string;
  type: "static" | "sqlite" | "http" | "ldap";
  aliases: string[];
  config: Record<string, unknown>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  usedBy: string[];
}

export interface AdminUnmappedLookupField {
  key: string;
  label: string;
  type?: string;
  formTitle?: string;
}

export interface AdminUnmappedLookup {
  source: string;
  forms: string[];
  fields: AdminUnmappedLookupField[];
  propertyNames: string[];
}

export interface AdminLookupSourceListResponse {
  sources: AdminLookupSource[];
  unmappedAliases: string[];
  unmappedLookups: AdminUnmappedLookup[];
}

export interface AdminActionConnector {
  id: string;
  name: string;
  description?: string;
  type: "email" | "http" | "submit" | "ldap";
  aliases: string[];
  config: Record<string, unknown>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  usedBy: string[];
}

export interface AdminActionConnectorListResponse {
  connectors: AdminActionConnector[];
  unmappedConnectors: Array<{ formId: string; formTitle: string; action: string; connector: string }>;
}

export interface AdminLookupTestResponse {
  choices: Array<{ label: string; value: string; disabled?: boolean; fields?: Record<string, unknown> }>;
}

export interface AdminConnectorTestResponse {
  preview: Record<string, unknown>;
}

export interface AdminOutboxEventItem extends FormAuthorityOutboxEvent {
  action?: AdminOutboxActionSummary;
}

export interface AdminOutboxResponse {
  items: AdminOutboxEventItem[];
  counts: {
    pending: number;
    processing: number;
    delivered: number;
    failed: number;
  };
}

export interface AdminAuditListResponse {
  items: Array<{
    id: string;
    at: string;
    actorId?: string;
    actorEmail?: string;
    action: string;
    method?: string;
    path?: string;
    target?: string;
    status?: number;
    metadata: Record<string, unknown>;
  }>;
  total: number;
}

export interface AdminBackupResponse {
  path: string;
  filename: string;
  sizeBytes: number;
}

export interface AdminErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}
