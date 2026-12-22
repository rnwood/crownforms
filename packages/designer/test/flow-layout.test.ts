import { describe, expect, it } from "vitest";
import type { FormFlow } from "@crownforms/core";
import {
  FLOW_NODE_WIDTH,
  applyFlowLayout,
  ensureFlowLayout,
  hasUsableLayout,
  layoutFlow,
  stageTargets,
} from "../src";

function flow(stages: FormFlow["stages"], start: string): FormFlow {
  return { start, stages };
}

describe("flow editor layered layout", () => {
  it("places each step of a linear flow in its own row", () => {
    const graph = flow(
      [
        { id: "a", title: "A", type: "form", next: "b" },
        { id: "b", title: "B", type: "form", next: "c" },
        { id: "c", title: "Confirmation", type: "confirmation", next: null },
      ],
      "a",
    );
    const positions = layoutFlow(graph);
    expect(positions.a!.y).toBeLessThan(positions.b!.y);
    expect(positions.b!.y).toBeLessThan(positions.c!.y);
    expect(positions.a!.x).toBe(positions.b!.x);
    expect(positions.b!.x).toBe(positions.c!.x);
  });

  it("fans conditional routes out side by side in the same row", () => {
    const graph = flow(
      [
        { id: "start", title: "Start", type: "form", next: "check" },
        {
          id: "check",
          title: "Check",
          type: "condition",
          condition: "ok == true",
          routes: [
            { when: "ok == true", next: "yes" },
            { next: "no" },
          ],
          next: null,
        },
        { id: "yes", title: "Yes", type: "form", next: "done" },
        { id: "no", title: "No", type: "redirect", next: null },
        { id: "done", title: "Done", type: "confirmation", next: null },
      ],
      "start",
    );
    const positions = layoutFlow(graph);
    expect(positions.start!.y).toBeLessThan(positions.check!.y);
    expect(positions.check!.y).toBeLessThan(positions.yes!.y);
    expect(positions.yes!.y).toBe(positions.no!.y);
    expect(Math.abs(positions.yes!.x - positions.no!.x)).toBeGreaterThanOrEqual(FLOW_NODE_WIDTH);
    const centre = (id: string) => positions[id]!.x + FLOW_NODE_WIDTH / 2;
    expect(centre("check")).toBeCloseTo((centre("yes") + centre("no")) / 2, 0);
    expect(positions.yes!.y).toBeLessThan(positions.done!.y);
  });

  it("handles loops without pushing stages off the canvas", () => {
    const graph = flow(
      [
        { id: "a", title: "A", type: "form", next: "b" },
        { id: "b", title: "B", type: "condition", routes: [{ when: "redo == true", next: "a" }, { next: "c" }], next: null },
        { id: "c", title: "C", type: "confirmation", next: null },
      ],
      "a",
    );
    const positions = layoutFlow(graph);
    expect(Number.isFinite(positions.a!.y)).toBe(true);
    expect(positions.a!.y).toBeLessThan(positions.b!.y);
    expect(positions.b!.y).toBeLessThan(positions.c!.y);
    expect(new Set(Object.values(positions).map((point) => `${point.x},${point.y}`)).size).toBe(3);
  });

  it("replaces missing or overlapping positions and keeps user layouts", () => {
    const overlapping = flow(
      [
        { id: "a", title: "A", type: "form", next: "b", layout: { x: 80, y: 120 } },
        { id: "b", title: "B", type: "confirmation", next: null, layout: { x: 80, y: 120 } },
      ],
      "a",
    );
    expect(hasUsableLayout(overlapping)).toBe(false);
    ensureFlowLayout(overlapping);
    expect(hasUsableLayout(overlapping)).toBe(true);
    expect(overlapping.stages[0]!.layout).not.toEqual(overlapping.stages[1]!.layout);

    const custom = overlapping.stages.map((stage) => ({ ...stage.layout! }));
    ensureFlowLayout(overlapping);
    expect(overlapping.stages.map((stage) => stage.layout)).toEqual(custom);

    const a = flow(
      [
        { id: "a", title: "A", type: "form", next: "b", layout: { x: 80, y: 120 } },
        { id: "b", title: "B", type: "confirmation", next: null, layout: { x: 380, y: 120 } },
      ],
      "a",
    );
    const laidOut = applyFlowLayout(a);
    expect(laidOut.stages.every((stage) => stage.layout)).toBe(true);
    expect(laidOut.stages[1]!.layout!.y).toBeGreaterThan(laidOut.stages[0]!.layout!.y);
    expect(a.stages[0]!.layout).toEqual({ x: 80, y: 120 });
  });

  it("lists default then route targets in order", () => {
    expect(
      stageTargets({
        id: "s",
        title: "S",
        type: "condition",
        next: "fallback",
        routes: [{ next: "yes", when: "x == true" }, { next: "no" }],
      }),
    ).toEqual(["fallback", "yes", "no"]);
  });
});
