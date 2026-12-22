import type { FormTree } from "../../../achieve/types";
import type { FormAction, FormDefinition, FormFlow, FormSection, FormStage } from "../../model/types";

export function buildAchieveFlow(sections: FormSection[], root: FormTree["root"], form: FormDefinition): FormFlow {
  const actions: FormAction[] = [];
  const submission = root.props?.submission;
  if (submission && typeof submission === "object") {
    if (typeof submission.message === "string" && submission.message.trim() !== "") {
      actions.push({ id: "achieve-message", type: "message", title: "Show confirmation message", config: { message: submission.message } });
    }
    if (typeof submission.api === "string" && submission.api.trim() !== "") {
      actions.push({ id: "achieve-api", type: "integration", title: "Submit via API", config: { api: submission.api } });
    }
    if (typeof submission.redirect === "string" && submission.redirect.trim() !== "") {
      actions.push({ id: "achieve-redirect", type: "redirect", title: "Redirect after submission", config: { url: submission.redirect } });
    }
  }
  if (Array.isArray(root.props?.integrations)) {
    root.props.integrations.forEach((integration, index) => {
      actions.push({
        id: `achieve-integration-${integration.id ?? index + 1}`,
        type: "integration",
        title: integration.id ? `Integration ${integration.id}` : `Integration ${index + 1}`,
        config: integration as Record<string, unknown>,
      });
    });
  }
  if (root.props?.save && typeof root.props.save === "object") {
    actions.push({ id: "achieve-save", type: "save", title: "Save draft / submission data", config: root.props.save as Record<string, unknown> });
  }
  const stages: FormStage[] = sections.map((section, index) => ({
    id: `stage-${section.id}`,
    title: section.title,
    type: "form",
    sectionId: section.id,
    next: index < sections.length - 1 ? `stage-${sections[index + 1]!.id}` : "confirmation",
    layout: { x: 80 + index * 280, y: 120 },
    config: { source: "achieveforms", sectionId: section.id },
  }));
  stages.push({
    id: "confirmation",
    title: "Confirmation",
    type: "confirmation",
    next: null,
    actions,
    layout: { x: 80 + stages.length * 280, y: 120 },
  });
  return {
    id: `${form.id}-flow`,
    name: `${form.title ?? form.name} flow`,
    start: stages[0]!.id,
    stages,
    metadata: { sourceVendor: "achieveforms" },
  };
}
