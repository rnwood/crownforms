import type { ConversionIssue, FormChoice, FormField, FormValidation } from "../../model/types";
import {
  componentIdentity,
  maybeNumber,
  questionLabel,
  questionName,
  settingsMap,
  textValue,
  toBoolean,
  type JaduQuestion,
  type JaduRegistry,
} from "./model";

/* -------------------------------------------------------------------------- */
/* Questions                                                                  */
/* -------------------------------------------------------------------------- */
export function parseAnswers(value: unknown, issue: (message: string) => void): { choices: FormChoice[]; emptyLabel?: string } {
  let parsed: unknown;
  if (typeof value === "string") {
    if (value.trim() === "") return { choices: [] };
    try {
      parsed = JSON.parse(value);
    } catch {
      issue("Could not parse the Jadu answers setting as JSON.");
      return { choices: [] };
    }
  } else if (Array.isArray(value)) {
    parsed = value;
  } else {
    return { choices: [] };
  }
  if (!Array.isArray(parsed)) return { choices: [] };
  const choices: FormChoice[] = [];
  let emptyLabel: string | undefined;
  for (const answer of parsed) {
    if (!answer || typeof answer !== "object") continue;
    const record = answer as Record<string, unknown>;
    const rawValue = record.value;
    const valueText = rawValue === null || rawValue === undefined ? "" : String(rawValue);
    const label = String(record.text ?? record.label ?? valueText).trim() || valueText;
    if (valueText === "" && !emptyLabel) {
      emptyLabel = label;
      continue;
    }
    choices.push({ value: valueText, label });
  }
  return { choices, emptyLabel };
}

export function validationForCode(code: string, validation: FormValidation): boolean {
  if (code === "4") {
    validation.pattern = "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$";
    validation.patternMessage = "Enter a valid email address";
    return true;
  }
  if (code === "7") {
    validation.pattern = "^[0-9+()\\-\\s]{7,}$";
    validation.patternMessage = "Enter a valid phone number";
    return true;
  }
  return false;
}

export function convertQuestion(
  question: JaduQuestion,
  key: string,
  registry: JaduRegistry,
  context: { pageId?: string; sectionName?: string },
  issues: ConversionIssue[],
  path: string,
): FormField {
  const { type, component, rawGuid } = componentIdentity(question);
  const settings = settingsMap(question);
  const label = questionLabel(question);
  const field: FormField = { key, type, label };
  const jadu: Record<string, unknown> = {
    componentGUID: question.componentGUID ?? question.guid ?? rawGuid,
    component,
    originalName: questionName(question),
  };
  if (context.pageId !== undefined) jadu.pageId = context.pageId;
  if (context.sectionName !== undefined) jadu.pageSection = context.sectionName;

  if (type === "unknown") {
    issues.push({
      severity: "warning",
      code: "jadu-component-unsupported",
      message: `Jadu component "${component}" on "${label}" is not mapped to a native field type; it is preserved as an unknown field with its settings.`,
      path,
    });
    jadu.settings = Object.fromEntries(settings.entries());
  }

  const help = textValue(settings.get("help"));
  if (help && help.trim() !== "") field.hint = help;
  if (component === "TextBlock") {
    const content = textValue(settings.get("value")) ?? help ?? "";
    field.content = content;
    field.label = label || "";
  }
  if (component === "HiddenField") field.hidden = true;
  if (toBoolean(settings.get("required"))) field.required = true;
  const requiredMessage = textValue(settings.get("required_message")) ?? textValue(settings.get("error"));
  if (field.required && requiredMessage) field.requiredMessage = requiredMessage;
  const defaultValue = settings.get("default_value") ?? settings.get("default");
  if (defaultValue !== undefined && defaultValue !== null && defaultValue !== "") field.defaultValue = defaultValue;
  if (component === "HiddenField") {
    const hiddenValue = settings.get("value");
    if (hiddenValue !== undefined && hiddenValue !== null && hiddenValue !== "" && field.defaultValue === undefined) field.defaultValue = hiddenValue;
  }
  const placeholder = textValue(settings.get("placeholder")) ?? textValue(settings.get("hint"));
  if (placeholder) field.placeholder = placeholder;
  const rows = maybeNumber(settings.get("rows"));
  const columns = maybeNumber(settings.get("cols") ?? settings.get("columns"));
  if (rows !== undefined || columns !== undefined) {
    field.layout = { ...(field.layout ?? {}), ...(rows !== undefined ? { rows } : {}), ...(columns !== undefined ? { columns } : {}) };
  }
  if (toBoolean(settings.get("internal_only"))) jadu.internalOnly = true;
  if (toBoolean(settings.get("public_only"))) jadu.publicOnly = true;
  const inputPurpose = textValue(settings.get("input_purpose"));
  if (inputPurpose) jadu.inputPurpose = inputPurpose;

  if (type === "radio" || type === "checkboxes" || type === "select") {
    const parsedAnswers = parseAnswers(settings.get("answers"), (message) =>
      issues.push({ severity: "warning", code: "jadu-answers-invalid", message: `${message} (${label})`, path: `${path}.answers` }),
    );
    field.options = parsedAnswers.choices;
    const emptyOption = textValue(settings.get("empty_option")) ?? parsedAnswers.emptyLabel;
    if ((type === "select" || type === "radio") && emptyOption) field.selectLabel = emptyOption;
    if (field.options.length === 0) {
      issues.push({ severity: "warning", code: "jadu-choices-missing", message: `No answer choices found for "${label}".`, path });
    }
  }

  const validation: FormValidation = {};
  const validationCode = textValue(settings.get("validation")) ?? textValue(settings.get("validation_code"));
  if (validationCode) {
    if (validationForCode(validationCode, validation)) {
      jadu.validationCode = validationCode;
      const customMessage = textValue(settings.get("validation_message"));
      if (customMessage) validation.patternMessage = customMessage;
    } else {
      issues.push({
        severity: "warning",
        code: "jadu-validation-code-unknown",
        message: `Jadu validation code "${validationCode}" on "${label}" is not in the documented email/phone mapping; it is preserved in extensions.`,
        path: `${path}.validation`,
      });
      jadu.validationCode = validationCode;
    }
  }
  const answerLength = maybeNumber(settings.get("answer_length"));
  if (answerLength !== undefined && answerLength > 0) {
    validation.maxLength = answerLength;
    const maxMessage = textValue(settings.get("answer_length_message")) ?? textValue(settings.get("validation_message"));
    if (maxMessage) validation.maxLengthMessage = maxMessage;
  }
  if (type === "file") {
    const maxFiles = maybeNumber(settings.get("restrict-number-count"));
    if (maxFiles !== undefined && maxFiles > 0) validation.maxFiles = maxFiles;
    const accepted = textValue(settings.get("restrict-types"));
    if (accepted && accepted.trim() !== "") {
      const list = accepted.split(/[,\s]+/).map((entry) => entry.trim()).filter(Boolean);
      if (list.length > 0) validation.accept = list;
    }
  }
  if (type === "date") {
    if (toBoolean(settings.get("accept_only_past_dates"))) jadu.dateRestriction = "past";
    const rangeStart = textValue(settings.get("accept_only_dates_in_range_start"));
    const rangeEnd = textValue(settings.get("accept_only_dates_in_range_end"));
    if (toBoolean(settings.get("accept_only_dates_in_range")) && rangeStart && rangeEnd) {
      validation.min = rangeStart;
      validation.max = rangeEnd;
    }
    const defaultSpecific = textValue(settings.get("default_to_specific_date_value"));
    if (toBoolean(settings.get("default_to_specific_date")) && defaultSpecific && field.defaultValue === undefined) {
      field.defaultValue = defaultSpecific;
    }
  }
  const integrationType = textValue(settings.get("type"));
  if (component === "IntegratedComponent" && integrationType) jadu.integrationType = integrationType;
  if (Object.keys(validation).length > 0) field.validation = validation;
  if (toBoolean(settings.get("required"))) field.required = true;
  if (field.required && requiredMessage && !field.requiredMessage) field.requiredMessage = requiredMessage;

  field.extensions = { jadu };
  return field;
}
