import type { FormDefinition, FormField } from "../../model/types";
import { walkFormFields } from "../../model/types";
import { rewriteCrownIdentifiers } from "../../expression/formula";

/**
 * Rewrite AchieveForms nested-subform token aliases to the real converted field
 * keys inside every stored Crown Expression. Aliases that collide with a real
 * field key are left untouched so existing fields keep precedence.
 */
export function rewriteAchieveAliases(form: FormDefinition, aliases: Record<string, string>): void {
  const fieldKeys = new Set<string>();
  const fields: FormField[] = [];
  for (const section of form.sections) {
    walkFormFields(section.fields, (field) => {
      fieldKeys.add(field.key);
      fields.push(field);
    });
  }

  const activeAliases: Record<string, string> = {};
  for (const [alias, key] of Object.entries(aliases)) {
    if (!alias || !key || alias === key) continue;
    if (fieldKeys.has(alias)) continue;
    activeAliases[alias] = key;
  }
  if (Object.keys(activeAliases).length === 0) return;

  const rewrite = (source: string | undefined): string | undefined => {
    if (source === undefined) return undefined;
    return rewriteCrownIdentifiers(source, activeAliases, { reserved: fieldKeys });
  };

  for (const section of form.sections) {
    if (section.visibleWhen !== undefined) section.visibleWhen = rewrite(section.visibleWhen);
    if (section.validation !== undefined) section.validation = rewrite(section.validation);
  }
  for (const field of fields) {
    if (field.visibleWhen !== undefined) field.visibleWhen = rewrite(field.visibleWhen);
    if (field.requiredWhen !== undefined) field.requiredWhen = rewrite(field.requiredWhen);
    if (field.readOnlyWhen !== undefined) field.readOnlyWhen = rewrite(field.readOnlyWhen);
    if (field.formula !== undefined) field.formula = rewrite(field.formula);
    if (field.defaultValueExpression !== undefined) field.defaultValueExpression = rewrite(field.defaultValueExpression);
    if (field.validation?.custom !== undefined) field.validation.custom = rewrite(field.validation.custom);
  }
  for (const stage of form.flow?.stages ?? []) {
    if (stage.condition !== undefined) stage.condition = rewrite(stage.condition);
    for (const route of stage.routes ?? []) {
      if (route.when !== undefined) route.when = rewrite(route.when);
    }
    for (const action of stage.actions ?? []) {
      if (action.when !== undefined) action.when = rewrite(action.when);
    }
  }
}
