import type { FormTree } from "@crownforms/core";
import { cloneTree, createBlankTree, getDraft, newAchieveId, saveDraft, type StoredDraft } from "./designer-store";

/** Persist the current working tree as a local draft, reusing an existing draft id when present. */
export function saveWorkingDraft(input: { draftId: string | null; slug: string; tree: FormTree }): { id: string; draft: StoredDraft } {
  const now = new Date().toISOString();
  const existing = input.draftId ? getDraft(input.draftId) : null;
  const id = input.draftId ?? newAchieveId("AF-Form");
  const draft: StoredDraft = {
    id,
    name: input.tree.root.formName || "Untitled form",
    sourceSlug: existing?.sourceSlug ?? (input.draftId ? undefined : input.slug),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    tree: cloneTree(input.tree),
  };
  saveDraft(draft);
  return { id, draft };
}

/** Create and store a blank form definition as a new local draft. */
export function createNewFormDraft(name: string, description: string): string {
  const blank = createBlankTree(name, description);
  const id = newAchieveId("AF-Form");
  const now = new Date().toISOString();
  saveDraft({ id, name, createdAt: now, updatedAt: now, tree: blank });
  return id;
}
