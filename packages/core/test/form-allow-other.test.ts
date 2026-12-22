import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AchieveFormEngine,
  FormEngine,
  OTHER_CHOICE_VALUE,
  convertToForm,
  exportToAchieveTree,
  otherFieldKey,
  walkFormFields,
  type AchieveField,
  type AchieveForm,
  type FormDefinition,
  type FormField,
  type FormTree,
} from "../src";

const CORE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS_DIR = path.resolve(CORE_DIR, "../../corpus");

function loadTree(slug: string): FormTree {
  return JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, "forms", `${slug}.tree.json`), "utf8")) as FormTree;
}

function allFields(form: FormDefinition): FormField[] {
  const fields: FormField[] = [];
  for (const section of form.sections) walkFormFields(section.fields, (field) => fields.push(field));
  return fields;
}

function findExportedField(tree: FormTree, dataName: string): AchieveField | undefined {
  let found: AchieveField | undefined;
  const visit = (model: AchieveForm): void => {
    for (const section of model.sections ?? []) {
      for (const field of section.fields ?? []) {
        if (field.props.dataName === dataName) found = field;
        if (field.type === "subform") {
          const subform = tree.subforms[String(field.props.formId ?? "")];
          if (subform) visit(subform);
        }
      }
    }
  };
  visit(tree.root);
  return found;
}

function baseForm(fields: FormField[]): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "other-form",
    name: "other-form",
    sections: [{ id: "one", title: "One", fields }],
  };
}

describe("allowOther value semantics", () => {
  it("adds an Other choice and validates required companion text for radio, select and checkboxes", () => {
    const form = baseForm([
      { key: "source", type: "radio", label: "Source", required: true, allowOther: true, options: [{ value: "search", label: "Search" }] },
      {
        key: "title",
        type: "select",
        label: "Title",
        required: true,
        allowOther: true,
        otherLabel: "Another title",
        options: [{ value: "mr", label: "Mr" }],
      },
      {
        key: "conditions",
        type: "checkboxes",
        label: "Conditions",
        required: true,
        allowOther: true,
        options: [{ value: "asthma", label: "Asthma" }],
      },
      { key: "optional", type: "radio", label: "Optional", allowOther: true, options: [{ value: "a", label: "A" }] },
    ]);
    const engine = new FormEngine(form);
    expect(engine.getFieldChoices(form.sections[0]!.fields[0]!)).toEqual([
      { value: "search", label: "Search" },
      { value: OTHER_CHOICE_VALUE, label: "Other" },
    ]);
    expect(engine.getFieldChoices(form.sections[0]!.fields[1]!).at(-1)).toEqual({
      value: OTHER_CHOICE_VALUE,
      label: "Another title",
    });

    engine.setValue("source", OTHER_CHOICE_VALUE);
    engine.setValue("title", OTHER_CHOICE_VALUE);
    engine.setValue("conditions", ["asthma", OTHER_CHOICE_VALUE]);
    engine.setValue("optional", OTHER_CHOICE_VALUE);
    let errors = Object.fromEntries(engine.validate().map((error) => [error.fieldKey, error.message]));
    expect(errors.source).toMatch(/Other/i);
    expect(errors.title).toMatch(/Another title/i);
    expect(errors.conditions).toMatch(/Other/i);
    expect(errors.optional).toBeUndefined();

    engine.setValue(otherFieldKey("source"), "A poster");
    engine.setValue(otherFieldKey("title"), "Mx");
    engine.setValue(otherFieldKey("conditions"), "Long Covid");
    expect(engine.validate()).toEqual([]);

    const summary = Object.fromEntries(engine.getSummary().map((row) => [row.key, row.value]));
    expect(summary.source).toBe("Other: A poster");
    expect(summary.title).toBe("Another title: Mx");
    expect(summary.conditions).toBe("Asthma, Other: Long Covid");

    const resolved = engine.getResolvedValues();
    expect(resolved.source).toBe("A poster");
    expect(resolved.title).toBe("Mx");
    expect(resolved.conditions).toEqual(["asthma", "Long Covid"]);
    expect(resolved.optional).toBe("Other");
    expect(Object.keys(resolved).some((key) => key.endsWith("__other"))).toBe(false);

    const payload = engine.buildPayload();
    expect(payload.values.source).toBe("A poster");
    expect(payload.values.conditions).toEqual(["asthma", "Long Covid"]);
    expect(JSON.stringify(payload.values)).not.toContain("__other");
    expect(payload.values).not.toHaveProperty(otherFieldKey("source"));
  });

  it("treats a single checkbox with allowOther as a checkbox group and clears required errors once selected", () => {
    const form = baseForm([
      {
        key: "singleOther",
        type: "checkbox",
        label: "Single with other",
        required: true,
        allowOther: true,
        options: [{ value: "only", label: "Only option" }],
      },
    ]);
    const engine = new FormEngine(form);
    expect(engine.getValue("singleOther")).toEqual([]);
    engine.setValue("singleOther", "only");
    expect(engine.getValue("singleOther")).toEqual(["only"]);
    engine.setValue("singleOther", [OTHER_CHOICE_VALUE]);
    expect(engine.validate().map((error) => error.fieldKey)).toEqual(["singleOther"]);
    engine.setValue(otherFieldKey("singleOther"), "Something else");
    expect(engine.validate()).toEqual([]);
    expect(engine.getResolvedValues().singleOther).toEqual(["Something else"]);
    expect(engine.getSummary()[0]?.value).toBe("Other: Something else");
  });
});

describe("allowOther conversion and export", () => {
  it("converts corpus forms 010, 015 and 020 with allowOther preserved", () => {
    const form010 = convertToForm(loadTree("form-010")).form;
    expect(allFields(form010).find((field) => field.key === "whatWasTheCallRe")?.allowOther).toBe(true);

    const form015 = convertToForm(loadTree("form-015")).form;
    const fields015 = allFields(form015);
    expect(fields015.find((field) => field.key === "Additional_health_conditions")?.allowOther).toBe(true);
    expect(fields015.find((field) => field.key === "gender")?.allowOther).toBe(true);

    const form020 = convertToForm(loadTree("form-020")).form;
    const title = allFields(form020).find((field) => field.key === "Title");
    expect(title?.type).toBe("select");
    expect(title?.allowOther).toBe(true);
  });

  it("preserves disabled choices and otherLabel on conversion and round-trip export", () => {
    const tree: FormTree = {
      root: {
        formName: "Choices",
        props: { id: "AF-Form-choices" },
        sections: [
          {
            name: "One",
            props: {},
            fields: [
              {
                type: "radio",
                props: {
                  dataName: "reason",
                  label: "Reason",
                  allowOther: true,
                  otherLabel: "Another reason",
                  listOfValues: [
                    { label: "Live", value: "live" },
                    { label: "Legacy", value: "legacy", disabled: true },
                  ],
                },
              },
            ],
          },
        ],
      },
      subforms: {},
    };
    const converted = convertToForm(tree).form;
    const reason = allFields(converted).find((field) => field.key === "reason")!;
    expect(reason.allowOther).toBe(true);
    expect(reason.otherLabel).toBe("Another reason");
    expect(reason.options).toEqual([
      { value: "live", label: "Live" },
      { value: "legacy", label: "Legacy", disabled: true },
    ]);

    const exported = exportToAchieveTree(converted);
    const exportedReason = findExportedField(exported, "reason")!;
    expect(exportedReason.props.allowOther).toBe(true);
    expect(exportedReason.props.otherLabel).toBe("Another reason");
    expect(exportedReason.props.listOfValues).toEqual([
      { label: "Live", value: "live" },
      { label: "Legacy", value: "legacy", disabled: true },
    ]);
  });

  it("copies disabled choices in the Achieve engine choice view", () => {
    const engine = new AchieveFormEngine({
      root: {
        formName: "Disabled",
        props: { id: "AF-Form-disabled" },
        sections: [
          {
            name: "One",
            props: {},
            fields: [
              {
                type: "radio",
                props: {
                  dataName: "reason",
                  label: "Reason",
                  listOfValues: [
                    { label: "Live", value: "live" },
                    { label: "Legacy", value: "legacy", disabled: true },
                  ],
                },
              },
            ],
          },
        ],
      },
      subforms: {},
    });
    const field = engine.getSnapshot().sections[0]!.fields[0]!;
    expect(field.choices).toEqual([
      { label: "Live", value: "live" },
      { label: "Legacy", value: "legacy", disabled: true },
    ]);
  });
});
