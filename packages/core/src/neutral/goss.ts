import type {
  ConversionIssue,
  ConversionResult,
  NeutralAction,
  NeutralChoice,
  NeutralField,
  NeutralFlow,
  NeutralForm,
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
import { translateGossHandler } from "./goss-handler";

/** Raw GOSS iCM structures as observed in public exports. */
export interface GossProperty {
  NAME?: string;
  TYPE?: string;
  VALUE?: unknown;
}
export type GossProperties = Record<string, GossProperty>;
export interface GossField {
  ID?: string;
  NAME?: string;
  TYPENAME?: string;
  ISCONTAINERFIELD?: boolean;
  CONTAINERFIELD?: string;
  CONTAINEDFIELDS?: GossField[];
  PROPERTIES?: GossProperties;
  FIELDGROUP?: string;
}
export interface GossPage {
  ID?: string;
  NAME?: string;
  PROPERTIES?: GossProperties;
  FIELDS?: GossField[];
}
export interface GossForm {
  ACCESS?: string;
  FAMILY?: string;
  FAMILYID?: number;
  EXTERNALTYPE?: string;
  ID?: string;
  NAME?: string;
  TITLE?: string;
  PROPERTIES?: GossProperties;
  PAGES?: GossPage[];
  HIDDENFIELDS?: unknown[];
}
export interface GossDocument {
  FORMINFO?: Record<string, unknown>;
  FORM?: GossForm;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_match, digits: string) => String.fromCodePoint(Number.parseInt(digits, 10)))
    .replace(/&amp;/g, "&");
}

function parseAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of source.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/g)) {
    attributes[match[1]!] = decodeXmlEntities(match[2]!);
  }
  return attributes;
}

export interface ParsedGossXml {
  icmVersion?: string;
  attributes: Record<string, string>;
  description?: string;
  document: GossDocument;
}

/** Parse a GOSS iCM XML export (`<icm><form ...><data><![CDATA[{...}]]>`). */
export function parseGossXml(source: string): ParsedGossXml {
  const xml = source.trim();
  if (!xml.startsWith("<")) throw new Error("Not a GOSS iCM XML export");
  const icm = /<icm\b([^>]*)>/i.exec(xml);
  if (!icm) throw new Error("Missing <icm> root element");
  const icmAttrs = parseAttributes(icm[1]!);
  const formTag = /<form\b([^>]*)>/i.exec(xml);
  if (!formTag) throw new Error("Missing <form> element");
  const attributes = parseAttributes(formTag[1]!);
  const descriptionMatch = /<description>([\s\S]*?)<\/description>/i.exec(xml);
  const cdata = /<!\[CDATA\[([\s\S]*?)\]\]>/.exec(xml);
  let jsonText: string | undefined = cdata?.[1];
  if (!jsonText) {
    const data = /<data>([\s\S]*?)<\/data>/i.exec(xml);
    if (data) jsonText = decodeXmlEntities(data[1]!);
  }
  if (!jsonText) throw new Error("GOSS form export has no embedded JSON <data> block");
  const parsed = JSON.parse(jsonText) as GossDocument | GossForm;
  const document: GossDocument = "FORM" in parsed && parsed.FORM ? (parsed as GossDocument) : { FORM: parsed as GossForm };
  if (!document.FORM || typeof document.FORM !== "object") throw new Error("GOSS export JSON has no FORM object");
  return {
    icmVersion: icmAttrs.version,
    attributes,
    description: descriptionMatch ? decodeXmlEntities(descriptionMatch[1]!).trim() : undefined,
    document,
  };
}

function propValue(props: GossProperties | undefined, name: string): unknown {
  return props?.[name]?.VALUE;
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

function boolValue(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
  }
  return undefined;
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

interface ParsedOptions {
  choices: NeutralChoice[];
  selectLabel?: string;
}

function parseOptions(raw: unknown, fieldName: string, issues: ConversionIssue[], path: string): ParsedOptions {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    if (raw.trim() === "") return { choices: [] };
    try {
      parsed = JSON.parse(raw);
    } catch {
      issues.push({ severity: "warning", code: "goss-options-invalid", message: `Could not parse OPTIONS for ${fieldName}.`, path });
      return { choices: [] };
    }
  }
  if (!parsed || typeof parsed !== "object") return { choices: [] };
  const fixed = (parsed as { fixed?: unknown }).fixed;
  if (!Array.isArray(fixed)) return { choices: [] };
  const choices: NeutralChoice[] = [];
  let selectLabel: string | undefined;
  for (const entry of fixed) {
    let value = "";
    let label = "";
    if (Array.isArray(entry)) {
      value = stringValue(entry[0]) ?? "";
      label = stringValue(entry[1]) ?? value;
    } else if (entry && typeof entry === "object") {
      const record = entry as Record<string, unknown>;
      value = stringValue(record.value ?? record.id) ?? "";
      label = stringValue(record.text ?? record.label ?? record.value) ?? value;
    } else {
      continue;
    }
    if (value === "" && label === "") {
      if (fixed.indexOf(entry) === 0) selectLabel = "Please select";
      continue;
    }
    if (value === "") {
      if (selectLabel === undefined) selectLabel = label || "Please select";
      continue;
    }
    choices.push({ value, label: label || value });
  }
  return { choices, selectLabel };
}

function extractPattern(raw: unknown): { pattern: string; flags?: string } | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/.*/" || trimmed === ".*") return null;
  const literal = /^\/([\s\S]*)\/([a-z]*)$/i.exec(trimmed);
  if (literal) {
    if (literal[1] === ".*") return null;
    const flags = literal[2]!.replace(/[gy]/g, "");
    return flags ? { pattern: literal[1]!, flags } : { pattern: literal[1]! };
  }
  return { pattern: trimmed };
}

function buildValidation(props: GossProperties, type: "text" | "textarea"): NeutralValidation | undefined {
  const validation: NeutralValidation = {};
  const maxLength = numberValue(propValue(props, "MAXLENGTH"));
  const message = stringValue(propValue(props, "ERRMSG"));
  if (maxLength !== undefined && maxLength > 0) {
    validation.maxLength = maxLength;
    if (message) validation.maxLengthMessage = message;
  }
  const customRegex = extractPattern(propValue(props, "REGEX"));
  const predefined = extractPattern(propValue(props, "PREDEFREGEX"));
  const pattern = customRegex ?? predefined;
  if (pattern) {
    validation.pattern = pattern.pattern;
    if (pattern.flags) validation.patternFlags = pattern.flags;
    if (message) validation.patternMessage = message;
  }
  if (type === "text") {
    const finalMessage = stringValue(propValue(props, "ERRMSG"));
    if (finalMessage && (validation.pattern || validation.maxLength !== undefined)) {
      validation.patternMessage = validation.patternMessage ?? finalMessage;
    }
  }
  return Object.keys(validation).length ? validation : undefined;
}

function buildChoiceValidation(props: GossProperties): NeutralValidation | undefined {
  const validation: NeutralValidation = {};
  const message = stringValue(propValue(props, "ERRMSG"));
  const minRequired = numberValue(propValue(props, "MINREQUIRED"));
  const maxRequired = numberValue(propValue(props, "MAXREQUIRED"));
  if (minRequired !== undefined && minRequired > 0) {
    validation.minSelected = minRequired;
    if (message) validation.minSelectedMessage = message;
  }
  if (maxRequired !== undefined && maxRequired > 0) {
    validation.maxSelected = maxRequired;
    if (message) validation.maxSelectedMessage = message;
  }
  return Object.keys(validation).length ? validation : undefined;
}

function firstStringValue(props: GossProperties, names: string[]): string | undefined {
  for (const name of names) {
    const value = stringValue(propValue(props, name));
    if (value !== undefined && value !== "") return value;
  }
  return undefined;
}

function formatIncludesTime(format: string | undefined): boolean {
  if (!format) return false;
  return /(^|[^a-z])h{1,2}([^a-z]|$)/i.test(format) || /time/i.test(format);
}

const SKIPPED_TYPES = new Set(["WIZARD", "VALERRORS", "BUTTON", "ACTIONDATABASE", "ACTIONMESSAGE", "ACTIONEMAIL", "ACTIONCUSTOM"]);
const ACCORDION_TYPES = new Set(["VERTACCORDION", "CHECKGROUPACCORDION", "RADIOGROUPACCORDION"]);
const HTML_TEMPLATE_TYPES = new Set(["HTMLTEMPLATE", "HTMLSERVERTEMPLATE", "HTMLAJAXTEMPLATE"]);
const LOCATION_TYPES = new Set(["LOCATION", "LOCATIONPICKER", "CLIENTLOCATION"]);

function walkFields(fields: GossField[] | undefined, visit: (field: GossField, parents: GossField[]) => void, parents: GossField[] = []): void {
  for (const field of fields ?? []) {
    visit(field, parents);
    if (field.CONTAINEDFIELDS?.length) walkFields(field.CONTAINEDFIELDS, visit, [...parents, field]);
  }
}

interface GossActions {
  messages: string[];
  emails: Array<Record<string, unknown>>;
  skipped: Array<{ page?: string; name?: string; type?: string; raw: GossField }>;
}

/** Convert a parsed GOSS document into a neutral form. */
export function gossDocumentToNeutral(
  parsed: ParsedGossXml,
  options: { sourceUrl?: string; retrievedAt?: string } = {},
): ConversionResult<NeutralForm> {
  const formRaw = parsed.document.FORM!;
  const issues: ConversionIssue[] = [];
  const pages = formRaw.PAGES ?? [];
  const usedKeys = new Set<string>();
  const keys = new Map<GossField, string>();
  const rawToKey = new Map<string, string>();
  const checkboxValues = new Map<string, string>();
  const fieldByKey = new Map<string, GossField>();

  // Pass 1: stable field keys and raw-name lookup for handlers and actions.
  for (const page of pages) {
    walkFields(page.FIELDS, (field) => {
      const rawName = stringValue(field.NAME) ?? stringValue(field.ID) ?? stringValue(propValue(field.PROPERTIES, "LABEL")) ?? field.TYPENAME ?? "field";
      const key = uniqueNeutralIdentifier(rawName, usedKeys, field.TYPENAME ? field.TYPENAME.toLowerCase() : "field");
      keys.set(field, key);
      if (!rawToKey.has(rawName)) rawToKey.set(rawName, key);
      fieldByKey.set(key, field);
      if (field.TYPENAME === "CHECKBOX") {
        checkboxValues.set(key, stringValue(propValue(field.PROPERTIES, "TICKEDVALUE")) ?? "Yes");
      }
    });
  }
  const resolveField = (rawName: string): string => rawToKey.get(rawName) ?? toNeutralIdentifier(rawName);

  // Pass 2: translate handlers symbolically into visibility/value expressions.
  const visibility = new Map<string, string>();
  const requiredRules = new Map<string, string>();
  const readOnlyRules = new Map<string, string>();
  const valueAssignments = new Map<string, string>();
  const fieldHandlersUnsupported = new WeakMap<GossField, string>();
  const pageHandlersTranslated = new WeakMap<GossPage, boolean>();
  const applyRulesTo = (state: Map<string, string>, rules: Array<{ field: string; expression: string }>, label: string, pageOrFieldPath: string): void => {
    for (const rule of rules) {
      if (rule.expression.trim() === "false") continue;
      if (!fieldByKey.has(rule.field)) {
        issues.push({
          severity: "warning",
          code: "goss-handler-target-missing",
          message: `Handler on ${label} targets "${rule.field}", which is not a field in the converted form.`,
          path: pageOrFieldPath,
        });
        continue;
      }
      const existing = state.get(rule.field);
      state.set(rule.field, existing ? `(${existing}) or (${rule.expression})` : rule.expression);
    }
  };
  const applyRules = (rules: Array<{ field: string; expression: string }>, label: string, pageOrFieldPath: string): void => {
    applyRulesTo(visibility, rules, label, pageOrFieldPath);
  };
  const applyAssignments = (rules: Array<{ field: string; expression: string }>, label: string, pageOrFieldPath: string): void => {
    for (const rule of rules) {
      if (!fieldByKey.has(rule.field)) {
        issues.push({
          severity: "warning",
          code: "goss-assignment-target-missing",
          message: `Handler on ${label} sets "${rule.field}", which is not a field in the converted form.`,
          path: pageOrFieldPath,
        });
        continue;
      }
      if (valueAssignments.has(rule.field)) {
        issues.push({
          severity: "warning",
          code: "goss-assignment-conflict",
          message: `Multiple handlers set "${rule.field}"; the later assignment (${label}) was kept.`,
          path: pageOrFieldPath,
        });
      }
      valueAssignments.set(rule.field, rule.expression);
    }
  };

  for (const page of pages) {
    const pageName = stringValue(page.NAME) ?? stringValue(page.ID) ?? "page";
    const pageHandler = stringValue(propValue(page.PROPERTIES, "PAGEINITHANDLER"));
    if (pageHandler && pageHandler.trim() !== "") {
      const result = translateGossHandler(pageHandler, { label: `${pageName}.PAGEINITHANDLER`, resolveField, checkboxValues });
      issues.push(...result.issues);
      const failed = result.issues.some((entry) => entry.code === "goss-handler-unsupported");
      pageHandlersTranslated.set(page, !failed);
      if (!failed) {
        applyRules(result.visibility, `${pageName}.PAGEINITHANDLER`, `${pageName}.PAGEINITHANDLER`);
        applyRulesTo(requiredRules, result.required, `${pageName}.PAGEINITHANDLER`, `${pageName}.PAGEINITHANDLER`);
        applyRulesTo(readOnlyRules, result.readOnly, `${pageName}.PAGEINITHANDLER`, `${pageName}.PAGEINITHANDLER`);
        applyAssignments(result.assignments, `${pageName}.PAGEINITHANDLER`, `${pageName}.PAGEINITHANDLER`);
      }
    }
    walkFields(page.FIELDS, (field) => {
      const handler = stringValue(propValue(field.PROPERTIES, "HANDLERS"));
      if (!handler || handler.trim() === "") return;
      const fieldName = stringValue(field.NAME) ?? keys.get(field) ?? "field";
      const result = translateGossHandler(handler, {
        fieldKey: stringValue(field.NAME),
        label: `${pageName}/${fieldName}.HANDLERS`,
        resolveField,
        checkboxValues,
      });
      issues.push(...result.issues);
      const failed = result.issues.some((entry) => entry.code === "goss-handler-unsupported");
      if (failed) {
        fieldHandlersUnsupported.set(field, handler);
      } else {
        applyRules(result.visibility, `${pageName}/${fieldName}.HANDLERS`, `${pageName}.${fieldName}.HANDLERS`);
        applyRulesTo(requiredRules, result.required, `${pageName}/${fieldName}.HANDLERS`, `${pageName}.${fieldName}.HANDLERS`);
        applyRulesTo(readOnlyRules, result.readOnly, `${pageName}/${fieldName}.HANDLERS`, `${pageName}.${fieldName}.HANDLERS`);
        applyAssignments(result.assignments, `${pageName}/${fieldName}.HANDLERS`, `${pageName}.${fieldName}.HANDLERS`);
      }
    });
  }

  const actions: GossActions = { messages: [], emails: [], skipped: [] };
  const skippedTypes = new Set<string>();

  const convertField = (field: GossField, pageName: string): NeutralField | null => {
    const props = field.PROPERTIES ?? {};
    const rawName = stringValue(field.NAME) ?? stringValue(field.ID) ?? keys.get(field) ?? "field";
    const key = keys.get(field)!;
    const path = `${pageName}.${rawName}`;
    const typeName = (field.TYPENAME ?? "UNKNOWN").toUpperCase();
    const label = stringValue(propValue(props, "LABEL")) ?? "";
    const visibleWhen = visibility.get(key);

    if (typeName === "ACTIONMESSAGE") {
      const message = stringValue(propValue(props, "MESSAGE"));
      if (message) actions.messages.push(message);
      actions.skipped.push({ page: pageName, name: rawName, type: typeName, raw: field });
      return null;
    }
    if (typeName === "ACTIONEMAIL") {
      actions.emails.push({
        to: propValue(props, "TO"),
        from: propValue(props, "FROM"),
        cc: propValue(props, "CC"),
        bcc: propValue(props, "BCC"),
        subject: propValue(props, "SUBJECT"),
        body: propValue(props, "BODY"),
      });
      actions.skipped.push({ page: pageName, name: rawName, type: typeName, raw: field });
      return null;
    }
    if (SKIPPED_TYPES.has(typeName) || typeName.startsWith("ACTION")) {
      actions.skipped.push({ page: pageName, name: rawName, type: typeName, raw: field });
      return null;
    }
    if (typeName === "TIMER") {
      // Timers are runtime widgets with no value; keep their configuration in metadata only.
      actions.skipped.push({ page: pageName, name: rawName, type: typeName, raw: field });
      return null;
    }
    if (ACCORDION_TYPES.has(typeName)) {
      const children = (field.CONTAINEDFIELDS ?? []).map((child) => convertField(child, pageName)).filter((child): child is NeutralField => child !== null);
      const layout: NeutralField["layout"] = { displayStyle: "accordion" };
      if (propValue(props, "SHOWLABEL") === false) layout.labelPosition = "hidden";
      if (children.length > 0) {
        return {
          key,
          type: "group",
          label,
          children,
          ...(visibleWhen ? { visibleWhen } : {}),
          layout,
          extensions: { goss: { type: typeName, id: field.ID, sourceName: rawName, properties: props } },
        };
      }
      if ((typeName === "CHECKGROUPACCORDION" || typeName === "RADIOGROUPACCORDION") && propValue(props, "OPTIONS") !== undefined) {
        const { choices, selectLabel } = parseOptions(propValue(props, "OPTIONS"), rawName, issues, `${path}.OPTIONS`);
        if (choices.length > 0) {
          const isCheck = typeName === "CHECKGROUPACCORDION";
          const validation: NeutralValidation = {};
          const message = stringValue(propValue(props, "ERRMSG"));
          const minRequired = numberValue(propValue(props, "MINREQUIRED"));
          const maxRequired = numberValue(propValue(props, "MAXREQUIRED"));
          if (minRequired !== undefined && minRequired > 0) {
            validation.minSelected = minRequired;
            if (message) validation.minSelectedMessage = message;
          }
          if (maxRequired !== undefined && maxRequired > 0) {
            validation.maxSelected = maxRequired;
            if (message) validation.maxSelectedMessage = message;
          }
          const required = boolValue(propValue(props, "CHECKREQUIRED")) === true || boolValue(propValue(props, "REQUIRED")) === true;
          return {
            key,
            type: isCheck ? "checkboxes" : "radio",
            label,
            options: choices,
            ...(visibleWhen ? { visibleWhen } : {}),
            ...(required ? { required: true } : {}),
            ...(Object.keys(validation).length ? { validation } : {}),
            layout,
            extensions: { goss: { type: typeName, id: field.ID, sourceName: rawName, rawOptions: propValue(props, "OPTIONS"), properties: props } },
          };
        }
      }
      if (!label.trim()) return null;
      return {
        key,
        type: "heading",
        label,
        ...(visibleWhen ? { visibleWhen } : {}),
        layout,
        extensions: { goss: { type: typeName, id: field.ID, sourceName: rawName, properties: props } },
      };
    }
    if (typeName === "VERT" || typeName === "HORZ" || field.ISCONTAINERFIELD) {
      const children = (field.CONTAINEDFIELDS ?? []).map((child) => convertField(child, pageName)).filter((child): child is NeutralField => child !== null);
      if (children.length === 0) {
        if (!label.trim()) return null;
        return {
          key,
          type: "heading",
          label,
          ...(visibleWhen ? { visibleWhen } : {}),
          extensions: { goss: { type: typeName, id: field.ID, sourceName: rawName } },
        };
      }
      const group: NeutralField = {
        key,
        type: "group",
        label,
        children,
        ...(visibleWhen ? { visibleWhen } : {}),
        extensions: { goss: { type: typeName, id: field.ID, sourceName: rawName } },
      };
      if (propValue(props, "SHOWLABEL") === false) group.layout = { labelPosition: "hidden" };
      return group;
    }

    const commonExtras: Record<string, unknown> = { type: typeName, id: field.ID, sourceName: rawName };
    const valueFunc = stringValue(propValue(props, "VALFUNC"));
    const defaultFunc = stringValue(propValue(props, "DEFFUNC"));
    if (valueFunc && valueFunc.trim() !== "") {
      issues.push({ severity: "warning", code: "goss-validation-script", message: `GOSS validation script on "${rawName}" is not translated and is preserved in extensions.`, path });
      commonExtras["valfunc"] = valueFunc;
    }
    if (defaultFunc && defaultFunc.trim() !== "") {
      issues.push({ severity: "warning", code: "goss-script-unsupported", message: `GOSS script on "${rawName}" is not translated and is preserved in extensions.`, path });
      commonExtras["deffunc"] = defaultFunc;
    }
    if (fieldHandlersUnsupported.has(field)) commonExtras["handlerUnsupported"] = fieldHandlersUnsupported.get(field);
    const base: NeutralField = {
      key,
      type: "unknown",
      label,
      ...(visibleWhen ? { visibleWhen } : {}),
    };
    if (propValue(props, "SHOWLABEL") === false) base.layout = { labelPosition: "hidden" };
    if (propValue(props, "READONLY") === true) base.readOnly = true;
    const required = boolValue(propValue(props, "CHECKREQUIRED")) === true || boolValue(propValue(props, "REQUIRED")) === true;
    if (required) base.required = true;
    const requiredWhen = requiredRules.get(key);
    if (requiredWhen) {
      if (requiredWhen.trim() === "true") base.required = true;
      else base.requiredWhen = requiredWhen;
    }
    const readOnlyWhen = readOnlyRules.get(key);
    if (readOnlyWhen) {
      if (readOnlyWhen.trim() === "true") base.readOnly = true;
      else base.readOnlyWhen = readOnlyWhen;
    }
    const errorMessage = stringValue(propValue(props, "ERRMSG"));
    if ((required || requiredWhen) && errorMessage) base.requiredMessage = errorMessage;
    const hint = stringValue(propValue(props, "HELPTEXT")) ?? stringValue(propValue(props, "HINT"));
    if (hint) base.hint = hint;

    const guidanceText = stringValue(propValue(props, "TEXT"));
    if (typeName === "GUIDANCETEXT") {
      const allowHtml = boolValue(propValue(props, "ALLOWHTML")) === true;
      return {
        ...base,
        type: allowHtml ? "html" : "static",
        content: guidanceText ?? "",
        extensions: { goss: { ...commonExtras, show: propValue(props, "SHOW"), justification: propValue(props, "JUSTIFICATION") } },
      };
    }
    if (typeName === "HTML") {
      return {
        ...base,
        type: "html",
        label: stringValue(propValue(props, "LABEL")) ?? "",
        content: stringValue(propValue(props, "HTML")) ?? "",
        extensions: { goss: commonExtras },
      };
    }
    if (typeName === "HORIZONTALRULE") {
      return { ...base, type: "divider", label: "", extensions: { goss: commonExtras } };
    }
    if (typeName === "CHECKBOX") {
      const tickedValue = stringValue(propValue(props, "TICKEDVALUE")) ?? "Yes";
      return {
        ...base,
        type: "checkbox",
        defaultValue: boolValue(propValue(props, "DEFAULT")) ?? false,
        extensions: { goss: { ...commonExtras, tickedValue, searchable: propValue(props, "SEARCHABLE") } },
      };
    }
    if (typeName === "TEXT") {
      const maxLength = numberValue(propValue(props, "MAXLENGTH"));
      const defaultValue = stringValue(propValue(props, "DEFAULT"));
      return {
        ...base,
        type: "text",
        ...(defaultValue !== undefined && defaultValue !== "" ? { defaultValue } : {}),
        ...(buildValidation(props, "text") ? { validation: buildValidation(props, "text") } : {}),
        layout: { ...(base.layout ?? {}), ...(stringValue(propValue(props, "WIDTH")) ? { width: stringValue(propValue(props, "WIDTH"))! } : {}) },
        extensions: { goss: { ...commonExtras, ...(maxLength !== undefined ? { maxLength } : {}) } },
      };
    }
    if (typeName === "TEXTAREA") {
      const defaultValue = stringValue(propValue(props, "DEFAULT"));
      const rows = numberValue(propValue(props, "ROWS"));
      const columns = numberValue(propValue(props, "COLUMNS"));
      const layout = {
        ...(base.layout ?? {}),
        ...(rows !== undefined ? { rows } : {}),
        ...(columns !== undefined ? { columns } : {}),
      };
      return {
        ...base,
        type: "textarea",
        ...(defaultValue !== undefined && defaultValue !== "" ? { defaultValue } : {}),
        ...(buildValidation(props, "textarea") ? { validation: buildValidation(props, "textarea") } : {}),
        ...(Object.keys(layout).length ? { layout } : {}),
        extensions: { goss: commonExtras },
      };
    }
    if (typeName === "SELECT" || typeName === "RADIOGROUP") {
      const { choices, selectLabel } = parseOptions(propValue(props, "OPTIONS"), rawName, issues, `${path}.OPTIONS`);
      const defaultValue = stringValue(propValue(props, "DEFAULT"));
      const isSelect = typeName === "SELECT";
      const layout = { ...(base.layout ?? {}) };
      if (!isSelect) {
        const displayType = stringValue(propValue(props, "TYPE"));
        if (displayType) layout.displayStyle = displayType;
      }
      const neutral: NeutralField = {
        ...base,
        type: isSelect ? "select" : "radio",
        options: choices,
        ...(defaultValue !== undefined && defaultValue !== "" ? { defaultValue } : {}),
        ...(isSelect && selectLabel ? { selectLabel } : {}),
        ...(Object.keys(layout).length ? { layout } : {}),
        extensions: { goss: { ...commonExtras, rawOptions: propValue(props, "OPTIONS") } },
      };
      if (choices.length === 0) {
        issues.push({ severity: "warning", code: "goss-empty-options", message: `No fixed choices were found for ${rawName}.`, path });
      }
      return neutral;
    }
    if (typeName === "HIDDEN") {
      return {
        ...base,
        type: "hidden",
        label: stringValue(propValue(props, "LABEL")) ?? "",
        defaultValue: propValue(props, "VALUE") ?? "",
        hidden: true,
        extensions: { goss: commonExtras },
      };
    }
    if (typeName === "DATE" || typeName === "DATEINPUT") {
      const format = stringValue(propValue(props, "FORMAT"));
      const includeTime =
        boolValue(propValue(props, "INCLUDETIME")) === true ||
        boolValue(propValue(props, "SHOWTIME")) === true ||
        boolValue(propValue(props, "TIME")) === true ||
        formatIncludesTime(format);
      const validation: NeutralValidation = {};
      const message = stringValue(propValue(props, "ERRMSG"));
      const minRaw = propValue(props, "MINDATE") ?? propValue(props, "AFTERDATE");
      const maxRaw = propValue(props, "MAXDATE") ?? propValue(props, "BEFOREDATE");
      const min = stringValue(minRaw) ?? numberValue(minRaw);
      const max = stringValue(maxRaw) ?? numberValue(maxRaw);
      if (min !== undefined && String(min).trim() !== "") {
        validation.min = min;
        if (message) validation.minMessage = message;
      }
      if (max !== undefined && String(max).trim() !== "") {
        validation.max = max;
        if (message) validation.maxMessage = message;
      }
      const regex = extractPattern(propValue(props, "REGEX"));
      if (regex) {
        validation.pattern = regex.pattern;
        if (regex.flags) validation.patternFlags = regex.flags;
        if (message) validation.patternMessage = message;
      }
      const defaultValue = stringValue(propValue(props, "DEFAULT"));
      const layout = { ...(base.layout ?? {}) };
      const width = stringValue(propValue(props, "WIDTH"));
      if (width) layout.width = width;
      return {
        ...base,
        type: includeTime ? "datetime" : "date",
        ...(defaultValue !== undefined && defaultValue !== "" ? { defaultValue } : {}),
        ...(Object.keys(validation).length ? { validation } : {}),
        ...(Object.keys(layout).length ? { layout } : {}),
        extensions: {
          goss: {
            ...commonExtras,
            ...(format ? { format } : {}),
            ...(minRaw !== undefined ? { minDate: minRaw } : {}),
            ...(maxRaw !== undefined ? { maxDate: maxRaw } : {}),
            ...(propValue(props, "RANGE") !== undefined ? { range: propValue(props, "RANGE") } : {}),
            ...(propValue(props, "VALIDDAYS") !== undefined ? { validDays: propValue(props, "VALIDDAYS") } : {}),
            properties: props,
          },
        },
      };
    }
    if (typeName === "NUMBER") {
      const validation: NeutralValidation = {};
      const message = stringValue(propValue(props, "ERRMSG"));
      const min = numberValue(propValue(props, "MINVAL")) ?? numberValue(propValue(props, "MIN"));
      const max = numberValue(propValue(props, "MAXVAL")) ?? numberValue(propValue(props, "MAX"));
      if (min !== undefined) {
        validation.min = min;
        if (message) validation.minMessage = message;
      }
      if (max !== undefined) {
        validation.max = max;
        if (message) validation.maxMessage = message;
      }
      const maxLength = numberValue(propValue(props, "MAXLENGTH"));
      if (maxLength !== undefined && maxLength > 0) {
        validation.maxLength = maxLength;
        if (message) validation.maxLengthMessage = message;
      }
      const regex = extractPattern(propValue(props, "REGEX"));
      if (regex) {
        validation.pattern = regex.pattern;
        if (regex.flags) validation.patternFlags = regex.flags;
        if (message) validation.patternMessage = message;
      }
      const rawDefault = propValue(props, "DEFAULT");
      const defaultValue = rawDefault === undefined || rawDefault === "" ? undefined : (numberValue(rawDefault) ?? stringValue(rawDefault));
      const prefix = stringValue(propValue(props, "PREFIX"));
      const suffix = stringValue(propValue(props, "SUFFIX"));
      const numberType = stringValue(propValue(props, "NUMBERTYPE"));
      const layout = { ...(base.layout ?? {}) };
      const width = stringValue(propValue(props, "WIDTH"));
      if (width) layout.width = width;
      return {
        ...base,
        type: "number",
        ...(defaultValue !== undefined ? { defaultValue } : {}),
        ...(Object.keys(validation).length ? { validation } : {}),
        ...(Object.keys(layout).length ? { layout } : {}),
        extensions: {
          goss: {
            ...commonExtras,
            ...(prefix !== undefined ? { prefix } : {}),
            ...(suffix !== undefined ? { suffix } : {}),
            ...(numberType !== undefined ? { numberType } : {}),
            properties: props,
          },
        },
      };
    }
    if (typeName === "MULTISELECT") {
      const { choices, selectLabel } = parseOptions(propValue(props, "OPTIONS"), rawName, issues, `${path}.OPTIONS`);
      const validation = buildChoiceValidation(props);
      const rawDefault = propValue(props, "DEFAULT");
      let defaultValue: unknown;
      if (Array.isArray(rawDefault)) defaultValue = rawDefault.map((entry) => stringValue(entry) ?? String(entry));
      else if (typeof rawDefault === "string" && rawDefault.trim() !== "") {
        defaultValue = rawDefault.split(",").map((entry) => entry.trim()).filter(Boolean);
      }
      const layout = { ...(base.layout ?? {}) };
      const width = stringValue(propValue(props, "WIDTH"));
      if (width) layout.width = width;
      const neutral: NeutralField = {
        ...base,
        type: "select",
        multiple: true,
        options: choices,
        ...(defaultValue !== undefined ? { defaultValue } : {}),
        ...(selectLabel ? { selectLabel } : {}),
        ...(validation ? { validation } : {}),
        ...(Object.keys(layout).length ? { layout } : {}),
        extensions: {
          goss: {
            ...commonExtras,
            rawOptions: propValue(props, "OPTIONS"),
            valueFormat: "comma-separated-string",
            ...(rawDefault !== undefined ? { rawDefault } : {}),
            ...(propValue(props, "MINREQUIRED") !== undefined ? { minRequired: propValue(props, "MINREQUIRED") } : {}),
            ...(propValue(props, "MAXREQUIRED") !== undefined ? { maxRequired: propValue(props, "MAXREQUIRED") } : {}),
            properties: props,
          },
        },
      };
      if (choices.length === 0) {
        issues.push({ severity: "warning", code: "goss-empty-options", message: `No fixed choices were found for ${rawName}.`, path });
      }
      return neutral;
    }
    if (typeName === "CHECKGROUP" || typeName === "CHECKBOXGROUP") {
      const { choices } = parseOptions(propValue(props, "OPTIONS"), rawName, issues, `${path}.OPTIONS`);
      const validation = buildChoiceValidation(props);
      const rawDefault = propValue(props, "DEFAULT");
      let defaultValue: unknown;
      if (Array.isArray(rawDefault)) defaultValue = rawDefault.map((entry) => stringValue(entry) ?? String(entry));
      else if (typeof rawDefault === "string" && rawDefault.trim() !== "") {
        defaultValue = rawDefault.split(",").map((entry) => entry.trim()).filter(Boolean);
      }
      const neutral: NeutralField = {
        ...base,
        type: "checkboxes",
        options: choices,
        ...(defaultValue !== undefined ? { defaultValue } : {}),
        ...(validation ? { validation } : {}),
        extensions: { goss: { ...commonExtras, rawOptions: propValue(props, "OPTIONS"), valueFormat: "comma-separated-string", properties: props } },
      };
      if (choices.length === 0) {
        issues.push({ severity: "warning", code: "goss-empty-options", message: `No fixed choices were found for ${rawName}.`, path });
      }
      return neutral;
    }
    if (typeName === "ALERTBOX") {
      const allowHtml = boolValue(propValue(props, "ALLOWHTML")) === true;
      const content = firstStringValue(props, ["TEXT", "MESSAGE", "CONTENT", "HTML", "ALERTBOXCONTENT", "ALERTTEXT", "VALUE", "LABEL"]) ?? "";
      return {
        ...base,
        type: allowHtml ? "html" : "static",
        content,
        extensions: { goss: { ...commonExtras, properties: props } },
      };
    }
    if (HTML_TEMPLATE_TYPES.has(typeName)) {
      const content = firstStringValue(props, ["HTML", "TEMPLATE", "TEXT", "CONTENT", "LABEL"]) ?? "";
      return {
        ...base,
        type: "static",
        content,
        extensions: { goss: { ...commonExtras, template: true, properties: props } },
      };
    }
    if (typeName === "PASSWORD" || typeName === "PASSWORDNOSTORE") {
      const defaultValue = stringValue(propValue(props, "DEFAULT"));
      const validation = buildValidation(props, "text");
      const layout: NonNullable<NeutralField["layout"]> = { ...(base.layout ?? {}), displayStyle: "password" };
      const width = stringValue(propValue(props, "WIDTH"));
      if (width) layout.width = width;
      return {
        ...base,
        type: "text",
        ...(defaultValue !== undefined && defaultValue !== "" ? { defaultValue } : {}),
        ...(validation ? { validation } : {}),
        layout,
        extensions: {
          goss: {
            ...commonExtras,
            inputType: "password",
            autocomplete: typeName === "PASSWORDNOSTORE" ? "new-password" : "current-password",
            storePassword: typeName !== "PASSWORDNOSTORE",
            properties: props,
          },
        },
      };
    }
    if (LOCATION_TYPES.has(typeName)) {
      const rawDefault = propValue(props, "DEFAULT") ?? propValue(props, "VALUE");
      const defaultValue = stringValue(rawDefault) ?? (rawDefault && typeof rawDefault === "object" ? rawDefault : undefined);
      const layout = { ...(base.layout ?? {}) };
      const width = stringValue(propValue(props, "WIDTH"));
      if (width) layout.width = width;
      return {
        ...base,
        type: "map",
        ...(defaultValue !== undefined ? { defaultValue } : {}),
        ...(Object.keys(layout).length ? { layout } : {}),
        extensions: { goss: { ...commonExtras, valueFormat: "lat,long", properties: props } },
      };
    }
    if (typeName === "RECAPTCHA" || typeName === "RECAPTCHAV2") {
      const content = firstStringValue(props, ["TEXT", "MESSAGE", "LABEL"]) ?? "reCAPTCHA";
      return {
        ...base,
        type: "static",
        content,
        extensions: {
          goss: {
            ...commonExtras,
            captcha: typeName === "RECAPTCHAV2" ? "recaptcha-v2" : "recaptcha",
            ...(propValue(props, "SITEKEY") !== undefined ? { siteKey: propValue(props, "SITEKEY") } : {}),
            ...(propValue(props, "PUBLICKEY") !== undefined ? { publicKey: propValue(props, "PUBLICKEY") } : {}),
            properties: props,
          },
        },
      };
    }
    if (typeName === "PASSWORDGUIDANCETEXT") {
      const allowHtml = boolValue(propValue(props, "ALLOWHTML")) === true;
      const content = firstStringValue(props, ["TEXT", "HTML", "CONTENT", "LABEL"]) ?? "";
      return {
        ...base,
        type: allowHtml ? "html" : "static",
        content,
        extensions: { goss: { ...commonExtras, properties: props } },
      };
    }
    if (typeName === "D3CHART" || typeName === "DIMPLECHART" || typeName === "CHARTJSCHART") {
      const content = firstStringValue(props, ["TEXT", "HTML", "CONTENT", "LABEL"]) ?? "";
      return {
        ...base,
        type: "static",
        content,
        extensions: { goss: { ...commonExtras, chart: true, properties: props } },
      };
    }
    if (typeName === "SCRIPTBUTTON") {
      issues.push({
        severity: "warning",
        code: "goss-script-button",
        message: `GOSS script button "${label || rawName}" is not converted; its script is preserved in metadata.`,
        path,
      });
      actions.skipped.push({ page: pageName, name: rawName, type: typeName, raw: field });
      return null;
    }
    if (typeName === "BUTTON") {
      actions.skipped.push({ page: pageName, name: rawName, type: typeName, raw: field });
      return null;
    }
    issues.push({ severity: "warning", code: "goss-field-type-unsupported", message: `Unsupported GOSS field type "${typeName}" was converted as an unknown field.`, path });
    skippedTypes.add(typeName);
    return { ...base, extensions: { goss: { ...commonExtras, properties: props } } };
  };

  const usedSections = new Set<string>();
  const sections: NeutralSection[] = [];
  const pageSectionIds = new Map<GossPage, string>();
  let continueLabel: string | undefined;
  for (const page of pages) {
    const pageName = stringValue(page.NAME) ?? stringValue(page.ID) ?? `page_${sections.length + 1}`;
    const title = stringValue(propValue(page.PROPERTIES, "TITLE")) ?? pageName;
    const fields: NeutralField[] = [];
    walkFields(page.FIELDS, (rawField) => {
      if (rawField.TYPENAME === "WIZARD") {
        const finish = stringValue(propValue(rawField.PROPERTIES, "FINISHLABEL"));
        if (finish) continueLabel = finish;
      }
      if (rawField.TYPENAME === "BUTTON") {
        const buttonLabel = stringValue(propValue(rawField.PROPERTIES, "LABEL"));
        if (buttonLabel && buttonLabel.toLowerCase() !== "back" && !continueLabel) continueLabel = buttonLabel;
      }
    });
    for (const rawField of page.FIELDS ?? []) {
      const converted = convertField(rawField, pageName);
      if (converted) fields.push(converted);
    }
    if (fields.length === 0) {
      issues.push({ severity: "warning", code: "goss-page-empty", message: `Page "${pageName}" has no convertible questions and was omitted.`, path: pageName });
      continue;
    }
    const idBase = toNeutralIdentifier(stringValue(page.ID) ?? pageName, `page_${sections.length + 1}`);
    let id = idBase;
    let suffix = 2;
    while (usedSections.has(id)) {
      id = `${idBase}_${suffix}`;
      suffix += 1;
    }
    usedSections.add(id);
    pageSectionIds.set(page, id);
    sections.push({
      id,
      title,
      fields,
      extensions: {
        goss: {
          pageId: page.ID,
          pageName: page.NAME,
          optional: propValue(page.PROPERTIES, "OPTIONAL"),
          ...(pageHandlersTranslated.has(page) && pageHandlersTranslated.get(page) === false
            ? { pageInitHandler: propValue(page.PROPERTIES, "PAGEINITHANDLER") }
            : {}),
        },
      },
    });
  }

  // Handler assignments (for example updateFieldValue) become computed fields.
  const applyAssignmentsToFields = (fields: NeutralField[]): void => {
    for (const field of fields) {
      const expression = valueAssignments.get(field.key);
      if (expression) {
        field.formula = expression;
        field.readOnly = true;
        field.extensions = {
          ...(field.extensions ?? {}),
          goss: { ...((field.extensions?.goss as Record<string, unknown> | undefined) ?? {}), computedByHandler: true },
        };
      }
      if (field.children?.length) applyAssignmentsToFields(field.children);
    }
  };
  for (const section of sections) applyAssignmentsToFields(section.fields);

  const pageProps: Record<string, unknown> = {};
  for (const [name, property] of Object.entries(formRaw.PROPERTIES ?? {})) {
    if (name === "FORMINITHANDLER") continue;
    pageProps[name] = property.VALUE;
  }
  const initHandler = stringValue(formRaw.PROPERTIES?.FORMINITHANDLER?.VALUE);
  if (initHandler && initHandler.trim() !== "") {
    issues.push({
      severity: "warning",
      code: "goss-form-init-script",
      message: "GOSS form init handler is JavaScript and was preserved in metadata rather than converted.",
      path: "FORM.FORMINITHANDLER",
    });
  }

  const title = stringValue(formRaw.TITLE) ?? stringValue(propValue(formRaw.PROPERTIES, "TITLE")) ?? stringValue(parsed.attributes.name) ?? stringValue(formRaw.NAME) ?? "Untitled GOSS form";
  const name = stringValue(formRaw.NAME) ?? stringValue(parsed.attributes.name) ?? title;
  const form: NeutralForm = {
    format: NEUTRAL_FORMAT,
    version: NEUTRAL_VERSION,
    id: stringValue(parsed.attributes.id) ?? stringValue(formRaw.ID) ?? name,
    name,
    title,
    sections,
  };
  if (parsed.description && parsed.description !== title) form.description = parsed.description;
  const emailAction = actions.emails.find((email) => stringValue(email.to));
  const to = emailAction ? stringValue(emailAction.to) : undefined;
  if (actions.messages.length > 0 || continueLabel || to) {
    form.submission = {};
    if (actions.messages.length > 0) form.submission.message = actions.messages[actions.messages.length - 1];
    if (continueLabel) form.submission.continueLabel = continueLabel;
    if (to) {
      form.submission.emailRecipients = to
        .split(/[;,]/)
        .map((value) => value.trim())
        .filter(Boolean);
    }
    const from = emailAction ? stringValue(emailAction.from) : undefined;
    if (from) form.submission.replyTo = from;
    if (!form.submission.continueLabel) form.submission.continueLabel = "Submit";
  }
  form.metadata = {
    source: {
      vendor: "goss",
      formId: stringValue(parsed.attributes.id) ?? stringValue(formRaw.ID) ?? name,
      formName: name,
      version: parsed.icmVersion,
      sourceUrl: options.sourceUrl,
      retrievedAt: options.retrievedAt,
    },
    extensions: {
      goss: {
        attributes: parsed.attributes,
        icmVersion: parsed.icmVersion,
        description: parsed.description,
        family: formRaw.FAMILY,
        familyId: formRaw.FAMILYID,
        access: formRaw.ACCESS,
        properties: pageProps,
        ...(initHandler && initHandler.trim() !== "" ? { formInitHandler: initHandler } : {}),
        actions,
        skippedTypes: [...skippedTypes],
        checkboxValues: Object.fromEntries(checkboxValues),
      },
    },
    ...(issues.length ? { conversion: issues } : {}),
  };
  form.flow = buildGossFlow(pages, pageSectionIds, actions, form);
  return { form, sourceFormat: "goss", issues };
}

function buildGossFlow(
  pages: GossPage[],
  pageSectionIds: Map<GossPage, string>,
  actions: GossActions,
  form: NeutralForm,
): NeutralFlow {
  const flowActions: NeutralAction[] = [];
  actions.messages.forEach((message, index) => {
    flowActions.push({ id: `goss-message-${index + 1}`, type: "message", title: "Show confirmation message", config: { message } });
  });
  actions.emails.forEach((email, index) => {
    flowActions.push({
      id: `goss-email-${index + 1}`,
      type: "email",
      title: `Send email${typeof email.to === "string" && email.to ? ` to ${email.to}` : ""}`,
      config: email,
    });
  });
  actions.skipped
    .filter((entry) => (entry.type ?? "").startsWith("ACTION") && entry.type !== "ACTIONMESSAGE" && entry.type !== "ACTIONEMAIL")
    .forEach((entry, index) => {
      const type = entry.type === "ACTIONDATABASE" ? "database" : "custom";
      flowActions.push({
        id: `goss-${type}-${index + 1}`,
        type,
        title: entry.type,
        config: { name: entry.name, properties: entry.raw.PROPERTIES?.["CLASS"]?.VALUE, rawType: entry.type },
      });
    });
  const stages: NeutralStage[] = [];
  const pageStages: Array<{ page: GossPage; stageId: string; sectionId: string }> = [];
  for (const page of pages) {
    const sectionId = pageSectionIds.get(page);
    if (!sectionId) continue;
    const title = stringValue(propValue(page.PROPERTIES, "TITLE")) ?? stringValue(page.NAME) ?? sectionId;
    pageStages.push({ page, stageId: `page-${sectionId}`, sectionId });
  }
  pageStages.forEach((entry, index) => {
    stages.push({
      id: entry.stageId,
      title: stringValue(propValue(entry.page.PROPERTIES, "TITLE")) ?? entry.page.NAME ?? entry.sectionId,
      type: "form",
      sectionId: entry.sectionId,
      next: index < pageStages.length - 1 ? pageStages[index + 1]!.stageId : "confirmation",
      layout: { x: 80 + index * 280, y: 120 },
      extensions: { goss: { pageId: entry.page.ID, pageName: entry.page.NAME } },
    });
  });
  stages.push({
    id: "confirmation",
    title: "Confirmation",
    type: "confirmation",
    next: null,
    actions: flowActions,
    layout: { x: 80 + pageStages.length * 280, y: 120 },
  });
  return {
    id: `${form.id}-flow`,
    name: `${form.title ?? form.name} flow`,
    start: pageStages[0]?.stageId ?? "confirmation",
    stages,
    metadata: { sourceVendor: "goss" },
  };
}

/** Parse a GOSS XML export and convert it to a neutral form. */
export function gossXmlToNeutral(source: string, options: { sourceUrl?: string; retrievedAt?: string } = {}): ConversionResult<NeutralForm> {
  let parsed: ParsedGossXml;
  try {
    parsed = parseGossXml(source);
  } catch (error) {
    throw new Error(`Could not parse GOSS form: ${error instanceof Error ? error.message : String(error)}`);
  }
  return gossDocumentToNeutral(parsed, options);
}

/** Cheap content sniff used by the unified importer. */
export function looksLikeGossXml(value: unknown): boolean {
  return typeof value === "string" && /^\s*<\?xml[\s\S]*?<icm\b|<icm\b/i.test(value) && /FORM/.test(value);
}
