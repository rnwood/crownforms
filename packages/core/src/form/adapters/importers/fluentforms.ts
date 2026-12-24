import type { ConversionResult, FormDefinition, FormField, FormSection } from "../../model/types";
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

function fluentRoot(input: unknown): Record<string, unknown> {
  const record = asRecord(input);
  if (isRecord(record.form) && (isRecord(record.form.fields) || Array.isArray(record.form.fields))) {
    return { ...record.form, fields: record.form.fields ?? record.fields };
  }
  return record;
}

const FLUENT_ELEMENTS = new Set([
  "input_text",
  "input_email",
  "input_url",
  "input_number",
  "input_password",
  "input_phone",
  "textarea",
  "input_date",
  "input_time",
  "input_datetime",
  "input_radio",
  "input_checkbox",
  "input_select",
  "input_file",
  "input_hidden",
  "input_image",
  "custom_html",
  "section_break",
  "section_heading",
  "payment_method",
  "payment_item",
  "signature",
  "address",
  "rating",
  "range",
  "slider",
  "checkbox",
  "gdpr",
  "terms_and_condition",
  "custom_payment_method",
]);

/** Looks like a Fluent Forms (WordPress) JSON export: `fields` entries with `element` + `attributes`/`settings`. */
export function looksLikeFluentForms(value: unknown): boolean {
  if (!isRecord(value) && !Array.isArray(value)) return false;
  const root = fluentRoot(value);
  const rawFields = Array.isArray(root.fields) ? root.fields : isRecord(root.fields) ? Object.values(root.fields) : [];
  const fields = rawFields.filter(isRecord);
  if (fields.length === 0) {
    return (typeof root.form_title === "string" || typeof root.title === "string") && (Array.isArray(root.fields) || isRecord(root.fields));
  }
  if (Array.isArray(root.components) || Array.isArray(root.elements) || Array.isArray(root.pages)) return false;
  if (fields.some((field) => typeof field.type === "string" && typeof field.settings !== "undefined" && field.element === undefined)) {
    // Likely Ninja Forms/WPForms rather than Fluent's `element` model.
    return false;
  }
  return fields.some(
    (field) =>
      FLUENT_ELEMENTS.has(text(field.element).toLowerCase()) ||
      typeof field.element === "string" ||
      (isRecord(field.attributes) && isRecord(field.settings)),
  );
}

function mapFluentElement(elementRaw: string): FormField["type"] {
  switch (elementRaw) {
    case "input_text":
    case "input_mask":
      return "text";
    case "input_email":
      return "email";
    case "input_url":
      return "url";
    case "input_number":
    case "input_calculated":
      return "number";
    case "input_password":
      return "password";
    case "input_phone":
      return "phone";
    case "textarea":
      return "textarea";
    case "input_date":
    case "input_date_of_birth":
      return "date";
    case "input_time":
      return "time";
    case "input_datetime":
      return "datetime";
    case "input_radio":
      return "radio";
    case "input_checkbox":
    case "input_checkbox_group":
      return "checkboxes";
    case "input_select":
      return "select";
    case "input_file":
    case "input_image":
      return "file";
    case "input_hidden":
      return "hidden";
    case "custom_html":
    case "html":
      return "html";
    case "section_break":
    case "section_heading":
      return "heading";
    case "payment_method":
    case "payment_item":
    case "custom_payment_method":
      return "payment";
    case "signature":
      return "signature";
    case "address":
      return "address";
    case "rating":
      return "rating";
    case "range":
    case "slider":
      return "range";
    case "checkbox":
    case "gdpr":
    case "terms_and_condition":
      return "checkbox";
    case "repeater":
    case "repeater_container":
      return "repeater";
    case "url":
      return "url";
    default:
      return "unknown";
  }
}

function fluentSettings(raw: Record<string, unknown>): Record<string, unknown> {
  const settings = asRecord(raw.settings);
  const attributes = asRecord(raw.attributes);
  return { ...attributes, ...settings };
}

function convertFluentField(
  raw: Record<string, unknown>,
  ctx: ImporterContext,
  usedKeys: Set<string>,
  path: string,
): FormField | null {
  const elementRaw = text(raw.element).toLowerCase();
  if (["submit_button", "submit"].includes(elementRaw)) return null;
  const attributes = asRecord(raw.attributes);
  const settings = fluentSettings(raw);
  const labelSource =
    text(settings.label) ||
    text(settings.admin_label) ||
    text(settings.heading) ||
    text(attributes.name) ||
    text(attributes.id) ||
    text(raw.element) ||
    "Field";
  const type = mapFluentElement(elementRaw);
  if (type === "heading") {
    const key = makeFieldKey(text(attributes.name) || text(attributes.id) || `heading-${usedKeys.size + 1}`, usedKeys, "heading");
    return baseField(key, "heading", labelSource, { extensions: { fluentforms: { element: elementRaw, raw } } });
  }
  if (type === "html") {
    const key = makeFieldKey(text(attributes.name) || text(attributes.id) || `html-${usedKeys.size + 1}`, usedKeys, "html");
    const content = text(settings.html_content) || text(settings.content) || text(settings.label) || "";
    return baseField(key, "html", "", { content, extensions: { fluentforms: { element: elementRaw, raw } } });
  }
  const keySource = text(attributes.name) || text(attributes.id) || text(settings.name) || labelSource;
  const key = makeFieldKey(keySource, usedKeys, "field");
  const field = baseField(key, type, labelSource, {
    extensions: { fluentforms: { element: elementRaw, ...(text(attributes.name) ? { name: text(attributes.name) } : {}) } },
  });
  if (text(attributes.placeholder) || text(settings.placeholder)) field.placeholder = text(attributes.placeholder) || text(settings.placeholder);
  if (text(settings.help_message) || text(settings.description) || text(attributes.description)) {
    field.hint = text(settings.help_message) || text(settings.description) || text(attributes.description);
  }
  if (text(settings.default_value ?? attributes.value) && ["string", "number", "boolean"].includes(typeof (settings.default_value ?? attributes.value))) {
    field.defaultValue = settings.default_value ?? attributes.value;
  }
  const rules = asRecord(settings.validation_rules);
  if (bool(rules.required) || bool(settings.required) || bool(attributes.required)) field.required = true;
  if (text(rules.required_message) || text(settings.required_message)) field.requiredMessage = text(rules.required_message) || text(settings.required_message);
  if (text(settings.conditional_logics) || Array.isArray(settings.conditional_logics)) {
    const logics = settings.conditional_logics;
    if (Array.isArray(logics) ? logics.length > 0 : String(logics ?? "").trim() !== "") {
      importerIssue(ctx, "fluentforms-conditions-preserved", `Conditional logic on "${labelSource}" was preserved in extensions; recreate it using Crown visibleWhen/requiredWhen.`, `${path}.settings.conditional_logics`);
      field.extensions = { ...(field.extensions ?? {}), fluentforms: { ...(isRecord(field.extensions?.fluentforms) ? field.extensions.fluentforms : {}), conditional_logics: logics } };
    }
  }
  const validation: NonNullable<FormField["validation"]> = {};
  const min = finiteNumber(rules.min ?? rules.min_value ?? settings.min);
  const max = finiteNumber(rules.max ?? rules.max_value ?? settings.max);
  const minLength = finiteNumber(rules.min_length ?? settings.min_length);
  const maxLength = finiteNumber(rules.max_length ?? settings.max_length);
  if (min !== undefined) validation.min = min;
  if (max !== undefined) validation.max = max;
  if (minLength !== undefined) validation.minLength = minLength;
  if (maxLength !== undefined) validation.maxLength = maxLength;
  if (text(rules.pattern) || text(attributes.pattern)) validation.pattern = text(rules.pattern) || text(attributes.pattern);
  if (text(rules.min_message)) validation.minMessage = text(rules.min_message);
  if (text(rules.max_message)) validation.maxMessage = text(rules.max_message);
  if (Object.keys(validation).length > 0) field.validation = validation;
  if (type === "radio" || type === "checkboxes" || type === "select" || type === "ranking") {
    const optionsRaw = settings.options ?? raw.options ?? attributes.options;
    const options = normalizeChoices(optionsRaw, ctx, `${path}.settings.options`);
    if (options.length > 0) field.options = options;
    if (type === "checkboxes") field.multiple = true;
    if (type === "select" && (bool(settings.is_multi_select) || bool(attributes.multiple) || bool(settings.multiple))) field.multiple = true;
    if (bool(settings.enable_other) || bool(settings.allow_other)) field.allowOther = true;
  }
  if (type === "checkbox") {
    field.extensions = {
      ...(field.extensions ?? {}),
      fluentforms: { ...(isRecord(field.extensions?.fluentforms) ? field.extensions.fluentforms : {}), tickedValue: text(attributes.value) || "true" },
    };
  }
  if (type === "file" && (bool(settings.multiple) || bool(attributes.multiple))) field.multiple = true;
  if (type === "file") {
    const allowed = settings.allowed_file_types ?? attributes.accept;
    if (Array.isArray(allowed)) {
      field.validation = { ...(field.validation ?? {}), accept: allowed.map((item) => text(item)).filter(Boolean) };
    } else if (typeof allowed === "string" && allowed.trim() !== "") {
      field.validation = { ...(field.validation ?? {}), accept: allowed.split(",").map((item) => item.trim()).filter(Boolean) };
    }
    if (finiteNumber(settings.max_file_size) !== undefined) {
      field.validation = { ...(field.validation ?? {}), maxFileSizeMb: finiteNumber(settings.max_file_size) };
    }
  }
  if (type === "range") {
    field.range = {
      ...(finiteNumber(settings.min) !== undefined ? { min: finiteNumber(settings.min) } : {}),
      ...(finiteNumber(settings.max) !== undefined ? { max: finiteNumber(settings.max) } : {}),
      ...(finiteNumber(settings.step) !== undefined ? { step: finiteNumber(settings.step) } : {}),
    };
  }
  if (type === "rating") {
    field.rating = {
      min: 1,
      max: finiteNumber(settings.max ?? settings.rating_max) ?? 5,
      icon: text(settings.icon) === "heart" ? "heart" : text(settings.icon) === "star" || !text(settings.icon) ? "star" : "number",
    };
  }
  if (type === "address") {
    field.address = {
      fields: [
        { key: "address1", label: "Address line 1", required: field.required, autocomplete: "address-line1" },
        { key: "address2", label: "Address line 2", autocomplete: "address-line2" },
        { key: "city", label: "Town or city", required: field.required, autocomplete: "address-level2" },
        { key: "state", label: "County or state", autocomplete: "address-level1" },
        { key: "zip", label: "Postcode", required: field.required, autocomplete: "postal-code" },
        { key: "country", label: "Country", autocomplete: "country-name" },
      ],
    };
  }
  if (type === "payment") {
    const amount = finiteNumber(settings.payment_amount ?? settings.amount ?? raw.amount);
    field.payment = {
      provider: text(settings.payment_provider) || text(settings.provider) || "sandbox",
      currency: (text(settings.currency) || "GBP").toUpperCase(),
      ...(amount !== undefined ? { amount } : {}),
      ...(text(settings.description) || labelSource ? { description: text(settings.description) || labelSource } : {}),
      testMode: true,
    };
    field.readOnly = true;
  }
  if (type === "unknown") {
    importerIssue(ctx, "fluentforms-field-unsupported", `Fluent Forms element "${elementRaw || "unknown"}" is not supported natively and was preserved as an unknown field.`, path);
    field.extensions = { fluentforms: { ...(isRecord(field.extensions?.fluentforms) ? field.extensions.fluentforms : {}), raw } };
  }
  if (raw.calculation !== undefined || settings.calculation !== undefined || settings.calc !== undefined) {
    importerIssue(ctx, "fluentforms-calculation-preserved", `Calculation on "${labelSource}" was preserved in extensions; map it to a Crown formula.`, `${path}.calculation`);
    field.extensions = {
      ...(field.extensions ?? {}),
      fluentforms: { ...(isRecord(field.extensions?.fluentforms) ? field.extensions.fluentforms : {}), calculation: raw.calculation ?? settings.calculation ?? settings.calc },
    };
  }
  return field;
}

export function convertFluentForms(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("fluentforms", options);
  const root = fluentRoot(input);
  const rawFieldsRaw = root.fields;
  const rawFields = Array.isArray(rawFieldsRaw)
    ? rawFieldsRaw.filter(isRecord)
    : Object.values(asRecord(rawFieldsRaw)).filter(isRecord);
  const title = text(root.title) || text(root.form_title) || text(root.name) || "Imported Fluent Forms form";
  const id = text(root.id) || `fluentforms-${safeSlug(title)}`;
  const usedKeys = new Set<string>();
  const fields: FormField[] = [];
  for (const [index, raw] of rawFields.entries()) {
    const field = convertFluentField(raw, ctx, usedKeys, `fields[${index}]`);
    if (field) fields.push(field);
  }
  const sections: FormSection[] = [makeSection("form", title, fields)];
  const settings = asRecord(root.settings ?? root.form_settings);
  const form = makeBaseForm({
    id,
    name: text(root.name) || title,
    title,
    ...(text(root.description ?? settings.description) ? { description: text(root.description ?? settings.description) } : {}),
    sections,
  });
  const confirmation = text(settings.confirmation_message ?? root.confirmation_message ?? settings.success_message);
  if (confirmation) form.submission = { message: confirmation.replace(/<[^>]+>/g, "").trim() };
  form.metadata = {
    ...(form.metadata ?? {}),
    extensions: {
      fluentforms: {
        id: text(root.id),
        ...(root.settings ? { settings: root.settings } : {}),
        ...(root.form_settings ? { form_settings: root.form_settings } : {}),
        ...(root.fields ? { raw_fields: root.fields } : {}),
        ...(root.notifications ? { notifications: root.notifications } : {}),
      },
    },
  };
  if (root.notifications !== undefined) {
    importerIssue(ctx, "fluentforms-notifications-preserved", "Fluent Forms notifications were preserved in extensions; configure host action connectors for delivery.");
  }
  return finalizeImportedForm(ctx, form, { sourceId: id, sourceName: title, extensionKey: "fluentforms" });
}
