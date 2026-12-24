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
import {
  parseXmlDocument,
  xmlAttr,
  xmlChildElements,
  xmlChildren,
  xmlFindAll,
  xmlFindFirst,
  xmlRawText,
  xmlText,
  type XmlNode,
} from "./xml";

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

interface FormAssemblyFieldSpec {
  id: string;
  type: string;
  label: string;
  hint?: string;
  placeholder?: string;
  required: boolean;
  options: FormChoice[];
  defaultValue?: unknown;
  validation: FormValidation;
  calculation?: unknown;
  prefill?: unknown;
  connector?: unknown;
  logic?: unknown;
  rows: FormChoice[];
  columns: FormChoice[];
  content?: string;
  payment?: { amount?: number; currency?: string; description?: string; provider?: string; creditCard?: boolean };
  children?: FormAssemblyFieldSpec[];
  raw: unknown;
}

function parseChoiceList(raw: unknown): FormChoice[] {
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
    const value = text(getValue(item, "value", "id", "name", "key")) || plainText(getValue(item, "label", "text", "title"));
    const label = plainText(getValue(item, "label", "text", "title", "name")) || value;
    if (!value && !label) continue;
    choices.push({ label: label || value, value: value || label });
  }
  return choices;
}

function numberField(raw: unknown): number | undefined {
  return finiteNumber(typeof raw === "string" || typeof raw === "number" ? raw : undefined);
}

function boolField(raw: unknown): boolean {
  return bool(typeof raw === "string" ? raw.trim().toLowerCase() : raw);
}

function fieldSpecFromJson(record: Record<string, unknown>): FormAssemblyFieldSpec {
  const id = text(getValue(record, "id", "key", "name", "fieldId", "tfaId")) || "field";
  const type = text(getValue(record, "type", "fieldType", "inputType", "dataType"));
  const label =
    plainText(getValue(record, "label", "title", "question", "text", "name")) || `Question ${id}`;
  const hint = plainText(getValue(record, "hint", "help", "helpText", "description", "subtitle")) || undefined;
  const placeholder = plainText(getValue(record, "placeholder", "placeholderText")) || undefined;
  const required = boolField(getValue(record, "required", "mandatory", "isRequired"));
  const options = parseChoiceList(getValue(record, "options", "choices", "answers", "items"));
  const validation: FormValidation = {};
  const validationRaw = asRecord(getValue(record, "validation"));
  const min = finiteNumber(getValue(record, "min", "minValue", "min_value") ?? getValue(validationRaw, "min"));
  const max = finiteNumber(getValue(record, "max", "maxValue", "max_value") ?? getValue(validationRaw, "max"));
  const minLength = finiteNumber(getValue(record, "minLength", "min_length", "minlength") ?? getValue(validationRaw, "minLength"));
  const maxLength = finiteNumber(getValue(record, "maxLength", "max_length", "maxlength") ?? getValue(validationRaw, "maxLength"));
  if (min !== undefined) validation.min = min;
  if (max !== undefined) validation.max = max;
  if (minLength !== undefined) validation.minLength = Math.max(0, Math.round(minLength));
  if (maxLength !== undefined) validation.maxLength = Math.max(0, Math.round(maxLength));
  const maxFiles = finiteNumber(getValue(record, "maxFiles", "max_files"));
  const maxSize = finiteNumber(getValue(record, "maxFileSize", "maxSize", "max_size"));
  if (maxFiles !== undefined) validation.maxFiles = Math.max(1, Math.round(maxFiles));
  if (maxSize !== undefined) validation.maxFileSizeMb = Math.max(1, Math.round(maxSize > 1024 * 1024 ? maxSize / (1024 * 1024) : maxSize));
  const accept = asArray(getValue(record, "accept", "allowedTypes", "allowed_types", "types"))
    .flatMap((item) => (typeof item === "string" ? item.split(",") : []))
    .map((item) => item.trim())
    .filter(Boolean);
  if (accept.length > 0) validation.accept = accept;
  const paymentRaw = asRecord(getValue(record, "payment"));
  const amount = finiteNumber(getValue(record, "amount", "unit_price", "price") ?? getValue(paymentRaw, "amount"));
  const currency = text(getValue(record, "currency") ?? getValue(paymentRaw, "currency")) || undefined;
  const rows = parseChoiceList(getValue(record, "rows", "rowChoices", "rowchoices"));
  const columns = parseChoiceList(getValue(record, "columns", "columnChoices", "columnchoices"));
  const childrenRaw = asArray(getValue(record, "fields", "children", "elements")).filter(isRecord);
  const spec: FormAssemblyFieldSpec = {
    id,
    type,
    label,
    ...(hint ? { hint } : {}),
    ...(placeholder ? { placeholder } : {}),
    required,
    options,
    ...(getValue(record, "defaultValue", "default", "value") !== undefined
      ? { defaultValue: getValue(record, "defaultValue", "default", "value") }
      : {}),
    validation,
    ...(getValue(record, "calculation", "formula") !== undefined
      ? { calculation: getValue(record, "calculation", "formula") }
      : {}),
    ...(getValue(record, "prefill", "prefillMapping") !== undefined ? { prefill: getValue(record, "prefill", "prefillMapping") } : {}),
    ...(getValue(record, "connector", "connectors", "mapping") !== undefined
      ? { connector: getValue(record, "connector", "connectors", "mapping") }
      : {}),
    ...(getValue(record, "logic", "conditions", "visibility", "rules") !== undefined
      ? { logic: getValue(record, "logic", "conditions", "visibility", "rules") }
      : {}),
    rows,
    columns,
    ...(typeof getValue(record, "content", "html", "text") === "string" ? { content: String(getValue(record, "content", "html", "text")) } : {}),
    ...(amount !== undefined || currency || /creditcard/i.test(type)
      ? { payment: { ...(amount !== undefined ? { amount } : {}), ...(currency ? { currency } : {}), ...(label ? { description: label } : {}), ...(/creditcard/i.test(type) ? { creditCard: true } : {}) } }
      : {}),
    ...(childrenRaw.length > 0 ? { children: childrenRaw.map((child) => fieldSpecFromJson(child)) } : {}),
    raw: record,
  };
  return spec;
}

function xmlChildText(node: XmlNode, ...names: string[]): string {
  for (const name of names) {
    const child = xmlFindFirst(node, name);
    if (child) {
      const value = xmlRawText(child);
      if (value) return value;
    }
  }
  return "";
}

function fieldSpecFromXml(node: XmlNode): FormAssemblyFieldSpec {
  const id = xmlAttr(node, "id", "name", "key") || "field";
  const type = xmlAttr(node, "type") || xmlChildText(node, "type") || "text";
  const titleRaw = xmlChildText(node, "title", "label", "name");
  const label = plainText(titleRaw) || `Question ${id}`;
  const hint = plainText(xmlChildText(node, "description", "hint", "help", "helptext")) || undefined;
  const placeholder = plainText(xmlChildText(node, "placeholder")) || undefined;
  const required = boolField(xmlChildText(node, "required", "mandatory"));
  const options: FormChoice[] = [];
  for (const optionNode of xmlFindAll(node, "option")) {
    const value = xmlAttr(optionNode, "value", "id", "key");
    const optionLabel = plainText(xmlAttr(optionNode, "label", "text") || xmlText(optionNode));
    if (!value && !optionLabel) continue;
    options.push({ label: optionLabel || value, value: value || optionLabel });
  }
  const optionsText = xmlChildText(node, "options", "choices");
  if (options.length === 0 && optionsText) options.push(...parseChoiceList(optionsText));
  const validation: FormValidation = {};
  const min = numberField(xmlChildText(node, "min", "minvalue", "min_value"));
  const max = numberField(xmlChildText(node, "max", "maxvalue", "max_value"));
  const minLength = numberField(xmlChildText(node, "minlength", "min_length"));
  const maxLength = numberField(xmlChildText(node, "maxlength", "max_length"));
  if (min !== undefined) validation.min = min;
  if (max !== undefined) validation.max = max;
  if (minLength !== undefined) validation.minLength = Math.max(0, Math.round(minLength));
  if (maxLength !== undefined) validation.maxLength = Math.max(0, Math.round(maxLength));
  const typesRaw = xmlChildText(node, "types", "accept", "allowedtypes");
  const accept = typesRaw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => (item.startsWith(".") || item.includes("/") ? item : `.${item}`));
  if (accept.length > 0) validation.accept = accept;
  const maxFiles = numberField(xmlChildText(node, "maxfiles", "max_files"));
  const maxSize = numberField(xmlChildText(node, "maxsize", "max_size", "maxfilesize"));
  if (maxFiles !== undefined) validation.maxFiles = Math.max(1, Math.round(maxFiles));
  if (maxSize !== undefined) validation.maxFileSizeMb = Math.max(1, Math.round(maxSize > 1024 * 1024 ? maxSize / (1024 * 1024) : maxSize));
  const calculation = xmlChildText(node, "calculation", "formula") || undefined;
  const prefill = xmlChildText(node, "prefill", "prefillmapping") || undefined;
  const connector = xmlChildText(node, "connector", "connectors", "mapping") || undefined;
  const logic = xmlChildText(node, "logic", "conditions", "visibility", "rules") || undefined;
  const rows = parseChoiceList(xmlChildText(node, "rows", "rowchoices"));
  const columns = parseChoiceList(xmlChildText(node, "columns", "columnchoices"));
  const childFieldNodes = xmlChildren(node, "field");
  const amount = numberField(xmlChildText(node, "amount", "unit_price", "price"));
  const currency = xmlChildText(node, "currency") || undefined;
  const contentRaw = xmlChildText(node, "content", "html", "text");
  const rawRecord: Record<string, unknown> = {
    id,
    type,
    title: titleRaw || label,
    ...(hint ? { description: hint } : {}),
    ...(placeholder ? { placeholder } : {}),
    required,
    ...(boolField(xmlChildText(node, "multiple")) ? { multiple: true } : {}),
    options,
    ...(calculation ? { calculation } : {}),
    ...(prefill ? { prefill } : {}),
    ...(connector ? { connector } : {}),
    ...(logic ? { logic } : {}),
    ...(rows.length > 0 ? { rows } : {}),
    ...(columns.length > 0 ? { columns } : {}),
  };
  return {
    id,
    type,
    label,
    ...(hint ? { hint } : {}),
    ...(placeholder ? { placeholder } : {}),
    required,
    options,
    ...(xmlChildText(node, "default", "defaultvalue", "default_value")
      ? { defaultValue: xmlChildText(node, "default", "defaultvalue", "default_value") }
      : {}),
    validation,
    ...(calculation ? { calculation } : {}),
    ...(prefill ? { prefill } : {}),
    ...(connector ? { connector } : {}),
    ...(logic ? { logic } : {}),
    rows,
    columns,
    ...(contentRaw ? { content: contentRaw } : {}),
    ...(amount !== undefined || currency || /creditcard/i.test(type)
      ? { payment: { ...(amount !== undefined ? { amount } : {}), ...(currency ? { currency } : {}), description: label, ...(/creditcard/i.test(type) ? { creditCard: true } : {}) } }
      : {}),
    ...(childFieldNodes.length > 0 ? { children: childFieldNodes.map((child) => fieldSpecFromXml(child)) } : {}),
    raw: rawRecord,
  };
}

function mapFormAssemblyField(
  ctx: ImporterContext,
  spec: FormAssemblyFieldSpec,
  key: string,
  path: string,
  usedKeys: Set<string>,
): FormField {
  const type = canonicalType(spec.type);
  const extension = {
    formassembly: {
      id: spec.id,
      type: spec.type,
      required: spec.required,
      raw: spec.raw,
      ...(spec.calculation !== undefined ? { calculation: spec.calculation } : {}),
      ...(spec.prefill !== undefined ? { prefill: spec.prefill } : {}),
      ...(spec.connector !== undefined ? { connector: spec.connector } : {}),
      ...(spec.logic !== undefined ? { logic: spec.logic } : {}),
    },
  };
  const common: Partial<FormField> = {
    ...(spec.hint ? { hint: spec.hint } : {}),
    ...(spec.placeholder ? { placeholder: spec.placeholder } : {}),
    required: spec.required,
    extensions: extension,
  };
  if (spec.logic !== undefined) {
    importerIssue(
      ctx,
      "formassembly-logic-preserved",
      `Conditional logic on "${spec.label}" was preserved in extensions; recreate it with Crown visibleWhen/requiredWhen.`,
      `${path}.logic`,
    );
  }
  if (spec.connector !== undefined) {
    importerIssue(
      ctx,
      "formassembly-connector-preserved",
      `FormAssembly connector/mapping metadata on "${spec.label}" was preserved in extensions; backend integrations are not migrated automatically.`,
      `${path}.connector`,
    );
  }
  if (spec.prefill !== undefined) {
    importerIssue(
      ctx,
      "formassembly-prefill-preserved",
      `FormAssembly prefill mapping on "${spec.label}" was preserved in extensions; configure CrownForms tokens/defaults separately.`,
      `${path}.prefill`,
    );
  }
  const options = spec.options;
  const validation = { ...spec.validation };
  let field: FormField;
  if (["name", "fullname", "personname"].includes(type)) {
    const children: FormField[] = [
      baseField(makeFieldKey(`${key}_firstName`, usedKeys, "firstName"), "text", "First name", { required: spec.required }),
      baseField(makeFieldKey(`${key}_lastName`, usedKeys, "lastName"), "text", "Last name", { required: spec.required }),
    ];
    field = baseField(key, "group", spec.label, { ...common, children });
  } else if (["text", "shorttext", "string", "input", "textfield"].includes(type)) {
    field = baseField(key, "text", spec.label, common);
  } else if (["textarea", "longtext", "multiline", "textareafield"].includes(type)) {
    field = baseField(key, "textarea", spec.label, common);
  } else if (type === "email") {
    field = baseField(key, "email", spec.label, common);
  } else if (["phone", "tel", "phonenumber"].includes(type)) {
    field = baseField(key, "phone", spec.label, common);
  } else if (["url", "website", "link"].includes(type)) {
    field = baseField(key, "url", spec.label, common);
  } else if (["number", "numeric", "currency", "integer", "decimal"].includes(type)) {
    field = baseField(key, "number", spec.label, common);
  } else if (type === "date") {
    field = baseField(key, "date", spec.label, common);
  } else if (["datetime", "datetimefield"].includes(type)) {
    field = baseField(key, "datetime", spec.label, common);
  } else if (type === "time") {
    field = baseField(key, "time", spec.label, common);
  } else if (["select", "dropdown", "list"].includes(type)) {
    field = baseField(key, "select", spec.label, { ...common, options, ...(boolField((spec.raw as Record<string, unknown>)?.option_other) ? { allowOther: true } : {}) });
  } else if (["radio", "radiobutton", "choice", "radiobuttons"].includes(type)) {
    field = baseField(key, "radio", spec.label, { ...common, options, ...(boolField((spec.raw as Record<string, unknown>)?.option_other) ? { allowOther: true } : {}) });
  } else if (["checkboxes", "checkbox", "multicheckbox", "multiselect", "checkboxgroup"].includes(type)) {
    field = baseField(key, "checkboxes", spec.label, { ...common, multiple: true, options, ...(boolField((spec.raw as Record<string, unknown>)?.option_other) ? { allowOther: true } : {}) });
  } else if (["singlecheckbox", "consent", "boolean"].includes(type)) {
    field = baseField(key, "checkbox", spec.label, common);
  } else if (["yesno", "yesorno"].includes(type)) {
    field = baseField(key, "radio", spec.label, {
      ...common,
      options: options.length > 0 ? options : [{ label: "Yes", value: "Yes" }, { label: "No", value: "No" }],
    });
  } else if (["file", "fileupload", "attachment", "upload"].includes(type)) {
    field = baseField(key, "file", spec.label, { ...common, ...(boolField((spec.raw as Record<string, unknown>)?.multiple) ? { multiple: true } : {}) });
  } else if (type === "image") {
    field = baseField(key, "image", spec.label, common);
  } else if (type === "signature") {
    field = baseField(key, "signature", spec.label, common);
  } else if (type === "address") {
    field = baseField(key, "address", spec.label, common);
  } else if (["rating", "starrating"].includes(type)) {
    const max = Math.max(2, Math.round(finiteNumber(validation.max) ?? 5));
    field = baseField(key, "rating", spec.label, { ...common, rating: { min: finiteNumber(validation.min) ?? 1, max, icon: "star" } });
  } else if (["scale", "slider", "range", "linearscale"].includes(type)) {
    const min = finiteNumber(validation.min) ?? 1;
    const max = finiteNumber(validation.max) ?? 10;
    field = baseField(key, "range", spec.label, { ...common, range: { min, max: Math.max(min + 1, max), step: 1, showValue: true }, validation: { min, max: Math.max(min + 1, max) } });
  } else if (["nps", "netpromoterscore"].includes(type)) {
    field = baseField(key, "range", spec.label, {
      ...common,
      range: { min: 0, max: 10, step: 1, showValue: true },
      validation: { min: 0, max: 10 },
      extensions: { ...extension, formassembly: { ...extension.formassembly, nps: true, raw: spec.raw } },
    });
  } else if (["matrix", "grid"].includes(type)) {
    let rows = spec.rows;
    let columns = spec.columns;
    if (rows.length === 0) rows = options;
    if (columns.length === 0) {
      columns = [
        { label: "Yes", value: "yes" },
        { label: "No", value: "no" },
      ];
      importerIssue(ctx, "formassembly-matrix-default-columns", `Matrix "${spec.label}" did not include columns; Yes/No columns were used.`, path);
    }
    field = baseField(key, "matrix", spec.label, { ...common, matrix: { rows, columns, multiple: false } });
  } else if (["ranking", "order"].includes(type)) {
    field = baseField(key, "ranking", spec.label, { ...common, options });
  } else if (["payment", "creditcard", "product", "purchase"].includes(type)) {
    const payment = spec.payment ?? {};
    if (payment.creditCard) {
      importerIssue(
        ctx,
        "formassembly-creditcard-mapped",
        `FormAssembly credit card field "${spec.label}" was mapped to a CrownForms payment field; configure a host payment provider instead of collecting raw card data.`,
        path,
      );
    }
    const currency = (payment.currency ?? "GBP").toUpperCase();
    field = baseField(key, "payment", spec.label, {
      ...common,
      payment: {
        provider: payment.provider ?? "sandbox",
        ...(payment.amount !== undefined ? { amount: payment.amount } : {}),
        currency: ["DOLLAR", "USD", "$"].includes(currency) ? "USD" : ["EURO", "EUR", "€"].includes(currency) ? "EUR" : ["POUND", "GBP", "£"].includes(currency) ? "GBP" : ["YEN", "JPY", "¥"].includes(currency) ? "JPY" : currency,
        description: payment.description ?? spec.label,
      },
    });
  } else if (["calculation", "calculated"].includes(type)) {
    importerIssue(
      ctx,
      "formassembly-calculation-preserved",
      `Calculated field "${spec.label}" was imported without executable logic; calculation metadata is preserved in extensions.`,
      path,
    );
    field = baseField(key, "calculated", spec.label, common);
  } else if (["hidden", "honeypot"].includes(type)) {
    field = baseField(key, "hidden", spec.label, {
      ...common,
      ...(spec.defaultValue !== undefined ? { defaultValue: spec.defaultValue } : {}),
    });
  } else if (["section", "fieldset", "group", "panel"].includes(type)) {
    const children = (spec.children ?? []).map((child, index) => {
      const childKey = makeFieldKey(child.id || `${key}_${index + 1}`, usedKeys, `${key}_${index + 1}`);
      return mapFormAssemblyField(ctx, child, childKey, `${path}.fields[${index}]`, usedKeys);
    });
    field = baseField(key, "group", spec.label, { ...common, children });
  } else if (["html", "richtext", "description", "instructions", "heading", "paragraph", "static", "sectiontext"].includes(type)) {
    const content = spec.content?.trim() ? spec.content : spec.label;
    field = baseField(key, "static", spec.label || "Information", { ...common, content });
  } else {
    importerIssue(
      ctx,
      "formassembly-field-type-unmapped",
      `FormAssembly field type "${spec.type || "unknown"}" on "${spec.label}" is not mapped natively; converted to text with raw payload preserved.`,
      path,
    );
    field = baseField(key, "text", spec.label, common);
  }
  if (validation.min !== undefined || validation.max !== undefined) {
    field.validation = { ...(field.validation ?? {}), ...validation };
  } else if (Object.keys(validation).length > 0) {
    field.validation = { ...(field.validation ?? {}), ...validation };
  }
  if (spec.defaultValue !== undefined && spec.defaultValue !== null && typeof spec.defaultValue !== "object" && field.defaultValue === undefined) {
    field.defaultValue = spec.defaultValue;
  }
  return field;
}

function extractXmlSource(input: unknown): { xml: string; root?: Record<string, unknown> } | null {
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (trimmed.startsWith("<") && /<(?:[a-z0-9]+:)?form\b/i.test(trimmed) && (/tfa_\d+/i.test(trimmed) || (/<page\b/i.test(trimmed) && /<field\b/i.test(trimmed)))) {
      return { xml: trimmed };
    }
    return null;
  }
  let candidate: unknown = input;
  if (isRecord(candidate) && isRecord(candidate.data)) candidate = candidate.data;
  if (isRecord(candidate) && isRecord(candidate.form) && !Array.isArray(candidate.fields)) candidate = candidate.form;
  if (!isRecord(candidate)) return null;
  const xml = getValue(candidate, "xml_data", "xmlData", "formXml", "form_xml", "xml");
  if (typeof xml === "string" && xml.trim().startsWith("<") && /<(?:[a-z0-9]+:)?form\b/i.test(xml)) {
    return { xml, root: candidate };
  }
  return null;
}

function formAssemblyJsonRoot(input: unknown): Record<string, unknown> | null {
  let candidate: unknown = input;
  if (isRecord(candidate) && isRecord(candidate.data)) candidate = candidate.data;
  if (isRecord(candidate) && isRecord(candidate.form) && !Array.isArray(candidate.fields)) candidate = candidate.form;
  if (!isRecord(candidate)) return null;
  if (candidate.formAssembly === true) return candidate;
  if (Array.isArray(getValue(candidate, "fields", "elements")) && getValue(candidate, "form_id", "formId") !== undefined) {
    return candidate;
  }
  const fields = asArray(getValue(candidate, "fields", "elements")).filter(isRecord);
  if (fields.some((field) => ["prefill", "connector", "honeypot"].some((key) => getValue(field, key) !== undefined))) {
    return candidate;
  }
  return null;
}

export function looksLikeFormAssembly(value: unknown): boolean {
  return extractXmlSource(value) !== null || formAssemblyJsonRoot(value) !== null;
}

export function convertFormAssembly(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("formassembly", options);
  const xmlSource = extractXmlSource(input);
  const usedKeys = new Set<string>();
  const sections: FormSection[] = [];
  let title = "Imported FormAssembly form";
  let description: string | undefined;
  let formId = "formassembly-form";
  let rawRoot: unknown = input;
  let kind: "xml" | "json" = "xml";
  let rawXml: string | undefined;
  const npsFields: Array<{ fieldKey: string; label?: string }> = [];

  if (xmlSource) {
    rawXml = xmlSource.xml;
    rawRoot = xmlSource.root ?? input;
    const doc = parseXmlDocument(xmlSource.xml);
    const formNode = xmlFindFirst(doc, "form");
    if (!formNode) throw new Error("FormAssembly XML must contain a form element.");
    formId = xmlAttr(formNode, "id", "name") || text(xmlSource.root ? getValue(xmlSource.root, "id", "form_id", "formId") : "") || "formassembly-form";
    title = plainText(xmlChildText(formNode, "title", "name") || xmlAttr(formNode, "title", "name")) || plainText(xmlSource.root ? getValue(xmlSource.root, "title", "name") : "") || "Imported FormAssembly form";
    description = plainText(xmlChildText(formNode, "description")) || undefined;
    const pageNodes = xmlChildren(formNode, "page");
    const pages: Array<{ title: string; description?: string; fields: XmlNode[] }> =
      pageNodes.length > 0
        ? pageNodes.map((page, index) => ({
            title: plainText(xmlChildText(page, "name", "title", "label")) || `Page ${index + 1}`,
            ...(plainText(xmlChildText(page, "description", "text")) ? { description: plainText(xmlChildText(page, "description", "text")) } : {}),
            fields: xmlChildren(page, "field"),
          }))
        : [{ title: "Questions", fields: xmlChildren(formNode, "field") }];
    for (const [pageIndex, page] of pages.entries()) {
      const fields: FormField[] = [];
      for (const [fieldIndex, fieldNode] of page.fields.entries()) {
        const spec = fieldSpecFromXml(fieldNode);
        const key = makeFieldKey(spec.id || `field_${pageIndex + 1}_${fieldIndex + 1}`, usedKeys, "field");
        const field = mapFormAssemblyField(ctx, spec, key, `pages[${pageIndex}].fields[${fieldIndex}]`, usedKeys);
        fields.push(field);
      }
      sections.push(
        makeSection(safeSlug(`page_${pageIndex + 1}`, `page-${pageIndex + 1}`), page.title, fields, {
          ...(page.description ? { description: page.description } : {}),
        }),
      );
    }
  } else {
    const root = formAssemblyJsonRoot(input);
    if (!root) {
      throw new Error("FormAssembly imports must be a form XML string, an object with xml_data, or a FormAssembly form JSON export with fields.");
    }
    kind = "json";
    rawRoot = root;
    formId = text(getValue(root, "form_id", "formId", "id", "name")) || "formassembly-form";
    title = plainText(getValue(root, "title", "name", "label")) || "Imported FormAssembly form";
    description = plainText(getValue(root, "description", "notes")) || undefined;
    const rawPages = asArray(getValue(root, "pages", "sections")).filter(isRecord);
    if (rawPages.length > 0) {
      for (const [pageIndex, page] of rawPages.entries()) {
        const pageFields = asArray(getValue(page, "fields", "elements", "questions")).filter(isRecord);
        const fields = pageFields.map((rawField, fieldIndex) => {
          const spec = fieldSpecFromJson(rawField);
          const key = makeFieldKey(spec.id || `field_${pageIndex + 1}_${fieldIndex + 1}`, usedKeys, "field");
          return mapFormAssemblyField(ctx, spec, key, `pages[${pageIndex}].fields[${fieldIndex}]`, usedKeys);
        });
        sections.push(
          makeSection(safeSlug(`page_${pageIndex + 1}`, `page-${pageIndex + 1}`), plainText(getValue(page, "name", "title", "label")) || `Page ${pageIndex + 1}`, fields, {
            ...(plainText(getValue(page, "description", "text")) ? { description: plainText(getValue(page, "description", "text")) } : {}),
          }),
        );
      }
    } else {
      const rawFields = asArray(getValue(root, "fields", "elements", "questions")).filter(isRecord);
      const fields = rawFields.map((rawField, fieldIndex) => {
        const spec = fieldSpecFromJson(rawField);
        const key = makeFieldKey(spec.id || `field_${fieldIndex + 1}`, usedKeys, "field");
        return mapFormAssemblyField(ctx, spec, key, `fields[${fieldIndex}]`, usedKeys);
      });
      sections.push(makeSection("questions", "Questions", fields));
    }
    if (root.settings !== undefined || root.submit !== undefined || root.connectors !== undefined) {
      importerIssue(ctx, "formassembly-settings-preserved", "FormAssembly settings/submit/connectors were preserved in extensions; configure CrownForms submission/actions separately.", "settings");
    }
  }

  if (sections.length === 0 || sections.every((section) => section.fields.length === 0)) {
    importerIssue(ctx, "formassembly-no-fields", "FormAssembly export did not include any importable fields.");
  }
  const form = makeBaseForm({
    id: safeSlug(formId, "formassembly-form"),
    name: title,
    title,
    ...(description ? { description } : {}),
    sections,
  });
  const result = finalizeImportedForm(ctx, form, { sourceId: formId, sourceName: title, extensionKey: "formassembly" });
  const existingExtensions = isRecord(result.form.metadata?.extensions) ? result.form.metadata!.extensions! : {};
  const existing = isRecord(existingExtensions.formassembly) ? existingExtensions.formassembly : {};
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      formassembly: {
        ...existing,
        kind,
        formId,
        ...(rawXml ? { rawXml } : {}),
        raw: rawRoot,
      },
    },
  };
  const collectNps = (fields: FormField[]): void => {
    for (const field of fields) {
      const ext = field.extensions?.formassembly;
      if (isRecord(ext) && ext.nps === true) npsFields.push({ fieldKey: field.key, label: field.label });
      if (field.children?.length) collectNps(field.children);
    }
  };
  for (const section of result.form.sections) collectNps(section.fields);
  result.form = withSurveyNpsFields(result.form, npsFields);
  return result;
}
