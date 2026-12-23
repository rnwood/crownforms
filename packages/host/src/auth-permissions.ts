import type { BuiltInTeamKey, PermissionDefinition, PermissionScopeType } from "./auth-types";

export const WILDCARD_PERMISSION = "*";

/** Permission catalogue used by scoped access grants. */
export const PERMISSIONS: readonly PermissionDefinition[] = [
  {
    id: "admin.access",
    label: "Access admin console",
    group: "Access",
    description: "Sign in to the admin area. Further grants control what is visible and editable.",
    scopes: ["global"],
  },
  {
    id: "access.manage",
    label: "Manage access and settings",
    group: "Access",
    description:
      "Manage users, teams, identity providers and permission grants globally; manage grants and form settings on a container or form.",
    scopes: ["global", "container", "form"],
  },
  {
    id: "forms.read",
    label: "View forms",
    group: "Build",
    description: "See forms and version history.",
    scopes: ["global", "container", "form"],
  },
  {
    id: "forms.write",
    label: "Create and edit forms",
    group: "Build",
    description: "Edit draft definitions and change a form's container or anonymous access setting.",
    scopes: ["global", "container", "form"],
  },
  {
    id: "forms.publish",
    label: "Publish form versions",
    group: "Build",
    description: "Publish immutable versions and switch the current version.",
    scopes: ["global", "container", "form"],
  },
  {
    id: "data.manage",
    label: "Manage lookup data sources",
    group: "Build",
    description: "Create, test, edit and delete host lookup data sources and legacy lookup mappings.",
    scopes: ["global"],
  },
  {
    id: "integrations.manage",
    label: "Manage action connectors",
    group: "Build",
    description: "Create, test, edit and delete action connectors (email, HTTP webhooks and submit APIs).",
    scopes: ["global"],
  },
  {
    id: "forms.complete",
    label: "Complete forms without signing in",
    group: "Build",
    description:
      "Let anonymous visitors complete forms. Usually granted to the built-in Anonymous Users team at global, container or form scope.",
    scopes: ["global", "container", "form"],
  },
  {
    id: "submissions.read",
    label: "View submissions",
    group: "Operate",
    description: "Read submitted values and payloads.",
    scopes: ["global", "container", "form"],
  },
  {
    id: "submissions.manage",
    label: "Manage submissions",
    group: "Operate",
    description: "Operate on submission records and related session data.",
    scopes: ["global", "container", "form"],
  },
  {
    id: "operations.read",
    label: "View operations",
    group: "Operate",
    description: "View sessions, outbox events and maintenance status.",
    scopes: ["global"],
  },
  {
    id: "operations.manage",
    label: "Manage operations",
    group: "Operate",
    description: "Retry failed outbox events, prune sessions and create backups.",
    scopes: ["global"],
  },
] as const;

export const PERMISSION_IDS: readonly string[] = PERMISSIONS.map((permission) => permission.id);

export function getPermissionDefinition(permission: string): PermissionDefinition | undefined {
  return PERMISSIONS.find((item) => item.id === permission);
}

export function isKnownPermission(permission: string): boolean {
  return getPermissionDefinition(permission) !== undefined;
}

export function isPermissionAllowedAtScope(permission: string, scopeType: PermissionScopeType): boolean {
  const definition = getPermissionDefinition(permission);
  return definition ? definition.scopes.includes(scopeType) : false;
}

export const BUILT_IN_TEAM_IDS: Record<"globalAdmin" | "authenticated" | "anonymous", BuiltInTeamKey> = {
  globalAdmin: "global-admin",
  authenticated: "authenticated",
  anonymous: "anonymous",
};

export const BUILT_IN_TEAMS: ReadonlyArray<{
  id: BuiltInTeamKey;
  name: string;
  description: string;
}> = [
  {
    id: "global-admin",
    name: "Global Admin",
    description: "Implicitly has every permission at every scope. Only explicitly assigned members belong to this team.",
  },
  {
    id: "authenticated",
    name: "All Authenticated Users",
    description:
      "Implicitly contains every signed-in user. Starts with no permissions; grant permissions to this team at the top level, container or item scope.",
  },
  {
    id: "anonymous",
    name: "Anonymous Users",
    description: "Implicitly contains anonymous (not signed-in) visitors. Starts with no permissions.",
  },
];

export function permissionMatches(granted: string, required: string): boolean {
  return granted === WILDCARD_PERMISSION || granted === required;
}
