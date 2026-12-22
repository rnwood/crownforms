import { useState } from "react";
import type { AdminFormDetailResponse } from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { CopyButton, ErrorPanel, JsonBlock, KeyValue, LoadingPanel, Notice, PageHeader, Panel, StatusBadge } from "../components";
import { Icon } from "../icons";
import { Link, adminHref, navigate, publicFormHref } from "../router";
import { downloadJson, formatDateTime, prettyJson } from "../format";

export function AdminFormDetail({
  basePath,
  formId,
  searchParams,
}: {
  basePath: string;
  formId: string;
  searchParams: URLSearchParams;
}) {
  const [selectedVersion, setSelectedVersion] = useState<string | null>(() => searchParams.get("version"));
  const [notice, setNotice] = useState<string | null>(() => {
    const published = searchParams.get("published");
    return published ? `Version ${published} was published successfully.` : null;
  });
  const [actionError, setActionError] = useState<string | null>(null);
  const [activating, setActivating] = useState<string | null>(null);

  const { data, loading, error, reload, setData } = useLoader(
    () =>
      adminApi<AdminFormDetailResponse>(
        basePath,
        `/forms/${encodeURIComponent(formId)}${selectedVersion ? `?version=${encodeURIComponent(selectedVersion)}` : ""}`,
      ),
    [basePath, formId, selectedVersion],
  );

  const viewVersion = (version: string | null): void => {
    setActionError(null);
    setSelectedVersion(version);
    navigate(
      adminHref(
        basePath,
        `/forms/${encodeURIComponent(formId)}${version ? `?version=${encodeURIComponent(version)}` : ""}`,
      ),
      { replace: true },
    );
  };

  const activateVersion = async (version: string): Promise<void> => {
    if (activating) return;
    setActivating(version);
    setActionError(null);
    try {
      await adminApi<{ form: AdminFormDetailResponse["form"] }>(
        basePath,
        `/forms/${encodeURIComponent(formId)}/versions/${encodeURIComponent(version)}/activate`,
        { method: "POST" },
      );
      if (data) {
        setData({
          ...data,
          form: { ...data.form, currentVersion: version },
          versions: data.versions.map((item) => ({ ...item, isCurrent: item.version === version })),
        });
      }
      setNotice(`Version ${version} is now the current version for new sessions.`);
      reload();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    } finally {
      setActivating(null);
    }
  };

  const backLink = (
    <Link className="cf-link cf-back-link" href={adminHref(basePath, "/forms")}>
      <Icon name="arrow-left" size={15} />
      Back to forms
    </Link>
  );

  if (loading && !data) {
    return (
      <div className="cf-admin-page">
        <PageHeader title="Form details" back={backLink} />
        <LoadingPanel label="Loading form details…" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="cf-admin-page">
        <PageHeader title="Form details" back={backLink} />
        <ErrorPanel message={error} onRetry={reload} />
      </div>
    );
  }

  if (!data) return null;
  const { form, versions, definition } = data;

  return (
    <div className="cf-admin-page">
      <PageHeader
        title={form.title}
        description={form.description ?? "Published form definition and version history."}
        back={backLink}
        actions={
          <>
            <button type="button" className="cf-btn cf-btn--secondary" onClick={reload} disabled={loading}>
              <Icon name="refresh" size={16} />
              Refresh
            </button>
            <a
              className="cf-btn cf-btn--secondary"
              href={publicFormHref(basePath, form.id)}
              target="_blank"
              rel="noreferrer"
            >
              Open public form
              <Icon name="external" size={14} />
            </a>
            <Link
              className="cf-btn cf-btn--secondary"
              href={adminHref(
                basePath,
                `/designer?form=${encodeURIComponent(form.id)}${selectedVersion && selectedVersion !== form.currentVersion ? `&version=${encodeURIComponent(selectedVersion)}` : ""}`,
              )}
            >
              <Icon name="designer" size={15} />
              Open in designer
            </Link>
            <Link className="cf-btn cf-btn--primary" href={adminHref(basePath, "/forms/publish")}>
              <Icon name="plus" size={16} />
              Publish new version
            </Link>
          </>
        }
      />

      {notice ? (
        <Notice intent="success" onDismiss={() => setNotice(null)}>
          {notice}
        </Notice>
      ) : null}
      {actionError ? (
        <Notice intent="error" onDismiss={() => setActionError(null)}>
          {actionError}
        </Notice>
      ) : null}
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}

      <Panel title="Form summary">
        <dl className="cf-kv-grid">
          <KeyValue label="Form ID" mono>
            {form.id}
          </KeyValue>
          <KeyValue label="Current version">
            <span className="cf-inline-badges">
              <code className="cf-code-chip">{form.currentVersion}</code>
              {selectedVersion && selectedVersion !== form.currentVersion ? (
                <StatusBadge status="info" label={`Viewing ${selectedVersion}`} tone="info" />
              ) : (
                <StatusBadge status="delivered" label="Current" tone="success" />
              )}
            </span>
          </KeyValue>
          <KeyValue label="Content hash" mono>
            <span title={form.hash}>{form.hash}</span>
          </KeyValue>
          <KeyValue label="Published">{formatDateTime(form.publishedAt)}</KeyValue>
          <KeyValue label="Versions">{form.versionCount}</KeyValue>
          <KeyValue label="Structure">
            {form.sections} sections · {form.fields} fields · {form.stages} stages
          </KeyValue>
        </dl>
      </Panel>

      <Panel title="Versions" description="Published versions are immutable. Session records stay pinned to their original version.">
        <div className="cf-table-wrap">
          <table className="cf-table">
            <caption className="cf-visually-hidden">Version history for {form.title}</caption>
            <thead>
              <tr>
                <th scope="col">Version</th>
                <th scope="col">Status</th>
                <th scope="col">Published</th>
                <th scope="col">Hash</th>
                <th scope="col">Structure</th>
                <th scope="col">
                  <span className="cf-visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {versions.map((version) => {
                const isSelected = version.version === data.selectedVersion;
                return (
                  <tr key={version.version} className={isSelected ? "cf-row--selected" : undefined}>
                    <td>
                      <code className="cf-code-chip">{version.version}</code>
                    </td>
                    <td>
                      {version.isCurrent ? (
                        <StatusBadge status="delivered" label="Current" tone="success" />
                      ) : (
                        <StatusBadge status="draft" label="Superseded" tone="neutral" />
                      )}
                    </td>
                    <td>{formatDateTime(version.publishedAt)}</td>
                    <td className="cf-mono" title={version.hash}>
                      {version.hash.slice(0, 12)}…
                    </td>
                    <td className="cf-table-subtle">
                      {version.sections} sections · {version.fields} fields · {version.stages} stages · {version.actions}{" "}
                      actions
                    </td>
                    <td>
                      <div className="cf-row-actions">
                        <button
                          type="button"
                          className="cf-btn cf-btn--secondary cf-btn--small"
                          onClick={() => viewVersion(version.isCurrent ? null : version.version)}
                          disabled={isSelected}
                        >
                          {isSelected ? "Viewing" : "View"}
                        </button>
                        {!version.isCurrent ? (
                          <button
                            type="button"
                            className="cf-btn cf-btn--ghost cf-btn--small"
                            onClick={() => void activateVersion(version.version)}
                            disabled={activating !== null}
                          >
                            {activating === version.version ? "Activating…" : "Make current"}
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel
        title={`Definition JSON — version ${data.selectedVersion}`}
        description={
          selectedVersion && selectedVersion !== form.currentVersion
            ? `Viewing a superseded version. The current version is ${form.currentVersion}.`
            : "The current published definition as stored on the server."
        }
        actions={
          <>
            {selectedVersion && selectedVersion !== form.currentVersion ? (
              <button type="button" className="cf-btn cf-btn--ghost cf-btn--small" onClick={() => viewVersion(null)}>
                View current
              </button>
            ) : null}
            <CopyButton value={prettyJson(definition)} />
            <button
              type="button"
              className="cf-btn cf-btn--secondary cf-btn--small"
              onClick={() => downloadJson(`${form.id}-${data.selectedVersion}.form.json`, definition)}
            >
              <Icon name="download" size={15} />
              Download
            </button>
          </>
        }
      >
        <JsonBlock value={definition} label={`Definition JSON for version ${data.selectedVersion}`} />
      </Panel>
    </div>
  );
}
