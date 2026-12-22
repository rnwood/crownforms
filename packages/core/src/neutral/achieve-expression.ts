import { parseExpression, type ExpressionNode } from "../expressions";
import type { ConversionIssue } from "./types";
import { toNeutralIdentifier } from "./types";
import { formatCrownFormula, type CrownFormulaNode } from "./formula";

/**
 * Translate a parsed AchieveForms expression AST into a Crown Expression AST.
 *
 * AchieveForms semantics are preserved where they differ from Crown Expression:
 * - and/or share one precedence level in AchieveForms, so explicit AST groups
 *   become parentheses in the generated neutral formula;
 * - equality (`is`, `=`, `==`) is stringified, so it becomes `text(a) == text(b)`;
 * - `+` falls back to string concatenation, so it becomes `add(a, b)`;
 * - membership, containment, regex and postfix empty-value operators map to
 *   Crown Expression operators/builtins with the same meaning.
 */
export function achieveNodeToCrown(node: ExpressionNode): CrownFormulaNode {
  switch (node.type) {
    case "literal":
      return { type: "literal", value: node.value };
    case "token":
      return achieveTokenToCrown(node.path);
    case "identifier":
      return { type: "identifier", path: [toNeutralIdentifier(node.name)] };
    case "unary": {
      const argument = achieveNodeToCrown(node.argument);
      if (node.operator === "!") return { type: "unary", operator: "not", argument };
      if (node.operator === "-" || node.operator === "+") return { type: "unary", operator: node.operator, argument };
      throw new Error(`Unsupported AchieveForms unary operator "${node.operator}"`);
    }
    case "logical":
      return {
        type: "logical",
        operator: node.operator === "&&" ? "and" : "or",
        left: achieveNodeToCrown(node.left),
        right: achieveNodeToCrown(node.right),
      };
    case "conditional":
      return {
        type: "conditional",
        test: achieveNodeToCrown(node.test),
        consequent: achieveNodeToCrown(node.consequent),
        alternate: achieveNodeToCrown(node.alternate),
      };
    case "call":
      return achieveCallToCrown(node.callee, node.arguments.map(achieveNodeToCrown));
    case "binary": {
      const left = achieveNodeToCrown(node.left);
      const right = achieveNodeToCrown(node.right);
      switch (node.operator) {
        case "===":
          return binary("==", text(left), text(right));
        case "!==":
          return binary("!=", text(left), text(right));
        case "contains":
          return call("contains", [left, right]);
        case "notcontains":
          return not(call("contains", [left, right]));
        case "icontains":
          return call("contains", [left, right, literal(true)]);
        case "noticontains":
          return not(call("contains", [left, right, literal(true)]));
        case "matches":
          return call("if", [
            binary("==", left, literal(null)),
            literal(false),
            binary("matches", left, right),
          ]);
        case "notmatches":
          return not(
            call("if", [binary("==", left, literal(null)), literal(false), binary("matches", left, right)]),
          );
        case ">":
        case ">=":
        case "<":
        case "<=":
          return binary(node.operator, left, right);
        case "+":
          return call("add", [left, right]);
        case "-":
          return binary("-", left, right);
        case "*":
          return binary("*", left, right);
        case "/":
          return call("if", [binary("==", right, literal(0)), literal(0), binary("/", left, right)]);
        case "%":
          return call("if", [binary("==", right, literal(0)), literal(0), binary("%", left, right)]);
        case "in":
          return binary("in", left, right);
        case "notin":
          return binary("not in", left, right);
        case "instring":
          return call("contains", [right, left, literal(true)]);
        case "inarray":
          return binary("in", left, right);
        case "hasvaluelist":
          return call("notEmpty", [left]);
        case "hasnovaluelist":
          return call("empty", [left]);
        default:
          throw new Error(`Unsupported AchieveForms operator "${node.operator}"`);
      }
    }
    default:
      throw new Error("Unsupported AchieveForms expression node");
  }
}

function literal(value: string | number | boolean | null): CrownFormulaNode {
  return { type: "literal", value };
}

function text(node: CrownFormulaNode): CrownFormulaNode {
  return call("text", [node]);
}

function binary(
  operator: Extract<CrownFormulaNode, { type: "binary" }>["operator"],
  left: CrownFormulaNode,
  right: CrownFormulaNode,
): CrownFormulaNode {
  return { type: "binary", operator, left, right };
}

function not(argument: CrownFormulaNode): CrownFormulaNode {
  return { type: "unary", operator: "not", argument };
}

function call(callee: string, args: CrownFormulaNode[]): CrownFormulaNode {
  return { type: "call", callee, arguments: args };
}

const FUNCTION_ALIASES: Record<string, string> = {
  if: "if",
  count: "count",
  length: "length",
  trim: "trim",
  lowerstr: "lower",
  tolowercase: "lower",
  upperstr: "upper",
  touppercase: "upper",
  ucfirst: "ucfirst",
  startswith: "startsWith",
  endswith: "endsWith",
  concat: "concat",
  sum: "sum",
  total: "sum",
  round: "round",
  floor: "floor",
  ceil: "ceil",
  abs: "abs",
  min: "min",
  max: "max",
  substr: "substr",
  substring: "substring",
  replaceall: "replaceAll",
  replace: "replace",
  dayname: "dayName",
  dateformat: "formatDate",
  datediff: "dateDiff",
};

function achieveTokenToCrown(rawPath: string): CrownFormulaNode {
  const path = rawPath.trim();
  const colon = path.indexOf(":");
  if (colon > 0) {
    const prefix = path.slice(0, colon).trim();
    const suffix = path.slice(colon + 1).trim();
    const lowerSuffix = suffix.toLowerCase();
    if (lowerSuffix === "display" || lowerSuffix === "label") {
      return call(lowerSuffix, [{ type: "identifier", path: [toNeutralIdentifier(prefix)] }]);
    }
    if (prefix.toLowerCase() === "querystring" || prefix.toLowerCase() === "token") {
      return call("token", [literal(suffix)]);
    }
  }
  return { type: "identifier", path: [toNeutralIdentifier(path)] };
}

function achieveCallToCrown(callee: string, args: CrownFormulaNode[]): CrownFormulaNode {
  const lower = callee.toLowerCase();
  if (lower === "and") {
    return args.length === 0 ? literal(true) : args.slice(1).reduce((left, right) => logical("and", left, right), args[0]!);
  }
  if (lower === "or" || lower === "any") {
    return args.length === 0 ? literal(false) : args.slice(1).reduce((left, right) => logical("or", left, right), args[0]!);
  }
  if (lower === "add") return call("add", args);
  // AchieveForms: datediff(unit, from, to) / timediff(unit, from, to). Crown Expression takes (from, to, unit).
  if (lower === "datediff" && args.length >= 3) {
    const unit = args[0];
    const mapped = unit && unit.type === "literal" && typeof unit.value === "string" ? DATE_UNIT_ALIASES[unit.value.trim().toLowerCase()] : undefined;
    if (mapped) return call("dateDiff", [args[1]!, args[2]!, literal(mapped)]);
    return call(callee, args);
  }
  if (lower === "timediff" && args.length >= 3) {
    const unit = args[0];
    const raw = unit && unit.type === "literal" && typeof unit.value === "string" ? unit.value.trim().toLowerCase() : "";
    const mapped = DATE_UNIT_ALIASES[raw] ?? TIME_UNIT_ALIASES[raw];
    if (mapped) return call("dateDiff", [args[1]!, args[2]!, literal(mapped)]);
    return call(callee, args);
  }
  const mapped = FUNCTION_ALIASES[lower] ?? callee;
  return call(mapped, args);
}

const DATE_UNIT_ALIASES: Record<string, string> = {
  d: "days",
  day: "days",
  days: "days",
  w: "weeks",
  week: "weeks",
  weeks: "weeks",
  h: "hours",
  hour: "hours",
  hours: "hours",
  min: "minutes",
  minute: "minutes",
  minutes: "minutes",
  s: "seconds",
  second: "seconds",
  seconds: "seconds",
  ms: "milliseconds",
  mis: "milliseconds",
  millisecond: "milliseconds",
  milliseconds: "milliseconds",
};

const TIME_UNIT_ALIASES: Record<string, string> = {
  fh: "hours",
  fm: "minutes",
  fs: "seconds",
};

function logical(operator: "and" | "or", left: CrownFormulaNode, right: CrownFormulaNode): CrownFormulaNode {
  return { type: "logical", operator, left, right };
}

export interface AchieveExpressionTranslation {
  expression?: string;
  issues: ConversionIssue[];
}

/** Parse and translate one AchieveForms expression to canonical Crown Expression source. */
export function translateAchieveExpression(source: string | null | undefined, path?: string): AchieveExpressionTranslation {
  if (typeof source !== "string" || source.trim() === "") return { issues: [] };
  try {
    const ast = parseExpression(source);
    const crown = achieveNodeToCrown(ast);
    return { expression: formatCrownFormula(crown, 0, false), issues: [] };
  } catch (error) {
    return {
      issues: [
        {
          severity: "error",
          code: "achieve-expression-translate",
          message: `Could not convert AchieveForms formula "${source}": ${error instanceof Error ? error.message : String(error)}`,
          path,
        },
      ],
    };
  }
}

/** Compile a converted expression with the neutral formula runtime. */
export function translateAchieveExpressionAst(source: string): CrownFormulaNode {
  return achieveNodeToCrown(parseExpression(source));
}
