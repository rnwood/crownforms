import {
  collectSurveyCapabilityWarnings,
  convertToForm,
  exportToAchieveTreeWithIssues,
  type ConversionIssue,
  type FormDefinition,
  type FormFlow,
  type FormTree,
} from "@crownforms/core";
import { reconcileFlowWithSections, reconcileSectionIds } from "./flow-editor";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Run the host conversion/export pipeline and return any export/survey issues for the current tree. */
export function collectTreeExportIssues(tree: FormTree): ConversionIssue[] {
  try {
    const converted = convertToForm(structuredClone(tree));
    return [...exportToAchieveTreeWithIssues(converted.form).issues, ...collectSurveyCapabilityWarnings(converted.form)];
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
      const originalExtensions = isRecord(original.metadata.extensions) ? original.metadata.extensions : {};
      const convertedExtensions = isRecord(next.metadata?.extensions) ? next.metadata.extensions : {};
      // Merge extensions so newly edited embedded configuration (for example
      // survey question banks/quotas or PDF/confirmation templates) overrides
      // the original values while unrelated original extensions are retained.
      next.metadata = {
        ...(next.metadata ?? {}),
        ...original.metadata,
        extensions: { ...originalExtensions, ...convertedExtensions },
      };
    }
  } else {
    next.id = formId;
    if (flowOverride) {
      next.flow = reconcileFlowWithSections(flowOverride, next.sections);
    }
  }
  // Submission configuration (confirmation page template, continue label, etc.)
  // on the original form is preserved unless the converted form overrides it.
  if (original?.submission) {
    next.submission = { ...structuredClone(original.submission), ...(next.submission ?? {}) };
  } else if (original === null && flowOverride) {
    // New imported forms may carry submission config on the converted definition.
  }
  const name = tree.root.formName.trim();
  if (name) {
    next.name = name;
    next.title = name;
  }
  if (tree.root.formDescription !== undefined) next.description = tree.root.formDescription;
  return next;
}
