import type { ChangeEvent, Dispatch, ReactNode, SetStateAction } from "react";
import {
  fieldDomId,
  type FormApi,
  type FormEngine,
  type FormField,
  type FormValidationError,
} from "@crownforms/core";
import { hasHtmlMarkup, sanitizeFormHtml } from "../achieve/sanitize";
import { describedBy, readValue } from "./helpers";

export interface FormFieldRenderContext {
  engine: FormEngine;
  api: FormApi;
  activeStageId: string | null;
  onAction?: (field: FormField, engine: FormEngine) => void;
  displayErrors: FormValidationError[];
  errors: FormValidationError[];
  setErrors: Dispatch<SetStateAction<FormValidationError[]>>;
  readOnly: (field: FormField, scope?: Record<string, unknown>) => boolean;
  fieldError: (key: string, fieldKey: string, scopePrefix?: string) => FormValidationError | undefined;
}

export function renderFormField(
  field: FormField,
  ctx: FormFieldRenderContext,
  scope?: Record<string, unknown>,
  scopePrefix?: string,
  instanceIndex?: number,
): ReactNode {
  const { engine, api, activeStageId, onAction, displayErrors, errors, setErrors, readOnly, fieldError } = ctx;
    if (!engine.isFieldVisible(field, scope)) return null;
    const error = fieldError(field.key, field.key, scopePrefix);
    const fieldReadOnly = readOnly(field, scope);
    const value = engine.getValue(field.key, scope);
    const baseId = fieldDomId(field.key);
    const id = scopePrefix ? `${baseId}-${scopePrefix.replace(/[^A-Za-z0-9]+/g, "-")}` : baseId;
    const hint = engine.getFieldHint(field);
    const hintId = `${id}-hint`;
    const errorId = `${id}-error`;
    const aria = describedBy(id, hint, error?.message);
    const keySuffix = scopePrefix ?? "";
    const wrapperKey = `${field.key}${keySuffix ? `-${keySuffix}` : ""}`;
    const labelText = field.label || field.key;
    const hiddenLabel = field.layout?.labelPosition === "hidden";
    const hintNode = hint ? (
      <div className="govuk-hint" id={hintId} key="hint">
        {hint}
      </div>
    ) : null;
    const errorNode = error ? (
      <p className="govuk-error-message" id={errorId} key="error">
        <span className="govuk-visually-hidden">Error:</span> {error.message}
      </p>
    ) : null;
    const errorClass = error ? " govuk-form-group--error" : "";
    const inputErrorClass = error ? " govuk-input--error" : "";
    const update = (next: unknown): void => {
      engine.setValue(field.key, next, scope);
      if (errors.length > 0) {
        const expectedKey = scopePrefix ? `${scopePrefix}.${field.key}` : field.key;
        setErrors((current) =>
          current.filter((candidate) => !(candidate.key === expectedKey || (candidate.fieldKey === field.key && (scopePrefix ? candidate.path === scopePrefix : !candidate.path)))),
        );
      }
    };
    const textInputClass = `govuk-input${inputErrorClass}`;
    const choices = engine.getFieldChoices(field);
    const lookupStatus = field.lookup ? engine.getLookupStatus(field.key) : undefined;
    const lookupError = field.lookup ? engine.getLookupError(field.key) : undefined;
    const lookupMessage =
      lookupStatus === "loading"
        ? "Loading choices."
        : lookupError
          ? `Could not load choices: ${lookupError}`
          : field.lookup && choices.length === 0 && lookupStatus === "idle" && !engine.hasLookupAdapter()
            ? "Choices for this field require a lookup adapter."
            : null;
    const lookupNode = lookupMessage ? (
      <p className={lookupError ? "govuk-error-message" : "govuk-hint"}>{lookupMessage}</p>
    ) : null;

    if (field.type === "html") {
      return (
        <div key={wrapperKey} className="cf-form-html govuk-body" data-field-key={field.key}>
          {field.label ? <h2 className="govuk-heading-m">{field.label}</h2> : null}
          <div dangerouslySetInnerHTML={{ __html: sanitizeFormHtml(field.content ?? "") }} />
        </div>
      );
    }
    if (field.type === "static") {
      const content = field.content ?? "";
      return (
        <div key={wrapperKey} className="cf-form-static govuk-body" data-field-key={field.key}>
          {content ? (
            hasHtmlMarkup(content) ? (
              <div dangerouslySetInnerHTML={{ __html: sanitizeFormHtml(content) }} />
            ) : (
              content.split("\n").map((line, index) => (
                <p key={index} className="govuk-body">
                  {line}
                </p>
              ))
            )
          ) : (
            <p className="govuk-body">{field.label}</p>
          )}
        </div>
      );
    }
    if (field.type === "heading") {
      return (
        <h2 key={wrapperKey} className="govuk-heading-m" data-field-key={field.key}>
          {field.label}
        </h2>
      );
    }
    if (field.type === "divider") {
      return <hr key={wrapperKey} className="govuk-section-break govuk-section-break--l govuk-section-break--visible" data-field-key={field.key} />;
    }
    if (field.type === "hidden") {
      return <input key={wrapperKey} type="hidden" id={id} name={field.key} value={readValue(value)} readOnly />;
    }
    if (field.type === "group") {
      const children = (field.children ?? []).map((child) => renderFormField(child, ctx, scope, scopePrefix, instanceIndex));
      if (!field.label) {
        return (
          <div key={wrapperKey} className="cf-form-group" data-field-key={field.key}>
            {children}
          </div>
        );
      }
      return (
        <fieldset key={wrapperKey} className="govuk-fieldset cf-form-group" data-field-key={field.key}>
          <legend className={`govuk-fieldset__legend govuk-fieldset__legend--m${hiddenLabel ? " govuk-visually-hidden" : ""}`}>{field.label}</legend>
          {children}
        </fieldset>
      );
    }
    if (field.type === "repeater") {
      const instances = engine.getRepeaterInstances(field.key);
      const canAdd = field.maxItems === undefined || instances.length < field.maxItems;
      const canRemove = instances.length > (field.minItems ?? 0);
      const groupError = displayErrors.find((candidate) => candidate.key === (scopePrefix ? `${scopePrefix}.${field.key}` : field.key) && candidate.fieldKey === field.key);
      return (
        <div key={wrapperKey} className={`govuk-form-group${groupError ? " govuk-form-group--error" : ""} cf-form-repeater`} data-field-key={field.key}>
          <fieldset className="govuk-fieldset">
            <legend className="govuk-fieldset__legend govuk-fieldset__legend--m">{labelText}</legend>
            {hintNode}
            {groupError ? (
              <p className="govuk-error-message" id={`${id}-error`}>
                <span className="govuk-visually-hidden">Error:</span> {groupError.message}
              </p>
            ) : null}
            {instances.map((instance, index) => (
              <div className="cf-form-repeater__item" key={index} data-repeater-index={index}>
                <h3 className="govuk-heading-s">{(field.label || "Item") + " " + (index + 1)}</h3>
                {(field.children ?? []).map((child) => renderFormField(child, ctx, instance, `${field.key}[${index}]`, index))}
                {canRemove ? (
                  <button
                    type="button"
                    className="govuk-button govuk-button--warning govuk-button--secondary govuk-!-margin-bottom-4"
                    onClick={() => engine.removeRepeaterItem(field.key, index)}
                  >
                    {field.removeLabel ?? "Remove"}
                  </button>
                ) : null}
              </div>
            ))}
            {canAdd ? (
              <button
                type="button"
                className="govuk-button govuk-button--secondary"
                onClick={() => engine.addRepeaterItem(field.key)}
              >
                {field.addLabel ?? "Add another"}
              </button>
            ) : null}
          </fieldset>
        </div>
      );
    }
    if (field.type === "button") {
      return (
        <div key={wrapperKey} className="govuk-form-group">
          <button
            type="button"
            className="govuk-button govuk-button--secondary"
            id={id}
            data-field-key={field.key}
            onClick={() => {
              api.notify("action", { field, stageId: activeStageId });
              onAction?.(field, engine);
            }}
          >
            {labelText}
          </button>
        </div>
      );
    }

    const legend = hiddenLabel ? null : (
      <legend className="govuk-fieldset__legend govuk-fieldset__legend--m">{labelText}</legend>
    );

    if (field.type === "radio") {
      const selected = readValue(value);
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          <fieldset className="govuk-fieldset" aria-describedby={aria}>
            {legend}
            {hintNode}
            {errorNode}
            {lookupNode}
            <div className="govuk-radios" data-module="govuk-radios">
              {choices.map((option, index) => {
                const optionId = `${id}-${index}`;
                return (
                  <div className="govuk-radios__item" key={option.value}>
                    <input
                      className="govuk-radios__input"
                      id={optionId}
                      name={field.key}
                      type="radio"
                      value={option.value}
                      checked={selected === option.value}
                      disabled={fieldReadOnly || option.disabled}
                      aria-describedby={aria}
                      onChange={() => update(option.value)}
                    />
                    <label className="govuk-label govuk-radios__label" htmlFor={optionId}>
                      {option.label}
                    </label>
                  </div>
                );
              })}
            </div>
          </fieldset>
        </div>
      );
    }

    if (field.type === "checkboxes") {
      const selected = Array.isArray(value) ? value.map(String) : [];
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          <fieldset className="govuk-fieldset" aria-describedby={aria}>
            {legend}
            {hintNode}
            {errorNode}
            {lookupNode}
            <div className="govuk-checkboxes" data-module="govuk-checkboxes">
              {choices.map((option, index) => {
                const optionId = `${id}-${index}`;
                return (
                  <div className="govuk-checkboxes__item" key={option.value}>
                    <input
                      className="govuk-checkboxes__input"
                      id={optionId}
                      name={field.key}
                      type="checkbox"
                      value={option.value}
                      checked={selected.includes(option.value)}
                      disabled={fieldReadOnly || option.disabled}
                      aria-describedby={aria}
                      onChange={(event) => {
                        const next = new Set(selected);
                        if (event.currentTarget.checked) next.add(option.value);
                        else next.delete(option.value);
                        update([...next]);
                      }}
                    />
                    <label className="govuk-label govuk-checkboxes__label" htmlFor={optionId}>
                      {option.label}
                    </label>
                  </div>
                );
              })}
            </div>
          </fieldset>
        </div>
      );
    }

    if (field.type === "checkbox") {
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          <div className="govuk-checkboxes" data-module="govuk-checkboxes">
            <div className="govuk-checkboxes__item">
              <input
                key="control"
                className="govuk-checkboxes__input"
                id={id}
                name={field.key}
                type="checkbox"
                checked={value === true}
                disabled={fieldReadOnly}
                aria-describedby={aria}
                onChange={(event) => update(event.currentTarget.checked)}
              />
              <label className="govuk-label govuk-checkboxes__label" htmlFor={id} key="label">
                {labelText}
              </label>
              {hint ? (
                <div className="govuk-hint govuk-checkboxes__hint" id={hintId} key="hint">
                  {hint}
                </div>
              ) : null}
              {error ? (
                <p className="govuk-error-message" id={errorId} key="error">
                  <span className="govuk-visually-hidden">Error:</span> {error.message}
                </p>
              ) : null}
            </div>
          </div>
        </div>
      );
    }

    if (field.type === "select") {
      const selected = field.multiple && Array.isArray(value) ? value.map(String) : readValue(value);
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          {hiddenLabel ? null : (
            <label className="govuk-label" htmlFor={id} key="label">
              {labelText}
            </label>
          )}
          {hintNode}
          {errorNode}
          {lookupNode}
          <select
            key="control"
            className={`govuk-select${error ? " govuk-select--error" : ""}`}
            id={id}
            name={field.key}
            value={selected}
            multiple={field.multiple}
            disabled={fieldReadOnly}
            aria-describedby={aria}
            aria-invalid={error ? true : undefined}
            onChange={(event) => {
              if (field.multiple) update(Array.from(event.currentTarget.selectedOptions).map((option) => option.value));
              else update(event.currentTarget.value);
            }}
          >
            {!field.multiple ? <option value="">{field.selectLabel ?? "Select an option"}</option> : null}
            {choices.map((option) => (
              <option key={option.value} value={option.value} disabled={option.disabled}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      );
    }

    if (field.type === "textarea" || field.type === "richText") {
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          {hiddenLabel ? null : (
            <label className="govuk-label" htmlFor={id} key="label">
              {labelText}
            </label>
          )}
          {hintNode}
          {errorNode}
          <textarea
            key="control"
            className={`govuk-textarea${error ? " govuk-textarea--error" : ""}`}
            id={id}
            name={field.key}
            rows={field.layout?.rows ?? 5}
            value={readValue(value)}
            disabled={fieldReadOnly}
            aria-describedby={aria}
            aria-invalid={error ? true : undefined}
            onChange={(event) => update(event.currentTarget.value)}
          />
        </div>
      );
    }

    if (field.type === "file") {
      const files = Array.isArray(value) ? value : [];
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          {hiddenLabel ? null : (
            <label className="govuk-label" htmlFor={id} key="label">
              {labelText}
            </label>
          )}
          {hintNode}
          {errorNode}
          <input
            key="control"
            className={`govuk-file-upload${error ? " govuk-file-upload--error" : ""}`}
            id={id}
            name={field.key}
            type="file"
            accept={field.validation?.accept?.join(",")}
            multiple={(field.validation?.maxFiles ?? 1) > 1}
            disabled={fieldReadOnly}
            aria-describedby={aria}
            aria-invalid={error ? true : undefined}
            onChange={(event: ChangeEvent<HTMLInputElement>) => update(Array.from(event.currentTarget.files ?? []))}
          />
          {files.length > 0 ? (
            <ul className="govuk-list govuk-list--bullet govuk-!-margin-top-2">
              {files.map((file, index) => (
                <li key={index}>{typeof file === "object" && file && "name" in file ? String((file as { name?: unknown }).name ?? "File") : String(file)}</li>
              ))}
            </ul>
          ) : null}
        </div>
      );
    }

    // text, number, date, datetime, time, calculated, lookup, map and unknown
    const inputType =
      field.type === "date"
        ? "date"
        : field.type === "datetime"
          ? "datetime-local"
          : field.type === "time"
            ? "time"
            : field.type === "number"
              ? "text"
              : "text";
    const inputMode = field.type === "number" ? "decimal" : field.type === "map" ? "text" : undefined;
    const computed = field.type === "calculated";
    const displayValue = computed && typeof value === "number" ? String(value) : readValue(value);
    const placeholder = field.placeholder ?? (field.type === "map" ? "latitude, longitude" : undefined);
    const inputHint =
      field.type === "map" && !hint ? "Enter coordinates as latitude, longitude (for example 53.0, -2.0)." : hint;
    return (
      <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
        {hiddenLabel ? null : (
          <label className="govuk-label" htmlFor={id} key="label">
            {labelText}
          </label>
        )}
        {inputHint ? (
          <div className="govuk-hint" id={hintId} key="hint">
            {inputHint}
          </div>
        ) : null}
        {errorNode}
        <input
          key="control"
          className={textInputClass}
          id={id}
          name={field.key}
          type={inputType}
          inputMode={inputMode}
          value={displayValue}
          placeholder={placeholder}
          readOnly={fieldReadOnly || computed}
          disabled={fieldReadOnly && !computed}
          aria-describedby={aria}
          aria-invalid={error ? true : undefined}
          onChange={(event) => update(event.currentTarget.value)}
        />
      </div>
    );
}
