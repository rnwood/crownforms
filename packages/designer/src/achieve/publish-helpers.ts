import {
  convertToForm,
  exportToAchieveTreeWithIssues,
  type ConversionIssue,
  type FormDefinition,
  type FormFlow,
  type FormTree,
} from "@crownforms/core";
import { reconcileFlowWithSections, reconcileSectionIds } from "./flow-editor";

/** Run the host conversion/export pipeline and return any export issues for the current tree. */
export function collectTreeExportIssues(tree: FormTree): ConversionIssue[] {
  try {
    const converted = convertToForm(structuredClone(tree));
    return exportToAchieveTreeWithIssues(converted.form).issues;
  } catch (reason: unknown) {
    return [
      {
        severity: "error",
        code: "designer-export-failed",
        message: `Could not convert the form for export: ${reason instanceof Error ? reason.message : String(reason)}`,
      },
    ];
  }
}

/**
 * Merge the designer's converted definition back into the published form,
 * preserving original section ids and custom flow stages/actions. When the
 * flow editor provides an explicit flow draft (`flowOverride`), that flow is
 * reconciled with the published sections and saved instead of the original.
 */
export function reconcilePublishedDefinition(
  original: FormDefinition | null,
  converted: FormDefinition,
  formId: string,
  tree: FormTree,
  flowOverride?: FormFlow | null,
): FormDefinition {
  const next = structuredClone(converted);
  if (original) {
    next.id = original.id;
    const originalSections = original.sections ?? [];
    const { sections } = reconcileSectionIds(originalSections, next.sections ?? []);
    next.sections = sections;
    const flowSource = flowOverride ?? original.flow;
    if (flowSource) {
      next.flow = reconcileFlowWithSections(flowSource, next.sections);
    }
    if (original.metadata) {
      next.metadata = { ...(next.metadata ?? {}), ...original.metadata };
    }
  } else {
    next.id = formId;
    if (flowOverride) {
      next.flow = reconcileFlowWithSections(flowOverride, next.sections);
    }
  }
  const name = tree.root.formName.trim();
  if (name) {
    next.name = name;
    next.title = name;
  }
  if (tree.root.formDescription !== undefined) next.description = tree.root.formDescription;
  return next;
}
