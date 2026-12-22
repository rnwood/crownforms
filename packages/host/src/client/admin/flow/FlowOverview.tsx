import { Button } from "@fluentui/react-components";
import type { FormFlow } from "@crownforms/core";
import { STAGE_TYPE_LABELS } from "./model";

export function FlowOverview({
  flow,
  onSelectStage,
}: {
  flow: FormFlow;
  onSelectStage: (stageId: string) => void;
}) {
  const start = flow.start;
  return (
    <div className="cf-flow-inspector">
      <h2>Flow overview</h2>
      <p className="cf-flow-help">
        Select a step or route on the canvas to edit it. Use <strong>Edit form</strong> on a form step to change its
        questions and conditions in the form editor, then return here. Drag steps to arrange them or connect handles to
        change the route.
      </p>
      <h3>Steps ({flow.stages.length})</h3>
      {flow.stages.map((stage, index) => (
        <div className="cf-flow-card" key={stage.id}>
          <div className="cf-flow-card-header">
            <span>
              {index + 1}. {stage.title || "(untitled)"}
              {stage.id === start ? " · Start" : ""}
            </span>
            <span>{STAGE_TYPE_LABELS[stage.type] ?? stage.type}</span>
          </div>
          <Button size="small" appearance="outline" onClick={() => onSelectStage(stage.id)}>
            Select step
          </Button>
        </div>
      ))}
    </div>
  );
}
