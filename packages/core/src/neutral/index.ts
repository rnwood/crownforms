import type { FormTree } from "../types";
import type { ConversionResult, ImportFormat, NeutralForm } from "./types";
import { isNeutralForm } from "./types";
import { achieveTreeToNeutral } from "./achieve";
import { gossXmlToNeutral, looksLikeGossXml } from "./goss";
import { jaduFilesToNeutral, looksLikeJaduFiles } from "./jadu";

export * from "./types";
export * from "./formula";
export * from "./achieve-expression";
export * from "./achieve";
export * from "./goss";
export * from "./goss-handler";
export * from "./jadu";
export * from "./engine";

export interface ConvertToNeutralOptions {
  format?: ImportFormat | "auto";
  sourceUrl?: string;
  retrievedAt?: string;
}

/** Cheap format detection for neutral JSON, AchieveForms trees, GOSS XML and Jadu packages. */
export function detectFormFormat(value: unknown): ImportFormat {
  if (isNeutralForm(value)) return "neutral";
  if (looksLikeGossXml(value)) return "goss";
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
 * Convert a neutral form, AchieveForms tree, GOSS XML export or unpacked Jadu
 * XFP package into the canonical neutral CrownForms model.
 */
export function convertToNeutral(value: unknown, options: ConvertToNeutralOptions = {}): ConversionResult<NeutralForm> {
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
    case "neutral": {
      if (!isNeutralForm(input)) throw new Error("Input is not a crownforms/neutral form.");
      return { form: input, sourceFormat: "neutral", issues: input.metadata?.conversion ?? [] };
    }
    case "goss": {
      if (typeof input !== "string") throw new Error("GOSS exports must be supplied as XML text.");
      return gossXmlToNeutral(input, { sourceUrl: options.sourceUrl, retrievedAt: options.retrievedAt });
    }
    case "jadu": {
      if (!looksLikeJaduFiles(input)) throw new Error("Jadu imports must be an unpacked package: a path to file content map containing form.json.");
      return jaduFilesToNeutral(input, { sourceUrl: options.sourceUrl, retrievedAt: options.retrievedAt });
    }
    case "achieveforms": {
      const tree = normaliseAchieveTree(input);
      const result = achieveTreeToNeutral(tree);
      return { form: result.form, sourceFormat: "achieveforms", issues: result.issues };
    }
    default:
      throw new Error("Unrecognised form definition. Expected crownforms/neutral JSON, an AchieveForms tree, GOSS iCM XML, or an unpacked Jadu XFP package.");
  }
}

export function normaliseAchieveTree(value: unknown): FormTree {
  if (!value || typeof value !== "object") throw new Error("Not an AchieveForms tree");
  const candidate = value as Partial<FormTree> & { formName?: unknown; sections?: unknown };
  if (candidate.root && typeof candidate.root === "object" && Array.isArray((candidate.root as { sections?: unknown }).sections)) {
    return { root: candidate.root, subforms: candidate.subforms ?? {} };
  }
  if (typeof candidate.formName === "string" && Array.isArray(candidate.sections)) {
    return { root: candidate as unknown as FormTree["root"], subforms: {} };
  }
  throw new Error("Not an AchieveForms tree");
}
