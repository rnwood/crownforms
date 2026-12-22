import { astSource, parseScript, type AstNode, type ParsedScript, type ParseScriptOptions } from "./ast";
import type { Program } from "acorn";
import { SAFE_VALUE_METHODS } from "./safe-methods";
import type {
  ScriptExpression,
  ScriptFunctionPlan,
  ScriptPlan,
  ScriptPlanSource,
  ScriptStatement,
  ScriptTrigger,
} from "./plan";

export interface ScriptMapperContext {
  source: string;
  /** Identifiers treated as local variables rather than fields/globals. */
  locals: Set<string>;
  /** Local/helper function names declared in this script. */
  knownFunctions: Set<string>;
  resolveIdentifier?: (name: string, node: AstNode) => ScriptExpression | undefined;
  mapMember?: (path: string[], node: AstNode) => ScriptExpression | undefined;
  mapCall?: (name: string, args: ScriptExpression[], node: AstNode, rawArgs: AstNode[]) => ScriptExpression | undefined;
  /** Full override for any call expression, including chained receivers such as `obj.get('x').setValue(1)`. */
  mapCallExpression?: (node: AstNode, context: ScriptMapperContext) => ScriptExpression | undefined;
  mapCallStatement?: (name: string, args: ScriptExpression[], node: AstNode) => ScriptStatement | undefined;
  mapAssignment?: (
    target: ScriptExpression,
    value: ScriptExpression,
    node: AstNode,
    targetNode: AstNode,
    valueNode: AstNode,
  ) => ScriptStatement | ScriptStatement[] | undefined;
  /** Optional per-statement override; return `undefined` to use generic mapping. */
  mapStatement?: (node: AstNode, context: ScriptMapperContext) => ScriptStatement | ScriptStatement[] | undefined;
  /** Receives unmapped source snippets (also appended to plan.unmapped). */
  unmapped?: (snippet: string, node?: AstNode, reason?: string) => void;
}

export interface MapScriptOptions {
  vendor: string;
  scriptName?: string;
  fieldKey?: string;
  sectionId?: string;
  stageId?: string;
  path?: string;
  trigger?: ScriptTrigger;
  /** Whether a bound renderer/host should auto-run the plan (defaults to true when omitted). */
  autoRun?: boolean;
  parse?: ParseScriptOptions;
  locals?: Iterable<string>;
  /** Map top-level function declarations into `plan.functions` (default true). */
  includeFunctions?: boolean;
  /** Optional AST transform hook before generic mapping (for vendor script bodies). */
  transformProgram?: (program: Program, context: ScriptMapperContext) => void;
  /** Mapper hooks. */
  resolveIdentifier?: ScriptMapperContext["resolveIdentifier"];
  mapMember?: ScriptMapperContext["mapMember"];
  mapCall?: ScriptMapperContext["mapCall"];
  mapCallExpression?: ScriptMapperContext["mapCallExpression"];
  mapCallStatement?: ScriptMapperContext["mapCallStatement"];
  mapAssignment?: ScriptMapperContext["mapAssignment"];
  mapStatement?: ScriptMapperContext["mapStatement"];
}

function unmappedExpression(source: string, node: unknown): ScriptExpression {
  return { kind: "unmapped", source: astSource(source, node) };
}

function snippet(source: string, node: unknown): string {
  return astSource(source, node) || "<statement>";
}

function identifierName(node: unknown): string | undefined {
  if (!node || typeof node !== "object") return undefined;
  const candidate = node as { type?: unknown; name?: unknown };
  return candidate.type === "Identifier" && typeof candidate.name === "string" ? candidate.name : undefined;
}

/** Static dotted name for Identifier / MemberExpression / `this` paths, e.g. `formContext.ui.tabs`. */
export function staticMemberPath(node: unknown): string[] | null {
  if (!node || typeof node !== "object") return null;
  const candidate = node as AstNode;
  switch (candidate.type) {
    case "Identifier":
      return typeof candidate.name === "string" ? [candidate.name] : null;
    case "ThisExpression":
      return ["this"];
    case "ChainExpression":
      return staticMemberPath(candidate.expression);
    case "MemberExpression": {
      const object = staticMemberPath(candidate.object);
      if (!object) return null;
      const property = candidate.property as AstNode | undefined;
      if (!candidate.computed && property && property.type === "Identifier" && typeof property.name === "string") {
        return [...object, property.name];
      }
      if (candidate.computed && property && property.type === "Literal" && (typeof property.value === "string" || typeof property.value === "number")) {
        return [...object, String(property.value)];
      }
      return null;
    }
    default:
      return null;
  }
}

/** Return the dotted name of a call target (for `$('#id').val(...)` this returns `$`). */
export function calleePath(call: AstNode): string[] | null {
  return staticMemberPath(call.callee);
}

/** Property name of a member expression (identifier or literal computed key). */
export function memberPropertyName(member: unknown): string | undefined {
  if (!member || typeof member !== "object") return undefined;
  const ast = member as AstNode;
  if (ast.type !== "MemberExpression") return undefined;
  const property = ast.property as AstNode | undefined;
  if (!ast.computed && property?.type === "Identifier" && typeof property.name === "string") return property.name;
  if (ast.computed && property?.type === "Literal" && (typeof property.value === "string" || typeof property.value === "number")) {
    return String(property.value);
  }
  return undefined;
}

function isConstantTruthyLiteral(node: AstNode): boolean | undefined {
  if (node.type === "Literal") {
    if (typeof node.value === "string" || typeof node.value === "number" || typeof node.value === "boolean") {
      return Boolean(node.value);
    }
    if (node.value === null) return false;
  }
  return undefined;
}

export function expressionFromNode(node: unknown, context: ScriptMapperContext): ScriptExpression {
  if (!node || typeof node !== "object") return { kind: "unmapped", source: "" };
  const ast = node as AstNode;
  switch (ast.type) {
    case "Literal": {
      const value = ast.value;
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value === null) {
        return { kind: "literal", value };
      }
      return unmappedExpression(context.source, ast);
    }
    case "TemplateLiteral": {
      const expressions = Array.isArray(ast.expressions) ? ast.expressions : [];
      const quasis = Array.isArray(ast.quasis) ? ast.quasis : [];
      if (expressions.length === 0 && quasis.length === 1) {
        const cooked = (quasis[0] as { value?: { cooked?: unknown } }).value?.cooked;
        return { kind: "literal", value: typeof cooked === "string" ? cooked : "" };
      }
      return unmappedExpression(context.source, ast);
    }
    case "Identifier": {
      const name = String(ast.name);
      if (name === "true") return { kind: "literal", value: true };
      if (name === "false") return { kind: "literal", value: false };
      if (name === "null") return { kind: "literal", value: null };
      if (name === "undefined") return { kind: "literal", value: null };
      if (context.knownFunctions.has(name)) return { kind: "functionCall", name, args: [] };
      const resolved = context.resolveIdentifier?.(name, ast);
      if (resolved) return resolved;
      if (context.locals.has(name)) return { kind: "local", name };
      return unmappedExpression(context.source, ast);
    }
    case "ChainExpression":
      return expressionFromNode(ast.expression, context);
    case "ParenthesizedExpression":
      return expressionFromNode(ast.expression, context);
    case "MemberExpression": {
      const path = staticMemberPath(ast);
      if (path) {
        const mapped = context.mapMember?.(path, ast);
        if (mapped) return mapped;
      }
      return unmappedExpression(context.source, ast);
    }
    case "UnaryExpression": {
      const operator = String(ast.operator);
      if (!["!", "-", "+", "typeof", "void"].includes(operator)) return unmappedExpression(context.source, ast);
      return { kind: "unary", operator: operator as "!" | "-" | "+" | "typeof" | "void", argument: expressionFromNode(ast.argument, context) };
    }
    case "BinaryExpression":
    case "LogicalExpression": {
      return {
        kind: "binary",
        operator: String(ast.operator),
        left: expressionFromNode(ast.left, context),
        right: expressionFromNode(ast.right, context),
      };
    }
    case "ConditionalExpression":
      return {
        kind: "conditional",
        test: expressionFromNode(ast.test, context),
        consequent: expressionFromNode(ast.consequent, context),
        alternate: expressionFromNode(ast.alternate, context),
      };
    case "ArrayExpression": {
      const elements = Array.isArray(ast.elements) ? ast.elements : [];
      return { kind: "array", items: elements.map((item: unknown) => expressionFromNode(item, context)) };
    }
    case "ObjectExpression": {
      const properties: Record<string, ScriptExpression> = {};
      const list = Array.isArray(ast.properties) ? ast.properties : [];
      for (const property of list as AstNode[]) {
        if (property.type !== "Property" || property.computed || property.kind !== "init") return unmappedExpression(context.source, ast);
        const keyNode = property.key as AstNode;
        const key =
          keyNode?.type === "Identifier"
            ? String(keyNode.name)
            : keyNode?.type === "Literal"
              ? String(keyNode.value)
              : undefined;
        if (!key) return unmappedExpression(context.source, ast);
        properties[key] = expressionFromNode(property.value, context);
      }
      return { kind: "object", properties };
    }
    case "CallExpression": {
      const customCall = context.mapCallExpression?.(ast, context);
      if (customCall) return customCall;
      const path = calleePath(ast);
      const rawArgs = Array.isArray(ast.arguments) ? (ast.arguments as AstNode[]) : [];
      const args = rawArgs.map((arg) => expressionFromNode(arg, context));
      const name = path ? path.join(".") : "";
      if (name) {
        const mapped = context.mapCall?.(name, args, ast, rawArgs);
        if (mapped) return mapped;
        const simple = path!.length === 1 ? path![0]! : undefined;
        if (simple && context.knownFunctions.has(simple)) return { kind: "functionCall", name: simple, args };
      }
      const callee = ast.callee as AstNode | undefined;
      if (callee?.type === "MemberExpression") {
        const method = memberPropertyName(callee);
        if (method && SAFE_VALUE_METHODS.has(method)) {
          const object = expressionFromNode(callee.object, context);
          if (object.kind !== "unmapped" && args.every((arg) => arg.kind !== "unmapped")) {
            return { kind: "method", object, method, args };
          }
        }
      }
      return unmappedExpression(context.source, ast);
    }
    default:
      return unmappedExpression(context.source, ast);
  }
}

function assignmentTarget(node: unknown, context: ScriptMapperContext): ScriptExpression | undefined {
  if (!node || typeof node !== "object") return undefined;
  const ast = node as AstNode;
  if (ast.type === "Identifier") {
    const name = String(ast.name);
    if (context.locals.has(name)) return { kind: "local", name };
    const resolved = context.resolveIdentifier?.(name, ast);
    if (resolved) return resolved;
    return undefined;
  }
  if (ast.type === "MemberExpression") {
    const path = staticMemberPath(ast) ?? calleePath(ast);
    if (path) {
      const mapped = context.mapMember?.(path, ast);
      if (mapped) return mapped;
    }
  }
  return undefined;
}

function expressionToStatement(expression: ScriptExpression, context: ScriptMapperContext, node: AstNode): ScriptStatement | undefined {
  if (expression.kind === "call") {
    return { kind: "call", method: expression.method, args: expression.args, source: snippet(context.source, node) };
  }
  if (expression.kind === "providerCall") {
    return {
      kind: "provider",
      namespace: expression.namespace,
      method: expression.method,
      args: expression.args,
      source: snippet(context.source, node),
    };
  }
  if (expression.kind === "functionCall") {
    return { kind: "functionCall", name: expression.name, args: expression.args, source: snippet(context.source, node) };
  }
  return undefined;
}

export function statementsFromNode(node: unknown, context: ScriptMapperContext): ScriptStatement[] {
  if (!node || typeof node !== "object") return [];
  const ast = node as AstNode;
  const custom = context.mapStatement?.(ast, context);
  if (custom !== undefined) return Array.isArray(custom) ? custom : [custom];

  const recordUnmapped = (reason?: string): ScriptStatement => {
    const text = snippet(context.source, ast);
    context.unmapped?.(text, ast, reason);
    return { kind: "unmapped", source: text, reason };
  };

  switch (ast.type) {
    case "EmptyStatement":
      return [];
    case "BlockStatement": {
      const body = Array.isArray(ast.body) ? (ast.body as AstNode[]) : [];
      return [{ kind: "block", body: body.flatMap((statement) => statementsFromNode(statement, context)) }];
    }
    case "ExpressionStatement": {
      const expression = ast.expression as AstNode | undefined;
      if (!expression) return [];
      if (expression.type === "AssignmentExpression") {
        if (expression.operator !== "=") return [recordUnmapped("unsupported assignment operator")];
        const target = assignmentTarget(expression.left, context);
        const value = expression.value as AstNode;
        const right = expressionFromNode(value, context);
        const customAssignment = target
          ? context.mapAssignment?.(target, right, ast, expression.left as AstNode, value)
          : undefined;
        if (customAssignment !== undefined) {
          return Array.isArray(customAssignment) ? customAssignment : [customAssignment];
        }
        if (target?.kind === "local") {
          return [{ kind: "setLocal", name: target.name, value: right }];
        }
        return [recordUnmapped("assignment target is not mapped")];
      }
      if (expression.type === "UpdateExpression") {
        const argument = expression.argument as AstNode;
        if (argument?.type === "Identifier") {
          const name = String(argument.name);
          if (context.locals.has(name)) {
            const operator = expression.operator === "++" ? "+" : "-";
            const delta = expression.prefix ? 1 : 1;
            return [{ kind: "setLocal", name, value: { kind: "binary", operator: "+", left: { kind: "local", name }, right: { kind: "literal", value: operator === "+" ? delta : -delta } } }];
          }
        }
        return [recordUnmapped("unsupported update expression")];
      }
      if (expression.type === "CallExpression") {
        const customExpr = context.mapCallExpression?.(expression, context);
        if (customExpr) {
          const customStatement = expressionToStatement(customExpr, context, expression);
          if (customStatement) return [customStatement];
        }
        const path = calleePath(expression);
        const name = path ? path.join(".") : "";
        const rawArgs = Array.isArray(expression.arguments) ? (expression.arguments as AstNode[]) : [];
        const args = rawArgs.map((arg) => expressionFromNode(arg, context));
        if (name) {
          const custom = context.mapCallStatement?.(name, args, expression);
          if (custom !== undefined) return Array.isArray(custom) ? custom : [custom];
        }
        const mapped = name ? context.mapCall?.(name, args, expression, rawArgs) : undefined;
        if (mapped) {
          const statement = expressionToStatement(mapped, context, expression);
          if (statement) return [statement];
        }
        if (path && path.length === 1 && context.knownFunctions.has(path[0]!)) {
          return [{ kind: "functionCall", name: path[0]!, args, source: snippet(context.source, ast) }];
        }
        return [recordUnmapped("call is not mapped")];
      }
      const expr = expressionFromNode(expression, context);
      const mappedExpr =
        expr.kind === "call" || expr.kind === "providerCall" || expr.kind === "functionCall"
          ? expressionToStatement(expr, context, expression)
          : undefined;
      return mappedExpr ? [mappedExpr] : [recordUnmapped("expression statement not mapped")];
    }
    case "VariableDeclaration": {
      const declarations = Array.isArray(ast.declarations) ? (ast.declarations as AstNode[]) : [];
      const out: ScriptStatement[] = [];
      for (const declaration of declarations) {
        const id = identifierName(declaration.id);
        if (!id || !declaration.init) {
          const text = snippet(context.source, ast);
          context.unmapped?.(text, ast, "destructuring or uninitialised declaration");
          out.push({ kind: "unmapped", source: text, reason: "destructuring or uninitialised declaration" });
          continue;
        }
        context.locals.add(id);
        out.push({ kind: "setLocal", name: id, value: expressionFromNode(declaration.init, context) });
      }
      return out;
    }
    case "FunctionDeclaration":
      // Handled by the program mapper; ignore inline declarations here.
      return [];
    case "IfStatement": {
      const test = expressionFromNode(ast.test, context);
      const consequent = statementsFromNode(ast.consequent, context);
      const alternate = ast.alternate ? statementsFromNode(ast.alternate, context) : undefined;
      // Constant conditions are folded so mapped plans stay clean.
      if (ast.test && typeof ast.test === "object") {
        const constant = isConstantTruthyLiteral(ast.test as AstNode);
        if (constant === true) return consequent;
        if (constant === false) return alternate ?? [];
      }
      return [{ kind: "if", test, consequent, ...(alternate ? { alternate } : {}), source: snippet(context.source, ast) }];
    }
    case "ReturnStatement": {
      return [
        {
          kind: "return",
          ...(ast.argument ? { value: expressionFromNode(ast.argument, context) } : {}),
          source: snippet(context.source, ast),
        },
      ];
    }
    case "TryStatement": {
      // Map the try block and (if present) the finalizer; catch handlers are left unmapped.
      const block = ast.block ? statementsFromNode(ast.block, context) : [];
      const finalizer = ast.finalizer ? statementsFromNode(ast.finalizer, context) : [];
      return [...block, ...finalizer];
    }
    default: {
      const text = snippet(context.source, ast);
      context.unmapped?.(text, ast, `${String(ast.type)} is not supported`);
      return [{ kind: "unmapped", source: text, reason: `${String(ast.type)} is not supported` }];
    }
  }
}

export function mapProgram(program: Program, context: ScriptMapperContext, includeFunctions = true): { statements: ScriptStatement[]; functions: ScriptFunctionPlan[] } {
  const body = Array.isArray(program.body) ? (program.body as unknown as AstNode[]) : [];
  for (const statement of body) {
    if (statement.type === "FunctionDeclaration") {
      const name = identifierName(statement.id);
      if (name) context.knownFunctions.add(name);
    } else if (statement.type === "VariableDeclaration") {
      const declarations = Array.isArray(statement.declarations) ? (statement.declarations as AstNode[]) : [];
      for (const declaration of declarations) {
        const name = identifierName(declaration.id);
        if (name) context.locals.add(name);
      }
    }
  }
  const statements: ScriptStatement[] = [];
  const functions: ScriptFunctionPlan[] = [];
  for (const statement of body) {
    if (statement.type === "FunctionDeclaration") {
      if (!includeFunctions) continue;
      const name = identifierName(statement.id);
      if (!name) {
        context.unmapped?.(snippet(context.source, statement), statement, "anonymous function declaration");
        continue;
      }
      const params = (Array.isArray(statement.params) ? (statement.params as AstNode[]) : [])
        .map((param) => identifierName(param))
        .filter((param): param is string => Boolean(param));
      const childLocals = new Set(context.locals);
      for (const param of params) childLocals.add(param);
      const childContext: ScriptMapperContext = { ...context, locals: childLocals };
      const bodyNode = statement.body as AstNode | undefined;
      const bodyStatements =
        bodyNode && Array.isArray(bodyNode.body) ? (bodyNode.body as AstNode[]).flatMap((child) => statementsFromNode(child, childContext)) : [];
      functions.push({ name, params, body: bodyStatements, ...(statement.async ? { async: true } : {}) });
      continue;
    }
    statements.push(...statementsFromNode(statement, context));
  }
  return { statements, functions };
}

export interface ScriptParseAndMapResult {
  parsed: ParsedScript;
  plan: ScriptPlan;
}

/** Parse with Acorn and map a complete script to a `ScriptPlan`. */
export function mapScriptToPlan(source: string, options: MapScriptOptions): ScriptParseAndMapResult {
  const parsed = parseScript(source, options.parse);
  const sourceInfo: ScriptPlanSource = {
    vendor: options.vendor,
    ...(options.scriptName ? { scriptName: options.scriptName } : {}),
    ...(options.fieldKey ? { fieldKey: options.fieldKey } : {}),
    ...(options.sectionId ? { sectionId: options.sectionId } : {}),
    ...(options.stageId ? { stageId: options.stageId } : {}),
    ...(options.path ? { path: options.path } : {}),
  };
  const unmapped: string[] = [];
  const context: ScriptMapperContext = {
    source,
    locals: new Set(options.locals ?? []),
    knownFunctions: new Set(),
    resolveIdentifier: options.resolveIdentifier,
    mapMember: options.mapMember,
    mapCall: options.mapCall,
    mapCallExpression: options.mapCallExpression,
    mapCallStatement: options.mapCallStatement,
    mapAssignment: options.mapAssignment,
    mapStatement: options.mapStatement,
    unmapped: (snippetText) => {
      if (!unmapped.includes(snippetText)) unmapped.push(snippetText);
    },
  };
  const plan: ScriptPlan = {
    language: "crownforms/form-script/1",
    source: sourceInfo,
    ...(options.trigger ? { trigger: options.trigger } : {}),
    ...(options.autoRun !== undefined ? { autoRun: options.autoRun } : {}),
    statements: [],
    unmapped,
    issues: parsed.issues,
  };
  if (!parsed.program) return { parsed, plan };
  options.transformProgram?.(parsed.program, context);
  const mapped = mapProgram(parsed.program, context, options.includeFunctions !== false);
  plan.statements = mapped.statements;
  if (mapped.functions.length > 0) plan.functions = mapped.functions;
  return { parsed, plan };
}
