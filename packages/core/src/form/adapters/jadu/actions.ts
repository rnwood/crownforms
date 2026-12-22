import type { ConversionIssue, FormDefinition } from "../../model/types";
import { translateSimpleCondition } from "../powerpages-condition";
import {
  asRecord,
  filesWithPrefix,
  lookupAnswerReference,
  parseJsonValue,
  readJson,
  textValue,
  type JaduActionTemplate,
  type JaduPlaceholder,
  type JaduRegistry,
  type JaduRule,
} from "./model";
import { clauseTypeName, combineConditions, translateClause } from "./clauses";

/* -------------------------------------------------------------------------- */
/* Actions, rules, submission                                                 */
/* -------------------------------------------------------------------------- */
export const ACTION_HASH_NAMES: Record<string, string> = {
  f7df023a569a4e4bef43b91839fa1c8fcfd0f3ab: "CompletePageActionType",
  be4e8e2d0338ca30919508fcd48c7041e43bf54a: "EmailActionType",
  "1add43318b227e91ce6d3aae7ff4b4b31f45a0b0": "CreateCaseActionType",
  "767441aa082651b56bf29ad9119f89c230d61400": "AmendBookingDetailsActionType",
};

export function actionTypeName(actionType: string | undefined): string {
  const raw = (actionType ?? "").trim();
  if (!raw) return "(none)";
  const mapped = ACTION_HASH_NAMES[raw.toLowerCase()];
  if (mapped) return mapped;
  return raw.split("\\").pop() ?? raw;
}

export function actionKind(actionType: string | undefined): "message" | "email" | "integration" | "custom" {
  const name = actionTypeName(actionType).toLowerCase();
  if (name.includes("completepage") || name.includes("submissionmessage")) return "message";
  if (name.includes("email")) return "email";
  if (name.includes("createcase") || name.includes("amendbooking") || name.includes("booking") || name.includes("case") || name.includes("payment") || name.includes("document")) {
    return "integration";
  }
  return "custom";
}

export interface NormalisedMapping {
  field: string;
  type?: string;
  value?: string;
  secondaryValue?: string;
  label?: string;
  placeholders: JaduPlaceholder[];
}

export function normaliseMappings(template: JaduActionTemplate, placeholdersByIdentifier: Map<string, JaduPlaceholder[]>): NormalisedMapping[] {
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

export function placeholderSummary(placeholders: JaduPlaceholder[], registry: JaduRegistry): Array<Record<string, unknown>> {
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

export function normaliseRuleClause(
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

export function ruleConditionExpression(rule: JaduRule, registry: JaduRegistry): { expression?: string; issues: string[] } {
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

export interface JaduSubmissionExtract {
  submission?: FormDefinition["submission"];
  actionTemplates: JaduActionTemplate[];
  rules: JaduRule[];
  emails: Array<Record<string, unknown>>;
  ruleActions: Array<{ template: JaduActionTemplate; mappingByField: Map<string, NormalisedMapping>; rule: JaduRule; ruleExpression?: string }>;
}

export function extractSubmission(files: Record<string, string>, index: Map<string, string>, issues: ConversionIssue[], registry: JaduRegistry): JaduSubmissionExtract {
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

  const submission: NonNullable<FormDefinition["submission"]> = {};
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
