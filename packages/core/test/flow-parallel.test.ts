import { describe, expect, it } from "vitest";
import {
  FormEngine,
  exportToAchieveTreeWithIssues,
  exportToPowerPages,
  type FormDefinition,
  type FormFlow,
} from "../src";

function field(key: string, label: string, required = false) {
  return { key, type: "text" as const, label, ...(required ? { required: true } : {}) };
}

function parallelForm(): FormDefinition {
  const flow: FormFlow = {
    start: "start",
    stages: [
      {
        id: "start",
        title: "Start",
        type: "form",
        sectionId: "s-start",
        next: "gate",
        actions: [{ id: "start-action", type: "setValue", title: "Start hook", when: "name == 'Ada'" }],
      },
      {
        id: "gate",
        title: "Both teams",
        type: "parallel",
        branches: [
          { id: "branch-a", title: "Team A", start: "a1" },
          { id: "branch-b", title: "Team B", start: "b1" },
        ],
        next: "join",
      },
      { id: "a1", title: "A1", type: "form", sectionId: "s-a1", next: "a2" },
      { id: "a2", title: "A2", type: "form", sectionId: "s-a2", next: "join" },
      {
        id: "b1",
        title: "B1",
        type: "form",
        sectionId: "s-b1",
        next: "join",
        actions: [{ id: "b-action", type: "message", title: "B1 message" }],
      },
      { id: "join", title: "Join", type: "form", sectionId: "s-join", next: "confirmation" },
      { id: "confirmation", title: "Confirmation", type: "confirmation", next: null },
    ],
  };
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "parallel-form",
    name: "parallel-form",
    title: "Parallel form",
    sections: [
      { id: "s-start", title: "Start", fields: [field("name", "Name")] },
      { id: "s-a1", title: "A1", fields: [field("a1", "A1", true)] },
      { id: "s-a2", title: "A2", fields: [field("a2", "A2")] },
      { id: "s-b1", title: "B1", fields: [field("b1", "B1", true)] },
      { id: "s-join", title: "Join", fields: [field("joined", "Joined")] },
      { id: "s-orphan", title: "Orphan", fields: [field("orphan", "Orphan", true)] },
    ],
    flow,
  };
}

describe("parallel flow branches", () => {
  it("linearises branches in declared order and converges on the join stage once", () => {
    const engine = new FormEngine(parallelForm());
    expect(engine.resolveFlowPath().map((stage) => stage.id)).toEqual([
      "start",
      "gate",
      "a1",
      "a2",
      "b1",
      "join",
      "confirmation",
    ]);
    expect(engine.getInitialFormStageId()).toBe("start");
    expect(engine.getNextFormStageId("start")).toBe("a1");
    expect(engine.getNextFormStageId("a1")).toBe("a2");
    expect(engine.getNextFormStageId("a2")).toBe("b1");
    expect(engine.getNextFormStageId("b1")).toBe("join");
    expect(engine.getNextFormStageId("join")).toBeNull();
    expect(engine.getPreviousFormStageId("a2")).toBe("a1");
    expect(engine.getPreviousFormStageId("b1")).toBe("a2");
    expect(engine.getPreviousFormStageId("join")).toBe("b1");
    expect(engine.getPreviousFormStageId("a1")).toBe("start");
    expect(engine.getNextStageId("gate")).toBe("join");
  });

  it("reports branch progress and walkable form stage ids", () => {
    const engine = new FormEngine(parallelForm());
    const progress = engine.getFlowProgress("a1")!;
    expect(progress.step).toBe(2);
    expect(progress.total).toBe(5);
    expect(progress.stageId).toBe("a1");
    expect(progress.formStageIds).toEqual(["start", "a1", "a2", "b1", "join"]);
    expect(progress.parallelBranches).toEqual([
      {
        parallelStageId: "gate",
        branchId: "branch-a",
        title: "Team A",
        startStageId: "a1",
        path: ["a1", "a2"],
        formStageIds: ["a1", "a2"],
      },
      {
        parallelStageId: "gate",
        branchId: "branch-b",
        title: "Team B",
        startStageId: "b1",
        path: ["b1"],
        formStageIds: ["b1"],
      },
    ]);
    expect(engine.getFlowProgress("join")).toMatchObject({ step: 5, total: 5 });
  });

  it("respects section visibility and conditions inside branches", () => {
    const form = parallelForm();
    form.sections.find((section) => section.id === "s-a2")!.visibleWhen = "showA2 == true";
    const engine = new FormEngine(form);
    expect(engine.resolveFlowPath().map((stage) => stage.id)).toContain("a2");
    expect(engine.getNextFormStageId("a1")).toBe("b1");
    expect(engine.getFlowProgress("a1")!.formStageIds).toEqual(["start", "a1", "b1", "join"]);
    expect(engine.getFlowProgress("a1")!.parallelBranches?.[0]?.formStageIds).toEqual(["a1"]);
    expect(engine.getNextFormStageId("b1")).toBe("join");
    expect(engine.getPreviousFormStageId("b1")).toBe("a1");

    engine.setValue("showA2", true);
    expect(engine.getNextFormStageId("a1")).toBe("a2");
    expect(engine.getPreviousFormStageId("b1")).toBe("a2");
  });

  it("validates only sections on the active parallel path and collects active branch actions", () => {
    const engine = new FormEngine(parallelForm());
    const errors = engine.validate();
    expect(errors.map((error) => error.fieldKey)).toEqual(["a1", "b1"]);

    expect(engine.getActiveFlowActions().map((action) => action.id)).toEqual(["b-action"]);
    engine.setValue("name", "Ada");
    expect(engine.getActiveFlowActions().map((action) => action.id)).toEqual(["start-action", "b-action"]);
    engine.setValue("name", "Bob");
    expect(engine.getActiveFlowActions().map((action) => action.id)).toEqual(["b-action"]);

    engine.setValue("a1", "one");
    engine.setValue("b1", "two");
    expect(engine.validate()).toEqual([]);
  });

  it("includes branch paths and stages in the payload and flow summary", () => {
    const engine = new FormEngine(parallelForm());
    engine.setValue("a1", "one");
    engine.setValue("b1", "two");
    const summary = engine.getFlowSummary()!;
    expect(summary.path).toEqual(["start", "gate", "a1", "a2", "b1", "join", "confirmation"]);
    expect(summary.branches).toEqual([
      { stageId: "gate", branchId: "branch-a", title: "Team A", path: ["a1", "a2"] },
      { stageId: "gate", branchId: "branch-b", title: "Team B", path: ["b1"] },
    ]);
    const payload = engine.buildPayload(true, "REF-42");
    expect(payload.flow).toEqual(summary);
    expect(payload.actions?.map((action) => action.id)).toEqual(["b-action"]);
  });

  it("supports nested parallel stages without duplicating join stages", () => {
    const form = parallelForm();
    const flow = form.flow!;
    flow.stages.find((stage) => stage.id === "a2")!.next = "a3";
    const gate = flow.stages.find((stage) => stage.id === "gate")!;
    gate.branches = [
      { id: "outer-a", title: "Outer A", start: "inner" },
      { id: "outer-b", title: "Outer B", start: "b1" },
    ];
    const innerIndex = flow.stages.findIndex((stage) => stage.id === "a1");
    flow.stages.splice(innerIndex, 0, {
      id: "inner",
      title: "Inner split",
      type: "parallel",
      branches: [
        { id: "inner-a", start: "a1" },
        { id: "inner-b", start: "a2" },
      ],
      next: "a3",
    });
    flow.stages.splice(flow.stages.findIndex((stage) => stage.id === "join"), 0, {
      id: "a3",
      title: "Inner join",
      type: "form",
      sectionId: "s-a2",
      next: "join",
    });
    const engine = new FormEngine(form);
    expect(engine.resolveFlowPath().map((stage) => stage.id)).toEqual([
      "start",
      "gate",
      "inner",
      "a1",
      "a2",
      "a3",
      "b1",
      "join",
      "confirmation",
    ]);
    const progress = engine.getFlowProgress("inner")!;
    expect(progress.formStageIds).toEqual(["start", "a1", "a2", "a3", "b1", "join"]);
    expect(progress.parallelBranches?.map((branch) => `${branch.parallelStageId}:${branch.branchId}`)).toEqual([
      "gate:outer-a",
      "gate:outer-b",
      "inner:inner-a",
      "inner:inner-b",
    ]);
  });

  it("ignores malformed branch references and breaks branch cycles safely", () => {
    const form = parallelForm();
    const flow = form.flow!;
    const gate = flow.stages.find((stage) => stage.id === "gate")!;
    gate.branches = [
      { id: "self", start: "gate" },
      { id: "missing", start: "does-not-exist" },
      { id: "valid", start: "a1" },
    ];
    const a1 = flow.stages.find((stage) => stage.id === "a1")!;
    a1.next = "a2";
    const a2 = flow.stages.find((stage) => stage.id === "a2")!;
    a2.next = "a1";
    const engine = new FormEngine(form);
    expect(engine.resolveFlowPath().map((stage) => stage.id)).toEqual([
      "start",
      "gate",
      "a1",
      "a2",
      "join",
      "confirmation",
    ]);
    expect(() => engine.getFlowProgress()).not.toThrow();
    // A branch whose start matches the join target is stopped by the join boundary.
    const noBranches = parallelForm();
    noBranches.flow!.stages.find((stage) => stage.id === "gate")!.branches = undefined;
    const noBranchEngine = new FormEngine(noBranches);
    expect(noBranchEngine.resolveFlowPath().map((stage) => stage.id)).toEqual(["start", "gate", "join", "confirmation"]);
  });

  it("warns when parallel branches cannot be represented by vendor exports", () => {
    const form = parallelForm();
    const achieve = exportToAchieveTreeWithIssues(form);
    expect(achieve.issues).toContainEqual(
      expect.objectContaining({ code: "achieve-export-parallel-flow-unsupported", path: "flow.stages.gate" }),
    );
    const powerPages = exportToPowerPages(form);
    expect(powerPages.issues).toContainEqual(
      expect.objectContaining({ code: "powerpages-export-parallel-unsupported", path: "flow.stages.gate" }),
    );
  });
});
