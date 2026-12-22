import type { ConversionIssue, NeutralAction, NeutralField, NeutralForm, NeutralSection } from "./types";
import { toNeutralIdentifier, uniqueNeutralIdentifier } from "./types";
import { parseCrownFormula, type CrownFormulaNode } from "./formula";

/**
 * Reverse export from the CrownForms neutral model to GOSS iCM XML.
 *
 * GOSS stores the form definition as JSON inside a `<data><![CDATA[...]]>`
 * block wrapped in an `<icm><form>` XML envelope. This writer mirrors the
 * shapes accepted by `gossXmlToNeutral` / `parseGossXml` in `goss.ts`:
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

export interface GossExportOptions {
  /** Pretty-print the embedded JSON definition. */
  pretty?: boolean;
}

export interface GossExportResult {
  xml: string;
  issues: ConversionIssue[];
}

interface GossPropertyOut {
  NAME: string;
  TYPE: string;
  VALUE: unknown;
}

type GossPropertiesOut = Record<string, GossPropertyOut>;

interface GossFieldOut {
  ID?: string;
  NAME?: string;
  TYPENAME?: string;
  ISCONTAINERFIELD?: boolean;
  CONTAINERFIELD?: string;
  CONTAINEDFIELDS?: GossFieldOut[];
  PROPERTIES?: GossPropertiesOut;
}

interface GossPageOut {
  ID?: string;
  NAME?: string;
  PROPERTIES?: GossPropertiesOut;
  FIELDS?: GossFieldOut[];
}

interface GossFormOut {
  ACCESS?: string;
  FAMILY?: string;
  FAMILYID?: number;
  EXTERNALTYPE?: string;
  ID?: string;
  NAME?: string;
  TITLE?: string;
  PROPERTIES?: GossPropertiesOut;
  PAGES?: GossPageOut[];
}

const DEFAULT_ICM_VERSION = "10.0.1.0";

function property(name: string, value: unknown, type?: string): GossPropertyOut {
  const inferred =
    type ??
    (typeof value === "boolean"
      ? "Boolean"
      : typeof value === "number"
        ? "Integer"
        : typeof value === "string" && value.length > 200
          ? "LongString"
          : "String");
  return { NAME: name, TYPE: inferred, VALUE: value };
}

function xmlEscapeText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function xmlEscapeAttr(value: string): string {
  return xmlEscapeText(value);
}

function gossExtension(field: NeutralField): Record<string, unknown> {
  const ext = field.extensions?.goss;
  return ext && typeof ext === "object" && !Array.isArray(ext) ? (ext as Record<string, unknown>) : {};
}

function formGossExtension(form: NeutralForm): Record<string, unknown> {
  const ext = form.metadata?.extensions?.goss;
  return ext && typeof ext === "object" && !Array.isArray(ext) ? (ext as Record<string, unknown>) : {};
}

/* -------------------------------------------------------------------------- */
/* Crown Expression → GOSS handler JavaScript subset                          */
/* -------------------------------------------------------------------------- */

interface GossJsContext {
  keyToName: Map<string, string>;
}

function crownNodeToGossJs(node: CrownFormulaNode, context: GossJsContext): string {
  switch (node.type) {
    case "literal":
      if (node.value === null) return "null";
      if (typeof node.value === "string") return JSON.stringify(node.value);
      if (typeof node.value === "number") {
        if (!Number.isFinite(node.value)) throw new Error("Non-finite number literal");
        return String(node.value);
      }
      return String(node.value);
    case "identifier": {
      if (node.path.length !== 1) throw new Error(`Dotted field reference "${node.path.join(".")}" is not supported by GOSS handlers`);
      const raw = node.path[0]!;
      const name = context.keyToName.get(raw) ?? raw;
      return `helper.queryFieldValue(${JSON.stringify(name)})`;
    }
    case "unary": {
      const argument = crownNodeToGossJs(node.argument, context);
      if (node.operator === "not") return `!(${argument})`;
      return `${node.operator}(${argument})`;
    }
    case "logical": {
      const left = crownNodeToGossJs(node.left, context);
      const right = crownNodeToGossJs(node.right, context);
      return `(${left} ${node.operator === "and" ? "&&" : "||"} ${right})`;
    }
    case "conditional": {
      const test = crownNodeToGossJs(node.test, context);
      const consequent = crownNodeToGossJs(node.consequent, context);
      const alternate = crownNodeToGossJs(node.alternate, context);
      return `((${test}) ? (${consequent}) : (${alternate}))`;
    }
    case "binary": {
      if (!["==", "!=", "<", "<=", ">", ">=", "+", "-", "*", "/", "%"].includes(node.operator)) {
        throw new Error(`Operator "${node.operator}" is not supported by GOSS handlers`);
      }
      const left = crownNodeToGossJs(node.left, context);
      const right = crownNodeToGossJs(node.right, context);
      return `(${left} ${node.operator} ${right})`;
    }
    case "list":
      throw new Error("List literals are not supported by GOSS handlers");
    case "call": {
      const args = node.arguments;
      if (node.callee === "text" && args.length === 1) return crownNodeToGossJs(args[0]!, context);
      if (node.callee === "number" && args.length === 1) return `(+(${crownNodeToGossJs(args[0]!, context)}))`;
      if (node.callee === "if" && args.length === 3) {
        const test = crownNodeToGossJs(args[0]!, context);
        const consequent = crownNodeToGossJs(args[1]!, context);
        const alternate = crownNodeToGossJs(args[2]!, context);
        return `((${test}) ? (${consequent}) : (${alternate}))`;
      }
      if (node.callee === "empty" && args.length === 1) {
        const inner = crownNodeToGossJs(args[0]!, context);
        return `((${inner} == '') || (${inner} == null))`;
      }
      if (node.callee === "notEmpty" && args.length === 1) {
        const inner = crownNodeToGossJs(args[0]!, context);
        return `((${inner} != '') && (${inner} != null))`;
      }
      throw new Error(`Function "${node.callee}" is not supported by GOSS handlers`);
    }
    default:
      throw new Error("Unsupported expression node");
  }
}

function tryCrownToGossJs(source: string, context: GossJsContext): { js?: string; error?: string } {
  try {
    const ast = parseCrownFormula(source);
    return { js: crownNodeToGossJs(ast, context) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function makeHandler(statements: string[]): string {
  return `function (helper, fieldName, value, valid, event) { ${statements.join(" ")} }`;
}

/* -------------------------------------------------------------------------- */
/* Validation and choices                                                     */
/* -------------------------------------------------------------------------- */

function validationMessage(field: NeutralField): string | undefined {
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

function optionsProperty(field: NeutralField): string {
  const fixed: Array<[string, string]> = [];
  if (field.type === "select" && field.selectLabel) fixed.push(["", field.selectLabel]);
  for (const option of field.options ?? []) fixed.push([option.value, option.label]);
  return JSON.stringify({ fixed, dynamic: {} });
}

function checkboxTickedValue(field: NeutralField): string {
  const ext = gossExtension(field);
  return typeof ext.tickedValue === "string" && ext.tickedValue !== "" ? ext.tickedValue : "Yes";
}

/* -------------------------------------------------------------------------- */
/* Field conversion                                                           */
/* -------------------------------------------------------------------------- */

interface FieldConversionContext {
  form: NeutralForm;
  issues: ConversionIssue[];
  keyToName: Map<string, string>;
  usedFieldIds: Set<string>;
  pageName: string;
}

function fieldId(context: FieldConversionContext, name: string): string {
  const base = `FIELD_${toNeutralIdentifier(name, "field")}`;
  let candidate = base;
  let suffix = 2;
  while (context.usedFieldIds.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  context.usedFieldIds.add(candidate);
  return candidate;
}

function resolveGossType(field: NeutralField): { typename: string; degraded?: string } {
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

function convertField(field: NeutralField, context: FieldConversionContext, path: string): GossFieldOut | null {
  const { issues } = context;
  const name = context.keyToName.get(field.key) ?? toNeutralIdentifier(field.key, "field");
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

/* -------------------------------------------------------------------------- */
/* Flow actions                                                               */
/* -------------------------------------------------------------------------- */

function stringConfig(config: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = config[key];
    if (typeof value === "string" && value !== "") return value;
    if (typeof value === "number") return String(value);
    if (Array.isArray(value)) {
      const joined = value.filter((entry) => typeof entry === "string" && entry !== "").join("; ");
      if (joined) return joined;
    }
  }
  return undefined;
}

interface ActionCollection {
  fields: GossFieldOut[];
  messages: Set<string>;
  recipients: Set<string>;
  senders: Set<string>;
}

function collectFlowActions(form: NeutralForm, issues: ConversionIssue[], context: { keyToName: Map<string, string>; usedNames: Set<string> }): ActionCollection {
  const collection: ActionCollection = { fields: [], messages: new Set(), recipients: new Set(), senders: new Set() };
  const usedActionNames = new Set<string>(context.usedNames);
  const usedActionIds = new Set<string>();
  let actionIndex = 0;

  const nextActionName = (preferred: string, fallback: string): string => {
    const base = toNeutralIdentifier(preferred, fallback);
    let candidate = base;
    let suffix = 2;
    while (usedActionNames.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    usedActionNames.add(candidate);
    context.usedNames.add(candidate);
    return candidate;
  };
  const nextActionId = (name: string): string => {
    const base = `FIELD_${toNeutralIdentifier(name, "action")}`;
    let candidate = base;
    let suffix = 2;
    while (usedActionIds.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    usedActionIds.add(candidate);
    return candidate;
  };
  const pushAction = (typename: string, name: string, props: GossPropertiesOut): void => {
    collection.fields.push({
      ID: nextActionId(name),
      NAME: name,
      TYPENAME: typename,
      ISCONTAINERFIELD: false,
      CONTAINERFIELD: "",
      CONTAINEDFIELDS: [],
      PROPERTIES: props,
    });
  };

  const emitMessage = (message: string, preferredName: string): void => {
    const name = nextActionName(preferredName, `ACTION_MESSAGE_${actionIndex + 1}`);
    pushAction("ACTIONMESSAGE", name, { MESSAGE: property("MESSAGE", message, "LongString") });
    collection.messages.add(message);
    actionIndex += 1;
  };

  const emitEmail = (config: Record<string, unknown>, preferredName: string): void => {
    const to = stringConfig(config, ["to", "recipients", "emailRecipients", "template-to"]);
    const from = stringConfig(config, ["from", "replyTo", "template-from"]);
    const cc = stringConfig(config, ["cc"]);
    const bcc = stringConfig(config, ["bcc"]);
    const subject = stringConfig(config, ["subject", "template-subject"]);
    const body = stringConfig(config, ["body", "message", "content", "text"]);
    const props: GossPropertiesOut = {};
    if (to !== undefined) props["TO"] = property("TO", to);
    if (from !== undefined) props["FROM"] = property("FROM", from);
    if (cc !== undefined) props["CC"] = property("CC", cc);
    if (bcc !== undefined) props["BCC"] = property("BCC", bcc);
    if (subject !== undefined) props["SUBJECT"] = property("SUBJECT", subject);
    if (body !== undefined) props["BODY"] = property("BODY", body, "LongString");
    const name = nextActionName(preferredName, `ACTION_EMAIL_${actionIndex + 1}`);
    pushAction("ACTIONEMAIL", name, props);
    if (to) {
      for (const address of to.split(/[;,]/).map((entry) => entry.trim()).filter(Boolean)) collection.recipients.add(address);
    }
    if (from) collection.senders.add(from);
    actionIndex += 1;
  };

  const actions: Array<{ action: NeutralAction; path: string }> = [];
  for (const stage of form.flow?.stages ?? []) {
    for (const action of stage.actions ?? []) actions.push({ action, path: `flow.stages.${stage.id}.actions.${action.id ?? action.type}` });
  }
  for (const { action, path } of actions) {
    const config = action.config ?? {};
    if (action.when) {
      issues.push({
        severity: "warning",
        code: "goss-export-action-condition-unsupported",
        message: `Condition on action "${action.title ?? action.id ?? action.type}" is not representable in GOSS and was dropped.`,
        path,
      });
    }
    const type = String(action.type ?? "").toLowerCase();
    if (type === "message") {
      const message = stringConfig(config, ["message", "text", "content"]) ?? action.title ?? "Thank you";
      emitMessage(message, `ACTION_MESSAGE_${actionIndex + 1}`);
    } else if (type === "email") {
      emitEmail(config, `ACTION_EMAIL_${actionIndex + 1}`);
    } else if (type === "database") {
      const className = stringConfig(config, ["properties", "class", "className", "name"]) ?? "";
      const preferred = stringConfig(config, ["name"]) ?? `ACTION_DATABASE_${actionIndex + 1}`;
      const name = nextActionName(preferred, `ACTION_DATABASE_${actionIndex + 1}`);
      const props: GossPropertiesOut = {};
      if (className) props["CLASS"] = property("CLASS", className);
      pushAction("ACTIONDATABASE", name, props);
      actionIndex += 1;
    } else if (type === "custom") {
      const rawType = typeof config.rawType === "string" && /^ACTION[A-Za-z0-9_]+$/i.test(config.rawType) ? config.rawType.toUpperCase() : "ACTIONCUSTOM";
      const preferred = stringConfig(config, ["name"]) ?? `ACTION_CUSTOM_${actionIndex + 1}`;
      const name = nextActionName(preferred, `ACTION_CUSTOM_${actionIndex + 1}`);
      const className = stringConfig(config, ["properties", "class", "className"]) ?? "";
      const props: GossPropertiesOut = {};
      if (className) props["CLASS"] = property("CLASS", className);
      pushAction(rawType, name, props);
      actionIndex += 1;
    } else if (type === "redirect") {
      const url = stringConfig(config, ["url", "href", "target"]) ?? "";
      const preferred = stringConfig(config, ["name"]) ?? `ACTION_REDIRECT_${actionIndex + 1}`;
      const name = nextActionName(preferred, `ACTION_REDIRECT_${actionIndex + 1}`);
      const props: GossPropertiesOut = {};
      if (url) props["CLASS"] = property("CLASS", url);
      pushAction("ACTIONREDIRECT", name, props);
      issues.push({
        severity: "warning",
        code: "goss-export-action-type-approximated",
        message: `Redirect action "${action.title ?? url}" is not a native GOSS action type and will be recovered as a custom action.`,
        path,
      });
      actionIndex += 1;
    } else {
      const preferred = stringConfig(config, ["name"]) ?? `ACTION_${toNeutralIdentifier(type || "custom", "action").toUpperCase()}_${actionIndex + 1}`;
      const name = nextActionName(preferred, `ACTION_CUSTOM_${actionIndex + 1}`);
      const className = stringConfig(config, ["properties", "class", "className", "url", "endpoint", "name"]) ?? "";
      const props: GossPropertiesOut = {};
      if (className) props["CLASS"] = property("CLASS", className);
      const rawType = `ACTION${toNeutralIdentifier(type || "custom", "custom").toUpperCase()}`;
      pushAction(rawType, name, props);
      issues.push({
        severity: "warning",
        code: "goss-export-action-type-approximated",
        message: `Action type "${action.type}" is not a native GOSS action type and will be recovered as a custom action.`,
        path,
      });
      actionIndex += 1;
    }
  }

  // Submission-level settings that are not already represented by flow actions.
  const submission = form.submission;
  if (submission?.message && !collection.messages.has(submission.message)) {
    emitMessage(submission.message, "ACTION_MESSAGE_SUBMISSION");
  }
  if (submission?.emailRecipients?.length) {
    const missing = submission.emailRecipients.filter((address) => !collection.recipients.has(address));
    const needsFrom = Boolean(submission.replyTo && !collection.senders.has(submission.replyTo));
    if (missing.length > 0 || needsFrom) {
      const config: Record<string, unknown> = {};
      if (missing.length > 0) config.to = missing.join("; ");
      else if (submission.emailRecipients[0]) config.to = submission.emailRecipients[0];
      if (needsFrom && submission.replyTo) config.from = submission.replyTo;
      emitEmail(config, "ACTION_EMAIL_SUBMISSION");
    }
  }
  if (submission?.redirectUrl) {
    const preferred = "ACTION_REDIRECT_SUBMISSION";
    const name = nextActionName(preferred, preferred);
    pushAction("ACTIONREDIRECT", name, { CLASS: property("CLASS", submission.redirectUrl) });
    issues.push({
      severity: "warning",
      code: "goss-export-action-type-approximated",
      message: "Submission redirect URL is not a native GOSS action and will be recovered as a custom action.",
      path: "submission.redirectUrl",
    });
  }
  if (submission?.api) {
    issues.push({
      severity: "warning",
      code: "goss-export-submission-api-unsupported",
      message: "Submission API endpoint is not representable in GOSS and was dropped.",
      path: "submission.api",
    });
  }
  return collection;
}

/* -------------------------------------------------------------------------- */
/* Public export                                                              */
/* -------------------------------------------------------------------------- */

/** Export a neutral form as GOSS iCM XML plus any deterministic conversion issues. */
export function exportNeutralToGoss(form: NeutralForm, options: GossExportOptions = {}): GossExportResult {
  const issues: ConversionIssue[] = [];
  const formExt = formGossExtension(form);

  // Assign deterministic GOSS field names (also used by handlers/actions).
  const usedNames = new Set<string>();
  const keyToName = new Map<string, string>();
  const assignNames = (fields: NeutralField[]): void => {
    for (const field of fields) {
      if (!keyToName.has(field.key)) {
        keyToName.set(field.key, uniqueNeutralIdentifier(field.key, usedNames, "field"));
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
    const section: NeutralSection = form.sections[index]!;
    const pageId = uniqueNeutralIdentifier(section.id || `page_${index + 1}`, usedPageIds, `page_${index + 1}`);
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
    const name = uniqueNeutralIdentifier("SUBMIT", usedNames, "SUBMIT");
    trailingFields.push({
      ID: `FIELD_${toNeutralIdentifier(name, "button")}`,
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

/** Export a neutral form as a GOSS iCM XML string. */
export function exportNeutralToGossXml(form: NeutralForm, options: GossExportOptions = {}): string {
  return exportNeutralToGoss(form, options).xml;
}
