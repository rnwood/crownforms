import type {
  ConversionIssue,
  ConversionResult,
  FormAction,
  FormDefinition,
  FormFlow,
  FormRoute,
  FormSection,
  FormStage,
} from "../../model/types";
import { FORM_FORMAT, FORM_VERSION, toFieldIdentifier, uniqueFieldIdentifier } from "../../model/types";
import { translateSimpleCondition } from "../powerpages-condition";
import { buildFieldsFromMetadata, metadataRowsFor } from "./fields";
import {
  asString,
  folderOf,
  isAttributeMetadataRow,
  isRecord,
  localised,
  metadataRowsFromNested,
  metadataTypeNumber,
  normalisePath,
  normalisePowerPagesRecord,
  parseYamlContent,
  stepTypeNumber,
  type AdvancedFormDefinition,
  type AdvancedStepDefinition,
  type AdvancedStepEntry,
  type BasicFormDefinition,
  type PowerPagesFileMap,
  type PowerPagesRecord,
  type PowerPagesSchema,
} from "./model";
import { buildAdvancedFormScripts, buildBasicFormScripts } from "./script";

function submitLabel(form: BasicFormDefinition | undefined): string {
  return localised(form?.adx_submitbuttontext) ?? "Submit";
}

export function collectMetadataFiles(
  files: PowerPagesFileMap,
  kind: "basicformmetadata" | "advancedformmetadata",
  issues: ConversionIssue[],
): Array<{ path: string; rows: PowerPagesRecord[] }> {
  const result: Array<{ path: string; rows: PowerPagesRecord[] }> = [];
  const recordKind = kind === "basicformmetadata" ? "basicmetadata" : "advancedmetadata";
  for (const [rawPath, content] of Object.entries(files)) {
    const path = normalisePath(rawPath);
    if (!path.toLowerCase().endsWith(`.${kind}.yml`) && !path.toLowerCase().endsWith(`.${kind}.yaml`)) continue;
    const parsed = parseYamlContent<unknown>(content, path, issues, []);
    const rawRows = Array.isArray(parsed) ? parsed.filter(isRecord) : isRecord(parsed) ? [parsed] : [];
    result.push({ path, rows: rawRows.map((row) => normalisePowerPagesRecord(row, recordKind)) });
  }
  return result;
}

function addSuccessActions(
  form: BasicFormDefinition,
  actions: FormAction[],
  submission: NonNullable<FormDefinition["submission"]>,
): void {
  const message = localised(form.adx_successmessage);
  if (message) {
    submission.message = message;
    actions.push({ id: "powerpages-success-message", type: "message", title: "Show success message", config: { message } });
  }
  const redirectUrl = asString(form.adx_redirecturl);
  const redirectWebpage = asString(form.adx_redirectwebpage);
  if (redirectUrl || redirectWebpage) {
    const config = { url: redirectUrl, webpageId: redirectWebpage, appendEntityId: form.adx_redirecturlappendentityidquerystring };
    if (redirectUrl) submission.redirectUrl = redirectUrl;
    actions.push({ id: "powerpages-success-redirect", type: "redirect", title: "Redirect after submission", config });
  }
}

function baseMetadataExtensions(
  files: PowerPagesFileMap,
  sourcePath: string,
  targetEntity: string | undefined,
  formName: string | undefined,
  extra: PowerPagesRecord,
): Record<string, unknown> {
  return {
    powerPages: {
      sourcePath,
      targetEntity,
      formName,
      packageFiles: Object.keys(files).map(normalisePath).sort(),
      ...extra,
    },
  };
}

export function convertBasicForm(
  form: BasicFormDefinition,
  rows: PowerPagesRecord[],
  schema: PowerPagesSchema | undefined,
  files: PowerPagesFileMap,
  sourcePath: string,
  issues: ConversionIssue[],
  options: { sourceUrl?: string; retrievedAt?: string },
): ConversionResult<FormDefinition> {
  const name = asString(form.adx_name) ?? "Power Pages form";
  const id = asString(form.adx_entityformid) ?? toFieldIdentifier(name, "powerpages_form");
  const targetEntity = asString(form.adx_entityname);
  const formName = asString(form.adx_formname);
  const fields = buildFieldsFromMetadata(rows, targetEntity, schema, issues, sourcePath);
  const sectionId = "form";
  const section: FormSection = {
    id: sectionId,
    title: name,
    fields,
    extensions: {
      powerPages: {
        kind: "basicform",
        entityFormId: id,
        targetEntity,
        formName,
        metadata: rows.filter((row) => !isAttributeMetadataRow(row)),
      },
    },
  };
  const instructions = localised(form.adx_instructions);
  if (instructions) section.description = instructions;

  const actions: FormAction[] = [];
  const submission: NonNullable<FormDefinition["submission"]> = {
    continueLabel: submitLabel(form),
  };
  addSuccessActions(form, actions, submission);
  if (!submission.message) submission.message = `Thank you for submitting ${name}.`;
  const flowStages: FormStage[] = [
    {
      id: "form",
      title: name,
      type: "form",
      sectionId,
      next: "confirmation",
      layout: { x: 80, y: 120 },
      extensions: {
        powerPages: {
          entityFormId: id,
          targetEntity,
          formName,
          mode: form.adx_mode,
          captchaRequired: form.adx_captcharequired,
          showOwnerFields: form.adx_showownerfields,
          showUnsupportedFields: form.adx_showunsupportedfields,
        },
      },
    },
    {
      id: "confirmation",
      title: "Confirmation",
      type: "confirmation",
      next: null,
      actions,
      layout: { x: 360, y: 120 },
    },
  ];
  const flow: FormFlow = {
    id: `${id}-flow`,
    name: `${name} flow`,
    start: "form",
    stages: flowStages,
    metadata: { sourceVendor: "powerpages", kind: "basicform" },
  };
  const scriptCollection = buildBasicFormScripts({
    form,
    files,
    sourcePath,
    stageId: "form",
    sectionId,
    sectionIds: sectionsOf([section]),
  });
  issues.push(...scriptCollection.issues);
  const formDefinition: FormDefinition = {
    format: FORM_FORMAT,
    version: FORM_VERSION,
    id,
    name,
    title: name,
    sections: [section],
    submission,
    flow,
    metadata: {
      source: {
        vendor: "powerpages",
        formId: id,
        formName: name,
        sourceUrl: options.sourceUrl,
        retrievedAt: options.retrievedAt,
      },
      ...(scriptCollection.plans.length ? { scripts: scriptCollection.plans } : {}),
      extensions: baseMetadataExtensions(files, sourcePath, targetEntity, formName, {
        kind: "basicform",
        entityFormId: id,
        mode: form.adx_mode,
        onSuccess: form.adx_onsuccess,
        captchaRequired: form.adx_captcharequired,
        sectionMetadata: rows.filter((row) => [100000001, 100000002].includes(metadataTypeNumber(row.adx_type) ?? -1)),
        nonFieldMetadata: rows.filter((row) => ![100000000, 100000001, 100000002].includes(metadataTypeNumber(row.adx_type) ?? -1)),
        ...(scriptCollection.rawScripts.length ? { rawScripts: scriptCollection.rawScripts } : {}),
      }),
      ...(issues.length ? { conversion: issues } : {}),
    },
  };
  return { form: formDefinition, sourceFormat: "powerpages", issues };
}

function sectionsOf(sections: FormSection[]): string[] {
  return sections.map((section) => section.id);
}

function stepTypeName(type: number | undefined): string {
  switch (type) {
    case 100000000:
      return "condition";
    case 100000001:
      return "load_form";
    case 100000002:
      return "load_tab";
    case 100000003:
      return "redirect";
    case 100000004:
      return "load_user_control";
    default:
      return "unknown";
  }
}

export function convertAdvancedForm(
  form: AdvancedFormDefinition,
  stepEntries: AdvancedStepEntry[],
  metadata: Array<{ path: string; rows: PowerPagesRecord[] }>,
  schema: PowerPagesSchema | undefined,
  files: PowerPagesFileMap,
  sourcePath: string,
  issues: ConversionIssue[],
  options: { sourceUrl?: string; retrievedAt?: string },
): ConversionResult<FormDefinition> {
  const name = asString(form.adx_name) ?? "Power Pages multistep form";
  const formId = asString(form.adx_webformid) ?? toFieldIdentifier(name, "powerpages_multistep");
  const formFolder = folderOf(sourcePath);
  const formEntries = stepEntries.filter((entry) => {
    const ref = asString(entry.step.adx_webform);
    if (ref) return ref === formId;
    // Enhanced data model exports can nest steps under the form folder without
    // repeating the parent id; infer the parent from the folder layout.
    return formFolder !== "" && folderOf(entry.path).startsWith(formFolder);
  });
  const formSteps = formEntries.map((entry) => entry.step);
  const entryByStep = new Map(formEntries.map((entry) => [entry.step, entry]));
  if (formSteps.length === 0) {
    issues.push({ severity: "warning", code: "powerpages-steps-missing", message: `No steps were found for multistep form ${formId}.`, path: sourcePath });
  }
  const allMetadata = metadata.flatMap((entry) => entry.rows);
  const metadataForStep = (entry: AdvancedStepEntry, rawId: string): PowerPagesRecord[] => {
    const collected = [...entry.metadata, ...metadataRowsFor(allMetadata, "adx_webformstep", rawId)];
    if (entry.path.toLowerCase().endsWith(".advancedformstep.yml")) {
      // Modern metadata files sometimes omit the parent lookup; associate
      // unowned rows in the same step folder with that step.
      for (const file of metadata) {
        if (folderOf(file.path) !== folderOf(entry.path) && folderOf(file.path) !== folderOf(sourcePath)) continue;
        for (const row of file.rows) {
          if (!asString(row.adx_webformstep) && !collected.includes(row)) collected.push(row);
        }
      }
    }
    return collected;
  };
  const usedStageIds = new Set<string>();
  const usedSectionIds = new Set<string>();
  const rawStepToStage = new Map<string, string>();
  const idByRawStep = new Map<string, string>();
  const sections: FormSection[] = [];
  const stageDrafts: Array<{ step: AdvancedStepDefinition; stageId: string; sectionId?: string; stage: FormStage }> = [];

  const resolveNext = (rawNext: string | undefined, sourceName: string): string | null => {
    if (!rawNext) return null;
    const target = idByRawStep.get(rawNext);
    if (!target) {
      issues.push({
        severity: "warning",
        code: "powerpages-next-step-missing",
        message: `Step "${sourceName}" references missing next step ${rawNext}.`,
        path: sourcePath,
      });
      return null;
    }
    return target;
  };

  // Pass 1: assign stable stage ids, sections and fields.
  for (const step of formSteps) {
    const rawName = asString(step.adx_name) ?? asString(step.adx_webformstepid) ?? "Step";
    const rawId = asString(step.adx_webformstepid) ?? rawName;
    let stageId = uniqueFieldIdentifier(rawName, usedStageIds, "stage");
    stageId = `stage-${stageId}`;
    if (idByRawStep.has(rawId)) {
      issues.push({ severity: "warning", code: "powerpages-duplicate-step-id", message: `Duplicate step id ${rawId} for "${rawName}".`, path: sourcePath });
      continue;
    }
    idByRawStep.set(rawId, stageId);
    rawStepToStage.set(stageId, rawId);
    const typeNumber = stepTypeNumber(step.adx_type);
    const typeName = stepTypeName(typeNumber);
    const title = asString(step.adx_name) ?? "Step";
    const entry = entryByStep.get(step);
    let sectionId: string | undefined;
    let stage: FormStage;
    const stepMeta = entry ? metadataForStep(entry, rawId) : metadataRowsFor(allMetadata, "adx_webformstep", rawId);
    const stepPath = entry ? folderOf(entry.path) : folderOf(sourcePath);
    if (typeNumber === 100000001 || typeNumber === 100000002 || typeNumber === undefined) {
      // Load Form / Load Tab (both display a Dataverse form; older exports omit adx_type).
      const targetEntity = asString(step.adx_targetentitylogicalname);
      const fields = buildFieldsFromMetadata(stepMeta, targetEntity, schema, issues, `${stepPath}/step:${title}`);
      let base = toFieldIdentifier(`step_${rawName}`, "step");
      let candidate = base;
      let suffix = 2;
      while (usedSectionIds.has(candidate)) {
        candidate = `${base}_${suffix}`;
        suffix += 1;
      }
      usedSectionIds.add(candidate);
      base = candidate;
      sectionId = base;
      const section: FormSection = {
        id: sectionId,
        title,
        fields,
        extensions: {
          powerPages: {
            kind: "advanced_step",
            stepId: rawId,
            stepType: typeName,
            targetEntity,
            formName: asString(step.adx_formname),
            tabName: asString(step.adx_tabname),
            metadata: stepMeta.filter((row) => !isAttributeMetadataRow(row)),
          },
        },
      };
      const instructions = localised(step.adx_instructions);
      if (instructions) section.description = instructions;
      sections.push(section);
      const actions: FormAction[] = [];
      const successMessage = localised(step.adx_successmessage);
      if (successMessage) {
        actions.push({ id: `powerpages-step-message-${rawId}`, type: "message", title: `${title} success message`, config: { message: successMessage } });
      }
      const redirectUrl = asString(step.adx_redirecturl);
      const redirectWebpage = asString(step.adx_redirectwebpage);
      if (redirectUrl || redirectWebpage) {
        actions.push({ id: `powerpages-step-redirect-${rawId}`, type: "redirect", title: `${title} redirect`, config: { url: redirectUrl, webpageId: redirectWebpage } });
      }
      stage = {
        id: stageId,
        title,
        type: "form",
        sectionId,
        next: null,
        ...(actions.length ? { actions } : {}),
        config: {
          source: "powerpages",
          stepId: rawId,
          stepType: typeNumber === undefined ? "form" : typeName,
          formName: asString(step.adx_formname),
          targetEntity,
          entitySourceStep: asString(step.adx_entitysourcestep),
          mode: step.adx_mode,
          tabName: asString(step.adx_tabname),
          movePreviousPermitted: step.adx_movepreviouspermitted,
          instructions: instructions ?? undefined,
        },
      };
    } else if (typeNumber === 100000000) {
      const rawCondition = asString(step.adx_condition) ?? "";
      const translated = translateSimpleCondition(rawCondition, `${stepPath}/${title}.adx_condition`);
      issues.push(...translated.issues);
      const expression = translated.expression;
      if (!expression && rawCondition) {
        issues.push({
          severity: "warning",
          code: "powerpages-condition-untranslated",
          message: `Condition step "${title}" uses syntax outside the supported subset; the true branch is disabled and the raw condition is preserved.`,
          path: `${stepPath}/${title}`,
        });
      }
      stage = {
        id: stageId,
        title,
        type: "condition",
        condition: expression ?? "false",
        routes: [],
        next: null,
        layout: { x: 80, y: 120 },
        extensions: {
          powerPages: {
            stepId: rawId,
            stepType: "condition",
            rawCondition,
            rawNextStep: step.adx_nextstep,
            rawDefaultNextStep: step.adx_conditiondefaultnextstep,
            entitySourceStep: step.adx_entitysourcestep,
            mode: step.adx_mode,
            targetEntity: asString(step.adx_targetentitylogicalname),
          },
        },
      };
      stageDrafts.push({ step, stageId, stage });
      continue;
    } else if (typeNumber === 100000003) {
      const redirectUrl = asString(step.adx_redirecturl);
      const redirectWebpage = asString(step.adx_redirectwebpage);
      stage = {
        id: stageId,
        title,
        type: "redirect",
        next: null,
        actions: [
          {
            id: `powerpages-redirect-${rawId}`,
            type: "redirect",
            title: `Redirect: ${title}`,
            config: {
              url: redirectUrl,
              webpageId: redirectWebpage,
              appendEntityIdQueryString: step.adx_redirecturlappendentityidquerystring,
              customQueryString: step.adx_redirecturlcustomquerystring,
              queryStringAttribute: step.adx_redirecturlquerystringattribute,
              queryStringParameterName: step.adx_redirecturlquerystringattributeparamname,
              queryStringName: step.adx_redirecturlquerystringname,
            },
          },
        ],
        layout: { x: 80, y: 120 },
        extensions: { powerPages: { stepId: rawId, stepType: "redirect" } },
      };
    } else {
      issues.push({
        severity: "warning",
        code: "powerpages-step-type-unsupported",
        message: `Multistep form step "${title}" has an unsupported or retired type (${String(step.adx_type)}); it is preserved as an action stage.`,
        path: `${stepPath}/${title}`,
      });
      stage = {
        id: stageId,
        title,
        type: "action",
        next: null,
        layout: { x: 80, y: 120 },
        extensions: { powerPages: { stepId: rawId, stepType: typeName, raw: step } },
      };
    }
    stageDrafts.push({ step, stageId, sectionId, stage });
  }

  // Pass 2: wire routes after all stage ids are known.
  const stages: FormStage[] = [];
  for (const [index, draft] of stageDrafts.entries()) {
    const step = draft.step;
    const stage = draft.stage;
    stage.layout = { x: 80 + index * 300, y: 120 };
    stage.next = resolveNext(asString(step.adx_nextstep), stage.title);
    if (stage.type === "condition") {
      const trueTarget = resolveNext(asString(step.adx_nextstep), stage.title);
      const falseTarget = resolveNext(asString(step.adx_conditiondefaultnextstep), stage.title);
      const routes: FormRoute[] = [];
      const rawCondition = asString(step.adx_condition) ?? "";
      if (trueTarget) {
        routes.push({
          id: `true-${draft.stageId}`,
          when: stage.condition ?? "false",
          next: trueTarget,
          label: rawCondition ? `Yes: ${rawCondition}` : "Yes",
        });
      }
      if (falseTarget) {
        routes.push({ id: `false-${draft.stageId}`, next: falseTarget, label: "No" });
      }
      stage.routes = routes;
      stage.next = null;
    } else if (stage.type === "redirect" || stage.type === "action") {
      stage.next = resolveNext(asString(step.adx_nextstep), stage.title);
    } else {
      // A Load Form/Load Tab step with no Next Step ends the form and hands over to confirmation.
      stage.next = resolveNext(asString(step.adx_nextstep), stage.title) ?? "confirmation";
    }
    stages.push(stage);
  }

  const startRaw = asString(form.adx_startstep);
  const startStage = startRaw ? idByRawStep.get(startRaw) : stageDrafts[0]?.stageId;
  if (startRaw && !startStage) {
    issues.push({ severity: "warning", code: "powerpages-start-step-missing", message: `Multistep form start step ${startRaw} is not present in the package.`, path: sourcePath });
  }
  const start = startStage ?? stageDrafts[0]?.stageId ?? "confirmation";
  const successMessages = formSteps.map((step) => localised(step.adx_successmessage)).filter((value): value is string => Boolean(value));
  stages.push({
    id: "confirmation",
    title: "Confirmation",
    type: "confirmation",
    next: null,
    layout: { x: 80 + stageDrafts.length * 300, y: 120 },
  });
  const flow: FormFlow = {
    id: `${formId}-flow`,
    name: `${name} flow`,
    start,
    stages,
    metadata: {
      sourceVendor: "powerpages",
      kind: "advancedform",
      startStep: startRaw,
      progressIndicator: {
        enabled: form.adx_progressindicatorenabled,
        type: form.adx_progressindicatortype,
        position: form.adx_progressindicatorposition,
      },
    },
  };
  const scriptCollection = buildAdvancedFormScripts({
    form,
    files,
    sourcePath,
    sectionIds: sectionsOf(sections),
    steps: stageDrafts.map((draft) => ({
      step: draft.step,
      path: entryByStep.get(draft.step)?.path ?? sourcePath,
      stageId: draft.stageId,
      stageName: draft.stage.title,
    })),
  });
  issues.push(...scriptCollection.issues);
  const firstMessage = successMessages[0] ?? `Thank you for submitting ${name}.`;
  const formDefinition: FormDefinition = {
    format: FORM_FORMAT,
    version: FORM_VERSION,
    id: formId,
    name,
    title: name,
    sections,
    submission: {
      message: firstMessage,
      continueLabel: "Submit",
      ...(asString(formSteps[0]?.adx_redirecturl) ? { redirectUrl: asString(formSteps[0]?.adx_redirecturl) } : {}),
    },
    flow,
    metadata: {
      source: {
        vendor: "powerpages",
        formId,
        formName: name,
        sourceUrl: options.sourceUrl,
        retrievedAt: options.retrievedAt,
      },
      ...(scriptCollection.plans.length ? { scripts: scriptCollection.plans } : {}),
      extensions: baseMetadataExtensions(files, sourcePath, asString(formSteps[0]?.adx_targetentitylogicalname), undefined, {
        kind: "advancedform",
        webFormId: formId,
        startStep: startRaw,
        stepIds: stageDrafts.map((draft) => ({
          stageId: draft.stageId,
          rawStepId: asString(draft.step.adx_webformstepid),
          name: asString(draft.step.adx_name),
          type: stepTypeName(stepTypeNumber(draft.step.adx_type)),
        })),
        progressIndicator: flow.metadata?.progressIndicator,
        metadataFiles: metadata.map((entry) => entry.path),
        ...(scriptCollection.rawScripts.length ? { rawScripts: scriptCollection.rawScripts } : {}),
      }),
      ...(issues.length ? { conversion: issues } : {}),
    },
  };
  return { form: formDefinition, sourceFormat: "powerpages", issues };
}
