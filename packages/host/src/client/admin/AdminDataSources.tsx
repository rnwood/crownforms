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
  AdminLookupSource,
  AdminLookupSourceListResponse,
  AdminLookupTestResponse,
  AdminUnmappedLookup,
} from "../../admin-types";
import { adminApi, getErrorMessage } from "../api";
import { buildMockStaticSource } from "../../lookup-mock";
import { createMockLookupDraft, type MockLookupDraft } from "../../lookup-usage";
import { includedMockDrafts, MockLookupSourcesEditor } from "./MockLookupSourcesEditor";
import { useLoader } from "../hooks";
import { EmptyState, ErrorPanel, LoadingPanel, Notice, PageHeader, Panel } from "../components";
import { AdminModal } from "./AdminModal";
import { DataTable, type DataTableColumn } from "./DataTable";
import { RowActionsMenu } from "./GridActions";
import { consumeOAuth2RedirectNotice, oauth2AuthorizationCodeAuth } from "./oauth2";

interface LookupFormState {
  id: string;
  name: string;
  description: string;
  type: AdminLookupSource["type"];
  enabled: boolean;
  aliasesText: string;
  configText: string;
}

const TYPE_LABELS: Record<AdminLookupSource["type"], string> = {
  static: "Static list",
  sqlite: "SQLite query",
  http: "HTTP JSON API",
  ldap: "LDAP directory",
};

const CONFIG_HINTS: Record<AdminLookupSource["type"], string> = {
  static:
    'JSON config: { "rows": [{ "label": "Example", "value": "example", "fields": { "extra": "value" } }] }',
  sqlite:
    'JSON config: { "query": "SELECT code AS value, name AS label FROM table WHERE code = :code", "cacheSeconds": 60 }. Single read-only SELECT/WITH query; use :name bindings for lookup inputs.',
  ldap:
    'JSON config: { "url": "ldaps://ldap.example.gov.uk:636", "bindDn": "cn=svc,ou=services,dc=example,dc=gov,dc=uk", "bindPassword": "env:LDAP_BIND_PASSWORD", "baseDn": "ou=people,dc=example,dc=gov,dc=uk", "filter": "(&(objectClass=person)(cn=*{{inputs.q}}*))", "scope": "sub", "displayAttribute": "displayName", "valueAttribute": "uid", "attributes": ["uid","displayName"], "timeoutMs": 5000, "tls": { "caPath": "/etc/ssl/certs/ca.pem", "rejectUnauthorized": true } }. Filter values are RFC 4515 escaped; bindPassword/bindDn/TLS material support env:VAR and file paths; use startTls: true with ldap:// URLs.',
  http:
    'JSON config: { "url": "https://api.example.gov.uk/items", "method": "GET", "headers": { "Authorization": "env:API_TOKEN" }, "responsePath": "results", "timeoutMs": 5000, "cacheSeconds": 60 }. Use env:VAR for secrets. For GraphQL add "graphql": { "query": "query ($q: String!) { search(q: $q) { id label } }", "variables": { "q": "{{inputs.q}}" }, "responsePath": "items", "schema": "type Query { search(q: String!): [Item!]! } type Item { id: ID! label: String }" } (POST JSON with query/variables; responsePath is relative to data). For OData add "odata": { "entitySet": "Customers", "query": { "$select": "id,name", "$top": "20", "$orderby": "name asc" }, "filters": [{ "field": "name", "operator": "contains", "value": "{{inputs.q}}" }], "followNextLink": true, "maxPages": 3 } (GET; values are quoted/escaped, rows come from value/d.results/value or responsePath, next links must stay same-origin). For SOAP add "soap": { "envelope": "<soap:Envelope xmlns:soap=\\"http://schemas.xmlsoap.org/soap/envelope/\\"><soap:Body><Get>{{inputs.q}}</Get></soap:Body></soap:Envelope>", "action": "urn:Get", "soapVersion": "1.1", "responsePath": "Envelope.Body.GetResponse.GetResult" } (POST XML with escaped templates and SOAP fault detection).',
};

function defaultConfigText(type: AdminLookupSource["type"]): string {
  if (type === "sqlite") {
    return JSON.stringify({ query: "SELECT code AS value, name AS label FROM reference WHERE code = :code" }, null, 2);
  }
  if (type === "ldap") {
    return JSON.stringify(
      {
        url: "ldaps://ldap.example.gov.uk:636",
        bindDn: "cn=service,ou=services,dc=example,dc=gov,dc=uk",
        bindPassword: "env:LDAP_BIND_PASSWORD",
        baseDn: "ou=people,dc=example,dc=gov,dc=uk",
        filter: "(&(objectClass=person)(cn=*{{inputs.q}}*))",
        scope: "sub",
        displayAttribute: "displayName",
        valueAttribute: "uid",
        timeoutMs: 5000,
      },
      null,
      2,
    );
  }
  if (type === "http") {
    return JSON.stringify(
      { url: "https://api.example.gov.uk/items", method: "GET", responsePath: "results", timeoutMs: 5000 },
      null,
      2,
    );
  }
  return JSON.stringify(
    { rows: [{ label: "Example choice", value: "example", fields: { extra: "value" } }] },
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
  return slug || "lookup";
}

function emptyForm(type: AdminLookupSource["type"] = "static"): LookupFormState {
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

function parseConfig(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  if (!trimmed) return {};
  const parsed: unknown = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Configuration must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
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
    maxHeight: "260px",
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
  choiceList: {
    margin: 0,
    paddingLeft: "18px",
    fontSize: tokens.fontSizeBase200,
    maxHeight: "220px",
    overflowY: "auto",
  },
  testPanel: {
    display: "flex",
    flexDirection: "column",
    rowGap: "10px",
  },
});

export function AdminDataSources({ basePath }: { basePath: string }) {
  const styles = useStyles();
  const { data, loading, error, reload } = useLoader<AdminLookupSourceListResponse>(
    () => adminApi<AdminLookupSourceListResponse>(basePath, "/lookups"),
    [basePath],
  );
  const [editing, setEditing] = useState<AdminLookupSource | "new" | null>(null);
  const [form, setForm] = useState<LookupFormState>(() => emptyForm());
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [mappingAlias, setMappingAlias] = useState<string | null>(null);
  const [mappingSourceId, setMappingSourceId] = useState("");
  const [testSource, setTestSource] = useState<AdminLookupSource | null>(null);
  const [testInputsText, setTestInputsText] = useState("{}");
  const [testLookupText, setTestLookupText] = useState('{\n  "limit": 20\n}');
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<AdminLookupTestResponse["choices"] | null>(null);
  const [mockDrafts, setMockDrafts] = useState<MockLookupDraft[] | null>(null);
  const [mockSaving, setMockSaving] = useState(false);
  const [mockError, setMockError] = useState<string | null>(null);

  useEffect(() => {
    const redirectNotice = consumeOAuth2RedirectNotice();
    if (!redirectNotice) return;
    if (redirectNotice.intent === "success") setNotice(redirectNotice.message);
    else setActionError(redirectNotice.message);
  }, []);

  const connectOAuth2 = async (source: AdminLookupSource): Promise<void> => {
    setActionError(null);
    setNotice(null);
    try {
      const result = await adminApi<{ authorizationUrl: string }>(basePath, "/oauth2/authorize", {
        method: "POST",
        json: { resourceType: "lookup", resourceId: source.id },
      });
      window.location.assign(result.authorizationUrl);
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    }
  };

  const disconnectOAuth2 = async (source: AdminLookupSource): Promise<void> => {
    setActionError(null);
    setNotice(null);
    try {
      const result = await adminApi<{ ok: boolean; removed: boolean }>(basePath, "/oauth2/disconnect", {
        method: "POST",
        json: { resourceType: "lookup", resourceId: source.id },
      });
      setNotice(
        result.removed
          ? `Disconnected OAuth2 for "${source.name}".`
          : `No stored OAuth2 connection was found for "${source.name}".`,
      );
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    }
  };

  const openNew = (extra?: { name?: string; alias?: string }): void => {
    const next = emptyForm("static");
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

  const openMockSources = (infos: AdminUnmappedLookup[]): void => {
    const existingIds = (data?.sources ?? []).map((source) => source.id);
    const drafts = infos.map((info) => {
      const draft = createMockLookupDraft(info, existingIds);
      existingIds.push(draft.id);
      return draft;
    });
    setMockError(null);
    setMockDrafts(drafts);
  };

  const createMockSources = async (): Promise<void> => {
    if (!mockDrafts || mockSaving) return;
    const selected = includedMockDrafts(mockDrafts);
    if (selected.length === 0) return;
    setMockSaving(true);
    setMockError(null);
    try {
      for (const draft of selected) {
        const input = buildMockStaticSource(draft);
        await adminApi(basePath, `/lookups/${encodeURIComponent(input.id)}`, {
          method: "PUT",
          json: input,
        });
      }
      setMockDrafts(null);
      setNotice(`Created ${selected.length} mock static data source${selected.length === 1 ? "" : "s"}.`);
      reload();
    } catch (reason: unknown) {
      setMockError(getErrorMessage(reason));
    } finally {
      setMockSaving(false);
    }
  };

  const openEdit = (source: AdminLookupSource): void => {
    setForm({
      id: source.id,
      name: source.name,
      description: source.description ?? "",
      type: source.type,
      enabled: source.enabled,
      aliasesText: source.aliases.join(", "),
      configText: JSON.stringify(source.config, null, 2),
    });
    setFormError(null);
    setEditing(source);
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
        config = parseConfig(form.configText);
      } catch (reason: unknown) {
        throw new Error(`Configuration JSON: ${reason instanceof Error ? reason.message : String(reason)}`);
      }
      await adminApi(basePath, `/lookups/${encodeURIComponent(id)}`, {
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
      setNotice(`Saved data source "${form.name}".`);
      reload();
    } catch (reason: unknown) {
      setFormError(getErrorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (source: AdminLookupSource): Promise<void> => {
    if (!window.confirm(`Delete the data source "${source.name}"?`)) return;
    setActionError(null);
    setNotice(null);
    try {
      await adminApi(basePath, `/lookups/${encodeURIComponent(source.id)}`, { method: "DELETE" });
      setNotice(`Deleted data source "${source.name}".`);
      reload();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    }
  };

  const mapAlias = async (): Promise<void> => {
    if (!mappingAlias || !data) return;
    const source = data.sources.find((candidate) => candidate.id === mappingSourceId);
    if (!source) return;
    setActionError(null);
    setNotice(null);
    try {
      await adminApi(basePath, `/lookups/${encodeURIComponent(source.id)}`, {
        method: "PUT",
        json: {
          name: source.name,
          description: source.description ?? "",
          type: source.type,
          enabled: source.enabled,
          aliases: [...source.aliases, mappingAlias],
          config: source.config,
        },
      });
      setNotice(`Mapped lookup "${mappingAlias}" to data source "${source.name}".`);
      setMappingAlias(null);
      reload();
    } catch (reason: unknown) {
      setActionError(getErrorMessage(reason));
    }
  };

  const openTest = (source: AdminLookupSource): void => {
    setTestSource(source);
    setTestInputsText("{}");
    setTestLookupText(JSON.stringify({ limit: 20 }, null, 2));
    setTestError(null);
    setTestResult(null);
  };

  const runTest = async (): Promise<void> => {
    if (!testSource || testing) return;
    setTesting(true);
    setTestError(null);
    setTestResult(null);
    try {
      let inputs: Record<string, unknown>;
      let lookup: Record<string, unknown>;
      try {
        inputs = parseJsonObject(testInputsText);
      } catch (reason: unknown) {
        throw new Error(`Inputs JSON: ${reason instanceof Error ? reason.message : String(reason)}`);
      }
      try {
        lookup = parseJsonObject(testLookupText);
      } catch (reason: unknown) {
        throw new Error(`Lookup options JSON: ${reason instanceof Error ? reason.message : String(reason)}`);
      }
      const response = await adminApi<AdminLookupTestResponse>(
        basePath,
        `/lookups/${encodeURIComponent(testSource.id)}/test`,
        { method: "POST", json: { inputs, lookup } },
      );
      setTestResult(response.choices);
    } catch (reason: unknown) {
      setTestError(getErrorMessage(reason));
    } finally {
      setTesting(false);
    }
  };

  const columns: DataTableColumn<AdminLookupSource>[] = [
    {
      id: "source",
      header: "Data source",
      render: (source) => (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text weight="semibold">{source.name}</Text>
            <Badge appearance="tint" color="informative" size="small">
              {TYPE_LABELS[source.type] ?? source.type}
            </Badge>
          </div>
          <div className={styles.mono}>{source.id}</div>
          {source.description ? <div className={styles.subtle}>{source.description}</div> : null}
        </>
      ),
    },
    {
      id: "status",
      header: "Status",
      render: (source) => (
        <Badge appearance="tint" color={source.enabled ? "success" : "subtle"} size="small">
          {source.enabled ? "Enabled" : "Disabled"}
        </Badge>
      ),
    },
    {
      id: "aliases",
      header: "Aliases",
      render: (source) =>
        source.aliases.length > 0 ? (
          <div className={styles.badges}>
            {source.aliases.map((alias) => (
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
      render: (source) =>
        source.usedBy.length > 0 ? (
          <Text size={200}>{source.usedBy.join(", ")}</Text>
        ) : (
          <span className={styles.subtle}>Not referenced</span>
        ),
    },
    {
      id: "actions",
      header: <span className="cf-visually-hidden">Actions</span>,
      render: (source) => (
        <RowActionsMenu
          label={source.name}
          actions={[
            { id: "edit", label: "Edit data source", icon: <EditRegular />, onSelect: () => openEdit(source) },
            { id: "test", label: "Test data source", icon: <PlayRegular />, onSelect: () => openTest(source) },
            {
              id: "oauth2-connect",
              label: "Connect OAuth2",
              icon: <KeyRegular />,
              onSelect: () => void connectOAuth2(source),
              hidden: !oauth2AuthorizationCodeAuth(source.config),
            },
            {
              id: "oauth2-disconnect",
              label: "Disconnect OAuth2",
              icon: <DeleteRegular />,
              onSelect: () => void disconnectOAuth2(source),
              hidden: !oauth2AuthorizationCodeAuth(source.config),
            },
            {
              id: "delete",
              label: "Delete data source",
              icon: <DeleteRegular />,
              onSelect: () => void remove(source),
              danger: true,
              disabled: source.usedBy.length > 0,
            },
          ]}
        />
      ),
    },
  ];

  const unmappedLookups: AdminUnmappedLookup[] =
    data?.unmappedLookups ??
    (data?.unmappedAliases ?? []).map((source) => ({
      source,
      forms: [],
      fields: [],
      propertyNames: [],
    }));

  return (
    <div className="cf-admin-page">
      <PageHeader
        title="Data sources"
        description="Host lookup catalogues used by lookup fields in forms. Configure static lists, read-only SQLite queries or HTTP JSON APIs, map imported lookup IDs as aliases and test inputs. Configure an oauth2 authorization_code auth profile in an HTTP source, then use Connect OAuth2 to grant access."
        actions={
          <Toolbar aria-label="Data source actions">
            <ToolbarButton icon={<ArrowClockwiseRegular />} onClick={reload} disabled={loading}>
              Refresh
            </ToolbarButton>
            <Button appearance="primary" icon={<AddRegular />} onClick={() => openNew()}>
              Add data source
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
      {loading && !data ? <LoadingPanel label="Loading data sources." /> : null}
      {error ? <ErrorPanel message={error} onRetry={reload} /> : null}

      {data && unmappedLookups.length > 0 ? (
        <Panel
          title={`Unmapped imported lookups (${unmappedLookups.length})`}
          description="Published forms reference these lookup IDs, but no data source or alias matches them yet. Generate editable mock static rows from the referenced field and property names."
          actions={
            <Button
              size="small"
              appearance="primary"
              onClick={() => openMockSources(unmappedLookups)}
            >
              Create mock sources
            </Button>
          }
        >
          <div className={styles.unmappedList}>
            {unmappedLookups.map((info) => (
              <div key={info.source} className={styles.unmappedRow}>
                <div>
                  <code className={styles.mono}>{info.source}</code>
                  {info.fields.length > 0 ? (
                    <div className={styles.subtle}>
                      Used by:{" "}
                      {[...new Set(info.fields.map((field) => field.label || field.key))]
                        .slice(0, 6)
                        .join(", ")}
                    </div>
                  ) : null}
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {data.sources.length > 0 ? (
                    <Button
                      size="small"
                      appearance="secondary"
                      onClick={() => {
                        setMappingAlias(info.source);
                        setMappingSourceId(data.sources[0]?.id ?? "");
                      }}
                    >
                      Map to existing
                    </Button>
                  ) : null}
                  <Button size="small" appearance="primary" onClick={() => openMockSources([info])}>
                    Create mock source
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Panel>
      ) : null}

      {data && data.sources.length === 0 ? (
        <Panel>
          <EmptyState title="No data sources configured">
            Add a static list or connect an SQLite or HTTP lookup source. Imported lookup IDs can be mapped as aliases.
          </EmptyState>
        </Panel>
      ) : null}
      {data && data.sources.length > 0 ? (
        <Panel className="cf-panel--flush">
          <DataTable
            ariaLabel="Lookup data sources"
            rows={data.sources}
            getRowKey={(source) => source.id}
            columns={columns}
            onRowActivate={openEdit}
          />
        </Panel>
      ) : null}

      <AdminModal
        open={editing !== null}
        title={editing === "new" ? "Add data source" : `Edit ${form.name || "data source"}`}
        subtitle="Lookup sources are evaluated on the server. Secrets in headers should use env:VARIABLE references."
        onClose={() => setEditing(null)}
        footer={
          <>
            <Button appearance="secondary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button type="submit" form="lookup-source-form" appearance="primary" disabled={saving}>
              {saving ? "Saving." : "Save data source"}
            </Button>
          </>
        }
      >
        <form id="lookup-source-form" className={styles.stack} onSubmit={(event) => void submit(event)}>
          {formError ? (
            <Notice intent="error" onDismiss={() => setFormError(null)}>
              {formError}
            </Notice>
          ) : null}
          <div className={styles.grid}>
            <Field label="Data source type">
              <Select
                value={form.type}
                disabled={editing !== "new"}
                onChange={(event) => {
                  const type = event.currentTarget.value as AdminLookupSource["type"];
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
                {(Object.keys(TYPE_LABELS) as AdminLookupSource["type"][]).map((type) => (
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
                placeholder="e.g. Office locations"
                onChange={(event) => setForm({ ...form, name: event.currentTarget.value })}
              />
            </Field>
          </div>
          {editing === "new" ? (
            <Field
              label="Data source ID (optional)"
              hint="Letters, numbers, dots, hyphens and underscores. Derived from the name if blank; forms reference this ID."
            >
              <Input
                value={form.id}
                placeholder="Derived from the name if blank"
                onChange={(event) => setForm({ ...form, id: event.currentTarget.value })}
              />
            </Field>
          ) : (
            <Field label="Data source ID">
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
            label="Imported lookup IDs / aliases"
            hint="Comma or newline separated legacy Service Designer lookup IDs that resolve to this source."
          >
            <Input
              value={form.aliasesText}
              placeholder="e.g. serviceDeskLookup, offices_v2"
              onChange={(event) => setForm({ ...form, aliasesText: event.currentTarget.value })}
            />
          </Field>
          <Checkbox
            id="lookup-source-enabled"
            checked={form.enabled}
            onChange={(event) => setForm({ ...form, enabled: event.currentTarget.checked })}
            label="Enabled - available to published forms and lookup tests"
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
          {form.type === "http" ? (
            <Text size={200} className={styles.subtle}>
              Private and loopback hosts are blocked by default. Set {"\"allowPrivate\": true"} only for trusted
              on-premise integrations.
            </Text>
          ) : null}
        </form>
      </AdminModal>

      <AdminModal
        open={mockDrafts !== null}
        title="Create mock static sources"
        subtitle="Review the suggested property names and types. Generated rows are saved as editable static lookup data."
        onClose={() => {
          if (!mockSaving) setMockDrafts(null);
        }}
        footer={
          <>
            <Button appearance="secondary" disabled={mockSaving} onClick={() => setMockDrafts(null)}>
              Cancel
            </Button>
            <Button
              appearance="primary"
              disabled={mockSaving || includedMockDrafts(mockDrafts ?? []).length === 0}
              onClick={() => void createMockSources()}
            >
              {mockSaving ? "Creating." : "Create mock data sources"}
            </Button>
          </>
        }
      >
        <div className={styles.stack}>
          {mockError ? (
            <Notice intent="error" onDismiss={() => setMockError(null)}>
              {mockError}
            </Notice>
          ) : null}
          {mockDrafts ? <MockLookupSourcesEditor drafts={mockDrafts} onChange={setMockDrafts} disabled={mockSaving} /> : null}
        </div>
      </AdminModal>

      <AdminModal
        open={mappingAlias !== null}
        title={`Map lookup "${mappingAlias ?? ""}"`}
        subtitle="Add the imported lookup ID as an alias of an existing data source."
        onClose={() => setMappingAlias(null)}
        footer={
          <>
            <Button appearance="secondary" onClick={() => setMappingAlias(null)}>
              Cancel
            </Button>
            <Button appearance="primary" disabled={!mappingSourceId} onClick={() => void mapAlias()}>
              Map alias
            </Button>
          </>
        }
      >
        <div className={styles.stack}>
          <Field label="Existing data source">
            <Select
              value={mappingSourceId}
              onChange={(event) => setMappingSourceId(event.currentTarget.value)}
            >
              {(data?.sources ?? []).map((source) => (
                <option key={source.id} value={source.id}>
                  {source.name} ({source.id})
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </AdminModal>

      <AdminModal
        open={testSource !== null}
        title={`Test ${testSource?.name ?? "data source"}`}
        subtitle="Runs the lookup on the server with sample input values and lookup options."
        onClose={() => setTestSource(null)}
        footer={
          <>
            <Button appearance="secondary" onClick={() => setTestSource(null)}>
              Close
            </Button>
            <Button appearance="primary" disabled={testing} onClick={() => void runTest()}>
              {testing ? "Running…" : "Run test"}
            </Button>
          </>
        }
      >
        <div className={styles.testPanel}>
          <Field label="Inputs (JSON)" hint="Values passed to SQLite :bindings or HTTP query/body parameters.">
            <Textarea
              rows={4}
              resize="vertical"
              value={testInputsText}
              spellCheck={false}
              onChange={(event) => setTestInputsText(event.currentTarget.value)}
            />
          </Field>
          <Field
            label="Lookup options (JSON)"
            hint="Optional displayField, valueField, limit and cacheSeconds overrides."
          >
            <Textarea
              rows={3}
              resize="vertical"
              value={testLookupText}
              spellCheck={false}
              onChange={(event) => setTestLookupText(event.currentTarget.value)}
            />
          </Field>
          {testError ? (
            <Notice intent="error" onDismiss={() => setTestError(null)}>
              {testError}
            </Notice>
          ) : null}
          {testResult ? (
            testResult.length === 0 ? (
              <Text>No choices returned.</Text>
            ) : (
              <>
                <Text weight="semibold" size={300}>
                  {testResult.length} choice{testResult.length === 1 ? "" : "s"}
                </Text>
                <ul className={styles.choiceList} aria-label="Lookup test results">
                  {testResult.slice(0, 100).map((choice, index) => (
                    <li key={`${choice.value}-${index}`}>
                      <code>{choice.value}</code> — {choice.label}
                      {choice.fields && Object.keys(choice.fields).length > 0 ? (
                        <span className={styles.subtle}> ({Object.keys(choice.fields).join(", ")})</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </>
            )
          ) : null}
        </div>
      </AdminModal>
    </div>
  );
}
