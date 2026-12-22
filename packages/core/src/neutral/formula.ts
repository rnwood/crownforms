/**
 * Crown Expression — the neutral CrownForms formula language.
 *
 * Design goals (deliberately independent of any vendor dialect):
 * - familiar infix syntax with conventional precedence (or < and < not < comparison < + < * < unary);
 * - typed, predictable equality (`==` does not coerce "1" to 1); explicit `text()`, `number()` casts;
 * - case-insensitive boolean keyword aliases (`and`/`&&`, `or`/`||`, `not`/`!`);
 * - field references are plain dotted identifiers (`contact`, `landlord.postcode`);
 * - built-in functions for text, numbers, dates, collections and conditionals;
 * - host functions/tokens can be injected without changing the grammar.
 *
 * Vendor formulas are translated to/from this language by adapters.
 */

export type CrownFormulaNode =
  | { type: "literal"; value: string | number | boolean | null }
  | { type: "identifier"; path: string[] }
  | { type: "list"; items: CrownFormulaNode[] }
  | { type: "unary"; operator: "not" | "-" | "+"; argument: CrownFormulaNode }
  | {
      type: "binary";
      operator: "==" | "!=" | "<" | "<=" | ">" | ">=" | "+" | "-" | "*" | "/" | "%" | "in" | "not in" | "contains" | "matches";
      left: CrownFormulaNode;
      right: CrownFormulaNode;
    }
  | { type: "logical"; operator: "and" | "or"; left: CrownFormulaNode; right: CrownFormulaNode }
  | { type: "conditional"; test: CrownFormulaNode; consequent: CrownFormulaNode; alternate: CrownFormulaNode }
  | { type: "call"; callee: string; arguments: CrownFormulaNode[] };

export class CrownFormulaError extends Error {
  readonly position: number;
  constructor(message: string, position = 0) {
    super(message);
    this.name = "CrownFormulaError";
    this.position = position;
  }
}

export interface CompiledCrownFormula {
  source: string;
  ast: CrownFormulaNode | null;
  identifiers: string[];
  functions: string[];
  error?: CrownFormulaError;
}

export type CrownFormulaFunction = (args: unknown[], context: CrownFormulaContext, lazy: (node: CrownFormulaNode) => unknown) => unknown;

export interface CrownFormulaContext {
  resolve(path: string): unknown;
  functions?: Record<string, CrownFormulaFunction>;
  resolveToken?: (name: string) => unknown;
  resolveDisplay?: (path: string) => unknown;
  resolveLabel?: (path: string) => unknown;
  now?: Date;
}

/* -------------------------------------------------------------------------- */
/* Lexer                                                                       */
/* -------------------------------------------------------------------------- */

type TokenType = "number" | "string" | "identifier" | "operator" | "punctuation" | "eof";
interface Token {
  type: TokenType;
  value: string;
  position: number;
}

const MULTI_OPS = ["==", "!=", "<=", ">=", "&&", "||", "<>"];
const SINGLE_OPS = new Set(["+", "-", "*", "/", "%", "<", ">", "=", "!", "?"]);
const PUNCTUATION = new Set(["(", ")", "[", "]", ",", ":", "."]);

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i += 1;
      let value = "";
      while (i < source.length) {
        const c = source[i]!;
        if (c === "\\") {
          const next = source[i + 1];
          if (next === undefined) throw new CrownFormulaError("Unterminated escape sequence", i);
          if (next === quote || next === "\\") value += next;
          else if (next === "n") value += "\n";
          else if (next === "t") value += "\t";
          else value += next;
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
      if (tokens[tokens.length - 1]?.position !== start) throw new CrownFormulaError("Unterminated string", start);
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < source.length && /[0-9]/.test(source[i]!)) i += 1;
      if (source[i] === "." && /[0-9]/.test(source[i + 1] ?? "")) {
        i += 1;
        while (i < source.length && /[0-9]/.test(source[i]!)) i += 1;
      }
      tokens.push({ type: "number", value: source.slice(start, i), position: start });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < source.length && /[A-Za-z0-9_]/.test(source[i]!)) i += 1;
      // dotted identifier paths: foo.bar.baz (whitespace around dots is not an identifier path)
      while (source[i] === "." && /[A-Za-z_]/.test(source[i + 1] ?? "")) {
        i += 1;
        while (i < source.length && /[A-Za-z0-9_]/.test(source[i]!)) i += 1;
      }
      tokens.push({ type: "identifier", value: source.slice(start, i), position: start });
      continue;
    }
    const two = source.slice(i, i + 2);
    if (MULTI_OPS.includes(two)) {
      tokens.push({ type: "operator", value: two, position: i });
      i += 2;
      continue;
    }
    if (SINGLE_OPS.has(ch)) {
      tokens.push({ type: "operator", value: ch, position: i });
      i += 1;
      continue;
    }
    if (PUNCTUATION.has(ch)) {
      tokens.push({ type: "punctuation", value: ch, position: i });
      i += 1;
      continue;
    }
    throw new CrownFormulaError(`Unexpected character "${ch}"`, i);
  }
  tokens.push({ type: "eof", value: "", position: source.length });
  return tokens;
}

/* -------------------------------------------------------------------------- */
/* Parser                                                                      */
/* -------------------------------------------------------------------------- */

const RESERVED = new Set(["and", "or", "not", "in", "contains", "matches", "true", "false", "null"]);

class Parser {
  private pos = 0;
  constructor(private readonly tokens: Token[]) {}

  parse(): CrownFormulaNode {
    if (this.peek().type === "eof") throw new CrownFormulaError("Empty formula", 0);
    const node = this.parseConditional();
    if (this.peek().type !== "eof") throw new CrownFormulaError(`Unexpected "${this.peek().value}"`, this.peek().position);
    return node;
  }

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)]!;
  }
  private next(): Token {
    const t = this.tokens[this.pos]!;
    if (t.type !== "eof") this.pos += 1;
    return t;
  }
  private isWord(word: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t.type === "identifier" && t.value.toLowerCase() === word;
  }
  private isPunct(p: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t.type === "punctuation" && t.value === p;
  }
  private isOp(op: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t.type === "operator" && t.value === op;
  }
  private expectPunct(p: string): Token {
    if (!this.isPunct(p)) throw new CrownFormulaError(`Expected "${p}"`, this.peek().position);
    return this.next();
  }

  private parseConditional(): CrownFormulaNode {
    const test = this.parseOr();
    if (this.isOp("?")) {
      this.next();
      const consequent = this.parseConditional();
      this.expectPunct(":");
      const alternate = this.parseConditional();
      return { type: "conditional", test, consequent, alternate };
    }
    return test;
  }

  private parseOr(): CrownFormulaNode {
    let left = this.parseAnd();
    while (this.isWord("or") || this.isOp("||")) {
      this.next();
      left = { type: "logical", operator: "or", left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): CrownFormulaNode {
    let left = this.parseNot();
    while (this.isWord("and") || this.isOp("&&")) {
      this.next();
      left = { type: "logical", operator: "and", left, right: this.parseNot() };
    }
    return left;
  }

  private parseNot(): CrownFormulaNode {
    if (this.isWord("not") || this.isOp("!")) {
      this.next();
      return { type: "unary", operator: "not", argument: this.parseNot() };
    }
    return this.parseComparison();
  }

  private parseComparison(): CrownFormulaNode {
    let left = this.parseAdditive();
    for (;;) {
      const token = this.peek();
      let operator: string | null = null;
      let consumed = 1;
      if (token.type === "operator" && ["==", "!=", "<>", "<", "<=", ">", ">=", "="].includes(token.value)) {
        operator = token.value === "<>" ? "!=" : token.value === "=" ? "==" : token.value;
      } else if (token.type === "identifier") {
        const lower = token.value.toLowerCase();
        if (lower === "in") operator = "in";
        else if (lower === "contains" || lower === "matches") operator = lower;
        else if (lower === "not" && this.isWord("in", 1)) {
          operator = "not in";
          consumed = 2;
        }
      }
      if (!operator) break;
      for (let n = 0; n < consumed; n += 1) this.next();
      const right = this.parseAdditive();
      left = { type: "binary", operator: operator as Extract<CrownFormulaNode, { type: "binary" }>["operator"], left, right };
    }
    return left;
  }

  private parseAdditive(): CrownFormulaNode {
    let left = this.parseMultiplicative();
    while (this.isOp("+") || this.isOp("-")) {
      const operator = this.next().value as "+" | "-";
      left = { type: "binary", operator, left, right: this.parseMultiplicative() };
    }
    return left;
  }

  private parseMultiplicative(): CrownFormulaNode {
    let left = this.parseUnary();
    while (this.isOp("*") || this.isOp("/") || this.isOp("%")) {
      const operator = this.next().value as "*" | "/" | "%";
      left = { type: "binary", operator, left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): CrownFormulaNode {
    if (this.isOp("-") || this.isOp("+")) {
      const operator = this.next().value as "-" | "+";
      return { type: "unary", operator, argument: this.parseUnary() };
    }
    if (this.isOp("!") || this.isWord("not")) {
      this.next();
      return { type: "unary", operator: "not", argument: this.parseUnary() };
    }
    return this.parseCallOrPrimary();
  }

  private parseCallOrPrimary(): CrownFormulaNode {
    const token = this.peek();
    const nonCallable = new Set(["and", "or", "not", "in"]);
    if (token.type === "identifier" && !nonCallable.has(token.value.toLowerCase()) && this.isPunct("(", 1)) {
      this.next();
      this.next();
      const args: CrownFormulaNode[] = [];
      if (!this.isPunct(")")) {
        for (;;) {
          args.push(this.parseConditional());
          if (!this.isPunct(",")) break;
          this.next();
        }
      }
      this.expectPunct(")");
      return { type: "call", callee: token.value, arguments: args };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): CrownFormulaNode {
    const token = this.peek();
    if (token.type === "number") {
      this.next();
      return { type: "literal", value: Number(token.value) };
    }
    if (token.type === "string") {
      this.next();
      return { type: "literal", value: token.value };
    }
    if (token.type === "identifier") {
      const lower = token.value.toLowerCase();
      if (lower === "true" || lower === "false") {
        this.next();
        return { type: "literal", value: lower === "true" };
      }
      if (lower === "null") {
        this.next();
        return { type: "literal", value: null };
      }
      if (RESERVED.has(lower)) throw new CrownFormulaError(`Unexpected keyword "${token.value}"`, token.position);
      this.next();
      return { type: "identifier", path: token.value.split(".") };
    }
    if (this.isPunct("(")) {
      this.next();
      const node = this.parseConditional();
      this.expectPunct(")");
      return node;
    }
    if (this.isPunct("[")) {
      this.next();
      const items: CrownFormulaNode[] = [];
      if (!this.isPunct("]")) {
        for (;;) {
          items.push(this.parseConditional());
          if (!this.isPunct(",")) break;
          this.next();
        }
      }
      this.expectPunct("]");
      return { type: "list", items };
    }
    throw new CrownFormulaError(token.type === "eof" ? "Unexpected end of formula" : `Unexpected "${token.value}"`, token.position);
  }
}

export function parseCrownFormula(source: string): CrownFormulaNode {
  return new Parser(tokenize(source)).parse();
}

function walk(node: CrownFormulaNode, visit: (node: CrownFormulaNode) => void): void {
  visit(node);
  switch (node.type) {
    case "unary":
      walk(node.argument, visit);
      break;
    case "binary":
    case "logical":
      walk(node.left, visit);
      walk(node.right, visit);
      break;
    case "conditional":
      walk(node.test, visit);
      walk(node.consequent, visit);
      walk(node.alternate, visit);
      break;
    case "call":
      node.arguments.forEach((arg) => walk(arg, visit));
      break;
    case "list":
      node.items.forEach((item) => walk(item, visit));
      break;
    default:
      break;
  }
}

export function compileCrownFormula(source: string): CompiledCrownFormula {
  try {
    const ast = parseCrownFormula(source);
    const identifiers = new Set<string>();
    const functions = new Set<string>();
    walk(ast, (node) => {
      if (node.type === "identifier") identifiers.add(node.path.join("."));
      if (node.type === "call") functions.add(node.callee);
    });
    return { source, ast, identifiers: [...identifiers], functions: [...functions] };
  } catch (error) {
    return {
      source,
      ast: null,
      identifiers: [],
      functions: [],
      error: error instanceof CrownFormulaError ? error : new CrownFormulaError(error instanceof Error ? error.message : String(error)),
    };
  }
}

/* -------------------------------------------------------------------------- */
/* Formatter                                                                   */
/* -------------------------------------------------------------------------- */

const PRECEDENCE: Record<string, number> = {
  conditional: 5,
  or: 10,
  and: 20,
  not: 25,
  comparison: 30,
  additive: 40,
  multiplicative: 50,
  unary: 60,
  call: 80,
  primary: 90,
};

function precedence(node: CrownFormulaNode): number {
  switch (node.type) {
    case "conditional":
      return PRECEDENCE.conditional!;
    case "logical":
      return node.operator === "or" ? PRECEDENCE.or! : PRECEDENCE.and!;
    case "binary":
      if (["==", "!=", "<", "<=", ">", ">=", "in", "not in", "contains", "matches"].includes(node.operator)) return PRECEDENCE.comparison!;
      if (["+", "-"].includes(node.operator)) return PRECEDENCE.additive!;
      return PRECEDENCE.multiplicative!;
    case "unary":
      return node.operator === "not" ? PRECEDENCE.not! : PRECEDENCE.unary!;
    case "call":
      return PRECEDENCE.call!;
    default:
      return PRECEDENCE.primary!;
  }
}

function quote(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\t/g, "\\t")}'`;
}

export function formatCrownFormula(node: CrownFormulaNode, parentPrecedence = 0, rightSide = false): string {
  const prec = precedence(node);
  let text: string;
  switch (node.type) {
    case "literal":
      text = typeof node.value === "string" ? quote(node.value) : String(node.value);
      break;
    case "identifier":
      text = node.path.join(".");
      break;
    case "list":
      text = `[${node.items.map((item) => formatCrownFormula(item)).join(", ")}]`;
      break;
    case "call":
      text = `${node.callee}(${node.arguments.map((arg) => formatCrownFormula(arg, 0)).join(", ")})`;
      break;
    case "unary": {
      const inner = formatCrownFormula(node.argument, node.operator === "not" ? PRECEDENCE.comparison! + 1 : prec, false);
      text = node.operator === "not" ? `not ${inner}` : `${node.operator}${inner}`;
      break;
    }
    case "logical": {
      const left = formatCrownFormula(node.left, prec, false);
      const right = formatCrownFormula(node.right, prec, true);
      text = `${left} ${node.operator} ${right}`;
      break;
    }
    case "binary": {
      const left = formatCrownFormula(node.left, prec, false);
      const right = formatCrownFormula(node.right, prec, true);
      text = `${left} ${node.operator} ${right}`;
      break;
    }
    case "conditional": {
      const test = formatCrownFormula(node.test, prec + 1, false);
      const consequent = formatCrownFormula(node.consequent, 0, false);
      const alternate = formatCrownFormula(node.alternate, prec, true);
      text = `${test} ? ${consequent} : ${alternate}`;
      break;
    }
    default:
      text = "";
  }
  const needsParens = prec < parentPrecedence || (rightSide && prec === parentPrecedence && node.type === "binary" && node.operator !== "+" && node.operator !== "*");
  return needsParens ? `(${text})` : text;
}

/* -------------------------------------------------------------------------- */
/* Evaluator                                                                   */
/* -------------------------------------------------------------------------- */

function isTruthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value as object).length === 0;
  return false;
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(toText).join(", ");
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function valuesEqual(a: unknown, b: unknown): boolean {
  const left = a === undefined ? null : a;
  const right = b === undefined ? null : b;
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => valuesEqual(item, right[index]));
  }
  if (typeof left === "object" && typeof right === "object") {
    try {
      return JSON.stringify(left) === JSON.stringify(right);
    } catch {
      return false;
    }
  }
  return false;
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const UK_DATE_ONLY_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const ISO_LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;

const MONTH_NAMES = [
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
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function parseDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string") return null;
  const text = value.trim();
  const iso = DATE_ONLY_RE.exec(text);
  if (iso) return new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
  const uk = UK_DATE_ONLY_RE.exec(text);
  if (uk) return new Date(Date.UTC(Number(uk[3]), Number(uk[2]) - 1, Number(uk[1])));
  const local = ISO_LOCAL_DATETIME_RE.exec(text);
  if (local) {
    return new Date(
      Date.UTC(
        Number(local[1]),
        Number(local[2]) - 1,
        Number(local[3]),
        Number(local[4]),
        Number(local[5]),
        Number(local[6] ?? 0),
        Number((local[7] ?? "").padEnd(3, "0") || 0),
      ),
    );
  }
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : new Date(parsed);
}

function isDateOnlyInput(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const text = value.trim();
  return DATE_ONLY_RE.test(text) || UK_DATE_ONLY_RE.test(text);
}

function formatDateValue(date: Date, format = "yyyy-MM-dd"): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = date.getUTCSeconds();
  const millis = date.getUTCMilliseconds();
  const weekday = date.getUTCDay();
  const hour12 = hours % 12 || 12;
  const token = /yyyy|yy|MMMM|MMM|MM|M|dddd|ddd|dd|d|HH|H|hh|h|mm|m|ss|s|SSS|tt|t/g;
  return format.replace(token, (part) => {
    switch (part) {
      case "yyyy":
        return String(year);
      case "yy":
        return pad(year % 100);
      case "MMMM":
        return MONTH_NAMES[month] ?? "";
      case "MMM":
        return (MONTH_NAMES[month] ?? "").slice(0, 3);
      case "MM":
        return pad(month + 1);
      case "M":
        return String(month + 1);
      case "dddd":
        return DAY_NAMES[weekday] ?? "";
      case "ddd":
        return (DAY_NAMES[weekday] ?? "").slice(0, 3);
      case "dd":
        return pad(day);
      case "d":
        return String(day);
      case "HH":
        return pad(hours);
      case "H":
        return String(hours);
      case "hh":
        return pad(hour12);
      case "h":
        return String(hour12);
      case "mm":
        return pad(minutes);
      case "m":
        return String(minutes);
      case "ss":
        return pad(seconds);
      case "s":
        return String(seconds);
      case "SSS":
        return pad(millis, 3);
      case "tt":
        return hours < 12 ? "AM" : "PM";
      case "t":
        return hours < 12 ? "A" : "P";
      default:
        return part;
    }
  });
}

function formatDateResult(date: Date, dateOnly: boolean): string {
  if (dateOnly) return formatDateValue(date, "yyyy-MM-dd");
  const base = formatDateValue(date, "yyyy-MM-ddTHH:mm:ss");
  const millis = date.getUTCMilliseconds();
  return millis ? `${base}.${String(millis).padStart(3, "0")}` : base;
}

function daysInMonthUtc(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function addMonthsToDate(date: Date, months: number): Date {
  const amount = Math.trunc(months);
  const total = date.getUTCFullYear() * 12 + date.getUTCMonth() + amount;
  const year = Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const day = Math.min(date.getUTCDate(), daysInMonthUtc(year, month));
  return new Date(
    Date.UTC(
      year,
      month,
      day,
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  );
}

function addWorkdaysToDate(date: Date, amount: number): Date {
  const count = Math.trunc(amount);
  if (count === 0) return new Date(date.getTime());
  const step = count > 0 ? 1 : -1;
  let remaining = Math.abs(count);
  const result = new Date(date.getTime());
  while (remaining > 0) {
    result.setUTCDate(result.getUTCDate() + step);
    const weekday = result.getUTCDay();
    if (weekday !== 0 && weekday !== 6) remaining -= 1;
  }
  return result;
}

function applyDateUnit(date: Date, amount: number, unit: string): Date | null {
  switch (unit) {
    case "milliseconds":
      return new Date(date.getTime() + amount);
    case "seconds":
      return new Date(date.getTime() + amount * 1000);
    case "minutes":
      return new Date(date.getTime() + amount * 60_000);
    case "hours":
      return new Date(date.getTime() + amount * 3_600_000);
    case "days":
      return new Date(date.getTime() + amount * 86_400_000);
    case "weeks":
      return new Date(date.getTime() + amount * 604_800_000);
    case "workdays":
      return addWorkdaysToDate(date, amount);
    case "workweeks":
      return addWorkdaysToDate(date, amount * 7);
    case "months":
      return addMonthsToDate(date, amount);
    case "years":
      return addMonthsToDate(date, Math.trunc(amount) * 12);
    default:
      return null;
  }
}

function addDateValue(args: unknown[], unit: string): string {
  const date = parseDate(args[0]);
  if (!date) return "";
  const amount = toNumber(args[1]);
  if (amount === null) return "";
  const result = applyDateUnit(date, amount, unit);
  if (!result) return "";
  const timeUnit = unit === "milliseconds" || unit === "seconds" || unit === "minutes" || unit === "hours";
  return formatDateResult(result, isDateOnlyInput(args[0]) && !timeUnit);
}

function flattenValues(values: unknown[]): unknown[] {
  const result: unknown[] = [];
  for (const value of values) {
    if (Array.isArray(value)) result.push(...flattenValues(value));
    else result.push(value);
  }
  return result;
}

function isoWeekNumber(date: Date): number {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(target.getUTCFullYear(), 0, 1);
  return Math.ceil(((target.getTime() - yearStart) / 86_400_000 + 1) / 7);
}

function dateDayOfYear(date: Date): number {
  const start = Date.UTC(date.getUTCFullYear(), 0, 1);
  return Math.floor((date.getTime() - start) / 86_400_000) + 1;
}

function wholeMonthsBetween(from: Date, to: Date): number {
  let months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
  const anchor = addMonthsToDate(from, months);
  if (months > 0 && to.getTime() < anchor.getTime()) months -= 1;
  else if (months < 0 && to.getTime() > anchor.getTime()) months += 1;
  return months;
}

function wholeYearsBetween(from: Date, to: Date): number {
  let years = to.getUTCFullYear() - from.getUTCFullYear();
  const anchor = addMonthsToDate(from, years * 12);
  if (years > 0 && to.getTime() < anchor.getTime()) years -= 1;
  else if (years < 0 && to.getTime() > anchor.getTime()) years += 1;
  return years;
}

function fixedNumberText(value: unknown, places: number): string {
  const number = toNumber(value) ?? 0;
  const digits = Math.max(0, Math.trunc(places));
  const factor = 10 ** digits;
  const rounded = Math.round(number * factor) / factor;
  return rounded.toFixed(digits);
}

function roundUsingExponent(value: unknown, places: unknown): number {
  const number = toNumber(value) ?? 0;
  if (number === 0) return 0;
  const digits = Math.trunc(toNumber(places) ?? 0);
  const rounded = Number(`${Math.round(Number(`${number}e${digits}`))}e-${digits}`);
  return Number.isFinite(rounded) ? rounded : 0;
}

const DATE_DIFF_UNITS: Record<string, string> = {
  ms: "milliseconds",
  mis: "milliseconds",
  millisecond: "milliseconds",
  milliseconds: "milliseconds",
  s: "seconds",
  sec: "seconds",
  second: "seconds",
  seconds: "seconds",
  fs: "seconds",
  min: "minutes",
  minute: "minutes",
  minutes: "minutes",
  fmin: "minutes",
  fullminute: "minutes",
  fullminutes: "minutes",
  h: "hours",
  hr: "hours",
  hour: "hours",
  hours: "hours",
  fh: "hours",
  fullhour: "hours",
  fullhours: "hours",
  d: "days",
  dy: "days",
  day: "days",
  days: "days",
  fd: "days",
  fullday: "days",
  fulldays: "days",
  w: "weeks",
  wk: "weeks",
  week: "weeks",
  weeks: "weeks",
  fw: "weeks",
  fullweek: "weeks",
  fullweeks: "weeks",
  m: "months",
  mo: "months",
  mon: "months",
  month: "months",
  months: "months",
  y: "years",
  yr: "years",
  year: "years",
  years: "years",
  fm: "fullMonths",
  fullmonth: "fullMonths",
  fullmonths: "fullMonths",
  "full-month": "fullMonths",
  "full-months": "fullMonths",
  fy: "fullYears",
  fullyear: "fullYears",
  fullyears: "fullYears",
  "full-year": "fullYears",
  "full-years": "fullYears",
};

function dateDiffValue(from: Date, to: Date, unitInput: string): number | undefined {
  const unit = DATE_DIFF_UNITS[unitInput.trim().toLowerCase()] ?? unitInput.trim().toLowerCase();
  const ms = to.getTime() - from.getTime();
  switch (unit) {
    case "milliseconds":
      return Math.trunc(ms);
    case "seconds":
      return Math.trunc(ms / 1000);
    case "minutes":
      return Math.trunc(ms / 60_000);
    case "hours":
      return Math.trunc(ms / 3_600_000);
    case "days":
      return Math.trunc(ms / 86_400_000);
    case "weeks":
      return Math.trunc(ms / 604_800_000);
    case "months":
      return (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
    case "years":
      return to.getUTCFullYear() - from.getUTCFullYear();
    case "fullMonths":
      return wholeMonthsBetween(from, to);
    case "fullYears":
      return wholeYearsBetween(from, to);
    default:
      return undefined;
  }
}

function formatPlaceholderTemplate(template: string, values: unknown[]): string {
  return template.replace(/\{(\d+)\}/g, (match, index: string) => {
    const value = values[Number(index)];
    return value === undefined ? match : toText(value);
  });
}

function itemField(item: unknown, field: string): unknown {
  if (!item || typeof item !== "object") return undefined;
  let current: unknown = item;
  for (const segment of field.split(".")) {
    if (current && typeof current === "object" && segment in (current as Record<string, unknown>)) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

function listItems(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === null || value === undefined ? [] : [value];
}

function aggregateBy(name: string, args: unknown[]): { handled: boolean; value?: unknown } {
  const field = toText(args[1]);
  const items = listItems(args[0]).map((item) => itemField(item, field));
  const numbers = items.map(toNumber).filter((value): value is number => value !== null);
  switch (name) {
    case "sumBy":
      return { handled: true, value: numbers.reduce((total, value) => total + value, 0) };
    case "avgBy":
      return { handled: true, value: numbers.length ? numbers.reduce((total, value) => total + value, 0) / numbers.length : 0 };
    case "minBy":
      return { handled: true, value: numbers.length ? Math.min(...numbers) : undefined };
    case "maxBy":
      return { handled: true, value: numbers.length ? Math.max(...numbers) : undefined };
    case "countBy":
      return { handled: true, value: items.filter((value) => value !== null && value !== undefined && value !== "").length };
    case "joinBy":
      return { handled: true, value: items.map(toText).filter((value) => value !== "").join(toText(args[2] ?? ", ")) };
    case "valuesBy":
      return { handled: true, value: items };
    default:
      return { handled: false };
  }
}

function regexFrom(pattern: unknown, flags = ""): RegExp | null {
  const raw = toText(pattern);
  const literal = /^\/([\s\S]*)\/([a-z]*)$/.exec(raw);
  try {
    return literal ? new RegExp(literal[1]!, literal[2]!.replace(/[gy]/g, "")) : new RegExp(raw, flags.replace(/[gy]/g, ""));
  } catch {
    return null;
  }
}

function compareRelational(left: unknown, right: unknown, operator: string): boolean {
  const a = toNumber(left);
  const b = toNumber(right);
  let x: number | string;
  let y: number | string;
  if (a !== null && b !== null) {
    x = a;
    y = b;
  } else {
    const da = parseDate(left);
    const db = parseDate(right);
    if (da && db) {
      x = da.getTime();
      y = db.getTime();
    } else {
      x = toText(left);
      y = toText(right);
    }
  }
  switch (operator) {
    case "<":
      return x < y;
    case "<=":
      return x <= y;
    case ">":
      return x > y;
    case ">=":
      return x >= y;
    default:
      return false;
  }
}

function containsValue(left: unknown, right: unknown, ignoreCase = false): boolean {
  if (Array.isArray(left)) return left.some((item) => (ignoreCase ? toText(item).toLowerCase() === toText(right).toLowerCase() : valuesEqual(item, right)));
  const haystack = toText(left);
  const needle = toText(right);
  return ignoreCase ? haystack.toLowerCase().includes(needle.toLowerCase()) : haystack.includes(needle);
}

function evaluateBuiltin(name: string, args: unknown[], context: CrownFormulaContext, lazy: (node: CrownFormulaNode) => unknown, rawArgs: CrownFormulaNode[]): { handled: boolean; value?: unknown } {
  const now = context.now ?? new Date();
  if (name.endsWith("By") && ["sumBy", "avgBy", "minBy", "maxBy", "countBy", "joinBy", "valuesBy"].includes(name)) {
    return aggregateBy(name, args);
  }
  switch (name) {
    case "if":
      return { handled: true, value: rawArgs.length > 0 && isTruthy(lazy(rawArgs[0]!)) ? (rawArgs[1] ? lazy(rawArgs[1]) : null) : rawArgs[2] ? lazy(rawArgs[2]) : null };
    case "coalesce":
      return { handled: true, value: args.find((arg) => !isEmpty(arg)) ?? null };
    case "empty":
      return { handled: true, value: isEmpty(args[0]) };
    case "notEmpty":
      return { handled: true, value: !isEmpty(args[0]) };
    case "length":
      return { handled: true, value: typeof args[0] === "string" ? args[0].length : Array.isArray(args[0]) ? args[0].length : 0 };
    case "count":
      return { handled: true, value: Array.isArray(args[0]) ? args[0].length : isEmpty(args[0]) ? 0 : 1 };
    case "text":
    case "string":
      return { handled: true, value: toText(args[0]) };
    case "number":
      return { handled: true, value: toNumber(args[0]) ?? 0 };
    case "boolean":
      return { handled: true, value: isTruthy(args[0]) };
    case "upper":
      return { handled: true, value: toText(args[0]).toUpperCase() };
    case "ucfirst": {
      const text = toText(args[0]);
      return { handled: true, value: text.charAt(0).toUpperCase() + text.slice(1) };
    }
    case "lower":
      return { handled: true, value: toText(args[0]).toLowerCase() };
    case "trim":
      return { handled: true, value: toText(args[0]).trim() };
    case "substr":
    case "substring": {
      const text = toText(args[0]);
      const start = Math.trunc(toNumber(args[1]) ?? 0);
      if (name === "substr") {
        const length = toNumber(args[2]);
        return { handled: true, value: length === null ? text.substring(start) : text.substring(start, start + Math.trunc(length)) };
      }
      const end = toNumber(args[2]);
      return { handled: true, value: end === null ? text.substring(start) : text.substring(start, Math.trunc(end)) };
    }
    case "replaceAll":
      return { handled: true, value: toText(args[0]).split(toText(args[1])).join(toText(args[2])) };
    case "replace": {
      const pattern = toText(args[1]);
      const replacement = toText(args[2]);
      try {
        return { handled: true, value: toText(args[0]).replace(new RegExp(pattern, "g"), replacement) };
      } catch {
        return { handled: true, value: toText(args[0]).split(pattern).join(replacement) };
      }
    }
    case "contains":
      return { handled: true, value: containsValue(args[0], args[1], isTruthy(args[2])) };
    case "startsWith":
      return { handled: true, value: toText(args[0]).startsWith(toText(args[1])) };
    case "endsWith":
      return { handled: true, value: toText(args[0]).endsWith(toText(args[1])) };
    case "matches": {
      const regex = regexFrom(args[1]);
      return { handled: true, value: regex ? regex.test(toText(args[0])) : false };
    }
    case "add":
      return { handled: true, value: toNumber(args[0]) !== null && toNumber(args[1]) !== null ? toNumber(args[0])! + toNumber(args[1])! : toText(args[0]) + toText(args[1]) };
    case "sum":
    case "total":
      return { handled: true, value: args.flat().reduce<number>((total, item) => total + (toNumber(item) ?? 0), 0) };
    case "avg":
      return { handled: true, value: args.flat().length === 0 ? 0 : args.flat().reduce<number>((total, item) => total + (toNumber(item) ?? 0), 0) / args.flat().length };
    case "min": {
      const nums = args.flat().map(toNumber).filter((n): n is number => n !== null);
      return { handled: true, value: nums.length ? Math.min(...nums) : undefined };
    }
    case "max": {
      const nums = args.flat().map(toNumber).filter((n): n is number => n !== null);
      return { handled: true, value: nums.length ? Math.max(...nums) : undefined };
    }
    case "round": {
      const value = toNumber(args[0]) ?? 0;
      const places = toNumber(args[1]) ?? 0;
      const factor = 10 ** places;
      return { handled: true, value: Math.round((value + Number.EPSILON) * factor) / factor };
    }
    case "floor":
      return { handled: true, value: Math.floor((toNumber(args[0]) ?? 0) * 10 ** (toNumber(args[1]) ?? 0)) / 10 ** (toNumber(args[1]) ?? 0) };
    case "ceil":
      return { handled: true, value: Math.ceil((toNumber(args[0]) ?? 0) * 10 ** (toNumber(args[1]) ?? 0)) / 10 ** (toNumber(args[1]) ?? 0) };
    case "dateFormat":
    case "dateformat":
    case "timeFormat":
    case "timeformat": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? formatDateValue(date, toText(args[1] ?? "yyyy-MM-dd")) : "" };
    }
    case "format": {
      const kind = toText(args[2]).toLowerCase();
      if (kind === "date" || kind === "time" || kind === "datetime") {
        const date = parseDate(args[0]);
        return { handled: true, value: date ? formatDateValue(date, toText(args[1] ?? "yyyy-MM-dd")) : "" };
      }
      return { handled: true, value: formatPlaceholderTemplate(toText(args[0]), args.slice(1)) };
    }
    case "abs":
      return { handled: true, value: Math.abs(toNumber(args[0]) ?? 0) };
    case "concat":
      return { handled: true, value: args.map(toText).join("") };
    case "join":
      return { handled: true, value: (Array.isArray(args[0]) ? args[0] : [args[0]]).map(toText).join(toText(args[1] ?? ", ")) };
    case "today":
      return { handled: true, value: formatDateValue(now, "yyyy-MM-dd") };
    case "now":
      return { handled: true, value: formatDateValue(now, "yyyy-MM-ddTHH:mm:ss") };
    case "formatDate": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? formatDateValue(date, toText(args[1] ?? "yyyy-MM-dd")) : "" };
    }
    case "dateDiff": {
      const a = parseDate(args[0]);
      const b = parseDate(args[1]);
      if (!a || !b) return { handled: true, value: undefined };
      const unit = toText(args[2] ?? "days");
      const value = dateDiffValue(a, b, unit);
      return { handled: true, value: value ?? Math.trunc((b.getTime() - a.getTime()) / 86_400_000) };
    }
    case "addDays":
    case "adddays":
      return { handled: true, value: addDateValue(args, "days") };
    case "addWeeks":
    case "addweeks":
      return { handled: true, value: addDateValue(args, "weeks") };
    case "addWorkdays":
    case "addworkdays":
      return { handled: true, value: addDateValue(args, "workdays") };
    case "addWorkweeks":
    case "addworkweeks":
      return { handled: true, value: addDateValue(args, "workweeks") };
    case "addMonths":
    case "addmonths":
      return { handled: true, value: addDateValue(args, "months") };
    case "addYears":
    case "addyears":
      return { handled: true, value: addDateValue(args, "years") };
    case "addHours":
    case "addhours":
      return { handled: true, value: addDateValue(args, "hours") };
    case "addMinutes":
    case "addminutes":
      return { handled: true, value: addDateValue(args, "minutes") };
    case "addSeconds":
    case "addseconds":
      return { handled: true, value: addDateValue(args, "seconds") };
    case "addMilliseconds":
    case "addmilliseconds":
      return { handled: true, value: addDateValue(args, "milliseconds") };
    case "dayName": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: "UTC" }).format(date) : "" };
    }
    case "monthName": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? MONTH_NAMES[date.getUTCMonth()] ?? "" : "" };
    }
    case "getDay": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? date.getUTCDate() : null };
    }
    case "getWeek": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? Math.ceil(date.getUTCDate() / 7) : null };
    }
    case "getMonth": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? date.getUTCMonth() + 1 : null };
    }
    case "getYear": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? date.getUTCFullYear() : null };
    }
    case "dayofweek": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? date.getUTCDay() + 1 : null };
    }
    case "dayofyear": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? dateDayOfYear(date) : null };
    }
    case "weekofyear": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? isoWeekNumber(date) : null };
    }
    case "dow": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? date.getUTCDay() : null };
    }
    case "isLeapYear": {
      const date = parseDate(args[0]);
      const year = date ? date.getUTCFullYear() : toNumber(args[0]);
      if (year === null) return { handled: true, value: 0 };
      const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      return { handled: true, value: leap ? 1 : 0 };
    }
    case "toCamelCase": {
      const value = toText(args[0])
        .replace(/\s+([^\s])/g, (_match, character: string) => character.toUpperCase())
        .replace(/^[A-Z]/, (character) => character.toLowerCase());
      return { handled: true, value };
    }
    case "fromCamelCase": {
      let value = toText(args[0]).replace(/([A-Z])/g, " $1");
      if (isTruthy(args[1])) value = value.charAt(0).toUpperCase() + value.slice(1);
      return { handled: true, value };
    }
    case "toUnderScore": {
      const value = toText(args[0])
        .replace(/\s+/g, "_")
        .replace(/^[A-Z]/, (character) => character.toLowerCase());
      return { handled: true, value };
    }
    case "fromUnderScore": {
      let value = toText(args[0]).replace(/_/g, " ");
      if (isTruthy(args[1])) value = value.charAt(0).toUpperCase() + value.slice(1);
      return { handled: true, value };
    }
    case "pad": {
      const raw = toText(args[0]);
      const fill = raw === "" ? "*" : raw;
      const count = Math.max(Math.trunc(toNumber(args[1]) ?? 0), 0);
      return { handled: true, value: fill.repeat(count) };
    }
    case "n":
      return { handled: true, value: fixedNumberText(args[0], 2) };
    case "decimal":
      return { handled: true, value: fixedNumberText(args[0], toNumber(args[1]) ?? 0) };
    case "roundUsingExponent":
      return { handled: true, value: roundUsingExponent(args[0], args[1]) };
    case "instr":
    case "inString":
      return { handled: true, value: containsValue(args[0], args[1], true) };
    case "inArray": {
      const flat = flattenValues(args);
      if (flat.length < 2) return { handled: true, value: false };
      const target = flat.pop();
      return { handled: true, value: flat.some((item) => valuesEqual(item, target)) };
    }
    case "entry": {
      const flat = flattenValues(args);
      if (flat.length <= 1) return { handled: true, value: "" };
      const index = Math.trunc(toNumber(flat.pop()) ?? 0);
      if (!index) return { handled: true, value: "" };
      return { handled: true, value: flat[index - 1] ?? "" };
    }
    case "split": {
      const input = toText(args[0]);
      const separator = toText(args[1] ?? ",") || ",";
      if (!input) return { handled: true, value: [] };
      return { handled: true, value: input.split(separator).map((part) => part.trim()) };
    }
    case "array":
      return { handled: true, value: args.slice() };
    case "token":
      return { handled: true, value: context.resolveToken ? context.resolveToken(toText(args[0])) : context.resolve(toText(args[0])) };
    case "display":
      return { handled: true, value: context.resolveDisplay ? context.resolveDisplay(toText(args[0])) : context.resolve(toText(args[0])) };
    case "label":
      return { handled: true, value: context.resolveLabel ? context.resolveLabel(toText(args[0])) : context.resolve(toText(args[0])) };
    default:
      return { handled: false };
  }
}

export function evaluateCrownNode(node: CrownFormulaNode, context: CrownFormulaContext): unknown {
  const lazy = (child: CrownFormulaNode): unknown => evaluateCrownNode(child, context);
  switch (node.type) {
    case "literal":
      return node.value;
    case "identifier":
      return context.resolve(node.path.join("."));
    case "list":
      return node.items.map(lazy);
    case "unary": {
      if (node.operator === "not") return !isTruthy(lazy(node.argument));
      const numeric = toNumber(lazy(node.argument)) ?? 0;
      return node.operator === "-" ? -numeric : numeric;
    }
    case "logical": {
      if (node.operator === "and") return isTruthy(lazy(node.left)) && isTruthy(lazy(node.right));
      return isTruthy(lazy(node.left)) || isTruthy(lazy(node.right));
    }
    case "conditional":
      return isTruthy(lazy(node.test)) ? lazy(node.consequent) : lazy(node.alternate);
    case "binary": {
      if (node.operator === "==") return valuesEqual(lazy(node.left), lazy(node.right));
      if (node.operator === "!=") return !valuesEqual(lazy(node.left), lazy(node.right));
      const left = lazy(node.left);
      const right = lazy(node.right);
      switch (node.operator) {
        case "<":
        case "<=":
        case ">":
        case ">=":
          return compareRelational(left, right, node.operator);
        case "+": {
          const a = toNumber(left);
          const b = toNumber(right);
          return a !== null && b !== null ? a + b : Number.NaN;
        }
        case "-":
          return (toNumber(left) ?? 0) - (toNumber(right) ?? 0);
        case "*":
          return (toNumber(left) ?? 0) * (toNumber(right) ?? 0);
        case "/":
          return (toNumber(left) ?? 0) / (toNumber(right) ?? 1);
        case "%":
          return (toNumber(left) ?? 0) % (toNumber(right) ?? 1);
        case "contains":
          return containsValue(left, right, false);
        case "matches": {
          const regex = regexFrom(right);
          return regex ? regex.test(toText(left)) : false;
        }
        case "in":
        case "not in": {
          const list = Array.isArray(right) ? right : toText(right).split(",").map((part) => part.trim());
          const found = list.some((item) => valuesEqual(left, item));
          return node.operator === "in" ? found : !found;
        }
        default:
          return undefined;
      }
    }
    case "call": {
      const name = node.callee;
      const rawArgs = node.arguments;
      if (name === "if") {
        const test = rawArgs[0] ? lazy(rawArgs[0]) : null;
        if (isTruthy(test)) return rawArgs[1] ? lazy(rawArgs[1]) : null;
        return rawArgs[2] ? lazy(rawArgs[2]) : null;
      }
      const custom = context.functions?.[name];
      const args = rawArgs.map(lazy);
      if (custom) return custom(args, context, lazy);
      const builtin = evaluateBuiltin(name, args, context, lazy, rawArgs);
      if (builtin.handled) return builtin.value;
      throw new CrownFormulaError(`Unknown function "${name}"`, 0);
    }
    default:
      return undefined;
  }
}

export function evaluateCrownFormula(source: string, context: CrownFormulaContext): unknown {
  return evaluateCrownNode(parseCrownFormula(source), context);
}

export function evaluateCrownCondition(source: string | null | undefined, context: CrownFormulaContext, fallback = false): boolean {
  if (typeof source !== "string" || source.trim() === "") return fallback;
  try {
    return isTruthy(evaluateCrownFormula(source, context));
  } catch {
    return fallback;
  }
}

export function formatCrownFormulaSource(node: CrownFormulaNode): string {
  return formatCrownFormula(node, 0, false);
}
