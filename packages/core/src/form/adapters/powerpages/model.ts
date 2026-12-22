import { parse as parseYaml } from "yaml";
import type { ConversionIssue, FormChoice } from "../../model/types";
import { toFieldIdentifier } from "../../model/types";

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

export interface PowerPagesSchemaAttribute {
  type?: string;
  displayName?: string;
  description?: string;
  options?: FormChoice[];
  min?: number | string;
  max?: number | string;
  maxLength?: number;
  required?: boolean;
}

export interface PowerPagesSchemaEntity {
  displayName?: string;
  attributes: Record<string, PowerPagesSchemaAttribute>;
}

export interface PowerPagesSchema {
  entities: Record<string, PowerPagesSchemaEntity>;
}

export interface BasicFormDefinition {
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

export interface AdvancedFormDefinition {
  adx_webformid?: string;
  adx_name?: string;
  adx_startstep?: string;
  adx_progressindicatorenabled?: boolean;
  adx_progressindicatortype?: number | string;
  adx_progressindicatorposition?: number | string;
  adx_startnewsessiononload?: boolean;
  [key: string]: unknown;
}

export interface AdvancedStepDefinition {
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

export interface AdvancedStepEntry {
  step: AdvancedStepDefinition;
  path: string;
  metadata: PowerPagesRecord[];
}

export type PowerPagesRecord = Record<string, unknown>;

export function normalisePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.?\//, "");
}

export function isRecord(value: unknown): value is PowerPagesRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function asString(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim() !== "") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
  }
  return undefined;
}

export function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

export function baseNameOf(path: string): string {
  const normalised = normalisePath(path);
  const index = normalised.lastIndexOf("/");
  return index < 0 ? normalised : normalised.slice(index + 1);
}

export function folderOf(path: string): string {
  const normalised = normalisePath(path);
  const index = normalised.lastIndexOf("/");
  return index < 0 ? "" : normalised.slice(0, index);
}

/* -------------------------------------------------------------------------- */
/* Classic (standard data model) and modern (enhanced data model) record shape */
/* -------------------------------------------------------------------------- */

export type PowerPagesSchemaStyle = "classic" | "modern";

export type PowerPagesRecordKind = "basicform" | "basicmetadata" | "advancedform" | "advancedstep" | "advancedmetadata";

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

export function normaliseKey(key: string): string {
  return key.replace(/^adx_/i, "").replace(/[^A-Za-z0-9]/g, "").toLowerCase();
}

/** Parse an embedded `content` object or JSON string from an enhanced-data-model record. */
export function unwrapContent(raw: PowerPagesRecord): PowerPagesRecord {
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
export function normalisePowerPagesRecord(raw: PowerPagesRecord, kind: PowerPagesRecordKind): PowerPagesRecord {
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

export function extractNestedRecords(raw: PowerPagesRecord, names: string[]): PowerPagesRecord[] {
  const nested: PowerPagesRecord[] = [];
  const source = unwrapContent(raw);
  for (const [key, value] of Object.entries(source)) {
    if (!Array.isArray(value)) continue;
    if (!recordKeyMatches(key, names)) continue;
    for (const item of value) if (isRecord(item)) nested.push(item);
  }
  return nested;
}

export function metadataRowsFromNested(raw: PowerPagesRecord, kind: "basicmetadata" | "advancedmetadata", parent: Record<string, unknown>): PowerPagesRecord[] {
  const rows = extractNestedRecords(raw, ["basicformmetadata", "advancedformmetadata", "formmetadata", "metadata"]);
  return rows.map((row) => ({ ...normalisePowerPagesRecord(row, kind), ...parent }));
}

export function stepTypeNumber(value: unknown): number | undefined {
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

export function metadataTypeNumber(value: unknown): number | undefined {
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

export function isAttributeMetadataRow(row: PowerPagesRecord): boolean {
  if (metadataTypeNumber(row.adx_type) === 100000000) return true;
  return row.adx_type === undefined && asString(row.adx_attributelogicalname) !== undefined;
}

/** Extract the English (or first) string from Power Pages localized JSON text. */
export function localised(value: unknown): string | undefined {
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

export function parseYamlContent<const T>(content: string, path: string, issues: ConversionIssue[], fallback: T): T {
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

export function normaliseSchema(raw: unknown): PowerPagesSchema | undefined {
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
      const options: FormChoice[] = [];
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
      attributes[toFieldIdentifier(name)] = {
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

export function loadSchema(files: PowerPagesFileMap, issues: ConversionIssue[]): PowerPagesSchema | undefined {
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
