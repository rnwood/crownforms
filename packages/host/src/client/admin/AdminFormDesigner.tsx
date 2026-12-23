import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  Badge,
  Button,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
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
  FlowchartRegular,
  HistoryRegular,
  InfoRegular,
  OpenRegular,
  SaveRegular,
  SettingsRegular,
} from "@fluentui/react-icons";
import {
  convertToForm,
  exportToAchieveTreeWithIssues,
  type ConversionIssue,
  type FormFlow,
  type FormTree,
} from "@crownforms/core";
import {
  FormDesignerWorkspace,
  cloneTree,
  collectTreeExportIssues,
  createBlankTree,
  createInitialFlow,
  downloadTreeJson,
  flowSectionsFromTree,
  parseImportedTree,
  reconcileFlowWithSections,
  reconcilePublishedDefinition,
} from "@crownforms/designer";
import type {
  AdminActionConnector,
  AdminActionConnectorListResponse,
  AdminFormDetailResponse,
  AdminFormVersionSummary,
  AdminLookupSource,
  AdminLookupSourceListResponse,
  AdminLookupTestResponse,
  AdminPublishResponse,
} from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { ErrorPanel, LoadingPanel, Notice, PageHeader, Panel, StatusBadge } from "../components";
import { adminHref, navigate, publicFormHref } from "../router";
import { downloadJson, formatDateTime } from "../format";
import { DataTable, type DataTableColumn } from "./DataTable";
import { FlowEditor } from "./FlowEditor";
import { structureSummary } from "./FormFlowPanel";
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

function collectLookupReferences(tree: FormTree): string[] {
  const refs = new Set<string>();
  const scanField = (field: unknown): void => {
    if (!field || typeof field !== "object") return;
    const props = (field as { props?: Record<string, unknown> }).props;
    if (!props) return;
    const lookup = typeof props.lookup === "string" ? props.lookup.trim() : "";
    if (lookup) refs.add(lookup);
    else if (props.listSource === "lookup") refs.add("lookup");
  };
  const scanForm = (form: { sections?: Array<{ fields?: unknown[] }> } | undefined): void => {
    for (const section of form?.sections ?? []) {
      for (const field of section.fields ?? []) scanField(field);
    }
  };
  scanForm(tree.root);
  for (const subform of Object.values(tree.subforms ?? {})) scanForm(subform);
  return [...refs];
}

function collectResourceWarnings(
  tree: FormTree,
  flow: FormFlow,
  lookupSources: AdminLookupSource[] | undefined,
  connectors: AdminActionConnector[] | undefined,
): string[] {
  if (!lookupSources || !connectors) return [];
  const warnings: string[] = [];
  for (const reference of collectLookupReferences(tree)) {
    const source = lookupSources.find((candidate) => candidate.id === reference || candidate.aliases.includes(reference));
    if (!source) {
      warnings.push(
        `Lookup "${reference}" is not mapped to a data source. Add or map it under Data sources so the field can load choices.`,
      );
    } else if (!source.enabled) {
      warnings.push(`Lookup data source "${source.name}" is disabled. Enable it under Data sources before go-live.`);
    }
  }
  for (const stage of flow.stages) {
    for (const action of stage.actions ?? []) {
      const reference = action.connector?.trim();
      const external = ["email", "webhook", "database", "integration", "custom"].includes(action.type);
      const label = action.title || action.id || action.type;
      if (reference) {
        const connector = connectors.find(
          (candidate) => candidate.id === reference || candidate.aliases.includes(reference),
        );
        if (!connector) {
          warnings.push(
            `Flow action "${label}" in step "${stage.title || stage.id}" references missing connector "${reference}".`,
          );
        } else if (!connector.enabled) {
          warnings.push(`Connector "${connector.name}" used by flow action "${label}" is disabled.`);
        }
      } else if (external) {
        warnings.push(
          `Flow action "${label}" in step "${stage.title || stage.id}" has no connector configured and will fail at runtime.`,
        );
      }
    }
  }
  return warnings;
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
  flowPanel: {
    flex: "1 1 auto",
    minHeight: 0,
    padding: "12px 24px 24px",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    overflow: "auto",
  },
  editorToolbar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "8px",
    padding: "10px 16px",
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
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
  issueList: {
    marginTop: 0,
    marginBottom: 0,
    paddingLeft: "20px",
  },
});

function slugifyFormId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "");
  return slug || "new-form";
}

function formatExportIssue(issue: ConversionIssue): string {
  const path = issue.path ? ` (${issue.path})` : "";
  return `[${issue.severity}] ${issue.code}: ${issue.message}${path}`;
}

type DesignerTab = "flow" | "designer" | "details" | "versions" | "access" | "embed";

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
                <ArrowLeftRegular /> Back to services &amp; flows
              </a>
            }
          />
          <Notice intent="warning">
            No imported example was found in this browser session. Return to Services &amp; flows and choose Import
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
  return <LoadingPanel label="Opening services & flows…" />;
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
      <ArrowLeftRegular /> Back to services &amp; flows
    </a>
  );

  if (loading && !data) {
    return (
      <div className="cf-admin-page">
        <PageHeader title="Flow editor" back={backLink} />
        <LoadingPanel label="Loading flow and form for editing…" />
      </div>
    );
  }
  if (error && !data) {
    return (
      <div className="cf-admin-page">
        <PageHeader title="Flow editor" back={backLink} />
        <ErrorPanel message={error} onRetry={reload} />
      </div>
    );
  }
  if (!data) return null;
  const exported = exportToAchieveTreeWithIssues(data.definition);
  return (
    <AdminDesignerEditor
      basePath={basePath}
      original={data}
      initialTree={exported.tree}
      initialExportIssues={exported.issues}
      publishedVersion={publishedVersion}
    />
  );
}

function AdminDesignerEditor({
  basePath,
  original: initialOriginal,
  initialTree,
  initialExportIssues,
  importSource,
  publishedVersion,
}: {
  basePath: string;
  original: AdminFormDetailResponse | null;
  initialTree: FormTree;
  initialExportIssues?: ConversionIssue[];
  importSource?: string;
  publishedVersion?: string;
}) {
  const styles = useStyles();
  const [original, setOriginal] = useState<AdminFormDetailResponse | null>(initialOriginal);
  const [tree, setTree] = useState<FormTree>(() => cloneTree(initialTree));
  const [baselineTree] = useState<FormTree>(() => cloneTree(initialTree));
  const [baselineFlow] = useState<FormFlow>(() =>
    createInitialFlow(
      initialTree,
      initialOriginal?.definition.flow ?? null,
      initialOriginal?.definition.sections ?? null,
    ),
  );
  const [flowDraft, setFlowDraft] = useState<FormFlow>(() => structuredClone(baselineFlow));
  const [flowSelectedStageId, setFlowSelectedStageId] = useState<string | null>(
    () => baselineFlow.start || baselineFlow.stages[0]?.id || null,
  );
  const [formFocusNodeId, setFormFocusNodeId] = useState<string | undefined>(undefined);
  const [baselineIssues] = useState<ConversionIssue[]>(() => initialExportIssues ?? []);
  const [storedIssues, setStoredIssues] = useState<ConversionIssue[] | null>(() =>
    initialExportIssues ? [...initialExportIssues] : null,
  );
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
  const [tab, setTab] = useState<DesignerTab>("flow");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { data: resourceCatalog } = useLoader(
    () =>
      Promise.all([
        adminApi<AdminLookupSourceListResponse>(basePath, "/lookups")
          .then((response) => response.sources)
          .catch(() => [] as AdminLookupSource[]),
        adminApi<AdminActionConnectorListResponse>(basePath, "/connectors")
          .then((response) => response.connectors)
          .catch(() => [] as AdminActionConnector[]),
      ]).then(([lookupSources, connectors]) => ({ lookupSources, connectors })),
    [basePath],
  );
  const lookupSources = useMemo(
    () =>
      (resourceCatalog?.lookupSources ?? []).map((source) => ({
        id: source.id,
        name: source.name,
        type: source.type,
        aliases: source.aliases,
        enabled: source.enabled,
      })),
    [resourceCatalog?.lookupSources],
  );
  const connectors = resourceCatalog?.connectors ?? [];
  const testLookup: Parameters<typeof FormDesignerWorkspace>[0]["onTestLookup"] = async (
    source,
    inputs,
    lookup,
  ) => {
    const response = await adminApi<AdminLookupTestResponse>(
      basePath,
      `/lookups/${encodeURIComponent(source)}/test`,
      { method: "POST", json: { inputs, lookup } },
    );
    return response.choices;
  };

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

  const flowSections = useMemo(() => {
    try {
      return flowSectionsFromTree(tree, original?.definition.sections ?? null);
    } catch {
      return [];
    }
  }, [tree, original?.definition.sections]);
  const effectiveFlow = useMemo(
    () => (flowSections.length > 0 ? reconcileFlowWithSections(flowDraft, flowSections) : flowDraft),
    [flowDraft, flowSections],
  );
  const selectedFlowStage = effectiveFlow.stages.find((stage) => stage.id === flowSelectedStageId) ?? null;
  const liveExportIssues = useMemo(() => collectTreeExportIssues(tree), [tree]);
  const exportIssues = storedIssues ?? liveExportIssues;
  const resourceWarnings = useMemo(
    () =>
      collectResourceWarnings(
        tree,
        effectiveFlow,
        resourceCatalog?.lookupSources,
        resourceCatalog?.connectors,
      ),
    [tree, effectiveFlow, resourceCatalog],
  );

  const handleFlowChange = (next: FormFlow): void => {
    setFlowDraft(next);
    setStoredIssues(null);
    setDirty(true);
    setActionError(null);
  };

  const handleEditFormFromFlow = (sectionId: string, stageId: string): void => {
    const sectionIndex = flowSections.findIndex((section) => section.id === sectionId);
    setFlowSelectedStageId(stageId);
    setFormFocusNodeId(sectionIndex >= 0 ? `form/s${sectionIndex}` : undefined);
    setTab("designer");
  };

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
    setFlowDraft(structuredClone(baselineFlow));
    setFlowSelectedStageId(baselineFlow.start || baselineFlow.stages[0]?.id || null);
    setFormFocusNodeId(undefined);
    setStoredIssues(initialExportIssues ? [...baselineIssues] : null);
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
      const importedFlow = createInitialFlow(imported);
      setTree(cloneTree(imported));
      setFlowDraft(importedFlow);
      setFlowSelectedStageId(importedFlow.start || importedFlow.stages[0]?.id || null);
      setFormFocusNodeId(undefined);
      setStoredIssues(null);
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
    let convertedResult: ReturnType<typeof convertToForm>;
    let publishIssues: ConversionIssue[];
    try {
      convertedResult = convertToForm(structuredClone(tree));
      publishIssues = exportToAchieveTreeWithIssues(convertedResult.form).issues;
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
      return;
    }
    if (publishIssues.some((issue) => issue.severity === "error")) {
      setActionError(
        `Cannot publish until these export errors are fixed:\n${publishIssues
          .filter((issue) => issue.severity === "error")
          .map(formatExportIssue)
          .join("\n")}`,
      );
      return;
    }
    if (publishIssues.length > 0) {
      const preview = publishIssues.slice(0, 8).map(formatExportIssue).join("\n");
      const more = publishIssues.length > 8 ? `\n... and ${publishIssues.length - 8} more.` : "";
      const proceed = window.confirm(
        `Exporting this form reported ${publishIssues.length} warning${
          publishIssues.length === 1 ? "" : "s"
        }:\n\n${preview}${more}\n\nPublish anyway?`,
      );
      if (!proceed) return;
    }
    setPublishing(true);
    try {
      const definition = reconcilePublishedDefinition(
        original?.definition ?? null,
        convertedResult.form,
        formId,
        tree,
        effectiveFlow,
      );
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
      Back to services &amp; flows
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
      header: "Sections & flow",
      render: (version) => <span className={styles.subtle}>{structureSummary(version)}</span>,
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
              label: original?.selectedVersion === version.version ? "Editing this version" : "Open in flow editor",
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
          <Toolbar aria-label="Flow and form actions">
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
      {resourceWarnings.length > 0 ? (
        <MessageBar intent="warning" data-testid="designer-resource-warnings" style={{ marginTop: 8, flexShrink: 0 }}>
          <MessageBarBody>
            <MessageBarTitle>
              Data source and connector warnings ({resourceWarnings.length})
            </MessageBarTitle>
            <ul className={styles.issueList}>
              {resourceWarnings.map((warning, index) => (
                <li key={`resource-warning-${index}`}>{warning}</li>
              ))}
            </ul>
            <Text size={200}>
              Review and add missing data sources or connectors under Build before go-live.
            </Text>
          </MessageBarBody>
        </MessageBar>
      ) : null}
      {exportIssues.length > 0 ? (
        <MessageBar
          intent={exportIssues.some((issue) => issue.severity === "error") ? "error" : "warning"}
          data-testid="designer-export-issues"
          style={{ marginTop: 8, flexShrink: 0 }}
        >
          <MessageBarBody>
            <MessageBarTitle>
              Export issues ({exportIssues.length}) — review before publishing
            </MessageBarTitle>
            <ul className={styles.issueList}>
              {exportIssues.map((issue, index) => (
                <li key={`${issue.code}-${issue.path ?? ""}-${index}`}>
                  <code>{issue.severity === "error" ? "Error" : "Warning"}</code> <code>{issue.code}</code>:{" "}
                  {issue.message}
                  {issue.path ? <span className={styles.subtle}> ({issue.path})</span> : null}
                </li>
              ))}
            </ul>
          </MessageBarBody>
        </MessageBar>
      ) : null}

      <TabList
        selectedValue={tab}
        onTabSelect={(_event, data) => setTab(data.value as DesignerTab)}
        aria-label="Form flow and editor sections"
      >
        <Tab value="flow" icon={<FlowchartRegular />}>
          Flow
        </Tab>
        <Tab value="designer" icon={<EditRegular />}>
          Form editor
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
      {tab === "flow" ? (
        <div className={styles.flowPanel}>
          <FlowEditor
            flow={effectiveFlow}
            sections={flowSections}
            selectedStageId={flowSelectedStageId}
            connectors={connectors}
            basePath={basePath}
            onSelectStage={setFlowSelectedStageId}
            onChange={handleFlowChange}
            onEditForm={handleEditFormFromFlow}
          />
        </div>
      ) : null}

      {tab === "designer" ? (
        <>
          <div className={styles.editorToolbar}>
            <Button
              appearance="secondary"
              size="small"
              icon={<ArrowLeftRegular />}
              onClick={() => setTab("flow")}
            >
              Back to flow
            </Button>
            <Text size={200} className={styles.subtle}>
              {selectedFlowStage
                ? `Editing form for flow step: ${selectedFlowStage.title || selectedFlowStage.id}`
                : "Editing the form definition"}
            </Text>
          </div>
          <div className={`cf-admin-designer-canvas ${styles.canvas}`}>
            <FormDesignerWorkspace
              tree={tree}
              initialSelectedNodeId={formFocusNodeId}
              lookupSources={lookupSources}
              onTestLookup={testLookup}
              onChange={(next) => {
                setTree(next);
                setStoredIssues(null);
                setDirty(true);
                setActionError(null);
              }}
              mode="gds"
              embedded
            />
          </div>
        </>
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
                {stats.sections} sections · {stats.fields} fields · {stats.subforms} subforms ·{" "}
                {effectiveFlow.stages.length} flow stages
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
