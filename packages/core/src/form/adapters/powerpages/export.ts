import { strToU8, zipSync } from "fflate";
import { stringify as stringifyYaml } from "yaml";
import { formatCrownFormulaSource, parseCrownFormula } from "../../expression/formula";
import type { ConversionIssue, FormChoice, FormField, FormDefinition, FormStage } from "../../model/types";
import { toFieldIdentifier } from "../../model/types";

/* -------------------------------------------------------------------------- */
/* Crown Expression → Power Pages condition syntax                             */
/* -------------------------------------------------------------------------- */

export function formatPowerPagesExpression(source: string): string {
  return formatCrownFormulaSource(parseCrownFormula(source));
}

/* -------------------------------------------------------------------------- */
/* Converted → Power Pages package                                              */
/* -------------------------------------------------------------------------- */

function fileSlug(value: string, fallback = "form"): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || fallback
  );
}

function fnvHex(input: string, seed: number): string {
  let hash = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function deterministicGuid(seed: string): string {
  const a = fnvHex(seed, 1);
  const b = fnvHex(seed, 2);
  const c = fnvHex(seed, 3);
  const d = fnvHex(seed, 4);
  return `${a}-${b.slice(0, 4)}-4${b.slice(4, 7)}-8${c.slice(0, 3)}-${c.slice(3, 7)}${d}`;
}

function localisedText(value: string): string {
  return JSON.stringify([{ LCID: 1033, Value: value }]);
}

function schemaTypeForField(field: FormField): { type: string; options?: FormChoice[] } {
  switch (field.type) {
    case "textarea":
    case "richText":
      return { type: "Memo" };
    case "number":
      return { type: "Integer" };
    case "date":
    case "datetime":
    case "time":
      return { type: "DateTime" };
    case "checkbox":
      return { type: "Boolean" };
    case "radio":
    case "select":
      return { type: "Picklist", options: field.options };
    case "checkboxes":
      return { type: "MultiSelectPicklist", options: field.options };
    case "file":
      return { type: "File" };
    case "lookup":
      return { type: "Lookup" };
    default:
      return { type: "String" };
  }
}

function buildEntitySchema(fields: FormField[], entityName: string): Record<string, unknown> {
  const attributes: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.type === "group" || field.type === "repeater") continue;
    const schema = schemaTypeForField(field);
    attributes[field.key] = {
      type: schema.type,
      displayName: field.label,
      ...(field.hint ? { description: field.hint } : {}),
      ...(field.required ? { required: true } : {}),
      ...(schema.options?.length ? { options: schema.options } : {}),
      ...(field.validation?.min !== undefined ? { min: field.validation.min } : {}),
      ...(field.validation?.max !== undefined ? { max: field.validation.max } : {}),
      ...(field.validation?.maxLength !== undefined ? { maxLength: field.validation.maxLength } : {}),
    };
  }
  return { entities: { [entityName]: { displayName: entityName, attributes } } };
}

function metadataRowForField(
  field: FormField,
  link: Record<string, string>,
  idSeed: string,
  metadataIdKey: "adx_entityformmetadataid" | "adx_webformmetadataid" = "adx_entityformmetadataid",
): Record<string, unknown> {
  const row: Record<string, unknown> = {
    ...link,
    adx_attributelogicalname: field.key,
    adx_type: 100000000,
    adx_label: localisedText(field.label),
    adx_fieldisrequired: field.required === true,
    adx_ignoredefaultvalue: false,
    adx_setvalueonsave: false,
    adx_useattributedescriptionproperty: false,
    [metadataIdKey]: deterministicGuid(`${idSeed}:meta:${field.key}`),
  };
  if (field.hint) {
    row.adx_adddescription = true;
    row.adx_descriptionposition = 100000000;
    row.adx_description = localisedText(field.hint);
  }
  if (field.requiredMessage) row.adx_requiredfieldvalidationerrormessage = localisedText(field.requiredMessage);
  if (field.validation?.pattern) {
    row.adx_validationregularexpression = field.validation.pattern;
    if (field.validation.patternMessage) row.adx_validationregularexpressionerrormessage = localisedText(field.validation.patternMessage);
  }
  if (field.validation?.minMessage || field.validation?.maxMessage) {
    row.adx_rangevalidationerrormessage = localisedText(field.validation.minMessage ?? field.validation.maxMessage ?? "Enter a value in the valid range");
  }
  if (field.defaultValue !== undefined && field.defaultValue !== null && field.defaultValue !== "") {
    row.adx_prepopulatetype = 100000000;
    row.adx_prepopulatevalue = String(field.defaultValue);
  }
  if (field.readOnly === true) row.adx_fieldisreadonly = true;
  return row;
}

export type PowerPagesExportSchema = "classic" | "modern";

export interface PowerPagesExportOptions {
  /**
   * "classic" writes adx_* records for the standard data model (pac pages
   * --modelVersion 1). "modern" writes flat content-property records with
   * id/name keys for the enhanced data model (--modelVersion 2).
   */
  schema?: PowerPagesExportSchema;
}

/**
 * Convert canonical classic record keys to enhanced-data-model download shape:
 * flat content properties without the adx_ prefix and `id` instead of the
 * entity-specific primary key column.
 */
function exportRecordShape(record: Record<string, unknown>, schema: PowerPagesExportSchema): Record<string, unknown> {
  if (schema === "classic") return record;
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) continue;
    if (
      key === "adx_entityformid" ||
      key === "adx_entityformmetadataid" ||
      key === "adx_webformid" ||
      key === "adx_webformstepid" ||
      key === "adx_webformmetadataid"
    ) {
      output.id = value;
      continue;
    }
    if (key.startsWith("adx_")) output[key.slice(4)] = value;
    else output[key] = value;
  }
  return output;
}

function exportPowerPagesBasicForm(form: FormDefinition, issues: ConversionIssue[], schema: PowerPagesExportSchema): Record<string, string> {
  const section = form.sections[0];
  const entityName = `crownforms_${toFieldIdentifier(form.id || form.name, "service")}`;
  const entityFormId = deterministicGuid(`${form.id}:basicform`);
  const slug = fileSlug(form.name || form.id, "form");
  const fields = section?.fields ?? [];
  const successMessage = form.submission?.message ?? [...(form.flow?.stages ?? [])].flatMap((stage) => stage.actions ?? []).find((action) => action.type === "message")?.config?.message;
  const redirectUrl = form.submission?.redirectUrl ?? [...(form.flow?.stages ?? [])].flatMap((stage) => stage.actions ?? []).find((action) => action.type === "redirect")?.config?.url;
  const basicForm: Record<string, unknown> = {
    adx_entityformid: entityFormId,
    adx_name: form.title ?? form.name,
    adx_entityname: entityName,
    adx_formname: section?.title ?? form.name,
    adx_mode: 100000000,
    adx_captcharequired: false,
    adx_showcaptchaforauthenticatedusers: false,
    adx_editexistingrecordpermitted: false,
    adx_hideformonsuccess: true,
    adx_validationenabled: true,
    adx_validationsummarylinksenabled: true,
    adx_showownerfields: false,
    adx_showunsupportedfields: false,
    ...(form.submission?.continueLabel ? { adx_submitbuttontext: localisedText(form.submission.continueLabel) } : {}),
    ...(successMessage ? { adx_successmessage: localisedText(String(successMessage)) } : {}),
    ...(redirectUrl ? { adx_redirecturl: String(redirectUrl) } : {}),
  };
  if (section?.description) basicForm.adx_instructions = localisedText(section.description);
  const metadataRows = fields.map((field) => metadataRowForField(field, { adx_entityform: entityFormId, adx_entityformforcreate: entityFormId }, `${form.id}:basic`));
  if (fields.some((field) => field.type === "group" || field.type === "repeater")) {
    issues.push({ severity: "warning", code: "powerpages-export-group-flattened", message: "Nested group/repeater fields are not representable in a Power Pages basic form and were omitted from metadata." });
  }
  return {
    "entity-schema.json": `${JSON.stringify(buildEntitySchema(fields, entityName), null, 2)}\n`,
    [`basic-forms/${slug}/${slug}.basicform.yml`]: stringifyYaml(exportRecordShape(basicForm, schema)),
    [`basic-forms/${slug}/${slug}.basicform.basicformmetadata.yml`]: stringifyYaml(
      metadataRows.map((row) => exportRecordShape(row, schema)),
    ),
  };
}

function resolveNextStep(stage: FormStage | undefined, stepIds: Map<string, string>, stages: FormStage[]): string | undefined {
  if (!stage) return undefined;
  let next = stage.next ?? null;
  if (!next) {
    const defaultRoute = stage.routes?.find((route) => !route.when);
    next = defaultRoute?.next ?? null;
  }
  if (!next || next === "confirmation") return undefined;
  const target = stages.find((candidate) => candidate.id === next);
  if (!target) return undefined;
  if (target.type === "action" && !target.actions?.some((action) => action.type === "redirect")) {
    return resolveNextStep(target, stepIds, stages);
  }
  return stepIds.get(next);
}

function exportPowerPagesAdvancedForm(form: FormDefinition, issues: ConversionIssue[], schema: PowerPagesExportSchema): Record<string, string> {
  const files: Record<string, string> = {};
  const flow = form.flow!;
  for (const stage of flow.stages) {
    if (stage.type === "parallel" || (stage.branches?.length ?? 0) > 0) {
      issues.push({
        severity: "warning",
        code: "powerpages-export-parallel-unsupported",
        message: `Parallel branch stage "${stage.title || stage.id}" is not representable in Power Pages advanced forms; its branches were flattened in declaration order.`,
        path: `flow.stages.${stage.id}`,
      });
    }
  }
  const slug = fileSlug(form.name || form.id, "form");
  const webFormId = deterministicGuid(`${form.id}:advancedform`);
  const entityName = `crownforms_${toFieldIdentifier(form.id || form.name, "service")}`;
  const stepStages = flow.stages.filter((stage) => {
    if (stage.type === "confirmation") return false;
    if (stage.type === "action" && !stage.actions?.some((action) => action.type === "redirect")) {
      issues.push({ severity: "warning", code: "powerpages-export-action-skipped", message: `Action-only stage "${stage.title}" has no Power Pages step representation and was skipped; its next stage is linked directly.` });
      return false;
    }
    return true;
  });
  const stepIds = new Map(stepStages.map((stage) => [stage.id, deterministicGuid(`${form.id}:step:${stage.id}`)]));
  const usedSectionFields = new Map<string, FormField[]>();
  const stageFolder = (stage: FormStage, index: number): string => {
    const name = `${String(index + 1).padStart(2, "0")}---${toFieldIdentifier(stage.id, "step")}`;
    return `advanced-forms/${slug}/advanced-form-steps/${name}`;
  };
  for (const [index, stage] of stepStages.entries()) {
    const stepId = stepIds.get(stage.id)!;
    const folder = stageFolder(stage, index);
    const baseName = `${toFieldIdentifier(stage.title, "step")}`;
    const step: Record<string, unknown> = {
      adx_webform: webFormId,
      adx_webformstepid: stepId,
      adx_name: stage.title,
      adx_targetentitylogicalname: entityName,
      adx_entitypermissionsenabled: false,
      adx_movepreviouspermitted: true,
      adx_validationsummarylinksenabled: true,
    };
    const nextStep = resolveNextStep(stage, stepIds, flow.stages);
    if (nextStep) step.adx_nextstep = nextStep;
    if (stage.type === "condition") {
      step.adx_type = 100000000;
      const trueRoute = stage.routes?.find((route) => route.when) ?? stage.routes?.[0];
      const falseRoute = stage.routes?.find((route) => !route.when);
      const conditionSource = stage.condition ?? trueRoute?.when ?? "true";
      try {
        step.adx_condition = formatPowerPagesExpression(conditionSource);
      } catch {
        step.adx_condition = conditionSource;
        issues.push({ severity: "warning", code: "powerpages-export-condition-unparsed", message: `Condition on stage "${stage.title}" was copied without reformatting.` });
      }
      const trueTarget = trueRoute?.next;
      const falseTarget = falseRoute?.next ?? stage.next;
      if (trueTarget && trueTarget !== "confirmation" && stepIds.has(trueTarget)) step.adx_nextstep = stepIds.get(trueTarget);
      else delete step.adx_nextstep;
      if (falseTarget && falseTarget !== "confirmation" && stepIds.has(falseTarget)) step.adx_conditiondefaultnextstep = stepIds.get(falseTarget);
      if ((stage.routes?.length ?? 0) > 2) {
        issues.push({ severity: "warning", code: "powerpages-export-routes-truncated", message: `Condition stage "${stage.title}" has more than two routes; Power Pages supports one true/false branch and the first true plus default routes were exported.` });
      }
    } else if (stage.type === "redirect" || (stage.type === "action" && stage.actions?.some((action) => action.type === "redirect"))) {
      step.adx_type = 100000003;
      step.adx_mode = 100000002;
      const redirect = stage.actions?.find((action) => action.type === "redirect");
      if (redirect?.config?.url) step.adx_redirecturl = String(redirect.config.url);
      if (redirect?.config?.webpageId) step.adx_redirectwebpage = String(redirect.config.webpageId);
    } else {
      step.adx_type = 100000002;
      step.adx_mode = 100000000;
      const section = form.sections.find((candidate) => candidate.id === stage.sectionId) ?? form.sections[index] ?? form.sections[0];
      step.adx_formname = section?.title ?? stage.title;
      step.adx_tabname = toFieldIdentifier(`tab_${index + 1}`, `tab_${index + 1}`);
      if (section?.description) step.adx_instructions = localisedText(section.description);
      const messageAction = stage.actions?.find((action) => action.type === "message");
      const message = messageAction?.config?.message;
      if (typeof message === "string") step.adx_successmessage = localisedText(message);
      if (section) {
        usedSectionFields.set(section.id, section.fields);
        const rows = section.fields.map((field) =>
          metadataRowForField(field, { adx_webformstep: stepId }, `${form.id}:step:${step.id}`, "adx_webformmetadataid"),
        );
        if (section.fields.some((field) => field.type === "group" || field.type === "repeater")) {
          issues.push({ severity: "warning", code: "powerpages-export-group-flattened", message: `Nested fields in section "${section.title}" are not representable in Power Pages step metadata and were omitted.` });
        }
        if (rows.length > 0) {
          files[`${folder}/${baseName}.advancedformstep.advancedformmetadata.yml`] = stringifyYaml(
            rows.map((row) => exportRecordShape(row, schema)),
          );
        }
      }
    }
    files[`${folder}/${baseName}.advancedformstep.yml`] = stringifyYaml(exportRecordShape(step, schema));
  }
  const startStage = flow.stages.find((stage) => stage.id === flow.start) ?? stepStages[0];
  if (!startStage || !stepIds.has(startStage.id)) {
    issues.push({ severity: "warning", code: "powerpages-export-start-missing", message: "The flow has no exportable start form/condition step." });
  }
  const advancedForm: Record<string, unknown> = {
    adx_webformid: webFormId,
    adx_name: form.title ?? form.name,
    adx_authenticationrequired: false,
    adx_editexistingrecordpermitted: true,
    adx_multiplerecordsperuserpermitted: true,
    adx_progressindicatorenabled: true,
    adx_progressindicatorignorelaststep: false,
    adx_progressindicatorposition: 756150000,
    adx_progressindicatorprependstepnum: false,
    adx_progressindicatortype: 756150000,
    adx_startnewsessiononload: true,
    adx_savechangeswarningonclose: false,
    ...(startStage && stepIds.has(startStage.id) ? { adx_startstep: stepIds.get(startStage.id) } : {}),
  };
  files[`advanced-forms/${slug}/${slug}.advancedform.yml`] = stringifyYaml(exportRecordShape(advancedForm, schema));
  // Entity schema covers every field across form stages.
  const allFields = new Map<string, FormField>();
  for (const fields of usedSectionFields.values()) for (const field of fields) allFields.set(field.key, field);
  if (allFields.size === 0) for (const section of form.sections) for (const field of section.fields) allFields.set(field.key, field);
  files["entity-schema.json"] = `${JSON.stringify(buildEntitySchema([...allFields.values()], entityName), null, 2)}\n`;
  return files;
}

export interface PowerPagesExportResult {
  files: Record<string, string>;
  issues: ConversionIssue[];
  schema: PowerPagesExportSchema;
}

/** Export a converted form/service as an unpacked Power Pages ALM package (YAML + optional entity schema). */
export function exportToPowerPages(form: FormDefinition, options: PowerPagesExportOptions = {}): PowerPagesExportResult {
  const schema = options.schema ?? "classic";
  const issues: ConversionIssue[] = [];
  const flow = form.flow;
  const formStages = flow?.stages.filter((stage) => stage.type === "form") ?? [];
  const isBasic = flow
    ? formStages.length <= 1 && form.sections.length <= 1 && flow.stages.every((stage) => stage.type === "form" || stage.type === "confirmation")
    : form.sections.length <= 1;
  const files = isBasic ? exportPowerPagesBasicForm(form, issues, schema) : exportPowerPagesAdvancedForm(form, issues, schema);
  return { files, issues, schema };
}

/** Package the Power Pages export as a ZIP archive at a repository-relative path. */
export function exportToPowerPagesZip(form: FormDefinition, options: PowerPagesExportOptions = {}): Uint8Array {
  const { files } = exportToPowerPages(form, options);
  const entries: Record<string, Uint8Array> = {};
  for (const [path, content] of Object.entries(files)) entries[fileSlug(form.name || form.id, "power-pages") + "/" + path] = strToU8(content);
  return zipSync(entries);
}
