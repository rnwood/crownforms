/**
 * AchieveForms expression language.
 *
 * AchieveForms conditions use a jsep-style expression syntax with curly-brace
 * tokens (`{field}`, `{subform/field}`, `{querystring:subject}`) and custom
 * operators (`is`, `isnt`, `icontains`, `noticontains`, `matches`, ...).
 *
 * Compatibility notes, verified against the shipped AchieveForms renderer:
 * - `and` / `or` share the same precedence (30) and associate left-to-right.
 * - `is` / `isnt` are string comparisons, identical to `===` / `!==` after
 *   string coercion of both sides.
 * - `=` / `==` are also string comparisons, not loose numeric comparisons.
 * - `contains` / `icontains` stringify the left operand and return false when
 *   the left operand is nullish.
 */

export type ExpressionNode =
  | { type: "literal"; value: string | number | boolean | null }
  | { type: "token"; path: string }
  | { type: "identifier"; name: string }
  | { type: "unary"; operator: string; argument: ExpressionNode }
  | { type: "binary"; operator: string; left: ExpressionNode; right: ExpressionNode }
  | { type: "logical"; operator: "&&" | "||"; left: ExpressionNode; right: ExpressionNode }
  | { type: "conditional"; test: ExpressionNode; consequent: ExpressionNode; alternate: ExpressionNode }
  | { type: "call"; callee: string; arguments: ExpressionNode[] };

export class ExpressionSyntaxError extends Error {
  readonly position: number;
  readonly source: string;

  constructor(message: string, source: string, position: number) {
    super(`${message} at position ${position} in "${source}"`);
    this.name = "ExpressionSyntaxError";
    this.position = position;
    this.source = source;
  }
}

export interface ExpressionContext {
  /** Resolve a token path to a runtime value. */
  resolveToken: (path: string) => unknown;
  /** Optional collection resolution for aggregate functions over repeatable subforms. */
  resolveTokenCollection?: (path: string) => unknown;
  /** Optional date used by date/time functions. */
  now?: Date;
  /** Additional custom functions, keyed by lower-case name. */
  functions?: Record<string, (args: unknown[], context: ExpressionContext) => unknown>;
}

export interface CompiledExpression {
  source: string;
  ast: ExpressionNode | null;
  tokens: string[];
  functions: string[];
  error?: ExpressionSyntaxError;
}

export type LexemeType =
  | "number"
  | "string"
  | "token"
  | "identifier"
  | "operator"
  | "punctuation"
  | "eof";

export interface Lexeme {
  type: LexemeType;
  value: string;
  position: number;
}
