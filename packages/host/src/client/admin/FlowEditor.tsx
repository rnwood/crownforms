import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useEdgesState,
  useNodesState,
  type Connection,
  type ReactFlowInstance,
} from "@xyflow/react";
import { Badge, Button } from "@fluentui/react-components";
import { AddRegular, FlowchartRegular } from "@fluentui/react-icons";
import type { FormFlow, FormSection, FormStage } from "@crownforms/core";
import type { AdminActionConnector } from "../../admin-types";
import {
  addFlowAction,
  addFlowBranch,
  addFlowRoute,
  addFlowStage,
  applyFlowLayout,
  layoutFlow,
  patchFlowStage,
  type AddableFlowStageType,
} from "@crownforms/designer";
import { EdgeInspector } from "./flow/EdgeInspector";
import { FlowCanvas } from "./flow/FlowCanvas";
import { buildEdges } from "./flow/FlowEdges";
import { FlowOverview } from "./flow/FlowOverview";
import { StageInspector } from "./flow/StageInspector";
import {
  buildExpressionTokens,
  hasCustomLayout,
  isPlaceholderLayout,
  routeId,
  type EdgeSelection,
  type FlowEdge,
  type FlowNode,
} from "./flow/model";

export interface FlowEditorProps {
  flow: FormFlow;
  /** Converted form sections, used for expression tokens and form-step context. */
  sections: FormSection[];
  selectedStageId: string | null;
  /** Host action connectors available to flow actions. */
  connectors?: AdminActionConnector[];
  basePath: string;
  onSelectStage: (stageId: string | null) => void;
  onChange: (flow: FormFlow) => void;
  onEditForm: (sectionId: string, stageId: string) => void;
}

export function FlowEditor({
  flow,
  sections,
  selectedStageId,
  connectors = [],
  basePath,
  onSelectStage,
  onChange,
  onEditForm,
}: FlowEditorProps) {
  const tokens = useMemo(() => buildExpressionTokens(sections), [sections]);
  const [selectedEdge, setSelectedEdge] = useState<EdgeSelection | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>([]);
  const flowInstanceRef = useRef<ReactFlowInstance<FlowNode, FlowEdge> | null>(null);

  const layoutPositions = useMemo(() => layoutFlow(flow), [flow]);
  const customLayout = useMemo(() => hasCustomLayout(flow), [flow]);

  const requestFit = useCallback(() => {
    window.setTimeout(() => {
      flowInstanceRef.current?.fitView({ padding: 0.18, duration: 220 });
    }, 70);
  }, []);

  const selectNode = useCallback(
    (stageId: string | null) => {
      setSelectedEdge(null);
      onSelectStage(stageId);
    },
    [onSelectStage],
  );

  const handleEditForm = useCallback(
    (sectionId: string, stageId: string) => {
      setSelectedEdge(null);
      onEditForm(sectionId, stageId);
    },
    [onEditForm],
  );

  const handleAddRouteFromNode = useCallback(
    (stageId: string) => {
      const result = addFlowRoute(flow, stageId);
      onChange(result.flow);
      setSelectedEdge(null);
      onSelectStage(stageId);
    },
    [flow, onChange, onSelectStage],
  );

  const handleAddBranchFromNode = useCallback(
    (stageId: string) => {
      const result = addFlowBranch(flow, stageId);
      onChange(result.flow);
      setSelectedEdge(null);
      onSelectStage(stageId);
    },
    [flow, onChange, onSelectStage],
  );

  const handleAddActionFromNode = useCallback(
    (stageId: string) => {
      const result = addFlowAction(flow, stageId);
      onChange(result.flow);
      setSelectedEdge(null);
      onSelectStage(stageId);
    },
    [flow, onChange, onSelectStage],
  );

  const selectedStage = flow.stages.find((stage) => stage.id === selectedStageId) ?? null;
  const selectedEdgeSource = selectedEdge
    ? flow.stages.find((stage) => stage.id === selectedEdge.source) ?? null
    : null;
  const selectedRouteExists = Boolean(
    selectedEdge &&
      selectedEdgeSource &&
      (selectedEdge.routeIndex !== undefined
        ? selectedEdgeSource.routes?.[selectedEdge.routeIndex] !== undefined
        : selectedEdge.branchIndex !== undefined
          ? selectedEdgeSource.branches?.[selectedEdge.branchIndex] !== undefined
          : Boolean(selectedEdgeSource.next)),
  );
  const selectedEdgeKey = selectedEdge
    ? selectedEdge.routeIndex !== undefined
      ? `route:${selectedEdge.source}:${selectedEdge.routeIndex}`
      : selectedEdge.branchIndex !== undefined
        ? `branch:${selectedEdge.source}:${selectedEdge.branchIndex}`
        : `default:${selectedEdge.source}`
    : "";

  const nodePosition = (stage: FormStage, index: number): { x: number; y: number } => {
    if (customLayout && !isPlaceholderLayout(stage, index) && stage.layout) return stage.layout;
    return layoutPositions[stage.id] ?? stage.layout ?? { x: 64, y: 48 };
  };

  useEffect(() => {
    setNodes(
      flow.stages.map((stage, index) => ({
        id: stage.id,
        type: "stage" as const,
        position: nodePosition(stage, index),
        data: {
          stage,
          index,
          isStart: flow.start === stage.id,
          onEditForm: handleEditForm,
          onSelectStage: selectNode,
          onAddRoute: handleAddRouteFromNode,
          onAddBranch: handleAddBranchFromNode,
          onAddAction: handleAddActionFromNode,
        },
        selected: stage.id === selectedStageId,
      })),
    );
    setEdges(buildEdges(flow, selectedEdgeKey));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    flow,
    selectedStageId,
    selectedEdgeKey,
    customLayout,
    layoutPositions,
    handleEditForm,
    selectNode,
    handleAddRouteFromNode,
    handleAddBranchFromNode,
    handleAddActionFromNode,
    setNodes,
    setEdges,
  ]);

  const addStage = (type: AddableFlowStageType): void => {
    const result = addFlowStage(flow, type, { afterStageId: selectedStageId });
    onChange(applyFlowLayout(result.flow));
    setSelectedEdge(null);
    onSelectStage(result.stageId);
    requestFit();
  };

  const autoLayout = (): void => {
    onChange(applyFlowLayout(flow));
    requestFit();
  };

  const onConnect = useCallback(
    (connection: Connection): void => {
      if (!connection.source || !connection.target || connection.source === connection.target) return;
      const source = flow.stages.find((stage) => stage.id === connection.source);
      if (!source || source.type === "confirmation") return;
      const handle = connection.sourceHandle ?? "default";
      if (handle.startsWith("branch-")) {
        const index = Number(handle.slice("branch-".length));
        if (!Number.isInteger(index) || index < 0) return;
        const branches = [...(source.branches ?? [])];
        while (branches.length <= index) {
          branches.push({ id: routeId("branch"), title: `Branch ${branches.length + 1}`, start: connection.target });
        }
        branches[index] = { ...branches[index]!, start: connection.target };
        onChange(patchFlowStage(flow, source.id, { branches }));
        return;
      }
      if (handle.startsWith("route-")) {
        const index = Number(handle.slice("route-".length));
        if (!Number.isInteger(index) || index < 0) return;
        const routes = [...(source.routes ?? [])];
        while (routes.length <= index) {
          routes.push({
            id: routeId(),
            when: source.type === "condition" ? source.condition?.trim() || "true" : "true",
            next: connection.target,
            label: routes.length === 0 ? "When true" : "Route",
          });
        }
        routes[index] = { ...routes[index]!, next: connection.target };
        onChange(patchFlowStage(flow, source.id, { routes }));
      } else {
        onChange(patchFlowStage(flow, source.id, { next: connection.target }));
      }
    },
    [flow, onChange],
  );

  const handleInit = useCallback((instance: ReactFlowInstance<FlowNode, FlowEdge>) => {
    flowInstanceRef.current = instance;
    window.setTimeout(() => instance.fitView({ padding: 0.18 }), 40);
  }, []);

  const handleNodeDragStop = useCallback(
    (node: FlowNode) => {
      onChange(
        patchFlowStage(flow, node.id, {
          layout: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
        }),
      );
    },
    [flow, onChange],
  );

  const routeCount = flow.stages.reduce((total, stage) => total + (stage.routes?.length ?? 0), 0);
  const branchCount = flow.stages.reduce((total, stage) => total + (stage.branches?.length ?? 0), 0);
  const actionCount = flow.stages.reduce((total, stage) => total + (stage.actions?.length ?? 0), 0);

  return (
    <section className="cf-flow-editor" aria-label="Flow editor">
      <div className="cf-flow-editor__bar">
        <div>
          <h2>Flow editor</h2>
          <p>
            The flow is the service people complete. Select a step to edit its routes and actions, or use{" "}
            <strong>Edit form</strong> on a form step to open the form editor for its questions and conditions.
          </p>
        </div>
        <div className="cf-flow-editor__tools">
          <span className="cf-flow-badges">
            <Badge appearance="tint" color="brand" size="small">
              {flow.stages.length} {flow.stages.length === 1 ? "flow stage" : "flow stages"}
            </Badge>
            <Badge appearance="tint" color="informative" size="small">
              {routeCount} {routeCount === 1 ? "flow route" : "flow routes"}
            </Badge>
            <Badge appearance="tint" color="informative" size="small">
              {branchCount} parallel {branchCount === 1 ? "branch" : "branches"}
            </Badge>
            <Badge appearance="tint" color="informative" size="small">
              {actionCount} {actionCount === 1 ? "flow action" : "flow actions"}
            </Badge>
          </span>
          <div className="cf-flow-editor__buttons" role="group" aria-label="Flow editor actions">
            <Button size="small" appearance="secondary" icon={<AddRegular />} onClick={() => addStage("condition")}>
              Add condition stage
            </Button>
            <Button size="small" appearance="secondary" icon={<AddRegular />} onClick={() => addStage("redirect")}>
              Add redirect stage
            </Button>
            <Button size="small" appearance="secondary" icon={<AddRegular />} onClick={() => addStage("action")}>
              Add action stage
            </Button>
            <Button size="small" appearance="secondary" icon={<AddRegular />} onClick={() => addStage("parallel")}>
              Add parallel stage
            </Button>
            <Button size="small" appearance="secondary" icon={<FlowchartRegular />} onClick={autoLayout}>
              Auto layout
            </Button>
          </div>
        </div>
      </div>

      <div className="cf-flow-workspace">
        <FlowCanvas
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onInit={handleInit}
          onNodeSelect={(node) => selectNode(node.id)}
          onEdgeSelect={(edge) => {
            setSelectedEdge({
              source: edge.source,
              ...(edge.data?.kind === "route" ? { routeIndex: edge.data.routeIndex } : {}),
              ...(edge.data?.kind === "branch" ? { branchIndex: edge.data.branchIndex } : {}),
            });
            onSelectStage(null);
          }}
          onPaneClick={() => selectNode(null)}
          onNodeDragStop={handleNodeDragStop}
        />
        <aside className="cf-flow-panel" aria-label="Flow inspector">
          {selectedStage ? (
            <StageInspector
              flow={flow}
              stage={selectedStage}
              tokens={tokens}
              connectors={connectors}
              basePath={basePath}
              onChange={onChange}
              onSelectStage={onSelectStage}
              onEditForm={onEditForm}
              onDeleteStage={() => {
                setSelectedEdge(null);
                onSelectStage(null);
                requestFit();
              }}
            />
          ) : selectedEdgeSource && selectedRouteExists ? (
            <EdgeInspector
              flow={flow}
              sourceStage={selectedEdgeSource}
              {...(selectedEdge?.routeIndex !== undefined ? { routeIndex: selectedEdge.routeIndex } : {})}
              {...(selectedEdge?.branchIndex !== undefined ? { branchIndex: selectedEdge.branchIndex } : {})}
              tokens={tokens}
              onChange={onChange}
              onClearSelection={() => setSelectedEdge(null)}
            />
          ) : (
            <FlowOverview flow={flow} onSelectStage={(stageId) => selectNode(stageId)} />
          )}
        </aside>
      </div>
    </section>
  );
}
