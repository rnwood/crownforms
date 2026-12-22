import type { FormApi } from "../runtime/api";
import type { ScriptExpression, ScriptFunctionPlan, ScriptPlan, ScriptStatement } from "./plan";
import { callSafeValueMethod } from "./safe-methods";

export interface ExecuteScriptOptions {
  /** Run a named function from `plan.functions` instead of the top-level statements. */
  entry?: string;
  args?: unknown[];
  /** Read-only values available to expressions via the host context. */
  context?: Record<string, unknown>;
}

export interface ExecuteScriptResult {
  results: unknown[];
  errors: string[];
}

class ScriptReturnSignal {
  constructor(readonly value: unknown) {}
}

interface Scope {
  values: Map<string, unknown>;
  parent?: Scope;
}

function lookupLocal(scope: Scope | undefined, name: string): unknown {
  let current = scope;
  while (current) {
    if (current.values.has(name)) return current.values.get(name);
    current = current.parent;
  }
  return undefined;
}

function apiMethod(api: FormApi, method: string): ((...args: unknown[]) => unknown) | undefined {
  const candidate = (api as unknown as Record<string, unknown>)[method];
  return typeof candidate === "function" ? (candidate as (...args: unknown[]) => unknown).bind(api) : undefined;
}

function evaluateExpression(
  expression: ScriptExpression,
  api: FormApi,
  scope: Scope | undefined,
  functions: Map<string, ScriptFunctionPlan>,
  state: { errors: string[]; depth: number },
  options: ExecuteScriptOptions,
): unknown {
  switch (expression.kind) {
    case "literal":
      return expression.value;
    case "field":
      return api.getFieldValue(expression.key);
    case "variable":
      return api.getVariable(expression.name);
    case "local":
      return lookupLocal(scope, expression.name);
    case "unmapped":
      return undefined;
    case "array":
      return expression.items.map((item) =>
        evaluateExpression(item, api, scope, functions, state, options),
      );
    case "object": {
      const output: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(expression.properties)) {
        output[key] = evaluateExpression(value, api, scope, functions, state, options);
      }
      return output;
    }
    case "unary": {
      const value = evaluateExpression(expression.argument, api, scope, functions, state, options);
      switch (expression.operator) {
        case "!":
          return !value;
        case "-":
          return -Number(value);
        case "+":
          return +Number(value);
        case "typeof":
          return typeof value;
        case "void":
          return undefined;
      }
    }
    case "binary": {
      const left = evaluateExpression(expression.left, api, scope, functions, state, options);
      if (expression.operator === "&&") {
        return left ? evaluateExpression(expression.right, api, scope, functions, state, options) : left;
      }
      if (expression.operator === "||") {
        return left ? left : evaluateExpression(expression.right, api, scope, functions, state, options);
      }
      if (expression.operator === "??") {
        return left !== null && left !== undefined
          ? left
          : evaluateExpression(expression.right, api, scope, functions, state, options);
      }
      const right = evaluateExpression(expression.right, api, scope, functions, state, options);
      switch (expression.operator) {
        case "==":
          // Deliberately mirrors JavaScript loose equality used by vendor scripts.
          return left == right;
        case "!=":
          return left != right;
        case "===":
          return left === right;
        case "!==":
          return left !== right;
        case "<":
          return (left as never) < (right as never);
        case "<=":
          return (left as never) <= (right as never);
        case ">":
          return (left as never) > (right as never);
        case ">=":
          return (left as never) >= (right as never);
        case "+":
          return (left as never) + (right as never);
        case "-":
          return Number(left) - Number(right);
        case "*":
          return Number(left) * Number(right);
        case "/":
          return Number(left) / Number(right);
        case "%":
          return Number(left) % Number(right);
        default:
          return undefined;
      }
    }
    case "conditional": {
      const test = evaluateExpression(expression.test, api, scope, functions, state, options);
      return test
        ? evaluateExpression(expression.consequent, api, scope, functions, state, options)
        : evaluateExpression(expression.alternate, api, scope, functions, state, options);
    }
    case "call": {
      const args = expression.args.map((arg) =>
        evaluateExpression(arg, api, scope, functions, state, options),
      );
      const method = apiMethod(api, expression.method);
      if (!method) {
        state.errors.push(`Unknown FormApi method "${expression.method}"`);
        return undefined;
      }
      try {
        return method(...args);
      } catch (error) {
        state.errors.push(error instanceof Error ? error.message : String(error));
        return undefined;
      }
    }
    case "providerCall": {
      const args = expression.args.map((arg) =>
        evaluateExpression(arg, api, scope, functions, state, options),
      );
      try {
        return api.callScriptProvider(expression.namespace, expression.method, args);
      } catch (error) {
        state.errors.push(error instanceof Error ? error.message : String(error));
        return undefined;
      }
    }
    case "method": {
      const target = evaluateExpression(expression.object, api, scope, functions, state, options);
      const args = expression.args.map((arg) =>
        evaluateExpression(arg, api, scope, functions, state, options),
      );
      try {
        return callSafeValueMethod(expression.method, target, args);
      } catch (error) {
        state.errors.push(error instanceof Error ? error.message : String(error));
        return undefined;
      }
    }
    case "functionCall": {
      const args = expression.args.map((arg) =>
        evaluateExpression(arg, api, scope, functions, state, options),
      );
      return runFunction(expression.name, args, api, functions, state, options);
    }
  }
}

function runFunction(
  name: string,
  args: unknown[],
  api: FormApi,
  functions: Map<string, ScriptFunctionPlan>,
  state: { errors: string[]; depth: number },
  options: ExecuteScriptOptions,
): unknown {
  const fn = functions.get(name);
  if (!fn) {
    state.errors.push(`Unknown script function "${name}"`);
    return undefined;
  }
  if (state.depth > 24) {
    state.errors.push(`Script function recursion limit reached at "${name}"`);
    return undefined;
  }
  const scope: Scope = { values: new Map() };
  fn.params.forEach((param, index) => scope.values.set(param, args[index]));
  state.depth += 1;
  try {
    runStatements(fn.body, api, scope, functions, state, options, []);
    return undefined;
  } catch (error) {
    if (error instanceof ScriptReturnSignal) return error.value;
    state.errors.push(error instanceof Error ? error.message : String(error));
    return undefined;
  } finally {
    state.depth -= 1;
  }
}

function runStatements(
  statements: ScriptStatement[],
  api: FormApi,
  scope: Scope,
  functions: Map<string, ScriptFunctionPlan>,
  state: { errors: string[]; depth: number },
  options: ExecuteScriptOptions,
  results: unknown[],
): void {
  for (const statement of statements) {
    switch (statement.kind) {
      case "unmapped":
        break;
      case "block":
        runStatements(statement.body, api, scope, functions, state, options, results);
        break;
      case "setLocal": {
        scope.values.set(statement.name, evaluateExpression(statement.value, api, scope, functions, state, options));
        break;
      }
      case "setVariable": {
        api.setVariable(statement.name, evaluateExpression(statement.value, api, scope, functions, state, options));
        break;
      }
      case "if": {
        const test = evaluateExpression(statement.test, api, scope, functions, state, options);
        if (test) runStatements(statement.consequent, api, scope, functions, state, options, results);
        else if (statement.alternate) runStatements(statement.alternate, api, scope, functions, state, options, results);
        break;
      }
      case "return":
        throw new ScriptReturnSignal(
          statement.value ? evaluateExpression(statement.value, api, scope, functions, state, options) : undefined,
        );
      case "call": {
        const args = statement.args.map((arg) =>
          evaluateExpression(arg, api, scope, functions, state, options),
        );
        const method = apiMethod(api, statement.method);
        if (!method) {
          state.errors.push(`Unknown FormApi method "${statement.method}"`);
          break;
        }
        try {
          const result = method(...args);
          if (result !== undefined) results.push(result);
        } catch (error) {
          state.errors.push(error instanceof Error ? error.message : String(error));
        }
        break;
      }
      case "provider": {
        const args = statement.args.map((arg) =>
          evaluateExpression(arg, api, scope, functions, state, options),
        );
        try {
          const result = api.callScriptProvider(statement.namespace, statement.method, args);
          if (result !== undefined) results.push(result);
        } catch (error) {
          state.errors.push(error instanceof Error ? error.message : String(error));
        }
        break;
      }
      case "functionCall": {
        const args = statement.args.map((arg) =>
          evaluateExpression(arg, api, scope, functions, state, options),
        );
        const result = runFunction(statement.name, args, api, functions, state, options);
        if (result !== undefined) results.push(result);
        break;
      }
    }
  }
}

/**
 * Execute a mapped script plan against a `FormApi`. Only whitelisted plan
 * operations (calls on the API, local control flow and expressions) are run;
 * unmapped vendor statements are never evaluated.
 */
export function executeScriptPlan(
  plan: ScriptPlan,
  api: FormApi,
  options: ExecuteScriptOptions = {},
): ExecuteScriptResult {
  const functions = new Map<string, ScriptFunctionPlan>();
  for (const fn of plan.functions ?? []) functions.set(fn.name, fn);
  const state = { errors: [] as string[], depth: 0 };
  const results: unknown[] = [];
  const scope: Scope = { values: new Map() };
  try {
    if (options.entry) {
      const result = runFunction(options.entry, options.args ?? [], api, functions, state, options);
      if (result !== undefined) results.push(result);
    } else {
      runStatements(plan.statements, api, scope, functions, state, options, results);
    }
  } catch (error) {
    if (error instanceof ScriptReturnSignal) {
      if (error.value !== undefined) results.push(error.value);
    } else {
      state.errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  return { results, errors: state.errors };
}
