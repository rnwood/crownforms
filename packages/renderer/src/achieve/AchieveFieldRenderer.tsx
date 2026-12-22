import type { ReactNode } from "react";
import type { AchieveFormEngine, FieldView, RendererMode, SectionView } from "@crownforms/core";
import type { AchieveFormProps, AchieveRenderMapContext, ControlProps } from "./types";
import { TextControl, NumberControl } from "./fields/TextFields";
import { CheckboxField, RadioField, SelectField } from "./fields/ChoiceFields";
import { DateInputGroup, TimeInputGroup } from "./fields/DateFields";
import { UploadField } from "./fields/UploadFields";
import {
  ButtonField,
  ContentField,
  LineField,
  MapFallbackField,
  UnsupportedField,
} from "./fields/ContentFields";
import { SubformField } from "./fields/SubformField";

/* -------------------------------------------------------------------------- */
/* Dispatcher                                                                 */
/* -------------------------------------------------------------------------- */

export function AchieveFieldRenderer(props: ControlProps) {
  const { field, mode } = props;
  if (!field.visible) return null;
  switch (field.type) {
    case "text":
      return <TextControl {...props} />;
    case "textarea":
      return <TextControl {...props} textarea />;
    case "richText":
      return <TextControl {...props} textarea richText />;
    case "number":
      return <NumberControl {...props} />;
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

export function SectionFields({
  section,
  engine,
  mode,
  renderMap,
  onAction,
  headingLevel = 2,
}: {
  section: SectionView;
  engine: AchieveFormEngine;
  mode: RendererMode;
  renderMap?: (context: AchieveRenderMapContext) => ReactNode;
  onAction?: AchieveFormProps["onAction"];
  headingLevel?: number;
}) {
  return (
    <>
      {section.fields
        .filter((field) => field.visible)
        .map((field) => (
          <AchieveFieldRenderer
            key={field.key}
            field={field}
            engine={engine}
            mode={mode}
            renderMap={renderMap}
            onAction={onAction}
            headingLevel={headingLevel}
          />
        ))}
    </>
  );
}
