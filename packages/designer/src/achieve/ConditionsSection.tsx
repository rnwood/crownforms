import { useEffect, useState } from "react";
import {
  Badge,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Tab,
  TabList,
} from "@fluentui/react-components";
import { DeleteRegular, EditRegular } from "@fluentui/react-icons";
import {
  ExpressionEditor,
  VisualExpressionBuilderPanel,
} from "../expression-editor/ExpressionEditor";
import type { collectFormulaTokens } from "./designer-model";
import type { DesignerStyles } from "./styles";

export interface ConditionDefinition {
  key: string;
  label: string;
  help: string;
  value: string;
}

export function ConditionsSection({
  conditions,
  formulaTokens,
  evaluateToken,
  onChange,
  styles,
}: {
  conditions: ConditionDefinition[];
  formulaTokens: ReturnType<typeof collectFormulaTokens>;
  evaluateToken: (path: string) => unknown;
  onChange: (key: string, value: string) => void;
  styles: DesignerStyles;
}) {
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [mode, setMode] = useState<"formula" | "builder">("formula");
  const editing = editingKey ? conditions.find((condition) => condition.key === editingKey) ?? null : null;

  // Fluent's modal focus trap can leave tabster sentinels behind after close;
  // only run this cleanup once the condition dialog has been closed.
  useEffect(() => {
    if (editingKey) return;
    document.querySelectorAll("i[data-tabster-dummy]").forEach((node) => node.remove());
  }, [editingKey]);

  const openEditor = (condition: ConditionDefinition): void => {
    setDraft(condition.value);
    setMode("formula");
    setEditingKey(condition.key);
  };

  const closeEditor = (): void => {
    setEditingKey(null);
    setDraft("");
    setMode("formula");
  };

  const applyCondition = (): void => {
    if (!editing) return;
    onChange(editing.key, draft);
    closeEditor();
  };

  const removeCondition = (): void => {
    if (!editing) return;
    onChange(editing.key, "");
    closeEditor();
  };

  return (
    <div className={styles.conditionList}>
      {conditions.map((condition) => {
        const formula = condition.value.trim();
        return (
          <div key={condition.key} className={styles.conditionCard} data-condition-key={condition.key}>
            <div className={styles.conditionCardBody}>
              <div className={styles.conditionCardHeader}>
                <span className={styles.conditionLabel}>{condition.label}</span>
                {formula ? (
                  <Badge appearance="tint" color="informative" size="small">
                    Condition set
                  </Badge>
                ) : (
                  <Badge appearance="outline" color="informative" size="small">
                    Not set
                  </Badge>
                )}
              </div>
              {formula ? (
                <pre className={styles.conditionFormula} aria-label={`${condition.label} current formula`} tabIndex={0}>
                  <code>{condition.value}</code>
                </pre>
              ) : (
                <Caption1 className={styles.conditionEmpty}>
                  No {condition.label.toLowerCase()} formula. Leave empty to disable this rule.
                </Caption1>
              )}
            </div>
            <Button
              size="small"
              appearance="secondary"
              icon={<EditRegular />}
              aria-label={`Edit ${condition.label}`}
              onClick={() => openEditor(condition)}
            >
              Edit
            </Button>
          </div>
        );
      })}

      {editing ? (
        <Dialog
          open
          onOpenChange={(_event, data) => {
            if (!data.open) closeEditor();
          }}
        >
          <DialogSurface className={styles.conditionDialogSurface}>
            <DialogBody>
              <DialogTitle>Edit {editing.label.toLowerCase()}</DialogTitle>
              <DialogContent className={styles.conditionDialogContent}>
                <Caption1 className={styles.conditionDialogHelp}>{editing.help}</Caption1>
                <TabList
                  size="small"
                  className={styles.conditionModeTabs}
                  selectedValue={mode}
                  onTabSelect={(_event, data) => setMode(data.value === "builder" ? "builder" : "formula")}
                  aria-label={`${editing.label} editor mode`}
                >
                  <Tab value="formula">Formula editor</Tab>
                  <Tab value="builder">Visual builder</Tab>
                </TabList>
                {mode === "formula" ? (
                  <ExpressionEditor
                    label={editing.label}
                    value={draft}
                    onChange={setDraft}
                    tokens={formulaTokens}
                    helpText={editing.help}
                    evaluateToken={evaluateToken}
                    showVisualBuilder={false}
                  />
                ) : (
                  <div
                    className={styles.conditionBuilderPane}
                    role="region"
                    aria-label={`${editing.label} visual builder`}
                  >
                    <VisualExpressionBuilderPanel
                      label={editing.label}
                      value={draft}
                      tokens={formulaTokens}
                      dialect="achieve"
                      onChange={setDraft}
                    />
                  </div>
                )}
              </DialogContent>
              <DialogActions className={styles.conditionDialogActions}>
                {editing.value.trim() !== "" || draft.trim() !== "" ? (
                  <Button appearance="secondary" icon={<DeleteRegular />} onClick={removeCondition}>
                    Remove condition
                  </Button>
                ) : null}
                <Button appearance="secondary" onClick={closeEditor}>
                  Cancel
                </Button>
                <Button appearance="primary" onClick={applyCondition}>
                  Apply condition
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      ) : null}
    </div>
  );
}
