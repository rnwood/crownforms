import { useEffect, useState, type FormEvent } from "react";
import {
  Badge,
  Button,
  Field,
  Select,
  Subtitle2,
  Text,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { CheckmarkRegular } from "@fluentui/react-icons";
import type { AccessMeta, AdminFormAccessSettings, PermissionGrant } from "../../auth-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { ErrorPanel, LoadingPanel, Notice } from "../components";
import { Link, adminHref } from "../router";
import { AccessGrants } from "./AccessGrants";

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    rowGap: "16px",
  },
  form: {
    display: "flex",
    flexDirection: "column",
    rowGap: "12px",
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
    gap: "16px",
    alignItems: "start",
  },
  checkboxBlock: {
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
    paddingTop: "8px",
  },
  hint: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase300,
    marginLeft: "32px",
  },
  grants: {
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    paddingTop: "16px",
    display: "flex",
    flexDirection: "column",
    rowGap: "6px",
  },
  muted: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    margin: 0,
  },
  inheritedGroup: {
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
  },
  inheritedHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: "4px 12px",
  },
  inheritedLink: {
    color: tokens.colorBrandForegroundLink,
    fontSize: tokens.fontSizeBase200,
    fontWeight: tokens.fontWeightSemibold,
    textDecoration: "none",
    ":hover": { textDecoration: "underline" },
  },
  inheritedList: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    rowGap: "4px",
  },
  inheritedItem: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "6px",
    fontSize: tokens.fontSizeBase300,
  },
  inheritedGrantee: {
    fontWeight: tokens.fontWeightMedium,
  },
});

export function FormAccessPanel({
  basePath,
  formId,
  settings,
  grants,
  onChanged,
}: {
  basePath: string;
  formId: string;
  settings: AdminFormAccessSettings;
  grants: PermissionGrant[];
  onChanged: () => void;
}) {
  const styles = useStyles();
  const meta = useLoader(() => adminApi<AccessMeta>(basePath, "/access/meta"), [basePath]);
  const inheritedLoader = useLoader(
    () =>
      Promise.all([
        adminApi<{ grants: PermissionGrant[] }>(basePath, "/permissions?scopeType=global&scopeId=global"),
        settings.containerId
          ? adminApi<{ grants: PermissionGrant[] }>(
              basePath,
              `/permissions?scopeType=container&scopeId=${encodeURIComponent(settings.containerId)}`,
            )
          : Promise.resolve({ grants: [] as PermissionGrant[] }),
      ]).then(([global, container]) => ({ global: global.grants, container: container.grants })),
    [basePath, settings.containerId],
  );
  const [containerId, setContainerId] = useState(settings.containerId ?? "");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setContainerId(settings.containerId ?? "");
  }, [settings.containerId]);

  const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await adminApi(basePath, `/forms/${encodeURIComponent(formId)}/access`, {
        method: "PATCH",
        json: { containerId: containerId || null },
      });
      setNotice("Access settings saved.");
      onChanged();
    } catch (reason: unknown) {
      setError(getErrorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  if (meta.loading && !meta.data) return <LoadingPanel label="Loading access settings…" />;
  if (meta.error) return <ErrorPanel message={meta.error} onRetry={meta.reload} />;
  if (!meta.data) return null;

  const formScopedPermissions = new Set(
    meta.data.permissions
      .filter((permission) => permission.scopes.includes("form"))
      .map((permission) => permission.id),
  );
  const inheritedGlobal = (inheritedLoader.data?.global ?? []).filter((grant) =>
    formScopedPermissions.has(grant.permission),
  );
  const inheritedContainer = (inheritedLoader.data?.container ?? []).filter((grant) =>
    formScopedPermissions.has(grant.permission),
  );
  const containerName = settings.containerId
    ? (meta.data.containers.find((container) => container.id === settings.containerId)?.name ?? settings.containerId)
    : null;
  const renderInheritedGrant = (grant: PermissionGrant) => (
    <li key={grant.id} className={styles.inheritedItem}>
      <Badge appearance="tint" color="informative" size="small">
        {grant.subjectType}
      </Badge>
      <span className={styles.inheritedGrantee}>{grant.subjectLabel ?? grant.subjectId}</span>
      <code>{grant.permission}</code>
    </li>
  );

  return (
    <div className={styles.root}>
      {error ? (
        <Notice intent="error" onDismiss={() => setError(null)}>
          {error}
        </Notice>
      ) : null}
      {notice ? (
        <Notice intent="success" onDismiss={() => setNotice(null)}>
          {notice}
        </Notice>
      ) : null}
      <form className={styles.form} onSubmit={(event) => void save(event)}>
        <div className={styles.grid}>
          <Field label="Container">
            <Select
              aria-label="Container"
              value={containerId}
              onChange={(event) => setContainerId(event.currentTarget.value)}
            >
              <option value="">No container</option>
              {meta.data.containers.map((container) => (
                <option key={container.id} value={container.id}>
                  {container.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div>
          <Button type="submit" appearance="primary" icon={<CheckmarkRegular />} disabled={saving}>
            {saving ? "Saving…" : "Save access settings"}
          </Button>
        </div>
      </form>

      <div className={styles.grants}>
        <Subtitle2>Inherited permissions</Subtitle2>
        {inheritedLoader.loading && !inheritedLoader.data ? <LoadingPanel label="Loading inherited permissions…" /> : null}
        {inheritedLoader.error ? <ErrorPanel message={inheritedLoader.error} onRetry={inheritedLoader.reload} /> : null}
        {inheritedLoader.data ? (
          inheritedGlobal.length === 0 && inheritedContainer.length === 0 ? (
            <p className={styles.muted}>No inherited permissions apply to this form.</p>
          ) : (
            <>
              {inheritedGlobal.length > 0 ? (
                <div className={styles.inheritedGroup}>
                  <div className={styles.inheritedHeader}>
                    <Text weight="semibold">Top level</Text>
                    <Link className={styles.inheritedLink} href={adminHref(basePath, "/access")}>
                      Edit top-level permissions
                    </Link>
                  </div>
                  <ul className={styles.inheritedList} aria-label="Top-level inherited permissions">
                    {inheritedGlobal.map(renderInheritedGrant)}
                  </ul>
                </div>
              ) : null}
              {inheritedContainer.length > 0 && settings.containerId ? (
                <div className={styles.inheritedGroup}>
                  <div className={styles.inheritedHeader}>
                    <Text weight="semibold">Container{containerName ? `: ${containerName}` : ""}</Text>
                    <Link
                      className={styles.inheritedLink}
                      href={adminHref(
                        basePath,
                        `/forms?containerPermissions=${encodeURIComponent(settings.containerId)}`,
                      )}
                    >
                      Edit container permissions
                    </Link>
                  </div>
                  <ul className={styles.inheritedList} aria-label="Container inherited permissions">
                    {inheritedContainer.map(renderInheritedGrant)}
                  </ul>
                </div>
              ) : null}
            </>
          )
        ) : null}
      </div>

      <div className={styles.grants}>
        <Subtitle2>Per-form permissions</Subtitle2>
        <p className={styles.muted}>
          Grants here apply only to this form. They are additive with top-level grants (on the Permissions page) and grants
          on this form&apos;s container.
        </p>
        <AccessGrants
          basePath={basePath}
          scopeType="form"
          scopeId={formId}
          grants={grants}
          meta={meta.data}
          onChanged={onChanged}
        />
      </div>
    </div>
  );
}
