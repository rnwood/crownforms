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
  /** Placeholder shown when the expression is empty. */
  placeholder?: string;
  /** Hide the built-in label row when a host wrapper provides its own label and fx toggle. */
  hideLabel?: boolean;
  /** Which expression language the editor reads and writes. Defaults to Service Designer syntax. */
  dialect?: ExpressionDialect;
  /** Resolve tokens against live form state and show the current result. */
  evaluateToken?: (path: string) => unknown;
  /** Present the visual builder in a modal dialog (default) or inline inside a hosting dialog/panel. */
  builderMode?: "dialog" | "inline";
  /** Hide the built-in Visual builder button/dialog when a host dialog provides its own mode switch. Default true. */
  showVisualBuilder?: boolean;
  /** Hide the caret-help and formula-help panels for compact embedded editors. */
  compact?: boolean;
}

export interface Trigger {
  kind: "token" | "word";
  start: number;
  end: number;
  query: string;
  operandContext: boolean;
  /** Name of the enclosing function call when the caret is inside its argument list. */
  callName?: string | null;
  /** Zero-based argument index of the enclosing call. */
  callArgument?: number | null;
  /** True when the completion list was opened from the keyboard rather than by typing. */
  manual?: boolean;
}

export interface Suggestion {
  id: string;
  label: string;
  insert: string;
  detail: string;
  kind: "token" | "function" | "operator" | "literal";
  /** Long form shown in the completion footer, e.g. a function signature. */
  signature?: string;
  description?: string;
  /** Caret offset, relative to the start of the inserted text. Defaults to the end. */
  insertCaretOffset?: number;
  /** Parameters of a function, shown in the completion footer and help. */
  parameters?: FormulaParameter[];
}

export interface FormulaFunction {
  name: string;
  signature: string;
  description: string;
}

export interface FormulaParameter {
  /** Display label, e.g. "text", "length" or "..." for a variadic tail. */
  label: string;
  optional: boolean;
  variadic: boolean;
  description?: string;
}

export interface SignatureInfo {
  name: string;
  signature: string;
  description: string;
  parameters: FormulaParameter[];
  /** Zero-based active parameter, or -1 when the caret is not inside an argument. */
  activeParameter: number;
  /** False when the function is not in the dialect's known function list. */
  known: boolean;
}

export interface CursorHelp {
  kind: "function" | "field" | "operator" | "keyword" | "literal" | "parameter";
  /** Short title, e.g. "substr" or "{contact}". */
  title: string;
  /** Secondary text such as a signature or a field label. */
  detail?: string;
  description?: string;
  /** Field path when kind is "field". */
  path?: string;
  /** Signature and active argument when kind is "function". */
  signature?: SignatureInfo;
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
  | { kind: "boolean"; value: "true" | "false" }
  | { kind: "list"; items: BuilderOperand[] };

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
