import type { ReactNode } from "react";
import type { FormDefinition, FormValidationError } from "@crownforms/core";
import { sanitizeFormHtml } from "../achieve/sanitize";
import { GovUkErrorSummary } from "../components/GovUkComponents";
import type { FormSubmitResult } from "./types";
import { interpolateMessage, messageHasMarkup } from "./helpers";
import { errorTargetHref } from "./a11y";

export function renderSummaryMessage(form: FormDefinition, result: FormSubmitResult | null, submittedAt: string): ReactNode {
  const reference = result?.reference ?? "";
  const template = form.submission?.message;
  if (!template) return null;
  const interpolated = interpolateMessage(template, form, reference, submittedAt);
  if (messageHasMarkup(interpolated)) {
    return <div className="govuk-body cf-form-message" dangerouslySetInnerHTML={{ __html: sanitizeFormHtml(interpolated) }} />;
  }
  return <p className="govuk-body cf-form-message">{interpolated}</p>;
}

export function renderErrorSummary(
  displayErrors: FormValidationError[],
  errorSummaryId: string,
  onDismiss?: () => void,
): ReactNode {
  if (displayErrors.length === 0) return null;
  return (
    <GovUkErrorSummary
      id={errorSummaryId}
      errors={displayErrors.map((error) => ({
        text: error.message,
        href: `#${errorTargetHref(error)}`,
      }))}
      onDismiss={onDismiss}
    />
  );
}
