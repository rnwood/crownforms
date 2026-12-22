import type { ConversionIssue } from "./types";
import { toNeutralIdentifier } from "./types";
import { formatCrownFormula, type CrownFormulaNode } from "./formula";

/**
 * Best-effort translator for GOSS iCM form handlers.
 *
 * GOSS stores show/hide logic as small JavaScript event handlers that call
 * `helper.hideField(...)` / `helper.showField(...)` inside `if` blocks. This
 * module parses that subset, symbolically executes it and emits per-field Crown
 * Expression visibility formulas. Handlers outside the subset are left
 * untouched and reported as conversion issues; their raw source remains in the
 * neutral form's vendor extensions.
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
}

/* -------------------------------------------------------------------------- */
/* Tokenizer                                                                  */
/* -------------------------------------------------------------------------- */

type JsTokenType = "ident" | "string" | "number" | "punct" | "eof";
interface JsToken {
  type: JsTokenType;
  value: string;
  position: number;
}

function tokenizeJs(source: string): JsToken[] {
  const tokens: JsToken[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end === -1) throw new Error("Unterminated comment");
      i = end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      const start = i;
      i += 1;
      let value = "";
      while (i < source.length) {
        const c = source[i]!;
        if (c === "\\") {
          const next = source[i + 1] ?? "";
          value += next === "n" ? "\n" : next === "t" ? "\t" : next;
          i += 2;
          continue;
        }
        if (c === quote) {
          i += 1;
          tokens.push({ type: "string", value, position: start });
          break;
        }
        value += c;
        i += 1;
      }
      if (tokens[tokens.length - 1]?.position !== start) throw new Error("Unterminated string");
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < source.length && /[0-9.]/.test(source[i]!)) i += 1;
      tokens.push({ type: "number", value: source.slice(start, i), position: start });
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < source.length && /[A-Za-z0-9_$]/.test(source[i]!)) i += 1;
      tokens.push({ type: "ident", value: source.slice(start, i), position: start });
      continue;
    }
    const three = source.slice(i, i + 3);
    const two = source.slice(i, i + 2);
    if (["===", "!=="].includes(three)) {
      tokens.push({ type: "punct", value: three, position: i });
      i += 3;
      continue;
    }
    if (["==", "!=", "<=", ">=", "&&", "||"].includes(two)) {
      tokens.push({ type: "punct", value: two, position: i });
      i += 2;
      continue;
    }
    if ("{}()[];,.!+-*/%<>=?:".includes(ch)) {
      tokens.push({ type: "punct", value: ch, position: i });
      i += 1;
      continue;
    }
    throw new Error(`Unexpected character "${ch}" at position ${i}`);
  }
  tokens.push({ type: "eof", value: "", position: source.length });
  return tokens;
}

/* -------------------------------------------------------------------------- */
/* Parser                                                                     */
/* -------------------------------------------------------------------------- */

type JsExpr =
  | { type: "literal"; value: string | number | boolean | null }
  | { type: "identifier"; name: string }
  | { type: "member"; object: JsExpr; property: string }
  | { type: "call"; callee: JsExpr; args: JsExpr[] }
  | { type: "binary"; operator: string; left: JsExpr; right: JsExpr }
  | { type: "logical"; operator: "&&" | "||"; left: JsExpr; right: JsExpr }
  | { type: "unary"; operator: string; argument: JsExpr }
  | { type: "conditional"; test: JsExpr; consequent: JsExpr; alternate: JsExpr };

type JsStmt =
  | { type: "block"; body: JsStmt[] }
  | { type: "if"; test: JsExpr; consequent: JsStmt; alternate?: JsStmt }
  | { type: "var"; name: string; init: JsExpr }
  | { type: "expr"; expr: JsExpr }
  | { type: "empty" };

class JsParser {
  private pos = 0;
  constructor(private readonly tokens: JsToken[]) {}

  parseProgram(): JsStmt[] {
    const statements: JsStmt[] = [];
    while (this.peek().type !== "eof") statements.push(this.parseStatement());
    return statements;
  }

  private peek(offset = 0): JsToken {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)]!;
  }
  private next(): JsToken {
    const token = this.peek();
    if (token.type !== "eof") this.pos += 1;
    return token;
  }
  private isPunct(value: string, offset = 0): boolean {
    const token = this.peek(offset);
    return token.type === "punct" && token.value === value;
  }
  private matchPunct(value: string): boolean {
    if (this.isPunct(value)) {
      this.next();
      return true;
    }
    return false;
  }
  private expectPunct(value: string): JsToken {
    if (!this.isPunct(value)) throw new Error(`Expected "${value}" in handler`);
    return this.next();
  }
  private isWord(value: string, offset = 0): boolean {
    const token = this.peek(offset);
    return token.type === "ident" && token.value === value;
  }
  private expectIdent(): string {
    const token = this.peek();
    if (token.type !== "ident") throw new Error(`Expected identifier in handler`);
    this.next();
    return token.value;
  }

  private parseStatement(): JsStmt {
    if (this.isPunct("{")) return this.parseBlock();
    if (this.isPunct(";")) {
      this.next();
      return { type: "empty" };
    }
    if (this.isWord("if")) {
      this.next();
      this.expectPunct("(");
      const test = this.parseExpression();
      this.expectPunct(")");
      const consequent = this.parseStatement();
      let alternate: JsStmt | undefined;
      if (this.isWord("else")) {
        this.next();
        alternate = this.parseStatement();
      }
      return { type: "if", test, consequent, alternate };
    }
    if (this.isWord("var") || this.isWord("let") || this.isWord("const")) {
      this.next();
      const name = this.expectIdent();
      let init: JsExpr = { type: "literal", value: null };
      if (this.matchPunct("=")) init = this.parseExpression();
      this.matchPunct(";");
      return { type: "var", name, init };
    }
    const expr = this.parseExpression();
    this.matchPunct(";");
    return { type: "expr", expr };
  }

  private parseBlock(): JsStmt {
    this.expectPunct("{");
    const body: JsStmt[] = [];
    while (!this.isPunct("}")) {
      if (this.peek().type === "eof") throw new Error("Unterminated block in handler");
      body.push(this.parseStatement());
    }
    this.expectPunct("}");
    return { type: "block", body };
  }

  private parseExpression(): JsExpr {
    return this.parseConditional();
  }

  private parseConditional(): JsExpr {
    const test = this.parseLogical();
    if (this.matchPunct("?")) {
      const consequent = this.parseExpression();
      this.expectPunct(":");
      const alternate = this.parseExpression();
      return { type: "conditional", test, consequent, alternate };
    }
    return test;
  }

  private parseLogical(): JsExpr {
    let left = this.parseEquality();
    while (this.isPunct("&&") || this.isPunct("||")) {
      const operator = this.next().value as "&&" | "||";
      const right = this.parseEquality();
      left = { type: "logical", operator, left, right };
    }
    return left;
  }

  private parseEquality(): JsExpr {
    let left = this.parseRelational();
    while (["===", "!==", "==", "!="].some((op) => this.isPunct(op))) {
      const operator = this.next().value;
      left = { type: "binary", operator, left, right: this.parseRelational() };
    }
    return left;
  }

  private parseRelational(): JsExpr {
    let left = this.parseAdditive();
    while (["<=", ">=", "<", ">"].some((op) => this.isPunct(op))) {
      const operator = this.next().value;
      left = { type: "binary", operator, left, right: this.parseAdditive() };
    }
    return left;
  }

  private parseAdditive(): JsExpr {
    let left = this.parseMultiplicative();
    while (this.isPunct("+") || this.isPunct("-")) {
      const operator = this.next().value;
      left = { type: "binary", operator, left, right: this.parseMultiplicative() };
    }
    return left;
  }

  private parseMultiplicative(): JsExpr {
    let left = this.parseUnary();
    while (["*", "/", "%"].some((op) => this.isPunct(op))) {
      const operator = this.next().value;
      left = { type: "binary", operator, left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): JsExpr {
    if (this.isPunct("!") || this.isPunct("-") || this.isPunct("+")) {
      const operator = this.next().value;
      return { type: "unary", operator, argument: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): JsExpr {
    let expr = this.parsePrimary();
    for (;;) {
      if (this.matchPunct(".")) {
        const property = this.expectIdent();
        expr = { type: "member", object: expr, property };
        continue;
      }
      if (this.matchPunct("(")) {
        const args: JsExpr[] = [];
        if (!this.isPunct(")")) {
          for (;;) {
            args.push(this.parseExpression());
            if (!this.matchPunct(",")) break;
          }
        }
        this.expectPunct(")");
        expr = { type: "call", callee: expr, args };
        continue;
      }
      break;
    }
    return expr;
  }

  private parsePrimary(): JsExpr {
    const token = this.peek();
    if (token.type === "string" || token.type === "number") {
      this.next();
      return { type: "literal", value: token.type === "number" ? Number(token.value) : token.value };
    }
    if (token.type === "ident") {
      this.next();
      if (token.value === "true") return { type: "literal", value: true };
      if (token.value === "false") return { type: "literal", value: false };
      if (token.value === "null") return { type: "literal", value: null };
      return { type: "identifier", name: token.value };
    }
    if (this.matchPunct("(")) {
      const expr = this.parseExpression();
      this.expectPunct(")");
      return expr;
    }
    throw new Error(`Unexpected token "${token.value}" in handler expression`);
  }
}

/** Read the statements inside a `function (...) { ... }` wrapper, or the whole source. */
function extractFunctionBody(source: string): string {
  const trimmed = source.trim();
  const functionMatch = /\bfunction\b[\s\S]*?\)\s*\{/.exec(trimmed);
  if (!functionMatch && !trimmed.startsWith("{")) return trimmed;
  const open = functionMatch ? functionMatch.index + functionMatch[0].length - 1 : 0;
  let depth = 0;
  let quote: string | null = null;
  let lineComment = false;
  let blockComment = false;
  for (let i = open; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    const next = trimmed[i + 1] ?? "";
    if (lineComment) {
      if (ch === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") {
      lineComment = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      blockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return trimmed.slice(open + 1, i);
    }
  }
  throw new Error("Unterminated handler function body");
}

/* -------------------------------------------------------------------------- */
/* Symbolic execution                                                         */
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
  helper: (args: JsExpr[], env: Map<string, CrownFormulaNode>) => CrownFormulaNode;
}

function evaluateJsExpression(expr: JsExpr, env: Map<string, CrownFormulaNode>, context: HandlerContext): CrownFormulaNode {
  switch (expr.type) {
    case "literal":
      return literal(expr.value);
    case "identifier":
      if (env.has(expr.name)) return env.get(expr.name)!;
      if (expr.name === "undefined") return literal(null);
      throw new Error(`Unsupported handler identifier "${expr.name}"`);
    case "member":
      throw new Error("Unsupported handler member expression");
    case "call":
      return context.helper(expr.args, env);
    case "unary": {
      const argument = evaluateJsExpression(expr.argument, env, context);
      if (expr.operator === "!") return not(argument);
      return { type: "unary", operator: expr.operator as "-" | "+", argument };
    }
    case "logical":
      return { type: "logical", operator: expr.operator === "&&" ? "and" : "or", left: evaluateJsExpression(expr.left, env, context), right: evaluateJsExpression(expr.right, env, context) };
    case "conditional":
      return {
        type: "conditional",
        test: evaluateJsExpression(expr.test, env, context),
        consequent: evaluateJsExpression(expr.consequent, env, context),
        alternate: evaluateJsExpression(expr.alternate, env, context),
      };
    case "binary": {
      const left = evaluateJsExpression(expr.left, env, context);
      const right = evaluateJsExpression(expr.right, env, context);
      switch (expr.operator) {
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
          return { type: "binary", operator: expr.operator as "+", left, right };
        default:
          throw new Error(`Unsupported handler operator "${expr.operator}"`);
      }
    }
    default:
      throw new Error("Unsupported handler expression");
  }
}

function memberPath(expr: JsExpr): string[] | null {
  if (expr.type === "identifier") return [expr.name];
  if (expr.type === "member") {
    const parent = memberPath(expr.object);
    return parent ? [...parent, expr.property] : null;
  }
  return null;
}

function isDomNoise(expr: JsExpr): boolean {
  // DOM housekeeping that has no effect on field visibility, e.g.
  // `if (document.activeElement != document.body) document.activeElement.blur();`
  const text = JSON.stringify(expr);
  return text.includes('"document"') && (text.includes('"blur"') || text.includes('"focus"') || text.includes("activeElement"));
}

function collectStringArg(args: JsExpr[], env: Map<string, CrownFormulaNode>): string[] | null {
  const values: string[] = [];
  for (const arg of args) {
    if (arg.type === "literal" && typeof arg.value === "string") {
      values.push(arg.value);
    } else if (arg.type === "identifier" && env.has(arg.name)) {
      const value = env.get(arg.name)!;
      if (value.type === "literal" && typeof value.value === "string") values.push(value.value);
      else return null;
    } else {
      return null;
    }
  }
  return values;
}

function formatJsSnippet(expr: JsExpr): string {
  if (expr.type === "call") {
    const callee = memberPath(expr.callee)?.join(".") ?? "call";
    return `${callee}(...)`;
  }
  if (expr.type === "identifier") return expr.name;
  if (expr.type === "literal") return JSON.stringify(expr.value);
  return expr.type;
}

export interface GossHandlerOptions {
  /** Field whose handler is being translated (for `value` references). */
  fieldKey?: string;
  /** Handler source label for issue paths. */
  label?: string;
  /** Maps a raw GOSS field NAME to its neutral key. */
  resolveField?: (rawName: string) => string;
  /** Neutral checkbox keys mapped to the vendor value produced when ticked. */
  checkboxValues?: Map<string, string>;
}

/**
 * Translate a GOSS field or page init handler into per-field visibility rules.
 * Returns issues instead of throwing so a form import can continue when a
 * handler uses JavaScript outside the supported subset.
 */
export function translateGossHandler(source: string, options: GossHandlerOptions = {}): GossHandlerTranslation {
  const issues: ConversionIssue[] = [];
  try {
    const body = extractFunctionBody(source);
    const statements = new JsParser(tokenizeJs(body)).parseProgram();
    const resolveField = options.resolveField ?? ((name: string) => toNeutralIdentifier(name));
    const visibility = new Map<string, CrownFormulaNode>();
    const requiredState = new Map<string, CrownFormulaNode>();
    const readOnlyState = new Map<string, CrownFormulaNode>();
    const assignments = new Map<string, CrownFormulaNode>();
    const env = new Map<string, CrownFormulaNode>();
    const fieldKey = options.fieldKey ? resolveField(options.fieldKey) : undefined;
    if (fieldKey) env.set("value", identifier(fieldKey));

    const evaluate = (expr: JsExpr): CrownFormulaNode =>
      evaluateJsExpression(expr, env, {
        helper: (args) => {
          // Only queryFieldValue reaches here; show/hide are handled as statements.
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

    const applyState = (state: Map<string, CrownFormulaNode>, rawTarget: string, value: boolean, path: CrownFormulaNode, initial: CrownFormulaNode): void => {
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

    const execute = (statement: JsStmt, path: CrownFormulaNode): void => {
      switch (statement.type) {
        case "empty":
          return;
        case "block":
          for (const child of statement.body) execute(child, path);
          return;
        case "var":
          env.set(statement.name, evaluate(statement.init));
          return;
        case "if": {
          if (isDomNoise(statement.test)) return;
          const test = normaliseCheckboxComparison(evaluate(statement.test));
          execute(statement.consequent, and(path, test));
          if (statement.alternate) execute(statement.alternate, and(path, not(test)));
          return;
        }
        case "expr": {
          if (isDomNoise(statement.expr)) return;
          const expr = statement.expr;
          if (expr.type === "call" && expr.callee.type === "member" && expr.callee.object.type === "identifier" && expr.callee.object.name === "helper") {
            const method = expr.callee.property;
            if (method === "showField" || method === "hideField") {
              const args = collectStringArg(expr.args, env);
              if (!args || args.length !== 1) throw new Error(`helper.${method} requires one literal field name`);
              applyVisibility(args[0]!, method === "showField", path);
              return;
            }
            if (method === "showFieldRequired" || method === "hideFieldRequired") {
              const args = collectStringArg(expr.args, env);
              if (!args || args.length !== 1) throw new Error(`helper.${method} requires one literal field name`);
              applyState(requiredState, args[0]!, method === "showFieldRequired", path, literal(false));
              return;
            }
            if (method === "disableField" || method === "enableField") {
              const args = collectStringArg(expr.args, env);
              if (!args || args.length !== 1) throw new Error(`helper.${method} requires one literal field name`);
              applyState(readOnlyState, args[0]!, method === "disableField", path, literal(false));
              return;
            }
            if (method === "updateFieldValue" || method === "setFieldValue") {
              if (expr.args.length < 2) throw new Error(`helper.${method} requires a field and a value`);
              const target = evaluate(expr.args[0]!);
              if (target.type !== "literal" || typeof target.value !== "string") {
                throw new Error(`helper.${method} requires a literal field name`);
              }
              applyAssignment(target.value, evaluate(expr.args[1]!), path);
              return;
            }
          }
          throw new Error(`Unsupported handler statement: ${formatJsSnippet(expr)}`);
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
    return { visibility: rules, required: requiredRules, readOnly: readOnlyRules, assignments: assignmentRules, issues };
  } catch (error) {
    issues.push({
      severity: "warning",
      code: "goss-handler-unsupported",
      message: `GOSS handler${options.label ? ` on ${options.label}` : ""} was not translated: ${error instanceof Error ? error.message : String(error)}`,
      path: options.label,
    });
    return { visibility: [], required: [], readOnly: [], assignments: [], issues };
  }
}
