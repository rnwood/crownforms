import { withSurveyNpsFields } from "../../survey";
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
  type ImporterContext,
} from "./common";

function microsoftRoot(input: unknown): Record<string, unknown> {
  const record = asRecord(input);
  if (isRecord(record.form)) return record.form;
  if (isRecord(record.data)) return record.data;
  return record;
}

/** Does this look like a Microsoft Forms API/Graph-style or authored JSON export? */
export function looksLikeMicrosoftForms(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const root = microsoftRoot(value);
  const questions = asArray(root.questions).filter(isRecord);
  if (questions.length === 0) {
    // Empty Microsoft Forms exports still carry identifying keys.
    return (
      (typeof root.formId === "string" || typeof root.formsId === "string") &&
      (Array.isArray(root.questions) || Array.isArray(root.sections))
    );
  }
  if (Array.isArray(root.fields) || Array.isArray(root.components) || Array.isArray(root.elements) || Array.isArray(root.pages)) {
    return false;
  }
  const knownTypes = new Set([
    "choice",
    "text",
    "rating",
    "nps",
    "netpromoterscore",
    "date",
    "datetime",
    "time",
    "ranking",
    "likert",
    "fileupload",
    "file",
    "matrix",
    "number",
    "email",
    "url",
    "longanswer",
    "shortanswer",
    "dropdown",
    "multipleselect",
    "checkbox",
  ]);
  return questions.every(
    (question) =>
      typeof question.question === "string" ||
      typeof question.title === "string" ||
      typeof question.text === "string" ||
      knownTypes.has(text(question.type).toLowerCase()),
  );
}

function microsoftChoices(raw: unknown, ctx: ImporterContext, path: string): FormChoice[] {
  if (Array.isArray(raw) && raw.every((item) => typeof item === "string" || typeof item === "number")) {
    return raw.map((item) => ({ label: String(item), value: String(item) }));
  }
  return normalizeChoices(raw, ctx, path);
}

function mapMicrosoftType(rawType: string): FormField["type"] {
  switch (rawType.toLowerCase()) {
    case "text":
    case "shortanswer":
    case "short_answer":
    case "textinput":
      return "text";
    case "longanswer":
    case "long_answer":
    case "multiline":
    case "textarea":
      return "textarea";
    case "number":
    case "numeric":
      return "number";
    case "email":
      return "email";
    case "phone":
    case "telephone":
      return "phone";
    case "url":
    case "website":
      return "url";
    case "password":
      return "password";
    case "date":
      return "date";
    case "datetime":
    case "datetimeinput":
      return "datetime";
    case "time":
      return "time";
    case "rating":
    case "starrating":
      return "rating";
    case "nps":
    case "netpromoterscore":
    case "net_promoter_score":
      return "rating";
    case "choice":
    case "singlechoice":
    case "single_choice":
      return "radio";
    case "multiplechoice":
    case "multipleselect":
    case "multiselect":
    case "multipleselection":
    case "multiple_select":
    case "checkbox":
    case "checkboxes":
      return "checkboxes";
    case "dropdown":
    case "select":
    case "dropdownlist":
      return "select";
    case "ranking":
    case "rank":
    case "order":
      return "ranking";
    case "likert":
    case "likertscale":
    case "matrix":
    case "grid":
      return "matrix";
    case "fileupload":
    case "file_upload":
    case "file":
    case "attachment":
      return "file";
    case "imageupload":
    case "image":
      return "image";
    case "signature":
      return "signature";
    case "range":
    case "slider":
      return "range";
    case "address":
      return "address";
    default:
      return "unknown";
  }
}

const DEFAULT_LIKERT_COLUMNS = ["Strongly disagree", "Disagree", "Neutral", "Agree", "Strongly agree"];

function convertMicrosoftQuestion(
  raw: Record<string, unknown>,
  ctx: ImporterContext,
  usedKeys: Set<string>,
  path: string,
): FormField | null {
  const sourceName = text(raw.question) || text(raw.title) || text(raw.text) || text(raw.id) || text(raw.name) || "question";
  const typeRaw = text(raw.type) || "text";
  let type = mapMicrosoftType(typeRaw);
  const multiple = bool(raw.multipleAnswers) || bool(raw.multipleSelection) || bool(raw.allowMultiple) || bool(raw.multiple);
  if (type === "radio" && multiple) type = "checkboxes";
  if (type === "select" && multiple) type = "checkboxes";
  const key = makeFieldKey(text(raw.name) || text(raw.id) || sourceName, usedKeys, "field");
  const label = text(raw.question) || text(raw.title) || text(raw.text) || sourceName;
  const field = baseField(key, type, label, {
    extensions: {
      microsoftforms: {
        type: typeRaw,
        ...(text(raw.id) ? { id: text(raw.id) } : {}),
      },
    },
  });
  if (text(raw.subtitle)) field.hint = text(raw.subtitle);
  else if (text(raw.description)) field.hint = text(raw.description);
  else if (text(raw.helpText)) field.hint = text(raw.helpText);
  if (text(raw.placeholder)) field.placeholder = text(raw.placeholder);
  if (bool(raw.required)) field.required = true;
  if (bool(raw.allowOther) || bool(raw.otherOption) || bool(raw.hasOtherOption)) field.allowOther = true;
  if (text(raw.otherLabel)) field.otherLabel = text(raw.otherLabel);
  if (raw.defaultValue !== undefined && (typeof raw.defaultValue === "string" || typeof raw.defaultValue === "number" || typeof raw.defaultValue === "boolean")) {
    field.defaultValue = raw.defaultValue;
  }
  const validate = asRecord(raw.validation);
  const validation: NonNullable<FormField["validation"]> = {};
  const min = finiteNumber(raw.min ?? validate.min);
  const max = finiteNumber(raw.max ?? validate.max);
  const minLength = finiteNumber(raw.minLength ?? validate.minLength);
  const maxLength = finiteNumber(raw.maxLength ?? validate.maxLength);
  if (min !== undefined) validation.min = min;
  if (max !== undefined) validation.max = max;
  if (minLength !== undefined) validation.minLength = minLength;
  if (maxLength !== undefined) validation.maxLength = maxLength;
  if (text(validate.pattern) || text(raw.pattern)) validation.pattern = text(validate.pattern) || text(raw.pattern);
  if (Object.keys(validation).length > 0) field.validation = validation;

  const choicesSource = raw.choices ?? raw.options ?? raw.answers ?? raw.values;
  if (type === "radio" || type === "checkboxes" || type === "select" || type === "ranking") {
    const choices = microsoftChoices(choicesSource, ctx, `${path}.choices`);
    if (choices.length > 0) field.options = choices;
    if (type === "checkboxes") field.multiple = true;
  }
  if (type === "rating") {
    const ratingScale = asRecord(raw.ratingScale);
    const isNps = /netpromoter|nps/i.test(typeRaw);
    const ratingLabels = raw.labels ?? raw.ratingLabels;
    field.rating = isNps
      ? { min: 0, max: 10, icon: "number", ...(Array.isArray(ratingLabels) ? { labels: ratingLabels.map((item) => text(item)).filter(Boolean) } : {}) }
      : {
          min: finiteNumber(raw.min ?? ratingScale.min) ?? 1,
          max: finiteNumber(raw.max ?? ratingScale.max) ?? 5,
          icon: /star/i.test(text(raw.icon) || typeRaw) ? "star" : "number",
          ...(Array.isArray(ratingLabels) ? { labels: ratingLabels.map((item) => text(item)).filter(Boolean) } : {}),
        };
  }
  if (type === "range") {
    field.range = {
      min: finiteNumber(raw.min) ?? 0,
      max: finiteNumber(raw.max) ?? 100,
      ...(finiteNumber(raw.step) !== undefined ? { step: finiteNumber(raw.step) } : {}),
    };
  }
  if (type === "matrix") {
    const isLikert = /likert/i.test(typeRaw);
    const rawRows = raw.rows ?? raw.statements ?? raw.questions ?? (isLikert ? choicesSource : undefined);
    const rawColumns = raw.columns ?? raw.scale ?? raw.ratings;
    const rows =
      Array.isArray(rawRows) && rawRows.every((item) => typeof item === "string" || typeof item === "number")
        ? rawRows.map((item) => ({ value: String(item), label: String(item) }))
        : normalizeChoices(rawRows, ctx, `${path}.rows`);
    let columns =
      Array.isArray(rawColumns) && rawColumns.every((item) => typeof item === "string" || typeof item === "number")
        ? rawColumns.map((item) => ({ value: String(item), label: String(item) }))
        : normalizeChoices(rawColumns, ctx, `${path}.columns`);
    if (columns.length === 0 && isLikert) columns = DEFAULT_LIKERT_COLUMNS.map((label) => ({ label, value: label }));
    field.matrix = { rows: rows.length > 0 ? rows : [{ label: "Item 1", value: "item1" }], columns, multiple: bool(raw.multipleAnswers) || bool(raw.multiple) };
    if (rows.length === 0) {
      importerIssue(ctx, "microsoftforms-matrix-rows", `Microsoft Forms matrix "${label}" had no rows; add rows after import.`, path);
    }
  }
  if (type === "file" || type === "image") {
    if (bool(raw.multiple) || bool(raw.allowMultipleFiles)) field.multiple = true;
    const accept = raw.allowedFileTypes ?? raw.allowedExtensions;
    if (Array.isArray(accept) && accept.length > 0) {
      field.validation = { ...(field.validation ?? {}), accept: accept.map((item) => text(item)).filter(Boolean) };
    }
    if (finiteNumber(raw.maxFileSizeMb) !== undefined) {
      field.validation = { ...(field.validation ?? {}), maxFileSizeMb: finiteNumber(raw.maxFileSizeMb) };
    }
    if (type === "image" && bool(raw.cameraOnly)) field.image = { camera: true, multiple: field.multiple === true };
  }
  if (type === "address") {
    field.address = {
      fields: [
        { key: "line1", label: "Address line 1", required: field.required, autocomplete: "address-line1" },
        { key: "line2", label: "Address line 2", autocomplete: "address-line2" },
        { key: "city", label: "Town or city", required: field.required, autocomplete: "address-level2" },
        { key: "postcode", label: "Postcode", required: field.required, autocomplete: "postal-code" },
        { key: "country", label: "Country", autocomplete: "country-name" },
      ],
    };
  }
  if (type === "unknown") {
    importerIssue(
      ctx,
      "microsoftforms-question-unsupported",
      `Microsoft Forms question type "${typeRaw}" is not supported natively and was preserved as an unknown field.`,
      path,
    );
    field.extensions = { microsoftforms: { ...(isRecord(field.extensions?.microsoftforms) ? field.extensions.microsoftforms : {}), raw } };
  }
  if (raw.branching !== undefined || raw.branchingLogic !== undefined || raw.logic !== undefined) {
    importerIssue(ctx, "microsoftforms-branching-preserved", `Branching logic on "${label}" was preserved in extensions; recreate it as a Crown visibleWhen condition.`, path);
    field.extensions = {
      ...(field.extensions ?? {}),
      microsoftforms: {
        ...(isRecord(field.extensions?.microsoftforms) ? field.extensions.microsoftforms : {}),
        branching: raw.branching ?? raw.branchingLogic ?? raw.logic,
      },
    };
  }
  if (raw.correctAnswer !== undefined || raw.points !== undefined) {
    importerIssue(ctx, "microsoftforms-quiz-preserved", `Quiz answer/scoring data on "${label}" was preserved in extensions; quiz grading is not executed.`, path);
    field.extensions = {
      ...(field.extensions ?? {}),
      microsoftforms: {
        ...(isRecord(field.extensions?.microsoftforms) ? field.extensions.microsoftforms : {}),
        ...(raw.correctAnswer !== undefined ? { correctAnswer: raw.correctAnswer } : {}),
        ...(raw.points !== undefined ? { points: raw.points } : {}),
      },
    };
  }
  return field;
}

export function convertMicrosoftForms(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("microsoftforms", options);
  const root = microsoftRoot(input);
  const title = text(root.title) || text(root.name) || "Imported Microsoft Forms form";
  const id = text(root.formId) || text(root.formsId) || text(root.id) || `microsoftforms-${safeSlug(title)}`;
  const usedKeys = new Set<string>();
  const sections: FormSection[] = [];
  const containerPages = asArray(root.sections ?? root.pages).filter(isRecord);
  if (containerPages.length > 0) {
    for (const [index, page] of containerPages.entries()) {
      const questions = asArray(page.questions ?? page.items).filter(isRecord);
      const fields: FormField[] = [];
      for (const [questionIndex, question] of questions.entries()) {
        const field = convertMicrosoftQuestion(question, ctx, usedKeys, `sections[${index}].questions[${questionIndex}]`);
        if (field) fields.push(field);
      }
      sections.push(
        makeSection(
          text(page.id) || `section-${index + 1}`,
          text(page.title) || text(page.name) || `Page ${index + 1}`,
          fields,
          { ...(text(page.description) ? { description: text(page.description) } : {}) },
        ),
      );
    }
  }
  const rootQuestions = asArray(root.questions).filter(isRecord);
  if (sections.length === 0) {
    const fields: FormField[] = [];
    for (const [index, question] of rootQuestions.entries()) {
      const field = convertMicrosoftQuestion(question, ctx, usedKeys, `questions[${index}]`);
      if (field) fields.push(field);
    }
    sections.push(makeSection("form", title, fields));
  } else if (rootQuestions.length > 0) {
    // Mixed shape: append top-level questions to a final section.
    const extra = rootQuestions
      .map((question, index) => convertMicrosoftQuestion(question, ctx, usedKeys, `questions[${index}]`))
      .filter((field): field is FormField => field !== null);
    if (extra.length > 0) sections.push(makeSection("more", "More questions", extra));
  }
  if (sections.length === 0) sections.push(makeSection("form", title, []));
  const description = text(root.description);
  const form = makeBaseForm({
    id,
    name: text(root.name) || title,
    title,
    ...(description ? { description } : {}),
    sections,
  });
  const thankYou = text(root.thankYouMessage) || text(root.confirmationMessage) || text(asRecord(root.settings).thankYouMessage);
  if (thankYou) form.submission = { message: thankYou.replace(/<[^>]+>/g, "").trim() };
  form.metadata = {
    ...(form.metadata ?? {}),
    extensions: {
      microsoftforms: {
        id,
        ...(root.theme ? { theme: root.theme } : {}),
        ...(root.settings ? { settings: root.settings } : {}),
        ...(root.quiz === true || asRecord(root.settings).isQuiz === true ? { quiz: true } : {}),
        ...(root.owner ? { owner: root.owner } : {}),
      },
    },
  };
  if (root.quiz === true || asRecord(root.settings).isQuiz === true) {
    importerIssue(ctx, "microsoftforms-quiz-settings", "Microsoft Forms quiz settings were preserved in extensions; scoring is not executed automatically.");
  }
  const result = finalizeImportedForm(ctx, form, { sourceId: id, sourceName: title, extensionKey: "microsoftforms" });
  const npsFields: Array<{ fieldKey: string; label?: string }> = [];
  const collectNps = (fields: FormField[]): void => {
    for (const field of fields) {
      const ext = field.extensions?.microsoftforms;
      if (isRecord(ext) && /netpromoter|nps/i.test(text(ext.type))) {
        npsFields.push({ fieldKey: field.key, label: field.label });
      }
      if (field.children?.length) collectNps(field.children);
    }
  };
  for (const section of result.form.sections) collectNps(section.fields);
  result.form = withSurveyNpsFields(result.form, npsFields);
  return result;
}
