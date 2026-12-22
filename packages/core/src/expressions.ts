/**
 * AchieveForms expression language.
 *
 * AchieveForms conditions use a jsep-style expression syntax with curly-brace
 * tokens (`{field}`, `{subform/field}`, `{querystring:subject}`) and custom
 * operators (`is`, `isnt`, `icontains`, `noticontains`, `matches`, ...).
 *
 * Compatibility notes, verified against the shipped AchieveForms renderer:
 * - `and` / `or` share the same precedence (30) and associate left-to-right.
 * - `is` / `isnt` are string comparisons, identical to `===` / `!==` after
 *   string coercion of both sides.
 * - `=` / `==` are also string comparisons, not loose numeric comparisons.
 * - `contains` / `icontains` stringify the left operand and return false when
 *   the left operand is nullish.
 */

export type ExpressionNode =
  | { type: "literal"; value: string | number | boolean | null }
  | { type: "token"; path: string }
  | { type: "identifier"; name: string }
  | { type: "unary"; operator: string; argument: ExpressionNode }
  | { type: "binary"; operator: string; left: ExpressionNode; right: ExpressionNode }
  | { type: "logical"; operator: "&&" | "||"; left: ExpressionNode; right: ExpressionNode }
  | { type: "conditional"; test: ExpressionNode; consequent: ExpressionNode; alternate: ExpressionNode }
  | { type: "call"; callee: string; arguments: ExpressionNode[] };

export class ExpressionSyntaxError extends Error {
  readonly position: number;
  readonly source: string;

  constructor(message: string, source: string, position: number) {
    super(`${message} at position ${position} in "${source}"`);
    this.name = "ExpressionSyntaxError";
    this.position = position;
    this.source = source;
  }
}

export interface ExpressionContext {
  /** Resolve a token path to a runtime value. */
  resolveToken: (path: string) => unknown;
  /** Optional date used by date/time functions. */
  now?: Date;
  /** Additional custom functions, keyed by lower-case name. */
  functions?: Record<string, (args: unknown[], context: ExpressionContext) => unknown>;
}

export interface CompiledExpression {
  source: string;
  ast: ExpressionNode | null;
  tokens: string[];
  functions: string[];
  error?: ExpressionSyntaxError;
}

type LexemeType =
  | "number"
  | "string"
  | "token"
  | "identifier"
  | "operator"
  | "punctuation"
  | "eof";

interface Lexeme {
  type: LexemeType;
  value: string;
  position: number;
}

const BINARY_KEYWORDS: Record<string, string> = {
  and: "&&",
  or: "||",
  is: "===",
  isnt: "!==",
  contains: "contains",
  notcontains: "notcontains",
  icontains: "icontains",
  noticontains: "noticontains",
  matches: "matches",
  match: "matches",
  notmatches: "notmatches",
  notmatch: "notmatches",
  gt: ">",
  lt: "<",
  gte: ">=",
  lte: "<=",
  mod: "%",
};

const UNARY_KEYWORDS = new Set(["not"]);
const POSTFIX_KEYWORDS = new Set(["hasnovaluelist", "hasvaluelist"]);

/** Normalise vendor typos without changing token positions where possible. */
function normaliseExpressionSource(source: string): string {
  return source.replace(/\bisn['’]t\b/gi, "isnt ");
}
const LITERAL_KEYWORDS: Record<string, string | number | boolean | null> = {
  true: true,
  false: false,
  null: null,
};

const OPERATOR_ALIASES: Record<string, string> = {
  "==": "===",
  "!=": "!==",
  "<>": "!==",
  "=": "===",
  "&&": "&&",
  "||": "||",
};

const MULTI_CHAR_OPERATORS = ["===", "!==", "==", "!=", "<>", "<=", ">=", "&&", "||"];
const SINGLE_CHAR_OPERATORS = new Set(["+", "-", "*", "/", "%", "<", ">", "!", "="]);

function isWhitespace(char: string): boolean {
  return /\s/.test(char);
}

function isDigit(char: string): boolean {
  return char >= "0" && char <= "9";
}

function isIdentifierStart(char: string): boolean {
  return /[A-Za-z_$]/.test(char);
}

function isIdentifierPart(char: string): boolean {
  return /[A-Za-z0-9_$]/.test(char);
}

/** Reads `{token/path}` content, allowing nested `{}` only if unbalanced content exists. */
function readToken(source: string, start: number): { lexeme: Lexeme; next: number } {
  let index = start + 1;
  let depth = 0;
  let content = "";
  while (index < source.length) {
    const char = source[index]!;
    if (char === "{" && depth > 0) {
      depth += 1;
      content += char;
    } else if (char === "}") {
      if (depth === 0) {
        return {
          lexeme: { type: "token", value: content.trim(), position: start },
          next: index + 1,
        };
      }
      depth -= 1;
      content += char;
    } else {
      content += char;
    }
    index += 1;
  }
  throw new ExpressionSyntaxError("Unterminated token", source, start);
}

function readString(source: string, start: number): { lexeme: Lexeme; next: number } {
  const quote = source[start]!;
  let index = start + 1;
  let value = "";
  while (index < source.length) {
    const char = source[index]!;
    if (char === quote) {
      return { lexeme: { type: "string", value, position: start }, next: index + 1 };
    }
    if (char === "\\") {
      const next = source[index + 1];
      if (next === undefined) {
        throw new ExpressionSyntaxError("Unterminated escape sequence", source, index);
      }
      // Preserve regex escapes such as \., \+, \d. Only unescape the quote
      // character and a literal backslash.
      if (next === quote || next === "\\") {
        value += next;
        index += 2;
        continue;
      }
      value += "\\" + next;
      index += 2;
      continue;
    }
    value += char;
    index += 1;
  }
  throw new ExpressionSyntaxError("Unterminated string", source, start);
}

export function tokenizeExpression(source: string): Lexeme[] {
  const lexemes: Lexeme[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index]!;
    if (isWhitespace(char)) {
      index += 1;
      continue;
    }
    if (char === "{") {
      const { lexeme, next } = readToken(source, index);
      lexemes.push(lexeme);
      index = next;
      continue;
    }
    if (char === "'" || char === '"') {
      const { lexeme, next } = readString(source, index);
      lexemes.push(lexeme);
      index = next;
      continue;
    }
    if (isDigit(char) || (char === "." && isDigit(source[index + 1] ?? ""))) {
      const start = index;
      while (index < source.length && /[0-9]/.test(source[index]!)) index += 1;
      if (source[index] === ".") {
        index += 1;
        while (index < source.length && /[0-9]/.test(source[index]!)) index += 1;
      }
      if (source[index] === "e" || source[index] === "E") {
        const save = index;
        index += 1;
        if (source[index] === "+" || source[index] === "-") index += 1;
        if (isDigit(source[index] ?? "")) {
          while (index < source.length && isDigit(source[index]!)) index += 1;
        } else {
          index = save;
        }
      }
      lexemes.push({ type: "number", value: source.slice(start, index), position: start });
      continue;
    }
    if (isIdentifierStart(char)) {
      const start = index;
      index += 1;
      while (index < source.length && isIdentifierPart(source[index]!)) index += 1;
      lexemes.push({ type: "identifier", value: source.slice(start, index), position: start });
      continue;
    }
    const three = source.slice(index, index + 3);
    const two = source.slice(index, index + 2);
    if (MULTI_CHAR_OPERATORS.includes(three)) {
      lexemes.push({ type: "operator", value: three, position: index });
      index += 3;
      continue;
    }
    if (MULTI_CHAR_OPERATORS.includes(two)) {
      lexemes.push({ type: "operator", value: two, position: index });
      index += 2;
      continue;
    }
    if (SINGLE_CHAR_OPERATORS.has(char)) {
      lexemes.push({ type: "operator", value: char, position: index });
      index += 1;
      continue;
    }
    if ("(),?:".includes(char)) {
      lexemes.push({ type: "punctuation", value: char, position: index });
      index += 1;
      continue;
    }
    throw new ExpressionSyntaxError(`Unexpected character "${char}"`, source, index);
  }
  lexemes.push({ type: "eof", value: "", position: source.length });
  return lexemes;
}

class Parser {
  private index = 0;

  constructor(
    private readonly source: string,
    private readonly lexemes: Lexeme[],
  ) {}

  parse(): ExpressionNode {
    if (this.peek().type === "eof") {
      throw new ExpressionSyntaxError("Empty expression", this.source, 0);
    }
    const node = this.parseConditional();
    this.expect("eof");
    return node;
  }

  private peek(offset = 0): Lexeme {
    return this.lexemes[Math.min(this.index + offset, this.lexemes.length - 1)]!;
  }

  private next(): Lexeme {
    const lexeme = this.lexemes[this.index]!;
    if (lexeme.type !== "eof") this.index += 1;
    return lexeme;
  }

  private isPunctuation(value: string, offset = 0): boolean {
    const lexeme = this.peek(offset);
    return lexeme.type === "punctuation" && lexeme.value === value;
  }

  private matchPunctuation(value: string): boolean {
    if (this.isPunctuation(value)) {
      this.next();
      return true;
    }
    return false;
  }

  private expect(type: LexemeType, value?: string): Lexeme {
    const lexeme = this.peek();
    if (lexeme.type !== type || (value !== undefined && lexeme.value !== value)) {
      throw new ExpressionSyntaxError(
        `Expected ${value ?? type}, found ${lexeme.type === "eof" ? "end of expression" : `"${lexeme.value}"`}`,
        this.source,
        lexeme.position,
      );
    }
    return this.next();
  }

  private parseConditional(): ExpressionNode {
    const test = this.parseLogical();
    if (!this.matchPunctuation("?")) return test;
    const consequent = this.parseConditional();
    if (!this.matchPunctuation(":")) {
      throw new ExpressionSyntaxError('Expected ":" in conditional expression', this.source, this.peek().position);
    }
    const alternate = this.parseConditional();
    return { type: "conditional", test, consequent, alternate };
  }

  private binaryOperator(): { kind: "logical" | "binary" | "unary"; operator: string } | null {
    const lexeme = this.peek();
    if (lexeme.type === "operator") {
      const operator = OPERATOR_ALIASES[lexeme.value] ?? lexeme.value;
      if (operator === "&&" || operator === "||") return { kind: "logical", operator };
      if (operator === "!" || operator === "not") return { kind: "unary", operator };
      if (["+", "-", "*", "/", "%", "<", ">", "<=", ">=", "===", "!==", "matches", "notmatches"].includes(operator)) {
        return { kind: "binary", operator };
      }
      return null;
    }
    if (lexeme.type === "identifier") {
      const keyword = lexeme.value.toLowerCase();
      const operator = BINARY_KEYWORDS[keyword];
      if (operator) {
        if (operator === "&&" || operator === "||") return { kind: "logical", operator };
        if (operator === "+" || operator === "-" || operator === "*" || operator === "/" || operator === "%") {
          return { kind: "binary", operator };
        }
        return { kind: "binary", operator };
      }
      if (UNARY_KEYWORDS.has(keyword)) return { kind: "unary", operator: "!" };
      if (POSTFIX_KEYWORDS.has(keyword)) return { kind: "binary", operator: keyword };
      if (["in", "notin", "instring", "inarray"].includes(keyword)) return { kind: "binary", operator: keyword };
    }
    return null;
  }

  private parseLogical(): ExpressionNode {
    let left = this.parseBinary(0);
    for (;;) {
      const info = this.binaryOperator();
      if (!info || info.kind !== "logical") break;
      // AchieveForms gives "and" and "or" the same precedence.
      this.next();
      const right = this.parseBinary(0);
      left = { type: "logical", operator: info.operator as "&&" | "||", left, right };
    }
    return left;
  }

  private static readonly PRECEDENCE: Record<string, number> = {
    "===": 1,
    "!==": 1,
    "<": 1,
    ">": 1,
    "<=": 1,
    ">=": 1,
    contains: 1,
    notcontains: 1,
    icontains: 1,
    noticontains: 1,
    matches: 1,
    notmatches: 1,
    in: 1,
    notin: 1,
    instring: 1,
    inarray: 1,
    hasnovaluelist: 1,
    hasvaluelist: 1,
    "+": 2,
    "-": 2,
    "*": 3,
    "/": 3,
    "%": 3,
  };

  private parseBinary(minPrecedence: number): ExpressionNode {
    let left = this.parseUnary();
    for (;;) {
      const info = this.binaryOperator();
      if (!info || info.kind !== "binary") break;
      const precedence = Parser.PRECEDENCE[info.operator] ?? -1;
      if (precedence < minPrecedence) break;
      this.next();
      if (POSTFIX_KEYWORDS.has(info.operator)) {
        left = { type: "binary", operator: info.operator, left, right: { type: "literal", value: null } };
        continue;
      }
      const right = this.parseBinary(precedence + 1);
      left = { type: "binary", operator: info.operator, left, right };
    }
    return left;
  }

  private parseUnary(): ExpressionNode {
    const info = this.binaryOperator();
    if (info && info.kind === "unary") {
      this.next();
      const operator = info.operator === "not" ? "!" : info.operator;
      return { type: "unary", operator, argument: this.parseUnary() };
    }
    if (this.peek().type === "operator" && (this.peek().value === "+" || this.peek().value === "-")) {
      const operator = this.next().value;
      return { type: "unary", operator, argument: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExpressionNode {
    const lexeme = this.peek();
    if (lexeme.type === "number") {
      this.next();
      return { type: "literal", value: Number(lexeme.value) };
    }
    if (lexeme.type === "string") {
      this.next();
      return { type: "literal", value: lexeme.value };
    }
    if (lexeme.type === "token") {
      this.next();
      return { type: "token", path: lexeme.value };
    }
    if (lexeme.type === "identifier") {
      this.next();
      const lower = lexeme.value.toLowerCase();
      if (lower in LITERAL_KEYWORDS) {
        return { type: "literal", value: LITERAL_KEYWORDS[lower]! };
      }
      if (this.isPunctuation("(")) {
        return this.parseCall(lexeme.value);
      }
      return { type: "identifier", name: lexeme.value };
    }
    if (this.matchPunctuation("(")) {
      const inner = this.parseConditional();
      if (!this.matchPunctuation(")")) {
        throw new ExpressionSyntaxError('Expected ")"', this.source, this.peek().position);
      }
      return inner;
    }
    throw new ExpressionSyntaxError(
      `Unexpected ${lexeme.type === "eof" ? "end of expression" : `"${lexeme.value}"`}`,
      this.source,
      lexeme.position,
    );
  }

  private parseCall(callee: string): ExpressionNode {
    this.expect("punctuation", "(");
    const args: ExpressionNode[] = [];
    if (!this.isPunctuation(")")) {
      for (;;) {
        args.push(this.parseConditional());
        if (!this.matchPunctuation(",")) break;
      }
    }
    this.expect("punctuation", ")");
    return { type: "call", callee, arguments: args };
  }
}

export function parseExpression(source: string): ExpressionNode {
  return new Parser(source, tokenizeExpression(normaliseExpressionSource(source))).parse();
}

export function walkExpression(node: ExpressionNode, visit: (node: ExpressionNode) => void): void {
  visit(node);
  switch (node.type) {
    case "unary":
      walkExpression(node.argument, visit);
      break;
    case "binary":
    case "logical":
      walkExpression(node.left, visit);
      walkExpression(node.right, visit);
      break;
    case "conditional":
      walkExpression(node.test, visit);
      walkExpression(node.consequent, visit);
      walkExpression(node.alternate, visit);
      break;
    case "call":
      for (const arg of node.arguments) walkExpression(arg, visit);
      break;
    default:
      break;
  }
}

export function collectExpressionMetadata(node: ExpressionNode): { tokens: string[]; functions: string[] } {
  const tokens = new Set<string>();
  const functions = new Set<string>();
  walkExpression(node, (current) => {
    if (current.type === "token") tokens.add(current.path);
    if (current.type === "call") functions.add(current.callee.toLowerCase());
  });
  return { tokens: [...tokens], functions: [...functions] };
}

export function compileExpression(source: string): CompiledExpression {
  try {
    const ast = parseExpression(source);
    const metadata = collectExpressionMetadata(ast);
    return { source, ast, ...metadata };
  } catch (error) {
    const syntaxError =
      error instanceof ExpressionSyntaxError
        ? error
        : new ExpressionSyntaxError(error instanceof Error ? error.message : String(error), source, 0);
    return { source, ast: null, tokens: [], functions: [], error: syntaxError };
  }
}

export function parseExpressionSafely(source: string): ExpressionNode | null {
  try {
    return parseExpression(source);
  } catch {
    return null;
  }
}

/** Convert a value to the string used by AchieveForms' comparison operators. */
export function toComparableString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export function isTruthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return Boolean(value);
}

const NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && NUMERIC_RE.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const UK_DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

function toTimestamp(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const iso = DATE_ONLY_RE.exec(trimmed);
  if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const uk = UK_DATE_RE.exec(trimmed);
  if (uk) return Date.UTC(Number(uk[3]), Number(uk[2]) - 1, Number(uk[1]));
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(trimmed)) {
    const parsed = Date.parse(trimmed.replace(" ", "T"));
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function compareRelational(left: unknown, right: unknown, operator: string): boolean {
  const leftNumber = toFiniteNumber(left);
  const rightNumber = toFiniteNumber(right);
  let a: number | string;
  let b: number | string;
  if (leftNumber !== null && rightNumber !== null) {
    a = leftNumber;
    b = rightNumber;
  } else {
    const leftTime = toTimestamp(left);
    const rightTime = toTimestamp(right);
    if (leftTime !== null && rightTime !== null) {
      a = leftTime;
      b = rightTime;
    } else {
      a = toComparableString(left);
      b = toComparableString(right);
    }
  }
  switch (operator) {
    case ">":
      return a > b;
    case ">=":
      return a >= b;
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    default:
      return false;
  }
}

function regexFromAchievePattern(pattern: string): RegExp {
  const trimmed = pattern.trim();
  const literal = /^\/([\s\S]*)\/([a-z]*)$/.exec(trimmed);
  if (literal) {
    try {
      return new RegExp(literal[1]!, literal[2]!.replace(/[gy]/g, ""));
    } catch {
      // Fall through and treat as a plain pattern.
    }
  }
  return new RegExp(pattern);
}

function containsValue(left: unknown, right: unknown, caseInsensitive: boolean): boolean {
  if (left === null || left === undefined) return false;
  const needle = toComparableString(right);
  if (Array.isArray(left)) {
    return left.some((item) =>
      caseInsensitive
        ? toComparableString(item).toLocaleLowerCase().includes(needle.toLocaleLowerCase())
        : toComparableString(item).includes(needle),
    );
  }
  const haystack = toComparableString(left);
  return caseInsensitive
    ? haystack.toLocaleLowerCase().includes(needle.toLocaleLowerCase())
    : haystack.includes(needle);
}

function parseDateValue(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const iso = DATE_ONLY_RE.exec(trimmed);
  if (iso) return new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
  const uk = UK_DATE_RE.exec(trimmed);
  if (uk) return new Date(Date.UTC(Number(uk[3]), Number(uk[2]) - 1, Number(uk[1])));
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : new Date(parsed);
}

function flattenArgs(args: unknown[]): unknown[] {
  return args.flatMap((arg) => (Array.isArray(arg) ? flattenArgs(arg) : [arg]));
}

function numericArray(args: unknown[]): number[] {
  return flattenArgs(args)
    .map((value) => toFiniteNumber(value))
    .filter((value): value is number => value !== null);
}

function evaluateCall(node: Extract<ExpressionNode, { type: "call" }>, context: ExpressionContext): unknown {
  const name = node.callee.toLowerCase();
  const evaluate = (arg: ExpressionNode) => evaluateNode(arg, context);
  switch (name) {
    case "if": {
      const condition = evaluate(node.arguments[0] ?? { type: "literal", value: null });
      return isTruthy(condition)
        ? evaluate(node.arguments[1] ?? { type: "literal", value: "" })
        : evaluate(node.arguments[2] ?? { type: "literal", value: "" });
    }
    case "and":
      return node.arguments.every((argument) => isTruthy(evaluate(argument)));
    case "or":
    case "any":
      return node.arguments.some((argument) => isTruthy(evaluate(argument)));
    default:
      break;
  }
  const args = node.arguments.map(evaluate);
  const custom = context.functions?.[name];
  if (custom) return custom(args, context);

  switch (name) {
    case "count": {
      const value = args[0];
      if (Array.isArray(value)) return value.length;
      if (value === null || value === undefined || value === "") return 0;
      if (typeof value === "object") return Object.keys(value).length;
      return 1;
    }
    case "length":
      return args.reduce<number>((total, value) => {
        if (Array.isArray(value)) return total + value.length;
        if (typeof value === "string") return total + value.length;
        return total;
      }, 0);
    case "trim":
      return toComparableString(args[0]).trim();
    case "lowerstr":
    case "tolowercase":
      return toComparableString(args[0]).toLowerCase();
    case "upperstr":
    case "touppercase":
      return toComparableString(args[0]).toUpperCase();
    case "ucfirst": {
      const text = toComparableString(args[0]);
      return text.charAt(0).toUpperCase() + text.slice(1);
    }
    case "startswith":
      return toComparableString(args[0]).startsWith(toComparableString(args[1]));
    case "endswith":
      return toComparableString(args[0]).endsWith(toComparableString(args[1]));
    case "concat":
      return flattenArgs(args).map(toComparableString).join("");
    case "sum":
    case "total":
      return numericArray(args).reduce((total, value) => total + value, 0);
    case "round": {
      const value = toFiniteNumber(args[0]);
      if (value === null) return undefined;
      const places = toFiniteNumber(args[1]) ?? 0;
      const factor = 10 ** places;
      return Math.round((value + Number.EPSILON) * factor) / factor;
    }
    case "floor": {
      const value = toFiniteNumber(args[0]);
      if (value === null) return undefined;
      const factor = 10 ** (toFiniteNumber(args[1]) ?? 0);
      return Math.floor(value * factor) / factor;
    }
    case "ceil": {
      const value = toFiniteNumber(args[0]);
      if (value === null) return undefined;
      const factor = 10 ** (toFiniteNumber(args[1]) ?? 0);
      return Math.ceil(value * factor) / factor;
    }
    case "abs": {
      const value = toFiniteNumber(args[0]);
      return value === null ? undefined : Math.abs(value);
    }
    case "min": {
      const values = numericArray(args);
      return values.length ? Math.min(...values) : undefined;
    }
    case "max": {
      const values = numericArray(args);
      return values.length ? Math.max(...values) : undefined;
    }
    case "substr":
    case "substring":
      return toComparableString(args[0]).substring(
        toFiniteNumber(args[1]) ?? 0,
        args[2] === undefined ? undefined : (toFiniteNumber(args[1]) ?? 0) + (toFiniteNumber(args[2]) ?? 0),
      );
    case "replaceall":
      return toComparableString(args[0]).replaceAll(
        toComparableString(args[1]),
        toComparableString(args[2]),
      );
    case "replace": {
      const pattern = toComparableString(args[1]);
      const replacement = toComparableString(args[2]);
      try {
        return toComparableString(args[0]).replace(new RegExp(pattern, "g"), replacement);
      } catch {
        return toComparableString(args[0]).replaceAll(pattern, replacement);
      }
    }
    case "dayname": {
      const date = parseDateValue(args[0]);
      return date
        ? new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: "UTC" }).format(date)
        : "";
    }
    case "dateformat": {
      const date = parseDateValue(args[0]);
      if (!date) return "";
      const format = toComparableString(args[1] ?? "dd/MM/yyyy");
      return formatDate(date, format);
    }
    case "datediff": {
      const from = parseDateValue(args[0]);
      const to = parseDateValue(args[1]);
      if (!from || !to) return undefined;
      const unit = toComparableString(args[2] ?? "days").toLowerCase();
      const ms = to.getTime() - from.getTime();
      const divisor: Record<string, number> = {
        milliseconds: 1,
        seconds: 1000,
        minutes: 60_000,
        hours: 3_600_000,
        days: 86_400_000,
        weeks: 604_800_000,
        months: 2_592_000_000,
        years: 31_536_000_000,
      };
      return Math.trunc(ms / (divisor[unit] ?? divisor.days!));
    }
    default:
      return undefined;
  }
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

function formatDate(date: Date, format: string): string {
  const bstOffset = format.includes("BST");
  const working = bstOffset ? new Date(date.getTime() + 3_600_000) : date;
  const year = working.getUTCFullYear();
  const month = working.getUTCMonth() + 1;
  const day = working.getUTCDate();
  const hours = working.getUTCHours();
  const minutes = working.getUTCMinutes();
  const seconds = working.getUTCSeconds();
  const monthsLong = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  const daysLong = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  return format
    .replace(/yyyy/g, String(year))
    .replace(/yy/g, String(year).slice(-2))
    .replace(/MMMM/g, monthsLong[month - 1] ?? "")
    .replace(/MMM/g, (monthsLong[month - 1] ?? "").slice(0, 3))
    .replace(/MM/g, pad(month))
    .replace(/M/g, String(month))
    .replace(/dddd/g, daysLong[working.getUTCDay()] ?? "")
    .replace(/ddd/g, (daysLong[working.getUTCDay()] ?? "").slice(0, 3))
    .replace(/dd/g, pad(day))
    .replace(/d/g, String(day))
    .replace(/HH/g, pad(hours))
    .replace(/H/g, String(hours))
    .replace(/mm/g, pad(minutes))
    .replace(/ss/g, pad(seconds))
    .replace(/BST/g, "");
}

export function evaluateNode(node: ExpressionNode, context: ExpressionContext): unknown {
  switch (node.type) {
    case "literal":
      return node.value;
    case "token":
      return context.resolveToken(node.path);
    case "identifier":
      return context.resolveToken(node.name);
    case "unary": {
      const value = evaluateNode(node.argument, context);
      if (node.operator === "!") return !isTruthy(value);
      if (node.operator === "-") return -(toFiniteNumber(value) ?? 0);
      if (node.operator === "+") return toFiniteNumber(value) ?? 0;
      return undefined;
    }
    case "conditional":
      return isTruthy(evaluateNode(node.test, context))
        ? evaluateNode(node.consequent, context)
        : evaluateNode(node.alternate, context);
    case "logical": {
      const left = evaluateNode(node.left, context);
      if (node.operator === "&&") {
        return isTruthy(left) ? evaluateNode(node.right, context) : left;
      }
      return isTruthy(left) ? left : evaluateNode(node.right, context);
    }
    case "call":
      return evaluateCall(node, context);
    case "binary":
      return evaluateBinary(node.operator, evaluateNode(node.left, context), evaluateNode(node.right, context));
    default:
      return undefined;
  }
}

function evaluateBinary(operator: string, left: unknown, right: unknown): unknown {
  switch (operator) {
    case "===":
      return toComparableString(left) === toComparableString(right);
    case "!==":
      return toComparableString(left) !== toComparableString(right);
    case "contains":
      return containsValue(left, right, false);
    case "notcontains":
      return !containsValue(left, right, false);
    case "icontains":
      return containsValue(left, right, true);
    case "noticontains":
      return !containsValue(left, right, true);
    case "matches":
    case "notmatches": {
      if (left === null || left === undefined) return operator === "notmatches";
      let matches = false;
      try {
        matches = regexFromAchievePattern(toComparableString(right)).test(toComparableString(left));
      } catch {
        matches = false;
      }
      return operator === "notmatches" ? !matches : matches;
    }
    case ">":
    case ">=":
    case "<":
    case "<=":
      return compareRelational(left, right, operator);
    case "+": {
      const leftNumber = toFiniteNumber(left);
      const rightNumber = toFiniteNumber(right);
      if (leftNumber !== null && rightNumber !== null) return leftNumber + rightNumber;
      return toComparableString(left) + toComparableString(right);
    }
    case "-": {
      const leftNumber = toFiniteNumber(left);
      const rightNumber = toFiniteNumber(right);
      if (leftNumber !== null && rightNumber !== null) return leftNumber - rightNumber;
      const leftDate = toTimestamp(left);
      const rightDate = toTimestamp(right);
      if (leftDate !== null && rightDate !== null) return leftDate - rightDate;
      return 0;
    }
    case "*":
    case "/":
    case "%": {
      const a = toFiniteNumber(left) ?? 0;
      const b = toFiniteNumber(right) ?? 0;
      if (operator === "*") return a * b;
      if (operator === "/") return b === 0 ? 0 : a / b;
      return b === 0 ? 0 : a % b;
    }
    case "in":
    case "notin": {
      const values = Array.isArray(right)
        ? right.map(toComparableString)
        : toComparableString(right)
            .split(",")
            .map((part) => part.trim());
      const found = values.includes(toComparableString(left));
      return operator === "in" ? found : !found;
    }
    case "instring":
      return containsValue(right, left, true);
    case "inarray": {
      const array = flattenArgs([right]);
      return array.some((item) => toComparableString(item) === toComparableString(left));
    }
    case "hasnovaluelist":
    case "hasvaluelist": {
      const hasValues = Array.isArray(left)
        ? left.length > 0
        : left !== null && left !== undefined && typeof left === "object"
          ? Object.keys(left).length > 0
          : toComparableString(left).trim() !== "";
      return operator === "hasvaluelist" ? hasValues : !hasValues;
    }
    default:
      return undefined;
  }
}

/** Evaluate an AST or source string. Never throws for unknown functions/identifiers. */
export function evaluateExpression(expression: ExpressionNode | string, context: ExpressionContext): unknown {
  const node = typeof expression === "string" ? parseExpression(expression) : expression;
  return evaluateNode(node, context);
}

/** Evaluate a source expression as a boolean, returning `fallback` when it cannot be parsed. */
export function evaluateCondition(
  source: string | null | undefined,
  context: ExpressionContext,
  fallback = false,
): boolean {
  if (typeof source !== "string" || source.trim() === "") return fallback;
  const compiled = compileExpression(source);
  if (!compiled.ast) return fallback;
  try {
    return isTruthy(evaluateNode(compiled.ast, context));
  } catch {
    return fallback;
  }
}

/** Interpolate `{token}` references in a plain string. Unknown tokens become empty strings. */
export function interpolateString(source: string, resolveToken: (path: string) => unknown): string {
  return source.replace(/\{([^{}]+)\}/g, (_match, rawPath: string) => {
    const value = resolveToken(rawPath.trim());
    if (Array.isArray(value)) return value.map(toComparableString).join(", ");
    return toComparableString(value);
  });
}
