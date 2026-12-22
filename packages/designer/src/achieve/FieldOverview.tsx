import { useEffect, useState } from "react";
import {
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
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
  CopyRegular,
  DeleteRegular,
  EditRegular,
} from "@fluentui/react-icons";
import type { AchieveForm } from "@crownforms/core";
import {
  CHOICE_TYPES,
  CONTENT_TYPES,
  DEFAULT_VALUE_TYPE_OPTIONS,
  FIELD_TYPE_OPTIONS,
  TEXT_LIKE_TYPES,
  type DefaultValueTypeOption,
} from "./constants";
import { fieldTypeLabel, type DesignerNode } from "./designer-model";
import { FluentSelect } from "../FluentSelect";
import { ExpressionEditor } from "../expression-editor/ExpressionEditor";
import {
  asBoolean,
  defaultTypeOption,
  defaultTypeSwitchPatch,
  defaultValuePatchForType,
  formatValue,
  supportsDefaultValue,
} from "./helpers";
import { AdvancedPropertiesEditor } from "./AdvancedPropertiesEditor";
import type { DesignerStyles } from "./styles";

const NEW_SUBFORM_OPTION = "__create_new_subform__";
const DEFAULT_VALUE_FIELD_TYPES = new Set(["text", "textarea", "number", "range", "password"]);

export function FieldOverview({
  node,
  subforms,
  styles,
  formulaTokens,
  evaluateToken,
  onFieldPatch,
  onFieldRename,
  onFieldPropsReplace,
  onFieldTypeChange,
  onMoveField,
  onDeleteField,
  onCreateSubform,
  onCloneSubform,
  onSubformMetaChange,
  onAddFieldToSubform,
  onAddSectionToSubform,
  canMoveUp = true,
  canMoveDown = true,
}: {
  node: DesignerNode;
  subforms: Record<string, AchieveForm>;
  styles: DesignerStyles;
  formulaTokens?: Parameters<typeof ExpressionEditor>[0]["tokens"];
  evaluateToken?: (path: string) => unknown;
  onFieldPatch: (patch: Record<string, unknown>) => void;
  onFieldRename?: (newName: string) => void;
  onFieldPropsReplace?: (props: Record<string, unknown>) => void;
  onFieldTypeChange: (type: string) => void;
  onMoveField: (delta: -1 | 1) => void;
  onDeleteField: () => void;
  onCreateSubform?: () => void;
  onCloneSubform?: (formId: string) => void;
  onSubformMetaChange?: (formId: string, patch: { formName?: string; formDescription?: string }) => void;
  onAddFieldToSubform?: (formId: string) => void;
  onAddSectionToSubform?: (formId: string) => void;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
}) {
  const props = node.field?.props ?? {};
  const type = node.type ?? "text";
  const currentDataName = formatValue(props.dataName);
  const [dataNameDraft, setDataNameDraft] = useState(currentDataName);
  const [expressionOpen, setExpressionOpen] = useState(false);
  const [expressionDraft, setExpressionDraft] = useState("");

  useEffect(() => {
    setDataNameDraft(currentDataName);
  }, [node.id, currentDataName]);

  const commitRename = (): void => {
    const next = dataNameDraft.trim();
    if (!next) {
      setDataNameDraft(currentDataName);
      return;
    }
    if (next === currentDataName) return;
    onFieldRename?.(next);
  };

  const formId = String(props.formId ?? "").trim();
  const linkedSubform = formId ? subforms[formId] : undefined;
  const defaultType = defaultTypeOption(props);
  const activeDefaultValue =
    defaultType === "text"
      ? formatValue(props.defaultValueText)
      : formatValue(props.defaultValue);

  const openExpressionEditor = (): void => {
    setExpressionDraft(formatValue(props.defaultValue) || formatValue(props.defaultValueText));
    setExpressionOpen(true);
  };

  const applyExpression = (): void => {
    onFieldPatch(defaultValuePatchForType("expression", expressionDraft));
    setExpressionOpen(false);
  };

  return (
    <div className={styles.fieldStack}>
      <Field label="Label">
        <Input value={formatValue(props.label)} onChange={(_event, data) => onFieldPatch({ label: data.value })} />
      </Field>
      <Field
        label="Data name"
        hint={
          dataNameDraft.trim() !== currentDataName
            ? "Apply to rename this field and rewrite references across all forms and subforms."
            : "dataName"
        }
      >
        <div className={styles.switchRow}>
          <Input
            style={{ flexGrow: 1, minWidth: 160 }}
            value={dataNameDraft}
            onChange={(_event, data) => setDataNameDraft(data.value)}
            onBlur={commitRename}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitRename();
              }
            }}
          />
          <Button
            size="small"
            appearance="outline"
            disabled={!dataNameDraft.trim() || dataNameDraft.trim() === currentDataName}
            onClick={commitRename}
          >
            Apply data name
          </Button>
        </div>
      </Field>
      <div className={styles.fieldGrid}>
        <Field label="Field type">
          <FluentSelect
            ariaLabel="Field type"
            value={type}
            options={FIELD_TYPE_OPTIONS.map((option) => ({
              value: option,
              text: `${fieldTypeLabel(option)} (${option})`,
            }))}
            onChange={(nextType) => onFieldTypeChange(nextType)}
          />
        </Field>
        <Field label="Display style" hint="displayStyle">
          <Input
            value={formatValue(props.displayStyle)}
            placeholder="For example: vertical or horizontal"
            onChange={(_event, data) => onFieldPatch({ displayStyle: data.value })}
          />
        </Field>
      </div>

      {!CONTENT_TYPES.has(type) ? (
        <Field label="Help text" hint="helpText">
          <Textarea
            value={formatValue(props.helpText)}
            resize="vertical"
            onChange={(_event, data) => onFieldPatch({ helpText: data.value })}
          />
        </Field>
      ) : (
        <Field label="Content (sanitised HTML)" hint="content">
          <Textarea
            className={styles.jsonArea}
            value={formatValue(props.content)}
            resize="vertical"
            onChange={(_event, data) => onFieldPatch({ content: data.value })}
          />
        </Field>
      )}

      {node.kind !== "subform" ? (
        <div className={styles.switchRow}>
          <Switch
            label="Required (mandatory)"
            checked={asBoolean(props.mandatory)}
            onChange={(_event, data) => onFieldPatch({ mandatory: data.checked })}
          />
          <Switch
            label="Read only"
            checked={asBoolean(props.readOnly)}
            onChange={(_event, data) => onFieldPatch({ readOnly: data.checked })}
          />
          <Switch
            label="Initially hidden"
            checked={asBoolean(props.hidden)}
            onChange={(_event, data) => onFieldPatch({ hidden: data.checked })}
          />
          <Switch
            label="Include in summary"
            checked={asBoolean(props.summaryField)}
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
                value={formId}
                placeholder="Select or create a subform definition"
                options={[
                  ...Object.entries(subforms).map(([id, subform]) => ({
                    value: id,
                    text: `${subform.formName} — ${id}`,
                  })),
                  {
                    value: NEW_SUBFORM_OPTION,
                    text: "Create new subform…",
                    description: "Generate a new AF-Form-* definition and link it to this field",
                  },
                ]}
                onChange={(nextFormId) => {
                  if (nextFormId === NEW_SUBFORM_OPTION) {
                    onCreateSubform?.();
                    return;
                  }
                  const subform = subforms[nextFormId];
                  onFieldPatch({
                    formId: nextFormId,
                    formName: subform?.formName ?? "",
                    form: nextFormId ? `"${nextFormId}"` : "",
                  });
                }}
              />
            </Field>
            <Field label="Subform display name" hint="formName">
              <Input
                value={formatValue(props.formName)}
                onChange={(_event, data) => onFieldPatch({ formName: data.value })}
              />
            </Field>
          </div>
          {!formId || !linkedSubform ? (
            <MessageBar intent="warning">
              <MessageBarBody>
                <MessageBarTitle>
                  {formId ? `Subform ${formId} is not loaded` : "No subform definition selected"}
                </MessageBarTitle>
                Choose a loaded subform definition from the picker above, or create a new one to link this field.
                <div className={styles.switchRow} style={{ marginTop: 8 }}>
                  <Button size="small" appearance="primary" icon={<AddRegular />} onClick={() => onCreateSubform?.()}>
                    Create new subform
                  </Button>
                </div>
              </MessageBarBody>
            </MessageBar>
          ) : (
            <>
              <div className={styles.fieldGrid}>
                <Field label="Subform name" hint="formName on the shared subform definition">
                  <Input
                    value={linkedSubform.formName ?? ""}
                    onChange={(_event, data) => onSubformMetaChange?.(formId, { formName: data.value })}
                  />
                </Field>
                <Field label="Subform description" hint="formDescription">
                  <Input
                    value={linkedSubform.formDescription ?? ""}
                    onChange={(_event, data) => onSubformMetaChange?.(formId, { formDescription: data.value })}
                  />
                </Field>
              </div>
              <div className={styles.switchRow}>
                <Button
                  size="small"
                  appearance="outline"
                  icon={<CopyRegular />}
                  onClick={() => onCloneSubform?.(formId)}
                >
                  Clone subform
                </Button>
                <Button
                  size="small"
                  appearance="outline"
                  icon={<AddRegular />}
                  onClick={() => onAddFieldToSubform?.(formId)}
                >
                  Add field to subform
                </Button>
                <Button
                  size="small"
                  appearance="outline"
                  icon={<AddRegular />}
                  onClick={() => onAddSectionToSubform?.(formId)}
                >
                  Add section to subform
                </Button>
              </div>
            </>
          )}
          <div className={styles.switchRow}>
            <Switch
              label="Repeatable (multiple entries)"
              checked={asBoolean(props.repeatable)}
              onChange={(_event, data) => onFieldPatch({ repeatable: data.checked })}
            />
          </div>
        </>
      ) : null}

      {supportsDefaultValue(type) && node.kind !== "subform" ? (
        <section className={styles.advancedSection} aria-label="Default value">
          <Field label="Default value type" hint="defaultType">
            <FluentSelect
              ariaLabel="Default value type"
              value={defaultType}
              options={DEFAULT_VALUE_TYPE_OPTIONS.map((option) => ({
                value: option.value,
                text: option.text,
                description: option.description,
              }))}
              onChange={(nextType) =>
                onFieldPatch(defaultTypeSwitchPatch(props, nextType as DefaultValueTypeOption))
              }
            />
          </Field>
          {defaultType === "specific" ? (
            <Field label="Default value" hint="defaultValue">
              <Input
                value={formatValue(props.defaultValue)}
                onChange={(_event, data) => onFieldPatch({ defaultValue: data.value })}
              />
            </Field>
          ) : null}
          {defaultType === "text" ? (
            <Field label="Default value text" hint="defaultValueText">
              <Input
                value={formatValue(props.defaultValueText)}
                onChange={(_event, data) => onFieldPatch({ defaultValueText: data.value })}
              />
            </Field>
          ) : null}
          {defaultType === "today" ? (
            <Caption1>Defaults to today&apos;s date at runtime (today()).</Caption1>
          ) : null}
          {defaultType === "expression" ? (
            <>
              <Field label="Default value expression" hint="Service Designer expression, for example {otherField} or today()">
                <div className={styles.switchRow}>
                  <Input
                    style={{ flexGrow: 1, minWidth: 160 }}
                    value={activeDefaultValue}
                    onChange={(_event, data) => onFieldPatch({ defaultValue: data.value })}
                  />
                  <Button size="small" appearance="outline" icon={<EditRegular />} onClick={openExpressionEditor}>
                    Edit default expression
                  </Button>
                </div>
              </Field>
              <Caption1>
                Open the expression editor for validation, field-token completion and help.
              </Caption1>
            </>
          ) : null}
        </section>
      ) : null}

      <section className={styles.logicSection} aria-label="Field options">
        <div className={styles.fieldGrid}>
          {DEFAULT_VALUE_FIELD_TYPES.has(type) || ["text", "textarea", "number", "range"].includes(type) ? (
            <>
              <Field label="Prefix" hint="prefix">
                <Input
                  value={formatValue(props.prefix)}
                  onChange={(_event, data) => onFieldPatch({ prefix: data.value })}
                />
              </Field>
              <Field label="Suffix" hint="suffix">
                <Input
                  value={formatValue(props.suffix)}
                  onChange={(_event, data) => onFieldPatch({ suffix: data.value })}
                />
              </Field>
            </>
          ) : null}
          {["number", "range"].includes(type) ? (
            <Field label="Decimal places" hint="decimalPlaces">
              <Input
                type="number"
                min={0}
                value={formatValue(props.decimalPlaces)}
                onChange={(_event, data) => {
                  const trimmed = data.value.trim();
                  const numeric = Number(trimmed);
                  onFieldPatch({
                    decimalPlaces: trimmed === "" ? "" : Number.isFinite(numeric) ? numeric : trimmed,
                  });
                }}
              />
            </Field>
          ) : null}
          {TEXT_LIKE_TYPES.has(type) || ["select", "textarea"].includes(type) ? (
            <Field label="Placeholder" hint="inputMaskPlaceholder">
              <Input
                value={formatValue(props.inputMaskPlaceholder)}
                onChange={(_event, data) => onFieldPatch({ inputMaskPlaceholder: data.value })}
              />
            </Field>
          ) : null}
          {["date", "datetime"].includes(type) ? (
            <Field label="Date format" hint="dateFormat">
              <Input
                value={formatValue(props.dateFormat)}
                placeholder="dd/mm/yyyy"
                onChange={(_event, data) => onFieldPatch({ dateFormat: data.value })}
              />
            </Field>
          ) : null}
          {["time", "datetime"].includes(type) ? (
            <Field label="Time format" hint="timeFormat">
              <Input
                value={formatValue(props.timeFormat)}
                placeholder="HH:mm"
                onChange={(_event, data) => onFieldPatch({ timeFormat: data.value })}
              />
            </Field>
          ) : null}
          {["range"].includes(type) ? (
            <>
              <Field label="Minimum" hint="minimum">
                <Input
                  value={formatValue(props.minimum)}
                  onChange={(_event, data) => onFieldPatch({ minimum: data.value })}
                />
              </Field>
              <Field label="Maximum" hint="maximum">
                <Input
                  value={formatValue(props.maximum)}
                  onChange={(_event, data) => onFieldPatch({ maximum: data.value })}
                />
              </Field>
              <Field label="Step" hint="stepValue">
                <Input
                  value={formatValue(props.stepValue)}
                  onChange={(_event, data) => onFieldPatch({ stepValue: data.value })}
                />
              </Field>
            </>
          ) : null}
          {["spacer"].includes(type) ? (
            <Field label="Height" hint="height">
              <Input
                value={formatValue(props.height)}
                placeholder="24px"
                onChange={(_event, data) => onFieldPatch({ height: data.value })}
              />
            </Field>
          ) : null}
          {CHOICE_TYPES.has(type) ? (
            <Caption1>Choice options and the “Other” toggle are on the Choices tab.</Caption1>
          ) : null}
        </div>
      </section>

      {onFieldPropsReplace ? (
        <AdvancedPropertiesEditor
          ownerId={node.id}
          properties={props}
          styles={styles}
          onApply={onFieldPropsReplace}
        />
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

      <Dialog open={expressionOpen} onOpenChange={(_event, data) => setExpressionOpen(data.open)}>
        <DialogSurface className={styles.conditionDialogSurface}>
          <DialogBody>
            <DialogTitle>Edit default value expression</DialogTitle>
            <DialogContent className={styles.conditionDialogContent}>
              <Caption1 className={styles.conditionDialogHelp}>
                Enter an Service Designer expression. Field references use curly braces, for example {"{otherField}"} or{" "}
                {"{subform/field}"}.
              </Caption1>
              <ExpressionEditor
                label="Default value expression"
                value={expressionDraft}
                onChange={setExpressionDraft}
                tokens={formulaTokens ?? []}
                evaluateToken={evaluateToken}
                dialect="achieve"
                showVisualBuilder={false}
              />
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setExpressionOpen(false)}>
                Cancel
              </Button>
              <Button appearance="primary" onClick={applyExpression}>
                Apply expression
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
