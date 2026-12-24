import { compileCrownFormula, compileExpression } from "@crownforms/core";
import { functionsFor, keywordsFor, operatorsFor } from "./dialects";
import type {
  CursorHelp,
  ExpressionDialect,
  FormulaFunction,
  FormulaParameter,
  FormulaToken,
  SignatureInfo,
  Suggestion,
  Trigger,
} from "./types";

export function compileForDialect(value: string, dialect: ExpressionDialect = "achieve") {
  if (dialect === "crown") {
    const crown = compileCrownFormula(value);
    return {
      ast: crown.ast as unknown,
      tokens: crown.identifiers,
      functions: crown.functions,
      error: crown.error
        ? { message: crown.error.message, position: Math.max(0, crown.error.position) }
        : undefined,
    };
  }
  const achieve = compileExpression(value);
  return {
    ast: achieve.ast as unknown,
    tokens: achieve.tokens,
    functions: achieve.functions,
    error: achieve.error
      ? { message: achieve.error.message, position: Math.max(0, achieve.error.position) }
      : undefined,
  };
}

/* ------------------------------------------------------------------------- */
/* Function signatures and parameter documentation                           */
/* ------------------------------------------------------------------------- */

const VALUE_PARAMETER_HINTS: Record<string, string> = {
  condition: "A condition that evaluates to true or false, for example status == 'open'.",
  whenTrue: "The value to return when the condition is true.",
  whenFalse: "The value to return when the condition is false.",
  a: "The first value. Use a field, text, number or another function.",
  b: "The next value, compared or combined with the first.",
  value: "The value to test or convert. Use a field, text, number or another function.",
  text: "Text, or a field that holds text.",
  number: "A number, or a field that holds a number.",
  boolean: "A value converted to true or false.",
  list: "A list of values, or a field that holds one.",
  items: "A list or repeater field.",
  item: "A single item taken from a list.",
  field: "A field name, for example 'amount' or 'landlordDetails/postcode'.",
  name: "The name of a value to read, for example a query-string parameter or script variable.",
  pattern: "A regular expression, for example '^[A-Z]{1,2}[0-9]'.",
  replacement: "The text to substitute for each match.",
  find: "The exact text to find.",
  part: "The text or value to look for.",
  prefix: "The text that should appear at the start.",
  suffix: "The text that should appear at the end.",
  separator: "The text placed between joined values. Defaults to a comma and a space.",
  format: "A date or time format, for example 'yyyy-MM-dd' or 'dd/MM/yyyy'.",
  unit: "The unit of difference: 'days', 'weeks', 'months' or 'years'.",
  start: "The 0-based start position, or the start of a range.",
  end: "The end position (exclusive), or the end of a range.",
  length: "The number of characters to return.",
  count: "How many times to repeat the text.",
  places: "The number of decimal places. Defaults to 0.",
  index: "The 1-based position of the entry to return.",
  fallback: "The value to use when the first value is empty.",
  date: "A date value, or a field that holds one.",
  time: "A time value, or a field that holds one.",
  days: "A number of calendar days. May be negative.",
  weeks: "A number of weeks. May be negative.",
  months: "A number of calendar months. May be negative.",
  years: "A number of calendar years. May be negative.",
  hours: "A number of hours. May be negative.",
  minutes: "A number of minutes. May be negative.",
  seconds: "A number of seconds. May be negative.",
  ignoreCase: "Pass true to compare without regard to upper and lower case.",
  week: "A week number or week value.",
  "...": "Add as many additional values as you need, separated by commas.",
};

const FUNCTION_PARAMETER_HINTS: Record<string, Record<string, string>> = {
  if: {
    condition: "The test. When it is true the second argument is returned, otherwise the third.",
    whenTrue: "Returned when the condition is true. The other branch is not evaluated.",
    whenFalse: "Returned when the condition is false. The other branch is not evaluated.",
  },
  coalesce: {
    a: "The first value to try.",
    b: "Used when the earlier values are empty. Add more values as needed.",
  },
  replace: {
    text: "The text to search.",
    pattern: "The regular expression to replace.",
    replacement: "The replacement text. Use $1, $2 and so on for capture groups.",
  },
  replaceAll: {
    find: "The literal text to replace (not a regular expression).",
  },
  contains: {
    text: "The text or list to search.",
    part: "The text or value to look for.",
    ignoreCase: "Pass true to ignore upper and lower case.",
  },
  substr: {
    text: "The text to take a part of.",
    start: "0-based position of the first character to return.",
    length: "How many characters to return. Omit to return the rest of the text.",
  },
  substring: {
    text: "The text to take a part of.",
    start: "0-based position of the first character to return.",
    end: "Position to stop at (exclusive). Omit to return the rest of the text.",
  },
  sumBy: { items: "The repeater or list of items.", field: "The numeric property to total across the items." },
  avgBy: { items: "The repeater or list of items.", field: "The numeric property to average across the items." },
  minBy: { items: "The repeater or list of items.", field: "The numeric property to compare across the items." },
  maxBy: { items: "The repeater or list of items.", field: "The numeric property to compare across the items." },
  countBy: { items: "The repeater or list of items.", field: "The property that must be non-empty for an item to count." },
  joinBy: {
    items: "The repeater or list of items.",
    field: "The property to join across the items.",
    separator: "Text placed between values. Defaults to a comma and a space.",
  },
  valuesBy: { items: "The repeater or list of items.", field: "The property to collect across the items." },
  dateDiff: {
    from: "The earlier date.",
    to: "The later date.",
    unit: "The unit to report: 'days' (default), 'weeks', 'months' or 'years'.",
  },
  formatDate: {
    date: "The date to format.",
    format: "The output format, for example 'dd/MM/yyyy'. Defaults to yyyy-MM-dd.",
  },
  formatDateInZone: {
    date: "The date to format.",
    timeZone: "IANA time zone such as 'Europe/London'. Defaults to the form's time zone, then UTC.",
    format: "The output format, for example 'dd/MM/yyyy HH:mm'. Defaults to yyyy-MM-dd.",
  },
  formatTimeInZone: {
    date: "The date/time to format.",
    timeZone: "IANA time zone such as 'Europe/London'. Defaults to the form's time zone, then UTC.",
    format: "The time format, for example 'HH:mm'. Defaults to HH:mm.",
  },
  timeZoneOffset: {
    date: "The date to inspect. Defaults to now.",
    timeZone: "IANA time zone such as 'Europe/London'. Defaults to the form's time zone, then UTC.",
  },
  dateFormat: {
    date: "The date to format.",
    format: "The output format, for example 'dd/MM/yyyy'. Defaults to yyyy-MM-dd.",
  },
  token: { name: "The host value to read, for example 'utm_source'." },
  variable: {
    name: "The script variable to read.",
    fallback: "Used when the variable is not set.",
  },
  display: { field: "The field whose display text (chosen label) you want." },
  label: { field: "The field whose label you want." },
  count: { value: "The list, repeater or value to count. Returns 0 for empty values." },
  length: { value: "The text, list or value to measure." },
  sum: { a: "The first number or list to total.", b: "Another number or list to add." },
  round: { number: "The number to round.", places: "Decimal places. Defaults to 0." },
  floor: { number: "The number to round down.", places: "Decimal places. Defaults to 0." },
  ceil: { number: "The number to round up.", places: "Decimal places. Defaults to 0." },
  inArray: { value: "The value to search for.", list: "The list, or comma-separated text, to search." },
};

interface SignatureShape {
  parameters: FormulaParameter[];
}

const signatureCache = new Map<string, SignatureShape>();

function lowerCaseKeys(record: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key.toLowerCase(), value]));
}

const VALUE_PARAMETER_HINTS_LOWER = lowerCaseKeys(VALUE_PARAMETER_HINTS);
const FUNCTION_PARAMETER_HINTS_LOWER: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(FUNCTION_PARAMETER_HINTS).map(([name, hints]) => [name.toLowerCase(), lowerCaseKeys(hints)]),
);

function splitSignatureParameters(signature: string): string[] {
  const open = signature.indexOf("(");
  const close = signature.lastIndexOf(")");
  if (open < 0 || close <= open) return [];
  const inner = signature.slice(open + 1, close).trim();
  if (!inner) return [];
  return inner
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function parameterDescription(functionName: string, label: string): string | undefined {
  const key = label.toLowerCase();
  return (
    FUNCTION_PARAMETER_HINTS_LOWER[functionName.toLowerCase()]?.[key] ?? VALUE_PARAMETER_HINTS_LOWER[key]
  );
}

/** Parse a function signature such as `substr(text, start, length?)` into parameters. */
export function parametersForFunction(fn: FormulaFunction): FormulaParameter[] {
  const cached = signatureCache.get(fn.signature);
  if (cached) return cached.parameters;
  const parameters = splitSignatureParameters(fn.signature).map((raw) => {
    const variadic = raw === "..." || raw.endsWith("...") || raw === "…";
    const optional = variadic || raw.endsWith("?");
    const label = variadic ? "..." : raw.replace(/\?$/, "").trim();
    return {
      label,
      optional,
      variadic,
      description: parameterDescription(fn.name, label),
    };
  });
  signatureCache.set(fn.signature, { parameters });
  return parameters;
}

export function functionByName(name: string, dialect: ExpressionDialect = "achieve"): FormulaFunction | undefined {
  const lower = name.toLowerCase();
  return functionsFor(dialect).find((fn) => fn.name.toLowerCase() === lower);
}

function buildSignature(fn: FormulaFunction, activeParameter: number): SignatureInfo {
  const parameters = parametersForFunction(fn);
  let active = parameters.length === 0 || activeParameter < 0 ? -1 : activeParameter;
  if (active >= parameters.length) active = parameters.length - 1;
  const last = parameters[parameters.length - 1];
  if (last?.variadic) active = Math.min(active, parameters.length - 1);
  return {
    name: fn.name,
    signature: fn.signature,
    description: fn.description,
    parameters,
    activeParameter: active,
    known: true,
  };
}

function unknownSignature(name: string): SignatureInfo {
  return {
    name,
    signature: `${name}(…)`,
    description: `“${name}” is not a known function in this expression language. Check the spelling or edit it manually.`,
    parameters: [],
    activeParameter: -1,
    known: false,
  };
}

/* ------------------------------------------------------------------------- */
/* Lightweight prefix scanner                                                */
/* ------------------------------------------------------------------------- */

interface CallFrame {
  name: string | null;
  openChar: "(" | "[";
  openIndex: number;
  argIndex: number;
  argStart: number;
}

interface PrefixScan {
  quote: string | null;
  fieldOpen: number;
  calls: CallFrame[];
}

function scanPrefix(text: string, cursor: number, dialect: ExpressionDialect): PrefixScan {
  const calls: CallFrame[] = [];
  let quote: string | null = null;
  let fieldOpen = -1;
  const limit = Math.max(0, Math.min(cursor, text.length));
  let index = 0;
  while (index < limit) {
    const char = text[index]!;
    if (quote) {
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (char === quote) quote = null;
      index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      index += 1;
      continue;
    }
    if (dialect === "achieve" && char === "{") {
      const close = text.indexOf("}", index + 1);
      if (close >= 0 && close < limit) {
        index = close + 1;
        continue;
      }
      fieldOpen = index;
      break;
    }
    if (char === "(" || char === "[") {
      const match = char === "(" ? /([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(text.slice(0, index)) : null;
      const candidate = match?.[1] ?? null;
      // "not (...)" and "contains (...)" are keywords, not function calls.
      const name = candidate && !keywordsFor(dialect).has(candidate.toLowerCase()) ? candidate : null;
      calls.push({
        name,
        openChar: char,
        openIndex: index,
        argIndex: 0,
        argStart: index + 1,
      });
      index += 1;
      continue;
    }
    if (char === ")" || char === "]") {
      const expected = char === ")" ? "(" : "[";
      for (let frameIndex = calls.length - 1; frameIndex >= 0; frameIndex -= 1) {
        if (calls[frameIndex]!.openChar === expected) {
          calls.length = frameIndex;
          break;
        }
      }
      index += 1;
      continue;
    }
    if (char === "," && calls.length > 0) {
      const frame = calls[calls.length - 1]!;
      frame.argIndex += 1;
      frame.argStart = index + 1;
    }
    index += 1;
  }
  return { quote, fieldOpen, calls };
}

function nearestNamedCall(calls: CallFrame[]): CallFrame | null {
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    const frame = calls[index]!;
    if (frame.name) return frame;
  }
  return null;
}

/** Find the word characters immediately before the caret. */
function wordPrefix(
  text: string,
  cursor: number,
  dialect: ExpressionDialect,
  tokens: FormulaToken[],
): { start: number; text: string } | null {
  const plain = /([A-Za-z_][A-Za-z0-9_]*)$/.exec(text.slice(0, cursor));
  if (!plain) return null;
  let word = plain[1]!;
  if (dialect === "crown" && tokens.length > 0) {
    // Crown fields can be dotted paths and designer tokens can use slashes.
    // Only treat "/" and "." as part of the identifier when they continue a
    // known token path, so division and member syntax still work.
    const extended = /([A-Za-z_][A-Za-z0-9_]*(?:[./][A-Za-z0-9_]*)*)$/.exec(text.slice(0, cursor));
    const candidate = extended?.[1];
    if (
      candidate &&
      candidate.length > word.length &&
      tokens.some((token) => token.path.toLowerCase().startsWith(candidate.toLowerCase()))
    ) {
      word = candidate;
    }
  }
  return { start: cursor - word.length, text: word };
}

/** Find the word at (or immediately before) the caret for passive help. */
function wordAt(
  text: string,
  cursor: number,
  dialect: ExpressionDialect,
): { start: number; end: number; text: string } | null {
  const isWordChar = (char: string | undefined): boolean =>
    char !== undefined && (dialect === "crown" ? /[A-Za-z0-9_./]/.test(char) : /[A-Za-z0-9_]/.test(char));
  let start = cursor;
  while (start > 0 && isWordChar(text[start - 1])) start -= 1;
  let end = cursor;
  while (end < text.length && isWordChar(text[end])) end += 1;
  if (start === end) return null;
  const word = text.slice(start, end);
  if (!/^[A-Za-z_]/.test(word)) return null;
  return { start, end, text: word };
}

function enclosingToken(text: string, cursor: number): { start: number; end: number } | null {
  // The caret is somewhere between the braces, or sits on one of them.
  let open = -1;
  for (let index = cursor - 1; index >= 0; index -= 1) {
    const char = text[index]!;
    if (char === "}") break;
    if (char === "{") {
      open = index;
      break;
    }
    if (char === "\n") return null;
  }
  if (open < 0 && text[cursor] === "{") open = cursor;
  if (open < 0) return null;
  const searchFrom = open === cursor ? open + 1 : cursor;
  const close = text.indexOf("}", searchFrom);
  if (close < 0) return null;
  return { start: open, end: close + 1 };
}

function tokenEndingAt(text: string, cursor: number): { start: number; end: number } | null {
  const index = cursor - 1;
  if (index < 0 || text[index] !== "}") return null;
  const open = text.lastIndexOf("{", index);
  if (open < 0) return null;
  if (text.slice(open, index).includes("\n")) return null;
  return { start: open, end: index + 1 };
}

/* ------------------------------------------------------------------------- */
/* Trigger detection and suggestions                                         */
/* ------------------------------------------------------------------------- */

function operandExpected(textBefore: string, dialect: ExpressionDialect): boolean {
  const trimmed = textBefore.trimEnd();
  if (!trimmed) return true;
  const last = trimmed[trimmed.length - 1]!;
  if (last === "(" || last === "," || last === "[" || last === "?" || last === ":") return true;
  if (last === "}" || last === ")" || last === "]" || last === "'" || last === '"' || last === ".") return false;
  if (/[0-9]/.test(last)) return false;
  if (/[=<>!&|+\-*/%]/.test(last)) return true;
  const word = /([A-Za-z_][A-Za-z0-9_]*)$/.exec(trimmed)?.[1]?.toLowerCase();
  if (!word) return true;
  const keywords = keywordsFor(dialect);
  if (keywords.has(word)) return !["true", "false", "null"].includes(word);
  return false;
}

export interface TriggerOptions {
  /** Open a completion list at the caret even when no word has been typed. */
  allowEmpty?: boolean;
  /** Force operand suggestions regardless of the surrounding syntax. */
  force?: boolean;
}

export function detectTrigger(
  text: string,
  cursor: number,
  dialect: ExpressionDialect = "achieve",
  tokens: FormulaToken[] = [],
  options: TriggerOptions = {},
): Trigger | null {
  const clamped = Math.max(0, Math.min(cursor, text.length));
  const scan = scanPrefix(text, clamped, dialect);
  if (scan.quote) return null;
  if (dialect === "achieve" && scan.fieldOpen >= 0) {
    const query = text.slice(scan.fieldOpen + 1, clamped);
    if (query.includes("\n")) return null;
    return { kind: "token", start: scan.fieldOpen, end: clamped, query, operandContext: true };
  }
  const word = wordPrefix(text, clamped, dialect, tokens);
  const justOpened = /[([,]\s*$/.test(text.slice(0, clamped));
  if (!word && !justOpened && !options.allowEmpty) return null;
  let start = word ? word.start : clamped;
  let query = word ? word.text : "";
  const call = nearestNamedCall(scan.calls);
  let operandContext = options.force ? true : operandExpected(text.slice(0, start), dialect);
  // Service Designer has the two-word operator "is not". Treat a prefix of "not"
  // after "is" as the operator so completion can replace both words.
  if (dialect === "achieve" && word && !options.force) {
    const isPrefix = /\bis\s+$/i.exec(text.slice(0, word.start));
    if (isPrefix && "not".startsWith(word.text.toLowerCase())) {
      start = word.start - isPrefix[0].length;
      query = `is ${word.text}`;
      operandContext = false;
    }
  }
  if (
    dialect === "crown" &&
    word &&
    /[./]/.test(word.text) &&
    tokens.some((token) => token.path.toLowerCase().startsWith(word.text.toLowerCase()))
  ) {
    operandContext = true;
  }
  return {
    kind: "word",
    start,
    end: clamped,
    query,
    operandContext,
    callName: call?.name ?? null,
    callArgument: call ? call.argIndex : null,
    manual: options.allowEmpty === true,
  };
}

function isSubsequence(query: string, value: string): boolean {
  let queryIndex = 0;
  for (let index = 0; index < value.length && queryIndex < query.length; index += 1) {
    if (value[index] === query[queryIndex]) queryIndex += 1;
  }
  return queryIndex === query.length;
}

function scoreMatch(value: string, query: string): number {
  if (!query) return 10;
  const lower = value.toLowerCase();
  if (lower === query) return 0;
  if (lower.startsWith(query)) return 1;
  const camel = value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  if (camel.startsWith(query)) return 2;
  if (lower.split(/[^a-z0-9]+/).some((part) => part.startsWith(query))) return 2;
  if (lower.includes(query)) return 3;
  if (camel.includes(query)) return 4;
  if (query.length >= 2 && isSubsequence(query, lower)) return 6;
  return -1;
}

const OPERATOR_ALIASES: Record<string, string[]> = {
  "==": ["equals", "equal"],
  "!=": ["not equal", "ne"],
  ">": ["greater", "gt"],
  ">=": ["greater or equal", "gte"],
  "<": ["less", "lt"],
  "<=": ["less or equal", "lte"],
  "is not": ["not equal", "not"],
  isnt: ["not equal"],
  gt: ["greater"],
  gte: ["greater or equal"],
  lt: ["less"],
  lte: ["less or equal"],
  contains: ["contain", "has"],
  icontains: ["contain", "has"],
  instring: ["contain", "has"],
  matches: ["match", "regex"],
  in: ["one of"],
  inarray: ["in list", "contains"],
  hasvaluelist: ["has value", "not empty"],
  hasnovaluelist: ["no value", "empty"],
  and: ["both"],
  or: ["either"],
  "+": ["add", "plus"],
  "-": ["subtract", "minus"],
  "*": ["multiply", "times"],
  "/": ["divide"],
  "%": ["modulo", "remainder"],
  mod: ["modulo", "remainder"],
};

function operatorScore(operator: { symbol: string; meaning: string }, query: string): number {
  const symbolScore = scoreMatch(operator.symbol, query);
  if (symbolScore >= 0) return symbolScore;
  if (query.length < 2) return -1;
  const aliases = OPERATOR_ALIASES[operator.symbol] ?? [];
  let best = -1;
  for (const alias of aliases) {
    const score = scoreMatch(alias, query);
    if (score >= 0 && (best < 0 || score < best)) best = score;
  }
  if (best >= 0) return best + 1;
  const meaningScore = scoreMatch(operator.meaning, query);
  return meaningScore >= 0 ? meaningScore + 2 : -1;
}

interface RankedSuggestion {
  suggestion: Suggestion;
  score: number;
  index: number;
}

const KIND_ORDER: Record<Suggestion["kind"], number> = {
  token: 0,
  operator: 0,
  function: 1,
  literal: 2,
};

function tokenSuggestion(token: FormulaToken, dialect: ExpressionDialect): Suggestion {
  const label = dialect === "crown" ? token.path : `{${token.path}}`;
  return {
    id: `token:${token.path}`,
    label,
    insert: label,
    detail: token.kind ? `${token.label} · ${token.kind}` : token.label,
    description: token.label,
    kind: "token",
  };
}

export function buildSuggestions(
  tokens: FormulaToken[],
  trigger: Trigger | null,
  dialect: ExpressionDialect = "achieve",
): Suggestion[] {
  if (!trigger) return [];
  const query = trigger.query.trim().toLowerCase();
  const results: RankedSuggestion[] = [];
  const push = (suggestion: Suggestion, score: number) => {
    if (score < 0) return;
    results.push({ suggestion, score, index: results.length });
  };

  if (trigger.kind === "token") {
    for (const token of tokens) {
      const score = Math.min(
        scoreMatch(token.path, query) >= 0 ? scoreMatch(token.path, query) : 99,
        scoreMatch(token.label, query) >= 0 ? scoreMatch(token.label, query) + 4 : 99,
      );
      if (score >= 99) continue;
      push(tokenSuggestion(token, dialect), score);
    }
    return finish(results, 20);
  }

  if (!trigger.operandContext) {
    for (const operator of operatorsFor(dialect)) {
      push(
        {
          id: `op:${operator.symbol}`,
          label: `${operator.symbol} `,
          insert: `${operator.symbol} `,
          detail: operator.meaning,
          description: operator.meaning,
          kind: "operator",
        },
        operatorScore(operator, query),
      );
    }
    if (!query || "not".startsWith(query)) {
      push(
        {
          id: "op:not",
          label: "not ",
          insert: dialect === "crown" ? "not (" : "not ",
          detail: "Negates the condition that follows.",
          description: "Negates the condition that follows, for example not (status == 'open').",
          kind: "operator",
        },
        scoreMatch("not", query),
      );
    }
    return finish(results, 16);
  }

  for (const fn of functionsFor(dialect)) {
    const parameters = parametersForFunction(fn);
    const parameterList = fn.signature.slice(fn.signature.indexOf("("));
    const zeroArguments = parameters.length === 0;
    push(
      {
        id: `fn:${fn.name}`,
        label: `${fn.name}(`,
        insert: `${fn.name}()`,
        insertCaretOffset: zeroArguments ? fn.name.length + 2 : fn.name.length + 1,
        detail: parameterList,
        signature: fn.signature,
        description: fn.description,
        parameters,
        kind: "function",
      },
      scoreMatch(fn.name, query),
    );
  }
  for (const token of tokens) {
    const pathScore = scoreMatch(token.path, query);
    const labelScore = scoreMatch(token.label, query);
    const score = pathScore >= 0 ? pathScore : labelScore >= 0 ? labelScore + 4 : -1;
    push(tokenSuggestion(token, dialect), score);
  }
  const literals = dialect === "crown" ? ["true", "false", "null", "not"] : ["true", "false", "not"];
  for (const literal of literals) {
    push(
      {
        id: `lit:${literal}`,
        label: literal === "not" ? "not " : literal,
        insert: literal === "not" ? "not " : literal,
        detail: literal === "not" ? "Boolean negation" : `Literal ${literal}`,
        description: literal === "not" ? "Negates the value that follows." : `The ${literal} value.`,
        kind: "literal",
      },
      scoreMatch(literal, query),
    );
  }
  return finish(results, 20);
}

function finish(results: RankedSuggestion[], limit: number): Suggestion[] {
  results.sort(
    (left, right) =>
      left.score - right.score ||
      KIND_ORDER[left.suggestion.kind] - KIND_ORDER[right.suggestion.kind] ||
      left.suggestion.label.length - right.suggestion.label.length ||
      left.index - right.index,
  );
  return results.slice(0, limit).map((entry) => entry.suggestion);
}

/* ------------------------------------------------------------------------- */
/* Signature help and caret help                                             */
/* ------------------------------------------------------------------------- */

function closedCallBefore(text: string, cursor: number, dialect: ExpressionDialect): CallFrame | null {
  let index = cursor - 1;
  while (index >= 0 && /\s/.test(text[index]!)) index -= 1;
  if (index < 0 || text[index] !== ")") return null;
  let depth = 0;
  for (let scan = index; scan >= 0; scan -= 1) {
    const char = text[scan]!;
    if (char === ")") depth += 1;
    else if (char === "(") {
      depth -= 1;
      if (depth === 0) {
        const match = /([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(text.slice(0, scan));
        const name = match?.[1] ?? null;
        if (!name || keywordsFor(dialect).has(name.toLowerCase())) return null;
        return { name, openChar: "(", openIndex: scan, argIndex: -1, argStart: scan + 1 };
      }
    }
  }
  return null;
}

/** Signature of the function whose argument list contains the caret. */
export function signatureHelpAt(
  text: string,
  cursor: number,
  dialect: ExpressionDialect = "achieve",
): SignatureInfo | null {
  const clamped = Math.max(0, Math.min(cursor, text.length));
  const scan = scanPrefix(text, clamped, dialect);
  const frame = nearestNamedCall(scan.calls) ?? closedCallBefore(text, clamped, dialect);
  if (!frame?.name) return null;
  const fn = functionByName(frame.name, dialect);
  if (!fn) return unknownSignature(frame.name);
  return buildSignature(fn, frame.argIndex);
}

function levenshtein(left: string, right: string): number {
  const rows = left.length + 1;
  const columns = right.length + 1;
  let previous = Array.from({ length: columns }, (_, index) => index);
  for (let row = 1; row < rows; row += 1) {
    const current = new Array<number>(columns);
    current[0] = row;
    for (let column = 1; column < columns; column += 1) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1;
      current[column] = Math.min(
        (previous[column] ?? 0) + 1,
        (current[column - 1] ?? 0) + 1,
        (previous[column - 1] ?? 0) + cost,
      );
    }
    previous = current;
  }
  return previous[columns - 1] ?? 0;
}

function closestFunction(name: string, dialect: ExpressionDialect): FormulaFunction | undefined {
  if (name.length < 3) return undefined;
  let best: FormulaFunction | undefined;
  let bestDistance = 3;
  for (const fn of functionsFor(dialect)) {
    const distance = levenshtein(name, fn.name.toLowerCase());
    if (distance < bestDistance) {
      best = fn;
      bestDistance = distance;
    }
  }
  return best;
}

function fieldHelp(token: FormulaToken, path: string, dialect: ExpressionDialect): CursorHelp {
  const kindText = token.kind === "query" ? "Query parameter" : token.kind === "builtin" ? "Built-in value" : "Form field";
  return {
    kind: "field",
    title: dialect === "crown" ? path : `{${path}}`,
    detail: token.label,
    description: `${kindText} — ${token.label}.`,
    path: token.path,
  };
}

/**
 * Passive help for whatever sits under the insertion point. Called whenever the
 * caret moves so the editor can explain a field, function, operator or the
 * active function argument without opening a completion list.
 */
export function cursorHelpAt(
  text: string,
  cursor: number,
  dialect: ExpressionDialect = "achieve",
  tokens: FormulaToken[] = [],
): CursorHelp | null {
  const clamped = Math.max(0, Math.min(cursor, text.length));
  const scan = scanPrefix(text, clamped, dialect);

  if (dialect === "achieve") {
    // A completed token wins over the "still typing" path: the caret may sit
    // inside an existing {field} when the user moves the insertion point.
    const range = enclosingToken(text, clamped) ?? tokenEndingAt(text, clamped);
    if (range) {
      const path = text.slice(range.start + 1, range.end - 1).trim();
      if (path) {
        const token = tokens.find((entry) => entry.path.toLowerCase() === path.toLowerCase());
        return fieldHelp(token ?? { path, label: path, kind: "field" }, path, dialect);
      }
    }
    if (scan.fieldOpen >= 0) {
      const query = text.slice(scan.fieldOpen + 1, clamped).trim();
      return {
        kind: "field",
        title: query ? `{${query}}` : "Field reference",
        detail: "Form field",
        description: query
          ? `Completing field path “${query}”. Matching fields appear in the completion list.`
          : "Type a field name. Matching fields appear in the completion list.",
      };
    }
  }

  const call = nearestNamedCall(scan.calls);
  if (call?.name) {
    const fn = functionByName(call.name, dialect);
    if (fn) {
      const signature = buildSignature(fn, call.argIndex);
      return {
        kind: "function",
        title: fn.name,
        detail: fn.signature,
        description: fn.description,
        signature,
      };
    }
    const suggestion = closestFunction(call.name.toLowerCase(), dialect);
    return {
      kind: "function",
      title: call.name,
      detail: suggestion?.signature,
      description: suggestion
        ? `“${call.name}” is not a known function. Did you mean ${suggestion.name}(${parametersForFunction(suggestion).map((parameter) => parameter.label).join(", ")})?`
        : `“${call.name}” is not a known function in this expression language.`,
    };
  }

  // The caret may sit just after a completed call, for example when the user
  // moves the insertion point to re-read a formula.
  const finishedCall = closedCallBefore(text, clamped, dialect);
  if (finishedCall?.name) {
    const fn = functionByName(finishedCall.name, dialect);
    if (fn) {
      return {
        kind: "function",
        title: fn.name,
        detail: fn.signature,
        description: fn.description,
        signature: buildSignature(fn, -1),
      };
    }
  }

  if (scan.quote) {
    return {
      kind: "literal",
      title: "Text value",
      description: "Text values are written in quotes. Close the quote to finish the value.",
    };
  }

  const word = wordAt(text, clamped, dialect);
  if (word) {
    const lower = word.text.toLowerCase();
    if (dialect === "achieve" && lower === "not" && /\bis\s+$/i.test(text.slice(0, word.start))) {
      return { kind: "operator", title: "is not", description: "Text values are different. Alias of isnt." };
    }
    const followedByCall = /^\s*\(/.test(text.slice(word.end));
    const fn = functionByName(lower, dialect);
    // "not" without brackets is the negation operator, not the function form.
    if (fn && (lower !== "not" || followedByCall)) {
      const signature = buildSignature(fn, -1);
      return {
        kind: "function",
        title: fn.name,
        detail: fn.signature,
        description: fn.description,
        signature,
      };
    }
    const operator = operatorsFor(dialect).find((entry) => entry.symbol.toLowerCase() === lower);
    if (operator) {
      return { kind: "operator", title: operator.symbol, description: `${operator.meaning} ${operator.kind === "logic" ? "Logical operator." : operator.kind === "comparison" ? "Comparison operator." : "Arithmetic operator."}` };
    }
    if (lower === "true" || lower === "false" || lower === "null") {
      return { kind: "literal", title: word.text, description: `The ${lower} literal value.` };
    }
    if (dialect === "crown") {
      const token = tokens.find((entry) => entry.path.toLowerCase() === lower);
      if (token) return fieldHelp(token, token.path, dialect);
    }
    // Only guess at a function name when the word is being used as a call;
    // otherwise a plain value like "amount" is a poor match for "count".
    if (/^\s*\(/.test(text.slice(word.end))) {
      const suggestion = closestFunction(lower, dialect);
      if (suggestion) {
        return {
          kind: "function",
          title: word.text,
          detail: suggestion.signature,
          description: `“${word.text}” is not a known function. Did you mean ${suggestion.name}?`,
        };
      }
    }
    return null;
  }

  const operators = operatorsFor(dialect);
  const twoBefore = text.slice(Math.max(0, clamped - 2), clamped);
  const twoAfter = text.slice(clamped, clamped + 2);
  const oneBefore = text[clamped - 1] ?? "";
  const oneAfter = text[clamped] ?? "";
  for (const symbol of [twoBefore, twoAfter, oneBefore, oneAfter]) {
    if (!symbol) continue;
    const operator = operators.find((entry) => entry.symbol === symbol);
    if (operator) return { kind: "operator", title: operator.symbol, description: operator.meaning };
  }
  return null;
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
