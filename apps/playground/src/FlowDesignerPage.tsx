import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  Button,
  Checkbox,
  FluentProvider,
  Input,
  Textarea,
  webLightTheme,
} from "@fluentui/react-components";
import { AddRegular, DeleteRegular, PlayRegular, SaveRegular } from "@fluentui/react-icons";
import {
  NeutralFormEngine,
  exportNeutralToAchieveTree,
  exportNeutralToPowerPages,
  exportNeutralToPowerPagesZip,
  isNeutralForm,
  toNeutralIdentifier,
  type NeutralAction,
  type NeutralField,
  type NeutralFieldType,
  type NeutralFlow,
  type NeutralForm,
  type NeutralRoute,
  type NeutralSection,
  type NeutralStage,
  type NeutralStageType,
} from "@crownforms/core";
import { ExpressionEditor, type FormulaToken } from "./ExpressionEditor";
import { FluentSelect, type FluentSelectOption } from "./FluentSelect";
import { VENDOR_LABELS, loadNeutralCorpusForm, neutralIdFromSlug, neutralManifest } from "./corpus";
import { ensureFlowLayout, layoutFlow } from "./flow-layout";
import {
  createBlankNeutralForm,
  getFlowDraft,
  newFlowDraftId,
  readFlowDrafts,
  saveFlowDraft,
  type FlowDraftRecord,
} from "./flow-store";
import "./flow-designer.css";

interface FlowDesignerPageProps {
  slug: string;
  onExit: () => void;
}

interface StageNodeData extends Record<string, unknown> {
  stage: NeutralStage;
  isStart: boolean;
}
type FlowNode = Node<StageNodeData, "stage">;
interface FlowEdgeData extends Record<string, unknown> {
  kind: "default" | "route";
  routeIndex?: number;
}
type FlowEdge = Edge<FlowEdgeData>;
type Selection =
  | { kind: "node"; id: string }
  | { kind: "edge"; source: string; routeIndex?: number }
  | null;

const STAGE_TYPE_LABELS: Record<NeutralStageType, string> = {
  form: "Form step",
  condition: "Condition",
  redirect: "Redirect",
  action: "Action",
  confirmation: "Confirmation",
};

const FIELD_TYPES: NeutralFieldType[] = [
  "text",
  "textarea",
  "number",
  "date",
  "datetime",
  "time",
  "radio",
  "checkboxes",
  "checkbox",
  "select",
  "file",
  "hidden",
  "html",
  "static",
  "heading",
  "divider",
  "calculated",
  "richText",
  "map",
  "lookup",
];

const ACTION_TYPES = ["email", "message", "redirect", "webhook", "database", "save", "integration", "setValue", "custom"];

function nextId(prefix: string, existing: Iterable<string>): string {
  const used = new Set(existing);
  let index = 1;
  while (used.has(`${prefix}-${index}`)) index += 1;
  return `${prefix}-${index}`;
}

function routeId(prefix = "route"): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Give imported or legacy forms a linear flow derived from their sections. */
function ensureFlow(form: NeutralForm): NeutralFlow {
  if (form.flow && form.flow.stages.length > 0) {
    ensureFlowLayout(form.flow);
    return form.flow;
  }
  const used = new Set<string>();
  const stages: NeutralStage[] = [];
  for (const [index, section] of form.sections.entries()) {
    let base = `stage-${toNeutralIdentifier(section.id || section.title || `section_${index + 1}`, "stage")}`;
    while (used.has(base)) base = `${base}_${used.size + 1}`;
    used.add(base);
    stages.push({
      id: base,
      title: section.title,
      type: "form",
      sectionId: section.id,
      next: null,
      layout: { x: 80 + index * 300, y: 120 },
    });
  }
  for (const [index, stage] of stages.entries()) {
    stage.next = stages[index + 1]?.id ?? "confirmation";
  }
  stages.push({ id: "confirmation", title: "Confirmation", type: "confirmation", next: null });
  form.flow = {
    id: `${form.id || "form"}-flow`,
    name: `${form.title ?? form.name ?? "Service"} flow`,
    start: stages[0]?.id ?? "confirmation",
    stages,
    metadata: { sourceVendor: form.metadata?.source?.vendor ?? "crownforms" },
  };
  // Layout overwrites placeholder positions, so make sure the flow looks freshly built.
  for (const stage of stages) delete stage.layout;
  ensureFlowLayout(form.flow);
  return form.flow;
}

function shortenLabel(text: string, max = 30): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function routeHandleTop(index: number, count: number): string {
  return `${Math.round(((index + 1) / (count + 1)) * 100)}%`;
}

function buildEdges(flow: NeutralFlow, selectedEdgeKey = ""): FlowEdge[] {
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
  }
  return edges;
}

function StageNode({ data, selected }: NodeProps<FlowNode>) {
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

const nodeTypes = { stage: StageNode };

function ConfigJsonEditor({ action, onChange }: { action: NeutralAction; onChange: (config: Record<string, unknown>) => void }) {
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

export function FlowDesignerPage({ slug, onExit }: FlowDesignerPageProps) {
  const id = neutralIdFromSlug(slug);
  const [formState, setFormState] = useState<NeutralForm | null>(null);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [sourceLabel, setSourceLabel] = useState("Loading flow…");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Selection>(null);
  const [saveMessage, setSaveMessage] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [draftList, setDraftList] = useState<Record<string, FlowDraftRecord>>({});
  const [powerPagesSchema, setPowerPagesSchema] = useState<"classic" | "modern">("classic");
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
        setFormState(createBlankNeutralForm());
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
      const entry = neutralManifest.entries.find((candidate) => candidate.id === id);
      if (!entry) {
        setLoadError(`No form or flow named "${id}" was found in the sample library.`);
        return;
      }
      try {
        const loaded = structuredClone(await loadNeutralCorpusForm(id));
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

  const expressionTokens = useMemo<FormulaToken[]>(() => {
    if (!formState) return [];
    const tokens: FormulaToken[] = [];
    const seen = new Set<string>();
    const add = (path: string, label: string, kind: FormulaToken["kind"]) => {
      if (!path || seen.has(path)) return;
      seen.add(path);
      tokens.push({ path, label, kind });
    };
    add("today", "Today's date (use today())", "builtin");
    add("now", "Current date and time (use now())", "builtin");
    const walk = (fields: NeutralField[], prefix: string): void => {
      for (const field of fields) {
        const label = field.label?.trim() || field.key;
        add(field.key, prefix ? `${label} (${field.key})` : label, "field");
        if (field.children?.length) walk(field.children, field.type === "repeater" ? "inside a repeater: " : "grouped: ");
      }
    };
    for (const section of formState.sections) walk(section.fields, "");
    return tokens;
  }, [formState]);

  const previewEngine = useMemo(() => (formState ? new NeutralFormEngine(formState) : null), [formState]);
  const evaluateToken = useCallback((path: string) => previewEngine?.getValue(path), [previewEngine]);
  const expressionProps = useMemo(
    () => ({ dialect: "crown" as const, tokens: expressionTokens, evaluateToken }),
    [expressionTokens, evaluateToken],
  );

  const mutate = useCallback((change: (draft: NeutralForm) => void) => {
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
    window.location.href = `/?form=${encodeURIComponent(`neutral:local:${targetId}`)}`;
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
    const blank = createBlankNeutralForm();
    ensureFlow(blank);
    setFormState(blank);
    setDraftId(null);
    setSelected(null);
    setSaveMessage("Started a new blank service.");
    requestFit();
  };

  const downloadBlob = (blob: Blob, filename: string): void => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const exportJson = (): void => {
    if (!formState) return;
    downloadBlob(new Blob([`${JSON.stringify(formState, null, 2)}\n`], { type: "application/json" }), `${formState.id || "service"}.crownforms.json`);
    setSaveMessage("Exported form JSON.");
  };

  const exportAchieve = (): void => {
    if (!formState) return;
    downloadBlob(new Blob([`${JSON.stringify(exportNeutralToAchieveTree(formState), null, 2)}\n`], { type: "application/json" }), `${formState.id || "service"}.achieve.json`);
    setSaveMessage("Exported AchieveForms JSON.");
  };

  const exportPowerPages = (): void => {
    if (!formState) return;
    const options = { schema: powerPagesSchema };
    const result = exportNeutralToPowerPages(formState, options);
    const zip = exportNeutralToPowerPagesZip(formState, options);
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
      if (!isNeutralForm(parsed)) {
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

  const updateStage = (stageId: string, update: (stage: NeutralStage, draft: NeutralForm) => void): void => {
    mutate((draft) => {
      const stage = draft.flow!.stages.find((candidate) => candidate.id === stageId);
      if (stage) update(stage, draft);
    });
  };

  const connectStages = (source: NeutralStage, targetId: string): void => {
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

  const addStage = (type: NeutralStageType): void => {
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
      let stage: NeutralStage;
      if (type === "form") {
        const sectionId = nextId("section", draft.sections.map((section) => section.id));
        const section: NeutralSection = { id: sectionId, title, fields: [] };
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

  const updateRoute = (stageId: string, routeIndex: number, patch: Partial<NeutralRoute>): void => {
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

  const updateField = (stageId: string, fieldIndex: number, patch: Partial<NeutralField>): void => {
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

  const updateFormDetails = (patch: Partial<Pick<NeutralForm, "title" | "name" | "description">>): void => {
    mutate((draft) => {
      Object.assign(draft, patch);
    });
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
  const stageOptions: FluentSelectOption[] = [
    { value: "", text: "(End / check answers)" },
    ...flow.stages.map((stage) => ({ value: stage.id, text: `${stage.title} (${stage.type})` })),
  ];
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
        <header className="cf-flow-header">
          <Button appearance="secondary" onClick={onExit}>
            Back to forms
          </Button>
          <div className="cf-flow-title">
            <h1>{formState.title ?? formState.name}</h1>
            <span>
              Flow designer · {sourceLabel} · {flow.stages.length} stages
              {draftId ? ` · draft ${draftId}` : ""}
            </span>
          </div>
          <div className="cf-flow-toolbar">
            <Button icon={<SaveRegular />} appearance="primary" onClick={saveDraft}>
              Save draft
            </Button>
            <Button icon={<PlayRegular />} onClick={openPreview}>
              Preview flow
            </Button>
            <Button icon={<AddRegular />} appearance="outline" onClick={() => addStage("form")}>
              Add form step
            </Button>
            <Button appearance="outline" onClick={() => addStage("condition")}>
              Add condition
            </Button>
            <Button appearance="outline" onClick={() => addStage("redirect")}>
              Add redirect
            </Button>
            <Button appearance="outline" onClick={() => addStage("action")}>
              Add action
            </Button>
            <Button appearance="outline" onClick={autoLayout}>
              Auto layout
            </Button>
            <Button appearance="outline" onClick={startNewFlow}>
              New flow
            </Button>
            <Button appearance="outline" onClick={() => fileInputRef.current?.click()}>
              Import JSON
            </Button>
            <Button appearance="outline" onClick={exportJson}>
              Export form JSON
            </Button>
            <Button appearance="outline" onClick={exportAchieve}>
              Export AchieveForms JSON
            </Button>
            <div className="cf-flow-export-select">
              <FluentSelect
                ariaLabel="Power Pages schema"
                value={powerPagesSchema}
                options={[
                  { value: "classic", text: "Classic Power Pages (standard data model)" },
                  { value: "modern", text: "Modern Power Pages (enhanced data model)" },
                ]}
                onChange={(value) => setPowerPagesSchema(value === "modern" ? "modern" : "classic")}
              />
            </div>
            <Button appearance="outline" onClick={exportPowerPages}>
              Export Power Pages ZIP
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="cf-flow-hidden-file"
              aria-label="Import form JSON file"
              onChange={(event) => void importJson(event)}
            />
            {saveMessage ? (
              <span className="cf-flow-ok" role="status">
                {saveMessage}
              </span>
            ) : null}
          </div>
        </header>
        {importError ? (
          <div className="cf-flow-error" role="alert" style={{ padding: "4px 16px" }}>
            {importError}
          </div>
        ) : null}
        <div className="cf-flow-workspace">
          <div className="cf-flow-canvas">
            <ReactFlow<FlowNode, FlowEdge>
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onInit={(instance) => {
                flowInstanceRef.current = instance;
                window.setTimeout(() => instance.fitView({ padding: 0.18 }), 40);
              }}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              onNodeClick={(_event, node) => setSelected({ kind: "node", id: node.id })}
              onEdgeClick={(_event, edge) => {
                const data = edge.data;
                setSelected({ kind: "edge", source: edge.source, routeIndex: data?.kind === "route" ? data.routeIndex : undefined });
              }}
              onPaneClick={() => setSelected(null)}
              onNodeDragStop={(_event, node) => {
                mutate((draft) => {
                  const stage = draft.flow!.stages.find((candidate) => candidate.id === node.id);
                  if (stage) stage.layout = { x: Math.round(node.position.x), y: Math.round(node.position.y) };
                });
              }}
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
          <aside className="cf-flow-panel" aria-label="Flow inspector">
            {selected?.kind === "node" && selectedStage ? (
              <>
                <h2>{selectedStage.title || "(untitled stage)"}</h2>
                <p className="cf-flow-help">
                  {STAGE_TYPE_LABELS[selectedStage.type]} stage · id <code>{selectedStage.id}</code>. Drag stages on the
                  canvas to rearrange them. Drag from the bottom dot for the default next step, or from a dot on the
                  right edge for a conditional route. Edits apply immediately.
                </p>
                <div className="cf-flow-field">
                  <label htmlFor="flow-stage-title">Stage title</label>
                  <Input
                    id="flow-stage-title"
                    aria-label="Stage title"
                    value={selectedStage.title}
                    onChange={(_event, data) => updateStage(selectedStage.id, (stage) => { stage.title = data.value; })}
                  />
                </div>
                {selectedStage.type === "form" ? (
                  <>
                    <div className="cf-flow-field">
                      <label>Form section</label>
                      <FluentSelect
                        ariaLabel="Stage section"
                        value={selectedStage.sectionId ?? ""}
                        options={sectionOptions}
                        onChange={(value) => updateStage(selectedStage.id, (stage) => { stage.sectionId = value; })}
                      />
                    </div>
                    {selectedStageSection ? (
                      <>
                        <div className="cf-flow-field">
                          <label htmlFor="flow-section-title">Section title</label>
                          <Input
                            id="flow-section-title"
                            aria-label="Section title"
                            value={selectedStageSection.title}
                            onChange={(_event, data) =>
                              mutate((draft) => {
                                const section = draft.sections.find((candidate) => candidate.id === selectedStageSection.id);
                                if (section) section.title = data.value;
                              })
                            }
                          />
                        </div>
                        <h3>Fields ({selectedStageSection.fields.length})</h3>
                        {selectedStageSection.fields.length === 0 ? (
                          <p className="cf-flow-note">No fields yet. Add a question to this form step.</p>
                        ) : null}
                        {selectedStageSection.fields.map((field, index) => (
                          <div className="cf-flow-card" key={`${field.key}-${index}`}>
                            <div className="cf-flow-card-header">
                              <span>
                                {index + 1}. <code>{field.key}</code>
                              </span>
                              <Button
                                size="small"
                                appearance="subtle"
                                icon={<DeleteRegular />}
                                aria-label={`Remove field ${field.label || field.key}`}
                                onClick={() => deleteField(selectedStage.id, index)}
                              />
                            </div>
                            <div className="cf-flow-field">
                              <label>Field label</label>
                              <Input
                                aria-label={`Field ${index + 1} label`}
                                value={field.label}
                                onChange={(_event, data) => updateField(selectedStage.id, index, { label: data.value })}
                              />
                            </div>
                            <div className="cf-flow-row">
                              <div className="cf-flow-field">
                                <label>Type</label>
                                <FluentSelect
                                  ariaLabel={`Field ${index + 1} type`}
                                  value={field.type}
                                  options={fieldTypeOptions}
                                  onChange={(value) => updateField(selectedStage.id, index, { type: value as NeutralFieldType })}
                                />
                              </div>
                              <div className="cf-flow-shrink" style={{ paddingBottom: 6 }}>
                                <Checkbox
                                  label="Required"
                                  checked={field.required === true}
                                  onChange={(_event, data) => updateField(selectedStage.id, index, { required: data.checked === true })}
                                />
                              </div>
                            </div>
                            <details className="cf-flow-details">
                              <summary>Show, require or calculate with an expression</summary>
                              <ExpressionEditor
                                label={`Field ${index + 1} show when`}
                                value={field.visibleWhen ?? ""}
                                onChange={(value) =>
                                  updateField(selectedStage.id, index, { visibleWhen: value.trim() ? value : undefined })
                                }
                                helpText="Show this question only when the expression is true. Leave blank to always show it."
                                {...expressionProps}
                              />
                              <ExpressionEditor
                                label={`Field ${index + 1} required when`}
                                value={field.requiredWhen ?? ""}
                                onChange={(value) =>
                                  updateField(selectedStage.id, index, { requiredWhen: value.trim() ? value : undefined })
                                }
                                helpText="Make this question required only when the expression is true."
                                {...expressionProps}
                              />
                              <ExpressionEditor
                                label={`Field ${index + 1} calculated value`}
                                value={field.formula ?? ""}
                                onChange={(value) =>
                                  updateField(selectedStage.id, index, { formula: value.trim() ? value : undefined })
                                }
                                helpText="For calculated or read-only questions: the value is worked out from this expression."
                                {...expressionProps}
                              />
                            </details>
                          </div>
                        ))}
                        <Button icon={<AddRegular />} appearance="outline" onClick={() => addField(selectedStage.id)}>
                          Add field
                        </Button>
                      </>
                    ) : null}
                  </>
                ) : null}
                {selectedStage.type === "condition" ? (
                  <div className="cf-flow-field">
                    <ExpressionEditor
                      label="Stage condition"
                      value={selectedStage.condition ?? ""}
                      onChange={(value) =>
                        updateStage(selectedStage.id, (stage) => {
                          const previous = stage.condition;
                          stage.condition = value;
                          if (stage.routes?.length && stage.routes[0]!.when === previous) {
                            stage.routes[0] = { ...stage.routes[0]!, when: value };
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
                    value={selectedStage.next ?? ""}
                    options={stageOptions.filter((option) => option.value !== selectedStage.id)}
                    onChange={(value) => updateStage(selectedStage.id, (stage) => { stage.next = value || null; })}
                  />
                  <p className="cf-flow-help">Used when no conditional route matches. Empty means the flow ends after this step.</p>
                </div>

                <h3>Conditional routes ({(selectedStage.routes ?? []).length})</h3>
                {(selectedStage.routes ?? []).map((route, index) => (
                  <div className="cf-flow-card" key={route.id ?? index}>
                    <div className="cf-flow-card-header">
                      <span>Route {index + 1}</span>
                      <Button
                        size="small"
                        appearance="subtle"
                        icon={<DeleteRegular />}
                        aria-label={`Remove route ${index + 1}`}
                        onClick={() => deleteRoute(selectedStage.id, index)}
                      />
                    </div>
                    <ExpressionEditor
                      label={`Route ${index + 1} condition`}
                      value={route.when ?? ""}
                      onChange={(value) => updateRoute(selectedStage.id, index, { when: value || undefined })}
                      helpText="Leave blank for the fallback route taken when no earlier condition matches."
                      {...expressionProps}
                    />
                    <div className="cf-flow-field">
                      <label>Label (optional)</label>
                      <Input
                        aria-label={`Route ${index + 1} label`}
                        value={route.label ?? ""}
                        onChange={(_event, data) => updateRoute(selectedStage.id, index, { label: data.value || undefined })}
                      />
                    </div>
                    <div className="cf-flow-field">
                      <label>Go to step</label>
                      <FluentSelect
                        ariaLabel={`Route ${index + 1} target`}
                        value={route.next}
                        options={routeTargetOptions(selectedStage.id)}
                        onChange={(value) => updateRoute(selectedStage.id, index, { next: value })}
                      />
                    </div>
                  </div>
                ))}
                <Button icon={<AddRegular />} appearance="outline" onClick={() => addRoute(selectedStage.id)}>
                  Add conditional route
                </Button>

                <h3>Actions ({(selectedStage.actions ?? []).length})</h3>
                {(selectedStage.actions ?? []).map((action, index) => (
                  <div className="cf-flow-card" key={action.id ?? index}>
                    <div className="cf-flow-card-header">
                      <span>Action {index + 1}</span>
                      <Button
                        size="small"
                        appearance="subtle"
                        icon={<DeleteRegular />}
                        aria-label={`Remove action ${index + 1}`}
                        onClick={() =>
                          updateStage(selectedStage.id, (stage) => {
                            stage.actions = (stage.actions ?? []).filter((_candidate, candidateIndex) => candidateIndex !== index);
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
                            updateStage(selectedStage.id, (stage) => {
                              const existing = stage.actions?.[index];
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
                            updateStage(selectedStage.id, (stage) => {
                              if (stage.actions?.[index]) stage.actions[index]!.title = data.value;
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
                            updateStage(selectedStage.id, (stage) => {
                              const existing = stage.actions?.[index];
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
                            updateStage(selectedStage.id, (stage) => {
                              const existing = stage.actions?.[index];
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
                            updateStage(selectedStage.id, (stage) => {
                              const existing = stage.actions?.[index];
                              if (existing) existing.config = { ...(existing.config ?? {}), to: data.value };
                            })
                          }
                        />
                      </div>
                    ) : (
                      <div className="cf-flow-field">
                        <label>Config JSON</label>
                        <ConfigJsonEditor
                          key={`${selectedStage.id}-${index}-${JSON.stringify(action.config ?? {})}`}
                          action={action}
                          onChange={(config) =>
                            updateStage(selectedStage.id, (stage) => {
                              const existing = stage.actions?.[index];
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
                          updateStage(selectedStage.id, (stage) => {
                            const existing = stage.actions?.[index];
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
                    updateStage(selectedStage.id, (stage) => {
                      stage.actions = [
                        ...(stage.actions ?? []),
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
                    onClick={() => deleteStage(selectedStage.id)}
                    disabled={flow.stages.length <= 1}
                  >
                    Delete stage
                  </Button>
                </div>
              </>
            ) : selected?.kind === "edge" && selectedEdgeSource ? (
              <>
                <h2>{selected.routeIndex === undefined ? "Default route" : `Route ${selected.routeIndex + 1}`}</h2>
                <p className="cf-flow-help">
                  From <strong>{selectedEdgeSource.title}</strong> to{" "}
                  <strong>{flow.stages.find((stage) => stage.id === (selectedRoute?.next ?? selectedEdgeSource.next))?.title ?? "unknown"}</strong>.
                </p>
                {selectedRoute ? (
                  <>
                    <div className="cf-flow-field">
                      <ExpressionEditor
                        label="Route condition"
                        value={selectedRoute.when ?? ""}
                        onChange={(value) => updateRoute(selectedEdgeSource.id, selected.routeIndex!, { when: value || undefined })}
                        helpText="Leave blank for the fallback route taken when no earlier condition matches."
                        {...expressionProps}
                      />
                    </div>
                    <div className="cf-flow-field">
                      <label htmlFor="flow-edge-label">Label (optional)</label>
                      <Input
                        id="flow-edge-label"
                        aria-label="Route label"
                        value={selectedRoute.label ?? ""}
                        onChange={(event) => updateRoute(selectedEdgeSource.id, selected.routeIndex!, { label: event.currentTarget.value || undefined })}
                      />
                    </div>
                    <div className="cf-flow-field">
                      <label>Go to step</label>
                      <FluentSelect
                        ariaLabel="Route target"
                        value={selectedRoute.next}
                        options={routeTargetOptions(selectedEdgeSource.id)}
                        onChange={(value) => updateRoute(selectedEdgeSource.id, selected.routeIndex!, { next: value })}
                      />
                    </div>
                    <Button
                      icon={<DeleteRegular />}
                      appearance="secondary"
                      onClick={() => deleteRoute(selectedEdgeSource.id, selected.routeIndex!)}
                    >
                      Delete route
                    </Button>
                  </>
                ) : (
                  <>
                    <p className="cf-flow-note">This default connector is the step's default next step. Remove it or choose another default in the source step inspector.</p>
                    <Button
                      icon={<DeleteRegular />}
                      appearance="secondary"
                      onClick={() => {
                        updateStage(selectedEdgeSource.id, (stage) => { stage.next = null; });
                        setSelected(null);
                      }}
                    >
                      Delete default route
                    </Button>
                  </>
                )}
              </>
            ) : (
              <>
                <h2>Service details</h2>
                <p className="cf-flow-help">
                  Select a step or route on the canvas to edit it, or edit the service details below. Use{" "}
                  <strong>Add form step</strong>, <strong>Add condition</strong>, <strong>Add redirect</strong> and <strong>Add action</strong>{" "}
                  to build a multi-stage service.
                </p>
                <div className="cf-flow-field">
                  <label htmlFor="flow-service-title">Service title</label>
                  <Input
                    id="flow-service-title"
                    aria-label="Service title"
                    value={formState.title ?? formState.name}
                    onChange={(_event, data) => updateFormDetails({ title: data.value })}
                  />
                </div>
                <div className="cf-flow-field">
                  <label htmlFor="flow-service-name">Service name</label>
                  <Input
                    id="flow-service-name"
                    aria-label="Service name"
                    value={formState.name}
                    onChange={(_event, data) => updateFormDetails({ name: data.value })}
                  />
                </div>
                <div className="cf-flow-field">
                  <label htmlFor="flow-service-description">Description</label>
                  <Textarea
                    id="flow-service-description"
                    aria-label="Service description"
                    resize="vertical"
                    value={formState.description ?? ""}
                    onChange={(_event, data) => updateFormDetails({ description: data.value })}
                  />
                </div>
                <h3>Steps ({flow.stages.length})</h3>
                {flow.stages.map((stage) => (
                  <div className="cf-flow-card" key={stage.id}>
                    <div className="cf-flow-card-header">
                      <span>
                        {stage.title || "(untitled)"}
                        {stage.id === flow.start ? " · Start" : ""}
                      </span>
                      <span>{STAGE_TYPE_LABELS[stage.type] ?? stage.type}</span>
                    </div>
                    <Button size="small" appearance="outline" onClick={() => setSelected({ kind: "node", id: stage.id })}>
                      Select step
                    </Button>
                  </div>
                ))}
                <h3>Actions on the active path</h3>
                <p className="cf-flow-note">
                  Actions belong to steps and are included in the submission payload for the active path. Edits are stored in
                  your browser only.
                </p>
              </>
            )}

            <hr style={{ border: 0, borderTop: "1px solid #e0e0e0", margin: "18px 0" }} />
            <h3>Saved drafts ({draftOptions.length})</h3>
            {draftOptions.length > 0 ? (
              <div className="cf-flow-field">
                <FluentSelect
                  ariaLabel="Load saved draft"
                  value=""
                  options={draftOptions}
                  placeholder="Load a saved draft…"
                  onChange={(value) => {
                    const draft = getFlowDraft(value);
                    if (!draft) return;
                    ensureFlow(draft);
                    setFormState(draft);
                    setDraftId(value);
                    setSourceLabel("Saved flow draft");
                    setSelected(null);
                    setSaveMessage("Loaded saved draft.");
                    requestFit();
                  }}
                />
              </div>
            ) : (
              <p className="cf-flow-note">No drafts saved yet. Use “Save draft” to keep edits in this browser.</p>
            )}
          </aside>
        </div>
      </div>
    </FluentProvider>
  );
}
