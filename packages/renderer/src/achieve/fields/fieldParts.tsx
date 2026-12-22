import type { FieldView, RendererMode } from "@crownforms/core";
import { cx, describedBy, errorId, hintId, sourceClass } from "../helpers";

export function FieldMessage({ field }: { field: FieldView }) {
  if (!field.hint) return null;
  return (
    <div className="govuk-hint" id={hintId(field)}>
      {field.hint}
    </div>
  );
}

export function FieldError({ field }: { field: FieldView }) {
  if (!field.error) return null;
  return (
    <p className="govuk-error-message" id={errorId(field)}>
      <span className="govuk-visually-hidden">Error:</span> {field.error}
    </p>
  );
}

export function FieldLabel({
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

export function useFieldAria(field: FieldView, extra?: string | false | null): string | undefined {
  return describedBy(field.hint && hintId(field), field.error && errorId(field), extra);
}
