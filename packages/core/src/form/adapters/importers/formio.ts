import type { ConversionResult, FormDefinition, FormField, FormSection } from "../../model/types";
import { toFieldIdentifier } from "../../model/types";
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

function looksLikeFormIo(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const candidate = isRecord(value.form) ? value.form : value;
  return (
    Array.isArray(candidate.components) &&
    (candidate.display === "form" || typeof candidate.title === "string" || typeof candidate.name === "string" || typeof candidate.path === "string" || Array.isArray(candidate.components))
  );
}

export { looksLikeFormIo };

function formIoSource(input: unknown): Record<string, unknown> {
  if (!isRecord(input)) return {};
  return isRecord(input.form) ? input.form : input;
}

function collectComponentKeys(components: unknown[], map: Map<string, string>, usedKeys: Set<string>, prefix = ""): void {
  for (const raw of components) {
    if (!isRecord(raw)) continue;
    const key = text(raw.key) || text(raw.propertyName);
    if (key) {
      const fullKey = prefix ? `${prefix}.${key}` : key;
      if (!map.has(fullKey)) map.set(fullKey, makeFieldKey(key, usedKeys, "field"));
      if (!map.has(key)) map.set(key, map.get(fullKey)!);
    }
    if (Array.isArray(raw.components)) collectComponentKeys(raw.components, map, usedKeys, key || prefix);
    if (Array.isArray(raw.columns)) {
      for (const column of raw.columns) {
        if (isRecord(column) && Array.isArray(column.components)) {
          collectComponentKeys(column.components, map, usedKeys, key || prefix);
        }
      }
    }
    if (Array.isArray(raw.rows)) {
      for (const row of raw.rows) {
        if (Array.isArray(row)) {
          for (const cell of row) {
            if (isRecord(cell) && Array.isArray(cell.components)) {
              collectComponentKeys(cell.components, map, usedKeys, key || prefix);
            }
          }
        }
      }
    }
  }
}

function flattenLayoutComponents(component: Record<string, unknown>): Record<string, unknown>[] {
  const children: Record<string, unknown>[] = [];
  if (Array.isArray(component.components)) children.push(...component.components.filter(isRecord));
  if (Array.isArray(component.columns)) {
    for (const column of component.columns) if (isRecord(column)) children.push(...asArray(column.components).filter(isRecord));
  }
  if (Array.isArray(component.rows)) {
    for (const row of component.rows) {
      for (const cell of asArray(row)) if (isRecord(cell)) children.push(...asArray(cell.components).filter(isRecord));
    }
  }
  return children;
}

function translateFormIoExpression(
  raw: unknown,
  keyMap: Map<string, string>,
  ctx: ImporterContext,
  path: string,
): string | undefined {
  const source = text(raw);
  if (!source) return undefined;
  let translated = source.replace(/\b(?:data|row)\.([A-Za-z_][\w.]*)/g, (_match, name: string) => {
    const key = keyMap.get(name) ?? keyMap.get(name.split(".").join("."));
    if (key) return key;
    // Try progressively shorter prefixes if a nested path uses a top-level key.
    let cursor = name;
    while (cursor.includes(".")) {
      cursor = cursor.slice(0, cursor.lastIndexOf("."));
      const candidate = keyMap.get(cursor);
      if (candidate) return `${candidate}.${name.slice(cursor.length + 1)}`;
    }
    importerIssue(ctx, "formio-expression-unknown-field", `Expression referenced unknown field "${name}".`, path);
    return toFieldIdentifier(name);
  });
  translated = translated
    .replace(/===/g, "==")
    .replace(/!==/g, "!=")
    .replace(/&&/g, " and ")
    .replace(/\|\|/g, " or ")
    .replace(/!\s*(?=[A-Za-z_])/g, "not ")
    .replace(/\.trim\(\)/g, "")
    .replace(/\btrue\b/gi, "true")
    .replace(/\bfalse\b/gi, "false");
  return translated.trim() || undefined;
}

function mapFormIoType(component: Record<string, unknown>, ctx: ImporterContext, path: string): FormField["type"] {
  const type = text(component.type).toLowerCase();
  switch (type) {
    case "textfield":
      return text(component.inputType).toLowerCase() === "email" ? "email" : text(component.inputType).toLowerCase() === "tel" ? "phone" : "text";
    case "textarea":
      return "textarea";
    case "email":
      return "email";
    case "phonenumber":
      return "phone";
    case "url":
      return "url";
    case "password":
      return "password";
    case "number":
    case "currency":
      return "number";
    case "datetime":
      return "datetime";
    case "day":
      return "date";
    case "time":
      return "time";
    case "select":
      return "select";
    case "selectboxes":
      return "checkboxes";
    case "radio":
      return "radio";
    case "checkbox":
      return "checkbox";
    case "signature":
      return "signature";
    case "file":
      return "file";
    case "image":
      return "image";
    case "address":
      return "address";
    case "survey":
      return "matrix";
    case "datagrid":
    case "editgrid":
      return "repeater";
    case "container":
    case "panel":
    case "fieldset":
    case "columns":
    case "table":
    case "tabs":
    case "well":
      return "group";
    case "content":
    case "html":
      return "html";
    case "hidden":
      return "hidden";
    case "button":
      return "button";
    default:
      importerIssue(ctx, "formio-component-unsupported", `Form.io component type "${type}" is not supported natively and was preserved as an unknown field.`, path);
      return "unknown";
  }
}

function convertFormIoComponent(
  raw: Record<string, unknown>,
  ctx: ImporterContext,
  keyMap: Map<string, string>,
  usedKeys: Set<string>,
  path: string,
  prefix = "",
): FormField | null {
  const typeRaw = text(raw.type).toLowerCase();
  const rawKey = text(raw.key) || text(raw.propertyName);
  const fullKey = prefix && rawKey ? `${prefix}.${rawKey}` : rawKey;
  const key = rawKey
    ? keyMap.get(fullKey) ?? keyMap.get(rawKey) ?? makeFieldKey(rawKey, usedKeys, "field")
    : makeFieldKey(text(raw.type) || "field", usedKeys, "field");
  const mappedType = mapFormIoType(raw, ctx, path);
  const label = text(raw.label) || text(raw.title) || text(raw.name) || rawKey || "Field";
  if (typeRaw === "button") {
    importerIssue(ctx, "formio-button-skipped", "Form.io button component was preserved as a button field (workflow/script actions are not executed).", path);
  }
  const field = baseField(key, mappedType, label, {
    extensions: { formio: { type: typeRaw, ...(rawKey ? { key: rawKey } : {}) } },
  });
  if (text(raw.description)) field.hint = text(raw.description);
  if (text(raw.placeholder)) field.placeholder = text(raw.placeholder);
  if (bool(raw.hidden)) field.hidden = true;
  if (bool(raw.hideLabel)) field.layout = { ...(field.layout ?? {}), labelPosition: "hidden" };
  if (bool(raw.disabled)) field.readOnly = true;

  const validate = asRecord(raw.validate);
  const required = validate.required === true || bool(raw.required);
  if (required) field.required = true;
  if (text(validate.requiredMessage) || text(raw.errorLabel)) field.requiredMessage = text(validate.requiredMessage) || text(raw.errorLabel);
  const validation: NonNullable<FormField["validation"]> = {};
  const min = finiteNumber(validate.min ?? raw.min);
  const max = finiteNumber(validate.max ?? raw.max);
  if (min !== undefined) validation.min = min;
  if (max !== undefined) validation.max = max;
  const minLength = finiteNumber(validate.minLength);
  const maxLength = finiteNumber(validate.maxLength);
  if (minLength !== undefined) validation.minLength = minLength;
  if (maxLength !== undefined) validation.maxLength = maxLength;
  if (text(validate.pattern)) {
    validation.pattern = text(validate.pattern);
    if (text(validate.patternMessage)) validation.patternMessage = text(validate.patternMessage);
  }
  if (Object.keys(validation).length > 0) field.validation = validation;

  if (raw.defaultValue !== undefined && ["string", "number", "boolean"].includes(typeof raw.defaultValue)) {
    field.defaultValue = raw.defaultValue;
  }
  if (text(raw.calculateValue)) {
    field.formula = translateFormIoExpression(raw.calculateValue, keyMap, ctx, `${path}.calculateValue`) ?? "";
    field.type = "calculated";
    field.readOnly = true;
    field.hidden = true;
  }
  const conditional = asRecord(raw.conditional);
  if (conditional.show !== undefined && text(conditional.when)) {
    const whenKey = keyMap.get(text(conditional.when)) ?? keyMap.get(text(conditional.when).replace(/^data\./, "")) ?? toFieldIdentifier(text(conditional.when));
    const eq = conditional.eq;
    let condition: string | undefined;
    if (eq !== undefined) {
      const literal = typeof eq === "number" || typeof eq === "boolean" ? String(eq) : `'${String(eq).replace(/'/g, "\\'")}'`;
      condition = `${whenKey} == ${literal}`;
    } else {
      condition = whenKey;
    }
    if (condition) {
      const show = bool(conditional.show, true);
      field.visibleWhen = show ? condition : `!(${condition})`;
    }
  }
  if (asArray(raw.logic).length > 0) {
    importerIssue(ctx, "formio-logic-preserved", "Form.io logic rules were preserved in extensions; only simple conditional rules are converted to visibleWhen.", `${path}.logic`);
    field.extensions = { ...(field.extensions ?? {}), formio: { ...(isRecord(field.extensions?.formio) ? field.extensions.formio : {}), logic: raw.logic } };
  }
  if (raw.type === "select" || raw.type === "selectboxes" || raw.type === "radio") {
    const rawData = asRecord(raw.data);
    let choices = normalizeChoices(raw.values ?? rawData.values, ctx, `${path}.values`);
    if (choices.length === 0) {
      choices = normalizeChoices(rawData.values, ctx, `${path}.data.values`);
    }
    if (choices.length > 0) field.options = choices;
    if (raw.type === "select" && bool(raw.multiple)) field.multiple = true;
    if (text(raw.dataSrc) && text(raw.dataSrc) !== "values") {
      const data = asRecord(raw.data);
      const source = text(data.url) || text(raw.dataSrc);
      if (source && source !== "values") {
        field.lookup = { source };
        importerIssue(ctx, "formio-data-source", `Form.io data source "${source}" was converted to a lookup descriptor; map it to a host data source.`, `${path}.dataSrc`);
      }
    }
    if (bool(rawData.customConditional)) {
      importerIssue(ctx, "formio-custom-conditional", "Form.io custom conditional JavaScript was preserved in extensions and not executed.", `${path}.customConditional`);
      field.extensions = { ...(field.extensions ?? {}), formio: { ...(isRecord(field.extensions?.formio) ? field.extensions.formio : {}), customConditional: rawData.customConditional } };
    }
  }
  if (raw.type === "survey") {
    const questions = normalizeChoices(raw.questions, ctx, `${path}.questions`);
    const values = normalizeChoices(raw.values, ctx, `${path}.values`);
    field.matrix = { rows: questions, columns: values, multiple: false };
  }
  if (raw.type === "datagrid" || raw.type === "editgrid") {
    const children = asArray(raw.components)
      .filter(isRecord)
      .map((child, index) => convertFormIoComponent(child, ctx, keyMap, usedKeys, `${path}.components[${index}]`, fullKey || rawKey))
      .filter((child): child is FormField => child !== null);
    field.children = children.length > 0 ? children : [baseField(`${key}_item`, "text", "Item")];
    const validateRow = asRecord(raw.validateRow);
    field.minItems = finiteNumber(raw.minLength) ?? finiteNumber(validateRow.min);
    field.maxItems = finiteNumber(raw.maxLength) ?? finiteNumber(validateRow.max);
  } else if (mappedType === "group") {
    const children = flattenLayoutComponents(raw)
      .map((child, index) => convertFormIoComponent(child, ctx, keyMap, usedKeys, `${path}.components[${index}]`, fullKey || rawKey))
      .filter((child): child is FormField => child !== null);
    field.children = children;
    if (typeRaw === "columns" || typeRaw === "table" || typeRaw === "tabs") field.label = label || "Group";
  } else if (mappedType === "address") {
    const fields = asArray(raw.fields)
      .filter(isRecord)
      .map((subfield, index) => ({
        key: text(subfield.key) || text(subfield.name) || `field${index + 1}`,
        label: text(subfield.label) || text(subfield.key) || `Field ${index + 1}`,
        ...(text(subfield.placeholder) ? { placeholder: text(subfield.placeholder) } : {}),
        ...(bool(subfield.required) ? { required: true } : {}),
        ...(text(subfield.autocomplete) ? { autocomplete: text(subfield.autocomplete) } : {}),
      }));
    if (fields.length > 0) field.address = { fields };
  } else if (mappedType === "html") {
    field.content = text(raw.content) || text(raw.html) || `<p>${label}</p>`;
  } else if (mappedType === "file" || mappedType === "image") {
    if (bool(raw.multiple)) field.multiple = true;
    if (text(raw.filePattern)) {
      field.validation = {
        ...(field.validation ?? {}),
        accept: text(raw.filePattern).split(",").map((item) => item.trim()).filter(Boolean),
      };
    }
    if (mappedType === "image") field.image = { ...(field.image ?? {}), ...(bool(raw.multiple) ? { multiple: true } : {}) };
  } else if (mappedType === "signature") {
    field.signature = { ...(finiteNumber(raw.height) ? { height: finiteNumber(raw.height) } : {}) };
  } else if (mappedType === "calculated") {
    field.readOnly = true;
  }
  return field;
}

export function convertFormIo(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("formio", options);
  const source = formIoSource(input);
  const components = asArray(source.components).filter(isRecord);
  const keyMap = new Map<string, string>();
  const usedKeys = new Set<string>();
  collectComponentKeys(components, keyMap, usedKeys);
  const fields = components
    .map((component, index) => convertFormIoComponent(component, ctx, keyMap, usedKeys, `components[${index}]`))
    .filter((field): field is FormField => field !== null);
  if (fields.length === 0) importerIssue(ctx, "formio-empty-form", "Form.io form has no components.", "components");
  const title = text(source.title) || text(source.name) || "Imported Form.io form";
  const id = text(source.id) || text(source.path)?.replace(/^\/+/, "") || `formio-${safeSlug(title)}`;
  const sections: FormSection[] = [makeSection("form", text(source.title) || "Form", fields)];
  const form = makeBaseForm({
    id,
    name: text(source.name) || text(source.path) || title,
    title,
    ...(text(source.description) ? { description: text(source.description) } : {}),
    sections,
  });
  form.metadata = { ...(form.metadata ?? {}), extensions: { formio: { display: source.display ?? "form", path: source.path, name: source.name } } };
  return finalizeImportedForm(ctx, form, { sourceId: id, sourceName: title, extensionKey: "formio" });
}
