import type { AchieveChoice, AchieveField, AchieveFieldProps, AchieveSection } from "../../../achieve/types";
import type { FormChoice, FormField, FormFieldType, FormSection, FormValidation } from "../../model/types";
import { toFieldIdentifier, uniqueFieldIdentifier } from "../../model/types";
import { assignModelKeys, booleanProp, condition, fieldRawName, issue, numberProp, textProp, type ConvertContext } from "./helpers";
import { buildValidation } from "./validation";

export function translateChoices(choices: AchieveChoice[] | null | undefined): FormChoice[] {
  if (!Array.isArray(choices)) return [];
  const output: FormChoice[] = [];
  for (const choice of choices) {
    if (!choice || typeof choice !== "object") continue;
    const value = choice.value === null || choice.value === undefined ? "" : String(choice.value);
    const label = String(choice.label ?? choice.text ?? choice.value ?? "").trim();
    output.push({ value, label: label || value });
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
): FormField {
  const props = field.props ?? {};
  const rawName = fieldRawName(field, index);
  const key = localKeys.get(rawName) ?? uniqueFieldIdentifier(rawName, ctx.usedKeys);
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
    issue(ctx, "warning", "achieve-field-type-unsupported", `Unsupported AchieveForms field type "${field.type}" converted as an unknown field.`, path.join("."));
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
  if (booleanProp(props.summaryField) || booleanProp(props.showInSummary)) converted.summary = true;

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
  const validationCustom = condition(props.validationCondition, ctx, localKeys, `${path.join(".")}.validationCondition`);
  if (validationCustom) {
    converted.validation = { ...(validation ?? {}), custom: validationCustom };
    if (typeof props.validationConditionMessage === "string") converted.validation.customMessage = props.validationConditionMessage;
  } else if (validation) {
    converted.validation = validation;
  }

  const defaultText = props.defaultValue;
  if (defaultText !== undefined && defaultText !== null && defaultText !== "") converted.defaultValue = defaultText;
  else if (props.defaultValue === false && (field.type === "checkbox" || field.type === "switch")) converted.defaultValue = false;

  const layout: NonNullable<FormField["layout"]> = {};
  if (typeof props.width === "string" && props.width.trim() !== "") layout.width = props.width;
  if (typeof props.labelPosition === "string") {
    if (props.labelPosition === "hideLabel") layout.labelPosition = "hidden";
    else if (props.labelPosition === "alignLeft" || props.labelPosition === "alignRight") layout.labelPosition = "inline";
    else if (props.labelPosition === "alignAbove") layout.labelPosition = "above";
  }
  if (typeof props.displayStyle === "string" && props.displayStyle.trim() !== "") layout.displayStyle = props.displayStyle;
  if (Object.keys(layout).length) converted.layout = layout;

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
      converted.type = "text";
      converted.extensions = { achieve: { type: "password" } };
      break;
    case "hidden":
      converted.type = "hidden";
      converted.hidden = true;
      break;
    case "range": {
      converted.type = "number";
      const min = numberProp(props.minimum);
      const max = numberProp(props.maximum);
      const rangeMessage = textProp(props.rangeMessage);
      const existing = converted.validation ?? {};
      if (min !== undefined) existing.min = min;
      if (max !== undefined) existing.max = max;
      if (rangeMessage) {
        if (min !== undefined) existing.minMessage = rangeMessage;
        if (max !== undefined) existing.maxMessage = rangeMessage;
      }
      if (Object.keys(existing).length) converted.validation = existing;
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
      break;
    case "autoLookup":
      converted.type = "lookup";
      converted.hint = textProp(props.helpText) ?? textProp(props.noResultsMessage);
      break;
    case "mapSingle":
    case "mapMultiple":
      converted.type = "map";
      if (field.type === "mapMultiple") converted.multiple = true;
      break;
    case "upload":
      converted.type = "file";
      break;
    case "radio":
    case "select":
    case "checkbox": {
      const choices = translateChoices(props.listOfValues);
      if (field.type === "checkbox") {
        if (Array.isArray(props.listOfValues) && props.listOfValues.length === 1) {
          converted.type = "checkbox";
          converted.defaultValue = props.defaultValue === undefined || props.defaultValue === null ? false : props.defaultValue;
          converted.extensions = { achieve: { type: "checkbox", tickedValue: choices[0]?.value ?? "true" } };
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
      if (booleanProp(props.allowOther)) converted.allowOther = true;
      if (converted.type !== "checkbox" && choices.length === 0) {
        const hasLookup = typeof props.lookup === "string" && props.lookup.trim() !== "";
        issue(
          ctx,
          "warning",
          hasLookup ? "achieve-dynamic-choices" : "achieve-empty-choices",
          hasLookup
            ? `Choices for "${converted.label || key}" come from an AchieveForms lookup (${props.lookup}); options must be supplied by a converted data source.`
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
              children.push(convertField(child, childIndex++, ctx, childLocalKeys, [...stack, formId]));
            }
          }
          converted.children = children;
          // Preserve the original section titles when a subform has more than one.
          if ((subform.sections ?? []).length > 1) {
            converted.extensions = {
              ...(converted.extensions ?? {}),
              achieve: {
                ...(converted.extensions?.achieve as Record<string, unknown> | undefined),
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
    converted.lookup = {
      source: lookupSource,
      parameters: {
        listSource: props.listSource ?? undefined,
        lookupCondition: props.lookupCondition ?? undefined,
        lookupButton: props.lookupButton ?? undefined,
      },
    };
  }
  converted.extensions = {
    ...(converted.extensions ?? {}),
    achieve: {
      ...((converted.extensions?.achieve as Record<string, unknown> | undefined) ?? {}),
      type: field.type,
      sourceName: rawName,
    },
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
  const converted: FormSection = {
    id,
    title: textProp(section.name) ?? `Section ${index + 1}`,
    fields,
  };
  const props = section.props ?? {};
  const visibleWhen = condition(props.displayCondition, ctx, localKeys, `${id}.displayCondition`);
  if (visibleWhen) converted.visibleWhen = visibleWhen;
  const validation = condition(props.validation, ctx, localKeys, `${id}.validation`);
  if (validation) converted.validation = validation;
  if (typeof props.validationMessage === "string" && props.validationMessage.trim() !== "") converted.validationMessage = props.validationMessage;
  return converted;
}
