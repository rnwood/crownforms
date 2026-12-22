import { parseCrownFormula, type CrownFormulaNode } from "../../expression/formula";

/* -------------------------------------------------------------------------- */
/* Crown Expression → GOSS handler JavaScript subset                          */
/* -------------------------------------------------------------------------- */

export interface GossJsContext {
  keyToName: Map<string, string>;
}

export function crownNodeToGossJs(node: CrownFormulaNode, context: GossJsContext): string {
  switch (node.type) {
    case "literal":
      if (node.value === null) return "null";
      if (typeof node.value === "string") return JSON.stringify(node.value);
      if (typeof node.value === "number") {
        if (!Number.isFinite(node.value)) throw new Error("Non-finite number literal");
        return String(node.value);
      }
      return String(node.value);
    case "identifier": {
      if (node.path.length !== 1) throw new Error(`Dotted field reference "${node.path.join(".")}" is not supported by GOSS handlers`);
      const raw = node.path[0]!;
      const name = context.keyToName.get(raw) ?? raw;
      return `helper.queryFieldValue(${JSON.stringify(name)})`;
    }
    case "unary": {
      const argument = crownNodeToGossJs(node.argument, context);
      if (node.operator === "not") return `!(${argument})`;
      return `${node.operator}(${argument})`;
    }
    case "logical": {
      const left = crownNodeToGossJs(node.left, context);
      const right = crownNodeToGossJs(node.right, context);
      return `(${left} ${node.operator === "and" ? "&&" : "||"} ${right})`;
    }
    case "conditional": {
      const test = crownNodeToGossJs(node.test, context);
      const consequent = crownNodeToGossJs(node.consequent, context);
      const alternate = crownNodeToGossJs(node.alternate, context);
      return `((${test}) ? (${consequent}) : (${alternate}))`;
    }
    case "binary": {
      if (!["==", "!=", "<", "<=", ">", ">=", "+", "-", "*", "/", "%"].includes(node.operator)) {
        throw new Error(`Operator "${node.operator}" is not supported by GOSS handlers`);
      }
      const left = crownNodeToGossJs(node.left, context);
      const right = crownNodeToGossJs(node.right, context);
      return `(${left} ${node.operator} ${right})`;
    }
    case "list":
      throw new Error("List literals are not supported by GOSS handlers");
    case "call": {
      const args = node.arguments;
      if (node.callee === "text" && args.length === 1) return crownNodeToGossJs(args[0]!, context);
      if (node.callee === "number" && args.length === 1) return `(+(${crownNodeToGossJs(args[0]!, context)}))`;
      if (node.callee === "if" && args.length === 3) {
        const test = crownNodeToGossJs(args[0]!, context);
        const consequent = crownNodeToGossJs(args[1]!, context);
        const alternate = crownNodeToGossJs(args[2]!, context);
        return `((${test}) ? (${consequent}) : (${alternate}))`;
      }
      if (node.callee === "empty" && args.length === 1) {
        const inner = crownNodeToGossJs(args[0]!, context);
        return `((${inner} == '') || (${inner} == null))`;
      }
      if (node.callee === "notEmpty" && args.length === 1) {
        const inner = crownNodeToGossJs(args[0]!, context);
        return `((${inner} != '') && (${inner} != null))`;
      }
      throw new Error(`Function "${node.callee}" is not supported by GOSS handlers`);
    }
    default:
      throw new Error("Unsupported expression node");
  }
}

export function tryCrownToGossJs(source: string, context: GossJsContext): { js?: string; error?: string } {
  try {
    const ast = parseCrownFormula(source);
    return { js: crownNodeToGossJs(ast, context) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export function makeHandler(statements: string[]): string {
  return `function (helper, fieldName, value, valid, event) { ${statements.join(" ")} }`;
}
