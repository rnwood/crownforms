import { useState } from "react";
import {
  Badge,
  Button,
  Tab,
  TabList,
  Text,
  Toolbar,
  ToolbarButton,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowClockwiseRegular,
  ArrowDownloadRegular,
  ArrowLeftRegular,
  CheckmarkRegular,
  CodeRegular,
  EyeRegular,
  FlowchartRegular,
  HistoryRegular,
  InfoRegular,
  OpenRegular,
} from "@fluentui/react-icons";
import type { AdminFormDetailResponse, AdminFormVersionSummary } from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { CopyButton, ErrorPanel, JsonBlock, KeyValue, LinkButton, LoadingPanel, Notice, PageHeader, Panel, StatusBadge } from "../components";
import { Link, adminHref, navigate, publicFormHref } from "../router";
import { downloadJson, formatDateTime, prettyJson } from "../format";
import { FormEmbedDialog } from "./FormEmbedDialog";
import { FormAccessPanel } from "./FormAccessPanel";
import { FormFlowPanel, structureSummary } from "./FormFlowPanel";
import { DataTable, type DataTableColumn } from "./DataTable";
import { RowActionsMenu } from "./GridActions";

const useStyles = makeStyles({
  back: {
    color: tokens.colorBrandForegroundLink,
    textDecoration: "none",
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    fontSize: tokens.fontSizeBase300,
    fontWeight: tokens.fontWeightSemibold,
    ":hover": { textDecoration: "underline" },
  },
  kvGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
    gap: "14px 20px",
    margin: 0,
  },
  inlineBadges: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    flexWrap: "wrap",
  },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  subtle: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  rowActions: { display: "flex", flexWrap: "wrap", gap: "6px" },
  flowStack: { display: "flex", flexDirection: "column", rowGap: "12px" },
  flowIntro: {
    margin: 0,
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase300,
  },
});

type DetailTab = "overview" | "flow" | "versions" | "json";

export function AdminFormDetail({
  basePath,
  formId,
  searchParams,
}: {
  basePath: string;
  formId: string;
  searchParams: URLSearchParams;
}) {
  const styles = useStyles();
  const [selectedVersion, setSelectedVersion] = useState<string | null>(() => searchParams.get("version"));
  const [tab, setTab] = useState<DetailTab>(() => {
    const requested = searchParams.get("tab");
    return requested === "flow" || requested === "versions" || requested === "json" ? requested : "overview";
  });
  const selectTab = (next: DetailTab): void => {
    setTab(next);
    try {
      const url = new URL(window.location.href);
      if (next === "overview") url.searchParams.delete("tab");
      else url.searchParams.set("tab", next);
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    } catch {
      // Ignore history failures; the tab still changes in the page.
    }
  };
  const [embedOpen, setEmbedOpen] = useState(() => searchParams.get("embed") === "1");
  const [notice, setNotice] = useState<string | null>(() => {
    const published = searchParams.get("published");
    return published ? `Version ${published} was published successfully.` : null;
  });
  const [actionError, setActionError] = useState<string | null>(null);
  const [activating, setActivating] = useState<string | null>(null);

  const { data, loading, error, reload, setData } = useLoader(
    () =>
      adminApi<AdminFormDetailResponse>(
        basePath,
        `/forms/${encodeURIComponent(formId)}${selectedVersion ? `?version=${encodeURIComponent(selectedVersion)}` : ""}`,
      ),
    [basePath, formId, selectedVersion],
  );

  const viewVersion = (version: string | null): void => {
    setActionError(null);
    setSelectedVersion(version);
    navigate(
      adminHref(basePath, `/forms/${encodeURIComponent(formId)}${version ? `?version=${encodeURIComponent(version)}` : ""}`),
      { replace: true },
    );
  };

  const activateVersion = async (version: string): Promise<void> => {
    if (activating) return;
    setActivating(version);
    setActionError(null);
    try {
      await adminApi<{ form: AdminFormDetailResponse["form"] }>(
        basePath,
        `/forms/${encodeURIComponent(formId)}/versions/${encodeURIComponent(version)}/activate`,
        { method: "POST" },
      );
      if (data) {
        setData({
          ...data,
          form: { ...data.form, currentVersion: version },
          versions: data.versions.map((item) => ({ ...item, isCurrent: item.version === version })),
        });
      }
      setNotice(`Version ${version} is now the current version for new sessions.`);
      reload();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    } finally {
      setActivating(null);
    }
  };

  const backLink = (
    <Link className={styles.back} href={adminHref(basePath, "/forms")}>
      <ArrowLeftRegular /> Back to services &amp; flows
    </Link>
  );

  if (loading && !data) {
    return (
      <div className="cf-admin-page">
        <PageHeader title="Service details" back={backLink} />
        <LoadingPanel label="Loading service details…" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="cf-admin-page">
        <PageHeader title="Service details" back={backLink} />
        <ErrorPanel message={error} onRetry={reload} />
      </div>
    );
  }

  if (!data) return null;
  const { form, versions, definition } = data;
  const selectedSummary = versions.find((version) => version.version === data.selectedVersion);
  const flow = selectedSummary?.flow ?? form.flow;
  const designerVersionQuery =
    selectedVersion && selectedVersion !== form.currentVersion
      ? `&version=${encodeURIComponent(selectedVersion)}`
      : "";

  const columns: DataTableColumn<AdminFormVersionSummary>[] = [
    {
      id: "version",
      header: "Version",
      render: (version) => <code>{version.version}</code>,
    },
    {
      id: "status",
      header: "Status",
      render: (version) =>
        version.isCurrent ? (
          <StatusBadge status="delivered" label="Current" tone="success" />
        ) : (
          <StatusBadge status="draft" label="Superseded" tone="neutral" />
        ),
    },
    { id: "published", header: "Published", render: (version) => formatDateTime(version.publishedAt) },
    {
      id: "hash",
      header: "Hash",
      render: (version) => (
        <span className={styles.mono} title={version.hash}>
          {version.hash.slice(0, 12)}…
        </span>
      ),
    },
    {
      id: "structure",
      header: "Sections & flow",
      render: (version) => <span className={styles.subtle}>{structureSummary(version)}</span>,
    },
    {
      id: "actions",
      header: <span className="cf-visually-hidden">Actions</span>,
      render: (version) => {
        const isSelected = version.version === data.selectedVersion;
        return (
          <RowActionsMenu
            label={`version ${version.version}`}
            actions={[
              {
                id: "view",
                label: isSelected ? "Viewing this version" : "View version",
                icon: <EyeRegular />,
                onSelect: () => viewVersion(version.isCurrent ? null : version.version),
                disabled: isSelected,
              },
              {
                id: "current",
                label: activating === version.version ? "Activating…" : "Make current",
                icon: <CheckmarkRegular />,
                onSelect: () => void activateVersion(version.version),
                disabled: activating !== null,
                hidden: version.isCurrent,
              },
            ]}
          />
        );
      },
    },
  ];

  return (
    <div className="cf-admin-page">
      <PageHeader
        title={form.title}
        description={form.description ?? "Published form definition and version history."}
        back={backLink}
        actions={
          <Toolbar aria-label="Form actions">
            <ToolbarButton icon={<ArrowClockwiseRegular />} onClick={reload} disabled={loading}>
              Refresh
            </ToolbarButton>
            <LinkButton
              href={publicFormHref(basePath, form.id)}
              appearance="secondary"
              icon={<OpenRegular />}
              target="_blank"
              rel="noreferrer"
            >
              Open public form
            </LinkButton>
            <Button appearance="secondary" icon={<CodeRegular />} onClick={() => setEmbedOpen(true)}>
              Embed
            </Button>
            <Button
              as="a"
              href={adminHref(
                basePath,
                `/designer?form=${encodeURIComponent(form.id)}${designerVersionQuery}`,
              )}
              appearance="primary"
              icon={<FlowchartRegular />}
            >
              Open flow editor
            </Button>
          </Toolbar>
        }
      />

      {notice ? (
        <Notice intent="success" onDismiss={() => setNotice(null)}>
          {notice}
        </Notice>
      ) : null}
      {actionError ? (
        <Notice intent="error" onDismiss={() => setActionError(null)}>
          {actionError}
        </Notice>
      ) : null}
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}

      <TabList
        selectedValue={tab}
        onTabSelect={(_event, data) => selectTab(data.value as DetailTab)}
        aria-label="Service detail sections"
      >
        <Tab value="overview" icon={<InfoRegular />}>
          Overview &amp; access
        </Tab>
        <Tab value="flow" icon={<FlowchartRegular />}>
          Flow ({flow.stageCount})
        </Tab>
        <Tab value="versions" icon={<HistoryRegular />}>
          Versions ({versions.length})
        </Tab>
        <Tab value="json" icon={<CodeRegular />}>
          Definition JSON
        </Tab>
      </TabList>

      {tab === "overview" ? (
        <>
          <Panel title="Form summary">
            <dl className={styles.kvGrid}>
              <KeyValue label="Form ID" mono>
                {form.id}
              </KeyValue>
              <KeyValue label="Current version">
                <span className={styles.inlineBadges}>
                  <code>{form.currentVersion}</code>
                  {selectedVersion && selectedVersion !== form.currentVersion ? (
                    <Badge appearance="tint" color="important" size="small">Viewing {selectedVersion}</Badge>
                  ) : (
                    <Badge appearance="tint" color="success" size="small">Current</Badge>
                  )}
                </span>
              </KeyValue>
              <KeyValue label="Content hash" mono>
                <span title={form.hash}>{form.hash}</span>
              </KeyValue>
              <KeyValue label="Published">{formatDateTime(form.publishedAt)}</KeyValue>
              <KeyValue label="Versions">{form.versionCount}</KeyValue>
              <KeyValue label="Sections & flow">{structureSummary(form)}</KeyValue>
            </dl>
          </Panel>

          {data.settings ? (
            <Panel
              title="Access and container"
              description="Assign the form to a container or manage per-form and inherited permissions."
            >
              <FormAccessPanel
                key={form.id}
                basePath={basePath}
                formId={form.id}
                settings={data.settings}
                grants={data.grants ?? []}
                onChanged={reload}
              />
            </Panel>
          ) : null}
        </>
      ) : null}

      {tab === "flow" ? (
        <Panel
          title={`Flow — version ${data.selectedVersion}`}
          description="The flow stages, routes and actions that run this service."
          actions={
            <>
              {selectedVersion && selectedVersion !== form.currentVersion ? (
                <Button appearance="subtle" size="small" onClick={() => viewVersion(null)}>
                  View current
                </Button>
              ) : null}
              <LinkButton
                href={adminHref(basePath, `/designer?form=${encodeURIComponent(form.id)}${designerVersionQuery}`)}
                appearance="primary"
                icon={<FlowchartRegular />}
              >
                Open flow editor
              </LinkButton>
            </>
          }
        >
          <div className={styles.flowStack}>
            <p className={styles.flowIntro}>
              The flow is the service people complete: its stages, routes and flow actions. Open the flow editor to change
              steps, routes and actions; use Edit form on a form step to change its questions and conditions.
            </p>
            {selectedVersion && selectedVersion !== form.currentVersion ? (
              <Notice intent="info">
                Viewing the flow for superseded version {data.selectedVersion}. The current version is{" "}
                {form.currentVersion}.
              </Notice>
            ) : null}
            <FormFlowPanel flow={flow} />
          </div>
        </Panel>
      ) : null}

      {tab === "versions" ? (
        <Panel
          title="Versions"
          description="Published versions are immutable. Session records stay pinned to their original version."
        >
          <DataTable
            ariaLabel={`Version history for ${form.title}`}
            rows={versions}
            getRowKey={(version) => version.version}
            columns={columns}
            onRowActivate={(version) => {
              if (version.version === data.selectedVersion) return;
              viewVersion(version.isCurrent ? null : version.version);
            }}
          />
        </Panel>
      ) : null}

      {tab === "json" ? (
        <Panel
          title={`Definition JSON — version ${data.selectedVersion}`}
          description={
            selectedVersion && selectedVersion !== form.currentVersion
              ? `Viewing a superseded version. The current version is ${form.currentVersion}.`
              : "The current published definition as stored on the server."
          }
          actions={
            <>
              {selectedVersion && selectedVersion !== form.currentVersion ? (
                <Button appearance="subtle" size="small" onClick={() => viewVersion(null)}>
                  View current
                </Button>
              ) : null}
              <CopyButton value={prettyJson(definition)} />
              <Button
                appearance="secondary"
                size="small"
                icon={<ArrowDownloadRegular />}
                onClick={() => downloadJson(`${form.id}-${data.selectedVersion}.form.json`, definition)}
              >
                Download
              </Button>
            </>
          }
        >
          <JsonBlock value={definition} label={`Definition JSON for version ${data.selectedVersion}`} />
        </Panel>
      ) : null}

      {embedOpen ? (
        <FormEmbedDialog
          basePath={basePath}
          form={{ id: form.id, title: form.title }}
          open
          onClose={() => setEmbedOpen(false)}
        />
      ) : null}
    </div>
  );
}
