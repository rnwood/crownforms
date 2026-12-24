import type { AchieveForm, FormTree } from "../../../achieve/types";
import type {
  CaseAutomationConfig,
  CaseAutomationEscalationStepDefinition,
  CaseAutomationStageMapping,
  CaseAutomationTaskDefinition,
} from "../../case-automation";
import { isCasePriority, isCaseStatus, type CasePriority } from "../../cases";
import { rewriteCrownIdentifiers } from "../../expression/formula";
import type {
  ConversionIssue,
  FormAction,
  FormDefinition,
  FormField,
  FormFlow,
  FormParallelBranch,
  FormRoute,
  FormSection,
  FormStage,
  FormStageType,
} from "../../model/types";
import { FORM_FORMAT, FORM_VERSION, toFieldIdentifier, uniqueFieldIdentifier } from "../../model/types";
import { translateAchieveExpressionWithKeys } from "./helpers";

type JsonRecord = Record<string, unknown>;
type ConvertTree = (tree: FormTree) => { form: FormDefinition; issues: ConversionIssue[] };
export interface AchieveProcessConvertOptions {
  sourceUrl?: string;
  retrievedAt?: string;
}

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cloneRecord(value: unknown): unknown {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    return undefined;
  }
}

function pickString(record: JsonRecord | undefined, keys: string[]): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

function pickNumber(record: JsonRecord | undefined, keys: string[]): number | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  }
  return undefined;
}

function pickBoolean(record: JsonRecord | undefined, keys: string[]): boolean | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value !== 0;
    if (typeof value === "string") {
      const lower = value.trim().toLowerCase();
      if (["true", "yes", "1", "on"].includes(lower)) return true;
      if (["false", "no", "0", "off"].includes(lower)) return false;
    }
  }
  return undefined;
}

function pickRecord(record: JsonRecord | undefined, keys: string[]): JsonRecord | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    if (isRecord(record[key])) return record[key] as JsonRecord;
  }
  return undefined;
}

function pickArray(record: JsonRecord | undefined, keys: string[]): unknown[] | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key] as unknown[];
  }
  return undefined;
}

function pickStages(record: JsonRecord, keys: string[]): JsonRecord[] {
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) {
      return value.filter(isRecord).map((entry, index) => (typeof entry.id === "string" ? entry : { ...entry, id: `stage-${index + 1}` }));
    }
    if (isRecord(value)) {
      return Object.entries(value)
        .filter(([, entry]) => isRecord(entry))
        .map(([id, entry]) => ({ ...(entry as JsonRecord), id: (entry as JsonRecord).id ?? id }));
    }
  }
  return [];
}

/* -------------------------------------------------------------------------- */
/* Duration / priority / status helpers                                       */
/* -------------------------------------------------------------------------- */

/** Parse minutes from a number, "2 days 3 hours", "PT2H", or `{ days, hours, minutes }`. */
export function parseProcessDurationMinutes(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (isRecord(value)) {
    const explicit = pickNumber(value, ["minutes", "mins", "m"]);
    if (explicit !== undefined) return explicit;
    const days = pickNumber(value, ["days", "d"]) ?? 0;
    const hours = pickNumber(value, ["hours", "hrs", "h"]) ?? 0;
    const weeks = pickNumber(value, ["weeks", "w"]) ?? 0;
    const seconds = pickNumber(value, ["seconds", "secs", "s"]) ?? 0;
    const total = weeks * 7 * 1440 + days * 1440 + hours * 60 + explicit! * 0 + seconds / 60;
    if (total > 0) return total;
    const unitValue = pickNumber(value, ["value", "amount"]);
    const unit = pickString(value, ["unit"])?.toLowerCase();
    if (unitValue !== undefined && unit) return parseDurationString(`${unitValue} ${unit}`);
    return undefined;
  }
  if (typeof value === "string") return parseDurationString(value);
  return undefined;
}

function parseDurationString(raw: string): number | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  const iso = /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(value);
  if (iso && (iso[1] || iso[2] || iso[3] || iso[4] || iso[5])) {
    const weeks = Number(iso[1] ?? 0);
    const days = Number(iso[2] ?? 0);
    const hours = Number(iso[3] ?? 0);
    const minutes = Number(iso[4] ?? 0);
    const seconds = Number(iso[5] ?? 0);
    return weeks * 7 * 1440 + days * 1440 + hours * 60 + minutes + seconds / 60;
  }
  let total = 0;
  let matched = false;
  const token = /(\d+(?:\.\d+)?)\s*(weeks?|wks?|w|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi;
  for (const match of value.matchAll(token)) {
    const amount = Number(match[1]);
    const unit = (match[2] ?? "").toLowerCase();
    if (!Number.isFinite(amount)) continue;
    matched = true;
    if (unit.startsWith("w")) total += amount * 7 * 1440;
    else if (unit.startsWith("d")) total += amount * 1440;
    else if (unit.startsWith("h")) total += amount * 60;
    else if (unit.startsWith("m")) total += amount;
    else if (unit.startsWith("s")) total += amount / 60;
  }
  return matched ? total : undefined;
}

function normalizeProcessPriority(
  raw: unknown,
  path: string,
  issues: ConversionIssue[],
): CasePriority | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (isCasePriority(raw)) return raw;
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase();
    if (["low", "lowest", "minor", "p3"].includes(lower)) return "low";
    if (["normal", "medium", "standard", "default", "p2"].includes(lower)) return "normal";
    if (["high", "major", "p1"].includes(lower)) return "high";
    if (["urgent", "critical", "immediate", "p0"].includes(lower)) return "urgent";
  }
  issues.push({
    severity: "warning",
    code: "achieve-process-priority-unmapped",
    message: `Unrecognised case priority "${String(raw)}" was preserved in the raw process but not applied.`,
    path,
  });
  return undefined;
}

function canonicalCaseStatus(raw: string): string | undefined {
  const lower = raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!lower) return undefined;
  if (isCaseStatus(lower.replace(/ /g, "_"))) return lower.replace(/ /g, "_");
  if (/(closed|close|cancel|complete|resolved|withdraw|reject|refuse|declin)/.test(lower)) return "closed";
  if (/(decision|decided|approv|grant|outcome|determin)/.test(lower)) return "decision";
  if (/(awaiting|waiting|request|information|info|outstanding|pending|chase|further|missing)/.test(lower)) {
    return "awaiting_information";
  }
  if (/(in.?progress|progress|process|working|assessment|review|investigat|triage|assigned|handling|open)/.test(lower)) {
    return "in_progress";
  }
  if (/(received|new|submitted|created|intake|logged|registered)/.test(lower)) return "received";
  return undefined;
}

function readStatusMapping(record: JsonRecord | undefined, path: string, issues: ConversionIssue[]): Record<string, string> {
  const output: Record<string, string> = {};
  if (!record) return output;
  const raw = record.statuses ?? record.caseStatuses ?? record.statusMapping ?? record.statusMap;
  const add = (key: string, value: unknown): void => {
    const source = key.trim();
    if (!source) return;
    const explicit = typeof value === "string" ? canonicalCaseStatus(value) : undefined;
    const canonical = explicit ?? canonicalCaseStatus(source) ?? (isCaseStatus(value) ? value : undefined);
    if (canonical) output[source] = canonical;
    else if (typeof value === "string" && value.trim()) {
      output[source] = value.trim();
      issues.push({
        severity: "warning",
        code: "achieve-process-case-status-unmapped",
        message: `Case status "${source}" could not be mapped to a canonical host status; "${value}" was preserved.`,
        path,
      });
    }
  };
  if (Array.isArray(raw)) {
    raw.forEach((entry, index) => {
      if (typeof entry === "string") add(entry, entry);
      else if (isRecord(entry)) {
        const source = pickString(entry, ["name", "label", "title", "id", "status", "value"]);
        const target = entry.hostStatus ?? entry.canonical ?? entry.mapTo ?? entry.mapsTo ?? entry.status ?? entry.target;
        if (source) add(source, target ?? source);
      } else {
        issues.push({
          severity: "warning",
          code: "achieve-process-case-status-unmapped",
          message: `Unsupported status entry at index ${index} was preserved in the raw process.`,
          path: `${path}.statuses[${index}]`,
        });
      }
    });
  } else if (isRecord(raw)) {
    for (const [key, value] of Object.entries(raw)) add(key, value);
  }
  return output;
}

/* -------------------------------------------------------------------------- */
/* Detection                                                                  */
/* -------------------------------------------------------------------------- */

function processObject(value: JsonRecord): boolean {
  const id = pickString(value, ["processId", "id"]);
  if (id && id.startsWith("AF-Process-")) return true;
  const kind = pickString(value, ["kind", "documentType", "type", "objectType"]);
  if (kind && /^(?:AF-)?process$/i.test(kind)) return true;
  const stages = pickStages(value, ["stages", "stageDefinitions", "processStages", "steps"]);
  if (stages.length === 0) return false;
  if (pickString(value, ["processName", "processId"])) return true;
  const markers = [
    "case",
    "cases",
    "caseManagement",
    "caseSettings",
    "caseConfig",
    "tasks",
    "caseTasks",
    "taskDefinitions",
    "routes",
    "transitions",
    "escalations",
    "timers",
    "forms",
    "formDefinitions",
    "trees",
  ];
  if (markers.some((key) => value[key] !== undefined)) return true;
  const vendor = `${pickString(value, ["vendor", "product", "platform", "source"]) ?? ""}`.toLowerCase();
  return vendor.includes("service designer") || vendor.includes("achieveforms");
}

function unwrapProcessDocument(value: unknown): { process: JsonRecord; wrapper: JsonRecord } | null {
  if (!isRecord(value)) return null;
  // Never treat an ordinary Service Designer form tree as a process.
  if (isRecord(value.root) && Array.isArray(value.root.sections) && !isRecord(value.process)) return null;
  if (typeof value.formName === "string" && Array.isArray(value.sections) && !isRecord(value.process)) return null;
  for (const key of ["process", "processDefinition", "processDocument"]) {
    const candidate = value[key];
    if (isRecord(candidate) && (processObject(candidate) || Array.isArray(candidate.stages) || isRecord(candidate.stages))) {
      return { process: candidate, wrapper: value };
    }
  }
  if (isRecord(value.definition) && isRecord(value.definition.process)) {
    const candidate = value.definition.process;
    if (Array.isArray(candidate.stages) || isRecord(candidate.stages) || processObject(candidate)) {
      return { process: candidate, wrapper: value };
    }
  }
  if (processObject(value)) return { process: value, wrapper: value };
  return null;
}

/** True for a Service Designer process/case document (or a bundle wrapping one). */
export function looksLikeAchieveProcess(value: unknown): boolean {
  return unwrapProcessDocument(value) !== null;
}

/* -------------------------------------------------------------------------- */
/* Conversion                                                                 */
/* -------------------------------------------------------------------------- */

interface RawRoute {
  target?: string;
  condition?: string;
  label?: string;
  raw: unknown;
}

interface RawBranch {
  id?: string;
  title?: string;
  start?: string;
}

interface StageEntry {
  source: JsonRecord;
  sourceId: string;
  sourceKey: string;
  title: string;
  kind: "form" | "condition" | "parallel" | "task" | "action" | "confirmation" | "redirect" | "timer";
  originalKind: string;
  flowIds: string[];
  sectionIds: string[];
  rawNext?: string;
  rawRoutes: RawRoute[];
  rawBranches: RawBranch[];
  rawCondition?: string;
  task?: CaseAutomationTaskDefinition;
  timer?: JsonRecord;
  stageStatus?: string;
}

function normalizeFlowId(base: string, used: Set<string>): string {
  const safe = toFieldIdentifier(base, "stage");
  let candidate = safe.startsWith("stage-") ? safe : `stage-${safe}`;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${safe}_${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function normalizeRoute(raw: unknown): RawRoute | undefined {
  if (typeof raw === "string") return { target: raw.trim() || undefined, raw };
  if (!isRecord(raw)) return undefined;
  const target = pickString(raw, [
    "next",
    "target",
    "to",
    "stageId",
    "nextStage",
    "nextStageId",
    "nextStageName",
    "goto",
    "destination",
    "targetStage",
    "targetStageId",
  ]);
  const condition = pickString(raw, ["when", "condition", "rule", "expression", "query", "if", "criteria"]);
  const label = pickString(raw, ["label", "name", "title", "description"]);
  return { target, condition, label, raw };
}

function normalizeBranch(raw: unknown, index: number): RawBranch | undefined {
  if (typeof raw === "string") return { id: `branch-${index + 1}`, start: raw.trim() || undefined };
  if (!isRecord(raw)) return undefined;
  let start = pickString(raw, [
    "start",
    "startStage",
    "startStageId",
    "startStageName",
    "first",
    "firstStage",
    "firstStageId",
    "stage",
    "stageId",
    "next",
  ]);
  if (!start) {
    const list = pickArray(raw, ["stages", "paths", "steps", "stageIds"]);
    const first = list?.[0];
    if (typeof first === "string") start = first.trim();
    else if (isRecord(first)) start = pickString(first, ["id", "stageId", "key"]);
  }
  return {
    id: pickString(raw, ["id", "branchId", "key"]),
    title: pickString(raw, ["title", "name", "label"]),
    start: start?.trim() || undefined,
  };
}

function readRoutes(stage: JsonRecord): RawRoute[] {
  const array = pickArray(stage, ["routes", "transitions", "links", "rules", "decisions", "branchRules", "outcomes"]);
  if (!array) return [];
  return array.map(normalizeRoute).filter((route): route is RawRoute => Boolean(route));
}

function readNext(stage: JsonRecord, routes: RawRoute[]): string | undefined {
  const direct = pickString(stage, [
    "next",
    "nextStage",
    "nextStageId",
    "nextStageName",
    "defaultNext",
    "goto",
    "onComplete",
    "defaultTarget",
  ]);
  if (direct) return direct;
  const fallback = routes.find((route) => !route.condition?.trim());
  if (fallback?.target) return fallback.target;
  const explicitDefault = routes.find((route) => isRecord(route.raw) && pickBoolean(route.raw, ["default", "isDefault", "fallback"]) === true);
  return explicitDefault?.target;
}

function readStageKind(raw: string | undefined, hasForm: boolean): { kind: StageEntry["kind"]; original: string } {
  const original = (raw ?? "").trim();
  const lower = original.toLowerCase();
  if (!lower) return { kind: hasForm ? "form" : "action", original };
  if (["form", "forms", "screen", "page", "questionnaire", "input", "subform", "stage", "formstage"].includes(lower)) {
    return { kind: "form", original };
  }
  if (["condition", "decision", "gateway", "rule", "branch", "branching"].includes(lower)) {
    return { kind: "condition", original };
  }
  if (["parallel", "split", "fork", "parallelgroup", "parallel-group", "concurrent", "parallelbranches"].includes(lower)) {
    return { kind: "parallel", original };
  }
  if (["task", "review", "assessment", "casetask", "case-task", "backoffice", "back-office", "approval", "handling", "work"].includes(lower)) {
    return { kind: "task", original };
  }
  if (["confirmation", "end", "complete", "completed", "thankyou", "thank-you", "finish", "terminal"].includes(lower)) {
    return { kind: "confirmation", original };
  }
  if (["redirect", "url", "external"].includes(lower)) return { kind: "redirect", original };
  if (["timer", "wait", "delay", "sla", "escalation", "reminder", "timeout"].includes(lower)) {
    return { kind: "timer", original };
  }
  if (["action", "integration", "notification", "email", "webhook", "automation", "message", "process"].includes(lower)) {
    return { kind: "action", original };
  }
  return { kind: hasForm ? "form" : "action", original };
}

function asAchieveFormTree(value: unknown, depth = 0): FormTree | undefined {
  if (depth > 4 || !isRecord(value)) return undefined;
  if (isRecord(value.root) && Array.isArray(value.root.sections)) {
    return {
      root: value.root as unknown as AchieveForm,
      subforms: isRecord(value.subforms) ? (value.subforms as FormTree["subforms"]) : {},
    };
  }
  if (typeof value.formName === "string" && Array.isArray(value.sections)) {
    return { root: value as unknown as AchieveForm, subforms: {} };
  }
  if (Array.isArray(value.sections)) {
    const formName = pickString(value, ["formName", "name", "title"]) ?? "Form";
    return { root: { formName, sections: value.sections } as unknown as AchieveForm, subforms: {} };
  }
  if (Array.isArray(value.fields)) {
    const formName = pickString(value, ["formName", "name", "title"]) ?? "Form";
    return {
      root: {
        formName,
        sections: [{ name: pickString(value, ["sectionName", "title", "name"]) ?? formName, props: {}, fields: value.fields }],
      } as unknown as AchieveForm,
      subforms: {},
    };
  }
  for (const key of ["form", "definition", "tree", "formDefinition", "formTree", "achievedForm", "document"]) {
    if (isRecord(value[key])) {
      const nested = asAchieveFormTree(value[key], depth + 1);
      if (nested) return nested;
    }
  }
  return undefined;
}

function buildBundleFormMap(wrapper: JsonRecord, process: JsonRecord): Map<string, unknown> {
  const map = new Map<string, unknown>();
  const keys = ["forms", "formDefinitions", "formTrees", "trees", "subforms", "definitions", "formMap", "formLibrary", "achievedForms"];
  for (const source of [wrapper, process]) {
    for (const key of keys) {
      const value = source[key];
      if (isRecord(value)) {
        for (const [id, form] of Object.entries(value)) {
          if (!map.has(id)) map.set(id, form);
        }
      } else if (Array.isArray(value)) {
        for (const form of value) {
          if (!isRecord(form)) continue;
          const id = pickString(form, ["id", "formId", "formName", "name"]);
          if (id && !map.has(id)) map.set(id, form);
        }
      }
    }
  }
  return map;
}

function findBundleForm(map: Map<string, unknown>, id: string): unknown {
  if (map.has(id)) return map.get(id);
  const normalized = toFieldIdentifier(id);
  for (const [key, value] of map) {
    if (toFieldIdentifier(key) === normalized) return value;
    if (isRecord(value)) {
      const root = isRecord(value.root) ? value.root : value;
      const formId = pickString(root, ["id", "formId"]) ?? (isRecord(root.props) ? pickString(root.props, ["id", "formId"]) : undefined);
      const formName = pickString(root, ["formName", "name", "title"]);
      if (formId === id || formName === id) return value;
    }
  }
  return undefined;
}

function renameCollidingFieldKeys(
  form: FormDefinition,
  usedKeys: Set<string>,
  rawToKey: Map<string, string>,
  sourceNamesPerKey: Map<string, string>,
  path: string,
  issues: ConversionIssue[],
): void {
  const rename: Record<string, string> = {};
  const fields: FormField[] = [];
  const visit = (list: FormField[]): void => {
    for (const field of list) {
      fields.push(field);
      if (field.children?.length) visit(field.children);
      const achieve = isRecord(field.extensions?.achieve) ? field.extensions.achieve : undefined;
      const sourceName = typeof achieve?.sourceName === "string" ? achieve.sourceName : field.key;
      let key = field.key;
      if (usedKeys.has(key)) {
        const newKey = uniqueFieldIdentifier(key, usedKeys, key);
        rename[key] = newKey;
        key = newKey;
        field.key = newKey;
        if (achieve) {
          if (typeof achieve.sourceName === "string" && achieve.originalSourceName === undefined) {
            achieve.originalSourceName = achieve.sourceName;
          }
          achieve.sourceName = newKey;
        }
      } else {
        usedKeys.add(key);
      }
      if (sourceName) {
        const previous = rawToKey.get(sourceName);
        if (previous && previous !== key) sourceNamesPerKey.set(sourceName, previous);
        else if (!previous) rawToKey.set(sourceName, key);
      }
      rawToKey.set(key, key);
      rawToKey.set(toFieldIdentifier(key), key);
    }
  };
  for (const section of form.sections) visit(section.fields);
  const entries = Object.entries(rename);
  if (entries.length === 0) return;
  const aliases = Object.fromEntries(entries);
  const rewrite = (source: string | undefined): string | undefined =>
    source === undefined ? undefined : rewriteCrownIdentifiers(source, aliases, { reserved: usedKeys });
  for (const section of form.sections) {
    if (section.visibleWhen !== undefined) section.visibleWhen = rewrite(section.visibleWhen);
    if (section.validation !== undefined) section.validation = rewrite(section.validation);
    if (section.validationMessageExpression !== undefined) {
      section.validationMessageExpression = rewrite(section.validationMessageExpression);
    }
  }
  for (const field of fields) {
    if (field.visibleWhen !== undefined) field.visibleWhen = rewrite(field.visibleWhen);
    if (field.requiredWhen !== undefined) field.requiredWhen = rewrite(field.requiredWhen);
    if (field.readOnlyWhen !== undefined) field.readOnlyWhen = rewrite(field.readOnlyWhen);
    if (field.formula !== undefined) field.formula = rewrite(field.formula);
    if (field.defaultValueExpression !== undefined) field.defaultValueExpression = rewrite(field.defaultValueExpression);
    if (field.validation?.custom !== undefined) field.validation.custom = rewrite(field.validation.custom);
  }
  for (const stage of form.flow?.stages ?? []) {
    if (stage.condition !== undefined) stage.condition = rewrite(stage.condition);
    for (const route of stage.routes ?? []) if (route.when !== undefined) route.when = rewrite(route.when);
    for (const action of stage.actions ?? []) if (action.when !== undefined) action.when = rewrite(action.when);
  }
  issues.push({
    severity: "warning",
    code: "achieve-process-field-key-renamed",
    message: `Duplicate field key(s) across process forms (${entries
      .map(([from, to]) => `${from} -> ${to}`)
      .join(", ")}) were renamed; expressions in that form were rewritten.`,
    path,
  });
}

function translateProcessExpression(
  source: string | undefined,
  rawToKey: Map<string, string>,
  path: string,
  issues: ConversionIssue[],
  what: string,
): string | undefined {
  if (!source || !source.trim()) return undefined;
  const result = translateAchieveExpressionWithKeys(source, rawToKey, path);
  if (result.issues.length > 0 || !result.expression) {
    issues.push({
      severity: "warning",
      code: "achieve-process-condition-untranslated",
      message: `Could not convert Service Designer ${what} "${source}"; the original expression was preserved and may need review.`,
      path,
    });
    for (const issue of result.issues) {
      issues.push({
        severity: "warning",
        code: "achieve-process-condition-detail",
        message: issue.message,
        ...(issue.path ? { path: issue.path } : {}),
      });
    }
    return source.trim();
  }
  return result.expression;
}

function readTaskDue(
  record: JsonRecord,
  path: string,
  issues: ConversionIssue[],
): { dueOffsetMinutes?: number; dueAt?: string } {
  const explicitOffset = pickNumber(record, [
    "dueOffsetMinutes",
    "dueInMinutes",
    "dueMinutes",
    "afterMinutes",
    "afterCreationMinutes",
    "afterCreatedMinutes",
    "slaMinutes",
    "minutes",
    "timeToComplete",
  ]);
  let dueOffsetMinutes = explicitOffset;
  if (dueOffsetMinutes === undefined) {
    const days = pickNumber(record, ["dueInDays", "days"]);
    const hours = pickNumber(record, ["dueInHours", "hours"]);
    if (days !== undefined || hours !== undefined) {
      dueOffsetMinutes = (days ?? 0) * 1440 + (hours ?? 0) * 60;
    }
  }
  if (dueOffsetMinutes === undefined) {
    for (const key of ["dueIn", "due", "duration", "sla", "timeToComplete"]) {
      const parsed = parseProcessDurationMinutes(record[key]);
      if (parsed !== undefined) {
        dueOffsetMinutes = parsed;
        break;
      }
    }
  }
  let dueAt: string | undefined;
  const rawDue = pickString(record, ["dueAt", "dueDate", "deadline"]);
  if (rawDue) {
    if (Number.isNaN(Date.parse(rawDue))) {
      issues.push({
        severity: "warning",
        code: "achieve-process-task-due-invalid",
        message: `Task due date "${rawDue}" is not a valid ISO date/timestamp and was ignored.`,
        path,
      });
    } else {
      dueAt = rawDue;
    }
  }
  if (dueOffsetMinutes !== undefined && !Number.isFinite(dueOffsetMinutes)) dueOffsetMinutes = undefined;
  return {
    ...(dueOffsetMinutes !== undefined ? { dueOffsetMinutes } : {}),
    ...(dueAt ? { dueAt } : {}),
  };
}

function normalizeTaskAssignee(record: JsonRecord): string | undefined {
  const raw = record.assignedTo ?? record.assignee ?? record.owner ?? record.assignedToEmail ?? record.assigneeEmail;
  if (typeof raw === "string" && raw.trim()) return raw.trim().slice(0, 160);
  if (isRecord(raw)) {
    const value = pickString(raw, ["email", "name", "id", "displayName"]);
    if (value) return value.slice(0, 160);
  }
  return undefined;
}

function readTaskDefinition(
  raw: JsonRecord,
  fallbackTitle: string | undefined,
  fallbackId: string,
  path: string,
  issues: ConversionIssue[],
): CaseAutomationTaskDefinition | undefined {
  const title = pickString(raw, ["title", "name", "label", "taskTitle", "taskName"]) ?? fallbackTitle;
  if (!title) {
    issues.push({
      severity: "warning",
      code: "achieve-process-task-title-missing",
      message: `Case task at ${path} has no title; it was skipped and preserved in the raw process.`,
      path,
    });
    return undefined;
  }
  const description = pickString(raw, ["description", "instructions", "notes", "helpText", "details"]);
  const assignedTo = normalizeTaskAssignee(raw);
  const queue = pickString(raw, ["queue", "team", "group", "queueName"]);
  const priority = normalizeProcessPriority(raw.priority ?? raw.defaultPriority, `${path}.priority`, issues);
  const due = readTaskDue(raw, path, issues);
  const id = pickString(raw, ["id", "taskId", "key"]) ?? fallbackId;
  return {
    id,
    title: title.slice(0, 200),
    ...(description ? { description: description.slice(0, 4000) } : {}),
    ...(assignedTo ? { assignedTo } : {}),
    ...(queue ? { queue: queue.slice(0, 120) } : {}),
    ...(priority ? { priority } : {}),
    ...due,
    extensions: { source: "achieve-process", rawTask: cloneRecord(raw) as Record<string, unknown> },
  };
}

function readEscalationStep(
  raw: JsonRecord,
  fallbackId: string,
  path: string,
  context: { slaMinutes?: number; rawToKey?: Map<string, string> },
  issues: ConversionIssue[],
): CaseAutomationEscalationStepDefinition | undefined {
  const record = isRecord(raw.timer) ? { ...raw, ...raw.timer } : isRecord(raw.escalation) ? { ...raw, ...raw.escalation } : raw;
  const before = pickBoolean(record, ["before", "beforeDue", "isBefore"]) === true || pickString(record, ["position", "relativeTo"])?.toLowerCase().includes("before");
  const negate = (value: number) => (before ? -Math.abs(value) : value);
  let dueOffsetMinutes: number | undefined;
  const directOffset = pickNumber(record, ["dueOffsetMinutes", "offsetMinutes", "escalationOffsetMinutes"]);
  if (directOffset !== undefined) dueOffsetMinutes = directOffset;
  if (dueOffsetMinutes === undefined) {
    const beforeMinutes = pickNumber(record, ["beforeMinutes", "minutesBefore", "beforeDueMinutes"]);
    if (beforeMinutes !== undefined) dueOffsetMinutes = -Math.abs(beforeMinutes);
  }
  if (dueOffsetMinutes === undefined) {
    const afterMinutes = pickNumber(record, ["afterMinutes", "minutesAfter", "afterDueMinutes"]);
    if (afterMinutes !== undefined) dueOffsetMinutes = negate(Math.abs(afterMinutes));
  }
  if (dueOffsetMinutes === undefined) {
    const afterCreated = pickNumber(record, [
      "afterCreatedMinutes",
      "afterCreationMinutes",
      "afterStartMinutes",
      "fromStartMinutes",
      "fromCreationMinutes",
    ]);
    if (afterCreated !== undefined) {
      dueOffsetMinutes = context.slaMinutes !== undefined ? afterCreated - context.slaMinutes : afterCreated;
    }
  }
  if (dueOffsetMinutes === undefined) {
    for (const key of ["duration", "offset", "delay", "time", "wait"]) {
      const parsed = parseProcessDurationMinutes(record[key]);
      if (parsed !== undefined) {
        dueOffsetMinutes = negate(parsed);
        break;
      }
    }
  }
  if (dueOffsetMinutes === undefined) {
    for (const key of ["minutes", "hours", "days"]) {
      const parsed = pickNumber(record, [key]);
      if (parsed !== undefined) {
        dueOffsetMinutes = negate(key === "day" || key === "days" ? parsed * 1440 : key === "hours" ? parsed * 60 : parsed);
        break;
      }
    }
  }
  if (dueOffsetMinutes === undefined || !Number.isFinite(dueOffsetMinutes)) {
    issues.push({
      severity: "warning",
      code: "achieve-process-escalation-invalid",
      message: `Escalation/timer at ${path} has no understandable offset; it was preserved in the raw process.`,
      path,
    });
    return undefined;
  }
  const id = pickString(record, ["id", "stepId", "timerId", "key"]) ?? fallbackId;
  const label = pickString(record, ["label", "title", "name"]);
  const note = pickString(record, ["note", "message", "description", "instructions"]);
  const priority = normalizeProcessPriority(record.priority, `${path}.priority`, issues);
  let email = pickString(record, ["email", "notifyEmail", "recipient"]);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    issues.push({
      severity: "warning",
      code: "achieve-process-escalation-email-invalid",
      message: `Escalation email "${email}" is not a valid address and was ignored.`,
      path,
    });
    email = undefined;
  }
  const queueValue = record.queue ?? record.team;
  const assignedValue = record.assignedTo ?? record.assignee ?? record.owner;
  let createTask: CaseAutomationEscalationStepDefinition["createTask"];
  const rawTask = isRecord(record.createTask)
    ? record.createTask
    : isRecord(record.task) && (record.task.title !== undefined || record.task.name !== undefined)
      ? record.task
      : typeof record.createTask === "string" && record.createTask.trim()
        ? { title: record.createTask.trim() }
        : undefined;
  if (rawTask) {
    const task = readTaskDefinition(rawTask, undefined, `${id}-task`, `${path}.createTask`, issues);
    if (task) {
      const escalationDue = readTaskDue(rawTask, `${path}.createTask`, issues);
      if (escalationDue.dueOffsetMinutes !== undefined && escalationDue.dueAt === undefined) {
        // Escalation tasks support a relative offset; dueAt is optional.
      }
      createTask = {
        title: task.title,
        ...(task.description ? { description: task.description } : {}),
        ...(task.assignedTo ? { assignedTo: task.assignedTo } : {}),
        ...(escalationDue.dueOffsetMinutes !== undefined ? { dueOffsetMinutes: escalationDue.dueOffsetMinutes } : {}),
        ...(escalationDue.dueAt ? { dueAt: escalationDue.dueAt } : {}),
      };
    }
  }
  return {
    id,
    ...(label ? { label: label.slice(0, 120) } : {}),
    dueOffsetMinutes: Math.round(dueOffsetMinutes * 100) / 100,
    ...(note ? { note: note.slice(0, 1000) } : {}),
    ...(priority ? { priority } : {}),
    ...(queueValue === null ? { queue: null } : typeof queueValue === "string" && queueValue.trim() ? { queue: queueValue.trim().slice(0, 120) } : {}),
    ...(assignedValue === null
      ? { assignedTo: null }
      : typeof assignedValue === "string" && assignedValue.trim()
        ? { assignedTo: assignedValue.trim().slice(0, 160) }
        : {}),
    ...(email ? { email } : {}),
    ...(pickBoolean(record, ["notify", "sendEmail", "notifyStaff"]) !== undefined
      ? { notify: pickBoolean(record, ["notify", "sendEmail", "notifyStaff"]) }
      : {}),
    ...(createTask ? { createTask } : {}),
  };
}

function readSlaMinutes(record: JsonRecord | undefined, keys: string[]): number | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (value === undefined || value === null) continue;
    const parsed = parseProcessDurationMinutes(value);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

/**
 * Convert a Service Designer process/case export into a CrownForms form with
 * common flow stages and `metadata.extensions.caseAutomation` for the host
 * case/task store. Unsupported constructs are preserved in
 * `metadata.extensions.achieveProcess` with deterministic warnings.
 */
export function convertAchieveProcessWithConverter(
  value: unknown,
  options: AchieveProcessConvertOptions,
  convertTree: ConvertTree,
): { form: FormDefinition; issues: ConversionIssue[] } {
  const unwrapped = unwrapProcessDocument(value);
  if (!unwrapped) {
    throw new Error("Not a Service Designer process export (expected a process object with stages).");
  }
  const { process, wrapper } = unwrapped;
  const issues: ConversionIssue[] = [];
  const rawProcess = cloneRecord(process) as JsonRecord;
  const rawWrapper = wrapper === process ? undefined : (cloneRecord(wrapper) as JsonRecord);

  const processId = pickString(process, ["processId", "id", "key"]) ?? "achieved-process";
  const processName = pickString(process, ["processName", "name", "title", "displayName"]) ?? "Service Designer process";
  const processDescription = pickString(process, ["description", "processDescription", "summary"]);
  const processPath = "process";

  const warningsForPreserved = (source: JsonRecord | undefined, prefix: string): void => {
    if (!source) return;
    const scriptKeys = ["scripts", "customScripts", "clientScript", "serverScript", "javascript", "entityFormClientValidate", "onLoad", "onSubmit"];
    if (scriptKeys.some((key) => source[key] !== undefined)) {
      issues.push({
        severity: "warning",
        code: "achieve-process-script-preserved",
        message: "Service Designer process scripts are preserved in the raw process extension and were not executed.",
        path: prefix,
      });
    }
    if (["integrations", "webhooks", "notifications", "emails", "actions"].some((key) => source[key] !== undefined)) {
      issues.push({
        severity: "warning",
        code: "achieve-process-integration-preserved",
        message: "Service Designer process integrations/notifications are preserved in the raw process extension and require host connectors to execute.",
        path: prefix,
      });
    }
    if (["permissions", "roles", "access", "security"].some((key) => source[key] !== undefined)) {
      issues.push({
        severity: "warning",
        code: "achieve-process-permissions-preserved",
        message: "Service Designer process permissions/roles are preserved in the raw process extension; use CrownForms authorisation and assignments.",
        path: prefix,
      });
    }
    if (["taskApi", "fillTaskApi", "api", "endpoints"].some((key) => source[key] !== undefined)) {
      issues.push({
        severity: "warning",
        code: "achieve-process-task-api-preserved",
        message: "Service Designer Task API/FillTask API settings are preserved in the raw process extension; host case/task APIs are used instead.",
        path: prefix,
      });
    }
    if (["variables", "dataSources", "lookups", "data"].some((key) => source[key] !== undefined)) {
      issues.push({
        severity: "warning",
        code: "achieve-process-data-preserved",
        message: "Service Designer process data/variables/lookups are preserved in the raw process extension and require host data sources.",
        path: prefix,
      });
    }
  };
  warningsForPreserved(process, processPath);

  const bundleForms = buildBundleFormMap(wrapper, process);
  const caseSource: JsonRecord | undefined =
    pickRecord(process, ["case", "cases", "caseManagement", "caseSettings", "caseConfig", "caseDefinition", "caseModel"]) ??
    (isRecord(wrapper) && wrapper !== process
      ? pickRecord(wrapper, ["case", "cases", "caseManagement", "caseSettings", "caseConfig"])
      : undefined);

  // ---- Case settings -------------------------------------------------------
  const caseType =
    pickString(caseSource, ["caseType", "type", "template", "caseTemplate", "class", "caseClass"]) ??
    pickString(process, ["caseType", "caseTemplate", "caseClass"]);
  const caseQueue =
    pickString(caseSource, ["queue", "defaultQueue", "queueName", "team", "teamName"]) ??
    pickString(process, ["queue", "defaultQueue", "caseQueue", "caseQueueName", "caseTeam"]);
  const caseAssignedTo =
    pickString(caseSource, ["assignedTo", "assignee", "owner", "defaultAssignee"]) ??
    pickString(process, ["assignedTo", "caseAssignee", "caseOwner"]);
  const casePriority = normalizeProcessPriority(
    caseSource?.priority ?? caseSource?.defaultPriority ?? process.priority ?? process.defaultPriority,
    "process.case.priority",
    issues,
  );
  const slaMinutes =
    readSlaMinutes(caseSource, ["slaMinutes", "dueMinutes", "dueInMinutes", "durationMinutes", "timeToComplete", "sla", "duration"]) ??
    readSlaMinutes(process, ["slaMinutes", "dueMinutes", "sla", "slaDuration", "timeToComplete", "targetMinutes"]);
  const statusMapping = readStatusMapping(caseSource ?? process, "process.case", issues);

  // ---- Stages --------------------------------------------------------------
  const rawStages = pickStages(process, ["stages", "stageDefinitions", "processStages", "steps"]);
  if (rawStages.length === 0) {
    throw new Error("Service Designer process export contains no stages.");
  }
  // Include inline stage objects declared inside parallel branch definitions.
  const stageObjects = [...rawStages];
  const seenStageIds = new Set(stageObjects.map((stage) => pickString(stage, ["id", "stageId", "stageKey", "key"])));
  for (const stage of [...rawStages]) {
    const branches = pickArray(stage, ["branches", "paths", "parallelBranches", "parallelStages"]);
    for (const branch of branches ?? []) {
      if (!isRecord(branch)) continue;
      const inline = pickArray(branch, ["stages", "steps"]);
      for (const candidate of inline ?? []) {
        if (!isRecord(candidate)) continue;
        const id = pickString(candidate, ["id", "stageId", "stageKey", "key"]);
        if (id && !seenStageIds.has(id)) {
          seenStageIds.add(id);
          stageObjects.push(candidate);
        }
      }
    }
  }

  const usedFieldKeys = new Set<string>();
  const usedSectionIds = new Set<string>();
  const usedFlowIds = new Set<string>();
  const rawToKey = new Map<string, string>();
  const ambiguousRawNames = new Map<string, string>();
  const sections: FormSection[] = [];
  const entries: StageEntry[] = [];
  const tasksByKey = new Map<string, CaseAutomationTaskDefinition>();
  const escalationSteps: CaseAutomationEscalationStepDefinition[] = [];
  const usedEscalationIds = new Set<string>();
  const stageMap: Record<string, CaseAutomationStageMapping> = {};
  const unsupportedStages: Array<{ stageId: string; type: string; reason: string }> = [];
  const sectionsFlowStages: FormStage[] = [];
  const flowStageById = new Map<string, FormStage>();

  const addTask = (task: CaseAutomationTaskDefinition | undefined): string | undefined => {
    if (!task) return undefined;
    const key = task.id ? `id:${task.id}` : `title:${task.title.toLowerCase()}|${task.assignedTo ?? ""}`;
    const existing = tasksByKey.get(key);
    if (existing) return existing.id;
    // Also dedupe by title + assignee when ids differ.
    for (const candidate of tasksByKey.values()) {
      if (candidate.title.toLowerCase() === task.title.toLowerCase() && (candidate.assignedTo ?? "") === (task.assignedTo ?? "")) {
        return candidate.id;
      }
    }
    tasksByKey.set(key, task);
    return task.id;
  };

  const addEscalation = (raw: JsonRecord, fallbackId: string, path: string): void => {
    const step = readEscalationStep(raw, fallbackId, path, { slaMinutes }, issues);
    if (!step) return;
    let id = step.id;
    let suffix = 2;
    while (usedEscalationIds.has(id)) id = `${step.id}_${suffix++}`;
    usedEscalationIds.add(id);
    escalationSteps.push({ ...step, id });
  };

  for (const [stageListIndex, source] of stageObjects.entries()) {
    const sourceId = pickString(source, ["id", "stageId", "stageKey", "key", "name", "title"]) ?? `stage-${stageListIndex + 1}`;
    const sourceKey = toFieldIdentifier(sourceId, `stage_${stageListIndex + 1}`);
    const stagePath = `process.stages.${sourceId}`;
    const title = pickString(source, ["title", "name", "stageName", "label", "displayName"]) ?? sourceId;
    warningsForPreserved(source, stagePath);

    // Resolve embedded form content (if any).
    let tree: FormTree | undefined;
    const inlineCandidates = ["form", "formDefinition", "definition", "tree", "achievedForm", "document"].filter(
      (key) => source[key] !== undefined,
    );
    for (const key of inlineCandidates) {
      const candidate = source[key];
      if (typeof candidate === "string") {
        const bundleForm = findBundleForm(bundleForms, candidate);
        if (bundleForm !== undefined) {
          tree = asAchieveFormTree(bundleForm);
          if (tree) break;
        }
      } else {
        tree = asAchieveFormTree(candidate);
        if (tree) break;
      }
    }
    if (!tree && Array.isArray(source.sections)) {
      tree = asAchieveFormTree({ formName: title, sections: source.sections });
    }
    if (!tree && Array.isArray(source.fields)) {
      tree = asAchieveFormTree({ formName: title, fields: source.fields });
    }
    if (!tree) {
      const formId = pickString(source, ["formId", "formName", "formRef", "formKey"]);
      if (formId) {
        const bundleForm = findBundleForm(bundleForms, formId);
        if (bundleForm !== undefined) tree = asAchieveFormTree(bundleForm);
      }
    }
    const hasForm = Boolean(tree);
    const rawKind = pickString(source, ["type", "stageType", "kind", "mode", "objectType"]);
    const { kind, original: originalKind } = readStageKind(rawKind, hasForm);
    if (rawKind && !["form", "forms", "screen", "page", "questionnaire", "input", "subform", "stage", "formstage", "condition", "decision", "gateway", "rule", "branch", "branching", "parallel", "split", "fork", "parallelgroup", "parallel-group", "concurrent", "parallelbranches", "task", "review", "assessment", "casetask", "case-task", "backoffice", "back-office", "approval", "handling", "work", "confirmation", "end", "complete", "completed", "thankyou", "thank-you", "finish", "terminal", "redirect", "url", "external", "timer", "wait", "delay", "sla", "escalation", "reminder", "timeout", "action", "integration", "notification", "email", "webhook", "automation", "message", "process"].includes(rawKind.toLowerCase())) {
      issues.push({
        severity: "warning",
        code: "achieve-process-stage-type-unsupported",
        message: `Stage "${title}" uses unsupported Service Designer stage type "${rawKind}"; it was converted as ${kind === "form" ? "a form stage" : "an action stage"} and preserved in extensions.`,
        path: stagePath,
      });
      unsupportedStages.push({ stageId: sourceId, type: rawKind, reason: "stage type unsupported" });
    }

    const routes = readRoutes(source);
    const rawNext = readNext(source, routes);
    const rawCondition = pickString(source, ["condition", "when", "expression", "rule", "query", "criteria"]);
    const rawBranches = (pickArray(source, ["branches", "paths", "parallelBranches", "parallelStages"]) ?? [])
      .map((branch, index) => normalizeBranch(branch, index))
      .filter((branch): branch is RawBranch => Boolean(branch));
    const entry: StageEntry = {
      source,
      sourceId,
      sourceKey,
      title,
      kind,
      originalKind: originalKind || kind,
      flowIds: [],
      sectionIds: [],
      rawNext,
      rawRoutes: routes,
      rawBranches,
      rawCondition,
      stageStatus: pickString(source, ["caseStatus", "setsStatus", "status", "onCompleteStatus", "outcomeStatus", "resultStatus"]),
    };

    if (kind === "form") {
      if (!tree) {
        issues.push({
          severity: "warning",
          code: "achieve-process-stage-form-empty",
          message: `Form stage "${title}" has no form definition; an empty section was created from the stage title.`,
          path: stagePath,
        });
        tree = { root: { formName: title, sections: [{ name: title, props: {}, fields: [] }] } as unknown as AchieveForm, subforms: {} };
      }
      const converted = convertTree(tree);
      for (const issue of converted.issues) {
        issues.push({
          ...issue,
          path: `${stagePath}${issue.path ? `.${issue.path}` : ""}`,
          code: `achieve-process-${issue.code}`,
        });
      }
      if (converted.form.metadata?.scripts) {
        issues.push({
          severity: "warning",
          code: "achieve-process-script-preserved",
          message: `Embedded form actions/scripts in stage "${title}" were mapped to FormApi plans only and never execute vendor JavaScript.`,
          path: stagePath,
        });
      }
      renameCollidingFieldKeys(converted.form, usedFieldKeys, rawToKey, ambiguousRawNames, stagePath, issues);
      const rawSections = converted.form.sections;
      if (rawSections.length === 0) {
        rawSections.push({ id: "section", title, fields: [] });
      }
      rawSections.forEach((section, sectionIndex) => {
        const newSectionId = uniqueFieldIdentifier(
          sectionIndex === 0 ? `${sourceKey}_${section.id}` : `${sourceKey}_${section.id}_${sectionIndex + 1}`,
          usedSectionIds,
          `${sourceKey}_section`,
        );
        section.id = newSectionId;
        section.extensions = { ...(section.extensions ?? {}), achieve: { ...(isRecord(section.extensions?.achieve) ? section.extensions.achieve : {}), id: newSectionId } };
        sections.push(section);
        const flowId = normalizeFlowId(sectionIndex === 0 ? sourceKey : `${sourceKey}_${sectionIndex + 1}`, usedFlowIds);
        entry.flowIds.push(flowId);
        entry.sectionIds.push(newSectionId);
        const stageTitle = sectionIndex === 0 ? title : section.title ? `${title}: ${section.title}` : title;
        const stage: FormStage = {
          id: flowId,
          title: stageTitle,
          type: "form",
          sectionId: newSectionId,
          next: null,
          layout: { x: 80 + stageListIndex * 280, y: 120 },
          config: { source: "achieveforms", process: true, sourceStageId: sourceId, sectionId: newSectionId },
        };
        stage.extensions = { achieveProcess: { sourceStageId: sourceId, rawStage: cloneRecord(source) } };
        sectionsFlowStages.push(stage);
        flowStageById.set(flowId, stage);
      });
    } else {
      const flowId = normalizeFlowId(sourceKey, usedFlowIds);
      entry.flowIds.push(flowId);
      let type: FormStageType = "action";
      const stage: FormStage = {
        id: flowId,
        title,
        type,
        next: null,
        layout: { x: 80 + stageListIndex * 280, y: 120 },
        config: { source: "achieveforms", process: true, sourceStageId: sourceId, stageType: originalKind || kind },
      };
      const actions: FormAction[] = [];
      if (kind === "condition") {
        type = "condition";
      } else if (kind === "parallel") {
        type = "parallel";
        if (rawBranches.length === 0) {
          issues.push({
            severity: "warning",
            code: "achieve-process-parallel-no-branches",
            message: `Parallel stage "${title}" declares no branches; it acts as a pass-through gateway.`,
            path: stagePath,
          });
        }
      } else if (kind === "confirmation") {
        type = "confirmation";
      } else if (kind === "redirect") {
        type = "redirect";
        const url = pickString(source, ["url", "redirectUrl", "targetUrl", "location"]) ?? pickString(pickRecord(source, ["redirect", "config"]), ["url", "href"]);
        if (url) {
          actions.push({
            id: `${flowId}-redirect`,
            type: "redirect",
            title: `Redirect after ${title}`,
            config: { url },
          });
        } else {
          issues.push({
            severity: "warning",
            code: "achieve-process-redirect-url-missing",
            message: `Redirect stage "${title}" has no URL; the stage was kept without a redirect action.`,
            path: stagePath,
          });
        }
      } else if (kind === "timer") {
        const timer =
          pickRecord(source, ["timer", "escalation", "sla", "reminder", "wait"]) ?? source;
        entry.timer = timer;
        if (isRecord(source.timer)) addEscalation(source.timer, `${sourceKey}-timer`, `${stagePath}.timer`);
        else if (isRecord(source.escalation)) addEscalation(source.escalation, `${sourceKey}-timer`, `${stagePath}.escalation`);
        else addEscalation(source, `${sourceKey}-timer`, stagePath);
        if (pickArray(source, ["timer", "escalation"]) === undefined && !isRecord(source.timer) && !isRecord(source.escalation) && escalationSteps.length === 0) {
          issues.push({
            severity: "warning",
            code: "achieve-process-timer-preserved",
            message: `Timer stage "${title}" could not be mapped to an SLA escalation step and is preserved in stage extensions.`,
            path: stagePath,
          });
        }
      } else if (kind === "task") {
        const taskSource = pickRecord(source, ["task", "caseTask", "taskDefinition", "work"]) ?? source;
        const task = readTaskDefinition(taskSource, title, `${sourceKey}-task`, `${stagePath}.task`, issues);
        if (task) {
          entry.task = task;
          addTask(task);
          stage.config = { ...(stage.config ?? {}), taskId: task.id, assignedTo: task.assignedTo, queue: task.queue };
          const escalationSource = pickRecord(taskSource, ["escalation", "overdueEscalation", "onOverdue", "reminder"]);
          if (escalationSource) {
            addEscalation(escalationSource, `${task.id ?? sourceKey}-overdue`, `${stagePath}.task.escalation`);
          } else {
            const escalateAfter = pickNumber(taskSource, ["escalateAfterMinutes", "escalationMinutes", "overdueMinutes"]);
            if (escalateAfter !== undefined) {
              addEscalation(
                {
                  id: `${task.id ?? sourceKey}-overdue`,
                  label: `${task.title} overdue`,
                  dueOffsetMinutes: task.dueOffsetMinutes !== undefined ? task.dueOffsetMinutes + escalateAfter : escalateAfter,
                  priority: "high",
                  note: `Task "${task.title}" is overdue.`,
                  createTask: { title: `Follow up: ${task.title}`, ...(task.assignedTo ? { assignedTo: task.assignedTo } : {}) },
                },
                `${task.id ?? sourceKey}-overdue`,
                `${stagePath}.task`,
              );
            }
          }
          const rawTaskStatus = pickString(taskSource, ["status", "taskStatus", "initialStatus"]);
          if (rawTaskStatus && !["open", "in_progress", "done", "cancelled"].includes(rawTaskStatus.toLowerCase())) {
            issues.push({
              severity: "warning",
              code: "achieve-process-task-status-preserved",
              message: `Task "${task.title}" uses unsupported status "${rawTaskStatus}"; host tasks start open.`,
              path: `${stagePath}.task`,
            });
          }
        }
      } else if (kind === "action") {
        const integration = pickRecord(source, ["integration", "action", "notification", "webhook", "email"]);
        if (integration) {
          issues.push({
            severity: "warning",
            code: "achieve-process-stage-integration-preserved",
            message: `Integration/action stage "${title}" is preserved on the flow stage config but not executed automatically; configure a CrownForms action connector.`,
            path: stagePath,
          });
        }
      }
      stage.type = type;
      if (actions.length > 0) stage.actions = actions;
      stage.extensions = {
        achieveProcess: {
          sourceStageId: sourceId,
          rawStage: cloneRecord(source),
          ...(kind === "task" && entry.task ? { task: entry.task } : {}),
          ...(kind === "timer" && entry.timer ? { timer: cloneRecord(entry.timer) } : {}),
        },
      };
      sectionsFlowStages.push(stage);
      flowStageById.set(flowId, stage);
    }
    entries.push(entry);
  }

  // ---- Reference resolution ------------------------------------------------
  const referenceMap = new Map<string, string>();
  const registerRef = (key: string, flowId: string): void => {
    const trimmed = key.trim();
    if (!trimmed) return;
    if (!referenceMap.has(trimmed)) referenceMap.set(trimmed, flowId);
    const lower = trimmed.toLowerCase();
    if (!referenceMap.has(lower)) referenceMap.set(lower, flowId);
    const normalized = toFieldIdentifier(trimmed);
    if (normalized && !referenceMap.has(normalized)) referenceMap.set(normalized, flowId);
  };
  for (const entry of entries) {
    const first = entry.flowIds[0]!;
    registerRef(entry.sourceId, first);
    registerRef(entry.sourceKey, first);
    registerRef(entry.title, first);
    if (entry.sourceKey.startsWith("stage_")) registerRef(entry.sourceKey.slice("stage_".length), first);
    if (entry.sourceId.startsWith("AF-Stage-")) registerRef(entry.sourceId.slice("AF-Stage-".length), first);
  }
  const confirmationEntry = entries.find((entry) => entry.kind === "confirmation");
  let confirmationFlowId = confirmationEntry?.flowIds[0];
  if (!confirmationFlowId) {
    confirmationFlowId = normalizeFlowId("confirmation", usedFlowIds);
    const synthetic: FormStage = {
      id: confirmationFlowId,
      title: "Confirmation",
      type: "confirmation",
      next: null,
      layout: { x: 80, y: 120 },
      config: { source: "achieveforms", process: true, synthetic: true },
    };
    sectionsFlowStages.push(synthetic);
    flowStageById.set(synthetic.id, synthetic);
  }
  for (const alias of ["end", "confirmation", "complete", "finish"]) registerRef(alias, confirmationFlowId);

  const resolveRef = (ref: string | undefined): string | undefined => {
    if (!ref) return undefined;
    const trimmed = ref.trim();
    if (!trimmed) return undefined;
    return (
      referenceMap.get(trimmed) ??
      referenceMap.get(trimmed.toLowerCase()) ??
      referenceMap.get(toFieldIdentifier(trimmed)) ??
      undefined
    );
  };
  const resolveRefOrDefault = (ref: string | undefined): { flowId?: string; missing?: string } => {
    if (!ref) return {};
    const trimmed = ref.trim().replace(/^#\/?/, "");
    if (!trimmed) return {};
    if (/^(end|confirmation|complete|finish)$/i.test(trimmed)) return { flowId: confirmationFlowId };
    const flowId = resolveRef(trimmed);
    if (flowId) return { flowId };
    return { missing: ref };
  };

  // Top-level process routes: attach by `from`/`source` when present.
  const topRoutes = pickArray(process, ["routes", "transitions", "links"]);
  if (topRoutes) {
    for (const [index, rawRoute] of topRoutes.entries()) {
      const route = normalizeRoute(rawRoute);
      if (!route) continue;
      const raw = isRecord(rawRoute) ? rawRoute : undefined;
      const from = pickString(raw, ["from", "source", "stageId", "stage", "fromStage", "sourceStage", "fromStageId", "sourceStageId"]);
      if (!from) {
        issues.push({
          severity: "warning",
          code: "achieve-process-route-unassigned",
          message: `Process-level route ${index + 1} has no source stage and was preserved in the raw process.`,
          path: `process.routes[${index}]`,
        });
        continue;
      }
      const entry = entries.find(
        (candidate) =>
          candidate.sourceId === from ||
          candidate.sourceKey === toFieldIdentifier(from) ||
          candidate.title.toLowerCase() === from.toLowerCase(),
      );
      if (!entry) {
        issues.push({
          severity: "warning",
          code: "achieve-process-route-source-missing",
          message: `Process-level route ${index + 1} references unknown source stage "${from}"; it was preserved in the raw process.`,
          path: `process.routes[${index}]`,
        });
        continue;
      }
      entry.rawRoutes.push(route);
    }
  }

  // ---- Wire flow stages ----------------------------------------------------
  const stageStatusMap = new Map<string, string>();
  for (const entry of entries) {
    const entryStagePath = `process.stages.${entry.sourceId}`;
    const firstFlowId = entry.flowIds[0]!;
    const lastFlowId = entry.flowIds[entry.flowIds.length - 1]!;

    // Routes are attached to the last flow stage of the entry (for multi-section forms).
    const routes: FormRoute[] = [];
    const usedRouteIds = new Set<string>();
    for (const [routeIndex, rawRoute] of entry.rawRoutes.entries()) {
      const routePath = `${entryStagePath}.routes[${routeIndex}]`;
      const resolved = resolveRefOrDefault(rawRoute.target);
      if (!resolved.flowId) {
        issues.push({
          severity: "warning",
          code: "achieve-process-route-target-missing",
          message: `Route ${routeIndex + 1} on stage "${entry.title}" targets unknown stage "${rawRoute.target ?? "(none)"}"; the route was preserved in extensions but not wired.`,
          path: routePath,
        });
        continue;
      }
      const when = translateProcessExpression(rawRoute.condition, rawToKey, routePath, issues, "route condition");
      let routeId = pickString(isRecord(rawRoute.raw) ? rawRoute.raw : undefined, ["id", "routeId", "key"]) ?? `route-${routeIndex + 1}`;
      while (usedRouteIds.has(routeId)) routeId = `${routeId}-${usedRouteIds.size + 1}`;
      usedRouteIds.add(routeId);
      routes.push({
        id: routeId,
        ...(when ? { when } : {}),
        next: resolved.flowId,
        ...(rawRoute.label ? { label: rawRoute.label } : {}),
        ...(rawRoute.condition
          ? { extensions: { achieveProcess: { rawCondition: rawRoute.condition } } }
          : {}),
      });
    }

    // Default next.
    let nextFlowId: string | null | undefined;
    if (entry.kind === "confirmation") {
      nextFlowId = null;
    } else if (entry.rawNext) {
      const resolved = resolveRefOrDefault(entry.rawNext);
      if (resolved.flowId) nextFlowId = resolved.flowId;
      else {
        issues.push({
          severity: "warning",
          code: "achieve-process-stage-target-missing",
          message: `Stage "${entry.title}" continues to unknown stage "${entry.rawNext}"; it was linked to ${confirmationFlowId ? "the confirmation stage" : "the end of the flow"}.`,
          path: `${entryStagePath}.next`,
        });
        nextFlowId = confirmationFlowId ?? null;
      }
    } else {
      const fallbackRoute = routes.find((route) => !route.when);
      nextFlowId = fallbackRoute?.next ?? confirmationFlowId ?? null;
    }
    if (entry.kind === "redirect") nextFlowId = null;

    // Wire continuation links between multiple sections of a form stage.
    const flowStages = entry.flowIds.map((id) => flowStageById.get(id)!);
    for (let index = 0; index < flowStages.length - 1; index += 1) {
      flowStages[index]!.next = flowStages[index + 1]!.id;
    }
    const lastStage = flowStageById.get(lastFlowId)!;
    lastStage.next = nextFlowId ?? null;

    if (entry.kind === "condition") {
      const condition = translateProcessExpression(entry.rawCondition, rawToKey, `${entryStagePath}.condition`, issues, "stage condition");
      const firstStage = flowStageById.get(firstFlowId)!;
      if (condition) firstStage.condition = condition;
      else if (entry.rawRoutes.length === 0) {
        firstStage.condition = "true";
        issues.push({
          severity: "warning",
          code: "achieve-process-condition-empty",
          message: `Condition stage "${entry.title}" has no condition; it was treated as always true.`,
          path: entryStagePath,
        });
      }
      if (routes.length > 0) lastStage.routes = routes;
    } else if (routes.length > 0) {
      lastStage.routes = routes;
    }

    if (entry.kind === "parallel") {
      const branches: FormParallelBranch[] = [];
      const usedBranchIds = new Set<string>();
      for (const [branchIndex, rawBranch] of entry.rawBranches.entries()) {
        const branchPath = `${entryStagePath}.branches[${branchIndex}]`;
        const resolved = resolveRefOrDefault(rawBranch.start);
        if (!resolved.flowId) {
          issues.push({
            severity: "warning",
            code: "achieve-process-branch-target-missing",
            message: `Parallel branch ${branchIndex + 1} on "${entry.title}" starts at unknown stage "${rawBranch.start ?? "(none)"}"; the branch was preserved in extensions but not wired.`,
            path: branchPath,
          });
          continue;
        }
        let branchId = rawBranch.id ?? `branch-${branchIndex + 1}`;
        while (usedBranchIds.has(branchId)) branchId = `${branchId}-${usedBranchIds.size + 1}`;
        usedBranchIds.add(branchId);
        branches.push({
          id: branchId,
          ...(rawBranch.title ? { title: rawBranch.title } : {}),
          start: resolved.flowId,
        });
      }
      const firstStage = flowStageById.get(firstFlowId)!;
      if (branches.length > 0) firstStage.branches = branches;
    }

    const resolvedStageStatus = entry.stageStatus
      ? statusMapping[entry.stageStatus] ?? canonicalCaseStatus(entry.stageStatus)
      : undefined;
    if (entry.stageStatus && !resolvedStageStatus) {
      issues.push({
        severity: "warning",
        code: "achieve-process-case-status-unmapped",
        message: `Stage "${entry.title}" sets case status "${entry.stageStatus}", which has no canonical host status; it is preserved in the stage map.`,
        path: `${entryStagePath}.status`,
      });
    }
    if (resolvedStageStatus) stageStatusMap.set(entry.sourceId, resolvedStageStatus);
    stageMap[entry.sourceId] = {
      stageId: firstFlowId,
      title: entry.title,
      kind: entry.originalKind || entry.kind,
      ...(entry.sectionIds.length ? { sectionIds: entry.sectionIds } : {}),
      ...(entry.task?.id ? { taskIds: [entry.task.id] } : {}),
      ...(resolvedStageStatus ? { caseStatus: resolvedStageStatus } : {}),
      sourceStageId: entry.sourceId,
    };
  }
  // Keep declared order across sub-stages and the (possibly synthetic) confirmation.
  const flowStages = [...sectionsFlowStages];
  for (const [index, stage] of flowStages.entries()) {
    stage.layout = { x: 80 + index * 280, y: 120 };
  }

  // ---- Process-level tasks / escalations ----------------------------------
  const topTasks = pickArray(process, ["tasks", "caseTasks", "taskDefinitions"]) ?? [];
  const caseTasks = pickArray(caseSource, ["tasks", "caseTasks", "taskDefinitions"]) ?? [];
  for (const [taskIndex, rawTask] of [...caseTasks, ...topTasks].entries()) {
    if (!isRecord(rawTask)) continue;
    const path = `process.tasks[${taskIndex}]`;
    const task = readTaskDefinition(rawTask, undefined, `task-${taskIndex + 1}`, path, issues);
    if (!task) continue;
    addTask(task);
    const escalationSource = pickRecord(rawTask, ["escalation", "overdueEscalation", "onOverdue", "reminder"]);
    if (escalationSource) addEscalation(escalationSource, `${task.id ?? `task-${taskIndex + 1}`}-overdue`, `${path}.escalation`);
  }
  const topEscalations = [
    ...(pickArray(process, ["escalations", "timers", "slaRules", "reminders"]) ?? []),
    ...(pickArray(caseSource, ["escalations", "timers", "slaRules", "reminders"]) ?? []),
  ];
  for (const [index, rawEscalation] of topEscalations.entries()) {
    if (!isRecord(rawEscalation)) continue;
    addEscalation(rawEscalation, `escalation-${index + 1}`, `process.escalations[${index}]`);
  }
  const escalations = escalationSteps.sort((a, b) => a.dueOffsetMinutes - b.dueOffsetMinutes);

  // ---- Start stage ---------------------------------------------------------
  const rawStart =
    pickString(process, ["startStage", "start", "startStageId", "startStageName", "entryStage", "initialStage", "entry"]) ??
    pickString(caseSource, ["startStage", "start"]);
  let startFlowId: string | undefined;
  if (rawStart) {
    const resolved = resolveRefOrDefault(rawStart);
    if (resolved.flowId) startFlowId = resolved.flowId;
    else {
      issues.push({
        severity: "warning",
        code: "achieve-process-start-missing",
        message: `Process start stage "${rawStart}" was not found; the first stage "${entries[0]?.title ?? ""}" is used instead.`,
        path: "process.startStage",
      });
    }
  }
  startFlowId = startFlowId ?? entries[0]?.flowIds[0] ?? flowStages[0]?.id ?? confirmationFlowId;

  // ---- Case automation config ---------------------------------------------
  const taskList = [...tasksByKey.values()];
  const caseAutomation: CaseAutomationConfig = {
    sourceProcessId: processId,
    sourceProcessName: processName,
    ...(caseType ? { caseType } : {}),
    ...(caseQueue ? { queue: caseQueue } : {}),
    ...(caseAssignedTo ? { assignedTo: caseAssignedTo } : {}),
    ...(casePriority ? { priority: casePriority } : {}),
    ...(slaMinutes !== undefined ? { slaMinutes } : {}),
    tasks: taskList,
    escalationSteps: escalations,
    ...(Object.keys(statusMapping).length > 0 ? { statusMapping } : {}),
    stageMap,
    extensions: {
      ...(rawWrapper && rawWrapper !== process ? { wrapperKeys: Object.keys(rawWrapper) } : {}),
      ...(unsupportedStages.length > 0 ? { unsupportedStages } : {}),
      ...(stageStatusMap.size > 0 ? { stageStatuses: Object.fromEntries(stageStatusMap) } : {}),
    },
  };

  const formId = toFieldIdentifier(processId, "achieved_process");
  const form: FormDefinition = {
    format: FORM_FORMAT,
    version: FORM_VERSION,
    id: formId,
    name: processName,
    title: processName,
    sections,
    flow: {
      id: `${formId}-flow`,
      name: `${processName} flow`,
      start: startFlowId,
      stages: flowStages,
      metadata: {
        sourceVendor: "achieveforms",
        sourceProcess: true,
        sourceProcessId: processId,
      },
    },
    metadata: {
      source: {
        vendor: "achieveforms",
        formId: processId,
        formName: processName,
        ...(options.sourceUrl ? { sourceUrl: options.sourceUrl } : {}),
        ...(options.retrievedAt ? { retrievedAt: options.retrievedAt } : {}),
      },
      extensions: {
        achieve: {
          props: { id: processId },
          process: true,
          processId,
        },
        achieveProcess: {
          processId,
          processName,
          raw: rawProcess,
          ...(rawWrapper && rawWrapper !== process ? { wrapper: rawWrapper } : {}),
          unsupported: {
            ...(unsupportedStages.length > 0 ? { stages: unsupportedStages } : {}),
          },
        },
        caseAutomation,
      },
      ...(issues.length > 0 ? { conversion: issues } : {}),
    },
  };
  if (processDescription) form.description = processDescription;
  return { form, issues };
}

// Re-export the helper types for tests.
export type { CaseAutomationConfig, CaseAutomationEscalationStepDefinition, CaseAutomationTaskDefinition, CasePriority };
