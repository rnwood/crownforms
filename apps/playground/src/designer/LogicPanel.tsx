import { Field, Input } from "@fluentui/react-components";
import type { AchieveField } from "@crownforms/core";
import { ExpressionEditor } from "../ExpressionEditor";
import { FluentSelect } from "../FluentSelect";
import {
  CHOICE_PROPS,
  CHOICE_TYPES,
  COMMON_TEXT_PROPS,
  CONDITION_FIELDS,
  LENGTH_PROPS,
  LOOKUP_TRIGGERS,
  NUMBER_DATE_PROPS,
  SUBFORM_PROPS,
  TEXT_LIKE_TYPES,
  UPLOAD_PROPS,
  type TextPropSpec,
} from "./constants";
import { collectFormulaTokens, type DesignerNode } from "./designer-model";
import { formatValue } from "./helpers";
import type { DesignerStyles } from "./styles";

export function LogicPanel({
  node,
  styles,
  formulaTokens,
  evaluateToken,
  onFieldPatch,
  onSectionPatch,
}: {
  node: DesignerNode;
  styles: DesignerStyles;
  formulaTokens: ReturnType<typeof collectFormulaTokens>;
  evaluateToken: (path: string) => unknown;
  onFieldPatch: (patch: Record<string, unknown>) => void;
  onSectionPatch: (patch: Record<string, unknown>) => void;
}) {
  if (node.kind === "section") {
    return <SectionLogic node={node} styles={styles} formulaTokens={formulaTokens} evaluateToken={evaluateToken} onSectionPatch={onSectionPatch} />;
  }

  const field = node.field as AchieveField | undefined;
  if (!field) return null;
  const props = field.props;
  const type = field.type;
  const textProps: TextPropSpec[] = [...COMMON_TEXT_PROPS];
  if (TEXT_LIKE_TYPES.has(type)) textProps.push(...LENGTH_PROPS);
  if (["number", "date", "datetime", "time"].includes(type)) textProps.push(...NUMBER_DATE_PROPS);
  if (["date", "datetime"].includes(type)) textProps.push({ key: "dateFormatMessage", label: "Date format error message" });
  if (type === "time") textProps.push({ key: "timeFormatMessage", label: "Time format error message" });
  if (CHOICE_TYPES.has(type)) {
    textProps.push(...CHOICE_PROPS);
    if (type === "checkbox") textProps.push({ key: "selectCondition", label: "Select condition (advanced object syntax)" });
  }
  if (type === "upload") textProps.push(...UPLOAD_PROPS);
  if (type === "subform") textProps.push(...SUBFORM_PROPS);

  const trigger = formatValue(props.lookupCondition);
  return (
    <div className={styles.fieldStack}>
      {CONDITION_FIELDS.map((condition) => (
        <ExpressionEditor
          key={condition.key}
          label={condition.label}
          value={formatValue(props[condition.key])}
          onChange={(value) => onFieldPatch({ [condition.key]: value })}
          tokens={formulaTokens}
          helpText={condition.help}
          evaluateToken={evaluateToken}
        />
      ))}

      <Field label="Lookup integration id" hint="lookup">
        <Input value={formatValue(props.lookup)} onChange={(_event, data) => onFieldPatch({ lookup: data.value })} />
      </Field>
      <div className={styles.fieldGrid}>
        <Field label="Lookup trigger" hint="lookupCondition">
          <FluentSelect
            ariaLabel="Lookup trigger"
            value={trigger || "Not set"}
            options={LOOKUP_TRIGGERS.map((option) => ({ value: option || "Not set", text: option || "Not set" }))}
            onChange={(selected) => onFieldPatch({ lookupCondition: selected === "Not set" ? "" : selected })}
          />
        </Field>
        <Field label="List source" hint="listSource">
          <Input value={formatValue(props.listSource)} onChange={(_event, data) => onFieldPatch({ listSource: data.value })} />
        </Field>
      </div>

      {textProps.map((spec) => (
        <Field key={spec.key} label={spec.label} hint={spec.key}>
          <Input
            value={formatValue(props[spec.key])}
            onChange={(_event, data) => onFieldPatch({ [spec.key]: data.value })}
          />
        </Field>
      ))}

      {type === "upload" ? (
        <Field label="Accepted file types" hint="fileType — comma-separated extensions, for example .pdf, .jpg">
          <Input
            value={Array.isArray(props.fileType) ? props.fileType.join(", ") : ""}
            onChange={(_event, data) =>
              onFieldPatch({
                fileType: data.value
                  .split(",")
                  .map((part) => part.trim())
                  .filter(Boolean),
              })
            }
          />
        </Field>
      ) : null}
    </div>
  );
}

function SectionLogic({
  node,
  styles,
  formulaTokens,
  evaluateToken,
  onSectionPatch,
}: {
  node: DesignerNode;
  styles: DesignerStyles;
  formulaTokens: ReturnType<typeof collectFormulaTokens>;
  evaluateToken: (path: string) => unknown;
  onSectionPatch: (patch: Record<string, unknown>) => void;
}) {
  const props = node.section?.props ?? {};
  return (
    <div className={styles.fieldStack}>
      <ExpressionEditor
        label="Section display condition"
        value={formatValue(props.displayCondition)}
        onChange={(value) => onSectionPatch({ displayCondition: value })}
        tokens={formulaTokens}
        helpText="The section is shown when this expression is true. Leave blank to always show the section."
        evaluateToken={evaluateToken}
      />
      <ExpressionEditor
        label="Section validation"
        value={formatValue(props.validation)}
        onChange={(value) => onSectionPatch({ validation: value })}
        tokens={formulaTokens}
        helpText="The section is valid when this expression is true."
        evaluateToken={evaluateToken}
      />
      <Field label="Section validation message">
        <Input
          value={formatValue(props.validationMessage)}
          onChange={(_event, data) => onSectionPatch({ validationMessage: data.value })}
        />
      </Field>
    </div>
  );
}
