import { useEffect, useState, type FormEvent } from "react";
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
import {
  AddRegular,
  ArrowClockwiseRegular,
  DeleteRegular,
  EditRegular,
  KeyRegular,
  PlayRegular,
} from "@fluentui/react-icons";
import type {
  AdminActionConnector,
  AdminActionConnectorListResponse,
  AdminConnectorTestResponse,
} from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { useLoader } from "../hooks";
import { EmptyState, ErrorPanel, LoadingPanel, Notice, PageHeader, Panel, LinkButton } from "../components";
import { adminHref } from "../router";
import { AdminModal } from "./AdminModal";
import { DataTable, type DataTableColumn } from "./DataTable";
import { RowActionsMenu } from "./GridActions";
import { consumeOAuth2RedirectNotice, oauth2AuthorizationCodeAuth } from "./oauth2";

interface ConnectorFormState {
  id: string;
  name: string;
  description: string;
  type: AdminActionConnector["type"];
  enabled: boolean;
  aliasesText: string;
  configText: string;
}

const TYPE_LABELS: Record<AdminActionConnector["type"], string> = {
  email: "Email (SMTP)",
  http: "HTTP request",
  submit: "Submit API (synchronous)",
  ldap: "LDAP directory",
};

const CONFIG_HINTS: Record<AdminActionConnector["type"], string> = {
  email:
    'JSON config: { "host": "smtp.example.gov.uk", "port": 587, "starttls": true, "from": "forms@example.gov.uk", "username": "smtp-user", "password": "env:SMTP_PASSWORD" }',
  http:
    'JSON config: { "baseUrl": "https://api.example.gov.uk", "method": "POST", "headers": { "Authorization": "env:API_TOKEN" }, "timeoutMs": 10000 }. For GraphQL set baseUrl to the GraphQL endpoint and add "graphql": { "query": "query ($id: ID!) { item(id: $id) { id name } }", "variables": { "id": "PREVIEW-REF" }, "schema": "type Query { item(id: ID!): Item } type Item { id: ID! name: String }" }; action variables/payload values become GraphQL variables. Action paths must stay relative to baseUrl for HTTP. For SOAP set baseUrl to the SOAP endpoint and add "soap": { "envelope": "<soap:Envelope ...>{{reference}}...{{payload.values.name}}...</soap:Envelope>", "action": "urn:Create", "soapVersion": "1.1", "responsePath": "Body.CreateResponse.CreateResult" } (POST XML; action soap overrides connector soap).',
  submit:
    'JSON config: { "baseUrl": "https://api.example.gov.uk/cases", "method": "POST", "headers": { "Authorization": "env:API_TOKEN" }, "timeoutMs": 15000 }. Runs during submission; map returned fields in the flow action. For GraphQL set baseUrl to the endpoint and add a "graphql" object; responseMapping reads the GraphQL response object (e.g. data.createCase.id). For SOAP set baseUrl to the endpoint and add "soap" with envelope/action/responsePath; responseMapping reads the extracted XML response (e.g. CaseId).',
  ldap:
    'JSON config: { "url": "ldaps://ldap.example.gov.uk:636", "bindDn": "cn=svc,dc=example,dc=gov", "bindPassword": "env:LDAP_PASSWORD", "timeoutMs": 5000 }. Action config: { "operation": "add" | "modify" | "delete", "dn": "uid={{payload.values.uid}},ou=people,dc=example,dc=gov", "attributes": { "objectClass": ["person"], "cn": "{{payload.values.name}}" } } for add, or "changes": [{ "operation": "replace", "attribute": "mail", "values": ["{{payload.values.email}}"] }] for modify.',
};

function defaultConfigText(type: AdminActionConnector["type"]): string {
  if (type === "email") {
    return JSON.stringify(
      {
        host: "smtp.example.gov.uk",
        port: 587,
        starttls: true,
        from: "forms@example.gov.uk",
        password: "env:SMTP_PASSWORD",
      },
      null,
      2,
    );
  }
  if (type === "ldap") {
    return JSON.stringify(
      {
        url: "ldaps://ldap.example.gov.uk:636",
        bindDn: "cn=svc,dc=example,dc=gov",
        bindPassword: "env:LDAP_PASSWORD",
        timeoutMs: 5000,
      },
      null,
      2,
    );
  }
  if (type === "submit") {
    return JSON.stringify(
      {
        baseUrl: "https://api.example.gov.uk/cases",
        method: "POST",
        headers: { Authorization: "env:API_TOKEN" },
        timeoutMs: 15000,
      },
      null,
      2,
    );
  }
  return JSON.stringify(
    {
      baseUrl: "https://api.example.gov.uk",
      method: "POST",
      headers: { Authorization: "env:API_TOKEN" },
      timeoutMs: 10000,
    },
    null,
    2,
  );
}

function defaultActionConfig(type: AdminActionConnector["type"]): string {
  if (type === "email") {
    return JSON.stringify(
      {
        to: "team@example.gov.uk",
        subject: "New submission PREVIEW-REF",
        body: "Submitted by Alex Example",
      },
      null,
      2,
    );
  }
  if (type === "ldap") {
    return JSON.stringify(
      {
        operation: "modify",
        dn: "uid={{payload.values.uid}},ou=people,dc=example,dc=gov",
        changes: [
          {
            operation: "replace",
            attribute: "mail",
            values: ["{{payload.values.email}}"],
          },
        ],
      },
      null,
      2,
    );
  }
  return JSON.stringify(
    {
      path: "/submit",
      method: "POST",
      payloadFields: {
        reference: "reference",
        fullName: "Alex Example",
      },
    },
    null,
    2,
  );
}

function slugify(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || "connector";
}

function emptyForm(type: AdminActionConnector["type"] = "http"): ConnectorFormState {
  return {
    id: "",
    name: "",
    description: "",
    type,
    enabled: true,
    aliasesText: "",
    configText: defaultConfigText(type),
  };
}

function splitAliases(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[,\n]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

function parseJsonObject(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  if (!trimmed) return {};
  const parsed: unknown = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Enter a JSON object.");
  }
  return parsed as Record<string, unknown>;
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
    overflowWrap: "anywhere",
  },
  unmappedList: {
    maxHeight: "300px",
    overflowY: "auto",
    paddingRight: "4px",
  },
  unmappedRow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    padding: "8px 0",
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    ":last-child": { borderBottom: "none" },
  },
  testPanel: {
    display: "flex",
    flexDirection: "column",
    rowGap: "10px",
  },
  preview: {
    margin: 0,
    padding: "10px 12px",
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground3,
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    maxHeight: "280px",
    overflowY: "auto",
  },
});

export function AdminConnectors({ basePath }: { basePath: string }) {
  const styles = useStyles();
  const { data, loading, error, reload } = useLoader<AdminActionConnectorListResponse>(
    () => adminApi<AdminActionConnectorListResponse>(basePath, "/connectors"),
    [basePath],
  );
  const [editing, setEditing] = useState<AdminActionConnector | "new" | null>(null);
  const [form, setForm] = useState<ConnectorFormState>(() => emptyForm());
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [testConnector, setTestConnector] = useState<AdminActionConnector | null>(null);
  const [testActionText, setTestActionText] = useState("{}");
  const [testSampleText, setTestSampleText] = useState(
    '{\n  "reference": "PREVIEW-REF",\n  "values": { "fullName": "Alex Example" }\n}',
  );
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);

  useEffect(() => {
    const redirectNotice = consumeOAuth2RedirectNotice();
    if (!redirectNotice) return;
    if (redirectNotice.intent === "success") setNotice(redirectNotice.message);
    else setActionError(redirectNotice.message);
  }, []);

  const connectOAuth2 = async (connector: AdminActionConnector): Promise<void> => {
    setActionError(null);
    setNotice(null);
    try {
      const result = await adminApi<{ authorizationUrl: string }>(basePath, "/oauth2/authorize", {
        method: "POST",
        json: { resourceType: "connector", resourceId: connector.id },
      });
      window.location.assign(result.authorizationUrl);
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    }
  };

  const disconnectOAuth2 = async (connector: AdminActionConnector): Promise<void> => {
    setActionError(null);
    setNotice(null);
    try {
      const result = await adminApi<{ ok: boolean; removed: boolean }>(basePath, "/oauth2/disconnect", {
        method: "POST",
        json: { resourceType: "connector", resourceId: connector.id },
      });
      setNotice(
        result.removed
          ? `Disconnected OAuth2 for "${connector.name}".`
          : `No stored OAuth2 connection was found for "${connector.name}".`,
      );
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    }
  };

  const openNew = (extra?: { name?: string; alias?: string }): void => {
    const next = emptyForm("http");
    if (extra?.name || extra?.alias) {
      const label = extra.name ?? extra.alias ?? "";
      next.name = label;
      next.id = slugify(label);
      if (extra.alias) next.aliasesText = extra.alias;
    }
    setForm(next);
    setFormError(null);
    setEditing("new");
  };

  const openEdit = (connector: AdminActionConnector): void => {
    setForm({
      id: connector.id,
      name: connector.name,
      description: connector.description ?? "",
      type: connector.type,
      enabled: connector.enabled,
      aliasesText: connector.aliases.join(", "),
      configText: JSON.stringify(connector.config, null, 2),
    });
    setFormError(null);
    setEditing(connector);
  };

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!editing || saving) return;
    setSaving(true);
    setFormError(null);
    try {
      const isNew = editing === "new";
      const id = isNew ? form.id.trim() || slugify(form.name) : editing.id;
      let config: Record<string, unknown>;
      try {
        config = parseJsonObject(form.configText);
      } catch (reason: unknown) {
        throw new Error(`Configuration JSON: ${reason instanceof Error ? reason.message : String(reason)}`);
      }
      await adminApi(basePath, `/connectors/${encodeURIComponent(id)}`, {
        method: "PUT",
        json: {
          name: form.name,
          description: form.description,
          type: form.type,
          enabled: form.enabled,
          aliases: splitAliases(form.aliasesText),
          config,
        },
      });
      setEditing(null);
      setNotice(`Saved connector "${form.name}".`);
      reload();
    } catch (reason: unknown) {
      setFormError(getErrorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (connector: AdminActionConnector): Promise<void> => {
    if (!window.confirm(`Delete the connector "${connector.name}"?`)) return;
    setActionError(null);
    setNotice(null);
    try {
      await adminApi(basePath, `/connectors/${encodeURIComponent(connector.id)}`, { method: "DELETE" });
      setNotice(`Deleted connector "${connector.name}".`);
      reload();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    }
  };

  const openTest = (connector: AdminActionConnector): void => {
    setTestConnector(connector);
    setTestActionText(
      JSON.stringify(
        {
          type: connector.type === "email" ? "email" : connector.type === "submit" ? "integration" : "webhook",
          title: "Dry-run action",
          config: JSON.parse(defaultActionConfig(connector.type)) as Record<string, unknown>,
          valueModes: {},
        },
        null,
        2,
      ),
    );
    setTestSampleText(
      '{\n  "reference": "PREVIEW-REF",\n  "values": { "fullName": "Alex Example" }\n}',
    );
    setTestError(null);
    setTestResult(null);
  };

  const runTest = async (): Promise<void> => {
    if (!testConnector || testing) return;
    setTesting(true);
    setTestError(null);
    setTestResult(null);
    try {
      let action: Record<string, unknown>;
      let sample: Record<string, unknown>;
      try {
        action = parseJsonObject(testActionText);
      } catch (reason: unknown) {
        throw new Error(`Action JSON: ${reason instanceof Error ? reason.message : String(reason)}`);
      }
      try {
        sample = parseJsonObject(testSampleText);
      } catch (reason: unknown) {
        throw new Error(`Sample values JSON: ${reason instanceof Error ? reason.message : String(reason)}`);
      }
      const response = await adminApi<AdminConnectorTestResponse>(
        basePath,
        `/connectors/${encodeURIComponent(testConnector.id)}/test`,
        { method: "POST", json: { action, sample } },
      );
      setTestResult(JSON.stringify(response.preview, null, 2));
    } catch (reason: unknown) {
      setTestError(getErrorMessage(reason));
    } finally {
      setTesting(false);
    }
  };

  const columns: DataTableColumn<AdminActionConnector>[] = [
    {
      id: "connector",
      header: "Connector",
      render: (connector) => (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text weight="semibold">{connector.name}</Text>
            <Badge appearance="tint" color="informative" size="small">
              {TYPE_LABELS[connector.type] ?? connector.type}
            </Badge>
          </div>
          <div className={styles.mono}>{connector.id}</div>
          {connector.description ? <div className={styles.subtle}>{connector.description}</div> : null}
        </>
      ),
    },
    {
      id: "status",
      header: "Status",
      render: (connector) => (
        <Badge appearance="tint" color={connector.enabled ? "success" : "subtle"} size="small">
          {connector.enabled ? "Enabled" : "Disabled"}
        </Badge>
      ),
    },
    {
      id: "aliases",
      header: "Aliases",
      render: (connector) =>
        connector.aliases.length > 0 ? (
          <div className={styles.badges}>
            {connector.aliases.map((alias) => (
              <Badge key={alias} appearance="outline" size="small">
                {alias}
              </Badge>
            ))}
          </div>
        ) : (
          <span className={styles.subtle}>None</span>
        ),
    },
    {
      id: "usedBy",
      header: "Used by",
      render: (connector) =>
        connector.usedBy.length > 0 ? (
          <Text size={200}>{connector.usedBy.join(", ")}</Text>
        ) : (
          <span className={styles.subtle}>Not referenced</span>
        ),
    },
    {
      id: "actions",
      header: <span className="cf-visually-hidden">Actions</span>,
      render: (connector) => (
        <RowActionsMenu
          label={connector.name}
          actions={[
            { id: "edit", label: "Edit connector", icon: <EditRegular />, onSelect: () => openEdit(connector) },
            { id: "test", label: "Dry-run connector", icon: <PlayRegular />, onSelect: () => openTest(connector) },
            {
              id: "oauth2-connect",
              label: "Connect OAuth2",
              icon: <KeyRegular />,
              onSelect: () => void connectOAuth2(connector),
              hidden: !oauth2AuthorizationCodeAuth(connector.config),
            },
            {
              id: "oauth2-disconnect",
              label: "Disconnect OAuth2",
              icon: <DeleteRegular />,
              onSelect: () => void disconnectOAuth2(connector),
              hidden: !oauth2AuthorizationCodeAuth(connector.config),
            },
            {
              id: "delete",
              label: "Delete connector",
              icon: <DeleteRegular />,
              onSelect: () => void remove(connector),
              danger: true,
              disabled: connector.usedBy.length > 0,
            },
          ]}
        />
      ),
    },
  ];

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Connectors"
        description="Action connectors for flow actions: SMTP email, HTTP webhooks/APIs and synchronous submit APIs. Flow actions reference connectors by ID and supply Crown Expression config per action. Configure an oauth2 authorization_code auth profile in the connector config, then use Connect OAuth2 to grant access."
        actions={
          <Toolbar aria-label="Connector actions">
            <ToolbarButton icon={<ArrowClockwiseRegular />} onClick={reload} disabled={loading}>
              Refresh
            </ToolbarButton>
            <Button appearance="primary" icon={<AddRegular />} onClick={() => openNew()}>
              Add connector
            </Button>
          </Toolbar>
        }
      />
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
      {loading && !data ? <LoadingPanel label="Loading connectors." /> : null}
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}

      {data && data.unmappedConnectors.length > 0 ? (
        <Panel
          title={`Unmapped or unconfigured flow actions (${data.unmappedConnectors.length})`}
          description="Published forms reference actions that are not yet connected to an enabled connector."
        >
          <div className={styles.unmappedList}>
            {data.unmappedConnectors.map((item, index) => (
              <div key={`${item.formId}-${item.action}-${index}`} className={styles.unmappedRow}>
                <div>
                  <Text weight="semibold">{item.action}</Text>
                  <div className={styles.subtle}>
                    {item.formTitle} ·{" "}
                    {item.connector === "(no connector)" ? (
                      "no connector assigned"
                    ) : (
                      <>
                        connector <code>{item.connector}</code> not found
                      </>
                    )}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {item.connector !== "(no connector)" ? (
                    <Button
                      size="small"
                      appearance="secondary"
                      onClick={() => openNew({ alias: item.connector })}
                    >
                      Create connector
                    </Button>
                  ) : null}
                  <LinkButton
                    href={adminHref(basePath, `/designer?form=${encodeURIComponent(item.formId)}&tab=flow`)}
                    size="small"
                    appearance="secondary"
                  >
                    Open in flow editor
                  </LinkButton>
                </div>
              </div>
            ))}
          </div>
        </Panel>
      ) : null}

      {data && data.connectors.length === 0 ? (
        <Panel>
          <EmptyState title="No action connectors configured">
            Add an SMTP email, HTTP request or synchronous submit connector, then assign it to flow actions.
          </EmptyState>
        </Panel>
      ) : null}
      {data && data.connectors.length > 0 ? (
        <Panel className="cf-panel--flush">
          <DataTable
            ariaLabel="Action connectors"
            rows={data.connectors}
            getRowKey={(connector) => connector.id}
            columns={columns}
            onRowActivate={openEdit}
          />
        </Panel>
      ) : null}

      <AdminModal
        open={editing !== null}
        title={editing === "new" ? "Add connector" : `Edit ${form.name || "connector"}`}
        subtitle="Secrets are stored on the host. Use env:VARIABLE references in config headers or passwords to read environment variables."
        onClose={() => setEditing(null)}
        footer={
          <>
            <Button appearance="secondary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button type="submit" form="action-connector-form" appearance="primary" disabled={saving}>
              {saving ? "Saving." : "Save connector"}
            </Button>
          </>
        }
      >
        <form id="action-connector-form" className={styles.stack} onSubmit={(event) => void submit(event)}>
          {formError ? (
            <Notice intent="error" onDismiss={() => setFormError(null)}>
              {formError}
            </Notice>
          ) : null}
          <div className={styles.grid}>
            <Field label="Connector type">
              <Select
                value={form.type}
                disabled={editing !== "new"}
                onChange={(event) => {
                  const type = event.currentTarget.value as AdminActionConnector["type"];
                  setForm((current) => ({
                    ...current,
                    type,
                    configText:
                      editing === "new" || current.configText.trim() === ""
                        ? defaultConfigText(type)
                        : current.configText,
                  }));
                }}
              >
                {(Object.keys(TYPE_LABELS) as AdminActionConnector["type"][]).map((type) => (
                  <option key={type} value={type}>
                    {TYPE_LABELS[type]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Name">
              <Input
                value={form.name}
                required
                placeholder="e.g. Case management API"
                onChange={(event) => setForm({ ...form, name: event.currentTarget.value })}
              />
            </Field>
          </div>
          {editing === "new" ? (
            <Field
              label="Connector ID (optional)"
              hint="Letters, numbers, dots, hyphens and underscores. Derived from the name if blank; flow actions reference this ID."
            >
              <Input
                value={form.id}
                placeholder="Derived from the name if blank"
                onChange={(event) => setForm({ ...form, id: event.currentTarget.value })}
              />
            </Field>
          ) : (
            <Field label="Connector ID">
              <Input value={form.id} readOnly />
            </Field>
          )}
          <Field label="Description (optional)">
            <Input
              value={form.description}
              onChange={(event) => setForm({ ...form, description: event.currentTarget.value })}
            />
          </Field>
          <Field
            label="Aliases"
            hint="Comma or newline separated alternative IDs that flow actions can reference."
          >
            <Input
              value={form.aliasesText}
              placeholder="e.g. legacyCaseApi"
              onChange={(event) => setForm({ ...form, aliasesText: event.currentTarget.value })}
            />
          </Field>
          <Checkbox
            id="action-connector-enabled"
            checked={form.enabled}
            onChange={(event) => setForm({ ...form, enabled: event.currentTarget.checked })}
            label="Enabled - available to published forms and dry-run previews"
          />
          <Field label="Configuration (JSON)" hint={CONFIG_HINTS[form.type]}>
            <Textarea
              rows={10}
              resize="vertical"
              value={form.configText}
              spellCheck={false}
              onChange={(event) => setForm({ ...form, configText: event.currentTarget.value })}
            />
          </Field>
          {form.type !== "email" ? (
            <Text size={200} className={styles.subtle}>
              Private and loopback hosts are blocked by default. Set {"\"allowPrivate\": true"} only for trusted
              on-premise integrations.
            </Text>
          ) : null}
        </form>
      </AdminModal>

      <AdminModal
        open={testConnector !== null}
        title={`Dry-run ${testConnector?.name ?? "connector"}`}
        subtitle="Renders the request or email without sending it."
        onClose={() => setTestConnector(null)}
        footer={
          <>
            <Button appearance="secondary" onClick={() => setTestConnector(null)}>
              Close
            </Button>
            <Button appearance="primary" disabled={testing} onClick={() => void runTest()}>
              {testing ? "Rendering…" : "Run dry-run"}
            </Button>
          </>
        }
      >
        <div className={styles.testPanel}>
          <Field
            label="Action (JSON)"
            hint="Flow action config with Crown Expression strings rendered against the sample values."
          >
            <Textarea
              rows={10}
              resize="vertical"
              value={testActionText}
              spellCheck={false}
              onChange={(event) => setTestActionText(event.currentTarget.value)}
            />
          </Field>
          <Field label="Sample values (JSON)" hint="Provide reference and values.">
            <Textarea
              rows={5}
              resize="vertical"
              value={testSampleText}
              spellCheck={false}
              onChange={(event) => setTestSampleText(event.currentTarget.value)}
            />
          </Field>
          {testError ? (
            <Notice intent="error" onDismiss={() => setTestError(null)}>
              {testError}
            </Notice>
          ) : null}
          {testResult !== null ? (
            <Field label="Dry-run preview">
              <pre className={styles.preview} aria-label="Dry-run preview">
                {testResult}
              </pre>
            </Field>
          ) : null}
        </div>
      </AdminModal>
    </div>
  );
}
