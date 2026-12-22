import { useState, type ReactNode } from "react";
import { prettyJson } from "./format";
import { Icon } from "./icons";

export type BadgeTone = "success" | "warning" | "danger" | "info" | "neutral";

export function StatusBadge({ status, label, tone }: { status?: string; label?: string; tone?: BadgeTone }) {
  const value = status ?? "neutral";
  const resolvedTone: BadgeTone =
    tone ??
    (value === "delivered" || value === "submitted" || value === "success"
      ? "success"
      : value === "failed" || value === "error"
        ? "danger"
        : value === "processing" || value === "pending" || value === "warning"
          ? "warning"
          : value === "draft"
            ? "info"
            : "neutral");
  return <span className={`cf-badge cf-badge--${resolvedTone}`}>{label ?? value}</span>;
}

export function Notice({
  intent = "info",
  children,
  onDismiss,
}: {
  intent?: "success" | "error" | "warning" | "info";
  children: ReactNode;
  onDismiss?: () => void;
}) {
  return (
    <div className={`cf-notice cf-notice--${intent}`} role={intent === "error" ? "alert" : "status"}>
      <div className="cf-notice__content">{children}</div>
      {onDismiss ? (
        <button type="button" className="cf-notice__dismiss" onClick={onDismiss} aria-label="Dismiss message">
          ×
        </button>
      ) : null}
    </div>
  );
}

export function PageHeader({
  title,
  description,
  actions,
  back,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  back?: ReactNode;
}) {
  return (
    <header className="cf-admin-page-header">
      {back ? <div className="cf-admin-back">{back}</div> : null}
      <div className="cf-admin-page-header__row">
        <div>
          <h1 className="cf-admin-page-title">{title}</h1>
          {description ? <p className="cf-admin-page-description">{description}</p> : null}
        </div>
        {actions ? <div className="cf-admin-page-actions">{actions}</div> : null}
      </div>
    </header>
  );
}

export function Panel({
  title,
  description,
  actions,
  children,
  className = "",
}: {
  title?: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`cf-panel ${className}`.trim()}>
      {title || actions || description ? (
        <div className="cf-panel__header">
          <div>
            {title ? <h2 className="cf-panel__title">{title}</h2> : null}
            {description ? <p className="cf-panel__description">{description}</p> : null}
          </div>
          {actions ? <div className="cf-panel__actions">{actions}</div> : null}
        </div>
      ) : null}
      <div className="cf-panel__body">{children}</div>
    </section>
  );
}

export function LoadingPanel({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="cf-state-panel" role="status" aria-live="polite">
      <span className="cf-spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function ErrorPanel({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="cf-notice cf-notice--error" role="alert">
      <div className="cf-notice__content">
        <strong>Something went wrong.</strong> {message}
      </div>
      {onRetry ? (
        <button type="button" className="cf-btn cf-btn--secondary cf-btn--small" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="cf-empty-state">
      <h3 className="cf-empty-state__title">{title}</h3>
      {children ? <div className="cf-empty-state__body">{children}</div> : null}
      {action ? <div className="cf-empty-state__action">{action}</div> : null}
    </div>
  );
}

export function CopyButton({ value, label = "Copy JSON" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async (): Promise<void> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const area = document.createElement("textarea");
        area.value = value;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.append(area);
        area.select();
        document.execCommand("copy");
        area.remove();
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };
  return (
    <button type="button" className="cf-btn cf-btn--secondary cf-btn--small" onClick={() => void copy()}>
      <Icon name={copied ? "check" : "copy"} size={15} />
      {copied ? "Copied" : label}
    </button>
  );
}

export function JsonBlock({ value, label, className = "" }: { value: unknown; label?: string; className?: string }) {
  const text = typeof value === "string" ? value : prettyJson(value);
  return (
    <pre className={`cf-json ${className}`.trim()} tabIndex={0} aria-label={label}>
      <code>{text}</code>
    </pre>
  );
}

export function KeyValue({ label, children, mono = false }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="cf-kv">
      <dt className="cf-kv__label">{label}</dt>
      <dd className={`cf-kv__value${mono ? " cf-mono" : ""}`}>{children}</dd>
    </div>
  );
}
