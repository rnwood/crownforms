import { unzipSync } from "fflate";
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
  walkNeutralFields,
} from "./types";
import { translateSimpleCondition } from "./powerpages-condition";

/**
 * Jadu XFP export converter.
 *
 * Supports both public export generations:
 * - library exports (`version.sections`, `guid` hashes/class names, `text`,
 *   `field`/`type`/`value` action mappings, `misc/placeholders.json`), and
 * - the newer builder shape (`liveVersion.pageSections`, `componentGUID`,
 *   `title`, `destination`/`source` mappings, inline placeholders).
 *
 * A package is a map of relative paths to JSON text; `jaduZipToNeutral`
 * unpacks ZIP archives first.
 */

interface JaduQuestionSetting {
  name?: string;
  value?: unknown;
}

interface JaduQuestion {
  componentGUID?: string;
  guid?: string;
  settings?: JaduQuestionSetting[] | Record<string, unknown>;
  name?: string;
  text?: string;
  title?: string;
  discr?: string;
  number?: number;
}

interface JaduStructureNode {
  type?: string;
  name?: string;
  elements?: unknown[];
}

interface JaduPageSection {
  showTitle?: unknown;
  clause?: string | null;
  clauseType?: string | null;
  data?: string | null;
  hideInitially?: unknown;
  triggerQuestionName?: string | null;
  triggerQuestionSecondaryField?: string | null;
  triggerQuestionSection?: string | null;
  triggerOperator?: string | null;
  triggerAnswerValue?: unknown;
  isRepeatableQuestion?: unknown;
  repeatableQuestionSettings?: unknown[];
  name?: string;
  title?: string;
  questions?: JaduQuestion[] | Record<string, JaduQuestion>;
  structure?: string;
  discr?: string;
}

interface JaduTemplateMetadata {
  id?: number;
  title?: string;
  instructions?: string;
  contentPlaceholders?: unknown[];
}

interface JaduTemplate {
  id?: number;
  isFormSpecific?: boolean;
  liveVersion?: { metadata?: JaduTemplateMetadata; pageSections?: JaduPageSection[] };
  version?: { metadata?: JaduTemplateMetadata; sections?: JaduPageSection[] };
  formID?: number;
}

interface JaduPage {
  id?: number | string;
  templateID?: number;
  metadata?: { id?: number; title?: string; instructions?: string };
}

interface JaduBranch {
  pageID?: string | number | null;
  clause?: string | null;
  clauseType?: string | null;
  data?: string | null;
  logicID?: string | number | null;
  questionName?: string | null;
  questionPageID?: string | number | null;
  questionSecondaryField?: string | null;
  sectionName?: string | null;
  ruleNumber?: number | string | null;
  conditionNumber?: number | string | null;
  conditionOptionID?: string | null;
  conditionOperator?: string | null;
  conditionLiteralValue?: unknown;
  conditionLiteralValueTwo?: unknown;
  goToPageID?: string | number | null;
}

interface JaduMapping {
  field?: string;
  destination?: string;
  type?: string;
  value?: unknown;
  secondaryValue?: unknown;
  label?: string;
  source?: { value?: unknown; type?: string; guid?: string; [key: string]: unknown };
  contentPlaceholders?: unknown[];
}

interface JaduActionTemplate {
  id?: number;
  actionType?: string;
  title?: string;
  mappings?: JaduMapping[];
}

interface JaduRuleAction {
  id?: number;
  actionType?: string;
  template?: number | string;
  data?: string;
  inputs?: unknown[];
  actionNotifications?: unknown[];
}

interface JaduRule {
  title?: string;
  runtime?: string;
  runTime?: string;
  enabled?: boolean;
  actions?: JaduRuleAction[];
  clauseStructure?: unknown[];
  clauseGroups?: unknown[];
}

interface JaduPlaceholder {
  contentIdentifier?: string;
  contentType?: string;
  field?: string | number;
  type?: string;
  value?: unknown;
  secondaryValue?: unknown;
}

interface JaduLogicInput {
  field?: string;
  type?: string;
  value?: unknown;
  secondaryValue?: unknown;
}

interface JaduLogic {
  id?: number;
  name?: string;
  type?: string;
  internalOnly?: boolean;
  formula?: string;
  decimalPlaces?: number | null;
  inputs?: JaduLogicInput[];
  conditional?: unknown;
}

interface JaduPrefill {
  pageID?: string | number;
  sectionName?: string;
  questionName?: string;
  questionSecondaryField?: string | null;
  sourceType?: string;
  sourceValue?: unknown;
  sourceSecondaryField?: string | null;
  clearable?: unknown;
  [key: string]: unknown;
}

/* -------------------------------------------------------------------------- */
/* Small value and JSON helpers                                               */
/* -------------------------------------------------------------------------- */

function normalisePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.?\//, "");
}

function buildFileIndex(files: Record<string, string>): Map<string, string> {
  const index = new Map<string, string>();
  for (const [path, content] of Object.entries(files)) index.set(normalisePath(path).toLowerCase(), content);
  return index;
}

function readText(index: Map<string, string>, path: string): string | undefined {
  return index.get(normalisePath(path).toLowerCase());
}

function readJson<T>(index: Map<string, string>, path: string): T | undefined {
  const text = readText(index, path);
  if (text === undefined) return undefined;
  return JSON.parse(text) as T;
}

function filesWithPrefix(files: Record<string, string>, prefix: string): Array<{ path: string; content: string }> {
  const lower = prefix.toLowerCase();
  return Object.entries(files)
    .map(([path, content]) => ({ path: normalisePath(path), content }))
    .filter((entry) => entry.path.toLowerCase().startsWith(lower))
    .sort((a, b) => a.path.localeCompare(b.path));
}

function maybeNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function textValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

function toBoolean(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === "string") return ["true", "1", "yes", "on"].includes(value.trim().toLowerCase());
  return false;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function asArray<T = unknown>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (value && typeof value === "object") return Object.values(value as Record<string, unknown>) as T[];
  return [];
}

function parseJsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

function quoteCrown(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\t/g, "\\t")}'`;
}

function isNumericText(value: string): boolean {
  return value.trim() !== "" && Number.isFinite(Number(value));
}

/* -------------------------------------------------------------------------- */
/* Component, setting and key registries                                      */
/* -------------------------------------------------------------------------- */

const COMPONENT_HASH_TYPES: Record<string, string> = {
  "7d7527893d7f786c9073e6a651a9c26181d9a661": "TextField",
  "39c1d58d95f4fbb636ae61c4dccd9992ce707c24": "TextArea",
  "7d71b3ba5a3ceb554862ccadb50244fbdb3a65c0": "TextBlock",
  "76adf3309e62cdac1a38c983ba08cc2ca8519dbd": "RadioButtons",
  "35af7c223e8fbb8346e66f3402cd1509c3b7fa71": "Checkboxes",
  "18eeb80469e722d4f3513ee0c5b183da219c6975": "Dropdown",
  "51128cb652b0e7d12d391781cffde80d4e26ca8b": "Date",
  "9aca8a0e8fed454c7df8d60bf87b8f3ba70e844e": "FileUpload",
  "204deffae05ef305ebf8d0999cffaa428e7c6e56": "HiddenField",
  "275aa1b1a2b5d9007539f71ea4b0361eee221c60": "Location",
  "a01706048b5a699796efb79159d64baad7638bb1": "EventBooking",
  "dafc7be1f6e3057017f8b0a86d50373130ca5da0": "IntegratedComponent",
};

const COMPONENT_TYPES: Record<string, NeutralFieldType> = {
  TextField: "text",
  TextArea: "textarea",
  TextBlock: "html",
  RadioButtons: "radio",
  Dropdown: "select",
  Checkboxes: "checkboxes",
  Date: "date",
  FileUpload: "file",
  HiddenField: "hidden",
  Location: "map",
  EventBooking: "unknown",
  IntegratedComponent: "unknown",
};

function componentIdentity(question: JaduQuestion): { component: string; rawGuid: string; type: NeutralFieldType } {
  const rawGuid = (textValue(question.componentGUID) ?? textValue(question.guid) ?? "").trim();
  if (!rawGuid) return { component: "(missing)", rawGuid, type: "unknown" };
  const lower = rawGuid.toLowerCase();
  const fromHash = COMPONENT_HASH_TYPES[lower];
  if (fromHash) return { component: fromHash, rawGuid, type: COMPONENT_TYPES[fromHash] ?? "unknown" };
  const shortName = rawGuid.split("\\").pop() ?? rawGuid;
  const base = shortName.replace(/Component$/i, "").replace(/^Jadu.*\\/i, "");
  if (COMPONENT_TYPES[base]) return { component: base, rawGuid, type: COMPONENT_TYPES[base]! };
  // Legacy hashes may be prefixed or suffixed; keep the original identifier for traceability.
  return { component: rawGuid.length > 24 ? `${rawGuid.slice(0, 12)}…` : rawGuid, rawGuid, type: "unknown" };
}

function settingsMap(question: JaduQuestion): Map<string, unknown> {
  const map = new Map<string, unknown>();
  if (Array.isArray(question.settings)) {
    for (const setting of question.settings) {
      if (setting && typeof setting.name === "string") map.set(setting.name, setting.value);
    }
  } else if (question.settings && typeof question.settings === "object") {
    for (const [key, value] of Object.entries(question.settings)) map.set(key, value);
  }
  return map;
}

interface JaduQuestionRef {
  question: JaduQuestion;
  sectionName?: string;
  pageId?: string;
}

interface JaduRegistry {
  usedKeys: Set<string>;
  byName: Map<string, string>;
  byComposite: Map<string, string>;
  byQuestion: Map<JaduQuestion, string>;
  byPageName: Map<string, string>;
  logicById: Map<string, string>;
  logicByName: Map<string, string>;
}

function questionName(question: JaduQuestion): string {
  return textValue(question.name) ?? textValue(question.title) ?? textValue(question.text) ?? componentIdentity(question).component;
}

function questionLabel(question: JaduQuestion): string {
  return textValue(question.title) ?? textValue(question.text) ?? questionName(question);
}

function questionKeyBase(question: JaduQuestion): string {
  const rawName = questionName(question);
  // Jadu library question names are opaque hashes ("q" + 40 hex chars); use the human label for a readable key.
  if (/^q[0-9a-f]{16,}$/i.test(rawName)) {
    const label = questionLabel(question);
    return label.trim() || rawName;
  }
  return rawName;
}

function registerQuestion(registry: JaduRegistry, question: JaduQuestion, pageId: string | undefined, sectionName: string | undefined): string {
  const existing = registry.byQuestion.get(question);
  if (existing) return existing;
  const rawName = questionName(question);
  const key = uniqueNeutralIdentifier(questionKeyBase(question), registry.usedKeys, "question");
  registry.byQuestion.set(question, key);
  if (!registry.byName.has(rawName)) registry.byName.set(rawName, key);
  if (pageId !== undefined && sectionName !== undefined) {
    const composite = `${pageId}-${sectionName}-${rawName}`;
    if (!registry.byComposite.has(composite)) registry.byComposite.set(composite, key);
  }
  if (pageId !== undefined && !registry.byPageName.has(`${pageId}|${rawName}`)) registry.byPageName.set(`${pageId}|${rawName}`, key);
  return key;
}

function lookupQuestionKey(
  registry: JaduRegistry,
  query: { questionName?: string | null; pageId?: string | number | null; sectionName?: string | null },
): string | undefined {
  const name = textValue(query.questionName);
  if (!name) return undefined;
  if (query.pageId !== null && query.pageId !== undefined && query.sectionName) {
    const composite = registry.byComposite.get(`${String(query.pageId)}-${query.sectionName}-${name}`);
    if (composite) return composite;
  }
  if (query.pageId !== null && query.pageId !== undefined) {
    const pageMatch = registry.byPageName.get(`${String(query.pageId)}|${name}`);
    if (pageMatch) return pageMatch;
  }
  return registry.byName.get(name);
}

function lookupAnswerReference(registry: JaduRegistry, reference: string): string | undefined {
  const direct = registry.byComposite.get(reference);
  if (direct) return direct;
  return registry.byName.get(reference);
}

/* -------------------------------------------------------------------------- */
/* Jadu expressions → Crown Expression                                        */
/* -------------------------------------------------------------------------- */

function comparisonExpression(left: string, operator: string | null | undefined, right?: unknown, rightTwo?: unknown): string | null {
  const op = (operator ?? "").trim().toLowerCase();
  if (!op) return null;
  const literalText = right === null || right === undefined ? "" : String(right);
  const literal = quoteCrown(literalText);
  const numericLiteral = isNumericText(literalText) ? literalText.trim() : null;
  switch (op.replace(/\s+/g, " ")) {
    case "equal":
    case "equals":
    case "is equal to":
    case "=":
    case "==":
      return `text(${left}) == ${quoteCrown(literalText)}`;
    case "not equal":
    case "not equals":
    case "is not equal to":
    case "!=":
    case "<>":
      return `text(${left}) != ${quoteCrown(literalText)}`;
    case "greater than":
    case "is greater than":
      return numericLiteral !== null ? `number(${left}) > ${numericLiteral}` : `text(${left}) > ${literal}`;
    case "greater equal":
    case "greater than or equal":
    case "greater than or equal to":
    case "is greater than or equal to":
      return numericLiteral !== null ? `number(${left}) >= ${numericLiteral}` : `text(${left}) >= ${literal}`;
    case "less than":
    case "is less than":
      return numericLiteral !== null ? `number(${left}) < ${numericLiteral}` : `text(${left}) < ${literal}`;
    case "less equal":
    case "less than or equal":
    case "less than or equal to":
    case "is less than or equal to":
      return numericLiteral !== null ? `number(${left}) <= ${numericLiteral}` : `text(${left}) <= ${literal}`;
    case "between":
      if (numericLiteral === null || rightTwo === null || rightTwo === undefined) return null;
      return `(number(${left}) >= ${numericLiteral} and number(${left}) <= ${String(rightTwo).trim()})`;
    case "contains":
    case "selection contains":
      return `contains(${left}, ${literal})`;
    case "not contains":
    case "does not contain":
      return `not (contains(${left}, ${literal}))`;
    case "icontains":
      return `contains(${left}, ${literal}, true)`;
    case "was answered":
    case "is answered":
    case "answered":
    case "is not empty":
      return `notEmpty(${left})`;
    case "was not answered":
    case "is not answered":
    case "not answered":
    case "is empty":
      return `empty(${left})`;
    case "matches":
      return `matches(${left}, ${literal})`;
    case "in":
      return `text(${left}) in ${literal}`;
    default:
      return null;
  }
}

function combineConditions(parts: string[], mode: "and" | "or"): string {
  if (parts.length === 1) return parts[0]!;
  return `(${parts.map((part) => `(${part})`).join(` ${mode} `)})`;
}

function clauseTypeName(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return "";
  const lower = value.toLowerCase();
  if (lower.includes("questionclause")) return "question";
  if (lower.includes("pageclause")) return "page";
  if (lower.includes("channelclause")) return "channel";
  if (lower.includes("signedin") || lower.includes("signed-in") || lower.includes("onbehalf") || lower.includes("administrator")) return "signedin";
  if (lower.includes("usertype") || lower.includes("userclause") || lower.includes("userrole")) return "user";
  if (lower.includes("dayclause") || lower.includes("dayofweek") || lower.includes("weekdayclause")) return "day";
  if (lower.includes("timeclause")) return "time";
  if (lower.includes("dateclause")) return "date";
  if (lower === "date" || lower === "day" || lower === "time" || lower === "usertype") return lower;
  // Legacy hashed clause identifiers from public Jadu library exports.
  if (lower === "002ff598115d84595ffeee6219cb5c03d3a1d4a6") return "question";
  if (lower === "fb06270f7c212baabc8749ffc36e49dc8f321548") return "page";
  if (lower === "66d31946de2a6716a133eaf6f4029ef227310866") return "channel";
  return "unknown";
}

function resolveClauseReference(raw: unknown, registry: JaduRegistry): string | undefined {
  const payload = asRecord(typeof raw === "string" ? parseJsonValue(raw) : raw);
  if (payload) {
    const refValue = textValue(payload.value) ?? "";
    const refType = (textValue(payload.type) ?? "answer").toLowerCase();
    if (refType === "logic") return registry.logicById.get(refValue) ?? registry.logicByName.get(refValue);
    if (refType === "answer" || refType === "question") return lookupAnswerReference(registry, refValue);
    return undefined;
  }
  if (typeof raw === "string" && raw.trim() !== "") return lookupAnswerReference(registry, raw.trim());
  return undefined;
}

function clauseDataRecord(rawData: unknown): Record<string, unknown> | undefined {
  if (typeof rawData === "string") {
    const parsed = asRecord(parseJsonValue(rawData));
    if (parsed) return parsed;
    const trimmed = rawData.trim();
    return trimmed ? { value: trimmed } : undefined;
  }
  return asRecord(rawData);
}

function clauseFieldKey(record: Record<string, unknown>, registry: JaduRegistry): string | undefined {
  for (const key of ["question", "questionName", "field", "questionReference", "dateQuestion", "answerQuestion"]) {
    const raw = record[key];
    if (raw === null || raw === undefined || raw === "") continue;
    const direct = resolveClauseReference(raw, registry);
    if (direct) return direct;
    const name = textValue(raw);
    if (!name) continue;
    const byName = lookupQuestionKey(registry, {
      questionName: name,
      pageId: textValue(record.pageID) ?? textValue(record.questionPageID),
      sectionName: textValue(record.sectionName),
    });
    if (byName) return byName;
  }
  return undefined;
}

function translateQuestionClauseData(
  rawData: unknown,
  registry: JaduRegistry,
  fallbackPageId?: string,
  fallbackSection?: string,
): string | null {
  const data = asRecord(typeof rawData === "string" ? parseJsonValue(rawData) : rawData);
  if (!data) return null;
  const rawQuestion = data.question;
  const questionPayload = typeof rawQuestion === "string" ? asRecord(parseJsonValue(rawQuestion)) : asRecord(rawQuestion);
  let key: string | undefined;
  if (questionPayload) {
    const refValue = textValue(questionPayload.value) ?? "";
    const refType = textValue(questionPayload.type) ?? "answer";
    if (refType === "logic") {
      key = registry.logicById.get(refValue) ?? registry.logicByName.get(refValue);
    } else if (refType === "answer" || refType === "question") {
      key = lookupAnswerReference(registry, refValue);
    } else if (refType === "static" || refType === "staticText") {
      key = undefined;
    }
  } else if (typeof rawQuestion === "string" && rawQuestion.trim() !== "") {
    key = lookupAnswerReference(registry, rawQuestion.trim());
  }
  if (!key) {
    // Composite fields can also appear as separate keys.
    key = lookupQuestionKey(registry, { questionName: textValue(data.questionName), pageId: textValue(data.pageID) ?? fallbackPageId, sectionName: textValue(data.sectionName) ?? fallbackSection });
  }
  if (!key) return null;
  const action = textValue(data.action) ?? textValue(data.operator) ?? "";
  const answer = data.answer ?? data.value ?? data.literalValue ?? data.conditionLiteralValue;
  return comparisonExpression(key, action, answer);
}

interface ClauseOperand {
  expression: string;
  normalized: string;
  isField: boolean;
}

function normalizedDateExpression(expression: string): string {
  return `formatDate(${expression}, 'yyyy-MM-dd')`;
}

function normalizeTimeLiteral(value: string): string {
  const trimmed = value.trim();
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(trimmed);
  if (!match) return trimmed;
  return `${match[1]!.padStart(2, "0")}:${match[2]}`;
}

function isTodayToken(value: string): boolean {
  return ["today", "current", "currentdate", "current date", "currenttime", "current time", "now"].includes(value.trim().toLowerCase());
}

function dateOperandFromRaw(raw: unknown, registry: JaduRegistry): ClauseOperand | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const parsed = asRecord(parseJsonValue(trimmed));
    if (parsed) return dateOperandFromRaw(parsed, registry);
    if (isTodayToken(trimmed)) {
      return { expression: "today()", normalized: normalizedDateExpression("today()"), isField: false };
    }
    const field = lookupAnswerReference(registry, trimmed);
    if (field) return { expression: field, normalized: normalizedDateExpression(field), isField: true };
    return { expression: quoteCrown(trimmed), normalized: normalizedDateExpression(quoteCrown(trimmed)), isField: false };
  }
  const record = asRecord(raw);
  if (!record) return undefined;
  const type = (textValue(record.type) ?? textValue(record.sourceType) ?? "").toLowerCase();
  if (["answer", "question", "field", "logic", "questionresponse"].includes(type)) {
    const key = resolveClauseReference(record, registry);
    if (key) return { expression: key, normalized: normalizedDateExpression(key), isField: true };
  }
  if (type === "today" || type === "current" || type === "currentdate" || type === "now") {
    return { expression: "today()", normalized: normalizedDateExpression("today()"), isField: false };
  }
  const field = clauseFieldKey(record, registry);
  if (field) return { expression: field, normalized: normalizedDateExpression(field), isField: true };
  if (type === "static" || type === "statictext" || type === "literal" || type === "specificdate" || type === "date") {
    const literal = textValue(record.value) ?? textValue(record.date) ?? textValue(record.literalValue) ?? "";
    return { expression: quoteCrown(literal), normalized: normalizedDateExpression(quoteCrown(literal)), isField: false };
  }
  return dateOperandFromRaw(record.value ?? record.date ?? record.dateValue ?? record.literalValue ?? record.answer, registry);
}

function timeOperandFromRaw(raw: unknown, registry: JaduRegistry): ClauseOperand | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const parsed = asRecord(parseJsonValue(trimmed));
    if (parsed) return timeOperandFromRaw(parsed, registry);
    if (isTodayToken(trimmed)) {
      const nowExpression = "formatDate(now(), 'HH:mm')";
      return { expression: nowExpression, normalized: nowExpression, isField: false };
    }
    const field = lookupAnswerReference(registry, trimmed);
    if (field) return { expression: field, normalized: field, isField: true };
    const literal = quoteCrown(normalizeTimeLiteral(trimmed));
    return { expression: literal, normalized: literal, isField: false };
  }
  const record = asRecord(raw);
  if (!record) return undefined;
  const type = (textValue(record.type) ?? textValue(record.sourceType) ?? "").toLowerCase();
  if (["answer", "question", "field", "logic", "questionresponse"].includes(type)) {
    const key = resolveClauseReference(record, registry);
    if (key) return { expression: key, normalized: key, isField: true };
  }
  if (type === "today" || type === "current" || type === "currenttime" || type === "now") {
    const nowExpression = "formatDate(now(), 'HH:mm')";
    return { expression: nowExpression, normalized: nowExpression, isField: false };
  }
  const field = clauseFieldKey(record, registry);
  if (field) return { expression: field, normalized: field, isField: true };
  return timeOperandFromRaw(record.value ?? record.time ?? record.timeValue ?? record.literalValue ?? record.answer, registry);
}

function normalizeDayName(raw: string): string | undefined {
  const lower = raw.trim().toLowerCase().replace(/\.$/, "");
  const full = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  if (full.includes(lower)) return lower;
  const short: Record<string, string> = {
    sun: "sunday",
    mon: "monday",
    tue: "tuesday",
    tues: "tuesday",
    wed: "wednesday",
    thu: "thursday",
    thur: "thursday",
    thurs: "thursday",
    fri: "friday",
    sat: "saturday",
  };
  if (short[lower]) return short[lower]!;
  if (/^[0-7]$/.test(lower)) {
    const n = Number(lower);
    return n === 0 || n === 7 ? "sunday" : full[n]!;
  }
  return undefined;
}

function dayNamesFromRaw(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.flatMap((entry) => dayNamesFromRaw(entry));
  const text = textValue(raw);
  if (!text) return [];
  const parts = text.split(/[,\s]+/).map((part) => part.trim()).filter(Boolean);
  const names: string[] = [];
  for (const part of parts) {
    const name = normalizeDayName(part);
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

function comparisonOperatorSymbol(operator: string): string | null {
  const op = operator.trim().toLowerCase().replace(/\s+/g, " ");
  if (["equal", "equals", "is", "is equal to", "on", "=", "==", "matches"].includes(op)) return "==";
  if (["not equal", "not equals", "is not", "is not equal to", "not", "!=", "<>", "does not equal"].includes(op)) return "!=";
  if (["before", "is before", "earlier than", "is earlier than", "less than", "is less than", "prior to", "<"].includes(op)) return "<";
  if (["after", "is after", "later than", "is later than", "greater than", "is greater than", ">"].includes(op)) return ">";
  if (["on or before", "before or equal", "before or on", "less than or equal", "less than or equal to", "less equal", "is less than or equal to", "is on or before", "<="].includes(op)) return "<=";
  if (["on or after", "after or equal", "after or on", "greater than or equal", "greater than or equal to", "greater equal", "is greater than or equal to", "is on or after", ">="].includes(op)) return ">=";
  if (op === "between") return "between";
  if (["was answered", "is answered", "answered", "is not empty"].includes(op)) return "notEmpty";
  if (["was not answered", "is not answered", "not answered", "is empty"].includes(op)) return "empty";
  return null;
}

function translateDateClauseData(data: Record<string, unknown>, registry: JaduRegistry): string | null {
  if (data.day !== undefined || data.dayOfWeek !== undefined || data.weekday !== undefined) {
    return translateDayClauseData(data, registry);
  }
  const questionKey = clauseFieldKey(data, registry);
  const operatorRaw = textValue(data.action) ?? textValue(data.operator) ?? textValue(data.conditionOperator) ?? "";
  const symbol = comparisonOperatorSymbol(operatorRaw);
  if (!symbol) return null;

  const dateCandidate = data.date ?? data.dateValue ?? data.subject ?? data.startDate;
  let left: ClauseOperand | undefined;
  let rightRaw: unknown;
  let rightTwoRaw: unknown;

  if (questionKey) {
    left = { expression: questionKey, normalized: normalizedDateExpression(questionKey), isField: true };
    rightRaw = data.answer ?? data.value ?? data.literalValue ?? data.compareDate ?? data.targetDate ?? data.dateValue ?? data.conditionLiteralValue ?? data.valueTwo;
    rightTwoRaw = data.valueTwo ?? data.literalValueTwo ?? data.answerTwo ?? data.endDate ?? data.toDate ?? data.conditionLiteralValueTwo;
    if (rightRaw === data.valueTwo && data.answer === undefined && data.value === undefined && data.literalValue === undefined && data.compareDate === undefined && data.targetDate === undefined && data.dateValue === undefined && data.conditionLiteralValue === undefined) {
      rightTwoRaw = undefined;
    }
  } else if (dateCandidate !== undefined) {
    left = dateOperandFromRaw(dateCandidate, registry);
    rightRaw = data.answer ?? data.value ?? data.literalValue ?? data.compareDate ?? data.targetDate ?? data.valueTwo ?? data.conditionLiteralValue;
    rightTwoRaw = data.valueTwo ?? data.literalValueTwo ?? data.answerTwo ?? data.endDate ?? data.toDate ?? data.conditionLiteralValueTwo;
    if (rightRaw === data.valueTwo && data.answer === undefined && data.value === undefined && data.literalValue === undefined && data.compareDate === undefined && data.targetDate === undefined && data.conditionLiteralValue === undefined) {
      rightTwoRaw = undefined;
    }
  } else {
    left = { expression: "today()", normalized: normalizedDateExpression("today()"), isField: false };
    rightRaw = data.answer ?? data.value ?? data.literalValue ?? data.compareDate ?? data.targetDate ?? data.conditionLiteralValue;
    rightTwoRaw = data.valueTwo ?? data.literalValueTwo ?? data.answerTwo ?? data.endDate ?? data.toDate ?? data.conditionLiteralValueTwo;
  }
  if (!left) return null;

  if (symbol === "empty") return `empty(${left.expression})`;
  if (symbol === "notEmpty") return `notEmpty(${left.expression})`;

  const right = rightRaw !== undefined ? dateOperandFromRaw(rightRaw, registry) : undefined;
  const rightTwo = rightTwoRaw !== undefined ? dateOperandFromRaw(rightTwoRaw, registry) : undefined;
  if (symbol === "between") {
    if (!right || !rightTwo) return null;
    return `(${left.normalized} >= ${right.normalized} and ${left.normalized} <= ${rightTwo.normalized})`;
  }
  const resolvedRight =
    right ??
    (symbol === "==" || symbol === "!=" || symbol === "<" || symbol === "<=" || symbol === ">" || symbol === ">="
      ? { expression: "today()", normalized: normalizedDateExpression("today()"), isField: false }
      : undefined);
  if (!resolvedRight) return null;
  return `${left.normalized} ${symbol} ${resolvedRight.normalized}`;
}

function translateDayClauseData(data: Record<string, unknown>, registry: JaduRegistry): string | null {
  const field = clauseFieldKey(data, registry);
  let subject = "lower(dayName(today()))";
  if (field) {
    subject = `lower(dayName(${field}))`;
  } else {
    const dateCandidate = data.date ?? data.dateValue ?? data.subject;
    if (dateCandidate !== undefined) {
      const operand = dateOperandFromRaw(dateCandidate, registry);
      if (operand) subject = `lower(dayName(${operand.expression}))`;
    }
  }
  const rawValues = data.day ?? data.dayOfWeek ?? data.weekday ?? data.days ?? data.value ?? data.answer ?? data.literalValue;
  const names = dayNamesFromRaw(rawValues);
  if (names.length === 0) return null;
  const operatorRaw = textValue(data.action) ?? textValue(data.operator) ?? textValue(data.conditionOperator) ?? "";
  const symbol = comparisonOperatorSymbol(operatorRaw);
  if (symbol === "empty") return `empty(${subject})`;
  if (symbol === "notEmpty") return `notEmpty(${subject})`;
  const negated = symbol === "!=";
  if (symbol !== null && symbol !== "==" && symbol !== "!=") return null;
  const parts = names.map((name) => `${subject} ${negated ? "!=" : "=="} ${quoteCrown(name)}`);
  return negated ? combineConditions(parts, "and") : combineConditions(parts, "or");
}

function translateTimeClauseData(data: Record<string, unknown>, registry: JaduRegistry): string | null {
  const field = clauseFieldKey(data, registry);
  const nowExpression = "formatDate(now(), 'HH:mm')";
  const left: ClauseOperand = field
    ? { expression: field, normalized: field, isField: true }
    : { expression: nowExpression, normalized: nowExpression, isField: false };
  const operatorRaw = textValue(data.action) ?? textValue(data.operator) ?? textValue(data.conditionOperator) ?? "";
  const symbol = comparisonOperatorSymbol(operatorRaw);
  if (!symbol) return null;
  if (symbol === "empty") return `empty(${left.expression})`;
  if (symbol === "notEmpty") return `notEmpty(${left.expression})`;
  const rightRaw = data.answer ?? data.value ?? data.time ?? data.timeValue ?? data.literalValue ?? data.compareTime ?? data.conditionLiteralValue;
  const right = rightRaw !== undefined ? timeOperandFromRaw(rightRaw, registry) : undefined;
  const resolvedRight = right ?? (symbol === "==" || symbol === "!=" || symbol === "<" || symbol === "<=" || symbol === ">" || symbol === ">=" ? { expression: nowExpression, normalized: nowExpression, isField: false } : undefined);
  if (!resolvedRight) return null;
  if (symbol === "between") return null;
  return `${left.normalized} ${symbol} ${resolvedRight.normalized}`;
}

function translateClause(clauseType: string | null | undefined, rawData: unknown, registry: JaduRegistry): string | null {
  const name = clauseTypeName(clauseType);
  if (name === "question") return translateQuestionClauseData(rawData, registry);
  const data = clauseDataRecord(rawData);
  if (!data) return null;
  if (name === "date") return translateDateClauseData(data, registry);
  if (name === "day") return translateDayClauseData(data, registry);
  if (name === "time") return translateTimeClauseData(data, registry);
  return null;
}

/* -------------------------------------------------------------------------- */
/* Questions                                                                  */
/* -------------------------------------------------------------------------- */

function parseAnswers(value: unknown, issue: (message: string) => void): { choices: NeutralChoice[]; emptyLabel?: string } {
  let parsed: unknown;
  if (typeof value === "string") {
    if (value.trim() === "") return { choices: [] };
    try {
      parsed = JSON.parse(value);
    } catch {
      issue("Could not parse the Jadu answers setting as JSON.");
      return { choices: [] };
    }
  } else if (Array.isArray(value)) {
    parsed = value;
  } else {
    return { choices: [] };
  }
  if (!Array.isArray(parsed)) return { choices: [] };
  const choices: NeutralChoice[] = [];
  let emptyLabel: string | undefined;
  for (const answer of parsed) {
    if (!answer || typeof answer !== "object") continue;
    const record = answer as Record<string, unknown>;
    const rawValue = record.value;
    const valueText = rawValue === null || rawValue === undefined ? "" : String(rawValue);
    const label = String(record.text ?? record.label ?? valueText).trim() || valueText;
    if (valueText === "" && !emptyLabel) {
      emptyLabel = label;
      continue;
    }
    choices.push({ value: valueText, label });
  }
  return { choices, emptyLabel };
}

function validationForCode(code: string, validation: NeutralValidation): boolean {
  if (code === "4") {
    validation.pattern = "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$";
    validation.patternMessage = "Enter a valid email address";
    return true;
  }
  if (code === "7") {
    validation.pattern = "^[0-9+()\\-\\s]{7,}$";
    validation.patternMessage = "Enter a valid phone number";
    return true;
  }
  return false;
}

function convertQuestion(
  question: JaduQuestion,
  key: string,
  registry: JaduRegistry,
  context: { pageId?: string; sectionName?: string },
  issues: ConversionIssue[],
  path: string,
): NeutralField {
  const { type, component, rawGuid } = componentIdentity(question);
  const settings = settingsMap(question);
  const label = questionLabel(question);
  const field: NeutralField = { key, type, label };
  const jadu: Record<string, unknown> = {
    componentGUID: question.componentGUID ?? question.guid ?? rawGuid,
    component,
    originalName: questionName(question),
  };
  if (context.pageId !== undefined) jadu.pageId = context.pageId;
  if (context.sectionName !== undefined) jadu.pageSection = context.sectionName;

  if (type === "unknown") {
    issues.push({
      severity: "warning",
      code: "jadu-component-unsupported",
      message: `Jadu component "${component}" on "${label}" is not mapped to a native field type; it is preserved as an unknown field with its settings.`,
      path,
    });
    jadu.settings = Object.fromEntries(settings.entries());
  }

  const help = textValue(settings.get("help"));
  if (help && help.trim() !== "") field.hint = help;
  if (component === "TextBlock") {
    const content = textValue(settings.get("value")) ?? help ?? "";
    field.content = content;
    field.label = label || "";
  }
  if (component === "HiddenField") field.hidden = true;
  if (toBoolean(settings.get("required"))) field.required = true;
  const requiredMessage = textValue(settings.get("required_message")) ?? textValue(settings.get("error"));
  if (field.required && requiredMessage) field.requiredMessage = requiredMessage;
  const defaultValue = settings.get("default_value") ?? settings.get("default");
  if (defaultValue !== undefined && defaultValue !== null && defaultValue !== "") field.defaultValue = defaultValue;
  if (component === "HiddenField") {
    const hiddenValue = settings.get("value");
    if (hiddenValue !== undefined && hiddenValue !== null && hiddenValue !== "" && field.defaultValue === undefined) field.defaultValue = hiddenValue;
  }
  const placeholder = textValue(settings.get("placeholder")) ?? textValue(settings.get("hint"));
  if (placeholder) field.placeholder = placeholder;
  const rows = maybeNumber(settings.get("rows"));
  const columns = maybeNumber(settings.get("cols") ?? settings.get("columns"));
  if (rows !== undefined || columns !== undefined) {
    field.layout = { ...(field.layout ?? {}), ...(rows !== undefined ? { rows } : {}), ...(columns !== undefined ? { columns } : {}) };
  }
  if (toBoolean(settings.get("internal_only"))) jadu.internalOnly = true;
  if (toBoolean(settings.get("public_only"))) jadu.publicOnly = true;
  const inputPurpose = textValue(settings.get("input_purpose"));
  if (inputPurpose) jadu.inputPurpose = inputPurpose;

  if (type === "radio" || type === "checkboxes" || type === "select") {
    const parsedAnswers = parseAnswers(settings.get("answers"), (message) =>
      issues.push({ severity: "warning", code: "jadu-answers-invalid", message: `${message} (${label})`, path: `${path}.answers` }),
    );
    field.options = parsedAnswers.choices;
    const emptyOption = textValue(settings.get("empty_option")) ?? parsedAnswers.emptyLabel;
    if ((type === "select" || type === "radio") && emptyOption) field.selectLabel = emptyOption;
    if (field.options.length === 0) {
      issues.push({ severity: "warning", code: "jadu-choices-missing", message: `No answer choices found for "${label}".`, path });
    }
  }

  const validation: NeutralValidation = {};
  const validationCode = textValue(settings.get("validation")) ?? textValue(settings.get("validation_code"));
  if (validationCode) {
    if (validationForCode(validationCode, validation)) {
      jadu.validationCode = validationCode;
      const customMessage = textValue(settings.get("validation_message"));
      if (customMessage) validation.patternMessage = customMessage;
    } else {
      issues.push({
        severity: "warning",
        code: "jadu-validation-code-unknown",
        message: `Jadu validation code "${validationCode}" on "${label}" is not in the documented email/phone mapping; it is preserved in extensions.`,
        path: `${path}.validation`,
      });
      jadu.validationCode = validationCode;
    }
  }
  const answerLength = maybeNumber(settings.get("answer_length"));
  if (answerLength !== undefined && answerLength > 0) {
    validation.maxLength = answerLength;
    const maxMessage = textValue(settings.get("answer_length_message")) ?? textValue(settings.get("validation_message"));
    if (maxMessage) validation.maxLengthMessage = maxMessage;
  }
  if (type === "file") {
    const maxFiles = maybeNumber(settings.get("restrict-number-count"));
    if (maxFiles !== undefined && maxFiles > 0) validation.maxFiles = maxFiles;
    const accepted = textValue(settings.get("restrict-types"));
    if (accepted && accepted.trim() !== "") {
      const list = accepted.split(/[,\s]+/).map((entry) => entry.trim()).filter(Boolean);
      if (list.length > 0) validation.accept = list;
    }
  }
  if (type === "date") {
    if (toBoolean(settings.get("accept_only_past_dates"))) jadu.dateRestriction = "past";
    const rangeStart = textValue(settings.get("accept_only_dates_in_range_start"));
    const rangeEnd = textValue(settings.get("accept_only_dates_in_range_end"));
    if (toBoolean(settings.get("accept_only_dates_in_range")) && rangeStart && rangeEnd) {
      validation.min = rangeStart;
      validation.max = rangeEnd;
    }
    const defaultSpecific = textValue(settings.get("default_to_specific_date_value"));
    if (toBoolean(settings.get("default_to_specific_date")) && defaultSpecific && field.defaultValue === undefined) {
      field.defaultValue = defaultSpecific;
    }
  }
  const integrationType = textValue(settings.get("type"));
  if (component === "IntegratedComponent" && integrationType) jadu.integrationType = integrationType;
  if (Object.keys(validation).length > 0) field.validation = validation;
  if (toBoolean(settings.get("required"))) field.required = true;
  if (field.required && requiredMessage && !field.requiredMessage) field.requiredMessage = requiredMessage;

  field.extensions = { jadu };
  return field;
}

/* -------------------------------------------------------------------------- */
/* Logics → hidden calculated fields                                          */
/* -------------------------------------------------------------------------- */

function logicExpression(
  logic: JaduLogic,
  logicsById: Map<string, JaduLogic>,
  logicKeys: Map<string, string>,
  registry: JaduRegistry,
  issues: ConversionIssue[],
  path: string,
  active: Set<string> = new Set(),
): string | null {
  const logicName = textValue(logic.name) ?? `Logic ${logic.id ?? ""}`.trim();
  const type = (textValue(logic.type) ?? "").toLowerCase();
  if (type === "predefined") {
    issues.push({
      severity: "warning",
      code: "jadu-logic-predefined",
      message: `Predefined Jadu logic "${logicName}" (${textValue(logic.formula) ?? "no id"}) is preserved in metadata and not evaluated.`,
      path,
    });
    return null;
  }
  const inputs = new Map<string, JaduLogicInput>();
  for (const input of logic.inputs ?? []) if (input.field) inputs.set(input.field, input);

  const inputExpression = (token: string, mode: "maths" | "literal"): { expression: string; literal: boolean } | null => {
    const input = inputs.get(token);
    if (!input) return null;
    const typeName = (textValue(input.type) ?? "").toLowerCase();
    const value = textValue(input.value) ?? "";
    if (typeName === "static") {
      if (mode === "literal") return { expression: quoteCrown(value), literal: true };
      return { expression: isNumericText(value) ? value.trim() : quoteCrown(value), literal: true };
    }
    if (typeName === "answer" || typeName === "label") {
      const key = lookupAnswerReference(registry, value);
      if (!key) return null;
      if (typeName === "label") return { expression: `display(${key})`, literal: false };
      if (mode === "literal") return { expression: `text(${key})`, literal: false };
      return { expression: `number(${key})`, literal: false };
    }
    if (typeName === "logic") {
      const key = registry.logicById.get(value) ?? logicKeys.get(value);
      if (!key) return null;
      if (mode === "literal") return { expression: `text(${key})`, literal: false };
      return { expression: `number(${key})`, literal: false };
    }
    return null;
  };

  if (type === "maths" || type === "literal") {
    const parsed = parseJsonValue(logic.formula);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      issues.push({ severity: "warning", code: "jadu-logic-formula-missing", message: `Jadu logic "${logicName}" has no readable formula; it is preserved in metadata.`, path });
      return null;
    }
    if (type === "literal") {
      const parts: string[] = [];
      for (const rawToken of parsed) {
        const token = textValue(rawToken);
        if (token === undefined) return null;
        if (inputs.has(token)) {
          const resolved = inputExpression(token, "literal");
          if (!resolved) return null;
          parts.push(resolved.literal ? resolved.expression : resolved.expression);
        } else {
          parts.push(quoteCrown(token));
        }
      }
      return parts.length === 1 ? parts[0]! : `concat(${parts.join(", ")})`;
    }
    const parts: string[] = [];
    for (const rawToken of parsed) {
      const token = textValue(rawToken);
      if (token === undefined) return null;
      if (inputs.has(token)) {
        const resolved = inputExpression(token, "maths");
        if (!resolved) return null;
        parts.push(resolved.expression);
        continue;
      }
      const trimmed = token.trim();
      if (trimmed === "") continue;
      if (isNumericText(trimmed)) {
        parts.push(trimmed);
        continue;
      }
      if (["+", "-", "*", "/", "%", "(", ")", ","].includes(trimmed)) {
        parts.push(trimmed === "," ? "," : trimmed);
        continue;
      }
      if (trimmed.toLowerCase() === "mod") {
        parts.push("%");
        continue;
      }
      // Some exports include the operator as part of a token.
      if (/^[0-9+\-*/%().\s]+$/.test(trimmed)) {
        parts.push(trimmed);
        continue;
      }
      return null;
    }
    let expression = parts.join(" ");
    if (logic.decimalPlaces !== null && logic.decimalPlaces !== undefined) expression = `round(${expression}, ${logic.decimalPlaces})`;
    return expression;
  }

  if (type === "conditional") {
    return conditionalLogicExpression(logic, inputs, registry, issues, path);
  }

  issues.push({
    severity: "warning",
    code: "jadu-logic-unsupported",
    message: `Jadu logic "${logicName}" has unsupported type "${logic.type ?? "(none)"}"; it is preserved in metadata.`,
    path,
  });
  return null;
}

function conditionalLogicExpression(
  logic: JaduLogic,
  inputs: Map<string, JaduLogicInput>,
  registry: JaduRegistry,
  issues: ConversionIssue[],
  path: string,
): string | null {
  const conditional = asRecord(logic.conditional);
  if (!conditional) return null;
  const resolveClauseValue = (clause: unknown): { expression: string; isText: boolean } | null => {
    const record = asRecord(clause);
    if (!record) return null;
    const clauseType = (textValue(record.type) ?? "").toLowerCase();
    const value = asRecord(record.value);
    if (!value) return null;
    if (clauseType === "staticvalueclause") {
      const text = textValue(value.staticText) ?? "";
      return { expression: quoteCrown(text), isText: true };
    }
    if (clauseType === "logicclause") {
      const key = registry.logicById.get(textValue(value.logic) ?? "");
      return key ? { expression: key, isText: false } : null;
    }
    if (clauseType === "questionresponseclause") {
      const payload = asRecord(typeof value.question === "string" ? parseJsonValue(value.question) : value.question);
      if (!payload) return null;
      const ref = lookupAnswerReference(registry, textValue(payload.value) ?? "");
      return ref ? { expression: ref, isText: false } : null;
    }
    if (clauseType === "inputclause") {
      const input = inputs.get(textValue(value.input) ?? textValue(value.field) ?? "");
      if (!input) return null;
      const inputType = (textValue(input.type) ?? "").toLowerCase();
      if (inputType === "static") return { expression: quoteCrown(textValue(input.value) ?? ""), isText: true };
      if (inputType === "answer") {
        const key = lookupAnswerReference(registry, textValue(input.value) ?? "");
        return key ? { expression: key, isText: false } : null;
      }
      if (inputType === "logic") {
        const key = registry.logicById.get(textValue(input.value) ?? "");
        return key ? { expression: key, isText: false } : null;
      }
    }
    return null;
  };
  const compareClause = (clauseRecord: Record<string, unknown>): string | null => {
    const left = resolveClauseValue({ type: clauseRecord.clauseType, value: clauseRecord.clauseA });
    const right = clauseRecord.clauseB !== undefined ? resolveClauseValue({ type: clauseRecord.clauseBType, value: clauseRecord.clauseB }) : null;
    const a = asRecord(clauseRecord.clauseA);
    const b = asRecord(clauseRecord.clauseB);
    const operator = (textValue(clauseRecord.operator) ?? "").toLowerCase();
    if (!a) return null;
    const leftValue = resolveClauseValue(a);
    if (!leftValue) return null;
    if (operator === "is empty") return `empty(${leftValue.expression})`;
    if (operator === "is not empty") return `notEmpty(${leftValue.expression})`;
    if (!b) return null;
    const rightValue = resolveClauseValue(b);
    if (!rightValue) return null;
    const rightLiteral = rightValue.isText ? rightValue.expression : rightValue.expression;
    const leftExpr = leftValue.expression;
    switch (operator) {
      case "is equal to":
        return rightValue.isText ? `text(${leftExpr}) == text(${rightLiteral})` : `text(${leftExpr}) == text(${rightLiteral})`;
      case "is not equal to":
        return `text(${leftExpr}) != text(${rightLiteral})`;
      case "is greater than":
        return `number(${leftExpr}) > number(${rightLiteral})`;
      case "is greater than or equal to":
        return `number(${leftExpr}) >= number(${rightLiteral})`;
      case "is less than":
        return `number(${leftExpr}) < number(${rightLiteral})`;
      case "is less than or equal to":
        return `number(${leftExpr}) <= number(${rightLiteral})`;
      case "contains":
        return `contains(${leftExpr}, ${rightLiteral})`;
      case "does not contain":
        return `not (contains(${leftExpr}, ${rightLiteral}))`;
      default:
        return null;
    }
  };
  void inputs;
  const nestedGroup = (condition: Record<string, unknown>, combineWith: "or" | "and" = "or"): string | null => {
    const own = compareClause(condition);
    if (!own) return null;
    const extras: string[] = [];
    for (const nested of asArray<Record<string, unknown>>(condition.conditions)) {
      const nestedExpr = nestedCondition(nested);
      if (!nestedExpr) return null;
      extras.push(nestedExpr);
    }
    if (extras.length === 0) return own;
    const label = (textValue(condition.label) ?? "").toLowerCase();
    return combineConditions([own, ...extras], label.includes("and") ? "and" : combineWith);
  };
  const nestedCondition = (condition: Record<string, unknown>): string | null => {
    const own = nestedGroup(condition);
    return own;
  };
  const statements = asArray<Record<string, unknown>>(conditional.statements);
  if (statements.length === 0) return null;
  const elseValue = resolveClauseValue(conditional.else) ?? { expression: quoteCrown(""), isText: true };
  let expression = elseValue.expression;
  for (const statement of [...statements].reverse()) {
    const conditions = asArray<Record<string, unknown>>(statement.conditions);
    const parts: string[] = [];
    for (const condition of conditions) {
      const part = nestedCondition(condition);
      if (!part) {
        issues.push({
          severity: "warning",
          code: "jadu-logic-conditional-untranslated",
          message: `Conditional Jadu logic "${textValue(logic.name) ?? logic.id ?? ""}" contains a condition that could not be translated.`,
          path,
        });
        return null;
      }
      parts.push(part);
    }
    const test = combineConditions(parts, "and");
    const returned = resolveClauseValue(statement.return);
    if (!returned) return null;
    expression = `if(${test}, ${returned.expression}, ${expression})`;
  }
  return expression;
}

/* -------------------------------------------------------------------------- */
/* Page and section conversion                                                */
/* -------------------------------------------------------------------------- */

interface JaduSectionRuntime {
  raw: JaduPageSection;
  name: string;
  title: string;
  questions: JaduQuestion[];
  questionByName: Map<string, JaduQuestion>;
}

function structureNodes(structure: unknown): JaduStructureNode[] {
  const parsed = typeof structure === "string" ? parseJsonValue(structure) : structure;
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((node): node is JaduStructureNode => Boolean(node) && typeof node === "object");
}

function repeatableMeta(section: JaduPageSection): { minItems?: number; maxItems?: number; addLabel?: string } {
  const result: { minItems?: number; maxItems?: number; addLabel?: string } = {};
  for (const raw of section.repeatableQuestionSettings ?? []) {
    const entry = asRecord(raw);
    if (!entry) continue;
    const name = (textValue(entry.name) ?? "").toLowerCase();
    const value = entry.value;
    if (name === "required-count") {
      const count = maybeNumber(value);
      if (count !== undefined && count > 0) result.minItems = count;
    } else if (name === "max-answer-count") {
      const count = maybeNumber(value);
      if (count !== undefined && count > 0) result.maxItems = count;
    } else if (name === "button_label" || name === "button-label") {
      const label = textValue(value);
      if (label) result.addLabel = label;
    }
  }
  return result;
}

function sectionVisibility(section: JaduPageSection, pageId: string, context: { sectionByQuestions?: unknown }, registry: JaduRegistry, issues: ConversionIssue[], path: string): string | undefined {
  void context;
  const operator = textValue(section.triggerOperator);
  const triggerName = textValue(section.triggerQuestionName);
  if (!triggerName && !operator) {
    if (section.clauseType && section.data !== null && section.data !== undefined && section.data !== "") {
      const clauseExpression = translateClause(section.clauseType, section.data, registry);
      if (clauseExpression) return toBoolean(section.hideInitially) ? clauseExpression : `not (${clauseExpression})`;
      // Channel, user or page-visit clauses: runtime concepts (submission channel, user identity, visit state) are not available neutrally.
      issues.push({
        severity: "warning",
        code: "jadu-section-clause-unsupported",
        message: `Section clause on "${section.title ?? section.name ?? "section"}" is preserved in metadata but is not executed by the runtime.`,
        path,
      });
    }
    return undefined;
  }
  const key = lookupQuestionKey(registry, {
    questionName: triggerName,
    pageId: section.triggerQuestionSection ? pageId : pageId,
    sectionName: section.triggerQuestionSection ?? undefined,
  });
  if (!key) {
    issues.push({
      severity: "warning",
      code: "jadu-section-trigger-missing",
      message: `Section "${section.title ?? section.name ?? "section"}" is triggered by unknown question "${triggerName ?? "(none)"}"; its condition is preserved in metadata.`,
      path,
    });
    return undefined;
  }
  const expression = comparisonExpression(key, operator ?? "equal", section.triggerAnswerValue ?? "");
  if (!expression) {
    issues.push({
      severity: "warning",
      code: "jadu-section-trigger-operator-unsupported",
      message: `Section "${section.title ?? section.name ?? "section"}" uses trigger operator "${operator ?? "(none)"}" which is not translated; it is preserved in metadata.`,
      path,
    });
    return undefined;
  }
  // hideInitially=false with a trigger condition means the section starts visible and is hidden when matched.
  return toBoolean(section.hideInitially) ? expression : `not (${expression})`;
}

function convertPageSections(
  template: JaduTemplate,
  page: JaduPage,
  registry: JaduRegistry,
  issues: ConversionIssue[],
  templatePath: string,
): { fields: NeutralField[]; sectionCount: number; sectionExtensions: Record<string, unknown>[] } {
  const rawSections = template.version?.sections ?? template.liveVersion?.pageSections ?? [];
  const runtimes: JaduSectionRuntime[] = rawSections.map((raw) => {
    const name = textValue(raw.name) ?? textValue(raw.title) ?? `section_${rawSections.indexOf(raw) + 1}`;
    const title = textValue(raw.title) ?? name;
    const questions = asArray<JaduQuestion>(raw.questions).filter((question) => Boolean(question) && typeof question === "object");
    const questionByName = new Map<string, JaduQuestion>();
    for (const question of questions) {
      const qName = questionName(question);
      if (!questionByName.has(qName)) questionByName.set(qName, question);
    }
    return { raw, name, title, questions, questionByName };
  });
  const runtimeByName = new Map<string, JaduSectionRuntime>();
  for (const runtime of runtimes) if (!runtimeByName.has(runtime.name)) runtimeByName.set(runtime.name, runtime);
  const pageId = String(page.id ?? "");
  const visitedSections = new Set<JaduSectionRuntime>();
  const sectionExtensions: Record<string, unknown>[] = [];

  const convertOne = (question: JaduQuestion, runtime: JaduSectionRuntime, qPath: string): NeutralField | undefined => {
    const key = registry.byQuestion.get(question);
    if (!key) return undefined;
    return convertQuestion(question, key, registry, { pageId, sectionName: runtime.name }, issues, qPath);
  };

  const renderSection = (runtime: JaduSectionRuntime, overrideNodes: JaduStructureNode[] | undefined, isRoot: boolean): NeutralField[] => {
    if (visitedSections.has(runtime)) return [];
    visitedSections.add(runtime);
    const usedQuestions = new Set<JaduQuestion>();
    const fields: NeutralField[] = [];
    const nodes = overrideNodes ?? structureNodes(runtime.raw.structure);
    const visitNodes = (currentNodes: JaduStructureNode[], host: JaduSectionRuntime): void => {
      for (const node of currentNodes) {
        if (!node || typeof node !== "object") continue;
        if (node.type === "section") {
          const nested = node.name ? runtimeByName.get(node.name) : undefined;
          if (!nested) {
            if (node.name) {
              issues.push({
                severity: "warning",
                code: "jadu-nested-section-missing",
                message: `Nested section "${node.name}" was referenced in the structure of "${host.name}" but is not defined in the template.`,
                path: `${templatePath}.sections`,
              });
            }
            continue;
          }
          const nestedFields = renderSection(nested, node.elements ? structureNodes(node.elements) : undefined, false);
          fields.push(...nestedFields);
          continue;
        }
        if (node.type === "question" || (!node.type && node.name)) {
          const question = node.name ? host.questionByName.get(node.name) : undefined;
          if (question && !usedQuestions.has(question)) {
            usedQuestions.add(question);
            const converted = convertOne(question, host, `${templatePath}.sections[${host.name}].questions[${questionName(question)}]`);
            if (converted) fields.push(converted);
          }
        }
      }
    };
    visitNodes(nodes, runtime);
    // Append questions that were not listed in structure, in their declared order.
    for (const question of runtime.questions) {
      if (usedQuestions.has(question)) continue;
      usedQuestions.add(question);
      const converted = convertOne(question, runtime, `${templatePath}.sections[${runtime.name}].questions[${questionName(question)}]`);
      if (converted) fields.push(converted);
    }
    if (fields.length === 0) return [];

    const visibility = sectionVisibility(runtime.raw, pageId, {}, registry, issues, `${templatePath}.sections[${runtime.name}]`);
    const repeatable = toBoolean(runtime.raw.isRepeatableQuestion);
    const isMain = runtime.name === "main" || (runtime.title === "main" && !runtime.raw.title && !runtime.raw.name);
    const meaningfulTitle = Boolean(runtime.title && runtime.title !== "main");
    const shouldWrap = repeatable || Boolean(visibility) || (!isRoot && (meaningfulTitle || !isMain)) || (isRoot && !isMain);
    const extension: Record<string, unknown> = {
      pageSection: runtime.name,
      pageSectionTitle: runtime.title,
      clause: runtime.raw.clause ?? undefined,
      clauseType: runtime.raw.clauseType ?? undefined,
      hideInitially: runtime.raw.hideInitially ?? undefined,
      triggerQuestionName: runtime.raw.triggerQuestionName ?? undefined,
      triggerQuestionSecondaryField: runtime.raw.triggerQuestionSecondaryField ?? undefined,
      triggerQuestionSection: runtime.raw.triggerQuestionSection ?? undefined,
      triggerOperator: runtime.raw.triggerOperator ?? undefined,
      triggerAnswerValue: runtime.raw.triggerAnswerValue ?? undefined,
      isRepeatableQuestion: runtime.raw.isRepeatableQuestion ?? undefined,
      repeatableSettings: runtime.raw.repeatableQuestionSettings ?? [],
    };
    sectionExtensions.push({ pageSection: runtime.name, title: runtime.title, ...extension });
    if (!shouldWrap) return fields;
    if (repeatable) {
      const repeatMeta = repeatableMeta(runtime.raw);
      const key = uniqueNeutralIdentifier(runtime.name || "repeat", registry.usedKeys, "repeat");
      const repeater: NeutralField = {
        key,
        type: "repeater",
        label: meaningfulTitle ? runtime.title : "Items",
        addLabel: repeatMeta.addLabel ?? "Add another",
        removeLabel: "Remove",
        minItems: repeatMeta.minItems ?? 1,
        children: fields,
        extensions: { jadu: extension },
      };
      if (repeatMeta.maxItems !== undefined) repeater.maxItems = repeatMeta.maxItems;
      if (visibility) repeater.visibleWhen = visibility;
      return [repeater];
    }
    const groupKey = uniqueNeutralIdentifier(runtime.name || "section", registry.usedKeys, "section");
    const group: NeutralField = {
      key: groupKey,
      type: "group",
      label: meaningfulTitle ? runtime.title : runtime.name === "main" ? "" : runtime.title,
      children: fields,
      extensions: { jadu: extension },
    };
    if (visibility) group.visibleWhen = visibility;
    return [group];
  };

  const root = runtimeByName.get("main") ?? runtimes[0];
  const resultFields: NeutralField[] = [];
  if (root) resultFields.push(...renderSection(root, undefined, true));
  // Defensive: include any unreferenced sections with questions at the end of the page.
  for (const runtime of runtimes) {
    if (visitedSections.has(runtime) || runtime.questions.length === 0) continue;
    resultFields.push(...renderSection(runtime, undefined, false));
  }
  return { fields: resultFields, sectionCount: runtimes.length, sectionExtensions };
}

/* -------------------------------------------------------------------------- */
/* Actions, rules, submission                                                 */
/* -------------------------------------------------------------------------- */

const ACTION_HASH_NAMES: Record<string, string> = {
  f7df023a569a4e4bef43b91839fa1c8fcfd0f3ab: "CompletePageActionType",
  be4e8e2d0338ca30919508fcd48c7041e43bf54a: "EmailActionType",
  "1add43318b227e91ce6d3aae7ff4b4b31f45a0b0": "CreateCaseActionType",
  "767441aa082651b56bf29ad9119f89c230d61400": "AmendBookingDetailsActionType",
};

function actionTypeName(actionType: string | undefined): string {
  const raw = (actionType ?? "").trim();
  if (!raw) return "(none)";
  const mapped = ACTION_HASH_NAMES[raw.toLowerCase()];
  if (mapped) return mapped;
  return raw.split("\\").pop() ?? raw;
}

function actionKind(actionType: string | undefined): "message" | "email" | "integration" | "custom" {
  const name = actionTypeName(actionType).toLowerCase();
  if (name.includes("completepage") || name.includes("submissionmessage")) return "message";
  if (name.includes("email")) return "email";
  if (name.includes("createcase") || name.includes("amendbooking") || name.includes("booking") || name.includes("case") || name.includes("payment") || name.includes("document")) {
    return "integration";
  }
  return "custom";
}

interface NormalisedMapping {
  field: string;
  type?: string;
  value?: string;
  secondaryValue?: string;
  label?: string;
  placeholders: JaduPlaceholder[];
}

function normaliseMappings(template: JaduActionTemplate, placeholdersByIdentifier: Map<string, JaduPlaceholder[]>): NormalisedMapping[] {
  const templates: NormalisedMapping[] = [];
  for (const mapping of template.mappings ?? []) {
    const field = textValue(mapping.field) ?? textValue(mapping.destination) ?? "";
    if (!field) continue;
    const legacyValue = mapping.value;
    const builderValue = mapping.source?.value;
    const value = textValue(legacyValue) ?? textValue(builderValue);
    const type = textValue(mapping.type) ?? textValue(mapping.source?.type);
    const secondary = textValue(mapping.secondaryValue);
    const inline: JaduPlaceholder[] = [];
    if (Array.isArray(mapping.contentPlaceholders)) {
      for (const raw of mapping.contentPlaceholders) {
        const record = asRecord(raw);
        if (!record) continue;
        const inner = asRecord(record.mapping);
        const placeholderType = textValue(record.type) ?? textValue(inner?.type) ?? textValue(inner?.type);
        if (!placeholderType) continue;
        // Builder placeholders wrap a single mapping object; represent it like a misc/placeholders entry.
        const nestedType = textValue(inner?.type) ?? "";
        const normalised: JaduPlaceholder = {
          field: textValue(record.field) ?? "0",
          type: nestedType.includes("answer")
            ? "answer"
            : nestedType.includes("logic")
              ? "logic"
              : nestedType.includes("variable") || nestedType.includes("formvariable")
                ? "variable"
                : placeholderType,
          value: inner ?? undefined,
          contentType: "ActionTemplateMapping",
        };
        if (normalised.type === "answer" && inner) {
          const composite = `${textValue(inner.page) ?? ""}-${textValue(inner.sectionName) ?? ""}-${textValue(inner.questionName) ?? ""}`;
          normalised.value = composite !== "--" ? composite : textValue(inner.value) ?? "";
        } else if (normalised.type === "logic" && inner) {
          normalised.value = textValue(inner.value) ?? textValue(inner.logicId) ?? inner.logic ?? "";
        } else if (inner) {
          normalised.value = textValue(inner.value) ?? textValue(inner.guid) ?? inner;
        }
        inline.push(normalised);
      }
    }
    const templateId = textValue(template.id);
    const stored = placeholdersByIdentifier.get(`${templateId ?? ""}_${field}`) ?? [];
    const merged = new Map<string, JaduPlaceholder>();
    for (const placeholder of [...stored, ...inline]) {
      const key = String(placeholder.field ?? merged.size);
      if (!merged.has(key)) merged.set(key, placeholder);
    }
    templates.push({
      field,
      type,
      value,
      secondaryValue: secondary,
      label: textValue(mapping.label),
      placeholders: [...merged.values()].sort((a, b) => Number(a.field ?? 0) - Number(b.field ?? 0)),
    });
  }
  return templates;
}

function placeholderSummary(placeholders: JaduPlaceholder[], registry: JaduRegistry): Array<Record<string, unknown>> {
  return placeholders.map((placeholder) => {
    const result: Record<string, unknown> = {
      field: placeholder.field,
      type: placeholder.type,
    };
    const value = textValue(placeholder.value);
    if (value) {
      const mapped =
        (placeholder.type ?? "").toLowerCase() === "answer"
          ? lookupAnswerReference(registry, value)
          : (placeholder.type ?? "").toLowerCase() === "logic"
            ? registry.logicById.get(value)
            : undefined;
      result.value = value;
      if (mapped) result.field_key = mapped;
    } else if (placeholder.value && typeof placeholder.value === "object") {
      result.value = placeholder.value;
    }
    return result;
  });
}

function normaliseRuleClause(
  raw: unknown,
  registry: JaduRegistry,
): { expression?: string; issues: string[] } {
  const record = asRecord(raw);
  if (!record) return { issues: ["A Jadu rule clause is not an object."] };
  const clauseType = textValue(record.clauseType) ?? textValue(record.type);
  if (textValue(record.data)) {
    const expression = translateClause(clauseType, record.data, registry);
    return expression ? { expression, issues: [] } : { issues: [`Rule clause type "${clauseTypeName(clauseType) || clauseType || "unknown"}" could not be translated.`] };
  }
  if (textValue(record.clause)) {
    const translated = translateSimpleCondition(textValue(record.clause)!, "jadu-rule-clause");
    return translated.expression ? { expression: translated.expression, issues: [] } : { issues: translated.issues.map((issue) => issue.message) };
  }
  return { issues: ["Rule clause has no data."] };
}

function ruleConditionExpression(rule: JaduRule, registry: JaduRegistry): { expression?: string; issues: string[] } {
  const blocks: string[] = [];
  const issues: string[] = [];
  const structure = Array.isArray(rule.clauseStructure) ? rule.clauseStructure : [];
  for (const block of structure) {
    const clauses = Array.isArray(block) ? block : [block];
    const clauseExpressions: string[] = [];
    for (const clause of clauses) {
      const translated = normaliseRuleClause(clause, registry);
      if (translated.issues.length > 0 || !translated.expression) {
        issues.push(...translated.issues);
        continue;
      }
      clauseExpressions.push(translated.expression);
    }
    if (clauseExpressions.length > 0) blocks.push(combineConditions(clauseExpressions, "or"));
  }
  if (issues.length > 0 || (structure.length > 0 && blocks.length === 0)) return { issues: issues.length > 0 ? issues : ["Rule conditions could not be translated."] };
  if (blocks.length === 0) return { issues: [] };
  return { expression: combineConditions(blocks, "and"), issues: [] };
}

interface JaduSubmissionExtract {
  submission?: NeutralForm["submission"];
  actionTemplates: JaduActionTemplate[];
  rules: JaduRule[];
  emails: Array<Record<string, unknown>>;
  ruleActions: Array<{ template: JaduActionTemplate; mappingByField: Map<string, NormalisedMapping>; rule: JaduRule; ruleExpression?: string }>;
}

function extractSubmission(files: Record<string, string>, index: Map<string, string>, issues: ConversionIssue[], registry: JaduRegistry): JaduSubmissionExtract {
  void index;
  const rules: JaduRule[] = [];
  for (const entry of filesWithPrefix(files, "actions/rules/")) {
    if (!entry.path.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(entry.content) as JaduRule;
      rules.push(parsed);
    } catch {
      issues.push({ severity: "warning", code: "jadu-rule-invalid", message: `Could not parse action rule ${entry.path}.`, path: entry.path });
    }
  }
  const templateMap = new Map<string, JaduActionTemplate>();
  for (const entry of filesWithPrefix(files, "actions/templates/")) {
    if (!entry.path.endsWith(".json")) continue;
    try {
      const template = JSON.parse(entry.content) as JaduActionTemplate;
      if (template.id !== undefined && template.id !== null) templateMap.set(String(template.id), template);
    } catch {
      issues.push({ severity: "warning", code: "jadu-action-invalid", message: `Could not parse action template ${entry.path}.`, path: entry.path });
    }
  }
  const placeholdersByIdentifier = new Map<string, JaduPlaceholder[]>();
  const rawPlaceholders = readJson<JaduPlaceholder[]>(index, "misc/placeholders.json");
  if (Array.isArray(rawPlaceholders)) {
    for (const placeholder of rawPlaceholders) {
      if (!placeholder || typeof placeholder !== "object") continue;
      const identifier = textValue(placeholder.contentIdentifier);
      if (!identifier) continue;
      const list = placeholdersByIdentifier.get(identifier) ?? [];
      list.push(placeholder);
      placeholdersByIdentifier.set(identifier, list);
    }
  }

  const usedTemplates: JaduActionTemplate[] = [];
  const ruleActions: JaduSubmissionExtract["ruleActions"] = [];
  const seenRuleActions = new Set<string>();
  const pushRuleAction = (template: JaduActionTemplate, rule: JaduRule, ruleExpression: string | undefined): void => {
    const key = `${rule.title ?? ""}|${ruleExpression ?? ""}|${template.id ?? template.title ?? ""}`;
    if (seenRuleActions.has(key)) return;
    seenRuleActions.add(key);
    usedTemplates.push(template);
    const mappings = normaliseMappings(template, placeholdersByIdentifier);
    ruleActions.push({ template, mappingByField: new Map(mappings.map((mapping) => [mapping.field, mapping])), rule, ruleExpression });
  };
  for (const rule of rules) {
    if (rule.enabled === false) continue;
    const condition = ruleConditionExpression(rule, registry);
    if (condition.issues.length > 0) {
      issues.push({
        severity: "warning",
        code: "jadu-rule-condition-untranslated",
        message: `Rule "${rule.title ?? "(untitled)"}" has conditions that could not be translated; new actions from this rule are not guarded by a condition.`,
        path: "actions/rules",
      });
    }
    for (const action of rule.actions ?? []) {
      let templateId = action.template;
      if (templateId === undefined && typeof action.data === "string") {
        const data = asRecord(parseJsonValue(action.data));
        templateId = textValue(data?.template);
      }
      if (templateId === undefined || templateId === null) continue;
      const template = templateMap.get(String(templateId));
      if (!template) {
        issues.push({
          severity: "warning",
          code: "jadu-action-template-missing",
          message: `Rule "${rule.title ?? "(untitled)"}" references missing action template ${String(templateId)}.`,
          path: "actions/rules",
        });
        continue;
      }
      // Prefer the action type on the rule action when the template omits it.
      if (!template.actionType && action.actionType) template.actionType = action.actionType;
      pushRuleAction(template, rule, condition.expression);
    }
  }

  const submission: NonNullable<NeutralForm["submission"]> = {};
  const emails: Array<Record<string, unknown>> = [];
  const recipients = new Set<string>();
  let replyTo: string | undefined;
  for (const entry of ruleActions) {
    const { template, mappingByField } = entry;
    const kind = actionKind(template.actionType);
    if (kind === "message") {
      const content = mappingByField.get("content")?.value;
      if (content && !submission.message) submission.message = content;
    }
    if (kind === "email") {
      const to = mappingByField.get("template-to")?.value ?? mappingByField.get("to")?.value;
      if (to && !to.includes("{{")) {
        for (const address of to.split(/[;,]/).map((value) => value.trim()).filter(Boolean)) recipients.add(address);
      }
      const from = mappingByField.get("template-from")?.value ?? mappingByField.get("from")?.value;
      if (from && !from.includes("{{") && !replyTo) replyTo = from;
      emails.push({
        title: template.title,
        to,
        from,
        subject: mappingByField.get("template-subject")?.value ?? mappingByField.get("subject")?.value,
        content: mappingByField.get("content")?.value,
      });
    }
  }
  if (recipients.size) submission.emailRecipients = [...recipients];
  if (replyTo) submission.replyTo = replyTo;
  return {
    submission: Object.keys(submission).length > 0 ? submission : undefined,
    actionTemplates: usedTemplates,
    rules,
    emails,
    ruleActions,
  };
}

/* -------------------------------------------------------------------------- */
/* Flow construction                                                          */
/* -------------------------------------------------------------------------- */

function branchCondition(
  branch: JaduBranch,
  pageId: string,
  registry: JaduRegistry,
  unsupportedAnswerReferences: Set<string>,
): { expression?: string; issue?: string } {
  const legacyClause = textValue(branch.clause);
  if (legacyClause) {
    const translated = translateSimpleCondition(legacyClause, "structure/branching.json");
    if (translated.expression) return { expression: translated.expression };
    return { issue: `Branching clause "${legacyClause}" could not be parsed as a Crown Expression.` };
  }
  if (branch.clauseType && branch.data !== null && branch.data !== undefined && branch.data !== "") {
    const data = typeof branch.data === "string" ? parseJsonValue(branch.data) : branch.data;
    const expression = translateClause(branch.clauseType, data, registry);
    if (expression) return { expression };
    return { issue: `Branching clause type "${clauseTypeName(branch.clauseType) || branch.clauseType}" is not translated.` };
  }
  const logicId = textValue(branch.logicID);
  if (logicId) {
    const key = registry.logicById.get(logicId);
    if (!key) return { issue: `Branching logic ${logicId} is not present in misc/logics.` };
    const operator = textValue(branch.conditionOperator);
    if (!operator) {
      if (branch.conditionLiteralValue !== null && branch.conditionLiteralValue !== undefined && branch.conditionLiteralValue !== "") {
        const expression = comparisonExpression(key, "equal", branch.conditionLiteralValue);
        if (expression) return { expression };
      }
      return { expression: `notEmpty(${key})` };
    }
    const expression = comparisonExpression(key, operator, branch.conditionLiteralValue, branch.conditionLiteralValueTwo);
    if (expression) return { expression };
    return { issue: `Branching operator "${operator}" is not translated.` };
  }
  const question = textValue(branch.questionName);
  if (question) {
    const key = lookupQuestionKey(registry, {
      questionName: question,
      pageId: branch.questionPageID ?? pageId,
      sectionName: branch.sectionName,
    });
    if (!key) {
      unsupportedAnswerReferences.add(question);
      return { issue: `Branching question "${question}" was not found on page ${String(branch.questionPageID ?? pageId)}.` };
    }
    const expression = comparisonExpression(
      key,
      branch.conditionOperator,
      branch.conditionLiteralValue,
      branch.conditionLiteralValueTwo,
    );
    if (expression) return { expression };
    return { issue: `Branching operator "${branch.conditionOperator ?? "(none)"}" is not translated.` };
  }
  return {};
}

function buildJaduFlow(
  form: NeutralForm,
  sections: NeutralSection[],
  orderedPages: JaduPage[],
  pageSectionIds: Map<string, string>,
  branching: JaduBranch[],
  actionEntries: JaduSubmissionExtract["ruleActions"],
  registry: JaduRegistry,
  issues: ConversionIssue[],
): NeutralFlow {
  const stages: NeutralStage[] = [];
  const pagesWithSections: Array<{ page: JaduPage; section: NeutralSection }> = [];
  for (const page of orderedPages) {
    const section = sections.find((candidate) => candidate.id === pageSectionIds.get(String(page.id)));
    if (section) pagesWithSections.push({ page, section });
  }
  const resolveTarget = (target: string | number | null | undefined, sourcePageId: string): string | null => {
    if (target === null || target === undefined) return null;
    const targetText = String(target);
    if (targetText === "Confirmation") return "confirmation";
    const sectionId = pageSectionIds.get(targetText);
    if (sectionId) return `stage-${sectionId}`;
    issues.push({
      severity: "warning",
      code: "jadu-branch-target-missing",
      message: `Branch from page ${sourcePageId} targets "${targetText}", which is not a converted page.`,
      path: "structure/branching.json",
    });
    return null;
  };

  pagesWithSections.forEach(({ page, section }, index) => {
    const pageId = String(page.id);
    const outgoing = (branching ?? []).filter((branch) => String(branch.pageID) === pageId);
    const sequentialNext = index < pagesWithSections.length - 1 ? `stage-${pagesWithSections[index + 1]!.section.id}` : "confirmation";
    const unconditional = outgoing.filter(
      (branch) =>
        !branch.questionName &&
        !branch.logicID &&
        !branch.clause &&
        !(branch.clauseType && branch.data) &&
        !branch.conditionOperator,
    );
    const conditional = outgoing.filter((branch) => !unconditional.includes(branch));
    const routes: NeutralRoute[] = [];
    let defaultNext: string | null = null;
    const unsupportedAnswerReferences = new Set<string>();

    if (unconditional.length > 0) {
      for (const branch of unconditional) {
        const target = resolveTarget(branch.goToPageID, pageId);
        if (!target) continue;
        if (defaultNext && defaultNext !== target) {
          issues.push({
            severity: "warning",
            code: "jadu-branch-multiple-defaults",
            message: `Page ${pageId} has multiple unconditional branches; "${defaultNext}" was kept.`,
            path: "structure/branching.json",
          });
        } else if (!defaultNext) {
          defaultNext = target;
        }
      }
    } else if (conditional.length === 0) {
      defaultNext = sequentialNext;
    }

    // Group conditional rows into rules: rows sharing page/rule/target are alternatives (OR).
    const ruleGroups = new Map<string, { ruleNumber: string; target: string; pageId: string; branches: JaduBranch[]; order: number }>();
    conditional.forEach((branch, branchIndex) => {
      if (branch.goToPageID === null || branch.goToPageID === undefined) return;
      const ruleKey = String(branch.ruleNumber ?? 1);
      const target = String(branch.goToPageID);
      const key = `${ruleKey}|${target}`;
      const existing = ruleGroups.get(key);
      if (existing) existing.branches.push(branch);
      else ruleGroups.set(key, { ruleNumber: ruleKey, target, pageId, branches: [branch], order: branchIndex });
    });
    const orderedGroups = [...ruleGroups.values()].sort((a, b) => {
      const aNum = maybeNumber(a.ruleNumber);
      const bNum = maybeNumber(b.ruleNumber);
      if (aNum !== undefined && bNum !== undefined && aNum !== bNum) return aNum - bNum;
      return a.order - b.order;
    });
    for (const group of orderedGroups) {
      const targetStage = resolveTarget(group.target, pageId);
      if (!targetStage) continue;
      const expressions: string[] = [];
      for (const branch of group.branches) {
        const condition = branchCondition(branch, pageId, registry, unsupportedAnswerReferences);
        if (condition.issue) {
          issues.push({
            severity: "warning",
            code: "jadu-branch-untranslated",
            message: condition.issue,
            path: "structure/branching.json",
          });
        } else if (condition.expression) {
          expressions.push(condition.expression);
        }
      }
      if (expressions.length === 0) {
        routes.push({
          id: `branch-${pageId}-rule-${group.ruleNumber}-${routes.length + 1}`,
          when: "false",
          next: targetStage,
          label: `Rule ${group.ruleNumber} (condition preserved)`,
          extensions: { jadu: { ruleNumber: group.ruleNumber, untranslated: true, branches: group.branches } },
        });
        continue;
      }
      const legacyLabels = group.branches.map((branch) => textValue(branch.clause)).filter((value): value is string => Boolean(value));
      routes.push({
        id: `branch-${pageId}-rule-${group.ruleNumber}-${routes.length + 1}`,
        when: combineConditions(expressions, "or"),
        next: targetStage,
        label: group.branches.length === 1 && legacyLabels.length === 1 ? legacyLabels[0]! : `Rule ${group.ruleNumber}`,
        extensions: {
          jadu: {
            ruleNumber: group.ruleNumber,
            branches: group.branches.map((branch) => ({
              conditionNumber: branch.conditionNumber,
              questionName: branch.questionName,
              questionSecondaryField: branch.questionSecondaryField,
              logicID: branch.logicID,
              conditionOperator: branch.conditionOperator,
              conditionLiteralValue: branch.conditionLiteralValue,
              conditionLiteralValueTwo: branch.conditionLiteralValueTwo,
              clause: branch.clause,
              clauseType: branch.clauseType,
              data: branch.data,
            })),
          },
        },
      });
    }
    if (unsupportedAnswerReferences.size > 0) {
      issues.push({
        severity: "warning",
        code: "jadu-branch-question-missing",
        message: `Branching on page ${pageId} references questions that were not converted: ${[...unsupportedAnswerReferences].join(", ")}.`,
        path: "structure/branching.json",
      });
    }

    stages.push({
      id: `stage-${section.id}`,
      title: section.title,
      type: "form",
      sectionId: section.id,
      next: outgoing.length > 0 ? defaultNext : sequentialNext,
      ...(routes.length ? { routes } : {}),
      layout: { x: 80 + index * 280, y: 120 },
      extensions: { jadu: { pageId: page.id, templateId: page.templateID } },
    });
  });

  const flowActions: NeutralAction[] = [];
  actionEntries.forEach((entry, index) => {
    const { template, mappingByField, rule, ruleExpression } = entry;
    const kind = actionKind(template.actionType);
    const mappings = Object.fromEntries([...mappingByField.entries()].map(([field, mapping]) => [field, mapping.value ?? ""]));
    const placeholders = Object.fromEntries(
      [...mappingByField.entries()]
        .filter(([, mapping]) => mapping.placeholders.length > 0)
        .map(([field, mapping]) => [field, placeholderSummary(mapping.placeholders, registry)]),
    );
    const config: Record<string, unknown> = {
      actionType: template.actionType,
      mappings,
      ...(Object.keys(placeholders).length ? { placeholders } : {}),
      ...(rule.title ? { ruleTitle: rule.title } : {}),
      ...(rule.runtime || rule.runTime ? { runtime: rule.runtime ?? rule.runTime } : {}),
    };
    const emailTitle = template.title ?? "Jadu email action";
    const action: NeutralAction = {
      id: `jadu-action-${template.id ?? index + 1}${rule.title ? `-${toNeutralIdentifier(rule.title)}` : ""}`,
      type: kind === "email" ? "email" : kind === "message" ? "message" : kind === "integration" ? "integration" : "custom",
      title:
        kind === "email"
          ? emailTitle
          : kind === "message"
            ? template.title ?? "Jadu submission message"
            : kind === "integration"
              ? template.title ?? actionTypeName(template.actionType)
              : template.title ?? "Jadu action",
      config,
    };
    if (ruleExpression) action.when = ruleExpression;
    flowActions.push(action);
  });

  // If any submission message or email was derived from rule actions, reflect that in confirmation/actions.
  stages.push({
    id: "confirmation",
    title: "Confirmation",
    type: "confirmation",
    next: null,
    actions: flowActions,
    layout: { x: 80 + pagesWithSections.length * 280, y: 120 },
  });

  // Start stage comes from the unconditional Start branch when present.
  let startStage: string | null = null;
  const startBranches = (branching ?? []).filter((branch) => String(branch.pageID) === "Start");
  for (const branch of startBranches) {
    if (branch.questionName || branch.logicID || branch.clause || branch.conditionOperator || (branch.clauseType && branch.data)) {
      issues.push({
        severity: "warning",
        code: "jadu-start-branch-conditional",
        message: "A conditional branch from Start cannot be represented; the first page is used as the start.",
        path: "structure/branching.json",
      });
      continue;
    }
    const target = resolveTarget(branch.goToPageID, "Start");
    if (target) {
      startStage = target;
      break;
    }
  }
  return {
    id: `${form.id}-flow`,
    name: `${form.title ?? form.name} flow`,
    start: startStage ?? (pagesWithSections[0] ? `stage-${pagesWithSections[0].section.id}` : "confirmation"),
    stages,
    metadata: { sourceVendor: "jadu", branching },
  };
}

/* -------------------------------------------------------------------------- */
/* Logics collection                                                          */
/* -------------------------------------------------------------------------- */

function collectLogics(files: Record<string, string>, issues: ConversionIssue[]): JaduLogic[] {
  const logics: JaduLogic[] = [];
  for (const entry of filesWithPrefix(files, "misc/logics/")) {
    if (!entry.path.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(entry.content) as JaduLogic;
      if (parsed && typeof parsed === "object") logics.push(parsed);
    } catch {
      issues.push({ severity: "warning", code: "jadu-logic-invalid", message: `Could not parse Jadu logic ${entry.path}.`, path: entry.path });
    }
  }
  return logics;
}

/* -------------------------------------------------------------------------- */
/* Prefills                                                                   */
/* -------------------------------------------------------------------------- */

const JADU_VARIABLE_TOKEN_NAMES: Record<string, string> = {
  // Observed serialized hashes in public Jadu Library exports.
  a57daf39a46f4e0062d06271b372c8e195977ff0: "User - Forename",
  f2032940399e78947c863625cb1326567310e5b1: "User - Surname",
  a51f75f842295797c320f63e990e72bbc67368cf: "User - Email",
  "55c7b79927bc4a011da91c6b69d1b085132def5e": "User - Telephone",
  "570e97f69b2e66c8536da63466516add4774b0ef": "User - Postcode",
  "13bb4271358dcb41630d1f0874e317ecef3b3cfc": "User - Address Line 1",
  // Full class names seen in other public exports.
  useraccountforenamedefinition: "User - Forename",
  useraccountsurnamedefinition: "User - Surname",
  useraccountemaildefinition: "User - Email",
  useraccounttelephonedefinition: "User - Telephone",
  useraccountpostcodedefinition: "User - Postcode",
  useraccountaddressline1definition: "User - Address Line 1",
  useraccountaddress1definition: "User - Address Line 1",
  useraccountaddressline2definition: "User - Address Line 2",
  useraccountaddress2definition: "User - Address Line 2",
};

function jaduVariableTokenName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (JADU_VARIABLE_TOKEN_NAMES[lower]) return JADU_VARIABLE_TOKEN_NAMES[lower]!;
  const last = trimmed.split(/[\\/]/).pop() ?? trimmed;
  const lastLower = last.toLowerCase();
  if (JADU_VARIABLE_TOKEN_NAMES[lastLower]) return JADU_VARIABLE_TOKEN_NAMES[lastLower]!;
  if (/^useraccount.+definition$/i.test(last)) {
    const derived = last
      .replace(/Definition$/i, "")
      .replace(/^UserAccount/i, "")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .trim();
    if (derived) return `User - ${derived}`;
  }
  return trimmed;
}

function parsePrefillSource(prefill: JaduPrefill): { type: string; value: string; secondary?: string } {
  let type = textValue(prefill.sourceType) ?? "";
  let rawValue: unknown = prefill.sourceValue;
  if (typeof rawValue === "string") {
    const parsed = asRecord(parseJsonValue(rawValue));
    if (parsed) {
      const innerType = textValue(parsed.type);
      if (innerType) type = innerType;
      const innerValue = parsed.value ?? parsed.guid ?? parsed.name ?? parsed.id;
      if (innerValue !== undefined) rawValue = innerValue;
    }
  }
  let value = textValue(rawValue) ?? "";
  if (!value && rawValue && typeof rawValue === "object") {
    const record = asRecord(rawValue);
    if (record) value = textValue(record.value) ?? textValue(record.id) ?? textValue(record.name) ?? "";
  }
  const secondary = textValue(prefill.sourceSecondaryField)?.trim() || undefined;
  return { type, value: value.trim(), secondary };
}

function normalizePrefillSourceType(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (!lower) return "";
  if (lower === "answer" || lower === "previousanswer" || lower === "previous" || lower.includes("answer")) return "answer";
  if (lower === "logic" || lower.includes("logic")) return "logic";
  if (lower === "variable" || lower.includes("variable")) return "variable";
  return lower;
}

function prefillIsConditional(prefill: JaduPrefill): boolean {
  const conditionalKeys = new Set([
    "condition",
    "conditional",
    "clause",
    "clausetype",
    "data",
    "when",
    "if",
    "dependson",
    "trigger",
    "triggerquestionname",
    "triggeroperator",
    "triggeranswervalue",
  ]);
  for (const [key, value] of Object.entries(prefill)) {
    if (!conditionalKeys.has(key.toLowerCase())) continue;
    if (value === null || value === undefined || value === false || value === "") continue;
    if (Array.isArray(value) && value.length === 0) continue;
    if (typeof value === "object" && !Array.isArray(value) && Object.keys(value as object).length === 0) continue;
    return true;
  }
  return false;
}

function cloneDefaultValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    return value;
  }
}

function applyJaduPrefills(
  prefills: JaduPrefill[],
  sections: NeutralSection[],
  registry: JaduRegistry,
  issues: ConversionIssue[],
): Array<Record<string, unknown>> {
  const resolutions: Array<Record<string, unknown>> = [];
  if (!Array.isArray(prefills) || prefills.length === 0) return resolutions;
  const fieldsByKey = new Map<string, NeutralField>();
  for (const section of sections) {
    walkNeutralFields(section.fields, (field) => {
      if (!fieldsByKey.has(field.key)) fieldsByKey.set(field.key, field);
    });
  }
  prefills.forEach((rawPrefill, index) => {
    if (!rawPrefill || typeof rawPrefill !== "object" || Array.isArray(rawPrefill)) return;
    const prefill = rawPrefill as JaduPrefill;
    const path = `misc/prefills.json[${index}]`;
    const questionName = textValue(prefill.questionName);
    const targetKey = questionName
      ? lookupQuestionKey(registry, {
          questionName,
          pageId: prefill.pageID,
          sectionName: textValue(prefill.sectionName),
        })
      : undefined;
    const targetField = targetKey ? fieldsByKey.get(targetKey) : undefined;
    const targetSecondaryField = textValue(prefill.questionSecondaryField)?.trim() || undefined;
    const source = parsePrefillSource(prefill);
    const sourceType = normalizePrefillSourceType(source.type);
    const resolution: Record<string, unknown> = {
      ...prefill,
      index,
      raw: prefill,
      pageID: prefill.pageID,
      sectionName: prefill.sectionName,
      questionName,
      questionSecondaryField: prefill.questionSecondaryField ?? undefined,
      sourceType: source.type,
      sourceValue: prefill.sourceValue,
      sourceSecondaryField: prefill.sourceSecondaryField ?? undefined,
      clearable: prefill.clearable,
      applied: "metadata",
    };
    if (!targetKey || !targetField) {
      resolution.reason = "target-missing";
      issues.push({
        severity: "warning",
        code: "jadu-prefill-target-missing",
        message: `Prefill targets unknown question "${questionName ?? "(none)"}" on page ${String(prefill.pageID ?? "(none)")}; it is preserved in metadata only.`,
        path,
      });
      resolutions.push(resolution);
      return;
    }
    resolution.targetKey = targetKey;
    const finish = (extra: Record<string, unknown> = {}): void => {
      Object.assign(resolution, extra);
      const existingExtensions = targetField.extensions ?? {};
      const jaduExt = asRecord(existingExtensions.jadu) ?? {};
      const existingList = Array.isArray(jaduExt.prefills) ? jaduExt.prefills : [];
      jaduExt.prefills = [...existingList, { ...resolution }];
      targetField.extensions = { ...existingExtensions, jadu: jaduExt };
      resolutions.push(resolution);
    };
    if (targetSecondaryField) {
      issues.push({
        severity: "warning",
        code: "jadu-prefill-secondary-field",
        message: `Prefill on "${targetKey}" targets secondary field "${targetSecondaryField}"; sub-field prefills are preserved in metadata only.`,
        path,
      });
      finish({ applied: "metadata", reason: "target-secondary-field" });
      return;
    }
    if (!sourceType) {
      issues.push({
        severity: "warning",
        code: "jadu-prefill-source-missing",
        message: `Prefill on "${targetKey}" has no source type or value.`,
        path,
      });
      finish({ applied: "metadata", reason: "source-missing" });
      return;
    }
    if (sourceType !== "answer" && sourceType !== "logic" && sourceType !== "variable") {
      issues.push({
        severity: "warning",
        code: "jadu-prefill-source-unsupported",
        message: `Prefill on "${targetKey}" uses source type "${source.type}", which is preserved in metadata only.`,
        path,
      });
      finish({ applied: "metadata", reason: "source-unsupported" });
      return;
    }
    if (!source.value) {
      issues.push({
        severity: "warning",
        code: "jadu-prefill-source-missing",
        message: `Prefill on "${targetKey}" has no source value.`,
        path,
      });
      finish({ applied: "metadata", reason: "source-missing" });
      return;
    }
    if (source.secondary) {
      issues.push({
        severity: "warning",
        code: "jadu-prefill-secondary-field",
        message: `Prefill on "${targetKey}" reads secondary field "${source.secondary}" from its source; it is preserved in metadata only.`,
        path,
      });
      finish({ applied: "metadata", reason: "source-secondary-field" });
      return;
    }
    let sourceKey: string | undefined;
    let sourceToken: string | undefined;
    let expression: string | undefined;
    if (sourceType === "answer") {
      sourceKey = lookupAnswerReference(registry, source.value) ?? lookupQuestionKey(registry, { questionName: source.value });
      if (!sourceKey) {
        issues.push({
          severity: "warning",
          code: "jadu-prefill-source-missing",
          message: `Prefill on "${targetKey}" references answer "${source.value}", which was not found in the form.`,
          path,
        });
        finish({ applied: "metadata", reason: "source-missing" });
        return;
      }
      expression = sourceKey;
    } else if (sourceType === "logic") {
      sourceKey = registry.logicById.get(source.value) ?? registry.logicByName.get(source.value);
      if (!sourceKey) {
        issues.push({
          severity: "warning",
          code: "jadu-prefill-source-missing",
          message: `Prefill on "${targetKey}" references logic "${source.value}", which was not found in misc/logics.`,
          path,
        });
        finish({ applied: "metadata", reason: "source-missing" });
        return;
      }
      expression = sourceKey;
    } else {
      sourceToken = jaduVariableTokenName(source.value);
      if (!sourceToken) {
        issues.push({
          severity: "warning",
          code: "jadu-prefill-source-missing",
          message: `Prefill on "${targetKey}" references an empty variable source.`,
          path,
        });
        finish({ applied: "metadata", reason: "source-missing" });
        return;
      }
      expression = `token(${quoteCrown(sourceToken)})`;
    }
    resolution.sourceKey = sourceKey;
    resolution.sourceToken = sourceToken;
    resolution.expression = expression;
    if (prefillIsConditional(prefill)) {
      finish({ applied: "metadata", reason: "conditional" });
      return;
    }
    let applied: "defaultValue" | "formula" | "metadata" = "metadata";
    if (sourceType === "answer" && sourceKey) {
      const sourceField = fieldsByKey.get(sourceKey);
      if (
        sourceField &&
        sourceField.defaultValue !== undefined &&
        sourceField.formula === undefined &&
        targetField.defaultValue === undefined
      ) {
        targetField.defaultValue = cloneDefaultValue(sourceField.defaultValue);
        applied = "defaultValue";
      }
    }
    if (applied === "metadata" && targetField.formula === undefined) {
      targetField.formula = expression;
      applied = "formula";
    }
    finish({ applied, ...(applied === "metadata" ? { reason: "target-has-formula" } : {}) });
  });
  return resolutions;
}

/* -------------------------------------------------------------------------- */
/* Public conversion entry points                                             */
/* -------------------------------------------------------------------------- */

/** Convert an unpacked Jadu XFP package into a neutral form. */
export function jaduFilesToNeutral(
  files: Record<string, string>,
  options: { sourceUrl?: string; retrievedAt?: string } = {},
): ConversionResult<NeutralForm> {
  const index = buildFileIndex(files);
  const formJson = readJson<{
    title?: string;
    instructions?: string;
    metadata?: { id?: string; itemID?: string; description?: string; language?: string };
    categories?: unknown[];
    [key: string]: unknown;
  }>(index, "form.json");
  if (!formJson) throw new Error("Jadu export is missing form.json");
  const pagesJson = readJson<JaduPage[]>(index, "structure/pages.json") ?? [];
  if (!Array.isArray(pagesJson)) throw new Error("Jadu export structure/pages.json must be an array");
  const branching = readJson<JaduBranch[]>(index, "structure/branching.json") ?? [];
  const issues: ConversionIssue[] = [];
  const formTitle = textValue(formJson.title) ?? "Untitled Jadu form";
  const orderedPages = [...pagesJson];

  // Load page templates by id (both `version.sections` and `liveVersion.pageSections`).
  const templates = new Map<number, JaduTemplate>();
  for (const entry of filesWithPrefix(files, "page-templates/")) {
    if (!entry.path.endsWith(".json")) continue;
    try {
      const template = JSON.parse(entry.content) as JaduTemplate;
      if (typeof template.id === "number") templates.set(template.id, template);
      else issues.push({ severity: "warning", code: "jadu-template-id-missing", message: `Page template ${entry.path} has no numeric id.`, path: entry.path });
    } catch {
      issues.push({ severity: "warning", code: "jadu-template-invalid", message: `Could not parse page template ${entry.path}.`, path: entry.path });
    }
  }

  // Register every question key before conversion so section conditions, logics,
  // branching, placeholders and prefills can refer to any question.
  const registry: JaduRegistry = {
    usedKeys: new Set<string>(),
    byName: new Map(),
    byComposite: new Map(),
    byQuestion: new Map(),
    byPageName: new Map(),
    logicById: new Map(),
    logicByName: new Map(),
  };
  const templateSections = (template: JaduTemplate | undefined): JaduPageSection[] =>
    template?.version?.sections ?? template?.liveVersion?.pageSections ?? [];
  for (const page of orderedPages) {
    const template = typeof page.templateID === "number" ? templates.get(page.templateID) : undefined;
    if (!template) continue;
    for (const section of templateSections(template)) {
      const sectionName = textValue(section.name) ?? textValue(section.title);
      for (const question of asArray<JaduQuestion>(section.questions)) {
        if (!question || typeof question !== "object") continue;
        registerQuestion(registry, question, String(page.id ?? ""), sectionName);
      }
    }
  }

  // Assign keys to logics, then translate their formulas to hidden calculated fields.
  const logics = collectLogics(files, issues);
  const logicsById = new Map<string, JaduLogic>();
  const logicFields: NeutralField[] = [];
  for (const logic of logics) {
    if (logic.id === undefined || logic.id === null) continue;
    const name = textValue(logic.name) ?? `Logic ${logic.id}`;
    const key = uniqueNeutralIdentifier(`logic_${name}`, registry.usedKeys, "logic");
    registry.logicById.set(String(logic.id), key);
    if (!registry.logicByName.has(name)) registry.logicByName.set(name, key);
    logicsById.set(String(logic.id), logic);
  }
  for (const logic of logics) {
    if (logic.id === undefined || logic.id === null) continue;
    const key = registry.logicById.get(String(logic.id))!;
    const name = textValue(logic.name) ?? `Logic ${logic.id}`;
    const formula = logicExpression(logic, logicsById, new Map([...registry.logicById.entries()]), registry, issues, `misc/logics/${logic.id}.json`) ?? undefined;
    if (!formula) {
      issues.push({
        severity: "warning",
        code: "jadu-logic-preserved",
        message: `Jadu logic "${name}" is preserved in metadata only; its calculated value is not evaluated.`,
        path: `misc/logics/${logic.id}.json`,
      });
    }
    const field: NeutralField = {
      key,
      type: "hidden",
      label: name,
      readOnly: true,
      hidden: true,
      ...(formula ? { formula } : {}),
      extensions: {
        jadu: {
          logicId: logic.id,
          logicType: logic.type,
          internalOnly: logic.internalOnly,
          decimalPlaces: logic.decimalPlaces ?? undefined,
          originalFormula: logic.formula,
        },
      },
    };
    logicFields.push(field);
  }

  // Convert pages and page templates.
  const sections: NeutralSection[] = [];
  const pageSectionIds = new Map<string, string>();
  const templateIds: number[] = [];
  const usedSectionIds = new Set<string>();
  for (let pageIndex = 0; pageIndex < orderedPages.length; pageIndex += 1) {
    const page = orderedPages[pageIndex]!;
    const template = typeof page.templateID === "number" ? templates.get(page.templateID) : undefined;
    if (!template) {
      issues.push({
        severity: "error",
        code: "jadu-template-missing",
        message: `Page ${page.id ?? pageIndex + 1} references missing template ${page.templateID ?? "(none)"}.`,
        path: `structure/pages.json[${pageIndex}]`,
      });
      continue;
    }
    templateIds.push(template.id ?? page.templateID ?? pageIndex);
    const templatePath = `page-templates/${template.id ?? page.templateID ?? pageIndex}`;
    const metadata = template.version?.metadata ?? template.liveVersion?.metadata ?? {};
    const pageTitle = textValue(page.metadata?.title) ?? textValue(metadata.title) ?? `Page ${pageIndex + 1}`;
    const instructions = textValue(page.metadata?.instructions) ?? textValue(metadata.instructions);
    const converted = convertPageSections(template, page, registry, issues, templatePath);
    const baseId = toNeutralIdentifier(`page_${page.id ?? pageIndex + 1}`, `page_${pageIndex + 1}`);
    let sectionId = baseId;
    let suffix = 2;
    while (usedSectionIds.has(sectionId)) {
      sectionId = `${baseId}_${suffix}`;
      suffix += 1;
    }
    usedSectionIds.add(sectionId);
    const section: NeutralSection = {
      id: sectionId,
      title: pageTitle,
      fields: pageIndex === 0 && logicFields.length > 0 ? [...logicFields, ...converted.fields] : converted.fields,
      extensions: {
        jadu: {
          pageId: page.id,
          templateId: template.id ?? page.templateID,
          metadata: page.metadata,
          templateMetadata: metadata,
          sections: converted.sectionExtensions,
        },
      },
    };
    if (instructions && instructions.trim() !== "") section.description = instructions;
    sections.push(section);
    if (page.id !== undefined && page.id !== null) pageSectionIds.set(String(page.id), sectionId);
  }

  // Structure/branching.json rows may use a clause when a package carries one
  // outside clauseType/data; keep them available to the flow builder through extensions.
  const extract = extractSubmission(files, index, issues, registry);
  const form: NeutralForm = {
    format: NEUTRAL_FORMAT,
    version: NEUTRAL_VERSION,
    id: textValue(formJson.metadata?.itemID) ?? textValue(formJson.metadata?.id) ?? toNeutralIdentifier(formTitle, "jadu_form"),
    name: formTitle,
    title: formTitle,
    sections,
  };
  const description = textValue(formJson.metadata?.description);
  if (description && description !== `${formTitle} form.`) form.description = description;
  if (extract.submission) {
    form.submission = extract.submission;
    if (!form.submission.continueLabel) form.submission.continueLabel = "Submit";
  }
  const prefills = readJson<JaduPrefill[]>(index, "misc/prefills.json");
  const prefillList = Array.isArray(prefills) ? prefills : [];
  const prefillResolutions = applyJaduPrefills(prefillList, sections, registry, issues);
  const templateMetadata: Record<string, unknown> = {};
  for (const [id, template] of templates) {
    const metadata = template.version?.metadata ?? template.liveVersion?.metadata;
    if (metadata) templateMetadata[String(id)] = metadata;
  }
  form.metadata = {
    source: {
      vendor: "jadu",
      formId: textValue(formJson.metadata?.itemID) ?? textValue(formJson.metadata?.id),
      formName: formTitle,
      sourceUrl: options.sourceUrl,
      retrievedAt: options.retrievedAt,
    },
    extensions: {
      jadu: {
        formId: textValue(formJson.metadata?.itemID) ?? textValue(formJson.metadata?.id),
        metadataId: formJson.metadata?.id,
        language: formJson.metadata?.language,
        instructions: formJson.instructions,
        categories: formJson.categories,
        branching,
        rules: extract.rules,
        emails: extract.emails,
        actionTemplates: extract.actionTemplates,
        prefills: prefillList,
        prefillResolutions,
        logics: logics.map((logic) => ({
          ...logic,
          fieldKey: logic.id !== undefined ? registry.logicById.get(String(logic.id)) : undefined,
        })),
        templateIds,
        templateMetadata,
        packageFiles: Object.keys(files).map(normalisePath).sort(),
      },
    },
    ...(issues.length ? { conversion: issues } : {}),
  };
  form.flow = buildJaduFlow(form, sections, orderedPages, pageSectionIds, branching, extract.ruleActions, registry, issues);
  return { form, sourceFormat: "jadu", issues };
}

/** Convert a Jadu XFP ZIP archive into a neutral form. */
export function jaduZipToNeutral(
  bytes: Uint8Array | ArrayBuffer,
  options: { sourceUrl?: string; retrievedAt?: string } = {},
): ConversionResult<NeutralForm> {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(data);
  } catch (error) {
    throw new Error(`Could not read Jadu ZIP package: ${error instanceof Error ? error.message : String(error)}`);
  }
  const decoder = new TextDecoder();
  const files: Record<string, string> = {};
  for (const [path, content] of Object.entries(entries)) {
    if (path.endsWith("/")) continue;
    const normalised = normalisePath(path);
    if (normalised.toLowerCase().endsWith(".json")) files[normalised] = decoder.decode(content);
  }
  return jaduFilesToNeutral(files, options);
}

export function looksLikeJaduZip(value: unknown): value is Uint8Array | ArrayBuffer {
  const bytes = value instanceof Uint8Array ? value : value instanceof ArrayBuffer ? new Uint8Array(value) : null;
  return Boolean(bytes && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05));
}

/** Detection helper for raw Jadu packages supplied as a path→content map. */
export function looksLikeJaduFiles(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value as Record<string, unknown>).map((key) => normalisePath(key).toLowerCase());
  return keys.includes("form.json") && keys.some((key) => key.startsWith("structure/") || key.startsWith("page-templates/"));
}

/** Read a path→content map from a browser FileList or directory upload. */
export async function readJaduFilesFromInput(files: Array<{ name?: string; webkitRelativePath?: string; text(): Promise<string> }>): Promise<Record<string, string>> {
  const output: Record<string, string> = {};
  for (const file of files) {
    const path = normalisePath(file.webkitRelativePath || file.name || "form.json");
    output[path] = await file.text();
  }
  return output;
}

export { readJson as readJaduJson, readText as readJaduText };
