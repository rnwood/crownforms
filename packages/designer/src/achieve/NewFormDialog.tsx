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
import type { DesignerStyles } from "./styles";

export function NewFormDialog({
  open,
  onOpenChange,
  name,
  description,
  onNameChange,
  onDescriptionChange,
  onCreate,
  styles,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  description: string;
  onNameChange: (value: string) => void;
  onDescriptionChange: (value: string) => void;
  onCreate: () => void;
  styles: DesignerStyles;
}) {
  return (
    <Dialog open={open} onOpenChange={(_event, data) => onOpenChange(data.open)}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>New form or service</DialogTitle>
          <DialogContent className={styles.fieldStack}>
            <Field label="Form / service name" required>
              <Input
                autoFocus
                value={name}
                placeholder="For example: Report a missed bin"
                onChange={(_event, data) => onNameChange(data.value)}
              />
            </Field>
            <Field label="Description" hint="Optional. Shown beneath the title.">
              <Textarea
                value={description}
                resize="vertical"
                onChange={(_event, data) => onDescriptionChange(data.value)}
              />
            </Field>
            <Caption1>
              CrownForms creates a new Service Designer definition with generated ids, a first section and a sample text
              question. It is saved as a local draft immediately.
            </Caption1>
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button appearance="primary" disabled={!name.trim()} onClick={onCreate}>
              Create form
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
