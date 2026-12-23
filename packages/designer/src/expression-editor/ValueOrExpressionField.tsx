import { useRef } from "react";
import { Caption1, Input, Textarea, makeStyles, tokens } from "@fluentui/react-components";
import { ExpressionEditor } from "./ExpressionEditor";
import { ExpressionModeSplitButton } from "./ExpressionModeSplitButton";
import type { ExpressionDialect, FormulaToken } from "./types";

export type PropertyValueMode = "static" | "expression";

export interface ValueOrExpressionFieldProps {
  label: string;
  /** Current value in the active mode (plain text for static, expression source for expression). */
  value: string;
  mode: PropertyValueMode;
  onChange: (value: string) => void;
  onModeChange: (mode: PropertyValueMode, value: string) => void;
  tokens: FormulaToken[];
  evaluateToken?: (path: string) => unknown;
  dialect?: ExpressionDialect;
  hint?: string;
  placeholder?: string;
  helpText?: string;
  inputType?: "text" | "number" | "email" | "url" | "date" | "datetime-local" | "time";
  multiline?: boolean;
  rows?: number;
  disabled?: boolean;
  compact?: boolean;
}

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    rowGap: "6px",
    minWidth: 0,
    width: "100%",
  },
  labelRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: "8px",
    rowGap: "4px",
    flexWrap: "wrap",
  },
  label: {
    fontSize: tokens.fontSizeBase300,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground1,
    minWidth: 0,
  },
  hint: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
});

export function toExpressionLiteral(value: string, inputType?: ValueOrExpressionFieldProps["inputType"]): string {
  if (value === "") return "";
  if (inputType === "number" && /^-?(?:\d+\.?\d*|\.\d+)$/.test(value.trim())) return value.trim();
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
  return `'${escaped}'`;
}

export function unquoteExpression(expression: string): { value: string; simple: boolean } {
  const trimmed = expression.trim();
  if (trimmed === "") return { value: "", simple: true };
  if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return { value: trimmed, simple: true };
  const quote = trimmed[0];
  if ((quote === "'" || quote === "\"") && trimmed[trimmed.length - 1] === quote && trimmed.length >= 2) {
    const inner = trimmed.slice(1, -1);
    let output = "";
    let escaped = false;
    for (const char of inner) {
      if (escaped) {
        if (char === "n") output += "\n";
        else if (char === "r") output += "\r";
        else if (char === "t") output += "\t";
        else output += char;
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char === quote) return { value: expression, simple: false };
      output += char;
    }
    if (escaped) output += "\\";
    return { value: output, simple: true };
  }
  return { value: expression, simple: false };
}

/**
 * Shared property editor: static value by default, explicit fx switch to the
 * existing CodeMirror expression editor for formula-capable properties.
 */
export function ValueOrExpressionField({
  label,
  value,
  mode,
  onChange,
  onModeChange,
  tokens,
  evaluateToken,
  dialect = "achieve",
  hint,
  placeholder,
  helpText,
  inputType = "text",
  multiline = false,
  rows = 3,
  disabled = false,
  compact = false,
}: ValueOrExpressionFieldProps) {
  const styles = useStyles();
  const rootRef = useRef<HTMLDivElement>(null);
  const explanation = helpText ?? hint;

  const editExpression = (): void => {
    if (mode === "static") {
      onModeChange("expression", toExpressionLiteral(value, inputType));
      return;
    }
    rootRef.current?.querySelector<HTMLElement>(".cm-content")?.focus();
  };

  const revertToStatic = (): void => {
    const unquoted = unquoteExpression(value);
    if (!unquoted.simple && value.trim() !== "") {
      const proceed =
        typeof window === "undefined" ||
        window.confirm(
          `"${value.trim()}" is a formula, not a simple value. Switching to static mode will keep the formula text as a plain value. Continue?`,
        );
      if (!proceed) return;
    }
    onModeChange("static", unquoted.value);
  };

  return (
    <div className={styles.root} ref={rootRef}>
      <div className={styles.labelRow}>
        <span className={styles.label}>{label}</span>
        <ExpressionModeSplitButton
          label={label}
          active={mode === "expression"}
          onEdit={editExpression}
          onRevert={mode === "expression" ? revertToStatic : undefined}
          disabled={disabled}
        />
      </div>

      {mode === "expression" ? (
        <ExpressionEditor
          label={label}
          hideLabel
          value={value}
          onChange={onChange}
          tokens={tokens}
          evaluateToken={evaluateToken}
          dialect={dialect}
          placeholder={placeholder}
          helpText={explanation}
          showVisualBuilder={false}
          compact={compact}
        />
      ) : multiline ? (
        <Textarea
          aria-label={label}
          value={value}
          rows={rows}
          resize="vertical"
          placeholder={placeholder}
          disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      ) : (
        <Input
          aria-label={label}
          type={inputType}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      )}

      {mode === "static" && explanation ? <Caption1 className={styles.hint}>{explanation}</Caption1> : null}
    </div>
  );
}
