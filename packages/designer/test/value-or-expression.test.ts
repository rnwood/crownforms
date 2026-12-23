import { describe, expect, it } from "vitest";
import {
  expressionModePatch,
  expressionPropsOf,
  expressionToSwitchValue,
  isExpressionLikeValue,
  isExpressionProp,
  isSimpleSwitchExpression,
  switchToExpressionValue,
  toExpressionLiteral,
  unquoteExpression,
} from "../src";

describe("static and fx property helpers", () => {
  it("converts static values to literals and unwraps simple expressions", () => {
    expect(toExpressionLiteral("")).toBe("");
    expect(toExpressionLiteral("team@example.gov.uk")).toBe("'team@example.gov.uk'");
    expect(toExpressionLiteral("O'Reilly")).toBe("'O\\'Reilly'");
    expect(toExpressionLiteral("42", "number")).toBe("42");
    expect(toExpressionLiteral("not a number", "number")).toBe("'not a number'");

    expect(unquoteExpression("'team@example.gov.uk'")).toEqual({ value: "team@example.gov.uk", simple: true });
    expect(unquoteExpression("'O\\'Reilly'")).toEqual({ value: "O'Reilly", simple: true });
    expect(unquoteExpression("42")).toEqual({ value: "42", simple: true });
    expect(unquoteExpression("concat('a', 'b')")).toEqual({ value: "concat('a', 'b')", simple: false });
  });

  it("tracks expression property metadata without duplicates", () => {
    const props = { crownExpressionProps: ["minimumValue", "minimumValue"] };
    expect(expressionPropsOf(props)).toEqual(["minimumValue", "minimumValue"]);
    expect(isExpressionProp(props, "minimumValue")).toBe(true);
    expect(isExpressionProp(props, "maximumValue")).toBe(false);
    expect(expressionModePatch(props, "maximumValue", true)).toEqual({
      crownExpressionProps: ["minimumValue", "maximumValue"],
    });
    expect(expressionModePatch(props, "minimumValue", false)).toEqual({ crownExpressionProps: [] });
  });

  it("detects legacy expression-like default values for migration only", () => {
    expect(isExpressionLikeValue("{otherField}")).toBe(true);
    expect(isExpressionLikeValue("concat('a', 'b')")).toBe(true);
    expect(isExpressionLikeValue("Plain text default")).toBe(false);
    expect(isExpressionLikeValue(42)).toBe(false);
  });

  it("converts combined switch and condition modes", () => {
    expect(switchToExpressionValue(true)).toBe("true");
    expect(switchToExpressionValue(false)).toBe("false");
    expect(expressionToSwitchValue("true")).toBe(true);
    expect(expressionToSwitchValue(" FALSE ")).toBe(false);
    expect(expressionToSwitchValue("contact == 'yes'")).toBe(false);

    // Visibility expressions are display conditions (shown when true), so
    // "Initially hidden" is their inverse.
    expect(switchToExpressionValue(true, "visibleWhen")).toBe("false");
    expect(switchToExpressionValue(false, "visibleWhen")).toBe("true");
    expect(expressionToSwitchValue("true", "visibleWhen")).toBe(false);
    expect(expressionToSwitchValue("false", "visibleWhen")).toBe(true);
    expect(expressionToSwitchValue("contact == 'yes'", "visibleWhen")).toBe(false);

    expect(isSimpleSwitchExpression("true")).toBe(true);
    expect(isSimpleSwitchExpression("")).toBe(true);
    expect(isSimpleSwitchExpression("contact == 'yes'")).toBe(false);
  });
});
