import {
  BINARY_KEYWORDS,
  LITERAL_KEYWORDS,
  OPERATOR_ALIASES,
  POSTFIX_KEYWORDS,
  UNARY_KEYWORDS,
  normaliseExpressionSource,
  tokenizeExpression,
} from "./lexer";
import {
  ExpressionSyntaxError,
  type CompiledExpression,
  type ExpressionNode,
  type Lexeme,
  type LexemeType,
} from "./types";

const POSTFIX_DATE_UNITS: Record<string, string> = {
  ms: "addMilliseconds",
  mss: "addMilliseconds",
  millisecond: "addMilliseconds",
  milliseconds: "addMilliseconds",
  sec: "addSeconds",
  secs: "addSeconds",
  second: "addSeconds",
  seconds: "addSeconds",
  s: "addSeconds",
  min: "addMinutes",
  mins: "addMinutes",
  minute: "addMinutes",
  minutes: "addMinutes",
  hr: "addHours",
  hrs: "addHours",
  hour: "addHours",
  hours: "addHours",
  h: "addHours",
  dy: "addDays",
  dys: "addDays",
  day: "addDays",
  days: "addDays",
  d: "addDays",
  wk: "addWeeks",
  wks: "addWeeks",
  week: "addWeeks",
  weeks: "addWeeks",
  w: "addWeeks",
  mon: "addMonths",
  mons: "addMonths",
  month: "addMonths",
  months: "addMonths",
  fullmonth: "addMonths",
  fullmonths: "addMonths",
  m: "addMonths",
  yr: "addYears",
  yrs: "addYears",
  year: "addYears",
  years: "addYears",
  fullyear: "addYears",
  fullyears: "addYears",
  y: "addYears",
  wdy: "addWorkdays",
  wdys: "addWorkdays",
  wd: "addWorkdays",
  workday: "addWorkdays",
  workdays: "addWorkdays",
  wwk: "addWorkweeks",
  wwks: "addWorkweeks",
  workweek: "addWorkweeks",
  workweeks: "addWorkweeks",
};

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
    const next = this.peek();
    if (next.type === "punctuation" && (next.value === "?" || next.value === ":")) {
      throw new ExpressionSyntaxError(
        "Ternary conditional expressions are not supported in Service Designer expressions",
        this.source,
        next.position,
      );
    }
    return test;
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
      // Service Designer gives "and" and "or" the same precedence.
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
    instr: 1,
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
      let operator = info.operator;
      // `is not` is the negated form of `is` (isnt / !==).
      if (
        operator === "===" &&
        this.peek(1).type === "identifier" &&
        this.peek(1).value.toLowerCase() === "not"
      ) {
        this.next();
        this.next();
        operator = "!==";
      } else {
        this.next();
      }
      if (POSTFIX_KEYWORDS.has(operator)) {
        left = { type: "binary", operator, left, right: { type: "literal", value: null } };
        continue;
      }
      const right = this.parseBinary(precedence + 1);
      if (operator === "+" || operator === "-") {
        const unitToken = this.peek();
        if (unitToken.type === "identifier") {
          const helper = POSTFIX_DATE_UNITS[unitToken.value.toLowerCase()];
          if (helper) {
            this.next();
            left = {
              type: "call",
              callee: helper,
              arguments:
                operator === "+"
                  ? [left, right]
                  : [left, { type: "unary", operator: "-", argument: right }],
            };
            continue;
          }
        }
      }
      left = { type: "binary", operator, left, right };
    }
    return left;
  }

  private parseUnary(): ExpressionNode {
    const info = this.binaryOperator();
    if (info && info.kind === "unary") {
      const current = this.peek();
      const next = this.peek(1);
      const isCall =
        current.type === "identifier" &&
        current.value.toLowerCase() === "not" &&
        next.type === "punctuation" &&
        next.value === "(";
      // `not(...)` is a lazy function call (including the 3-argument
      // Service Designer form), while `not x` remains unary negation.
      if (!isCall) {
        this.next();
        const operator = info.operator === "not" ? "!" : info.operator;
        return { type: "unary", operator, argument: this.parseUnary() };
      }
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
