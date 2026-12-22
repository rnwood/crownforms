import type { AdminFormListItem } from "../../admin-types";
import { adminApi } from "../api";
import { useLoader } from "../hooks";
import { EmptyState, ErrorPanel, LoadingPanel, PageHeader, Panel } from "../components";
import { Icon } from "../icons";
import { Link, adminHref, publicFormHref } from "../router";
import { formatDateTime } from "../format";

export function AdminForms({ basePath }: { basePath: string }) {
  const { data, loading, error, reload } = useLoader(
    () => adminApi<{ forms: AdminFormListItem[] }>(basePath, "/forms"),
    [basePath],
  );

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Forms & versions"
        description="Published form definitions and their immutable version history."
        actions={
          <>
            <button type="button" className="cf-btn cf-btn--secondary" onClick={reload} disabled={loading}>
              <Icon name="refresh" size={16} />
              Refresh
            </button>
            <Link className="cf-btn cf-btn--primary" href={adminHref(basePath, "/forms/publish")}>
              <Icon name="plus" size={16} />
              Publish form
            </Link>
          </>
        }
      />
      {loading && !data ? <LoadingPanel label="Loading forms…" /> : null}
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}
      {data && data.forms.length === 0 ? (
        <Panel>
          <EmptyState
            title="No forms published yet"
            action={
              <Link className="cf-btn cf-btn--primary" href={adminHref(basePath, "/forms/publish")}>
                <Icon name="plus" size={16} />
                Publish your first form
              </Link>
            }
          >
            Publish a common-format JSON definition to make it available to the public site and API.
          </EmptyState>
        </Panel>
      ) : null}
      {data && data.forms.length > 0 ? (
        <Panel className="cf-panel--flush">
          <div className="cf-table-wrap">
            <table className="cf-table">
              <caption className="cf-visually-hidden">Published forms</caption>
              <thead>
                <tr>
                  <th scope="col">Form</th>
                  <th scope="col">Current version</th>
                  <th scope="col">Versions</th>
                  <th scope="col">Structure</th>
                  <th scope="col">Published</th>
                  <th scope="col">
                    <span className="cf-visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.forms.map((form) => (
                  <tr key={form.id}>
                    <td>
                      <div className="cf-table-primary">
                        <Link className="cf-link cf-table-title" href={adminHref(basePath, `/forms/${encodeURIComponent(form.id)}`)}>
                          {form.title}
                        </Link>
                        <span className="cf-mono cf-table-subtle">{form.id}</span>
                      </div>
                      {form.description ? <p className="cf-table-description">{form.description}</p> : null}
                    </td>
                    <td>
                      <code className="cf-code-chip">{form.currentVersion}</code>
                      <div className="cf-table-subtle cf-mono" title={form.hash}>
                        {form.hash.slice(0, 12)}…
                      </div>
                    </td>
                    <td>{form.versionCount}</td>
                    <td>
                      <span className="cf-table-subtle">
                        {form.sections} sections · {form.fields} fields · {form.stages} stages
                      </span>
                    </td>
                    <td>{formatDateTime(form.publishedAt)}</td>
                    <td>
                      <div className="cf-row-actions">
                        <Link
                          className="cf-btn cf-btn--secondary cf-btn--small"
                          href={adminHref(basePath, `/forms/${encodeURIComponent(form.id)}`)}
                        >
                          Manage
                        </Link>
                        <Link
                          className="cf-btn cf-btn--ghost cf-btn--small"
                          href={adminHref(basePath, `/designer?form=${encodeURIComponent(form.id)}`)}
                        >
                          Design
                        </Link>
                        <a
                          className="cf-btn cf-btn--ghost cf-btn--small"
                          href={publicFormHref(basePath, form.id)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Preview
                          <Icon name="external" size={13} />
                        </a>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : null}
    </div>
  );
}
