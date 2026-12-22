import { describe, expect, it } from "vitest";
import {
  FormEngine,
  evaluateCrownFormula,
  evaluateExpression,
  translateAchieveExpression,
  type FormDefinition,
} from "../src";

function groupForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "group-values",
    name: "group-values",
    title: "Group values",
    sections: [
      {
        id: "main",
        title: "Main",
        fields: [
          {
            key: "address",
            type: "group",
            label: "Address",
            children: [
              { key: "house", type: "text", label: "House" },
              { key: "postcode", type: "text", label: "Postcode" },
            ],
          },
          { key: "hasAddress", type: "calculated", label: "Has address", formula: "if(notEmpty(address), 'yes', 'no')" },
          { key: "addressJson", type: "calculated", label: "Address JSON", formula: "text(address)" },
        ],
      },
    ],
  };
}

describe("group/subform container values in Crown Expression", () => {
  it("treats an all-blank group as empty and a populated group as non-empty", () => {
    const engine = new FormEngine(groupForm());
    expect(engine.getValue("hasAddress")).toBe("no");

    expect(engine.setFieldValue("house", "10 Downing Street")).toBe(true);
    expect(engine.getValue("hasAddress")).toBe("yes");
    expect(engine.evaluateValue("address")).toEqual({ house: "10 Downing Street" });

    expect(engine.setFieldValue("postcode", "SW1A 2AA")).toBe(true);
    expect(engine.evaluateValue("address")).toEqual({ house: "10 Downing Street", postcode: "SW1A 2AA" });

    expect(engine.setFieldValue("house", "")).toBe(true);
    expect(engine.setFieldValue("postcode", "")).toBe(true);
    expect(engine.evaluateValue("address")).toEqual({});
    expect(engine.getValue("hasAddress")).toBe("no");
  });

  it("translates {Subform} isnt '' to notEmpty(Subform) and evaluates it", () => {
    const translated = translateAchieveExpression("{address} isnt ''");
    expect(translated.issues).toEqual([]);
    expect(translated.expression).toBe("notEmpty(address)");

    const blank = evaluateCrownFormula(translated.expression!, { resolve: () => ({}) });
    expect(blank).toBe(false);
    const filled = evaluateCrownFormula(translated.expression!, { resolve: () => ({ house: "1" }) });
    expect(filled).toBe(true);
  });
});

describe("display() and label() in FormEngine", () => {
  it("resolves the choice display text and field label from the field path", () => {
    const engine = new FormEngine({
      format: "crownforms/form",
      version: "1.0",
      id: "display-label",
      name: "display-label",
      title: "Display and label",
      sections: [
        {
          id: "main",
          title: "Main",
          fields: [
            {
              key: "status",
              type: "select",
              label: "Status",
              options: [
                { label: "Open case", value: "open" },
                { label: "Closed case", value: "closed" },
              ],
            },
            { key: "statusDisplay", type: "calculated", label: "Display", formula: "display(status)" },
            { key: "statusLabel", type: "calculated", label: "Label", formula: "label(status)" },
          ],
        },
      ],
    });
    expect(engine.setFieldValue("status", "closed")).toBe(true);
    expect(engine.getValue("statusDisplay")).toBe("Closed case");
    expect(engine.getValue("statusLabel")).toBe("Status");
  });
});

describe("date subtraction semantics", () => {
  it("returns milliseconds between two dates in both the AchieveForms and Crown evaluators", () => {
    const translated = translateAchieveExpression("{end} - {start}");
    expect(translated.issues).toEqual([]);
    const values: Record<string, unknown> = { start: "2026-12-20", end: "2026-12-22" };
    const crown = evaluateCrownFormula(translated.expression!, { resolve: (path) => values[path] });
    const achieve = evaluateExpression("{end} - {start}", {
      resolveToken: (path) => values[path],
    });
    expect(crown).toBe(2 * 86_400_000);
    expect(achieve).toBe(crown);
  });

  it("keeps numeric subtraction when both operands are numbers", () => {
    expect(evaluateCrownFormula("10 - 3", { resolve: () => undefined })).toBe(7);
    expect(evaluateCrownFormula("'10' - '3'", { resolve: () => undefined })).toBe(7);
  });
});
