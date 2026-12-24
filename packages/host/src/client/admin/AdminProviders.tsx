import { useState, type FormEvent } from "react";
import {
  Badge,
  Button,
  Checkbox,
  Field,
  Input,
  Select,
  Text,
  Textarea,
  Toolbar,
  ToolbarButton,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { AddRegular, ArrowClockwiseRegular, DeleteRegular, EditRegular } from "@fluentui/react-icons";
import type { AdminIdentityProvider, IdentityProviderType } from "../../auth-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { EmptyState, ErrorPanel, LoadingPanel, Notice, PageHeader, Panel } from "../components";
import { AdminModal } from "./AdminModal";
import { DataTable, type DataTableColumn } from "./DataTable";
import { RowActionsMenu } from "./GridActions";

interface ProvidersData {
  providers: AdminIdentityProvider[];
  types: string[];
}

interface ProviderFormState {
  id: string;
  type: IdentityProviderType;
  label: string;
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  issuer: string;
  tenantId: string;
  scopes: string;
  responseMode: "query" | "form_post";
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint: string;
  jwksUri: string;
  entryPoint: string;
  idpCert: string;
  idpIssuer: string;
  sloUrl: string;
  metadataUrl: string;
  audience: string;
  wantAssertionsSigned: boolean;
  wantAuthnResponseSigned: boolean;
  samlNameIdFormat: string;
  acceptedClockSkewMs: string;
  roleAttribute: string;
  emailAttribute: string;
  displayNameAttribute: string;
  privateKey: string;
  signingCert: string;
  decryptionPvk: string;
  decryptionCert: string;
}

const TYPE_LABELS: Record<string, string> = {
  fake: "Fake development login",
  oidc: "OpenID Connect (generic)",
  google: "Google",
  "microsoft-consumer": "Microsoft consumer accounts",
  "entra-id": "Microsoft Entra ID",
  apple: "Apple",
  saml: "SAML 2.0",
};

const SAML_NAMEID_FORMATS: Array<{ value: string; label: string }> = [
  { value: "", label: "Service default (omit identifier format)" },
  { value: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress", label: "Email address" },
  { value: "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent", label: "Persistent" },
  { value: "urn:oasis:names:tc:SAML:2.0:nameid-format:transient", label: "Transient" },
  { value: "urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified", label: "Unspecified" },
  {
    value: "urn:oasis:names:tc:SAML:1.1:nameid-format:WindowsDomainQualifiedName",
    label: "Windows domain qualified name",
  },
];

function emptyForm(type: IdentityProviderType = "oidc"): ProviderFormState {
  return {
    id: "",
    type,
    label: "",
    enabled: false,
    clientId: "",
    clientSecret: "",
    issuer: "",
    tenantId: "",
    scopes: "openid email profile",
    responseMode: type === "apple" ? "form_post" : "query",
    authorizationEndpoint: "",
    tokenEndpoint: "",
    userinfoEndpoint: "",
    jwksUri: "",
    entryPoint: "",
    idpCert: "",
    idpIssuer: "",
    sloUrl: "",
    metadataUrl: "",
    audience: "",
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: false,
    samlNameIdFormat: "",
    acceptedClockSkewMs: "5000",
    roleAttribute: "",
    emailAttribute: "",
    displayNameAttribute: "",
    privateKey: "",
    signingCert: "",
    decryptionPvk: "",
    decryptionCert: "",
  };
}

function formFromProvider(provider: AdminIdentityProvider): ProviderFormState {
  return {
    id: provider.id,
    type: provider.type,
    label: provider.label,
    enabled: provider.enabled,
    clientId: provider.clientId ?? "",
    clientSecret: "",
    issuer: provider.issuer ?? "",
    tenantId: provider.tenantId ?? "",
    scopes: (provider.scopes ?? []).join(" "),
    responseMode: provider.responseMode ?? (provider.type === "apple" ? "form_post" : "query"),
    authorizationEndpoint: provider.authorizationEndpoint ?? "",
    tokenEndpoint: provider.tokenEndpoint ?? "",
    userinfoEndpoint: provider.userinfoEndpoint ?? "",
    jwksUri: provider.jwksUri ?? "",
    entryPoint: provider.entryPoint ?? "",
    idpCert: provider.idpCert ?? "",
    idpIssuer: provider.idpIssuer ?? "",
    sloUrl: provider.sloUrl ?? "",
    metadataUrl: provider.metadataUrl ?? "",
    audience: provider.audience ?? "",
    wantAssertionsSigned: provider.wantAssertionsSigned !== false,
    wantAuthnResponseSigned: provider.wantAuthnResponseSigned === true,
    samlNameIdFormat: provider.samlNameIdFormat ?? "",
    acceptedClockSkewMs: String(provider.acceptedClockSkewMs ?? 5000),
    roleAttribute: provider.roleAttribute ?? "",
    emailAttribute: provider.emailAttribute ?? "",
    displayNameAttribute: provider.displayNameAttribute ?? "",
    privateKey: "",
    signingCert: provider.signingCert ?? "",
    decryptionPvk: "",
    decryptionCert: provider.decryptionCert ?? "",
  };
}

const useStyles = makeStyles({
  stack: {
    display: "flex",
    flexDirection: "column",
    rowGap: "14px",
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
    gap: "12px 16px",
    alignItems: "start",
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
  advanced: {
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    padding: "10px 12px",
    backgroundColor: tokens.colorNeutralBackground2,
  },
  summary: {
    cursor: "pointer",
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase300,
  },
});

export function AdminProviders({ basePath }: { basePath: string }) {
  const styles = useStyles();
  const { data, loading, error, reload } = useLoader<ProvidersData>(
    () => adminApi<ProvidersData>(basePath, "/providers"),
    [basePath],
  );
  const [editing, setEditing] = useState<AdminIdentityProvider | "new" | null>(null);
  const [form, setForm] = useState<ProviderFormState>(() => emptyForm());
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [metadataXml, setMetadataXml] = useState("");
  const [importingMetadata, setImportingMetadata] = useState(false);
  const [metadataNotice, setMetadataNotice] = useState<string | null>(null);

  const isFake = form.type === "fake";
  const isSaml = form.type === "saml";

  const openNew = (): void => {
    setForm(emptyForm());
    setFormError(null);
    setMetadataXml("");
    setMetadataNotice(null);
    setEditing("new");
  };

  const openEdit = (provider: AdminIdentityProvider): void => {
    setForm(formFromProvider(provider));
    setFormError(null);
    setMetadataXml("");
    setMetadataNotice(null);
    setEditing(provider);
  };

  const importSamlMetadata = async (useXml: boolean): Promise<void> => {
    if (!editing || editing === "new" || importingMetadata) return;
    setImportingMetadata(true);
    setFormError(null);
    setMetadataNotice(null);
    try {
      const result = await adminApi<{ provider: AdminIdentityProvider }>(
        basePath,
        `/providers/${encodeURIComponent(form.id)}/saml/metadata`,
        { method: "POST", json: useXml ? { xml: metadataXml } : { url: form.metadataUrl } },
      );
      setForm(formFromProvider(result.provider));
      setEditing(result.provider);
      setMetadataXml("");
      setMetadataNotice(
        `Imported IdP metadata${result.provider.idpIssuer ? ` for ${result.provider.idpIssuer}` : ""}.`,
      );
      reload();
    } catch (reason: unknown) {
      setFormError(getErrorMessage(reason));
    } finally {
      setImportingMetadata(false);
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!editing || saving) return;
    setSaving(true);
    setFormError(null);
    try {
      const isNew = editing === "new";
      const clockSkew = Number(form.acceptedClockSkewMs);
      const body = {
        ...(isNew && form.id.trim() ? { id: form.id.trim() } : {}),
        type: form.type,
        label: form.label,
        enabled: form.enabled,
        ...(isFake
          ? {}
          : isSaml
            ? {
                issuer: form.issuer,
                entryPoint: form.entryPoint,
                idpCert: form.idpCert,
                idpIssuer: form.idpIssuer,
                sloUrl: form.sloUrl,
                metadataUrl: form.metadataUrl,
                audience: form.audience,
                wantAssertionsSigned: form.wantAssertionsSigned,
                wantAuthnResponseSigned: form.wantAuthnResponseSigned,
                samlNameIdFormat: form.samlNameIdFormat,
                ...(Number.isFinite(clockSkew) && form.acceptedClockSkewMs.trim() !== ""
                  ? { acceptedClockSkewMs: Math.max(0, Math.floor(clockSkew)) }
                  : {}),
                roleAttribute: form.roleAttribute,
                emailAttribute: form.emailAttribute,
                displayNameAttribute: form.displayNameAttribute,
                ...(form.privateKey ? { privateKey: form.privateKey } : {}),
                signingCert: form.signingCert,
                ...(form.decryptionPvk ? { decryptionPvk: form.decryptionPvk } : {}),
                decryptionCert: form.decryptionCert,
              }
            : {
                clientId: form.clientId,
                ...(form.clientSecret ? { clientSecret: form.clientSecret } : {}),
                issuer: form.issuer,
                tenantId: form.tenantId,
                scopes: form.scopes,
                responseMode: form.responseMode,
                authorizationEndpoint: form.authorizationEndpoint,
                tokenEndpoint: form.tokenEndpoint,
                userinfoEndpoint: form.userinfoEndpoint,
                jwksUri: form.jwksUri,
              }),
      };
      await adminApi(basePath, isNew ? "/providers" : `/providers/${encodeURIComponent(form.id)}`, {
        method: isNew ? "POST" : "PATCH",
        json: body,
      });
      setEditing(null);
      reload();
    } catch (reason: unknown) {
      setFormError(getErrorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (provider: AdminIdentityProvider): Promise<void> => {
    if (!window.confirm(`Delete the identity provider "${provider.label}"?`)) return;
    setActionError(null);
    try {
      await adminApi(basePath, `/providers/${encodeURIComponent(provider.id)}`, { method: "DELETE" });
      reload();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    }
  };

  const columns: DataTableColumn<AdminIdentityProvider>[] = [
    {
      id: "provider",
      header: "Provider",
      render: (provider) => (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text weight="semibold">{provider.label}</Text>
            <Badge appearance="tint" color="subtle" size="small">
              {TYPE_LABELS[provider.type] ?? provider.type}
            </Badge>
          </div>
          <div className={styles.mono}>{provider.id}</div>
        </>
      ),
    },
    {
      id: "status",
      header: "Status",
      render: (provider) => (
        <Badge appearance="tint" color={provider.enabled ? "success" : "subtle"} size="small">
          {provider.enabled ? "Enabled" : "Disabled"}
        </Badge>
      ),
    },
    {
      id: "config",
      header: "Configuration",
      render: (provider) =>
        provider.type === "fake" ? (
          <Text size={200} className={styles.subtle}>
            Development placeholder; use with the fake sign-in form.
          </Text>
        ) : provider.type === "saml" ? (
          <>
            <div className={styles.subtle}>IdP SSO: {provider.entryPoint || "not set"}</div>
            <div className={styles.subtle}>SP entity ID: {provider.issuer || `crownforms:${provider.id}`}</div>
            {provider.sloUrl ? <div className={styles.subtle}>IdP SLO: {provider.sloUrl}</div> : null}
            <div className={styles.subtle}>
              {provider.idpCert ? "Signing certificate stored" : "No signing certificate stored"}
              {provider.privateKeySet ? " · SP private key stored" : ""}
            </div>
          </>
        ) : (
          <>
            <div className={styles.subtle}>Client: {provider.clientId || "not set"}</div>
            <div className={styles.subtle}>
              {provider.type === "entra-id"
                ? `Tenant: ${provider.tenantId || "not set"}`
                : `Issuer: ${provider.issuer || "not set"}`}
            </div>
            <div className={styles.subtle}>{provider.clientSecretSet ? "Client secret stored" : "No client secret stored"}</div>
          </>
        ),
    },
    {
      id: "actions",
      header: <span className="cf-visually-hidden">Actions</span>,
      render: (provider) => (
        <RowActionsMenu
          label={provider.label}
          actions={[
            { id: "edit", label: "Edit provider", icon: <EditRegular />, onSelect: () => openEdit(provider) },
            {
              id: "delete",
              label: "Delete provider",
              icon: <DeleteRegular />,
              onSelect: () => void remove(provider),
              danger: true,
              hidden: provider.system,
            },
          ]}
        />
      ),
    },
  ];

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Identity providers"
        description="Configure sign-in providers. Users are created on first sign-in; permissions and team membership (including implicit IdP membership rules) are managed under People & teams and Permissions."
        actions={
          <Toolbar aria-label="Provider actions">
            <ToolbarButton icon={<ArrowClockwiseRegular />} onClick={reload} disabled={loading}>
              Refresh
            </ToolbarButton>
            <Button appearance="primary" icon={<AddRegular />} onClick={openNew}>
              Add provider
            </Button>
          </Toolbar>
        }
      />
      {actionError ? (
        <Notice intent="error" onDismiss={() => setActionError(null)}>
          {actionError}
        </Notice>
      ) : null}
      {loading && !data ? <LoadingPanel label="Loading identity providers…" /> : null}
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}
      {data && data.providers.length === 0 ? (
        <Panel>
          <EmptyState title="No identity providers configured">
            Add an OpenID Connect or SAML 2.0 provider, or enable the fake development provider.
          </EmptyState>
        </Panel>
      ) : null}
      {data && data.providers.length > 0 ? (
        <Panel className="cf-panel--flush">
          <DataTable
            ariaLabel="Identity providers"
            rows={data.providers}
            getRowKey={(provider) => provider.id}
            columns={columns}
            onRowActivate={(provider) => openEdit(provider)}
          />
        </Panel>
      ) : null}

      <AdminModal
        open={editing !== null}
        title={editing === "new" ? "Add identity provider" : `Edit ${form.label || "identity provider"}`}
        subtitle="OIDC providers use discovery from the issuer unless explicit endpoints are supplied. SAML 2.0 providers validate signed assertions against the IdP certificate. Client secrets and private keys are stored write-only and never returned by the API."
        onClose={() => setEditing(null)}
        footer={
          <>
            <Button appearance="secondary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button type="submit" form="provider-form" appearance="primary" disabled={saving}>
              {saving ? "Saving…" : "Save provider"}
            </Button>
          </>
        }
      >
        <form id="provider-form" className={styles.stack} onSubmit={(event) => void submit(event)}>
          {formError ? (
            <Notice intent="error" onDismiss={() => setFormError(null)}>
              {formError}
            </Notice>
          ) : null}
          <div className={styles.grid}>
            <Field label="Provider type">
              <Select
                value={form.type}
                disabled={editing !== "new"}
                onChange={(event) => {
                  const type = event.currentTarget.value as IdentityProviderType;
                  setForm((current) => ({
                    ...current,
                    type,
                    responseMode: type === "apple" ? "form_post" : current.responseMode,
                  }));
                }}
              >
                {(data?.types ?? Object.keys(TYPE_LABELS)).map((type) => (
                  <option key={type} value={type}>
                    {TYPE_LABELS[type] ?? type}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Label shown on sign-in">
              <Input
                value={form.label}
                required
                placeholder="e.g. Google or Partner portal"
                onChange={(event) => setForm({ ...form, label: event.currentTarget.value })}
              />
            </Field>
          </div>
          {editing === "new" ? (
            <Field
              label="Provider ID (optional)"
              hint="Lowercase letters, numbers, hyphens and underscores. Derived from the label if blank; add multiple providers with distinct IDs."
            >
              <Input
                value={form.id}
                placeholder="Derived from the label if blank"
                onChange={(event) => setForm({ ...form, id: event.currentTarget.value })}
              />
            </Field>
          ) : null}
          <Checkbox
            id="provider-enabled"
            checked={form.enabled}
            onChange={(event) => setForm({ ...form, enabled: event.currentTarget.checked })}
            label="Enabled — appears on the public and admin sign-in pages"
          />

          {!isFake && isSaml ? (
            <>
              {editing !== "new" ? (
                <Text size={200} className={styles.subtle}>
                  SP metadata XML:{" "}
                  <a
                    href={`${basePath}/auth/saml/${encodeURIComponent(form.id)}/metadata`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {`${basePath}/auth/saml/${encodeURIComponent(form.id)}/metadata`}
                  </a>{" "}
                  - give this URL or XML to the IdP. Assertion Consumer Service:{" "}
                  <code>{`${window.location.origin}${basePath}/auth/callback/${encodeURIComponent(form.id)}`}</code>
                  {form.sloUrl ? (
                    <>
                      {" "}Single Logout Service:{" "}
                      <code>{`${window.location.origin}${basePath}/auth/saml/${encodeURIComponent(form.id)}/slo`}</code>
                    </>
                  ) : null}
                </Text>
              ) : null}
              <div className={styles.stack}>
                <div className={styles.grid}>
                  <Field
                    label="IdP metadata URL"
                    hint="Saved for import/refresh; fetches the IdP EntityDescriptor XML."
                  >
                    <Input
                      value={form.metadataUrl}
                      placeholder="https://idp.example.gov.uk/metadata"
                      onChange={(event) => setForm({ ...form, metadataUrl: event.currentTarget.value })}
                    />
                  </Field>
                  <Field
                    label="IdP metadata XML"
                    hint="Optional pasted EntityDescriptor XML; overrides the URL for a one-off import."
                  >
                    <Textarea
                      value={metadataXml}
                      rows={2}
                      placeholder="<EntityDescriptor ...>"
                      onChange={(event) => setMetadataXml(event.currentTarget.value)}
                    />
                  </Field>
                </div>
                <div className={styles.actions}>
                  <Button
                    type="button"
                    size="small"
                    appearance="secondary"
                    disabled={editing === "new" || importingMetadata || !metadataXml.trim()}
                    onClick={() => void importSamlMetadata(true)}
                  >
                    {importingMetadata ? "Importing metadata." : "Import metadata XML"}
                  </Button>
                  <Button
                    type="button"
                    size="small"
                    appearance="secondary"
                    disabled={editing === "new" || importingMetadata || !form.metadataUrl.trim()}
                    onClick={() => void importSamlMetadata(false)}
                  >
                    Import/refresh metadata from URL
                  </Button>
                  {editing === "new" ? (
                    <Text size={200} className={styles.subtle}>
                      Save this provider first to import or refresh IdP metadata.
                    </Text>
                  ) : null}
                  {metadataNotice ? (
                    <Text size={200} className={styles.subtle} role="status">
                      {metadataNotice}
                    </Text>
                  ) : null}
                </div>
              </div>
              <div className={styles.grid}>
                <Field label="IdP SSO URL" hint="Single sign-on endpoint (HTTP-Redirect binding) from the IdP metadata.">
                  <Input
                    value={form.entryPoint}
                    placeholder="https://idp.example.gov.uk/saml/sso"
                    onChange={(event) => setForm({ ...form, entryPoint: event.currentTarget.value })}
                  />
                </Field>
                <Field
                  label="IdP Single Logout URL"
                  hint="Optional IdP SLO endpoint (HTTP-Redirect) used for SP-initiated logout."
                >
                  <Input
                    value={form.sloUrl}
                    placeholder="https://idp.example.gov.uk/saml/slo"
                    onChange={(event) => setForm({ ...form, sloUrl: event.currentTarget.value })}
                  />
                </Field>
                <Field
                  label="SP entity ID"
                  hint="Issuer/EntityID for this service provider. Defaults to crownforms:<provider id> if blank."
                >
                  <Input
                    value={form.issuer}
                    placeholder={form.id ? `crownforms:${form.id}` : "https://sp.example.gov.uk/metadata"}
                    onChange={(event) => setForm({ ...form, issuer: event.currentTarget.value })}
                  />
                </Field>
                <Field label="IdP entity ID" hint="Expected assertion issuer; optional.">
                  <Input
                    value={form.idpIssuer}
                    placeholder="https://idp.example.gov.uk/metadata"
                    onChange={(event) => setForm({ ...form, idpIssuer: event.currentTarget.value })}
                  />
                </Field>
              </div>
              <Field
                label="IdP signing certificate (PEM)"
                hint="X.509 certificate used to verify assertion signatures. Accepts a PEM, env:VAR or a file path readable by the host."
              >
                <Textarea
                  value={form.idpCert}
                  rows={3}
                  placeholder={"-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----"}
                  onChange={(event) => setForm({ ...form, idpCert: event.currentTarget.value })}
                />
              </Field>
              <div className={styles.grid}>
                <Field label="Audience restriction" hint="Optional; defaults to the SP entity ID.">
                  <Input
                    value={form.audience}
                    placeholder={form.issuer || (form.id ? `crownforms:${form.id}` : "")}
                    onChange={(event) => setForm({ ...form, audience: event.currentTarget.value })}
                  />
                </Field>
                <Field label="NameID format" hint="Requested subject identifier format.">
                  <Select
                    value={form.samlNameIdFormat}
                    onChange={(event) => setForm({ ...form, samlNameIdFormat: event.currentTarget.value })}
                  >
                    {SAML_NAMEID_FORMATS.map((format) => (
                      <option key={format.value} value={format.value}>
                        {format.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Clock skew (ms)" hint="Accepted timestamp skew; default 5000 ms.">
                  <Input
                    type="number"
                    min={0}
                    value={form.acceptedClockSkewMs}
                    onChange={(event) => setForm({ ...form, acceptedClockSkewMs: event.currentTarget.value })}
                  />
                </Field>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 16 }}>
                <Checkbox
                  id="saml-assertions-signed"
                  checked={form.wantAssertionsSigned}
                  onChange={(event) => setForm({ ...form, wantAssertionsSigned: event.currentTarget.checked })}
                  label="Require signed assertions"
                />
                <Checkbox
                  id="saml-response-signed"
                  checked={form.wantAuthnResponseSigned}
                  onChange={(event) => setForm({ ...form, wantAuthnResponseSigned: event.currentTarget.checked })}
                  label="Require signed responses"
                />
              </div>
              <div className={styles.grid}>
                <Field label="Email attribute" hint="Assertion attribute name; defaults to email/mail.">
                  <Input
                    value={form.emailAttribute}
                    placeholder="email"
                    onChange={(event) => setForm({ ...form, emailAttribute: event.currentTarget.value })}
                  />
                </Field>
                <Field label="Display name attribute" hint="Defaults to displayName/name/cn or givenName + surname.">
                  <Input
                    value={form.displayNameAttribute}
                    placeholder="displayName"
                    onChange={(event) => setForm({ ...form, displayNameAttribute: event.currentTarget.value })}
                  />
                </Field>
                <Field label="Role/group attribute" hint="Attribute or multi-value claim read into provider roles.">
                  <Input
                    value={form.roleAttribute}
                    placeholder="roles"
                    onChange={(event) => setForm({ ...form, roleAttribute: event.currentTarget.value })}
                  />
                </Field>
              </div>
              <details className={styles.advanced}>
                <summary className={styles.summary}>Advanced signing, encryption and request keys</summary>
                <div className={styles.grid} style={{ marginTop: 12 }}>
                  <Field
                    label="SP private key"
                    hint="PEM, env:VAR or file path used to sign AuthnRequests. Stored write-only."
                  >
                    <Textarea
                      value={form.privateKey}
                      rows={2}
                      autoComplete="off"
                      placeholder={
                        editing !== "new" && editing !== null && editing.privateKeySet
                          ? "Stored — leave blank to keep existing key"
                          : "-----BEGIN PRIVATE KEY-----"
                      }
                      onChange={(event) => setForm({ ...form, privateKey: event.currentTarget.value })}
                    />
                  </Field>
                  <Field label="SP signing certificate" hint="PEM, env:VAR or file path published in SP metadata.">
                    <Textarea
                      value={form.signingCert}
                      rows={2}
                      placeholder="-----BEGIN CERTIFICATE-----"
                      onChange={(event) => setForm({ ...form, signingCert: event.currentTarget.value })}
                    />
                  </Field>
                  <Field
                    label="Decryption private key"
                    hint="PEM, env:VAR or file path used for encrypted assertions. Stored write-only."
                  >
                    <Textarea
                      value={form.decryptionPvk}
                      rows={2}
                      autoComplete="off"
                      placeholder={
                        editing !== "new" && editing !== null && editing.decryptionPvkSet
                          ? "Stored — leave blank to keep existing key"
                          : "-----BEGIN PRIVATE KEY-----"
                      }
                      onChange={(event) => setForm({ ...form, decryptionPvk: event.currentTarget.value })}
                    />
                  </Field>
                  <Field label="Decryption certificate" hint="PEM, env:VAR or file path published in SP metadata.">
                    <Textarea
                      value={form.decryptionCert}
                      rows={2}
                      placeholder="-----BEGIN CERTIFICATE-----"
                      onChange={(event) => setForm({ ...form, decryptionCert: event.currentTarget.value })}
                    />
                  </Field>
                </div>
              </details>
            </>
          ) : null}
          {!isFake && !isSaml ? (
            <>
              <div className={styles.grid}>
                <Field label="Client ID">
                  <Input
                    value={form.clientId}
                    onChange={(event) => setForm({ ...form, clientId: event.currentTarget.value })}
                  />
                </Field>
                <Field
                  label="Client secret"
                  hint="Stored on the host and never returned by the API. Leave blank to keep an existing secret."
                >
                  <Input
                    type="password"
                    value={form.clientSecret}
                    autoComplete="new-password"
                    placeholder={editing !== "new" && editing !== null && editing.clientSecretSet ? "Leave blank to keep existing secret" : ""}
                    onChange={(event) => setForm({ ...form, clientSecret: event.currentTarget.value })}
                  />
                </Field>
              </div>
              {form.type === "entra-id" ? (
                <Field
                  label="Tenant ID"
                  hint="Directory (tenant) ID or a verified domain. Endpoints use https://login.microsoftonline.com/<tenant>/v2.0."
                >
                  <Input
                    value={form.tenantId}
                    placeholder="Directory (tenant) ID or domain"
                    onChange={(event) => setForm({ ...form, tenantId: event.currentTarget.value })}
                  />
                </Field>
              ) : (
                <Field label="Issuer" hint="OIDC issuer URL; discovery reads /.well-known/openid-configuration unless endpoints are supplied.">
                  <Input
                    value={form.issuer}
                    placeholder={
                      form.type === "google"
                        ? "https://accounts.google.com"
                        : form.type === "microsoft-consumer"
                          ? "https://login.microsoftonline.com/consumers/v2.0"
                          : form.type === "apple"
                            ? "https://appleid.apple.com"
                            : "https://idp.example.gov.uk"
                    }
                    onChange={(event) => setForm({ ...form, issuer: event.currentTarget.value })}
                  />
                </Field>
              )}
              <div className={styles.grid}>
                <Field label="Scopes" hint="Space separated; openid is always required.">
                  <Input
                    value={form.scopes}
                    onChange={(event) => setForm({ ...form, scopes: event.currentTarget.value })}
                  />
                </Field>
                <Field label="Response mode">
                  <Select
                    value={form.responseMode}
                    onChange={(event) =>
                      setForm({ ...form, responseMode: event.currentTarget.value === "form_post" ? "form_post" : "query" })
                    }
                  >
                    <option value="query">Query redirect (standard)</option>
                    <option value="form_post">Form POST (Apple / some providers)</option>
                  </Select>
                </Field>
              </div>
              <details className={styles.advanced}>
                <summary className={styles.summary}>Advanced endpoints (optional overrides)</summary>
                <div className={styles.grid} style={{ marginTop: 12 }}>
                  <Field label="Authorization endpoint">
                    <Input
                      value={form.authorizationEndpoint}
                      onChange={(event) => setForm({ ...form, authorizationEndpoint: event.currentTarget.value })}
                    />
                  </Field>
                  <Field label="Token endpoint">
                    <Input
                      value={form.tokenEndpoint}
                      onChange={(event) => setForm({ ...form, tokenEndpoint: event.currentTarget.value })}
                    />
                  </Field>
                  <Field label="Userinfo endpoint">
                    <Input
                      value={form.userinfoEndpoint}
                      onChange={(event) => setForm({ ...form, userinfoEndpoint: event.currentTarget.value })}
                    />
                  </Field>
                  <Field label="JWKS URI">
                    <Input
                      value={form.jwksUri}
                      onChange={(event) => setForm({ ...form, jwksUri: event.currentTarget.value })}
                    />
                  </Field>
                </div>
              </details>
            </>
          ) : null}
        </form>
      </AdminModal>
    </div>
  );
}
