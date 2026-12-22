import { useState } from "react";
import { Button, Checkbox, Input, Textarea } from "@fluentui/react-components";
import { AddRegular, DeleteRegular } from "@fluentui/react-icons";
import type {
  FormAction,
  FormDefinition,
  FormField,
  FormFieldType,
  FormRoute,
  FormSection,
  FormStage,
} from "@crownforms/core";
import { ExpressionEditor } from "@crownforms/designer";
import { FluentSelect, type FluentSelectOption } from "@crownforms/designer";
import { routeId, STAGE_TYPE_LABELS, type ExpressionSharedProps } from "./helpers";

interface StageInspectorProps {
  stage: FormStage;
  stageCount: number;
  selectedSection: FormSection | undefined;
  stages: FormStage[];
  sectionOptions: FluentSelectOption[];
  fieldTypeOptions: FluentSelectOption[];
  actionTypeOptions: FluentSelectOption[];
  routeTargetOptions: (stageId: string) => FluentSelectOption[];
  expressionProps: ExpressionSharedProps;
  onMutate: (change: (draft: FormDefinition) => void) => void;
  onUpdateStage: (stageId: string, update: (stage: FormStage, draft: FormDefinition) => void) => void;
  onUpdateField: (stageId: string, fieldIndex: number, patch: Partial<FormField>) => void;
  onAddField: (stageId: string) => void;
  onDeleteField: (stageId: string, fieldIndex: number) => void;
  onAddRoute: (stageId: string) => void;
  onUpdateRoute: (stageId: string, routeIndex: number, patch: Partial<FormRoute>) => void;
  onDeleteRoute: (stageId: string, routeIndex: number) => void;
  onDeleteStage: (stageId: string) => void;
  highlightedFieldKey?: string | null;
  highlightedActionIndex?: number | null;
  highlightedRouteIndex?: number | null;
}

function ConfigJsonEditor({ action, onChange }: { action: FormAction; onChange: (config: Record<string, unknown>) => void }) {
  const [text, setText] = useState(JSON.stringify(action.config ?? {}, null, 2));
  return (
    <Textarea
      aria-label="Action config JSON"
      resize="vertical"
      value={text}
      onChange={(_event, data) => setText(data.value)}
      onBlur={() => {
        try {
          const parsed = JSON.parse(text || "{}") as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) onChange(parsed as Record<string, unknown>);
        } catch {
          // Keep the invalid text on screen; the stored config is left untouched.
        }
      }}
    />
  );
}

export function StageInspector({
  stage,
  stageCount,
  selectedSection,
  stages,
  sectionOptions,
  fieldTypeOptions,
  actionTypeOptions,
  routeTargetOptions,
  expressionProps,
  onMutate,
  onUpdateStage,
  onUpdateField,
  onAddField,
  onDeleteField,
  onAddRoute,
  onUpdateRoute,
  onDeleteRoute,
  onDeleteStage,
  highlightedFieldKey,
  highlightedActionIndex,
  highlightedRouteIndex,
}: StageInspectorProps) {
  const stageOptions: FluentSelectOption[] = [
    { value: "", text: "(End / check answers)" },
    ...stages.map((candidate) => ({ value: candidate.id, text: `${candidate.title} (${candidate.type})` })),
  ];
  return (
    <>
      <h2>{stage.title || "(untitled stage)"}</h2>
      <p className="cf-flow-help">
        {STAGE_TYPE_LABELS[stage.type]} stage · id <code>{stage.id}</code>. Drag stages on the
        canvas to rearrange them. Drag from the bottom dot for the default next step, or from a dot on the
        right edge for a conditional route. Edits apply immediately.
      </p>
      <div className="cf-flow-field">
        <label htmlFor="flow-stage-title">Stage title</label>
        <Input
          id="flow-stage-title"
          aria-label="Stage title"
          value={stage.title}
          onChange={(_event, data) => onUpdateStage(stage.id, (target) => { target.title = data.value; })}
        />
      </div>
      {stage.type === "form" ? (
        <>
          <div className="cf-flow-field">
            <label>Form section</label>
            <FluentSelect
              ariaLabel="Stage section"
              value={stage.sectionId ?? ""}
              options={sectionOptions}
              onChange={(value) => onUpdateStage(stage.id, (target) => { target.sectionId = value; })}
            />
          </div>
          {selectedSection ? (
            <>
              <div className="cf-flow-field">
                <label htmlFor="flow-section-title">Section title</label>
                <Input
                  id="flow-section-title"
                  aria-label="Section title"
                  value={selectedSection.title}
                  onChange={(_event, data) =>
                    onMutate((draft) => {
                      const section = draft.sections.find((candidate) => candidate.id === selectedSection.id);
                      if (section) section.title = data.value;
                    })
                  }
                />
              </div>
              <h3>Fields ({selectedSection.fields.length})</h3>
              {selectedSection.fields.length === 0 ? (
                <p className="cf-flow-note">No fields yet. Add a question to this form step.</p>
              ) : null}
              {selectedSection.fields.map((field, index) => (
                <div
                  className={`cf-flow-card${highlightedFieldKey === field.key ? " cf-flow-card--warning" : ""}`}
                  key={`${field.key}-${index}`}
                  data-flow-field-key={field.key}
                  tabIndex={-1}
                >
                  <div className="cf-flow-card-header">
                    <span>
                      {index + 1}. <code>{field.key}</code>
                    </span>
                    <Button
                      size="small"
                      appearance="subtle"
                      icon={<DeleteRegular />}
                      aria-label={`Remove field ${field.label || field.key}`}
                      onClick={() => onDeleteField(stage.id, index)}
                    />
                  </div>
                  <div className="cf-flow-field">
                    <label>Field label</label>
                    <Input
                      aria-label={`Field ${index + 1} label`}
                      value={field.label}
                      onChange={(_event, data) => onUpdateField(stage.id, index, { label: data.value })}
                    />
                  </div>
                  <div className="cf-flow-row">
                    <div className="cf-flow-field">
                      <label>Type</label>
                      <FluentSelect
                        ariaLabel={`Field ${index + 1} type`}
                        value={field.type}
                        options={fieldTypeOptions}
                        onChange={(value) => onUpdateField(stage.id, index, { type: value as FormFieldType })}
                      />
                    </div>
                    <div className="cf-flow-shrink" style={{ paddingBottom: 6 }}>
                      <Checkbox
                        label="Required"
                        checked={field.required === true}
                        onChange={(_event, data) => onUpdateField(stage.id, index, { required: data.checked === true })}
                      />
                    </div>
                  </div>
                  <details className="cf-flow-details">
                    <summary>Show, require or calculate with an expression</summary>
                    <ExpressionEditor
                      label={`Field ${index + 1} show when`}
                      value={field.visibleWhen ?? ""}
                      onChange={(value) =>
                        onUpdateField(stage.id, index, { visibleWhen: value.trim() ? value : undefined })
                      }
                      helpText="Show this question only when the expression is true. Leave blank to always show it."
                      {...expressionProps}
                    />
                    <ExpressionEditor
                      label={`Field ${index + 1} required when`}
                      value={field.requiredWhen ?? ""}
                      onChange={(value) =>
                        onUpdateField(stage.id, index, { requiredWhen: value.trim() ? value : undefined })
                      }
                      helpText="Make this question required only when the expression is true."
                      {...expressionProps}
                    />
                    <ExpressionEditor
                      label={`Field ${index + 1} calculated value`}
                      value={field.formula ?? ""}
                      onChange={(value) =>
                        onUpdateField(stage.id, index, { formula: value.trim() ? value : undefined })
                      }
                      helpText="For calculated or read-only questions: the value is worked out from this expression."
                      {...expressionProps}
                    />
                  </details>
                </div>
              ))}
              <Button icon={<AddRegular />} appearance="outline" onClick={() => onAddField(stage.id)}>
                Add field
              </Button>
            </>
          ) : null}
        </>
      ) : null}
      {stage.type === "condition" ? (
        <div className="cf-flow-field">
          <ExpressionEditor
            label="Stage condition"
            value={stage.condition ?? ""}
            onChange={(value) =>
              onUpdateStage(stage.id, (target) => {
                const previous = target.condition;
                target.condition = value;
                if (target.routes?.length && target.routes[0]!.when === previous) {
                  target.routes[0] = { ...target.routes[0]!, when: value };
                }
              })
            }
            helpText="Routes are checked in order; the first matching condition wins, then the default next step. The first route mirrors this condition."
            {...expressionProps}
          />
        </div>
      ) : null}

      <h3>Default next step</h3>
      <div className="cf-flow-field">
        <FluentSelect
          ariaLabel="Default next stage"
          value={stage.next ?? ""}
          options={stageOptions.filter((option) => option.value !== stage.id)}
          onChange={(value) => onUpdateStage(stage.id, (target) => { target.next = value || null; })}
        />
        <p className="cf-flow-help">Used when no conditional route matches. Empty means the flow ends after this step.</p>
      </div>

      <h3>Conditional routes ({(stage.routes ?? []).length})</h3>
      {(stage.routes ?? []).map((route, index) => (
        <div
          className={`cf-flow-card${highlightedRouteIndex === index ? " cf-flow-card--warning" : ""}`}
          key={route.id ?? index}
          data-flow-route-index={index}
          tabIndex={-1}
        >
          <div className="cf-flow-card-header">
            <span>Route {index + 1}</span>
            <Button
              size="small"
              appearance="subtle"
              icon={<DeleteRegular />}
              aria-label={`Remove route ${index + 1}`}
              onClick={() => onDeleteRoute(stage.id, index)}
            />
          </div>
          <ExpressionEditor
            label={`Route ${index + 1} condition`}
            value={route.when ?? ""}
            onChange={(value) => onUpdateRoute(stage.id, index, { when: value || undefined })}
            helpText="Leave blank for the fallback route taken when no earlier condition matches."
            {...expressionProps}
          />
          <div className="cf-flow-field">
            <label>Label (optional)</label>
            <Input
              aria-label={`Route ${index + 1} label`}
              value={route.label ?? ""}
              onChange={(_event, data) => onUpdateRoute(stage.id, index, { label: data.value || undefined })}
            />
          </div>
          <div className="cf-flow-field">
            <label>Go to step</label>
            <FluentSelect
              ariaLabel={`Route ${index + 1} target`}
              value={route.next}
              options={routeTargetOptions(stage.id)}
              onChange={(value) => onUpdateRoute(stage.id, index, { next: value })}
            />
          </div>
        </div>
      ))}
      <Button icon={<AddRegular />} appearance="outline" onClick={() => onAddRoute(stage.id)}>
        Add conditional route
      </Button>

      <h3>Actions ({(stage.actions ?? []).length})</h3>
      {(stage.actions ?? []).map((action, index) => (
        <div
          className={`cf-flow-card${highlightedActionIndex === index ? " cf-flow-card--warning" : ""}`}
          key={action.id ?? index}
          data-flow-action-index={index}
          tabIndex={-1}
        >
          <div className="cf-flow-card-header">
            <span>Action {index + 1}</span>
            <Button
              size="small"
              appearance="subtle"
              icon={<DeleteRegular />}
              aria-label={`Remove action ${index + 1}`}
              onClick={() =>
                onUpdateStage(stage.id, (target) => {
                  target.actions = (target.actions ?? []).filter((_candidate, candidateIndex) => candidateIndex !== index);
                })
              }
            />
          </div>
          <div className="cf-flow-row">
            <div className="cf-flow-field">
              <label>Type</label>
              <FluentSelect
                ariaLabel={`Action ${index + 1} type`}
                value={action.type}
                options={actionTypeOptions}
                onChange={(value) =>
                  onUpdateStage(stage.id, (target) => {
                    const existing = target.actions?.[index];
                    if (existing) {
                      existing.type = value;
                      if (value === "redirect" && !existing.config) existing.config = { url: "https://example.gov.uk/" };
                    }
                  })
                }
              />
            </div>
            <div className="cf-flow-field">
              <label>Title</label>
              <Input
                aria-label={`Action ${index + 1} title`}
                value={action.title ?? ""}
                onChange={(_event, data) =>
                  onUpdateStage(stage.id, (target) => {
                    if (target.actions?.[index]) target.actions[index]!.title = data.value;
                  })
                }
              />
            </div>
          </div>
          {action.type === "redirect" ? (
            <div className="cf-flow-field">
              <label>Redirect URL</label>
              <Input
                aria-label={`Action ${index + 1} redirect URL`}
                value={String(action.config?.url ?? "")}
                onChange={(_event, data) =>
                  onUpdateStage(stage.id, (target) => {
                    const existing = target.actions?.[index];
                    if (existing) existing.config = { ...(existing.config ?? {}), url: data.value };
                  })
                }
              />
            </div>
          ) : action.type === "message" ? (
            <div className="cf-flow-field">
              <label>Message</label>
              <Textarea
                aria-label={`Action ${index + 1} message`}
                value={String(action.config?.message ?? "")}
                onChange={(_event, data) =>
                  onUpdateStage(stage.id, (target) => {
                    const existing = target.actions?.[index];
                    if (existing) existing.config = { ...(existing.config ?? {}), message: data.value };
                  })
                }
              />
            </div>
          ) : action.type === "email" ? (
            <div className="cf-flow-field">
              <label>Recipient</label>
              <Input
                aria-label={`Action ${index + 1} recipient`}
                value={String(action.config?.to ?? "")}
                onChange={(_event, data) =>
                  onUpdateStage(stage.id, (target) => {
                    const existing = target.actions?.[index];
                    if (existing) existing.config = { ...(existing.config ?? {}), to: data.value };
                  })
                }
              />
            </div>
          ) : (
            <div className="cf-flow-field">
              <label>Config JSON</label>
              <ConfigJsonEditor
                key={`${stage.id}-${index}-${JSON.stringify(action.config ?? {})}`}
                action={action}
                onChange={(config) =>
                  onUpdateStage(stage.id, (target) => {
                    const existing = target.actions?.[index];
                    if (existing) existing.config = config;
                  })
                }
              />
            </div>
          )}
          <details className="cf-flow-details">
            <summary>Only run this action when…</summary>
            <ExpressionEditor
              label={`Action ${index + 1} condition`}
              value={action.when ?? ""}
              onChange={(value) =>
                onUpdateStage(stage.id, (target) => {
                  const existing = target.actions?.[index];
                  if (existing) existing.when = value.trim() ? value : undefined;
                })
              }
              helpText="The action is included in the submission payload only when this expression is true."
              {...expressionProps}
            />
          </details>
        </div>
      ))}
      <Button
        icon={<AddRegular />}
        appearance="outline"
        onClick={() =>
          onUpdateStage(stage.id, (target) => {
            target.actions = [
              ...(target.actions ?? []),
              { id: routeId("action"), type: "webhook", title: "New action", config: { url: "https://example.gov.uk/api" } },
            ];
          })
        }
      >
        Add action
      </Button>

      <div style={{ marginTop: 18 }}>
        <Button
          icon={<DeleteRegular />}
          appearance="secondary"
          onClick={() => onDeleteStage(stage.id)}
          disabled={stageCount <= 1}
        >
          Delete stage
        </Button>
      </div>
    </>
  );
}
