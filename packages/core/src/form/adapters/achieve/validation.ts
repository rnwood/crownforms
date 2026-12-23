import type { AchieveFieldProps } from "../../../achieve/types";
import type { FormValidation } from "../../model/types";
import { numberProp } from "./helpers";

export function extractPattern(mask: unknown, customRegex: unknown): { pattern?: string; flags?: string } {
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

function isExpressionProp(props: AchieveFieldProps, key: string): boolean {
  return Array.isArray(props.crownExpressionProps) && props.crownExpressionProps.includes(key);
}

export function buildValidation(props: AchieveFieldProps): FormValidation | undefined {
  const validation: FormValidation = {};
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
  const minText = typeof min === "string" ? min.trim() : "";
  const maxText = typeof max === "string" ? max.trim() : "";
  if (isExpressionProp(props, "minimumValue") && minText !== "") {
    validation.minExpression = minText;
    if (typeof props.minimumValueMessage === "string") validation.minMessage = props.minimumValueMessage;
  } else if (minText !== "") {
    validation.min = min as number | string;
    if (typeof props.minimumValueMessage === "string") validation.minMessage = props.minimumValueMessage;
  } else if (typeof min === "number") {
    validation.min = min;
    if (typeof props.minimumValueMessage === "string") validation.minMessage = props.minimumValueMessage;
  }
  if (isExpressionProp(props, "maximumValue") && maxText !== "") {
    validation.maxExpression = maxText;
    if (typeof props.maximumValueMessage === "string") validation.maxMessage = props.maximumValueMessage;
  } else if (maxText !== "") {
    validation.max = max as number | string;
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
