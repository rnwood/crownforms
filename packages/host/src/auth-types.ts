import type { CrownFormsTheme } from "@crownforms/core";
import type { AdminUser } from "./admin-types";

export interface AdminTheme extends CrownFormsTheme {
  usage: {
    forms: number;
    groups: number;
  };
}

export type IdentityProviderType =
  | "fake"
  | "oidc"
  | "google"
  | "microsoft-consumer"
  | "entra-id"
  | "apple"
  | "saml";

export const IDENTITY_PROVIDER_TYPES: readonly IdentityProviderType[] = [
  "fake",
  "oidc",
  "google",
  "microsoft-consumer",
  "entra-id",
  "apple",
  "saml",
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

export type SignatureAlgorithm =
  | "sha1"
  | "sha256"
  | "sha512"
  | "rsa-sha1"
  | "rsa-sha256"
  | "rsa-sha512";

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
  /** SAML 2.0 IdP SSO endpoint (HTTP-Redirect binding). */
  entryPoint?: string;
  /** IdP X.509 signing certificate PEM, `env:VAR` or file path. */
  idpCert?: string;
  /** Optional expected IdP EntityID. */
  idpIssuer?: string;
  /** IdP Single Logout endpoint (HTTP-Redirect binding) for SP-initiated logout. */
  sloUrl?: string;
  /** IdP metadata URL used for import/refresh. */
  metadataUrl?: string;
  /** Optional SAML audience restriction override (defaults to SP entity ID). */
  audience?: string;
  /** Require signed assertions (default true for SAML). */
  wantAssertionsSigned?: boolean;
  /** Require signed SAML responses (default false; assertions are still signed by default). */
  wantAuthnResponseSigned?: boolean;
  signatureAlgorithm?: SignatureAlgorithm | string;
  /** Requested NameID format; empty string omits the identifierFormat option. */
  samlNameIdFormat?: string;
  acceptedClockSkewMs?: number;
  /** SP private key PEM (`env:VAR`/file) used to sign AuthnRequests. */
  privateKey?: string;
  /** SP certificate PEM (`env:VAR`/file) used for metadata/signing. */
  signingCert?: string;
  /** SP private key PEM used to decrypt encrypted assertions. */
  decryptionPvk?: string;
  /** SP certificate PEM used for metadata/decryption. */
  decryptionCert?: string;
  roleAttribute?: string;
  emailAttribute?: string;
  displayNameAttribute?: string;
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
  entryPoint?: string;
  idpCert?: string;
  idpIssuer?: string;
  sloUrl?: string;
  metadataUrl?: string;
  audience?: string;
  wantAssertionsSigned?: boolean;
  wantAuthnResponseSigned?: boolean;
  signatureAlgorithm?: SignatureAlgorithm | string;
  samlNameIdFormat?: string;
  acceptedClockSkewMs?: number;
  privateKey?: string;
  signingCert?: string;
  decryptionPvk?: string;
  decryptionCert?: string;
  roleAttribute?: string;
  emailAttribute?: string;
  displayNameAttribute?: string;
  sortOrder?: number;
}

export interface AdminIdentityProvider extends Omit<IdentityProviderRecord, "clientSecret" | "privateKey" | "decryptionPvk"> {
  clientSecretSet: boolean;
  privateKeySet?: boolean;
  decryptionPvkSet?: boolean;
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
  themeId: string | null;
  themePlaceholders: Record<string, string>;
  createdAt: string;
  updatedAt: string;
  formCount: number;
  grants: PermissionGrant[];
}

export type FormCaptchaMode = "inherit" | "on" | "off";

export interface FormCaptchaSettings {
  mode: FormCaptchaMode;
  /** Actions protected when mode is "on"; defaults to ["session"]. Empty for inherit/off. */
  protect: Array<"session" | "submit">;
}

export interface AdminCaptchaDefaults {
  available: boolean;
  provider?: string;
  required: boolean;
  protect: Array<"session" | "submit">;
}

export interface AdminFormAccessSettings {
  formId: string;
  containerId: string | null;
  themeId: string | null;
  themePlaceholders: Record<string, string>;
  captcha: FormCaptchaSettings;
  updatedAt?: string;
}

export interface AccessMeta {
  users: Array<{ id: string; displayName: string; email?: string }>;
  teams: Array<{ id: string; name: string; builtIn: BuiltInTeamKey | null }>;
  containers: Array<{ id: string; name: string; themeId?: string | null }>;
  themes: Array<{ id: string; name: string; description?: string; builtIn: boolean }>;
  providers: Array<{ id: string; label: string; type: IdentityProviderType; enabled: boolean }>;
  permissions: PermissionDefinition[];
  captcha?: AdminCaptchaDefaults;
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
  /** True when WebAuthn passkey sign-in is available on this host. */
  passkeyLogin?: boolean;
}
