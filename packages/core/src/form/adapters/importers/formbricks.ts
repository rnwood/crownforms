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

/** Resolve a Formbricks localisable string (`"..."`, `{ default: "..." }`, or locale map). */
function localized(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return plainText(value);
  if (isRecord(value)) {
    if (value.default !== undefined) {
      const preferred = localized(value.default);
      if (preferred) return preferred;
    }
    for (const entry of Object.values(value)) {
      const candidate = localized(entry);
      if (candidate) return candidate;
    }
  }
  return "";
}

const KNOWN_QUESTION_TYPES = new Set([
  "openText",
  "multipleChoiceSingle",
  "multipleChoiceMulti",
  "rating",
  "nps",
  "cta",
  "consent",
  "pictureSelection",
  "fileUpload",
  "date",
  "matrix",
  "ranking",
  "address",
  "contactInfo",
  "hidden",
  "cal",
]);

function isFormbricksQuestion(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const type = text(value.type ?? value.questionType);
  if (!type) return false;
  if (KNOWN_QUESTION_TYPES.has(type)) return true;
  // Future/unknown Formbricks question types still carry a localisable
  // headline (`{ default: "..." }`); detect them so they can be imported with
  // a warning. Microsoft Forms and other exports use plain `question` strings.
  return value.headline !== undefined && isRecord(value.headline) && "default" in value.headline;
}

function formbricksRoot(input: unknown): Record<string, unknown> | null {
  let candidate: unknown = input;
  if (isRecord(candidate) && isRecord(candidate.data) && !Array.isArray(candidate.questions) && !Array.isArray(candidate.blocks)) {
    candidate = candidate.data;
  }
  if (isRecord(candidate) && isRecord(candidate.survey) && !Array.isArray(candidate.questions)) {
    candidate = candidate.survey;
  }
  if (!isRecord(candidate)) return null;
  if (Array.isArray(candidate.questions) && candidate.questions.some(isFormbricksQuestion)) return candidate;
  if (
    Array.isArray(candidate.blocks) &&
    candidate.blocks.some((block) => isRecord(block) && Array.isArray(block.elements) && block.elements.some(isFormbricksQuestion))
  ) {
    return candidate;
  }
  if (candidate.formbricks === true && (Array.isArray(candidate.questions) || Array.isArray(candidate.blocks))) {
    return candidate;
  }
  return null;
}

export function looksLikeFormbricks(value: unknown): boolean {
  return formbricksRoot(value) !== null;
}

function choiceList(raw: unknown, label: string, ctx: ImporterContext, path: string): FormChoice[] {
  const choices: FormChoice[] = [];
  for (const item of asArray(raw)) {
    if (typeof item === "string" || typeof item === "number") {
      const value = String(item);
      choices.push({ label: value, value });
      continue;
    }
    if (!isRecord(item)) continue;
    const value = text(item.value ?? item.id) || localized(item.label);
    const choiceLabel = localized(item.label ?? item.title) || value;
    if (!value && !choiceLabel) continue;
    const fields: Record<string, unknown> = {};
    const image = item.imageUrl ?? item.image;
    if (typeof image === "string" && image) fields.imageUrl = image;
    if (typeof item.description === "string" && item.description.trim()) fields.description = plainText(item.description);
    choices.push({
      label: choiceLabel || value,
      value: value || choiceLabel,
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
    });
  }
  if (choices.length === 0 && raw !== undefined && raw !== null && !(Array.isArray(raw) && raw.length === 0)) {
    importerIssue(ctx, "formbricks-choices-empty", `Choices on "${label}" were present but could not be parsed.`, path);
  }
  return choices;
}

function matrixChoices(raw: unknown): FormChoice[] {
  return asArray(raw)
    .filter(isRecord)
    .map((item) => {
      const value = text(item.value ?? item.id) || localized(item.label);
      const label = localized(item.label ?? item.title) || value;
      return { label: label || value, value: value || label };
    })
    .filter((choice) => choice.value !== "" || choice.label !== "");
}

function ratingFromRaw(raw: Record<string, unknown>): NonNullable<FormField["rating"]> {
  const rawRange = raw.range;
  const range =
    finiteNumber(rawRange) ??
    finiteNumber(asRecord(rawRange).max) ??
    finiteNumber(raw.max) ??
    finiteNumber(raw.scaleCount) ??
    5;
  const max = Math.max(2, Math.round(range));
  const scale = text(raw.scale).toLowerCase();
  const icon: NonNullable<FormField["rating"]>["icon"] =
    scale.includes("heart") ? "heart" : scale.includes("star") ? "star" : "number";
  const labels: string[] = [];
  const lower = localized(raw.lowerLabel);
  const upper = localized(raw.upperLabel);
  if (lower) labels.push(lower);
  if (upper && upper !== lower) labels.push(upper);
  return {
    min: 1,
    max,
    icon,
    ...(labels.length > 0 ? { labels } : {}),
  };
}

function mapOpenText(raw: Record<string, unknown>, key: string, label: string, common: Partial<FormField>): FormField {
  const inputType = text(raw.inputType).toLowerCase();
  const longAnswer = bool(raw.longAnswer ?? raw.isLongAnswer);
  let type: FormField["type"] = "text";
  if (longAnswer) type = "textarea";
  else if (inputType === "email") type = "email";
  else if (inputType === "url") type = "url";
  else if (inputType === "number") type = "number";
  else if (inputType === "phone") type = "phone";

  const validation: FormValidation = {};
  const charLimit = asRecord(raw.charLimit);
  const validationRaw = asRecord(raw.validation);
  const minLength = finiteNumber(charLimit.min ?? validationRaw.minLength ?? validationRaw.min);
  const maxLength = finiteNumber(charLimit.max ?? validationRaw.maxLength ?? validationRaw.max ?? raw.charLimit);
  if (minLength !== undefined) validation.minLength = Math.max(0, Math.round(minLength));
  if (maxLength !== undefined) validation.maxLength = Math.max(0, Math.round(maxLength));
  if (typeof validationRaw.pattern === "string" && validationRaw.pattern.trim()) {
    validation.pattern = validationRaw.pattern;
  }
  const placeholder = localized(raw.placeholder) || undefined;
  return baseField(key, type, label, {
    ...common,
    ...(placeholder ? { placeholder } : {}),
    ...(Object.keys(validation).length > 0 ? { validation } : {}),
  });
}

function contactInfoChildren(
  raw: Record<string, unknown>,
  key: string,
  usedKeys: Set<string>,
): FormField[] {
  const fields: Array<{ name: string; label: string; type: FormField["type"] }> = [
    { name: "firstName", label: "First name", type: "text" },
    { name: "lastName", label: "Last name", type: "text" },
    { name: "email", label: "Email", type: "email" },
    { name: "phone", label: "Phone", type: "phone" },
    { name: "company", label: "Company", type: "text" },
  ];
  const hasExplicit = fields.some(({ name }) => {
    const cap = name.charAt(0).toUpperCase() + name.slice(1);
    return [name, `show${cap}`, `${name}Enabled`].some((candidate) => raw[candidate] !== undefined);
  });
  const children: FormField[] = [];
  for (const field of fields) {
    const cap = field.name.charAt(0).toUpperCase() + field.name.slice(1);
    const enabled = hasExplicit
      ? bool(raw[field.name] ?? raw[`show${cap}`] ?? raw[`${field.name}Enabled`])
      : field.name !== "company";
    if (!enabled) continue;
    const childKey = makeFieldKey(`${key}_${field.name}`, usedKeys, field.name);
    children.push(baseField(childKey, field.type, field.label));
  }
  return children;
}

function mapFormbricksQuestion(
  ctx: ImporterContext,
  raw: Record<string, unknown>,
  key: string,
  path: string,
  usedKeys: Set<string>,
): FormField {
  const type = text(raw.type ?? raw.questionType);
  const label = localized(raw.headline) || localized(raw.title) || `Question ${text(raw.id) || key}`;
  const hint = localized(raw.subheader) || localized(raw.description);
  const required = bool(raw.required);
  const extension = {
    formbricks: {
      id: text(raw.id) || undefined,
      type,
      required,
      raw,
    },
  };
  const common: Partial<FormField> = {
    ...(hint ? { hint } : {}),
    required,
    extensions: extension,
  };
  if (raw.logic !== undefined && asArray(raw.logic).length > 0) {
    importerIssue(
      ctx,
      "formbricks-logic-preserved",
      `Display logic on "${label}" was preserved in extensions; recreate it with Crown visibleWhen/requiredWhen.`,
      `${path}.logic`,
    );
  }
  if (typeof raw.hidden === "boolean" && raw.hidden) {
    return baseField(key, "hidden", label, common);
  }

  switch (type) {
    case "openText":
      return mapOpenText(raw, key, label, common);
    case "multipleChoiceSingle":
    case "multipleChoiceMulti": {
      const isMulti = type === "multipleChoiceMulti";
      const dropdown = bool(raw.isDropdown ?? raw.dropdown) || text(raw.displayType).toLowerCase() === "dropdown";
      const choices = choiceList(raw.choices, label, ctx, `${path}.choices`);
      const allowOther = bool(raw.allowOther);
      return baseField(key, isMulti ? "checkboxes" : dropdown ? "select" : "radio", label, {
        ...common,
        options: choices,
        ...(allowOther ? { allowOther: true } : {}),
      });
    }
    case "rating":
      return baseField(key, "rating", label, { ...common, rating: ratingFromRaw(raw) });
    case "nps": {
      importerIssue(
        ctx,
        "formbricks-nps-mapped",
        `NPS question "${label}" was mapped to a 0-10 range; NPS-specific scoring/reporting metadata is preserved in extensions.`,
        path,
      );
      const max = finiteNumber(raw.range) ?? 10;
      return baseField(key, "range", label, {
        ...common,
        range: { min: 0, max: Math.max(1, Math.round(max)), step: 1, showValue: true },
        validation: { min: 0, max: Math.max(1, Math.round(max)) },
      });
    }
    case "cta": {
      const content = localized(raw.subheader) || label;
      const hasButton = Boolean(raw.buttonLabel || raw.buttonUrl || raw.buttonText);
      if (hasButton) {
        importerIssue(
          ctx,
          "formbricks-cta-button-preserved",
          `Call-to-action button on "${label}" was preserved in extensions; static content was imported without the button.`,
          path,
        );
      }
      return baseField(key, "static", label, { ...common, content });
    }
    case "consent":
      return baseField(key, "checkbox", label, common);
    case "pictureSelection": {
      const multi = bool(raw.allowMulti ?? raw.multiple ?? raw.isMultiSelect);
      const choices = choiceList(raw.choices, label, ctx, `${path}.choices`);
      if (choices.some((choice) => choice.fields?.imageUrl !== undefined)) {
        importerIssue(
          ctx,
          "formbricks-picture-selection-preserved",
          `Picture choices on "${label}" were converted to ordinary choices; image URLs are preserved in choice fields/extensions.`,
          path,
        );
      }
      return baseField(key, multi ? "checkboxes" : "radio", label, { ...common, options: choices });
    }
    case "fileUpload": {
      const allowMultiple = bool(raw.allowMultiple ?? raw.multiple);
      const maxSize = finiteNumber(raw.maxSize ?? raw.maxFileSize);
      const maxFiles = finiteNumber(raw.maxFiles);
      const validation: FormValidation = {};
      if (maxFiles !== undefined) validation.maxFiles = Math.max(1, Math.round(maxFiles));
      else if (!allowMultiple) validation.maxFiles = 1;
      if (maxSize !== undefined) {
        // Formbricks sizes are bytes in most exports; support explicit MB values too.
        const mb = maxSize > 1024 ? maxSize / (1024 * 1024) : maxSize;
        validation.maxFileSizeMb = Math.max(1, Math.round(mb));
      }
      return baseField(key, "file", label, {
        ...common,
        ...(Object.keys(validation).length > 0 ? { validation } : {}),
      });
    }
    case "date":
      return baseField(key, "date", label, common);
    case "matrix": {
      const rows = matrixChoices(raw.rows ?? raw.options ?? raw.choices);
      let columns = matrixChoices(raw.columns ?? raw.columnLabels ?? raw.scale);
      if (columns.length === 0) {
        columns = [
          { label: "Yes", value: "yes" },
          { label: "No", value: "no" },
        ];
        importerIssue(
          ctx,
          "formbricks-matrix-default-columns",
          `Matrix "${label}" did not include columns; Yes/No columns were used and the raw payload is preserved.`,
          path,
        );
      }
      return baseField(key, "matrix", label, {
        ...common,
        matrix: { rows, columns, multiple: bool(raw.isMultiSelect ?? raw.multiple) },
      });
    }
    case "ranking":
      return baseField(key, "ranking", label, {
        ...common,
        options: choiceList(raw.choices ?? raw.options, label, ctx, `${path}.choices`),
      });
    case "address":
      return baseField(key, "address", label, common);
    case "contactInfo": {
      const children = contactInfoChildren(raw, key, usedKeys);
      if (children.length === 0) {
        importerIssue(
          ctx,
          "formbricks-contact-info-empty",
          `Contact info question "${label}" did not enable any subfields; converted to an email field.`,
          path,
        );
        return baseField(key, "email", label, common);
      }
      return baseField(key, "group", label, { ...common, children });
    }
    case "hidden":
      return baseField(key, "hidden", label, common);
    case "cal":
    case "calculated":
      importerIssue(
        ctx,
        "formbricks-calculated-preserved",
        `Calculated question "${label}" was imported without executable logic; expression metadata is preserved in extensions.`,
        path,
      );
      return baseField(key, "calculated", label, common);
    default: {
      importerIssue(
        ctx,
        "formbricks-question-type-unmapped",
        `Formbricks question type "${type || "unknown"}" on "${label}" is not mapped natively; converted to text with raw payload preserved.`,
        path,
      );
      return baseField(key, "text", label, common);
    }
  }
}

export function convertFormbricks(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("formbricks", options);
  const root = formbricksRoot(input);
  if (!root) {
    throw new Error("Formbricks imports must be a survey JSON object containing questions (or blocks with elements).");
  }
  const surveyId = text(root.id) || "formbricks-survey";
  const title = localized(root.title) || localized(root.name) || "Imported Formbricks survey";
  const description =
    localized(root.description) || localized(asRecord(root.welcomeCard).headline) || localized(asRecord(root.welcomeCard).subheader);
  const usedKeys = new Set<string>();
  const sections: FormSection[] = [];

  const blocks = asArray(root.blocks).filter(isRecord);
  if (blocks.length > 0) {
    for (const [blockIndex, block] of blocks.entries()) {
      const blockId = text(block.id) || `block-${blockIndex + 1}`;
      const elements = asArray(block.elements).filter(isRecord).filter(isFormbricksQuestion);
      const fields: FormField[] = [];
      for (const [elementIndex, element] of elements.entries()) {
        const key = makeFieldKey(
          text(element.id) || localized(element.headline) || `${blockIndex + 1}_${elementIndex + 1}`,
          usedKeys,
          "question",
        );
        fields.push(
          mapFormbricksQuestion(
            ctx,
            element,
            key,
            `blocks[${blockId}].elements[${text(element.id) || elementIndex}]`,
            usedKeys,
          ),
        );
      }
      const blockTitle = localized(block.name) || localized(block.title) || `Block ${blockIndex + 1}`;
      sections.push(makeSection(safeSlug(blockId, `block-${blockIndex + 1}`), blockTitle, fields));
    }
  } else {
    const questions = asArray(root.questions).filter(isRecord).filter(isFormbricksQuestion);
    const fields: FormField[] = [];
    for (const [index, question] of questions.entries()) {
      const key = makeFieldKey(text(question.id) || localized(question.headline) || `question_${index + 1}`, usedKeys, "question");
      fields.push(
        mapFormbricksQuestion(
          ctx,
          question,
          key,
          `questions[${text(question.id) || index}]`,
          usedKeys,
        ),
      );
    }
    if (fields.length === 0) importerIssue(ctx, "formbricks-no-questions", "Formbricks survey did not include any questions.");
    sections.push(makeSection("questions", "Questions", fields));
  }

  for (const [key, message] of [
    ["triggers", "Formbricks triggers were preserved in extensions; configure CrownForms access/embedding separately."],
    ["segments", "Formbricks segments/targeting rules were preserved in extensions; recreate them as Crown access rules or conditions."],
    ["targeting", "Formbricks targeting rules were preserved in extensions; recreate them as Crown access rules or conditions."],
    ["recall", "Formbricks recall/replay settings were preserved in extensions."],
  ] as const) {
    const value = root[key];
    if (value !== undefined && !(Array.isArray(value) && value.length === 0)) {
      importerIssue(ctx, `formbricks-${key}-preserved`, message, key);
    }
  }
  if (Array.isArray(root.languages) && root.languages.length > 1) {
    importerIssue(
      ctx,
      "formbricks-multi-language-preserved",
      "Formbricks multi-language content was imported using the default/first locale; original language data is preserved in extensions.",
      "languages",
    );
  }

  const form = makeBaseForm({
    id: safeSlug(surveyId, "formbricks-survey"),
    name: text(root.name) || text(root.title) || safeSlug(surveyId, "formbricks-survey"),
    title,
    ...(description ? { description } : {}),
    sections,
  });
  const result = finalizeImportedForm(ctx, form, {
    sourceId: surveyId,
    sourceName: title,
    extensionKey: "formbricks",
  });
  const existingExtensions = isRecord(result.form.metadata?.extensions) ? result.form.metadata!.extensions! : {};
  const existing = isRecord(existingExtensions.formbricks) ? existingExtensions.formbricks : {};
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      formbricks: {
        ...existing,
        surveyId,
        ...(text(root.status) ? { status: text(root.status) } : {}),
        ...(text(root.type) ? { type: text(root.type) } : {}),
        ...(Array.isArray(root.languages) ? { languages: root.languages } : {}),
        ...(root.triggers !== undefined ? { triggers: root.triggers } : {}),
        ...(root.segments !== undefined ? { segments: root.segments } : {}),
        ...(root.targeting !== undefined ? { targeting: root.targeting } : {}),
        ...(root.recall !== undefined ? { recall: root.recall } : {}),
        ...(root.hiddenFields !== undefined ? { hiddenFields: root.hiddenFields } : {}),
        ...(root.welcomeCard !== undefined ? { welcomeCard: root.welcomeCard } : {}),
        questionCount: sections.reduce((total, section) => total + section.fields.length, 0),
      },
    },
  };
  const npsFields: Array<{ fieldKey: string; label?: string }> = [];
  const collectNps = (fields: FormField[]): void => {
    for (const field of fields) {
      const ext = field.extensions?.formbricks;
      if (isRecord(ext) && ext.type === "nps") npsFields.push({ fieldKey: field.key, label: field.label });
      if (field.children?.length) collectNps(field.children);
    }
  };
  for (const section of sections) collectNps(section.fields);
  result.form = withSurveyNpsFields(result.form, npsFields);
  return result;
}
