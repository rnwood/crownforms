import type { CrownFormulaNode } from "./types";

const PRECEDENCE: Record<string, number> = {
  conditional: 5,
  or: 10,
  and: 20,
  not: 25,
  comparison: 30,
  additive: 40,
  multiplicative: 50,
  unary: 60,
  call: 80,
  primary: 90,
};

function precedence(node: CrownFormulaNode): number {
  switch (node.type) {
    case "conditional":
      return PRECEDENCE.conditional!;
    case "logical":
      return node.operator === "or" ? PRECEDENCE.or! : PRECEDENCE.and!;
    case "binary":
      if (["==", "!=", "<", "<=", ">", ">=", "in", "not in", "contains", "matches"].includes(node.operator)) return PRECEDENCE.comparison!;
      if (["+", "-"].includes(node.operator)) return PRECEDENCE.additive!;
      return PRECEDENCE.multiplicative!;
    case "unary":
      return node.operator === "not" ? PRECEDENCE.not! : PRECEDENCE.unary!;
    case "call":
      return PRECEDENCE.call!;
    default:
      return PRECEDENCE.primary!;
  }
}

function quote(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\t/g, "\\t")}'`;
}

export function formatCrownFormula(node: CrownFormulaNode, parentPrecedence = 0, rightSide = false): string {
  const prec = precedence(node);
  let text: string;
  switch (node.type) {
    case "literal":
      text = typeof node.value === "string" ? quote(node.value) : String(node.value);
      break;
    case "identifier":
      text = node.path.join(".");
      break;
    case "list":
      text = `[${node.items.map((item) => formatCrownFormula(item)).join(", ")}]`;
      break;
    case "call":
      text = `${node.callee}(${node.arguments.map((arg) => formatCrownFormula(arg, 0)).join(", ")})`;
      break;
    case "unary": {
      const inner = formatCrownFormula(node.argument, node.operator === "not" ? PRECEDENCE.comparison! + 1 : prec, false);
      text = node.operator === "not" ? `not ${inner}` : `${node.operator}${inner}`;
      break;
    }
    case "logical": {
      const left = formatCrownFormula(node.left, prec, false);
      const right = formatCrownFormula(node.right, prec, true);
      text = `${left} ${node.operator} ${right}`;
      break;
    }
    case "binary": {
      const left = formatCrownFormula(node.left, prec, false);
      const right = formatCrownFormula(node.right, prec, true);
      text = `${left} ${node.operator} ${right}`;
      break;
    }
    case "conditional": {
      const test = formatCrownFormula(node.test, prec + 1, false);
      const consequent = formatCrownFormula(node.consequent, 0, false);
      const alternate = formatCrownFormula(node.alternate, prec, true);
      text = `${test} ? ${consequent} : ${alternate}`;
      break;
    }
    default:
      text = "";
  }
  const needsParens = prec < parentPrecedence || (rightSide && prec === parentPrecedence && node.type === "binary" && node.operator !== "+" && node.operator !== "*");
  return needsParens ? `(${text})` : text;
}

export function formatCrownFormulaSource(node: CrownFormulaNode): string {
  return formatCrownFormula(node, 0, false);
}
