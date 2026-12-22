import type { ConversionIssue, ConversionResult, FormDefinition } from "../../model/types";
import { collectMetadataFiles, convertAdvancedForm, convertBasicForm } from "./flow";
import { metadataRowsFor } from "./fields";
import {
  asString,
  extractNestedRecords,
  folderOf,
  isRecord,
  loadSchema,
  metadataRowsFromNested,
  normalisePath,
  normalisePowerPagesRecord,
  parseYamlContent,
  type AdvancedFormDefinition,
  type AdvancedStepDefinition,
  type AdvancedStepEntry,
  type BasicFormDefinition,
  type PowerPagesFileMap,
} from "./model";

export type { PowerPagesFileMap, PowerPagesSchemaStyle } from "./model";

/** Detection helper for unpacked Power Pages portal source maps (classic or enhanced data model). */
export function looksLikePowerPagesFiles(value: unknown): value is PowerPagesFileMap {
  if (!value || typeof value !== "object" || Array.isArray(value) || value instanceof Uint8Array || value instanceof ArrayBuffer) return false;
  const keys = Object.keys(value as Record<string, unknown>).map((key) => normalisePath(key).toLowerCase());
  return keys.some((key) => /\.(basicform|advancedform|advancedformstep|basicformmetadata|advancedformmetadata)\.ya?ml$/.test(key));
}

/** Convert every form in an unpacked Power Pages portal source map. */
export function convertPowerPagesFiles(
  files: PowerPagesFileMap,
  options: { sourceUrl?: string; retrievedAt?: string } = {},
): ConversionResult<FormDefinition>[] {
  const issues: ConversionIssue[] = [];
  const schema = loadSchema(files, issues);
  const basicMetadata = collectMetadataFiles(files, "basicformmetadata", issues);
  const stepMetadata = collectMetadataFiles(files, "advancedformmetadata", issues);
  const allBasicRows = basicMetadata.flatMap((entry) => entry.rows);
  const results: ConversionResult<FormDefinition>[] = [];

  // Standalone step files (classic and enhanced layouts) are shared by whichever
  // advanced form references them.
  const sharedSteps: AdvancedStepEntry[] = [];
  for (const [rawPath, content] of Object.entries(files)) {
    const path = normalisePath(rawPath);
    const lower = path.toLowerCase();
    if (!lower.endsWith(".advancedformstep.yml") && !lower.endsWith(".advancedformstep.yaml")) continue;
    const parsed = parseYamlContent<unknown>(content, path, issues, {});
    if (!isRecord(parsed)) continue;
    const step = normalisePowerPagesRecord(parsed, "advancedstep") as AdvancedStepDefinition;
    sharedSteps.push({ step, path, metadata: metadataRowsFromNested(parsed, "advancedmetadata", {}) });
  }

  for (const [rawPath, content] of Object.entries(files)) {
    const path = normalisePath(rawPath);
    const lower = path.toLowerCase();
    if (lower.endsWith(".basicform.yml") || lower.endsWith(".basicform.yaml")) {
      const parsed = parseYamlContent<unknown>(content, path, issues, {});
      if (!isRecord(parsed)) {
        issues.push({ severity: "error", code: "powerpages-basicform-invalid", message: `Basic form ${path} is not a YAML mapping.`, path });
        continue;
      }
      const form = normalisePowerPagesRecord(parsed, "basicform") as BasicFormDefinition;
      const id = asString(form.adx_entityformid) ?? asString(form.adx_name) ?? path;
      const rows = [...metadataRowsFor(allBasicRows, "adx_entityform", id), ...metadataRowsFromNested(parsed, "basicmetadata", { adx_entityform: id })];
      // Enhanced data model downloads can keep metadata in the form's folder
      // without repeating the parent lookup; associate those rows by folder.
      const folder = folderOf(path);
      for (const entry of basicMetadata) {
        if (folderOf(entry.path) !== folder) continue;
        for (const row of entry.rows) {
          if (!asString(row.adx_entityform) && !asString(row.adx_entityformforcreate) && !rows.includes(row)) rows.push(row);
        }
      }
      const formIssues: ConversionIssue[] = [];
      const result = convertBasicForm(form, rows, schema, files, path, formIssues, options);
      results.push(result);
      issues.push(...formIssues);
    } else if (lower.endsWith(".advancedform.yml") || lower.endsWith(".advancedform.yaml")) {
      const parsed = parseYamlContent<unknown>(content, path, issues, {});
      if (!isRecord(parsed)) {
        issues.push({ severity: "error", code: "powerpages-advancedform-invalid", message: `Advanced form ${path} is not a YAML mapping.`, path });
        continue;
      }
      const form = normalisePowerPagesRecord(parsed, "advancedform") as AdvancedFormDefinition;
      const id = asString(form.adx_webformid) ?? asString(form.adx_name) ?? path;
      const embeddedSteps: AdvancedStepEntry[] = [];
      for (const nestedRaw of extractNestedRecords(parsed, ["webformsteps", "advancedformsteps"])) {
        const step = normalisePowerPagesRecord(nestedRaw, "advancedstep") as AdvancedStepDefinition;
        if (!asString(step.adx_webform)) step.adx_webform = id;
        const stepId = asString(step.adx_webformstepid);
        const embeddedMetadata = metadataRowsFromNested(nestedRaw, "advancedmetadata", stepId ? { adx_webformstep: stepId } : {});
        embeddedSteps.push({ step, path, metadata: embeddedMetadata });
      }
      const formIssues: ConversionIssue[] = [];
      const result = convertAdvancedForm(form, [...sharedSteps, ...embeddedSteps], stepMetadata, schema, files, path, formIssues, options);
      results.push(result);
      issues.push(...formIssues);
    }
  }
  if (results.length === 0) {
    throw new Error("No Power Pages forms were found. Expected .basicform.yml or .advancedform.yml files in the package.");
  }
  // Attach package-level parse/schema issues that were not already copied to a form.
  for (const [index, result] of results.entries()) {
    if (index === 0 && issues.length > result.issues.length) {
      const known = new Set(result.issues.map((issue) => `${issue.code}:${issue.message}`));
      for (const issue of issues) {
        if (!known.has(`${issue.code}:${issue.message}`)) result.issues.push(issue);
      }
      if (result.form.metadata && result.issues.length > 0) result.form.metadata.conversion = result.issues;
    }
  }
  return results;
}
