import { describe, expect, it } from "vitest";
import {
  AchieveFormEngine,
  compileExpression,
  evaluateCondition,
  evaluateExpression,
  parseExpression,
  type AchieveField,
  type AchieveSection,
  type ExpressionContext,
  type FormTree,
} from "../src";

function context(values: Record<string, unknown> = {}, now = "2026-12-22T12:00:00Z"): ExpressionContext {
  return {
    now: new Date(now),
    resolveToken: (path) => values[path] ?? "",
  };
}

function field(type: string, dataName: string, props: Record<string, unknown> = {}): AchieveField {
  return { type, props: { dataName, label: dataName, ...props } } as AchieveField;
}

function section(name: string, fields: AchieveField[], props: Record<string, unknown> = {}): AchieveSection {
  return { name, props: props as AchieveSection["props"], fields };
}

function tree(sections: AchieveSection[]): FormTree {
  return {
    root: {
      formName: "Test",
      props: { id: "AF-Form-test" } as FormTree["root"]["props"],
      sections,
    },
    subforms: {},
  };
}

describe("AchieveForms expression dialect", () => {
  it("parses `is not` as a negated equality operator", () => {
    expect(evaluateCondition("{a} is not ''", context({ a: "" }))).toBe(false);
    expect(evaluateCondition("{a} is not ''", context({ a: "x" }))).toBe(true);
    expect(evaluateCondition("{a} is not 'x'", context({ a: "x" }))).toBe(false);
    expect(evaluateCondition("{a} is not 'x'", context({ a: "y" }))).toBe(true);
    expect(evaluateExpression("{a} is not 'x'", context({ a: "y" }))).toBe(true);
  });

  it("supports unit-first datediff and timediff signatures", () => {
    expect(evaluateExpression("datediff(d, {today}, {start})", context({ today: "2026-12-22", start: "2026-12-20" }))).toBe(2);
    expect(evaluateExpression("datediff(fy, {today}, {dob})", context({ today: "2026-12-22", dob: "2000-12-22" }))).toBe(26);
    expect(evaluateExpression("datediff(fm, {later}, {earlier})", context({ later: "2026-03-10", earlier: "2026-01-15" }))).toBe(1);
    expect(evaluateExpression("datediff(w, {later}, {earlier})", context({ later: "2026-12-22", earlier: "2026-12-01" }))).toBe(3);
    expect(evaluateExpression("datediff(m, {later}, {earlier})", context({ later: "2026-03-10", earlier: "2026-01-15" }))).toBe(2);
    expect(evaluateExpression("datediff(ms, '2026-12-22T00:00:01', '2026-12-22T00:00:00')", context())).toBe(1000);
    expect(evaluateExpression("timediff(h, {later}, {earlier})", context({ later: "2026-12-22T12:00:00", earlier: "2026-12-22T10:00:00" }))).toBe(2);
    expect(evaluateExpression("timediff(fm, {later}, {earlier})", context({ later: "2026-12-22T10:30:00", earlier: "2026-12-22T10:00:00" }))).toBe(30);
    // Legacy Crown argument order remains supported.
    expect(evaluateExpression("datediff('2026-12-20', '2026-12-22', 'days')", context())).toBe(2);
  });

  it("supports lazy 1-, 2- and 3-argument not() calls", () => {
    expect(evaluateExpression("not(1 = 2)", context())).toBe(true);
    expect(evaluateExpression("not(1 = 1)", context())).toBe(false);
    expect(evaluateExpression("not(1 = 1, 'whenFalse', 'whenTrue')", context())).toBe("whenTrue");
    expect(evaluateExpression("not(1 = 2, 'whenFalse', 'whenTrue')", context())).toBe("whenFalse");
    expect(evaluateExpression("not(1 = 1, 'whenFalse')", context())).toBe("");
    expect(evaluateExpression("not(1 = 2, 'whenFalse')", context())).toBe("whenFalse");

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
    expect(evaluateExpression("not(1 = 1, explode(), 'ok')", ctx)).toBe("ok");
    expect(evaluateExpression("not(1 = 2, 'ok', explode())", ctx)).toBe("ok");
    expect(calls).toBe(0);
  });

  it("parses date-unit postfix expressions", () => {
    expect(evaluateExpression("{date} + 7 days", context({ date: "2026-12-22" }))).toBe("2026-12-29");
    expect(evaluateExpression("{date} - 3 workdays", context({ date: "2026-12-22" }))).toBe("2026-12-17");
    expect(evaluateExpression("{date} + 1 month", context({ date: "2026-01-15" }))).toBe("2026-02-15");
    expect(evaluateExpression("{date} + 2 weeks", context({ date: "2026-12-22" }))).toBe("2027-01-05");
    expect(evaluateExpression("{date} + 2 h", context({ date: "2026-12-22T10:00:00" }))).toBe("2026-12-22T12:00:00");
    expect(evaluateExpression("{date} - 1 y", context({ date: "2026-12-22" }))).toBe("2025-12-22");
    expect(evaluateCondition("{date} + 7 days > {today}", context({ date: "2026-12-20", today: "2026-12-26" }))).toBe(true);
    expect(compileExpression("{date} + 1 month").error).toBeUndefined();
  });

  it("supports formatDate/timeFormat tokens and the format() built-in", () => {
    expect(evaluateExpression("format('Hello {0} {1}', 'Ada', 'Lovelace')", context())).toBe("Hello Ada Lovelace");
    expect(evaluateExpression("format('2026-12-22', 'dd/MM/yyyy', 'date')", context())).toBe("22/12/2026");
    expect(evaluateExpression("dateFormat('2026-12-22', 'dd/MM/yyyy')", context())).toBe("22/12/2026");
    expect(evaluateExpression("timeFormat('2026-12-22T14:05:09', 'hh:mm:ss tt')", context())).toBe("02:05:09 PM");
    expect(evaluateExpression("dateFormat('2026-12-22T14:05:09.123', 'HH:mm:ss.SSS')", context())).toBe("14:05:09.123");
    expect(evaluateExpression("dateFormat('2026-12-22T14:05:09', 'h t')", context())).toBe("2 P");
    expect(evaluateExpression("dayName({today})", context({ today: "2026-12-19" }))).toBe("Saturday");
  });

  it("implements converter-supported expression built-ins", () => {
    expect(evaluateExpression("n(1.2)", context())).toBe("1.20");
    expect(evaluateExpression("decimal(12.3, 2)", context())).toBe("12.30");
    expect(evaluateExpression("pad('0', 4)", context())).toBe("0000");
    expect(evaluateExpression("pad('', 3)", context())).toBe("***");
    expect(evaluateExpression("roundUsingExponent(1.005, 2)", context())).toBe(1.01);
    expect(evaluateExpression("getDay('2026-12-22')", context())).toBe(22);
    expect(evaluateExpression("getWeek('2026-12-22')", context())).toBe(4);
    expect(evaluateExpression("getMonth('2026-12-22')", context())).toBe(12);
    expect(evaluateExpression("getYear('2026-12-22')", context())).toBe(2026);
    expect(evaluateExpression("dayofweek('2026-12-22')", context())).toBe(3);
    expect(evaluateExpression("dayofyear('2026-12-22')", context())).toBe(356);
    expect(evaluateExpression("weekofyear('2026-12-22')", context())).toBe(52);
    expect(evaluateExpression("dow('2026-12-22')", context())).toBe(2);
    expect(evaluateExpression("monthName('2026-12-22')", context())).toBe("December");
    expect(evaluateExpression("isLeapYear('2024-01-01')", context())).toBe(1);
    expect(evaluateExpression("isLeapYear('2023-01-01')", context())).toBe(0);
    expect(evaluateExpression("fromCamelCase('helloWorld')", context())).toBe("hello World");
    expect(evaluateExpression("fromCamelCase('helloWorld', true)", context())).toBe("Hello World");
    expect(evaluateExpression("toCamelCase('hello world')", context())).toBe("helloWorld");
    expect(evaluateExpression("toUnderScore('Hello world')", context())).toBe("hello_world");
    expect(evaluateExpression("fromUnderScore('hello_world', true)", context())).toBe("Hello world");
    expect(evaluateExpression("ucfirst('hello')", context())).toBe("Hello");
    expect(evaluateExpression("substr('hello', 1, 3)", context())).toBe("ell");
    expect(evaluateExpression("substring('hello', 1, 3)", context())).toBe("el");
    expect(evaluateExpression("replace('a1b2', '[0-9]', '#')", context())).toBe("a#b#");
    expect(evaluateExpression("replaceAll('a-b-c', '-', ' ') ", context())).toBe("a b c");
    expect(evaluateExpression("instr('Hello', 'ELL')", context())).toBe(true);
    expect(evaluateExpression("inString('Hello', 'ell')", context())).toBe(true);
    expect(evaluateExpression("inArray(array('a', 'b'), 'b')", context())).toBe(true);
    expect(evaluateExpression("inArray(array('a', 'b'), 'c')", context())).toBe(false);
    expect(evaluateExpression("inArray({items}, 'b')", context({ items: ["a", "b"] }))).toBe(true);
    expect(evaluateExpression("entry(array('a', 'b', 'c'), 2)", context())).toBe("b");
    expect(evaluateExpression("entry(array('a', 'b'), 5)", context())).toBe("");
    expect(evaluateExpression("split('a, b ,c')", context())).toEqual(["a", "b", "c"]);
    expect(evaluateExpression("array(1, 'a', true)", context())).toEqual([1, "a", true]);
  });

  it("supports instr/instring/inarray binary operator forms", () => {
    expect(evaluateCondition("{name} instr 'smith'", context({ name: "John Smith" }))).toBe(true);
    expect(evaluateCondition("{name} instr 'jones'", context({ name: "John Smith" }))).toBe(false);
    expect(evaluateCondition("{needle} instring {haystack}", context({ needle: "WORLD", haystack: "Hello world" }))).toBe(true);
    expect(evaluateCondition("{item} inarray {items}", context({ item: "b", items: ["a", "b"] }))).toBe(true);
    expect(evaluateCondition("{item} inarray {items}", context({ item: "z", items: ["a", "b"] }))).toBe(false);
  });

  it("rejects ternary syntax in the AchieveForms dialect", () => {
    expect(() => parseExpression("1 = 1 ? 'yes' : 'no'")).toThrow(/Ternary/);
    const compiled = compileExpression("1 = 1 ? 'yes' : 'no'");
    expect(compiled.ast).toBeNull();
    expect(compiled.error?.message).toContain("Ternary");
  });
});

describe("AchieveForms expression diagnostics", () => {
  it("emits expression-error diagnostics for invalid conditions and still falls back safely", () => {
    const engine = new AchieveFormEngine(
      tree([
        section(
          "One",
          [
            field("text", "visible", { displayCondition: "if({a} is 'x'" }),
            field("text", "required", { mandatoryCondition: "({a} is" }),
            field("text", "readonly", { readonlyCondition: "({a} and" }),
            field("text", "unknownFn", {
              validationCondition: "bogus({a})",
              defaultValue: "x",
              defaultType: "specific",
            }),
          ],
          { validation: "{a} is" },
        ),
        section("Two", [field("text", "inside", {})], { displayCondition: "if({a} is" }),
      ]),
      { now: "2026-12-22T12:00:00Z", validateOnInit: true },
    );
    const diagnostics = engine.getSnapshot().diagnostics.filter((d) => d.code === "expression-error");
    expect(diagnostics.some((d) => d.fieldKey === "visible")).toBe(true);
    expect(diagnostics.some((d) => d.fieldKey === "required")).toBe(true);
    expect(diagnostics.some((d) => d.fieldKey === "readonly")).toBe(true);
    expect(diagnostics.some((d) => d.fieldKey === "unknownFn" && d.message.includes("Unknown function"))).toBe(true);
    expect(diagnostics.some((d) => d.fieldKey === "s1-one")).toBe(true);
    expect(diagnostics.some((d) => d.fieldKey === "s2-two")).toBe(true);
    // Parse failures use safe fallbacks instead of throwing.
    expect(engine.getSnapshot().sections[0]?.fields.find((f) => f.key === "visible")?.visible).toBe(true);
    expect(engine.getSnapshot().sections[1]?.visible).toBe(true);
  });
});
