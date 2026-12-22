import { useRef, useState, type FormEvent } from "react";
import type { AdminPublishResponse } from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { ErrorPanel, Notice, PageHeader, Panel } from "../components";
import { Icon } from "../icons";
import { Link, adminHref, navigate } from "../router";

const EXAMPLE_FORM = {
  format: "crownforms/form",
  version: "1.0",
  id: "example-form",
  name: "example-form",
  title: "Example form",
  description: "A simple example form.",
  sections: [
    {
      id: "details",
      title: "Your details",
      fields: [{ key: "fullName", type: "text", label: "Full name", required: true }],
    },
  ],
  flow: {
    start: "details",
    stages: [
      { id: "details", title: "Your details", type: "form", sectionId: "details", next: "done" },
      { id: "done", title: "Done", type: "confirmation" },
    ],
  },
};

export function AdminPublishForm({ basePath }: { basePath: string }) {
  const [jsonText, setJsonText] = useState("");
  const [version, setVersion] = useState("");
  const [parseError, setParseError] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadExample = (): void => {
    setJsonText(JSON.stringify(EXAMPLE_FORM, null, 2));
    setParseError(null);
    setPublishError(null);
  };

  const handleFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    try {
      const text = await file.text();
      setJsonText(text);
      setParseError(null);
      setPublishError(null);
    } catch (error) {
      setParseError(getErrorMessage(error));
    }
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (publishing) return;
    setParseError(null);
    setPublishError(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch (error) {
      setParseError(`Invalid JSON: ${getErrorMessage(error)}`);
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      setParseError("The definition must be a JSON object.");
      return;
    }
    setPublishing(true);
    try {
      const response = await adminApi<AdminPublishResponse>(basePath, "/forms/publish", {
        method: "POST",
        json: { definition: parsed, ...(version.trim() ? { version: version.trim() } : {}) },
      });
      navigate(
        adminHref(
          basePath,
          `/forms/${encodeURIComponent(response.published.formId)}?version=${encodeURIComponent(response.published.version)}&published=${encodeURIComponent(response.published.version)}`,
        ),
      );
    } catch (error) {
      setPublishError(getErrorMessage(error));
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Publish a form version"
        description="Publish a crownforms/form JSON definition. Published versions are immutable and existing sessions stay pinned to their original version."
        back={
          <Link className="cf-link cf-back-link" href={adminHref(basePath, "/forms")}>
            <Icon name="arrow-left" size={15} />
            Back to forms
          </Link>
        }
      />
      <form className="cf-publish-layout" onSubmit={(event) => void handleSubmit(event)}>
        <Panel
          title="Form definition"
          description="Paste JSON, upload a .form.json file, or start from the example."
          actions={
            <div className="cf-row-actions">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                className="cf-visually-hidden"
                id="cf-publish-file"
                onChange={(event) => void handleFile(event.target.files?.[0])}
              />
              <button
                type="button"
                className="cf-btn cf-btn--secondary cf-btn--small"
                onClick={() => fileInputRef.current?.click()}
              >
                Choose file
              </button>
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--small" onClick={loadExample}>
                Load example
              </button>
            </div>
          }
        >
          {parseError ? (
            <Notice intent="error" onDismiss={() => setParseError(null)}>
              {parseError}
            </Notice>
          ) : null}
          {publishError ? (
            <Notice intent="error" onDismiss={() => setPublishError(null)}>
              {publishError}
            </Notice>
          ) : null}
          <label className="cf-form-field">
            <span className="cf-form-field__label">Definition JSON</span>
            <textarea
              className="cf-textarea cf-code-textarea"
              rows={24}
              spellCheck={false}
              value={jsonText}
              placeholder='{ "format": "crownforms/form", "version": "1.0", "id": "my-form", ... }'
              onChange={(event) => setJsonText(event.target.value)}
              aria-label="Form definition JSON"
            />
          </label>
        </Panel>
        <div className="cf-publish-side">
          <Panel title="Publish settings">
            <label className="cf-form-field">
              <span className="cf-form-field__label">Version label (optional)</span>
              <input
                className="cf-input"
                type="text"
                value={version}
                placeholder="e.g. 2026-12 or leave blank"
                onChange={(event) => setVersion(event.target.value)}
              />
              <span className="cf-form-field__hint">
                Leave blank to use the content hash prefix. Re-publishing identical content with the same label is idempotent.
              </span>
            </label>
            <div className="cf-publish-actions">
              <button type="submit" className="cf-btn cf-btn--primary" disabled={publishing || jsonText.trim() === ""}>
                {publishing ? "Publishing…" : "Publish version"}
              </button>
              <Link className="cf-btn cf-btn--secondary" href={adminHref(basePath, "/forms")}>
                Cancel
              </Link>
            </div>
          </Panel>
          <Panel title="What happens on publish?">
            <ul className="cf-help-list">
              <li>The definition is validated as a crownforms/form document.</li>
              <li>A SHA-256 content hash and version label are stored immutably.</li>
              <li>The new version becomes current for new sessions and the public forms list.</li>
              <li>Existing sessions remain pinned to the version they started on.</li>
            </ul>
          </Panel>
        </div>
      </form>
    </div>
  );
}
