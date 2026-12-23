import { useDeferredValue, useEffect, useMemo, useState } from "react";
import {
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
  type RendererMode,
} from "@crownforms/core";
import { CHOICE_TYPES } from "./constants";
import { buildDesignerModel, collectBranchIds, collectFormulaTokens, filterDesignerNodes, type DesignerNode } from "./designer-model";
import { cloneTree } from "./designer-store";
import {
  addFieldToFormSection,
  addSectionToForm,
  applyFieldTypeChange,
  blankPropsForType,
  createSubform,
  fieldDataName,
  findOwningSection,
  incompatiblePropsForType,
  renameFieldDataName,
  updateSubformMeta,
} from "./helpers";
import { NodeDetailsPanel } from "./NodeDetailsPanel";
import { PreviewPanel, type PreviewSelectionKeys } from "./PreviewPanel";
import { StructurePanel } from "./StructurePanel";
import { SubformDialog, type SubformDialogValues } from "./SubformDialog";
import { useDesignerStyles } from "./styles";
import { updateFormInTree } from "./tree-mutations";
import type {
  DesignerLookupSourceOption,
  DesignerLookupTester,
  DesignerNotice,
  InspectorTab,
} from "./types";

function slugifyForEngine(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "item"
  );
}

interface PreviewSelectionIndex {
  fields: Map<string, string>;
  sections: Map<string, string>;
}

/** Map runtime engine template keys back to designer structure-tree node ids. */
function buildPreviewSelectionIndex(nodes: DesignerNode[]): PreviewSelectionIndex {
  const fields = new Map<string, string>();
  const sections = new Map<string, string>();
  const walkSections = (sectionNodes: DesignerNode[], prefix: string | null): void => {
    for (const sectionNode of sectionNodes) {
      if (sectionNode.kind !== "section") continue;
      const sectionNumber = (sectionNode.sectionIndex ?? 0) + 1;
      const slug = slugifyForEngine(sectionNode.section?.name ?? "");
      const sectionKey = prefix ? `${prefix}/s${sectionNumber}-${slug}` : `s${sectionNumber}-${slug}`;
      sections.set(sectionKey, sectionNode.id);
      for (const child of sectionNode.children) {
        const dataName = (child.field?.props?.dataName ?? "").trim() || `field${(child.fieldIndex ?? 0) + 1}`;
        const fieldKey = prefix ? `${prefix}/${dataName}` : dataName;
        fields.set(fieldKey, child.id);
        if (child.kind === "subform") {
          walkSections(child.children, fieldKey);
        }
      }
    }
  };
  walkSections(nodes, null);
  return { fields, sections };
}

function findNodeAncestors(nodes: DesignerNode[], targetId: string, trail: string[] = []): string[] | null {
  for (const node of nodes) {
    if (node.id === targetId) return trail;
    const found = findNodeAncestors(node.children, targetId, [...trail, node.id]);
    if (found) return found;
  }
  return null;
}

/** Find the tree id prefix ("form" or ".../sub") for a form definition. */
function findFormPrefix(nodes: DesignerNode[], formRef: string | null): string | null {
  for (const node of nodes) {
    if (node.kind === "section" && (node.formRef ?? null) === (formRef ?? null)) {
      return node.id.replace(/\/s\d+$/, "");
    }
    const found = findFormPrefix(node.children, formRef);
    if (found) return found;
  }
  return null;
}

function findFormSectionNodeId(nodes: DesignerNode[], formRef: string | null, sectionIndex: number): string | null {
  for (const node of nodes) {
    if (
      node.kind === "section" &&
      (node.formRef ?? null) === (formRef ?? null) &&
      node.sectionIndex === sectionIndex
    ) {
      return node.id;
    }
    const found = findFormSectionNodeId(node.children, formRef, sectionIndex);
    if (found) return found;
  }
  return null;
}

type SubformDialogState =
  | { mode: "create"; cloneFrom?: string; targetNodeId?: string }
  | { mode: "edit"; formId: string };

export interface FormDesignerWorkspaceProps {
  tree: FormTree;
  onChange: (tree: FormTree) => void;
  mode?: RendererMode;
  query?: Record<string, string>;
  /** Embedded mode fills its parent height and fits the admin layout. */
  embedded?: boolean;
  /** Optional structure node to select when the workspace mounts (for example from a flow step). */
  initialSelectedNodeId?: string;
  /** Host lookup data sources available for field lookup configuration. */
  lookupSources?: DesignerLookupSourceOption[];
  /** Tests a lookup source with evaluated input values from the designer preview context. */
  onTestLookup?: DesignerLookupTester;
}

/**
 * Controlled three-pane Service Designer form editor workspace: structure tree,
 * node details (overview, logic/conditions, choices, JSON) and live preview.
 * Shared by the playground designer page and the default host admin console.
 */
const EMPTY_QUERY: Record<string, string> = {};

export function FormDesignerWorkspace({
  tree,
  onChange,
  mode = "gds",
  query = EMPTY_QUERY,
  embedded = false,
  initialSelectedNodeId,
  lookupSources,
  onTestLookup,
}: FormDesignerWorkspaceProps) {
  const styles = useDesignerStyles();
  const [selectedId, setSelectedId] = useState(() => {
    const initialModel = buildDesignerModel(tree);
    return initialSelectedNodeId && initialModel.flat.has(initialSelectedNodeId)
      ? initialSelectedNodeId
      : initialModel.nodes[0]?.id ?? "";
  });
  const [selectedTab, setSelectedTab] = useState<InspectorTab>("overview");
  const [filter, setFilter] = useState("");
  const [manualOpenIds, setManualOpenIds] = useState<string[] | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [notice, setNotice] = useState<DesignerNotice | null>(null);
  const [structureOpen, setStructureOpen] = useState(false);
  const [subformDialog, setSubformDialog] = useState<SubformDialogState | null>(null);

  useEffect(() => {
    if (!structureOpen) return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setStructureOpen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [structureOpen]);

  const model = useMemo(() => buildDesignerModel(tree), [tree]);
  const previewIndex = useMemo(() => buildPreviewSelectionIndex(model.nodes), [model.nodes]);
  const selectedPreview = useMemo<PreviewSelectionKeys>(() => {
    if (!selectedId) return {};
    for (const [templateKey, nodeId] of previewIndex.fields) {
      if (nodeId === selectedId) return { fieldTemplateKey: templateKey };
    }
    for (const [templateKey, nodeId] of previewIndex.sections) {
      if (nodeId === selectedId) return { sectionTemplateKey: templateKey };
    }
    return {};
  }, [previewIndex, selectedId]);
  const formulaTokens = useMemo(() => collectFormulaTokens(tree), [tree]);
  const allOpenIds = useMemo(() => collectBranchIds(model.nodes), [model.nodes]);
  const filteredNodes = useMemo(() => filterDesignerNodes(model.nodes, filter), [model.nodes, filter]);
  const openItems = manualOpenIds ?? (filter.trim() ? collectBranchIds(filteredNodes) : allOpenIds);

  useEffect(() => {
    if (selectedId && model.flat.has(selectedId)) return;
    setSelectedId(model.nodes[0]?.id ?? "");
  }, [model, selectedId]);

  const selectedNode = model.flat.get(selectedId) ?? model.nodes[0];
  const owningSection = selectedNode ? findOwningSection(model.nodes, selectedNode.id) : null;

  const deferredTree = useDeferredValue(tree);
  const previewEngine = useMemo(
    () => new AchieveFormEngine(deferredTree, { mode, query, tokens: { product1: "self" } }),
    // previewNonce gives a clean preview after "Reset preview".
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [deferredTree, mode, query, previewNonce],
  );
  useEffect(() => () => previewEngine.destroy(), [previewEngine]);
  const evaluateToken = useMemo(() => (path: string) => previewEngine.resolveToken(path), [previewEngine]);

  const editField = (node: DesignerNode, updater: (field: AchieveField, form: AchieveForm) => void): void => {
    if (node.sectionIndex === undefined || node.fieldIndex === undefined) return;
    onChange(
      updateFormInTree(tree, node.formRef ?? null, (form) => {
        const field = form.sections?.[node.sectionIndex!]?.fields?.[node.fieldIndex!];
        if (field) updater(field, form);
      }),
    );
  };

  const editSection = (node: DesignerNode, updater: (section: AchieveSection, form: AchieveForm) => void): void => {
    if (node.sectionIndex === undefined) return;
    onChange(
      updateFormInTree(tree, node.formRef ?? null, (form) => {
        const section = form.sections?.[node.sectionIndex!];
        if (section) updater(section, form);
      }),
    );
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

  const replaceFieldProps = (node: DesignerNode, props: Record<string, unknown>): void => {
    editField(node, (field) => {
      field.props = props;
    });
  };

  const replaceSectionProps = (node: DesignerNode, props: Record<string, unknown>): void => {
    editSection(node, (section) => {
      section.props = props;
    });
  };

  const patchRootForm = (patch: { formName?: string; formDescription?: string }): void => {
    const next = cloneTree(tree);
    if (patch.formName !== undefined) next.root.formName = patch.formName;
    if (patch.formDescription !== undefined) next.root.formDescription = patch.formDescription;
    onChange(next);
  };

  const patchSubformMeta = (formId: string, patch: { formName?: string; formDescription?: string }): void => {
    const next = updateSubformMeta(tree, formId, patch);
    if (next !== tree) onChange(next);
  };

  const changeFieldType = (node: DesignerNode, nextType: string): void => {
    if (!node.field || node.field.type === nextType) return;
    const removed = incompatiblePropsForType(node.field, nextType);
    if (
      removed.length > 0 &&
      !window.confirm(
        `Changing "${node.label}" from ${node.field.type} to ${nextType} will clear properties that do not apply: ${removed.join(", ")}. Continue?`,
      )
    ) {
      return;
    }
    editField(node, (field) => {
      if (field.type === nextType) return;
      applyFieldTypeChange(field, nextType);
      const blank = blankPropsForType(nextType);
      field.props = { ...field.props, ...blank, label: field.props.label || blank.label || "New question" };
      if (nextType === "subform" && !field.props.formId) {
        const firstSubformEntry = Object.entries(tree.subforms ?? {})[0];
        if (firstSubformEntry) {
          field.props.formId = firstSubformEntry[0];
          field.props.formName = firstSubformEntry[1].formName;
        }
      }
      if (CHOICE_TYPES.has(nextType) && !Array.isArray(field.props.listOfValues)) {
        field.props.listOfValues = blank.listOfValues;
      }
      if (nextType === "html" || nextType === "staticText") {
        field.props.content =
          typeof field.props.content === "string" ? field.props.content : "<p>Add your content here.</p>";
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
    const sectionIndex = sectionNode.sectionIndex!;
    const result = addFieldToFormSection(tree, sectionNode.formRef ?? null, sectionIndex, {
      label: "New question",
      preferredDataName: `newField${sectionNode.children.length + 1}`,
    });
    if (result.fieldIndex < 0) {
      setNotice({ intent: "warning", title: "No section selected", body: "Select a section first, then add a field." });
      return;
    }
    onChange(result.tree);
    setFilter("");
    setManualOpenIds((current) => [...new Set([...(current ?? allOpenIds), sectionNode.id])]);
    setSelectedId(`${sectionNode.id}/f${result.fieldIndex}`);
    setSelectedTab("overview");
    setStructureOpen(false);
  };

  const addRootSection = (targetFormRef?: string | null): void => {
    const formRef = targetFormRef === undefined ? selectedNode?.formRef ?? null : targetFormRef;
    const result = addSectionToForm(tree, formRef);
    if (result.sectionIndex < 0) {
      setNotice({ intent: "warning", title: "Form definition not found", body: "Select a section inside a loaded form or subform first." });
      return;
    }
    onChange(result.tree);
    const prefix = findFormPrefix(model.nodes, formRef) ?? (formRef ? null : "form");
    setFilter("");
    if (prefix) {
      const ancestors = findNodeAncestors(model.nodes, prefix) ?? [];
      setManualOpenIds((current) => [...new Set([...(current ?? allOpenIds), prefix, ...ancestors])]);
      setSelectedId(`${prefix}/s${result.sectionIndex}`);
    }
    setSelectedTab("overview");
    setStructureOpen(false);
  };

  const addFieldToSubform = (formId: string): void => {
    const subform = tree.subforms[formId];
    if (!subform) return;
    if ((subform.sections ?? []).length === 0) {
      const sectionResult = addSectionToForm(tree, formId);
      if (sectionResult.sectionIndex < 0) return;
      const fieldResult = addFieldToFormSection(sectionResult.tree, formId, 0, { label: "New question" });
      onChange(fieldResult.tree);
      return;
    }
    const result = addFieldToFormSection(tree, formId, 0, { label: "New question" });
    if (result.fieldIndex < 0) return;
    onChange(result.tree);
    const sectionNodeId = findFormSectionNodeId(model.nodes, formId, 0);
    const prefix = findFormPrefix(model.nodes, formId);
    if (sectionNodeId && prefix) {
      const ancestors = findNodeAncestors(model.nodes, prefix) ?? [];
      setManualOpenIds((current) => [...new Set([...(current ?? allOpenIds), prefix, ...ancestors])]);
      setSelectedId(`${sectionNodeId}/f${result.fieldIndex}`);
      setSelectedTab("overview");
      setStructureOpen(false);
    } else {
      setNotice({
        intent: "info",
        title: "Added field to subform",
        body: `The new field was added to ${subform.formName || formId}. Link that subform from a subform field to edit it in the tree.`,
      });
    }
  };

  const renameSelectedField = (node: DesignerNode, newName: string): void => {
    if (node.sectionIndex === undefined || node.fieldIndex === undefined) return;
    const owningForm = node.formRef ? tree.subforms[node.formRef] : tree.root;
    const oldName = fieldDataName(node.field);
    const otherUsesName = (owningForm?.sections ?? []).some((section, sectionIndex) =>
      (section.fields ?? []).some(
        (field, fieldIndex) =>
          !(sectionIndex === node.sectionIndex && fieldIndex === node.fieldIndex) &&
          fieldDataName(field) === newName,
      ),
    );
    if (otherUsesName && !window.confirm(`Another field in this form already uses the data name "${newName}". Rename anyway?`)) {
      return;
    }
    const next = renameFieldDataName(
      tree,
      { formRef: node.formRef ?? null, sectionIndex: node.sectionIndex, fieldIndex: node.fieldIndex },
      newName,
    );
    if (next === tree) return;
    onChange(next);
    if (oldName) {
      setNotice({
        intent: "info",
        title: "Renamed field data name",
        body: `References to {${oldName}} were updated to {${newName}} where applicable.`,
      });
    }
  };

  const handleSubformSubmit = (values: SubformDialogValues): void => {
    if (!subformDialog) return;
    if (subformDialog.mode === "edit") {
      const next = updateSubformMeta(tree, subformDialog.formId, {
        formName: values.name,
        formDescription: values.description,
      });
      setSubformDialog(null);
      if (next !== tree) {
        onChange(next);
        setNotice({
          intent: "success",
          title: "Subform updated",
          body: `Saved "${values.name}" (${subformDialog.formId}).`,
        });
      }
      return;
    }
    const result = createSubform(tree, {
      name: values.name,
      description: values.description,
      cloneFrom: values.cloneFrom,
    });
    let nextTree = result.tree;
    const targetNode = subformDialog.targetNodeId ? model.flat.get(subformDialog.targetNodeId) : undefined;
    if (
      targetNode &&
      targetNode.sectionIndex !== undefined &&
      targetNode.fieldIndex !== undefined &&
      targetNode.field?.type === "subform"
    ) {
      nextTree = updateFormInTree(nextTree, targetNode.formRef ?? null, (form) => {
        const field = form.sections?.[targetNode.sectionIndex!]?.fields?.[targetNode.fieldIndex!];
        if (!field) return;
        field.props.formId = result.id;
        field.props.formName = values.name;
        field.props.form = `"${result.id}"`;
      });
    }
    setSubformDialog(null);
    onChange(nextTree);
    setNotice({
      intent: "success",
      title: values.cloneFrom ? "Subform cloned" : "Subform created",
      body: `Created "${values.name}" with id ${result.id}.${targetNode ? " Linked to the selected subform field." : ""}`,
    });
  };

  const moveSelectedSection = (delta: -1 | 1): void => {
    if (!selectedNode || selectedNode.kind !== "section" || selectedNode.sectionIndex === undefined) return;
    const node = selectedNode;
    const formRef = node.formRef ?? null;
    const sectionIndex = node.sectionIndex!;
    const sourceForm = formRef ? tree.subforms[formRef] : tree.root;
    const sections = sourceForm?.sections ?? [];
    const nextIndex = sectionIndex + delta;
    if (nextIndex < 0 || nextIndex >= sections.length) return;
    const prefix = node.id.replace(/\/s\d+$/, "");
    onChange(
      updateFormInTree(tree, formRef, (form) => {
        const list = form.sections;
        if (!list) return;
        [list[sectionIndex], list[nextIndex]] = [list[nextIndex]!, list[sectionIndex]!];
      }),
    );
    setSelectedId(`${prefix}/s${nextIndex}`);
  };

  const deleteSelectedField = (): void => {
    if (!selectedNode || selectedNode.kind === "section" || selectedNode.sectionIndex === undefined || selectedNode.fieldIndex === undefined) {
      return;
    }
    if (!window.confirm(`Delete "${selectedNode.label}" from this form definition?`)) return;
    const owner = owningSection;
    const node = selectedNode;
    onChange(
      updateFormInTree(tree, node.formRef ?? null, (form) => {
        const fields = form.sections?.[node.sectionIndex!]?.fields ?? [];
        fields.splice(node.fieldIndex!, 1);
      }),
    );
    setSelectedId(owner?.id ?? model.nodes[0]?.id ?? "");
    setSelectedTab("overview");
  };

  const deleteSelectedSection = (): void => {
    if (!selectedNode || selectedNode.kind !== "section" || selectedNode.sectionIndex === undefined) return;
    const node = selectedNode;
    const form = node.formRef ? tree.subforms[node.formRef] : tree.root;
    if (!form) return;
    if ((form.sections ?? []).length <= 1) {
      setNotice({
        intent: "warning",
        title: "Cannot delete the last section",
        body: "A form definition needs at least one section. Add another section first.",
      });
      return;
    }
    if (!window.confirm(`Delete section "${selectedNode.label}" and all of its fields?`)) return;
    const prefix = node.id.replace(/\/s\d+$/, "");
    onChange(
      updateFormInTree(tree, node.formRef ?? null, (target) => {
        target.sections.splice(node.sectionIndex!, 1);
      }),
    );
    setSelectedId(`${prefix}/s0`);
    setSelectedTab("overview");
  };

  const moveSelectedField = (delta: -1 | 1): void => {
    if (!selectedNode || selectedNode.kind === "section" || selectedNode.sectionIndex === undefined || selectedNode.fieldIndex === undefined) {
      return;
    }
    const node = selectedNode;
    const sectionIndex = selectedNode.sectionIndex;
    const fieldIndex = selectedNode.fieldIndex;
    const formRef = node.formRef ?? null;
    const sourceForm = formRef ? tree.subforms[formRef] : tree.root;
    const fields = sourceForm?.sections?.[sectionIndex]?.fields ?? [];
    const nextIndex = fieldIndex + delta;
    if (nextIndex < 0 || nextIndex >= fields.length) return;
    const sectionPrefix = node.id.replace(/\/f\d+$/, "");
    onChange(
      updateFormInTree(tree, formRef, (form) => {
        const list = form.sections?.[sectionIndex]?.fields;
        if (!list) return;
        [list[fieldIndex], list[nextIndex]] = [list[nextIndex]!, list[fieldIndex]!];
      }),
    );
    setSelectedId(`${sectionPrefix}/f${nextIndex}`);
  };

  const handleOpenChange = (_event: TreeOpenChangeEvent, data: TreeOpenChangeData): void => {
    setManualOpenIds([...data.openItems].map(String));
  };

  const handleSelectNode = (id: string): void => {
    setSelectedId(id);
    setSelectedTab("overview");
    setStructureOpen(false);
  };

  const handleSelectPreviewNode = (keys: PreviewSelectionKeys): void => {
    const targetId =
      (keys.fieldTemplateKey ? previewIndex.fields.get(keys.fieldTemplateKey) : undefined) ??
      (keys.sectionTemplateKey ? previewIndex.sections.get(keys.sectionTemplateKey) : undefined);
    if (!targetId) return;
    setFilter("");
    const ancestors = findNodeAncestors(model.nodes, targetId) ?? [];
    setManualOpenIds((current) => [...new Set([...(current ?? allOpenIds), ...ancestors])]);
    setSelectedId(targetId);
    setSelectedTab("overview");
    setStructureOpen(false);
  };

  const handleSectionNameChange = (name: string): void => {
    if (!selectedNode) return;
    editSection(selectedNode, (section) => {
      section.name = name;
    });
  };

  const dialogSubform =
    subformDialog?.mode === "edit" ? tree.subforms[subformDialog.formId] : undefined;
  const dialogCloneSource =
    subformDialog?.mode === "create" && subformDialog.cloneFrom
      ? tree.subforms[subformDialog.cloneFrom]
      : undefined;

  return (
    <FluentProvider theme={webLightTheme}>
      <div
        className={
          embedded ? `${styles.embeddedProvider} ${styles.embeddedShell}` : `${styles.provider} ${styles.shell}`
        }
      >
        {notice ? (
          <MessageBar intent={notice.intent} className={styles.notice}>
            <MessageBarBody>
              <MessageBarTitle>{notice.title}</MessageBarTitle>
              {notice.body}
            </MessageBarBody>
          </MessageBar>
        ) : null}
        <div className={`${styles.workspace}${embedded ? ` ${styles.workspaceEmbedded}` : ""}`}>
          <div className={styles.inspectorArea}>
            <NodeDetailsPanel
              selectedNode={selectedNode}
              selectedTab={selectedTab}
              onTabChange={setSelectedTab}
              workingTree={tree}
              formulaTokens={formulaTokens}
              evaluateToken={evaluateToken}
              lookupSources={lookupSources}
              onTestLookup={onTestLookup}
              onRootFormChange={patchRootForm}
              onSubformMetaChange={patchSubformMeta}
              onCloneSubform={(formId) => setSubformDialog({ mode: "create", cloneFrom: formId })}
              onSectionNameChange={handleSectionNameChange}
              onFieldPatch={(patch) => {
                if (selectedNode) patchFieldProps(selectedNode, patch);
              }}
              onFieldPropsReplace={(props) => {
                if (selectedNode) replaceFieldProps(selectedNode, props);
              }}
              onSectionPropsReplace={(props) => {
                if (selectedNode) replaceSectionProps(selectedNode, props);
              }}
              onSectionPatch={(patch) => {
                if (selectedNode) patchSectionProps(selectedNode, patch);
              }}
              onFieldRename={(newName) => {
                if (selectedNode) renameSelectedField(selectedNode, newName);
              }}
              onFieldTypeChange={(type) => {
                if (selectedNode) changeFieldType(selectedNode, type);
              }}
              onAddField={addFieldToOwningSection}
              onAddSection={() => addRootSection(selectedNode?.formRef ?? null)}
              onCreateSubform={() =>
                setSubformDialog({
                  mode: "create",
                  ...(selectedNode?.kind === "subform" ? { targetNodeId: selectedNode.id } : {}),
                })
              }
              onAddFieldToSubform={addFieldToSubform}
              onAddSectionToSubform={(formId) => addRootSection(formId)}
              onDeleteSection={deleteSelectedSection}
              onMoveField={moveSelectedField}
              onDeleteField={deleteSelectedField}
              onMoveSection={moveSelectedSection}
              onOpenStructure={() => setStructureOpen(true)}
              styles={styles}
            />
            {structureOpen ? (
              <div className={styles.structureOverlay} role="dialog" aria-label="Form structure panel">
                <StructurePanel
                  filteredNodes={filteredNodes}
                  selectedNodeId={selectedNode?.id ?? ""}
                  filter={filter}
                  onFilterChange={setFilter}
                  onExpandAll={() => setManualOpenIds(allOpenIds)}
                  onCollapseAll={() => setManualOpenIds([])}
                  openItems={openItems}
                  onOpenChange={handleOpenChange}
                  onSelectNode={handleSelectNode}
                  onClose={() => setStructureOpen(false)}
                  subforms={tree.subforms}
                  selectedSubformId={
                    selectedNode?.kind === "subform"
                      ? selectedNode.subformId ?? null
                      : selectedNode?.formRef ?? null
                  }
                  onNewSubform={() => setSubformDialog({ mode: "create" })}
                  onEditSubform={(formId) => setSubformDialog({ mode: "edit", formId })}
                  onCloneSubform={(formId) => setSubformDialog({ mode: "create", cloneFrom: formId })}
                  onAddSectionToSubform={(formId) => addRootSection(formId)}
                  styles={styles}
                />
              </div>
            ) : null}
          </div>

          <PreviewPanel
            deferredTree={deferredTree}
            mode={mode}
            previewEngine={previewEngine}
            previewNonce={previewNonce}
            onResetPreview={() => setPreviewNonce((value) => value + 1)}
            onAddField={addFieldToOwningSection}
            onAddSection={() => addRootSection(selectedNode?.formRef ?? null)}
            onSelectNode={handleSelectPreviewNode}
            selectedPreview={selectedPreview}
            styles={styles}
          />
        </div>
        {subformDialog ? (
          <SubformDialog
            open
            mode={subformDialog.mode}
            {...(subformDialog.mode === "edit" ? { formId: subformDialog.formId } : {})}
            initialName={
              dialogSubform?.formName ??
              (dialogCloneSource ? `${dialogCloneSource.formName || "Subform"} (copy)` : "Subform")
            }
            initialDescription={dialogSubform?.formDescription ?? dialogCloneSource?.formDescription ?? ""}
            initialCloneFrom={subformDialog.mode === "create" ? subformDialog.cloneFrom : undefined}
            subforms={tree.subforms}
            onOpenChange={(open) => {
              if (!open) setSubformDialog(null);
            }}
            onSubmit={handleSubformSubmit}
            styles={styles}
          />
        ) : null}
      </div>
    </FluentProvider>
  );
}
