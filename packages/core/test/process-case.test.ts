import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FormEngine,
  convertToForm,
  detectFormFormat,
  exportToAchieveTreeWithIssues,
  getCaseAutomationConfig,
  type FormDefinition,
  type FormField,
  type FormStage,
  walkFormFields,
} from "../src";

const CORE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE_PATH = path.resolve(CORE_DIR, "../../corpus/vendor/service-designer/process-case.json");

function fixture(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8")) as Record<string, unknown>;
}

function converted(): FormDefinition {
  return convertToForm(fixture(), { sourceUrl: "https://example.gov.uk/service", retrievedAt: "2026-12-24T10:00:00.000Z" }).form;
}

function allFields(form: FormDefinition): FormField[] {
  const fields: FormField[] = [];
  for (const section of form.sections) walkFormFields(section.fields, (field) => fields.push(field));
  return fields;
}

function stageByTitle(form: FormDefinition, title: string): FormStage {
  const stage = form.flow?.stages.find((candidate) => candidate.title === title);
  if (!stage) throw new Error(`Missing flow stage "${title}"`);
  return stage;
}

describe("Service Designer process/case conversion", () => {
  it("detects and converts the authored process fixture into sections and flow stages", () => {
    const doc = fixture();
    expect(detectFormFormat(doc)).toBe("achieveforms");
    const result = convertToForm(doc, { sourceUrl: "https://example.gov.uk/service", retrievedAt: "2026-12-24T10:00:00.000Z" });
    expect(result.sourceFormat).toBe("achieveforms");
    const form = result.form;
    expect(form.id).toBe("AF_Process_blue_badge_0001");
    expect(form.name).toBe("Blue Badge application process");
    expect(form.title).toBe("Blue Badge application process");
    expect(form.description).toContain("parallel checks");
    expect(form.metadata?.source).toMatchObject({
      vendor: "achieveforms",
      formId: "AF-Process-blue-badge-0001",
      formName: "Blue Badge application process",
      sourceUrl: "https://example.gov.uk/service",
      retrievedAt: "2026-12-24T10:00:00.000Z",
    });
    expect(form.sections.map((section) => section.title)).toEqual([
      "Applicant details",
      "Evidence and declaration",
      "Assistance details",
      "Financial details",
      "Residency details",
    ]);
    const fields = allFields(form);
    expect(fields.map((field) => `${field.key}:${field.type}`)).toEqual([
      "FullName:text",
      "Email:text",
      "NeedsAssistance:radio",
      "EvidenceUpload:file",
      "Declaration:checkboxes",
      "AssistanceDetails:textarea",
      "FullName_2:text",
      "FinanceNotes:textarea",
      "ResidencyYears:number",
    ]);
    expect(fields.find((field) => field.key === "NeedsAssistance")?.options?.map((choice) => choice.value)).toEqual(["Yes", "No"]);
    expect(fields.find((field) => field.key === "FullName_2")?.extensions?.achieve).toMatchObject({
      originalSourceName: "FullName",
      sourceName: "FullName_2",
    });
    // Section ids are preserved for designer/Service Designer round trips.
    expect(form.sections[0]?.extensions?.achieve).toMatchObject({ id: form.sections[0]?.id });

    const flow = form.flow!;
    expect(flow.metadata).toMatchObject({ sourceVendor: "achieveforms", sourceProcess: true, sourceProcessId: "AF-Process-blue-badge-0001" });
    const intake = stageByTitle(form, "Your details");
    const evidence = stageByTitle(form, "Evidence");
    const assistance = stageByTitle(form, "Assistance");
    const routeCheck = stageByTitle(form, "Route check");
    const parallel = stageByTitle(form, "Parallel checks");
    const finance = stageByTitle(form, "Financial check");
    const residency = stageByTitle(form, "Residency check");
    const review = stageByTitle(form, "Case review");
    const timer = stageByTitle(form, "Chase timer");
    const integration = stageByTitle(form, "Notify back office");
    const done = stageByTitle(form, "Application received");

    expect(flow.start).toBe(intake.id);
    expect(intake).toMatchObject({ type: "form", next: evidence.id });
    expect(evidence.type).toBe("form");
    expect(evidence.routes).toEqual([
      expect.objectContaining({ when: "text(NeedsAssistance) == text('Yes')", next: assistance.id, label: "Needs assistance" }),
      expect.objectContaining({ next: routeCheck.id, label: "Default" }),
    ]);
    expect(assistance.next).toBe(routeCheck.id);
    expect(routeCheck).toMatchObject({ type: "condition", condition: "text(NeedsAssistance) == text('Yes')" });
    expect(routeCheck.routes?.map((route) => `${route.when ?? "*"}:${route.next}`)).toEqual([
      `text(NeedsAssistance) == text('Yes'):${parallel.id}`,
      `*:${review.id}`,
    ]);
    expect(parallel).toMatchObject({ type: "parallel", next: review.id });
    expect(parallel.branches).toEqual([
      { id: "finance", title: "Financial check", start: finance.id },
      { id: "residency", title: "Residency check", start: residency.id },
    ]);
    expect(finance.next).toBe(review.id);
    expect(residency.next).toBe(review.id);
    expect(review).toMatchObject({ type: "action", next: timer.id });
    expect(review.config).toMatchObject({ source: "achieveforms", process: true, taskId: "case-review" });
    expect(review.actions).toBeUndefined();
    expect(timer).toMatchObject({ type: "action", next: integration.id });
    expect(integration).toMatchObject({ type: "action", next: done.id });
    expect(integration.config).toMatchObject({ stageType: "integration" });
    expect(done).toMatchObject({ type: "confirmation", next: null });
  });

  it("walks the converted process flow through routes, parallel branches and display-less task/timer stages", () => {
    const form = converted();
    const engine = new FormEngine(structuredClone(form));
    const pathFor = (needsAssistance: string) => {
      const local = new FormEngine(structuredClone(form));
      local.setValue("NeedsAssistance", needsAssistance);
      return local.resolveFlowPath().map((stage) => stage.title);
    };

    const standard = pathFor("No");
    expect(standard).toEqual([
      "Your details",
      "Evidence",
      "Route check",
      "Case review",
      "Chase timer",
      "Notify back office",
      "Application received",
    ]);
    const assisted = pathFor("Yes");
    expect(assisted).toEqual([
      "Your details",
      "Evidence",
      "Assistance",
      "Route check",
      "Parallel checks",
      "Financial check",
      "Residency check",
      "Case review",
      "Chase timer",
      "Notify back office",
      "Application received",
    ]);
    engine.setValue("NeedsAssistance", "Yes");
    const progress = engine.getFlowProgress(stageByTitle(form, "Financial check").id)!;
    expect(progress.formStageIds.map((id) => form.flow?.stages.find((stage) => stage.id === id)?.title)).toEqual([
      "Your details",
      "Evidence",
      "Assistance",
      "Financial check",
      "Residency check",
    ]);
    expect(progress.parallelBranches).toEqual([
      expect.objectContaining({
        branchId: "finance",
        title: "Financial check",
        path: [stageByTitle(form, "Financial check").id],
      }),
      expect.objectContaining({
        branchId: "residency",
        title: "Residency check",
        path: [stageByTitle(form, "Residency check").id],
      }),
    ]);
    engine.setValue("FullName", "Ada");
    engine.setValue("Email", "ada@example.gov.uk");
    engine.setValue("EvidenceUpload", []);
    expect(engine.validate().map((error) => error.fieldKey)).toEqual(
      expect.not.arrayContaining(["ResidencyYears"]),
    );
  });

  it("maps case settings, tasks and escalation steps into case automation metadata", () => {
    const form = converted();
    const config = getCaseAutomationConfig(form)!;
    expect(config).toMatchObject({
      sourceProcessId: "AF-Process-blue-badge-0001",
      sourceProcessName: "Blue Badge application process",
      caseType: "BlueBadge",
      queue: "blue-badge-team",
      priority: "normal",
      slaMinutes: 2880,
    });
    expect(config.tasks.map((task) => task.id).sort()).toEqual(["case-review", "eligibility-check", "send-decision-letter"]);
    expect(config.tasks.find((task) => task.id === "eligibility-check")).toMatchObject({
      title: "Check eligibility evidence",
      description: "Review the uploaded evidence and eligibility declarations.",
      assignedTo: "benefits@example.gov.uk",
      queue: "blue-badge-team",
      dueOffsetMinutes: 1440,
      priority: "normal",
    });
    expect(config.tasks.find((task) => task.id === "case-review")).toMatchObject({
      title: "Review case",
      assignedTo: "blue-badge-team@example.gov.uk",
      dueOffsetMinutes: 1440,
      priority: "normal",
    });
    expect(config.tasks.find((task) => task.id === "send-decision-letter")).toMatchObject({
      title: "Send decision letter",
      assignedTo: "benefits@example.gov.uk",
      dueOffsetMinutes: 3000,
    });

    expect(config.escalationSteps.map((step) => `${step.id}:${step.dueOffsetMinutes}`)).toEqual([
      "chase-timer:-1440",
      "reminder:-60",
      "breach:0",
      "letter-overdue:1440",
    ]);
    const reminder = config.escalationSteps.find((step) => step.id === "reminder")!;
    expect(reminder).toMatchObject({
      label: "SLA reminder",
      note: "SLA due in one hour; review the case.",
      createTask: { title: "Review case before deadline", assignedTo: "blue-badge-team@example.gov.uk" },
    });
    const breach = config.escalationSteps.find((step) => step.id === "breach")!;
    expect(breach).toMatchObject({
      label: "SLA breach",
      priority: "urgent",
      queue: "escalations-team",
      email: "escalations@example.gov.uk",
      createTask: {
        title: "Escalated review",
        assignedTo: "duty-officer@example.gov.uk",
        dueOffsetMinutes: 120,
      },
    });
    const chaseTimer = config.escalationSteps.find((step) => step.id === "chase-timer")!;
    expect(chaseTimer).toMatchObject({
      label: "Chase applicant",
      notify: false,
      note: "Chase the applicant if evidence is outstanding.",
      createTask: { title: "Chase applicant for evidence" },
    });
    const letterOverdue = config.escalationSteps.find((step) => step.id === "letter-overdue")!;
    expect(letterOverdue).toMatchObject({
      priority: "high",
      dueOffsetMinutes: 1440,
      createTask: { title: "Chase decision letter", assignedTo: "team-leader@example.gov.uk" },
    });

    expect(config.statusMapping).toMatchObject({
      New: "received",
      "In review": "in_progress",
      "Awaiting info": "awaiting_information",
      Decision: "decision",
      Completed: "closed",
      Withdrawn: "closed",
    });
    const reviewFlowId = stageByTitle(form, "Case review").id;
    const doneFlowId = stageByTitle(form, "Application received").id;
    expect(config.stageMap?.["AF-Stage-review"]).toMatchObject({
      stageId: reviewFlowId,
      title: "Case review",
      kind: "task",
      taskIds: ["case-review"],
      caseStatus: "in_progress",
      sourceStageId: "AF-Stage-review",
    });
    expect(config.stageMap?.["AF-Stage-done"]).toMatchObject({
      stageId: doneFlowId,
      kind: "confirmation",
      caseStatus: "closed",
    });
    expect(config.stageMap?.["AF-Stage-parallel"]).toMatchObject({
      kind: "parallel",
      sourceStageId: "AF-Stage-parallel",
    });
  });

  it("reports unsupported constructs with deterministic warnings and preserves raw process data", () => {
    const result = convertToForm(fixture());
    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "achieve-process-integration-preserved",
        "achieve-process-script-preserved",
        "achieve-process-field-key-renamed",
        "achieve-process-task-status-preserved",
        "achieve-process-stage-integration-preserved",
      ]),
    );
    expect(codes).not.toContain("achieve-process-condition-untranslated");
    expect(codes).not.toContain("achieve-process-stage-type-unsupported");
    expect(result.issues.every((issue) => issue.severity === "warning" && issue.code.startsWith("achieve-process-"))).toBe(true);
    expect(result.form.metadata?.conversion?.length).toBe(result.issues.length);
    const achieveProcess = result.form.metadata?.extensions?.achieveProcess as Record<string, unknown>;
    expect(achieveProcess).toMatchObject({ processId: "AF-Process-blue-badge-0001", processName: "Blue Badge application process" });
    expect((achieveProcess.raw as Record<string, unknown>).processId).toBe("AF-Process-blue-badge-0001");
  });

  it("round-trips case automation and sections through Service Designer tree export and re-import", () => {
    const form = converted();
    const exported = exportToAchieveTreeWithIssues(form);
    expect(exported.issues.map((issue) => issue.code)).toContain("achieve-export-process-preserved");
    expect(exported.tree.root.props.crownFormsCaseAutomation).toEqual(form.metadata?.extensions?.caseAutomation);
    expect(exported.tree.root.sections.map((section) => section.name)).toEqual(form.sections.map((section) => section.title));
    expect(exported.tree.root.sections.map((section) => section.id)).toEqual(form.sections.map((section) => section.id));

    const roundTripped = convertToForm(JSON.parse(JSON.stringify(exported.tree)) as unknown, { format: "achieveforms" });
    const config = getCaseAutomationConfig(roundTripped.form)!;
    expect(config).toMatchObject({
      sourceProcessId: "AF-Process-blue-badge-0001",
      caseType: "BlueBadge",
      queue: "blue-badge-team",
      slaMinutes: 2880,
    });
    expect(config.tasks.map((task) => task.id).sort()).toEqual(["case-review", "eligibility-check", "send-decision-letter"]);
    expect(config.escalationSteps.map((step) => `${step.id}:${step.dueOffsetMinutes}`)).toEqual([
      "chase-timer:-1440",
      "reminder:-60",
      "breach:0",
      "letter-overdue:1440",
    ]);
    expect(roundTripped.form.sections.map((section) => section.id)).toEqual(form.sections.map((section) => section.id));
    expect(allFields(roundTripped.form).map((field) => field.key)).toEqual(allFields(form).map((field) => field.key));
  });

  it("handles unknown stage types, missing targets and untranslatable conditions with warnings", () => {
    const form = convertToForm({
      kind: "process",
      processId: "AF-Process-broken-0001",
      processName: "Broken process",
      stages: [
        {
          id: "AF-Stage-start",
          name: "Start",
          type: "form",
          sections: [{ name: "Start", fields: [{ type: "text", props: { label: "Name", dataName: "Name" } }] }],
          routes: [
            { when: "{Name} mysteryoperator 'x'", next: "AF-Stage-future" },
            { next: "AF-Stage-missing" },
          ],
        },
        { id: "AF-Stage-future", name: "Future", type: "futureStageType", next: "AF-Stage-parallel" },
        {
          id: "AF-Stage-parallel",
          name: "Split",
          type: "parallel",
          branches: [{ id: "b1", start: "AF-Stage-does-not-exist" }],
          next: "AF-Stage-end",
        },
        { id: "AF-Stage-end", name: "Done", type: "end" },
      ],
    });
    const codes = form.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "achieve-process-condition-untranslated",
        "achieve-process-route-target-missing",
        "achieve-process-stage-type-unsupported",
        "achieve-process-branch-target-missing",
      ]),
    );
    const start = form.form.flow!.stages.find((stage) => stage.title === "Start")!;
    // The untranslatable condition is preserved verbatim on the route, not silently discarded.
    expect(start.routes?.[0]?.when).toBe("{Name} mysteryoperator 'x'");
    expect(start.routes?.[0]?.extensions).toMatchObject({ achieveProcess: { rawCondition: "{Name} mysteryoperator 'x'" } });
    // The missing fallback route leaves the start linked to the process confirmation stage.
    expect(start.routes).toHaveLength(1);
    const confirmation = form.form.flow!.stages.find((stage) => stage.type === "confirmation")!;
    expect(confirmation.title).toBe("Done");
    expect(start.next).toBe(confirmation.id);
    const split = form.form.flow!.stages.find((stage) => stage.title === "Split")!;
    expect(split.type).toBe("parallel");
    expect(split.branches).toBeUndefined();
    expect(form.form.flow?.stages.find((stage) => stage.title === "Future")?.type).toBe("action");
    expect(form.form.flow?.stages.find((stage) => stage.title === "Done")?.type).toBe("confirmation");
  });

  it("rejects non-process input and a process with no stages", () => {
    expect(detectFormFormat({ hello: "world" })).toBe("unknown");
    expect(() => convertToForm({ hello: "world" })).toThrow(/Unrecognised/);
    expect(detectFormFormat({ kind: "process", processId: "AF-Process-empty", stages: [] })).toBe("achieveforms");
    expect(() => convertToForm({ kind: "process", processId: "AF-Process-empty", stages: [] })).toThrow(/no stages/);
  });
});
