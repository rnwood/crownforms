import type { ConversionResult, FormChoice, FormDefinition, FormField } from "../../model/types";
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

const FORMBUILDER_TYPES = new Set([
  "text",
  "textarea",
  "select",
  "checkbox-group",
  "checkbox",
  "radio-group",
  "radio",
  "number",
  "date",
  "datetime",
  "datetime-local",
  "time",
  "file",
  "hidden",
  "paragraph",
  "header",
  "button",
  "autocomplete",
  "range",
  "email",
  "tel",
  "url",
  "password",
  "color",
]);

function formBuilderItems(value: unknown): Record<string, unknown>[] | undefined {
  if (Array.isArray(value)) {
    const items = value.filter(isRecord);
    if (items.length === 0) return undefined;
    if (items.length !== value.length) return undefined;
    return items;
  }
  if (!isRecord(value)) return undefined;
  if (isRecord(value.formBuilder) && Array.isArray(value.formBuilder.formData)) {
    return formBuilderItems(value.formBuilder.formData);
  }
  if (Array.isArray(value.formData)) {
    const items = value.formData.filter(isRecord);
    if (items.length !== value.formData.length) return undefined;
    return items;
  }
  return undefined;
}

function itemLooksLikeFormBuilder(item: Record<string, unknown>): boolean {
  if (typeof item.type !== "string") return false;
  if (item.element !== undefined || item.settings !== undefined || item.attributes !== undefined) return false;
  const type = item.type.trim().toLowerCase();
  if (!FORMBUILDER_TYPES.has(type) && item.template !== undefined) return true;
  if (!FORMBUILDER_TYPES.has(type)) return false;
  if (typeof item.name !== "string" && typeof item.label !== "string") return false;
  return (
    item.values !== undefined ||
    item.subtype !== undefined ||
    item.className !== undefined ||
    item.style !== undefined ||
    item.toggle !== undefined ||
    item.rows !== undefined ||
    item.multiple !== undefined ||
    item.inline !== undefined ||
    item.other !== undefined ||
    item.placeholder !== undefined ||
    item.required !== undefined ||
    item.description !== undefined ||
    item.maxlength !== undefined ||
    item.min !== undefined ||
    item.max !== undefined ||
    item.step !== undefined
  );
}

/** Looks like a jQuery formBuilder / formRender JSON export (`formData` or raw field array). */
export function looksLikeJQueryFormBuilder(value: unknown): boolean {
  if (!isRecord(value) && !Array.isArray(value)) return false;
  if (isRecord(value) && !Array.isArray(value.formData) && !isRecord(value.formBuilder)) {
    // Wrapped exports must carry formData.
    const wrapper = value;
    if (!Array.isArray(wrapper.formData)) return false;
  }
  const items = formBuilderItems(value);
  if (!items) return false;
  if (items.length === 0) return true;
  return items.some(itemLooksLikeFormBuilder);
}

function mapFormBuilderType(raw: Record<string, unknown>): { type: FormField["type"]; subtype?: string } {
  const type = text(raw.type).toLowerCase();
  const subtype = text(raw.subtype).toLowerCase();
  switch (type) {
    case "text":
      switch (subtype) {
        case "email":
          return { type: "email", subtype };
        case "tel":
        case "phone":
          return { type: "phone", subtype };
        case "url":
          return { type: "url", subtype };
        case "password":
          return { type: "password", subtype };
        case "color":
          return { type: "text", subtype };
        default:
          return { type: "text", ...(subtype ? { subtype } : {}) };
      }
    case "textarea":
      return { type: "textarea", ...(subtype ? { subtype } : {}) };
    case "number":
      return { type: "number", ...(subtype ? { subtype } : {}) };
    case "range":
    case "slider":
      return { type: "range", ...(subtype ? { subtype } : {}) };
    case "email":
      return { type: "email" };
    case "tel":
    case "phone":
      return { type: "phone" };
    case "url":
      return { type: "url" };
    case "password":
      return { type: "password" };
    case "color":
      return { type: "text", subtype: "color" };
    case "date":
      if (subtype === "datetime-local" || subtype === "datetime") return { type: "datetime", subtype };
      return { type: "date", ...(subtype ? { subtype } : {}) };
    case "datetime":
    case "datetime-local":
      return { type: "datetime", ...(subtype ? { subtype } : {}) };
    case "time":
      return { type: "time", ...(subtype ? { subtype } : {}) };
    case "select":
      return { type: "select", ...(subtype ? { subtype } : {}) };
    case "checkbox-group":
      return { type: "checkboxes", ...(subtype ? { subtype } : {}) };
    case "checkbox":
      return { type: "checkbox", ...(subtype ? { subtype } : {}) };
    case "radio-group":
    case "radio":
      return { type: "radio", ...(subtype ? { subtype } : {}) };
    case "file":
      return { type: "file", ...(subtype ? { subtype } : {}) };
    case "hidden":
      return { type: "hidden", ...(subtype ? { subtype } : {}) };
    case "paragraph":
      return { type: "static", ...(subtype ? { subtype } : {}) };
    case "header":
      return { type: "heading", ...(subtype ? { subtype } : {}) };
    case "button":
      return { type: "button", ...(subtype ? { subtype } : {}) };
    case "autocomplete":
      return { type: "text", ...(subtype ? { subtype } : {}) };
    default:
      return { type: "unknown" };
  }
}

function formBuilderChoices(raw: unknown): {
  choices: FormChoice[];
  defaultValues: unknown[];
  nestedGroups: boolean;
  placeholder?: string;
} {
  const choices: FormChoice[] = [];
  const defaultValues: unknown[] = [];
  let nestedGroups = false;
  let placeholder: string | undefined;
  const add = (value: string, label: string, selected: boolean, group?: string): void => {
    const trimmedValue = value.trim();
    const trimmedLabel = label.trim();
    if (!trimmedValue && !trimmedLabel) return;
    if (!trimmedValue) {
      if (!placeholder) placeholder = trimmedLabel;
      return;
    }
    const choice: FormChoice = {
      label: trimmedLabel || trimmedValue,
      value: trimmedValue,
    };
    if (group) choice.fields = { group };
    choices.push(choice);
    if (selected) defaultValues.push(choice.value);
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isRecord(item)) continue;
      if (Array.isArray(item.values) || isRecord(item.values)) {
        // Optgroup-style entries.
        nestedGroups = true;
        const groupLabel = text(item.label);
        const children = Array.isArray(item.values) ? item.values : Object.entries(asRecord(item.values)).map(([value, label]) => ({ value, label }));
        for (const child of children) {
          if (!isRecord(child)) continue;
          const childValue = text(child.value ?? child.id ?? child.label);
          add(childValue, text(child.label ?? child.text ?? childValue), bool(child.selected), groupLabel);
        }
        continue;
      }
      const value = text(item.value ?? item.id ?? item.label ?? item.text);
      add(value, text(item.label ?? item.text ?? item.value ?? value), bool(item.selected));
    }
  } else if (isRecord(raw)) {
    for (const [value, label] of Object.entries(raw)) {
      if (isRecord(label) || Array.isArray(label)) {
        nestedGroups = true;
        const groupLabel = value;
        const children = Array.isArray(label) ? label : Object.entries(asRecord(label)).map(([childValue, childLabel]) => ({ value: childValue, label: childLabel }));
        for (const child of children) {
          if (!isRecord(child)) continue;
          const childValue = text(child.value ?? child.id ?? child.label);
          add(childValue, text(child.label ?? child.text ?? childValue), bool(child.selected), groupLabel);
        }
        continue;
      }
      add(value, text(label), false);
    }
  }
  return { choices, defaultValues, nestedGroups, ...(placeholder ? { placeholder } : {}) };
}

function convertFormBuilderItem(
  raw: Record<string, unknown>,
  index: number,
  ctx: ImporterContext,
  usedKeys: Set<string>,
  path: string,
): FormField | null {
  const mapped = mapFormBuilderType(raw);
  const keySource = text(raw.name) || text(raw.label) || `field-${index + 1}`;
  const key = makeFieldKey(keySource, usedKeys, "field");
  const label = text(raw.label) || text(raw.caption) || text(raw.name) || "Field";
  const hint = text(raw.description) || text(raw.help) || text(raw.hint);
  const subtype = text(raw.subtype);
  const preserve = (field: FormField, extra: Record<string, unknown> = {}): void => {
    field.extensions = {
      ...(field.extensions ?? {}),
      formBuilder: {
        type: text(raw.type),
        ...(subtype ? { subtype } : {}),
        ...(text(raw.name) ? { name: text(raw.name) } : {}),
        raw,
        ...extra,
      },
    };
  };

  if (mapped.type === "heading") {
    const field = baseField(key, "heading", label, {});
    preserve(field);
    return field;
  }
  if (mapped.type === "static") {
    const content = text(raw.label) || text(raw.description) || text(raw.content);
    const field = baseField(key, "static", "", {
      content,
      ...(hint ? { description: hint } : {}),
    });
    preserve(field, { paragraph: content });
    return field;
  }
  if (mapped.type === "unknown") {
    const field = baseField(key, "unknown", label, {});
    preserve(field);
    importerIssue(
      ctx,
      "jqueryformbuilder-field-unsupported",
      `jQuery formBuilder field type "${text(raw.type) || "unknown"}" ("${label}") is not supported natively and was preserved as an unknown field.`,
      path,
    );
    return field;
  }

  const field = baseField(key, mapped.type, label, {
    extensions: {
      formBuilder: {
        type: text(raw.type),
        ...(subtype ? { subtype } : {}),
        ...(text(raw.name) ? { name: text(raw.name) } : {}),
        raw,
      },
    },
  });
  if (hint) field.hint = hint;
  if (text(raw.placeholder) || text(raw.selectPlaceholder)) {
    field.placeholder = text(raw.placeholder) || text(raw.selectPlaceholder);
  }
  if (bool(raw.required) || bool(raw.requiredFlag)) field.required = true;
  if (text(raw.requiredMessage)) field.requiredMessage = text(raw.requiredMessage);
  if (text(raw.minlength) || text(raw.maxlength)) {
    const validation: NonNullable<FormField["validation"]> = {};
    const minLength = finiteNumber(raw.minlength);
    const maxLength = finiteNumber(raw.maxlength);
    if (minLength !== undefined) validation.minLength = Math.max(0, Math.floor(minLength));
    if (maxLength !== undefined) validation.maxLength = Math.max(0, Math.floor(maxLength));
    if (text(raw.pattern)) validation.pattern = text(raw.pattern);
    if (Object.keys(validation).length > 0) field.validation = { ...(field.validation ?? {}), ...validation };
  }
  if (text(raw.pattern) && !field.validation?.pattern) {
    field.validation = { ...(field.validation ?? {}), pattern: text(raw.pattern) };
  }
  if (finiteNumber(raw.rows) !== undefined && finiteNumber(raw.rows)! > 0) {
    field.layout = { ...(field.layout ?? {}), rows: Math.max(1, Math.floor(finiteNumber(raw.rows)!)) };
  }
  if (bool(raw.readonly) || bool(raw.readOnly)) field.readOnly = true;
  if (bool(raw.disabled)) field.readOnly = true;

  const min = finiteNumber(raw.min);
  const max = finiteNumber(raw.max);
  const step = finiteNumber(raw.step);
  if (mapped.type === "number") {
    if (min !== undefined || max !== undefined) {
      field.validation = { ...(field.validation ?? {}), ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) };
    }
  }
  if (mapped.type === "range") {
    field.range = {
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(step !== undefined ? { step } : {}),
    };
    if (min !== undefined) field.validation = { ...(field.validation ?? {}), min };
    if (max !== undefined) field.validation = { ...(field.validation ?? {}), max };
  }
  if (finiteNumber(raw.size) !== undefined) {
    field.extensions = { ...(field.extensions ?? {}), formBuilder: { ...(isRecord(field.extensions?.formBuilder) ? field.extensions.formBuilder : {}), size: finiteNumber(raw.size) } };
  }

  if (mapped.type === "checkbox") {
    field.defaultValue = raw.defaultValue !== undefined ? bool(raw.defaultValue) : bool(raw.selected);
    preserve(field, { toggle: raw.toggle, inline: raw.inline });
  }

  if (["select", "radio", "checkboxes", "ranking"].includes(mapped.type)) {
    const { choices, defaultValues, nestedGroups, placeholder } = formBuilderChoices(raw.values ?? raw.options);
    if (choices.length > 0) field.options = choices;
    if (placeholder && !field.placeholder) field.placeholder = placeholder;
    if (nestedGroups) {
      importerIssue(
        ctx,
        "jqueryformbuilder-optgroup-flattened",
        `Option groups on "${label}" were flattened into choices; group labels were preserved on each choice.`,
        path,
      );
    }
    if (mapped.type === "checkboxes") field.multiple = true;
    if (mapped.type === "select" && bool(raw.multiple)) field.multiple = true;
    if (bool(raw.multiple) && mapped.type === "select") field.multiple = true;
    if (bool(raw.other) || bool(raw.enableOther)) {
      field.allowOther = true;
      if (text(raw.otherLabel)) field.otherLabel = text(raw.otherLabel);
    }
    if (defaultValues.length > 0) {
      field.defaultValue = field.multiple || mapped.type === "checkboxes" ? defaultValues : defaultValues[0];
    }
    preserve(field, {
      ...(raw.values !== undefined ? { values: raw.values } : {}),
      ...(raw.multiple !== undefined ? { multiple: raw.multiple } : {}),
      ...(raw.inline !== undefined ? { inline: raw.inline } : {}),
      ...(raw.style !== undefined ? { style: raw.style } : {}),
      ...(raw.toggle !== undefined ? { toggle: raw.toggle } : {}),
      ...(raw.other !== undefined ? { other: raw.other } : {}),
    });
  }

  if (mapped.type === "file") {
    if (bool(raw.multiple)) field.multiple = true;
    const accept = text(raw.accept) || text(raw.fileType);
    if (accept) {
      const acceptValues = accept
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      if (acceptValues.length > 0) field.validation = { ...(field.validation ?? {}), accept: acceptValues };
    }
    if (finiteNumber(raw.maxSize) !== undefined) {
      field.validation = { ...(field.validation ?? {}), maxFileSizeMb: finiteNumber(raw.maxSize) };
    }
  }

  if (text(raw.type).toLowerCase() === "autocomplete") {
    importerIssue(
      ctx,
      "jqueryformbuilder-autocomplete-preserved",
      `jQuery formBuilder autocomplete field "${label}" was converted to a text input; autocomplete values were preserved in extensions.`,
      path,
    );
  }
  if (mapped.type === "button") {
    importerIssue(
      ctx,
      "jqueryformbuilder-button-preserved",
      `jQuery formBuilder button "${label}" was preserved as a button field; configure a host action for its behaviour.`,
      path,
    );
  }
  if (mapped.subtype === "color") {
    importerIssue(
      ctx,
      "jqueryformbuilder-color-approximated",
      `Colour input "${label}" was converted to a text field; the colour subtype was preserved in extensions.`,
      path,
    );
  }
  return field;
}

/**
 * Convert a jQuery formBuilder / formRender JSON export (`formData` array or
 * raw field array). Maps common controls, choices/defaults, validation,
 * layout hints and formBuilder metadata while preserving unsupported widgets
 * and settings in extensions with warnings.
 */
export function convertJQueryFormBuilder(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("jqueryformbuilder", options);
  const items = formBuilderItems(input);
  if (!items) throw new Error("jQuery formBuilder input must be a formData array or an array of field definitions.");
  const root = isRecord(input) ? input : {};
  const formMeta = isRecord(root.formBuilder) ? root.formBuilder : root;
  const title =
    text(formMeta.title) ||
    text(formMeta.formName) ||
    text(formMeta.name) ||
    text(root.title) ||
    text(root.formName) ||
    text(root.name) ||
    "Imported jQuery formBuilder form";
  const id = text(formMeta.id) || `jqueryformbuilder-${safeSlug(title)}`;
  const usedKeys = new Set<string>();
  const fields: FormField[] = [];
  for (const [index, item] of items.entries()) {
    const field = convertFormBuilderItem(item, index, ctx, usedKeys, `formData[${index}]`);
    if (field) fields.push(field);
  }
  const sections = [makeSection("form", "Form", fields)];
  const description = text(formMeta.description) || text(root.description);
  const message = text(root.confirmationMessage) || text(root.successMessage) || text(root.message);
  const form = makeBaseForm({
    id,
    name: title,
    title,
    ...(description ? { description } : {}),
    sections,
    ...(message ? { submission: { message } } : {}),
  });
  const otherRootKeys: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(root)) {
    if (
      [
        "formData",
        "formBuilder",
        "title",
        "formName",
        "formTitle",
        "name",
        "id",
        "description",
        "confirmationMessage",
        "successMessage",
        "message",
      ].includes(key)
    )
      continue;
    otherRootKeys[key] = value;
  }
  if (Object.keys(otherRootKeys).length > 0) {
    importerIssue(
      ctx,
      "jqueryformbuilder-settings-preserved",
      "Additional jQuery formBuilder export settings were preserved in extensions.",
      "root",
    );
  }
  form.metadata = {
    ...(form.metadata ?? {}),
    extensions: {
      formBuilder: {
        ...(text(formMeta.id) ? { id: text(formMeta.id) } : {}),
        ...(text(formMeta.name) ? { name: text(formMeta.name) } : {}),
        ...(root.formBuilder !== undefined ? { formBuilder: root.formBuilder } : {}),
        ...(Object.keys(otherRootKeys).length > 0 ? { settings: otherRootKeys } : {}),
        rawItems: items,
      },
    },
  };
  return finalizeImportedForm(ctx, form, {
    sourceId: id,
    sourceName: title,
    extensionKey: "formBuilder",
  });
}
