import { describe, expect, it } from "vitest";
import type { FormDefinition, FormTree } from "@crownforms/core";
import {
  collectDefinitionLookupReferences,
  collectTreeLookupReferences,
  createMockLookupDraft,
  suggestMockPropertyType,
} from "../src/lookup-usage";
import { buildMockStaticSource, generateMockRows, validateMockLookupDraft } from "../src/lookup-mock";

describe("imported lookup mock data", () => {
  it("suggests property types from property names", () => {
    expect(suggestMockPropertyType("email")).toBe("email");
    expect(suggestMockPropertyType("contactPhone")).toBe("phone");
    expect(suggestMockPropertyType("postcode")).toBe("postcode");
    expect(suggestMockPropertyType("dateOfBirth")).toBe("date");
    expect(suggestMockPropertyType("maxAge")).toBe("number");
    expect(suggestMockPropertyType("isActive")).toBe("boolean");
    expect(suggestMockPropertyType("websiteUrl")).toBe("url");
    expect(suggestMockPropertyType("description")).toBe("sentence");
    expect(suggestMockPropertyType("officeCode")).toBe("code");
    expect(suggestMockPropertyType("value")).toBe("code");
    expect(suggestMockPropertyType("label", ["Address"])).toBe("address");
    expect(suggestMockPropertyType("label", ["Select council"])).toBe("organisation");
  });

  it("collects lookup metadata from converted definitions and imported trees", () => {
    const definition: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "lookups",
      name: "Lookups",
      title: "Lookups",
      sections: [
        {
          id: "main",
          title: "Main",
          fields: [
            {
              key: "office",
              type: "select",
              label: "Office",
              lookup: {
                source: "legacyOfficeLookup",
                displayField: "officeName",
                valueField: "officeCode",
                resultMapping: { officeRef: "officeCode", contactEmail: "email" },
                inputs: { postcode: "BS1" },
              },
            },
          ],
        },
      ],
    };
    expect(collectDefinitionLookupReferences(definition)).toEqual([
      {
        source: "legacyOfficeLookup",
        forms: ["Lookups"],
        fields: [{ key: "office", label: "Office", type: "select", formTitle: "Lookups" }],
        propertyNames: ["officeName", "officeCode", "email", "postcode"],
      },
    ]);

    const tree: FormTree = {
      root: {
        formName: "Imported",
        props: {},
        sections: [
          {
            name: "Main",
            props: {},
            fields: [
              { type: "autoLookup", props: { dataName: "office", lookup: "legacyOfficeLookup", label: "Office" } },
              { type: "button", props: { dataName: "search", lookup: "ignoredButtonLookup" } },
            ],
          },
        ],
      },
      subforms: {},
    };
    expect(collectTreeLookupReferences(tree).map((entry) => entry.source)).toEqual(["legacyOfficeLookup"]);
  });

  it("generates deterministic typed rows and a valid static source", () => {
    const rows = generateMockRows(
      [
        { name: "label", type: "name" },
        { name: "value", type: "code" },
        { name: "email", type: "email" },
        { name: "maxAge", type: "number" },
        { name: "active", type: "boolean" },
      ],
      3,
      "seed-one",
    );
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.value)).toEqual(["OPT-001", "OPT-002", "OPT-003"]);
    expect(rows[0]!.email).toMatch(/@/);
    expect(typeof rows[0]!.maxAge).toBe("number");
    expect(typeof rows[0]!.active).toBe("boolean");
    expect(generateMockRows([{ name: "label", type: "name" }, { name: "value", type: "code" }], 2, "stable")).toEqual(
      generateMockRows([{ name: "label", type: "name" }, { name: "value", type: "code" }], 2, "stable"),
    );

    const info = collectDefinitionLookupReferences({
      format: "crownforms/form",
      version: "1.0",
      id: "f",
      name: "Form",
      title: "Form",
      sections: [
        {
          id: "s",
          title: "S",
          fields: [
            {
              key: "office",
              type: "select",
              label: "Address",
              lookup: { source: "580f214c7f5b5", resultMapping: { officeRef: "officeRef" } },
            },
          ],
        },
      ],
    })[0]!;
    const draft = createMockLookupDraft(info);
    expect(draft).toMatchObject({
      source: "580f214c7f5b5",
      name: "Address lookup",
      id: "address-lookup",
      aliases: ["580f214c7f5b5"],
      rowCount: 5,
    });
    expect(draft.properties.map((property) => property.name)).toEqual(["label", "value", "officeRef"]);
    expect(draft.properties[0]!.type).toBe("address");
    expect(validateMockLookupDraft(draft)).toBeUndefined();
    const source = buildMockStaticSource(draft);
    expect(source.type).toBe("static");
    expect(source.aliases).toEqual(["580f214c7f5b5"]);
    expect(source.config.rows).toHaveLength(5);
    expect(source.config.rows[0]).toHaveProperty("officeRef");

    const duplicateIdDraft = createMockLookupDraft(info, ["address-lookup"]);
    expect(duplicateIdDraft.id).toBe("address-lookup-580f2");
    expect(validateMockLookupDraft({ ...draft, properties: [] })).toMatch(/Add at least one/);
    expect(validateMockLookupDraft({ ...draft, properties: [{ name: "other", type: "text" }] })).toMatch(/label.*value/);
  });
});
