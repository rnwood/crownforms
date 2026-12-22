import { Fragment, type ReactNode } from "react";
import type { AchieveFormEngine, FieldView, RendererMode, SectionView } from "@crownforms/core";
import type { AchieveFormProps, AchieveRenderMapContext, ControlProps } from "../types";
import { cx, errorId, sourceClass, stringValue } from "../helpers";
import { AchieveFieldRenderer, HiddenPreview } from "../AchieveFieldRenderer";

/* -------------------------------------------------------------------------- */
/* Subforms                                                                   */
/* -------------------------------------------------------------------------- */

export function SubformField({
  field,
  engine,
  mode,
  renderMap,
  onAction,
  headingLevel = 2,
  showHidden = false,
  previewSelection = false,
  previewSelectedField,
  previewSelectedSection,
}: ControlProps) {
  const headingTag = `h${Math.min(Math.max(headingLevel, 2), 6)}` as "h2" | "h3" | "h4" | "h5" | "h6";
  const HeadingTag = headingTag;
  if (field.missingSubform) {
    return (
      <div className="govuk-form-group" id={`${field.domId}-group`}>
        <div className="govuk-warning-text">
          <span className="govuk-warning-text__icon" aria-hidden="true">
            !
          </span>
          <strong className="govuk-warning-text__text">
            <span className="govuk-visually-hidden">Warning</span>
            {field.label} is not available because subform <code>{field.missingSubform}</code> was not supplied.
          </strong>
        </div>
      </div>
    );
  }
  const instances = field.instances ?? [];
  const repeatable = field.repeatable === true;
  const headingId = `${field.domId}-heading`;
  const hideHeading = field.props.labelPosition === "hideLabel";

  return (
    <div className={cx("cf-subform", mode === "compatibility" && sourceClass(field, "outerClass"))} id={`${field.domId}-group`}>
      {field.error ? (
        <div className="govuk-form-group govuk-form-group--error">
          <p className="govuk-error-message" id={errorId(field)}>
            <span className="govuk-visually-hidden">Error:</span> {field.error}
          </p>
        </div>
      ) : null}
      {!hideHeading ? (
        <HeadingTag className={cx(repeatable ? "govuk-heading-m" : "govuk-heading-s", "cf-subform__heading")} id={headingId}>
          {field.label}
        </HeadingTag>
      ) : null}
      <div role="group" aria-labelledby={hideHeading ? undefined : headingId} aria-label={hideHeading ? field.label : undefined}>
        {instances.length === 0 && repeatable ? (
          <p className="govuk-body">No {field.label.toLowerCase()} have been added yet.</p>
        ) : null}
        {instances.map((instance, index) => {
          const instanceHeadingId = `${field.domId}-instance-${instance.id || "single"}-heading`;
          const InstanceHeading = `h${Math.min(Math.max(headingLevel + 1, 3), 6)}` as "h3" | "h4" | "h5" | "h6";
          return (
            <section
              className={cx("cf-subform__instance", repeatable && "cf-repeat-instance")}
              key={instance.id || "single"}
              aria-labelledby={repeatable ? instanceHeadingId : undefined}
            >
              {repeatable ? (
                <div className="cf-repeat-instance__header">
                  <InstanceHeading className="govuk-heading-s" id={instanceHeadingId}>
                    {field.label} {index + 1}
                  </InstanceHeading>
                  {field.canRemove ? (
                    <button
                      type="button"
                      className="govuk-link cf-link-button"
                      onClick={() => engine.removeInstance(field.key, instance.id)}
                    >
                      Remove{" "}
                      <span className="govuk-visually-hidden"> {field.label} {index + 1}</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
              {(showHidden ? instance.sections : instance.sections.filter((section) => section.visible)).map((section) => (
                <SubformSection
                  key={section.key}
                  section={section}
                  engine={engine}
                  mode={mode}
                  renderMap={renderMap}
                  onAction={onAction}
                  headingLevel={Math.min(headingLevel + (repeatable ? 2 : 1), 6)}
                  showHidden={showHidden}
                  previewSelection={previewSelection}
                  previewSelectedField={previewSelectedField}
                  previewSelectedSection={previewSelectedSection}
                  suppressHidden={!field.visible}
                />
              ))}
            </section>
          );
        })}
      </div>
      {repeatable && field.canAdd ? (
        <button
          type="button"
          className="govuk-button govuk-button--secondary"
          data-module="govuk-button"
          onClick={() => engine.addInstance(field.key)}
        >
          {stringValue(field.props.buttonText) || `Add another ${field.label.toLowerCase()}`}
        </button>
      ) : null}
    </div>
  );
}

function SubformSection({
  section,
  engine,
  mode,
  renderMap,
  onAction,
  headingLevel,
  showHidden,
  previewSelection,
  previewSelectedField,
  previewSelectedSection,
  suppressHidden,
}: {
  section: SectionView;
  engine: AchieveFormEngine;
  mode: RendererMode;
  renderMap?: (context: AchieveRenderMapContext) => ReactNode;
  onAction?: AchieveFormProps["onAction"];
  headingLevel: number;
  showHidden: boolean;
  previewSelection: boolean;
  previewSelectedField?: string;
  previewSelectedSection?: string;
  suppressHidden: boolean;
}) {
  const HeadingTag = `h${Math.min(Math.max(headingLevel, 3), 6)}` as "h3" | "h4" | "h5" | "h6";
  const showTitle = section.title.trim() !== "" && !/^section\s*\d+$/i.test(section.title.trim());
  const fields = showHidden ? section.fields : section.fields.filter((child) => child.visible);
  const wrapForPreview = showHidden || previewSelection;
  const selectedSection = previewSelectedSection === section.templateKey;
  const content = (
    <div
      className={`cf-subform-section cf-preview-section${selectedSection ? " cf-preview-section--selected" : ""}`}
      data-cf-section-template={wrapForPreview ? section.templateKey : undefined}
      data-preview-selected={selectedSection ? "true" : undefined}
    >
      {showTitle ? <HeadingTag className="govuk-heading-s">{section.title}</HeadingTag> : null}
      {section.error ? (
        <div className="govuk-form-group govuk-form-group--error" id={section.errorDomId}>
          <p className="govuk-error-message">
            <span className="govuk-visually-hidden">Error:</span> {section.error}
          </p>
        </div>
      ) : null}
      {fields.map((child) => {
        const renderer = (
          <AchieveFieldRenderer
            field={child}
            engine={engine}
            mode={mode}
            renderMap={renderMap}
            onAction={onAction}
            headingLevel={headingLevel + 1}
            showHidden={showHidden}
            previewSelection={previewSelection}
            previewSelectedField={previewSelectedField}
            previewSelectedSection={previewSelectedSection}
          />
        );
        if (wrapForPreview) {
          const selected = previewSelectedField === child.templateKey;
          const wrapped = (
            <div
              className={`cf-preview-field${selected ? " cf-preview-field--selected" : ""}`}
              data-cf-field-template={child.templateKey}
              data-cf-section-template={section.templateKey}
              data-preview-selected={selected ? "true" : undefined}
            >
              {renderer}
            </div>
          );
          if (showHidden && !suppressHidden && section.visible && !child.visible) {
            return (
              <HiddenPreview key={child.key} kind="Field" reason={child.hiddenReason}>
                {wrapped}
              </HiddenPreview>
            );
          }
          return <Fragment key={child.key}>{wrapped}</Fragment>;
        }
        return <Fragment key={child.key}>{renderer}</Fragment>;
      })}
    </div>
  );
  if (showHidden && !suppressHidden && !section.visible) {
    return (
      <HiddenPreview kind="Section" reason={section.hiddenReason}>
        {content}
      </HiddenPreview>
    );
  }
  return content;
}
