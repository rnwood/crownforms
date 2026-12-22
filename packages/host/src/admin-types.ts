import type { FormDefinition, FormStageType } from "@crownforms/core";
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

export interface AdminSessionInfo {
  authenticated: boolean;
  user?: AdminUser;
  fakeLogin: boolean;
  providers?: PublicIdentityProvider[];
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
