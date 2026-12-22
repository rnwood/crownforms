import { strToU8, zipSync } from "fflate";
import type { ConversionIssue, NeutralAction, NeutralField, NeutralForm, NeutralSection } from "./types";
import { toNeutralIdentifier, uniqueNeutralIdentifier } from "./types";
import { parseCrownFormula, type CrownFormulaNode } from "./formula";
import { translateSimpleCondition } from "./powerpages-condition";

/**
 * Reverse export from the CrownForms neutral model to a Jadu XFP package.
 *
 * The writer emits the builder shape accepted by `jaduFilesToNeutral`:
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

export interface JaduExportOptions {
  /** Package layout to emit. The builder shape is the default and only supported layout. */
  shape?: "builder";
}

export interface JaduExportResult {
  files: Record<string, string>;
  issues: ConversionIssue[];
}

/* -------------------------------------------------------------------------- */
/* Deterministic identifiers                                                  */
/* -------------------------------------------------------------------------- */

function fileSlug(value: string, fallback = "form"): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || fallback
  );
}

function fnvHex(input: string, seed: number): string {
  let hash = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function deterministicNumber(seed: string, min: number, span: number): number {
  const hex = fnvHex(seed, 7) + fnvHex(seed, 19);
  const value = Number.parseInt(hex.slice(0, 8), 16) >>> 0;
  return min + (value % span);
}

function uniqueNumber(seed: string, used: Set<number>, min: number, span: number): number {
  let value = deterministicNumber(seed, min, span);
  while (used.has(value)) value = min + ((value - min + 1) % span);
  used.add(value);
  return value;
}

/* -------------------------------------------------------------------------- */
/* Component GUIDs                                                            */
/* -------------------------------------------------------------------------- */

const COMPONENT_PREFIX = "Jadu\\XFormsPro\\Bundle\\StandardFormComponentBundle\\Component";

const COMPONENT_PATHS: Record<string, string> = {
  TextField: `${COMPONENT_PREFIX}\\TextField\\TextFieldComponent`,
  TextArea: `${COMPONENT_PREFIX}\\TextArea\\TextAreaComponent`,
  TextBlock: `${COMPONENT_PREFIX}\\TextBlock\\TextBlockComponent`,
  RadioButtons: `${COMPONENT_PREFIX}\\RadioButtons\\RadioButtonsComponent`,
  Checkboxes: `${COMPONENT_PREFIX}\\Checkboxes\\CheckboxesComponent`,
  Dropdown: `${COMPONENT_PREFIX}\\Dropdown\\DropdownComponent`,
  Date: `${COMPONENT_PREFIX}\\Date\\DateComponent`,
  FileUpload: `${COMPONENT_PREFIX}\\FileUpload\\FileUploadComponent`,
  HiddenField: `${COMPONENT_PREFIX}\\HiddenField\\HiddenFieldComponent`,
  Location: `${COMPONENT_PREFIX}\\Location\\LocationComponent`,
};

const COMPLETE_PAGE_ACTION = "Jadu\\XFormsPro\\Form\\Rules\\Actions\\CompletePage\\CompletePageActionType";
const EMAIL_ACTION = "Jadu\\XFormsPro\\Form\\Rules\\Actions\\Email\\EmailActionType";
const CREATE_CASE_ACTION_HASH = "1add43318b227e91ce6d3aae7ff4b4b31f45a0b0";

const EMAIL_PATTERN = "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$";
const PHONE_PATTERN = "^[0-9+()\\-\\s]{7,}$";

/* -------------------------------------------------------------------------- */
/* Small value helpers                                                        */
/* -------------------------------------------------------------------------- */

function jaduExtension(field: NeutralField): Record<string, unknown> {
  const ext = field.extensions?.jadu;
  return ext && typeof ext === "object" && !Array.isArray(ext) ? (ext as Record<string, unknown>) : {};
}

function formJaduExtension(form: NeutralForm): Record<string, unknown> {
  const ext = form.metadata?.extensions?.jadu;
  return ext && typeof ext === "object" && !Array.isArray(ext) ? (ext as Record<string, unknown>) : {};
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function configString(config: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = config[key];
    const direct = stringValue(value);
    if (direct !== undefined && direct !== "") return direct;
    if (Array.isArray(value)) {
      const joined = value.filter((entry): entry is string => typeof entry === "string" && entry !== "").join("; ");
      if (joined) return joined;
    }
  }
  return undefined;
}

function jsonFile(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/* -------------------------------------------------------------------------- */
/* Section triggers                                                           */
/* -------------------------------------------------------------------------- */

interface TriggerSpec {
  questionName: string;
  operator: string;
  answerValue: string;
  hideInitially: boolean;
}

function unwrapFieldNode(node: CrownFormulaNode, rawNameByKey: Map<string, string>): { rawName: string; cast?: string } | null {
  if (node.type === "identifier" && node.path.length === 1) {
    const key = node.path[0]!;
    return { rawName: rawNameByKey.get(key) ?? key };
  }
  if (node.type === "call" && (node.callee === "text" || node.callee === "number") && node.arguments.length === 1) {
    const inner = node.arguments[0]!;
    if (inner.type === "identifier" && inner.path.length === 1) {
      const key = inner.path[0]!;
      return { rawName: rawNameByKey.get(key) ?? key, cast: node.callee };
    }
  }
  return null;
}

function literalValue(node: CrownFormulaNode): string | number | boolean | null | undefined {
  return node.type === "literal" ? node.value : undefined;
}

function triggerFromCondition(source: string, rawNameByKey: Map<string, string>): { trigger?: TriggerSpec; error?: string } {
  let ast: CrownFormulaNode;
  try {
    ast = parseCrownFormula(source);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  let hideInitially = true;
  if (ast.type === "unary" && ast.operator === "not") {
    hideInitially = false;
    ast = ast.argument;
  }
  if (ast.type === "binary" && ["==", "!=", "<", "<=", ">", ">="].includes(ast.operator)) {
    let operator: string = ast.operator;
    let field = unwrapFieldNode(ast.left, rawNameByKey);
    let literal = literalValue(ast.right);
    if (!field || literal === undefined) {
      const rightField = unwrapFieldNode(ast.right, rawNameByKey);
      const leftLiteral = literalValue(ast.left);
      if (rightField && leftLiteral !== undefined) {
        field = rightField;
        literal = leftLiteral;
        const flipped: Record<string, string> = { "==": "==", "!=": "!=", "<": ">", ">": "<", "<=": ">=", ">=": "<=" };
        operator = flipped[operator] ?? operator;
      }
    }
    if (!field || literal === undefined) {
      return { error: "Only comparisons between a field and a literal can be mapped to a Jadu trigger" };
    }
    const jaduOperator =
      operator === "=="
        ? "equal"
        : operator === "!="
          ? "not equal"
          : operator === "<"
            ? "less than"
            : operator === "<="
              ? "less than or equal to"
              : operator === ">"
                ? "greater than"
                : "greater than or equal to";
    return {
      trigger: {
        questionName: field.rawName,
        operator: jaduOperator,
        answerValue: literal === null ? "" : String(literal),
        hideInitially,
      },
    };
  }
  if (ast.type === "call" && ast.arguments.length >= 1) {
    if (ast.callee === "empty" || ast.callee === "notEmpty") {
      const field = unwrapFieldNode(ast.arguments[0]!, rawNameByKey);
      if (field) {
        return {
          trigger: {
            questionName: field.rawName,
            operator: ast.callee === "empty" ? "is empty" : "is not empty",
            answerValue: "",
            hideInitially,
          },
        };
      }
    }
    if (ast.callee === "contains" && ast.arguments.length === 2) {
      const field = unwrapFieldNode(ast.arguments[0]!, rawNameByKey);
      const literal = literalValue(ast.arguments[1]!);
      if (field && literal !== undefined) {
        return {
          trigger: {
            questionName: field.rawName,
            operator: "contains",
            answerValue: String(literal),
            hideInitially,
          },
        };
      }
    }
  }
  return { error: `Expression "${source}" is not a single Jadu trigger comparison` };
}

/* -------------------------------------------------------------------------- */
/* Crown Expression → Jadu logic                                              */
/* -------------------------------------------------------------------------- */

interface LogicSpec {
  type: "maths" | "literal";
  tokens: string[];
  inputs: JaduLogicInputOut[];
  decimalPlaces?: number;
}

interface JaduLogicInputOut {
  field: string;
  type: string;
  value: unknown;
}

interface JaduLogicOut {
  id: number;
  name: string;
  type: string;
  formula: string;
  decimalPlaces: number | null;
  inputs: JaduLogicInputOut[];
  internalOnly?: boolean;
}

interface LogicContext {
  rawNameByKey: Map<string, string>;
  logicIdByKey: Map<string, number>;
}

function logicFieldInput(fieldKey: string, context: LogicContext): { type: "answer" | "logic"; value: string } {
  if (context.logicIdByKey.has(fieldKey)) {
    return { type: "logic", value: String(context.logicIdByKey.get(fieldKey)!) };
  }
  if (!context.rawNameByKey.has(fieldKey)) {
    throw new Error(`Unknown field "${fieldKey}"`);
  }
  return { type: "answer", value: context.rawNameByKey.get(fieldKey)! };
}

function identifierKey(node: CrownFormulaNode): string {
  if (node.type === "identifier" && node.path.length === 1) return node.path[0]!;
  throw new Error("Only simple field references are supported in Jadu logics");
}

function tryFormulaToLogic(source: string, context: LogicContext): { spec?: LogicSpec; error?: string } {
  try {
    const ast = parseCrownFormula(source);
    const buildLiteral = (argNodes: CrownFormulaNode[]): LogicSpec => {
      const inputs: JaduLogicInputOut[] = [];
      const tokenByField = new Map<string, string>();
      const tokens: string[] = [];
      const addArg = (node: CrownFormulaNode): void => {
        if (node.type === "literal") {
          if (node.value === null) {
            tokens.push("");
          } else {
            tokens.push(String(node.value));
          }
          return;
        }
        let key: string | undefined;
        if (node.type === "identifier" && node.path.length === 1) {
          key = node.path[0]!;
        } else if (
          node.type === "call" &&
          (node.callee === "text" || node.callee === "number") &&
          node.arguments.length === 1 &&
          node.arguments[0]!.type === "identifier" &&
          node.arguments[0]!.path.length === 1
        ) {
          key = node.arguments[0]!.path[0]!;
        }
        if (!key) throw new Error("Literal Jadu logics support only field references and static text");
        let token = tokenByField.get(key);
        if (!token) {
          const input = logicFieldInput(key, context);
          token = `cf_input_${inputs.length}`;
          inputs.push({ field: token, type: input.type, value: input.value });
          tokenByField.set(key, token);
        }
        tokens.push(token);
      };
      for (const arg of argNodes) addArg(arg);
      return { type: "literal", tokens, inputs };
    };

    const buildMaths = (root: CrownFormulaNode): LogicSpec => {
      const inputs: JaduLogicInputOut[] = [];
      const inputTokens = new Map<string, string>();
      const addInput = (key: string): string => {
        const existing = inputTokens.get(key);
        if (existing) return existing;
        const input = logicFieldInput(key, context);
        const token = `cf_input_${inputs.length}`;
        inputs.push({ field: token, type: input.type, value: input.value });
        inputTokens.set(key, token);
        return token;
      };
      const emit = (node: CrownFormulaNode, nested: boolean): string[] => {
        switch (node.type) {
          case "literal":
            if (typeof node.value === "number" && Number.isFinite(node.value)) return [String(node.value)];
            throw new Error("Only numeric literals are supported in maths logics");
          case "identifier":
            return [addInput(identifierKey(node))];
          case "call": {
            if ((node.callee === "number" || node.callee === "text") && node.arguments.length === 1) {
              const arg = node.arguments[0]!;
              if (arg.type === "literal" && typeof arg.value === "number" && Number.isFinite(arg.value)) return [String(arg.value)];
              return [addInput(identifierKey(arg))];
            }
            throw new Error(`Function "${node.callee}" is not supported in Jadu maths logics`);
          }
          case "unary": {
            if (node.operator !== "-" && node.operator !== "+") throw new Error("Only numeric unary operators are supported in Jadu maths logics");
            const inner = emit(node.argument, true);
            const tokens = node.operator === "-" ? ["-", ...inner] : inner;
            return nested ? ["(", ...tokens, ")"] : tokens;
          }
          case "binary": {
            if (!["+", "-", "*", "/", "%"].includes(node.operator)) {
              throw new Error(`Operator "${node.operator}" is not supported in Jadu maths logics`);
            }
            const left = emit(node.left, true);
            const right = emit(node.right, true);
            const tokens = ["(", ...left, node.operator, ...right, ")"];
            return tokens;
          }
          default:
            throw new Error("Unsupported expression in Jadu maths logic");
        }
      };
      const tokens = emit(root, false);
      return { type: "maths", tokens, inputs };
    };

    if (ast.type === "call" && ast.callee === "concat" && ast.arguments.length > 0) {
      return { spec: buildLiteral(ast.arguments) };
    }
    if (ast.type === "call" && ast.callee === "text" && ast.arguments.length === 1) {
      const arg = ast.arguments[0]!;
      if (arg.type === "identifier" || arg.type === "literal") {
        return { spec: buildLiteral([arg]) };
      }
      if (
        arg.type === "call" &&
        (arg.callee === "text" || arg.callee === "number") &&
        arg.arguments.length === 1 &&
        arg.arguments[0]!.type === "identifier"
      ) {
        return { spec: buildLiteral([arg.arguments[0]!]) };
      }
    }
    if (ast.type === "literal" && typeof ast.value === "string") {
      return { spec: buildLiteral([ast]) };
    }
    if (ast.type === "call" && ast.callee === "round" && ast.arguments.length === 2) {
      const placesNode = ast.arguments[1]!;
      if (placesNode.type !== "literal" || typeof placesNode.value !== "number" || !Number.isFinite(placesNode.value)) {
        throw new Error("round() in a Jadu logic requires a numeric decimal-places literal");
      }
      const spec = buildMaths(ast.arguments[0]!);
      spec.decimalPlaces = placesNode.value;
      return { spec };
    }
    if (ast.type === "call" && ast.callee === "concat") {
      throw new Error("concat() requires at least one argument");
    }
    // A bare text cast around a concatenation of several values is not a
    // Jadu literal formula; fall through to maths for numeric expressions.
    return { spec: buildMaths(ast) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/* -------------------------------------------------------------------------- */
/* Output shapes                                                              */
/* -------------------------------------------------------------------------- */

interface JaduSettingOut {
  name: string;
  value: unknown;
}

interface JaduQuestionOut {
  componentGUID: string;
  settings: JaduSettingOut[];
  name: string;
  title: string;
  discr: "question";
}

interface JaduStructureNodeOut {
  type: "question" | "section";
  name: string;
}

interface JaduPageSectionOut {
  showTitle: null;
  clause: null;
  clauseType: null;
  data: null;
  hideInitially: boolean | null;
  triggerQuestionName: string | null;
  triggerQuestionSecondaryField: null;
  triggerQuestionSection: null;
  triggerOperator: string | null;
  triggerAnswerValue: string;
  isRepeatableQuestion: boolean | null;
  repeatableQuestionSettings: JaduSettingOut[];
  name: string;
  title: string;
  questions: JaduQuestionOut[];
  structure: string;
  discr: "section";
}

interface JaduPageOut {
  id: string;
  templateID: number;
  metadata: { id: number; title: string; instructions: string; contentPlaceholders: unknown[] };
}

interface JaduBranchOut {
  pageID: string | null;
  clause: string | null;
  clauseType: string | null;
  data: string | null;
  ruleNumber: number;
  conditionNumber: number;
  goToPageID: string | null;
}

interface JaduActionMappingOut {
  destination: string;
  source: { formID?: number; value: string; type: string };
  label: string;
  contentPlaceholders?: unknown[];
}

interface JaduActionTemplateOut {
  id: number;
  actionType: string;
  title: string;
  mappings: JaduActionMappingOut[];
}

interface JaduRuleActionOut {
  id: number;
  actionType: string;
  template: number;
  inputs: unknown[];
  actionNotifications: unknown[];
}

interface JaduRuleOut {
  title: string;
  position: number;
  runtime: string;
  actions: JaduRuleActionOut[];
  enabled: boolean;
  clauseGroups: unknown[];
  clauseStructure: unknown[];
}

interface BuiltLevel {
  questions: JaduQuestionOut[];
  nodes: JaduStructureNodeOut[];
}

/* -------------------------------------------------------------------------- */
/* Public export                                                              */
/* -------------------------------------------------------------------------- */

/** Export a neutral form as an unpacked Jadu XFP builder package. */
export function exportNeutralToJaduFiles(form: NeutralForm, options: JaduExportOptions = {}): JaduExportResult {
  void options;
  const issues: ConversionIssue[] = [];
  const formExt = formJaduExtension(form);
  const files: Record<string, string> = {};

  /* ---- Pre-pass: deterministic names, paths and field metadata ---------- */

  const rawNameByKey = new Map<string, string>();
  const fieldPathByKey = new Map<string, string>();
  const fieldByKey = new Map<string, NeutralField>();
  const usedQuestionNames = new Set<string>();
  const orderedFields: NeutralField[] = [];

  const registerFields = (fields: NeutralField[], section: NeutralSection): void => {
    for (const field of fields) {
      if (!fieldByKey.has(field.key)) {
        fieldByKey.set(field.key, field);
        const isContainer = field.type === "group" || field.type === "repeater";
        rawNameByKey.set(field.key, isContainer ? field.key : uniqueNeutralIdentifier(field.key, usedQuestionNames, "question"));
        fieldPathByKey.set(field.key, `sections.${section.id}.${field.key}`);
        orderedFields.push(field);
      }
      if (field.children?.length) registerFields(field.children, section);
    }
  };
  for (const section of form.sections) registerFields(section.fields, section);

  /* ---- Logics from calculated fields ------------------------------------ */

  const usedLogicIds = new Set<number>();
  const logicIdByKey = new Map<string, number>();
  const logicNameByKey = new Map<string, string>();
  const calculatedFields = orderedFields.filter((field) => field.type === "calculated");
  for (const field of calculatedFields) {
    if (typeof field.formula === "string" && field.formula.trim() !== "") {
      logicIdByKey.set(field.key, uniqueNumber(`${form.id}:logic:${field.key}`, usedLogicIds, 1000, 900000));
      logicNameByKey.set(field.key, field.label || field.key);
    }
  }
  const logicContext: LogicContext = { rawNameByKey, logicIdByKey };
  const logicSpecByKey = new Map<string, LogicSpec>();
  const logics: JaduLogicOut[] = [];
  const oldLogicIdToNew = new Map<string, string>();
  for (const field of calculatedFields) {
    const path = fieldPathByKey.get(field.key) ?? `fields.${field.key}`;
    if (typeof field.formula !== "string" || field.formula.trim() === "") {
      issues.push({
        severity: "warning",
        code: "jadu-export-formula-missing",
        message: `Calculated field "${field.key}" has no formula and was exported as a hidden question.`,
        path,
      });
      continue;
    }
    const logicId = logicIdByKey.get(field.key)!;
    const converted = tryFormulaToLogic(field.formula, logicContext);
    if (!converted.spec) {
      logicIdByKey.delete(field.key);
      issues.push({
        severity: "warning",
        code: "jadu-export-formula-unsupported",
        message: `Formula on calculated field "${field.key}" was not exported as a Jadu logic (${converted.error ?? "unsupported expression"}); the field is exported as a hidden question.`,
        path,
      });
      continue;
    }
    logicSpecByKey.set(field.key, converted.spec);
    const extJadu = jaduExtension(field);
    const extDecimal = typeof extJadu.decimalPlaces === "number" && Number.isFinite(extJadu.decimalPlaces) ? extJadu.decimalPlaces : undefined;
    const logic: JaduLogicOut = {
      id: logicId,
      name: logicNameByKey.get(field.key) ?? (field.label || field.key),
      type: converted.spec.type,
      formula: JSON.stringify(converted.spec.tokens),
      decimalPlaces: converted.spec.decimalPlaces ?? extDecimal ?? null,
      inputs: converted.spec.inputs,
    };
    if (extJadu.internalOnly === true) logic.internalOnly = true;
    logics.push(logic);
    if (typeof extJadu.logicId === "string" || typeof extJadu.logicId === "number") {
      oldLogicIdToNew.set(String(extJadu.logicId), String(logicId));
    }
    if (field.visibleWhen) {
      issues.push({
        severity: "warning",
        code: "jadu-export-visibility-unsupported",
        message: `Visibility expression on calculated field "${field.key}" is not representable on a Jadu logic and was dropped.`,
        path,
      });
    }
    if (field.requiredWhen) {
      issues.push({
        severity: "warning",
        code: "jadu-export-required-when-unsupported",
        message: `Conditional required expression on "${field.key}" is not representable in Jadu and was dropped.`,
        path,
      });
    }
    if (field.readOnlyWhen) {
      issues.push({
        severity: "warning",
        code: "jadu-export-readonly-when-unsupported",
        message: `Conditional read-only expression on "${field.key}" is not representable in Jadu and was dropped.`,
        path,
      });
    }
  }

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
    if (extPageId !== undefined && extPageId !== null && toNeutralIdentifier(`page_${String(extPageId)}`) === section.id) {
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

  const buildQuestion = (field: NeutralField, rawName: string, path: string): JaduQuestionOut => {
    const extJadu = jaduExtension(field);
    let component: string;
    let rawGuid: string | undefined;
    let degraded: string | undefined;
    switch (field.type) {
      case "text":
        component = "TextField";
        break;
      case "textarea":
        component = "TextArea";
        break;
      case "number":
        component = "TextField";
        degraded = "number";
        break;
      case "date":
        component = "Date";
        break;
      case "datetime":
        component = "Date";
        degraded = "datetime";
        break;
      case "time":
        component = "TextField";
        degraded = "time";
        break;
      case "radio":
        component = "RadioButtons";
        break;
      case "checkboxes":
        component = "Checkboxes";
        break;
      case "checkbox":
        component = "Checkboxes";
        degraded = "checkbox";
        break;
      case "select":
        component = "Dropdown";
        break;
      case "file":
        component = "FileUpload";
        break;
      case "hidden":
        component = "HiddenField";
        break;
      case "html":
      case "static":
        component = "TextBlock";
        break;
      case "heading":
        component = "TextBlock";
        degraded = "heading";
        break;
      case "richText":
        component = "TextArea";
        degraded = "richText";
        break;
      case "calculated":
        component = "HiddenField";
        break;
      case "map":
        component = "Location";
        break;
      case "lookup":
      case "unknown":
      default:
        component = typeof extJadu.component === "string" && extJadu.component ? extJadu.component : "Unknown";
        rawGuid = typeof extJadu.componentGUID === "string" && extJadu.componentGUID ? extJadu.componentGUID : "UnknownComponent";
        if (field.type === "lookup") degraded = "lookup";
        break;
    }
    if (degraded) {
      issues.push({
        severity: "warning",
        code: "jadu-export-field-type-degraded",
        message: `Field "${field.key}" of type "${degraded}" has no native Jadu component mapping and was exported as "${component}".`,
        path,
      });
    }
    const componentGUID = rawGuid ?? COMPONENT_PATHS[component] ?? `${COMPONENT_PREFIX}\\${component}\\${component}Component`;
    const settings: JaduSettingOut[] = [];
    const settingNames = new Set<string>();
    const addSetting = (name: string, value: unknown): void => {
      if (value === undefined || value === null || settingNames.has(name)) return;
      settingNames.add(name);
      if (typeof value === "boolean" || typeof value === "number") {
        settings.push({ name, value: String(value) });
      } else {
        settings.push({ name, value });
      }
    };

    // Component-specific content/choices.
    if (component === "TextBlock") {
      addSetting("value", field.content ?? field.description ?? "");
    }
    const choiceField = field.type === "radio" || field.type === "checkboxes" || field.type === "select" || field.type === "checkbox";
    if (choiceField) {
      let options = field.options ?? [];
      if (field.type === "checkbox" && options.length === 0) {
        const ticked = typeof extJadu.tickedValue === "string" && extJadu.tickedValue ? extJadu.tickedValue : "true";
        options = [{ value: ticked, label: field.label || "Yes" }];
      }
      if (options.length > 0) {
        addSetting(
          "answers",
          JSON.stringify(
            options.map((option) => ({
              value: String(option.value),
              text: option.label,
              data: "",
              internal: false,
            })),
          ),
        );
      }
      if ((field.type === "select" || field.type === "radio") && field.selectLabel) addSetting("empty_option", field.selectLabel);
      if (options.some((option) => option.disabled)) {
        issues.push({
          severity: "warning",
          code: "jadu-export-choice-disabled-unsupported",
          message: `Disabled choices on "${field.key}" are not represented in Jadu answer settings and were exported as enabled.`,
          path,
        });
      }
    }

    // Validation settings.
    const validation = field.validation;
    const extValidationCode = typeof extJadu.validationCode === "string" ? extJadu.validationCode : undefined;
    let validationEmitted = false;
    if (validation?.pattern) {
      const flags = (validation.patternFlags ?? "").replace(/[gy]/g, "");
      if (!flags && validation.pattern === EMAIL_PATTERN) {
        addSetting("validation", "4");
        validationEmitted = true;
        if (validation.patternMessage && validation.patternMessage !== "Enter a valid email address") addSetting("validation_message", validation.patternMessage);
      } else if (!flags && validation.pattern === PHONE_PATTERN) {
        addSetting("validation", "7");
        validationEmitted = true;
        if (validation.patternMessage && validation.patternMessage !== "Enter a valid phone number") addSetting("validation_message", validation.patternMessage);
      } else {
        issues.push({
          severity: "warning",
          code: "jadu-export-validation-unsupported",
          message: `Regex validation on "${field.key}" is not representable as a Jadu validation code and was dropped.`,
          path,
        });
      }
    } else if (extValidationCode) {
      addSetting("validation", extValidationCode);
      validationEmitted = true;
      if (validation?.patternMessage) addSetting("validation_message", validation.patternMessage);
    }
    if (validation?.maxLength !== undefined && validation.maxLength > 0) {
      addSetting("answer_length", validation.maxLength);
      if (validation.maxLengthMessage) addSetting("answer_length_message", validation.maxLengthMessage);
    }
    if (validation?.minLength !== undefined) {
      issues.push({
        severity: "warning",
        code: "jadu-export-validation-unsupported",
        message: `Minimum length on "${field.key}" is not representable in Jadu validation settings and was dropped.`,
        path,
      });
    }
    if (validation && (validation.min !== undefined || validation.max !== undefined)) {
      if (field.type === "date" && validation.min !== undefined && validation.max !== undefined) {
        addSetting("accept_only_dates_in_range", true);
        addSetting("accept_only_dates_in_range_start", String(validation.min));
        addSetting("accept_only_dates_in_range_end", String(validation.max));
      } else {
        issues.push({
          severity: "warning",
          code: "jadu-export-validation-unsupported",
          message: `Range validation on "${field.key}" is not representable in Jadu validation settings and was dropped.`,
          path,
        });
      }
    }
    if (validation?.minSelected !== undefined || validation?.maxSelected !== undefined) {
      issues.push({
        severity: "warning",
        code: "jadu-export-validation-unsupported",
        message: `Selection count validation on "${field.key}" is not representable in Jadu validation settings and was dropped.`,
        path,
      });
    }
    if (validation?.custom) {
      issues.push({
        severity: "warning",
        code: "jadu-export-validation-unsupported",
        message: `Custom validation expression on "${field.key}" is not representable in Jadu validation settings and was dropped.`,
        path,
      });
    }
    if (validation?.maxFiles !== undefined && validation.maxFiles > 0) addSetting("restrict-number-count", validation.maxFiles);
    if (validation?.accept?.length) addSetting("restrict-types", validation.accept.join(","));
    if (validation && (validation.maxFileSizeMb !== undefined || validation.fileTypeMessage || validation.maxFilesMessage)) {
      issues.push({
        severity: "warning",
        code: "jadu-export-validation-unsupported",
        message: `Some file validation settings on "${field.key}" are not representable in Jadu and were dropped.`,
        path,
      });
    }
    if (field.type === "date" && extJadu.dateRestriction === "past") addSetting("accept_only_past_dates", true);

    // Basic question settings.
    if (field.required === true) {
      addSetting("required", true);
      if (field.requiredMessage) addSetting("required_message", field.requiredMessage);
    }
    if (field.hint) addSetting("help", field.hint);
    if (field.placeholder) addSetting("placeholder", field.placeholder);
    if (field.layout?.rows !== undefined) addSetting("rows", field.layout.rows);
    if (field.layout?.columns !== undefined) addSetting("cols", field.layout.columns);
    if (field.layout?.labelPosition === "hidden") addSetting("hide_label", true);
    if (field.readOnly === true) addSetting("readonly", true);
    if (field.defaultValue !== undefined && field.defaultValue !== null && field.defaultValue !== "") {
      const stored =
        typeof field.defaultValue === "string" || typeof field.defaultValue === "number" || typeof field.defaultValue === "boolean"
          ? String(field.defaultValue)
          : JSON.stringify(field.defaultValue);
      addSetting("default_value", stored);
      if (field.type === "hidden") addSetting("value", stored);
    }
    if (extJadu.internalOnly === true) addSetting("internal_only", true);
    if (extJadu.publicOnly === true) addSetting("public_only", true);
    if (typeof extJadu.inputPurpose === "string" && extJadu.inputPurpose) addSetting("input_purpose", extJadu.inputPurpose);

    // Preserve unknown component settings captured on import.
    const extSettings = asRecord(extJadu.settings);
    if (extSettings) {
      for (const [key, value] of Object.entries(extSettings)) addSetting(key, value);
    }
    void validationEmitted;

    return {
      componentGUID,
      settings,
      name: rawName,
      title: field.label ?? "",
      discr: "question",
    };
  };

  /* ---- Page sections and templates -------------------------------------- */

  const usedSectionNames = new Set<string>(["main"]);
  const nextNestedSectionName = (preferred: string, fallback: string): string => {
    const base = toNeutralIdentifier(preferred, fallback);
    const stem = base === "main" ? "main_section" : base;
    let candidate = stem;
    let suffix = 2;
    while (usedSectionNames.has(candidate) || usedQuestionNames.has(candidate)) {
      candidate = `${stem}_${suffix}`;
      suffix += 1;
    }
    usedSectionNames.add(candidate);
    return candidate;
  };

  const makePageSection = (name: string, title: string, level: BuiltLevel): JaduPageSectionOut => ({
    showTitle: null,
    clause: null,
    clauseType: null,
    data: null,
    hideInitially: null,
    triggerQuestionName: null,
    triggerQuestionSecondaryField: null,
    triggerQuestionSection: null,
    triggerOperator: null,
    triggerAnswerValue: "",
    isRepeatableQuestion: null,
    repeatableQuestionSettings: [],
    name,
    title,
    questions: level.questions,
    structure: JSON.stringify(level.nodes),
    discr: "section",
  });

  const applySectionTrigger = (section: JaduPageSectionOut, visibleWhen: string | undefined, path: string): void => {
    if (!visibleWhen) return;
    const { trigger, error } = triggerFromCondition(visibleWhen, rawNameByKey);
    if (!trigger) {
      issues.push({
        severity: "warning",
        code: "jadu-export-visibility-unsupported",
        message: `Visibility expression on "${path}" could not be mapped to a Jadu section trigger: ${error ?? "unsupported expression"}.`,
        path,
      });
      return;
    }
    section.triggerQuestionName = trigger.questionName;
    section.triggerOperator = trigger.operator;
    section.triggerAnswerValue = trigger.answerValue;
    section.hideInitially = trigger.hideInitially;
  };

  const repeatableSettingsFor = (field: NeutralField): JaduSettingOut[] => {
    const settings: JaduSettingOut[] = [];
    if (field.minItems !== undefined) settings.push({ name: "required-count", value: String(field.minItems) });
    if (field.maxItems !== undefined) settings.push({ name: "max-answer-count", value: String(field.maxItems) });
    if (field.addLabel) settings.push({ name: "button_label", value: field.addLabel });
    return settings;
  };

  const buildPageSectionsFor = (section: NeutralSection): JaduPageSectionOut[] => {
    const nestedSections: JaduPageSectionOut[] = [];

    const buildNested = (field: NeutralField, isRepeater: boolean, path: string): JaduPageSectionOut => {
      const name = nextNestedSectionName(field.key, isRepeater ? "repeat" : "section");
      const level: BuiltLevel = { questions: [], nodes: [] };
      for (const child of field.children ?? []) {
        addFieldToLevel(child, level, `${path}.${child.key}`);
      }
      const nested = makePageSection(name, field.label ?? "", level);
      if (isRepeater) {
        nested.isRepeatableQuestion = true;
        nested.repeatableQuestionSettings = repeatableSettingsFor(field);
      }
      if (field.visibleWhen) applySectionTrigger(nested, field.visibleWhen, path);
      if (field.requiredWhen) {
        issues.push({
          severity: "warning",
          code: "jadu-export-required-when-unsupported",
          message: `Conditional required expression on "${field.key}" is not representable in Jadu and was dropped.`,
          path,
        });
      }
      if (field.readOnlyWhen) {
        issues.push({
          severity: "warning",
          code: "jadu-export-readonly-when-unsupported",
          message: `Conditional read-only expression on "${field.key}" is not representable in Jadu and was dropped.`,
          path,
        });
      }
      nestedSections.push(nested);
      return nested;
    };

    function addFieldToLevel(field: NeutralField, level: BuiltLevel, path: string): void {
      if (field.type === "calculated" && logicSpecByKey.has(field.key)) {
        return;
      }
      if (field.type === "divider" || field.type === "button") {
        issues.push({
          severity: "warning",
          code: "jadu-export-field-omitted",
          message: `Field "${field.key}" of type "${field.type}" has no Jadu component and was omitted.`,
          path,
        });
        return;
      }
      if (field.requiredWhen) {
        issues.push({
          severity: "warning",
          code: "jadu-export-required-when-unsupported",
          message: `Conditional required expression on "${field.key}" is not representable in Jadu and was dropped.`,
          path,
        });
      }
      if (field.readOnlyWhen) {
        issues.push({
          severity: "warning",
          code: "jadu-export-readonly-when-unsupported",
          message: `Conditional read-only expression on "${field.key}" is not representable in Jadu and was dropped.`,
          path,
        });
      }
      if (field.type === "group" || field.type === "repeater") {
        const nested = buildNested(field, field.type === "repeater", path);
        level.nodes.push({ type: "section", name: nested.name });
        return;
      }
      const rawName = rawNameByKey.get(field.key) ?? toNeutralIdentifier(field.key, "question");
      const question = buildQuestion(field, rawName, path);
      if (field.visibleWhen) {
        const { trigger, error } = triggerFromCondition(field.visibleWhen, rawNameByKey);
        if (trigger) {
          const wrapperName = nextNestedSectionName(`${field.key}_conditional`, "conditional");
          const wrapperLevel: BuiltLevel = { questions: [question], nodes: [{ type: "question", name: rawName }] };
          const wrapper = makePageSection(wrapperName, "", wrapperLevel);
          wrapper.triggerQuestionName = trigger.questionName;
          wrapper.triggerOperator = trigger.operator;
          wrapper.triggerAnswerValue = trigger.answerValue;
          wrapper.hideInitially = trigger.hideInitially;
          nestedSections.push(wrapper);
          level.nodes.push({ type: "section", name: wrapperName });
          return;
        }
        issues.push({
          severity: "warning",
          code: "jadu-export-visibility-unsupported",
          message: `Visibility expression on "${field.key}" could not be mapped to a Jadu section trigger: ${error ?? "unsupported expression"}.`,
          path,
        });
      }
      level.questions.push(question);
      level.nodes.push({ type: "question", name: rawName });
    }

    const rootLevel: BuiltLevel = { questions: [], nodes: [] };
    for (const field of section.fields) {
      addFieldToLevel(field, rootLevel, `sections.${section.id}.${field.key}`);
    }
    const rootSection = makePageSection("main", "main", rootLevel);
    applySectionTrigger(rootSection, section.visibleWhen, `sections.${section.id}`);
    if (section.validation) {
      issues.push({
        severity: "warning",
        code: "jadu-export-section-validation-unsupported",
        message: `Section validation on "${section.title || section.id}" is not representable in Jadu and was dropped.`,
        path: `sections.${section.id}`,
      });
    }
    return [rootSection, ...nestedSections];
  };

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

  const branches: JaduBranchOut[] = [];
  const stageById = new Map((form.flow?.stages ?? []).map((stage) => [stage.id, stage]));
  const warnedStages = new Set<string>();
  const resolveStageTarget = (stageId: string): string | null | undefined => {
    if (stageId === "confirmation") return "Confirmation";
    const stage = stageById.get(stageId);
    if (!stage) return undefined;
    if (stage.type === "confirmation") return "Confirmation";
    if (stage.type === "form") {
      const section = stage.sectionId ? form.sections.find((candidate) => candidate.id === stage.sectionId) : undefined;
      if (section) return pageIdBySectionId.get(section.id);
      return undefined;
    }
    return undefined;
  };
  const warnStageUnsupported = (stageId: string, stageType: string, title: string): void => {
    const key = `${stageId}`;
    if (warnedStages.has(key)) return;
    warnedStages.add(key);
    issues.push({
      severity: "warning",
      code: "jadu-export-flow-stage-unsupported",
      message: `Flow stage "${title}" (type "${stageType}") has no Jadu page equivalent; its branching/actions were exported on a best-effort basis.`,
      path: `flow.stages.${stageId}`,
    });
  };

  const flow = form.flow;
  if (flow) {
    for (const stage of flow.stages) {
      if (stage.type === "confirmation") continue;
      if (stage.type !== "form") {
        warnStageUnsupported(stage.id, stage.type, stage.title);
        if (stage.condition) {
          issues.push({
            severity: "warning",
            code: "jadu-export-flow-condition-unsupported",
            message: `Condition on flow stage "${stage.title}" is not representable in Jadu branching and was dropped.`,
            path: `flow.stages.${stage.id}`,
          });
        }
        continue;
      }
      const section = stage.sectionId ? form.sections.find((candidate) => candidate.id === stage.sectionId) : undefined;
      const pageId = section ? pageIdBySectionId.get(section.id) : undefined;
      if (!section || !pageId) {
        issues.push({
          severity: "warning",
          code: "jadu-export-flow-stage-unsupported",
          message: `Form flow stage "${stage.title}" does not reference an exported section and has no Jadu page.`,
          path: `flow.stages.${stage.id}`,
        });
        continue;
      }
      const defaultRoute = stage.routes?.find((route) => !route.when);
      const defaultNextId = stage.next !== undefined && stage.next !== null ? stage.next : (defaultRoute?.next ?? null);
      let defaultTarget: string | null | undefined;
      if (defaultNextId === null) {
        defaultTarget = null;
      } else {
        defaultTarget = resolveStageTarget(defaultNextId);
        if (defaultTarget === undefined) {
          issues.push({
            severity: "warning",
            code: "jadu-export-flow-target-unsupported",
            message: `Flow stage "${stage.title}" continues to "${defaultNextId}", which has no Jadu page target.`,
            path: `flow.stages.${stage.id}`,
          });
        }
      }
      if (defaultTarget !== undefined) {
        branches.push({
          pageID: pageId,
          clause: null,
          clauseType: null,
          data: null,
          ruleNumber: 1,
          conditionNumber: 1,
          goToPageID: defaultTarget,
        });
      }
      let ruleNumber = 1;
      for (const route of stage.routes ?? []) {
        if (!route.when) continue;
        ruleNumber += 1;
        const target = resolveStageTarget(route.next);
        if (target === undefined) {
          issues.push({
            severity: "warning",
            code: "jadu-export-flow-target-unsupported",
            message: `Route on flow stage "${stage.title}" targets "${route.next}", which has no Jadu page target.`,
            path: `flow.stages.${stage.id}`,
          });
          continue;
        }
        const translated = translateSimpleCondition(route.when, `flow.stages.${stage.id}`);
        if (!translated.expression) {
          issues.push({
            severity: "warning",
            code: "jadu-export-route-condition-unsupported",
            message: `Route condition "${route.when}" on stage "${stage.title}" may not be understood by the Jadu converter and was exported verbatim.`,
            path: `flow.stages.${stage.id}`,
          });
        }
        branches.push({
          pageID: pageId,
          clause: route.when,
          clauseType: null,
          data: null,
          ruleNumber,
          conditionNumber: 1,
          goToPageID: target,
        });
      }
    }
    if (flow.start) {
      const startTarget = resolveStageTarget(flow.start);
      if (startTarget !== undefined) {
        branches.push({
          pageID: "Start",
          clause: null,
          clauseType: null,
          data: null,
          ruleNumber: 1,
          conditionNumber: 1,
          goToPageID: startTarget,
        });
      } else {
        issues.push({
          severity: "warning",
          code: "jadu-export-start-unsupported",
          message: `Flow start stage "${flow.start}" does not map to a Jadu page; the first page will be used as the start.`,
          path: "flow.start",
        });
      }
    }
  }
  files["structure/branching.json"] = jsonFile(branches);

  /* ---- Actions: rules and templates ------------------------------------- */

  const usedActionTemplateIds = new Set<number>();
  const usedRuleActionIds = new Set<number>();
  interface RuleGroup {
    title: string;
    runtime: string;
    when?: string;
    actions: Array<{ action: NeutralAction; templateId: number; actionType: string }>;
  }
  const ruleGroups: RuleGroup[] = [];
  let lastGroupKey: string | undefined;

  const buildPlaceholder = (raw: unknown, index: number): unknown => {
    const record = asRecord(raw);
    if (!record) return null;
    const type = typeof record.type === "string" && record.type ? record.type : "static";
    const lowerType = type.toLowerCase();
    const field =
      typeof record.field === "string" || typeof record.field === "number" ? String(record.field) : String(index);
    const fieldKey = typeof record.field_key === "string" ? record.field_key : undefined;
    const rawValue = record.value;
    let inner: Record<string, unknown>;
    if (lowerType === "answer" || lowerType === "question") {
      const rawName =
        fieldKey !== undefined
          ? (rawNameByKey.get(fieldKey) ?? fieldKey)
          : typeof rawValue === "string"
            ? (rawNameByKey.get(rawValue) ?? rawValue)
            : "";
      inner = { type: "answer", value: rawName };
    } else if (lowerType === "logic") {
      let logicValue: unknown;
      if (fieldKey !== undefined && logicIdByKey.has(fieldKey)) logicValue = String(logicIdByKey.get(fieldKey));
      else if (typeof rawValue === "string" && oldLogicIdToNew.has(rawValue)) logicValue = oldLogicIdToNew.get(rawValue);
      else if (typeof rawValue === "string" || typeof rawValue === "number") logicValue = String(rawValue);
      else if (rawValue !== undefined) logicValue = rawValue;
      inner = { type: "logic", value: logicValue ?? "" };
    } else if (lowerType === "variable") {
      inner = { type: "formvariable" };
      if (typeof rawValue === "string") inner.guid = rawValue;
      else if (rawValue !== undefined) inner.value = rawValue;
    } else {
      inner = { type, value: rawValue ?? "" };
    }
    return { field, mapping: inner, contentType: "ActionTemplateMapping" };
  };

  const addAction = (action: NeutralAction, path: string): void => {
    const config = action.config ?? {};
    const type = String(action.type ?? "").toLowerCase();
    const configuredActionType = typeof config.actionType === "string" && config.actionType.trim() !== "" ? config.actionType : undefined;
    let actionType: string;
    let kind: "message" | "email" | "integration" | "custom";
    if (type === "message") {
      actionType = configuredActionType ?? COMPLETE_PAGE_ACTION;
      kind = "message";
    } else if (type === "email") {
      actionType = configuredActionType ?? EMAIL_ACTION;
      kind = "email";
    } else if (type === "integration") {
      actionType = configuredActionType ?? CREATE_CASE_ACTION_HASH;
      kind = "integration";
    } else if (type === "custom") {
      actionType = configuredActionType ?? "Jadu\\XFormsPro\\Form\\Rules\\Actions\\Custom\\CustomActionType";
      kind = "custom";
    } else {
      actionType = configuredActionType ?? `Jadu\\XFormsPro\\Form\\Rules\\Actions\\Custom\\${toNeutralIdentifier(type || "custom", "custom")}ActionType`;
      kind = "custom";
      issues.push({
        severity: "warning",
        code: "jadu-export-action-type-approximated",
        message: `Action type "${action.type}" is not a native Jadu action kind and will be recovered as a custom action.`,
        path,
      });
    }

    const templateId = uniqueNumber(`${form.id}:action-template:${action.id ?? action.type}:${usedActionTemplateIds.size}`, usedActionTemplateIds, 2000, 900000);
    const title =
      action.title ??
      (kind === "message"
        ? "Submission message"
        : kind === "email"
          ? "Jadu email action"
          : kind === "integration"
            ? "Create case"
            : "Jadu action");

    const rawMappings = asRecord(config.mappings);
    const rawPlaceholders = asRecord(config.placeholders);
    const mappingEntries: Array<[string, string]> = [];
    const pushMapping = (field: string, value: unknown): void => {
      const text =
        typeof value === "string"
          ? value
          : typeof value === "number" || typeof value === "boolean"
            ? String(value)
            : value === null || value === undefined
              ? ""
              : JSON.stringify(value);
      mappingEntries.push([field, text]);
    };
    if (rawMappings) {
      for (const [field, value] of Object.entries(rawMappings)) pushMapping(field, value);
    } else if (kind === "message") {
      pushMapping("content", configString(config, ["message", "text", "content"]) ?? action.title ?? "");
    } else if (kind === "email") {
      const to = configString(config, ["to", "recipients", "emailRecipients"]);
      const from = configString(config, ["from", "replyTo"]);
      const subject = configString(config, ["subject"]);
      const content = configString(config, ["body", "message", "content", "text"]);
      if (to !== undefined) pushMapping("template-to", to);
      if (from !== undefined) pushMapping("template-from", from);
      if (subject !== undefined) pushMapping("template-subject", subject);
      if (content !== undefined) pushMapping("content", content);
    } else if (kind === "integration") {
      for (const [key, value] of Object.entries(config)) {
        if (["actionType", "ruleTitle", "runtime", "placeholders", "mappings"].includes(key)) continue;
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") pushMapping(key, value);
      }
      if (mappingEntries.length === 0) {
        const target = configString(config, ["caseType", "service", "url", "name", "title"]);
        if (target !== undefined) pushMapping("case-type", target);
      }
    } else {
      for (const [key, value] of Object.entries(config)) {
        if (["actionType", "ruleTitle", "runtime", "placeholders", "mappings", "rawType", "properties", "class", "className", "name"].includes(key)) continue;
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") pushMapping(key, value);
      }
      if (mappingEntries.length === 0) {
        const value = configString(config, ["url", "endpoint", "value", "properties", "class", "name"]);
        if (value !== undefined) pushMapping("content", value);
      }
    }

    const mappings: JaduActionMappingOut[] = mappingEntries.map(([destination, value]) => {
      const placeholderList = rawPlaceholders && Array.isArray(rawPlaceholders[destination]) ? (rawPlaceholders[destination] as unknown[]) : [];
      const contentPlaceholders = placeholderList.map((entry, index) => buildPlaceholder(entry, index)).filter((entry) => entry !== null);
      return {
        destination,
        source: { value, type: "formstaticmapping" },
        label: destination,
        ...(contentPlaceholders.length > 0 ? { contentPlaceholders } : {}),
      };
    });
    const template: JaduActionTemplateOut = { id: templateId, actionType, title, mappings };
    files[`actions/templates/${templateId}-${fileSlug(title, "action")}.json`] = jsonFile(template);

    const runtime = typeof config.runtime === "string" && config.runtime ? config.runtime : "on-submit";
    const ruleTitle = typeof config.ruleTitle === "string" && config.ruleTitle ? config.ruleTitle : "On Submit";
    const when = action.when;
    if (when) {
      const translated = translateSimpleCondition(when, path);
      if (!translated.expression) {
        issues.push({
          severity: "warning",
          code: "jadu-export-action-condition-unsupported",
          message: `Condition "${when}" on action "${action.title ?? action.id ?? action.type}" may not be understood by the Jadu converter and was exported verbatim.`,
          path,
        });
      }
    }
    const groupKey = `${runtime}\u0000${ruleTitle}\u0000${when ?? ""}`;
    if (lastGroupKey === groupKey && ruleGroups.length > 0) {
      ruleGroups[ruleGroups.length - 1]!.actions.push({ action, templateId, actionType });
    } else {
      ruleGroups.push({ title: ruleTitle, runtime, when, actions: [{ action, templateId, actionType }] });
      lastGroupKey = groupKey;
    }
  };

  const flowActions: Array<{ action: NeutralAction; path: string }> = [];
  for (const stage of form.flow?.stages ?? []) {
    for (const action of stage.actions ?? []) {
      flowActions.push({ action, path: `flow.stages.${stage.id}.actions.${action.id ?? action.type}` });
    }
  }
  const coveredMessages = new Set<string>();
  const coveredRecipients = new Set<string>();
  const coveredSenders = new Set<string>();
  for (const { action } of flowActions) {
    const config = action.config ?? {};
    const type = String(action.type ?? "").toLowerCase();
    if (type === "message") {
      const mappings = asRecord(config.mappings);
      const message = configString(config, ["message", "text", "content"]) ?? (typeof mappings?.content === "string" ? mappings.content : undefined) ?? action.title;
      if (message) coveredMessages.add(message);
    } else if (type === "email") {
      const mappings = asRecord(config.mappings);
      const to = configString(config, ["to", "recipients", "emailRecipients", "template-to"]) ?? (typeof mappings?.["template-to"] === "string" ? mappings["template-to"] : undefined);
      if (to) {
        for (const address of to.split(/[;,]/).map((entry) => entry.trim()).filter(Boolean)) coveredRecipients.add(address);
      }
      const from = configString(config, ["from", "replyTo", "template-from"]) ?? (typeof mappings?.["template-from"] === "string" ? mappings["template-from"] : undefined);
      if (from) coveredSenders.add(from);
    }
  }
  for (const { action, path } of flowActions) addAction(action, path);

  const submission = form.submission;
  if (submission?.message && !coveredMessages.has(submission.message)) {
    addAction({ type: "message", title: "Submission message", config: { message: submission.message } }, "submission.message");
  }
  if (submission?.emailRecipients?.length) {
    const missing = submission.emailRecipients.filter((address) => !coveredRecipients.has(address));
    const needsFrom = Boolean(submission.replyTo && !coveredSenders.has(submission.replyTo));
    if (missing.length > 0 || needsFrom) {
      const config: Record<string, unknown> = {};
      if (missing.length > 0) config.to = missing.join("; ");
      else if (submission.emailRecipients[0]) config.to = submission.emailRecipients[0];
      if (needsFrom && submission.replyTo) config.from = submission.replyTo;
      addAction({ type: "email", title: "Email to service", config }, "submission.emailRecipients");
    }
  }
  if (submission?.redirectUrl) {
    addAction(
      { type: "redirect", title: "Redirect", config: { mappings: { url: submission.redirectUrl } } },
      "submission.redirectUrl",
    );
  }
  if (submission?.api) {
    issues.push({
      severity: "warning",
      code: "jadu-export-submission-api-unsupported",
      message: "Submission API endpoint is not representable in Jadu and was dropped.",
      path: "submission.api",
    });
  }
  if (submission?.continueLabel && submission.continueLabel !== "Submit") {
    issues.push({
      severity: "warning",
      code: "jadu-export-continue-label-unsupported",
      message: `Submit button label "${submission.continueLabel}" is not representable in Jadu and will be recovered as "Submit".`,
      path: "submission.continueLabel",
    });
  }

  ruleGroups.forEach((group, ruleIndex) => {
    const ruleActions: JaduRuleActionOut[] = group.actions.map((entry, actionIndex) => ({
      id: uniqueNumber(`${form.id}:rule-action:${ruleIndex}:${actionIndex}:${entry.action.id ?? entry.action.type}`, usedRuleActionIds, 1000, 900000),
      actionType: entry.actionType,
      template: entry.templateId,
      inputs: [],
      actionNotifications: [],
    }));
    const rule: JaduRuleOut = {
      title: group.title,
      position: ruleIndex,
      runtime: group.runtime,
      actions: ruleActions,
      enabled: true,
      clauseGroups: [],
      clauseStructure: group.when ? [[{ clause: group.when }]] : [],
    };
    files[`actions/rules/${String(ruleIndex).padStart(4, "0")}-${fileSlug(group.title, "rule")}.json`] = jsonFile(rule);
  });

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

/** Package a neutral form as a Jadu XFP ZIP archive that `jaduZipToNeutral` can read. */
export function exportNeutralToJaduZip(form: NeutralForm, options: JaduExportOptions = {}): Uint8Array {
  const { files } = exportNeutralToJaduFiles(form, options);
  const entries: Record<string, Uint8Array> = {};
  for (const [path, content] of Object.entries(files)) entries[path] = strToU8(content);
  return zipSync(entries);
}
