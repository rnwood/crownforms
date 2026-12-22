import type { ConversionIssue } from "../../model/types";
import { toFieldIdentifier } from "../../model/types";
import { formatCrownFormula, type CrownFormulaNode } from "../../expression/formula";
import {
  astSource,
  expressionFromNode,
  mapProgram,
  parseScript,
  staticMemberPath,
  type AstNode,
  type ParsedScript,
  type ParseScriptOptions,
  type ScriptExpression,
  type ScriptMapperContext,
  type ScriptParseIssue,
  type ScriptPlan,
  type ScriptTrigger,
} from "../../script";
import type { Program } from "acorn";

/**
 * AST-based translator and plan mapper for GOSS iCM form scripts.
 *
 * GOSS stores show/hide logic as small JavaScript event handlers that call
 * `helper.hideField(...)` / `helper.showField(...)` inside `if` blocks. This
 * module parses that subset with Acorn (via the shared `script/` bridge),
 * symbolically executes it and emits per-field Crown Expression visibility
 * formulas. Handlers outside the subset are left untouched and reported as
 * conversion issues; their raw source remains in the converted form's vendor
 * extensions.
 *
 * Independently, every parsed script is mapped onto a `ScriptPlan` targeting
 * the common `FormApi` method names so hosts can execute or inspect it without
 * ever evaluating raw vendor JavaScript.
 */

export interface GossVisibilityRule {
  field: string;
  expression: string;
}

/** A computed field value produced by `helper.updateFieldValue(...)` calls. */
export interface GossValueRule {
  field: string;
  expression: string;
}

export interface GossHandlerTranslation {
  visibility: GossVisibilityRule[];
  /** Conditional required-state rules from showFieldRequired/hideFieldRequired. */
  required: GossVisibilityRule[];
  /** Conditional read-only rules from disableField/enableField. */
  readOnly: GossVisibilityRule[];
  assignments: GossValueRule[];
  issues: ConversionIssue[];
  /** AST-mapped plan using common `FormApi` method names (never executed here). */
  plan: ScriptPlan;
}

export interface GossHandlerOptions {
  /** Field whose handler is being translated (for `value` references). */
  fieldKey?: string;
  /** Handler source label for issue paths. */
  label?: string;
  /** Maps a raw GOSS field NAME to its converted key. */
  resolveField?: (rawName: string) => string;
  /** Converted checkbox keys mapped to the vendor value produced when ticked. */
  checkboxValues?: Map<string, string>;
  /** Plan trigger; defaults to `change` for field handlers and `load` otherwise. */
  trigger?: ScriptTrigger;
  /** Optional script name recorded in `plan.source.scriptName`. */
  scriptName?: string;
  /** Optional section id recorded in `plan.source.sectionId`. */
  sectionId?: string;
  /** Optional source path recorded in `plan.source.path`. */
  path?: string;
}

export interface GossScriptPlanOptions {
  trigger?: ScriptTrigger;
  scriptName?: string;
  fieldKey?: string;
  sectionId?: string;
  path?: string;
  resolveField?: (rawName: string) => string;
  checkboxValues?: Map<string, string>;
  locals?: Iterable<string>;
}

/* -------------------------------------------------------------------------- */
/* Parsing (Acorn via shared script bridge)                                   */
/* -------------------------------------------------------------------------- */

interface ParsedHandlerSource {
  /** Source text whose offsets align with the AST nodes. */
  source: string;
  program?: Program;
  statements: AstNode[];
  issues: ScriptParseIssue[];
}

function parsedAstSource(parsed: ParsedScript): string {
  if (parsed.wrapped === "expression") return `(${parsed.source})`;
  if (parsed.wrapped === "function") return `async function __snippet__() {\n${parsed.source}\n}`;
  return parsed.source;
}

function extractBodyStatements(program: Program): AstNode[] {
  const body = Array.isArray(program.body) ? (program.body as unknown as AstNode[]) : [];
  if (body.length === 1) {
    const only = body[0]!;
    let candidate = only;
    if (candidate.type === "ExpressionStatement" && candidate.expression && typeof candidate.expression === "object") {
      candidate = candidate.expression as AstNode;
    }
    if (
      candidate.type === "FunctionDeclaration" ||
      candidate.type === "FunctionExpression" ||
      candidate.type === "ArrowFunctionExpression"
    ) {
      const fnBody = candidate.body as AstNode | undefined;
      if (fnBody?.type === "BlockStatement") {
        return Array.isArray(fnBody.body) ? (fnBody.body as AstNode[]) : [];
      }
      if (fnBody) {
        return [{ type: "ReturnStatement", argument: fnBody, start: fnBody.start, end: fnBody.end } as AstNode];
      }
    }
    if (candidate.type === "BlockStatement") {
      return Array.isArray(candidate.body) ? (candidate.body as AstNode[]) : [];
    }
  }
  return body;
}

function parseHandlerSource(source: string): ParsedHandlerSource {
  const raw = typeof source === "string" ? source : String(source ?? "");
  const trimmed = raw.trim();
  if (!trimmed) return { source: raw, statements: [], issues: [] };
  const attempts: Array<{ text: string; options: ParseScriptOptions }> = [
    { text: trimmed, options: {} },
    { text: trimmed, options: { wrap: "expression" } },
    { text: trimmed.replace(/;\s*$/, ""), options: { wrap: "expression" } },
    { text: trimmed, options: { wrap: "function" } },
  ];
  let lastIssues: ScriptParseIssue[] = [];
  for (const attempt of attempts) {
    const parsed = parseScript(attempt.text, attempt.options);
    if (parsed.program) {
      return {
        source: parsedAstSource(parsed),
        program: parsed.program,
        statements: extractBodyStatements(parsed.program),
        issues: [],
      };
    }
    if (parsed.issues.length > 0) lastIssues = parsed.issues;
  }
  return {
    source: trimmed,
    statements: [],
    issues: lastIssues.length > 0 ? lastIssues : [{ code: "parse-error", message: "Could not parse script source" }],
  };
}

/* -------------------------------------------------------------------------- */
/* ScriptPlan mapping (AST -> common FormApi method calls)                    */
/* -------------------------------------------------------------------------- */

interface GossHelperMapping {
  method: string;
  /** How literal field-name arguments should be resolved to converted keys. */
  kind: "fieldFirst" | "fieldValue" | "fieldValues" | "setFieldValue" | "fieldHint" | "pageValues" | "setPageValues" | "variables" | "validate" | "validateField" | "error" | "errorClearAll";
}

const HELPER_MAPPINGS: Record<string, GossHelperMapping> = {
  showField: { method: "showField", kind: "fieldFirst" },
  hideField: { method: "hideField", kind: "fieldFirst" },
  showFieldRequired: { method: "showFieldRequired", kind: "fieldFirst" },
  hideFieldRequired: { method: "hideFieldRequired", kind: "fieldFirst" },
  disableField: { method: "disableField", kind: "fieldFirst" },
  enableField: { method: "enableField", kind: "fieldFirst" },
  showActionButton: { method: "showField", kind: "fieldFirst" },
  hideActionButton: { method: "hideField", kind: "fieldFirst" },
  enableActionButton: { method: "enableField", kind: "fieldFirst" },
  disableActionButton: { method: "disableField", kind: "fieldFirst" },
  updateFieldHint: { method: "setFieldHint", kind: "fieldHint" },
  showFieldHint: { method: "clearFieldHint", kind: "fieldFirst" },
  hideFieldHint: { method: "setFieldHint", kind: "fieldHint" },
  showFieldOptional: { method: "setFieldRequired", kind: "fieldFirst" },
  hideFieldOptional: { method: "setFieldRequired", kind: "fieldFirst" },
  queryFieldValue: { method: "getFieldValue", kind: "fieldValue" },
  getFieldValue: { method: "getFieldValue", kind: "fieldValue" },
  getFieldValues: { method: "getFieldValues", kind: "fieldValues" },
  updateFieldValue: { method: "setFieldValue", kind: "setFieldValue" },
  setFieldValue: { method: "setFieldValue", kind: "setFieldValue" },
  getPageValues: { method: "getValues", kind: "pageValues" },
  setPageValues: { method: "setValues", kind: "setPageValues" },
  getVariable: { method: "getVariable", kind: "variables" },
  setVariable: { method: "setVariable", kind: "variables" },
  deleteVariable: { method: "deleteVariable", kind: "variables" },
  validatePage: { method: "validate", kind: "validate" },
  validateField: { method: "validateField", kind: "validateField" },
  errorDisplay: { method: "setError", kind: "error" },
  errorClear: { method: "clearError", kind: "error" },
  errorClearAll: { method: "clearErrors", kind: "errorClearAll" },
};

function isHelperCallPath(path: string[] | null): string | undefined {
  if (!path || path.length < 2) return undefined;
  if (path[path.length - 2] !== "helper") return undefined;
  return path[path.length - 1];
}

function resolveFieldArgument(expression: ScriptExpression, resolveField: (raw: string) => string): ScriptExpression {
  if (expression.kind === "literal" && typeof expression.value === "string") {
    return { kind: "literal", value: resolveField(expression.value) };
  }
  return expression;
}

function mapHelperCall(
  node: AstNode,
  context: ScriptMapperContext,
  resolveField: (raw: string) => string,
): ScriptExpression | undefined {
  const methodName = isHelperCallPath(staticMemberPath(node.callee));
  if (!methodName) return undefined;
  const mapping = HELPER_MAPPINGS[methodName];
  if (!mapping) return undefined;
  const rawArgs = Array.isArray(node.arguments) ? (node.arguments as AstNode[]) : [];
  const args = rawArgs.map((arg) => expressionFromNode(arg, context));
  const call = (method: string, mappedArgs: ScriptExpression[]): ScriptExpression => ({ kind: "call", method, args: mappedArgs });
  const withFirstField = (): ScriptExpression[] => {
    if (args.length === 0) return [];
    return [resolveFieldArgument(args[0]!, resolveField), ...args.slice(1)];
  };

  if (methodName === "showFieldHint" || methodName === "hideFieldHint" || methodName === "showFieldOptional" || methodName === "hideFieldOptional") {
    const target = resolveFieldArgument(args[0] ?? { kind: "literal", value: "" }, resolveField);
    if (methodName === "showFieldHint") return call("clearFieldHint", [target]);
    if (methodName === "hideFieldHint") return call("setFieldHint", [target, { kind: "literal", value: "" }]);
    return call("setFieldRequired", [target, { kind: "literal", value: methodName === "hideFieldOptional" }]);
  }
  switch (mapping.kind) {
    case "fieldFirst":
      return call(mapping.method, withFirstField());
    case "fieldHint":
      return call(mapping.method, withFirstField());
    case "validateField":
      return call(mapping.method, withFirstField());
    case "error":
      return call(mapping.method, withFirstField());
    case "errorClearAll":
      return call(mapping.method, args.length > 0 ? [resolveFieldArgument(args[0]!, resolveField)] : []);
    case "fieldValues":
      return call(mapping.method, withFirstField());
    case "fieldValue": {
      if (args.length === 0) return call(mapping.method, []);
      let fieldIndex = args.length - 1;
      if (methodName === "getFieldValue") {
        fieldIndex = 0;
      } else if (methodName === "queryFieldValue" && args.length >= 3) {
        // queryFieldValue(pageName, fieldName, defaultValue)
        fieldIndex = 1;
      }
      const fieldArg = resolveFieldArgument(args[fieldIndex] ?? args[0]!, resolveField);
      if (methodName === "getFieldValue" && args.length > 1) {
        // getFieldValue(fieldName, pageInstance)
        return call(mapping.method, [fieldArg, ...args.slice(1)]);
      }
      return call(mapping.method, [fieldArg]);
    }
    case "setFieldValue": {
      if (methodName === "updateFieldValue" && args.length >= 3) {
        // updateFieldValue(pageName, fieldName, value)
        return call(mapping.method, [resolveFieldArgument(args[1]!, resolveField), args[2]!]);
      }
      if (methodName === "updateFieldValue" && args.length === 2) {
        return call(mapping.method, [resolveFieldArgument(args[0]!, resolveField), args[1]!]);
      }
      // setFieldValue(fieldName, value [, pageInstance]) or partial updateFieldValue.
      return call(mapping.method, withFirstField());
    }
    case "pageValues":
      return call(mapping.method, []);
    case "setPageValues": {
      // setPageValues(pageName, pageData)
      if (args.length >= 2) return call(mapping.method, [args[1]!]);
      return call(mapping.method, args);
    }
    case "variables":
      return call(mapping.method, args);
    case "validate":
      return call(mapping.method, []);
  }
}

interface PlanBuildOptions {
  trigger?: ScriptTrigger;
  scriptName?: string;
  fieldKey?: string;
  sectionId?: string;
  path?: string;
  resolveField: (rawName: string) => string;
  locals?: Iterable<string>;
  autoRun?: boolean;
}

function buildScriptPlan(parsed: ParsedHandlerSource, options: PlanBuildOptions): ScriptPlan {
  const plan: ScriptPlan = {
    language: "crownforms/form-script/1",
    source: {
      vendor: "goss",
      ...(options.scriptName ? { scriptName: options.scriptName } : {}),
      ...(options.fieldKey ? { fieldKey: options.fieldKey } : {}),
      ...(options.sectionId ? { sectionId: options.sectionId } : {}),
      ...(options.path ? { path: options.path } : {}),
    },
    ...(options.trigger ? { trigger: options.trigger } : {}),
    ...(options.autoRun !== undefined ? { autoRun: options.autoRun } : {}),
    statements: [],
    unmapped: [],
    issues: parsed.issues,
  };
  if (!parsed.program) {
    if (parsed.source.trim() !== "") plan.unmapped.push(parsed.source.trim());
    return plan;
  }
  if (parsed.statements.length === 0) return plan;
  const unmapped = plan.unmapped;
  const context: ScriptMapperContext = {
    source: parsed.source,
    locals: new Set(options.locals ?? []),
    knownFunctions: new Set(),
    resolveIdentifier: (name) => {
      if (name === "value" && options.fieldKey) return { kind: "field", key: options.fieldKey };
      if (name === "undefined") return { kind: "literal", value: null };
      return undefined;
    },
    mapCallExpression: (node, mapperContext) => mapHelperCall(node, mapperContext, options.resolveField),
    unmapped: (snippetText) => {
      if (!unmapped.includes(snippetText)) unmapped.push(snippetText);
    },
  };
  const syntheticProgram = {
    type: "Program",
    start: 0,
    end: parsed.source.length,
    sourceType: "script",
    body: parsed.statements,
  } as unknown as Program;
  const mapped = mapProgram(syntheticProgram, context, true);
  plan.statements = mapped.statements;
  if (mapped.functions.length > 0) plan.functions = mapped.functions;
  return plan;
}

/** Parse a non-handler GOSS script property into a `ScriptPlan` (never executed). */
export function planGossScript(source: string, options: GossScriptPlanOptions = {}): ScriptPlan {
  const resolveField = options.resolveField ?? ((name: string) => toFieldIdentifier(name));
  const parsed = parseHandlerSource(source);
  return buildScriptPlan(parsed, {
    trigger: options.trigger,
    scriptName: options.scriptName,
    fieldKey: options.fieldKey ? resolveField(options.fieldKey) : undefined,
    sectionId: options.sectionId,
    path: options.path,
    resolveField,
    locals: options.locals,
    autoRun: true,
  });
}

/* -------------------------------------------------------------------------- */
/* Symbolic execution (Crown Expression rules)                                */
/* -------------------------------------------------------------------------- */

function literal(value: string | number | boolean | null): CrownFormulaNode {
  return { type: "literal", value };
}
function identifier(name: string): CrownFormulaNode {
  return { type: "identifier", path: [name] };
}
function isLiteral(node: CrownFormulaNode, value?: unknown): boolean {
  return node.type === "literal" && (value === undefined || node.value === value);
}
function not(node: CrownFormulaNode): CrownFormulaNode {
  if (node.type === "literal" && typeof node.value === "boolean") return literal(!node.value);
  if (node.type === "unary" && node.operator === "not") return node.argument;
  return { type: "unary", operator: "not", argument: node };
}
function and(left: CrownFormulaNode, right: CrownFormulaNode): CrownFormulaNode {
  if (isLiteral(left, false) || isLiteral(right, false)) return literal(false);
  if (isLiteral(left, true)) return right;
  if (isLiteral(right, true)) return left;
  if (JSON.stringify(left) === JSON.stringify(right)) return left;
  return { type: "logical", operator: "and", left, right };
}
function or(left: CrownFormulaNode, right: CrownFormulaNode): CrownFormulaNode {
  if (isLiteral(left, true) || isLiteral(right, true)) return literal(true);
  if (isLiteral(left, false)) return right;
  if (isLiteral(right, false)) return left;
  if (JSON.stringify(left) === JSON.stringify(right)) return left;
  return { type: "logical", operator: "or", left, right };
}

interface HandlerContext {
  helper: (args: AstNode[], env: Map<string, CrownFormulaNode>) => CrownFormulaNode;
}

function stringLiteralValue(node: AstNode): string | undefined {
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral") {
    const expressions = Array.isArray(node.expressions) ? node.expressions : [];
    const quasis = Array.isArray(node.quasis) ? (node.quasis as AstNode[]) : [];
    if (expressions.length === 0 && quasis.length === 1) {
      const cooked = (quasis[0] as { value?: { cooked?: unknown } }).value?.cooked;
      if (typeof cooked === "string") return cooked;
    }
  }
  return undefined;
}

function evaluateAstExpression(
  node: AstNode,
  env: Map<string, CrownFormulaNode>,
  context: HandlerContext,
): CrownFormulaNode {
  switch (node.type) {
    case "Literal": {
      const value = node.value;
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value === null) {
        return literal(value);
      }
      throw new Error("Unsupported handler literal");
    }
    case "TemplateLiteral": {
      const stringValue = stringLiteralValue(node);
      if (stringValue !== undefined) return literal(stringValue);
      throw new Error("Unsupported handler expression");
    }
    case "Identifier": {
      const name = String(node.name);
      if (env.has(name)) return env.get(name)!;
      if (name === "undefined") return literal(null);
      throw new Error(`Unsupported handler identifier "${name}"`);
    }
    case "MemberExpression":
      throw new Error("Unsupported handler member expression");
    case "CallExpression": {
      const args = Array.isArray(node.arguments) ? (node.arguments as AstNode[]) : [];
      return context.helper(args, env);
    }
    case "UnaryExpression": {
      const operator = String(node.operator);
      const argument = evaluateAstExpression(node.argument as AstNode, env, context);
      if (operator === "!") return not(argument);
      if (operator === "-" || operator === "+") return { type: "unary", operator, argument };
      throw new Error(`Unsupported handler operator "${operator}"`);
    }
    case "LogicalExpression": {
      const operator = String(node.operator);
      if (operator !== "&&" && operator !== "||") throw new Error(`Unsupported handler operator "${operator}"`);
      return {
        type: "logical",
        operator: operator === "&&" ? "and" : "or",
        left: evaluateAstExpression(node.left as AstNode, env, context),
        right: evaluateAstExpression(node.right as AstNode, env, context),
      };
    }
    case "ConditionalExpression":
      return {
        type: "conditional",
        test: evaluateAstExpression(node.test as AstNode, env, context),
        consequent: evaluateAstExpression(node.consequent as AstNode, env, context),
        alternate: evaluateAstExpression(node.alternate as AstNode, env, context),
      };
    case "BinaryExpression": {
      const operator = String(node.operator);
      const left = evaluateAstExpression(node.left as AstNode, env, context);
      const right = evaluateAstExpression(node.right as AstNode, env, context);
      switch (operator) {
        case "===":
        case "==":
          return { type: "binary", operator: "==", left, right };
        case "!==":
        case "!=":
          return { type: "binary", operator: "!=", left, right };
        case ">":
        case ">=":
        case "<":
        case "<=":
        case "+":
        case "-":
        case "*":
        case "/":
        case "%":
          return { type: "binary", operator: operator as "+", left, right };
        default:
          throw new Error(`Unsupported handler operator "${operator}"`);
      }
    }
    default:
      throw new Error("Unsupported handler expression");
  }
}

function collectStringArg(args: AstNode[], env: Map<string, CrownFormulaNode>): string[] | null {
  const values: string[] = [];
  for (const arg of args) {
    const literalValue = stringLiteralValue(arg);
    if (literalValue !== undefined) {
      values.push(literalValue);
    } else if (arg.type === "Identifier") {
      const name = String(arg.name);
      if (!env.has(name)) return null;
      const value = env.get(name)!;
      if (value.type === "literal" && typeof value.value === "string") values.push(value.value);
      else return null;
    } else {
      return null;
    }
  }
  return values;
}

function formatAstSnippet(node: AstNode): string {
  if (node.type === "CallExpression") {
    const callee = staticMemberPath(node.callee)?.join(".") ?? "call";
    return `${callee}(...)`;
  }
  if (node.type === "Identifier") return String(node.name);
  if (node.type === "Literal") return JSON.stringify(node.value);
  return String(node.type);
}

function isDomNoise(node: AstNode, source: string): boolean {
  // DOM housekeeping that has no effect on field visibility, e.g.
  // `if (document.activeElement != document.body) document.activeElement.blur();`
  const text = astSource(source, node);
  return text.includes("document") && (text.includes("blur") || text.includes("focus") || text.includes("activeElement"));
}

function helperMethod(callee: AstNode): string | undefined {
  if (callee.type !== "MemberExpression") return undefined;
  const object = callee.object as AstNode | undefined;
  if (!object || object.type !== "Identifier" || object.name !== "helper") return undefined;
  const property = callee.property as AstNode | undefined;
  if (!property) return undefined;
  if (!callee.computed && property.type === "Identifier" && typeof property.name === "string") return property.name;
  if (callee.computed && property.type === "Literal" && typeof property.value === "string") return property.value;
  return undefined;
}

/**
 * Translate a GOSS field or page init handler into per-field visibility rules.
 * Returns issues instead of throwing so a form import can continue when a
 * handler uses JavaScript outside the supported subset.
 */
export function translateGossHandler(source: string, options: GossHandlerOptions = {}): GossHandlerTranslation {
  const issues: ConversionIssue[] = [];
  const resolveField = options.resolveField ?? ((name: string) => toFieldIdentifier(name));
  const fieldKey = options.fieldKey ? resolveField(options.fieldKey) : undefined;
  const trigger = options.trigger ?? (fieldKey ? "change" : "load");
  const parsed = parseHandlerSource(source);
  const plan = buildScriptPlan(parsed, {
    trigger,
    scriptName: options.scriptName ?? "HANDLERS",
    fieldKey,
    sectionId: options.sectionId,
    path: options.path ?? options.label,
    resolveField,
    // Declarative visibility/required/read-only/value rules are applied by the
    // form model itself; the plan is kept for host-side execution in metadata.
    autoRun: false,
  });

  if (!parsed.program) {
    const message = parsed.issues[0]?.message ?? "parse error";
    issues.push({
      severity: "warning",
      code: "goss-handler-unsupported",
      message: `GOSS handler${options.label ? ` on ${options.label}` : ""} was not translated: ${message}`,
      path: options.label,
    });
    return { visibility: [], required: [], readOnly: [], assignments: [], issues, plan };
  }

  try {
    const statements = parsed.statements;
    const astSourceText = parsed.source;
    const visibility = new Map<string, CrownFormulaNode>();
    const requiredState = new Map<string, CrownFormulaNode>();
    const readOnlyState = new Map<string, CrownFormulaNode>();
    const assignments = new Map<string, CrownFormulaNode>();
    const env = new Map<string, CrownFormulaNode>();
    if (fieldKey) env.set("value", identifier(fieldKey));

    const evaluate = (expr: AstNode): CrownFormulaNode =>
      evaluateAstExpression(expr, env, {
        helper: (args) => {
          // Only queryFieldValue/getFieldValue reaches here; show/hide are handled as statements.
          if (args.length === 0) throw new Error("helper queryFieldValue requires an argument");
          const values = collectStringArg(args, env);
          if (!values || values.length === 0) throw new Error("helper queryFieldValue requires literal field names");
          return identifier(resolveField(values[values.length - 1]!));
        },
      });

    const normaliseCheckboxComparison = (node: CrownFormulaNode): CrownFormulaNode => {
      if (node.type !== "binary" || (node.operator !== "==" && node.operator !== "!=")) return node;
      const checkboxValues = options.checkboxValues;
      if (!checkboxValues) return node;
      const leftKey = node.left.type === "identifier" ? node.left.path[0] : undefined;
      const rightKey = node.right.type === "identifier" ? node.right.path[0] : undefined;
      if (leftKey && node.right.type === "literal" && typeof node.right.value === "string" && checkboxValues.get(leftKey) === node.right.value) {
        return { ...node, right: literal(true) };
      }
      if (rightKey && node.left.type === "literal" && typeof node.left.value === "string" && checkboxValues.get(rightKey) === node.left.value) {
        return { ...node, left: literal(true) };
      }
      return node;
    };

    const applyState = (
      state: Map<string, CrownFormulaNode>,
      rawTarget: string,
      value: boolean,
      path: CrownFormulaNode,
      initial: CrownFormulaNode,
    ): void => {
      const key = resolveField(rawTarget);
      const previous = state.get(key) ?? initial;
      const next = value ? or(path, and(not(path), previous)) : and(not(path), previous);
      state.set(key, next);
    };

    const applyVisibility = (rawTarget: string, value: boolean, path: CrownFormulaNode): void => {
      applyState(visibility, rawTarget, value, path, literal(true));
    };

    const applyAssignment = (rawTarget: string, value: CrownFormulaNode, path: CrownFormulaNode): void => {
      const key = resolveField(rawTarget);
      const previous = assignments.get(key);
      // GOSS field values are strings; coerce assigned expressions (including
      // missing queryFieldValue results) so conditional assignments are typed.
      const stringValue: CrownFormulaNode = { type: "call", callee: "text", arguments: [value] };
      let next: CrownFormulaNode;
      if (isLiteral(path, true)) next = stringValue;
      else if (isLiteral(path, false)) next = previous ?? { type: "identifier", path: [key] };
      else {
        next = {
          type: "conditional",
          test: path,
          consequent: stringValue,
          alternate: previous ?? { type: "identifier", path: [key] },
        };
      }
      assignments.set(key, next);
    };

    const execute = (statement: AstNode, path: CrownFormulaNode): void => {
      switch (statement.type) {
        case "EmptyStatement":
          return;
        case "BlockStatement": {
          const body = Array.isArray(statement.body) ? (statement.body as AstNode[]) : [];
          for (const child of body) execute(child, path);
          return;
        }
        case "VariableDeclaration": {
          const declarations = Array.isArray(statement.declarations) ? (statement.declarations as AstNode[]) : [];
          for (const declaration of declarations) {
            const id = declaration.id as AstNode | undefined;
            if (!id || id.type !== "Identifier") throw new Error("Unsupported handler statement");
            const init = declaration.init ? evaluate(declaration.init as AstNode) : literal(null);
            env.set(String(id.name), init);
          }
          return;
        }
        case "IfStatement": {
          const testNode = statement.test as AstNode;
          if (isDomNoise(testNode, astSourceText)) return;
          const test = normaliseCheckboxComparison(evaluate(testNode));
          execute(statement.consequent as AstNode, and(path, test));
          if (statement.alternate) execute(statement.alternate as AstNode, and(path, not(test)));
          return;
        }
        case "ExpressionStatement": {
          const expr = statement.expression as AstNode | undefined;
          if (!expr) return;
          if (isDomNoise(expr, astSourceText)) return;
          if (expr.type === "CallExpression") {
            const method = helperMethod(expr.callee as AstNode);
            if (method) {
              const args = Array.isArray(expr.arguments) ? (expr.arguments as AstNode[]) : [];
              if (method === "showField" || method === "hideField") {
                const values = collectStringArg(args, env);
                if (!values || values.length !== 1) throw new Error(`helper.${method} requires one literal field name`);
                applyVisibility(values[0]!, method === "showField", path);
                return;
              }
              if (method === "showFieldRequired" || method === "hideFieldRequired") {
                const values = collectStringArg(args, env);
                if (!values || values.length !== 1) throw new Error(`helper.${method} requires one literal field name`);
                applyState(requiredState, values[0]!, method === "showFieldRequired", path, literal(false));
                return;
              }
              if (method === "disableField" || method === "enableField") {
                const values = collectStringArg(args, env);
                if (!values || values.length !== 1) throw new Error(`helper.${method} requires one literal field name`);
                applyState(readOnlyState, values[0]!, method === "disableField", path, literal(false));
                return;
              }
              if (method === "updateFieldValue" || method === "setFieldValue") {
                if (args.length < 2) throw new Error(`helper.${method} requires a field and a value`);
                const target = evaluate(args[0]!);
                if (target.type !== "literal" || typeof target.value !== "string") {
                  throw new Error(`helper.${method} requires a literal field name`);
                }
                applyAssignment(target.value, evaluate(args[1]!), path);
                return;
              }
            }
          }
          throw new Error(`Unsupported handler statement: ${formatAstSnippet(expr)}`);
        }
        default:
          throw new Error("Unsupported handler statement");
      }
    };

    for (const statement of statements) execute(statement, literal(true));

    const rules: GossVisibilityRule[] = [];
    for (const key of [...visibility.keys()].sort()) {
      const expression = visibility.get(key)!;
      if (isLiteral(expression, true)) continue;
      rules.push({ field: key, expression: formatCrownFormula(expression, 0, false) });
    }
    const requiredRules: GossVisibilityRule[] = [];
    for (const key of [...requiredState.keys()].sort()) {
      const expression = requiredState.get(key)!;
      if (isLiteral(expression, false)) continue;
      requiredRules.push({ field: key, expression: formatCrownFormula(expression, 0, false) });
    }
    const readOnlyRules: GossVisibilityRule[] = [];
    for (const key of [...readOnlyState.keys()].sort()) {
      const expression = readOnlyState.get(key)!;
      if (isLiteral(expression, false)) continue;
      readOnlyRules.push({ field: key, expression: formatCrownFormula(expression, 0, false) });
    }
    const assignmentRules: GossValueRule[] = [];
    for (const key of [...assignments.keys()].sort()) {
      assignmentRules.push({ field: key, expression: formatCrownFormula(assignments.get(key)!, 0, false) });
    }
    return { visibility: rules, required: requiredRules, readOnly: readOnlyRules, assignments: assignmentRules, issues, plan };
  } catch (error) {
    issues.push({
      severity: "warning",
      code: "goss-handler-unsupported",
      message: `GOSS handler${options.label ? ` on ${options.label}` : ""} was not translated: ${error instanceof Error ? error.message : String(error)}`,
      path: options.label,
    });
    return { visibility: [], required: [], readOnly: [], assignments: [], issues, plan };
  }
}
