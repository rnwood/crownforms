import { toComparableString } from "../expressions";
import type { AchieveChoice, AchieveField, AchieveSection } from "../types";
import { parseBooleanProp, parseNonNegativeInt, stripTrailingZeroes } from "./model";
import type { ChoiceView } from "./types";

export function isEmptyValue(field: AchieveField, value: unknown): boolean {
  const singleCheckbox = isSingleCheckbox(field);
  if (singleCheckbox) return value !== true;
  if (Array.isArray(value)) return value.length === 0;
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  return false;
}

export function isSingleCheckbox(field: AchieveField): boolean {
  if (field.type !== "checkbox") return false;
  // allowOther adds an "Other" option, so the field is a checkbox group even
  // when the defined value list has a single choice (matching the renderer).
  if (parseBooleanProp(field.props.allowOther)) return false;
  const choices = field.props.listOfValues;
  return Array.isArray(choices) && choices.length === 1;
}

export function getChoices(field: AchieveField, lookupChoices?: AchieveChoice[]): ChoiceView[] {
  const source = lookupChoices && lookupChoices.length > 0 ? lookupChoices : field.props.listOfValues;
  if (!Array.isArray(source)) return [];
  return source.map((choice) => {
    const rawDisabled = (choice as { disabled?: unknown }).disabled;
    const disabled = rawDisabled === true || rawDisabled === "true" || rawDisabled === 1;
    const view: ChoiceView & { disabled?: boolean } = {
      label: toComparableString(choice.label ?? choice.value ?? ""),
      value: choice.value === null || choice.value === undefined ? "" : String(choice.value),
      ...(disabled ? { disabled: true } : {}),
    };
    return view;
  });
}

export function getFieldDataName(field: AchieveField): string {
  return (field.props.dataName || "").trim();
}

export function getFieldLabel(field: AchieveField): string {
  return (field.props.label || field.props.dataName || "Question").trim();
}

export function getSectionTitle(section: AchieveSection): string {
  return section.name || "Section";
}

export function canonicaliseChoiceValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

export function emptyValueFor(field: AchieveField): unknown {
  switch (field.type) {
    case "checkbox":
      return isSingleCheckbox(field) ? false : [];
    case "select":
      return parseBooleanProp(field.props.allowMultiple) ? [] : "";
    case "upload":
      return [];
    case "text":
    case "textarea":
    case "richText":
    case "password":
    case "range":
    case "radio":
    case "date":
    case "datetime":
    case "time":
    case "number":
    case "autoLookup":
    case "mapSingle":
    case "mapMultiple":
      return "";
    default:
      return undefined;
  }
}

export function normalizeFieldValue(field: AchieveField, value: unknown): unknown {
  switch (field.type) {
    case "checkbox":
      if (isSingleCheckbox(field)) return value === true || value === "true" || value === "on" || value === 1;
      if (Array.isArray(value)) return value.map(canonicaliseChoiceValue);
      if (value === null || value === undefined || value === "") return [];
      return [canonicaliseChoiceValue(value)];
    case "radio":
      return value === null || value === undefined ? "" : canonicaliseChoiceValue(value);
    case "select":
      if (parseBooleanProp(field.props.allowMultiple)) {
        if (Array.isArray(value)) return value.map(canonicaliseChoiceValue);
        return value === null || value === undefined || value === "" ? [] : [canonicaliseChoiceValue(value)];
      }
      return value === null || value === undefined ? "" : canonicaliseChoiceValue(value);
    case "number": {
      if (value === null || value === undefined || value === "") return "";
      if (typeof value === "number") return Number.isFinite(value) ? value : "";
      const parsed = Number(String(value).replace(/,/g, "").trim());
      return Number.isFinite(parsed) && /^[+-]?[\d,]*\.?\d+(?:[eE][+-]?\d+)?$/.test(String(value).trim()) ? parsed : value;
    }
    case "upload": {
      if (Array.isArray(value)) return value;
      if (value === null || value === undefined || value === "") return [];
      return [value];
    }
    case "subform":
      return undefined;
    default:
      return value;
  }
}

export function valueForSummary(field: AchieveField, value: unknown, choices: ChoiceView[]): string {
  if (isEmptyValue(field, value)) return "Not answered";
  if (field.type === "checkbox" && isSingleCheckbox(field)) return value === true ? "Yes" : "No";
  if (Array.isArray(value)) {
    if (value.length > 0 && typeof value[0] === "object" && value[0] !== null && "name" in (value[0] as object)) {
      return value.map((file) => toComparableString((file as { name?: unknown }).name)).join(", ");
    }
    return value
      .map((item) => choices.find((choice) => choice.value === canonicaliseChoiceValue(item))?.label ?? toComparableString(item))
      .join(", ");
  }
  if (field.type === "radio" || field.type === "select") {
    return choices.find((choice) => choice.value === canonicaliseChoiceValue(value))?.label ?? toComparableString(value);
  }
  if (field.type === "number" && typeof value === "number") {
    const places = parseNonNegativeInt(field.props.decimalPlaces);
    let formatted = places !== undefined ? value.toFixed(places) : stripTrailingZeroes(value);
    if (field.props.prefix) formatted = `${field.props.prefix}${formatted}`;
    if (field.props.suffix) formatted = `${formatted}${field.props.suffix}`;
    return formatted;
  }
  return toComparableString(value);
}
