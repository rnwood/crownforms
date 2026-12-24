import {
  convertToForm,
  exportToAchieveTreeWithIssues,
  toFieldIdentifier,
  type AchieveForm,
  type ConversionIssue,
  type FormFlow,
  type FormTree,
  type ImportFormat,
} from "@crownforms/core";

export interface ParsedImportedTree {
  tree: FormTree;
  issues: ConversionIssue[];
  sourceFormat: ImportFormat | "designer-tree";
  /** Converted flow draft when the import carried stage/route/process structure that maps to the exported tree. */
  flow?: FormFlow;
}

/**
 * Parse an exported designer tree, a CrownForms form definition, a Service
 * Designer process/case export, or any supported vendor export (SurveyJS,
 * Form.io, Typeform, Jotform, Google Forms, JSON Forms/JSON Schema, WPForms,
 * Gravity Forms, GOSS/Jadu/Power Pages, survey/enterprise/offline/CMS importers
 * including Drupal Webform YAML and jQuery formBuilder JSON) into an editable designer tree. Conversion issues are returned for display
 * and converted flow structure is returned as a flow draft when it maps to the
 * exported tree sections.
 */
export function parseImportedTreeWithIssues(
  input: string | Uint8Array | ArrayBuffer,
  fileName: string,
): ParsedImportedTree {
  const bytes =
    typeof input === "string" ? null : input instanceof Uint8Array ? input : new Uint8Array(input);
  let parsed: unknown;
  let isJson = false;
  let text = "";
  if (typeof input === "string") {
    text = input;
  } else if (!(bytes!.length >= 4 && bytes![0] === 0x50 && bytes![1] === 0x4b)) {
    text = new TextDecoder().decode(bytes!);
  }
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      parsed = JSON.parse(text) as unknown;
      isJson = true;
    } catch {
      if (typeof input === "string") throw new Error("The import file must contain valid JSON.");
    }
  } else if (typeof input === "string" && !trimmed.startsWith("<")) {
    // Non-JSON text (for example Drupal Webform YAML) is left for format detection;
    // other invalid text keeps the clear JSON error.
    const looksYaml = /\.ya?ml$/i.test(fileName) || /\belements\s*:/.test(trimmed);
    if (!looksYaml) throw new Error("The import file must contain valid JSON.");
  }
  if (isJson) {
    const record = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    const rootCandidate = record.root && typeof record.root === "object" ? (record.root as Partial<AchieveForm>) : null;
    if (rootCandidate && Array.isArray(rootCandidate.sections)) {
      const tree: FormTree = {
        root: rootCandidate as AchieveForm,
        subforms: record.subforms && typeof record.subforms === "object" ? (record.subforms as FormTree["subforms"]) : {},
      };
      const name = tree.root.formName || fileName.replace(/\.(json|zip|xlsx|xml)$/i, "");
      return { tree: { ...tree, root: { ...tree.root, formName: name } }, issues: [], sourceFormat: "designer-tree" };
    }
    if (!record.root && Array.isArray(record.sections) && typeof record.formName === "string") {
      const root = { ...(record as unknown as AchieveForm), formName: (record.formName as string) || fileName.replace(/\.json$/i, "") };
      return {
        tree: { root, subforms: record.subforms && typeof record.subforms === "object" ? (record.subforms as FormTree["subforms"]) : {} },
        issues: [],
        sourceFormat: "designer-tree",
      };
    }
  }
  let conversion: ReturnType<typeof convertToForm>;
  try {
    conversion = convertToForm(isJson ? parsed : text.trim() !== "" ? text : bytes!);
  } catch (error) {
    throw new Error(
      `The ${isJson ? "JSON " : ""}file could not be recognised as a designer tree or a supported form export: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const exported = exportToAchieveTreeWithIssues(conversion.form);
  const fallbackName = fileName.replace(/\.(json|zip|xlsx|xml|xhtml|ya?ml)$/i, "") || conversion.form.name;
  const tree: FormTree = {
    ...exported.tree,
    root: {
      ...exported.tree.root,
      formName: exported.tree.root.formName || conversion.form.title || conversion.form.name || fallbackName,
    },
  };
  let flow: FormFlow | undefined;
  if (conversion.form.flow) {
    const exportedSectionIds = new Set(
      (exported.tree.root.sections ?? []).map((section, index) =>
        toFieldIdentifier(String(section.id || section.name || `section_${index + 1}`), `section_${index + 1}`),
      ),
    );
    const flowMatches = conversion.form.flow.stages.every(
      (stage) => stage.type !== "form" || !stage.sectionId || exportedSectionIds.has(stage.sectionId),
    );
    if (flowMatches) flow = structuredClone(conversion.form.flow);
  }
  return {
    tree,
    issues: [...conversion.issues, ...exported.issues],
    sourceFormat: conversion.sourceFormat,
    ...(flow ? { flow } : {}),
  };
}

/** Parse an exported CrownForms tree or a raw vendor/XLSForm/XForm file into a designer tree. */
export function parseImportedTree(input: string | Uint8Array | ArrayBuffer, fileName: string): FormTree {
  const parsed = parseImportedTreeWithIssues(input, fileName);
  return parsed.tree;
}

/** Download the tree as a JSON definition and return the suggested file name. */
export function downloadTreeJson(tree: FormTree): string {
  const blob = new Blob([JSON.stringify(tree, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${(tree.root.formName || "crownforms-definition").replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.achieve.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  return anchor.download;
}
