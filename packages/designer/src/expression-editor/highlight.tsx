import type { ReactNode } from "react";
import { keywordsFor } from "./dialects";
import type { ExpressionDialect } from "./types";

export function highlightExpression(
  source: string,
  dialect: ExpressionDialect = "achieve",
  tokenPaths?: Set<string>,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let index = 0;
  let key = 0;
  const keywords = keywordsFor(dialect);
  const push = (className: string | null, text: string) => {
    if (!text) return;
    if (className) nodes.push(<span key={key++} className={className}>{text}</span>);
    else nodes.push(<span key={key++}>{text}</span>);
  };
  while (index < source.length) {
    const char = source[index]!;
    if (char === "{" && dialect === "achieve") {
      const close = source.indexOf("}", index + 1);
      const end = close >= 0 ? close + 1 : source.length;
      push("expr-token", source.slice(index, end));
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
      push("expr-string", source.slice(index, Math.min(end, source.length)));
      index = Math.min(end, source.length);
      continue;
    }
    if (/[0-9]/.test(char)) {
      let end = index + 1;
      while (end < source.length && /[0-9.]/.test(source[end]!)) end += 1;
      push("expr-number", source.slice(index, end));
      index = end;
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      let end = index + 1;
      while (end < source.length && /[A-Za-z0-9_]/.test(source[end]!)) end += 1;
      const word = source.slice(index, end);
      const nextChar = source[end];
      if (nextChar === "(") push("expr-function", word);
      else if (keywords.has(word.toLowerCase())) push("expr-keyword", word);
      else if (dialect === "crown" && tokenPaths?.has(word)) push("expr-token", word);
      else push(null, word);
      index = end;
      continue;
    }
    if (/[=<>!&|+\-*/%]/.test(char)) {
      const two = source.slice(index, index + 2);
      if (["===", "!==", "==", "!=", "<>", "<=", ">=", "&&", "||"].includes(two)) {
        push("expr-operator", two);
        index += 2;
      } else if (two === "==" || two === "!=") {
        push("expr-operator", two);
        index += 2;
      } else {
        push("expr-operator", char);
        index += 1;
      }
      continue;
    }
    if ("(),?:".includes(char) || (dialect === "crown" && "[]".includes(char))) {
      push("expr-punctuation", char);
      index += 1;
      continue;
    }
    push(null, char);
    index += 1;
  }
  // A trailing space keeps the last empty line measurable in the mirror layer.
  nodes.push(<span key={`end-${key}`}>{" "}</span>);
  return nodes;
}
