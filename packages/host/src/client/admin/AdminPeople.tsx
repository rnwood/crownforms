import { useState, type FormEvent } from "react";
import {
  Badge,
  Button,
  Checkbox,
  Field,
  Input,
  Tab,
  TabList,
  Text,
  Textarea,
  Toolbar,
  ToolbarButton,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  AddRegular,
  ArrowClockwiseRegular,
  DeleteRegular,
  EditRegular,
  PeopleRegular,
  PeopleTeamRegular,
} from "@fluentui/react-icons";
import type { AccessMeta, AdminTeam, AdminUserDetail } from "../../auth-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { EmptyState, ErrorPanel, LoadingPanel, Notice, PageHeader, Panel } from "../components";
import { formatDateTime } from "../format";
import { AdminModal } from "./AdminModal";
import { DataTable, type DataTableColumn } from "./DataTable";
import { RowActionsMenu } from "./GridActions";

interface PeopleData {
  users: AdminUserDetail[];
  teams: AdminTeam[];
  meta: AccessMeta;
}

interface TeamFormState {
  name: string;
  description: string;
  memberIds: string[];
  implicitEnabled: boolean;
  implicitProviderIds: string[];
  implicitRoleClaim: string;
}

const BUILT_IN_NAMES: Record<string, string> = {
  "global-admin": "Global Admin",
  authenticated: "All Authenticated Users",
  anonymous: "Anonymous Users",
};

const useStyles = makeStyles({
  stack: {
    display: "flex",
    flexDirection: "column",
    rowGap: "14px",
  },
  checkGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
    gap: "8px 14px",
  },
  badges: {
    display: "flex",
    flexWrap: "wrap",
    gap: "4px",
  },
  subtle: {
    color: tokens.colorNeutralForeground3,
    fontSize: tokens.fontSizeBase200,
    margin: "2px 0 0",
  },
  mono: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground3,
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: "4px",
  },
  section: {
    display: "flex",
    flexDirection: "column",
    rowGap: "8px",
    paddingTop: "12px",
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
  },
});

function teamDescriptionForRule(team: AdminTeam, providers: AccessMeta["providers"] | undefined): string {
  if (team.builtIn === "global-admin") return "Implicitly has every permission at every scope.";
  if (team.builtIn === "authenticated") return "Implicitly contains every signed-in user. Starts with no permissions.";
  if (team.builtIn === "anonymous") return "Represents visitors who are not signed in. Use for public grants.";
  if (!team.implicitEnabled) return "Explicit membership only.";
  const providerNames =
    team.implicitProviderIds.length === 0
      ? "any identity provider"
      : team.implicitProviderIds
          .map((id) => providers?.find((provider) => provider.id === id)?.label ?? id)
          .join(", ");
  return `Implicit membership: users from ${providerNames}${
    team.implicitRoleClaim ? ` with role claim "${team.implicitRoleClaim}"` : ""
  }.`;
}

export function AdminPeople({ basePath }: { basePath: string }) {
  const styles = useStyles();
  const { data, loading, error, reload } = useLoader<PeopleData>(
    () =>
      Promise.all([
        adminApi<{ users: AdminUserDetail[] }>(basePath, "/users"),
        adminApi<{ teams: AdminTeam[] }>(basePath, "/teams"),
        adminApi<AccessMeta>(basePath, "/access/meta"),
      ]).then(([users, teams, meta]) => ({ users: users.users, teams: teams.teams, meta })),
    [basePath],
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [editingUser, setEditingUser] = useState<AdminUserDetail | null>(null);
  const [userForm, setUserForm] = useState({ displayName: "", email: "", globalAdmin: false, disabled: false });
  const [editingTeam, setEditingTeam] = useState<AdminTeam | "new" | null>(null);
  const [teamForm, setTeamForm] = useState<TeamFormState>({
    name: "",
    description: "",
    memberIds: [],
    implicitEnabled: false,
    implicitProviderIds: [],
    implicitRoleClaim: "",
  });
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<"users" | "teams">("users");
  const [formError, setFormError] = useState<string | null>(null);

  const teamName = (id: string): string => data?.teams.find((team) => team.id === id)?.name ?? id;
  const teamById = (id: string): AdminTeam | undefined => data?.teams.find((team) => team.id === id);

  const openUser = (user: AdminUserDetail): void => {
    setUserForm({
      displayName: user.displayName,
      email: user.email ?? "",
      globalAdmin: user.globalAdmin,
      disabled: user.disabled,
    });
    setFormError(null);
    setEditingUser(user);
  };

  const saveUser = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!editingUser || saving) return;
    setSaving(true);
    setFormError(null);
    try {
      await adminApi(basePath, `/users/${encodeURIComponent(editingUser.id)}`, {
        method: "PATCH",
        json: {
          displayName: userForm.displayName,
          email: userForm.email.trim() ? userForm.email.trim() : null,
          globalAdmin: userForm.globalAdmin,
          disabled: userForm.disabled,
        },
      });
      setEditingUser(null);
      reload();
    } catch (reason: unknown) {
      setFormError(getErrorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  const openTeam = (team: AdminTeam | "new"): void => {
    if (team === "new") {
      setTeamForm({
        name: "",
        description: "",
        memberIds: [],
        implicitEnabled: false,
        implicitProviderIds: [],
        implicitRoleClaim: "",
      });
    } else {
      setTeamForm({
        name: team.name,
        description: team.description,
        memberIds: [...team.memberIds],
        implicitEnabled: team.implicitEnabled,
        implicitProviderIds: [...team.implicitProviderIds],
        implicitRoleClaim: team.implicitRoleClaim ?? "",
      });
    }
    setFormError(null);
    setEditingTeam(team);
  };

  const saveTeam = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!editingTeam || saving) return;
    const isNew = editingTeam === "new";
    const builtIn = isNew ? null : editingTeam.builtIn;
    setSaving(true);
    setFormError(null);
    try {
      const implicit =
        builtIn === null
          ? {
              implicitEnabled: teamForm.implicitEnabled,
              implicitProviderIds: teamForm.implicitProviderIds,
              implicitRoleClaim: teamForm.implicitRoleClaim.trim() ? teamForm.implicitRoleClaim.trim() : null,
            }
          : {};
      await adminApi(
        basePath,
        isNew ? "/teams" : `/teams/${encodeURIComponent(editingTeam.id)}`,
        {
          method: isNew ? "POST" : "PATCH",
          json: {
            name: teamForm.name,
            description: teamForm.description,
            memberIds: teamForm.memberIds,
            ...implicit,
          },
        },
      );
      setEditingTeam(null);
      reload();
    } catch (reason: unknown) {
      setFormError(getErrorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  const deleteTeam = async (team: AdminTeam): Promise<void> => {
    if (!window.confirm(`Delete the team "${team.name}"? Grants to this team will also be removed.`)) return;
    setActionError(null);
    try {
      await adminApi(basePath, `/teams/${encodeURIComponent(team.id)}`, { method: "DELETE" });
      reload();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    }
  };

  const userColumns: DataTableColumn<AdminUserDetail>[] = [
    {
      id: "user",
      header: "User",
      render: (user) => (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text weight="semibold">{user.displayName}</Text>
            {user.globalAdmin ? (
              <Badge appearance="tint" color="danger" size="small">
                Global Admin
              </Badge>
            ) : null}
            {user.disabled ? (
              <Badge appearance="tint" color="danger" size="small">
                disabled
              </Badge>
            ) : null}
          </div>
          {user.email ? <div className={styles.subtle}>{user.email}</div> : null}
          <div className={styles.mono}>{user.id}</div>
        </>
      ),
    },
    { id: "provider", header: "Provider", render: (user) => <code>{user.providerId}</code> },
    {
      id: "providerRoles",
      header: "IdP role claims",
      render: (user) =>
        user.providerRoles.length === 0 ? (
          <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
            None
          </Text>
        ) : (
          <div className={styles.badges}>
            {user.providerRoles.map((role, index) => (
              <Badge key={`${role}-${index}`} appearance="tint" color="subtle" size="small">
                {role}
              </Badge>
            ))}
          </div>
        ),
    },
    {
      id: "teams",
      header: "Effective teams",
      render: (user) => {
        const teams = user.teams.filter((id) => id !== "authenticated");
        return (
          <div className={styles.badges}>
            {teams.length === 0 ? (
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                No additional teams
              </Text>
            ) : (
              teams.map((id) => {
                const team = teamById(id);
                return (
                  <Badge
                    key={id}
                    appearance="tint"
                    color={team?.builtIn === "global-admin" ? "danger" : team?.builtIn ? "subtle" : "informative"}
                    size="small"
                  >
                    {teamName(id)}
                  </Badge>
                );
              })
            )}
          </div>
        );
      },
    },
    {
      id: "lastLogin",
      header: "Last sign-in",
      render: (user) => (user.lastLoginAt ? formatDateTime(user.lastLoginAt) : "Never"),
    },
    {
      id: "actions",
      header: <span className="cf-visually-hidden">Actions</span>,
      render: (user) => (
        <RowActionsMenu
          label={user.displayName}
          actions={[{ id: "edit", label: "Edit user", icon: <EditRegular />, onSelect: () => openUser(user) }]}
        />
      ),
    },
  ];

  const teamColumns: DataTableColumn<AdminTeam>[] = [
    {
      id: "team",
      header: "Team",
      render: (team) => (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text weight="semibold">{team.name}</Text>
            {team.builtIn ? (
              <Badge appearance="tint" color={team.builtIn === "global-admin" ? "danger" : "subtle"} size="small">
                built-in
              </Badge>
            ) : null}
          </div>
          {team.description ? <p className={styles.subtle}>{team.description}</p> : null}
          <p className={styles.subtle}>{teamDescriptionForRule(team, data?.meta.providers)}</p>
          <div className={styles.mono}>{team.id}</div>
        </>
      ),
    },
    {
      id: "members",
      header: "Members",
      render: (team) => {
        if (team.builtIn === "authenticated") {
          return (
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
              Every signed-in user (automatic)
            </Text>
          );
        }
        if (team.builtIn === "anonymous") {
          return (
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
              All visitors who are not signed in (automatic)
            </Text>
          );
        }
        return (
          <div className={styles.badges}>
            {team.members.length === 0 ? (
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                No explicit members
              </Text>
            ) : (
              team.members.map((member) => (
                <Badge key={member.id} appearance="tint" color="subtle" size="small">
                  {member.displayName}
                </Badge>
              ))
            )}
          </div>
        );
      },
    },
    {
      id: "actions",
      header: <span className="cf-visually-hidden">Actions</span>,
      render: (team) =>
        team.builtIn === "authenticated" || team.builtIn === "anonymous" ? (
          <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
            Managed automatically
          </Text>
        ) : (
          <RowActionsMenu
            label={team.name}
            actions={[
              { id: "edit", label: "Edit team", icon: <EditRegular />, onSelect: () => openTeam(team) },
              {
                id: "delete",
                label: "Delete team",
                icon: <DeleteRegular />,
                onSelect: () => void deleteTeam(team),
                danger: true,
                hidden: Boolean(team.builtIn),
              },
            ]}
          />
        ),
    },
  ];

  const editingTeamRecord = editingTeam !== null && editingTeam !== "new" ? editingTeam : null;
  const editingTeamBuiltIn = editingTeamRecord?.builtIn ?? null;
  const showImplicit = editingTeamBuiltIn === null;
  const editingTeamDescription =
    editingTeam === "new"
      ? "Teams let you grant permissions to several users at once on containers, forms or at top level. You can also include users implicitly from selected identity providers."
      : editingTeamRecord?.builtIn === "global-admin"
        ? "Global Admin implicitly has every permission at every scope. Edit its explicit members here; configured Global Admin email addresses are added automatically on sign-in."
        : editingTeamRecord?.builtIn === "authenticated"
          ? "All Authenticated Users automatically contains every signed-in user."
          : editingTeamRecord?.builtIn === "anonymous"
            ? "Anonymous Users represents visitors who are not signed in."
            : "Update team details, explicit membership and implicit IdP membership rules.";

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="People & teams"
        description="Users are created when people sign in through a configured identity provider. Teams collect users for additive permission grants; teams can also include users implicitly from selected identity providers, optionally requiring a role claim."
        actions={
          <Toolbar aria-label="People actions">
            <ToolbarButton icon={<ArrowClockwiseRegular />} onClick={reload} disabled={loading}>
              Refresh
            </ToolbarButton>
            <Button appearance="primary" icon={<AddRegular />} onClick={() => openTeam("new")}>
              New team
            </Button>
          </Toolbar>
        }
      />
      {actionError ? (
        <Notice intent="error" onDismiss={() => setActionError(null)}>
          {actionError}
        </Notice>
      ) : null}
      {loading && !data ? <LoadingPanel label="Loading people and teams…" /> : null}
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}

      {data ? (
        <>
          <TabList
            selectedValue={tab}
            onTabSelect={(_event, item) => setTab(item.value === "teams" ? "teams" : "users")}
            aria-label="People and teams sections"
          >
            <Tab value="users" icon={<PeopleRegular />}>
              Users ({data.users.length})
            </Tab>
            <Tab value="teams" icon={<PeopleTeamRegular />}>
              Teams ({data.teams.length})
            </Tab>
          </TabList>

          {tab === "users" ? (
            <Panel
              title={`Users (${data.users.length})`}
              description="Users receive permissions from top-level, container and form grants made to them directly or to any team they belong to (explicitly or implicitly)."
            >
              {data.users.length === 0 ? (
                <EmptyState title="No users yet">
                  Sign in with the fake development provider or configure an external identity provider to create the first user.
                </EmptyState>
              ) : (
                <DataTable
                  ariaLabel="Users"
                  rows={data.users}
                  getRowKey={(user) => user.id}
                  columns={userColumns}
                  onRowActivate={(user) => openUser(user)}
                />
              )}
            </Panel>
          ) : (
            <Panel
              title={`Teams (${data.teams.length})`}
              description="Global Admin, All Authenticated Users and Anonymous Users are built-in. Custom teams can have explicit members and implicit membership rules based on identity provider and role claims."
              actions={
                <Button appearance="secondary" size="small" icon={<AddRegular />} onClick={() => openTeam("new")}>
                  New team
                </Button>
              }
            >
              {data.teams.length === 0 ? (
                <EmptyState title="No teams yet">
                  Create a team, add users, then grant it permissions at top level, on a container or on an individual form.
                </EmptyState>
              ) : (
                <DataTable
                  ariaLabel="Teams"
                  rows={data.teams}
                  getRowKey={(team) => team.id}
                  columns={teamColumns}
                  onRowActivate={(team) => {
                    if (team.builtIn === "authenticated" || team.builtIn === "anonymous") return;
                    openTeam(team);
                  }}
                />
              )}
            </Panel>
          )}
        </>
      ) : null}

      <AdminModal
        open={editingUser !== null}
        title={`Edit ${editingUser?.displayName ?? "user"}`}
        subtitle="Global Admin membership and account status. Team membership and implicit IdP rules are managed on the Teams tab."
        onClose={() => setEditingUser(null)}
        footer={
          <>
            <Button appearance="secondary" onClick={() => setEditingUser(null)}>
              Cancel
            </Button>
            <Button type="submit" form="user-form" appearance="primary" disabled={saving}>
              {saving ? "Saving…" : "Save user"}
            </Button>
          </>
        }
      >
        <form id="user-form" className={styles.stack} onSubmit={(event) => void saveUser(event)}>
          {formError ? (
            <Notice intent="error" onDismiss={() => setFormError(null)}>
              {formError}
            </Notice>
          ) : null}
          <Field label="Display name" required>
            <Input
              value={userForm.displayName}
              required
              onChange={(event) => setUserForm({ ...userForm, displayName: event.currentTarget.value })}
            />
          </Field>
          <Field label="Email">
            <Input
              type="email"
              value={userForm.email}
              onChange={(event) => setUserForm({ ...userForm, email: event.currentTarget.value })}
            />
          </Field>
          <Field
            hint="Adds or removes explicit membership of the built-in Global Admin team, which implicitly has every permission at every scope."
          >
            <Checkbox
              id="user-global-admin"
              checked={userForm.globalAdmin}
              onChange={(event) => setUserForm({ ...userForm, globalAdmin: event.currentTarget.checked })}
              label="Global Admin"
            />
          </Field>
          <Field>
            <Checkbox
              id="user-disabled"
              checked={userForm.disabled}
              onChange={(event) => setUserForm({ ...userForm, disabled: event.currentTarget.checked })}
              label="Disable this user — disabled users cannot sign in or use existing sessions"
            />
          </Field>
          {editingUser ? (
            <div className={styles.section}>
              <Text weight="semibold">Effective teams</Text>
              <div className={styles.badges}>
                {editingUser.teams.map((id) => (
                  <Badge
                    key={id}
                    appearance="tint"
                    color={id === "global-admin" ? "danger" : "subtle"}
                    size="small"
                  >
                    {teamName(id)}
                  </Badge>
                ))}
              </div>
              {editingUser.providerRoles.length > 0 ? (
                <>
                  <Text weight="semibold">IdP role claims</Text>
                  <div className={styles.badges}>
                    {editingUser.providerRoles.map((role, index) => (
                      <Badge key={`${role}-${index}`} appearance="tint" color="informative" size="small">
                        {role}
                      </Badge>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
          ) : null}
        </form>
      </AdminModal>

      <AdminModal
        open={editingTeam !== null}
        title={editingTeam === "new" ? "New team" : `Edit ${teamForm.name || "team"}`}
        subtitle={editingTeamDescription}
        onClose={() => setEditingTeam(null)}
        footer={
          <>
            <Button appearance="secondary" onClick={() => setEditingTeam(null)}>
              Cancel
            </Button>
            <Button type="submit" form="team-form" appearance="primary" disabled={saving}>
              {saving ? "Saving…" : "Save team"}
            </Button>
          </>
        }
      >
        <form id="team-form" className={styles.stack} onSubmit={(event) => void saveTeam(event)}>
          {formError ? (
            <Notice intent="error" onDismiss={() => setFormError(null)}>
              {formError}
            </Notice>
          ) : null}
          <Field label="Team name" required>
            <Input
              value={teamForm.name}
              required
              disabled={editingTeamBuiltIn !== null}
              onChange={(event) => setTeamForm({ ...teamForm, name: event.currentTarget.value })}
            />
          </Field>
          <Field label="Description">
            <Textarea
              rows={2}
              value={teamForm.description}
              disabled={editingTeamBuiltIn !== null}
              onChange={(event) => setTeamForm({ ...teamForm, description: event.currentTarget.value })}
            />
          </Field>

          {showImplicit ? (
            <div className={styles.section}>
              <Text weight="semibold">Implicit membership from identity providers</Text>
              <Checkbox
                id="team-implicit-enabled"
                checked={teamForm.implicitEnabled}
                onChange={(event) => setTeamForm({ ...teamForm, implicitEnabled: event.currentTarget.checked })}
                label="Automatically add users who sign in through the selected identity providers"
              />
              {teamForm.implicitEnabled ? (
                <>
                  <Text weight="semibold" id="team-implicit-providers-label">
                    Identity providers
                  </Text>
                  <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                    Leave every provider unticked to include users from any identity provider.
                  </Text>
                  <div role="group" aria-labelledby="team-implicit-providers-label" className={styles.checkGrid}>
                    {(data?.meta.providers ?? []).map((provider) => (
                      <Checkbox
                        key={provider.id}
                        id={`team-implicit-provider-${provider.id}`}
                        checked={teamForm.implicitProviderIds.includes(provider.id)}
                        onChange={() =>
                          setTeamForm((current) => ({
                            ...current,
                            implicitProviderIds: current.implicitProviderIds.includes(provider.id)
                              ? current.implicitProviderIds.filter((id) => id !== provider.id)
                              : [...current.implicitProviderIds, provider.id],
                          }))
                        }
                        label={`${provider.label} (${provider.id})`}
                      />
                    ))}
                  </div>
                  <Field
                    label="Role claim value (optional)"
                    hint="Exact value matched against the roles, groups or role claims returned by the identity provider. Leave blank to include every user from the selected providers."
                  >
                    <Input
                      value={teamForm.implicitRoleClaim}
                      placeholder="e.g. housing-officer"
                      onChange={(event) => setTeamForm({ ...teamForm, implicitRoleClaim: event.currentTarget.value })}
                    />
                  </Field>
                </>
              ) : null}
            </div>
          ) : null}

          <div className={styles.section}>
            <Text weight="semibold" id="team-members-label">
              Explicit members
            </Text>
            {(data?.users.length ?? 0) === 0 ? (
              <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
                No users exist yet. Users are created when people sign in.
              </Text>
            ) : (
              <div role="group" aria-labelledby="team-members-label" className={styles.checkGrid}>
                {(data?.users ?? []).map((user) => (
                  <Checkbox
                    key={user.id}
                    id={`team-member-${user.id}`}
                    checked={teamForm.memberIds.includes(user.id)}
                    onChange={() =>
                      setTeamForm((current) => ({
                        ...current,
                        memberIds: current.memberIds.includes(user.id)
                          ? current.memberIds.filter((id) => id !== user.id)
                          : [...current.memberIds, user.id],
                      }))
                    }
                    label={user.email ? `${user.displayName} (${user.email})` : user.displayName}
                  />
                ))}
              </div>
            )}
          </div>
        </form>
      </AdminModal>
    </div>
  );
}
