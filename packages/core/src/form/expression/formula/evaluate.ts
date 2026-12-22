import { CrownFormulaError, type CrownFormulaContext, type CrownFormulaNode } from "./types";
import { compareRelational, containsValue, dateTimestamp, evaluateBuiltin, isTruthy, regexFrom, toNumber, toText, valuesEqual } from "./functions";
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
        case "-": {
          const numericLeft = toNumber(left);
          const numericRight = toNumber(right);
          if (numericLeft !== null && numericRight !== null) return numericLeft - numericRight;
          const leftTime = dateTimestamp(left);
          const rightTime = dateTimestamp(right);
          if (leftTime !== null && rightTime !== null) return leftTime - rightTime;
          return (numericLeft ?? 0) - (numericRight ?? 0);
        }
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
      if (name === "ifError" || name === "try") {
        try {
          return rawArgs[0] ? lazy(rawArgs[0]) : null;
        } catch {
          return rawArgs[1] ? lazy(rawArgs[1]) : null;
        }
      }
      if (name === "switch") {
        const value = rawArgs[0] ? lazy(rawArgs[0]) : null;
        const rest = rawArgs.slice(1);
        const hasDefault = rest.length % 2 === 1;
        const pairCount = hasDefault ? rest.length - 1 : rest.length;
        for (let index = 0; index < pairCount; index += 2) {
          const caseValue = rest[index] ? lazy(rest[index]!) : null;
          if (valuesEqual(value, caseValue)) {
            return rest[index + 1] ? lazy(rest[index + 1]!) : null;
          }
        }
        return hasDefault && rest[rest.length - 1] ? lazy(rest[rest.length - 1]!) : null;
      }
      if (name === "display" || name === "label") {
        // The first argument names the field whose display text or label is
        // wanted. Pass the identifier path itself rather than its evaluated
        // value so path-based resolvers (such as FormEngine) can resolve it.
        const raw = rawArgs[0];
        const target =
          raw && raw.type === "identifier"
            ? raw.path.join(".")
            : raw
              ? toText(lazy(raw))
              : "";
        if (name === "display") {
          return context.resolveDisplay ? context.resolveDisplay(target) : context.resolve(target);
        }
        return context.resolveLabel ? context.resolveLabel(target) : context.resolve(target);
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
