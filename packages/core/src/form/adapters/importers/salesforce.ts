import { withSurveyNpsFields } from "../../survey";
import type {
  ConversionResult,
  FormChoice,
  FormDefinition,
  FormField,
  FormSection,
  FormValidation,
} from "../../model/types";
import {
  asArray,
  asRecord,
  baseField,
  bool,
  createImporterContext,
  finalizeImportedForm,
  finiteNumber,
  importerIssue,
  isRecord,
  makeBaseForm,
  makeFieldKey,
  makeSection,
  safeSlug,
  text,
  type ImporterContext,
} from "./common";

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      try {
        return String.fromCodePoint(Number.parseInt(hex, 16));
      } catch {
        return "";
      }
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      try {
        return String.fromCodePoint(Number.parseInt(dec, 10));
      } catch {
        return "";
      }
    });
}

function plainText(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return decodeEntities(
    String(value)
      .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

function getValue(record: Record<string, unknown>, ...names: string[]): unknown {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(record, name)) return record[name];
  }
  const lower = new Map(Object.keys(record).map((key) => [key.toLowerCase(), record[key]]));
  for (const name of names) {
    const found = lower.get(name.toLowerCase());
    if (found !== undefined) return found;
  }
  return undefined;
}

function canonicalType(value: unknown): string {
  return text(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

const SF_OMNI_EXCLUSIVE_TYPES = new Set([
  "step",
  "block",
  "singleselect",
  "multiselect",
  "textarea",
  "datetime",
  "typeahead",
  "setvalues",
  "remoteaction",
  "datamapper",
  "integrationprocedure",
  "headline",
  "textblock",
  "approval",
  "aggregate",
  "formula",
  "calculation",
  "currency",
  "telephone",
]);

function salesforceRoot(input: unknown): { root: Record<string, unknown>; kind: "flow" | "omniscript" } | null {
  let candidate: unknown = input;
  if (isRecord(candidate) && isRecord(candidate.flow)) candidate = candidate.flow;
  else if (isRecord(candidate) && isRecord(candidate.omniScript)) candidate = candidate.omniScript;
  else if (isRecord(candidate) && isRecord(candidate.omniscript)) candidate = candidate.omniscript;
  else if (isRecord(candidate) && isRecord(candidate.data)) candidate = candidate.data;
  if (!isRecord(candidate)) return null;

  const screens = getValue(candidate, "screens");
  const flowMarkers = [
    "apiVersion",
    "processType",
    "start",
    "variables",
    "formulas",
    "decisions",
    "assignments",
    "recordUpdates",
    "actionCalls",
    "loops",
    "subflows",
  ];
  const hasFlowMarker = flowMarkers.some((key) => getValue(candidate, key) !== undefined);
  if (Array.isArray(screens) && (screens.length > 0 || hasFlowMarker)) return { root: candidate, kind: "flow" };
  if (hasFlowMarker && ["flow", "screenflow", "autolaunchedflow", "recordtriggeredflow", "orchestration"].includes(canonicalType(getValue(candidate, "processType")))) {
    return { root: candidate, kind: "flow" };
  }
  const rawElements = asArray(getValue(candidate, "elements", "omniProcessElements")).filter(isRecord);
  const processType = canonicalType(getValue(candidate, "omniProcessType", "processType", "type"));
  if (rawElements.length > 0) {
    if (processType.includes("omniscript") || getValue(candidate, "omniProcessId", "subType", "omniProcessSubType") !== undefined) {
      return { root: candidate, kind: "omniscript" };
    }
    if (rawElements.some((element) => SF_OMNI_EXCLUSIVE_TYPES.has(canonicalType(getValue(element, "type"))))) {
      return { root: candidate, kind: "omniscript" };
    }
  }
  const omniProcessElements = getValue(candidate, "omniProcessElements");
  if (Array.isArray(omniProcessElements) && omniProcessElements.length > 0) {
    return { root: candidate, kind: "omniscript" };
  }
  return null;
}

export function looksLikeSalesforce(value: unknown): boolean {
  return salesforceRoot(value) !== null;
}

function salesforceChoices(raw: unknown): FormChoice[] {
  if (typeof raw === "string") {
    return raw
      .split(/[\n,]/)
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => ({ label: item, value: item }));
  }
  const items = Array.isArray(raw)
    ? raw
    : isRecord(raw)
      ? Object.entries(raw).map(([key, value]) => (isRecord(value) ? { value: key, ...value } : { value: key, label: value }))
      : [];
  const choices: FormChoice[] = [];
  for (const item of items) {
    if (typeof item === "string" || typeof item === "number") {
      const value = String(item);
      choices.push({ label: value, value });
      continue;
    }
    if (!isRecord(item)) continue;
    const value =
      text(getValue(item, "value", "Value", "id", "Id", "name", "Name")) ||
      plainText(getValue(item, "label", "Label", "text", "Text", "title", "Title"));
    const label = plainText(getValue(item, "label", "Label", "text", "Text", "title", "Title", "name", "Name")) || value;
    if (!value && !label) continue;
    const fields: Record<string, unknown> = {};
    for (const [key, fieldValue] of Object.entries(item)) {
      if (["value", "id", "key", "label", "text", "title", "name"].includes(key.toLowerCase())) continue;
      if (fieldValue !== null && fieldValue !== undefined && typeof fieldValue !== "object") fields[key] = fieldValue;
    }
    choices.push({ label: label || value, value: value || label, ...(Object.keys(fields).length > 0 ? { fields } : {}) });
  }
  return choices;
}

function salesforceMatrixChoices(raw: unknown): FormChoice[] {
  return salesforceChoices(raw);
}

function mapSalesforceChoicesValidation(
  raw: Record<string, unknown>,
  field: FormField,
): FormValidation | undefined {
  const validationRaw = asRecord(getValue(raw, "validation", "Validation"));
  const validation: FormValidation = {};
  const min = finiteNumber(getValue(validationRaw, "min", "Min") ?? getValue(raw, "min", "Min", "minValue", "MinValue"));
  const max = finiteNumber(getValue(validationRaw, "max", "Max") ?? getValue(raw, "max", "Max", "maxValue", "MaxValue"));
  const minLength = finiteNumber(getValue(validationRaw, "minLength", "MinLength") ?? getValue(raw, "minLength", "MinLength"));
  const maxLength = finiteNumber(getValue(validationRaw, "maxLength", "MaxLength") ?? getValue(raw, "maxLength", "MaxLength"));
  if (["number", "range", "rating"].includes(field.type)) {
    if (min !== undefined) validation.min = min;
    if (max !== undefined) validation.max = max;
  }
  if (["text", "textarea", "email", "phone", "url"].includes(field.type)) {
    if (minLength !== undefined) validation.minLength = Math.max(0, Math.round(minLength));
    if (maxLength !== undefined) validation.maxLength = Math.max(0, Math.round(maxLength));
  }
  const pattern = text(getValue(validationRaw, "pattern", "Pattern") ?? getValue(raw, "pattern", "Pattern"));
  if (pattern && field.type === "text") validation.pattern = pattern;
  if (field.type === "file" || field.type === "image") {
    const maxFiles = finiteNumber(getValue(raw, "maxFiles", "MaxFiles", "maximumFiles"));
    const maxSize = finiteNumber(getValue(raw, "maxFileSize", "MaxFileSize", "maxSize", "MaxSize"));
    if (maxFiles !== undefined) validation.maxFiles = Math.max(1, Math.round(maxFiles));
    if (maxSize !== undefined) validation.maxFileSizeMb = Math.max(1, Math.round(maxSize > 1024 * 1024 ? maxSize / (1024 * 1024) : maxSize));
    const accept = asArray(getValue(raw, "accept", "Accept", "allowedExtensions", "AllowedExtensions", "allowedTypes", "AllowedTypes"))
      .map((item) => text(item))
      .filter(Boolean);
    if (accept.length > 0) validation.accept = accept;
  }
  return Object.keys(validation).length > 0 ? validation : undefined;
}

/* -------------------------------------------------------------------------- */
/* Salesforce Flow                                                            */
/* -------------------------------------------------------------------------- */

function flowDataTypeToFieldType(dataType: string, fieldType: string): FormField["type"] | undefined {
  const dt = canonicalType(dataType);
  const ft = canonicalType(fieldType);
  if (["inputfield", "text", "string", "textbox", "componentinstance", ""].includes(ft)) {
    if (["email", "emailaddress"].includes(dt)) return "email";
    if (["phone", "phonenumber"].includes(dt)) return "phone";
    if (["url", "website"].includes(dt)) return "url";
    if (["number", "currency", "percent", "integer", "double", "decimal", "long"].includes(dt)) return "number";
    if (dt === "date") return "date";
    if (["datetime", "dateTime".toLowerCase()].includes(dt)) return "datetime";
    if (dt === "time") return "time";
    if (dt === "boolean") return "checkbox";
  }
  return undefined;
}

function mapFlowField(
  ctx: ImporterContext,
  raw: Record<string, unknown>,
  key: string,
  path: string,
): FormField {
  const fieldTypeRaw = text(getValue(raw, "fieldType", "FieldType", "type", "Type", "componentType"));
  const dataTypeRaw = text(getValue(raw, "dataType", "DataType", "valueType"));
  const fieldType = canonicalType(fieldTypeRaw);
  const label =
    plainText(getValue(raw, "fieldText", "FieldText", "label", "Label", "title", "Title", "question", "Question", "name", "Name")) ||
    `Question ${text(getValue(raw, "name", "Name", "apiName", "id")) || key}`;
  const hint = plainText(getValue(raw, "helpText", "HelpText", "inlineHelpText", "description", "Description", "subtext")) || undefined;
  const placeholder = plainText(getValue(raw, "placeholder", "Placeholder", "placeholderText")) || undefined;
  const required = bool(getValue(raw, "isRequired", "IsRequired", "required", "Required", "mandatory"));
  const readOnly = bool(getValue(raw, "isReadOnly", "IsReadOnly", "readOnly", "ReadOnly"));
  const extension = {
    salesforce: {
      kind: "flowField",
      id: text(getValue(raw, "name", "Name", "apiName", "id")) || undefined,
      fieldType: fieldTypeRaw,
      dataType: dataTypeRaw,
      required,
      raw,
    },
  };
  const common: Partial<FormField> = {
    ...(hint ? { hint } : {}),
    ...(placeholder ? { placeholder } : {}),
    required,
    ...(readOnly ? { readOnly: true } : {}),
    extensions: extension,
  };
  const logic = getValue(raw, "visibilityRule", "VisibilityRule", "rules", "Rules", "conditions", "Conditions", "conditionalLogic", "formula", "Formula");
  if (logic !== undefined) {
    importerIssue(
      ctx,
      "salesforce-flow-logic-preserved",
      `Visibility/conditional logic on "${label}" was preserved in extensions; recreate it with Crown visibleWhen/requiredWhen.`,
      `${path}.logic`,
    );
  }
  const options = salesforceChoices(getValue(raw, "options", "Options", "choices", "Choices", "choiceReferences", "ChoiceReferences", "picklistValues", "PicklistValues"));
  const allowOther = bool(getValue(raw, "allowOther", "AllowOther", "includeOther", "IncludeOther"));
  const multiple = bool(getValue(raw, "isMultiSelect", "IsMultiSelect", "multiple", "Multiple", "allowMultiple", "AllowMultiple"));
  const dataTypeField = flowDataTypeToFieldType(dataTypeRaw, fieldTypeRaw);

  let field: FormField;
  if (["largetextarea", "textarea", "longtext", "richtextarea"].includes(fieldType)) {
    field = baseField(key, "textarea", label, common);
  } else if (["dropdown", "singleselect", "picklist", "select"].includes(fieldType)) {
    field = baseField(key, multiple ? "checkboxes" : "select", label, {
      ...common,
      ...(multiple ? { multiple: true } : {}),
      options,
      ...(allowOther ? { allowOther: true } : {}),
    });
  } else if (["radiobutton", "radio", "radioButton".toLowerCase()].includes(fieldType)) {
    field = baseField(key, "radio", label, { ...common, options, ...(allowOther ? { allowOther: true } : {}) });
  } else if (["multiselectcheckboxes", "multiselect", "checkboxes", "checkboxgroup", "choicegroup"].includes(fieldType)) {
    field = baseField(key, "checkboxes", label, { ...common, multiple: true, options, ...(allowOther ? { allowOther: true } : {}) });
  } else if (["checkbox", "toggle", "boolean"].includes(fieldType)) {
    field = baseField(key, "checkbox", label, common);
  } else if (["date"].includes(fieldType)) {
    field = baseField(key, "date", label, common);
  } else if (["datetime", "dateTime".toLowerCase(), "datetimefield"].includes(fieldType)) {
    field = baseField(key, "datetime", label, common);
  } else if (fieldType === "time") {
    field = baseField(key, "time", label, common);
  } else if (["number", "currency", "percent", "integer", "decimal"].includes(fieldType) || dataTypeField === "number") {
    field = baseField(key, "number", label, common);
  } else if (fieldType === "email" || dataTypeField === "email") {
    field = baseField(key, "email", label, common);
  } else if (["phone", "tel", "telephone"].includes(fieldType) || dataTypeField === "phone") {
    field = baseField(key, "phone", label, common);
  } else if (["url", "website"].includes(fieldType) || dataTypeField === "url") {
    field = baseField(key, "url", label, common);
  } else if (["fileupload", "file", "upload", "attachment"].includes(fieldType)) {
    field = baseField(key, "file", label, { ...common, ...(multiple ? { multiple: true } : {}) });
  } else if (fieldType === "image") {
    field = baseField(key, "image", label, common);
  } else if (fieldType === "signature") {
    field = baseField(key, "signature", label, common);
  } else if (["ranking", "order"].includes(fieldType)) {
    field = baseField(key, "ranking", label, { ...common, options });
  } else if (["matrix", "grid"].includes(fieldType)) {
    const rows = salesforceMatrixChoices(getValue(raw, "rows", "Rows", "statements", "Statements"));
    let columns = salesforceMatrixChoices(getValue(raw, "columns", "Columns", "choices", "Choices", "options", "Options"));
    if (columns.length === 0) {
      columns = [
        { label: "Yes", value: "yes" },
        { label: "No", value: "no" },
      ];
      importerIssue(ctx, "salesforce-flow-matrix-default-columns", `Matrix "${label}" did not include columns; Yes/No columns were used.`, path);
    }
    field = baseField(key, "matrix", label, { ...common, matrix: { rows, columns, multiple } });
  } else if (["address", "addresscomponent"].includes(fieldType)) {
    field = baseField(key, "address", label, common);
  } else if (["map", "location", "geolocation"].includes(fieldType)) {
    field = baseField(key, "map", label, common);
  } else if (["range", "slider", "scale", "linearseale", "linearscale"].includes(fieldType)) {
    const min = finiteNumber(getValue(raw, "min", "Min", "minValue", "MinValue")) ?? 1;
    const max = finiteNumber(getValue(raw, "max", "Max", "maxValue", "MaxValue")) ?? 10;
    field = baseField(key, "range", label, {
      ...common,
      range: { min, max: Math.max(min + 1, max), step: Math.max(1, finiteNumber(getValue(raw, "step", "Step")) ?? 1), showValue: true },
      validation: { min, max: Math.max(min + 1, max) },
    });
  } else if (["rating", "nps"].includes(fieldType) || /nps|netpromoter/i.test(fieldTypeRaw)) {
    const isNps = /nps|netpromoter/i.test(fieldTypeRaw);
    if (isNps) {
      field = baseField(key, "range", label, {
        ...common,
        range: { min: 0, max: 10, step: 1, showValue: true },
        validation: { min: 0, max: 10 },
        extensions: {
          ...extension,
          salesforce: { ...extension.salesforce, nps: true, raw },
        },
      });
    } else {
      const max = Math.max(2, Math.round(finiteNumber(getValue(raw, "max", "Max", "maxValue", "MaxValue")) ?? 5));
      const icon = /heart/i.test(fieldTypeRaw) ? "heart" : "star";
      field = baseField(key, "rating", label, { ...common, rating: { min: 1, max, icon } });
    }
  } else if (["lookup", "reference", "lookupfield", "typeahead", "choicelookup"].includes(fieldType)) {
    importerIssue(
      ctx,
      "salesforce-flow-lookup-preserved",
      `Salesforce lookup field "${label}" was mapped to ${options.length > 0 ? "a select" : "a text"} field; lookup object/query metadata is preserved in extensions.`,
      path,
    );
    field = options.length > 0 ? baseField(key, "select", label, { ...common, options }) : baseField(key, "text", label, common);
  } else if (["displaytext", "static", "paragraph", "richtext", "html", "heading", "divider"].includes(fieldType)) {
    const html = typeof getValue(raw, "html", "Html", "content", "Content") === "string" ? String(getValue(raw, "html", "Html", "content", "Content")) : undefined;
    field = baseField(key, "static", label || "Information", { ...common, content: html?.trim() || label });
  } else if (["inputfield", "text", "string", "textbox"].includes(fieldType) || dataTypeField) {
    field = baseField(key, dataTypeField ?? "text", label, common);
  } else {
    importerIssue(
      ctx,
      "salesforce-flow-field-type-unmapped",
      `Salesforce Flow field type "${fieldTypeRaw || "unknown"}" on "${label}" is not mapped natively; converted to text with raw payload preserved.`,
      path,
    );
    field = baseField(key, "text", label, common);
  }
  const validation = mapSalesforceChoicesValidation(raw, field);
  if (validation) field.validation = { ...(field.validation ?? {}), ...validation };
  const defaultValue = getValue(raw, "defaultValue", "DefaultValue", "value", "Value");
  if (defaultValue !== undefined && defaultValue !== null && typeof defaultValue !== "object" && field.defaultValue === undefined) {
    field.defaultValue = defaultValue;
  }
  return field;
}

function convertSalesforceFlow(
  root: Record<string, unknown>,
  ctx: ImporterContext,
): ConversionResult<FormDefinition> {
  const rawId = text(getValue(root, "id", "apiName", "name", "label", "masterLabel")) || "salesforce-flow";
  const title = plainText(getValue(root, "label", "Label", "masterLabel", "MasterLabel", "name", "Name", "title")) || "Imported Salesforce Flow";
  const description = plainText(getValue(root, "description", "Description", "processDescription")) || undefined;
  const usedKeys = new Set<string>();
  const screens = asArray(getValue(root, "screens")).filter(isRecord);
  const sections: FormSection[] = [];
  for (const [screenIndex, screen] of screens.entries()) {
    const screenName = text(getValue(screen, "name", "apiName", "id")) || `screen_${screenIndex + 1}`;
    const screenTitle = plainText(getValue(screen, "label", "Label", "title", "Title", "name")) || `Screen ${screenIndex + 1}`;
    const screenDescription = plainText(getValue(screen, "description", "Description", "helpText")) || undefined;
    const rawFields = asArray(getValue(screen, "fields", "Fields", "elements", "Elements")).filter(isRecord);
    const fields = rawFields.map((rawField, fieldIndex) => {
      const key = makeFieldKey(
        text(getValue(rawField, "name", "Name", "apiName", "fieldName", "id")) || `${screenName}_${fieldIndex + 1}`,
        usedKeys,
        "field",
      );
      return mapFlowField(ctx, rawField, key, `screens[${screenName}].fields[${fieldIndex}]`);
    });
    sections.push(
      makeSection(safeSlug(screenName, `screen-${screenIndex + 1}`), screenTitle, fields, {
        ...(screenDescription ? { description: screenDescription } : {}),
      }),
    );
  }
  if (screens.length === 0) {
    importerIssue(ctx, "salesforce-flow-no-screens", "Salesforce Flow export did not contain screen fields; flow logic/actions were preserved in extensions.");
    sections.push(
      makeSection("flow", "Flow", [
        baseField("salesforceFlow", "static", title, {
          content: `This Salesforce Flow has no screen inputs. Its logic, actions and variables were preserved in extensions.`,
          extensions: { salesforce: { kind: "flow", raw: root } },
        }),
      ]),
    );
  }
  const logicCollections = ["decisions", "assignments", "loops", "formulas", "waits", "transforms"];
  const actionsCollections = ["actionCalls", "recordUpdates", "recordCreates", "recordDeletes", "recordLookups", "subflows", "orchestrations", "customErrors", "apexPluginCalls"];
  const presentLogic = logicCollections.filter((key) => asArray(getValue(root, key)).length > 0);
  if (presentLogic.length > 0) {
    importerIssue(
      ctx,
      "salesforce-flow-logic-preserved",
      `Salesforce Flow logic (${presentLogic.join(", ")}) was preserved in extensions; recreate decisions/assignments with Crown flow stages or expressions.`,
      presentLogic.join(","),
    );
  }
  const presentActions = actionsCollections.filter((key) => asArray(getValue(root, key)).length > 0);
  if (presentActions.length > 0) {
    importerIssue(
      ctx,
      "salesforce-flow-actions-preserved",
      `Salesforce Flow actions (${presentActions.join(", ")}) were preserved in extensions and not executed.`,
      presentActions.join(","),
    );
  }
  const start = getValue(root, "start", "Start");
  if (start !== undefined) {
    importerIssue(ctx, "salesforce-flow-start-preserved", "Salesforce Flow start/trigger configuration was preserved in extensions; configure CrownForms access/flow entry separately.", "start");
  }
  const variables = asArray(getValue(root, "variables", "constants", "textTemplates")).filter(isRecord);
  if (variables.length > 0) {
    importerIssue(ctx, "salesforce-flow-variables-preserved", "Salesforce Flow variables/constants were preserved in extensions and not exposed as form questions.", "variables");
  }
  const scripts = getValue(root, "scripts", "customJavaScript", "script");
  if (scripts !== undefined) {
    importerIssue(ctx, "salesforce-script-preserved", "Salesforce Flow script/custom JavaScript was preserved in extensions and not executed.", "scripts");
  }
  const form = makeBaseForm({
    id: safeSlug(rawId, "salesforce-flow"),
    name: text(getValue(root, "label", "name", "masterLabel")) || title,
    title,
    ...(description ? { description } : {}),
    sections,
  });
  const result = finalizeImportedForm(ctx, form, { sourceId: rawId, sourceName: title, extensionKey: "salesforce" });
  const existingExtensions = isRecord(result.form.metadata?.extensions) ? result.form.metadata!.extensions! : {};
  const existing = isRecord(existingExtensions.salesforce) ? existingExtensions.salesforce : {};
  const preserved: Record<string, unknown> = {};
  for (const key of [...logicCollections, ...actionsCollections]) {
    const value = getValue(root, key);
    if (value !== undefined) preserved[key] = value;
  }
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      salesforce: {
        ...existing,
        kind: "flow",
        id: rawId,
        ...(text(getValue(root, "processType")) ? { processType: text(getValue(root, "processType")) } : {}),
        ...(getValue(root, "apiVersion") !== undefined ? { apiVersion: getValue(root, "apiVersion") } : {}),
        ...(start !== undefined ? { start } : {}),
        ...(variables.length > 0 ? { variables } : {}),
        ...(scripts !== undefined ? { scripts } : {}),
        ...preserved,
        raw: root,
      },
    },
  };
  const npsFields: Array<{ fieldKey: string; label?: string }> = [];
  const collectNps = (fields: FormField[]): void => {
    for (const field of fields) {
      const ext = field.extensions?.salesforce;
      if (isRecord(ext) && ext.nps === true) npsFields.push({ fieldKey: field.key, label: field.label });
      if (field.children?.length) collectNps(field.children);
    }
  };
  for (const section of result.form.sections) collectNps(section.fields);
  result.form = withSurveyNpsFields(result.form, npsFields);
  return result;
}

/* -------------------------------------------------------------------------- */
/* Salesforce OmniStudio OmniScript                                           */
/* -------------------------------------------------------------------------- */

interface OmniMappingContext {
  ctx: ImporterContext;
  usedKeys: Set<string>;
  sections: FormSection[];
  npsFields: Array<{ fieldKey: string; label?: string }>;
}

function omniProp(element: Record<string, unknown>, props: Record<string, unknown>, ...names: string[]): unknown {
  for (const name of names) {
    const value = getValue(props, name);
    if (value !== undefined) return value;
  }
  for (const name of names) {
    const value = getValue(element, name);
    if (value !== undefined) return value;
  }
  return undefined;
}

function mapOmniField(
  mapping: OmniMappingContext,
  element: Record<string, unknown>,
  key: string,
  path: string,
): FormField[] {
  const { ctx } = mapping;
  const props = asRecord(getValue(element, "propSetMap", "propSet", "properties", "props"));
  const rawType = text(getValue(element, "type", "elementType"));
  const type = canonicalType(rawType);
  const label =
    plainText(omniProp(element, props, "label", "title", "caption", "name")) ||
    `Question ${text(getValue(element, "name", "id")) || key}`;
  const hint = plainText(omniProp(element, props, "helpText", "help", "description", "tooltip", "subtitle")) || undefined;
  const placeholder = plainText(omniProp(element, props, "placeholder", "placeholderText")) || undefined;
  const required = bool(omniProp(element, props, "required", "isRequired", "mandatory"));
  const readOnly = bool(omniProp(element, props, "readOnly", "readonly"));
  const extension = {
    salesforce: {
      kind: "omniscriptElement",
      id: text(getValue(element, "name", "id")) || undefined,
      type: rawType,
      required,
      raw: element,
    },
  };
  const common: Partial<FormField> = {
    ...(hint ? { hint } : {}),
    ...(placeholder ? { placeholder } : {}),
    required,
    ...(readOnly ? { readOnly: true } : {}),
    extensions: extension,
  };
  const logic = omniProp(element, props, "visibility", "visibleIf", "rules", "ruleset", "conditions", "conditionalLogic");
  if (logic !== undefined) {
    importerIssue(
      ctx,
      "salesforce-logic-preserved",
      `Visibility/conditional logic on "${label}" was preserved in extensions; recreate it with Crown visibleWhen/requiredWhen.`,
      `${path}.logic`,
    );
  }
  const options = salesforceChoices(omniProp(element, props, "options", "choiceList", "choices", "picklistValues", "selectOptions"));
  const allowOther = bool(omniProp(element, props, "allowOther", "includeOther", "other"));
  const multiple = bool(omniProp(element, props, "multiple", "multiSelect", "allowMultiple", "isMultiSelect"));
  const nested = asArray(getValue(element, "elements", "children")).filter(isRecord);
  const min = finiteNumber(omniProp(element, props, "min", "minValue", "scaleMin"));
  const max = finiteNumber(omniProp(element, props, "max", "maxValue", "scaleMax"));
  const step = finiteNumber(omniProp(element, props, "step", "scaleStep"));

  if (["block", "group", "panel", "fieldset", "section"].includes(type)) {
    const children = nested.map((child, index) => {
      const childKey = makeFieldKey(text(getValue(child, "name", "id")) || `${key}_${index + 1}`, mapping.usedKeys, `${key}_${index + 1}`);
      return mapOmniField(mapping, child, childKey, `${path}.elements[${index}]`);
    }).flat();
    return [
      baseField(key, "group", label, {
        ...common,
        children,
        ...(children.length === 0 ? { content: label } : {}),
      }),
    ];
  }

  let field: FormField;
  if (["text", "textinput", "string"].includes(type)) {
    field = baseField(key, "text", label, common);
  } else if (["textarea", "largetextarea", "longtext", "textblock"].includes(type)) {
    field = type === "textblock"
      ? baseField(key, "static", label || "Information", { ...common, content: plainText(getValue(element, "text", "content", "html")) || label })
      : baseField(key, "textarea", label, common);
  } else if (type === "email") {
    field = baseField(key, "email", label, common);
  } else if (["telephone", "phone", "phonenumber", "tel"].includes(type)) {
    field = baseField(key, "phone", label, common);
  } else if (["url", "website", "link"].includes(type)) {
    field = baseField(key, "url", label, common);
  } else if (["number", "currency", "percent", "integer", "decimal", "money"].includes(type)) {
    field = baseField(key, "number", label, common);
  } else if (type === "date") {
    field = baseField(key, "date", label, common);
  } else if (["datetime", "dateandtime"].includes(type)) {
    field = baseField(key, "datetime", label, common);
  } else if (type === "time") {
    field = baseField(key, "time", label, common);
  } else if (["singleselect", "dropdown", "radio", "select", "picklist"].includes(type)) {
    const dropdown = type !== "radio";
    field = baseField(key, multiple ? "checkboxes" : dropdown ? "select" : "radio", label, {
      ...common,
      ...(multiple ? { multiple: true } : {}),
      options,
      ...(allowOther ? { allowOther: true } : {}),
    });
  } else if (["multiselect", "multipleselect", "checkboxes", "checkboxgroup", "checkboxset"].includes(type)) {
    field = baseField(key, "checkboxes", label, { ...common, multiple: true, options, ...(allowOther ? { allowOther: true } : {}) });
  } else if (["checkbox", "consent", "singlecheckbox"].includes(type)) {
    field = options.length > 0 ? baseField(key, "checkboxes", label, { ...common, multiple: true, options }) : baseField(key, "checkbox", label, common);
  } else if (["yesno", "boolean"].includes(type)) {
    field = baseField(key, "radio", label, {
      ...common,
      options: options.length > 0 ? options : [{ label: "Yes", value: "Yes" }, { label: "No", value: "No" }],
    });
  } else if (["file", "fileupload", "attachment", "upload"].includes(type)) {
    field = baseField(key, "file", label, { ...common, ...(multiple ? { multiple: true } : {}) });
  } else if (type === "image") {
    field = baseField(key, "image", label, common);
  } else if (type === "signature") {
    field = baseField(key, "signature", label, common);
  } else if (["range", "slider", "scale", "opinionscale", "linearseale", "linearscale"].includes(type)) {
    const rangeMin = min ?? (["opinionscale", "scale"].includes(type) ? 1 : 0);
    const rangeMax = max ?? 10;
    field = baseField(key, "range", label, {
      ...common,
      range: { min: rangeMin, max: Math.max(rangeMin + 1, rangeMax), step: Math.max(1, step ?? 1), showValue: true },
      validation: { min: rangeMin, max: Math.max(rangeMin + 1, rangeMax) },
    });
  } else if (["rating", "stars", "starrating"].includes(type)) {
    const maxRating = Math.max(2, Math.round(max ?? 5));
    field = baseField(key, "rating", label, { ...common, rating: { min: min ?? 1, max: maxRating, icon: "star" } });
  } else if (["nps", "netpromoterscore"].includes(type)) {
    field = baseField(key, "range", label, {
      ...common,
      range: { min: 0, max: 10, step: 1, showValue: true },
      validation: { min: 0, max: 10 },
      extensions: { ...extension, salesforce: { ...extension.salesforce, nps: true, raw: element } },
    });
  } else if (["matrix", "grid"].includes(type)) {
    let rows = salesforceMatrixChoices(omniProp(element, props, "rows", "rowLabels", "statements"));
    let columns = salesforceMatrixChoices(omniProp(element, props, "columns", "columnLabels", "scale", "options", "choices"));
    if (rows.length === 0) rows = options;
    if (columns.length === 0) {
      columns = [
        { label: "Yes", value: "yes" },
        { label: "No", value: "no" },
      ];
      importerIssue(ctx, "salesforce-omniscript-matrix-default-columns", `Matrix "${label}" did not include columns; Yes/No columns were used.`, path);
    }
    field = baseField(key, "matrix", label, { ...common, matrix: { rows, columns, multiple } });
  } else if (type === "address") {
    field = baseField(key, "address", label, common);
  } else if (["map", "location", "geolocation"].includes(type)) {
    field = baseField(key, "map", label, common);
  } else if (["ranking", "order"].includes(type)) {
    field = baseField(key, "ranking", label, { ...common, options });
  } else if (["payment", "product"].includes(type)) {
    const amount = finiteNumber(omniProp(element, props, "amount", "price"));
    const currency = text(omniProp(element, props, "currency")) || "GBP";
    field = baseField(key, "payment", label, {
      ...common,
      payment: {
        provider: text(omniProp(element, props, "provider")) || "sandbox",
        ...(amount !== undefined ? { amount } : {}),
        currency: currency.toUpperCase(),
        description: text(omniProp(element, props, "description")) || label,
      },
    });
  } else if (["headline", "static", "paragraph", "html", "heading", "divider"].includes(type)) {
    const html = typeof omniProp(element, props, "html", "content", "text") === "string" ? String(omniProp(element, props, "html", "content", "text")) : undefined;
    field = baseField(key, "static", label || "Information", { ...common, content: html?.trim() || label });
  } else if (["lookup", "typeahead", "search", "multiselectlookup"].includes(type)) {
    importerIssue(
      ctx,
      "salesforce-omniscript-lookup-preserved",
      `OmniScript lookup/type-ahead element "${label}" was mapped to ${options.length > 0 ? "a select" : "a text"} field; lookup metadata is preserved in extensions.`,
      path,
    );
    field = options.length > 0 ? baseField(key, "select", label, { ...common, options }) : baseField(key, "text", label, common);
  } else if (["approval", "approvalstep"].includes(type)) {
    importerIssue(
      ctx,
      "salesforce-approval-preserved",
      `OmniScript approval step "${label}" was preserved in extensions; configure equivalent approvals with CrownForms cases/actions.`,
      path,
    );
    field = baseField(key, "static", label || "Approval", {
      ...common,
      content: `Approval step: ${label}`,
    });
  } else if (
    ["setvalues", "remoteaction", "datamapper", "integrationprocedure", "aggregate", "formula", "calculation", "script", "omniscript", "ip", "documentsetvalue"].includes(type)
  ) {
    importerIssue(
      ctx,
      "salesforce-logic-preserved",
      `OmniScript ${rawType} element "${label}" was preserved as metadata; its logic was not converted automatically.`,
      path,
    );
    field = baseField(key, "calculated", label, { ...common, hidden: true });
  } else {
    importerIssue(
      ctx,
      "salesforce-omniscript-element-unmapped",
      `OmniScript element type "${rawType || "unknown"}" on "${label}" is not mapped natively; converted to text with raw payload preserved.`,
      path,
    );
    field = baseField(key, "text", label, common);
  }
  const validation = mapSalesforceChoicesValidation({ ...element, ...props }, field);
  if (validation) field.validation = { ...(field.validation ?? {}), ...validation };
  const defaultValue = omniProp(element, props, "defaultValue", "value", "default");
  if (defaultValue !== undefined && defaultValue !== null && typeof defaultValue !== "object" && field.defaultValue === undefined) {
    field.defaultValue = defaultValue;
  }
  const ext = field.extensions?.salesforce;
  if (isRecord(ext) && ext.nps === true) mapping.npsFields.push({ fieldKey: field.key, label: field.label });
  return [field];
}

function convertSalesforceOmniScript(
  root: Record<string, unknown>,
  ctx: ImporterContext,
): ConversionResult<FormDefinition> {
  const rawId = text(getValue(root, "omniProcessId", "id", "key", "name")) || "salesforce-omniscript";
  const title =
    plainText(getValue(root, "label", "title", "name", "omniProcessName")) ||
    "Imported Salesforce OmniScript";
  const description = plainText(getValue(root, "description", "subtitle")) || undefined;
  const rawElements = asArray(getValue(root, "elements", "omniProcessElements")).filter(isRecord);
  const usedKeys = new Set<string>();
  const mapping: OmniMappingContext = { ctx, usedKeys, sections: [], npsFields: [] };
  const defaultFields: FormField[] = [];
  const mapChildren = (elements: Record<string, unknown>[], parentPath: string): FormField[] => {
    const fields: FormField[] = [];
    for (const [index, element] of elements.entries()) {
      const type = canonicalType(getValue(element, "type"));
      const elementKey = makeFieldKey(
        text(getValue(element, "name", "id")) || `element_${index + 1}`,
        usedKeys,
        `element_${index + 1}`,
      );
      if (["step", "page"].includes(type)) {
        const stepLabel = plainText(getValue(element, "label", "title", "name")) || `Step ${mapping.sections.length + 1}`;
        const stepDescription = plainText(getValue(element, "description", "helpText")) || undefined;
        const stepName = text(getValue(element, "name", "id")) || `step_${mapping.sections.length + 1}`;
        const children = asArray(getValue(element, "elements", "children")).filter(isRecord);
        const stepFields = mapChildren(children, `${parentPath}[${index}].elements`);
        mapping.sections.push(
          makeSection(safeSlug(stepName, `step-${mapping.sections.length + 1}`), stepLabel, stepFields, {
            ...(stepDescription ? { description: stepDescription } : {}),
          }),
        );
        continue;
      }
      fields.push(...mapOmniField(mapping, element, elementKey, `${parentPath}[${index}]`));
    }
    return fields;
  };
  defaultFields.push(...mapChildren(rawElements, "elements"));
  if (mapping.sections.length === 0) {
    mapping.sections.push(makeSection("questions", "Questions", defaultFields));
  } else if (defaultFields.length > 0) {
    mapping.sections[0]!.fields.unshift(...defaultFields);
  }
  if (mapping.sections.every((section) => section.fields.length === 0)) {
    importerIssue(ctx, "salesforce-omniscript-no-elements", "Salesforce OmniScript export did not include any importable elements.");
  }
  const rootScript = getValue(root, "script", "customJavaScript", "calculationProcedure", "customScript");
  if (rootScript !== undefined) {
    importerIssue(ctx, "salesforce-script-preserved", "Salesforce OmniScript script/custom JavaScript was preserved in extensions and not executed.", "script");
  }
  if (getValue(root, "approval", "approvalSteps") !== undefined) {
    importerIssue(ctx, "salesforce-approval-preserved", "Salesforce OmniScript approval configuration was preserved in extensions.", "approval");
  }
  const form = makeBaseForm({
    id: safeSlug(rawId, "salesforce-omniscript"),
    name: text(getValue(root, "label", "name", "title")) || title,
    title,
    ...(description ? { description } : {}),
    sections: mapping.sections,
  });
  const result = finalizeImportedForm(ctx, form, { sourceId: rawId, sourceName: title, extensionKey: "salesforce" });
  const existingExtensions = isRecord(result.form.metadata?.extensions) ? result.form.metadata!.extensions! : {};
  const existing = isRecord(existingExtensions.salesforce) ? existingExtensions.salesforce : {};
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      salesforce: {
        ...existing,
        kind: "omniscript",
        id: rawId,
        ...(text(getValue(root, "omniProcessType", "type")) ? { omniProcessType: text(getValue(root, "omniProcessType", "type")) } : {}),
        ...(getValue(root, "subType", "omniProcessSubType") !== undefined ? { subType: getValue(root, "subType", "omniProcessSubType") } : {}),
        ...(rootScript !== undefined ? { script: rootScript } : {}),
        ...(getValue(root, "approval", "approvalSteps") !== undefined ? { approval: getValue(root, "approval", "approvalSteps") } : {}),
        rawElements,
        raw: root,
      },
    },
  };
  result.form = withSurveyNpsFields(result.form, mapping.npsFields);
  return result;
}

export function convertSalesforce(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("salesforce", options);
  const detected = salesforceRoot(input);
  if (!detected) {
    throw new Error("Salesforce imports must be a Flow JSON export (screens/variables/start) or an OmniStudio OmniScript JSON export (elements).");
  }
  return detected.kind === "flow"
    ? convertSalesforceFlow(detected.root, ctx)
    : convertSalesforceOmniScript(detected.root, ctx);
}
