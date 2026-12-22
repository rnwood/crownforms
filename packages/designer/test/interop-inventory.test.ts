import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FORMULA_FUNCTIONS,
  FORMULA_OPERATORS,
  FUNCTION_ARITY,
} from "../src/expression-editor/achieve";
import {
  CROWN_FUNCTIONS,
  CROWN_FUNCTION_ARITY,
} from "../src/expression-editor/crown";
import { CROWN_BUILTIN_FUNCTIONS } from "../../core/src/form/expression/formula/functions";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const DOCS_PATH = path.resolve(TEST_DIR, "../../../docs/sources/service-designer.md");
const DOCS = fs.readFileSync(DOCS_PATH, "utf8");

/** Extract a markdown section from a `### ` heading up to the next `### ` heading. */
function section(heading: string): string {
  const start = DOCS.indexOf(heading);
  expect(start, `docs section ${heading}`).toBeGreaterThanOrEqual(0);
  const next = DOCS.indexOf("\n### ", start + heading.length);
  return DOCS.slice(start, next < 0 ? DOCS.length : next);
}

/** Markdown table rows in the section, returning the first cell of each data row. */
function firstColumnCells(sectionText: string): string[] {
  const lines = sectionText.split(/\r?\n/);
  const cells: string[] = [];
  let inTable = false;
  for (const line of lines) {
    if (!line.trim().startsWith("|")) {
      inTable = false;
      continue;
    }
    const trimmed = line.trim();
    if (/^\|\s*-+/.test(trimmed)) {
      inTable = true;
      continue;
    }
    if (!inTable) continue;
    // Split on unescaped pipes only: markdown table cells escape `\|` (for example
    // the `||` operator) rather than ending the cell.
    const parts = trimmed.split(/(?<!\\)\|/);
    cells.push((parts[1] ?? "").trim());
  }
  return cells;
}

function backtickTokens(text: string): string[] {
  return [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]!.replace(/\\\|/g, "|"));
}

const DOCUMENTED_CASE_ALIASES = ["tolowercase", "touppercase"];

const LIST_EXTENSION_FUNCTIONS = [
  "filterBy",
  "where",
  "mapBy",
  "pluck",
  "sumWhere",
  "countWhere",
  "avgWhere",
  "minWhere",
  "maxWhere",
  "sortBy",
  "sort",
  "distinctBy",
  "unique",
  "distinct",
  "firstWhere",
  "someBy",
  "everyBy",
  "noneBy",
  "groupBy",
  "slice",
  "first",
  "last",
  "reverse",
  "flatten",
  "compact",
  "removeEmpty",
  "join",
  "append",
  "prepend",
  "merge",
  "range",
  "indexOfValue",
  "lastIndexOfValue",
];

const DOCUMENTED_OPERATOR_ALIASES: Record<string, string> = {
  "&&": "and",
  "||": "or",
  "!": "not",
  "==": "is",
  "===": "is",
  "!=": "isnt",
  "!==": "isnt",
  "<>": "isnt",
};

/**
 * Lower-case aliases kept in `CROWN_BUILTIN_FUNCTIONS` for existing converted
 * formulas. They intentionally do not have separate completion entries; the
 * canonical camelCase names do.
 */
const SKIPPED_CROWN_BUILTIN_ALIASES = new Set([
  "dateformat",
  "timeformat",
  "adddays",
  "addweeks",
  "addworkdays",
  "addworkweeks",
  "addmonths",
  "addyears",
  "addhours",
  "addminutes",
  "addseconds",
  "addmilliseconds",
]);

describe("documented AchieveForms inventory", () => {
  const functionCells = firstColumnCells(section("### Functions"));
  const documentedFunctionNames = new Set<string>(DOCUMENTED_CASE_ALIASES);
  for (const cell of functionCells) {
    for (const token of backtickTokens(cell)) {
      const match = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(token);
      if (match) documentedFunctionNames.add(match[1]!);
    }
  }

  it("keeps the documented 67 AchieveForms functions in sync with completion and arity", () => {
    expect(section("### Functions")).toContain("case aliases");
    expect(documentedFunctionNames.size).toBe(67);
    const codeNames = FORMULA_FUNCTIONS.map((fn) => fn.name);
    expect(codeNames).toHaveLength(67);
    expect(new Set(codeNames)).toEqual(documentedFunctionNames);
    for (const name of documentedFunctionNames) {
      expect(FUNCTION_ARITY[name], `missing arity for ${name}`).toBeDefined();
      expect(FUNCTION_ARITY[name]!.min).toBeLessThanOrEqual(FUNCTION_ARITY[name]!.max);
    }
  });

  it("keeps every documented operator in sync with FORMULA_OPERATORS", () => {
    const operatorSection = section("### Expression operators");
    const documentedRaw = new Set<string>();
    const documentedResolved = new Set<string>();
    for (const cell of firstColumnCells(operatorSection)) {
      // Date-unit postfix examples and the ternary note are syntax notes, not operator symbols.
      if (cell.includes("Date-unit postfix") || cell.startsWith("Ternary")) continue;
      for (const token of backtickTokens(cell)) {
        if (!/^[!<>=+\-*/%A-Za-z][!<>=+\-*/%A-Za-z ]*$/.test(token)) continue;
        documentedRaw.add(token);
        documentedResolved.add(DOCUMENTED_OPERATOR_ALIASES[token] ?? token);
      }
    }
    const codeSymbols = new Set(FORMULA_OPERATORS.map((operator) => operator.symbol));
    for (const symbol of documentedResolved) {
      expect(codeSymbols.has(symbol), `missing operator ${symbol}`).toBe(true);
    }
    for (const symbol of codeSymbols) {
      expect(
        documentedRaw.has(symbol) || documentedResolved.has(symbol),
        `operator ${symbol} missing from docs/sources/service-designer.md`,
      ).toBe(true);
      expect(operatorSection).toContain(`\`${symbol}\``);
    }
    for (const required of ["is not", "notin", "instring", "inarray", "gt", "gte", "lt", "lte", "mod", "hasvaluelist", "hasnovaluelist", "match", "notmatch"]) {
      expect(codeSymbols.has(required), `missing operator ${required}`).toBe(true);
    }
  });

  it("does not add CrownForms list extensions to the AchieveForms 67-function inventory", () => {
    const achieveNames = new Set(FORMULA_FUNCTIONS.map((fn) => fn.name));
    const extensionSection = section("### CrownForms list extensions (both dialects)");
    expect(extensionSection).toContain("CrownForms extensions");
    expect(extensionSection).toContain("not part of the 67 documented Service Designer functions");
    for (const name of LIST_EXTENSION_FUNCTIONS) {
      expect(achieveNames.has(name), `${name} should not be in the AchieveForms 67 inventory`).toBe(false);
      expect(FUNCTION_ARITY[name], `${name} should not be in AchieveForms completion arity`).toBeUndefined();
      expect(documentedFunctionNames.has(name), `${name} should not be in the AchieveForms function table`).toBe(false);
      expect(extensionSection).toContain(name);
    }
  });
});

describe("Crown Expression completion inventory", () => {
  it("covers every canonical Crown builtin with a completion entry and arity", () => {
    const completionNames = new Set(CROWN_FUNCTIONS.map((fn) => fn.name));
    for (const fn of CROWN_FUNCTIONS) {
      expect(CROWN_FUNCTION_ARITY[fn.name], `missing Crown arity for ${fn.name}`).toBeDefined();
      expect(CROWN_FUNCTION_ARITY[fn.name]!.min).toBeLessThanOrEqual(CROWN_FUNCTION_ARITY[fn.name]!.max);
    }
    for (const name of CROWN_BUILTIN_FUNCTIONS) {
      if (SKIPPED_CROWN_BUILTIN_ALIASES.has(name)) {
        expect(completionNames.has(name), `alias ${name} should not need a separate completion entry`).toBe(false);
        continue;
      }
      expect(completionNames.has(name), `missing Crown completion for ${name}`).toBe(true);
      expect(CROWN_FUNCTION_ARITY[name], `missing Crown arity for ${name}`).toBeDefined();
    }
    const missing = [...CROWN_BUILTIN_FUNCTIONS]
      .filter((name) => !completionNames.has(name) || !CROWN_FUNCTION_ARITY[name])
      .sort();
    expect(missing).toEqual([...SKIPPED_CROWN_BUILTIN_ALIASES].sort());
  });

  it("offers every list extension function in Crown completion with arity", () => {
    const completionNames = new Set(CROWN_FUNCTIONS.map((fn) => fn.name));
    for (const name of LIST_EXTENSION_FUNCTIONS) {
      expect(completionNames.has(name), `missing Crown list completion ${name}`).toBe(true);
      expect(CROWN_FUNCTION_ARITY[name], `missing Crown list arity ${name}`).toBeDefined();
    }
  });
});
