import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  applyAuthoritativeInputs,
  createAuthoritativeSessionRecord,
  evaluateAuthoritativeSubmission,
  FormEngine,
  isFormDefinition,
  navigateAuthoritativeSession,
  renderAuthoritativeView,
  toPublicFormDefinition,
  walkFormFields,
  type AuthoritativeConfirmation,
  type AuthoritativeContext,
  type AuthoritativeLookupResponse,
  type AuthoritativeMutationResult,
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
  } | null;
  private readonly memoryUploads = new Map<string, { record: StoredUploadRecord; data: Uint8Array }>();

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
      const directory = uploadOptions.directory ? path.resolve(uploadOptions.directory) : undefined;
      if (directory) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      this.uploadConfig = {
        maxBytes: Math.max(1, Math.floor(uploadOptions.maxBytes ?? 10 * 1024 * 1024)),
        ...(uploadOptions.allowedTypes?.length
          ? { allowedTypes: uploadOptions.allowedTypes.map((entry) => entry.trim().toLowerCase()).filter(Boolean) }
          : {}),
        ...(directory ? { directory } : {}),
        idGenerator: uploadOptions.idGenerator ?? (() => crypto.randomUUID()),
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

  private readUploadRecord(id: string): StoredUploadRecord | undefined {
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(id)) return undefined;
    if (!this.uploadConfig?.directory) return this.memoryUploads.get(id)?.record;
    const paths = this.uploadPaths(id);
    if (!paths || !fs.existsSync(paths.meta)) return undefined;
    try {
      const parsed = JSON.parse(fs.readFileSync(paths.meta, "utf8")) as Partial<StoredUploadRecord>;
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
    const record: StoredUploadRecord = {
      id,
      ownerId: principal.id,
      name,
      size: data.byteLength,
      type,
      createdAt: this.now().toISOString(),
    };
    if (config.directory) {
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
    const record = this.readUploadRecord(id);
    if (!record) throw new FormAuthorityError(404, "upload_not_found", "The uploaded file was not found.");
    if (record.ownerId !== principal.id) {
      throw new FormAuthorityError(403, "forbidden", "You do not have access to this uploaded file.");
    }
    let data: Uint8Array;
    if (config.directory) {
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

  async deleteUpload(principal: Principal, id: string): Promise<void> {
    const config = this.requireUploadConfig();
    const record = this.readUploadRecord(id);
    if (!record) throw new FormAuthorityError(404, "upload_not_found", "The uploaded file was not found.");
    if (record.ownerId !== principal.id) {
      throw new FormAuthorityError(403, "forbidden", "You do not have access to this uploaded file.");
    }
    if (config.directory) {
      const paths = this.uploadPaths(id)!;
      fs.rmSync(paths.bytes, { force: true });
      fs.rmSync(paths.meta, { force: true });
    } else {
      this.memoryUploads.delete(id);
    }
  }

  /** Verify that every referenced upload exists and belongs to the principal. */
  private validateUploadChanges(
    definition: FormDefinition,
    principal: Principal,
    changes: Record<string, unknown>,
  ):
    | { ok: true; changes: Record<string, unknown> }
    | { ok: false; rejected: Array<{ fieldKey: string; code: string; message: string }> } {
    const fields = new Map<string, FormField>();
    for (const section of definition.sections) {
      walkFormFields(section.fields, (field) => fields.set(field.key, field));
    }
    const rejected: Array<{ fieldKey: string; code: string; message: string }> = [];
    const canonicaliseValue = (fieldKey: string, field: FormField, value: unknown): unknown => {
      if (field.type === "repeater") {
        if (!Array.isArray(value)) return value;
        return value.map((entry) => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
          const next: Record<string, unknown> = { ...(entry as Record<string, unknown>) };
          for (const [childKey, childValue] of Object.entries(next)) {
            const child = fields.get(childKey);
            if (!child) continue;
            next[childKey] = canonicaliseValue(childKey, child, childValue);
          }
          return next;
        });
      }
      if (field.type !== "file") return value;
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
        const record = this.readUploadRecord(id.trim());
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
      output[fieldKey] = field ? canonicaliseValue(fieldKey, field, value) : value;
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
    const uploadCheck = this.validateUploadChanges(published.definition, principal, changes);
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
    const submitContext: FormAuthoritySubmitContext = {
      session,
      definition: published.definition,
      principal,
      payload,
      view: evaluation.view,
    };
    const actions = payload.actions ?? [];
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
    const view = renderAuthoritativeView(submitted, published.definition, context);
    return { ok: true, session: submitted, view };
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
