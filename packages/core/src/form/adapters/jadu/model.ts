import type { FormFieldType } from "../../model/types";
import { uniqueFieldIdentifier } from "../../model/types";

/* -------------------------------------------------------------------------- */
/* Jadu XFP records and normalisation helpers                                 */
/* -------------------------------------------------------------------------- */
export interface JaduQuestionSetting {
  name?: string;
  value?: unknown;
}

export interface JaduQuestion {
  componentGUID?: string;
  guid?: string;
  settings?: JaduQuestionSetting[] | Record<string, unknown>;
  name?: string;
  text?: string;
  title?: string;
  discr?: string;
  number?: number;
}

export interface JaduStructureNode {
  type?: string;
  name?: string;
  elements?: unknown[];
}

export interface JaduPageSection {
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

export interface JaduTemplateMetadata {
  id?: number;
  title?: string;
  instructions?: string;
  contentPlaceholders?: unknown[];
}

export interface JaduTemplate {
  id?: number;
  isFormSpecific?: boolean;
  liveVersion?: { metadata?: JaduTemplateMetadata; pageSections?: JaduPageSection[] };
  version?: { metadata?: JaduTemplateMetadata; sections?: JaduPageSection[] };
  formID?: number;
}

export interface JaduPage {
  id?: number | string;
  templateID?: number;
  metadata?: { id?: number; title?: string; instructions?: string };
}

export interface JaduBranch {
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

export interface JaduMapping {
  field?: string;
  destination?: string;
  type?: string;
  value?: unknown;
  secondaryValue?: unknown;
  label?: string;
  source?: { value?: unknown; type?: string; guid?: string; [key: string]: unknown };
  contentPlaceholders?: unknown[];
}

export interface JaduActionTemplate {
  id?: number;
  actionType?: string;
  title?: string;
  mappings?: JaduMapping[];
}

export interface JaduRuleAction {
  id?: number;
  actionType?: string;
  template?: number | string;
  data?: string;
  inputs?: unknown[];
  actionNotifications?: unknown[];
}

export interface JaduRule {
  title?: string;
  runtime?: string;
  runTime?: string;
  enabled?: boolean;
  actions?: JaduRuleAction[];
  clauseStructure?: unknown[];
  clauseGroups?: unknown[];
}

export interface JaduPlaceholder {
  contentIdentifier?: string;
  contentType?: string;
  field?: string | number;
  type?: string;
  value?: unknown;
  secondaryValue?: unknown;
}

export interface JaduLogicInput {
  field?: string;
  type?: string;
  value?: unknown;
  secondaryValue?: unknown;
}

export interface JaduLogic {
  id?: number;
  name?: string;
  type?: string;
  internalOnly?: boolean;
  formula?: string;
  decimalPlaces?: number | null;
  inputs?: JaduLogicInput[];
  conditional?: unknown;
}

export interface JaduPrefill {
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

export function normalisePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.?\//, "");
}

export function buildFileIndex(files: Record<string, string>): Map<string, string> {
  const index = new Map<string, string>();
  for (const [path, content] of Object.entries(files)) index.set(normalisePath(path).toLowerCase(), content);
  return index;
}

export function readText(index: Map<string, string>, path: string): string | undefined {
  return index.get(normalisePath(path).toLowerCase());
}

export function readJson<T>(index: Map<string, string>, path: string): T | undefined {
  const text = readText(index, path);
  if (text === undefined) return undefined;
  return JSON.parse(text) as T;
}

export function filesWithPrefix(files: Record<string, string>, prefix: string): Array<{ path: string; content: string }> {
  const lower = prefix.toLowerCase();
  return Object.entries(files)
    .map(([path, content]) => ({ path: normalisePath(path), content }))
    .filter((entry) => entry.path.toLowerCase().startsWith(lower))
    .sort((a, b) => a.path.localeCompare(b.path));
}

export function maybeNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

export function textValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

export function toBoolean(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === "string") return ["true", "1", "yes", "on"].includes(value.trim().toLowerCase());
  return false;
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

export function asArray<T = unknown>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (value && typeof value === "object") return Object.values(value as Record<string, unknown>) as T[];
  return [];
}

export function parseJsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

export function quoteCrown(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\t/g, "\\t")}'`;
}

export function isNumericText(value: string): boolean {
  return value.trim() !== "" && Number.isFinite(Number(value));
}

/* -------------------------------------------------------------------------- */
/* Component, setting and key registries                                      */
/* -------------------------------------------------------------------------- */

export const COMPONENT_HASH_TYPES: Record<string, string> = {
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

export const COMPONENT_TYPES: Record<string, FormFieldType> = {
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

export function componentIdentity(question: JaduQuestion): { component: string; rawGuid: string; type: FormFieldType } {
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

export function settingsMap(question: JaduQuestion): Map<string, unknown> {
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

export interface JaduQuestionRef {
  question: JaduQuestion;
  sectionName?: string;
  pageId?: string;
}

export interface JaduRegistry {
  usedKeys: Set<string>;
  byName: Map<string, string>;
  byComposite: Map<string, string>;
  byQuestion: Map<JaduQuestion, string>;
  byPageName: Map<string, string>;
  logicById: Map<string, string>;
  logicByName: Map<string, string>;
}

export function questionName(question: JaduQuestion): string {
  return textValue(question.name) ?? textValue(question.title) ?? textValue(question.text) ?? componentIdentity(question).component;
}

export function questionLabel(question: JaduQuestion): string {
  return textValue(question.title) ?? textValue(question.text) ?? questionName(question);
}

export function questionKeyBase(question: JaduQuestion): string {
  const rawName = questionName(question);
  // Jadu library question names are opaque hashes ("q" + 40 hex chars); use the human label for a readable key.
  if (/^q[0-9a-f]{16,}$/i.test(rawName)) {
    const label = questionLabel(question);
    return label.trim() || rawName;
  }
  return rawName;
}

export function registerQuestion(registry: JaduRegistry, question: JaduQuestion, pageId: string | undefined, sectionName: string | undefined): string {
  const existing = registry.byQuestion.get(question);
  if (existing) return existing;
  const rawName = questionName(question);
  const key = uniqueFieldIdentifier(questionKeyBase(question), registry.usedKeys, "question");
  registry.byQuestion.set(question, key);
  if (!registry.byName.has(rawName)) registry.byName.set(rawName, key);
  if (pageId !== undefined && sectionName !== undefined) {
    const composite = `${pageId}-${sectionName}-${rawName}`;
    if (!registry.byComposite.has(composite)) registry.byComposite.set(composite, key);
  }
  if (pageId !== undefined && !registry.byPageName.has(`${pageId}|${rawName}`)) registry.byPageName.set(`${pageId}|${rawName}`, key);
  return key;
}

export function lookupQuestionKey(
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

export function lookupAnswerReference(registry: JaduRegistry, reference: string): string | undefined {
  const direct = registry.byComposite.get(reference);
  if (direct) return direct;
  return registry.byName.get(reference);
}

