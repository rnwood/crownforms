import {
  Button,
  Caption1,
  Input,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
} from "@fluentui/react-components";
import { AddRegular, DeleteRegular } from "@fluentui/react-icons";
import type { AchieveChoice } from "@crownforms/core";
import { formatValue } from "./helpers";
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
                onChange={(_event, data) => {
                  const next = choices.map((candidate, candidateIndex) =>
                    candidateIndex === index ? { ...candidate, label: data.value } : candidate,
                  );
                  onChange(next);
                }}
              />
              <Input
                aria-label={`Choice ${index + 1} value`}
                value={formatValue(choice.value)}
                onChange={(_event, data) => {
                  const next = choices.map((candidate, candidateIndex) =>
                    candidateIndex === index ? { ...candidate, value: data.value } : candidate,
                  );
                  onChange(next);
                }}
              />
              <Button
                appearance="subtle"
                icon={<DeleteRegular />}
                aria-label={`Delete choice ${index + 1}`}
                onClick={() => onChange(choices.filter((_candidate, candidateIndex) => candidateIndex !== index))}
              />
            </div>
          ))}
        </div>
      ) : (
        <MessageBar intent="info">
          <MessageBarBody>
            <MessageBarTitle>No choices yet</MessageBarTitle>
            Add the first choice, or connect this field to a lookup integration.
          </MessageBarBody>
        </MessageBar>
      )}

      <div>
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
      </div>
    </>
  );
}
