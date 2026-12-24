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
  return text(value).toLowerCase().replace(/[\s_-]+/g, "");
}

const SERVICENOW_NUMERIC_TYPES: Record<string, string> = {
  "1": "single_line_text",
  "2": "multi_line_text",
  "3": "multiple_choice",
  "4": "numeric_scale",
  "5": "select_box",
  "6": "multi_select",
  "7": "checkbox",
  "8": "reference",
  "9": "date",
  "10": "date_time",
  "11": "label",
  "12": "break",
  "13": "masked",
  "15": "container_start",
  "16": "container_split",
  "17": "container_end",
  "19": "attachment",
  "20": "url",
  "21": "email",
  "22": "ip_address",
  "25": "requested_for",
};

const SERVICENOW_EXCLUSIVE_TYPES = new Set([
  "singlelinetext",
  "multilinetext",
  "selectbox",
  "numericscale",
  "containerstart",
  "containersplit",
  "containerend",
  "reference",
  "requestedfor",
  "richtextlabel",
  "itemoptionnew",
  "break",
]);

function servicenowVariables(root: Record<string, unknown>): Record<string, unknown>[] {
  return asArray(getValue(root, "variables", "item_option_new", "itemOptionNew", "questions", "fields")).filter(isRecord);
}

function servicenowRoot(input: unknown): { root: Record<string, unknown>; kind: "catalogItem" | "flow" } | null {
  let candidate: unknown = input;
  if (isRecord(candidate) && isRecord(candidate.catalogItem)) candidate = candidate.catalogItem;
  else if (isRecord(candidate) && isRecord(candidate.catalog_item)) candidate = candidate.catalog_item;
  else if (isRecord(candidate) && isRecord(candidate.result)) candidate = candidate.result;
  else if (isRecord(candidate) && isRecord(candidate.data)) candidate = candidate.data;
  if (isRecord(candidate) && isRecord(candidate.flow) && Array.isArray(asRecord(candidate.flow).actions)) {
    candidate = candidate.flow;
  }
  if (!isRecord(candidate)) return null;
  const variables = servicenowVariables(candidate);
  const hasSysIdentity =
    getValue(candidate, "sys_id", "sysId", "table", "short_description", "shortDescription") !== undefined ||
    candidate.catalog_item !== undefined ||
    candidate.item_option_new !== undefined ||
    candidate.itemOptionNew !== undefined;
  const rawFlowActions = getValue(candidate, "actions", "flowActions");
  const hasFlowActions = Array.isArray(rawFlowActions) && rawFlowActions.length > 0;
  const hasFlowMarker = ["trigger", "triggers", "triggerType", "trigger_type", "stages", "flow", "flowDesigner"].some(
    (key) => getValue(candidate, key) !== undefined,
  );
  if (hasFlowActions && hasFlowMarker) return { root: candidate, kind: "flow" };
  if (Array.isArray(rawFlowActions) && getValue(candidate, "flowDesigner") !== undefined) {
    return { root: candidate, kind: "flow" };
  }
  if (variables.length > 0) {
    if (hasSysIdentity) return { root: candidate, kind: "catalogItem" };
    const hasServiceNowType = variables.some((variable) => {
      const rawType = getValue(variable, "type", "question_type", "questionType", "field_type");
      const numeric = SERVICENOW_NUMERIC_TYPES[text(rawType)];
      const canonical = canonicalType(rawType);
      return Boolean(numeric && SERVICENOW_EXCLUSIVE_TYPES.has(canonicalType(numeric))) || SERVICENOW_EXCLUSIVE_TYPES.has(canonical);
    });
    if (hasServiceNowType) return { root: candidate, kind: "catalogItem" };
  }
  return null;
}

export function looksLikeServiceNow(value: unknown): boolean {
  return servicenowRoot(value) !== null;
}

function servicenowChoices(raw: unknown): FormChoice[] {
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
    const value = text(getValue(item, "value", "id", "name")) || plainText(getValue(item, "label", "text", "title"));
    const label = plainText(getValue(item, "label", "text", "title", "name")) || value;
    if (!value && !label) continue;
    choices.push({ label: label || value, value: value || label });
  }
  return choices;
}

function servicenowVariableType(variable: Record<string, unknown>): string {
  const raw = getValue(variable, "type", "question_type", "questionType", "field_type", "fieldType");
  const numeric = SERVICENOW_NUMERIC_TYPES[text(raw)];
  const canonical = canonicalType(raw);
  const aliases: Record<string, string> = {
    string: "singlelinetext",
    text: "singlelinetext",
    textbox: "singlelinetext",
    textarea: "multilinetext",
    radio: "multiplechoice",
    dropdown: "selectbox",
    select: "selectbox",
    checkboxes: "multiselect",
    boolean: "checkbox",
    file: "attachment",
    fileupload: "attachment",
    datetime: "datetime",
    dateandtime: "datetime",
    scale: "numericscale",
    slider: "numericscale",
    richtextlabel: "label",
    divider: "break",
    password: "masked",
    phone: "phone",
    telephone: "phone",
    number: "number",
    integer: "number",
    decimal: "number",
  };
  return aliases[canonical] ?? (numeric ? canonicalType(numeric) : canonical);
}

function mapServiceNowVariable(
  ctx: ImporterContext,
  variable: Record<string, unknown>,
  key: string,
  path: string,
): FormField {
  const type = servicenowVariableType(variable);
  const rawType = getValue(variable, "type", "question_type", "questionType", "field_type", "fieldType");
  const label =
    plainText(getValue(variable, "question_text", "questionText", "label", "title", "short_description", "shortDescription", "name")) ||
    `Question ${text(getValue(variable, "name", "sys_id", "id")) || key}`;
  const hint = plainText(getValue(variable, "help_text", "helpText", "hint", "description", "instructions")) || undefined;
  const placeholder = plainText(getValue(variable, "placeholder", "placeholderText")) || undefined;
  const required = bool(getValue(variable, "mandatory", "required", "isRequired"));
  const readOnly = bool(getValue(variable, "read_only", "readOnly", "readonly"));
  const extension = {
    servicenow: {
      id: text(getValue(variable, "sys_id", "sysId", "id", "name")) || undefined,
      name: text(getValue(variable, "name")) || undefined,
      type: text(rawType),
      required,
      raw: variable,
    },
  };
  const common: Partial<FormField> = {
    ...(hint ? { hint } : {}),
    ...(placeholder ? { placeholder } : {}),
    required,
    ...(readOnly ? { readOnly: true } : {}),
    extensions: extension,
  };
  const conditional = getValue(variable, "conditions", "visibility", "visible_when", "visibleWhen", "ui_policy", "uiPolicy");
  if (conditional !== undefined) {
    importerIssue(
      ctx,
      "servicenow-logic-preserved",
      `Conditional logic on "${label}" was preserved in extensions; recreate it with Crown visibleWhen/requiredWhen.`,
      `${path}.logic`,
    );
  }
  const options = servicenowChoices(getValue(variable, "choices", "options", "choice_list", "choiceList", "choice_options"));
  const allowOther = bool(getValue(variable, "include_none", "includeNone", "allow_other", "allowOther"));
  const validation: FormValidation = {};
  const min = finiteNumber(getValue(variable, "min", "min_value", "minValue", "scale_min", "scaleMin"));
  const max = finiteNumber(getValue(variable, "max", "max_value", "maxValue", "scale_max", "scaleMax"));
  const minLength = finiteNumber(getValue(variable, "min_length", "minLength"));
  const maxLength = finiteNumber(getValue(variable, "max_length", "maxLength"));
  const pattern = text(getValue(variable, "pattern", "regex"));
  const maxFiles = finiteNumber(getValue(variable, "max_files", "maxFiles"));
  const maxSize = finiteNumber(getValue(variable, "max_size", "maxSize", "max_file_size", "maxFileSize"));
  const accept = asArray(getValue(variable, "accept", "allowed_types", "allowedTypes", "file_types"))
    .map((item) => text(item))
    .filter(Boolean);

  let field: FormField;
  switch (type) {
    case "singlelinetext":
      field = baseField(key, "text", label, common);
      break;
    case "multilinetext":
      field = baseField(key, "textarea", label, common);
      break;
    case "email":
      field = baseField(key, "email", label, common);
      break;
    case "phone":
      field = baseField(key, "phone", label, common);
      break;
    case "url":
      field = baseField(key, "url", label, common);
      break;
    case "number":
      field = baseField(key, "number", label, common);
      break;
    case "date":
      field = baseField(key, "date", label, common);
      break;
    case "datetime":
      field = baseField(key, "datetime", label, common);
      break;
    case "time":
      field = baseField(key, "time", label, common);
      break;
    case "multiplechoice":
      field = baseField(key, "radio", label, { ...common, options, ...(allowOther ? { allowOther: true } : {}) });
      break;
    case "selectbox":
      field = baseField(key, "select", label, { ...common, options, ...(allowOther ? { allowOther: true } : {}) });
      break;
    case "multiselect":
      field = baseField(key, "checkboxes", label, { ...common, multiple: true, options, ...(allowOther ? { allowOther: true } : {}) });
      break;
    case "checkbox":
      field = baseField(key, "checkbox", label, common);
      break;
    case "reference":
    case "requestedfor": {
      importerIssue(
        ctx,
        "servicenow-reference-preserved",
        `ServiceNow reference variable "${label}" was mapped to ${options.length > 0 ? "a select" : "a text"} field; reference table/query metadata is preserved in extensions.`,
        path,
      );
      field = options.length > 0
        ? baseField(key, "select", label, { ...common, options })
        : baseField(key, "text", label, common);
      break;
    }
    case "numericscale": {
      const scaleMin = min ?? 1;
      const scaleMax = max ?? 10;
      field = baseField(key, "range", label, {
        ...common,
        range: { min: scaleMin, max: Math.max(scaleMin + 1, scaleMax), step: Math.max(1, finiteNumber(getValue(variable, "step", "scale_step", "scaleStep")) ?? 1), showValue: true },
        validation: { min: scaleMin, max: Math.max(scaleMin + 1, scaleMax) },
      });
      break;
    }
    case "rating": {
      const maxRating = Math.max(2, Math.round(max ?? 5));
      field = baseField(key, "rating", label, {
        ...common,
        rating: { min: min ?? 1, max: maxRating, icon: "star" },
      });
      break;
    }
    case "attachment":
      field = baseField(key, "file", label, {
        ...common,
        ...(bool(getValue(variable, "multiple", "allow_multiple", "allowMultiple")) ? { multiple: true } : {}),
        ...(accept.length > 0 ? { validation: { accept } } : {}),
      });
      break;
    case "image":
      field = baseField(key, "image", label, common);
      break;
    case "signature":
      field = baseField(key, "signature", label, common);
      break;
    case "masked":
      field = baseField(key, "password", label, common);
      break;
    case "label":
      field = baseField(key, "static", label || "Information", {
        ...common,
        content: typeof getValue(variable, "label", "question_text", "questionText") === "string" ? String(getValue(variable, "label", "question_text", "questionText")) : label,
      });
      break;
    case "break":
      field = baseField(key, "divider", label || "Divider", common);
      break;
    case "ipaddress":
      importerIssue(ctx, "servicenow-variable-type-approximated", `ServiceNow IP address variable "${label}" was mapped to text.`, path);
      field = baseField(key, "text", label, common);
      break;
    case "containerstart":
    case "containersplit":
    case "containerend":
      // Handled by the container walker; return a group placeholder for direct calls.
      field = baseField(key, "group", label || "Section", { ...common, children: [] });
      break;
    default: {
      importerIssue(
        ctx,
        "servicenow-variable-type-unmapped",
        `ServiceNow variable type "${text(rawType) || "unknown"}" on "${label}" is not mapped natively; converted to text with raw payload preserved.`,
        path,
      );
      field = baseField(key, "text", label, common);
      break;
    }
  }
  if (["number", "range", "rating"].includes(field.type)) {
    if (min !== undefined) validation.min = min;
    if (max !== undefined) validation.max = max;
  }
  if (["text", "textarea", "email", "phone", "url"].includes(field.type)) {
    if (minLength !== undefined) validation.minLength = Math.max(0, Math.round(minLength));
    if (maxLength !== undefined) validation.maxLength = Math.max(0, Math.round(maxLength));
  }
  if (pattern && field.type === "text") validation.pattern = pattern;
  if (field.type === "file") {
    if (maxFiles !== undefined) validation.maxFiles = Math.max(1, Math.round(maxFiles));
    if (maxSize !== undefined) validation.maxFileSizeMb = Math.max(1, Math.round(maxSize > 1024 * 1024 ? maxSize / (1024 * 1024) : maxSize));
  }
  if (Object.keys(validation).length > 0) field.validation = { ...(field.validation ?? {}), ...validation };
  const defaultValue = getValue(variable, "default_value", "defaultValue", "default");
  if (defaultValue !== undefined && defaultValue !== null && typeof defaultValue !== "object" && field.defaultValue === undefined) {
    field.defaultValue = defaultValue;
  }
  return field;
}

function convertServiceNowFlow(
  root: Record<string, unknown>,
  formId: string,
  title: string,
  description: string | undefined,
  ctx: ImporterContext,
): ConversionResult<FormDefinition> {
  const actions = asArray(getValue(root, "actions", "flowActions")).filter(isRecord);
  const triggerRaw = getValue(root, "triggers", "trigger");
  const triggers = (Array.isArray(triggerRaw) ? triggerRaw : isRecord(triggerRaw) ? [triggerRaw] : []).filter(isRecord);
  const stages = asArray(getValue(root, "stages", "flowStages")).filter(isRecord);
  importerIssue(
    ctx,
    "servicenow-flow-import-preserved",
    "ServiceNow Flow Designer export was preserved as metadata; flow actions, triggers and stages are not rendered as form questions automatically.",
    "actions",
  );
  if (actions.some((action) => /script/i.test(text(getValue(action, "type", "actionType", "name"))))) {
    importerIssue(ctx, "servicenow-scripts-preserved", "ServiceNow flow script actions were preserved in extensions and not executed.", "actions");
  }
  const fields: FormField[] = [
    baseField("servicenowFlow", "static", title, {
      content: `This ServiceNow Flow (${actions.length} action${actions.length === 1 ? "" : "s"}, ${triggers.length} trigger${triggers.length === 1 ? "" : "s"}, ${stages.length} stage${stages.length === 1 ? "" : "s"}) was imported as metadata. Recreate its steps as CrownForms stages or flow actions.`,
      extensions: { servicenow: { kind: "flow", raw: root } },
    }),
  ];
  const form = makeBaseForm({
    id: safeSlug(formId || text(getValue(root, "sys_id", "sysId", "id")) || "servicenow-flow", "servicenow-flow"),
    name: title,
    title,
    ...(description ? { description } : {}),
    sections: [makeSection("flow", "Flow", fields)],
  });
  const result = finalizeImportedForm(ctx, form, { sourceId: formId || title, sourceName: title, extensionKey: "servicenow" });
  const existingExtensions = isRecord(result.form.metadata?.extensions) ? result.form.metadata!.extensions! : {};
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      servicenow: {
        kind: "flow",
        sysId: formId || undefined,
        actions,
        triggers,
        stages,
        raw: root,
      },
    },
  };
  return result;
}

export function convertServiceNow(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("servicenow", options);
  const detected = servicenowRoot(input);
  if (!detected) {
    throw new Error("ServiceNow imports must be a catalog item JSON export with variables (or a Flow Designer JSON export with actions).");
  }
  const { root, kind } = detected;
  const formId = text(getValue(root, "sys_id", "sysId", "id", "name")) || "servicenow-form";
  const title =
    plainText(getValue(root, "title", "name", "short_description", "shortDescription", "label")) ||
    "Imported ServiceNow form";
  const description = plainText(getValue(root, "description", "short_description", "shortDescription")) || undefined;
  if (kind === "flow") return convertServiceNowFlow(root, formId, title, description, ctx);

  const variables = servicenowVariables(root);
  const usedKeys = new Set<string>();
  const ordered = variables
    .map((variable, index) => ({
      variable,
      index,
      order: finiteNumber(getValue(variable, "order", "orderindex", "sequence", "position")),
    }))
    .sort((a, b) => {
      if (a.order !== undefined && b.order !== undefined && a.order !== b.order) return a.order - b.order;
      if (a.order !== undefined && b.order === undefined) return -1;
      if (a.order === undefined && b.order !== undefined) return 1;
      return a.index - b.index;
    })
    .map((entry) => entry.variable);

  const fields: FormField[] = [];
  const stack: FormField[][] = [fields];
  for (const [index, variable] of ordered.entries()) {
    const type = servicenowVariableType(variable);
    const rawName = text(getValue(variable, "name", "sys_id", "sysId", "id"));
    const key = makeFieldKey(rawName || `variable_${index + 1}`, usedKeys, `variable_${index + 1}`);
    const path = `variables[${rawName || index}]`;
    if (type === "containerstart") {
      const label = plainText(getValue(variable, "question_text", "questionText", "label", "title", "name")) || "Section";
      const group = baseField(key, "group", label, {
        children: [],
        extensions: { servicenow: { id: rawName || undefined, type: "container_start", raw: variable } },
      });
      stack[stack.length - 1]!.push(group);
      stack.push(group.children!);
      continue;
    }
    if (type === "containersplit" || type === "containerend") {
      if (type === "containersplit") {
        importerIssue(
          ctx,
          "servicenow-container-split-preserved",
          "ServiceNow container_split layout was preserved in extensions; fields were flattened within the surrounding group.",
          path,
        );
      }
      if (stack.length > 1) stack.pop();
      continue;
    }
    const field = mapServiceNowVariable(ctx, variable, key, path);
    stack[stack.length - 1]!.push(field);
  }
  if (variables.length === 0) {
    importerIssue(ctx, "servicenow-no-variables", "ServiceNow catalog item did not include any variables.");
  }
  const sections: FormSection[] = [makeSection("variables", "Request details", fields)];
  const scripts = asArray(getValue(root, "client_scripts", "clientScripts", "scripts")).filter(isRecord);
  if (scripts.length > 0) {
    importerIssue(ctx, "servicenow-scripts-preserved", "ServiceNow client/UI scripts were preserved in extensions and not executed.", "client_scripts");
  }
  const uiPolicies = asArray(getValue(root, "ui_policies", "uiPolicies", "catalog_ui_policy", "catalogUiPolicy")).filter(isRecord);
  if (uiPolicies.length > 0) {
    importerIssue(ctx, "servicenow-ui-policies-preserved", "ServiceNow catalog UI policies were preserved in extensions; recreate visibility/required rules with Crown expressions.", "ui_policies");
  }
  const approvals = asArray(getValue(root, "approvals", "approval", "approval_rules", "approvalRules")).filter(isRecord);
  if (approvals.length > 0) {
    importerIssue(ctx, "servicenow-approvals-preserved", "ServiceNow approval definitions were preserved in extensions; configure CrownForms cases/actions separately.", "approvals");
  }
  const workflow = getValue(root, "workflow", "flows", "playbook", "flowDesigner");
  if (workflow !== undefined) {
    importerIssue(ctx, "servicenow-workflow-preserved", "ServiceNow workflow/flow references were preserved in extensions and not executed.", "workflow");
  }
  const form = makeBaseForm({
    id: safeSlug(formId, "servicenow-form"),
    name: text(getValue(root, "title", "name", "short_description", "shortDescription")) || title,
    title,
    ...(description ? { description } : {}),
    sections,
  });
  const result = finalizeImportedForm(ctx, form, { sourceId: formId, sourceName: title, extensionKey: "servicenow" });
  const existingExtensions = isRecord(result.form.metadata?.extensions) ? result.form.metadata!.extensions! : {};
  const existing = isRecord(existingExtensions.servicenow) ? existingExtensions.servicenow : {};
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      servicenow: {
        ...existing,
        kind: "catalogItem",
        sysId: formId,
        ...(text(getValue(root, "table", "table_name", "tableName")) ? { table: text(getValue(root, "table", "table_name", "tableName")) } : {}),
        ...(text(getValue(root, "category", "category_name", "categoryName")) ? { category: text(getValue(root, "category", "category_name", "categoryName")) } : {}),
        ...(scripts.length > 0 ? { clientScripts: scripts } : {}),
        ...(uiPolicies.length > 0 ? { uiPolicies } : {}),
        ...(approvals.length > 0 ? { approvals } : {}),
        ...(workflow !== undefined ? { workflow } : {}),
        rawVariables: variables,
        raw: root,
      },
    },
  };
  return result;
}
