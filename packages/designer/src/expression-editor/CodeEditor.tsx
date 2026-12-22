import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import {
  autocompletion,
  completionStatus,
  startCompletion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { linter, type Diagnostic } from "@codemirror/lint";
import { Compartment, EditorSelection, EditorState, StateField, type Extension } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  keymap,
  placeholder,
  showTooltip,
  type DecorationSet,
  type Tooltip,
  type ViewUpdate,
} from "@codemirror/view";
import { tokens } from "@fluentui/react-components";
import { crownEditorTheme } from "./cm-theme";
import { highlightRanges } from "./highlight";
import { buildSuggestions, compileForDialect, detectTrigger, signatureHelpAt } from "./parser";
import type { ExpressionDialect, FormulaToken, SignatureInfo, Suggestion } from "./types";

export interface CodeEditorHandle {
  focus(): void;
  blur(): void;
  getSelection(): { start: number; end: number };
  insert(text: string, options?: { caretOffset?: number; openCompletion?: boolean }): void;
  setSelection(position: number): void;
  openCompletion(): void;
}

export interface CodeEditorProps {
  value: string;
  label: string;
  placeholder?: string;
  dialect: ExpressionDialect;
  tokens: FormulaToken[];
  onChange: (value: string) => void;
  onCursorChange?: (cursor: number) => void;
}

function completionType(kind: Suggestion["kind"]): string {
  switch (kind) {
    case "token":
      return "variable";
    case "function":
      return "function";
    case "operator":
      return "keyword";
    case "literal":
      return "constant";
    default:
      return "text";
  }
}

function parameterLabel(parameter: { label: string; optional: boolean; variadic: boolean }): string {
  if (parameter.variadic) return "…";
  return `${parameter.label}${parameter.optional ? "?" : ""}`;
}

function buildInfo(suggestion: Suggestion): HTMLElement {
  const container = document.createElement("div");
  container.className = "cm-cf-info";
  if (suggestion.signature) {
    const signature = document.createElement("code");
    signature.className = "cm-cf-info-signature";
    signature.textContent = suggestion.signature;
    container.appendChild(signature);
  }
  const description = document.createElement("div");
  description.className = "cm-cf-info-description";
  description.textContent = suggestion.description ?? suggestion.detail;
  container.appendChild(description);
  if (suggestion.parameters?.length) {
    const parameterRow = document.createElement("div");
    parameterRow.className = "cm-cf-info-params";
    for (const parameter of suggestion.parameters) {
      const chip = document.createElement("span");
      chip.className = "cm-cf-param";
      chip.textContent = parameter.variadic ? "…" : parameterLabel(parameter);
      if (parameter.description) chip.title = parameter.description;
      parameterRow.appendChild(chip);
    }
    container.appendChild(parameterRow);
  }
  return container;
}

function createHighlightExtension(dialect: ExpressionDialect, tokens: FormulaToken[]): Extension {
  const tokenPaths = new Set(tokens.map((token) => token.path));
  const build = (view: EditorView): DecorationSet => {
    const marks = highlightRanges(view.state.doc.toString(), dialect, tokenPaths).map((range) =>
      Decoration.mark({ class: range.className }).range(range.from, range.to),
    );
    return Decoration.set(marks, true);
  };
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged) this.decorations = build(update.view);
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

function buildSignatureTooltip(help: SignatureInfo, head: number): Tooltip {
  return {
    pos: head,
    above: true,
    strictSide: false,
    create: () => {
      const dom = document.createElement("div");
      dom.className = "cm-cf-signature";
      const code = document.createElement("code");
      code.appendChild(document.createTextNode(`${help.name}(`));
      help.parameters.forEach((parameter, index) => {
        if (index > 0) code.appendChild(document.createTextNode(", "));
        const chip = document.createElement("span");
        chip.className =
          index === help.activeParameter ? "cm-cf-param cm-cf-param-active" : "cm-cf-param";
        chip.textContent = parameterLabel(parameter);
        if (parameter.description) chip.title = parameter.description;
        code.appendChild(chip);
      });
      code.appendChild(document.createTextNode(")"));
      dom.appendChild(code);
      if (help.activeParameter >= 0) {
        const badge = document.createElement("span");
        badge.className = "cm-cf-arg";
        badge.textContent = help.parameters[help.activeParameter]?.variadic
          ? `argument ${help.activeParameter + 1}+`
          : `argument ${help.activeParameter + 1} of ${help.parameters.length}`;
        dom.appendChild(badge);
      }
      return { dom };
    },
  };
}

export const CodeEditor = forwardRef<CodeEditorHandle, CodeEditorProps>(function CodeEditor(props, ref) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const syncingRef = useRef(false);
  const highlightCompartment = useRef(new Compartment()).current;
  const latest = useRef(props);
  latest.current = props;

  useImperativeHandle(
    ref,
    () => ({
      focus: () => viewRef.current?.focus(),
      blur: () => viewRef.current?.contentDOM.blur(),
      getSelection: () => {
        const selection = viewRef.current?.state.selection.main;
        return { start: selection?.from ?? 0, end: selection?.to ?? 0 };
      },
      insert: (text, options = {}) => {
        const view = viewRef.current;
        if (!view) return;
        const selection = view.state.selection.main;
        const caret = selection.from + (options.caretOffset ?? text.length);
        view.dispatch({
          changes: { from: selection.from, to: selection.to, insert: text },
          selection: EditorSelection.cursor(caret),
          userEvent: "input",
        });
        if (options.openCompletion) startCompletion(view);
      },
      setSelection: (position) => {
        const view = viewRef.current;
        if (!view) return;
        const bounded = Math.max(0, Math.min(position, view.state.doc.length));
        view.dispatch({ selection: EditorSelection.cursor(bounded) });
      },
      openCompletion: () => {
        const view = viewRef.current;
        if (view) startCompletion(view);
      },
    }),
    [],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const completionSource = (context: CompletionContext): CompletionResult | null => {
      const { dialect, tokens: formulaTokens } = latest.current;
      const text = context.state.doc.toString();
      const trigger = detectTrigger(text, context.pos, dialect, formulaTokens, {
        allowEmpty: context.explicit,
      });
      if (!trigger) return null;
      const suggestions = buildSuggestions(formulaTokens, trigger, dialect);
      if (suggestions.length === 0) return null;
      return {
        from: trigger.start,
        to: trigger.end,
        filter: false,
        options: suggestions.map((suggestion) => ({
          label: suggestion.label,
          detail: suggestion.detail,
          type: completionType(suggestion.kind),
          info: () => buildInfo(suggestion),
          apply: (view, _completion, from, to) => {
            const insert = suggestion.insert;
            const caret = from + (suggestion.insertCaretOffset ?? insert.length);
            view.dispatch({
              changes: { from, to, insert },
              selection: EditorSelection.cursor(caret),
              userEvent: "input.complete",
            });
            if (suggestion.kind === "function") {
              window.setTimeout(() => {
                if (viewRef.current === view) startCompletion(view);
              }, 0);
            }
          },
        })),
      };
    };

    const lintSource = (view: EditorView): Diagnostic[] => {
      const text = view.state.doc.toString();
      if (!text.trim()) return [];
      const compiled = compileForDialect(text, latest.current.dialect);
      if (!compiled.error) return [];
      const position = Math.max(0, Math.min(compiled.error.position ?? 0, text.length));
      return [
        {
          from: position,
          to: Math.min(text.length, position + 1),
          severity: "error",
          message: compiled.error.message.replace(/ at position \d+ in ".*"$/, ""),
        },
      ];
    };

    const computeSignatureTooltip = (editorState: EditorState): Tooltip | null => {
      const selection = editorState.selection.main;
      if (!selection.empty || completionStatus(editorState) === "active") return null;
      const help = signatureHelpAt(editorState.doc.toString(), selection.head, latest.current.dialect);
      if (!help || help.parameters.length === 0) return null;
      return buildSignatureTooltip(help, selection.head);
    };

    const state = EditorState.create({
      doc: props.value,
      selection: EditorSelection.cursor(props.value.length),
      extensions: [
        crownEditorTheme,
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          "aria-label": `${props.label} formula`,
          "aria-placeholder": props.placeholder ?? "",
          spellcheck: "false",
          autocapitalize: "off",
          autocorrect: "off",
        }),
        placeholder(props.placeholder ?? ""),
        history(),
        keymap.of([
          {
            key: "Mod-Enter",
            run: (view) => {
              view.contentDOM.blur();
              return true;
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        autocompletion({
          override: [completionSource],
          activateOnTyping: true,
          icons: false,
          defaultKeymap: true,
          maxRenderedOptions: 40,
        }),
        linter(lintSource, { delay: 300 }),
        StateField.define<Tooltip | null>({
          create: computeSignatureTooltip,
          update: (_value, transaction) => computeSignatureTooltip(transaction.state),
          provide: (field) => showTooltip.from(field),
        }),
        highlightCompartment.of(createHighlightExtension(props.dialect, props.tokens)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !syncingRef.current) {
            latest.current.onChange(update.state.doc.toString());
          }
          if (update.docChanged || update.selectionSet) {
            latest.current.onCursorChange?.(update.state.selection.main.head);
          }
        }),
        EditorView.baseTheme({
          ".cm-scroller::-webkit-scrollbar": { width: "10px", height: "10px" },
          ".cm-tooltip.cm-cf-signature": { whiteSpace: "normal" },
          ".cm-tooltip .cm-cf-param": { backgroundColor: tokens.colorNeutralBackground2 },
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // The editor is created once; props are read through `latest` and the
    // value-sync effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the editor in step with controlled updates from the host (mode
  // switches, the visual builder, or a rejected/normalised edit).
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === props.value) return;
    const head = view.state.selection.main.head;
    syncingRef.current = true;
    try {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: props.value },
        selection: EditorSelection.cursor(Math.max(0, Math.min(head, props.value.length))),
      });
    } finally {
      syncingRef.current = false;
    }
  }, [props.value]);

  // Re-tokenise when the form's fields or the dialect change.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: highlightCompartment.reconfigure(createHighlightExtension(props.dialect, props.tokens)),
    });
  }, [highlightCompartment, props.dialect, props.tokens]);

  return <div ref={hostRef} className="crown-expression-codemirror" data-testid="expression-editor" />;
});
