import { Button, Field, Input, Switch, Textarea } from "@fluentui/react-components";
import { ArrowDownRegular, ArrowUpRegular, DeleteRegular } from "@fluentui/react-icons";
import type { AchieveForm } from "@crownforms/core";
import { CONTENT_TYPES, FIELD_TYPE_OPTIONS } from "./constants";
import { fieldTypeLabel, type DesignerNode } from "./designer-model";
import { FluentSelect } from "../FluentSelect";
import { asBoolean, formatValue } from "./helpers";
import type { DesignerStyles } from "./styles";

export function FieldOverview({
  node,
  subforms,
  styles,
  onFieldPatch,
  onFieldTypeChange,
  onMoveField,
  onDeleteField,
  canMoveUp = true,
  canMoveDown = true,
}: {
  node: DesignerNode;
  subforms: Record<string, AchieveForm>;
  styles: DesignerStyles;
  onFieldPatch: (patch: Record<string, unknown>) => void;
  onFieldTypeChange: (type: string) => void;
  onMoveField: (delta: -1 | 1) => void;
  onDeleteField: () => void;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
}) {
  return (
    <div className={styles.fieldStack}>
      <Field label="Label">
        <Input value={formatValue(node.field?.props.label)} onChange={(_event, data) => onFieldPatch({ label: data.value })} />
      </Field>
      <div className={styles.fieldGrid}>
        <Field label="Data name" hint="dataName">
          <Input
            value={formatValue(node.field?.props.dataName)}
            onChange={(_event, data) => onFieldPatch({ dataName: data.value })}
          />
        </Field>
        <Field label="Field type">
          <FluentSelect
            ariaLabel="Field type"
            value={node.type ?? "text"}
            options={FIELD_TYPE_OPTIONS.map((type) => ({
              value: type,
              text: `${fieldTypeLabel(type)} (${type})`,
            }))}
            onChange={(type) => onFieldTypeChange(type)}
          />
        </Field>
      </div>

      {!CONTENT_TYPES.has(node.type ?? "") ? (
        <Field label="Help text" hint="helpText">
          <Textarea
            value={formatValue(node.field?.props.helpText)}
            resize="vertical"
            onChange={(_event, data) => onFieldPatch({ helpText: data.value })}
          />
        </Field>
      ) : (
        <Field label="Content (sanitised HTML)" hint="content">
          <Textarea
            className={styles.jsonArea}
            value={formatValue(node.field?.props.content)}
            resize="vertical"
            onChange={(_event, data) => onFieldPatch({ content: data.value })}
          />
        </Field>
      )}

      {node.kind !== "subform" ? (
        <div className={styles.switchRow}>
          <Switch
            label="Required (mandatory)"
            checked={asBoolean(node.field?.props.mandatory)}
            onChange={(_event, data) => onFieldPatch({ mandatory: data.checked })}
          />
          <Switch
            label="Read only"
            checked={asBoolean(node.field?.props.readOnly)}
            onChange={(_event, data) => onFieldPatch({ readOnly: data.checked })}
          />
          <Switch
            label="Initially hidden"
            checked={asBoolean(node.field?.props.hidden)}
            onChange={(_event, data) => onFieldPatch({ hidden: data.checked })}
          />
          <Switch
            label="Include in summary"
            checked={asBoolean(node.field?.props.summaryField)}
            onChange={(_event, data) => onFieldPatch({ summaryField: data.checked })}
          />
        </div>
      ) : null}

      {node.kind === "subform" ? (
        <>
          <div className={styles.fieldGrid}>
            <Field label="Subform definition" hint="formId">
              <FluentSelect
                ariaLabel="Subform definition"
                value={String(node.field?.props.formId ?? "")}
                placeholder="Select a loaded subform"
                options={Object.entries(subforms).map(([formId, subform]) => ({
                  value: formId,
                  text: `${subform.formName} — ${formId}`,
                }))}
                onChange={(formId) => {
                  const subform = subforms[formId];
                  onFieldPatch({
                    formId,
                    formName: subform?.formName ?? "",
                    form: formId ? `"${formId}"` : "",
                  });
                }}
              />
            </Field>
            <Field label="Subform display name" hint="formName">
              <Input
                value={formatValue(node.field?.props.formName)}
                onChange={(_event, data) => onFieldPatch({ formName: data.value })}
              />
            </Field>
          </div>
          <div className={styles.switchRow}>
            <Switch
              label="Repeatable (multiple entries)"
              checked={asBoolean(node.field?.props.repeatable)}
              onChange={(_event, data) => onFieldPatch({ repeatable: data.checked })}
            />
          </div>
        </>
      ) : null}

      {["text", "textarea", "richText", "number", "select", "radio"].includes(node.type ?? "") ? (
        <Field label="Default value" hint="defaultValue">
          <Input
            value={formatValue(node.field?.props.defaultValue)}
            onChange={(_event, data) => onFieldPatch({ defaultValue: data.value })}
          />
        </Field>
      ) : null}

      <div className={styles.switchRow}>
        <Button
          size="small"
          appearance="outline"
          icon={<ArrowUpRegular />}
          disabled={!canMoveUp}
          onClick={() => onMoveField(-1)}
        >
          Move field up
        </Button>
        <Button
          size="small"
          appearance="outline"
          icon={<ArrowDownRegular />}
          disabled={!canMoveDown}
          onClick={() => onMoveField(1)}
        >
          Move field down
        </Button>
        <Button size="small" appearance="outline" icon={<DeleteRegular />} onClick={onDeleteField}>
          Delete field
        </Button>
      </div>
    </div>
  );
}
