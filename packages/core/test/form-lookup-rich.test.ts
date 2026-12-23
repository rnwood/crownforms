import { describe, expect, it, vi } from "vitest";
import {
  convertToForm,
  exportToAchieveTreeWithIssues,
  FormEngine,
  type FormDefinition,
  type FormTree,
} from "../src";

function lookupForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "lookup-form",
    name: "lookup-form",
    title: "Lookup form",
    sections: [
      {
        id: "main",
        title: "Main",
        fields: [
          { key: "postcode", type: "text", label: "Postcode" },
          {
            key: "office",
            type: "select",
            label: "Office",
            lookup: {
              source: "offices",
              sourceLabel: "Offices",
              trigger: "onChange",
              inputs: { code: "trim(postcode)" },
              inputModes: { code: "expression" },
              resultMapping: { officeRef: "code", officeName: "label" },
            },
            options: [],
          },
          { key: "officeRef", type: "text", label: "Office reference" },
          { key: "officeName", type: "text", label: "Office name" },
          { key: "display", type: "calculated", label: "Display", formula: 'token("office:display")' },
          { key: "region", type: "calculated", label: "Region", formula: 'token("office:region")' },
        ],
      },
    ],
  };
}

describe("rich lookup runtime", () => {
  it("evaluates Crown Expression inputs, keeps rich row fields, maps results and resolves field:modifier tokens", async () => {
    const adapter = vi.fn(async () => [
      {
        label: "Bristol Office",
        value: "BRI",
        fields: { code: "BRI-001", region: "South West" },
      },
    ]);
    const engine = new FormEngine(lookupForm(), { lookupAdapter: adapter, now: "2026-12-22T10:00:00Z" });
    engine.setValue("postcode", "  BS1 4ST  ");
    const field = engine.getField("office")!;
    await engine.loadFieldLookup(field);

    expect(adapter).toHaveBeenCalledWith(
      expect.objectContaining({
        lookup: expect.objectContaining({ source: "offices" }),
        inputs: { code: "BS1 4ST" },
      }),
    );
    expect(engine.getFieldChoices(field)).toEqual([
      { label: "Bristol Office", value: "BRI", fields: { code: "BRI-001", region: "South West" } },
    ]);

    engine.setValue("office", "BRI");
    expect(engine.getValue("officeRef")).toBe("BRI-001");
    expect(engine.getValue("officeName")).toBe("Bristol Office");
    expect(engine.getValue("display")).toBe("Bristol Office");
    expect(engine.getValue("region")).toBe("South West");
  });

  it("passes static lookup inputs literally unless marked as expressions", async () => {
    const adapter = vi.fn(async () => [{ label: "Bristol", value: "BRI" }]);
    const definition = lookupForm();
    const office = definition.sections[0]!.fields[1]!;
    office.lookup = {
      source: "offices",
      inputs: { code: "BS1 4ST", literal: "'keep quotes'" },
      inputModes: { literal: "static" },
    };
    const engine = new FormEngine(definition, { lookupAdapter: adapter });
    engine.setValue("postcode", "ignored");
    await engine.loadFieldLookup(engine.getField("office")!);
    expect(adapter).toHaveBeenCalledWith(
      expect.objectContaining({ inputs: { code: "BS1 4ST", literal: "'keep quotes'" } }),
    );
  });

  it("reloads a lookup with force and exposes a dependency signature", async () => {
    let calls = 0;
    const adapter = vi.fn(async () => {
      calls += 1;
      return [{ label: `Result ${calls}`, value: String(calls) }];
    });
    const engine = new FormEngine(lookupForm(), { lookupAdapter: adapter });
    const field = engine.getField("office")!;
    engine.setValue("postcode", "AB1");
    const firstSignature = engine.getLookupDependencyKey(field);
    await engine.loadFieldLookup(field);
    await engine.loadFieldLookup(field);
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(engine.getFieldChoices(field)[0]?.label).toBe("Result 1");

    engine.setValue("postcode", "CD2");
    expect(engine.getLookupDependencyKey(field)).not.toBe(firstSignature);
    await engine.loadFieldLookup(field, { force: true });
    expect(adapter).toHaveBeenCalledTimes(2);
    // A cache TTL of 0 bypasses store-level caching and an explicit force refresh replaces choices.
    expect(engine.getFieldChoices(field)[0]?.label).toBe("Result 2");
  });

  it("preserves host lookup editor settings across Service Designer round trips", () => {
    const tree: FormTree = {
      root: {
        formName: "Lookup round trip",
        props: { id: "AF-Form-lookup-round-trip" },
        sections: [
          {
            name: "Main",
            props: { label: "Main" },
            fields: [
              {
                id: "lookup",
                type: "select",
                props: {
                  dataName: "office",
                  label: "Office",
                  lookup: "offices",
                  listSource: "lookup",
                  lookupCondition: "onDisplayInputChange",
                  crownLookup: {
                    trigger: "onChange",
                    displayField: "name",
                    valueField: "id",
                    inputs: { code: "postcode" },
                    inputModes: { code: "static" },
                    resultMapping: { officeRef: "code" },
                    cacheSeconds: 30,
                    noResultsMessage: "No offices found",
                  },
                },
              },
            ],
          },
        ],
      },
      subforms: {},
    };
    const converted = convertToForm(structuredClone(tree));
    const office = converted.form.sections[0]!.fields[0]!;
    expect(office.lookup).toMatchObject({
      source: "offices",
      trigger: "onChange",
      inputs: { code: "postcode" },
      inputModes: { code: "static" },
      resultMapping: { officeRef: "code" },
      cacheSeconds: 30,
      noResultsMessage: "No offices found",
    });

    const exported = exportToAchieveTreeWithIssues(converted.form).tree;
    const exportedField = exported.root.sections[0]!.fields[0]!;
    expect(exportedField.props.crownLookup).toMatchObject({
      trigger: "onChange",
      displayField: "name",
      valueField: "id",
      inputs: { code: "postcode" },
      inputModes: { code: "static" },
      resultMapping: { officeRef: "code" },
      cacheSeconds: 30,
    });
    expect(exportedField.props.lookup).toBe("offices");
  });
});
