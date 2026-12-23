import { compileExpression, evaluateNode, interpolateString, isBuiltinFunctionName } from "../expressions";
import { canonicaliseChoiceValue, isSingleCheckbox, normalizeFieldValue } from "./choices";
import type { EngineHost } from "./host";
import { isoDateFromDate, propValueMode } from "./model";
import type { FieldDescriptor } from "./types";

export function looksLikeExpression(source: string): boolean {
  if (source.includes("{")) return true;
  const call = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(source);
  if (call) {
    const name = call[1]!.toLowerCase();
    if (isBuiltinFunctionName(name) || name === "now" || name === "today") return true;
  }
  return false;
}

export function computeDefaultValue(
  host: EngineHost,
  descriptor: FieldDescriptor,
  scope: string,
  key: string,
): unknown {
  void key;
  const field = descriptor.field;
  const props = field.props;
  if (field.type === "subform") return undefined;
  if (field.type === "html" || field.type === "staticText" || field.type === "line" || field.type === "button") {
    return undefined;
  }
  const defaultType = (props.defaultType || "").trim().toLowerCase();
  const explicitMode = propValueMode(props, "defaultValue");
  let rawValue: unknown;
  let expressionSource: string | null = null;
  let malformedExpression = false;

  if (defaultType === "today") {
    rawValue = isoDateFromDate(host.now);
  } else if (explicitMode === "static" || (explicitMode === "legacy" && defaultType === "specific")) {
    rawValue = props.defaultValue ?? "";
  } else if (explicitMode === "expression" || defaultType === "expression") {
    const preferred =
      typeof props.defaultValue === "string" && props.defaultValue !== ""
        ? props.defaultValue
        : typeof props.defaultValueText === "string"
          ? props.defaultValueText
          : typeof props.defaultValue === "string"
            ? props.defaultValue
            : null;
    if (preferred !== null && preferred.trim() !== "") expressionSource = preferred;
    else rawValue = props.defaultValue ?? "";
  } else if (defaultType === "text") {
    const preferred = typeof props.defaultValueText === "string" && props.defaultValueText.trim() !== ""
      ? props.defaultValueText
      : typeof props.defaultValue === "string"
        ? props.defaultValue
        : null;
    if (preferred !== null) {
      if (host.looksLikeExpression(preferred)) expressionSource = preferred;
      else rawValue = preferred;
    }
  } else {
    const textDefault = typeof props.defaultValueText === "string" && props.defaultValueText.trim() !== "" ? props.defaultValueText : null;
    const valueDefault = props.defaultValue;
    if (typeof valueDefault === "string" && host.looksLikeExpression(valueDefault)) {
      expressionSource = valueDefault;
    } else if (textDefault && (valueDefault === null || valueDefault === undefined || valueDefault === "")) {
      if (host.looksLikeExpression(textDefault)) expressionSource = textDefault;
      else rawValue = textDefault;
    } else {
      rawValue = valueDefault;
    }
  }

  if (expressionSource !== null) {
    const compiled = compileExpression(expressionSource);
    if (compiled.ast) {
      // A bare token, literal or call expression is intended as an expression
      // for defaultValueText; for defaultValue we only use expressions that
      // contain tokens or function calls.
      const isPlainTextDefault =
        explicitMode !== "expression" &&
        defaultType !== "expression" &&
        !props.defaultValueText &&
        defaultType !== "text" &&
        compiled.tokens.length === 0 &&
        compiled.functions.length === 0;
      if (isPlainTextDefault) {
        rawValue = expressionSource;
      } else {
        host.expressionDefaultKeys.add(key);
        try {
          rawValue = evaluateNode(compiled.ast, host.expressionContext(scope));
        } catch (error) {
          host.addDiagnostic({
            code: "default-error",
            fieldKey: descriptor.key,
            message: `Default value expression "${expressionSource}" failed: ${error instanceof Error ? error.message : String(error)}`,
          });
          rawValue = props.defaultValue ?? "";
        }
      }
    } else if (defaultType === "text" && !expressionSource.includes("{")) {
      rawValue = expressionSource;
    } else {
      if (compiled.error) {
        host.addDiagnostic({
          code: "expression-error",
          fieldKey: descriptor.key,
          message: `Default value: ${compiled.error.message}`,
        });
      }
      rawValue = expressionSource;
      malformedExpression = true;
    }
  }

  if (rawValue === undefined || rawValue === null) {
    if (field.type === "checkbox" && !isSingleCheckbox(field)) return [];
    return undefined;
  }
  if (Array.isArray(rawValue)) {
    return normalizeFieldValue(field, [...rawValue]);
  }
  if (typeof rawValue === "string" && rawValue.includes("{") && explicitMode !== "static" && defaultType !== "specific" && !malformedExpression) {
    rawValue = interpolateString(rawValue, (path) => host.resolveToken(path, scope));
  }
  const normalised = normalizeFieldValue(field, rawValue);
  if (field.type === "checkbox" && !isSingleCheckbox(field) && !Array.isArray(normalised)) {
    return normalised === "" || normalised === false ? [] : [canonicaliseChoiceValue(normalised)];
  }
  return normalised;
}
