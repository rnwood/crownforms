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
  ArrowRedoRegular,
  ArrowUndoRegular,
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
  collectSurveyCapabilityWarnings,
  convertToForm,
  exportToAchieveTreeWithIssues,
  type ConversionIssue,
  type FormFlow,
  type FormTree,
  type SurveyCapabilityConfig,
  type SurveyQuestionBankItem,
} from "@crownforms/core";
import {
  FormDesignerWorkspace,
  appendSurveyQuestionBankItemToTree,
  cloneTree,
  collectTreeExportIssues,
  createBlankTree,
  createInitialFlow,
  downloadTreeJson,
  flowSectionsFromTree,
  parseImportedTreeWithIssues,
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
import { AdminSurveyEditor, type SurveyEditorFieldOption } from "./AdminSurveyEditor";

function isSurveyRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function collectSurveyFieldOptions(tree: FormTree): SurveyEditorFieldOption[] {
  const options: SurveyEditorFieldOption[] = [];
  const visit = (fields: FormTree["root"]["sections"][number]["fields"] | undefined): void => {
    for (const field of fields ?? []) {
      const dataName = typeof field.props?.dataName === "string" ? field.props.dataName.trim() : "";
      if (dataName) {
        options.push({
          key: dataName,
          label: typeof field.props?.label === "string" && field.props.label.trim() ? field.props.label.trim() : dataName,
          type: typeof field.type === "string" ? field.type : "unknown",
        });
      }
      const children = (field as { children?: unknown }).children;
      if (Array.isArray(children)) visit(children as FormTree["root"]["sections"][number]["fields"]);
    }
  };
  for (const section of tree.root.sections ?? []) visit(section.fields);
  return options;
}

export const DESIGNER_IMPORT_STORAGE_KEY = "crownforms.designer.import.v1";
const DESIGNER_HISTORY_LIMIT = 50;

interface DesignerDraftPayload {
  tree: FormTree;
  flow: FormFlow;
  updatedAt?: string;
}

function designerDraftStorageKey(draftKey: string): string {
  return `crownforms:designer:draft:v1:${draftKey}`;
}

function isDesignerDraftPayload(value: unknown): value is DesignerDraftPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Partial<DesignerDraftPayload>;
  return Boolean(
    record.tree &&
      typeof record.tree === "object" &&
      record.tree.root &&
      record.tree.subforms &&
      record.flow &&
      typeof record.flow === "object" &&
      Array.isArray(record.flow.stages),
  );
}

function readLocalDesignerDraft(draftKey: string): DesignerDraftPayload | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(designerDraftStorageKey(draftKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return isDesignerDraftPayload(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeLocalDesignerDraft(draftKey: string, payload: DesignerDraftPayload): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(designerDraftStorageKey(draftKey), JSON.stringify(payload));
  } catch {
    // Storage may be unavailable or full; server checkpoints still apply.
  }
}

function clearLocalDesignerDraft(draftKey: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(designerDraftStorageKey(draftKey));
  } catch {
    // Ignore storage failures.
  }
}

export interface DesignerImportPayload {
  tree: FormTree;
  source?: string;
  draftId?: string;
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
        ...(typeof parsed.draftId === "string" && parsed.draftId ? { draftId: parsed.draftId } : {}),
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
        draftKeyOverride={`import:${imported.draftId ?? "legacy"}`}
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
  draftKeyOverride,
}: {
  basePath: string;
  original: AdminFormDetailResponse | null;
  initialTree: FormTree;
  initialExportIssues?: ConversionIssue[];
  importSource?: string;
  publishedVersion?: string;
  draftKeyOverride?: string;
}) {
  const styles = useStyles();
  const draftKey =
    draftKeyOverride ??
    (initialOriginal
      ? `form:${initialOriginal.form.id}:${initialOriginal.selectedVersion}`
      : importSource
        ? "imported"
        : "new");
  const [original, setOriginal] = useState<AdminFormDetailResponse | null>(initialOriginal);
  const [baselineTree] = useState<FormTree>(() => cloneTree(initialTree));
  const [baselineFlow] = useState<FormFlow>(() =>
    createInitialFlow(
      initialTree,
      initialOriginal?.definition.flow ?? null,
      initialOriginal?.definition.sections ?? null,
    ),
  );
  const [restoredLocal] = useState<DesignerDraftPayload | null>(() =>
    publishedVersion ? null : readLocalDesignerDraft(draftKey),
  );
  const [tree, setTree] = useState<FormTree>(() => cloneTree(restoredLocal?.tree ?? initialTree));
  const [flowDraft, setFlowDraft] = useState<FormFlow>(() => structuredClone(restoredLocal?.flow ?? baselineFlow));
  const [flowSelectedStageId, setFlowSelectedStageId] = useState<string | null>(
    () => (restoredLocal?.flow ?? baselineFlow).start || (restoredLocal?.flow ?? baselineFlow).stages[0]?.id || null,
  );
  const treeRef = useRef(tree);
  treeRef.current = tree;
  const flowDraftRef = useRef(flowDraft);
  flowDraftRef.current = flowDraft;
  const [history, setHistory] = useState<{
    past: Array<{ tree: FormTree; flow: FormFlow }>;
    future: Array<{ tree: FormTree; flow: FormFlow }>;
  }>({ past: [], future: [] });
  const historyRef = useRef(history);
  historyRef.current = history;
  const [formFocusNodeId, setFormFocusNodeId] = useState<string | undefined>(undefined);
  const [baselineIssues] = useState<ConversionIssue[]>(() => initialExportIssues ?? []);
  const [storedIssues, setStoredIssues] = useState<ConversionIssue[] | null>(() =>
    initialExportIssues ? [...initialExportIssues] : null,
  );
  const [dirty, setDirty] = useState(() => Boolean(restoredLocal));
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(restoredLocal?.updatedAt ?? null);
  const [draftSaveError, setDraftSaveError] = useState<string | null>(null);
  const [draftBusy, setDraftBusy] = useState(false);
  const [newFormId, setNewFormId] = useState("");
  const [versionLabel, setVersionLabel] = useState("");
  const [publishing, setPublishing] = useState(false);
  const confirmationPageProp = tree.root.props?.crownFormsConfirmationPage;
  const confirmationPageJson = confirmationPageProp ? JSON.stringify(confirmationPageProp, null, 2) : "";
  const surveyConfig: SurveyCapabilityConfig = isSurveyRecord(tree.root.props?.crownFormsSurvey)
    ? (tree.root.props.crownFormsSurvey as SurveyCapabilityConfig)
    : {};
  const surveyFields = useMemo(() => collectSurveyFieldOptions(tree), [tree]);
  const updateSurveyConfig = (next: SurveyCapabilityConfig): void => {
    recordHistory();
    const cloned = JSON.parse(JSON.stringify(next)) as SurveyCapabilityConfig;
    const hasContent = Object.values(cloned).some((value) =>
      Array.isArray(value) ? value.length > 0 : isSurveyRecord(value) ? Object.keys(value).length > 0 : value !== undefined && value !== null && value !== "",
    );
    setTree((current) => {
      const nextTree = cloneTree(current);
      const props = { ...(nextTree.root.props ?? {}) };
      if (hasContent) props.crownFormsSurvey = cloned as Record<string, unknown>;
      else delete props.crownFormsSurvey;
      nextTree.root.props = props;
      return nextTree;
    });
    setStoredIssues(null);
    setDirty(true);
    setActionError(null);
  };
  const addSurveyQuestionToForm = (item: SurveyQuestionBankItem): void => {
    try {
      recordHistory();
      const result = appendSurveyQuestionBankItemToTree(tree, item);
      setTree(result.tree);
      setStoredIssues(null);
      setDirty(true);
      setActionError(null);
      setNotice({
        intent: "success",
        text: `Added "${item.label}" to the form as field "${result.fieldKey}".`,
      });
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    }
  };
  const [confirmationPageText, setConfirmationPageText] = useState(confirmationPageJson);
  const [confirmationPageError, setConfirmationPageError] = useState<string | null>(null);
  useEffect(() => {
    setConfirmationPageText(confirmationPageJson);
    setConfirmationPageError(null);
  }, [confirmationPageJson]);
  const updateConfirmationPage = (text: string): void => {
    const trimmed = text.trim();
    if (!trimmed) {
      setConfirmationPageError(null);
      if (tree.root.props?.crownFormsConfirmationPage !== undefined) {
        recordHistory();
        setTree((current) => {
          const next = cloneTree(current);
          if (next.root.props) {
            const { crownFormsConfirmationPage: _removed, ...rest } = next.root.props;
            next.root.props = rest;
          }
          return next;
        });
        setDirty(true);
      }
      return;
    }
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Confirmation page template must be a JSON object.");
      }
      recordHistory();
      setTree((current) => {
        const next = cloneTree(current);
        next.root.props = { ...(next.root.props ?? {}), crownFormsConfirmationPage: parsed };
        return next;
      });
      setConfirmationPageError(null);
      setStoredIssues(null);
      setDirty(true);
      setActionError(null);
    } catch (reason: unknown) {
      setConfirmationPageError(reason instanceof Error ? reason.message : String(reason));
    }
  };
  const [notice, setNotice] = useState<{ intent: "success" | "info" | "warning" | "error"; text: string } | null>(() => {
    if (publishedVersion) return { intent: "success", text: `Version ${publishedVersion} was published.` };
    if (restoredLocal) {
      return { intent: "info", text: "Recovered your saved draft from this browser. Reset to discard it." };
    }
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

  const recordHistory = (): void => {
    const snapshot = {
      tree: cloneTree(treeRef.current),
      flow: structuredClone(flowDraftRef.current),
    };
    setHistory((current) => ({
      past: [...current.past.slice(-(DESIGNER_HISTORY_LIMIT - 1)), snapshot],
      future: [],
    }));
  };

  const applySnapshot = (snapshot: { tree: FormTree; flow: FormFlow }): void => {
    setTree(cloneTree(snapshot.tree));
    setFlowDraft(structuredClone(snapshot.flow));
    setFlowSelectedStageId((current) =>
      current && snapshot.flow.stages.some((stage) => stage.id === current)
        ? current
        : snapshot.flow.start || snapshot.flow.stages[0]?.id || null,
    );
    setStoredIssues(null);
    setDirty(true);
    setActionError(null);
  };

  const undo = (): void => {
    const current = historyRef.current;
    if (current.past.length === 0) return;
    const previous = current.past[current.past.length - 1]!;
    const present = {
      tree: cloneTree(treeRef.current),
      flow: structuredClone(flowDraftRef.current),
    };
    setHistory({
      past: current.past.slice(0, -1),
      future: [present, ...current.future].slice(0, DESIGNER_HISTORY_LIMIT),
    });
    applySnapshot(previous);
  };

  const redo = (): void => {
    const current = historyRef.current;
    if (current.future.length === 0) return;
    const next = current.future[0]!;
    const present = {
      tree: cloneTree(treeRef.current),
      flow: structuredClone(flowDraftRef.current),
    };
    setHistory({
      past: [...current.past.slice(-(DESIGNER_HISTORY_LIMIT - 1)), present],
      future: current.future.slice(1),
    });
    applySnapshot(next);
  };

  const clearSavedDraft = (): void => {
    clearLocalDesignerDraft(draftKey);
    setDraftSavedAt(null);
    setDraftSaveError(null);
    void adminApi(basePath, `/designer/drafts/${encodeURIComponent(draftKey)}`, { method: "DELETE" }).catch(
      () => undefined,
    );
  };

  useEffect(() => {
    let cancelled = false;
    adminApi<{ draft: DesignerDraftPayload | null }>(
      basePath,
      `/designer/drafts/${encodeURIComponent(draftKey)}`,
    )
      .then((result) => {
        if (cancelled || !result.draft || restoredLocal || dirtyRef.current) return;
        setHistory({ past: [], future: [] });
        setTree(cloneTree(result.draft.tree));
        setFlowDraft(structuredClone(result.draft.flow));
        setFlowSelectedStageId(result.draft.flow.start || result.draft.flow.stages[0]?.id || null);
        setFormFocusNodeId(undefined);
        setStoredIssues(null);
        setDirty(true);
        setActionError(null);
        setDraftSavedAt(result.draft.updatedAt ?? null);
        setNotice({ intent: "info", text: "Recovered your saved draft from the server. Reset to discard it." });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [basePath, draftKey, restoredLocal]);

  useEffect(() => {
    if (!dirty) return;
    const payload: DesignerDraftPayload = {
      tree,
      flow: effectiveFlow,
      updatedAt: new Date().toISOString(),
    };
    writeLocalDesignerDraft(draftKey, payload);
    setDraftSaveError(null);
    const timer = window.setTimeout(() => {
      setDraftBusy(true);
      adminApi<{ draft: DesignerDraftPayload }>(basePath, `/designer/drafts/${encodeURIComponent(draftKey)}`, {
        method: "PUT",
        json: { tree: payload.tree, flow: payload.flow },
      })
        .then((response) => {
          setDraftSavedAt(response.draft?.updatedAt ?? payload.updatedAt ?? null);
          setDraftSaveError(null);
        })
        .catch((reason: unknown) => {
          setDraftSaveError(getErrorMessage(reason));
        })
        .finally(() => {
          setDraftBusy(false);
        });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [basePath, dirty, draftKey, effectiveFlow, tree]);

  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if ((key === "z" && event.shiftKey) || key === "y") {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  });

  const handleFlowChange = (next: FormFlow): void => {
    recordHistory();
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
    recordHistory();
    setTree((current) => {
      const next = cloneTree(current);
      if (patch.formName !== undefined) next.root.formName = patch.formName;
      if (patch.formDescription !== undefined) next.root.formDescription = patch.formDescription;
      return next;
    });
    setStoredIssues(null);
    setDirty(true);
    setActionError(null);
  };

  const handleBack = (): void => {
    if (!confirmDiscard("You have unpublished changes. Leave the form designer and discard them?")) return;
    navigate(backTarget);
  };

  const handleReset = (): void => {
    if (!confirmDiscard("Discard your changes and restore the loaded definition?")) return;
    recordHistory();
    setTree(cloneTree(baselineTree));
    setFlowDraft(structuredClone(baselineFlow));
    setFlowSelectedStageId(baselineFlow.start || baselineFlow.stages[0]?.id || null);
    setFormFocusNodeId(undefined);
    setStoredIssues(initialExportIssues ? [...baselineIssues] : null);
    setDirty(false);
    setActionError(null);
    setDraftBusy(false);
    clearSavedDraft();
    setNotice({ intent: "info", text: "Restored the loaded definition and discarded the saved draft." });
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
      const { tree: imported, issues, sourceFormat, flow: importedDraftFlow } = parseImportedTreeWithIssues(
        new Uint8Array(await file.arrayBuffer()),
        file.name,
      );
      const warningCount = issues.filter((issue) => issue.severity !== "error").length;
      const errorCount = issues.length - warningCount;
      const issueSummary =
        issues.length > 0
          ? ` ${issues.length} conversion issue${issues.length === 1 ? "" : "s"} (${errorCount} error${errorCount === 1 ? "" : "s"}, ${warningCount} warning${warningCount === 1 ? "" : "s"}) were preserved in the export/issue panel.`
          : "";
      if (dirty && !window.confirm("Replace the current designer contents with the imported file?")) return;
      recordHistory();
      const importedFlow = createInitialFlow(imported, importedDraftFlow ?? null);
      setTree(cloneTree(imported));
      setFlowDraft(importedFlow);
      setFlowSelectedStageId(importedFlow.start || importedFlow.stages[0]?.id || null);
      setFormFocusNodeId(undefined);
      setStoredIssues(null);
      setDirty(true);
      setActionError(null);
      setNotice({
        intent: issues.length > 0 ? "warning" : "info",
        text: `Imported ${file.name}${sourceFormat !== "designer-tree" ? ` (${sourceFormat})` : ""}.${issueSummary} Publish to make it available to forms.`,
      });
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
      publishIssues = [
        ...exportToAchieveTreeWithIssues(convertedResult.form).issues,
        ...collectSurveyCapabilityWarnings(convertedResult.form),
      ];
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
      clearSavedDraft();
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
              accept=".json,application/json,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,.xml,text/xml,application/xml,.xhtml,application/xhtml+xml,.yml,.yaml,text/yaml,application/yaml,.txt,text/plain"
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
            <ToolbarButton
              icon={<ArrowUndoRegular />}
              onClick={undo}
              disabled={history.past.length === 0}
              title="Undo (Ctrl+Z)"
            >
              Undo
            </ToolbarButton>
            <ToolbarButton
              icon={<ArrowRedoRegular />}
              onClick={redo}
              disabled={history.future.length === 0}
              title="Redo (Ctrl+Shift+Z)"
            >
              Redo
            </ToolbarButton>
            <span className={styles.subtle} role="status" data-testid="designer-draft-status">
              {draftSaveError
                ? `Draft not saved: ${draftSaveError}`
                : draftBusy
                  ? "Saving draft..."
                  : dirty
                    ? draftSavedAt
                      ? `Draft saved ${new Date(draftSavedAt).toLocaleTimeString()}`
                      : "Saving draft..."
                    : ""}
            </span>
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
                recordHistory();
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
        <>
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
            <Field
              label="Confirmation page template (JSON, optional)"
              validationMessage={confirmationPageError ?? undefined}
              validationState={confirmationPageError ? "error" : "none"}
            >
              <Textarea
                id="cf-designer-confirmation-page"
                value={confirmationPageText}
                resize="vertical"
                rows={6}
                placeholder='{ "title": "Application complete", "nextSteps": ["We will contact you."] }'
                onChange={(event) => setConfirmationPageText(event.currentTarget.value)}
                onBlur={(event) => updateConfirmationPage(event.currentTarget.value)}
              />
            </Field>
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
              Customises the post-submission confirmation page (title, reference label, messages, sections, next steps,
              actions, footer). Leave blank for the GDS default.
            </Text>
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
          <AdminSurveyEditor
            config={surveyConfig}
            fields={surveyFields}
            onChange={updateSurveyConfig}
            onAddQuestionToForm={addSurveyQuestionToForm}
          />
        </>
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
