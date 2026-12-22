import { useEffect, useState } from "react";
import {
  Badge,
  Button,
  Card,
  Input,
  Subtitle2,
  Text,
  type TreeOpenChangeData,
  type TreeOpenChangeEvent,
} from "@fluentui/react-components";
import {
  AddRegular,
  CopyRegular,
  DismissRegular,
  EditRegular,
  PanelLeftRegular,
  SearchRegular,
} from "@fluentui/react-icons";
import type { AchieveForm } from "@crownforms/core";
import { FluentSelect } from "../FluentSelect";
import { countTreeNodes, type DesignerNode } from "./designer-model";
import { DesignerTree } from "./DesignerTree";
import type { DesignerStyles } from "./styles";

export function StructurePanel({
  filteredNodes,
  selectedNodeId,
  filter,
  onFilterChange,
  onExpandAll,
  onCollapseAll,
  openItems,
  onOpenChange,
  onSelectNode,
  onClose,
  subforms,
  selectedSubformId,
  onNewSubform,
  onEditSubform,
  onCloneSubform,
  onAddSectionToSubform,
  styles,
}: {
  filteredNodes: DesignerNode[];
  selectedNodeId: string;
  filter: string;
  onFilterChange: (value: string) => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  openItems: string[];
  onOpenChange: (event: TreeOpenChangeEvent, data: TreeOpenChangeData) => void;
  onSelectNode: (id: string) => void;
  onClose?: () => void;
  subforms?: Record<string, AchieveForm>;
  selectedSubformId?: string | null;
  onNewSubform?: () => void;
  onEditSubform?: (formId: string) => void;
  onCloneSubform?: (formId: string) => void;
  onAddSectionToSubform?: (formId: string) => void;
  styles: DesignerStyles;
}) {
  const subformEntries = Object.entries(subforms ?? {});
  const [managedSubformId, setManagedSubformId] = useState<string>(selectedSubformId ?? subformEntries[0]?.[0] ?? "");

  useEffect(() => {
    if (selectedSubformId && subforms?.[selectedSubformId]) {
      setManagedSubformId(selectedSubformId);
      return;
    }
    if (!managedSubformId || !subforms?.[managedSubformId]) {
      setManagedSubformId(subformEntries[0]?.[0] ?? "");
    }
  }, [selectedSubformId, subforms, subformEntries, managedSubformId]);

  return (
    <Card appearance="outline" className={`${styles.panel} ${styles.sidebarPanel}`}>
      <div className={styles.panelHeader}>
        <div className={styles.panelTitleGroup}>
          <PanelLeftRegular />
          <Subtitle2>Structure</Subtitle2>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <Badge appearance="tint" color="informative" size="small">
            {countTreeNodes(filteredNodes)} nodes
          </Badge>
          {onClose ? (
            <Button
              appearance="subtle"
              size="small"
              icon={<DismissRegular />}
              aria-label="Close structure"
              onClick={onClose}
            />
          ) : null}
        </div>
      </div>
      <div className={styles.treeTools}>
        <Input
          aria-label="Filter structure"
          contentBefore={<SearchRegular />}
          placeholder="Filter by label, data name or type"
          value={filter}
          onChange={(_event, data) => onFilterChange(data.value)}
        />
        <div className={styles.treeButtonRow}>
          <Button size="small" appearance="subtle" onClick={onExpandAll}>
            Expand all
          </Button>
          <Button size="small" appearance="subtle" onClick={onCollapseAll}>
            Collapse all
          </Button>
        </div>
        {subforms && onNewSubform ? (
          <div className={styles.subformTools}>
            <div className={styles.treeButtonRow}>
              <Button size="small" appearance="outline" icon={<AddRegular />} onClick={onNewSubform}>
                New subform
              </Button>
            </div>
            {subformEntries.length > 0 ? (
              <>
                <FluentSelect
                  ariaLabel="Subform definition to manage"
                  value={managedSubformId}
                  placeholder="Select a subform definition"
                  options={subformEntries.map(([id, subform]) => ({
                    value: id,
                    text: subform.formName || id,
                    description: id,
                  }))}
                  onChange={setManagedSubformId}
                />
                <div className={styles.treeButtonRow}>
                  {onEditSubform ? (
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<EditRegular />}
                      disabled={!managedSubformId}
                      onClick={() => onEditSubform(managedSubformId)}
                    >
                      Edit subform
                    </Button>
                  ) : null}
                  {onCloneSubform ? (
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<CopyRegular />}
                      disabled={!managedSubformId}
                      onClick={() => onCloneSubform(managedSubformId)}
                    >
                      Clone subform
                    </Button>
                  ) : null}
                  {onAddSectionToSubform ? (
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<AddRegular />}
                      disabled={!managedSubformId}
                      onClick={() => onAddSectionToSubform(managedSubformId)}
                    >
                      Add section to subform
                    </Button>
                  ) : null}
                </div>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className={styles.treeScroll}>
        {filteredNodes.length > 0 ? (
          <DesignerTree
            nodes={filteredNodes}
            selectedId={selectedNodeId}
            onSelect={onSelectNode}
            openItems={openItems}
            onOpenChange={onOpenChange}
            styles={styles}
          />
        ) : (
          <Text>No sections, fields or subforms match “{filter}”.</Text>
        )}
      </div>
    </Card>
  );
}
