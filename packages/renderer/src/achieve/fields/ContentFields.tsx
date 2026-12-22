import { useMemo } from "react";
import type { FieldView, RendererMode } from "@crownforms/core";
import { sanitizeFormHtml } from "../sanitize";
import { cx, sourceClass, stringValue } from "../helpers";
import type { ControlProps } from "../types";
import { FieldError, FieldLabel, FieldMessage, useFieldAria } from "./fieldParts";

/* -------------------------------------------------------------------------- */
/* Content, dividers and buttons                                              */
/* -------------------------------------------------------------------------- */

export function ContentField({ field, mode }: { field: FieldView; mode: RendererMode }) {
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

export function LineField() {
  return <hr className="govuk-section-break govuk-section-break--l govuk-section-break--visible" />;
}

export function SpacerField({ field, mode }: { field: FieldView; mode: RendererMode }) {
  const rawHeight = field.props.height;
  let height: string | undefined;
  if (typeof rawHeight === "number" && Number.isFinite(rawHeight) && rawHeight > 0) {
    height = `${rawHeight}px`;
  } else if (typeof rawHeight === "string" && rawHeight.trim() !== "") {
    const trimmed = rawHeight.trim();
    height = /^\d+(?:\.\d+)?$/.test(trimmed) ? `${trimmed}px` : trimmed;
  }
  return (
    <div
      className={cx(
        "cf-spacer",
        mode === "compatibility" && sourceClass(field, "outerClass"),
      )}
      id={field.domId}
      data-field-type="spacer"
      style={height ? { height } : undefined}
      aria-hidden="true"
    />
  );
}

export function ButtonField({ field, engine, onAction }: ControlProps) {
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

export function MapFallbackField({ field, engine, mode, renderMap }: ControlProps) {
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

export function UnsupportedField({ field, mode }: { field: FieldView; mode: RendererMode }) {
  return (
    <div className="govuk-form-group" id={`${field.domId}-group`}>
      <div className="govuk-inset-text">
        <strong>{field.label}</strong> uses the field type <code>{field.type}</code>, which this version of CrownForms
        cannot render. The field is shown here so nothing is silently omitted.
      </div>
    </div>
  );
}
