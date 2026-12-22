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
import { cloneTree, newSection, newTextField } from "./designer-store";
import { blankPropsForType, findOwningSection } from "./helpers";
import { NodeDetailsPanel } from "./NodeDetailsPanel";
import { PreviewPanel } from "./PreviewPanel";
import { StructurePanel } from "./StructurePanel";
import { useDesignerStyles } from "./styles";
import { updateFormInTree } from "./tree-mutations";
import type { DesignerNotice, InspectorTab } from "./types";

export interface FormDesignerWorkspaceProps {
  tree: FormTree;
  onChange: (tree: FormTree) => void;
  mode?: RendererMode;
  query?: Record<string, string>;
  /** Embedded mode fills its parent height and fits the admin layout. */
  embedded?: boolean;
}

/**
 * Controlled three-pane AchieveForms form designer workspace: structure tree,
 * node details (overview, logic/conditions, choices, JSON) and live preview.
 * Shared by the playground designer page and the default host admin console.
 */
export function FormDesignerWorkspace({
  tree,
  onChange,
  mode = "gds",
  query = {},
  embedded = false,
}: FormDesignerWorkspaceProps) {
  const styles = useDesignerStyles();
  const [selectedId, setSelectedId] = useState(() => buildDesignerModel(tree).nodes[0]?.id ?? "");
  const [selectedTab, setSelectedTab] = useState<InspectorTab>("overview");
  const [filter, setFilter] = useState("");
  const [manualOpenIds, setManualOpenIds] = useState<string[] | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [notice, setNotice] = useState<DesignerNotice | null>(null);

  const model = useMemo(() => buildDesignerModel(tree), [tree]);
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

  const patchRootForm = (patch: { formName?: string; formDescription?: string }): void => {
    const next = cloneTree(tree);
    if (patch.formName !== undefined) next.root.formName = patch.formName;
    if (patch.formDescription !== undefined) next.root.formDescription = patch.formDescription;
    onChange(next);
  };

  const changeFieldType = (node: DesignerNode, nextType: string): void => {
    editField(node, (field) => {
      if (field.type === nextType) return;
      field.type = nextType;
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
    const dataNames = new Set(
      (tree.root.sections ?? []).flatMap((section) =>
        (section.fields ?? []).map((field) => String(field.props.dataName ?? "")),
      ),
    );
    const existingFieldCount = sectionNode.children.length;
    onChange(
      updateFormInTree(tree, sectionNode.formRef ?? null, (form) => {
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
    setFilter("");
    setManualOpenIds((current) => [...new Set([...(current ?? allOpenIds), sectionNode.id])]);
    setSelectedId(`${sectionNode.id}/f${existingFieldCount}`);
    setSelectedTab("overview");
  };

  const addRootSection = (): void => {
    const newCount = (tree.root.sections ?? []).length + 1;
    const next = cloneTree(tree);
    next.root.sections = [...(next.root.sections ?? []), newSection(`Section ${newCount}`)];
    onChange(next);
    setFilter("");
    setManualOpenIds((current) => [...new Set([...(current ?? allOpenIds), "form"])]);
    setSelectedId(`form/s${newCount - 1}`);
    setSelectedTab("overview");
    setNotice({ intent: "info", title: "Section added", body: "Select the new section and use Add field to add questions." });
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
  };

  const handleSectionNameChange = (name: string): void => {
    if (!selectedNode) return;
    editSection(selectedNode, (section) => {
      section.name = name;
    });
  };

  return (
    <FluentProvider theme={webLightTheme} className={embedded ? styles.embeddedProvider : styles.provider}>
      <div className={embedded ? styles.embeddedShell : styles.shell}>
        {notice ? (
          <MessageBar intent={notice.intent} className={styles.notice}>
            <MessageBarBody>
              <MessageBarTitle>{notice.title}</MessageBarTitle>
              {notice.body}
            </MessageBarBody>
          </MessageBar>
        ) : null}
        <div className={`${styles.workspace}${embedded ? ` ${styles.workspaceEmbedded}` : ""}`}>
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
            workingTree={tree}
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
    </FluentProvider>
  );
}
