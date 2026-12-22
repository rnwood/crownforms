import type { FormDefinition } from "@crownforms/core";
import type {
  FormAuthorityOutboxEvent,
  FormAuthoritySessionSummary,
  FormAuthoritySubmissionRecord,
} from "@crownforms/server";

export interface AdminRoleInfo {
  id: string;
  label: string;
  description: string;
}

export interface AdminUser {
  id: string;
  role: string;
  roleLabel: string;
  displayName: string;
}

export interface AdminSessionInfo {
  authenticated: boolean;
  user?: AdminUser;
  roles: AdminRoleInfo[];
  fakeLogin: boolean;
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

export interface AdminFormVersionSummary {
  version: string;
  hash: string;
  publishedAt: string;
  isCurrent: boolean;
  sections: number;
  fields: number;
  stages: number;
  actions: number;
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
  stages: number;
}

export interface AdminFormDetailResponse {
  form: AdminFormListItem;
  versions: AdminFormVersionSummary[];
  selectedVersion: string;
  definition: FormDefinition;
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
