import { describe, expect, it } from "vitest";
import type { AchieveField, AchieveForm, FormDefinition, FormTree } from "@crownforms/core";
import {
  addFieldToFormSection,
  addSectionToForm,
  applyFieldTypeChange,
  cloneSubform,
  collectTreeExportIssues,
  createBlankTree,
  createSubform,
  defaultTypeOption,
  defaultTypeSwitchPatch,
  defaultValuePatchForType,
  incompatiblePropsForType,
  moveChoice,
  parseAdvancedPropertiesJson,
  parseBulkChoices,
  patchChoice,
  reconcilePublishedDefinition,
  renameFieldDataName,
  supportsDefaultValue,
  uniqueFieldDataName,
  uniqueSubformId,
  updateSubformMeta,
} from "../src";

function field(type: string, props: Record<string, unknown> = {}): AchieveField {
  return { type, props: { label: "Field", dataName: "field", ...props } };
}

function treeWith(sections: AchieveForm["sections"], subforms: Record<string, AchieveForm> = {}): FormTree {
  const tree = createBlankTree("Test form", "Description");
  tree.root.sections = sections;
  tree.subforms = subforms;
  return tree;
}

function subform(name: string, fields: AchieveField[]): AchieveForm {
  return {
    formName: name,
    formDescription: `${name} description`,
    props: { id: `AF-Form-${name.toLowerCase()}`, isSubform: true },
    sections: [{ name: "Details", id: "AF-Section-sub", props: {}, fields }],
  };
}

describe("subform authoring", () => {
  it("creates a new subform definition with a unique generated id and metadata", () => {
    const tree = createBlankTree("Root");
    const first = createSubform(tree, { name: "Occupant details", description: "People in the household" });
    expect(first.id).toMatch(/^AF-Form-/);
    expect(first.tree.subforms[first.id]?.formName).toBe("Occupant details");
    expect(first.tree.subforms[first.id]?.formDescription).toBe("People in the household");
    expect(first.tree.subforms[first.id]?.props.isSubform).toBe(true);
    expect(first.tree.subforms[first.id]?.sections.length).toBeGreaterThan(0);

    const second = createSubform(first.tree, { name: "Second" });
    expect(second.id).not.toBe(first.id);
    expect(Object.keys(second.tree.subforms)).toHaveLength(2);
    // The original tree is not mutated.
    expect(Object.keys(tree.subforms)).toHaveLength(0);
  });

  it("uses a preferred id when unique and adjusts collisions", () => {
    const tree = treeWith([], { "AF-Form-existing": subform("Existing", []) });
    expect(uniqueSubformId(tree, "AF-Form-custom")).toBe("AF-Form-custom");
    expect(uniqueSubformId(tree, "AF-Form-existing")).toBe("AF-Form-existing-2");
  });

  it("clones an existing subform deeply with fresh definition/section/field ids", () => {
    const source = subform("Occupant details", [field("text", { dataName: "fullName", id: "AF-Field-1" })]);
    const tree = treeWith([], { "AF-Form-src": source });
    const cloned = cloneSubform(tree, "AF-Form-src", "Occupant details copy");
    expect(cloned.id).not.toBeNull();
    expect(cloned.id).not.toBe("AF-Form-src");
    const copy = cloned.tree.subforms[cloned.id!]!;
    expect(copy.formName).toBe("Occupant details copy");
    expect(copy.formDescription).toBe("Occupant details description");
    expect(copy.sections[0]?.fields[0]?.props.dataName).toBe("fullName");
    expect(copy.sections[0]?.id).not.toBe(source.sections[0]?.id);
    expect(copy.sections[0]?.fields[0]?.id).not.toBe("AF-Field-1");
    // Editing the clone does not change the source.
    copy.sections[0]!.fields[0]!.props.label = "Changed";
    expect(cloned.tree.subforms["AF-Form-src"]?.sections[0]?.fields[0]?.props.label).toBe("Field");
    expect(cloneSubform(cloned.tree, "missing")).toEqual({ tree: cloned.tree, id: null });
  });

  it("updates subform name and description", () => {
    const created = createSubform(createBlankTree("Root"), { name: "Old" });
    const next = updateSubformMeta(created.tree, created.id, {
      formName: "New name",
      formDescription: "New description",
    });
    expect(next.subforms[created.id]?.formName).toBe("New name");
    expect(next.subforms[created.id]?.formDescription).toBe("New description");
    expect(updateSubformMeta(next, "missing", { formName: "x" })).toBe(next);
  });
});

describe("owning form targeting and unique data names", () => {
  it("adds sections and fields to a subform rather than the root", () => {
    const sub = subform("Occupant", []);
    const tree = treeWith([{ name: "Root section", id: "s1", props: {}, fields: [field("text", { dataName: "name" })] }], {
      "AF-Form-sub": sub,
    });
    const addedSection = addSectionToForm(tree, "AF-Form-sub", "More details");
    expect(addedSection.sectionIndex).toBe(1);
    expect(addedSection.tree.subforms["AF-Form-sub"]?.sections).toHaveLength(2);
    expect(addedSection.tree.root.sections).toHaveLength(1);

    const addedField = addFieldToFormSection(addedSection.tree, "AF-Form-sub", 0, { preferredDataName: "name" });
    expect(addedField.fieldIndex).toBe(0);
    expect(addedField.dataName).toBe("name");
    // Root already has "name", but duplicates are checked against the owning form only.
    expect(addedField.tree.root.sections[0]?.fields).toHaveLength(1);
    expect(addedField.tree.subforms["AF-Form-sub"]?.sections[0]?.fields[0]?.props.dataName).toBe("name");
  });

  it("generates unique data names within the owning form", () => {
    const sub = subform("Occupant", [field("text", { dataName: "name" }), field("text", { dataName: "name2" })]);
    const tree = treeWith([{ name: "Root", id: "s1", props: {}, fields: [field("text", { dataName: "other" })] }], {
      "AF-Form-sub": sub,
    });
    expect(uniqueFieldDataName(tree.subforms["AF-Form-sub"], "name")).toBe("name3");
    expect(uniqueFieldDataName(tree.root, "name")).toBe("name");
    const added = addFieldToFormSection(tree, "AF-Form-sub", 0, { preferredDataName: "newField3" });
    expect(added.dataName).toBe("newField3");
    const second = addFieldToFormSection(added.tree, "AF-Form-sub", 0, { preferredDataName: "newField3" });
    expect(second.dataName).toBe("newField4");
  });
});

describe("reference-aware rename", () => {
  it("rewrites Achieve tokens and Crown identifiers while preserving strings and partial words", () => {
    const target = field("text", { dataName: "oldName" });
    const other = field("text", {
      dataName: "other",
      displayCondition: "{oldName} is 'yes' and oldName != 'oldName' and olderName = 'x' and myoldName = 'y'",
      defaultValueText: "'{oldName}' and {oldName}",
      validationCondition: "{oldName:display} = 'Shown'",
      mandatoryMessage: "{oldName} is required",
      validationMask: "oldName",
    });
    const tree = treeWith([{ name: "Root", id: "s1", props: { displayCondition: "{oldName} is '1'" }, fields: [target, other] }]);
    const renamed = renameFieldDataName(tree, { formRef: null, sectionIndex: 0, fieldIndex: 0 }, "newName");
    const renamedTarget = renamed.root.sections[0]!.fields![0]!;
    const renamedOther = renamed.root.sections[0]!.fields![1]!;
    expect(renamedTarget.props.dataName).toBe("newName");
    expect(renamedOther.props.displayCondition).toBe(
      "{newName} is 'yes' and newName != 'oldName' and olderName = 'x' and myoldName = 'y'",
    );
    // String literals stay untouched; tokens outside strings are renamed.
    expect(renamedOther.props.defaultValueText).toBe("'{oldName}' and {newName}");
    expect(renamedOther.props.validationCondition).toBe("{newName:display} = 'Shown'");
    // Message/mask properties are not expression references.
    expect(renamedOther.props.mandatoryMessage).toBe("{oldName} is required");
    expect(renamedOther.props.validationMask).toBe("oldName");
    expect(renamed.root.sections[0]!.props.displayCondition).toBe("{newName} is '1'");
    // Original tree untouched.
    expect(tree.root.sections[0]!.fields![0]!.props.dataName).toBe("oldName");
  });

  it("rewrites subform parent path tokens and local references across all forms", () => {
    const child = field("text", { dataName: "oldName" });
    const sub = subform("Child", [child]);
    const root = treeWith(
      [
        {
          name: "Root",
          id: "s1",
          props: {},
          fields: [
            field("subform", { dataName: "parent", formId: "AF-Form-sub", formName: "Child" }),
            field("text", { dataName: "check", validationCondition: "{parent/oldName} = {parent:oldName} and {oldName} = 'x'" }),
          ],
        },
      ],
      { "AF-Form-sub": sub },
    );
    // Rename the field inside the subform (section 0 field 0 in subform).
    const renamed = renameFieldDataName(root, { formRef: "AF-Form-sub", sectionIndex: 0, fieldIndex: 0 }, "newName");
    const rootCheck = renamed.root.sections[0]!.fields![1]!;
    expect(rootCheck.props.validationCondition).toBe("{parent/newName} = {parent:newName} and {newName} = 'x'");
    expect(renamed.subforms["AF-Form-sub"]?.sections[0]?.fields[0]?.props.dataName).toBe("newName");
  });

  it("renames subform field prefixes in nested token paths", () => {
    const sub = subform("Child", [field("text", { dataName: "inner" })]);
    const root = treeWith(
      [
        {
          name: "Root",
          id: "s1",
          props: {},
          fields: [
            field("subform", { dataName: "parent", formId: "AF-Form-sub", formName: "Child" }),
            field("text", { dataName: "check", displayCondition: "{parent/inner} = 'a' and {parent:inner} = 'b'" }),
          ],
        },
      ],
      { "AF-Form-sub": sub },
    );
    const renamed = renameFieldDataName(root, { formRef: null, sectionIndex: 0, fieldIndex: 0 }, "household");
    expect(renamed.root.sections[0]!.fields![1]!.props.displayCondition).toBe(
      "{household/inner} = 'a' and {household:inner} = 'b'",
    );
  });

  it("updates aliases and extension metadata when present", () => {
    const target = {
      type: "text",
      props: { label: "Field", dataName: "oldName" },
      extensions: {
        achieve: {
          sourceName: "oldName",
          properties: { dataName: "oldName", displayCondition: "{oldName} = 'x'" },
          fieldAliases: { oldName: "oldName" },
        },
      },
    } as unknown as AchieveField;
    const form = treeWith([{ name: "Root", id: "s1", props: {}, fields: [target] }]);
    (form.root as unknown as { fieldAliases?: Record<string, string> }).fieldAliases = {
      oldName: "oldName",
    };
    const renamed = renameFieldDataName(form, { formRef: null, sectionIndex: 0, fieldIndex: 0 }, "newName");
    const fieldMeta = renamed.root.sections[0]!.fields![0] as unknown as {
      props: Record<string, unknown>;
      extensions: { achieve: Record<string, unknown> };
    };
    expect(fieldMeta.extensions.achieve.sourceName).toBe("newName");
    expect((fieldMeta.extensions.achieve.properties as Record<string, unknown>).dataName).toBe("newName");
    expect((fieldMeta.extensions.achieve.properties as Record<string, unknown>).displayCondition).toBe("{newName} = 'x'");
    expect(fieldMeta.extensions.achieve.fieldAliases).toEqual({ newName: "newName" });
    expect((renamed.root as unknown as { fieldAliases?: Record<string, string> }).fieldAliases).toEqual({
      newName: "newName",
    });
  });

  it("ignores empty names and non-matching locations", () => {
    const tree = treeWith([{ name: "Root", id: "s1", props: {}, fields: [field("text", { dataName: "a" })] }]);
    expect(renameFieldDataName(tree, { formRef: null, sectionIndex: 0, fieldIndex: 0 }, "   ")).toBe(tree);
    expect(renameFieldDataName(tree, { formRef: null, sectionIndex: 4, fieldIndex: 0 }, "b")).toBe(tree);
    expect(renameFieldDataName(tree, { formRef: null, sectionIndex: 0, fieldIndex: 0 }, "a")).toBe(tree);
  });
});

describe("field type changes", () => {
  it("lists and clears incompatible properties", () => {
    const source = field("radio", {
      lookup: "integration",
      listOfValues: [{ label: "A", value: "a" }],
      selectLabel: "Choose",
      allowOther: true,
      minimumChoices: 1,
      decimalPlaces: 2,
      dateFormat: "dd/mm/yyyy",
      content: "<p>x</p>",
      formId: "AF-Form-1",
    }) as AchieveField & { children?: unknown[] };
    source.children = [{ type: "text", props: {} }];
    const removed = incompatiblePropsForType(source, "text");
    expect(removed).toEqual(expect.arrayContaining(["listOfValues", "selectLabel", "allowOther", "lookup", "formId", "decimalPlaces", "dateFormat", "content", "children"]));
    const cleared = applyFieldTypeChange(source, "text");
    expect(source.type).toBe("text");
    expect(cleared).toEqual(removed);
    expect(source.props.listOfValues).toBeUndefined();
    expect(source.props.lookup).toBeUndefined();
    expect(source.props.formId).toBeUndefined();
    expect(source.props.decimalPlaces).toBeUndefined();
    expect(source.children).toBeUndefined();
    expect(source.props.label).toBe("Field");
  });

  it("keeps type-compatible properties", () => {
    const lookupField = field("autoLookup", { lookup: "integration", lookupCondition: "onInputChange", label: "Lookup" });
    expect(incompatiblePropsForType(lookupField, "autoLookup")).toEqual([]);
    expect(applyFieldTypeChange(lookupField, "button")).toEqual([]);
    expect(lookupField.props.lookup).toBe("integration");

    const choiceField = field("select", { listOfValues: [{ label: "A", value: "a" }], allowMultiple: true });
    expect(incompatiblePropsForType(choiceField, "radio")).toEqual([]);
    applyFieldTypeChange(choiceField, "radio");
    expect(choiceField.props.listOfValues).toBeDefined();

    const numberField = field("number", { prefix: "£", decimalPlaces: 2 });
    expect(incompatiblePropsForType(numberField, "range")).toEqual([]);
    applyFieldTypeChange(numberField, "range");
    expect(numberField.props.decimalPlaces).toBe(2);
  });
});

describe("choices editor helpers", () => {
  it("reorders choices without mutating the input or dropping extra props", () => {
    const choices = [
      { label: "One", value: "1", disabled: true, metadata: { a: 1 } },
      { label: "Two", value: "2" },
      { label: "Three", value: "3" },
    ];
    const moved = moveChoice(choices, 1, -1);
    expect(moved.map((choice) => choice.value)).toEqual(["2", "1", "3"]);
    expect(moved[0]).toEqual(choices[1]);
    expect(moved[1]).toEqual(choices[0]);
    expect(moveChoice(choices, 0, -1)).toBe(choices);
    expect(moveChoice(choices, 2, 1)).toBe(choices);
    expect(choices.map((choice) => choice.value)).toEqual(["1", "2", "3"]);
  });

  it("updates a choice while preserving its existing props", () => {
    const choices = [{ label: "One", value: "1", disabled: true, custom: "keep" }];
    const next = patchChoice(choices, 0, { label: "First" });
    expect(next[0]).toEqual({ label: "First", value: "1", disabled: true, custom: "keep" });
    expect(choices[0]?.label).toBe("One");
    expect(patchChoice(choices, 5, { label: "x" })).toBe(choices);
  });

  it("parses bulk choices with label|value and plain labels", () => {
    expect(parseBulkChoices("Yes|yes\nNo|no")).toEqual([
      { label: "Yes", value: "yes" },
      { label: "No", value: "no" },
    ]);
    expect(parseBulkChoices("\n Not sure \n\nVery likely \nVery likely\n")).toEqual([
      { label: "Not sure", value: "not_sure" },
      { label: "Very likely", value: "very_likely" },
      { label: "Very likely", value: "very_likely_2" },
    ]);
    expect(parseBulkChoices("Option|a|b")).toEqual([{ label: "Option", value: "a|b" }]);
    expect(parseBulkChoices("Yes", ["yes"])).toEqual([{ label: "Yes", value: "yes_2" }]);
    expect(parseBulkChoices("|only value")).toEqual([{ label: "only value", value: "only value" }]);
    expect(parseBulkChoices("  \n ")).toEqual([]);
  });
});

describe("advanced properties JSON", () => {
  it("parses JSON objects and reports clear errors", () => {
    const ok = parseAdvancedPropertiesJson('{"label":"Name","mandatory":true,"nested":{"a":1}}');
    expect(ok).toEqual({ ok: true, value: { label: "Name", mandatory: true, nested: { a: 1 } } });
    const invalid = parseAdvancedPropertiesJson("{oops");
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error).toContain("Invalid JSON");
    for (const text of ["[]", '"text"', "null", "42"]) {
      const result = parseAdvancedPropertiesJson(text);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain("JSON object");
    }
  });
});

describe("default value type mapping", () => {
  it("maps model default types to editor options", () => {
    expect(defaultTypeOption(undefined)).toBe("specific");
    expect(defaultTypeOption({})).toBe("specific");
    expect(defaultTypeOption({ defaultType: "specific" })).toBe("specific");
    expect(defaultTypeOption({ defaultType: "TEXT" })).toBe("text");
    expect(defaultTypeOption({ defaultType: " Today " })).toBe("today");
    expect(defaultTypeOption({ defaultType: "expression" })).toBe("expression");
    expect(defaultTypeOption({ defaultType: "unknown" })).toBe("specific");
  });

  it("creates property patches for each default type", () => {
    expect(defaultValuePatchForType("specific", "abc")).toEqual({ defaultType: "specific", defaultValue: "abc" });
    expect(defaultValuePatchForType("text", "hello")).toEqual({ defaultType: "text", defaultValueText: "hello" });
    expect(defaultValuePatchForType("today", "ignored")).toEqual({ defaultType: "today" });
    expect(defaultValuePatchForType("expression", "{other}")).toEqual({
      defaultType: "expression",
      defaultValue: "{other}",
    });
    expect(defaultTypeSwitchPatch({ defaultValue: "seed" }, "text")).toEqual({
      defaultType: "text",
      defaultValueText: "seed",
    });
    expect(defaultTypeSwitchPatch({ defaultValueText: "{other}" }, "expression")).toEqual({
      defaultType: "expression",
      defaultValue: "{other}",
    });
    expect(defaultTypeSwitchPatch({}, "specific")).toEqual({ defaultType: "specific" });
  });

  it("only exposes defaults for applicable field types", () => {
    expect(supportsDefaultValue("text")).toBe(true);
    expect(supportsDefaultValue("number")).toBe(true);
    expect(supportsDefaultValue("checkbox")).toBe(true);
    expect(supportsDefaultValue("range")).toBe(true);
    expect(supportsDefaultValue("subform")).toBe(false);
    expect(supportsDefaultValue("html")).toBe(false);
    expect(supportsDefaultValue("upload")).toBe(false);
    expect(supportsDefaultValue("spacer")).toBe(false);
  });
});

function baseDefinition(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "benefits",
    name: "Benefits",
    title: "Benefits",
    sections: [
      { id: "sec-a", title: "Section A", fields: [] },
      { id: "sec-b", title: "Section B", fields: [] },
    ],
    flow: {
      id: "benefits-flow",
      start: "stage-sec-a",
      stages: [
        { id: "stage-sec-a", title: "Section A", type: "form", sectionId: "sec-a", next: "condition-check" },
        { id: "condition-check", title: "Check", type: "condition", routes: [{ when: "x = 1", next: "stage-sec-b" }, { next: "stage-sec-b" }], next: "stage-sec-b" },
        { id: "stage-sec-b", title: "Section B", type: "form", sectionId: "sec-b", next: "confirmation" },
        {
          id: "confirmation",
          title: "Confirmation",
          type: "confirmation",
          next: null,
          actions: [
            { id: "save-action", type: "save", title: "Save", config: { allow: true } },
            { id: "integration-action", type: "integration", title: "Send", config: { api: "/submit" } },
            { id: "message-action", type: "message", title: "Thanks", config: { message: "Thanks" } },
          ],
        },
      ],
    },
  };
}

describe("publishing flow reconciliation", () => {
  it("reuses original section ids and custom stages/actions when a section is added", () => {
    const original = baseDefinition();
    const converted: FormDefinition = {
      ...structuredClone(original),
      sections: [
        { id: "sec-a", title: "Section A updated", fields: [] },
        { id: "sec-b", title: "Section B", fields: [] },
        { id: "brand-new", title: "Section C", fields: [] },
      ],
      flow: { id: "generated-flow", start: "stage-sec-a", stages: [] },
    };
    const tree = createBlankTree("Benefits renamed");
    const result = reconcilePublishedDefinition(original, converted, "ignored", tree);
    expect(result.id).toBe("benefits");
    expect(result.name).toBe("Benefits renamed");
    expect(result.sections.map((section) => section.id)).toEqual(["sec-a", "sec-b", "brand-new"]);
    expect(result.flow?.id).toBe("benefits-flow");
    const ids = result.flow?.stages.map((stage) => stage.id) ?? [];
    expect(ids).toContain("condition-check");
    expect(ids).toContain("confirmation");
    const newStage = result.flow?.stages.find((stage) => stage.sectionId === "brand-new");
    expect(newStage).toBeDefined();
    const confirmation = result.flow?.stages.find((stage) => stage.id === "confirmation");
    expect(confirmation?.actions?.map((action) => action.id)).toEqual([
      "save-action",
      "integration-action",
      "message-action",
    ]);
    // Section B now chains through the new stage to confirmation.
    const sectionBStage = result.flow?.stages.find((stage) => stage.sectionId === "sec-b");
    expect(sectionBStage?.next).toBe(newStage?.id);
    expect(newStage?.next).toBe("confirmation");
    const sectionAStage = result.flow?.stages.find((stage) => stage.sectionId === "sec-a");
    expect(sectionAStage?.title).toBe("Section A updated");
    // Custom condition stage is preserved intact.
    expect(result.flow?.stages.find((stage) => stage.id === "condition-check")).toBeDefined();
  });

  it("removes deleted section stages and repairs links/routes to the successor", () => {
    const original = baseDefinition();
    const converted: FormDefinition = {
      ...structuredClone(original),
      sections: [{ id: "sec-b", title: "Section B", fields: [] }],
    };
    const result = reconcilePublishedDefinition(original, converted, "ignored", createBlankTree("Benefits"));
    const ids = result.flow?.stages.map((stage) => stage.id) ?? [];
    expect(ids).not.toContain("stage-sec-a");
    expect(result.flow?.start).toBe("condition-check");
    const condition = result.flow?.stages.find((stage) => stage.id === "condition-check");
    expect(condition?.routes?.every((route) => route.next === "stage-sec-b")).toBe(true);
    expect(result.flow?.stages.find((stage) => stage.id === "confirmation")?.actions).toHaveLength(3);
  });

  it("matches existing sections by title when regenerated ids differ", () => {
    const original = baseDefinition();
    const converted: FormDefinition = {
      ...structuredClone(original),
      sections: [
        { id: "generated_a", title: "Section A", fields: [] },
        { id: "generated_b", title: "Section B", fields: [] },
      ],
    };
    const result = reconcilePublishedDefinition(original, converted, "ignored", createBlankTree("Benefits"));
    expect(result.sections.map((section) => section.id)).toEqual(["sec-a", "sec-b"]);
    expect(result.flow?.stages.filter((stage) => stage.type === "form").map((stage) => stage.sectionId)).toEqual([
      "sec-a",
      "sec-b",
    ]);
  });

  it("creates a valid flow when no previous flow exists and reports export issues without throwing", () => {
    const original = { ...baseDefinition(), flow: undefined };
    const converted: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "benefits",
      name: "Benefits",
      sections: [{ id: "sec-x", title: "Only", fields: [] }],
      flow: { id: "generated", start: "stage-sec-x", stages: [{ id: "stage-sec-x", title: "Only", type: "form", sectionId: "sec-x", next: "confirmation" }, { id: "confirmation", title: "Confirmation", type: "confirmation", next: null }] },
    };
    const result = reconcilePublishedDefinition(original, converted, "ignored", createBlankTree("Benefits"));
    expect(result.flow?.id).toBe("generated");
    expect(Array.isArray(collectTreeExportIssues(createBlankTree("Clean form")))).toBe(true);
  });
});
