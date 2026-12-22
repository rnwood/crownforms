import { strToU8, zipSync } from "fflate";
import { stringify as stringifyYaml } from "yaml";
import type {
  AchieveChoice,
  AchieveField,
  AchieveFieldProps,
  AchieveFieldType,
  AchieveForm,
  AchieveSection,
  FormTree,
} from "../types";
import { formatCrownFormulaSource, parseCrownFormula, type CrownFormulaNode } from "./formula";
import type {
  ConversionIssue,
  NeutralChoice,
  NeutralField,
  NeutralFieldType,
  NeutralForm,
  NeutralSection,
  NeutralStage,
} from "./types";
import { toNeutralIdentifier, walkNeutralFields } from "./types";

/* -------------------------------------------------------------------------- */
/* Crown Expression → vendor expression syntax                                */
/* -------------------------------------------------------------------------- */

function unwrapText(node: CrownFormulaNode): CrownFormulaNode {
  if (node.type === "call" && node.callee === "text" && node.arguments.length === 1) return unwrapText(node.arguments[0]!);
  return node;
}

function quoteString(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\t/g, "\\t")}'`;
}

/** Print a Crown AST in the AchieveForms expression dialect. */
export function formatAchieveExpression(node: CrownFormulaNode): string {
  switch (node.type) {
    case "literal":
      if (node.value === null) return "null";
      return typeof node.value === "string" ? quoteString(node.value) : String(node.value);
    case "identifier":
      return `{${node.path.join(".")}}`;
    case "list":
      return node.items.map((item) => formatAchieveExpression(item)).join(", ");
    case "unary": {
      if (node.operator === "not") return `not (${formatAchieveExpression(node.argument)})`;
      return `${node.operator}(${formatAchieveExpression(node.argument)})`;
    }
    case "logical":
      return `(${formatAchieveExpression(node.left)}) ${node.operator === "and" ? "and" : "or"} (${formatAchieveExpression(node.right)})`;
    case "conditional":
      return `(${formatAchieveExpression(node.test)}) ? (${formatAchieveExpression(node.consequent)}) : (${formatAchieveExpression(node.alternate)})`;
    case "binary": {
      const left = formatAchieveExpression(node.left);
      const right = formatAchieveExpression(node.right);
      switch (node.operator) {
        case "==":
        case "!=": {
          const a = formatAchieveExpression(unwrapText(node.left));
          const b = formatAchieveExpression(unwrapText(node.right));
          return `(${a}) ${node.operator === "==" ? "is" : "isnt"} (${b})`;
        }
        case "contains":
          return `(${left}) contains (${right})`;
        case "matches":
          return `(${left}) matches (${right})`;
        case "in":
          return `(${left}) in (${right})`;
        case "not in":
          return `(${left}) notin (${right})`;
        default:
          return `(${left}) ${node.operator} (${right})`;
      }
    }
    case "call": {
      const args = node.arguments;
      if (node.callee === "text" && args.length === 1) return formatAchieveExpression(args[0]!);
      if (node.callee === "notEmpty" && args.length === 1) return `(${formatAchieveExpression(args[0]!)}) hasvaluelist`;
      if (node.callee === "empty" && args.length === 1) return `not ((${formatAchieveExpression(args[0]!)}) hasvaluelist)`;
      if (node.callee === "add" && args.length === 2) {
        return `(${formatAchieveExpression(args[0]!)}) + (${formatAchieveExpression(args[1]!)})`;
      }
      if (node.callee === "contains" && (args.length === 2 || args.length === 3)) {
        const infix = args.length === 3 ? "icontains" : "contains";
        return `(${formatAchieveExpression(args[0]!)}) ${infix} (${formatAchieveExpression(args[1]!)})`;
      }
      const alias: Record<string, string> = {
        lower: "lowerstr",
        upper: "upperstr",
        formatDate: "dateFormat",
        dateDiff: "datediff",
        sum: "sum",
      };
      const callee = alias[node.callee] ?? node.callee;
      return `${callee}(${args.map((arg) => formatAchieveExpression(arg)).join(", ")})`;
    }
    default:
      return "";
  }
}

export function formatPowerPagesExpression(source: string): string {
  return formatCrownFormulaSource(parseCrownFormula(source));
}

/* -------------------------------------------------------------------------- */
/* Neutral → AchieveForms tree                                                */
/* -------------------------------------------------------------------------- */

const NEUTRAL_TO_ACHIEVE: Record<NeutralFieldType, AchieveFieldType> = {
  text: "text",
  textarea: "textarea",
  number: "number",
  date: "date",
  datetime: "datetime",
  time: "time",
  radio: "radio",
  checkboxes: "checkbox",
  checkbox: "checkbox",
  select: "select",
  file: "upload",
  hidden: "text",
  html: "html",
  static: "staticText",
  heading: "staticText",
  divider: "line",
  calculated: "text",
  group: "subform",
  repeater: "subform",
  richText: "richText",
  map: "mapSingle",
  button: "button",
  lookup: "autoLookup",
  unknown: "text",
};

function maybeCondition(source: string | undefined): string | undefined {
  if (!source) return undefined;
  try {
    return formatAchieveExpression(parseCrownFormula(source));
  } catch {
    return undefined;
  }
}

function choicesToAchieve(options: NeutralChoice[] | undefined): AchieveChoice[] | undefined {
  if (!options?.length) return undefined;
  return options.map((option) => ({ label: option.label, value: option.value }));
}

function neutralFieldToAchieve(field: NeutralField, tree: FormTree, parentKey: string, usedFormIds: Set<string>): AchieveField {
  const props: AchieveFieldProps = {
    label: field.label,
    dataName: field.key,
    helpText: field.hint,
    mandatory: field.required === true,
    mandatoryMessage: field.requiredMessage,
    mandatoryCondition: maybeCondition(field.requiredWhen),
    readOnly: field.readOnly === true,
    readonlyCondition: maybeCondition(field.readOnlyWhen),
    displayCondition: maybeCondition(field.visibleWhen),
    summaryField: field.summary,
    hidden: field.hidden,
    defaultValue: field.defaultValue,
  };
  if (field.requiredWhen) props.mandatory = false;
  if (field.validation) {
    props.validationCondition = maybeCondition(field.validation.custom);
    props.validationConditionMessage = field.validation.customMessage;
    props.minimumLength = field.validation.minLength;
    props.minimumLengthMessage = field.validation.minLengthMessage;
    props.maximumLength = field.validation.maxLength;
    props.maximumLengthMessage = field.validation.maxLengthMessage;
    props.minimumValue = field.validation.min;
    props.minimumValueMessage = field.validation.minMessage;
    props.maximumValue = field.validation.max;
    props.maximumValueMessage = field.validation.maxMessage;
    props.minimumChoices = field.validation.minSelected;
    props.minimumChoicesMessage = field.validation.minSelectedMessage;
    props.maximumChoices = field.validation.maxSelected;
    props.maximumChoicesMessage = field.validation.maxSelectedMessage;
    props.fileType = field.validation.accept;
    props.fileTypeMessage = field.validation.fileTypeMessage;
    props.maximumNumberOfFiles = field.validation.maxFiles;
    props.maximumNumberOfFilesMessage = field.validation.maxFilesMessage;
    props.maximumFileSize = field.validation.maxFileSizeMb !== undefined ? field.validation.maxFileSizeMb * 1024 : undefined;
    props.maximumFileSizeMessage = field.validation.maxFileSizeMessage;
    if (field.validation.pattern) {
      const flags = (field.validation.patternFlags ?? "").replace(/[gy]/g, "");
      props.validationMask = `/${field.validation.pattern}/${flags}`;
      props.validationMaskMessage = field.validation.patternMessage;
    }
  }
  if (field.layout?.labelPosition) {
    props.labelPosition =
      field.layout.labelPosition === "hidden"
        ? "hideLabel"
        : field.layout.labelPosition === "inline"
          ? "alignLeft"
          : "alignAbove";
  }
  if (field.layout?.width) props.width = field.layout.width;
  if (field.layout?.displayStyle) props.displayStyle = field.layout.displayStyle;
  if (field.placeholder) props.inputMaskPlaceholder = field.placeholder;

  let type = NEUTRAL_TO_ACHIEVE[field.type] ?? "text";
  if (field.type === "radio" || field.type === "select" || field.type === "checkboxes") {
    props.listOfValues = choicesToAchieve(field.options);
    props.allowOther = field.allowOther === true;
    if (field.type === "select") {
      props.selectLabel = field.selectLabel;
      props.allowMultiple = field.multiple === true;
    }
  } else if (field.type === "checkbox") {
    const ticked = (field.extensions?.goss as Record<string, unknown> | undefined)?.tickedValue;
    props.label = field.label;
    props.listOfValues = [{ label: field.label || "Yes", value: ticked === undefined ? "true" : String(ticked) }];
  } else if (field.type === "map") {
    type = field.multiple ? "mapMultiple" : "mapSingle";
    const map = field.extensions?.achieve as Record<string, unknown> | undefined;
    if (map) Object.assign(props, map);
  } else if (field.type === "html" || field.type === "static" || field.type === "heading") {
    props.content = field.content ?? field.label;
    props.showInSummary = field.summary;
  } else if (field.type === "divider") {
    type = "line";
    props.label = "";
  } else if (field.type === "button") {
    type = "button";
    props.buttonText = field.label;
  } else if (field.type === "hidden") {
    props.hidden = true;
  } else if (field.type === "calculated") {
    props.readOnly = true;
  } else if (field.type === "file") {
    type = "upload";
  }

  if (field.type === "group" || field.type === "repeater") {
    let formId = `AF-Form-export-${toNeutralIdentifier(parentKey ? `${parentKey}_${field.key}` : field.key, "subform")}`;
    let suffix = 2;
    while (usedFormIds.has(formId)) {
      formId = `${formId}_${suffix}`;
      suffix += 1;
    }
    usedFormIds.add(formId);
    const childFields = (field.children ?? []).map((child) => neutralFieldToAchieve(child, tree, `${parentKey}_${field.key}`, usedFormIds));
    const subform: AchieveForm = {
      formName: field.label || field.key,
      formDescription: "",
      props: { id: formId, isSubform: true } as AchieveForm["props"],
      sections: [{ name: field.label || field.key, props: {}, fields: childFields }],
    };
    tree.subforms[formId] = subform;
    type = "subform";
    props.formId = formId;
    props.formName = subform.formName;
    props.repeatable = field.type === "repeater";
    if (field.minItems !== undefined) props.minimumRepeats = field.minItems;
    if (field.maxItems !== undefined) props.maximumRepeats = field.maxItems;
    props.minimumRepeatsMessage = field.minItemsMessage;
    props.maximumRepeatsMessage = field.maxItemsMessage;
    props.buttonText = field.addLabel ?? (field.type === "repeater" ? "Add" : undefined);
    props.listOfValues = undefined;
  }

  return { type, props } as AchieveField;
}

/** Convert a neutral form back into an AchieveForms definition tree. */
export function exportNeutralToAchieveTree(form: NeutralForm): FormTree {
  const safeFormId = toNeutralIdentifier(form.id || form.name, "form");
  const root: AchieveForm = {
    formName: form.title ?? form.name,
    formDescription: form.description ?? "",
    props: {
      id: `AF-Form-${safeFormId}`,
      submission: form.submission
        ? {
            message: form.submission.message,
            continue: form.submission.continueLabel,
            redirect: form.submission.redirectUrl,
            api: form.submission.api,
          }
        : undefined,
    } as AchieveForm["props"],
    sections: [],
  };
  const tree: FormTree = { root, subforms: {} };
  const usedFormIds = new Set<string>();
  root.sections = form.sections.map((section) => {
    const achieveSection: AchieveSection = {
      name: section.title || section.id,
      props: {
        displayCondition: maybeCondition(section.visibleWhen),
        validation: maybeCondition(section.validation),
        validationMessage: section.validationMessage,
      },
      fields: section.fields.map((field) => neutralFieldToAchieve(field, tree, safeFormId, usedFormIds)),
    };
    return achieveSection;
  });
  return tree;
}

/* -------------------------------------------------------------------------- */
/* Neutral → Power Pages package                                              */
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

function schemaTypeForField(field: NeutralField): { type: string; options?: NeutralChoice[] } {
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

function buildEntitySchema(fields: NeutralField[], entityName: string): Record<string, unknown> {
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
  field: NeutralField,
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

function exportPowerPagesBasicForm(form: NeutralForm, issues: ConversionIssue[], schema: PowerPagesExportSchema): Record<string, string> {
  const section = form.sections[0];
  const entityName = `crownforms_${toNeutralIdentifier(form.id || form.name, "service")}`;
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

function resolveNextStep(stage: NeutralStage | undefined, stepIds: Map<string, string>, stages: NeutralStage[]): string | undefined {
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

function exportPowerPagesAdvancedForm(form: NeutralForm, issues: ConversionIssue[], schema: PowerPagesExportSchema): Record<string, string> {
  const files: Record<string, string> = {};
  const flow = form.flow!;
  const slug = fileSlug(form.name || form.id, "form");
  const webFormId = deterministicGuid(`${form.id}:advancedform`);
  const entityName = `crownforms_${toNeutralIdentifier(form.id || form.name, "service")}`;
  const stepStages = flow.stages.filter((stage) => {
    if (stage.type === "confirmation") return false;
    if (stage.type === "action" && !stage.actions?.some((action) => action.type === "redirect")) {
      issues.push({ severity: "warning", code: "powerpages-export-action-skipped", message: `Action-only stage "${stage.title}" has no Power Pages step representation and was skipped; its next stage is linked directly.` });
      return false;
    }
    return true;
  });
  const stepIds = new Map(stepStages.map((stage) => [stage.id, deterministicGuid(`${form.id}:step:${stage.id}`)]));
  const usedSectionFields = new Map<string, NeutralField[]>();
  const stageFolder = (stage: NeutralStage, index: number): string => {
    const name = `${String(index + 1).padStart(2, "0")}---${toNeutralIdentifier(stage.id, "step")}`;
    return `advanced-forms/${slug}/advanced-form-steps/${name}`;
  };
  for (const [index, stage] of stepStages.entries()) {
    const stepId = stepIds.get(stage.id)!;
    const folder = stageFolder(stage, index);
    const baseName = `${toNeutralIdentifier(stage.title, "step")}`;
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
      step.adx_tabname = toNeutralIdentifier(`tab_${index + 1}`, `tab_${index + 1}`);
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
  const allFields = new Map<string, NeutralField>();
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

/** Export a neutral form/service as an unpacked Power Pages ALM package (YAML + optional entity schema). */
export function exportNeutralToPowerPages(form: NeutralForm, options: PowerPagesExportOptions = {}): PowerPagesExportResult {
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
export function exportNeutralToPowerPagesZip(form: NeutralForm, options: PowerPagesExportOptions = {}): Uint8Array {
  const { files } = exportNeutralToPowerPages(form, options);
  const entries: Record<string, Uint8Array> = {};
  for (const [path, content] of Object.entries(files)) entries[fileSlug(form.name || form.id, "power-pages") + "/" + path] = strToU8(content);
  return zipSync(entries);
}

/** Collect neutral field keys for callers that need a flat list. */
export function neutralFieldList(form: NeutralForm): NeutralField[] {
  const fields: NeutralField[] = [];
  for (const section of form.sections) {
    walkNeutralFields(section.fields, (field) => {
      fields.push(field);
    });
  }
  return fields;
}

export type { NeutralSection };
