import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import type { FormRichTextToolbarCommand } from "@crownforms/core";
import { hasHtmlMarkup, sanitizeFormHtml } from "../achieve/sanitize";

export interface RichTextControlConfig {
  editor: "plain" | "wysiwyg";
  toolbar: FormRichTextToolbarCommand[];
  maxLength?: number;
  sanitize: boolean;
}

export interface RichTextControlProps {
  id: string;
  name?: string;
  value: unknown;
  onChange: (value: string) => void;
  disabled?: boolean;
  rows?: number;
  describedBy?: string;
  ariaLabel: string;
  labelId?: string;
  placeholder?: string;
  config: RichTextControlConfig;
}

const TOOLBAR_LABELS: Record<FormRichTextToolbarCommand, string> = {
  bold: "Bold",
  italic: "Italic",
  underline: "Underline",
  bulletList: "Bullet list",
  numberList: "Numbered list",
  clear: "Clear formatting",
};

const TOOLBAR_COMMANDS: Record<FormRichTextToolbarCommand, string> = {
  bold: "bold",
  italic: "italic",
  underline: "underline",
  bulletList: "insertUnorderedList",
  numberList: "insertOrderedList",
  clear: "removeFormat",
};

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function editorHtmlFromValue(value: unknown): string {
  const raw = typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
  if (!raw) return "";
  if (hasHtmlMarkup(raw)) return sanitizeFormHtml(raw);
  return escapeHtml(raw).replace(/\r?\n/g, "<br>");
}

/**
 * Accessible rich-text control. The default `plain` editor is the existing
 * textarea; `wysiwyg` adds a keyboard-accessible formatting toolbar, a
 * sanitised contentEditable value (HTML) and a live sanitised preview. Pasted
 * content is inserted as plain text and values are always sanitised.
 */
export function RichTextControl({
  id,
  name,
  value,
  onChange,
  disabled = false,
  rows = 5,
  describedBy,
  ariaLabel,
  labelId,
  placeholder,
  config,
}: RichTextControlProps) {
  const rawValue = typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const lastAcceptedRef = useRef<string>("");
  const [focused, setFocused] = useState(false);
  const [overLimit, setOverLimit] = useState(false);

  useEffect(() => {
    if (config.editor !== "wysiwyg") return;
    const el = editorRef.current;
    if (!el) return;
    const next = editorHtmlFromValue(value);
    if (overLimit && focused) return;
    if (document.activeElement !== el && el.innerHTML !== next) el.innerHTML = next;
    if (!focused) lastAcceptedRef.current = next;
  }, [value, config.editor, focused, overLimit]);

  if (config.editor !== "wysiwyg") {
    return (
      <textarea
        className="govuk-textarea"
        id={id}
        name={name}
        rows={rows}
        value={rawValue}
        disabled={disabled}
        maxLength={config.maxLength}
        placeholder={placeholder}
        aria-describedby={describedBy}
        aria-label={labelId ? undefined : ariaLabel}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    );
  }

  const sanitizedPreview = sanitizeFormHtml(editorHtmlFromValue(rawValue));
  const updateFromEditor = (): void => {
    const el = editorRef.current;
    if (!el) return;
    const plainText = el.textContent ?? "";
    if (config.maxLength !== undefined && plainText.length > config.maxLength) {
      setOverLimit(true);
      return;
    }
    setOverLimit(false);
    const clean = sanitizeFormHtml(el.innerHTML);
    lastAcceptedRef.current = el.innerHTML;
    onChange(clean);
  };

  const runCommand = (command: FormRichTextToolbarCommand): void => {
    const el = editorRef.current;
    if (!el || disabled) return;
    el.focus();
    const exec = (document as unknown as {
      execCommand?: (name: string, showUi?: boolean, value?: string) => boolean;
    }).execCommand;
    if (typeof exec === "function") {
      try {
        exec.call(document, TOOLBAR_COMMANDS[command], false);
      } catch {
        // Browsers without execCommand keep the editor usable as plain rich text.
      }
    }
    const clean = sanitizeFormHtml(el.innerHTML);
    lastAcceptedRef.current = clean;
    if (editorRef.current && editorRef.current.innerHTML !== clean) {
      editorRef.current.innerHTML = clean;
    }
    onChange(clean);
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>): void => {
    if (disabled) return;
    event.preventDefault();
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (!text) return;
    const el = editorRef.current;
    if (!el) return;
    const exec = (document as unknown as {
      execCommand?: (name: string, showUi?: boolean, value?: string) => boolean;
    }).execCommand;
    let inserted = false;
    if (typeof exec === "function") {
      try {
        inserted = exec.call(document, "insertText", false, text);
      } catch {
        inserted = false;
      }
    }
    if (!inserted) {
      const selection = typeof window !== "undefined" ? window.getSelection() : null;
      if (selection && selection.rangeCount > 0 && el.contains(selection.anchorNode)) {
        const range = selection.getRangeAt(0);
        range.deleteContents();
        const node = document.createTextNode(text);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
      } else {
        el.textContent = `${el.textContent ?? ""}${text}`;
      }
    }
    updateFromEditor();
  };

  return (
    <div className="cf-richtext" data-editor="wysiwyg">
      <div className="cf-richtext__toolbar" role="toolbar" aria-label="Rich text formatting" aria-controls={id}>
        {config.toolbar.map((command) => (
          <button
            key={command}
            type="button"
            className="govuk-button govuk-button--secondary cf-richtext__button"
            aria-label={TOOLBAR_LABELS[command]}
            title={TOOLBAR_LABELS[command]}
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => runCommand(command)}
          >
            {TOOLBAR_LABELS[command]}
          </button>
        ))}
      </div>
      <div
        ref={editorRef}
        id={id}
        className={`govuk-textarea cf-richtext__editor${overLimit ? " govuk-textarea--error" : ""}`}
        role="textbox"
        aria-multiline="true"
        aria-label={labelId ? undefined : ariaLabel}
        aria-labelledby={labelId}
        aria-describedby={[describedBy, overLimit ? `${id}-limit` : undefined].filter(Boolean).join(" ") || undefined}
        aria-readonly={disabled || undefined}
        contentEditable={!disabled}
        suppressContentEditableWarning
        data-placeholder={placeholder}
        onFocus={() => setFocused(true)}
        onInput={updateFromEditor}
        onPaste={handlePaste}
        onBlur={(event) => {
          setFocused(false);
          const el = event.currentTarget;
          const restore = overLimit ? lastAcceptedRef.current : sanitizeFormHtml(el.innerHTML);
          if (el.innerHTML !== restore) el.innerHTML = restore;
          if (overLimit) setOverLimit(false);
          onChange(sanitizeFormHtml(el.innerHTML));
        }}
      />
      {overLimit ? (
        <p className="govuk-error-message" id={`${id}-limit`}>
          <span className="govuk-visually-hidden">Error:</span> You can enter up to {config.maxLength} characters.
        </p>
      ) : config.maxLength !== undefined ? (
        <p className="govuk-hint" id={`${id}-limit`}>
          Maximum {config.maxLength} characters.
        </p>
      ) : null}
      <div className="cf-richtext__preview-wrap">
        <span className="govuk-hint">Preview</span>
        <div
          className="cf-richtext__preview govuk-body"
          aria-label={`${ariaLabel} preview`}
          dangerouslySetInnerHTML={{ __html: sanitizedPreview }}
        />
      </div>
    </div>
  );
}
