import { Badge, Button, Caption1, Field, Input, Textarea } from "@fluentui/react-components";
import { AddRegular, ArrowDownRegular, ArrowUpRegular, DeleteRegular } from "@fluentui/react-icons";
import type { DesignerNode } from "./designer-model";
import type { DesignerStyles } from "./styles";

export function SectionOverview({
  node,
  styles,
  onRootFormChange,
  onSectionNameChange,
  onAddField,
  onMoveSection,
  onDeleteSection,
  canMoveUp,
  canMoveDown,
}: {
  node: DesignerNode;
  styles: DesignerStyles;
  onRootFormChange: (patch: { formName?: string; formDescription?: string }) => void;
  onSectionNameChange: (name: string) => void;
  onAddField: () => void;
  onMoveSection: (delta: -1 | 1) => void;
  onDeleteSection: () => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
}) {
  const section = node.section;
  return (
    <div className={styles.fieldStack}>
      <Field label="Section name">
        <Input value={section?.name ?? node.label} onChange={(_event, data) => onSectionNameChange(data.value)} />
      </Field>
      <div className={styles.fieldGrid}>
        <Field label="Kind">
          <Input readOnly value={node.formRef ? "Subform section" : "Section"} />
        </Field>
        <Field label="Fields">
          <Input readOnly value={String(node.children.length)} />
        </Field>
      </div>
      <Field label="Form / service name" hint="Edits the root form title used by the engine and page chrome.">
        <Input
          value={node.rootFormName ?? ""}
          onChange={(_event, data) => onRootFormChange({ formName: data.value })}
        />
      </Field>
      <Field label="Form description" hint="Shown beneath the title in single-page and custom renderers.">
        <Textarea
          value={node.rootFormDescription ?? ""}
          resize="vertical"
          onChange={(_event, data) => onRootFormChange({ formDescription: data.value })}
        />
      </Field>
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
      <div className={styles.switchRow}>
        <Button size="small" appearance="outline" icon={<AddRegular />} onClick={onAddField}>
          Add field to this section
        </Button>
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
