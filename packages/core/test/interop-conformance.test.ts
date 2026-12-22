import { describe, expect, it } from "vitest";
import {
  evaluateCrownFormula,
  evaluateExpression,
  translateAchieveExpression,
  type CrownFormulaContext,
  type ExpressionContext,
} from "../src";

const NOW_ISO = "2026-12-22T12:00:00Z";
const NOW_TODAY = "2026-12-22";
const NOW_DATETIME = "2026-12-22T12:00:00";

function baseValues(values: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    today: NOW_TODAY,
    current_date: NOW_TODAY,
    now: NOW_DATETIME,
    current_datetime: NOW_DATETIME,
    current_time: "12:00:00",
    current_day: "Tuesday",
    ...values,
  };
}

function resolveRawToken(values: Record<string, unknown>, path: string): unknown {
  if (Object.prototype.hasOwnProperty.call(values, path)) return values[path];
  if (path.startsWith("querystring:")) return values[path.slice("querystring:".length)] ?? "";
  const colon = path.lastIndexOf(":");
  if (colon > 0) {
    const base = path.slice(0, colon);
    const suffix = path.slice(colon + 1);
    if (suffix === "value" || suffix === "select" || suffix === "text") return values[base] ?? "";
  }
  return "";
}

function achieveContext(
  values: Record<string, unknown> = {},
  functions?: ExpressionContext["functions"],
): ExpressionContext {
  const resolved = baseValues(values);
  return {
    now: new Date(NOW_ISO),
    resolveToken: (path) => resolveRawToken(resolved, path),
    resolveTokenCollection: (path) => (Array.isArray(resolved[path]) ? resolved[path] : undefined),
    functions,
  };
}

function crownContext(
  values: Record<string, unknown> = {},
  functions?: CrownFormulaContext["functions"],
): CrownFormulaContext {
  const resolved = baseValues(values);
  return {
    now: new Date(NOW_ISO),
    resolve: (path) => resolved[path],
    resolveToken: (name) => resolveRawToken(resolved, name),
    resolveDisplay: (path) => resolved[`${path}:display`] ?? resolved[path] ?? path,
    resolveLabel: (path) => resolved[`${path}:label`] ?? resolved[path] ?? path,
    functions,
  };
}

function translate(source: string): string {
  const translated = translateAchieveExpression(source);
  expect(translated.issues, source).toEqual([]);
  expect(translated.expression, source).toBeDefined();
  return translated.expression!;
}

function evaluateBoth(
  source: string,
  values: Record<string, unknown> = {},
): { achieve: unknown; crown: unknown; translated: string } {
  const achieve = evaluateExpression(source, achieveContext(values));
  const translated = translate(source);
  const crown = evaluateCrownFormula(translated, crownContext(values));
  return { achieve, crown, translated };
}

function expectBoth(
  source: string,
  expected: unknown,
  values: Record<string, unknown> = {},
): void {
  const { achieve, crown } = evaluateBoth(source, values);
  expect(achieve, `Achieve > ${source}`).toEqual(expected);
  expect(crown, `Crown > ${source}`).toEqual(expected);
}

const ROWS = [
  { id: 1, name: "Alice", status: "open", amount: 10, meta: { code: "A1" }, due: "2026-01-10" },
  { id: 2, name: "bob", status: "closed", amount: 25, meta: { code: "B2" }, due: "2025-12-31" },
  { id: 3, name: "Carol", status: "open", amount: 5, meta: { code: "A2" }, due: "2026-02-01" },
  { id: 4, name: "dave", status: "", amount: 20, meta: {}, due: "2026-01-05" },
];

describe("cross-dialect operators", () => {
  it.each<[string, Record<string, unknown>, unknown]>([
    ["1 + 2 * 3", {}, 7],
    ["(1 + 2) * 3", {}, 9],
    ["-2 + 5", {}, 3],
    ["'10' - 3", {}, 7],
    ["10 / 4", {}, 2.5],
    ["10 % 3", {}, 1],
    ["10 mod 3", {}, 1],
    ["{a} / {b}", { a: 10, b: "0" }, 0],
    ["{a} % {b}", { a: 10, b: "0" }, 0],
    ["{a} mod {b}", { a: 10, b: "0" }, 0],
    ["{a} / {b}", { a: 10, b: "2" }, 5],
    ["1 = 1", {}, true],
    ["1 == 1", {}, true],
    ["1 === 1", {}, true],
    ["'1' is 1", {}, true],
    ["'1' == 1", {}, true],
    ["'1' === 1", {}, true],
    ["'1' != 1", {}, false],
    ["'1' <> 1", {}, false],
    ["'1' isnt 2", {}, true],
    ["'1' !== 2", {}, true],
    ["'x' is not 'y'", {}, true],
    ["'x' is not 'x'", {}, false],
    ["{a} > 5", { a: "6" }, true],
    ["{a} gt '9'", { a: "10" }, true],
    ["{a} >= 6", { a: 6 }, true],
    ["{a} gte '10'", { a: 10 }, true],
    ["{a} < 5", { a: 4 }, true],
    ["{a} lt '5'", { a: 4 }, true],
    ["{a} <= 4", { a: 4 }, true],
    ["{a} lte '4'", { a: 4 }, true],
    ["{a} contains 'Street'", { a: "High Street" }, true],
    ["{a} contains 'street'", { a: "High Street" }, false],
    ["{a} notcontains 'Road'", { a: "High Street" }, true],
    ["{a} icontains 'STREET'", { a: "High Street" }, true],
    ["{a} noticontains 'street'", { a: "High Street" }, false],
    ["{a} noticontains 'road'", { a: "High Street" }, true],
    ["'a@b.co' matches '.+\\\\@.+\\\\..+'", {}, true],
    ["'nope' matches '.+\\\\@.+\\\\..+'", {}, false],
    ["'b@c.co' notmatches '^a'", {}, true],
    ["'a@b.co' match '^a'", {}, true],
    ["'b@c.co' notmatch '^a'", {}, true],
    ["null matches 'x'", {}, false],
    ["null notmatches 'x'", {}, true],
    ["'green' in 'red,green,blue'", {}, true],
    ["'blue' notin 'red,green'", {}, true],
    ["{n} in '1,2'", { n: 1 }, true],
    ["{n} notin '1,2'", { n: 3 }, true],
    ["'WORLD' instring 'hello world'", {}, true],
    ["'b' inarray array('a', 'b')", {}, true],
    ["'c' inarray array('a', 'b')", {}, false],
    ["1 inarray array(1, 2)", {}, true],
    ["{a} hasvaluelist", { a: ["one"] }, true],
    ["{a} hasvaluelist", { a: "" }, false],
    ["{a} hasnovaluelist", { a: "" }, true],
    ["{a} hasnovaluelist", { a: " " }, true],
    ["{a} hasvaluelist", { a: "0" }, true],
    ["1 = 1 and 2 = 2", {}, true],
    ["1 = 2 or 2 = 2", {}, true],
    ["1 = 1 && 2 = 2", {}, true],
    ["1 = 2 || 2 = 2", {}, true],
    ["! (1 = 2)", {}, true],
    ["not (1 = 2)", {}, true],
    ["1 = 1 or 1 = 2 and 1 = 2", {}, false],
    ["({a} isnt '' and {b} > 0) or {c} is 'force'", { a: "", b: 0, c: "force" }, true],
  ])("evaluates %s identically", (source, values, expected) => {
    expectBoth(source, expected, values);
  });

  it("returns milliseconds for date subtraction in both engines (UTC datetime parsing)", () => {
    expectBoth("{end} - {start}", 2 * 86_400_000, { start: "2026-12-20", end: "2026-12-22" });
    // Space/local datetimes are interpreted as UTC in both engines, independent of host timezone.
    expectBoth("{end} - {start}", 2 * 3_600_000, {
      start: "2026-12-22 10:00:00",
      end: "2026-12-22 12:00:00",
    });
    expectBoth("{end} - {start}", 2 * 3_600_000, {
      start: "2026-12-22T10:00:00",
      end: "2026-12-22T12:00:00",
    });
  });

  it("documents AchieveForms' unary not precedence relative to comparisons", () => {
    // AchieveForms binds unary `not` tighter than comparisons:
    // `not {a} is 'false'` parses as `(not {a}) is 'false'`.
    const source = "not {a} is 'false'";
    const achieve = evaluateExpression(source, achieveContext({ a: "" }));
    expect(achieve).toBe(false); // (not '') is true -> 'true' is not 'false'
    const translated = translate(source);
    const crown = evaluateCrownFormula(translated, crownContext({ a: "" }));
    expect(crown).toBe(false);
    // Crown's own grammar binds `not` more loosely than comparisons.
    expect(evaluateCrownFormula("not a == 'false'", crownContext({ a: "" }))).toBe(true);
    // The call form is unambiguous and matches in both engines.
    expectBoth("not({a} is 'false')", true, { a: "" });
    expectBoth("not({a} is 'false')", false, { a: "false" });
  });

  it("documents array containment coercion differences", () => {
    const values = { list: ["abc"], exact: ["Other"] };
    // AchieveForms stringifies each item and substring-matches; Crown uses exact typed membership.
    expect(evaluateExpression("{list} contains 'b'", achieveContext(values))).toBe(true);
    expect(evaluateCrownFormula(translate("{list} contains 'b'"), crownContext(values))).toBe(false);
    expect(evaluateExpression("{list} icontains 'B'", achieveContext(values))).toBe(true);
    expect(evaluateCrownFormula(translate("{list} icontains 'B'"), crownContext(values))).toBe(false);
    expectBoth("{exact} contains 'Other'", true, values);
    expectBoth("{exact} icontains 'other'", true, values);
  });

  it("documents numeric and date parsing breadth differences", () => {
    // Crown's Number()-based parsing accepts 0x10; AchieveForms' numeric parser rejects it.
    expect(evaluateExpression("number('0x10')", achieveContext())).toBe(0);
    expect(evaluateCrownFormula(translate("number('0x10')"), crownContext())).toBe(16);
    expect(evaluateExpression("'0x10' > 5", achieveContext())).toBe(false);
    expect(evaluateCrownFormula(translate("'0x10' > 5"), crownContext())).toBe(true);
    expect(evaluateExpression("'0x10' + 1", achieveContext())).toBe("0x101");
    expect(evaluateCrownFormula(translate("'0x10' + 1"), crownContext())).toBe(17);

    // Both engines parse broad date strings in date/time functions, but AchieveForms'
    // relational/date-subtraction timestamp parser only accepts ISO/UK forms.
    expectBoth("dateFormat('Dec 22, 2026', 'yyyy-MM-dd')", "2026-12-22");
    expect(evaluateExpression("'2026/12/22' - '2026/12/21'", achieveContext())).toBe(0);
    expect(
      evaluateCrownFormula(translate("'2026/12/22' - '2026/12/21'"), crownContext()),
    ).toBe(86_400_000);
  });

  it("handles pad, dateFormat/timeFormat defaults and date format tokens consistently", () => {
    expectBoth("pad('0', 4)", "0000");
    expectBoth("pad('ab', 3)", "ababab");
    expectBoth("pad('', 3)", "***");
    expectBoth("dateFormat('2026-12-22')", "22/12/2026");
    expectBoth("timeFormat('2026-12-22T14:05:09')", "14:05:09");
    expectBoth("dateFormat({date}, dd)", "22", { date: "2026-12-22" });
    expectBoth("timeFormat({date}, HH)", "14", { date: "2026-12-22T14:05:09" });
    expectBoth("dateFormat('2026-12-22T14:05:09.123', 'ddd d MMMM yyyy HH:mm:ss.SSS tt')", "Tue 22 December 2026 14:05:09.123 PM");
  });
});

describe("cross-dialect documented AchieveForms functions", () => {
  it.each<[string, Record<string, unknown>, unknown]>([
    ["if(1 = 1, 'yes', 'no')", {}, "yes"],
    ["if(1 = 2, 'yes', 'no')", {}, "no"],
    ["not(1 = 2)", {}, true],
    ["not(1 = 1, 'whenFalse')", {}, ""],
    ["not(1 = 2, 'whenFalse')", {}, "whenFalse"],
    ["not(1 = 1, 'whenFalse', 'whenTrue')", {}, "whenTrue"],
    ["not(1 = 2, 'whenFalse', 'whenTrue')", {}, "whenFalse"],
    ["count(array('a', 'b'))", {}, 2],
    ["count('')", {}, 0],
    ["length('hello')", {}, 5],
    ["sum(1, 2, 3)", {}, 6],
    ["total(array(1, 2))", {}, 3],
    ["min(5, 2, 9)", {}, 2],
    ["max(5, 2, 9)", {}, 9],
    ["round(1.236, 2)", {}, 1.24],
    ["floor(12.349, 2)", {}, 12.34],
    ["ceil(12.341, 2)", {}, 12.35],
    ["abs(-3)", {}, 3],
    ["number('12.5')", {}, 12.5],
    ["n(1.2)", {}, "1.20"],
    ["decimal(12.3, 2)", {}, "12.30"],
    ["pad('0', 4)", {}, "0000"],
    ["roundUsingExponent(1.005, 2)", {}, 1.01],
    ["concat('a', 'b', 'c')", {}, "abc"],
    ["trim('  hi  ')", {}, "hi"],
    ["ucfirst('hello')", {}, "Hello"],
    ["lowerstr('HELLO')", {}, "hello"],
    ["tolowercase('WORLD')", {}, "world"],
    ["upperstr('hello')", {}, "HELLO"],
    ["touppercase('world')", {}, "WORLD"],
    ["toCamelCase('hello world')", {}, "helloWorld"],
    ["fromCamelCase('helloWorld')", {}, "hello World"],
    ["toUnderScore('Hello world')", {}, "hello_world"],
    ["fromUnderScore('hello_world')", {}, "hello world"],
    ["startsWith('hello', 'he')", {}, true],
    ["endsWith('hello', 'lo')", {}, true],
    ["replace('a1b2', '[0-9]', '#')", {}, "a#b#"],
    ["replaceAll('a-b-c', '-', ' ')", {}, "a b c"],
    ["substr('hello', 1, 3)", {}, "ell"],
    ["substring('hello', 1, 3)", {}, "el"],
    ["contains('Hello', 'ell')", {}, true],
    ["instr('Hello', 'ELL')", {}, true],
    ["inString('Hello', 'ell')", {}, true],
    ["inArray(array('a', 'b'), 'b')", {}, true],
    ["inArray('a', 'b', 'b')", {}, true],
    ["entry(array('a', 'b', 'c'), 2)", {}, "b"],
    ["getDay('2026-12-22')", {}, 22],
    ["getWeek('2026-12-22')", {}, 4],
    ["getMonth('2026-12-22')", {}, 12],
    ["getYear('2026-12-22')", {}, 2026],
    ["dayofweek('2026-12-22')", {}, 3],
    ["dayofyear('2026-12-22')", {}, 356],
    ["weekofyear('2026-12-22')", {}, 52],
    ["dow('2026-12-22')", {}, 2],
    ["monthName('2026-12-22')", {}, "December"],
    ["isLeapYear('2024-01-01')", {}, 1],
    ["isLeapYear('2023-01-01')", {}, 0],
    ["dayName('2026-12-22')", {}, "Tuesday"],
    ["datediff(d, '2026-12-22', '2026-12-20')", {}, 2],
    ["datediff(fm, '2026-03-10', '2026-01-15')", {}, 1],
    ["datediff(fy, '2026-12-22', '2000-12-22')", {}, 26],
    ["timediff(h, '2026-12-22T12:00:00', '2026-12-22T10:00:00')", {}, 2],
    ["timediff(fm, '2026-12-22T10:30:00', '2026-12-22T10:00:00')", {}, 30],
    ["dateFormat('2026-12-22', 'dd/MM/yyyy')", {}, "22/12/2026"],
    ["timeFormat('2026-12-22T14:05:09', 'hh:mm:ss tt')", {}, "02:05:09 PM"],
    ["format('Hello {0} {1}', 'Ada', 'Lovelace')", {}, "Hello Ada Lovelace"],
    ["format('2026-12-22', 'dd/MM/yyyy', 'date')", {}, "22/12/2026"],
    ["split('a, b ,c')", {}, ["a", "b", "c"]],
    ["array(1, 'a', true)", {}, [1, "a", true]],
    ["and(1 = 1, 2 = 2)", {}, true],
    ["or(1 = 2, 2 = 2)", {}, true],
    ["any(1 = 2, 2 = 2)", {}, true],
    ["add('a', 1)", {}, "a1"],
    ["add(2, 3)", {}, 5],
  ])("evaluates %s identically", (source, values, expected) => {
    expectBoth(source, expected, values);
  });

  it("supports both unit-first and legacy datediff/timediff argument order", () => {
    expectBoth("datediff('2026-12-20', '2026-12-22', 'days')", 2);
    expectBoth("datediff('2026-01-15', '2026-03-10', 'fullMonths')", 1);
    expectBoth("timediff('2026-12-22T10:00:00', '2026-12-22T12:00:00', 'hours')", 2);
    expectBoth("timediff('2026-12-22T10:00:00', '2026-12-22T12:30:00', 'minutes')", 150);
    expectBoth("datediff(w, '2026-12-22', '2026-12-01')", 3);
    expectBoth("datediff(m, '2026-03-10', '2026-01-15')", 2);
    expectBoth("datediff(ms, '2026-12-22T00:00:01', '2026-12-22T00:00:00')", 1000);
  });

  it("evaluates 1-, 2- and 3-argument not() lazily in both engines", () => {
    let achieveCalls = 0;
    let crownCalls = 0;
    const achieveFunctions: ExpressionContext["functions"] = {
      explode: () => {
        achieveCalls += 1;
        throw new Error("should not run");
      },
    };
    const crownFunctions: CrownFormulaContext["functions"] = {
      explode: () => {
        crownCalls += 1;
        throw new Error("should not run");
      },
    };
    expect(
      evaluateExpression("not(1 = 1, explode(), 'ok')", achieveContext({}, achieveFunctions)),
    ).toBe("ok");
    expect(
      evaluateExpression("not(1 = 2, 'ok', explode())", achieveContext({}, achieveFunctions)),
    ).toBe("ok");
    expect(
      evaluateCrownFormula(translate("not(1 = 1, explode(), 'ok')"), crownContext({}, crownFunctions)),
    ).toBe("ok");
    expect(
      evaluateCrownFormula(translate("not(1 = 2, 'ok', explode())"), crownContext({}, crownFunctions)),
    ).toBe("ok");
    expect(achieveCalls).toBe(0);
    expect(crownCalls).toBe(0);
  });

  it("evaluates runtime-only helpers conservatively in Achieve and with host functions in Crown", () => {
    const values: Record<string, unknown> = {
      "place:coords": "10,20",
      "secret:hidden": true,
      "field:valid": true,
      "field:isvalid": true,
      "field:invalid": false,
      "field:isinvalid": false,
    };
    expect(evaluateExpression("coords('place')", achieveContext(values))).toBe("10,20");
    expect(evaluateExpression("hidden('secret')", achieveContext(values))).toBe(true);
    expect(evaluateExpression("invalid('field')", achieveContext(values))).toBe(false);
    expect(evaluateExpression("isInvalid('field')", achieveContext(values))).toBe(false);
    expect(evaluateExpression("isValid('field')", achieveContext(values))).toBe(true);
    expect(evaluateExpression("valid()", achieveContext())).toBe(false);

    const hostFunctions: CrownFormulaContext["functions"] = {
      coords: (args) => values[`${String(args[0])}:coords`] ?? "",
      hidden: (args) => Boolean(values[`${String(args[0])}:hidden`]),
      valid: () => false,
      invalid: () => false,
      isValid: (args) => Boolean(values[`${String(args[0])}:valid`]),
      isInvalid: (args) => Boolean(values[`${String(args[0])}:isinvalid`]),
    };
    expect(evaluateCrownFormula(translate("coords('place')"), crownContext(values, hostFunctions))).toBe(
      "10,20",
    );
    expect(evaluateCrownFormula(translate("hidden('secret')"), crownContext(values, hostFunctions))).toBe(
      true,
    );
    expect(evaluateCrownFormula(translate("isValid('field')"), crownContext(values, hostFunctions))).toBe(
      true,
    );
    // Without a host function, converted common-format formulas report an unknown function.
    expect(() => evaluateCrownFormula(translate("isValid('field')"), crownContext(values))).toThrow(
      /Unknown function/,
    );
  });
});

describe("cross-dialect tokens, date units and list helpers", () => {
  it.each<[string, Record<string, unknown>, unknown]>([
    ["{today}", {}, NOW_TODAY],
    ["{current_date}", {}, NOW_TODAY],
    ["{now}", {}, NOW_DATETIME],
    ["{current_datetime}", {}, NOW_DATETIME],
    ["{current_time}", {}, "12:00:00"],
    ["{current_day}", {}, "Tuesday"],
    ["{choice:value}", { choice: "b" }, "b"],
    ["{choice:select}", { choice: "b" }, "b"],
    ["{choice:text}", { choice: "b" }, "b"],
    ["{photo:value_label}", { "photo:value_label": "Photo label" }, "Photo label"],
    ["{querystring:ref}", { ref: "AB-12" }, "AB-12"],
    ["{#TTS}", { "#TTS": "template-ref" }, "template-ref"],
  ])("resolves token %s consistently", (source, values, expected) => {
    expectBoth(source, expected, values);
  });

  it("documents colon display/label token lookup behaviour", () => {
    const values = { choice: "b", "choice:display": "Choice B", "choice:label": "Second choice" };
    expect(evaluateExpression("{choice:display}", achieveContext(values))).toBe("Choice B");
    expect(evaluateExpression("{choice:label}", achieveContext(values))).toBe("Second choice");
    // In Crown Expression an identifier argument to `display(field)`/`label(field)`
    // is passed as the field path to the context resolver, so path-based resolvers
    // (such as the common FormEngine) resolve the derived text correctly. A string
    // literal is also treated as a field path.
    expect(translate("{choice:display}")).toBe("display(choice)");
    expect(translate("{choice:label}")).toBe("label(choice)");
    expect(evaluateCrownFormula("display(choice)", crownContext(values))).toBe("Choice B");
    expect(evaluateCrownFormula("label(choice)", crownContext(values))).toBe("Second choice");
    expect(evaluateCrownFormula("display('choice')", crownContext(values))).toBe("Choice B");
    expect(evaluateCrownFormula("label('choice')", crownContext(values))).toBe("Second choice");
  });

  it.each<[string, Record<string, unknown>, unknown]>([
    ["{date}+7 days", { date: "2026-12-22" }, "2026-12-29"],
    ["{date} - 3 workdays", { date: "2026-12-22" }, "2026-12-17"],
    ["{date} + 1 month", { date: "2026-01-31" }, "2026-02-28"],
    ["{date} + 2 years", { date: "2024-02-29" }, "2026-02-28"],
    ["{date} + 2 weeks", { date: "2026-12-22" }, "2027-01-05"],
    ["{datetime} + 2 hours", { datetime: "2026-12-22T10:30:00" }, "2026-12-22T12:30:00"],
    ["{datetime} + 30 minutes", { datetime: "2026-12-22T23:45:00" }, "2026-12-23T00:15:00"],
    ["{datetime} + 15 seconds", { datetime: "2026-12-22T10:30:45" }, "2026-12-22T10:31:00"],
    ["{date} + 1 workweek", { date: "2026-12-18" }, "2026-12-29"],
    ["{date} + 7 days > {today}", { date: "2026-12-20" }, true],
    ["{date} + 7 days > {today}", { date: "2026-12-01" }, false],
  ])("evaluates date-unit postfix %s consistently", (source, values, expected) => {
    expectBoth(source, expected, values);
  });

  it("resolves subform collection tokens for list helpers in the raw evaluator", () => {
    const context: ExpressionContext = {
      resolveToken: () => "",
      resolveTokenCollection: (path) =>
        path === "items/amount" ? [5, 15, 25] : path === "items/name" ? ["b", "a", "c"] : undefined,
    };
    expect(evaluateExpression("sumWhere({items/amount}, '>', 10)", context)).toBe(40);
    expect(evaluateExpression("countWhere({items/amount}, '>=', 15)", context)).toBe(2);
    expect(evaluateExpression("first(filterBy({items/amount}, '>', 10))", context)).toBe(15);
    expect(evaluateExpression("join(sort({items/name}), '-')", context)).toBe("a-b-c");
  });

  it.each<[string, Record<string, unknown>, unknown]>([
    ["filterBy({rows}, 'status', 'open')", {}, [ROWS[0], ROWS[2]]],
    ["where({rows}, 'status', 'open')", {}, [ROWS[0], ROWS[2]]],
    ["filterBy({rows}, 'meta.code', 'B2')", {}, [ROWS[1]]],
    ["filterBy({rows}, 'amount', '>', 10)", {}, [ROWS[1], ROWS[3]]],
    ["filterBy({rows}, 'status', 'empty')", {}, [ROWS[3]]],
    ["filterBy(array(1, 2, 3, 4), '>', 2)", {}, [3, 4]],
    ["filterBy(array(1, 2, 2, 3), 2)", {}, [2, 2]],
    ["mapBy({rows}, 'name')", {}, ["Alice", "bob", "Carol", "dave"]],
    ["pluck({rows}, 'meta.code')", {}, ["A1", "B2", "A2", undefined]],
    ["sumWhere({rows}, 'amount', '>', 10)", {}, 45],
    ["sumWhere(array(1, 2, 3, 4), '>', 2)", {}, 7],
    ["countWhere({rows}, 'status', 'open')", {}, 2],
    ["countWhere({rows}, 'status', 'empty')", {}, 1],
    ["avgWhere({rows}, 'amount', '>=', 20)", {}, 22.5],
    ["minWhere({rows}, 'amount', '>=', 20)", {}, 20],
    ["maxWhere({rows}, 'amount', '>=', 20)", {}, 25],
    ["minWhere({rows}, 'amount', '>', 100)", {}, 0],
    ["maxWhere({rows}, 'amount', '>', 100)", {}, 0],
    ["sortBy({rows}, 'amount')", {}, [ROWS[2], ROWS[0], ROWS[3], ROWS[1]]],
    ["sortBy({rows}, 'amount', 'desc')", {}, [ROWS[1], ROWS[3], ROWS[0], ROWS[2]]],
    ["sort({rows}, 'due')", {}, [ROWS[1], ROWS[3], ROWS[0], ROWS[2]]],
    ["sort(array('banana', 'Apple', 'cherry'))", {}, ["Apple", "banana", "cherry"]],
    ["sort(array(3, 1, 2), 'desc')", {}, [3, 2, 1]],
    ["distinctBy({rows}, 'status')", {}, [ROWS[0], ROWS[1], ROWS[3]]],
    ["unique(array(1, 2, 2, '2', 3))", {}, [1, 2, 3]],
    ["distinct(array('a', 'b', 'a'))", {}, ["a", "b"]],
    ["firstWhere({rows}, 'status', 'open')", {}, ROWS[0]],
    ["firstWhere({rows}, 'amount', '>', 100)", {}, null],
    ["firstWhere(array(1, 5, 10), '>', 5)", {}, 10],
    ["someBy({rows}, 'status', 'open')", {}, true],
    ["someBy({rows}, 'amount', '>', 100)", {}, false],
    ["everyBy({rows}, 'id', '>', 0)", {}, true],
    ["noneBy({rows}, 'amount', '<', 0)", {}, true],
    ["someBy(array(), '>', 0)", {}, false],
    ["everyBy(array(), '>', 0)", {}, true],
    ["noneBy(array(), '>', 0)", {}, true],
    ["slice(array(1, 2, 3, 4), 1)", {}, [2, 3, 4]],
    ["slice(array(1, 2, 3, 4), 1, 2)", {}, [2, 3]],
    ["slice(array(1, 2, 3, 4), -2)", {}, [3, 4]],
    ["slice(array(1, 2, 3, 4), -10, 2)", {}, [1, 2]],
    ["slice(array(1, 2, 3, 4), 10)", {}, []],
    ["first(array(1, 2))", {}, 1],
    ["last(array(1, 2))", {}, 2],
    ["first(array())", {}, null],
    ["last(array())", {}, null],
    ["reverse(array(1, 2, 3))", {}, [3, 2, 1]],
    ["flatten(array(1, array(2, array(3, 4)), 5))", {}, [1, 2, 3, 4, 5]],
    ["compact(array(0, 1, '', null, false, 'x'))", {}, [0, 1, false, "x"]],
    ["removeEmpty(array(0, 1, '', null, false, 'x'))", {}, [0, 1, false, "x"]],
    ["join(array('a', 'b', 'c'))", {}, "a, b, c"],
    ["join(array(1, 2), '-')", {}, "1-2"],
    ["join(array(1, null, 2))", {}, "1, , 2"],
    ["join(array('a', '', 'b'), '-', true)", {}, "a-b"],
    ["join(array(array(1, 2), 3), '|')", {}, "1, 2|3"],
    ["append(array(1, 2), 3, 4)", {}, [1, 2, 3, 4]],
    ["prepend(array(2, 3), 0, 1)", {}, [0, 1, 2, 3]],
    ["merge(array(1, 2), array(3), 4)", {}, [1, 2, 3, 4]],
    ["range(4)", {}, [0, 1, 2, 3]],
    ["range(2, 5)", {}, [2, 3, 4]],
    ["range(5, 0, -1)", {}, [5, 4, 3, 2, 1]],
    ["range(1, 6, 2)", {}, [1, 3, 5]],
    ["range(0, 5, 0)", {}, []],
    ["range(5, 0, 1)", {}, []],
    ["indexOfValue(array(1, 2, 3, 2), 2)", {}, 1],
    ["lastIndexOfValue(array(1, 2, 3, 2), 2)", {}, 3],
    ["indexOfValue(array('1', 2), 1)", {}, -1],
    ["lastIndexOfValue(array(1, 2), 9)", {}, -1],
  ])("evaluates list helper %s consistently", (source, values, expected) => {
    expectBoth(source, expected, { rows: ROWS, ...values });
  });

  it("groups rows into arrays by text key in both engines", () => {
    const { achieve, crown } = evaluateBoth("groupBy({rows}, 'status')", { rows: ROWS });
    expect(achieve).toEqual({
      open: [ROWS[0], ROWS[2]],
      closed: [ROWS[1]],
      "": [ROWS[3]],
    });
    expect(crown).toEqual(achieve);
  });

  it("does not mutate list inputs in either engine", () => {
    const values = { rows: ROWS.map((row) => ({ ...row })), scalars: [3, 1, 2] };
    const originalOrder = values.rows.map((row) => row.id);
    const { achieve, crown } = evaluateBoth(
      "sortBy({rows}, 'amount')",
      values,
    );
    expect(achieve).toHaveLength(4);
    expect(crown).toEqual(achieve);
    expect(values.rows.map((row) => row.id)).toEqual(originalOrder);
    expect(values.scalars).toEqual([3, 1, 2]);
  });
});
