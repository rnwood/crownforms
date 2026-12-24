import type { ConversionResult, FormDefinition, FormField } from "../../model/types";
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

function looksLikeJotform(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const candidate = isRecord(value.form) ? value.form : value;
  if (isRecord(candidate.questions) && (typeof candidate.title === "string" || typeof candidate.id === "string")) return true;
  return (
    Array.isArray(candidate.questions) &&
    candidate.questions.some(
      (item) =>
        isRecord(item) &&
        typeof item.type === "string" &&
        (item.type.startsWith("control_") || item.qid !== undefined || typeof item.name === "string"),
    )
  );
}

export { looksLikeJotform };

function jotformOptionList(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    return raw
      .split(/[|\n]/)
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => {
        const [label, value] = item.split("=");
        return value ? { label: (label ?? "").trim(), value: value.trim() } : item;
      });
  }
  return [];
}

function mapJotformType(type: string): FormField["type"] {
  switch (type) {
    case "control_textbox":
    case "control_text":
      return "text";
    case "control_textarea":
      return "textarea";
    case "control_email":
      return "email";
    case "control_phone":
      return "phone";
    case "control_number":
    case "control_currency":
      return "number";
    case "control_date":
    case "control_datetime":
      return "date";
    case "control_time":
      return "time";
    case "control_dropdown":
      return "select";
    case "control_radio":
      return "radio";
    case "control_checkbox":
    case "control_checkboxes":
      return "checkboxes";
    case "control_fileupload":
      return "file";
    case "control_imageupload":
      return "image";
    case "control_signature":
      return "signature";
    case "control_rating":
    case "control_scale":
      return "rating";
    case "control_fullname":
    case "control_address":
      return "group";
    case "control_heading":
    case "control_html":
      return "html";
    case "control_pagebreak":
    case "control_divider":
      return "divider";
    case "control_payment":
      return "payment";
    default:
      return "unknown";
  }
}

function convertJotformQuestion(
  raw: Record<string, unknown>,
  ctx: ImporterContext,
  usedKeys: Set<string>,
  path: string,
): FormField | null {
  const qtype = text(raw.type).toLowerCase();
  const sourceName = text(raw.name) || text(raw.qid) || text(raw.text) || "question";
  const key = makeFieldKey(sourceName, usedKeys, "question");
  const mapped = mapJotformType(qtype);
  const label = text(raw.text) || text(raw.label) || sourceName;
  if (qtype === "control_pagebreak" || qtype === "control_divider") {
    if (qtype === "control_pagebreak") importerIssue(ctx, "jotform-pagebreak-flattened", "Jotform page breaks were flattened into the single imported section.", path);
    return mapped === "divider" ? baseField(key, "divider", label) : null;
  }
  if (mapped === "unknown") {
    importerIssue(ctx, "jotform-question-unsupported", `Jotform question type "${qtype}" is not supported natively and was preserved as an unknown field.`, path);
  }
  const field = baseField(key, mapped, label, { extensions: { jotform: { type: qtype, ...(sourceName ? { name: sourceName } : {}) } } });
  if (text(raw.description)) field.hint = text(raw.description);
  if (text(raw.hint)) field.hint = text(raw.hint);
  if (text(raw.placeholder)) field.placeholder = text(raw.placeholder);
  if (bool(raw.required) || text(raw.required).toLowerCase() === "yes") field.required = true;
  if (text(raw.readonly) === "yes" || bool(raw.readonly)) field.readOnly = true;

  const options = jotformOptionList(raw.options);
  if (mapped === "radio" || mapped === "checkboxes" || mapped === "select") {
    const choices = normalizeChoices(options, ctx, `${path}.options`);
    if (choices.length > 0) field.options = choices;
    if (mapped === "checkboxes" && choices.length <= 1 && qtype === "control_checkbox") field.type = "checkbox";
    if (mapped === "checkboxes") field.multiple = true;
    if (text(raw.defaultValue) === "Yes" || bool(raw.defaultValue) === true) field.defaultValue = mapped === "checkboxes" ? [] : "Yes";
  }
  if (mapped === "rating") {
    const max = finiteNumber(raw.maxValue) ?? finiteNumber(raw.ratingMax) ?? (qtype === "control_scale" ? 10 : 5);
    field.rating = { min: 1, max, icon: qtype === "control_scale" ? "number" : "star" };
  }
  if (qtype === "control_fullname") {
    field.type = "group";
    field.children = [
      baseField(makeFieldKey(`${sourceName}_first`, usedKeys, "first"), "text", "First name"),
      baseField(makeFieldKey(`${sourceName}_last`, usedKeys, "last"), "text", "Last name"),
    ];
  }
  if (qtype === "control_address") {
    field.type = "address";
    field.address = {
      fields: [
        { key: "addr_line1", label: "Address line 1", required: true, autocomplete: "address-line1" },
        { key: "addr_line2", label: "Address line 2", autocomplete: "address-line2" },
        { key: "city", label: "Town or city", required: true, autocomplete: "address-level2" },
        { key: "state", label: "County or state", autocomplete: "address-level1" },
        { key: "postal", label: "Postcode", required: true, autocomplete: "postal-code" },
        { key: "country", label: "Country", autocomplete: "country-name" },
      ],
    };
  }
  if (mapped === "rating" || mapped === "number") {
    const min = finiteNumber(raw.minValue);
    const max = finiteNumber(raw.maxValue);
    if (min !== undefined || max !== undefined) {
      field.validation = { ...(field.validation ?? {}), ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) };
    }
  }
  if (mapped === "signature") {
    field.required = field.required || bool(raw.required);
  }
  if (mapped === "payment") {
    field.payment = {
      provider: text(raw.paymentType) || text(raw.gateway) || "sandbox",
      currency: text(raw.currency).toUpperCase() || "GBP",
      ...(text(raw.paymentAmount) ? { amount: finiteNumber(raw.paymentAmount) ?? text(raw.paymentAmount) } : {}),
      ...(text(raw.description) ? { description: text(raw.description) } : {}),
      testMode: true,
    };
  }
  if (mapped === "image") {
    field.image = { ...(field.image ?? {}), ...(bool(raw.multiple) ? { multiple: true } : {}) };
  }
  if (raw.conditionalLogic || raw.conditions) {
    field.extensions = {
      ...(field.extensions ?? {}),
      jotform: { ...(isRecord(field.extensions?.jotform) ? field.extensions.jotform : {}), conditionalLogic: raw.conditionalLogic ?? raw.conditions },
    };
    importerIssue(ctx, "jotform-conditions-preserved", "Jotform conditional logic was preserved in extensions; convert rules to Crown Expression conditions as needed.", path);
  }
  if (mapped === "html") {
    field.content = text(raw.text) || text(raw.content) || `<p>${label}</p>`;
  }
  if (mapped === "unknown") {
    field.extensions = { ...(field.extensions ?? {}), jotform: { ...(isRecord(field.extensions?.jotform) ? field.extensions.jotform : {}), raw } };
  }
  return field;
}

export function convertJotform(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("jotform", options);
  const source = isRecord(input) && isRecord(input.form) ? input.form : asRecord(input);
  const rawQuestions: Array<Record<string, unknown>> = Array.isArray(source.questions)
    ? source.questions.filter(isRecord)
    : Object.values(asRecord(source.questions))
        .filter(isRecord)
        .sort((a, b) => Number(text(a.order, "0")) - Number(text(b.order, "0")) || text(a.qid).localeCompare(text(b.qid)));
  const usedKeys = new Set<string>();
  const fields = rawQuestions
    .map((question, index) => convertJotformQuestion(question, ctx, usedKeys, `questions[${text(question.qid) || index}]`))
    .filter((field): field is FormField => field !== null);
  const properties = asRecord(source.properties);
  const title = text(source.title) || "Imported Jotform";
  const id = text(source.id) || `jotform-${safeSlug(title)}`;
  const message = text(properties.thanktext);
  const form = makeBaseForm({
    id,
    name: text(source.name) || title,
    title,
    ...(text(source.description) ? { description: text(source.description) } : {}),
    sections: [makeSection("form", "Form", fields)],
    ...(message || text(properties.thankurl)
      ? { submission: { ...(message ? { message } : {}), ...(text(properties.thankurl) ? { redirectUrl: text(properties.thankurl) } : {}) } }
      : {}),
  });
  form.metadata = {
    ...(form.metadata ?? {}),
    extensions: {
      jotform: {
        ...(source.properties ? { properties: source.properties } : {}),
        ...(asArray(source.notifications).length > 0 ? { notifications: source.notifications } : {}),
        ...(source.conditional_logic ? { conditionalLogic: source.conditional_logic } : {}),
      },
    },
  };
  if (source.conditional_logic || asArray(source.notifications).length > 0) {
    importerIssue(ctx, "jotform-settings-preserved", "Jotform notifications/conditional logic were preserved in extensions and are not executed automatically.");
  }
  return finalizeImportedForm(ctx, form, { sourceId: id, sourceName: title, extensionKey: "jotform" });
}
