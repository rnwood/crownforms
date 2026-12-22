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
import { examplesFor, functionsFor, operatorsFor, tokenSyntax } from "./dialects";
import { highlightExpression } from "./highlight";
import { buildSuggestions, compileForDialect, detectTrigger, formatEvaluation } from "./parser";
import { useStyles } from "./styles";
import type { ExpressionEditorStyles } from "./styles";
import { GroupEditor } from "./VisualBuilder";
import type {
  BuilderGroup,
  ExpressionDialect,
  ExpressionEditorProps,
  FormulaToken,
  Suggestion,
  Trigger,
} from "./types";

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
          : "The builder writes plain AchieveForms syntax, including nested groups and function calls. You can refine it further in the code editor after applying."}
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
  evaluateToken,
  dialect = "achieve",
  builderMode = "dialog",
  showVisualBuilder = true,
}: ExpressionEditorProps) {
  const styles = useStyles();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mirrorRef = useRef<HTMLPreElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const selectionRef = useRef({ start: value.length, end: value.length });
  const blurTimer = useRef<number | null>(null);

  const [trigger, setTrigger] = useState<Trigger | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [helpTab, setHelpTab] = useState<"fields" | "functions" | "operators" | "examples">("fields");

  // Visual builder state
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderRoot, setBuilderRoot] = useState<BuilderGroup>(() => blankGroup());
  const [builderUnsupported, setBuilderUnsupported] = useState(false);

  const suggestions = useMemo(() => buildSuggestions(tokenList, trigger, dialect), [tokenList, trigger, dialect]);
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

  useEffect(() => {
    if (pendingCaret.current !== null) {
      const caret = pendingCaret.current;
      pendingCaret.current = null;
      const textarea = textareaRef.current;
      if (textarea) {
        textarea.focus();
        textarea.setSelectionRange(caret, caret);
        selectionRef.current = { start: caret, end: caret };
        syncScroll();
      }
    }
  }, [value]);

  useEffect(() => {
    setActiveIndex(0);
  }, [trigger?.kind, trigger?.start, trigger?.query]);

  useEffect(
    () => () => {
      if (blurTimer.current !== null) window.clearTimeout(blurTimer.current);
    },
    [],
  );

  // Fluent's modal focus trap leaves hidden <i data-tabster-dummy> sentinels in
  // the body after the visual-builder dialog closes; remove them once closed so
  // they are not left as focusable aria-hidden elements.
  useEffect(() => {
    if (builderOpen) return;
    document.querySelectorAll("i[data-tabster-dummy]").forEach((node) => node.remove());
  }, [builderOpen]);

  const syncScroll = () => {
    const textarea = textareaRef.current;
    const mirror = mirrorRef.current;
    if (!textarea || !mirror) return;
    mirror.scrollTop = textarea.scrollTop;
    mirror.scrollLeft = textarea.scrollLeft;
  };

  const updateAutocomplete = (nextValue: string, cursor: number) => {
    const textarea = textareaRef.current;
    if (textarea && document.activeElement === textarea) {
      setTrigger(detectTrigger(nextValue, cursor, dialect));
    }
  };

  const handleValueChange = (nextValue: string, cursor: number, options: { openAutocomplete?: boolean } = {}) => {
    selectionRef.current = { start: cursor, end: cursor };
    onChange(nextValue);
    if (options.openAutocomplete === false) setTrigger(null);
    else window.setTimeout(() => updateAutocomplete(nextValue, cursor), 0);
  };

  const replaceRange = (start: number, end: number, insert: string, focus = true) => {
    const nextValue = value.slice(0, start) + insert + value.slice(end);
    const caret = start + insert.length;
    pendingCaret.current = focus ? caret : null;
    selectionRef.current = { start: caret, end: caret };
    setTrigger(null);
    onChange(nextValue);
  };

  const acceptSuggestion = (suggestion: Suggestion) => {
    if (!trigger) return;
    replaceRange(trigger.start, trigger.end, suggestion.insert);
  };

  const insertAtCaret = (snippet: string) => {
    const textarea = textareaRef.current;
    const start = textarea ? textarea.selectionStart : selectionRef.current.start;
    const end = textarea ? textarea.selectionEnd : selectionRef.current.end;
    const boundedStart = Math.max(0, Math.min(start, value.length));
    const boundedEnd = Math.max(boundedStart, Math.min(end, value.length));
    replaceRange(boundedStart, boundedEnd, snippet);
  };

  const handleScroll = () => syncScroll();
  const handleSelect = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const cursor = textarea.selectionStart;
    selectionRef.current = { start: textarea.selectionStart, end: textarea.selectionEnd };
    if (document.activeElement === textarea) setTrigger(detectTrigger(textarea.value, cursor, dialect));
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((index) => (index + 1) % suggestions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((index) => (index - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        acceptSuggestion(suggestions[activeIndex] ?? suggestions[0]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setTrigger(null);
        return;
      }
    }
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      setTrigger(null);
      (event.currentTarget as HTMLTextAreaElement).blur();
    }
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
    setTrigger(null);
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
      <div className={styles.labelRow}>
        <span className={styles.label}>{label}</span>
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

      <div className={styles.editorWrap}>
        <div className={styles.editorSurface}>
          <pre ref={mirrorRef} className={styles.mirror} aria-hidden="true">
            {highlightExpression(value, dialect, tokenPaths)}
          </pre>
          <textarea
            ref={textareaRef}
            className={styles.textarea}
            aria-label={`${label} formula`}
            value={value}
            placeholder={dialect === "crown" ? "status == 'open' and amount > 100" : "{field} is 'value'"}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            wrap="soft"
            onChange={(event) => {
              const nextValue = event.currentTarget.value;
              const cursor = event.currentTarget.selectionStart ?? nextValue.length;
              handleValueChange(nextValue, cursor);
            }}
            onKeyDown={handleKeyDown}
            onKeyUp={handleSelect}
            onClick={handleSelect}
            onSelect={handleSelect}
            onScroll={handleScroll}
            onBlur={() => {
              const textarea = textareaRef.current;
              if (textarea) selectionRef.current = { start: textarea.selectionStart, end: textarea.selectionEnd };
              blurTimer.current = window.setTimeout(() => setTrigger(null), 150);
            }}
            onFocus={() => {
              if (blurTimer.current !== null) window.clearTimeout(blurTimer.current);
            }}
          />
        </div>
        {suggestions.length > 0 ? (
          <div className={styles.autocomplete} role="listbox" aria-label={`${label} suggestions`}>
            {suggestions.map((suggestion, index) => (
              <button
                key={suggestion.id}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                className={`${styles.autocompleteItem} ${index === activeIndex ? styles.autocompleteItemActive : ""}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  acceptSuggestion(suggestion);
                }}
                onMouseEnter={() => setActiveIndex(index)}
              >
                <span className={styles.autocompleteMain}>
                  <span className={styles.autocompleteLabel}>{suggestion.label}</span>
                  <span className={styles.autocompleteDetail}>{suggestion.detail}</span>
                </span>
                <Badge size="small" appearance="tint" color={suggestion.kind === "operator" ? "informative" : "brand"}>
                  {suggestion.kind}
                </Badge>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {helpText ? <Caption1 className={styles.hintText}>{helpText}</Caption1> : null}

      <div className={styles.statusRow}>
        {value.trim() === "" ? (
          <Caption1 className={styles.hintText}>Empty expression — leave blank to disable this rule.</Caption1>
        ) : compiled.error ? (
          <>
            <ErrorCircleRegular color={tokens.colorPaletteRedForeground1} />
            <Caption1>{compiled.error.message.replace(/ in ".*"$/, "")}</Caption1>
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
            {functions.map((fn) => (
              <button
                key={fn.name}
                type="button"
                className={styles.helpFunctionRow}
                onClick={() => insertAtCaret(`${fn.name}(`)}
                title={`Insert ${fn.signature}`}
              >
                <span className={styles.helpCode}>{fn.signature}</span>
                <Caption1>{fn.description}</Caption1>
              </button>
            ))}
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
