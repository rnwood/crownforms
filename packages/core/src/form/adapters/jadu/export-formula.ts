import type { ConversionIssue, FormDefinition, FormField } from "../../model/types";
import { parseCrownFormula, type CrownFormulaNode } from "../../expression/formula";
import { jaduExtension, uniqueNumber } from "./export-model";

/* -------------------------------------------------------------------------- */
/* Crown Expression → Jadu triggers and logics                                */
/* -------------------------------------------------------------------------- */
interface TriggerSpec {
  questionName: string;
  operator: string;
  answerValue: string;
  hideInitially: boolean;
}

function unwrapFieldNode(node: CrownFormulaNode, rawNameByKey: Map<string, string>): { rawName: string; cast?: string } | null {
  if (node.type === "identifier" && node.path.length === 1) {
    const key = node.path[0]!;
    return { rawName: rawNameByKey.get(key) ?? key };
  }
  if (node.type === "call" && (node.callee === "text" || node.callee === "number") && node.arguments.length === 1) {
    const inner = node.arguments[0]!;
    if (inner.type === "identifier" && inner.path.length === 1) {
      const key = inner.path[0]!;
      return { rawName: rawNameByKey.get(key) ?? key, cast: node.callee };
    }
  }
  return null;
}

function literalValue(node: CrownFormulaNode): string | number | boolean | null | undefined {
  return node.type === "literal" ? node.value : undefined;
}

export function triggerFromCondition(source: string, rawNameByKey: Map<string, string>): { trigger?: TriggerSpec; error?: string } {
  let ast: CrownFormulaNode;
  try {
    ast = parseCrownFormula(source);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  let hideInitially = true;
  if (ast.type === "unary" && ast.operator === "not") {
    hideInitially = false;
    ast = ast.argument;
  }
  if (ast.type === "binary" && ["==", "!=", "<", "<=", ">", ">="].includes(ast.operator)) {
    let operator: string = ast.operator;
    let field = unwrapFieldNode(ast.left, rawNameByKey);
    let literal = literalValue(ast.right);
    if (!field || literal === undefined) {
      const rightField = unwrapFieldNode(ast.right, rawNameByKey);
      const leftLiteral = literalValue(ast.left);
      if (rightField && leftLiteral !== undefined) {
        field = rightField;
        literal = leftLiteral;
        const flipped: Record<string, string> = { "==": "==", "!=": "!=", "<": ">", ">": "<", "<=": ">=", ">=": "<=" };
        operator = flipped[operator] ?? operator;
      }
    }
    if (!field || literal === undefined) {
      return { error: "Only comparisons between a field and a literal can be mapped to a Jadu trigger" };
    }
    const jaduOperator =
      operator === "=="
        ? "equal"
        : operator === "!="
          ? "not equal"
          : operator === "<"
            ? "less than"
            : operator === "<="
              ? "less than or equal to"
              : operator === ">"
                ? "greater than"
                : "greater than or equal to";
    return {
      trigger: {
        questionName: field.rawName,
        operator: jaduOperator,
        answerValue: literal === null ? "" : String(literal),
        hideInitially,
      },
    };
  }
  if (ast.type === "call" && ast.arguments.length >= 1) {
    if (ast.callee === "empty" || ast.callee === "notEmpty") {
      const field = unwrapFieldNode(ast.arguments[0]!, rawNameByKey);
      if (field) {
        return {
          trigger: {
            questionName: field.rawName,
            operator: ast.callee === "empty" ? "is empty" : "is not empty",
            answerValue: "",
            hideInitially,
          },
        };
      }
    }
    if (ast.callee === "contains" && ast.arguments.length === 2) {
      const field = unwrapFieldNode(ast.arguments[0]!, rawNameByKey);
      const literal = literalValue(ast.arguments[1]!);
      if (field && literal !== undefined) {
        return {
          trigger: {
            questionName: field.rawName,
            operator: "contains",
            answerValue: String(literal),
            hideInitially,
          },
        };
      }
    }
  }
  return { error: `Expression "${source}" is not a single Jadu trigger comparison` };
}

/* -------------------------------------------------------------------------- */
/* Crown Expression → Jadu logic                                              */
/* -------------------------------------------------------------------------- */

export interface LogicSpec {
  type: "maths" | "literal";
  tokens: string[];
  inputs: JaduLogicInputOut[];
  decimalPlaces?: number;
}

interface JaduLogicInputOut {
  field: string;
  type: string;
  value: unknown;
}

export interface JaduLogicOut {
  id: number;
  name: string;
  type: string;
  formula: string;
  decimalPlaces: number | null;
  inputs: JaduLogicInputOut[];
  internalOnly?: boolean;
}

interface LogicContext {
  rawNameByKey: Map<string, string>;
  logicIdByKey: Map<string, number>;
}

function logicFieldInput(fieldKey: string, context: LogicContext): { type: "answer" | "logic"; value: string } {
  if (context.logicIdByKey.has(fieldKey)) {
    return { type: "logic", value: String(context.logicIdByKey.get(fieldKey)!) };
  }
  if (!context.rawNameByKey.has(fieldKey)) {
    throw new Error(`Unknown field "${fieldKey}"`);
  }
  return { type: "answer", value: context.rawNameByKey.get(fieldKey)! };
}

function identifierKey(node: CrownFormulaNode): string {
  if (node.type === "identifier" && node.path.length === 1) return node.path[0]!;
  throw new Error("Only simple field references are supported in Jadu logics");
}

function tryFormulaToLogic(source: string, context: LogicContext): { spec?: LogicSpec; error?: string } {
  try {
    const ast = parseCrownFormula(source);
    const buildLiteral = (argNodes: CrownFormulaNode[]): LogicSpec => {
      const inputs: JaduLogicInputOut[] = [];
      const tokenByField = new Map<string, string>();
      const tokens: string[] = [];
      const addArg = (node: CrownFormulaNode): void => {
        if (node.type === "literal") {
          if (node.value === null) {
            tokens.push("");
          } else {
            tokens.push(String(node.value));
          }
          return;
        }
        let key: string | undefined;
        if (node.type === "identifier" && node.path.length === 1) {
          key = node.path[0]!;
        } else if (
          node.type === "call" &&
          (node.callee === "text" || node.callee === "number") &&
          node.arguments.length === 1 &&
          node.arguments[0]!.type === "identifier" &&
          node.arguments[0]!.path.length === 1
        ) {
          key = node.arguments[0]!.path[0]!;
        }
        if (!key) throw new Error("Literal Jadu logics support only field references and static text");
        let token = tokenByField.get(key);
        if (!token) {
          const input = logicFieldInput(key, context);
          token = `cf_input_${inputs.length}`;
          inputs.push({ field: token, type: input.type, value: input.value });
          tokenByField.set(key, token);
        }
        tokens.push(token);
      };
      for (const arg of argNodes) addArg(arg);
      return { type: "literal", tokens, inputs };
    };

    const buildMaths = (root: CrownFormulaNode): LogicSpec => {
      const inputs: JaduLogicInputOut[] = [];
      const inputTokens = new Map<string, string>();
      const addInput = (key: string): string => {
        const existing = inputTokens.get(key);
        if (existing) return existing;
        const input = logicFieldInput(key, context);
        const token = `cf_input_${inputs.length}`;
        inputs.push({ field: token, type: input.type, value: input.value });
        inputTokens.set(key, token);
        return token;
      };
      const emit = (node: CrownFormulaNode, nested: boolean): string[] => {
        switch (node.type) {
          case "literal":
            if (typeof node.value === "number" && Number.isFinite(node.value)) return [String(node.value)];
            throw new Error("Only numeric literals are supported in maths logics");
          case "identifier":
            return [addInput(identifierKey(node))];
          case "call": {
            if ((node.callee === "number" || node.callee === "text") && node.arguments.length === 1) {
              const arg = node.arguments[0]!;
              if (arg.type === "literal" && typeof arg.value === "number" && Number.isFinite(arg.value)) return [String(arg.value)];
              return [addInput(identifierKey(arg))];
            }
            throw new Error(`Function "${node.callee}" is not supported in Jadu maths logics`);
          }
          case "unary": {
            if (node.operator !== "-" && node.operator !== "+") throw new Error("Only numeric unary operators are supported in Jadu maths logics");
            const inner = emit(node.argument, true);
            const tokens = node.operator === "-" ? ["-", ...inner] : inner;
            return nested ? ["(", ...tokens, ")"] : tokens;
          }
          case "binary": {
            if (!["+", "-", "*", "/", "%"].includes(node.operator)) {
              throw new Error(`Operator "${node.operator}" is not supported in Jadu maths logics`);
            }
            const left = emit(node.left, true);
            const right = emit(node.right, true);
            const tokens = ["(", ...left, node.operator, ...right, ")"];
            return tokens;
          }
          default:
            throw new Error("Unsupported expression in Jadu maths logic");
        }
      };
      const tokens = emit(root, false);
      return { type: "maths", tokens, inputs };
    };

    if (ast.type === "call" && ast.callee === "concat" && ast.arguments.length > 0) {
      return { spec: buildLiteral(ast.arguments) };
    }
    if (ast.type === "call" && ast.callee === "text" && ast.arguments.length === 1) {
      const arg = ast.arguments[0]!;
      if (arg.type === "identifier" || arg.type === "literal") {
        return { spec: buildLiteral([arg]) };
      }
      if (
        arg.type === "call" &&
        (arg.callee === "text" || arg.callee === "number") &&
        arg.arguments.length === 1 &&
        arg.arguments[0]!.type === "identifier"
      ) {
        return { spec: buildLiteral([arg.arguments[0]!]) };
      }
    }
    if (ast.type === "literal" && typeof ast.value === "string") {
      return { spec: buildLiteral([ast]) };
    }
    if (ast.type === "call" && ast.callee === "round" && ast.arguments.length === 2) {
      const placesNode = ast.arguments[1]!;
      if (placesNode.type !== "literal" || typeof placesNode.value !== "number" || !Number.isFinite(placesNode.value)) {
        throw new Error("round() in a Jadu logic requires a numeric decimal-places literal");
      }
      const spec = buildMaths(ast.arguments[0]!);
      spec.decimalPlaces = placesNode.value;
      return { spec };
    }
    if (ast.type === "call" && ast.callee === "concat") {
      throw new Error("concat() requires at least one argument");
    }
    // A bare text cast around a concatenation of several values is not a
    // Jadu literal formula; fall through to maths for numeric expressions.
    return { spec: buildMaths(ast) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}


export interface JaduLogicsBuilt {
  logicIdByKey: Map<string, number>;
  logicSpecByKey: Map<string, LogicSpec>;
  logics: JaduLogicOut[];
  oldLogicIdToNew: Map<string, string>;
}

export function buildJaduLogics(
  form: FormDefinition,
  orderedFields: FormField[],
  rawNameByKey: Map<string, string>,
  fieldPathByKey: Map<string, string>,
  issues: ConversionIssue[],
): JaduLogicsBuilt {
  const usedLogicIds = new Set<number>();
  const logicIdByKey = new Map<string, number>();
  const logicNameByKey = new Map<string, string>();
  const calculatedFields = orderedFields.filter((field) => field.type === "calculated");
  for (const field of calculatedFields) {
    if (typeof field.formula === "string" && field.formula.trim() !== "") {
      logicIdByKey.set(field.key, uniqueNumber(`${form.id}:logic:${field.key}`, usedLogicIds, 1000, 900000));
      logicNameByKey.set(field.key, field.label || field.key);
    }
  }
  const logicContext: LogicContext = { rawNameByKey, logicIdByKey };
  const logicSpecByKey = new Map<string, LogicSpec>();
  const logics: JaduLogicOut[] = [];
  const oldLogicIdToNew = new Map<string, string>();
  for (const field of calculatedFields) {
    const path = fieldPathByKey.get(field.key) ?? `fields.${field.key}`;
    if (typeof field.formula !== "string" || field.formula.trim() === "") {
      issues.push({
        severity: "warning",
        code: "jadu-export-formula-missing",
        message: `Calculated field "${field.key}" has no formula and was exported as a hidden question.`,
        path,
      });
      continue;
    }
    const logicId = logicIdByKey.get(field.key)!;
    const converted = tryFormulaToLogic(field.formula, logicContext);
    if (!converted.spec) {
      logicIdByKey.delete(field.key);
      issues.push({
        severity: "warning",
        code: "jadu-export-formula-unsupported",
        message: `Formula on calculated field "${field.key}" was not exported as a Jadu logic (${converted.error ?? "unsupported expression"}); the field is exported as a hidden question.`,
        path,
      });
      continue;
    }
    logicSpecByKey.set(field.key, converted.spec);
    const extJadu = jaduExtension(field);
    const extDecimal = typeof extJadu.decimalPlaces === "number" && Number.isFinite(extJadu.decimalPlaces) ? extJadu.decimalPlaces : undefined;
    const logic: JaduLogicOut = {
      id: logicId,
      name: logicNameByKey.get(field.key) ?? (field.label || field.key),
      type: converted.spec.type,
      formula: JSON.stringify(converted.spec.tokens),
      decimalPlaces: converted.spec.decimalPlaces ?? extDecimal ?? null,
      inputs: converted.spec.inputs,
    };
    if (extJadu.internalOnly === true) logic.internalOnly = true;
    logics.push(logic);
    if (typeof extJadu.logicId === "string" || typeof extJadu.logicId === "number") {
      oldLogicIdToNew.set(String(extJadu.logicId), String(logicId));
    }
    if (field.visibleWhen) {
      issues.push({
        severity: "warning",
        code: "jadu-export-visibility-unsupported",
        message: `Visibility expression on calculated field "${field.key}" is not representable on a Jadu logic and was dropped.`,
        path,
      });
    }
    if (field.requiredWhen) {
      issues.push({
        severity: "warning",
        code: "jadu-export-required-when-unsupported",
        message: `Conditional required expression on "${field.key}" is not representable in Jadu and was dropped.`,
        path,
      });
    }
    if (field.readOnlyWhen) {
      issues.push({
        severity: "warning",
        code: "jadu-export-readonly-when-unsupported",
        message: `Conditional read-only expression on "${field.key}" is not representable in Jadu and was dropped.`,
        path,
      });
    }
  }
  return { logicIdByKey, logicSpecByKey, logics, oldLogicIdToNew };
}
