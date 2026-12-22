import { describe, expect, it } from "vitest";
import { translateAchieveExpression } from "../src/form/expression/achieve-translation";
import { evaluateCrownFormula, type CrownFormulaContext } from "../src/form/expression/formula";

function context(values: Record<string, unknown> = {}): CrownFormulaContext {
  return {
    resolve: (path) => values[path],
    now: new Date("2026-12-22T10:30:00Z"),
  };
}

function translate(source: string): string {
  const result = translateAchieveExpression(source);
  expect(result.issues, source).toEqual([]);
  expect(result.expression, source).toBeDefined();
  return result.expression!;
}

function evaluateTranslated(source: string, values: Record<string, unknown> = {}): unknown {
  return evaluateCrownFormula(translate(source), context(values));
}

describe("AchieveForms expression gaps", () => {
  describe("date-unit postfix expressions", () => {
    it.each([
      ["{date}+7 days", "addDays(date, 7)"],
      ["{date} - 3 workdays", "addWorkdays(date, -3)"],
      ["{datetime}+2 hours", "addHours(datetime, 2)"],
      ["{date}+1 month", "addMonths(date, 1)"],
      ["{date}+2 years", "addYears(date, 2)"],
      ["{date} + 2 weeks", "addWeeks(date, 2)"],
      ["{date} + 30 minutes", "addMinutes(date, 30)"],
      ["{date} + 15 seconds", "addSeconds(date, 15)"],
      ["{date} + 500 milliseconds", "addMilliseconds(date, 500)"],
      ["{date} + 2 DAYS", "addDays(date, 2)"],
      ["{date} + 1 MONTH", "addMonths(date, 1)"],
      ["{date} + 2 WorkDays", "addWorkdays(date, 2)"],
      ["{date} + 1 workweek", "addWorkweeks(date, 1)"],
      ["{date} - (dateFormat({date}, dd) - 1) days", "addDays(date, -(formatDate(date, 'dd') - 1))"],
      ["{date} + 7 days > {today}", "addDays(date, 7) > today"],
      ["{today} + 2 workdays", "addWorkdays(today, 2)"],
    ])("translates %s to %s without warnings", (source, expected) => {
      const result = translateAchieveExpression(source);
      expect(result.issues).toEqual([]);
      expect(result.expression).toBe(expected);
    });

    it("evaluates date arithmetic with deterministic dates", () => {
      expect(evaluateTranslated("{date}+7 days", { date: "2026-12-22" })).toBe("2026-12-29");
      expect(evaluateTranslated("{date} - 2 days", { date: "2026-12-22" })).toBe("2026-12-20");
      expect(evaluateTranslated("{date} - 3 workdays", { date: "2026-12-22" })).toBe("2026-12-17");
      expect(evaluateTranslated("{date} + 2 workdays", { date: "2026-12-18" })).toBe("2026-12-22");
      expect(evaluateTranslated("{date}+2 weeks", { date: "2026-12-22" })).toBe("2027-01-05");
      expect(evaluateTranslated("{date}+1 month", { date: "2026-01-31" })).toBe("2026-02-28");
      expect(evaluateTranslated("{date}+2 years", { date: "2024-02-29" })).toBe("2026-02-28");
      expect(evaluateTranslated("{datetime}+2 hours", { datetime: "2026-12-22T10:30:00" })).toBe("2026-12-22T12:30:00");
      expect(evaluateTranslated("{datetime} - 90 minutes", { datetime: "2026-12-22T10:30:00" })).toBe("2026-12-22T09:00:00");
      expect(evaluateTranslated("{datetime}+30 seconds", { datetime: "2026-12-22T10:30:45" })).toBe("2026-12-22T10:31:15");
      expect(evaluateTranslated("{date} - (dateFormat({date}, dd) - 1) days", { date: "2026-12-22" })).toBe("2026-12-01");
    });

    it("works in conditions and calculated-field formulas", () => {
      expect(evaluateTranslated("{date} + 7 days > {today}", { date: "2026-12-20", today: "2026-12-26" })).toBe(true);
      expect(evaluateTranslated("{date} + 7 days > {today}", { date: "2026-12-20", today: "2026-12-27" })).toBe(false);
      const formula = translate("{start} + 1 month");
      expect(evaluateCrownFormula(formula, context({ start: "2026-01-15" }))).toBe("2026-02-15");
      expect(evaluateCrownFormula("dateDiff(start, addDays(start, 7), 'days')", context({ start: "2026-12-22" }))).toBe(7);
    });
  });

  describe("date helper functions", () => {
    it("adds days, weeks, months, years, hours, minutes and seconds", () => {
      expect(evaluateCrownFormula("addDays('2026-12-22', 7)", context())).toBe("2026-12-29");
      expect(evaluateCrownFormula("addDays('2026-12-22T10:30:00', 1)", context())).toBe("2026-12-23T10:30:00");
      expect(evaluateCrownFormula("addWeeks('2026-12-22', 2)", context())).toBe("2027-01-05");
      expect(evaluateCrownFormula("addMonths('2026-01-31', 1)", context())).toBe("2026-02-28");
      expect(evaluateCrownFormula("addMonths('2024-01-31', 1)", context())).toBe("2024-02-29");
      expect(evaluateCrownFormula("addMonths('2026-03-31', -1)", context())).toBe("2026-02-28");
      expect(evaluateCrownFormula("addYears('2024-02-29', 1)", context())).toBe("2025-02-28");
      expect(evaluateCrownFormula("addHours('2026-12-22T10:30:00', 2)", context())).toBe("2026-12-22T12:30:00");
      expect(evaluateCrownFormula("addHours('2026-12-22', 2)", context())).toBe("2026-12-22T02:00:00");
      expect(evaluateCrownFormula("addMinutes('2026-12-22T23:30:00', 45)", context())).toBe("2026-12-23T00:15:00");
      expect(evaluateCrownFormula("addSeconds('2026-12-22T10:30:00', 30)", context())).toBe("2026-12-22T10:30:30");
      expect(evaluateCrownFormula("addDays('not-a-date', 1)", context())).toBe("");
    });

    it("adds workdays and workweeks skipping weekends", () => {
      expect(evaluateCrownFormula("addWorkdays('2026-12-18', 1)", context())).toBe("2026-12-21");
      expect(evaluateCrownFormula("addWorkdays('2026-12-19', 1)", context())).toBe("2026-12-21");
      expect(evaluateCrownFormula("addWorkdays('2026-12-21', -1)", context())).toBe("2026-12-18");
      expect(evaluateCrownFormula("addWorkdays('2026-12-22', 5)", context())).toBe("2026-12-29");
      expect(evaluateCrownFormula("addWorkweeks('2026-12-18', 1)", context())).toBe("2026-12-29");
    });

    it("supports month, year, full-month and full-year differences", () => {
      expect(evaluateCrownFormula("dateDiff('2026-12-01', '2026-12-22', 'days')", context())).toBe(21);
      expect(evaluateCrownFormula("dateDiff('2026-12-01', '2026-12-22', 'weeks')", context())).toBe(3);
      expect(evaluateCrownFormula("dateDiff('2026-12-01T00:00:00', '2026-12-01T02:30:00', 'hours')", context())).toBe(2);
      expect(evaluateCrownFormula("dateDiff('2026-01-15', '2026-03-10', 'months')", context())).toBe(2);
      expect(evaluateCrownFormula("dateDiff('2026-01-15', '2026-03-10', 'fullMonths')", context())).toBe(1);
      expect(evaluateCrownFormula("dateDiff('2026-01-15', '2026-03-15', 'fullMonths')", context())).toBe(2);
      expect(evaluateCrownFormula("dateDiff('2020-06-15', '2026-06-14', 'fullYears')", context())).toBe(5);
      expect(evaluateCrownFormula("dateDiff('2020-06-15', '2026-06-15', 'fullYears')", context())).toBe(6);
      expect(evaluateCrownFormula("dateDiff('2026-01-15', '2027-01-14', 'years')", context())).toBe(1);
    });
  });

  describe("AchieveForms datediff and timediff translation", () => {
    it.each([
      ["datediff(d, {later}, {earlier})", "dateDiff(earlier, later, 'days')"],
      ["datediff(fy, {today}, {dob})", "dateDiff(dob, today, 'fullYears')"],
      ["datediff(fm, {a}, {b})", "dateDiff(b, a, 'fullMonths')"],
      ["datediff(m, {a}, {b})", "dateDiff(b, a, 'months')"],
      ["datediff(y, {a}, {b})", "dateDiff(b, a, 'years')"],
      ["timediff(h, {a}, {b})", "dateDiff(b, a, 'hours')"],
      ["timediff(min, {a}, {b})", "dateDiff(b, a, 'minutes')"],
      ["timediff(fm, {a}, {b})", "dateDiff(b, a, 'minutes')"],
      ["timediff(s, {a}, {b})", "dateDiff(b, a, 'seconds')"],
    ])("rewrites %s", (source, expected) => {
      expect(translate(source)).toBe(expected);
    });

    it("evaluates AchieveForms datediff/timediff semantics (first date minus second date)", () => {
      expect(evaluateTranslated("datediff(d, {later}, {earlier})", { later: "2026-12-22", earlier: "2026-12-20" })).toBe(2);
      expect(evaluateTranslated("datediff(fy, {today}, {dob})", { today: "2026-12-22", dob: "2000-12-22" })).toBe(26);
      expect(evaluateTranslated("datediff(fm, {later}, {earlier})", { later: "2026-03-10", earlier: "2026-01-15" })).toBe(1);
      expect(evaluateTranslated("timediff(h, {later}, {earlier})", { later: "2026-12-22T12:00:00", earlier: "2026-12-22T10:00:00" })).toBe(2);
      expect(evaluateTranslated("timediff(fm, {later}, {earlier})", { later: "2026-12-22T10:30:00", earlier: "2026-12-22T10:00:00" })).toBe(30);
    });
  });

  describe("previously unsupported AchieveForms functions", () => {
    it("translates new function calls without warnings", () => {
      expect(translate("getDay({date})")).toBe("getDay(date)");
      expect(translate("getWeek({date})")).toBe("getWeek(date)");
      expect(translate("getMonth({date})")).toBe("getMonth(date)");
      expect(translate("getYear({date})")).toBe("getYear(date)");
      expect(translate("dayofweek({date})")).toBe("dayofweek(date)");
      expect(translate("dayofyear({date})")).toBe("dayofyear(date)");
      expect(translate("weekofyear({date})")).toBe("weekofyear(date)");
      expect(translate("dow({date})")).toBe("dow(date)");
      expect(translate("monthName({date})")).toBe("monthName(date)");
      expect(translate("isLeapYear({date})")).toBe("isLeapYear(date)");
      expect(translate("pad('0', 4)")).toBe("pad('0', 4)");
      expect(translate("entry({rows}, 2)")).toBe("entry(rows, 2)");
      expect(translate("format('Hello {0}', 'Ada')")).toBe("format('Hello {0}', 'Ada')");
      expect(translate("toCamelCase('hello world')")).toBe("toCamelCase('hello world')");
      expect(translate("fromCamelCase('helloWorld')")).toBe("fromCamelCase('helloWorld')");
      expect(translate("toUnderScore('Hello World')")).toBe("toUnderScore('Hello World')");
      expect(translate("fromUnderScore('Hello_World')")).toBe("fromUnderScore('Hello_World')");
      expect(translate("n({amount})")).toBe("n(amount)");
      expect(translate("decimal({amount}, 2)")).toBe("decimal(amount, 2)");
      expect(translate("roundUsingExponent({amount}, 2)")).toBe("roundUsingExponent(amount, 2)");
      expect(translate("instr({name}, 'smith')")).toBe("instr(name, 'smith')");
      expect(translate("inString({name}, 'smith')")).toBe("inString(name, 'smith')");
      expect(translate("inArray({items}, 'b')")).toBe("inArray(items, 'b')");
      expect(translate("split({list}, ',')")).toBe("split(list, ',')");
      expect(translate("timeFormat({when}, 'HH:mm')")).toBe("timeFormat(when, 'HH:mm')");
    });

    it("evaluates date component functions", () => {
      const ctx = context({ date: "2026-12-22" });
      expect(evaluateCrownFormula("getDay(date)", ctx)).toBe(22);
      expect(evaluateCrownFormula("getWeek(date)", ctx)).toBe(4);
      expect(evaluateCrownFormula("getMonth(date)", ctx)).toBe(12);
      expect(evaluateCrownFormula("getYear(date)", ctx)).toBe(2026);
      expect(evaluateCrownFormula("dayofweek(date)", ctx)).toBe(3);
      expect(evaluateCrownFormula("dayofyear(date)", ctx)).toBe(356);
      expect(evaluateCrownFormula("weekofyear(date)", ctx)).toBe(52);
      expect(evaluateCrownFormula("dow(date)", ctx)).toBe(2);
      expect(evaluateCrownFormula("monthName(date)", ctx)).toBe("December");
      expect(evaluateCrownFormula("monthName('2026-01-15')", ctx)).toBe("January");
      expect(evaluateCrownFormula("isLeapYear('2024-01-01')", ctx)).toBe(1);
      expect(evaluateCrownFormula("isLeapYear('2026-01-01')", ctx)).toBe(0);
    });

    it("evaluates formatting, padding and numeric helpers", () => {
      expect(evaluateCrownFormula("pad('0', 4)", context())).toBe("0000");
      expect(evaluateCrownFormula("pad('ab', 2)", context())).toBe("abab");
      expect(evaluateCrownFormula("n(12.345)", context())).toBe("12.35");
      expect(evaluateCrownFormula("n(12)", context())).toBe("12.00");
      expect(evaluateCrownFormula("decimal(12.3, 2)", context())).toBe("12.30");
      expect(evaluateCrownFormula("decimal(12.345, 1)", context())).toBe("12.3");
      expect(evaluateCrownFormula("roundUsingExponent(1.005, 2)", context())).toBe(1.01);
      expect(evaluateCrownFormula("roundUsingExponent(0, 2)", context())).toBe(0);
      expect(evaluateCrownFormula("format('Hello {0} {1}', 'Ada', 'Lovelace')", context())).toBe("Hello Ada Lovelace");
      expect(evaluateCrownFormula("format('2026-12-22', 'dd/MM/yyyy', 'date')", context())).toBe("22/12/2026");
      expect(evaluateCrownFormula("timeFormat('2026-12-22T14:05:00', 'HH:mm')", context())).toBe("14:05");
    });

    it("supports AchieveForms date format tokens", () => {
      expect(evaluateCrownFormula("formatDate('2026-12-22', 'dd/MM/yyyy')", context())).toBe("22/12/2026");
      expect(evaluateCrownFormula("formatDate('2026-12-22', 'ddd d MMMM yyyy')", context())).toBe("Tue 22 December 2026");
      expect(evaluateCrownFormula("formatDate('2026-12-22', 'yy/M/d HH:mm:ss')", context())).toBe("26/12/22 00:00:00");
      expect(translate("dateFormat({date}, dd)")).toBe("formatDate(date, 'dd')");
      expect(translate("dateFormat({date}, MM)")).toBe("formatDate(date, 'MM')");
      expect(evaluateTranslated("dateFormat({date}, dd)", { date: "2026-12-22" })).toBe("22");
      expect(evaluateTranslated("dateFormat({date}, MM)", { date: "2026-12-22" })).toBe("12");
    });

    it("evaluates case conversion and string helpers", () => {
      expect(evaluateCrownFormula("toCamelCase('Hello world again')", context())).toBe("helloWorldAgain");
      expect(evaluateCrownFormula("fromCamelCase('helloWorld')", context())).toBe("hello World");
      expect(evaluateCrownFormula("fromCamelCase('helloWorld', true)", context())).toBe("Hello World");
      expect(evaluateCrownFormula("toUnderScore('Hello World')", context())).toBe("hello_World");
      expect(evaluateCrownFormula("fromUnderScore('Hello_World')", context())).toBe("Hello World");
      expect(evaluateCrownFormula("fromUnderScore('hello_world', true)", context())).toBe("Hello world");
      expect(evaluateCrownFormula("instr('Hello', 'ELL')", context())).toBe(true);
      expect(evaluateCrownFormula("instr('Hello', 'xyz')", context())).toBe(false);
      expect(evaluateCrownFormula("inString('Hello', 'ell')", context())).toBe(true);
      expect(evaluateCrownFormula("inArray(['a', 'b'], 'b')", context())).toBe(true);
      expect(evaluateCrownFormula("inArray(['a', 'b'], 'c')", context())).toBe(false);
      expect(evaluateCrownFormula("split('a, b ,c')", context())).toEqual(["a", "b", "c"]);
      expect(evaluateCrownFormula("split('a|b', '|')", context())).toEqual(["a", "b"]);
      expect(evaluateCrownFormula("array(1, 'a', true)", context())).toEqual([1, "a", true]);
    });

    it("evaluates entry against subform-style arrays with one-based rows", () => {
      const rows = [
        { name: "first" },
        { name: "second" },
      ];
      expect(evaluateCrownFormula("entry(rows, 2)", context({ rows }))).toEqual({ name: "second" });
      expect(evaluateCrownFormula("entry(['a', 'b', 'c'], 1)", context())).toBe("a");
      expect(evaluateCrownFormula("entry(['a', 'b', 'c'], 3)", context())).toBe("c");
      expect(evaluateCrownFormula("entry(['a', 'b'], 5)", context())).toBe("");
    });
  });
});
