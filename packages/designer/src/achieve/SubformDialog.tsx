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
  Textarea,
} from "@fluentui/react-components";
import type { AchieveForm } from "@crownforms/core";
import { FluentSelect } from "../FluentSelect";
import type { DesignerStyles } from "./styles";

export interface SubformDialogValues {
  name: string;
  description: string;
  cloneFrom?: string;
}

export function SubformDialog({
  open,
  mode,
  formId,
  initialName,
  initialDescription,
  initialCloneFrom,
  subforms,
  onOpenChange,
  onSubmit,
  styles,
}: {
  open: boolean;
  mode: "create" | "edit";
  formId?: string;
  initialName: string;
  initialDescription: string;
  initialCloneFrom?: string;
  subforms: Record<string, AchieveForm>;
  onOpenChange: (open: boolean) => void;
  onSubmit: (values: SubformDialogValues) => void;
  styles: DesignerStyles;
}) {
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const [cloneFrom, setCloneFrom] = useState(initialCloneFrom ?? "");

  useEffect(() => {
    if (!open) return;
    setName(initialName);
    setDescription(initialDescription);
    setCloneFrom(initialCloneFrom ?? "");
  }, [open, formId, initialName, initialDescription, initialCloneFrom]);

  const cloneOptions = Object.entries(subforms).map(([id, subform]) => ({
    value: id,
    text: subform.formName || id,
    description: id,
  }));

  const submit = (): void => {
    if (!name.trim()) return;
    const cloneSource = cloneFrom || undefined;
    if (mode === "create" && cloneSource && subforms[cloneSource]) {
      const sourceName = subforms[cloneSource]!.formName || "Subform";
      const sameAsSource =
        name.trim() === `${sourceName} (copy)` || name.trim() === sourceName;
      if (!description.trim() && sameAsSource) {
        onSubmit({ name: name.trim(), description: "", cloneFrom: cloneSource });
        return;
      }
    }
    onSubmit({ name: name.trim(), description, ...(cloneSource ? { cloneFrom: cloneSource } : {}) });
  };

  return (
    <Dialog open={open} onOpenChange={(_event, data) => onOpenChange(data.open)}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>
            {mode === "edit" ? "Edit subform definition" : cloneFrom ? "Clone subform definition" : "New subform definition"}
          </DialogTitle>
          <DialogContent className={styles.fieldStack}>
            <Field label="Subform name" required>
              <Input
                autoFocus
                value={name}
                placeholder="For example: Occupant details"
                onChange={(_event, data) => setName(data.value)}
              />
            </Field>
            <Field label="Subform description" hint="Optional. Stored as formDescription.">
              <Textarea
                value={description}
                resize="vertical"
                onChange={(_event, data) => setDescription(data.value)}
              />
            </Field>
            {mode === "create" && Object.keys(subforms).length > 0 ? (
              <Field label="Start from" hint="Clone an existing subform definition or start blank.">
                <FluentSelect
                  ariaLabel="Clone from existing subform"
                  value={cloneFrom}
                  placeholder="Start blank (new section, no fields)"
                  options={[
                    { value: "", text: "Start blank", description: "New empty subform definition" },
                    ...cloneOptions,
                  ]}
                  onChange={(value) => {
                    setCloneFrom(value);
                    if (value && subforms[value]) {
                      const source = subforms[value]!;
                      if (!name.trim() || name.trim() === "Subform") {
                        setName(`${source.formName || "Subform"} (copy)`);
                      }
                      if (!description.trim()) setDescription(source.formDescription ?? "");
                    }
                  }}
                />
              </Field>
            ) : null}
            {formId ? (
              <Caption1>
                Generated definition id: <code>{formId}</code>
              </Caption1>
            ) : (
              <Caption1>
                CrownForms generates a unique <code>AF-Form-*</code> id for this subform definition.
              </Caption1>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button appearance="primary" disabled={!name.trim()} onClick={submit}>
              {mode === "edit" ? "Save subform" : "Create subform"}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
