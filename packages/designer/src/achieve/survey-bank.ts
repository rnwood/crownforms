import {
  FORM_FORMAT,
  FORM_VERSION,
  createFieldFromSurveyQuestionBankItem,
  exportToAchieveTreeWithIssues,
  toFieldIdentifier,
  uniqueFieldIdentifier,
  type AchieveSection,
  type FormDefinition,
  type FormField,
  type FormTree,
  type SurveyQuestionBankItem,
} from "@crownforms/core";

export interface SurveyBankTreeAppendResult {
  tree: FormTree;
  fieldKey: string;
  sectionIndex: number;
}

function collectDataNames(section: AchieveSection | undefined, used: Set<string>): void {
  for (const field of section?.fields ?? []) {
    const dataName = typeof field.props?.dataName === "string" ? field.props.dataName.trim() : "";
    if (dataName) used.add(dataName);
  }
}

/**
 * Append a concrete field instantiated from a survey question-bank item to a
 * designer form tree (defaults to the first section). The returned tree is a
 * clone; the input tree and bank item are not mutated.
 */
export function appendSurveyQuestionBankItemToTree(
  tree: FormTree,
  item: SurveyQuestionBankItem,
  options: { sectionIndex?: number; key?: string } = {},
): SurveyBankTreeAppendResult {
  if (!item || typeof item.id !== "string" || item.id.trim() === "" || typeof item.label !== "string" || item.label.trim() === "") {
    throw new Error("A question-bank item needs an id and label before it can be added to a form.");
  }
  const next = structuredClone(tree);
  const sections = next.root.sections ?? [];
  if (sections.length === 0) {
    sections.push({ name: item.label.trim() || "Survey", props: {}, fields: [] } as AchieveSection);
  }
  const sectionIndex = Math.max(0, Math.min(sections.length - 1, Math.floor(options.sectionIndex ?? 0)));
  const targetSection = sections[sectionIndex]!;
  const used = new Set<string>();
  for (const section of sections) collectDataNames(section, used);
  const rawKey = options.key?.trim() || item.key?.trim() || item.id.trim();
  const fieldKey = options.key?.trim()
    ? toFieldIdentifier(options.key, "survey_question")
    : uniqueFieldIdentifier(toFieldIdentifier(rawKey, "survey_question"), used, "survey_question");
  const field: FormField = createFieldFromSurveyQuestionBankItem(item, { key: fieldKey });
  const temporaryForm: FormDefinition = {
    format: FORM_FORMAT,
    version: FORM_VERSION,
    id: "survey-bank-item",
    name: "survey-bank-item",
    title: "Survey bank item",
    sections: [{ id: "survey", title: "Survey", fields: [field] }],
  };
  const exported = exportToAchieveTreeWithIssues(temporaryForm);
  const treeField = exported.tree.root.sections[0]?.fields[0];
  if (!treeField) throw new Error(`Could not convert question-bank item "${item.id}" into a form field.`);
  treeField.props = { ...(treeField.props ?? {}), dataName: fieldKey };
  const randomId =
    typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
  treeField.id = `AF-Field-${randomId}`;
  targetSection.fields = [...(targetSection.fields ?? []), treeField];
  next.root.sections = sections;
  return { tree: next, fieldKey, sectionIndex };
}
