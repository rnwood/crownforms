import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type Dispatch,
  type PointerEvent,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  OTHER_CHOICE_VALUE,
  fieldAddressFields,
  fieldDomId,
  fieldMapConfig,
  fieldMatrixConfig,
  fieldOtherLabel,
  fieldRangeConfig,
  fieldRatingConfig,
  fieldRichTextConfig,
  isFileFieldType,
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
import type { FormGeocodeAdapter, FormUploadsAdapter } from "./types";
import { fieldAutocomplete } from "./a11y";
import { MapFieldControl } from "./MapField";
import { RichTextControl } from "./RichTextControl";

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
  geocode?: FormGeocodeAdapter | null;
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
  const multiple = field.type === "image" && field.image ? field.image.multiple === true : shouldAllowMultipleFiles(field);
  const accept =
    field.validation?.accept?.join(",") ??
    (field.type === "image" ? field.image?.accept?.trim() || "image/*" : undefined);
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

export function SignatureControl({
  id,
  label,
  value,
  readOnly,
  onChange,
  height = 160,
  penColor = "#0b0c0c",
  backgroundColor = "#ffffff",
}: {
  id: string;
  label: string;
  value: unknown;
  readOnly: boolean;
  onChange: (next: string) => void;
  height?: number;
  penColor?: string;
  backgroundColor?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const [hasInk, setHasInk] = useState(() => typeof value === "string" && value.startsWith("data:image/"));
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext?.("2d");
    if (!context) return;
    context.fillStyle = backgroundColor;
    context.fillRect(0, 0, canvas.width, canvas.height);
    if (typeof value === "string" && value.startsWith("data:image/") && typeof Image !== "undefined") {
      const image = new Image();
      image.onload = () => {
        try {
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
        } catch {
          // Ignore failed image restoration; the user can sign again.
        }
      };
      image.src = value;
    }
    // Draw once when remounted; pointer events update directly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const point = (event: PointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / Math.max(rect.width, 1)) * canvas.width,
      y: ((event.clientY - rect.top) / Math.max(rect.height, 1)) * canvas.height,
    };
  };
  const start = (event: PointerEvent<HTMLCanvasElement>): void => {
    if (readOnly) return;
    const canvas = canvasRef.current;
    const context = canvas?.getContext?.("2d");
    if (!canvas || !context) return;
    event.preventDefault();
    drawingRef.current = true;
    const next = point(event);
    context.strokeStyle = penColor;
    context.lineWidth = 2.5;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    context.moveTo(next.x, next.y);
  };
  const move = (event: PointerEvent<HTMLCanvasElement>): void => {
    if (!drawingRef.current || readOnly) return;
    const canvas = canvasRef.current;
    const context = canvas?.getContext?.("2d");
    if (!canvas || !context) return;
    event.preventDefault();
    const next = point(event);
    context.lineTo(next.x, next.y);
    context.stroke();
    setHasInk(true);
  };
  const finish = (event: PointerEvent<HTMLCanvasElement>): void => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      onChange(canvas.toDataURL("image/png"));
    } catch {
      // Canvas may be unavailable in non-browser test environments.
    }
    event.preventDefault();
  };
  const clear = (): void => {
    if (readOnly) return;
    const canvas = canvasRef.current;
    const context = canvas?.getContext?.("2d");
    if (canvas && context) {
      context.fillStyle = backgroundColor;
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    setHasInk(false);
    onChange("");
  };
  return (
    <div className="cf-signature">
      <canvas
        ref={canvasRef}
        id={id}
        className="cf-signature__canvas"
        width={640}
        height={Math.max(120, height) * 2}
        role="img"
        aria-label={`${label}. Draw your signature in the box.`}
        style={{ width: "100%", height: Math.max(120, height), touchAction: "none", border: "2px solid #0b0c0c", backgroundColor }}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerLeave={finish}
      />
      <button type="button" className="govuk-button govuk-button--secondary govuk-!-margin-top-2" onClick={clear} disabled={readOnly || !hasInk}>
        Clear signature
      </button>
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
      field.type === "password" ||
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
      const richTextConfig = fieldRichTextConfig(field);
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          <label
            className={`govuk-label${hiddenLabel ? " govuk-visually-hidden" : ""}`}
            htmlFor={id}
            id={`${id}-label`}
            key="label"
          >
            {labelText}
          </label>
          {hintNode}
          {errorNode}
          {field.type === "richText" ? (
            <RichTextControl
              key="control"
              id={id}
              name={field.key}
              value={value}
              onChange={update}
              disabled={fieldReadOnly}
              rows={field.layout?.rows ?? 5}
              describedBy={aria}
              ariaLabel={labelText}
              labelId={`${id}-label`}
              placeholder={field.placeholder}
              config={richTextConfig}
            />
          ) : (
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
          )}
        </div>
      );
    }

    if (field.type === "map") {
      return (
        <MapFieldControl
          key={wrapperKey}
          id={id}
          name={scopedName}
          fieldKey={field.key}
          label={labelText}
          labelHidden={hiddenLabel}
          hint={hint}
          hintId={hint ? hintId : undefined}
          error={error?.message}
          errorId={error ? errorId : undefined}
          describedBy={aria}
          placeholder={field.placeholder}
          value={value}
          onChange={update}
          disabled={fieldReadOnly}
          config={fieldMapConfig(field)}
          geocode={ctx.geocode}
          autoComplete={autocomplete}
        />
      );
    }

    if (isFileFieldType(field.type)) {
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          <label className={`govuk-label${hiddenLabel ? " govuk-visually-hidden" : ""}`} htmlFor={id} key="label">
            {labelText}
          </label>
          {hintNode}
          {errorNode}
          <p className="govuk-hint govuk-!-margin-bottom-2" id={`${id}-file-hint`}>
            {field.type === "image"
              ? field.image?.multiple
                ? "Upload one or more images."
                : "Upload an image."
              : field.validation?.maxFiles && field.validation.maxFiles > 1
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

    if (field.type === "range") {
      const range = fieldRangeConfig(field);
      const numericValue = Number(readValue(value));
      const currentValue = Number.isFinite(numericValue) && readValue(value) !== "" ? numericValue : range.min;
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          <label className={`govuk-label${hiddenLabel ? " govuk-visually-hidden" : ""}`} htmlFor={id} key="label">
            {labelText}
          </label>
          {hintNode}
          {errorNode}
          <div className="cf-range">
            <input
              className={`govuk-range${error ? " govuk-input--error" : ""}`}
              id={id}
              name={field.key}
              type="range"
              min={range.min}
              max={range.max}
              step={range.step}
              value={currentValue}
              disabled={fieldReadOnly}
              aria-describedby={aria}
              aria-invalid={error ? true : undefined}
              onChange={(event) => update(event.currentTarget.value)}
            />
            {range.showValue ? (
              <output className="govuk-body cf-range__value" htmlFor={id} aria-live="polite">
                {currentValue}
                {range.suffix ? ` ${range.suffix}` : ""}
              </output>
            ) : null}
          </div>
        </div>
      );
    }

    if (field.type === "rating") {
      const rating = fieldRatingConfig(field);
      const selected = readValue(value);
      const values = Array.from({ length: Math.max(0, rating.max - rating.min + 1) }, (_item, index) => rating.min + index);
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          <fieldset className="govuk-fieldset" aria-describedby={aria}>
            {legend}
            {hintNode}
            {errorNode}
            <div className="govuk-radios govuk-radios--inline cf-rating">
              {values.map((score, index) => {
                const optionId = `${id}-${score}`;
                const label = rating.labels[index] || `${score} out of ${rating.max}`;
                const prefix = rating.icon === "star" ? `${"★".repeat(score)} ` : rating.icon === "heart" ? `${"♥".repeat(score)} ` : "";
                return (
                  <div className="govuk-radios__item" key={score}>
                    <input
                      className="govuk-radios__input"
                      id={optionId}
                      name={scopedName}
                      type="radio"
                      value={String(score)}
                      checked={selected === String(score)}
                      disabled={fieldReadOnly}
                      aria-describedby={aria}
                      aria-invalid={error ? true : undefined}
                      onChange={() => update(String(score))}
                    />
                    <label className="govuk-label govuk-radios__label" htmlFor={optionId}>
                      {prefix}
                      {label}
                    </label>
                  </div>
                );
              })}
            </div>
          </fieldset>
        </div>
      );
    }

    if (field.type === "ranking") {
      const allValues = choices.map((option) => option.value);
      const current = Array.isArray(value) ? value.map(String) : [];
      const ordered = [...current.filter((item) => allValues.includes(item)), ...allValues.filter((item) => !current.includes(item))];
      const move = (index: number, delta: -1 | 1): void => {
        const target = index + delta;
        if (target < 0 || target >= ordered.length) return;
        const next = [...ordered];
        [next[index], next[target]] = [next[target]!, next[index]!];
        update(next);
      };
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          <fieldset className="govuk-fieldset" aria-describedby={aria}>
            {legend}
            {hintNode}
            {errorNode}
            <ol className="govuk-list cf-ranking">
              {ordered.map((optionValue, index) => {
                const option = choices.find((candidate) => candidate.value === optionValue);
                if (!option) return null;
                return (
                  <li key={option.value} className="cf-ranking__item">
                    <span className="cf-ranking__label">{option.label}</span>
                    <span className="cf-ranking__actions">
                      <button
                        type="button"
                        className="govuk-button govuk-button--secondary govuk-!-margin-bottom-0"
                        disabled={fieldReadOnly || index === 0}
                        aria-label={`Move ${option.label} up`}
                        onClick={() => move(index, -1)}
                      >
                        Up
                      </button>
                      <button
                        type="button"
                        className="govuk-button govuk-button--secondary govuk-!-margin-bottom-0"
                        disabled={fieldReadOnly || index === ordered.length - 1}
                        aria-label={`Move ${option.label} down`}
                        onClick={() => move(index, 1)}
                      >
                        Down
                      </button>
                    </span>
                  </li>
                );
              })}
            </ol>
          </fieldset>
        </div>
      );
    }

    if (field.type === "matrix") {
      const matrix = fieldMatrixConfig(field);
      const answers = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          <fieldset className="govuk-fieldset" aria-describedby={aria}>
            {legend}
            {hintNode}
            {errorNode}
            <div className="govuk-table-responsive">
              <table className="govuk-table cf-matrix">
                <thead>
                  <tr>
                    <td />
                    {matrix.columns.map((column) => (
                      <th scope="col" className="govuk-table__header" key={column.value}>
                        {column.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrix.rows.map((row) => {
                    const raw = answers[row.value];
                    const selected = Array.isArray(raw) ? raw.map(String) : raw === undefined || raw === null ? [] : [String(raw)];
                    return (
                      <tr key={row.value}>
                        <th scope="row" className="govuk-table__header">
                          {row.label}
                        </th>
                        {matrix.columns.map((column) => {
                          const cellId = `${id}-${row.value}-${column.value}`;
                          const checked = selected.includes(column.value);
                          return (
                            <td className="govuk-table__cell" key={column.value}>
                              {matrix.multiple ? (
                                <>
                                  <input
                                    className="govuk-checkboxes__input"
                                    id={cellId}
                                    type="checkbox"
                                    checked={checked}
                                    disabled={fieldReadOnly}
                                    aria-label={`${row.label}: ${column.label}`}
                                    onChange={(event) => {
                                      const nextSelected = new Set(selected);
                                      if (event.currentTarget.checked) nextSelected.add(column.value);
                                      else nextSelected.delete(column.value);
                                      update({ ...answers, [row.value]: [...nextSelected] });
                                    }}
                                  />
                                  <label className="govuk-label govuk-checkboxes__label govuk-visually-hidden" htmlFor={cellId}>
                                    {row.label}: {column.label}
                                  </label>
                                </>
                              ) : (
                                <>
                                  <input
                                    className="govuk-radios__input"
                                    id={cellId}
                                    name={`${scopedName}-${row.value}`}
                                    type="radio"
                                    checked={checked}
                                    disabled={fieldReadOnly}
                                    aria-label={`${row.label}: ${column.label}`}
                                    onChange={() => update({ ...answers, [row.value]: column.value })}
                                  />
                                  <label className="govuk-label govuk-radios__label govuk-visually-hidden" htmlFor={cellId}>
                                    {row.label}: {column.label}
                                  </label>
                                </>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </fieldset>
        </div>
      );
    }

    if (field.type === "address") {
      const addressFields = fieldAddressFields(field);
      const address = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          <fieldset className="govuk-fieldset" aria-describedby={aria}>
            {legend}
            {hintNode}
            {errorNode}
            {addressFields.map((subfield) => {
              const subId = `${id}-${subfield.key}`;
              const raw = address[subfield.key];
              return (
                <div className="govuk-form-group" key={subfield.key}>
                  <label className="govuk-label" htmlFor={subId}>
                    {subfield.label}
                  </label>
                  <input
                    className="govuk-input"
                    id={subId}
                    name={`${field.key}-${subfield.key}`}
                    type="text"
                    value={raw === undefined || raw === null ? "" : String(raw)}
                    placeholder={subfield.placeholder}
                    disabled={fieldReadOnly}
                    autoComplete={subfield.autocomplete}
                    onChange={(event) => update({ ...address, [subfield.key]: event.currentTarget.value })}
                  />
                </div>
              );
            })}
          </fieldset>
        </div>
      );
    }

    if (field.type === "signature") {
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          <fieldset className="govuk-fieldset" aria-describedby={aria}>
            {legend}
            {hintNode}
            {errorNode}
            <SignatureControl
              id={id}
              label={labelText}
              value={value}
              readOnly={fieldReadOnly}
              onChange={(next) => update(next)}
              {...(field.signature?.height ? { height: field.signature.height } : {})}
              {...(field.signature?.penColor ? { penColor: field.signature.penColor } : {})}
              {...(field.signature?.backgroundColor ? { backgroundColor: field.signature.backgroundColor } : {})}
            />
          </fieldset>
        </div>
      );
    }

    if (field.type === "payment") {
      const payment = field.payment ?? {};
      const currency = (payment.currency ?? "GBP").toUpperCase();
      const amount = payment.amount !== undefined ? String(payment.amount) : "";
      const provider = payment.provider ?? "sandbox";
      const paid = readValue(value);
      return (
        <div key={wrapperKey} className={`govuk-form-group${errorClass} cf-form-field`} data-field-key={field.key}>
          <fieldset className="govuk-fieldset" aria-describedby={aria}>
            {legend}
            {hintNode}
            {errorNode}
            <div className="cf-payment">
              <p className="govuk-body cf-payment__amount">
                {amount ? `Amount due: ${currency} ${amount}` : "Payment required"}
              </p>
              {payment.description ? <p className="govuk-body">{payment.description}</p> : null}
              {paid ? (
                <p className="govuk-body cf-payment__status" role="status">
                  Payment recorded ({paid}).
                </p>
              ) : (
                <button
                  type="button"
                  className="govuk-button govuk-button--secondary"
                  disabled={fieldReadOnly}
                  onClick={() => update(`sandbox:${provider}:${amount || "0"}:${currency}`)}
                >
                  {amount ? `Pay ${currency} ${amount}` : "Pay now"}
                </button>
              )}
              {paid && !fieldReadOnly ? (
                <button type="button" className="govuk-link cf-payment__clear" onClick={() => update("")}>
                  Clear payment
                </button>
              ) : null}
            </div>
          </fieldset>
        </div>
      );
    }

    // text-like inputs: text, email, phone, url, password, number, date, datetime, time, calculated, lookup, map and unknown
    const inputType = isPassword
      ? "password"
      : field.type === "email"
        ? "email"
        : field.type === "phone"
          ? "tel"
          : field.type === "url"
            ? "url"
            : field.type === "date"
              ? "date"
              : field.type === "datetime"
                ? "datetime-local"
                : field.type === "time"
                  ? "time"
                  : "text";
    const inputMode =
      field.type === "number" ? "decimal" : field.type === "email" ? "email" : field.type === "phone" ? "tel" : field.type === "url" ? "url" : undefined;
    const computed = field.type === "calculated";
    const displayValue = computed && typeof value === "number" ? String(value) : readValue(value);
    const formatHint =
      !field.placeholder && field.type === "date" && field.dateFormat
        ? `For example, ${field.dateFormat}`
        : !field.placeholder && field.type === "time" && field.timeFormat
          ? `For example, ${field.timeFormat}`
          : undefined;
    const placeholder = field.placeholder ?? formatHint;
    const inputHint =
      hint ?? (field.type === "date" && field.dateFormat ? `Enter the date in the format ${field.dateFormat}.` : field.type === "time" && field.timeFormat ? `Enter the time in the format ${field.timeFormat}.` : undefined);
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
