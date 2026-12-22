import { parseExpression, tokenizeExpression, type ExpressionNode } from "../../achieve/expressions";
import type { ConversionIssue } from "../model/types";
import { toFieldIdentifier } from "../model/types";
import { formatCrownFormula, type CrownFormulaNode } from "./formula";

/**
 * Translate a parsed AchieveForms expression AST into a Crown Expression AST.
 *
 * AchieveForms semantics are preserved where they differ from Crown Expression:
 * - and/or share one precedence level in AchieveForms, so explicit AST groups
 *   become parentheses in the generated converted formula;
 * - equality (`is`, `=`, `==`) is stringified, so it becomes `text(a) == text(b)`;
 * - `+` falls back to string concatenation, so it becomes `add(a, b)`;
 * - membership, containment, regex and postfix empty-value operators map to
 *   Crown Expression operators/builtins with the same meaning.
 */
export interface AchieveTranslationOptions {
  /** Raw field/token names that take precedence over built-in date/time tokens. */
  fieldTokens?: Iterable<string>;
  /** Known nested subform token paths (`Parent:child` / `Parent/child`). */
  knownTokenPaths?: Iterable<string>;
}

function hasKnownTokenPath(options: AchieveTranslationOptions | undefined, path: string): boolean {
  if (!options?.knownTokenPaths) return false;
  if (options.knownTokenPaths instanceof Set) return options.knownTokenPaths.has(path);
  for (const candidate of options.knownTokenPaths) if (candidate === path) return true;
  return false;
}

function fieldTokenSet(options?: AchieveTranslationOptions): Set<string> {
  const set = new Set<string>();
  for (const token of options?.fieldTokens ?? []) {
    if (typeof token === "string" && token.trim() !== "") set.add(token.trim().toLowerCase());
  }
  return set;
}

function dateTokenNode(name: string): CrownFormulaNode | undefined {
  switch (name.trim().toLowerCase()) {
    case "today":
    case "current_date":
      return call("today", []);
    case "now":
    case "current_datetime":
      return call("now", []);
    case "current_time":
      return call("timeFormat", [call("now", []), literal("HH:mm:ss")]);
    case "current_day":
      return call("dayName", [call("today", [])]);
    default:
      return undefined;
  }
}

function fieldTokenNode(name: string, options: AchieveTranslationOptions | undefined): CrownFormulaNode {
  const lower = name.trim().toLowerCase();
  if (!fieldTokenSet(options).has(lower)) {
    const dateNode = dateTokenNode(lower);
    if (dateNode) return dateNode;
  }
  return { type: "identifier", path: [toFieldIdentifier(name)] };
}

export function achieveNodeToCrown(node: ExpressionNode, options?: AchieveTranslationOptions): CrownFormulaNode {
  const convert = (child: ExpressionNode): CrownFormulaNode => achieveNodeToCrown(child, options);
  switch (node.type) {
    case "literal":
      return { type: "literal", value: node.value };
    case "token":
      return achieveTokenToCrown(node.path, options);
    case "identifier":
      return { type: "identifier", path: [toFieldIdentifier(node.name)] };
    case "unary": {
      const argument = convert(node.argument);
      if (node.operator === "!") return { type: "unary", operator: "not", argument };
      if (node.operator === "-" || node.operator === "+") return { type: "unary", operator: node.operator, argument };
      throw new Error(`Unsupported Service Designer unary operator "${node.operator}"`);
    }
    case "logical":
      return {
        type: "logical",
        operator: node.operator === "&&" ? "and" : "or",
        left: convert(node.left),
        right: convert(node.right),
      };
    case "conditional":
      return {
        type: "conditional",
        test: convert(node.test),
        consequent: convert(node.consequent),
        alternate: convert(node.alternate),
      };
    case "call": {
      const lower = node.callee.toLowerCase();
      const formatArg = node.arguments[1];
      if ((lower === "dateformat" || lower === "timeformat") && formatArg?.type === "identifier") {
        const formatToken = formatArg.name;
        if (/^[A-Za-z]{1,4}$/.test(formatToken)) {
          const args = node.arguments.map((arg, index) =>
            index === 1 ? literal(formatToken) : convert(arg),
          );
          return achieveCallToCrown(node.callee, args);
        }
      }
      const kindArg = node.arguments[2];
      if (
        lower === "format" &&
        formatArg?.type === "identifier" &&
        kindArg?.type === "literal" &&
        typeof kindArg.value === "string" &&
        ["date", "time", "datetime"].includes(kindArg.value.toLowerCase()) &&
        /^[A-Za-z]{1,4}$/.test(formatArg.name)
      ) {
        const args = node.arguments.map((arg, index) =>
          index === 1 ? literal(formatArg.name) : convert(arg),
        );
        return achieveCallToCrown(node.callee, args);
      }
      return achieveCallToCrown(node.callee, node.arguments.map((arg) => convert(arg)));
    }
    case "binary": {
      const left = convert(node.left);
      const right = convert(node.right);
      switch (node.operator) {
        case "===":
          if (isEmptyStringLiteral(right)) return call("empty", [left]);
          if (isEmptyStringLiteral(left)) return call("empty", [right]);
          return binary("==", text(left), text(right));
        case "!==":
          if (isEmptyStringLiteral(right)) return call("notEmpty", [left]);
          if (isEmptyStringLiteral(left)) return call("notEmpty", [right]);
          return binary("!=", text(left), text(right));
        case "contains":
          return call("contains", [left, right]);
        case "notcontains":
          return not(call("contains", [left, right]));
        case "icontains":
          return call("contains", [left, right, literal(true)]);
        case "noticontains":
          return not(call("contains", [left, right, literal(true)]));
        case "matches":
          return call("if", [
            binary("==", left, literal(null)),
            literal(false),
            binary("matches", left, right),
          ]);
        case "notmatches":
          return not(
            call("if", [binary("==", left, literal(null)), literal(false), binary("matches", left, right)]),
          );
        case ">":
        case ">=":
        case "<":
        case "<=":
          return binary(node.operator, left, right);
        case "+":
          return call("add", [left, right]);
        case "-":
          return binary("-", left, right);
        case "*":
          return binary("*", left, right);
        case "/":
          return call("if", [
            binary("==", call("number", [right]), literal(0)),
            literal(0),
            binary("/", left, right),
          ]);
        case "%":
          return call("if", [
            binary("==", call("number", [right]), literal(0)),
            literal(0),
            binary("%", left, right),
          ]);
        case "in":
          return binary("in", text(left), text(right));
        case "notin":
          return binary("not in", text(left), text(right));
        case "instring":
          return call("contains", [right, left, literal(true)]);
        case "inarray":
          return binary("in", text(left), text(right));
        case "hasvaluelist":
          return call("notEmpty", [left]);
        case "hasnovaluelist":
          return call("empty", [left]);
        default:
          throw new Error(`Unsupported Service Designer operator "${node.operator}"`);
      }
    }
    default:
      throw new Error("Unsupported Service Designer expression node");
  }
}

function isEmptyStringLiteral(node: CrownFormulaNode): boolean {
  return node.type === "literal" && node.value === "";
}

function literal(value: string | number | boolean | null): CrownFormulaNode {
  return { type: "literal", value };
}

function text(node: CrownFormulaNode): CrownFormulaNode {
  return call("text", [node]);
}

function binary(
  operator: Extract<CrownFormulaNode, { type: "binary" }>["operator"],
  left: CrownFormulaNode,
  right: CrownFormulaNode,
): CrownFormulaNode {
  return { type: "binary", operator, left, right };
}

function not(argument: CrownFormulaNode): CrownFormulaNode {
  return { type: "unary", operator: "not", argument };
}

function call(callee: string, args: CrownFormulaNode[]): CrownFormulaNode {
  return { type: "call", callee, arguments: args };
}

const FUNCTION_ALIASES: Record<string, string> = {
  if: "if",
  count: "count",
  length: "length",
  trim: "trim",
  lowerstr: "lower",
  tolowercase: "lower",
  upperstr: "upper",
  touppercase: "upper",
  ucfirst: "ucfirst",
  startswith: "startsWith",
  endswith: "endsWith",
  concat: "concat",
  sum: "sum",
  total: "sum",
  round: "round",
  floor: "floor",
  ceil: "ceil",
  abs: "abs",
  min: "min",
  max: "max",
  substr: "substr",
  substring: "substring",
  replaceall: "replaceAll",
  replace: "replace",
  dayname: "dayName",
  monthname: "monthName",
  getday: "getDay",
  getweek: "getWeek",
  getmonth: "getMonth",
  getyear: "getYear",
  dayofweek: "dayofweek",
  dayofyear: "dayofyear",
  weekofyear: "weekofyear",
  dow: "dow",
  isleapyear: "isLeapYear",
  tocamelcase: "toCamelCase",
  fromcamelcase: "fromCamelCase",
  tounderscore: "toUnderScore",
  fromunderscore: "fromUnderScore",
  pad: "pad",
  entry: "entry",
  format: "format",
  n: "n",
  decimal: "decimal",
  roundusingexponent: "roundUsingExponent",
  instr: "instr",
  instring: "inString",
  inarray: "inArray",
  split: "split",
  array: "array",
  dateformat: "formatDate",
  timeformat: "timeFormat",
  datediff: "dateDiff",
  timediff: "timediff",
  contains: "contains",
  add: "add",
  join: "join",
  filterby: "filterBy",
  where: "where",
  mapby: "mapBy",
  pluck: "pluck",
  sumwhere: "sumWhere",
  countwhere: "countWhere",
  avgwhere: "avgWhere",
  minwhere: "minWhere",
  maxwhere: "maxWhere",
  sortby: "sortBy",
  sort: "sort",
  distinctby: "distinctBy",
  unique: "unique",
  distinct: "distinct",
  firstwhere: "firstWhere",
  someby: "someBy",
  everyby: "everyBy",
  noneby: "noneBy",
  groupby: "groupBy",
  slice: "slice",
  first: "first",
  last: "last",
  reverse: "reverse",
  flatten: "flatten",
  compact: "compact",
  removeempty: "removeEmpty",
  append: "append",
  prepend: "prepend",
  merge: "merge",
  range: "range",
  indexofvalue: "indexOfValue",
  lastindexofvalue: "lastIndexOfValue",
};

function achieveTokenToCrown(rawPath: string, options?: AchieveTranslationOptions): CrownFormulaNode {
  const path = rawPath.trim();
  if (path.startsWith("#")) return call("token", [literal(path)]);
  const colon = path.indexOf(":");
  if (colon > 0) {
    const prefix = path.slice(0, colon).trim();
    const suffix = path.slice(colon + 1).trim();
    const lowerSuffix = suffix.toLowerCase();
    const lowerPrefix = prefix.toLowerCase();
    if (lowerPrefix === "querystring" || lowerPrefix === "token") {
      return call("token", [literal(suffix)]);
    }
    if (lowerSuffix === "display" || lowerSuffix === "label") {
      return call(lowerSuffix, [fieldTokenNode(prefix, options)]);
    }
    if (lowerSuffix === "value" || lowerSuffix === "select" || lowerSuffix === "text") {
      return fieldTokenNode(prefix, options);
    }
    if (hasKnownTokenPath(options, path)) {
      return { type: "identifier", path: [toFieldIdentifier(path)] };
    }
    return call("token", [literal(path)]);
  }
  return fieldTokenNode(path, options);
}

function dateUnitName(node: CrownFormulaNode | undefined): string | null {
  if (!node) return null;
  if (node.type === "literal" && typeof node.value === "string") return node.value.trim().toLowerCase();
  if (node.type === "identifier" && node.path.length === 1 && node.path[0]) return node.path[0].trim().toLowerCase();
  return null;
}

function achieveCallToCrown(callee: string, args: CrownFormulaNode[]): CrownFormulaNode {
  const lower = callee.toLowerCase();
  if (lower === "and") {
    return args.length === 0 ? literal(true) : args.slice(1).reduce((left, right) => logical("and", left, right), args[0]!);
  }
  if (lower === "or" || lower === "any") {
    return args.length === 0 ? literal(false) : args.slice(1).reduce((left, right) => logical("or", left, right), args[0]!);
  }
  if (lower === "add") return call("add", args);
  if (lower === "not") {
    if (args.length === 1) return not(args[0]!);
    if (args.length === 2) return call("if", [args[0]!, literal(""), args[1]!]);
    if (args.length >= 3) return call("if", [args[0]!, args[2]!, args[1]!]);
  }
  // AchieveForms: datediff(unit, a, b) returns a - b. Crown dateDiff(from, to, unit) returns to - from.
  if (lower === "datediff" && args.length >= 3) {
    const raw = dateUnitName(args[0]);
    const mapped = raw ? DATE_UNIT_ALIASES[raw] : undefined;
    if (mapped) return call("dateDiff", [args[2]!, args[1]!, literal(mapped)]);
    // Legacy Crown order: datediff(from, to, unit) -> dateDiff(from, to, unit).
    return call("dateDiff", args);
  }
  if (lower === "timediff") {
    if (args.length >= 3) {
      const raw = dateUnitName(args[0]);
      const mapped = raw ? TIME_UNIT_ALIASES[raw] ?? DATE_UNIT_ALIASES[raw] : undefined;
      if (mapped) return call("dateDiff", [args[2]!, args[1]!, literal(mapped)]);
    }
    // Legacy Crown order: timediff(from, to, unit) -> dateDiff(from, to, unit).
    return call("dateDiff", args.length >= 3 ? args : [...args, literal("days")]);
  }
  // AchieveForms defaults dateFormat to dd/MM/yyyy and timeFormat to HH:mm:ss.
  if (lower === "dateformat" && args.length === 1) {
    return call("formatDate", [args[0]!, literal("dd/MM/yyyy")]);
  }
  if (lower === "timeformat" && args.length === 1) {
    return call("timeFormat", [args[0]!, literal("HH:mm:ss")]);
  }
  const mapped = FUNCTION_ALIASES[lower] ?? callee;
  return call(mapped, args);
}

const DATE_UNIT_ALIASES: Record<string, string> = {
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
  h: "hours",
  hr: "hours",
  hour: "hours",
  hours: "hours",
  fh: "hours",
  fullhour: "hours",
  fullhours: "hours",
  min: "minutes",
  minute: "minutes",
  minutes: "minutes",
  fmin: "minutes",
  fullminute: "minutes",
  fullminutes: "minutes",
  s: "seconds",
  sec: "seconds",
  second: "seconds",
  seconds: "seconds",
  ms: "milliseconds",
  mis: "milliseconds",
  millisecond: "milliseconds",
  milliseconds: "milliseconds",
  m: "months",
  mo: "months",
  mon: "months",
  month: "months",
  months: "months",
  fm: "fullMonths",
  fullmonth: "fullMonths",
  fullmonths: "fullMonths",
  "full-month": "fullMonths",
  "full-months": "fullMonths",
  y: "years",
  yr: "years",
  year: "years",
  years: "years",
  fy: "fullYears",
  fullyear: "fullYears",
  fullyears: "fullYears",
  "full-year": "fullYears",
  "full-years": "fullYears",
};

const TIME_UNIT_ALIASES: Record<string, string> = {
  fh: "hours",
  fm: "minutes",
  fs: "seconds",
  h: "hours",
  hr: "hours",
  hour: "hours",
  hours: "hours",
  min: "minutes",
  minute: "minutes",
  minutes: "minutes",
  s: "seconds",
  sec: "seconds",
  second: "seconds",
  seconds: "seconds",
};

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

const POSTFIX_DATE_UNIT_RE = /\b(?:milliseconds?|seconds?|minutes?|hours?|days?|weeks?|months?|years?|workdays?|workweeks?|fullmonths?|fullyears?|secs?|mins?|hrs?|dys|wks|mons|yrs|wdys|wwks|mss|ms|sec|min|hr|dy|wk|mon|yr|wdy|wwk|d|h|s|w|m|y)\b/i;

const ACHIEVE_OPERATOR_WORDS = new Set([
  "and",
  "or",
  "not",
  "is",
  "isnt",
  "contains",
  "notcontains",
  "icontains",
  "noticontains",
  "match",
  "matches",
  "notmatch",
  "notmatches",
  "in",
  "notin",
  "instring",
  "inarray",
  "hasvaluelist",
  "hasnovaluelist",
  "gt",
  "gte",
  "lt",
  "lte",
  "mod",
]);

type ExpressionToken = ReturnType<typeof tokenizeExpression>[number];

function isOperandEndToken(token: ExpressionToken | undefined): boolean {
  if (!token) return false;
  if (token.type === "number" || token.type === "string" || token.type === "token") return true;
  if (token.type === "identifier") return !ACHIEVE_OPERATOR_WORDS.has(token.value.toLowerCase());
  return token.type === "punctuation" && token.value === ")";
}

function consumePrimaryEndingAt(tokens: ExpressionToken[], index: number): number | null {
  const token = tokens[index];
  if (!token) return null;
  if (token.type === "number" || token.type === "string" || token.type === "token") return index;
  if (token.type === "identifier") {
    return ACHIEVE_OPERATOR_WORDS.has(token.value.toLowerCase()) ? null : index;
  }
  if (token.type === "punctuation" && token.value === ")") {
    let depth = 1;
    let cursor = index - 1;
    while (cursor >= 0 && depth > 0) {
      if (tokens[cursor]?.value === ")") depth += 1;
      else if (tokens[cursor]?.value === "(") depth -= 1;
      cursor -= 1;
    }
    if (depth !== 0) return null;
    const openIndex = cursor + 1;
    const callee = tokens[openIndex - 1];
    if (
      openIndex > 0 &&
      callee &&
      callee.type === "identifier" &&
      !ACHIEVE_OPERATOR_WORDS.has(callee.value.toLowerCase())
    ) {
      return openIndex - 1;
    }
    return openIndex;
  }
  return null;
}

function findLeftOperandStart(tokens: ExpressionToken[], operatorIndex: number): number {
  let start = consumePrimaryEndingAt(tokens, operatorIndex - 1);
  if (start === null) return -1;
  for (;;) {
    const previous = tokens[start - 1];
    if (previous && previous.type === "operator" && ["*", "/", "%"].includes(previous.value)) {
      const before = consumePrimaryEndingAt(tokens, start - 2);
      if (before === null) break;
      start = before;
      continue;
    }
    break;
  }
  while (start > 0) {
    const previous = tokens[start - 1];
    if (
      previous &&
      previous.type === "operator" &&
      (previous.value === "+" || previous.value === "-") &&
      !isOperandEndToken(tokens[start - 2])
    ) {
      start -= 1;
      continue;
    }
    break;
  }
  return start;
}

interface DateUnitRewrite {
  start: number;
  end: number;
  replacement: string;
}

function findNextDateUnitRewrite(source: string, tokens: ExpressionToken[]): DateUnitRewrite | null {
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.type !== "identifier") continue;
    const helper = POSTFIX_DATE_UNITS[token.value.toLowerCase()];
    if (!helper) continue;
    const next = tokens[index + 1];
    if (next && next.type === "punctuation" && next.value === "(") continue;
    let depth = 0;
    let operatorIndex = -1;
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      const current = tokens[cursor]!;
      if (current.type === "eof") continue;
      if (current.type === "punctuation" && current.value === ")") {
        depth += 1;
        continue;
      }
      if (current.type === "punctuation" && current.value === "(") {
        if (depth > 0) {
          depth -= 1;
          continue;
        }
        break;
      }
      if (depth > 0) continue;
      if (current.type === "operator" && (current.value === "+" || current.value === "-")) {
        if (isOperandEndToken(tokens[cursor - 1])) {
          operatorIndex = cursor;
          break;
        }
        continue;
      }
      if (current.type === "operator") {
        if (!["*", "/", "%"].includes(current.value)) break;
        continue;
      }
      if (current.type === "punctuation") break;
      if (current.type === "identifier" && ACHIEVE_OPERATOR_WORDS.has(current.value.toLowerCase())) break;
    }
    if (operatorIndex < 0 || operatorIndex + 1 >= index) continue;
    const startIndex = findLeftOperandStart(tokens, operatorIndex);
    if (startIndex < 0) continue;
    const start = tokens[startIndex]!.position;
    const operator = tokens[operatorIndex]!;
    const unitEnd = token.position + token.value.length;
    const left = source.slice(start, operator.position).trim();
    const amount = source.slice(tokens[operatorIndex + 1]!.position, token.position).trim();
    if (!left || !amount) continue;
    const replacement =
      operator.value === "+" ? `${helper}(${left}, ${amount})` : `${helper}(${left}, -(${amount}))`;
    return { start, end: unitEnd, replacement };
  }
  return null;
}

/**
 * Rewrite AchieveForms date-unit suffix expressions such as `{date}+7 days`
 * or `{date} - (dateFormat({date},dd) - 1) days` into Crown date-helper calls.
 * AchieveForms registers date units as high-precedence postfix operators.
 */
export function rewriteDateUnitPostfix(source: string): string {
  if (!POSTFIX_DATE_UNIT_RE.test(source)) return source;
  let current = source.replace(/\bisn['’]t\b/gi, "isnt ");
  for (let guard = 0; guard < 200; guard += 1) {
    let tokens: ExpressionToken[];
    try {
      tokens = tokenizeExpression(current);
    } catch {
      return current;
    }
    const rewrite = findNextDateUnitRewrite(current, tokens);
    if (!rewrite) return current;
    current = current.slice(0, rewrite.start) + rewrite.replacement + current.slice(rewrite.end);
  }
  return current;
}

function logical(operator: "and" | "or", left: CrownFormulaNode, right: CrownFormulaNode): CrownFormulaNode {
  return { type: "logical", operator, left, right };
}

export interface AchieveExpressionTranslation {
  expression?: string;
  issues: ConversionIssue[];
}

/** Parse and translate one AchieveForms expression to canonical Crown Expression source. */
export function translateAchieveExpression(
  source: string | null | undefined,
  path?: string,
  options?: AchieveTranslationOptions,
): AchieveExpressionTranslation {
  if (typeof source !== "string" || source.trim() === "") return { issues: [] };
  try {
    const ast = parseExpression(rewriteDateUnitPostfix(source));
    const crown = achieveNodeToCrown(ast, options);
    return { expression: formatCrownFormula(crown, 0, false), issues: [] };
  } catch (error) {
    return {
      issues: [
        {
          severity: "error",
          code: "achieve-expression-translate",
          message: `Could not convert Service Designer formula "${source}": ${error instanceof Error ? error.message : String(error)}`,
          path,
        },
      ],
    };
  }
}

/** Compile a converted expression with the converted formula runtime. */
export function translateAchieveExpressionAst(source: string, options?: AchieveTranslationOptions): CrownFormulaNode {
  return achieveNodeToCrown(parseExpression(rewriteDateUnitPostfix(source)), options);
}
