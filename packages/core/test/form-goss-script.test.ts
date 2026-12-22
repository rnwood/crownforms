import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FormEngine,
  createFormApi,
  convertToForm,
  executeScriptPlan,
  translateGossHandler,
  walkFormFields,
  type FormDefinition,
  type FormField,
} from "../src";
import type { ScriptExpression, ScriptPlan, ScriptStatement } from "../src/form/script";

const CORPUS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../corpus");

function prop(name: string, value: unknown) {
  return { NAME: name, TYPE: typeof value === "boolean" ? "BOOLEAN" : typeof value === "number" ? "INTEGER" : "STRING", VALUE: value };
}

function gossField(id: string, name: string, typeName: string, properties: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const mapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) mapped[key] = prop(key, value);
  return { ID: id, NAME: name, TYPENAME: typeName, PROPERTIES: mapped, ...extra };
}

function gossXml(fields: unknown[], pageProperties: Record<string, unknown> = {}, formProperties: Record<string, unknown> = {}): string {
  const mappedPageProperties: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(pageProperties)) mappedPageProperties[key] = prop(key, value);
  const mappedFormProperties: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(formProperties)) mappedFormProperties[key] = prop(key, value);
  const document = {
    FORM: {
      ID: "f",
      NAME: "F",
      TITLE: "GOSS script fixtures",
      PROPERTIES: mappedFormProperties,
      PAGES: [
        {
          ID: "p1",
          NAME: "Page 1",
          PROPERTIES: mappedPageProperties,
          FIELDS: fields,
        },
      ],
    },
  };
  return `<icm version="1.0"><form id="f" name="F"><description></description><data><![CDATA[${JSON.stringify(document)}]]></data></form></icm>`;
}

function allFields(form: FormDefinition): FormField[] {
  const fields: FormField[] = [];
  for (const section of form.sections) walkFormFields(section.fields, (field) => fields.push(field));
  return fields;
}

function field(form: FormDefinition, key: string): FormField {
  const found = allFields(form).find((candidate) => candidate.key === key);
  if (!found) throw new Error(`Missing converted field ${key}`);
  return found;
}

function flattenStatements(statements: ScriptStatement[]): ScriptStatement[] {
  const output: ScriptStatement[] = [];
  for (const statement of statements) {
    output.push(statement);
    if (statement.kind === "if") {
      output.push(...flattenStatements(statement.consequent));
      if (statement.alternate) output.push(...flattenStatements(statement.alternate));
    } else if (statement.kind === "block") {
      output.push(...flattenStatements(statement.body));
    }
  }
  return output;
}

function callMethods(plan: ScriptPlan): string[] {
  return flattenStatements(plan.statements)
    .filter((statement): statement is Extract<ScriptStatement, { kind: "call" }> => statement.kind === "call")
    .map((statement) => statement.method);
}

function collectExpressions(expression: ScriptExpression): ScriptExpression[] {
  const output: ScriptExpression[] = [expression];
  switch (expression.kind) {
    case "unary":
      output.push(...collectExpressions(expression.argument));
      break;
    case "binary":
      output.push(...collectExpressions(expression.left), ...collectExpressions(expression.right));
      break;
    case "conditional":
      output.push(...collectExpressions(expression.test), ...collectExpressions(expression.consequent), ...collectExpressions(expression.alternate));
      break;
    case "call":
      for (const arg of expression.args) output.push(...collectExpressions(arg));
      break;
    case "functionCall":
      for (const arg of expression.args) output.push(...collectExpressions(arg));
      break;
    case "array":
      for (const item of expression.items) output.push(...collectExpressions(item));
      break;
    case "object":
      for (const value of Object.values(expression.properties)) output.push(...collectExpressions(value));
      break;
    default:
      break;
  }
  return output;
}

describe("GOSS AST script translation and plans", () => {
  it("translates handlers through the AST and maps page/field handlers into executable FormApi plans", () => {
    const pageHandler = `function (helper, fieldName, value, valid, event) {
      if (helper.queryFieldValue("QUESTIONS", "TRIGGER") === "yes") {
        helper.showField("TARGET");
        helper.showFieldRequired("TARGET");
        helper.disableField("TARGET");
      } else {
        helper.hideField("TARGET");
        helper.hideFieldRequired("TARGET");
        helper.enableField("TARGET");
      }
      helper.updateFieldValue("TOTAL", helper.queryFieldValue("AMOUNT"));
    }`;
    const fieldHandler = `function (helper, fieldName, value, valid, event) {
      helper.hideField("TARGET");
      if (value === "yes") {
        helper.showField("TARGET");
      }
    }`;
    const { form, issues } = convertToForm(
      gossXml(
        [
          gossField("f1", "TRIGGER", "SELECT", {
            LABEL: "Trigger",
            OPTIONS: JSON.stringify({ fixed: [["yes", "Yes"], ["no", "No"]] }),
            HANDLERS: fieldHandler,
          }),
          gossField("f2", "TARGET", "TEXT", { LABEL: "Target", ERRMSG: "Target is required" }),
          gossField("f3", "TOTAL", "TEXT", { LABEL: "Total" }),
          gossField("f4", "AMOUNT", "TEXT", { LABEL: "Amount" }),
        ],
        { PAGEINITHANDLER: pageHandler },
      ),
    );

    expect(issues.some((issue) => issue.code.startsWith("goss-handler"))).toBe(false);
    const target = field(form, "TARGET");
    expect(target.requiredWhen).toBe("TRIGGER == 'yes'");
    expect(target.readOnlyWhen).toBe("TRIGGER == 'yes'");
    expect(target.visibleWhen).toContain("TRIGGER == 'yes'");
    expect(field(form, "TOTAL").formula).toBe("text(AMOUNT)");

    // Plans are collected on the form and attached locally to the page/field.
    const scripts = form.metadata?.scripts ?? [];
    expect(scripts.length).toBe(2);
    const pagePlan = scripts.find((plan) => plan.source.scriptName === "PAGEINITHANDLER");
    const fieldPlan = scripts.find((plan) => plan.source.scriptName === "HANDLERS");
    expect(pagePlan?.trigger).toBe("load");
    expect(pagePlan?.source.sectionId).toBe("p1");
    expect(fieldPlan?.trigger).toBe("change");
    expect(fieldPlan?.source.fieldKey).toBe("TRIGGER");
    expect(fieldPlan?.source.sectionId).toBe("p1");
    expect(pagePlan?.issues).toEqual([]);
    expect(fieldPlan?.issues).toEqual([]);
    expect((form.sections[0]?.extensions?.goss as { scripts?: ScriptPlan[] } | undefined)?.scripts).toEqual([pagePlan]);
    expect((field(form, "TRIGGER").extensions?.goss as { scripts?: ScriptPlan[] } | undefined)?.scripts).toEqual([fieldPlan]);

    // Page plan maps helper calls and conditions onto common FormApi names.
    const pageMethods = callMethods(pagePlan!);
    expect(pageMethods).toEqual(
      expect.arrayContaining(["showField", "showFieldRequired", "disableField", "hideField", "hideFieldRequired", "enableField", "setFieldValue"]),
    );
    expect(pageMethods).not.toContain("queryFieldValue");
    expect(pageMethods).not.toContain("updateFieldValue");
    const pageExpressions = flattenStatements(pagePlan!.statements).flatMap((statement) =>
      statement.kind === "if" ? collectExpressions(statement.test) : [],
    );
    expect(pageExpressions.some((expression) => expression.kind === "call" && expression.method === "getFieldValue")).toBe(true);
    const updateCall = flattenStatements(pagePlan!.statements).find(
      (statement): statement is Extract<ScriptStatement, { kind: "call" }> => statement.kind === "call" && statement.method === "setFieldValue",
    );
    expect(updateCall?.args[0]).toEqual({ kind: "literal", value: "TOTAL" });
    expect(updateCall?.args[1]).toMatchObject({ kind: "call", method: "getFieldValue", args: [{ kind: "literal", value: "AMOUNT" }] });

    // Field plan maps `value` to the current field and literal field names.
    const fieldIf = flattenStatements(fieldPlan!.statements).find(
      (statement): statement is Extract<ScriptStatement, { kind: "if" }> => statement.kind === "if",
    );
    expect(fieldIf?.test).toEqual({ kind: "binary", operator: "===", left: { kind: "field", key: "TRIGGER" }, right: { kind: "literal", value: "yes" } });

    // The field plan can be executed against a FormApi.
    const engine = new FormEngine(structuredClone(form));
    const api = createFormApi(engine);
    engine.setValue("TRIGGER", "yes");
    const shown = executeScriptPlan(fieldPlan!, api);
    expect(shown.errors).toEqual([]);
    expect(api.isFieldVisible("TARGET")).toBe(true);
    engine.setValue("TRIGGER", "no");
    const hidden = executeScriptPlan(fieldPlan!, api);
    expect(hidden.errors).toEqual([]);
    expect(api.isFieldVisible("TARGET")).toBe(false);

    // The page plan also runs against the same FormApi.
    engine.setValue("TRIGGER", "yes");
    engine.setValue("AMOUNT", "42");
    const pageResult = executeScriptPlan(pagePlan!, api);
    expect(pageResult.errors).toEqual([]);
    expect(api.isFieldVisible("TARGET")).toBe(true);
    expect(api.isFieldRequired("TARGET")).toBe(true);
    expect(api.isFieldReadOnly("TARGET")).toBe(true);
    expect(api.getFieldValue("TOTAL")).toBe("42");
  });

  it("maps every documented GOSS helper family to FormApi method names", () => {
    const source = `function (helper, fieldName, value, valid, event) {
      helper.showField("TARGET");
      helper.hideField("TARGET");
      helper.showFieldRequired("TARGET");
      helper.hideFieldRequired("TARGET");
      helper.disableField("TARGET");
      helper.enableField("TARGET");
      helper.updateFieldHint("TARGET", "Hint");
      var a = helper.queryFieldValue("PAGE", "TARGET");
      var b = helper.getFieldValue("TARGET");
      var c = helper.getFieldValues("TARGET");
      helper.updateFieldValue("TOTAL", a);
      helper.setFieldValue("TOTAL", b);
      helper.getPageValues("PAGE");
      helper.setPageValues("PAGE", { TOTAL: c });
      helper.getVariable("v");
      helper.setVariable("v", 1);
      helper.deleteVariable("v");
      helper.validatePage("PAGE");
      helper.validateField("TARGET");
      helper.errorDisplay("TARGET", "Bad");
      helper.errorClear("TARGET");
      helper.errorClearAll();
    }`;
    const result = translateGossHandler(source, { resolveField: (raw) => `resolved_${raw}` });
    // Symbolic rule translation intentionally rejects helpers outside its subset,
    // but the plan still maps them for the common FormApi.
    expect(result.issues.map((issue) => issue.code)).toContain("goss-handler-unsupported");
    expect(result.plan.trigger).toBe("load");
    expect(result.plan.issues).toEqual([]);
    expect(result.plan.unmapped).toEqual([]);
    expect(callMethods(result.plan)).toEqual([
      "showField",
      "hideField",
      "showFieldRequired",
      "hideFieldRequired",
      "disableField",
      "enableField",
      "setFieldHint",
      "setFieldValue",
      "setFieldValue",
      "getValues",
      "setValues",
      "getVariable",
      "setVariable",
      "deleteVariable",
      "validate",
      "validateField",
      "setError",
      "clearError",
      "clearErrors",
    ]);
    const calls = flattenStatements(result.plan.statements).filter(
      (statement): statement is Extract<ScriptStatement, { kind: "call" }> => statement.kind === "call",
    );
    expect(calls[0]?.args).toEqual([{ kind: "literal", value: "resolved_TARGET" }]);
    expect(calls.find((call) => call.method === "setFieldHint")?.args[0]).toEqual({ kind: "literal", value: "resolved_TARGET" });
    expect(calls.find((call) => call.method === "validate")?.args).toEqual([]);
    expect(calls.find((call) => call.method === "clearErrors")?.args).toEqual([]);
    // queryFieldValue/getFieldValue become getFieldValue expressions with resolved keys.
    const allExpressions = flattenStatements(result.plan.statements).flatMap((statement) => {
      if (statement.kind === "setLocal") return collectExpressions(statement.value);
      if (statement.kind === "call") return statement.args.flatMap(collectExpressions);
      return [];
    });
    const getFieldValueCalls = allExpressions.filter(
      (expression): expression is Extract<ScriptExpression, { kind: "call" }> => expression.kind === "call" && expression.method === "getFieldValue",
    );
    expect(getFieldValueCalls.length).toBe(2);
    for (const call of getFieldValueCalls) {
      expect(call.args).toEqual([{ kind: "literal", value: "resolved_TARGET" }]);
    }
  });

  it("parses field/page/form/button script properties into collected ScriptPlan metadata", () => {
    const valfunc = `function (helper, fieldName, value, valid, event) {
      if (value === "") { helper.errorDisplay("TARGET", "Required"); }
      return true;
    }`;
    const deffunc = `function (helper) { return helper.getFieldValue("TRIGGER"); }`;
    const buttonScript = `function (helper) { helper.hideField("TARGET"); }`;
    const formInit = `function (helper) { helper.setVariable("loaded", true); }`;
    const { form, issues } = convertToForm(
      gossXml(
        [
          gossField("f1", "TRIGGER", "TEXT", { LABEL: "Trigger" }),
          gossField("f2", "TARGET", "TEXT", { LABEL: "Target", VALFUNC: valfunc, DEFFUNC: deffunc }),
          gossField("f3", "GO", "SCRIPTBUTTON", { LABEL: "Run", SCRIPT: buttonScript }),
        ],
        {},
        { FORMINITHANDLER: formInit },
      ),
    );

    const scripts = form.metadata?.scripts ?? [];
    const byName = (name: string) => scripts.find((plan) => plan.source.scriptName === name);
    expect(byName("VALFUNC")?.trigger).toBe("validate");
    expect(byName("VALFUNC")?.source.fieldKey).toBe("TARGET");
    expect(byName("DEFFUNC")?.trigger).toBe("load");
    expect(byName("SCRIPT")?.trigger).toBe("click");
    expect(byName("FORMINITHANDLER")?.trigger).toBe("load");
    expect(byName("FORMINITHANDLER")?.source.path).toBe("FORM.FORMINITHANDLER");
    expect(byName("VALFUNC")?.issues).toEqual([]);
    expect(byName("DEFFUNC")?.issues).toEqual([]);
    expect(byName("SCRIPT")?.issues).toEqual([]);
    expect(byName("FORMINITHANDLER")?.issues).toEqual([]);
    expect(callMethods(byName("VALFUNC")!)).toEqual(["setError"]);
    expect(callMethods(byName("SCRIPT")!)).toEqual(["hideField"]);
    expect(callMethods(byName("FORMINITHANDLER")!)).toEqual(["setVariable"]);
    expect(byName("VALFUNC")?.source.sectionId).toBe("p1");
    // Existing raw metadata and warning behaviour is preserved.
    expect(field(form, "TARGET").extensions?.goss).toMatchObject({ valfunc, deffunc });
    expect((form.metadata?.extensions?.goss as { formInitHandler?: string } | undefined)?.formInitHandler).toBe(formInit);
    const codes = issues.map((issue) => issue.code).sort();
    expect(codes).toEqual(["goss-form-init-script", "goss-script-button", "goss-script-unsupported", "goss-validation-script"]);
    expect((field(form, "TARGET").extensions?.goss as { scripts?: ScriptPlan[] } | undefined)?.scripts?.map((plan) => plan.source.scriptName)).toEqual([
      "VALFUNC",
      "DEFFUNC",
    ]);
  });

  it("reports parse errors clearly for handlers and other script properties", () => {
    const malformed = `function (helper) { if (`;
    const handler = translateGossHandler(malformed, { label: "bad.HANDLERS" });
    expect(handler.issues).toHaveLength(1);
    expect(handler.issues[0]).toMatchObject({ severity: "warning", code: "goss-handler-unsupported", path: "bad.HANDLERS" });
    expect(handler.visibility).toEqual([]);
    expect(handler.plan.statements).toEqual([]);
    expect(handler.plan.unmapped).toEqual([malformed]);
    expect(handler.plan.issues.length).toBeGreaterThan(0);
    expect(handler.plan.issues[0]).toMatchObject({ code: "parse-error" });
    expect(handler.plan.issues[0]?.message.length).toBeGreaterThan(0);

    const { form, issues } = convertToForm(
      gossXml([gossField("f1", "TARGET", "TEXT", { LABEL: "Target", VALFUNC: malformed })]),
    );
    expect(issues.some((issue) => issue.code === "goss-script-parse-error" && issue.path === "Page 1.TARGET.VALFUNC")).toBe(true);
    expect(issues.some((issue) => issue.code === "goss-validation-script")).toBe(true);
    const plan = form.metadata?.scripts?.find((candidate) => candidate.source.scriptName === "VALFUNC");
    expect(plan?.issues[0]?.code).toBe("parse-error");
    expect(plan?.statements).toEqual([]);
  });

  it("records unmapped statements without dropping mapped helper calls", () => {
    const source = `function (helper, fieldName, value, valid, event) {
      console.log("debug", value);
      helper.showField("TARGET");
      unknownHelper.doThing();
    }`;
    const result = translateGossHandler(source, { fieldKey: "TRIGGER", resolveField: (raw) => raw.toLowerCase() });
    expect(result.issues.map((issue) => issue.code)).toContain("goss-handler-unsupported");
    expect(result.plan.unmapped).toEqual(expect.arrayContaining(['console.log("debug", value);', "unknownHelper.doThing();"]));
    const statements = flattenStatements(result.plan.statements);
    expect(statements.some((statement) => statement.kind === "unmapped")).toBe(true);
    const showCall = statements.find(
      (statement): statement is Extract<ScriptStatement, { kind: "call" }> => statement.kind === "call" && statement.method === "showField",
    );
    expect(showCall?.args).toEqual([{ kind: "literal", value: "target" }]);
  });

  it("maps real corpus handlers into plans without adding new warnings", () => {
    const rwrSource = fs.readFileSync(path.join(CORPUS_DIR, "vendor/goss/forms/form_RWRBINORDERV2.xml"), "utf8");
    const rwr = convertToForm(rwrSource);
    expect(rwr.issues.map((issue) => issue.code).sort()).toEqual(["goss-form-init-script", "goss-handler-target-missing", "goss-script-button"]);
    const rwrScripts = rwr.form.metadata?.scripts ?? [];
    expect(rwrScripts.length).toBeGreaterThan(0);
    expect(rwrScripts.every((plan) => plan.issues.length === 0)).toBe(true);
    expect(rwrScripts.some((plan) => plan.source.scriptName === "FORMINITHANDLER" && plan.trigger === "load")).toBe(true);
    expect(rwrScripts.some((plan) => plan.source.scriptName === "PAGEINITHANDLER" && plan.trigger === "load")).toBe(true);
    expect(rwrScripts.some((plan) => plan.source.scriptName === "SCRIPT" && plan.trigger === "click")).toBe(true);

    const emailPlan = rwrScripts.find(
      (plan) => plan.source.scriptName === "HANDLERS" && plan.source.path === "CONFIRMATION.FIELD143.HANDLERS",
    );
    expect(emailPlan).toBeDefined();
    expect(emailPlan?.trigger).toBe("change");
    expect(emailPlan?.source.fieldKey).toBe("FIELD143");
    expect(callMethods(emailPlan!)).toEqual(["setFieldValue", "setFieldValue"]);
    const emailExpressions = flattenStatements(emailPlan!.statements).flatMap((statement) => {
      if (statement.kind === "setLocal") return collectExpressions(statement.value);
      if (statement.kind === "call") return statement.args.flatMap(collectExpressions);
      if (statement.kind === "if") return collectExpressions(statement.test);
      return [];
    });
    expect(
      emailExpressions.some(
        (expression): expression is Extract<ScriptExpression, { kind: "call" }> =>
          expression.kind === "call" && expression.method === "getFieldValue" && expression.args[0]?.kind === "literal" && expression.args[0].value === "EMAIL",
      ),
    ).toBe(true);
    const updateCalls = flattenStatements(emailPlan!.statements).filter(
      (statement): statement is Extract<ScriptStatement, { kind: "call" }> => statement.kind === "call" && statement.method === "setFieldValue",
    );
    expect(updateCalls[0]?.args).toEqual([{ kind: "literal", value: "EMAILCCTO" }, { kind: "literal", value: "" }]);
    const emailIf = flattenStatements(emailPlan!.statements).find(
      (statement): statement is Extract<ScriptStatement, { kind: "if" }> => statement.kind === "if",
    );
    expect(emailIf?.test).toMatchObject({ kind: "binary", operator: "==", left: { kind: "field", key: "FIELD143" }, right: { kind: "literal", value: "Yes" } });

    const cchsSource = fs.readFileSync(path.join(CORPUS_DIR, "vendor/goss/forms/form_CCHSONLINEASSESMENTV2.xml"), "utf8");
    const cchs = convertToForm(cchsSource);
    expect(cchs.issues.map((issue) => issue.code).sort()).toEqual(["goss-form-init-script", "goss-script-button"]);
    const cchsScripts = cchs.form.metadata?.scripts ?? [];
    expect(cchsScripts.every((plan) => plan.issues.length === 0)).toBe(true);
    const summaryPlan = cchsScripts.find(
      (plan) => plan.source.scriptName === "PAGEINITHANDLER" && plan.source.path === "SUMMARY.PAGEINITHANDLER",
    );
    expect(summaryPlan?.trigger).toBe("load");
    expect(summaryPlan?.source.sectionId).toBeDefined();
    expect(callMethods(summaryPlan!)).toEqual(expect.arrayContaining(["hideField", "showField"]));
    expect(flattenStatements(summaryPlan!.statements).some((statement) => statement.kind === "if")).toBe(true);
  });
});
