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
import { fieldAddressFields } from "../../model/types";

function looksLikeJsonForms(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const candidate = isRecord(value.jsonSchema) ? value : isRecord(value.schema) ? value : null;
  if (!candidate) return false;
  const schema = asRecord(candidate.schema ?? candidate.jsonSchema);
  return schema.type === "object" && isRecord(schema.properties);
}

export { looksLikeJsonForms };

function collectUiLabels(elements: unknown[], labels: Map<string, { label?: string; placeholder?: string }> = new Map()): Map<string, { label?: string; placeholder?: string }> {
  for (const raw of elements) {
    if (!isRecord(raw)) continue;
    if (raw.type === "Control" && text(raw.scope)) {
      const scope = text(raw.scope)
        .replace(/^#\//, "")
        .replace(/\/properties\//g, ".")
        .replace(/^properties\//, "")
        .replace(/^properties\./, "");
      const options = asRecord(raw.options);
      labels.set(scope, {
        ...(text(raw.label) ? { label: text(raw.label) } : {}),
        ...(text(options.placeholder) ? { placeholder: text(options.placeholder) } : {}),
      });
    }
    if (Array.isArray(raw.elements)) collectUiLabels(raw.elements, labels);
    if (raw.type === "Categorization") {
      for (const category of asArray(raw.elements).filter(isRecord)) {
        if (Array.isArray(category.elements)) collectUiLabels(category.elements, labels);
      }
    }
  }
  return labels;
}

function schemaChoices(schema: Record<string, unknown>, ctx: ImporterContext, path: string): FormChoice[] {
  const direct = normalizeChoices(schema.enum, ctx, `${path}.enum`);
  if (direct.length > 0) {
    const names = asArray(schema.enumTitles ?? schema.enumNames).map((item) => text(item));
    return direct.map((choice, index) => ({ ...choice, label: names[index] || choice.label }));
  }
  const variants = [...asArray(schema.oneOf), ...asArray(schema.anyOf)].filter(isRecord);
  if (variants.length > 0 && variants.every((variant) => variant.const !== undefined)) {
    return variants.map((variant) => ({
      label: text(variant.title) || String(variant.const),
      value: String(variant.const),
    }));
  }
  return [];
}

function convertJsonSchemaProperty(
  name: string,
  rawSchema: unknown,
  ctx: ImporterContext,
  usedKeys: Set<string>,
  path: string,
  required: boolean,
  uiLabels: Map<string, { label?: string; placeholder?: string }>,
): FormField {
  const schema = asRecord(rawSchema);
  const key = makeFieldKey(name, usedKeys, "field");
  const ui = uiLabels.get(name);
  const typeValue = schema.type;
  const type = Array.isArray(typeValue) ? typeValue.find((item) => item !== "null") : typeValue;
  const format = text(schema.format).toLowerCase();
  const label = ui?.label || text(schema.title) || name;
  const field = baseField(key, "text", label, {
    extensions: { jsonforms: { name, ...(schema.title ? { title: schema.title } : {}), ...(format ? { format } : {}) } },
  });
  if (text(schema.description)) field.hint = text(schema.description);
  if (ui?.placeholder) field.placeholder = ui.placeholder;
  if (schema.readOnly === true) field.readOnly = true;
  if (required || Array.isArray(schema.required) && schema.required.length > 0) field.required = required;
  if (schema.default !== undefined && (schema.default === null || typeof schema.default === "string" || typeof schema.default === "number" || typeof schema.default === "boolean")) {
    field.defaultValue = schema.default;
  }
  if (schema.const !== undefined) {
    field.defaultValue = schema.const;
    field.readOnly = true;
  }
  const validation: NonNullable<FormField["validation"]> = {};
  const minLength = finiteNumber(schema.minLength);
  const maxLength = finiteNumber(schema.maxLength);
  const minimum = finiteNumber(schema.minimum);
  const maximum = finiteNumber(schema.maximum);
  if (minLength !== undefined) validation.minLength = minLength;
  if (maxLength !== undefined) validation.maxLength = maxLength;
  if (minimum !== undefined) validation.min = minimum;
  if (maximum !== undefined) validation.max = maximum;
  if (text(schema.pattern)) validation.pattern = text(schema.pattern);
  if (Object.keys(validation).length > 0) field.validation = validation;

  const choices = schemaChoices(schema, ctx, path);
  if (type === "object" || isRecord(schema.properties)) {
    const properties = asRecord(schema.properties);
    const requiredProps = new Set(asArray(schema.required).map((item) => text(item)));
    field.type = "group";
    field.children = Object.entries(properties).map(([childName, childSchema]) =>
      convertJsonSchemaProperty(childName, childSchema, ctx, usedKeys, `${path}.properties.${childName}`, requiredProps.has(childName), uiLabels),
    );
    if (schema.additionalProperties && schema.additionalProperties !== false) {
      importerIssue(ctx, "jsonforms-additional-properties", "JSON Schema additionalProperties is not rendered dynamically.", `${path}.additionalProperties`);
    }
  } else if (type === "array") {
    const items = asRecord(schema.items);
    const itemChoices = schemaChoices(items, ctx, `${path}.items`);
    if (choices.length > 0 || itemChoices.length > 0) {
      field.type = "checkboxes";
      field.options = choices.length > 0 ? choices : itemChoices;
      field.multiple = true;
    } else if (isRecord(items.properties) || items.type === "object") {
      field.type = "repeater";
      const requiredProps = new Set(asArray(items.required).map((item) => text(item)));
      const properties = asRecord(items.properties);
      field.children = Object.entries(properties).map(([childName, childSchema]) =>
        convertJsonSchemaProperty(childName, childSchema, ctx, usedKeys, `${path}.items.properties.${childName}`, requiredProps.has(childName), uiLabels),
      );
      if (finiteNumber(schema.minItems) !== undefined) field.minItems = finiteNumber(schema.minItems);
      if (finiteNumber(schema.maxItems) !== undefined) field.maxItems = finiteNumber(schema.maxItems);
    } else {
      field.type = "checkboxes";
      field.multiple = true;
      field.options = [{ label: "Option 1", value: "option1" }];
      importerIssue(ctx, "jsonforms-array-unsupported", "JSON Schema array without enum or object items has no options; add choices after import.", path);
    }
    if (schema.uniqueItems === true) {
      field.extensions = { ...(field.extensions ?? {}), jsonforms: { ...(isRecord(field.extensions?.jsonforms) ? field.extensions.jsonforms : {}), uniqueItems: true } };
    }
  } else if (choices.length > 0) {
    field.type = "select";
    field.options = choices;
    if (typeof schema.default === "string" || typeof schema.default === "number") field.defaultValue = schema.default;
  } else if (type === "boolean") {
    field.type = "checkbox";
  } else if (type === "number" || type === "integer") {
    field.type = "number";
  } else if (type === "string") {
    if (format === "email") field.type = "email";
    else if (format === "uri" || format === "url") field.type = "url";
    else if (format === "date") field.type = "date";
    else if (format === "date-time") field.type = "datetime";
    else if (format === "time") field.type = "time";
    else if (format === "password") field.type = "password";
    else if (format === "signature") field.type = "signature";
    else field.type = "text";
    if (format === "phone" || format === "telephone") field.type = "phone";
  } else if (Array.isArray(typeValue) && typeValue.includes("null")) {
    importerIssue(ctx, "jsonforms-nullable", "Nullable JSON Schema type was simplified to the non-null type.", path);
  } else {
    field.type = "unknown";
    importerIssue(ctx, "jsonforms-type-unsupported", `JSON Schema type "${String(type ?? "unknown")}" was preserved as an unknown field.`, path);
  }
  if (field.options && field.options.length > 0 && field.type === "select" && bool(schema.multiple)) field.multiple = true;
  if (text(schema.$ref)) {
    importerIssue(ctx, "jsonforms-ref-preserved", "JSON Schema $ref was preserved in extensions; resolve references before import for full fidelity.", `${path}.$ref`);
    field.extensions = { ...(field.extensions ?? {}), jsonforms: { ...(isRecord(field.extensions?.jsonforms) ? field.extensions.jsonforms : {}), $ref: schema.$ref } };
  }
  if (schema.oneOf || schema.anyOf) {
    field.extensions = { ...(field.extensions ?? {}), jsonforms: { ...(isRecord(field.extensions?.jsonforms) ? field.extensions.jsonforms : {}), ...(schema.oneOf ? { oneOf: schema.oneOf } : {}), ...(schema.anyOf ? { anyOf: schema.anyOf } : {}) } };
    if (choices.length === 0) importerIssue(ctx, "jsonforms-union-preserved", "JSON Schema oneOf/anyOf variants were preserved in extensions; map them to choices or branches as needed.", path);
  }
  if (schema.allOf || schema.if || schema.then || schema.else || schema.dependencies) {
    importerIssue(ctx, "jsonforms-conditional-preserved", "JSON Schema conditional/allOf/dependency keywords were preserved in extensions and are not executed as form conditions.", path);
    field.extensions = { ...(field.extensions ?? {}), jsonforms: { ...(isRecord(field.extensions?.jsonforms) ? field.extensions.jsonforms : {}), conditional: { allOf: schema.allOf, if: schema.if, then: schema.then, else: schema.else, dependencies: schema.dependencies } } };
  }
  return field;
}

export function convertJsonForms(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("jsonforms", options);
  const raw = asRecord(input);
  const schema = isRecord(raw.schema) ? raw.schema : isRecord(raw.jsonSchema) ? raw.jsonSchema : asRecord(raw);
  const uiSchema = asRecord(raw.uischema ?? raw.uiSchema);
  const uiLabels = collectUiLabels(asArray(uiSchema.elements));
  const properties = asRecord(schema.properties);
  const required = new Set(asArray(schema.required).map((item) => text(item)));
  const usedKeys = new Set<string>();
  const fields = Object.entries(properties).map(([name, childSchema]) =>
    convertJsonSchemaProperty(name, childSchema, ctx, usedKeys, `properties.${name}`, required.has(name), uiLabels),
  );
  const title = text(schema.title) || text(raw.title) || "Imported JSON Schema form";
  const id = text(schema.$id) || `jsonforms-${safeSlug(title)}`;
  const sections: FormSection[] = [makeSection("form", title, fields)];
  const form = makeBaseForm({
    id,
    name: text(schema.title) || title,
    title,
    ...(text(schema.description) ? { description: text(schema.description) } : {}),
    sections,
  });
  form.metadata = { ...(form.metadata ?? {}), extensions: { jsonforms: { schema, ...(Object.keys(uiSchema).length > 0 ? { uischema: uiSchema } : {}) } } };
  return finalizeImportedForm(ctx, form, { sourceId: id, sourceName: title, extensionKey: "jsonforms" });
}

/** Export the common subset of a CrownForms form as JSON Schema + a simple JSON Forms UI schema. */
export function exportToJsonForms(form: FormDefinition): { schema: Record<string, unknown>; uischema: Record<string, unknown> } {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  const elements: Array<Record<string, unknown>> = [];
  const fieldSchema = (field: FormField): Record<string, unknown> => {
    const common: Record<string, unknown> = { title: field.label };
    if (field.hint) common.description = field.hint;
    if (field.defaultValue !== undefined) common.default = field.defaultValue;
    switch (field.type) {
      case "text":
      case "textarea":
      case "password":
      case "signature":
      case "payment":
        return { ...common, type: "string", ...(field.type === "password" ? { format: "password" } : {}), ...(field.type === "textarea" ? { "x-crownforms-widget": "textarea" } : {}), ...(field.type === "signature" ? { format: "signature" } : {}) };
      case "email":
        return { ...common, type: "string", format: "email" };
      case "phone":
        return { ...common, type: "string", format: "phone" };
      case "url":
        return { ...common, type: "string", format: "uri" };
      case "number":
      case "range":
      case "rating":
        return {
          ...common,
          type: "number",
          ...(field.validation?.min !== undefined ? { minimum: field.validation.min } : {}),
          ...(field.validation?.max !== undefined ? { maximum: field.validation.max } : {}),
        };
      case "date":
        return { ...common, type: "string", format: "date" };
      case "datetime":
        return { ...common, type: "string", format: "date-time" };
      case "time":
        return { ...common, type: "string", format: "time" };
      case "checkbox":
        return { ...common, type: "boolean" };
      case "radio":
      case "select":
        return {
          ...common,
          type: "string",
          enum: (field.options ?? []).map((option) => option.value),
          ...(field.options?.length ? { enumNames: field.options.map((option) => option.label) } : {}),
        };
      case "checkboxes":
      case "ranking":
        return {
          ...common,
          type: "array",
          items: {
            type: "string",
            enum: (field.options ?? []).map((option) => option.value),
            ...(field.options?.length ? { enumNames: field.options.map((option) => option.label) } : {}),
          },
        };
      case "matrix": {
        const matrix = field.matrix ?? { rows: [], columns: [] };
        return {
          ...common,
          type: "object",
          properties: Object.fromEntries(matrix.rows.map((row) => [row.value, { title: row.label, type: "string", enum: matrix.columns.map((column) => column.value) }])),
          "x-crownforms-matrix": matrix,
        };
      }
      case "address":
        return {
          ...common,
          type: "object",
          properties: Object.fromEntries(
            fieldAddressFields(field).map((subfield) => [
              subfield.key,
              { title: subfield.label, type: "string", ...(subfield.required ? { "x-required": true } : {}) },
            ]),
          ),
          "x-crownforms-widget": "address",
        };
      case "group":
        return {
          ...common,
          type: "object",
          properties: Object.fromEntries((field.children ?? []).map((child) => [child.key, fieldSchema(child)])),
        };
      case "repeater":
        return {
          ...common,
          type: "array",
          items: {
            type: "object",
            properties: Object.fromEntries((field.children ?? []).map((child) => [child.key, fieldSchema(child)])),
            ...(field.children?.some((child) => child.required) ? { required: (field.children ?? []).filter((child) => child.required).map((child) => child.key) } : {}),
          },
          ...(field.minItems !== undefined ? { minItems: field.minItems } : {}),
          ...(field.maxItems !== undefined ? { maxItems: field.maxItems } : {}),
        };
      case "file":
      case "image":
        return { ...common, type: "array", items: { type: "string", format: field.type === "image" ? "image-upload" : "upload" } };
      case "html":
      case "static":
        return { ...common, type: "string", "x-crownforms-widget": field.type, "x-content": field.content ?? "" };
      default:
        return { ...common, type: "string", "x-crownforms-type": field.type };
    }
  };
  for (const section of form.sections) {
    for (const field of section.fields) {
      properties[field.key] = fieldSchema(field);
      if (field.required) required.push(field.key);
      elements.push({ type: "Control", scope: `#/properties/${field.key}`, label: field.label });
    }
  }
  const schema: Record<string, unknown> = {
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object",
    title: form.title ?? form.name,
    ...(form.description ? { description: form.description } : {}),
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
  return { schema, uischema: { type: "VerticalLayout", elements } };
}
