import type { ScriptParseIssue } from "./ast";

/** Serializable expression in a mapped form script plan. */
export type ScriptExpression =
  | { kind: "literal"; value: string | number | boolean | null }
  | { kind: "field"; key: string }
  | { kind: "variable"; name: string }
  | { kind: "local"; name: string }
  | { kind: "unary"; operator: "!" | "-" | "+" | "typeof" | "void"; argument: ScriptExpression }
  | { kind: "binary"; operator: string; left: ScriptExpression; right: ScriptExpression }
  | { kind: "conditional"; test: ScriptExpression; consequent: ScriptExpression; alternate: ScriptExpression }
  | { kind: "call"; method: string; args: ScriptExpression[] }
  | { kind: "providerCall"; namespace: string; method: string; args: ScriptExpression[] }
  | { kind: "method"; object: ScriptExpression; method: string; args: ScriptExpression[] }
  | { kind: "functionCall"; name: string; args: ScriptExpression[] }
  | { kind: "array"; items: ScriptExpression[] }
  | { kind: "object"; properties: Record<string, ScriptExpression> }
  | { kind: "unmapped"; source: string };

/** Host-supplied implementation of exotic platform-only script calls. */
export type ScriptProvider = Record<string, (...args: unknown[]) => unknown>;

export interface ScriptCallStatement {
  kind: "call";
  method: string;
  args: ScriptExpression[];
  source?: string;
}

export interface ScriptProviderStatement {
  kind: "provider";
  namespace: string;
  method: string;
  args: ScriptExpression[];
  source?: string;
}

export interface ScriptFunctionCallStatement {
  kind: "functionCall";
  name: string;
  args: ScriptExpression[];
  source?: string;
}

export interface ScriptSetVariableStatement {
  kind: "setVariable";
  name: string;
  value: ScriptExpression;
  source?: string;
}

export interface ScriptSetLocalStatement {
  kind: "setLocal";
  name: string;
  value: ScriptExpression;
  source?: string;
}

export interface ScriptIfStatement {
  kind: "if";
  test: ScriptExpression;
  consequent: ScriptStatement[];
  alternate?: ScriptStatement[];
  source?: string;
}

export interface ScriptBlockStatement {
  kind: "block";
  body: ScriptStatement[];
}

export interface ScriptReturnStatement {
  kind: "return";
  value?: ScriptExpression;
  source?: string;
}

export interface ScriptUnmappedStatement {
  kind: "unmapped";
  source: string;
  reason?: string;
}

export type ScriptStatement =
  | ScriptCallStatement
  | ScriptProviderStatement
  | ScriptFunctionCallStatement
  | ScriptSetVariableStatement
  | ScriptSetLocalStatement
  | ScriptIfStatement
  | ScriptBlockStatement
  | ScriptReturnStatement
  | ScriptUnmappedStatement;

export interface ScriptFunctionPlan {
  name: string;
  params: string[];
  body: ScriptStatement[];
  async?: boolean;
}

export interface ScriptPlanSource {
  vendor: string;
  scriptName?: string;
  fieldKey?: string;
  sectionId?: string;
  stageId?: string;
  path?: string;
}

export type ScriptTrigger = "load" | "change" | "click" | "validate" | "submit" | "ready" | "custom";

/** Vendor JavaScript mapped onto calls on the CrownForms `FormApi`. */
export interface ScriptPlan {
  language: "crownforms/form-script/1";
  source: ScriptPlanSource;
  trigger?: ScriptTrigger;
  /** Whether a bound renderer/host should execute this plan on its trigger (defaults to true). */
  autoRun?: boolean;
  statements: ScriptStatement[];
  functions?: ScriptFunctionPlan[];
  /** Source snippets that could not be mapped safely. */
  unmapped: string[];
  issues: ScriptParseIssue[];
}

export function isScriptPlan(value: unknown): value is ScriptPlan {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ScriptPlan>;
  return candidate.language === "crownforms/form-script/1" && Array.isArray(candidate.statements);
}
