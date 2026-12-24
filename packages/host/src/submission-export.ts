import { strToU8, zipSync } from "fflate";
import type {
  FormAuthorityStore,
  FormAuthoritySubmissionRecord,
  UploadedFileMetadata,
} from "@crownforms/server";
import {
  applyPiiPolicyToValue,
  mergePiiReports,
  type PiiExportSummary,
  type PiiPolicy,
  type PiiRedactionReport,
} from "./pii";

export type SubmissionExportFormat = "csv" | "json" | "manifest" | "zip";

export interface SubmissionExportFilters {
  formId?: string;
  from?: string;
  to?: string;
}

export interface ExportFileReference {
  fieldPath: string;
  id: string;
  name: string;
  size: number;
  type: string;
}

export interface SubmissionFileManifestFile extends ExportFileReference {
  sessionId: string;
  reference: string;
  formId: string;
  formTitle: string;
  zipPath: string | null;
  included: boolean;
  reason?: string;
}

export interface SubmissionFileManifest {
  exportedAt: string;
  count: number;
  fileReferences: number;
  uniqueFiles: number;
  filesIncluded: number;
  filesMissing: number;
  filters: { formId?: string; from?: string; to?: string };
  files: SubmissionFileManifestFile[];
  /** PII redaction summary applied before collecting file references. */
  pii?: PiiExportSummary;
}

export interface BuiltSubmissionExport {
  format: SubmissionExportFormat;
  filename: string;
  contentType: string;
  body: string | Uint8Array;
  count: number;
  scope: string;
  manifest: SubmissionFileManifest | null;
  /** PII redaction summary (field paths and counts only; never original values). */
  pii: PiiExportSummary;
  /** Audit-safe summary (counts/filters only, no submission payload values). */
  summary: {
    format: SubmissionExportFormat;
    count: number;
    from?: string;
    to?: string;
    fileReferences?: number;
    uniqueFiles?: number;
    filesIncluded?: number;
    filesMissing?: number;
    pii: PiiExportSummary;
  };
}

export interface BuildSubmissionExportOptions {
  store: Required<Pick<FormAuthorityStore, "listSubmissions" | "getFormVersion">>;
  format: SubmissionExportFormat;
  filters: SubmissionExportFilters;
  /** ISO timestamp used for filenames, manifests and exportedAt fields. */
  exportedAt: string;
  /** Optional scoped form allow-list (null/undefined means all forms). */
  allowedFormIds?: Set<string> | null;
  readUpload?: (id: string) => Promise<{ metadata: UploadedFileMetadata; data: Uint8Array } | undefined>;
  readUploadMetadata?: (id: string) => Promise<UploadedFileMetadata | undefined>;
  /** Resolve the effective PII policy for a form (form-specific override or global `*`). */
  resolvePiiPolicy?: (formId: string) => PiiPolicy | undefined;
  /** Set false only for an audited privileged bypass; policies still redact when true/omitted. */
  redactPii?: boolean;
}

export function safeFilename(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "export";
}

function safeExportFileName(value: string): string {
  const cleaned = value
    .split(/[\\/]/)
    .pop()!
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[<>:"|?*]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  const safe = safeFilename(cleaned);
  return safe === "export" || /^\.+$/.test(safe) ? "file" : safe;
}

function exportZipPath(uploadId: string, name: string): string {
  return `files/${safeFilename(uploadId)}/${safeExportFileName(name)}`;
}

function isExportFileMetadata(value: unknown): value is UploadedFileMetadata {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    /^[A-Za-z0-9_-]{1,160}$/.test(record.id) &&
    typeof record.name === "string" &&
    typeof record.size === "number" &&
    Number.isFinite(record.size) &&
    record.size >= 0 &&
    typeof record.type === "string"
  );
}

function collectSubmissionFileReferences(value: unknown, path: string, output: ExportFileReference[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectSubmissionFileReferences(item, `${path}[${index}]`, output));
    return;
  }
  if (!value || typeof value !== "object") return;
  if (isExportFileMetadata(value)) {
    output.push({
      fieldPath: path || "value",
      id: value.id,
      name: value.name,
      size: value.size,
      type: value.type,
    });
    return;
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    collectSubmissionFileReferences(nested, path ? `${path}.${key}` : key, output);
  }
}

/**
 * Build a submission export (CSV, JSON, file manifest or ZIP archive) shared by
 * the admin API and the scheduled-export worker. Permission checks are the
 * caller's responsibility (`allowedFormIds` can narrow to permitted forms).
 */
export async function buildSubmissionExport(options: BuildSubmissionExportOptions): Promise<BuiltSubmissionExport> {
  const { store, format, filters, exportedAt } = options;
  const formIdParam = filters.formId;
  const from = filters.from;
  const to = filters.to;
  const scope = formIdParam ?? "all-forms";
  const stamp = exportedAt.replace(/[:.]/g, "-");
  const filenameStem = `submissions-${safeFilename(scope)}-${stamp}`;

  const all = await store.listSubmissions({
    ...(formIdParam ? { formId: formIdParam } : {}),
    limit: 1_000_000,
    offset: 0,
  });
  const filtered = all.items.filter((submission) => {
    if (options.allowedFormIds && !options.allowedFormIds.has(submission.formId)) return false;
    if (from && submission.submittedAt < from) return false;
    if (to && submission.submittedAt > to) return false;
    return true;
  });

  const titleCache = new Map<string, string | undefined>();
  const loadFormTitle = async (formId: string, formVersion: string): Promise<string> => {
    const key = `${formId}@${formVersion}`;
    if (titleCache.has(key)) return titleCache.get(key) ?? "";
    let title = "";
    try {
      const published = await store.getFormVersion(formId, formVersion);
      if (published) title = published.definition.title ?? published.definition.name ?? "";
    } catch {
      title = "";
    }
    titleCache.set(key, title);
    return title;
  };

  const rows: Array<{
    sessionId: string;
    formId: string;
    formTitle: string;
    formVersion: string;
    ownerId: string;
    reference: string;
    submittedAt: string;
    idempotencyKey: string;
    values: Record<string, unknown>;
    tokens: Record<string, unknown>;
    confirmation: FormAuthoritySubmissionRecord["confirmation"];
  }> = [];
  const piiReports: PiiRedactionReport[] = [];
  const piiPoliciesUsed = new Set<string>();
  let piiRowsRedacted = 0;
  const redactPii = options.redactPii !== false;
  for (const submission of filtered) {
    const formTitle = await loadFormTitle(submission.formId, submission.formVersion);
    let values = submission.payload?.values ?? {};
    let tokens = submission.payload?.tokens ?? {};
    let confirmation = submission.confirmation;
    const policy = options.resolvePiiPolicy?.(submission.formId);
    if (policy && policy.redactExports) {
      piiPoliciesUsed.add(policy.formId);
      if (redactPii) {
        const valueOutcome = applyPiiPolicyToValue(values, policy);
        const tokenOutcome = applyPiiPolicyToValue(tokens, policy);
        const confirmationOutcome = confirmation ? applyPiiPolicyToValue(confirmation, policy) : undefined;
        const rowReports = [
          valueOutcome.report,
          tokenOutcome.report,
          ...(confirmationOutcome ? [confirmationOutcome.report] : []),
        ];
        if (rowReports.some((report) => report.matches > 0)) piiRowsRedacted += 1;
        piiReports.push(...rowReports);
        values = valueOutcome.value as Record<string, unknown>;
        tokens = tokenOutcome.value as Record<string, unknown>;
        confirmation = confirmationOutcome?.value as FormAuthoritySubmissionRecord["confirmation"];
      }
    }
    rows.push({
      sessionId: submission.sessionId,
      formId: submission.formId,
      formTitle,
      formVersion: submission.formVersion,
      ownerId: submission.ownerId,
      reference: submission.reference,
      submittedAt: submission.submittedAt,
      idempotencyKey: submission.idempotencyKey ?? "",
      values,
      tokens,
      confirmation,
    });
  }
  const piiSummary = mergePiiReports(piiReports, {
    policies: piiPoliciesUsed,
    bypassed: !redactPii && piiPoliciesUsed.size > 0,
    rowsRedacted: piiRowsRedacted,
  });

  let fileManifest: SubmissionFileManifest | null = null;
  const uploadStates = new Map<string, { metadata?: UploadedFileMetadata; data?: Uint8Array; error?: string }>();
  if (format === "manifest" || format === "zip") {
    const references: Array<
      ExportFileReference & { sessionId: string; reference: string; formId: string; formTitle: string }
    > = [];
    for (const row of rows) {
      const rowReferences: ExportFileReference[] = [];
      collectSubmissionFileReferences(row.values, "", rowReferences);
      for (const reference of rowReferences) {
        references.push({
          ...reference,
          sessionId: row.sessionId,
          reference: row.reference,
          formId: row.formId,
          formTitle: row.formTitle,
        });
      }
    }
    const uniqueIds = [...new Set(references.map((reference) => reference.id))];
    for (const id of uniqueIds) {
      try {
        if (format === "zip") {
          if (!options.readUpload) {
            uploadStates.set(id, { error: "upload_reader_unavailable" });
            continue;
          }
          const stored = await options.readUpload(id);
          uploadStates.set(
            id,
            stored ? { metadata: stored.metadata, data: stored.data } : { error: "upload_not_found" },
          );
        } else {
          let metadata: UploadedFileMetadata | undefined;
          if (options.readUploadMetadata) metadata = await options.readUploadMetadata(id);
          else if (options.readUpload) metadata = (await options.readUpload(id))?.metadata;
          else {
            uploadStates.set(id, { error: "upload_reader_unavailable" });
            continue;
          }
          uploadStates.set(id, metadata ? { metadata } : { error: "upload_not_found" });
        }
      } catch {
        uploadStates.set(id, { error: "upload_read_failed" });
      }
    }
    const files: SubmissionFileManifestFile[] = references.map((reference) => {
      const state = uploadStates.get(reference.id);
      const metadata = state?.metadata;
      const included = Boolean(metadata && (format === "manifest" || state?.data));
      return {
        ...reference,
        name: metadata?.name ?? reference.name,
        size: metadata?.size ?? reference.size,
        type: metadata?.type ?? reference.type,
        zipPath: included ? exportZipPath(reference.id, metadata?.name ?? reference.name) : null,
        included,
        ...(!included ? { reason: state?.error ?? "upload_not_found" } : {}),
      };
    });
    const fileStates = [...uploadStates.values()];
    const filesIncluded = fileStates.filter((state) =>
      Boolean(state.metadata && (format === "manifest" || state.data)),
    ).length;
    fileManifest = {
      exportedAt,
      count: rows.length,
      fileReferences: files.length,
      uniqueFiles: uploadStates.size,
      filesIncluded,
      filesMissing: fileStates.length - filesIncluded,
      filters: { ...(formIdParam ? { formId: formIdParam } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) },
      files,
      pii: piiSummary,
    };
  }

  const summary: BuiltSubmissionExport["summary"] = {
    format,
    count: rows.length,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(fileManifest
      ? {
          fileReferences: fileManifest.fileReferences,
          uniqueFiles: fileManifest.uniqueFiles,
          filesIncluded: fileManifest.filesIncluded,
          filesMissing: fileManifest.filesMissing,
        }
      : {}),
    pii: piiSummary,
  };
  const base = { format, count: rows.length, scope, manifest: fileManifest, pii: piiSummary, summary };

  if (format === "json") {
    return {
      ...base,
      filename: `${filenameStem}.json`,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({ exportedAt, count: rows.length, pii: piiSummary, items: rows }, null, 2),
    };
  }
  if (format === "manifest" && fileManifest) {
    return {
      ...base,
      filename: `${filenameStem}.manifest.json`,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify(fileManifest, null, 2),
    };
  }
  if (format === "zip" && fileManifest) {
    const entries: Record<string, Uint8Array> = {
      "manifest.json": strToU8(JSON.stringify(fileManifest, null, 2)),
      "submissions.json": strToU8(JSON.stringify({ exportedAt, count: rows.length, pii: piiSummary, items: rows }, null, 2)),
    };
    for (const [id, state] of uploadStates) {
      if (!state.data || !state.metadata) continue;
      entries[exportZipPath(id, state.metadata.name)] = state.data;
    }
    return {
      ...base,
      filename: `${filenameStem}.zip`,
      contentType: "application/zip",
      body: zipSync(entries, { level: 6 }),
    };
  }

  const valueKeys = new Set<string>();
  for (const row of rows) for (const key of Object.keys(row.values)) valueKeys.add(key);
  const sortedValueKeys = [...valueKeys].sort();
  const header = [
    "sessionId",
    "formId",
    "formTitle",
    "formVersion",
    "ownerId",
    "reference",
    "submittedAt",
    "idempotencyKey",
    ...sortedValueKeys.map((key) => `value:${key}`),
  ];
  const csvEscape = (value: unknown): string => {
    let text: string;
    if (value === null || value === undefined) text = "";
    else if (typeof value === "object") text = JSON.stringify(value);
    else text = String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [header.map(csvEscape).join(",")];
  for (const row of rows) {
    const cells: unknown[] = [
      row.sessionId,
      row.formId,
      row.formTitle,
      row.formVersion,
      row.ownerId,
      row.reference,
      row.submittedAt,
      row.idempotencyKey,
      ...sortedValueKeys.map((key) => row.values[key]),
    ];
    lines.push(cells.map(csvEscape).join(","));
  }
  return {
    ...base,
    filename: `${filenameStem}.csv`,
    contentType: "text/csv; charset=utf-8",
    body: `${lines.join("\r\n")}\r\n`,
  };
}
