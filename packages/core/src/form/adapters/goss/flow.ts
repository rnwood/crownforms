import type { FormAction, FormDefinition, FormFlow, FormStage } from "../../model/types";
import { propValue, stringValue, type GossActions, type GossPage } from "./model";

export function buildGossFlow(
  pages: GossPage[],
  pageSectionIds: Map<GossPage, string>,
  actions: GossActions,
  form: FormDefinition,
): FormFlow {
  const flowActions: FormAction[] = [];
  actions.messages.forEach((message, index) => {
    flowActions.push({ id: `goss-message-${index + 1}`, type: "message", title: "Show confirmation message", config: { message } });
  });
  actions.emails.forEach((email, index) => {
    flowActions.push({
      id: `goss-email-${index + 1}`,
      type: "email",
      title: `Send email${typeof email.to === "string" && email.to ? ` to ${email.to}` : ""}`,
      config: email,
    });
  });
  actions.skipped
    .filter((entry) => (entry.type ?? "").startsWith("ACTION") && entry.type !== "ACTIONMESSAGE" && entry.type !== "ACTIONEMAIL")
    .forEach((entry, index) => {
      const type = entry.type === "ACTIONDATABASE" ? "database" : "custom";
      flowActions.push({
        id: `goss-${type}-${index + 1}`,
        type,
        title: entry.type,
        config: { name: entry.name, properties: entry.raw.PROPERTIES?.["CLASS"]?.VALUE, rawType: entry.type },
      });
    });
  const stages: FormStage[] = [];
  const pageStages: Array<{ page: GossPage; stageId: string; sectionId: string }> = [];
  for (const page of pages) {
    const sectionId = pageSectionIds.get(page);
    if (!sectionId) continue;
    const title = stringValue(propValue(page.PROPERTIES, "TITLE")) ?? stringValue(page.NAME) ?? sectionId;
    pageStages.push({ page, stageId: `page-${sectionId}`, sectionId });
  }
  pageStages.forEach((entry, index) => {
    stages.push({
      id: entry.stageId,
      title: stringValue(propValue(entry.page.PROPERTIES, "TITLE")) ?? entry.page.NAME ?? entry.sectionId,
      type: "form",
      sectionId: entry.sectionId,
      next: index < pageStages.length - 1 ? pageStages[index + 1]!.stageId : "confirmation",
      layout: { x: 80 + index * 280, y: 120 },
      extensions: { goss: { pageId: entry.page.ID, pageName: entry.page.NAME } },
    });
  });
  stages.push({
    id: "confirmation",
    title: "Confirmation",
    type: "confirmation",
    next: null,
    actions: flowActions,
    layout: { x: 80 + pageStages.length * 280, y: 120 },
  });
  return {
    id: `${form.id}-flow`,
    name: `${form.title ?? form.name} flow`,
    start: pageStages[0]?.stageId ?? "confirmation",
    stages,
    metadata: { sourceVendor: "goss" },
  };
}
