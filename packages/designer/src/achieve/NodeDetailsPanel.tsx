import {
  Badge,
  Caption1,
  Card,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  Subtitle2,
  Tab,
  TabList,
  Text,
  Textarea,
} from "@fluentui/react-components";
import { CodeRegular, DocumentRegular, FlashRegular, InfoRegular } from "@fluentui/react-icons";
import type { FormTree } from "@crownforms/core";
import { fieldTypeLabel, type DesignerNode, type collectFormulaTokens } from "./designer-model";
import { ChoicesPanel } from "./ChoicesPanel";
import { FieldOverview } from "./FieldOverview";
import { LogicPanel } from "./LogicPanel";
import { SectionOverview } from "./SectionOverview";
import { nodeBadgeColor } from "./helpers";
import type { DesignerStyles } from "./styles";
import type { InspectorTab } from "./types";

export function NodeDetailsPanel({
  selectedNode,
  selectedTab,
  onTabChange,
  workingTree,
  formulaTokens,
  evaluateToken,
  onRootFormChange,
  onSectionNameChange,
  onFieldPatch,
  onSectionPatch,
  onFieldTypeChange,
  onAddField,
  onDeleteSection,
  onMoveField,
  onDeleteField,
  styles,
}: {
  selectedNode: DesignerNode | undefined;
  selectedTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  workingTree: FormTree;
  formulaTokens: ReturnType<typeof collectFormulaTokens>;
  evaluateToken: (path: string) => unknown;
  onRootFormChange: (patch: { formName?: string; formDescription?: string }) => void;
  onSectionNameChange: (name: string) => void;
  onFieldPatch: (patch: Record<string, unknown>) => void;
  onSectionPatch: (patch: Record<string, unknown>) => void;
  onFieldTypeChange: (type: string) => void;
  onAddField: () => void;
  onDeleteSection: () => void;
  onMoveField: (delta: -1 | 1) => void;
  onDeleteField: () => void;
  styles: DesignerStyles;
}) {
  return (
    <Card appearance="outline" className={styles.panel}>
      {selectedNode ? (
        <>
          <div className={styles.nodeHeading}>
            <Caption1 className={styles.path}>{selectedNode.path}</Caption1>
            <div className={styles.nodeBadges}>
              <Badge appearance="tint" color={nodeBadgeColor(selectedNode)}>
                {selectedNode.kind === "section"
                  ? "Section"
                  : selectedNode.kind === "subform"
                    ? "Subform reference"
                    : fieldTypeLabel(selectedNode.type)}
              </Badge>
              {selectedNode.dataName ? (
                <Badge appearance="outline" color="informative">
                  {selectedNode.dataName}
                </Badge>
              ) : null}
              {selectedNode.flags.map((flag) => (
                <Badge key={flag} appearance="tint" color="informative">
                  {flag}
                </Badge>
              ))}
            </div>
            <Subtitle2>{selectedNode.label}</Subtitle2>
          </div>
          <div className={styles.tabs}>
            <TabList
              size="small"
              selectedValue={selectedTab}
              onTabSelect={(_event, data) => onTabChange(data.value as InspectorTab)}
              aria-label="Definition details"
            >
              <Tab value="overview" icon={<InfoRegular />}>
                Overview
              </Tab>
              <Tab value="logic" icon={<FlashRegular />}>
                Logic &amp; validation
              </Tab>
              <Tab value="choices" icon={<DocumentRegular />}>
                Choices
              </Tab>
              <Tab value="json" icon={<CodeRegular />}>
                JSON
              </Tab>
            </TabList>
          </div>
          <div className={styles.panelBody}>
            {selectedNode.issues.length > 0 ? (
              <MessageBar intent="warning" style={{ marginBottom: 12 }}>
                <MessageBarBody>
                  <MessageBarTitle>Inspection notes</MessageBarTitle>
                  <ul className={styles.issueList}>
                    {selectedNode.issues.map((issue) => (
                      <li key={issue}>{issue}</li>
                    ))}
                  </ul>
                </MessageBarBody>
              </MessageBar>
            ) : null}

            {selectedTab === "overview" && selectedNode.kind === "section" ? (
              <SectionOverview
                node={selectedNode}
                styles={styles}
                onRootFormChange={onRootFormChange}
                onSectionNameChange={onSectionNameChange}
                onAddField={onAddField}
                onDeleteSection={onDeleteSection}
              />
            ) : null}

            {selectedTab === "overview" && selectedNode.kind !== "section" ? (
              <FieldOverview
                node={selectedNode}
                subforms={workingTree.subforms}
                styles={styles}
                onFieldPatch={onFieldPatch}
                onFieldTypeChange={onFieldTypeChange}
                onMoveField={onMoveField}
                onDeleteField={onDeleteField}
              />
            ) : null}

            {selectedTab === "logic" ? (
              <LogicPanel
                node={selectedNode}
                styles={styles}
                formulaTokens={formulaTokens}
                evaluateToken={evaluateToken}
                onFieldPatch={onFieldPatch}
                onSectionPatch={onSectionPatch}
              />
            ) : null}

            {selectedTab === "choices" ? (
              <ChoicesPanel node={selectedNode} styles={styles} onFieldPatch={onFieldPatch} />
            ) : null}

            {selectedTab === "json" ? (
              <div className={styles.fieldStack}>
                <Caption1>
                  Raw definition for the selected node. Use Overview, Logic &amp; validation or Choices to edit it.
                </Caption1>
                <Textarea
                  aria-label="Raw definition JSON"
                  className={styles.jsonArea}
                  readOnly
                  resize="vertical"
                  value={JSON.stringify(selectedNode.raw, null, 2)}
                />
              </div>
            ) : null}
          </div>
        </>
      ) : (
        <div className={styles.panelBody}>
          <Text>Select a node in the structure tree to edit it.</Text>
        </div>
      )}
    </Card>
  );
}
