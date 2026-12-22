import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  useEdgesState,
  useNodesState,
  type Connection,
  type ReactFlowInstance,
} from "@xyflow/react";
import { Button, FluentProvider, webLightTheme } from "@fluentui/react-components";
import {
  FormEngine,
  collectFormImplementationWarnings,
  exportToAchieveTree,
  exportToPowerPages,
  exportToPowerPagesZip,
  isFormDefinition,
  type FormDefinition,
  type FormField,
  type FormImplementationWarning,
  type FormRoute,
  type FormSection,
  type FormStage,
  type FormStageType,
} from "@crownforms/core";
import type { FluentSelectOption } from "@crownforms/designer";
import { VENDOR_LABELS, loadForm, formIdFromSlug, formManifest } from "../corpus";
import { FlowCanvas } from "./FlowCanvas";
import { ImportErrorBanner, SavedDrafts } from "./FlowDialogs";
import { buildEdges } from "./FlowEdges";
import { FlowToolbar } from "./FlowToolbar";
import { ImplementationWarnings } from "./ImplementationWarnings";
import {
  ACTION_TYPES,
  FIELD_TYPES,
  buildExpressionTokens,
  downloadBlob,
  ensureFlow,
  nextId,
  routeId,
  type ExpressionSharedProps,
  type FlowEdge,
  type FlowNode,
  type Selection,
} from "./helpers";
import { EdgeInspector, ServiceInspector } from "./InspectorPanels";
import { layoutFlow } from "./layout";
import { StageInspector } from "./StageInspector";
import {
  createBlankForm,
  getFlowDraft,
  newFlowDraftId,
  readFlowDrafts,
  saveFlowDraft,
  type FlowDraftRecord,
} from "./store";
import "./styles";

export interface FlowDesignerPageProps {
  slug: string;
  onExit: () => void;
}

export function FlowDesignerPage({ slug, onExit }: FlowDesignerPageProps) {
  const id = formIdFromSlug(slug);
  const [formState, setFormState] = useState<FormDefinition | null>(null);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [sourceLabel, setSourceLabel] = useState("Loading flow…");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Selection>(null);
  const [saveMessage, setSaveMessage] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [draftList, setDraftList] = useState<Record<string, FlowDraftRecord>>({});
  const [powerPagesSchema, setPowerPagesSchema] = useState<"classic" | "modern">("classic");
  const [jumpHighlight, setJumpHighlight] = useState<{
    warningId: string;
    stageId?: string;
    fieldKey?: string;
    actionIndex?: number;
    routeIndex?: number;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const flowInstanceRef = useRef<ReactFlowInstance<FlowNode, FlowEdge> | null>(null);

  const requestFit = useCallback(() => {
    window.setTimeout(() => {
      flowInstanceRef.current?.fitView({ padding: 0.18, duration: 220 });
    }, 70);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      setFormState(null);
      setLoadError(null);
      setSelected(null);
      setImportError(null);
      setDraftList(readFlowDrafts());
      if (id === "new") {
        setFormState(createBlankForm());
        setDraftId(null);
        setSourceLabel("New service");
        return;
      }
      if (id.startsWith("local:")) {
        const localId = id.slice("local:".length);
        const draft = getFlowDraft(localId);
        if (!draft) {
          setLoadError(`No saved flow draft named "${localId}" exists in this browser.`);
          return;
        }
        ensureFlow(draft);
        setFormState(draft);
        setDraftId(localId);
        setSourceLabel("Saved flow draft");
        return;
      }
      const entry = formManifest.entries.find((candidate) => candidate.id === id);
      if (!entry) {
        setLoadError(`No form or flow named "${id}" was found in the sample library.`);
        return;
      }
      try {
        const loaded = structuredClone(await loadForm(id));
        if (cancelled) return;
        ensureFlow(loaded);
        // Converted examples carry placeholder positions; always arrange them
        // with the layered layout so branching flows read top-to-bottom.
        const positions = layoutFlow(loaded.flow!);
        for (const stage of loaded.flow!.stages) stage.layout = positions[stage.id] ?? stage.layout;
        setFormState(loaded);
        setDraftId(null);
        setSourceLabel(`${VENDOR_LABELS[entry.vendor] ?? entry.vendor} import · ${entry.title}`);
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error));
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [id]);

  const selectedNodeId = selected?.kind === "node" ? selected.id : "";
  const selectedEdgeKey =
    selected?.kind === "edge"
      ? selected.routeIndex === undefined
        ? `default:${selected.source}`
        : `route:${selected.source}:${selected.routeIndex}`
      : "";
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>([]);

  useEffect(() => {
    if (!formState?.flow) {
      setNodes([]);
      setEdges([]);
      return;
    }
    const flow = formState.flow;
    setNodes(
      flow.stages.map((stage) => ({
        id: stage.id,
        type: "stage" as const,
        position: stage.layout ?? { x: 64, y: 48 },
        data: { stage, isStart: flow.start === stage.id },
        selected: stage.id === selectedNodeId,
      })),
    );
    setEdges(buildEdges(flow, selectedEdgeKey));
  }, [formState, selectedNodeId, selectedEdgeKey, setNodes, setEdges]);

  const expressionTokens = useMemo(() => (formState ? buildExpressionTokens(formState) : []), [formState]);
  const implementationWarnings = useMemo(
    () => (formState ? collectFormImplementationWarnings(formState) : []),
    [formState],
  );

  const previewEngine = useMemo(() => (formState ? new FormEngine(formState) : null), [formState]);
  const evaluateToken = useCallback((path: string) => previewEngine?.getValue(path), [previewEngine]);
  const expressionProps = useMemo<ExpressionSharedProps>(
    () => ({ dialect: "crown", tokens: expressionTokens, evaluateToken }),
    [expressionTokens, evaluateToken],
  );

  const mutate = useCallback((change: (draft: FormDefinition) => void) => {
    setFormState((current) => {
      if (!current) return current;
      const next = structuredClone(current);
      ensureFlow(next);
      change(next);
      return next;
    });
    setSaveMessage("");
  }, []);

  const selectedStage =
    selected?.kind === "node" && formState?.flow ? formState.flow.stages.find((stage) => stage.id === selected.id) : undefined;
  const selectedEdgeSource = selected?.kind === "edge" ? formState?.flow?.stages.find((stage) => stage.id === selected.source) : undefined;
  const selectedRoute =
    selected?.kind === "edge" && selected.routeIndex !== undefined ? selectedEdgeSource?.routes?.[selected.routeIndex] : undefined;

  const openPreview = (): void => {
    if (!formState) return;
    const targetId = draftId ?? newFlowDraftId();
    saveFlowDraft(targetId, formState);
    setDraftId(targetId);
    window.location.href = `/?form=${encodeURIComponent(`form:local:${targetId}`)}`;
  };

  const saveDraft = (): void => {
    if (!formState) return;
    const targetId = draftId ?? newFlowDraftId();
    const record = saveFlowDraft(targetId, formState);
    setDraftId(targetId);
    setDraftList(readFlowDrafts());
    setSaveMessage(`Draft saved (${new Date(record.savedAt).toLocaleTimeString("en-GB")}).`);
  };

  const startNewFlow = (): void => {
    const blank = createBlankForm();
    ensureFlow(blank);
    setFormState(blank);
    setDraftId(null);
    setSelected(null);
    setSaveMessage("Started a new blank service.");
    requestFit();
  };

  const exportJson = (): void => {
    if (!formState) return;
    downloadBlob(new Blob([`${JSON.stringify(formState, null, 2)}\n`], { type: "application/json" }), `${formState.id || "service"}.crownforms.json`);
    setSaveMessage("Exported form JSON.");
  };

  const exportAchieve = (): void => {
    if (!formState) return;
    downloadBlob(new Blob([`${JSON.stringify(exportToAchieveTree(formState), null, 2)}\n`], { type: "application/json" }), `${formState.id || "service"}.achieve.json`);
    setSaveMessage("Exported AchieveForms JSON.");
  };

  const exportPowerPages = (): void => {
    if (!formState) return;
    const options = { schema: powerPagesSchema };
    const result = exportToPowerPages(formState, options);
    const zip = exportToPowerPagesZip(formState, options);
    downloadBlob(
      new Blob([zip as BlobPart], { type: "application/zip" }),
      `${formState.id || "service"}.${powerPagesSchema}.powerpages.zip`,
    );
    const label = powerPagesSchema === "modern" ? "modern Power Pages" : "classic Power Pages";
    setSaveMessage(
      result.issues.length > 0
        ? `Exported ${label} ZIP with ${result.issues.length} warning${result.issues.length === 1 ? "" : "s"}.`
        : `Exported ${label} ZIP.`,
    );
  };

  const importJson = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      if (!isFormDefinition(parsed)) {
        setImportError("That file is not a CrownForms form definition (missing format or sections).");
        return;
      }
      const next = structuredClone(parsed);
      ensureFlow(next);
      setFormState(next);
      setDraftId(null);
      setSelected(null);
      setImportError(null);
      setSaveMessage(`Imported ${file.name}.`);
      requestFit();
    } catch (error) {
      setImportError(error instanceof Error ? error.message : String(error));
    } finally {
      event.currentTarget.value = "";
    }
  };

  const updateStage = (stageId: string, update: (stage: FormStage, draft: FormDefinition) => void): void => {
    mutate((draft) => {
      const stage = draft.flow!.stages.find((candidate) => candidate.id === stageId);
      if (stage) update(stage, draft);
    });
  };

  const connectStages = (source: FormStage, targetId: string): void => {
    if (source.type === "confirmation" || source.id === targetId) return;
    if (source.type === "condition") {
      if (!source.next && !(source.routes?.length)) {
        source.next = targetId;
        return;
      }
      source.routes = [
        ...(source.routes ?? []),
        { id: routeId(), when: source.condition?.trim() || "true", next: targetId, label: "Route" },
      ];
      return;
    }
    source.next = targetId;
  };

  const onConnect = useCallback(
    (connection: Connection): void => {
      if (!connection.source || !connection.target || connection.source === connection.target) return;
      mutate((draft) => {
        const source = draft.flow!.stages.find((stage) => stage.id === connection.source);
        if (!source || source.type === "confirmation") return;
        const handle = connection.sourceHandle ?? "default";
        if (handle.startsWith("route-")) {
          const index = Number(handle.slice("route-".length));
          if (!Number.isInteger(index) || index < 0) return;
          source.routes = [...(source.routes ?? [])];
          while (source.routes.length <= index) {
            source.routes.push({
              id: routeId(),
              when: source.type === "condition" ? (source.condition?.trim() || "true") : "true",
              next: connection.target!,
              label: source.routes.length === 0 ? "When true" : "Route",
            });
          }
          source.routes[index] = { ...source.routes[index]!, next: connection.target };
        } else {
          // The bottom handle is the default / next step.
          source.next = connection.target;
        }
      });
    },
    [mutate],
  );

  const addStage = (type: FormStageType): void => {
    if (!formState) return;
    mutate((draft) => {
      const flow = draft.flow!;
      const existing = flow.stages.map((stage) => stage.id);
      const stageId = nextId(`stage-${type}`, existing);
      const sourceStage =
        selected?.kind === "node" ? flow.stages.find((candidate) => candidate.id === selected.id) : undefined;
      const fallbackTarget =
        sourceStage && sourceStage.type !== "confirmation"
          ? sourceStage.next ?? sourceStage.routes?.[0]?.next ?? "confirmation"
          : flow.stages.find((stage) => stage.id !== sourceStage?.id)?.id ?? "confirmation";
      const title =
        type === "form"
          ? "New form step"
          : type === "condition"
            ? "New condition"
            : type === "redirect"
              ? "New redirect"
              : type === "action"
                ? "New action"
                : "Confirmation";
      let stage: FormStage;
      if (type === "form") {
        const sectionId = nextId("section", draft.sections.map((section) => section.id));
        const section: FormSection = { id: sectionId, title, fields: [] };
        draft.sections.push(section);
        stage = { id: stageId, title, type, sectionId: section.id, next: fallbackTarget };
      } else if (type === "condition") {
        stage = {
          id: stageId,
          title,
          type,
          condition: "true",
          routes: [{ id: routeId(), when: "true", next: fallbackTarget, label: "When true" }],
          next: "confirmation",
        };
      } else if (type === "redirect") {
        stage = {
          id: stageId,
          title,
          type,
          next: null,
          actions: [{ id: routeId("redirect"), type: "redirect", title: "Redirect", config: { url: "https://example.gov.uk/" } }],
        };
      } else if (type === "action") {
        stage = {
          id: stageId,
          title,
          type,
          next: fallbackTarget === stageId ? "confirmation" : fallbackTarget,
          actions: [{ id: routeId("action"), type: "webhook", title: "Call webhook", config: { url: "https://example.gov.uk/api" } }],
        };
      } else {
        stage = { id: stageId, title, type: "confirmation", next: null };
      }
      flow.stages.push(stage);
      if (!flow.start) flow.start = stage.id;
      if (sourceStage && sourceStage.type !== "confirmation" && type !== "confirmation") {
        if (sourceStage.type === "condition" && sourceStage.next) {
          sourceStage.routes = [
            ...(sourceStage.routes ?? []),
            {
              id: routeId(),
              when: sourceStage.condition?.trim() || "true",
              next: stage.id,
              label: "Route",
            },
          ];
        } else {
          connectStages(sourceStage, stage.id);
        }
      }
      const positions = layoutFlow(flow);
      for (const candidate of flow.stages) candidate.layout = positions[candidate.id] ?? candidate.layout;
      setSelected({ kind: "node", id: stage.id });
    });
    requestFit();
  };

  const deleteStage = (stageId: string): void => {
    mutate((draft) => {
      const flow = draft.flow!;
      flow.stages = flow.stages.filter((stage) => stage.id !== stageId);
      for (const stage of flow.stages) {
        if (stage.next === stageId) stage.next = null;
        if (stage.routes) stage.routes = stage.routes.filter((route) => route.next !== stageId);
      }
      if (flow.start === stageId) flow.start = flow.stages[0]?.id ?? "";
      const positions = layoutFlow(flow);
      for (const candidate of flow.stages) candidate.layout = positions[candidate.id] ?? candidate.layout;
    });
    setSelected(null);
    requestFit();
  };

  const addRoute = (stageId: string): void => {
    mutate((draft) => {
      const flow = draft.flow!;
      const stage = flow.stages.find((candidate) => candidate.id === stageId);
      if (!stage) return;
      const targets = flow.stages.filter((candidate) => candidate.id !== stageId);
      const fallback = targets.find((candidate) => candidate.id !== "confirmation") ?? targets[0];
      stage.routes = [
        ...(stage.routes ?? []),
        { id: routeId(), when: "true", next: fallback?.id ?? "confirmation", label: "Route" },
      ];
    });
  };

  const updateRoute = (stageId: string, routeIndex: number, patch: Partial<FormRoute>): void => {
    mutate((draft) => {
      const stage = draft.flow!.stages.find((candidate) => candidate.id === stageId);
      const route = stage?.routes?.[routeIndex];
      if (!route) return;
      Object.assign(route, patch);
    });
  };

  const deleteRoute = (stageId: string, routeIndex: number): void => {
    mutate((draft) => {
      const stage = draft.flow!.stages.find((candidate) => candidate.id === stageId);
      if (stage?.routes) stage.routes.splice(routeIndex, 1);
    });
    setSelected(null);
  };

  const updateField = (stageId: string, fieldIndex: number, patch: Partial<FormField>): void => {
    mutate((draft) => {
      const stage = draft.flow!.stages.find((candidate) => candidate.id === stageId);
      const section = draft.sections.find((candidate) => candidate.id === stage?.sectionId);
      const field = section?.fields[fieldIndex];
      if (field) Object.assign(field, patch);
    });
  };

  const addField = (stageId: string): void => {
    mutate((draft) => {
      const stage = draft.flow!.stages.find((candidate) => candidate.id === stageId);
      const section = draft.sections.find((candidate) => candidate.id === stage?.sectionId);
      if (!section) return;
      const key = nextId("question", section.fields.map((field) => field.key));
      section.fields.push({ key, type: "text", label: "New question" });
    });
  };

  const deleteField = (stageId: string, fieldIndex: number): void => {
    mutate((draft) => {
      const stage = draft.flow!.stages.find((candidate) => candidate.id === stageId);
      const section = draft.sections.find((candidate) => candidate.id === stage?.sectionId);
      section?.fields.splice(fieldIndex, 1);
    });
  };

  const autoLayout = (): void => {
    mutate((draft) => {
      const positions = layoutFlow(draft.flow!);
      for (const stage of draft.flow!.stages) stage.layout = positions[stage.id] ?? stage.layout;
    });
    setSaveMessage("Auto-arranged stages.");
    requestFit();
  };

  const updateFormDetails = (patch: Partial<Pick<FormDefinition, "title" | "name" | "description">>): void => {
    mutate((draft) => {
      Object.assign(draft, patch);
    });
  };

  const handleInit = useCallback((instance: ReactFlowInstance<FlowNode, FlowEdge>) => {
    flowInstanceRef.current = instance;
    window.setTimeout(() => instance.fitView({ padding: 0.18 }), 40);
  }, []);

  const handleEdgeSelect = useCallback((edge: FlowEdge) => {
    const data = edge.data;
    setSelected({ kind: "edge", source: edge.source, routeIndex: data?.kind === "route" ? data.routeIndex : undefined });
  }, []);

  // Clear a jump highlight once the user selects a different stage/route.
  useEffect(() => {
    if (!jumpHighlight || !selected || !jumpHighlight.stageId) return;
    if (selected.kind === "edge") {
      if (jumpHighlight.stageId === selected.source && jumpHighlight.routeIndex === selected.routeIndex) return;
    } else if (selected.kind === "node" && selected.id === jumpHighlight.stageId) {
      return;
    }
    setJumpHighlight(null);
  }, [selected, jumpHighlight]);

  const jumpToWarning = useCallback(
    (warning: FormImplementationWarning) => {
      if (!formState?.flow) return;
      const location = warning.location;
      let stageId = location.stageId;
      if (!stageId && location.sectionId) {
        stageId = formState.flow.stages.find(
          (stage) => stage.type === "form" && stage.sectionId === location.sectionId,
        )?.id;
      }
      if (!stageId) {
        setJumpHighlight({ warningId: warning.id });
        return;
      }
      if (location.stageId && location.routeIndex !== undefined) {
        setSelected({ kind: "edge", source: location.stageId, routeIndex: location.routeIndex });
        setJumpHighlight({
          warningId: warning.id,
          stageId: location.stageId,
          routeIndex: location.routeIndex,
        });
      } else {
        setSelected({ kind: "node", id: stageId });
        setJumpHighlight({
          warningId: warning.id,
          stageId,
          ...(location.fieldKey ? { fieldKey: location.fieldKey } : {}),
          ...(location.actionIndex !== undefined ? { actionIndex: location.actionIndex } : {}),
        });
      }
      const flow = flowInstanceRef.current;
      if (flow) {
        try {
          flow.fitView({ nodes: [{ id: stageId }], padding: 0.45, duration: 250 });
        } catch {
          // Fitting is a visual convenience; selection still updates the inspector.
        }
      }
    },
    [formState],
  );

  // Scroll the affected field/action/route card into view and move focus to it.
  useEffect(() => {
    if (!jumpHighlight) return;
    const timer = window.setTimeout(() => {
      const panel = document.querySelector<HTMLElement>(".cf-flow-panel");
      let target: HTMLElement | null = null;
      if (jumpHighlight.fieldKey) {
        for (const candidate of Array.from(document.querySelectorAll<HTMLElement>("[data-flow-field-key]"))) {
          if (candidate.dataset.flowFieldKey === jumpHighlight.fieldKey) {
            target = candidate;
            break;
          }
        }
      } else if (jumpHighlight.actionIndex !== undefined) {
        target =
          panel?.querySelector<HTMLElement>(`[data-flow-action-index="${jumpHighlight.actionIndex}"]`) ?? null;
      } else if (jumpHighlight.routeIndex !== undefined) {
        target =
          panel?.querySelector<HTMLElement>(`[data-flow-route-index="${jumpHighlight.routeIndex}"]`) ?? null;
      }
      if (target) {
        target.scrollIntoView({ block: "center" });
        target.focus({ preventScroll: true });
      } else if (panel) {
        panel.scrollTo({ top: 0 });
      }
    }, 90);
    return () => window.clearTimeout(timer);
  }, [jumpHighlight, selected]);

  const handleNodeDragStop = useCallback(
    (node: FlowNode) => {
      mutate((draft) => {
        const stage = draft.flow!.stages.find((candidate) => candidate.id === node.id);
        if (stage) stage.layout = { x: Math.round(node.position.x), y: Math.round(node.position.y) };
      });
    },
    [mutate],
  );

  const loadSavedDraft = (value: string): void => {
    const draft = getFlowDraft(value);
    if (!draft) return;
    ensureFlow(draft);
    setFormState(draft);
    setDraftId(value);
    setSourceLabel("Saved flow draft");
    setSelected(null);
    setSaveMessage("Loaded saved draft.");
    requestFit();
  };

  if (loadError) {
    return (
      <div className="cf-flow-page">
        <div className="cf-flow-header">
          <Button appearance="secondary" onClick={onExit}>
            Back to forms
          </Button>
          <h1>Flow designer</h1>
        </div>
        <div className="cf-flow-empty" role="alert">
          <p>{loadError}</p>
          <Button appearance="primary" onClick={onExit}>
            Return to the landing page
          </Button>
        </div>
      </div>
    );
  }

  if (!formState) {
    return (
      <div className="cf-flow-page">
        <div className="cf-flow-empty" role="status">
          Loading flow designer…
        </div>
      </div>
    );
  }

  const flow = formState.flow!;
  const sectionOptions: FluentSelectOption[] = formState.sections.map((section) => ({ value: section.id, text: section.title || section.id }));
  const fieldTypeOptions: FluentSelectOption[] = FIELD_TYPES.map((type) => ({ value: type, text: type }));
  const actionTypeOptions: FluentSelectOption[] = ACTION_TYPES.map((type) => ({ value: type, text: type }));
  const draftOptions: FluentSelectOption[] = Object.values(draftList).map((draft) => ({
    value: draft.id,
    text: `${draft.form.title ?? draft.form.name ?? draft.id} (${new Date(draft.savedAt).toLocaleString("en-GB")})`,
  }));
  const selectedStageSection =
    selectedStage?.type === "form" ? formState.sections.find((section) => section.id === selectedStage.sectionId) : undefined;
  const routeTargetOptions = (stageId: string): FluentSelectOption[] =>
    flow.stages.filter((stage) => stage.id !== stageId).map((stage) => ({ value: stage.id, text: `${stage.title} (${stage.type})` }));

  return (
    <FluentProvider theme={webLightTheme}>
      <div className="cf-flow-page">
        <FlowToolbar
          title={formState.title ?? formState.name}
          sourceLabel={sourceLabel}
          stageCount={flow.stages.length}
          draftId={draftId}
          powerPagesSchema={powerPagesSchema}
          saveMessage={saveMessage}
          fileInputRef={fileInputRef}
          onBack={onExit}
          onSaveDraft={saveDraft}
          onOpenPreview={openPreview}
          onAddStage={addStage}
          onAutoLayout={autoLayout}
          onStartNewFlow={startNewFlow}
          onImportJson={importJson}
          onExportJson={exportJson}
          onExportAchieve={exportAchieve}
          onExportPowerPages={exportPowerPages}
          onPowerPagesSchemaChange={setPowerPagesSchema}
        />
        <ImportErrorBanner message={importError} />
        <ImplementationWarnings
          warnings={implementationWarnings}
          activeWarningId={jumpHighlight?.warningId ?? null}
          onJump={jumpToWarning}
        />
        <div className="cf-flow-workspace">
          <FlowCanvas
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onInit={handleInit}
            onNodeSelect={(node) => setSelected({ kind: "node", id: node.id })}
            onEdgeSelect={handleEdgeSelect}
            onPaneClick={() => setSelected(null)}
            onNodeDragStop={handleNodeDragStop}
          />
          <aside className="cf-flow-panel" aria-label="Flow inspector">
            {selected?.kind === "node" && selectedStage ? (
              <StageInspector
                stage={selectedStage}
                stageCount={flow.stages.length}
                selectedSection={selectedStageSection}
                stages={flow.stages}
                sectionOptions={sectionOptions}
                fieldTypeOptions={fieldTypeOptions}
                actionTypeOptions={actionTypeOptions}
                routeTargetOptions={routeTargetOptions}
                expressionProps={expressionProps}
                onMutate={mutate}
                onUpdateStage={updateStage}
                onUpdateField={updateField}
                onAddField={addField}
                onDeleteField={deleteField}
                onAddRoute={addRoute}
                onUpdateRoute={updateRoute}
                onDeleteRoute={deleteRoute}
                onDeleteStage={deleteStage}
                highlightedFieldKey={jumpHighlight?.fieldKey ?? null}
                highlightedActionIndex={jumpHighlight?.actionIndex ?? null}
                highlightedRouteIndex={jumpHighlight?.routeIndex ?? null}
              />
            ) : selected?.kind === "edge" && selectedEdgeSource ? (
              <EdgeInspector
                edgeSource={selectedEdgeSource}
                route={selectedRoute}
                routeIndex={selected.routeIndex}
                stages={flow.stages}
                routeTargetOptions={routeTargetOptions}
                expressionProps={expressionProps}
                onUpdateRoute={updateRoute}
                onDeleteRoute={deleteRoute}
                onDeleteDefault={() => {
                  updateStage(selectedEdgeSource.id, (stage) => { stage.next = null; });
                  setSelected(null);
                }}
              />
            ) : (
              <ServiceInspector
                formState={formState}
                stages={flow.stages}
                onUpdateFormDetails={updateFormDetails}
                onSelectStage={(stageId) => setSelected({ kind: "node", id: stageId })}
              />
            )}
            <SavedDrafts draftOptions={draftOptions} onLoadDraft={loadSavedDraft} />
          </aside>
        </div>
      </div>
    </FluentProvider>
  );
}

export default FlowDesignerPage;
