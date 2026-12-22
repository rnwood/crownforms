import type {
  AuthoritativeSessionRecord,
  FormDefinition,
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

export interface FormAuthorityStore {
  saveFormVersion(record: PublishedFormVersion): Promise<void> | void;
  getFormVersion(formId: string, version: string): Promise<PublishedFormVersion | undefined> | PublishedFormVersion | undefined;
  /** Latest published version for a form. */
  getCurrentFormVersion(formId: string): Promise<PublishedFormVersion | undefined> | PublishedFormVersion | undefined;
  createSession(record: AuthoritativeSessionRecord): Promise<void> | void;
  getSession(sessionId: string): Promise<AuthoritativeSessionRecord | undefined> | AuthoritativeSessionRecord | undefined;
  saveSession(record: AuthoritativeSessionRecord): Promise<void> | void;
}

/** In-memory store for development, tests and single-process deployments. */
export class MemoryFormAuthorityStore implements FormAuthorityStore {
  private readonly forms = new Map<string, Map<string, PublishedFormVersion>>();
  private readonly currentVersions = new Map<string, string>();
  private readonly sessions = new Map<string, AuthoritativeSessionRecord>();

  saveFormVersion(record: PublishedFormVersion): void {
    let versions = this.forms.get(record.formId);
    if (!versions) {
      versions = new Map();
      this.forms.set(record.formId, versions);
    }
    versions.set(record.version, structuredClone(record));
    this.currentVersions.set(record.formId, record.version);
  }

  getFormVersion(formId: string, version: string): PublishedFormVersion | undefined {
    const record = this.forms.get(formId)?.get(version);
    return record ? structuredClone(record) : undefined;
  }

  getCurrentFormVersion(formId: string): PublishedFormVersion | undefined {
    const version = this.currentVersions.get(formId);
    return version ? this.getFormVersion(formId, version) : undefined;
  }

  createSession(record: AuthoritativeSessionRecord): void {
    this.sessions.set(record.id, structuredClone(record));
  }

  getSession(sessionId: string): AuthoritativeSessionRecord | undefined {
    const record = this.sessions.get(sessionId);
    return record ? structuredClone(record) : undefined;
  }

  saveSession(record: AuthoritativeSessionRecord): void {
    this.sessions.set(record.id, structuredClone(record));
  }
}
