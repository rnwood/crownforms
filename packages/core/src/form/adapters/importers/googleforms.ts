import type { ConversionResult, FormDefinition, FormField, FormChoice, FormSection } from "../../model/types";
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
  type ImporterContext,
} from "./common";

function looksLikeGoogleForms(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const candidate = isRecord(value.form) ? value.form : value;
  return Array.isArray(candidate.items) && (isRecord(candidate.info) || typeof candidate.formId === "string");
}

export { looksLikeGoogleForms };

function googleChoiceOptions(rawQuestion: Record<string, unknown>, ctx: ImporterContext, path: string): { choices: FormChoice[]; allowOther: boolean } {
  const choiceQuestion = asRecord(rawQuestion.choiceQuestion);
  const options = asArray(choiceQuestion.options).filter(isRecord);
  let allowOther = false;
  const normalized = options
    .filter((option) => {
      if (bool(option.isOther)) {
        allowOther = true;
        return false;
      }
      return true;
    })
    .map((option) => ({ value: text(option.value), label: text(option.value), ...(bool(option.isOther) ? { disabled: true } : {}) }))
    .filter((option) => option.value !== "");
  const choices = normalizeChoices(normalized, ctx, path);
  return { choices, allowOther };
}

function convertGoogleQuestionItem(rawItem: Record<string, unknown>, ctx: ImporterContext, usedKeys: Set<string>, path: string): FormField | null {
  const questionItem = asRecord(rawItem.questionItem);
  const question = asRecord(questionItem.question);
  const sourceName = text(rawItem.title) || text(question.questionId) || "question";
  const key = makeFieldKey(sourceName, usedKeys, "field");
  const label = text(rawItem.title) || sourceName;
  const field = baseField(key, "text", label, { extensions: { googleforms: { itemId: rawItem.itemId, questionId: question.questionId } } });
  if (text(rawItem.description)) field.hint = text(rawItem.description);
  if (bool(question.required)) field.required = true;

  if (isRecord(question.choiceQuestion)) {
    const choiceQuestion = asRecord(question.choiceQuestion);
    const type = text(choiceQuestion.type).toUpperCase();
    const { choices, allowOther } = googleChoiceOptions(question, ctx, `${path}.choiceQuestion`);
    field.type = type === "CHECKBOX" ? "checkboxes" : type === "DROP_DOWN" ? "select" : "radio";
    if (choices.length > 0) field.options = choices;
    if (field.type === "checkboxes") field.multiple = true;
    if (allowOther) field.allowOther = true;
  } else if (isRecord(question.textQuestion)) {
    field.type = bool(asRecord(question.textQuestion).paragraph) ? "textarea" : "text";
  } else if (isRecord(question.scaleQuestion)) {
    const scale = asRecord(question.scaleQuestion);
    const low = finiteNumber(scale.low) ?? 1;
    const high = finiteNumber(scale.high) ?? 5;
    const labels: string[] = [];
    for (let score = low; score <= high; score += 1) {
      if (score === low && text(scale.lowLabel)) labels.push(text(scale.lowLabel));
      else if (score === high && text(scale.highLabel)) labels.push(text(scale.highLabel));
      else labels.push("");
    }
    field.type = "rating";
    field.rating = { min: low, max: high, icon: "number", labels };
  } else if (isRecord(question.dateQuestion)) {
    const dateQuestion = asRecord(question.dateQuestion);
    field.type = bool(dateQuestion.includeTime) ? "datetime" : "date";
    if (dateQuestion.includeYear === false) {
      field.extensions = { ...(field.extensions ?? {}), googleforms: { ...(isRecord(field.extensions?.googleforms) ? field.extensions.googleforms : {}), includeYear: false } };
    }
  } else if (isRecord(question.timeQuestion)) {
    field.type = "time";
  } else if (isRecord(question.fileUploadQuestion)) {
    field.type = "file";
    const upload = asRecord(question.fileUploadQuestion);
    const folder = text(upload.folderId);
    if (folder) {
      field.extensions = { ...(field.extensions ?? {}), googleforms: { ...(isRecord(field.extensions?.googleforms) ? field.extensions.googleforms : {}), folderId: folder } };
    }
    importerIssue(ctx, "googleforms-file-folder", "Google Forms upload destination folder metadata was preserved; uploads use the CrownForms host upload adapter.", `${path}.fileUploadQuestion`);
  } else if (isRecord(question.rowQuestion)) {
    // A row question is only valid inside a question group; handle defensively as text.
    field.type = "text";
  } else {
    field.type = "unknown";
    importerIssue(ctx, "googleforms-question-unsupported", "Unsupported Google Forms question type was preserved as an unknown field.", path);
    field.extensions = { ...(field.extensions ?? {}), googleforms: { ...(isRecord(field.extensions?.googleforms) ? field.extensions.googleforms : {}), rawQuestion: question } };
  }
  return field;
}

function convertGoogleGroupItem(rawItem: Record<string, unknown>, ctx: ImporterContext, usedKeys: Set<string>, path: string): FormField {
  const group = asRecord(rawItem.questionGroupItem);
  const grid = asRecord(group.grid);
  const columns = asRecord(grid.columns);
  const columnType = text(columns.type).toUpperCase();
  const columnOptions = asArray(columns.options).filter(isRecord).map((option) => ({ value: text(option.value), label: text(option.value) })).filter((option) => option.value !== "");
  const rows = asArray(group.questions)
    .filter(isRecord)
    .map((question, index) => ({
      value: `row${index + 1}`,
      label: text(asRecord(question.rowQuestion).title) || `Row ${index + 1}`,
    }));
  const title = text(rawItem.title) || "Grid";
  const key = makeFieldKey(title, usedKeys, "grid");
  const field = baseField(key, "matrix", title, {
    extensions: { googleforms: { itemId: rawItem.itemId, groupType: columnType } },
  });
  if (text(rawItem.description)) field.hint = text(rawItem.description);
  if (bool(group.required) || bool(rawItem.required)) field.required = true;
  field.matrix = {
    rows,
    columns: normalizeChoices(columnOptions, ctx, `${path}.grid.columns.options`),
    multiple: columnType === "CHECKBOX",
  };
  if (rows.length === 0 || columnOptions.length === 0) {
    importerIssue(ctx, "googleforms-grid-incomplete", "Google Forms grid has no rows or columns.", path);
  }
  return field;
}

export function convertGoogleForms(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("googleforms", options);
  const source = isRecord(input) && isRecord(input.form) ? input.form : asRecord(input);
  const info = asRecord(source.info);
  const title = text(info.title) || "Imported Google Form";
  const id = text(source.formId) || `googleforms-${safeSlug(title)}`;
  const usedKeys = new Set<string>();
  const rawItems = asArray(source.items).filter(isRecord);
  const sections: FormSection[] = [];
  let currentFields: FormField[] = [];
  let pageNumber = 1;
  const pushSection = (): void => {
    if (currentFields.length === 0 && sections.length > 0) return;
    sections.push(makeSection(`page-${pageNumber}`, pageNumber === 1 ? title : `Page ${pageNumber}`, currentFields));
    currentFields = [];
    pageNumber += 1;
  };
  for (let index = 0; index < rawItems.length; index += 1) {
    const item = rawItems[index]!;
    if (item.pageBreakItem) {
      pushSection();
      const pageBreak = asRecord(item.pageBreakItem);
      if (text(pageBreak.title)) {
        // Google Forms page break items do not normally carry a title, but keep one if present.
        currentFields.push(baseField(makeFieldKey(`page-${pageNumber}-heading`, usedKeys), "heading", text(pageBreak.title)));
      }
      continue;
    }
    const path = `items[${index}]`;
    if (item.questionItem) {
      const field = convertGoogleQuestionItem(item, ctx, usedKeys, path);
      if (field) currentFields.push(field);
    } else if (item.questionGroupItem) {
      currentFields.push(convertGoogleGroupItem(item, ctx, usedKeys, path));
    } else if (item.textItem || item.imageItem || item.videoItem) {
      const kind = item.textItem ? "text" : item.imageItem ? "image" : "video";
      importerIssue(ctx, "googleforms-media-preserved", `Google Forms ${kind} item was preserved as static content with a warning.`, path);
      const contentParts = [text(item.title), text(asRecord(item.textItem ?? item.imageItem ?? item.videoItem).description)].filter(Boolean);
      if (contentParts.length > 0) currentFields.push(baseField(makeFieldKey(`content-${index + 1}`, usedKeys), "static", text(item.title) || kind, { content: contentParts.join("\n\n") }));
    }
  }
  pushSection();
  if (sections.length === 0) sections.push(makeSection("page-1", title, []));
  const form = makeBaseForm({
    id,
    name: text(info.documentTitle) || title,
    title,
    ...(text(info.description) ? { description: text(info.description) } : {}),
    sections,
  });
  form.metadata = {
    ...(form.metadata ?? {}),
    extensions: {
      googleforms: {
        ...(source.settings ? { settings: source.settings } : {}),
        ...(source.linkedSheetId ? { linkedSheetId: source.linkedSheetId } : {}),
        ...(source.responderUri ? { responderUri: source.responderUri } : {}),
      },
    },
  };
  if (asRecord(source.settings).quizSettings) {
    importerIssue(ctx, "googleforms-quiz-preserved", "Google Forms quiz settings were preserved in extensions; grading/scoring is not executed automatically.");
  }
  return finalizeImportedForm(ctx, form, { sourceId: id, sourceName: title, extensionKey: "googleforms" });
}
