import { strFromU8, unzipSync } from "fflate";
import type { FormTree } from "../../achieve/types";
import type { ConversionIssue, ConversionResult, ImportFormat, FormDefinition } from "../model/types";
import { isFormDefinition } from "../model/types";
import { convertAchieveTree } from "./achieve";
import { convertGossXml, looksLikeGossXml } from "./goss";
import { convertJaduFiles, looksLikeJaduFiles, looksLikeJaduZip } from "./jadu";
import { convertPowerPagesFiles, looksLikePowerPagesFiles } from "./powerpages";

export * from "./achieve";
export * from "./goss";
export * from "./goss-handler";
export * from "./jadu";
export * from "./powerpages";
export * from "./powerpages-condition";
export * from "./export";
export * from "./goss-export";
export * from "./jadu-export";

export interface ConvertOptions {
  format?: ImportFormat | "auto";
  sourceUrl?: string;
  retrievedAt?: string;
}

/** Cheap format detection for converted JSON, AchieveForms trees, GOSS XML and Jadu packages. */
export function parseFormZip(value: Uint8Array | ArrayBuffer): Record<string, string> {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch (error) {
    throw new Error(`Could not read form ZIP package: ${error instanceof Error ? error.message : String(error)}`);
  }
  const files: Record<string, string> = {};
  for (const [path, content] of Object.entries(entries)) {
    if (path.endsWith("/")) continue;
    files[path.replace(/\\/g, "/").replace(/^\.?\//, "")] = strFromU8(content);
  }
  return files;
}

export function detectFormFormat(value: unknown): ImportFormat {
  if (isFormDefinition(value)) return "crownforms";
  if (looksLikeGossXml(value)) return "goss";
  if (looksLikeJaduZip(value)) {
    try {
      const files = parseFormZip(value);
      if (looksLikePowerPagesFiles(files)) return "powerpages";
      return "jadu";
    } catch {
      return "jadu";
    }
  }
  if (looksLikePowerPagesFiles(value)) return "powerpages";
  if (looksLikeJaduFiles(value)) return "jadu";
  if (value && typeof value === "object") {
    const candidate = value as Partial<FormTree> & { root?: unknown; sections?: unknown };
    if (candidate.root && typeof candidate.root === "object" && Array.isArray((candidate.root as { sections?: unknown }).sections)) {
      return "achieveforms";
    }
    if (typeof (value as { formName?: unknown }).formName === "string" && Array.isArray(candidate.sections)) {
      return "achieveforms";
    }
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return detectFormFormat(JSON.parse(trimmed));
      } catch {
        return "unknown";
      }
    }
  }
  return "unknown";
}

/**
 * Convert a converted form, AchieveForms tree, GOSS XML export or unpacked Jadu
 * XFP package into the canonical converted CrownForms model.
 */
export function convertToForm(value: unknown, options: ConvertOptions = {}): ConversionResult<FormDefinition> {
  let input = value;
  if (typeof input === "string" && !looksLikeGossXml(input)) {
    const trimmed = input.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        input = JSON.parse(trimmed);
      } catch {
        // Let format detection report the problem below.
      }
    }
  }
  const format = options.format && options.format !== "auto" ? options.format : detectFormFormat(input);
  switch (format) {
    case "crownforms": {
      if (!isFormDefinition(input)) throw new Error("Input is not a crownforms/form form.");
      return { form: input, sourceFormat: "crownforms", issues: input.metadata?.conversion ?? [] };
    }
    case "goss": {
      if (typeof input !== "string") throw new Error("GOSS exports must be supplied as XML text.");
      return convertGossXml(input, { sourceUrl: options.sourceUrl, retrievedAt: options.retrievedAt });
    }
    case "jadu": {
      if (looksLikeJaduZip(input)) {
        const files = parseFormZip(input);
        if (looksLikePowerPagesFiles(files)) {
          const results = convertPowerPagesFiles(files, { sourceUrl: options.sourceUrl, retrievedAt: options.retrievedAt });
          return results[0]!;
        }
        if (!looksLikeJaduFiles(files)) throw new Error("ZIP package contains neither a Jadu form.json nor Power Pages form YAML files.");
        return convertJaduFiles(files, { sourceUrl: options.sourceUrl, retrievedAt: options.retrievedAt });
      }
      if (!looksLikeJaduFiles(input)) throw new Error("Jadu imports must be an unpacked package (a path to file content map containing form.json) or a Jadu export ZIP.");
      return convertJaduFiles(input, { sourceUrl: options.sourceUrl, retrievedAt: options.retrievedAt });
    }
    case "powerpages": {
      if (looksLikeJaduZip(input)) {
        const files = parseFormZip(input);
        if (!looksLikePowerPagesFiles(files)) throw new Error("ZIP package does not contain Power Pages form YAML files.");
        input = files;
      }
      if (!looksLikePowerPagesFiles(input)) throw new Error("Power Pages imports must be an unpacked portal source map containing .basicform.yml or .advancedform.yml files.");
      const results = convertPowerPagesFiles(input, { sourceUrl: options.sourceUrl, retrievedAt: options.retrievedAt });
      const first = results[0]!;
      if (results.length > 1) {
        const issue: ConversionIssue = {
          severity: "warning",
          code: "powerpages-multiple-forms",
          message: `Power Pages package contains ${results.length} forms; convertToForm returned "${first.form.name}". Use convertAllToForm() to convert every form.`,
        };
        first.issues.push(issue);
        if (first.form.metadata) first.form.metadata.conversion = first.issues;
      }
      return first;
    }
    case "achieveforms": {
      const tree = normaliseAchieveTree(input);
      const result = convertAchieveTree(tree);
      return { form: result.form, sourceFormat: "achieveforms", issues: result.issues };
    }
    default:
      throw new Error("Unrecognised form definition. Expected crownforms/form JSON, a Service Designer tree, GOSS iCM XML, or an unpacked Jadu XFP package.");
  }
}

/**
 * Convert an input that may contain several forms (Power Pages portal packages)
 * into all converted forms it defines. Other formats return a single result.
 */
export function convertAllToForm(value: unknown, options: ConvertOptions = {}): ConversionResult<FormDefinition>[] {
  let input = value;
  if (typeof input === "string" && !looksLikeGossXml(input)) {
    const trimmed = input.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        input = JSON.parse(trimmed);
      } catch {
        // Leave as-is for format detection.
      }
    }
  }
  const format = options.format && options.format !== "auto" ? options.format : detectFormFormat(input);
  if (format === "powerpages" && looksLikeJaduZip(input)) input = parseFormZip(input);
  if (format === "powerpages" && looksLikePowerPagesFiles(input)) {
    return convertPowerPagesFiles(input, { sourceUrl: options.sourceUrl, retrievedAt: options.retrievedAt });
  }
  return [convertToForm(input, options)];
}

export function normaliseAchieveTree(value: unknown): FormTree {
  if (!value || typeof value !== "object") throw new Error("Not a Service Designer tree");
  const candidate = value as Partial<FormTree> & { formName?: unknown; sections?: unknown };
  if (candidate.root && typeof candidate.root === "object" && Array.isArray((candidate.root as { sections?: unknown }).sections)) {
    return { root: candidate.root, subforms: candidate.subforms ?? {} };
  }
  if (typeof candidate.formName === "string" && Array.isArray(candidate.sections)) {
    return { root: candidate as unknown as FormTree["root"], subforms: {} };
  }
  throw new Error("Not a Service Designer tree");
}
