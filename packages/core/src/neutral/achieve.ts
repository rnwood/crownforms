import type {
  AchieveChoice,
  AchieveField,
  AchieveFieldProps,
  AchieveForm,
  AchieveSection,
  FormTree,
} from "../types";
import type {
  ConversionIssue,
  NeutralAction,
  NeutralChoice,
  NeutralField,
  NeutralFieldType,
  NeutralFlow,
  NeutralForm,
  NeutralSection,
  NeutralStage,
  NeutralValidation,
} from "./types";
import {
  NEUTRAL_FORMAT,
  NEUTRAL_VERSION,
  toNeutralIdentifier,
  uniqueNeutralIdentifier,
} from "./types";
import { translateAchieveExpression } from "./achieve-expression";

function booleanProp(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(lower)) return true;
    if (["false", "0", "no", "off", ""].includes(lower)) return false;
  }
  return fallback;
}

function textProp(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim() !== "") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

function numberProp(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

interface ConvertContext {
  tree: FormTree;
  usedKeys: Set<string>;
  issues: ConversionIssue[];
  path: string[];
}

function issue(ctx: ConvertContext, severity: ConversionIssue["severity"], code: string, message: string, path?: string): void {
  ctx.issues.push({ severity, code, message, path: path ?? ctx.path.join(".") });
}

function condition(
  source: unknown,
  ctx: ConvertContext,
  localKeys: Map<string, string>,
  path: string,
): string | undefined {
  if (typeof source !== "string" || source.trim() === "") return undefined;
  const translated = translateAchieveExpressionWithKeys(source, localKeys, path);
  if (translated.issues.length) ctx.issues.push(...translated.issues);
  return translated.expression;
}

/**
 * AchieveForms tokens are `{dataName}`; nested references use `/` or `:`.
 * Local keys are resolved through the model's assigned neutral keys first.
 */
function translateAchieveExpressionWithKeys(source: string, localKeys: Map<string, string>, path?: string) {
  // Rewrite exact tokens before translating so renamed keys stay resolvable.
  const rewritten = source.replace(/\{([^{}]+)\}/g, (match, raw: string) => {
    const trimmed = raw.trim();
    if (localKeys.has(trimmed)) return `{${localKeys.get(trimmed)}}`;
    return match;
  });
  return translateAchieveExpression(rewritten, path);
}

function fieldRawName(field: AchieveField, index: number): string {
  const props = field.props ?? {};
  return textProp(props.dataName) ?? textProp(field.id) ?? textProp(props.label) ?? `${field.type || "field"}_${index + 1}`;
}

function assignModelKeys(model: AchieveForm, ctx: ConvertContext): Map<string, string> {
  const keys = new Map<string, string>();
  model.sections?.forEach((section) => {
    section.fields?.forEach((field, index) => {
      const raw = fieldRawName(field, index);
      if (!keys.has(raw)) {
        keys.set(raw, uniqueNeutralIdentifier(raw, ctx.usedKeys, `${field.type || "field"}_field`));
      }
    });
  });
  return keys;
}

function translateChoices(choices: AchieveChoice[] | null | undefined): NeutralChoice[] {
  if (!Array.isArray(choices)) return [];
  const output: NeutralChoice[] = [];
  for (const choice of choices) {
    if (!choice || typeof choice !== "object") continue;
    const value = choice.value === null || choice.value === undefined ? "" : String(choice.value);
    const label = String(choice.label ?? choice.text ?? choice.value ?? "").trim();
    output.push({ value, label: label || value });
  }
  return output;
}

const FIELD_TYPE_MAP: Record<string, NeutralFieldType> = {
  text: "text",
  textarea: "textarea",
  password: "text",
  richText: "richText",
  html: "html",
  staticText: "static",
  radio: "radio",
  checkbox: "checkboxes",
  select: "select",
  date: "date",
  datetime: "datetime",
  time: "time",
  number: "number",
  range: "number",
  upload: "file",
  subform: "group",
  autoLookup: "lookup",
  button: "button",
  line: "divider",
  spacer: "divider",
  hidden: "hidden",
  mapSingle: "map",
  mapMultiple: "map",
};

function extractPattern(mask: unknown, customRegex: unknown): { pattern?: string; flags?: string } {
  const initial = typeof customRegex === "string" && customRegex.trim() !== "" ? customRegex : mask;
  if (typeof initial !== "string") return {};
  const raw = initial.trim();
  if (raw === "") return {};
  const literal = /^\/([\s\S]*)\/([a-z]*)$/i.exec(raw);
  if (literal) {
    return { pattern: literal[1], flags: literal[2]!.replace(/[gy]/g, "") };
  }
  return { pattern: raw };
}

function buildValidation(props: AchieveFieldProps): NeutralValidation | undefined {
  const validation: NeutralValidation = {};
  const pattern = extractPattern(props.validationMask, props._custom_regex_);
  if (pattern.pattern) {
    validation.pattern = pattern.pattern;
    if (pattern.flags) validation.patternFlags = pattern.flags;
    if (typeof props.validationMaskMessage === "string") validation.patternMessage = props.validationMaskMessage;
  }
  const minLength = numberProp(props.minimumLength);
  const maxLength = numberProp(props.maximumLength);
  if (minLength !== undefined) {
    validation.minLength = minLength;
    if (typeof props.minimumLengthMessage === "string") validation.minLengthMessage = props.minimumLengthMessage;
  }
  if (maxLength !== undefined) {
    validation.maxLength = maxLength;
    if (typeof props.maximumLengthMessage === "string") validation.maxLengthMessage = props.maximumLengthMessage;
  }
  const min = props.minimumValue;
  const max = props.maximumValue;
  if (typeof min === "string" && min.trim() !== "") {
    validation.min = min;
    if (typeof props.minimumValueMessage === "string") validation.minMessage = props.minimumValueMessage;
  } else if (typeof min === "number") {
    validation.min = min;
    if (typeof props.minimumValueMessage === "string") validation.minMessage = props.minimumValueMessage;
  }
  if (typeof max === "string" && max.trim() !== "") {
    validation.max = max;
    if (typeof props.maximumValueMessage === "string") validation.maxMessage = props.maximumValueMessage;
  } else if (typeof max === "number") {
    validation.max = max;
    if (typeof props.maximumValueMessage === "string") validation.maxMessage = props.maximumValueMessage;
  }
  const minSelected = numberProp(props.minimumChoices);
  const maxSelected = numberProp(props.maximumChoices);
  if (minSelected !== undefined) {
    validation.minSelected = minSelected;
    if (typeof props.minimumChoicesMessage === "string") validation.minSelectedMessage = props.minimumChoicesMessage;
  }
  if (maxSelected !== undefined) {
    validation.maxSelected = maxSelected;
    if (typeof props.maximumChoicesMessage === "string") validation.maxSelectedMessage = props.maximumChoicesMessage;
  }
  if (Array.isArray(props.fileType)) {
    const accept = props.fileType
      .flatMap((entry) => String(entry).split(","))
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (accept.length) validation.accept = accept;
    if (typeof props.fileTypeMessage === "string") validation.fileTypeMessage = props.fileTypeMessage;
  }
  const maxFiles = numberProp(props.maximumNumberOfFiles);
  if (maxFiles !== undefined) {
    validation.maxFiles = maxFiles;
    if (typeof props.maximumNumberOfFilesMessage === "string") validation.maxFilesMessage = props.maximumNumberOfFilesMessage;
  }
  const maxFileSizeKb = numberProp(props.maximumFileSize);
  if (maxFileSizeKb !== undefined) {
    validation.maxFileSizeMb = maxFileSizeKb / 1024;
    if (typeof props.maximumFileSizeMessage === "string") validation.maxFileSizeMessage = props.maximumFileSizeMessage;
  }
  return Object.keys(validation).length ? validation : undefined;
}

function convertField(
  field: AchieveField,
  index: number,
  ctx: ConvertContext,
  localKeys: Map<string, string>,
  stack: string[],
): NeutralField {
  const props = field.props ?? {};
  const rawName = fieldRawName(field, index);
  const key = localKeys.get(rawName) ?? uniqueNeutralIdentifier(rawName, ctx.usedKeys);
  const lookupSource = textProp(props.lookup) ?? (props.listSource === "lookup" ? "lookup" : undefined);
  const path = [...ctx.path, key];
  let type: NeutralFieldType = FIELD_TYPE_MAP[field.type] ?? "unknown";
  if (type === "unknown") {
    issue(ctx, "warning", "achieve-field-type-unsupported", `Unsupported AchieveForms field type "${field.type}" converted as an unknown field.`, path.join("."));
  }

  const neutral: NeutralField = {
    key,
    type,
    label: textProp(props.label) ?? textProp(props.dataName) ?? "",
  };
  if (props.hidden !== undefined && booleanProp(props.hidden)) neutral.hidden = true;
  if (props.readOnly !== undefined && booleanProp(props.readOnly)) neutral.readOnly = true;
  if (typeof props.helpText === "string" && props.helpText.trim() !== "") neutral.hint = props.helpText;
  if (typeof props.inputMaskPlaceholder === "string" && props.inputMaskPlaceholder.trim() !== "") neutral.placeholder = props.inputMaskPlaceholder;
  if (booleanProp(props.summaryField) || booleanProp(props.showInSummary)) neutral.summary = true;

  const visibleWhen = condition(props.displayCondition, ctx, localKeys, `${path.join(".")}.displayCondition`);
  if (visibleWhen) neutral.visibleWhen = visibleWhen;
  const requiredWhen = condition(props.mandatoryCondition, ctx, localKeys, `${path.join(".")}.mandatoryCondition`);
  if (requiredWhen) neutral.requiredWhen = requiredWhen;
  const readOnlyWhen = condition(props.readonlyCondition, ctx, localKeys, `${path.join(".")}.readonlyCondition`);
  if (readOnlyWhen) neutral.readOnlyWhen = readOnlyWhen;
  if (props.mandatory !== undefined && booleanProp(props.mandatory)) neutral.required = true;
  if (requiredWhen) neutral.requiredWhen = requiredWhen;
  if (typeof props.mandatoryMessage === "string" && props.mandatoryMessage.trim() !== "") neutral.requiredMessage = props.mandatoryMessage;

  const validation = buildValidation(props);
  const validationCustom = condition(props.validationCondition, ctx, localKeys, `${path.join(".")}.validationCondition`);
  if (validationCustom) {
    neutral.validation = { ...(validation ?? {}), custom: validationCustom };
    if (typeof props.validationConditionMessage === "string") neutral.validation.customMessage = props.validationConditionMessage;
  } else if (validation) {
    neutral.validation = validation;
  }

  const defaultText = props.defaultValue;
  if (defaultText !== undefined && defaultText !== null && defaultText !== "") neutral.defaultValue = defaultText;
  else if (props.defaultValue === false && (field.type === "checkbox" || field.type === "switch")) neutral.defaultValue = false;

  const layout: NonNullable<NeutralField["layout"]> = {};
  if (typeof props.width === "string" && props.width.trim() !== "") layout.width = props.width;
  if (typeof props.labelPosition === "string") {
    if (props.labelPosition === "hideLabel") layout.labelPosition = "hidden";
    else if (props.labelPosition === "alignLeft" || props.labelPosition === "alignRight") layout.labelPosition = "inline";
    else if (props.labelPosition === "alignAbove") layout.labelPosition = "above";
  }
  if (typeof props.displayStyle === "string" && props.displayStyle.trim() !== "") layout.displayStyle = props.displayStyle;
  if (Object.keys(layout).length) neutral.layout = layout;

  switch (field.type) {
    case "html":
      neutral.type = "html";
      neutral.content = typeof props.content === "string" ? props.content : "";
      break;
    case "staticText":
      neutral.type = "static";
      neutral.content = typeof props.content === "string" ? props.content : textProp(props.label) ?? "";
      break;
    case "line":
    case "spacer":
      neutral.type = "divider";
      neutral.label = "";
      if (field.type === "spacer") {
        const height = numberProp(props.height);
        neutral.extensions = { achieve: { type: "spacer", ...(height !== undefined ? { height } : {}) } };
      }
      break;
    case "password":
      neutral.type = "text";
      neutral.extensions = { achieve: { type: "password" } };
      break;
    case "hidden":
      neutral.type = "hidden";
      neutral.hidden = true;
      break;
    case "range": {
      neutral.type = "number";
      const min = numberProp(props.minimum);
      const max = numberProp(props.maximum);
      const rangeMessage = textProp(props.rangeMessage);
      const existing = neutral.validation ?? {};
      if (min !== undefined) existing.min = min;
      if (max !== undefined) existing.max = max;
      if (rangeMessage) {
        if (min !== undefined) existing.minMessage = rangeMessage;
        if (max !== undefined) existing.maxMessage = rangeMessage;
      }
      if (Object.keys(existing).length) neutral.validation = existing;
      neutral.extensions = {
        achieve: {
          type: "range",
          ...(props.stepValue !== undefined ? { stepValue: props.stepValue } : {}),
          ...(numberProp(props.decimalPlaces) !== undefined ? { decimalPlaces: numberProp(props.decimalPlaces) } : {}),
        },
      };
      break;
    }
    case "button":
      neutral.type = "button";
      neutral.label = textProp(props.buttonText) ?? textProp(props.label) ?? "Continue";
      break;
    case "richText":
      neutral.type = "richText";
      break;
    case "autoLookup":
      neutral.type = "lookup";
      neutral.hint = textProp(props.helpText) ?? textProp(props.noResultsMessage);
      break;
    case "mapSingle":
    case "mapMultiple":
      neutral.type = "map";
      if (field.type === "mapMultiple") neutral.multiple = true;
      break;
    case "upload":
      neutral.type = "file";
      break;
    case "radio":
    case "select":
    case "checkbox": {
      const choices = translateChoices(props.listOfValues);
      if (field.type === "checkbox") {
        if (Array.isArray(props.listOfValues) && props.listOfValues.length === 1) {
          neutral.type = "checkbox";
          neutral.defaultValue = props.defaultValue === undefined || props.defaultValue === null ? false : props.defaultValue;
          neutral.extensions = { achieve: { type: "checkbox", tickedValue: choices[0]?.value ?? "true" } };
        } else {
          neutral.type = "checkboxes";
          neutral.options = choices;
        }
      } else if (field.type === "radio") {
        neutral.type = "radio";
        neutral.options = choices;
      } else {
        neutral.type = "select";
        neutral.options = choices;
        if (typeof props.selectLabel === "string") neutral.selectLabel = props.selectLabel;
        if (booleanProp(props.allowMultiple)) neutral.multiple = true;
      }
      if (booleanProp(props.allowOther)) neutral.allowOther = true;
      if (neutral.type !== "checkbox" && choices.length === 0) {
        const hasLookup = typeof props.lookup === "string" && props.lookup.trim() !== "";
        issue(
          ctx,
          "warning",
          hasLookup ? "achieve-dynamic-choices" : "achieve-empty-choices",
          hasLookup
            ? `Choices for "${neutral.label || key}" come from an AchieveForms lookup (${props.lookup}); options must be supplied by a neutral data source.`
            : `Choices for "${neutral.label || key}" are missing or malformed.`,
          path.join("."),
        );
        neutral.extensions = {
          ...(neutral.extensions ?? {}),
          achieve: { ...(neutral.extensions?.achieve as Record<string, unknown> | undefined), lookup: props.lookup, listSource: props.listSource },
        };
      }
      break;
    }
    case "subform": {
      const formId = textProp(props.formId) ?? textProp(props.form);
      const repeatable = booleanProp(props.repeatable);
      neutral.type = repeatable ? "repeater" : "group";
      if (repeatable) {
        neutral.addLabel = textProp(props.buttonText) ?? "Add";
        neutral.removeLabel = "Remove";
        const minItems = numberProp(props.minimumRepeats);
        const maxItems = numberProp(props.maximumRepeats);
        if (minItems !== undefined) {
          neutral.minItems = minItems;
          if (typeof props.minimumRepeatsMessage === "string") neutral.minItemsMessage = props.minimumRepeatsMessage;
        }
        if (maxItems !== undefined) {
          neutral.maxItems = maxItems;
          if (typeof props.maximumRepeatsMessage === "string") neutral.maxItemsMessage = props.maximumRepeatsMessage;
        }
      }
      neutral.children = [];
      if (!formId) {
        issue(ctx, "warning", "achieve-subform-missing", `Subform field "${key}" has no form reference.`, path.join("."));
      } else if (stack.includes(formId)) {
        issue(ctx, "error", "achieve-subform-cycle", `Subform ${formId} forms a cycle and was not expanded.`, path.join("."));
      } else {
        const subform = ctx.tree.subforms?.[formId];
        if (!subform) {
          issue(ctx, "error", "achieve-subform-missing", `Subform ${formId} referenced by "${key}" is not present in the definition tree.`, path.join("."));
        } else {
          const childLocalKeys = assignModelKeys(subform, ctx);
          const children: NeutralField[] = [];
          let childIndex = 0;
          for (const section of subform.sections ?? []) {
            for (const child of section.fields ?? []) {
              children.push(convertField(child, childIndex++, ctx, childLocalKeys, [...stack, formId]));
            }
          }
          neutral.children = children;
          // Preserve the original section titles when a subform has more than one.
          if ((subform.sections ?? []).length > 1) {
            neutral.extensions = {
              ...(neutral.extensions ?? {}),
              achieve: {
                ...(neutral.extensions?.achieve as Record<string, unknown> | undefined),
                formId,
                formName: textProp(props.formName) ?? subform.formName,
                sections: (subform.sections ?? []).map((section) => section.name),
              },
            };
          }
        }
      }
      break;
    }
    default:
      break;
  }

  if (!neutral.extensions && (field.type === "button" || field.type === "autoLookup" || field.type === "mapSingle" || field.type === "mapMultiple" || field.type === "upload")) {
    const achieve: Record<string, unknown> = { type: field.type };
    if (field.type === "button") {
      achieve.action = props.action;
      achieve.lookup = props.lookup;
    }
    if (field.type === "autoLookup") {
      achieve.lookup = props.lookup;
      achieve.lookupCondition = props.lookupCondition;
    }
    if (field.type === "mapSingle" || field.type === "mapMultiple") {
      achieve.initialViewCentre = props.initialViewCentre;
      achieve.initialZoom = props.initialZoom;
      achieve.mapTileService = props.mapTileService;
    }
    neutral.extensions = { achieve };
  }
  if (lookupSource && ["radio", "select", "checkboxes", "checkbox", "lookup"].includes(neutral.type)) {
    neutral.lookup = {
      source: lookupSource,
      parameters: {
        listSource: props.listSource ?? undefined,
        lookupCondition: props.lookupCondition ?? undefined,
        lookupButton: props.lookupButton ?? undefined,
      },
    };
  }
  neutral.extensions = {
    ...(neutral.extensions ?? {}),
    achieve: {
      ...((neutral.extensions?.achieve as Record<string, unknown> | undefined) ?? {}),
      type: field.type,
      sourceName: rawName,
    },
  };
  return neutral;
}

function convertSection(section: AchieveSection, index: number, ctx: ConvertContext, localKeys: Map<string, string>, stack: string[]): NeutralSection {
  const id = toNeutralIdentifier(section.id || section.name || `section_${index + 1}`, `section_${index + 1}`);
  ctx.path = [id];
  const fields: NeutralField[] = [];
  (section.fields ?? []).forEach((field, fieldIndex) => {
    fields.push(convertField(field, fieldIndex, ctx, localKeys, stack));
  });
  const neutral: NeutralSection = {
    id,
    title: textProp(section.name) ?? `Section ${index + 1}`,
    fields,
  };
  const props = section.props ?? {};
  const visibleWhen = condition(props.displayCondition, ctx, localKeys, `${id}.displayCondition`);
  if (visibleWhen) neutral.visibleWhen = visibleWhen;
  const validation = condition(props.validation, ctx, localKeys, `${id}.validation`);
  if (validation) neutral.validation = validation;
  if (typeof props.validationMessage === "string" && props.validationMessage.trim() !== "") neutral.validationMessage = props.validationMessage;
  return neutral;
}

/** Convert one AchieveForms tree (root + referenced subforms) to the neutral CrownForms model. */
export function achieveTreeToNeutral(tree: FormTree): { form: NeutralForm; issues: ConversionIssue[] } {
  const ctx: ConvertContext = { tree, usedKeys: new Set(), issues: [], path: [] };
  const root = tree.root;
  const rootKeys = assignModelKeys(root, ctx);
  const usedSections = new Set<string>();
  const sections: NeutralSection[] = [];
  (root.sections ?? []).forEach((section, index) => {
    let id = toNeutralIdentifier(section.id || section.name || `section_${index + 1}`, `section_${index + 1}`);
    let suffix = 2;
    const base = id;
    while (usedSections.has(id)) {
      id = `${base}_${suffix}`;
      suffix += 1;
    }
    usedSections.add(id);
    sections.push(convertSection(section, index, ctx, rootKeys, []));
  });

  const form: NeutralForm = {
    format: NEUTRAL_FORMAT,
    version: NEUTRAL_VERSION,
    id: textProp(root.props?.id) ?? toNeutralIdentifier(root.formName, "form"),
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
  if (ctx.issues.length) form.metadata.conversion = ctx.issues;
  return { form, issues: ctx.issues };
}

function collectAchieveAliases(sections: NeutralSection[]): Record<string, string> {
  const aliases: Record<string, string> = {};
  const walk = (fields: NeutralField[], parents: Array<{ raw: string; key: string }>): void => {
    for (const field of fields) {
      const achieve = field.extensions?.achieve as Record<string, unknown> | undefined;
      const raw = typeof achieve?.sourceName === "string" ? achieve.sourceName : field.key;
      for (const parent of parents) {
        const aliasKeys = [
          toNeutralIdentifier(`${parent.raw}/${raw}`),
          toNeutralIdentifier(`${parent.raw}:${raw}`),
          toNeutralIdentifier(`${parent.key}/${raw}`),
          toNeutralIdentifier(`${parent.key}:${raw}`),
          `${parent.key}_${toNeutralIdentifier(raw)}`,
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

function buildAchieveFlow(sections: NeutralSection[], root: FormTree["root"], form: NeutralForm): NeutralFlow {
  const actions: NeutralAction[] = [];
  const submission = root.props?.submission;
  if (submission && typeof submission === "object") {
    if (typeof submission.message === "string" && submission.message.trim() !== "") {
      actions.push({ id: "achieve-message", type: "message", title: "Show confirmation message", config: { message: submission.message } });
    }
    if (typeof submission.api === "string" && submission.api.trim() !== "") {
      actions.push({ id: "achieve-api", type: "integration", title: "Submit via API", config: { api: submission.api } });
    }
    if (typeof submission.redirect === "string" && submission.redirect.trim() !== "") {
      actions.push({ id: "achieve-redirect", type: "redirect", title: "Redirect after submission", config: { url: submission.redirect } });
    }
  }
  if (Array.isArray(root.props?.integrations)) {
    root.props.integrations.forEach((integration, index) => {
      actions.push({
        id: `achieve-integration-${integration.id ?? index + 1}`,
        type: "integration",
        title: integration.id ? `Integration ${integration.id}` : `Integration ${index + 1}`,
        config: integration as Record<string, unknown>,
      });
    });
  }
  if (root.props?.save && typeof root.props.save === "object") {
    actions.push({ id: "achieve-save", type: "save", title: "Save draft / submission data", config: root.props.save as Record<string, unknown> });
  }
  const stages: NeutralStage[] = sections.map((section, index) => ({
    id: `stage-${section.id}`,
    title: section.title,
    type: "form",
    sectionId: section.id,
    next: index < sections.length - 1 ? `stage-${sections[index + 1]!.id}` : "confirmation",
    layout: { x: 80 + index * 280, y: 120 },
    config: { source: "achieveforms", sectionId: section.id },
  }));
  stages.push({
    id: "confirmation",
    title: "Confirmation",
    type: "confirmation",
    next: null,
    actions,
    layout: { x: 80 + stages.length * 280, y: 120 },
  });
  return {
    id: `${form.id}-flow`,
    name: `${form.title ?? form.name} flow`,
    start: stages[0]!.id,
    stages,
    metadata: { sourceVendor: "achieveforms" },
  };
}
