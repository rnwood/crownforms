import { CrownFormulaError, type CrownFormulaContext, type CrownFormulaNode } from "./types";
import { compareRelational, containsValue, evaluateBuiltin, isTruthy, regexFrom, toNumber, toText, valuesEqual } from "./functions";
import { parseCrownFormula } from "./parser";

export function evaluateCrownNode(node: CrownFormulaNode, context: CrownFormulaContext): unknown {
  const lazy = (child: CrownFormulaNode): unknown => evaluateCrownNode(child, context);
  switch (node.type) {
    case "literal":
      return node.value;
    case "identifier":
      return context.resolve(node.path.join("."));
    case "list":
      return node.items.map(lazy);
    case "unary": {
      if (node.operator === "not") return !isTruthy(lazy(node.argument));
      const numeric = toNumber(lazy(node.argument)) ?? 0;
      return node.operator === "-" ? -numeric : numeric;
    }
    case "logical": {
      if (node.operator === "and") return isTruthy(lazy(node.left)) && isTruthy(lazy(node.right));
      return isTruthy(lazy(node.left)) || isTruthy(lazy(node.right));
    }
    case "conditional":
      return isTruthy(lazy(node.test)) ? lazy(node.consequent) : lazy(node.alternate);
    case "binary": {
      if (node.operator === "==") return valuesEqual(lazy(node.left), lazy(node.right));
      if (node.operator === "!=") return !valuesEqual(lazy(node.left), lazy(node.right));
      const left = lazy(node.left);
      const right = lazy(node.right);
      switch (node.operator) {
        case "<":
        case "<=":
        case ">":
        case ">=":
          return compareRelational(left, right, node.operator);
        case "+": {
          const a = toNumber(left);
          const b = toNumber(right);
          return a !== null && b !== null ? a + b : Number.NaN;
        }
        case "-":
          return (toNumber(left) ?? 0) - (toNumber(right) ?? 0);
        case "*":
          return (toNumber(left) ?? 0) * (toNumber(right) ?? 0);
        case "/":
          return (toNumber(left) ?? 0) / (toNumber(right) ?? 1);
        case "%":
          return (toNumber(left) ?? 0) % (toNumber(right) ?? 1);
        case "contains":
          return containsValue(left, right, false);
        case "matches": {
          const regex = regexFrom(right);
          return regex ? regex.test(toText(left)) : false;
        }
        case "in":
        case "not in": {
          const list = Array.isArray(right) ? right : toText(right).split(",").map((part) => part.trim());
          const found = list.some((item) => valuesEqual(left, item));
          return node.operator === "in" ? found : !found;
        }
        default:
          return undefined;
      }
    }
    case "call": {
      const name = node.callee;
      const rawArgs = node.arguments;
      if (name === "if") {
        const test = rawArgs[0] ? lazy(rawArgs[0]) : null;
        if (isTruthy(test)) return rawArgs[1] ? lazy(rawArgs[1]) : null;
        return rawArgs[2] ? lazy(rawArgs[2]) : null;
      }
      const custom = context.functions?.[name];
      const args = rawArgs.map(lazy);
      if (custom) return custom(args, context, lazy);
      const builtin = evaluateBuiltin(name, args, context, lazy, rawArgs);
      if (builtin.handled) return builtin.value;
      throw new CrownFormulaError(`Unknown function "${name}"`, 0);
    }
    default:
      return undefined;
  }
}

export function evaluateCrownFormula(source: string, context: CrownFormulaContext): unknown {
  return evaluateCrownNode(parseCrownFormula(source), context);
}

export function evaluateCrownCondition(source: string | null | undefined, context: CrownFormulaContext, fallback = false): boolean {
  if (typeof source !== "string" || source.trim() === "") return fallback;
  try {
    return isTruthy(evaluateCrownFormula(source, context));
  } catch {
    return fallback;
  }
}
