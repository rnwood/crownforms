import type { FormSnapshot, SectionView } from "@crownforms/core";
import { GovUkPanel } from "../components/GovUkComponents";

export function FormHeading({
  formName,
  formDescription,
  section,
  totalVisible,
  currentIndex,
}: {
  formName: string;
  formDescription: string;
  section: SectionView | null;
  totalVisible: number;
  currentIndex: number;
}) {
  const sectionTitle = section?.title ?? "";
  const titleLooksGeneric = /^section\s*\d+$/i.test(sectionTitle.trim()) || sectionTitle.trim() === "";
  const useFormNameAsHeading = totalVisible <= 1 || titleLooksGeneric;
  return (
    <>
      {!useFormNameAsHeading ? <span className="govuk-caption-xl">{formName}</span> : null}
      <h1 className="govuk-heading-xl" id="cf-form-heading" tabIndex={-1}>
        {useFormNameAsHeading ? formName : sectionTitle}
      </h1>
      {!useFormNameAsHeading && section && totalVisible > 1 ? (
        <p className="govuk-body-s govuk-!-margin-bottom-4 cf-section-progress">
          Section {currentIndex + 1} of {totalVisible}
        </p>
      ) : null}
      {formDescription ? <p className="govuk-body-l">{formDescription}</p> : null}
      {section?.error ? (
        <div className="govuk-form-group govuk-form-group--error" id={section.errorDomId}>
          <p className="govuk-error-message">
            <span className="govuk-visually-hidden">Error:</span> {section.error}
          </p>
        </div>
      ) : null}
    </>
  );
}

export function ConfirmationView({
  formName,
  submission,
  onRestart,
}: {
  formName: string;
  submission: FormSnapshot["submission"];
  onRestart?: () => void;
}) {
  const result = submission.result ?? {};
  const reference = result.reference;
  return (
    <div className="cf-confirmation">
      <GovUkPanel title="Form submitted">
        {reference ? (
          <>
            Your reference number
            <br />
            <strong>{reference}</strong>
          </>
        ) : (
          <>We have received your answers.</>
        )}
      </GovUkPanel>
      {result.message ? (
        <>
          <h2 className="govuk-heading-m">What happens next</h2>
          <p className="govuk-body">{result.message}</p>
        </>
      ) : null}
      {result.redirectUrl ? (
        <p className="govuk-body">
          <a className="govuk-link" href={result.redirectUrl}>
            Continue
          </a>
        </p>
      ) : null}
      <p className="govuk-body-s govuk-!-margin-top-6">You have submitted: {formName}</p>
      {onRestart ? (
        <div className="govuk-button-group govuk-!-margin-top-6">
          <button type="button" className="govuk-button govuk-button--secondary" onClick={onRestart}>
            {result.redirectUrl ? "Start another form" : "Start again"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
