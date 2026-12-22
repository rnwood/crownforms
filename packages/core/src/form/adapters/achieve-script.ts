/**
 * AchieveForms custom action scripts (`field.props.action`) mapped onto the
 * CrownForms `FormApi`.
 *
 * Scripts are parsed with Acorn through the shared `form/script` bridge and are
 * never executed as raw JavaScript. Common DOM / jQuery patterns are mapped to
 * `getFieldValue` / `setFieldValue` calls; DOM event dispatches become mapped
 * no-ops. Anything outside the supported subset is preserved in `plan.unmapped`
 * and reported once per script as a conversion warning.
 */

import type { ConversionIssue } from "../model/types";
import { toFieldIdentifier } from "../model/types";
import {
  astSource,
  calleePath,
  expressionFromNode,
  mapScriptToPlan,
  memberPropertyName,
  type AstNode,
  type ScriptExpression,
  type ScriptMapperContext,
  type ScriptPlan,
  type ScriptStatement,
  type ScriptTrigger,
} from "../script";

export interface AchieveActionScriptOptions {
  fieldKey?: string;
  scriptName?: string;
  path?: string;
  trigger?: ScriptTrigger;
  /** Resolve an AchieveForms raw field name / dataName to its converted key. */
  resolveFieldKey?: (rawName: string) => string | undefined;
}

export interface AchieveActionScriptResult {
  plan: ScriptPlan;
  issues: ConversionIssue[];
}

interface MapperState {
  source: string;
  selectorLocals: Map<string, string>;
  resolveFieldKey: (rawName: string) => string;
}

const STRING_METHODS = new Set([
  "trim",
  "trimStart",
  "trimEnd",
  "toLowerCase",
  "toUpperCase",
  "replace",
  "replaceAll",
  "substring",
  "substr",
  "slice",
  "split",
  "concat",
  "padStart",
  "padEnd",
  "includes",
  "startsWith",
  "endsWith",
  "indexOf",
  "lastIndexOf",
  "toString",
  "valueOf",
]);

function literal(value: string | number | boolean | null): ScriptExpression {
  return { kind: "literal", value };
}

function unwrapNode(node: unknown): AstNode | undefined {
  let current = node as AstNode | undefined;
  while (current && (current.type === "ChainExpression" || current.type === "ParenthesizedExpression")) {
    current = current.expression as AstNode | undefined;
  }
  return current;
}

function stringLiteral(node: unknown): string | undefined {
  const ast = unwrapNode(node);
  if (!ast) return undefined;
  if (ast.type === "Literal" && typeof ast.value === "string") return ast.value;
  if (ast.type === "TemplateLiteral") {
    const expressions = Array.isArray(ast.expressions) ? ast.expressions : [];
    const quasis = Array.isArray(ast.quasis) ? ast.quasis : [];
    if (expressions.length === 0 && quasis.length === 1) {
      const cooked = (quasis[0] as { value?: { cooked?: unknown } }).value?.cooked;
      if (typeof cooked === "string") return cooked;
    }
  }
  return undefined;
}

/** Extract a field name from a simple CSS / jQuery selector. */
function fieldNameFromSelector(selector: string): string | undefined {
  const text = selector.trim();
  if (!text) return undefined;
  const attr = /\[\s*(?:name|id)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*\]/i.exec(text);
  if (attr) {
    const value = attr[1] ?? attr[2] ?? attr[3];
    if (value && value.trim() !== "") return value;
  }
  const id = /#([A-Za-z0-9_\-]+)/.exec(text);
  if (id) return id[1];
  return undefined;
}

/** Field name targeted by `document.getElementById(...)`, `querySelector(...)` or `$('#id')`. */
function selectorCallTarget(node: unknown): string | undefined {
  const ast = unwrapNode(node);
  if (!ast || ast.type !== "CallExpression") return undefined;
  const path = calleePath(ast);
  if (!path) return undefined;
  const name = path.join(".");
  const args = Array.isArray(ast.arguments) ? (ast.arguments as AstNode[]) : [];
  const value = stringLiteral(args[0]);
  if (value === undefined) return undefined;
  if (name === "document.getElementById") return value;
  if (name === "document.querySelector" || name === "$" || name === "jQuery") {
    return fieldNameFromSelector(value);
  }
  return undefined;
}

function receiverFieldName(node: unknown, selectorLocals: Map<string, string>): string | undefined {
  const ast = unwrapNode(node);
  if (!ast) return undefined;
  if (ast.type === "Identifier") return selectorLocals.get(String(ast.name));
  return selectorCallTarget(ast);
}

function isDomFieldValueRead(node: unknown, selectorLocals: Map<string, string>): boolean {
  const ast = unwrapNode(node);
  if (!ast || ast.type !== "MemberExpression") return false;
  const property = memberPropertyName(ast);
  if (property !== "value" && property !== "checked") return false;
  return Boolean(receiverFieldName(ast.object, selectorLocals));
}

function isNoopEventCall(node: unknown, selectorLocals: Map<string, string>): boolean {
  const ast = unwrapNode(node);
  if (!ast || ast.type !== "CallExpression") return false;
  const callee = unwrapNode(ast.callee);
  if (!callee || callee.type !== "MemberExpression") return false;
  const property = memberPropertyName(callee);
  if (property === "dispatchEvent") return true;
  if (property === "trigger") return Boolean(receiverFieldName(callee.object, selectorLocals));
  return false;
}

function isUnsupportedLocalStringMethod(node: unknown, context: ScriptMapperContext): boolean {
  const ast = unwrapNode(node);
  if (!ast || ast.type !== "CallExpression") return false;
  const callee = unwrapNode(ast.callee);
  if (!callee || callee.type !== "MemberExpression") return false;
  const property = memberPropertyName(callee);
  if (!property || !STRING_METHODS.has(property)) return false;
  const receiver = unwrapNode(callee.object);
  if (!receiver || receiver.type !== "Identifier") return false;
  return context.locals.has(String(receiver.name));
}

function hasUnmapped(expression: ScriptExpression): boolean {
  switch (expression.kind) {
    case "unmapped":
      return true;
    case "unary":
      return hasUnmapped(expression.argument);
    case "binary":
      return hasUnmapped(expression.left) || hasUnmapped(expression.right);
    case "conditional":
      return hasUnmapped(expression.test) || hasUnmapped(expression.consequent) || hasUnmapped(expression.alternate);
    case "call":
    case "providerCall":
    case "functionCall":
      return expression.args.some(hasUnmapped);
    case "method":
      return hasUnmapped(expression.object) || expression.args.some(hasUnmapped);
    case "array":
      return expression.items.some(hasUnmapped);
    case "object":
      return Object.values(expression.properties).some(hasUnmapped);
    default:
      return false;
  }
}

function mapValueExpression(node: unknown, context: ScriptMapperContext, state: MapperState): ScriptExpression {
  const ast = unwrapNode(node);
  if (ast && ast.type === "MemberExpression") {
    const property = memberPropertyName(ast);
    if (property === "value" || property === "checked") {
      const raw = receiverFieldName(ast.object, state.selectorLocals);
      if (raw) return { kind: "field", key: state.resolveFieldKey(raw) };
    }
  }
  return expressionFromNode(node, context);
}

function unmappedStatement(
  node: AstNode,
  context: ScriptMapperContext,
  state: MapperState,
  reason: string,
): ScriptStatement {
  const source = astSource(state.source, node) || "<statement>";
  context.unmapped?.(source, node, reason);
  return { kind: "unmapped", source, reason };
}

function mapCallExpressionNode(
  node: AstNode,
  context: ScriptMapperContext,
  state: MapperState,
): ScriptExpression | undefined {
  const callee = unwrapNode(node.callee);
  if (!callee || callee.type !== "MemberExpression") return undefined;
  const property = memberPropertyName(callee);
  if (!property) return undefined;
  if (property === "val") {
    const raw = receiverFieldName(callee.object, state.selectorLocals);
    if (!raw) return undefined;
    const key = state.resolveFieldKey(raw);
    const rawArgs = Array.isArray(node.arguments) ? (node.arguments as AstNode[]) : [];
    if (rawArgs.length === 0) {
      return { kind: "call", method: "getFieldValue", args: [literal(key)] };
    }
    if (rawArgs.length === 1) {
      const value = mapValueExpression(rawArgs[0], context, state);
      if (hasUnmapped(value)) return undefined;
      return { kind: "call", method: "setFieldValue", args: [literal(key), value] };
    }
    return undefined;
  }
  if (property === "trigger" || property === "dispatchEvent") {
    if (property === "trigger" && !receiverFieldName(callee.object, state.selectorLocals)) return undefined;
    return literal(null);
  }
  return undefined;
}

function mapStatementNode(
  node: AstNode,
  context: ScriptMapperContext,
  state: MapperState,
): ScriptStatement | ScriptStatement[] | undefined {
  const ast = unwrapNode(node);
  if (!ast) return undefined;

  if (ast.type === "ExpressionStatement") {
    const expression = unwrapNode(ast.expression);
    if (!expression) return undefined;
    if (expression.type === "AssignmentExpression") {
      const left = unwrapNode(expression.left);
      const rightNode = expression.right;
      const operator = typeof expression.operator === "string" ? expression.operator : "=";
      if (operator !== "=") {
        return unmappedStatement(ast, context, state, "unsupported assignment operator");
      }
      if (left && left.type === "MemberExpression") {
        const property = memberPropertyName(left);
        if (property === "value" || property === "checked") {
          const raw = receiverFieldName(left.object, state.selectorLocals);
          if (raw) {
            const key = state.resolveFieldKey(raw);
            const value = mapValueExpression(rightNode, context, state);
            if (hasUnmapped(value)) {
              return unmappedStatement(ast, context, state, "assignment value is not mapped");
            }
            return {
              kind: "call",
              method: "setFieldValue",
              args: [literal(key), value],
              source: astSource(state.source, ast),
            };
          }
        }
        return unmappedStatement(ast, context, state, "assignment target is not mapped");
      }
      if (left && left.type === "Identifier") {
        const name = String(left.name);
        if (state.selectorLocals.has(name)) {
          const next = selectorCallTarget(rightNode);
          if (next) {
            state.selectorLocals.set(name, next);
            return {
              kind: "setLocal",
              name,
              value: literal(next),
              source: astSource(state.source, ast),
            };
          }
          state.selectorLocals.delete(name);
        }
        if (context.locals.has(name)) {
          const value = mapValueExpression(rightNode, context, state);
          if (hasUnmapped(value)) {
            return unmappedStatement(ast, context, state, "assignment value is not mapped");
          }
          return { kind: "setLocal", name, value, source: astSource(state.source, ast) };
        }
        return unmappedStatement(ast, context, state, "assignment target is not mapped");
      }
      return unmappedStatement(ast, context, state, "assignment target is not mapped");
    }
    if (expression.type === "CallExpression" && isNoopEventCall(expression, state.selectorLocals)) {
      return [];
    }
    return undefined;
  }

  if (ast.type === "VariableDeclaration") {
    const declarations = Array.isArray(ast.declarations) ? (ast.declarations as AstNode[]) : [];
    if (declarations.length === 1) {
      const declaration = declarations[0]!;
      const id = declaration.id as AstNode | undefined;
      const init = unwrapNode(declaration.init);
      if (id?.type === "Identifier" && init) {
        const name = String(id.name);
        const selectorRaw = selectorCallTarget(init);
        if (selectorRaw) {
          context.locals.add(name);
          state.selectorLocals.set(name, selectorRaw);
          return {
            kind: "setLocal",
            name,
            value: literal(selectorRaw),
            source: astSource(state.source, ast),
          };
        }
        if (isDomFieldValueRead(init, state.selectorLocals)) {
          context.locals.add(name);
          const value = mapValueExpression(init, context, state);
          if (!hasUnmapped(value)) {
            return { kind: "setLocal", name, value, source: astSource(state.source, ast) };
          }
          return unmappedStatement(ast, context, state, "declaration value is not mapped");
        }
      }
    }
    return undefined;
  }

  return undefined;
}

function addUnmapped(plan: ScriptPlan, snippet: string): void {
  const text = snippet.trim();
  if (text && !plan.unmapped.includes(snippet) && !plan.unmapped.includes(text)) plan.unmapped.push(snippet);
}

function collectUnmappedExpressions(expression: ScriptExpression, plan: ScriptPlan): void {
  switch (expression.kind) {
    case "unmapped":
      addUnmapped(plan, expression.source);
      break;
    case "unary":
      collectUnmappedExpressions(expression.argument, plan);
      break;
    case "binary":
      collectUnmappedExpressions(expression.left, plan);
      collectUnmappedExpressions(expression.right, plan);
      break;
    case "conditional":
      collectUnmappedExpressions(expression.test, plan);
      collectUnmappedExpressions(expression.consequent, plan);
      collectUnmappedExpressions(expression.alternate, plan);
      break;
    case "call":
    case "functionCall":
      for (const arg of expression.args) collectUnmappedExpressions(arg, plan);
      break;
    case "array":
      for (const item of expression.items) collectUnmappedExpressions(item, plan);
      break;
    case "object":
      for (const value of Object.values(expression.properties)) collectUnmappedExpressions(value, plan);
      break;
    default:
      break;
  }
}

function collectUnmappedStatements(statements: ScriptStatement[], plan: ScriptPlan): void {
  for (const statement of statements) {
    switch (statement.kind) {
      case "unmapped":
        addUnmapped(plan, statement.source);
        break;
      case "block":
        collectUnmappedStatements(statement.body, plan);
        break;
      case "if":
        collectUnmappedExpressions(statement.test, plan);
        collectUnmappedStatements(statement.consequent, plan);
        if (statement.alternate) collectUnmappedStatements(statement.alternate, plan);
        break;
      case "setVariable":
      case "setLocal":
        collectUnmappedExpressions(statement.value, plan);
        break;
      case "call":
      case "functionCall":
        for (const arg of statement.args) collectUnmappedExpressions(arg, plan);
        break;
      case "return":
        if (statement.value) collectUnmappedExpressions(statement.value, plan);
        break;
      default:
        break;
    }
  }
}

function collectUnmappedPlanContent(plan: ScriptPlan): void {
  collectUnmappedStatements(plan.statements, plan);
  for (const fn of plan.functions ?? []) collectUnmappedStatements(fn.body, plan);
}

/**
 * Parse and map one AchieveForms `props.action` script into a `ScriptPlan`
 * targeting the `FormApi`, plus conversion warnings for parse errors and
 * unmapped content.
 */
export function mapAchieveActionScript(
  source: string,
  options: AchieveActionScriptOptions = {},
): AchieveActionScriptResult {
  const sourceText = typeof source === "string" ? source : String(source ?? "");
  const selectorLocals = new Map<string, string>();
  const state: MapperState = {
    source: sourceText,
    selectorLocals,
    resolveFieldKey: (rawName: string) => {
      const name = rawName.trim();
      const resolved = options.resolveFieldKey?.(name);
      if (resolved) return resolved;
      return toFieldIdentifier(name);
    },
  };

  const { plan } = mapScriptToPlan(sourceText, {
    vendor: "achieveforms",
    ...(options.scriptName ? { scriptName: options.scriptName } : {}),
    ...(options.fieldKey ? { fieldKey: options.fieldKey } : {}),
    ...(options.path ? { path: options.path } : {}),
    trigger: options.trigger ?? "click",
    autoRun: true,
    mapCallExpression: (node, context) => mapCallExpressionNode(node, context, state),
    mapMember: (path) => {
      if (path.length === 2 && (path[1] === "value" || path[1] === "checked")) {
        const raw = state.selectorLocals.get(path[0]!);
        if (raw) return { kind: "field", key: state.resolveFieldKey(raw) };
      }
      return undefined;
    },
    mapAssignment: (target, value, node) => {
      if (target.kind !== "field" || hasUnmapped(value)) return undefined;
      return {
        kind: "call",
        method: "setFieldValue",
        args: [literal(target.key), value],
        source: astSource(state.source, node),
      };
    },
    mapStatement: (node, context) => mapStatementNode(node, context, state),
  });

  const issues: ConversionIssue[] = [];
  const label = options.scriptName ?? options.fieldKey ?? "field";
  if (plan.issues.length > 0) {
    issues.push({
      severity: "warning",
      code: "achieve-action-script-parse-error",
      message: `Could not parse Service Designer action script for "${label}": ${plan.issues.map((issue) => issue.message).join("; ")}. The original script is preserved in field extensions.`,
      ...(options.path ? { path: options.path } : {}),
    });
  } else {
    collectUnmappedPlanContent(plan);
    if (plan.unmapped.length > 0) {
      issues.push({
        severity: "warning",
        code: "achieve-action-script-unmapped",
        message: `Service Designer action script for "${label}" contains ${plan.unmapped.length} unmapped snippet(s); only mapped FormApi calls will run and the original script is preserved in field extensions.`,
        ...(options.path ? { path: options.path } : {}),
      });
    }
  }
  return { plan, issues };
}
