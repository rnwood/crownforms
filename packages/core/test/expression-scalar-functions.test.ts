import { describe, expect, it } from "vitest";
import { evaluateCrownFormula, isCrownBuiltinFunction } from "../src";

function evaluate(source: string): unknown {
  return evaluateCrownFormula(source, { resolve: () => undefined });
}

describe("Crown Expression scalar functions - numbers", () => {
  it.each([
    ["pow(2, 10)", 1024],
    ["power(9, 0.5)", 3],
    ["sqrt(81)", 9],
    ["sqrt(-4)", 0],
    ["log(1000)", 3],
    ["log(8, 2)", 3],
    ["ln(exp(2))", 2],
    ["log10(1000)", 3],
    ["log(0)", 0],
    ["exp(0)", 1],
    ["trunc(3.14159, 2)", 3.14],
    ["trunc(-3.9)", -3],
    ["sign(-7)", -1],
    ["sign(0)", 0],
    ["sign(7)", 1],
    ["clamp(150, 0, 100)", 100],
    ["clamp(-5, 0, 100)", 0],
    ["product(2, 3, 4)", 24],
    ["product([2, 3], 5)", 30],
    ["median(5, 1, 3)", 3],
    ["median(1, 2, 3, 4)", 2.5],
    ["mode(1, 2, 2, 3)", 2],
    ["percentage(25, 200)", 12.5],
    ["percentage(1, 3, 0)", 33],
    ["percentage(5, 0)", 0],
    ["gcd(12, 18)", 6],
    ["lcm(4, 6)", 12],
  ])("%s => %s", (source, expected) => {
    expect(evaluate(source)).toBe(expected);
  });
});

describe("Crown Expression scalar functions - text", () => {
  it.each([
    ["indexOf('hello world', 'world')", 6],
    ["indexOf('hello', 'x')", -1],
    ["lastIndexOf('abracadabra', 'a')", 10],
    ["left('CrownForms', 5)", "Crown"],
    ["right('CrownForms', 5)", "Forms"],
    ["left('abc', 10)", "abc"],
    ["padStart('7', 3, '0')", "007"],
    ["padEnd('ab', 4, '.')", "ab.."],
    ["trimStart('  hello  ')", "hello  "],
    ["trimEnd('  hello  ')", "  hello"],
    ["titleCase('hello crown world')", "Hello Crown World"],
    ["wordCount('  one two   three ')", 3],
    ["wordCount('   ')", 0],
    ["urlEncode('a b&c')", "a%20b%26c"],
    ["urlDecode('a%20b%26c')", "a b&c"],
    ["urlDecode('%E0%A4%A')", "%E0%A4%A"],
    ["base64Decode(base64Encode('Café ☕'))", "Café ☕"],
    ["htmlEscape('<a href=\"x\">A & B</a>')", "&lt;a href=&quot;x&quot;&gt;A &amp; B&lt;/a&gt;"],
    ["stripHtml('<p>Hello <strong>world</strong> &amp; friends</p>')", "Hello world & friends"],
    ["slugify('Héllo, World! (2026)')", "hello-world-2026"],
    ["normalizeWhitespace('  a   b \\n c  ')", "a b c"],
    ["replaceFirst('one two one', 'one', '1')", "1 two one"],
    ["regexExtract('abc-123-def', '([0-9]+)')", "123"],
    ["regexExtract('abc-123-def', '-[0-9]+-')", "-123-"],
    ["regexExtract('abc', '([0-9]+)')", ""],
    ["regexExtract('abc-123-def', '([a-z]+)-([0-9]+)', 2)", "123"],
  ])("%s => %s", (source, expected) => {
    expect(evaluate(source)).toBe(expected);
  });
});

describe("Crown Expression scalar functions - dates and times", () => {
  it.each([
    ["parseDate('22/12/2026')", "2026-12-22"],
    ["parseDate('2026-12-22T14:05:00')", "2026-12-22T14:05:00"],
    ["parseDate('not a date')", ""],
    ["dateOnly('2026-12-22T14:05:00')", "2026-12-22"],
    ["startOfDay('2026-12-22T14:05:00')", "2026-12-22"],
    ["endOfDay('2026-12-22')", "2026-12-22T23:59:59"],
    ["startOfWeek('2026-12-22')", "2026-12-21"],
    ["endOfWeek('2026-12-22')", "2026-12-27"],
    ["startOfMonth('2026-12-22')", "2026-12-01"],
    ["endOfMonth('2026-02-10')", "2026-02-28"],
    ["startOfYear('2026-12-22')", "2026-01-01"],
    ["endOfYear('2026-12-22')", "2026-12-31"],
    ["addBusinessDays('2026-12-24', 2)", "2026-12-28"],
    ["addBusinessDays('2026-12-24', 2, '2026-12-28')", "2026-12-29"],
    ["addBusinessDays('2026-12-28', -1)", "2026-12-25"],
    ["isBefore('2026-12-21', '2026-12-22')", true],
    ["isAfter('2026-12-21', '2026-12-22')", false],
    ["isBetween('2026-12-22', '2026-12-01', '2026-12-31')", true],
    ["isBetween('2027-01-01', '2026-12-01', '2026-12-31')", false],
    ["isWeekend('2026-12-26')", true],
    ["isWeekend('2026-12-22')", false],
    ["age('2000-12-23', '2026-12-22')", 25],
    ["age('2000-12-23', '2026-12-23')", 26],
  ])("%s => %s", (source, expected) => {
    expect(evaluate(source)).toBe(expected);
  });
});

describe("Crown Expression scalar functions - logic and types", () => {
  it.each([
    ["default('', null, 'fallback')", "fallback"],
    ["default('value', 'fallback')", "value"],
    ["ifError(unknownFunction(), 'safe')", "safe"],
    ["try(unknownFunction(), 'safe')", "safe"],
    ["ifError(1 + 2, 0)", 3],
    ["switch('b', 'a', 'Alpha', 'b', 'Beta', 'Other')", "Beta"],
    ["switch('z', 'a', 'Alpha', 'b', 'Beta', 'Other')", "Other"],
    ["switch('a', 'a', 'Alpha')", "Alpha"],
    ["switch('z', 'a', 'Alpha')", null],
    ["switch('a', 'a', 'Alpha', 'b', unknownFunction())", "Alpha"],
    ["between(5, 1, 10)", true],
    ["between(11, 1, 10)", false],
    ["inRange(1, 1, 10)", true],
    ["isBlank('   ')", true],
    ["isBlank('x')", false],
    ["isBlank([])", true],
    ["isNull(null)", true],
    ["isNull('')", false],
    ["isNumber(42)", true],
    ["isNumber('42.5')", true],
    ["isNumber('abc')", false],
    ["isNumber(true)", false],
    ["isText('hello')", true],
    ["isText(5)", false],
    ["isBoolean(false)", true],
    ["isArray([1, 2])", true],
    ["typeOf(42)", "number"],
    ["typeOf('x')", "text"],
    ["typeOf(true)", "boolean"],
    ["typeOf([1])", "list"],
    ["typeOf(null)", "null"],
  ])("%s => %s", (source, expected) => {
    expect(evaluate(source)).toBe(expected);
  });

  it("registers the new scalar functions as Crown built-ins", () => {
    for (const name of [
      "pow",
      "sqrt",
      "log",
      "median",
      "padStart",
      "slugify",
      "parseDate",
      "startOfWeek",
      "addBusinessDays",
      "isBetween",
      "ifError",
      "switch",
      "typeOf",
    ]) {
      expect(isCrownBuiltinFunction(name), name).toBe(true);
    }
  });
});
