import type { ChangeEvent } from "react";
import type { FieldView, AchieveFormEngine, RendererMode } from "@crownforms/core";
import type { ControlProps } from "../types";
import { countInfoId, cx, gdsInputWidth, inputModeForType, sourceClass, stringValue } from "../helpers";
import { fieldAutocomplete } from "../../form/a11y";
import { FieldError, FieldLabel, FieldMessage, useFieldAria } from "./fieldParts";

/* -------------------------------------------------------------------------- */
/* Text, textarea, rich text, number, autoLookup                              */
/* -------------------------------------------------------------------------- */

export function TextControl({
  field,
  engine,
  mode,
  textarea = false,
  richText = false,
  password = false,
}: {
  field: FieldView;
  engine: AchieveFormEngine;
  mode: RendererMode;
  textarea?: boolean;
  richText?: boolean;
  password?: boolean;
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
  const autoComplete = fieldAutocomplete(field, {
    key: field.key,
    name: field.dataName,
    label: field.label,
    type: password ? "password" : field.type,
    password,
  });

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
        autoComplete={autoComplete}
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
        type={password ? "password" : "text"}
        inputMode={password ? undefined : inputModeForType(field.type)}
        value={value}
        onChange={handleChange}
        onBlur={() => engine.touch(field.key)}
        readOnly={readOnly}
        aria-describedby={aria}
        aria-invalid={field.error ? true : undefined}
        maxLength={hasMaxLength ? maxLength : undefined}
        autoComplete={autoComplete}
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

export function NumberControl(props: ControlProps) {
  return <TextControl {...props} />;
}

export function RangeControl({ field, engine, mode }: ControlProps) {
  const min = field.props.minimum ?? field.props.minimumValue;
  const max = field.props.maximum ?? field.props.maximumValue;
  const step = field.props.stepValue ?? field.props.step;
  const rawValue = stringValue(field.value);
  const displayValue = rawValue !== "" ? rawValue : typeof min === "number" || typeof min === "string" ? String(min) : "";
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
      <FieldLabel field={field} htmlFor={field.domId} mode={mode} />
      <FieldMessage field={field} />
      <FieldError field={field} />
      <div className="cf-range">
        <input
          className={cx("govuk-input cf-range__input", field.error && "govuk-input--error")}
          id={field.domId}
          name={field.dataName}
          type="range"
          min={min === undefined || min === null || min === "" ? undefined : String(min)}
          max={max === undefined || max === null || max === "" ? undefined : String(max)}
          step={step === undefined || step === null || step === "" ? undefined : String(step)}
          value={displayValue}
          disabled={field.readOnly}
          aria-describedby={aria}
          aria-invalid={field.error ? true : undefined}
          onChange={(event) => engine.setValue(field.key, event.currentTarget.value, { touch: true })}
          onBlur={() => engine.touch(field.key)}
        />
        <output className="cf-range__value" htmlFor={field.domId}>
          {displayValue}
        </output>
      </div>
    </div>
  );
}
