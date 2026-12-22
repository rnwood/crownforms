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
import { AddRegular, DismissRegular, PanelLeftRegular, SearchRegular } from "@fluentui/react-icons";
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
  styles: DesignerStyles;
}) {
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
