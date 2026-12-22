import { useState } from "react";
import { Button, Field, Input, Select, Text, Textarea } from "@fluentui/react-components";
import {
  AddRegular,
  ArrowDownRegular,
  ArrowUpRegular,
  DeleteRegular,
  FormRegular,
  PlayRegular,
} from "@fluentui/react-icons";
import type { FormFlow, FormStage } from "@crownforms/core";
import {
  ExpressionEditor,
  addFlowAction,
  addFlowRoute,
  moveFlowRoute,
  patchFlowAction,
  patchFlowRoute,
  patchFlowStage,
  removeFlowAction,
  removeFlowRoute,
  removeFlowStage,
  setFlowStart,
  type FormulaToken,
} from "@crownforms/designer";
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

function stageOptionLabel(flow: FormFlow, stage: FormStage): string {
  const title = stage.title || stage.id;
  const duplicate = flow.stages.filter((candidate) => (candidate.title || candidate.id) === title).length > 1;
  return duplicate ? `${title} (${stage.id})` : title;
}

export function StageInspector({
  flow,
  stage,
  tokens,
  onChange,
  onSelectStage,
  onEditForm,
  onDeleteStage,
}: {
  flow: FormFlow;
  stage: FormStage;
  tokens: FormulaToken[];
  onChange: (flow: FormFlow) => void;
  onSelectStage: (stageId: string | null) => void;
  onEditForm: (sectionId: string, stageId: string) => void;
  onDeleteStage: (stageId: string) => void;
}) {
  const routes = stage.routes ?? [];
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

      <Field label={routes.length > 0 ? "Fallback next step" : "Next step"}>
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
      <p className="cf-flow-help">Used when no conditional route matches. Empty means the flow ends after this step.</p>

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
        Flow actions run with this step. Add a condition to run an action only for some answers.
      </p>
      {actions.map((action, index) => (
        <div
          className="cf-flow-card"
          key={action.id ?? `${stage.id}:action:${index}`}
          role="group"
          aria-label={`Flow action ${index + 1}`}
        >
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
          <div className="cf-flow-row">
            <Field label={`Flow action ${index + 1} type`}>
              <Select
                value={action.type}
                onChange={(event) =>
                  onChange(
                    patchFlowAction(flow, stage.id, index, {
                      type: event.currentTarget.value,
                    }),
                  )
                }
              >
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
                  onChange(
                    patchFlowAction(flow, stage.id, index, {
                      title: value.trim() ? value : undefined,
                    }),
                  );
                }}
              />
            </Field>
          </div>

          {action.type === "redirect" ? (
            <Field label={`Flow action ${index + 1} redirect URL`}>
              <Input
                value={String(action.config?.url ?? "")}
                onChange={(event) =>
                  onChange(
                    patchFlowAction(flow, stage.id, index, {
                      config: { ...(action.config ?? {}), url: event.currentTarget.value },
                    }),
                  )
                }
              />
            </Field>
          ) : action.type === "message" ? (
            <Field label={`Flow action ${index + 1} message`}>
              <Textarea
                resize="vertical"
                value={String(action.config?.message ?? "")}
                onChange={(event) =>
                  onChange(
                    patchFlowAction(flow, stage.id, index, {
                      config: { ...(action.config ?? {}), message: event.currentTarget.value },
                    }),
                  )
                }
              />
            </Field>
          ) : action.type === "email" ? (
            <Field label={`Flow action ${index + 1} recipient`}>
              <Input
                value={String(action.config?.to ?? "")}
                onChange={(event) =>
                  onChange(
                    patchFlowAction(flow, stage.id, index, {
                      config: { ...(action.config ?? {}), to: event.currentTarget.value },
                    }),
                  )
                }
              />
            </Field>
          ) : (
            <JsonConfigField
              key={`${stage.id}:action:${index}:${JSON.stringify(action.config ?? {})}`}
              label={`Flow action ${index + 1} configuration (JSON)`}
              value={action.config}
              onChange={(config) => onChange(patchFlowAction(flow, stage.id, index, { config }))}
            />
          )}

          <details className="cf-flow-details">
            <summary>Only run this action when…</summary>
            <ExpressionEditor
              compact
              label={`Flow action ${index + 1} condition`}
              value={action.when ?? ""}
              onChange={(value) =>
                onChange(
                  patchFlowAction(flow, stage.id, index, {
                    when: value.trim() ? value : undefined,
                  }),
                )
              }
              tokens={tokens}
              dialect="crown"
              showVisualBuilder={false}
              helpText="The action is included in the submission payload only when this expression is true."
            />
          </details>
        </div>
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
