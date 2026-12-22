export type ExpressionDialect = "achieve" | "crown";

export interface FormulaToken {
  path: string;
  label: string;
  kind?: "field" | "builtin" | "query";
}

export interface ExpressionEditorProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  tokens: FormulaToken[];
  helpText?: string;
  /** Which expression language the editor reads and writes. Defaults to AchieveForms syntax. */
  dialect?: ExpressionDialect;
  /** Resolve tokens against live form state and show the current result. */
  evaluateToken?: (path: string) => unknown;
  /** Present the visual builder in a modal dialog (default) or inline inside a hosting dialog/panel. */
  builderMode?: "dialog" | "inline";
  /** Hide the built-in Visual builder button/dialog when a host dialog provides its own mode switch. Default true. */
  showVisualBuilder?: boolean;
}

export interface Trigger {
  kind: "token" | "word";
  start: number;
  end: number;
  query: string;
  operandContext: boolean;
}

export interface Suggestion {
  id: string;
  label: string;
  insert: string;
  detail: string;
  kind: "token" | "function" | "operator" | "literal";
}

export interface FormulaFunction {
  name: string;
  signature: string;
  description: string;
}

export interface FormulaOperator {
  symbol: string;
  meaning: string;
  kind: "logic" | "comparison" | "math";
}

export interface BuilderOperatorOption {
  value: string;
  label: string;
  syntax: string;
}

export type BuilderOperand =
  | { kind: "identifier"; path: string }
  | { kind: "value"; value: string }
  | { kind: "function"; name: string; args: BuilderOperand[] }
  | { kind: "operation"; operator: "+" | "-" | "*" | "/" | "%"; left: BuilderOperand; right: BuilderOperand }
  | { kind: "condition"; expression: BuilderNode }
  | { kind: "negated"; operand: BuilderOperand }
  | { kind: "boolean"; value: "true" | "false" };

export interface BuilderCondition {
  id: number;
  kind: "condition";
  left: BuilderOperand;
  operator: string;
  right: BuilderOperand | null;
}

export interface BuilderGroup {
  id: number;
  kind: "group";
  mode: "all" | "any" | "not";
  children: BuilderNode[];
}

export type BuilderNode = BuilderCondition | BuilderGroup;

export interface ParsedBuilder {
  root: BuilderGroup;
  supported: boolean;
}
