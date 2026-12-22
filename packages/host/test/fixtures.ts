import type { FormDefinition } from "@crownforms/core";

export function sampleForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "benefits",
    name: "benefits",
    title: "Benefits application",
    description: "Apply for a benefit.",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [
          { key: "name", type: "text", label: "Name", required: true },
          { key: "amount", type: "number", label: "Amount", defaultValue: "10" },
          { key: "newsletter", type: "checkbox", label: "Newsletter" },
          {
            key: "extra",
            type: "text",
            label: "Extra details",
            visibleWhen: "newsletter == true",
          },
          { key: "total", type: "calculated", label: "Total", formula: "number(amount) * 2" },
          { key: "secret", type: "hidden", label: "Secret", hidden: true, defaultValue: "hidden-value" },
        ],
      },
      {
        id: "confirm",
        title: "Confirm",
        fields: [{ key: "agree", type: "checkbox", label: "I agree", required: true }],
      },
    ],
    flow: {
      start: "step-details",
      stages: [
        { id: "step-details", title: "Details", type: "form", sectionId: "details", next: "step-confirm" },
        { id: "step-confirm", title: "Confirm", type: "form", sectionId: "confirm", next: "done" },
        {
          id: "done",
          title: "Done",
          type: "confirmation",
          actions: [
            { id: "notify", type: "email", title: "Notify team", config: { to: "team@example.gov.uk" } },
          ],
        },
      ],
    },
  };
}
