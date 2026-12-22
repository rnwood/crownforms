import { useState, type FormEvent } from "react";
import {
  Badge,
  Button,
  Checkbox,
  Field,
  Input,
  Select,
  Text,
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
}

const TYPE_LABELS: Record<string, string> = {
  fake: "Fake development login",
  oidc: "OpenID Connect (generic)",
  google: "Google",
  "microsoft-consumer": "Microsoft consumer accounts",
  "entra-id": "Microsoft Entra ID",
  apple: "Apple",
};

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

  const isFake = form.type === "fake";

  const openNew = (): void => {
    setForm(emptyForm());
    setFormError(null);
    setEditing("new");
  };

  const openEdit = (provider: AdminIdentityProvider): void => {
    setForm({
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
    });
    setFormError(null);
    setEditing(provider);
  };

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!editing || saving) return;
    setSaving(true);
    setFormError(null);
    try {
      const isNew = editing === "new";
      const body = {
        ...(isNew && form.id.trim() ? { id: form.id.trim() } : {}),
        type: form.type,
        label: form.label,
        enabled: form.enabled,
        ...(isFake
          ? {}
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
            Add an OpenID Connect provider or enable the fake development provider.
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
        subtitle="OIDC providers use discovery from the issuer unless explicit endpoints are supplied. Client secrets are stored write-only and never returned by the API."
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
              hint="Lowercase letters, numbers and hyphens. Derived from the label if blank; add multiple Google or OIDC providers with distinct IDs."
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

          {!isFake ? (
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
