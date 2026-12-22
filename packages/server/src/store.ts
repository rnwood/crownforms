import crypto from "node:crypto";
import type {
  AuthoritativeConfirmation,
  AuthoritativeSessionRecord,
  FormAction,
  FormDefinition,
  FormSubmitPayload,
} from "@crownforms/core";

export interface Principal {
  id: string;
  [key: string]: unknown;
}

export interface PublishedFormVersion {
  formId: string;
  version: string;
  hash: string;
  definition: FormDefinition;
  publishedAt: string;
}

export interface FormAuthoritySubmissionRecord {
  sessionId: string;
  formId: string;
  formVersion: string;
  ownerId: string;
  reference: string;
  idempotencyKey?: string;
  payload: FormSubmitPayload;
  confirmation: AuthoritativeConfirmation;
  submittedAt: string;
}

export interface FormAuthorityActionOutboxData {
  action: FormAction;
  payload: FormSubmitPayload;
}

export interface FormAuthorityOutboxEventInput {
  id?: string;
  type: "action" | (string & {});
  sessionId: string;
  data: unknown;
  availableAt?: string;
}

export interface FormAuthorityOutboxEvent {
  id: string;
  type: string;
  sessionId: string;
  data: unknown;
  createdAt: string;
  availableAt: string;
  attempts: number;
  status: "pending" | "processing" | "delivered" | "failed";
  lockedAt?: string;
  deliveredAt?: string;
  lastError?: string;
}

export interface FormAuthoritySubmissionCommit {
  /** Revision that was read before evaluating the submission. */
  expectedRevision: number;
  submission: FormAuthoritySubmissionRecord;
  /** Events written in the same transaction as the submitted session. */
  outbox?: FormAuthorityOutboxEventInput[];
}

export interface FormAuthoritySaveSessionOptions {
  /**
   * When supplied, the save succeeds only if the stored revision matches.
   * Returns false on mismatch (optimistic concurrency).
   */
  expectedRevision?: number;
}

export interface FormAuthorityOutboxClaimOptions {
  limit: number;
  now: string;
  /** Processing events locked longer ago than this are returned to pending. */
  leaseMs: number;
}

export interface FormAuthorityOutboxFailure {
  now: string;
  attempts: number;
  availableAt: string;
  lastError: string;
  maxAttempts: number;
}

export interface FormAuthorityDeleteSessionsOptions {
  status?: AuthoritativeSessionRecord["status"];
}

/** Thrown by a store when a published `(formId, version)` already has other content. */
export class FormAuthorityVersionConflictError extends Error {
  constructor(
    readonly formId: string,
    readonly version: string,
  ) {
    super(`Form "${formId}" version "${version}" already exists with different content.`);
    this.name = "FormAuthorityVersionConflictError";
  }
}

export interface FormAuthorityStore {
  saveFormVersion(record: PublishedFormVersion): Promise<void> | void;
  getFormVersion(formId: string, version: string): Promise<PublishedFormVersion | undefined> | PublishedFormVersion | undefined;
  /** Latest published version for a form. */
  getCurrentFormVersion(formId: string): Promise<PublishedFormVersion | undefined> | PublishedFormVersion | undefined;
  /** Optional listing used by hosts to show available forms. */
  listCurrentFormVersions?(): Promise<PublishedFormVersion[]> | PublishedFormVersion[];
  createSession(record: AuthoritativeSessionRecord): Promise<void> | void;
  getSession(sessionId: string): Promise<AuthoritativeSessionRecord | undefined> | AuthoritativeSessionRecord | undefined;
  /**
   * Save an updated session. Implementing optimistic concurrency via
   * `options.expectedRevision` is strongly recommended; returning false means
   * another writer changed the session first. Returning void is treated as
   * success for legacy/simple stores without concurrency control.
   */
  saveSession(
    record: AuthoritativeSessionRecord,
    options?: FormAuthoritySaveSessionOptions,
  ): Promise<boolean | void> | boolean | void;

  /* ---- Optional durable submission/outbox/retention extensions ---- */

  /**
   * Atomically persist the submitted session (expected revision check), the
   * submission record, idempotency key and outbox events. Returns false when
   * the revision no longer matches or the session is already submitted.
   */
  commitSubmission?(
    record: AuthoritativeSessionRecord,
    commit: FormAuthoritySubmissionCommit,
  ): Promise<boolean | void> | boolean | void;
  getSubmission?(sessionId: string): Promise<FormAuthoritySubmissionRecord | undefined> | FormAuthoritySubmissionRecord | undefined;
  claimOutboxEvents?(options: FormAuthorityOutboxClaimOptions): Promise<FormAuthorityOutboxEvent[]> | FormAuthorityOutboxEvent[];
  completeOutboxEvent?(eventId: string, now: string): Promise<void> | void;
  failOutboxEvent?(eventId: string, failure: FormAuthorityOutboxFailure): Promise<void> | void;
  /** Delete sessions last updated before the ISO cutoff. Returns the number removed. */
  deleteSessionsBefore?(
    cutoff: string,
    options?: FormAuthorityDeleteSessionsOptions,
  ): Promise<number> | number;
}

function clone<T>(value: T): T {
  return value === undefined ? value : structuredClone(value);
}

function buildOutboxEvent(
  input: FormAuthorityOutboxEventInput,
  now: string,
): FormAuthorityOutboxEvent {
  return {
    id: input.id ?? crypto.randomUUID(),
    type: input.type,
    sessionId: input.sessionId,
    data: clone(input.data),
    createdAt: now,
    availableAt: input.availableAt ?? now,
    attempts: 0,
    status: "pending",
  };
}

function isDue(availableAt: string, now: string): boolean {
  return Date.parse(availableAt) <= Date.parse(now);
}

function compareTime(a: string, b: string): number {
  return Date.parse(a) - Date.parse(b);
}

/** In-memory store for development, tests and single-process embedded deployments. */
export class MemoryFormAuthorityStore implements FormAuthorityStore {
  private readonly forms = new Map<string, Map<string, PublishedFormVersion>>();
  private readonly currentVersions = new Map<string, string>();
  private readonly sessions = new Map<string, AuthoritativeSessionRecord>();
  private readonly submissions = new Map<string, FormAuthoritySubmissionRecord>();
  private readonly outbox = new Map<string, FormAuthorityOutboxEvent>();

  saveFormVersion(record: PublishedFormVersion): void {
    let versions = this.forms.get(record.formId);
    if (!versions) {
      versions = new Map();
      this.forms.set(record.formId, versions);
    }
    const existing = versions.get(record.version);
    if (existing) {
      if (existing.hash !== record.hash) throw new FormAuthorityVersionConflictError(record.formId, record.version);
      return;
    }
    versions.set(record.version, clone(record));
    this.currentVersions.set(record.formId, record.version);
  }

  getFormVersion(formId: string, version: string): PublishedFormVersion | undefined {
    const record = this.forms.get(formId)?.get(version);
    return record ? clone(record) : undefined;
  }

  getCurrentFormVersion(formId: string): PublishedFormVersion | undefined {
    const version = this.currentVersions.get(formId);
    return version ? this.getFormVersion(formId, version) : undefined;
  }

  listCurrentFormVersions(): PublishedFormVersion[] {
    const list: PublishedFormVersion[] = [];
    for (const formId of this.currentVersions.keys()) {
      const current = this.getCurrentFormVersion(formId);
      if (current) list.push(current);
    }
    return list;
  }

  createSession(record: AuthoritativeSessionRecord): void {
    if (this.sessions.has(record.id)) throw new Error(`Session "${record.id}" already exists.`);
    this.sessions.set(record.id, clone(record));
  }

  getSession(sessionId: string): AuthoritativeSessionRecord | undefined {
    const record = this.sessions.get(sessionId);
    return record ? clone(record) : undefined;
  }

  saveSession(record: AuthoritativeSessionRecord, options?: FormAuthoritySaveSessionOptions): boolean {
    const existing = this.sessions.get(record.id);
    if (options?.expectedRevision !== undefined) {
      if (!existing || existing.revision !== options.expectedRevision) return false;
    }
    this.sessions.set(record.id, clone(record));
    return true;
  }

  commitSubmission(record: AuthoritativeSessionRecord, commit: FormAuthoritySubmissionCommit): boolean {
    const existing = this.sessions.get(record.id);
    if (!existing || existing.revision !== commit.expectedRevision || existing.status === "submitted") return false;
    this.sessions.set(record.id, clone(record));
    this.submissions.set(commit.submission.sessionId, clone(commit.submission));
    const now = commit.submission.submittedAt;
    for (const input of commit.outbox ?? []) {
      const event = buildOutboxEvent(input, now);
      this.outbox.set(event.id, event);
    }
    return true;
  }

  getSubmission(sessionId: string): FormAuthoritySubmissionRecord | undefined {
    const record = this.submissions.get(sessionId);
    return record ? clone(record) : undefined;
  }

  claimOutboxEvents(options: FormAuthorityOutboxClaimOptions): FormAuthorityOutboxEvent[] {
    const nowMs = Date.parse(options.now);
    const leaseCutoff = nowMs - options.leaseMs;
    for (const event of this.outbox.values()) {
      if (event.status === "processing" && event.lockedAt && Date.parse(event.lockedAt) <= leaseCutoff) {
        event.status = "pending";
        delete event.lockedAt;
      }
    }
    const due = [...this.outbox.values()]
      .filter((event) => event.status === "pending" && isDue(event.availableAt, options.now))
      .sort((a, b) => compareTime(a.availableAt, b.availableAt) || compareTime(a.createdAt, b.createdAt) || a.id.localeCompare(b.id))
      .slice(0, Math.max(0, options.limit));
    for (const event of due) {
      event.status = "processing";
      event.lockedAt = options.now;
      event.attempts += 1;
    }
    return due.map(clone);
  }

  completeOutboxEvent(eventId: string, now: string): void {
    const event = this.outbox.get(eventId);
    if (!event) return;
    event.status = "delivered";
    event.deliveredAt = now;
    delete event.lockedAt;
    delete event.lastError;
  }

  failOutboxEvent(eventId: string, failure: FormAuthorityOutboxFailure): void {
    const event = this.outbox.get(eventId);
    if (!event) return;
    event.attempts = failure.attempts;
    event.lastError = failure.lastError;
    delete event.lockedAt;
    if (failure.attempts >= failure.maxAttempts) {
      event.status = "failed";
    } else {
      event.status = "pending";
      event.availableAt = failure.availableAt;
    }
  }

  deleteSessionsBefore(cutoff: string, options: FormAuthorityDeleteSessionsOptions = {}): number {
    const cutoffMs = Date.parse(cutoff);
    let removed = 0;
    for (const [id, session] of this.sessions) {
      if (options.status && session.status !== options.status) continue;
      if (Date.parse(session.updatedAt) < cutoffMs) {
        this.sessions.delete(id);
        removed += 1;
      }
    }
    return removed;
  }
}
