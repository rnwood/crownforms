import type { ReactNode } from "react";
import {
  isSafeConfirmationHref,
  type ResolvedConfirmationPage,
  type ResolvedConfirmationSection,
} from "@crownforms/core";
import { hasHtmlMarkup, sanitizeFormHtml } from "../achieve/sanitize";
import { GovUkPanel } from "../components/GovUkComponents";

export interface ConfirmationPageProps {
  page: ResolvedConfirmationPage;
  onBackToStart?: () => void;
  backHref?: string;
  /** Label for the legacy back/start link shown when no template actions are configured. */
  backLabel?: string;
  variant?: "gds" | "white-label";
  /** When true (default) and the template defines no actions, a back/start link is shown if onBackToStart is supplied. */
  legacyBackAction?: boolean;
}

function ConfirmationContent({
  text,
  variant,
  label,
  className,
}: {
  text: string;
  variant: "gds" | "white-label";
  label?: string;
  className?: string;
}) {
  const baseClass = variant === "white-label" ? "cf-wl__text" : "govuk-body";
  if (hasHtmlMarkup(text)) {
    return (
      <div
        className={`${baseClass}${className ? ` ${className}` : ""}`}
        {...(label ? { "aria-label": label } : {})}
        dangerouslySetInnerHTML={{ __html: sanitizeFormHtml(text) }}
      />
    );
  }
  const paragraphs = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (paragraphs.length === 0) return null;
  return (
    <div className={className} {...(label ? { "aria-label": label } : {})}>
      {paragraphs.map((line, index) => (
        <p key={index} className={baseClass}>
          {line}
        </p>
      ))}
    </div>
  );
}

function ConfirmationSectionBlock({
  section,
  variant,
  index,
}: {
  section: ResolvedConfirmationSection;
  variant: "gds" | "white-label";
  index: number;
}) {
  const headingClass = variant === "white-label" ? "cf-wl__heading" : "govuk-heading-m";
  const listClass = variant === "white-label" ? "cf-wl__list" : "govuk-list govuk-list--bullet";
  return (
    <section
      className={variant === "white-label" ? "cf-wl__section" : "cf-confirmation-section"}
      aria-label={section.heading ?? `Confirmation details ${index + 1}`}
    >
      {section.heading ? <h2 className={headingClass}>{section.heading}</h2> : null}
      {section.body ? <ConfirmationContent text={section.body} variant={variant} /> : null}
      {section.items.length > 0 ? (
        <ul className={listClass}>
          {section.items.map((item, itemIndex) => (
            <li key={itemIndex}>{item}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/**
 * Shared customisable confirmation page renderer used by FormRenderer and
 * ServerFormRenderer. Defaults reproduce the GDS confirmation panel; templates
 * may change the title/reference/messages, add body/sections/next steps,
 * actions, submitted date and footer.
 */
export function ConfirmationPage({
  page,
  onBackToStart,
  backHref,
  backLabel = "Return to the playground",
  variant = "gds",
  legacyBackAction = true,
}: ConfirmationPageProps): ReactNode {
  const whiteLabel = variant === "white-label";
  const bodyClass = whiteLabel ? "cf-wl__text" : "govuk-body";
  const headingClass = whiteLabel ? "cf-wl__heading" : "govuk-heading-m";
  const linkClass = "govuk-link";
  const referenceBlock =
    page.showReference && page.reference ? (
      whiteLabel ? (
        <p className="cf-wl__reference">
          {page.referenceLabel}
          <strong>{page.reference}</strong>
        </p>
      ) : (
        <>
          <p className="govuk-body">{page.referenceLabel}</p>
          <p className="govuk-body">
            <strong>{page.reference}</strong>
          </p>
        </>
      )
    ) : null;

  const actions = [...page.actions];
  if (actions.length === 0 && onBackToStart && legacyBackAction) {
    actions.push({ label: backLabel, action: "backToStart", appearance: "link" });
  }

  return (
    <div
      className={whiteLabel ? "cf-wl__confirmation" : "cf-confirmation"}
      data-testid="confirmation-page"
      data-confirmation-template={page.templateApplied ? "true" : "false"}
    >
      {page.panelStyle === "confirmation" && !whiteLabel ? (
        <GovUkPanel title={page.title}>{referenceBlock}</GovUkPanel>
      ) : page.panelStyle === "none" ? (
        <>
          <h1 className={whiteLabel ? "" : "govuk-heading-xl"}>{page.title}</h1>
          {referenceBlock ? (
            whiteLabel ? (
              referenceBlock
            ) : (
              <div className="cf-confirmation-reference">{referenceBlock}</div>
            )
          ) : null}
        </>
      ) : (
        <section
          className={
            whiteLabel
              ? `cf-wl__panel${page.panelStyle === "plain" ? " cf-wl__panel--plain" : ""}`
              : "cf-confirmation-panel cf-confirmation-panel--plain"
          }
          data-testid="confirmation-panel"
        >
          <h1 className={whiteLabel ? "" : "govuk-heading-xl"}>{page.title}</h1>
          {referenceBlock}
        </section>
      )}

      {page.showCaseDetails && page.caseReference ? (
        <p className={bodyClass}>
          Your case reference is <strong>{page.caseReference}</strong>.
        </p>
      ) : null}
      {page.showCaseDetails && page.caseStatusUrl && /^(?:\/|https?:\/\/)/.test(page.caseStatusUrl) ? (
        <p className={bodyClass}>
          <a className={linkClass} href={page.caseStatusUrl}>
            Track your case
          </a>
        </p>
      ) : null}

      {page.messages.map((message, index) =>
        hasHtmlMarkup(message) ? (
          <div
            key={`message-${index}`}
            className={`${bodyClass} cf-form-message`}
            dangerouslySetInnerHTML={{ __html: sanitizeFormHtml(message) }}
          />
        ) : (
          <p key={`message-${index}`} className={`${bodyClass} cf-form-message`}>
            {message}
          </p>
        ),
      )}

      {page.body ? <ConfirmationContent text={page.body} variant={variant} className="cf-confirmation-body" /> : null}

      {page.sections.map((section, index) => (
        <ConfirmationSectionBlock key={index} section={section} variant={variant} index={index} />
      ))}

      {page.nextSteps.length > 0 ? (
        <section className={whiteLabel ? "cf-wl__section" : "cf-confirmation-section"}>
          <h2 className={headingClass}>{page.nextStepsHeading ?? "What happens next"}</h2>
          <ul className={whiteLabel ? "cf-wl__list" : "govuk-list govuk-list--bullet"}>
            {page.nextSteps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {page.showSubmittedAt && page.submittedAt ? (
        <p className={bodyClass}>
          {page.submittedAtLabel ?? "Submitted"}: {page.submittedAt}
        </p>
      ) : null}

      {actions.length > 0 ? (
        <div className={whiteLabel ? "cf-wl__actions" : "govuk-button-group cf-confirmation-actions"}>
          {actions.map((action, index) => {
            const buttonClass =
              action.appearance === "primary"
                ? "govuk-button"
                : action.appearance === "secondary"
                  ? "govuk-button govuk-button--secondary"
                  : "govuk-link";
            if (action.action === "backToStart") {
              if (!onBackToStart) {
                return action.href && isSafeConfirmationHref(action.href) ? (
                  <a key={index} className={buttonClass} href={action.href}>
                    {action.label}
                  </a>
                ) : null;
              }
              return (
                <a
                  key={index}
                  className={buttonClass}
                  href={backHref ?? action.href ?? "#"}
                  onClick={(event) => {
                    event.preventDefault();
                    onBackToStart();
                  }}
                >
                  {action.label}
                </a>
              );
            }
            if (!action.href || !isSafeConfirmationHref(action.href)) return null;
            return (
              <a key={index} className={buttonClass} href={action.href}>
                {action.label}
              </a>
            );
          })}
        </div>
      ) : null}

      {page.footer ? <p className={bodyClass}>{page.footer}</p> : null}
    </div>
  );
}
