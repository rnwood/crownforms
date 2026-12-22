import { describe, expect, it } from "vitest";
import {
  compileCrownFormula,
  evaluateCrownCondition,
  evaluateCrownFormula,
  formatCrownFormulaSource,
  parseCrownFormula,
  type CrownFormulaContext,
} from "../src/form/expression/formula";

function context(values: Record<string, unknown> = {}): CrownFormulaContext {
  return {
    resolve: (path) => values[path],
    now: new Date("2026-12-22T10:30:00Z"),
    resolveToken: (name) => values[name],
  };
}

describe("Crown Expression", () => {
  it("uses conventional and/or precedence and formats AST back to stable source", () => {
    const ast = parseCrownFormula("a or b and c");
    expect(ast.type).toBe("logical");
    if (ast.type === "logical") {
      expect(ast.operator).toBe("or");
      expect(ast.right.type).toBe("logical");
    }
    expect(formatCrownFormulaSource(ast)).toBe("a or b and c");

    const grouped = parseCrownFormula("(a or b) and c");
    expect(grouped.type).toBe("logical");
    if (grouped.type === "logical") expect(grouped.operator).toBe("and");
    expect(formatCrownFormulaSource(grouped)).toBe("(a or b) and c");

    const expressions = [
      "a and b or c",
      "not (a and b or c)",
      "amount + 10 > 100 and total * 2 <= 500",
      "a ? b : c ? d : e",
      "status in ['open', 'pending'] and not (status not in ['closed'])",
      "price - (discount - fee) + total / (tax * rate)",
      "contains(name, 'smith', true) and matches(code, '^[A-Z]{2}[0-9]+$')",
      "if(empty(postcode), 'missing', upper(trim(postcode)))",
    ];
    for (const source of expressions) {
      const compiled = compileCrownFormula(source);
      expect(compiled.error, source).toBeUndefined();
      const once = formatCrownFormulaSource(compiled.ast!);
      const twice = formatCrownFormulaSource(parseCrownFormula(once));
      expect(twice, source).toBe(once);
    }
  });

  it("has predictable, typed semantics for equality, numbers, strings and lists", () => {
    expect(evaluateCrownFormula("1 == '1'", context())).toBe(false);
    expect(evaluateCrownFormula("1 == 1", context())).toBe(true);
    expect(evaluateCrownFormula("text(1) == '1'", context())).toBe(true);
    expect(evaluateCrownFormula("null == ''", context())).toBe(false);
    expect(evaluateCrownFormula("empty(null)", context())).toBe(true);
    expect(evaluateCrownFormula("empty('')", context())).toBe(true);
    expect(evaluateCrownFormula("notEmpty('0')", context())).toBe(true);
    expect(evaluateCrownFormula("count('')", context())).toBe(0);
    expect(evaluateCrownFormula("count('abc')", context())).toBe(1);
    expect(evaluateCrownFormula("count([1, 2, 3])", context())).toBe(3);
    expect(evaluateCrownFormula("length('abc')", context())).toBe(3);
    expect(evaluateCrownFormula("length([1, 2]) + length('abc')", context())).toBe(5);
    expect(evaluateCrownFormula("'a' in ['a', 'b'] and 'c' not in ['a', 'b']", context())).toBe(true);
    expect(evaluateCrownFormula("2 in '1, 2, 3'", context())).toBe(false);
    expect(evaluateCrownFormula("'2' in '1, 2, 3'", context())).toBe(true);
    expect(evaluateCrownFormula("1 + 2 * 3", context())).toBe(7);
    expect(evaluateCrownFormula("(1 + 2) * 3", context())).toBe(9);
    expect(evaluateCrownFormula("add(1, '2')", context())).toBe(3);
    expect(evaluateCrownFormula("add('a', 1)", context())).toBe("a1");
  });

  it("handles text, containment, regex, casts and arithmetic functions", () => {
    const ctx = context({ name: "  Hello World  ", code: "AB123", amount: "12.345", items: [1, 2, 3.5] });
    expect(evaluateCrownFormula("trim(name)", ctx)).toBe("Hello World");
    expect(evaluateCrownFormula("lower(trim(name))", ctx)).toBe("hello world");
    expect(evaluateCrownFormula("upper('ab')", ctx)).toBe("AB");
    expect(evaluateCrownFormula("ucfirst('hello world')", ctx)).toBe("Hello world");
    expect(evaluateCrownFormula("substr('hello', 1, 3)", ctx)).toBe("ell");
    expect(evaluateCrownFormula("substring('hello', 1, 3)", ctx)).toBe("el");
    expect(evaluateCrownFormula("replaceAll('a-b-c', '-', '+')", ctx)).toBe("a+b+c");
    expect(evaluateCrownFormula("replace('a1b2', '[0-9]', '#')", ctx)).toBe("a#b#");
    expect(evaluateCrownFormula("concat('a', '-', 'b')", ctx)).toBe("a-b");
    expect(evaluateCrownFormula("join(['a', 'b'], ' / ')", ctx)).toBe("a / b");
    expect(evaluateCrownFormula("contains('Hello', 'ell')", ctx)).toBe(true);
    expect(evaluateCrownFormula("contains('Hello', 'ELL', true)", ctx)).toBe(true);
    expect(evaluateCrownFormula("startsWith('Hello', 'He')", ctx)).toBe(true);
    expect(evaluateCrownFormula("endsWith('Hello', 'lo')", ctx)).toBe(true);
    expect(evaluateCrownFormula("matches(code, '^[A-Z]{2}[0-9]+$')", ctx)).toBe(true);
    expect(evaluateCrownFormula("matches(code, '/^ab/i')", ctx)).toBe(true);
    expect(evaluateCrownFormula("number('12.5') + 1", ctx)).toBe(13.5);
    expect(evaluateCrownFormula("text(42)", ctx)).toBe("42");
    expect(evaluateCrownFormula("boolean('')", ctx)).toBe(false);
    expect(evaluateCrownFormula("boolean('yes')", ctx)).toBe(true);
    expect(evaluateCrownFormula("round(amount, 2)", ctx)).toBe(12.35);
    expect(evaluateCrownFormula("floor(12.349, 2)", ctx)).toBe(12.34);
    expect(evaluateCrownFormula("ceil(12.341, 2)", ctx)).toBe(12.35);
    expect(evaluateCrownFormula("abs(-3)", ctx)).toBe(3);
    expect(evaluateCrownFormula("sum(items)", ctx)).toBe(6.5);
    expect(evaluateCrownFormula("total(1, 2, 3)", ctx)).toBe(6);
    expect(evaluateCrownFormula("avg(2, 4, 6)", ctx)).toBe(4);
    expect(evaluateCrownFormula("min(5, 2, 9)", ctx)).toBe(2);
    expect(evaluateCrownFormula("max([5, 2, 9])", ctx)).toBe(9);
  });

  it("supports conditionals, lazy branches, dates and host tokens", () => {
    const ctx = context({ status: "open", amount: 150, code: "x" });
    expect(evaluateCrownFormula("status == 'open' ? 'yes' : 'no'", ctx)).toBe("yes");
    expect(evaluateCrownFormula("if(amount > 100, 'high', 'low')", ctx)).toBe("high");
    expect(evaluateCrownFormula("if(false, unknownFunction(), 'fallback')", ctx)).toBe("fallback");
    expect(evaluateCrownFormula("coalesce(null, '', 'third')", ctx)).toBe("third");
    expect(evaluateCrownFormula("today()", ctx)).toBe("2026-12-22");
    expect(evaluateCrownFormula("now()", ctx)).toBe("2026-12-22T10:30:00");
    expect(evaluateCrownFormula("formatDate(today(), 'dd/MM/yyyy')", ctx)).toBe("22/12/2026");
    expect(evaluateCrownFormula("dateFormat('22/12/2026', 'yyyy-MM-dd')", ctx)).toBe("2026-12-22");
    expect(evaluateCrownFormula("dateDiff('2026-12-01', '2026-12-22', 'days')", ctx)).toBe(21);
    expect(evaluateCrownFormula("dayName('2026-12-22')", ctx)).toBe("Tuesday");
    expect(evaluateCrownFormula("token('subject')", context({ subject: "Council tax" }))).toBe("Council tax");
    expect(evaluateCrownFormula("if(true, 1, 2) + 1", ctx)).toBe(2);
    expect(evaluateCrownCondition("not (status == 'closed')", ctx)).toBe(true);
    expect(evaluateCrownCondition("unknownFunction()", ctx, true)).toBe(true);
    expect(evaluateCrownFormula("false or true and false", ctx)).toBe(false);
  });

  it("reports syntax errors with positions", () => {
    const empty = compileCrownFormula("");
    expect(empty.error?.message).toContain("Empty formula");
    const bad = compileCrownFormula("a == ");
    expect(bad.error?.message).toMatch(/Unexpected end|Expected/);
    const unterminated = compileCrownFormula("'abc");
    expect(unterminated.error?.message).toContain("Unterminated");
    const unknownChar = compileCrownFormula("a @ b");
    expect(unknownChar.error?.message).toContain("Unexpected character");
  });
});
