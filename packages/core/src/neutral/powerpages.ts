import { parse as parseYaml } from "yaml";
import type {
  ConversionIssue,
  ConversionResult,
  NeutralAction,
  NeutralChoice,
  NeutralField,
  NeutralFieldType,
  NeutralFlow,
  NeutralForm,
  NeutralRoute,
  NeutralSection,
  NeutralStage,
  NeutralValidation,
} from "./types";
import {
  NEUTRAL_FORMAT,
  NEUTRAL_VERSION,
  toNeutralIdentifier,
  uniqueNeutralIdentifier,
} from "./types";
import { translateSimpleCondition } from "./powerpages-condition";

/**
 * Power Pages (Power Apps Portals / ADX Studio) ALM import.
 *
 * Accepts an unpacked portal source map (`Record<path, text>`). Basic forms
 * are `.basicform.yml` plus optional `.basicformmetadata.yml`; multistep forms
 * are `.advancedform.yml` plus `.advancedformstep.yml` and optional
 * `.advancedformstep.advancedformmetadata.yml` files. An optional
 * `entity-schema.json` companion supplies Dataverse attribute types/choices
 * that are not part of portal ALM (where a form references a Dataverse form
 * by name).
 */

export type PowerPagesFileMap = Record<string, string>;

interface PowerPagesSchemaAttribute {
  type?: string;
  displayName?: string;
  description?: string;
  options?: NeutralChoice[];
  min?: number | string;
  max?: number | string;
  maxLength?: number;
  required?: boolean;
}

interface PowerPagesSchemaEntity {
  displayName?: string;
  attributes: Record<string, PowerPagesSchemaAttribute>;
}

interface PowerPagesSchema {
  entities: Record<string, PowerPagesSchemaEntity>;
}

interface BasicFormDefinition {
  adx_entityformid?: string;
  adx_name?: string;
  adx_entityname?: string;
  adx_formname?: string;
  adx_mode?: number | string;
  adx_onsuccess?: number | string;
  adx_redirectwebpage?: string;
  adx_redirecturl?: string;
  adx_successmessage?: unknown;
  adx_submitbuttontext?: unknown;
  adx_instructions?: unknown;
  adx_captcharequired?: boolean;
  adx_showownerfields?: boolean;
  adx_showunsupportedfields?: boolean;
  [key: string]: unknown;
}

interface AdvancedFormDefinition {
  adx_webformid?: string;
  adx_name?: string;
  adx_startstep?: string;
  adx_progressindicatorenabled?: boolean;
  adx_progressindicatortype?: number | string;
  adx_progressindicatorposition?: number | string;
  adx_startnewsessiononload?: boolean;
  [key: string]: unknown;
}

interface AdvancedStepDefinition {
  adx_webformstepid?: string;
  adx_webform?: string;
  adx_name?: string;
  adx_type?: number | string;
  adx_nextstep?: string;
  adx_conditiondefaultnextstep?: string;
  adx_condition?: string;
  adx_formname?: string;
  adx_targetentitylogicalname?: string;
  adx_mode?: number | string;
  adx_entitysourcestep?: string;
  adx_tabname?: string;
  adx_successmessage?: unknown;
  adx_instructions?: unknown;
  adx_redirecturl?: string;
  adx_redirectwebpage?: string;
  adx_movepreviouspermitted?: boolean;
  [key: string]: unknown;
}

interface AdvancedStepEntry {
  step: AdvancedStepDefinition;
  path: string;
  metadata: PowerPagesRecord[];
}

type PowerPagesRecord = Record<string, unknown>;

function normalisePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.?\//, "");
}

function isRecord(value: unknown): value is PowerPagesRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim() !== "") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
  }
  return undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

/* -------------------------------------------------------------------------- */
/* Classic (standard data model) and modern (enhanced data model) record shape */
/* -------------------------------------------------------------------------- */

export type PowerPagesSchemaStyle = "classic" | "modern";

type PowerPagesRecordKind = "basicform" | "basicmetadata" | "advancedform" | "advancedstep" | "advancedmetadata";

const PRIMARY_ID_KEYS: Record<PowerPagesRecordKind, string[]> = {
  basicform: ["entityformid", "id"],
  basicmetadata: ["entityformmetadataid", "id"],
  advancedform: ["webformid", "id"],
  advancedstep: ["webformstepid", "id"],
  advancedmetadata: ["webformmetadataid", "entityformmetadataid", "id"],
};

const PRIMARY_ID_FIELD: Record<PowerPagesRecordKind, string> = {
  basicform: "adx_entityformid",
  basicmetadata: "adx_entityformmetadataid",
  advancedform: "adx_webformid",
  advancedstep: "adx_webformstepid",
  advancedmetadata: "adx_webformmetadataid",
};

/**
 * Relations changed spelling between the classic tables (`adx_webform`,
 * `adx_entityform`, `adx_webformstep`) and enhanced data model content JSON
 * (`webFormId`, `entityFormId`, `webFormStepId`). Map both onto the classic
 * relation fields so the rest of the converter has one canonical shape.
 */
const RELATION_ALIASES: Record<PowerPagesRecordKind, Record<string, string>> = {
  basicform: {},
  basicmetadata: {
    entityform: "entityform",
    entityformid: "entityform",
    basicform: "entityform",
    basicformid: "entityform",
    formid: "entityform",
  },
  advancedform: {},
  advancedstep: {
    webform: "webform",
    webformid: "webform",
    advancedform: "webform",
    advancedformid: "webform",
  },
  advancedmetadata: {
    webformstep: "webformstep",
    webformstepid: "webformstep",
    advancedformstep: "webformstep",
    advancedformstepid: "webformstep",
    stepid: "webformstep",
    step: "webformstep",
  },
};

function normaliseKey(key: string): string {
  return key.replace(/^adx_/i, "").replace(/[^A-Za-z0-9]/g, "").toLowerCase();
}

/** Parse an embedded `content` object or JSON string from an enhanced-data-model record. */
function unwrapContent(raw: PowerPagesRecord): PowerPagesRecord {
  const source: PowerPagesRecord = {};
  const content = raw.content;
  if (isRecord(content)) Object.assign(source, content);
  else if (typeof content === "string" && content.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(content) as unknown;
      if (isRecord(parsed)) Object.assign(source, parsed);
    } catch {
      // Leave malformed content untouched; the raw record is preserved for callers.
    }
  }
  for (const [key, value] of Object.entries(raw)) {
    if (key.toLowerCase() !== "content") source[key] = value;
  }
  return source;
}

/**
 * Convert either classic `adx_*` YAML or a modern enhanced-data-model record
 * (flat `id`/`name`/content properties, optionally wrapped in a `content`
 * object or JSON string) into the canonical `adx_*` shape used internally.
 */
function normalisePowerPagesRecord(raw: PowerPagesRecord, kind: PowerPagesRecordKind): PowerPagesRecord {
  const source = unwrapContent(raw);
  const output: PowerPagesRecord = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || value === null) continue;
    const norm = normaliseKey(key);
    if (!norm) continue;
    if (PRIMARY_ID_KEYS[kind].includes(norm)) {
      if (output[PRIMARY_ID_FIELD[kind]] === undefined || output[PRIMARY_ID_FIELD[kind]] === "") output[PRIMARY_ID_FIELD[kind]] = value;
      continue;
    }
    const relation = RELATION_ALIASES[kind][norm];
    if (relation) {
      if (output[`adx_${relation}`] === undefined || output[`adx_${relation}`] === "" || output[`adx_${relation}`] === null) {
        output[`adx_${relation}`] = value;
      }
      continue;
    }
    // Both classic columns and modern content properties use the same
    // lowercase suffix once the `adx_` prefix and separators are removed.
    if (output[`adx_${norm}`] === undefined) output[`adx_${norm}`] = value;
  }
  return output;
}

function recordKeyMatches(key: string, names: string[]): boolean {
  const norm = normaliseKey(key);
  return names.includes(norm);
}

function extractNestedRecords(raw: PowerPagesRecord, names: string[]): PowerPagesRecord[] {
  const nested: PowerPagesRecord[] = [];
  const source = unwrapContent(raw);
  for (const [key, value] of Object.entries(source)) {
    if (!Array.isArray(value)) continue;
    if (!recordKeyMatches(key, names)) continue;
    for (const item of value) if (isRecord(item)) nested.push(item);
  }
  return nested;
}

function metadataRowsFromNested(raw: PowerPagesRecord, kind: "basicmetadata" | "advancedmetadata", parent: Record<string, unknown>): PowerPagesRecord[] {
  const rows = extractNestedRecords(raw, ["basicformmetadata", "advancedformmetadata", "formmetadata", "metadata"]);
  return rows.map((row) => ({ ...normalisePowerPagesRecord(row, kind), ...parent }));
}

function folderOf(path: string): string {
  const normalised = normalisePath(path);
  const index = normalised.lastIndexOf("/");
  return index < 0 ? "" : normalised.slice(0, index);
}

function stepTypeNumber(value: unknown): number | undefined {
  const numeric = asNumber(value);
  if (numeric !== undefined) return numeric;
  const name = asString(value)?.toLowerCase().replace(/[\s_-]/g, "");
  switch (name) {
    case "condition":
      return 100000000;
    case "loadform":
      return 100000001;
    case "loadtab":
      return 100000002;
    case "redirect":
      return 100000003;
    case "loadusercontrol":
      return 100000004;
    default:
      return undefined;
  }
}

function metadataTypeNumber(value: unknown): number | undefined {
  const numeric = asNumber(value);
  if (numeric !== undefined) return numeric;
  const name = asString(value)?.toLowerCase().replace(/[\s_-]/g, "");
  switch (name) {
    case "attribute":
    case "attributemetadata":
      return 100000000;
    case "section":
    case "sectionmetadata":
      return 100000001;
    case "tab":
    case "tabmetadata":
      return 100000002;
    case "subgrid":
    case "subgridmetadata":
      return 100000003;
    case "notes":
    case "notesmetadata":
      return 100000004;
    default:
      return undefined;
  }
}

function isAttributeMetadataRow(row: PowerPagesRecord): boolean {
  if (metadataTypeNumber(row.adx_type) === 100000000) return true;
  return row.adx_type === undefined && asString(row.adx_attributelogicalname) !== undefined;
}

/** Extract the English (or first) string from Power Pages localized JSON text. */
function localised(value: unknown): string | undefined {
  let parsed: unknown = value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return undefined;
    if (trimmed.startsWith("[") || trimmed.startsWith("{") || trimmed.startsWith('"')) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return value;
      }
    } else {
      return value;
    }
  }
  if (typeof parsed === "string") return parsed;
  if (Array.isArray(parsed)) {
    const records = parsed.filter(isRecord);
    const english = records.find((entry) => Number(entry.LCID) === 1033);
    const chosen = english ?? records[0];
    if (chosen) {
      const text = chosen.Value ?? chosen.value ?? chosen.Text ?? chosen.text;
      if (typeof text === "string") return text;
    }
    const strings = parsed.filter((entry): entry is string => typeof entry === "string");
    if (strings.length) return strings[0];
  }
  if (isRecord(parsed)) {
    const text = parsed.Value ?? parsed.value;
    if (typeof text === "string") return text;
  }
  return undefined;
}

function parseYamlContent<const T>(content: string, path: string, issues: ConversionIssue[], fallback: T): T {
  try {
    const parsed = parseYaml(content) as unknown;
    if (parsed === null || parsed === undefined) return fallback;
    return parsed as T;
  } catch (error) {
    issues.push({
      severity: "warning",
      code: "powerpages-yaml-invalid",
      message: `Could not parse ${path}: ${error instanceof Error ? error.message : String(error)}`,
      path,
    });
    return fallback;
  }
}

function normaliseSchema(raw: unknown): PowerPagesSchema | undefined {
  if (!isRecord(raw)) return undefined;
  const source = isRecord(raw.entities) ? raw.entities : raw;
  const entities: Record<string, PowerPagesSchemaEntity> = {};
  for (const [entityName, entityValue] of Object.entries(source)) {
    if (!isRecord(entityValue)) continue;
    const rawAttributes = isRecord(entityValue.attributes) ? entityValue.attributes : Array.isArray(entityValue.attributes) ? entityValue.attributes : {};
    const attributes: Record<string, PowerPagesSchemaAttribute> = {};
    const addAttribute = (name: string, value: unknown): void => {
      if (!isRecord(value)) return;
      const rawOptions = value.options ?? value.choices;
      const options: NeutralChoice[] = [];
      const optionEntries = Array.isArray(rawOptions)
        ? rawOptions
        : isRecord(rawOptions)
          ? Object.entries(rawOptions).map(([optionValue, optionLabel]) => ({ value: optionValue, label: optionLabel }))
          : [];
      for (const option of optionEntries) {
        if (Array.isArray(option) && option.length >= 1) {
          const valueText = String(option[0] ?? "");
          options.push({ value: valueText, label: String(option[1] ?? valueText) });
        } else if (isRecord(option)) {
          const valueText = String(option.value ?? option.id ?? "");
          if (valueText !== "") options.push({ value: valueText, label: String(option.label ?? option.text ?? valueText) });
        }
      }
      attributes[toNeutralIdentifier(name)] = {
        type: asString(value.type ?? value.Type ?? value.attributetype),
        displayName: asString(value.displayName ?? value.DisplayName ?? value.label),
        description: asString(value.description ?? value.Description),
        ...(options.length ? { options } : {}),
        min: (value.min ?? value.MinValue) as number | string | undefined,
        max: (value.max ?? value.MaxValue) as number | string | undefined,
        maxLength: asNumber(value.maxLength ?? value.MaxLength),
        required: asBoolean(value.required),
      };
    };
    if (Array.isArray(rawAttributes)) {
      for (const attr of rawAttributes) {
        if (isRecord(attr)) addAttribute(asString(attr.logicalName ?? attr.name ?? attr.logicalname) ?? "", attr);
      }
    } else {
      for (const [attrName, attrValue] of Object.entries(rawAttributes)) addAttribute(attrName, attrValue);
    }
    entities[entityName.toLowerCase()] = { displayName: asString(entityValue.displayName), attributes };
  }
  return { entities };
}

function loadSchema(files: PowerPagesFileMap, issues: ConversionIssue[]): PowerPagesSchema | undefined {
  for (const [rawPath, content] of Object.entries(files)) {
    const path = normalisePath(rawPath);
    if (!/\.json$/i.test(path) || !/(entity.*schema|schema.*entity|dataverse.*schema|entity-schema)/i.test(path)) continue;
    try {
      return normaliseSchema(JSON.parse(content));
    } catch (error) {
      issues.push({
        severity: "warning",
        code: "powerpages-schema-invalid",
        message: `Could not parse Power Pages entity schema ${path}: ${error instanceof Error ? error.message : String(error)}`,
        path,
      });
    }
  }
  return undefined;
}

const ATTRIBUTE_LABELS: Record<string, string> = {
  firstname: "First name",
  lastname: "Last name",
  fullname: "Full name",
  emailaddress1: "Email address",
  emailaddress2: "Email address 2",
  emailaddress3: "Email address 3",
  telephone1: "Telephone",
  telephone2: "Telephone 2",
  telephone3: "Telephone 3",
  mobilephone: "Mobile phone",
  address1_line1: "Address line 1",
  address1_line2: "Address line 2",
  address1_city: "Town or city",
  address1_stateorprovince: "County or state",
  address1_postalcode: "Postcode",
  address1_country: "Country",
  birthdate: "Date of birth",
  description: "Description",
  title: "Title",
  subject: "Subject",
  ticketnumber: "Ticket number",
  incidentid: "Case",
  customerid: "Customer",
  parentcustomerid: "Company or organisation",
  prioritycode: "Priority",
  caseorigincode: "Case origin",
  statecode: "Status",
  statuscode: "Status reason",
  createdon: "Created on",
  modifiedon: "Modified on",
  ownerid: "Owner",
  productid: "Product",
  quantity: "Quantity",
  priceperunit: "Price per unit",
  totalamount: "Total amount",
};

function prettifyAttribute(logicalName: string): string {
  const lower = logicalName.toLowerCase();
  if (ATTRIBUTE_LABELS[lower]) return ATTRIBUTE_LABELS[lower]!;
  let name = lower.replace(/^[a-z0-9]{2,6}_/, "");
  if (ATTRIBUTE_LABELS[name]) return ATTRIBUTE_LABELS[name]!;
  name = name.replace(/_/g, " ").replace(/([a-z])([0-9]+)$/, "$1 $2").trim();
  if (!name) return logicalName;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function inferFieldType(logicalName: string, schemaAttribute?: PowerPagesSchemaAttribute): { type: NeutralFieldType; options?: NeutralChoice[]; multiple?: boolean } {
  const schemaType = schemaAttribute?.type?.toLowerCase();
  if (schemaType) {
    if (schemaAttribute?.options?.length && /multi/.test(schemaType)) return { type: "checkboxes", options: schemaAttribute.options };
    if (schemaAttribute?.options?.length) return { type: "select", options: schemaAttribute.options };
    if (["string", "text"].includes(schemaType)) return { type: "text" };
    if (["memo", "multilinetext", "textarea"].includes(schemaType)) return { type: "textarea" };
    if (["integer", "bigint", "decimal", "double", "money", "number", "float"].includes(schemaType)) return { type: "number" };
    if (["datetime", "dateandtime", "timestamp"].includes(schemaType)) return { type: "datetime" };
    if (["date", "dateonly"].includes(schemaType)) return { type: "date" };
    if (["boolean", "bool", "twostate"].includes(schemaType)) return { type: "checkbox" };
    if (["picklist", "optionset", "state", "status"].includes(schemaType)) return { type: "select", options: schemaAttribute?.options };
    if (["multiselectpicklist", "multiselect"].includes(schemaType)) return { type: "checkboxes", options: schemaAttribute?.options, multiple: true };
    if (["lookup", "customer", "owner", "uniqueidentifier", "entityreference"].includes(schemaType)) return { type: "lookup" };
    if (["file", "image"].includes(schemaType)) return { type: "file" };
  }
  const lower = logicalName.toLowerCase();
  if (/(email|mail)/.test(lower)) return { type: "text" };
  if (/(phone|telephone|mobile)/.test(lower)) return { type: "text" };
  if (/(description|memo|notes?|comments?|body|message|details|reason|summary|instructions)/.test(lower)) return { type: "textarea" };
  if (/(datetime|timestamp)/.test(lower)) return { type: "datetime" };
  if (/(date|birth|dob|deadline)/.test(lower)) return { type: "date" };
  if (/^(is|has|agree|consent|optin)|(flag|consent|agree)$/.test(lower)) return { type: "checkbox" };
  if (/(lookup|contactid|accountid|customerid|parentid|ownerid|productid|incidentid)$/.test(lower) || /_?id$/.test(lower) && !/(valid|paid|guide)/.test(lower)) return { type: "lookup" };
  if (/(amount|price|cost|fee|total|quantity|qty|count|number|age|score|rating|budget)/.test(lower)) return { type: "number" };
  return { type: "text" };
}

function metadataRowsFor(rows: PowerPagesRecord[], key: "adx_entityform" | "adx_webformstep" | "adx_entityformforcreate", id: string): PowerPagesRecord[] {
  const matches = rows.filter((row) => asString(row[key]) === id);
  if (key === "adx_entityform") {
    const createMatches = rows.filter((row) => asString(row.adx_entityformforcreate) === id && !matches.includes(row));
    return [...matches, ...createMatches];
  }
  return matches;
}

function buildFieldsFromMetadata(
  rows: PowerPagesRecord[],
  entityLogicalName: string | undefined,
  schema: PowerPagesSchema | undefined,
  issues: ConversionIssue[],
  path: string,
): NeutralField[] {
  const entitySchema = entityLogicalName ? schema?.entities[entityLogicalName.toLowerCase()] : undefined;
  const attributeRows = rows.filter(isAttributeMetadataRow);
  const usedKeys = new Set<string>();
  const fields: NeutralField[] = [];

  const buildField = (logicalName: string, row: PowerPagesRecord | undefined): NeutralField => {
    const schemaAttribute = entitySchema?.attributes[toNeutralIdentifier(logicalName)];
    const inferred = inferFieldType(logicalName, schemaAttribute);
    const key = uniqueNeutralIdentifier(logicalName, usedKeys, "field");
    const label =
      localised(row?.adx_label) ??
      schemaAttribute?.displayName ??
      prettifyAttribute(logicalName);
    const neutral: NeutralField = { key, type: inferred.type, label };
    if (inferred.options?.length) neutral.options = inferred.options;
    if (inferred.multiple) neutral.multiple = true;
    if (schema?.entities && !schemaAttribute) {
      // No companion schema: attribute type was inferred from its logical name.
    }
    const required = asBoolean(row?.adx_fieldisrequired) === true || schemaAttribute?.required === true;
    if (required) {
      neutral.required = true;
      const requiredMessage = localised(row?.adx_requiredfieldvalidationerrormessage);
      if (requiredMessage) neutral.requiredMessage = requiredMessage;
    }
    if (asBoolean(row?.adx_fieldisreadonly) === true) neutral.readOnly = true;
    if (asBoolean(row?.adx_showonform) === false) neutral.hidden = true;

    const description = localised(row?.adx_description) ?? (asBoolean(row?.adx_useattributedescriptionproperty) ? schemaAttribute?.description : undefined);
    if (description && description.trim() !== "") neutral.hint = description;

    const prepopulateValue = row?.adx_prepopulatevalue;
    if (prepopulateValue !== undefined && prepopulateValue !== null && prepopulateValue !== "") {
      neutral.defaultValue = prepopulateValue;
    } else if (Number(row?.adx_prepopulatetype) === 100000001) {
      neutral.extensions = { ...(neutral.extensions ?? {}), powerPages: { ...((neutral.extensions?.powerPages as PowerPagesRecord | undefined) ?? {}), prepopulate: "today" } };
    }
    if (asBoolean(row?.adx_ignoredefaultvalue) === true) {
      neutral.extensions = { ...(neutral.extensions ?? {}), powerPages: { ...((neutral.extensions?.powerPages as PowerPagesRecord | undefined) ?? {}), ignoreDefaultValue: true } };
    }

    const validation: NeutralValidation = {};
    const pattern = asString(row?.adx_validationregularexpression);
    if (pattern) {
      validation.pattern = pattern;
      const message = localised(row?.adx_validationregularexpressionerrormessage);
      if (message) validation.patternMessage = message;
    } else if (/(email|mail)/.test(logicalName.toLowerCase())) {
      validation.pattern = "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$";
      validation.patternMessage = "Enter a valid email address";
    }
    const regexMessage = localised(row?.adx_validationerrormessage);
    if (regexMessage && validation.pattern) validation.patternMessage = validation.patternMessage ?? regexMessage;
    if (schemaAttribute?.maxLength !== undefined) {
      validation.maxLength = schemaAttribute.maxLength;
      const maxMsg = localised(row?.adx_maxlengthvalidationerrormessage);
      if (maxMsg) validation.maxLengthMessage = maxMsg;
    }
    if (inferred.type === "number") {
      if (schemaAttribute?.min !== undefined && schemaAttribute.min !== "") {
        validation.min = schemaAttribute.min;
        const minMsg = localised(row?.adx_rangevalidationerrormessage);
        if (minMsg) validation.minMessage = minMsg;
      }
      if (schemaAttribute?.max !== undefined && schemaAttribute.max !== "") {
        validation.max = schemaAttribute.max;
        const maxMsg = localised(row?.adx_rangevalidationerrormessage);
        if (maxMsg) validation.maxMessage = maxMsg;
      }
    }
    if (Object.keys(validation).length) neutral.validation = validation;

    const rangeMessage = localised(row?.adx_rangevalidationerrormessage);
    const onSave = {
      setOnSave: asBoolean(row?.adx_setvalueonsave),
      onSaveType: row?.adx_onsavetype,
      onSaveValue: row?.adx_onsavevalue,
      onSaveFromAttribute: row?.adx_onsavefromattribute,
      prepopulateFromAttribute: row?.adx_prepopulatefromattribute,
      prepopulateType: row?.adx_prepopulatetype,
      controlStyle: row?.adx_controlstyle,
      cssClass: row?.adx_cssclass,
      ...(rangeMessage ? { rangeValidationMessage: rangeMessage } : {}),
    };
    neutral.extensions = {
      ...(neutral.extensions ?? {}),
      powerPages: {
        ...((neutral.extensions?.powerPages as PowerPagesRecord | undefined) ?? {}),
        attribute: logicalName,
        ...Object.fromEntries(Object.entries(onSave).filter(([, value]) => value !== undefined && value !== null && value !== "")),
      },
    };
    return neutral;
  };

  if (attributeRows.length > 0) {
    for (const [index, row] of attributeRows.entries()) {
      const logicalName = asString(row.adx_attributelogicalname);
      if (!logicalName) {
        issues.push({ severity: "warning", code: "powerpages-metadata-missing-attribute", message: `Form metadata row ${index + 1} has no attribute logical name.`, path });
        continue;
      }
      fields.push(buildField(logicalName, row));
    }
  } else if (entitySchema) {
    for (const logicalName of Object.keys(entitySchema.attributes)) {
      fields.push(buildField(logicalName, undefined));
    }
    if (fields.length > 0) {
      issues.push({
        severity: "warning",
        code: "powerpages-fields-from-schema",
        message: `No ${path} metadata files were supplied for ${entityLogicalName ?? "the target entity"}; fields were inferred from the companion entity schema.`,
        path,
      });
    }
  }
  return fields;
}

function successActionMessage(form: BasicFormDefinition | undefined): string | undefined {
  return localised(form?.adx_successmessage);
}

function submitLabel(form: BasicFormDefinition | undefined): string {
  return localised(form?.adx_submitbuttontext) ?? "Submit";
}

function collectMetadataFiles(
  files: PowerPagesFileMap,
  kind: "basicformmetadata" | "advancedformmetadata",
  issues: ConversionIssue[],
): Array<{ path: string; rows: PowerPagesRecord[] }> {
  const result: Array<{ path: string; rows: PowerPagesRecord[] }> = [];
  const recordKind = kind === "basicformmetadata" ? "basicmetadata" : "advancedmetadata";
  for (const [rawPath, content] of Object.entries(files)) {
    const path = normalisePath(rawPath);
    if (!path.toLowerCase().endsWith(`.${kind}.yml`) && !path.toLowerCase().endsWith(`.${kind}.yaml`)) continue;
    const parsed = parseYamlContent<unknown>(content, path, issues, []);
    const rawRows = Array.isArray(parsed) ? parsed.filter(isRecord) : isRecord(parsed) ? [parsed] : [];
    result.push({ path, rows: rawRows.map((row) => normalisePowerPagesRecord(row, recordKind)) });
  }
  return result;
}

function addSuccessActions(
  form: BasicFormDefinition,
  actions: NeutralAction[],
  submission: NonNullable<NeutralForm["submission"]>,
): void {
  const message = localised(form.adx_successmessage);
  if (message) {
    submission.message = message;
    actions.push({ id: "powerpages-success-message", type: "message", title: "Show success message", config: { message } });
  }
  const redirectUrl = asString(form.adx_redirecturl);
  const redirectWebpage = asString(form.adx_redirectwebpage);
  if (redirectUrl || redirectWebpage) {
    const config = { url: redirectUrl, webpageId: redirectWebpage, appendEntityId: form.adx_redirecturlappendentityidquerystring };
    if (redirectUrl) submission.redirectUrl = redirectUrl;
    actions.push({ id: "powerpages-success-redirect", type: "redirect", title: "Redirect after submission", config });
  }
}

function baseMetadataExtensions(
  files: PowerPagesFileMap,
  sourcePath: string,
  targetEntity: string | undefined,
  formName: string | undefined,
  extra: PowerPagesRecord,
): Record<string, unknown> {
  return {
    powerPages: {
      sourcePath,
      targetEntity,
      formName,
      packageFiles: Object.keys(files).map(normalisePath).sort(),
      ...extra,
    },
  };
}

function convertBasicForm(
  form: BasicFormDefinition,
  rows: PowerPagesRecord[],
  schema: PowerPagesSchema | undefined,
  files: PowerPagesFileMap,
  sourcePath: string,
  issues: ConversionIssue[],
  options: { sourceUrl?: string; retrievedAt?: string },
): ConversionResult<NeutralForm> {
  const name = asString(form.adx_name) ?? "Power Pages form";
  const id = asString(form.adx_entityformid) ?? toNeutralIdentifier(name, "powerpages_form");
  const targetEntity = asString(form.adx_entityname);
  const formName = asString(form.adx_formname);
  const fields = buildFieldsFromMetadata(rows, targetEntity, schema, issues, sourcePath);
  const sectionId = "form";
  const section: NeutralSection = {
    id: sectionId,
    title: name,
    fields,
    extensions: {
      powerPages: {
        kind: "basicform",
        entityFormId: id,
        targetEntity,
        formName,
        metadata: rows.filter((row) => !isAttributeMetadataRow(row)),
      },
    },
  };
  const instructions = localised(form.adx_instructions);
  if (instructions) section.description = instructions;

  const actions: NeutralAction[] = [];
  const submission: NonNullable<NeutralForm["submission"]> = {
    continueLabel: submitLabel(form),
  };
  addSuccessActions(form, actions, submission);
  if (!submission.message) submission.message = `Thank you for submitting ${name}.`;
  const flowStages: NeutralStage[] = [
    {
      id: "form",
      title: name,
      type: "form",
      sectionId,
      next: "confirmation",
      layout: { x: 80, y: 120 },
      extensions: {
        powerPages: {
          entityFormId: id,
          targetEntity,
          formName,
          mode: form.adx_mode,
          captchaRequired: form.adx_captcharequired,
          showOwnerFields: form.adx_showownerfields,
          showUnsupportedFields: form.adx_showunsupportedfields,
        },
      },
    },
    {
      id: "confirmation",
      title: "Confirmation",
      type: "confirmation",
      next: null,
      actions,
      layout: { x: 360, y: 120 },
    },
  ];
  const flow: NeutralFlow = {
    id: `${id}-flow`,
    name: `${name} flow`,
    start: "form",
    stages: flowStages,
    metadata: { sourceVendor: "powerpages", kind: "basicform" },
  };
  const formNeutral: NeutralForm = {
    format: NEUTRAL_FORMAT,
    version: NEUTRAL_VERSION,
    id,
    name,
    title: name,
    sections: [section],
    submission,
    flow,
    metadata: {
      source: {
        vendor: "powerpages",
        formId: id,
        formName: name,
        sourceUrl: options.sourceUrl,
        retrievedAt: options.retrievedAt,
      },
      extensions: baseMetadataExtensions(files, sourcePath, targetEntity, formName, {
        kind: "basicform",
        entityFormId: id,
        mode: form.adx_mode,
        onSuccess: form.adx_onsuccess,
        captchaRequired: form.adx_captcharequired,
        sectionMetadata: rows.filter((row) => [100000001, 100000002].includes(metadataTypeNumber(row.adx_type) ?? -1)),
        nonFieldMetadata: rows.filter((row) => ![100000000, 100000001, 100000002].includes(metadataTypeNumber(row.adx_type) ?? -1)),
      }),
      ...(issues.length ? { conversion: issues } : {}),
    },
  };
  return { form: formNeutral, sourceFormat: "powerpages", issues };
}

function stepTypeName(type: number | undefined): string {
  switch (type) {    case 100000000:
      return "condition";
    case 100000001:
      return "load_form";
    case 100000002:
      return "load_tab";
    case 100000003:
      return "redirect";
    case 100000004:
      return "load_user_control";
    default:
      return "unknown";
  }
}

function convertAdvancedForm(
  form: AdvancedFormDefinition,
  stepEntries: AdvancedStepEntry[],
  metadata: Array<{ path: string; rows: PowerPagesRecord[] }>,
  schema: PowerPagesSchema | undefined,
  files: PowerPagesFileMap,
  sourcePath: string,
  issues: ConversionIssue[],
  options: { sourceUrl?: string; retrievedAt?: string },
): ConversionResult<NeutralForm> {
  const name = asString(form.adx_name) ?? "Power Pages multistep form";
  const formId = asString(form.adx_webformid) ?? toNeutralIdentifier(name, "powerpages_multistep");
  const formFolder = folderOf(sourcePath);
  const formEntries = stepEntries.filter((entry) => {
    const ref = asString(entry.step.adx_webform);
    if (ref) return ref === formId;
    // Enhanced data model exports can nest steps under the form folder without
    // repeating the parent id; infer the parent from the folder layout.
    return formFolder !== "" && folderOf(entry.path).startsWith(formFolder);
  });
  const formSteps = formEntries.map((entry) => entry.step);
  const entryByStep = new Map(formEntries.map((entry) => [entry.step, entry]));
  if (formSteps.length === 0) {
    issues.push({ severity: "warning", code: "powerpages-steps-missing", message: `No steps were found for multistep form ${formId}.`, path: sourcePath });
  }
  const allMetadata = metadata.flatMap((entry) => entry.rows);
  const metadataForStep = (entry: AdvancedStepEntry, rawId: string): PowerPagesRecord[] => {
    const collected = [...entry.metadata, ...metadataRowsFor(allMetadata, "adx_webformstep", rawId)];
    if (entry.path.toLowerCase().endsWith(".advancedformstep.yml")) {
      // Modern metadata files sometimes omit the parent lookup; associate
      // unowned rows in the same step folder with that step.
      for (const file of metadata) {
        if (folderOf(file.path) !== folderOf(entry.path) && folderOf(file.path) !== folderOf(sourcePath)) continue;
        for (const row of file.rows) {
          if (!asString(row.adx_webformstep) && !collected.includes(row)) collected.push(row);
        }
      }
    }
    return collected;
  };
  const usedStageIds = new Set<string>();
  const usedSectionIds = new Set<string>();
  const rawStepToStage = new Map<string, string>();
  const idByRawStep = new Map<string, string>();
  const sections: NeutralSection[] = [];
  const stageDrafts: Array<{ step: AdvancedStepDefinition; stageId: string; sectionId?: string; stage: NeutralStage }> = [];

  const resolveNext = (rawNext: string | undefined, sourceName: string): string | null => {
    if (!rawNext) return null;
    const target = idByRawStep.get(rawNext);
    if (!target) {
      issues.push({
        severity: "warning",
        code: "powerpages-next-step-missing",
        message: `Step "${sourceName}" references missing next step ${rawNext}.`,
        path: sourcePath,
      });
      return null;
    }
    return target;
  };

  // Pass 1: assign stable stage ids, sections and fields.
  for (const step of formSteps) {
    const rawName = asString(step.adx_name) ?? asString(step.adx_webformstepid) ?? "Step";
    const rawId = asString(step.adx_webformstepid) ?? rawName;
    let stageId = uniqueNeutralIdentifier(rawName, usedStageIds, "stage");
    stageId = `stage-${stageId}`;
    if (idByRawStep.has(rawId)) {
      issues.push({ severity: "warning", code: "powerpages-duplicate-step-id", message: `Duplicate step id ${rawId} for "${rawName}".`, path: sourcePath });
      continue;
    }
    idByRawStep.set(rawId, stageId);
    rawStepToStage.set(stageId, rawId);
    const typeNumber = stepTypeNumber(step.adx_type);
    const typeName = stepTypeName(typeNumber);
    const title = asString(step.adx_name) ?? "Step";
    const entry = entryByStep.get(step);
    let sectionId: string | undefined;
    let stage: NeutralStage;
    const stepMeta = entry ? metadataForStep(entry, rawId) : metadataRowsFor(allMetadata, "adx_webformstep", rawId);
    const stepPath = entry ? folderOf(entry.path) : folderOf(sourcePath);
    if (typeNumber === 100000001 || typeNumber === 100000002 || typeNumber === undefined) {
      // Load Form / Load Tab (both display a Dataverse form; older exports omit adx_type).
      const targetEntity = asString(step.adx_targetentitylogicalname);
      const fields = buildFieldsFromMetadata(stepMeta, targetEntity, schema, issues, `${stepPath}/step:${title}`);
      let base = toNeutralIdentifier(`step_${rawName}`, "step");
      let candidate = base;
      let suffix = 2;
      while (usedSectionIds.has(candidate)) {
        candidate = `${base}_${suffix}`;
        suffix += 1;
      }
      usedSectionIds.add(candidate);
      base = candidate;
      sectionId = base;
      const section: NeutralSection = {
        id: sectionId,
        title,
        fields,
        extensions: {
          powerPages: {
            kind: "advanced_step",
            stepId: rawId,
            stepType: typeName,
            targetEntity,
            formName: asString(step.adx_formname),
            tabName: asString(step.adx_tabname),
            metadata: stepMeta.filter((row) => !isAttributeMetadataRow(row)),
          },
        },
      };
      const instructions = localised(step.adx_instructions);
      if (instructions) section.description = instructions;
      sections.push(section);
      const actions: NeutralAction[] = [];
      const successMessage = localised(step.adx_successmessage);
      if (successMessage) {
        actions.push({ id: `powerpages-step-message-${rawId}`, type: "message", title: `${title} success message`, config: { message: successMessage } });
      }
      const redirectUrl = asString(step.adx_redirecturl);
      const redirectWebpage = asString(step.adx_redirectwebpage);
      if (redirectUrl || redirectWebpage) {
        actions.push({ id: `powerpages-step-redirect-${rawId}`, type: "redirect", title: `${title} redirect`, config: { url: redirectUrl, webpageId: redirectWebpage } });
      }
      stage = {
        id: stageId,
        title,
        type: "form",
        sectionId,
        next: null,
        ...(actions.length ? { actions } : {}),
        config: {
          source: "powerpages",
          stepId: rawId,
          stepType: typeNumber === undefined ? "form" : typeName,
          formName: asString(step.adx_formname),
          targetEntity,
          entitySourceStep: asString(step.adx_entitysourcestep),
          mode: step.adx_mode,
          tabName: asString(step.adx_tabname),
          movePreviousPermitted: step.adx_movepreviouspermitted,
          instructions: instructions ?? undefined,
        },
      };
    } else if (typeNumber === 100000000) {
      const rawCondition = asString(step.adx_condition) ?? "";
      const translated = translateSimpleCondition(rawCondition, `${stepPath}/${title}.adx_condition`);
      issues.push(...translated.issues);
      const expression = translated.expression;
      if (!expression && rawCondition) {
        issues.push({
          severity: "warning",
          code: "powerpages-condition-untranslated",
          message: `Condition step "${title}" uses syntax outside the supported subset; the true branch is disabled and the raw condition is preserved.`,
          path: `${stepPath}/${title}`,
        });
      }
      stage = {
        id: stageId,
        title,
        type: "condition",
        condition: expression ?? "false",
        routes: [],
        next: null,
        layout: { x: 80, y: 120 },
        extensions: {
          powerPages: {
            stepId: rawId,
            stepType: "condition",
            rawCondition,
            rawNextStep: step.adx_nextstep,
            rawDefaultNextStep: step.adx_conditiondefaultnextstep,
            entitySourceStep: step.adx_entitysourcestep,
            mode: step.adx_mode,
            targetEntity: asString(step.adx_targetentitylogicalname),
          },
        },
      };
      stageDrafts.push({ step, stageId, stage });
      continue;
    } else if (typeNumber === 100000003) {
      const redirectUrl = asString(step.adx_redirecturl);
      const redirectWebpage = asString(step.adx_redirectwebpage);
      stage = {
        id: stageId,
        title,
        type: "redirect",
        next: null,
        actions: [
          {
            id: `powerpages-redirect-${rawId}`,
            type: "redirect",
            title: `Redirect: ${title}`,
            config: {
              url: redirectUrl,
              webpageId: redirectWebpage,
              appendEntityIdQueryString: step.adx_redirecturlappendentityidquerystring,
              customQueryString: step.adx_redirecturlcustomquerystring,
              queryStringAttribute: step.adx_redirecturlquerystringattribute,
              queryStringParameterName: step.adx_redirecturlquerystringattributeparamname,
              queryStringName: step.adx_redirecturlquerystringname,
            },
          },
        ],
        layout: { x: 80, y: 120 },
        extensions: { powerPages: { stepId: rawId, stepType: "redirect" } },
      };
    } else {
      issues.push({
        severity: "warning",
        code: "powerpages-step-type-unsupported",
        message: `Multistep form step "${title}" has an unsupported or retired type (${String(step.adx_type)}); it is preserved as an action stage.`,
        path: `${stepPath}/${title}`,
      });
      stage = {
        id: stageId,
        title,
        type: "action",
        next: null,
        layout: { x: 80, y: 120 },
        extensions: { powerPages: { stepId: rawId, stepType: typeName, raw: step } },
      };
    }
    stageDrafts.push({ step, stageId, sectionId, stage });
  }

  // Pass 2: wire routes after all stage ids are known.
  const stages: NeutralStage[] = [];
  const stageOrder = stageDrafts.map((draft) => draft.stage);
  for (const [index, draft] of stageDrafts.entries()) {
    const step = draft.step;
    const stage = draft.stage;
    stage.layout = { x: 80 + index * 300, y: 120 };
    stage.next = resolveNext(asString(step.adx_nextstep), stage.title);
    if (stage.type === "condition") {
      const trueTarget = resolveNext(asString(step.adx_nextstep), stage.title);
      const falseTarget = resolveNext(asString(step.adx_conditiondefaultnextstep), stage.title);
      const routes: NeutralRoute[] = [];
      const rawCondition = asString(step.adx_condition) ?? "";
      if (trueTarget) {
        routes.push({
          id: `true-${draft.stageId}`,
          when: stage.condition ?? "false",
          next: trueTarget,
          label: rawCondition ? `Yes: ${rawCondition}` : "Yes",
        });
      }
      if (falseTarget) {
        routes.push({ id: `false-${draft.stageId}`, next: falseTarget, label: "No" });
      }
      stage.routes = routes;
      stage.next = null;
    } else if (stage.type === "redirect" || stage.type === "action") {
      stage.next = resolveNext(asString(step.adx_nextstep), stage.title);
    } else {
      // A Load Form/Load Tab step with no Next Step ends the form and hands over to confirmation.
      stage.next = resolveNext(asString(step.adx_nextstep), stage.title) ?? "confirmation";
    }
    stages.push(stage);
  }
  void stageOrder;

  const startRaw = asString(form.adx_startstep);
  const startStage = startRaw ? idByRawStep.get(startRaw) : stageDrafts[0]?.stageId;
  if (startRaw && !startStage) {
    issues.push({ severity: "warning", code: "powerpages-start-step-missing", message: `Multistep form start step ${startRaw} is not present in the package.`, path: sourcePath });
  }
  const start = startStage ?? stageDrafts[0]?.stageId ?? "confirmation";
  const successMessages = formSteps.map((step) => localised(step.adx_successmessage)).filter((value): value is string => Boolean(value));
  stages.push({
    id: "confirmation",
    title: "Confirmation",
    type: "confirmation",
    next: null,
    layout: { x: 80 + stageDrafts.length * 300, y: 120 },
  });
  const flow: NeutralFlow = {
    id: `${formId}-flow`,
    name: `${name} flow`,
    start,
    stages,
    metadata: {
      sourceVendor: "powerpages",
      kind: "advancedform",
      startStep: startRaw,
      progressIndicator: {
        enabled: form.adx_progressindicatorenabled,
        type: form.adx_progressindicatortype,
        position: form.adx_progressindicatorposition,
      },
    },
  };
  const firstMessage = successMessages[0] ?? `Thank you for submitting ${name}.`;
  const neutral: NeutralForm = {
    format: NEUTRAL_FORMAT,
    version: NEUTRAL_VERSION,
    id: formId,
    name,
    title: name,
    sections,
    submission: {
      message: firstMessage,
      continueLabel: "Submit",
      ...(asString(formSteps[0]?.adx_redirecturl) ? { redirectUrl: asString(formSteps[0]?.adx_redirecturl) } : {}),
    },
    flow,
    metadata: {
      source: {
        vendor: "powerpages",
        formId,
        formName: name,
        sourceUrl: options.sourceUrl,
        retrievedAt: options.retrievedAt,
      },
      extensions: baseMetadataExtensions(files, sourcePath, asString(formSteps[0]?.adx_targetentitylogicalname), undefined, {
        kind: "advancedform",
        webFormId: formId,
        startStep: startRaw,
        stepIds: stageDrafts.map((draft) => ({ stageId: draft.stageId, rawStepId: asString(draft.step.adx_webformstepid), name: asString(draft.step.adx_name), type: stepTypeName(stepTypeNumber(draft.step.adx_type)) })),
        progressIndicator: flow.metadata?.progressIndicator,
        metadataFiles: metadata.map((entry) => entry.path),
      }),
      ...(issues.length ? { conversion: issues } : {}),
    },
  };
  return { form: neutral, sourceFormat: "powerpages", issues };
}

/** Detection helper for unpacked Power Pages portal source maps (classic or enhanced data model). */
export function looksLikePowerPagesFiles(value: unknown): value is PowerPagesFileMap {
  if (!value || typeof value !== "object" || Array.isArray(value) || value instanceof Uint8Array || value instanceof ArrayBuffer) return false;
  const keys = Object.keys(value as Record<string, unknown>).map((key) => normalisePath(key).toLowerCase());
  return keys.some((key) => /\.(basicform|advancedform|advancedformstep|basicformmetadata|advancedformmetadata)\.ya?ml$/.test(key));
}

/** Convert every form in an unpacked Power Pages portal source map. */
export function convertPowerPagesFiles(
  files: PowerPagesFileMap,
  options: { sourceUrl?: string; retrievedAt?: string } = {},
): ConversionResult<NeutralForm>[] {
  const issues: ConversionIssue[] = [];
  const schema = loadSchema(files, issues);
  const basicMetadata = collectMetadataFiles(files, "basicformmetadata", issues);
  const stepMetadata = collectMetadataFiles(files, "advancedformmetadata", issues);
  const allBasicRows = basicMetadata.flatMap((entry) => entry.rows);
  const results: ConversionResult<NeutralForm>[] = [];

  // Standalone step files (classic and enhanced layouts) are shared by whichever
  // advanced form references them.
  const sharedSteps: AdvancedStepEntry[] = [];
  for (const [rawPath, content] of Object.entries(files)) {
    const path = normalisePath(rawPath);
    const lower = path.toLowerCase();
    if (!lower.endsWith(".advancedformstep.yml") && !lower.endsWith(".advancedformstep.yaml")) continue;
    const parsed = parseYamlContent<unknown>(content, path, issues, {});
    if (!isRecord(parsed)) continue;
    const step = normalisePowerPagesRecord(parsed, "advancedstep") as AdvancedStepDefinition;
    sharedSteps.push({ step, path, metadata: metadataRowsFromNested(parsed, "advancedmetadata", {}) });
  }

  for (const [rawPath, content] of Object.entries(files)) {
    const path = normalisePath(rawPath);
    const lower = path.toLowerCase();
    if (lower.endsWith(".basicform.yml") || lower.endsWith(".basicform.yaml")) {
      const parsed = parseYamlContent<unknown>(content, path, issues, {});
      if (!isRecord(parsed)) {
        issues.push({ severity: "error", code: "powerpages-basicform-invalid", message: `Basic form ${path} is not a YAML mapping.`, path });
        continue;
      }
      const form = normalisePowerPagesRecord(parsed, "basicform") as BasicFormDefinition;
      const id = asString(form.adx_entityformid) ?? asString(form.adx_name) ?? path;
      const rows = [...metadataRowsFor(allBasicRows, "adx_entityform", id), ...metadataRowsFromNested(parsed, "basicmetadata", { adx_entityform: id })];
      // Enhanced data model downloads can keep metadata in the form's folder
      // without repeating the parent lookup; associate those rows by folder.
      const folder = folderOf(path);
      for (const entry of basicMetadata) {
        if (folderOf(entry.path) !== folder) continue;
        for (const row of entry.rows) {
          if (!asString(row.adx_entityform) && !asString(row.adx_entityformforcreate) && !rows.includes(row)) rows.push(row);
        }
      }
      const formIssues: ConversionIssue[] = [];
      const result = convertBasicForm(form, rows, schema, files, path, formIssues, options);
      results.push(result);
      issues.push(...formIssues);
    } else if (lower.endsWith(".advancedform.yml") || lower.endsWith(".advancedform.yaml")) {
      const parsed = parseYamlContent<unknown>(content, path, issues, {});
      if (!isRecord(parsed)) {
        issues.push({ severity: "error", code: "powerpages-advancedform-invalid", message: `Advanced form ${path} is not a YAML mapping.`, path });
        continue;
      }
      const form = normalisePowerPagesRecord(parsed, "advancedform") as AdvancedFormDefinition;
      const id = asString(form.adx_webformid) ?? asString(form.adx_name) ?? path;
      const embeddedSteps: AdvancedStepEntry[] = [];
      for (const nestedRaw of extractNestedRecords(parsed, ["webformsteps", "advancedformsteps"])) {
        const step = normalisePowerPagesRecord(nestedRaw, "advancedstep") as AdvancedStepDefinition;
        if (!asString(step.adx_webform)) step.adx_webform = id;
        const stepId = asString(step.adx_webformstepid);
        const embeddedMetadata = metadataRowsFromNested(nestedRaw, "advancedmetadata", stepId ? { adx_webformstep: stepId } : {});
        embeddedSteps.push({ step, path, metadata: embeddedMetadata });
      }
      const formIssues: ConversionIssue[] = [];
      const result = convertAdvancedForm(form, [...sharedSteps, ...embeddedSteps], stepMetadata, schema, files, path, formIssues, options);
      results.push(result);
      issues.push(...formIssues);
    }
  }
  if (results.length === 0) {
    throw new Error("No Power Pages forms were found. Expected .basicform.yml or .advancedform.yml files in the package.");
  }
  // Attach package-level parse/schema issues that were not already copied to a form.
  for (const [index, result] of results.entries()) {
    if (index === 0 && issues.length > result.issues.length) {
      const known = new Set(result.issues.map((issue) => `${issue.code}:${issue.message}`));
      for (const issue of issues) {
        if (!known.has(`${issue.code}:${issue.message}`)) result.issues.push(issue);
      }
      if (result.form.metadata && result.issues.length > 0) result.form.metadata.conversion = result.issues;
    }
  }
  return results;
}
