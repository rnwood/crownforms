import { useEffect, useRef, useState } from "react";
import { Button, Field, Input, Select, Text, Textarea } from "@fluentui/react-components";
import {
  AddRegular,
  ArrowDownRegular,
  ArrowUpRegular,
  DeleteRegular,
  FormRegular,
  PlayRegular,
} from "@fluentui/react-icons";
import type { FormAction, FormFlow, FormStage } from "@crownforms/core";
import {
  ExpressionEditor,
  ValueOrExpressionField,
  addFlowAction,
  addFlowBranch,
  addFlowRoute,
  moveFlowBranch,
  moveFlowRoute,
  patchFlowAction,
  patchFlowBranch,
  patchFlowRoute,
  patchFlowStage,
  removeFlowAction,
  removeFlowBranch,
  removeFlowRoute,
  removeFlowStage,
  setFlowStart,
  type FormulaToken,
  type PropertyValueMode,
} from "@crownforms/designer";
import type { AdminActionConnector } from "../../../admin-types";
import { adminApi, getErrorMessage } from "../../api";
import { AdminModal } from "../AdminModal";
import { ACTION_TYPES, STAGE_TYPE_LABELS } from "./model";

function JsonConfigField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: Record<string, unknown> | undefined;
  onChange: (value: Record<string, unknown> | undefined) => void;
}) {
  const [text, setText] = useState(() => (value ? JSON.stringify(value, null, 2) : "{}"));
  const [error, setError] = useState<string | null>(null);
  return (
    <Field label={label} validationMessage={error ?? undefined} validationState={error ? "error" : "none"}>
      <Textarea
        value={text}
        resize="vertical"
        rows={3}
        onChange={(event) => {
          setText(event.currentTarget.value);
          setError(null);
        }}
        onBlur={() => {
          const trimmed = text.trim();
          if (!trimmed) {
            setError(null);
            onChange(undefined);
            return;
          }
          try {
            const parsed: unknown = JSON.parse(trimmed);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
              setError('Enter a JSON object, for example {"url": "https://example.gov.uk"}.');
              return;
            }
            setError(null);
            onChange(parsed as Record<string, unknown>);
          } catch (reason: unknown) {
            setError(reason instanceof Error ? reason.message : "Invalid JSON.");
          }
        }}
      />
    </Field>
  );
}

interface MapRow {
  id: string;
  key: string;
  value: string;
  mode: PropertyValueMode;
}

function MapRowsField({
  label,
  record,
  modes,
  modePrefix,
  onChange,
  keyPlaceholder,
  valuePlaceholder,
  addLabel,
  removeLabel,
  tokens,
  expressionValues,
}: {
  label: string;
  record: Record<string, unknown> | undefined;
  modes?: Record<string, "static" | "expression">;
  modePrefix?: string;
  onChange: (next: Record<string, string>, nextModes?: Record<string, "static" | "expression">) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  addLabel: string;
  removeLabel: string;
  tokens: FormulaToken[];
  expressionValues: boolean;
}) {
  const modeKey = (key: string): string => (modePrefix ? `${modePrefix}.${key}` : key);
  const toRows = (input: Record<string, unknown> | undefined, inputModes: Record<string, "static" | "expression"> | undefined): MapRow[] =>
    Object.entries(input ?? {}).map(([key, value], index) => ({
      id: `${key}-${index}`,
      key,
      value: typeof value === "string" ? value : value === undefined || value === null ? "" : JSON.stringify(value),
      mode: inputModes?.[modeKey(key)] === "expression" ? "expression" : "static",
    }));
  const [rows, setRows] = useState<MapRow[]>(() => toRows(record, modes));
  const lastEmitted = useRef(JSON.stringify({ record: record ?? {}, modes: modes ?? {} }));
  const counter = useRef(rows.length);

  useEffect(() => {
    const serialized = JSON.stringify({ record: record ?? {}, modes: modes ?? {} });
    if (serialized === lastEmitted.current) return;
    lastEmitted.current = serialized;
    setRows(toRows(record, modes));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record, modes]);

  const commit = (nextRows: MapRow[]): void => {
    setRows(nextRows);
    const output: Record<string, string> = {};
    const nextModes: Record<string, "static" | "expression"> = { ...(modes ?? {}) };
    for (const row of nextRows) {
      const key = row.key.trim();
      if (!key) continue;
      output[key] = row.value;
      if (expressionValues) nextModes[modeKey(key)] = row.mode;
    }
    lastEmitted.current = JSON.stringify({ record: output, modes: expressionValues ? nextModes : {} });
    onChange(output, expressionValues ? nextModes : undefined);
  };
  const updateRow = (id: string, patch: Partial<MapRow>): void =>
    commit(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  const addRow = (): void => {
    counter.current += 1;
    commit([...rows, { id: `row-${Date.now()}-${counter.current}`, key: "", value: "", mode: "static" }]);
  };

  return (
    <div className="cf-flow-field" role="group" aria-label={label}>
      <span className="cf-flow-field-label">{label}</span>
      {rows.map((row, index) => (
        <div key={row.id} className="cf-flow-map-row">
          <div className="cf-flow-map-inputs">
            <Field label={`${label} ${index + 1} name`}>
              <Input
                value={row.key}
                placeholder={keyPlaceholder}
                onChange={(event) => updateRow(row.id, { key: event.currentTarget.value })}
              />
            </Field>
            {expressionValues ? (
              <ValueOrExpressionField
                compact
                label={`${label} ${index + 1} value`}
                value={row.value}
                mode={row.mode}
                onChange={(value) => updateRow(row.id, { value })}
                onModeChange={(mode, value) => updateRow(row.id, { mode, value })}
                tokens={tokens}
                dialect="crown"
                placeholder={valuePlaceholder}
                hint="Static value sent in the payload. Use fx for a Crown Expression evaluated against submission values."
              />
            ) : (
              <Field label={`${label} ${index + 1} value`}>
                <Input
                  aria-label={`${label} ${index + 1} value`}
                  value={row.value}
                  placeholder={valuePlaceholder}
                  onChange={(event) => updateRow(row.id, { value: event.currentTarget.value })}
                />
              </Field>
            )}
          </div>
          <Button
            size="small"
            appearance="subtle"
            icon={<DeleteRegular />}
            aria-label={`${removeLabel} ${index + 1}`}
            onClick={() => commit(rows.filter((candidate) => candidate.id !== row.id))}
          />
        </div>
      ))}
      <div>
        <Button size="small" appearance="outline" icon={<AddRegular />} onClick={addRow}>
          {addLabel}
        </Button>
      </div>
    </div>
  );
}

const EMAIL_VALUE_FIELDS: Array<{
  key: string;
  label: string;
  help: string;
  placeholder: string;
  expressionPlaceholder: string;
}> = [
  {
    key: "to",
    label: "recipients",
    placeholder: "team@example.gov.uk, another@example.gov.uk",
    expressionPlaceholder: "'team@example.gov.uk' or ['a@example.gov.uk', 'b@example.gov.uk']",
    help: "Static address or comma-separated addresses. Use fx for a Crown Expression returning an address or list.",
  },
  {
    key: "cc",
    label: "cc",
    placeholder: "Optional: cc@example.gov.uk",
    expressionPlaceholder: "'cc@example.gov.uk' or a field/list expression",
    help: "Optional static address or comma-separated addresses. Use fx for a Crown Expression.",
  },
  {
    key: "bcc",
    label: "bcc",
    placeholder: "Optional: archive@example.gov.uk",
    expressionPlaceholder: "'archive@example.gov.uk' or a field/list expression",
    help: "Optional static address or comma-separated addresses. Use fx for a Crown Expression.",
  },
  {
    key: "replyTo",
    label: "reply-to",
    placeholder: "Optional: service@example.gov.uk",
    expressionPlaceholder: "Optional: email expression, for example 'service@example.gov.uk'",
    help: "Optional static reply-to address. Use fx for a Crown Expression returning an address.",
  },
  {
    key: "from",
    label: "from",
    placeholder: "Optional: forms@example.gov.uk",
    expressionPlaceholder: "Optional: email expression, for example 'forms@example.gov.uk'",
    help: "Optional static sender address. Use fx for a Crown Expression returning an address.",
  },
  {
    key: "subject",
    label: "subject",
    placeholder: "New application PREVIEW-REF",
    expressionPlaceholder: "concat('New application ', text(reference))",
    help: "Static subject text. Use fx for a Crown Expression, for example concat('New application ', text(reference)).",
  },
  {
    key: "body",
    label: "body",
    placeholder: "Plain text email body",
    expressionPlaceholder: "concat('Submitted by ', text(fullName))",
    help: "Static plain-text body. Use fx for a Crown Expression, for example concat('Submitted by ', text(fullName)).",
  },
  {
    key: "html",
    label: "HTML body",
    placeholder: "Optional HTML body",
    expressionPlaceholder: "Optional: '<p>Submitted</p>' or an HTML expression",
    help: "Optional static HTML body. Use fx for a Crown Expression returning HTML text.",
  },
];

function stageOptionLabel(flow: FormFlow, stage: FormStage): string {
  const title = stage.title || stage.id;
  const duplicate = flow.stages.filter((candidate) => (candidate.title || candidate.id) === title).length > 1;
  return duplicate ? `${title} (${stage.id})` : title;
}

function ActionCard({
  action,
  index,
  flow,
  stage,
  tokens,
  connectors,
  basePath,
  onChange,
}: {
  action: FormAction;
  index: number;
  flow: FormFlow;
  stage: FormStage;
  tokens: FormulaToken[];
  connectors: AdminActionConnector[];
  basePath: string;
  onChange: (flow: FormFlow) => void;
}) {
  const connectorReference = action.connector?.trim() ?? "";
  const connector = connectorReference
    ? connectors.find((candidate) => candidate.id === connectorReference || candidate.aliases.includes(connectorReference))
    : undefined;
  const externalAction = ["email", "webhook", "database", "integration", "custom"].includes(action.type);
  const connectorMissing = connectorReference && !connector;
  const connectorDisabled = connector && !connector.enabled;
  const unconfigured = !connectorReference && externalAction;
  const config = action.config ?? {};
  const [dryRunOpen, setDryRunOpen] = useState(false);
  const [sampleText, setSampleText] = useState('{\n  "reference": "PREVIEW-REF",\n  "values": {}\n}');
  const [dryRunResult, setDryRunResult] = useState<string | null>(null);
  const [dryRunError, setDryRunError] = useState<string | null>(null);
  const [dryRunBusy, setDryRunBusy] = useState(false);

  const valueModes = action.valueModes ?? {};
  const patch = (
    next: Partial<Pick<FormAction, "type" | "title" | "when" | "connector" | "trigger" | "phase" | "config" | "valueModes">>,
  ): void => {
    onChange(patchFlowAction(flow, stage.id, index, next));
  };
  const patchConfig = (nextConfig: Record<string, unknown>): void => {
    patch({ config: nextConfig });
  };
  const patchConfigKey = (key: string, value: unknown): void => {
    const next = { ...config };
    if (value === undefined || value === null || value === "") delete next[key];
    else next[key] = value;
    patchConfig(next);
  };
  const patchValueWithMode = (key: string, mode: PropertyValueMode, value: string): void => {
    const nextConfig = { ...config };
    if (value === undefined || value === null || value === "") delete nextConfig[key];
    else nextConfig[key] = value;
    const nextModes = { ...valueModes, [key]: mode };
    patch({ config: nextConfig, valueModes: Object.keys(nextModes).length > 0 ? nextModes : undefined });
  };
  const patchValue = (key: string, value: string): void => {
    patchValueWithMode(key, valueModes[key] === "expression" ? "expression" : "static", value);
  };

  const connectorOptions = [
    { value: "", label: "Built-in / unassigned" },
    ...connectors.map((candidate) => ({
      value: candidate.id,
      label: `${candidate.name} (${candidate.type})${candidate.enabled ? "" : " — disabled"}`,
    })),
  ];
  if (connectorReference && !connector) {
    connectorOptions.push({ value: connectorReference, label: `${connectorReference} — missing connector` });
  }

  const runDryRun = async (): Promise<void> => {
    if (!connector || dryRunBusy) return;
    setDryRunBusy(true);
    setDryRunError(null);
    setDryRunResult(null);
    try {
      let sample: Record<string, unknown>;
      try {
        const parsed = JSON.parse(sampleText) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Sample must be a JSON object with optional values and reference.");
        }
        sample = parsed as Record<string, unknown>;
      } catch (reason) {
        throw new Error(`Sample JSON: ${reason instanceof Error ? reason.message : String(reason)}`);
      }
      const response = await adminApi<{ preview: Record<string, unknown> }>(
        basePath,
        `/connectors/${encodeURIComponent(connector.id)}/test`,
        { method: "POST", json: { action, sample } },
      );
      setDryRunResult(JSON.stringify(response.preview, null, 2));
    } catch (reason) {
      setDryRunError(getErrorMessage(reason));
    } finally {
      setDryRunBusy(false);
    }
  };

  const phaseOptions =
    connector?.type === "submit"
      ? [{ value: "submit", label: "During submission (synchronous, can return reference)" }]
      : [{ value: "afterSubmit", label: "After submission (outbox)" }];
  const triggerOptions =
    connector?.type === "submit"
      ? [{ value: "submit", label: "Normal submission" }]
      : [
          { value: "submit", label: "Normal submission" },
          { value: "payment.paid", label: "Payment paid (webhook / refund outbox)" },
          { value: "payment.failed", label: "Payment failed" },
          { value: "payment.cancelled", label: "Payment cancelled" },
          { value: "payment.refunded", label: "Payment refunded" },
        ];
  const actionTrigger = action.trigger ?? "submit";

  return (
    <div className="cf-flow-card" role="group" aria-label={`Flow action ${index + 1}`}>
      <div className="cf-flow-card-header">
        <span>Flow action {index + 1}</span>
        <Button
          size="small"
          appearance="subtle"
          icon={<DeleteRegular />}
          aria-label={`Remove flow action ${index + 1}`}
          onClick={() => onChange(removeFlowAction(flow, stage.id, index))}
        />
      </div>

      {(unconfigured || connectorMissing || connectorDisabled) && (
        <div className="cf-flow-warning" role="alert">
          {connectorDisabled
            ? `Connector "${connectorReference}" is disabled. Enable it under Connectors before publishing.`
            : connectorMissing
              ? `Connector "${connectorReference}" was not found. Assign an existing connector or create it under Connectors.`
              : "No connector is configured for this action. It will fail at runtime until a connector is assigned (or a custom onAction handler is configured)."}
        </div>
      )}

      <Field label={`Flow action ${index + 1} connector`}>
        <Select
          value={connector?.id ?? connectorReference}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (!value) {
              patch({ connector: undefined, phase: undefined });
              return;
            }
            const chosen = connectors.find((candidate) => candidate.id === value || candidate.aliases.includes(value));
            if (chosen) {
              patch({
                connector: chosen.id,
                type: chosen.type === "email" ? "email" : chosen.type === "submit" ? "integration" : "webhook",
                phase: chosen.type === "submit" ? "submit" : "afterSubmit",
                ...(chosen.type === "submit" ? { trigger: undefined } : {}),
              });
            } else {
              patch({ connector: value });
            }
          }}
        >
          {connectorOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </Field>

      <div className="cf-flow-row">
        <Field label={`Flow action ${index + 1} type`}>
          <Select value={action.type} onChange={(event) => patch({ type: event.currentTarget.value })}>
            {[...new Set<string>([...ACTION_TYPES, action.type])].map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={`Flow action ${index + 1} title`}>
          <Input
            value={action.title ?? ""}
            onChange={(event) => {
              const value = event.currentTarget.value;
              patch({ title: value.trim() ? value : undefined });
            }}
          />
        </Field>
      </div>

      <div className="cf-flow-row">
        <Field label={`Flow action ${index + 1} trigger`}>
          <Select
            value={actionTrigger}
            onChange={(event) => {
              const value = event.currentTarget.value;
              patch({ trigger: value === "submit" ? undefined : (value as FormAction["trigger"]) });
            }}
          >
            {triggerOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
        {connector && actionTrigger === "submit" ? (
          <Field label={`Flow action ${index + 1} phase`}>
            <Select
              value={action.phase ?? (connector.type === "submit" ? "submit" : "afterSubmit")}
              onChange={(event) =>
                patch({ phase: event.currentTarget.value as FormAction["phase"] })
              }
            >
              {phaseOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
      </div>

      {!connector && action.type === "email" ? (
        <ValueOrExpressionField
          label={`Flow action ${index + 1} recipient`}
          value={String(config.to ?? "")}
          mode={valueModes.to === "expression" ? "expression" : "static"}
          onChange={(value) => patchValue("to", value)}
          onModeChange={(mode, value) => patchValueWithMode("to", mode, value)}
          tokens={tokens}
          dialect="crown"
          placeholder="team@example.gov.uk"
          hint="Static recipient address. Use fx for a Crown Expression."
        />
      ) : !connector && action.type === "redirect" ? (
        <ValueOrExpressionField
          compact
          label={`Flow action ${index + 1} redirect URL`}
          value={String(config.url ?? "")}
          mode={valueModes.url === "expression" ? "expression" : "static"}
          onChange={(value) => patchValue("url", value)}
          onModeChange={(mode, value) => patchValueWithMode("url", mode, value)}
          tokens={tokens}
          dialect="crown"
          placeholder="https://example.gov.uk/thank-you"
          hint="Static redirect URL. Use fx for a Crown Expression returning the URL."
        />
      ) : !connector && action.type === "message" ? (
        <ValueOrExpressionField
          compact
          multiline
          label={`Flow action ${index + 1} message`}
          value={String(config.message ?? "")}
          mode={valueModes.message === "expression" ? "expression" : "static"}
          onChange={(value) => patchValue("message", value)}
          onModeChange={(mode, value) => patchValueWithMode("message", mode, value)}
          tokens={tokens}
          dialect="crown"
          placeholder="Thank you for submitting the form."
          hint="Static confirmation message. Use fx for a Crown Expression returning the message text."
        />
      ) : connector?.type === "email" ? (
        <div className="cf-flow-field">
          {EMAIL_VALUE_FIELDS.map((spec) => {
            const mode = valueModes[spec.key] === "expression" ? "expression" : "static";
            return (
              <ValueOrExpressionField
                key={spec.key}
                compact
                label={`Flow action ${index + 1} ${spec.label}`}
                value={typeof config[spec.key] === "string" ? (config[spec.key] as string) : ""}
                mode={mode}
                onChange={(value) => patchValue(spec.key, value)}
                onModeChange={(nextMode, value) => patchValueWithMode(spec.key, nextMode, value)}
                tokens={tokens}
                dialect="crown"
                placeholder={mode === "expression" ? spec.expressionPlaceholder : spec.placeholder}
                hint={spec.help}
              />
            );
          })}
        </div>
      ) : connector?.type === "http" || connector?.type === "submit" ? (
        <div className="cf-flow-field">
          <div className="cf-flow-row">
            <ValueOrExpressionField
              compact
              label={`Flow action ${index + 1} path`}
              value={typeof config.path === "string" ? config.path : ""}
              mode={valueModes.path === "expression" ? "expression" : "static"}
              onChange={(value) => patchValue("path", value)}
              onModeChange={(mode, value) => patchValueWithMode("path", mode, value)}
              tokens={tokens}
              dialect="crown"
              placeholder="/submit"
              hint="Static path relative to the connector base URL. Use fx for a Crown Expression returning the path."
            />
            <ValueOrExpressionField
              compact
              label={`Flow action ${index + 1} method`}
              value={typeof config.method === "string" ? config.method : ""}
              mode={valueModes.method === "expression" ? "expression" : "static"}
              onChange={(value) => patchValue("method", value)}
              onModeChange={(mode, value) => patchValueWithMode("method", mode, value)}
              tokens={tokens}
              dialect="crown"
              placeholder="POST"
              hint="Static HTTP method such as POST or GET. Use fx for a Crown Expression returning a method."
            />
          </div>
          <MapRowsField
            label={config.method === "GET" || config.method === "HEAD" ? "Query fields" : "Payload fields"}
            record={
              (config.method === "GET" || config.method === "HEAD"
                ? (config.queryFields ?? config.payloadFields)
                : config.payloadFields) as Record<string, unknown> | undefined
            }
            modes={valueModes}
            modePrefix={
              config.method === "GET" || config.method === "HEAD" || config.queryFields !== undefined
                ? "queryFields"
                : "payloadFields"
            }
            onChange={(next, nextModes) =>
              patch({
                config: {
                  ...config,
                  [config.method === "GET" || config.method === "HEAD" ? "queryFields" : "payloadFields"]: next,
                },
                ...(nextModes ? { valueModes: nextModes } : {}),
              })
            }
            keyPlaceholder="reference"
            valuePlaceholder="value or field"
            addLabel="Add field mapping"
            removeLabel="Remove field mapping"
            tokens={tokens}
            expressionValues
          />
          {connector.type === "submit" ? (
            <>
              <MapRowsField
                label="Response mapping"
                record={
                  config.responseMapping && typeof config.responseMapping === "object" && !Array.isArray(config.responseMapping)
                    ? (config.responseMapping as Record<string, unknown>)
                    : undefined
                }
                onChange={(next) => patchConfig({ ...config, responseMapping: next })}
                keyPlaceholder="reference"
                valuePlaceholder="case_ref"
                addLabel="Add response mapping"
                removeLabel="Remove response mapping"
                tokens={tokens}
                expressionValues={false}
              />
              <Field label={`Flow action ${index + 1} on error`}>
                <Select
                  value={typeof config.onError === "string" ? config.onError : "fail"}
                  onChange={(event) => patchConfigKey("onError", event.currentTarget.value)}
                >
                  <option value="fail">Fail submission with an error</option>
                  <option value="continue">Continue submission</option>
                </Select>
              </Field>
            </>
          ) : null}
        </div>
      ) : (
        <JsonConfigField
          key={`${stage.id}:action:${index}:${JSON.stringify(config)}`}
          label={`Flow action ${index + 1} configuration (JSON)`}
          value={action.config}
          onChange={(next) => patch({ config: next })}
        />
      )}

      <ExpressionEditor
        compact
        label={`Flow action ${index + 1} condition`}
        value={action.when ?? ""}
        onChange={(value) => patch({ when: value.trim() ? value : undefined })}
        tokens={tokens}
        dialect="crown"
        showVisualBuilder={false}
        helpText="The action runs only when this Crown Expression is true. Leave blank to always run it."
      />

      {connector ? (
        <div>
          <Button
            size="small"
            appearance="secondary"
            icon={<PlayRegular />}
            onClick={() => {
              setDryRunError(null);
              setDryRunResult(null);
              setDryRunOpen(true);
            }}
          >
            Dry-run action
          </Button>
        </div>
      ) : null}

      {dryRunOpen && connector ? (
        <AdminModal
          open
          title={`Dry-run flow action ${index + 1}`}
          subtitle={`${connector.name} (${connector.type}) — renders the request without sending it.`}
          onClose={() => setDryRunOpen(false)}
          footer={
            <>
              <Button appearance="secondary" onClick={() => setDryRunOpen(false)}>
                Close
              </Button>
              <Button appearance="primary" disabled={dryRunBusy} onClick={() => void runDryRun()}>
                {dryRunBusy ? "Rendering…" : "Run dry-run"}
              </Button>
            </>
          }
        >
          <div className="cf-flow-field">
            <Field label="Sample values (JSON)">
              <Textarea
                rows={6}
                resize="vertical"
                value={sampleText}
                onChange={(event) => setSampleText(event.currentTarget.value)}
              />
            </Field>
            {dryRunError ? (
              <div className="cf-flow-error" role="alert">
                {dryRunError}
              </div>
            ) : null}
            {dryRunResult !== null ? (
              <Field label="Dry-run preview">
                <Textarea rows={12} resize="vertical" readOnly value={dryRunResult} />
              </Field>
            ) : null}
          </div>
        </AdminModal>
      ) : null}
    </div>
  );
}

export function StageInspector({
  flow,
  stage,
  tokens,
  connectors,
  basePath,
  onChange,
  onSelectStage,
  onEditForm,
  onDeleteStage,
}: {
  flow: FormFlow;
  stage: FormStage;
  tokens: FormulaToken[];
  connectors: AdminActionConnector[];
  basePath: string;
  onChange: (flow: FormFlow) => void;
  onSelectStage: (stageId: string | null) => void;
  onEditForm: (sectionId: string, stageId: string) => void;
  onDeleteStage: (stageId: string) => void;
}) {
  const routes = stage.routes ?? [];
  const branches = stage.branches ?? [];
  const actions = stage.actions ?? [];
  const options = flow.stages
    .filter((candidate) => candidate.id !== stage.id)
    .map((candidate) => ({ value: candidate.id, label: stageOptionLabel(flow, candidate) }));
  const nextMissing = stage.next && !options.some((option) => option.value === stage.next);

  const changeCondition = (value: string): void => {
    const previous = stage.condition ?? "";
    let next = patchFlowStage(flow, stage.id, { condition: value });
    if (routes.length > 0 && (routes[0]!.when ?? "") === previous) {
      next = patchFlowRoute(next, stage.id, 0, { when: value.trim() ? value : undefined });
    }
    onChange(next);
  };

  const addActionForStage = (): void => {
    onChange(addFlowAction(flow, stage.id).flow);
  };

  const deleteStage = (): void => {
    if (stage.type === "form") return;
    if (!window.confirm(`Delete flow stage "${stage.title || stage.id}"? Links to it will be repaired.`)) return;
    onChange(removeFlowStage(flow, stage.id));
    onDeleteStage(stage.id);
  };

  return (
    <div className="cf-flow-inspector">
      <h2>{stage.title || "(untitled step)"}</h2>
      <p className="cf-flow-help">
        {STAGE_TYPE_LABELS[stage.type] ?? stage.type} step · id <code>{stage.id}</code>. Drag steps on the canvas to
        rearrange them. Drag from the bottom dot for the default next step, or from a dot on the right edge for a
        conditional route. Edits apply immediately.
      </p>

      {stage.type === "form" ? (
        <div className="cf-flow-card">
          <p className="cf-flow-help">
            This flow step displays the form section <strong>{stage.title || stage.id}</strong>
            {stage.sectionId ? (
              <>
                {" "}
                (<code>{stage.sectionId}</code>)
              </>
            ) : null}
            . Edit its questions, field conditions and section settings in the form editor, then return to the flow.
          </p>
          <Button
            appearance="primary"
            icon={<FormRegular />}
            disabled={!stage.sectionId}
            onClick={() => {
              if (stage.sectionId) onEditForm(stage.sectionId, stage.id);
            }}
          >
            Edit form
          </Button>
        </div>
      ) : (
        <Field label="Step title" required>
          <Input
            value={stage.title}
            onChange={(event) => onChange(patchFlowStage(flow, stage.id, { title: event.currentTarget.value }))}
          />
        </Field>
      )}

      {stage.type === "condition" ? (
        <ExpressionEditor
          compact
          label="Step condition"
          value={stage.condition ?? ""}
          onChange={changeCondition}
          tokens={tokens}
          dialect="crown"
          showVisualBuilder={false}
          helpText="Used when this condition step has no routes. Routes are checked in order; the first matching condition wins, then the default next step."
        />
      ) : null}

      <Field label={stage.type === "parallel" ? "Join next step" : routes.length > 0 ? "Fallback next step" : "Next step"}>
        <Select
          value={stage.next ?? ""}
          onChange={(event) => {
            const value = event.currentTarget.value;
            onChange(patchFlowStage(flow, stage.id, { next: value || null }));
          }}
        >
          <option value="">(End / check answers)</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
          {nextMissing && stage.next ? <option value={stage.next}>{stage.next} (missing)</option> : null}
        </Select>
      </Field>
      <p className="cf-flow-help">
        {stage.type === "parallel"
          ? "The next stage after all parallel branches have been completed. Empty means the flow ends or shows check answers after the branches."
          : "Used when no conditional route matches. Empty means the flow ends after this step."}
      </p>

      {stage.type === "parallel" ? (
        <>
          <h3>Parallel branches ({branches.length})</h3>
          <p className="cf-flow-help">
            Branches run in the order listed, each following its own stages until they reach this stage&apos;s join
            next step. Branch stages are regular form steps.
          </p>
          {branches.map((branch, index) => (
            <div
              className="cf-flow-card"
              key={branch.id}
              role="group"
              aria-label={`Parallel branch ${index + 1}`}
            >
              <div className="cf-flow-card-header">
                <span>Branch {index + 1}</span>
                <span className="cf-flow-card-actions">
                  <Button
                    size="small"
                    appearance="subtle"
                    icon={<ArrowUpRegular />}
                    aria-label={`Move branch ${index + 1} up`}
                    disabled={index === 0}
                    onClick={() => onChange(moveFlowBranch(flow, stage.id, index, -1))}
                  />
                  <Button
                    size="small"
                    appearance="subtle"
                    icon={<ArrowDownRegular />}
                    aria-label={`Move branch ${index + 1} down`}
                    disabled={index === branches.length - 1}
                    onClick={() => onChange(moveFlowBranch(flow, stage.id, index, 1))}
                  />
                  <Button
                    size="small"
                    appearance="subtle"
                    icon={<DeleteRegular />}
                    aria-label={`Remove branch ${index + 1}`}
                    onClick={() => onChange(removeFlowBranch(flow, stage.id, index))}
                  />
                </span>
              </div>
              <Field label={`Branch ${index + 1} title`}>
                <Input
                  value={branch.title ?? ""}
                  onChange={(event) =>
                    onChange(patchFlowBranch(flow, stage.id, index, { title: event.currentTarget.value }))
                  }
                />
              </Field>
              <Field label={`Branch ${index + 1} starts at`} required>
                <Select
                  value={branch.start}
                  onChange={(event) =>
                    onChange(patchFlowBranch(flow, stage.id, index, { start: event.currentTarget.value }))
                  }
                >
                  {flow.stages
                    .filter((candidate) => candidate.id !== stage.id || candidate.id === branch.start)
                    .map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>
                        {stageOptionLabel(flow, candidate)}
                      </option>
                    ))}
                  {!flow.stages.some((candidate) => candidate.id === branch.start) ? (
                    <option value={branch.start}>{branch.start} (missing)</option>
                  ) : null}
                </Select>
              </Field>
            </div>
          ))}
          <Button
            icon={<AddRegular />}
            appearance="outline"
            onClick={() => onChange(addFlowBranch(flow, stage.id).flow)}
          >
            Add parallel branch
          </Button>
        </>
      ) : null}

      <h3>Flow routes ({routes.length})</h3>
      <p className="cf-flow-help">
        Routes are evaluated top to bottom; the first matching condition is followed. A route without a condition is the
        fallback.
      </p>
      {routes.map((route, index) => (
        <div className="cf-flow-card" key={route.id ?? `${stage.id}:route:${index}`} role="group" aria-label={`Route ${index + 1}`}>
          <div className="cf-flow-card-header">
            <span>Route {index + 1}</span>
            <span className="cf-flow-card-actions">
              <Button
                size="small"
                appearance="subtle"
                icon={<ArrowUpRegular />}
                aria-label={`Move route ${index + 1} up`}
                disabled={index === 0}
                onClick={() => onChange(moveFlowRoute(flow, stage.id, index, -1))}
              />
              <Button
                size="small"
                appearance="subtle"
                icon={<ArrowDownRegular />}
                aria-label={`Move route ${index + 1} down`}
                disabled={index === routes.length - 1}
                onClick={() => onChange(moveFlowRoute(flow, stage.id, index, 1))}
              />
              <Button
                size="small"
                appearance="subtle"
                icon={<DeleteRegular />}
                aria-label={`Remove route ${index + 1}`}
                onClick={() => onChange(removeFlowRoute(flow, stage.id, index))}
              />
            </span>
          </div>
          <Field label={`Route ${index + 1} label (optional)`}>
            <Input
              value={route.label ?? ""}
              onChange={(event) => {
                const value = event.currentTarget.value;
                onChange(patchFlowRoute(flow, stage.id, index, { label: value.trim() ? value : undefined }));
              }}
            />
          </Field>
          <ExpressionEditor
            compact
            label={`Route ${index + 1} condition`}
            value={route.when ?? ""}
            onChange={(value) =>
              onChange(
                patchFlowRoute(flow, stage.id, index, {
                  when: value.trim() ? value : undefined,
                }),
              )
            }
            tokens={tokens}
            dialect="crown"
            showVisualBuilder={false}
            helpText="Leave blank for a fallback route taken when no earlier condition matches."
          />
          <Field label={`Route ${index + 1} goes to`} required>
            <Select
              value={route.next}
              onChange={(event) => onChange(patchFlowRoute(flow, stage.id, index, { next: event.currentTarget.value }))}
            >
              {flow.stages
                .filter((candidate) => candidate.id !== stage.id || candidate.id === route.next)
                .map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {stageOptionLabel(flow, candidate)}
                  </option>
                ))}
              {!flow.stages.some((candidate) => candidate.id === route.next) ? (
                <option value={route.next}>{route.next} (missing)</option>
              ) : null}
            </Select>
          </Field>
        </div>
      ))}
      <Button
        icon={<AddRegular />}
        appearance="outline"
        onClick={() => onChange(addFlowRoute(flow, stage.id).flow)}
      >
        Add route
      </Button>

      <h3>Flow actions ({actions.length})</h3>
      <p className="cf-flow-help">
        Flow actions run with this step. Connect them to configured email, HTTP or submit connectors; Crown Expressions
        control when they run and what they send.
      </p>
      {actions.map((action, index) => (
        <ActionCard
          key={action.id ?? `${stage.id}:action:${index}`}
          action={action}
          index={index}
          flow={flow}
          stage={stage}
          tokens={tokens}
          connectors={connectors}
          basePath={basePath}
          onChange={onChange}
        />
      ))}
      <Button icon={<AddRegular />} appearance="outline" onClick={addActionForStage}>
        Add action
      </Button>

      <div className="cf-flow-inspector-actions">
        {flow.start !== stage.id ? (
          <Button
            icon={<PlayRegular />}
            appearance="secondary"
            onClick={() => onChange(setFlowStart(flow, stage.id))}
          >
            Set as start stage
          </Button>
        ) : (
          <Text size={200}>Start stage</Text>
        )}
        {stage.type !== "form" ? (
          <Button icon={<DeleteRegular />} appearance="secondary" onClick={deleteStage}>
            Delete step
          </Button>
        ) : null}
      </div>
    </div>
  );
}
