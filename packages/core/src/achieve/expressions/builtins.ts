import {
  flattenArgs,
  numericArray,
  parseDateValue,
  toComparableString,
  toFiniteNumber,
} from "./helpers";

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

function formatDate(date: Date, format: string): string {
  const bstOffset = format.includes("BST");
  const working = bstOffset ? new Date(date.getTime() + 3_600_000) : date;
  const year = working.getUTCFullYear();
  const month = working.getUTCMonth() + 1;
  const day = working.getUTCDate();
  const hours = working.getUTCHours();
  const minutes = working.getUTCMinutes();
  const seconds = working.getUTCSeconds();
  const monthsLong = [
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
  const daysLong = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  return format
    .replace(/yyyy/g, String(year))
    .replace(/yy/g, String(year).slice(-2))
    .replace(/MMMM/g, monthsLong[month - 1] ?? "")
    .replace(/MMM/g, (monthsLong[month - 1] ?? "").slice(0, 3))
    .replace(/MM/g, pad(month))
    .replace(/M/g, String(month))
    .replace(/dddd/g, daysLong[working.getUTCDay()] ?? "")
    .replace(/ddd/g, (daysLong[working.getUTCDay()] ?? "").slice(0, 3))
    .replace(/dd/g, pad(day))
    .replace(/d/g, String(day))
    .replace(/HH/g, pad(hours))
    .replace(/H/g, String(hours))
    .replace(/mm/g, pad(minutes))
    .replace(/ss/g, pad(seconds))
    .replace(/BST/g, "");
}

/** Built-in spreadsheet-style functions, excluding the lazy `if`/`and`/`or`/`any` forms. */
export function evaluateBuiltinFunction(name: string, args: unknown[]): unknown {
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
    case "startswith":
      return toComparableString(args[0]).startsWith(toComparableString(args[1]));
    case "endswith":
      return toComparableString(args[0]).endsWith(toComparableString(args[1]));
    case "concat":
      return flattenArgs(args).map(toComparableString).join("");
    case "sum":
    case "total":
      return numericArray(args).reduce((total, value) => total + value, 0);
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
    case "substr":
    case "substring":
      return toComparableString(args[0]).substring(
        toFiniteNumber(args[1]) ?? 0,
        args[2] === undefined ? undefined : (toFiniteNumber(args[1]) ?? 0) + (toFiniteNumber(args[2]) ?? 0),
      );
    case "replaceall":
      return toComparableString(args[0]).replaceAll(
        toComparableString(args[1]),
        toComparableString(args[2]),
      );
    case "replace": {
      const pattern = toComparableString(args[1]);
      const replacement = toComparableString(args[2]);
      try {
        return toComparableString(args[0]).replace(new RegExp(pattern, "g"), replacement);
      } catch {
        return toComparableString(args[0]).replaceAll(pattern, replacement);
      }
    }
    case "dayname": {
      const date = parseDateValue(args[0]);
      return date
        ? new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: "UTC" }).format(date)
        : "";
    }
    case "dateformat": {
      const date = parseDateValue(args[0]);
      if (!date) return "";
      const format = toComparableString(args[1] ?? "dd/MM/yyyy");
      return formatDate(date, format);
    }
    case "datediff": {
      const from = parseDateValue(args[0]);
      const to = parseDateValue(args[1]);
      if (!from || !to) return undefined;
      const unit = toComparableString(args[2] ?? "days").toLowerCase();
      const ms = to.getTime() - from.getTime();
      const divisor: Record<string, number> = {
        milliseconds: 1,
        seconds: 1000,
        minutes: 60_000,
        hours: 3_600_000,
        days: 86_400_000,
        weeks: 604_800_000,
        months: 2_592_000_000,
        years: 31_536_000_000,
      };
      return Math.trunc(ms / (divisor[unit] ?? divisor.days!));
    }
    default:
      return undefined;
  }
}
