import { toComparableString } from "../expressions";

export type PropertyValueMode = "static" | "expression" | "legacy";

/** Read the explicit static/fx mode stored on Service Designer props. */
export function propValueMode(props: Record<string, unknown> | undefined, key: string): PropertyValueMode {
  const raw = props?.crownExpressionProps;
  if (!Array.isArray(raw)) return "legacy";
  return raw.some((item) => item === key) ? "expression" : "static";
}

export const VALIDATION_MASK_RE = /^\/([\s\S]*)\/([a-z]*)$/;
export const TOKEN_RE = /\{([^{}]+)\}/g;
export const ANSWERABLE_EXCLUDED = new Set(["html", "staticText", "line", "button", "subform", "autoLookup"]);

export function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "item"
  );
}

export function domIdFor(value: string): string {
  return `cf-${value.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "")}`;
}

export function parseBooleanProp(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value.trim().toLowerCase() === "true" || value.trim() === "1";
  return false;
}

export function parseNonNegativeInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.floor(value);
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : undefined;
}

export function stripTrailingZeroes(value: number): string {
  return Number.isInteger(value) ? String(value) : String(value).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

export function formatPounds(value: number): string {
  return `£${value.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function toDateInputValue(value: unknown): string {
  const text = toComparableString(value).trim();
  if (!text) return "";
  const uk = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (uk) return `${uk[3]}-${uk[2]!.padStart(2, "0")}-${uk[1]!.padStart(2, "0")}`;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  return iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : "";
}

export function toTimeInputValue(value: unknown): string {
  const text = toComparableString(value).trim();
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(text);
  if (!match) return "";
  return `${match[1]!.padStart(2, "0")}:${match[2]}${match[3] ? `:${match[3]}` : ""}`;
}

export function isoDateFromDate(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

export function nowIso(now: Date): string {
  return `${isoDateFromDate(now)}T${String(now.getUTCHours()).padStart(2, "0")}:${String(now.getUTCMinutes()).padStart(2, "0")}:${String(now.getUTCSeconds()).padStart(2, "0")}`;
}

export function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatTime(now: Date): string {
  return `${pad2(now.getUTCHours())}:${pad2(now.getUTCMinutes())}:${pad2(now.getUTCSeconds())}`;
}

export function regexFromMask(mask: string): RegExp | null {
  const trimmed = mask.trim();
  const literal = VALIDATION_MASK_RE.exec(trimmed);
  try {
    if (literal) {
      const flags = literal[2]!.replace(/[gy]/g, "");
      return new RegExp(literal[1]!, flags);
    }
    return new RegExp(trimmed);
  } catch {
    return null;
  }
}

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function isValidDateInput(text: string, type: "date" | "datetime" | string): boolean {
  if (type === "datetime") {
    const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text.trim());
    if (!match) return false;
    return (
      isValidCalendarDate(Number(match[1]), Number(match[2]), Number(match[3])) &&
      Number(match[4]) <= 23 &&
      Number(match[5]) <= 59 &&
      Number(match[6] ?? 0) <= 59
    );
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (iso) return isValidCalendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const uk = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text.trim());
  if (uk) return isValidCalendarDate(Number(uk[3]), Number(uk[2]), Number(uk[1]));
  return false;
}

export function indicesRemain(segments: string[], index: number): boolean {
  return index < segments.length - 1;
}

export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export const KNOWN_FIELD_TYPES = new Set([
  "text",
  "textarea",
  "richText",
  "html",
  "staticText",
  "radio",
  "checkbox",
  "select",
  "date",
  "datetime",
  "time",
  "number",
  "upload",
  "subform",
  "autoLookup",
  "button",
  "line",
  "mapSingle",
  "mapMultiple",
  "hidden",
  "password",
  "range",
  "spacer",
]);
