import { useEffect, useRef, useState } from "react";
import type { AchieveFormEngine, FieldView, RendererMode } from "@crownforms/core";
import { cx, sourceClass, stringValue } from "../helpers";
import { fieldAutocomplete } from "../../form/a11y";
import { FieldError, FieldLabel, FieldMessage, useFieldAria } from "./fieldParts";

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

export function DateInputGroup({
  field,
  engine,
  mode,
}: {
  field: FieldView;
  engine: AchieveFormEngine;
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
  const autoComplete = fieldAutocomplete(field, {
    key: field.key,
    name: field.dataName,
    label: field.label,
    type: field.type,
  });
  const dateAutoComplete = autoComplete === "bday" ? "bday" : undefined;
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
                autoComplete={dateAutoComplete ? `${dateAutoComplete}-day` : undefined}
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
                autoComplete={dateAutoComplete ? `${dateAutoComplete}-month` : undefined}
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
                autoComplete={dateAutoComplete ? `${dateAutoComplete}-year` : undefined}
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

export function TimeInputGroup({
  field,
  engine,
  mode,
  withSeconds = false,
  includeDate = false,
}: {
  field: FieldView;
  engine: AchieveFormEngine;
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
