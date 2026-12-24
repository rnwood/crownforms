import type { FormSection, FormStage, FormStageType } from "@crownforms/core";
import type { Edge, Node } from "@xyflow/react";
import type { ExpressionEditorProps, FormulaToken } from "@crownforms/designer";

export interface StageNodeData extends Record<string, unknown> {
  stage: FormStage;
  index: number;
  isStart: boolean;
  onEditForm: (sectionId: string, stageId: string) => void;
  onSelectStage: (stageId: string) => void;
  onAddRoute: (stageId: string) => void;
  onAddBranch: (stageId: string) => void;
  onAddAction: (stageId: string) => void;
}

export type FlowNode = Node<StageNodeData, "stage">;

export interface FlowEdgeData extends Record<string, unknown> {
  kind: "default" | "route" | "branch";
  routeIndex?: number;
  branchIndex?: number;
}

export type FlowEdge = Edge<FlowEdgeData>;

export interface EdgeSelection {
  source: string;
  routeIndex?: number;
  branchIndex?: number;
}

export type ExpressionSharedProps = Pick<ExpressionEditorProps, "dialect" | "tokens" | "evaluateToken">;

export const STAGE_TYPE_LABELS: Record<FormStageType, string> = {
  form: "Form step",
  condition: "Condition",
  redirect: "Redirect",
  action: "Action",
  confirmation: "Confirmation",
  parallel: "Parallel branches",
};

export const ACTION_TYPES = [
  "email",
  "message",
  "redirect",
  "webhook",
  "database",
  "save",
  "integration",
  "setValue",
  "custom",
] as const;

export function shortenLabel(text: string, max = 30): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function routeHandleTop(index: number, count: number): string {
  return `${Math.round(((index + 1) / (count + 1)) * 100)}%`;
}

export function uniqueFlowId(prefix: string, existing: Iterable<string>): string {
  const used = new Set(existing);
  let index = 1;
  while (used.has(`${prefix}-${index}`)) index += 1;
  return `${prefix}-${index}`;
}

export function routeId(prefix = "route"): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function isPlaceholderLayout(stage: FormStage, index: number): boolean {
  const layout = stage.layout;
  if (!layout) return true;
  return layout.y === 120 && layout.x === 80 + index * 280;
}

export function hasCustomLayout(flow: { stages: FormStage[] }): boolean {
  return flow.stages.some((stage, index) => !isPlaceholderLayout(stage, index));
}

/** Build Crown expression tokens from the form's sections. */
export function buildExpressionTokens(sections: FormSection[]): FormulaToken[] {
  const tokens: FormulaToken[] = [];
  const seen = new Set<string>();
  const add = (path: string, label: string, kind: FormulaToken["kind"]) => {
    if (!path || seen.has(path)) return;
    seen.add(path);
    tokens.push({ path, label, kind });
  };
  add("today", "Today's date (use today())", "builtin");
  add("now", "Current date and time (use now())", "builtin");
  const walk = (fields: FormSection["fields"], prefix: string): void => {
    for (const field of fields) {
      const label = field.label?.trim() || field.key;
      add(field.key, prefix ? `${label} (${field.key})` : label, "field");
      if (field.children?.length) walk(field.children, field.type === "repeater" ? "inside a repeater: " : "grouped: ");
    }
  };
  for (const section of sections) walk(section.fields, "");
  return tokens;
}
