import type { ConversionIssue, FormDefinition, FormField } from "../../model/types";
import { toFieldIdentifier } from "../../model/types";
import {
  gossExtension,
  property,
  type GossFieldOut,
  type GossPropertiesOut,
  type GossPropertyOut,
} from "./export-model";
import { makeHandler, tryCrownToGossJs } from "./export-js";

/* -------------------------------------------------------------------------- */
/* Validation and choices                                                     */
/* -------------------------------------------------------------------------- */

function validationMessage(field: FormField): string | undefined {
  const validation = field.validation;
  const messages = [
    field.required ? field.requiredMessage : undefined,
    field.requiredMessage,
    validation?.patternMessage,
    validation?.maxLengthMessage,
    validation?.minLengthMessage,
    validation?.minMessage,
    validation?.maxMessage,
    validation?.minSelectedMessage,
    validation?.maxSelectedMessage,
    validation?.customMessage,
  ];
  return messages.find((value): value is string => typeof value === "string" && value.trim() !== "");
}

function optionsProperty(field: FormField): string {
  const fixed: Array<[string, string]> = [];
  if (field.type === "select" && field.selectLabel) fixed.push(["", field.selectLabel]);
  for (const option of field.options ?? []) fixed.push([option.value, option.label]);
  return JSON.stringify({ fixed, dynamic: {} });
}

function checkboxTickedValue(field: FormField): string {
  const ext = gossExtension(field);
  return typeof ext.tickedValue === "string" && ext.tickedValue !== "" ? ext.tickedValue : "Yes";
}

/* -------------------------------------------------------------------------- */
/* Field conversion                                                           */
/* -------------------------------------------------------------------------- */

export interface FieldConversionContext {
  form: FormDefinition;
  issues: ConversionIssue[];
  keyToName: Map<string, string>;
  usedFieldIds: Set<string>;
  pageName: string;
}

function fieldId(context: FieldConversionContext, name: string): string {
  const base = `FIELD_${toFieldIdentifier(name, "field")}`;
  let candidate = base;
  let suffix = 2;
  while (context.usedFieldIds.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  context.usedFieldIds.add(candidate);
  return candidate;
}

function resolveGossType(field: FormField): { typename: string; degraded?: string } {
  const extType = gossExtension(field).type;
  switch (field.type) {
    case "group":
      return { typename: extType === "HORZ" ? "HORZ" : "VERT" };
    case "repeater":
      return { typename: "VERT" };
    case "heading":
      return { typename: "VERT" };
    case "divider":
      return { typename: "HORIZONTALRULE" };
    case "html":
      return { typename: "HTML" };
    case "static":
      return { typename: "GUIDANCETEXT" };
    case "text":
      return { typename: "TEXT" };
    case "textarea":
      return { typename: "TEXTAREA" };
    case "richText":
      return { typename: "TEXTAREA", degraded: "richText" };
    case "checkbox":
      return { typename: "CHECKBOX" };
    case "checkboxes":
      return { typename: "SELECT", degraded: "checkboxes" };
    case "radio":
      return { typename: "RADIOGROUP" };
    case "select":
      return { typename: "SELECT" };
    case "number":
      return { typename: "TEXT", degraded: "number" };
    case "date":
    case "datetime":
    case "time":
      return { typename: "TEXT", degraded: field.type };
    case "file":
      return typeof extType === "string" && extType ? { typename: extType } : { typename: "TEXT", degraded: "file" };
    case "calculated":
      return { typename: "TEXT", degraded: "calculated" };
    case "hidden":
      return { typename: "HIDDEN" };
    case "map":
    case "lookup":
      return typeof extType === "string" && extType ? { typename: extType } : { typename: "TEXT", degraded: field.type };
    case "unknown":
      return typeof extType === "string" && extType ? { typename: extType } : { typename: "TEXT", degraded: "unknown" };
    case "button":
      return { typename: "BUTTON" };
    default:
      return { typename: typeof extType === "string" && extType ? extType : "TEXT", degraded: field.type };
  }
}

export function convertField(field: FormField, context: FieldConversionContext, path: string): GossFieldOut | null {
  const { issues } = context;
  const name = context.keyToName.get(field.key) ?? toFieldIdentifier(field.key, "field");
  const ext = gossExtension(field);

  if (field.type === "button") {
    issues.push({
      severity: "warning",
      code: "goss-export-button-omitted",
      message: `Button "${field.label || field.key}" is not preserved by the GOSS converter and was skipped.`,
      path,
    });
    return null;
  }

  const { typename, degraded } = resolveGossType(field);
  if (degraded) {
    issues.push({
      severity: "warning",
      code: "goss-export-field-type-degraded",
      message: `Field "${field.key}" of type "${degraded}" has no native GOSS mapping and was exported as "${typename}".`,
      path,
    });
  }
  if (field.type === "repeater") {
    issues.push({
      severity: "warning",
      code: "goss-export-repeater-flattened",
      message: `Repeater "${field.label || field.key}" is exported as a plain GOSS container; repeat limits are not represented.`,
      path,
    });
  }

  const props: GossPropertiesOut = {};
  const add = (propName: string, value: unknown, type?: string): void => {
    if (value === undefined) return;
    props[propName] = property(propName, value, type);
  };

  // Container fields (groups, repeaters, headings).
  if (field.type === "group" || field.type === "repeater" || field.type === "heading") {
    add("LABEL", field.label ?? "");
    add("SHOWLABEL", field.layout?.labelPosition !== "hidden", "Boolean");
    if (field.type === "group" || field.type === "repeater") {
      add("SHOWBORDER", true, "Boolean");
    }
    const out: GossFieldOut = {
      ID: fieldId(context, name),
      NAME: name,
      TYPENAME: typename,
      ISCONTAINERFIELD: true,
      CONTAINERFIELD: "",
      CONTAINEDFIELDS: [],
      PROPERTIES: props,
    };
    if (field.type === "heading" && !(field.label ?? "").trim()) {
      issues.push({
        severity: "warning",
        code: "goss-export-heading-empty",
        message: `Heading "${field.key}" has an empty label and will be omitted on re-import.`,
        path,
      });
    }
    if (field.visibleWhen) {
      const translated = tryCrownToGossJs(field.visibleWhen, { keyToName: context.keyToName });
      if (translated.js) {
        props["HANDLERS"] = property(
          "HANDLERS",
          makeHandler([`if (!(${translated.js})) { helper.hideField(${JSON.stringify(name)}); }`]),
          "JavaScript",
        );
      } else {
        issues.push({
          severity: "warning",
          code: "goss-export-visibility-unsupported",
          message: `Visibility expression on "${field.key}" was not exported: ${translated.error ?? "unsupported expression"}.`,
          path,
        });
      }
    }
    if (field.requiredWhen) {
      issues.push({
        severity: "warning",
        code: "goss-export-required-when-unsupported",
        message: `Conditional required expression on "${field.key}" is not representable in GOSS and was dropped.`,
        path,
      });
    }
    if (field.readOnlyWhen) {
      issues.push({
        severity: "warning",
        code: "goss-export-readonly-when-unsupported",
        message: `Conditional read-only expression on "${field.key}" is not representable in GOSS and was dropped.`,
        path,
      });
    }
    if (field.formula) {
      issues.push({
        severity: "warning",
        code: "goss-export-formula-on-container-unsupported",
        message: `Formula on container "${field.key}" is not representable in GOSS and was dropped.`,
        path,
      });
    }
    if (field.children?.length) {
      out.CONTAINEDFIELDS = field.children
        .map((child) => convertField(child, context, `${path}.${child.key}`))
        .filter((child): child is GossFieldOut => child !== null);
      for (const child of out.CONTAINEDFIELDS) child.CONTAINERFIELD = name;
    }
    return out;
  }

  // Standard properties shared by scalar fields.
  add("LABEL", field.label ?? "");
  if (field.layout?.labelPosition === "hidden") add("SHOWLABEL", false, "Boolean");
  else add("SHOWLABEL", true, "Boolean");
  if (field.readOnly === true) add("READONLY", true, "Boolean");
  if (field.required === true) {
    add("REQUIRED", true, "Boolean");
    if (typename === "CHECKBOX") add("CHECKREQUIRED", true, "Boolean");
  }
  const message = validationMessage(field);
  if (message) add("ERRMSG", message);
  if (field.hint) add("HELPTEXT", field.hint);
  if (field.layout?.width) add("WIDTH", field.layout.width);

  const handlers: string[] = [];

  if (field.visibleWhen) {
    const translated = tryCrownToGossJs(field.visibleWhen, { keyToName: context.keyToName });
    if (translated.js) {
      handlers.push(`if (!(${translated.js})) { helper.hideField(${JSON.stringify(name)}); }`);
    } else {
      issues.push({
        severity: "warning",
        code: "goss-export-visibility-unsupported",
        message: `Visibility expression on "${field.key}" was not exported: ${translated.error ?? "unsupported expression"}.`,
        path,
      });
    }
  }
  if (field.requiredWhen) {
    issues.push({
      severity: "warning",
      code: "goss-export-required-when-unsupported",
      message: `Conditional required expression on "${field.key}" is not representable in GOSS and was dropped.`,
      path,
    });
  }
  if (field.readOnlyWhen) {
    issues.push({
      severity: "warning",
      code: "goss-export-readonly-when-unsupported",
      message: `Conditional read-only expression on "${field.key}" is not representable in GOSS and was dropped.`,
      path,
    });
  }
  if (field.formula) {
    const translated = tryCrownToGossJs(field.formula, { keyToName: context.keyToName });
    if (translated.js) {
      handlers.push(`helper.updateFieldValue(${JSON.stringify(name)}, ${translated.js});`);
    } else {
      issues.push({
        severity: "warning",
        code: "goss-export-formula-unsupported",
        message: `Formula on "${field.key}" was not exported: ${translated.error ?? "unsupported expression"}.`,
        path,
      });
    }
  }
  if (handlers.length > 0) add("HANDLERS", makeHandler(handlers), "JavaScript");

  if (field.validation) {
    const validation = field.validation;
    if (validation.maxLength !== undefined && validation.maxLength > 0) add("MAXLENGTH", validation.maxLength);
    if (validation.pattern) {
      const flags = (validation.patternFlags ?? "").replace(/[gy]/g, "");
      add("REGEX", `/${validation.pattern}/${flags}`);
    } else if (validation.minLength !== undefined && validation.minLength > 0) {
      add("REGEX", `/^[\\s\\S]{${validation.minLength},}$/`);
      issues.push({
        severity: "warning",
        code: "goss-export-validation-degraded",
        message: `Minimum length on "${field.key}" was encoded as a GOSS regex pattern because GOSS has no minimum-length property.`,
        path,
      });
    }
    if (validation.pattern && validation.minLength !== undefined && validation.minLength > 0) {
      issues.push({
        severity: "warning",
        code: "goss-export-validation-degraded",
        message: `Minimum length on "${field.key}" was dropped because GOSS supports only one regex pattern per field.`,
        path,
      });
    }
    if (validation.min !== undefined || validation.max !== undefined) {
      issues.push({
        severity: "warning",
        code: "goss-export-validation-range-unsupported",
        message: `Numeric/date range validation on "${field.key}" is not representable in GOSS and was dropped.`,
        path,
      });
    }
    if (validation.minSelected !== undefined || validation.maxSelected !== undefined) {
      issues.push({
        severity: "warning",
        code: "goss-export-validation-selection-unsupported",
        message: `Selection count validation on "${field.key}" is not representable in GOSS and was dropped.`,
        path,
      });
    }
    if (validation.accept || validation.maxFiles !== undefined || validation.maxFileSizeMb !== undefined) {
      issues.push({
        severity: "warning",
        code: "goss-export-validation-file-unsupported",
        message: `File validation on "${field.key}" is not representable in GOSS and was dropped.`,
        path,
      });
    }
    if (validation.custom) {
      issues.push({
        severity: "warning",
        code: "goss-export-validation-custom-unsupported",
        message: `Custom validation expression on "${field.key}" is not representable in GOSS and was dropped.`,
        path,
      });
    }
  }

  if (field.type === "hidden") {
    add("VALUE", field.defaultValue ?? "");
  } else if (field.type === "checkbox") {
    add("DEFAULT", field.defaultValue === true || field.defaultValue === "true" || field.defaultValue === 1, "Boolean");
    add("TICKEDVALUE", checkboxTickedValue(field));
    add("SEARCHABLE", false, "Boolean");
  } else if (field.type === "radio" || field.type === "select" || field.type === "checkboxes") {
    add("OPTIONS", optionsProperty(field), "GroupedData");
    if (field.defaultValue !== undefined && field.defaultValue !== null && field.defaultValue !== "") {
      add("DEFAULT", String(field.defaultValue));
    }
    if (field.type === "radio" && field.layout?.displayStyle) add("TYPE", field.layout.displayStyle);
    if (field.type === "select" && field.multiple) {
      issues.push({
        severity: "warning",
        code: "goss-export-field-type-degraded",
        message: `Multiple selection on "${field.key}" is not representable in GOSS and was exported as a single-select.`,
        path,
      });
    }
    if (field.allowOther) {
      issues.push({
        severity: "warning",
        code: "goss-export-allow-other-unsupported",
        message: `"Other" free-text option on "${field.key}" is not representable in GOSS and was dropped.`,
        path,
      });
    }
  } else if (field.type === "textarea" || field.type === "richText") {
    if (field.layout?.rows !== undefined) add("ROWS", field.layout.rows);
    if (field.layout?.columns !== undefined) add("COLUMNS", field.layout.columns);
    if (field.defaultValue !== undefined && field.defaultValue !== null && field.defaultValue !== "") {
      add("DEFAULT", String(field.defaultValue));
    }
  } else if (field.type === "html") {
    add("HTML", field.content ?? "", "LongString");
  } else if (field.type === "static") {
    add("TEXT", field.content ?? "", "LongString");
    add("ALLOWHTML", false, "Boolean");
  } else if (field.type === "divider") {
    props["LABEL"] = property("LABEL", "");
  } else {
    if (field.defaultValue !== undefined && field.defaultValue !== null && field.defaultValue !== "") {
      add("DEFAULT", String(field.defaultValue));
    }
  }

  // Preserve unrecognised native GOSS properties from an imported form.
  if ((field.type === "unknown" || field.type === "map" || field.type === "lookup" || field.type === "file") && ext.properties && typeof ext.properties === "object") {
    for (const [key, value] of Object.entries(ext.properties as Record<string, unknown>)) {
      if (props[key]) continue;
      if (value && typeof value === "object" && "VALUE" in (value as Record<string, unknown>)) {
        const raw = value as GossPropertyOut;
        props[key] = { NAME: raw.NAME ?? key, TYPE: raw.TYPE ?? "String", VALUE: raw.VALUE };
      }
    }
  }

  return {
    ID: fieldId(context, name),
    NAME: name,
    TYPENAME: typename,
    ISCONTAINERFIELD: false,
    CONTAINERFIELD: "",
    CONTAINEDFIELDS: [],
    PROPERTIES: props,
  };
}
