import { AddRegular, DeleteRegular } from "@fluentui/react-icons";
import { Button, Caption1, Input } from "@fluentui/react-components";
import { FluentSelect } from "../FluentSelect";
import { BOOLEAN_OPERATORS, POSTFIX_OPERATORS } from "./achieve";
import { blankGroup, blankOperand, defaultCondition } from "./builder";
import { arityFor, builderOperatorsFor, functionsFor, tokenSyntax } from "./dialects";
import type { ExpressionEditorStyles } from "./styles";
import type {
  BuilderCondition,
  BuilderGroup,
  BuilderOperand,
  ExpressionDialect,
  FormulaToken,
} from "./types";

function OperandEditor({
  operand,
  onChange,
  tokens,
  styles,
  label,
  depth = 0,
  dialect = "achieve",
}: {
  operand: BuilderOperand;
  onChange: (next: BuilderOperand) => void;
  tokens: FormulaToken[];
  styles: ExpressionEditorStyles;
  label: string;
  depth?: number;
  dialect?: ExpressionDialect;
}) {
  const kindOptions: Array<{ value: BuilderOperand["kind"]; text: string }> = [
    { value: "identifier", text: "Identifier (field or token)" },
    { value: "value", text: "Value" },
    { value: "boolean", text: "Boolean literal (true / false)" },
    ...(depth < 4
      ? [
          { value: "function" as const, text: "Function call" },
          { value: "operation" as const, text: "Calculation" },
          { value: "condition" as const, text: "Condition (comparison or group)" },
          { value: "negated" as const, text: "Negated value (not)" },
          ...(dialect === "crown" ? [{ value: "list" as const, text: "List of values" }] : []),
        ]
      : []),
  ];
  const tokenOptions = tokens.map((token) => ({ value: token.path, text: `${token.label} — ${tokenSyntax(token.path, dialect)}` }));
  if (operand.kind === "identifier" && operand.path && !tokenOptions.some((option) => option.value === operand.path)) {
    tokenOptions.unshift({ value: operand.path, text: `${tokenSyntax(operand.path, dialect)} (current)` });
  }
  const functionOptions = functionsFor(dialect).map((fn) => ({
    value: fn.name,
    text: `${fn.name} — ${fn.signature}`,
    description: fn.description,
  }));

  const switchKind = (kind: BuilderOperand["kind"]) => {
    if (kind === operand.kind) return;
    if (kind === "identifier") {
      onChange({ kind: "identifier", path: operand.kind === "identifier" ? operand.path : (tokens[0]?.path ?? "") });
    } else if (kind === "value") {
      onChange({ kind: "value", value: "" });
    } else if (kind === "function") {
      const name = "count";
      const arity = arityFor(name, dialect);
      onChange({ kind: "function", name, args: Array.from({ length: arity.min }, () => blankOperand()) });
    } else if (kind === "operation") {
      onChange({
        kind: "operation",
        operator: "+",
        left: tokens[0] ? { kind: "identifier", path: tokens[0].path } : blankOperand(),
        right: blankOperand(),
      });
    } else if (kind === "condition") {
      onChange({ kind: "condition", expression: defaultCondition(tokens[0]?.path, dialect) });
    } else if (kind === "boolean") {
      onChange({ kind: "boolean", value: "true" });
    } else if (kind === "negated") {
      onChange({ kind: "negated", operand: blankOperand() });
    } else if (kind === "list") {
      onChange({ kind: "list", items: [blankOperand(), blankOperand()] });
    }
  };

  if (operand.kind === "identifier") {
    return (
      <div className={styles.operandBox}>
        <FluentSelect ariaLabel={`${label} type`} value={operand.kind} options={kindOptions} onChange={(kind) => switchKind(kind as BuilderOperand["kind"])} />
        <FluentSelect
          ariaLabel={`${label} identifier`}
          value={operand.path}
          options={tokenOptions}
          placeholder="Select an identifier"
          onChange={(path) => onChange({ kind: "identifier", path })}
        />
      </div>
    );
  }

  if (operand.kind === "value") {
    return (
      <div className={styles.operandBox}>
        <FluentSelect ariaLabel={`${label} type`} value={operand.kind} options={kindOptions} onChange={(kind) => switchKind(kind as BuilderOperand["kind"])} />
        <Input
          aria-label={`${label} value`}
          value={operand.value}
          placeholder="Text, number or true/false"
          onChange={(_event, data) => onChange({ kind: "value", value: data.value })}
        />
      </div>
    );
  }

  if (operand.kind === "boolean") {
    return (
      <div className={styles.operandBox}>
        <FluentSelect ariaLabel={`${label} type`} value={operand.kind} options={kindOptions} onChange={(kind) => switchKind(kind as BuilderOperand["kind"])} />
        <FluentSelect
          ariaLabel={`${label} boolean`}
          value={operand.value}
          options={[
            { value: "true", text: "true" },
            { value: "false", text: "false" },
          ]}
          onChange={(value) => onChange({ kind: "boolean", value: value === "false" ? "false" : "true" })}
        />
      </div>
    );
  }

  if (operand.kind === "negated") {
    return (
      <div className={styles.operandBox}>
        <FluentSelect ariaLabel={`${label} type`} value={operand.kind} options={kindOptions} onChange={(kind) => switchKind(kind as BuilderOperand["kind"])} />
        <div className={styles.argList}>
          <span className={styles.argLabel}>Negated value (not)</span>
          <OperandEditor
            operand={operand.operand}
            onChange={(inner) => onChange({ kind: "negated", operand: inner })}
            tokens={tokens}
            dialect={dialect}
            styles={styles}
            label={`${label} negated value`}
            depth={depth + 1}
          />
        </div>
      </div>
    );
  }

  if (operand.kind === "condition") {
    const resetCondition = () => onChange({ kind: "condition", expression: defaultCondition(tokens[0]?.path, dialect) });
    return (
      <div className={styles.operandBox}>
        <FluentSelect ariaLabel={`${label} type`} value={operand.kind} options={kindOptions} onChange={(kind) => switchKind(kind as BuilderOperand["kind"])} />
        <div className={styles.argList}>
          {operand.expression.kind === "group" ? (
            <GroupEditor
              group={operand.expression}
              depth={depth + 1}
              root={false}
              tokens={tokens}
              dialect={dialect}
              styles={styles}
              onChange={(expression) => onChange({ kind: "condition", expression })}
              onRemove={resetCondition}
            />
          ) : (
            <ConditionEditor
              condition={operand.expression}
              tokens={tokens}
              dialect={dialect}
              styles={styles}
              onChange={(expression) => onChange({ kind: "condition", expression })}
              onRemove={resetCondition}
            />
          )}
        </div>
      </div>
    );
  }

  if (operand.kind === "operation") {
    return (
      <div className={styles.operandBox}>
        <FluentSelect ariaLabel={`${label} type`} value={operand.kind} options={kindOptions} onChange={(kind) => switchKind(kind as BuilderOperand["kind"])} />
        <FluentSelect
          ariaLabel={`${label} calculation operator`}
          value={operand.operator}
          options={[
            { value: "+", text: "+ add" },
            { value: "-", text: "− subtract" },
            { value: "*", text: "× multiply" },
            { value: "/", text: "÷ divide" },
            { value: "%", text: "modulo" },
          ]}
          onChange={(operator) =>
            onChange({ ...operand, operator: operator as "+" | "-" | "*" | "/" | "%" })
          }
        />
        <div className={styles.argList}>
          <div className={styles.argRow}>
            <span className={styles.argLabel}>Left value</span>
            <OperandEditor
              operand={operand.left}
              onChange={(left) => onChange({ ...operand, left })}
              tokens={tokens}
              dialect={dialect}
              styles={styles}
              label={`${label} left value`}
              depth={depth + 1}
            />
          </div>
          <div className={styles.argRow}>
            <span className={styles.argLabel}>Right value</span>
            <OperandEditor
              operand={operand.right}
              onChange={(right) => onChange({ ...operand, right })}
              tokens={tokens}
              dialect={dialect}
              styles={styles}
              label={`${label} right value`}
              depth={depth + 1}
            />
          </div>
        </div>
      </div>
    );
  }

  if (operand.kind === "list") {
    return (
      <div className={styles.operandBox}>
        <FluentSelect ariaLabel={`${label} type`} value={operand.kind} options={kindOptions} onChange={(kind) => switchKind(kind as BuilderOperand["kind"])} />
        <div className={styles.argList}>
          {operand.items.map((item, index) => (
            <div className={styles.argRow} key={index}>
              <div className={styles.argHeader}>
                <span className={styles.argLabel}>Item {index + 1}</span>
                <Button
                  size="small"
                  appearance="transparent"
                  icon={<DeleteRegular />}
                  aria-label={`Remove item ${index + 1} from ${label}`}
                  onClick={() =>
                    onChange({
                      kind: "list",
                      items: operand.items.filter((_item, itemIndex) => itemIndex !== index),
                    })
                  }
                />
              </div>
              <OperandEditor
                operand={item}
                onChange={(next) =>
                  onChange({
                    kind: "list",
                    items: operand.items.map((current, itemIndex) => (itemIndex === index ? next : current)),
                  })
                }
                tokens={tokens}
                dialect={dialect}
                styles={styles}
                label={`${label} item ${index + 1}`}
                depth={depth + 1}
              />
            </div>
          ))}
          <div>
            <Button
              size="small"
              appearance="subtle"
              icon={<AddRegular />}
              onClick={() => onChange({ kind: "list", items: [...operand.items, blankOperand()] })}
            >
              Add item
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const arity = arityFor(operand.name, dialect);
  return (
    <div className={styles.operandBox}>
      <FluentSelect ariaLabel={`${label} type`} value={operand.kind} options={kindOptions} onChange={(kind) => switchKind(kind as BuilderOperand["kind"])} />
      <FluentSelect
        ariaLabel={`${label} function`}
        value={operand.name}
        options={functionOptions}
        onChange={(name) => {
          const nextArity = arityFor(name, dialect);
          const count = Math.max(nextArity.min, Math.min(nextArity.max, operand.args.length || nextArity.min));
          onChange({
            kind: "function",
            name,
            args: Array.from({ length: count }, (_unused, index) => operand.args[index] ?? blankOperand()),
          });
        }}
      />
      <div className={styles.argList}>
        {operand.args.map((argument, index) => (
          <div className={styles.argRow} key={index}>
            <div className={styles.argHeader}>
              <span className={styles.argLabel}>Argument {index + 1}</span>
              {arity.max > arity.min && operand.args.length > arity.min ? (
                <Button
                  size="small"
                  appearance="transparent"
                  icon={<DeleteRegular />}
                  aria-label={`Remove argument ${index + 1} from ${label}`}
                  onClick={() =>
                    onChange({
                      kind: "function",
                      name: operand.name,
                      args: operand.args.filter((_arg, argIndex) => argIndex !== index),
                    })
                  }
                />
              ) : null}
            </div>
            <OperandEditor
              operand={argument}
              onChange={(next) =>
                onChange({
                  kind: "function",
                  name: operand.name,
                  args: operand.args.map((arg, argIndex) => (argIndex === index ? next : arg)),
                })
              }
              tokens={tokens}
              dialect={dialect}
              styles={styles}
              label={`${label} argument ${index + 1}`}
              depth={depth + 1}
            />
          </div>
        ))}
        {arity.max > arity.min && operand.args.length < arity.max ? (
          <div>
            <Button
              size="small"
              appearance="subtle"
              icon={<AddRegular />}
              onClick={() => onChange({ kind: "function", name: operand.name, args: [...operand.args, blankOperand()] })}
            >
              Add argument
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ConditionEditor({
  condition,
  onChange,
  onRemove,
  tokens,
  styles,
  dialect = "achieve",
}: {
  condition: BuilderCondition;
  onChange: (next: BuilderCondition) => void;
  onRemove: () => void;
  tokens: FormulaToken[];
  styles: ExpressionEditorStyles;
  dialect?: ExpressionDialect;
}) {
  const booleanResult = BOOLEAN_OPERATORS.has(condition.operator);
  const postfixResult = dialect === "achieve" && POSTFIX_OPERATORS.has(condition.operator);
  return (
    <div className={styles.conditionBox} data-testid="builder-condition">
      <OperandEditor
        label="Left operand"
        operand={condition.left}
        tokens={tokens}
        dialect={dialect}
        styles={styles}
        onChange={(left) => onChange({ ...condition, left })}
      />
      <FluentSelect
        ariaLabel="Condition operator"
        value={condition.operator}
        options={builderOperatorsFor(dialect).map((operator) => ({
          value: operator.value,
          text: `${operator.label} (${operator.syntax})`,
        }))}
        onChange={(operator) =>
          onChange({
            ...condition,
            operator,
            right:
              BOOLEAN_OPERATORS.has(operator) || (dialect === "achieve" && POSTFIX_OPERATORS.has(operator))
                ? null
                : (condition.right ?? blankOperand()),
          })
        }
      />
      {booleanResult || postfixResult ? (
        <Caption1 className={styles.builderHint}>
          {postfixResult
            ? "This postfix operator tests whether the left operand is empty or non-empty."
            : "The function result itself is the condition. Use “is false” to wrap it in not (…)."}
        </Caption1>
      ) : (
        <OperandEditor
          label="Right operand"
          operand={condition.right ?? blankOperand()}
          tokens={tokens}
          dialect={dialect}
          styles={styles}
          onChange={(right) => onChange({ ...condition, right })}
        />
      )}
      <Button appearance="subtle" icon={<DeleteRegular />} aria-label="Remove condition" onClick={onRemove} />
    </div>
  );
}

export function GroupEditor({
  group,
  depth,
  root,
  onChange,
  onRemove,
  tokens,
  styles,
  dialect = "achieve",
}: {
  group: BuilderGroup;
  depth: number;
  root: boolean;
  onChange: (next: BuilderGroup) => void;
  onRemove?: () => void;
  tokens: FormulaToken[];
  styles: ExpressionEditorStyles;
  dialect?: ExpressionDialect;
}) {
  const firstToken = tokens[0]?.path;
  const conditionChildren = group.mode === "not" ? group.children.slice(0, 1) : group.children;
  return (
    <div
      className={`${styles.groupBox} ${depth > 0 ? styles.groupBoxNested : ""}`}
      data-testid="builder-group"
      data-depth={depth}
      style={{ marginLeft: depth > 0 ? 14 : 0 }}
    >
      <div className={styles.groupHeader}>
        <div className={styles.groupMode}>
          <FluentSelect
            ariaLabel="Group match mode"
            value={group.mode}
            options={[
              { value: "all", text: "All conditions (and)" },
              { value: "any", text: "Any condition (or)" },
              { value: "not", text: "Negated (not)" },
            ]}
            onChange={(mode) => {
              const nextMode = mode as "all" | "any" | "not";
              if (nextMode === "not") {
                onChange({
                  ...group,
                  mode: "not",
                  children: group.children.length > 0 ? [group.children[0]!] : [defaultCondition(firstToken, dialect)],
                });
              } else {
                onChange({ ...group, mode: nextMode });
              }
            }}
          />
        </div>
        {group.mode !== "not" ? (
          <>
            <Button
              size="small"
              appearance="outline"
              icon={<AddRegular />}
              onClick={() => onChange({ ...group, children: [...group.children, defaultCondition(firstToken, dialect)] })}
            >
              Add condition
            </Button>
            <Button
              size="small"
              appearance="outline"
              icon={<AddRegular />}
              onClick={() =>
                onChange({
                  ...group,
                  children: [
                    ...group.children,
                    blankGroup("all", [defaultCondition(firstToken, dialect)]),
                  ],
                })
              }
            >
              Add nested group
            </Button>
          </>
        ) : (
          <Caption1 className={styles.builderHint}>Negates the single condition or nested group below.</Caption1>
        )}
        {!root && onRemove ? (
          <Button size="small" appearance="subtle" icon={<DeleteRegular />} onClick={onRemove}>
            Remove group
          </Button>
        ) : null}
      </div>
      {conditionChildren.length === 0 ? (
        <span className={styles.groupEmpty}>No conditions yet. Use “Add condition” or “Add nested group”.</span>
      ) : (
        <div className={styles.groupChildren}>
          {conditionChildren.map((child) =>
            child.kind === "group" ? (
              <GroupEditor
                key={child.id}
                group={child}
                depth={depth + 1}
                root={false}
                tokens={tokens}
                dialect={dialect}
                styles={styles}
                onChange={(next) =>
                  onChange({ ...group, children: group.children.map((candidate) => (candidate.id === child.id ? next : candidate)) })
                }
                onRemove={() => onChange({ ...group, children: group.children.filter((candidate) => candidate.id !== child.id) })}
              />
            ) : (
              <ConditionEditor
                key={child.id}
                condition={child}
                tokens={tokens}
                dialect={dialect}
                styles={styles}
                onChange={(next) =>
                  onChange({ ...group, children: group.children.map((candidate) => (candidate.id === child.id ? next : candidate)) })
                }
                onRemove={() => onChange({ ...group, children: group.children.filter((candidate) => candidate.id !== child.id) })}
              />
            ),
          )}
        </div>
      )}
    </div>
  );
}
