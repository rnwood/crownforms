import { useDeferredValue, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  Button,
  FluentProvider,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  webLightTheme,
  type TreeOpenChangeData,
  type TreeOpenChangeEvent,
} from "@fluentui/react-components";
import {
  AchieveFormEngine,
  type AchieveField,
  type AchieveForm,
  type AchieveSection,
  type FormTree,
} from "@crownforms/core";
import { CHOICE_TYPES } from "./constants";
import {
  buildDesignerModel,
  collectBranchIds,
  collectFormulaTokens,
  filterDesignerNodes,
  type DesignerNode,
} from "./designer-model";
import {
  cloneTree,
  deleteDraft,
  draftSlug,
  getDraft,
  loadDrafts,
  newAchieveId,
  newSection,
  newTextField,
  parseDraftSlug,
  saveDraft,
  type StoredDraft,
} from "./designer-store";
import { DesignerHeader } from "./DesignerHeader";
import { createNewFormDraft, saveWorkingDraft } from "./drafts";
import { blankPropsForType, findOwningSection } from "./helpers";
import { downloadTreeJson, parseImportedTree } from "./import-export";
import { NewFormDialog } from "./NewFormDialog";
import { NodeDetailsPanel } from "./NodeDetailsPanel";
import { PreviewPanel } from "./PreviewPanel";
import { StructurePanel } from "./StructurePanel";
import { useDesignerStyles } from "./styles";
import { updateFormInTree } from "./tree-mutations";
import type { DesignerNotice, DesignerPageProps, InspectorTab } from "./types";

export function DesignerPage({
  slug,
  tree,
  mode,
  sourceUrl,
  remote,
  onSelectCorpusForm,
  onPreviewSavedDraft,
  onModeChange,
  onViewChange,
  onExit,
}: DesignerPageProps) {
  const styles = useDesignerStyles();
  const draftIdFromSlug = parseDraftSlug(slug);

  const [workingTree, setWorkingTree] = useState<FormTree>(() => cloneTree(tree));
  const [draftId, setDraftId] = useState<string | null>(draftIdFromSlug);
  const [drafts, setDrafts] = useState<StoredDraft[]>(() => loadDrafts());
  const [dirty, setDirty] = useState(false);
  const [notice, setNotice] = useState<DesignerNotice | null>(null);

  const [filter, setFilter] = useState("");
  const [selectedId, setSelectedId] = useState<string>("");
  const [selectedTab, setSelectedTab] = useState<InspectorTab>("overview");
  const [manualOpenIds, setManualOpenIds] = useState<string[] | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [newDialogOpen, setNewDialogOpen] = useState(false);
  const [newFormName, setNewFormName] = useState("");
  const [newFormDescription, setNewFormDescription] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Reset local state when the underlying document (prop tree) changes because
  // the user switched form/draft through the app router.
  useEffect(() => {
    setWorkingTree(cloneTree(tree));
    setDraftId(parseDraftSlug(slug));
    setDirty(false);
    setFilter("");
    setSelectedTab("overview");
    setManualOpenIds(null);
    setPreviewNonce(0);
    setDrafts(loadDrafts());
  }, [tree, slug]);

  const model = useMemo(() => buildDesignerModel(workingTree), [workingTree]);
  const formulaTokens = useMemo(() => collectFormulaTokens(workingTree), [workingTree]);
  const allOpenIds = useMemo(() => collectBranchIds(model.nodes), [model.nodes]);
  const filteredNodes = useMemo(() => filterDesignerNodes(model.nodes, filter), [model.nodes, filter]);
  const openItems = manualOpenIds ?? (filter.trim() ? collectBranchIds(filteredNodes) : allOpenIds);

  useEffect(() => {
    if (selectedId && model.flat.has(selectedId)) return;
    const firstRootSection = model.nodes[0];
    setSelectedId(firstRootSection?.id ?? "");
  }, [model, selectedId]);

  const selectedNode = model.flat.get(selectedId) ?? model.nodes[0];
  const owningSection = selectedNode ? findOwningSection(model.nodes, selectedNode.id) : null;

  const deferredTree = useDeferredValue(workingTree);
  const query = useMemo(() => {
    if (!sourceUrl) return {};
    try {
      return Object.fromEntries(new URL(sourceUrl).searchParams.entries());
    } catch {
      return {};
    }
  }, [sourceUrl]);

  const previewEngine = useMemo(
    () => new AchieveFormEngine(deferredTree, { mode, query, tokens: { product1: "self" } }),
    // previewNonce recalculates gives a clean preview after "Reset preview".
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [deferredTree, mode, query, previewNonce],
  );
  useEffect(() => () => previewEngine.destroy(), [previewEngine]);

  const evaluateToken = useMemo(
    () => (path: string) => previewEngine.resolveToken(path),
    [previewEngine],
  );

  useEffect(() => {
    document.title = `Designer – ${workingTree.root.formName} – CrownForms`;
  }, [workingTree.root.formName]);

  // -------------------------------------------------------------------------
  // Immutable tree updates
  // -------------------------------------------------------------------------
  const editField = (node: DesignerNode, updater: (field: AchieveField, form: AchieveForm) => void): void => {
    if (node.sectionIndex === undefined || node.fieldIndex === undefined) return;
    setWorkingTree((prev) =>
      updateFormInTree(prev, node.formRef ?? null, (form) => {
        const field = form.sections?.[node.sectionIndex!]?.fields?.[node.fieldIndex!];
        if (field) updater(field, form);
      }),
    );
    setDirty(true);
  };

  const editSection = (node: DesignerNode, updater: (section: AchieveSection, form: AchieveForm) => void): void => {
    if (node.sectionIndex === undefined) return;
    setWorkingTree((prev) =>
      updateFormInTree(prev, node.formRef ?? null, (form) => {
        const section = form.sections?.[node.sectionIndex!];
        if (section) updater(section, form);
      }),
    );
    setDirty(true);
  };

  const patchFieldProps = (node: DesignerNode, patch: Record<string, unknown>): void => {
    editField(node, (field) => {
      field.props = { ...field.props, ...patch };
    });
  };

  const patchSectionProps = (node: DesignerNode, patch: Record<string, unknown>): void => {
    editSection(node, (section) => {
      section.props = { ...section.props, ...patch };
    });
  };

  const patchRootForm = (patch: { formName?: string; formDescription?: string }): void => {
    setWorkingTree((prev) => {
      const next = cloneTree(prev);
      if (patch.formName !== undefined) next.root.formName = patch.formName;
      if (patch.formDescription !== undefined) next.root.formDescription = patch.formDescription;
      return next;
    });
    setDirty(true);
  };

  const changeFieldType = (node: DesignerNode, nextType: string): void => {
    editField(node, (field) => {
      if (field.type === nextType) return;
      field.type = nextType;
      const blank = blankPropsForType(nextType);
      // Preserve the field's identity and authored copy, then add new defaults.
      field.props = { ...field.props, ...blank, label: field.props.label || blank.label || "New question" };
      if (nextType === "subform" && !field.props.formId) {
        const firstSubformEntry = Object.entries(workingTree.subforms ?? {})[0];
        if (firstSubformEntry) {
          field.props.formId = firstSubformEntry[0];
          field.props.formName = firstSubformEntry[1].formName;
        }
      }
      if (CHOICE_TYPES.has(nextType) && !Array.isArray(field.props.listOfValues)) {
        field.props.listOfValues = blank.listOfValues;
      }
      if (nextType === "html" || nextType === "staticText") {
        field.props.content = typeof field.props.content === "string" ? field.props.content : "<p>Add your content here.</p>";
      }
    });
    setSelectedTab("overview");
  };

  const addFieldToOwningSection = (): void => {
    if (!owningSection || owningSection.sectionIndex === undefined) {
      setNotice({ intent: "warning", title: "No section selected", body: "Select a section first, then add a field." });
      return;
    }
    const sectionNode = owningSection;
    const dataNames = new Set(
      (workingTree.root.sections ?? []).flatMap((section) => (section.fields ?? []).map((field) => String(field.props.dataName ?? ""))),
    );
    const existingFieldCount = sectionNode.children.length;
    setWorkingTree((prev) =>
      updateFormInTree(prev, sectionNode.formRef ?? null, (form) => {
        const section = form.sections[sectionNode.sectionIndex!]!;
        section.fields = section.fields ?? [];
        let suffix = section.fields.length + 1;
        let dataName = `newField${suffix}`;
        while (dataNames.has(dataName)) {
          suffix += 1;
          dataName = `newField${suffix}`;
        }
        const field = newTextField("New question", dataName, 0);
        field.props.summaryField = true;
        section.fields.push(field);
      }),
    );
    setDirty(true);
    setFilter("");
    setManualOpenIds((current) => [...new Set([...(current ?? allOpenIds), sectionNode.id])]);
    setSelectedId(`${sectionNode.id}/f${existingFieldCount}`);
    setSelectedTab("overview");
  };

  const addRootSection = (): void => {
    const newCount = (workingTree.root.sections ?? []).length + 1;
    setWorkingTree((prev) => {
      const next = cloneTree(prev);
      next.root.sections = [...(next.root.sections ?? []), newSection(`Section ${newCount}`)];
      return next;
    });
    setDirty(true);
    setFilter("");
    setManualOpenIds((current) => [...new Set([...(current ?? allOpenIds), "form"])]);
    setSelectedId(`form/s${newCount - 1}`);
    setSelectedTab("overview");
    setNotice({ intent: "info", title: "Section added", body: "Select the new section and use “Add field” to add questions." });
  };

  const deleteSelectedField = (): void => {
    if (!selectedNode || selectedNode.kind === "section" || selectedNode.sectionIndex === undefined || selectedNode.fieldIndex === undefined) return;
    if (!window.confirm(`Delete “${selectedNode.label}” from this form definition?`)) return;
    const owner = owningSection;
    const node = selectedNode;
    setWorkingTree((prev) =>
      updateFormInTree(prev, node.formRef ?? null, (form) => {
        const fields = form.sections?.[node.sectionIndex!]?.fields ?? [];
        fields.splice(node.fieldIndex!, 1);
      }),
    );
    setDirty(true);
    setSelectedId(owner?.id ?? model.nodes[0]?.id ?? "");
    setSelectedTab("overview");
  };

  const deleteSelectedSection = (): void => {
    if (!selectedNode || selectedNode.kind !== "section" || selectedNode.sectionIndex === undefined) return;
    const node = selectedNode;
    const form = node.formRef ? workingTree.subforms[node.formRef] : workingTree.root;
    if (!form) return;
    if ((form.sections ?? []).length <= 1) {
      setNotice({ intent: "warning", title: "Cannot delete the last section", body: "A form definition needs at least one section. Add another section first." });
      return;
    }
    if (!window.confirm(`Delete section “${selectedNode.label}” and all of its fields?`)) return;
    const prefix = node.id.replace(/\/s\d+$/, "");
    setWorkingTree((prev) =>
      updateFormInTree(prev, node.formRef ?? null, (target) => {
        target.sections.splice(node.sectionIndex!, 1);
      }),
    );
    setDirty(true);
    setSelectedId(`${prefix}/s0`);
    setSelectedTab("overview");
  };

  const moveSelectedField = (delta: -1 | 1): void => {
    if (!selectedNode || selectedNode.kind === "section" || selectedNode.sectionIndex === undefined || selectedNode.fieldIndex === undefined) return;
    const node = selectedNode;
    const sectionIndex = selectedNode.sectionIndex;
    const fieldIndex = selectedNode.fieldIndex;
    const formRef = node.formRef ?? null;
    const sourceForm = formRef ? workingTree.subforms[formRef] : workingTree.root;
    const fields = sourceForm?.sections?.[sectionIndex]?.fields ?? [];
    const nextIndex = fieldIndex + delta;
    if (nextIndex < 0 || nextIndex >= fields.length) return;
    const sectionPrefix = node.id.replace(/\/f\d+$/, "");
    setWorkingTree((prev) =>
      updateFormInTree(prev, formRef, (form) => {
        const list = form.sections?.[sectionIndex]?.fields;
        if (!list) return;
        [list[fieldIndex], list[nextIndex]] = [list[nextIndex]!, list[fieldIndex]!];
      }),
    );
    setDirty(true);
    setSelectedId(`${sectionPrefix}/f${nextIndex}`);
  };

  // -------------------------------------------------------------------------
  // Drafts, import and export
  // -------------------------------------------------------------------------
  const refreshDrafts = (): StoredDraft[] => {
    const next = loadDrafts();
    setDrafts(next);
    return next;
  };

  const persistDraft = (): string => {
    const { id } = saveWorkingDraft({ draftId, slug, tree: workingTree });
    refreshDrafts();
    setDraftId(id);
    setDirty(false);
    return id;
  };

  const handleSaveDraft = (): void => {
    const wasDraft = Boolean(draftId);
    const id = persistDraft();
    setNotice({ intent: "success", title: "Draft saved", body: "Stored in this browser’s local drafts. Use Export JSON to keep a portable copy." });
    if (!wasDraft) onSelectCorpusForm(draftSlug(id));
  };

  const handlePreview = (): void => {
    if (!dirty && !draftId) {
      onViewChange("preview");
      return;
    }
    const id = dirty ? persistDraft() : draftId!;
    onPreviewSavedDraft(draftSlug(id));
  };

  const handleDiscard = (): void => {
    const saved = draftId ? getDraft(draftId)?.tree : null;
    const restored = saved ?? tree;
    if (!window.confirm("Discard unsaved changes and restore the last saved version?")) return;
    setWorkingTree(cloneTree(restored));
    setDirty(false);
    setFilter("");
    setManualOpenIds(null);
    setSelectedId(buildDesignerModel(restored).nodes[0]?.id ?? "");
    setSelectedTab("overview");
    setPreviewNonce((value) => value + 1);
    setNotice({ intent: "info", title: "Changes discarded", body: "The working copy matches the last saved version." });
  };

  const handleNewForm = (): void => {
    const name = newFormName.trim();
    if (!name) return;
    const id = createNewFormDraft(name, newFormDescription.trim());
    refreshDrafts();
    setNewDialogOpen(false);
    setNewFormName("");
    setNewFormDescription("");
    // Let Fluent's modal dialog finish restoring focus/inert state before the
    // route swaps out this workspace for the new draft.
    window.setTimeout(() => {
      // Fluent's modal focus scope can leave aria-hidden on the React root when
      // the whole designer unmounts during navigation; clear it before routing.
      document.getElementById("root")?.removeAttribute("aria-hidden");
      onSelectCorpusForm(draftSlug(id));
    }, 60);
  };

  const handleExport = (): void => {
    const fileName = downloadTreeJson(workingTree);
    setNotice({ intent: "success", title: "Definition exported", body: `Downloaded ${fileName}.` });
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    try {
      const imported = parseImportedTree(await file.text(), file.name);
      const name = imported.root.formName;
      const id = newAchieveId("AF-Form");
      const now = new Date().toISOString();
      saveDraft({ id, name, createdAt: now, updatedAt: now, tree: imported });
      refreshDrafts();
      onSelectCorpusForm(draftSlug(id));
    } catch (error) {
      setNotice({ intent: "error", title: "Import failed", body: error instanceof Error ? error.message : String(error) });
    }
  };

  const handleDeleteDraft = (): void => {
    if (!draftId) return;
    if (!window.confirm("Delete this saved draft permanently from this browser?")) return;
    deleteDraft(draftId);
    refreshDrafts();
    onExit();
  };

  const handleExit = (): void => {
    if (dirty && !window.confirm("You have unsaved changes. Leave the designer and discard them?")) return;
    onExit();
  };

  const handleSelectForm = (optionValue: string): void => {
    if (!optionValue || optionValue === slug) return;
    if (dirty && !window.confirm("You have unsaved changes in this form. Switching forms will discard them. Continue?")) return;
    onSelectCorpusForm(optionValue);
  };

  const handleOpenChange = (_event: TreeOpenChangeEvent, data: TreeOpenChangeData) => {
    setManualOpenIds([...data.openItems].map(String));
  };

  const handleSelectNode = (id: string): void => {
    setSelectedId(id);
    setSelectedTab("overview");
  };

  const handleSectionNameChange = (name: string): void => {
    if (!selectedNode) return;
    editSection(selectedNode, (section) => {
      section.name = name;
    });
  };

  const distinctTypes = Object.keys(model.stats.types).length;
  const isDraft = Boolean(draftId);

  return (
    <FluentProvider theme={webLightTheme} className={styles.provider}>
      <div className={styles.shell}>
        <DesignerHeader
          slug={slug}
          tree={tree}
          workingTree={workingTree}
          mode={mode}
          sourceUrl={sourceUrl}
          remote={remote}
          drafts={drafts}
          dirty={dirty}
          isDraft={isDraft}
          stats={model.stats}
          distinctTypes={distinctTypes}
          fileInputRef={fileInputRef}
          onNewForm={() => setNewDialogOpen(true)}
          onImportClick={() => fileInputRef.current?.click()}
          onImportFile={(event) => void handleImportFile(event)}
          onExport={handleExport}
          onSaveDraft={handleSaveDraft}
          onDiscard={handleDiscard}
          onDeleteDraft={handleDeleteDraft}
          onPreview={handlePreview}
          onExit={handleExit}
          onSelectForm={handleSelectForm}
          onModeChange={onModeChange}
          styles={styles}
        />

        {notice ? (
          <MessageBar intent={notice.intent} className={styles.notice}>
            <MessageBarBody>
              <MessageBarTitle>{notice.title}</MessageBarTitle>
              {notice.body}
              <div>
                <Button size="small" appearance="transparent" onClick={() => setNotice(null)}>
                  Dismiss
                </Button>
              </div>
            </MessageBarBody>
          </MessageBar>
        ) : null}

        <MessageBar intent="info" className={styles.notice}>
          <MessageBarBody>
            <MessageBarTitle>Full designer — edits stay in this browser until you export them</MessageBarTitle>
            Edit the structure, field properties, choices and formulas, or create a new form/service from a blank
            AchieveForms definition. Save drafts locally, export JSON, or import an existing definition. The live
            preview reflects changes as you type.
          </MessageBarBody>
        </MessageBar>

        <div className={styles.workspace}>
          <StructurePanel
            filteredNodes={filteredNodes}
            selectedNodeId={selectedNode?.id ?? ""}
            filter={filter}
            onFilterChange={setFilter}
            onAddField={addFieldToOwningSection}
            onAddSection={addRootSection}
            onExpandAll={() => setManualOpenIds(allOpenIds)}
            onCollapseAll={() => setManualOpenIds([])}
            openItems={openItems}
            onOpenChange={handleOpenChange}
            onSelectNode={handleSelectNode}
            styles={styles}
          />

          <NodeDetailsPanel
            selectedNode={selectedNode}
            selectedTab={selectedTab}
            onTabChange={setSelectedTab}
            workingTree={workingTree}
            formulaTokens={formulaTokens}
            evaluateToken={evaluateToken}
            onRootFormChange={patchRootForm}
            onSectionNameChange={handleSectionNameChange}
            onFieldPatch={(patch) => {
              if (selectedNode) patchFieldProps(selectedNode, patch);
            }}
            onSectionPatch={(patch) => {
              if (selectedNode) patchSectionProps(selectedNode, patch);
            }}
            onFieldTypeChange={(type) => {
              if (selectedNode) changeFieldType(selectedNode, type);
            }}
            onAddField={addFieldToOwningSection}
            onDeleteSection={deleteSelectedSection}
            onMoveField={moveSelectedField}
            onDeleteField={deleteSelectedField}
            styles={styles}
          />

          <PreviewPanel
            deferredTree={deferredTree}
            mode={mode}
            previewEngine={previewEngine}
            previewNonce={previewNonce}
            onResetPreview={() => setPreviewNonce((value) => value + 1)}
            styles={styles}
          />
        </div>
      </div>

      <NewFormDialog
        open={newDialogOpen}
        onOpenChange={setNewDialogOpen}
        name={newFormName}
        description={newFormDescription}
        onNameChange={setNewFormName}
        onDescriptionChange={setNewFormDescription}
        onCreate={handleNewForm}
        styles={styles}
      />
    </FluentProvider>
  );
}
