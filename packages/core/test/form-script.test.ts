import { describe, expect, it } from "vitest";
import { FormApi } from "../src/form/runtime/api";
import { FormEngine } from "../src/form/runtime/engine";
import type { FormDefinition } from "../src/form/model/types";
import {
  astSource,
  executeScriptPlan,
  expressionFromNode,
  mapScriptToPlan,
  memberPropertyName,
  parseScript,
  staticMemberPath,
  type AstNode,
  type ScriptExpression,
  type ScriptMapperContext,
} from "../src/form/script";

const form: FormDefinition = {
  format: "crownforms/form",
  version: "1.0",
  id: "script-test",
  name: "script-test",
  sections: [
    {
      id: "s",
      title: "Script",
      fields: [
        { key: "a", type: "text", label: "A" },
        { key: "b", type: "text", label: "B" },
        { key: "qty", type: "number", label: "Qty" },
      ],
    },
  ],
};

function fieldFromAttributeCall(node: AstNode, context: ScriptMapperContext): string | undefined {
  // Matches formContext.getAttribute("name")
  const callee = node.callee as AstNode | undefined;
  const path = callee ? staticMemberPath(callee) : null;
  if (path?.join(".") !== "formContext.getAttribute") return undefined;
  const arg = Array.isArray(node.arguments) ? (node.arguments[0] as AstNode | undefined) : undefined;
  if (arg?.type === "Literal" && typeof arg.value === "string") return arg.value;
  return undefined;
}

function mapFormContextCall(node: AstNode, context: ScriptMapperContext): ScriptExpression | undefined {
  const callee = node.callee as AstNode | undefined;
  if (!callee || callee.type !== "MemberExpression") return undefined;
  const method = memberPropertyName(callee);
  const receiver = callee.object as AstNode | undefined;
  if (!receiver || receiver.type !== "CallExpression") return undefined;
  const fieldKey = fieldFromAttributeCall(receiver, context);
  if (!fieldKey) return undefined;
  if (method === "getValue") return { kind: "call", method: "getFieldValue", args: [{ kind: "literal", value: fieldKey }] };
  if (method === "setValue") {
    const arg = Array.isArray(node.arguments) ? (node.arguments[0] as AstNode | undefined) : undefined;
    return {
      kind: "call",
      method: "setFieldValue",
      args: [{ kind: "literal", value: fieldKey }, expressionFromNode(arg, context)],
    };
  }
  return undefined;
}

describe("form script AST bridge", () => {
  it("parses JavaScript and snippets with Acorn, reporting syntax errors", () => {
    const full = parseScript('function go() { return "ok"; }');
    expect(full.issues).toEqual([]);
    expect(full.program?.body.length).toBe(1);
    const snippet = parseScript('return "value";', { wrap: "function" });
    expect(snippet.issues).toEqual([]);
    expect(snippet.program?.body.length).toBe(1);
    const expression = parseScript('"a" + "b"', { wrap: "expression" });
    expect(expression.issues).toEqual([]);
    const broken = parseScript("function ( {");
    expect(broken.program).toBeUndefined();
    expect(broken.issues[0]).toMatchObject({ code: "parse-error", line: 1 });
  });

  it("exposes AST helpers and maps chained receiver calls", () => {
    const source = 'formContext.getAttribute("a").getValue() + formContext.getAttribute("b").setValue("x")';
    const parsed = parseScript(source, { wrap: "expression" });
    const program = parsed.program!;
    const statement = program.body[0] as unknown as AstNode;
    expect(statement.type).toBe("ExpressionStatement");
    const expression = statement.expression as AstNode;
    const call = expression.type === "BinaryExpression" ? (expression.left as AstNode) : expression;
    const callee = call.callee as AstNode;
    expect(memberPropertyName(callee)).toBe("getValue");
    expect(astSource(source, call)).toBe('formContext.getAttribute("a").getValue()');
    const context: ScriptMapperContext = {
      source,
      locals: new Set(),
      knownFunctions: new Set(),
      mapCallExpression: mapFormContextCall,
    };
    const mapped = expressionFromNode(call, context);
    expect(mapped).toEqual({ kind: "call", method: "getFieldValue", args: [{ kind: "literal", value: "a" }] });
  });

  it("maps locals, conditions and local functions to a plan and executes it against FormApi", () => {
    const source = `
      var current = formContext.getAttribute("a").getValue();
      function apply(value) {
        formContext.getAttribute("b").setValue(value);
      }
      if (current == "go") {
        apply("done");
      } else {
        apply("stayed");
      }
      console.log("ignored vendor logging");
    `;
    const { plan } = mapScriptToPlan(source, {
      vendor: "test-vendor",
      scriptName: "handler",
      trigger: "change",
      mapCallExpression: mapFormContextCall,
    });
    expect(plan.language).toBe("crownforms/form-script/1");
    expect(plan.source.vendor).toBe("test-vendor");
    expect(plan.source.scriptName).toBe("handler");
    expect(plan.issues).toEqual([]);
    expect(plan.statements.some((statement) => statement.kind === "if")).toBe(true);
    expect(plan.functions?.map((fn) => fn.name)).toEqual(["apply"]);
    expect(plan.unmapped.some((snippet) => snippet.includes("console.log"))).toBe(true);

    const api = new FormApi(new FormEngine(form));
    api.setFieldValue("a", "go");
    const result = executeScriptPlan(plan, api);
    expect(result.errors).toEqual([]);
    expect(api.getFieldValue("b")).toBe("done");

    // The else branch is covered too when the field value changes.
    api.setFieldValue("b", "");
    api.setFieldValue("a", "stop");
    executeScriptPlan(plan, api);
    expect(api.getFieldValue("b")).toBe("stayed");
  });

  it("executes direct plan calls, variables and unmapped statements safely", () => {
    const source = `
      api.setVariable("threshold", 10);
      api.setFieldValue("qty", 4);
      api.showField("b");
      if (api.getFieldValue("qty") > 2) api.setFieldHint("b", "Over two");
    `;
    const { plan } = mapScriptToPlan(source, {
      vendor: "test-vendor",
      mapCallExpression: (node: AstNode, context: ScriptMapperContext): ScriptExpression | undefined => {
        const callee = node.callee as AstNode;
        const path = staticMemberPath(callee);
        if (!path || path[0] !== "api") return undefined;
        const method = path.slice(1).join(".");
        const rawArgs = Array.isArray(node.arguments) ? (node.arguments as AstNode[]) : [];
        return {
          kind: "call",
          method,
          args: rawArgs.map((arg) => expressionFromNode(arg, context)),
        };
      },
      mapMember: (path): ScriptExpression | undefined => {
        if (path[0] !== "api") return undefined;
        return { kind: "call", method: path.slice(1).join("."), args: [] };
      },
    });
    expect(plan.unmapped).toEqual([]);
    const api = new FormApi(new FormEngine(form));
    const result = executeScriptPlan(plan, api);
    expect(result.errors).toEqual([]);
    expect(api.getVariable("threshold")).toBe(10);
    expect(api.getFieldValue("qty")).toBe(4);
    expect(api.getFieldState("b")?.hint).toBe("Over two");

    // Unknown methods are reported by the executor and never thrown.
    const unknown = executeScriptPlan(
      { language: "crownforms/form-script/1", source: { vendor: "test" }, statements: [{ kind: "call", method: "doesNotExist", args: [] }], unmapped: [], issues: [] },
      api,
    );
    expect(unknown.errors).toContain('Unknown FormApi method "doesNotExist"');
  });
});
