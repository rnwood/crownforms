import { unzipSync } from "fflate";
import type { ConversionIssue, ConversionResult, FormDefinition, FormField, FormSection } from "../../model/types";
import { FORM_FORMAT, FORM_VERSION, toFieldIdentifier, uniqueFieldIdentifier } from "../../model/types";
import {
  asArray,
  buildFileIndex,
  filesWithPrefix,
  normalisePath,
  readJson,
  readText,
  registerQuestion,
  textValue,
  type JaduBranch,
  type JaduLogic,
  type JaduPage,
  type JaduPageSection,
  type JaduPrefill,
  type JaduQuestion,
  type JaduRegistry,
  type JaduTemplate,
} from "./model";
import { collectLogics, logicExpression } from "./logics";
import { convertPageSections, buildJaduFlow } from "./flow";
import { extractSubmission } from "./actions";
import { applyJaduPrefills } from "./prefills";

/* -------------------------------------------------------------------------- */
/* Public conversion entry points                                             */
/* -------------------------------------------------------------------------- */
/** Convert an unpacked Jadu XFP package into a converted form. */
export function convertJaduFiles(
  files: Record<string, string>,
  options: { sourceUrl?: string; retrievedAt?: string } = {},
): ConversionResult<FormDefinition> {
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
  const logicFields: FormField[] = [];
  for (const logic of logics) {
    if (logic.id === undefined || logic.id === null) continue;
    const name = textValue(logic.name) ?? `Logic ${logic.id}`;
    const key = uniqueFieldIdentifier(`logic_${name}`, registry.usedKeys, "logic");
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
    const field: FormField = {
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
  const sections: FormSection[] = [];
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
    const baseId = toFieldIdentifier(`page_${page.id ?? pageIndex + 1}`, `page_${pageIndex + 1}`);
    let sectionId = baseId;
    let suffix = 2;
    while (usedSectionIds.has(sectionId)) {
      sectionId = `${baseId}_${suffix}`;
      suffix += 1;
    }
    usedSectionIds.add(sectionId);
    const section: FormSection = {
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
  const form: FormDefinition = {
    format: FORM_FORMAT,
    version: FORM_VERSION,
    id: textValue(formJson.metadata?.itemID) ?? textValue(formJson.metadata?.id) ?? toFieldIdentifier(formTitle, "jadu_form"),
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

/** Convert a Jadu XFP ZIP archive into a converted form. */
export function convertJaduZip(
  bytes: Uint8Array | ArrayBuffer,
  options: { sourceUrl?: string; retrievedAt?: string } = {},
): ConversionResult<FormDefinition> {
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
  return convertJaduFiles(files, options);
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
