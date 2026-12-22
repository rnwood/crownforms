import type {
  ConversionIssue,
  FormAction,
  FormDefinition,
  FormField,
  FormFlow,
  FormRoute,
  FormSection,
  FormStage,
} from "../../model/types";
import { toFieldIdentifier, uniqueFieldIdentifier } from "../../model/types";
import { translateSimpleCondition } from "../powerpages-condition";
import {
  asArray,
  asRecord,
  lookupQuestionKey,
  maybeNumber,
  parseJsonValue,
  questionName,
  textValue,
  toBoolean,
  type JaduBranch,
  type JaduPage,
  type JaduPageSection,
  type JaduQuestion,
  type JaduRegistry,
  type JaduStructureNode,
  type JaduTemplate,
} from "./model";
import { clauseTypeName, combineConditions, comparisonExpression, translateClause } from "./clauses";
import { convertQuestion } from "./questions";
import { actionKind, actionTypeName, placeholderSummary, type JaduSubmissionExtract } from "./actions";

/* -------------------------------------------------------------------------- */
/* Page, section and flow construction                                        */
/* -------------------------------------------------------------------------- */
export interface JaduSectionRuntime {
  raw: JaduPageSection;
  name: string;
  title: string;
  questions: JaduQuestion[];
  questionByName: Map<string, JaduQuestion>;
}

export function structureNodes(structure: unknown): JaduStructureNode[] {
  const parsed = typeof structure === "string" ? parseJsonValue(structure) : structure;
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((node): node is JaduStructureNode => Boolean(node) && typeof node === "object");
}

export function repeatableMeta(section: JaduPageSection): { minItems?: number; maxItems?: number; addLabel?: string } {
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

export function sectionVisibility(section: JaduPageSection, pageId: string, context: { sectionByQuestions?: unknown }, registry: JaduRegistry, issues: ConversionIssue[], path: string): string | undefined {
  void context;
  const operator = textValue(section.triggerOperator);
  const triggerName = textValue(section.triggerQuestionName);
  if (!triggerName && !operator) {
    if (section.clauseType && section.data !== null && section.data !== undefined && section.data !== "") {
      const clauseExpression = translateClause(section.clauseType, section.data, registry);
      if (clauseExpression) return toBoolean(section.hideInitially) ? clauseExpression : `not (${clauseExpression})`;
      // Channel, user or page-visit clauses: runtime concepts (submission channel, user identity, visit state) are not available in the common format.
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

export function convertPageSections(
  template: JaduTemplate,
  page: JaduPage,
  registry: JaduRegistry,
  issues: ConversionIssue[],
  templatePath: string,
): { fields: FormField[]; sectionCount: number; sectionExtensions: Record<string, unknown>[] } {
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

  const convertOne = (question: JaduQuestion, runtime: JaduSectionRuntime, qPath: string): FormField | undefined => {
    const key = registry.byQuestion.get(question);
    if (!key) return undefined;
    return convertQuestion(question, key, registry, { pageId, sectionName: runtime.name }, issues, qPath);
  };

  const renderSection = (runtime: JaduSectionRuntime, overrideNodes: JaduStructureNode[] | undefined, isRoot: boolean): FormField[] => {
    if (visitedSections.has(runtime)) return [];
    visitedSections.add(runtime);
    const usedQuestions = new Set<JaduQuestion>();
    const fields: FormField[] = [];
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
      const key = uniqueFieldIdentifier(runtime.name || "repeat", registry.usedKeys, "repeat");
      const repeater: FormField = {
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
    const groupKey = uniqueFieldIdentifier(runtime.name || "section", registry.usedKeys, "section");
    const group: FormField = {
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
  const resultFields: FormField[] = [];
  if (root) resultFields.push(...renderSection(root, undefined, true));
  // Defensive: include any unreferenced sections with questions at the end of the page.
  for (const runtime of runtimes) {
    if (visitedSections.has(runtime) || runtime.questions.length === 0) continue;
    resultFields.push(...renderSection(runtime, undefined, false));
  }
  return { fields: resultFields, sectionCount: runtimes.length, sectionExtensions };
}
export function branchCondition(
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

export function buildJaduFlow(
  form: FormDefinition,
  sections: FormSection[],
  orderedPages: JaduPage[],
  pageSectionIds: Map<string, string>,
  branching: JaduBranch[],
  actionEntries: JaduSubmissionExtract["ruleActions"],
  registry: JaduRegistry,
  issues: ConversionIssue[],
): FormFlow {
  const stages: FormStage[] = [];
  const pagesWithSections: Array<{ page: JaduPage; section: FormSection }> = [];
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
    const routes: FormRoute[] = [];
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

  const flowActions: FormAction[] = [];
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
    const action: FormAction = {
      id: `jadu-action-${template.id ?? index + 1}${rule.title ? `-${toFieldIdentifier(rule.title)}` : ""}`,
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
