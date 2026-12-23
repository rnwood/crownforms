import { useRef } from "react";
import { Caption1, Switch, makeStyles, tokens } from "@fluentui/react-components";
import { ExpressionEditor } from "./ExpressionEditor";
import { ExpressionModeSplitButton } from "./ExpressionModeSplitButton";
import type { ExpressionDialect, FormulaToken } from "./types";
import type { PropertyValueMode } from "./ValueOrExpressionField";

/**
 * How a combined switch/expression property maps to its expression value:
 * - "boolean": expression true requires/reads-only the field.
 * - "visibleWhen": expression is a display condition (shown when true), so
 *   the static "Initially hidden" switch is the inverse.
 */
export type SwitchExpressionSemantics = "boolean" | "visibleWhen";

export interface SwitchOrExpressionFieldProps {
  label: string;
  /** Static switch value. */
  checked: boolean;
  mode: PropertyValueMode;
  /** Condition/expression source. May hold an existing legacy condition in static mode. */
  value: string;
  tokens: FormulaToken[];
  evaluateToken?: (path: string) => unknown;
  dialect?: ExpressionDialect;
  semantics?: SwitchExpressionSemantics;
  hint?: string;
  placeholder?: string;
  helpText?: string;
  disabled?: boolean;
  compact?: boolean;
  onCheckedChange: (checked: boolean) => void;
  onExpressionChange: (value: string) => void;
  onModeChange: (mode: PropertyValueMode, next: { checked: boolean; expression: string }) => void;
}

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    rowGap: "6px",
    minWidth: 0,
    width: "100%",
  },
  row: {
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

export function isSimpleSwitchExpression(expression: string): boolean {
  const trimmed = expression.trim();
  return trimmed === "" || /^(true|false)$/i.test(trimmed);
}

export function switchToExpressionValue(
  checked: boolean,
  semantics: SwitchExpressionSemantics = "boolean",
): string {
  if (semantics === "visibleWhen") return checked ? "false" : "true";
  return checked ? "true" : "false";
}

export function expressionToSwitchValue(
  expression: string,
  semantics: SwitchExpressionSemantics = "boolean",
): boolean {
  const normalized = expression.trim().toLowerCase();
  const literal = normalized === "true" ? true : normalized === "false" ? false : null;
  if (literal === null) return false;
  if (semantics === "visibleWhen") return !literal;
  return literal;
}

/**
 * Combined boolean/condition property control: a static switch by default,
 * with an fx button to replace it with an expression condition for the same
 * property instead of exposing a separate switch and condition card.
 */
export function SwitchOrExpressionField({
  label,
  checked,
  mode,
  value,
  tokens,
  evaluateToken,
  dialect = "achieve",
  semantics = "boolean",
  hint,
  placeholder,
  helpText,
  disabled = false,
  compact = false,
  onCheckedChange,
  onExpressionChange,
  onModeChange,
}: SwitchOrExpressionFieldProps) {
  const styles = useStyles();
  const rootRef = useRef<HTMLDivElement>(null);
  const explanation = helpText ?? hint;

  const editExpression = (): void => {
    if (mode === "expression") {
      rootRef.current?.querySelector<HTMLElement>(".cm-content")?.focus();
      return;
    }
    const existing = value.trim();
    onModeChange("expression", {
      checked: false,
      expression: existing !== "" ? value : switchToExpressionValue(checked, semantics),
    });
  };

  const revertToStatic = (): void => {
    if (!isSimpleSwitchExpression(value)) {
      const proceed =
        typeof window === "undefined" ||
        window.confirm(
          `"${value.trim()}" is a formula, not a simple true/false value. Switching to a static switch will discard it. Continue?`,
        );
      if (!proceed) return;
    }
    onModeChange("static", {
      checked: expressionToSwitchValue(value, semantics),
      expression: "",
    });
  };

  return (
    <div className={styles.root} ref={rootRef}>
      <div className={styles.row}>
        {mode === "static" ? (
          <Switch
            label={label}
            checked={checked}
            disabled={disabled}
            onChange={(_event, data) => onCheckedChange(data.checked)}
          />
        ) : (
          <span className={styles.label}>{label}</span>
        )}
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
          onChange={onExpressionChange}
          tokens={tokens}
          evaluateToken={evaluateToken}
          dialect={dialect}
          placeholder={placeholder}
          helpText={explanation}
          showVisualBuilder={false}
          compact={compact}
        />
      ) : explanation ? (
        <Caption1 className={styles.hint}>{explanation}</Caption1>
      ) : null}
    </div>
  );
}
