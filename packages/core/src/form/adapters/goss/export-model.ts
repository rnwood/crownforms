import type { ConversionIssue, FormDefinition, FormField } from "../../model/types";

export interface GossExportOptions {
  /** Pretty-print the embedded JSON definition. */
  pretty?: boolean;
}

export interface GossExportResult {
  xml: string;
  issues: ConversionIssue[];
}

export interface GossPropertyOut {
  NAME: string;
  TYPE: string;
  VALUE: unknown;
}

export type GossPropertiesOut = Record<string, GossPropertyOut>;

export interface GossFieldOut {
  ID?: string;
  NAME?: string;
  TYPENAME?: string;
  ISCONTAINERFIELD?: boolean;
  CONTAINERFIELD?: string;
  CONTAINEDFIELDS?: GossFieldOut[];
  PROPERTIES?: GossPropertiesOut;
}

export interface GossPageOut {
  ID?: string;
  NAME?: string;
  PROPERTIES?: GossPropertiesOut;
  FIELDS?: GossFieldOut[];
}

export interface GossFormOut {
  ACCESS?: string;
  FAMILY?: string;
  FAMILYID?: number;
  EXTERNALTYPE?: string;
  ID?: string;
  NAME?: string;
  TITLE?: string;
  PROPERTIES?: GossPropertiesOut;
  PAGES?: GossPageOut[];
}

export const DEFAULT_ICM_VERSION = "10.0.1.0";

export function property(name: string, value: unknown, type?: string): GossPropertyOut {
  const inferred =
    type ??
    (typeof value === "boolean"
      ? "Boolean"
      : typeof value === "number"
        ? "Integer"
        : typeof value === "string" && value.length > 200
          ? "LongString"
          : "String");
  return { NAME: name, TYPE: inferred, VALUE: value };
}

export function xmlEscapeText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function xmlEscapeAttr(value: string): string {
  return xmlEscapeText(value);
}

export function gossExtension(field: FormField): Record<string, unknown> {
  const ext = field.extensions?.goss;
  return ext && typeof ext === "object" && !Array.isArray(ext) ? (ext as Record<string, unknown>) : {};
}

export function formGossExtension(form: FormDefinition): Record<string, unknown> {
  const ext = form.metadata?.extensions?.goss;
  return ext && typeof ext === "object" && !Array.isArray(ext) ? (ext as Record<string, unknown>) : {};
}
