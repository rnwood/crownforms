import { Caption1, Field, Input, Subtitle2 } from "@fluentui/react-components";
import type { AchieveField } from "@crownforms/core";
import { FluentSelect } from "../FluentSelect";
import { ConditionsSection } from "./ConditionsSection";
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

  const lookupTrigger = formatValue(props.lookupCondition);
  const conditions = CONDITION_FIELDS.map((condition) => ({
    ...condition,
    value: formatValue(props[condition.key]),
  }));

  return (
    <div className={styles.logicStack}>
      <section className={styles.logicSection} aria-labelledby={`conditions-${node.id}`}>
        <div className={styles.logicSectionHeader}>
          <Subtitle2 id={`conditions-${node.id}`}>Conditions</Subtitle2>
          <Caption1 className={styles.logicSectionHint}>
            Current formulas for this field. Open Edit to change, validate or build a condition in the full expression editor.
          </Caption1>
        </div>
        <ConditionsSection
          key={node.id}
          conditions={conditions}
          formulaTokens={formulaTokens}
          evaluateToken={evaluateToken}
          onChange={(key, value) => onFieldPatch({ [key]: value })}
          styles={styles}
        />
      </section>

      <section className={styles.logicSection} aria-labelledby={`lookup-${node.id}`}>
        <div className={styles.logicSectionHeader}>
          <Subtitle2 id={`lookup-${node.id}`}>Lookup &amp; data source</Subtitle2>
          <Caption1 className={styles.logicSectionHint}>
            Optional server lookup integration and trigger. Most fields can leave these blank.
          </Caption1>
        </div>
        <div className={styles.logicGrid}>
          <Field label="Lookup integration id" hint="lookup">
            <Input value={formatValue(props.lookup)} onChange={(_event, data) => onFieldPatch({ lookup: data.value })} />
          </Field>
          <Field label="Lookup trigger" hint="lookupCondition">
            <FluentSelect
              ariaLabel="Lookup trigger"
              value={lookupTrigger || "Not set"}
              options={LOOKUP_TRIGGERS.map((option) => ({ value: option || "Not set", text: option || "Not set" }))}
              onChange={(selected) => onFieldPatch({ lookupCondition: selected === "Not set" ? "" : selected })}
            />
          </Field>
          <Field label="List source" hint="listSource">
            <Input value={formatValue(props.listSource)} onChange={(_event, data) => onFieldPatch({ listSource: data.value })} />
          </Field>
        </div>
      </section>

      {textProps.length > 0 || type === "upload" ? (
        <section className={styles.logicSection} aria-labelledby={`validation-${node.id}`}>
          <div className={styles.logicSectionHeader}>
            <Subtitle2 id={`validation-${node.id}`}>Validation &amp; messages</Subtitle2>
            <Caption1 className={styles.logicSectionHint}>
              Length, range, pattern and custom error messages for this field type.
            </Caption1>
          </div>
          <div className={styles.logicGrid}>
            {textProps.map((spec) => (
              <Field key={spec.key} label={spec.label} hint={spec.key}>
                <Input
                  value={formatValue(props[spec.key])}
                  onChange={(_event, data) => onFieldPatch({ [spec.key]: data.value })}
                />
              </Field>
            ))}
            {type === "upload" ? (
              <Field label="Accepted file types" hint="fileType - comma-separated extensions, for example .pdf, .jpg">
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
        </section>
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
  const conditions = [
    {
      key: "displayCondition",
      label: "Section display condition",
      help: "The section is shown when this expression is true. Leave blank to always show the section.",
      value: formatValue(props.displayCondition),
    },
    {
      key: "validation",
      label: "Section validation",
      help: "The section is valid when this expression is true.",
      value: formatValue(props.validation),
    },
  ];

  return (
    <div className={styles.logicStack}>
      <section className={styles.logicSection} aria-labelledby={`section-conditions-${node.id}`}>
        <div className={styles.logicSectionHeader}>
          <Subtitle2 id={`section-conditions-${node.id}`}>Conditions</Subtitle2>
          <Caption1 className={styles.logicSectionHint}>
            Current section rules. Open Edit to maintain the formula in the full expression editor.
          </Caption1>
        </div>
        <ConditionsSection
          key={node.id}
          conditions={conditions}
          formulaTokens={formulaTokens}
          evaluateToken={evaluateToken}
          onChange={(key, value) => onSectionPatch({ [key]: value })}
          styles={styles}
        />
      </section>
      <section className={styles.logicSection} aria-labelledby={`section-messages-${node.id}`}>
        <div className={styles.logicSectionHeader}>
          <Subtitle2 id={`section-messages-${node.id}`}>Messages</Subtitle2>
        </div>
        <Field label="Section validation message">
          <Input
            value={formatValue(props.validationMessage)}
            onChange={(_event, data) => onSectionPatch({ validationMessage: data.value })}
          />
        </Field>
      </section>
    </div>
  );
}
