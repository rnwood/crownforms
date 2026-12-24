import type { FormFlow, FormStage } from "@crownforms/core";

export interface FlowPoint {
  x: number;
  y: number;
}

/** Fixed node size used for layout calculations (keeps lanes evenly spaced). */
export const FLOW_NODE_WIDTH = 264;
export const FLOW_NODE_HEIGHT = 170;
export const FLOW_COLUMN_GAP = 56;
export const FLOW_ROW_GAP = 100;
export const FLOW_MARGIN_X = 64;
export const FLOW_MARGIN_Y = 48;

/** Every outgoing stage of a stage: its default next first, then each conditional route, then parallel branch starts. */
export function stageTargets(stage: FormStage): string[] {
  const targets: string[] = [];
  if (stage.next) targets.push(stage.next);
  for (const route of stage.routes ?? []) if (route.next) targets.push(route.next);
  for (const branch of stage.branches ?? []) if (branch.start) targets.push(branch.start);
  return targets;
}

function reachableOrder(flow: FormFlow): string[] {
  const byId = new Map(flow.stages.map((stage) => [stage.id, stage]));
  const seen = new Set<string>();
  const ordered: string[] = [];
  const queue = [flow.start, ...flow.stages.map((stage) => stage.id)];
  for (const start of queue) {
    if (!byId.has(start) || seen.has(start)) continue;
    const pending = [start];
    while (pending.length > 0) {
      const id = pending.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      ordered.push(id);
      const stage = byId.get(id);
      if (stage) for (const target of stageTargets(stage)) if (byId.has(target) && !seen.has(target)) pending.push(target);
    }
  }
  return ordered;
}

/**
 * Layered top-to-bottom flow layout.
 *
 * - Stages are assigned to rows by longest path from their predecessors (cycles
 *   are broken at back-edges, so a "go back" route never pushes a stage through
 *   the floor).
 * - Stages inside a row are ordered by a few barycentre sweeps to reduce
 *   crossing connectors.
 * - Rows are centred horizontally so branching flows fan out symmetrically.
 */
export function layoutFlow(flow: FormFlow): Record<string, FlowPoint> {
  const ids = flow.stages.map((stage) => stage.id);
  const idSet = new Set(ids);
  if (ids.length === 0) return {};

  const predecessors = new Map<string, string[]>();
  const successors = new Map<string, string[]>();
  for (const id of ids) {
    predecessors.set(id, []);
    successors.set(id, []);
  }
  for (const stage of flow.stages) {
    for (const target of stageTargets(stage)) {
      if (!idSet.has(target) || target === stage.id) continue;
      if (!predecessors.get(target)!.includes(stage.id)) predecessors.get(target)!.push(stage.id);
      if (!successors.get(stage.id)!.includes(target)) successors.get(stage.id)!.push(target);
    }
  }

  // Mark loop-closing edges with a DFS so they cannot push stages down the canvas.
  const startId = idSet.has(flow.start) ? flow.start : ids[0]!;
  const backEdges = new Set<string>();
  const visited = new Set<string>();
  const onStack = new Set<string>();
  const findBackEdges = (id: string): void => {
    if (visited.has(id)) return;
    visited.add(id);
    onStack.add(id);
    for (const target of successors.get(id) ?? []) {
      if (onStack.has(target)) backEdges.add(`${id}->${target}`);
      else findBackEdges(target);
    }
    onStack.delete(id);
  };
  findBackEdges(startId);
  for (const id of ids) findBackEdges(id);

  const ranks = new Map<string, number>();
  const relax = (seed: string): void => {
    ranks.set(seed, 0);
    for (let pass = 0; pass < ids.length; pass += 1) {
      let changed = false;
      for (const stage of flow.stages) {
        const rank = ranks.get(stage.id);
        if (rank === undefined) continue;
        for (const target of successors.get(stage.id) ?? []) {
          if (target === stage.id || backEdges.has(`${stage.id}->${target}`)) continue;
          if ((ranks.get(target) ?? 0) < rank + 1) {
            ranks.set(target, rank + 1);
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
  };
  relax(startId);
  for (const id of ids) if (!ranks.has(id)) relax(id);

  const layerCount = Math.max(...ranks.values()) + 1;
  const layers: string[][] = Array.from({ length: layerCount }, () => []);
  const sourceOrder = new Map(reachableOrder(flow).map((id, index) => [id, index]));
  for (const id of ids) layers[ranks.get(id) ?? 0]!.push(id);
  for (const layer of layers) layer.sort((a, b) => (sourceOrder.get(a) ?? 0) - (sourceOrder.get(b) ?? 0));

  const indexInLayer = new Map<string, number>();
  const refreshIndices = (): void => {
    for (const layer of layers) layer.forEach((id, index) => indexInLayer.set(id, index));
  };
  refreshIndices();

  // Barycentre sweeps: order each layer by the average position of its
  // neighbours in the adjacent layer, keeping the existing order as a tie-break.
  for (let sweep = 0; sweep < 6; sweep += 1) {
    const downward = sweep % 2 === 0;
    const layerOrder = downward ? layers.map((_layer, index) => index) : layers.map((_layer, index) => index).reverse();
    for (const layerIndex of layerOrder) {
      const layer = layers[layerIndex]!;
      if (layer.length < 2) continue;
      const relation = downward ? predecessors : successors;
      const adjacent = downward ? layers[layerIndex - 1] : layers[layerIndex + 1];
      if (!adjacent || adjacent.length === 0) continue;
      const scores = new Map<string, number>();
      for (const id of layer) {
        const neighbours = (relation.get(id) ?? []).filter((other) => adjacent.includes(other));
        const score = neighbours.length > 0
          ? neighbours.reduce((total, other) => total + (indexInLayer.get(other) ?? 0), 0) / neighbours.length
          : indexInLayer.get(id) ?? 0;
        scores.set(id, score);
      }
      layer.sort((a, b) => (scores.get(a) ?? 0) - (scores.get(b) ?? 0) || (indexInLayer.get(a) ?? 0) - (indexInLayer.get(b) ?? 0));
      layer.forEach((id, index) => indexInLayer.set(id, index));
    }
  }

  const maxColumns = Math.max(...layers.map((layer) => layer.length));
  const columnStep = FLOW_NODE_WIDTH + FLOW_COLUMN_GAP;
  const rowStep = FLOW_NODE_HEIGHT + FLOW_ROW_GAP;
  const positions: Record<string, FlowPoint> = {};
  for (const [rowIndex, layer] of layers.entries()) {
    const rowWidth = layer.length * FLOW_NODE_WIDTH + Math.max(0, layer.length - 1) * FLOW_COLUMN_GAP;
    const fullWidth = maxColumns * FLOW_NODE_WIDTH + Math.max(0, maxColumns - 1) * FLOW_COLUMN_GAP;
    const offsetX = FLOW_MARGIN_X + (fullWidth - rowWidth) / 2;
    for (const [columnIndex, id] of layer.entries()) {
      positions[id] = {
        x: Math.round(offsetX + columnIndex * columnStep),
        y: Math.round(FLOW_MARGIN_Y + rowIndex * rowStep),
      };
    }
  }
  return positions;
}

/** True when every stage has a distinct, non-overlapping position. */
export function hasUsableLayout(flow: FormFlow): boolean {
  const seen = new Set<string>();
  for (const stage of flow.stages) {
    if (!stage.layout) return false;
    const key = `${stage.layout.x},${stage.layout.y}`;
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return flow.stages.length > 0;
}

/** Fill in (or replace overlapping/placeholder) stage positions with the layered layout. */
export function ensureFlowLayout(flow: FormFlow): void {
  if (hasUsableLayout(flow)) return;
  const positions = layoutFlow(flow);
  for (const stage of flow.stages) stage.layout = positions[stage.id] ?? stage.layout ?? { x: FLOW_MARGIN_X, y: FLOW_MARGIN_Y };
}

/** Return a cloned flow with every stage positioned by the layered auto layout. */
export function applyFlowLayout(flow: FormFlow): FormFlow {
  const next = structuredClone(flow);
  const positions = layoutFlow(next);
  for (const stage of next.stages) stage.layout = positions[stage.id] ?? stage.layout ?? { x: FLOW_MARGIN_X, y: FLOW_MARGIN_Y };
  return next;
}
