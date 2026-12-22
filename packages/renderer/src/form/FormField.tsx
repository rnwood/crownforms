import { useState, type ChangeEvent, type Dispatch, type ReactNode, type SetStateAction } from "react";
import {
  OTHER_CHOICE_VALUE,
  fieldDomId,
  otherFieldKey,
  type FormApi,
  type FormEngine,
  type FormField,
  type FormFileValue,
  type FormValidationError,
} from "@crownforms/core";
import { hasHtmlMarkup, sanitizeFormHtml } from "../achieve/sanitize";
import {
  FILE_UPLOADS_UNAVAILABLE_MESSAGE,
  describedBy,
  fileValues,
  formatFileSize,
  readValue,
  shouldAllowMultipleFiles,
  validateSelectedFile,
} from "./helpers";
import type { FormUploadsAdapter } from "./types";
import { fieldAutocomplete } from "./a11y";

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
  uploads?: FormUploadsAdapter | null;
}

function FileUploadControl({
  field,
  id,
  name,
  aria,
  error,
  fieldReadOnly,
  uploads,
  value,
  onUpdate,
}: {
  field: FormField;
  id: string;
  name: string;
  aria?: string;
  error?: FormValidationError;
  fieldReadOnly: boolean;
  uploads?: FormUploadsAdapter | null;
  value: unknown;
  onUpdate: (next: FormFileValue[]) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const files = fileValues(value);
  const enabled = Boolean(uploads && uploads.enabled !== false);
  if (!enabled || !uploads) {
    return <p className="govuk-hint cf-upload-unavailable">{FILE_UPLOADS_UNAVAILABLE_MESSAGE}</p>;
  }
  const multiple = shouldAllowMultipleFiles(field);
  const accept = field.validation?.accept?.join(",");
  const handleFiles = async (selected: File[]): Promise<void> => {
    setLocalError(null);
    if (selected.length === 0) return;
    let existing = multiple ? files : [];
    const nextFiles = [...existing];
    for (const file of selected) {
      const validation = validateSelectedFile(field, file, nextFiles.length, uploads.maxBytes);
      if (validation) {
        setLocalError(validation);
        return;
      }
      setUploading(true);
      try {
        const uploaded = await uploads.upload(file);
        nextFiles.push(uploaded);
        existing = nextFiles;
        onUpdate([...nextFiles]);
      } catch (caught) {
        setLocalError(caught instanceof Error ? caught.message : String(caught));
        break;
      } finally {
        setUploading(false);
      }
    }
  };
  const remove = async (file: FormFileValue): Promise<void> => {
    setLocalError(null);
    try {
      await uploads.remove?.(file);
    } catch {
      // Removing locally still lets the user choose another file.
    }
    onUpdate(files.filter((candidate) => candidate.id !== file.id));
  };
  return (
    <div>
      <input
        key="control"
        className={`govuk-file-upload${error || localError ? " govuk-file-upload--error" : ""}`}
        id={id}
        name={name}
        type="file"
        accept={accept}
        multiple={multiple}
        disabled={fieldReadOnly || uploading}
        aria-describedby={[aria, uploading ? `${id}-upload-status` : "", localError ? `${id}-local-error` : ""].filter(Boolean).join(" ") || undefined}
        aria-invalid={error || localError ? true : undefined}
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          const input = event.currentTarget;
          const selected = Array.from(input.files ?? []);
          void handleFiles(selected).finally(() => {
            if (input) input.value = "";
          });
        }}
      />
      {uploading ? (
        <p className="govuk-hint cf-upload-status" id={`${id}-upload-status`} role="status" aria-live="polite">
          Uploading…
        </p>
      ) : null}
      {localError ? (
        <p className="govuk-error-message cf-upload-error" id={`${id}-local-error`} role="alert">
          <span className="govuk-visually-hidden">Error:</span> {localError}
        </p>
      ) : null}
      {files.length > 0 ? (
        <ul className="govuk-list cf-upload-list govuk-!-margin-top-2">
          {files.map((file) => (
            <li key={file.id || file.name}>
              <span>{file.name}</span>
              {file.size ? <span className="govuk-hint govuk-!-display-inline"> ({formatFileSize(file.size)})</span> : null}{" "}
              <button
                type="button"
                className="govuk-link cf-upload-remove"
                disabled={fieldReadOnly || uploading}
                aria-label={`Remove ${file.name}`}
                onClick={() => void remove(file)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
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
    const id = scopePrefix
      ? `${baseId}-${scopePrefix.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`
      : baseId;
    const hint = engine.getFieldHint(field);
    const hintId = `${id}-hint`;
    const errorId = `${id}-error`;
    const aria = describedBy(id, hint, error?.message);
    const keySuffix = scopePrefix ?? "";
    const wrapperKey = `${field.key}${keySuffix ? `-${keySuffix}` : ""}`;
    const scopedName = `${field.key}-${scopePrefix || "root"}`;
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
    const clearFieldErrors = (): void => {
      if (errors.length === 0) return;
      const expectedKey = scopePrefix ? `${scopePrefix}.${field.key}` : field.key;
      setErrors((current) =>
        current.filter((candidate) => !(candidate.key === expectedKey || (candidate.fieldKey === field.key && (scopePrefix ? candidate.path === scopePrefix : !candidate.path)))),
      );
    };
    const update = (next: unknown): void => {
      engine.setValue(field.key, next, scope);
      clearFieldErrors();
    };
    const otherKey = otherFieldKey(field.key);
    const otherValue = field.allowOther ? readValue(engine.getValue(otherKey, scope)) : "";
    const otherId = `${id}-other`;
    const otherConditionalId = `${otherId}-conditional`;
    const otherLabel = field.otherLabel?.trim() || "Other";
    const extensionTexts = [
      typeof field.extensions?.achieve === "object" && field.extensions.achieve
        ? (field.extensions.achieve as Record<string, unknown>).type
        : undefined,
      typeof field.extensions?.goss === "object" && field.extensions.goss
        ? (field.extensions.goss as Record<string, unknown>).inputType
        : undefined,
    ];
    const isPassword =
      field.layout?.displayStyle === "password" ||
      extensionTexts.some((value) => value === "password");
    const autocomplete = fieldAutocomplete(field, {
      key: field.key,
      label: labelText,
      type: isPassword ? "password" : field.type,
      password: isPassword,
    });
    const updateOther = (next: string): void => {
      engine.setValue(otherKey, next, scope);
      clearFieldErrors();
    };
    const otherInput = (
      <div className="govuk-radios__conditional cf-other-conditional" id={otherConditionalId}>
        <div className="govuk-form-group">
          <label className="govuk-label" htmlFor={otherId}>
            Enter {otherLabel.toLowerCase()} details
          </label>
          <input
            className="govuk-input"
            id={otherId}
            name={`${scopedName}__other`}
            type="text"
            value={otherValue}
            readOnly={fieldReadOnly}
            disabled={fieldReadOnly}
            aria-controls={id}
            aria-describedby={aria}
            aria-invalid={error ? true : undefined}
            onChange={(event) => updateOther(event.currentTarget.value)}
          />
        </div>
      </div>
    );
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
              <div
                className="cf-form-repeater__item"
                key={index}
                data-repeater-index={index}
                role="group"
                aria-labelledby={`${id}-item-${index}-heading`}
              >
                <h3 className="govuk-heading-s" id={`${id}-item-${index}-heading`}>
                  {(field.label || "Item") + " " + (index + 1)}
                </h3>
                {(field.children ?? []).map((child) => renderFormField(child, ctx, instance, `${field.key}[${index}]`, index))}
                {canRemove ? (
                  <button
                    type="button"
                    className="govuk-button govuk-button--warning govuk-button--secondary govuk-!-margin-bottom-4"
                    aria-describedby={`${id}-item-${index}-heading`}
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

    const legend = (
      <legend className={`govuk-fieldset__legend govuk-fieldset__legend--m${hiddenLabel ? " govuk-visually-hidden" : ""}`}>
        {labelText}
      </legend>
    );

    if (field.type === "radio") {
      const selected = readValue(value);
      const otherSelected = Boolean(field.allowOther) && selected === OTHER_CHOICE_VALUE;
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
                const isOther = Boolean(field.allowOther) && option.value === OTHER_CHOICE_VALUE;
                return (
                  <div className="govuk-radios__item" key={option.value}>
                    <input
                      className="govuk-radios__input"
                      id={optionId}
                      name={scopedName}
                      type="radio"
                      value={option.value}
                      checked={selected === option.value}
                      disabled={fieldReadOnly || option.disabled}
                      aria-describedby={aria}
                      aria-invalid={error ? true : undefined}
                      {...(isOther ? { "aria-controls": otherConditionalId, "aria-expanded": otherSelected } : {})}
                      onChange={() => update(option.value)}
                    />
                    <label className="govuk-label govuk-radios__label" htmlFor={optionId}>
                      {option.label}
                    </label>
                    {isOther && otherSelected ? otherInput : null}
                  </div>
                );
              })}
            </div>
          </fieldset>
        </div>
      );
    }

    if (field.type === "checkboxes" || (field.type === "checkbox" && field.allowOther)) {
      const selected = Array.isArray(value) ? value.map(String) : [];
      const otherSelected = Boolean(field.allowOther) && selected.includes(OTHER_CHOICE_VALUE);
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
                const isOther = Boolean(field.allowOther) && option.value === OTHER_CHOICE_VALUE;
                return (
                  <div className="govuk-checkboxes__item" key={option.value}>
                    <input
                      className="govuk-checkboxes__input"
                      id={optionId}
                      name={scopedName}
                      type="checkbox"
                      value={option.value}
                      checked={selected.includes(option.value)}
                      disabled={fieldReadOnly || option.disabled}
                      aria-describedby={aria}
                      aria-invalid={error ? true : undefined}
                      {...(isOther ? { "aria-controls": otherConditionalId, "aria-expanded": otherSelected } : {})}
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
                    {isOther && otherSelected ? otherInput : null}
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
                name={scopedName}
                type="checkbox"
                checked={value === true}
                disabled={fieldReadOnly}
                aria-describedby={aria}
                aria-invalid={error ? true : undefined}
                onChange={(event) => update(event.currentTarget.checked)}
              />
              <label className={`govuk-label govuk-checkboxes__label${hiddenLabel ? " govuk-visually-hidden" : ""}`} htmlFor={id} key="label">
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
      const otherSelected = Boolean(field.allowOther) && (Array.isArray(selected) ? selected.includes(OTHER_CHOICE_VALUE) : selected === OTHER_CHOICE_VALUE);
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          <label className={`govuk-label${hiddenLabel ? " govuk-visually-hidden" : ""}`} htmlFor={id} key="label">
            {labelText}
          </label>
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
            autoComplete={autocomplete}
            {...(field.allowOther ? { "aria-controls": otherConditionalId, "aria-expanded": otherSelected } : {})}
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
          {otherSelected ? otherInput : null}
        </div>
      );
    }

    if (field.type === "textarea" || field.type === "richText") {
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          <label className={`govuk-label${hiddenLabel ? " govuk-visually-hidden" : ""}`} htmlFor={id} key="label">
            {labelText}
          </label>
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
            autoComplete={autocomplete}
            onChange={(event) => update(event.currentTarget.value)}
          />
        </div>
      );
    }

    if (field.type === "file") {
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          <label className={`govuk-label${hiddenLabel ? " govuk-visually-hidden" : ""}`} htmlFor={id} key="label">
            {labelText}
          </label>
          {hintNode}
          {errorNode}
          <p className="govuk-hint govuk-!-margin-bottom-2" id={`${id}-file-hint`}>
            {field.validation?.maxFiles && field.validation.maxFiles > 1
              ? `You can upload up to ${field.validation.maxFiles} files.`
              : "Upload a file."}
            {field.validation?.maxFileSizeMb ? ` Maximum size ${field.validation.maxFileSizeMb}MB.` : ""}
          </p>
          <FileUploadControl
            field={field}
            id={id}
            name={field.key}
            aria={[aria, `${id}-file-hint`].filter(Boolean).join(" ") || undefined}
            error={error}
            fieldReadOnly={fieldReadOnly}
            uploads={ctx.uploads}
            value={value}
            onUpdate={(next) => update(next)}
          />
        </div>
      );
    }

    // text, number, date, datetime, time, calculated, lookup, map and unknown
    const inputType = isPassword
      ? "password"
      : field.type === "date"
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
        <label className={`govuk-label${hiddenLabel ? " govuk-visually-hidden" : ""}`} htmlFor={id} key="label">
          {labelText}
        </label>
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
          autoComplete={autocomplete}
          onChange={(event) => update(event.currentTarget.value)}
        />
      </div>
    );
}
