import type { ChangeEvent, RefObject } from "react";
import { FluentSelect, type FluentSelectOption } from "@crownforms/designer";

export function ImportFileInput({
  inputRef,
  onImportJson,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  onImportJson: (event: ChangeEvent<HTMLInputElement>) => void | Promise<void>;
}) {
  return (
    <input
      ref={inputRef}
      type="file"
      accept=".json,application/json"
      className="cf-flow-hidden-file"
      aria-label="Import form JSON file"
      onChange={(event) => void onImportJson(event)}
    />
  );
}

export function ImportErrorBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="cf-flow-error" role="alert" style={{ padding: "4px 16px" }}>
      {message}
    </div>
  );
}

export function SavedDrafts({
  draftOptions,
  onLoadDraft,
}: {
  draftOptions: FluentSelectOption[];
  onLoadDraft: (draftId: string) => void;
}) {
  return (
    <>
      <hr style={{ border: 0, borderTop: "1px solid #e0e0e0", margin: "18px 0" }} />
      <h3>Saved drafts ({draftOptions.length})</h3>
      {draftOptions.length > 0 ? (
        <div className="cf-flow-field">
          <FluentSelect
            ariaLabel="Load saved draft"
            value=""
            options={draftOptions}
            placeholder="Load a saved draft…"
            onChange={(value) => onLoadDraft(value)}
          />
        </div>
      ) : (
        <p className="cf-flow-note">No drafts saved yet. Use “Save draft” to keep edits in this browser.</p>
      )}
    </>
  );
}
