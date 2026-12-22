import { keywordsFor } from "./dialects";
import type { ExpressionDialect } from "./types";

export interface HighlightRange {
  from: number;
  to: number;
  className: string;
}

/**
 * Tokenise an expression for syntax highlighting. Kept as plain ranges so the
 * same logic drives both CodeMirror decorations and any other renderer.
 */
export function highlightRanges(
  source: string,
  dialect: ExpressionDialect = "achieve",
  tokenPaths?: Set<string>,
): HighlightRange[] {
  const ranges: HighlightRange[] = [];
  let index = 0;
  const keywords = keywordsFor(dialect);
  const push = (from: number, to: number, className: string) => {
    if (to > from) ranges.push({ from, to, className });
  };
  while (index < source.length) {
    const char = source[index]!;
    if (char === "{" && dialect === "achieve") {
      const close = source.indexOf("}", index + 1);
      const end = close >= 0 ? close + 1 : source.length;
      push(index, end, "expr-token");
      index = end;
      continue;
    }
    if (char === "'" || char === '"') {
      let end = index + 1;
      while (end < source.length) {
        if (source[end] === "\\") {
          end += 2;
          continue;
        }
        if (source[end] === char) {
          end += 1;
          break;
        }
        end += 1;
      }
      push(index, Math.min(end, source.length), "expr-string");
      index = Math.min(end, source.length);
      continue;
    }
    if (/[0-9]/.test(char)) {
      let end = index + 1;
      while (end < source.length && /[0-9]/.test(source[end]!)) end += 1;
      if (source[end] === "." && /[0-9]/.test(source[end + 1] ?? "")) {
        end += 1;
        while (end < source.length && /[0-9]/.test(source[end]!)) end += 1;
      }
      push(index, end, "expr-number");
      index = end;
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      let end = index + 1;
      while (end < source.length && /[A-Za-z0-9_]/.test(source[end]!)) end += 1;
      if (dialect === "crown") {
        // Crown field paths can be dotted (parent.child).
        while (source[end] === "." && /[A-Za-z_]/.test(source[end + 1] ?? "")) {
          end += 2;
          while (end < source.length && /[A-Za-z0-9_]/.test(source[end]!)) end += 1;
        }
      }
      const word = source.slice(index, end);
      const lower = word.toLowerCase();
      const twoWord =
        dialect === "achieve" && lower === "is"
          ? /^(\s+not)(?![A-Za-z0-9_])/.exec(source.slice(end))
          : dialect === "crown" && lower === "not"
            ? /^(\s+in)(?![A-Za-z0-9_])/.exec(source.slice(end))
            : null;
      if (twoWord) {
        push(index, end + twoWord[1]!.length, "expr-keyword");
        index = end + twoWord[1]!.length;
        continue;
      }
      const nextChar = source[end];
      if (nextChar === "(") push(index, end, "expr-function");
      else if (keywords.has(lower)) push(index, end, "expr-keyword");
      else if (dialect === "crown" && tokenPaths?.has(word)) push(index, end, "expr-token");
      index = end;
      continue;
    }
    if (/[=<>!&|+\-*/%]/.test(char)) {
      const two = source.slice(index, index + 2);
      if (["===", "!==", "==", "!=", "<>", "<=", ">=", "&&", "||"].includes(two)) {
        push(index, index + 2, "expr-operator");
        index += 2;
      } else {
        push(index, index + 1, "expr-operator");
        index += 1;
      }
      continue;
    }
    if ("(),?:".includes(char) || (dialect === "crown" && "[]".includes(char))) {
      push(index, index + 1, "expr-punctuation");
      index += 1;
      continue;
    }
    index += 1;
  }
  return ranges;
}
