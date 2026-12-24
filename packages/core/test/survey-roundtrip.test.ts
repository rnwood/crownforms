import { describe, expect, it } from "vitest";
import {
  convertToForm,
  exportToAchieveTreeWithIssues,
  withSurveyCapabilityConfig,
  type FormDefinition,
} from "../src";

function surveyForm(): FormDefinition {
  return withSurveyCapabilityConfig(
    {
      format: "crownforms/form",
      version: "1.0",
      id: "survey-roundtrip",
      name: "survey-roundtrip",
      title: "Survey roundtrip",
      sections: [
        {
          id: "questions",
          title: "Questions",
          fields: [
            { key: "service", type: "radio", label: "Service", options: [{ label: "Bins", value: "bins" }] },
            { key: "households", type: "number", label: "Households" },
          ],
        },
      ],
    },
    {
      questionBank: [
        {
          id: "satisfaction",
          label: "How satisfied are you?",
          type: "radio",
          options: [{ label: "Poor", value: "poor" }, { label: "Great", value: "great" }],
        },
      ],
      quotas: [
        {
          id: "households",
          label: "Household capacity",
          fieldKey: "service",
          value: "bins",
          limit: 10,
          weightField: "households",
          message: "Households quota full.",
        },
      ],
    },
  );
}

describe("survey configuration tree roundtrip", () => {
  it("embeds survey settings in Service Designer root props and restores them on re-import", () => {
    const form = surveyForm();
    const exported = exportToAchieveTreeWithIssues(form);
    const props = exported.tree.root.props as Record<string, unknown>;
    expect(props.crownFormsSurvey).toEqual(form.metadata?.extensions?.survey);
    expect(props.crownFormsSurvey).toMatchObject({
      questionBank: [{ id: "satisfaction", label: "How satisfied are you?" }],
      quotas: [{ id: "households", limit: 10, weightField: "households" }],
    });

    const roundTripped = convertToForm(JSON.parse(JSON.stringify(exported.tree)) as unknown, {
      format: "achieveforms",
    });
    expect(roundTripped.form.metadata?.extensions?.survey).toEqual(form.metadata?.extensions?.survey);
    expect(roundTripped.form.sections[0]?.fields.map((field) => field.key)).toEqual(["service", "households"]);
  });

  it("updates survey config when re-exporting a form with a modified embedded configuration", () => {
    const form = surveyForm();
    const initial = exportToAchieveTreeWithIssues(form);
    const tree = JSON.parse(JSON.stringify(initial.tree)) as Record<string, any>;
    tree.root.props.crownFormsSurvey = {
      ...tree.root.props.crownFormsSurvey,
      quotas: [
        {
          id: "weighted-static",
          fieldKey: "service",
          value: "bins",
          operator: "equals",
          limit: 8,
          weight: 2,
        },
      ],
    };
    const converted = convertToForm(tree, { format: "achieveforms" });
    const survey = converted.form.metadata?.extensions?.survey as Record<string, any>;
    expect(survey.quotas).toEqual([
      { id: "weighted-static", fieldKey: "service", value: "bins", operator: "equals", limit: 8, weight: 2 },
    ]);
    const reExported = exportToAchieveTreeWithIssues(converted.form);
    expect((reExported.tree.root.props as Record<string, unknown>).crownFormsSurvey).toEqual(survey);
  });
});
