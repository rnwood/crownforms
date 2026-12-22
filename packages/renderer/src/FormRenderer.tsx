import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  FormEngine,
  type ChoiceView,
  type EngineOptions,
  type FieldView,
  type FormEngine as FormEngineType,
  type FormSnapshot,
  type LookupAdapter,
  type RendererMode,
  type SectionView,
  type SubmissionResult,
  type SubmitContext,
  type ValidationError,
} from "@crownforms/core";
import sanitizeHtml from "sanitize-html";
import type { FormTree } from "@crownforms/core";
import { GovUkErrorSummary, GovUkPanel, GovUkSummaryList, type GovUkSummaryRow } from "./components/GovUkComponents";
import { GovUkPage, type GovUkPageProps } from "./layout/GovUkPage";

const OTHER_VALUE = "Other";
const OTHER_KEY_SUFFIX = "__other";

const GENERIC_REQUIRED_MESSAGES = new Set([
  "This field is required",
  "This Field Is Required",
  "This information is required",
  "This Information Is Required",
]);

function findFieldByKey(sections: SectionView[], key: string): FieldView | undefined {
  for (const section of sections) {
    for (const field of section.fields) {
      if (field.key === key) return field;
      if (field.instances) {
        for (const instance of field.instances) {
          const found = findFieldByKey(instance.sections, key);
          if (found) return found;
        }
      }
    }
  }
  return undefined;
}

/**
 * GDS error summary links should identify the question. AchieveForms often
 * supplies only the generic "This field is required", so prefix the visible
 * field label in that case while leaving bespoke messages untouched.
 */
function errorSummaryText(error: ValidationError, snapshot: FormSnapshot): string {
  if (!GENERIC_REQUIRED_MESSAGES.has(error.message)) return error.message;
  const field = findFieldByKey(snapshot.sections, error.key);
  if (!field || !field.label) return error.message;
  return `${field.label}: ${error.message}`;
}

function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

function safeSourceClasses(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .split(/\s+/)
    .filter((token) => /^[A-Za-z][A-Za-z0-9_-]*$/.test(token))
    .join(" ");
}

function describedBy(...values: Array<string | false | null | undefined>): string | undefined {
  const joined = values.filter(Boolean).join(" ");
  return joined || undefined;
}

function hintId(field: FieldView): string {
  return `${field.domId}-hint`;
}

function errorId(field: FieldView): string {
  return `${field.domId}-error`;
}

function countInfoId(field: FieldView): string {
  return `${field.domId}-count-info`;
}

function stringValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function numericWidth(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    const parsed = Number(value);
    return parsed > 0 ? parsed : null;
  }
  return null;
}

function gdsInputWidth(value: unknown): string {
  const width = numericWidth(value);
  if (width === null) return "";
  if (width <= 2) return "govuk-input--width-2";
  if (width <= 3) return "govuk-input--width-3";
  if (width <= 4) return "govuk-input--width-4";
  if (width <= 5) return "govuk-input--width-5";
  if (width <= 10) return "govuk-input--width-10";
  if (width <= 20) return "govuk-input--width-20";
  if (width <= 30) return "govuk-input--width-30";
  return "";
}

function sourceClass(field: FieldView, key: "outerClass" | "labelClass" | "inputClass"): string {
  return safeSourceClasses(field.props[key]);
}

function inputModeForType(type: string): "text" | "numeric" | "decimal" | undefined {
  if (type === "number") return "decimal";
  if (type === "date" || type === "datetime" || type === "time") return "numeric";
  return undefined;
}

export interface RenderMapContext {
  field: FieldView;
  engine: FormEngine;
  mode: RendererMode;
  setValue: (value: unknown) => void;
}

export interface CrownFormProps {
  tree: FormTree;
  /**
   * Options passed to the core engine. Memoise this object (or omit it) to
   * avoid rebuilding form state on every render.
   */
  engineOptions?: Omit<EngineOptions, "onChange" | "mode">;
  /** GDS-first rendering (default) or source-layout compatibility rendering. */
  mode?: RendererMode;
  /** Render the full GOV.UK page chrome. Defaults to true. */
  chrome?: boolean;
  /** Props for the default GOV.UK page chrome. */
  page?: Partial<Omit<GovUkPageProps, "children">>;
  /**
   * Optional handler for the final submission. Without it, CrownForms does not
   * send any data anywhere; it completes locally and returns the payload.
   */
  onSubmit?: (context: SubmitContext) => Promise<SubmissionResult | void> | SubmissionResult | void;
  onSubmitted?: (context: SubmitContext, result: SubmissionResult) => void;
  /** Called for `button` action fields; lookup buttons without onAction call runLookup. */
  onAction?: (action: string, field: FieldView, engine: FormEngine) => void;
  /** Replace the accessible GDS coordinate fallback for map fields. */
  renderMap?: (context: RenderMapContext) => ReactNode;
  wizard?: boolean;
  showSummary?: boolean;
  backHref?: string;
  onRestart?: () => void;
  /** Receive the live engine instance (for custom inspectors or integrations). Use a stable callback. */
  onEngineCreated?: (engine: FormEngine) => void;
  /** Optional content rendered above the form (inside main). */
  beforeForm?: ReactNode;
  /** Optional content rendered after the form (inside main), including on the confirmation stage. */
  afterForm?: ReactNode;
  className?: string;
}

export interface FormRendererProps extends CrownFormProps {
  /** Optional external engine. When provided, `tree`/`engineOptions` are ignored. */
  engine?: FormEngine;
}

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    ...sanitizeHtml.defaults.allowedTags,
    "img",
    "figure",
    "figcaption",
    "details",
    "summary",
    "span",
    "div",
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "th",
    "td",
    "caption",
    "colgroup",
    "col",
    "h1",
    "h2",
  ],
  allowedAttributes: {
    a: ["href", "title", "target", "rel"],
    img: ["src", "alt", "title", "width", "height"],
    th: ["scope", "colspan", "rowspan"],
    td: ["colspan", "rowspan"],
    col: ["span"],
    colgroup: ["span"],
  },
  allowedSchemes: ["http", "https", "mailto", "tel"],
  allowProtocolRelative: false,
  transformTags: {
    a: (tagName, attribs) => {
      const next = { ...attribs };
      if (next.target && next.target !== "_self") next.rel = "noopener noreferrer";
      return { tagName, attribs: next };
    },
  },
};

export function sanitizeFormHtml(html: unknown): string {
  if (typeof html !== "string" || html.trim() === "") return "";
  return sanitizeHtml(html, SANITIZE_OPTIONS);
}

function interpolateLabelForDisplay(label: string): string {
  return label;
}

function FieldMessage({ field }: { field: FieldView }) {
  if (!field.hint) return null;
  return (
    <div className="govuk-hint" id={hintId(field)}>
      {field.hint}
    </div>
  );
}

function FieldError({ field }: { field: FieldView }) {
  if (!field.error) return null;
  return (
    <p className="govuk-error-message" id={errorId(field)}>
      <span className="govuk-visually-hidden">Error:</span> {field.error}
    </p>
  );
}

function FieldLabel({
  field,
  htmlFor,
  asLegend = false,
  hidden,
  legendSize = "m",
  mode,
}: {
  field: FieldView;
  htmlFor?: string;
  asLegend?: boolean;
  hidden?: boolean;
  legendSize?: "s" | "m" | "l" | "xl";
  mode: RendererMode;
}) {
  const visualHidden = hidden || field.props.labelPosition === "hideLabel";
  const compat = mode === "compatibility" ? sourceClass(field, "labelClass") : "";
  if (asLegend) {
    return (
      <legend className={cx(`govuk-fieldset__legend govuk-fieldset__legend--${legendSize}`, visualHidden && "govuk-visually-hidden", compat)}>
        {field.label}
      </legend>
    );
  }
  return (
    <label className={cx("govuk-label", visualHidden && "govuk-visually-hidden", compat)} htmlFor={htmlFor}>
      {field.label}
    </label>
  );
}

function useFieldAria(field: FieldView, extra?: string | false | null): string | undefined {
  return describedBy(field.hint && hintId(field), field.error && errorId(field), extra);
}

interface ControlProps {
  field: FieldView;
  engine: FormEngine;
  mode: RendererMode;
  renderMap?: (context: RenderMapContext) => ReactNode;
  onAction?: CrownFormProps["onAction"];
  headingLevel?: number;
}

/* -------------------------------------------------------------------------- */
/* Text, textarea, rich text, number, autoLookup                              */
/* -------------------------------------------------------------------------- */

function TextControl({
  field,
  engine,
  mode,
  textarea = false,
  richText = false,
}: {
  field: FieldView;
  engine: FormEngine;
  mode: RendererMode;
  textarea?: boolean;
  richText?: boolean;
}) {
  const readOnly = field.readOnly || field.type === "autoLookup";
  const value = stringValue(field.value);
  const labelFor = textarea ? field.domId : field.domId;
  const maxLength = Number(field.props.maximumLength);
  const hasMaxLength = Number.isFinite(maxLength) && maxLength > 0;
  const useCharacterCount = textarea && (field.props.lengthCount === true || field.props.lengthCount === "true");
  const number = field.type === "number";
  const prefix = stringValue(field.props.prefix);
  const suffix = stringValue(field.props.suffix);
  const widthClass = !textarea && !richText ? gdsInputWidth(field.props.width) : "";
  const errorClass = field.error ? (textarea ? "govuk-textarea--error" : "govuk-input--error") : "";
  const compatInput = mode === "compatibility" ? sourceClass(field, "inputClass") : "";
  const fieldOuter = mode === "compatibility" ? sourceClass(field, "outerClass") : "";
  const countText = useCharacterCount && hasMaxLength
    ? Number(value.length) > maxLength
      ? `You have ${value.length - maxLength} characters too many`
      : `You have ${Math.max(0, maxLength - value.length)} characters remaining`
    : null;
  const aria = useFieldAria(field, useCharacterCount && hasMaxLength ? countInfoId(field) : undefined);

  const handleChange = (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    engine.setValue(field.key, event.currentTarget.value);
  };

  const input = textarea ? (
    <div className={cx(useCharacterCount && hasMaxLength && "govuk-character-count")}>
      <textarea
        className={cx("govuk-textarea", errorClass, compatInput)}
        id={field.domId}
        name={field.dataName}
        rows={richText ? 7 : 5}
        value={value}
        onChange={handleChange}
        onBlur={() => engine.touch(field.key)}
        readOnly={readOnly}
        aria-describedby={aria}
        aria-invalid={field.error ? true : undefined}
        maxLength={hasMaxLength && !useCharacterCount ? maxLength : undefined}
      />
      {countText ? (
        <div className="govuk-character-count__message" id={countInfoId(field)} aria-live="polite">
          {countText}
        </div>
      ) : null}
    </div>
  ) : (
    <div className={cx((prefix || suffix) && "govuk-input__wrapper")}>
      {prefix ? (
        <div className="govuk-input__prefix" aria-hidden="true">
          {prefix}
        </div>
      ) : null}
      <input
        className={cx("govuk-input", widthClass, errorClass, compatInput)}
        id={field.domId}
        name={field.dataName}
        type="text"
        inputMode={inputModeForType(field.type)}
        value={value}
        onChange={handleChange}
        onBlur={() => engine.touch(field.key)}
        readOnly={readOnly}
        aria-describedby={aria}
        aria-invalid={field.error ? true : undefined}
        maxLength={hasMaxLength ? maxLength : undefined}
        autoComplete="off"
      />
      {suffix ? (
        <div className="govuk-input__suffix" aria-hidden="true">
          {suffix}
        </div>
      ) : null}
    </div>
  );

  return (
    <div
      className={cx(
        "govuk-form-group",
        field.error && "govuk-form-group--error",
        mode === "compatibility" && field.props.labelPosition === "alignLeft" && "cf-compat-label-inline",
        fieldOuter,
      )}
      id={`${field.domId}-group`}
    >
      <FieldLabel field={field} htmlFor={textarea ? labelFor : field.domId} mode={mode} />
      <FieldMessage field={field} />
      <FieldError field={field} />
      {input}
      {field.type === "autoLookup" ? (
        <p className="govuk-hint govuk-!-margin-top-2">
          {field.lookupStatus === "loading"
            ? "Looking up this value…"
            : field.lookupStatus === "error"
              ? "We could not look up this value. Check it and try again."
              : "This value is filled in automatically where a lookup is available."}
        </p>
      ) : null}
    </div>
  );
}

function NumberControl(props: ControlProps) {
  return <TextControl {...props} />;
}

/* -------------------------------------------------------------------------- */
/* Choice helpers                                                             */
/* -------------------------------------------------------------------------- */

function withOtherChoice(field: FieldView): { choices: ChoiceView[]; showOther: boolean } {
  const allowOther = field.props.allowOther === true || field.props.allowOther === "true";
  if (!allowOther) return { choices: field.choices, showOther: false };
  const hasOther = field.choices.some((choice) => choice.value === OTHER_VALUE);
  return {
    choices: hasOther ? field.choices : [...field.choices, { label: "Other", value: OTHER_VALUE }],
    showOther: true,
  };
}

function OtherConditional({
  field,
  engine,
  idPrefix,
}: {
  field: FieldView;
  engine: FormEngine;
  idPrefix: string;
}) {
  const otherKey = `${field.key}${OTHER_KEY_SUFFIX}`;
  const value = stringValue(engine.getValue(otherKey));
  const inputId = `${idPrefix}-other`;
  return (
    <div className="govuk-radios__conditional cf-other-conditional" id={`${idPrefix}-conditional`}>
      <div className="govuk-form-group">
        <label className="govuk-label" htmlFor={inputId}>
          Enter other details
        </label>
        <input
          className="govuk-input"
          id={inputId}
          name={`${field.dataName}${OTHER_KEY_SUFFIX}`}
          type="text"
          value={value}
          readOnly={field.readOnly}
          onChange={(event) => engine.setValue(otherKey, event.currentTarget.value)}
          onBlur={() => engine.touch(field.key)}
        />
      </div>
    </div>
  );
}

function LookupNotice({ field }: { field: FieldView }) {
  if (field.lookupStatus === "loading") {
    return (
      <p className="govuk-hint" role="status">
        Loading options…
      </p>
    );
  }
  if (field.lookupStatus === "error") {
    return (
      <p className="govuk-error-message" role="alert">
        <span className="govuk-visually-hidden">Error:</span> We could not load options.{" "}
        {field.lookupError ? `(${field.lookupError})` : ""}
      </p>
    );
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Radios and checkboxes                                                      */
/* -------------------------------------------------------------------------- */

function RadioField({ field, engine, mode }: ControlProps) {
  const { choices, showOther } = withOtherChoice(field);
  const selected = stringValue(field.value);
  const inline = field.props.displayStyle === "horizontal";
  const legendHidden = field.props.labelPosition === "hideLabel";
  const aria = useFieldAria(field);
  const name = field.dataName;

  return (
    <div
      className={cx(
        "govuk-form-group",
        field.error && "govuk-form-group--error",
        mode === "compatibility" && sourceClass(field, "outerClass"),
      )}
      id={`${field.domId}-group`}
    >
      <fieldset className="govuk-fieldset" aria-describedby={aria}>
        <FieldLabel field={field} asLegend hidden={legendHidden} mode={mode} />
        <FieldMessage field={field} />
        <FieldError field={field} />
        <LookupNotice field={field} />
        <div className={cx("govuk-radios", inline && "govuk-radios--inline")} data-module="govuk-radios">
          {choices.length === 0 && field.lookupStatus !== "loading" ? (
            <p className="govuk-body">No options are available.</p>
          ) : null}
          {choices.map((choice, index) => {
            const inputId = `${field.domId}-${index + 1}`;
            const checked = selected === choice.value;
            return (
              <div className="govuk-radios__item" key={choice.value || `choice-${index}`}>
                <input
                  className={cx("govuk-radios__input", mode === "compatibility" && sourceClass(field, "inputClass"))}
                  id={inputId}
                  name={name}
                  type="radio"
                  value={choice.value}
                  checked={checked}
                  disabled={field.readOnly}
                  onChange={() => engine.setValue(field.key, choice.value, { touch: true })}
                  onBlur={() => engine.touch(field.key)}
                />
                <label className="govuk-label govuk-radios__label" htmlFor={inputId}>
                  {choice.label}
                </label>
                {showOther && choice.value === OTHER_VALUE && checked ? (
                  <OtherConditional field={field} engine={engine} idPrefix={inputId} />
                ) : null}
              </div>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}

function CheckboxField({ field, engine, mode }: ControlProps) {
  const single = field.choices.length === 1 && !(field.props.allowOther === true || field.props.allowOther === "true");
  if (single) return <SingleCheckboxField field={field} engine={engine} mode={mode} />;

  const { choices, showOther } = withOtherChoice(field);
  const selected = Array.isArray(field.value) ? field.value.map(String) : [];
  const legendHidden = field.props.labelPosition === "hideLabel";
  const aria = useFieldAria(field);

  const toggle = (choiceValue: string, checked: boolean) => {
    const next = new Set(selected);
    if (checked) next.add(choiceValue);
    else next.delete(choiceValue);
    engine.setValue(field.key, [...next], { touch: true });
  };

  return (
    <div
      className={cx(
        "govuk-form-group",
        field.error && "govuk-form-group--error",
        mode === "compatibility" && sourceClass(field, "outerClass"),
      )}
      id={`${field.domId}-group`}
    >
      <fieldset className="govuk-fieldset" aria-describedby={aria}>
        <FieldLabel field={field} asLegend hidden={legendHidden} mode={mode} />
        <FieldMessage field={field} />
        <FieldError field={field} />
        <LookupNotice field={field} />
        <div className="govuk-checkboxes" data-module="govuk-checkboxes">
          {choices.length === 0 && field.lookupStatus !== "loading" ? (
            <p className="govuk-body">No options are available.</p>
          ) : null}
          {choices.map((choice, index) => {
            const inputId = `${field.domId}-${index + 1}`;
            const checked = selected.includes(choice.value);
            return (
              <div className="govuk-checkboxes__item" key={choice.value || `choice-${index}`}>
                <input
                  className={cx("govuk-checkboxes__input", mode === "compatibility" && sourceClass(field, "inputClass"))}
                  id={inputId}
                  name={nameForCheckbox(field)}
                  type="checkbox"
                  value={choice.value}
                  checked={checked}
                  disabled={field.readOnly}
                  onChange={(event) => toggle(choice.value, event.currentTarget.checked)}
                  onBlur={() => engine.touch(field.key)}
                />
                <label className="govuk-label govuk-checkboxes__label" htmlFor={inputId}>
                  {choice.label}
                </label>
                {showOther && choice.value === OTHER_VALUE && checked ? (
                  <OtherConditional field={field} engine={engine} idPrefix={inputId} />
                ) : null}
              </div>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}

function nameForCheckbox(field: FieldView): string {
  return field.dataName;
}

function SingleCheckboxField({ field, engine, mode }: ControlProps) {
  const choice = field.choices[0];
  const checked = field.value === true;
  const labelMatchesChoice = choice && choice.label.trim().toLowerCase() === field.label.trim().toLowerCase();
  const legendHidden = labelMatchesChoice || field.props.labelPosition === "hideLabel";
  const aria = useFieldAria(field);
  return (
    <div
      className={cx(
        "govuk-form-group",
        field.error && "govuk-form-group--error",
        mode === "compatibility" && sourceClass(field, "outerClass"),
      )}
      id={`${field.domId}-group`}
    >
      <fieldset className="govuk-fieldset" aria-describedby={aria}>
        {!legendHidden ? <FieldLabel field={field} asLegend mode={mode} /> : null}
        {legendHidden ? (
          <legend className="govuk-fieldset__legend govuk-visually-hidden">{field.label}</legend>
        ) : null}
        <FieldMessage field={field} />
        <FieldError field={field} />
        <div className="govuk-checkboxes" data-module="govuk-checkboxes">
          <div className="govuk-checkboxes__item">
            <input
              className="govuk-checkboxes__input"
              id={field.domId}
              name={field.dataName}
              type="checkbox"
              checked={checked}
              disabled={field.readOnly}
              onChange={(event) => engine.setValue(field.key, event.currentTarget.checked, { touch: true })}
              onBlur={() => engine.touch(field.key)}
              aria-describedby={aria}
            />
            <label className="govuk-label govuk-checkboxes__label" htmlFor={field.domId}>
              {legendHidden ? field.label : (choice?.label ?? field.label)}
            </label>
          </div>
        </div>
      </fieldset>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Select                                                                     */
/* -------------------------------------------------------------------------- */

function SelectField({ field, engine, mode }: ControlProps) {
  const multiple = field.props.allowMultiple === true || field.props.allowMultiple === "true";
  const selectedValues = Array.isArray(field.value) ? field.value.map(String) : [];
  const widthClass = gdsInputWidth(field.props.width);
  const placeholder = typeof field.props.selectLabel === "string" && field.props.selectLabel.trim() !== ""
    ? field.props.selectLabel
    : "Select an option";
  const aria = useFieldAria(field);
  const compatInput = mode === "compatibility" ? sourceClass(field, "inputClass") : "";
  const outer = mode === "compatibility" ? sourceClass(field, "outerClass") : "";
  const showEmpty = !field.props.disableEmptyValue && !multiple;

  const handleChange = (event: ChangeEvent<HTMLSelectElement>) => {
    if (multiple) {
      engine.setValue(field.key, Array.from(event.currentTarget.selectedOptions).map((option) => option.value), { touch: true });
    } else {
      engine.setValue(field.key, event.currentTarget.value, { touch: true });
    }
  };

  return (
    <div
      className={cx(
        "govuk-form-group",
        field.error && "govuk-form-group--error",
        mode === "compatibility" && field.props.labelPosition === "alignLeft" && "cf-compat-label-inline",
        outer,
      )}
      id={`${field.domId}-group`}
    >
      <FieldLabel field={field} htmlFor={field.domId} mode={mode} />
      <FieldMessage field={field} />
      <FieldError field={field} />
      <LookupNotice field={field} />
      <select
        className={cx("govuk-select", field.error && "govuk-select--error", widthClass, compatInput)}
        id={field.domId}
        name={field.dataName}
        multiple={multiple || undefined}
        value={multiple ? selectedValues : stringValue(field.value)}
        onChange={handleChange}
        onBlur={() => engine.touch(field.key)}
        disabled={field.readOnly}
        aria-describedby={aria}
        aria-invalid={field.error ? true : undefined}
      >
        {showEmpty ? <option value="">{placeholder}</option> : null}
        {!showEmpty && !multiple && !field.choices.some((choice) => choice.value === stringValue(field.value)) ? (
          <option value="">{placeholder}</option>
        ) : null}
        {field.choices.map((choice, index) => (
          <option key={choice.value || `option-${index}`} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Date, datetime and time inputs                                             */
/* -------------------------------------------------------------------------- */

interface DateParts {
  day: string;
  month: string;
  year: string;
}

function splitDateValue(raw: unknown): DateParts {
  const text = stringValue(raw).trim();
  if (!text) return { day: "", month: "", year: "" };
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return { day: iso[3]!, month: iso[2]!, year: iso[1]! };
  const uk = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(text);
  if (uk) return { day: uk[1]!.padStart(2, "0"), month: uk[2]!.padStart(2, "0"), year: uk[3]! };
  const partial = /^(\d{0,2})\/(\d{0,2})\/(\d{0,4})/.exec(text);
  if (partial) return { day: partial[1] ?? "", month: partial[2] ?? "", year: partial[3] ?? "" };
  return { day: "", month: "", year: "" };
}

function joinDateParts(parts: DateParts): string {
  const day = parts.day.replace(/\D/g, "").slice(0, 2);
  const month = parts.month.replace(/\D/g, "").slice(0, 2);
  const year = parts.year.replace(/\D/g, "").slice(0, 4);
  if (!day && !month && !year) return "";
  if (/^\d{1,2}$/.test(day) && /^\d{1,2}$/.test(month) && year.length === 4) {
    return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  }
  return `${day}/${month}/${year}`;
}

interface TimeParts {
  hour: string;
  minute: string;
  second: string;
}

function splitTimeValue(raw: unknown, withSeconds = false): TimeParts {
  const text = stringValue(raw);
  const timePart = text.includes("T") ? text.slice(text.indexOf("T") + 1) : text;
  const match = /^(\d{1,2}):(\d{0,2})(?::(\d{0,2}))?/.exec(timePart.trim());
  if (!match) return { hour: "", minute: "", second: "" };
  return { hour: match[1]!.padStart(2, "0"), minute: match[2] ?? "", second: withSeconds ? (match[3] ?? "") : "" };
}

function joinTimeParts(parts: TimeParts, withSeconds = false): string {
  const hour = parts.hour.replace(/\D/g, "").slice(0, 2);
  const minute = parts.minute.replace(/\D/g, "").slice(0, 2);
  const second = parts.second.replace(/\D/g, "").slice(0, 2);
  if (!hour && !minute && !second) return "";
  if (/^\d{1,2}$/.test(hour) && /^\d{1,2}$/.test(minute) && (!withSeconds || /^\d{1,2}$/.test(second))) {
    const paddedHour = hour.padStart(2, "0");
    const paddedMinute = minute.padStart(2, "0");
    return withSeconds ? `${paddedHour}:${paddedMinute}:${second.padStart(2, "0")}` : `${paddedHour}:${paddedMinute}`;
  }
  return withSeconds ? `${hour}:${minute}:${second}` : `${hour}:${minute}`;
}

function DateInputGroup({
  field,
  engine,
  mode,
}: {
  field: FieldView;
  engine: FormEngine;
  mode: RendererMode;
}) {
  const [parts, setParts] = useState<DateParts>(() => splitDateValue(field.value));
  const lastCommitted = useRef<string>(stringValue(field.value));

  useEffect(() => {
    const incoming = stringValue(field.value);
    if (incoming !== lastCommitted.current) {
      lastCommitted.current = incoming;
      setParts(splitDateValue(incoming));
    }
  }, [field.value]);

  const update = (next: DateParts) => {
    setParts(next);
    const joined = joinDateParts(next);
    lastCommitted.current = joined;
    engine.setValue(field.key, joined);
  };

  const aria = useFieldAria(field);
  const errorClass = field.error ? "govuk-input--error" : "";
  const legendHidden = field.props.labelPosition === "hideLabel";
  return (
    <div
      className={cx(
        "govuk-form-group",
        field.error && "govuk-form-group--error",
        mode === "compatibility" && sourceClass(field, "outerClass"),
      )}
      id={`${field.domId}-group`}
    >
      <fieldset className="govuk-fieldset" role="group" aria-describedby={aria}>
        <FieldLabel field={field} asLegend hidden={legendHidden} mode={mode} />
        <FieldMessage field={field} />
        <FieldError field={field} />
        <div className="govuk-date-input" id={field.domId}>
          <div className="govuk-date-input__item">
            <div className="govuk-form-group">
              <label className="govuk-label govuk-date-input__label" htmlFor={`${field.domId}-day`}>
                Day
              </label>
              <input
                className={cx("govuk-input govuk-date-input__input govuk-input--width-2", errorClass)}
                id={`${field.domId}-day`}
                name={`${field.dataName}-day`}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={2}
                value={parts.day}
                readOnly={field.readOnly}
                aria-describedby={aria}
                aria-invalid={field.error ? true : undefined}
                onChange={(event) => update({ ...parts, day: event.currentTarget.value.replace(/\D/g, "").slice(0, 2) })}
                onBlur={() => engine.touch(field.key)}
              />
            </div>
          </div>
          <div className="govuk-date-input__item">
            <div className="govuk-form-group">
              <label className="govuk-label govuk-date-input__label" htmlFor={`${field.domId}-month`}>
                Month
              </label>
              <input
                className={cx("govuk-input govuk-date-input__input govuk-input--width-2", errorClass)}
                id={`${field.domId}-month`}
                name={`${field.dataName}-month`}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={2}
                value={parts.month}
                readOnly={field.readOnly}
                aria-describedby={aria}
                aria-invalid={field.error ? true : undefined}
                onChange={(event) => update({ ...parts, month: event.currentTarget.value.replace(/\D/g, "").slice(0, 2) })}
                onBlur={() => engine.touch(field.key)}
              />
            </div>
          </div>
          <div className="govuk-date-input__item">
            <div className="govuk-form-group">
              <label className="govuk-label govuk-date-input__label" htmlFor={`${field.domId}-year`}>
                Year
              </label>
              <input
                className={cx("govuk-input govuk-date-input__input govuk-input--width-4", errorClass)}
                id={`${field.domId}-year`}
                name={`${field.dataName}-year`}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={4}
                value={parts.year}
                readOnly={field.readOnly}
                aria-describedby={aria}
                aria-invalid={field.error ? true : undefined}
                onChange={(event) => update({ ...parts, year: event.currentTarget.value.replace(/\D/g, "").slice(0, 4) })}
                onBlur={() => engine.touch(field.key)}
              />
            </div>
          </div>
        </div>
      </fieldset>
    </div>
  );
}

function TimeInputGroup({
  field,
  engine,
  mode,
  withSeconds = false,
  includeDate = false,
}: {
  field: FieldView;
  engine: FormEngine;
  mode: RendererMode;
  withSeconds?: boolean;
  includeDate?: boolean;
}) {
  const showSeconds = withSeconds || field.props.showSeconds === true || field.props.showSeconds === "true";
  const [dateParts, setDateParts] = useState<DateParts>(() => splitDateValue(field.value));
  const [timeParts, setTimeParts] = useState<TimeParts>(() => splitTimeValue(field.value, showSeconds));
  const lastCommitted = useRef<string>(stringValue(field.value));

  useEffect(() => {
    const incoming = stringValue(field.value);
    if (incoming !== lastCommitted.current) {
      lastCommitted.current = incoming;
      setDateParts(splitDateValue(incoming));
      setTimeParts(splitTimeValue(incoming, showSeconds));
    }
  }, [field.value, showSeconds]);

  const timeString = joinTimeParts(timeParts, showSeconds);
  const commit = (nextDate: DateParts, nextTime: TimeParts) => {
    const dateString = includeDate ? joinDateParts(nextDate) : "";
    let nextValue: string;
    if (includeDate) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateString) && /^\d{2}:\d{2}(?::\d{2})?$/.test(joinTimeParts(nextTime, showSeconds))) {
        nextValue = `${dateString}T${joinTimeParts(nextTime, showSeconds)}`;
      } else if (!dateString && !joinTimeParts(nextTime, showSeconds)) {
        nextValue = "";
      } else {
        nextValue = `${dateString} ${joinTimeParts(nextTime, showSeconds)}`.trim();
      }
    } else {
      nextValue = joinTimeParts(nextTime, showSeconds);
    }
    lastCommitted.current = nextValue;
    engine.setValue(field.key, nextValue);
  };

  const aria = useFieldAria(field);
  const errorClass = field.error ? "govuk-input--error" : "";
  const legendHidden = field.props.labelPosition === "hideLabel";

  const timeFields = (
    <>
      <div className="govuk-date-input__item">
        <div className="govuk-form-group">
          <label className="govuk-label govuk-date-input__label" htmlFor={`${field.domId}-hour`}>
            Hour
          </label>
          <input
            className={cx("govuk-input govuk-date-input__input govuk-input--width-2", errorClass)}
            id={`${field.domId}-hour`}
            name={`${field.dataName}-hour`}
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={2}
            value={timeParts.hour}
            readOnly={field.readOnly}
            aria-describedby={aria}
            aria-invalid={field.error ? true : undefined}
            onChange={(event) => {
              const next = { ...timeParts, hour: event.currentTarget.value.replace(/\D/g, "").slice(0, 2) };
              setTimeParts(next);
              commit(dateParts, next);
            }}
            onBlur={() => engine.touch(field.key)}
          />
        </div>
      </div>
      <div className="govuk-date-input__item">
        <div className="govuk-form-group">
          <label className="govuk-label govuk-date-input__label" htmlFor={`${field.domId}-minute`}>
            Minute
          </label>
          <input
            className={cx("govuk-input govuk-date-input__input govuk-input--width-2", errorClass)}
            id={`${field.domId}-minute`}
            name={`${field.dataName}-minute`}
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={2}
            value={timeParts.minute}
            readOnly={field.readOnly}
            aria-describedby={aria}
            aria-invalid={field.error ? true : undefined}
            onChange={(event) => {
              const next = { ...timeParts, minute: event.currentTarget.value.replace(/\D/g, "").slice(0, 2) };
              setTimeParts(next);
              commit(dateParts, next);
            }}
            onBlur={() => engine.touch(field.key)}
          />
        </div>
      </div>
      {showSeconds ? (
        <div className="govuk-date-input__item">
          <div className="govuk-form-group">
            <label className="govuk-label govuk-date-input__label" htmlFor={`${field.domId}-second`}>
              Second
            </label>
            <input
              className={cx("govuk-input govuk-date-input__input govuk-input--width-2", errorClass)}
              id={`${field.domId}-second`}
              name={`${field.dataName}-second`}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={2}
              value={timeParts.second}
              readOnly={field.readOnly}
              aria-describedby={aria}
              aria-invalid={field.error ? true : undefined}
              onChange={(event) => {
                const next = { ...timeParts, second: event.currentTarget.value.replace(/\D/g, "").slice(0, 2) };
                setTimeParts(next);
                commit(dateParts, next);
              }}
              onBlur={() => engine.touch(field.key)}
            />
          </div>
        </div>
      ) : null}
    </>
  );

  return (
    <div
      className={cx(
        "govuk-form-group",
        field.error && "govuk-form-group--error",
        mode === "compatibility" && sourceClass(field, "outerClass"),
      )}
      id={`${field.domId}-group`}
    >
      <fieldset className="govuk-fieldset" role="group" aria-describedby={aria}>
        <FieldLabel field={field} asLegend hidden={legendHidden} mode={mode} />
        <FieldMessage field={field} />
        <FieldError field={field} />
        <div className="govuk-date-input" id={field.domId}>
          {includeDate ? (
            <>
              <div className="govuk-date-input__item">
                <div className="govuk-form-group">
                  <label className="govuk-label govuk-date-input__label" htmlFor={`${field.domId}-day`}>
                    Day
                  </label>
                  <input
                    className={cx("govuk-input govuk-date-input__input govuk-input--width-2", errorClass)}
                    id={`${field.domId}-day`}
                    name={`${field.dataName}-day`}
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={2}
                    value={dateParts.day}
                    readOnly={field.readOnly}
                    aria-describedby={aria}
                    aria-invalid={field.error ? true : undefined}
                    onChange={(event) => {
                      const next = { ...dateParts, day: event.currentTarget.value.replace(/\D/g, "").slice(0, 2) };
                      setDateParts(next);
                      commit(next, timeParts);
                    }}
                    onBlur={() => engine.touch(field.key)}
                  />
                </div>
              </div>
              <div className="govuk-date-input__item">
                <div className="govuk-form-group">
                  <label className="govuk-label govuk-date-input__label" htmlFor={`${field.domId}-month`}>
                    Month
                  </label>
                  <input
                    className={cx("govuk-input govuk-date-input__input govuk-input--width-2", errorClass)}
                    id={`${field.domId}-month`}
                    name={`${field.dataName}-month`}
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={2}
                    value={dateParts.month}
                    readOnly={field.readOnly}
                    aria-describedby={aria}
                    aria-invalid={field.error ? true : undefined}
                    onChange={(event) => {
                      const next = { ...dateParts, month: event.currentTarget.value.replace(/\D/g, "").slice(0, 2) };
                      setDateParts(next);
                      commit(next, timeParts);
                    }}
                    onBlur={() => engine.touch(field.key)}
                  />
                </div>
              </div>
              <div className="govuk-date-input__item">
                <div className="govuk-form-group">
                  <label className="govuk-label govuk-date-input__label" htmlFor={`${field.domId}-year`}>
                    Year
                  </label>
                  <input
                    className={cx("govuk-input govuk-date-input__input govuk-input--width-4", errorClass)}
                    id={`${field.domId}-year`}
                    name={`${field.dataName}-year`}
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={4}
                    value={dateParts.year}
                    readOnly={field.readOnly}
                    aria-describedby={aria}
                    aria-invalid={field.error ? true : undefined}
                    onChange={(event) => {
                      const next = { ...dateParts, year: event.currentTarget.value.replace(/\D/g, "").slice(0, 4) };
                      setDateParts(next);
                      commit(next, timeParts);
                    }}
                    onBlur={() => engine.touch(field.key)}
                  />
                </div>
              </div>
            </>
          ) : null}
          {timeFields}
        </div>
      </fieldset>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* File upload                                                                */
/* -------------------------------------------------------------------------- */

function UploadField({ field, engine, mode }: ControlProps) {
  const files = Array.isArray(field.value) ? (field.value as File[]) : [];
  const extensions = [
    ...(Array.isArray(field.props.fileType) ? field.props.fileType : []),
    ...(typeof field.props.otherExtensions === "string" && field.props.otherExtensions.trim()
      ? field.props.otherExtensions.split(/[,\s]+/).filter(Boolean)
      : []),
  ];
  const maxCount = Number(field.props.maximumNumberOfFiles);
  const multiple = (Number.isFinite(maxCount) && maxCount > 1) || field.props.allowMultiple === true || field.props.allowMultiple === "true";
  const aria = useFieldAria(field);

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.currentTarget.files ?? []);
    engine.setValue(field.key, selected, { touch: true });
  };

  const remove = (index: number) => {
    engine.setValue(
      field.key,
      files.filter((_file, fileIndex) => fileIndex !== index),
    );
  };

  return (
    <div
      className={cx(
        "govuk-form-group",
        field.error && "govuk-form-group--error",
        mode === "compatibility" && sourceClass(field, "outerClass"),
      )}
      id={`${field.domId}-group`}
    >
      <FieldLabel field={field} htmlFor={field.domId} mode={mode} />
      <FieldMessage field={field} />
      <FieldError field={field} />
      {field.props.fileTypeHelpText ? (
        <p className="govuk-hint">{interpolateLabelForDisplay(stringValue(field.props.fileTypeHelpText))}</p>
      ) : null}
      <input
        className={cx("govuk-file-upload", field.error && "govuk-file-upload--error")}
        id={field.domId}
        name={field.dataName}
        type="file"
        multiple={multiple || undefined}
        accept={extensions.length > 0 ? extensions.join(",") : undefined}
        disabled={field.readOnly}
        onChange={handleChange}
        aria-describedby={aria}
        aria-invalid={field.error ? true : undefined}
      />
      {files.length > 0 ? (
        <ul className="govuk-list govuk-!-margin-top-3 cf-upload-list">
          {files.map((file, index) => (
            <li key={`${file.name}-${file.size}-${index}`}>
              <span>{file.name}</span>{" "}
              {!field.readOnly ? (
                <button
                  type="button"
                  className="govuk-link cf-link-button"
                  onClick={() => remove(index)}
                  aria-label={`Remove ${file.name}`}
                >
                  Remove{" "}
                  <span className="govuk-visually-hidden"> {file.name}</span>
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Content, dividers and buttons                                              */
/* -------------------------------------------------------------------------- */

function ContentField({ field, mode }: { field: FieldView; mode: RendererMode }) {
  const html = useMemo(() => sanitizeFormHtml(field.props.content), [field.props.content]);
  const isStatic = field.type === "staticText";
  return (
    <div
      className={cx(
        "cf-content",
        isStatic && "govuk-body",
        mode === "compatibility" && sourceClass(field, "outerClass"),
      )}
      id={field.domId}
      data-field-type={field.type}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function LineField() {
  return <hr className="govuk-section-break govuk-section-break--l govuk-section-break--visible" />;
}

function ButtonField({ field, engine, onAction }: ControlProps) {
  const text = stringValue(field.props.buttonText) || field.label;
  const action = stringValue(field.props.action);
  const lookupId = stringValue(field.props.lookup);
  const handleClick = () => {
    if (onAction) onAction(action, field, engine);
    else if (lookupId) void engine.runLookup(field.key);
  };
  return (
    <div className="govuk-form-group" id={`${field.domId}-group`}>
      <button
        type="button"
        className="govuk-button govuk-button--secondary"
        data-module="govuk-button"
        id={field.domId}
        onClick={handleClick}
        disabled={field.readOnly}
      >
        {text}
      </button>
      {field.lookupStatus === "error" ? (
        <p className="govuk-error-message" role="alert">
          <span className="govuk-visually-hidden">Error:</span> The lookup could not be completed. Try again.
        </p>
      ) : null}
    </div>
  );
}

function MapFallbackField({ field, engine, mode, renderMap }: ControlProps) {
  if (renderMap) {
    return <>{renderMap({ field, engine, mode, setValue: (value) => engine.setValue(field.key, value) })}</>;
  }
  const isMultiple = field.type === "mapMultiple";
  const value = stringValue(field.value);
  const aria = useFieldAria(field);
  return (
    <div
      className={cx("govuk-form-group", field.error && "govuk-form-group--error")}
      id={`${field.domId}-group`}
    >
      <FieldLabel field={field} htmlFor={field.domId} mode={mode} />
      <FieldMessage field={field} />
      <FieldError field={field} />
      <div className="govuk-inset-text">
        The interactive map is not included in this view. Enter coordinates as latitude, longitude.
      </div>
      {isMultiple ? (
        <textarea
          className={cx("govuk-textarea", field.error && "govuk-textarea--error")}
          id={field.domId}
          name={field.dataName}
          rows={4}
          value={value}
          readOnly={field.readOnly}
          aria-describedby={aria}
          onChange={(event) => engine.setValue(field.key, event.currentTarget.value)}
          onBlur={() => engine.touch(field.key)}
        />
      ) : (
        <input
          className={cx("govuk-input govuk-input--width-20", field.error && "govuk-input--error")}
          id={field.domId}
          name={field.dataName}
          type="text"
          value={value}
          readOnly={field.readOnly}
          aria-describedby={aria}
          onChange={(event) => engine.setValue(field.key, event.currentTarget.value)}
          onBlur={() => engine.touch(field.key)}
        />
      )}
    </div>
  );
}

function UnsupportedField({ field, mode }: { field: FieldView; mode: RendererMode }) {
  return (
    <div className="govuk-form-group" id={`${field.domId}-group`}>
      <div className="govuk-inset-text">
        <strong>{field.label}</strong> uses the field type <code>{field.type}</code>, which this version of CrownForms
        cannot render. The field is shown here so nothing is silently omitted.
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Subforms                                                                   */
/* -------------------------------------------------------------------------- */

function SubformField({
  field,
  engine,
  mode,
  renderMap,
  onAction,
  headingLevel = 2,
}: ControlProps) {
  const headingTag = `h${Math.min(Math.max(headingLevel, 2), 6)}` as "h2" | "h3" | "h4" | "h5" | "h6";
  const HeadingTag = headingTag;
  if (field.missingSubform) {
    return (
      <div className="govuk-form-group" id={`${field.domId}-group`}>
        <div className="govuk-warning-text">
          <span className="govuk-warning-text__icon" aria-hidden="true">
            !
          </span>
          <strong className="govuk-warning-text__text">
            <span className="govuk-visually-hidden">Warning</span>
            {field.label} is not available because subform <code>{field.missingSubform}</code> was not supplied.
          </strong>
        </div>
      </div>
    );
  }
  const instances = field.instances ?? [];
  const repeatable = field.repeatable === true;
  const headingId = `${field.domId}-heading`;
  const hideHeading = field.props.labelPosition === "hideLabel";

  return (
    <div className={cx("cf-subform", mode === "compatibility" && sourceClass(field, "outerClass"))} id={`${field.domId}-group`}>
      {field.error ? (
        <div className="govuk-form-group govuk-form-group--error">
          <p className="govuk-error-message" id={errorId(field)}>
            <span className="govuk-visually-hidden">Error:</span> {field.error}
          </p>
        </div>
      ) : null}
      {!hideHeading ? (
        <HeadingTag className={cx(repeatable ? "govuk-heading-m" : "govuk-heading-s", "cf-subform__heading")} id={headingId}>
          {field.label}
        </HeadingTag>
      ) : null}
      <div role="group" aria-labelledby={hideHeading ? undefined : headingId} aria-label={hideHeading ? field.label : undefined}>
        {instances.length === 0 && repeatable ? (
          <p className="govuk-body">No {field.label.toLowerCase()} have been added yet.</p>
        ) : null}
        {instances.map((instance, index) => {
          const instanceHeadingId = `${field.domId}-instance-${instance.id || "single"}-heading`;
          const InstanceHeading = `h${Math.min(Math.max(headingLevel + 1, 3), 6)}` as "h3" | "h4" | "h5" | "h6";
          return (
            <section
              className={cx("cf-subform__instance", repeatable && "cf-repeat-instance")}
              key={instance.id || "single"}
              aria-labelledby={repeatable ? instanceHeadingId : undefined}
            >
              {repeatable ? (
                <div className="cf-repeat-instance__header">
                  <InstanceHeading className="govuk-heading-s" id={instanceHeadingId}>
                    {field.label} {index + 1}
                  </InstanceHeading>
                  {field.canRemove ? (
                    <button
                      type="button"
                      className="govuk-link cf-link-button"
                      onClick={() => engine.removeInstance(field.key, instance.id)}
                    >
                      Remove{" "}
                      <span className="govuk-visually-hidden"> {field.label} {index + 1}</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
              {instance.sections
                .filter((section) => section.visible)
                .map((section) => (
                  <SubformSection
                    key={section.key}
                    section={section}
                    engine={engine}
                    mode={mode}
                    renderMap={renderMap}
                    onAction={onAction}
                    headingLevel={Math.min(headingLevel + (repeatable ? 2 : 1), 6)}
                  />
                ))}
            </section>
          );
        })}
      </div>
      {repeatable && field.canAdd ? (
        <button
          type="button"
          className="govuk-button govuk-button--secondary"
          data-module="govuk-button"
          onClick={() => engine.addInstance(field.key)}
        >
          {stringValue(field.props.buttonText) || `Add another ${field.label.toLowerCase()}`}
        </button>
      ) : null}
    </div>
  );
}

function SubformSection({
  section,
  engine,
  mode,
  renderMap,
  onAction,
  headingLevel,
}: {
  section: SectionView;
  engine: FormEngine;
  mode: RendererMode;
  renderMap?: (context: RenderMapContext) => ReactNode;
  onAction?: CrownFormProps["onAction"];
  headingLevel: number;
}) {
  const HeadingTag = `h${Math.min(Math.max(headingLevel, 3), 6)}` as "h3" | "h4" | "h5" | "h6";
  const showTitle = section.title.trim() !== "" && !/^section\s*\d+$/i.test(section.title.trim());
  return (
    <div className="cf-subform-section">
      {showTitle ? <HeadingTag className="govuk-heading-s">{section.title}</HeadingTag> : null}
      {section.error ? (
        <div className="govuk-form-group govuk-form-group--error" id={section.errorDomId}>
          <p className="govuk-error-message">
            <span className="govuk-visually-hidden">Error:</span> {section.error}
          </p>
        </div>
      ) : null}
      {section.fields
        .filter((child) => child.visible)
        .map((child) => (
          <FieldRenderer
            key={child.key}
            field={child}
            engine={engine}
            mode={mode}
            renderMap={renderMap}
            onAction={onAction}
            headingLevel={headingLevel + 1}
          />
        ))}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Dispatcher                                                                 */
/* -------------------------------------------------------------------------- */

export function FieldRenderer(props: ControlProps) {
  const { field, mode } = props;
  if (!field.visible) return null;
  switch (field.type) {
    case "text":
      return <TextControl {...props} />;
    case "textarea":
      return <TextControl {...props} textarea />;
    case "richText":
      return <TextControl {...props} textarea richText />;
    case "number":
      return <NumberControl {...props} />;
    case "autoLookup":
      // Automatic lookups are engine plumbing, not a question shown to users.
      return null;
    case "radio":
      return <RadioField {...props} />;
    case "checkbox":
      return <CheckboxField {...props} />;
    case "select":
      return <SelectField {...props} />;
    case "date":
      return <DateInputGroup field={field} engine={props.engine} mode={mode} />;
    case "datetime":
      return <TimeInputGroup field={field} engine={props.engine} mode={mode} includeDate />;
    case "time":
      return <TimeInputGroup field={field} engine={props.engine} mode={mode} />;
    case "upload":
      return <UploadField {...props} />;
    case "html":
    case "staticText":
      return <ContentField field={field} mode={mode} />;
    case "line":
      return <LineField />;
    case "button":
      return <ButtonField {...props} />;
    case "subform":
      return <SubformField {...props} />;
    case "mapSingle":
    case "mapMultiple":
      return <MapFallbackField {...props} />;
    default:
      return <UnsupportedField field={field} mode={mode} />;
  }
}

/* -------------------------------------------------------------------------- */
/* Sections, summary and confirmation                                         */
/* -------------------------------------------------------------------------- */

function SectionFields({
  section,
  engine,
  mode,
  renderMap,
  onAction,
  headingLevel = 2,
}: {
  section: SectionView;
  engine: FormEngine;
  mode: RendererMode;
  renderMap?: (context: RenderMapContext) => ReactNode;
  onAction?: CrownFormProps["onAction"];
  headingLevel?: number;
}) {
  return (
    <>
      {section.fields
        .filter((field) => field.visible)
        .map((field) => (
          <FieldRenderer
            key={field.key}
            field={field}
            engine={engine}
            mode={mode}
            renderMap={renderMap}
            onAction={onAction}
            headingLevel={headingLevel}
          />
        ))}
    </>
  );
}

function summaryValueNode(field: FieldView, value: string): ReactNode {
  // Preserve line breaks in long text answers without allowing HTML injection.
  const lines = value.split(/\r?\n/);
  if (lines.length <= 1) return <span className="cf-summary-value">{value}</span>;
  return (
    <span className="cf-summary-value">
      {lines.map((line, index) => (
        <span key={index}>
          {line}
          {index < lines.length - 1 ? <br /> : null}
        </span>
      ))}
    </span>
  );
}

function AnswersSummary({
  snapshot,
  onChange,
  interactive,
}: {
  snapshot: FormSnapshot;
  onChange?: (sectionKey: string, fieldKey: string) => void;
  interactive: boolean;
}) {
  const groups = new Map<string, { title: string; rows: GovUkSummaryRow[] }>();
  for (const item of snapshot.summary) {
    const groupKey = item.topSectionKey;
    const existing = groups.get(groupKey) ?? { title: "", rows: [] };
    if (!existing.title) {
      const section = snapshot.sections.find((candidate) => candidate.key === groupKey);
      existing.title = section?.title ?? "";
    }
    existing.rows.push({
      key: item.key,
      label: item.label,
      value: summaryValueNode(
        {
          key: item.key,
          type: "",
          value: item.value,
          props: {},
          choices: [],
        } as unknown as FieldView,
        item.value,
      ),
      changeHref: `#${item.targetId}`,
      visuallyHiddenChangeText: item.label,
      onChange: interactive && onChange ? () => onChange(item.topSectionKey, item.key) : undefined,
    });
    groups.set(groupKey, existing);
  }
  const visibleGroups = [...groups.entries()].filter(([, group]) => group.rows.length > 0);
  return (
    <>
      {visibleGroups.map(([sectionKey, group], index) => (
        <section className="cf-summary-section" key={sectionKey} aria-labelledby={`summary-heading-${index}`}>
          {visibleGroups.length > 1 && group.title ? (
            <h2 className="govuk-heading-m" id={`summary-heading-${index}`}>
              {group.title}
            </h2>
          ) : null}
          <GovUkSummaryList rows={group.rows} />
        </section>
      ))}
      {visibleGroups.length === 0 ? <p className="govuk-body">There are no answers to review yet.</p> : null}
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* CrownForm                                                                  */
/* -------------------------------------------------------------------------- */

function defaultEngineOptions(options: Omit<EngineOptions, "onChange" | "mode"> | undefined, mode: RendererMode): EngineOptions {
  return { ...options, mode };
}

export function FormRenderer({
  tree,
  engineOptions,
  mode: modeProp,
  chrome = true,
  page,
  className,
  engine: externalEngine,
  onSubmit,
  onSubmitted,
  onAction,
  renderMap,
  wizard,
  showSummary = true,
  backHref,
  onRestart,
  onEngineCreated,
  beforeForm,
  afterForm,
}: FormRendererProps) {
  const mode = modeProp ?? externalEngine?.mode ?? "gds";
  const internalEngine = useMemo(
    () => (externalEngine ? null : new FormEngine(tree, defaultEngineOptions(engineOptions, mode))),
    [tree, externalEngine, engineOptions, mode],
  );
  const engine = externalEngine ?? internalEngine!;
  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
  const useWizard = wizard ?? mode === "gds";
  const showSummaryStage = useWizard && showSummary;

  useEffect(() => {
    onEngineCreated?.(engine);
  }, [engine, onEngineCreated]);

  const [activeSectionKey, setActiveSectionKey] = useState<string | null>(null);
  const [stage, setStage] = useState<"form" | "summary" | "confirmation">("form");
  const [focusSignal, setFocusSignal] = useState(0);
  const [focusTarget, setFocusTarget] = useState<"error" | "heading" | null>(null);
  const [lastEngine, setLastEngine] = useState(engine);
  const snapshotVersionRef = useRef(snapshot.version);

  // Reset navigation state if the engine instance changes (e.g. new form/mode).
  if (lastEngine !== engine) {
    setLastEngine(engine);
    setActiveSectionKey(null);
    setStage("form");
    setFocusSignal(0);
  }
  snapshotVersionRef.current = snapshot.version;

  useEffect(() => {
    if (focusSignal === 0) return;
    if (focusTarget === "error") {
      const summary = document.getElementById("cf-error-summary");
      if (summary) {
        summary.focus({ preventScroll: true });
        summary.scrollIntoView({ block: "start" });
      }
    } else if (focusTarget === "heading") {
      const heading = document.getElementById("cf-form-heading");
      if (heading) {
        heading.focus({ preventScroll: true });
        window.scrollTo({ top: 0, behavior: "auto" });
      }
    }
  }, [focusSignal, focusTarget]);

  const visibleSections = snapshot.visibleSections;
  const activeSection =
    visibleSections.find((section) => section.key === activeSectionKey) ?? visibleSections[0] ?? null;

  // If a conditional section disappears, fall back to the first visible section.
  useEffect(() => {
    if (!useWizard || stage !== "form") return;
    if (!activeSectionKey) return;
    if (!visibleSections.some((section) => section.key === activeSectionKey)) {
      setActiveSectionKey(visibleSections[0]?.key ?? null);
    }
  }, [useWizard, stage, activeSectionKey, visibleSections]);

  const pageChrome = {
    serviceName: tree.root.formName || "Complete the form",
    phase: "alpha",
    ...(page ?? {}),
  } as Omit<GovUkPageProps, "children">;
  const { beforeContent: pageBeforeContent, ...restPage } = pageChrome;

  const currentErrors: ValidationError[] = useWizard
    ? stage === "form"
      ? snapshot.errorList.filter((error) => error.topSectionKey === activeSection?.key)
      : snapshot.errorList
    : snapshot.errorList;

  const showErrorSummary = currentErrors.length > 0 || (stage === "summary" && snapshot.submission.status === "error");
  const summaryErrorItems = currentErrors.map((error) => ({
    text: errorSummaryText(error, snapshot),
    href: `#${error.targetId}`,
  }));
  if (stage === "summary" && snapshot.submission.status === "error" && snapshot.submission.error) {
    summaryErrorItems.push({
      text: `We could not submit your form: ${snapshot.submission.error}`,
      href: "#cf-submit-error",
    });
  }

  const triggerFocus = (target: "error" | "heading") => {
    setFocusTarget(target);
    setFocusSignal((value) => value + 1);
  };

  const goToStage = (next: "form" | "summary" | "confirmation", nextSectionKey?: string) => {
    setStage(next);
    if (nextSectionKey !== undefined) setActiveSectionKey(nextSectionKey);
    if (next !== "confirmation") {
      // Focus is moved after the new stage renders.
      requestAnimationFrame(() => triggerFocus("heading"));
    }
  };

  const handleContinue = () => {
    if (!activeSection) {
      if (showSummaryStage) goToStage("summary");
      else void handleSubmit();
      return;
    }
    const errors = engine.validateSection(activeSection.key);
    if (errors.length > 0) {
      triggerFocus("error");
      return;
    }
    const after = engine.getSnapshot();
    const visible = after.visibleSections;
    const index = visible.findIndex((section) => section.key === activeSection.key);
    const next = index >= 0 ? visible[index + 1] : undefined;
    if (next) {
      goToStage("form", next.key);
    } else if (showSummaryStage) {
      goToStage("summary");
    } else {
      void handleSubmit();
    }
  };

  const handleSubmit = async () => {
    const errors = engine.validateAll();
    if (errors.length > 0) {
      if (useWizard) {
        const firstTopKey = errors[0]?.topSectionKey;
        const firstSection = engine.getSnapshot().visibleSections.find((section) => section.key === firstTopKey);
        setStage("form");
        setActiveSectionKey(firstSection?.key ?? activeSection?.key ?? null);
      }
      triggerFocus("error");
      return;
    }
    const handler =
      onSubmit ??
      (() => ({
        message: "Your answers were processed in the browser. No data was sent because no submit handler was configured.",
      }));
    const outcome = await engine.submit(handler);
    if (outcome.ok) {
      const context: SubmitContext = {
        values: engine.allValues(),
        tokens: engine.buildTokens(),
        payload: engine.buildSubmissionPayload(),
        snapshot: engine.getSnapshot(),
      };
      setStage("confirmation");
      onSubmitted?.(context, outcome.result ?? {});
    } else {
      if (useWizard && stage === "form") {
        // Errors are now visible on the current form stage.
        triggerFocus("error");
      } else {
        triggerFocus("error");
      }
    }
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (useWizard) {
      if (stage === "form") handleContinue();
      else void handleSubmit();
    } else {
      void handleSubmit();
    }
  };

  const handleBack = () => {
    if (stage === "summary") {
      const last = engine.getSnapshot().visibleSections.at(-1);
      goToStage("form", last?.key);
      return;
    }
    if (stage === "confirmation") return;
    const index = visibleSections.findIndex((section) => section.key === activeSection?.key);
    if (index > 0) {
      goToStage("form", visibleSections[index - 1]!.key);
    } else if (backHref) {
      window.location.assign(backHref);
    }
  };

  const handleChangeFromSummary = (sectionKey: string) => {
    if (!useWizard || mode !== "gds") return;
    setStage("form");
    const firstSection = engine.getSnapshot().visibleSections.find((section) => section.key === sectionKey);
    setActiveSectionKey(firstSection?.key ?? sectionKey);
    requestAnimationFrame(() => triggerFocus("heading"));
  };

  const currentIndex = activeSection ? visibleSections.findIndex((section) => section.key === activeSection.key) : -1;
  const showWizardBack = useWizard && (stage === "summary" || currentIndex > 0);
  const showStaticBack = Boolean(backHref) && stage !== "confirmation" && !showWizardBack;
  const submitting = snapshot.submission.status === "submitting";
  const totalVisible = visibleSections.length;

  const mainContent = (
    <div className={cx("cf-form", `cf-mode-${mode}`, !useWizard && "cf-single-page")}>
      {beforeForm}
      {stage === "confirmation" ? (
        <ConfirmationView
          formName={snapshot.name}
          submission={snapshot.submission}
          onRestart={onRestart}
        />
      ) : (
        <>
          {showWizardBack || showStaticBack ? (
            <a
              href={showStaticBack && backHref ? backHref : "#"}
              className="govuk-back-link"
              onClick={
                showWizardBack
                  ? (event) => {
                      event.preventDefault();
                      handleBack();
                    }
                  : undefined
              }
            >
              Back
            </a>
          ) : null}

          {showErrorSummary ? (
            <GovUkErrorSummary
              errors={summaryErrorItems}
              id="cf-error-summary"
              onErrorClick={(href) => {
                if (href === "#cf-submit-error") return;
                if (useWizard && stage === "summary") {
                  const error = currentErrors.find((candidate) => `#${candidate.targetId}` === href);
                  if (error) {
                    const targetSection = engine
                      .getSnapshot()
                      .visibleSections.find((section) => section.key === error.topSectionKey);
                    if (targetSection) {
                      setStage("form");
                      setActiveSectionKey(targetSection.key);
                    }
                  }
                }
              }}
            />
          ) : null}

          {stage === "summary" ? (
            <form onSubmit={handleFormSubmit} noValidate>
              <span className="govuk-caption-xl">{snapshot.name}</span>
              <h1 className="govuk-heading-xl" id="cf-form-heading" tabIndex={-1}>
                Check your answers before sending your form
              </h1>
              {snapshot.submission.status === "error" ? (
                <div className="govuk-form-group govuk-form-group--error" id="cf-submit-error" tabIndex={-1}>
                  <p className="govuk-error-message">
                    <span className="govuk-visually-hidden">Error:</span>{" "}
                    {snapshot.submission.error || "We could not submit your form. Try again."}
                  </p>
                </div>
              ) : null}
              <AnswersSummary
                snapshot={snapshot}
                interactive={mode === "gds"}
                onChange={(sectionKey) => handleChangeFromSummary(sectionKey)}
              />
              <div className="govuk-button-group govuk-!-margin-top-6">
                <button
                  type="submit"
                  className="govuk-button"
                  data-module="govuk-button"
                  disabled={submitting}
                  aria-disabled={submitting ? true : undefined}
                >
                  {submitting ? "Sending…" : "Submit"}
                </button>
              </div>
            </form>
          ) : useWizard ? (
            <form onSubmit={handleFormSubmit} noValidate>
              <FormHeading
                formName={snapshot.name}
                formDescription={snapshot.description}
                section={activeSection}
                totalVisible={totalVisible}
                currentIndex={Math.max(currentIndex, 0)}
              />
              {activeSection ? (
                <SectionFields
                  section={activeSection}
                  engine={engine}
                  mode={mode}
                  renderMap={renderMap}
                  onAction={onAction}
                />
              ) : (
                <p className="govuk-body">This form has no visible sections.</p>
              )}
              <div className="govuk-button-group govuk-!-margin-top-6">
                <button type="submit" className="govuk-button" data-module="govuk-button">
                  Continue
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleFormSubmit} noValidate>
              <h1 className="govuk-heading-xl" id="cf-form-heading" tabIndex={-1}>
                {snapshot.name}
              </h1>
              {snapshot.description ? <p className="govuk-body-l">{snapshot.description}</p> : null}
              {visibleSections.map((section) =>
                mode === "gds" && totalVisible === 1 && section.key === visibleSections[0]?.key ? (
                  <SectionFields
                    key={section.key}
                    section={section}
                    engine={engine}
                    mode={mode}
                    renderMap={renderMap}
                    onAction={onAction}
                  />
                ) : (
                  <section key={section.key} aria-labelledby={`${section.errorDomId}-heading`}>
                    <h2 className="govuk-heading-l" id={`${section.errorDomId}-heading`}>
                      {section.title}
                    </h2>
                    {section.error ? (
                      <div className="govuk-form-group govuk-form-group--error" id={section.errorDomId}>
                        <p className="govuk-error-message">
                          <span className="govuk-visually-hidden">Error:</span> {section.error}
                        </p>
                      </div>
                    ) : null}
                    <SectionFields
                      section={section}
                      engine={engine}
                      mode={mode}
                      renderMap={renderMap}
                      onAction={onAction}
                    />
                  </section>
                ),
              )}
              {showSummaryStage ? (
                <section className="cf-summary-section" aria-labelledby="cf-inline-summary-heading">
                  <h2 className="govuk-heading-l" id="cf-inline-summary-heading">
                    Check your answers
                  </h2>
                  <AnswersSummary snapshot={snapshot} interactive={false} />
                </section>
              ) : null}
              {snapshot.submission.status === "error" ? (
                <div className="govuk-form-group govuk-form-group--error" id="cf-submit-error" tabIndex={-1}>
                  <p className="govuk-error-message">
                    <span className="govuk-visually-hidden">Error:</span>{" "}
                    {snapshot.submission.error || "We could not submit your form. Try again."}
                  </p>
                </div>
              ) : null}
              <div className="govuk-button-group govuk-!-margin-top-6">
                <button
                  type="submit"
                  className="govuk-button"
                  data-module="govuk-button"
                  disabled={submitting}
                  aria-disabled={submitting ? true : undefined}
                >
                  {submitting ? "Sending…" : "Submit"}
                </button>
              </div>
            </form>
          )}
        </>
      )}
      {afterForm}
    </div>
  );

  if (!chrome) {
    return <div className={className}>{mainContent}</div>;
  }

  return (
    <GovUkPage
      {...restPage}
      beforeContent={
        <>
          {pageBeforeContent}
          {mode === "compatibility" && stage !== "confirmation" ? (
            <div className="govuk-inset-text cf-compat-notice">
              Compatibility layout is on. AchieveForms layout hints are honoured; wording and controls still use GOV.UK
              Design System styles.
            </div>
          ) : null}
        </>
      }
    >
      <div className={className}>{mainContent}</div>
    </GovUkPage>
  );
}

function FormHeading({
  formName,
  formDescription,
  section,
  totalVisible,
  currentIndex,
}: {
  formName: string;
  formDescription: string;
  section: SectionView | null;
  totalVisible: number;
  currentIndex: number;
}) {
  const sectionTitle = section?.title ?? "";
  const titleLooksGeneric = /^section\s*\d+$/i.test(sectionTitle.trim()) || sectionTitle.trim() === "";
  const useFormNameAsHeading = totalVisible <= 1 || titleLooksGeneric;
  return (
    <>
      {!useFormNameAsHeading ? <span className="govuk-caption-xl">{formName}</span> : null}
      <h1 className="govuk-heading-xl" id="cf-form-heading" tabIndex={-1}>
        {useFormNameAsHeading ? formName : sectionTitle}
      </h1>
      {!useFormNameAsHeading && section && totalVisible > 1 ? (
        <p className="govuk-body-s govuk-!-margin-bottom-4 cf-section-progress">
          Section {currentIndex + 1} of {totalVisible}
        </p>
      ) : null}
      {formDescription ? <p className="govuk-body-l">{formDescription}</p> : null}
      {section?.error ? (
        <div className="govuk-form-group govuk-form-group--error" id={section.errorDomId}>
          <p className="govuk-error-message">
            <span className="govuk-visually-hidden">Error:</span> {section.error}
          </p>
        </div>
      ) : null}
    </>
  );
}

function ConfirmationView({
  formName,
  submission,
  onRestart,
}: {
  formName: string;
  submission: FormSnapshot["submission"];
  onRestart?: () => void;
}) {
  const result = submission.result ?? {};
  const reference = result.reference;
  return (
    <div className="cf-confirmation">
      <GovUkPanel title="Form submitted">
        {reference ? (
          <>
            Your reference number
            <br />
            <strong>{reference}</strong>
          </>
        ) : (
          <>We have received your answers.</>
        )}
      </GovUkPanel>
      {result.message ? (
        <>
          <h2 className="govuk-heading-m">What happens next</h2>
          <p className="govuk-body">{result.message}</p>
        </>
      ) : null}
      {result.redirectUrl ? (
        <p className="govuk-body">
          <a className="govuk-link" href={result.redirectUrl}>
            Continue
          </a>
        </p>
      ) : null}
      <p className="govuk-body-s govuk-!-margin-top-6">You have submitted: {formName}</p>
      {onRestart ? (
        <div className="govuk-button-group govuk-!-margin-top-6">
          <button type="button" className="govuk-button govuk-button--secondary" onClick={onRestart}>
            {result.redirectUrl ? "Start another form" : "Start again"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Full-page form component with GOV.UK chrome enabled by default.
 * This is the public convenience name for `FormRenderer`.
 */
export function CrownForm(props: CrownFormProps) {
  return <FormRenderer {...props} />;
}

export type { FormEngineType, FormSnapshot, LookupAdapter };
