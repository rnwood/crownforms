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
  normalizeChoices,
  safeSlug,
  text,
  type ImporterContext,
} from "./common";

function firstForm(value: unknown): Record<string, unknown> {
  if (Array.isArray(value)) return isRecord(value[0]) ? value[0] : {};
  return asRecord(value);
}

function looksLikeWpForms(value: unknown): boolean {
  const form = firstForm(value);
  return Array.isArray(form.fields) && isRecord(form.settings) && (typeof form.settings.form_title === "string" || typeof form.id === "number" || typeof form.id === "string");
}

function looksLikeGravityForms(value: unknown): boolean {
  const form = firstForm(value);
  if (!Array.isArray(form.fields) || looksLikeWpForms(value)) return false;
  // Fluent Forms exports use `element` on fields and may include a notifications array.
  if (
    form.form_settings !== undefined ||
    form.fields.some((field) => isRecord(field) && typeof field.element === "string")
  ) {
    return false;
  }
  return (
    typeof form.title === "string" &&
    (Array.isArray(form.confirmations) ||
      Array.isArray(form.notifications) ||
      form.version !== undefined ||
      form.nextFieldId !== undefined ||
      form.is_active !== undefined ||
      form.fields.some((field) => isRecord(field) && (Array.isArray(field.inputs) || field.type === "list")))
  );
}

export { looksLikeWpForms, looksLikeGravityForms };

interface WordpressConvertOptions {
  sourceUrl?: string;
  retrievedAt?: string;
  now?: Date;
}

function operatorExpression(fieldKey: string, operator: string, value: unknown): string | undefined {
  const op = operator.toLowerCase().replace(/[\s-]+/g, "_");
  const literal = typeof value === "number" || typeof value === "boolean" ? String(value) : `'${String(value ?? "").replace(/'/g, "\\'")}'`;
  switch (op) {
    case "is":
    case "==":
    case "=":
    case "equal":
      return `${fieldKey} == ${literal}`;
    case "isnot":
    case "is_not":
    case "!=":
    case "not_equal":
      return `${fieldKey} != ${literal}`;
    case ">":
    case "greater_than":
      return `${fieldKey} > ${literal}`;
    case "<":
    case "less_than":
      return `${fieldKey} < ${literal}`;
    case ">=":
      return `${fieldKey} >= ${literal}`;
    case "<=":
      return `${fieldKey} <= ${literal}`;
    case "contains":
      return `contains(${fieldKey}, ${literal})`;
    case "starts_with":
      return `startsWith(${fieldKey}, ${literal})`;
    case "ends_with":
      return `endsWith(${fieldKey}, ${literal})`;
    case "is_empty":
    case "empty":
      return `empty(${fieldKey})`;
    case "is_not_empty":
    case "not_empty":
      return `notEmpty(${fieldKey})`;
    default:
      return undefined;
  }
}

function wpformsCondition(raw: unknown, idMap: Map<string, string>, ctx: ImporterContext, path: string): string | undefined {
  const record = asRecord(raw);
  if (record.status !== "enable" && record.status !== "enabled" && record.status !== true) return undefined;
  const groups = asArray(record.logic)
    .map((group) => (Array.isArray(group) ? group : asArray(asRecord(group).rules ?? asRecord(group).rule)))
    .filter((group) => group.length > 0);
  const groupExpressions: string[] = [];
  for (const group of groups) {
    const parts: string[] = [];
    for (const rule of group.filter(isRecord)) {
      const fieldId = text(rule.field_id);
      const key = idMap.get(fieldId) ?? idMap.get(`field-${fieldId}`);
      if (!key) continue;
      const expression = operatorExpression(key, text(rule.operator) || "is", rule.value);
      if (expression) parts.push(expression);
    }
    if (parts.length > 0) groupExpressions.push(parts.length > 1 ? `(${parts.join(" and ")})` : parts[0]!);
  }
  if (groupExpressions.length === 0) {
    importerIssue(ctx, "wpforms-conditional-unmapped", "WPForms conditional logic could not be mapped to a Crown Expression.", path);
    return undefined;
  }
  return groupExpressions.length > 1 ? `(${groupExpressions.join(" or ")})` : groupExpressions[0];
}

function gravityCondition(raw: unknown, idMap: Map<string, string>, ctx: ImporterContext, path: string): string | undefined {
  const record = asRecord(raw);
  if (!bool(record.enabled, true) && record.enabled !== undefined) return undefined;
  const rules = asArray(record.rules).filter(isRecord);
  const parts: string[] = [];
  for (const rule of rules) {
    const fieldId = text(rule.fieldId);
    const key = idMap.get(fieldId) ?? idMap.get(`field-${fieldId}`);
    if (!key) continue;
    const expression = operatorExpression(key, text(rule.operator) || "is", rule.value);
    if (expression) parts.push(expression);
  }
  if (parts.length === 0) {
    importerIssue(ctx, "gravityforms-conditional-unmapped", "Gravity Forms conditional logic could not be mapped to a Crown Expression.", path);
    return undefined;
  }
  const joined = text(record.logicType) === "any" ? parts.join(" or ") : parts.join(" and ");
  const expression = parts.length > 1 ? `(${joined})` : joined;
  const action = text(record.actionType);
  if (action === "hide") return `!(${expression})`;
  return expression;
}

function wpformsFieldType(type: string, raw: Record<string, unknown>): FormField["type"] {
  switch (type) {
    case "text":
      return "text";
    case "textarea":
      return "textarea";
    case "select":
      return "select";
    case "radio":
      return "radio";
    case "checkbox":
      return asArray(raw.choices).length > 1 || typeof raw.choices === "object" ? "checkboxes" : "checkbox";
    case "checkboxes":
      return "checkboxes";
    case "email":
      return "email";
    case "number":
      return "number";
    case "name":
      return "group";
    case "address":
      return "address";
    case "phone":
      return "phone";
    case "website":
      return "url";
    case "date-time":
      return "date";
    case "file-upload":
      return "file";
    case "signature":
      return "signature";
    case "payment-single":
    case "payment-select":
    case "payment-checkbox":
    case "payment-total":
      return "payment";
    case "hidden":
      return "hidden";
    case "html":
      return "html";
    case "divider":
      return "divider";
    case "pagebreak":
      return "divider";
    case "captcha":
    case "hcaptcha":
    case "turnstile":
      return "checkbox";
    default:
      return "unknown";
  }
}

function convertWpformsField(
  raw: Record<string, unknown>,
  ctx: ImporterContext,
  usedKeys: Set<string>,
  idMap: Map<string, string>,
  path: string,
): FormField | null {
  const typeRaw = text(raw.type).toLowerCase();
  if (typeRaw === "pagebreak") {
    importerIssue(ctx, "wpforms-pagebreak-flattened", "WPForms page break was preserved as a divider; additional pages are flattened into the section.", path);
    return baseField(makeFieldKey(text(raw.id) || "pagebreak", usedKeys), "divider", "");
  }
  const sourceName = text(raw.label) || text(raw.id) || "field";
  const key = makeFieldKey(sourceName, usedKeys, "field");
  const mappedType = wpformsFieldType(typeRaw, raw);
  if (mappedType === "unknown") {
    importerIssue(ctx, "wpforms-field-unsupported", `WPForms field type "${typeRaw}" is not supported natively and was preserved as an unknown field.`, path);
  }
  const field = baseField(key, mappedType, text(raw.label) || sourceName, {
    extensions: { wpforms: { type: typeRaw, ...(text(raw.id) ? { id: text(raw.id) } : {}) } },
  });
  if (text(raw.description)) field.hint = text(raw.description);
  if (text(raw.placeholder)) field.placeholder = text(raw.placeholder);
  if (bool(raw.required) || text(raw.required) === "1") field.required = true;
  if (text(raw.format) === "hidden") field.layout = { ...(field.layout ?? {}), labelPosition: "hidden" };
  if (raw.default_value !== undefined && ["string", "number", "boolean"].includes(typeof raw.default_value)) field.defaultValue = raw.default_value;

  if (mappedType === "radio" || mappedType === "checkboxes" || mappedType === "select") {
    const choices = normalizeChoices(raw.choices, ctx, `${path}.choices`);
    if (choices.length > 0) field.options = choices;
    if (mappedType === "checkboxes") field.multiple = true;
    if (mappedType === "select" && raw.multiple === "1") field.multiple = true;
    if (bool(raw.show_values)) {
      field.extensions = { ...(field.extensions ?? {}), wpforms: { ...(isRecord(field.extensions?.wpforms) ? field.extensions.wpforms : {}), showValues: true } };
    }
  }
  if (typeRaw === "name") {
    field.type = "group";
    const format = text(raw.format) || "first-last";
    if (format === "simple") {
      field.children = [baseField(makeFieldKey(`${key}_name`, usedKeys), "text", "Name", { required: field.required })];
    } else {
      const children: FormField[] = [baseField(makeFieldKey(`${key}_first`, usedKeys), "text", "First name", { required: field.required })];
      if (format.includes("middle")) children.push(baseField(makeFieldKey(`${key}_middle`, usedKeys), "text", "Middle name"));
      children.push(baseField(makeFieldKey(`${key}_last`, usedKeys), "text", "Last name", { required: field.required }));
      if (format.includes("suffix")) children.push(baseField(makeFieldKey(`${key}_suffix`, usedKeys), "text", "Suffix"));
      field.children = children;
    }
  }
  if (typeRaw === "address") {
    field.type = "address";
    field.address = {
      fields: [
        { key: "address1", label: "Address line 1", required: field.required, autocomplete: "address-line1" },
        { key: "address2", label: "Address line 2", autocomplete: "address-line2" },
        { key: "city", label: "Town or city", required: field.required, autocomplete: "address-level2" },
        { key: "state", label: "County or state", autocomplete: "address-level1" },
        { key: "postal", label: "Postcode", required: field.required, autocomplete: "postal-code" },
        { key: "country", label: "Country", autocomplete: "country-name" },
      ],
    };
  }
  if (typeRaw === "date-time") {
    field.type = text(raw.format) === "time" ? "time" : "date";
  }
  if (typeRaw === "file-upload") {
    if (raw.multiple === "1" || bool(raw.multiple)) field.multiple = true;
    if (text(raw.extensions) === "jpg,jpeg,gif,png,pdf") {
      field.validation = { ...(field.validation ?? {}), accept: ["jpg", "jpeg", "gif", "png", "pdf"] };
    }
  }
  if (mappedType === "payment") {
    const amount = raw.payment_amount ?? raw.amount;
    field.payment = {
      provider: "sandbox",
      currency: text(raw.currency).toUpperCase() || "GBP",
      ...(amount !== undefined ? { amount: typeof amount === "number" ? amount : text(amount) } : {}),
      ...(text(raw.payment_description) ? { description: text(raw.payment_description) } : {}),
      testMode: true,
    };
    field.readOnly = true;
  }
  if (mappedType === "html") {
    field.content = text(raw.html) || text(raw.content) || `<p>${text(raw.label)}</p>`;
  }
  const conditional = wpformsCondition(raw.conditional_logic, idMap, ctx, `${path}.conditional_logic`);
  if (conditional) field.visibleWhen = conditional;
  if (raw.conditional_logic) {
    field.extensions = { ...(field.extensions ?? {}), wpforms: { ...(isRecord(field.extensions?.wpforms) ? field.extensions.wpforms : {}), conditionalLogic: raw.conditional_logic } };
  }
  if (mappedType === "unknown") {
    field.extensions = { ...(field.extensions ?? {}), wpforms: { ...(isRecord(field.extensions?.wpforms) ? field.extensions.wpforms : {}), raw } };
  }
  return field;
}

export function convertWpForms(input: unknown, options: WordpressConvertOptions = {}): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("wpforms", options);
  const source = firstForm(input);
  const rawFields = asArray(source.fields).filter(isRecord);
  const idMap = new Map<string, string>();
  const usedKeys = new Set<string>();
  for (const raw of rawFields) {
    if (text(raw.id)) idMap.set(text(raw.id), makeFieldKey(text(raw.label) || text(raw.id), new Set<string>(), "field"));
  }
  // Build section list, opening a new section after a WPForms page break when present.
  const sourceSettings = asRecord(source.settings);
  const sections: FormSection[] = [];
  let currentFields: FormField[] = [];
  let pageIndex = 1;
  for (let index = 0; index < rawFields.length; index += 1) {
    const raw = rawFields[index]!;
    if (text(raw.type).toLowerCase() === "pagebreak") {
      if (currentFields.length > 0) {
        sections.push(makeSection(`page-${pageIndex}`, text(sourceSettings.form_title) && pageIndex === 1 ? text(sourceSettings.form_title) : `Page ${pageIndex}`, currentFields));
        pageIndex += 1;
        currentFields = [];
      }
      importerIssue(ctx, "wpforms-pagebreak-flattened", "WPForms page break starts a new section.", `fields[${index}]`);
      continue;
    }
    const field = convertWpformsField(raw, ctx, usedKeys, idMap, `fields[${index}]`);
    if (field) currentFields.push(field);
  }
  if (currentFields.length > 0 || sections.length === 0) {
    const settings = asRecord(source.settings);
    sections.push(makeSection(`page-${pageIndex}`, pageIndex === 1 ? text(settings.form_title) || "Form" : `Page ${pageIndex}`, currentFields));
  }
  const settings = asRecord(source.settings);
  const title = text(settings.form_title) || text(source.title) || "Imported WPForms form";
  const id = text(source.id) || `wpforms-${safeSlug(title)}`;
  const message = text(settings.confirmation_message).replace(/<[^>]+>/g, "").trim();
  const redirect = text(settings.confirmation_redirect_url ?? settings.redirect);
  const form = makeBaseForm({
    id,
    name: title,
    title,
    ...(text(settings.form_desc) ? { description: text(settings.form_desc) } : {}),
    sections,
    ...(message || redirect
      ? { submission: { ...(message ? { message } : {}), ...(redirect ? { redirectUrl: redirect } : {}) } }
      : {}),
  });
  form.metadata = { ...(form.metadata ?? {}), extensions: { wpforms: { settings, rawFormId: source.id } } };
  return finalizeImportedForm(ctx, form, { sourceId: id, sourceName: title, extensionKey: "wpforms" });
}

function gravityFieldType(type: string): FormField["type"] {
  switch (type) {
    case "text":
      return "text";
    case "textarea":
      return "textarea";
    case "select":
      return "select";
    case "radio":
      return "radio";
    case "checkbox":
      return "checkboxes";
    case "checkboxes":
      return "checkboxes";
    case "email":
      return "email";
    case "number":
      return "number";
    case "name":
      return "group";
    case "address":
      return "address";
    case "phone":
      return "phone";
    case "website":
      return "url";
    case "date":
      return "date";
    case "time":
      return "time";
    case "datetime":
      return "datetime";
    case "fileupload":
      return "file";
    case "signature":
      return "signature";
    case "list":
      return "repeater";
    case "hidden":
      return "hidden";
    case "html":
      return "html";
    case "section":
      return "heading";
    case "page":
      return "divider";
    case "consent":
      return "checkbox";
    default:
      return "unknown";
  }
}

function convertGravityField(
  raw: Record<string, unknown>,
  ctx: ImporterContext,
  usedKeys: Set<string>,
  idMap: Map<string, string>,
  path: string,
): FormField | null {
  const typeRaw = text(raw.type).toLowerCase();
  if (typeRaw === "page") {
    importerIssue(ctx, "gravityforms-page-flattened", "Gravity Forms page break was flattened into the single imported section.", path);
    return baseField(makeFieldKey(text(raw.id) || "page", usedKeys), "divider", "");
  }
  const sourceName = text(raw.label) || text(raw.adminLabel) || text(raw.id) || "field";
  const key = makeFieldKey(sourceName, usedKeys, "field");
  const type = gravityFieldType(typeRaw);
  if (type === "unknown") {
    importerIssue(ctx, "gravityforms-field-unsupported", `Gravity Forms field type "${typeRaw}" is not supported natively and was preserved as an unknown field.`, path);
  }
  const field = baseField(key, type, text(raw.label) || sourceName, {
    extensions: { gravityforms: { type: typeRaw, ...(text(raw.id) ? { id: text(raw.id) } : {}) } },
  });
  if (text(raw.description)) field.hint = text(raw.description);
  if (text(raw.placeholder)) field.placeholder = text(raw.placeholder);
  if (bool(raw.isRequired) || raw.isRequired === true) field.required = true;
  if (bool(raw.visibility) === false || text(raw.visibility) === "hidden") field.hidden = true;
  if (raw.defaultValue !== undefined && ["string", "number", "boolean"].includes(typeof raw.defaultValue)) field.defaultValue = raw.defaultValue;
  if (text(raw.labelPlacement) === "hidden_label") field.layout = { ...(field.layout ?? {}), labelPosition: "hidden" };

  const validation: NonNullable<FormField["validation"]> = {};
  const maxLength = finiteNumber(raw.maxLength);
  const minLength = finiteNumber(raw.minLength);
  const rangeMin = finiteNumber(raw.rangeMin);
  const rangeMax = finiteNumber(raw.rangeMax);
  if (maxLength !== undefined) validation.maxLength = maxLength;
  if (minLength !== undefined) validation.minLength = minLength;
  if (rangeMin !== undefined) validation.min = rangeMin;
  if (rangeMax !== undefined) validation.max = rangeMax;
  if (Object.keys(validation).length > 0) field.validation = validation;

  if (type === "radio" || type === "checkboxes" || type === "select") {
    const choices = normalizeChoices(raw.choices, ctx, `${path}.choices`);
    if (choices.length > 0) field.options = choices;
    if (type === "checkboxes") field.multiple = true;
    if (type === "select" && bool(raw.enableSelectAll)) field.multiple = true;
    if (bool(raw.enableOtherChoice)) field.allowOther = true;
  }
  if (type === "group") {
    const inputs = asArray(raw.inputs).filter(isRecord);
    const parts: FormField[] = [];
    for (const [index, input] of inputs.entries()) {
      const inputKey = `${key}_${makeFieldKey(text(input.id) || text(input.label) || `input${index + 1}`, usedKeys, "input")}`;
      const child = baseField(inputKey, "text", text(input.label) || text(input.placeholder) || `Name ${index + 1}`, {
        ...(text(input.placeholder) ? { placeholder: text(input.placeholder) } : {}),
      });
      parts.push(child);
    }
    field.children = parts.length > 0 ? parts : [baseField(makeFieldKey(`${key}_first`, usedKeys), "text", "First name"), baseField(makeFieldKey(`${key}_last`, usedKeys), "text", "Last name")];
  }
  if (type === "address") {
    const fields = asArray(raw.inputs).filter(isRecord).map((input, index) => ({
      key: text(input.id) || `input_${index + 1}`,
      label: text(input.label) || text(input.placeholder) || `Address line ${index + 1}`,
      ...(text(input.placeholder) ? { placeholder: text(input.placeholder) } : {}),
      ...(bool(input.isHidden) ? {} : {}),
    }));
    const addressFields: Array<{ key: string; label: string; placeholder?: string; required?: boolean; autocomplete?: string }> =
      fields.length > 0
        ? fields
        : [
            { key: "address1", label: "Address line 1", required: field.required, autocomplete: "address-line1" },
            { key: "address2", label: "Address line 2", autocomplete: "address-line2" },
            { key: "city", label: "Town or city", required: field.required, autocomplete: "address-level2" },
            { key: "state", label: "County or state", autocomplete: "address-level1" },
            { key: "zip", label: "Postcode", required: field.required, autocomplete: "postal-code" },
            { key: "country", label: "Country", autocomplete: "country-name" },
          ];
    field.address = { fields: addressFields };
  }
  if (type === "file") {
    if (bool(raw.multipleFiles)) field.multiple = true;
    if (text(raw.allowedExtensions)) field.validation = { ...(field.validation ?? {}), accept: text(raw.allowedExtensions).split(",").map((item) => item.trim()).filter(Boolean) };
    if (finiteNumber(raw.maxFileSize) !== undefined) field.validation = { ...(field.validation ?? {}), maxFileSizeMb: finiteNumber(raw.maxFileSize) };
  }
  if (type === "repeater") {
    const columns = asArray(raw.choices).length > 0 ? asArray(raw.choices).filter(isRecord) : [{ label: "Item" }];
    field.children = columns.map((column, index) => baseField(`${key}_col${index + 1}`, "text", text(column.label) || text(column.text) || `Column ${index + 1}`));
    field.minItems = finiteNumber(raw.minRows) ?? finiteNumber(raw.allRows);
    field.maxItems = finiteNumber(raw.maxRows);
    field.addLabel = text(raw.addButtonText) || "Add another";
  }
  if (type === "html") field.content = text(raw.content) || text(raw.html) || `<p>${text(raw.label)}</p>`;
  const conditional = gravityCondition(raw.conditionalLogic, idMap, ctx, `${path}.conditionalLogic`);
  if (conditional) field.visibleWhen = conditional;
  if (raw.conditionalLogic) {
    field.extensions = { ...(field.extensions ?? {}), gravityforms: { ...(isRecord(field.extensions?.gravityforms) ? field.extensions.gravityforms : {}), conditionalLogic: raw.conditionalLogic } };
  }
  if (type === "unknown") {
    field.extensions = { ...(field.extensions ?? {}), gravityforms: { ...(isRecord(field.extensions?.gravityforms) ? field.extensions.gravityforms : {}), raw } };
  }
  return field;
}

export function convertGravityForms(input: unknown, options: WordpressConvertOptions = {}): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("gravityforms", options);
  const source = firstForm(input);
  const rawFields = asArray(source.fields).filter(isRecord);
  const idMap = new Map<string, string>();
  for (const raw of rawFields) {
    if (text(raw.id)) idMap.set(text(raw.id), makeFieldKey(text(raw.label) || text(raw.id), new Set<string>(), "field"));
  }
  const usedKeys = new Set<string>();
  const sections: FormSection[] = [];
  let currentFields: FormField[] = [];
  let pageIndex = 1;
  for (let index = 0; index < rawFields.length; index += 1) {
    const raw = rawFields[index]!;
    if (text(raw.type).toLowerCase() === "page") {
      if (currentFields.length > 0) {
        sections.push(makeSection(`page-${pageIndex}`, pageIndex === 1 ? text(source.title) || "Form" : text(raw.label) || `Page ${pageIndex}`, currentFields));
        pageIndex += 1;
        currentFields = [];
      } else if (text(raw.label)) {
        currentFields.push(baseField(makeFieldKey(`section-${pageIndex}`, usedKeys), "heading", text(raw.label)));
      }
      continue;
    }
    const field = convertGravityField(raw, ctx, usedKeys, idMap, `fields[${index}]`);
    if (field) currentFields.push(field);
  }
  if (currentFields.length > 0 || sections.length === 0) {
    sections.push(makeSection(`page-${pageIndex}`, pageIndex === 1 ? text(source.title) || "Form" : `Page ${pageIndex}`, currentFields));
  }
  const confirmations = asArray(source.confirmations).filter(isRecord);
  const confirmation = confirmations.find((item) => bool(item.isDefault, true) && text(item.type) !== "page") ?? confirmations[0];
  const message = text(confirmation?.message).replace(/<[^>]+>/g, "").trim();
  const redirect = text(confirmation?.url);
  const title = text(source.title) || "Imported Gravity Forms form";
  const id = text(source.id) || `gravityforms-${safeSlug(title)}`;
  const form = makeBaseForm({
    id,
    name: text(source.title) || title,
    title,
    ...(text(source.description) ? { description: text(source.description) } : {}),
    sections,
    ...(message || redirect
      ? { submission: { ...(message ? { message } : {}), ...(redirect ? { redirectUrl: redirect } : {}) } }
      : {}),
  });
  form.metadata = {
    ...(form.metadata ?? {}),
    extensions: {
      gravityforms: {
        ...(source.notifications ? { notifications: source.notifications } : {}),
        ...(confirmations.length > 0 ? { confirmations } : {}),
        ...(source.version ? { version: source.version } : {}),
      },
    },
  };
  if (asArray(source.notifications).length > 0) {
    importerIssue(ctx, "gravityforms-notifications-preserved", "Gravity Forms notifications were preserved in extensions; configure host connectors for delivery.");
  }
  return finalizeImportedForm(ctx, form, { sourceId: id, sourceName: title, extensionKey: "gravityforms" });
}
