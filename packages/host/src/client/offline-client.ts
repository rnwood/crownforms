import {
  OFFLINE_FILE_PREFIX,
  OfflineSubmissionQueue,
  allowOtherBaseKey,
  clearOfflineDraft,
  collectOfflineAttachments,
  createFormAuthorityClient,
  fieldDomId,
  FormAuthorityClientError,
  isEmptyFieldValue,
  otherFieldKey,
  saveOfflineDraft,
  syncOfflineQueue,
  type AuthoritativeFieldView,
  type AuthoritativeOfflineSubmissionInput,
  type AuthoritativeOfflineSubmissionResponse,
  type AuthoritativeSessionResponse,
  type AuthoritativeViewState,
  type FormAuthorityClient,
  type FormFileValue,
  type FormSummaryRow,
  type OfflineAttachmentRef,
  type OfflineKeyValueStorage,
  type OfflineSyncSummary,
} from "@crownforms/core";
import { createUploadsAdapter } from "./upload-client";
import { createOfflineBlobStore, type OfflineBlobStore } from "./offline-storage";

function randomId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function createSafeStorage(): OfflineKeyValueStorage {
  try {
    const storage = window.localStorage;
    const probe = "__crownforms_offline_probe__";
    storage.setItem(probe, "1");
    storage.removeItem(probe);
    return storage;
  } catch {
    const memory = new Map<string, string>();
    return {
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => {
        memory.set(key, value);
      },
      removeItem: (key) => {
        memory.delete(key);
      },
    };
  }
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isBrowserOnline(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine !== false;
}

function isNetworkFailure(error: unknown): boolean {
  return error instanceof FormAuthorityClientError && error.status === 0;
}

/* -------------------------------------------------------------------------- */
/* Offline uploads                                                            */
/* -------------------------------------------------------------------------- */

type UploadAdapter = NonNullable<ReturnType<typeof createUploadsAdapter>>;

export interface OfflineUploadsHandle {
  adapter: UploadAdapter | null;
  uploadStoredAttachment(attachment: OfflineAttachmentRef, data: Uint8Array): Promise<FormFileValue>;
}

export function createOfflineUploadsAdapter(options: {
  baseUrl: string;
  enabled?: boolean;
  maxBytes?: number;
  blobStore: OfflineBlobStore;
  isOnline?: () => boolean;
}): OfflineUploadsHandle {
  const real = createUploadsAdapter({
    baseUrl: options.baseUrl,
    enabled: options.enabled,
    ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
  });
  const isOnline = options.isOnline ?? isBrowserOnline;
  const uploadStoredAttachment = async (
    attachment: OfflineAttachmentRef,
    data: Uint8Array,
  ): Promise<FormFileValue> => {
    if (!real) throw new Error("File uploads are not enabled on this host.");
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    const file = new File([copy.buffer], attachment.name, { type: attachment.type || "application/octet-stream" });
    return real.upload(file);
  };
  if (!real) return { adapter: null, uploadStoredAttachment };
  const adapter: UploadAdapter = {
    enabled: true,
    ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
    async upload(file: File): Promise<FormFileValue> {
      if (isOnline()) {
        try {
          return await real.upload(file);
        } catch (error) {
          if (isOnline()) throw error;
          // Connection dropped mid-request: fall through and capture locally.
        }
      }
      const id = `${OFFLINE_FILE_PREFIX}${randomId()}`;
      const data = new Uint8Array(await file.arrayBuffer());
      await options.blobStore.put(id, data);
      return { id, name: file.name, size: data.byteLength, type: file.type };
    },
    async remove(file: FormFileValue): Promise<void> {
      if (file.id.startsWith(OFFLINE_FILE_PREFIX)) {
        await options.blobStore.delete(file.id);
        return;
      }
      await real.remove?.(file);
    },
  };
  return { adapter, uploadStoredAttachment };
}

/* -------------------------------------------------------------------------- */
/* Cached view helpers                                                        */
/* -------------------------------------------------------------------------- */

function allVisibleFields(view: AuthoritativeViewState): AuthoritativeFieldView[] {
  const output: AuthoritativeFieldView[] = [];
  const visit = (fields: AuthoritativeFieldView[]): void => {
    for (const field of fields) {
      if (!field.visible) continue;
      output.push(field);
      if (field.children?.length) visit(field.children);
    }
  };
  for (const section of view.sections) if (section.visible) visit(section.fields);
  return output;
}

function findField(view: AuthoritativeViewState, key: string): AuthoritativeFieldView | undefined {
  let found: AuthoritativeFieldView | undefined;
  const visit = (fields: AuthoritativeFieldView[]): void => {
    for (const field of fields) {
      if (found) return;
      if (field.key === key) {
        found = field;
        return;
      }
      if (field.children?.length) visit(field.children);
      for (const instance of field.instances ?? []) visit(instance.fields);
    }
  };
  for (const section of view.sections) visit(section.fields);
  return found;
}

function collectValuesFromView(view: AuthoritativeViewState): Record<string, unknown> {
  const values: Record<string, unknown> = cloneJson(view.values ?? {});
  const visit = (fields: AuthoritativeFieldView[]): void => {
    for (const field of fields) {
      if (!field.visible) continue;
      if (field.type === "group") {
        visit(field.children ?? []);
        continue;
      }
      if (field.type === "repeater") {
        if (Array.isArray(view.values?.[field.key])) values[field.key] = cloneJson(view.values[field.key]);
        continue;
      }
      if (["html", "static", "heading", "divider", "button", "hidden"].includes(field.type)) continue;
      if (field.value !== undefined) values[field.key] = cloneJson(field.value);
      if (field.allowOther && field.otherValue !== undefined) {
        values[otherFieldKey(field.key)] = field.otherValue;
      }
    }
  };
  for (const section of view.sections) if (section.visible) visit(section.fields);
  return values;
}

function applyOptimisticChanges(view: AuthoritativeViewState, changes: Record<string, unknown>): void {
  if (!view.values) view.values = {};
  for (const [key, value] of Object.entries(changes)) {
    view.values[key] = cloneJson(value);
    const baseKey = allowOtherBaseKey(key);
    if (baseKey) {
      const field = findField(view, baseKey);
      if (field) field.otherValue = typeof value === "string" ? value : "";
      continue;
    }
    const field = findField(view, key);
    if (field) {
      field.value = cloneJson(value);
      field.errors = [];
      if (field.type === "repeater" && Array.isArray(value)) {
        // Optimistic repeater updates are reflected in view.values; instance views
        // are regenerated by the server when pending commands are replayed.
      }
    }
  }
  view.errors = (view.errors ?? []).filter((error) => !(error.fieldKey in changes) && !(error.key in changes));
}

function optionLabel(field: AuthoritativeFieldView, raw: unknown): string | undefined {
  const choices = field.options ?? [];
  const match = choices.find((choice) => String(choice.value) === String(raw));
  return match?.label;
}

function summaryValue(field: AuthoritativeFieldView, raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  if (Array.isArray(raw)) {
    if (raw.length === 0) return "";
    return raw
      .map((item) => optionLabel(field, item) ?? (item && typeof item === "object" ? JSON.stringify(item) : String(item)))
      .join(", ");
  }
  if (typeof raw === "boolean") return raw ? "Yes" : "No";
  if (typeof raw === "object") {
    const values = Object.values(raw as Record<string, unknown>).filter((value) => value !== "" && value !== null && value !== undefined);
    return values.length > 0 ? values.map(String).join(", ") : "";
  }
  return optionLabel(field, raw) ?? String(raw);
}

function buildOfflineSummary(view: AuthoritativeViewState): FormSummaryRow[] {
  const rows: FormSummaryRow[] = [];
  const visit = (fields: AuthoritativeFieldView[], sectionId: string, sectionTitle: string): void => {
    for (const field of fields) {
      if (!field.visible) continue;
      if (field.type === "group") {
        visit(field.children ?? [], sectionId, sectionTitle);
        continue;
      }
      if (field.type === "repeater") {
        for (const [index, instance] of (field.instances ?? []).entries()) {
          for (const child of instance.fields) {
            if (!child.visible) continue;
            const display = summaryValue(child, child.value);
            if (display) {
              rows.push({
                key: `${field.key}.${index}.${child.key}`,
                label: child.label || child.key,
                value: display,
                sectionId,
                sectionTitle,
                targetId: fieldDomId(child.key),
              });
            }
          }
        }
        continue;
      }
      if (["html", "static", "heading", "divider", "button", "hidden"].includes(field.type)) continue;
      const display = summaryValue(field, field.value);
      if (!display) continue;
      rows.push({
        key: field.key,
        label: field.label || field.key,
        value: display,
        sectionId,
        sectionTitle,
        targetId: fieldDomId(field.key),
      });
    }
  };
  for (const section of view.sections) {
    if (!section.visible) continue;
    visit(section.fields, section.id, section.title);
  }
  return rows;
}

function validateOfflineSection(view: AuthoritativeViewState): AuthoritativeViewState["errors"] {
  const section = view.sections.find((candidate) => candidate.id === view.sectionId && candidate.visible);
  const errors: AuthoritativeViewState["errors"] = [];
  const visit = (fields: AuthoritativeFieldView[]): void => {
    for (const field of fields) {
      if (!field.visible) continue;
      if (field.type === "group") {
        visit(field.children ?? []);
        continue;
      }
      if (field.type === "repeater") continue;
      if (["html", "static", "heading", "divider", "button", "hidden", "calculated"].includes(field.type)) continue;
      const missing = field.required && (field.type === "checkbox" ? field.value !== true : isEmptyFieldValue(field.value));
      if (missing) {
        const message = `Enter ${field.label || field.key}`;
        field.errors = [message];
        errors.push({
          key: field.key,
          fieldKey: field.key,
          message,
          sectionId: section?.id ?? "",
          sectionTitle: section?.title ?? "",
          targetId: fieldDomId(field.key),
        });
      } else {
        field.errors = [];
      }
    }
  };
  if (section) visit(section.fields);
  return errors;
}

/* -------------------------------------------------------------------------- */
/* Offline-capable authority client                                           */
/* -------------------------------------------------------------------------- */

export interface OfflineClientState {
  online: boolean;
  pending: number;
  syncing: boolean;
  lastSummary?: OfflineSyncSummary;
  lastError?: string;
}

export interface OfflineCapableClient extends FormAuthorityClient {
  readonly queue: OfflineSubmissionQueue;
  readonly blobStore: OfflineBlobStore;
  getState(): OfflineClientState;
  subscribe(listener: (state: OfflineClientState) => void): () => void;
  sync(): Promise<OfflineSyncSummary>;
  submitOffline(formId: string, input: AuthoritativeOfflineSubmissionInput): Promise<AuthoritativeOfflineSubmissionResponse>;
  dispose(): void;
}

export interface CreateOfflineClientOptions {
  baseUrl: string;
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
  fetch?: typeof fetch;
  storage?: OfflineKeyValueStorage;
  queue?: OfflineSubmissionQueue;
  blobStore?: OfflineBlobStore;
  uploadStoredAttachment?: (attachment: OfflineAttachmentRef, data: Uint8Array) => Promise<FormFileValue>;
  deviceId?: string;
  now?: () => Date;
  autoSync?: boolean;
  isOnline?: () => boolean;
}

export interface OfflineClientOptions extends CreateOfflineClientOptions {
  /** Base URL for `/v1/uploads` when uploading queued attachments. */
  uploadsBaseUrl?: string;
  uploadsEnabled?: boolean;
  uploadsMaxBytes?: number;
}

type PendingCommand =
  | { type: "inputs"; changes: Record<string, unknown>; at: string }
  | { type: "navigate"; action: "next" | "previous" | "goToStage"; targetStageId?: string; at: string };

export function createOfflineCapableClient(options: OfflineClientOptions): OfflineCapableClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const storage = options.storage ?? createSafeStorage();
  const blobStore = options.blobStore ?? createOfflineBlobStore();
  const queue = options.queue ?? new OfflineSubmissionQueue(storage);
  const now = options.now ?? (() => new Date());
  const isOnlineOverride = options.isOnline;
  const onlineNow = (): boolean => (isOnlineOverride ? isOnlineOverride() : isBrowserOnline());
  const deviceId = options.deviceId ?? `device-${randomId()}`;
  const real = createFormAuthorityClient({
    baseUrl,
    ...(options.headers ? { headers: options.headers } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const uploadStoredAttachment =
    options.uploadStoredAttachment ??
    ((attachment: OfflineAttachmentRef, data: Uint8Array) => {
      const handle = createOfflineUploadsAdapter({
        baseUrl: options.uploadsBaseUrl ?? baseUrl,
        enabled: options.uploadsEnabled ?? true,
        ...(options.uploadsMaxBytes !== undefined ? { maxBytes: options.uploadsMaxBytes } : {}),
        blobStore,
      });
      return handle.uploadStoredAttachment(attachment, data);
    });

  const listeners = new Set<(state: OfflineClientState) => void>();
  let syncing = false;
  let syncPromise: Promise<OfflineSyncSummary> | null = null;
  let lastSummary: OfflineSyncSummary | undefined;
  let lastError: string | undefined;
  const state = (): OfflineClientState => ({
    online: onlineNow(),
    pending: queue.pendingCount(),
    syncing,
    ...(lastSummary ? { lastSummary } : {}),
    ...(lastError ? { lastError } : {}),
  });
  const emit = (): void => {
    const snapshot = state();
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
        // Listener failures must not break sync/state.
      }
    }
  };

  const sessionKey = (sessionId: string): string => `crownforms:offline:session:${sessionId}`;
  const activeKey = (formId: string): string => `crownforms:offline:active:${formId}`;
  const commandsKey = (sessionId: string): string => `crownforms:offline:commands:${sessionId}`;

  const readJson = <T>(key: string): T | undefined => {
    try {
      const raw = storage.getItem(key);
      if (!raw) return undefined;
      return JSON.parse(raw) as T;
    } catch {
      return undefined;
    }
  };
  const writeJson = (key: string, value: unknown): void => {
    try {
      storage.setItem(key, JSON.stringify(value));
    } catch {
      // Storage quota/unavailable: keep going with the in-memory state for this page.
    }
  };
  const removeKey = (key: string): void => {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore storage failures.
    }
  };

  const loadCachedSession = (sessionId: string): AuthoritativeSessionResponse | undefined => {
    const cached = readJson<AuthoritativeSessionResponse>(sessionKey(sessionId));
    if (!cached || !cached.definition || !cached.view || cached.view.sessionId !== sessionId) return undefined;
    return cached;
  };

  const cacheResponse = (response: AuthoritativeSessionResponse): void => {
    writeJson(sessionKey(response.view.sessionId), response);
    writeJson(activeKey(response.view.formId), response.view.sessionId);
    if (response.view.phase === "success") {
      clearOfflineDraft(storage, response.view.formId);
    } else {
      saveOfflineDraft(storage, {
        formId: response.view.formId,
        sessionId: response.view.sessionId,
        values: collectValuesFromView(response.view),
        formVersion: response.view.formVersion,
        definitionHash: response.view.definitionHash,
      });
    }
  };

  const findActiveCachedSession = (formId: string): AuthoritativeSessionResponse | undefined => {
    const sessionId = readJson<string>(activeKey(formId));
    if (typeof sessionId === "string" && sessionId) {
      const cached = loadCachedSession(sessionId);
      if (cached) return cached;
    }
    return undefined;
  };

  const loadCommands = (sessionId: string): PendingCommand[] => {
    const value = readJson<PendingCommand[]>(commandsKey(sessionId));
    return Array.isArray(value) ? value : [];
  };
  const saveCommands = (sessionId: string, commands: PendingCommand[]): void => {
    if (commands.length === 0) removeKey(commandsKey(sessionId));
    else writeJson(commandsKey(sessionId), commands);
  };
  const clearCommands = (sessionId: string): void => removeKey(commandsKey(sessionId));

  const validationError = (
    code: string,
    message: string,
    view: AuthoritativeViewState,
    status = 422,
    details?: unknown,
  ): FormAuthorityClientError =>
    new FormAuthorityClientError(status, code, message, details, {
      error: { code, message, ...(details !== undefined ? { details } : {}) },
      view,
    });

  const flushPending = async (sessionId: string): Promise<AuthoritativeSessionResponse | undefined> => {
    const commands = loadCommands(sessionId);
    if (commands.length === 0) return undefined;
    let current = await real.getSession(sessionId);
    try {
      for (const command of commands) {
        if (command.type === "inputs") {
          current = await real.applyInputs(sessionId, current.view.revision, command.changes);
        } else {
          current = await real.navigate(sessionId, current.view.revision, command.action, command.targetStageId);
        }
      }
    } catch (error) {
      if (isNetworkFailure(error)) throw error;
      clearCommands(sessionId);
      const body = error instanceof FormAuthorityClientError ? (error.body as { view?: AuthoritativeViewState } | undefined) : undefined;
      if (body?.view) {
        const cached = loadCachedSession(sessionId);
        if (cached) cacheResponse({ ...cached, view: body.view });
      }
      throw error;
    }
    clearCommands(sessionId);
    cacheResponse(current);
    emit();
    return current;
  };

  const enqueueOfflineSubmission = (
    sessionId: string,
    idempotencyKey?: string,
  ): AuthoritativeSessionResponse => {
    const cached = loadCachedSession(sessionId);
    if (!cached) {
      throw new FormAuthorityClientError(
        0,
        "offline_cache_miss",
        "You are offline and this form has not been saved on this device yet. Reconnect to load it.",
      );
    }
    const clientSubmissionId = idempotencyKey?.trim() || `offline-${randomId()}`;
    const queuedAt = now().toISOString();
    queue.enqueue({
      id: clientSubmissionId,
      formId: cached.view.formId,
      sessionId,
      values: collectValuesFromView(cached.view),
      formVersion: cached.view.formVersion,
      definitionHash: cached.view.definitionHash,
      queuedAt,
      deviceId,
      now: now(),
    });
    clearCommands(sessionId);
    clearOfflineDraft(storage, cached.view.formId);
    const reference = `OFFLINE-${clientSubmissionId.replace(/[^A-Za-z0-9]/g, "").slice(-8).toUpperCase() || "PENDING"}`;
    const synthetic: AuthoritativeSessionResponse = {
      ...cached,
      view: {
        ...cached.view,
        status: "submitted",
        phase: "success",
        sectionId: null,
        errors: [],
        summary: undefined,
        confirmation: {
          reference,
          message: "Your answers are saved on this device and will be sent automatically when you are back online.",
          offline: true,
          queuedAt,
        },
      },
    };
    writeJson(sessionKey(sessionId), synthetic);
    emit();
    return synthetic;
  };

  const client: OfflineCapableClient = {
    queue,
    blobStore,
    getState: state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async getDefinition(formId, version) {
      return real.getDefinition(formId, version);
    },
    async createSession(formId) {
      if (!onlineNow()) {
        const cached = findActiveCachedSession(formId);
        if (cached) return cached;
        throw new FormAuthorityClientError(
          0,
          "offline_unavailable",
          "You are offline and this form has not been saved on this device yet. Reconnect to load it.",
        );
      }
      try {
        const response = await real.createSession(formId);
        cacheResponse(response);
        emit();
        return response;
      } catch (error) {
        if (isNetworkFailure(error)) {
          const cached = findActiveCachedSession(formId);
          if (cached) return cached;
        }
        throw error;
      }
    },
    async getSession(sessionId) {
      if (!onlineNow()) {
        const cached = loadCachedSession(sessionId);
        if (cached) return cached;
        throw new FormAuthorityClientError(
          0,
          "offline_unavailable",
          "You are offline and this draft is not saved on this device. Reconnect to continue.",
        );
      }
      try {
        const flushed = await flushPending(sessionId);
        if (flushed) return flushed;
        const response = await real.getSession(sessionId);
        cacheResponse(response);
        return response;
      } catch (error) {
        if (isNetworkFailure(error)) {
          const cached = loadCachedSession(sessionId);
          if (cached) return cached;
        }
        throw error;
      }
    },
    async applyInputs(sessionId, revision, changes) {
      const applyOffline = (): AuthoritativeSessionResponse => {
        const cached = loadCachedSession(sessionId);
        if (!cached) {
          throw new FormAuthorityClientError(
            0,
            "offline_unavailable",
            "You are offline and this draft is not saved on this device. Reconnect to continue.",
          );
        }
        if (cached.view.status === "submitted") {
          throw validationError("session_submitted", "This form has already been submitted.", cached.view, 409);
        }
        const next = cloneJson(cached);
        applyOptimisticChanges(next.view, changes);
        const commands = loadCommands(sessionId);
        commands.push({ type: "inputs", changes: cloneJson(changes), at: now().toISOString() });
        saveCommands(sessionId, commands);
        cacheResponse(next);
        emit();
        return next;
      };
      if (!onlineNow()) return applyOffline();
      try {
        const flushed = await flushPending(sessionId);
        const response = await real.applyInputs(sessionId, flushed?.view.revision ?? revision, changes);
        cacheResponse(response);
        return response;
      } catch (error) {
        if (isNetworkFailure(error)) return applyOffline();
        throw error;
      }
    },
    async navigate(sessionId, revision, action, targetStageId) {
      const navigateOffline = (): AuthoritativeSessionResponse => {
        const cached = loadCachedSession(sessionId);
        if (!cached) {
          throw new FormAuthorityClientError(
            0,
            "offline_unavailable",
            "You are offline and this draft is not saved on this device. Reconnect to continue.",
          );
        }
        if (cached.view.status === "submitted" || cached.view.phase === "success") {
          throw validationError("session_submitted", "This form has already been submitted.", cached.view, 409);
        }
        const next = cloneJson(cached);
        const view = next.view;
        if (action === "goToStage") {
          throw validationError(
            "offline_navigation_unavailable",
            "Stage navigation is not available while offline. Reconnect and try again.",
            view,
            409,
          );
        }
        const visibleSections = view.sections.filter((section) => section.visible);
        const currentIndex = Math.max(
          0,
          visibleSections.findIndex((section) => section.id === view.sectionId),
        );
        if (action === "next") {
          if (view.phase === "check") {
            throw validationError("invalid_navigation", "Already at the check your answers step.", view, 400);
          }
          if (view.phase !== "form") {
            throw validationError("invalid_navigation", "Navigation is not available now.", view, 400);
          }
          const errors = validateOfflineSection(view);
          if (errors.length > 0) {
            view.errors = errors;
            cacheResponse(next);
            throw validationError("validation_failed", "The form has validation errors.", view, 422, { errors });
          }
          view.errors = [];
          if (visibleSections.length > 0 && currentIndex < visibleSections.length - 1) {
            const nextSection = visibleSections[currentIndex + 1]!;
            view.sectionId = nextSection.id;
            view.step = Math.min(view.totalSteps || visibleSections.length, currentIndex + 2);
          } else {
            view.phase = "check";
            view.sectionId = null;
            view.summary = buildOfflineSummary(view);
          }
        } else {
          if (view.phase === "check") {
            view.phase = "form";
            view.summary = undefined;
            view.errors = [];
            view.sectionId = visibleSections[visibleSections.length - 1]?.id ?? null;
            view.step = Math.max(1, visibleSections.length);
          } else if (view.phase === "form") {
            if (currentIndex <= 0) {
              throw validationError("at_start", "There is no previous step.", view, 400);
            }
            view.sectionId = visibleSections[currentIndex - 1]!.id;
            view.step = Math.max(1, currentIndex);
            view.errors = [];
          } else {
            throw validationError("invalid_navigation", "Navigation is not available now.", view, 400);
          }
        }
        const commands = loadCommands(sessionId);
        commands.push({
          type: "navigate",
          action,
          ...(targetStageId ? { targetStageId } : {}),
          at: now().toISOString(),
        });
        saveCommands(sessionId, commands);
        cacheResponse(next);
        emit();
        return next;
      };
      if (!onlineNow()) return navigateOffline();
      try {
        const flushed = await flushPending(sessionId);
        const response = await real.navigate(sessionId, flushed?.view.revision ?? revision, action, targetStageId);
        cacheResponse(response);
        return response;
      } catch (error) {
        if (isNetworkFailure(error)) return navigateOffline();
        throw error;
      }
    },
    async lookup(sessionId, fieldKey, query) {
      return real.lookup(sessionId, fieldKey, query);
    },
    async submit(sessionId, revision, idempotencyKey) {
      if (!onlineNow()) return enqueueOfflineSubmission(sessionId, idempotencyKey);
      try {
        const flushed = await flushPending(sessionId);
        const response = await real.submit(sessionId, flushed?.view.revision ?? revision, idempotencyKey);
        cacheResponse(response);
        clearCommands(sessionId);
        emit();
        return response;
      } catch (error) {
        if (isNetworkFailure(error)) return enqueueOfflineSubmission(sessionId, idempotencyKey);
        throw error;
      }
    },
    async submitOffline(formId, input) {
      const response = await real.submitOffline!(formId, input);
      return response;
    },
    async sync() {
      if (syncPromise) return syncPromise;
      syncing = true;
      lastError = undefined;
      emit();
      syncPromise = (async () => {
        try {
          const summary = await syncOfflineQueue({
            queue,
            isOnline: onlineNow,
            now,
            loadAttachment: (id) => blobStore.get(id),
            uploadAttachment: uploadStoredAttachment,
            deleteAttachment: (id) => blobStore.delete(id),
            submitOffline: async (input) => {
              const response = await client.submitOffline(input.formId, {
                clientSubmissionId: input.clientSubmissionId,
                values: input.values,
                ...(input.formVersion ? { formVersion: input.formVersion } : {}),
                ...(input.definitionHash ? { definitionHash: input.definitionHash } : {}),
                ...(input.queuedAt ? { queuedAt: input.queuedAt } : {}),
                ...(input.deviceId ? { deviceId: input.deviceId } : {}),
              });
              return {
                ...(response.view.confirmation?.reference ? { reference: response.view.confirmation.reference } : {}),
                ...(response.replayed !== undefined ? { replayed: response.replayed } : {}),
              };
            },
          });
          lastSummary = summary;
          if (summary.conflicts > 0) {
            lastError = `${summary.conflicts} offline submission${summary.conflicts === 1 ? "" : "s"} need review before syncing.`;
          }
          // Once synced, remove the synthetic offline session so reopening the form
          // starts a fresh session instead of replaying the offline confirmation.
          for (const item of summary.items) {
            if (item.status !== "synced") continue;
            const record = queue.get(item.id);
            if (!record?.sessionId) continue;
            removeKey(sessionKey(record.sessionId));
            const active = readJson<string>(activeKey(record.formId));
            if (active === record.sessionId) removeKey(activeKey(record.formId));
            clearCommands(record.sessionId);
          }
          return summary;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
          throw error;
        } finally {
          syncing = false;
          emit();
        }
      })();
      try {
        return await syncPromise;
      } finally {
        syncPromise = null;
      }
    },
    dispose() {
      listeners.clear();
      if (typeof window !== "undefined") {
        window.removeEventListener("online", handleOnline);
        window.removeEventListener("offline", handleOffline);
      }
      if (syncTimer !== null) window.clearInterval(syncTimer);
    },
  };

  const handleOnline = (): void => {
    emit();
    if (options.autoSync !== false && queue.pendingCount() > 0) void client.sync().catch(() => undefined);
  };
  const handleOffline = (): void => emit();

  let syncTimer: number | null = null;
  if (typeof window !== "undefined") {
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    if (options.autoSync !== false) {
      syncTimer = window.setInterval(() => {
        if (onlineNow() && queue.pendingCount() > 0 && !syncing) void client.sync().catch(() => undefined);
      }, 30_000);
      if (onlineNow() && queue.pendingCount() > 0) {
        void Promise.resolve().then(() => client.sync().catch(() => undefined));
      }
    }
  }

  // Keep the unused helper referenced for API completeness (collect attachments
  // is exported from core and used by offline sync/tests).
  void collectOfflineAttachments;
  return client;
}
