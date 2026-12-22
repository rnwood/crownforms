import type { ChangeEvent } from "react";
import { cx, interpolateLabelForDisplay, sourceClass, stringValue } from "../helpers";
import type { ControlProps } from "../types";
import { FieldError, FieldLabel, FieldMessage, useFieldAria } from "./fieldParts";

/* -------------------------------------------------------------------------- */
/* File upload                                                                */
/* -------------------------------------------------------------------------- */

export function UploadField({ field, engine, mode }: ControlProps) {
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
