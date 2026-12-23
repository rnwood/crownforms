import { useEffect, useRef, useState } from "react";
import {
  Button,
  Caption1,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Text,
} from "@fluentui/react-components";
import { AddRegular, DeleteRegular } from "@fluentui/react-icons";
import { compileCrownFormula, evaluateCrownFormula, type AchieveField } from "@crownforms/core";
import { FluentSelect } from "../FluentSelect";
import { ValueOrExpressionField, type PropertyValueMode } from "../expression-editor/ValueOrExpressionField";
import type {
  DesignerLookupChoice,
  DesignerLookupSourceOption,
  DesignerLookupTester,
} from "./types";
import type { FormulaToken } from "../expression-editor/types";
import type { DesignerNode } from "./designer-model";
import { formatValue } from "./helpers";
import type { DesignerStyles } from "./styles";

interface KeyValueRow {
  key: string;
  id: string;
  value: string;
  mode?: PropertyValueMode;
}

function recordToRows(
  record: Record<string, unknown> | undefined,
  modes: Record<string, unknown> | undefined,
  supportsExpressions: boolean,
): KeyValueRow[] {
  if (!record) return [];
  return Object.entries(record).map(([key, value], index) => ({
    id: `${key}-${index}`,
    key,
    value:
      typeof value === "string"
        ? value
        : value === undefined || value === null
          ? ""
          : supportsExpressions
            ? JSON.stringify(value)
            : String(value),
    ...(supportsExpressions
      ? { mode: modes?.[key] === "expression" ? ("expression" as const) : ("static" as const) }
      : {}),
  }));
}

function rowsToRecord(rows: KeyValueRow[]): Record<string, string> {
  const output: Record<string, string> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) continue;
    output[key] = row.value;
  }
  return output;
}

function rowsToModes(rows: KeyValueRow[]): Record<string, "static" | "expression"> {
  const output: Record<string, "static" | "expression"> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) continue;
    output[key] = row.mode ?? "static";
  }
  return output;
}

function MapRowsEditor({
  record,
  modes,
  onChange,
  keyLabel,
  valueLabel,
  keyPlaceholder,
  valuePlaceholder,
  addLabel,
  removeLabel,
  styles,
  tokens,
  evaluateToken,
  supportsExpressions,
}: {
  record: Record<string, unknown> | undefined;
  modes?: Record<string, unknown>;
  onChange: (next: Record<string, string>, nextModes?: Record<string, "static" | "expression">) => void;
  keyLabel: string;
  valueLabel: string;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  addLabel: string;
  removeLabel: string;
  styles: DesignerStyles;
  tokens: FormulaToken[];
  evaluateToken?: (path: string) => unknown;
  supportsExpressions: boolean;
}) {
  const [rows, setRows] = useState<KeyValueRow[]>(() => recordToRows(record, modes, supportsExpressions));
  const lastEmitted = useRef(JSON.stringify({ record: record ?? {}, modes: modes ?? {} }));
  const counter = useRef(rows.length);

  useEffect(() => {
    const serialized = JSON.stringify({ record: record ?? {}, modes: modes ?? {} });
    if (serialized === lastEmitted.current) return;
    lastEmitted.current = serialized;
    setRows(recordToRows(record, modes, supportsExpressions));
  }, [record, modes, supportsExpressions]);

  const commit = (nextRows: KeyValueRow[]): void => {
    setRows(nextRows);
    const nextRecord = rowsToRecord(nextRows);
    const nextModes = supportsExpressions ? rowsToModes(nextRows) : undefined;
    lastEmitted.current = JSON.stringify({
      record: nextRecord,
      modes: supportsExpressions ? (modes ?? {}) : {},
    });
    onChange(nextRecord, nextModes);
  };

  const updateRow = (id: string, patch: Partial<KeyValueRow>): void => {
    commit(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const addRow = (): void => {
    counter.current += 1;
    commit([
      ...rows,
      {
        id: `row-${Date.now()}-${counter.current}`,
        key: "",
        value: "",
        ...(supportsExpressions ? { mode: "static" as const } : {}),
      },
    ]);
  };

  const removeRow = (id: string): void => {
    commit(rows.filter((row) => row.id !== id));
  };

  return (
    <div className={styles.lookupStack}>
      {rows.map((row, index) => (
        <div key={row.id} className={styles.lookupRow}>
          <div className={styles.lookupRowFields}>
            <Field label={`${keyLabel} ${index + 1}`}>
              <Input
                value={row.key}
                placeholder={keyPlaceholder}
                onChange={(event) => updateRow(row.id, { key: event.currentTarget.value })}
              />
            </Field>
            {supportsExpressions ? (
              <ValueOrExpressionField
                compact
                label={`${valueLabel} ${index + 1}`}
                value={row.value}
                mode={row.mode ?? "static"}
                onChange={(value) => updateRow(row.id, { value })}
                onModeChange={(mode, value) => updateRow(row.id, { mode, value })}
                tokens={tokens}
                evaluateToken={evaluateToken}
                dialect="crown"
                placeholder={valuePlaceholder}
                hint="Static value passed to the lookup source. Use fx for a Crown Expression evaluated with current form values."
                helpText="Static value passed to the lookup source. Use fx for a Crown Expression evaluated with current form values."
              />
            ) : (
              <Field label={`${valueLabel} ${index + 1}`}>
                <Input
                  aria-label={`${valueLabel} ${index + 1}`}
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
            style={{ marginTop: 22 }}
            onClick={() => removeRow(row.id)}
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

const COMMON_TRIGGER_OPTIONS = [
  { value: "initial", label: "When first displayed" },
  { value: "onChange", label: "When inputs change" },
  { value: "manual", label: "Manual / lookup button" },
  { value: "once", label: "Once" },
] as const;

const ACHIEVE_CONDITION_FOR_TRIGGER: Record<string, string> = {
  initial: "",
  onChange: "onDisplayInputChange",
  manual: "onButton",
  once: "once",
};

function triggerFromProps(props: AchieveField["props"], crownLookup: Record<string, unknown>): string {
  const explicit = typeof crownLookup.trigger === "string" ? crownLookup.trigger : "";
  if (explicit && COMMON_TRIGGER_OPTIONS.some((option) => option.value === explicit)) return explicit;
  const legacy = formatValue(props.lookupCondition);
  if (legacy === "once") return "once";
  if (legacy === "onButton") return "manual";
  if (legacy) return "onChange";
  return "initial";
}

export function LookupEditor({
  node,
  props,
  styles,
  formulaTokens,
  evaluateToken,
  lookupSources = [],
  onTestLookup,
  onFieldPatch,
}: {
  node: DesignerNode;
  props: AchieveField["props"];
  styles: DesignerStyles;
  formulaTokens: FormulaToken[];
  evaluateToken?: (path: string) => unknown;
  lookupSources?: DesignerLookupSourceOption[];
  onTestLookup?: DesignerLookupTester;
  onFieldPatch: (patch: Record<string, unknown>) => void;
}) {
  const lookupId = formatValue(props.lookup).trim();
  const crownLookup =
    props.crownLookup && typeof props.crownLookup === "object" && !Array.isArray(props.crownLookup)
      ? (props.crownLookup as Record<string, unknown>)
      : {};
  const matchedSource = lookupId
    ? lookupSources.find((source) => source.id === lookupId || source.aliases.includes(lookupId))
    : undefined;
  const selectValue = matchedSource?.id ?? (lookupId || "");
  const trigger = triggerFromProps(props, crownLookup);
  const displayField = formatValue(crownLookup.displayField);
  const valueField = formatValue(crownLookup.valueField);
  const limit = formatValue(crownLookup.limit);
  const cacheSeconds = formatValue(crownLookup.cacheSeconds);
  const noResultsMessage = formatValue(crownLookup.noResultsMessage);
  const inputs =
    crownLookup.inputs && typeof crownLookup.inputs === "object" && !Array.isArray(crownLookup.inputs)
      ? (crownLookup.inputs as Record<string, unknown>)
      : {};
  const inputModes =
    crownLookup.inputModes && typeof crownLookup.inputModes === "object" && !Array.isArray(crownLookup.inputModes)
      ? (crownLookup.inputModes as Record<string, unknown>)
      : {};
  const resultMapping =
    crownLookup.resultMapping && typeof crownLookup.resultMapping === "object" && !Array.isArray(crownLookup.resultMapping)
      ? (crownLookup.resultMapping as Record<string, unknown>)
      : {};

  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [testChoices, setTestChoices] = useState<DesignerLookupChoice[] | null>(null);

  const patchCrown = (patch: Record<string, unknown>): void => {
    const next: Record<string, unknown> = { ...crownLookup, ...patch };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === null || value === "") delete next[key];
    }
    onFieldPatch({ crownLookup: Object.keys(next).length > 0 ? next : null });
  };

  const options = [
    { value: "", text: "No lookup data source" },
    ...lookupSources.map((source) => ({
      value: source.id,
      text: `${source.name} (${source.type})${source.enabled ? "" : " — disabled"}`,
    })),
  ];
  if (lookupId && !matchedSource) {
    options.push({ value: lookupId, text: `${lookupId} — unmapped imported source` });
  }

  const runTest = async (): Promise<void> => {
    if (!onTestLookup) return;
    const sourceId = matchedSource?.id ?? lookupId;
    if (!sourceId) return;
    setTesting(true);
    setTestError(null);
    setTestChoices(null);
    try {
      const evaluated: Record<string, unknown> = {};
      for (const [name, rawValue] of Object.entries(inputs)) {
        const key = name.trim();
        if (!key) continue;
        if (inputModes[key] !== "expression") {
          evaluated[key] = typeof rawValue === "string" ? rawValue : rawValue === undefined || rawValue === null ? "" : String(rawValue);
          continue;
        }
        const source = typeof rawValue === "string" ? rawValue.trim() || "''" : "''";
        const compiled = compileCrownFormula(source);
        if (compiled.error) throw new Error(`Input "${key}": ${compiled.error.message}`);
        evaluated[key] = evaluateCrownFormula(source, {
          resolve: (path) => (evaluateToken ? evaluateToken(path) : undefined),
        });
      }
      const choices = await onTestLookup(sourceId, evaluated, {
        ...(displayField ? { displayField } : {}),
        ...(valueField ? { valueField } : {}),
        ...(limit ? { limit: Number(limit) } : {}),
        trigger,
      });
      setTestChoices(choices);
    } catch (error) {
      setTestError(error instanceof Error ? error.message : String(error));
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className={styles.lookupStack} key={node.id}>
      <div className={styles.logicGrid}>
        <Field
          label="Data source"
          hint={
            lookupId && !matchedSource
              ? `Unmapped imported lookup "${lookupId}". Choose or create a data source to map it.`
              : "Host lookup data source referenced by this field."
          }
        >
          <FluentSelect
            ariaLabel="Lookup data source"
            value={selectValue}
            options={options}
            onChange={(selected) => {
              if (!selected) {
                onFieldPatch({
                  lookup: "",
                  ...(props.listSource === "lookup" ? { listSource: "one-time-list" } : {}),
                  crownLookup: null,
                });
                setTestChoices(null);
                return;
              }
              onFieldPatch({
                lookup: selected,
                listSource: "lookup",
                crownLookup: crownLookup,
              });
            }}
          />
        </Field>
        <Field label="Run policy" hint="Crown lookup trigger">
          <FluentSelect
            ariaLabel="Lookup run policy"
            value={trigger}
            options={COMMON_TRIGGER_OPTIONS.map((option) => ({ value: option.value, text: option.label }))}
            onChange={(selected) => {
              patchCrown({ trigger: selected });
              onFieldPatch({ lookupCondition: ACHIEVE_CONDITION_FOR_TRIGGER[selected] ?? "" });
            }}
          />
        </Field>
        <Field label="Display field" hint="Field used for the choice label">
          <Input
            value={displayField}
            placeholder="label"
            onChange={(event) => patchCrown({ displayField: event.currentTarget.value })}
          />
        </Field>
        <Field label="Value field" hint="Field used as the submitted value">
          <Input
            value={valueField}
            placeholder="value"
            onChange={(event) => patchCrown({ valueField: event.currentTarget.value })}
          />
        </Field>
        <Field label="Maximum choices" hint="Optional limit;">
          <Input
            type="number"
            value={limit}
            onChange={(event) => patchCrown({ limit: event.currentTarget.value })}
          />
        </Field>
        <Field label="Cache seconds" hint="Optional lookup cache TTL.">
          <Input
            type="number"
            value={cacheSeconds}
            onChange={(event) => patchCrown({ cacheSeconds: event.currentTarget.value })}
          />
        </Field>
      </div>
      <Field label="No-results message">
        <Input
          value={noResultsMessage}
          onChange={(event) => patchCrown({ noResultsMessage: event.currentTarget.value })}
        />
      </Field>

      <div>
        <Text weight="semibold" size={300}>
          Lookup inputs
        </Text>
        <Caption1 style={{ display: "block", color: "inherit", opacity: 0.75 }}>
          Each input is a static value by default. Use fx for a Crown Expression evaluated server-side against the
          current form values. Inputs are passed to the data source by name.
        </Caption1>
      </div>
      <MapRowsEditor
        record={inputs}
        modes={inputModes}
        onChange={(next, nextModes) => patchCrown({ inputs: next, inputModes: nextModes })}
        keyLabel="Input name"
        valueLabel="Lookup input"
        keyPlaceholder="postcode"
        addLabel="Add lookup input"
        removeLabel="Remove lookup input"
        styles={styles}
        tokens={formulaTokens}
        evaluateToken={evaluateToken}
        supportsExpressions
      />

      <div>
        <Text weight="semibold" size={300}>
          Result mapping
        </Text>
        <Caption1 style={{ display: "block", color: "inherit", opacity: 0.75 }}>
          Map fields from the selected row to form field keys (for example reference to case_ref). Matching keys are
          populated when a choice is selected.
        </Caption1>
      </div>
      <MapRowsEditor
        record={resultMapping}
        onChange={(next) => patchCrown({ resultMapping: next })}
        keyLabel="Target field key"
        valueLabel="Row field"
        keyPlaceholder="reference"
        valuePlaceholder="case_ref"
        addLabel="Add result mapping"
        removeLabel="Remove result mapping"
        styles={styles}
        tokens={formulaTokens}
        evaluateToken={evaluateToken}
        supportsExpressions={false}
      />

      {onTestLookup ? (
        <div className={styles.lookupTestPanel}>
          <div className={styles.lookupRow}>
            <Button
              size="small"
              appearance="secondary"
              disabled={!lookupId || testing}
              onClick={() => void runTest()}
            >
              {testing ? "Testing…" : "Test lookup with current values"}
            </Button>
            {testChoices ? <Text size={200}>{testChoices.length} choice(s)</Text> : null}
          </div>
          {testError ? (
            <MessageBar intent="error">
              <MessageBarBody>{testError}</MessageBarBody>
            </MessageBar>
          ) : null}
          {testChoices ? (
            testChoices.length === 0 ? (
              <Caption1>No choices returned.</Caption1>
            ) : (
              <ul className={styles.lookupTestList} aria-label="Lookup test results">
                {testChoices.slice(0, 25).map((choice, index) => (
                  <li key={`${choice.value}-${index}`}>
                    <code>{choice.value}</code> — {choice.label}
                    {choice.fields && Object.keys(choice.fields).length > 0 ? (
                      <span> ({Object.keys(choice.fields).join(", ")})</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </div>
      ) : null}
      <Caption1 style={{ color: "inherit", opacity: 0.75 }}>
        Testing uses static inputs as entered and evaluates fx expressions with the current designer preview values.
      </Caption1>
    </div>
  );
}
