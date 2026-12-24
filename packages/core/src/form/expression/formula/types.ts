/**
 * Crown Expression — the converted CrownForms formula language.
 *
 * Design goals (deliberately independent of any vendor dialect):
 * - familiar infix syntax with conventional precedence (or < and < not < comparison < + < * < unary);
 * - typed, predictable equality (`==` does not coerce "1" to 1); explicit `text()`, `number()` casts;
 * - case-insensitive boolean keyword aliases (`and`/`&&`, `or`/`||`, `not`/`!`);
 * - field references are plain dotted identifiers (`contact`, `landlord.postcode`);
 * - built-in functions for text, numbers, dates, collections and conditionals;
 * - host functions/tokens can be injected without changing the grammar.
 *
 * Vendor formulas are translated to/from this language by adapters.
 */

export type CrownFormulaNode =
  | { type: "literal"; value: string | number | boolean | null }
  | { type: "identifier"; path: string[] }
  | { type: "list"; items: CrownFormulaNode[] }
  | { type: "unary"; operator: "not" | "-" | "+"; argument: CrownFormulaNode }
  | {
      type: "binary";
      operator: "==" | "!=" | "<" | "<=" | ">" | ">=" | "+" | "-" | "*" | "/" | "%" | "in" | "not in" | "contains" | "matches";
      left: CrownFormulaNode;
      right: CrownFormulaNode;
    }
  | { type: "logical"; operator: "and" | "or"; left: CrownFormulaNode; right: CrownFormulaNode }
  | { type: "conditional"; test: CrownFormulaNode; consequent: CrownFormulaNode; alternate: CrownFormulaNode }
  | { type: "call"; callee: string; arguments: CrownFormulaNode[] };

export class CrownFormulaError extends Error {
  readonly position: number;
  constructor(message: string, position = 0) {
    super(message);
    this.name = "CrownFormulaError";
    this.position = position;
  }
}

export interface CompiledCrownFormula {
  source: string;
  ast: CrownFormulaNode | null;
  identifiers: string[];
  functions: string[];
  error?: CrownFormulaError;
}

export type CrownFormulaFunction = (args: unknown[], context: CrownFormulaContext, lazy: (node: CrownFormulaNode) => unknown) => unknown;

export interface CrownFormulaContext {
  resolve(path: string): unknown;
  functions?: Record<string, CrownFormulaFunction>;
  resolveToken?: (name: string) => unknown;
  resolveDisplay?: (path: string) => unknown;
  resolveLabel?: (path: string) => unknown;
  now?: Date;
  /** IANA time zone for zone-aware date helpers (default UTC). */
  timeZone?: string;
}
