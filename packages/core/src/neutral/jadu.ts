import type {
  ConversionIssue,
  ConversionResult,
  NeutralChoice,
  NeutralField,
  NeutralFieldType,
  NeutralForm,
  NeutralSection,
  NeutralValidation,
} from "./types";
import {
  NEUTRAL_FORMAT,
  NEUTRAL_VERSION,
  toNeutralIdentifier,
  uniqueNeutralIdentifier,
} from "./types";

/**
 * Jadu XFP export converter.
 *
 * A Jadu form export is a package of JSON documents (`form.json`,
 * `structure/pages.json`, `structure/branching.json`, `page-templates/*.json`,
 * `actions/*`). This module converts an already-unpacked package keyed by
 * relative path; archive extraction is deliberately left to the host.
 */

interface JaduQuestionSetting {
  name?: string;
  value?: unknown;
}

interface JaduQuestion {
  componentGUID?: string;
  settings?: JaduQuestionSetting[];
  name?: string;
  title?: string;
  discr?: string;
}

interface JaduPageSection {
  showTitle?: unknown;
  clause?: string | null;
  isRepeatableQuestion?: unknown;
  repeatableQuestionSettings?: unknown[];
  name?: string;
  title?: string;
  questions?: JaduQuestion[];
  structure?: string;
  discr?: string;
}

interface JaduTemplate {
  id?: number;
  liveVersion?: {
    metadata?: { id?: number; title?: string; instructions?: string };
    pageSections?: JaduPageSection[];
  };
  formID?: number;
}

interface JaduPage {
  id?: number | string;
  templateID?: number;
  metadata?: { title?: string; instructions?: string };
}

interface JaduBranch {
  pageID?: string;
  clause?: string | null;
  ruleNumber?: number;
  conditionNumber?: number;
  goToPageID?: string;
}

interface JaduActionTemplate {
  id?: number;
  actionType?: string;
  title?: string;
  mappings?: Array<{
    destination?: string;
    source?: { value?: string; type?: string };
    label?: string;
  }>;
}

interface JaduRule {
  title?: string;
  runtime?: string;
  enabled?: boolean;
  actions?: Array<{ id?: number; actionType?: string; template?: number }>;
}

function normalisePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.?\//, "");
}

function buildFileIndex(files: Record<string, string>): Map<string, string> {
  const index = new Map<string, string>();
  for (const [path, content] of Object.entries(files)) {
    index.set(normalisePath(path).toLowerCase(), content);
  }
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

const COMPONENT_TYPES: Record<string, NeutralFieldType> = {
  TextField: "text",
  TextArea: "textarea",
  TextBlock: "html",
  RadioButtons: "radio",
  Dropdown: "select",
  Checkboxes: "checkboxes",
  Date: "date",
  FileUpload: "file",
  Hidden: "hidden",
  IntegratedComponent: "unknown",
};

function componentType(question: JaduQuestion): { type: NeutralFieldType; component: string } {
  const component = (question.componentGUID ?? "").split("\\").pop() ?? "";
  const base = component.replace(/Component$/i, "");
  return { type: COMPONENT_TYPES[base] ?? "unknown", component: base || "(missing)" };
}

function settingsMap(question: JaduQuestion): Map<string, unknown> {
  const map = new Map<string, unknown>();
  for (const setting of question.settings ?? []) {
    if (setting && typeof setting.name === "string") map.set(setting.name, setting.value);
  }
  return map;
}

function parseAnswers(value: unknown, issue: (message: string) => void): { choices: NeutralChoice[]; emptyLabel?: string } {
  if (typeof value !== "string" || value.trim() === "") return { choices: [] };
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      issue("Could not parse the Jadu answers setting as JSON.");
      return { choices: [] };
    }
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

function structureOrder(structure: string | undefined): string[] {
  if (!structure) return [];
  try {
    const parsed = JSON.parse(structure) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => (entry && typeof entry === "object" ? textValue((entry as Record<string, unknown>).name) : undefined))
      .filter((name): name is string => Boolean(name));
  } catch {
    return [];
  }
}

function convertQuestion(
  question: JaduQuestion,
  usedKeys: Set<string>,
  issues: ConversionIssue[],
  path: string,
): NeutralField {
  const { type, component } = componentType(question);
  const settings = settingsMap(question);
  const rawName = textValue(question.name) ?? textValue(question.title) ?? component;
  const key = uniqueNeutralIdentifier(rawName, usedKeys, "question");
  const field: NeutralField = {
    key,
    type,
    label: textValue(question.title) ?? rawName,
  };
  const jadu: Record<string, unknown> = { componentGUID: question.componentGUID, component, originalName: rawName };
  const help = textValue(settings.get("help"));
  if (help && help.trim() !== "") field.hint = help;
  if (component === "TextBlock") {
    field.label = textValue(question.title) ?? "";
    field.content = help ?? "";
  }
  if (component === "Hidden") {
    field.hidden = true;
  }
  if (settings.get("required") === "true" || settings.get("required") === true) field.required = true;
  const requiredMessage = textValue(settings.get("required_message")) ?? textValue(settings.get("error"));
  if (field.required && requiredMessage) field.requiredMessage = requiredMessage;
  const defaultValue = settings.get("default_value") ?? settings.get("default");
  if (defaultValue !== undefined && defaultValue !== null && defaultValue !== "") field.defaultValue = defaultValue;
  const placeholder = textValue(settings.get("placeholder")) ?? textValue(settings.get("hint"));
  if (placeholder) field.placeholder = placeholder;
  const rows = maybeNumber(settings.get("rows"));
  const columns = maybeNumber(settings.get("cols") ?? settings.get("columns"));
  if (rows !== undefined || columns !== undefined) {
    field.layout = { ...(field.layout ?? {}), ...(rows !== undefined ? { rows } : {}), ...(columns !== undefined ? { columns } : {}) };
  }

  if (type === "radio" || type === "checkboxes" || type === "select") {
    const parsedAnswers = parseAnswers(settings.get("answers"), (message) =>
      issues.push({ severity: "warning", code: "jadu-answers-invalid", message: `${message} (${rawName})`, path: `${path}.answers` }),
    );
    field.options = parsedAnswers.choices;
    const emptyOption = textValue(settings.get("empty_option")) ?? parsedAnswers.emptyLabel;
    if (type === "select" && emptyOption) field.selectLabel = emptyOption;
    if (type === "radio" && emptyOption) field.selectLabel = emptyOption;
    if (field.options.length === 0) {
      issues.push({ severity: "warning", code: "jadu-choices-missing", message: `No answer choices found for "${rawName}".`, path });
    }
  }

  const validationCode = textValue(settings.get("validation")) ?? textValue(settings.get("validation_code"));
  if (validationCode) {
    const validation: NeutralValidation = {};
    if (validationForCode(validationCode, validation)) {
      field.validation = validation;
      jadu.validationCode = validationCode;
    } else {
      issues.push({
        severity: "warning",
        code: "jadu-validation-code-unknown",
        message: `Jadu validation code "${validationCode}" on "${rawName}" is not in the documented email/phone mapping; it is preserved in extensions.`,
        path: `${path}.validation`,
      });
      jadu.validationCode = validationCode;
    }
  }

  field.extensions = { jadu };
  return field;
}

function extractSubmission(
  files: Record<string, string>,
  index: Map<string, string>,
  issues: ConversionIssue[],
): { submission?: NeutralForm["submission"]; actionTemplates: unknown[]; rules: unknown[] } {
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
  const templateMap = new Map<number, JaduActionTemplate>();
  for (const entry of filesWithPrefix(files, "actions/templates/")) {
    if (!entry.path.endsWith(".json")) continue;
    try {
      const template = JSON.parse(entry.content) as JaduActionTemplate;
      if (typeof template.id === "number") templateMap.set(template.id, template);
    } catch {
      issues.push({ severity: "warning", code: "jadu-action-invalid", message: `Could not parse action template ${entry.path}.`, path: entry.path });
    }
  }
  const usedTemplates: JaduActionTemplate[] = [];
  for (const rule of rules) {
    if (rule.enabled === false) continue;
    for (const action of rule.actions ?? []) {
      if (typeof action.template === "number" && templateMap.has(action.template)) {
        usedTemplates.push(templateMap.get(action.template)!);
      }
    }
  }
  const submission: NonNullable<NeutralForm["submission"]> = {};
  const emails: Array<Record<string, unknown>> = [];
  const recipients = new Set<string>();
  let replyTo: string | undefined;
  for (const template of usedTemplates) {
    const mappings = new Map<string, string>();
    for (const mapping of template.mappings ?? []) {
      if (mapping.destination && typeof mapping.source?.value === "string") mappings.set(mapping.destination, mapping.source.value);
    }
    if ((template.actionType ?? "").includes("CompletePage") || (template.title ?? "").toLowerCase().includes("submission message")) {
      const content = mappings.get("content");
      if (content) submission.message = content;
    }
    if ((template.actionType ?? "").includes("Email")) {
      const to = mappings.get("template-to");
      if (to && !to.includes("{{")) {
        for (const address of to.split(/[;,]/).map((value) => value.trim()).filter(Boolean)) recipients.add(address);
      }
      const from = mappings.get("template-from");
      if (from && !replyTo) replyTo = from;
      emails.push({
        title: template.title,
        to,
        from,
        subject: mappings.get("template-subject"),
        content: mappings.get("content"),
      });
    }
  }
  if (recipients.size) submission.emailRecipients = [...recipients];
  if (replyTo) submission.replyTo = replyTo;
  void index;
  return {
    submission: Object.keys(submission).length ? submission : undefined,
    actionTemplates: usedTemplates,
    rules,
  };
}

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

  // Load page templates by id.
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

  // Order pages by a linear branching chain when it is safe to do so.
  let orderedPages = [...pagesJson];
  if (Array.isArray(branching) && branching.length > 0) {
    if (branching.some((branch) => branch.clause !== null && branch.clause !== undefined && String(branch.clause).trim() !== "")) {
      issues.push({
        severity: "warning",
        code: "jadu-branching-conditions",
        message: "Jadu branching conditions/clauses are preserved in metadata but were not converted to neutral visibility rules.",
        path: "structure/branching.json",
      });
    }
    const byId = new Map(pagesJson.map((page) => [String(page.id), page]));
    const next = new Map<string, string>();
    let deterministic = true;
    for (const branch of branching) {
      if (branch.ruleNumber && branch.ruleNumber !== 1) deterministic = false;
      if (branch.conditionNumber && branch.conditionNumber !== 1) deterministic = false;
      if (branch.pageID && branch.goToPageID) {
        if (next.has(String(branch.pageID)) && next.get(String(branch.pageID)) !== String(branch.goToPageID)) deterministic = false;
        next.set(String(branch.pageID), String(branch.goToPageID));
      }
    }
    const chain: JaduPage[] = [];
    const seen = new Set<string>();
    let cursor = "Start";
    while (next.has(cursor)) {
      const target = next.get(cursor)!;
      if (target === "Confirmation") break;
      if (seen.has(target)) {
        deterministic = false;
        break;
      }
      const page = byId.get(target);
      if (!page) {
        deterministic = false;
        break;
      }
      seen.add(target);
      chain.push(page);
      cursor = target;
    }
    if (deterministic && chain.length === pagesJson.length) orderedPages = chain;
    else if (deterministic && chain.length > 0) {
      orderedPages = [...chain, ...pagesJson.filter((page) => !seen.has(String(page.id)))];
    } else {
      issues.push({
        severity: "warning",
        code: "jadu-branching-nonlinear",
        message: "Jadu branching is not a single unconditional chain; pages were kept in structure/pages.json order.",
        path: "structure/branching.json",
      });
    }
  }

  const usedKeys = new Set<string>();
  const usedSectionIds = new Set<string>();
  const sections: NeutralSection[] = [];
  const templateIds: number[] = [];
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
    const pageTitle = textValue(page.metadata?.title) ?? textValue(template.liveVersion?.metadata?.title) ?? `Page ${pageIndex + 1}`;
    const instructions = textValue(page.metadata?.instructions) ?? textValue(template.liveVersion?.metadata?.instructions);
    const pageSections = template.liveVersion?.pageSections ?? [];
    const fields: NeutralField[] = [];
    for (let sectionIndex = 0; sectionIndex < pageSections.length; sectionIndex += 1) {
      const pageSection = pageSections[sectionIndex]!;
      const sectionPath = `page-templates/${template.id}.pageSections[${sectionIndex}]`;
      if (pageSection.isRepeatableQuestion !== null && pageSection.isRepeatableQuestion !== undefined && String(pageSection.isRepeatableQuestion).trim() !== "") {
        issues.push({
          severity: "warning",
          code: "jadu-repeatable-section",
          message: `Repeatable section "${pageSection.name ?? sectionIndex + 1}" is preserved as metadata; repeatable groups are not expanded.`,
          path: sectionPath,
        });
      }
      if (pageSection.clause) {
        issues.push({
          severity: "warning",
          code: "jadu-section-clause",
          message: `Section clause on "${pageSection.name ?? sectionIndex + 1}" is preserved in metadata but not converted.`,
          path: `${sectionPath}.clause`,
        });
      }
      const questions = pageSection.questions ?? [];
      const byName = new Map<string, JaduQuestion>();
      for (const question of questions) {
        const name = textValue(question.name) ?? textValue(question.title);
        if (name && !byName.has(name)) byName.set(name, question);
      }
      const orderedQuestions: JaduQuestion[] = [];
      const used = new Set<JaduQuestion>();
      for (const name of structureOrder(pageSection.structure)) {
        const question = byName.get(name);
        if (question && !used.has(question)) {
          used.add(question);
          orderedQuestions.push(question);
        }
      }
      for (const question of questions) if (!used.has(question)) orderedQuestions.push(question);
      const converted = orderedQuestions.map((question, questionIndex) =>
        convertQuestion(question, usedKeys, issues, `${sectionPath}.questions[${questionIndex}]`),
      );
      const hasNamedSection = pageSections.length > 1 || (pageSection.name && pageSection.name !== "main") || (pageSection.title && pageSection.title !== "main");
      if (hasNamedSection && converted.length > 0) {
        const groupKey = uniqueNeutralIdentifier(pageSection.name || `section_${sectionIndex + 1}`, usedKeys, "section");
        const group: NeutralField = {
          key: groupKey,
          type: "group",
          label: textValue(pageSection.title) && pageSection.title !== "main" ? textValue(pageSection.title)! : "",
          children: converted,
          extensions: {
            jadu: {
              pageSection: pageSection.name,
              clause: pageSection.clause ?? undefined,
              isRepeatableQuestion: pageSection.isRepeatableQuestion ?? undefined,
            },
          },
        };
        fields.push(group);
      } else {
        fields.push(...converted);
      }
    }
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
      fields,
      extensions: {
        jadu: {
          pageId: page.id,
          templateId: template.id ?? page.templateID,
          metadata: page.metadata,
        },
      },
    };
    if (instructions && instructions.trim() !== "") section.description = instructions;
    sections.push(section);
  }

  const { submission, actionTemplates, rules } = extractSubmission(files, index, issues);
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
  if (submission) {
    form.submission = submission;
    if (!form.submission.continueLabel) form.submission.continueLabel = "Submit";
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
        rules,
        actionTemplates,
        templateIds,
        packageFiles: Object.keys(files).map(normalisePath).sort(),
      },
    },
    ...(issues.length ? { conversion: issues } : {}),
  };
  return { form, sourceFormat: "jadu", issues };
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
