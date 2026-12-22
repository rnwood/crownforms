import { useEffect, useState } from "react";
import { Button, makeStyles, tokens } from "@fluentui/react-components";
import { CheckmarkRegular, EditRegular } from "@fluentui/react-icons";
import type { AdminFormDetailResponse, AdminFormVersionSummary } from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { ErrorPanel, LoadingPanel, Notice, StatusBadge } from "../components";
import { adminHref, navigate } from "../router";
import { formatDateTime } from "../format";
import { AdminModal } from "./AdminModal";
import { DataTable, type DataTableColumn } from "./DataTable";
import { RowActionsMenu } from "./GridActions";

const useStyles = makeStyles({
  stack: { display: "flex", flexDirection: "column", rowGap: "12px" },
  actions: { display: "flex", flexWrap: "wrap", gap: "6px" },
  subtle: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
});

export function FormVersionsDialog({
  basePath,
  form,
  onClose,
  onChanged,
}: {
  basePath: string;
  form: { id: string; title: string };
  onClose: () => void;
  onChanged?: () => void;
}) {
  const styles = useStyles();
  const { data, loading, error, reload, setData } = useLoader(
    () => adminApi<AdminFormDetailResponse>(basePath, `/forms/${encodeURIComponent(form.id)}`),
    [basePath, form.id],
  );
  const [activating, setActivating] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setNotice(null);
    setActionError(null);
  }, [form.id]);

  const makeCurrent = async (version: string): Promise<void> => {
    if (activating) return;
    setActivating(version);
    setActionError(null);
    setNotice(null);
    try {
      await adminApi(basePath, `/forms/${encodeURIComponent(form.id)}/versions/${encodeURIComponent(version)}/activate`, {
        method: "POST",
      });
      if (data) {
        setData({
          ...data,
          form: { ...data.form, currentVersion: version },
          versions: data.versions.map((item) => ({ ...item, isCurrent: item.version === version })),
        });
      }
      setNotice(`Version ${version} is now the current version for new sessions.`);
      onChanged?.();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    } finally {
      setActivating(null);
    }
  };

  const openVersion = (version: string): void => {
    onClose();
    navigate(
      adminHref(
        basePath,
        `/designer?form=${encodeURIComponent(form.id)}&version=${encodeURIComponent(version)}`,
      ),
    );
  };

  const columns: DataTableColumn<AdminFormVersionSummary>[] = [
    { id: "version", header: "Version", render: (version) => <code>{version.version}</code> },
    {
      id: "status",
      header: "Status",
      render: (version) =>
        version.isCurrent ? (
          <StatusBadge status="delivered" label="Current" tone="success" />
        ) : (
          <StatusBadge status="draft" label="Older version" tone="neutral" />
        ),
    },
    { id: "published", header: "Published", render: (version) => formatDateTime(version.publishedAt) },
    {
      id: "structure",
      header: "Structure",
      render: (version) => (
        <span className={styles.subtle}>
          {version.sections} sections · {version.fields} fields · {version.stages} stages
        </span>
      ),
    },
    {
      id: "actions",
      header: <span className="cf-visually-hidden">Actions</span>,
      render: (version) => (
        <RowActionsMenu
          label={`version ${version.version}`}
          actions={[
            {
              id: "open",
              label: "Open in designer",
              icon: <EditRegular />,
              onSelect: () => openVersion(version.version),
            },
            {
              id: "current",
              label: activating === version.version ? "Activating…" : "Make current",
              icon: <CheckmarkRegular />,
              onSelect: () => void makeCurrent(version.version),
              disabled: activating !== null,
              hidden: version.isCurrent,
            },
          ]}
        />
      ),
    },
  ];

  return (
    <AdminModal
      open
      title={`Versions — ${form.title}`}
      subtitle="Open an older version in the designer to base a new version on it, or make it current for new sessions. Existing sessions stay pinned to their original version."
      onClose={onClose}
      footer={
        <Button appearance="secondary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className={styles.stack}>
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
        {loading && !data ? <LoadingPanel label="Loading versions…" /> : null}
        {error ? <ErrorPanel message={error} onRetry={reload} /> : null}
        {data ? (
          <>
            <DataTable
              ariaLabel={`Version history for ${form.title}`}
              rows={data.versions}
              getRowKey={(version) => version.version}
              columns={columns}
              onRowActivate={(version) => openVersion(version.version)}
            />
            <div className={styles.actions}>
              <Button
                as="a"
                href={adminHref(basePath, `/forms/${encodeURIComponent(form.id)}`)}
                appearance="subtle"
                size="small"
                onClick={onClose}
              >
                Open form access &amp; detail page
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </AdminModal>
  );
}
