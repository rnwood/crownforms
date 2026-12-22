/** Convert a value to the string used by AchieveForms' comparison operators. */
export function toComparableString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export function isTruthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return Boolean(value);
}

const NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && NUMERIC_RE.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const UK_DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const ISO_LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;

export function toTimestamp(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const iso = DATE_ONLY_RE.exec(trimmed);
  if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const uk = UK_DATE_RE.exec(trimmed);
  if (uk) return Date.UTC(Number(uk[3]), Number(uk[2]) - 1, Number(uk[1]));
  const local = ISO_LOCAL_DATETIME_RE.exec(trimmed);
  if (local) {
    return Date.UTC(
      Number(local[1]),
      Number(local[2]) - 1,
      Number(local[3]),
      Number(local[4]),
      Number(local[5]),
      Number(local[6] ?? 0),
      Number((local[7] ?? "").padEnd(3, "0") || 0),
    );
  }
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(trimmed)) {
    const parsed = Date.parse(trimmed.replace(" ", "T"));
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

export function compareRelational(left: unknown, right: unknown, operator: string): boolean {
  const leftNumber = toFiniteNumber(left);
  const rightNumber = toFiniteNumber(right);
  let a: number | string;
  let b: number | string;
  if (leftNumber !== null && rightNumber !== null) {
    a = leftNumber;
    b = rightNumber;
  } else {
    const leftTime = toTimestamp(left);
    const rightTime = toTimestamp(right);
    if (leftTime !== null && rightTime !== null) {
      a = leftTime;
      b = rightTime;
    } else {
      a = toComparableString(left);
      b = toComparableString(right);
    }
  }
  switch (operator) {
    case ">":
      return a > b;
    case ">=":
      return a >= b;
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    default:
      return false;
  }
}

export function regexFromAchievePattern(pattern: string): RegExp {
  const trimmed = pattern.trim();
  const literal = /^\/([\s\S]*)\/([a-z]*)$/.exec(trimmed);
  if (literal) {
    try {
      return new RegExp(literal[1]!, literal[2]!.replace(/[gy]/g, ""));
    } catch {
      // Fall through and treat as a plain pattern.
    }
  }
  return new RegExp(pattern);
}

export function containsValue(left: unknown, right: unknown, caseInsensitive: boolean): boolean {
  if (left === null || left === undefined) return false;
  const needle = toComparableString(right);
  if (Array.isArray(left)) {
    return left.some((item) =>
      caseInsensitive
        ? toComparableString(item).toLocaleLowerCase().includes(needle.toLocaleLowerCase())
        : toComparableString(item).includes(needle),
    );
  }
  const haystack = toComparableString(left);
  return caseInsensitive
    ? haystack.toLocaleLowerCase().includes(needle.toLocaleLowerCase())
    : haystack.includes(needle);
}

export function parseDateValue(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const iso = DATE_ONLY_RE.exec(trimmed);
  if (iso) return new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
  const uk = UK_DATE_RE.exec(trimmed);
  if (uk) return new Date(Date.UTC(Number(uk[3]), Number(uk[2]) - 1, Number(uk[1])));
  const local = ISO_LOCAL_DATETIME_RE.exec(trimmed);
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
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : new Date(parsed);
}

export function flattenArgs(args: unknown[]): unknown[] {
  return args.flatMap((arg) => (Array.isArray(arg) ? flattenArgs(arg) : [arg]));
}

export function numericArray(args: unknown[]): number[] {
  return flattenArgs(args)
    .map((value) => toFiniteNumber(value))
    .filter((value): value is number => value !== null);
}
