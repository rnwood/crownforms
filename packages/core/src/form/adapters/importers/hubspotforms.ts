import type { ConversionResult, FormDefinition, FormField } from "../../model/types";
import {
  asArray,
  asRecord,
  baseField,
  bool,
  createImporterContext,
  finalizeImportedForm,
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

function hubspotFormCandidate(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  if (Array.isArray(value.fieldGroups)) return value;
  if (isRecord(value.form) && Array.isArray(value.form.fieldGroups)) return value.form;
  if (Array.isArray(value.fields)) return value;
  return undefined;
}

const HUBSPOT_KNOWN_TYPES = new Set([
  "single_line_text",
  "text",
  "string",
  "company",
  "jobtitle",
  "multi_line_text",
  "textarea",
  "email",
  "phonenumber",
  "phone",
  "number",
  "decimal",
  "integer",
  "url",
  "website",
  "date",
  "datepicker",
  "datetime",
  "dropdown",
  "select",
  "radio",
  "checkboxes",
  "multiple_checkbox",
  "checkbox_group",
  "booleancheckbox",
  "single_checkbox",
  "checkbox",
  "consent",
  "legal_consent",
  "file",
  "fileupload",
  "hidden",
  "calculation",
  "calculated",
  "score",
]);

/** Detect HubSpot Forms API v3 form definitions (`fieldGroups[].fields[]`). */
export function looksLikeHubSpotForms(value: unknown): boolean {
  const candidate = hubspotFormCandidate(value);
  if (!candidate) return false;
  const groups = asArray(candidate.fieldGroups);
  const hasGroupedFields =
    Array.isArray(candidate.fieldGroups) &&
    groups.some((group) => isRecord(group) && Array.isArray(group.fields)) &&
    groups
      .flatMap((group) => (isRecord(group) ? asArray(group.fields) : []))
      .some(
        (field) =>
          isRecord(field) &&
          typeof field.name === "string" &&
          typeof field.fieldType === "string" &&
          HUBSPOT_KNOWN_TYPES.has(field.fieldType.trim().toLowerCase()),
      );
  if (hasGroupedFields) return true;
  const hasTopFields = Array.isArray(candidate.fields) && candidate.fields.some((field) => isRecord(field) && typeof field.name === "string");
  if (!hasTopFields) return false;
  const topFields = asArray(candidate.fields).filter(isRecord);
  const hubspotExclusiveTypes = new Set([
    "single_line_text",
    "multi_line_text",
    "phonenumber",
    "booleancheckbox",
    "single_checkbox",
    "multiple_checkbox",
    "checkbox_group",
    "legal_consent",
    "datepicker",
    "fileupload",
  ]);
  if (
    topFields.some(
      (field) =>
        typeof field.objectTypeId === "string" ||
        (typeof field.fieldType === "string" && hubspotExclusiveTypes.has(field.fieldType.trim().toLowerCase())),
    )
  ) {
    return true;
  }
  return (
    typeof candidate.portalId === "number" ||
    typeof candidate.submitButtonText === "string" ||
    Array.isArray(candidate.legalConsentOptions)
  );
}

function mapHubSpotFieldType(typeRaw: string): { type: FormField["type"]; multiple?: boolean; warning?: string } {
  const type = typeRaw.trim().toLowerCase();
  switch (type) {
    case "single_line_text":
    case "text":
    case "string":
    case "company":
    case "jobtitle":
      return { type: "text" };
    case "multi_line_text":
    case "textarea":
      return { type: "textarea" };
    case "email":
      return { type: "email" };
    case "phonenumber":
    case "phone":
      return { type: "phone" };
    case "number":
    case "decimal":
    case "integer":
      return { type: "number" };
    case "url":
    case "website":
      return { type: "url" };
    case "date":
    case "datepicker":
      return { type: "date" };
    case "datetime":
      return { type: "date", warning: 'HubSpot "datetime" field was mapped to a date field.' };
    case "dropdown":
    case "select":
      return { type: "select" };
    case "radio":
      return { type: "radio" };
    case "checkboxes":
    case "multiple_checkbox":
    case "checkbox_group":
      return { type: "checkboxes", multiple: true };
    case "booleancheckbox":
    case "single_checkbox":
    case "checkbox":
    case "consent":
    case "legal_consent":
      return { type: "checkbox" };
    case "file":
    case "fileupload":
      return { type: "file" };
    case "hidden":
      return { type: "hidden" };
    case "calculation":
    case "calculated":
    case "score":
      return {
        type: "number",
        warning: `HubSpot "${typeRaw}" field was mapped to a number field; calculation logic was preserved in extensions.`,
      };
    default:
      return {
        type: "unknown",
        warning: `HubSpot field type "${typeRaw}" is not supported natively and was preserved as an unknown field.`,
      };
  }
}

function hubspotOptions(raw: unknown): Array<{ label: string; value: string; displayOrder?: number; selected?: boolean; hidden?: boolean }> {
  return asArray(raw)
    .filter(isRecord)
    .map((option, index) => {
      const label = text(option.label ?? option.text ?? option.name ?? option.value);
      const value = text(option.value) || label;
      const displayOrder =
        typeof option.displayOrder === "number" && Number.isFinite(option.displayOrder) ? option.displayOrder : undefined;
      return {
        label: label || value,
        value: value || label,
        ...(displayOrder !== undefined ? { displayOrder } : {}),
        ...(option.selected === true ? { selected: true } : {}),
        ...(option.hidden === true ? { hidden: true } : {}),
      };
    })
    .sort((a, b) => {
      if (a.displayOrder === undefined && b.displayOrder === undefined) return 0;
      if (a.displayOrder === undefined) return 1;
      if (b.displayOrder === undefined) return -1;
      return a.displayOrder - b.displayOrder;
    })
    .filter((option) => option.label !== "" || option.value !== "")
    .map(({ displayOrder: _displayOrder, ...option }) => option);
}

function convertHubSpotField(
  raw: Record<string, unknown>,
  ctx: ImporterContext,
  usedKeys: Set<string>,
  path: string,
): FormField | null {
  const name = text(raw.name);
  if (!name) {
    importerIssue(ctx, "hubspot-field-name-missing", "HubSpot field without a name was skipped.", path);
    return null;
  }
  const key = makeFieldKey(name, usedKeys, "field");
  const rawType = text(raw.fieldType ?? raw.type) || "single_line_text";
  const mapped = mapHubSpotFieldType(rawType);
  const label = text(raw.label) || text(raw.displayName) || name;
  if (mapped.warning) importerIssue(ctx, "hubspot-field-type-mapped", mapped.warning, path);
  const field = baseField(key, mapped.type, label, {
    extensions: {
      hubspot: {
        name,
        fieldType: rawType,
        ...(text(raw.objectTypeId) ? { objectTypeId: text(raw.objectTypeId) } : {}),
        ...(isRecord(raw.validation) ? { validation: raw.validation } : {}),
        ...(raw.hidden === true ? { hidden: true } : {}),
      },
    },
  });
  if (raw.required === true || bool(raw.required)) field.required = true;
  if (raw.hidden === true) {
    if (field.type === "hidden" || raw.hidden === true) {
      // Keep the native type; hidden is preserved in extensions and as readOnly only for non-hidden controls.
    }
  }
  if (raw.readOnly === true) field.readOnly = true;
  if (text(raw.placeholder)) field.placeholder = text(raw.placeholder);
  if (text(raw.description) || text(raw.helpText)) field.hint = text(raw.description) || text(raw.helpText);
  if (text(raw.defaultValue)) field.defaultValue = text(raw.defaultValue);
  if (mapped.multiple) field.multiple = true;
  const options = hubspotOptions(raw.options);
  if (["select", "radio", "checkboxes"].includes(field.type) && options.length > 0) {
    const choices = normalizeChoices(options, ctx, `${path}.options`);
    if (choices.length > 0) field.options = choices;
    if (mapped.multiple) field.multiple = true;
  }
  if (raw.fieldType === "calculation" || raw.fieldType === "calculated" || raw.fieldType === "score") {
    field.extensions = {
      ...(field.extensions ?? {}),
      hubspot: {
        ...((field.extensions?.hubspot as Record<string, unknown> | undefined) ?? {}),
        ...(raw.calculation !== undefined ? { calculation: raw.calculation } : {}),
        ...(raw.calculationFormula !== undefined ? { calculationFormula: raw.calculationFormula } : {}),
      },
    };
  }
  const validation = isRecord(raw.validation) ? raw.validation : undefined;
  if (validation) {
    if (typeof validation.minLength === "number" && validation.minLength > 0 && "minLength" in field === false) {
      // Preserved in extensions above; Crown length validation can be added in form logic.
    }
  }
  return field;
}

/**
 * Convert a HubSpot Forms API v3 definition (or exported `{ form }` wrapper)
 * into a CrownForms definition. Field groups become sections; unknown field
 * types/validations are preserved in `metadata.extensions.hubspot` with issues.
 */
export function convertHubSpotForms(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string } = {},
): ConversionResult<FormDefinition> {
  const candidate = hubspotFormCandidate(input);
  if (!candidate) {
    throw new Error(
      "HubSpot Forms imports must be a form definition object with fieldGroups[].fields[] (or fields[]).",
    );
  }
  const ctx = createImporterContext("hubspotforms", options);
  const usedKeys = new Set<string>();
  const sections: FormDefinition["sections"] = [];
  const groups = asArray(candidate.fieldGroups).filter(isRecord);
  let skippedGroups = 0;
  for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
    const group = groups[groupIndex]!;
    const groupFields = asArray(group.fields).filter(isRecord);
    const fields: FormField[] = [];
    for (let fieldIndex = 0; fieldIndex < groupFields.length; fieldIndex += 1) {
      const field = convertHubSpotField(
        groupFields[fieldIndex]!,
        ctx,
        usedKeys,
        `fieldGroups[${groupIndex}].fields[${fieldIndex}]`,
      );
      if (field) fields.push(field);
    }
    if (fields.length === 0) {
      skippedGroups += 1;
      continue;
    }
    const groupTitle = text(group.label) || text(group.name) || `Section ${sections.length + 1}`;
    sections.push(makeSection(`hubspot-group-${groupIndex + 1}`, groupTitle, fields));
  }
  if (sections.length === 0) {
    const topFields = asArray(candidate.fields).filter(isRecord);
    const fields: FormField[] = [];
    for (let fieldIndex = 0; fieldIndex < topFields.length; fieldIndex += 1) {
      const field = convertHubSpotField(topFields[fieldIndex]!, ctx, usedKeys, `fields[${fieldIndex}]`);
      if (field) fields.push(field);
    }
    if (fields.length > 0) {
      sections.push(makeSection("hubspot-fields", "Form fields", fields));
    }
  }
  if (skippedGroups > 0) {
    importerIssue(
      ctx,
      "hubspot-empty-groups-skipped",
      `${skippedGroups} empty HubSpot field group(s) were skipped.`,
    );
  }
  if (sections.length === 0) {
    throw new Error("HubSpot Forms definition did not contain any fields.");
  }
  const title = text(candidate.name) || text(candidate.title) || "HubSpot form";
  const slug = safeSlug(text(candidate.id) ? `${title}-${text(candidate.id)}` : title, "hubspot-form");
  const form = makeBaseForm({
    id: slug,
    name: slug,
    title,
    sections,
  });
  if (text(candidate.description) || text(candidate.submitButtonText)) {
    form.description = text(candidate.description) || undefined;
  }
  const result = finalizeImportedForm(ctx, form, {
    sourceId: text(candidate.id) || slug,
    sourceName: title,
    extensionKey: "hubspotforms",
  });
  const extensions = result.form.metadata?.extensions;
  if (extensions && isRecord(extensions)) {
    extensions.hubspotforms = {
      ...(isRecord(extensions.hubspotforms) ? extensions.hubspotforms : {}),
      ...(text(candidate.id) ? { formId: text(candidate.id) } : {}),
      ...(candidate.portalId !== undefined ? { portalId: candidate.portalId } : {}),
      ...(text(candidate.submitButtonText) ? { submitButtonText: text(candidate.submitButtonText) } : {}),
      ...(text(candidate.redirectUrl) ? { redirectUrl: text(candidate.redirectUrl) } : {}),
      ...(isRecord(candidate.configuration) ? { configuration: candidate.configuration } : {}),
      ...(Array.isArray(candidate.legalConsentOptions)
        ? { legalConsentOptions: candidate.legalConsentOptions }
        : {}),
      ...(candidate.notifyContactOwner !== undefined ? { notifyContactOwner: candidate.notifyContactOwner } : {}),
    };
  }
  return result;
}
