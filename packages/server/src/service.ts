import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { UploadObjectStore } from "./upload-storage";
import {
  applyAuthoritativeInputs,
  applyAuthoritativeOfflineInputs,
  createAuthoritativeSessionRecord,
  evaluateAuthoritativeSubmission,
  evaluateSurveyQuotas,
  FormEngine,
  getSurveyCapabilityConfig,
  isFileFieldType,
  surveyQuotaWeight,
  valuesMatchSurveyQuota,
  isFormDefinition,
  navigateAuthoritativeSession,
  renderAuthoritativeView,
  toPublicFormDefinition,
  walkFormFields,
  type AuthoritativeConfirmation,
  type AuthoritativeContext,
  type AuthoritativeLookupResponse,
  type AuthoritativeMutationResult,
  type AuthoritativeOfflineSubmissionInput,
  type AuthoritativeSessionRecord,
  type AuthoritativeSessionResponse,
  type AuthoritativeViewState,
  type FormAction,
  type FormChoice,
  type FormDefinition,
  type FormField,
  type FormFileValue,
  type FormLookupAdapter,
  type FormLookupRequest,
  type FormSubmitPayload,
  type PublicFormDefinition,
} from "@crownforms/core";
import {
  MemoryFormAuthorityStore,
  FormAuthorityVersionConflictError,
  type FormAuthorityOutboxEvent,
  type FormAuthorityOutboxEventInput,
  type FormAuthorityStore,
  type FormAuthoritySubmissionCommit,
  type FormAuthoritySubmissionRecord,
  type Principal,
  type PublishedFormVersion,
} from "./store";

function stableJsonValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJsonValue).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJsonValue(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export class FormAuthorityError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly view?: AuthoritativeViewState;

  constructor(status: number, code: string, message: string, details?: unknown, view?: AuthoritativeViewState) {
    super(message);
    this.name = "FormAuthorityError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.view = view;
  }
}

export type AuthoritativeAction = "createSession" | "readSession" | "applyInputs" | "navigate" | "lookup" | "submit";

export interface FormAuthorityActionContext {
  session: AuthoritativeSessionRecord;
  definition: FormDefinition;
  principal: Principal;
  [key: string]: unknown;
}

export interface FormAuthoritySubmitContext extends FormAuthorityActionContext {
  payload: FormSubmitPayload;
  view: AuthoritativeViewState;
}

export interface FormAuthoritySubmitActionResult {
  /** Extra server-side tokens exposed on the submitted payload (and available to confirmation handlers). */
  tokens?: Record<string, unknown>;
  /** Values merged into the submitted payload values (for example from a submit API response). */
  values?: Record<string, unknown>;
  /** Confirmation overrides such as a reference returned by a synchronous submit connector. */
  confirmation?: Partial<AuthoritativeConfirmation>;
}

export interface FormAuthorityLookupContext extends FormLookupRequest {
  session: AuthoritativeSessionRecord;
  principal: Principal;
  query: Record<string, unknown>;
}

export interface UploadScanResult {
  clean: boolean;
  reason?: string;
  code?: string;
}

export interface FormUploadOptions {
  /** Set false to explicitly disable uploads (the default when uploads is omitted). */
  enabled?: boolean;
  /** Directory for uploaded bytes + metadata. Omit for an in-memory store (tests/embedded). */
  directory?: string;
  /** Maximum size per uploaded file in bytes (default 10 MiB). */
  maxBytes?: number;
  /** Optional allowed content types/extensions (e.g. "application/pdf", "image/*", ".pdf"). */
  allowedTypes?: string[];
  /** Optional upload id generator (default UUID). */
  idGenerator?: () => string;
  /**
   * Optional content/malware scanner run before bytes are accepted. Returning
   * `clean: false` (or throwing) rejects the upload with HTTP 422 and moves the
   * bytes into a `quarantine/` folder beside stored uploads for investigation.
   */
  scanner?: (input: { name: string; type: string; size: number; data: Uint8Array }) =>
    | Promise<UploadScanResult>
    | UploadScanResult;
  /** Optional maximum age in milliseconds for stored uploads used by `pruneUploads()`. */
  retentionMs?: number;
  /**
   * Optional S3-compatible/object storage backend. When set, bytes and metadata
   * are written to the object store instead of the local filesystem/memory.
   */
  storage?: UploadObjectStore;
}

export type UploadedFileMetadata = FormFileValue;

interface StoredUploadRecord extends UploadedFileMetadata {
  ownerId: string;
  createdAt: string;
}

export interface FormAuthorityServiceOptions {
  store?: FormAuthorityStore;
  /** File upload storage configuration. Uploads are disabled when omitted or `false`. */
  uploads?: false | FormUploadOptions;
  /** Server-side lookup data source; never called directly from the browser. */
  lookupAdapter?: (request: FormAuthorityLookupContext) => Promise<FormChoice[]> | FormChoice[];
  /**
   * Server-derived context for evaluation (tokens, fixed time, host functions).
   * Tokens come only from here, never from the client.
   */
  context?: (
    session: AuthoritativeSessionRecord,
    principal: Principal,
    definition: FormDefinition,
  ) => Promise<AuthoritativeContext> | AuthoritativeContext;
  /** Optional additional authorization check after ownership checks. */
  authorize?: (action: AuthoritativeAction, principal: Principal, context: FormAuthorityActionContext | { definition?: FormDefinition; formId?: string }) => Promise<boolean | void> | boolean | void;
  /** Server submission hook. Return a reference/message/redirectUrl (or custom confirmation fields). */
  onSubmit?: (
    context: FormAuthoritySubmitContext,
  ) => Promise<Partial<AuthoritativeConfirmation> | void> | Partial<AuthoritativeConfirmation> | void;
  /**
   * Called after a submission has been committed (including replays only when
   * newly committed). Intended for side effects such as analytics/event
   * subscriptions; errors are swallowed so a committed submission is not
   * reported as failed.
   */
  onSubmitted?: (
    context: FormAuthoritySubmitContext & { submission: FormAuthoritySubmissionRecord },
  ) => Promise<void> | void;
  /** Server-side action executor for active post-submission flow actions (email, webhook, database, etc.). */
  onAction?: (action: FormAction, context: FormAuthoritySubmitContext) => Promise<void> | void;
  /**
   * Executes synchronous submit-phase actions (for example a submit API connector)
   * before confirmation. The returned tokens/values/confirmation override the
   * submitted payload and confirmation.
   */
  submitActions?: (
    actions: FormAction[],
    context: FormAuthoritySubmitContext,
  ) => Promise<FormAuthoritySubmitActionResult | void> | FormAuthoritySubmitActionResult | void;
  /** Server clock. */
  now?: () => Date;
  idGenerator?: () => string;
  /**
   * How flow actions on successful submission are performed.
   * `inline` (default) calls `onAction` in-process before committing.
   * `outbox` writes action events transactionally with the submitted session
   * via the store; a host worker calls `dispatchOutboxEvent` with retries.
   */
  actionMode?: "inline" | "outbox";
  /** Max JSON body bytes accepted by the HTTP handler (default 1 MiB). */
  maxBodyBytes?: number;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${stableStringify(child)}`).join(",")}}`;
}

export function hashFormDefinition(definition: FormDefinition): string {
  return crypto.createHash("sha256").update(stableStringify(definition)).digest("hex");
}

function defaultReference(): string {
  return `CF-${crypto.randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase()}`;
}

/**
 * Authoritative server service for CrownForms sessions, evaluation, lookups,
 * actions and submissions. The client only sends commands; all rules,
 * calculations, script plans, flow navigation and submission payloads are
 * evaluated here.
 */
export class FormAuthorityService {
  private readonly store: FormAuthorityStore;
  private readonly options: FormAuthorityServiceOptions;
  private readonly now: () => Date;
  private readonly idGenerator: () => string;
  private readonly uploadConfig: {
    maxBytes: number;
    allowedTypes?: string[];
    directory?: string;
    idGenerator: () => string;
    scanner?: FormUploadOptions["scanner"];
    retentionMs?: number;
    objectStorage?: UploadObjectStore;
  } | null;
  private readonly memoryUploads = new Map<string, { record: StoredUploadRecord; data: Uint8Array }>();
  private readonly memoryQuarantine = new Map<
    string,
    {
      record: { id: string; ownerId: string; name: string; size: number; type: string; createdAt: string; reason: string; code: string };
      data: Uint8Array;
    }
  >();

  constructor(options: FormAuthorityServiceOptions = {}) {
    this.options = options;
    this.store = options.store ?? new MemoryFormAuthorityStore();
    if (this.options.actionMode === "outbox" && !this.store.commitSubmission) {
      throw new Error('actionMode "outbox" requires a FormAuthorityStore with commitSubmission().');
    }
    this.now = options.now ?? (() => new Date());
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID());
    const uploadOptions = options.uploads;
    if (uploadOptions && uploadOptions.enabled !== false) {
      const directory = uploadOptions.storage
        ? undefined
        : uploadOptions.directory
          ? path.resolve(uploadOptions.directory)
          : undefined;
      if (directory) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      this.uploadConfig = {
        maxBytes: Math.max(1, Math.floor(uploadOptions.maxBytes ?? 10 * 1024 * 1024)),
        ...(uploadOptions.allowedTypes?.length
          ? { allowedTypes: uploadOptions.allowedTypes.map((entry) => entry.trim().toLowerCase()).filter(Boolean) }
          : {}),
        ...(directory ? { directory } : {}),
        idGenerator: uploadOptions.idGenerator ?? (() => crypto.randomUUID()),
        ...(uploadOptions.scanner ? { scanner: uploadOptions.scanner } : {}),
        ...(uploadOptions.retentionMs !== undefined
          ? { retentionMs: Math.max(0, Math.floor(uploadOptions.retentionMs)) }
          : {}),
        ...(uploadOptions.storage ? { objectStorage: uploadOptions.storage } : {}),
      };
    } else {
      this.uploadConfig = null;
    }
  }

  /** Whether file uploads are configured for this service. */
  get uploadsEnabled(): boolean {
    return this.uploadConfig !== null;
  }

  get maxUploadBytes(): number {
    return this.uploadConfig?.maxBytes ?? 10 * 1024 * 1024;
  }

  get uploadCapabilities(): { enabled: boolean; maxBytes?: number; allowedTypes?: string[] } {
    if (!this.uploadConfig) return { enabled: false };
    return {
      enabled: true,
      maxBytes: this.uploadConfig.maxBytes,
      ...(this.uploadConfig.allowedTypes ? { allowedTypes: [...this.uploadConfig.allowedTypes] } : {}),
    };
  }

  private requireUploadConfig() {
    if (!this.uploadConfig) {
      throw new FormAuthorityError(503, "uploads_disabled", "File uploads are not available in this service.");
    }
    return this.uploadConfig;
  }

  private uploadPaths(id: string): { bytes: string; meta: string } | null {
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(id)) return null;
    const directory = this.uploadConfig?.directory;
    if (!directory) return null;
    return {
      bytes: path.join(directory, `${id}.bin`),
      meta: path.join(directory, `${id}.json`),
    };
  }

  private parseUploadRecord(text: string): StoredUploadRecord | undefined {
    try {
      const parsed = JSON.parse(text) as Partial<StoredUploadRecord>;
      if (typeof parsed.id !== "string" || typeof parsed.ownerId !== "string") return undefined;
      return {
        id: parsed.id,
        ownerId: parsed.ownerId,
        name: typeof parsed.name === "string" ? parsed.name : "file",
        size: typeof parsed.size === "number" ? parsed.size : 0,
        type: typeof parsed.type === "string" ? parsed.type : "",
        createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : new Date(0).toISOString(),
      };
    } catch {
      return undefined;
    }
  }

  private readUploadRecord(id: string): StoredUploadRecord | undefined {
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(id)) return undefined;
    if (this.uploadConfig?.objectStorage) return undefined;
    if (!this.uploadConfig?.directory) return this.memoryUploads.get(id)?.record;
    const paths = this.uploadPaths(id);
    if (!paths || !fs.existsSync(paths.meta)) return undefined;
    try {
      return this.parseUploadRecord(fs.readFileSync(paths.meta, "utf8"));
    } catch {
      return undefined;
    }
  }

  private async readUploadRecordAsync(id: string): Promise<StoredUploadRecord | undefined> {
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(id)) return undefined;
    const storage = this.uploadConfig?.objectStorage;
    if (!storage) return this.readUploadRecord(id);
    const raw = await storage.get(`uploads/${id}.json`);
    if (!raw) return undefined;
    return this.parseUploadRecord(new TextDecoder().decode(raw));
  }

  private sanitizeUploadName(raw: string): string {
    const leaf = String(raw ?? "")
      .split(/[\\/]/)
      .pop()!
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .trim()
      .slice(0, 255);
    return leaf || "file";
  }

  private sanitizeContentType(raw: string | undefined): string {
    const value = String(raw ?? "").split(";")[0]!.trim().toLowerCase();
    return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9!#$&^_.+*-]*$/.test(value) ? value : "application/octet-stream";
  }

  private assertAllowedUploadType(type: string, name: string): void {
    const allowed = this.uploadConfig?.allowedTypes;
    if (!allowed || allowed.length === 0) return;
    const lowerName = name.toLowerCase();
    const matches = allowed.some((entry) => {
      if (entry.startsWith(".")) return lowerName.endsWith(entry);
      if (entry.endsWith("/*")) return type.startsWith(entry.slice(0, -1));
      if (!entry.includes("/")) return lowerName.endsWith(`.${entry}`);
      return type === entry;
    });
    if (!matches) {
      throw new FormAuthorityError(415, "file_type_not_allowed", "This file type is not allowed.");
    }
  }

  private async quarantineUpload(
    config: NonNullable<FormAuthorityService["uploadConfig"]>,
    id: string,
    principal: Principal,
    name: string,
    type: string,
    data: Uint8Array,
    scan: UploadScanResult | undefined,
  ): Promise<void> {
    const record = {
      id,
      ownerId: principal.id,
      name,
      size: data.byteLength,
      type,
      createdAt: this.now().toISOString(),
      reason: scan?.reason ?? "Rejected by scanner",
      code: scan?.code ?? "upload_rejected",
    };
    if (config.objectStorage) {
      try {
        await config.objectStorage.put(`quarantine/${id}.bin`, data, type);
        await config.objectStorage.put(
          `quarantine/${id}.json`,
          new TextEncoder().encode(JSON.stringify(record)),
          "application/json",
        );
      } catch {
        // Rejection still succeeds even if quarantine storage is unavailable.
      }
      return;
    }
    if (!config.directory) {
      this.memoryQuarantine.set(id, { record, data: new Uint8Array(data) });
      return;
    }
    const directory = path.join(config.directory, "quarantine");
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(directory, `${id}.bin`), data, { mode: 0o600 });
      fs.writeFileSync(path.join(directory, `${id}.json`), JSON.stringify(record), { mode: 0o600 });
    } catch {
      // Rejection still succeeds even if quarantine storage is unavailable.
    }
  }

  /** List quarantined uploads (metadata only) for operational review. */
  listQuarantinedUploads(): Array<{ id: string; name: string; size: number; type: string; createdAt: string; reason: string; code: string }> {
    const result: Array<{ id: string; name: string; size: number; type: string; createdAt: string; reason: string; code: string }> = [];
    for (const entry of this.memoryQuarantine.values()) {
      result.push({ ...entry.record });
    }
    const directory = this.uploadConfig?.directory;
    if (!directory) return result;
    const quarantineDirectory = path.join(directory, "quarantine");
    if (!fs.existsSync(quarantineDirectory)) return result;
    for (const filename of fs.readdirSync(quarantineDirectory)) {
      if (!filename.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(quarantineDirectory, filename), "utf8")) as Record<string, unknown>;
        if (typeof parsed.id === "string" && typeof parsed.name === "string") {
          result.push({
            id: parsed.id,
            name: parsed.name,
            size: typeof parsed.size === "number" ? parsed.size : 0,
            type: typeof parsed.type === "string" ? parsed.type : "",
            createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : "",
            reason: typeof parsed.reason === "string" ? parsed.reason : "",
            code: typeof parsed.code === "string" ? parsed.code : "",
          });
        }
      } catch {
        // Ignore unreadable quarantine records.
      }
    }
    return result;
  }

  /** Async quarantine listing that includes object-storage backends. */
  async listQuarantinedUploadsAsync(): Promise<
    Array<{ id: string; name: string; size: number; type: string; createdAt: string; reason: string; code: string }>
  > {
    const storage = this.uploadConfig?.objectStorage;
    if (!storage) return this.listQuarantinedUploads();
    const result: Array<{ id: string; name: string; size: number; type: string; createdAt: string; reason: string; code: string }> = [];
    const objects = await storage.list("quarantine/");
    for (const object of objects) {
      if (!object.key.endsWith(".json")) continue;
      const raw = await storage.get(object.key);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
        if (typeof parsed.id === "string" && typeof parsed.name === "string") {
          result.push({
            id: parsed.id,
            name: parsed.name,
            size: typeof parsed.size === "number" ? parsed.size : 0,
            type: typeof parsed.type === "string" ? parsed.type : "",
            createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : "",
            reason: typeof parsed.reason === "string" ? parsed.reason : "",
            code: typeof parsed.code === "string" ? parsed.code : "",
          });
        }
      } catch {
        // Ignore unreadable quarantine records.
      }
    }
    return result;
  }

  /**
   * Delete stored uploads (and quarantine records) older than the retention
   * window. Uses `uploadOptions.retentionMs` unless `maxAgeMs` is supplied.
   */
  pruneUploads(maxAgeMs?: number): number {
    const config = this.requireUploadConfig();
    if (config.objectStorage) return 0;
    const age = maxAgeMs ?? config.retentionMs;
    if (age === undefined) return 0;
    const cutoff = this.now().getTime() - Math.max(0, age);
    let removed = 0;
    for (const [id, entry] of this.memoryUploads) {
      if (Date.parse(entry.record.createdAt) < cutoff) {
        this.memoryUploads.delete(id);
        removed += 1;
      }
    }
    for (const id of [...this.memoryQuarantine.keys()]) {
      const entry = this.memoryQuarantine.get(id);
      if (entry && Date.parse(entry.record.createdAt) < cutoff) {
        this.memoryQuarantine.delete(id);
        removed += 1;
      }
    }
    if (!config.directory || !fs.existsSync(config.directory)) return removed;
    const removeRecord = (directory: string, filename: string, id: string): void => {
      const metaPath = path.join(directory, `${id}.json`);
      let createdAt: string | undefined;
      try {
        const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8")) as { createdAt?: unknown };
        if (typeof parsed.createdAt === "string") createdAt = parsed.createdAt;
      } catch {
        createdAt = undefined;
      }
      const timestamp = createdAt ? Date.parse(createdAt) : NaN;
      if (Number.isFinite(timestamp) && timestamp >= cutoff) return;
      if (!createdAt) {
        try {
          const stat = fs.statSync(path.join(directory, filename));
          if (stat.mtimeMs >= cutoff) return;
        } catch {
          return;
        }
      }
      fs.rmSync(metaPath, { force: true });
      fs.rmSync(path.join(directory, `${id}.bin`), { force: true });
      removed += 1;
    };
    for (const filename of fs.readdirSync(config.directory)) {
      if (!filename.endsWith(".json")) continue;
      removeRecord(config.directory, filename, filename.slice(0, -".json".length));
    }
    const quarantineDirectory = path.join(config.directory, "quarantine");
    if (fs.existsSync(quarantineDirectory)) {
      for (const filename of fs.readdirSync(quarantineDirectory)) {
        if (!filename.endsWith(".json")) continue;
        removeRecord(quarantineDirectory, filename, filename.slice(0, -".json".length));
      }
    }
    return removed;
  }

  /** Async retention pruning that supports local filesystem and object storage backends. */
  async pruneUploadsAsync(maxAgeMs?: number): Promise<number> {
    const config = this.requireUploadConfig();
    const storage = config.objectStorage;
    if (!storage) return this.pruneUploads(maxAgeMs);
    const age = maxAgeMs ?? config.retentionMs;
    if (age === undefined) return 0;
    const cutoff = this.now().getTime() - Math.max(0, age);
    let removed = 0;
    for (const prefix of ["uploads/", "quarantine/"]) {
      const objects = await storage.list(prefix);
      for (const object of objects) {
        if (!object.key.endsWith(".json")) continue;
        const raw = await storage.get(object.key);
        if (!raw) continue;
        let createdAt: string | undefined;
        try {
          const parsed = JSON.parse(new TextDecoder().decode(raw)) as { createdAt?: unknown };
          if (typeof parsed.createdAt === "string") createdAt = parsed.createdAt;
        } catch {
          createdAt = undefined;
        }
        const timestamp = createdAt ? Date.parse(createdAt) : NaN;
        const fallback = object.lastModified ? Date.parse(object.lastModified) : NaN;
        const time = Number.isFinite(timestamp) ? timestamp : fallback;
        if (!Number.isFinite(time) || time >= cutoff) continue;
        const filename = object.key.slice(0, -".json".length).split("/").pop()!;
        await storage.delete(object.key);
        await storage.delete(`${prefix}${filename}.bin`);
        removed += 1;
      }
    }
    return removed;
  }

  /** Store uploaded bytes and return public file metadata (never exposes the storage path). */
  async storeUpload(principal: Principal, input: { data: Uint8Array | ArrayBuffer; name: string; type?: string }): Promise<UploadedFileMetadata> {
    const config = this.requireUploadConfig();
    const data = input.data instanceof Uint8Array ? input.data : new Uint8Array(input.data);
    if (data.byteLength > config.maxBytes) {
      throw new FormAuthorityError(413, "upload_too_large", "The file is larger than the maximum allowed size.");
    }
    const name = this.sanitizeUploadName(input.name);
    const type = this.sanitizeContentType(input.type);
    this.assertAllowedUploadType(type, name);
    const id = config.idGenerator();
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(id)) {
      throw new FormAuthorityError(500, "upload_storage_error", "Could not allocate an upload identifier.");
    }
    if (config.scanner) {
      let scan: UploadScanResult;
      try {
        scan = await config.scanner({ name, type, size: data.byteLength, data });
      } catch {
        scan = { clean: false, code: "scanner_error", reason: "The file could not be scanned." };
      }
      if (!scan || scan.clean !== true) {
        await this.quarantineUpload(config, id, principal, name, type, data, scan);
        throw new FormAuthorityError(
          422,
          scan?.code || "upload_rejected",
          scan?.reason || "The uploaded file was rejected by the security scan.",
        );
      }
    }
    const record: StoredUploadRecord = {
      id,
      ownerId: principal.id,
      name,
      size: data.byteLength,
      type,
      createdAt: this.now().toISOString(),
    };
    if (config.objectStorage) {
      try {
        await config.objectStorage.put(`uploads/${id}.bin`, data, type);
        await config.objectStorage.put(
          `uploads/${id}.json`,
          new TextEncoder().encode(JSON.stringify(record)),
          "application/json",
        );
      } catch {
        try {
          await config.objectStorage.delete(`uploads/${id}.bin`);
          await config.objectStorage.delete(`uploads/${id}.json`);
        } catch {
          // Ignore cleanup failures.
        }
        throw new FormAuthorityError(500, "upload_storage_error", "Could not store the uploaded file.");
      }
    } else if (config.directory) {
      const paths = this.uploadPaths(id)!;
      try {
        fs.writeFileSync(paths.bytes, data, { mode: 0o600 });
        fs.writeFileSync(paths.meta, JSON.stringify(record), { mode: 0o600 });
      } catch {
        try {
          if (fs.existsSync(paths.bytes)) fs.rmSync(paths.bytes, { force: true });
          if (fs.existsSync(paths.meta)) fs.rmSync(paths.meta, { force: true });
        } catch {
          // Ignore cleanup failures.
        }
        throw new FormAuthorityError(500, "upload_storage_error", "Could not store the uploaded file.");
      }
    } else {
      this.memoryUploads.set(id, { record, data: new Uint8Array(data) });
    }
    return { id: record.id, name: record.name, size: record.size, type: record.type };
  }

  /** Fetch uploaded bytes; only the uploading principal may download or delete them. */
  async getUpload(principal: Principal, id: string): Promise<{ metadata: UploadedFileMetadata; data: Uint8Array }> {
    const config = this.requireUploadConfig();
    const record = await this.readUploadRecordAsync(id);
    if (!record) throw new FormAuthorityError(404, "upload_not_found", "The uploaded file was not found.");
    if (record.ownerId !== principal.id) {
      throw new FormAuthorityError(403, "forbidden", "You do not have access to this uploaded file.");
    }
    let data: Uint8Array;
    if (config.objectStorage) {
      const raw = await config.objectStorage.get(`uploads/${id}.bin`);
      if (!raw) throw new FormAuthorityError(404, "upload_not_found", "The uploaded file was not found.");
      data = raw;
    } else if (config.directory) {
      const paths = this.uploadPaths(id)!;
      if (!fs.existsSync(paths.bytes)) throw new FormAuthorityError(404, "upload_not_found", "The uploaded file was not found.");
      data = new Uint8Array(fs.readFileSync(paths.bytes));
    } else {
      const stored = this.memoryUploads.get(id);
      if (!stored) throw new FormAuthorityError(404, "upload_not_found", "The uploaded file was not found.");
      data = new Uint8Array(stored.data);
    }
    return {
      metadata: { id: record.id, name: record.name, size: record.size, type: record.type },
      data,
    };
  }

  /** Trusted metadata read for admin exports; callers must authorize the request. */
  async readStoredUploadMetadata(id: string): Promise<UploadedFileMetadata | undefined> {
    this.requireUploadConfig();
    const record = await this.readUploadRecordAsync(id);
    return record ? { id: record.id, name: record.name, size: record.size, type: record.type } : undefined;
  }

  /**
   * Trusted byte read for admin export pipelines (manifest/ZIP). This bypasses
   * the uploader-ownership check in `getUpload`; only call it after an
   * administrative permission check.
   */
  async readStoredUpload(id: string): Promise<{ metadata: UploadedFileMetadata; data: Uint8Array } | undefined> {
    const config = this.requireUploadConfig();
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(id)) return undefined;
    const record = await this.readUploadRecordAsync(id);
    if (!record) return undefined;
    let data: Uint8Array;
    if (config.objectStorage) {
      const raw = await config.objectStorage.get(`uploads/${id}.bin`);
      if (!raw) return undefined;
      data = raw;
    } else if (config.directory) {
      const paths = this.uploadPaths(id)!;
      if (!fs.existsSync(paths.bytes)) return undefined;
      data = new Uint8Array(fs.readFileSync(paths.bytes));
    } else {
      const stored = this.memoryUploads.get(id);
      if (!stored) return undefined;
      data = new Uint8Array(stored.data);
    }
    return {
      metadata: { id: record.id, name: record.name, size: record.size, type: record.type },
      data,
    };
  }

  async deleteUpload(principal: Principal, id: string): Promise<void> {
    const config = this.requireUploadConfig();
    const record = await this.readUploadRecordAsync(id);
    if (!record) throw new FormAuthorityError(404, "upload_not_found", "The uploaded file was not found.");
    if (record.ownerId !== principal.id) {
      throw new FormAuthorityError(403, "forbidden", "You do not have access to this uploaded file.");
    }
    if (config.objectStorage) {
      await config.objectStorage.delete(`uploads/${id}.bin`);
      await config.objectStorage.delete(`uploads/${id}.json`);
    } else if (config.directory) {
      const paths = this.uploadPaths(id)!;
      fs.rmSync(paths.bytes, { force: true });
      fs.rmSync(paths.meta, { force: true });
    } else {
      this.memoryUploads.delete(id);
    }
  }

  /** Verify that every referenced upload exists and belongs to the principal. */
  private async validateUploadChanges(
    definition: FormDefinition,
    principal: Principal,
    changes: Record<string, unknown>,
  ): Promise<
    | { ok: true; changes: Record<string, unknown> }
    | { ok: false; rejected: Array<{ fieldKey: string; code: string; message: string }> }
  > {
    const fields = new Map<string, FormField>();
    for (const section of definition.sections) {
      walkFormFields(section.fields, (field) => fields.set(field.key, field));
    }
    const rejected: Array<{ fieldKey: string; code: string; message: string }> = [];
    const canonicaliseValue = async (fieldKey: string, field: FormField, value: unknown): Promise<unknown> => {
      if (field.type === "repeater") {
        if (!Array.isArray(value)) return value;
        const output: unknown[] = [];
        for (const entry of value) {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            output.push(entry);
            continue;
          }
          const next: Record<string, unknown> = { ...(entry as Record<string, unknown>) };
          for (const [childKey, childValue] of Object.entries(next)) {
            const child = fields.get(childKey);
            if (!child) continue;
            next[childKey] = await canonicaliseValue(childKey, child, childValue);
          }
          output.push(next);
        }
        return output;
      }
      if (!isFileFieldType(field.type)) return value;
      if (!Array.isArray(value)) {
        rejected.push({ fieldKey, code: "invalid_upload", message: `Invalid file reference for "${fieldKey}".` });
        return value;
      }
      const output: FormFileValue[] = [];
      for (const item of value) {
        const id = item && typeof item === "object" && !Array.isArray(item) ? (item as { id?: unknown }).id : undefined;
        if (typeof id !== "string" || id.trim() === "") {
          rejected.push({ fieldKey, code: "invalid_upload", message: `Invalid file reference for "${fieldKey}".` });
          return value;
        }
        const record = await this.readUploadRecordAsync(id.trim());
        if (!record) {
          rejected.push({ fieldKey, code: "invalid_upload", message: `File reference for "${fieldKey}" was not found.` });
          return value;
        }
        if (record.ownerId !== principal.id) {
          rejected.push({ fieldKey, code: "invalid_upload", message: `File reference for "${fieldKey}" is not owned by you.` });
          return value;
        }
        output.push({ id: record.id, name: record.name, size: record.size, type: record.type });
      }
      return output;
    };
    const output: Record<string, unknown> = {};
    for (const [fieldKey, value] of Object.entries(changes)) {
      const field = fields.get(fieldKey);
      output[fieldKey] = field ? await canonicaliseValue(fieldKey, field, value) : value;
    }
    return rejected.length > 0 ? { ok: false, rejected } : { ok: true, changes: output };
  }

  private async authorize(
    action: AuthoritativeAction,
    principal: Principal,
    context: FormAuthorityActionContext | { definition?: FormDefinition; formId?: string },
  ): Promise<void> {
    if (this.options.authorize) {
      const allowed = await this.options.authorize(action, principal, context);
      if (allowed === false) throw new FormAuthorityError(403, "forbidden", "You are not allowed to perform this action.");
    }
  }

  private async loadSessionOwned(sessionId: string, principal: Principal): Promise<AuthoritativeSessionRecord> {
    const session = await this.store.getSession(sessionId);
    if (!session) throw new FormAuthorityError(404, "session_not_found", "The form session was not found.");
    if (session.ownerId !== principal.id) {
      throw new FormAuthorityError(403, "forbidden", "You do not have access to this form session.");
    }
    return session;
  }

  private async loadDefinition(formId: string, version: string): Promise<PublishedFormVersion> {
    const published = await this.store.getFormVersion(formId, version);
    if (!published) throw new FormAuthorityError(404, "form_not_found", "The form definition was not found.");
    return published;
  }

  private async contextFor(
    session: AuthoritativeSessionRecord,
    principal: Principal,
    definition: FormDefinition,
  ): Promise<AuthoritativeContext> {
    const context = this.options.context ? await this.options.context(session, principal, definition) : {};
    return {
      ...context,
      now: context.now ?? this.now().toISOString(),
    };
  }

  private async sessionResponse(
    session: AuthoritativeSessionRecord,
    definition: FormDefinition,
    principal: Principal,
    published: PublishedFormVersion,
  ): Promise<AuthoritativeSessionResponse> {
    const context = await this.contextFor(session, principal, definition);
    return {
      definition: toPublicFormDefinition(definition),
      version: published.version,
      hash: published.hash,
      view: renderAuthoritativeView(session, definition, context),
    };
  }

  /** Publish an immutable form version. Content hash and version are stored with it. */
  async publishForm(definition: FormDefinition, options: { version?: string } = {}): Promise<PublishedFormVersion> {
    if (!isFormDefinition(definition)) throw new FormAuthorityError(400, "invalid_definition", "Not a valid crownforms/form definition.");
    const hash = hashFormDefinition(definition);
    const version = options.version ?? hash.slice(0, 12);
    const existing = await this.store.getFormVersion(definition.id, version);
    if (existing) {
      if (existing.hash === hash) return existing;
      throw new FormAuthorityError(409, "version_exists", `Form "${definition.id}" version "${version}" already exists with different content.`);
    }
    const record: PublishedFormVersion = {
      formId: definition.id,
      version,
      hash,
      definition: structuredClone(definition),
      publishedAt: this.now().toISOString(),
    };
    try {
      await this.store.saveFormVersion(record);
    } catch (error) {
      if (error instanceof FormAuthorityVersionConflictError) {
        throw new FormAuthorityError(409, "version_exists", error.message);
      }
      throw error;
    }
    return record;
  }

  async getPublicDefinition(formId: string, version?: string): Promise<{ definition: PublicFormDefinition; version: string; hash: string }> {
    const published = version ? await this.store.getFormVersion(formId, version) : await this.store.getCurrentFormVersion(formId);
    if (!published) throw new FormAuthorityError(404, "form_not_found", "The form definition was not found.");
    return { definition: toPublicFormDefinition(published.definition), version: published.version, hash: published.hash };
  }

  async createSession(formId: string, principal: Principal): Promise<AuthoritativeSessionResponse> {
    const published = await this.store.getCurrentFormVersion(formId);
    if (!published) throw new FormAuthorityError(404, "form_not_found", "The form definition was not found.");
    await this.authorize("createSession", principal, { definition: published.definition, formId });
    const sessionId = this.idGenerator();
    const now = this.now().toISOString();
    const baseSession: AuthoritativeSessionRecord = {
      id: sessionId,
      formId,
      formVersion: published.version,
      definitionHash: published.hash,
      ownerId: principal.id,
      revision: 0,
      status: "draft",
      phase: "form",
      stageId: null,
      step: 0,
      engineState: {
        values: {},
        fieldOverrides: [],
        sectionOverrides: [],
        scriptErrors: [],
        variables: [],
        lookupChoices: [],
        lookupStatus: [],
        lookupErrors: [],
      },
      inputs: {},
      errors: [],
      createdAt: now,
      updatedAt: now,
    };
    const context = await this.contextFor(baseSession, principal, published.definition);
    const { session, view } = createAuthoritativeSessionRecord({
      id: sessionId,
      definition: published.definition,
      formVersion: published.version,
      definitionHash: published.hash,
      ownerId: principal.id,
      context,
      now,
    });
    await this.store.createSession(session);
    void view;
    return this.sessionResponse(session, published.definition, principal, published);
  }

  async getSession(sessionId: string, principal: Principal): Promise<AuthoritativeSessionResponse> {
    const session = await this.loadSessionOwned(sessionId, principal);
    const published = await this.loadDefinition(session.formId, session.formVersion);
    await this.authorize("readSession", principal, { session, definition: published.definition, principal });
    return this.sessionResponse(session, published.definition, principal, published);
  }

  private async assertRevision(
    session: AuthoritativeSessionRecord,
    expected: number,
    principal: Principal,
    published: PublishedFormVersion,
  ): Promise<void> {
    if (typeof expected !== "number" || !Number.isInteger(expected)) {
      throw new FormAuthorityError(400, "invalid_revision", "A numeric revision is required.");
    }
    if (session.revision !== expected) {
      // Include the current authoritative view so clients can resynchronise.
      throw await this.revisionConflict(session, principal, published);
    }
  }

  private async revisionConflict(
    session: AuthoritativeSessionRecord,
    principal: Principal,
    published: PublishedFormVersion,
    message = "The form state changed. Reload and try again.",
  ): Promise<FormAuthorityError> {
    const context = await this.contextFor(session, principal, published.definition);
    const view = renderAuthoritativeView(session, published.definition, context);
    return new FormAuthorityError(409, "revision_conflict", message, { currentRevision: session.revision }, view);
  }

  /**
   * Save with optimistic concurrency. When the store reports a mismatch, reload
   * the current record and throw a 409 including the authoritative view.
   */
  private async saveSessionChecked(
    next: AuthoritativeSessionRecord,
    expectedRevision: number,
    principal: Principal,
    published: PublishedFormVersion,
  ): Promise<void> {
    const saved = await this.store.saveSession(next, { expectedRevision });
    if (saved === false) {
      const current = await this.store.getSession(next.id);
      if (!current) throw new FormAuthorityError(404, "session_not_found", "The form session was not found.");
      throw await this.revisionConflict(current, principal, published);
    }
  }

  async applyInputs(
    sessionId: string,
    principal: Principal,
    revision: number,
    changes: Record<string, unknown>,
  ): Promise<AuthoritativeMutationResult> {
    const session = await this.loadSessionOwned(sessionId, principal);
    if (session.status === "submitted") {
      const published = await this.loadDefinition(session.formId, session.formVersion);
      throw new FormAuthorityError(409, "session_submitted", "This session has already been submitted.", undefined, renderAuthoritativeView(session, published.definition));
    }
    const published = await this.loadDefinition(session.formId, session.formVersion);
    await this.assertRevision(session, revision, principal, published);
    await this.authorize("applyInputs", principal, { session, definition: published.definition, principal });
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
      throw new FormAuthorityError(400, "invalid_changes", "changes must be an object keyed by field key.");
    }
    const context = await this.contextFor(session, principal, published.definition);
    const uploadCheck = await this.validateUploadChanges(published.definition, principal, changes);
    if (!uploadCheck.ok) {
      throw new FormAuthorityError(
        422,
        "input_rejected",
        "One or more inputs were rejected.",
        { rejected: uploadCheck.rejected },
        renderAuthoritativeView(session, published.definition, context),
      );
    }
    const result = applyAuthoritativeInputs(session, published.definition, uploadCheck.changes, context, this.now().toISOString());
    if (result.ok) await this.saveSessionChecked(result.session, session.revision, principal, published);
    return result;
  }

  async navigate(
    sessionId: string,
    principal: Principal,
    revision: number,
    action: string,
    targetStageId?: string,
  ): Promise<AuthoritativeMutationResult> {
    if (!["next", "previous", "goToStage"].includes(action)) {
      throw new FormAuthorityError(400, "invalid_action", 'action must be "next", "previous" or "goToStage".');
    }
    const session = await this.loadSessionOwned(sessionId, principal);
    if (session.status === "submitted") {
      const published = await this.loadDefinition(session.formId, session.formVersion);
      throw new FormAuthorityError(409, "session_submitted", "This session has already been submitted.", undefined, renderAuthoritativeView(session, published.definition));
    }
    const published = await this.loadDefinition(session.formId, session.formVersion);
    await this.assertRevision(session, revision, principal, published);
    await this.authorize("navigate", principal, { session, definition: published.definition, principal });
    const context = await this.contextFor(session, principal, published.definition);
    const result = navigateAuthoritativeSession(session, published.definition, action as "next" | "previous" | "goToStage", {
      targetStageId,
      context,
      now: this.now().toISOString(),
    });
    if (result.session.revision !== session.revision) {
      await this.saveSessionChecked(result.session, session.revision, principal, published);
    }
    return result;
  }

  async lookup(
    sessionId: string,
    principal: Principal,
    fieldKey: string,
    query: Record<string, unknown> = {},
  ): Promise<AuthoritativeLookupResponse> {
    const session = await this.loadSessionOwned(sessionId, principal);
    if (session.status === "submitted") throw new FormAuthorityError(409, "session_submitted", "This session has already been submitted.");
    const published = await this.loadDefinition(session.formId, session.formVersion);
    await this.authorize("lookup", principal, { session, definition: published.definition, principal });
    const definition = published.definition;
    const context = await this.contextFor(session, principal, definition);
    const adapter: FormLookupAdapter | undefined = this.options.lookupAdapter
      ? (request) =>
          this.options.lookupAdapter!({
            ...request,
            session,
            principal,
            query: query && typeof query === "object" && !Array.isArray(query) ? query : {},
          })
      : undefined;
    const engine = new FormEngine(definition, {
      tokens: context.tokens ?? {},
      now: context.now,
      functions: context.functions,
      lookupAdapter: adapter,
    });
    engine.restoreSnapshot(session.engineState);
    const field = engine.getField(fieldKey);
    if (!field) throw new FormAuthorityError(404, "field_not_found", `Field "${fieldKey}" was not found.`);
    if (!field.lookup) throw new FormAuthorityError(400, "not_a_lookup", `Field "${fieldKey}" has no lookup descriptor.`);
    if (field.type === "hidden" || !engine.isFieldVisible(field)) {
      throw new FormAuthorityError(403, "field_hidden", `Field "${fieldKey}" is not visible in the current form state.`);
    }
    if (!adapter) throw new FormAuthorityError(503, "lookup_unavailable", "No lookup adapter is configured.");
    await engine.loadFieldLookup(field, { force: true });
    const nextSession: AuthoritativeSessionRecord = {
      ...session,
      engineState: engine.exportSnapshot(),
      updatedAt: this.now().toISOString(),
    };
    await this.saveSessionChecked(nextSession, session.revision, principal, published);
    return {
      fieldKey,
      choices: engine.getFieldChoices(field),
      status: engine.getLookupStatus(fieldKey),
      error: engine.getLookupError(fieldKey),
    };
  }

  private async submittedReplayOrConflict(
    session: AuthoritativeSessionRecord,
    principal: Principal,
    published: PublishedFormVersion,
    idempotencyKey?: string,
  ): Promise<AuthoritativeMutationResult> {
    const context = await this.contextFor(session, principal, published.definition);
    const view = renderAuthoritativeView(session, published.definition, context);
    if (idempotencyKey && session.idempotencyKey === idempotencyKey) {
      return { ok: true, session, view };
    }
    throw new FormAuthorityError(409, "already_submitted", "This session has already been submitted.", undefined, view);
  }

  async submit(
    sessionId: string,
    principal: Principal,
    revision: number,
    idempotencyKey?: string,
  ): Promise<AuthoritativeMutationResult> {
    const session = await this.loadSessionOwned(sessionId, principal);
    const published = await this.loadDefinition(session.formId, session.formVersion);
    if (session.status === "submitted") {
      return this.submittedReplayOrConflict(session, principal, published, idempotencyKey);
    }
    await this.assertRevision(session, revision, principal, published);
    await this.authorize("submit", principal, { session, definition: published.definition, principal });
    const now = this.now().toISOString();
    const context = await this.contextFor(session, principal, published.definition);
    const evaluation = evaluateAuthoritativeSubmission(session, published.definition, context, now);
    if (!evaluation.ok) {
      const failed: AuthoritativeSessionRecord = {
        ...session,
        revision: session.revision + 1,
        updatedAt: now,
        engineState: evaluation.engineState,
        errors: evaluation.errors,
      };
      await this.saveSessionChecked(failed, session.revision, principal, published);
      return { ok: false, session: failed, view: evaluation.view, errors: evaluation.errors };
    }
    const payload = evaluation.payload!;
    await this.enforceSurveyQuotas(session.formId, published.definition, payload.values);
    const submitContext: FormAuthoritySubmitContext = {
      session,
      definition: published.definition,
      principal,
      payload,
      view: evaluation.view,
    };
    const actions = (payload.actions ?? []).filter((action) => !action.trigger || action.trigger === "submit");
    const submitPhaseActions = actions.filter((action) => action.phase === "submit");
    const postSubmitActions = actions.filter((action) => action.phase !== "submit");
    const outboxMode = this.options.actionMode === "outbox";
    let submitResult: FormAuthoritySubmitActionResult | void = undefined;
    if (submitPhaseActions.length > 0) {
      if (this.options.submitActions) {
        submitResult = await this.options.submitActions(submitPhaseActions, submitContext);
      } else if (!outboxMode && this.options.onAction) {
        for (const action of submitPhaseActions) {
          await this.options.onAction(action, submitContext);
        }
      } else {
        throw new FormAuthorityError(
          502,
          "submit_action_unavailable",
          "No handler is configured for synchronous submit actions.",
        );
      }
    }
    if (!outboxMode) {
      for (const action of postSubmitActions) {
        if (this.options.onAction) await this.options.onAction(action, submitContext);
      }
    }
    let outcome: Partial<AuthoritativeConfirmation> | void = undefined;
    if (this.options.onSubmit) outcome = await this.options.onSubmit(submitContext);
    const confirmation: AuthoritativeConfirmation = {
      ...(submitResult?.confirmation ?? {}),
      ...(outcome ?? {}),
      reference:
        typeof outcome?.reference === "string" && outcome.reference.trim() !== ""
          ? outcome.reference
          : typeof submitResult?.confirmation?.reference === "string" &&
              submitResult.confirmation.reference.trim() !== ""
            ? submitResult.confirmation.reference
            : defaultReference(),
      submittedAt: now,
    };
    const submittedPayload: FormSubmitPayload = {
      ...payload,
      ...(submitResult?.values ? { values: { ...payload.values, ...submitResult.values } } : {}),
      ...(submitResult?.tokens ? { tokens: { ...payload.tokens, ...submitResult.tokens } } : {}),
      reference: confirmation.reference,
    };
    const submitted: AuthoritativeSessionRecord = {
      ...session,
      revision: session.revision + 1,
      status: "submitted",
      phase: "success",
      engineState: evaluation.engineState,
      errors: [],
      updatedAt: now,
      submittedAt: now,
      confirmation,
      payload: submittedPayload,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    };
    const submission: FormAuthoritySubmissionRecord = {
      sessionId: session.id,
      formId: session.formId,
      formVersion: session.formVersion,
      ownerId: session.ownerId,
      reference: confirmation.reference,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      payload: submittedPayload,
      confirmation,
      submittedAt: now,
    };
    const outboxEvents: FormAuthorityOutboxEventInput[] = outboxMode
      ? postSubmitActions.map((action) => ({
          type: "action",
          sessionId: session.id,
          data: { action, payload: submittedPayload },
        }))
      : [];
    let saved: boolean | void;
    if (this.store.commitSubmission) {
      const commit: FormAuthoritySubmissionCommit = {
        expectedRevision: session.revision,
        submission,
        outbox: outboxEvents,
      };
      saved = await this.store.commitSubmission(submitted, commit);
    } else {
      saved = await this.store.saveSession(submitted, { expectedRevision: session.revision });
    }
    if (saved === false) {
      const current = await this.store.getSession(session.id);
      if (!current) throw new FormAuthorityError(404, "session_not_found", "The form session was not found.");
      if (current.status === "submitted") {
        return this.submittedReplayOrConflict(current, principal, published, idempotencyKey);
      }
      throw await this.revisionConflict(current, principal, published);
    }
    if (this.options.onSubmitted) {
      try {
        await this.options.onSubmitted({
          ...submitContext,
          session: submitted,
          payload: submittedPayload,
          submission,
        });
      } catch {
        // Side-effect hooks must not fail a submission that was already committed.
      }
    }
    const view = renderAuthoritativeView(submitted, published.definition, context);
    return { ok: true, session: submitted, view };
  }

  /**
   * Enforce configured survey quotas before commit. Counts matching committed
   * submissions for the same form across versions and throws 409 quota_exceeded
   * when a matched quota has no remaining capacity.
   */
  private async enforceSurveyQuotas(
    formId: string,
    definition: FormDefinition,
    values: Record<string, unknown>,
  ): Promise<void> {
    const config = getSurveyCapabilityConfig(definition);
    const quotas = (config.quotas ?? []).filter((quota) => quota && quota.id && quota.enabled !== false);
    if (quotas.length === 0) return;
    const matched = quotas.filter((quota) => valuesMatchSurveyQuota(values, quota));
    if (matched.length === 0) return;
    if (!this.store.listSubmissions) return;
    const existing = await this.store.listSubmissions({ formId, limit: 1_000_000, offset: 0 });
    const usedByQuota: Record<string, number> = {};
    for (const quota of quotas) {
      usedByQuota[quota.id] = existing.items.reduce((sum, submission) => {
        const valuesForSubmission = submission.payload?.values ?? {};
        if (!valuesMatchSurveyQuota(valuesForSubmission, quota)) return sum;
        return sum + surveyQuotaWeight(valuesForSubmission, quota);
      }, 0);
    }
    const outcomes = evaluateSurveyQuotas(quotas, values, usedByQuota);
    const exceeded = outcomes.find((outcome) => outcome.exceeded);
    if (!exceeded) return;
    const rule = quotas.find((quota) => quota.id === exceeded.quotaId);
    throw new FormAuthorityError(
      409,
      "quota_exceeded",
      exceeded.message ?? `The quota "${exceeded.label ?? exceeded.quotaId}" is full.`,
      {
        quotaId: exceeded.quotaId,
        ...(exceeded.label ? { label: exceeded.label } : {}),
        limit: exceeded.limit,
        used: exceeded.used,
        remaining: exceeded.remaining,
        ...(exceeded.weighted ? { weighted: true, weight: exceeded.weight } : {}),
        ...(rule?.fieldKey ? { fieldKey: rule.fieldKey } : {}),
      },
    );
  }

  /**
   * Submit a complete offline-captured payload. The payload is validated and
   * recalculated on the server against the current published version, then
   * committed using a deterministic session id derived from the owner and
   * clientSubmissionId. Replaying the same id + payload returns the original
   * confirmation; a different payload or stale form version returns 409 so the
   * client can surface a conflict without overwriting anything.
   */
  async submitOffline(
    formId: string,
    principal: Principal,
    input: AuthoritativeOfflineSubmissionInput,
  ): Promise<AuthoritativeMutationResult & { replayed?: boolean }> {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new FormAuthorityError(400, "invalid_body", "An offline submission payload is required.");
    }
    const clientSubmissionId = typeof input.clientSubmissionId === "string" ? input.clientSubmissionId.trim() : "";
    if (!clientSubmissionId || clientSubmissionId.length > 200) {
      throw new FormAuthorityError(400, "invalid_body", "clientSubmissionId must be a non-empty string of at most 200 characters.");
    }
    if (!input.values || typeof input.values !== "object" || Array.isArray(input.values)) {
      throw new FormAuthorityError(400, "invalid_body", "values must be an object keyed by field key.");
    }
    const published = await this.store.getCurrentFormVersion(formId);
    if (!published) throw new FormAuthorityError(404, "form_not_found", "The form definition was not found.");
    if (input.formVersion && input.formVersion !== published.version) {
      throw new FormAuthorityError(
        409,
        "form_version_conflict",
        "This offline submission was completed against a different form version. Reload the form and review your answers.",
        { currentVersion: published.version, currentHash: published.hash, queuedVersion: input.formVersion },
      );
    }
    if (input.definitionHash && input.definitionHash !== published.hash) {
      throw new FormAuthorityError(
        409,
        "form_version_conflict",
        "This offline submission was completed against a different form version. Reload the form and review your answers.",
        { currentVersion: published.version, currentHash: published.hash },
      );
    }
    await this.authorize("submit", principal, { definition: published.definition, formId, principal });
    const payloadHash = crypto
      .createHash("sha256")
      .update(stableJsonValue(input.values))
      .digest("hex");
    const sessionId = `offline-${crypto
      .createHash("sha256")
      .update(`${principal.id}\n${clientSubmissionId}`)
      .digest("hex")
      .slice(0, 32)}`;
    const now = this.now().toISOString();

    const replayOrConflict = async (
      existing: AuthoritativeSessionRecord,
      replayedPublished: PublishedFormVersion,
    ): Promise<AuthoritativeMutationResult & { replayed?: boolean }> => {
      if (existing.ownerId !== principal.id) {
        throw new FormAuthorityError(409, "offline_conflict", "This offline submission id belongs to another session.");
      }
      if (existing.status === "submitted") {
        const existingHash =
          typeof existing.confirmation?.offlinePayloadHash === "string"
            ? existing.confirmation.offlinePayloadHash
            : undefined;
        if (existing.idempotencyKey === clientSubmissionId && existingHash === payloadHash) {
          const context = await this.contextFor(existing, principal, replayedPublished.definition);
          return {
            ok: true,
            session: existing,
            view: renderAuthoritativeView(existing, replayedPublished.definition, context),
            replayed: true,
          };
        }
        throw new FormAuthorityError(
          409,
          "offline_conflict",
          "An offline submission with this client id has already been submitted with different answers.",
          {
            reason: "payload_mismatch",
            existingReference: existing.confirmation?.reference,
          },
        );
      }
      throw new FormAuthorityError(409, "offline_conflict", "An earlier offline submission attempt is still incomplete; retry the sync.", {
        reason: "incomplete_previous_attempt",
      });
    };

    const existing = await this.store.getSession(sessionId);
    if (existing && existing.status === "submitted") {
      const existingPublished = await this.loadDefinition(existing.formId, existing.formVersion);
      return replayOrConflict(existing, existingPublished);
    }
    if (existing && existing.ownerId !== principal.id) {
      throw new FormAuthorityError(409, "offline_conflict", "This offline submission id belongs to another session.");
    }

    const base = createAuthoritativeSessionRecord({
      id: sessionId,
      definition: published.definition,
      formVersion: published.version,
      definitionHash: published.hash,
      ownerId: principal.id,
      context: {},
      now,
    });
    const context = await this.contextFor(base.session, principal, published.definition);
    const uploadCheck = await this.validateUploadChanges(published.definition, principal, input.values);
    if (!uploadCheck.ok) {
      throw new FormAuthorityError(422, "input_rejected", "One or more inputs were rejected.", {
        rejected: uploadCheck.rejected,
      });
    }
    const applied = applyAuthoritativeOfflineInputs(base.session, published.definition, uploadCheck.changes, context, now);
    if (!applied.ok) {
      return { ok: false, session: applied.session, view: applied.view, rejected: applied.rejected, errors: [] };
    }
    const evaluation = evaluateAuthoritativeSubmission(applied.session, published.definition, context, now);
    if (!evaluation.ok) {
      return { ok: false, session: applied.session, view: evaluation.view, errors: evaluation.errors };
    }
    const session = applied.session;
    const payload = evaluation.payload!;
    await this.enforceSurveyQuotas(session.formId, published.definition, payload.values);
    const submitContext: FormAuthoritySubmitContext = {
      session,
      definition: published.definition,
      principal,
      payload,
      view: evaluation.view,
    };
    const actions = (payload.actions ?? []).filter((action) => !action.trigger || action.trigger === "submit");
    const submitPhaseActions = actions.filter((action) => action.phase === "submit");
    const postSubmitActions = actions.filter((action) => action.phase !== "submit");
    const outboxMode = this.options.actionMode === "outbox";
    let submitResult: FormAuthoritySubmitActionResult | void = undefined;
    if (submitPhaseActions.length > 0) {
      if (this.options.submitActions) {
        submitResult = await this.options.submitActions(submitPhaseActions, submitContext);
      } else if (!outboxMode && this.options.onAction) {
        for (const action of submitPhaseActions) {
          await this.options.onAction(action, submitContext);
        }
      } else {
        throw new FormAuthorityError(
          502,
          "submit_action_unavailable",
          "No handler is configured for synchronous submit actions.",
        );
      }
    }
    if (!outboxMode) {
      for (const action of postSubmitActions) {
        if (this.options.onAction) await this.options.onAction(action, submitContext);
      }
    }
    let outcome: Partial<AuthoritativeConfirmation> | void = undefined;
    if (this.options.onSubmit) outcome = await this.options.onSubmit(submitContext);
    const confirmation: AuthoritativeConfirmation = {
      ...(submitResult?.confirmation ?? {}),
      ...(outcome ?? {}),
      reference:
        typeof outcome?.reference === "string" && outcome.reference.trim() !== ""
          ? outcome.reference
          : typeof submitResult?.confirmation?.reference === "string" &&
              submitResult.confirmation.reference.trim() !== ""
            ? submitResult.confirmation.reference
            : defaultReference(),
      offlineClientSubmissionId: clientSubmissionId,
      offlinePayloadHash: payloadHash,
      ...(input.queuedAt ? { offlineQueuedAt: input.queuedAt } : {}),
      ...(input.deviceId ? { offlineDeviceId: input.deviceId } : {}),
    };
    const submittedPayload: FormSubmitPayload = {
      ...payload,
      ...(submitResult?.values ? { values: { ...payload.values, ...submitResult.values } } : {}),
      ...(submitResult?.tokens ? { tokens: { ...payload.tokens, ...submitResult.tokens } } : {}),
      reference: confirmation.reference,
    };
    const submitted: AuthoritativeSessionRecord = {
      ...session,
      revision: session.revision + 1,
      status: "submitted",
      phase: "success",
      engineState: evaluation.engineState,
      errors: [],
      updatedAt: now,
      submittedAt: now,
      confirmation,
      payload: submittedPayload,
      idempotencyKey: clientSubmissionId,
    };
    const submission: FormAuthoritySubmissionRecord = {
      sessionId: session.id,
      formId: session.formId,
      formVersion: session.formVersion,
      ownerId: session.ownerId,
      reference: confirmation.reference,
      idempotencyKey: clientSubmissionId,
      payload: submittedPayload,
      confirmation,
      submittedAt: now,
    };
    const outboxEvents: FormAuthorityOutboxEventInput[] = outboxMode
      ? postSubmitActions.map((action) => ({
          type: "action",
          sessionId: session.id,
          data: { action, payload: submittedPayload },
        }))
      : [];

    let persistedDraft: boolean | void = true;
    if (existing) {
      persistedDraft = await this.store.saveSession(session, { expectedRevision: existing.revision });
    } else {
      try {
        await this.store.createSession(session);
      } catch {
        const current = await this.store.getSession(sessionId);
        if (current?.status === "submitted") {
          const currentPublished = await this.loadDefinition(current.formId, current.formVersion);
          return replayOrConflict(current, currentPublished);
        }
        throw new FormAuthorityError(409, "offline_conflict", "An offline submission with this client id is already being processed.", {
          reason: "concurrent_sync",
        });
      }
    }
    if (persistedDraft === false) {
      const current = await this.store.getSession(sessionId);
      if (current?.status === "submitted") {
        const currentPublished = await this.loadDefinition(current.formId, current.formVersion);
        return replayOrConflict(current, currentPublished);
      }
      throw new FormAuthorityError(409, "offline_conflict", "The offline submission state changed during sync; retry.", {
        reason: "concurrent_sync",
      });
    }
    let saved: boolean | void;
    if (this.store.commitSubmission) {
      saved = await this.store.commitSubmission(submitted, {
        expectedRevision: session.revision,
        submission,
        outbox: outboxEvents,
      });
    } else {
      saved = await this.store.saveSession(submitted, { expectedRevision: session.revision });
    }
    if (saved === false) {
      const current = await this.store.getSession(sessionId);
      if (current?.status === "submitted") {
        const currentPublished = await this.loadDefinition(current.formId, current.formVersion);
        return replayOrConflict(current, currentPublished);
      }
      throw new FormAuthorityError(409, "offline_conflict", "The offline submission could not be committed because the state changed.", {
        reason: "concurrent_sync",
      });
    }
    if (this.options.onSubmitted) {
      try {
        await this.options.onSubmitted({
          ...submitContext,
          session: submitted,
          payload: submittedPayload,
          submission,
        });
      } catch {
        // Side-effect hooks must not fail a submission that was already committed.
      }
    }
    const view = renderAuthoritativeView(submitted, published.definition, context);
    return { ok: true, session: submitted, view, replayed: false };
  }

  /**
   * Execute one claimed outbox event. Hosts call this from their outbox worker;
   * failures are retried by completing/failing the event in the store.
   */
  async dispatchOutboxEvent(event: FormAuthorityOutboxEvent): Promise<void> {
    if (event.type !== "action") return;
    if (!this.options.onAction) {
      throw new Error("No action handler is configured for outbox actions.");
    }
    const data = event.data as { action?: FormAction; payload?: FormSubmitPayload } | null | undefined;
    if (!data?.action) throw new Error(`Outbox event "${event.id}" has no action.`);
    const session = await this.store.getSession(event.sessionId);
    if (!session) throw new Error(`Outbox event "${event.id}" references missing session "${event.sessionId}".`);
    const published = await this.loadDefinition(session.formId, session.formVersion);
    const principal: Principal = { id: session.ownerId };
    const context = await this.contextFor(session, principal, published.definition);
    const payload = data.payload ?? session.payload;
    if (!payload) throw new Error(`Outbox event "${event.id}" has no submission payload.`);
    const view = renderAuthoritativeView(session, published.definition, context);
    await this.options.onAction(data.action, {
      session,
      definition: published.definition,
      principal,
      payload,
      view,
    });
  }

  /** Look up the published definition for a session (used by the HTTP handler to wrap success responses). */
  async publishedForSession(session: AuthoritativeSessionRecord): Promise<PublishedFormVersion> {
    return this.loadDefinition(session.formId, session.formVersion);
  }

  async sessionResponseFor(
    session: AuthoritativeSessionRecord,
    principal: Principal,
  ): Promise<AuthoritativeSessionResponse> {
    const published = await this.loadDefinition(session.formId, session.formVersion);
    return this.sessionResponse(session, published.definition, principal, published);
  }

  /** Body limit getter for the HTTP layer. */
  get maxBodyBytes(): number {
    return this.options.maxBodyBytes ?? 1024 * 1024;
  }
}
