import { Caption1, Field, Input, Subtitle2 } from "@fluentui/react-components";
import type { AchieveField } from "@crownforms/core";
import { ConditionsSection } from "./ConditionsSection";
import { LookupEditor } from "./LookupEditor";
import type { DesignerLookupSourceOption, DesignerLookupTester } from "./types";
import {
  BOUND_PROPS,
  CHOICE_PROPS,
  CHOICE_TYPES,
  COMMON_TEXT_PROPS,
  CONDITION_FIELDS,
  LENGTH_PROPS,
  NUMBER_DATE_PROPS,
  SUBFORM_PROPS,
  TEXT_LIKE_TYPES,
  UPLOAD_PROPS,
  type TextPropSpec,
} from "./constants";
import { collectFormulaTokens, type DesignerNode } from "./designer-model";
import { expressionModePatch, formatValue, isExpressionProp } from "./helpers";
import { ValueOrExpressionField } from "../expression-editor/ValueOrExpressionField";
import type { DesignerStyles } from "./styles";

export function LogicPanel({
  node,
  styles,
  formulaTokens,
  evaluateToken,
  lookupSources,
  onTestLookup,
  onFieldPatch,
  onSectionPatch,
}: {
  node: DesignerNode;
  styles: DesignerStyles;
  formulaTokens: ReturnType<typeof collectFormulaTokens>;
  evaluateToken: (path: string) => unknown;
  lookupSources?: DesignerLookupSourceOption[];
  onTestLookup?: DesignerLookupTester;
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
  const boundProps = ["number", "date", "datetime", "time"].includes(type) ? BOUND_PROPS : [];
  if (["number", "date", "datetime", "time"].includes(type)) textProps.push(...NUMBER_DATE_PROPS);
  if (["date", "datetime"].includes(type)) textProps.push({ key: "dateFormatMessage", label: "Date format error message" });
  if (type === "time") textProps.push({ key: "timeFormatMessage", label: "Time format error message" });
  if (CHOICE_TYPES.has(type)) {
    textProps.push(...CHOICE_PROPS);
    if (type === "checkbox") textProps.push({ key: "selectCondition", label: "Select condition (advanced object syntax)" });
  }
  if (type === "upload") textProps.push(...UPLOAD_PROPS);
  if (type === "subform") textProps.push(...SUBFORM_PROPS);

  // Required, read-only and visibility conditions are combined with their
  // static switches in the Overview tab; only the custom validation rule stays
  // as a standalone expression-only condition card.
  const conditions = CONDITION_FIELDS.filter(
    (condition) =>
      condition.key !== "displayCondition" &&
      condition.key !== "mandatoryCondition" &&
      condition.key !== "readonlyCondition",
  ).map((condition) => ({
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
            Connect this field to a host lookup data source, map Crown Expression inputs and map selected row fields.
            Most fields can leave these blank.
          </Caption1>
        </div>
        <LookupEditor
          node={node}
          props={props}
          styles={styles}
          formulaTokens={formulaTokens}
          evaluateToken={evaluateToken}
          lookupSources={lookupSources}
          onTestLookup={onTestLookup}
          onFieldPatch={onFieldPatch}
        />
      </section>

      {textProps.length > 0 || boundProps.length > 0 || type === "upload" ? (
        <section className={styles.logicSection} aria-labelledby={`validation-${node.id}`}>
          <div className={styles.logicSectionHeader}>
            <Subtitle2 id={`validation-${node.id}`}>Validation &amp; messages</Subtitle2>
            <Caption1 className={styles.logicSectionHint}>
              Length, range, pattern and custom error messages for this field type. Bounds are static values by default;
              use fx for an expression.
            </Caption1>
          </div>
          {boundProps.length > 0 ? (
            <div className={styles.logicGrid}>
              {boundProps.map((spec) => {
                const mode = isExpressionProp(props, spec.key) ? "expression" : "static";
                return (
                  <ValueOrExpressionField
                    key={spec.key}
                    label={spec.label}
                    value={formatValue(props[spec.key])}
                    mode={mode}
                    onChange={(value) => onFieldPatch({ [spec.key]: value })}
                    onModeChange={(nextMode, value) =>
                      onFieldPatch({
                        [spec.key]: value,
                        ...expressionModePatch(props, spec.key, nextMode === "expression"),
                      })
                    }
                    tokens={formulaTokens}
                    evaluateToken={evaluateToken}
                    dialect="achieve"
                    compact
                    hint={`${spec.key}. Static value by default; fx evaluates an expression against current form values.`}
                  />
                );
              })}
            </div>
          ) : null}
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
        <ValueOrExpressionField
          label="Section validation message"
          value={formatValue(props.validationMessage)}
          mode={isExpressionProp(props, "validationMessage") ? "expression" : "static"}
          onChange={(value) =>
            onSectionPatch({
              validationMessage: value,
              ...expressionModePatch(props, "validationMessage", true),
            })
          }
          onModeChange={(mode, value) =>
            onSectionPatch({
              validationMessage: value,
              ...expressionModePatch(props, "validationMessage", mode === "expression"),
            })
          }
          tokens={formulaTokens}
          evaluateToken={evaluateToken}
          dialect="achieve"
          compact
          hint="Static section error message. Use fx for a Service Designer expression returning the message text."
        />
      </section>
    </div>
  );
}
