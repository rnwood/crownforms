import type { ChangeEvent } from "react";
import type { FieldView, AchieveFormEngine, RendererMode } from "@crownforms/core";
import type { ControlProps } from "../types";
import { countInfoId, cx, gdsInputWidth, inputModeForType, sourceClass, stringValue } from "../helpers";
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
}: {
  field: FieldView;
  engine: AchieveFormEngine;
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

export function NumberControl(props: ControlProps) {
  return <TextControl {...props} />;
}
