import { describe, expect, it } from "vitest";
import {
  AchieveFormEngine,
  convertToForm,
  exportToAchieveTreeWithIssues,
  FormEngine,
  type FormDefinition,
  type FormTree,
} from "../src";

function numberForm(validation: NonNullable<FormDefinition["sections"][number]["fields"][number]["validation"]>): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "bounds",
    name: "bounds",
    title: "Bounds",
    sections: [
      {
        id: "main",
        title: "Main",
        fields: [
          { key: "limit", type: "number", label: "Limit", defaultValue: 5 },
          { key: "amount", type: "number", label: "Amount", validation },
        ],
      },
    ],
  };
}

function achieveTree(props: Record<string, unknown>): FormTree {
  return {
    root: {
      formName: "Bounds",
      props: { id: "AF-Form-bounds" },
      sections: [
        {
          name: "Main",
          props: { label: "Main" },
          fields: [
            { type: "number", props: { dataName: "limit", label: "Limit", defaultValue: 5 } },
            {
              type: "number",
              props: {
                dataName: "amount",
                label: "Amount",
                minimumValueMessage: "Too small",
                ...props,
              },
            },
          ],
        },
      ],
    },
    subforms: {},
  };
}

describe("static and fx property values", () => {
  it("evaluates common-format validation expression bounds but keeps static bounds literal", () => {
    const expression = new FormEngine(numberForm({ minExpression: "limit * 2" }));
    expression.setValue("amount", 8);
    expect(expression.validate().map((item) => item.message)).toContain("Enter a value of 10 or more");

    const staticBound = new FormEngine(numberForm({ min: "limit * 2" }));
    staticBound.setValue("amount", 0);
    // A static non-numeric value is not treated as an expression.
    expect(staticBound.validate()).toEqual([]);
  });

  it("converts Achieve bounds and defaults according to fx metadata", () => {
    const expressionTree = achieveTree({
      minimumValue: "{limit} * 2",
      crownExpressionProps: ["minimumValue"],
    });
    const convertedExpression = convertToForm(structuredClone(expressionTree)).form;
    expect(convertedExpression.sections[0]!.fields[1]!.validation?.minExpression).toBe("limit * 2");

    const staticTree = achieveTree({ minimumValue: "{limit} * 2", crownExpressionProps: [] });
    const convertedStatic = convertToForm(structuredClone(staticTree)).form;
    expect(convertedStatic.sections[0]!.fields[1]!.validation?.minExpression).toBeUndefined();
    expect(convertedStatic.sections[0]!.fields[1]!.validation?.min).toBe("{limit} * 2");

    const exported = exportToAchieveTreeWithIssues(convertedExpression).tree;
    const exportedField = exported.root.sections[0]!.fields[1]!;
    expect(exportedField.props.minimumValue).toBe("({limit}) * (2)");
    expect(exportedField.props.crownExpressionProps).toContain("minimumValue");
  });

  it("evaluates Achieve bounds only when marked fx, preserving legacy heuristic when metadata is absent", () => {
    const expressionEngine = new AchieveFormEngine(
      achieveTree({ minimumValue: "{limit} * 2", crownExpressionProps: ["minimumValue"] }),
    );
    expressionEngine.setValues({ amount: 8 });
    expect(expressionEngine.validateAll().some((error) => error.message === "Too small")).toBe(true);

    const staticEngine = new AchieveFormEngine(
      achieveTree({ minimumValue: "{limit} * 2", crownExpressionProps: [] }),
    );
    staticEngine.setValues({ amount: 0 });
    expect(staticEngine.validateAll().some((error) => error.message === "Too small")).toBe(false);

    // Legacy forms without metadata keep the previous looks-like-expression behaviour.
    const legacyEngine = new AchieveFormEngine(achieveTree({ minimumValue: "{limit} * 2" }));
    legacyEngine.setValues({ amount: 8 });
    expect(legacyEngine.validateAll().some((error) => error.message === "Too small")).toBe(true);
  });

  it("supports fx conditional summary and section message expressions", () => {
    const summaryTree = achieveTree({
      summaryField: "{amount} > 5",
      crownExpressionProps: ["summaryField"],
    });
    const convertedSummary = convertToForm(structuredClone(summaryTree)).form;
    expect(convertedSummary.sections[0]!.fields[1]!.summaryExpression).toBe("amount > 5");
    expect(convertedSummary.sections[0]!.fields[1]!.summary).toBeUndefined();

    const exportedSummary = exportToAchieveTreeWithIssues(convertedSummary).tree;
    const exportedSummaryField = exportedSummary.root.sections[0]!.fields[1]!;
    expect(exportedSummaryField.props.summaryField).toBe("({amount}) > (5)");
    expect(exportedSummaryField.props.crownExpressionProps).toContain("summaryField");

    const commonSummary = new FormEngine(convertedSummary);
    commonSummary.setValue("amount", 10);
    expect(commonSummary.getSummary().some((row) => row.label === "Amount")).toBe(true);
    commonSummary.setValue("amount", 1);
    expect(commonSummary.getSummary().some((row) => row.label === "Amount")).toBe(false);

    const achieveSummaryEngine = new AchieveFormEngine(
      achieveTree({ summaryField: "{amount} > 5", crownExpressionProps: ["summaryField"] }),
    );
    achieveSummaryEngine.setValues({ amount: 10 });
    expect(achieveSummaryEngine.getSnapshot().summary.some((row) => row.label === "Amount")).toBe(true);
    achieveSummaryEngine.setValues({ amount: 1 });
    expect(achieveSummaryEngine.getSnapshot().summary.some((row) => row.label === "Amount")).toBe(false);

    const sectionForm: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "section-message",
      name: "Section message",
      sections: [
        {
          id: "main",
          title: "Main",
          validation: "false",
          validationMessageExpression: "'Custom section error'",
          fields: [{ key: "name", type: "text", label: "Name" }],
        },
      ],
    };
    const sectionEngine = new FormEngine(sectionForm);
    expect(sectionEngine.validate().some((error) => error.message === "Custom section error")).toBe(true);

    const sectionTree: FormTree = {
      root: {
        formName: "Section message",
        props: { id: "AF-Form-section-message" },
        sections: [
          {
            name: "Main",
            props: {
              validation: "false",
              validationMessage: "'Custom section error'",
              crownExpressionProps: ["validationMessage"],
            },
            fields: [{ type: "number", props: { dataName: "amount", label: "Amount" } }],
          },
        ],
      },
      subforms: {},
    };
    const convertedSection = convertToForm(structuredClone(sectionTree)).form;
    expect(convertedSection.sections[0]!.validationMessageExpression).toBe("'Custom section error'");
    expect(convertedSection.sections[0]!.validationMessage).toBeUndefined();
    const exportedSection = exportToAchieveTreeWithIssues(convertedSection).tree.root.sections[0]!;
    expect(exportedSection.props.validationMessage).toBe("'Custom section error'");
    expect(exportedSection.props.crownExpressionProps).toContain("validationMessage");
  });

  it("keeps static default values literal", () => {
    const tree: FormTree = {
      root: {
        formName: "Defaults",
        props: { id: "AF-Form-defaults" },
        sections: [
          {
            name: "Main",
            props: {},
            fields: [
              { type: "text", props: { dataName: "other", label: "Other", defaultValue: "hello" } },
              {
                type: "text",
                props: { dataName: "literal", label: "Literal", defaultType: "specific", defaultValue: "{other}" },
              },
              {
                type: "text",
                props: {
                  dataName: "computed",
                  label: "Computed",
                  defaultType: "expression",
                  defaultValue: "{other}",
                },
              },
            ],
          },
        ],
      },
      subforms: {},
    };
    const engine = new AchieveFormEngine(tree);
    expect(engine.getSnapshot().values.literal).toBe("{other}");
    expect(engine.getSnapshot().values.computed).toBe("hello");
  });
});
