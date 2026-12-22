import { Handle, Position, type NodeProps } from "@xyflow/react";
import { routeHandleTop, STAGE_TYPE_LABELS, type FlowNode } from "./helpers";

export function StageNode({ data, selected }: NodeProps<FlowNode>) {
  const stage = data.stage;
  const routes = stage.routes ?? [];
  const routeHandleCount = Math.max(routes.length, stage.type === "condition" ? 1 : 0);
  const showDefaultSource = stage.type !== "confirmation";
  return (
    <div
      className={`cf-flow-stage cf-flow-stage--${stage.type}${selected ? " is-selected" : ""}${data.isStart ? " is-start" : ""}`}
      data-testid={`flow-node-${stage.id}`}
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
            <span className="cf-flow-stage__badge" key={index}>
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
      {showDefaultSource ? (
        <Handle
          id="default"
          type="source"
          position={Position.Bottom}
          className="cf-flow-handle cf-flow-handle--default"
        />
      ) : null}
      {Array.from({ length: routeHandleCount }, (_value, index) => (
        <Handle
          key={index}
          id={`route-${index}`}
          type="source"
          position={Position.Right}
          className="cf-flow-handle cf-flow-handle--route"
          style={{ top: routeHandleTop(index, routeHandleCount) }}
        />
      ))}
    </div>
  );
}

export const nodeTypes = { stage: StageNode };
