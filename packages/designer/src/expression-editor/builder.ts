import { parseCrownFormula, parseExpression, type CrownFormulaNode, type ExpressionNode } from "@crownforms/core";
import { BOOLEAN_OPERATORS, POSTFIX_OPERATORS } from "./achieve";
import { arityFor } from "./dialects";
import type {
  BuilderCondition,
  BuilderGroup,
  BuilderNode,
  BuilderOperand,
  ExpressionDialect,
  ParsedBuilder,
} from "./types";

const AST_TO_BUILDER_OPERATOR: Record<string, string> = {
  "===": "is",
  "!==": "isnt",
  contains: "contains",
  icontains: "icontains",
  notcontains: "notcontains",
  noticontains: "noticontains",
  matches: "matches",
  notmatches: "notmatches",
  in: "in",
  notin: "notin",
  hasnovaluelist: "hasnovaluelist",
  hasvaluelist: "hasvaluelist",
  ">": ">",
  ">=": ">=",
  "<": "<",
  "<=": "<=",
};

let builderNodeCounter = 0;
function nextBuilderId(): number {
  builderNodeCounter += 1;
  return builderNodeCounter;
}

export function blankOperand(): BuilderOperand {
  return { kind: "value", value: "" };
}

export function defaultCondition(token?: string, dialect: ExpressionDialect = "achieve"): BuilderCondition {
  return {
    id: nextBuilderId(),
    kind: "condition",
    left: token ? { kind: "identifier", path: token } : blankOperand(),
    operator: dialect === "crown" ? "==" : "is",
    right: { kind: "value", value: "" },
  };
}

export function blankGroup(mode: "all" | "any" | "not" = "all", children: BuilderNode[] = []): BuilderGroup {
  return { id: nextBuilderId(), kind: "group", mode, children };
}

function flattenLogical(node: ExpressionNode, operator: string): ExpressionNode[] {
  if (node.type === "logical" && node.operator === operator) {
    return [...flattenLogical(node.left, operator), ...flattenLogical(node.right, operator)];
  }
  // A nested group with the other logical operator stays as one child so its
  // precedence is preserved when the tree is rendered back to source.
  return [node];
}

function operandFromNode(node: ExpressionNode): BuilderOperand | null {
  if (node.type === "call" && node.callee.toLowerCase() === "not" && node.arguments.length === 1) {
    return operandFromNode({ type: "unary", operator: "!", argument: node.arguments[0]! });
  }
  if (node.type === "token") return { kind: "identifier", path: node.path };
  if (node.type === "literal") {
    if (typeof node.value === "boolean") return { kind: "boolean", value: node.value ? "true" : "false" };
    return { kind: "value", value: node.value === null || node.value === undefined ? "" : String(node.value) };
  }
  if (node.type === "identifier") return { kind: "identifier", path: node.name };
  if (node.type === "unary" && node.operator === "-" && node.argument.type === "literal" && typeof node.argument.value === "number") {
    return { kind: "value", value: String(-node.argument.value) };
  }
  if (node.type === "binary" && ["+", "-", "*", "/", "%"].includes(node.operator)) {
    const left = operandFromNode(node.left);
    const right = operandFromNode(node.right);
    if (!left || !right) return null;
    return { kind: "operation", operator: node.operator as "+" | "-" | "*" | "/" | "%", left, right };
  }
  if (node.type === "unary" && node.operator === "!") {
    if (
      node.argument.type === "logical" ||
      node.argument.type === "binary" ||
      (node.argument.type === "unary" && node.argument.operator === "!")
    ) {
      const expression = nodeToBuilder(node);
      return expression ? { kind: "condition", expression } : null;
    }
    const inner = operandFromNode(node.argument);
    return inner ? { kind: "negated", operand: inner } : null;
  }
  if (node.type === "logical" || node.type === "binary") {
    const expression = nodeToBuilder(node);
    return expression ? { kind: "condition", expression } : null;
  }
  if (node.type === "call") {
    const args: BuilderOperand[] = [];
    for (const argument of node.arguments) {
      const parsed = operandFromNode(argument);
      if (!parsed) return null;
      args.push(parsed);
    }
    return { kind: "function", name: node.callee, args };
  }
  return null;
}

function conditionFromNode(node: ExpressionNode): BuilderCondition | null {
  if (node.type === "token" || node.type === "identifier") {
    const left = operandFromNode(node);
    return left ? { id: nextBuilderId(), kind: "condition", left, operator: "isTrue", right: null } : null;
  }
  if (node.type === "literal") {
    if (typeof node.value !== "boolean") return null;
    return {
      id: nextBuilderId(),
      kind: "condition",
      left: { kind: "boolean", value: node.value ? "true" : "false" },
      operator: "isTrue",
      right: null,
    };
  }
  if (node.type === "binary") {
    const operator = AST_TO_BUILDER_OPERATOR[node.operator];
    if (!operator || BOOLEAN_OPERATORS.has(operator)) return null;
    const left = operandFromNode(node.left);
    if (!left) return null;
    if (POSTFIX_OPERATORS.has(operator)) {
      return { id: nextBuilderId(), kind: "condition", left, operator, right: null };
    }
    const right = operandFromNode(node.right);
    if (!right) return null;
    return { id: nextBuilderId(), kind: "condition", left, operator, right };
  }
  if (node.type === "call") {
    if (node.callee.toLowerCase() === "not" && node.arguments.length === 1) {
      const left = operandFromNode(node.arguments[0]!);
      return left ? { id: nextBuilderId(), kind: "condition", left, operator: "isFalse", right: null } : null;
    }
    const left = operandFromNode(node);
    return left ? { id: nextBuilderId(), kind: "condition", left, operator: "isTrue", right: null } : null;
  }
  if (node.type === "unary" && node.operator === "!") {
    const left = operandFromNode(node.argument);
    return left ? { id: nextBuilderId(), kind: "condition", left, operator: "isFalse", right: null } : null;
  }
  return null;
}

function nodeToBuilder(node: ExpressionNode): BuilderNode | null {
  if (node.type === "unary" && node.operator === "!") {
    const inner = nodeToBuilder(node.argument);
    return inner ? blankGroup("not", [inner]) : null;
  }
  if (node.type === "logical") {
    const mode: "all" | "any" = node.operator === "&&" ? "all" : "any";
    const leaves = flattenLogical(node, node.operator);
    const children: BuilderNode[] = [];
    for (const leaf of leaves) {
      const child = leaf.type === "logical" ? nodeToBuilder(leaf) : conditionFromNode(leaf);
      if (!child) return null;
      children.push(child);
    }
    return blankGroup(mode, children);
  }
  return conditionFromNode(node);
}

const CROWN_BUILDER_COMPARISONS = new Set(["==", "!=", "<", "<=", ">", ">=", "contains", "matches", "in", "not in"]);

function crownOperandFromNode(node: CrownFormulaNode): BuilderOperand | null {
  switch (node.type) {
    case "identifier":
      return { kind: "identifier", path: node.path.join(".") };
    case "literal":
      if (typeof node.value === "boolean") return { kind: "boolean", value: node.value ? "true" : "false" };
      if (node.value === null) return null;
      return { kind: "value", value: String(node.value) };
    case "unary": {
      if (node.operator === "-" && node.argument.type === "literal" && typeof node.argument.value === "number") {
        return { kind: "value", value: String(-node.argument.value) };
      }
      if (node.operator === "not") {
        const inner = crownOperandFromNode(node.argument);
        return inner ? { kind: "negated", operand: inner } : null;
      }
      return null;
    }
    case "binary": {
      if (["+", "-", "*", "/", "%"].includes(node.operator)) {
        const left = crownOperandFromNode(node.left);
        const right = crownOperandFromNode(node.right);
        if (!left || !right) return null;
        return { kind: "operation", operator: node.operator as "+" | "-" | "*" | "/" | "%", left, right };
      }
      if (CROWN_BUILDER_COMPARISONS.has(node.operator)) return { kind: "condition", expression: crownConditionFromNode(node) };
      return null;
    }
    case "call": {
      const args: BuilderOperand[] = [];
      for (const arg of node.arguments) {
        const converted = crownOperandFromNode(arg);
        if (!converted) return null;
        args.push(converted);
      }
      return { kind: "function", name: node.callee, args };
    }
    case "list": {
      const items: BuilderOperand[] = [];
      for (const item of node.items) {
        const converted = crownOperandFromNode(item);
        if (!converted) return null;
        items.push(converted);
      }
      return { kind: "list", items };
    }
    case "logical":
      return { kind: "condition", expression: crownGroupFromNode(node) };
    default:
      return null;
  }
}

function crownConditionFromNode(node: CrownFormulaNode): BuilderCondition {
  if (node.type === "binary" && CROWN_BUILDER_COMPARISONS.has(node.operator)) {
    const left = crownOperandFromNode(node.left);
    const right = crownOperandFromNode(node.right);
    if (left && right) return { id: nextBuilderId(), kind: "condition", left, operator: node.operator, right };
    throw new Error("Unsupported comparison");
  }
  if (node.type === "unary" && node.operator === "not") {
    const inner = crownOperandFromNode(node.argument);
    if (inner) return { id: nextBuilderId(), kind: "condition", left: inner, operator: "isFalse", right: null };
    throw new Error("Unsupported negation");
  }
  const operand = crownOperandFromNode(node);
  if (!operand) throw new Error("Unsupported condition");
  return { id: nextBuilderId(), kind: "condition", left: operand, operator: "isTrue", right: null };
}

function crownGroupFromNode(node: Extract<CrownFormulaNode, { type: "logical" }>): BuilderGroup {
  const mode: "all" | "any" = node.operator === "and" ? "all" : "any";
  const leaves: CrownFormulaNode[] = [];
  const collect = (current: CrownFormulaNode): void => {
    if (current.type === "logical" && current.operator === node.operator) {
      collect(current.left);
      collect(current.right);
    } else {
      leaves.push(current);
    }
  };
  collect(node);
  const children: BuilderNode[] = leaves.map((leaf) =>
    leaf.type === "logical" ? crownGroupFromNode(leaf) : crownConditionFromNode(leaf),
  );
  return blankGroup(mode, children);
}

function crownNodeToBuilder(node: CrownFormulaNode): BuilderNode | null {
  try {
    if (node.type === "logical") return crownGroupFromNode(node);
    return crownConditionFromNode(node);
  } catch {
    return null;
  }
}

function parseForBuilder(source: string, defaultToken?: string, dialect: ExpressionDialect = "achieve"): ParsedBuilder {
  const fallback = (): ParsedBuilder => ({ root: blankGroup("all", [defaultCondition(defaultToken, dialect)]), supported: false });
  if (!source.trim()) {
    return { root: blankGroup("all", [defaultCondition(defaultToken, dialect)]), supported: true };
  }
  if (dialect === "crown") {
    let ast: CrownFormulaNode;
    try {
      ast = parseCrownFormula(source);
    } catch {
      return fallback();
    }
    const converted = crownNodeToBuilder(ast);
    if (!converted) return fallback();
    if (converted.kind === "group") return { root: converted, supported: true };
    return { root: blankGroup("all", [converted]), supported: true };
  }
  let ast: ExpressionNode;
  try {
    ast = parseExpression(source);
  } catch {
    return fallback();
  }
  const converted = nodeToBuilder(ast);
  if (!converted) return fallback();
  if (converted.kind === "group") return { root: converted, supported: true };
  return { root: blankGroup("all", [converted]), supported: true };
}

/** Public wrapper used by the editor and by the formula-builder test suite. */
export function parseFormulaForBuilder(
  source: string,
  defaultToken?: string,
  dialect: ExpressionDialect = "achieve",
): ParsedBuilder {
  return parseForBuilder(source, defaultToken, dialect);
}

function quoteBuilderValue(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

function isNumericLiteral(value: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(value.trim()) && value.trim() !== "";
}

function operandToExpression(operand: BuilderOperand, dialect: ExpressionDialect = "achieve"): string {
  if (operand.kind === "identifier") {
    const clean = operand.path.trim().replace(/^\{|\}$/g, "");
    if (!clean) return "";
    return dialect === "crown" ? clean : `{${clean}}`;
  }
  if (operand.kind === "value") {
    if (dialect === "crown" && isNumericLiteral(operand.value)) return operand.value.trim();
    return quoteBuilderValue(operand.value);
  }
  if (operand.kind === "operation") {
    const left = operandToExpression(operand.left, dialect);
    const right = operandToExpression(operand.right, dialect);
    return left && right ? `(${left} ${operand.operator} ${right})` : "";
  }
  if (operand.kind === "condition") return nodeToExpression(operand.expression, dialect);
  if (operand.kind === "boolean") return operand.value;
  if (operand.kind === "negated") {
    const inner = operandToExpression(operand.operand, dialect);
    if (!inner) return "";
    return dialect === "crown" ? `not (${inner})` : `!(${inner})`;
  }
  if (operand.kind === "list") {
    const items = operand.items.map((item) => operandToExpression(item, dialect));
    return dialect === "crown" ? `[${items.join(", ")}]` : `array(${items.join(", ")})`;
  }
  const args = operand.args.map((arg) => operandToExpression(arg, dialect));
  return `${operand.name}(${args.join(", ")})`;
}

function isCompleteOperand(operand: BuilderOperand, dialect: ExpressionDialect = "achieve"): boolean {
  if (operand.kind === "identifier") return operand.path.trim() !== "";
  if (operand.kind === "value" || operand.kind === "boolean") return true;
  if (operand.kind === "operation") {
    return (
      isCompleteOperand(operand.left, dialect) &&
      isCompleteOperand(operand.right, dialect) &&
      Boolean(operandToExpression(operand.left, dialect)) &&
      Boolean(operandToExpression(operand.right, dialect))
    );
  }
  if (operand.kind === "condition") return nodeToExpression(operand.expression, dialect) !== "";
  if (operand.kind === "negated") {
    return isCompleteOperand(operand.operand, dialect) && Boolean(operandToExpression(operand.operand, dialect));
  }
  if (operand.kind === "list") {
    return operand.items.every((item) => isCompleteOperand(item, dialect));
  }
  if (dialect === "crown" && operand.args.length === 0 && arityFor(operand.name, dialect).min === 0) return true;
  return operand.args.length > 0 && operand.args.every((arg) => isCompleteOperand(arg, dialect));
}

function conditionToExpression(condition: BuilderCondition, dialect: ExpressionDialect = "achieve"): string {
  const left = operandToExpression(condition.left, dialect);
  if (!left || !isCompleteOperand(condition.left, dialect)) return "";
  if (condition.operator === "isTrue") return left;
  if (condition.operator === "isFalse") return `not (${left})`;
  if (POSTFIX_OPERATORS.has(condition.operator)) return `${left} ${condition.operator}`;
  if (!condition.right || !isCompleteOperand(condition.right, dialect)) return "";
  const right = operandToExpression(condition.right, dialect);
  if (!right) return "";
  return `${left} ${condition.operator} ${right}`;
}

/** Render a group tree as a plain expression in the chosen dialect, preserving nested groups. */
export function nodeToExpression(node: BuilderNode, dialect: ExpressionDialect = "achieve"): string {
  if (node.kind === "condition") return conditionToExpression(node, dialect);
  if (node.mode === "not") {
    const inner = node.children[0] ? nodeToExpression(node.children[0], dialect) : "";
    return inner ? `not (${inner})` : "";
  }
  const parts = node.children.map((child) => nodeToExpression(child, dialect)).filter(Boolean);
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0]!;
  return `(${parts.join(node.mode === "all" ? " and " : " or ")})`;
}
