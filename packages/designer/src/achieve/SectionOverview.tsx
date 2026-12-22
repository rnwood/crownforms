import { Badge, Button, Caption1, Field, Input, Textarea } from "@fluentui/react-components";
import { AddRegular, ArrowDownRegular, ArrowUpRegular, CopyRegular, DeleteRegular } from "@fluentui/react-icons";
import type { AchieveForm } from "@crownforms/core";
import type { DesignerNode } from "./designer-model";
import { AdvancedPropertiesEditor } from "./AdvancedPropertiesEditor";
import type { DesignerStyles } from "./styles";

export function SectionOverview({
  node,
  form,
  styles,
  onRootFormChange,
  onSubformMetaChange,
  onCloneSubform,
  onSectionNameChange,
  onSectionPropsReplace,
  onAddField,
  onAddSection,
  onMoveSection,
  onDeleteSection,
  canMoveUp,
  canMoveDown,
}: {
  node: DesignerNode;
  form?: AchieveForm;
  styles: DesignerStyles;
  onRootFormChange: (patch: { formName?: string; formDescription?: string }) => void;
  onSubformMetaChange?: (formId: string, patch: { formName?: string; formDescription?: string }) => void;
  onCloneSubform?: (formId: string) => void;
  onSectionNameChange: (name: string) => void;
  onSectionPropsReplace?: (props: Record<string, unknown>) => void;
  onAddField: () => void;
  onAddSection?: () => void;
  onMoveSection: (delta: -1 | 1) => void;
  onDeleteSection: () => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
}) {
  const section = node.section;
  const isSubformSection = Boolean(node.formRef);
  return (
    <div className={styles.fieldStack}>
      <Field label="Section name">
        <Input value={section?.name ?? node.label} onChange={(_event, data) => onSectionNameChange(data.value)} />
      </Field>
      <div className={styles.fieldGrid}>
        <Field label="Kind">
          <Input readOnly value={isSubformSection ? "Subform section" : "Section"} />
        </Field>
        <Field label="Fields">
          <Input readOnly value={String(node.children.length)} />
        </Field>
      </div>
      {isSubformSection && node.formRef ? (
        <section className={styles.advancedSection} aria-label="Subform details">
          <Caption1>
            This section belongs to the shared subform definition <code>{node.formRef}</code>.
          </Caption1>
          <Field label="Subform name" hint="formName on the subform definition">
            <Input
              value={form?.formName ?? node.formName ?? ""}
              onChange={(_event, data) => onSubformMetaChange?.(node.formRef!, { formName: data.value })}
            />
          </Field>
          <Field label="Subform description" hint="formDescription">
            <Textarea
              value={form?.formDescription ?? ""}
              resize="vertical"
              onChange={(_event, data) => onSubformMetaChange?.(node.formRef!, { formDescription: data.value })}
            />
          </Field>
          {onCloneSubform ? (
            <div>
              <Button
                size="small"
                appearance="outline"
                icon={<CopyRegular />}
                onClick={() => onCloneSubform(node.formRef!)}
              >
                Clone subform
              </Button>
            </div>
          ) : null}
        </section>
      ) : (
        <>
          <Field label="Form / service name" hint="Edits the root form title used by the engine and page chrome.">
            <Input
              value={form?.formName ?? node.rootFormName ?? ""}
              onChange={(_event, data) => onRootFormChange({ formName: data.value })}
            />
          </Field>
          <Field label="Form description" hint="Shown beneath the title in single-page and custom renderers.">
            <Textarea
              value={form?.formDescription ?? node.rootFormDescription ?? ""}
              resize="vertical"
              onChange={(_event, data) => onRootFormChange({ formDescription: data.value })}
            />
          </Field>
        </>
      )}
      <Field label="Properties">
        {node.flags.length > 0 ? (
          <div className={styles.nodeBadges}>
            {node.flags.map((flag) => (
              <Badge key={flag} appearance="tint" color="informative">
                {flag}
              </Badge>
            ))}
          </div>
        ) : (
          <Caption1>No conditions or validation rules are declared on this section.</Caption1>
        )}
      </Field>
      {onSectionPropsReplace && section ? (
        <AdvancedPropertiesEditor
          ownerId={node.id}
          properties={section.props ?? {}}
          styles={styles}
          onApply={onSectionPropsReplace}
        />
      ) : null}
      <div className={styles.switchRow}>
        <Button size="small" appearance="outline" icon={<AddRegular />} onClick={onAddField}>
          Add field to this section
        </Button>
        {onAddSection ? (
          <Button size="small" appearance="outline" icon={<AddRegular />} onClick={onAddSection}>
            {isSubformSection ? "Add section to this subform" : "Add section to this form"}
          </Button>
        ) : null}
        <Button
          size="small"
          appearance="outline"
          icon={<ArrowUpRegular />}
          disabled={!canMoveUp}
          onClick={() => onMoveSection(-1)}
        >
          Move section up
        </Button>
        <Button
          size="small"
          appearance="outline"
          icon={<ArrowDownRegular />}
          disabled={!canMoveDown}
          onClick={() => onMoveSection(1)}
        >
          Move section down
        </Button>
        <Button size="small" appearance="outline" icon={<DeleteRegular />} onClick={onDeleteSection}>
          Delete section
        </Button>
      </div>
    </div>
  );
}
