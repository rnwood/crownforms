import {
  Body1,
  Button,
  Caption1,
  Card,
  Text,
  Title3,
  Toolbar,
  ToolbarButton,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { AddRegular, ArrowClockwiseRegular, OpenRegular } from "@fluentui/react-icons";
import type { AdminOverview as OverviewData } from "../../admin-types";
import { adminApi } from "../api";
import { useLoader } from "../hooks";
import { ErrorPanel, KeyValue, LinkButton, LoadingPanel, PageHeader, Panel, StatusBadge } from "../components";
import { Icon } from "../icons";
import { adminHref } from "../router";
import { formatBytes, formatDuration } from "../format";

const useStyles = makeStyles({
  statGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
    gap: "14px",
  },
  statLink: {
    textDecoration: "none",
    color: "inherit",
    display: "block",
    borderRadius: tokens.borderRadiusLarge,
    ":focus-visible": {
      outline: `2px solid ${tokens.colorStrokeFocus2}`,
      outlineOffset: "2px",
    },
  },
  statCard: {
    height: "100%",
    boxSizing: "border-box",
    textDecoration: "none",
    color: tokens.colorNeutralForeground1,
    padding: "16px 18px",
    rowGap: "4px",
    cursor: "pointer",
    ":hover": {
      boxShadow: tokens.shadow8,
      borderTopColor: tokens.colorBrandStroke1,
    },
  },
  statCardDanger: {
    borderTopColor: tokens.colorPaletteRedBorder2,
  },
  statLabel: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    fontWeight: tokens.fontWeightSemibold,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
  },
  statValue: {
    fontSize: tokens.fontSizeHero700,
    lineHeight: tokens.lineHeightHero700,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground1,
  },
  statMeta: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
  },
  dashboardGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
    gap: "16px",
    alignItems: "start",
  },
  inlineList: {
    display: "flex",
    flexDirection: "column",
    rowGap: "8px",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  inlineRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: "10px",
  },
  kvGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
    gap: "12px 18px",
    margin: 0,
  },
  quickActions: {
    display: "flex",
    flexDirection: "column",
    rowGap: "6px",
  },
});

export function AdminOverview({ basePath }: { basePath: string }) {
  const styles = useStyles();
  const { data, loading, error, reload } = useLoader(
    () => adminApi<OverviewData>(basePath, "/overview"),
    [basePath],
  );

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Overview"
        description="Operational summary for this CrownForms host."
        actions={
          <Toolbar aria-label="Overview actions">
            <ToolbarButton icon={<ArrowClockwiseRegular />} onClick={reload} disabled={loading}>
              Refresh
            </ToolbarButton>
            <LinkButton href={adminHref(basePath, "/designer?new=1")} appearance="primary" icon={<AddRegular />}>
              New form
            </LinkButton>
          </Toolbar>
        }
      />
      {loading && !data ? <LoadingPanel label="Loading overview." /> : null}
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}
      {data ? (
        <>
          <div className={styles.statGrid}>
            {[
              { label: "Published services", value: data.forms, meta: "Current immutable versions and flows", href: adminHref(basePath, "/forms") },
              { label: "Submissions", value: data.submissions, meta: "Stored completed submissions", href: adminHref(basePath, "/submissions") },
              { label: "Draft sessions", value: data.sessions.draft, meta: `${data.sessions.total} sessions in total`, href: adminHref(basePath, "/sessions?status=draft") },
              { label: "Submitted sessions", value: data.sessions.submitted, meta: "Pinned to submitted state", href: adminHref(basePath, "/sessions?status=submitted") },
              { label: "Outbox pending", value: data.outbox.pending + data.outbox.processing, meta: "Pending or processing actions", href: adminHref(basePath, "/outbox") },
            ].map((item) => (
              <a key={item.label} href={item.href} className={styles.statLink}>
                <Card className={styles.statCard} appearance="outline">
                  <span className={styles.statLabel}>{item.label}</span>
                  <span className={styles.statValue}>{item.value}</span>
                  <span className={styles.statMeta}>{item.meta}</span>
                </Card>
              </a>
            ))}
            <a href={adminHref(basePath, "/outbox?status=failed")} className={styles.statLink}>
              <Card
                className={`${styles.statCard}${data.outbox.failed > 0 ? ` ${styles.statCardDanger}` : ""}`}
                appearance="outline"
              >
                <span className={styles.statLabel}>Outbox failed</span>
                <span className={styles.statValue}>{data.outbox.failed}</span>
                <span className={styles.statMeta}>{data.outbox.delivered} delivered</span>
              </Card>
            </a>
          </div>

          <div className={styles.dashboardGrid}>
            <Panel title="System" description="Host and database runtime information.">
              <dl className={styles.kvGrid}>
                <KeyValue label="Database" mono>
                  {data.database.path}
                </KeyValue>
                <KeyValue label="Database size">{formatBytes(data.database.sizeBytes)}</KeyValue>
                <KeyValue label="Node.js">{data.node}</KeyValue>
                <KeyValue label="Uptime">{formatDuration(data.uptimeSeconds)}</KeyValue>
                <KeyValue label="Host mode">
                  <StatusBadge status="info" label="Fake login enabled" />
                </KeyValue>
              </dl>
            </Panel>

            <Panel title="Outbox health" description="Flow actions queued on submission.">
              <ul className={styles.inlineList}>
                {[
                  ["Pending", data.outbox.pending, "pending"],
                  ["Processing", data.outbox.processing, "processing"],
                  ["Delivered", data.outbox.delivered, "delivered"],
                  ["Failed", data.outbox.failed, "failed"],
                ].map(([label, count, status]) => (
                  <li key={String(label)} className={styles.inlineRow}>
                    <Body1>{label}</Body1>
                    <StatusBadge status={String(status)} label={`${count} ${String(label).toLowerCase()}`} />
                  </li>
                ))}
              </ul>
              <LinkButton href={adminHref(basePath, "/outbox")} appearance="secondary" size="small">
                Open outbox monitor
              </LinkButton>
            </Panel>

            <Panel title="Quick actions" description="Common administration tasks.">
              <div className={styles.quickActions}>
                <LinkButton href={adminHref(basePath, "/forms")} appearance="subtle" icon={<Icon name="forms" size={16} />}>
                  Services &amp; flows
                </LinkButton>
                <LinkButton href={adminHref(basePath, "/submissions")} appearance="subtle" icon={<Icon name="submissions" size={16} />}>
                  Browse submissions
                </LinkButton>
                <LinkButton href={adminHref(basePath, "/maintenance")} appearance="subtle" icon={<Icon name="maintenance" size={16} />}>
                  Backups &amp; retention
                </LinkButton>
                <LinkButton
                  href={`${basePath}/`}
                  appearance="subtle"
                  icon={<OpenRegular />}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open public forms site
                </LinkButton>
              </div>
            </Panel>
          </div>
        </>
      ) : null}
    </div>
  );
}
