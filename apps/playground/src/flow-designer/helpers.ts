import {
  toFieldIdentifier,
  type FormDefinition,
  type FormField,
  type FormFieldType,
  type FormFlow,
  type FormStage,
  type FormStageType,
} from "@crownforms/core";
import type { Edge, Node } from "@xyflow/react";
import type { ExpressionEditorProps, FormulaToken } from "@crownforms/designer";
import { ensureFlowLayout } from "./layout";

export interface StageNodeData extends Record<string, unknown> {
  stage: FormStage;
  isStart: boolean;
}
export type FlowNode = Node<StageNodeData, "stage">;
export interface FlowEdgeData extends Record<string, unknown> {
  kind: "default" | "route";
  routeIndex?: number;
}
export type FlowEdge = Edge<FlowEdgeData>;
export type Selection =
  | { kind: "node"; id: string }
  | { kind: "edge"; source: string; routeIndex?: number }
  | null;

export type ExpressionSharedProps = Pick<ExpressionEditorProps, "dialect" | "tokens" | "evaluateToken">;

export const STAGE_TYPE_LABELS: Record<FormStageType, string> = {
  form: "Form step",
  condition: "Condition",
  redirect: "Redirect",
  action: "Action",
  confirmation: "Confirmation",
};

export const FIELD_TYPES: FormFieldType[] = [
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

export const ACTION_TYPES = ["email", "message", "redirect", "webhook", "database", "save", "integration", "setValue", "custom"];

export function nextId(prefix: string, existing: Iterable<string>): string {
  const used = new Set(existing);
  let index = 1;
  while (used.has(`${prefix}-${index}`)) index += 1;
  return `${prefix}-${index}`;
}

export function routeId(prefix = "route"): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Give imported or legacy forms a linear flow derived from their sections. */
export function ensureFlow(form: FormDefinition): FormFlow {
  if (form.flow && form.flow.stages.length > 0) {
    ensureFlowLayout(form.flow);
    return form.flow;
  }
  const used = new Set<string>();
  const stages: FormStage[] = [];
  for (const [index, section] of form.sections.entries()) {
    let base = `stage-${toFieldIdentifier(section.id || section.title || `section_${index + 1}`, "stage")}`;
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

export function shortenLabel(text: string, max = 30): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function routeHandleTop(index: number, count: number): string {
  return `${Math.round(((index + 1) / (count + 1)) * 100)}%`;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function buildExpressionTokens(form: FormDefinition): FormulaToken[] {
  const tokens: FormulaToken[] = [];
  const seen = new Set<string>();
  const add = (path: string, label: string, kind: FormulaToken["kind"]) => {
    if (!path || seen.has(path)) return;
    seen.add(path);
    tokens.push({ path, label, kind });
  };
  add("today", "Today's date (use today())", "builtin");
  add("now", "Current date and time (use now())", "builtin");
  const walk = (fields: FormField[], prefix: string): void => {
    for (const field of fields) {
      const label = field.label?.trim() || field.key;
      add(field.key, prefix ? `${label} (${field.key})` : label, "field");
      if (field.children?.length) walk(field.children, field.type === "repeater" ? "inside a repeater: " : "grouped: ");
    }
  };
  for (const section of form.sections) walk(section.fields, "");
  return tokens;
}
