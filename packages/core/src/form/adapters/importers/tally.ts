import { compileCrownFormula, isCrownBuiltinFunction } from "../../expression/formula";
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
  translateBracedExpression,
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

const TALLY_BLOCK_TYPES = new Set([
  "FORM_TITLE",
  "TEXT",
  "TITLE",
  "HEADING_1",
  "HEADING_2",
  "HEADING_3",
  "DIVIDER",
  "SPACER",
  "PAGE_BREAK",
  "QUESTION_GROUP",
  "INPUT_TEXT",
  "INPUT_EMAIL",
  "INPUT_NUMBER",
  "INPUT_PHONE_NUMBER",
  "INPUT_PHONE",
  "INPUT_LINK",
  "INPUT_URL",
  "INPUT_DATE",
  "INPUT_TIME",
  "TEXTAREA",
  "INPUT_TEXTAREA",
  "MULTIPLE_CHOICE",
  "CHECKBOXES",
  "DROPDOWN",
  "MULTIPLE_SELECT",
  "RATING",
  "LINEAR_SCALE",
  "NPS",
  "FILE_UPLOAD",
  "SIGNATURE",
  "HIDDEN_FIELDS",
  "CALCULATED_FIELDS",
  "PAYMENT",
  "MATRIX",
  "RANKING",
]);

function tallyRoot(input: unknown): Record<string, unknown> | null {
  let candidate: unknown = input;
  if (isRecord(candidate) && isRecord(candidate.data) && !Array.isArray(candidate.blocks)) candidate = candidate.data;
  if (isRecord(candidate) && isRecord(candidate.form) && !Array.isArray(candidate.blocks)) candidate = candidate.form;
  if (!isRecord(candidate) || !Array.isArray(candidate.blocks) || candidate.blocks.length === 0) return null;
  const hasTallyBlock = candidate.blocks.some((block) => {
    if (!isRecord(block) || typeof block.type !== "string") return false;
    const type = block.type.toUpperCase();
    if (TALLY_BLOCK_TYPES.has(type)) return true;
    return isRecord(block.payload) && (block.payload.text !== undefined || block.payload.options !== undefined || block.payload.required !== undefined);
  });
  return hasTallyBlock ? candidate : null;
}

export function looksLikeTally(value: unknown): boolean {
  return tallyRoot(value) !== null;
}

function tallyTitle(root: Record<string, unknown>): string {
  const direct = plainText(root.name ?? root.title ?? root.formName);
  if (direct) return direct;
  for (const block of asArray(root.blocks)) {
    if (!isRecord(block) || text(block.type).toUpperCase() !== "FORM_TITLE") continue;
    const payload = asRecord(block.payload);
    const title = plainText(payload.text ?? payload.title ?? payload.html);
    if (title) return title;
  }
  return "";
}

function tallyChoices(raw: unknown): FormChoice[] {
  const choices: FormChoice[] = [];
  for (const item of asArray(raw)) {
    if (typeof item === "string" || typeof item === "number") {
      const value = String(item);
      choices.push({ label: value, value });
      continue;
    }
    if (!isRecord(item)) continue;
    const value = text(item.id ?? item.value ?? item.key) || plainText(item.text ?? item.label ?? item.title);
    const label = plainText(item.text ?? item.label ?? item.title ?? item.name) || value;
    if (!value && !label) continue;
    const fields: Record<string, unknown> = {};
    for (const [key, fieldValue] of Object.entries(item)) {
      if (["id", "value", "key", "text", "label", "title", "name"].includes(key)) continue;
      if (fieldValue !== null && fieldValue !== undefined && typeof fieldValue !== "object") fields[key] = fieldValue;
    }
    choices.push({
      label: label || value,
      value: value || label,
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
    });
  }
  return choices;
}

function tallyMatrixChoices(raw: unknown): FormChoice[] {
  return asArray(raw)
    .filter(isRecord)
    .map((item) => {
      const value = text(item.id ?? item.value ?? item.key) || plainText(item.text ?? item.label ?? item.title);
      const label = plainText(item.text ?? item.label ?? item.title) || value;
      return { label: label || value, value: value || label };
    })
    .filter((choice) => choice.value !== "" || choice.label !== "");
}

function mapTallyValidation(raw: Record<string, unknown>, field: FormField): FormValidation | undefined {
  const validationRaw = asRecord(raw.validation);
  const validation: FormValidation = {};
  const min = finiteNumber(raw.min ?? raw.minValue ?? validationRaw.min ?? validationRaw.minValue);
  const max = finiteNumber(raw.max ?? raw.maxValue ?? validationRaw.max ?? validationRaw.maxValue);
  const minLength = finiteNumber(raw.minLength ?? validationRaw.minLength ?? validationRaw.min_length);
  const maxLength = finiteNumber(raw.maxLength ?? validationRaw.maxLength ?? validationRaw.max_length);
  if (["number", "range", "rating"].includes(field.type)) {
    if (min !== undefined) validation.min = min;
    if (max !== undefined) validation.max = max;
  }
  if (["text", "textarea", "email", "phone", "url"].includes(field.type)) {
    if (minLength !== undefined) validation.minLength = Math.max(0, Math.round(minLength));
    if (maxLength !== undefined) validation.maxLength = Math.max(0, Math.round(maxLength));
  }
  const pattern = text(raw.pattern ?? validationRaw.pattern);
  if (pattern && field.type === "text") validation.pattern = pattern;
  if (field.type === "file") {
    const maxFiles = finiteNumber(raw.maxFiles ?? raw.maxFileCount ?? validationRaw.maxFiles);
    const maxSize = finiteNumber(raw.maxFileSize ?? raw.maxSize ?? validationRaw.maxFileSize ?? validationRaw.maxBytes);
    if (maxFiles !== undefined) validation.maxFiles = Math.max(1, Math.round(maxFiles));
    else if (raw.multiple === false || raw.allowMultiple === false) validation.maxFiles = 1;
    if (maxSize !== undefined) {
      validation.maxFileSizeMb = Math.max(1, Math.round(maxSize > 1024 * 1024 ? maxSize / (1024 * 1024) : maxSize));
    }
  }
  return Object.keys(validation).length > 0 ? validation : undefined;
}

function tallyOptionFieldIcon(raw: string): NonNullable<FormField["rating"]>["icon"] {
  const lower = raw.toLowerCase();
  if (lower.includes("heart")) return "heart";
  if (lower.includes("star")) return "star";
  return "number";
}

function tallyFormula(
  raw: unknown,
  keyBySource: Map<string, string>,
  ctx: ImporterContext,
  path: string,
): string | undefined {
  const source = text(raw);
  if (!source) return undefined;
  const translated = translateBracedExpression(source, keyBySource, ctx, path, { emptyPredicate: false });
  if (!translated) return undefined;
  const compiled = compileCrownFormula(translated);
  if (compiled.error) return undefined;
  for (const fn of compiled.functions) {
    if (!isCrownBuiltinFunction(fn)) return undefined;
  }
  return translated;
}

function mapTallyFields(
  ctx: ImporterContext,
  raw: Record<string, unknown>,
  key: string,
  path: string,
  keyBySource: Map<string, string>,
  usedKeys: Set<string>,
): FormField[] {
  const type = text(raw.type).toUpperCase();
  const payload = asRecord(raw.payload);
  const label = plainText(payload.text ?? payload.label ?? payload.question ?? payload.title ?? payload.html ?? payload.content) || `Question ${text(raw.id) || key}`;
  const hint = plainText(payload.description ?? payload.helpText ?? payload.hint ?? payload.subtext) || undefined;
  const placeholder = plainText(payload.placeholder ?? payload.placeholderText) || undefined;
  const required = bool(payload.required ?? payload.isRequired);
  const extension = {
    tally: {
      id: text(raw.id ?? raw.uuid) || undefined,
      type: text(raw.type),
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
  if (payload.conditionalLogic !== undefined || payload.logic !== undefined || payload.conditions !== undefined) {
    importerIssue(
      ctx,
      "tally-logic-preserved",
      `Conditional logic on "${label}" was preserved in extensions; recreate it with Crown visibleWhen/requiredWhen.`,
      `${path}.logic`,
    );
  }

  switch (type) {
    case "HIDDEN_FIELDS": {
      const fieldsRaw = asArray(payload.fields ?? payload.hiddenFields);
      if (fieldsRaw.length === 0) {
        importerIssue(
          ctx,
          "tally-hidden-fields-preserved",
          `Hidden fields block "${label}" has no field list; it is preserved in extensions.`,
          path,
        );
        return [];
      }
      const fields: FormField[] = [];
      for (const item of fieldsRaw) {
        if (!isRecord(item)) continue;
        const name = text(item.name ?? item.key ?? item.id) || `hidden_${fields.length + 1}`;
        const fieldKey = makeFieldKey(name, usedKeys, `hidden_${fields.length + 1}`);
        fields.push(
          baseField(fieldKey, "hidden", plainText(item.label ?? item.name) || name, {
            ...(item.value !== undefined ? { defaultValue: item.value } : {}),
            extensions: { tally: { type: "HIDDEN_FIELD", raw: item } },
          }),
        );
      }
      return fields;
    }
    case "CALCULATED_FIELDS": {
      const fieldsRaw = asArray(payload.calculatedFields ?? payload.fields);
      if (fieldsRaw.length === 0) {
        importerIssue(
          ctx,
          "tally-calculations-preserved",
          `Calculated fields block "${label}" has no field list; it is preserved in extensions.`,
          path,
        );
        return [];
      }
      const fields: FormField[] = [];
      for (const item of fieldsRaw) {
        if (!isRecord(item)) continue;
        const name = text(item.name ?? item.key ?? item.id) || `calc_${fields.length + 1}`;
        const fieldKey = makeFieldKey(name, usedKeys, `calc_${fields.length + 1}`);
        const rawFormula = item.formula ?? item.expression ?? item.calculation;
        const formula = tallyFormula(rawFormula, keyBySource, ctx, `${path}.${name}`);
        if (rawFormula !== undefined && !formula) {
          importerIssue(
            ctx,
            "tally-calculation-preserved",
            `Calculated field "${plainText(item.label ?? name) || name}" formula could not be translated; it is preserved in extensions.`,
            `${path}.${name}`,
          );
        }
        fields.push(
          baseField(fieldKey, "calculated", plainText(item.label ?? item.name) || name, {
            ...(formula ? { formula } : {}),
            ...(item.hidden === true ? { hidden: true } : {}),
            extensions: { tally: { type: "CALCULATED_FIELD", raw: item, ...(rawFormula !== undefined ? { formula: String(rawFormula) } : {}) } },
          }),
        );
      }
      return fields;
    }
    case "TEXT":
    case "TITLE":
    case "HEADING_1":
    case "HEADING_2":
    case "HEADING_3":
    case "DIVIDER":
    case "SPACER": {
      const html = typeof payload.html === "string" ? payload.html : undefined;
      const content = html && html.trim() ? html : plainText(payload.text ?? payload.title ?? label) || label;
      return [baseField(key, "static", label || "Information", { ...common, content })];
    }
    default:
      break;
  }

  let field: FormField;
  switch (type) {
    case "INPUT_TEXT":
      field = baseField(key, "text", label, common);
      break;
    case "INPUT_EMAIL":
      field = baseField(key, "email", label, common);
      break;
    case "INPUT_NUMBER":
      field = baseField(key, "number", label, common);
      break;
    case "INPUT_PHONE_NUMBER":
    case "INPUT_PHONE":
      field = baseField(key, "phone", label, common);
      break;
    case "INPUT_LINK":
    case "INPUT_URL":
      field = baseField(key, "url", label, common);
      break;
    case "INPUT_DATE":
      field = baseField(key, "date", label, common);
      break;
    case "INPUT_TIME":
      field = baseField(key, "time", label, common);
      break;
    case "TEXTAREA":
    case "INPUT_TEXTAREA":
      field = baseField(key, "textarea", label, common);
      break;
    case "MULTIPLE_CHOICE":
      field = baseField(key, "radio", label, {
        ...common,
        options: tallyChoices(payload.options ?? payload.choices),
        ...(bool(payload.allowOther) ? { allowOther: true } : {}),
      });
      break;
    case "DROPDOWN":
      field = baseField(key, "select", label, {
        ...common,
        options: tallyChoices(payload.options ?? payload.choices),
        ...(bool(payload.allowOther) ? { allowOther: true } : {}),
      });
      break;
    case "CHECKBOXES":
    case "MULTIPLE_SELECT":
      field = baseField(key, "checkboxes", label, {
        ...common,
        multiple: true,
        options: tallyChoices(payload.options ?? payload.choices),
        ...(bool(payload.allowOther) ? { allowOther: true } : {}),
      });
      break;
    case "RATING": {
      const max = Math.max(2, Math.round(finiteNumber(payload.max ?? payload.count ?? payload.scale ?? payload.steps) ?? 5));
      const labels = asArray(payload.labels).map((item) => plainText(item)).filter(Boolean);
      field = baseField(key, "rating", label, {
        ...common,
        rating: { min: finiteNumber(payload.min) ?? 1, max, icon: tallyOptionFieldIcon(text(payload.icon ?? payload.shape ?? "star")), ...(labels.length > 0 ? { labels } : {}) },
      });
      break;
    }
    case "LINEAR_SCALE": {
      const min = finiteNumber(payload.min ?? payload.start) ?? 1;
      const max = finiteNumber(payload.max ?? payload.end) ?? 10;
      const step = Math.max(1, finiteNumber(payload.step) ?? 1);
      field = baseField(key, "range", label, {
        ...common,
        range: { min, max: Math.max(min + 1, max), step, showValue: payload.showValue !== false, ...(payload.suffix ? { suffix: text(payload.suffix) } : {}) },
        validation: { min, max: Math.max(min + 1, max) },
      });
      break;
    }
    case "NPS": {
      const min = finiteNumber(payload.min) ?? 0;
      const max = finiteNumber(payload.max) ?? 10;
      field = baseField(key, "range", label, {
        ...common,
        range: { min, max, step: 1, showValue: true },
        validation: { min, max },
      });
      break;
    }
    case "FILE_UPLOAD": {
      const multiple = bool(payload.multiple ?? payload.allowMultiple);
      field = baseField(key, "file", label, {
        ...common,
        ...(multiple ? { multiple: true } : {}),
        ...(payload.accept || payload.allowedTypes ? { validation: { accept: asArray(payload.accept ?? payload.allowedTypes).map(String) } } : {}),
      });
      break;
    }
    case "SIGNATURE":
      field = baseField(key, "signature", label, common);
      break;
    case "MATRIX": {
      const rows = tallyMatrixChoices(payload.rows);
      let columns = tallyMatrixChoices(payload.columns ?? payload.choices);
      if (columns.length === 0) {
        columns = [
          { label: "Yes", value: "yes" },
          { label: "No", value: "no" },
        ];
        importerIssue(ctx, "tally-matrix-default-columns", `Matrix "${label}" did not include columns; Yes/No columns were used.`, path);
      }
      field = baseField(key, "matrix", label, { ...common, matrix: { rows, columns, multiple: bool(payload.multiple ?? payload.multipleSelect) } });
      break;
    }
    case "RANKING":
      field = baseField(key, "ranking", label, { ...common, options: tallyChoices(payload.options ?? payload.choices) });
      break;
    case "PAYMENT": {
      const amount = finiteNumber(payload.amount ?? payload.paymentAmount);
      const currency = text(payload.currency) || "GBP";
      field = baseField(key, "payment", label, {
        ...common,
        payment: {
          provider: text(payload.provider) || "sandbox",
          ...(amount !== undefined ? { amount } : {}),
          currency: currency.toUpperCase(),
          description: text(payload.description) || label,
        },
      });
      break;
    }
    case "QUESTION_GROUP":
      field = baseField(key, "group", label, { ...common, children: [] });
      break;
    default: {
      importerIssue(
        ctx,
        "tally-block-type-unmapped",
        `Tally block type "${text(raw.type) || "unknown"}" on "${label}" is not mapped natively; converted to text with raw payload preserved.`,
        path,
      );
      field = baseField(key, "text", label, common);
      break;
    }
  }
  const validation = mapTallyValidation(payload, field);
  if (validation) {
    field.validation = { ...(field.validation ?? {}), ...validation };
  }
  return [field];
}

export function convertTally(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("tally", options);
  const root = tallyRoot(input);
  if (!root) throw new Error("Tally imports must be a form JSON object containing blocks with Tally block types.");
  const formId = text(root.id) || "tally-form";
  const title = tallyTitle(root) || "Imported Tally form";
  const description = plainText(asRecord(root.settings).description ?? root.description) || undefined;
  const blocks = asArray(root.blocks).filter(isRecord);
  const usedKeys = new Set<string>();
  const keyBySource = new Map<string, string>();
  const blockKeys = new Map<number, string>();
  for (const [index, block] of blocks.entries()) {
    const payload = asRecord(block.payload);
    const type = text(block.type).toUpperCase();
    if (type === "FORM_TITLE" || type === "PAGE_BREAK") continue;
    const sourceName = text(payload.name ?? payload.key ?? block.name ?? block.id ?? block.uuid);
    const key = makeFieldKey(sourceName || `block_${index + 1}`, usedKeys, `block_${index + 1}`);
    blockKeys.set(index, key);
    if (sourceName) {
      keyBySource.set(sourceName, key);
      if (!keyBySource.has(sourceName.toLowerCase())) keyBySource.set(sourceName.toLowerCase(), key);
    }
    const blockId = text(block.id ?? block.uuid);
    if (blockId) {
      keyBySource.set(blockId, key);
      if (!keyBySource.has(blockId.toLowerCase())) keyBySource.set(blockId.toLowerCase(), key);
    }
  }
  if (asRecord(root.settings) && Object.keys(asRecord(root.settings)).length > 0) {
    importerIssue(ctx, "tally-settings-preserved", "Tally form settings were preserved in extensions; configure CrownForms submission/access settings separately.", "settings");
  }

  const sections: FormSection[] = [];
  let currentFields: FormField[] = [];
  let pageTitle: string | undefined;
  let sectionIndex = 0;
  const flushPage = (): void => {
    if (currentFields.length === 0 && sections.length > 0) return;
    sectionIndex += 1;
    sections.push(makeSection(`page-${sectionIndex}`, pageTitle || `Page ${sectionIndex}`, currentFields));
    currentFields = [];
    pageTitle = undefined;
  };
  const groupFields = new Map<string, FormField>();

  for (const [index, block] of blocks.entries()) {
    const type = text(block.type).toUpperCase();
    const payload = asRecord(block.payload);
    if (type === "FORM_TITLE") continue;
    if (type === "PAGE_BREAK") {
      flushPage();
      pageTitle = plainText(payload.title ?? payload.text) || undefined;
      continue;
    }
    const key = blockKeys.get(index) ?? makeFieldKey(`block_${index + 1}`, usedKeys, `block_${index + 1}`);
    const path = `blocks[${text(block.id ?? block.uuid) || index}]`;
    const mapped = mapTallyFields(ctx, block, key, path, keyBySource, usedKeys);
    if (mapped.length === 0) continue;
    const groupKey = text(block.questionGroupUuid ?? block.groupUuid ?? block.blockGroupUuid);
    const targetGroup = groupKey ? groupFields.get(groupKey) : undefined;
    if (type === "QUESTION_GROUP") {
      const group = mapped[0]!;
      currentFields.push(group);
      groupFields.set(text(block.questionGroupUuid ?? block.uuid ?? block.id), group);
      const nested = asArray(payload.questions ?? payload.fields);
      if (nested.length > 0) {
        const children: FormField[] = [];
        for (const [nestedIndex, item] of nested.entries()) {
          if (!isRecord(item)) continue;
          const childKey = makeFieldKey(text(asRecord(item.payload).name ?? item.name ?? item.id) || `${key}_${nestedIndex + 1}`, usedKeys, `${key}_${nestedIndex + 1}`);
          const childFields = mapTallyFields(ctx, item, childKey, `${path}.questions[${nestedIndex}]`, keyBySource, usedKeys);
          children.push(...childFields);
        }
        group.children = children;
      } else {
        importerIssue(
          ctx,
          "tally-question-group-preserved",
          `Question group "${group.label}" has no nested question list; related blocks with matching group ids were nested where present.`,
          path,
        );
      }
      continue;
    }
    if (targetGroup) {
      targetGroup.children = [...(targetGroup.children ?? []), ...mapped];
    } else {
      currentFields.push(...mapped);
    }
  }
  flushPage();
  for (const group of groupFields.values()) {
    if (!group.children || group.children.length === 0) {
      void group;
    }
  }
  if (sections.length === 0 || sections.every((section) => section.fields.length === 0)) {
    importerIssue(ctx, "tally-no-questions", "Tally form did not include any importable questions.");
  }
  const hasMultiPage = sections.length > 1;
  const form = makeBaseForm({
    id: safeSlug(formId, "tally-form"),
    name: text(root.name ?? root.title) || title,
    title,
    ...(description ? { description } : {}),
    ...(hasMultiPage ? {} : {}),
    sections,
  });
  const result = finalizeImportedForm(ctx, form, { sourceId: formId, sourceName: title, extensionKey: "tally" });
  const existingExtensions = isRecord(result.form.metadata?.extensions) ? result.form.metadata!.extensions! : {};
  const existing = isRecord(existingExtensions.tally) ? existingExtensions.tally : {};
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      tally: {
        ...existing,
        formId,
        ...(text(root.status) ? { status: text(root.status) } : {}),
        ...(root.settings !== undefined ? { settings: root.settings } : {}),
        blockCount: blocks.length,
        rawBlocks: blocks,
      },
    },
  };
  const npsFields: Array<{ fieldKey: string; label?: string }> = [];
  const collectNps = (fields: FormField[]): void => {
    for (const field of fields) {
      const ext = field.extensions?.tally;
      if (isRecord(ext) && text(ext.type).toUpperCase() === "NPS") npsFields.push({ fieldKey: field.key, label: field.label });
      if (field.children?.length) collectNps(field.children);
    }
  };
  for (const section of result.form.sections) collectNps(section.fields);
  result.form = withSurveyNpsFields(result.form, npsFields);
  return result;
}
