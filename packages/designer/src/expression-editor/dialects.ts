import type { BuilderOperatorOption, ExpressionDialect, FormulaFunction, FormulaOperator } from "./types";
import {
  BOOLEAN_OPERATORS,
  BUILDER_OPERATORS,
  COMPARISON_WORDS,
  FORMULA_FUNCTIONS,
  FORMULA_OPERATORS,
  FUNCTION_ARITY,
  HELP_EXAMPLES,
  KEYWORDS,
  POSTFIX_OPERATORS,
  WORDS_BEFORE_OPERAND,
} from "./achieve";
import {
  CROWN_BUILDER_OPERATORS,
  CROWN_COMPARISON_WORDS,
  CROWN_EXAMPLES,
  CROWN_FUNCTION_ARITY,
  CROWN_FUNCTIONS,
  CROWN_KEYWORDS,
  CROWN_OPERATORS,
  CROWN_WORDS_BEFORE_OPERAND,
} from "./crown";

export { BOOLEAN_OPERATORS, POSTFIX_OPERATORS };

export function functionsFor(dialect: ExpressionDialect): FormulaFunction[] {
  return dialect === "crown" ? CROWN_FUNCTIONS : FORMULA_FUNCTIONS;
}

export function operatorsFor(dialect: ExpressionDialect): FormulaOperator[] {
  return dialect === "crown" ? CROWN_OPERATORS : FORMULA_OPERATORS;
}

export function builderOperatorsFor(dialect: ExpressionDialect): BuilderOperatorOption[] {
  return dialect === "crown" ? CROWN_BUILDER_OPERATORS : BUILDER_OPERATORS;
}

export function arityFor(name: string, dialect: ExpressionDialect): { min: number; max: number } {
  const table = dialect === "crown" ? CROWN_FUNCTION_ARITY : FUNCTION_ARITY;
  return table[name] ?? { min: 1, max: 4 };
}

export function tokenSyntax(path: string, dialect: ExpressionDialect): string {
  return dialect === "crown" ? path : `{${path}}`;
}

export function keywordsFor(dialect: ExpressionDialect): Set<string> {
  return dialect === "crown" ? CROWN_KEYWORDS : KEYWORDS;
}

export function comparisonWordsFor(dialect: ExpressionDialect): Set<string> {
  return dialect === "crown" ? CROWN_COMPARISON_WORDS : COMPARISON_WORDS;
}

export function wordsBeforeOperandFor(dialect: ExpressionDialect): Set<string> {
  return dialect === "crown" ? CROWN_WORDS_BEFORE_OPERAND : WORDS_BEFORE_OPERAND;
}

export function examplesFor(dialect: ExpressionDialect): string[] {
  return dialect === "crown" ? CROWN_EXAMPLES : HELP_EXAMPLES;
}
