import type { AchieveForm, FormTree } from "@crownforms/core";

/** Parse an exported CrownForms tree or a raw Service Designer definition from JSON text. */
export function parseImportedTree(text: string, fileName: string): FormTree {
  const parsed = JSON.parse(text) as Partial<FormTree> &
    Partial<AchieveForm> & { root?: AchieveForm; subforms?: Record<string, AchieveForm> };
  let imported: FormTree;
  if (parsed.root && typeof parsed.root === "object" && Array.isArray(parsed.root.sections)) {
    imported = { root: parsed.root, subforms: parsed.subforms && typeof parsed.subforms === "object" ? parsed.subforms : {} };
  } else if (Array.isArray(parsed.sections) && typeof parsed.formName === "string") {
    imported = { root: parsed as AchieveForm, subforms: parsed.subforms ?? {} };
  } else {
    throw new Error(
      "The JSON file must be a CrownForms tree ({ root, subforms }) or a Service Designer definition with formName and sections.",
    );
  }
  const name = imported.root.formName || fileName.replace(/\.json$/i, "");
  return { ...imported, root: { ...imported.root, formName: name } };
}

/** Download the tree as a JSON definition and return the suggested file name. */
export function downloadTreeJson(tree: FormTree): string {
  const blob = new Blob([JSON.stringify(tree, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${(tree.root.formName || "crownforms-definition").replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.achieve.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  return anchor.download;
}
