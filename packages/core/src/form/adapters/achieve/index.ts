import type { FormTree } from "../../../achieve/types";
import type { ConversionIssue, FormDefinition, FormField, FormSection } from "../../model/types";
import {
  FORM_FORMAT,
  FORM_VERSION,
  toFieldIdentifier,
  walkFormFields,
} from "../../model/types";
import { assignModelKeys, textProp, type ConvertContext } from "./helpers";
import { convertSection } from "./fields";
import { buildAchieveFlow } from "./flow";
import { rewriteAchieveAliases } from "./aliases";
import { mapAchieveActionScript } from "../achieve-script";
import type { ScriptPlan } from "../../script";
import {
  convertAchieveProcessWithConverter,
  looksLikeAchieveProcess,
  parseProcessDurationMinutes,
  type AchieveProcessConvertOptions,
} from "./process";

export { looksLikeAchieveProcess, parseProcessDurationMinutes };
export type { AchieveProcessConvertOptions };

/** Convert a Service Designer process/case export into a form with flow stages and case automation metadata. */
export function convertAchieveProcess(
  value: unknown,
  options: AchieveProcessConvertOptions = {},
): { form: FormDefinition; issues: ConversionIssue[] } {
  return convertAchieveProcessWithConverter(value, options, convertAchieveTree);
}

/** Convert one AchieveForms tree (root + referenced subforms) to the converted CrownForms model. */
export function convertAchieveTree(tree: FormTree): { form: FormDefinition; issues: ConversionIssue[] } {
  const ctx: ConvertContext = {
    tree,
    usedKeys: new Set(),
    issues: [],
    path: [],
    pendingScripts: [],
    tokenPaths: {},
    knownTokenPaths: collectKnownAchieveTokenPaths(tree),
  };
  const root = tree.root;
  const rootKeys = assignModelKeys(root, ctx);
  const usedSections = new Set<string>();
  const sections: FormSection[] = [];
  (root.sections ?? []).forEach((section, index) => {
    let id = toFieldIdentifier(section.id || section.name || `section_${index + 1}`, `section_${index + 1}`);
    let suffix = 2;
    const base = id;
    while (usedSections.has(id)) {
      id = `${base}_${suffix}`;
      suffix += 1;
    }
    usedSections.add(id);
    sections.push(convertSection(section, index, ctx, rootKeys, []));
  });

  const form: FormDefinition = {
    format: FORM_FORMAT,
    version: FORM_VERSION,
    id: textProp(root.props?.id) ?? toFieldIdentifier(root.formName, "form"),
    name: textProp(root.formName) ?? "Untitled form",
    title: textProp(root.formName) ?? "Untitled form",
    sections,
  };
  if (typeof root.formDescription === "string" && root.formDescription.trim() !== "") form.description = root.formDescription;
  const submission = root.props?.submission;
  if (submission && typeof submission === "object") {
    form.submission = {};
    if (typeof submission.message === "string") form.submission.message = submission.message;
    if (typeof submission.continue === "string") form.submission.continueLabel = submission.continue;
    if (typeof submission.redirect === "string") form.submission.redirectUrl = submission.redirect;
    if (typeof submission.api === "string") form.submission.api = submission.api;
  }
  form.metadata = {
    source: {
      vendor: "achieveforms",
      formId: textProp(root.props?.id),
      formName: root.formName,
    },
    extensions: {
      achieve: {
        props: root.props,
        subforms: (root.sections ?? [])
          .flatMap((section) => section.fields ?? [])
          .filter((field) => field.type === "subform")
          .map((field) => ({ key: textProp(field.props?.dataName), formId: textProp(field.props?.formId), formName: textProp(field.props?.formName) })),
      },
    },
  };
  const aliases = collectAchieveAliases(sections);
  const achieveMetadata = (form.metadata.extensions as Record<string, unknown>).achieve as Record<string, unknown>;
  if (Object.keys(aliases).length > 0) achieveMetadata.fieldAliases = aliases;
  if (Object.keys(ctx.tokenPaths).length > 0) achieveMetadata.tokenPaths = ctx.tokenPaths;
  const embeddedCaseAutomation = root.props?.crownFormsCaseAutomation;
  if (embeddedCaseAutomation && typeof embeddedCaseAutomation === "object" && !Array.isArray(embeddedCaseAutomation)) {
    try {
      (form.metadata.extensions as Record<string, unknown>).caseAutomation = JSON.parse(
        JSON.stringify(embeddedCaseAutomation),
      ) as Record<string, unknown>;
    } catch {
      // Ignore malformed embedded automation; raw props remain preserved.
    }
  }
  const embeddedPdfSummary = root.props?.crownFormsPdfSummary;
  if (embeddedPdfSummary && typeof embeddedPdfSummary === "object" && !Array.isArray(embeddedPdfSummary)) {
    try {
      (form.metadata.extensions as Record<string, unknown>).pdfSummary = JSON.parse(
        JSON.stringify(embeddedPdfSummary),
      ) as Record<string, unknown>;
    } catch {
      // Ignore malformed embedded template; raw props remain preserved.
    }
  }
  const embeddedSurvey = root.props?.crownFormsSurvey;
  if (embeddedSurvey && typeof embeddedSurvey === "object" && !Array.isArray(embeddedSurvey)) {
    try {
      (form.metadata.extensions as Record<string, unknown>).survey = JSON.parse(
        JSON.stringify(embeddedSurvey),
      ) as Record<string, unknown>;
    } catch {
      // Ignore malformed embedded survey configuration; raw props remain preserved.
    }
  }
  const embeddedConfirmationPage = root.props?.crownFormsConfirmationPage;
  if (
    embeddedConfirmationPage &&
    typeof embeddedConfirmationPage === "object" &&
    !Array.isArray(embeddedConfirmationPage)
  ) {
    try {
      form.submission = {
        ...(form.submission ?? {}),
        confirmationPage: JSON.parse(JSON.stringify(embeddedConfirmationPage)) as NonNullable<
          FormDefinition["submission"]
        >["confirmationPage"],
      };
    } catch {
      // Ignore malformed embedded confirmation page; raw props remain preserved.
    }
  }
  form.flow = buildAchieveFlow(sections, root, form);
  rewriteAchieveAliases(form, aliases);
  applyAchieveSelectConditions(sections, ctx);

  // Map custom action scripts after fields exist so raw names/dataNames resolve
  // to their converted field keys.
  if (ctx.pendingScripts.length > 0) {
    const nameToKey = new Map<string, string>();
    const registerName = (raw: string | undefined, key: string): void => {
      if (!raw) return;
      const name = raw.trim();
      if (!name) return;
      if (!nameToKey.has(name)) nameToKey.set(name, key);
      const identifier = toFieldIdentifier(name);
      if (!nameToKey.has(identifier)) nameToKey.set(identifier, key);
    };
    const allFields = sections.flatMap((section) => section.fields);
    walkFormFields(allFields, (field) => {
      registerName(field.key, field.key);
      const achieve = field.extensions?.achieve as Record<string, unknown> | undefined;
      if (typeof achieve?.sourceName === "string") registerName(achieve.sourceName, field.key);
    });

    const scripts: ScriptPlan[] = [];
    for (const pending of ctx.pendingScripts) {
      const resolveFieldKey = (rawName: string): string | undefined => {
        const name = rawName.trim();
        const local = pending.localKeys.get(name);
        if (local) return local;
        const direct = nameToKey.get(name);
        if (direct) return direct;
        return nameToKey.get(toFieldIdentifier(name));
      };
      const { plan, issues } = mapAchieveActionScript(pending.source, {
        fieldKey: pending.fieldKey,
        scriptName: pending.scriptName,
        path: pending.path,
        trigger: "click",
        resolveFieldKey,
      });
      scripts.push(plan);
      ctx.issues.push(...issues);
    }
    if (scripts.length > 0) form.metadata.scripts = scripts;
  }

  if (ctx.issues.length) form.metadata.conversion = ctx.issues;
  return { form, issues: ctx.issues };
}

function collectAchieveAliases(sections: FormSection[]): Record<string, string> {
  const aliases: Record<string, string> = {};
  const walk = (fields: FormField[], parents: Array<{ raw: string; key: string }>): void => {
    for (const field of fields) {
      const achieve = field.extensions?.achieve as Record<string, unknown> | undefined;
      const raw = typeof achieve?.sourceName === "string" ? achieve.sourceName : field.key;
      if (typeof achieve?.sourcePath === "string" && achieve.sourcePath.trim() !== "") {
        const alias = toFieldIdentifier(achieve.sourcePath);
        if (alias && !(alias in aliases)) aliases[alias] = field.key;
      }
      for (const parent of parents) {
        const aliasKeys = [
          toFieldIdentifier(`${parent.raw}/${raw}`),
          toFieldIdentifier(`${parent.raw}:${raw}`),
          toFieldIdentifier(`${parent.key}/${raw}`),
          toFieldIdentifier(`${parent.key}:${raw}`),
          `${parent.key}_${toFieldIdentifier(raw)}`,
        ];
        for (const alias of aliasKeys) {
          if (!(alias in aliases)) aliases[alias] = field.key;
        }
      }
      if (field.children?.length) walk(field.children, [...parents, { raw, key: field.key }]);
    }
  };
  for (const section of sections) walk(section.fields, []);
  return aliases;
}

function collectKnownAchieveTokenPaths(tree: FormTree): Set<string> {
  const known = new Set<string>();
  const visit = (model: FormTree["root"], prefix: string[]): void => {
    for (const section of model.sections ?? []) {
      for (const field of section.fields ?? []) {
        const raw = textProp(field.props?.dataName) ?? textProp(field.id) ?? textProp(field.props?.label);
        if (!raw) continue;
        const fullPath = [...prefix, raw].join("/");
        if (prefix.length > 0) {
          known.add(fullPath);
          known.add(`${prefix[prefix.length - 1]}:${raw}`);
          known.add(`${prefix.join("/")}:${raw}`);
        }
        if (field.type === "subform") {
          const formId = textProp(field.props?.formId) ?? textProp(field.props?.form);
          const subform = formId ? tree.subforms?.[formId] : undefined;
          if (subform) visit(subform, [...prefix, raw]);
        }
      }
    }
  };
  visit(tree.root, []);
  for (const subform of Object.values(tree.subforms ?? {})) visit(subform, []);
  return known;
}

function quoteCrownString(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\t/g, "\\t")}'`;
}

function parseSelectConditionMapping(source: unknown): Record<string, string[]> | undefined {
  if (source && typeof source === "object" && !Array.isArray(source)) {
    const result: Record<string, string[]> = {};
    for (const [target, rawValues] of Object.entries(source as Record<string, unknown>)) {
      if (Array.isArray(rawValues)) {
        result[target] = rawValues.map((value) => String(value));
      } else if (typeof rawValues === "string") {
        result[target] = [rawValues];
      }
    }
    return Object.keys(result).length ? result : undefined;
  }
  if (typeof source !== "string") return undefined;
  const trimmed = source.trim();
  if (!trimmed || trimmed === "{}" || trimmed === "[]") return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    const result = parseSelectConditionMapping(parsed);
    if (result) return result;
  } catch {
    // Fall through to the loose single-quoted object parser.
  }
  const result: Record<string, string[]> = {};
  const entryRe = /(['"]?)([^'":,\s{}\[\]]+)\1\s*:\s*\[([^\]]*)\]/g;
  for (const match of trimmed.matchAll(entryRe)) {
    const target = match[2];
    if (!target) continue;
    const values = [...(match[3] ?? "").matchAll(/(['"])(.*?)\1/g)].map((valueMatch) => valueMatch[2] ?? "");
    if (!(target in result)) result[target] = values;
  }
  return Object.keys(result).length ? result : undefined;
}

function applyAchieveSelectConditions(sections: FormSection[], ctx: ConvertContext): void {
  const allFields: Array<{ field: FormField; parents: FormField[] }> = [];
  for (const section of sections) {
    walkFormFields(section.fields, (field, parents) => {
      allFields.push({ field, parents });
    });
  }
  const findByRawName = (name: string, sourceParents: FormField[]): FormField | undefined => {
    const lower = name.trim().toLowerCase();
    const identifier = toFieldIdentifier(name);
    const sameParents = new Set(sourceParents.map((parent) => parent.key));
    const matches = allFields.filter(({ field }) => {
      const achieve = field.extensions?.achieve as Record<string, unknown> | undefined;
      const sourceName = typeof achieve?.sourceName === "string" ? achieve.sourceName : field.key;
      const sourcePath = typeof achieve?.sourcePath === "string" ? achieve.sourcePath : sourceName;
      return (
        field.key.toLowerCase() === lower ||
        sourceName.toLowerCase() === lower ||
        sourcePath.toLowerCase() === lower ||
        toFieldIdentifier(sourceName) === identifier ||
        toFieldIdentifier(field.key) === identifier
      );
    });
    if (matches.length <= 1) return matches[0]?.field;
    const sharingParent = matches.find(({ parents }) => parents.some((parent) => sameParents.has(parent.key)));
    return (sharingParent ?? matches[0])?.field;
  };

  for (const { field: source, parents } of allFields) {
    const achieve = source.extensions?.achieve as Record<string, unknown> | undefined;
    const rawSelectCondition = achieve?.properties
      ? (achieve.properties as Record<string, unknown>).selectCondition
      : undefined;
    const mapping = parseSelectConditionMapping(
      rawSelectCondition ?? (typeof achieve?.selectCondition === "object" ? achieve.selectCondition : undefined),
    );
    if (!mapping) continue;
    if (achieve) achieve.selectCondition = mapping;
    for (const [targetName, values] of Object.entries(mapping)) {
      const target = findByRawName(targetName, parents);
      if (!target) {
        ctx.issues.push({
          severity: "warning",
          code: "achieve-select-condition-target",
          message: `Select condition on "${source.key}" references missing target field "${targetName}".`,
          path: source.key,
        });
        continue;
      }
      const isMultiValue = source.type === "checkboxes" || (source.type === "select" && source.multiple === true);
      let condition: string;
      if (values.length === 0) {
        condition = `notEmpty(${source.key})`;
      } else if (isMultiValue) {
        condition = values.map((value) => `contains(${source.key}, ${quoteCrownString(value)}, true)`).join(" or ");
      } else {
        condition = `${source.key} in [${values.map((value) => quoteCrownString(value)).join(", ")}]`;
      }
      const existing = target.visibleWhen;
      if (!existing) target.visibleWhen = condition;
      else if (existing === condition || existing === `(${condition})`) continue;
      else target.visibleWhen = `(${existing}) and (${condition})`;
    }
  }
}

export { mapAchieveActionScript } from "../achieve-script";
export type { AchieveActionScriptOptions, AchieveActionScriptResult } from "../achieve-script";
