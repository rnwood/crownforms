import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  Badge,
  Button,
  Field,
  Input,
  Tab,
  TabList,
  Text,
  Textarea,
  Toolbar,
  ToolbarButton,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowClockwiseRegular,
  ArrowDownloadRegular,
  ArrowLeftRegular,
  ArrowUploadRegular,
  CheckmarkRegular,
  CodeRegular,
  EditRegular,
  HistoryRegular,
  InfoRegular,
  OpenRegular,
  SaveRegular,
  SettingsRegular,
} from "@fluentui/react-icons";
import { convertToForm, exportToAchieveTree, type FormDefinition, type FormTree } from "@crownforms/core";
import {
  FormDesignerWorkspace,
  cloneTree,
  createBlankTree,
  downloadTreeJson,
  parseImportedTree,
} from "@crownforms/designer";
import type { AdminFormDetailResponse, AdminFormVersionSummary, AdminPublishResponse } from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { ErrorPanel, LoadingPanel, Notice, PageHeader, Panel, StatusBadge } from "../components";
import { adminHref, navigate, publicFormHref } from "../router";
import { downloadJson, formatDateTime } from "../format";
import { DataTable, type DataTableColumn } from "./DataTable";
import { FormAccessPanel } from "./FormAccessPanel";
import { FormEmbedInstructions } from "./FormEmbedDialog";
import { RowActionsMenu } from "./GridActions";

export const DESIGNER_IMPORT_STORAGE_KEY = "crownforms.designer.import.v1";

export interface DesignerImportPayload {
  tree: FormTree;
  source?: string;
}

function readImportedTree(): DesignerImportPayload | null {
  try {
    const raw = window.sessionStorage.getItem(DESIGNER_IMPORT_STORAGE_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(DESIGNER_IMPORT_STORAGE_KEY);
    const parsed = JSON.parse(raw) as Partial<DesignerImportPayload>;
    if (parsed?.tree?.root && parsed.tree.subforms) {
      return {
        tree: parsed.tree,
        ...(typeof parsed.source === "string" && parsed.source ? { source: parsed.source } : {}),
      };
    }
  } catch {
    // Ignore storage/parse failures and show the empty designer state.
  }
  return null;
}

const useStyles = makeStyles({
  back: {
    color: tokens.colorBrandForegroundLink,
    textDecoration: "none",
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    fontWeight: tokens.fontWeightSemibold,
    fontSize: tokens.fontSizeBase300,
    ":hover": { textDecoration: "underline" },
  },
  settings: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
    gap: "16px 20px",
    alignItems: "start",
  },
  status: {
    display: "flex",
    flexDirection: "column",
    rowGap: "6px",
    alignItems: "flex-start",
    paddingTop: "22px",
  },
  hiddenInput: {
    display: "none",
  },
  canvas: {
    minWidth: 0,
  },
  stack: {
    display: "flex",
    flexDirection: "column",
    rowGap: "12px",
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
    alignItems: "center",
  },
  subtle: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
});

function slugifyFormId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "");
  return slug || "new-form";
}

/**
 * Merge designer output back into common format for publishing.
 * For existing forms with the same section count, section ids and custom flow
 * definitions are preserved so published versions remain flow-compatible.
 */
function buildPublishedDefinition(
  original: FormDefinition | null,
  converted: FormDefinition,
  formId: string,
  tree: FormTree,
): FormDefinition {
  const next = structuredClone(converted);
  if (original) {
    next.id = original.id;
    if (next.sections.length === original.sections.length) {
      next.sections = next.sections.map((section, index) => ({
        ...section,
        id: original.sections[index]!.id,
      }));
      if (original.flow) {
        const flow = structuredClone(original.flow);
        for (const stage of flow.stages) {
          if (stage.type !== "form" || !stage.sectionId) continue;
          const matched = next.sections.find((section) => section.id === stage.sectionId);
          if (matched) stage.title = matched.title || stage.title;
        }
        next.flow = flow;
      }
    }
    if (original.metadata) next.metadata = { ...(next.metadata ?? {}), ...original.metadata };
  } else {
    next.id = formId;
  }
  const name = tree.root.formName.trim();
  if (name) {
    next.name = name;
    next.title = name;
  }
  if (tree.root.formDescription !== undefined) next.description = tree.root.formDescription;
  return next;
}

type DesignerTab = "designer" | "details" | "versions" | "access" | "embed";

export function AdminFormDesigner({
  basePath,
  searchParams,
}: {
  basePath: string;
  searchParams: URLSearchParams;
}) {
  const version = searchParams.get("version") ?? undefined;
  const isNew = searchParams.get("new") === "1";
  const isImport = searchParams.get("import") === "1";
  const publishedVersion = searchParams.get("published") ?? undefined;
  const formId = searchParams.get("form");
  const styles = useStyles();
  const [imported] = useState<DesignerImportPayload | null>(() => (isImport ? readImportedTree() : null));

  if (isImport) {
    if (!imported) {
      return (
        <div className="cf-admin-page">
          <PageHeader
            title="Import an example"
            back={
              <a className={styles.back} href={adminHref(basePath, "/forms")}>
                <ArrowLeftRegular /> Back to forms &amp; containers
              </a>
            }
          />
          <Notice intent="warning">
            No imported example was found in this browser session. Return to Forms &amp; containers and choose Import
            example again.
          </Notice>
        </div>
      );
    }
    return (
      <AdminDesignerEditor
        key="imported-form"
        basePath={basePath}
        original={null}
        initialTree={imported.tree}
        importSource={imported.source}
      />
    );
  }

  if (isNew) {
    return (
      <AdminDesignerEditor
        key="new-form"
        basePath={basePath}
        original={null}
        initialTree={createBlankTree("New form", "Describe your new form.")}
      />
    );
  }

  if (!formId) {
    return <RedirectToBuild basePath={basePath} />;
  }

  return (
    <AdminDesignerLoader
      key={`${formId}:${version ?? "current"}:${publishedVersion ?? ""}`}
      basePath={basePath}
      formId={formId}
      version={version}
      publishedVersion={publishedVersion}
    />
  );
}

function RedirectToBuild({ basePath }: { basePath: string }) {
  useEffect(() => {
    navigate(adminHref(basePath, "/forms"), { replace: true });
  }, [basePath]);
  return <LoadingPanel label="Opening forms & containers…" />;
}

function AdminDesignerLoader({
  basePath,
  formId,
  version,
  publishedVersion,
}: {
  basePath: string;
  formId: string;
  version?: string;
  publishedVersion?: string;
}) {
  const styles = useStyles();
  const { data, loading, error, reload } = useLoader(
    () =>
      adminApi<AdminFormDetailResponse>(
        basePath,
        `/forms/${encodeURIComponent(formId)}${version ? `?version=${encodeURIComponent(version)}` : ""}`,
      ),
    [basePath, formId, version],
  );
  const backLink = (
    <a className={styles.back} href={adminHref(basePath, "/forms")}>
      <ArrowLeftRegular /> Back to forms &amp; containers
    </a>
  );

  if (loading && !data) {
    return (
      <div className="cf-admin-page">
        <PageHeader title="Form designer" back={backLink} />
        <LoadingPanel label="Loading form for design…" />
      </div>
    );
  }
  if (error && !data) {
    return (
      <div className="cf-admin-page">
        <PageHeader title="Form designer" back={backLink} />
        <ErrorPanel message={error} onRetry={reload} />
      </div>
    );
  }
  if (!data) return null;
  return (
    <AdminDesignerEditor
      basePath={basePath}
      original={data}
      initialTree={exportToAchieveTree(data.definition)}
      publishedVersion={publishedVersion}
    />
  );
}

function AdminDesignerEditor({
  basePath,
  original: initialOriginal,
  initialTree,
  importSource,
  publishedVersion,
}: {
  basePath: string;
  original: AdminFormDetailResponse | null;
  initialTree: FormTree;
  importSource?: string;
  publishedVersion?: string;
}) {
  const styles = useStyles();
  const [original, setOriginal] = useState<AdminFormDetailResponse | null>(initialOriginal);
  const [tree, setTree] = useState<FormTree>(() => cloneTree(initialTree));
  const [baselineTree] = useState<FormTree>(() => cloneTree(initialTree));
  const [dirty, setDirty] = useState(false);
  const [newFormId, setNewFormId] = useState("");
  const [versionLabel, setVersionLabel] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [notice, setNotice] = useState<{ intent: "success" | "info" | "warning" | "error"; text: string } | null>(() => {
    if (publishedVersion) return { intent: "success", text: `Version ${publishedVersion} was published.` };
    if (importSource) {
      return { intent: "info", text: `Imported ${importSource}. Publish to make it a live form.` };
    }
    return null;
  });
  const [actionError, setActionError] = useState<string | null>(null);
  const [activatingVersion, setActivatingVersion] = useState<string | null>(null);
  const [tab, setTab] = useState<DesignerTab>("designer");
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  const stats = useMemo(() => {
    const sections = tree.root.sections ?? [];
    const fields = sections.reduce((total, section) => total + (section.fields?.length ?? 0), 0);
    return { sections: sections.length, fields, subforms: Object.keys(tree.subforms ?? {}).length };
  }, [tree]);

  const backTarget = adminHref(basePath, "/forms");
  const confirmDiscard = (message: string): boolean => !dirty || window.confirm(message);

  const updateRootMeta = (patch: { formName?: string; formDescription?: string }): void => {
    setTree((current) => {
      const next = cloneTree(current);
      if (patch.formName !== undefined) next.root.formName = patch.formName;
      if (patch.formDescription !== undefined) next.root.formDescription = patch.formDescription;
      return next;
    });
    setDirty(true);
    setActionError(null);
  };

  const handleBack = (): void => {
    if (!confirmDiscard("You have unpublished changes. Leave the form designer and discard them?")) return;
    navigate(backTarget);
  };

  const handleReset = (): void => {
    if (!confirmDiscard("Discard your changes and restore the loaded definition?")) return;
    setTree(cloneTree(baselineTree));
    setDirty(false);
    setActionError(null);
    setNotice({ intent: "info", text: "Restored the loaded definition." });
  };

  const handleExport = (): void => {
    const fileName = downloadTreeJson(tree);
    setNotice({ intent: "success", text: `Downloaded ${fileName}.` });
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    try {
      const imported = parseImportedTree(await file.text(), file.name);
      if (dirty && !window.confirm("Replace the current designer contents with the imported file?")) return;
      setTree(cloneTree(imported));
      setDirty(true);
      setActionError(null);
      setNotice({ intent: "info", text: `Imported ${file.name}. Publish to make it available to forms.` });
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    }
  };

  const reloadOriginal = async (): Promise<void> => {
    if (!original) return;
    try {
      const fresh = await adminApi<AdminFormDetailResponse>(
        basePath,
        `/forms/${encodeURIComponent(original.form.id)}`,
      );
      setOriginal(fresh);
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    }
  };

  const switchVersion = (version: string): void => {
    if (!original) return;
    if (!confirmDiscard("You have unpublished changes. Switch versions and discard them?")) return;
    navigate(
      adminHref(
        basePath,
        `/designer?form=${encodeURIComponent(original.form.id)}&version=${encodeURIComponent(version)}`,
      ),
    );
  };

  const activateVersion = async (version: string): Promise<void> => {
    if (!original || activatingVersion) return;
    setActivatingVersion(version);
    setActionError(null);
    try {
      await adminApi<{ form: AdminFormDetailResponse["form"] }>(
        basePath,
        `/forms/${encodeURIComponent(original.form.id)}/versions/${encodeURIComponent(version)}/activate`,
        { method: "POST" },
      );
      setOriginal((current) =>
        current
          ? {
              ...current,
              form: { ...current.form, currentVersion: version },
              versions: current.versions.map((item) => ({ ...item, isCurrent: item.version === version })),
            }
          : current,
      );
      setNotice({ intent: "success", text: `Version ${version} is now the current version for new sessions.` });
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    } finally {
      setActivatingVersion(null);
    }
  };

  const handlePublish = async (): Promise<void> => {
    if (publishing) return;
    setActionError(null);
    setNotice(null);
    const formId = original ? original.form.id : newFormId.trim() || slugifyFormId(tree.root.formName);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(formId)) {
      setActionError("Form ID must start with a letter or number and use only letters, numbers, dots, hyphens or underscores.");
      return;
    }
    if (!tree.root.formName.trim()) {
      setActionError("Enter a form name before publishing.");
      return;
    }
    setPublishing(true);
    try {
      const convertedResult = convertToForm(structuredClone(tree));
      const definition = buildPublishedDefinition(original?.definition ?? null, convertedResult.form, formId, tree);
      const response = await adminApi<AdminPublishResponse>(basePath, "/forms/publish", {
        method: "POST",
        json: {
          definition,
          ...(versionLabel.trim() ? { version: versionLabel.trim() } : {}),
        },
      });
      navigate(
        adminHref(
          basePath,
          `/designer?form=${encodeURIComponent(response.published.formId)}&published=${encodeURIComponent(response.published.version)}`,
        ),
      );
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    } finally {
      setPublishing(false);
    }
  };

  const backButton = (
    <Button appearance="subtle" size="small" icon={<ArrowLeftRegular />} onClick={handleBack}>
      Back to forms &amp; containers
    </Button>
  );

  const versionColumns: DataTableColumn<AdminFormVersionSummary>[] = [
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
          <StatusBadge status="draft" label="Older version" tone="neutral" />
        ),
    },
    { id: "published", header: "Published", render: (version) => formatDateTime(version.publishedAt) },
    {
      id: "structure",
      header: "Structure",
      render: (version) => (
        <span className={styles.subtle}>
          {version.sections} sections · {version.fields} fields · {version.stages} stages
        </span>
      ),
    },
    {
      id: "actions",
      header: <span className="cf-visually-hidden">Actions</span>,
      render: (version) => (
        <RowActionsMenu
          label={`version ${version.version}`}
          actions={[
            {
              id: "open",
              label: original?.selectedVersion === version.version ? "Editing this version" : "Open in designer",
              icon: <EditRegular />,
              onSelect: () => switchVersion(version.version),
              disabled: original?.selectedVersion === version.version,
            },
            {
              id: "current",
              label: activatingVersion === version.version ? "Activating…" : "Make current",
              icon: <CheckmarkRegular />,
              onSelect: () => void activateVersion(version.version),
              disabled: activatingVersion !== null || dirty,
              hidden: version.isCurrent,
            },
          ]}
        />
      ),
    },
  ];

  return (
    <div className="cf-admin-page cf-admin-designer">
      <PageHeader
        title={tree.root.formName || "Untitled form"}
        back={backButton}
        actions={
          <Toolbar aria-label="Designer actions">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className={styles.hiddenInput}
              aria-label="Import form tree JSON"
              onChange={(event) => void handleImportFile(event)}
            />
            {original ? (
              <ToolbarButton
                icon={<OpenRegular />}
                onClick={() => window.open(publicFormHref(basePath, original.form.id), "_blank", "noopener,noreferrer")}
              >
                Preview
              </ToolbarButton>
            ) : null}
            <ToolbarButton icon={<ArrowUploadRegular />} onClick={() => fileInputRef.current?.click()}>
              Import JSON
            </ToolbarButton>
            <ToolbarButton icon={<ArrowDownloadRegular />} onClick={handleExport}>
              Export tree
            </ToolbarButton>
            <ToolbarButton icon={<ArrowClockwiseRegular />} onClick={handleReset} disabled={!dirty}>
              Reset
            </ToolbarButton>
            <ToolbarButton
              appearance="primary"
              icon={<SaveRegular />}
              onClick={() => void handlePublish()}
              disabled={publishing}
            >
              {publishing ? "Publishing…" : "Publish new version"}
            </ToolbarButton>
          </Toolbar>
        }
      />

      {notice ? (
        <Notice intent={notice.intent} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Notice>
      ) : null}
      {actionError ? (
        <Notice intent="error" onDismiss={() => setActionError(null)}>
          {actionError}
        </Notice>
      ) : null}

      <TabList
        selectedValue={tab}
        onTabSelect={(_event, data) => setTab(data.value as DesignerTab)}
        aria-label="Form designer sections"
      >
        <Tab value="designer" icon={<EditRegular />}>
          Designer
        </Tab>
        <Tab value="details" icon={<InfoRegular />}>
          Form details
        </Tab>
        <Tab value="versions" icon={<HistoryRegular />}>
          Versions{original ? ` (${original.versions.length})` : ""}
        </Tab>
        <Tab value="access" icon={<SettingsRegular />}>
          Access &amp; settings
        </Tab>
        <Tab value="embed" icon={<CodeRegular />}>
          Embed
        </Tab>
      </TabList>

      <div className="cf-admin-tab-panel">
      {tab === "designer" ? (
        <div className={`cf-admin-designer-canvas ${styles.canvas}`}>
          <FormDesignerWorkspace
            tree={tree}
            onChange={(next) => {
              setTree(next);
              setDirty(true);
              setActionError(null);
            }}
            mode="gds"
            embedded
          />
        </div>
      ) : null}

      {tab === "details" ? (
        <Panel>
          <div className={styles.settings}>
            <Field label="Form ID">
              {original ? (
                <code>{original.form.id}</code>
              ) : (
                <Input
                  type="text"
                  value={newFormId}
                  placeholder={`Auto: ${slugifyFormId(tree.root.formName)}`}
                  aria-label="New form ID"
                  onChange={(event) => setNewFormId(event.target.value)}
                />
              )}
            </Field>
            <Field label="Form / service name" required>
              <Input
                value={tree.root.formName}
                onChange={(_event, data) => updateRootMeta({ formName: data.value })}
              />
            </Field>
            <Field label="Description">
              <Textarea
                value={tree.root.formDescription ?? ""}
                resize="vertical"
                onChange={(_event, data) => updateRootMeta({ formDescription: data.value })}
              />
            </Field>
            <Field label="New version label (optional)">
              <Input
                id="cf-designer-version"
                type="text"
                value={versionLabel}
                placeholder="e.g. 2026-12 or leave blank"
                onChange={(event) => setVersionLabel(event.target.value)}
              />
            </Field>
            {original ? (
              <Field label="Current version">
                <div className={styles.actions}>
                  <code>{original.form.currentVersion}</code>
                  <Badge appearance="tint" color="informative" size="small">
                    Editing {original.selectedVersion}
                    {original.selectedVersion === original.form.currentVersion ? " (current)" : " (older)"}
                  </Badge>
                </div>
              </Field>
            ) : null}
            <div className={styles.status}>
              <div className={styles.actions}>
                <Badge appearance="tint" color={dirty ? "warning" : "success"} size="small">
                  {dirty ? "Unpublished changes" : "No changes"}
                </Badge>
                {original ? null : (
                  <Badge appearance="tint" color="subtle" size="small">
                    New unpublished form
                  </Badge>
                )}
              </div>
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                {stats.sections} sections · {stats.fields} fields · {stats.subforms} subforms
              </Text>
            </div>
          </div>
        </Panel>
      ) : null}

      {tab === "versions" ? (
        <Panel>
          {original ? (
            <div className={styles.stack}>
              <DataTable
                ariaLabel={`Version history for ${original.form.title}`}
                rows={original.versions}
                getRowKey={(version) => version.version}
                columns={versionColumns}
                onRowActivate={(version) => {
                  if (original.selectedVersion === version.version) return;
                  switchVersion(version.version);
                }}
              />
              <div className={styles.actions}>
                <Button
                  appearance="subtle"
                  size="small"
                  onClick={() => {
                    downloadJson(`${original.form.id}-${original.selectedVersion}.form.json`, original.definition);
                  }}
                >
                  Download loaded definition JSON
                </Button>
                <Button
                  as="a"
                  href={adminHref(basePath, `/forms/${encodeURIComponent(original.form.id)}`)}
                  appearance="subtle"
                  size="small"
                >
                  Open full form detail page
                </Button>
              </div>
            </div>
          ) : (
            <Text>Publish this form to create its first version.</Text>
          )}
        </Panel>
      ) : null}

      {tab === "access" ? (
        <Panel>
          {original?.settings ? (
            <FormAccessPanel
              basePath={basePath}
              formId={original.form.id}
              settings={original.settings}
              grants={original.grants ?? []}
              onChanged={() => {
                void reloadOriginal();
              }}
            />
          ) : (
            <Text>Publish this form before configuring access and permissions.</Text>
          )}
        </Panel>
      ) : null}

      {tab === "embed" ? (
        <Panel>
          {original ? (
            <FormEmbedInstructions
              basePath={basePath}
              form={{ id: original.form.id, title: original.form.title || tree.root.formName }}
            />
          ) : (
            <Text>Publish this form before embedding it.</Text>
          )}
        </Panel>
      ) : null}
      </div>
    </div>
  );
}
