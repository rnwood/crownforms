import type { ExpressionContext } from "./types";
import {
  compareRelational,
  containsValue,
  flattenArgs,
  isTruthy,
  numericArray,
  parseDateValue,
  regexFromAchievePattern,
  toComparableString,
  toFiniteNumber,
} from "./helpers";

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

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
  ms: "milliseconds",
  mis: "milliseconds",
  millisecond: "milliseconds",
  milliseconds: "milliseconds",
};

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

function formatDate(date: Date, format: string): string {
  const bstOffset = format.includes("BST");
  const working = bstOffset ? new Date(date.getTime() + 3_600_000) : date;
  const year = working.getUTCFullYear();
  const month = working.getUTCMonth();
  const day = working.getUTCDate();
  const hours = working.getUTCHours();
  const minutes = working.getUTCMinutes();
  const seconds = working.getUTCSeconds();
  const millis = working.getUTCMilliseconds();
  const weekday = working.getUTCDay();
  const hour12 = hours % 12 || 12;
  const cleaned = format.replace(/BST/g, "");
  const token = /yyyy|yy|MMMM|MMM|MM|M|dddd|ddd|dd|d|HH|H|hh|h|mm|m|ss|s|SSS|tt|t/g;
  return cleaned.replace(token, (part) => {
    switch (part) {
      case "yyyy":
        return String(year);
      case "yy":
        return pad(year % 100);
      case "MMMM":
        return MONTH_NAMES[month] ?? "";
      case "MMM":
        return (MONTH_NAMES[month] ?? "").slice(0, 3);
      case "MM":
        return pad(month + 1);
      case "M":
        return String(month + 1);
      case "dddd":
        return DAY_NAMES[weekday] ?? "";
      case "ddd":
        return (DAY_NAMES[weekday] ?? "").slice(0, 3);
      case "dd":
        return pad(day);
      case "d":
        return String(day);
      case "HH":
        return pad(hours);
      case "H":
        return String(hours);
      case "hh":
        return pad(hour12);
      case "h":
        return String(hour12);
      case "mm":
        return pad(minutes);
      case "m":
        return String(minutes);
      case "ss":
        return pad(seconds);
      case "s":
        return String(seconds);
      case "SSS":
        return pad(millis, 3);
      case "tt":
        return hours < 12 ? "AM" : "PM";
      case "t":
        return hours < 12 ? "A" : "P";
      default:
        return part;
    }
  });
}

function fixedNumberText(value: unknown, places: number): string {
  const number = toFiniteNumber(value) ?? 0;
  const digits = Math.max(0, Math.trunc(places));
  const factor = 10 ** digits;
  const rounded = Math.round(number * factor) / factor;
  return rounded.toFixed(digits);
}

function roundUsingExponent(value: unknown, places: unknown): number {
  const number = toFiniteNumber(value) ?? 0;
  if (number === 0) return 0;
  const digits = Math.trunc(toFiniteNumber(places) ?? 0);
  const rounded = Number(`${Math.round(Number(`${number}e${digits}`))}e-${digits}`);
  return Number.isFinite(rounded) ? rounded : 0;
}

function isoWeekNumber(date: Date): number {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(target.getUTCFullYear(), 0, 1);
  return Math.ceil(((target.getTime() - yearStart) / 86_400_000 + 1) / 7);
}

function dateDayOfYear(date: Date): number {
  const start = Date.UTC(date.getUTCFullYear(), 0, 1);
  return Math.floor((date.getTime() - start) / 86_400_000) + 1;
}

function daysInMonthUtc(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function addMonthsToDate(date: Date, months: number): Date {
  const amount = Math.trunc(months);
  const total = date.getUTCFullYear() * 12 + date.getUTCMonth() + amount;
  const year = Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const day = Math.min(date.getUTCDate(), daysInMonthUtc(year, month));
  return new Date(
    Date.UTC(
      year,
      month,
      day,
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  );
}

function wholeMonthsBetween(from: Date, to: Date): number {
  let months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
  const anchor = addMonthsToDate(from, months);
  if (months > 0 && to.getTime() < anchor.getTime()) months -= 1;
  else if (months < 0 && to.getTime() > anchor.getTime()) months += 1;
  return months;
}

function wholeYearsBetween(from: Date, to: Date): number {
  let years = to.getUTCFullYear() - from.getUTCFullYear();
  const anchor = addMonthsToDate(from, years * 12);
  if (years > 0 && to.getTime() < anchor.getTime()) years -= 1;
  else if (years < 0 && to.getTime() > anchor.getTime()) years += 1;
  return years;
}

function isDateOnlyInput(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const text = value.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) || /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(text);
}

function formatDateResult(date: Date, dateOnly: boolean): string {
  if (dateOnly) return formatDate(date, "yyyy-MM-dd");
  const base = formatDate(date, "yyyy-MM-ddTHH:mm:ss");
  const millis = date.getUTCMilliseconds();
  return millis ? `${base}.${String(millis).padStart(3, "0")}` : base;
}

function addWorkdaysToDate(date: Date, amount: number): Date {
  const count = Math.trunc(amount);
  if (count === 0) return new Date(date.getTime());
  const step = count > 0 ? 1 : -1;
  let remaining = Math.abs(count);
  const result = new Date(date.getTime());
  while (remaining > 0) {
    result.setUTCDate(result.getUTCDate() + step);
    const weekday = result.getUTCDay();
    if (weekday !== 0 && weekday !== 6) remaining -= 1;
  }
  return result;
}

function applyDateUnit(date: Date, amount: number, unit: string): Date | null {
  switch (unit) {
    case "milliseconds":
      return new Date(date.getTime() + amount);
    case "seconds":
      return new Date(date.getTime() + amount * 1000);
    case "minutes":
      return new Date(date.getTime() + amount * 60_000);
    case "hours":
      return new Date(date.getTime() + amount * 3_600_000);
    case "days":
      return new Date(date.getTime() + amount * 86_400_000);
    case "weeks":
      return new Date(date.getTime() + amount * 604_800_000);
    case "workdays":
      return addWorkdaysToDate(date, amount);
    case "workweeks":
      return addWorkdaysToDate(date, amount * 7);
    case "months":
      return addMonthsToDate(date, amount);
    case "years":
      return addMonthsToDate(date, Math.trunc(amount) * 12);
    default:
      return null;
  }
}

function addDateValue(args: unknown[], unit: string): string {
  const date = parseDateValue(args[0]);
  if (!date) return "";
  const amount = toFiniteNumber(args[1]);
  if (amount === null) return "";
  const result = applyDateUnit(date, amount, unit);
  if (!result) return "";
  const timeUnit = unit === "milliseconds" || unit === "seconds" || unit === "minutes" || unit === "hours";
  return formatDateResult(result, isDateOnlyInput(args[0]) && !timeUnit);
}

function canonicalUnit(input: unknown, timeOnly: boolean): string {
  const raw = toComparableString(input).trim().toLowerCase();
  if (timeOnly) return TIME_UNIT_ALIASES[raw] ?? DATE_UNIT_ALIASES[raw] ?? raw;
  return DATE_UNIT_ALIASES[raw] ?? raw;
}

function isKnownUnit(input: unknown, timeOnly: boolean): boolean {
  const raw = toComparableString(input).trim().toLowerCase();
  if (timeOnly) return Boolean(TIME_UNIT_ALIASES[raw] || DATE_UNIT_ALIASES[raw]);
  return Boolean(DATE_UNIT_ALIASES[raw]);
}

function dateDiffValue(from: Date, to: Date, unitInput: string): number | undefined {
  const ms = to.getTime() - from.getTime();
  switch (unitInput.toLowerCase()) {
    case "milliseconds":
      return Math.trunc(ms);
    case "seconds":
      return Math.trunc(ms / 1000);
    case "minutes":
      return Math.trunc(ms / 60_000);
    case "hours":
      return Math.trunc(ms / 3_600_000);
    case "days":
      return Math.trunc(ms / 86_400_000);
    case "weeks":
      return Math.trunc(ms / 604_800_000);
    case "months":
      return (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
    case "years":
      return to.getUTCFullYear() - from.getUTCFullYear();
    case "fullmonths":
      return wholeMonthsBetween(from, to);
    case "fullyears":
      return wholeYearsBetween(from, to);
    default:
      return Math.trunc(ms / 86_400_000);
  }
}

function formatPlaceholderTemplate(template: string, values: unknown[]): string {
  return template.replace(/\{(\d+)\}/g, (match, index: string) => {
    const value = values[Number(index)];
    return value === undefined ? match : toComparableString(value);
  });
}

function listItems(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === null || value === undefined ? [] : [value];
}

function tokenForPath(context: ExpressionContext | undefined, path: string, suffixes: string[]): unknown {
  if (!context || !path) return undefined;
  for (const suffix of suffixes) {
    const value = context.resolveToken(`${path}:${suffix}`);
    if (value !== undefined && value !== null && toComparableString(value).trim() !== "") return value;
  }
  return undefined;
}

/** Text conversion matching Crown Expression's `toText` for list helpers. */
function listText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(listText).join(", ");
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function listValuesEqual(a: unknown, b: unknown): boolean {
  const left = a === undefined ? null : a;
  const right = b === undefined ? null : b;
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => listValuesEqual(item, right[index]));
  }
  if (typeof left === "object" && typeof right === "object") {
    try {
      return JSON.stringify(left) === JSON.stringify(right);
    } catch {
      return false;
    }
  }
  return false;
}

function listIsEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

const PREDICATE_OPERATORS = new Set([
  "==",
  "=",
  "!=",
  ">",
  ">=",
  "<",
  "<=",
  "contains",
  "icontains",
  "matches",
  "in",
  "notin",
  "empty",
  "notEmpty",
]);

const UNARY_PREDICATE_OPERATORS = new Set(["empty", "notEmpty"]);

function isPredicateOperator(value: unknown): boolean {
  return typeof value === "string" && PREDICATE_OPERATORS.has(value);
}

/** Numeric parsing matching Crown Expression's `toNumber` for list helpers. */
function listNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

interface ListPredicate {
  field: unknown;
  op: string;
  expected: unknown;
}

function parseListPredicate(args: unknown[]): ListPredicate {
  const rest = args.slice(1);
  if (rest.length >= 3) {
    return { field: rest[0], op: listText(rest[1]).trim(), expected: rest[2] };
  }
  if (rest.length === 2) {
    if (isPredicateOperator(rest[0])) {
      return { field: null, op: listText(rest[0]).trim(), expected: rest[1] };
    }
    if (typeof rest[1] === "string" && UNARY_PREDICATE_OPERATORS.has(rest[1].trim())) {
      return { field: rest[0], op: rest[1].trim(), expected: undefined };
    }
    return { field: rest[0], op: "==", expected: rest[1] };
  }
  if (rest.length === 1) {
    if (isPredicateOperator(rest[0])) {
      return { field: null, op: listText(rest[0]).trim(), expected: undefined };
    }
    return { field: null, op: "==", expected: rest[0] };
  }
  return { field: null, op: "==", expected: undefined };
}

function listFieldFor(item: unknown, field: unknown): unknown {
  if (field === null || field === undefined) return item;
  const path = listText(field);
  if (path === "") return item;
  if (item === null || item === undefined || typeof item !== "object" || Array.isArray(item)) return item;
  let current: unknown = item;
  for (const segment of path.split(".")) {
    if (current && typeof current === "object" && segment in (current as Record<string, unknown>)) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

function matchesListPredicate(value: unknown, op: string, expected: unknown): boolean {
  switch (op) {
    case "==":
    case "=":
      return listValuesEqual(value, expected);
    case "!=":
      return !listValuesEqual(value, expected);
    case ">":
      return compareRelational(value, expected, ">");
    case ">=":
      return compareRelational(value, expected, ">=");
    case "<":
      return compareRelational(value, expected, "<");
    case "<=":
      return compareRelational(value, expected, "<=");
    case "contains":
      return containsValue(value, expected, false);
    case "icontains":
      return containsValue(value, expected, true);
    case "matches": {
      if (value === null || value === undefined) return false;
      try {
        return regexFromAchievePattern(toComparableString(expected)).test(toComparableString(value));
      } catch {
        return false;
      }
    }
    case "in":
    case "notin": {
      const list = Array.isArray(expected)
        ? expected
        : toComparableString(expected)
            .split(",")
            .map((part) => part.trim());
      const found = list.some((item) => listValuesEqual(value, item));
      return op === "in" ? found : !found;
    }
    case "empty":
      return listIsEmpty(value);
    case "notEmpty":
      return !listIsEmpty(value);
    default:
      return false;
  }
}

function itemMatchesListPredicate(item: unknown, predicate: ListPredicate): boolean {
  return matchesListPredicate(listFieldFor(item, predicate.field), predicate.op, predicate.expected);
}

function sortDirection(value: unknown): "asc" | "desc" | null {
  if (typeof value !== "string") return null;
  const direction = value.trim().toLowerCase();
  if (direction === "asc" || direction === "ascending") return "asc";
  if (direction === "desc" || direction === "descending") return "desc";
  return null;
}

function compareListValues(left: unknown, right: unknown): number {
  const leftNumber = listNumber(left);
  const rightNumber = listNumber(right);
  if (leftNumber !== null && rightNumber !== null) {
    return leftNumber === rightNumber ? 0 : leftNumber < rightNumber ? -1 : 1;
  }
  const leftDate = parseDateValue(left)?.getTime() ?? null;
  const rightDate = parseDateValue(right)?.getTime() ?? null;
  if (leftDate !== null && rightDate !== null) {
    return leftDate === rightDate ? 0 : leftDate < rightDate ? -1 : 1;
  }
  const comparison = listText(left).toLowerCase().localeCompare(listText(right).toLowerCase());
  return comparison === 0 ? 0 : comparison < 0 ? -1 : 1;
}



/** Built-in spreadsheet-style functions, excluding the lazy `if`/`and`/`or`/`any`/`not` forms. */
export function evaluateBuiltinFunction(
  name: string,
  args: unknown[],
  context?: ExpressionContext,
): unknown {
  switch (name) {
    case "count": {
      const value = args[0];
      if (Array.isArray(value)) return value.length;
      if (value === null || value === undefined || value === "") return 0;
      if (typeof value === "object") return Object.keys(value).length;
      return 1;
    }
    case "length":
      return args.reduce<number>((total, value) => {
        if (Array.isArray(value)) return total + value.length;
        if (typeof value === "string") return total + value.length;
        return total;
      }, 0);
    case "trim":
      return toComparableString(args[0]).trim();
    case "lowerstr":
    case "tolowercase":
      return toComparableString(args[0]).toLowerCase();
    case "upperstr":
    case "touppercase":
      return toComparableString(args[0]).toUpperCase();
    case "ucfirst": {
      const text = toComparableString(args[0]);
      return text.charAt(0).toUpperCase() + text.slice(1);
    }
    case "number": {
      const value = toFiniteNumber(args[0]);
      return value === null ? 0 : value;
    }
    case "text":
    case "string":
      return toComparableString(args[0]);
    case "boolean":
      return isTruthy(args[0]);
    case "startswith":
      return toComparableString(args[0]).startsWith(toComparableString(args[1]));
    case "endswith":
      return toComparableString(args[0]).endsWith(toComparableString(args[1]));
    case "concat":
      return flattenArgs(args).map(toComparableString).join("");
    case "sum":
    case "total":
      return numericArray(args).reduce((total, value) => total + value, 0);
    case "avg": {
      const values = numericArray(args);
      return values.length === 0 ? 0 : values.reduce((total, value) => total + value, 0) / values.length;
    }
    case "round": {
      const value = toFiniteNumber(args[0]);
      if (value === null) return undefined;
      const places = toFiniteNumber(args[1]) ?? 0;
      const factor = 10 ** places;
      return Math.round((value + Number.EPSILON) * factor) / factor;
    }
    case "floor": {
      const value = toFiniteNumber(args[0]);
      if (value === null) return undefined;
      const factor = 10 ** (toFiniteNumber(args[1]) ?? 0);
      return Math.floor(value * factor) / factor;
    }
    case "ceil": {
      const value = toFiniteNumber(args[0]);
      if (value === null) return undefined;
      const factor = 10 ** (toFiniteNumber(args[1]) ?? 0);
      return Math.ceil(value * factor) / factor;
    }
    case "abs": {
      const value = toFiniteNumber(args[0]);
      return value === null ? undefined : Math.abs(value);
    }
    case "min": {
      const values = numericArray(args);
      return values.length ? Math.min(...values) : undefined;
    }
    case "max": {
      const values = numericArray(args);
      return values.length ? Math.max(...values) : undefined;
    }
    case "substr": {
      const text = toComparableString(args[0]);
      const start = Math.trunc(toFiniteNumber(args[1]) ?? 0);
      const length = toFiniteNumber(args[2]);
      return length === null ? text.substring(start) : text.substring(start, start + Math.trunc(length));
    }
    case "substring": {
      const text = toComparableString(args[0]);
      const start = Math.trunc(toFiniteNumber(args[1]) ?? 0);
      const end = toFiniteNumber(args[2]);
      return end === null ? text.substring(start) : text.substring(start, Math.trunc(end));
    }
    case "replaceall":
      return toComparableString(args[0])
        .split(toComparableString(args[1]))
        .join(toComparableString(args[2]));
    case "replace": {
      const pattern = toComparableString(args[1]);
      const replacement = toComparableString(args[2]);
      try {
        return toComparableString(args[0]).replace(new RegExp(pattern, "g"), replacement);
      } catch {
        return toComparableString(args[0]).split(pattern).join(replacement);
      }
    }
    case "dayname": {
      const date = parseDateValue(args[0]);
      return date
        ? new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: "UTC" }).format(date)
        : "";
    }
    case "monthname": {
      const date = parseDateValue(args[0]);
      return date ? MONTH_NAMES[date.getUTCMonth()] ?? "" : "";
    }
    case "getday": {
      const date = parseDateValue(args[0]);
      return date ? date.getUTCDate() : null;
    }
    case "getweek": {
      const date = parseDateValue(args[0]);
      return date ? Math.ceil(date.getUTCDate() / 7) : null;
    }
    case "getmonth": {
      const date = parseDateValue(args[0]);
      return date ? date.getUTCMonth() + 1 : null;
    }
    case "getyear": {
      const date = parseDateValue(args[0]);
      return date ? date.getUTCFullYear() : null;
    }
    case "dayofweek": {
      const date = parseDateValue(args[0]);
      return date ? date.getUTCDay() + 1 : null;
    }
    case "dayofyear": {
      const date = parseDateValue(args[0]);
      return date ? dateDayOfYear(date) : null;
    }
    case "weekofyear": {
      const date = parseDateValue(args[0]);
      return date ? isoWeekNumber(date) : null;
    }
    case "dow": {
      const date = parseDateValue(args[0]);
      return date ? date.getUTCDay() : null;
    }
    case "isleapyear": {
      const date = parseDateValue(args[0]);
      const year = date ? date.getUTCFullYear() : toFiniteNumber(args[0]);
      if (year === null) return 0;
      const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      return leap ? 1 : 0;
    }
    case "tocamelcase": {
      const value = toComparableString(args[0])
        .replace(/\s+([^\s])/g, (_match, character: string) => character.toUpperCase())
        .replace(/^[A-Z]/, (character) => character.toLowerCase());
      return value;
    }
    case "fromcamelcase": {
      let value = toComparableString(args[0]).replace(/([A-Z])/g, " $1");
      if (isTruthy(args[1])) value = value.charAt(0).toUpperCase() + value.slice(1);
      return value;
    }
    case "tounderscore": {
      return toComparableString(args[0])
        .replace(/\s+/g, "_")
        .replace(/^[A-Z]/, (character) => character.toLowerCase());
    }
    case "fromunderscore": {
      let value = toComparableString(args[0]).replace(/_/g, " ");
      if (isTruthy(args[1])) value = value.charAt(0).toUpperCase() + value.slice(1);
      return value;
    }
    case "pad": {
      const raw = toComparableString(args[0]);
      const fill = raw === "" ? "*" : raw;
      const count = Math.max(Math.trunc(toFiniteNumber(args[1]) ?? 0), 0);
      return fill.repeat(count);
    }
    case "n":
      return fixedNumberText(args[0], 2);
    case "decimal":
      return fixedNumberText(args[0], toFiniteNumber(args[1]) ?? 0);
    case "roundusingexponent":
      return roundUsingExponent(args[0], args[1]);
    case "instr":
    case "instring": {
      const haystack = toComparableString(args[0]).toLocaleLowerCase();
      const needle = toComparableString(args[1]).toLocaleLowerCase();
      return haystack.includes(needle);
    }
    case "inarray": {
      const flat = flattenArgs(args);
      if (flat.length < 2) return false;
      const target = flat.pop();
      return flat.some((item) => toComparableString(item) === toComparableString(target));
    }
    case "entry": {
      const flat = flattenArgs(args);
      if (flat.length <= 1) return "";
      const index = Math.trunc(toFiniteNumber(flat.pop()) ?? 0);
      if (!index) return "";
      return flat[index - 1] ?? "";
    }
    case "split": {
      const input = toComparableString(args[0]);
      const separator = toComparableString(args[1] ?? ",") || ",";
      if (!input) return [];
      return input.split(separator).map((part) => part.trim());
    }
    case "array":
      return args.slice();
    case "format": {
      const kind = toComparableString(args[2]).toLowerCase();
      if (kind === "date" || kind === "time" || kind === "datetime") {
        const date = parseDateValue(args[0]);
        return date ? formatDate(date, toComparableString(args[1] ?? "dd/MM/yyyy")) : "";
      }
      return formatPlaceholderTemplate(toComparableString(args[0]), args.slice(1));
    }
    case "adddays":
      return addDateValue(args, "days");
    case "addweeks":
      return addDateValue(args, "weeks");
    case "addworkdays":
      return addDateValue(args, "workdays");
    case "addworkweeks":
      return addDateValue(args, "workweeks");
    case "addmonths":
      return addDateValue(args, "months");
    case "addyears":
      return addDateValue(args, "years");
    case "addhours":
      return addDateValue(args, "hours");
    case "addminutes":
      return addDateValue(args, "minutes");
    case "addseconds":
      return addDateValue(args, "seconds");
    case "addmilliseconds":
      return addDateValue(args, "milliseconds");
    case "dateformat": {
      const date = parseDateValue(args[0]);
      if (!date) return "";
      const format = toComparableString(args[1] ?? "dd/MM/yyyy");
      return formatDate(date, format);
    }
    case "timeformat": {
      const date = parseDateValue(args[0]);
      if (!date) return "";
      const format = toComparableString(args[1] ?? "HH:mm:ss");
      return formatDate(date, format);
    }
    case "datediff":
    case "timediff": {
      const timeOnly = name === "timediff";
      if (args.length >= 3 && isKnownUnit(args[0], timeOnly)) {
        // AchieveForms order: datediff(unit, from, to) returns from - to.
        const unit = canonicalUnit(args[0], timeOnly);
        const from = parseDateValue(args[1]);
        const to = parseDateValue(args[2]);
        if (!from || !to) return undefined;
        return dateDiffValue(to, from, unit);
      }
      const from = parseDateValue(args[0]);
      const to = parseDateValue(args[1]);
      if (!from || !to) return undefined;
      const unit = canonicalUnit(args[2] ?? "days", timeOnly);
      return dateDiffValue(from, to, unit);
    }
    case "contains":
      return containsValue(args[0], args[1], isTruthy(args[2]));
    case "add": {
      const leftNumber = toFiniteNumber(args[0]);
      const rightNumber = toFiniteNumber(args[1]);
      if (leftNumber !== null && rightNumber !== null) return leftNumber + rightNumber;
      return listText(args[0]) + listText(args[1]);
    }
    case "filterby":
    case "where": {
      const predicate = parseListPredicate(args);
      return listItems(args[0]).filter((item) => itemMatchesListPredicate(item, predicate));
    }
    case "mapby":
    case "pluck": {
      return listItems(args[0]).map((item) => listFieldFor(item, args[1]));
    }
    case "sumwhere":
    case "avgwhere":
    case "minwhere":
    case "maxwhere": {
      const predicate = parseListPredicate(args);
      const values = listItems(args[0])
        .filter((item) => itemMatchesListPredicate(item, predicate))
        .map((item) => listNumber(listFieldFor(item, predicate.field)))
        .filter((value): value is number => value !== null);
      if (name === "sumwhere") return values.reduce((total, value) => total + value, 0);
      if (name === "avgwhere") return values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0;
      if (name === "minwhere") {
        return values.length ? values.reduce((best, value) => (value < best ? value : best)) : 0;
      }
      return values.length ? values.reduce((best, value) => (value > best ? value : best)) : 0;
    }
    case "countwhere": {
      const predicate = parseListPredicate(args);
      return listItems(args[0]).filter((item) => itemMatchesListPredicate(item, predicate)).length;
    }
    case "sortby":
    case "sort": {
      const items = listItems(args[0]);
      let field: unknown = null;
      let direction: "asc" | "desc" = "asc";
      if (args.length >= 2) {
        const second = args[1];
        const secondDirection = sortDirection(second);
        if (secondDirection) {
          field = null;
          direction = secondDirection;
          if (args.length >= 3) {
            const thirdDirection = sortDirection(args[2]);
            if (thirdDirection) direction = thirdDirection;
            else if (args[2] !== null && args[2] !== undefined && listText(args[2]) !== "") field = args[2];
          }
        } else {
          field = second === null || second === undefined || listText(second) === "" ? null : second;
          if (args.length >= 3) direction = sortDirection(args[2]) ?? "asc";
        }
      }
      return items
        .map((item, index) => ({ item, index, key: listFieldFor(item, field) }))
        .sort((left, right) => {
          const compared = compareListValues(left.key, right.key);
          if (compared === 0) return left.index - right.index;
          return direction === "desc" ? -compared : compared;
        })
        .map((entry) => entry.item);
    }
    case "distinctby": {
      const seen = new Set<string>();
      const result: unknown[] = [];
      for (const item of listItems(args[0])) {
        const key = listText(listFieldFor(item, args[1]));
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(item);
      }
      return result;
    }
    case "unique":
    case "distinct": {
      const seen = new Set<string>();
      const result: unknown[] = [];
      for (const item of listItems(args[0])) {
        const key = listText(item);
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(item);
      }
      return result;
    }
    case "firstwhere": {
      const predicate = parseListPredicate(args);
      for (const item of listItems(args[0])) {
        if (itemMatchesListPredicate(item, predicate)) return item;
      }
      return null;
    }
    case "someby":
    case "everyby":
    case "noneby": {
      const predicate = parseListPredicate(args);
      const items = listItems(args[0]);
      if (name === "someby") return items.some((item) => itemMatchesListPredicate(item, predicate));
      if (name === "everyby") return items.every((item) => itemMatchesListPredicate(item, predicate));
      return !items.some((item) => itemMatchesListPredicate(item, predicate));
    }
    case "groupby": {
      const groups: Record<string, unknown[]> = {};
      for (const item of listItems(args[0])) {
        const key = listText(listFieldFor(item, args[1]));
        if (Object.prototype.hasOwnProperty.call(groups, key)) {
          groups[key]!.push(item);
        } else {
          Object.defineProperty(groups, key, { value: [item], enumerable: true, writable: true, configurable: true });
        }
      }
      return groups;
    }
    case "slice": {
      const items = listItems(args[0]);
      let start = Math.trunc(listNumber(args[1]) ?? 0);
      if (start < 0) start = Math.max(items.length + start, 0);
      else start = Math.min(start, items.length);
      if (args.length < 3 || args[2] === undefined || args[2] === null) return items.slice(start);
      const count = listNumber(args[2]);
      if (count === null) return items.slice(start);
      return items.slice(start, start + Math.max(0, Math.trunc(count)));
    }
    case "first": {
      const items = listItems(args[0]);
      return items.length ? items[0] : null;
    }
    case "last": {
      const items = listItems(args[0]);
      return items.length ? items[items.length - 1] : null;
    }
    case "reverse":
      return listItems(args[0]).slice().reverse();
    case "flatten":
      return flattenArgs([args[0]]);
    case "compact":
    case "removeempty":
      return listItems(args[0]).filter(
        (item) => item !== null && item !== undefined && !(typeof item === "string" && item === ""),
      );
    case "join": {
      const items = (Array.isArray(args[0]) ? args[0] : [args[0]]).map(listText);
      const filtered = isTruthy(args[2]) ? items.filter((item) => item !== "") : items;
      return filtered.join(listText(args[1] ?? ", "));
    }
    case "append":
      return [...listItems(args[0]), ...args.slice(1)];
    case "prepend":
      return [...args.slice(1), ...listItems(args[0])];
    case "merge": {
      const result: unknown[] = [];
      for (const arg of args) result.push(...listItems(arg));
      return result;
    }
    case "range": {
      let start: number | null;
      let end: number | null;
      if (args.length < 2 || args[1] === undefined) {
        start = 0;
        end = listNumber(args[0]);
      } else {
        start = listNumber(args[0]);
        end = listNumber(args[1]);
      }
      if (start === null || end === null || !Number.isFinite(start) || !Number.isFinite(end)) return [];
      let step = args.length >= 3 ? listNumber(args[2]) : 1;
      if (step === null) step = 1;
      if (!Number.isFinite(step) || step === 0) return [];
      const result: number[] = [];
      if (step > 0) {
        for (let value = start; value < end && result.length < 10_000; value += step) result.push(value);
      } else {
        for (let value = start; value > end && result.length < 10_000; value += step) result.push(value);
      }
      return result;
    }
    case "indexofvalue":
    case "lastindexofvalue": {
      const items = listItems(args[0]);
      const target = args[1];
      if (name === "indexofvalue") return items.findIndex((item) => listValuesEqual(item, target));
      for (let index = items.length - 1; index >= 0; index -= 1) {
        if (listValuesEqual(items[index], target)) return index;
      }
      return -1;
    }
    case "coords": {
      const path = toComparableString(args[0]).trim();
      const derived = tokenForPath(context, path, ["coords", "latlng", "location", "lat"]);
      if (derived !== undefined) return derived;
      return context && path ? context.resolveToken(path) : "";
    }
    case "hidden": {
      const path = toComparableString(args[0]).trim();
      if (!path) return false;
      const derived = tokenForPath(context, path, ["hidden"]);
      return derived === undefined ? false : isTruthy(derived);
    }
    case "valid":
    case "isvalid": {
      const path = toComparableString(args[0]).trim();
      if (!path) return false;
      const derived = tokenForPath(context, path, ["valid", "isvalid"]);
      return derived === undefined ? false : isTruthy(derived);
    }
    case "invalid":
    case "isinvalid": {
      const path = toComparableString(args[0]).trim();
      if (!path) return false;
      const derived = tokenForPath(context, path, ["invalid", "isinvalid"]);
      return derived === undefined ? false : isTruthy(derived);
    }
    default:
      return undefined;
  }
}

/** Function names with a native implementation in the AchieveForms expression runtime. */
export const BUILTIN_FUNCTION_NAMES = new Set<string>([
  "if",
  "and",
  "or",
  "any",
  "not",
  "count",
  "length",
  "trim",
  "lowerstr",
  "tolowercase",
  "upperstr",
  "touppercase",
  "ucfirst",
  "number",
  "text",
  "string",
  "boolean",
  "startswith",
  "endswith",
  "concat",
  "sum",
  "total",
  "avg",
  "round",
  "floor",
  "ceil",
  "abs",
  "min",
  "max",
  "substr",
  "substring",
  "replaceall",
  "replace",
  "dayname",
  "monthname",
  "getday",
  "getweek",
  "getmonth",
  "getyear",
  "dayofweek",
  "dayofyear",
  "weekofyear",
  "dow",
  "isleapyear",
  "tocamelcase",
  "fromcamelcase",
  "tounderscore",
  "fromunderscore",
  "pad",
  "n",
  "decimal",
  "roundusingexponent",
  "instr",
  "instring",
  "inarray",
  "entry",
  "split",
  "array",
  "format",
  "dateformat",
  "timeformat",
  "datediff",
  "timediff",
  "adddays",
  "addweeks",
  "addworkdays",
  "addworkweeks",
  "addmonths",
  "addyears",
  "addhours",
  "addminutes",
  "addseconds",
  "addmilliseconds",
  "contains",
  "add",
  "filterby",
  "where",
  "mapby",
  "pluck",
  "sumwhere",
  "countwhere",
  "avgwhere",
  "minwhere",
  "maxwhere",
  "sortby",
  "sort",
  "distinctby",
  "unique",
  "distinct",
  "firstwhere",
  "someby",
  "everyby",
  "noneby",
  "groupby",
  "slice",
  "first",
  "last",
  "reverse",
  "flatten",
  "compact",
  "removeempty",
  "join",
  "append",
  "prepend",
  "merge",
  "range",
  "indexofvalue",
  "lastindexofvalue",
  "coords",
  "hidden",
  "valid",
  "invalid",
  "isvalid",
  "isinvalid",
]);

export function isBuiltinFunctionName(name: string): boolean {
  return BUILTIN_FUNCTION_NAMES.has(name.toLowerCase());
}
