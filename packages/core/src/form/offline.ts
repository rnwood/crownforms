import type { FormFileValue } from "./model/types";

/** Local-only file reference id prefix used while a form is offline. */
export const OFFLINE_FILE_PREFIX = "offline:";

export interface OfflineKeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function createMemoryOfflineStorage(initial: Record<string, string> = {}): OfflineKeyValueStorage {
  const values = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

function safeParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function randomId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface OfflineAttachmentRef {
  /** Local reference id (starts with `offline:`). */
  id: string;
  name: string;
  size: number;
  type: string;
  fieldKey?: string;
}

export type OfflineSubmissionStatus = "pending" | "syncing" | "synced" | "conflict" | "failed";

export interface OfflineSubmissionConflict {
  code: string;
  message: string;
  details?: unknown;
}

export interface OfflineQueuedSubmission {
  /** Client-generated idempotency key sent as `clientSubmissionId`. */
  id: string;
  formId: string;
  /** Original online session id, when the offline submission came from a server draft. */
  sessionId?: string;
  formVersion?: string;
  definitionHash?: string;
  values: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  queuedAt?: string;
  deviceId?: string;
  status: OfflineSubmissionStatus;
  attempts: number;
  nextAttemptAt?: string;
  lastError?: string;
  reference?: string;
  replayed?: boolean;
  syncedAt?: string;
  conflict?: OfflineSubmissionConflict;
}

export interface EnqueueOfflineSubmissionInput {
  id?: string;
  formId: string;
  sessionId?: string;
  values: Record<string, unknown>;
  formVersion?: string;
  definitionHash?: string;
  queuedAt?: string;
  deviceId?: string;
  now?: Date;
}

/**
 * Durable browser-side queue for submissions captured offline. Metadata lives in
 * key/value storage (localStorage); attachment bytes are kept separately by the
 * caller's blob store. Idempotent: enqueueing with an existing id updates the
 * pending record instead of creating a duplicate.
 */
export class OfflineSubmissionQueue {
  readonly storageKey: string;

  constructor(
    private readonly storage: OfflineKeyValueStorage,
    options: { key?: string } = {},
  ) {
    this.storageKey = options.key ?? "crownforms:offline:submissions:v1";
  }

  list(): OfflineQueuedSubmission[] {
    const parsed = safeParse<unknown>(this.storage.getItem(this.storageKey), []);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is OfflineQueuedSubmission =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as OfflineQueuedSubmission).id === "string" &&
        typeof (item as OfflineQueuedSubmission).formId === "string" &&
        typeof (item as OfflineQueuedSubmission).values === "object",
    );
  }

  get(id: string): OfflineQueuedSubmission | undefined {
    return this.list().find((item) => item.id === id);
  }

  pendingCount(): number {
    return this.list().filter((item) => item.status === "pending" || item.status === "syncing" || item.status === "failed")
      .length;
  }

  private write(items: OfflineQueuedSubmission[]): void {
    this.storage.setItem(this.storageKey, JSON.stringify(items));
  }

  private update(id: string, patch: Partial<OfflineQueuedSubmission>): OfflineQueuedSubmission | undefined {
    const items = this.list();
    const index = items.findIndex((item) => item.id === id);
    if (index < 0) return undefined;
    const next = { ...items[index]!, ...patch };
    items[index] = next;
    this.write(items);
    return next;
  }

  enqueue(input: EnqueueOfflineSubmissionInput): OfflineQueuedSubmission {
    const now = (input.now ?? new Date()).toISOString();
    const items = this.list();
    const id = input.id?.trim() || `offline-${randomId()}`;
    const existing = items.find((item) => item.id === id);
    const record: OfflineQueuedSubmission = {
      id,
      formId: input.formId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.formVersion ? { formVersion: input.formVersion } : {}),
      ...(input.definitionHash ? { definitionHash: input.definitionHash } : {}),
      values: JSON.parse(JSON.stringify(input.values ?? {})) as Record<string, unknown>,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(input.queuedAt ? { queuedAt: input.queuedAt } : {}),
      ...(input.deviceId ? { deviceId: input.deviceId } : {}),
      status: "pending",
      attempts: existing?.attempts ?? 0,
    };
    if (existing) items[items.indexOf(existing)] = record;
    else items.push(record);
    this.write(items);
    return record;
  }

  markSyncing(id: string, now = new Date()): OfflineQueuedSubmission | undefined {
    return this.update(id, {
      status: "syncing",
      updatedAt: now.toISOString(),
      lastError: undefined,
      nextAttemptAt: undefined,
    });
  }

  markSynced(id: string, info: { reference?: string; replayed?: boolean } = {}, now = new Date()): OfflineQueuedSubmission | undefined {
    return this.update(id, {
      status: "synced",
      updatedAt: now.toISOString(),
      syncedAt: now.toISOString(),
      ...(info.reference ? { reference: info.reference } : {}),
      ...(info.replayed !== undefined ? { replayed: info.replayed } : {}),
      conflict: undefined,
      lastError: undefined,
      nextAttemptAt: undefined,
    });
  }

  markConflict(id: string, conflict: OfflineSubmissionConflict, now = new Date()): OfflineQueuedSubmission | undefined {
    return this.update(id, {
      status: "conflict",
      updatedAt: now.toISOString(),
      conflict,
      lastError: conflict.message,
      nextAttemptAt: undefined,
    });
  }

  markFailed(
    id: string,
    error: string,
    options: { now?: Date; baseDelayMs?: number; maxDelayMs?: number } = {},
  ): OfflineQueuedSubmission | undefined {
    const item = this.get(id);
    if (!item) return undefined;
    const now = options.now ?? new Date();
    const attempts = item.attempts + 1;
    const base = options.baseDelayMs ?? 5_000;
    const max = options.maxDelayMs ?? 5 * 60_000;
    const delay = Math.min(max, base * 2 ** Math.max(0, attempts - 1));
    return this.update(id, {
      status: "failed",
      updatedAt: now.toISOString(),
      attempts,
      lastError: error,
      nextAttemptAt: new Date(now.getTime() + delay).toISOString(),
    });
  }

  /** Return a conflicted item to the queue (for example after the user chooses to retry). */
  retry(id: string, now = new Date()): OfflineQueuedSubmission | undefined {
    return this.update(id, {
      status: "pending",
      updatedAt: now.toISOString(),
      lastError: undefined,
      conflict: undefined,
      nextAttemptAt: undefined,
    });
  }

  remove(id: string): boolean {
    const items = this.list();
    const next = items.filter((item) => item.id !== id);
    if (next.length === items.length) return false;
    this.write(next);
    return true;
  }

  clearSynced(): number {
    const items = this.list();
    const next = items.filter((item) => item.status !== "synced");
    const removed = items.length - next.length;
    if (removed > 0) this.write(next);
    return removed;
  }
}

/* -------------------------------------------------------------------------- */
/* Attachment helpers                                                         */
/* -------------------------------------------------------------------------- */

export function isOfflineFileMetadata(value: unknown): value is FormFileValue & { id: string } {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { id?: unknown }).id === "string" &&
    (value as { id: string }).id.startsWith(OFFLINE_FILE_PREFIX)
  );
}

/** Find every `{ id: "offline:..." }` file reference in a nested values tree. */
export function collectOfflineAttachments(values: unknown): OfflineAttachmentRef[] {
  const found = new Map<string, OfflineAttachmentRef>();
  const visit = (value: unknown, fieldKey?: string): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, fieldKey);
      return;
    }
    if (!value || typeof value !== "object") return;
    if (isOfflineFileMetadata(value)) {
      const record = value as { id: string; name?: unknown; size?: unknown; type?: unknown };
      found.set(record.id, {
        id: record.id,
        name: typeof record.name === "string" ? record.name : record.id,
        size: typeof record.size === "number" ? record.size : 0,
        type: typeof record.type === "string" ? record.type : "",
        ...(fieldKey ? { fieldKey } : {}),
      });
      return;
    }
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) visit(child, key);
  };
  visit(values);
  return [...found.values()];
}

/** Replace local file references with server upload metadata, preserving shape. */
export function replaceOfflineAttachments(
  values: unknown,
  replacements: Map<string, FormFileValue> | Record<string, FormFileValue>,
): unknown {
  const lookup = (id: string): FormFileValue | undefined =>
    replacements instanceof Map ? replacements.get(id) : replacements[id];
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === "object") {
      if (isOfflineFileMetadata(value)) {
        const replacement = lookup((value as { id: string }).id);
        return replacement ? { ...replacement } : value;
      }
      const output: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) output[key] = visit(child);
      return output;
    }
    return value;
  };
  return visit(values);
}

/* -------------------------------------------------------------------------- */
/* Local drafts                                                               */
/* -------------------------------------------------------------------------- */

export interface OfflineDraftRecord {
  formId: string;
  savedAt: string;
  values: Record<string, unknown>;
  sessionId?: string;
  formVersion?: string;
  definitionHash?: string;
}

const DRAFT_PREFIX = "crownforms:offline:draft:";

export function saveOfflineDraft(
  storage: OfflineKeyValueStorage,
  draft: Omit<OfflineDraftRecord, "savedAt"> & { savedAt?: string },
): OfflineDraftRecord {
  const record: OfflineDraftRecord = {
    ...draft,
    values: JSON.parse(JSON.stringify(draft.values ?? {})) as Record<string, unknown>,
    savedAt: draft.savedAt ?? new Date().toISOString(),
  };
  storage.setItem(`${DRAFT_PREFIX}${draft.formId}`, JSON.stringify(record));
  return record;
}

export function loadOfflineDraft(storage: OfflineKeyValueStorage, formId: string): OfflineDraftRecord | undefined {
  const parsed = safeParse<OfflineDraftRecord | null>(storage.getItem(`${DRAFT_PREFIX}${formId}`), null);
  if (!parsed || typeof parsed !== "object" || typeof parsed.formId !== "string") return undefined;
  return parsed;
}

export function clearOfflineDraft(storage: OfflineKeyValueStorage, formId: string): void {
  storage.removeItem(`${DRAFT_PREFIX}${formId}`);
}

/* -------------------------------------------------------------------------- */
/* Sync                                                                       */
/* -------------------------------------------------------------------------- */

export interface OfflineSyncSubmitInput {
  clientSubmissionId: string;
  formId: string;
  values: Record<string, unknown>;
  formVersion?: string;
  definitionHash?: string;
  queuedAt?: string;
  deviceId?: string;
}

export interface OfflineSyncSubmitResult {
  reference?: string;
  replayed?: boolean;
}

export interface OfflineSyncOptions {
  queue: OfflineSubmissionQueue;
  /** Load locally stored bytes for an offline attachment id. */
  loadAttachment: (id: string) => Promise<Uint8Array | undefined> | Uint8Array | undefined;
  /** Upload bytes to the host upload endpoint and return trusted metadata. */
  uploadAttachment: (attachment: OfflineAttachmentRef, data: Uint8Array) => Promise<FormFileValue>;
  /** Submit the fully materialised payload through the idempotent offline endpoint. */
  submitOffline: (input: OfflineSyncSubmitInput) => Promise<OfflineSyncSubmitResult>;
  /** Optional blob cleanup after a successful sync. */
  deleteAttachment?: (id: string) => Promise<void> | void;
  isOnline?: () => boolean;
  now?: () => Date;
  /** Maximum queue items to process in one pass (default 20). */
  limit?: number;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
}

export interface OfflineSyncItemResult {
  id: string;
  status: "synced" | "conflict" | "failed" | "skipped";
  reference?: string;
  error?: string;
  code?: string;
}

export interface OfflineSyncSummary {
  synced: number;
  conflicts: number;
  failed: number;
  skipped: number;
  items: OfflineSyncItemResult[];
}

function errorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function errorDetails(error: unknown): unknown {
  if (!error || typeof error !== "object") return undefined;
  return (error as { details?: unknown }).details;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Flush due offline submissions. Idempotent replays are marked synced; version
 * or payload conflicts are kept in the queue as `conflict` for user review and
 * never auto-overwritten. Network/5xx failures use capped exponential backoff.
 */
export async function syncOfflineQueue(options: OfflineSyncOptions): Promise<OfflineSyncSummary> {
  const summary: OfflineSyncSummary = { synced: 0, conflicts: 0, failed: 0, skipped: 0, items: [] };
  const online = options.isOnline ?? (() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  if (!online()) {
    const pending = options.queue.pendingCount();
    summary.skipped = pending;
    return summary;
  }
  const now = options.now ?? (() => new Date());
  const items = options.queue.list();
  const limit = options.limit ?? 20;
  let processed = 0;
  for (const item of items) {
    if (processed >= limit) break;
    if (!["pending", "syncing", "failed"].includes(item.status)) continue;
    const currentNow = now();
    if (item.status === "failed" && item.nextAttemptAt && new Date(item.nextAttemptAt).getTime() > currentNow.getTime()) continue;
    processed += 1;
    options.queue.markSyncing(item.id, currentNow);
    try {
      const attachments = collectOfflineAttachments(item.values);
      const replacements = new Map<string, FormFileValue>();
      for (const attachment of attachments) {
        const data = await options.loadAttachment(attachment.id);
        if (!data) {
          throw Object.assign(new Error(`Attachment "${attachment.name}" is missing from this device.`), {
            status: 409,
            code: "offline_attachment_missing",
          });
        }
        replacements.set(attachment.id, await options.uploadAttachment(attachment, data));
      }
      const values = replaceOfflineAttachments(item.values, replacements) as Record<string, unknown>;
      const result = await options.submitOffline({
        clientSubmissionId: item.id,
        formId: item.formId,
        values,
        ...(item.formVersion ? { formVersion: item.formVersion } : {}),
        ...(item.definitionHash ? { definitionHash: item.definitionHash } : {}),
        ...(item.queuedAt ? { queuedAt: item.queuedAt } : {}),
        ...(item.deviceId ? { deviceId: item.deviceId } : {}),
      });
      options.queue.markSynced(item.id, { ...(result.reference ? { reference: result.reference } : {}), ...(result.replayed !== undefined ? { replayed: result.replayed } : {}) }, now());
      for (const attachment of attachments) {
        try {
          await options.deleteAttachment?.(attachment.id);
        } catch {
          // Blob cleanup is best effort after a successful sync.
        }
      }
      summary.synced += 1;
      summary.items.push({ id: item.id, status: "synced", ...(result.reference ? { reference: result.reference } : {}) });
    } catch (error) {
      const status = errorStatus(error);
      const code = errorCode(error) ?? (status === 409 || status === 422 ? "offline_conflict" : "offline_sync_failed");
      const message = errorMessage(error);
      if (status === 409 || status === 422) {
        options.queue.markConflict(item.id, { code, message, ...(errorDetails(error) !== undefined ? { details: errorDetails(error) } : {}) }, now());
        summary.conflicts += 1;
        summary.items.push({ id: item.id, status: "conflict", error: message, code });
      } else {
        options.queue.markFailed(item.id, message, {
          now: now(),
          ...(options.baseRetryDelayMs !== undefined ? { baseDelayMs: options.baseRetryDelayMs } : {}),
          ...(options.maxRetryDelayMs !== undefined ? { maxDelayMs: options.maxRetryDelayMs } : {}),
        });
        summary.failed += 1;
        summary.items.push({ id: item.id, status: "failed", error: message, code });
      }
    }
  }
  return summary;
}
