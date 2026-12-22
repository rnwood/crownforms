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

/** Convert one AchieveForms tree (root + referenced subforms) to the converted CrownForms model. */
export function convertAchieveTree(tree: FormTree): { form: FormDefinition; issues: ConversionIssue[] } {
  const ctx: ConvertContext = { tree, usedKeys: new Set(), issues: [], path: [], pendingScripts: [] };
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
  if (Object.keys(aliases).length > 0) {
    (form.metadata.extensions as Record<string, unknown>).achieve = {
      ...((form.metadata.extensions as Record<string, unknown>).achieve as Record<string, unknown>),
      fieldAliases: aliases,
    };
  }
  form.flow = buildAchieveFlow(sections, root, form);
  rewriteAchieveAliases(form, aliases);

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

export { mapAchieveActionScript } from "../achieve-script";
export type { AchieveActionScriptOptions, AchieveActionScriptResult } from "../achieve-script";
