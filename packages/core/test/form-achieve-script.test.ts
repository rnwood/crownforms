import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  convertToForm,
  executeScriptPlan,
  mapAchieveActionScript,
  walkFormFields,
  type FormDefinition,
  type FormField,
  type ScriptPlan,
} from "../src";
import { FormApi } from "../src/form/runtime/api";
import { FormEngine } from "../src/form/runtime/engine";

const CORE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS_DIR = path.resolve(CORE_DIR, "../../corpus");

function readTree(file: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, "forms", file), "utf8"));
}

function allFields(form: FormDefinition): FormField[] {
  const fields: FormField[] = [];
  for (const section of form.sections) walkFormFields(section.fields, (field) => fields.push(field));
  return fields;
}

function scriptTree(fields: Array<Record<string, unknown>>): unknown {
  return {
    root: {
      formName: "Action scripts",
      props: {},
      sections: [{ id: "main", name: "Main", props: {}, fields }],
    },
    subforms: {},
  };
}

function apiFor(form: FormDefinition, initialValues?: Record<string, unknown>): FormApi {
  return new FormApi(new FormEngine(structuredClone(form), initialValues ? { initialValues } : undefined));
}

function actionButton(dataName: string, action: string): Record<string, unknown> {
  return { type: "button", props: { dataName, label: dataName, action } };
}

describe("AchieveForms props.action script mapping", () => {
  it("maps and executes real corpus action scripts", () => {
    const form001 = convertToForm(readTree("form-001.tree.json"));
    expect(form001.issues.filter((issue) => issue.code.startsWith("achieve-action"))).toEqual([]);
    const plans001 = form001.form.metadata?.scripts ?? [];
    expect(plans001).toHaveLength(1);
    const sendEmail = plans001[0]!;
    expect(sendEmail.language).toBe("crownforms/form-script/1");
    expect(sendEmail.source).toMatchObject({
      vendor: "achieveforms",
      fieldKey: "sendTheEmail",
      scriptName: "sendTheEmail",
    });
    expect(sendEmail.trigger).toBe("click");
    expect(sendEmail.unmapped).toEqual([]);
    expect(sendEmail.functions?.map((fn) => fn.name)).toEqual(["myFunction"]);
    expect(sendEmail.functions?.[0]?.body).toEqual([
      expect.objectContaining({
        kind: "call",
        method: "setFieldValue",
        args: [
          { kind: "literal", value: "Name" },
          { kind: "literal", value: "Send email has been clicked" },
        ],
      }),
    ]);
    expect(sendEmail.statements).toEqual([expect.objectContaining({ kind: "functionCall", name: "myFunction" })]);
    const api001 = apiFor(form001.form, { ARNIE: [{}] });
    expect(executeScriptPlan(sendEmail, api001).errors).toEqual([]);
    expect(api001.getFieldValue("Name")).toBe("Send email has been clicked");
    // The raw script is preserved for traceability.
    const button001 = allFields(form001.form).find((field) => field.key === "sendTheEmail")!;
    expect((button001.extensions?.achieve as Record<string, unknown>).action).toContain("document.getElementById");

    const form002 = convertToForm(readTree("form-002.tree.json"));
    expect(form002.issues.filter((issue) => issue.code.startsWith("achieve-action"))).toEqual([]);
    const plans002 = form002.form.metadata?.scripts ?? [];
    expect(plans002).toHaveLength(2);
    const postcodeSearch = plans002.find((plan) => plan.source.scriptName === "postcodeSearch")!;
    expect(postcodeSearch.unmapped).toEqual([]);
    expect(JSON.stringify(postcodeSearch)).toContain('"method":"setFieldValue"');
    expect(JSON.stringify(postcodeSearch)).toContain('"value":"postcodeListSwitch1"');
    expect(JSON.stringify(postcodeSearch)).toContain('"value":"true"');
    // dispatchEvent calls are mapped no-ops rather than unmapped statements.
    expect(JSON.stringify(postcodeSearch)).not.toContain('"kind":"unmapped"');
    expect(postcodeSearch.statements[1]).toMatchObject({
      kind: "if",
      consequent: [{ kind: "block", body: [{ kind: "call", method: "setFieldValue" }] }],
    });
    const api002 = apiFor(form002.form);
    expect(executeScriptPlan(postcodeSearch, api002).errors).toEqual([]);
    expect(api002.getFieldValue("postcodeListSwitch1")).toBe("true");

    const form017 = convertToForm(readTree("form-017.tree.json"));
    const plans017 = form017.form.metadata?.scripts ?? [];
    expect(plans017).toHaveLength(1);
    const lookupAddress = plans017[0]!;
    expect(lookupAddress.source).toMatchObject({ vendor: "achieveforms", fieldKey: "lookupAddress1", scriptName: "lookupAddress1" });
    expect(lookupAddress.trigger).toBe("click");
    expect(lookupAddress.unmapped).toEqual([]);
    expect(JSON.stringify(lookupAddress)).toContain('"method":"getFieldValue"');
    expect(JSON.stringify(lookupAddress)).toContain('"method":"setFieldValue"');
    expect(JSON.stringify(lookupAddress)).toContain('"kind":"method"');
    expect(JSON.stringify(lookupAddress)).toContain('"method":"trim"');
    expect(JSON.stringify(lookupAddress.statements)).not.toContain('"method":"trigger"');
    const warning017 = form017.issues.filter((issue) => issue.code === "achieve-action-script-unmapped");
    expect(warning017).toEqual([]);
    expect(form017.form.metadata?.conversion ?? []).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "achieve-action-script-unmapped" })]),
    );
    const api017 = apiFor(form017.form, { outPortPostcode: "  AB1 2CD  " });
    expect(executeScriptPlan(lookupAddress, api017).errors).toEqual([]);
    expect(api017.getFieldValue("outPortPostcode")).toBe("AB1 2CD");
  });

  it("resolves raw field names/dataNames to converted keys for getElementById, querySelector and value reads", () => {
    const result = convertToForm(
      scriptTree([
        { type: "text", props: { dataName: "First Name", label: "First name" } },
        { type: "text", props: { dataName: "postcodeListSwitch1", label: "Switch" } },
        actionButton(
          "go",
          `
            var el = document.querySelector('[name="postcodeListSwitch1"]');
            el.value = document.getElementById("First Name").value;
            if (el) {
              el.value = "true";
              el.dispatchEvent(new Event("change", { bubbles: true }));
            }
            document.getElementById("First Name").value = "Ada";
          `,
        ),
      ]),
    );
    expect(result.issues.filter((issue) => issue.code.startsWith("achieve-action"))).toEqual([]);
    const form = result.form;
    expect(allFields(form).some((field) => field.key === "First_Name")).toBe(true);
    const plan = form.metadata?.scripts?.[0]!;
    expect(plan.unmapped).toEqual([]);
    expect(plan.statements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "call",
          method: "setFieldValue",
          args: [{ kind: "literal", value: "postcodeListSwitch1" }, { kind: "field", key: "First_Name" }],
        }),
        expect.objectContaining({
          kind: "call",
          method: "setFieldValue",
          args: [{ kind: "literal", value: "First_Name" }, { kind: "literal", value: "Ada" }],
        }),
      ]),
    );
    const api = apiFor(form, { First_Name: "Grace" });
    const execution = executeScriptPlan(plan, api);
    expect(execution.errors).toEqual([]);
    expect(api.getFieldValue("postcodeListSwitch1")).toBe("true");
    expect(api.getFieldValue("First_Name")).toBe("Ada");
  });

  it("maps jQuery val getters/setters and ignores trigger events", () => {
    const result = convertToForm(
      scriptTree([
        { type: "text", props: { dataName: "outPortPostcode", label: "Postcode" } },
        actionButton(
          "lookupAddress",
          `
            var code = $('#outPortPostcode').val();
            $('#outPortPostcode').val(code + "!");
            $('#outPortPostcode').trigger('input');
          `,
        ),
      ]),
    );
    expect(result.issues.filter((issue) => issue.code.startsWith("achieve-action"))).toEqual([]);
    const plan = result.form.metadata?.scripts?.[0]!;
    expect(plan.unmapped).toEqual([]);
    expect(plan.statements).toHaveLength(2);
    expect(plan.statements[0]).toMatchObject({
      kind: "setLocal",
      name: "code",
      value: { kind: "call", method: "getFieldValue", args: [{ kind: "literal", value: "outPortPostcode" }] },
    });
    expect(plan.statements[1]).toMatchObject({
      kind: "call",
      method: "setFieldValue",
      args: [{ kind: "literal", value: "outPortPostcode" }, { kind: "binary", operator: "+" }],
    });
    const api = apiFor(result.form, { outPortPostcode: "AB1 2CD" });
    expect(executeScriptPlan(plan, api).errors).toEqual([]);
    expect(api.getFieldValue("outPortPostcode")).toBe("AB1 2CD!");
  });

  it("maps top-level function declarations and calls", () => {
    const result = convertToForm(
      scriptTree([
        { type: "text", props: { dataName: "Display Name", label: "Display name" } },
        actionButton(
          "send",
          `
            myFunction();
            function myFunction() {
              document.getElementById("Display Name").value = "Send email has been clicked";
            }
          `,
        ),
      ]),
    );
    expect(result.issues.filter((issue) => issue.code.startsWith("achieve-action"))).toEqual([]);
    const plan = result.form.metadata?.scripts?.[0]!;
    expect(plan.unmapped).toEqual([]);
    expect(plan.statements).toEqual([expect.objectContaining({ kind: "functionCall", name: "myFunction" })]);
    expect(plan.functions).toEqual([
      expect.objectContaining({
        name: "myFunction",
        params: [],
        body: [
          expect.objectContaining({
            kind: "call",
            method: "setFieldValue",
            args: [{ kind: "literal", value: "Display_Name" }, { kind: "literal", value: "Send email has been clicked" }],
          }),
        ],
      }),
    ]);
    const api = apiFor(result.form);
    expect(executeScriptPlan(plan, api).errors).toEqual([]);
    expect(api.getFieldValue("Display_Name")).toBe("Send email has been clicked");
  });

  it("reports parse errors as one warning per script and preserves the raw script", () => {
    const source = "function ( {";
    const result = convertToForm(
      scriptTree([
        { type: "text", props: { dataName: "target", label: "Target" } },
        actionButton("broken", source),
      ]),
    );
    const plan = result.form.metadata?.scripts?.[0]!;
    expect(plan.language).toBe("crownforms/form-script/1");
    expect(plan.statements).toEqual([]);
    expect(plan.unmapped).toEqual([]);
    expect(plan.issues.length).toBeGreaterThan(0);
    const parseWarnings = result.issues.filter((issue) => issue.code === "achieve-action-script-parse-error");
    expect(parseWarnings).toHaveLength(1);
    expect(parseWarnings[0]).toMatchObject({ severity: "warning", code: "achieve-action-script-parse-error" });
    expect(result.issues.some((issue) => issue.code === "achieve-action-script-unmapped")).toBe(false);
    const button = allFields(result.form).find((field) => field.key === "broken")!;
    expect((button.extensions?.achieve as Record<string, unknown>).action).toBe(source);
  });

  it("collects unmapped statements and functions in plan metadata with one warning per script", () => {
    const result = convertToForm(
      scriptTree([
        { type: "text", props: { dataName: "target", label: "Target" } },
        actionButton(
          "mixed",
          `
            document.getElementById("target").value = "ok";
            unknownHelper("x");
            function logSomething() {
              console.log("ignored");
            }
            logSomething();
          `,
        ),
        actionButton(
          "clean",
          `document.getElementById("target").value = "clean";`,
        ),
      ]),
    );
    const plans = result.form.metadata?.scripts ?? [];
    expect(plans).toHaveLength(2);
    const mixed = plans.find((plan) => plan.source.scriptName === "mixed")!;
    expect(mixed.statements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "call", method: "setFieldValue" }),
        expect.objectContaining({ kind: "unmapped", source: expect.stringContaining("unknownHelper") }),
        expect.objectContaining({ kind: "functionCall", name: "logSomething" }),
      ]),
    );
    expect(mixed.functions?.[0]?.body).toEqual([expect.objectContaining({ kind: "unmapped", source: expect.stringContaining("console.log") })]);
    expect(mixed.unmapped.some((snippet) => snippet.includes("unknownHelper"))).toBe(true);
    expect(mixed.unmapped.some((snippet) => snippet.includes("console.log"))).toBe(true);
    const unmappedWarnings = result.issues.filter((issue) => issue.code === "achieve-action-script-unmapped");
    expect(unmappedWarnings).toHaveLength(1);
    expect(unmappedWarnings[0]?.path).toContain("mixed.action");
    const clean = plans.find((plan) => plan.source.scriptName === "clean")!;
    expect(clean.unmapped).toEqual([]);
    const api = apiFor(result.form);
    expect(executeScriptPlan(mixed, api).errors).toEqual([]);
    expect(api.getFieldValue("target")).toBe("ok");
  });

  it("maps scripts directly with a resolver and falls back to converted identifiers", () => {
    const mapped = mapAchieveActionScript(
      `document.querySelector('[name="Full Name"]').value = "Ada"; $('[name="Full Name"]').val("Grace");`,
      {
        fieldKey: "go",
        scriptName: "go",
        trigger: "click",
        resolveFieldKey: (raw) => (raw === "Full Name" ? "Full_Name" : undefined),
      },
    );
    expect(mapped.plan.source).toMatchObject({ vendor: "achieveforms", fieldKey: "go", scriptName: "go" });
    expect(mapped.plan.trigger).toBe("click");
    expect(mapped.plan.unmapped).toEqual([]);
    expect(mapped.issues).toEqual([]);
    expect(mapped.plan.statements).toEqual([
      expect.objectContaining({
        kind: "call",
        method: "setFieldValue",
        args: [{ kind: "literal", value: "Full_Name" }, { kind: "literal", value: "Ada" }],
      }),
      expect.objectContaining({
        kind: "call",
        method: "setFieldValue",
        args: [{ kind: "literal", value: "Full_Name" }, { kind: "literal", value: "Grace" }],
      }),
    ]);

    const fallback = mapAchieveActionScript(`document.getElementById("Full Name").value = "Ada";`);
    const plan = fallback.plan as ScriptPlan;
    expect(plan.statements[0]).toMatchObject({
      kind: "call",
      method: "setFieldValue",
      args: [
        { kind: "literal", value: "Full_Name" },
        { kind: "literal", value: "Ada" },
      ],
    });
  });
});
