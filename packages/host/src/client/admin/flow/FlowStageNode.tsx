import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Button } from "@fluentui/react-components";
import { AddRegular, FormRegular, SettingsRegular } from "@fluentui/react-icons";
import { routeHandleTop, STAGE_TYPE_LABELS, type FlowNode } from "./model";

export function FlowStageNode({ data, selected }: NodeProps<FlowNode>) {
  const stage = data.stage;
  const routes = stage.routes ?? [];
  const branches = stage.branches ?? [];
  const showDefaultSource = stage.type !== "confirmation";
  const stop = (event: { stopPropagation: () => void }): void => event.stopPropagation();

  return (
    <div
      className={`cf-flow-stage cf-flow-stage--${stage.type}${selected ? " is-selected" : ""}${data.isStart ? " is-start" : ""}`}
      data-testid={`flow-node-${stage.id}`}
      role="group"
      aria-label={`Flow step ${data.index + 1}: ${stage.title || stage.id}`}
    >
      <Handle id="target" type="target" position={Position.Top} className="cf-flow-handle cf-flow-handle--target" />
      <div className="cf-flow-stage__head">
        <span className="cf-flow-stage__type">{STAGE_TYPE_LABELS[stage.type] ?? stage.type}</span>
        {data.isStart ? <span className="cf-flow-stage__start">Start</span> : null}
      </div>
      <div className="cf-flow-stage__title">{stage.title || "(untitled)"}</div>
      {stage.type === "form" && stage.sectionId ? (
        <div className="cf-flow-stage__meta">Section: {stage.sectionId}</div>
      ) : null}
      {stage.type === "condition" && stage.condition ? (
        <div className="cf-flow-stage__meta cf-flow-stage__meta--clamp" title={stage.condition}>
          {stage.condition}
        </div>
      ) : null}
      {stage.actions?.length ? (
        <div className="cf-flow-stage__meta">
          {stage.actions.map((action, index) => (
            <span className="cf-flow-stage__badge" key={action.id ?? index}>
              {action.type}
            </span>
          ))}
        </div>
      ) : null}
      {routes.length ? (
        <div className="cf-flow-stage__meta">
          {routes.length} route{routes.length === 1 ? "" : "s"}
        </div>
      ) : null}
      {branches.length ? (
        <div className="cf-flow-stage__meta">
          {branches.length} parallel branch{branches.length === 1 ? "" : "es"}:{" "}
          {branches.map((branch) => branch.title || branch.start).join(", ")}
        </div>
      ) : null}

      <div className="cf-flow-stage__actions nodrag" onClick={stop}>
        {stage.type === "form" ? (
          <Button
            size="small"
            appearance="primary"
            icon={<FormRegular />}
            disabled={!stage.sectionId}
            aria-label={`Edit form for ${stage.title || stage.id}`}
            onClick={(event) => {
              stop(event);
              if (stage.sectionId) data.onEditForm(stage.sectionId, stage.id);
            }}
          >
            Edit form
          </Button>
        ) : null}
        <Button
          size="small"
          appearance={stage.type === "form" ? "secondary" : "primary"}
          icon={<SettingsRegular />}
          aria-label={`Edit step ${stage.title || stage.id}`}
          onClick={(event) => {
            stop(event);
            data.onSelectStage(stage.id);
          }}
        >
          Edit step
        </Button>
        {stage.type !== "confirmation" ? (
          <>
            <Button
              size="small"
              appearance="subtle"
              icon={<AddRegular />}
              aria-label={`Add route after ${stage.title || stage.id}`}
              onClick={(event) => {
                stop(event);
                data.onAddRoute(stage.id);
              }}
            >
              Add route
            </Button>
            <Button
              size="small"
              appearance="subtle"
              icon={<AddRegular />}
              aria-label={`Add action to ${stage.title || stage.id}`}
              onClick={(event) => {
                stop(event);
                data.onAddAction(stage.id);
              }}
            >
              Add action
            </Button>
            {stage.type === "parallel" ? (
              <Button
                size="small"
                appearance="subtle"
                icon={<AddRegular />}
                aria-label={`Add branch to ${stage.title || stage.id}`}
                onClick={(event) => {
                  stop(event);
                  data.onAddBranch(stage.id);
                }}
              >
                Add branch
              </Button>
            ) : null}
          </>
        ) : (
          <Button
            size="small"
            appearance="subtle"
            icon={<AddRegular />}
            aria-label={`Add action to ${stage.title || stage.id}`}
            onClick={(event) => {
              stop(event);
              data.onAddAction(stage.id);
            }}
          >
            Add action
          </Button>
        )}
      </div>

      {showDefaultSource ? (
        <Handle
          id="default"
          type="source"
          position={Position.Bottom}
          className="cf-flow-handle cf-flow-handle--default"
        />
      ) : null}
      {Array.from({ length: branches.length }, (_value, index) => (
        <Handle
          key={`branch-${index}`}
          id={`branch-${index}`}
          type="source"
          position={Position.Right}
          className="cf-flow-handle cf-flow-handle--branch"
          style={{ top: routeHandleTop(index, branches.length) }}
        />
      ))}
      {Array.from({ length: Math.max(routes.length, stage.type === "condition" ? 1 : 0) }, (_value, index) => (
        <Handle
          key={`route-${index}`}
          id={`route-${index}`}
          type="source"
          position={Position.Right}
          className="cf-flow-handle cf-flow-handle--route"
          style={{ top: routeHandleTop(index, Math.max(routes.length, stage.type === "condition" ? 1 : 0)) }}
        />
      ))}
    </div>
  );
}

export const nodeTypes = { stage: FlowStageNode };
