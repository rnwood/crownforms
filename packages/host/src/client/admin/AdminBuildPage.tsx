import { useMemo, useState, type DragEvent, type FormEvent } from "react";
import {
  Badge,
  Button,
  Field,
  Input,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  Textarea,
  Toolbar,
  ToolbarButton,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  AddRegular,
  ArrowClockwiseRegular,
  ArrowDownloadRegular,
  ChevronDownRegular,
  CodeRegular,
  DeleteRegular,
  EditRegular,
  FolderRegular,
  FormRegular,
  HistoryRegular,
  IncognitoRegular,
  OpenRegular,
  PeopleTeamRegular,
  SearchRegular,
  SettingsRegular,
} from "@fluentui/react-icons";
import type { AccessMeta, AdminContainer } from "../../auth-types";
import type { AdminFormListItem } from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { EmptyState, ErrorPanel, LoadingPanel, Notice, PageHeader, Panel } from "../components";
import { Link, adminHref, navigate, publicFormHref } from "../router";
import { formatDateTime } from "../format";
import { AccessGrants } from "./AccessGrants";
import { AdminImportExampleDialog } from "./AdminImportExampleDialog";
import { AdminModal } from "./AdminModal";
import { FlowBadges, flowCountsSummary } from "./FormFlowPanel";
import { FormEmbedDialog } from "./FormEmbedDialog";
import { FormVersionsDialog } from "./FormVersionsDialog";
import { RowActionsMenu } from "./GridActions";

interface BuildData {
  forms: AdminFormListItem[];
  containers: AdminContainer[];
  meta: AccessMeta;
}

const useStyles = makeStyles({
  stack: {
    display: "flex",
    flexDirection: "column",
    rowGap: "14px",
  },
  filters: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "10px",
    padding: "14px 16px",
  },
  search: {
    minWidth: "280px",
    flex: "1 1 280px",
    maxWidth: "480px",
  },
  flowFilter: {
    minWidth: "170px",
  },
  pageHint: {
    margin: 0,
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase300,
  },
  tableWrap: {
    width: "100%",
    overflowX: "auto",
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  table: {
    minWidth: "980px",
  },
  clickableRow: {
    cursor: "pointer",
    ":hover": {
      backgroundColor: tokens.colorNeutralBackground1Hover,
    },
  },
  headerCell: {
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground2,
    backgroundColor: tokens.colorNeutralBackground2,
    whiteSpace: "nowrap",
  },
  row: {
    verticalAlign: "top",
  },
  containerRow: {
    backgroundColor: tokens.colorNeutralBackground2,
  },
  dropTarget: {
    outline: `2px dashed ${tokens.colorBrandStroke1}`,
    outlineOffset: "-2px",
    backgroundColor: tokens.colorBrandBackground2,
  },
  dragging: {
    opacity: 0.55,
  },
  formRow: {
    backgroundColor: tokens.colorNeutralBackground1,
  },
  nameCell: {
    minWidth: "280px",
  },
  treeName: {
    display: "flex",
    alignItems: "flex-start",
    gap: "8px",
    minWidth: 0,
  },
  treeIcon: {
    marginTop: "3px",
    flexShrink: 0,
    color: tokens.colorNeutralForeground2,
  },
  expandButton: {
    flexShrink: 0,
    minWidth: "20px",
    width: "20px",
    paddingLeft: 0,
    paddingRight: 0,
  },
  chevronCollapsed: {
    transform: "rotate(-90deg)",
  },
  primary: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    flexWrap: "wrap",
    fontWeight: tokens.fontWeightSemibold,
  },
  formLink: {
    color: tokens.colorBrandForegroundLink,
    fontWeight: tokens.fontWeightSemibold,
    textDecoration: "none",
    fontSize: tokens.fontSizeBase300,
    ":hover": { textDecoration: "underline" },
  },
  mono: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
  },
  subtle: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    marginTop: "2px",
  },
  badges: {
    display: "flex",
    flexWrap: "wrap",
    gap: "4px",
    marginTop: "4px",
  },
  flowCell: {
    minWidth: "190px",
  },
  accessIcons: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
  },
  accessIcon: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "28px",
    height: "28px",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground3,
    color: tokens.colorNeutralForeground2,
  },
  accessIconAnonymous: {
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground2,
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: "4px",
  },
  emptyActions: {
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    justifyContent: "center",
  },
  tableCell: {
    verticalAlign: "top",
  },
  dialogStack: {
    display: "flex",
    flexDirection: "column",
    rowGap: "14px",
  },
  hint: {
    margin: 0,
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
  },
});

function SortForms(a: AdminFormListItem, b: AdminFormListItem): number {
  return a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id);
}

export function AdminBuildPage({
  basePath,
  openImportOnMount = false,
}: {
  basePath: string;
  openImportOnMount?: boolean;
}) {
  const styles = useStyles();
  const { data, loading, error, reload } = useLoader<BuildData>(
    () =>
      Promise.all([
        adminApi<{ forms: AdminFormListItem[] }>(basePath, "/forms"),
        adminApi<{ containers: AdminContainer[] }>(basePath, "/containers"),
        adminApi<AccessMeta>(basePath, "/access/meta"),
      ]).then(([forms, containers, meta]) => ({
        forms: forms.forms,
        containers: containers.containers,
        meta,
      })),
    [basePath],
  );

  const [filter, setFilter] = useState("");
  const [flowFilter, setFlowFilter] = useState<"all" | "multi-stage" | "branching" | "single-stage" | "no-flow">("all");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [importOpen, setImportOpen] = useState(openImportOnMount);
  const [embedForm, setEmbedForm] = useState<{ id: string; title: string } | null>(null);
  const [versionsForm, setVersionsForm] = useState<{ id: string; title: string } | null>(null);
  const [editingContainer, setEditingContainer] = useState<AdminContainer | "new" | null>(null);
  const [containerForm, setContainerForm] = useState({
    name: "",
    description: "",
    themeId: "",
    themePlaceholdersText: "{}",
  });
  const [permissionsContainerId, setPermissionsContainerId] = useState<string | null>(() => {
    try {
      return new URLSearchParams(window.location.search).get("containerPermissions");
    } catch {
      return null;
    }
  });
  const closePermissions = (): void => {
    setPermissionsContainerId(null);
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("containerPermissions")) {
        url.searchParams.delete("containerPermissions");
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      // Ignore history failures; the dialog still closes.
    }
  };
  const [movingForm, setMovingForm] = useState<AdminFormListItem | null>(null);
  const [moveContainerId, setMoveContainerId] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragFormId, setDragFormId] = useState<string | null>(null);
  const [dragOverContainerId, setDragOverContainerId] = useState<string | null>(null);

  const forms = data?.forms ?? [];
  const containers = data?.containers ?? [];

  const grouped = useMemo(() => {
    const map = new Map<string, AdminFormListItem[]>();
    for (const container of containers) map.set(container.id, []);
    const unassigned: AdminFormListItem[] = [];
    for (const form of forms) {
      const bucket = form.containerId ? map.get(form.containerId) : undefined;
      if (bucket) bucket.push(form);
      else unassigned.push(form);
    }
    for (const list of map.values()) list.sort(SortForms);
    unassigned.sort(SortForms);
    return { map, unassigned };
  }, [containers, forms]);

  const needle = filter.trim().toLowerCase();
  const matchesFlowFilter = (form: AdminFormListItem): boolean => {
    switch (flowFilter) {
      case "multi-stage":
        return form.flow.isMultiStage;
      case "branching":
        return form.flow.hasBranching;
      case "single-stage":
        return form.flow.stageCount > 0 && !form.flow.isMultiStage;
      case "no-flow":
        return form.flow.stageCount === 0;
      default:
        return true;
    }
  };
  const matchesForm = (form: AdminFormListItem): boolean => {
    if (!matchesFlowFilter(form)) return false;
    if (!needle) return true;
    const flowText = [form.flow.name ?? "", ...form.flow.stages.map((stage) => `${stage.title} ${stage.id} ${stage.type}`)]
      .join(" ")
      .toLowerCase();
    return `${form.title} ${form.id} ${form.description ?? ""} ${form.containerName ?? ""} ${flowText}`
      .toLowerCase()
      .includes(needle);
  };
  const matchesContainer = (container: AdminContainer): boolean =>
    !needle || `${container.name} ${container.description} ${container.id}`.toLowerCase().includes(needle);

  const visibleContainers = useMemo(() => {
    const filtering = Boolean(needle) || flowFilter !== "all";
    return containers
      .map((container) => {
        const allForms = grouped.map.get(container.id) ?? [];
        const matchingForms = allForms.filter(matchesForm);
        if (!filtering) return { container, forms: allForms };
        const selfMatch = matchesContainer(container);
        if (needle && selfMatch && flowFilter === "all") return { container, forms: allForms };
        if (matchingForms.length === 0) return null;
        return { container, forms: matchingForms };
      })
      .filter((entry): entry is { container: AdminContainer; forms: AdminFormListItem[] } => entry !== null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containers, grouped, needle, flowFilter]);
  const visibleUnassigned = useMemo(
    () => grouped.unassigned.filter(matchesForm),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [grouped.unassigned, needle, flowFilter],
  );
  const multiStageCount = forms.filter((form) => form.flow.isMultiStage).length;
  const visibleRows = visibleContainers.reduce((total, entry) => total + 1 + entry.forms.length, 0) + visibleUnassigned.length;

  const permissionsContainer = permissionsContainerId
    ? (containers.find((container) => container.id === permissionsContainerId) ?? null)
    : null;

  const toggleContainer = (id: string): void => {
    setCollapsed((current) => ({ ...current, [id]: !current[id] }));
  };

  const openNewContainer = (): void => {
    setContainerForm({ name: "", description: "", themeId: "", themePlaceholdersText: "{}" });
    setFormError(null);
    setEditingContainer("new");
  };

  const openEditContainer = (container: AdminContainer): void => {
    setContainerForm({
      name: container.name,
      description: container.description,
      themeId: container.themeId ?? "",
      themePlaceholdersText: JSON.stringify(container.themePlaceholders ?? {}, null, 2),
    });
    setFormError(null);
    setEditingContainer(container);
  };

  const parseThemePlaceholders = (rawText: string): Record<string, string> => {
    const placeholderOutput: Record<string, string> = {};
    const raw = rawText.trim();
    if (raw === "") return placeholderOutput;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('Group theme placeholders must be valid JSON, for example {"organisationName": "Example Council"}.');
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Group theme placeholders must be a JSON object of placeholder names to text values.");
    }
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== "string") throw new Error(`Theme placeholder "${key}" must be a string.`);
      placeholderOutput[key] = value;
    }
    return placeholderOutput;
  };

  const saveContainer = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!editingContainer || saving) return;
    setSaving(true);
    setFormError(null);
    try {
      const isNew = editingContainer === "new";
      const themePlaceholders = parseThemePlaceholders(containerForm.themePlaceholdersText);
      const response = await adminApi<{ container: AdminContainer }>(
        basePath,
        isNew ? "/containers" : `/containers/${encodeURIComponent(editingContainer.id)}`,
        {
          method: isNew ? "POST" : "PATCH",
          json: {
            name: containerForm.name,
            description: containerForm.description,
            themeId: containerForm.themeId || null,
            themePlaceholders,
          },
        },
      );
      setEditingContainer(null);
      setNotice(isNew ? `Container "${response.container.name}" created.` : `Container "${response.container.name}" updated.`);
      reload();
    } catch (reason: unknown) {
      setFormError(getErrorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  const deleteContainer = async (container: AdminContainer): Promise<void> => {
    if (
      !window.confirm(
        `Delete the container "${container.name}"? Forms stay published as unassigned and container grants are removed.`,
      )
    ) {
      return;
    }
    setActionError(null);
    try {
      await adminApi(basePath, `/containers/${encodeURIComponent(container.id)}`, { method: "DELETE" });
      setNotice(`Container "${container.name}" deleted. Its forms are now unassigned.`);
      reload();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    }
  };

  const moveFormToContainer = async (form: AdminFormListItem, containerId: string | null): Promise<boolean> => {
    setActionError(null);
    setFormError(null);
    try {
      await adminApi(basePath, `/forms/${encodeURIComponent(form.id)}/access`, {
        method: "PATCH",
        json: { containerId },
      });
      const targetName = containerId ? containers.find((container) => container.id === containerId)?.name : null;
      setNotice(
        targetName
          ? `Moved "${form.title}" to container "${targetName}".`
          : `"${form.title}" is no longer in a container.`,
      );
      setMovingForm(null);
      reload();
      return true;
    } catch (reason: unknown) {
      const message = getErrorMessage(reason);
      setActionError(message);
      setFormError(message);
      return false;
    }
  };

  const openMove = (form: AdminFormListItem): void => {
    setMovingForm(form);
    setMoveContainerId(form.containerId ?? "");
    setFormError(null);
  };

  const saveMove = async (): Promise<void> => {
    if (!movingForm || saving) return;
    setSaving(true);
    await moveFormToContainer(movingForm, moveContainerId || null);
    setSaving(false);
  };

  const handleDragStart = (event: DragEvent<HTMLTableRowElement>, form: AdminFormListItem): void => {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", form.id);
    setDragFormId(form.id);
  };

  const handleDragEnd = (): void => {
    setDragFormId(null);
    setDragOverContainerId(null);
  };

  const handleDragOverContainer = (event: DragEvent<HTMLTableRowElement>, containerId: string): void => {
    if (!dragFormId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (dragOverContainerId !== containerId) setDragOverContainerId(containerId);
  };

  const handleDropOnContainer = (event: DragEvent<HTMLTableRowElement>, containerId: string): void => {
    event.preventDefault();
    const formId = dragFormId || event.dataTransfer.getData("text/plain");
    setDragFormId(null);
    setDragOverContainerId(null);
    const form = forms.find((candidate) => candidate.id === formId);
    if (!form || form.containerId === containerId) return;
    void moveFormToContainer(form, containerId);
  };

  const openDesigner = (formId: string): void => {
    navigate(adminHref(basePath, `/designer?form=${encodeURIComponent(formId)}`));
  };

  const designerHref = (formId: string): string =>
    adminHref(basePath, `/designer?form=${encodeURIComponent(formId)}`);

  const collapsedNow = (containerId: string): boolean => Boolean(collapsed[containerId]) && !needle;

  const hasAnything = forms.length > 0 || containers.length > 0;

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Services & flows"
        description="Each service is a form plus the flow of stages, routes and actions that runs it. Containers group services for scoped access. Select a service to open its flow editor, or use Edit form on a step to change its questions."
        actions={
          <Toolbar aria-label="Services and flows actions">
            <ToolbarButton icon={<ArrowClockwiseRegular />} onClick={reload} disabled={loading}>
              Refresh
            </ToolbarButton>
            <Button appearance="secondary" icon={<AddRegular />} onClick={openNewContainer}>
              New container
            </Button>
            <Button as="a" href={adminHref(basePath, "/designer?new=1")} appearance="secondary" icon={<AddRegular />}>
              New form
            </Button>
            <Button appearance="primary" icon={<ArrowDownloadRegular />} onClick={() => setImportOpen(true)}>
              Import example
            </Button>
          </Toolbar>
        }
      />

      <p className={styles.pageHint}>
        Each service is a form plus its flow. Containers group services for scoped access; select a service to open its
        flow editor or filter services by flow shape.
      </p>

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
      {loading && !data ? <LoadingPanel label="Loading services and flows…" /> : null}
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}

      {data && !hasAnything ? (
        <Panel>
          <EmptyState
            title="No services or containers yet"
            action={
              <div className={styles.emptyActions}>
                <Button appearance="primary" icon={<ArrowDownloadRegular />} onClick={() => setImportOpen(true)}>
                  Import example
                </Button>
                <Button as="a" href={adminHref(basePath, "/designer?new=1")} appearance="secondary" icon={<AddRegular />}>
                  New form
                </Button>
                <Button appearance="secondary" icon={<AddRegular />} onClick={openNewContainer}>
                  New container
                </Button>
              </div>
            }
          >
            Create a form, create a container, or import an example into the flow editor. Imported examples and new
            forms are not live until you publish them.
          </EmptyState>
        </Panel>
      ) : null}

      {data && hasAnything ? (
        <Panel className="cf-panel--flush">
          <div className={styles.filters}>
            <Input
              className={styles.search}
              aria-label="Search services and flows"
              contentBefore={<SearchRegular />}
              type="search"
              placeholder="Search services, forms, flow stages, IDs or descriptions"
              value={filter}
              onChange={(event) => setFilter(event.currentTarget.value)}
            />
            <Select
              className={styles.flowFilter}
              aria-label="Filter services by flow"
              value={flowFilter}
              onChange={(event) => setFlowFilter(event.currentTarget.value as typeof flowFilter)}
            >
              <option value="all">All flows</option>
              <option value="multi-stage">Multi-stage</option>
              <option value="branching">Branching</option>
              <option value="single-stage">Single-stage</option>
              <option value="no-flow">No flow</option>
            </Select>
            <Text size={200} style={{ color: tokens.colorNeutralForeground3, marginLeft: "auto" }}>
              {visibleRows} of {containers.length + forms.length} rows · {containers.length} containers · {forms.length} services ·{" "}
              {multiStageCount} multi-stage
            </Text>
          </div>
          {visibleRows === 0 ? (
            <div style={{ padding: "0 16px 16px" }}>
              <EmptyState title="No services or containers match">
                Clear the search or flow filter to see all services and containers.
              </EmptyState>
            </div>
          ) : (
            <div className={styles.tableWrap}>
              <Table role="treegrid" aria-label="Containers and services" size="small" className={styles.table}>
                <TableHeader>
                  <TableRow>
                    <TableHeaderCell className={styles.headerCell}>Container / service</TableHeaderCell>
                    <TableHeaderCell className={styles.headerCell}>Flow</TableHeaderCell>
                    <TableHeaderCell className={styles.headerCell}>Details</TableHeaderCell>
                    <TableHeaderCell className={styles.headerCell}>Access</TableHeaderCell>
                    <TableHeaderCell className={styles.headerCell}>Actions</TableHeaderCell>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleContainers.map(({ container, forms: childForms }) => {
                    const isCollapsed = collapsedNow(container.id);
                    return (
                      <ContainerRows
                        key={`container-group:${container.id}`}
                        container={container}
                        forms={childForms}
                        collapsed={isCollapsed}
                        dragging={dragFormId !== null}
                        isDropTarget={dragOverContainerId === container.id}
                        styles={styles}
                        onToggle={() => toggleContainer(container.id)}
                        onDragOver={(event) => handleDragOverContainer(event, container.id)}
                        onDragLeave={() => {
                          if (dragOverContainerId === container.id) setDragOverContainerId(null);
                        }}
                        onDrop={(event) => handleDropOnContainer(event, container.id)}
                        onOpenPermissions={() => setPermissionsContainerId(container.id)}
                        onEdit={() => openEditContainer(container)}
                        onDelete={() => void deleteContainer(container)}
                        onDesign={openDesigner}
                        onEmbed={(form) => setEmbedForm({ id: form.id, title: form.title })}
                        onVersions={(form) => setVersionsForm({ id: form.id, title: form.title })}
                        onMove={openMove}
                        onDragStartForm={handleDragStart}
                        onDragEndForm={handleDragEnd}
                        draggingFormId={dragFormId}
                        basePath={basePath}
                        designerHref={designerHref}
                      />
                    );
                  })}
                  {visibleUnassigned.map((form) => (
                    <FormRow
                      key={`unassigned:${form.id}`}
                      form={form}
                      level={1}
                      indented={false}
                      styles={styles}
                      basePath={basePath}
                      designerHref={designerHref(form.id)}
                      dragging={dragFormId === form.id}
                      onOpen={() => openDesigner(form.id)}
                      onDragStart={(event) => handleDragStart(event, form)}
                      onDragEnd={handleDragEnd}
                      onEmbed={() => setEmbedForm({ id: form.id, title: form.title })}
                      onVersions={() => setVersionsForm({ id: form.id, title: form.title })}
                      onMove={() => openMove(form)}
                    />
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </Panel>
      ) : null}

      {importOpen ? (
        <AdminImportExampleDialog basePath={basePath} open onClose={() => setImportOpen(false)} />
      ) : null}

      {embedForm ? (
        <FormEmbedDialog basePath={basePath} form={embedForm} open onClose={() => setEmbedForm(null)} />
      ) : null}

      {versionsForm ? (
        <FormVersionsDialog
          basePath={basePath}
          form={versionsForm}
          onClose={() => setVersionsForm(null)}
          onChanged={reload}
        />
      ) : null}

      <AdminModal
        open={editingContainer !== null}
        title={editingContainer === "new" ? "New container" : `Edit ${containerForm.name || "container"}`}
        subtitle="Containers group forms for scoped permission grants and theme inheritance. Assign forms to containers by dragging them onto the container row or using Move."
        onClose={() => setEditingContainer(null)}
        footer={
          <>
            <Button appearance="secondary" onClick={() => setEditingContainer(null)}>
              Cancel
            </Button>
            <Button type="submit" form="build-container-form" appearance="primary" disabled={saving}>
              {saving ? "Saving…" : "Save container"}
            </Button>
          </>
        }
      >
        <form id="build-container-form" className={styles.dialogStack} onSubmit={(event) => void saveContainer(event)}>
          {formError ? (
            <Notice intent="error" onDismiss={() => setFormError(null)}>
              {formError}
            </Notice>
          ) : null}
          <Field label="Container name" required>
            <Input
              value={containerForm.name}
              required
              onChange={(event) => setContainerForm({ ...containerForm, name: event.currentTarget.value })}
            />
          </Field>
          <Field label="Description">
            <Textarea
              rows={2}
              value={containerForm.description}
              onChange={(event) => setContainerForm({ ...containerForm, description: event.currentTarget.value })}
            />
          </Field>
          <Field
            label="Group theme"
            hint="Services in this group inherit this theme unless they choose their own. Default: GDS."
          >
            <Select
              aria-label="Group theme"
              value={containerForm.themeId}
              onChange={(event) => setContainerForm({ ...containerForm, themeId: event.currentTarget.value })}
            >
              <option value="">GDS default (inherit)</option>
              {(data?.meta.themes ?? []).map((theme) => (
                <option key={theme.id} value={theme.id}>
                  {theme.name}
                  {theme.builtIn ? " (default)" : ""}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Group theme placeholders (JSON)"
            hint={'Values for {{placeholders}} in themes for all services in this group, e.g. {"organisationName": "Example Council"}. A service\'s own placeholder values override these.'}
          >
            <Textarea
              aria-label="Group theme placeholders (JSON)"
              rows={2}
              value={containerForm.themePlaceholdersText}
              onChange={(event) =>
                setContainerForm({ ...containerForm, themePlaceholdersText: event.currentTarget.value })
              }
            />
          </Field>
        </form>
      </AdminModal>

      {permissionsContainer && data ? (
        <AdminModal
          open
          title={`Container permissions — ${permissionsContainer.name}`}
          subtitle="These grants apply to every form currently assigned to this container. Grants are additive with top-level and per-form grants."
          onClose={closePermissions}
          footer={
            <Button appearance="primary" onClick={closePermissions}>
              Done
            </Button>
          }
        >
          <AccessGrants
            basePath={basePath}
            scopeType="container"
            scopeId={permissionsContainer.id}
            grants={permissionsContainer.grants}
            meta={data.meta}
            onChanged={reload}
          />
        </AdminModal>
      ) : null}

      <AdminModal
        open={movingForm !== null}
        title={`Move "${movingForm?.title ?? "form"}"`}
        subtitle="Choose the container that should hold this form. Choose No container to leave it unassigned."
        onClose={() => setMovingForm(null)}
        footer={
          <>
            <Button appearance="secondary" onClick={() => setMovingForm(null)}>
              Cancel
            </Button>
            <Button appearance="primary" disabled={saving} onClick={() => void saveMove()}>
              {saving ? "Moving…" : "Move form"}
            </Button>
          </>
        }
      >
        <div className={styles.dialogStack}>
          {formError ? (
            <Notice intent="error" onDismiss={() => setFormError(null)}>
              {formError}
            </Notice>
          ) : null}
          <Field label="Container">
            <Select value={moveContainerId} onChange={(event) => setMoveContainerId(event.currentTarget.value)}>
              <option value="">No container</option>
              {containers.map((container) => (
                <option key={container.id} value={container.id}>
                  {container.name}
                </option>
              ))}
            </Select>
          </Field>
          <p className={styles.hint}>
            Moving a form does not change its published versions or submissions. Container grants apply immediately to the
            forms assigned to the container.
          </p>
        </div>
      </AdminModal>
    </div>
  );
}

function ContainerRows({
  container,
  forms,
  collapsed,
  dragging,
  isDropTarget,
  styles,
  onToggle,
  onDragOver,
  onDragLeave,
  onDrop,
  onOpenPermissions,
  onEdit,
  onDelete,
  onDesign,
  onEmbed,
  onVersions,
  onMove,
  onDragStartForm,
  onDragEndForm,
  draggingFormId,
  basePath,
  designerHref,
}: {
  container: AdminContainer;
  forms: AdminFormListItem[];
  collapsed: boolean;
  dragging: boolean;
  isDropTarget: boolean;
  styles: ReturnType<typeof useStyles>;
  onToggle: () => void;
  onDragOver: (event: DragEvent<HTMLTableRowElement>) => void;
  onDragLeave: () => void;
  onDrop: (event: DragEvent<HTMLTableRowElement>) => void;
  onOpenPermissions: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onDesign: (formId: string) => void;
  onEmbed: (form: AdminFormListItem) => void;
  onVersions: (form: AdminFormListItem) => void;
  onMove: (form: AdminFormListItem) => void;
  onDragStartForm: (event: DragEvent<HTMLTableRowElement>, form: AdminFormListItem) => void;
  onDragEndForm: () => void;
  draggingFormId: string | null;
  basePath: string;
  designerHref: (formId: string) => string;
}) {
  return (
    <>
      <TableRow
        aria-level={1}
        aria-expanded={!collapsed}
        className={mergeClasses(
          styles.row,
          styles.containerRow,
          styles.clickableRow,
          isDropTarget && styles.dropTarget,
        )}
        onClick={(event) => {
          const target = event.target as HTMLElement;
          if (target.closest("button, a, input, select, textarea, [role='menuitem'], [role='menu']")) return;
          onToggle();
        }}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <TableCell className={mergeClasses(styles.tableCell, styles.nameCell)}>
          <div className={styles.treeName}>
            <Button
              appearance="subtle"
              size="small"
              className={styles.expandButton}
              icon={
                <ChevronDownRegular
                  className={collapsed ? styles.chevronCollapsed : undefined}
                  aria-hidden="true"
                />
              }
              aria-label={`${collapsed ? "Expand" : "Collapse"} container ${container.name}`}
              aria-expanded={!collapsed}
              onClick={onToggle}
            />
            <FolderRegular className={styles.treeIcon} aria-hidden="true" />
            <div style={{ minWidth: 0 }}>
              <div className={styles.primary}>
                <Text weight="semibold">{container.name}</Text>
                {dragging ? (
                  <Badge appearance="tint" color="warning" size="small">
                    Drop a form here
                  </Badge>
                ) : null}
              </div>
              {container.description ? <div className={styles.subtle}>{container.description}</div> : null}
            </div>
          </div>
        </TableCell>
        <TableCell className={styles.tableCell} />
        <TableCell className={styles.tableCell}>
          <div>
            {container.formCount} {container.formCount === 1 ? "service" : "services"}
          </div>
          <div className={styles.subtle}>Updated {formatDateTime(container.updatedAt)}</div>
        </TableCell>
        <TableCell className={styles.tableCell} />
        <TableCell className={styles.tableCell}>
          <RowActionsMenu
            label={container.name}
            buttonLabel={`Actions for container ${container.name}`}
            actions={[
              { id: "permissions", label: "Container permissions", icon: <SettingsRegular />, onSelect: onOpenPermissions },
              { id: "edit", label: "Edit container", icon: <EditRegular />, onSelect: onEdit },
              { id: "delete", label: "Delete container", icon: <DeleteRegular />, onSelect: onDelete, danger: true },
            ]}
          />
        </TableCell>
      </TableRow>
      {!collapsed
        ? forms.map((form) => (
            <FormRow
              key={`form:${form.id}`}
              form={form}
              level={2}
              indented
              styles={styles}
              basePath={basePath}
              designerHref={designerHref(form.id)}
              dragging={draggingFormId === form.id}
              onOpen={() => onDesign(form.id)}
              onDragStart={(event) => onDragStartForm(event, form)}
              onDragEnd={onDragEndForm}
              onEmbed={() => onEmbed(form)}
              onVersions={() => onVersions(form)}
              onMove={() => onMove(form)}
            />
          ))
        : null}
    </>
  );
}

function FormRow({
  form,
  level,
  indented,
  styles,
  basePath,
  designerHref,
  dragging,
  onOpen,
  onDragStart,
  onDragEnd,
  onEmbed,
  onVersions,
  onMove,
}: {
  form: AdminFormListItem;
  level: number;
  indented: boolean;
  styles: ReturnType<typeof useStyles>;
  basePath: string;
  designerHref: string;
  dragging: boolean;
  onOpen: () => void;
  onDragStart: (event: DragEvent<HTMLTableRowElement>) => void;
  onDragEnd: () => void;
  onEmbed: () => void;
  onVersions: () => void;
  onMove: () => void;
}) {
  return (
    <TableRow
      aria-level={level}
      draggable
      className={mergeClasses(styles.row, styles.formRow, styles.clickableRow, dragging && styles.dragging)}
      onClick={(event) => {
        const target = event.target as HTMLElement;
        if (target.closest("button, a, input, select, textarea, [role='menuitem'], [role='menu']")) return;
        onOpen();
      }}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
    >
      <TableCell className={mergeClasses(styles.tableCell, styles.nameCell)}>
        {/* Container rows place their folder icon 28px in (20px toggle + 8px gap);
            top-level forms align with containers and child forms indent one more level. */}
        <div className={styles.treeName} style={{ paddingLeft: indented ? "60px" : "28px" }}>
          <FormRegular className={styles.treeIcon} aria-hidden="true" />
          <div style={{ minWidth: 0 }}>
            <Link className={styles.formLink} href={designerHref} title="Open flow editor">
              {form.title}
            </Link>
            {form.description ? <div className={styles.subtle}>{form.description}</div> : null}
          </div>
        </div>
      </TableCell>
      <TableCell className={mergeClasses(styles.tableCell, styles.flowCell)}>
        {form.flow.stageCount === 0 ? (
          <span className={styles.subtle}>No flow</span>
        ) : (
          <>
            <div>{flowCountsSummary(form.flow)}</div>
            <div className={styles.badges}>
              <FlowBadges flow={form.flow} />
            </div>
          </>
        )}
      </TableCell>
      <TableCell className={styles.tableCell}>
        <div className={styles.subtle}>Published {formatDateTime(form.publishedAt)}</div>
      </TableCell>
      <TableCell className={styles.tableCell}>
        <div
          className={styles.accessIcons}
          role="group"
          aria-label={
            form.anonymousCompletable
              ? "Completable by signed-in users and anonymous users"
              : "Completable by signed-in users only"
          }
        >
          <span
            className={styles.accessIcon}
            role="img"
            aria-label="Signed-in users can complete"
            title="Signed-in users can complete (All Authenticated Users)"
          >
            <PeopleTeamRegular />
          </span>
          {form.anonymousCompletable ? (
            <span
              className={mergeClasses(styles.accessIcon, styles.accessIconAnonymous)}
              role="img"
              aria-label="Anonymous users can complete"
              title="Anonymous users can complete (Anonymous Users)"
            >
              <IncognitoRegular />
            </span>
          ) : null}
        </div>
      </TableCell>
      <TableCell className={styles.tableCell}>
        <RowActionsMenu
          label={form.title}
          actions={[
            { id: "design", label: "Open flow editor", icon: <EditRegular />, onSelect: onOpen },
            { id: "embed", label: "Embed", icon: <CodeRegular />, onSelect: onEmbed },
            { id: "versions", label: "Versions", icon: <HistoryRegular />, onSelect: onVersions },
            {
              id: "access",
              label: "Service details & access",
              icon: <SettingsRegular />,
              onSelect: () => navigate(adminHref(basePath, `/forms/${encodeURIComponent(form.id)}`)),
            },
            { id: "move", label: "Move to container", icon: <FolderRegular />, onSelect: onMove },
            {
              id: "public",
              label: "Open public form",
              icon: <OpenRegular />,
              onSelect: () => window.open(publicFormHref(basePath, form.id), "_blank", "noopener,noreferrer"),
            },
          ]}
        />
      </TableCell>
    </TableRow>
  );
}
