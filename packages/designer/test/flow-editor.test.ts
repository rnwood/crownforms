import { describe, expect, it } from "vitest";
import { convertToForm, type FormDefinition, type FormFlow, type FormTree } from "@crownforms/core";
import {
  addFlowAction,
  addFlowBranch,
  addFlowRoute,
  addFlowStage,
  createBlankTree,
  createInitialFlow,
  moveFlowBranch,
  moveFlowRoute,
  patchFlowAction,
  patchFlowBranch,
  patchFlowRoute,
  patchFlowStage,
  reconcileFlowWithSections,
  reconcilePublishedDefinition,
  removeFlowAction,
  removeFlowBranch,
  removeFlowRoute,
  removeFlowStage,
  setFlowStart,
} from "../src";

function treeWithTwoSections(): FormTree {
  const tree = createBlankTree("Flow test form", "Flow test description");
  tree.root.sections = [
    { ...tree.root.sections[0]!, id: "AF-Section-1", name: "First section" },
    {
      ...tree.root.sections[0]!,
      id: "AF-Section-2",
      name: "Second section",
      fields: [],
    },
  ];
  return tree;
}

function sectionsOf(tree: FormTree) {
  return convertToForm(structuredClone(tree)).form.sections;
}

describe("flow editor model", () => {
  it("creates a linear flow for a new form tree and preserves an existing flow", () => {
    const tree = treeWithTwoSections();
    const generated = createInitialFlow(tree);
    expect(generated.stages.map((stage) => stage.type)).toEqual(["form", "form", "confirmation"]);
    expect(generated.stages[0]?.next).toBe(generated.stages[1]?.id);
    expect(generated.stages[1]?.next).toBe("confirmation");
    expect(generated.start).toBe(generated.stages[0]?.id);

    const sections = sectionsOf(tree);
    const firstStageId = `stage-${sections[0]!.id}`;
    const secondStageId = `stage-${sections[1]!.id}`;
    const existing: FormFlow = {
      id: "custom-flow",
      name: "Custom",
      start: "check",
      stages: [
        { id: "check", title: "Check", type: "condition", condition: "first == 1", routes: [{ when: "first == 1", next: firstStageId }] },
        { id: firstStageId, title: "First section", type: "form", sectionId: sections[0]!.id, next: secondStageId },
        { id: secondStageId, title: "Second section", type: "form", sectionId: sections[1]!.id, next: "confirmation" },
        { id: "confirmation", title: "Done", type: "confirmation", next: null },
      ],
    };
    const kept = createInitialFlow(tree, existing);
    expect(kept.id).toBe("custom-flow");
    expect(kept.start).toBe("check");
    expect(kept.stages.map((stage) => stage.id)).toEqual(["check", firstStageId, secondStageId, "confirmation"]);
  });

  it("reconciles added and removed sections while preserving custom stages and actions", () => {
    const existing: FormFlow = {
      start: "stage-a",
      stages: [
        { id: "stage-a", title: "A", type: "form", sectionId: "a", next: "check" },
        { id: "check", title: "Check", type: "condition", condition: "x == 1" },
        { id: "stage-b", title: "B", type: "form", sectionId: "b", next: "confirmation" },
        { id: "confirmation", title: "Done", type: "confirmation", next: null, actions: [{ id: "send", type: "email" }] },
      ],
    };
    const next = reconcileFlowWithSections(existing, [
      { id: "a", title: "A renamed", fields: [] },
      { id: "c", title: "C", fields: [] },
    ]);
    expect(next.stages.map((stage) => stage.id)).toContain("check");
    expect(next.stages.find((stage) => stage.id === "check")?.routes).toBeUndefined();
    expect(next.stages.find((stage) => stage.sectionId === "a")?.title).toBe("A renamed");
    expect(next.stages.find((stage) => stage.id === "stage-b")).toBeUndefined();
    expect(next.stages.find((stage) => stage.sectionId === "c")).toBeDefined();
    expect(next.stages.find((stage) => stage.id === "confirmation")?.actions?.[0]?.id).toBe("send");
    expect(next.start).toBe("stage-a");
  });

  it("adds a condition stage after a target and wires it into the chain", () => {
    const tree = treeWithTwoSections();
    const flow = createInitialFlow(tree);
    const first = flow.stages[0]!;
    const second = flow.stages[1]!;
    const result = addFlowStage(flow, "condition", { afterStageId: first.id });
    expect(result.flow.stages.map((stage) => stage.id)).toEqual([
      first.id,
      result.stageId,
      second.id,
      "confirmation",
    ]);
    const target = result.flow.stages.find((stage) => stage.id === first.id)!;
    const inserted = result.flow.stages.find((stage) => stage.id === result.stageId)!;
    expect(target.next).toBe(result.stageId);
    expect(inserted.next).toBe(second.id);
    expect(inserted.type).toBe("condition");
    expect(inserted.condition).toBe("");
  });

  it("adds a stage before confirmation when no target is selected", () => {
    const tree = treeWithTwoSections();
    const flow = createInitialFlow(tree);
    const result = addFlowStage(flow, "action");
    expect(result.flow.stages.map((stage) => stage.type)).toEqual(["form", "form", "action", "confirmation"]);
    const inserted = result.flow.stages.find((stage) => stage.id === result.stageId)!;
    expect(inserted.next).toBe("confirmation");
    expect(result.flow.stages.find((stage) => stage.type === "form" && stage.sectionId === sectionsOf(tree)[1]!.id)?.next).toBe(
      result.stageId,
    );
  });

  it("patches stages and changes the start stage", () => {
    const tree = treeWithTwoSections();
    const flow = createInitialFlow(tree);
    const second = flow.stages[1]!;
    const patched = patchFlowStage(flow, second.id, { next: null });
    expect(patched.stages[1]?.next).toBeNull();
    expect(flow.stages[1]?.next).toBe("confirmation");
    const started = setFlowStart(flow, second.id);
    expect(started.start).toBe(second.id);
    expect(setFlowStart(flow, "missing").start).toBe(flow.start);
  });

  it("adds, orders, edits and removes flow routes", () => {
    const tree = treeWithTwoSections();
    const flow = createInitialFlow(tree);
    const first = flow.stages[0]!;
    const second = flow.stages[1]!;
    const withDefault = patchFlowRoute(
      patchFlowStage(flow, first.id, {
        routes: [{ when: "x == 1", next: second.id }, { next: second.id }],
      }),
      first.id,
      1,
      { label: "Otherwise" },
    );
    const added = addFlowRoute(withDefault, first.id, "confirmation");
    // Conditional routes are inserted before an unconditional fallback.
    expect(added.routeIndex).toBe(1);
    expect(added.flow.stages[0]?.routes?.map((route) => route.when ?? null)).toEqual(["x == 1", "", null]);
    expect(added.flow.stages[0]?.routes?.[1]?.next).toBe("confirmation");

    const edited = patchFlowRoute(added.flow, first.id, added.routeIndex, { when: "x == 2", next: second.id });
    expect(edited.stages[0]?.routes?.[1]).toMatchObject({ when: "x == 2", next: second.id });

    const moved = moveFlowRoute(edited, first.id, 1, -1);
    expect(moved.stages[0]?.routes?.[0]?.when).toBe("x == 2");
    expect(moved.stages[0]?.routes?.[1]?.when).toBe("x == 1");
    expect(moveFlowRoute(moved, first.id, 0, -1)).toEqual(moved);

    const removed = removeFlowRoute(moved, first.id, 1);
    expect(removed.stages[0]?.routes).toHaveLength(2);
    const emptied = removeFlowRoute(
      removeFlowRoute(removeFlowRoute(moved, first.id, 2), first.id, 1),
      first.id,
      0,
    );
    expect(emptied.stages[0]?.routes).toBeUndefined();
  });

  it("adds, edits and removes flow actions", () => {
    const tree = treeWithTwoSections();
    const flow = createInitialFlow(tree);
    const stage = flow.stages[0]!;
    const added = addFlowAction(flow, stage.id);
    expect(added.actionIndex).toBe(0);
    expect(added.flow.stages[0]?.actions).toEqual([
      expect.objectContaining({ type: "email", title: "Email notification" }),
    ]);
    const edited = patchFlowAction(added.flow, stage.id, 0, {
      type: "webhook",
      title: "Notify service",
      when: "sent == true",
      trigger: "payment.paid",
      config: { url: "https://example.gov.uk/hook" },
    });
    expect(edited.stages[0]?.actions?.[0]).toMatchObject({
      type: "webhook",
      title: "Notify service",
      when: "sent == true",
      trigger: "payment.paid",
      config: { url: "https://example.gov.uk/hook" },
    });
    const removed = removeFlowAction(edited, stage.id, 0);
    expect(removed.stages[0]?.actions).toBeUndefined();
  });

  it("removes non-form stages and repairs links and routes, but never removes form stages", () => {
    const tree = treeWithTwoSections();
    const flow = createInitialFlow(tree);
    const first = flow.stages[0]!;
    const second = flow.stages[1]!;
    const inserted = addFlowStage(flow, "condition", { afterStageId: first.id });
    const stageId = inserted.stageId;
    const linked = patchFlowStage(
      patchFlowStage(inserted.flow, first.id, {
        routes: [{ when: "x == 1", next: stageId }, { next: second.id }],
      }),
      stageId,
      { routes: [{ when: "y == 1", next: second.id }], next: "confirmation" },
    );
    const removed = removeFlowStage(linked, stageId);
    expect(removed.stages.some((stage) => stage.id === stageId)).toBe(false);
    expect(removed.stages[0]?.next).toBe("confirmation");
    expect(removed.stages[0]?.routes?.[0]?.next).toBe("confirmation");
    expect(removed.start).toBe(first.id);

    // Form stages are managed from the form editor and cannot be removed here.
    expect(removeFlowStage(removed, first.id).stages).toHaveLength(removed.stages.length);

    // Removing the start stage moves the start to a valid remaining stage.
    const startedAtInserted = setFlowStart(linked, stageId);
    const afterStartRemoved = removeFlowStage(startedAtInserted, stageId);
    expect(afterStartRemoved.stages.some((stage) => stage.id === afterStartRemoved.start)).toBe(true);
  });

  it("applies an edited flow draft when reconciling a published definition", () => {
    const tree = treeWithTwoSections();
    const sections = sectionsOf(tree);
    const original: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "flow-publish",
      name: "Old name",
      sections,
      flow: {
        id: "old-flow",
        start: "old-stage",
        stages: [
          { id: "old-stage", title: sections[0]!.title, type: "form", sectionId: sections[0]!.id, next: "confirmation" },
          { id: "confirmation", title: "Confirmation", type: "confirmation", next: null },
        ],
      },
    };
    const converted = convertToForm(structuredClone(tree)).form;
    const flow = createInitialFlow(tree, original.flow);
    const first = flow.stages[0]!;
    const withCondition = addFlowStage(flow, "condition", { afterStageId: first.id });
    const edited = patchFlowStage(
      patchFlowStage(withCondition.flow, withCondition.stageId, {
        title: "Eligibility check",
        condition: "eligible == true",
        routes: [{ id: "eligible", label: "Eligible", when: "eligible == true", next: flow.stages[1]!.id }],
        next: "confirmation",
        actions: [{ id: "notify", type: "email", title: "Notify team", config: { to: "team@example.gov.uk" } }],
      }),
      first.id,
      { next: withCondition.stageId },
    );
    const result = reconcilePublishedDefinition(original, converted, "flow-publish", tree, edited);
    expect(result.flow?.id).toBe("old-flow");
    expect(result.flow?.start).toBe(first.id);
    const condition = result.flow?.stages.find((stage) => stage.id === withCondition.stageId);
    expect(condition).toMatchObject({
      title: "Eligibility check",
      type: "condition",
      condition: "eligible == true",
      next: "confirmation",
      actions: [expect.objectContaining({ id: "notify", type: "email" })],
    });
    expect(condition?.routes?.[0]).toMatchObject({
      id: "eligible",
      label: "Eligible",
      when: "eligible == true",
      next: result.flow?.stages.find((stage) => stage.type === "form" && stage.sectionId === sections[1]!.id)?.id,
    });
    // Original flow is untouched.
    expect(original.flow?.stages).toHaveLength(2);
  });

  it("adds, edits, orders and removes parallel branches on a parallel stage", () => {
    const tree = treeWithTwoSections();
    const flow = createInitialFlow(tree);
    const first = flow.stages[0]!;
    const second = flow.stages[1]!;
    const inserted = addFlowStage(flow, "parallel", { afterStageId: first.id, title: "Both teams" });
    expect(inserted.flow.stages.find((stage) => stage.id === inserted.stageId)).toMatchObject({
      type: "parallel",
      title: "Both teams",
      next: second.id,
      branches: [],
    });
    expect(inserted.flow.stages[0]?.next).toBe(inserted.stageId);

    const branchA = addFlowBranch(inserted.flow, inserted.stageId, second.id);
    expect(branchA.branchIndex).toBe(0);
    expect(branchA.flow.stages.find((stage) => stage.id === inserted.stageId)?.branches).toEqual([
      { id: "branch-1", title: "Branch 1", start: second.id },
    ]);
    const branchB = addFlowBranch(branchA.flow, inserted.stageId, "confirmation");
    expect(branchB.flow.stages.find((stage) => stage.id === inserted.stageId)?.branches?.map((branch) => branch.id)).toEqual([
      "branch-1",
      "branch-2",
    ]);

    const edited = patchFlowBranch(branchB.flow, inserted.stageId, 0, { title: "Team A", start: second.id });
    expect(edited.stages.find((stage) => stage.id === inserted.stageId)?.branches?.[0]).toEqual({
      id: "branch-1",
      title: "Team A",
      start: second.id,
    });
    expect(patchFlowBranch(edited, inserted.stageId, 0, { title: "" }).stages.find((stage) => stage.id === inserted.stageId)?.branches?.[0]?.title).toBeUndefined();
    const moved = moveFlowBranch(edited, inserted.stageId, 1, -1);
    expect(moved.stages.find((stage) => stage.id === inserted.stageId)?.branches?.map((branch) => branch.id)).toEqual([
      "branch-2",
      "branch-1",
    ]);
    expect(moveFlowBranch(moved, inserted.stageId, 0, -1)).toEqual(moved);

    const oneRemoved = removeFlowBranch(moved, inserted.stageId, 0);
    expect(oneRemoved.stages.find((stage) => stage.id === inserted.stageId)?.branches).toHaveLength(1);
    const allRemoved = removeFlowBranch(oneRemoved, inserted.stageId, 0);
    expect(allRemoved.stages.find((stage) => stage.id === inserted.stageId)?.branches).toBeUndefined();
  });

  it("reconciles parallel branch references when sections or stages are removed", () => {
    const existing: FormFlow = {
      start: "a",
      stages: [
        { id: "a", title: "A", type: "form", sectionId: "a", next: "gate" },
        {
          id: "gate",
          title: "Gate",
          type: "parallel",
          branches: [
            { id: "ba", title: "A side", start: "b" },
            { id: "bb", title: "C side", start: "c" },
          ],
          next: "confirmation",
        },
        { id: "b", title: "B", type: "form", sectionId: "b", next: "confirmation" },
        { id: "c", title: "C", type: "form", sectionId: "c", next: null },
        { id: "confirmation", title: "Done", type: "confirmation", next: null },
      ],
    };
    const removedB = reconcileFlowWithSections(existing, [
      { id: "a", title: "A", fields: [] },
      { id: "c", title: "C", fields: [] },
    ]);
    expect(removedB.stages.find((stage) => stage.id === "gate")?.branches).toEqual([
      { id: "ba", title: "A side", start: "confirmation" },
      { id: "bb", title: "C side", start: "c" },
    ]);
    // A branch whose removed start has no next target is dropped when empty branches remain.
    const removedBoth = reconcileFlowWithSections(existing, [
      { id: "a", title: "A", fields: [] },
      { id: "d", title: "D", fields: [] },
    ]);
    expect(removedBoth.stages.find((stage) => stage.id === "gate")?.branches).toEqual([
      { id: "ba", title: "A side", start: "confirmation" },
    ]);
    const noBranchesLeft = reconcileFlowWithSections(
      patchFlowStage(existing, "gate", { branches: [{ id: "bb", title: "C side", start: "c" }] }),
      [
        { id: "a", title: "A", fields: [] },
        { id: "d", title: "D", fields: [] },
      ],
    );
    expect(noBranchesLeft.stages.find((stage) => stage.id === "gate")?.branches).toBeUndefined();

    // Removing a non-form stage that a branch starts at repairs the branch to that stage's next target.
    const linked = patchFlowStage(existing, "gate", {
      branches: [
        { id: "ba", title: "A side", start: "check" },
        { id: "bb", title: "C side", start: "c" },
      ],
    });
    const withCheck = addFlowStage(linked, "condition", { afterStageId: "a" });
    const checkStageId = withCheck.stageId;
    const wired = patchFlowStage(
      patchFlowStage(withCheck.flow, "gate", {
        branches: [
          { id: "ba", title: "A side", start: checkStageId },
          { id: "bb", title: "C side", start: "c" },
        ],
      }),
      "a",
      { next: checkStageId },
    );
    const repaired = patchFlowStage(wired, checkStageId, { next: "b" });
    const afterRemoval = removeFlowStage(repaired, checkStageId);
    expect(afterRemoval.stages.find((stage) => stage.id === "gate")?.branches?.[0]).toEqual({
      id: "ba",
      title: "A side",
      start: "b",
    });
  });

  it("preserves parallel stages and branches when publishing a flow draft", () => {
    const tree = treeWithTwoSections();
    const sections = sectionsOf(tree);
    const converted = convertToForm(structuredClone(tree)).form;
    const original: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "parallel-publish",
      name: "Parallel",
      sections,
      flow: createInitialFlow(tree),
    };
    const draft = createInitialFlow(tree, original.flow);
    const first = draft.stages[0]!;
    const second = draft.stages[1]!;
    const inserted = addFlowStage(draft, "parallel", { afterStageId: first.id });
    const withBranch = addFlowBranch(inserted.flow, inserted.stageId, second.id);
    const withSecondBranch = addFlowBranch(withBranch.flow, inserted.stageId, "confirmation");
    const edited = patchFlowBranch(
      patchFlowBranch(withSecondBranch.flow, inserted.stageId, 0, { title: "First team", start: second.id }),
      inserted.stageId,
      1,
      { title: "Second team", start: "confirmation" },
    );
    const result = reconcilePublishedDefinition(original, converted, "parallel-publish", tree, edited);
    const parallel = result.flow?.stages.find((stage) => stage.id === inserted.stageId);
    expect(parallel).toMatchObject({
      type: "parallel",
      title: "Parallel branches",
      next: second.id,
      branches: [
        { id: "branch-1", title: "First team", start: second.id },
        { id: "branch-2", title: "Second team", start: "confirmation" },
      ],
    });
    expect(result.flow?.stages.find((stage) => stage.id === first.id)?.next).toBe(inserted.stageId);
    expect(original.flow?.stages.some((stage) => stage.type === "parallel")).toBe(false);
  });

  it("supports a flow draft for a previously flow-less form and a new form", () => {
    const tree = treeWithTwoSections();
    const converted = convertToForm(structuredClone(tree)).form;
    const original: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "no-flow",
      name: "No flow",
      sections: converted.sections,
    };
    const draft = createInitialFlow(tree);
    const edited = addFlowStage(draft, "condition", { afterStageId: draft.stages[0]!.id }).flow;
    const result = reconcilePublishedDefinition(original, { ...converted, flow: undefined }, "no-flow", tree, edited);
    expect(result.flow?.stages.some((stage) => stage.type === "condition")).toBe(true);

    const newResult = reconcilePublishedDefinition(null, converted, "brand-new", tree, edited);
    expect(newResult.id).toBe("brand-new");
    expect(newResult.flow?.stages.some((stage) => stage.type === "condition")).toBe(true);
  });
});
