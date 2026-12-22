import type { AchieveField, AchieveForm, FormTree } from "../../../achieve/types";
import type { ConversionIssue } from "../../model/types";
import { toFieldIdentifier, uniqueFieldIdentifier } from "../../model/types";
import { translateAchieveExpression } from "../../expression/achieve-translation";

export function booleanProp(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(lower)) return true;
    if (["false", "0", "no", "off", ""].includes(lower)) return false;
  }
  return fallback;
}

export function textProp(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim() !== "") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

export function numberProp(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

export interface ConvertContext {
  tree: FormTree;
  usedKeys: Set<string>;
  issues: ConversionIssue[];
  path: string[];
  pendingScripts: PendingAchieveScript[];
  /** Original Achieve token text keyed by flattened/converted identifier. */
  tokenPaths: Record<string, string>;
  /** Nested subform token paths (`Parent:child` / `Parent/child`) known in the tree. */
  knownTokenPaths: Set<string>;
}

export interface PendingAchieveScript {
  source: string;
  fieldKey: string;
  scriptName: string;
  path: string;
  localKeys: Map<string, string>;
}

export function issue(ctx: ConvertContext, severity: ConversionIssue["severity"], code: string, message: string, path?: string): void {
  ctx.issues.push({ severity, code, message, path: path ?? ctx.path.join(".") });
}

/** Record original vendor token text for colon paths and nested subform paths. */
export function recordAchieveTokenPaths(ctx: ConvertContext, source: unknown): void {
  if (typeof source !== "string" || source.trim() === "" || !source.includes("{")) return;
  for (const match of source.matchAll(/\{([^{}]+)\}/g)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    const colon = raw.indexOf(":");
    if (colon > 0) {
      const prefix = raw.slice(0, colon).trim().toLowerCase();
      const suffix = raw.slice(colon + 1).trim().toLowerCase();
      if (prefix === "querystring" || prefix === "token") continue;
      if (suffix === "display" || suffix === "label") continue;
    }
    const identifier = toFieldIdentifier(raw);
    if (identifier && identifier !== raw && !(identifier in ctx.tokenPaths)) {
      ctx.tokenPaths[identifier] = raw;
    }
  }
}

export function condition(
  source: unknown,
  ctx: ConvertContext,
  localKeys: Map<string, string>,
  path: string,
): string | undefined {
  if (typeof source !== "string" || source.trim() === "") return undefined;
  recordAchieveTokenPaths(ctx, source);
  const translated = translateAchieveExpressionWithKeys(source, localKeys, path, { knownTokenPaths: ctx.knownTokenPaths });
  if (translated.issues.length) ctx.issues.push(...translated.issues);
  return translated.expression;
}

/**
 * AchieveForms tokens are `{dataName}`; nested references use `/` or `:`.
 * Local keys are resolved through the model's assigned converted keys first.
 */
export function translateAchieveExpressionWithKeys(
  source: string,
  localKeys: Map<string, string>,
  path?: string,
  options?: { knownTokenPaths?: Iterable<string> },
) {
  // Rewrite exact tokens before translating so renamed keys stay resolvable.
  const rewritten = source.replace(/\{([^{}]+)\}/g, (match, raw: string) => {
    const trimmed = raw.trim();
    if (localKeys.has(trimmed)) return `{${localKeys.get(trimmed)}}`;
    return match;
  });
  const fieldTokens = new Set<string>();
  for (const [raw, key] of localKeys) {
    fieldTokens.add(raw);
    fieldTokens.add(key);
  }
  return translateAchieveExpression(rewritten, path, { fieldTokens, knownTokenPaths: options?.knownTokenPaths });
}

export function fieldRawName(field: AchieveField, index: number): string {
  const props = field.props ?? {};
  return textProp(props.dataName) ?? textProp(field.id) ?? textProp(props.label) ?? `${field.type || "field"}_${index + 1}`;
}

export function assignModelKeys(model: AchieveForm, ctx: ConvertContext): Map<string, string> {
  const keys = new Map<string, string>();
  model.sections?.forEach((section) => {
    section.fields?.forEach((field, index) => {
      const raw = fieldRawName(field, index);
      if (!keys.has(raw)) {
        keys.set(raw, uniqueFieldIdentifier(raw, ctx.usedKeys, `${field.type || "field"}_field`));
      }
    });
  });
  return keys;
}
