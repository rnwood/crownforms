import { useState, type FormEvent } from "react";
import {
  Badge,
  Button,
  Field,
  Select,
  Text,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { AddRegular, DeleteRegular } from "@fluentui/react-icons";
import type { AccessMeta, PermissionGrant, PermissionScopeType, PermissionSubjectType } from "../../auth-types";
import { adminApi, getErrorMessage } from "../api";
import { Notice } from "../components";
import { DataTable, type DataTableColumn } from "./DataTable";
import { RowActionsMenu } from "./GridActions";

const useStyles = makeStyles({
  manager: {
    display: "flex",
    flexDirection: "column",
    rowGap: "12px",
  },
  form: {
    display: "flex",
    flexDirection: "column",
    rowGap: "10px",
    paddingTop: "12px",
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  fields: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
    gap: "10px",
    alignItems: "end",
    "& > *": {
      minWidth: 0,
    },
  },
  addButton: {
    alignSelf: "flex-start",
  },
  subject: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    flexWrap: "wrap",
    fontWeight: tokens.fontWeightMedium,
  },
  hint: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    margin: 0,
  },
});

export function AccessGrants({
  basePath,
  scopeType,
  scopeId,
  grants,
  meta,
  onChanged,
}: {
  basePath: string;
  scopeType: PermissionScopeType;
  scopeId: string;
  grants: PermissionGrant[];
  meta: AccessMeta;
  onChanged: () => void;
}) {
  const styles = useStyles();
  const [subjectType, setSubjectType] = useState<PermissionSubjectType>("user");
  const [chosenSubjectId, setChosenSubjectId] = useState("");
  const [permission, setPermission] = useState("forms.read");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const subjectOptions =
    subjectType === "user"
      ? meta.users.map((user) => ({
          id: user.id,
          label: user.email ? `${user.displayName} (${user.email})` : user.displayName,
        }))
      : meta.teams
          .filter((team) => team.builtIn !== "global-admin")
          .map((team) => ({
            id: team.id,
            label:
              team.builtIn === "authenticated"
                ? "All Authenticated Users — every signed-in user"
                : team.builtIn === "anonymous"
                  ? "Anonymous Users — visitors who are not signed in"
                  : team.name,
          }));
  const subjectId = subjectOptions.some((option) => option.id === chosenSubjectId)
    ? chosenSubjectId
    : (subjectOptions[0]?.id ?? "");
  const grantablePermissions = meta.permissions.filter((item) => item.scopes.includes(scopeType));
  const activePermission = grantablePermissions.some((item) => item.id === permission)
    ? permission
    : (grantablePermissions[0]?.id ?? "");

  const addGrant = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!subjectId || !activePermission || busy) return;
    setBusy(true);
    setError(null);
    try {
      await adminApi(basePath, "/permissions", {
        method: "POST",
        json: { scopeType, scopeId, subjectType, subjectId, permission: activePermission },
      });
      onChanged();
    } catch (reason: unknown) {
      setError(getErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const removeGrant = async (grantId: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await adminApi(basePath, `/permissions/${encodeURIComponent(grantId)}`, { method: "DELETE" });
      onChanged();
    } catch (reason: unknown) {
      setError(getErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const columns: DataTableColumn<PermissionGrant>[] = [
    {
      id: "subject",
      header: "Grantee",
      render: (grant) => (
        <span className={styles.subject}>
          <Badge appearance="tint" color="informative" size="small">
            {grant.subjectType}
          </Badge>
          {grant.subjectLabel ?? grant.subjectId}
        </span>
      ),
    },
    {
      id: "permission",
      header: "Permission",
      render: (grant) => <code>{grant.permission}</code>,
    },
    {
      id: "actions",
      header: <span className="cf-visually-hidden">Actions</span>,
      render: (grant) => (
        <RowActionsMenu
          label={`${grant.permission} for ${grant.subjectLabel ?? grant.subjectId}`}
          actions={[
            {
              id: "remove",
              label: "Remove grant",
              icon: <DeleteRegular />,
              onSelect: () => void removeGrant(grant.id),
              disabled: busy,
              danger: true,
            },
          ]}
        />
      ),
    },
  ];

  return (
    <div className={styles.manager}>
      {error ? (
        <Notice intent="error" onDismiss={() => setError(null)}>
          {error}
        </Notice>
      ) : null}
      {grants.length === 0 ? (
        <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
          No scoped permissions are granted at this level yet.
        </Text>
      ) : (
        <DataTable ariaLabel="Scoped permission grants" rows={grants} getRowKey={(grant) => grant.id} columns={columns} />
      )}
      <form className={styles.form} onSubmit={(event) => void addGrant(event)}>
        <div className={styles.fields}>
          <Field label="Grant to">
            <Select
              value={subjectType}
              onChange={(event) => {
                setSubjectType(event.currentTarget.value as PermissionSubjectType);
                setChosenSubjectId("");
              }}
            >
              <option value="user">Individual user</option>
              <option value="team">Team or built-in principal</option>
            </Select>
          </Field>
          <Field label="User or principal">
            <Select
              value={subjectId}
              onChange={(event) => setChosenSubjectId(event.currentTarget.value)}
              disabled={subjectOptions.length === 0}
            >
              {subjectOptions.length === 0 ? <option value="">None available</option> : null}
              {subjectOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Permission">
            <Select value={activePermission} onChange={(event) => setPermission(event.currentTarget.value)}>
              {grantablePermissions.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label} ({item.id})
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Button
          type="submit"
          appearance="secondary"
          icon={<AddRegular />}
          disabled={busy || !subjectId || !activePermission}
          className={styles.addButton}
        >
          Add grant
        </Button>
      </form>
    </div>
  );
}
