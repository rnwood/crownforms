import type { AdminUser } from "./admin-types";

export type IdentityProviderType =
  | "fake"
  | "oidc"
  | "google"
  | "microsoft-consumer"
  | "entra-id"
  | "apple";

export const IDENTITY_PROVIDER_TYPES: readonly IdentityProviderType[] = [
  "fake",
  "oidc",
  "google",
  "microsoft-consumer",
  "entra-id",
  "apple",
];

export type PermissionScopeType = "global" | "container" | "form";
export type PermissionSubjectType = "user" | "team";

export interface PermissionDefinition {
  id: string;
  label: string;
  description: string;
  group: string;
  scopes: PermissionScopeType[];
}

export interface IdentityProviderRecord {
  id: string;
  type: IdentityProviderType;
  label: string;
  enabled: boolean;
  issuer?: string;
  tenantId?: string;
  clientId?: string;
  clientSecret?: string;
  scopes?: string[];
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  userinfoEndpoint?: string;
  jwksUri?: string;
  responseMode?: "query" | "form_post";
  extraParams?: Record<string, string>;
  sortOrder: number;
  system: boolean;
}

export interface IdentityProviderInput {
  id?: string;
  type: IdentityProviderType;
  label?: string;
  enabled?: boolean;
  issuer?: string;
  tenantId?: string;
  clientId?: string;
  clientSecret?: string;
  scopes?: string[];
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  userinfoEndpoint?: string;
  jwksUri?: string;
  responseMode?: "query" | "form_post";
  extraParams?: Record<string, string>;
  sortOrder?: number;
}

export interface AdminIdentityProvider extends Omit<IdentityProviderRecord, "clientSecret"> {
  clientSecretSet: boolean;
}

export interface PublicIdentityProvider {
  id: string;
  label: string;
  type: IdentityProviderType;
}

export type BuiltInTeamKey = "global-admin" | "authenticated" | "anonymous";

export interface AdminTeam {
  id: string;
  name: string;
  description: string;
  builtIn: BuiltInTeamKey | null;
  memberIds: string[];
  members: Array<{ id: string; displayName: string; email?: string }>;
  implicitEnabled: boolean;
  implicitProviderIds: string[];
  implicitRoleClaim?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminUserDetail extends AdminUser {
  providerId: string;
  providerSubject: string;
  email?: string;
  providerRoles: string[];
  teams: string[];
  globalAdmin: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
  disabled: boolean;
}

export interface PermissionGrant {
  id: string;
  scopeType: PermissionScopeType;
  scopeId: string;
  subjectType: PermissionSubjectType;
  subjectId: string;
  subjectLabel?: string;
  permission: string;
  createdAt: string;
}

export interface PermissionGrantInput {
  scopeType: PermissionScopeType;
  scopeId: string;
  subjectType: PermissionSubjectType;
  subjectId: string;
  permission: string;
}

export interface AdminContainer {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  formCount: number;
  grants: PermissionGrant[];
}

export interface AdminFormAccessSettings {
  formId: string;
  containerId: string | null;
  updatedAt?: string;
}

export interface AccessMeta {
  users: Array<{ id: string; displayName: string; email?: string }>;
  teams: Array<{ id: string; name: string; builtIn: BuiltInTeamKey | null }>;
  containers: Array<{ id: string; name: string }>;
  providers: Array<{ id: string; label: string; type: IdentityProviderType; enabled: boolean }>;
  permissions: PermissionDefinition[];
}

export interface PublicAuthUser {
  id: string;
  displayName: string;
  email?: string;
  providerId?: string;
}

export interface PublicAuthInfo {
  providers: PublicIdentityProvider[];
  user?: PublicAuthUser;
}
