import { CrownFormulaError, type CompiledCrownFormula, type CrownFormulaNode } from "./types";
import { tokenize, type Token } from "./lexer";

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

export function walk(node: CrownFormulaNode, visit: (node: CrownFormulaNode) => void): void {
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
