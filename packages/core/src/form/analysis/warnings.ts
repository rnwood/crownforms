import { compileCrownFormula, isCrownBuiltinFunction } from "../expression/formula";
import type { FormAction, FormDefinition, FormField, FormSection, FormStage } from "../model/types";
import { walkFormFields } from "../model/types";

export interface FormWarningLocation {
  stageId?: string;
  sectionId?: string;
  fieldKey?: string;
  routeIndex?: number;
  actionIndex?: number;
  path?: string;
}

/**
 * A design-time implementation warning: an expression uses a function the
 * common runtime does not implement, or a mapped vendor script contains
 * JavaScript that could not be converted to `FormApi` calls.
 */
export interface FormImplementationWarning {
  id: string;
  category: "expression" | "script";
  message: string;
  detail?: string;
  functionName?: string;
  scriptName?: string;
  /** Human-readable location shown in the designer warning list. */
  label: string;
  location: FormWarningLocation;
}

export interface CollectFormWarningsOptions {
  /** Additional functions considered implemented (for example host-injected or custom functions). */
  knownFunctions?: Iterable<string>;
}

function snippetPreview(source: string, max = 140): string {
  const text = source.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Collect implementation warnings for a form with stable locations suitable
 * for linking from a designer to stages, sections, fields, routes or actions.
 * Built-in engine functions (including `variable` and any supplied
 * `knownFunctions`) are considered implemented.
 */
export function collectFormImplementationWarnings(
  form: FormDefinition,
  options: CollectFormWarningsOptions = {},
): FormImplementationWarning[] {
  const warnings: FormImplementationWarning[] = [];
  const known = new Set<string>(["variable", ...(options.knownFunctions ?? [])]);
  let nextId = 0;
  const push = (
    category: FormImplementationWarning["category"],
    message: string,
    label: string,
    location: FormWarningLocation,
    extra: Partial<Pick<FormImplementationWarning, "detail" | "functionName" | "scriptName">> = {},
  ): void => {
    nextId += 1;
    warnings.push({
      id: `warning-${nextId}`,
      category,
      message,
      label,
      location,
      ...extra,
    });
  };

  const checkExpression = (source: string | undefined, label: string, kind: string, location: FormWarningLocation): void => {
    if (typeof source !== "string" || source.trim() === "") return;
    const compiled = compileCrownFormula(source);
    const expressionDetail = source.trim();
    if (compiled.error) {
      push("expression", `Invalid expression in ${kind}: ${compiled.error.message}`, label, location, { detail: expressionDetail });
      return;
    }
    const seenFunctions = new Set<string>();
    for (const name of compiled.functions) {
      if (seenFunctions.has(name)) continue;
      seenFunctions.add(name);
      if (known.has(name) || isCrownBuiltinFunction(name)) continue;
      push("expression", `Unimplemented function "${name}" in ${kind}`, label, location, {
        detail: expressionDetail,
        functionName: name,
      });
    }
  };

  const sectionLabel = (section: FormSection): string => `Section "${section.title || section.id}"`;
  const fieldLocation = (section: FormSection, field: FormField): FormWarningLocation => ({
    sectionId: section.id,
    fieldKey: field.key,
  });
  const fieldLabel = (section: FormSection, field: FormField): string =>
    `Question "${field.label || field.key}" (${field.key}) in ${sectionLabel(section)}`;

  for (const section of form.sections) {
    const sectionLocation: FormWarningLocation = { sectionId: section.id };
    checkExpression(section.visibleWhen, sectionLabel(section), "section display condition", sectionLocation);
    checkExpression(section.validation, sectionLabel(section), "section validation", sectionLocation);
    walkFormFields(section.fields, (field) => {
      const location = fieldLocation(section, field);
      const label = fieldLabel(section, field);
      checkExpression(field.visibleWhen, label, "visibility condition", location);
      checkExpression(field.requiredWhen, label, "required condition", location);
      checkExpression(field.readOnlyWhen, label, "read-only condition", location);
      checkExpression(field.formula, label, "calculated value", location);
      checkExpression(field.validation?.custom, label, "custom validation", location);
    });
  }

  const stageLabel = (stage: FormStage): string => `Stage "${stage.title || stage.id}"`;
  for (const stage of form.flow?.stages ?? []) {
    const stageLocation: FormWarningLocation = { stageId: stage.id };
    checkExpression(stage.condition, stageLabel(stage), "stage condition", stageLocation);
    (stage.routes ?? []).forEach((route, index) => {
      checkExpression(
        route.when,
        `${stageLabel(stage)} / route ${index + 1}`,
        "route condition",
        { stageId: stage.id, routeIndex: index },
      );
    });
    (stage.actions ?? []).forEach((action: FormAction, index) => {
      checkExpression(
        action.when,
        `${stageLabel(stage)} / action "${action.title || action.type}"`,
        "action guard",
        { stageId: stage.id, actionIndex: index },
      );
    });
  }

  const fieldByKey = new Map<string, { label: string; sectionId: string }>();
  for (const section of form.sections) {
    walkFormFields(section.fields, (field) => {
      if (!fieldByKey.has(field.key)) {
        fieldByKey.set(field.key, { label: fieldLabel(section, field), sectionId: section.id });
      }
    });
  }
  const stageById = new Map((form.flow?.stages ?? []).map((stage) => [stage.id, stage]));

  for (const plan of form.metadata?.scripts ?? []) {
    const fieldInfo = plan.source.fieldKey ? fieldByKey.get(plan.source.fieldKey) : undefined;
    const planLocation: FormWarningLocation = {
      ...(plan.source.stageId ? { stageId: plan.source.stageId } : {}),
      ...(plan.source.sectionId ?? fieldInfo?.sectionId
        ? { sectionId: plan.source.sectionId ?? fieldInfo?.sectionId }
        : {}),
      ...(plan.source.fieldKey ? { fieldKey: plan.source.fieldKey } : {}),
      ...(plan.source.path ? { path: plan.source.path } : {}),
    };
    const scriptName = plan.source.scriptName ?? plan.source.fieldKey ?? plan.source.vendor;
    const where =
      (plan.source.fieldKey ? fieldByKey.get(plan.source.fieldKey)?.label : undefined) ??
      (plan.source.stageId ? stageLabel(stageById.get(plan.source.stageId) ?? ({ id: plan.source.stageId } as FormStage)) : undefined) ??
      (plan.source.sectionId ? `Section "${plan.source.sectionId}"` : undefined) ??
      plan.source.path ??
      "form";
    const label = `Script "${scriptName}" on ${where}`;
    for (const issue of plan.issues) {
      push("script", `Script "${scriptName}" could not be parsed: ${issue.message}`, label, planLocation, {
        scriptName,
        detail: plan.source.path,
      });
    }
    const seenUnmapped = new Set<string>();
    for (const snippet of plan.unmapped) {
      const text = snippetPreview(snippet);
      if (!text || seenUnmapped.has(text)) continue;
      seenUnmapped.add(text);
      push("script", `Unimplemented JavaScript in script "${scriptName}": ${text}`, label, planLocation, {
        scriptName,
        detail: snippet.trim(),
      });
    }
  }

  return warnings;
}
