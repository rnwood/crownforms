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

const FORMIDABLE_SKIP_TYPES = new Set(["captcha", "recaptcha", "hcaptcha", "turnstile", "frm_captcha"]);

interface FormidableRoot {
  form: Record<string, unknown>;
  fieldsRaw: unknown;
  wrapper?: Record<string, unknown>;
  formCount?: number;
}

function isFormidableFormRecord(value: Record<string, unknown>): boolean {
  if (typeof value.form_key === "string" && value.form_key.trim() !== "") return true;
  if (typeof value.parent_form_id === "string" || typeof value.logged_in === "string") return true;
  const options = isRecord(value.options) ? value.options : undefined;
  if (options && ("success_action" in options || "submit_value" in options || "success_msg" in options)) return true;
  return false;
}

function fieldsLookFormidable(raw: unknown): boolean {
  if (Array.isArray(raw)) {
    const items = raw.filter(isRecord);
    return items.length > 0 && items.some((item) => item.field_key !== undefined || item.field_options !== undefined);
  }
  if (!isRecord(raw)) return false;
  const values = Object.values(raw).filter(isRecord);
  if (values.length === 0) return false;
  return values.some(
    (item) =>
      item.field_key !== undefined ||
      item.field_options !== undefined ||
      (typeof item.type === "string" && typeof item.name === "string" && item.options !== undefined && item.field_order !== undefined),
  );
}

function formidableRoot(input: unknown): FormidableRoot | undefined {
  if (Array.isArray(input)) {
    const first = input.find(isRecord);
    if (!first) return undefined;
    return { form: first, fieldsRaw: first.fields, formCount: input.length };
  }
  if (!isRecord(input)) return undefined;
  if (isRecord(input.form) && (isFormidableFormRecord(input.form) || fieldsLookFormidable(input.fields) || Array.isArray(input.form.fields))) {
    return {
      form: input.form,
      fieldsRaw: input.fields ?? input.form.fields,
      wrapper: input,
    };
  }
  if (isRecord(input.frm_form)) {
    return { form: input.frm_form, fieldsRaw: input.fields ?? input.frm_form.fields, wrapper: input };
  }
  if (Array.isArray(input.forms)) {
    const first = input.forms.find(isRecord);
    if (first) return { form: first, fieldsRaw: first.fields ?? input.fields, wrapper: input, formCount: input.forms.length };
  }
  if (isRecord(input.forms)) {
    const values = Object.values(input.forms).filter(isRecord);
    const first = values.find(isFormidableFormRecord) ?? values[0];
    if (first) return { form: first, fieldsRaw: first.fields ?? input.fields, wrapper: input, formCount: values.length };
  }
  // Formidable REST "Get All forms" shape: keyed object of form records.
  const keyedValues = Object.values(input).filter(isRecord);
  if (keyedValues.length > 0 && keyedValues.every((item) => isFormidableFormRecord(item))) {
    return {
      form: keyedValues[0]!,
      fieldsRaw: keyedValues[0]!.fields ?? input.fields,
      formCount: keyedValues.length,
    };
  }
  if (isFormidableFormRecord(input) || Array.isArray(input.fields) || isRecord(input.fields)) {
    return { form: input, fieldsRaw: input.fields };
  }
  return undefined;
}

/** Looks like a Formidable Forms export or REST API form/fields JSON response. */
export function looksLikeFormidableForms(value: unknown): boolean {
  if (!isRecord(value) && !Array.isArray(value)) return false;
  const root = formidableRoot(value);
  if (!root) return false;
  const formIsFormidable = isFormidableFormRecord(root.form);
  const fieldsAreFormidable = fieldsLookFormidable(root.fieldsRaw);
  if (fieldsAreFormidable) return true;
  if (formIsFormidable) {
    if (root.fieldsRaw === undefined) {
      // A bare form record (REST single form or keyed forms map). Require a Formidable marker.
      return true;
    }
    return true;
  }
  // A wrapper with a form and fields looks Formidable when the fields carry Formidable metadata.
  return isRecord(value) && isRecord(value.form) && fieldsAreFormidable;
}

function mapFormidableType(raw: Record<string, unknown>, options: Record<string, unknown>): FormField["type"] {
  const type = text(raw.type).toLowerCase();
  switch (type) {
    case "text":
    case "text_input":
      return "text";
    case "textarea":
    case "paragraph":
      return "textarea";
    case "email":
      return "email";
    case "phone":
    case "tel":
      return "phone";
    case "url":
    case "website":
      return "url";
    case "password":
      return "password";
    case "number":
    case "quantity":
    case "total":
    case "numeric":
      return "number";
    case "range":
    case "slider":
      return "range";
    case "date":
      return "date";
    case "time":
      return "time";
    case "datetime":
    case "date_time":
      return "datetime";
    case "select":
    case "dropdown":
      return "select";
    case "radio":
    case "radio_group":
      return "radio";
    case "checkbox":
    case "checkbox_group":
    case "checkboxes":
      return "checkboxes";
    case "single_checkbox":
    case "toggle":
      return "checkbox";
    case "hidden":
    case "user_id":
    case "ip":
    case "referrer":
    case "entry_key":
      return "hidden";
    case "html":
      return "html";
    case "divider":
      return "divider";
    case "heading":
    case "section":
      return "heading";
    case "file":
    case "upload":
    case "file_upload":
      return "file";
    case "image":
      return "image";
    case "signature":
      return "signature";
    case "address":
      return "address";
    case "rating":
    case "star":
    case "stars":
      return "rating";
    case "geolocation":
    case "map":
      return "map";
    case "rich_text":
    case "richtext":
      return "richText";
    case "payment":
    case "product":
    case "credit_card":
      return "payment";
    case "repeater":
      return "repeater";
    case "name":
    case "search":
    case "autocomplete":
      return "text";
    case "color":
      return "text";
    default:
      if (options.multiple && (type === "checkbox" || type === "select")) return type === "select" ? "select" : "checkboxes";
      return "unknown";
  }
}

function formidableChoices(raw: unknown, ctx: ImporterContext, path: string): FormChoice[] {
  if (raw === undefined || raw === null || raw === "") return [];
  if (Array.isArray(raw)) {
    // Strip a blank placeholder option (label/value empty) before normalising.
    const cleaned = raw.filter((item) => {
      if (!isRecord(item)) return true;
      return !(text(item.label) === "" && text(item.value) === "");
    });
    return normalizeChoices(cleaned, ctx, path);
  }
  if (isRecord(raw)) {
    const mapped = Object.entries(raw).map(([value, label]) => ({ value, label: text(label) || value }));
    return normalizeChoices(mapped, ctx, path);
  }
  importerIssue(ctx, "formidableforms-options-unparsed", "Formidable field options could not be parsed.", path);
  return [];
}

function formidableLiteral(value: unknown): string {
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  const raw = text(value);
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) return raw;
  return JSON.stringify(raw);
}

function formidableConditionExpression(
  field: FormField,
  options: Record<string, unknown>,
  keyById: Map<string, string>,
  keyByKey: Map<string, string>,
): { expression?: string; unresolved?: string } {
  const controllingRaw = options.hide_field;
  const controls = Array.isArray(controllingRaw)
    ? controllingRaw.map((item) => text(item)).filter(Boolean)
    : typeof controllingRaw === "string" && controllingRaw.trim() !== ""
      ? [controllingRaw.trim()]
      : [];
  if (controls.length === 0) return {};
  const conditionsRaw = options.hide_field_cond;
  const valuesRaw = options.hide_opt;
  const conditions = Array.isArray(conditionsRaw)
    ? conditionsRaw
    : typeof conditionsRaw === "string" && conditionsRaw.trim() !== ""
      ? [conditionsRaw]
      : [];
  const expectedValues = Array.isArray(valuesRaw)
    ? valuesRaw
    : typeof valuesRaw === "string" && valuesRaw.trim() !== ""
      ? [valuesRaw]
      : [];
  const parts: string[] = [];
  for (let index = 0; index < controls.length; index += 1) {
    const controlId = controls[index]!;
    const fieldKey = keyById.get(controlId) ?? keyByKey.get(controlId);
    if (!fieldKey) return { unresolved: controlId };
    const operator = text(conditions[index] ?? conditions[0] ?? "==").toLowerCase();
    const rawValue = expectedValues[index] ?? expectedValues[0] ?? "";
    const valueText = Array.isArray(rawValue) ? rawValue.map((item) => text(item)).join(",") : text(rawValue);
    let expression: string | undefined;
    switch (operator) {
      case "==":
      case "equals":
      case "is":
        expression = `${fieldKey} == ${formidableLiteral(valueText)}`;
        break;
      case "!=":
      case "not equals":
      case "is not":
        expression = `${fieldKey} != ${formidableLiteral(valueText)}`;
        break;
      case ">":
      case "greater than":
        expression = `${fieldKey} > ${formidableLiteral(valueText)}`;
        break;
      case "<":
      case "less than":
        expression = `${fieldKey} < ${formidableLiteral(valueText)}`;
        break;
      case ">=":
      case "greater than or equal to":
        expression = `${fieldKey} >= ${formidableLiteral(valueText)}`;
        break;
      case "<=":
      case "less than or equal to":
        expression = `${fieldKey} <= ${formidableLiteral(valueText)}`;
        break;
      case "like":
      case "contains":
        expression = `contains(${fieldKey}, ${formidableLiteral(valueText)})`;
        break;
      case "not like":
      case "not contains":
        expression = `not (contains(${fieldKey}, ${formidableLiteral(valueText)}))`;
        break;
      case "empty":
        expression = `empty(${fieldKey})`;
        break;
      case "not empty":
        expression = `notEmpty(${fieldKey})`;
        break;
      default:
        return { unresolved: `${controlId} (${operator})` };
    }
    parts.push(expression);
  }
  if (parts.length === 0) return {};
  const joiner = text(options.any_all ?? options.hide_field_logic ?? "any").toLowerCase() === "all" ? " and " : " or ";
  const combined = parts.length > 1 ? `(${parts.join(joiner)})` : parts[0]!;
  const mode = text(options.show_hide ?? "show").toLowerCase();
  return { expression: mode === "hide" ? `not (${combined})` : combined };
}

function convertFormidableField(
  raw: Record<string, unknown>,
  index: number,
  ctx: ImporterContext,
  usedKeys: Set<string>,
  path: string,
): FormField | null {
  const typeRaw = text(raw.type).toLowerCase();
  if (FORMIDABLE_SKIP_TYPES.has(typeRaw)) {
    importerIssue(
      ctx,
      "formidableforms-captcha-skipped",
      `Formidable CAPTCHA field "${text(raw.name) || text(raw.field_key) || index}" was skipped; configure host CAPTCHA protection instead.`,
      path,
    );
    return null;
  }
  const options = asRecord(raw.field_options);
  const keySource = text(raw.field_key) || text(raw.id) || text(raw.name) || `field-${index + 1}`;
  const key = makeFieldKey(keySource, usedKeys, "field");
  const label = text(raw.name) || text(raw.field_key) || `Field ${index + 1}`;
  const description = text(raw.description) || text(options.description) || text(options.help);
  const mappedType = mapFormidableType(raw, options);
  const preserve = (field: FormField, extra: Record<string, unknown> = {}): void => {
    field.extensions = {
      ...(field.extensions ?? {}),
      formidableForms: {
        id: raw.id,
        ...(text(raw.field_key) ? { fieldKey: text(raw.field_key) } : {}),
        type: typeRaw,
        raw,
        ...extra,
      },
    };
  };

  if (mappedType === "html") {
    const content =
      text(raw.description) ||
      text(options.custom_html) ||
      text(raw.default_value) ||
      text(raw.name) ||
      "";
    const field = baseField(key, "html", "", { content });
    preserve(field);
    return field;
  }
  if (mappedType === "divider") {
    const field = baseField(key, "divider", label, {});
    preserve(field);
    return field;
  }
  if (mappedType === "heading") {
    const field = baseField(key, "heading", label, {});
    preserve(field);
    return field;
  }
  if (typeRaw === "captcha" || FORMIDABLE_SKIP_TYPES.has(typeRaw)) return null;

  if (mappedType === "unknown") {
    const field = baseField(key, "unknown", label, {});
    preserve(field);
    importerIssue(
      ctx,
      "formidableforms-field-unsupported",
      `Formidable Forms field type "${typeRaw || "unknown"}" ("${label}") is not supported natively and was preserved as an unknown field.`,
      path,
    );
    return field;
  }

  const field = baseField(key, mappedType, label, {
    extensions: {
      formidableForms: {
        id: raw.id,
        ...(text(raw.field_key) ? { fieldKey: text(raw.field_key) } : {}),
        type: typeRaw,
        raw,
      },
    },
  });
  if (description) field.hint = description;
  if (text(options.placeholder)) field.placeholder = text(options.placeholder);
  if (bool(raw.required)) field.required = true;
  if (text(options.blank)) field.requiredMessage = text(options.blank);
  if (bool(options.read_only) || bool(options.admin_only)) field.readOnly = true;
  if (bool(options.admin_only)) {
    importerIssue(
      ctx,
      "formidableforms-admin-only-preserved",
      `Formidable admin-only setting on "${label}" was preserved in extensions; use host permissions/visibility rules instead.`,
      path,
    );
  }
  if (text(options.rows)) {
    const rows = finiteNumber(options.rows);
    if (rows !== undefined && rows > 0) field.layout = { ...(field.layout ?? {}), rows: Math.floor(rows) };
  }
  if (text(options.size)) {
    field.extensions = {
      ...(field.extensions ?? {}),
      formidableForms: { ...(isRecord(field.extensions?.formidableForms) ? field.extensions.formidableForms : {}), size: options.size },
    };
  }

  // Defaults.
  if (raw.default_value !== undefined && raw.default_value !== "") {
    const defaultValue = raw.default_value;
    if (Array.isArray(defaultValue)) field.defaultValue = mappedType === "checkbox" ? defaultValue[0] ?? true : defaultValue;
    else if (typeof defaultValue === "string" || typeof defaultValue === "number" || typeof defaultValue === "boolean") {
      field.defaultValue = mappedType === "checkbox" && typeof defaultValue === "string" ? bool(defaultValue) : defaultValue;
    }
  }

  // Choices and multiple/other flags.
  if (["select", "radio", "checkboxes"].includes(mappedType)) {
    let parsed = formidableChoices(raw.options ?? options.options, ctx, `${path}.options`);
    if (parsed.length === 0 && text(raw.default_value) && mappedType === "select" && !bool(options.multiple)) {
      // A single-value select may omit an explicit options array; preserve it as one choice.
      parsed = [{ label: text(raw.default_value), value: text(raw.default_value) }];
    }
    if (parsed.length > 0) field.options = parsed;
    if (mappedType === "checkboxes") field.multiple = true;
    if (mappedType === "select" && bool(options.multiple)) field.multiple = true;
    if (bool(options.other)) {
      field.allowOther = true;
      if (text(options.other_label ?? options.otherLabel)) field.otherLabel = text(options.other_label ?? options.otherLabel);
    }
  }
  // Validation.
  const validation: NonNullable<FormField["validation"]> = {};
  const minLength = finiteNumber(options.minlength);
  const maxLengthRaw = finiteNumber(options.maxlength ?? (["text", "textarea", "email", "url", "phone", "password"].includes(mappedType) ? options.max : undefined));
  const minNum = finiteNumber(options.minnum ?? options.min);
  const maxNum = finiteNumber(options.maxnum ?? (["number", "range"].includes(mappedType) ? options.max : undefined));
  const step = finiteNumber(options.step);
  if (minLength !== undefined) validation.minLength = Math.max(0, Math.floor(minLength));
  if (maxLengthRaw !== undefined) validation.maxLength = Math.max(0, Math.floor(maxLengthRaw));
  if (minNum !== undefined) validation.min = minNum;
  if (maxNum !== undefined) validation.max = maxNum;
  if (text(options.invalid)) validation.patternMessage = text(options.invalid);
  if (text(options.pattern)) validation.pattern = text(options.pattern);
  if (Object.keys(validation).length > 0) field.validation = validation;
  if (text(options.format) && (mappedType === "date" || mappedType === "datetime")) field.dateFormat = text(options.format);
  if (text(options.format) && mappedType === "time") field.timeFormat = text(options.format);
  if (mappedType === "range") {
    field.range = {
      ...(minNum !== undefined ? { min: minNum } : {}),
      ...(maxNum !== undefined ? { max: maxNum } : {}),
      ...(step !== undefined ? { step } : {}),
    };
  }
  if (mappedType === "rating") {
    field.rating = {
      min: 1,
      max: maxNum !== undefined ? Math.max(1, Math.floor(maxNum)) : finiteNumber(options.star) && finiteNumber(options.star)! > 0 ? Math.floor(finiteNumber(options.star)!) : 5,
      icon: "star",
    };
  }
  if (mappedType === "richText") field.richText = { editor: "plain" };
  if (mappedType === "address") {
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
  if (mappedType === "map") field.map = { height: 240 };

  // Files / images.
  if (mappedType === "file" || mappedType === "image") {
    if (bool(options.multiple)) field.multiple = true;
    if (mappedType === "image") field.image = { multiple: field.multiple === true };
    const ftypes = options.ftypes ?? options.accept ?? raw.ftypes;
    if (Array.isArray(ftypes)) {
      const accept = ftypes.map((item) => text(item)).filter(Boolean).map((ext) => (ext.startsWith(".") ? ext : `.${ext.replace(/^\./, "")}`));
      if (accept.length > 0) field.validation = { ...(field.validation ?? {}), accept };
    } else if (typeof ftypes === "string" && ftypes.trim() !== "") {
      const accept = ftypes
        .split(/[\s,]+/)
        .map((item) => item.trim())
        .filter(Boolean)
        .map((ext) => (ext.startsWith(".") ? ext : `.${ext}`));
      if (accept.length > 0) field.validation = { ...(field.validation ?? {}), accept };
    }
    if (finiteNumber(options.max_file_size ?? options.maxsize) !== undefined) {
      field.validation = { ...(field.validation ?? {}), maxFileSizeMb: finiteNumber(options.max_file_size ?? options.maxsize) };
    }
  }

  // Calculations, confirmation fields, lookups, unique restrictions and repeat metadata preserved with warnings.
  if (bool(options.use_calc) || text(options.calc) || text(options.dyn_default_value)) {
    if (bool(options.use_calc) || text(options.calc)) field.readOnly = true;
    importerIssue(
      ctx,
      "formidableforms-calculation-preserved",
      `Formidable calculation/default expression on "${label}" was preserved in extensions; recreate it with a Crown Expression.`,
      path,
    );
    field.extensions = {
      ...(field.extensions ?? {}),
      formidableForms: {
        ...(isRecord(field.extensions?.formidableForms) ? field.extensions.formidableForms : {}),
        calc: options.calc,
        useCalc: options.use_calc,
        dynDefaultValue: options.dyn_default_value,
      },
    };
  }
  if (options.conf_field !== undefined || options.conf_input !== undefined) {
    importerIssue(
      ctx,
      "formidableforms-confirmation-preserved",
      `Formidable confirmation setting on "${label}" was preserved in extensions; use a Crown validation/condition rule instead.`,
      path,
    );
    field.extensions = {
      ...(field.extensions ?? {}),
      formidableForms: {
        ...(isRecord(field.extensions?.formidableForms) ? field.extensions.formidableForms : {}),
        confField: options.conf_field,
        confInput: options.conf_input,
        confMsg: options.conf_msg,
      },
    };
  }
  if (bool(options.unique)) {
    importerIssue(
      ctx,
      "formidableforms-unique-preserved",
      `Formidable unique-value setting on "${label}" was preserved in extensions; enforce uniqueness through a host connector/action or validation.`,
      path,
    );
    field.extensions = {
      ...(field.extensions ?? {}),
      formidableForms: {
        ...(isRecord(field.extensions?.formidableForms) ? field.extensions.formidableForms : {}),
        unique: true,
        uniqueMessage: options.unique_msg,
      },
    };
  }
  if (text(options.form_select) || bool(options.autopopulate_value) || Array.isArray(options.watch_lookup)) {
    importerIssue(
      ctx,
      "formidableforms-lookup-preserved",
      `Formidable dynamic options/autopopulate settings on "${label}" were preserved in extensions; map them to a host lookup source.`,
      path,
    );
    field.extensions = {
      ...(field.extensions ?? {}),
      formidableForms: {
        ...(isRecord(field.extensions?.formidableForms) ? field.extensions.formidableForms : {}),
        formSelect: options.form_select,
        autopopulateValue: options.autopopulate_value,
        watchLookup: options.watch_lookup,
        getValuesForm: options.get_values_form,
        getValuesField: options.get_values_field,
      },
    };
  }
  if (bool(options.repeat)) {
    importerIssue(
      ctx,
      "formidableforms-repeat-preserved",
      `Formidable repeat setting on "${label}" was preserved in extensions; model repeatable data with a Crown repeater field.`,
      path,
    );
    field.extensions = {
      ...(field.extensions ?? {}),
      formidableForms: {
        ...(isRecord(field.extensions?.formidableForms) ? field.extensions.formidableForms : {}),
        repeat: true,
        addLabel: options.add_label,
        removeLabel: options.remove_label,
      },
    };
  }
  if (text(options.post_field) || text(options.taxonomy)) {
    field.extensions = {
      ...(field.extensions ?? {}),
      formidableForms: {
        ...(isRecord(field.extensions?.formidableForms) ? field.extensions.formidableForms : {}),
        postField: options.post_field,
        taxonomy: options.taxonomy,
      },
    };
  }
  if (mappedType === "payment") {
    const amount = finiteNumber(options.price ?? options.amount ?? raw.default_value);
    field.payment = {
      provider: "sandbox",
      currency: (text(options.currency) || "GBP").toUpperCase(),
      ...(amount !== undefined ? { amount } : {}),
      ...(label ? { description: label } : {}),
      testMode: true,
    };
    field.readOnly = true;
    importerIssue(
      ctx,
      "formidableforms-payment-approximated",
      `Formidable payment/product field "${label}" was mapped to the host payment field with the sandbox provider; configure the real provider in CrownForms.`,
      path,
    );
  }
  if (typeRaw === "color") {
    importerIssue(
      ctx,
      "formidableforms-color-approximated",
      `Formidable colour field "${label}" was converted to a text field; the colour type was preserved in extensions.`,
      path,
    );
  }
  if (typeRaw === "search" || typeRaw === "autocomplete") {
    importerIssue(
      ctx,
      "formidableforms-autocomplete-approximated",
      `Formidable search/autocomplete field "${label}" was converted to a text field; options metadata was preserved in extensions.`,
      path,
    );
  }
  if (typeRaw === "name") {
    importerIssue(
      ctx,
      "formidableforms-composite-approximated",
      `Formidable name field "${label}" was converted to a text field; raw settings were preserved in extensions.`,
      path,
    );
  }
  if (mappedType === "repeater" || typeRaw === "repeater" || typeRaw === "embed_form") {
    if (mappedType === "repeater") {
      const nestedRaw = raw.fields ?? raw.children ?? options.fields;
      const children: FormField[] = [];
      if (Array.isArray(nestedRaw) || isRecord(nestedRaw)) {
        const nestedEntries = Array.isArray(nestedRaw)
          ? nestedRaw.map((item, nestedIndex) => [String(nestedIndex), item] as const)
          : Object.entries(nestedRaw);
        for (const [childKey, childValue] of nestedEntries) {
          if (!isRecord(childValue)) continue;
          const child = convertFormidableField(childValue, index + children.length, ctx, usedKeys, `${path}.${childKey}`);
          if (child) children.push(child);
        }
      }
      if (children.length > 0) field.children = children;
      if (finiteNumber(options.min)) field.minItems = Math.max(0, Math.floor(finiteNumber(options.min)!));
      if (finiteNumber(options.max)) field.maxItems = Math.max(1, Math.floor(finiteNumber(options.max)!));
      importerIssue(
        ctx,
        "formidableforms-repeater-approximated",
        `Formidable repeater/embed field "${label}" was mapped to a repeater; linked form fields require a host lookup/embed.`,
        path,
      );
    } else {
      field.type = "unknown";
      importerIssue(
        ctx,
        "formidableforms-field-unsupported",
        `Formidable embed field "${label}" is not supported natively and was preserved as an unknown field.`,
        path,
      );
    }
  }
  // Preserve options we do not interpret, without emitting extra warnings for routine presentation settings.
  field.extensions = {
    ...(field.extensions ?? {}),
    formidableForms: {
      id: raw.id,
      ...(text(raw.field_key) ? { fieldKey: text(raw.field_key) } : {}),
      type: typeRaw,
      ...(Object.keys(options).length > 0 ? { fieldOptions: options } : {}),
      raw,
    },
  };
  return field;
}

/**
 * Convert a Formidable Forms JSON export / REST API form+fields response.
 * Accepts `{ form, fields }` wrappers, a single form record with embedded
 * fields, keyed fields maps and keyed/array multi-form responses (first form).
 */
export function convertFormidableForms(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("formidableforms", options);
  const root = formidableRoot(input);
  if (!root) throw new Error("Formidable Forms input must be a form export or REST API form/fields JSON object.");
  const formRaw = root.form;
  const fieldsSource = root.fieldsRaw;
  const fieldsEntries: Array<[string, Record<string, unknown>]> = [];
  if (Array.isArray(fieldsSource)) {
    for (const [index, item] of fieldsSource.entries()) {
      if (isRecord(item)) fieldsEntries.push([String(index), item]);
    }
  } else if (isRecord(fieldsSource)) {
    for (const [key, item] of Object.entries(fieldsSource)) {
      if (isRecord(item)) fieldsEntries.push([key, item]);
    }
  }
  const fieldsWithOrder = fieldsEntries.map(([sourceKey, field], index) => ({
    sourceKey,
    field,
    index,
    order: finiteNumber(field.field_order) ?? index,
  }));
  fieldsWithOrder.sort((a, b) => a.order - b.order || a.index - b.index);

  const formIdRaw = text(formRaw.form_key) || text(formRaw.id);
  const title =
    text(formRaw.name) ||
    text(formRaw.title) ||
    text(formRaw.form_name) ||
    "Imported Formidable Forms form";
  const id = safeSlug(`formidableforms-${formIdRaw || title}`, "formidableforms-form");
  const usedKeys = new Set<string>();
  const fields: FormField[] = [];
  const keyById = new Map<string, string>();
  const keyByKey = new Map<string, string>();
  for (const [position, entry] of fieldsWithOrder.entries()) {
    const field = convertFormidableField(entry.field, position, ctx, usedKeys, `fields.${entry.sourceKey}`);
    if (!field) continue;
    fields.push(field);
    if (field.extensions?.formidableForms) {
      const d = field.extensions.formidableForms as Record<string, unknown>;
      if (d.id !== undefined && text(d.id)) keyById.set(text(d.id), field.key);
      if (text(d.fieldKey)) keyByKey.set(text(d.fieldKey), field.key);
      keyByKey.set(entry.sourceKey, field.key);
    }
  }

  // Second pass: translate Formidable hide/show conditional logic using all field IDs/keys.
  const applyConditions = (list: FormField[]): void => {
    for (const field of list) {
      const d = field.extensions?.formidableForms as Record<string, unknown> | undefined;
      const rawOptions = isRecord(d?.fieldOptions) ? d.fieldOptions : isRecord(d?.raw) ? asRecord((d.raw as Record<string, unknown>).field_options) : {};
      const hasCondition = Array.isArray(rawOptions.hide_field)
        ? rawOptions.hide_field.length > 0
        : typeof rawOptions.hide_field === "string" && rawOptions.hide_field.trim() !== "";
      if (hasCondition) {
        const translated = formidableConditionExpression(field, rawOptions, keyById, keyByKey);
        if (translated.expression) field.visibleWhen = translated.expression;
        else if (translated.unresolved) {
          importerIssue(
            ctx,
            "formidableforms-conditional-preserved",
            `Conditional logic on "${field.label}" referencing "${translated.unresolved}" was preserved in extensions but could not be translated.`,
            `fields.${field.key}`,
          );
        }
      }
      if (field.children?.length) applyConditions(field.children);
    }
  };
  applyConditions(fields);

  const sections: FormSection[] = [makeSection("form", "Form", fields)];
  const formOptions = asRecord(formRaw.options);
  const submitLabel = text(formOptions.submit_value) || text(formRaw.submit_value);
  const successAction = text(formOptions.success_action) || text(formRaw.success_action);
  const successMessage = text(formOptions.success_msg) || text(formRaw.success_msg);
  const successUrl =
    text(formOptions.success_url) ||
    text(formOptions.redirect_url) ||
    text(formRaw.success_url) ||
    text(formRaw.redirect_url);
  const submission: NonNullable<FormDefinition["submission"]> = {
    ...(submitLabel ? { continueLabel: submitLabel } : {}),
  };
  if (successMessage) {
    if (/<[a-z][\s\S]*>/i.test(successMessage)) {
      submission.confirmationPage = { body: successMessage };
    } else {
      submission.message = successMessage;
    }
  }
  if (successUrl) submission.redirectUrl = successUrl;

  const description = text(formRaw.description);
  const form = makeBaseForm({
    id,
    name: title,
    title,
    ...(description ? { description } : {}),
    sections,
    ...(Object.keys(submission).length > 0 ? { submission } : {}),
  });

  const actions = formRaw.actions ?? root.wrapper?.actions;
  if (actions !== undefined) {
    const actionEntries = Array.isArray(actions) ? actions : isRecord(actions) ? Object.values(actions) : [];
    for (const [index, actionValue] of actionEntries.entries()) {
      const action = asRecord(actionValue);
      const actionName = text(action.name) || text(action.action) || text(action.id) || `action-${index + 1}`;
      importerIssue(
        ctx,
        "formidableforms-action-preserved",
        `Formidable action "${actionName}" was preserved in extensions; configure a host action connector or webhook instead.`,
        `actions[${index}]`,
      );
    }
  }
  const formCount =
    root.formCount ??
    (root.wrapper?.forms !== undefined
      ? Array.isArray(root.wrapper.forms)
        ? root.wrapper.forms.length
        : isRecord(root.wrapper.forms)
          ? Object.keys(root.wrapper.forms).length
          : 1
      : 1);
  if (formCount > 1) {
    importerIssue(
      ctx,
      "formidableforms-multiple-forms",
      `Formidable input contains ${formCount} forms; convertToForm returned "${title}". Convert each form separately when exporting.`,
      "forms",
    );
  }
  if (successAction && !["message", "redirect", "url", "page"].includes(successAction.toLowerCase())) {
    importerIssue(
      ctx,
      "formidableforms-success-action-preserved",
      `Formidable success action "${successAction}" was preserved in extensions; review the confirmation/redirect settings.`,
      "options.success_action",
    );
  }
  if (formRaw.status && text(formRaw.status) === "draft") {
    importerIssue(
      ctx,
      "formidableforms-status-preserved",
      "Formidable draft status was preserved in metadata; publish the CrownForms form when ready.",
      "status",
    );
  }

  form.metadata = {
    ...(form.metadata ?? {}),
    extensions: {
      formidableForms: {
        id: formRaw.id,
        ...(text(formRaw.form_key) ? { formKey: text(formRaw.form_key) } : {}),
        ...(formRaw.status !== undefined ? { status: formRaw.status } : {}),
        ...(formRaw.created_at !== undefined ? { createdAt: formRaw.created_at } : {}),
        ...(formRaw.parent_form_id !== undefined ? { parentFormId: formRaw.parent_form_id } : {}),
        ...(formRaw.logged_in !== undefined ? { loggedIn: formRaw.logged_in } : {}),
        ...(formRaw.is_template !== undefined ? { isTemplate: formRaw.is_template } : {}),
        ...(formRaw.options !== undefined ? { options: formRaw.options } : {}),
        ...(actions !== undefined ? { actions } : {}),
        raw: formRaw,
        ...(root.wrapper && root.wrapper !== formRaw ? { wrapper: root.wrapper } : {}),
      },
    },
  };

  return finalizeImportedForm(ctx, form, {
    sourceId: text(formRaw.id) || id,
    sourceName: title,
    extensionKey: "formidableForms",
  });
}
