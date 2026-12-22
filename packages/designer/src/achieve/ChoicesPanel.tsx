import {
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  Switch,
} from "@fluentui/react-components";
import type { AchieveChoice } from "@crownforms/core";
import { CHOICE_TYPES } from "./constants";
import type { DesignerNode } from "./designer-model";
import { ChoiceEditor } from "./ChoiceEditor";
import { asBoolean, formatValue } from "./helpers";
import type { DesignerStyles } from "./styles";

export function ChoicesPanel({
  node,
  styles,
  onFieldPatch,
}: {
  node: DesignerNode;
  styles: DesignerStyles;
  onFieldPatch: (patch: Record<string, unknown>) => void;
}) {
  const field = node.field;
  const props = field?.props;
  const choices = Array.isArray(props?.listOfValues) ? (props.listOfValues as AchieveChoice[]) : [];
  if (!field || node.kind === "section") {
    return (
      <MessageBar intent="info">
        <MessageBarBody>
          <MessageBarTitle>No choices</MessageBarTitle>
          Sections do not define lists of values. Select a radio, checkbox or select field to edit its choices.
        </MessageBarBody>
      </MessageBar>
    );
  }
  if (!CHOICE_TYPES.has(field.type)) {
    return (
      <div className={styles.fieldStack}>
        <Field label="Lookup integration id" hint="lookup">
          <Input value={formatValue(props?.lookup)} onChange={(_event, data) => onFieldPatch({ lookup: data.value })} />
        </Field>
        <MessageBar intent="info">
          <MessageBarBody>
            <MessageBarTitle>No static list of values</MessageBarTitle>
            {field.type === "autoLookup"
              ? "Automatic lookup fields are populated by a lookup adapter at runtime. This field is not shown to citizens."
              : "Only radio, checkbox and select fields have editable lists of values. For other field types use Logic & validation for lookup settings."}
          </MessageBarBody>
        </MessageBar>
      </div>
    );
  }

  const updateChoices = (next: AchieveChoice[]) => onFieldPatch({ listOfValues: next });

  return (
    <div className={styles.fieldStack}>
      <div className={styles.fieldGrid}>
        <Field label="List source" hint="listSource">
          <Input value={formatValue(props?.listSource)} onChange={(_event, data) => onFieldPatch({ listSource: data.value })} />
        </Field>
        <Field label="Select placeholder" hint="selectLabel">
          <Input value={formatValue(props?.selectLabel)} onChange={(_event, data) => onFieldPatch({ selectLabel: data.value })} />
        </Field>
      </div>
      <div className={styles.switchRow}>
        <Switch
          label="Allow multiple answers"
          checked={asBoolean(props?.allowMultiple)}
          onChange={(_event, data) => onFieldPatch({ allowMultiple: data.checked })}
        />
        <Switch
          label="Allow an “Other” option"
          checked={asBoolean(props?.allowOther)}
          onChange={(_event, data) => onFieldPatch({ allowOther: data.checked })}
        />
      </div>

      <ChoiceEditor choices={choices} styles={styles} onChange={updateChoices} />
    </div>
  );
}
