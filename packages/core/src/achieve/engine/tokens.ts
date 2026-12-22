import {
  evaluateCondition,
  interpolateString,
  toComparableString,
  type ExpressionContext,
} from "../expressions";
import { canonicaliseChoiceValue, getChoices, getFieldLabel } from "./choices";
import type { EngineHost } from "./host";
import { formatTime, indicesRemain, isoDateFromDate } from "./model";
import type { FieldDescriptor } from "./types";

export function expressionContext(host: EngineHost, scope: string): ExpressionContext {
  return {
    resolveToken: (path) => host.resolveToken(path, scope),
    resolveTokenCollection: (path) => resolveTokenCollection(host, path),
    now: host.now,
    functions: {
      now: () => host.now.toISOString(),
      today: () => isoDateFromDate(host.now),
    },
  };
}

export function evaluateConditionInScope(
  host: EngineHost,
  expression: string | null | undefined,
  scope: string,
  fallback = true,
): boolean {
  if (typeof expression !== "string" || expression.trim() === "") return fallback;
  const result = evaluateCondition(expression, host.expressionContext(scope), fallback);
  return result;
}

export function tokensFor(host: EngineHost): Record<string, unknown> {
  const base: Record<string, unknown> = {
    product1: "self",
    product: "crownforms",
    form_name: host.tree.root.formName,
    form_id: host.tree.root.props?.id ?? "",
    today: isoDateFromDate(host.now),
    current_date: isoDateFromDate(host.now),
    current_time: formatTime(host.now),
  };
  return { ...base, ...(host.options.tokens ?? {}) };
}

export function resolveSubformValue(host: EngineHost, descriptor: FieldDescriptor, parentScope: string): unknown {
  const runtimeKey = host.runtimeKey(descriptor, parentScope);
  if (host.isRepeatable(descriptor)) {
    const ids = host.instances[runtimeKey] ?? [];
    return ids.map((id) => host.buildRowObject(descriptor, `${runtimeKey}#${id}`));
  }
  return host.buildRowObject(descriptor, runtimeKey);
}

export function buildRowObject(host: EngineHost, descriptor: FieldDescriptor, scope: string): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const child of descriptor.children) {
    const key = host.runtimeKey(child, scope);
    if (child.field.type === "subform") {
      row[child.dataName] = host.resolveSubformValue(child, scope);
    } else {
      row[child.dataName] = host.values[key] ?? "";
    }
  }
  return row;
}

export function firstInstanceKey(host: EngineHost, descriptor: FieldDescriptor, parentScope: string): string | null {
  const key = host.runtimeKey(descriptor, parentScope);
  if (!host.isRepeatable(descriptor)) return key;
  const ids = host.instances[key] ?? [];
  return ids.length > 0 ? `${key}#${ids[0]}` : null;
}

export function resolveRuntimePath(
  host: EngineHost,
  descriptor: FieldDescriptor,
  scope: string,
  segments: string[],
): { found: boolean; value: unknown; key?: string; finalDescriptor?: FieldDescriptor } {
  let currentDescriptor = descriptor;
  let currentKey = host.runtimeKey(descriptor, scope);
  let isSubformLeaf = descriptor.field.type === "subform";
  // When descending into a repeatable subform, tokens address its first
  // instance (e.g. `{items/name}` resolves the first item's name).
  if (isSubformLeaf && segments.length > 0 && host.isRepeatable(currentDescriptor)) {
    const ids = host.instances[currentKey] ?? [];
    if (ids.length === 0) return { found: true, value: [], key: currentKey, finalDescriptor: currentDescriptor };
    currentKey = `${currentKey}#${ids[0]}`;
  }
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    if (!isSubformLeaf) return { found: false, value: undefined };
    const child = currentDescriptor.children.find((candidate) => candidate.dataName === segment && candidate.parent === currentDescriptor);
    if (!child) return { found: false, value: undefined };
    currentKey = `${currentKey}/${segment}`;
    currentDescriptor = child;
    isSubformLeaf = child.field.type === "subform";
    if (child.field.type === "subform" && host.isRepeatable(child) && index < segments.length - 1) {
      const ids = host.instances[currentKey] ?? [];
      if (ids.length === 0) {
        return { found: true, value: [], key: currentKey, finalDescriptor: child };
      }
      currentKey = `${currentKey}#${ids[0]}`;
    }
  }
  if (isSubformLeaf) {
    // The token refers to a subform value. Build a row (or an array of rows)
    // from the resolved runtime key.
    if (host.isRepeatable(currentDescriptor)) {
      const ids = host.instances[currentKey] ?? [];
      return {
        found: true,
        value: ids.map((id) => host.buildRowObject(currentDescriptor, `${currentKey}#${id}`)),
        key: currentKey,
        finalDescriptor: currentDescriptor,
      };
    }
    return {
      found: true,
      value: host.buildRowObject(currentDescriptor, currentKey),
      key: currentKey,
      finalDescriptor: currentDescriptor,
    };
  }
  return { found: true, value: host.values[currentKey], key: currentKey, finalDescriptor: currentDescriptor };
}

export function resolveRelativePath(
  host: EngineHost,
  scope: string,
  path: string,
): { found: boolean; value: unknown; descriptor?: FieldDescriptor; key?: string } {
  if (!scope) return { found: false, value: undefined };
  const segments = path.split("/");
  let currentScope = scope;
  let currentDescriptor: FieldDescriptor | undefined;
  let currentKey = "";
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    if (index === 0) {
      // Find the field within the subform that owns this scope.
      const ownerDesc = host.descriptorOwningScope(currentScope);
      if (!ownerDesc) return { found: false, value: undefined };
      currentDescriptor = ownerDesc.children.find((candidate) => candidate.dataName === segment && candidate.parent === ownerDesc);
      if (!currentDescriptor) return { found: false, value: undefined };
      currentKey = `${currentScope}/${segment}`;
    } else {
      if (!currentDescriptor || currentDescriptor.field.type !== "subform") return { found: false, value: undefined };
      const child = currentDescriptor.children.find((candidate) => candidate.dataName === segment && candidate.parent === currentDescriptor);
      if (!child) return { found: false, value: undefined };
      currentDescriptor = child;
      currentKey = `${currentKey}/${segment}`;
    }
    if (currentDescriptor.field.type === "subform" && host.isRepeatable(currentDescriptor)) {
      const ids = host.instances[currentKey] ?? [];
      if (indicesRemain(segments, index)) {
        if (ids.length === 0) return { found: false, value: undefined };
        currentKey = `${currentKey}#${ids[0]}`;
        currentScope = currentKey;
      }
    } else if (currentDescriptor.field.type === "subform") {
      currentScope = currentKey;
    }
  }
  if (!currentDescriptor) return { found: false, value: undefined };
  if (currentDescriptor.field.type === "subform") {
    return { found: true, value: host.resolveSubformValue(currentDescriptor, currentScope), descriptor: currentDescriptor, key: currentKey };
  }
  void currentScope;
  return { found: true, value: host.values[currentKey], descriptor: currentDescriptor, key: currentKey };
}

/** Find the subform descriptor whose instance(s) use `scope`. */
export function descriptorOwningScope(host: EngineHost, scope: string): FieldDescriptor | undefined {
  // Template key of the owning subform is the scope with #ids removed.
  const template = scope.replace(/#[^/]+/g, "");
  const descriptor = host.descriptorsByTemplate.get(template);
  return descriptor?.field.type === "subform" ? descriptor : undefined;
}

export function findRootField(host: EngineHost, path: string): FieldDescriptor | undefined {
  const first = path.split("/")[0] ?? "";
  return host.rootFieldsByName.get(first);
}

export function applyTokenModifier(
  host: EngineHost,
  value: unknown,
  modifier: string | null,
  descriptor?: FieldDescriptor,
  resolvedKey?: string,
  scope?: string,
): unknown {
  if (!modifier) return value;
  const lower = modifier.toLowerCase();
  if (lower === "value" || lower === "select") return value;
  if (lower === "display" || lower === "label") {
    if (lower === "label" && (value === undefined || value === null || value === "")) {
      return descriptor ? interpolateString(getFieldLabel(descriptor.field), (p) => host.resolveToken(p, scope ?? "")) : "";
    }
    if (!descriptor) return toComparableString(value);
    const lookupChoices = resolvedKey ? host.lookupStates[resolvedKey]?.choices : undefined;
    const choices = getChoices(descriptor.field, lookupChoices);
    if (choices.length === 0) return toComparableString(value);
    const toLabel = (item: unknown) => choices.find((choice) => choice.value === canonicaliseChoiceValue(item))?.label ?? toComparableString(item);
    if (Array.isArray(value)) return value.map(toLabel).join(", ");
    if (value === "" || value === null || value === undefined) return "";
    return toLabel(value);
  }
  if (resolvedKey) {
    const derived = host.values[`${resolvedKey}:${modifier}`];
    if (derived !== undefined) return derived;
  }
  return value;
}

/**
 * Resolve a token path that descends into a repeatable subform as the list of
 * values across every instance (used by aggregate functions such as `sum`).
 */
export function resolveTokenCollection(host: EngineHost, path: string): unknown {
  let cleaned = path.trim();
  if (cleaned.startsWith("#")) cleaned = cleaned.slice(1);
  if (!cleaned) return undefined;
  const colon = cleaned.indexOf(":");
  const base = colon >= 0 ? cleaned.slice(0, colon).trim() : cleaned;
  const modifier = colon >= 0 ? cleaned.slice(colon + 1).trim() : null;
  const segments = base.split("/");
  if (segments.length < 2) return undefined;
  const rootDescriptor = host.findRootField(segments[0] ?? "");
  if (!rootDescriptor || rootDescriptor.field.type !== "subform" || !host.isRepeatable(rootDescriptor)) {
    return undefined;
  }
  const runtimeKey = host.runtimeKey(rootDescriptor, "");
  const ids = host.instances[runtimeKey] ?? [];
  const relativePath = `${segments.slice(1).join("/")}${modifier ? `:${modifier}` : ""}`;
  return ids.map((id) => host.resolveToken(relativePath, `${runtimeKey}#${id}`));
}

export function resolveToken(host: EngineHost, path: string, scope = ""): unknown {
  let cleaned = path.trim();
  if (cleaned.startsWith("#")) cleaned = cleaned.slice(1);
  if (!cleaned) return "";

  // Query-string tokens.
  const queryMatch = /^querystring:(.+)$/i.exec(cleaned);
  if (queryMatch) return host.options.query?.[queryMatch[1]!] ?? "";

  const colon = cleaned.indexOf(":");
  const base = colon >= 0 ? cleaned.slice(0, colon).trim() : cleaned;
  const modifier = colon >= 0 ? cleaned.slice(colon + 1).trim() : null;

  // Built-in time tokens always win over field lookups.
  const builtin = host.tokens();
  if (!host.findRootField(base.split("/")[0] ?? "") && Object.prototype.hasOwnProperty.call(builtin, base)) {
    return host.applyTokenModifier(builtin[base], modifier);
  }
  if ((base === "today" || base === "current_time" || base === "current_date") && !host.findRootField(base)) {
    return host.applyTokenModifier(builtin[base], modifier);
  }

  // 1. Relative resolution inside the current subform scope.
  const relative = host.resolveRelativePath(scope, base);
  if (relative.found) {
    return host.applyTokenModifier(relative.value, modifier, relative.descriptor, relative.key, scope);
  }

  // 2. Root-level field or subform path.
  const segments = base.split("/");
  const rootDescriptor = host.findRootField(base);
  if (rootDescriptor) {
    const resolved = host.resolveRuntimePath(rootDescriptor, "", segments.slice(1));
    if (resolved.found) {
      return host.applyTokenModifier(resolved.value, modifier, resolved.finalDescriptor, resolved.key, "");
    }
  }

  // 3. Extra tokens supplied by the host.
  if (Object.prototype.hasOwnProperty.call(builtin, base)) {
    return host.applyTokenModifier(builtin[base], modifier);
  }

  // 4. Derived/map tokens stored directly, e.g. `address:lat`.
  if (modifier) {
    const direct = host.values[`${base}:${modifier}`];
    if (direct !== undefined) return direct;
  }
  return "";
}
