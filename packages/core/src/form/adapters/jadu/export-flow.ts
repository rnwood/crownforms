import type {
  ConversionIssue,
  FormDefinition,
  FormField,
  FormSection,
} from "../../model/types";
import { toFieldIdentifier } from "../../model/types";
import { translateSimpleCondition } from "../powerpages-condition";
import {
  type BuiltLevel,
  type JaduBranchOut,
  type JaduPageSectionOut,
  type JaduQuestionOut,
  type JaduSettingOut,
} from "./export-model";
import { triggerFromCondition, type LogicSpec } from "./export-formula";

/* -------------------------------------------------------------------------- */
/* Form sections, page templates and branching                                */
/* -------------------------------------------------------------------------- */

export interface PageSectionBuilderContext {
  issues: ConversionIssue[];
  rawNameByKey: Map<string, string>;
  usedQuestionNames: Set<string>;
  logicSpecByKey: Map<string, LogicSpec>;
  buildQuestion: (field: FormField, rawName: string, path: string) => JaduQuestionOut;
}

export function createPageSectionBuilder(
  context: PageSectionBuilderContext,
): (section: FormSection) => JaduPageSectionOut[] {
  const { issues, rawNameByKey, usedQuestionNames, logicSpecByKey, buildQuestion } = context;
  const usedSectionNames = new Set<string>(["main"]);
  const nextNestedSectionName = (preferred: string, fallback: string): string => {
    const base = toFieldIdentifier(preferred, fallback);
    const stem = base === "main" ? "main_section" : base;
    let candidate = stem;
    let suffix = 2;
    while (usedSectionNames.has(candidate) || usedQuestionNames.has(candidate)) {
      candidate = `${stem}_${suffix}`;
      suffix += 1;
    }
    usedSectionNames.add(candidate);
    return candidate;
  };

  const makePageSection = (name: string, title: string, level: BuiltLevel): JaduPageSectionOut => ({
    showTitle: null,
    clause: null,
    clauseType: null,
    data: null,
    hideInitially: null,
    triggerQuestionName: null,
    triggerQuestionSecondaryField: null,
    triggerQuestionSection: null,
    triggerOperator: null,
    triggerAnswerValue: "",
    isRepeatableQuestion: null,
    repeatableQuestionSettings: [],
    name,
    title,
    questions: level.questions,
    structure: JSON.stringify(level.nodes),
    discr: "section",
  });

  const applySectionTrigger = (section: JaduPageSectionOut, visibleWhen: string | undefined, path: string): void => {
    if (!visibleWhen) return;
    const { trigger, error } = triggerFromCondition(visibleWhen, rawNameByKey);
    if (!trigger) {
      issues.push({
        severity: "warning",
        code: "jadu-export-visibility-unsupported",
        message: `Visibility expression on "${path}" could not be mapped to a Jadu section trigger: ${error ?? "unsupported expression"}.`,
        path,
      });
      return;
    }
    section.triggerQuestionName = trigger.questionName;
    section.triggerOperator = trigger.operator;
    section.triggerAnswerValue = trigger.answerValue;
    section.hideInitially = trigger.hideInitially;
  };

  const repeatableSettingsFor = (field: FormField): JaduSettingOut[] => {
    const settings: JaduSettingOut[] = [];
    if (field.minItems !== undefined) settings.push({ name: "required-count", value: String(field.minItems) });
    if (field.maxItems !== undefined) settings.push({ name: "max-answer-count", value: String(field.maxItems) });
    if (field.addLabel) settings.push({ name: "button_label", value: field.addLabel });
    return settings;
  };

  const buildPageSectionsFor = (section: FormSection): JaduPageSectionOut[] => {
    const nestedSections: JaduPageSectionOut[] = [];

    const buildNested = (field: FormField, isRepeater: boolean, path: string): JaduPageSectionOut => {
      const name = nextNestedSectionName(field.key, isRepeater ? "repeat" : "section");
      const level: BuiltLevel = { questions: [], nodes: [] };
      for (const child of field.children ?? []) {
        addFieldToLevel(child, level, `${path}.${child.key}`);
      }
      const nested = makePageSection(name, field.label ?? "", level);
      if (isRepeater) {
        nested.isRepeatableQuestion = true;
        nested.repeatableQuestionSettings = repeatableSettingsFor(field);
      }
      if (field.visibleWhen) applySectionTrigger(nested, field.visibleWhen, path);
      if (field.requiredWhen) {
        issues.push({
          severity: "warning",
          code: "jadu-export-required-when-unsupported",
          message: `Conditional required expression on "${field.key}" is not representable in Jadu and was dropped.`,
          path,
        });
      }
      if (field.readOnlyWhen) {
        issues.push({
          severity: "warning",
          code: "jadu-export-readonly-when-unsupported",
          message: `Conditional read-only expression on "${field.key}" is not representable in Jadu and was dropped.`,
          path,
        });
      }
      nestedSections.push(nested);
      return nested;
    };

    function addFieldToLevel(field: FormField, level: BuiltLevel, path: string): void {
      if (field.type === "calculated" && logicSpecByKey.has(field.key)) {
        return;
      }
      if (field.type === "divider" || field.type === "button") {
        issues.push({
          severity: "warning",
          code: "jadu-export-field-omitted",
          message: `Field "${field.key}" of type "${field.type}" has no Jadu component and was omitted.`,
          path,
        });
        return;
      }
      if (field.requiredWhen) {
        issues.push({
          severity: "warning",
          code: "jadu-export-required-when-unsupported",
          message: `Conditional required expression on "${field.key}" is not representable in Jadu and was dropped.`,
          path,
        });
      }
      if (field.readOnlyWhen) {
        issues.push({
          severity: "warning",
          code: "jadu-export-readonly-when-unsupported",
          message: `Conditional read-only expression on "${field.key}" is not representable in Jadu and was dropped.`,
          path,
        });
      }
      if (field.type === "group" || field.type === "repeater") {
        const nested = buildNested(field, field.type === "repeater", path);
        level.nodes.push({ type: "section", name: nested.name });
        return;
      }
      const rawName = rawNameByKey.get(field.key) ?? toFieldIdentifier(field.key, "question");
      const question = buildQuestion(field, rawName, path);
      if (field.visibleWhen) {
        const { trigger, error } = triggerFromCondition(field.visibleWhen, rawNameByKey);
        if (trigger) {
          const wrapperName = nextNestedSectionName(`${field.key}_conditional`, "conditional");
          const wrapperLevel: BuiltLevel = { questions: [question], nodes: [{ type: "question", name: rawName }] };
          const wrapper = makePageSection(wrapperName, "", wrapperLevel);
          wrapper.triggerQuestionName = trigger.questionName;
          wrapper.triggerOperator = trigger.operator;
          wrapper.triggerAnswerValue = trigger.answerValue;
          wrapper.hideInitially = trigger.hideInitially;
          nestedSections.push(wrapper);
          level.nodes.push({ type: "section", name: wrapperName });
          return;
        }
        issues.push({
          severity: "warning",
          code: "jadu-export-visibility-unsupported",
          message: `Visibility expression on "${field.key}" could not be mapped to a Jadu section trigger: ${error ?? "unsupported expression"}.`,
          path,
        });
      }
      level.questions.push(question);
      level.nodes.push({ type: "question", name: rawName });
    }

    const rootLevel: BuiltLevel = { questions: [], nodes: [] };
    for (const field of section.fields) {
      addFieldToLevel(field, rootLevel, `sections.${section.id}.${field.key}`);
    }
    const rootSection = makePageSection("main", "main", rootLevel);
    applySectionTrigger(rootSection, section.visibleWhen, `sections.${section.id}`);
    if (section.validation) {
      issues.push({
        severity: "warning",
        code: "jadu-export-section-validation-unsupported",
        message: `Section validation on "${section.title || section.id}" is not representable in Jadu and was dropped.`,
        path: `sections.${section.id}`,
      });
    }
    return [rootSection, ...nestedSections];
  };

  return buildPageSectionsFor;
}

export function buildJaduBranches(
  form: FormDefinition,
  pageIdBySectionId: Map<string, string>,
  issues: ConversionIssue[],
): JaduBranchOut[] {
  const branches: JaduBranchOut[] = [];
  const stageById = new Map((form.flow?.stages ?? []).map((stage) => [stage.id, stage]));
  const warnedStages = new Set<string>();
  const resolveStageTarget = (stageId: string): string | null | undefined => {
    if (stageId === "confirmation") return "Confirmation";
    const stage = stageById.get(stageId);
    if (!stage) return undefined;
    if (stage.type === "confirmation") return "Confirmation";
    if (stage.type === "form") {
      const section = stage.sectionId ? form.sections.find((candidate) => candidate.id === stage.sectionId) : undefined;
      if (section) return pageIdBySectionId.get(section.id);
      return undefined;
    }
    return undefined;
  };
  const warnStageUnsupported = (stageId: string, stageType: string, title: string): void => {
    const key = `${stageId}`;
    if (warnedStages.has(key)) return;
    warnedStages.add(key);
    issues.push({
      severity: "warning",
      code: "jadu-export-flow-stage-unsupported",
      message: `Flow stage "${title}" (type "${stageType}") has no Jadu page equivalent; its branching/actions were exported on a best-effort basis.`,
      path: `flow.stages.${stageId}`,
    });
  };

  const flow = form.flow;
  if (flow) {
    for (const stage of flow.stages) {
      if (stage.type === "confirmation") continue;
      if (stage.type !== "form") {
        warnStageUnsupported(stage.id, stage.type, stage.title);
        if (stage.condition) {
          issues.push({
            severity: "warning",
            code: "jadu-export-flow-condition-unsupported",
            message: `Condition on flow stage "${stage.title}" is not representable in Jadu branching and was dropped.`,
            path: `flow.stages.${stage.id}`,
          });
        }
        continue;
      }
      const section = stage.sectionId ? form.sections.find((candidate) => candidate.id === stage.sectionId) : undefined;
      const pageId = section ? pageIdBySectionId.get(section.id) : undefined;
      if (!section || !pageId) {
        issues.push({
          severity: "warning",
          code: "jadu-export-flow-stage-unsupported",
          message: `Form flow stage "${stage.title}" does not reference an exported section and has no Jadu page.`,
          path: `flow.stages.${stage.id}`,
        });
        continue;
      }
      const defaultRoute = stage.routes?.find((route) => !route.when);
      const defaultNextId = stage.next !== undefined && stage.next !== null ? stage.next : (defaultRoute?.next ?? null);
      let defaultTarget: string | null | undefined;
      if (defaultNextId === null) {
        defaultTarget = null;
      } else {
        defaultTarget = resolveStageTarget(defaultNextId);
        if (defaultTarget === undefined) {
          issues.push({
            severity: "warning",
            code: "jadu-export-flow-target-unsupported",
            message: `Flow stage "${stage.title}" continues to "${defaultNextId}", which has no Jadu page target.`,
            path: `flow.stages.${stage.id}`,
          });
        }
      }
      if (defaultTarget !== undefined) {
        branches.push({
          pageID: pageId,
          clause: null,
          clauseType: null,
          data: null,
          ruleNumber: 1,
          conditionNumber: 1,
          goToPageID: defaultTarget,
        });
      }
      let ruleNumber = 1;
      for (const route of stage.routes ?? []) {
        if (!route.when) continue;
        ruleNumber += 1;
        const target = resolveStageTarget(route.next);
        if (target === undefined) {
          issues.push({
            severity: "warning",
            code: "jadu-export-flow-target-unsupported",
            message: `Route on flow stage "${stage.title}" targets "${route.next}", which has no Jadu page target.`,
            path: `flow.stages.${stage.id}`,
          });
          continue;
        }
        const translated = translateSimpleCondition(route.when, `flow.stages.${stage.id}`);
        if (!translated.expression) {
          issues.push({
            severity: "warning",
            code: "jadu-export-route-condition-unsupported",
            message: `Route condition "${route.when}" on stage "${stage.title}" may not be understood by the Jadu converter and was exported verbatim.`,
            path: `flow.stages.${stage.id}`,
          });
        }
        branches.push({
          pageID: pageId,
          clause: route.when,
          clauseType: null,
          data: null,
          ruleNumber,
          conditionNumber: 1,
          goToPageID: target,
        });
      }
    }
    if (flow.start) {
      const startTarget = resolveStageTarget(flow.start);
      if (startTarget !== undefined) {
        branches.push({
          pageID: "Start",
          clause: null,
          clauseType: null,
          data: null,
          ruleNumber: 1,
          conditionNumber: 1,
          goToPageID: startTarget,
        });
      } else {
        issues.push({
          severity: "warning",
          code: "jadu-export-start-unsupported",
          message: `Flow start stage "${flow.start}" does not map to a Jadu page; the first page will be used as the start.`,
          path: "flow.start",
        });
      }
    }
  }

  return branches;
}
