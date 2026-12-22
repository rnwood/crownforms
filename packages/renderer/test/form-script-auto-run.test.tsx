import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { FormDefinition, ScriptExpression, ScriptPlan, ScriptProvider } from "@crownforms/core";
import { FormRenderer } from "../src";

const literal = (value: string | number | boolean | null): ScriptExpression => ({ kind: "literal", value });

const baseForm: FormDefinition = {
  format: "crownforms/form",
  version: "1.0",
  id: "script-render-form",
  name: "script-render-form",
  title: "Scripted form",
  sections: [
    {
      id: "main",
      title: "Main",
      fields: [
        { key: "name", type: "text", label: "Your name", required: true },
        { key: "note", type: "text", label: "Note" },
        { key: "go", type: "button", label: "Go" },
      ],
    },
  ],
};

function buildScriptedForm(): FormDefinition {
  const scripts: ScriptPlan[] = [
    {
      language: "crownforms/form-script/1",
      source: { vendor: "powerpages", scriptName: "startup" },
      trigger: "load",
      autoRun: true,
      statements: [
        { kind: "call", method: "setFieldHint", args: [literal("name"), literal("Auto hint")] },
        { kind: "call", method: "setFieldValue", args: [literal("note"), literal("loaded")] },
      ],
      unmapped: [],
      issues: [],
    },
    {
      language: "crownforms/form-script/1",
      source: { vendor: "powerpages", scriptName: "onNameChange", fieldKey: "name" },
      trigger: "change",
      autoRun: true,
      statements: [
        { kind: "call", method: "setFieldValue", args: [literal("note"), { kind: "field", key: "name" }] },
      ],
      unmapped: [],
      issues: [],
    },
    {
      language: "crownforms/form-script/1",
      source: { vendor: "achieveforms", scriptName: "goAction", fieldKey: "go" },
      trigger: "click",
      autoRun: true,
      statements: [{ kind: "call", method: "setFieldValue", args: [literal("note"), literal("clicked")] }],
      unmapped: [],
      issues: [],
    },
    {
      language: "crownforms/form-script/1",
      source: { vendor: "goss", scriptName: "VALFUNC", fieldKey: "name" },
      trigger: "validate",
      autoRun: true,
      statements: [
        {
          kind: "if",
          test: {
            kind: "binary",
            operator: "==",
            left: { kind: "call", method: "getFieldValue", args: [literal("name")] },
            right: literal("bad"),
          },
          consequent: [{ kind: "call", method: "setError", args: [literal("name"), literal("Script says bad"), literal("script")] }],
          alternate: [{ kind: "call", method: "clearError", args: [literal("name"), literal("script")] }],
        },
      ],
      unmapped: [],
      issues: [],
    },
    {
      language: "crownforms/form-script/1",
      source: { vendor: "powerpages", scriptName: "onSubmit" },
      trigger: "submit",
      autoRun: true,
      statements: [{ kind: "provider", namespace: "testPlatform", method: "ping", args: [] }],
      unmapped: [],
      issues: [],
    },
    {
      language: "crownforms/form-script/1",
      source: { vendor: "goss", scriptName: "disabled" },
      trigger: "load",
      autoRun: false,
      statements: [{ kind: "call", method: "setFieldValue", args: [literal("note"), literal("should not run")] }],
      unmapped: [],
      issues: [],
    },
  ];
  return { ...baseForm, metadata: { scripts } };
}

describe("FormRenderer script plan auto-run", () => {
  it("runs load, change, click, validate and submit plans, including providers", async () => {
    const user = userEvent.setup();
    const ping = vi.fn(() => "pong");
    const providers: Record<string, ScriptProvider> = { testPlatform: { ping } };
    const onSubmit = vi.fn(async () => ({ reference: "SCRIPT-REF" }));
    const executed: string[] = [];
    render(
      <FormRenderer
        form={buildScriptedForm()}
        showSummary={false}
        scriptProviders={providers}
        onSubmit={onSubmit}
        onReady={(api) => {
          api.on("scriptExecuted", (event) => executed.push(`${event.trigger}:${event.plan.source.scriptName}`));
        }}
      />,
    );

    // Load plan ran, while autoRun:false was skipped.
    expect(screen.getByText("Auto hint")).toHaveClass("govuk-hint");
    expect(screen.getByLabelText("Note")).toHaveValue("loaded");
    expect(executed).toContain("load:startup");
    expect(executed).not.toContain("load:disabled");

    // Change plan reacts to field changes through the common FormApi.
    fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "Ada" } });
    expect(screen.getByLabelText("Note")).toHaveValue("Ada");
    expect(executed).toContain("change:onNameChange");

    // Click plan runs when the button field emits an action event.
    await user.click(screen.getByRole("button", { name: "Go" }));
    expect(screen.getByLabelText("Note")).toHaveValue("clicked");
    expect(executed).toContain("click:goAction");

    // Validate plan sets a script error that blocks Continue.
    fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "bad" } });
    expect(screen.getByLabelText("Note")).toHaveValue("bad");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getAllByText("Script says bad").length).toBeGreaterThanOrEqual(1);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(executed.filter((entry) => entry === "validate:VALFUNC").length).toBeGreaterThanOrEqual(1);

    // Clearing the script condition lets validation pass; submit plan invokes the provider.
    fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "Ada" } });
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Application complete"));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(ping).toHaveBeenCalledTimes(1);
    expect(executed).toContain("submit:onSubmit");
  });

  it("can disable automatic script plans for manual host control", async () => {
    const user = userEvent.setup();
    const ping = vi.fn();
    const onSubmit = vi.fn(async () => ({ reference: "MANUAL-REF" }));
    render(
      <FormRenderer
        form={buildScriptedForm()}
        showSummary={false}
        autoRunScripts={false}
        scriptProviders={{ testPlatform: { ping } }}
        onSubmit={onSubmit}
      />,
    );
    expect(screen.getByLabelText("Note")).toHaveValue("");
    expect(screen.queryByText("Auto hint")).toBeNull();
    fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "Ada" } });
    expect(screen.getByLabelText("Note")).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Application complete"));
    expect(ping).not.toHaveBeenCalled();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});
