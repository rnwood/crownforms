import { strToU8, zipSync } from "fflate";
import type { ConversionIssue, FormDefinition, FormField, FormSection } from "../../../model/types";
import { toFieldIdentifier, uniqueFieldIdentifier } from "../../../model/types";
import {
  asRecord,
  fileSlug,
  formJaduExtension,
  jsonFile,
  uniqueNumber,
  type JaduExportOptions,
  type JaduExportResult,
  type JaduPageOut,
} from "../export-model";
import { buildJaduLogics } from "../export-formula";
import { buildJaduQuestion } from "../export-questions";
import { buildJaduBranches, createPageSectionBuilder } from "../export-flow";
import { exportJaduActions } from "../export-actions";

export type { JaduExportOptions, JaduExportResult } from "../export-model";

/**
 * Reverse export from the CrownForms converted model to a Jadu XFP package.
 *
 * The writer emits the builder shape accepted by `convertJaduFiles`:
 *
 * - `form.json` with `title`, `metadata.itemID` / `metadata.id` and description,
 * - `structure/pages.json` and `page-templates/<id>-<slug>.json` using
 *   `liveVersion.metadata` and `liveVersion.pageSections` (nested sections for
 *   groups, repeatable sections for repeaters, section triggers for simple
 *   conditional visibility),
 * - `structure/branching.json` for page order, starts and route conditions,
 * - `actions/rules/*.json` and `actions/templates/*.json` with inline
 *   `contentPlaceholders` for action mappings and placeholders,
 * - `misc/logics/*.json` for calculated fields whose formulas fit the Jadu
 *   logic subset.
 *
 * All identifiers (template ids, action template/rule ids, logic ids and
 * component GUIDs) are deterministic functions of the form id and field/action
 * keys. Unsupported features are reported as conversion issues.
 */

/** Export a converted form as an unpacked Jadu XFP builder package. */
export function exportToJaduFiles(form: FormDefinition, options: JaduExportOptions = {}): JaduExportResult {
  void options;
  const issues: ConversionIssue[] = [];
  const formExt = formJaduExtension(form);
  const files: Record<string, string> = {};

  /* ---- Pre-pass: deterministic names, paths and field metadata ---------- */

  const rawNameByKey = new Map<string, string>();
  const fieldPathByKey = new Map<string, string>();
  const fieldByKey = new Map<string, FormField>();
  const usedQuestionNames = new Set<string>();
  const orderedFields: FormField[] = [];

  const registerFields = (fields: FormField[], section: FormSection): void => {
    for (const field of fields) {
      if (!fieldByKey.has(field.key)) {
        fieldByKey.set(field.key, field);
        const isContainer = field.type === "group" || field.type === "repeater";
        rawNameByKey.set(field.key, isContainer ? field.key : uniqueFieldIdentifier(field.key, usedQuestionNames, "question"));
        fieldPathByKey.set(field.key, `sections.${section.id}.${field.key}`);
        orderedFields.push(field);
      }
      if (field.children?.length) registerFields(field.children, section);
    }
  };
  for (const section of form.sections) registerFields(section.fields, section);

  /* ---- Logics from calculated fields ------------------------------------ */

  const { logicIdByKey, logicSpecByKey, logics, oldLogicIdToNew } = buildJaduLogics(
    form,
    orderedFields,
    rawNameByKey,
    fieldPathByKey,
    issues,
  );

  /* ---- Page ids and templates ------------------------------------------- */

  const usedPageIds = new Set<string>();
  const pageIdBySectionId = new Map<string, string>();
  const templateIdBySectionId = new Map<string, number>();
  const usedPageTemplateIds = new Set<number>();
  const pages: JaduPageOut[] = [];
  for (let index = 0; index < form.sections.length; index += 1) {
    const section = form.sections[index]!;
    let baseId: string;
    const sectionExt = asRecord(section.extensions?.jadu);
    const extPageId = sectionExt?.pageId;
    if (extPageId !== undefined && extPageId !== null && toFieldIdentifier(`page_${String(extPageId)}`) === section.id) {
      baseId = String(extPageId);
    } else if (section.id.startsWith("page_") && section.id.length > 5) {
      baseId = section.id.slice(5);
    } else {
      baseId = section.id || `page_${index + 1}`;
    }
    let pageId = baseId;
    let suffix = 2;
    while (usedPageIds.has(pageId)) {
      pageId = `${baseId}_${suffix}`;
      suffix += 1;
    }
    usedPageIds.add(pageId);
    pageIdBySectionId.set(section.id, pageId);
    const templateId = uniqueNumber(`${form.id}:page-template:${section.id}:${index}`, usedPageTemplateIds, 1000, 900000);
    templateIdBySectionId.set(section.id, templateId);
    pages.push({
      id: pageId,
      templateID: templateId,
      metadata: { id: 1, title: section.title || section.id, instructions: section.description ?? "", contentPlaceholders: [] },
    });
  }

  /* ---- Question builder -------------------------------------------------- */

  const buildQuestion = (field: FormField, rawName: string, path: string) =>
    buildJaduQuestion(field, rawName, path, issues);

  /* ---- Page sections and templates -------------------------------------- */

  const buildPageSectionsFor = createPageSectionBuilder({
    issues,
    rawNameByKey,
    usedQuestionNames,
    logicSpecByKey,
    buildQuestion,
  });

  for (const section of form.sections) {
    const templateId = templateIdBySectionId.get(section.id)!;
    const template = {
      id: templateId,
      liveVersion: {
        metadata: { id: 1, title: section.title || section.id, instructions: section.description ?? "", contentPlaceholders: [] },
        pageSections: buildPageSectionsFor(section),
      },
    };
    files[`page-templates/${templateId}-${fileSlug(section.title || section.id, "page")}.json`] = jsonFile(template);
  }
  files["structure/pages.json"] = jsonFile(pages);

  /* ---- Branching from flow stages --------------------------------------- */

  files["structure/branching.json"] = jsonFile(buildJaduBranches(form, pageIdBySectionId, issues));

  /* ---- Actions: rules and templates ------------------------------------- */

  exportJaduActions(form, { files, issues, rawNameByKey, logicIdByKey, oldLogicIdToNew });

  /* ---- Logics ----------------------------------------------------------- */

  for (const logic of logics) {
    files[`misc/logics/${logic.id}.json`] = jsonFile(logic);
  }

  /* ---- form.json -------------------------------------------------------- */

  const formTitle = form.title ?? form.name;
  const metadataId = typeof formExt.metadataId === "string" || typeof formExt.metadataId === "number" ? formExt.metadataId : form.id;
  const description = form.description ?? `${formTitle} form.`;
  files["form.json"] = jsonFile({
    title: formTitle,
    instructions: form.description ?? "",
    progressBar: false,
    allowUnregistered: true,
    resumeAtStart: false,
    reCaptcha: false,
    internalOnly: false,
    embeddable: false,
    metadata: {
      id: metadataId,
      itemID: form.id,
      description,
      language: typeof formExt.language === "string" && formExt.language ? formExt.language : "en",
    },
    categories: Array.isArray(formExt.categories) ? formExt.categories : [],
    contentPlaceholders: [],
  });

  return { files, issues };
}

/** Package a converted form as a Jadu XFP ZIP archive that `convertJaduZip` can read. */
export function exportToJaduZip(form: FormDefinition, options: JaduExportOptions = {}): Uint8Array {
  const { files } = exportToJaduFiles(form, options);
  const entries: Record<string, Uint8Array> = {};
  for (const [path, content] of Object.entries(files)) entries[path] = strToU8(content);
  return zipSync(entries);
}
