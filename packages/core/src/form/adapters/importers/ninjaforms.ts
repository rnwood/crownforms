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

function ninjaRoot(input: unknown): Record<string, unknown> {
  const record = asRecord(input);
  if (isRecord(record.form)) return record.form;
  if (Array.isArray(input)) return { fields: input };
  return record;
}

/** Looks like a Ninja Forms JSON export (`fields` with `type` + `settings`/`options`). */
export function looksLikeNinjaForms(value: unknown): boolean {
  if (!isRecord(value) && !Array.isArray(value)) return false;
  const root = ninjaRoot(value);
  const fields = asArray(root.fields ?? root.fieldsList ?? root.form_fields).filter(isRecord);
  if (fields.length === 0) {
    return typeof root.form_title === "string" && (Array.isArray(root.fields) || isRecord(root.form_settings));
  }
  if (Array.isArray(root.components) || Array.isArray(root.elements) || Array.isArray(root.pages)) return false;
  const ninjaTypes = new Set([
    "textbox",
    "textarea",
    "email",
    "phone",
    "number",
    "date",
    "date_of_birth",
    "time",
    "checkbox",
    "checkbox_list",
    "radio",
    "select",
    "multiselect",
    "file_upload",
    "hidden",
    "html",
    "hr",
    "password",
    "address",
    "city",
    "state",
    "zip",
    "starrating",
    "rating",
    "repeater",
    "list",
    "signature",
    "spam",
    "recaptcha",
    "submit",
    "product",
    "quantity",
    "total",
    "creditcard",
  ]);
  const hasNinjaType = fields.some((field) => ninjaTypes.has(text(field.type).toLowerCase()));
  const hasNinjaMeta = fields.some((field) => field.settings !== undefined || field.tmp_id !== undefined || field.order !== undefined || field.manual_key !== undefined);
  return hasNinjaType && hasNinjaMeta;
}

function mapNinjaType(typeRaw: string): FormField["type"] {
  switch (typeRaw) {
    case "textbox":
    case "text":
    case "city":
    case "state":
    case "zip":
    case "firstname":
    case "lastname":
      return "text";
    case "textarea":
    case "notes":
      return "textarea";
    case "email":
      return "email";
    case "phone":
      return "phone";
    case "number":
    case "quantity":
    case "total":
    case "product":
      return "number";
    case "date":
    case "date_of_birth":
      return "date";
    case "time":
      return "time";
    case "datetime":
      return "datetime";
    case "checkbox":
      return "checkbox";
    case "checkbox_list":
    case "multiselect":
      return "checkboxes";
    case "radio":
      return "radio";
    case "select":
      return "select";
    case "file_upload":
    case "file":
      return "file";
    case "hidden":
      return "hidden";
    case "html":
      return "html";
    case "hr":
    case "divider":
      return "divider";
    case "password":
      return "password";
    case "address":
      return "address";
    case "starrating":
    case "rating":
      return "rating";
    case "repeater":
    case "list":
      return "repeater";
    case "signature":
      return "signature";
    case "range":
    case "slider":
      return "range";
    case "date_time":
      return "datetime";
    case "url":
    case "website":
      return "url";
    case "image":
      return "image";
    default:
      return "unknown";
  }
}

function ninjaOptions(raw: unknown, ctx: ImporterContext, path: string) {
  if (Array.isArray(raw) && raw.every((item) => typeof item === "string" || typeof item === "number")) {
    return raw.map((item) => ({ label: String(item), value: String(item) }));
  }
  return normalizeChoices(raw, ctx, path);
}

function convertNinjaField(
  raw: Record<string, unknown>,
  ctx: ImporterContext,
  usedKeys: Set<string>,
  path: string,
): FormField | null {
  const typeRaw = text(raw.type).toLowerCase();
  if (typeRaw === "submit") return null;
  if (typeRaw === "hr") {
    const key = makeFieldKey(text(raw.id) || `divider-${usedKeys.size + 1}`, usedKeys, "divider");
    return baseField(key, "divider", "", { extensions: { ninjaforms: { type: typeRaw } } });
  }
  if (typeRaw === "spam" || typeRaw === "recaptcha") {
    importerIssue(ctx, "ninjaforms-bot-protection-skipped", `Ninja Forms "${typeRaw}" field was skipped; configure host bot protection instead.`, path);
    return null;
  }
  const settings = asRecord(raw.settings);
  const label = text(raw.label) || text(settings.label) || text(raw.key) || text(raw.id) || "Field";
  const key = makeFieldKey(text(raw.key) || text(raw.id) || label, usedKeys, "field");
  const type = mapNinjaType(typeRaw);
  const field = baseField(key, type, typeRaw === "html" ? "" : label, {
    extensions: { ninjaforms: { type: typeRaw, ...(raw.id !== undefined ? { id: raw.id } : {}) } },
  });
  if (type === "unknown") {
    importerIssue(ctx, "ninjaforms-field-unsupported", `Ninja Forms field type "${typeRaw}" is not supported natively and was preserved as an unknown field.`, path);
    field.extensions = { ninjaforms: { ...(isRecord(field.extensions?.ninjaforms) ? field.extensions.ninjaforms : {}), raw, settings } };
  }
  if (text(raw.placeholder) || text(settings.placeholder)) field.placeholder = text(raw.placeholder) || text(settings.placeholder);
  if (text(raw.desc) || text(settings.desc) || text(settings.help)) field.hint = text(raw.desc) || text(settings.desc) || text(settings.help);
  if (bool(raw.required) || bool(settings.required)) field.required = true;
  if (text(raw.required_message) || text(settings.required_message)) field.requiredMessage = text(raw.required_message) || text(settings.required_message);
  if (text(raw.container_class)?.includes("hidden") || bool(raw.hidden)) field.hidden = true;
  if (raw.default !== undefined && (typeof raw.default === "string" || typeof raw.default === "number" || typeof raw.default === "boolean")) {
    field.defaultValue = raw.default;
  } else if (raw.default_value !== undefined && ["string", "number", "boolean"].includes(typeof raw.default_value)) {
    field.defaultValue = raw.default_value;
  }
  if (type === "html") {
    field.content = text(raw.html) || text(settings.html) || `<p>${label}</p>`;
  }
  if (type === "radio" || type === "checkboxes" || type === "select" || type === "ranking") {
    const choices = ninjaOptions(raw.options ?? settings.options, ctx, `${path}.options`);
    if (choices.length > 0) field.options = choices;
    if (type === "checkboxes") field.multiple = true;
  }
  if (type === "checkbox" && raw.options !== undefined) {
    const options = ninjaOptions(raw.options ?? settings.options, ctx, `${path}.options`);
    if (options.length > 1) {
      field.type = "checkboxes";
      field.options = options;
      field.multiple = true;
    } else if (options[0]) {
      field.requiredMessage = field.requiredMessage;
      field.extensions = { ...(field.extensions ?? {}), ninjaforms: { ...(isRecord(field.extensions?.ninjaforms) ? field.extensions.ninjaforms : {}), tickedValue: options[0].value } };
    }
  }
  const min = finiteNumber(raw.min ?? settings.min) ?? finiteNumber(raw.num_min ?? settings.num_min);
  const max = finiteNumber(raw.max ?? settings.max) ?? finiteNumber(raw.num_max ?? settings.num_max);
  const validation: NonNullable<FormField["validation"]> = {};
  if (min !== undefined) validation.min = min;
  if (max !== undefined) validation.max = max;
  const minLength = finiteNumber(raw.min_length ?? settings.min_length);
  const maxLength = finiteNumber(raw.max_length ?? settings.max_length);
  if (minLength !== undefined) validation.minLength = minLength;
  if (maxLength !== undefined) validation.maxLength = maxLength;
  if (Object.keys(validation).length > 0) field.validation = validation;
  if (type === "rating") {
    const scale = finiteNumber(raw.rating_scale ?? settings.rating_scale ?? max) ?? 5;
    field.rating = { min: 1, max: scale, icon: "star" };
  }
  if (type === "file") {
    if (bool(raw.multiple ?? settings.multiple)) field.multiple = true;
    const types = raw.allowed_file_types ?? settings.allowed_file_types;
    if (Array.isArray(types) || typeof types === "string") {
      const list = Array.isArray(types) ? types.map((item) => text(item)) : String(types).split(",").map((item) => item.trim());
      const cleaned = list.filter(Boolean).map((item) => (/^\./.test(item) ? item : `.${item.replace(/^\./, "")}`));
      if (cleaned.length > 0) field.validation = { ...(field.validation ?? {}), accept: cleaned };
    }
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
  if (type === "repeater") {
    const rawFields = asArray(raw.fields ?? settings.fields).filter(isRecord);
    const children: FormField[] = [];
    for (const [index, child] of rawFields.entries()) {
      const converted = convertNinjaField(child, ctx, usedKeys, `${path}.fields[${index}]`);
      if (converted) children.push(converted);
    }
    field.children = children.length > 0 ? children : [baseField(makeFieldKey(`${key}_item`, usedKeys), "text", "Item")];
    const minItems = finiteNumber(raw.min_items ?? settings.min_items);
    const maxItems = finiteNumber(raw.max_items ?? settings.max_items);
    if (minItems !== undefined) field.minItems = minItems;
    if (maxItems !== undefined) field.maxItems = maxItems;
  }
  if (raw.conditional !== undefined && asArray(raw.conditional).length > 0) {
    importerIssue(ctx, "ninjaforms-conditions-preserved", `Conditional logic on "${label}" was preserved in extensions; recreate it using Crown visibleWhen/requiredWhen.`, `${path}.conditional`);
    field.extensions = { ...(field.extensions ?? {}), ninjaforms: { ...(isRecord(field.extensions?.ninjaforms) ? field.extensions.ninjaforms : {}), conditional: raw.conditional } };
  }
  const calc = settings.calc ?? raw.calc ?? settings.calculation ?? raw.calculation;
  if (calc !== undefined && calc !== null && calc !== "") {
    importerIssue(ctx, "ninjaforms-calculation-preserved", `Calculation on "${label}" was preserved in extensions; map it to a Crown formula.`, `${path}.calc`);
    field.extensions = { ...(field.extensions ?? {}), ninjaforms: { ...(isRecord(field.extensions?.ninjaforms) ? field.extensions.ninjaforms : {}), calc } };
  }
  return field;
}

export function convertNinjaForms(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("ninjaforms", options);
  const root = ninjaRoot(input);
  const settings = asRecord(root.form_settings ?? root.settings);
  const title = text(root.title) || text(settings.title) || text(root.form_title) || "Imported Ninja Forms form";
  const id = text(root.id) || `ninjaforms-${safeSlug(title)}`;
  const rawFields = Array.isArray(root.fields)
    ? root.fields.filter(isRecord)
    : Object.values(asRecord(root.fields))
        .filter(isRecord)
        .sort((a, b) => (finiteNumber(a.order) ?? 0) - (finiteNumber(b.order) ?? 0));
  const usedKeys = new Set<string>();
  const fields: FormField[] = [];
  for (const [index, raw] of rawFields.entries()) {
    const field = convertNinjaField(raw, ctx, usedKeys, `fields[${index}]`);
    if (field) fields.push(field);
  }
  const sections: FormSection[] = [makeSection("form", title, fields)];
  const form = makeBaseForm({
    id,
    name: text(root.name) || title,
    title,
    ...(text(root.description ?? settings.description) ? { description: text(root.description ?? settings.description) } : {}),
    sections,
  });
  const success = text(settings.success_msg ?? root.success_msg ?? settings.confirmation_message);
  if (success) form.submission = { message: success.replace(/<[^>]+>/g, "").trim() };
  form.metadata = {
    ...(form.metadata ?? {}),
    extensions: {
      ninjaforms: {
        id: text(root.id),
        form_settings: settings,
        ...(rawFields.length > 0 ? { fields: rawFields } : {}),
        ...(root.actions ? { actions: root.actions } : {}),
      },
    },
  };
  if (asArray(root.actions).length > 0 || asRecord(root.actions) && Object.keys(asRecord(root.actions)).length > 0) {
    importerIssue(ctx, "ninjaforms-actions-preserved", "Ninja Forms actions were preserved in extensions; configure host action connectors for delivery.");
  }
  return finalizeImportedForm(ctx, form, { sourceId: id, sourceName: title, extensionKey: "ninjaforms" });
}
