import { describe, expect, it } from "vitest";
import {
  compileExpression,
  evaluateCondition,
  evaluateExpression,
  interpolateString,
  parseExpression,
  toComparableString,
  type ExpressionContext,
} from "../src";

function context(values: Record<string, unknown> = {}, now = "2026-12-22T12:00:00Z"): ExpressionContext {
  return {
    now: new Date(now),
    resolveToken: (path) => values[path] ?? "",
  };
}

describe("AchieveForms expression language", () => {
  it("compiles tokens and reports their metadata", () => {
    const compiled = compileExpression("if({age} > 17 and {name} contains 'smith', {today}, count({items}))");
    expect(compiled.error).toBeUndefined();
    expect(compiled.tokens).toEqual(["age", "name", "today", "items"]);
    expect(compiled.functions).toEqual(["if", "count"]);
  });

  it.each([
    ["1 = 1", {}, true],
    ["1 = 2", {}, false],
    ["'yes' is 'yes'", {}, true],
    ["'1' is 1", {}, true],
    ["{a} isnt ''", { a: "" }, false],
    ["{a} isnt ''", { a: "x" }, true],
    ["{a} = '1'", { a: "1" }, true],
    ["{a} = '1.0'", { a: "1" }, false],
    ["{a} != 'x'", { a: "y" }, true],
    ["{a} icontains 'STREET'", { a: "High Street" }, true],
    ["{a} icontains 'STREET'", { a: "High Road" }, false],
    ["{a} contains 'Street'", { a: "High Street" }, true],
    ["{a} contains 'street'", { a: "High Street" }, false],
    ["{a} noticontains 'road'", { a: "High Street" }, true],
    ["{a} noticontains 'street'", { a: "High Street" }, false],
    ["{a} notcontains 'Road'", { a: "High Street" }, true],
    ["{missing} noticontains 'x'", {}, true],
    ["{missing} icontains 'x'", {}, false],
    ["{missing} is ''", {}, true],
    ["{email} matches '.+\\@.+\\..+'", { email: "a@b.co" }, true],
    ["{email} matches '.+\\@.+\\..+'", { email: "nope" }, false],
    ["{email} notmatches '^a'", { email: "b@c.co" }, true],
    ["{value} matches '/^abc/i'", { value: "ABC" }, true],
    ["startsWith({a}, 'Hello')", { a: "Hello world" }, true],
    ["startsWith('hello', 'he')", {}, true],
    ["startswith('hello', 'HE')", {}, false],
    ["{a} gt 9", { a: "10" }, true],
    ["{a} gt '9'", { a: "10" }, true],
    ["{a} >= 10", { a: 10 }, true],
    ["{a} lte '10'", { a: 10 }, true],
    ["{a} mod 2 = 0", { a: 4 }, true],
    ["not (1 = 2)", {}, true],
    ["!({a} icontains 'x')", { a: "yes" }, true],
    ["{a} in 'red,green,blue'", { a: "green" }, true],
    ["{a} notin 'red,green'", { a: "blue" }, true],
    ["({a} isnt '' and {b} > 0) or {c} is 'force'", { a: "", b: 0, c: "force" }, true],
    ["{a} hasnovaluelist", {}, true],
    ["{a} hasnovaluelist", { a: "address" }, false],
    ["{a} hasvaluelist", { a: ["one"] }, true],
    ["{address} isn't ''", { address: "1 Test Street" }, true],
    ["{address} isn't ''", { address: "" }, false],
    ["{a} > 3 and {a} < 7", { a: 5 }, true],
    ["{a} > 3 and {a} < 7", { a: 9 }, false],
    ["round(0.1 + 0.2, 2) = 0.3", {}, true],
    ["{total} >= 0.3", { total: 0.3 }, true],
    ["'a' + 'b' = 'ab'", {}, true],
    ["2 + 3 * 4 = 14", {}, true],
    ["(2 + 3) * 4 = 20", {}, true],
    ["10 / 4 = 2.5", {}, true],
    ["10 % 3 = 1", {}, true],
    ["-2 + 5 = 3", {}, true],
    ["if({a} is 'yes', 'true', 'false')", { a: "yes" }, "true"],
    ["if({a} is 'yes', 'true', 'false')", { a: "no" }, "false"],
    ["if({a} is 'x', 1, if({b} is 'y', 2, 3))", { a: "", b: "y" }, 2],
    ["count({items})", { items: ["a", "b"] }, 2],
    ["count({items})", {}, 0],
    ["length('hello')", {}, 5],
    ["trim('  hi  ')", {}, "hi"],
    ["upperstr('hello')", {}, "HELLO"],
    ["lowerstr('HELLO')", {}, "hello"],
    ["replaceAll('a-b-c', '-', ' ') ", {}, "a b c"],
    ["round(1.236, 2) + 0", {}, 1.24],
    ["dayName('2026-12-19')", {}, "Saturday"],
    ["dateFormat('2026-12-22', 'dd/MM/yyyy')", {}, "22/12/2026"],
    ["datediff('2026-12-20', '2026-12-22', 'days')", {}, 2],
    ["concat('a', 'b', 'c')", {}, "abc"],
    ["sum(1, 2, 3)", {}, 6],
    ["{a} > {b}", { a: "b", b: "a" }, true],
  ])("%s", (expression, values, expected) => {
    expect(evaluateExpression(parseExpression(expression), context(values))).toEqual(expected);
  });

  it("implements AchieveForms' non-standard and/or precedence", () => {
    // Both operators have precedence 30 and associate left-to-right.
    // Standard JavaScript precedence would evaluate this as true.
    expect(evaluateCondition("1 = 1 or 1 = 2 and 1 = 2", context())).toBe(false);
    expect(evaluateCondition("1 = 2 and 1 = 1 or 1 = 1", context())).toBe(true);
    expect(evaluateCondition("1 = 1 or (1 = 2 and 1 = 2)", context())).toBe(true);
  });

  it("short-circuits and/or and if", () => {
    let calls = 0;
    const ctx: ExpressionContext = {
      resolveToken: () => "",
      functions: {
        explode: () => {
          calls += 1;
          throw new Error("should not run");
        },
      },
    };
    expect(evaluateCondition("1 = 1 or explode()", ctx)).toBe(true);
    expect(evaluateCondition("1 = 2 and explode()", ctx)).toBe(false);
    expect(evaluateCondition("if(1 = 1, true, explode())", ctx)).toBe(true);
    expect(calls).toBe(0);
  });

  it("treats date tokens as comparable dates", () => {
    expect(evaluateCondition("{today} >= {start} and {today} <= {end}", context({ today: "2026-12-22", start: "2026-12-01", end: "2026-12-31" }))).toBe(true);
    expect(evaluateCondition("{today} >= '2026-12-22'", context({ today: "22/12/2026" }))).toBe(true);
  });

  it("supports arrays in contains/count and stringifies values for equality", () => {
    expect(evaluateCondition("{choices} contains 'b'", context({ choices: ["a", "b"] }))).toBe(true);
    expect(evaluateCondition("{choices} iContains 'B'", context({ choices: ["a", "b"] }))).toBe(true);
    expect(toComparableString(12)).toBe("12");
    expect(toComparableString(null)).toBe("");
    expect(toComparableString(["a", "b"])).toBe("a,b");
  });

  it("rejects ternary conditional expressions (not part of the AchieveForms dialect)", () => {
    const compiled = compileExpression("1 = 1 ? 'yes' : 'no'");
    expect(compiled.ast).toBeNull();
    expect(compiled.error?.message).toContain("Ternary");
  });

  it("returns syntax errors instead of throwing from compileExpression", () => {
    const compiled = compileExpression("if({a} is 'x'");
    expect(compiled.ast).toBeNull();
    expect(compiled.error).toBeInstanceOf(Error);
    expect(compileExpression("").error).toBeTruthy();
    expect(compileExpression("{unterminated").error).toBeTruthy();
  });

  it("falls back gracefully for invalid or empty conditions", () => {
    expect(evaluateCondition("", context(), true)).toBe(true);
    expect(evaluateCondition(null, context(), false)).toBe(false);
    expect(evaluateCondition("this is not an expression !!!", context(), true)).toBe(true);
  });

  it("interpolates plain strings and collapses arrays", () => {
    expect(interpolateString("Hello {name}, ref {ref}", (p) => (p === "name" ? "Sam" : p === "ref" ? "AB-12" : ""))).toBe(
      "Hello Sam, ref AB-12",
    );
    expect(interpolateString("{items}", () => ["a", "b"])).toBe("a, b");
  });
});
