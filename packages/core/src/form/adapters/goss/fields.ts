import type { ConversionIssue, FormField, FormValidation } from "../../model/types";
import type { ScriptPlan, ScriptTrigger } from "../../script";
import {
  ACCORDION_TYPES,
  HTML_TEMPLATE_TYPES,
  LOCATION_TYPES,
  SKIPPED_TYPES,
  boolValue,
  buildChoiceValidation,
  buildValidation,
  extractPattern,
  firstStringValue,
  formatIncludesTime,
  numberValue,
  parseOptions,
  propValue,
  stringValue,
  type GossActions,
  type GossField,
} from "./model";
import { planGossScript } from "./script";

const FIELD_SCRIPT_PROPERTIES: Array<[string, ScriptTrigger]> = [
  ["VALFUNC", "validate"],
  ["DEFFUNC", "load"],
  ["SCRIPT", "click"],
  ["BACKFUNCTION", "click"],
  ["NEXTFUNCTION", "click"],
  ["ERRMSGFUNC", "validate"],
  ["OPTIONSFUNC", "load"],
  ["CONDFUNCTION", "load"],
  ["CHANGING", "change"],
  ["ONCHANGE", "change"],
];

export interface GossFieldConversionContext {
  issues: ConversionIssue[];
  actions: GossActions;
  skippedTypes: Set<string>;
  keys: Map<GossField, string>;
  visibility: Map<string, string>;
  requiredRules: Map<string, string>;
  readOnlyRules: Map<string, string>;
  fieldHandlersUnsupported: WeakMap<GossField, string>;
  resolveField: (rawName: string) => string;
  checkboxValues: Map<string, string>;
  fieldScripts: WeakMap<GossField, ScriptPlan[]>;
  registerScript: (plan: ScriptPlan, field: GossField) => void;
}

function convertFieldInner(field: GossField, pageName: string, context: GossFieldConversionContext): FormField | null {
  const { issues, actions, skippedTypes, keys, visibility, requiredRules, readOnlyRules, fieldHandlersUnsupported } = context;
  const props = field.PROPERTIES ?? {};
  const rawName = stringValue(field.NAME) ?? stringValue(field.ID) ?? keys.get(field) ?? "field";
  const key = keys.get(field)!;
  const path = `${pageName}.${rawName}`;
  const typeName = (field.TYPENAME ?? "UNKNOWN").toUpperCase();
  const label = stringValue(propValue(props, "LABEL")) ?? "";
  const visibleWhen = visibility.get(key);

  // Parse every script-like field property with Acorn into a FormApi plan.
  // Parsing never executes vendor JavaScript; parse failures are reported
  // without changing the existing warnings for VALFUNC/DEFFUNC/SCRIPTBUTTON.
  for (const [propertyName, trigger] of FIELD_SCRIPT_PROPERTIES) {
    const scriptSource = stringValue(propValue(props, propertyName));
    if (!scriptSource || scriptSource.trim() === "") continue;
    const plan = planGossScript(scriptSource, {
      trigger,
      scriptName: propertyName,
      fieldKey: key,
      path: `${path}.${propertyName}`,
      resolveField: context.resolveField,
      checkboxValues: context.checkboxValues,
    });
    context.registerScript(plan, field);
    if (plan.issues.length > 0) {
      issues.push({
        severity: "warning",
        code: "goss-script-parse-error",
        message: `GOSS ${propertyName} script on "${rawName}" could not be parsed and was preserved as metadata: ${plan.issues[0]!.message}`,
        path: `${path}.${propertyName}`,
      });
    }
  }

  if (typeName === "ACTIONMESSAGE") {
    const message = stringValue(propValue(props, "MESSAGE"));
    if (message) actions.messages.push(message);
    actions.skipped.push({ page: pageName, name: rawName, type: typeName, raw: field });
    return null;
  }
  if (typeName === "ACTIONEMAIL") {
    actions.emails.push({
      to: propValue(props, "TO"),
      from: propValue(props, "FROM"),
      cc: propValue(props, "CC"),
      bcc: propValue(props, "BCC"),
      subject: propValue(props, "SUBJECT"),
      body: propValue(props, "BODY"),
    });
    actions.skipped.push({ page: pageName, name: rawName, type: typeName, raw: field });
    return null;
  }
  if (SKIPPED_TYPES.has(typeName) || typeName.startsWith("ACTION")) {
    actions.skipped.push({ page: pageName, name: rawName, type: typeName, raw: field });
    return null;
  }
  if (typeName === "TIMER") {
    // Timers are runtime widgets with no value; keep their configuration in metadata only.
    actions.skipped.push({ page: pageName, name: rawName, type: typeName, raw: field });
    return null;
  }
  if (ACCORDION_TYPES.has(typeName)) {
    const children = (field.CONTAINEDFIELDS ?? [])
      .map((child) => convertField(child, pageName, context))
      .filter((child): child is FormField => child !== null);
    const layout: FormField["layout"] = { displayStyle: "accordion" };
    if (propValue(props, "SHOWLABEL") === false) layout.labelPosition = "hidden";
    if (children.length > 0) {
      return {
        key,
        type: "group",
        label,
        children,
        ...(visibleWhen ? { visibleWhen } : {}),
        layout,
        extensions: { goss: { type: typeName, id: field.ID, sourceName: rawName, properties: props } },
      };
    }
    if ((typeName === "CHECKGROUPACCORDION" || typeName === "RADIOGROUPACCORDION") && propValue(props, "OPTIONS") !== undefined) {
      const { choices } = parseOptions(propValue(props, "OPTIONS"), rawName, issues, `${path}.OPTIONS`);
      if (choices.length > 0) {
        const isCheck = typeName === "CHECKGROUPACCORDION";
        const validation: FormValidation = {};
        const message = stringValue(propValue(props, "ERRMSG"));
        const minRequired = numberValue(propValue(props, "MINREQUIRED"));
        const maxRequired = numberValue(propValue(props, "MAXREQUIRED"));
        if (minRequired !== undefined && minRequired > 0) {
          validation.minSelected = minRequired;
          if (message) validation.minSelectedMessage = message;
        }
        if (maxRequired !== undefined && maxRequired > 0) {
          validation.maxSelected = maxRequired;
          if (message) validation.maxSelectedMessage = message;
        }
        const required = boolValue(propValue(props, "CHECKREQUIRED")) === true || boolValue(propValue(props, "REQUIRED")) === true;
        return {
          key,
          type: isCheck ? "checkboxes" : "radio",
          label,
          options: choices,
          ...(visibleWhen ? { visibleWhen } : {}),
          ...(required ? { required: true } : {}),
          ...(Object.keys(validation).length ? { validation } : {}),
          layout,
          extensions: { goss: { type: typeName, id: field.ID, sourceName: rawName, rawOptions: propValue(props, "OPTIONS"), properties: props } },
        };
      }
    }
    if (!label.trim()) return null;
    return {
      key,
      type: "heading",
      label,
      ...(visibleWhen ? { visibleWhen } : {}),
      layout,
      extensions: { goss: { type: typeName, id: field.ID, sourceName: rawName, properties: props } },
    };
  }
  if (typeName === "VERT" || typeName === "HORZ" || field.ISCONTAINERFIELD) {
    const children = (field.CONTAINEDFIELDS ?? [])
      .map((child) => convertField(child, pageName, context))
      .filter((child): child is FormField => child !== null);
    if (children.length === 0) {
      if (!label.trim()) return null;
      return {
        key,
        type: "heading",
        label,
        ...(visibleWhen ? { visibleWhen } : {}),
        extensions: { goss: { type: typeName, id: field.ID, sourceName: rawName } },
      };
    }
    const group: FormField = {
      key,
      type: "group",
      label,
      children,
      ...(visibleWhen ? { visibleWhen } : {}),
      extensions: { goss: { type: typeName, id: field.ID, sourceName: rawName } },
    };
    if (propValue(props, "SHOWLABEL") === false) group.layout = { labelPosition: "hidden" };
    return group;
  }

  const commonExtras: Record<string, unknown> = { type: typeName, id: field.ID, sourceName: rawName };
  const valueFunc = stringValue(propValue(props, "VALFUNC"));
  const defaultFunc = stringValue(propValue(props, "DEFFUNC"));
  if (valueFunc && valueFunc.trim() !== "") {
    issues.push({ severity: "warning", code: "goss-validation-script", message: `GOSS validation script on "${rawName}" is not translated and is preserved in extensions.`, path });
    commonExtras["valfunc"] = valueFunc;
  }
  if (defaultFunc && defaultFunc.trim() !== "") {
    issues.push({ severity: "warning", code: "goss-script-unsupported", message: `GOSS script on "${rawName}" is not translated and is preserved in extensions.`, path });
    commonExtras["deffunc"] = defaultFunc;
  }
  if (fieldHandlersUnsupported.has(field)) commonExtras["handlerUnsupported"] = fieldHandlersUnsupported.get(field);
  const base: FormField = {
    key,
    type: "unknown",
    label,
    ...(visibleWhen ? { visibleWhen } : {}),
  };
  if (propValue(props, "SHOWLABEL") === false) base.layout = { labelPosition: "hidden" };
  if (propValue(props, "READONLY") === true) base.readOnly = true;
  const required = boolValue(propValue(props, "CHECKREQUIRED")) === true || boolValue(propValue(props, "REQUIRED")) === true;
  if (required) base.required = true;
  const requiredWhen = requiredRules.get(key);
  if (requiredWhen) {
    if (requiredWhen.trim() === "true") base.required = true;
    else base.requiredWhen = requiredWhen;
  }
  const readOnlyWhen = readOnlyRules.get(key);
  if (readOnlyWhen) {
    if (readOnlyWhen.trim() === "true") base.readOnly = true;
    else base.readOnlyWhen = readOnlyWhen;
  }
  const errorMessage = stringValue(propValue(props, "ERRMSG"));
  if ((required || requiredWhen) && errorMessage) base.requiredMessage = errorMessage;
  const hint = stringValue(propValue(props, "HELPTEXT")) ?? stringValue(propValue(props, "HINT"));
  if (hint) base.hint = hint;

  const guidanceText = stringValue(propValue(props, "TEXT"));
  if (typeName === "GUIDANCETEXT") {
    const allowHtml = boolValue(propValue(props, "ALLOWHTML")) === true;
    return {
      ...base,
      type: allowHtml ? "html" : "static",
      content: guidanceText ?? "",
      extensions: { goss: { ...commonExtras, show: propValue(props, "SHOW"), justification: propValue(props, "JUSTIFICATION") } },
    };
  }
  if (typeName === "HTML") {
    return {
      ...base,
      type: "html",
      label: stringValue(propValue(props, "LABEL")) ?? "",
      content: stringValue(propValue(props, "HTML")) ?? "",
      extensions: { goss: commonExtras },
    };
  }
  if (typeName === "HORIZONTALRULE") {
    return { ...base, type: "divider", label: "", extensions: { goss: commonExtras } };
  }
  if (typeName === "CHECKBOX") {
    const tickedValue = stringValue(propValue(props, "TICKEDVALUE")) ?? "Yes";
    return {
      ...base,
      type: "checkbox",
      defaultValue: boolValue(propValue(props, "DEFAULT")) ?? false,
      extensions: { goss: { ...commonExtras, tickedValue, searchable: propValue(props, "SEARCHABLE") } },
    };
  }
  if (typeName === "TEXT") {
    const maxLength = numberValue(propValue(props, "MAXLENGTH"));
    const defaultValue = stringValue(propValue(props, "DEFAULT"));
    return {
      ...base,
      type: "text",
      ...(defaultValue !== undefined && defaultValue !== "" ? { defaultValue } : {}),
      ...(buildValidation(props, "text") ? { validation: buildValidation(props, "text") } : {}),
      layout: { ...(base.layout ?? {}), ...(stringValue(propValue(props, "WIDTH")) ? { width: stringValue(propValue(props, "WIDTH"))! } : {}) },
      extensions: { goss: { ...commonExtras, ...(maxLength !== undefined ? { maxLength } : {}) } },
    };
  }
  if (typeName === "TEXTAREA") {
    const defaultValue = stringValue(propValue(props, "DEFAULT"));
    const rows = numberValue(propValue(props, "ROWS"));
    const columns = numberValue(propValue(props, "COLUMNS"));
    const layout = {
      ...(base.layout ?? {}),
      ...(rows !== undefined ? { rows } : {}),
      ...(columns !== undefined ? { columns } : {}),
    };
    return {
      ...base,
      type: "textarea",
      ...(defaultValue !== undefined && defaultValue !== "" ? { defaultValue } : {}),
      ...(buildValidation(props, "textarea") ? { validation: buildValidation(props, "textarea") } : {}),
      ...(Object.keys(layout).length ? { layout } : {}),
      extensions: { goss: commonExtras },
    };
  }
  if (typeName === "SELECT" || typeName === "RADIOGROUP") {
    const { choices, selectLabel } = parseOptions(propValue(props, "OPTIONS"), rawName, issues, `${path}.OPTIONS`);
    const defaultValue = stringValue(propValue(props, "DEFAULT"));
    const isSelect = typeName === "SELECT";
    const layout = { ...(base.layout ?? {}) };
    if (!isSelect) {
      const displayType = stringValue(propValue(props, "TYPE"));
      if (displayType) layout.displayStyle = displayType;
    }
    const converted: FormField = {
      ...base,
      type: isSelect ? "select" : "radio",
      options: choices,
      ...(defaultValue !== undefined && defaultValue !== "" ? { defaultValue } : {}),
      ...(isSelect && selectLabel ? { selectLabel } : {}),
      ...(Object.keys(layout).length ? { layout } : {}),
      extensions: { goss: { ...commonExtras, rawOptions: propValue(props, "OPTIONS") } },
    };
    if (choices.length === 0) {
      issues.push({ severity: "warning", code: "goss-empty-options", message: `No fixed choices were found for ${rawName}.`, path });
    }
    return converted;
  }
  if (typeName === "HIDDEN") {
    return {
      ...base,
      type: "hidden",
      label: stringValue(propValue(props, "LABEL")) ?? "",
      defaultValue: propValue(props, "VALUE") ?? "",
      hidden: true,
      extensions: { goss: commonExtras },
    };
  }
  if (typeName === "DATE" || typeName === "DATEINPUT") {
    const format = stringValue(propValue(props, "FORMAT"));
    const includeTime =
      boolValue(propValue(props, "INCLUDETIME")) === true ||
      boolValue(propValue(props, "SHOWTIME")) === true ||
      boolValue(propValue(props, "TIME")) === true ||
      formatIncludesTime(format);
    const validation: FormValidation = {};
    const message = stringValue(propValue(props, "ERRMSG"));
    const minRaw = propValue(props, "MINDATE") ?? propValue(props, "AFTERDATE");
    const maxRaw = propValue(props, "MAXDATE") ?? propValue(props, "BEFOREDATE");
    const min = stringValue(minRaw) ?? numberValue(minRaw);
    const max = stringValue(maxRaw) ?? numberValue(maxRaw);
    if (min !== undefined && String(min).trim() !== "") {
      validation.min = min;
      if (message) validation.minMessage = message;
    }
    if (max !== undefined && String(max).trim() !== "") {
      validation.max = max;
      if (message) validation.maxMessage = message;
    }
    const regex = extractPattern(propValue(props, "REGEX"));
    if (regex) {
      validation.pattern = regex.pattern;
      if (regex.flags) validation.patternFlags = regex.flags;
      if (message) validation.patternMessage = message;
    }
    const defaultValue = stringValue(propValue(props, "DEFAULT"));
    const layout = { ...(base.layout ?? {}) };
    const width = stringValue(propValue(props, "WIDTH"));
    if (width) layout.width = width;
    return {
      ...base,
      type: includeTime ? "datetime" : "date",
      ...(defaultValue !== undefined && defaultValue !== "" ? { defaultValue } : {}),
      ...(Object.keys(validation).length ? { validation } : {}),
      ...(Object.keys(layout).length ? { layout } : {}),
      extensions: {
        goss: {
          ...commonExtras,
          ...(format ? { format } : {}),
          ...(minRaw !== undefined ? { minDate: minRaw } : {}),
          ...(maxRaw !== undefined ? { maxDate: maxRaw } : {}),
          ...(propValue(props, "RANGE") !== undefined ? { range: propValue(props, "RANGE") } : {}),
          ...(propValue(props, "VALIDDAYS") !== undefined ? { validDays: propValue(props, "VALIDDAYS") } : {}),
          properties: props,
        },
      },
    };
  }
  if (typeName === "NUMBER") {
    const validation: FormValidation = {};
    const message = stringValue(propValue(props, "ERRMSG"));
    const min = numberValue(propValue(props, "MINVAL")) ?? numberValue(propValue(props, "MIN"));
    const max = numberValue(propValue(props, "MAXVAL")) ?? numberValue(propValue(props, "MAX"));
    if (min !== undefined) {
      validation.min = min;
      if (message) validation.minMessage = message;
    }
    if (max !== undefined) {
      validation.max = max;
      if (message) validation.maxMessage = message;
    }
    const maxLength = numberValue(propValue(props, "MAXLENGTH"));
    if (maxLength !== undefined && maxLength > 0) {
      validation.maxLength = maxLength;
      if (message) validation.maxLengthMessage = message;
    }
    const regex = extractPattern(propValue(props, "REGEX"));
    if (regex) {
      validation.pattern = regex.pattern;
      if (regex.flags) validation.patternFlags = regex.flags;
      if (message) validation.patternMessage = message;
    }
    const rawDefault = propValue(props, "DEFAULT");
    const defaultValue = rawDefault === undefined || rawDefault === "" ? undefined : (numberValue(rawDefault) ?? stringValue(rawDefault));
    const prefix = stringValue(propValue(props, "PREFIX"));
    const suffix = stringValue(propValue(props, "SUFFIX"));
    const numberType = stringValue(propValue(props, "NUMBERTYPE"));
    const layout = { ...(base.layout ?? {}) };
    const width = stringValue(propValue(props, "WIDTH"));
    if (width) layout.width = width;
    return {
      ...base,
      type: "number",
      ...(defaultValue !== undefined ? { defaultValue } : {}),
      ...(Object.keys(validation).length ? { validation } : {}),
      ...(Object.keys(layout).length ? { layout } : {}),
      extensions: {
        goss: {
          ...commonExtras,
          ...(prefix !== undefined ? { prefix } : {}),
          ...(suffix !== undefined ? { suffix } : {}),
          ...(numberType !== undefined ? { numberType } : {}),
          properties: props,
        },
      },
    };
  }
  if (typeName === "MULTISELECT") {
    const { choices, selectLabel } = parseOptions(propValue(props, "OPTIONS"), rawName, issues, `${path}.OPTIONS`);
    const validation = buildChoiceValidation(props);
    const rawDefault = propValue(props, "DEFAULT");
    let defaultValue: unknown;
    if (Array.isArray(rawDefault)) defaultValue = rawDefault.map((entry) => stringValue(entry) ?? String(entry));
    else if (typeof rawDefault === "string" && rawDefault.trim() !== "") {
      defaultValue = rawDefault.split(",").map((entry) => entry.trim()).filter(Boolean);
    }
    const layout = { ...(base.layout ?? {}) };
    const width = stringValue(propValue(props, "WIDTH"));
    if (width) layout.width = width;
    const converted: FormField = {
      ...base,
      type: "select",
      multiple: true,
      options: choices,
      ...(defaultValue !== undefined ? { defaultValue } : {}),
      ...(selectLabel ? { selectLabel } : {}),
      ...(validation ? { validation } : {}),
      ...(Object.keys(layout).length ? { layout } : {}),
      extensions: {
        goss: {
          ...commonExtras,
          rawOptions: propValue(props, "OPTIONS"),
          valueFormat: "comma-separated-string",
          ...(rawDefault !== undefined ? { rawDefault } : {}),
          ...(propValue(props, "MINREQUIRED") !== undefined ? { minRequired: propValue(props, "MINREQUIRED") } : {}),
          ...(propValue(props, "MAXREQUIRED") !== undefined ? { maxRequired: propValue(props, "MAXREQUIRED") } : {}),
          properties: props,
        },
      },
    };
    if (choices.length === 0) {
      issues.push({ severity: "warning", code: "goss-empty-options", message: `No fixed choices were found for ${rawName}.`, path });
    }
    return converted;
  }
  if (typeName === "CHECKGROUP" || typeName === "CHECKBOXGROUP") {
    const { choices } = parseOptions(propValue(props, "OPTIONS"), rawName, issues, `${path}.OPTIONS`);
    const validation = buildChoiceValidation(props);
    const rawDefault = propValue(props, "DEFAULT");
    let defaultValue: unknown;
    if (Array.isArray(rawDefault)) defaultValue = rawDefault.map((entry) => stringValue(entry) ?? String(entry));
    else if (typeof rawDefault === "string" && rawDefault.trim() !== "") {
      defaultValue = rawDefault.split(",").map((entry) => entry.trim()).filter(Boolean);
    }
    const converted: FormField = {
      ...base,
      type: "checkboxes",
      options: choices,
      ...(defaultValue !== undefined ? { defaultValue } : {}),
      ...(validation ? { validation } : {}),
      extensions: { goss: { ...commonExtras, rawOptions: propValue(props, "OPTIONS"), valueFormat: "comma-separated-string", properties: props } },
    };
    if (choices.length === 0) {
      issues.push({ severity: "warning", code: "goss-empty-options", message: `No fixed choices were found for ${rawName}.`, path });
    }
    return converted;
  }
  if (typeName === "ALERTBOX") {
    const allowHtml = boolValue(propValue(props, "ALLOWHTML")) === true;
    const content = firstStringValue(props, ["TEXT", "MESSAGE", "CONTENT", "HTML", "ALERTBOXCONTENT", "ALERTTEXT", "VALUE", "LABEL"]) ?? "";
    return {
      ...base,
      type: allowHtml ? "html" : "static",
      content,
      extensions: { goss: { ...commonExtras, properties: props } },
    };
  }
  if (HTML_TEMPLATE_TYPES.has(typeName)) {
    const content = firstStringValue(props, ["HTML", "TEMPLATE", "TEXT", "CONTENT", "LABEL"]) ?? "";
    return {
      ...base,
      type: "static",
      content,
      extensions: { goss: { ...commonExtras, template: true, properties: props } },
    };
  }
  if (typeName === "PASSWORD" || typeName === "PASSWORDNOSTORE") {
    const defaultValue = stringValue(propValue(props, "DEFAULT"));
    const validation = buildValidation(props, "text");
    const layout: NonNullable<FormField["layout"]> = { ...(base.layout ?? {}), displayStyle: "password" };
    const width = stringValue(propValue(props, "WIDTH"));
    if (width) layout.width = width;
    return {
      ...base,
      type: "text",
      ...(defaultValue !== undefined && defaultValue !== "" ? { defaultValue } : {}),
      ...(validation ? { validation } : {}),
      layout,
      extensions: {
        goss: {
          ...commonExtras,
          inputType: "password",
          autocomplete: typeName === "PASSWORDNOSTORE" ? "new-password" : "current-password",
          storePassword: typeName !== "PASSWORDNOSTORE",
          properties: props,
        },
      },
    };
  }
  if (LOCATION_TYPES.has(typeName)) {
    const rawDefault = propValue(props, "DEFAULT") ?? propValue(props, "VALUE");
    const defaultValue = stringValue(rawDefault) ?? (rawDefault && typeof rawDefault === "object" ? rawDefault : undefined);
    const layout = { ...(base.layout ?? {}) };
    const width = stringValue(propValue(props, "WIDTH"));
    if (width) layout.width = width;
    return {
      ...base,
      type: "map",
      ...(defaultValue !== undefined ? { defaultValue } : {}),
      ...(Object.keys(layout).length ? { layout } : {}),
      extensions: { goss: { ...commonExtras, valueFormat: "lat,long", properties: props } },
    };
  }
  if (typeName === "RECAPTCHA" || typeName === "RECAPTCHAV2") {
    const content = firstStringValue(props, ["TEXT", "MESSAGE", "LABEL"]) ?? "reCAPTCHA";
    return {
      ...base,
      type: "static",
      content,
      extensions: {
        goss: {
          ...commonExtras,
          captcha: typeName === "RECAPTCHAV2" ? "recaptcha-v2" : "recaptcha",
          ...(propValue(props, "SITEKEY") !== undefined ? { siteKey: propValue(props, "SITEKEY") } : {}),
          ...(propValue(props, "PUBLICKEY") !== undefined ? { publicKey: propValue(props, "PUBLICKEY") } : {}),
          properties: props,
        },
      },
    };
  }
  if (typeName === "PASSWORDGUIDANCETEXT") {
    const allowHtml = boolValue(propValue(props, "ALLOWHTML")) === true;
    const content = firstStringValue(props, ["TEXT", "HTML", "CONTENT", "LABEL"]) ?? "";
    return {
      ...base,
      type: allowHtml ? "html" : "static",
      content,
      extensions: { goss: { ...commonExtras, properties: props } },
    };
  }
  if (typeName === "D3CHART" || typeName === "DIMPLECHART" || typeName === "CHARTJSCHART") {
    const content = firstStringValue(props, ["TEXT", "HTML", "CONTENT", "LABEL"]) ?? "";
    return {
      ...base,
      type: "static",
      content,
      extensions: { goss: { ...commonExtras, chart: true, properties: props } },
    };
  }
  if (typeName === "SCRIPTBUTTON") {
    issues.push({
      severity: "warning",
      code: "goss-script-button",
      message: `GOSS script button "${label || rawName}" is not converted; its script is preserved in metadata.`,
      path,
    });
    actions.skipped.push({ page: pageName, name: rawName, type: typeName, raw: field });
    return null;
  }
  if (typeName === "BUTTON") {
    actions.skipped.push({ page: pageName, name: rawName, type: typeName, raw: field });
    return null;
  }
  issues.push({ severity: "warning", code: "goss-field-type-unsupported", message: `Unsupported GOSS field type "${typeName}" was converted as an unknown field.`, path });
  skippedTypes.add(typeName);
  return { ...base, extensions: { goss: { ...commonExtras, properties: props } } };
}

export function convertField(field: GossField, pageName: string, context: GossFieldConversionContext): FormField | null {
  const converted = convertFieldInner(field, pageName, context);
  if (!converted) return null;
  const scripts = context.fieldScripts.get(field);
  if (scripts && scripts.length > 0) {
    const existing = converted.extensions?.goss;
    const goss = existing && typeof existing === "object" && !Array.isArray(existing) ? (existing as Record<string, unknown>) : {};
    converted.extensions = { ...(converted.extensions ?? {}), goss: { ...goss, scripts } };
  }
  return converted;
}
