import type { FormDefinition, FormField, FormFileValue } from "@crownforms/core";

export const FILE_UPLOADS_UNAVAILABLE_MESSAGE = "File uploads are not available in this service";

export function fileValues(value: unknown): FormFileValue[] {
  if (!Array.isArray(value)) return [];
  const output: FormFileValue[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Partial<FormFileValue> & { name?: unknown; size?: unknown; type?: unknown };
    output.push({
      id: typeof record.id === "string" ? record.id : "",
      name: typeof record.name === "string" && record.name ? record.name : "File",
      size: typeof record.size === "number" ? record.size : 0,
      type: typeof record.type === "string" ? record.type : "",
    });
  }
  return output;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} bytes`;
}

export function shouldAllowMultipleFiles(field: FormField): boolean {
  if (field.type === "image" && field.image) return field.image.multiple === true;
  if (field.multiple) return true;
  const maxFiles = field.validation?.maxFiles;
  return maxFiles !== undefined && maxFiles > 1;
}

/** Client-side pre-upload check mirroring the engine's file validation defaults. */
export function validateSelectedFile(
  field: FormField,
  file: File,
  existingCount: number,
  maxBytes?: number,
): string | undefined {
  const rules = field.validation ?? {};
  const limit = rules.maxFiles ?? (shouldAllowMultipleFiles(field) ? undefined : 1);
  if (limit !== undefined && existingCount >= limit) {
    return rules.maxFilesMessage || `You can upload a maximum of ${limit} files`;
  }
  const acceptRules = rules.accept?.map((entry) => entry.trim().toLowerCase()).filter(Boolean) ?? [];
  const accept = acceptRules.length > 0 ? acceptRules : field.type === "image" ? ["image/*"] : [];
  if (accept.length > 0) {
    const name = file.name.toLowerCase();
    const type = (file.type || "").toLowerCase();
    const allowed = accept.some((entry) =>
      entry.startsWith(".")
        ? name.endsWith(entry)
        : entry.endsWith("/*")
          ? type.startsWith(entry.slice(0, -1))
          : type === entry,
    );
    if (!allowed) return rules.fileTypeMessage || "Choose a file in the correct format";
  }
  const sizeLimit =
    maxBytes !== undefined
      ? maxBytes
      : rules.maxFileSizeMb !== undefined
        ? rules.maxFileSizeMb * 1024 * 1024
        : undefined;
  if (sizeLimit !== undefined && file.size > sizeLimit) {
    return rules.maxFileSizeMessage || `The file must be smaller than ${Math.max(1, Math.round(sizeLimit / (1024 * 1024)))}MB`;
  }
  return undefined;
}

export function localReference(): string {
  return `CF-${Date.now().toString().slice(-6)}`;
}

export function readValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

export function interpolateMessage(template: string, form: FormDefinition, reference: string, submittedAt: string): string {
  return template
    .replaceAll("{{0}}", reference)
    .replaceAll("#HIDDENUNQFORMREFNO#", reference)
    .replaceAll("{{1}}", form.title ?? form.name)
    .replaceAll("{{5}}", submittedAt.slice(0, 10));
}

export function messageHasMarkup(message: string): boolean {
  return /<\/?[a-z][\s\S]*>/i.test(message);
}

export function describedBy(id: string, hint?: string, error?: string): string | undefined {
  const ids = [hint ? `${id}-hint` : "", error ? `${id}-error` : ""].filter(Boolean);
  return ids.length ? ids.join(" ") : undefined;
}

export function scrollToTop(): void {
  if (typeof window !== "undefined") window.scrollTo(0, 0);
}
