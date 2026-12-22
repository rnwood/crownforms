import { Fragment, useId, useState, type ReactNode } from "react";
import type { AchieveFormEngine, FieldView, RendererMode, SectionView } from "@crownforms/core";
import type { AchieveFormProps, AchieveRenderMapContext, ControlProps } from "./types";
import { TextControl, NumberControl, RangeControl } from "./fields/TextFields";
import { CheckboxField, RadioField, SelectField } from "./fields/ChoiceFields";
import { DateInputGroup, TimeInputGroup } from "./fields/DateFields";
import { UploadField } from "./fields/UploadFields";
import {
  ButtonField,
  ContentField,
  LineField,
  MapFallbackField,
  SpacerField,
  UnsupportedField,
} from "./fields/ContentFields";
import { SubformField } from "./fields/SubformField";

/* -------------------------------------------------------------------------- */
/* Dispatcher                                                                 */
/* -------------------------------------------------------------------------- */

export function AchieveFieldRenderer(props: ControlProps) {
  const { field, mode } = props;
  if (!field.visible && !props.showHidden) return null;
  switch (field.type) {
    case "text":
      return <TextControl {...props} />;
    case "textarea":
      return <TextControl {...props} textarea />;
    case "richText":
      return <TextControl {...props} textarea richText />;
    case "number":
      return <NumberControl {...props} />;
    case "password":
      return <TextControl {...props} password />;
    case "range":
      return <RangeControl {...props} />;
    case "hidden":
      // Hidden fields keep their engine value but render no control.
      return null;
    case "spacer":
      return <SpacerField field={field} mode={mode} />;
    case "autoLookup":
      // Automatic lookups are engine plumbing, not a question shown to users.
      return null;
    case "radio":
      return <RadioField {...props} />;
    case "checkbox":
      return <CheckboxField {...props} />;
    case "select":
      return <SelectField {...props} />;
    case "date":
      return <DateInputGroup field={field} engine={props.engine} mode={mode} />;
    case "datetime":
      return <TimeInputGroup field={field} engine={props.engine} mode={mode} includeDate />;
    case "time":
      return <TimeInputGroup field={field} engine={props.engine} mode={mode} />;
    case "upload":
      return <UploadField {...props} />;
    case "html":
    case "staticText":
      return <ContentField field={field} mode={mode} />;
    case "line":
      return <LineField />;
    case "button":
      return <ButtonField {...props} />;
    case "subform":
      return <SubformField {...props} />;
    case "mapSingle":
    case "mapMultiple":
      return <MapFallbackField {...props} />;
    default:
      return <UnsupportedField field={field} mode={mode} />;
  }
}

export function HiddenPreview({
  kind,
  reason,
  children,
}: {
  kind: "Section" | "Field";
  reason?: string;
  children: ReactNode;
}) {
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const tooltipId = useId();
  const explanation = reason ?? "Hidden at runtime.";
  return (
    <div className={`cf-preview-hidden cf-preview-hidden--${kind.toLowerCase()}`} data-preview-hidden={kind.toLowerCase()}>
      <span className="cf-preview-hidden__icon-wrap">
        <button
          type="button"
          className="cf-preview-hidden__icon"
          aria-label={`${kind} hidden at runtime. ${explanation}`}
          aria-describedby={tooltipOpen ? tooltipId : undefined}
          onMouseEnter={() => setTooltipOpen(true)}
          onMouseLeave={() => setTooltipOpen(false)}
          onFocus={() => setTooltipOpen(true)}
          onBlur={() => setTooltipOpen(false)}
          onClick={() => setTooltipOpen((open) => !open)}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false">
            <path
              fill="currentColor"
              d="M2.1 3.5 20.5 21.9l-1.4 1.4-3.1-3.1c-1.3.5-2.6.8-4 .8-5.1 0-9.4-3.1-11.2-7.4.6-1.4 1.5-2.7 2.6-3.8L1 4.9l1.1-1.4Zm10 4.2c3.9 0 7.2 2.3 8.8 5.6-.5 1.2-1.3 2.3-2.3 3.3l-3.2-3.2c.1-.3.1-.6.1-.9 0-1.9-1.5-3.4-3.4-3.4-.3 0-.6 0-.9.1L9.1 7.9c1-.1 2-.2 3-.2ZM12 5c5.1 0 9.4 3.1 11.2 7.4-.5 1.1-1.1 2.2-1.9 3.1l-1.4-1.4c.4-.5.8-1.1 1-1.7-1.5-3.1-4.6-5.1-8.2-5.5L11.3 5.2c.2 0 .5-.2.7-.2Z"
            />
          </svg>
        </button>
        {tooltipOpen ? (
          <span id={tooltipId} role="tooltip" className="cf-preview-hidden__tooltip">
            {explanation}
          </span>
        ) : null}
      </span>
      <div className="cf-preview-hidden__content">{children}</div>
    </div>
  );
}

export function SectionFields({
  section,
  engine,
  mode,
  renderMap,
  onAction,
  headingLevel = 2,
  showHidden = false,
  previewSelection = false,
  previewSelectedField,
  previewSelectedSection,
}: {
  section: SectionView;
  engine: AchieveFormEngine;
  mode: RendererMode;
  renderMap?: (context: AchieveRenderMapContext) => ReactNode;
  onAction?: AchieveFormProps["onAction"];
  headingLevel?: number;
  showHidden?: boolean;
  previewSelection?: boolean;
  previewSelectedField?: string;
  previewSelectedSection?: string;
}) {
  const fields = showHidden ? section.fields : section.fields.filter((field) => field.visible);
  const wrapForPreview = showHidden || previewSelection;
  return (
    <>
      {fields.map((field) => {
        const renderer = (
          <AchieveFieldRenderer
            field={field}
            engine={engine}
            mode={mode}
            renderMap={renderMap}
            onAction={onAction}
            headingLevel={headingLevel}
            showHidden={showHidden}
            previewSelection={previewSelection}
            previewSelectedField={previewSelectedField}
            previewSelectedSection={previewSelectedSection}
          />
        );
        if (wrapForPreview) {
          const selected = previewSelectedField === field.templateKey;
          const wrapped = (
            <div
              className={`cf-preview-field${selected ? " cf-preview-field--selected" : ""}`}
              data-cf-field-template={field.templateKey}
              data-cf-section-template={section.templateKey}
              data-preview-selected={selected ? "true" : undefined}
            >
              {renderer}
            </div>
          );
          if (showHidden && !field.visible && section.visible) {
            return (
              <HiddenPreview key={field.key} kind="Field" reason={field.hiddenReason}>
                {wrapped}
              </HiddenPreview>
            );
          }
          return <Fragment key={field.key}>{wrapped}</Fragment>;
        }
        return <Fragment key={field.key}>{renderer}</Fragment>;
      })}
    </>
  );
}
