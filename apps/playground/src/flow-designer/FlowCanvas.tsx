import "@xyflow/react/dist/style.css";
import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  type Connection,
  type OnEdgesChange,
  type OnNodesChange,
  type ReactFlowInstance,
} from "@xyflow/react";
import type { FlowEdge, FlowNode } from "./helpers";
import { nodeTypes } from "./StageNode";

interface FlowCanvasProps {
  nodes: FlowNode[];
  edges: FlowEdge[];
  onNodesChange: OnNodesChange<FlowNode>;
  onEdgesChange: OnEdgesChange<FlowEdge>;
  onConnect: (connection: Connection) => void;
  onInit: (instance: ReactFlowInstance<FlowNode, FlowEdge>) => void;
  onNodeSelect: (node: FlowNode) => void;
  onEdgeSelect: (edge: FlowEdge) => void;
  onPaneClick: () => void;
  onNodeDragStop: (node: FlowNode) => void;
}

export function FlowCanvas({
  nodes,
  edges,
  onNodesChange,
  onEdgesChange,
  onConnect,
  onInit,
  onNodeSelect,
  onEdgeSelect,
  onPaneClick,
  onNodeDragStop,
}: FlowCanvasProps) {
  return (
    <div className="cf-flow-canvas">
      <ReactFlow<FlowNode, FlowEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onInit={onInit}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onNodeClick={(_event, node) => onNodeSelect(node)}
        onEdgeClick={(_event, edge) => onEdgeSelect(edge)}
        onPaneClick={onPaneClick}
        onNodeDragStop={(_event, node) => onNodeDragStop(node)}
        fitView
        fitViewOptions={{ padding: 0.18 }}
        minZoom={0.2}
        maxZoom={1.5}
        deleteKeyCode={null}
        defaultEdgeOptions={{
          type: "default",
          markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
          labelStyle: { fill: "#242424", fontWeight: 600, fontSize: 11 },
          labelBgStyle: { fill: "#ffffff", fillOpacity: 0.94 },
          labelBgPadding: [5, 3],
          labelBgBorderRadius: 4,
        }}
      >
        <Background gap={18} color="#d2d0ce" />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable nodeStrokeWidth={2} style={{ width: 150, height: 100 }} />
      </ReactFlow>
    </div>
  );
}
