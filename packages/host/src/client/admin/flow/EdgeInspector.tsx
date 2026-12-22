import { Button, Field, Input, Select, Text } from "@fluentui/react-components";
import { DeleteRegular } from "@fluentui/react-icons";
import type { FormFlow, FormStage } from "@crownforms/core";
import {
  ExpressionEditor,
  patchFlowRoute,
  patchFlowStage,
  removeFlowRoute,
  type FormulaToken,
} from "@crownforms/designer";

export function EdgeInspector({
  flow,
  sourceStage,
  routeIndex,
  tokens,
  onChange,
  onClearSelection,
}: {
  flow: FormFlow;
  sourceStage: FormStage;
  routeIndex?: number;
  tokens: FormulaToken[];
  onChange: (flow: FormFlow) => void;
  onClearSelection: () => void;
}) {
  const route = routeIndex !== undefined ? sourceStage.routes?.[routeIndex] : undefined;
  const targetId = route?.next ?? sourceStage.next ?? null;
  const target = flow.stages.find((stage) => stage.id === targetId);
  return (
    <div className="cf-flow-inspector">
      <h2>{routeIndex === undefined ? "Default route" : `Route ${routeIndex + 1}`}</h2>
      <p className="cf-flow-help">
        From <strong>{sourceStage.title || sourceStage.id}</strong> to{" "}
        <strong>{target?.title || targetId || "end of flow"}</strong>.
      </p>
      {route && routeIndex !== undefined ? (
        <>
          <ExpressionEditor
            compact
            label="Route condition"
            value={route.when ?? ""}
            onChange={(value) =>
              onChange(
                patchFlowRoute(flow, sourceStage.id, routeIndex, {
                  when: value.trim() ? value : undefined,
                }),
              )
            }
            tokens={tokens}
            dialect="crown"
            showVisualBuilder={false}
            helpText="Leave blank for a fallback route taken when no earlier condition matches."
          />
          <Field label="Route label (optional)">
            <Input
              value={route.label ?? ""}
              onChange={(event) => {
                const value = event.currentTarget.value;
                onChange(
                  patchFlowRoute(flow, sourceStage.id, routeIndex, {
                    label: value.trim() ? value : undefined,
                  }),
                );
              }}
            />
          </Field>
          <Field label="Route goes to" required>
            <Select
              value={route.next}
              onChange={(event) =>
                onChange(patchFlowRoute(flow, sourceStage.id, routeIndex, { next: event.currentTarget.value }))
              }
            >
              {flow.stages
                .filter((stage) => stage.id !== sourceStage.id || stage.id === route.next)
                .map((stage) => (
                  <option key={stage.id} value={stage.id}>
                    {stage.title || stage.id}
                  </option>
                ))}
              {!flow.stages.some((stage) => stage.id === route.next) ? (
                <option value={route.next}>{route.next} (missing)</option>
              ) : null}
            </Select>
          </Field>
          <Button
            icon={<DeleteRegular />}
            appearance="secondary"
            onClick={() => {
              onChange(removeFlowRoute(flow, sourceStage.id, routeIndex));
              onClearSelection();
            }}
          >
            Delete route
          </Button>
        </>
      ) : (
        <>
          <p className="cf-flow-help">
            This connector is the default next step for this flow step. Remove it or choose another next step in the
            step inspector.
          </p>
          <Button
            icon={<DeleteRegular />}
            appearance="secondary"
            onClick={() => {
              onChange(patchFlowStage(flow, sourceStage.id, { next: null }));
              onClearSelection();
            }}
          >
            Delete default route
          </Button>
        </>
      )}
      <Text size={200}>Click a step or another connector to continue editing.</Text>
    </div>
  );
}
