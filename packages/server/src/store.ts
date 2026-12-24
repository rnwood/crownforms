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

export interface FormAuthorityRetentionRollup {
  day: string;
  formId: string;
  count: number;
}

export interface FormAuthorityAdminCounts {
  forms: number;
  sessionsTotal: number;
  sessionsDraft: number;
  sessionsSubmitted: number;
  submissions: number;
  outboxPending: number;
  outboxProcessing: number;
  outboxDelivered: number;
  outboxFailed: number;
}

export interface FormAuthoritySessionSummary {
  id: string;
  formId: string;
  formVersion: string;
  ownerId: string;
  status: AuthoritativeSessionRecord["status"];
  revision: number;
  phase: AuthoritativeSessionRecord["phase"];
  createdAt: string;
  updatedAt: string;
  submittedAt?: string;
}

export interface FormAuthorityListResult<T> {
  items: T[];
  total: number;
}

export interface FormAuthorityListSubmissionsOptions {
  formId?: string;
  limit?: number;
  offset?: number;
}

export interface FormAuthorityListSessionsOptions {
  status?: AuthoritativeSessionRecord["status"];
  limit?: number;
  offset?: number;
}

export interface FormAuthorityListOutboxOptions {
  status?: FormAuthorityOutboxEvent["status"];
  limit?: number;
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
  /** Optional: all published versions for a form (newest first). */
  listFormVersions?(formId: string): Promise<PublishedFormVersion[]> | PublishedFormVersion[];
  /** Optional: move the current-version pointer to an existing immutable version. */
  setCurrentFormVersion?(formId: string, version: string, updatedAt: string): Promise<boolean> | boolean;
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
  /** Enqueue a standalone event (for example a webhook-driven payment action). Duplicate explicit IDs are idempotent. */
  enqueueOutboxEvent?(input: FormAuthorityOutboxEventInput, now: string): Promise<FormAuthorityOutboxEvent> | FormAuthorityOutboxEvent;
  completeOutboxEvent?(eventId: string, now: string): Promise<void> | void;
  failOutboxEvent?(eventId: string, failure: FormAuthorityOutboxFailure): Promise<void> | void;
  /** Delete sessions last updated before the ISO cutoff. Returns the number removed. */
  deleteSessionsBefore?(
    cutoff: string,
    options?: FormAuthorityDeleteSessionsOptions,
  ): Promise<number> | number;
  /**
   * Summarise raw submissions older than cutoff by submitted day and form,
   * used to record retention rollups before submissions are pruned.
   */
  summarizeSubmissionsBefore?(
    cutoff: string,
  ): Promise<FormAuthorityRetentionRollup[]> | FormAuthorityRetentionRollup[];
  /** Delete raw submission records submitted before the ISO cutoff. Returns the number removed. */
  deleteSubmissionsBefore?(cutoff: string): Promise<number> | number;

  /* ---- Optional host administration queries ---- */

  listSubmissions?(
    options?: FormAuthorityListSubmissionsOptions,
  ): Promise<FormAuthorityListResult<FormAuthoritySubmissionRecord>> | FormAuthorityListResult<FormAuthoritySubmissionRecord>;
  listSessions?(
    options?: FormAuthorityListSessionsOptions,
  ): Promise<FormAuthorityListResult<FormAuthoritySessionSummary>> | FormAuthorityListResult<FormAuthoritySessionSummary>;
  listOutboxEvents?(
    options?: FormAuthorityListOutboxOptions,
  ): Promise<FormAuthorityOutboxEvent[]> | FormAuthorityOutboxEvent[];
  /** Reset a failed event to pending with zero attempts and available now. */
  retryOutboxEvent?(eventId: string, now: string): Promise<boolean> | boolean;
  getAdminCounts?(): Promise<FormAuthorityAdminCounts> | FormAuthorityAdminCounts;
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

  listFormVersions(formId: string): PublishedFormVersion[] {
    const versions = this.forms.get(formId);
    if (!versions) return [];
    return [...versions.values()]
      .map(clone)
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.version.localeCompare(b.version));
  }

  setCurrentFormVersion(formId: string, version: string, _updatedAt: string): boolean {
    if (!this.forms.get(formId)?.has(version)) return false;
    this.currentVersions.set(formId, version);
    return true;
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

  enqueueOutboxEvent(input: FormAuthorityOutboxEventInput, now: string): FormAuthorityOutboxEvent {
    const id = input.id ?? crypto.randomUUID();
    const existing = this.outbox.get(id);
    if (existing) return clone(existing);
    const event = buildOutboxEvent({ ...input, id }, now);
    this.outbox.set(event.id, event);
    return clone(event);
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

  summarizeSubmissionsBefore(cutoff: string): FormAuthorityRetentionRollup[] {
    const cutoffMs = Date.parse(cutoff);
    const buckets = new Map<string, FormAuthorityRetentionRollup>();
    for (const submission of this.submissions.values()) {
      if (Date.parse(submission.submittedAt) >= cutoffMs) continue;
      const day = submission.submittedAt.slice(0, 10);
      const key = `${day}::${submission.formId}`;
      const existing = buckets.get(key);
      if (existing) existing.count += 1;
      else buckets.set(key, { day, formId: submission.formId, count: 1 });
    }
    return [...buckets.values()];
  }

  deleteSubmissionsBefore(cutoff: string): number {
    const cutoffMs = Date.parse(cutoff);
    let removed = 0;
    for (const [sessionId, submission] of this.submissions) {
      if (Date.parse(submission.submittedAt) < cutoffMs) {
        this.submissions.delete(sessionId);
        removed += 1;
      }
    }
    return removed;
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

  listSubmissions(options: FormAuthorityListSubmissionsOptions = {}): FormAuthorityListResult<FormAuthoritySubmissionRecord> {
    const filtered = [...this.submissions.values()]
      .filter((submission) => !options.formId || submission.formId === options.formId)
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt) || a.sessionId.localeCompare(b.sessionId));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const limit = Math.max(0, Math.floor(options.limit ?? 50));
    return { items: filtered.slice(offset, offset + limit).map(clone), total: filtered.length };
  }

  listSessions(options: FormAuthorityListSessionsOptions = {}): FormAuthorityListResult<FormAuthoritySessionSummary> {
    const filtered = [...this.sessions.values()]
      .filter((session) => !options.status || session.status === options.status)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
      .map((session): FormAuthoritySessionSummary => ({
        id: session.id,
        formId: session.formId,
        formVersion: session.formVersion,
        ownerId: session.ownerId,
        status: session.status,
        revision: session.revision,
        phase: session.phase,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        ...(session.submittedAt ? { submittedAt: session.submittedAt } : {}),
      }));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const limit = Math.max(0, Math.floor(options.limit ?? 50));
    return { items: clone(filtered.slice(offset, offset + limit)), total: filtered.length };
  }

  listOutboxEvents(options: FormAuthorityListOutboxOptions = {}): FormAuthorityOutboxEvent[] {
    const limit = Math.max(0, Math.floor(options.limit ?? 100));
    return [...this.outbox.values()]
      .filter((event) => !options.status || event.status === options.status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
      .slice(0, limit)
      .map(clone);
  }

  retryOutboxEvent(eventId: string, now: string): boolean {
    const event = this.outbox.get(eventId);
    if (!event || event.status !== "failed") return false;
    event.status = "pending";
    event.attempts = 0;
    event.availableAt = now;
    delete event.lockedAt;
    delete event.deliveredAt;
    delete event.lastError;
    return true;
  }

  getAdminCounts(): FormAuthorityAdminCounts {
    const counts: FormAuthorityAdminCounts = {
      forms: this.currentVersions.size,
      sessionsTotal: this.sessions.size,
      sessionsDraft: 0,
      sessionsSubmitted: 0,
      submissions: this.submissions.size,
      outboxPending: 0,
      outboxProcessing: 0,
      outboxDelivered: 0,
      outboxFailed: 0,
    };
    for (const session of this.sessions.values()) {
      if (session.status === "draft") counts.sessionsDraft += 1;
      else counts.sessionsSubmitted += 1;
    }
    for (const event of this.outbox.values()) {
      if (event.status === "pending") counts.outboxPending += 1;
      else if (event.status === "processing") counts.outboxProcessing += 1;
      else if (event.status === "delivered") counts.outboxDelivered += 1;
      else if (event.status === "failed") counts.outboxFailed += 1;
    }
    return counts;
  }
}
