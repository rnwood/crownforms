import { useEffect, type ReactNode } from "react";

export interface GovUkErrorSummaryItem {
  text: string;
  href: string;
}

export interface GovUkErrorSummaryProps {
  title?: string;
  errors: GovUkErrorSummaryItem[];
  id?: string;
  onErrorClick?: (href: string) => void;
  onDismiss?: () => void;
  dismissLabel?: string;
}

/** GOV.UK error summary. Focusable so the form can move keyboard focus to it. */
export function GovUkErrorSummary({
  title = "There is a problem",
  errors,
  id = "cf-error-summary",
  onErrorClick,
  onDismiss,
  dismissLabel = "Dismiss error summary",
}: GovUkErrorSummaryProps) {
  if (errors.length === 0) return null;
  return (
    <div
      className="govuk-error-summary cf-error-summary"
      data-module="govuk-error-summary"
      aria-labelledby={`${id}-title`}
      id={id}
      role="alert"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === "Escape" && onDismiss) {
          event.stopPropagation();
          onDismiss();
        }
      }}
    >
      <h2 className="govuk-error-summary__title" id={`${id}-title`}>
        {title}
      </h2>
      {onDismiss ? (
        <button
          type="button"
          className="govuk-link cf-error-summary__dismiss"
          aria-label={dismissLabel}
          onClick={onDismiss}
        >
          <span aria-hidden="true">×</span>
        </button>
      ) : null}
      <div className="govuk-error-summary__body">
        <ul className="govuk-list govuk-error-summary__list">
          {errors.map((error, index) => (
            <li key={`${error.href}-${index}`}>
              <a
                href={error.href}
                onClick={(event) => {
                  const target = error.href.startsWith("#") ? document.getElementById(error.href.slice(1)) : null;
                  if (target instanceof HTMLElement) {
                    event.preventDefault();
                    target.scrollIntoView({ block: "center" });
                    target.focus({ preventScroll: true });
                  }
                  onErrorClick?.(error.href);
                }}
              >
                {error.text}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export interface GovUkAlertProps {
  title?: string;
  children?: ReactNode;
  id?: string;
  role?: "alert" | "status";
  onDismiss?: () => void;
  dismissLabel?: string;
}

/** Dismissible GOV.UK-styled alert for non-blocking, interruptive messages. */
export function GovUkAlert({
  title = "There is a problem",
  children,
  id,
  role = "alert",
  onDismiss,
  dismissLabel = "Dismiss message",
}: GovUkAlertProps) {
  useEffect(() => {
    if (!onDismiss) return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onDismiss();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onDismiss]);
  const titleId = id ? `${id}-title` : undefined;
  return (
    <div
      className="govuk-error-summary cf-error-alert"
      id={id}
      role={role}
      tabIndex={-1}
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === "Escape" && onDismiss) {
          event.stopPropagation();
          onDismiss();
        }
      }}
    >
      <h2 className="govuk-error-summary__title" id={titleId}>
        {title}
      </h2>
      {onDismiss ? (
        <button
          type="button"
          className="govuk-link cf-error-summary__dismiss"
          aria-label={dismissLabel}
          onClick={onDismiss}
        >
          <span aria-hidden="true">×</span>
        </button>
      ) : null}
      <div className="govuk-error-summary__body">{children}</div>
    </div>
  );
}

export interface GovUkPanelProps {
  title: string;
  children?: ReactNode;
}

/** GOV.UK confirmation panel. */
export function GovUkPanel({ title, children }: GovUkPanelProps) {
  return (
    <div className="govuk-panel govuk-panel--confirmation">
      <h1 className="govuk-panel__title">{title}</h1>
      {children ? <div className="govuk-panel__body">{children}</div> : null}
    </div>
  );
}

export interface GovUkSummaryRow {
  key: string;
  label: string;
  value: ReactNode;
  changeHref?: string;
  onChange?: () => void;
  visuallyHiddenChangeText?: string;
}

export interface GovUkSummaryListProps {
  rows: GovUkSummaryRow[];
}

/** GOV.UK summary list. */
export function GovUkSummaryList({ rows }: GovUkSummaryListProps) {
  return (
    <dl className="govuk-summary-list">
      {rows.map((row) => (
        <div className="govuk-summary-list__row" key={row.key}>
          <dt className="govuk-summary-list__key">{row.label}</dt>
          <dd className="govuk-summary-list__value">{row.value}</dd>
          <dd className="govuk-summary-list__actions">
            {row.changeHref ? (
              <a
                className="govuk-link"
                href={row.changeHref}
                onClick={
                  row.onChange
                    ? (event) => {
                        event.preventDefault();
                        row.onChange?.();
                      }
                    : undefined
                }
              >
                Change{" "}
                <span className="govuk-visually-hidden"> {row.visuallyHiddenChangeText ?? row.label}</span>
              </a>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export interface GovUkInsetTextProps {
  children: ReactNode;
}

export function GovUkInsetText({ children }: GovUkInsetTextProps) {
  return <div className="govuk-inset-text">{children}</div>;
}

export interface GovUkWarningTextProps {
  children: ReactNode;
}

export function GovUkWarningText({ children }: GovUkWarningTextProps) {
  return (
    <div className="govuk-warning-text">
      <span className="govuk-warning-text__icon" aria-hidden="true">
        !
      </span>
      <strong className="govuk-warning-text__text">
        <span className="govuk-visually-hidden">Warning</span>
        {children}
      </strong>
    </div>
  );
}
