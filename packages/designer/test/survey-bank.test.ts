import { describe, expect, it } from "vitest";
import { convertToForm, type FormDefinition, type FormTree } from "@crownforms/core";
import {
  appendSurveyQuestionBankItemToTree,
  collectTreeExportIssues,
  reconcilePublishedDefinition,
} from "../src";

function blankTree(props: Record<string, unknown> = {}): FormTree {
  return {
    root: {
      formName: "Survey form",
      props: { ...props },
      sections: [
        {
          name: "Questions",
          props: {},
          fields: [
            { type: "text", props: { label: "Name", dataName: "name" } },
          ],
        },
      ],
    },
    subforms: {},
  } as FormTree;
}

describe("survey question-bank authoring helpers", () => {
  it("appends a concrete form field from a question-bank item with options/validation and unique keys", () => {
    const tree = blankTree();
    const item = {
      id: "satisfaction-bank",
      label: "How satisfied are you?",
      type: "radio" as const,
      required: true,
      hint: "Choose one",
      options: [
        { label: "Poor", value: "poor" },
        { label: "Great", value: "great" },
      ],
      validation: { maxSelected: 1 },
    };
    const first = appendSurveyQuestionBankItemToTree(tree, item);
    expect(first.fieldKey).toBe("satisfaction_bank");
    expect(tree.root.sections[0]!.fields).toHaveLength(1);
    expect(first.tree.root.sections[0]!.fields).toHaveLength(2);
    const parsed = convertToForm(structuredClone(first.tree)).form;
    const field = parsed.sections[0]!.fields.find((candidate) => candidate.key === "satisfaction_bank");
    expect(field).toMatchObject({
      key: "satisfaction_bank",
      type: "radio",
      label: "How satisfied are you?",
      hint: "Choose one",
      required: true,
      options: [
        { label: "Poor", value: "poor" },
        { label: "Great", value: "great" },
      ],
    });
    const second = appendSurveyQuestionBankItemToTree(first.tree, item);
    expect(second.fieldKey).toBe("satisfaction_bank_2");
    expect(second.tree.root.sections[0]!.fields).toHaveLength(3);

    const emptyTree = { root: { formName: "No sections", props: {}, sections: [] }, subforms: {} } as FormTree;
    const created = appendSurveyQuestionBankItemToTree(emptyTree, {
      id: "nps",
      label: "Recommend us?",
      type: "range",
      range: { min: 0, max: 10, step: 1 },
    });
    expect(created.tree.root.sections).toHaveLength(1);
    expect(created.tree.root.sections[0]!.name).toBe("Recommend us?");
    expect(() => appendSurveyQuestionBankItemToTree(tree, { id: "", label: "Bad", type: "text" })).toThrow(/id and label/i);
    expect(() => appendSurveyQuestionBankItemToTree(tree, { id: "bad", label: "", type: "text" })).toThrow(/id and label/i);
  });

  it("reports survey configuration warnings through designer export issues", () => {
    const tree = blankTree({
      crownFormsSurvey: {
        quotas: [
          { id: "households", fieldKey: "name", value: "Ada", limit: 10, weightField: "notAField" },
          { id: "bad", operator: "all", limit: 5, weight: 0 },
        ],
      },
    });
    const codes = collectTreeExportIssues(tree).map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining(["survey-quota-weight-field-missing", "survey-quota-invalid-weight"]),
    );
  });

  it("preserves updated survey config on publish while retaining unrelated original extensions", () => {
    const original: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "survey-form",
      name: "Survey form",
      title: "Survey form",
      sections: [{ id: "questions", title: "Questions", fields: [{ key: "name", type: "text", label: "Name" }] }],
      metadata: {
        extensions: {
          survey: { quotas: [{ id: "old", operator: "all", limit: 1 }] },
          customExtension: { keep: true },
        },
      },
    };
    const tree = blankTree({
      crownFormsSurvey: {
        questionBank: [{ id: "nps", label: "Recommend us?", type: "range", range: { min: 0, max: 10, step: 1 } }],
        quotas: [
          {
            id: "households",
            label: "Household capacity",
            fieldKey: "name",
            value: "Ada",
            limit: 10,
            weightField: "name",
          },
        ],
      },
    });
    const converted = convertToForm(structuredClone(tree)).form;
    expect((converted.metadata?.extensions?.survey as Record<string, unknown>)?.quotas).toHaveLength(1);
    const reconciled = reconcilePublishedDefinition(original, converted, "survey-form", tree);
    const extensions = reconciled.metadata?.extensions as Record<string, any>;
    expect(extensions.customExtension).toEqual({ keep: true });
    expect(extensions.survey.questionBank).toHaveLength(1);
    expect(extensions.survey.quotas[0]).toMatchObject({
      id: "households",
      limit: 10,
      weightField: "name",
    });
    expect(extensions.survey.quotas.some((quota: { id: string }) => quota.id === "old")).toBe(false);
  });
});
