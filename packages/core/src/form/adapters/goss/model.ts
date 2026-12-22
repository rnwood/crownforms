import type { FormChoice, FormValidation } from "../../model/types";

/** Raw GOSS iCM structures as observed in public exports. */
export interface GossProperty {
  NAME?: string;
  TYPE?: string;
  VALUE?: unknown;
}
export type GossProperties = Record<string, GossProperty>;
export interface GossField {
  ID?: string;
  NAME?: string;
  TYPENAME?: string;
  ISCONTAINERFIELD?: boolean;
  CONTAINERFIELD?: string;
  CONTAINEDFIELDS?: GossField[];
  PROPERTIES?: GossProperties;
  FIELDGROUP?: string;
}
export interface GossPage {
  ID?: string;
  NAME?: string;
  PROPERTIES?: GossProperties;
  FIELDS?: GossField[];
}
export interface GossForm {
  ACCESS?: string;
  FAMILY?: string;
  FAMILYID?: number;
  EXTERNALTYPE?: string;
  ID?: string;
  NAME?: string;
  TITLE?: string;
  PROPERTIES?: GossProperties;
  PAGES?: GossPage[];
  HIDDENFIELDS?: unknown[];
}
export interface GossDocument {
  FORMINFO?: Record<string, unknown>;
  FORM?: GossForm;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_match, digits: string) => String.fromCodePoint(Number.parseInt(digits, 10)))
    .replace(/&amp;/g, "&");
}

function parseAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of source.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/g)) {
    attributes[match[1]!] = decodeXmlEntities(match[2]!);
  }
  return attributes;
}

export interface ParsedGossXml {
  icmVersion?: string;
  attributes: Record<string, string>;
  description?: string;
  document: GossDocument;
}

/** Parse a GOSS iCM XML export (`<icm><form ...><data><![CDATA[{...}]]>`). */
export function parseGossXml(source: string): ParsedGossXml {
  const xml = source.trim();
  if (!xml.startsWith("<")) throw new Error("Not a GOSS iCM XML export");
  const icm = /<icm\b([^>]*)>/i.exec(xml);
  if (!icm) throw new Error("Missing <icm> root element");
  const icmAttrs = parseAttributes(icm[1]!);
  const formTag = /<form\b([^>]*)>/i.exec(xml);
  if (!formTag) throw new Error("Missing <form> element");
  const attributes = parseAttributes(formTag[1]!);
  const descriptionMatch = /<description>([\s\S]*?)<\/description>/i.exec(xml);
  const cdata = /<!\[CDATA\[([\s\S]*?)\]\]>/.exec(xml);
  let jsonText: string | undefined = cdata?.[1];
  if (!jsonText) {
    const data = /<data>([\s\S]*?)<\/data>/i.exec(xml);
    if (data) jsonText = decodeXmlEntities(data[1]!);
  }
  if (!jsonText) throw new Error("GOSS form export has no embedded JSON <data> block");
  const parsed = JSON.parse(jsonText) as GossDocument | GossForm;
  const document: GossDocument = "FORM" in parsed && parsed.FORM ? (parsed as GossDocument) : { FORM: parsed as GossForm };
  if (!document.FORM || typeof document.FORM !== "object") throw new Error("GOSS export JSON has no FORM object");
  return {
    icmVersion: icmAttrs.version,
    attributes,
    description: descriptionMatch ? decodeXmlEntities(descriptionMatch[1]!).trim() : undefined,
    document,
  };
}

export function propValue(props: GossProperties | undefined, name: string): unknown {
  return props?.[name]?.VALUE;
}

export function stringValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

export function boolValue(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
  }
  return undefined;
}

export function numberValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

export interface ParsedOptions {
  choices: FormChoice[];
  selectLabel?: string;
}

export function parseOptions(raw: unknown, fieldName: string, issues: import("../../model/types").ConversionIssue[], path: string): ParsedOptions {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    if (raw.trim() === "") return { choices: [] };
    try {
      parsed = JSON.parse(raw);
    } catch {
      issues.push({ severity: "warning", code: "goss-options-invalid", message: `Could not parse OPTIONS for ${fieldName}.`, path });
      return { choices: [] };
    }
  }
  if (!parsed || typeof parsed !== "object") return { choices: [] };
  const fixed = (parsed as { fixed?: unknown }).fixed;
  if (!Array.isArray(fixed)) return { choices: [] };
  const choices: FormChoice[] = [];
  let selectLabel: string | undefined;
  for (const entry of fixed) {
    let value = "";
    let label = "";
    if (Array.isArray(entry)) {
      value = stringValue(entry[0]) ?? "";
      label = stringValue(entry[1]) ?? value;
    } else if (entry && typeof entry === "object") {
      const record = entry as Record<string, unknown>;
      value = stringValue(record.value ?? record.id) ?? "";
      label = stringValue(record.text ?? record.label ?? record.value) ?? value;
    } else {
      continue;
    }
    if (value === "" && label === "") {
      if (fixed.indexOf(entry) === 0) selectLabel = "Please select";
      continue;
    }
    if (value === "") {
      if (selectLabel === undefined) selectLabel = label || "Please select";
      continue;
    }
    choices.push({ value, label: label || value });
  }
  return { choices, selectLabel };
}

export function extractPattern(raw: unknown): { pattern: string; flags?: string } | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/.*/" || trimmed === ".*") return null;
  const literal = /^\/([\s\S]*)\/([a-z]*)$/i.exec(trimmed);
  if (literal) {
    if (literal[1] === ".*") return null;
    const flags = literal[2]!.replace(/[gy]/g, "");
    return flags ? { pattern: literal[1]!, flags } : { pattern: literal[1]! };
  }
  return { pattern: trimmed };
}

export function buildValidation(props: GossProperties, type: "text" | "textarea"): FormValidation | undefined {
  const validation: FormValidation = {};
  const maxLength = numberValue(propValue(props, "MAXLENGTH"));
  const message = stringValue(propValue(props, "ERRMSG"));
  if (maxLength !== undefined && maxLength > 0) {
    validation.maxLength = maxLength;
    if (message) validation.maxLengthMessage = message;
  }
  const customRegex = extractPattern(propValue(props, "REGEX"));
  const predefined = extractPattern(propValue(props, "PREDEFREGEX"));
  const pattern = customRegex ?? predefined;
  if (pattern) {
    validation.pattern = pattern.pattern;
    if (pattern.flags) validation.patternFlags = pattern.flags;
    if (message) validation.patternMessage = message;
  }
  if (type === "text") {
    const finalMessage = stringValue(propValue(props, "ERRMSG"));
    if (finalMessage && (validation.pattern || validation.maxLength !== undefined)) {
      validation.patternMessage = validation.patternMessage ?? finalMessage;
    }
  }
  return Object.keys(validation).length ? validation : undefined;
}

export function buildChoiceValidation(props: GossProperties): FormValidation | undefined {
  const validation: FormValidation = {};
  const message = stringValue(propValue(props, "ERRMSG"));
  const minRequired = numberValue(propValue(props, "MINREQUIRED"));
  const maxRequired = numberValue(propValue(props, "MAXREQUIRED"));
  if (minRequired !== undefined && minRequired > 0) {
    validation.minSelected = minRequired;
    if (message) validation.minSelectedMessage = message;
  }
  if (maxRequired !== undefined && maxRequired > 0) {
    validation.maxSelected = maxRequired;
    if (message) validation.maxSelectedMessage = message;
  }
  return Object.keys(validation).length ? validation : undefined;
}

export function firstStringValue(props: GossProperties, names: string[]): string | undefined {
  for (const name of names) {
    const value = stringValue(propValue(props, name));
    if (value !== undefined && value !== "") return value;
  }
  return undefined;
}

export function formatIncludesTime(format: string | undefined): boolean {
  if (!format) return false;
  return /(^|[^a-z])h{1,2}([^a-z]|$)/i.test(format) || /time/i.test(format);
}

export const SKIPPED_TYPES = new Set(["WIZARD", "VALERRORS", "BUTTON", "ACTIONDATABASE", "ACTIONMESSAGE", "ACTIONEMAIL", "ACTIONCUSTOM"]);
export const ACCORDION_TYPES = new Set(["VERTACCORDION", "CHECKGROUPACCORDION", "RADIOGROUPACCORDION"]);
export const HTML_TEMPLATE_TYPES = new Set(["HTMLTEMPLATE", "HTMLSERVERTEMPLATE", "HTMLAJAXTEMPLATE"]);
export const LOCATION_TYPES = new Set(["LOCATION", "LOCATIONPICKER", "CLIENTLOCATION"]);

export function walkFields(
  fields: GossField[] | undefined,
  visit: (field: GossField, parents: GossField[]) => void,
  parents: GossField[] = [],
): void {
  for (const field of fields ?? []) {
    visit(field, parents);
    if (field.CONTAINEDFIELDS?.length) walkFields(field.CONTAINEDFIELDS, visit, [...parents, field]);
  }
}

export interface GossActions {
  messages: string[];
  emails: Array<Record<string, unknown>>;
  skipped: Array<{ page?: string; name?: string; type?: string; raw: GossField }>;
}
