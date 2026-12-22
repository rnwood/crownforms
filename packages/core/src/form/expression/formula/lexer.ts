import { CrownFormulaError } from "./types";

type TokenType = "number" | "string" | "identifier" | "operator" | "punctuation" | "eof";
export interface Token {
  type: TokenType;
  value: string;
  position: number;
}

const MULTI_OPS = ["==", "!=", "<=", ">=", "&&", "||", "<>"];
const SINGLE_OPS = new Set(["+", "-", "*", "/", "%", "<", ">", "=", "!", "?"]);
const PUNCTUATION = new Set(["(", ")", "[", "]", ",", ":", "."]);

export function tokenize(source: string): Token[] {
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
