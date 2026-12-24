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

/** Case-insensitive property lookup supporting Cognito Forms PascalCase and camelCase exports. */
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
  return text(value).toLowerCase().replace(/[\s_-]+/g, "");
}

const COGNITO_EXACT_TYPES = new Set([
  "Text",
  "ShortText",
  "Textbox",
  "Textarea",
  "LongText",
  "Email",
  "Phone",
  "PhoneNumber",
  "Website",
  "URL",
  "Number",
  "Numeric",
  "Currency",
  "Money",
  "Date",
  "Time",
  "DateTime",
  "Choice",
  "Radio",
  "RadioButton",
  "Dropdown",
  "Select",
  "List",
  "Checkboxes",
  "MultiChoice",
  "Checkbox",
  "SingleCheckbox",
  "YesNo",
  "Rating",
  "Stars",
  "Scale",
  "LinearScale",
  "Slider",
  "NPS",
  "NetPromoterScore",
  "File",
  "FileUpload",
  "Attachment",
  "Upload",
  "Signature",
  "Address",
  "Name",
  "Calculation",
  "Content",
  "Instruction",
  "HTML",
  "Paragraph",
  "Heading",
  "Divider",
  "Section",
  "Page",
  "RepeatingSection",
  "Repeater",
  "Table",
  "Matrix",
  "Likert",
  "Ranking",
  "Order",
  "Payment",
  "Product",
  "Donation",
  "Image",
  "Map",
  "Location",
]);

function cognitoFieldsFromContainer(value: Record<string, unknown>): Record<string, unknown>[] {
  return asArray(getValue(value, "Fields", "fields", "Elements", "elements", "Questions", "questions")).filter(isRecord);
}

function cognitoRoot(input: unknown): Record<string, unknown> | null {
  let candidate: unknown = input;
  if (isRecord(candidate) && isRecord(candidate.data)) {
    const data = candidate.data;
    if (isRecord(data) && (Array.isArray(getValue(data, "Fields")) || Array.isArray(getValue(data, "Sections")) || Array.isArray(getValue(data, "Pages")))) {
      candidate = data;
    }
  }
  if (isRecord(candidate) && isRecord(candidate.form)) {
    const form = candidate.form;
    if (isRecord(form) && (Array.isArray(getValue(form, "Fields")) || Array.isArray(getValue(form, "Sections")))) candidate = form;
  }
  if (!isRecord(candidate)) return null;
  const fields = getValue(candidate, "Fields", "fields");
  const sections = getValue(candidate, "Sections", "sections");
  const pages = getValue(candidate, "Pages", "pages");
  const containers = [sections, pages].filter(Array.isArray) as unknown[][];
  const containerHasFields = containers.some((list) =>
    list.some((item) => {
      if (!isRecord(item)) return false;
      const itemFields = getValue(item, "Fields", "fields");
      return Array.isArray(itemFields) && itemFields.length > 0;
    }),
  );
  const candidateFields = Array.isArray(fields) ? fields : [];
  const candidateSections = Array.isArray(sections) ? sections : [];
  const candidatePages = Array.isArray(pages) ? pages : [];
  const hasCapitalizedFields = Array.isArray(candidate.Fields) && candidate.Fields.length > 0;
  const hasCapitalizedSections =
    (Array.isArray(candidate.Sections) && candidate.Sections.length > 0) ||
    (Array.isArray(candidate.Pages) && candidate.Pages.length > 0);
  if (hasCapitalizedFields || hasCapitalizedSections || containerHasFields) return candidate;
  const flatFields = Array.isArray(fields) ? fields.filter(isRecord) : [];
  if (Array.isArray(fields) && candidateFields.length > 0 && getValue(candidate, "Key", "key") !== undefined) {
    if (flatFields.some((field) => COGNITO_EXACT_TYPES.has(text(getValue(field, "Type", "type"))))) return candidate;
  }
  if (flatFields.length > 0 && flatFields.some((field) => COGNITO_EXACT_TYPES.has(text(getValue(field, "Type", "type"))))) {
    // Require a Cognito-ish title marker to avoid misclassifying lowercase WPForms exports.
    if (typeof candidate.Name === "string" || typeof candidate.Title === "string") return candidate;
  }
  return null;
}

export function looksLikeCognitoForms(value: unknown): boolean {
  return cognitoRoot(value) !== null;
}

function cognitoChoices(raw: unknown): FormChoice[] {
  const items = Array.isArray(raw)
    ? raw
    : isRecord(raw)
      ? Object.entries(raw).map(([key, value]) => (isRecord(value) ? { Id: key, ...value } : { Id: key, Text: value }))
      : [];
  const choices: FormChoice[] = [];
  for (const item of items) {
    if (typeof item === "string" || typeof item === "number") {
      const value = String(item);
      choices.push({ label: value, value });
      continue;
    }
    if (!isRecord(item)) continue;
    const value = text(getValue(item, "Value", "value", "Id", "id", "Key", "key")) || plainText(getValue(item, "Text", "text", "Label", "label", "Title", "title"));
    const label = plainText(getValue(item, "Text", "text", "Label", "label", "Title", "title", "Name", "name")) || value;
    if (!value && !label) continue;
    const fields: Record<string, unknown> = {};
    for (const [key, fieldValue] of Object.entries(item)) {
      if (["value", "id", "key", "text", "label", "title", "name"].includes(key.toLowerCase())) continue;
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

function cognitoValidation(raw: Record<string, unknown>, field: FormField): FormValidation | undefined {
  const validationRaw = isRecord(getValue(raw, "Validation", "validation")) ? (getValue(raw, "Validation", "validation") as Record<string, unknown>) : {};
  const validation: FormValidation = {};
  const min = finiteNumber(getValue(validationRaw, "Min", "min", "MinValue", "minValue") ?? getValue(raw, "Min", "min", "MinValue", "minValue"));
  const max = finiteNumber(getValue(validationRaw, "Max", "max", "MaxValue", "maxValue") ?? getValue(raw, "Max", "max", "MaxValue", "maxValue"));
  const minLength = finiteNumber(
    getValue(validationRaw, "MinLength", "minLength", "MinCharacters", "minCharacters") ??
      getValue(raw, "MinLength", "minLength", "MinCharacters", "minCharacters"),
  );
  const maxLength = finiteNumber(
    getValue(validationRaw, "MaxLength", "maxLength", "MaxCharacters", "maxCharacters") ??
      getValue(raw, "MaxLength", "maxLength", "MaxCharacters", "maxCharacters"),
  );
  if (["number", "range", "rating"].includes(field.type)) {
    if (min !== undefined) validation.min = min;
    if (max !== undefined) validation.max = max;
  }
  if (["text", "textarea", "email", "phone", "url"].includes(field.type)) {
    if (minLength !== undefined) validation.minLength = Math.max(0, Math.round(minLength));
    if (maxLength !== undefined) validation.maxLength = Math.max(0, Math.round(maxLength));
  }
  const pattern = text(getValue(validationRaw, "Pattern", "pattern", "Regex", "regex") ?? getValue(raw, "Pattern", "pattern"));
  if (pattern && field.type === "text") validation.pattern = pattern;
  if (field.type === "file" || field.type === "image") {
    const maxFiles = finiteNumber(getValue(raw, "MaxFiles", "maxFiles", "MaximumFiles", "maximumFiles"));
    const maxSize = finiteNumber(
      getValue(raw, "MaxFileSize", "maxFileSize", "MaxSize", "maxSize", "MaximumFileSize", "maximumFileSize"),
    );
    if (maxFiles !== undefined) validation.maxFiles = Math.max(1, Math.round(maxFiles));
    else if (getValue(raw, "Multiple", "multiple", "AllowMultiple", "allowMultiple") === false) validation.maxFiles = 1;
    if (maxSize !== undefined) {
      validation.maxFileSizeMb = Math.max(1, Math.round(maxSize > 1024 * 1024 ? maxSize / (1024 * 1024) : maxSize));
    }
    const accept = asArray(getValue(raw, "AllowedExtensions", "allowedExtensions", "Accept", "accept", "AllowedTypes", "allowedTypes"))
      .map((item) => text(item))
      .filter(Boolean);
    if (accept.length > 0) validation.accept = accept;
  }
  return Object.keys(validation).length > 0 ? validation : undefined;
}

function mapCognitoField(
  ctx: ImporterContext,
  raw: Record<string, unknown>,
  key: string,
  path: string,
  usedKeys: Set<string>,
): FormField {
  const rawType = text(getValue(raw, "Type", "type"));
  const type = canonicalType(rawType);
  const label =
    plainText(getValue(raw, "Label", "label", "Title", "title", "Text", "text", "Caption", "caption", "Name", "name")) ||
    `Question ${text(getValue(raw, "Id", "id", "Key", "key")) || key}`;
  const hint = plainText(getValue(raw, "Description", "description", "HelpText", "helpText", "Tooltip", "tooltip", "Subtitle", "subtitle")) || undefined;
  const placeholder = plainText(getValue(raw, "Placeholder", "placeholder", "PlaceholderText", "placeholderText")) || undefined;
  const required = bool(getValue(raw, "Required", "required", "IsRequired", "isRequired"));
  const extension = {
    cognitoforms: {
      id: text(getValue(raw, "Id", "id", "Key", "key")) || undefined,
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
  const logicRaw = getValue(raw, "Visibility", "visibility", "ShowIf", "showIf", "Conditions", "conditions", "Rules", "rules", "ConditionalLogic", "conditionalLogic");
  if (logicRaw !== undefined) {
    importerIssue(
      ctx,
      "cognitoforms-logic-preserved",
      `Visibility/conditional rules on "${label}" were preserved in extensions; recreate them with Crown visibleWhen/requiredWhen.`,
      `${path}.logic`,
    );
  }
  const options = cognitoChoices(
    getValue(raw, "Options", "options", "Choices", "choices", "Items", "items", "Answers", "answers"),
  );
  const allowOther = bool(getValue(raw, "AllowOther", "allowOther", "IncludeOther", "includeOther", "Other", "other"));
  const multiple = bool(getValue(raw, "Multiple", "multiple", "AllowMultiple", "allowMultiple", "MultipleSelections", "multipleSelections"));

  let field: FormField;
  if (["text", "shorttext", "textbox", "singleline"].includes(type)) {
    field = baseField(key, "text", label, common);
  } else if (["textarea", "longtext", "multilinetext", "richtext"].includes(type)) {
    if (type === "richtext") {
      importerIssue(ctx, "cognitoforms-rich-text-mapped", `Rich text field "${label}" was mapped to a plain textarea.`, path);
    }
    field = baseField(key, "textarea", label, common);
  } else if (type === "email") {
    field = baseField(key, "email", label, common);
  } else if (["phone", "phonenumber"].includes(type)) {
    field = baseField(key, "phone", label, common);
  } else if (["website", "url"].includes(type)) {
    field = baseField(key, "url", label, common);
  } else if (["number", "numeric", "currency", "money"].includes(type)) {
    field = baseField(key, "number", label, common);
  } else if (type === "date") {
    field = baseField(key, "date", label, common);
  } else if (type === "time") {
    field = baseField(key, "time", label, common);
  } else if (type === "datetime") {
    field = baseField(key, "datetime", label, common);
  } else if (["choice", "radio", "radiobutton"].includes(type)) {
    field = baseField(key, "radio", label, { ...common, options, ...(allowOther ? { allowOther: true } : {}) });
  } else if (["dropdown", "select", "list"].includes(type)) {
    field = baseField(key, "select", label, { ...common, options, ...(allowOther ? { allowOther: true } : {}) });
  } else if (["checkboxes", "multichoice", "checkboxlist", "checkboxgroup"].includes(type)) {
    field = baseField(key, "checkboxes", label, { ...common, multiple: true, options, ...(allowOther ? { allowOther: true } : {}) });
  } else if (["checkbox", "singlecheckbox"].includes(type)) {
    field = options.length > 0 ? baseField(key, "checkboxes", label, { ...common, multiple: true, options }) : baseField(key, "checkbox", label, common);
  } else if (["yesno", "boolean"].includes(type)) {
    field = baseField(key, "radio", label, {
      ...common,
      options: options.length > 0 ? options : [{ label: "Yes", value: "Yes" }, { label: "No", value: "No" }],
    });
  } else if (["rating", "stars"].includes(type)) {
    const max = Math.max(2, Math.round(finiteNumber(getValue(raw, "Max", "max", "MaxValue", "maxValue", "NumberOfStars", "numberOfStars")) ?? 5));
    const labels = asArray(getValue(raw, "Labels", "labels")).map((item) => plainText(item)).filter(Boolean);
    const icon = /heart/i.test(text(getValue(raw, "Icon", "icon", "Shape", "shape"))) ? "heart" : "star";
    field = baseField(key, "rating", label, {
      ...common,
      rating: { min: finiteNumber(getValue(raw, "Min", "min")) ?? 1, max, icon, ...(labels.length > 0 ? { labels } : {}) },
    });
  } else if (["scale", "linearscale", "slider"].includes(type) || ["nps", "netpromoterscore"].includes(type)) {
    const isNps = ["nps", "netpromoterscore"].includes(type);
    const min = finiteNumber(getValue(raw, "Min", "min", "MinValue", "minValue")) ?? (isNps ? 0 : 1);
    const max = finiteNumber(getValue(raw, "Max", "max", "MaxValue", "maxValue")) ?? 10;
    const step = Math.max(1, finiteNumber(getValue(raw, "Step", "step")) ?? 1);
    field = baseField(key, "range", label, {
      ...common,
      range: { min, max: Math.max(min + 1, max), step, showValue: true },
      validation: { min, max: Math.max(min + 1, max) },
    });
  } else if (["file", "fileupload", "attachment", "upload"].includes(type)) {
    const accept = asArray(getValue(raw, "AllowedExtensions", "allowedExtensions", "Accept", "accept", "AllowedTypes", "allowedTypes"))
      .map((item) => text(item))
      .filter(Boolean);
    field = baseField(key, "file", label, {
      ...common,
      ...(multiple ? { multiple: true } : {}),
      ...(accept.length > 0 ? { validation: { accept } } : {}),
    });
  } else if (type === "signature") {
    field = baseField(key, "signature", label, common);
  } else if (type === "address") {
    field = baseField(key, "address", label, common);
  } else if (type === "name") {
    field = baseField(key, "text", label, common);
  } else if (type === "calculation") {
    importerIssue(
      ctx,
      "cognitoforms-calculation-preserved",
      `Calculated field "${label}" was imported without executable logic; calculation metadata is preserved in extensions.`,
      path,
    );
    field = baseField(key, "calculated", label, common);
  } else if (["content", "instruction", "html", "paragraph", "heading", "divider"].includes(type)) {
    const html = typeof getValue(raw, "Html", "html", "Content", "content") === "string"
      ? String(getValue(raw, "Html", "html", "Content", "content"))
      : undefined;
    const content = html?.trim() ? html : plainText(getValue(raw, "Text", "text", "Label", "label")) || label;
    field = baseField(key, "static", label || "Information", { ...common, content });
  } else if (["table", "matrix", "likert"].includes(type)) {
    const rows = cognitoChoices(getValue(raw, "Rows", "rows", "Statements", "statements", "Items", "items"));
    let columns = cognitoChoices(getValue(raw, "Columns", "columns", "Choices", "choices", "Scale", "scale", "Options", "options"));
    if (columns.length === 0) {
      columns = [
        { label: "Yes", value: "yes" },
        { label: "No", value: "no" },
      ];
      importerIssue(ctx, "cognitoforms-matrix-default-columns", `Matrix "${label}" did not include columns; Yes/No columns were used.`, path);
    }
    field = baseField(key, "matrix", label, {
      ...common,
      matrix: { rows, columns, multiple: bool(getValue(raw, "Multiple", "multiple", "MultiSelect", "multiSelect")) },
    });
  } else if (["ranking", "order"].includes(type)) {
    field = baseField(key, "ranking", label, { ...common, options });
  } else if (["payment", "product", "donation"].includes(type)) {
    const amount = finiteNumber(getValue(raw, "Amount", "amount", "Price", "price", "PaymentAmount", "paymentAmount"));
    const currency = text(getValue(raw, "Currency", "currency")) || "GBP";
    field = baseField(key, "payment", label, {
      ...common,
      payment: {
        provider: text(getValue(raw, "Provider", "provider")) || "sandbox",
        ...(amount !== undefined ? { amount } : {}),
        currency: currency.toUpperCase(),
        description: text(getValue(raw, "Description", "description")) || label,
      },
    });
  } else if (type === "image") {
    field = baseField(key, "image", label, common);
  } else if (["map", "location", "locationpicker"].includes(type)) {
    field = baseField(key, "map", label, common);
  } else if (["section", "page", "repeatingsection", "repeater"].includes(type)) {
    const nested = cognitoFieldsFromContainer(raw);
    const children = nested.map((child, index) => {
      const childRawType = text(getValue(child, "Type", "type"));
      const childKey = makeFieldKey(
        text(getValue(child, "Key", "key", "Name", "name", "Id", "id")) || `${key}_${index + 1}`,
        usedKeys,
        `${key}_${index + 1}`,
      );
      return mapCognitoField(ctx, child, childKey, `${path}.fields[${index}]`, usedKeys);
    });
    if (children.length === 0) {
      importerIssue(
        ctx,
        "cognitoforms-container-preserved",
        `Cognito Forms container "${label}" (${rawType || type}) has no nested fields; preserved in extensions.`,
        path,
      );
      field = baseField(key, "static", label || "Section", { ...common, content: label });
    } else {
      const fieldType = ["repeatingsection", "repeater"].includes(type) ? "repeater" : "group";
      field = baseField(key, fieldType, label, {
        ...common,
        children,
        ...(fieldType === "repeater" && finiteNumber(getValue(raw, "MinItems", "minItems")) !== undefined ? { minItems: Math.max(0, Math.round(finiteNumber(getValue(raw, "MinItems", "minItems"))!)) } : {}),
        ...(fieldType === "repeater" && finiteNumber(getValue(raw, "MaxItems", "maxItems")) !== undefined ? { maxItems: Math.max(1, Math.round(finiteNumber(getValue(raw, "MaxItems", "maxItems"))!)) } : {}),
      });
    }
  } else {
    importerIssue(
      ctx,
      "cognitoforms-field-type-unmapped",
      `Cognito Forms field type "${rawType || "unknown"}" on "${label}" is not mapped natively; converted to text with raw payload preserved.`,
      path,
    );
    field = baseField(key, "text", label, common);
  }
  const validation = cognitoValidation(raw, field);
  if (validation) field.validation = { ...(field.validation ?? {}), ...validation };
  const defaultValue = getValue(raw, "DefaultValue", "defaultValue", "Value", "value");
  if (defaultValue !== undefined && defaultValue !== null && typeof defaultValue !== "object" && field.defaultValue === undefined) {
    field.defaultValue = defaultValue;
  }
  return field;
}

export function convertCognitoForms(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("cognitoforms", options);
  const root = cognitoRoot(input);
  if (!root) throw new Error("Cognito Forms imports must be a form JSON object containing Fields (or Sections/Pages with fields).");
  const formId = text(getValue(root, "Key", "key", "Id", "id")) || "cognitoforms-form";
  const title = plainText(getValue(root, "Name", "name", "Title", "title")) || "Imported Cognito Forms form";
  const description = plainText(getValue(root, "Description", "description")) || undefined;
  const usedKeys = new Set<string>();
  const sections: FormSection[] = [];
  const rawSections = asArray(getValue(root, "Sections", "sections", "Pages", "pages")).filter(isRecord);
  if (rawSections.length > 0) {
    for (const [sectionIndex, rawSection] of rawSections.entries()) {
      const sectionTitle = plainText(getValue(rawSection, "Title", "title", "Name", "name", "Label", "label")) || `Section ${sectionIndex + 1}`;
      const sectionDescription = plainText(getValue(rawSection, "Description", "description")) || undefined;
      const rawFields = cognitoFieldsFromContainer(rawSection);
      const fields = rawFields.map((rawField, fieldIndex) => {
        const rawType = canonicalType(getValue(rawField, "Type", "type"));
        if (["section", "page"].includes(rawType)) {
          const nested = cognitoFieldsFromContainer(rawField);
          const label = plainText(getValue(rawField, "Label", "label", "Title", "title", "Name", "name")) || `Section ${fieldIndex + 1}`;
          if (nested.length === 0) return null;
          const children = nested.map((child, childIndex) => {
            const childKey = makeFieldKey(
              text(getValue(child, "Key", "key", "Name", "name", "Id", "id")) || `${sectionIndex + 1}_${fieldIndex + 1}_${childIndex + 1}`,
              usedKeys,
              "field",
            );
            return mapCognitoField(ctx, child, childKey, `sections[${sectionIndex}].fields[${fieldIndex}].fields[${childIndex}]`, usedKeys);
          });
          return baseField(
            makeFieldKey(text(getValue(rawField, "Key", "key", "Id", "id")) || `section_${sectionIndex + 1}_${fieldIndex + 1}`, usedKeys, "section"),
            "group",
            label,
            { children },
          );
        }
        const key = makeFieldKey(
          text(getValue(rawField, "Key", "key", "Name", "name", "Id", "id")) || `${sectionIndex + 1}_${fieldIndex + 1}`,
          usedKeys,
          "field",
        );
        return mapCognitoField(ctx, rawField, key, `sections[${sectionIndex}].fields[${fieldIndex}]`, usedKeys);
      }).filter((field): field is FormField => field !== null);
      sections.push(
        makeSection(safeSlug(`section_${text(getValue(rawSection, "Id", "id", "Key", "key")) || sectionIndex + 1}`, `section-${sectionIndex + 1}`), sectionTitle, fields, {
          ...(sectionDescription ? { description: sectionDescription } : {}),
        }),
      );
    }
  } else {
    const flatFields = asArray(getValue(root, "Fields", "fields", "Elements", "elements")).filter(isRecord);
    let currentFields: FormField[] = [];
    let currentTitle: string | undefined;
    let sectionIndex = 0;
    const flush = (): void => {
      if (currentFields.length === 0 && sections.length > 0) return;
      sectionIndex += 1;
      sections.push(makeSection(`section-${sectionIndex}`, currentTitle || `Section ${sectionIndex}`, currentFields));
      currentFields = [];
      currentTitle = undefined;
    };
    for (const [fieldIndex, rawField] of flatFields.entries()) {
      const rawType = canonicalType(getValue(rawField, "Type", "type"));
      if (["section", "page"].includes(rawType)) {
        const nested = cognitoFieldsFromContainer(rawField);
        const label = plainText(getValue(rawField, "Label", "label", "Title", "title", "Name", "name")) || `Section ${sectionIndex + 2}`;
        if (nested.length === 0) {
          flush();
          currentTitle = label;
          continue;
        }
        const key = makeFieldKey(
          text(getValue(rawField, "Key", "key", "Id", "id")) || `section_${sectionIndex + 1}`,
          usedKeys,
          "section",
        );
        const container = mapCognitoField(ctx, rawField, key, `fields[${fieldIndex}]`, usedKeys);
        currentFields.push(container);
        continue;
      }
      const key = makeFieldKey(
        text(getValue(rawField, "Key", "key", "Name", "name", "Id", "id")) || `field_${fieldIndex + 1}`,
        usedKeys,
        "field",
      );
      currentFields.push(mapCognitoField(ctx, rawField, key, `fields[${fieldIndex}]`, usedKeys));
    }
    flush();
  }
  if (sections.length === 0 || sections.every((section) => section.fields.length === 0)) {
    importerIssue(ctx, "cognitoforms-no-fields", "Cognito Forms export did not include any importable fields.");
  }
  const settings = getValue(root, "Settings", "settings");
  if (isRecord(settings) && Object.keys(settings).length > 0) {
    importerIssue(ctx, "cognitoforms-settings-preserved", "Cognito Forms settings were preserved in extensions; configure CrownForms access/submission settings separately.", "settings");
  }
  const confirmationMessage = plainText(getValue(root, "ConfirmationMessage", "confirmationMessage", "SuccessMessage", "successMessage", "ThankYouMessage", "thankYouMessage"));
  const submitLabel = plainText(getValue(root, "SubmitButtonText", "submitButtonText", "SubmitLabel", "submitLabel"));
  const form = makeBaseForm({
    id: safeSlug(formId, "cognitoforms-form"),
    name: text(getValue(root, "Name", "name", "Title", "title")) || title,
    title,
    ...(description ? { description } : {}),
    sections,
    ...(confirmationMessage || submitLabel
      ? {
          submission: {
            ...(confirmationMessage ? { message: confirmationMessage } : {}),
            ...(submitLabel ? { continueLabel: submitLabel } : {}),
          },
        }
      : {}),
  });
  const result = finalizeImportedForm(ctx, form, { sourceId: formId, sourceName: title, extensionKey: "cognitoforms" });
  const existingExtensions = isRecord(result.form.metadata?.extensions) ? result.form.metadata!.extensions! : {};
  const existing = isRecord(existingExtensions.cognitoforms) ? existingExtensions.cognitoforms : {};
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      cognitoforms: {
        ...existing,
        formId,
        ...(getValue(root, "Key", "key") !== undefined ? { key: text(getValue(root, "Key", "key")) } : {}),
        ...(settings !== undefined ? { settings } : {}),
        ...(typeof getValue(root, "Theme", "theme") === "string" ? { theme: text(getValue(root, "Theme", "theme")) } : {}),
        rawFields: asArray(getValue(root, "Fields", "fields")),
        ...(rawSections.length > 0 ? { rawSections } : {}),
        fieldCount: sections.reduce((total, section) => total + section.fields.length, 0),
      },
    },
  };
  const npsFields: Array<{ fieldKey: string; label?: string }> = [];
  const collectNps = (fields: FormField[]): void => {
    for (const field of fields) {
      const ext = field.extensions?.cognitoforms;
      if (isRecord(ext) && ["nps", "netpromoterscore"].includes(canonicalType(ext.type))) {
        npsFields.push({ fieldKey: field.key, label: field.label });
      }
      if (field.children?.length) collectNps(field.children);
    }
  };
  for (const section of result.form.sections) collectNps(section.fields);
  result.form = withSurveyNpsFields(result.form, npsFields);
  return result;
}
