import { createHash } from "node:crypto";
import type { FormAuthoritySubmissionRecord } from "@crownforms/server";
import {
  walkFormFields,
  type FormDefinition,
  type FormField,
  type SubmissionDocumentRow,
} from "@crownforms/core";

export interface SignatureEvidence {
  fieldKey: string;
  label: string;
  hash: string;
  algorithm: "sha256";
  length: number;
}

export interface SubmissionEvidence {
  algorithm: "sha256";
  generatedAt: string;
  sessionId: string;
  formId: string;
  formVersion: string;
  reference: string;
  submittedAt: string;
  payloadHash: string;
  confirmationHash: string;
  signatureFields: SignatureEvidence[];
  /** Canonical value map hashed with SHA-256 (values may contain personal data; store/transmit carefully). */
  valuesDigest: string;
}

function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(String(value));
}

export function sha256Hex(value: unknown): string {
  const input = typeof value === "string" ? value : canonicalJson(value);
  return createHash("sha256").update(input).digest("hex");
}

function fieldsByKey(definition: FormDefinition | undefined): Map<string, FormField> {
  const fields = new Map<string, FormField>();
  if (!definition) return fields;
  for (const section of definition.sections) {
    walkFormFields(section.fields, (field) => fields.set(field.key, field));
  }
  return fields;
}

/** Stable cryptographic evidence for a submitted record and any signature fields. */
export function createSubmissionEvidence(
  submission: FormAuthoritySubmissionRecord,
  definition: FormDefinition | undefined,
  generatedAt: string = new Date().toISOString(),
): SubmissionEvidence {
  const fields = fieldsByKey(definition);
  const values = submission.payload?.values ?? {};
  const signatureFields: SignatureEvidence[] = [];
  for (const [key, value] of Object.entries(values)) {
    const field = fields.get(key);
    const signatureLike = field?.type === "signature" || /^data:image\/(png|jpeg|jpg|svg\+xml);base64,/i.test(String(value ?? ""));
    if (!signatureLike || typeof value !== "string" || value === "") continue;
    signatureFields.push({
      fieldKey: key,
      label: field?.label ?? key,
      hash: sha256Hex(value),
      algorithm: "sha256",
      length: value.length,
    });
  }
  signatureFields.sort((a, b) => a.fieldKey.localeCompare(b.fieldKey));
  return {
    algorithm: "sha256",
    generatedAt,
    sessionId: submission.sessionId,
    formId: submission.formId,
    formVersion: submission.formVersion,
    reference: submission.reference,
    submittedAt: submission.submittedAt,
    payloadHash: sha256Hex(submission.payload ?? null),
    confirmationHash: sha256Hex(submission.confirmation ?? null),
    valuesDigest: sha256Hex(values),
    signatureFields,
  };
}

function fieldSections(definition: FormDefinition | undefined): Map<string, string> {
  const sections = new Map<string, string>();
  if (!definition) return sections;
  for (const section of definition.sections) {
    walkFormFields(section.fields, (field) => {
      if (!sections.has(field.key)) sections.set(field.key, section.title || section.id);
    });
  }
  return sections;
}

export function createConfirmationDocument(
  submission: FormAuthoritySubmissionRecord,
  definition: FormDefinition | undefined,
  options: { generatedAt?: string } = {},
): { title: string; rows: SubmissionDocumentRow[]; evidence: SubmissionEvidence } {
  const evidence = createSubmissionEvidence(submission, definition, options.generatedAt);
  const fields = fieldsByKey(definition);
  const sectionsByKey = fieldSections(definition);
  const values = submission.payload?.values ?? {};
  const rows: SubmissionDocumentRow[] = [];
  const orderedKeys = [...Object.keys(values)].sort((a, b) => {
    const aField = fields.get(a);
    const bField = fields.get(b);
    if (aField && bField) return 0;
    if (aField) return -1;
    if (bField) return 1;
    return a.localeCompare(b);
  });
  for (const key of orderedKeys) {
    const field = fields.get(key);
    const value = values[key];
    if (value === undefined) continue;
    let display: string;
    if (field?.type === "signature" || evidence.signatureFields.some((entry) => entry.fieldKey === key)) {
      display = `Signed (SHA-256 ${evidence.signatureFields.find((entry) => entry.fieldKey === key)?.hash.slice(0, 16) ?? ""}...)`;
    } else if (value === null || value === "") {
      display = "(blank)";
    } else if (Array.isArray(value)) {
      display = value
        .map((item) => {
          if (item && typeof item === "object" && "name" in item) return String((item as { name?: unknown }).name ?? "");
          return typeof item === "object" ? JSON.stringify(item) : String(item);
        })
        .join(", ");
    } else if (typeof value === "object") {
      display = JSON.stringify(value);
    } else {
      display = String(value);
    }
    const section = sectionsByKey.get(key);
    rows.push({
      label: field?.label || key,
      value: display,
      key,
      ...(section ? { section } : {}),
    });
  }
  const title = definition?.title || definition?.name || "Submission summary";
  return { title, rows, evidence };
}
