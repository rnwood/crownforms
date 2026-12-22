import type { AchieveForm, FormTree } from "@crownforms/core";
import { cloneTree } from "./designer-store";

/** Clone the tree and apply an in-place mutation to the root form or a loaded subform. */
export function updateFormInTree(
  prev: FormTree,
  formRef: string | null | undefined,
  updater: (form: AchieveForm) => void,
): FormTree {
  const next = cloneTree(prev);
  const form = formRef ? next.subforms[formRef] : next.root;
  if (!form) return prev;
  updater(form);
  return next;
}
