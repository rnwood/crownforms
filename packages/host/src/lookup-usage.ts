import type { FormDefinition, FormField, FormTree } from "@crownforms/core";

export interface LookupUsageField {
  key: string;
  label: string;
  type?: string;
  formTitle?: string;
}

/** Imported lookup metadata used to suggest a host data source. */
export interface LookupReferenceInfo {
  source: string;
  forms: string[];
  fields: LookupUsageField[];
  /** Extra row property names from lookup settings (display/value/result mapping/inputs). */
  propertyNames: string[];
}

export const MOCK_PROPERTY_TYPES = [
  "text",
  "name",
  "organisation",
  "code",
  "email",
  "phone",
  "address",
  "town",
  "postcode",
  "date",
  "number",
  "boolean",
  "url",
  "sentence",
] as const;

export type MockPropertyType = (typeof MOCK_PROPERTY_TYPES)[number];

export const MOCK_PROPERTY_TYPE_LABELS: Record<MockPropertyType, string> = {
  text: "Text",
  name: "Name",
  organisation: "Organisation",
  code: "Code / ID",
  email: "Email",
  phone: "Phone",
  address: "Address",
  town: "Town / city",
  postcode: "Postcode",
  date: "Date",
  number: "Number",
  boolean: "Boolean",
  url: "URL",
  sentence: "Sentence",
};

export interface MockPropertySpec {
  name: string;
  type: MockPropertyType;
}

export interface MockLookupDraft {
  source: string;
  name: string;
  id: string;
  description: string;
  aliases: string[];
  fields: LookupUsageField[];
  forms: string[];
  properties: MockPropertySpec[];
  rowCount: number;
  include: boolean;
}

const LOOKUP_FIELD_TYPES = new Set(["select", "radio", "checkbox", "checkboxes", "lookup", "autoLookup"]);

function uniqueStrings(values: Iterable<unknown>): string[] {
  const output: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    output.push(trimmed);
  }
  return output;
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function addLookupPropertyNames(target: Set<string>, lookup: Record<string, unknown>): void {
  for (const key of ["displayField", "valueField"]) {
    if (typeof lookup[key] === "string" && lookup[key].trim()) target.add(lookup[key].trim());
  }
  const resultMapping = recordValue(lookup.resultMapping);
  if (resultMapping) {
    for (const rowField of Object.values(resultMapping)) {
      if (typeof rowField === "string" && rowField.trim()) target.add(rowField.trim());
    }
  }
  const inputs = recordValue(lookup.inputs);
  if (inputs) {
    for (const inputName of Object.keys(inputs)) {
      if (inputName.trim()) target.add(inputName.trim());
    }
  }
}

function pushLookupInfo(
  map: Map<string, { forms: Set<string>; fields: LookupUsageField[]; propertyNames: Set<string> }>,
  source: string,
  field: LookupUsageField,
  lookupExtras?: Record<string, unknown>,
): void {
  const trimmed = source.trim();
  if (!trimmed) return;
  let entry = map.get(trimmed);
  if (!entry) {
    entry = { forms: new Set(), fields: [], propertyNames: new Set() };
    map.set(trimmed, entry);
  }
  if (field.formTitle?.trim()) entry.forms.add(field.formTitle.trim());
  const duplicate = entry.fields.some(
    (candidate) =>
      candidate.key === field.key && candidate.label === field.label && candidate.formTitle === field.formTitle,
  );
  if (!duplicate) entry.fields.push(field);
  if (lookupExtras) addLookupPropertyNames(entry.propertyNames, lookupExtras);
}

function toLookupReferenceInfos(
  map: Map<string, { forms: Set<string>; fields: LookupUsageField[]; propertyNames: Set<string> }>,
): LookupReferenceInfo[] {
  return [...map.entries()]
    .map(([source, entry]) => ({
      source,
      forms: [...entry.forms].sort((a, b) => a.localeCompare(b)),
      fields: entry.fields,
      propertyNames: [...entry.propertyNames],
    }))
    .sort((a, b) => a.source.localeCompare(b.source));
}

function visitDefinitionFields(
  fields: FormField[],
  map: Map<string, { forms: Set<string>; fields: LookupUsageField[]; propertyNames: Set<string> }>,
  formTitle: string,
): void {
  for (const field of fields) {
    if (field.lookup?.source) {
      pushLookupInfo(
        map,
        field.lookup.source,
        { key: field.key, label: field.label || field.key, type: field.type, formTitle },
        field.lookup as Record<string, unknown>,
      );
    }
    if (field.children?.length) visitDefinitionFields(field.children, map, formTitle);
  }
}

/** Collect lookup references and row-property hints from a common-format form definition. */
export function collectDefinitionLookupReferences(definition: FormDefinition): LookupReferenceInfo[] {
  const map = new Map<string, { forms: Set<string>; fields: LookupUsageField[]; propertyNames: Set<string> }>();
  const formTitle = definition.title ?? definition.name ?? definition.id;
  for (const section of definition.sections ?? []) {
    visitDefinitionFields(section.fields ?? [], map, formTitle);
  }
  return toLookupReferenceInfos(map);
}

interface AchieveLikeField {
  type?: string;
  props?: Record<string, unknown>;
}

interface AchieveLikeSection {
  fields?: AchieveLikeField[];
}

interface AchieveLikeForm {
  formName?: string;
  sections?: AchieveLikeSection[];
}

function visitTreeForm(
  form: AchieveLikeForm | undefined,
  subforms: Record<string, AchieveLikeForm | undefined>,
  map: Map<string, { forms: Set<string>; fields: LookupUsageField[]; propertyNames: Set<string> }>,
  visited: Set<string>,
  fallbackTitle?: string,
): void {
  if (!form) return;
  const formTitle = form.formName || fallbackTitle || "Imported form";
  for (const section of form.sections ?? []) {
    for (const field of section.fields ?? []) {
      const props = field.props ?? {};
      const lookupValue = props.lookup;
      const lookupSource = typeof lookupValue === "string" ? lookupValue.trim() : "";
      const fieldType = field.type ?? "";
      if (lookupSource && LOOKUP_FIELD_TYPES.has(fieldType)) {
        const label = typeof props.label === "string" && props.label.trim()
          ? props.label.trim()
          : typeof props.dataName === "string" && props.dataName.trim()
            ? props.dataName.trim()
            : lookupSource;
        const extras: Record<string, unknown> = { ...props };
        const crownLookup = recordValue(props.crownLookup);
        if (crownLookup) Object.assign(extras, crownLookup);
        pushLookupInfo(
          map,
          lookupSource,
          {
            key: typeof props.dataName === "string" && props.dataName.trim() ? props.dataName.trim() : lookupSource,
            label,
            type: fieldType,
            formTitle,
          },
          extras,
        );
      }
      if (fieldType === "subform") {
        const formId = typeof props.formId === "string" ? props.formId.trim() : "";
        if (formId && !visited.has(formId)) {
          visited.add(formId);
          visitTreeForm(subforms[formId], subforms, map, visited, typeof props.formName === "string" ? props.formName : undefined);
        }
      }
    }
  }
}

/** Collect lookup references and row-property hints from an imported Service Designer tree. */
export function collectTreeLookupReferences(tree: FormTree): LookupReferenceInfo[] {
  const map = new Map<string, { forms: Set<string>; fields: LookupUsageField[]; propertyNames: Set<string> }>();
  const subforms = (tree.subforms ?? {}) as unknown as Record<string, AchieveLikeForm | undefined>;
  visitTreeForm(tree.root as unknown as AchieveLikeForm, subforms, map, new Set());
  return toLookupReferenceInfos(map);
}

export function suggestMockPropertyType(name: string, contextLabels: string[] = []): MockPropertyType {
  const lower = name.trim().toLowerCase().replace(/[\s_-]+/g, " ");
  if (!lower) return "text";
  if (/(^|\s)(email|e mail|mail)(\s|$)/.test(lower)) return "email";
  if (/(phone|telephone|mobile|tel\b)/.test(lower)) return "phone";
  if (/(postcode|postal|zip\b)/.test(lower)) return "postcode";
  if (/(address|street|line ?[0-9]|addr\b)/.test(lower)) return "address";
  if (/(town|city|county|region)/.test(lower)) return "town";
  if (/(date|dob|birth|start|end|created|updated|expires?|due)/.test(lower)) return "date";
  if (/(amount|price|cost|total|count|quantity|qty|number|age|limit|ratio|percent)/.test(lower)) return "number";
  if (/(active|enabled|disabled|valid|flag|open|paid)/.test(lower)) return "boolean";
  if (/(url|link|website|href)/.test(lower)) return "url";
  if (/(description|notes?|message|comment|summary)/.test(lower)) return "sentence";
  if (/(code|ref\b|reference|key|sku|value\b)/.test(lower) || lower === "id") return "code";
  if (/(name|title|label)/.test(lower)) {
    if (lower === "label" || lower === "title") {
      const context = contextLabels.join(" ").toLowerCase();
      if (/(address|postcode|street)/.test(context)) return "address";
      if (/(email)/.test(context)) return "email";
      if (/(phone|telephone|mobile)/.test(context)) return "phone";
      if (/(date|dob|birth)/.test(context)) return "date";
      if (/(council|team|organisation|organization|provider|landlord|school|service|company)/.test(context)) {
        return "organisation";
      }
      if (/(reason|issue|type|status|category|enquiry)/.test(context)) return "text";
    }
    return "name";
  }
  return "text";
}

function slugifyLookupId(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);
  return slug || "mock-lookup";
}

export function suggestedLookupName(info: LookupReferenceInfo): string {
  const fieldLabel = info.fields
    .map((field) => field.label.trim())
    .find((label) => label && !/^auto\s*lookup\s*\d*$/i.test(label));
  const base = fieldLabel ?? info.fields[0]?.label?.trim() ?? `Lookup ${info.source.slice(0, 6)}`;
  return /lookup/i.test(base) ? base : `${base} lookup`;
}

export function createMockLookupDraft(
  info: LookupReferenceInfo,
  existingIds: Iterable<string> = [],
): MockLookupDraft {
  const name = suggestedLookupName(info);
  let id = slugifyLookupId(name);
  const taken = new Set([...existingIds].map((value) => value.trim().toLowerCase()).filter(Boolean));
  if (taken.has(id.toLowerCase())) {
    const suffix = info.source.replace(/[^a-z0-9]/gi, "").slice(0, 5).toLowerCase();
    const base = id;
    let candidate = suffix ? `${base}-${suffix}` : base;
    let counter = 2;
    while (taken.has(candidate.toLowerCase())) {
      candidate = `${base}-${suffix || "mock"}-${counter}`;
      counter += 1;
    }
    id = candidate;
  }
  const propertyNames = uniqueStrings(["label", "value", ...info.propertyNames]);
  const contextLabels = info.fields.flatMap((field) => [field.label, field.key]);
  const properties = propertyNames.map((propertyName) => ({
    name: propertyName,
    type: suggestMockPropertyType(propertyName, contextLabels),
  }));
  const usedBy = info.forms.length > 0 ? info.forms.join(", ") : info.fields.map((field) => field.label).join(", ");
  return {
    source: info.source,
    name,
    id,
    description: `Generated mock static data for imported lookup ${info.source}${usedBy ? ` (${usedBy})` : ""}.`,
    aliases: [info.source],
    fields: info.fields,
    forms: info.forms,
    properties,
    rowCount: 5,
    include: true,
  };
}
