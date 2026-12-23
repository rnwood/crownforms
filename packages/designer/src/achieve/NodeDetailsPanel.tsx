import {
  Button,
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
  Tooltip,
} from "@fluentui/react-components";
import {
  CodeRegular,
  DocumentRegular,
  FlashRegular,
  InfoRegular,
  PanelLeftRegular,
} from "@fluentui/react-icons";
import type { FormTree } from "@crownforms/core";
import type { DesignerNode, collectFormulaTokens } from "./designer-model";
import { ChoicesPanel } from "./ChoicesPanel";
import { FieldOverview } from "./FieldOverview";
import { LogicPanel } from "./LogicPanel";
import { SectionOverview } from "./SectionOverview";
import type { DesignerStyles } from "./styles";
import type { DesignerLookupSourceOption, DesignerLookupTester, InspectorTab } from "./types";

export function NodeDetailsPanel({
  selectedNode,
  selectedTab,
  onTabChange,
  workingTree,
  formulaTokens,
  evaluateToken,
  lookupSources,
  onTestLookup,
  onRootFormChange,
  onSubformMetaChange,
  onCloneSubform,
  onSectionNameChange,
  onFieldPatch,
  onFieldPropsReplace,
  onSectionPropsReplace,
  onSectionPatch,
  onFieldRename,
  onFieldTypeChange,
  onAddField,
  onAddSection,
  onCreateSubform,
  onAddFieldToSubform,
  onAddSectionToSubform,
  onDeleteSection,
  onMoveField,
  onDeleteField,
  onMoveSection,
  onOpenStructure,
  styles,
}: {
  selectedNode: DesignerNode | undefined;
  selectedTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  workingTree: FormTree;
  formulaTokens: ReturnType<typeof collectFormulaTokens>;
  evaluateToken: (path: string) => unknown;
  lookupSources?: DesignerLookupSourceOption[];
  onTestLookup?: DesignerLookupTester;
  onRootFormChange: (patch: { formName?: string; formDescription?: string }) => void;
  onSubformMetaChange?: (formId: string, patch: { formName?: string; formDescription?: string }) => void;
  onCloneSubform?: (formId: string) => void;
  onSectionNameChange: (name: string) => void;
  onFieldPatch: (patch: Record<string, unknown>) => void;
  onFieldPropsReplace?: (props: Record<string, unknown>) => void;
  onSectionPropsReplace?: (props: Record<string, unknown>) => void;
  onSectionPatch: (patch: Record<string, unknown>) => void;
  onFieldRename?: (newName: string) => void;
  onFieldTypeChange: (type: string) => void;
  onAddField: () => void;
  onAddSection?: () => void;
  onCreateSubform?: () => void;
  onAddFieldToSubform?: (formId: string) => void;
  onAddSectionToSubform?: (formId: string) => void;
  onDeleteSection: () => void;
  onMoveField: (delta: -1 | 1) => void;
  onDeleteField: () => void;
  onMoveSection: (delta: -1 | 1) => void;
  onOpenStructure?: () => void;
  styles: DesignerStyles;
}) {
  const selectedForm = selectedNode
    ? selectedNode.formRef
      ? workingTree.subforms[selectedNode.formRef]
      : workingTree.root
    : undefined;
  const sectionCount = selectedForm?.sections?.length ?? 0;
  const fieldCount =
    selectedNode?.sectionIndex !== undefined
      ? (selectedForm?.sections?.[selectedNode.sectionIndex]?.fields?.length ?? 0)
      : 0;
  return (
    <Card appearance="outline" className={styles.panel}>
      {selectedNode ? (
        <>
          <div className={styles.nodeHeading}>
            <div className={styles.nodeTitleRow}>
              <Tooltip content="Show structure" relationship="label" withArrow>
                <Button
                  appearance="outline"
                  size="small"
                  icon={<PanelLeftRegular />}
                  aria-label="Show structure"
                  aria-haspopup="dialog"
                  onClick={onOpenStructure}
                />
              </Tooltip>
              <Subtitle2>
                {selectedNode.kind === "section"
                  ? "Section"
                  : selectedNode.kind === "subform"
                    ? "Subform"
                    : "Field"}
                : {selectedNode.label}
              </Subtitle2>
            </div>
          </div>
          <div className={styles.tabs}>
            <TabList
              size="small"
              style={{ flexWrap: "wrap", height: "auto", rowGap: 2 }}
              selectedValue={selectedTab}
              onTabSelect={(_event, data) => onTabChange(data.value as InspectorTab)}
              aria-label="Definition details"
            >
              <Tab
                value="overview"
                icon={<InfoRegular />}
                style={{ fontSize: 12, minHeight: 26, paddingLeft: 8, paddingRight: 8 }}
              >
                Overview
              </Tab>
              <Tab
                value="logic"
                icon={<FlashRegular />}
                style={{ fontSize: 12, minHeight: 26, paddingLeft: 8, paddingRight: 8 }}
              >
                Logic &amp; validation
              </Tab>
              <Tab
                value="choices"
                icon={<DocumentRegular />}
                style={{ fontSize: 12, minHeight: 26, paddingLeft: 8, paddingRight: 8 }}
              >
                Choices
              </Tab>
              <Tab
                value="json"
                icon={<CodeRegular />}
                style={{ fontSize: 12, minHeight: 26, paddingLeft: 8, paddingRight: 8 }}
              >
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
                form={selectedForm}
                styles={styles}
                onRootFormChange={onRootFormChange}
                onSubformMetaChange={onSubformMetaChange}
                onCloneSubform={onCloneSubform}
                onSectionNameChange={onSectionNameChange}
                onSectionPropsReplace={onSectionPropsReplace}
                onAddField={onAddField}
                onAddSection={onAddSection}
                onMoveSection={onMoveSection}
                onDeleteSection={onDeleteSection}
                canMoveUp={(selectedNode.sectionIndex ?? 0) > 0}
                canMoveDown={(selectedNode.sectionIndex ?? 0) < sectionCount - 1}
              />
            ) : null}

            {selectedTab === "overview" && selectedNode.kind !== "section" ? (
              <FieldOverview
                node={selectedNode}
                subforms={workingTree.subforms}
                styles={styles}
                formulaTokens={formulaTokens}
                evaluateToken={evaluateToken}
                onFieldPatch={onFieldPatch}
                onFieldRename={onFieldRename}
                onFieldPropsReplace={onFieldPropsReplace}
                onFieldTypeChange={onFieldTypeChange}
                onCreateSubform={onCreateSubform}
                onCloneSubform={onCloneSubform}
                onSubformMetaChange={onSubformMetaChange}
                onAddFieldToSubform={onAddFieldToSubform}
                onAddSectionToSubform={onAddSectionToSubform}
                onMoveField={onMoveField}
                onDeleteField={onDeleteField}
                canMoveUp={(selectedNode.fieldIndex ?? 0) > 0}
                canMoveDown={(selectedNode.fieldIndex ?? 0) < fieldCount - 1}
              />
            ) : null}

            {selectedTab === "logic" ? (
              <LogicPanel
                node={selectedNode}
                styles={styles}
                formulaTokens={formulaTokens}
                evaluateToken={evaluateToken}
                lookupSources={lookupSources}
                onTestLookup={onTestLookup}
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
