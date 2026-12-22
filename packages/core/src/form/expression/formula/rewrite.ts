import { formatCrownFormulaSource } from "./format";
import { parseCrownFormula } from "./parser";
import type { CrownFormulaNode } from "./types";

export type CrownIdentifierAliasMap = Record<string, string> | Map<string, string>;

export interface RewriteCrownIdentifiersOptions {
  /** Identifiers that are real field keys and must never be rewritten. */
  reserved?: Iterable<string>;
}

function aliasEntries(aliases: CrownIdentifierAliasMap): Map<string, string> {
  if (aliases instanceof Map) return new Map(aliases);
  const map = new Map<string, string>();
  for (const [alias, target] of Object.entries(aliases)) {
    if (typeof target === "string" && target.trim() !== "") map.set(alias, target);
  }
  return map;
}

function rewriteNode(
  node: CrownFormulaNode,
  aliases: Map<string, string>,
  reserved: Set<string> | undefined,
  state: { changed: boolean },
): CrownFormulaNode {
  switch (node.type) {
    case "identifier": {
      const path = node.path.join(".");
      if (reserved?.has(path)) return node;
      const target = aliases.get(path);
      if (!target || target === path) return node;
      state.changed = true;
      return { type: "identifier", path: target.split(".") };
    }
    case "list":
      return { type: "list", items: node.items.map((item) => rewriteNode(item, aliases, reserved, state)) };
    case "unary":
      return { type: "unary", operator: node.operator, argument: rewriteNode(node.argument, aliases, reserved, state) };
    case "binary":
      return {
        type: "binary",
        operator: node.operator,
        left: rewriteNode(node.left, aliases, reserved, state),
        right: rewriteNode(node.right, aliases, reserved, state),
      };
    case "logical":
      return {
        type: "logical",
        operator: node.operator,
        left: rewriteNode(node.left, aliases, reserved, state),
        right: rewriteNode(node.right, aliases, reserved, state),
      };
    case "conditional":
      return {
        type: "conditional",
        test: rewriteNode(node.test, aliases, reserved, state),
        consequent: rewriteNode(node.consequent, aliases, reserved, state),
        alternate: rewriteNode(node.alternate, aliases, reserved, state),
      };
    case "call":
      // Callee names are function names, not field identifiers.
      return {
        type: "call",
        callee: node.callee,
        arguments: node.arguments.map((argument) => rewriteNode(argument, aliases, reserved, state)),
      };
    default:
      return node;
  }
}

/** Rewrite field identifiers in a Crown Expression AST node using an alias map. */
export function rewriteCrownNodeIdentifiers(
  node: CrownFormulaNode,
  aliases: CrownIdentifierAliasMap,
  options: RewriteCrownIdentifiersOptions = {},
): CrownFormulaNode {
  const map = aliasEntries(aliases);
  if (map.size === 0) return node;
  const reserved = options.reserved ? new Set(options.reserved) : undefined;
  return rewriteNode(node, map, reserved, { changed: false });
}

/**
 * Rewrite field identifiers in a Crown Expression source string using an alias
 * map (for example AchieveForms nested subform token aliases). Unchanged
 * sources are returned verbatim; rewritten sources are formatted from the AST.
 */
export function rewriteCrownIdentifiers(
  source: string,
  aliases: CrownIdentifierAliasMap,
  options: RewriteCrownIdentifiersOptions = {},
): string {
  if (typeof source !== "string" || source.trim() === "") return source;
  const map = aliasEntries(aliases);
  if (map.size === 0) return source;
  const reserved = options.reserved ? new Set(options.reserved) : undefined;
  try {
    const ast = parseCrownFormula(source);
    const state = { changed: false };
    const rewritten = rewriteNode(ast, map, reserved, state);
    return state.changed ? formatCrownFormulaSource(rewritten) : source;
  } catch {
    return source;
  }
}
