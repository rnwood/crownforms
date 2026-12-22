import type { AdminFormListItem } from "../../admin-types";
import { adminApi } from "../api";
import { useLoader } from "../hooks";
import { EmptyState, ErrorPanel, LoadingPanel, PageHeader, Panel } from "../components";
import { Icon } from "../icons";
import { Link, adminHref, publicFormHref } from "../router";
import { formatDateTime } from "../format";

export function AdminDesignerHome({ basePath }: { basePath: string }) {
  const { data, loading, error, reload } = useLoader(
    () => adminApi<{ forms: AdminFormListItem[] }>(basePath, "/forms"),
    [basePath],
  );

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Form designer"
        description="Open a published form in the visual form designer, or start a new blank form and publish it as a new version."
        actions={
          <>
            <button type="button" className="cf-btn cf-btn--secondary" onClick={reload} disabled={loading}>
              <Icon name="refresh" size={16} />
              Refresh
            </button>
            <Link className="cf-btn cf-btn--primary" href={adminHref(basePath, "/designer?new=1")}>
              <Icon name="plus" size={16} />
              New blank form
            </Link>
          </>
        }
      />
      {loading && !data ? <LoadingPanel label="Loading forms…" /> : null}
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}
      {data && data.forms.length === 0 ? (
        <Panel>
          <EmptyState
            title="No forms to design yet"
            action={
              <Link className="cf-btn cf-btn--primary" href={adminHref(basePath, "/designer?new=1")}>
                <Icon name="plus" size={16} />
                New blank form
              </Link>
            }
          >
            Create a blank form in the designer, or publish a JSON definition first.
          </EmptyState>
        </Panel>
      ) : null}
      {data && data.forms.length > 0 ? (
        <Panel
          title="Choose a form to design"
          description="Editing a published form creates a new immutable version when you publish; existing sessions stay pinned to their original version."
          className="cf-panel--flush"
        >
          <div className="cf-table-wrap">
            <table className="cf-table">
              <caption className="cf-visually-hidden">Published forms available in the designer</caption>
              <thead>
                <tr>
                  <th scope="col">Form</th>
                  <th scope="col">Current version</th>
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
                      <div className="cf-table-primary">{form.title}</div>
                      <div className="cf-table-subtle cf-mono">{form.id}</div>
                      {form.description ? <p className="cf-table-description">{form.description}</p> : null}
                    </td>
                    <td>
                      <code className="cf-code-chip">{form.currentVersion}</code>
                    </td>
                    <td className="cf-table-subtle">
                      {form.sections} sections · {form.fields} fields · {form.stages} stages
                    </td>
                    <td>{formatDateTime(form.publishedAt)}</td>
                    <td>
                      <div className="cf-row-actions">
                        <Link
                          className="cf-btn cf-btn--primary cf-btn--small"
                          href={adminHref(basePath, `/designer?form=${encodeURIComponent(form.id)}`)}
                        >
                          <Icon name="designer" size={14} />
                          Open in designer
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
