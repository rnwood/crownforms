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

function formstackRoot(input: unknown): Record<string, unknown> | null {
  let candidate: unknown = input;
  if (isRecord(candidate) && isRecord(candidate.data)) candidate = candidate.data;
  if (isRecord(candidate) && isRecord(candidate.form) && !Array.isArray(candidate.fields)) candidate = candidate.form;
  if (!isRecord(candidate)) return null;
  const fields = getValue(candidate, "fields");
  if (!Array.isArray(fields) || fields.length === 0) return null;
  const fieldObjects = fields.filter(isRecord);
  if (fieldObjects.length === 0) return null;
  const hasFormMarker = [
    "submit_button_title",
    "use_ssl",
    "editable",
    "db",
    "formstack",
  ].some((key) => getValue(candidate, key) !== undefined);
  const hasFieldMarker = fieldObjects.some((field) =>
    [
      "option_other",
      "options_other",
      "option_rand",
      "rowchoices",
      "columnchoices",
      "use_slider",
      "creditcard",
      "section_id",
      "hide_label",
    ].some((key) => getValue(field, key) !== undefined),
  );
  return hasFormMarker || hasFieldMarker ? candidate : null;
}

export function looksLikeFormstack(value: unknown): boolean {
  return formstackRoot(value) !== null;
}

function parseFormstackChoices(raw: unknown): FormChoice[] {
  if (typeof raw === "string") {
    return raw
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
    const value = text(getValue(item, "value", "id", "key")) || plainText(getValue(item, "label", "text", "title"));
    const label = plainText(getValue(item, "label", "text", "title")) || value;
    if (!value && !label) continue;
    choices.push({ label: label || value, value: value || label });
  }
  return choices;
}

function parseLinesChoices(raw: unknown): FormChoice[] {
  if (typeof raw !== "string") return parseFormstackChoices(raw);
  return raw
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean)
    .map((label) => ({ label, value: label }));
}

function formstackCurrency(value: unknown): string {
  const raw = text(value).toLowerCase();
  if (["dollar", "usd", "$"].includes(raw)) return "USD";
  if (["euro", "eur", "€"].includes(raw)) return "EUR";
  if (["pound", "gbp", "£"].includes(raw)) return "GBP";
  if (["yen", "jpy", "¥"].includes(raw)) return "JPY";
  return raw ? raw.toUpperCase() : "GBP";
}

function mapFormstackField(
  ctx: ImporterContext,
  raw: Record<string, unknown>,
  key: string,
  path: string,
  usedKeys: Set<string>,
  randomisation: Array<{ fieldKey: string }>,
): FormField {
  const rawType = text(getValue(raw, "type", "fieldType"));
  const type = canonicalType(rawType);
  const label =
    plainText(getValue(raw, "label", "title", "name", "heading")) || `Question ${text(getValue(raw, "id", "key")) || key}`;
  const hint = plainText(getValue(raw, "description", "helpText", "instructions", "notes", "subtitle")) || undefined;
  const placeholder = plainText(getValue(raw, "placeholder")) || undefined;
  const required = bool(getValue(raw, "required", "isRequired", "mandatory"));
  const readOnly = bool(getValue(raw, "readonly", "readOnly"));
  const extension = {
    formstack: {
      id: text(getValue(raw, "id", "key")) || undefined,
      type: rawType,
      required,
      raw,
    },
  };
  const common: Partial<FormField> = {
    ...(hint ? { hint } : {}),
    ...(placeholder ? { placeholder } : {}),
    required,
    ...(readOnly ? { readOnly: true } : {}),
    extensions: extension,
  };
  if (
    ["conditionals", "conditional", "conditionalLogic", "logic", "rules", "visibility"].some(
      (name) => getValue(raw, name) !== undefined,
    )
  ) {
    importerIssue(
      ctx,
      "formstack-logic-preserved",
      `Conditional logic on "${label}" was preserved in extensions; recreate it with Crown visibleWhen/requiredWhen.`,
      `${path}.logic`,
    );
  }
  const options = parseFormstackChoices(getValue(raw, "options", "choices"));
  const allowOther = bool(getValue(raw, "option_other", "options_other", "allowOther", "other"));
  if (bool(getValue(raw, "option_rand", "options_random", "randomize"))) {
    randomisation.push({ fieldKey: key });
    importerIssue(
      ctx,
      "formstack-randomisation-mapped",
      `Randomised option order on "${label}" was mapped to the shared survey randomisation capability; review the generated ordering policy.`,
      `${path}.option_rand`,
    );
  }
  if (getValue(raw, "rowchoices_rand") === true || getValue(raw, "rowchoices_rand") === 1) {
    importerIssue(
      ctx,
      "formstack-randomisation-preserved",
      `Matrix row randomisation on "${label}" was preserved in extensions; CrownForms renders matrix rows in declared order.`,
      `${path}.rowchoices_rand`,
    );
  }
  const validation: FormValidation = {};
  const validationRaw = asRecord(getValue(raw, "validation"));
  const min = finiteNumber(getValue(raw, "min_value", "minValue", "min") ?? getValue(validationRaw, "min"));
  const max = finiteNumber(getValue(raw, "max_value", "maxValue", "max") ?? getValue(validationRaw, "max"));
  const minLength = finiteNumber(getValue(raw, "minlength", "minLength") ?? getValue(validationRaw, "minLength"));
  const maxLength = finiteNumber(getValue(raw, "maxlength", "maxLength") ?? getValue(validationRaw, "maxLength"));
  if (min !== undefined) validation.min = min;
  if (max !== undefined) validation.max = max;
  if (minLength !== undefined) validation.minLength = Math.max(0, Math.round(minLength));
  if (maxLength !== undefined) validation.maxLength = Math.max(0, Math.round(maxLength));
  const typesRaw = text(getValue(raw, "types", "accept", "allowedTypes"));
  const accept = typesRaw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => (item.startsWith(".") || item.includes("/") ? item : `.${item}`));
  if (accept.length > 0) validation.accept = accept;
  const maxSize = finiteNumber(getValue(raw, "max_size", "maxSize", "maxFileSize"));
  if (maxSize !== undefined) validation.maxFileSizeMb = Math.max(1, Math.round(maxSize > 1024 * 1024 ? maxSize / (1024 * 1024) : maxSize));
  const maxFiles = finiteNumber(getValue(raw, "max_files", "maxFiles"));
  if (maxFiles !== undefined) validation.maxFiles = Math.max(1, Math.round(maxFiles));
  const useSlider = bool(getValue(raw, "use_slider", "useSlider"));

  let field: FormField;
  if (["name", "fullname"].includes(type)) {
    const children: FormField[] = [];
    const add = (suffix: string, childLabel: string, include: boolean, requiredChild = false): void => {
      if (!include) return;
      children.push(
        baseField(makeFieldKey(`${key}_${suffix}`, usedKeys, suffix), "text", childLabel, {
          ...(requiredChild && required ? { required: true } : {}),
        }),
      );
    };
    add("prefix", "Prefix", bool(getValue(raw, "show_prefix")));
    add("first", "First name", true, true);
    add("middle", "Middle name", bool(getValue(raw, "show_middle")));
    add("initial", "Middle initial", bool(getValue(raw, "show_initial")));
    add("last", "Last name", true, true);
    add("suffix", "Suffix", bool(getValue(raw, "show_suffix")));
    field = baseField(key, "group", label, { ...common, children });
  } else if (type === "address") {
    field = baseField(key, "address", label, common);
    if (bool(getValue(raw, "show_country"))) extension.formstack = { ...extension.formstack, raw };
  } else if (["text", "shortanswer", "string"].includes(type)) {
    field = baseField(key, "text", label, common);
  } else if (["textarea", "longanswer", "multiline"].includes(type)) {
    field = baseField(key, "textarea", label, common);
  } else if (type === "email") {
    field = baseField(key, "email", label, common);
  } else if (["phone", "phonenumber"].includes(type)) {
    field = baseField(key, "phone", label, common);
  } else if (["url", "website"].includes(type)) {
    field = baseField(key, "url", label, common);
  } else if (type === "number") {
    if (useSlider) {
      const rangeMin = min ?? 0;
      const rangeMax = max ?? 100;
      field = baseField(key, "range", label, {
        ...common,
        range: { min: rangeMin, max: Math.max(rangeMin + 1, rangeMax), step: Math.max(1, finiteNumber(getValue(raw, "step")) ?? 1), showValue: true },
        validation: { min: rangeMin, max: Math.max(rangeMin + 1, rangeMax) },
      });
    } else {
      field = baseField(key, "number", label, common);
    }
  } else if (["date", "datefield"].includes(type)) {
    field = baseField(key, "date", label, common);
  } else if (["datetime", "datetimefield"].includes(type)) {
    const dateOnly = getValue(raw, "show_time") === false || getValue(raw, "show_time") === 0 || getValue(raw, "date_only") === true;
    field = baseField(key, dateOnly ? "date" : "datetime", label, common);
  } else if (type === "time") {
    field = baseField(key, "time", label, common);
  } else if (["select", "dropdown", "list"].includes(type)) {
    field = baseField(key, "select", label, { ...common, options, ...(allowOther ? { allowOther: true } : {}) });
  } else if (["radio", "radiobuttons"].includes(type)) {
    field = baseField(key, "radio", label, { ...common, options, ...(allowOther ? { allowOther: true } : {}) });
  } else if (type === "checkbox") {
    field = baseField(key, "checkboxes", label, { ...common, multiple: true, options, ...(allowOther ? { allowOther: true } : {}) });
  } else if (["singlecheckbox", "consent"].includes(type)) {
    field = baseField(key, "checkbox", label, common);
  } else if (["yesno", "boolean"].includes(type)) {
    field = baseField(key, "radio", label, {
      ...common,
      options: options.length > 0 ? options : [{ label: "Yes", value: "Yes" }, { label: "No", value: "No" }],
    });
  } else if (type === "matrix") {
    let rows = parseLinesChoices(getValue(raw, "rowchoices", "rows"));
    let columns = parseLinesChoices(getValue(raw, "columnchoices", "columns"));
    if (rows.length === 0) rows = options;
    if (columns.length === 0) {
      columns = [
        { label: "Yes", value: "yes" },
        { label: "No", value: "no" },
      ];
      importerIssue(ctx, "formstack-matrix-default-columns", `Matrix "${label}" did not include column choices; Yes/No columns were used.`, path);
    }
    field = baseField(key, "matrix", label, {
      ...common,
      matrix: { rows, columns, multiple: getValue(raw, "one_per_row") === 0 || getValue(raw, "one_per_row") === "0" },
    });
  } else if (type === "file") {
    field = baseField(key, "file", label, {
      ...common,
      ...(bool(getValue(raw, "multiple")) ? { multiple: true } : {}),
      ...(accept.length > 0 ? { validation: { accept } } : {}),
    });
  } else if (type === "image") {
    field = baseField(key, "image", label, common);
  } else if (type === "signature") {
    field = baseField(key, "signature", label, common);
  } else if (["richtext", "description", "html", "info", "instructions"].includes(type)) {
    const contentRaw = getValue(raw, "text", "content", "html");
    const content = typeof contentRaw === "string" && contentRaw.trim() ? contentRaw : label;
    field = baseField(key, "static", label || "Information", { ...common, content });
  } else if (type === "embed") {
    importerIssue(
      ctx,
      "formstack-embed-preserved",
      `Embed field "${label}" was preserved as raw metadata and not executed; replace it with an approved CrownForms static block/component.`,
      path,
    );
    field = baseField(key, "static", label || "Embedded content", {
      ...common,
      content: "Embedded content preserved from Formstack; replace with an approved CrownForms block.",
    });
  } else if (["product", "payment"].includes(type)) {
    const amount = finiteNumber(getValue(raw, "unit_price", "price", "amount"));
    field = baseField(key, "payment", label, {
      ...common,
      payment: {
        provider: "sandbox",
        ...(amount !== undefined ? { amount } : {}),
        currency: formstackCurrency(getValue(raw, "currency")),
        description: text(getValue(raw, "description")) || label,
      },
    });
  } else if (type === "creditcard") {
    importerIssue(
      ctx,
      "formstack-creditcard-mapped",
      `Formstack credit card field "${label}" was mapped to a CrownForms payment field; configure a host payment provider instead of collecting raw card data.`,
      path,
    );
    field = baseField(key, "payment", label, {
      ...common,
      payment: { provider: "sandbox", currency: "GBP", description: label },
    });
  } else if (["calculation", "calculated"].includes(type)) {
    importerIssue(
      ctx,
      "formstack-calculation-preserved",
      `Calculated field "${label}" was imported without executable logic; calculation metadata is preserved in extensions.`,
      path,
    );
    field = baseField(key, "calculated", label, common);
  } else if (type === "hidden") {
    field = baseField(key, "hidden", label, {
      ...common,
      ...(getValue(raw, "default_value", "defaultValue") !== undefined ? { defaultValue: getValue(raw, "default_value", "defaultValue") } : {}),
    });
  } else {
    importerIssue(
      ctx,
      "formstack-field-type-unmapped",
      `Formstack field type "${rawType || "unknown"}" on "${label}" is not mapped natively; converted to text with raw payload preserved.`,
      path,
    );
    field = baseField(key, "text", label, common);
  }
  if (Object.keys(validation).length > 0) field.validation = { ...(field.validation ?? {}), ...validation };
  const defaultValue = getValue(raw, "default_value", "defaultValue", "default");
  if (defaultValue !== undefined && defaultValue !== null && typeof defaultValue !== "object" && field.defaultValue === undefined) {
    field.defaultValue = defaultValue;
  }
  return field;
}

export function convertFormstack(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("formstack", options);
  const root = formstackRoot(input);
  if (!root) {
    throw new Error("Formstack imports must be a Formstack form/field API JSON response with fields and Formstack form/field attributes.");
  }
  const formId = text(getValue(root, "id", "formId", "form_id")) || "formstack-form";
  const title = plainText(getValue(root, "name", "title", "label")) || "Imported Formstack form";
  const description = plainText(getValue(root, "description", "notes")) || undefined;
  const rawFields = asArray(getValue(root, "fields")).filter(isRecord);
  const usedKeys = new Set<string>();
  const randomisation: Array<{ fieldKey: string }> = [];
  const sections: FormSection[] = [];
  let currentFields: FormField[] = [];
  let currentTitle = "Questions";
  let currentDescription: string | undefined;
  let sectionIndex = 0;
  const flush = (): void => {
    if (currentFields.length === 0) return;
    sectionIndex += 1;
    sections.push(
      makeSection(`section-${sectionIndex}`, currentTitle, currentFields, {
        ...(currentDescription ? { description: currentDescription } : {}),
      }),
    );
    currentFields = [];
    currentDescription = undefined;
  };
  for (const [fieldIndex, rawField] of rawFields.entries()) {
    const type = canonicalType(getValue(rawField, "type"));
    if (type === "section") {
      flush();
      currentTitle = plainText(getValue(rawField, "heading", "label", "title")) || `Section ${sectionIndex + 1}`;
      currentDescription = plainText(getValue(rawField, "text", "description")) || undefined;
      continue;
    }
    const key = makeFieldKey(
      text(getValue(rawField, "id", "key", "name")) || `field_${fieldIndex + 1}`,
      usedKeys,
      "field",
    );
    currentFields.push(mapFormstackField(ctx, rawField, key, `fields[${fieldIndex}]`, usedKeys, randomisation));
  }
  flush();
  if (sections.length === 0 || sections.every((section) => section.fields.length === 0)) {
    importerIssue(ctx, "formstack-no-fields", "Formstack form did not include any importable fields.");
  }
  if (rawFields.some((field) => canonicalType(getValue(field, "type")) === "embed")) {
    // Individual embed warnings already issued per field.
  }
  const rootPreservedKeys = ["notifications", "confirmations", "integrations", "permissions", "theme", "style", "settings"];
  const hasPreservedRoot = rootPreservedKeys.some((key) => getValue(root, key) !== undefined);
  if (hasPreservedRoot) {
    importerIssue(
      ctx,
      "formstack-settings-preserved",
      "Formstack notifications/confirmations/integrations/theme/permissions were preserved in extensions; configure CrownForms access/actions separately.",
      "settings",
    );
  }
  const submitLabel = plainText(getValue(root, "submit_button_title", "submitButtonTitle", "submit_button_text"));
  const successMessage = plainText(getValue(root, "success_message", "confirmation_message", "thankyou", "thankYouMessage"));
  const form = makeBaseForm({
    id: safeSlug(formId, "formstack-form"),
    name: text(getValue(root, "name", "title")) || title,
    title,
    ...(description ? { description } : {}),
    sections,
    ...(submitLabel || successMessage
      ? {
          submission: {
            ...(submitLabel ? { continueLabel: submitLabel } : {}),
            ...(successMessage ? { message: successMessage } : {}),
          },
        }
      : {}),
  });
  const result = finalizeImportedForm(ctx, form, { sourceId: formId, sourceName: title, extensionKey: "formstack" });
  const existingExtensions = isRecord(result.form.metadata?.extensions) ? result.form.metadata!.extensions! : {};
  const existing = isRecord(existingExtensions.formstack) ? existingExtensions.formstack : {};
  const preserved: Record<string, unknown> = {};
  for (const key of rootPreservedKeys) {
    const value = getValue(root, key);
    if (value !== undefined) preserved[key] = value;
  }
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      formstack: {
        ...existing,
        formId,
        ...(getValue(root, "use_ssl") !== undefined ? { useSsl: getValue(root, "use_ssl") } : {}),
        ...(getValue(root, "inactive") !== undefined ? { inactive: getValue(root, "inactive") } : {}),
        ...preserved,
        rawFields,
        raw: root,
      },
    },
  };
  if (randomisation.length > 0) {
    const surveyConfig = isRecord(existingExtensions.survey) ? existingExtensions.survey : {};
    const existingRules = asArray((surveyConfig as Record<string, unknown>).randomisation).filter(isRecord);
    const known = new Set(existingRules.map((rule) => text(rule.fieldKey)));
    result.form.metadata = {
      ...(result.form.metadata ?? {}),
      extensions: {
        ...(result.form.metadata?.extensions ?? {}),
        survey: {
          ...surveyConfig,
          randomisation: [
            ...existingRules,
            ...randomisation.filter((rule) => !known.has(rule.fieldKey)).map((rule) => ({ fieldKey: rule.fieldKey, mode: "shuffle" })),
          ],
        },
      },
    };
  }
  return result;
}
