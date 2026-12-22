import type { ReactNode } from "react";
import {
  Badge,
  Tree,
  TreeItem,
  TreeItemLayout,
  tokens,
  type TreeOpenChangeData,
  type TreeOpenChangeEvent,
} from "@fluentui/react-components";
import { BranchForkRegular, DocumentRegular, FormRegular } from "@fluentui/react-icons";
import type { DesignerNode } from "./designer-model";
import { nodeAside, nodeBadgeColor } from "./helpers";
import type { DesignerStyles } from "./styles";

export function DesignerTree({
  nodes,
  selectedId,
  onSelect,
  openItems,
  onOpenChange,
  styles,
}: {
  nodes: DesignerNode[];
  selectedId: string;
  onSelect: (id: string) => void;
  openItems: string[];
  onOpenChange: (event: TreeOpenChangeEvent, data: TreeOpenChangeData) => void;
  styles: DesignerStyles;
}) {
  const renderNode = (node: DesignerNode): ReactNode => (
    <TreeItem key={node.id} itemType={node.children.length > 0 ? "branch" : "leaf"} value={node.id}>
      <TreeItemLayout
        onClick={() => onSelect(node.id)}
        aria-current={node.id === selectedId ? "true" : undefined}
        iconBefore={
          node.kind === "section" ? (
            <DocumentRegular />
          ) : node.kind === "subform" ? (
            <BranchForkRegular />
          ) : (
            <FormRegular />
          )
        }
        aside={
          <Badge size="small" appearance="tint" color={nodeBadgeColor(node)}>
            {nodeAside(node)}
          </Badge>
        }
      >
        <span
          className={styles.treeItemLabel}
          style={node.id === selectedId ? { fontWeight: 700, color: tokens.colorBrandForegroundLink } : undefined}
          title={`${node.label}${node.dataName ? ` (${node.dataName})` : ""}`}
        >
          {node.label}
        </span>
      </TreeItemLayout>
      {node.children.length > 0 ? (
        <Tree aria-label={`${node.label} children`}>{node.children.map(renderNode)}</Tree>
      ) : null}
    </TreeItem>
  );

  return (
    <Tree aria-label="Form structure" openItems={openItems} onOpenChange={onOpenChange}>
      {nodes.map(renderNode)}
    </Tree>
  );
}
