import { describe, expect, it } from "vitest";
import {
  FormApi,
  FormEngine,
  convertAllToForm,
  executeScriptPlan,
  type FormDefinition,
  type ScriptPlan,
  type ScriptStatement,
} from "../src";

const classicBasicFiles: Record<string, string> = {
  "basic-forms/contact/Contact.basicform.yml": [
    "adx_entityformid: 11111111-1111-4111-8111-111111111111",
    "adx_name: Contact",
    "adx_entityname: contact",
    "adx_formname: Contact",
    "adx_registerstartupscript: |",
    "  function applyDefaults() {",
    "    formContext.getAttribute('firstname').setValue('Ada');",
    "    formContext.getControl('emailaddress1').setDisabled(true);",
    "  }",
    "  $pages.onPagesClientApiReady(function () {",
    "    var name = formContext.getAttribute('firstname').getValue();",
    "    if (name === 'Ada') {",
    "      formContext.getAttribute('lastname').setRequiredLevel('required');",
    "      formContext.getControl('lastname').setNotification('Required');",
    "    } else {",
    "      formContext.getControl('lastname').clearNotification();",
    "      formContext.getAttribute('lastname').setRequiredLevel('none');",
    "    }",
    "    formContext.getControl('emailaddress1').setVisible(false);",
    "    formContext.ui.tabs.get('eligibility').setVisible(true);",
    "    formContext.ui.tabs.get('eligibility').sections.get('details').setVisible(false);",
    "    applyDefaults();",
    "  });",
    "",
  ].join("\n"),
  "basic-forms/contact/Contact.basicform.custom_javascript.js": [
    "var first = formContext.getAttribute('firstname');",
    "first.setValue('Grace');",
    "formContext.getControl('emailaddress1').setNotification('Check this');",
    "formContext.ui.tabs.get('eligibility').setVisible(false);",
    "",
  ].join("\n"),
};

const modernBasicFiles: Record<string, string> = {
  // Enhanced data model shape: id/name plus a `content` object carrying the
  // unprefixed registerstartupscript property.
  "basic-forms/modern/Modern.basicform.yml": [
    "id: 44444444-4444-4444-8444-444444444444",
    "name: Modern scripted",
    "content:",
    "  entityname: contact",
    "  formname: Contact",
    "  registerstartupscript: |",
    "    $pages.onPagesClientApiReady(function () {",
    "      var form = $pages.entityForm;",
    "      var attr = form.getAttribute('fullname');",
    "      attr.setValue('Modern');",
    "      $pages.entityForm.getControl('emailaddress1').setDisabled(false);",
    "      formContext.getAttribute('fullname').setRequiredLevel('recommended');",
    "      $pages.entityForm.getAttribute('fullname').setValue('Direct');",
    "      $pages.entityForm.ui.tabs.get('summary').setVisible(true);",
    "      $pages.entityForm.data.entity.save();",
    "    });",
    "",
  ].join("\n"),
  "basic-forms/modern/Modern.custom_javascript.js": [
    "$pages.onPagesClientApiReady(function () {",
    "  $pages.entityForm.getAttribute('fullname').setValue('Sidecar');",
    "});",
    "",
  ].join("\n"),
};

const multistepFiles: Record<string, string> = {
  "advanced-forms/application/Application.advancedform.yml": [
    "adx_webformid: 22222222-2222-4222-8222-222222222222",
    "adx_name: Application",
    "adx_startstep: step-1-id",
    "adx_registerstartupscript: |",
    "  $pages.onPagesClientApiReady(function () {",
    "    formContext.ui.tabs.get('step_2_Second').setVisible(false);",
    "  });",
    "",
  ].join("\n"),
  "advanced-forms/application/Application.custom_javascript.js": [
    "formContext.ui.tabs.get('step_1_First').setVisible(true);",
    "",
  ].join("\n"),
  "advanced-forms/application/advanced-form-steps/01---first/01---First.advancedformstep.yml": [
    "adx_webform: 22222222-2222-4222-8222-222222222222",
    "adx_webformstepid: step-1-id",
    "adx_name: First",
    "adx_type: 100000001",
    "adx_targetentitylogicalname: contact",
    "adx_nextstep: step-2-id",
    "adx_registerstartupscript: |",
    "  function validateFirst() {",
    "    formContext.getAttribute('firstname').setValue('Step');",
    "  }",
    "  validateFirst();",
    "",
  ].join("\n"),
  "advanced-forms/application/advanced-form-steps/01---first/01---First.advancedformstep.advancedformmetadata.yml": [
    "- adx_webformstep: step-1-id",
    "  adx_attributelogicalname: firstname",
    "  adx_type: 100000000",
    "  adx_label: First name",
    "",
  ].join("\n"),
  "advanced-forms/application/advanced-form-steps/02---second/02---Second.advancedformstep.yml": [
    "adx_webform: 22222222-2222-4222-8222-222222222222",
    "adx_webformstepid: step-2-id",
    "adx_name: Second",
    "adx_type: 100000002",
    "adx_targetentitylogicalname: contact",
    "",
  ].join("\n"),
  "advanced-forms/application/advanced-form-steps/02---second/02---Second.advancedformstep.custom_javascript.js": [
    "$pages.onPagesClientApiReady(function () {",
    "  formContext.getControl('firstname').setVisible(false);",
    "});",
    "",
  ].join("\n"),
};

const brokenFiles: Record<string, string> = {
  "basic-forms/broken/Broken.basicform.yml": [
    "adx_entityformid: 33333333-3333-4333-8333-333333333333",
    "adx_name: Broken",
    "adx_entityname: contact",
    "adx_registerstartupscript: |",
    "  formContext.getAttribute('firstname').setValue(",
    "",
  ].join("\n"),
};

function calls(plan: ScriptPlan): Array<{ method: string; args: unknown[] }> {
  const found: Array<{ method: string; args: unknown[] }> = [];
  const visit = (statements: ScriptStatement[] | undefined): void => {
    for (const statement of statements ?? []) {
      if (statement.kind === "call") found.push({ method: statement.method, args: statement.args as unknown[] });
      if (statement.kind === "block") visit(statement.body);
      if (statement.kind === "if") {
        visit(statement.consequent);
        visit(statement.alternate);
      }
    }
  };
  visit(plan.statements);
  for (const fn of plan.functions ?? []) visit(fn.body);
  return found;
}

describe("Power Pages custom JavaScript mapping", () => {
  it("parses classic basic form record scripts and sidecars into FormApi plans", () => {
    const result = convertAllToForm(classicBasicFiles);
    expect(result).toHaveLength(1);
    const form = result[0]!.form;
    expect(result[0]!.issues).toEqual([]);
    const plans = form.metadata?.scripts ?? [];
    expect(plans).toHaveLength(2);

    const recordPlan = plans.find((plan) => plan.source.scriptName === "adx_registerstartupscript")!;
    expect(recordPlan).toBeDefined();
    expect(recordPlan.language).toBe("crownforms/form-script/1");
    expect(recordPlan.source).toMatchObject({
      vendor: "powerpages",
      scriptName: "adx_registerstartupscript",
      stageId: "form",
      sectionId: "form",
      path: "basic-forms/contact/Contact.basicform.yml",
    });
    expect(recordPlan.trigger).toBe("ready");
    expect(recordPlan.unmapped).toEqual([]);
    expect(recordPlan.issues).toEqual([]);
    expect(recordPlan.functions?.map((fn) => fn.name)).toEqual(["applyDefaults"]);
    expect(recordPlan.functions?.[0]?.body.map((statement) => (statement.kind === "call" ? statement.method : statement.kind))).toEqual([
      "setFieldValue",
      "setFieldReadOnly",
    ]);

    const methodCalls = calls(recordPlan).map((entry) => `${entry.method}(${JSON.stringify(entry.args.map((arg) => (arg && typeof arg === "object" && "value" in arg ? (arg as { value: unknown }).value : arg)))})`);
    expect(methodCalls).toEqual(
      expect.arrayContaining([
        'setFieldValue(["firstname","Ada"])',
        'setFieldReadOnly(["emailaddress1",true])',
        'setFieldRequired(["lastname",true])',
        'setError(["lastname","Required"])',
        'clearError(["lastname"])',
        'setFieldRequired(["lastname",false])',
        'setFieldVisible(["emailaddress1",false])',
        'setSectionVisible(["eligibility",true])',
        'setSectionVisible(["details",false])',
      ]),
    );
    // getValue() is mapped inside the local variable initializer, and the function
    // call statement inside the ready callback targets the declared function.
    expect(JSON.stringify(recordPlan.statements)).toContain('"method":"getFieldValue","args":[{"kind":"literal","value":"firstname"}]');
    expect(JSON.stringify(recordPlan.statements)).toContain('"kind":"functionCall","name":"applyDefaults"');

    const sidecarPlan = plans.find((plan) => plan.source.scriptName?.endsWith(".basicform.custom_javascript.js"))!;
    expect(sidecarPlan).toBeDefined();
    expect(sidecarPlan.source).toMatchObject({
      vendor: "powerpages",
      path: "basic-forms/contact/Contact.basicform.custom_javascript.js",
      stageId: "form",
    });
    expect(sidecarPlan.trigger).toBe("load");
    expect(sidecarPlan.unmapped).toEqual([]);
    expect(calls(sidecarPlan).map((entry) => entry.method)).toEqual([
      "setFieldValue",
      "setError",
      "setSectionVisible",
    ]);
    expect(JSON.stringify(sidecarPlan.statements)).toContain('"name":"first"');

    // Raw JavaScript metadata is preserved alongside the mapped plans.
    const extensions = form.metadata?.extensions?.powerPages as Record<string, unknown>;
    const rawScripts = extensions.rawScripts as Array<Record<string, unknown>>;
    expect(rawScripts.map((entry) => entry.origin)).toEqual(["record", "sidecar"]);
    expect(rawScripts[0]).toMatchObject({ property: "adx_registerstartupscript", trigger: "ready" });
    expect(String(rawScripts[0]!.script)).toContain("getAttribute('firstname')");
    expect(rawScripts[1]).toMatchObject({ path: "basic-forms/contact/Contact.basicform.custom_javascript.js", trigger: "load" });
  });

  it("maps modern $pages.entityForm scripts, including opt-in provider calls", () => {
    const result = convertAllToForm(modernBasicFiles);
    expect(result).toHaveLength(1);
    const form = result[0]!.form;
    const issues = result[0]!.issues;
    expect(issues).toEqual([]);

    const plans = form.metadata?.scripts ?? [];
    expect(plans).toHaveLength(2);
    const recordPlan = plans.find((plan) => plan.source.scriptName === "adx_registerstartupscript")!;
    expect(recordPlan.trigger).toBe("ready");
    expect(recordPlan.unmapped).toEqual([]);
    expect(recordPlan.autoRun).toBe(true);
    const methods = calls(recordPlan).map((entry) => entry.method);
    expect(methods).toEqual(
      expect.arrayContaining([
        "setFieldValue",
        "setFieldReadOnly",
        "setFieldRequired",
        "setSectionVisible",
      ]),
    );
    const serialized = JSON.stringify(recordPlan.statements);
    expect(serialized).toContain('"value":"Modern"');
    expect(serialized).toContain('"value":"Direct"');
    expect(serialized).toContain('"method":"setFieldReadOnly","args":[{"kind":"literal","value":"emailaddress1"},{"kind":"literal","value":false}]');
    expect(serialized).toContain('"method":"setFieldRequired","args":[{"kind":"literal","value":"fullname"},{"kind":"literal","value":true}]');
    expect(serialized).toContain('"method":"setSectionVisible","args":[{"kind":"literal","value":"summary"},{"kind":"literal","value":true}]');
    expect(serialized).toContain('"method":"submit","args":[]');

    const sidecarPlan = plans.find((plan) => plan.source.scriptName?.endsWith("Modern.custom_javascript.js"))!;
    expect(sidecarPlan).toBeDefined();
    expect(sidecarPlan.trigger).toBe("ready");
    expect(sidecarPlan.unmapped).toEqual([]);
    expect(calls(sidecarPlan).map((entry) => entry.method)).toEqual(["setFieldValue"]);
  });

  it("extracts scripts from multistep form/step records and step sidecars", () => {
    const result = convertAllToForm(multistepFiles);
    expect(result).toHaveLength(1);
    const form = result[0]!.form;
    expect(result[0]!.issues).toEqual([]);
    const plans = form.metadata?.scripts ?? [];
    expect(plans).toHaveLength(4);

    const formRecord = plans.find((plan) => plan.source.scriptName === "adx_registerstartupscript" && plan.source.path?.endsWith(".advancedform.yml"))!;
    expect(formRecord.trigger).toBe("ready");
    expect(formRecord.source.stageId).toBeUndefined();
    expect(calls(formRecord).map((entry) => entry.method)).toEqual(["setSectionVisible"]);
    expect(JSON.stringify(formRecord.statements)).toContain('"value":"step_2_Second"');

    const formSidecar = plans.find((plan) => plan.source.scriptName?.endsWith("Application.custom_javascript.js"))!;
    expect(formSidecar.trigger).toBe("load");
    expect(formSidecar.source.stageId).toBeUndefined();
    expect(calls(formSidecar).map((entry) => entry.method)).toEqual(["setSectionVisible"]);

    const stepRecord = plans.find((plan) => plan.source.scriptName === "adx_registerstartupscript" && plan.source.path?.includes("01---First"))!;
    expect(stepRecord.source.stageId).toBe("stage-First");
    expect(stepRecord.trigger).toBe("load");
    expect(stepRecord.functions?.map((fn) => fn.name)).toEqual(["validateFirst"]);
    expect(stepRecord.statements.some((statement) => statement.kind === "functionCall" && statement.name === "validateFirst")).toBe(true);
    expect(calls(stepRecord).map((entry) => entry.method)).toEqual(["setFieldValue"]);

    const stepSidecar = plans.find((plan) => plan.source.scriptName?.endsWith("02---Second.advancedformstep.custom_javascript.js"))!;
    expect(stepSidecar.source.stageId).toBe("stage-Second");
    expect(stepSidecar.trigger).toBe("ready");
    expect(calls(stepSidecar).map((entry) => entry.method)).toEqual(["setFieldVisible"]);
    expect(JSON.stringify(stepSidecar.statements)).toContain('"value":"firstname"');

    const extensions = form.metadata?.extensions?.powerPages as Record<string, unknown>;
    const rawScripts = extensions.rawScripts as Array<Record<string, unknown>>;
    expect(rawScripts).toHaveLength(4);
    expect(rawScripts.map((entry) => entry.scriptName).sort()).toEqual([
      "advanced-forms/application/Application.custom_javascript.js",
      "advanced-forms/application/advanced-form-steps/02---second/02---Second.advancedformstep.custom_javascript.js",
      "adx_registerstartupscript",
      "adx_registerstartupscript",
    ]);
  });

  it("reports parse failures without breaking conversion", () => {
    const result = convertAllToForm(brokenFiles);
    expect(result).toHaveLength(1);
    const form = result[0]!.form;
    const issues = result[0]!.issues;
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: "warning", code: "powerpages-script-parse-error", path: "basic-forms/broken/Broken.basicform.yml" });
    expect(issues[0]!.message).toContain("adx_registerstartupscript");
    const plans = form.metadata?.scripts ?? [];
    expect(plans).toHaveLength(1);
    expect(plans[0]!.issues).toHaveLength(1);
    expect(plans[0]!.issues[0]!.code).toBe("parse-error");
    expect(plans[0]!.statements).toEqual([]);
    expect(plans[0]!.unmapped).toEqual([]);
    expect(form.name).toBe("Broken");
    expect(form.sections[0]!.title).toBe("Broken");
  });

  it("executes a mapped plan against FormApi", () => {
    const result = convertAllToForm(classicBasicFiles);
    const form = result[0]!.form;
    const plans = form.metadata?.scripts ?? [];
    const recordPlan = plans.find((plan) => plan.source.scriptName === "adx_registerstartupscript")!;
    const sidecarPlan = plans.find((plan) => plan.source.scriptName?.endsWith(".basicform.custom_javascript.js"))!;

    const fixture: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "script-runtime",
      name: "Script runtime",
      sections: [
        {
          id: "form",
          title: "Form",
          fields: [
            { key: "firstname", type: "text", label: "First name" },
            { key: "lastname", type: "text", label: "Last name" },
            { key: "emailaddress1", type: "text", label: "Email address" },
          ],
        },
        { id: "eligibility", title: "Eligibility", fields: [] },
        { id: "details", title: "Details", fields: [] },
      ],
    };
    const engine = new FormEngine(fixture);
    const api = new FormApi(engine);
    try {
      engine.setValue("firstname", "Ada");
      const firstRun = executeScriptPlan(recordPlan, api);
      expect(firstRun.errors).toEqual([]);
      expect(api.isFieldRequired("lastname")).toBe(true);
      expect(api.getFieldErrors("lastname")).toEqual({ script: "Required" });
      expect(api.isFieldVisible("emailaddress1")).toBe(false);
      expect(api.isFieldReadOnly("emailaddress1")).toBe(true);
      expect(api.isSectionVisible("eligibility")).toBe(true);
      expect(api.isSectionVisible("details")).toBe(false);
      expect(api.getFieldValue("firstname")).toBe("Ada");

      // Re-running the ready callback for a different value follows the else branch.
      engine.setValue("firstname", "Bob");
      const secondRun = executeScriptPlan(recordPlan, api);
      expect(secondRun.errors).toEqual([]);
      expect(api.isFieldRequired("lastname")).toBe(false);
      expect(api.getFieldErrors("lastname")).toEqual({});

      const sidecarRun = executeScriptPlan(sidecarPlan, api);
      expect(sidecarRun.errors).toEqual([]);
      expect(api.getFieldValue("firstname")).toBe("Grace");
      expect(api.getFieldErrors("emailaddress1")).toEqual({ script: "Check this" });
      expect(api.isSectionVisible("eligibility")).toBe(false);
    } finally {
      api.dispose();
    }
  });
});
