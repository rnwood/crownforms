import { describe, expect, it } from "vitest";
import { collectFormImplementationWarnings } from "../src/form/analysis/warnings";
import type { FormDefinition } from "../src/form/model/types";

const form: FormDefinition = {
  format: "crownforms/form",
  version: "1.0",
  id: "warnings-test",
  name: "warnings-test",
  sections: [
    {
      id: "details",
      title: "Details",
      validation: "isValid(email)",
      fields: [
        { key: "name", type: "text", label: "Your name", visibleWhen: "coords(name) == 'x'" },
        { key: "email", type: "text", label: "Email" },
        { key: "ok", type: "calculated", label: "OK", formula: 'add(upper(name), variable("suffix", ""))' },
      ],
    },
  ],
  flow: {
    start: "step",
    stages: [
      { id: "step", title: "Step one", type: "form", sectionId: "details", next: "check" },
      {
        id: "check",
        title: "Check",
        type: "condition",
        condition: "allowed(name)",
        routes: [{ when: "score(name) > 2", next: "done" }],
        actions: [{ type: "email", title: "Notify", when: "missingFn(email)" }],
        next: "done",
      },
      { id: "done", title: "Done", type: "confirmation" },
    ],
  },
  metadata: {
    scripts: [
      {
        language: "crownforms/form-script/1",
        source: { vendor: "powerpages", scriptName: "custom.js", fieldKey: "name", path: "basic-forms/custom.js" },
        trigger: "change",
        statements: [],
        unmapped: ["weirdPlatformCall(name);"],
        issues: [],
      },
      {
        language: "crownforms/form-script/1",
        source: { vendor: "achieveforms", scriptName: "badAction", fieldKey: "email", path: "form.action" },
        trigger: "click",
        statements: [],
        unmapped: [],
        issues: [{ code: "parse-error", message: "Unexpected token", line: 2, column: 4 }],
      },
    ],
  },
};

describe("collectFormImplementationWarnings", () => {
  it("reports unimplemented formula functions and unmapped scripts with designer locations", () => {
    const warnings = collectFormImplementationWarnings(form);
    const expressionMessages = warnings.filter((warning) => warning.category === "expression").map((warning) => warning.message);
    expect(expressionMessages).toEqual(
      expect.arrayContaining([
        'Unimplemented function "coords" in visibility condition',
        'Unimplemented function "isValid" in section validation',
        'Unimplemented function "allowed" in stage condition',
        'Unimplemented function "score" in route condition',
        'Unimplemented function "missingFn" in action guard',
      ]),
    );
    // Built-in functions and the engine `variable()` helper are considered implemented.
    expect(expressionMessages.some((message) => message.includes('"upper"') || message.includes('"variable"'))).toBe(false);

    const coords = warnings.find((warning) => warning.functionName === "coords")!;
    expect(coords.label).toBe('Question "Your name" (name) in Section "Details"');
    expect(coords.location).toMatchObject({ sectionId: "details", fieldKey: "name" });
    expect(coords.detail).toBe("coords(name) == 'x'");

    const route = warnings.find((warning) => warning.functionName === "score")!;
    expect(route.location).toMatchObject({ stageId: "check", routeIndex: 0 });
    expect(route.label).toMatch(/route/i);

    const action = warnings.find((warning) => warning.functionName === "missingFn")!;
    expect(action.location).toMatchObject({ stageId: "check", actionIndex: 0 });

    const scriptWarnings = warnings.filter((warning) => warning.category === "script");
    expect(scriptWarnings).toHaveLength(2);
    const unmapped = scriptWarnings.find((warning) => warning.scriptName === "custom.js")!;
    expect(unmapped.message).toContain('Unimplemented JavaScript in script "custom.js"');
    expect(unmapped.message).toContain("weirdPlatformCall(name);");
    expect(unmapped.location).toMatchObject({ fieldKey: "name", path: "basic-forms/custom.js" });
    expect(unmapped.label).toContain('Question "Your name" (name)');

    const parseError = scriptWarnings.find((warning) => warning.scriptName === "badAction")!;
    expect(parseError.message).toContain("could not be parsed");
    expect(parseError.message).toContain("Unexpected token");
    expect(parseError.location).toMatchObject({ fieldKey: "email", path: "form.action" });
  });

  it("allows host-provided functions to suppress expression warnings", () => {
    const warnings = collectFormImplementationWarnings(form, { knownFunctions: ["coords", "isValid"] });
    expect(warnings.some((warning) => warning.functionName === "coords")).toBe(false);
    expect(warnings.some((warning) => warning.functionName === "isValid")).toBe(false);
    expect(warnings.some((warning) => warning.functionName === "allowed")).toBe(true);
  });

  it("returns no warnings for a clean common-format form", () => {
    const clean: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "clean",
      name: "clean",
      sections: [
        {
          id: "s",
          title: "S",
          fields: [{ key: "a", type: "text", label: "A", formula: "upper(a)" }],
        },
      ],
    };
    expect(collectFormImplementationWarnings(clean)).toEqual([]);
  });
});
