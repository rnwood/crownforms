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
    .replace(/&#39;|&apos;/gi, "'");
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

function surveyRoot(input: unknown): Record<string, unknown> | null {
  let candidate: unknown = input;
  if (isRecord(candidate) && isRecord(candidate.data)) candidate = candidate.data;
  if (isRecord(candidate) && isRecord(candidate.survey)) candidate = candidate.survey;
  if (!isRecord(candidate)) return null;
  if (Array.isArray(candidate.pages) && (typeof candidate.title === "string" || typeof candidate.id === "string")) {
    return candidate;
  }
  return null;
}

export function looksLikeSurveyMonkey(value: unknown): boolean {
  const root = surveyRoot(value);
  if (!root) return false;
  if (typeof root.title !== "string" && typeof root.id !== "string") return false;
  const pages = asArray(root.pages);
  if (pages.length === 0) return typeof root.question_count === "number" || typeof root.page_count === "number";
  return pages.some((page) => {
    if (!isRecord(page)) return false;
    const questions = asArray(page.questions);
    return questions.some((question) => isRecord(question) && (typeof question.family === "string" || typeof question.id === "string"));
  });
}

function headingParts(raw: Record<string, unknown>): { heading: string; description: string } {
  const headings = asArray(raw.headings)
    .filter(isRecord)
    .sort((a, b) => (finiteNumber(a.position) ?? 0) - (finiteNumber(b.position) ?? 0));
  const first = headings[0];
  const heading = plainText(first?.heading ?? raw.heading ?? raw.text ?? "");
  const description = plainText(first?.description ?? raw.description ?? "");
  return { heading, description };
}

function answerChoices(raw: Record<string, unknown>): FormChoice[] {
  const rawChoices = asArray(raw.answers ?? raw.choices)
    .filter(isRecord)
    .filter((item) => item.visible !== false)
    .sort((a, b) => (finiteNumber(a.position) ?? 0) - (finiteNumber(b.position) ?? 0));
  return rawChoices
    .map((item): FormChoice | null => {
      const value = text(item.id) || plainText(item.text);
      const label = plainText(item.text) || value;
      if (!value && !label) return null;
      return {
        label: label || value,
        value: value || label,
        ...(isRecord(item.image) || typeof item.image === "string" ? { fields: { image: item.image } } : {}),
      };
    })
    .filter((item): item is FormChoice => item !== null);
}

function mapValidation(raw: Record<string, unknown>): FormField["validation"] | undefined {
  const validation = asRecord(raw.validation);
  const range = asRecord(validation.text_range);
  const min = finiteNumber(validation.min_value ?? validation.min ?? range.min);
  const max = finiteNumber(validation.max_value ?? validation.max ?? range.max);
  const minLength = finiteNumber(validation.min_length ?? validation.minLength);
  const maxLength = finiteNumber(validation.max_length ?? validation.maxLength);
  const result: NonNullable<FormField["validation"]> = {
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(minLength !== undefined ? { minLength } : {}),
    ...(maxLength !== undefined ? { maxLength } : {}),
  };
  return Object.keys(result).length > 0 ? result : undefined;
}

function mapSurveyMonkeyQuestion(
  ctx: ImporterContext,
  raw: Record<string, unknown>,
  key: string,
  path: string,
): FormField {
  const family = text(raw.family).toLowerCase();
  const subtype = text(raw.subtype).toLowerCase();
  const { heading, description } = headingParts(raw);
  const label = heading || `Question ${text(raw.id) || key}`;
  const required = bool(raw.required);
  const validation = asRecord(raw.validation);
  const mappedValidation = mapValidation(raw);
  const choices = answerChoices(raw);
  const extension = {
    surveymonkey: {
      id: text(raw.id) || undefined,
      family: text(raw.family),
      subtype: text(raw.subtype),
      required,
      raw,
    },
  };
  const common: Partial<FormField> = {
    ...(description ? { hint: description } : {}),
    required,
    ...(mappedValidation ? { validation: mappedValidation } : {}),
    extensions: extension,
  };
  if (raw.display_logic !== undefined) {
    importerIssue(
      ctx,
      "surveymonkey-display-logic-preserved",
      `Display logic on "${label}" was preserved in extensions; recreate it with Crown visibleWhen/requiredWhen.`,
      `${path}.display_logic`,
    );
  }
  if (raw.random_options === true || text(raw.sorting).toLowerCase() === "random") {
    importerIssue(
      ctx,
      "surveymonkey-randomisation-preserved",
      `Randomised answer ordering on "${label}" was preserved in extensions; CrownForms renders choices in declared order.`,
      `${path}.sorting`,
    );
  }

  if (family === "single_choice" || family === "dropdown" || family === "image_choice") {
    if (family === "image_choice") {
      importerIssue(
        ctx,
        "surveymonkey-image-choice-preserved",
        `Image choices on "${label}" are converted to ordinary choices; image metadata is preserved in choice fields/extensions.`,
        path,
      );
    }
    const type = family === "dropdown" || subtype === "menu" ? "select" : "radio";
    return baseField(key, type, label, { ...common, options: choices });
  }
  if (family === "multiple_choice") {
    return baseField(key, "checkboxes", label, { ...common, options: choices });
  }
  if (family === "open_ended") {
    let type: FormField["type"] = "text";
    const validationType = text(validation.type).toLowerCase();
    if (["essay", "long", "multi"].includes(subtype)) type = "textarea";
    else if (subtype === "number" || ["integer", "decimal"].includes(validationType)) type = "number";
    else if (subtype === "email" || validationType === "email") type = "email";
    else if (subtype === "url" || validationType === "url") type = "url";
    else if (subtype === "phone" || validationType === "phone") type = "phone";
    return baseField(key, type, label, common);
  }
  if (family === "boolean") {
    const options = choices.length > 0 ? choices : [{ label: "Yes", value: "Yes" }, { label: "No", value: "No" }];
    return baseField(key, "radio", label, { ...common, options });
  }
  if (family === "datetime") {
    const type = subtype.includes("time") && !subtype.includes("date") ? "time" : subtype.includes("date_time") || subtype.includes("datetime") ? "datetime" : "date";
    return baseField(key, type, label, {
      ...common,
      ...(type === "date" && subtype === "us_date" ? { dateFormat: "MM/DD/YYYY" } : {}),
      ...(type === "date" && subtype === "international" ? { dateFormat: "DD/MM/YYYY" } : {}),
    });
  }
  if (family === "rating") {
    const count = choices.length;
    const min = finiteNumber(asRecord(raw.min).value ?? raw.min_value) ?? 1;
    const max = finiteNumber(asRecord(raw.max).value ?? raw.max_value) ?? (count > 0 ? min + count - 1 : 5);
    const icon = subtype.includes("heart") ? "heart" : subtype.includes("star") ? "star" : "number";
    return baseField(key, "rating", label, {
      ...common,
      rating: {
        min,
        max,
        icon,
        ...(choices.length > 0 ? { labels: choices.map((choice) => choice.label) } : {}),
      },
    });
  }
  if (family === "matrix") {
    const rawRows = asArray(raw.rows).filter(isRecord);
    const rawColumns = asArray(raw.columns).filter(isRecord);
    const rawAnswers = asArray(raw.answers).filter(isRecord).filter((item) => item.visible !== false);
    const toChoices = (items: Array<Record<string, unknown>>): FormChoice[] =>
      [...items]
        .sort((a, b) => (finiteNumber(a.position) ?? 0) - (finiteNumber(b.position) ?? 0))
        .map((item) => {
          const value = text(item.id) || plainText(item.text);
          return { label: plainText(item.text) || value, value: value || plainText(item.text) };
        })
        .filter((item) => item.value !== "" || item.label !== "");
    let rows: FormChoice[] = [];
    let columns: FormChoice[] = [];
    if (rawRows.length > 0 && rawColumns.length > 0) {
      rows = toChoices(rawRows);
      columns = toChoices(rawColumns);
    } else if (rawAnswers.length > 0 && rawColumns.length > 0) {
      rows = toChoices(rawAnswers);
      columns = toChoices(rawColumns);
    } else if (rawRows.length > 0 && rawAnswers.length > 0) {
      rows = toChoices(rawRows);
      columns = toChoices(rawAnswers);
    } else if (rawAnswers.length > 0) {
      rows = toChoices(rawAnswers);
    }
    if (columns.length === 0) {
      columns = [
        { label: "Yes", value: "Yes" },
        { label: "No", value: "No" },
      ];
      importerIssue(
        ctx,
        "surveymonkey-matrix-default-columns",
        `Matrix "${label}" did not include columns; Yes/No columns were used and the raw payload is preserved.`,
        path,
      );
    }
    return baseField(key, "matrix", label, {
      ...common,
      matrix: { rows, columns, multiple: subtype.includes("multi") },
    });
  }
  if (family === "ranking") {
    if (bool(raw.forced_ranking)) {
      importerIssue(
        ctx,
        "surveymonkey-forced-ranking-preserved",
        `Forced ranking on "${label}" was preserved in extensions; CrownForms requires every ranking item but does not enforce SurveyMonkey forced-order rules.`,
        path,
      );
    }
    return baseField(key, "ranking", label, { ...common, options: choices });
  }
  if (family === "slider") {
    const min = finiteNumber(validation.min_value ?? raw.min_value) ?? 0;
    const max = finiteNumber(validation.max_value ?? raw.max_value) ?? 100;
    const step = finiteNumber(raw.step ?? raw.step_size) ?? 1;
    return baseField(key, "range", label, {
      ...common,
      range: { min, max, step: step > 0 ? step : 1, showValue: true },
      ...(mappedValidation ? {} : { validation: { min, max } }),
    });
  }
  if (family === "file_upload") {
    return baseField(key, "file", label, common);
  }
  if (family === "presentation") {
    if (["image", "video", "audio"].includes(subtype)) {
      importerIssue(
        ctx,
        "surveymonkey-presentation-media-preserved",
        `Presentation ${subtype} "${label}" is represented as a static block; media metadata is preserved in extensions.`,
        path,
      );
    }
    return baseField(key, "static", label, { ...common, content: label });
  }
  if (family === "demographic") {
    const type = choices.length > 0 ? "select" : "text";
    importerIssue(
      ctx,
      "surveymonkey-demographic-mapped",
      `Demographic question "${label}" was converted to ${type}; demographic category metadata is preserved in extensions.`,
      path,
    );
    return baseField(key, type, label, { ...common, ...(choices.length > 0 ? { options: choices } : {}) });
  }
  if (family === "payment") {
    importerIssue(
      ctx,
      "surveymonkey-payment-unsupported",
      `Payment question "${label}" is not supported as a payment field by this importer; converted to text with raw payload preserved.`,
      path,
    );
    return baseField(key, "text", label, common);
  }
  importerIssue(
    ctx,
    "surveymonkey-question-family-unmapped",
    `SurveyMonkey question family "${text(raw.family) || "unknown"}" on "${label}" is not mapped natively; converted to text with raw payload preserved.`,
    path,
  );
  return baseField(key, "text", label, common);
}

export function convertSurveyMonkey(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("surveymonkey", options);
  const root = surveyRoot(input);
  if (!root) {
    throw new Error("SurveyMonkey imports must be a survey details JSON object containing title/id and pages.");
  }
  const surveyId = text(root.id) || "surveymonkey-survey";
  const title = plainText(root.title) || plainText(root.nickname) || "Imported SurveyMonkey survey";
  const description = plainText(root.description);
  const language = text(root.language);
  const usedKeys = new Set<string>();
  const pages = asArray(root.pages)
    .filter(isRecord)
    .sort((a, b) => (finiteNumber(a.position) ?? 0) - (finiteNumber(b.position) ?? 0));
  const sections: FormSection[] = [];
  if (pages.length === 0) {
    importerIssue(ctx, "surveymonkey-no-pages", "SurveyMonkey details did not include any pages.");
  }
  for (const [pageIndex, page] of pages.entries()) {
    const pageId = text(page.id) || `page-${pageIndex + 1}`;
    const questions = asArray(page.questions)
      .filter(isRecord)
      .sort((a, b) => (finiteNumber(a.position) ?? 0) - (finiteNumber(b.position) ?? 0));
    const fields: FormField[] = [];
    for (const question of questions) {
      const questionId = text(question.id);
      const key = makeFieldKey(`q${questionId || fields.length + 1}`, usedKeys, "question");
      fields.push(
        mapSurveyMonkeyQuestion(
          ctx,
          question,
          key,
          `pages[${pageIndex}].questions[${text(question.id) || "unknown"}]`,
        ),
      );
    }
    const pageDescription = plainText(page.description);
    sections.push(
      makeSection(safeSlug(pageId, `page-${pageIndex + 1}`), plainText(page.title) || `Page ${pageIndex + 1}`, fields, {
        ...(pageDescription ? { description: pageDescription } : {}),
      }),
    );
  }
  if (Array.isArray(root.collectors) && root.collectors.length > 0) {
    importerIssue(
      ctx,
      "surveymonkey-collectors-preserved",
      "SurveyMonkey collectors/distribution settings were preserved in extensions; configure CrownForms access/embedding separately.",
      "collectors",
    );
  }
  const form = makeBaseForm({
    id: safeSlug(surveyId, "surveymonkey-survey"),
    name: text(root.title) || text(root.nickname) || safeSlug(surveyId, "surveymonkey-survey"),
    title,
    ...(description ? { description } : {}),
    sections,
  });
  const result = finalizeImportedForm(ctx, form, {
    sourceId: surveyId,
    sourceName: title,
    extensionKey: "surveymonkey",
  });
  const existingExtensions = isRecord(result.form.metadata?.extensions)
    ? result.form.metadata!.extensions!
    : {};
  const existingSurveyMonkey = isRecord(existingExtensions.surveymonkey)
    ? existingExtensions.surveymonkey
    : {};
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      surveymonkey: {
        ...existingSurveyMonkey,
        surveyId,
        ...(language ? { language } : {}),
        ...(text(root.category) ? { category: text(root.category) } : {}),
        ...(root.collectors !== undefined ? { collectors: root.collectors } : {}),
        ...(root.custom_variables !== undefined ? { customVariables: root.custom_variables } : {}),
        pageCount: pages.length,
        questionCount: pages.reduce((total, page) => total + asArray(asRecord(page).questions).length, 0),
      },
    },
  };
  return result;
}
