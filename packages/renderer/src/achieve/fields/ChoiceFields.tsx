import type { ChangeEvent } from "react";
import type { AchieveFormEngine, ChoiceView, FieldView, RendererMode } from "@crownforms/core";
import type { ControlProps } from "../types";
import { OTHER_KEY_SUFFIX, OTHER_VALUE, cx, gdsInputWidth, sourceClass, stringValue } from "../helpers";
import { FieldError, FieldLabel, FieldMessage, useFieldAria } from "./fieldParts";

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
  engine: AchieveFormEngine;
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

export function RadioField({ field, engine, mode }: ControlProps) {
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

export function CheckboxField({ field, engine, mode }: ControlProps) {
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

export function SelectField({ field, engine, mode }: ControlProps) {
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
