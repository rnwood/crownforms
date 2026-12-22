import type { FieldView, FormSnapshot, SectionView, ValidationError } from "@crownforms/core";

export const OTHER_VALUE = "Other";
export const OTHER_KEY_SUFFIX = "__other";

const GENERIC_REQUIRED_MESSAGES = new Set([
  "This field is required",
  "This Field Is Required",
  "This information is required",
  "This Information Is Required",
]);

export function findFieldByKey(sections: SectionView[], key: string): FieldView | undefined {
  for (const section of sections) {
    for (const field of section.fields) {
      if (field.key === key) return field;
      if (field.instances) {
        for (const instance of field.instances) {
          const found = findFieldByKey(instance.sections, key);
          if (found) return found;
        }
      }
    }
  }
  return undefined;
}

/**
 * GDS error summary links should identify the question. Service Designer often
 * supplies only the generic "This field is required", so prefix the visible
 * field label in that case while leaving bespoke messages untouched.
 */
export function errorSummaryText(error: ValidationError, snapshot: FormSnapshot): string {
  if (!GENERIC_REQUIRED_MESSAGES.has(error.message)) return error.message;
  const field = findFieldByKey(snapshot.sections, error.key);
  if (!field || !field.label) return error.message;
  return `${field.label}: ${error.message}`;
}

export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

function safeSourceClasses(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .split(/\s+/)
    .filter((token) => /^[A-Za-z][A-Za-z0-9_-]*$/.test(token))
    .join(" ");
}

export function describedBy(...values: Array<string | false | null | undefined>): string | undefined {
  const joined = values.filter(Boolean).join(" ");
  return joined || undefined;
}

export function hintId(field: FieldView): string {
  return `${field.domId}-hint`;
}

export function errorId(field: FieldView): string {
  return `${field.domId}-error`;
}

export function countInfoId(field: FieldView): string {
  return `${field.domId}-count-info`;
}

export function stringValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function numericWidth(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    const parsed = Number(value);
    return parsed > 0 ? parsed : null;
  }
  return null;
}

export function gdsInputWidth(value: unknown): string {
  const width = numericWidth(value);
  if (width === null) return "";
  if (width <= 2) return "govuk-input--width-2";
  if (width <= 3) return "govuk-input--width-3";
  if (width <= 4) return "govuk-input--width-4";
  if (width <= 5) return "govuk-input--width-5";
  if (width <= 10) return "govuk-input--width-10";
  if (width <= 20) return "govuk-input--width-20";
  if (width <= 30) return "govuk-input--width-30";
  return "";
}

export function sourceClass(field: FieldView, key: "outerClass" | "labelClass" | "inputClass"): string {
  return safeSourceClasses(field.props[key]);
}

export function inputModeForType(type: string): "text" | "numeric" | "decimal" | undefined {
  if (type === "number") return "decimal";
  if (type === "date" || type === "datetime" || type === "time") return "numeric";
  return undefined;
}

export function interpolateLabelForDisplay(label: string): string {
  return label;
}
