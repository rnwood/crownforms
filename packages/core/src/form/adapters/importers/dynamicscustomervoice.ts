import { withSurveyNpsFields } from "../../survey";
import type {
  ConversionResult,
  FormChoice,
  FormDefinition,
  FormField,
  FormSection,
  FormValidation,
} from "../../model/types";
import {
  asArray,
  asRecord,
  baseField,
  bool,
  createImporterContext,
  finalizeImportedForm,
  finiteNumber,
  importerIssue,
  isRecord,
  makeBaseForm,
  makeFieldKey,
  makeSection,
  safeSlug,
  text,
  type ImporterContext,
} from "./common";

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      try {
        return String.fromCodePoint(Number.parseInt(hex, 16));
      } catch {
        return "";
      }
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      try {
        return String.fromCodePoint(Number.parseInt(dec, 10));
      } catch {
        return "";
      }
    });
}

function plainText(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return decodeEntities(
    String(value)
      .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

function getValue(record: Record<string, unknown>, ...names: string[]): unknown {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(record, name)) return record[name];
  }
  const lower = new Map(Object.keys(record).map((key) => [key.toLowerCase(), record[key]]));
  for (const name of names) {
    const found = lower.get(name.toLowerCase());
    if (found !== undefined) return found;
  }
  return undefined;
}

function canonicalType(value: unknown): string {
  return text(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function hasMsfpKeys(record: Record<string, unknown>): boolean {
  return Object.keys(record).some((key) => key.toLowerCase().startsWith("msfp_"));
}

function dynamicsRoot(input: unknown): Record<string, unknown> | null {
  let candidate: unknown = input;
  if (isRecord(candidate) && isRecord(candidate.data) && !getValue(candidate, "questions", "msfp_questions")) candidate = candidate.data;
  if (isRecord(candidate) && isRecord(candidate.survey) && !getValue(candidate, "questions", "msfp_questions")) candidate = candidate.survey;
  if (!isRecord(candidate)) return null;
  const answers = getValue(candidate, "questions", "msfp_questions", "pages", "sections");
  if (!Array.isArray(answers) || answers.length === 0) return null;
  const marker = [
    "customerVoice",
    "customer_voice",
    "dynamicsCustomerVoice",
    "dynamics_customer_voice",
    "msfp_surveyid",
    "msfp_name",
    "msfp_language",
    "surveyId",
    "platform",
    "product",
  ].some((key) => getValue(candidate, key) !== undefined);
  if (marker && (hasMsfpKeys(candidate) || bool(getValue(candidate, "customerVoice", "dynamicsCustomerVoice")) || /customer\s*voice/i.test(text(getValue(candidate, "platform", "product", "source"))))) {
    return candidate;
  }
  if (hasMsfpKeys(candidate)) return candidate;
  const rawQuestions = asArray(getValue(candidate, "questions", "msfp_questions", "pages", "sections")).filter(isRecord);
  if (
    rawQuestions.some(
      (question) =>
        hasMsfpKeys(question) ||
        ["msfp_questiontype", "msfp_questiontext"].some((key) => getValue(question, key) !== undefined),
    )
  ) {
    return candidate;
  }
  return null;
}

export function looksLikeDynamicsCustomerVoice(value: unknown): boolean {
  return dynamicsRoot(value) !== null;
}

function dynamicsChoices(raw: unknown): FormChoice[] {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        return dynamicsChoices(JSON.parse(trimmed) as unknown);
      } catch {
        // Fall back to newline/comma splitting.
      }
    }
    return trimmed
      .split(/\r?\n|,/)
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => ({ label: item, value: item }));
  }
  const items = Array.isArray(raw)
    ? raw
    : isRecord(raw)
      ? Object.entries(raw).map(([key, value]) => (isRecord(value) ? { value: key, ...value } : { value: key, label: value }))
      : [];
  const choices: FormChoice[] = [];
  for (const item of items) {
    if (typeof item === "string" || typeof item === "number") {
      const value = String(item);
      choices.push({ label: value, value });
      continue;
    }
    if (!isRecord(item)) continue;
    const value =
      text(getValue(item, "value", "Value", "id", "Id", "key", "Key")) ||
      plainText(getValue(item, "label", "Label", "text", "Text", "title", "Title"));
    const label = plainText(getValue(item, "label", "Label", "text", "Text", "title", "Title")) || value;
    if (!value && !label) continue;
    choices.push({ label: label || value, value: value || label });
  }
  return choices;
}

function mapDynamicsQuestion(
  ctx: ImporterContext,
  raw: Record<string, unknown>,
  key: string,
  path: string,
): FormField {
  const rawType = text(getValue(raw, "questionType", "type", "msfp_questiontype", "kind"));
  const type = canonicalType(rawType);
  const label =
    plainText(getValue(raw, "question", "questionText", "msfp_questiontext", "title", "label", "text", "name")) ||
    `Question ${text(getValue(raw, "id", "msfp_questionid")) || key}`;
  const hint = plainText(getValue(raw, "subtitle", "description", "helpText", "msfp_description")) || undefined;
  const placeholder = plainText(getValue(raw, "placeholder")) || undefined;
  const required = bool(getValue(raw, "required", "msfp_required", "isRequired"));
  const extension = {
    dynamicscustomervoice: {
      id: text(getValue(raw, "id", "msfp_questionid", "key")) || undefined,
      type: rawType,
      required,
      raw,
    },
  };
  const common: Partial<FormField> = {
    ...(hint ? { hint } : {}),
    ...(placeholder ? { placeholder } : {}),
    required,
    extensions: extension,
  };
  if (
    ["branching", "logic", "conditions", "displayLogic", "skipLogic", "msfp_branching"].some(
      (name) => getValue(raw, name) !== undefined,
    )
  ) {
    importerIssue(
      ctx,
      "dynamics-logic-preserved",
      `Branching/display logic on "${label}" was preserved in extensions; recreate it with Crown visibleWhen/requiredWhen.`,
      `${path}.logic`,
    );
  }
  const options = dynamicsChoices(
    getValue(raw, "choices", "options", "msfp_choices", "msfp_options", "answers"),
  );
  const validationRaw = asRecord(getValue(raw, "validation"));
  const validation: FormValidation = {};
  const min = finiteNumber(getValue(raw, "min", "minValue") ?? getValue(validationRaw, "min"));
  const max = finiteNumber(getValue(raw, "max", "maxValue") ?? getValue(validationRaw, "max"));
  const minLength = finiteNumber(getValue(raw, "minLength", "min_length") ?? getValue(validationRaw, "minLength"));
  const maxLength = finiteNumber(getValue(raw, "maxLength", "max_length", "charLimit") ?? getValue(validationRaw, "maxLength"));
  const pattern = text(getValue(raw, "pattern", "regex") ?? getValue(validationRaw, "pattern"));
  if (min !== undefined) validation.min = min;
  if (max !== undefined) validation.max = max;
  if (minLength !== undefined) validation.minLength = Math.max(0, Math.round(minLength));
  if (maxLength !== undefined) validation.maxLength = Math.max(0, Math.round(maxLength));
  if (pattern) validation.pattern = pattern;

  let field: FormField;
  if (type === "choice" || type === "singleselect" || type === "multiplechoice" || type === "dropdown" || type === "multiselect") {
    const multiple = bool(getValue(raw, "multipleAnswers", "multiple", "allowMultiple", "isMultiSelect", "msfp_multipleanswers")) || type === "multiselect";
    const dropdown = bool(getValue(raw, "dropdown", "isDropdown", "msfp_dropdown")) || type === "dropdown";
    const allowOther = bool(getValue(raw, "allowOther", "includeOther", "msfp_allowother"));
    if (multiple) {
      field = baseField(key, "checkboxes", label, { ...common, multiple: true, options, ...(allowOther ? { allowOther: true } : {}) });
    } else {
      field = baseField(key, dropdown ? "select" : "radio", label, { ...common, options, ...(allowOther ? { allowOther: true } : {}) });
    }
  } else if (type === "text" || type === "shortanswer" || type === "longanswer" || type === "singleline" || type === "multiline") {
    const longAnswer = bool(getValue(raw, "longAnswer", "multiline", "isLongAnswer", "msfp_longanswer")) || type === "longanswer" || type === "multiline";
    const restriction = canonicalType(getValue(raw, "restriction", "inputType", "format", "dataType"));
    if (longAnswer) field = baseField(key, "textarea", label, common);
    else if (["number", "numeric", "integer", "onlynumber", "whole"].some((token) => restriction.includes(token))) field = baseField(key, "number", label, common);
    else if (restriction.includes("email")) field = baseField(key, "email", label, common);
    else if (restriction.includes("url") || restriction.includes("website")) field = baseField(key, "url", label, common);
    else if (restriction.includes("phone")) field = baseField(key, "phone", label, common);
    else field = baseField(key, "text", label, common);
  } else if (type === "number" || type === "numeric") {
    field = baseField(key, "number", label, common);
  } else if (type === "email") {
    field = baseField(key, "email", label, common);
  } else if (type === "url" || type === "website") {
    field = baseField(key, "url", label, common);
  } else if (type === "date" || type === "datetime") {
    field = baseField(key, type === "date" ? "date" : "datetime", label, common);
  } else if (type === "time") {
    field = baseField(key, "time", label, common);
  } else if (type === "rating") {
    const levels = Math.max(2, Math.round(finiteNumber(getValue(raw, "levels", "max", "maxValue", "numberOfLevels", "msfp_levels")) ?? 5));
    const symbol = text(getValue(raw, "symbol", "icon", "shape", "msfp_symbol")).toLowerCase();
    const icon = symbol.includes("heart") ? "heart" : symbol.includes("number") || symbol.includes("smiley") ? "number" : "star";
    if (symbol.includes("smiley")) {
      importerIssue(
        ctx,
        "dynamics-rating-symbol-approximated",
        `Smiley rating "${label}" was mapped to a numeric rating scale; symbol metadata is preserved in extensions.`,
        path,
      );
    }
    const labels = asArray(getValue(raw, "labels", "ratingLabels")).map((item) => plainText(item)).filter(Boolean);
    field = baseField(key, "rating", label, {
      ...common,
      rating: { min: finiteNumber(getValue(raw, "min", "minValue")) ?? 1, max: levels, icon, ...(labels.length > 0 ? { labels } : {}) },
    });
  } else if (type === "nps" || type === "netpromoterscore" || type === "netpromoter") {
    field = baseField(key, "range", label, {
      ...common,
      range: { min: 0, max: 10, step: 1, showValue: true },
      validation: { min: 0, max: 10 },
      extensions: { ...extension, dynamicscustomervoice: { ...extension.dynamicscustomervoice, nps: true, raw } },
    });
  } else if (type === "ranking") {
    field = baseField(key, "ranking", label, { ...common, options });
  } else if (type === "likert" || type === "matrix") {
    let rows = dynamicsChoices(getValue(raw, "rows", "statements", "subQuestions", "msfp_rows", "items"));
    let columns = dynamicsChoices(getValue(raw, "columns", "scale", "scales", "choices", "options", "msfp_columns"));
    if (rows.length === 0) rows = options;
    if (columns.length === 0) {
      columns = [
        { label: "Strongly disagree", value: "1" },
        { label: "Disagree", value: "2" },
        { label: "Neutral", value: "3" },
        { label: "Agree", value: "4" },
        { label: "Strongly agree", value: "5" },
      ];
      importerIssue(ctx, "dynamics-likert-default-scale", `Likert question "${label}" did not include a scale; a 1-5 agreement scale was used.`, path);
    }
    field = baseField(key, "matrix", label, { ...common, matrix: { rows, columns, multiple: bool(getValue(raw, "multiple")) } });
  } else if (["fileupload", "file", "upload", "attachment"].includes(type)) {
    const maxFiles = finiteNumber(getValue(raw, "maxFiles", "max_files", "maximumFiles"));
    const maxSize = finiteNumber(getValue(raw, "maxFileSize", "maxSize", "max_file_size"));
    const accept = asArray(getValue(raw, "allowedExtensions", "accept", "allowedTypes", "fileTypes"))
      .map((item) => text(item))
      .filter(Boolean);
    if (maxFiles !== undefined) validation.maxFiles = Math.max(1, Math.round(maxFiles));
    if (maxSize !== undefined) validation.maxFileSizeMb = Math.max(1, Math.round(maxSize > 1024 * 1024 ? maxSize / (1024 * 1024) : maxSize));
    if (accept.length > 0) validation.accept = accept;
    field = baseField(key, "file", label, {
      ...common,
      ...(bool(getValue(raw, "multiple", "allowMultiple")) ? { multiple: true } : {}),
      ...(Object.keys(validation).length > 0 ? { validation: { ...validation } } : {}),
    });
  } else if (type === "signature") {
    field = baseField(key, "signature", label, common);
  } else if (type === "boolean" || type === "yesno") {
    field = baseField(key, "radio", label, {
      ...common,
      options: options.length > 0 ? options : [{ label: "Yes", value: "Yes" }, { label: "No", value: "No" }],
    });
  } else if (type === "address") {
    field = baseField(key, "address", label, common);
  } else if (["heading", "textblock", "sectiontext", "static", "html", "paragraph"].includes(type)) {
    const html = typeof getValue(raw, "html", "content", "text") === "string" ? String(getValue(raw, "html", "content", "text")) : undefined;
    field = baseField(key, "static", label || "Information", { ...common, content: html?.trim() || label });
  } else if (type === "image") {
    field = baseField(key, "image", label, common);
  } else {
    importerIssue(
      ctx,
      "dynamics-customer-voice-question-type-unmapped",
      `Dynamics 365 Customer Voice question type "${rawType || "unknown"}" on "${label}" is not mapped natively; converted to text with raw payload preserved.`,
      path,
    );
    field = baseField(key, "text", label, common);
  }
  if (Object.keys(validation).length > 0) field.validation = { ...(field.validation ?? {}), ...validation };
  const defaultValue = getValue(raw, "defaultValue", "default", "value");
  if (defaultValue !== undefined && defaultValue !== null && typeof defaultValue !== "object" && field.defaultValue === undefined) {
    field.defaultValue = defaultValue;
  }
  return field;
}

export function convertDynamicsCustomerVoice(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("dynamicscustomervoice", options);
  const root = dynamicsRoot(input);
  if (!root) {
    throw new Error("Dynamics 365 Customer Voice imports must be a survey JSON export with questions/pages and Customer Voice markers.");
  }
  const formId = text(getValue(root, "id", "surveyId", "msfp_surveyid", "key")) || "customer-voice-survey";
  const title = plainText(getValue(root, "name", "title", "msfp_name", "surveyName")) || "Imported Customer Voice survey";
  const description = plainText(getValue(root, "description", "msfp_description")) || undefined;
  const language = text(getValue(root, "language", "msfp_language", "locale")) || undefined;
  const usedKeys = new Set<string>();
  const sections: FormSection[] = [];
  const npsFields: Array<{ fieldKey: string; label?: string }> = [];
  const collectNps = (fields: FormField[]): void => {
    for (const field of fields) {
      const ext = field.extensions?.dynamicscustomervoice;
      if (isRecord(ext) && ext.nps === true) npsFields.push({ fieldKey: field.key, label: field.label });
      if (field.children?.length) collectNps(field.children);
    }
  };

  const rawPages = [...asArray(getValue(root, "pages")), ...asArray(getValue(root, "sections"))].filter(isRecord);
  if (rawPages.length > 0) {
    for (const [pageIndex, page] of rawPages.entries()) {
      const rawQuestions = asArray(getValue(page, "questions", "elements", "fields", "msfp_questions")).filter(isRecord);
      const fields = rawQuestions.map((rawQuestion, questionIndex) => {
        const key = makeFieldKey(
          text(getValue(rawQuestion, "id", "msfp_questionid", "key", "name")) || `q${pageIndex + 1}_${questionIndex + 1}`,
          usedKeys,
          "question",
        );
        return mapDynamicsQuestion(ctx, rawQuestion, key, `pages[${pageIndex}].questions[${questionIndex}]`);
      });
      collectNps(fields);
      const pageDescription = plainText(getValue(page, "description", "msfp_description")) || undefined;
      sections.push(
        makeSection(
          safeSlug(`page_${text(getValue(page, "id", "msfp_sectionid")) || pageIndex + 1}`, `page-${pageIndex + 1}`),
          plainText(getValue(page, "title", "name", "label", "msfp_name")) || `Page ${pageIndex + 1}`,
          fields,
          pageDescription ? { description: pageDescription } : {},
        ),
      );
    }
  } else {
    const rawQuestions = asArray(getValue(root, "questions", "msfp_questions")).filter(isRecord);
    const fields = rawQuestions.map((rawQuestion, questionIndex) => {
      const key = makeFieldKey(
        text(getValue(rawQuestion, "id", "msfp_questionid", "key", "name")) || `q${questionIndex + 1}`,
        usedKeys,
        "question",
      );
      return mapDynamicsQuestion(ctx, rawQuestion, key, `questions[${questionIndex}]`);
    });
    collectNps(fields);
    sections.push(makeSection("questions", "Questions", fields));
  }
  if (sections.length === 0 || sections.every((section) => section.fields.length === 0)) {
    importerIssue(ctx, "dynamics-customer-voice-no-questions", "Dynamics 365 Customer Voice export did not include any importable questions.");
  }
  if (getValue(root, "settings", "distribution", "branding", "personalization", "variables", "surveySettings") !== undefined) {
    importerIssue(
      ctx,
      "dynamics-settings-preserved",
      "Dynamics 365 Customer Voice distribution/branding/personalization/settings were preserved in extensions; configure CrownForms access/theme/piping separately.",
      "settings",
    );
  }
  if (getValue(root, "scoring", "score", "scoreModel") !== undefined) {
    importerIssue(
      ctx,
      "dynamics-scoring-preserved",
      "Dynamics 365 Customer Voice survey scoring configuration was preserved in extensions; map it to the shared survey scoring capability if needed.",
      "scoring",
    );
  }
  const form = makeBaseForm({
    id: safeSlug(formId, "customer-voice-survey"),
    name: text(getValue(root, "name", "title", "msfp_name")) || title,
    title,
    ...(description ? { description } : {}),
    sections,
  });
  const result = finalizeImportedForm(ctx, form, { sourceId: formId, sourceName: title, extensionKey: "dynamicscustomervoice" });
  const existingExtensions = isRecord(result.form.metadata?.extensions) ? result.form.metadata!.extensions! : {};
  const existing = isRecord(existingExtensions.dynamicscustomervoice) ? existingExtensions.dynamicscustomervoice : {};
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      dynamicscustomervoice: {
        ...existing,
        formId,
        ...(language ? { language } : {}),
        ...(getValue(root, "settings", "distribution", "branding", "personalization", "variables", "surveySettings") !== undefined
          ? {
              settings: {
                ...(getValue(root, "settings") !== undefined ? { settings: getValue(root, "settings") } : {}),
                ...(getValue(root, "distribution") !== undefined ? { distribution: getValue(root, "distribution") } : {}),
                ...(getValue(root, "branding") !== undefined ? { branding: getValue(root, "branding") } : {}),
                ...(getValue(root, "personalization") !== undefined ? { personalization: getValue(root, "personalization") } : {}),
                ...(getValue(root, "variables") !== undefined ? { variables: getValue(root, "variables") } : {}),
              },
            }
          : {}),
        ...(getValue(root, "scoring", "score", "scoreModel") !== undefined ? { scoring: getValue(root, "scoring", "score", "scoreModel") } : {}),
        rawPages,
        raw: root,
      },
    },
  };
  result.form = withSurveyNpsFields(result.form, npsFields);
  return result;
}
