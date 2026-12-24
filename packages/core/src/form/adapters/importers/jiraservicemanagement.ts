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

function jiraRoot(input: unknown): Record<string, unknown> | null {
  let candidate: unknown = input;
  if (isRecord(candidate) && isRecord(candidate.data)) candidate = candidate.data;
  if (isRecord(candidate) && isRecord(candidate.requestType)) {
    const nested = candidate.requestType as Record<string, unknown>;
    candidate = { ...candidate, ...nested };
  }
  if (isRecord(candidate) && isRecord(candidate.form)) {
    const form = candidate.form as Record<string, unknown>;
    candidate = { ...candidate, ...form, form };
  }
  if (!isRecord(candidate)) return null;
  const rawFields = getValue(candidate, "fields", "requestTypeFields", "request_type_fields", "formFields");
  const fieldRecords: Record<string, unknown>[] = Array.isArray(rawFields)
    ? rawFields.filter(isRecord)
    : isRecord(rawFields)
      ? Object.entries(rawFields).map(([key, value]) => ({ fieldId: key, ...(isRecord(value) ? value : {}) }))
      : [];
  const hasFields = fieldRecords.length > 0;
  const hasMarker = [
    "requestTypeId",
    "requestTypeName",
    "requestType",
    "serviceDeskId",
    "portal",
    "requestTypeFields",
    "request_type_fields",
    "fieldType",
  ].some((key) => getValue(candidate, key) !== undefined);
  const fieldMarker = fieldRecords.some((field) =>
    ["fieldId", "fieldType", "validValues", "clauseNames", "fieldOptions"].some(
      (key) => getValue(field, key) !== undefined,
    ),
  );
  if (hasFields && (hasMarker || fieldMarker)) return candidate;
  if (Array.isArray(getValue(candidate, "sections")) && hasMarker) return candidate;
  return null;
}

export function looksLikeJiraServiceManagement(value: unknown): boolean {
  return jiraRoot(value) !== null;
}

function jiraChoices(raw: unknown): FormChoice[] {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("[")) {
      try {
        return jiraChoices(JSON.parse(trimmed) as unknown);
      } catch {
        // Fall back to line splitting below.
      }
    }
    return trimmed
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
    const value =
      text(getValue(item, "value", "id", "key")) ||
      plainText(getValue(item, "label", "name", "text", "title"));
    const label = plainText(getValue(item, "label", "name", "text", "title")) || value;
    if (!value && !label) continue;
    choices.push({ label: label || value, value: value || label });
  }
  return choices;
}

function jiraFieldType(field: Record<string, unknown>): string {
  const fieldId = text(getValue(field, "fieldId", "field_id", "id", "key")).toLowerCase();
  const raw = text(getValue(field, "fieldType", "type", "field_type", "schemaType"));
  if (!raw) {
    if (fieldId === "summary") return "textfield";
    if (["description", "environment"].includes(fieldId)) return "textarea";
  }
  return raw;
}

function mapJiraField(
  ctx: ImporterContext,
  raw: Record<string, unknown>,
  key: string,
  path: string,
): FormField {
  const rawType = jiraFieldType(raw);
  const canonical = canonicalType(rawType);
  const fieldId = text(getValue(raw, "fieldId", "field_id", "id", "key"));
  const label =
    plainText(getValue(raw, "name", "label", "title", "question", "displayName")) ||
    (fieldId ? plainText(fieldId.replace(/^customfield_/i, "Field ")) : "") ||
    `Question ${key}`;
  const hint = plainText(getValue(raw, "description", "helpText", "hint", "instruction")) || undefined;
  const placeholder = plainText(getValue(raw, "placeholder")) || undefined;
  const required = bool(getValue(raw, "required", "mandatory", "isRequired"));
  const readOnly = bool(getValue(raw, "readOnly", "readonly"));
  const options = jiraChoices(
    getValue(raw, "validValues", "allowedValues", "options", "choices", "fieldOptions"),
  );
  const extension = {
    jiraservicemanagement: {
      id: fieldId || undefined,
      type: rawType,
      required,
      raw,
    },
  };
  const common: Partial<FormField> = {
    ...(hint ? { hint } : {}),
    ...(placeholder ? { placeholder } : {}),
    required,
    ...(readOnly ? { readOnly: true } : {}),
    extensions: extension,
  };
  if (
    ["validators", "conditions", "behaviours", "behaviors", "visibility", "logic"].some(
      (name) => getValue(raw, name) !== undefined,
    )
  ) {
    importerIssue(
      ctx,
      "jira-logic-preserved",
      `Field validators/conditions on "${label}" were preserved in extensions; recreate them with Crown visibleWhen/requiredWhen or validation.`,
      `${path}.logic`,
    );
  }
  const validation: FormValidation = {};
  const validationRaw = asRecord(getValue(raw, "validation"));
  const min = finiteNumber(getValue(raw, "min", "minValue") ?? getValue(validationRaw, "min"));
  const max = finiteNumber(getValue(raw, "max", "maxValue") ?? getValue(validationRaw, "max"));
  const minLength = finiteNumber(getValue(raw, "minLength", "min_length") ?? getValue(validationRaw, "minLength"));
  const maxLength = finiteNumber(getValue(raw, "maxLength", "max_length") ?? getValue(validationRaw, "maxLength"));
  if (min !== undefined) validation.min = min;
  if (max !== undefined) validation.max = max;
  if (minLength !== undefined) validation.minLength = Math.max(0, Math.round(minLength));
  if (maxLength !== undefined) validation.maxLength = Math.max(0, Math.round(maxLength));
  const pattern = text(getValue(raw, "pattern", "regex") ?? getValue(validationRaw, "pattern"));
  if (pattern) validation.pattern = pattern;
  const maxFiles = finiteNumber(getValue(raw, "maxFiles", "max_files"));
  const maxSize = finiteNumber(getValue(raw, "maxFileSize", "maxSize", "max_file_size"));
  if (maxFiles !== undefined) validation.maxFiles = Math.max(1, Math.round(maxFiles));
  if (maxSize !== undefined) validation.maxFileSizeMb = Math.max(1, Math.round(maxSize > 1024 * 1024 ? maxSize / (1024 * 1024) : maxSize));
  const accept = asArray(getValue(raw, "accept", "allowedTypes", "allowedExtensions"))
    .map((item) => text(item))
    .filter(Boolean);
  if (accept.length > 0) validation.accept = accept;

  let field: FormField;
  if (["textarea", "multiline", "longtext", "wiki", "renderer"].some((token) => canonical.includes(token))) {
    field = baseField(key, "textarea", label, common);
  } else if (["textfield", "shorttext", "text", "input", "summary"].some((token) => canonical.includes(token))) {
    field = baseField(key, "text", label, common);
  } else if (canonical.includes("multicheckbox") || canonical.includes("multiselect") || canonical.includes("checkbox")) {
    if (options.length === 0 && canonical === "checkbox") {
      field = baseField(key, "checkbox", label, common);
    } else {
      field = baseField(key, "checkboxes", label, { ...common, multiple: true, options });
    }
  } else if (canonical.includes("radiobutton") || canonical === "radio") {
    field = baseField(key, "radio", label, { ...common, options });
  } else if (canonical.includes("select")) {
    if (canonical.includes("cascading")) {
      importerIssue(
        ctx,
        "jira-cascading-select-preserved",
        `Jira cascading select "${label}" was mapped to a ${options.length > 0 ? "select" : "text"} field; dependent parent/child options are preserved in extensions.`,
        path,
      );
    }
    field = options.length > 0
      ? baseField(key, "select", label, { ...common, options })
      : baseField(key, "text", label, common);
  } else if (["float", "number", "numeric", "integer", "double", "currency"].some((token) => canonical.includes(token))) {
    field = baseField(key, "number", label, common);
  } else if (canonical.includes("datetime")) {
    field = baseField(key, "datetime", label, common);
  } else if (canonical.includes("datepicker") || canonical === "date" || canonical.endsWith("date")) {
    field = baseField(key, "date", label, common);
  } else if (canonical.includes("timepicker") || canonical === "time") {
    field = baseField(key, "time", label, common);
  } else if (["userpicker", "user", "assignee", "reporter", "multiuserpicker"].some((token) => canonical.includes(token))) {
    importerIssue(
      ctx,
      "jira-user-picker-preserved",
      `Jira user picker "${label}" was mapped to text; user directory lookup metadata is preserved in extensions.`,
      path,
    );
    field = baseField(key, "text", label, common);
  } else if (canonical.includes("label")) {
    importerIssue(
      ctx,
      "jira-labels-preserved",
      `Jira labels field "${label}" was mapped to text; label infrastructure metadata is preserved in extensions.`,
      path,
    );
    field = baseField(key, "text", label, common);
  } else if (canonical.includes("fileupload") || canonical.includes("attachment") || canonical === "file") {
    field = baseField(key, "file", label, { ...common, ...(bool(getValue(raw, "multiple")) ? { multiple: true } : {}) });
  } else if (canonical.includes("signature")) {
    field = baseField(key, "signature", label, common);
  } else if (canonical === "email") {
    field = baseField(key, "email", label, common);
  } else if (canonical === "url" || canonical === "website") {
    field = baseField(key, "url", label, common);
  } else if (canonical === "phone") {
    field = baseField(key, "phone", label, common);
  } else if (
    ["priority", "resolution", "status", "issuetype", "project", "component", "version", "sprint", "securitylevel"].some(
      (token) => canonical === token || canonical.includes(token),
    )
  ) {
    importerIssue(
      ctx,
      "jira-system-field-preserved",
      `Jira system field "${label}" was mapped to ${options.length > 0 ? "a select" : "text"}; Jira workflow/project bindings are preserved in extensions.`,
      path,
    );
    field = options.length > 0
      ? baseField(key, "select", label, { ...common, options })
      : baseField(key, "text", label, common);
  } else if (["heading", "paragraph", "instruction", "static", "html"].some((token) => canonical.includes(token))) {
    const content = plainText(getValue(raw, "text", "content", "html")) || label;
    field = baseField(key, "static", label || "Information", { ...common, content });
  } else if (canonical === "checkbox") {
    field = baseField(key, "checkbox", label, common);
  } else {
    importerIssue(
      ctx,
      "jira-field-type-unmapped",
      `Jira Service Management field type "${rawType || "unknown"}" on "${label}" is not mapped natively; converted to text with raw payload preserved.`,
      path,
    );
    field = baseField(key, "text", label, common);
  }
  if (Object.keys(validation).length > 0) field.validation = { ...(field.validation ?? {}), ...validation };
  const defaultValue = getValue(raw, "defaultValue", "default_value", "default");
  if (defaultValue !== undefined && defaultValue !== null && typeof defaultValue !== "object" && field.defaultValue === undefined) {
    field.defaultValue = defaultValue;
  }
  return field;
}

export function convertJiraServiceManagement(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("jiraservicemanagement", options);
  const root = jiraRoot(input);
  if (!root) {
    throw new Error("Jira Service Management imports must be a request type or ProForma form JSON object with fields.");
  }
  const formNode = isRecord(root.form) ? root.form : {};
  const requestTypeId = text(getValue(root, "requestTypeId", "request_type_id", "id")) || text(getValue(formNode, "id")) || "jira-request-type";
  const title =
    plainText(getValue(root, "requestTypeName", "request_type_name", "name", "title")) ||
    plainText(getValue(formNode, "name", "title")) ||
    "Imported Jira Service Management form";
  const description = plainText(getValue(root, "description", "requestTypeDescription")) || plainText(getValue(formNode, "description")) || undefined;
  const usedKeys = new Set<string>();
  const sections: FormSection[] = [];

  const rootSections = asArray(getValue(root, "sections")).filter(isRecord);
  const formSections = asArray(getValue(formNode, "sections")).filter(isRecord);
  const rawSections = rootSections.length > 0 ? rootSections : formSections;
  if (rawSections.length > 0) {
    for (const [sectionIndex, section] of rawSections.entries()) {
      const rawFields = asArray(getValue(section, "fields", "questions", "elements")).filter(isRecord);
      const fields = rawFields.map((rawField, fieldIndex) => {
        const key = makeFieldKey(
          text(getValue(rawField, "fieldId", "key", "id", "name")) || `field_${sectionIndex + 1}_${fieldIndex + 1}`,
          usedKeys,
          "field",
        );
        return mapJiraField(ctx, rawField, key, `sections[${sectionIndex}].fields[${fieldIndex}]`);
      });
      const sectionDescription = plainText(getValue(section, "description")) || undefined;
      sections.push(
        makeSection(
          safeSlug(`section_${sectionIndex + 1}`, `section-${sectionIndex + 1}`),
          plainText(getValue(section, "name", "title", "label")) || `Section ${sectionIndex + 1}`,
          fields,
          sectionDescription ? { description: sectionDescription } : {},
        ),
      );
    }
  } else {
    const rawFieldsValue = getValue(root, "fields", "requestTypeFields", "request_type_fields", "formFields") ?? getValue(formNode, "fields");
    const rawFields: Record<string, unknown>[] = Array.isArray(rawFieldsValue)
      ? rawFieldsValue.filter(isRecord)
      : isRecord(rawFieldsValue)
        ? Object.entries(rawFieldsValue).map(([key, value]) => ({ fieldId: key, ...(isRecord(value) ? value : {}) }))
        : [];
    const fields: FormField[] = [];
    for (const [fieldIndex, rawField] of rawFields.entries()) {
      const type = canonicalType(text(getValue(rawField, "type", "fieldType")));
      if ((type === "section" || type === "page") && getValue(rawField, "fields", "questions") === undefined) {
        const sectionTitle = plainText(getValue(rawField, "name", "label", "title")) || `Section ${sections.length + 1}`;
        if (fields.length > 0 || sections.length === 0) {
          if (fields.length > 0) {
            sections.push(makeSection(`section_${sections.length + 1}`, `Section ${sections.length + 1}`, fields.splice(0)));
          }
        }
        sections.push(makeSection(`section_${sections.length + 1}`, sectionTitle, []));
        continue;
      }
      const key = makeFieldKey(
        text(getValue(rawField, "fieldId", "key", "id", "name")) || `field_${fieldIndex + 1}`,
        usedKeys,
        "field",
      );
      const field = mapJiraField(ctx, rawField, key, `fields[${fieldIndex}]`);
      if (sections.length > 0 && fields.length === 0 && sections[sections.length - 1]!.fields.length === 0) {
        sections[sections.length - 1]!.fields.push(field);
      } else {
        fields.push(field);
      }
    }
    if (fields.length > 0 || sections.length === 0) {
      sections.push(makeSection("request-details", "Request details", fields));
    }
  }
  if (sections.length === 0 || sections.every((section) => section.fields.length === 0)) {
    importerIssue(ctx, "jira-no-fields", "Jira Service Management export did not include any importable fields.");
  }

  const workflow = getValue(root, "workflow", "transitions", "statuses", "automations", "rules");
  if (workflow !== undefined) {
    importerIssue(ctx, "jira-workflow-preserved", "Jira Service Management workflow/automation configuration was preserved in extensions and not executed.", "workflow");
  }
  const approvals = getValue(root, "approvals", "approvers", "approval");
  if (approvals !== undefined) {
    importerIssue(ctx, "jira-approvals-preserved", "Jira Service Management approval configuration was preserved in extensions; configure CrownForms cases/actions separately.", "approvals");
  }
  if (getValue(root, "portal", "serviceDeskId", "group", "icon", "settings") !== undefined) {
    importerIssue(ctx, "jira-request-type-settings-preserved", "Jira Service Management portal/request-type settings were preserved in extensions; configure CrownForms access/theme separately.", "portal");
  }
  const form = makeBaseForm({
    id: safeSlug(requestTypeId, "jira-request-type"),
    name: text(getValue(root, "requestTypeName", "name", "title")) || title,
    title,
    ...(description ? { description } : {}),
    sections,
  });
  const result = finalizeImportedForm(ctx, form, { sourceId: requestTypeId, sourceName: title, extensionKey: "jiraservicemanagement" });
  const existingExtensions = isRecord(result.form.metadata?.extensions) ? result.form.metadata!.extensions! : {};
  const existing = isRecord(existingExtensions.jiraservicemanagement) ? existingExtensions.jiraservicemanagement : {};
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      jiraservicemanagement: {
        ...existing,
        requestTypeId,
        ...(text(getValue(root, "serviceDeskId", "service_desk_id")) ? { serviceDeskId: text(getValue(root, "serviceDeskId", "service_desk_id")) } : {}),
        ...(getValue(root, "portal") !== undefined ? { portal: getValue(root, "portal") } : {}),
        ...(workflow !== undefined ? { workflow } : {}),
        ...(approvals !== undefined ? { approvals } : {}),
        rawFields: asArray(getValue(root, "fields", "requestTypeFields", "request_type_fields")).length > 0 ? getValue(root, "fields", "requestTypeFields", "request_type_fields") : getValue(formNode, "fields"),
        raw: root,
      },
    },
  };
  return result;
}
