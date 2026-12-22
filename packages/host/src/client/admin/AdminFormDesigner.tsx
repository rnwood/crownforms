import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  convertToForm,
  exportToAchieveTree,
  type FormDefinition,
  type FormTree,
} from "@crownforms/core";
import {
  FormDesignerWorkspace,
  cloneTree,
  createBlankTree,
  downloadTreeJson,
  parseImportedTree,
} from "@crownforms/designer";
import type { AdminFormDetailResponse, AdminPublishResponse } from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { ErrorPanel, LoadingPanel, Notice, PageHeader, StatusBadge } from "../components";
import { Icon } from "../icons";
import { Link, adminHref, navigate } from "../router";
import { AdminDesignerHome } from "./AdminDesignerHome";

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

export function AdminFormDesigner({
  basePath,
  searchParams,
}: {
  basePath: string;
  searchParams: URLSearchParams;
}) {
  const formId = searchParams.get("form");
  const version = searchParams.get("version") ?? undefined;
  const isNew = searchParams.get("new") === "1";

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

  if (!formId) return <AdminDesignerHome basePath={basePath} />;

  return (
    <AdminDesignerLoader
      key={`${formId}:${version ?? "current"}`}
      basePath={basePath}
      formId={formId}
      version={version}
    />
  );
}

function AdminDesignerLoader({
  basePath,
  formId,
  version,
}: {
  basePath: string;
  formId: string;
  version?: string;
}) {
  const { data, loading, error, reload } = useLoader(
    () =>
      adminApi<AdminFormDetailResponse>(
        basePath,
        `/forms/${encodeURIComponent(formId)}${version ? `?version=${encodeURIComponent(version)}` : ""}`,
      ),
    [basePath, formId, version],
  );
  const backLink = (
    <Link className="cf-link cf-back-link" href={adminHref(basePath, "/designer")}>
      <Icon name="arrow-left" size={15} />
      Back to form designer
    </Link>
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
    />
  );
}

function AdminDesignerEditor({
  basePath,
  original,
  initialTree,
}: {
  basePath: string;
  original: AdminFormDetailResponse | null;
  initialTree: FormTree;
}) {
  const [tree, setTree] = useState<FormTree>(() => cloneTree(initialTree));
  const [baselineTree] = useState<FormTree>(() => cloneTree(initialTree));
  const [dirty, setDirty] = useState(false);
  const [newFormId, setNewFormId] = useState("");
  const [versionLabel, setVersionLabel] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [notice, setNotice] = useState<{ intent: "success" | "info" | "error"; text: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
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

  const backTarget = original ? adminHref(basePath, `/forms/${encodeURIComponent(original.form.id)}`) : adminHref(basePath, "/designer");
  const handleBack = (): void => {
    if (dirty && !window.confirm("You have unpublished changes. Leave the form designer and discard them?")) return;
    navigate(backTarget);
  };

  const handleReset = (): void => {
    if (dirty && !window.confirm("Discard your changes and restore the loaded definition?")) return;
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
          `/forms/${encodeURIComponent(response.published.formId)}?version=${encodeURIComponent(response.published.version)}&published=${encodeURIComponent(response.published.version)}`,
        ),
      );
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    } finally {
      setPublishing(false);
    }
  };

  const backButton = (
    <button type="button" className="cf-link cf-back-link cf-link-button" onClick={handleBack}>
      <Icon name="arrow-left" size={15} />
      {original ? "Back to form" : "Back to form designer"}
    </button>
  );

  return (
    <div className="cf-admin-page cf-admin-designer">
      <PageHeader
        title={`${tree.root.formName || "Untitled form"} — form designer`}
        description="Edit the structure, fields, conditions and content with live preview. Publishing converts the definition to crownforms/form and creates a new immutable version."
        back={backButton}
        actions={
          <>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="cf-visually-hidden"
              aria-label="Import form tree JSON"
              onChange={(event) => void handleImportFile(event)}
            />
            <button type="button" className="cf-btn cf-btn--secondary" onClick={() => fileInputRef.current?.click()}>
              Import JSON
            </button>
            <button type="button" className="cf-btn cf-btn--secondary" onClick={handleExport}>
              <Icon name="download" size={15} />
              Export tree
            </button>
            <button type="button" className="cf-btn cf-btn--secondary" onClick={handleReset} disabled={!dirty}>
              Reset
            </button>
            <button
              type="button"
              className="cf-btn cf-btn--primary"
              onClick={() => void handlePublish()}
              disabled={publishing}
            >
              {publishing ? "Publishing…" : "Publish new version"}
            </button>
          </>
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

      <div className="cf-designer-settings">
        <div className="cf-designer-settings__field">
          <span className="cf-form-field__label">Form ID</span>
          {original ? (
            <code className="cf-code-chip">{original.form.id}</code>
          ) : (
            <input
              className="cf-input"
              type="text"
              value={newFormId}
              placeholder={`Auto: ${slugifyFormId(tree.root.formName)}`}
              aria-label="New form ID"
              onChange={(event) => setNewFormId(event.target.value)}
            />
          )}
          <span className="cf-form-field__hint">
            {original
              ? `Editing version ${original.selectedVersion}${original.selectedVersion !== original.form.currentVersion ? ` (current is ${original.form.currentVersion})` : ""}.`
              : "Used in the public URL /forms/{id}. Leave blank to derive it from the form name."}
          </span>
        </div>
        <div className="cf-designer-settings__field">
          <label className="cf-form-field" htmlFor="cf-designer-version">
            <span className="cf-form-field__label">New version label (optional)</span>
            <input
              id="cf-designer-version"
              className="cf-input"
              type="text"
              value={versionLabel}
              placeholder="e.g. 2026-12 or leave blank"
              onChange={(event) => setVersionLabel(event.target.value)}
            />
          </label>
          <span className="cf-form-field__hint">Leave blank to use the content hash prefix.</span>
        </div>
        <div className="cf-designer-settings__status">
          <StatusBadge status={dirty ? "pending" : "delivered"} label={dirty ? "Unpublished changes" : "No changes"} />
          <span className="cf-table-subtle">
            {stats.sections} sections · {stats.fields} fields · {stats.subforms} subforms
          </span>
        </div>
      </div>

      <div className="cf-admin-designer-canvas">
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
    </div>
  );
}
