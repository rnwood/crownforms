import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AddRegular,
  CheckmarkCircleRegular,
  DeleteRegular,
  ErrorCircleRegular,
  LightbulbRegular,
  MathFormulaRegular,
} from "@fluentui/react-icons";
import {
  Badge,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  tokens,
  makeStyles,
  shorthands,
} from "@fluentui/react-components";
import {
  compileCrownFormula,
  compileExpression,
  evaluateCrownFormula,
  evaluateExpression,
  parseCrownFormula,
  parseExpression,
  type CrownFormulaNode,
  type ExpressionNode,
} from "@crownforms/core";
import { FluentSelect } from "./FluentSelect";

export type ExpressionDialect = "achieve" | "crown";

export interface FormulaToken {
  path: string;
  label: string;
  kind?: "field" | "builtin" | "query";
}

export interface ExpressionEditorProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  tokens: FormulaToken[];
  helpText?: string;
  /** Which expression language the editor reads and writes. Defaults to AchieveForms syntax. */
  dialect?: ExpressionDialect;
  /** Resolve tokens against live form state and show the current result. */
  evaluateToken?: (path: string) => unknown;
}

interface Trigger {
  kind: "token" | "word";
  start: number;
  end: number;
  query: string;
  operandContext: boolean;
}

interface Suggestion {
  id: string;
  label: string;
  insert: string;
  detail: string;
  kind: "token" | "function" | "operator" | "literal";
}

interface FormulaFunction {
  name: string;
  signature: string;
  description: string;
}

interface FormulaOperator {
  symbol: string;
  meaning: string;
  kind: "logic" | "comparison" | "math";
}

const KEYWORDS = new Set([
  "and",
  "or",
  "not",
  "is",
  "isnt",
  "contains",
  "notcontains",
  "icontains",
  "noticontains",
  "matches",
  "notmatches",
  "match",
  "notmatch",
  "in",
  "notin",
  "gt",
  "lt",
  "gte",
  "lte",
  "mod",
  "hasnovaluelist",
  "hasvaluelist",
  "true",
  "false",
  "null",
]);

const WORDS_BEFORE_OPERAND = new Set(["and", "or", "not", "if", "then", "else"]);
const COMPARISON_WORDS = new Set([
  "is",
  "isnt",
  "contains",
  "notcontains",
  "icontains",
  "noticontains",
  "matches",
  "notmatches",
  "in",
  "notin",
  "gt",
  "lt",
  "gte",
  "lte",
]);

const FORMULA_FUNCTIONS: FormulaFunction[] = [
  { name: "if", signature: "if(condition, whenTrue, whenFalse)", description: "Returns one of two values depending on a condition." },
  { name: "count", signature: "count(value)", description: "Counts items in a repeatable subform or list, or returns 0 for empty values." },
  { name: "dayName", signature: "dayName(date)", description: "Returns the English weekday name, for example Saturday." },
  { name: "startsWith", signature: "startsWith(text, prefix)", description: "True when text starts with prefix (case-sensitive)." },
  { name: "endsWith", signature: "endsWith(text, suffix)", description: "True when text ends with suffix (case-sensitive)." },
  { name: "trim", signature: "trim(text)", description: "Removes leading and trailing whitespace." },
  { name: "upperstr", signature: "upperstr(text)", description: "Converts text to upper case." },
  { name: "lowerstr", signature: "lowerstr(text)", description: "Converts text to lower case." },
  { name: "replaceAll", signature: "replaceAll(text, find, replacement)", description: "Replaces every occurrence of find." },
  { name: "concat", signature: "concat(a, b, ...)", description: "Joins values as text." },
  { name: "sum", signature: "sum(a, b, ...)", description: "Adds numeric values." },
  { name: "round", signature: "round(number, places)", description: "Rounds a number to the given decimal places." },
  { name: "floor", signature: "floor(number, places)", description: "Rounds a number down." },
  { name: "ceil", signature: "ceil(number, places)", description: "Rounds a number up." },
  { name: "abs", signature: "abs(number)", description: "Returns the absolute value." },
  { name: "length", signature: "length(value)", description: "Returns the character length of a value." },
  { name: "dateFormat", signature: "dateFormat(date, format)", description: "Formats a date, for example 'dd/MM/yyyy'." },
  { name: "datediff", signature: "datediff(from, to, unit)", description: "Difference between two dates in days, months or years." },
];

const FORMULA_OPERATORS: FormulaOperator[] = [
  { symbol: "and", meaning: "Both conditions must be true. Same precedence as or in AchieveForms.", kind: "logic" },
  { symbol: "or", meaning: "Either condition may be true. Same precedence as and; parenthesise mixed logic.", kind: "logic" },
  { symbol: "is", meaning: "Text values are equal (=== after string conversion).", kind: "comparison" },
  { symbol: "isnt", meaning: "Text values are different (!== after string conversion).", kind: "comparison" },
  { symbol: "=", meaning: "Alias of is: values are compared as text.", kind: "comparison" },
  { symbol: "!=", meaning: "Alias of isnt.", kind: "comparison" },
  { symbol: ">", meaning: "Greater than; numeric or date comparison when possible.", kind: "comparison" },
  { symbol: ">=", meaning: "Greater than or equal to.", kind: "comparison" },
  { symbol: "<", meaning: "Less than.", kind: "comparison" },
  { symbol: "<=", meaning: "Less than or equal to.", kind: "comparison" },
  { symbol: "contains", meaning: "Left text contains the right text (case-sensitive).", kind: "comparison" },
  { symbol: "icontains", meaning: "Left text contains the right text, ignoring case.", kind: "comparison" },
  { symbol: "notcontains", meaning: "Left text does not contain the right text.", kind: "comparison" },
  { symbol: "noticontains", meaning: "Left text does not contain the right text, ignoring case.", kind: "comparison" },
  { symbol: "matches", meaning: "Left text matches a regular expression.", kind: "comparison" },
  { symbol: "notmatches", meaning: "Left text does not match a regular expression.", kind: "comparison" },
  { symbol: "+", meaning: "Add numbers or join text.", kind: "math" },
  { symbol: "-", meaning: "Subtract numbers.", kind: "math" },
  { symbol: "*", meaning: "Multiply numbers.", kind: "math" },
  { symbol: "/", meaning: "Divide numbers.", kind: "math" },
  { symbol: "%", meaning: "Remainder (modulo).", kind: "math" },
];

const HELP_EXAMPLES = [
  "{contact} is 'yes'",
  "{amount} > 100 and {status} isnt ''",
  "{postcode} matches '^[A-Z]{1,2}[0-9]'",
  "{email} icontains '@example.com'",
  "if({option} is 'other', {otherText}, {option})",
  "count({items}) > 0",
  "{today} >= {startDate}",
  "startsWith({postcode}, 'CH')",
];

const BUILDER_OPERATORS: Array<{ value: string; label: string; syntax: string }> = [
  { value: "is", label: "is", syntax: "is" },
  { value: "isnt", label: "is not", syntax: "isnt" },
  { value: "contains", label: "contains", syntax: "contains" },
  { value: "icontains", label: "contains (ignore case)", syntax: "icontains" },
  { value: "notcontains", label: "does not contain", syntax: "notcontains" },
  { value: "noticontains", label: "does not contain (ignore case)", syntax: "noticontains" },
  { value: "matches", label: "matches pattern", syntax: "matches" },
  { value: "in", label: "is one of (comma-separated values)", syntax: "in" },
  { value: "notin", label: "is not one of (comma-separated values)", syntax: "notin" },
  { value: ">", label: "is greater than", syntax: ">" },
  { value: ">=", label: "is greater than or equal to", syntax: ">=" },
  { value: "<", label: "is less than", syntax: "<" },
  { value: "<=", label: "is less than or equal to", syntax: "<=" },
  { value: "isTrue", label: "is true (boolean function result)", syntax: "(no value)" },
  { value: "isFalse", label: "is false (negated boolean function result)", syntax: "not (...)" },
  { value: "hasnovaluelist", label: "has no value list (empty value)", syntax: "hasnovaluelist" },
  { value: "hasvaluelist", label: "has a value list (non-empty value)", syntax: "hasvaluelist" },
];

const CROWN_KEYWORDS = new Set(["and", "or", "not", "in", "contains", "matches", "true", "false", "null"]);
const CROWN_COMPARISON_WORDS = new Set(["contains", "matches", "in"]);
const CROWN_WORDS_BEFORE_OPERAND = new Set(["and", "or", "not", "contains", "matches", "in"]);
const CROWN_VALUE_ONLY_KEYWORDS = new Set(["true", "false", "null"]);

const CROWN_FUNCTIONS: FormulaFunction[] = [
  { name: "if", signature: "if(condition, whenTrue, whenFalse)", description: "Returns one of two values; the other branch is not evaluated." },
  { name: "coalesce", signature: "coalesce(a, b, ...)", description: "Returns the first value that is not empty." },
  { name: "empty", signature: "empty(value)", description: "True when the value is empty, blank or an empty list." },
  { name: "notEmpty", signature: "notEmpty(value)", description: "True when the value has content." },
  { name: "text", signature: "text(value)", description: "Converts a value to text." },
  { name: "number", signature: "number(value)", description: "Converts a value to a number (0 when it cannot)." },
  { name: "boolean", signature: "boolean(value)", description: "Converts a value to true or false." },
  { name: "upper", signature: "upper(text)", description: "Converts text to upper case." },
  { name: "lower", signature: "lower(text)", description: "Converts text to lower case." },
  { name: "ucfirst", signature: "ucfirst(text)", description: "Upper-cases the first character." },
  { name: "trim", signature: "trim(text)", description: "Removes leading and trailing whitespace." },
  { name: "substr", signature: "substr(text, start, length?)", description: "Returns part of text by start position and optional length." },
  { name: "substring", signature: "substring(text, start, end?)", description: "Returns the text between start and optional end positions." },
  { name: "replace", signature: "replace(text, pattern, replacement)", description: "Replaces every match of a regular expression." },
  { name: "replaceAll", signature: "replaceAll(text, find, replacement)", description: "Replaces every occurrence of literal find text." },
  { name: "contains", signature: "contains(text, part, ignoreCase?)", description: "True when text contains part, optionally ignoring case." },
  { name: "startsWith", signature: "startsWith(text, prefix)", description: "True when text starts with prefix." },
  { name: "endsWith", signature: "endsWith(text, suffix)", description: "True when text ends with suffix." },
  { name: "matches", signature: "matches(text, pattern)", description: "True when text matches a regular expression." },
  { name: "length", signature: "length(value)", description: "Character length of text, or number of list items." },
  { name: "count", signature: "count(value)", description: "Number of items in a list or repeater; 0 for empty values." },
  { name: "add", signature: "add(a, b)", description: "Adds two numbers, or joins two values as text." },
  { name: "sum", signature: "sum(a, b, ...)", description: "Adds numbers; accepts lists." },
  { name: "avg", signature: "avg(a, b, ...)", description: "Average of numbers; accepts lists." },
  { name: "min", signature: "min(a, b, ...)", description: "Smallest number." },
  { name: "max", signature: "max(a, b, ...)", description: "Largest number." },
  { name: "round", signature: "round(number, places?)", description: "Rounds to the given decimal places." },
  { name: "floor", signature: "floor(number, places?)", description: "Rounds down." },
  { name: "ceil", signature: "ceil(number, places?)", description: "Rounds up." },
  { name: "abs", signature: "abs(number)", description: "Absolute value." },
  { name: "concat", signature: "concat(a, b, ...)", description: "Joins values as text." },
  { name: "join", signature: "join(list, separator?)", description: "Joins list items with a separator (default comma and space)." },
  { name: "today", signature: "today()", description: "Current date as yyyy-MM-dd." },
  { name: "now", signature: "now()", description: "Current date and time." },
  { name: "formatDate", signature: "formatDate(date, format?)", description: "Formats a date, for example yyyy-MM-dd." },
  { name: "dateFormat", signature: "dateFormat(date, format?)", description: "Alias of formatDate." },
  { name: "dateDiff", signature: "dateDiff(from, to, unit?)", description: "Difference between two dates in days, weeks and similar units." },
  { name: "dayName", signature: "dayName(date)", description: "English weekday name for a date." },
  { name: "token", signature: "token(name)", description: "Reads a value supplied by the host, such as a query string parameter." },
  { name: "display", signature: "display(field)", description: "Display text (choice label) for a field value." },
  { name: "label", signature: "label(field)", description: "Label of a field." },
  { name: "sumBy", signature: "sumBy(items, field)", description: "Totals a numeric property across repeater items." },
  { name: "avgBy", signature: "avgBy(items, field)", description: "Averages a numeric property across repeater items." },
  { name: "minBy", signature: "minBy(items, field)", description: "Smallest value of a property across repeater items." },
  { name: "maxBy", signature: "maxBy(items, field)", description: "Largest value of a property across repeater items." },
  { name: "countBy", signature: "countBy(items, field)", description: "Counts repeater items with a non-empty property." },
  { name: "joinBy", signature: "joinBy(items, field, separator?)", description: "Joins a property across repeater items." },
  { name: "valuesBy", signature: "valuesBy(items, field)", description: "List of a property's values across repeater items." },
  { name: "addDays", signature: "addDays(date, days)", description: "Adds calendar days to a date or datetime." },
  { name: "addWeeks", signature: "addWeeks(date, weeks)", description: "Adds weeks to a date or datetime." },
  { name: "addWorkdays", signature: "addWorkdays(date, days)", description: "Adds weekdays (Monday-Friday) to a date or datetime." },
  { name: "addWorkweeks", signature: "addWorkweeks(date, weeks)", description: "Adds seven workdays per week to a date or datetime." },
  { name: "addMonths", signature: "addMonths(date, months)", description: "Adds calendar months, clamping to the end of shorter months." },
  { name: "addYears", signature: "addYears(date, years)", description: "Adds calendar years, clamping leap days." },
  { name: "addHours", signature: "addHours(date, hours)", description: "Adds hours to a date or datetime." },
  { name: "addMinutes", signature: "addMinutes(date, minutes)", description: "Adds minutes to a date or datetime." },
  { name: "addSeconds", signature: "addSeconds(date, seconds)", description: "Adds seconds to a date or datetime." },
  { name: "getDay", signature: "getDay(date)", description: "Day of the month (1-31)." },
  { name: "getWeek", signature: "getWeek(date)", description: "Week number within the month (1-6)." },
  { name: "getMonth", signature: "getMonth(date)", description: "Month number (1-12)." },
  { name: "getYear", signature: "getYear(date)", description: "Four-digit year." },
  { name: "monthName", signature: "monthName(date)", description: "English month name." },
  { name: "isLeapYear", signature: "isLeapYear(date)", description: "1 when the year is a leap year, otherwise 0." },
  { name: "pad", signature: "pad(text, count)", description: "Repeats text the given number of times." },
  { name: "decimal", signature: "decimal(value, places)", description: "Formats a number with a fixed number of decimal places." },
  { name: "toCamelCase", signature: "toCamelCase(text)", description: "Converts text to camelCase." },
  { name: "fromCamelCase", signature: "fromCamelCase(text)", description: "Splits camelCase text into words." },
  { name: "toUnderScore", signature: "toUnderScore(text)", description: "Converts text to snake_case." },
  { name: "inArray", signature: "inArray(value, list)", description: "True when a value occurs in a list or comma-separated text." },
  { name: "entry", signature: "entry(value, index)", description: "Returns the 1-based entry from the arguments." },
  { name: "split", signature: "split(text, separator)", description: "Splits text into a list." },
  { name: "timeFormat", signature: "timeFormat(time, format)", description: "Formats a time value." },
  { name: "variable", signature: "variable(name, fallback?)", description: "Reads a host/script variable set through the JavaScript API." },
];

const CROWN_FUNCTION_ARITY: Record<string, { min: number; max: number }> = {
  if: { min: 3, max: 3 },
  coalesce: { min: 1, max: 8 },
  empty: { min: 1, max: 1 },
  notEmpty: { min: 1, max: 1 },
  text: { min: 1, max: 1 },
  number: { min: 1, max: 1 },
  boolean: { min: 1, max: 1 },
  upper: { min: 1, max: 1 },
  lower: { min: 1, max: 1 },
  ucfirst: { min: 1, max: 1 },
  trim: { min: 1, max: 1 },
  substr: { min: 2, max: 3 },
  substring: { min: 2, max: 3 },
  replace: { min: 3, max: 3 },
  replaceAll: { min: 3, max: 3 },
  contains: { min: 2, max: 3 },
  startsWith: { min: 2, max: 2 },
  endsWith: { min: 2, max: 2 },
  matches: { min: 2, max: 2 },
  length: { min: 1, max: 1 },
  count: { min: 1, max: 1 },
  add: { min: 2, max: 2 },
  sum: { min: 1, max: 8 },
  avg: { min: 1, max: 8 },
  min: { min: 1, max: 8 },
  max: { min: 1, max: 8 },
  round: { min: 1, max: 2 },
  floor: { min: 1, max: 2 },
  ceil: { min: 1, max: 2 },
  abs: { min: 1, max: 1 },
  concat: { min: 1, max: 8 },
  join: { min: 1, max: 2 },
  today: { min: 0, max: 0 },
  now: { min: 0, max: 0 },
  formatDate: { min: 1, max: 2 },
  dateFormat: { min: 1, max: 2 },
  dateDiff: { min: 2, max: 3 },
  dayName: { min: 1, max: 1 },
  token: { min: 1, max: 1 },
  display: { min: 1, max: 1 },
  label: { min: 1, max: 1 },
  sumBy: { min: 2, max: 2 },
  avgBy: { min: 2, max: 2 },
  minBy: { min: 2, max: 2 },
  maxBy: { min: 2, max: 2 },
  countBy: { min: 2, max: 2 },
  joinBy: { min: 2, max: 3 },
  valuesBy: { min: 2, max: 2 },
  addDays: { min: 2, max: 2 },
  addWeeks: { min: 2, max: 2 },
  addWorkdays: { min: 2, max: 2 },
  addWorkweeks: { min: 2, max: 2 },
  addMonths: { min: 2, max: 2 },
  addYears: { min: 2, max: 2 },
  addHours: { min: 2, max: 2 },
  addMinutes: { min: 2, max: 2 },
  addSeconds: { min: 2, max: 2 },
  getDay: { min: 1, max: 1 },
  getWeek: { min: 1, max: 1 },
  getMonth: { min: 1, max: 1 },
  getYear: { min: 1, max: 1 },
  monthName: { min: 1, max: 1 },
  isLeapYear: { min: 1, max: 1 },
  pad: { min: 2, max: 2 },
  decimal: { min: 2, max: 2 },
  toCamelCase: { min: 1, max: 1 },
  fromCamelCase: { min: 1, max: 1 },
  toUnderScore: { min: 1, max: 1 },
  inArray: { min: 2, max: 2 },
  entry: { min: 2, max: 2 },
  split: { min: 2, max: 2 },
  timeFormat: { min: 2, max: 2 },
  variable: { min: 1, max: 2 },
};

const CROWN_OPERATORS: FormulaOperator[] = [
  { symbol: "and", meaning: "Both conditions must be true.", kind: "logic" },
  { symbol: "or", meaning: "Either condition may be true.", kind: "logic" },
  { symbol: "==", meaning: "Equal (typed: 1 == 1, '1' == '1'; 1 == '1' is false).", kind: "comparison" },
  { symbol: "!=", meaning: "Not equal.", kind: "comparison" },
  { symbol: ">", meaning: "Greater than.", kind: "comparison" },
  { symbol: ">=", meaning: "Greater than or equal to.", kind: "comparison" },
  { symbol: "<", meaning: "Less than.", kind: "comparison" },
  { symbol: "<=", meaning: "Less than or equal to.", kind: "comparison" },
  { symbol: "contains", meaning: "Left text or list contains the right value.", kind: "comparison" },
  { symbol: "matches", meaning: "Left text matches a regular expression.", kind: "comparison" },
  { symbol: "in", meaning: "Left value is one of the values in a list or comma-separated text.", kind: "comparison" },
  { symbol: "not in", meaning: "Left value is not one of the values in a list or comma-separated text.", kind: "comparison" },
  { symbol: "+", meaning: "Add numbers.", kind: "math" },
  { symbol: "-", meaning: "Subtract numbers.", kind: "math" },
  { symbol: "*", meaning: "Multiply numbers.", kind: "math" },
  { symbol: "/", meaning: "Divide numbers.", kind: "math" },
  { symbol: "%", meaning: "Remainder (modulo).", kind: "math" },
];

const CROWN_EXAMPLES = [
  "status == 'open' and amount > 100",
  "postcode matches '^[A-Z]{1,2}[0-9]'",
  "notEmpty(email) and contains(email, '@example.gov.uk', true)",
  "if(option == 'other', otherText, option)",
  "count(items) > 0",
  "sumBy(items, 'amount') > 100",
  "dueDate >= today()",
  "status in ['open', 'pending']",
];

const CROWN_BUILDER_OPERATORS: Array<{ value: string; label: string; syntax: string }> = [
  { value: "==", label: "equals", syntax: "==" },
  { value: "!=", label: "does not equal", syntax: "!=" },
  { value: ">", label: "is greater than", syntax: ">" },
  { value: ">=", label: "is greater than or equal to", syntax: ">=" },
  { value: "<", label: "is less than", syntax: "<" },
  { value: "<=", label: "is less than or equal to", syntax: "<=" },
  { value: "contains", label: "contains", syntax: "contains" },
  { value: "matches", label: "matches pattern", syntax: "matches" },
  { value: "in", label: "is one of (comma-separated values)", syntax: "in" },
  { value: "not in", label: "is not one of (comma-separated values)", syntax: "not in" },
  { value: "isTrue", label: "is true (condition on its own)", syntax: "(no value)" },
  { value: "isFalse", label: "is false (negated)", syntax: "not (...)" },
];

const FUNCTION_ARITY: Record<string, { min: number; max: number }> = {
  if: { min: 3, max: 3 },
  count: { min: 1, max: 1 },
  dayName: { min: 1, max: 1 },
  startsWith: { min: 2, max: 2 },
  endsWith: { min: 2, max: 2 },
  trim: { min: 1, max: 1 },
  upperstr: { min: 1, max: 1 },
  lowerstr: { min: 1, max: 1 },
  replaceAll: { min: 3, max: 3 },
  concat: { min: 1, max: 8 },
  sum: { min: 1, max: 8 },
  round: { min: 1, max: 2 },
  floor: { min: 1, max: 2 },
  ceil: { min: 1, max: 2 },
  abs: { min: 1, max: 1 },
  length: { min: 1, max: 1 },
  dateFormat: { min: 1, max: 2 },
  datediff: { min: 2, max: 3 },
};

const BOOLEAN_OPERATORS = new Set(["isTrue", "isFalse"]);
const POSTFIX_OPERATORS = new Set(["hasnovaluelist", "hasvaluelist"]);

const AST_TO_BUILDER_OPERATOR: Record<string, string> = {
  "===": "is",
  "!==": "isnt",
  contains: "contains",
  icontains: "icontains",
  notcontains: "notcontains",
  noticontains: "noticontains",
  matches: "matches",
  notmatches: "notmatches",
  in: "in",
  notin: "notin",
  hasnovaluelist: "hasnovaluelist",
  hasvaluelist: "hasvaluelist",
  ">": ">",
  ">=": ">=",
  "<": "<",
  "<=": "<=",
};

export type BuilderOperand =
  | { kind: "identifier"; path: string }
  | { kind: "value"; value: string }
  | { kind: "function"; name: string; args: BuilderOperand[] }
  | { kind: "operation"; operator: "+" | "-" | "*" | "/" | "%"; left: BuilderOperand; right: BuilderOperand }
  | { kind: "condition"; expression: BuilderNode }
  | { kind: "negated"; operand: BuilderOperand }
  | { kind: "boolean"; value: "true" | "false" };

export interface BuilderCondition {
  id: number;
  kind: "condition";
  left: BuilderOperand;
  operator: string;
  right: BuilderOperand | null;
}

export interface BuilderGroup {
  id: number;
  kind: "group";
  mode: "all" | "any" | "not";
  children: BuilderNode[];
}

export type BuilderNode = BuilderCondition | BuilderGroup;

export interface ParsedBuilder {
  root: BuilderGroup;
  supported: boolean;
}

let builderNodeCounter = 0;
function nextBuilderId(): number {
  builderNodeCounter += 1;
  return builderNodeCounter;
}

function blankOperand(): BuilderOperand {
  return { kind: "value", value: "" };
}

function functionsFor(dialect: ExpressionDialect): FormulaFunction[] {
  return dialect === "crown" ? CROWN_FUNCTIONS : FORMULA_FUNCTIONS;
}

function operatorsFor(dialect: ExpressionDialect): FormulaOperator[] {
  return dialect === "crown" ? CROWN_OPERATORS : FORMULA_OPERATORS;
}

function builderOperatorsFor(dialect: ExpressionDialect) {
  return dialect === "crown" ? CROWN_BUILDER_OPERATORS : BUILDER_OPERATORS;
}

function arityFor(name: string, dialect: ExpressionDialect): { min: number; max: number } {
  const table = dialect === "crown" ? CROWN_FUNCTION_ARITY : FUNCTION_ARITY;
  return table[name] ?? { min: 1, max: 4 };
}

function tokenSyntax(path: string, dialect: ExpressionDialect): string {
  return dialect === "crown" ? path : `{${path}}`;
}

function defaultCondition(token?: string, dialect: ExpressionDialect = "achieve"): BuilderCondition {
  return {
    id: nextBuilderId(),
    kind: "condition",
    left: token ? { kind: "identifier", path: token } : blankOperand(),
    operator: dialect === "crown" ? "==" : "is",
    right: { kind: "value", value: "" },
  };
}

function blankGroup(mode: "all" | "any" | "not" = "all", children: BuilderNode[] = []): BuilderGroup {
  return { id: nextBuilderId(), kind: "group", mode, children };
}

function flattenLogical(node: ExpressionNode, operator: string): ExpressionNode[] {
  if (node.type === "logical" && node.operator === operator) {
    return [...flattenLogical(node.left, operator), ...flattenLogical(node.right, operator)];
  }
  // A nested group with the other logical operator stays as one child so its
  // precedence is preserved when the tree is rendered back to source.
  return [node];
}

function operandFromNode(node: ExpressionNode): BuilderOperand | null {
  if (node.type === "token") return { kind: "identifier", path: node.path };
  if (node.type === "literal") {
    if (typeof node.value === "boolean") return { kind: "boolean", value: node.value ? "true" : "false" };
    return { kind: "value", value: node.value === null || node.value === undefined ? "" : String(node.value) };
  }
  if (node.type === "identifier") return { kind: "identifier", path: node.name };
  if (node.type === "unary" && node.operator === "-" && node.argument.type === "literal" && typeof node.argument.value === "number") {
    return { kind: "value", value: String(-node.argument.value) };
  }
  if (node.type === "binary" && ["+", "-", "*", "/", "%"].includes(node.operator)) {
    const left = operandFromNode(node.left);
    const right = operandFromNode(node.right);
    if (!left || !right) return null;
    return { kind: "operation", operator: node.operator as "+" | "-" | "*" | "/" | "%", left, right };
  }
  if (node.type === "unary" && node.operator === "!") {
    if (
      node.argument.type === "logical" ||
      node.argument.type === "binary" ||
      (node.argument.type === "unary" && node.argument.operator === "!")
    ) {
      const expression = nodeToBuilder(node);
      return expression ? { kind: "condition", expression } : null;
    }
    const inner = operandFromNode(node.argument);
    return inner ? { kind: "negated", operand: inner } : null;
  }
  if (node.type === "logical" || node.type === "binary") {
    const expression = nodeToBuilder(node);
    return expression ? { kind: "condition", expression } : null;
  }
  if (node.type === "call") {
    const args: BuilderOperand[] = [];
    for (const argument of node.arguments) {
      const parsed = operandFromNode(argument);
      if (!parsed) return null;
      args.push(parsed);
    }
    return { kind: "function", name: node.callee, args };
  }
  return null;
}

function conditionFromNode(node: ExpressionNode): BuilderCondition | null {
  if (node.type === "token" || node.type === "identifier") {
    const left = operandFromNode(node);
    return left ? { id: nextBuilderId(), kind: "condition", left, operator: "isTrue", right: null } : null;
  }
  if (node.type === "literal") {
    if (typeof node.value !== "boolean") return null;
    return {
      id: nextBuilderId(),
      kind: "condition",
      left: { kind: "boolean", value: node.value ? "true" : "false" },
      operator: "isTrue",
      right: null,
    };
  }
  if (node.type === "binary") {
    const operator = AST_TO_BUILDER_OPERATOR[node.operator];
    if (!operator || BOOLEAN_OPERATORS.has(operator)) return null;
    const left = operandFromNode(node.left);
    if (!left) return null;
    if (POSTFIX_OPERATORS.has(operator)) {
      return { id: nextBuilderId(), kind: "condition", left, operator, right: null };
    }
    const right = operandFromNode(node.right);
    if (!right) return null;
    return { id: nextBuilderId(), kind: "condition", left, operator, right };
  }
  if (node.type === "call") {
    const left = operandFromNode(node);
    return left ? { id: nextBuilderId(), kind: "condition", left, operator: "isTrue", right: null } : null;
  }
  if (node.type === "unary" && node.operator === "!") {
    const left = operandFromNode(node.argument);
    return left ? { id: nextBuilderId(), kind: "condition", left, operator: "isFalse", right: null } : null;
  }
  return null;
}

function nodeToBuilder(node: ExpressionNode): BuilderNode | null {
  if (node.type === "unary" && node.operator === "!") {
    const inner = nodeToBuilder(node.argument);
    return inner ? blankGroup("not", [inner]) : null;
  }
  if (node.type === "logical") {
    const mode: "all" | "any" = node.operator === "&&" ? "all" : "any";
    const leaves = flattenLogical(node, node.operator);
    const children: BuilderNode[] = [];
    for (const leaf of leaves) {
      const child = leaf.type === "logical" ? nodeToBuilder(leaf) : conditionFromNode(leaf);
      if (!child) return null;
      children.push(child);
    }
    return blankGroup(mode, children);
  }
  return conditionFromNode(node);
}

const CROWN_BUILDER_COMPARISONS = new Set(["==", "!=", "<", "<=", ">", ">=", "contains", "matches", "in", "not in"]);

function crownOperandFromNode(node: CrownFormulaNode): BuilderOperand | null {
  switch (node.type) {
    case "identifier":
      return { kind: "identifier", path: node.path.join(".") };
    case "literal":
      if (typeof node.value === "boolean") return { kind: "boolean", value: node.value ? "true" : "false" };
      if (node.value === null) return null;
      return { kind: "value", value: String(node.value) };
    case "unary": {
      if (node.operator === "-" && node.argument.type === "literal" && typeof node.argument.value === "number") {
        return { kind: "value", value: String(-node.argument.value) };
      }
      if (node.operator === "not") {
        const inner = crownOperandFromNode(node.argument);
        return inner ? { kind: "negated", operand: inner } : null;
      }
      return null;
    }
    case "binary": {
      if (["+", "-", "*", "/", "%"].includes(node.operator)) {
        const left = crownOperandFromNode(node.left);
        const right = crownOperandFromNode(node.right);
        if (!left || !right) return null;
        return { kind: "operation", operator: node.operator as "+" | "-" | "*" | "/" | "%", left, right };
      }
      if (CROWN_BUILDER_COMPARISONS.has(node.operator)) return { kind: "condition", expression: crownConditionFromNode(node) };
      return null;
    }
    case "call": {
      const args: BuilderOperand[] = [];
      for (const arg of node.arguments) {
        const converted = crownOperandFromNode(arg);
        if (!converted) return null;
        args.push(converted);
      }
      return { kind: "function", name: node.callee, args };
    }
    case "logical":
      return { kind: "condition", expression: crownGroupFromNode(node) };
    default:
      return null;
  }
}

function crownConditionFromNode(node: CrownFormulaNode): BuilderCondition {
  if (node.type === "binary" && CROWN_BUILDER_COMPARISONS.has(node.operator)) {
    const left = crownOperandFromNode(node.left);
    const right = crownOperandFromNode(node.right);
    if (left && right) return { id: nextBuilderId(), kind: "condition", left, operator: node.operator, right };
    throw new Error("Unsupported comparison");
  }
  if (node.type === "unary" && node.operator === "not") {
    const inner = crownOperandFromNode(node.argument);
    if (inner) return { id: nextBuilderId(), kind: "condition", left: inner, operator: "isFalse", right: null };
    throw new Error("Unsupported negation");
  }
  const operand = crownOperandFromNode(node);
  if (!operand) throw new Error("Unsupported condition");
  return { id: nextBuilderId(), kind: "condition", left: operand, operator: "isTrue", right: null };
}

function crownGroupFromNode(node: Extract<CrownFormulaNode, { type: "logical" }>): BuilderGroup {
  const mode: "all" | "any" = node.operator === "and" ? "all" : "any";
  const leaves: CrownFormulaNode[] = [];
  const collect = (current: CrownFormulaNode): void => {
    if (current.type === "logical" && current.operator === node.operator) {
      collect(current.left);
      collect(current.right);
    } else {
      leaves.push(current);
    }
  };
  collect(node);
  const children: BuilderNode[] = leaves.map((leaf) =>
    leaf.type === "logical" ? crownGroupFromNode(leaf) : crownConditionFromNode(leaf),
  );
  return blankGroup(mode, children);
}

function crownNodeToBuilder(node: CrownFormulaNode): BuilderNode | null {
  try {
    if (node.type === "logical") return crownGroupFromNode(node);
    return crownConditionFromNode(node);
  } catch {
    return null;
  }
}

function parseForBuilder(source: string, defaultToken?: string, dialect: ExpressionDialect = "achieve"): ParsedBuilder {
  const fallback = (): ParsedBuilder => ({ root: blankGroup("all", [defaultCondition(defaultToken, dialect)]), supported: false });
  if (!source.trim()) {
    return { root: blankGroup("all", [defaultCondition(defaultToken, dialect)]), supported: true };
  }
  if (dialect === "crown") {
    let ast: CrownFormulaNode;
    try {
      ast = parseCrownFormula(source);
    } catch {
      return fallback();
    }
    const converted = crownNodeToBuilder(ast);
    if (!converted) return fallback();
    if (converted.kind === "group") return { root: converted, supported: true };
    return { root: blankGroup("all", [converted]), supported: true };
  }
  let ast: ExpressionNode;
  try {
    ast = parseExpression(source);
  } catch {
    return fallback();
  }
  const converted = nodeToBuilder(ast);
  if (!converted) return fallback();
  if (converted.kind === "group") return { root: converted, supported: true };
  return { root: blankGroup("all", [converted]), supported: true };
}

/** Public wrapper used by the editor and by the formula-builder test suite. */
export function parseFormulaForBuilder(
  source: string,
  defaultToken?: string,
  dialect: ExpressionDialect = "achieve",
): ParsedBuilder {
  return parseForBuilder(source, defaultToken, dialect);
}

function quoteBuilderValue(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

function isNumericLiteral(value: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(value.trim()) && value.trim() !== "";
}

function operandToExpression(operand: BuilderOperand, dialect: ExpressionDialect = "achieve"): string {
  if (operand.kind === "identifier") {
    const clean = operand.path.trim().replace(/^\{|\}$/g, "");
    if (!clean) return "";
    return dialect === "crown" ? clean : `{${clean}}`;
  }
  if (operand.kind === "value") {
    if (dialect === "crown" && isNumericLiteral(operand.value)) return operand.value.trim();
    return quoteBuilderValue(operand.value);
  }
  if (operand.kind === "operation") {
    const left = operandToExpression(operand.left, dialect);
    const right = operandToExpression(operand.right, dialect);
    return left && right ? `(${left} ${operand.operator} ${right})` : "";
  }
  if (operand.kind === "condition") return nodeToExpression(operand.expression, dialect);
  if (operand.kind === "boolean") return operand.value;
  if (operand.kind === "negated") {
    const inner = operandToExpression(operand.operand, dialect);
    if (!inner) return "";
    return dialect === "crown" ? `not (${inner})` : `!(${inner})`;
  }
  const args = operand.args.map((arg) => operandToExpression(arg, dialect));
  return `${operand.name}(${args.join(", ")})`;
}

function isCompleteOperand(operand: BuilderOperand, dialect: ExpressionDialect = "achieve"): boolean {
  if (operand.kind === "identifier") return operand.path.trim() !== "";
  if (operand.kind === "value" || operand.kind === "boolean") return true;
  if (operand.kind === "operation") {
    return (
      isCompleteOperand(operand.left, dialect) &&
      isCompleteOperand(operand.right, dialect) &&
      Boolean(operandToExpression(operand.left, dialect)) &&
      Boolean(operandToExpression(operand.right, dialect))
    );
  }
  if (operand.kind === "condition") return nodeToExpression(operand.expression, dialect) !== "";
  if (operand.kind === "negated") {
    return isCompleteOperand(operand.operand, dialect) && Boolean(operandToExpression(operand.operand, dialect));
  }
  if (dialect === "crown" && operand.args.length === 0 && arityFor(operand.name, dialect).min === 0) return true;
  return operand.args.length > 0 && operand.args.every((arg) => isCompleteOperand(arg, dialect));
}

function conditionToExpression(condition: BuilderCondition, dialect: ExpressionDialect = "achieve"): string {
  const left = operandToExpression(condition.left, dialect);
  if (!left || !isCompleteOperand(condition.left, dialect)) return "";
  if (condition.operator === "isTrue") return left;
  if (condition.operator === "isFalse") return `not (${left})`;
  if (POSTFIX_OPERATORS.has(condition.operator)) return `${left} ${condition.operator}`;
  if (!condition.right || !isCompleteOperand(condition.right, dialect)) return "";
  const right = operandToExpression(condition.right, dialect);
  if (!right) return "";
  return `${left} ${condition.operator} ${right}`;
}

/** Render a group tree as a plain expression in the chosen dialect, preserving nested groups. */
export function nodeToExpression(node: BuilderNode, dialect: ExpressionDialect = "achieve"): string {
  if (node.kind === "condition") return conditionToExpression(node, dialect);
  if (node.mode === "not") {
    const inner = node.children[0] ? nodeToExpression(node.children[0], dialect) : "";
    return inner ? `not (${inner})` : "";
  }
  const parts = node.children.map((child) => nodeToExpression(child, dialect)).filter(Boolean);
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0]!;
  return `(${parts.join(node.mode === "all" ? " and " : " or ")})`;
}

function updateBuilderNode(root: BuilderGroup, id: number, updater: (node: BuilderNode) => BuilderNode): BuilderGroup {
  const visit = (node: BuilderNode): BuilderNode => {
    if (node.id === id) return updater(node);
    if (node.kind === "group") return { ...node, children: node.children.map(visit) };
    return node;
  };
  return visit(root) as BuilderGroup;
}

function appendBuilderNode(root: BuilderGroup, groupId: number, child: BuilderNode): BuilderGroup {
  return updateBuilderNode(root, groupId, (node) =>
    node.kind === "group" ? { ...node, children: [...node.children, child] } : node,
  );
}

function removeBuilderNode(root: BuilderGroup, id: number): BuilderGroup {
  const visit = (node: BuilderNode): BuilderNode => {
    if (node.kind !== "group") return node;
    return { ...node, children: node.children.filter((child) => child.id !== id).map(visit) };
  };
  return visit(root) as BuilderGroup;
}



/* -------------------------------------------------------------------------- */
/* Syntax highlighting                                                        */
/* -------------------------------------------------------------------------- */

function highlightExpression(source: string, dialect: ExpressionDialect = "achieve", tokenPaths?: Set<string>): ReactNode[] {
  const nodes: ReactNode[] = [];
  let index = 0;
  let key = 0;
  const keywords = dialect === "crown" ? CROWN_KEYWORDS : KEYWORDS;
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

function detectTrigger(text: string, cursor: number, dialect: ExpressionDialect = "achieve"): Trigger | null {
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
  const keywords = dialect === "crown" ? CROWN_KEYWORDS : KEYWORDS;
  const comparisons = dialect === "crown" ? CROWN_COMPARISON_WORDS : COMPARISON_WORDS;
  const beforeOperand = dialect === "crown" ? CROWN_WORDS_BEFORE_OPERAND : WORDS_BEFORE_OPERAND;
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
    if (lastWordBefore && (COMPARISON_WORDS.has(lastWordBefore) || ["and", "or", "not"].includes(lastWordBefore))) {
      operandContext = true;
    }
  }
  return { kind: "word", start, end: cursor, query: word, operandContext };
}

function formatEvaluation(value: unknown): string {
  if (value === undefined) return "undefined";
  if (typeof value === "string") return `"${value}"`;
  if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    rowGap: "6px",
    width: "100%",
  },
  labelRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: "8px",
    flexWrap: "wrap",
  },
  label: {
    fontSize: tokens.fontSizeBase300,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground1,
  },
  editorWrap: {
    position: "relative",
    width: "100%",
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground1,
    boxSizing: "border-box",
    ...shorthands.overflow("hidden"),
  },
  editorSurface: {
    position: "relative",
    width: "100%",
    minHeight: "78px",
  },
  mirror: {
    margin: 0,
    boxSizing: "border-box",
    width: "100%",
    minHeight: "78px",
    padding: "8px 10px",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase300,
    lineHeight: "20px",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    wordBreak: "break-word",
    pointerEvents: "none",
    color: tokens.colorNeutralForeground1,
    backgroundColor: tokens.colorNeutralBackground1,
    ...shorthands.border("0"),
  },
  textarea: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    minHeight: "78px",
    boxSizing: "border-box",
    margin: 0,
    padding: "8px 10px",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase300,
    lineHeight: "20px",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    wordBreak: "break-word",
    color: "transparent",
    WebkitTextFillColor: "transparent",
    caretColor: tokens.colorNeutralForeground1,
    backgroundColor: "transparent",
    resize: "vertical",
    outline: "none",
    ...shorthands.border("0"),
    "::selection": {
      backgroundColor: "rgba(17, 94, 163, 0.22)",
    },
  },
  tokenHighlight: {},
  autocomplete: {
    position: "absolute",
    zIndex: 10,
    top: "100%",
    left: 0,
    marginTop: "2px",
    minWidth: "320px",
    maxWidth: "min(520px, 100%)",
    maxHeight: "260px",
    overflowY: "auto",
    backgroundColor: tokens.colorNeutralBackground1,
    borderRadius: tokens.borderRadiusMedium,
    boxShadow: tokens.shadow16,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    ...shorthands.padding("4px"),
  },
  autocompleteItem: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    columnGap: "12px",
    width: "100%",
    textAlign: "left",
    backgroundColor: "transparent",
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    cursor: "pointer",
    ...shorthands.padding("6px", "8px"),
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground1,
  },
  autocompleteItemActive: {
    backgroundColor: tokens.colorNeutralBackground1Selected,
  },
  autocompleteMain: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  autocompleteLabel: {
    fontFamily: tokens.fontFamilyMonospace,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground1,
  },
  autocompleteDetail: {
    color: tokens.colorNeutralForeground3,
  },
  hintText: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
  },
  statusRow: {
    display: "flex",
    alignItems: "center",
    columnGap: "8px",
    flexWrap: "wrap",
  },
  helpPanel: {
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.padding("8px", "10px", "10px", "10px"),
    display: "flex",
    flexDirection: "column",
    rowGap: "6px",
  },
  helpHeader: {
    display: "flex",
    alignItems: "center",
    columnGap: "6px",
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase200,
    fontWeight: tokens.fontWeightSemibold,
  },
  helpTabs: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: "4px",
    rowGap: "4px",
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    marginBottom: "4px",
  },
  helpTab: {
    border: "none",
    borderBottom: "2px solid transparent",
    backgroundColor: "transparent",
    padding: "4px 8px",
    fontFamily: tokens.fontFamilyBase,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground2,
    cursor: "pointer",
  },
  helpTabSelected: {
    color: tokens.colorNeutralForeground1,
    fontWeight: tokens.fontWeightSemibold,
    borderBottomColor: tokens.colorBrandForeground1,
  },
  helpList: {
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
    maxHeight: "190px",
    overflowY: "auto",
  },
  helpTokenRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: "4px",
  },
  helpItemButton: {
    justifyContent: "flex-start",
    textAlign: "left",
    height: "auto",
    minHeight: "24px",
    whiteSpace: "normal",
    ...shorthands.padding("2px", "6px"),
  },
  helpFunctionRow: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    rowGap: "1px",
    width: "100%",
    textAlign: "left",
    backgroundColor: "transparent",
    border: `1px solid transparent`,
    borderRadius: tokens.borderRadiusMedium,
    cursor: "pointer",
    ...shorthands.padding("4px", "6px"),
    ":hover": {
      backgroundColor: tokens.colorNeutralBackground1Hover,
      border: `1px solid ${tokens.colorNeutralStroke2}`,
    },
  },
  helpCode: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorBrandForegroundLink,
  },
  builderSurface: {
    maxWidth: "940px",
    width: "min(940px, 96vw)",
  },
  builderBody: {
    display: "flex",
    flexDirection: "column",
    rowGap: "10px",
  },
  builderToolbar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: "8px",
    rowGap: "6px",
    flexWrap: "wrap",
  },
  builderScroll: {
    display: "flex",
    flexDirection: "column",
    rowGap: "10px",
    maxHeight: "48vh",
    overflowY: "auto",
    ...shorthands.padding("2px", "4px", "2px", "0"),
  },
  groupBox: {
    display: "flex",
    flexDirection: "column",
    rowGap: "8px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground1,
    ...shorthands.padding("8px", "10px", "10px", "10px"),
  },
  groupBoxNested: {
    backgroundColor: tokens.colorNeutralBackground2,
  },
  groupHeader: {
    display: "flex",
    alignItems: "center",
    columnGap: "6px",
    rowGap: "6px",
    flexWrap: "wrap",
  },
  groupMode: {
    minWidth: "220px",
    maxWidth: "280px",
  },
  groupChildren: {
    display: "flex",
    flexDirection: "column",
    rowGap: "8px",
  },
  groupEmpty: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    fontStyle: "italic",
  },
  conditionBox: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1.2fr) minmax(150px, 0.8fr) minmax(0, 1fr) auto",
    columnGap: "8px",
    rowGap: "6px",
    alignItems: "start",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground1,
    ...shorthands.padding("8px"),
  },
  operandBox: {
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
    minWidth: 0,
  },
  operandType: {
    marginBottom: "2px",
  },
  argList: {
    display: "flex",
    flexDirection: "column",
    rowGap: "6px",
    marginLeft: "4px",
    paddingLeft: "8px",
    borderLeft: `2px solid ${tokens.colorNeutralStroke2}`,
  },
  argRow: {
    display: "flex",
    flexDirection: "column",
    rowGap: "2px",
  },
  argHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: "4px",
  },
  argLabel: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase100,
  },
  builderGenerated: {
    minWidth: "260px",
  },
  builderHint: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
  },
});

function buildSuggestions(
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

function OperandEditor({
  operand,
  onChange,
  tokens,
  styles,
  label,
  depth = 0,
  dialect = "achieve",
}: {
  operand: BuilderOperand;
  onChange: (next: BuilderOperand) => void;
  tokens: FormulaToken[];
  styles: ReturnType<typeof useStyles>;
  label: string;
  depth?: number;
  dialect?: ExpressionDialect;
}) {
  const kindOptions: Array<{ value: BuilderOperand["kind"]; text: string }> = [
    { value: "identifier", text: "Identifier (field or token)" },
    { value: "value", text: "Value" },
    { value: "boolean", text: "Boolean literal (true / false)" },
    ...(depth < 4
      ? [
          { value: "function" as const, text: "Function call" },
          { value: "operation" as const, text: "Calculation" },
          { value: "condition" as const, text: "Condition (comparison or group)" },
          { value: "negated" as const, text: "Negated value (not)" },
        ]
      : []),
  ];
  const tokenOptions = tokens.map((token) => ({ value: token.path, text: `${token.label} — ${tokenSyntax(token.path, dialect)}` }));
  if (operand.kind === "identifier" && operand.path && !tokenOptions.some((option) => option.value === operand.path)) {
    tokenOptions.unshift({ value: operand.path, text: `${tokenSyntax(operand.path, dialect)} (current)` });
  }
  const functionOptions = functionsFor(dialect).map((fn) => ({
    value: fn.name,
    text: `${fn.name} — ${fn.signature}`,
    description: fn.description,
  }));

  const switchKind = (kind: BuilderOperand["kind"]) => {
    if (kind === operand.kind) return;
    if (kind === "identifier") {
      onChange({ kind: "identifier", path: operand.kind === "identifier" ? operand.path : (tokens[0]?.path ?? "") });
    } else if (kind === "value") {
      onChange({ kind: "value", value: "" });
    } else if (kind === "function") {
      const name = "count";
      const arity = arityFor(name, dialect);
      onChange({ kind: "function", name, args: Array.from({ length: arity.min }, () => blankOperand()) });
    } else if (kind === "operation") {
      onChange({
        kind: "operation",
        operator: "+",
        left: tokens[0] ? { kind: "identifier", path: tokens[0].path } : blankOperand(),
        right: blankOperand(),
      });
    } else if (kind === "condition") {
      onChange({ kind: "condition", expression: defaultCondition(tokens[0]?.path, dialect) });
    } else if (kind === "boolean") {
      onChange({ kind: "boolean", value: "true" });
    } else if (kind === "negated") {
      onChange({ kind: "negated", operand: blankOperand() });
    }
  };

  if (operand.kind === "identifier") {
    return (
      <div className={styles.operandBox}>
        <FluentSelect ariaLabel={`${label} type`} value={operand.kind} options={kindOptions} onChange={(kind) => switchKind(kind as BuilderOperand["kind"])} />
        <FluentSelect
          ariaLabel={`${label} identifier`}
          value={operand.path}
          options={tokenOptions}
          placeholder="Select an identifier"
          onChange={(path) => onChange({ kind: "identifier", path })}
        />
      </div>
    );
  }

  if (operand.kind === "value") {
    return (
      <div className={styles.operandBox}>
        <FluentSelect ariaLabel={`${label} type`} value={operand.kind} options={kindOptions} onChange={(kind) => switchKind(kind as BuilderOperand["kind"])} />
        <Input
          aria-label={`${label} value`}
          value={operand.value}
          placeholder="Text, number or true/false"
          onChange={(_event, data) => onChange({ kind: "value", value: data.value })}
        />
      </div>
    );
  }

  if (operand.kind === "boolean") {
    return (
      <div className={styles.operandBox}>
        <FluentSelect ariaLabel={`${label} type`} value={operand.kind} options={kindOptions} onChange={(kind) => switchKind(kind as BuilderOperand["kind"])} />
        <FluentSelect
          ariaLabel={`${label} boolean`}
          value={operand.value}
          options={[
            { value: "true", text: "true" },
            { value: "false", text: "false" },
          ]}
          onChange={(value) => onChange({ kind: "boolean", value: value === "false" ? "false" : "true" })}
        />
      </div>
    );
  }

  if (operand.kind === "negated") {
    return (
      <div className={styles.operandBox}>
        <FluentSelect ariaLabel={`${label} type`} value={operand.kind} options={kindOptions} onChange={(kind) => switchKind(kind as BuilderOperand["kind"])} />
        <div className={styles.argList}>
          <span className={styles.argLabel}>Negated value (not)</span>
          <OperandEditor
            operand={operand.operand}
            onChange={(inner) => onChange({ kind: "negated", operand: inner })}
            tokens={tokens}
              dialect={dialect}
            styles={styles}
            label={`${label} negated value`}
            depth={depth + 1}
          />
        </div>
      </div>
    );
  }

  if (operand.kind === "condition") {
    const resetCondition = () => onChange({ kind: "condition", expression: defaultCondition(tokens[0]?.path, dialect) });
    return (
      <div className={styles.operandBox}>
        <FluentSelect ariaLabel={`${label} type`} value={operand.kind} options={kindOptions} onChange={(kind) => switchKind(kind as BuilderOperand["kind"])} />
        <div className={styles.argList}>
          {operand.expression.kind === "group" ? (
            <GroupEditor
              group={operand.expression}
              depth={depth + 1}
              root={false}
              tokens={tokens}
              dialect={dialect}
              styles={styles}
              onChange={(expression) => onChange({ kind: "condition", expression })}
              onRemove={resetCondition}
            />
          ) : (
            <ConditionEditor
              condition={operand.expression}
              tokens={tokens}
              dialect={dialect}
              styles={styles}
              onChange={(expression) => onChange({ kind: "condition", expression })}
              onRemove={resetCondition}
            />
          )}
        </div>
      </div>
    );
  }

  if (operand.kind === "operation") {
    return (
      <div className={styles.operandBox}>
        <FluentSelect ariaLabel={`${label} type`} value={operand.kind} options={kindOptions} onChange={(kind) => switchKind(kind as BuilderOperand["kind"])} />
        <FluentSelect
          ariaLabel={`${label} calculation operator`}
          value={operand.operator}
          options={[
            { value: "+", text: "+ add" },
            { value: "-", text: "− subtract" },
            { value: "*", text: "× multiply" },
            { value: "/", text: "÷ divide" },
            { value: "%", text: "modulo" },
          ]}
          onChange={(operator) =>
            onChange({ ...operand, operator: operator as "+" | "-" | "*" | "/" | "%" })
          }
        />
        <div className={styles.argList}>
          <div className={styles.argRow}>
            <span className={styles.argLabel}>Left value</span>
            <OperandEditor
              operand={operand.left}
              onChange={(left) => onChange({ ...operand, left })}
              tokens={tokens}
              dialect={dialect}
              styles={styles}
              label={`${label} left value`}
              depth={depth + 1}
            />
          </div>
          <div className={styles.argRow}>
            <span className={styles.argLabel}>Right value</span>
            <OperandEditor
              operand={operand.right}
              onChange={(right) => onChange({ ...operand, right })}
              tokens={tokens}
              dialect={dialect}
              styles={styles}
              label={`${label} right value`}
              depth={depth + 1}
            />
          </div>
        </div>
      </div>
    );
  }

  const arity = arityFor(operand.name, dialect);
  return (
    <div className={styles.operandBox}>
      <FluentSelect ariaLabel={`${label} type`} value={operand.kind} options={kindOptions} onChange={(kind) => switchKind(kind as BuilderOperand["kind"])} />
      <FluentSelect
        ariaLabel={`${label} function`}
        value={operand.name}
        options={functionOptions}
        onChange={(name) => {
          const nextArity = arityFor(name, dialect);
          const count = Math.max(nextArity.min, Math.min(nextArity.max, operand.args.length || nextArity.min));
          onChange({
            kind: "function",
            name,
            args: Array.from({ length: count }, (_unused, index) => operand.args[index] ?? blankOperand()),
          });
        }}
      />
      <div className={styles.argList}>
        {operand.args.map((argument, index) => (
          <div className={styles.argRow} key={index}>
            <div className={styles.argHeader}>
              <span className={styles.argLabel}>Argument {index + 1}</span>
              {arity.max > arity.min && operand.args.length > arity.min ? (
                <Button
                  size="small"
                  appearance="transparent"
                  icon={<DeleteRegular />}
                  aria-label={`Remove argument ${index + 1} from ${label}`}
                  onClick={() =>
                    onChange({
                      kind: "function",
                      name: operand.name,
                      args: operand.args.filter((_arg, argIndex) => argIndex !== index),
                    })
                  }
                />
              ) : null}
            </div>
            <OperandEditor
              operand={argument}
              onChange={(next) =>
                onChange({
                  kind: "function",
                  name: operand.name,
                  args: operand.args.map((arg, argIndex) => (argIndex === index ? next : arg)),
                })
              }
              tokens={tokens}
              dialect={dialect}
              styles={styles}
              label={`${label} argument ${index + 1}`}
              depth={depth + 1}
            />
          </div>
        ))}
        {arity.max > arity.min && operand.args.length < arity.max ? (
          <div>
            <Button
              size="small"
              appearance="subtle"
              icon={<AddRegular />}
              onClick={() => onChange({ kind: "function", name: operand.name, args: [...operand.args, blankOperand()] })}
            >
              Add argument
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ConditionEditor({
  condition,
  onChange,
  onRemove,
  tokens,
  styles,
  dialect = "achieve",
}: {
  condition: BuilderCondition;
  onChange: (next: BuilderCondition) => void;
  onRemove: () => void;
  tokens: FormulaToken[];
  styles: ReturnType<typeof useStyles>;
  dialect?: ExpressionDialect;
}) {
  const booleanResult = BOOLEAN_OPERATORS.has(condition.operator);
  const postfixResult = dialect === "achieve" && POSTFIX_OPERATORS.has(condition.operator);
  return (
    <div className={styles.conditionBox} data-testid="builder-condition">
      <OperandEditor
        label="Left operand"
        operand={condition.left}
        tokens={tokens}
              dialect={dialect}
        styles={styles}
        onChange={(left) => onChange({ ...condition, left })}
      />
      <FluentSelect
        ariaLabel="Condition operator"
        value={condition.operator}
        options={builderOperatorsFor(dialect).map((operator) => ({
          value: operator.value,
          text: `${operator.label} (${operator.syntax})`,
        }))}
        onChange={(operator) =>
          onChange({
            ...condition,
            operator,
            right:
              BOOLEAN_OPERATORS.has(operator) || (dialect === "achieve" && POSTFIX_OPERATORS.has(operator))
                ? null
                : (condition.right ?? blankOperand()),
          })
        }
      />
      {booleanResult || postfixResult ? (
        <Caption1 className={styles.builderHint}>
          {postfixResult
            ? "This postfix operator tests whether the left operand is empty or non-empty."
            : "The function result itself is the condition. Use “is false” to wrap it in not (…)."}
        </Caption1>
      ) : (
        <OperandEditor
          label="Right operand"
          operand={condition.right ?? blankOperand()}
          tokens={tokens}
              dialect={dialect}
          styles={styles}
          onChange={(right) => onChange({ ...condition, right })}
        />
      )}
      <Button appearance="subtle" icon={<DeleteRegular />} aria-label="Remove condition" onClick={onRemove} />
    </div>
  );
}

function GroupEditor({
  group,
  depth,
  root,
  onChange,
  onRemove,
  tokens,
  styles,
  dialect = "achieve",
}: {
  group: BuilderGroup;
  depth: number;
  root: boolean;
  onChange: (next: BuilderGroup) => void;
  onRemove?: () => void;
  tokens: FormulaToken[];
  styles: ReturnType<typeof useStyles>;
  dialect?: ExpressionDialect;
}) {
  const firstToken = tokens[0]?.path;
  const conditionChildren = group.mode === "not" ? group.children.slice(0, 1) : group.children;
  return (
    <div
      className={`${styles.groupBox} ${depth > 0 ? styles.groupBoxNested : ""}`}
      data-testid="builder-group"
      data-depth={depth}
      style={{ marginLeft: depth > 0 ? 14 : 0 }}
    >
      <div className={styles.groupHeader}>
        <div className={styles.groupMode}>
          <FluentSelect
            ariaLabel="Group match mode"
            value={group.mode}
            options={[
              { value: "all", text: "All conditions (and)" },
              { value: "any", text: "Any condition (or)" },
              { value: "not", text: "Negated (not)" },
            ]}
            onChange={(mode) => {
              const nextMode = mode as "all" | "any" | "not";
              if (nextMode === "not") {
                onChange({
                  ...group,
                  mode: "not",
                  children: group.children.length > 0 ? [group.children[0]!] : [defaultCondition(firstToken, dialect)],
                });
              } else {
                onChange({ ...group, mode: nextMode });
              }
            }}
          />
        </div>
        {group.mode !== "not" ? (
          <>
            <Button
              size="small"
              appearance="outline"
              icon={<AddRegular />}
              onClick={() => onChange({ ...group, children: [...group.children, defaultCondition(firstToken, dialect)] })}
            >
              Add condition
            </Button>
            <Button
              size="small"
              appearance="outline"
              icon={<AddRegular />}
              onClick={() =>
                onChange({
                  ...group,
                  children: [
                    ...group.children,
                    blankGroup("all", [defaultCondition(firstToken, dialect)]),
                  ],
                })
              }
            >
              Add nested group
            </Button>
          </>
        ) : (
          <Caption1 className={styles.builderHint}>Negates the single condition or nested group below.</Caption1>
        )}
        {!root && onRemove ? (
          <Button size="small" appearance="subtle" icon={<DeleteRegular />} onClick={onRemove}>
            Remove group
          </Button>
        ) : null}
      </div>
      {conditionChildren.length === 0 ? (
        <span className={styles.groupEmpty}>No conditions yet. Use “Add condition” or “Add nested group”.</span>
      ) : (
        <div className={styles.groupChildren}>
          {conditionChildren.map((child) =>
            child.kind === "group" ? (
              <GroupEditor
                key={child.id}
                group={child}
                depth={depth + 1}
                root={false}
                tokens={tokens}
              dialect={dialect}
                styles={styles}
                onChange={(next) =>
                  onChange({ ...group, children: group.children.map((candidate) => (candidate.id === child.id ? next : candidate)) })
                }
                onRemove={() => onChange({ ...group, children: group.children.filter((candidate) => candidate.id !== child.id) })}
              />
            ) : (
              <ConditionEditor
                key={child.id}
                condition={child}
                tokens={tokens}
              dialect={dialect}
                styles={styles}
                onChange={(next) =>
                  onChange({ ...group, children: group.children.map((candidate) => (candidate.id === child.id ? next : candidate)) })
                }
                onRemove={() => onChange({ ...group, children: group.children.filter((candidate) => candidate.id !== child.id) })}
              />
            ),
          )}
        </div>
      )}
    </div>
  );
}

export function ExpressionEditor({
  label,
  value,
  onChange,
  tokens: tokenList,
  helpText,
  evaluateToken,
  dialect = "achieve",
}: ExpressionEditorProps) {
  const styles = useStyles();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mirrorRef = useRef<HTMLPreElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const selectionRef = useRef({ start: value.length, end: value.length });
  const blurTimer = useRef<number | null>(null);

  const [trigger, setTrigger] = useState<Trigger | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [helpTab, setHelpTab] = useState<"fields" | "functions" | "operators" | "examples">("fields");

  // Visual builder state
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderRoot, setBuilderRoot] = useState<BuilderGroup>(() => blankGroup());
  const [builderUnsupported, setBuilderUnsupported] = useState(false);

  const suggestions = useMemo(() => buildSuggestions(tokenList, trigger, dialect), [tokenList, trigger, dialect]);
  const compiled = useMemo(() => {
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
  }, [value, dialect]);
  const evaluated = useMemo(() => {
    if (!compiled.ast || !evaluateToken) return null;
    try {
      const result =
        dialect === "crown"
          ? evaluateCrownFormula(value, { resolve: (path) => evaluateToken(path) })
          : evaluateExpression(compiled.ast as ExpressionNode, { resolveToken: evaluateToken });
      return { ok: true as const, value: result };
    } catch (error) {
      return { ok: false as const, message: error instanceof Error ? error.message : String(error) };
    }
  }, [compiled, evaluateToken, dialect, value]);
  const functions = functionsFor(dialect);
  const operators = operatorsFor(dialect);
  const examples = dialect === "crown" ? CROWN_EXAMPLES : HELP_EXAMPLES;
  const tokenPaths = useMemo(() => new Set(tokenList.map((token) => token.path)), [tokenList]);

  useEffect(() => {
    if (pendingCaret.current !== null) {
      const caret = pendingCaret.current;
      pendingCaret.current = null;
      const textarea = textareaRef.current;
      if (textarea) {
        textarea.focus();
        textarea.setSelectionRange(caret, caret);
        selectionRef.current = { start: caret, end: caret };
        syncScroll();
      }
    }
  }, [value]);

  useEffect(() => {
    setActiveIndex(0);
  }, [trigger?.kind, trigger?.start, trigger?.query]);

  useEffect(
    () => () => {
      if (blurTimer.current !== null) window.clearTimeout(blurTimer.current);
    },
    [],
  );

  // Fluent's modal focus trap leaves hidden <i data-tabster-dummy> sentinels in
  // the body after the visual-builder dialog closes; remove them once closed so
  // they are not left as focusable aria-hidden elements.
  useEffect(() => {
    if (builderOpen) return;
    document.querySelectorAll("i[data-tabster-dummy]").forEach((node) => node.remove());
  }, [builderOpen]);

  const syncScroll = () => {
    const textarea = textareaRef.current;
    const mirror = mirrorRef.current;
    if (!textarea || !mirror) return;
    mirror.scrollTop = textarea.scrollTop;
    mirror.scrollLeft = textarea.scrollLeft;
  };

  const updateAutocomplete = (nextValue: string, cursor: number) => {
    const textarea = textareaRef.current;
    if (textarea && document.activeElement === textarea) {
      setTrigger(detectTrigger(nextValue, cursor, dialect));
    }
  };

  const handleValueChange = (nextValue: string, cursor: number, options: { openAutocomplete?: boolean } = {}) => {
    selectionRef.current = { start: cursor, end: cursor };
    onChange(nextValue);
    if (options.openAutocomplete === false) setTrigger(null);
    else window.setTimeout(() => updateAutocomplete(nextValue, cursor), 0);
  };

  const replaceRange = (start: number, end: number, insert: string, focus = true) => {
    const nextValue = value.slice(0, start) + insert + value.slice(end);
    const caret = start + insert.length;
    pendingCaret.current = focus ? caret : null;
    selectionRef.current = { start: caret, end: caret };
    setTrigger(null);
    onChange(nextValue);
  };

  const acceptSuggestion = (suggestion: Suggestion) => {
    if (!trigger) return;
    replaceRange(trigger.start, trigger.end, suggestion.insert);
  };

  const insertAtCaret = (snippet: string) => {
    const textarea = textareaRef.current;
    const start = textarea ? textarea.selectionStart : selectionRef.current.start;
    const end = textarea ? textarea.selectionEnd : selectionRef.current.end;
    const boundedStart = Math.max(0, Math.min(start, value.length));
    const boundedEnd = Math.max(boundedStart, Math.min(end, value.length));
    replaceRange(boundedStart, boundedEnd, snippet);
  };

  const handleScroll = () => syncScroll();
  const handleSelect = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const cursor = textarea.selectionStart;
    selectionRef.current = { start: textarea.selectionStart, end: textarea.selectionEnd };
    if (document.activeElement === textarea) setTrigger(detectTrigger(textarea.value, cursor, dialect));
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((index) => (index + 1) % suggestions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((index) => (index - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        acceptSuggestion(suggestions[activeIndex] ?? suggestions[0]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setTrigger(null);
        return;
      }
    }
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      setTrigger(null);
      (event.currentTarget as HTMLTextAreaElement).blur();
    }
  };

  const openBuilder = () => {
    const parsed = parseForBuilder(value, tokenList[0]?.path, dialect);
    setBuilderRoot(parsed.root);
    setBuilderUnsupported(!parsed.supported);
    setBuilderOpen(true);
  };

  const applyBuilder = () => {
    const next = nodeToExpression(builderRoot, dialect);
    pendingCaret.current = next.length;
    setBuilderOpen(false);
    setTrigger(null);
    onChange(next);
  };

  return (
    <div className={styles.root}>
      <div className={styles.labelRow}>
        <span className={styles.label}>{label}</span>
        <Button
          size="small"
          appearance="subtle"
          icon={<MathFormulaRegular />}
          onClick={openBuilder}
          aria-label={`Open visual builder for ${label}`}
        >
          Visual builder
        </Button>
      </div>

      <div className={styles.editorWrap}>
        <div className={styles.editorSurface}>
          <pre ref={mirrorRef} className={styles.mirror} aria-hidden="true">
            {highlightExpression(value, dialect, tokenPaths)}
          </pre>
          <textarea
            ref={textareaRef}
            className={styles.textarea}
            aria-label={`${label} formula`}
            value={value}
            placeholder={dialect === "crown" ? "status == 'open' and amount > 100" : "{field} is 'value'"}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            wrap="soft"
            onChange={(event) => {
              const nextValue = event.currentTarget.value;
              const cursor = event.currentTarget.selectionStart ?? nextValue.length;
              handleValueChange(nextValue, cursor);
            }}
            onKeyDown={handleKeyDown}
            onKeyUp={handleSelect}
            onClick={handleSelect}
            onSelect={handleSelect}
            onScroll={handleScroll}
            onBlur={() => {
              const textarea = textareaRef.current;
              if (textarea) selectionRef.current = { start: textarea.selectionStart, end: textarea.selectionEnd };
              blurTimer.current = window.setTimeout(() => setTrigger(null), 150);
            }}
            onFocus={() => {
              if (blurTimer.current !== null) window.clearTimeout(blurTimer.current);
            }}
          />
        </div>
        {suggestions.length > 0 ? (
          <div className={styles.autocomplete} role="listbox" aria-label={`${label} suggestions`}>
            {suggestions.map((suggestion, index) => (
              <button
                key={suggestion.id}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                className={`${styles.autocompleteItem} ${index === activeIndex ? styles.autocompleteItemActive : ""}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  acceptSuggestion(suggestion);
                }}
                onMouseEnter={() => setActiveIndex(index)}
              >
                <span className={styles.autocompleteMain}>
                  <span className={styles.autocompleteLabel}>{suggestion.label}</span>
                  <span className={styles.autocompleteDetail}>{suggestion.detail}</span>
                </span>
                <Badge size="small" appearance="tint" color={suggestion.kind === "operator" ? "informative" : "brand"}>
                  {suggestion.kind}
                </Badge>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {helpText ? <Caption1 className={styles.hintText}>{helpText}</Caption1> : null}

      <div className={styles.statusRow}>
        {value.trim() === "" ? (
          <Caption1 className={styles.hintText}>Empty expression — leave blank to disable this rule.</Caption1>
        ) : compiled.error ? (
          <>
            <ErrorCircleRegular color={tokens.colorPaletteRedForeground1} />
            <Caption1>{compiled.error.message.replace(/ in ".*"$/, "")}</Caption1>
          </>
        ) : (
          <>
            <CheckmarkCircleRegular color={tokens.colorPaletteGreenForeground1} />
            <Caption1>Valid expression</Caption1>
            {evaluated?.ok ? (
              <Badge appearance="tint" color="informative" size="small">
                Currently: {formatEvaluation(evaluated.value)}
              </Badge>
            ) : null}
          </>
        )}
      </div>

      <div className={styles.helpPanel}>
        <div className={styles.helpHeader}>
          <LightbulbRegular />
          <span>Formula help</span>
          {compiled.ast ? (
            <>
              <Badge size="small" appearance="outline" color="informative">
                {compiled.functions.length} {compiled.functions.length === 1 ? "function" : "functions"}
              </Badge>
              <Badge size="small" appearance="outline" color="informative">
                {compiled.tokens.length} {compiled.tokens.length === 1 ? "token" : "tokens"}
              </Badge>
            </>
          ) : null}
        </div>
        <div role="tablist" aria-label={`${label} formula help`} className={styles.helpTabs}>
          {([["fields", "Fields & tokens"], ["functions", "Functions"], ["operators", "Operators"], ["examples", "Examples"]] as const).map(([value, text]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={helpTab === value}
              className={`${styles.helpTab}${helpTab === value ? ` ${styles.helpTabSelected}` : ""}`}
              onClick={() => setHelpTab(value)}
            >
              {text}
            </button>
          ))}
        </div>

        {helpTab === "fields" ? (
          <div className={styles.helpTokenRow}>
            {tokenList.length === 0 ? (
              <Caption1>No fields are defined in this form yet.</Caption1>
            ) : (
              tokenList.slice(0, 36).map((token) => (
                <Button
                  key={token.path}
                  size="small"
                  appearance="subtle"
                  className={styles.helpItemButton}
                  title={token.label}
                  onClick={() => insertAtCaret(tokenSyntax(token.path, dialect))}
                >
                  {tokenSyntax(token.path, dialect)}
                </Button>
              ))
            )}
          </div>
        ) : null}

        {helpTab === "functions" ? (
          <div className={styles.helpList}>
            {functions.map((fn) => (
              <button
                key={fn.name}
                type="button"
                className={styles.helpFunctionRow}
                onClick={() => insertAtCaret(`${fn.name}(`)}
                title={`Insert ${fn.signature}`}
              >
                <span className={styles.helpCode}>{fn.signature}</span>
                <Caption1>{fn.description}</Caption1>
              </button>
            ))}
          </div>
        ) : null}

        {helpTab === "operators" ? (
          <div className={styles.helpList}>
            {operators.map((operator) => (
              <button
                key={operator.symbol}
                type="button"
                className={styles.helpFunctionRow}
                onClick={() => insertAtCaret(` ${operator.symbol} `)}
                title={`Insert ${operator.symbol}`}
              >
                <span className={styles.helpCode}>{operator.symbol}</span>
                <Caption1>{operator.meaning}</Caption1>
              </button>
            ))}
          </div>
        ) : null}

        {helpTab === "examples" ? (
          <div className={styles.helpList}>
            {examples.map((example) => (
              <button
                key={example}
                type="button"
                className={styles.helpFunctionRow}
                onClick={() => insertAtCaret(example)}
                title="Insert this example at the cursor"
              >
                <span className={styles.helpCode}>{example}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {builderOpen ? (
        <Dialog open onOpenChange={(_event, data) => setBuilderOpen(data.open)}>
          <DialogSurface className={styles.builderSurface}>
            <DialogBody>
              <DialogTitle>Visual expression builder — {label}</DialogTitle>
              <DialogContent className={styles.builderBody}>
                {builderUnsupported ? (
                  <MessageBar intent="warning">
                    <MessageBarBody>
                      <MessageBarTitle>This expression uses syntax outside the visual builder</MessageBarTitle>
                      The visual builder edits comparisons, nested and/or groups and function calls with identifiers and
                      values. The existing expression could not be represented fully. Applying the builder will replace
                      it; cancel to keep the original.
                    </MessageBarBody>
                  </MessageBar>
                ) : null}
  
                <div className={styles.builderToolbar}>
                  <Caption1 className={styles.builderHint}>
                    Build nested groups with and/or. Each operand can be an identifier, a value or a function call.
                  </Caption1>
                </div>
  
                <div className={styles.builderScroll} data-testid="builder-scroll">
                  <GroupEditor
                    group={builderRoot}
                    depth={0}
                    root
                    tokens={tokenList}
                    dialect={dialect}
                    styles={styles}
                    onChange={setBuilderRoot}
                  />
                </div>
  
                <Field
                  label="Generated expression"
                  hint={
                    dialect === "crown"
                      ? "Outer brackets are added automatically. Numbers are written as numbers; text is quoted."
                      : "Text values are wrapped in quotes automatically."
                  }
                >
                  <Input readOnly aria-label="Generated expression" value={nodeToExpression(builderRoot, dialect)} />
                </Field>
                <Caption1 className={styles.builderHint}>
                  {dialect === "crown"
                    ? "The builder writes Crown Expression, including nested groups and function calls. You can refine it further in the code editor after applying."
                    : "The builder writes plain AchieveForms syntax, including nested groups and function calls. You can refine it further in the code editor after applying."}
                </Caption1>
              </DialogContent>
              <DialogActions>
                <Button appearance="secondary" onClick={() => setBuilderOpen(false)}>
                  Cancel
                </Button>
                <Button appearance="primary" onClick={applyBuilder}>
                  Apply expression
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      ) : null}
    </div>
  );
}
