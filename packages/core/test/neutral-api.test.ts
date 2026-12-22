import { describe, expect, it, vi } from "vitest";
import { NeutralFormApi, createNeutralFormApi, type NeutralFormApiHost, type NeutralFormPhase } from "../src/neutral/api";
import { NeutralFormEngine } from "../src/neutral/engine";
import type { NeutralForm } from "../src/neutral/types";

function buildForm(): NeutralForm {
  return {
    format: "crownforms/neutral",
    version: "1.0",
    id: "api-form",
    name: "api-form",
    title: "API test form",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [
          { key: "fullName", type: "text", label: "Full name", required: true, defaultValue: "Ada" },
          { key: "age", type: "number", label: "Age", validation: { min: 18 } },
          { key: "newsletter", type: "checkbox", label: "Newsletter" },
          { key: "greeting", type: "calculated", label: "Greeting", formula: 'add("Hello ", fullName)' },
          { key: "active", type: "checkbox", label: "Active", defaultValue: true, visibleWhen: "newsletter == true" },
        ],
      },
      {
        id: "items-section",
        title: "Items",
        fields: [
          {
            key: "items",
            type: "repeater",
            label: "Items",
            minItems: 1,
            maxItems: 3,
            children: [
              { key: "itemName", type: "text", label: "Item name", required: true },
              { key: "itemQty", type: "number", label: "Quantity" },
              { key: "itemTotal", type: "calculated", label: "Total", formula: "itemQty * 2" },
            ],
          },
        ],
      },
      {
        id: "hidden-section",
        title: "More",
        visibleWhen: "newsletter == true",
        fields: [{ key: "extra", type: "text", label: "Extra" }],
      },
    ],
    flow: {
      start: "stage-details",
      stages: [
        { id: "stage-details", title: "Details", type: "form", sectionId: "details", next: "stage-items" },
        { id: "stage-items", title: "Items", type: "form", sectionId: "items-section", next: "stage-more" },
        { id: "stage-more", title: "More", type: "form", sectionId: "hidden-section" },
      ],
    },
  };
}

describe("NeutralFormApi", () => {
  it("reads and writes values, resolves formulas and resets to defaults", () => {
    const api = createNeutralFormApi(new NeutralFormEngine(buildForm(), { initialValues: { age: "21" } }));
    expect(api).toBeInstanceOf(NeutralFormApi);
    expect(api.getFieldValue("fullName")).toBe("Ada");
    expect(api.getValue("age")).toBe("21");
    expect(api.getFieldValue("greeting")).toBe("Hello Ada");
    expect(api.getFieldValue("missing")).toBeUndefined();
    expect(api.setFieldValue("missing", "x")).toBe(false);

    expect(api.setFieldValue("fullName", "Grace")).toBe(true);
    expect(api.getFieldValue("greeting")).toBe("Hello Grace");
    expect(api.getValues()).toMatchObject({ fullName: "Grace", age: "21", greeting: "Hello Grace" });
    expect(api.getPageValues()).toEqual(api.getValues());

    api.setValues({ fullName: "Linus", age: "30" });
    expect(api.getRawValues()).toMatchObject({ fullName: "Linus", age: "30" });
    expect(api.getSectionValues("details")).toMatchObject({ fullName: "Linus", greeting: "Hello Linus" });
    expect(api.getSectionValues("nope")).toEqual({});

    expect(api.clearFieldValue("fullName")).toBe(true);
    expect(api.getFieldValue("fullName")).toBe("Ada");
    expect(api.clearFieldValue("age")).toBe(true);
    expect(api.getFieldValue("age")).toBeUndefined();

    api.resetValues();
    expect(api.getFieldValue("fullName")).toBe("Ada");
    expect(api.getFieldValue("age")).toBe("21");
    api.resetValues({ fullName: "Initial" });
    expect(api.getFieldValue("fullName")).toBe("Initial");
    api.resetValues();
    expect(api.getFieldValue("fullName")).toBe("Initial");
    api.dispose();
  });

  it("works with comma-separated values in select fields", () => {
    const form: NeutralForm = {
      format: "crownforms/neutral",
      version: "1.0",
      id: "select-form",
      name: "select-form",
      sections: [
        {
          id: "s",
          title: "S",
          fields: [
            {
              key: "topics",
              type: "select",
              label: "Topics",
              multiple: true,
              options: [
                { label: "Bins", value: "bins" },
                { label: "Roads", value: "roads" },
              ],
            },
          ],
        },
      ],
    };
    const api = new NeutralFormApi(new NeutralFormEngine(form, { initialValues: { topics: ["bins"] } }));
    expect(api.getFieldValue("topics")).toEqual(["bins"]);
    expect(api.setFieldValue("topics", ["bins", "roads"])).toBe(true);
    expect(api.getFieldValue("topics")).toEqual(["bins", "roads"]);
    api.dispose();
  });

  it("manages field state overrides and section visibility", () => {
    const api = new NeutralFormApi(new NeutralFormEngine(buildForm()));
    const fullName = api.getField("fullName")!;
    expect(api.getFieldState("fullName")).toMatchObject({ value: "Ada", visible: true, required: true, readOnly: false });
    expect(api.isFieldVisible("active")).toBe(false);
    expect(api.isSectionVisible("hidden-section")).toBe(false);
    expect(api.getVisibleSections().map((section) => section.id)).toEqual(["details", "items-section"]);

    expect(api.hideField("fullName")).toBe(true);
    expect(api.isFieldVisible("fullName")).toBe(false);
    expect(api.getFieldState("fullName")?.visible).toBe(false);
    expect(api.showField("fullName")).toBe(true);
    expect(api.setFieldVisible("fullName", undefined)).toBe(true);
    expect(api.isFieldVisible("fullName")).toBe(true);

    expect(api.setFieldRequired("fullName", false)).toBe(true);
    expect(api.isFieldRequired("fullName")).toBe(false);
    expect(api.getFieldState("fullName")?.required).toBe(false);
    expect(api.setFieldRequired("fullName", undefined)).toBe(true);
    expect(api.isFieldRequired("fullName")).toBe(true);

    expect(api.disableField("fullName")).toBe(true);
    expect(api.isFieldReadOnly("fullName")).toBe(true);
    expect(api.getFieldState("fullName")?.readOnly).toBe(true);
    expect(api.enableField("fullName")).toBe(true);
    expect(api.isFieldReadOnly("fullName")).toBe(false);
    expect(api.setFieldReadOnly("fullName", undefined)).toBe(true);

    expect(api.setFieldHint("fullName", "As shown on your ID")).toBe(true);
    expect(api.getFieldState("fullName")?.hint).toBe("As shown on your ID");
    expect(api.setFieldHint("fullName", undefined)).toBe(true);
    expect(api.getFieldState("fullName")?.hint).toBeUndefined();

    expect(api.setFieldState("fullName", { visible: false, required: false })).toBe(true);
    expect(api.getFieldOverrides("fullName")).toEqual({ visible: false, required: false });
    api.clearFieldState("fullName");
    expect(api.isFieldVisible("fullName")).toBe(true);
    expect(api.isFieldRequired("fullName")).toBe(true);

    expect(api.hideSection("details")).toBe(true);
    expect(api.isSectionVisible("details")).toBe(false);
    expect(api.getVisibleSections().map((section) => section.id)).toEqual(["items-section"]);
    expect(api.setSectionVisible("details", undefined)).toBe(true);
    expect(api.isSectionVisible("details")).toBe(true);
    expect(api.showSection("hidden-section")).toBe(true);
    expect(api.isSectionVisible("hidden-section")).toBe(true);
    expect(api.setSectionVisible("unknown", true)).toBe(false);
    api.clearSectionState();
    expect(api.isSectionVisible("hidden-section")).toBe(false);

    expect(api.setFieldValue("newsletter", true)).toBe(true);
    expect(api.isFieldVisible("active")).toBe(true);
    expect(api.isSectionVisible("hidden-section")).toBe(true);
    expect(api.showField("missing")).toBe(false);
    expect(fullName.key).toBe("fullName");
    api.dispose();
  });

  it("handles repeater instances, values and calculated children", () => {
    const api = new NeutralFormApi(new NeutralFormEngine(buildForm()));
    expect(api.getRepeaterCount("items")).toBe(0);
    expect(api.getFieldValues("itemName")).toEqual([]);
    expect(api.getFieldValue("itemTotal")).toBeUndefined();
    expect(api.setFieldValue("itemName", "x")).toBe(false);

    expect(api.addRepeaterItem("items")).toBe(true);
    expect(api.addRepeaterItem("items")).toBe(true);
    expect(api.addRepeaterItem("items")).toBe(true);
    expect(api.addRepeaterItem("items")).toBe(false);
    expect(api.getRepeaterCount("items")).toBe(3);
    expect(api.getRepeaterItems("items")).toHaveLength(3);
    expect(api.getRepeaterItem("items", 1)?.itemName).toBeUndefined();
    expect(api.getRepeaterItem("items", 9)).toBeUndefined();

    expect(api.setFieldValue("itemName", "Apples", 0)).toBe(true);
    expect(api.setFieldValue("itemName", "Pears", 1)).toBe(true);
    expect(api.setFieldValue("itemQty", 3, 1)).toBe(true);
    expect(api.getFieldValue("itemName", 1)).toBe("Pears");
    expect(api.getFieldValues("itemName")).toEqual(["Apples", "Pears", undefined]);
    expect(api.getFieldValue("itemTotal", 1)).toBe(6);
    expect(api.getRepeaterItem("items", 1)).toMatchObject({ itemName: "Pears", itemQty: 3, itemTotal: 6 });
    const resolvedItems = api.getValues().items as Array<Record<string, unknown>>;
    expect(resolvedItems[0]).toMatchObject({ itemName: "Apples" });
    expect(resolvedItems[1]).toMatchObject({ itemName: "Pears", itemQty: 3, itemTotal: 6 });
    expect(resolvedItems[2]?.itemName).toBeUndefined();

    expect(api.removeRepeaterItem("items", 0)).toBe(true);
    expect(api.getFieldValues("itemName")).toEqual(["Pears", undefined]);
    expect(api.removeRepeaterItem("items", 5)).toBe(false);
    expect(api.setRepeaterItems("items", [{ itemName: "Plums", itemQty: 2 }])).toBe(true);
    expect(api.getFieldValues("itemTotal")).toEqual([4]);
    expect(api.setRepeaterItems("missing", [])).toBe(false);
    expect(api.clearRepeater("items")).toBe(true);
    expect(api.getRepeaterCount("items")).toBe(0);
    expect(api.removeRepeaterItem("items", 0)).toBe(false);
    expect(api.addRepeaterItem("missing")).toBe(false);
    api.dispose();
  });

  it("validates declaratively and supports script errors and custom validators", () => {
    const api = new NeutralFormApi(new NeutralFormEngine(buildForm()));
    api.setFieldValue("fullName", "   ");
    api.setFieldValue("age", "12");
    api.addRepeaterItem("items");
    let errors = api.validate();
    expect(errors.map((error) => `${error.fieldKey}:${error.message}`)).toEqual([
      "fullName:Enter Full name",
      "age:Enter a value of 18 or more",
      "itemName:Enter Item name",
    ]);
    expect(api.validateSection("details").map((error) => error.fieldKey)).toEqual(["fullName", "age"]);
    expect(api.validateField("fullName").map((error) => error.message)).toEqual(["Enter Full name"]);
    expect(api.validateField("missing")).toEqual([]);
    expect(api.getErrors()).toHaveLength(3);

    expect(api.setError("fullName", "That name is not allowed", "server")).toBe(true);
    expect(api.getFieldErrors("fullName")).toEqual({ server: "That name is not allowed" });
    expect(api.getFieldState("fullName")?.errors).toEqual(["That name is not allowed"]);
    errors = api.validate();
    expect(errors.filter((error) => error.message === "That name is not allowed")).toHaveLength(1);
    expect(api.setError("missing", "nope")).toBe(false);
    expect(api.clearError("fullName", "server")).toBe(true);
    expect(api.getFieldErrors("fullName")).toEqual({});
    expect(api.clearError("fullName", "server")).toBe(false);

    api.setError("fullName", "One", "a");
    api.setError("fullName", "Two", "b");
    api.setError("fullName", "One", "a");
    expect(api.validate().filter((error) => error.fieldKey === "fullName" && error.message !== "Enter Full name")).toHaveLength(2);
    api.clearErrors("fullName");
    expect(api.getFieldErrors("fullName")).toEqual({});

    expect(api.addValidator("age", "even", (value) => value === undefined || Number(value) % 2 === 0 || "Enter an even number", "Even only")).toBe(true);
    expect(api.getValidatorIds("age")).toEqual(["even"]);
    api.setFieldValue("age", "21");
    expect(api.validateField("age").map((error) => error.message)).toContain("Enter an even number");
    api.setFieldValue("age", "20");
    expect(api.validateField("age")).toEqual([]);
    expect(api.addValidator("age", "throws", () => {
      throw new Error("Validator boom");
    })).toBe(true);
    expect(api.validateField("age").map((error) => error.message)).toContain("Validator boom");
    expect(api.removeValidator("age", "throws")).toBe(true);
    expect(api.removeValidator("age", "throws")).toBe(false);
    api.clearValidators("age");
    expect(api.getValidatorIds("age")).toEqual([]);
    expect(api.addValidator("missing", "x", () => true)).toBe(false);

    expect(api.setError("newsletter", "Confirm the newsletter", "custom")).toBe(true);
    expect(api.validateField("newsletter").map((error) => error.message)).toEqual(["Confirm the newsletter"]);
    api.clearErrors();
    api.dispose();
  });

  it("evaluates expressions with variables and custom functions", () => {
    const api = new NeutralFormApi(new NeutralFormEngine(buildForm()));
    expect(api.evaluateExpression('add("Hello ", fullName)')).toBe("Hello Ada");
    expect(api.evaluateCondition("fullName == 'Ada'")).toBe(true);
    expect(api.evaluateCondition("newsletter == true")).toBe(false);

    expect(api.getVariable("missing", "fallback")).toBe("fallback");
    api.setVariable("threshold", 10);
    api.setVariable("empty", "");
    expect(api.getVariable("threshold")).toBe(10);
    expect(api.getVariables()).toEqual({ threshold: 10, empty: "" });
    expect(api.evaluateExpression('variable("threshold")')).toBe(10);
    expect(api.evaluateExpression('variable("missing", 5)')).toBe(5);
    api.setVariables({ a: 1, b: 2 });
    expect(api.getVariables()).toMatchObject({ threshold: 10, a: 1, b: 2 });
    api.deleteVariable("empty");
    expect(api.getVariable("empty", "gone")).toBe("gone");
    api.deleteVariable("empty");
    api.clearVariables();
    expect(api.getVariables()).toEqual({});
    api.setVariable("late", "value");

    expect(api.registerFunction("double", (args) => Number(args[0]) * 2)).toBe(true);
    expect(api.registerFunction("", () => undefined)).toBe(false);
    expect(api.getFunctionNames()).toEqual(["double"]);
    expect(api.evaluateExpression("double(21)")).toBe(42);
    api.unregisterFunction("double");
    expect(api.getFunctionNames()).toEqual([]);
    expect(api.evaluateExpression("double(21)")).toBeUndefined();
    api.dispose();
  });

  it("emits change, state, variable and custom events with unsubscribe", () => {
    const api = new NeutralFormApi(new NeutralFormEngine(buildForm()));
    const changes: Array<{ changed: string[]; fullName: unknown }> = [];
    const fieldChanges: Array<{ fieldKey: string; value: unknown }> = [];
    const states: number[] = [];
    const variables: Array<{ name: string; value: unknown }> = [];
    const custom: unknown[] = [];
    const offChange = api.on("change", (event) => changes.push({ changed: event.changed, fullName: event.values.fullName }));
    const offField = api.on("fieldChange", (event) => fieldChanges.push({ fieldKey: event.fieldKey, value: event.value }));
    const offState = api.on("stateChange", (event) => states.push(event.version));
    const offVariable = api.on("variableChange", (event) => variables.push({ name: event.name, value: event.value }));
    api.on("custom:event", (payload) => custom.push(payload));
    const once = vi.fn();
    api.once("change", once);

    api.setFieldValue("fullName", "Grace");
    expect(changes[0]).toEqual({ changed: ["fullName"], fullName: "Grace" });
    expect(fieldChanges[0]).toEqual({ fieldKey: "fullName", value: "Grace" });
    expect(states.length).toBeGreaterThan(0);
    expect(once).toHaveBeenCalledTimes(1);

    api.setFieldValue("fullName", "Grace");
    expect(changes).toHaveLength(1);
    expect(api.setFieldValue("newsletter", true)).toBe(true);
    expect(changes).toHaveLength(2);
    expect(changes[1]?.changed).toEqual(["newsletter"]);
    expect(fieldChanges.map((event) => event.fieldKey)).toEqual(["fullName", "newsletter"]);

    api.setVariable("name", "Ada");
    api.deleteVariable("name");
    expect(variables).toEqual([
      { name: "name", value: "Ada" },
      { name: "name", value: undefined },
    ]);

    offChange();
    offField();
    offState();
    offVariable();
    const count = changes.length;
    api.setFieldValue("fullName", "Linus");
    expect(changes).toHaveLength(count);

    api.notify("custom:event", { ok: true });
    expect(custom).toEqual([{ ok: true }]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    api.on("custom:event", () => {
      throw new Error("listener failed");
    });
    const after = vi.fn();
    api.on("custom:event", after);
    api.notify("custom:event", 42);
    expect(after).toHaveBeenCalledWith(42);
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();

    const disposed = vi.fn();
    api.on("change", disposed);
    api.dispose();
    api.dispose();
    expect(api.setFieldValue("fullName", "Ignored?")).toBe(true);
    expect(disposed).not.toHaveBeenCalled();
  });

  it("delegates flow navigation and submission to a host", () => {
    let phase: NeutralFormPhase = "form";
    let stageId: string | null = "stage-details";
    let result: Record<string, unknown> | null = null;
    const calls: string[] = [];
    const host: NeutralFormApiHost = {
      getPhase: () => phase,
      getStageId: () => stageId,
      getResult: () => result,
      goToStage: (next) => {
        calls.push(`go:${next}`);
        stageId = next;
      },
      next: () => calls.push("next"),
      previous: () => calls.push("previous"),
      submit: () => {
        calls.push("submit");
        phase = "success";
        result = { reference: "REF-1" };
        return Promise.resolve();
      },
    };
    const api = new NeutralFormApi(new NeutralFormEngine(buildForm()), host);
    expect(api.phase).toBe("form");
    expect(api.currentStageId).toBe("stage-details");
    expect(api.getStage()?.title).toBe("Details");
    expect(api.getFlowProgress()).toMatchObject({ step: 1, total: 2 });
    expect(api.getResult()).toBeNull();

    expect(api.goToStage("missing")).toBe(false);
    expect(api.goToStage("stage-items")).toBe(true);
    expect(calls).toEqual(["go:stage-items"]);
    expect(api.getFlowProgress()).toMatchObject({ step: 2, total: 2 });
    expect(api.goToStage("stage-more")).toBe(false);
    expect(api.isSectionVisible("hidden-section")).toBe(false);
    api.showSection("hidden-section");
    expect(api.goToStage("stage-more")).toBe(true);
    expect(api.getFlowProgress()).toMatchObject({ step: 3, total: 3 });
    expect(api.getStage()?.id).toBe("stage-more");
    expect(api.next()).toBe(true);
    expect(api.previous()).toBe(true);
    expect(calls.slice(-2)).toEqual(["next", "previous"]);
    const submitted = api.submit();
    expect(submitted).toBeInstanceOf(Promise);
    return Promise.resolve(submitted).then(() => {
      expect(api.phase).toBe("success");
      expect(api.getResult()).toEqual({ reference: "REF-1" });
      expect(calls.slice(-1)).toEqual(["submit"]);
      api.dispose();

      const headless = new NeutralFormApi(new NeutralFormEngine(buildForm()));
      expect(headless.phase).toBe("form");
      expect(headless.currentStageId).toBeNull();
      expect(headless.getFlowProgress()).toMatchObject({ step: 1, total: 2 });
      expect(headless.goToStage("stage-items")).toBe(false);
      expect(headless.next()).toBe(false);
      expect(headless.previous()).toBe(false);
      expect(headless.submit()).toBeUndefined();
      expect(headless.getResult()).toBeNull();
      headless.dispose();
    });
  });
});

