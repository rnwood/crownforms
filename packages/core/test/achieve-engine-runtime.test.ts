import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AchieveFormEngine, type FormTree } from "../src";

const CORPUS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../corpus");

function loadTree(file: string): FormTree {
  return JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, file), "utf8")) as FormTree;
}

function findField(tree: FormTree, dataName: string) {
  const forms = [tree.root, ...Object.values(tree.subforms ?? {})];
  for (const form of forms) {
    for (const section of form.sections ?? []) {
      for (const field of section.fields ?? []) {
        if (field.props?.dataName === dataName) return field;
      }
    }
  }
  return undefined;
}

describe("AchieveForms reactive expression defaults", () => {
  it("updates form-001 Telephone_Number when dependent numbers change", () => {
    const engine = new AchieveFormEngine(loadTree("forms/form-001.tree.json"), { now: "2026-12-22T10:30:45Z" });
    expect(engine.getValue("Telephone_Number")).toBe("");

    engine.setValue("Mobile_Number", "07700 900123");
    expect(engine.getValue("Telephone_Number")).toBe("07700 900123");

    engine.setValue("Mobile_Number", "");
    engine.setValue("Phone_Number", "01234 567890");
    expect(engine.getValue("Telephone_Number")).toBe("01234 567890");

    engine.setValue("Phone_Number", "");
    engine.setValues({ Alternative_Number: "01987 654321" });
    expect(engine.getValue("Telephone_Number")).toBe("01987 654321");

    // A value explicitly edited by the user is not overwritten by the default.
    engine.setValue("Telephone_Number", "Manual override");
    engine.setValue("Alternative_Number", "01111 111111");
    expect(engine.getValue("Telephone_Number")).toBe("Manual override");
  });

  it("updates form-019 sleepingDays and totalAmountRequested when dependencies change", () => {
    const engine = new AchieveFormEngine(loadTree("forms/form-019.tree.json"), { now: "2026-12-22T10:30:45Z" });

    engine.setValue("appStatus", "Currently rough sleeping");
    engine.setValue("startSleepingDate", "2026-12-20");
    expect(engine.getValue("sleepingDays")).toBe(2);

    engine.setValue("startSleepingDate", "2026-12-15");
    expect(engine.getValue("sleepingDays")).toBe(7);

    engine.setValue("fundingItems#1/costOfThis", 100);
    expect(engine.getValue("totalAmountRequested")).toBe(100);

    const secondId = engine.addInstance("fundingItems");
    expect(secondId).toBeTruthy();
    engine.setValue(`fundingItems#${secondId}/costOfThis`, 50);
    expect(engine.getValue("totalAmountRequested")).toBe(150);

    expect(engine.removeInstance("fundingItems", secondId!)).toBe(true);
    expect(engine.getValue("totalAmountRequested")).toBe(100);
  });

  it("uses the rendered group/radio ids as validation error targets", () => {
    const tree: FormTree = {
      root: {
        formName: "Targets",
        props: { id: "AF-Form-targets" } as FormTree["root"]["props"],
        sections: [
          {
            name: "One",
            props: {} as NonNullable<FormTree["root"]["sections"][number]["props"]>,
            fields: [
              { type: "radio", props: { dataName: "single", label: "Single", mandatory: true, listOfValues: [{ label: "Yes", value: "yes" }] } },
              { type: "subform", props: { dataName: "items", label: "Items", formId: "AF-Form-missing" } },
            ] as never,
          },
        ],
      },
      subforms: {},
    };
    const engine = new AchieveFormEngine(tree, { now: "2026-12-22T12:00:00Z" });
    const errors = engine.validateAll();
    expect(errors.find((error) => error.key === "single")?.targetId).toBe("cf-single-1");
    expect(errors.find((error) => error.key === "items")?.targetId).toBe("cf-items-group");
  });

  it("keeps form-019 expression dependencies intact when the corpus tree has matching fields", () => {
    const tree = loadTree("forms/form-019.tree.json");
    expect(findField(tree, "sleepingDays")?.props.defaultValue).toContain("datediff(d,{today}");
    expect(findField(tree, "totalAmountRequested")?.props.defaultValue).toContain("sum({fundingItems/costOfThis})");
  });
});
