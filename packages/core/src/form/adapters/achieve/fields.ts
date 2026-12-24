import type { AchieveChoice, AchieveField, AchieveFieldProps, AchieveSection } from "../../../achieve/types";
import type { FormChoice, FormField, FormFieldType, FormSection, FormValidation } from "../../model/types";
import { parseMapCoordinates, toFieldIdentifier, uniqueFieldIdentifier } from "../../model/types";
import {
  assignModelKeys,
  booleanProp,
  condition,
  fieldRawName,
  issue,
  numberProp,
  recordAchieveTokenPaths,
  textProp,
  translateAchieveExpressionWithKeys,
  type ConvertContext,
} from "./helpers";
import { buildValidation } from "./validation";

const DEFAULT_EXPRESSION_FUNCTION_RE =
  /^\s*(?:if|count|dayname|startswith|endswith|trim|upperstr|lowerstr|replaceall|replace|concat|sum|round|floor|ceil|abs|min|max|length|dateformat|datediff|substr|substring|today|now)\s*\(/i;

function looksLikeAchieveDefaultExpression(source: string): boolean {
  return source.includes("{") || DEFAULT_EXPRESSION_FUNCTION_RE.test(source);
}

function isCrownExpressionProp(props: AchieveFieldProps, key: string): boolean {
  return Array.isArray(props.crownExpressionProps) && props.crownExpressionProps.includes(key);
}

function cloneJsonValue<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

export function translateChoices(choices: AchieveChoice[] | null | undefined): FormChoice[] {
  if (!Array.isArray(choices)) return [];
  const output: FormChoice[] = [];
  for (const choice of choices) {
    if (!choice || typeof choice !== "object") continue;
    const value = choice.value === null || choice.value === undefined ? "" : String(choice.value);
    const label = String(choice.label ?? choice.text ?? choice.value ?? "").trim();
    const rawDisabled = (choice as { disabled?: unknown }).disabled;
    const disabled = rawDisabled === true || rawDisabled === "true" || rawDisabled === 1;
    output.push({ value, label: label || value, ...(disabled ? { disabled: true } : {}) });
  }
  return output;
}

const FIELD_TYPE_MAP: Record<string, FormFieldType> = {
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

export function convertField(
  field: AchieveField,
  index: number,
  ctx: ConvertContext,
  localKeys: Map<string, string>,
  stack: string[],
  rawParents: string[] = [],
): FormField {
  const props = field.props ?? {};
  const rawName = fieldRawName(field, index);
  const key = localKeys.get(rawName) ?? uniqueFieldIdentifier(rawName, ctx.usedKeys);
  const sourcePath = [...rawParents, rawName].join("/");
  const lookupSource = textProp(props.lookup) ?? (props.listSource === "lookup" ? "lookup" : undefined);
  const path = [...ctx.path, key];
  if (typeof props.action === "string" && props.action.trim() !== "") {
    ctx.pendingScripts.push({
      source: props.action,
      fieldKey: key,
      scriptName: rawName,
      path: `${path.join(".")}.action`,
      localKeys: new Map(localKeys),
    });
  }
  let type: FormFieldType = FIELD_TYPE_MAP[field.type] ?? "unknown";
  if (type === "unknown") {
    issue(ctx, "warning", "achieve-field-type-unsupported", `Unsupported Service Designer field type "${field.type}" converted as an unknown field.`, path.join("."));
  }

  const converted: FormField = {
    key,
    type,
    label: textProp(props.label) ?? textProp(props.dataName) ?? "",
  };
  if (props.hidden !== undefined && booleanProp(props.hidden)) converted.hidden = true;
  if (props.readOnly !== undefined && booleanProp(props.readOnly)) converted.readOnly = true;
  if (typeof props.helpText === "string" && props.helpText.trim() !== "") converted.hint = props.helpText;
  if (typeof props.inputMaskPlaceholder === "string" && props.inputMaskPlaceholder.trim() !== "") converted.placeholder = props.inputMaskPlaceholder;
  if (isCrownExpressionProp(props, "summaryField")) {
    const summaryExpression = condition(props.summaryField, ctx, localKeys, `${path.join(".")}.summaryField`);
    if (summaryExpression) converted.summaryExpression = summaryExpression;
    if (booleanProp(props.showInSummary)) converted.summary = true;
  } else if (booleanProp(props.summaryField) || booleanProp(props.showInSummary)) {
    converted.summary = true;
  }

  const visibleWhen = condition(props.displayCondition, ctx, localKeys, `${path.join(".")}.displayCondition`);
  if (visibleWhen) converted.visibleWhen = visibleWhen;
  const requiredWhen = condition(props.mandatoryCondition, ctx, localKeys, `${path.join(".")}.mandatoryCondition`);
  if (requiredWhen) converted.requiredWhen = requiredWhen;
  const readOnlyWhen = condition(props.readonlyCondition, ctx, localKeys, `${path.join(".")}.readonlyCondition`);
  if (readOnlyWhen) converted.readOnlyWhen = readOnlyWhen;
  if (props.mandatory !== undefined && booleanProp(props.mandatory)) converted.required = true;
  if (requiredWhen) converted.requiredWhen = requiredWhen;
  if (typeof props.mandatoryMessage === "string" && props.mandatoryMessage.trim() !== "") converted.requiredMessage = props.mandatoryMessage;

  const validation = buildValidation(props);
  if (validation?.minExpression !== undefined) {
    const source = validation.minExpression;
    const translated = condition(source, ctx, localKeys, `${path.join(".")}.minimumValue`);
    if (translated !== undefined) validation.minExpression = translated;
    else delete validation.minExpression;
  }
  if (validation?.maxExpression !== undefined) {
    const source = validation.maxExpression;
    const translated = condition(source, ctx, localKeys, `${path.join(".")}.maximumValue`);
    if (translated !== undefined) validation.maxExpression = translated;
    else delete validation.maxExpression;
  }
  const validationCustom = condition(props.validationCondition, ctx, localKeys, `${path.join(".")}.validationCondition`);
  if (validationCustom) {
    converted.validation = { ...(validation ?? {}), custom: validationCustom };
    if (typeof props.validationConditionMessage === "string") converted.validation.customMessage = props.validationConditionMessage;
  } else if (validation) {
    converted.validation = validation;
  }

  const defaultType = (textProp(props.defaultType) ?? "").trim().toLowerCase();
  const explicitDefaultMode: "static" | "expression" | "legacy" = Array.isArray(props.crownExpressionProps)
    ? props.crownExpressionProps.includes("defaultValue")
      ? "expression"
      : "static"
    : "legacy";
  const rawDefaultValue = props.defaultValue;
  const rawDefaultValueText =
    typeof props.defaultValueText === "string" && props.defaultValueText.trim() !== "" ? props.defaultValueText : undefined;
  let expressionDefault: string | undefined;
  let literalDefault: unknown;
  let hasLiteralDefault = false;

  const expressionFromSource = (source: string): void => {
    recordAchieveTokenPaths(ctx, source);
    const translated = translateAchieveExpressionWithKeys(source, localKeys, path.join("."), { knownTokenPaths: ctx.knownTokenPaths });
    if (translated.expression && translated.issues.length === 0) {
      expressionDefault = translated.expression;
    } else {
      if (translated.issues.length > 0) {
        issue(
          ctx,
          "warning",
          "achieve-default-expression",
          `Default value expression "${source}" could not be translated and was kept as literal text: ${translated.issues[0]!.message}`,
          `${path.join(".")}.defaultValue`,
        );
      }
      literalDefault = source;
      hasLiteralDefault = true;
    }
  };

  if (defaultType === "today") {
    expressionDefault = "today()";
  } else if (explicitDefaultMode === "static" || (explicitDefaultMode === "legacy" && defaultType === "specific")) {
    if (rawDefaultValue !== undefined && rawDefaultValue !== null) {
      literalDefault = cloneJsonValue(rawDefaultValue);
      hasLiteralDefault = true;
    }
  } else if (explicitDefaultMode === "expression" || defaultType === "expression") {
    const preferred =
      typeof rawDefaultValueText === "string" && rawDefaultValueText !== ""
        ? rawDefaultValueText
        : typeof rawDefaultValue === "string" && rawDefaultValue !== ""
          ? rawDefaultValue
          : undefined;
    if (preferred !== undefined) expressionFromSource(preferred);
    else if (rawDefaultValue !== undefined && rawDefaultValue !== null) {
      literalDefault = cloneJsonValue(rawDefaultValue);
      hasLiteralDefault = true;
    }
  } else if (defaultType === "text") {
    const preferred =
      rawDefaultValueText ?? (typeof rawDefaultValue === "string" && rawDefaultValue !== "" ? rawDefaultValue : undefined);
    if (preferred !== undefined) {
      if (looksLikeAchieveDefaultExpression(preferred)) expressionFromSource(preferred);
      else {
        literalDefault = preferred;
        hasLiteralDefault = true;
      }
    }
  } else if (typeof rawDefaultValue === "string" && looksLikeAchieveDefaultExpression(rawDefaultValue)) {
    expressionFromSource(rawDefaultValue);
  } else if (rawDefaultValueText && (rawDefaultValue === null || rawDefaultValue === undefined || rawDefaultValue === "")) {
    if (looksLikeAchieveDefaultExpression(rawDefaultValueText)) expressionFromSource(rawDefaultValueText);
    else {
      literalDefault = rawDefaultValueText;
      hasLiteralDefault = true;
    }
  } else if (rawDefaultValue !== undefined && rawDefaultValue !== null && rawDefaultValue !== "") {
    literalDefault = cloneJsonValue(rawDefaultValue);
    hasLiteralDefault = true;
  }

  if (expressionDefault !== undefined) converted.defaultValueExpression = expressionDefault;
  if (hasLiteralDefault) converted.defaultValue = literalDefault;

  const layout: NonNullable<FormField["layout"]> = {};
  if (typeof props.width === "string" && props.width.trim() !== "") layout.width = props.width;
  if (typeof props.labelPosition === "string") {
    if (props.labelPosition === "hideLabel") layout.labelPosition = "hidden";
    else if (props.labelPosition === "alignLeft" || props.labelPosition === "alignRight") layout.labelPosition = "inline";
    else if (props.labelPosition === "alignAbove") layout.labelPosition = "above";
  }
  if (typeof props.displayStyle === "string" && props.displayStyle.trim() !== "") layout.displayStyle = props.displayStyle;
  if (Object.keys(layout).length) converted.layout = layout;
  const prefix = textProp(props.prefix);
  if (prefix !== undefined) converted.prefix = prefix;
  const suffix = textProp(props.suffix);
  if (suffix !== undefined) converted.suffix = suffix;
  const dateFormatHint = textProp(props.dateFormat) ?? textProp(props.dateFormatString);
  const timeFormatHint = textProp(props.timeFormat) ?? textProp(props.timeFormatString);
  if (dateFormatHint) {
    converted.dateFormat = dateFormatHint;
    converted.extensions = {
      ...(converted.extensions ?? {}),
      achieve: { ...(converted.extensions?.achieve as Record<string, unknown> | undefined), dateFormat: dateFormatHint },
    };
  }
  if (timeFormatHint) {
    converted.timeFormat = timeFormatHint;
    converted.extensions = {
      ...(converted.extensions ?? {}),
      achieve: { ...(converted.extensions?.achieve as Record<string, unknown> | undefined), timeFormat: timeFormatHint },
    };
  }

  switch (field.type) {
    case "html":
      converted.type = "html";
      converted.content = typeof props.content === "string" ? props.content : "";
      break;
    case "staticText":
      converted.type = "static";
      converted.content = typeof props.content === "string" ? props.content : textProp(props.label) ?? "";
      break;
    case "line":
    case "spacer":
      converted.type = "divider";
      converted.label = "";
      if (field.type === "spacer") {
        const height = numberProp(props.height);
        converted.extensions = { achieve: { type: "spacer", ...(height !== undefined ? { height } : {}) } };
      }
      break;
    case "password":
      converted.type = "password";
      converted.extensions = { achieve: { type: "password" } };
      break;
    case "hidden":
      converted.type = "hidden";
      converted.hidden = true;
      break;
    case "range": {
      converted.type = "range";
      const min = numberProp(props.minimum);
      const max = numberProp(props.maximum);
      const step = numberProp(props.stepValue);
      const rangeMessage = textProp(props.rangeMessage);
      const existing = converted.validation ?? {};
      if (min !== undefined) existing.min = min;
      if (max !== undefined) existing.max = max;
      if (rangeMessage) {
        if (min !== undefined) existing.minMessage = rangeMessage;
        if (max !== undefined) existing.maxMessage = rangeMessage;
      }
      if (Object.keys(existing).length) converted.validation = existing;
      converted.range = {
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        ...(step !== undefined && step > 0 ? { step } : {}),
        ...(booleanProp(props.showValue) !== undefined ? { showValue: booleanProp(props.showValue) } : {}),
        ...(suffix ? { suffix } : {}),
      };
      converted.extensions = {
        achieve: {
          type: "range",
          ...(props.stepValue !== undefined ? { stepValue: props.stepValue } : {}),
          ...(numberProp(props.decimalPlaces) !== undefined ? { decimalPlaces: numberProp(props.decimalPlaces) } : {}),
        },
      };
      break;
    }
    case "button":
      converted.type = "button";
      converted.label = textProp(props.buttonText) ?? textProp(props.label) ?? "Continue";
      break;
    case "richText":
      converted.type = "richText";
      if (typeof props.richMode === "string" && /html|full|rich/i.test(props.richMode)) {
        converted.richText = { editor: "wysiwyg" };
      }
      break;
    case "autoLookup":
      converted.type = "lookup";
      converted.hint = textProp(props.helpText) ?? textProp(props.noResultsMessage);
      break;
    case "mapSingle":
    case "mapMultiple":
      converted.type = "map";
      if (field.type === "mapMultiple") converted.multiple = true;
      {
        const center = parseMapCoordinates(props.initialViewCentre);
        const zoom = numberProp(props.initialZoom);
        const height = numberProp(props.height);
        converted.map = {
          ...(center ? { center } : {}),
          ...(zoom !== undefined ? { zoom } : {}),
          ...(height !== undefined ? { height } : {}),
          ...(typeof props.mapTileService === "string" && props.mapTileService.trim()
            ? { tileService: props.mapTileService.trim() }
            : {}),
        };
      }
      break;
    case "upload":
      converted.type = "file";
      break;
    case "radio":
    case "select":
    case "checkbox": {
      const choices = translateChoices(props.listOfValues);
      const allowOther = booleanProp(props.allowOther);
      if (field.type === "checkbox") {
        if (Array.isArray(props.listOfValues) && props.listOfValues.length === 1 && !allowOther) {
          converted.type = "checkbox";
          converted.defaultValue = props.defaultValue === undefined || props.defaultValue === null ? false : props.defaultValue;
          converted.extensions = {
            achieve: {
              type: "checkbox",
              tickedValue: choices[0]?.value ?? "true",
              originalChoiceLabel: choices[0]?.label ?? textProp(props.label) ?? "",
            },
          };
        } else {
          converted.type = "checkboxes";
          converted.options = choices;
        }
      } else if (field.type === "radio") {
        converted.type = "radio";
        converted.options = choices;
      } else {
        converted.type = "select";
        converted.options = choices;
        if (typeof props.selectLabel === "string") converted.selectLabel = props.selectLabel;
        if (booleanProp(props.allowMultiple)) converted.multiple = true;
      }
      if (allowOther) converted.allowOther = true;
      const otherLabel = textProp(props.otherLabel) ?? textProp(props.allowOtherLabel);
      if (otherLabel) converted.otherLabel = otherLabel;
      if (converted.type !== "checkbox" && choices.length === 0) {
        const hasLookup = typeof props.lookup === "string" && props.lookup.trim() !== "";
        issue(
          ctx,
          "warning",
          hasLookup ? "achieve-dynamic-choices" : "achieve-empty-choices",
          hasLookup
            ? `Choices for "${converted.label || key}" come from a Service Designer lookup (${props.lookup}); options must be supplied by a converted data source.`
            : `Choices for "${converted.label || key}" are missing or malformed.`,
          path.join("."),
        );
        converted.extensions = {
          ...(converted.extensions ?? {}),
          achieve: { ...(converted.extensions?.achieve as Record<string, unknown> | undefined), lookup: props.lookup, listSource: props.listSource },
        };
      }
      break;
    }
    case "subform": {
      const formId = textProp(props.formId) ?? textProp(props.form);
      const repeatable = booleanProp(props.repeatable);
      converted.type = repeatable ? "repeater" : "group";
      if (repeatable) {
        converted.addLabel = textProp(props.buttonText) ?? "Add";
        converted.removeLabel = "Remove";
        const minItems = numberProp(props.minimumRepeats);
        const maxItems = numberProp(props.maximumRepeats);
        if (minItems !== undefined) {
          converted.minItems = minItems;
          if (typeof props.minimumRepeatsMessage === "string") converted.minItemsMessage = props.minimumRepeatsMessage;
        }
        if (maxItems !== undefined) {
          converted.maxItems = maxItems;
          if (typeof props.maximumRepeatsMessage === "string") converted.maxItemsMessage = props.maximumRepeatsMessage;
        }
      }
      converted.children = [];
      if (formId) {
        converted.extensions = {
          ...(converted.extensions ?? {}),
          achieve: {
            ...(converted.extensions?.achieve as Record<string, unknown> | undefined),
            formId,
            formName: textProp(props.formName),
          },
        };
      }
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
          const children: FormField[] = [];
          let childIndex = 0;
          for (const section of subform.sections ?? []) {
            for (const child of section.fields ?? []) {
              children.push(
                convertField(child, childIndex++, ctx, childLocalKeys, [...stack, formId], [...rawParents, rawName]),
              );
            }
          }
          converted.children = children;
          converted.extensions = {
            ...(converted.extensions ?? {}),
            achieve: {
              ...(converted.extensions?.achieve as Record<string, unknown> | undefined),
              formId,
              formName: textProp(props.formName) ?? subform.formName,
              formDescription: subform.formDescription,
              subformProperties: cloneJsonValue(subform.props ?? {}),
              sections: (subform.sections ?? []).map((section) => section.name),
              subformSections: (subform.sections ?? []).map((section) => ({
                name: section.name,
                id: section.id,
                url: section.url,
                props: cloneJsonValue(section.props ?? {}),
                fieldNames: (section.fields ?? []).map((child, childIndex2) => fieldRawName(child, childIndex2)),
              })),
            },
          };
        }
      }
      break;
    }
    default:
      break;
  }

  if (!converted.extensions && (field.type === "button" || field.type === "autoLookup" || field.type === "mapSingle" || field.type === "mapMultiple" || field.type === "upload")) {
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
    converted.extensions = { achieve };
  }
  if (lookupSource && ["radio", "select", "checkboxes", "checkbox", "lookup"].includes(converted.type)) {
    const parameters: Record<string, unknown> = {};
    const parameterKeys = [
      "listSource",
      "lookupCondition",
      "lookupButton",
      "noResultsMessage",
      "preventRunningOnInitialisation",
      "noRetryOnIntegrationFailure",
      "enableFilter",
      "disableEmptyValue",
      "retire",
      "tokenName",
    ] as const;
    for (const parameterKey of parameterKeys) {
      const value = props[parameterKey];
      if (value !== undefined) parameters[parameterKey] = value;
    }
    const crownLookup =
      props.crownLookup && typeof props.crownLookup === "object" && !Array.isArray(props.crownLookup)
        ? (props.crownLookup as Record<string, unknown>)
        : {};
    converted.lookup = { ...crownLookup, source: lookupSource, parameters };
  }
  const previousAchieve = (converted.extensions?.achieve as Record<string, unknown> | undefined) ?? {};
  const achieveExtension: Record<string, unknown> = {
    ...previousAchieve,
    ...(props.defaultType !== undefined ? { defaultType: props.defaultType } : {}),
    ...(props.defaultValueText !== undefined ? { defaultValueText: props.defaultValueText } : {}),
    ...(props.separatedDateDefaultValue !== undefined
      ? { separatedDateDefaultValue: cloneJsonValue(props.separatedDateDefaultValue) }
      : {}),
    type: field.type,
    sourceName: rawName,
    sourcePath,
    properties: cloneJsonValue(props),
    ...(field.id !== undefined ? { id: field.id } : {}),
    ...(field.conditionInputs !== undefined ? { conditionInputs: cloneJsonValue(field.conditionInputs) } : {}),
  };
  converted.extensions = {
    ...(converted.extensions ?? {}),
    achieve: achieveExtension,
  };
  return converted;
}

export function convertSection(section: AchieveSection, index: number, ctx: ConvertContext, localKeys: Map<string, string>, stack: string[]): FormSection {
  const id = toFieldIdentifier(section.id || section.name || `section_${index + 1}`, `section_${index + 1}`);
  ctx.path = [id];
  const fields: FormField[] = [];
  (section.fields ?? []).forEach((field, fieldIndex) => {
    fields.push(convertField(field, fieldIndex, ctx, localKeys, stack));
  });
  const props = section.props ?? {};
  const converted: FormSection = {
    id,
    title: textProp(section.name) ?? `Section ${index + 1}`,
    fields,
    extensions: {
      achieve: {
        id: section.id,
        url: section.url,
        name: section.name,
        properties: cloneJsonValue(props),
        ...(section.conditionInputs !== undefined ? { conditionInputs: cloneJsonValue(section.conditionInputs) } : {}),
      },
    },
  };
  const visibleWhen = condition(props.displayCondition, ctx, localKeys, `${id}.displayCondition`);
  if (visibleWhen) converted.visibleWhen = visibleWhen;
  const validation = condition(props.validation, ctx, localKeys, `${id}.validation`);
  if (validation) converted.validation = validation;
  if (Array.isArray(props.crownExpressionProps) && props.crownExpressionProps.includes("validationMessage")) {
    const messageExpression = condition(props.validationMessage, ctx, localKeys, `${id}.validationMessage`);
    if (messageExpression) converted.validationMessageExpression = messageExpression;
  } else if (typeof props.validationMessage === "string" && props.validationMessage.trim() !== "") {
    converted.validationMessage = props.validationMessage;
  }
  return converted;
}
