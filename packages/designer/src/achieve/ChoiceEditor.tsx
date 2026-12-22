import { useState } from "react";
import {
  Button,
  Caption1,
  Input,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  Switch,
  Textarea,
} from "@fluentui/react-components";
import {
  AddRegular,
  ArrowDownRegular,
  ArrowUpRegular,
  DeleteRegular,
  DocumentAddRegular,
} from "@fluentui/react-icons";
import type { AchieveChoice } from "@crownforms/core";
import { asBoolean, formatValue, moveChoice, parseBulkChoices, patchChoice } from "./helpers";
import type { DesignerStyles } from "./styles";

export function ChoiceEditor({
  choices,
  styles,
  onChange,
}: {
  choices: AchieveChoice[];
  styles: DesignerStyles;
  onChange: (next: AchieveChoice[]) => void;
}) {
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [bulkError, setBulkError] = useState<string | null>(null);

  const applyBulk = (mode: "append" | "replace"): void => {
    const existingValues = mode === "append" ? choices.map((choice) => String(choice.value ?? "")) : [];
    const parsed = parseBulkChoices(bulkText, existingValues);
    if (parsed.length === 0) {
      setBulkError("Enter at least one choice, one per line.");
      return;
    }
    setBulkError(null);
    onChange(mode === "append" ? [...choices, ...parsed] : parsed);
    setBulkOpen(false);
    setBulkText("");
  };

  return (
    <>
      {choices.length > 0 ? (
        <div className={styles.fieldStack}>
          <div className={styles.choiceRow}>
            <Caption1>Label shown to the citizen</Caption1>
            <Caption1>Stored value</Caption1>
            <span />
          </div>
          {choices.map((choice, index) => (
            <div className={styles.choiceRow} key={index}>
              <Input
                aria-label={`Choice ${index + 1} label`}
                value={formatValue(choice.label)}
                onChange={(_event, data) => onChange(patchChoice(choices, index, { label: data.value }))}
              />
              <Input
                aria-label={`Choice ${index + 1} value`}
                value={formatValue(choice.value)}
                onChange={(_event, data) => onChange(patchChoice(choices, index, { value: data.value }))}
              />
              <div className={styles.choiceActions}>
                <Switch
                  label={`Choice ${index + 1} disabled`}
                  checked={asBoolean(choice.disabled)}
                  onChange={(_event, data) => onChange(patchChoice(choices, index, { disabled: data.checked }))}
                />
                <Button
                  appearance="subtle"
                  size="small"
                  icon={<ArrowUpRegular />}
                  aria-label={`Move choice ${index + 1} up`}
                  title="Move up"
                  disabled={index === 0}
                  onClick={() => onChange(moveChoice(choices, index, -1))}
                />
                <Button
                  appearance="subtle"
                  size="small"
                  icon={<ArrowDownRegular />}
                  aria-label={`Move choice ${index + 1} down`}
                  title="Move down"
                  disabled={index === choices.length - 1}
                  onClick={() => onChange(moveChoice(choices, index, 1))}
                />
                <Button
                  appearance="subtle"
                  size="small"
                  icon={<DeleteRegular />}
                  aria-label={`Delete choice ${index + 1}`}
                  onClick={() => onChange(choices.filter((_candidate, candidateIndex) => candidateIndex !== index))}
                />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <MessageBar intent="info">
          <MessageBarBody>
            <MessageBarTitle>No choices yet</MessageBarTitle>
            Add the first choice, paste a list, or connect this field to a lookup integration.
          </MessageBarBody>
        </MessageBar>
      )}

      <div className={styles.switchRow}>
        <Button
          size="small"
          appearance="outline"
          icon={<AddRegular />}
          onClick={() => {
            const nextIndex = choices.length + 1;
            onChange([
              ...choices,
              { label: `Option ${nextIndex}`, value: `option${nextIndex}` },
            ]);
          }}
        >
          Add choice
        </Button>
        <Button
          size="small"
          appearance="outline"
          icon={<DocumentAddRegular />}
          onClick={() => {
            setBulkOpen((value) => !value);
            setBulkError(null);
          }}
        >
          Import choices
        </Button>
      </div>

      {bulkOpen ? (
        <div className={styles.choiceBulkArea}>
          <Caption1>
            One choice per line. Use <code>label|value</code> or just a label to generate a stored value from it.
          </Caption1>
          <Textarea
            aria-label="Bulk choices"
            className={styles.advancedArea}
            style={{ minHeight: 120 }}
            resize="vertical"
            placeholder={"Yes|yes\nNo|no\nNot sure"}
            value={bulkText}
            onChange={(_event, data) => {
              setBulkText(data.value);
              if (bulkError) setBulkError(null);
            }}
          />
          {bulkError ? (
            <MessageBar intent="error">
              <MessageBarBody>
                <MessageBarTitle>Could not import choices</MessageBarTitle>
                {bulkError}
              </MessageBarBody>
            </MessageBar>
          ) : null}
          <div className={styles.switchRow}>
            <Button size="small" appearance="primary" onClick={() => applyBulk("append")}>
              Add pasted choices
            </Button>
            <Button size="small" appearance="outline" onClick={() => applyBulk("replace")}>
              Replace choices
            </Button>
            <Button
              size="small"
              appearance="subtle"
              onClick={() => {
                setBulkOpen(false);
                setBulkError(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}
