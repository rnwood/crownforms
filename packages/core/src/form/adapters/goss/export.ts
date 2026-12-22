import type { ConversionIssue, FormDefinition, FormField, FormSection } from "../../model/types";
import { toFieldIdentifier, uniqueFieldIdentifier } from "../../model/types";
import { convertField, type FieldConversionContext } from "./export-fields";
import { collectFlowActions } from "./export-flow";
import {
  DEFAULT_ICM_VERSION,
  formGossExtension,
  property,
  xmlEscapeAttr,
  xmlEscapeText,
  type GossExportOptions,
  type GossExportResult,
  type GossFieldOut,
  type GossFormOut,
  type GossPageOut,
  type GossPropertiesOut,
} from "./export-model";

export type { GossExportOptions, GossExportResult };

/**
 * Reverse export from the CrownForms converted model to GOSS iCM XML.
 *
 * GOSS stores the form definition as JSON inside a `<data><![CDATA[...]]>`
 * block wrapped in an `<icm><form>` XML envelope. This writer mirrors the
 * shapes accepted by `convertGossXml` / `parseGossXml`:
 *
 * - pages become sections (fields are emitted in page order),
 * - containers (`VERT` / `HORZ`) become groups, empty containers become
 *   headings, and native GOSS field typenames are used for the supported field
 *   types,
 * - validation becomes `REQUIRED`, `MAXLENGTH`, `REGEX` and `ERRMSG`
 *   properties,
 * - `visibleWhen` becomes a GOSS field handler (`helper.hideField`),
 * - `formula` becomes a GOSS field handler (`helper.updateFieldValue`),
 * - confirmation/email/custom actions become `ACTIONMESSAGE`, `ACTIONEMAIL`,
 *   `ACTIONDATABASE` and `ACTION*` fields on the last page.
 *
 * Features outside the GOSS subset (conditional required/read-only, section
 * visibility, flow branching, repeater repetition, arbitrary validation
 * ranges) are reported as deterministic conversion issues and exported as a
 * best-effort representation.
 */

/* -------------------------------------------------------------------------- */
/* Public export                                                              */
/* -------------------------------------------------------------------------- */

/** Export a converted form as GOSS iCM XML plus any deterministic conversion issues. */
export function exportToGoss(form: FormDefinition, options: GossExportOptions = {}): GossExportResult {
  const issues: ConversionIssue[] = [];
  const formExt = formGossExtension(form);

  // Assign deterministic GOSS field names (also used by handlers/actions).
  const usedNames = new Set<string>();
  const keyToName = new Map<string, string>();
  const assignNames = (fields: FormField[]): void => {
    for (const field of fields) {
      if (!keyToName.has(field.key)) {
        keyToName.set(field.key, uniqueFieldIdentifier(field.key, usedNames, "field"));
      }
      if (field.children?.length) assignNames(field.children);
    }
  };
  for (const section of form.sections) assignNames(section.fields);

  // Warn about flow features that the linear GOSS page model cannot express.
  const firstFormStage = form.flow?.stages.find((stage) => stage.type === "form");
  for (const stage of form.flow?.stages ?? []) {
    if (stage.type !== "form" && stage.type !== "confirmation") {
      issues.push({
        severity: "warning",
        code: "goss-export-flow-stage-unsupported",
        message: `Flow stage "${stage.title}" of type "${stage.type}" has no GOSS page representation; its actions were exported on the last page and its branching was dropped.`,
        path: `flow.stages.${stage.id}`,
      });
    }
    if (stage.routes?.length) {
      issues.push({
        severity: "warning",
        code: "goss-export-flow-routes-unsupported",
        message: `Conditional routes on stage "${stage.title}" are not representable in GOSS and were dropped.`,
        path: `flow.stages.${stage.id}`,
      });
    }
    if (stage.condition) {
      issues.push({
        severity: "warning",
        code: "goss-export-flow-condition-unsupported",
        message: `Condition on stage "${stage.title}" is not representable in GOSS and was dropped.`,
        path: `flow.stages.${stage.id}`,
      });
    }
  }
  if (form.flow?.start && firstFormStage && form.flow.start !== firstFormStage.id) {
    issues.push({
      severity: "warning",
      code: "goss-export-flow-start-unsupported",
      message: `Flow start stage "${form.flow.start}" is not the first form stage; GOSS always starts on the first page.`,
      path: "flow.start",
    });
  }

  // Collect actions first so their names cannot collide with field names.
  const baseContext = { form, issues, keyToName, usedFieldIds: new Set<string>() };
  const actionCollection = collectFlowActions(form, issues, { keyToName, usedNames });

  const usedPageIds = new Set<string>();
  const pages: GossPageOut[] = [];
  const fieldContextBase = { form, issues, keyToName, usedFieldIds: baseContext.usedFieldIds };

  for (let index = 0; index < form.sections.length; index += 1) {
    const section: FormSection = form.sections[index]!;
    const pageId = uniqueFieldIdentifier(section.id || `page_${index + 1}`, usedPageIds, `page_${index + 1}`);
    if (section.visibleWhen) {
      issues.push({
        severity: "warning",
        code: "goss-export-section-visibility-unsupported",
        message: `Section visibility on "${section.title || section.id}" is not representable in GOSS and was dropped.`,
        path: `sections.${section.id}`,
      });
    }
    if (section.validation) {
      issues.push({
        severity: "warning",
        code: "goss-export-section-validation-unsupported",
        message: `Section validation on "${section.title || section.id}" is not representable in GOSS and was dropped.`,
        path: `sections.${section.id}`,
      });
    }
    const context: FieldConversionContext = { ...fieldContextBase, pageName: pageId };
    const fields = section.fields
      .map((field) => convertField(field, context, `sections.${section.id}.${field.key}`))
      .filter((field): field is GossFieldOut => field !== null);
    const pageProps: GossPropertiesOut = {
      TITLE: property("TITLE", section.title || section.id),
      OPTIONAL: property("OPTIONAL", false, "Boolean"),
      PAGEINITHANDLER: property("PAGEINITHANDLER", "", "LongString"),
    };
    const sectionExt = section.extensions?.goss as Record<string, unknown> | undefined;
    if (sectionExt && sectionExt.optional !== undefined) {
      pageProps["OPTIONAL"] = property("OPTIONAL", sectionExt.optional, "Boolean");
    }
    pages.push({
      ID: pageId,
      NAME: pageId,
      PROPERTIES: pageProps,
      FIELDS: fields,
    });
  }

  if (form.sections.length === 0) {
    issues.push({
      severity: "warning",
      code: "goss-export-no-sections",
      message: "Form has no sections; GOSS pages could not be created and only submission actions are exported.",
    });
  }

  // Continue button label round-trips through a GOSS BUTTON field.
  const trailingFields: GossFieldOut[] = [...actionCollection.fields];
  if (form.submission?.continueLabel) {
    const name = uniqueFieldIdentifier("SUBMIT", usedNames, "SUBMIT");
    trailingFields.push({
      ID: `FIELD_${toFieldIdentifier(name, "button")}`,
      NAME: name,
      TYPENAME: "BUTTON",
      ISCONTAINERFIELD: false,
      CONTAINERFIELD: "",
      CONTAINEDFIELDS: [],
      PROPERTIES: { LABEL: property("LABEL", form.submission.continueLabel) },
    });
  }
  if (trailingFields.length > 0) {
    let targetPage = pages[pages.length - 1];
    if (!targetPage) {
      targetPage = {
        ID: "ACTIONS",
        NAME: "ACTIONS",
        PROPERTIES: { TITLE: property("TITLE", "ACTIONS") },
        FIELDS: [],
      };
      pages.push(targetPage);
    }
    targetPage.FIELDS = [...(targetPage.FIELDS ?? []), ...trailingFields];
  }

  // Form-level properties preserved from an imported GOSS form.
  const formProps: GossPropertiesOut = {};
  if (formExt.properties && typeof formExt.properties === "object" && !Array.isArray(formExt.properties)) {
    for (const [key, value] of Object.entries(formExt.properties as Record<string, unknown>)) {
      if (key === "FORMINITHANDLER" || value === undefined) continue;
      formProps[key] = property(key, value, typeof value === "boolean" ? "Boolean" : typeof value === "number" ? "Integer" : "String");
    }
  }

  const access = typeof formExt.access === "string" && formExt.access ? formExt.access : "PUBLIC";
  const family = typeof formExt.family === "string" && formExt.family ? formExt.family : "DEFAULTV2";
  const familyId = typeof formExt.familyId === "number" && Number.isFinite(formExt.familyId) ? formExt.familyId : 71;
  const externalType = typeof formExt.externalType === "string" ? formExt.externalType : "";
  const icmVersion = typeof formExt.icmVersion === "string" && formExt.icmVersion ? formExt.icmVersion : DEFAULT_ICM_VERSION;
  const title = form.title ?? form.name;
  const description = form.description ?? title;

  const gossForm: GossFormOut = {
    ACCESS: access,
    FAMILY: family,
    FAMILYID: familyId,
    EXTERNALTYPE: externalType,
    ID: form.id,
    NAME: form.name,
    TITLE: title,
    PROPERTIES: formProps,
    PAGES: pages,
  };
  const document = { FORM: gossForm };
  const json = JSON.stringify(document, null, options.pretty ? 2 : undefined).replace(/]]>/g, "]]\\u003e");

  const formAttributes = [
    `accesstype="${xmlEscapeAttr(access)}"`,
    `externaltype="${xmlEscapeAttr(externalType)}"`,
    `externaltypeid="0"`,
    `family="${xmlEscapeAttr(family)}"`,
    `familyid="${familyId}"`,
    `id="${xmlEscapeAttr(form.id)}"`,
    `name="${xmlEscapeAttr(form.name)}"`,
  ].join(" ");

  const xml = options.pretty
    ? `<?xml version="1.0" encoding="UTF-8"?>\n<icm version="${xmlEscapeAttr(icmVersion)}">\n  <form ${formAttributes}>\n    <description>${xmlEscapeText(description)}</description>\n    <data><![CDATA[${json}]]></data>\n  </form>\n</icm>\n`
    : `<?xml version="1.0" encoding="UTF-8"?><icm version="${xmlEscapeAttr(icmVersion)}"><form ${formAttributes}><description>${xmlEscapeText(description)}</description><data><![CDATA[${json}]]></data></form></icm>`;

  return { xml, issues };
}

/** Export a converted form as a GOSS iCM XML string. */
export function exportToGossXml(form: FormDefinition, options: GossExportOptions = {}): string {
  return exportToGoss(form, options).xml;
}
