import type { CrownFormulaNode } from "../expression/formula";
import { formatCrownFormulaSource } from "../expression/formula";
import type { ConversionIssue } from "../model/types";
import { toFieldIdentifier } from "../model/types";

/**
 * Translator for the expression syntax used by Power Pages multistep form
 * condition steps (and similar simple vendor condition clauses):
 *
 *   ce_currentlyemployed == true
 *   pqvd_flag == true and statuscode = 100000002
 *   contains(pqvd_code, 'ABC') or not(pqvd_disabled)
 *
 * The subset supports attribute identifiers, strings, numbers, booleans,
 * parentheses, comparisons, `and`/`or`/`not` (or `&&`/`||`/`!`), single `=`
 * equality and a handful of function names mapped to Crown Expression.
 */

type TokType = "ident" | "string" | "number" | "punct" | "eof";
interface Tok {
  type: TokType;
  value: string;
  position: number;
}

function tokenize(source: string): Tok[] {
  const tokens: Tok[] = [];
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
      if (tokens[tokens.length - 1]?.position !== start) throw new Error("Unterminated string in condition");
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
      while (i < source.length && /[A-Za-z0-9_.$]/.test(source[i]!)) i += 1;
      tokens.push({ type: "ident", value: source.slice(start, i), position: start });
      continue;
    }
    const three = source.slice(i, i + 3);
    if (three === "==*" || three === "!=*") {
      tokens.push({ type: "punct", value: three, position: i });
      i += 3;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (["==", "!=", "<>", ">=", "<=", "&&", "||", "=*", "~="].includes(two)) {
      tokens.push({ type: "punct", value: two, position: i });
      i += 2;
      continue;
    }
    if ("()[],.!+-*/%<>=?&|~".includes(ch)) {
      tokens.push({ type: "punct", value: ch, position: i });
      i += 1;
      continue;
    }
    throw new Error(`Unexpected character "${ch}" in condition`);
  }
  tokens.push({ type: "eof", value: "", position: source.length });
  return tokens;
}

const LITERAL = (value: string | number | boolean | null): CrownFormulaNode => ({ type: "literal", value });
const IDENT = (name: string): CrownFormulaNode => ({ type: "identifier", path: [toFieldIdentifier(name)] });

/**
 * Power Pages LIKE comparison (`=*`, `==*`, `~=`, `!=*`): `*` is the SQL
 * wildcard; the runtime comparison is case-insensitive.
 */
function likeComparison(left: CrownFormulaNode, right: CrownFormulaNode, negate: boolean): CrownFormulaNode {
  if (right.type !== "literal" || right.value === null) {
    throw new Error("LIKE comparison requires a literal pattern");
  }
  const pattern = String(right.value)
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\\\*/g, ".*");
  const matches: CrownFormulaNode = {
    type: "call",
    callee: "matches",
    arguments: [
      { type: "call", callee: "text", arguments: [left] },
      LITERAL(`/^${pattern}$/i`),
    ],
  };
  return negate ? { type: "unary", operator: "not", argument: matches } : matches;
}

class ConditionParser {
  private pos = 0;
  constructor(private readonly tokens: Tok[]) {}

  parse(): CrownFormulaNode {
    const node = this.parseOr();
    if (this.peek().type !== "eof") throw new Error(`Unexpected "${this.peek().value}" in condition`);
    return node;
  }
  private peek(offset = 0): Tok {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)]!;
  }
  private next(): Tok {
    const token = this.peek();
    if (token.type !== "eof") this.pos += 1;
    return token;
  }
  private isPunc(value: string, offset = 0): boolean {
    const token = this.peek(offset);
    return token.type === "punct" && token.value === value;
  }
  private isWord(value: string, offset = 0): boolean {
    const token = this.peek(offset);
    return token.type === "ident" && token.value.toLowerCase() === value;
  }
  private matchPunc(value: string): boolean {
    if (this.isPunc(value)) {
      this.next();
      return true;
    }
    return false;
  }
  private expectPunc(value: string): void {
    if (!this.matchPunc(value)) throw new Error(`Expected "${value}" in condition`);
  }

  private parseOr(): CrownFormulaNode {
    let left = this.parseAnd();
    while (this.isPunc("||") || this.isPunc("|") || this.isWord("or")) {
      this.next();
      left = { type: "logical", operator: "or", left, right: this.parseAnd() };
    }
    return left;
  }
  private parseAnd(): CrownFormulaNode {
    let left = this.parseNot();
    while (this.isPunc("&&") || this.isPunc("&") || this.isWord("and")) {
      this.next();
      left = { type: "logical", operator: "and", left, right: this.parseNot() };
    }
    return left;
  }
  private parseNot(): CrownFormulaNode {
    if (this.isPunc("!") || this.isWord("not")) {
      this.next();
      return { type: "unary", operator: "not", argument: this.parseNot() };
    }
    return this.parseComparison();
  }
  private parseComparison(): CrownFormulaNode {
    let left = this.parseAdditive();
    while (
      this.peek().type === "punct" &&
      ["==", "!=", "<>", "=", ">", ">=", "<", "<=", "=*", "==*", "~=", "!=*"].includes(this.peek().value)
    ) {
      const op = this.next().value;
      const right = this.parseAdditive();
      if (["=*", "==*", "~=", "!=*"].includes(op)) {
        left = likeComparison(left, right, op === "!=*");
        continue;
      }
      const operator = op === "=" ? "==" : op === "<>" ? "!=" : (op as "==" | "!=" | ">" | ">=" | "<" | "<=");
      left = { type: "binary", operator, left, right };
    }
    return left;
  }
  private parseAdditive(): CrownFormulaNode {
    let left = this.parseMultiplicative();
    while (this.isPunc("+") || this.isPunc("-")) {
      const operator = this.next().value as "+" | "-";
      left = { type: "binary", operator, left, right: this.parseMultiplicative() };
    }
    return left;
  }
  private parseMultiplicative(): CrownFormulaNode {
    let left = this.parseUnary();
    while (this.isPunc("*") || this.isPunc("/") || this.isPunc("%")) {
      const operator = this.next().value as "*" | "/" | "%";
      left = { type: "binary", operator, left, right: this.parseUnary() };
    }
    return left;
  }
  private parseUnary(): CrownFormulaNode {
    if (this.isPunc("-") || this.isPunc("+")) {
      const operator = this.next().value as "-" | "+";
      return { type: "unary", operator, argument: this.parseUnary() };
    }
    return this.parsePrimary();
  }
  private parsePrimary(): CrownFormulaNode {
    const token = this.peek();
    if (token.type === "string") {
      this.next();
      return LITERAL(token.value);
    }
    if (token.type === "number") {
      this.next();
      return LITERAL(Number(token.value));
    }
    if (token.type === "ident") {
      this.next();
      const lower = token.value.toLowerCase();
      if (lower === "true") return LITERAL(true);
      if (lower === "false") return LITERAL(false);
      if (lower === "null" || lower === "undefined") return LITERAL(null);
      if (this.matchPunc("(")) {
        const args: CrownFormulaNode[] = [];
        if (!this.isPunc(")")) {
          for (;;) {
            args.push(this.parseOr());
            if (!this.matchPunc(",")) break;
          }
        }
        this.expectPunc(")");
        if (lower === "isnull") return { type: "call", callee: "empty", arguments: args };
        if (lower === "isnotnull") return { type: "call", callee: "notEmpty", arguments: args };
        const callee = lower === "contains" ? "contains" : token.value;
        return { type: "call", callee, arguments: args };
      }
      return IDENT(token.value);
    }
    if (this.matchPunc("(")) {
      const node = this.parseOr();
      this.expectPunc(")");
      return node;
    }
    throw new Error(`Unexpected token "${token.value}" in condition`);
  }
}

export interface ConditionTranslation {
  expression?: string;
  issues: ConversionIssue[];
}

export function translateSimpleCondition(source: string | null | undefined, path?: string): ConditionTranslation {
  if (typeof source !== "string" || source.trim() === "") return { issues: [] };
  try {
    const ast = new ConditionParser(tokenize(source)).parse();
    return { expression: formatCrownFormulaSource(ast), issues: [] };
  } catch (error) {
    return {
      issues: [
        {
          severity: "warning",
          code: "condition-translate",
          message: `Could not translate condition "${source}": ${error instanceof Error ? error.message : String(error)}`,
          path,
        },
      ],
    };
  }
}
