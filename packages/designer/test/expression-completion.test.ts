import { describe, expect, it } from "vitest";
import {
  buildSuggestions,
  cursorHelpAt,
  detectTrigger,
  parametersForFunction,
  signatureHelpAt,
} from "../src";
import { functionsFor, operatorsFor } from "../src/expression-editor/dialects";
import { FUNCTION_ARITY } from "../src/expression-editor/achieve";
import { CROWN_FUNCTION_ARITY } from "../src/expression-editor/crown";
import { highlightRanges } from "../src/expression-editor/highlight";
import type { FormulaToken } from "../src";

const TOKENS: FormulaToken[] = [
  { path: "contact", label: "Have you contacted your landlord?", kind: "field" },
  { path: "landlordDetails/postcode", label: "Postcode", kind: "field" },
  { path: "amount", label: "Amount", kind: "field" },
  { path: "items", label: "Items in the repeater", kind: "field" },
  { path: "status", label: "Status", kind: "field" },
  { path: "utm_source", label: "Campaign source", kind: "query" },
];

function triggerAt(text: string, cursor = text.length) {
  return detectTrigger(text, cursor, "achieve", TOKENS);
}

describe("syntax highlighting ranges", () => {
  it("classifies AchieveForms tokens, keywords, strings, functions and numbers", () => {
    const source = "{contact} is 'yes' and count(items) > 1";
    const ranges = highlightRanges(source, "achieve", new Set(["contact", "items"]));
    const pick = (className: string) =>
      ranges.filter((range) => range.className === className).map((range) => source.slice(range.from, range.to));
    expect(pick("expr-token")).toEqual(["{contact}"]);
    expect(pick("expr-string")).toEqual(["'yes'"]);
    expect(pick("expr-number")).toEqual(["1"]);
    expect(pick("expr-function")).toEqual(["count"]);
    expect(pick("expr-keyword")).toEqual(["is", "and"]);
  });

  it("highlights Crown identifiers that match known field paths", () => {
    const source = "status == 'open' and count(items) > 0";
    const ranges = highlightRanges(source, "crown", new Set(["status", "items"]));
    expect(ranges.some((range) => range.className === "expr-token" && source.slice(range.from, range.to) === "status")).toBe(true);
    expect(ranges.some((range) => range.className === "expr-function" && source.slice(range.from, range.to) === "count")).toBe(true);
  });

  it("highlights dotted Crown field paths as one token", () => {
    const source = "landlord.postcode == 'CH1'";
    const ranges = highlightRanges(source, "crown", new Set(["landlord.postcode"]));
    expect(ranges.some((range) => range.className === "expr-token" && source.slice(range.from, range.to) === "landlord.postcode")).toBe(true);
  });

  it("highlights the two-word AchieveForms is not operator as one keyword", () => {
    const source = "{flat} is not ''";
    const ranges = highlightRanges(source, "achieve");
    expect(ranges.some((range) => range.className === "expr-keyword" && source.slice(range.from, range.to) === "is not")).toBe(true);
  });
});

describe("AchieveForms language inventory", () => {
  const documentedFunctions = [
    "if", "not", "valid", "invalid", "count", "length", "sum", "total", "min", "max", "round", "floor",
    "ceil", "abs", "number", "n", "decimal", "pad", "roundUsingExponent", "concat", "trim", "ucfirst",
    "lowerstr", "upperstr", "tolowercase", "touppercase", "toCamelCase", "fromCamelCase", "toUnderScore",
    "fromUnderScore", "startsWith", "endsWith", "replace", "replaceAll", "substr", "substring", "contains",
    "instr", "inString", "inArray", "entry", "getDay", "getWeek", "getMonth", "getYear", "dayofweek",
    "dayofyear", "weekofyear", "dow", "monthName", "isLeapYear", "dayName", "datediff", "timediff",
    "dateFormat", "timeFormat", "format", "split", "array", "coords", "hidden", "isValid", "isInvalid",
    "and", "or", "any", "add",
  ];

  it("lists every documented AchieveForms function with an arity", () => {
    const names = new Set(functionsFor("achieve").map((fn) => fn.name));
    for (const name of documentedFunctions) {
      expect(names.has(name), `missing function ${name}`).toBe(true);
      expect(FUNCTION_ARITY[name], `missing arity for ${name}`).toBeDefined();
    }
    expect(names.size).toBe(new Set(documentedFunctions).size);
  });

  it("uses the documented datediff(unit, from, to) signature", () => {
    const datediff = functionsFor("achieve").find((fn) => fn.name === "datediff");
    expect(datediff?.signature).toBe("datediff(unit, from, to)");
  });

  it("lists the full AchieveForms operator set", () => {
    const symbols = new Set(operatorsFor("achieve").map((operator) => operator.symbol));
    for (const symbol of ["is not", "notin", "instring", "inarray", "gt", "gte", "lt", "lte", "mod", "hasvaluelist", "hasnovaluelist", "match", "notmatch"]) {
      expect(symbols.has(symbol), `missing operator ${symbol}`).toBe(true);
    }
  });

  it("includes every implemented Crown builtin in Crown completion", () => {
    const names = new Set(functionsFor("crown").map((fn) => fn.name));
    for (const name of [
      "string", "total", "addMilliseconds", "format", "dayofweek", "dayofyear", "weekofyear", "dow",
      "fromUnderScore", "n", "roundUsingExponent", "instr", "inString", "array",
      "pow", "power", "sqrt", "log", "ln", "log10", "exp", "trunc", "sign", "clamp", "product",
      "median", "mode", "percentage", "gcd", "lcm",
      "indexOf", "lastIndexOf", "left", "right", "padStart", "padEnd", "trimStart", "trimEnd",
      "titleCase", "wordCount", "urlEncode", "urlDecode", "base64Encode", "base64Decode",
      "htmlEscape", "stripHtml", "slugify", "normalizeWhitespace", "replaceFirst", "regexExtract",
      "parseDate", "dateOnly", "startOfDay", "endOfDay", "startOfWeek", "endOfWeek", "startOfMonth",
      "endOfMonth", "startOfYear", "endOfYear", "addBusinessDays", "isBefore", "isAfter", "isBetween",
      "isWeekend", "age",
      "default", "ifError", "try", "switch", "between", "inRange", "isBlank", "isNull", "isNumber",
      "isText", "isBoolean", "isArray", "typeOf",
    ]) {
      expect(names.has(name), `missing Crown function ${name}`).toBe(true);
      expect(CROWN_FUNCTION_ARITY[name], `missing Crown arity for ${name}`).toBeDefined();
    }
  });
});

describe("two-word and modifier completion", () => {
  it("completes is not from a partial second word after is", () => {
    const text = "{contact} is no";
    const trigger = detectTrigger(text, text.length, "achieve", TOKENS);
    expect(trigger).toMatchObject({ kind: "word", query: "is no", operandContext: false });
    expect(trigger?.start).toBe(text.indexOf("is"));
    const suggestions = buildSuggestions(TOKENS, trigger, "achieve");
    expect(suggestions[0]?.label).toBe("is not ");
    expect(suggestions[0]?.insert).toBe("is not ");
  });

  it("explains is not when the caret is on it", () => {
    const text = "{contact} is not ''";
    const caret = text.indexOf("not") + 1;
    const help = cursorHelpAt(text, caret, "achieve", TOKENS);
    expect(help).toMatchObject({ kind: "operator", title: "is not" });
  });

  it("completes token modifiers after a colon", () => {
    const tokens: FormulaToken[] = [
      { path: "status", label: "Status", kind: "field" },
      { path: "status:display", label: "Status (display text)", kind: "field" },
      { path: "status:label", label: "Status (label)", kind: "field" },
    ];
    const text = "{status:";
    const trigger = detectTrigger(text, text.length, "achieve", tokens);
    const suggestions = buildSuggestions(tokens, trigger, "achieve");
    expect(suggestions.map((suggestion) => suggestion.insert)).toEqual(
      expect.arrayContaining(["{status:display}", "{status:label}"]),
    );
  });
});

describe("context-sensitive trigger detection", () => {
  it("opens field completion inside an AchieveForms token", () => {
    expect(triggerAt("{con")).toMatchObject({ kind: "token", start: 0, end: 4, query: "con" });
  });

  it("completes the first argument immediately after an opening bracket", () => {
    expect(triggerAt("count(")).toMatchObject({
      kind: "word",
      start: 6,
      query: "",
      operandContext: true,
      callName: "count",
      callArgument: 0,
    });
    expect(triggerAt("substr(name, ", 13)).toMatchObject({
      kind: "word",
      query: "",
      operandContext: true,
      callName: "substr",
      callArgument: 1,
    });
  });

  it("knows whether an operand or an operator is expected", () => {
    expect(triggerAt("{contact} is 'yes' and co")).toMatchObject({ query: "co", operandContext: true });
    // After a completed value the next word can only be an operator.
    expect(triggerAt("{contact} is 'yes' a")).toMatchObject({ query: "a", operandContext: false });
    expect(triggerAt("{contact} ")).toBeNull();
  });

  it("does not complete inside string literals", () => {
    expect(triggerAt("'{con'", 5)).toBeNull();
  });

  it("treats keyword brackets such as not (...) as grouping, not calls", () => {
    expect(signatureHelpAt("not (x)", 7, "achieve")).toBeNull();
  });
});

describe("completion suggestions", () => {
  it("ranks path matches for field completion", () => {
    const suggestions = buildSuggestions(TOKENS, triggerAt("{con"), "achieve");
    expect(suggestions[0]?.label).toBe("{contact}");
    expect(suggestions[0]?.kind).toBe("token");
  });

  it("offers functions with their parameters and inserts balanced brackets", () => {
    const suggestions = buildSuggestions(TOKENS, triggerAt("coun"), "achieve");
    const count = suggestions.find((suggestion) => suggestion.insert === "count()");
    expect(count).toBeDefined();
    expect(count?.label).toBe("count(");
    expect(count?.detail).toBe("(value)");
    expect(count?.signature).toBe("count(value)");
    expect(count?.insertCaretOffset).toBe(6);
    expect(count?.parameters?.map((parameter) => parameter.label)).toEqual(["value"]);
  });

  it("offers only operators after a completed value", () => {
    const suggestions = buildSuggestions(TOKENS, triggerAt("{contact} is 'yes' a"), "achieve");
    expect(suggestions[0]?.label).toBe("and ");
    expect(suggestions.every((suggestion) => suggestion.kind === "operator")).toBe(true);
  });

  it("lists operands for an empty argument", () => {
    const suggestions = buildSuggestions(TOKENS, triggerAt("count("), "achieve");
    expect(suggestions.some((suggestion) => suggestion.kind === "token")).toBe(true);
    expect(suggestions.some((suggestion) => suggestion.kind === "function")).toBe(true);
  });

  it("completes dotted Crown field paths", () => {
    const crownTokens: FormulaToken[] = [{ path: "landlordDetails.postcode", label: "Postcode" }];
    const text = "landlordDetails.post";
    const trigger = detectTrigger(text, text.length, "crown", crownTokens);
    expect(trigger).toMatchObject({ kind: "word", query: "landlordDetails.post" });
    const suggestions = buildSuggestions(crownTokens, trigger, "crown");
    expect(suggestions[0]?.insert).toBe("landlordDetails.postcode");
  });
});

describe("signature help", () => {
  it("reports the active parameter from the argument position", () => {
    const help = signatureHelpAt("if(amount, name, 1)", 10, "achieve");
    expect(help?.name).toBe("if");
    expect(help?.activeParameter).toBe(1);
    expect(help?.parameters[1]?.label).toBe("whenTrue");
  });

  it("marks optional parameters in Crown signatures", () => {
    const help = signatureHelpAt("substr(name, 1)", 13, "crown");
    expect(help?.name).toBe("substr");
    expect(help?.activeParameter).toBe(1);
    expect(help?.parameters[1]?.label).toBe("start");
    expect(help?.parameters[2]).toMatchObject({ label: "length", optional: true });
  });

  it("keeps variadic arguments on the variadic parameter", () => {
    const help = signatureHelpAt("sum(1, 2, 3", 11, "achieve");
    expect(help?.activeParameter).toBe(2);
    expect(help?.parameters[2]).toMatchObject({ label: "...", variadic: true });
  });

  it("handles nested calls", () => {
    const help = signatureHelpAt("if(count(items) > 0, 'a', 'b')", 10, "achieve");
    expect(help?.name).toBe("count");
    expect(help?.activeParameter).toBe(0);
  });

  it("shows a completed call's signature when the caret follows it", () => {
    const help = signatureHelpAt("count(items)", 12, "achieve");
    expect(help?.name).toBe("count");
    expect(help?.activeParameter).toBe(-1);
  });

  it("describes function parameters", () => {
    const ifFunction = functionsFor("crown").find((fn) => fn.name === "if");
    const parameters = parametersForFunction(ifFunction!);
    expect(parameters.map((parameter) => parameter.label)).toEqual(["condition", "whenTrue", "whenFalse"]);
    expect(parameters[0]?.description).toContain("The test");
    expect(parameters.every((parameter) => Boolean(parameter.description))).toBe(true);
  });
});

describe("caret help when the insertion point moves", () => {
  it("explains the field under the caret", () => {
    const help = cursorHelpAt("{contact} is 'yes'", 4, "achieve", TOKENS);
    expect(help).toMatchObject({ kind: "field", title: "{contact}", path: "contact" });
    expect(help?.detail).toBe("Have you contacted your landlord?");
  });

  it("explains the function and active argument under the caret", () => {
    const inside = cursorHelpAt("count(items)", 9, "achieve", TOKENS);
    expect(inside?.kind).toBe("function");
    expect(inside?.signature?.name).toBe("count");
    expect(inside?.signature?.activeParameter).toBe(0);

    const name = cursorHelpAt("count(items)", 2, "achieve", TOKENS);
    expect(name?.kind).toBe("function");
    expect(name?.signature?.activeParameter).toBe(-1);

    const finished = cursorHelpAt("count(items)", 12, "achieve", TOKENS);
    expect(finished?.kind).toBe("function");
    expect(finished?.title).toBe("count");
  });

  it("explains operators and literals", () => {
    expect(cursorHelpAt("{contact} is 'yes'", 10, "achieve", TOKENS)?.kind).toBe("operator");
    expect(cursorHelpAt("true", 2, "achieve", TOKENS)?.kind).toBe("literal");
    expect(cursorHelpAt("'hello'", 2, "achieve", TOKENS)?.kind).toBe("literal");
  });

  it("suggests the closest function when a name is misspelt", () => {
    const help = cursorHelpAt("coun(items)", 2, "achieve", TOKENS);
    expect(help?.kind).toBe("function");
    expect(help?.description).toContain("Did you mean count");
  });

  it("describes an in-progress field path", () => {
    const help = cursorHelpAt("{land", 3, "achieve", TOKENS);
    expect(help?.kind).toBe("field");
    expect(help?.description).toContain("Completing field path");
  });

  it("recognises Crown field identifiers", () => {
    const help = cursorHelpAt("status == 'open'", 2, "crown", TOKENS);
    expect(help).toMatchObject({ kind: "field", path: "status", title: "status" });
  });

  it("returns nothing for plain values with no help", () => {
    expect(cursorHelpAt("amount > 100", 6, "achieve", TOKENS)).toBeNull();
  });
});
