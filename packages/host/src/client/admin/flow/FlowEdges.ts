import { MarkerType } from "@xyflow/react";
import type { FormFlow } from "@crownforms/core";
import { shortenLabel, type FlowEdge } from "./model";

export function buildEdges(flow: FormFlow, selectedEdgeKey = ""): FlowEdge[] {
  const edges: FlowEdge[] = [];
  for (const stage of flow.stages) {
    if (stage.next) {
      const id = `default:${stage.id}`;
      const selected = selectedEdgeKey === id;
      edges.push({
        id,
        type: "default",
        source: stage.id,
        sourceHandle: "default",
        target: stage.next,
        targetHandle: "target",
        selected,
        data: { kind: "default" },
        style: { stroke: selected ? "#0f6cbf" : "#8a8886", strokeWidth: selected ? 3 : 2 },
        markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18, color: selected ? "#0f6cbf" : "#8a8886" },
        zIndex: selected ? 5 : 0,
      });
    }
    for (const [index, route] of (stage.routes ?? []).entries()) {
      const id = `route:${stage.id}:${index}`;
      const selected = selectedEdgeKey === id;
      const when = route.when?.trim() ?? "";
      const summary = when || route.label?.trim() || "Otherwise";
      const color = stage.type === "condition" ? "#c43e00" : "#0f6cbf";
      edges.push({
        id,
        type: "default",
        source: stage.id,
        sourceHandle: `route-${index}`,
        target: route.next,
        targetHandle: "target",
        selected,
        animated: stage.type === "condition",
        data: { kind: "route", routeIndex: index },
        label: selected ? `${index + 1}. ${shortenLabel(summary, 48)}` : `${index + 1}. ${shortenLabel(summary)}`,
        labelStyle: { fill: "#242424", fontWeight: 600, fontSize: 11 },
        labelBgStyle: { fill: "#ffffff", fillOpacity: 0.94 },
        labelBgPadding: [5, 3] as [number, number],
        labelBgBorderRadius: 4,
        style: { stroke: selected ? "#0f6cbf" : color, strokeWidth: selected ? 3 : 2 },
        markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18, color: selected ? "#0f6cbf" : color },
        zIndex: selected ? 5 : 1,
      });
    }
    for (const [index, branch] of (stage.branches ?? []).entries()) {
      const id = `branch:${stage.id}:${index}`;
      const selected = selectedEdgeKey === id;
      const summary = branch.title?.trim() || `Branch ${index + 1}`;
      const color = "#5c2d91";
      edges.push({
        id,
        type: "default",
        source: stage.id,
        sourceHandle: `branch-${index}`,
        target: branch.start,
        targetHandle: "target",
        selected,
        data: { kind: "branch", branchIndex: index },
        label: selected ? `${index + 1}. ${shortenLabel(summary, 48)}` : `${index + 1}. ${shortenLabel(summary)}`,
        labelStyle: { fill: "#242424", fontWeight: 600, fontSize: 11 },
        labelBgStyle: { fill: "#ffffff", fillOpacity: 0.94 },
        labelBgPadding: [5, 3] as [number, number],
        labelBgBorderRadius: 4,
        style: { stroke: selected ? "#0f6cbf" : color, strokeWidth: selected ? 3 : 2, strokeDasharray: "6 4" },
        markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18, color: selected ? "#0f6cbf" : color },
        zIndex: selected ? 5 : 1,
      });
    }
  }
  return edges;
}
