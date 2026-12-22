import { evaluateBuiltinFunction } from "./builtins";
import {
  compareRelational,
  containsValue,
  flattenArgs,
  isTruthy,
  regexFromAchievePattern,
  toComparableString,
  toFiniteNumber,
  toTimestamp,
} from "./helpers";
import { compileExpression, parseExpression } from "./parser";
import type { ExpressionContext, ExpressionNode } from "./types";

const BARE_IDENTIFIER_ARGUMENT_POSITIONS: Record<string, number[]> = {
  datediff: [0],
  timediff: [0],
  dateformat: [1],
  timeformat: [1],
};

const COLLECTION_FUNCTIONS = new Set([
  "sum",
  "total",
  "min",
  "max",
  "avg",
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
  "indexofvalue",
  "lastindexofvalue",
]);

function evaluateArgument(
  name: string,
  index: number,
  arg: ExpressionNode,
  context: ExpressionContext,
): unknown {
  if (arg.type === "identifier") {
    if (BARE_IDENTIFIER_ARGUMENT_POSITIONS[name]?.includes(index)) return arg.name;
    if ((name === "format" || name === "dateformat" || name === "timeformat") && index === 1 && /^[A-Za-z]{1,4}$/.test(arg.name)) {
      return arg.name;
    }
    if (name === "format" && index === 2 && /^[A-Za-z]{1,4}$/.test(arg.name)) return arg.name;
  }
  if (arg.type === "token" && COLLECTION_FUNCTIONS.has(name) && context.resolveTokenCollection) {
    const collection = context.resolveTokenCollection(arg.path);
    if (Array.isArray(collection)) return collection;
  }
  return evaluateNode(arg, context);
}

function evaluateCall(node: Extract<ExpressionNode, { type: "call" }>, context: ExpressionContext): unknown {
  const name = node.callee.toLowerCase();
  const evaluate = (arg: ExpressionNode) => evaluateNode(arg, context);
  switch (name) {
    case "if": {
      const condition = evaluate(node.arguments[0] ?? { type: "literal", value: null });
      return isTruthy(condition)
        ? evaluate(node.arguments[1] ?? { type: "literal", value: "" })
        : evaluate(node.arguments[2] ?? { type: "literal", value: "" });
    }
    case "and":
      return node.arguments.every((argument) => isTruthy(evaluate(argument)));
    case "or":
    case "any":
      return node.arguments.some((argument) => isTruthy(evaluate(argument)));
    case "not": {
      if (node.arguments.length <= 1) {
        return !isTruthy(evaluate(node.arguments[0] ?? { type: "literal", value: null }));
      }
      const condition = isTruthy(evaluate(node.arguments[0]!));
      if (node.arguments.length === 2) {
        return condition ? "" : evaluate(node.arguments[1]!);
      }
      // AchieveForms not(condition, falseValue, trueValue): lazy branches.
      return condition ? evaluate(node.arguments[2]!) : evaluate(node.arguments[1]!);
    }
    default:
      break;
  }
  const args = node.arguments.map((argument, index) => evaluateArgument(name, index, argument, context));
  const custom = context.functions?.[name];
  if (custom) return custom(args, context);
  return evaluateBuiltinFunction(name, args, context);
}

export function evaluateNode(node: ExpressionNode, context: ExpressionContext): unknown {
  switch (node.type) {
    case "literal":
      return node.value;
    case "token":
      return context.resolveToken(node.path);
    case "identifier":
      return context.resolveToken(node.name);
    case "unary": {
      const value = evaluateNode(node.argument, context);
      if (node.operator === "!") return !isTruthy(value);
      if (node.operator === "-") return -(toFiniteNumber(value) ?? 0);
      if (node.operator === "+") return toFiniteNumber(value) ?? 0;
      return undefined;
    }
    case "conditional":
      return isTruthy(evaluateNode(node.test, context))
        ? evaluateNode(node.consequent, context)
        : evaluateNode(node.alternate, context);
    case "logical": {
      const left = evaluateNode(node.left, context);
      if (node.operator === "&&") {
        return isTruthy(left) ? evaluateNode(node.right, context) : left;
      }
      return isTruthy(left) ? left : evaluateNode(node.right, context);
    }
    case "call":
      return evaluateCall(node, context);
    case "binary":
      return evaluateBinary(node.operator, evaluateNode(node.left, context), evaluateNode(node.right, context));
    default:
      return undefined;
  }
}

function evaluateBinary(operator: string, left: unknown, right: unknown): unknown {
  switch (operator) {
    case "===":
      return toComparableString(left) === toComparableString(right);
    case "!==":
      return toComparableString(left) !== toComparableString(right);
    case "contains":
      return containsValue(left, right, false);
    case "notcontains":
      return !containsValue(left, right, false);
    case "icontains":
      return containsValue(left, right, true);
    case "noticontains":
      return !containsValue(left, right, true);
    case "matches":
    case "notmatches": {
      if (left === null || left === undefined) return operator === "notmatches";
      let matches = false;
      try {
        matches = regexFromAchievePattern(toComparableString(right)).test(toComparableString(left));
      } catch {
        matches = false;
      }
      return operator === "notmatches" ? !matches : matches;
    }
    case ">":
    case ">=":
    case "<":
    case "<=":
      return compareRelational(left, right, operator);
    case "+": {
      const leftNumber = toFiniteNumber(left);
      const rightNumber = toFiniteNumber(right);
      if (leftNumber !== null && rightNumber !== null) return leftNumber + rightNumber;
      return toComparableString(left) + toComparableString(right);
    }
    case "-": {
      const leftNumber = toFiniteNumber(left);
      const rightNumber = toFiniteNumber(right);
      if (leftNumber !== null && rightNumber !== null) return leftNumber - rightNumber;
      const leftDate = toTimestamp(left);
      const rightDate = toTimestamp(right);
      if (leftDate !== null && rightDate !== null) return leftDate - rightDate;
      return 0;
    }
    case "*":
    case "/":
    case "%": {
      const a = toFiniteNumber(left) ?? 0;
      const b = toFiniteNumber(right) ?? 0;
      if (operator === "*") return a * b;
      if (operator === "/") return b === 0 ? 0 : a / b;
      return b === 0 ? 0 : a % b;
    }
    case "in":
    case "notin": {
      const values = Array.isArray(right)
        ? right.map(toComparableString)
        : toComparableString(right)
            .split(",")
            .map((part) => part.trim());
      const found = values.includes(toComparableString(left));
      return operator === "in" ? found : !found;
    }
    case "instring":
      return containsValue(right, left, true);
    case "instr":
      return containsValue(left, right, true);
    case "inarray": {
      const array = flattenArgs([right]);
      return array.some((item) => toComparableString(item) === toComparableString(left));
    }
    case "hasnovaluelist":
    case "hasvaluelist": {
      const hasValues = Array.isArray(left)
        ? left.length > 0
        : left !== null && left !== undefined && typeof left === "object"
          ? Object.keys(left).length > 0
          : toComparableString(left).trim() !== "";
      return operator === "hasvaluelist" ? hasValues : !hasValues;
    }
    default:
      return undefined;
  }
}

/** Evaluate an AST or source string. Never throws for unknown functions/identifiers. */
export function evaluateExpression(expression: ExpressionNode | string, context: ExpressionContext): unknown {
  const node = typeof expression === "string" ? parseExpression(expression) : expression;
  return evaluateNode(node, context);
}

/** Evaluate a source expression as a boolean, returning `fallback` when it cannot be parsed. */
export function evaluateCondition(
  source: string | null | undefined,
  context: ExpressionContext,
  fallback = false,
): boolean {
  if (typeof source !== "string" || source.trim() === "") return fallback;
  const compiled = compileExpression(source);
  if (!compiled.ast) return fallback;
  try {
    return isTruthy(evaluateNode(compiled.ast, context));
  } catch {
    return fallback;
  }
}

/** Interpolate `{token}` references in a plain string. Unknown tokens become empty strings. */
export function interpolateString(source: string, resolveToken: (path: string) => unknown): string {
  return source.replace(/\{([^{}]+)\}/g, (_match, rawPath: string) => {
    const value = resolveToken(rawPath.trim());
    if (Array.isArray(value)) return value.map(toComparableString).join(", ");
    return toComparableString(value);
  });
}
