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

function canonicalType(value: unknown): string {
  return text(value).toLowerCase().replace(/[\s_-]+/g, "");
}

const FILLOUT_EXCLUSIVE_TYPES = new Set([
  "shortanswer",
  "longanswer",
  "multiplechoice",
  "multipleselect",
  "starrating",
  "opinionscale",
  "phonenumber",
  "fileupload",
  "yesno",
  "website",
  "signature",
  "address",
  "ranking",
  "matrix",
]);

const FILLOUT_TYPES = new Set([
  ...FILLOUT_EXCLUSIVE_TYPES,
  "checkbox",
  "checkboxes",
  "dropdown",
  "select",
  "radio",
  "rating",
  "scale",
  "slider",
  "linearscale",
  "number",
  "email",
  "date",
  "datetime",
  "time",
  "text",
  "textarea",
  "heading",
  "paragraph",
  "divider",
  "pagebreak",
  "payment",
  "product",
  "nps",
  "location",
  "map",
  "url",
  "link",
  "hidden",
  "hiddenfield",
  "calculation",
]);

function filloutRoot(input: unknown): Record<string, unknown> | null {
  let candidate: unknown = input;
  if (isRecord(candidate) && isRecord(candidate.data) && !Array.isArray(candidate.steps) && !Array.isArray(candidate.elements)) {
    candidate = candidate.data;
  }
  if (isRecord(candidate) && isRecord(candidate.form) && !Array.isArray(candidate.steps) && !Array.isArray(candidate.elements)) {
    candidate = candidate.form;
  }
  if (!isRecord(candidate)) return null;
  const hasFilloutSteps =
    Array.isArray(candidate.steps) &&
    candidate.steps.some((step) => {
      if (!isRecord(step)) return false;
      const elements = step.elements ?? step.questions ?? step.blocks;
      return Array.isArray(elements) && elements.some((element) => isRecord(element) && FILLOUT_TYPES.has(canonicalType(element.type)));
    });
  if (hasFilloutSteps) return candidate;
  if (
    Array.isArray(candidate.elements) &&
    candidate.elements.some((element) => isRecord(element) && FILLOUT_EXCLUSIVE_TYPES.has(canonicalType(element.type)))
  ) {
    return candidate;
  }
  return null;
}

export function looksLikeFillout(value: unknown): boolean {
  return filloutRoot(value) !== null;
}

function filloutChoices(raw: unknown): FormChoice[] {
  const items = Array.isArray(raw) ? raw : isRecord(raw) ? Object.entries(raw).map(([key, value]) => (isRecord(value) ? { id: key, ...value } : { id: key, label: value })) : [];
  const choices: FormChoice[] = [];
  for (const item of items) {
    if (typeof item === "string" || typeof item === "number") {
      const value = String(item);
      choices.push({ label: value, value });
      continue;
    }
    if (!isRecord(item)) continue;
    const value = text(item.value ?? item.id ?? item.key) || plainText(item.label ?? item.text ?? item.title);
    const label = plainText(item.label ?? item.text ?? item.title ?? item.name) || value;
    if (!value && !label) continue;
    const fields: Record<string, unknown> = {};
    for (const [key, fieldValue] of Object.entries(item)) {
      if (["value", "id", "key", "label", "text", "title", "name"].includes(key)) continue;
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

function filloutMatrixChoices(raw: unknown): FormChoice[] {
  return filloutChoices(raw);
}

function filloutValidation(element: Record<string, unknown>, field: FormField): FormValidation | undefined {
  const validationRaw = asRecord(element.validation);
  const validation: FormValidation = {};
  const min = finiteNumber(validationRaw.min ?? element.min ?? element.minValue);
  const max = finiteNumber(validationRaw.max ?? element.max ?? element.maxValue);
  const minLength = finiteNumber(validationRaw.minLength ?? element.minLength ?? element.minCharacters);
  const maxLength = finiteNumber(validationRaw.maxLength ?? element.maxLength ?? element.maxCharacters);
  if (["number", "range", "rating"].includes(field.type)) {
    if (min !== undefined) validation.min = min;
    if (max !== undefined) validation.max = max;
  }
  if (["text", "textarea", "email", "phone", "url"].includes(field.type)) {
    if (minLength !== undefined) validation.minLength = Math.max(0, Math.round(minLength));
    if (maxLength !== undefined) validation.maxLength = Math.max(0, Math.round(maxLength));
  }
  const pattern = text(validationRaw.pattern ?? element.pattern);
  if (pattern && field.type === "text") validation.pattern = pattern;
  if (field.type === "file" || field.type === "image") {
    const maxFiles = finiteNumber(element.maxFiles ?? validationRaw.maxFiles);
    const maxSize = finiteNumber(element.maxFileSize ?? element.maxSize ?? validationRaw.maxFileSize ?? validationRaw.maxBytes);
    if (maxFiles !== undefined) validation.maxFiles = Math.max(1, Math.round(maxFiles));
    else if (element.multiple === false) validation.maxFiles = 1;
    if (maxSize !== undefined) {
      validation.maxFileSizeMb = Math.max(1, Math.round(maxSize > 1024 * 1024 ? maxSize / (1024 * 1024) : maxSize));
    }
    const accept = asArray(element.accept ?? element.allowedTypes ?? validationRaw.accept ?? validationRaw.allowedTypes)
      .map((item) => text(item))
      .filter(Boolean);
    if (accept.length > 0) validation.accept = accept;
  }
  return Object.keys(validation).length > 0 ? validation : undefined;
}

function mapFilloutElement(
  ctx: ImporterContext,
  element: Record<string, unknown>,
  key: string,
  path: string,
): FormField[] {
  const type = canonicalType(element.type);
  const titleValue = element.title;
  const localizedTitle = isRecord(titleValue) ? plainText(titleValue.default) : plainText(titleValue);
  const label =
    localizedTitle ||
    plainText(element.label ?? element.question ?? element.text ?? element.name ?? element.content) ||
    `Question ${text(element.id) || key}`;
  const hint = plainText(element.description ?? element.helpText ?? element.subtitle ?? element.hint) || undefined;
  const placeholder = plainText(element.placeholder) || undefined;
  const required = bool(element.required ?? element.isRequired);
  const extension = {
    fillout: {
      id: text(element.id) || undefined,
      type: text(element.type),
      required,
      raw: element,
    },
  };
  const common: Partial<FormField> = {
    ...(hint ? { hint } : {}),
    ...(placeholder ? { placeholder } : {}),
    required,
    extensions: extension,
  };
  if (
    element.logic !== undefined ||
    element.conditions !== undefined ||
    element.conditionalLogic !== undefined ||
    element.calculations !== undefined
  ) {
    importerIssue(
      ctx,
      "fillout-logic-preserved",
      `Logic/conditions on "${label}" were preserved in extensions; recreate them with Crown visibleWhen/requiredWhen or calculated fields.`,
      `${path}.logic`,
    );
  }
  const options = filloutChoices(element.options ?? element.choices ?? element.items);
  const allowOther = bool(element.allowOther ?? element.other);
  const multiple = bool(element.multiple ?? element.allowMultiple ?? element.multiSelect);

  let field: FormField;
  const switchType = (() => {
    if (["shortanswer", "singleline", "textinput"].includes(type)) return "text" as const;
    if (["longanswer", "textarea", "multiline"].includes(type)) return "textarea" as const;
    if (type === "email") return "email" as const;
    if (["phonenumber", "phone"].includes(type)) return "phone" as const;
    if (["website", "url", "link"].includes(type)) return "url" as const;
    if (["number", "numeric", "currency"].includes(type)) return "number" as const;
    if (type === "date") return "date" as const;
    if (type === "datetime") return "datetime" as const;
    if (type === "time") return "time" as const;
    if (["text", "heading", "paragraph", "content", "html", "divider"].includes(type)) return "static" as const;
    if (["multiplechoice", "radio", "singlechoice"].includes(type)) return "radio" as const;
    if (["dropdown", "select"].includes(type)) return "select" as const;
    if (["checkboxes", "multipleselect", "multiselect", "checkboxgroup"].includes(type)) return "checkboxes" as const;
    if (["checkbox", "consent", "singlecheckbox"].includes(type)) return "choice_or_checkbox" as const;
    if (["yesno", "boolean"].includes(type)) return "yesno" as const;
    if (["rating", "starrating"].includes(type)) return "rating" as const;
    if (["opinionscale", "scale", "slider", "linearscale"].includes(type)) return "range" as const;
    if (type === "nps") return "nps" as const;
    if (["fileupload", "file", "attachment"].includes(type)) return "file" as const;
    if (type === "signature") return "signature" as const;
    if (type === "matrix") return "matrix" as const;
    if (type === "ranking") return "ranking" as const;
    if (["payment", "product"].includes(type)) return "payment" as const;
    if (type === "address") return "address" as const;
    if (["location", "map", "geopoint"].includes(type)) return "map" as const;
    if (["hidden", "hiddenfield"].includes(type)) return "hidden" as const;
    if (type === "calculation") return "calculated" as const;
    return "unknown" as const;
  })();

  switch (switchType) {
    case "text":
      field = baseField(key, "text", label, common);
      break;
    case "textarea":
      field = baseField(key, "textarea", label, common);
      break;
    case "email":
      field = baseField(key, "email", label, common);
      break;
    case "phone":
      field = baseField(key, "phone", label, common);
      break;
    case "url":
      field = baseField(key, "url", label, common);
      break;
    case "number":
      field = baseField(key, "number", label, common);
      break;
    case "date":
      field = baseField(key, "date", label, common);
      break;
    case "datetime":
      field = baseField(key, "datetime", label, common);
      break;
    case "time":
      field = baseField(key, "time", label, common);
      break;
    case "static": {
      const html = typeof element.html === "string" ? element.html : typeof element.text === "string" && element.text.includes("<") ? element.text : undefined;
      field = baseField(key, "static", label || "Information", { ...common, content: html?.trim() || label });
      break;
    }
    case "radio": {
      const dropdown = /dropdown|select/i.test(text(element.displayType ?? element.appearance ?? element.variant));
      field = baseField(key, dropdown ? "select" : "radio", label, {
        ...common,
        options,
        ...(allowOther ? { allowOther: true } : {}),
      });
      break;
    }
    case "select":
      field = baseField(key, "select", label, {
        ...common,
        options,
        ...(allowOther ? { allowOther: true } : {}),
      });
      break;
    case "checkboxes":
      field = baseField(key, "checkboxes", label, {
        ...common,
        multiple: true,
        options,
        ...(allowOther ? { allowOther: true } : {}),
      });
      break;
    case "choice_or_checkbox":
      field =
        options.length > 0
          ? baseField(key, "checkboxes", label, { ...common, multiple: true, options })
          : baseField(key, "checkbox", label, common);
      break;
    case "yesno":
      field = baseField(key, "radio", label, {
        ...common,
        options: options.length > 0 ? options : [{ label: "Yes", value: "Yes" }, { label: "No", value: "No" }],
      });
      break;
    case "rating": {
      const max = Math.max(2, Math.round(finiteNumber(element.max ?? element.count ?? element.numberOfStars ?? element.steps ?? element.scale) ?? 5));
      const labels = asArray(element.labels).map((item) => plainText(item)).filter(Boolean);
      const icon = /heart/i.test(text(element.icon ?? element.shape ?? element.type)) ? "heart" : /star/i.test(text(element.icon ?? element.shape ?? element.type)) || type === "starrating" ? "star" : "number";
      field = baseField(key, "rating", label, {
        ...common,
        rating: { min: finiteNumber(element.min) ?? 1, max, icon, ...(labels.length > 0 ? { labels } : {}) },
      });
      break;
    }
    case "range": {
      const min = finiteNumber(element.min ?? element.minValue ?? element.start) ?? (bool(element.startAtZero) ? 0 : 1);
      const max = finiteNumber(element.max ?? element.maxValue ?? element.end) ?? 10;
      const step = Math.max(1, finiteNumber(element.step) ?? 1);
      field = baseField(key, "range", label, {
        ...common,
        range: { min, max: Math.max(min + 1, max), step, showValue: element.showValue !== false, ...(element.suffix ? { suffix: text(element.suffix) } : {}) },
        validation: { min, max: Math.max(min + 1, max) },
      });
      break;
    }
    case "nps":
      field = baseField(key, "range", label, {
        ...common,
        range: { min: finiteNumber(element.min) ?? 0, max: finiteNumber(element.max) ?? 10, step: 1, showValue: true },
        validation: { min: finiteNumber(element.min) ?? 0, max: finiteNumber(element.max) ?? 10 },
      });
      break;
    case "file": {
      const accept = asArray(element.accept ?? element.allowedTypes).map((item) => text(item)).filter(Boolean);
      const isImage = accept.length > 0 && accept.every((item) => /^image\//i.test(item) || /\.(png|jpe?g|gif|webp|heic)$/i.test(item));
      field = baseField(key, isImage ? "image" : "file", label, {
        ...common,
        ...(multiple ? { multiple: true } : {}),
        ...(isImage && multiple ? { image: { multiple: true } } : {}),
        ...(accept.length > 0 ? { validation: { accept } } : {}),
      });
      break;
    }
    case "signature":
      field = baseField(key, "signature", label, common);
      break;
    case "matrix": {
      let rows = filloutMatrixChoices(element.rows ?? element.items);
      let columns = filloutMatrixChoices(element.columns ?? element.choices ?? element.scales);
      if (rows.length === 0) rows = filloutMatrixChoices(element.options);
      if (columns.length === 0) {
        columns = [
          { label: "Yes", value: "yes" },
          { label: "No", value: "no" },
        ];
        importerIssue(ctx, "fillout-matrix-default-columns", `Matrix "${label}" did not include columns; Yes/No columns were used.`, path);
      }
      field = baseField(key, "matrix", label, {
        ...common,
        matrix: { rows, columns, multiple: bool(element.multiple ?? element.multiSelect) },
      });
      break;
    }
    case "ranking":
      field = baseField(key, "ranking", label, { ...common, options });
      break;
    case "payment": {
      const amount = finiteNumber(element.amount ?? element.price ?? asRecord(element.payment).amount);
      const currency = text(element.currency ?? asRecord(element.payment).currency) || "GBP";
      field = baseField(key, "payment", label, {
        ...common,
        payment: {
          provider: text(element.provider ?? asRecord(element.payment).provider) || "sandbox",
          ...(amount !== undefined ? { amount } : {}),
          currency: currency.toUpperCase(),
          description: text(element.description ?? element.paymentDescription) || label,
        },
      });
      break;
    }
    case "address":
      field = baseField(key, "address", label, common);
      break;
    case "map":
      field = baseField(key, "map", label, common);
      break;
    case "hidden":
      field = baseField(key, "hidden", label, {
        ...common,
        ...(element.value !== undefined ? { defaultValue: element.value } : element.defaultValue !== undefined ? { defaultValue: element.defaultValue } : {}),
      });
      break;
    case "calculated":
      importerIssue(
        ctx,
        "fillout-calculation-preserved",
        `Calculated element "${label}" was imported without executable logic; formula metadata is preserved in extensions.`,
        path,
      );
      field = baseField(key, "calculated", label, common);
      break;
    default: {
      importerIssue(
        ctx,
        "fillout-element-type-unmapped",
        `Fillout element type "${text(element.type) || "unknown"}" on "${label}" is not mapped natively; converted to text with raw payload preserved.`,
        path,
      );
      field = baseField(key, "text", label, common);
      break;
    }
  }
  const validation = filloutValidation(element, field);
  if (validation) field.validation = { ...(field.validation ?? {}), ...validation };
  return [field];
}

export function convertFillout(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("fillout", options);
  const root = filloutRoot(input);
  if (!root) throw new Error("Fillout imports must be a form JSON object containing steps/elements with Fillout element types.");
  const formId = text(root.id ?? root.formId) || "fillout-form";
  const title = plainText(root.name ?? root.displayName ?? root.title) || "Imported Fillout form";
  const description = plainText(root.description) || undefined;
  const steps: Array<Record<string, unknown>> = (
    Array.isArray(root.steps) ? root.steps : Array.isArray(root.pages) ? root.pages : [{ id: "page-1", elements: Array.isArray(root.elements) ? root.elements : [] }]
  ).filter(isRecord);
  const usedKeys = new Set<string>();
  const sections: FormSection[] = [];
  let currentFields: FormField[] = [];
  let currentTitle: string | undefined;
  let sectionIndex = 0;
  const flushSection = (): void => {
    if (currentFields.length === 0 && sections.length > 0) return;
    sectionIndex += 1;
    sections.push(makeSection(`page-${sectionIndex}`, currentTitle || `Page ${sectionIndex}`, currentFields));
    currentFields = [];
  };
  for (const [stepIndex, step] of steps.entries()) {
    const stepTitle = plainText(step.name ?? step.title) || `Page ${stepIndex + 1}`;
    currentTitle = stepTitle;
    const elements = asArray(step.elements ?? step.questions ?? step.blocks).filter(isRecord);
    for (const [elementIndex, element] of elements.entries()) {
      const type = canonicalType(element.type);
      if (type === "pagebreak") {
        flushSection();
        currentTitle = plainText(element.title ?? element.label ?? element.name) || `Page ${sectionIndex + 1}`;
        continue;
      }
      const sourceName = text(element.name ?? element.key ?? element.id);
      const key = makeFieldKey(sourceName || `element_${stepIndex + 1}_${elementIndex + 1}`, usedKeys, "question");
      const path = `steps[${text(step.id) || stepIndex}].elements[${text(element.id) || elementIndex}]`;
      currentFields.push(...mapFilloutElement(ctx, element, key, path));
    }
    flushSection();
  }
  if (sections.length === 0 || sections.every((section) => section.fields.length === 0)) {
    importerIssue(ctx, "fillout-no-questions", "Fillout form did not include any importable elements.");
  }
  const hasSettings = isRecord(root.settings) && Object.keys(root.settings).length > 0;
  if (hasSettings) {
    importerIssue(ctx, "fillout-settings-preserved", "Fillout form settings/theme/redirects were preserved in extensions; configure CrownForms access/submission settings separately.", "settings");
  }
  if (root.logic !== undefined || root.conditions !== undefined || root.calculations !== undefined) {
    importerIssue(ctx, "fillout-logic-preserved", "Fillout form-level logic/conditions were preserved in extensions; recreate them with Crown expressions.", "logic");
  }
  const form = makeBaseForm({
    id: safeSlug(formId, "fillout-form"),
    name: text(root.name ?? root.title) || title,
    title,
    ...(description ? { description } : {}),
    sections,
  });
  const result = finalizeImportedForm(ctx, form, { sourceId: formId, sourceName: title, extensionKey: "fillout" });
  const existingExtensions = isRecord(result.form.metadata?.extensions) ? result.form.metadata!.extensions! : {};
  const existing = isRecord(existingExtensions.fillout) ? existingExtensions.fillout : {};
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      fillout: {
        ...existing,
        formId,
        ...(text(root.status) ? { status: text(root.status) } : {}),
        ...(root.settings !== undefined ? { settings: root.settings } : {}),
        ...(root.logic !== undefined ? { logic: root.logic } : {}),
        stepCount: steps.length,
        rawSteps: steps,
      },
    },
  };
  const npsFields: Array<{ fieldKey: string; label?: string }> = [];
  const collectNps = (fields: FormField[]): void => {
    for (const field of fields) {
      const ext = field.extensions?.fillout;
      if (isRecord(ext) && canonicalType(ext.type) === "nps") npsFields.push({ fieldKey: field.key, label: field.label });
      if (field.children?.length) collectNps(field.children);
    }
  };
  for (const section of result.form.sections) collectNps(section.fields);
  result.form = withSurveyNpsFields(result.form, npsFields);
  return result;
}
