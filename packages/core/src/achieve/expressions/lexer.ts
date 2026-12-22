import { ExpressionSyntaxError, type Lexeme, type LexemeType } from "./types";

export const BINARY_KEYWORDS: Record<string, string> = {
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
  instring: "instring",
  inarray: "inarray",
  instr: "instr",
  gt: ">",
  lt: "<",
  gte: ">=",
  lte: "<=",
  mod: "%",
};

export const UNARY_KEYWORDS = new Set(["not"]);
export const POSTFIX_KEYWORDS = new Set(["hasnovaluelist", "hasvaluelist"]);

/** Normalise vendor typos without changing token positions where possible. */
export function normaliseExpressionSource(source: string): string {
  return source.replace(/\bisn['’]t\b/gi, "isnt ");
}

export const LITERAL_KEYWORDS: Record<string, string | number | boolean | null> = {
  true: true,
  false: false,
  null: null,
};

export const OPERATOR_ALIASES: Record<string, string> = {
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
