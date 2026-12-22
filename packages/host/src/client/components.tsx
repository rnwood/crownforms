import { useState, type ReactElement, type ReactNode } from "react";
import {
  Badge,
  Button,
  Caption1,
  Card,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  MessageBarTitle,
  Spinner,
  Subtitle1,
  Text,
  Title2,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { ArrowClockwiseRegular, CheckmarkRegular, CopyRegular, DismissRegular } from "@fluentui/react-icons";
import { prettyJson } from "./format";

export function LinkButton({
  href,
  appearance = "secondary",
  size = "small",
  icon,
  children,
  target,
  rel,
  "aria-label": ariaLabel,
}: {
  href: string;
  appearance?: "primary" | "secondary" | "outline" | "subtle" | "transparent";
  size?: "small" | "medium" | "large";
  icon?: ReactElement;
  children?: ReactNode;
  target?: string;
  rel?: string;
  "aria-label"?: string;
}) {
  return (
    <Button
      as="a"
      href={href}
      appearance={appearance}
      size={size}
      icon={icon}
      target={target}
      rel={rel}
      aria-label={ariaLabel}
    >
      {children}
    </Button>
  );
}

export function Pagination({
  offset,
  pageSize,
  total,
  onPrevious,
  onNext,
}: {
  offset: number;
  pageSize: number;
  total: number;
  onPrevious: () => void;
  onNext: () => void;
}) {
  const styles = useStyles();
  return (
    <div className={styles.pagination}>
      <Button appearance="secondary" size="small" disabled={offset <= 0} onClick={onPrevious}>
        Previous
      </Button>
      <Caption1>
        Showing {total === 0 ? 0 : offset + 1}–{Math.min(offset + pageSize, total)} of {total}
      </Caption1>
      <Button appearance="secondary" size="small" disabled={offset + pageSize >= total} onClick={onNext}>
        Next
      </Button>
    </div>
  );
}

export type BadgeTone = "success" | "warning" | "danger" | "info" | "neutral";

const useStyles = makeStyles({
  panel: {
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    boxShadow: tokens.shadow4,
    padding: 0,
    gap: 0,
    overflow: "hidden",
    width: "100%",
    boxSizing: "border-box",
  },
  panelHeader: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "16px",
    padding: "16px 20px 12px",
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`,
    backgroundColor: tokens.colorNeutralBackground1,
    flexWrap: "wrap",
  },
  panelHeaderText: {
    display: "flex",
    flexDirection: "column",
    rowGap: "2px",
    minWidth: 0,
    flex: "1 1 240px",
  },
  panelTitle: {
    margin: 0,
    color: tokens.colorNeutralForeground1,
    fontSize: tokens.fontSizeBase400,
    fontWeight: tokens.fontWeightSemibold,
    lineHeight: tokens.lineHeightBase400,
  },
  panelDescription: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
    margin: 0,
  },
  panelActions: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
  },
  panelBody: {
    padding: "16px 20px 20px",
    display: "flex",
    flexDirection: "column",
    rowGap: "12px",
    minWidth: 0,
  },
  panelBodyFlush: {
    padding: 0,
  },
  pageHeader: {
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
    marginBottom: "4px",
  },
  pageHeaderRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px 20px",
    flexWrap: "wrap",
  },
  pageHeaderText: {
    display: "flex",
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: "12px",
    rowGap: "4px",
    minWidth: 0,
    flex: "1 1 260px",
  },
  pageTitle: {
    margin: 0,
    fontSize: tokens.fontSizeBase600,
    lineHeight: tokens.lineHeightBase600,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground1,
  },
  pageDescription: {
    margin: 0,
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase400,
    maxWidth: "78ch",
  },
  pageActions: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: "8px",
    flexWrap: "wrap",
    maxWidth: "100%",
    minWidth: 0,
  },
  back: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
  },
  notice: {
    borderRadius: tokens.borderRadiusLarge,
  },
  statePanel: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "10px",
    minHeight: "120px",
    padding: "28px",
    color: tokens.colorNeutralForeground2,
  },
  emptyState: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    rowGap: "10px",
    padding: "28px 20px",
    textAlign: "center",
    border: `1px dashed ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground2,
  },
  emptyTitle: {
    margin: 0,
    fontSize: tokens.fontSizeBase400,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground1,
  },
  emptyBody: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase300,
    maxWidth: "60ch",
  },
  json: {
    margin: 0,
    padding: "14px 16px",
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground3,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    color: tokens.colorNeutralForeground1,
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
    overflow: "auto",
    maxHeight: "480px",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  },
  kvGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
    gap: "14px 20px",
  },
  kv: {
    display: "flex",
    flexDirection: "column",
    rowGap: "2px",
    minWidth: 0,
  },
  kvLabel: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    margin: 0,
  },
  kvValue: {
    color: tokens.colorNeutralForeground1,
    fontSize: tokens.fontSizeBase300,
    margin: 0,
    overflowWrap: "anywhere",
  },
  mono: {
    fontFamily: tokens.fontFamilyMonospace,
  },
  messageTitle: {
    fontWeight: tokens.fontWeightSemibold,
  },
  pagination: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    columnGap: "10px",
    flexWrap: "wrap",
    paddingTop: "4px",
  },
  toolbarWrap: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: "10px",
    rowGap: "8px",
  },
});

const badgeColors: Record<BadgeTone, "success" | "warning" | "danger" | "informative" | "subtle"> = {
  success: "success",
  warning: "warning",
  danger: "danger",
  info: "informative",
  neutral: "subtle",
};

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
  return (
    <Badge appearance="tint" color={badgeColors[resolvedTone]} size="small" shape="rounded">
      {label ?? value}
    </Badge>
  );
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
  const styles = useStyles();
  const fluentIntent = intent === "success" ? "success" : intent === "error" ? "error" : intent === "warning" ? "warning" : "info";
  return (
    <MessageBar intent={fluentIntent} layout="multiline" className={styles.notice}>
      <MessageBarBody>{children}</MessageBarBody>
      {onDismiss ? (
        <MessageBarActions
          containerAction={
            <Button
              appearance="transparent"
              size="small"
              icon={<DismissRegular />}
              aria-label="Dismiss message"
              onClick={onDismiss}
            />
          }
        />
      ) : null}
    </MessageBar>
  );
}

export function PageHeader({
  title,
  actions,
  back,
}: {
  title: string;
  /** Accepted for compatibility; screens do not render subtitles. */
  description?: ReactNode;
  actions?: ReactNode;
  back?: ReactNode;
}) {
  const styles = useStyles();
  return (
    <header className={styles.pageHeader}>
      <div className={styles.pageHeaderRow}>
        <div className={styles.pageHeaderText}>
          {back ? <div className={styles.back}>{back}</div> : null}
          <Title2 as="h1" className={styles.pageTitle}>
            {title}
          </Title2>
        </div>
        {actions ? <div className={styles.pageActions}>{actions}</div> : null}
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
  const styles = useStyles();
  const flush = className.includes("cf-panel--flush");
  return (
    <Card className={`${styles.panel} ${className}`.trim()} appearance="outline">
      {title || actions ? (
        <div className={styles.panelHeader}>
          <div className={styles.panelHeaderText}>
            {title ? <Subtitle1 as="h2" className={styles.panelTitle}>{title}</Subtitle1> : null}
          </div>
          {actions ? <div className={styles.panelActions}>{actions}</div> : null}
        </div>
      ) : null}
      <div className={`${styles.panelBody}${flush ? ` ${styles.panelBodyFlush}` : ""}`}>{children}</div>
    </Card>
  );
}

export function LoadingPanel({ label = "Loading." }: { label?: string }) {
  const styles = useStyles();
  return (
    <div className={styles.statePanel} role="status" aria-live="polite">
      <Spinner size="small" label={label} />
    </div>
  );
}

export function ErrorPanel({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <MessageBar intent="error" layout="multiline">
      <MessageBarBody>
        <MessageBarTitle>Something went wrong.</MessageBarTitle>
        {message}
      </MessageBarBody>
      {onRetry ? (
        <MessageBarActions
          containerAction={
            <Button appearance="secondary" size="small" icon={<ArrowClockwiseRegular />} onClick={onRetry}>
              Try again
            </Button>
          }
        />
      ) : null}
    </MessageBar>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  const styles = useStyles();
  return (
    <div className={styles.emptyState}>
      <h2 className={styles.emptyTitle}>{title}</h2>
      {children ? <div className={styles.emptyBody}>{children}</div> : null}
      {action ? <div>{action}</div> : null}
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
    <Button
      appearance="secondary"
      size="small"
      icon={copied ? <CheckmarkRegular /> : <CopyRegular />}
      onClick={() => void copy()}
    >
      {copied ? "Copied" : label}
    </Button>
  );
}

export function JsonBlock({ value, label, className = "" }: { value: unknown; label?: string; className?: string }) {
  const styles = useStyles();
  const text = typeof value === "string" ? value : prettyJson(value);
  return (
    <pre className={`${styles.json} ${className}`.trim()} tabIndex={0} aria-label={label}>
      <code>{text}</code>
    </pre>
  );
}

export function KeyValue({ label, children, mono = false }: { label: string; children: ReactNode; mono?: boolean }) {
  const styles = useStyles();
  return (
    <div className={styles.kv}>
      <dt className={styles.kvLabel}>{label}</dt>
      <dd className={`${styles.kvValue}${mono ? ` ${styles.mono}` : ""}`}>{children}</dd>
    </div>
  );
}

export { useStyles as useAdminComponentStyles };
