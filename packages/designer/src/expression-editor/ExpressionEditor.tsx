import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckmarkCircleRegular,
  ErrorCircleRegular,
  LightbulbRegular,
  MathFormulaRegular,
} from "@fluentui/react-icons";
import {
  Badge,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  tokens,
} from "@fluentui/react-components";
import { evaluateCrownFormula, evaluateExpression, type ExpressionNode } from "@crownforms/core";
import { blankGroup, nodeToExpression, parseFormulaForBuilder } from "./builder";
import { CodeEditor, type CodeEditorHandle } from "./CodeEditor";
import { ExpressionModeSplitButton } from "./ExpressionModeSplitButton";
import { arityFor, examplesFor, functionsFor, operatorsFor, tokenSyntax } from "./dialects";
import { compileForDialect, cursorHelpAt, formatEvaluation } from "./parser";
import { useStyles } from "./styles";
import type { ExpressionEditorStyles } from "./styles";
import { GroupEditor } from "./VisualBuilder";
import type {
  BuilderGroup,
  CursorHelp,
  ExpressionDialect,
  ExpressionEditorProps,
  FormulaToken,
} from "./types";

const CONTEXT_KIND_LABELS: Record<CursorHelp["kind"], string> = {
  function: "Function",
  field: "Field",
  operator: "Operator",
  keyword: "Keyword",
  literal: "Value",
  parameter: "Parameter",
};

function SignatureCode({ help, styles }: { help: CursorHelp; styles: ExpressionEditorStyles }) {
  const signature = help.signature;
  if (!signature) return <code className={styles.signatureCode}>{help.detail ?? help.title}</code>;
  if (signature.parameters.length === 0) {
    return <code className={styles.signatureCode}>{signature.signature}</code>;
  }
  return (
    <code className={styles.signatureCode} aria-label={signature.signature}>
      <span>{signature.name}(</span>
      {signature.parameters.map((parameter, index) => (
        <span key={`${parameter.label}-${index}`}>
          {index > 0 ? <span className={styles.signaturePunctuation}>, </span> : null}
          <span
            className={`${styles.parameterChip}${
              index === signature.activeParameter ? ` ${styles.parameterChipActive}` : ""
            }`}
            title={parameter.description}
            aria-current={index === signature.activeParameter ? "true" : undefined}
          >
            {parameter.label}
            {parameter.optional && !parameter.variadic ? "?" : ""}
          </span>
        </span>
      ))}
      <span>)</span>
    </code>
  );
}

function BuilderEditorSurface({
  group,
  onChange,
  tokens,
  dialect,
  styles,
  unsupported,
}: {
  group: BuilderGroup;
  onChange: (group: BuilderGroup) => void;
  tokens: FormulaToken[];
  dialect: ExpressionDialect;
  styles: ExpressionEditorStyles;
  unsupported: boolean;
}) {
  return (
    <>
      {unsupported ? (
        <MessageBar intent="warning">
          <MessageBarBody>
            <MessageBarTitle>This expression uses syntax outside the visual builder</MessageBarTitle>
            The visual builder edits comparisons, nested and/or groups and function calls with identifiers and values.
            The existing expression could not be represented fully. Editing the builder will replace it; cancel to keep
            the original.
          </MessageBarBody>
        </MessageBar>
      ) : null}

      <div className={styles.builderToolbar}>
        <Caption1 className={styles.builderHint}>
          Build nested groups with and/or. Each operand can be an identifier, a value or a function call.
        </Caption1>
      </div>

      <div className={styles.builderScroll} data-testid="builder-scroll">
        <GroupEditor
          group={group}
          depth={0}
          root
          tokens={tokens}
          dialect={dialect}
          styles={styles}
          onChange={onChange}
        />
      </div>

      <Field
        label="Generated expression"
        hint={
          dialect === "crown"
            ? "Outer brackets are added automatically. Numbers are written as numbers; text is quoted."
            : "Text values are wrapped in quotes automatically."
        }
      >
        <Input readOnly aria-label="Generated expression" value={nodeToExpression(group, dialect)} />
      </Field>
      <Caption1 className={styles.builderHint}>
        {dialect === "crown"
          ? "The builder writes Crown Expression, including nested groups and function calls. You can refine it further in the code editor after applying."
          : "The builder writes plain Service Designer syntax, including nested groups and function calls. You can refine it further in the code editor after applying."}
      </Caption1>
    </>
  );
}

/**
 * Mode panel for embedding the visual expression builder alongside the
 * formula editor in a host dialog. Changes are emitted immediately as formula
 * text so switching modes stays on the same draft.
 */
export function VisualExpressionBuilderPanel({
  value,
  tokens,
  dialect = "achieve",
  onChange,
}: {
  label?: string;
  value: string;
  tokens: FormulaToken[];
  dialect?: ExpressionDialect;
  onChange: (value: string) => void;
}) {
  const styles = useStyles();
  const [parsed] = useState(() => parseFormulaForBuilder(value, tokens[0]?.path, dialect));
  const [group, setGroup] = useState<BuilderGroup>(parsed.root);
  return (
    <div className={styles.builderBody}>
      <BuilderEditorSurface
        group={group}
        onChange={(next) => {
          setGroup(next);
          onChange(nodeToExpression(next, dialect));
        }}
        tokens={tokens}
        dialect={dialect}
        styles={styles}
        unsupported={!parsed.supported}
      />
    </div>
  );
}

export function ExpressionEditor({
  label,
  value,
  onChange,
  tokens: tokenList,
  helpText,
  placeholder,
  hideLabel = false,
  evaluateToken,
  dialect = "achieve",
  builderMode = "dialog",
  showVisualBuilder = true,
  compact = false,
}: ExpressionEditorProps) {
  const styles = useStyles();
  const editorRef = useRef<CodeEditorHandle>(null);
  const pendingCaret = useRef<number | null>(null);

  const [cursor, setCursor] = useState(value.length);
  const [helpTab, setHelpTab] = useState<"fields" | "functions" | "operators" | "examples">("fields");

  // Visual builder state
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderRoot, setBuilderRoot] = useState<BuilderGroup>(() => blankGroup());
  const [builderUnsupported, setBuilderUnsupported] = useState(false);

  const compiled = useMemo(() => compileForDialect(value, dialect), [value, dialect]);
  const evaluated = useMemo(() => {
    if (!compiled.ast || !evaluateToken) return null;
    try {
      const result =
        dialect === "crown"
          ? evaluateCrownFormula(value, { resolve: (path) => evaluateToken(path) })
          : evaluateExpression(compiled.ast as ExpressionNode, { resolveToken: evaluateToken });
      return { ok: true as const, value: result };
    } catch (error) {
      return { ok: false as const, message: error instanceof Error ? error.message : String(error) };
    }
  }, [compiled, evaluateToken, dialect, value]);
  const functions = functionsFor(dialect);
  const operators = operatorsFor(dialect);
  const examples = examplesFor(dialect);
  const tokenPaths = useMemo(() => new Set(tokenList.map((token) => token.path)), [tokenList]);

  const contextHelp = useMemo(
    () => cursorHelpAt(value, cursor, dialect, tokenList),
    [value, cursor, dialect, tokenList],
  );
  const contextValue = useMemo(() => {
    if (contextHelp?.kind !== "field" || !contextHelp.path || !evaluateToken) return undefined;
    try {
      return evaluateToken(contextHelp.path);
    } catch {
      return undefined;
    }
  }, [contextHelp, evaluateToken]);
  const activeSignature = contextHelp?.signature;
  const activeParameter =
    activeSignature && activeSignature.activeParameter >= 0
      ? activeSignature.parameters[activeSignature.activeParameter]
      : undefined;
  const contextDescription = contextHelp
    ? [contextHelp.description, activeParameter?.description].filter(Boolean).join(" ")
    : "Move the caret over a field, function or operator for details. Press Ctrl+Space for suggestions.";

  useEffect(() => {
    if (pendingCaret.current === null) return;
    const caret = pendingCaret.current;
    pendingCaret.current = null;
    editorRef.current?.setSelection(caret);
    editorRef.current?.focus();
  }, [value]);

  // Fluent's modal focus trap leaves hidden <i data-tabster-dummy> sentinels in
  // the body after the visual-builder dialog closes; remove them once closed so
  // they are not left as focusable aria-hidden elements.
  useEffect(() => {
    if (builderOpen) return;
    document.querySelectorAll("i[data-tabster-dummy]").forEach((node) => node.remove());
  }, [builderOpen]);

  const insertAtCaret = (snippet: string, caretOffset?: number, openAfterCompletion = false) => {
    editorRef.current?.insert(snippet, { caretOffset, openCompletion: openAfterCompletion });
    editorRef.current?.focus();
  };

  const openBuilder = () => {
    const parsed = parseFormulaForBuilder(value, tokenList[0]?.path, dialect);
    setBuilderRoot(parsed.root);
    setBuilderUnsupported(!parsed.supported);
    setBuilderOpen(true);
  };

  const applyBuilder = () => {
    const next = nodeToExpression(builderRoot, dialect);
    pendingCaret.current = next.length;
    setBuilderOpen(false);
    onChange(next);
  };

  const builderContent = (
    <BuilderEditorSurface
      group={builderRoot}
      onChange={setBuilderRoot}
      tokens={tokenList}
      dialect={dialect}
      styles={styles}
      unsupported={builderUnsupported}
    />
  );

  if (showVisualBuilder && builderOpen && builderMode === "inline") {
    return (
      <div className={styles.inlineBuilder} role="region" aria-label={`${label} visual builder`}>
        <h3 className={styles.inlineBuilderTitle}>Visual expression builder - {label}</h3>
        <div className={styles.builderBody}>{builderContent}</div>
        <div className={styles.inlineBuilderActions}>
          <Button appearance="secondary" onClick={() => setBuilderOpen(false)}>
            Cancel
          </Button>
          <Button appearance="primary" onClick={applyBuilder}>
            Apply expression
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.root}>
      {hideLabel ? null : (
        <div className={styles.labelRow}>
          <span className={styles.label}>{label}</span>
          <div className={styles.labelActions}>
            <ExpressionModeSplitButton
              label={label}
              active
              editLabel={`Edit formula for ${label} with fx`}
              onEdit={() => editorRef.current?.focus()}
            />
            {showVisualBuilder ? (
              <Button
                size="small"
                appearance="subtle"
                icon={<MathFormulaRegular />}
                onClick={openBuilder}
                aria-label={`Open visual builder for ${label}`}
              >
                Visual builder
              </Button>
            ) : null}
          </div>
        </div>
      )}

      <div className={styles.editorWrap}>
        <CodeEditor
          ref={editorRef}
          value={value}
          label={label}
          dialect={dialect}
          tokens={tokenList}
          placeholder={placeholder ?? (dialect === "crown" ? "status == 'open' and amount > 100" : "{field} is 'value'")}
          onChange={onChange}
          onCursorChange={setCursor}
        />
      </div>

      {helpText ? <Caption1 className={styles.hintText}>{helpText}</Caption1> : null}

      <div className={styles.statusRow}>
        {value.trim() === "" ? (
          <Caption1 className={styles.hintText}>Empty expression — leave blank to disable this rule.</Caption1>
        ) : compiled.error ? (
          <>
            <ErrorCircleRegular color={tokens.colorPaletteRedForeground1} />
            <Caption1>{compiled.error.message.replace(/ at position \d+ in ".*"$/, "").replace(/ in ".*"$/, "")}</Caption1>
          </>
        ) : (
          <>
            <CheckmarkCircleRegular color={tokens.colorPaletteGreenForeground1} />
            <Caption1>Valid expression</Caption1>
            {evaluated?.ok ? (
              <Badge appearance="tint" color="informative" size="small">
                Currently: {formatEvaluation(evaluated.value)}
              </Badge>
            ) : null}
          </>
        )}
      </div>

      {compact ? null : (
        <>
      <div className={styles.contextBar} data-testid="expression-context-help">
        <div className={styles.contextHeader}>
          <LightbulbRegular />
          <span className={styles.contextKind}>{contextHelp ? CONTEXT_KIND_LABELS[contextHelp.kind] : "Caret help"}</span>
          {contextHelp ? <code className={styles.contextCode}>{contextHelp.title}</code> : null}
          {contextHelp?.kind === "field" && contextHelp.detail ? (
            <span className={styles.contextMuted}>{contextHelp.detail}</span>
          ) : null}
          {contextHelp?.kind === "field" && contextValue !== undefined ? (
            <Badge appearance="tint" color="informative" size="small">
              Currently: {formatEvaluation(contextValue)}
            </Badge>
          ) : null}
        </div>
        {activeSignature ? (
          <div className={styles.signatureLine}>
            <SignatureCode help={contextHelp!} styles={styles} />
            {activeSignature.activeParameter >= 0 ? (
              <Badge appearance="tint" color="informative" size="small">
                {activeParameter?.variadic
                  ? `Argument ${activeSignature.activeParameter + 1}+`
                  : `Argument ${activeSignature.activeParameter + 1} of ${activeSignature.parameters.length}`}
              </Badge>
            ) : (
              <Badge appearance="outline" color="informative" size="small">
                Signature
              </Badge>
            )}
          </div>
        ) : null}
        <Caption1 className={styles.contextDescription}>{contextDescription}</Caption1>
      </div>

      <div className={styles.helpPanel}>
        <div className={styles.helpHeader}>
          <LightbulbRegular />
          <span>Formula help</span>
          {compiled.ast ? (
            <>
              <Badge size="small" appearance="outline" color="informative">
                {compiled.functions.length} {compiled.functions.length === 1 ? "function" : "functions"}
              </Badge>
              <Badge size="small" appearance="outline" color="informative">
                {compiled.tokens.length} {compiled.tokens.length === 1 ? "token" : "tokens"}
              </Badge>
            </>
          ) : null}
        </div>
        <div role="tablist" aria-label={`${label} formula help`} className={styles.helpTabs}>
          {([["fields", "Fields & tokens"], ["functions", "Functions"], ["operators", "Operators"], ["examples", "Examples"]] as const).map(([value, text]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={helpTab === value}
              className={`${styles.helpTab}${helpTab === value ? ` ${styles.helpTabSelected}` : ""}`}
              onClick={() => setHelpTab(value)}
            >
              {text}
            </button>
          ))}
        </div>

        {helpTab === "fields" ? (
          <div className={styles.helpTokenRow}>
            {tokenList.length === 0 ? (
              <Caption1>No fields are defined in this form yet.</Caption1>
            ) : (
              tokenList.slice(0, 36).map((token) => (
                <Button
                  key={token.path}
                  size="small"
                  appearance="subtle"
                  className={styles.helpItemButton}
                  title={token.label}
                  onClick={() => insertAtCaret(tokenSyntax(token.path, dialect))}
                >
                  {tokenSyntax(token.path, dialect)}
                </Button>
              ))
            )}
          </div>
        ) : null}

        {helpTab === "functions" ? (
          <div className={styles.helpList}>
            {functions.map((fn) => {
              const arity = arityFor(fn.name, dialect);
              return (
                <button
                  key={fn.name}
                  type="button"
                  className={styles.helpFunctionRow}
                  onClick={() =>
                    arity.min === 0
                      ? insertAtCaret(`${fn.name}()`, fn.name.length + 2)
                      : insertAtCaret(`${fn.name}()`, fn.name.length + 1, true)
                  }
                  title={`Insert ${fn.signature}`}
                >
                  <span className={styles.helpCode}>{fn.signature}</span>
                  <Caption1>{fn.description}</Caption1>
                </button>
              );
            })}
          </div>
        ) : null}

        {helpTab === "operators" ? (
          <div className={styles.helpList}>
            {operators.map((operator) => (
              <button
                key={operator.symbol}
                type="button"
                className={styles.helpFunctionRow}
                onClick={() => insertAtCaret(` ${operator.symbol} `)}
                title={`Insert ${operator.symbol}`}
              >
                <span className={styles.helpCode}>{operator.symbol}</span>
                <Caption1>{operator.meaning}</Caption1>
              </button>
            ))}
          </div>
        ) : null}

        {helpTab === "examples" ? (
          <div className={styles.helpList}>
            {examples.map((example) => (
              <button
                key={example}
                type="button"
                className={styles.helpFunctionRow}
                onClick={() => insertAtCaret(example)}
                title="Insert this example at the cursor"
              >
                <span className={styles.helpCode}>{example}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
        </>
      )}

      {showVisualBuilder && builderOpen ? (
        <Dialog open onOpenChange={(_event, data) => setBuilderOpen(data.open)}>
          <DialogSurface className={styles.builderSurface}>
            <DialogBody>
              <DialogTitle>Visual expression builder - {label}</DialogTitle>
              <DialogContent className={styles.builderBody}>{builderContent}</DialogContent>
              <DialogActions>
                <Button appearance="secondary" onClick={() => setBuilderOpen(false)}>
                  Cancel
                </Button>
                <Button appearance="primary" onClick={applyBuilder}>
                  Apply expression
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      ) : null}
    </div>
  );
}

export type {
  BuilderCondition,
  BuilderGroup,
  BuilderNode,
  BuilderOperand,
  ExpressionDialect,
  ExpressionEditorProps,
  FormulaToken,
  ParsedBuilder,
} from "./types";
export { nodeToExpression, parseFormulaForBuilder };
