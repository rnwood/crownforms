import { compileCrownFormula, compileExpression } from "@crownforms/core";
import { comparisonWordsFor, functionsFor, keywordsFor, operatorsFor, wordsBeforeOperandFor } from "./dialects";
import type { ExpressionDialect, FormulaToken, Suggestion, Trigger } from "./types";

export function compileForDialect(value: string, dialect: ExpressionDialect = "achieve") {
  if (dialect === "crown") {
    const crown = compileCrownFormula(value);
    return {
      ast: crown.ast as unknown,
      tokens: crown.identifiers,
      functions: crown.functions,
      error: crown.error ? { message: crown.error.message } : undefined,
    };
  }
  const achieve = compileExpression(value);
  return {
    ast: achieve.ast as unknown,
    tokens: achieve.tokens,
    functions: achieve.functions,
    error: achieve.error ? { message: achieve.error.message } : undefined,
  };
}

export function detectTrigger(text: string, cursor: number, dialect: ExpressionDialect = "achieve"): Trigger | null {
  const before = text.slice(0, Math.max(0, Math.min(cursor, text.length)));
  if (dialect === "achieve") {
    const open = before.lastIndexOf("{");
    const close = before.lastIndexOf("}");
    if (open > close) {
      const query = before.slice(open + 1);
      if (!query.includes("\n") && !query.includes("}")) {
        return { kind: "token", start: open, end: cursor, query, operandContext: true };
      }
    }
  }
  const wordMatch = /([A-Za-z_][A-Za-z0-9_]*)$/.exec(before);
  if (!wordMatch) return null;
  const word = wordMatch[1]!;
  const start = cursor - word.length;
  const prefix = before.slice(0, start).trimEnd();
  const keywords = keywordsFor(dialect);
  const comparisons = comparisonWordsFor(dialect);
  const beforeOperand = wordsBeforeOperandFor(dialect);
  let operandContext = true;
  if (
    prefix.endsWith("}") ||
    prefix.endsWith("'") ||
    prefix.endsWith('"') ||
    prefix.endsWith(")") ||
    prefix.endsWith("]") ||
    /\d$/.test(prefix)
  ) {
    operandContext = false;
  } else if (prefix.endsWith("(") || prefix.endsWith(",") || prefix.endsWith("?") || prefix.endsWith("[")) {
    operandContext = true;
  } else {
    const lastWord = /([A-Za-z_][A-Za-z0-9_]*)$/.exec(prefix)?.[1]?.toLowerCase();
    if (lastWord && comparisons.has(lastWord)) operandContext = true;
    else if (lastWord && beforeOperand.has(lastWord)) operandContext = true;
    else if (lastWord && (keywords.has(lastWord) || functionsFor(dialect).some((fn) => fn.name.toLowerCase() === lastWord))) {
      operandContext = true;
    } else if (dialect === "crown" && lastWord) {
      // A completed field name or value: suggest operators next.
      operandContext = false;
    }
  }
  if (dialect !== "crown") {
    const lastWordBefore = /([A-Za-z_][A-Za-z0-9_]*)$/.exec(prefix)?.[1]?.toLowerCase();
    if (lastWordBefore && (comparisons.has(lastWordBefore) || ["and", "or", "not"].includes(lastWordBefore))) {
      operandContext = true;
    }
  }
  return { kind: "word", start, end: cursor, query: word, operandContext };
}

export function buildSuggestions(
  tokens: FormulaToken[],
  trigger: Trigger | null,
  dialect: ExpressionDialect = "achieve",
): Suggestion[] {
  if (!trigger) return [];
  const query = trigger.query.trim().toLowerCase();
  const results: Suggestion[] = [];
  const functions = functionsFor(dialect);
  const operators = operatorsFor(dialect);
  const tokenLabel = (path: string) => (dialect === "crown" ? path : `{${path}}`);
  const rankToken = (token: FormulaToken): number => {
    if (!query) return 0;
    const path = token.path.toLowerCase();
    const label = token.label.toLowerCase();
    if (path === query) return 0;
    if (path.startsWith(query)) return 1;
    if (path.includes(query)) return 2;
    if (label.startsWith(query)) return 3;
    if (label.includes(query)) return 4;
    return 99;
  };
  const matchingTokens = () =>
    tokens
      .map((token, index) => ({ token, index, rank: rankToken(token) }))
      .filter((entry) => entry.rank < 99)
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .map((entry) => entry.token);
  const addTokenSuggestions = () => {
    for (const token of matchingTokens()) {
      results.push({
        id: `token:${token.path}`,
        label: tokenLabel(token.path),
        insert: tokenLabel(token.path),
        detail: token.label,
        kind: "token",
      });
    }
  };
  if (trigger.kind === "token") {
    addTokenSuggestions();
    return results.slice(0, 14);
  }
  if (!trigger.operandContext) {
    for (const operator of operators) {
      if (query && !operator.symbol.toLowerCase().startsWith(query)) continue;
      results.push({
        id: `op:${operator.symbol}`,
        label: `${operator.symbol} `,
        insert: `${operator.symbol} `,
        detail: operator.meaning,
        kind: "operator",
      });
    }
    if (!query) {
      results.push({
        id: "op:not",
        label: "not ",
        insert: dialect === "crown" ? "not (" : "not ",
        detail: "Negates the condition that follows.",
        kind: "operator",
      });
    }
    return results.slice(0, 12);
  }
  // Operand context: functions, tokens and literal keywords.
  for (const fn of functions) {
    if (query && !fn.name.toLowerCase().startsWith(query)) continue;
    results.push({
      id: `fn:${fn.name}`,
      label: `${fn.name}(`,
      insert: `${fn.name}(`,
      detail: `${fn.signature} - ${fn.description}`,
      kind: "function",
    });
  }
  for (const token of matchingTokens()) {
    results.push({
      id: `token:${token.path}`,
      label: tokenLabel(token.path),
      insert: tokenLabel(token.path),
      detail: token.label,
      kind: "token",
    });
  }
  const literals = dialect === "crown" ? ["true", "false", "null", "not"] : ["true", "false", "not"];
  for (const literal of literals) {
    if (query && !literal.startsWith(query)) continue;
    results.push({
      id: `lit:${literal}`,
      label: literal === "not" ? "not " : literal,
      insert: literal === "not" ? "not " : literal,
      detail: literal === "not" ? "Boolean negation" : `Literal ${literal}`,
      kind: "literal",
    });
  }
  return results.slice(0, 14);
}

export function formatEvaluation(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "string") return `"${value}"`;
  if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
