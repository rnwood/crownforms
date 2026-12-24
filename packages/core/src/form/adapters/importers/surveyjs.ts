import type { ConversionResult, FormChoice, FormDefinition, FormField, FormSection } from "../../model/types";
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
  normalizeChoices,
  safeSlug,
  text,
  translateBracedExpression,
  type ImporterContext,
} from "./common";

function looksLikeSurveyJs(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const survey = isRecord(value.survey) ? value.survey : value;
  if (Array.isArray(survey.pages) && survey.pages.some((page) => isRecord(page) && Array.isArray(page.elements))) return true;
  if (Array.isArray(survey.elements) && survey.elements.some((element) => isRecord(element) && typeof element.type === "string")) return true;
  return false;
}

export { looksLikeSurveyJs };

function surveySource(input: unknown): Record<string, unknown> {
  if (!isRecord(input)) return {};
  return isRecord(input.survey) ? input.survey : input;
}

function collectKeys(elements: unknown[], keyBySource: Map<string, string>, usedKeys: Set<string>, prefix = ""): void {
  for (const raw of elements) {
    if (!isRecord(raw)) continue;
    const sourceName = text(raw.name);
    const compositeName = prefix && sourceName ? `${prefix}.${sourceName}` : sourceName;
    if (sourceName) {
      const fullSource = compositeName;
      if (!keyBySource.has(fullSource)) keyBySource.set(fullSource, makeFieldKey(sourceName, usedKeys, "field"));
      if (!keyBySource.has(sourceName)) keyBySource.set(sourceName, keyBySource.get(fullSource)!);
    }
    const type = text(raw.type);
    if (type === "panel" || type === "paneldynamic") {
      const children = type === "paneldynamic" ? asArray(raw.templateElements) : asArray(raw.elements);
      collectKeys(children, keyBySource, usedKeys, sourceName || prefix);
      if (type === "paneldynamic") {
        for (const item of asArray(raw.templateElements)) {
          if (isRecord(item) && text(item.name)) {
            const nestedSource = `${sourceName}.${text(item.name)}`;
            if (!keyBySource.has(nestedSource)) keyBySource.set(nestedSource, makeFieldKey(text(item.name), usedKeys, "item"));
          }
        }
      }
    } else if (type === "multipletext") {
      for (const item of asArray(raw.items)) {
        if (!isRecord(item) || !text(item.name)) continue;
        const nestedSource = `${sourceName}.${text(item.name)}`;
        if (!keyBySource.has(nestedSource)) keyBySource.set(nestedSource, makeFieldKey(text(item.name), usedKeys, "item"));
      }
    } else if (type === "matrixdynamic" || type === "matrixdropdown") {
      for (const column of asArray(raw.columns)) {
        if (!isRecord(column) || !text(column.name)) continue;
        const nestedSource = `${sourceName}.${text(column.name)}`;
        if (!keyBySource.has(nestedSource)) keyBySource.set(nestedSource, makeFieldKey(text(column.name), usedKeys, "column"));
      }
    } else if (type === "composite") {
      for (const item of asArray(raw.elements)) {
        if (!isRecord(item) || !text(item.name)) continue;
        const nestedSource = `${sourceName}.${text(item.name)}`;
        if (!keyBySource.has(nestedSource)) keyBySource.set(nestedSource, makeFieldKey(text(item.name), usedKeys, "item"));
      }
    }
  }
}

function mapQuestionType(rawType: string, raw: Record<string, unknown>): { type: FormField["type"]; warning?: string } {
  switch (rawType) {
    case "text": {
      const inputType = text(raw.inputType).toLowerCase();
      if (inputType === "email") return { type: "email" };
      if (inputType === "tel" || inputType === "phone") return { type: "phone" };
      if (inputType === "url") return { type: "url" };
      if (inputType === "password") return { type: "password" };
      return { type: "text" };
    }
    case "comment":
      return { type: "textarea" };
    case "email":
      return { type: "email" };
    case "phone":
      return { type: "phone" };
    case "url":
      return { type: "url" };
    case "password":
      return { type: "password" };
    case "number":
      return { type: "number" };
    case "range":
      return { type: "range" };
    case "rating":
      return { type: "rating" };
    case "ranking":
      return { type: "ranking" };
    case "radiogroup":
    case "imagepicker":
      return { type: bool(raw.multiSelect) ? "checkboxes" : "radio" };
    case "checkbox":
      return { type: asArray(raw.choices).length > 0 ? "checkboxes" : "checkbox" };
    case "boolean":
    case "switch":
      return { type: "checkbox" };
    case "dropdown":
    case "tagbox":
      return { type: "select" };
    case "signaturepad":
      return { type: "signature" };
    case "file":
    case "fileupload":
      return { type: "file" };
    case "imageupload":
      return { type: "image" };
    case "html":
      return { type: "html" };
    case "expression":
      return { type: "calculated" };
    case "paneldynamic":
      return { type: "repeater" };
    case "matrixdynamic":
      return { type: "repeater" };
    case "matrix":
    case "matrixdropdown":
      return { type: "matrix" };
    case "panel":
    case "multipletext":
    case "composite":
      return { type: "group" };
    default:
      return { type: "unknown", warning: `SurveyJS question type "${rawType}" is not supported natively and was preserved as an unknown field.` };
  }
}

function buildElementField(
  raw: Record<string, unknown>,
  ctx: ImporterContext,
  keyBySource: Map<string, string>,
  usedKeys: Set<string>,
  path: string,
  prefix = "",
): FormField {
  const sourceName = text(raw.name);
  const compositeSource = prefix && sourceName ? `${prefix}.${sourceName}` : sourceName;
  const key = keyBySource.get(compositeSource) ?? keyBySource.get(sourceName) ?? makeFieldKey(sourceName || "field", usedKeys, "field");
  const rawType = text(raw.type).toLowerCase() || "unknown";
  const mapped = mapQuestionType(rawType, raw);
  if (mapped.warning) importerIssue(ctx, "surveyjs-question-unsupported", mapped.warning, path);
  const label = text(raw.title) || sourceName || "Question";
  const field = baseField(key, mapped.type, label, {
    extensions: { surveyjs: { type: rawType, ...(sourceName ? { name: sourceName } : {}) } },
  });
  if (text(raw.description)) field.hint = text(raw.description);
  if (text(raw.placeholder)) field.placeholder = text(raw.placeholder);
  if (bool(raw.isRequired)) field.required = true;
  if (typeof raw.defaultValue === "string" || typeof raw.defaultValue === "number" || typeof raw.defaultValue === "boolean" || Array.isArray(raw.defaultValue)) {
    field.defaultValue = raw.defaultValue;
  }
  if (text(raw.defaultValueExpression)) {
    field.defaultValueExpression = translateBracedExpression(raw.defaultValueExpression, keyBySource, ctx, `${path}.defaultValueExpression`);
  }
  if (text(raw.visibleIf)) {
    field.visibleWhen = translateBracedExpression(raw.visibleIf, keyBySource, ctx, `${path}.visibleIf`);
  }
  if (text(raw.requiredIf)) {
    field.requiredWhen = translateBracedExpression(raw.requiredIf, keyBySource, ctx, `${path}.requiredIf`);
  }
  if (text(raw.enableIf)) {
    const enabled = translateBracedExpression(raw.enableIf, keyBySource, ctx, `${path}.enableIf`);
    if (enabled) field.readOnlyWhen = `!(${enabled})`;
  }
  if (raw.readOnly === true || raw.readOnly === "true") field.readOnly = true;
  if (text(raw.titleLocation) === "hidden") field.layout = { ...(field.layout ?? {}), labelPosition: "hidden" };

  const validation: NonNullable<FormField["validation"]> = {};
  const min = finiteNumber(raw.min);
  const max = finiteNumber(raw.max);
  if (min !== undefined) validation.min = min;
  if (max !== undefined) validation.max = max;
  const minLength = finiteNumber(raw.minLength ?? raw.minTextLength);
  const maxLength = finiteNumber(raw.maxLength ?? raw.maxTextLength);
  if (minLength !== undefined) validation.minLength = minLength;
  if (maxLength !== undefined) validation.maxLength = maxLength;
  if (text(raw.pattern)) {
    validation.pattern = text(raw.pattern);
    if (text(raw.patternMessage)) validation.patternMessage = text(raw.patternMessage);
  }
  if (text(raw.requiredErrorText)) field.requiredMessage = text(raw.requiredErrorText);
  if (Object.keys(validation).length > 0) field.validation = validation;

  if (rawType === "text" && text(raw.inputType) === "range") {
    field.type = "range";
    const rangeMin = finiteNumber(raw.min) ?? finiteNumber(raw.rateMin);
    const rangeMax = finiteNumber(raw.max) ?? finiteNumber(raw.rateMax);
    const rangeStep = finiteNumber(raw.step);
    field.range = {
      ...(rangeMin !== undefined ? { min: rangeMin } : {}),
      ...(rangeMax !== undefined ? { max: rangeMax } : {}),
      ...(rangeStep !== undefined ? { step: rangeStep } : {}),
    };
  }
  if (mapped.type === "range") {
    field.range = {
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max: max } : {}),
      ...(finiteNumber(raw.step) !== undefined ? { step: finiteNumber(raw.step) } : {}),
    };
  }
  if (mapped.type === "rating") {
    const rateMin = finiteNumber(raw.rateMin) ?? finiteNumber(raw.min);
    const rateMax = finiteNumber(raw.rateMax) ?? finiteNumber(raw.max);
    field.rating = {
      ...(rateMin !== undefined ? { min: rateMin } : {}),
      ...(rateMax !== undefined ? { max: rateMax } : {}),
      ...(text(raw.rateType) === "labels" || text(raw.rateType) === "stars" ? { icon: "star" as const } : {}),
    };
  }
  if (mapped.type === "radio" || mapped.type === "checkboxes" || mapped.type === "select" || mapped.type === "ranking") {
    let choices: FormChoice[] = normalizeChoices(raw.choices, ctx, `${path}.choices`);
    if (rawType === "imagepicker" && choices.length === 0) choices = normalizeChoices(raw.choices, ctx, `${path}.choices`);
    if (text(raw.choicesByUrl) || isRecord(raw.choicesByUrl)) {
      const source = isRecord(raw.choicesByUrl) ? text(raw.choicesByUrl.url) : text(raw.choicesByUrl);
      if (source) {
        field.lookup = { ...(field.lookup ?? {}), source };
        importerIssue(ctx, "surveyjs-choices-by-url", "choicesByUrl was converted to a lookup descriptor; configure a host data source/alias for it.", `${path}.choicesByUrl`);
      }
    }
    if (choices.length > 0) field.options = choices;
    if (mapped.type === "select" && rawType === "tagbox") field.multiple = true;
    if (mapped.type === "checkboxes" || mapped.type === "select") field.multiple = mapped.type === "checkboxes" || bool(raw.multiSelect) || rawType === "tagbox";
    if (bool(raw.showOtherItem)) field.allowOther = true;
    if (text(raw.otherText)) field.otherLabel = text(raw.otherText);
    if (bool(raw.showNoneItem) && rawType === "radiogroup") {
      importerIssue(ctx, "surveyjs-none-item", "SurveyJS 'None' choice was preserved in extensions; it has no dedicated common-format flag.", `${path}.showNoneItem`);
    }
    if (text(raw.choicesOrder)) {
      field.extensions = { ...(field.extensions ?? {}), surveyjs: { ...(isRecord(field.extensions?.surveyjs) ? field.extensions.surveyjs : {}), choicesOrder: raw.choicesOrder } };
    }
  }
  if (mapped.type === "checkbox") field.allowOther = false;
  if (mapped.type === "signature") {
    field.signature = { ...(finiteNumber(raw.height) ? { height: finiteNumber(raw.height) } : {}) };
    if (bool(raw.needSignaturePadPlaceholder)) field.placeholder = text(raw.signaturePlaceholder);
  }
  if (mapped.type === "file" || mapped.type === "image") {
    if (bool(raw.allowMultiple)) field.multiple = true;
    if (finiteNumber(raw.maxSize) !== undefined) {
      field.validation = { ...(field.validation ?? {}), maxFileSizeMb: finiteNumber(raw.maxSize)! > 1024 * 1024 ? Math.round(finiteNumber(raw.maxSize)! / 1024 / 1024) : finiteNumber(raw.maxSize) };
    }
    if (text(raw.acceptedTypes)) {
      field.validation = { ...(field.validation ?? {}), accept: text(raw.acceptedTypes).split(",").map((item) => item.trim()).filter(Boolean) };
    }
    if (mapped.type === "image") field.image = { ...(field.image ?? {}), ...(bool(raw.allowMultiple) ? { multiple: true } : {}) };
  }
  if (mapped.type === "html") {
    field.content = text(raw.html) || text(raw.content);
    if (!field.content) field.content = `<p>${label}</p>`;
  }
  if (mapped.type === "calculated") {
    field.formula = translateBracedExpression(raw.expression, keyBySource, ctx, `${path}.expression`) ?? "''";
    field.readOnly = true;
    field.hidden = true;
  }
  if (mapped.type === "group") {
    if (rawType === "multipletext") {
      field.children = asArray(raw.items)
        .map((item, index) => {
          if (!isRecord(item)) return null;
          const itemName = text(item.name) || `item${index + 1}`;
          const itemSource = `${sourceName}.${itemName}`;
          const itemKey = keyBySource.get(itemSource) ?? makeFieldKey(itemName, usedKeys, "item");
          const child = baseField(itemKey, text(item.inputType) === "number" ? "number" : "text", text(item.title) || itemName);
          if (text(item.placeholder)) child.placeholder = text(item.placeholder);
          if (text(item.inputType) === "email") child.type = "email";
          if (text(item.inputType) === "url") child.type = "url";
          return child;
        })
        .filter((item): item is FormField => item !== null);
    } else if (rawType === "composite") {
      field.children = asArray(raw.elements)
        .filter(isRecord)
        .map((child, index) => buildElementField(child, ctx, keyBySource, usedKeys, `${path}.elements[${index}]`, `${sourceName}`));
    } else {
      field.children = asArray(raw.elements)
        .filter(isRecord)
        .map((child, index) => buildElementField(child, ctx, keyBySource, usedKeys, `${path}.elements[${index}]`, `${sourceName}`));
    }
    if (!field.label) field.label = sourceName || "Group";
  }
  if (mapped.type === "repeater") {
    if (rawType === "paneldynamic") {
      field.children = asArray(raw.templateElements)
        .filter(isRecord)
        .map((child, index) => buildElementField(child, ctx, keyBySource, usedKeys, `${path}.templateElements[${index}]`, `${sourceName}`));
    } else {
      field.children = asArray(raw.columns)
        .filter(isRecord)
        .map((column, index) => {
          const columnName = text(column.name) || `column${index + 1}`;
          const itemSource = `${sourceName}.${columnName}`;
          const itemKey = keyBySource.get(itemSource) ?? makeFieldKey(columnName, usedKeys, "column");
          return baseField(itemKey, "text", text(column.title) ?? columnName);
        });
    }
    if (!field.children || field.children.length === 0) {
      field.children = [baseField(`${key}_item`, "text", "Item")];
    }
    if (finiteNumber(raw.minPanelCount ?? raw.minRowCount ?? raw.minRowCount) !== undefined) {
      field.minItems = finiteNumber(raw.minPanelCount ?? raw.minRowCount);
    }
    if (finiteNumber(raw.maxPanelCount ?? raw.maxRowCount) !== undefined) {
      field.maxItems = finiteNumber(raw.maxPanelCount ?? raw.maxRowCount);
    }
  }
  if (mapped.type === "matrix") {
    const rows = normalizeChoices(raw.rows, ctx, `${path}.rows`);
    let columns = normalizeChoices(raw.columns, ctx, `${path}.columns`);
    if (columns.length === 0) {
      // matrixdropdown columns may use { name, title, choices } rather than { value, text }
      columns = normalizeChoices(
        asArray(raw.columns).map((column) => {
          if (!isRecord(column)) return column;
          return { value: text(column.name), text: text(column.title) || text(column.name) };
        }),
        ctx,
        `${path}.columns`,
      );
    }
    field.matrix = { rows, columns, multiple: bool(raw.multiple) };
    if (rows.length === 0 || columns.length === 0) {
      importerIssue(ctx, "surveyjs-matrix-incomplete", "SurveyJS matrix has no rows or columns; rendered as an empty matrix.", path);
    }
  }
  if (mapped.type === "unknown") {
    field.extensions = { ...(field.extensions ?? {}), surveyjs: { ...(isRecord(field.extensions?.surveyjs) ? field.extensions.surveyjs : {}), raw } };
  }
  return field;
}

function convertPage(
  page: unknown,
  index: number,
  ctx: ImporterContext,
  keyBySource: Map<string, string>,
  usedKeys: Set<string>,
  sourcePageCount: number,
): FormSection {
  const record = asRecord(page);
  const title = text(record.title) || text(record.name) || `Page ${index + 1}`;
  const elements = asArray(record.elements).filter(isRecord);
  const fields = elements.map((element, elementIndex) =>
    buildElementField(element, ctx, keyBySource, usedKeys, `pages[${index}].elements[${elementIndex}]`),
  );
  const visibleWhen = translateBracedExpression(record.visibleIf, keyBySource, ctx, `pages[${index}].visibleIf`);
  const section = makeSection(`page-${index + 1}`, title || (sourcePageCount > 1 ? `Page ${index + 1}` : "Form"), fields, {
    ...(text(record.description) ? { description: text(record.description) } : {}),
    ...(visibleWhen ? { visibleWhen } : {}),
  });
  return section;
}

export function convertSurveyJs(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("surveyjs", options);
  const survey = surveySource(input);
  const pages: unknown[] = asArray(survey.pages).length > 0 ? asArray(survey.pages) : [{ title: text(survey.title) || "Form", elements: asArray(survey.elements) }];
  const keyBySource = new Map<string, string>();
  const usedKeys = new Set<string>();
  for (const page of pages) {
    const record = asRecord(page);
    collectKeys(asArray(record.elements), keyBySource, usedKeys);
  }
  const sections = pages.map((page, index) => convertPage(page, index, ctx, keyBySource, usedKeys, pages.length));
  const title = text(survey.title) || text(survey.name) || "Imported SurveyJS form";
  const id = text(survey.id) || `surveyjs-${safeSlug(title)}`;
  const form = makeBaseForm({
    id,
    name: text(survey.name) || title,
    title,
    ...(text(survey.description) ? { description: text(survey.description) } : {}),
    sections,
  });
  form.metadata = {
    ...(form.metadata ?? {}),
    extensions: {
      surveyjs: {
        ...(survey.locale ? { locale: survey.locale } : {}),
        ...(asArray(survey.calculatedValues).length > 0 ? { calculatedValues: survey.calculatedValues } : {}),
        ...(asArray(survey.triggers).length > 0 ? { triggers: survey.triggers } : {}),
        ...(survey.translations ? { translations: survey.translations } : {}),
      },
    },
  };
  if (asArray(survey.calculatedValues).length > 0) {
    importerIssue(ctx, "surveyjs-calculated-values", "SurveyJS calculatedValues were preserved in extensions; convert them to calculated fields or flow actions as needed.");
  }
  if (asArray(survey.triggers).length > 0) {
    importerIssue(ctx, "surveyjs-triggers", "SurveyJS triggers were preserved in extensions; they are not executed by the common runtime.");
  }
  if (survey.translations) {
    importerIssue(ctx, "surveyjs-translations", "SurveyJS translations were preserved in extensions; the common runtime does not execute SurveyJS translation mechanics.");
  }
  return finalizeImportedForm(ctx, form, { sourceId: id, sourceName: title, extensionKey: "surveyjs" });
}
