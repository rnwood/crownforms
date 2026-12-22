import { describe, expect, it, vi } from "vitest";
import { FormApi } from "../src/form/runtime/api";
import { FormEngine } from "../src/form/runtime/engine";
import type { FormDefinition } from "../src/form/model/types";
import {
  attachScriptPlans,
  executeScriptPlan,
  type ScriptPlan,
  type ScriptProvider,
} from "../src/form/script";

const form: FormDefinition = {
  format: "crownforms/form",
  version: "1.0",
  id: "script-triggers",
  name: "script-triggers",
  sections: [
    {
      id: "main",
      title: "Main",
      fields: [
        { key: "a", type: "text", label: "A" },
        { key: "b", type: "text", label: "B" },
        { key: "go", type: "button", label: "Go" },
      ],
    },
  ],
};

function plan(partial: Partial<ScriptPlan> & Pick<ScriptPlan, "trigger" | "statements">): ScriptPlan {
  return {
    language: "crownforms/form-script/1",
    source: { vendor: "test" },
    unmapped: [],
    issues: [],
    ...partial,
  };
}

const literal = (value: string | number | boolean | null) => ({ kind: "literal" as const, value });

describe("mapped script plan triggers", () => {
  it("runs load/ready plans, queues change plans and maps click actions", () => {
    const plans: ScriptPlan[] = [
      plan({
        trigger: "load",
        autoRun: true,
        statements: [{ kind: "call", method: "setFieldValue", args: [literal("a"), literal("start")] }],
      }),
      plan({
        trigger: "ready",
        autoRun: true,
        statements: [{ kind: "call", method: "setVariable", args: [literal("ready"), literal(true)] }],
      }),
      plan({
        trigger: "change",
        autoRun: true,
        source: { vendor: "test", fieldKey: "a" },
        statements: [{ kind: "call", method: "setFieldValue", args: [literal("b"), { kind: "field", key: "a" }] }],
      }),
      plan({
        trigger: "click",
        autoRun: true,
        source: { vendor: "test", fieldKey: "go" },
        statements: [{ kind: "call", method: "setFieldValue", args: [literal("b"), literal("clicked")] }],
      }),
      plan({
        trigger: "validate",
        autoRun: true,
        statements: [{ kind: "call", method: "setError", args: [literal("a"), literal("Script error"), literal("script")] }],
      }),
      plan({
        trigger: "load",
        autoRun: false,
        statements: [{ kind: "call", method: "setFieldValue", args: [literal("b"), literal("not auto-run")] }],
      }),
    ];
    const events: Array<{ trigger: string; errors: string[] }> = [];
    const api = new FormApi(new FormEngine(structuredClone(form)));
    api.on("scriptExecuted", (event) => events.push({ trigger: event.trigger, errors: event.errors }));
    const runner = attachScriptPlans(api, plans, { onExecuted: (record) => events.push({ trigger: `cb:${record.trigger}`, errors: [] }) });

    expect(runner.plans).toHaveLength(5);
    // load plan set a, which queued the change plan for field a.
    expect(api.getFieldValue("a")).toBe("start");
    expect(api.getFieldValue("b")).toBe("start");
    expect(api.getVariable("ready")).toBe(true);
    expect(events.filter((event) => event.trigger === "load" && event.errors.length === 0)).toHaveLength(1);
    expect(events.some((event) => event.trigger === "ready")).toBe(true);
    expect(events.some((event) => event.trigger === "change")).toBe(true);

    // Only a change to the configured source field triggers the field-scoped plan.
    api.setFieldValue("b", "other");
    expect(api.getFieldValue("b")).toBe("other");
    api.setFieldValue("a", "next");
    expect(api.getFieldValue("b")).toBe("next");

    api.notify("action", { field: api.getField!("go"), stageId: null });
    expect(api.getFieldValue("b")).toBe("clicked");

    // Manual validate trigger (used by the renderer before Continue/Submit).
    const validated = runner.run("validate");
    expect(validated).toHaveLength(1);
    expect(api.validateField("a").map((error) => error.message)).toContain("Script error");

    runner.dispose();
    api.setFieldValue("a", "after dispose");
    expect(api.getFieldValue("b")).toBe("clicked");
    api.notify("action", { field: api.getField!("go"), stageId: null });
    expect(api.getFieldValue("b")).toBe("clicked");
  });

  it("handles provider calls and method expressions with graceful errors", () => {
    const saveEntity = vi.fn(() => "saved");
    const providers: Record<string, ScriptProvider> = { powerPages: { saveEntity } };
    const api = new FormApi(new FormEngine(structuredClone(form)), undefined, { providers });
    expect(api.getScriptProviderNames()).toEqual(["powerPages"]);
    const planWithProvider = plan({
      trigger: "submit",
      statements: [
        { kind: "provider", namespace: "powerPages", method: "saveEntity", args: [] },
        { kind: "call", method: "setFieldValue", args: [literal("b"), { kind: "method", object: { kind: "literal", value: "  trimmed  " }, method: "trim", args: [] }] },
      ],
    });
    const direct = executeScriptPlan(planWithProvider, api);
    expect(direct.errors).toEqual([]);
    expect(saveEntity).toHaveBeenCalledTimes(1);
    expect(api.getFieldValue("b")).toBe("trimmed");

    const missing = executeScriptPlan(
      plan({ trigger: "submit", statements: [{ kind: "provider", namespace: "powerPages", method: "missing", args: [] }] }),
      api,
    );
    expect(missing.errors).toEqual(['Unknown script provider method "powerPages.missing"']);
    const unregistered = executeScriptPlan(
      plan({ trigger: "submit", statements: [{ kind: "provider", namespace: "dataverse", method: "save", args: [] }] }),
      api,
    );
    expect(unregistered.errors).toEqual(['No script provider registered for "dataverse"']);

    const runner = attachScriptPlans(api, [planWithProvider], { runInitial: false });
    const records = runner.run("submit");
    expect(records).toHaveLength(1);
    expect(saveEntity).toHaveBeenCalledTimes(2);
    runner.dispose();
    api.unregisterScriptProvider("powerPages");
    expect(api.callScriptProvider.bind(api, "powerPages", "saveEntity", [])).toThrow('No script provider registered for "powerPages"');
  });
});
