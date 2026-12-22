import type { ConversionIssue, FormDefinition, FormField } from "../../model/types";

/* -------------------------------------------------------------------------- */
/* Jadu export options, output records and shared helpers                     */
/* -------------------------------------------------------------------------- */
export interface JaduExportOptions {
  /** Package layout to emit. The builder shape is the default and only supported layout. */
  shape?: "builder";
}

export interface JaduExportResult {
  files: Record<string, string>;
  issues: ConversionIssue[];
}
export function fileSlug(value: string, fallback = "form"): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || fallback
  );
}

export function fnvHex(input: string, seed: number): string {
  let hash = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function deterministicNumber(seed: string, min: number, span: number): number {
  const hex = fnvHex(seed, 7) + fnvHex(seed, 19);
  const value = Number.parseInt(hex.slice(0, 8), 16) >>> 0;
  return min + (value % span);
}

export function uniqueNumber(seed: string, used: Set<number>, min: number, span: number): number {
  let value = deterministicNumber(seed, min, span);
  while (used.has(value)) value = min + ((value - min + 1) % span);
  used.add(value);
  return value;
}
export const COMPONENT_PREFIX = "Jadu\\XFormsPro\\Bundle\\StandardFormComponentBundle\\Component";

export const COMPONENT_PATHS: Record<string, string> = {
  TextField: `${COMPONENT_PREFIX}\\TextField\\TextFieldComponent`,
  TextArea: `${COMPONENT_PREFIX}\\TextArea\\TextAreaComponent`,
  TextBlock: `${COMPONENT_PREFIX}\\TextBlock\\TextBlockComponent`,
  RadioButtons: `${COMPONENT_PREFIX}\\RadioButtons\\RadioButtonsComponent`,
  Checkboxes: `${COMPONENT_PREFIX}\\Checkboxes\\CheckboxesComponent`,
  Dropdown: `${COMPONENT_PREFIX}\\Dropdown\\DropdownComponent`,
  Date: `${COMPONENT_PREFIX}\\Date\\DateComponent`,
  FileUpload: `${COMPONENT_PREFIX}\\FileUpload\\FileUploadComponent`,
  HiddenField: `${COMPONENT_PREFIX}\\HiddenField\\HiddenFieldComponent`,
  Location: `${COMPONENT_PREFIX}\\Location\\LocationComponent`,
};

export const COMPLETE_PAGE_ACTION = "Jadu\\XFormsPro\\Form\\Rules\\Actions\\CompletePage\\CompletePageActionType";
export const EMAIL_ACTION = "Jadu\\XFormsPro\\Form\\Rules\\Actions\\Email\\EmailActionType";
export const CREATE_CASE_ACTION_HASH = "1add43318b227e91ce6d3aae7ff4b4b31f45a0b0";

export const EMAIL_PATTERN = "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$";
export const PHONE_PATTERN = "^[0-9+()\\-\\s]{7,}$";
export function jaduExtension(field: FormField): Record<string, unknown> {
  const ext = field.extensions?.jadu;
  return ext && typeof ext === "object" && !Array.isArray(ext) ? (ext as Record<string, unknown>) : {};
}

export function formJaduExtension(form: FormDefinition): Record<string, unknown> {
  const ext = form.metadata?.extensions?.jadu;
  return ext && typeof ext === "object" && !Array.isArray(ext) ? (ext as Record<string, unknown>) : {};
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

export function stringValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

export function configString(config: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = config[key];
    const direct = stringValue(value);
    if (direct !== undefined && direct !== "") return direct;
    if (Array.isArray(value)) {
      const joined = value.filter((entry): entry is string => typeof entry === "string" && entry !== "").join("; ");
      if (joined) return joined;
    }
  }
  return undefined;
}

export function jsonFile(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
export interface JaduSettingOut {
  name: string;
  value: unknown;
}

export interface JaduQuestionOut {
  componentGUID: string;
  settings: JaduSettingOut[];
  name: string;
  title: string;
  discr: "question";
}

export interface JaduStructureNodeOut {
  type: "question" | "section";
  name: string;
}

export interface JaduPageSectionOut {
  showTitle: null;
  clause: null;
  clauseType: null;
  data: null;
  hideInitially: boolean | null;
  triggerQuestionName: string | null;
  triggerQuestionSecondaryField: null;
  triggerQuestionSection: null;
  triggerOperator: string | null;
  triggerAnswerValue: string;
  isRepeatableQuestion: boolean | null;
  repeatableQuestionSettings: JaduSettingOut[];
  name: string;
  title: string;
  questions: JaduQuestionOut[];
  structure: string;
  discr: "section";
}

export interface JaduPageOut {
  id: string;
  templateID: number;
  metadata: { id: number; title: string; instructions: string; contentPlaceholders: unknown[] };
}

export interface JaduBranchOut {
  pageID: string | null;
  clause: string | null;
  clauseType: string | null;
  data: string | null;
  ruleNumber: number;
  conditionNumber: number;
  goToPageID: string | null;
}

export interface JaduActionMappingOut {
  destination: string;
  source: { formID?: number; value: string; type: string };
  label: string;
  contentPlaceholders?: unknown[];
}

export interface JaduActionTemplateOut {
  id: number;
  actionType: string;
  title: string;
  mappings: JaduActionMappingOut[];
}

export interface JaduRuleActionOut {
  id: number;
  actionType: string;
  template: number;
  inputs: unknown[];
  actionNotifications: unknown[];
}

export interface JaduRuleOut {
  title: string;
  position: number;
  runtime: string;
  actions: JaduRuleActionOut[];
  enabled: boolean;
  clauseGroups: unknown[];
  clauseStructure: unknown[];
}

export interface BuiltLevel {
  questions: JaduQuestionOut[];
  nodes: JaduStructureNodeOut[];
}
