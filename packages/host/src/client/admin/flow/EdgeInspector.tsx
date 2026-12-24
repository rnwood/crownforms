import { Button, Field, Input, Select, Text } from "@fluentui/react-components";
import { DeleteRegular } from "@fluentui/react-icons";
import type { FormFlow, FormStage } from "@crownforms/core";
import {
  ExpressionEditor,
  patchFlowBranch,
  patchFlowRoute,
  patchFlowStage,
  removeFlowBranch,
  removeFlowRoute,
  type FormulaToken,
} from "@crownforms/designer";

export function EdgeInspector({
  flow,
  sourceStage,
  routeIndex,
  branchIndex,
  tokens,
  onChange,
  onClearSelection,
}: {
  flow: FormFlow;
  sourceStage: FormStage;
  routeIndex?: number;
  branchIndex?: number;
  tokens: FormulaToken[];
  onChange: (flow: FormFlow) => void;
  onClearSelection: () => void;
}) {
  const route = routeIndex !== undefined ? sourceStage.routes?.[routeIndex] : undefined;
  const branch = branchIndex !== undefined ? sourceStage.branches?.[branchIndex] : undefined;
  const targetId = branch?.start ?? route?.next ?? sourceStage.next ?? null;
  const target = flow.stages.find((stage) => stage.id === targetId);
  return (
    <div className="cf-flow-inspector">
      <h2>{branchIndex !== undefined ? `Parallel branch ${branchIndex + 1}` : routeIndex === undefined ? "Default route" : `Route ${routeIndex + 1}`}</h2>
      <p className="cf-flow-help">
        From <strong>{sourceStage.title || sourceStage.id}</strong> to{" "}
        <strong>{target?.title || targetId || "end of flow"}</strong>.
      </p>
      {branch && branchIndex !== undefined ? (
        <>
          <p className="cf-flow-help">
            All branches of a parallel stage are active in declared order; after the last branch the flow joins at the
            stage&apos;s next step.
          </p>
          <Field label="Branch title">
            <Input
              value={branch.title ?? ""}
              onChange={(event) =>
                onChange(patchFlowBranch(flow, sourceStage.id, branchIndex, { title: event.currentTarget.value }))
              }
            />
          </Field>
          <Field label="Branch starts at" required>
            <Select
              value={branch.start}
              onChange={(event) =>
                onChange(patchFlowBranch(flow, sourceStage.id, branchIndex, { start: event.currentTarget.value }))
              }
            >
              {flow.stages
                .filter((stage) => stage.id !== sourceStage.id || stage.id === branch.start)
                .map((stage) => (
                  <option key={stage.id} value={stage.id}>
                    {stage.title || stage.id}
                  </option>
                ))}
              {!flow.stages.some((stage) => stage.id === branch.start) ? (
                <option value={branch.start}>{branch.start} (missing)</option>
              ) : null}
            </Select>
          </Field>
          <Button
            icon={<DeleteRegular />}
            appearance="secondary"
            onClick={() => {
              onChange(removeFlowBranch(flow, sourceStage.id, branchIndex));
              onClearSelection();
            }}
          >
            Delete branch
          </Button>
        </>
      ) : route && routeIndex !== undefined ? (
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
