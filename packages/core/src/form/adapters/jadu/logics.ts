import type { ConversionIssue } from "../../model/types";
import {
  asArray,
  asRecord,
  filesWithPrefix,
  isNumericText,
  lookupAnswerReference,
  parseJsonValue,
  quoteCrown,
  textValue,
  type JaduLogic,
  type JaduLogicInput,
  type JaduRegistry,
} from "./model";
import { combineConditions } from "./clauses";

/* -------------------------------------------------------------------------- */
/* Logics → hidden calculated fields                                          */
/* -------------------------------------------------------------------------- */
export function logicExpression(
  logic: JaduLogic,
  logicsById: Map<string, JaduLogic>,
  logicKeys: Map<string, string>,
  registry: JaduRegistry,
  issues: ConversionIssue[],
  path: string,
  active: Set<string> = new Set(),
): string | null {
  const logicName = textValue(logic.name) ?? `Logic ${logic.id ?? ""}`.trim();
  const type = (textValue(logic.type) ?? "").toLowerCase();
  if (type === "predefined") {
    issues.push({
      severity: "warning",
      code: "jadu-logic-predefined",
      message: `Predefined Jadu logic "${logicName}" (${textValue(logic.formula) ?? "no id"}) is preserved in metadata and not evaluated.`,
      path,
    });
    return null;
  }
  const inputs = new Map<string, JaduLogicInput>();
  for (const input of logic.inputs ?? []) if (input.field) inputs.set(input.field, input);

  const inputExpression = (token: string, mode: "maths" | "literal"): { expression: string; literal: boolean } | null => {
    const input = inputs.get(token);
    if (!input) return null;
    const typeName = (textValue(input.type) ?? "").toLowerCase();
    const value = textValue(input.value) ?? "";
    if (typeName === "static") {
      if (mode === "literal") return { expression: quoteCrown(value), literal: true };
      return { expression: isNumericText(value) ? value.trim() : quoteCrown(value), literal: true };
    }
    if (typeName === "answer" || typeName === "label") {
      const key = lookupAnswerReference(registry, value);
      if (!key) return null;
      if (typeName === "label") return { expression: `display(${key})`, literal: false };
      if (mode === "literal") return { expression: `text(${key})`, literal: false };
      return { expression: `number(${key})`, literal: false };
    }
    if (typeName === "logic") {
      const key = registry.logicById.get(value) ?? logicKeys.get(value);
      if (!key) return null;
      if (mode === "literal") return { expression: `text(${key})`, literal: false };
      return { expression: `number(${key})`, literal: false };
    }
    return null;
  };

  if (type === "maths" || type === "literal") {
    const parsed = parseJsonValue(logic.formula);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      issues.push({ severity: "warning", code: "jadu-logic-formula-missing", message: `Jadu logic "${logicName}" has no readable formula; it is preserved in metadata.`, path });
      return null;
    }
    if (type === "literal") {
      const parts: string[] = [];
      for (const rawToken of parsed) {
        const token = textValue(rawToken);
        if (token === undefined) return null;
        if (inputs.has(token)) {
          const resolved = inputExpression(token, "literal");
          if (!resolved) return null;
          parts.push(resolved.literal ? resolved.expression : resolved.expression);
        } else {
          parts.push(quoteCrown(token));
        }
      }
      return parts.length === 1 ? parts[0]! : `concat(${parts.join(", ")})`;
    }
    const parts: string[] = [];
    for (const rawToken of parsed) {
      const token = textValue(rawToken);
      if (token === undefined) return null;
      if (inputs.has(token)) {
        const resolved = inputExpression(token, "maths");
        if (!resolved) return null;
        parts.push(resolved.expression);
        continue;
      }
      const trimmed = token.trim();
      if (trimmed === "") continue;
      if (isNumericText(trimmed)) {
        parts.push(trimmed);
        continue;
      }
      if (["+", "-", "*", "/", "%", "(", ")", ","].includes(trimmed)) {
        parts.push(trimmed === "," ? "," : trimmed);
        continue;
      }
      if (trimmed.toLowerCase() === "mod") {
        parts.push("%");
        continue;
      }
      // Some exports include the operator as part of a token.
      if (/^[0-9+\-*/%().\s]+$/.test(trimmed)) {
        parts.push(trimmed);
        continue;
      }
      return null;
    }
    let expression = parts.join(" ");
    if (logic.decimalPlaces !== null && logic.decimalPlaces !== undefined) expression = `round(${expression}, ${logic.decimalPlaces})`;
    return expression;
  }

  if (type === "conditional") {
    return conditionalLogicExpression(logic, inputs, registry, issues, path);
  }

  issues.push({
    severity: "warning",
    code: "jadu-logic-unsupported",
    message: `Jadu logic "${logicName}" has unsupported type "${logic.type ?? "(none)"}"; it is preserved in metadata.`,
    path,
  });
  return null;
}

export function conditionalLogicExpression(
  logic: JaduLogic,
  inputs: Map<string, JaduLogicInput>,
  registry: JaduRegistry,
  issues: ConversionIssue[],
  path: string,
): string | null {
  const conditional = asRecord(logic.conditional);
  if (!conditional) return null;
  const resolveClauseValue = (clause: unknown): { expression: string; isText: boolean } | null => {
    const record = asRecord(clause);
    if (!record) return null;
    const clauseType = (textValue(record.type) ?? "").toLowerCase();
    const value = asRecord(record.value);
    if (!value) return null;
    if (clauseType === "staticvalueclause") {
      const text = textValue(value.staticText) ?? "";
      return { expression: quoteCrown(text), isText: true };
    }
    if (clauseType === "logicclause") {
      const key = registry.logicById.get(textValue(value.logic) ?? "");
      return key ? { expression: key, isText: false } : null;
    }
    if (clauseType === "questionresponseclause") {
      const payload = asRecord(typeof value.question === "string" ? parseJsonValue(value.question) : value.question);
      if (!payload) return null;
      const ref = lookupAnswerReference(registry, textValue(payload.value) ?? "");
      return ref ? { expression: ref, isText: false } : null;
    }
    if (clauseType === "inputclause") {
      const input = inputs.get(textValue(value.input) ?? textValue(value.field) ?? "");
      if (!input) return null;
      const inputType = (textValue(input.type) ?? "").toLowerCase();
      if (inputType === "static") return { expression: quoteCrown(textValue(input.value) ?? ""), isText: true };
      if (inputType === "answer") {
        const key = lookupAnswerReference(registry, textValue(input.value) ?? "");
        return key ? { expression: key, isText: false } : null;
      }
      if (inputType === "logic") {
        const key = registry.logicById.get(textValue(input.value) ?? "");
        return key ? { expression: key, isText: false } : null;
      }
    }
    return null;
  };
  const compareClause = (clauseRecord: Record<string, unknown>): string | null => {
    const left = resolveClauseValue({ type: clauseRecord.clauseType, value: clauseRecord.clauseA });
    const right = clauseRecord.clauseB !== undefined ? resolveClauseValue({ type: clauseRecord.clauseBType, value: clauseRecord.clauseB }) : null;
    const a = asRecord(clauseRecord.clauseA);
    const b = asRecord(clauseRecord.clauseB);
    const operator = (textValue(clauseRecord.operator) ?? "").toLowerCase();
    if (!a) return null;
    const leftValue = resolveClauseValue(a);
    if (!leftValue) return null;
    if (operator === "is empty") return `empty(${leftValue.expression})`;
    if (operator === "is not empty") return `notEmpty(${leftValue.expression})`;
    if (!b) return null;
    const rightValue = resolveClauseValue(b);
    if (!rightValue) return null;
    const rightLiteral = rightValue.isText ? rightValue.expression : rightValue.expression;
    const leftExpr = leftValue.expression;
    switch (operator) {
      case "is equal to":
        return rightValue.isText ? `text(${leftExpr}) == text(${rightLiteral})` : `text(${leftExpr}) == text(${rightLiteral})`;
      case "is not equal to":
        return `text(${leftExpr}) != text(${rightLiteral})`;
      case "is greater than":
        return `number(${leftExpr}) > number(${rightLiteral})`;
      case "is greater than or equal to":
        return `number(${leftExpr}) >= number(${rightLiteral})`;
      case "is less than":
        return `number(${leftExpr}) < number(${rightLiteral})`;
      case "is less than or equal to":
        return `number(${leftExpr}) <= number(${rightLiteral})`;
      case "contains":
        return `contains(${leftExpr}, ${rightLiteral})`;
      case "does not contain":
        return `not (contains(${leftExpr}, ${rightLiteral}))`;
      default:
        return null;
    }
  };
  void inputs;
  const nestedGroup = (condition: Record<string, unknown>, combineWith: "or" | "and" = "or"): string | null => {
    const own = compareClause(condition);
    if (!own) return null;
    const extras: string[] = [];
    for (const nested of asArray<Record<string, unknown>>(condition.conditions)) {
      const nestedExpr = nestedCondition(nested);
      if (!nestedExpr) return null;
      extras.push(nestedExpr);
    }
    if (extras.length === 0) return own;
    const label = (textValue(condition.label) ?? "").toLowerCase();
    return combineConditions([own, ...extras], label.includes("and") ? "and" : combineWith);
  };
  const nestedCondition = (condition: Record<string, unknown>): string | null => {
    const own = nestedGroup(condition);
    return own;
  };
  const statements = asArray<Record<string, unknown>>(conditional.statements);
  if (statements.length === 0) return null;
  const elseValue = resolveClauseValue(conditional.else) ?? { expression: quoteCrown(""), isText: true };
  let expression = elseValue.expression;
  for (const statement of [...statements].reverse()) {
    const conditions = asArray<Record<string, unknown>>(statement.conditions);
    const parts: string[] = [];
    for (const condition of conditions) {
      const part = nestedCondition(condition);
      if (!part) {
        issues.push({
          severity: "warning",
          code: "jadu-logic-conditional-untranslated",
          message: `Conditional Jadu logic "${textValue(logic.name) ?? logic.id ?? ""}" contains a condition that could not be translated.`,
          path,
        });
        return null;
      }
      parts.push(part);
    }
    const test = combineConditions(parts, "and");
    const returned = resolveClauseValue(statement.return);
    if (!returned) return null;
    expression = `if(${test}, ${returned.expression}, ${expression})`;
  }
  return expression;
}
export function collectLogics(files: Record<string, string>, issues: ConversionIssue[]): JaduLogic[] {
  const logics: JaduLogic[] = [];
  for (const entry of filesWithPrefix(files, "misc/logics/")) {
    if (!entry.path.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(entry.content) as JaduLogic;
      if (parsed && typeof parsed === "object") logics.push(parsed);
    } catch {
      issues.push({ severity: "warning", code: "jadu-logic-invalid", message: `Could not parse Jadu logic ${entry.path}.`, path: entry.path });
    }
  }
  return logics;
}
