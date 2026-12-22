/**
 * Small, deterministic set of value methods that mapped vendor expressions may
 * call on runtime values (for example `trimPC.trim()` in an AchieveForms
 * button script). Calls are executed as pure string/array conversions rather
 * than by dynamic property lookup on arbitrary objects.
 */
export const SAFE_VALUE_METHODS = new Set<string>([
  "trim",
  "trimStart",
  "trimEnd",
  "toLowerCase",
  "toUpperCase",
  "replace",
  "replaceAll",
  "substring",
  "substr",
  "slice",
  "split",
  "concat",
  "padStart",
  "padEnd",
  "includes",
  "startsWith",
  "endsWith",
  "indexOf",
  "lastIndexOf",
  "toString",
  "valueOf",
  "join",
]);

export function callSafeValueMethod(method: string, value: unknown, args: unknown[]): unknown {
  if (!SAFE_VALUE_METHODS.has(method)) throw new Error(`Unsupported script value method "${method}"`);
  if (value === null || value === undefined) return method === "toString" || method === "valueOf" ? String(value) : "";
  switch (method) {
    case "toString":
    case "valueOf":
      return method === "toString" ? String(value) : value;
    case "join":
      return Array.isArray(value) ? value.map((item) => (item === null || item === undefined ? "" : String(item))).join(String(args[0] ?? ",")) : String(value);
    default: {
      const text = String(value);
      switch (method) {
        case "trim":
          return text.trim();
        case "trimStart":
          return text.trimStart();
        case "trimEnd":
          return text.trimEnd();
        case "toLowerCase":
          return text.toLowerCase();
        case "toUpperCase":
          return text.toUpperCase();
        case "replace":
          return text.replace(String(args[0] ?? ""), String(args[1] ?? ""));
        case "replaceAll":
          return text.replaceAll(String(args[0] ?? ""), String(args[1] ?? ""));
        case "substring":
          return text.substring(Number(args[0] ?? 0), args.length > 1 ? Number(args[1]) : undefined);
        case "substr":
          return text.substr(Number(args[0] ?? 0), args.length > 1 ? Number(args[1]) : undefined);
        case "slice":
          return text.slice(Number(args[0] ?? 0), args.length > 1 ? Number(args[1]) : undefined);
        case "split":
          return text.split(args.length > 0 ? String(args[0]) : "");
        case "concat":
          return text.concat(...args.map((arg) => String(arg)));
        case "padStart":
          return text.padStart(Number(args[0] ?? 0), args.length > 1 ? String(args[1]) : " ");
        case "padEnd":
          return text.padEnd(Number(args[0] ?? 0), args.length > 1 ? String(args[1]) : " ");
        case "includes":
          return text.includes(String(args[0] ?? ""));
        case "startsWith":
          return text.startsWith(String(args[0] ?? ""));
        case "endsWith":
          return text.endsWith(String(args[0] ?? ""));
        case "indexOf":
          return text.indexOf(String(args[0] ?? ""));
        case "lastIndexOf":
          return text.lastIndexOf(String(args[0] ?? ""));
        default:
          throw new Error(`Unsupported script value method "${method}"`);
      }
    }
  }
}
