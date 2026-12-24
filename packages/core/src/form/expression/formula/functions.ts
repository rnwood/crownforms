import type { CrownFormulaContext, CrownFormulaNode } from "./types";
import { formatDateInTimeZone, timeZoneOffsetMinutes } from "../../i18n";

export function isTruthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value as object).length === 0;
  return false;
}

export function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function toText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(toText).join(", ");
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export function valuesEqual(a: unknown, b: unknown): boolean {
  const left = a === undefined ? null : a;
  const right = b === undefined ? null : b;
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => valuesEqual(item, right[index]));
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

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const UK_DATE_ONLY_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const ISO_LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;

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

function parseDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string") return null;
  const text = value.trim();
  const iso = DATE_ONLY_RE.exec(text);
  if (iso) return new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
  const uk = UK_DATE_ONLY_RE.exec(text);
  if (uk) return new Date(Date.UTC(Number(uk[3]), Number(uk[2]) - 1, Number(uk[1])));
  const local = ISO_LOCAL_DATETIME_RE.exec(text);
  if (local) {
    return new Date(
      Date.UTC(
        Number(local[1]),
        Number(local[2]) - 1,
        Number(local[3]),
        Number(local[4]),
        Number(local[5]),
        Number(local[6] ?? 0),
        Number((local[7] ?? "").padEnd(3, "0") || 0),
      ),
    );
  }
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : new Date(parsed);
}

/** Parsed timestamp in milliseconds for relational comparisons and date subtraction, or null. */
export function dateTimestamp(value: unknown): number | null {
  const date = parseDate(value);
  return date ? date.getTime() : null;
}

function isDateOnlyInput(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const text = value.trim();
  return DATE_ONLY_RE.test(text) || UK_DATE_ONLY_RE.test(text);
}

function formatDateValue(date: Date, format = "yyyy-MM-dd"): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = date.getUTCSeconds();
  const millis = date.getUTCMilliseconds();
  const weekday = date.getUTCDay();
  const hour12 = hours % 12 || 12;
  const token = /yyyy|yy|MMMM|MMM|MM|M|dddd|ddd|dd|d|HH|H|hh|h|mm|m|ss|s|SSS|tt|t/g;
  return format.replace(token, (part) => {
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

function formatDateResult(date: Date, dateOnly: boolean): string {
  if (dateOnly) return formatDateValue(date, "yyyy-MM-dd");
  const base = formatDateValue(date, "yyyy-MM-ddTHH:mm:ss");
  const millis = date.getUTCMilliseconds();
  return millis ? `${base}.${String(millis).padStart(3, "0")}` : base;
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
  const date = parseDate(args[0]);
  if (!date) return "";
  const amount = toNumber(args[1]);
  if (amount === null) return "";
  const result = applyDateUnit(date, amount, unit);
  if (!result) return "";
  const timeUnit = unit === "milliseconds" || unit === "seconds" || unit === "minutes" || unit === "hours";
  return formatDateResult(result, isDateOnlyInput(args[0]) && !timeUnit);
}

function flattenValues(values: unknown[]): unknown[] {
  const result: unknown[] = [];
  for (const value of values) {
    if (Array.isArray(value)) result.push(...flattenValues(value));
    else result.push(value);
  }
  return result;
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

function fixedNumberText(value: unknown, places: number): string {
  const number = toNumber(value) ?? 0;
  const digits = Math.max(0, Math.trunc(places));
  const factor = 10 ** digits;
  const rounded = Math.round(number * factor) / factor;
  return rounded.toFixed(digits);
}

function roundUsingExponent(value: unknown, places: unknown): number {
  const number = toNumber(value) ?? 0;
  if (number === 0) return 0;
  const digits = Math.trunc(toNumber(places) ?? 0);
  const rounded = Number(`${Math.round(Number(`${number}e${digits}`))}e-${digits}`);
  return Number.isFinite(rounded) ? rounded : 0;
}

const DATE_DIFF_UNITS: Record<string, string> = {
  ms: "milliseconds",
  mis: "milliseconds",
  millisecond: "milliseconds",
  milliseconds: "milliseconds",
  s: "seconds",
  sec: "seconds",
  second: "seconds",
  seconds: "seconds",
  fs: "seconds",
  min: "minutes",
  minute: "minutes",
  minutes: "minutes",
  fmin: "minutes",
  fullminute: "minutes",
  fullminutes: "minutes",
  h: "hours",
  hr: "hours",
  hour: "hours",
  hours: "hours",
  fh: "hours",
  fullhour: "hours",
  fullhours: "hours",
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
  m: "months",
  mo: "months",
  mon: "months",
  month: "months",
  months: "months",
  y: "years",
  yr: "years",
  year: "years",
  years: "years",
  fm: "fullMonths",
  fullmonth: "fullMonths",
  fullmonths: "fullMonths",
  "full-month": "fullMonths",
  "full-months": "fullMonths",
  fy: "fullYears",
  fullyear: "fullYears",
  fullyears: "fullYears",
  "full-year": "fullYears",
  "full-years": "fullYears",
};

function dateDiffValue(from: Date, to: Date, unitInput: string): number | undefined {
  const unit = DATE_DIFF_UNITS[unitInput.trim().toLowerCase()] ?? unitInput.trim().toLowerCase();
  const ms = to.getTime() - from.getTime();
  switch (unit) {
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
    case "fullMonths":
      return wholeMonthsBetween(from, to);
    case "fullYears":
      return wholeYearsBetween(from, to);
    default:
      return undefined;
  }
}

function formatPlaceholderTemplate(template: string, values: unknown[]): string {
  return template.replace(/\{(\d+)\}/g, (match, index: string) => {
    const value = values[Number(index)];
    return value === undefined ? match : toText(value);
  });
}

function itemField(item: unknown, field: string): unknown {
  if (!item || typeof item !== "object") return undefined;
  let current: unknown = item;
  for (const segment of field.split(".")) {
    if (current && typeof current === "object" && segment in (current as Record<string, unknown>)) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

function listItems(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === null || value === undefined ? [] : [value];
}

const PREDICATE_OPERATORS: ReadonlySet<string> = new Set([
  "==",
  "!=",
  "=",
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

function isPredicateOperator(value: unknown): boolean {
  return typeof value === "string" && PREDICATE_OPERATORS.has(value);
}

const UNARY_PREDICATE_OPERATORS: ReadonlySet<string> = new Set(["empty", "notEmpty"]);

/**
 * Reads a value from an item. Objects use a dot-separated field path; a scalar
 * item, or a null/undefined/empty field, tests the item itself.
 */
function itemValue(item: unknown, field: unknown): unknown {
  if (field === null || field === undefined) return item;
  const path = toText(field);
  if (path === "") return item;
  if (item === null || item === undefined || typeof item !== "object" || Array.isArray(item)) return item;
  return itemField(item, path);
}

/**
 * Tests a value (or row field value) against a predicate operator. Strings are
 * case-sensitive except `icontains`; missing/undefined values are treated as
 * empty. `in`/`notin` accept a list or comma-separated text.
 */
export function matchesPredicate(itemOrValue: unknown, op: unknown, expected?: unknown): boolean {
  const operator = toText(op).trim();
  switch (operator) {
    case "==":
    case "=":
      return valuesEqual(itemOrValue, expected);
    case "!=":
      return !valuesEqual(itemOrValue, expected);
    case ">":
    case ">=":
    case "<":
    case "<=":
      return compareRelational(itemOrValue, expected, operator);
    case "contains":
      return containsValue(itemOrValue, expected, false);
    case "icontains":
      return containsValue(itemOrValue, expected, true);
    case "matches": {
      const regex = regexFrom(expected);
      return regex ? regex.test(toText(itemOrValue)) : false;
    }
    case "in":
    case "notin": {
      const list = Array.isArray(expected)
        ? expected
        : toText(expected)
            .split(",")
            .map((part) => part.trim());
      const found = list.some((candidate) => valuesEqual(itemOrValue, candidate));
      return operator === "in" ? found : !found;
    }
    case "empty":
      return isEmpty(itemOrValue);
    case "notEmpty":
      return !isEmpty(itemOrValue);
    default:
      return false;
  }
}

interface PredicateSpec {
  field: unknown;
  op: string;
  expected: unknown;
}

/** Resolves the predicate arguments after the list argument. */
function parsePredicateSpec(rest: unknown[]): PredicateSpec {
  if (rest.length >= 3) {
    return { field: rest[0], op: toText(rest[1]).trim(), expected: rest[2] };
  }
  if (rest.length === 2) {
    if (isPredicateOperator(rest[0])) {
      return { field: null, op: toText(rest[0]).trim(), expected: rest[1] };
    }
    if (typeof rest[1] === "string" && UNARY_PREDICATE_OPERATORS.has(rest[1].trim())) {
      return { field: rest[0], op: rest[1].trim(), expected: undefined };
    }
    return { field: rest[0], op: "==", expected: rest[1] };
  }
  if (rest.length === 1) {
    if (isPredicateOperator(rest[0])) {
      return { field: null, op: toText(rest[0]).trim(), expected: undefined };
    }
    return { field: null, op: "==", expected: rest[0] };
  }
  return { field: null, op: "==", expected: undefined };
}

function matchedItems(items: unknown[], rest: unknown[]): { spec: PredicateSpec; matches: unknown[] } {
  const spec = parsePredicateSpec(rest);
  const matches = items.filter((item) => matchesPredicate(itemValue(item, spec.field), spec.op, spec.expected));
  return { spec, matches };
}

function sortDirection(value: unknown): "asc" | "desc" | null {
  if (typeof value !== "string") return null;
  const direction = value.trim().toLowerCase();
  if (direction === "asc" || direction === "ascending") return "asc";
  if (direction === "desc" || direction === "descending") return "desc";
  return null;
}

function compareSortValues(left: unknown, right: unknown): number {
  const leftNumber = toNumber(left);
  const rightNumber = toNumber(right);
  if (leftNumber !== null && rightNumber !== null) {
    return leftNumber === rightNumber ? 0 : leftNumber < rightNumber ? -1 : 1;
  }
  const leftDate = dateTimestamp(left);
  const rightDate = dateTimestamp(right);
  if (leftDate !== null && rightDate !== null) {
    return leftDate === rightDate ? 0 : leftDate < rightDate ? -1 : 1;
  }
  const comparison = toText(left).toLowerCase().localeCompare(toText(right).toLowerCase());
  return comparison === 0 ? 0 : comparison < 0 ? -1 : 1;
}

function sortList(args: unknown[]): unknown[] {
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
        else if (args[2] !== null && args[2] !== undefined && toText(args[2]) !== "") field = args[2];
      }
    } else {
      field = second === null || second === undefined || toText(second) === "" ? null : second;
      if (args.length >= 3) direction = sortDirection(args[2]) ?? "asc";
    }
  }
  const decorated = items.map((item, index) => ({ item, index, key: itemValue(item, field) }));
  decorated.sort((left, right) => {
    const comparison = compareSortValues(left.key, right.key);
    if (comparison === 0) return left.index - right.index;
    return direction === "desc" ? -comparison : comparison;
  });
  return decorated.map((entry) => entry.item);
}

// Uses text keys via toText so values such as 1 and "1" deduplicate together.
function distinctValues(items: unknown[], field: unknown): unknown[] {
  const seen = new Set<string>();
  const result: unknown[] = [];
  for (const item of items) {
    const key = toText(itemValue(item, field));
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function groupByField(items: unknown[], field: unknown): Record<string, unknown[]> {
  const result: Record<string, unknown[]> = {};
  for (const item of items) {
    const key = toText(itemValue(item, field));
    if (Object.prototype.hasOwnProperty.call(result, key)) {
      result[key]!.push(item);
    } else {
      Object.defineProperty(result, key, { value: [item], enumerable: true, writable: true, configurable: true });
    }
  }
  return result;
}

function sliceList(args: unknown[]): unknown[] {
  const list = listItems(args[0]);
  const length = list.length;
  let start = Math.trunc(toNumber(args[1]) ?? 0);
  if (start < 0) start = Math.max(length + start, 0);
  else start = Math.min(start, length);
  if (args.length < 3 || args[2] === undefined || args[2] === null) return list.slice(start);
  const count = toNumber(args[2]);
  if (count === null) return list.slice(start);
  return list.slice(start, start + Math.max(0, Math.trunc(count)));
}

function rangeList(args: unknown[]): number[] {
  let start: number | null;
  let end: number | null;
  if (args.length < 2 || args[1] === undefined) {
    start = 0;
    end = toNumber(args[0]);
  } else {
    start = toNumber(args[0]);
    end = toNumber(args[1]);
  }
  if (start === null || end === null || !Number.isFinite(start) || !Number.isFinite(end)) return [];
  let step = args.length >= 3 ? toNumber(args[2]) : 1;
  if (step === null) step = 1;
  if (!Number.isFinite(step) || step === 0) return [];
  const result: number[] = [];
  const limit = 10000;
  if (step > 0) {
    for (let value = start; value < end && result.length < limit; value += step) result.push(value);
  } else {
    for (let value = start; value > end && result.length < limit; value += step) result.push(value);
  }
  return result;
}

function aggregateBy(name: string, args: unknown[]): { handled: boolean; value?: unknown } {
  const field = toText(args[1]);
  const items = listItems(args[0]).map((item) => itemField(item, field));
  const numbers = items.map(toNumber).filter((value): value is number => value !== null);
  switch (name) {
    case "sumBy":
      return { handled: true, value: numbers.reduce((total, value) => total + value, 0) };
    case "avgBy":
      return { handled: true, value: numbers.length ? numbers.reduce((total, value) => total + value, 0) / numbers.length : 0 };
    case "minBy":
      return { handled: true, value: numbers.length ? Math.min(...numbers) : undefined };
    case "maxBy":
      return { handled: true, value: numbers.length ? Math.max(...numbers) : undefined };
    case "countBy":
      return { handled: true, value: items.filter((value) => value !== null && value !== undefined && value !== "").length };
    case "joinBy":
      return { handled: true, value: items.map(toText).filter((value) => value !== "").join(toText(args[2] ?? ", ")) };
    case "valuesBy":
      return { handled: true, value: items };
    default:
      return { handled: false };
  }
}

export function regexFrom(pattern: unknown, flags = ""): RegExp | null {
  const raw = toText(pattern);
  const literal = /^\/([\s\S]*)\/([a-z]*)$/.exec(raw);
  try {
    return literal ? new RegExp(literal[1]!, literal[2]!.replace(/[gy]/g, "")) : new RegExp(raw, flags.replace(/[gy]/g, ""));
  } catch {
    return null;
  }
}

export function compareRelational(left: unknown, right: unknown, operator: string): boolean {
  const a = toNumber(left);
  const b = toNumber(right);
  let x: number | string;
  let y: number | string;
  if (a !== null && b !== null) {
    x = a;
    y = b;
  } else {
    const da = parseDate(left);
    const db = parseDate(right);
    if (da && db) {
      x = da.getTime();
      y = db.getTime();
    } else {
      x = toText(left);
      y = toText(right);
    }
  }
  switch (operator) {
    case "<":
      return x < y;
    case "<=":
      return x <= y;
    case ">":
      return x > y;
    case ">=":
      return x >= y;
    default:
      return false;
  }
}

export function containsValue(left: unknown, right: unknown, ignoreCase = false): boolean {
  if (Array.isArray(left)) return left.some((item) => (ignoreCase ? toText(item).toLowerCase() === toText(right).toLowerCase() : valuesEqual(item, right)));
  const haystack = toText(left);
  const needle = toText(right);
  return ignoreCase ? haystack.toLowerCase().includes(needle.toLowerCase()) : haystack.includes(needle);
}

function finiteOrZero(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function numericArgs(args: unknown[]): number[] {
  return flattenValues(args)
    .map(toNumber)
    .filter((value): value is number => value !== null);
}

function greatestCommonDivisor(left: number, right: number): number {
  let a = Math.abs(Math.trunc(left));
  let b = Math.abs(Math.trunc(right));
  while (b !== 0) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return a;
}

function base64EncodeText(input: string): string {
  try {
    const bytes = new TextEncoder().encode(input);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  } catch {
    return "";
  }
}

function base64DecodeText(input: string): string {
  try {
    const binary = atob(input.trim());
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

function startOfWeekDate(date: Date): Date {
  const weekday = (date.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - weekday));
}

function endOfWeekDate(date: Date): Date {
  const start = startOfWeekDate(date);
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + 6));
}

function holidaySet(value: unknown): Set<string> {
  const set = new Set<string>();
  const raw = toText(value).trim();
  if (!raw) return set;
  for (const part of raw.split(/[,;\s]+/)) {
    const date = parseDate(part);
    if (date) set.add(formatDateValue(date, "yyyy-MM-dd"));
  }
  return set;
}

function addBusinessDaysValue(date: Date, amount: number, holidays: Set<string>): Date {
  const step = amount >= 0 ? 1 : -1;
  let remaining = Math.abs(Math.trunc(amount));
  const result = new Date(date.getTime());
  while (remaining > 0) {
    result.setUTCDate(result.getUTCDate() + step);
    const weekday = result.getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    if (holidays.has(formatDateValue(result, "yyyy-MM-dd"))) continue;
    remaining -= 1;
  }
  return result;
}

/** Function names handled by `evaluateBuiltin` (exact spelling as retained by the parser). */
export const CROWN_BUILTIN_FUNCTIONS: ReadonlySet<string> = new Set([
  "if",
  "coalesce",
  "default",
  "ifError",
  "try",
  "switch",
  "empty",
  "notEmpty",
  "isBlank",
  "isNull",
  "isNumber",
  "isText",
  "isBoolean",
  "isArray",
  "typeOf",
  "between",
  "inRange",
  "length",
  "count",
  "text",
  "string",
  "number",
  "boolean",
  "upper",
  "ucfirst",
  "lower",
  "trim",
  "substr",
  "substring",
  "replaceAll",
  "replace",
  "contains",
  "startsWith",
  "endsWith",
  "matches",
  "add",
  "sum",
  "total",
  "avg",
  "min",
  "max",
  "round",
  "floor",
  "ceil",
  "dateFormat",
  "dateformat",
  "timeFormat",
  "timeformat",
  "format",
  "abs",
  "concat",
  "join",
  "today",
  "now",
  "formatDate",
  "formatDateInZone",
  "formatTimeInZone",
  "timeZoneOffset",
  "dateDiff",
  "addDays",
  "adddays",
  "addWeeks",
  "addweeks",
  "addWorkdays",
  "addworkdays",
  "addWorkweeks",
  "addworkweeks",
  "addMonths",
  "addmonths",
  "addYears",
  "addyears",
  "addHours",
  "addhours",
  "addMinutes",
  "addminutes",
  "addSeconds",
  "addseconds",
  "addMilliseconds",
  "addmilliseconds",
  "dayName",
  "monthName",
  "getDay",
  "getWeek",
  "getMonth",
  "getYear",
  "dayofweek",
  "dayofyear",
  "weekofyear",
  "dow",
  "isLeapYear",
  "toCamelCase",
  "fromCamelCase",
  "toUnderScore",
  "fromUnderScore",
  "pad",
  "n",
  "decimal",
  "roundUsingExponent",
  "instr",
  "inString",
  "inArray",
  "entry",
  "split",
  "array",
  "token",
  "display",
  "label",
  "sumBy",
  "avgBy",
  "minBy",
  "maxBy",
  "countBy",
  "joinBy",
  "valuesBy",
  "filterBy",
  "where",
  "mapBy",
  "pluck",
  "sumWhere",
  "countWhere",
  "avgWhere",
  "minWhere",
  "maxWhere",
  "sortBy",
  "sort",
  "distinctBy",
  "unique",
  "distinct",
  "firstWhere",
  "someBy",
  "everyBy",
  "noneBy",
  "groupBy",
  "slice",
  "first",
  "last",
  "reverse",
  "flatten",
  "compact",
  "removeEmpty",
  "append",
  "prepend",
  "merge",
  "range",
  "indexOfValue",
  "lastIndexOfValue",
  "pow",
  "power",
  "sqrt",
  "log",
  "ln",
  "log10",
  "exp",
  "trunc",
  "sign",
  "clamp",
  "product",
  "median",
  "mode",
  "percentage",
  "gcd",
  "lcm",
  "indexOf",
  "lastIndexOf",
  "left",
  "right",
  "padStart",
  "padEnd",
  "trimStart",
  "trimEnd",
  "titleCase",
  "wordCount",
  "urlEncode",
  "urlDecode",
  "base64Encode",
  "base64Decode",
  "htmlEscape",
  "stripHtml",
  "slugify",
  "normalizeWhitespace",
  "replaceFirst",
  "regexExtract",
  "parseDate",
  "dateOnly",
  "startOfDay",
  "endOfDay",
  "startOfWeek",
  "endOfWeek",
  "startOfMonth",
  "endOfMonth",
  "startOfYear",
  "endOfYear",
  "addBusinessDays",
  "isBefore",
  "isAfter",
  "isBetween",
  "isWeekend",
  "age",
]);

export function isCrownBuiltinFunction(name: string): boolean {
  return CROWN_BUILTIN_FUNCTIONS.has(name);
}

export function evaluateBuiltin(name: string, args: unknown[], context: CrownFormulaContext, lazy: (node: CrownFormulaNode) => unknown, rawArgs: CrownFormulaNode[]): { handled: boolean; value?: unknown } {
  const now = context.now ?? new Date();
  if (name.endsWith("By") && ["sumBy", "avgBy", "minBy", "maxBy", "countBy", "joinBy", "valuesBy"].includes(name)) {
    return aggregateBy(name, args);
  }
  switch (name) {
    case "if":
      return { handled: true, value: rawArgs.length > 0 && isTruthy(lazy(rawArgs[0]!)) ? (rawArgs[1] ? lazy(rawArgs[1]) : null) : rawArgs[2] ? lazy(rawArgs[2]) : null };
    case "coalesce":
      return { handled: true, value: args.find((arg) => !isEmpty(arg)) ?? null };
    case "empty":
      return { handled: true, value: isEmpty(args[0]) };
    case "notEmpty":
      return { handled: true, value: !isEmpty(args[0]) };
    case "length":
      return { handled: true, value: typeof args[0] === "string" ? args[0].length : Array.isArray(args[0]) ? args[0].length : 0 };
    case "count":
      return { handled: true, value: Array.isArray(args[0]) ? args[0].length : isEmpty(args[0]) ? 0 : 1 };
    case "text":
    case "string":
      return { handled: true, value: toText(args[0]) };
    case "number":
      return { handled: true, value: toNumber(args[0]) ?? 0 };
    case "boolean":
      return { handled: true, value: isTruthy(args[0]) };
    case "upper":
      return { handled: true, value: toText(args[0]).toUpperCase() };
    case "ucfirst": {
      const text = toText(args[0]);
      return { handled: true, value: text.charAt(0).toUpperCase() + text.slice(1) };
    }
    case "lower":
      return { handled: true, value: toText(args[0]).toLowerCase() };
    case "trim":
      return { handled: true, value: toText(args[0]).trim() };
    case "substr":
    case "substring": {
      const text = toText(args[0]);
      const start = Math.trunc(toNumber(args[1]) ?? 0);
      if (name === "substr") {
        const length = toNumber(args[2]);
        return { handled: true, value: length === null ? text.substring(start) : text.substring(start, start + Math.trunc(length)) };
      }
      const end = toNumber(args[2]);
      return { handled: true, value: end === null ? text.substring(start) : text.substring(start, Math.trunc(end)) };
    }
    case "replaceAll":
      return { handled: true, value: toText(args[0]).split(toText(args[1])).join(toText(args[2])) };
    case "replace": {
      const pattern = toText(args[1]);
      const replacement = toText(args[2]);
      try {
        return { handled: true, value: toText(args[0]).replace(new RegExp(pattern, "g"), replacement) };
      } catch {
        return { handled: true, value: toText(args[0]).split(pattern).join(replacement) };
      }
    }
    case "contains":
      return { handled: true, value: containsValue(args[0], args[1], isTruthy(args[2])) };
    case "startsWith":
      return { handled: true, value: toText(args[0]).startsWith(toText(args[1])) };
    case "endsWith":
      return { handled: true, value: toText(args[0]).endsWith(toText(args[1])) };
    case "matches": {
      const regex = regexFrom(args[1]);
      return { handled: true, value: regex ? regex.test(toText(args[0])) : false };
    }
    case "add":
      return { handled: true, value: toNumber(args[0]) !== null && toNumber(args[1]) !== null ? toNumber(args[0])! + toNumber(args[1])! : toText(args[0]) + toText(args[1]) };
    case "sum":
    case "total":
      return { handled: true, value: args.flat().reduce<number>((total, item) => total + (toNumber(item) ?? 0), 0) };
    case "avg":
      return { handled: true, value: args.flat().length === 0 ? 0 : args.flat().reduce<number>((total, item) => total + (toNumber(item) ?? 0), 0) / args.flat().length };
    case "min": {
      const nums = args.flat().map(toNumber).filter((n): n is number => n !== null);
      return { handled: true, value: nums.length ? Math.min(...nums) : undefined };
    }
    case "max": {
      const nums = args.flat().map(toNumber).filter((n): n is number => n !== null);
      return { handled: true, value: nums.length ? Math.max(...nums) : undefined };
    }
    case "round": {
      const value = toNumber(args[0]) ?? 0;
      const places = toNumber(args[1]) ?? 0;
      const factor = 10 ** places;
      return { handled: true, value: Math.round((value + Number.EPSILON) * factor) / factor };
    }
    case "floor":
      return { handled: true, value: Math.floor((toNumber(args[0]) ?? 0) * 10 ** (toNumber(args[1]) ?? 0)) / 10 ** (toNumber(args[1]) ?? 0) };
    case "ceil":
      return { handled: true, value: Math.ceil((toNumber(args[0]) ?? 0) * 10 ** (toNumber(args[1]) ?? 0)) / 10 ** (toNumber(args[1]) ?? 0) };
    case "dateFormat":
    case "dateformat":
    case "timeFormat":
    case "timeformat": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? formatDateValue(date, toText(args[1] ?? "yyyy-MM-dd")) : "" };
    }
    case "format": {
      const kind = toText(args[2]).toLowerCase();
      if (kind === "date" || kind === "time" || kind === "datetime") {
        const date = parseDate(args[0]);
        return { handled: true, value: date ? formatDateValue(date, toText(args[1] ?? "yyyy-MM-dd")) : "" };
      }
      return { handled: true, value: formatPlaceholderTemplate(toText(args[0]), args.slice(1)) };
    }
    case "abs":
      return { handled: true, value: Math.abs(toNumber(args[0]) ?? 0) };
    case "concat":
      return { handled: true, value: args.map(toText).join("") };
    case "join": {
      const items = (Array.isArray(args[0]) ? args[0] : [args[0]]).map(toText);
      const filtered = isTruthy(args[2]) ? items.filter((item) => item !== "") : items;
      return { handled: true, value: filtered.join(toText(args[1] ?? ", ")) };
    }
    case "filterBy":
    case "where": {
      const items = listItems(args[0]);
      const { matches } = matchedItems(items, args.slice(1));
      return { handled: true, value: matches };
    }
    case "mapBy":
    case "pluck": {
      const items = listItems(args[0]);
      const field = args[1];
      return { handled: true, value: items.map((item) => itemValue(item, field)) };
    }
    case "sumWhere":
    case "countWhere":
    case "avgWhere":
    case "minWhere":
    case "maxWhere": {
      const items = listItems(args[0]);
      const { spec, matches } = matchedItems(items, args.slice(1));
      if (name === "countWhere") return { handled: true, value: matches.length };
      const numbers = matches
        .map((item) => toNumber(itemValue(item, spec.field)))
        .filter((value): value is number => value !== null);
      if (name === "sumWhere") {
        return { handled: true, value: numbers.reduce((total, value) => total + value, 0) };
      }
      if (name === "avgWhere") {
        return {
          handled: true,
          value: numbers.length ? numbers.reduce((total, value) => total + value, 0) / numbers.length : 0,
        };
      }
      if (name === "minWhere") {
        return { handled: true, value: numbers.length ? numbers.reduce((best, value) => (value < best ? value : best)) : 0 };
      }
      return { handled: true, value: numbers.length ? numbers.reduce((best, value) => (value > best ? value : best)) : 0 };
    }
    case "sortBy":
    case "sort":
      return { handled: true, value: sortList(args) };
    case "distinctBy": {
      const items = listItems(args[0]);
      return { handled: true, value: distinctValues(items, args[1]) };
    }
    case "unique":
    case "distinct": {
      const items = listItems(args[0]);
      return { handled: true, value: distinctValues(items, null) };
    }
    case "firstWhere": {
      const items = listItems(args[0]);
      const { matches } = matchedItems(items, args.slice(1));
      return { handled: true, value: matches.length ? matches[0] : null };
    }
    case "someBy":
    case "everyBy":
    case "noneBy": {
      const items = listItems(args[0]);
      const { matches } = matchedItems(items, args.slice(1));
      if (name === "someBy") return { handled: true, value: matches.length > 0 };
      if (name === "everyBy") return { handled: true, value: matches.length === items.length };
      return { handled: true, value: matches.length === 0 };
    }
    case "groupBy":
      return { handled: true, value: groupByField(listItems(args[0]), args[1]) };
    case "slice":
      return { handled: true, value: sliceList(args) };
    case "first": {
      const items = listItems(args[0]);
      return { handled: true, value: items.length ? items[0] : null };
    }
    case "last": {
      const items = listItems(args[0]);
      return { handled: true, value: items.length ? items[items.length - 1] : null };
    }
    case "reverse":
      return { handled: true, value: listItems(args[0]).slice().reverse() };
    case "flatten":
      return { handled: true, value: flattenValues(listItems(args[0])) };
    case "compact":
    case "removeEmpty":
      return {
        handled: true,
        value: listItems(args[0]).filter((item) => item !== null && item !== undefined && item !== ""),
      };
    case "append":
      return { handled: true, value: [...listItems(args[0]), ...args.slice(1)] };
    case "prepend":
      return { handled: true, value: [...args.slice(1), ...listItems(args[0])] };
    case "merge": {
      const result: unknown[] = [];
      for (const arg of args) result.push(...listItems(arg));
      return { handled: true, value: result };
    }
    case "range":
      return { handled: true, value: rangeList(args) };
    case "indexOfValue": {
      const items = listItems(args[0]);
      return { handled: true, value: items.findIndex((item) => valuesEqual(item, args[1])) };
    }
    case "lastIndexOfValue": {
      const items = listItems(args[0]);
      let index = -1;
      for (let cursor = items.length - 1; cursor >= 0; cursor -= 1) {
        if (valuesEqual(items[cursor], args[1])) {
          index = cursor;
          break;
        }
      }
      return { handled: true, value: index };
    }
    case "today":
      return { handled: true, value: formatDateValue(now, "yyyy-MM-dd") };
    case "now":
      return { handled: true, value: formatDateValue(now, "yyyy-MM-ddTHH:mm:ss") };
    case "formatDate": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? formatDateValue(date, toText(args[1] ?? "yyyy-MM-dd")) : "" };
    }
    case "formatDateInZone": {
      const date = parseDate(args[0]);
      if (!date) return { handled: true, value: "" };
      const zone = toText(args[1]).trim() || context.timeZone || "UTC";
      const pattern = toText(args[2]).trim() || "yyyy-MM-dd";
      return { handled: true, value: formatDateInTimeZone(date, zone, pattern) };
    }
    case "formatTimeInZone": {
      const date = parseDate(args[0]);
      if (!date) return { handled: true, value: "" };
      const zone = toText(args[1]).trim() || context.timeZone || "UTC";
      const pattern = toText(args[2]).trim() || "HH:mm";
      return { handled: true, value: formatDateInTimeZone(date, zone, pattern) };
    }
    case "timeZoneOffset": {
      const date = parseDate(args[0]) ?? now;
      const zone = toText(args[1]).trim() || context.timeZone || "UTC";
      return { handled: true, value: timeZoneOffsetMinutes(date, zone) };
    }
    case "dateDiff": {
      const a = parseDate(args[0]);
      const b = parseDate(args[1]);
      if (!a || !b) return { handled: true, value: undefined };
      const unit = toText(args[2] ?? "days");
      const value = dateDiffValue(a, b, unit);
      return { handled: true, value: value ?? Math.trunc((b.getTime() - a.getTime()) / 86_400_000) };
    }
    case "addDays":
    case "adddays":
      return { handled: true, value: addDateValue(args, "days") };
    case "addWeeks":
    case "addweeks":
      return { handled: true, value: addDateValue(args, "weeks") };
    case "addWorkdays":
    case "addworkdays":
      return { handled: true, value: addDateValue(args, "workdays") };
    case "addWorkweeks":
    case "addworkweeks":
      return { handled: true, value: addDateValue(args, "workweeks") };
    case "addMonths":
    case "addmonths":
      return { handled: true, value: addDateValue(args, "months") };
    case "addYears":
    case "addyears":
      return { handled: true, value: addDateValue(args, "years") };
    case "addHours":
    case "addhours":
      return { handled: true, value: addDateValue(args, "hours") };
    case "addMinutes":
    case "addminutes":
      return { handled: true, value: addDateValue(args, "minutes") };
    case "addSeconds":
    case "addseconds":
      return { handled: true, value: addDateValue(args, "seconds") };
    case "addMilliseconds":
    case "addmilliseconds":
      return { handled: true, value: addDateValue(args, "milliseconds") };
    case "dayName": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: "UTC" }).format(date) : "" };
    }
    case "monthName": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? MONTH_NAMES[date.getUTCMonth()] ?? "" : "" };
    }
    case "getDay": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? date.getUTCDate() : null };
    }
    case "getWeek": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? Math.ceil(date.getUTCDate() / 7) : null };
    }
    case "getMonth": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? date.getUTCMonth() + 1 : null };
    }
    case "getYear": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? date.getUTCFullYear() : null };
    }
    case "dayofweek": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? date.getUTCDay() + 1 : null };
    }
    case "dayofyear": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? dateDayOfYear(date) : null };
    }
    case "weekofyear": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? isoWeekNumber(date) : null };
    }
    case "dow": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? date.getUTCDay() : null };
    }
    case "isLeapYear": {
      const date = parseDate(args[0]);
      const year = date ? date.getUTCFullYear() : toNumber(args[0]);
      if (year === null) return { handled: true, value: 0 };
      const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      return { handled: true, value: leap ? 1 : 0 };
    }
    case "toCamelCase": {
      const value = toText(args[0])
        .replace(/\s+([^\s])/g, (_match, character: string) => character.toUpperCase())
        .replace(/^[A-Z]/, (character) => character.toLowerCase());
      return { handled: true, value };
    }
    case "fromCamelCase": {
      let value = toText(args[0]).replace(/([A-Z])/g, " $1");
      if (isTruthy(args[1])) value = value.charAt(0).toUpperCase() + value.slice(1);
      return { handled: true, value };
    }
    case "toUnderScore": {
      const value = toText(args[0])
        .replace(/\s+/g, "_")
        .replace(/^[A-Z]/, (character) => character.toLowerCase());
      return { handled: true, value };
    }
    case "fromUnderScore": {
      let value = toText(args[0]).replace(/_/g, " ");
      if (isTruthy(args[1])) value = value.charAt(0).toUpperCase() + value.slice(1);
      return { handled: true, value };
    }
    case "pad": {
      const raw = toText(args[0]);
      const fill = raw === "" ? "*" : raw;
      const count = Math.max(Math.trunc(toNumber(args[1]) ?? 0), 0);
      return { handled: true, value: fill.repeat(count) };
    }
    case "n":
      return { handled: true, value: fixedNumberText(args[0], 2) };
    case "decimal":
      return { handled: true, value: fixedNumberText(args[0], toNumber(args[1]) ?? 0) };
    case "roundUsingExponent":
      return { handled: true, value: roundUsingExponent(args[0], args[1]) };
    case "instr":
    case "inString":
      return { handled: true, value: containsValue(args[0], args[1], true) };
    case "inArray": {
      const flat = flattenValues(args);
      if (flat.length < 2) return { handled: true, value: false };
      const target = flat.pop();
      return { handled: true, value: flat.some((item) => valuesEqual(item, target)) };
    }
    case "entry": {
      const flat = flattenValues(args);
      if (flat.length <= 1) return { handled: true, value: "" };
      const index = Math.trunc(toNumber(flat.pop()) ?? 0);
      if (!index) return { handled: true, value: "" };
      return { handled: true, value: flat[index - 1] ?? "" };
    }
    case "split": {
      const input = toText(args[0]);
      const separator = toText(args[1] ?? ",") || ",";
      if (!input) return { handled: true, value: [] };
      return { handled: true, value: input.split(separator).map((part) => part.trim()) };
    }
    case "array":
      return { handled: true, value: args.slice() };
    case "token":
      return { handled: true, value: context.resolveToken ? context.resolveToken(toText(args[0])) : context.resolve(toText(args[0])) };
    case "display":
      return { handled: true, value: context.resolveDisplay ? context.resolveDisplay(toText(args[0])) : context.resolve(toText(args[0])) };
    case "label":
      return { handled: true, value: context.resolveLabel ? context.resolveLabel(toText(args[0])) : context.resolve(toText(args[0])) };
    case "pow":
    case "power": {
      const base = toNumber(args[0]) ?? 0;
      const exponent = toNumber(args[1]) ?? 0;
      return { handled: true, value: finiteOrZero(base ** exponent) };
    }
    case "sqrt": {
      const value = toNumber(args[0]) ?? 0;
      return { handled: true, value: value < 0 ? 0 : Math.sqrt(value) };
    }
    case "log": {
      const value = toNumber(args[0]) ?? 0;
      const base = toNumber(args[1]) ?? 10;
      if (value <= 0 || base <= 0 || base === 1) return { handled: true, value: 0 };
      if (base === 10) return { handled: true, value: Math.log10(value) };
      if (base === 2) return { handled: true, value: Math.log2(value) };
      return { handled: true, value: Math.log(value) / Math.log(base) };
    }
    case "ln": {
      const value = toNumber(args[0]) ?? 0;
      return { handled: true, value: value <= 0 ? 0 : Math.log(value) };
    }
    case "log10": {
      const value = toNumber(args[0]) ?? 0;
      return { handled: true, value: value <= 0 ? 0 : Math.log10(value) };
    }
    case "exp":
      return { handled: true, value: finiteOrZero(Math.exp(toNumber(args[0]) ?? 0)) };
    case "trunc": {
      const value = toNumber(args[0]) ?? 0;
      const places = Math.trunc(toNumber(args[1]) ?? 0);
      const factor = 10 ** places;
      return { handled: true, value: Math.trunc(value * factor) / factor };
    }
    case "sign":
      return { handled: true, value: Math.sign(toNumber(args[0]) ?? 0) };
    case "clamp": {
      const value = toNumber(args[0]) ?? 0;
      const minimum = toNumber(args[1]) ?? value;
      const maximum = toNumber(args[2]) ?? value;
      return { handled: true, value: Math.min(Math.max(value, minimum), maximum) };
    }
    case "product": {
      const values = numericArgs(args);
      return { handled: true, value: values.reduce((total, value) => total * value, 1) };
    }
    case "median": {
      const values = numericArgs(args).sort((left, right) => left - right);
      if (values.length === 0) return { handled: true, value: 0 };
      const middle = Math.floor(values.length / 2);
      const value =
        values.length % 2 === 1 ? values[middle]! : (values[middle - 1]! + values[middle]!) / 2;
      return { handled: true, value };
    }
    case "mode": {
      const values = numericArgs(args);
      const counts = new Map<number, number>();
      let best = values[0] ?? 0;
      let bestCount = 0;
      for (const value of values) {
        const count = (counts.get(value) ?? 0) + 1;
        counts.set(value, count);
        if (count > bestCount) {
          best = value;
          bestCount = count;
        }
      }
      return { handled: true, value: bestCount === 0 ? 0 : best };
    }
    case "percentage": {
      const part = toNumber(args[0]) ?? 0;
      const whole = toNumber(args[1]) ?? 0;
      const places = Math.max(0, Math.trunc(toNumber(args[2]) ?? 2));
      if (whole === 0) return { handled: true, value: 0 };
      return { handled: true, value: Number(((part / whole) * 100).toFixed(places)) };
    }
    case "gcd":
      return {
        handled: true,
        value: greatestCommonDivisor(toNumber(args[0]) ?? 0, toNumber(args[1]) ?? 0),
      };
    case "lcm": {
      const left = Math.abs(Math.trunc(toNumber(args[0]) ?? 0));
      const right = Math.abs(Math.trunc(toNumber(args[1]) ?? 0));
      if (left === 0 || right === 0) return { handled: true, value: 0 };
      return { handled: true, value: (left / greatestCommonDivisor(left, right)) * right };
    }
    case "indexOf":
      return { handled: true, value: toText(args[0]).indexOf(toText(args[1])) };
    case "lastIndexOf":
      return { handled: true, value: toText(args[0]).lastIndexOf(toText(args[1])) };
    case "left": {
      const count = Math.max(0, Math.trunc(toNumber(args[1]) ?? 0));
      return { handled: true, value: toText(args[0]).slice(0, count) };
    }
    case "right": {
      const text = toText(args[0]);
      const count = Math.max(0, Math.trunc(toNumber(args[1]) ?? 0));
      return { handled: true, value: count === 0 ? "" : text.slice(Math.max(0, text.length - count)) };
    }
    case "padStart": {
      const text = toText(args[0]);
      const length = Math.max(0, Math.trunc(toNumber(args[1]) ?? 0));
      const fill = toText(args[2] ?? " ") || " ";
      return { handled: true, value: text.padStart(length, fill) };
    }
    case "padEnd": {
      const text = toText(args[0]);
      const length = Math.max(0, Math.trunc(toNumber(args[1]) ?? 0));
      const fill = toText(args[2] ?? " ") || " ";
      return { handled: true, value: text.padEnd(length, fill) };
    }
    case "trimStart":
      return { handled: true, value: toText(args[0]).trimStart() };
    case "trimEnd":
      return { handled: true, value: toText(args[0]).trimEnd() };
    case "titleCase":
      return {
        handled: true,
        value: toText(args[0]).replace(
          /(^|\s)(\S)/g,
          (_match, space: string, character: string) => `${space}${character.toUpperCase()}`,
        ),
      };
    case "wordCount": {
      const text = toText(args[0]).trim();
      return { handled: true, value: text ? text.split(/\s+/).length : 0 };
    }
    case "urlEncode":
      return { handled: true, value: encodeURIComponent(toText(args[0])) };
    case "urlDecode": {
      const text = toText(args[0]);
      try {
        return { handled: true, value: decodeURIComponent(text) };
      } catch {
        return { handled: true, value: text };
      }
    }
    case "base64Encode":
      return { handled: true, value: base64EncodeText(toText(args[0])) };
    case "base64Decode":
      return { handled: true, value: base64DecodeText(toText(args[0])) };
    case "htmlEscape":
      return {
        handled: true,
        value: toText(args[0])
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;")
          .replace(/'/g, "&#39;"),
      };
    case "stripHtml":
      return {
        handled: true,
        value: toText(args[0])
          .replace(/<[^>]*>/g, "")
          .replace(/&nbsp;/gi, " ")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&amp;/g, "&"),
      };
    case "slugify":
      return {
        handled: true,
        value: toText(args[0])
          .normalize("NFKD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, ""),
      };
    case "normalizeWhitespace":
      return { handled: true, value: toText(args[0]).replace(/\s+/g, " ").trim() };
    case "replaceFirst": {
      const text = toText(args[0]);
      const find = toText(args[1]);
      const replacement = toText(args[2]);
      if (!find) return { handled: true, value: text };
      const index = text.indexOf(find);
      return {
        handled: true,
        value: index < 0 ? text : text.slice(0, index) + replacement + text.slice(index + find.length),
      };
    }
    case "regexExtract": {
      const regex = regexFrom(args[1]);
      if (!regex) return { handled: true, value: "" };
      const match = regex.exec(toText(args[0]));
      if (!match) return { handled: true, value: "" };
      if (args[2] === undefined) return { handled: true, value: match[1] ?? match[0] ?? "" };
      const group = Math.trunc(toNumber(args[2]) ?? 0);
      return { handled: true, value: match[group] ?? "" };
    }
    case "parseDate": {
      const date = parseDate(args[0]);
      return {
        handled: true,
        value: date ? formatDateResult(date, isDateOnlyInput(args[0])) : "",
      };
    }
    case "dateOnly": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? formatDateValue(date, "yyyy-MM-dd") : "" };
    }
    case "startOfDay": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? formatDateValue(date, "yyyy-MM-dd") : "" };
    }
    case "endOfDay": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? `${formatDateValue(date, "yyyy-MM-dd")}T23:59:59` : "" };
    }
    case "startOfWeek": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? formatDateValue(startOfWeekDate(date), "yyyy-MM-dd") : "" };
    }
    case "endOfWeek": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? formatDateValue(endOfWeekDate(date), "yyyy-MM-dd") : "" };
    }
    case "startOfMonth": {
      const date = parseDate(args[0]);
      return {
        handled: true,
        value: date
          ? formatDateValue(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)), "yyyy-MM-dd")
          : "",
      };
    }
    case "endOfMonth": {
      const date = parseDate(args[0]);
      return {
        handled: true,
        value: date
          ? formatDateValue(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)), "yyyy-MM-dd")
          : "",
      };
    }
    case "startOfYear": {
      const date = parseDate(args[0]);
      return {
        handled: true,
        value: date ? formatDateValue(new Date(Date.UTC(date.getUTCFullYear(), 0, 1)), "yyyy-MM-dd") : "",
      };
    }
    case "endOfYear": {
      const date = parseDate(args[0]);
      return {
        handled: true,
        value: date ? formatDateValue(new Date(Date.UTC(date.getUTCFullYear(), 11, 31)), "yyyy-MM-dd") : "",
      };
    }
    case "addBusinessDays": {
      const date = parseDate(args[0]);
      if (!date) return { handled: true, value: "" };
      const amount = toNumber(args[1]) ?? 0;
      const result = addBusinessDaysValue(date, amount, holidaySet(args[2]));
      return { handled: true, value: formatDateResult(result, isDateOnlyInput(args[0])) };
    }
    case "isBefore":
      return { handled: true, value: compareRelational(args[0], args[1], "<") };
    case "isAfter":
      return { handled: true, value: compareRelational(args[0], args[1], ">") };
    case "isBetween":
      return {
        handled: true,
        value:
          compareRelational(args[0], args[1], ">=") && compareRelational(args[0], args[2], "<="),
      };
    case "isWeekend": {
      const date = parseDate(args[0]);
      return { handled: true, value: date ? date.getUTCDay() === 0 || date.getUTCDay() === 6 : false };
    }
    case "age": {
      const born = parseDate(args[0]);
      const on = args[1] === undefined ? (context.now ?? new Date()) : parseDate(args[1]);
      if (!born || !on) return { handled: true, value: 0 };
      return { handled: true, value: wholeYearsBetween(born, on) };
    }
    case "default":
      return { handled: true, value: args.find((arg) => !isEmpty(arg)) ?? null };
    case "ifError":
    case "try":
      return { handled: true, value: args[0] ?? null };
    case "switch":
      return { handled: true, value: args[0] ?? null };
    case "between":
    case "inRange":
      return {
        handled: true,
        value:
          compareRelational(args[0], args[1], ">=") && compareRelational(args[0], args[2], "<="),
      };
    case "isBlank":
      return { handled: true, value: isEmpty(args[0]) };
    case "isNull":
      return { handled: true, value: args[0] === null || args[0] === undefined };
    case "isNumber":
      return { handled: true, value: typeof args[0] !== "boolean" && toNumber(args[0]) !== null };
    case "isText":
      return { handled: true, value: typeof args[0] === "string" };
    case "isBoolean":
      return { handled: true, value: typeof args[0] === "boolean" };
    case "isArray":
      return { handled: true, value: Array.isArray(args[0]) };
    case "typeOf": {
      const value = args[0];
      const kind =
        value === null || value === undefined
          ? "null"
          : Array.isArray(value)
            ? "list"
            : typeof value === "number"
              ? "number"
              : typeof value === "boolean"
                ? "boolean"
                : typeof value === "string"
                  ? "text"
                  : "object";
      return { handled: true, value: kind };
    }
    default:
      return { handled: false };
  }
}
