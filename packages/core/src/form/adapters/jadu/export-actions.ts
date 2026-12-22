import type { ConversionIssue, FormAction, FormDefinition } from "../../model/types";
import { toFieldIdentifier } from "../../model/types";
import { translateSimpleCondition } from "../powerpages-condition";
import {
  asRecord,
  configString,
  CREATE_CASE_ACTION_HASH,
  COMPLETE_PAGE_ACTION,
  EMAIL_ACTION,
  fileSlug,
  jsonFile,
  uniqueNumber,
  type JaduActionMappingOut,
  type JaduActionTemplateOut,
  type JaduRuleActionOut,
  type JaduRuleOut,
} from "./export-model";

/* -------------------------------------------------------------------------- */
/* Rules, action templates, placeholders and submission fallbacks             */
/* -------------------------------------------------------------------------- */

export interface ActionEmitterContext {
  files: Record<string, string>;
  issues: ConversionIssue[];
  rawNameByKey: Map<string, string>;
  logicIdByKey: Map<string, number>;
  oldLogicIdToNew: Map<string, string>;
}

export function exportJaduActions(form: FormDefinition, context: ActionEmitterContext): void {
  const { files, issues, rawNameByKey, logicIdByKey, oldLogicIdToNew } = context;
  const usedActionTemplateIds = new Set<number>();
  const usedRuleActionIds = new Set<number>();
  interface RuleGroup {
    title: string;
    runtime: string;
    when?: string;
    actions: Array<{ action: FormAction; templateId: number; actionType: string }>;
  }
  const ruleGroups: RuleGroup[] = [];
  let lastGroupKey: string | undefined;

  const buildPlaceholder = (raw: unknown, index: number): unknown => {
    const record = asRecord(raw);
    if (!record) return null;
    const type = typeof record.type === "string" && record.type ? record.type : "static";
    const lowerType = type.toLowerCase();
    const field =
      typeof record.field === "string" || typeof record.field === "number" ? String(record.field) : String(index);
    const fieldKey = typeof record.field_key === "string" ? record.field_key : undefined;
    const rawValue = record.value;
    let inner: Record<string, unknown>;
    if (lowerType === "answer" || lowerType === "question") {
      const rawName =
        fieldKey !== undefined
          ? (rawNameByKey.get(fieldKey) ?? fieldKey)
          : typeof rawValue === "string"
            ? (rawNameByKey.get(rawValue) ?? rawValue)
            : "";
      inner = { type: "answer", value: rawName };
    } else if (lowerType === "logic") {
      let logicValue: unknown;
      if (fieldKey !== undefined && logicIdByKey.has(fieldKey)) logicValue = String(logicIdByKey.get(fieldKey));
      else if (typeof rawValue === "string" && oldLogicIdToNew.has(rawValue)) logicValue = oldLogicIdToNew.get(rawValue);
      else if (typeof rawValue === "string" || typeof rawValue === "number") logicValue = String(rawValue);
      else if (rawValue !== undefined) logicValue = rawValue;
      inner = { type: "logic", value: logicValue ?? "" };
    } else if (lowerType === "variable") {
      inner = { type: "formvariable" };
      if (typeof rawValue === "string") inner.guid = rawValue;
      else if (rawValue !== undefined) inner.value = rawValue;
    } else {
      inner = { type, value: rawValue ?? "" };
    }
    return { field, mapping: inner, contentType: "ActionTemplateMapping" };
  };

  const addAction = (action: FormAction, path: string): void => {
    const config = action.config ?? {};
    const type = String(action.type ?? "").toLowerCase();
    const configuredActionType = typeof config.actionType === "string" && config.actionType.trim() !== "" ? config.actionType : undefined;
    let actionType: string;
    let kind: "message" | "email" | "integration" | "custom";
    if (type === "message") {
      actionType = configuredActionType ?? COMPLETE_PAGE_ACTION;
      kind = "message";
    } else if (type === "email") {
      actionType = configuredActionType ?? EMAIL_ACTION;
      kind = "email";
    } else if (type === "integration") {
      actionType = configuredActionType ?? CREATE_CASE_ACTION_HASH;
      kind = "integration";
    } else if (type === "custom") {
      actionType = configuredActionType ?? "Jadu\\XFormsPro\\Form\\Rules\\Actions\\Custom\\CustomActionType";
      kind = "custom";
    } else {
      actionType = configuredActionType ?? `Jadu\\XFormsPro\\Form\\Rules\\Actions\\Custom\\${toFieldIdentifier(type || "custom", "custom")}ActionType`;
      kind = "custom";
      issues.push({
        severity: "warning",
        code: "jadu-export-action-type-approximated",
        message: `Action type "${action.type}" is not a native Jadu action kind and will be recovered as a custom action.`,
        path,
      });
    }

    const templateId = uniqueNumber(`${form.id}:action-template:${action.id ?? action.type}:${usedActionTemplateIds.size}`, usedActionTemplateIds, 2000, 900000);
    const title =
      action.title ??
      (kind === "message"
        ? "Submission message"
        : kind === "email"
          ? "Jadu email action"
          : kind === "integration"
            ? "Create case"
            : "Jadu action");

    const rawMappings = asRecord(config.mappings);
    const rawPlaceholders = asRecord(config.placeholders);
    const mappingEntries: Array<[string, string]> = [];
    const pushMapping = (field: string, value: unknown): void => {
      const text =
        typeof value === "string"
          ? value
          : typeof value === "number" || typeof value === "boolean"
            ? String(value)
            : value === null || value === undefined
              ? ""
              : JSON.stringify(value);
      mappingEntries.push([field, text]);
    };
    if (rawMappings) {
      for (const [field, value] of Object.entries(rawMappings)) pushMapping(field, value);
    } else if (kind === "message") {
      pushMapping("content", configString(config, ["message", "text", "content"]) ?? action.title ?? "");
    } else if (kind === "email") {
      const to = configString(config, ["to", "recipients", "emailRecipients"]);
      const from = configString(config, ["from", "replyTo"]);
      const subject = configString(config, ["subject"]);
      const content = configString(config, ["body", "message", "content", "text"]);
      if (to !== undefined) pushMapping("template-to", to);
      if (from !== undefined) pushMapping("template-from", from);
      if (subject !== undefined) pushMapping("template-subject", subject);
      if (content !== undefined) pushMapping("content", content);
    } else if (kind === "integration") {
      for (const [key, value] of Object.entries(config)) {
        if (["actionType", "ruleTitle", "runtime", "placeholders", "mappings"].includes(key)) continue;
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") pushMapping(key, value);
      }
      if (mappingEntries.length === 0) {
        const target = configString(config, ["caseType", "service", "url", "name", "title"]);
        if (target !== undefined) pushMapping("case-type", target);
      }
    } else {
      for (const [key, value] of Object.entries(config)) {
        if (["actionType", "ruleTitle", "runtime", "placeholders", "mappings", "rawType", "properties", "class", "className", "name"].includes(key)) continue;
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") pushMapping(key, value);
      }
      if (mappingEntries.length === 0) {
        const value = configString(config, ["url", "endpoint", "value", "properties", "class", "name"]);
        if (value !== undefined) pushMapping("content", value);
      }
    }

    const mappings: JaduActionMappingOut[] = mappingEntries.map(([destination, value]) => {
      const placeholderList = rawPlaceholders && Array.isArray(rawPlaceholders[destination]) ? (rawPlaceholders[destination] as unknown[]) : [];
      const contentPlaceholders = placeholderList.map((entry, index) => buildPlaceholder(entry, index)).filter((entry) => entry !== null);
      return {
        destination,
        source: { value, type: "formstaticmapping" },
        label: destination,
        ...(contentPlaceholders.length > 0 ? { contentPlaceholders } : {}),
      };
    });
    const template: JaduActionTemplateOut = { id: templateId, actionType, title, mappings };
    files[`actions/templates/${templateId}-${fileSlug(title, "action")}.json`] = jsonFile(template);

    const runtime = typeof config.runtime === "string" && config.runtime ? config.runtime : "on-submit";
    const ruleTitle = typeof config.ruleTitle === "string" && config.ruleTitle ? config.ruleTitle : "On Submit";
    const when = action.when;
    if (when) {
      const translated = translateSimpleCondition(when, path);
      if (!translated.expression) {
        issues.push({
          severity: "warning",
          code: "jadu-export-action-condition-unsupported",
          message: `Condition "${when}" on action "${action.title ?? action.id ?? action.type}" may not be understood by the Jadu converter and was exported verbatim.`,
          path,
        });
      }
    }
    const groupKey = `${runtime}\u0000${ruleTitle}\u0000${when ?? ""}`;
    if (lastGroupKey === groupKey && ruleGroups.length > 0) {
      ruleGroups[ruleGroups.length - 1]!.actions.push({ action, templateId, actionType });
    } else {
      ruleGroups.push({ title: ruleTitle, runtime, when, actions: [{ action, templateId, actionType }] });
      lastGroupKey = groupKey;
    }
  };

  const flowActions: Array<{ action: FormAction; path: string }> = [];
  for (const stage of form.flow?.stages ?? []) {
    for (const action of stage.actions ?? []) {
      flowActions.push({ action, path: `flow.stages.${stage.id}.actions.${action.id ?? action.type}` });
    }
  }
  const coveredMessages = new Set<string>();
  const coveredRecipients = new Set<string>();
  const coveredSenders = new Set<string>();
  for (const { action } of flowActions) {
    const config = action.config ?? {};
    const type = String(action.type ?? "").toLowerCase();
    if (type === "message") {
      const mappings = asRecord(config.mappings);
      const message = configString(config, ["message", "text", "content"]) ?? (typeof mappings?.content === "string" ? mappings.content : undefined) ?? action.title;
      if (message) coveredMessages.add(message);
    } else if (type === "email") {
      const mappings = asRecord(config.mappings);
      const to = configString(config, ["to", "recipients", "emailRecipients", "template-to"]) ?? (typeof mappings?.["template-to"] === "string" ? mappings["template-to"] : undefined);
      if (to) {
        for (const address of to.split(/[;,]/).map((entry) => entry.trim()).filter(Boolean)) coveredRecipients.add(address);
      }
      const from = configString(config, ["from", "replyTo", "template-from"]) ?? (typeof mappings?.["template-from"] === "string" ? mappings["template-from"] : undefined);
      if (from) coveredSenders.add(from);
    }
  }
  for (const { action, path } of flowActions) addAction(action, path);

  const submission = form.submission;
  if (submission?.message && !coveredMessages.has(submission.message)) {
    addAction({ type: "message", title: "Submission message", config: { message: submission.message } }, "submission.message");
  }
  if (submission?.emailRecipients?.length) {
    const missing = submission.emailRecipients.filter((address) => !coveredRecipients.has(address));
    const needsFrom = Boolean(submission.replyTo && !coveredSenders.has(submission.replyTo));
    if (missing.length > 0 || needsFrom) {
      const config: Record<string, unknown> = {};
      if (missing.length > 0) config.to = missing.join("; ");
      else if (submission.emailRecipients[0]) config.to = submission.emailRecipients[0];
      if (needsFrom && submission.replyTo) config.from = submission.replyTo;
      addAction({ type: "email", title: "Email to service", config }, "submission.emailRecipients");
    }
  }
  if (submission?.redirectUrl) {
    addAction(
      { type: "redirect", title: "Redirect", config: { mappings: { url: submission.redirectUrl } } },
      "submission.redirectUrl",
    );
  }
  if (submission?.api) {
    issues.push({
      severity: "warning",
      code: "jadu-export-submission-api-unsupported",
      message: "Submission API endpoint is not representable in Jadu and was dropped.",
      path: "submission.api",
    });
  }
  if (submission?.continueLabel && submission.continueLabel !== "Submit") {
    issues.push({
      severity: "warning",
      code: "jadu-export-continue-label-unsupported",
      message: `Submit button label "${submission.continueLabel}" is not representable in Jadu and will be recovered as "Submit".`,
      path: "submission.continueLabel",
    });
  }

  ruleGroups.forEach((group, ruleIndex) => {
    const ruleActions: JaduRuleActionOut[] = group.actions.map((entry, actionIndex) => ({
      id: uniqueNumber(`${form.id}:rule-action:${ruleIndex}:${actionIndex}:${entry.action.id ?? entry.action.type}`, usedRuleActionIds, 1000, 900000),
      actionType: entry.actionType,
      template: entry.templateId,
      inputs: [],
      actionNotifications: [],
    }));
    const rule: JaduRuleOut = {
      title: group.title,
      position: ruleIndex,
      runtime: group.runtime,
      actions: ruleActions,
      enabled: true,
      clauseGroups: [],
      clauseStructure: group.when ? [[{ clause: group.when }]] : [],
    };
    files[`actions/rules/${String(ruleIndex).padStart(4, "0")}-${fileSlug(group.title, "rule")}.json`] = jsonFile(rule);
  });
}
