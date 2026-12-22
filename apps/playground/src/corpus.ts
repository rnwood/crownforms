import manifestJson from "../../../corpus/manifest.json";
import formManifestJson from "../../../corpus/converted/manifest.json";
import type { FormTree, FormDefinition } from "@crownforms/core";

export interface CorpusForm {
  slug: string;
  formName: string;
  stageName: string | null;
  processName: string | null;
  sourceUrl: string;
  retrievedAt: string;
  sha256: string;
  bytes: number;
  rootSections: number;
  models: number;
  subforms: number;
  sections: number;
  fields: number;
  fieldTypes: Record<string, number>;
}

export interface CorpusManifest {
  schemaVersion: number;
  generatedAt: string;
  totals: {
    rootForms: number;
    subforms: number;
    models: number;
    sections: number;
    fields: number;
    byFieldType: Record<string, number>;
  };
  forms: CorpusForm[];
}

export const manifest = manifestJson as unknown as CorpusManifest;

export interface FormCorpusEntry {
  id: string;
  vendor: "achieveforms" | "goss" | "jadu" | "powerpages" | "crownforms";
  kind: string;
  name: string;
  title: string;
  raw: string;
  form: string;
  rawSha256: string;
  formSha256: string;
  sections: number;
  fields: number;
  inputFields: number;
  fieldsByType: Record<string, number>;
  formulas: number;
  formulaErrors: string[];
  issueCounts: Record<string, number>;
  issues: Array<{ severity: string; code: string; message: string; path?: string }>;
}

export interface FormCorpusManifest {
  schemaVersion: number;
  format: string;
  version: string;
  generatedAt: string;
  totals: {
    forms: number;
    byVendor: Record<string, number>;
    sections: number;
    fields: number;
    inputFields: number;
    formulas: number;
    stages: number;
    actions: number;
    formulaErrors: number;
    issues: number;
  };
  entries: FormCorpusEntry[];
}

export const formManifest = formManifestJson as unknown as FormCorpusManifest;

/** URL slug for a form-format snapshot, e.g. `form:jadu-blue-badge`. */
export function formSlug(id: string): string {
  return `form:${id}`;
}

export function isFormSlug(slug: string): boolean {
  return slug.startsWith("form:");
}

export function formIdFromSlug(slug: string): string {
  return slug.slice("form:".length);
}

const formModules = import.meta.glob<FormDefinition>("../../../corpus/converted/**/*.form.json", { import: "default" });

export async function loadForm(id: string): Promise<FormDefinition> {
  const entry = formManifest.entries.find((candidate) => candidate.id === id);
  if (!entry) throw new Error(`No converted form named "${id}".`);
  const suffix = `/${entry.form}`;
  const match = Object.entries(formModules).find(([key]) => key.replaceAll("\\", "/").endsWith(suffix));
  if (!match) throw new Error(`Converted snapshot "${entry.form}" is not bundled in this build.`);
  return match[1]();
}

export const VENDOR_LABELS: Record<string, string> = {
  achieveforms: "AchieveForms",
  goss: "GOSS iCM",
  jadu: "Jadu XFP",
  powerpages: "Power Pages",
  crownforms: "CrownForms format",
};

const modules = import.meta.glob<FormTree>("../../../corpus/forms/*.tree.json", { import: "default" });

export async function loadCorpusTree(slug: string): Promise<FormTree> {
  const suffix = `/forms/${slug}.tree.json`;
  const entry = Object.entries(modules).find(([key]) => key.replaceAll("\\", "/").endsWith(suffix));
  if (!entry) throw new Error(`No corpus form named "${slug}".`);
  return entry[1]();
}

export interface RemoteFormResult {
  tree: FormTree;
  warnings: string[];
  provenance: {
    sourceUrl: string;
    resolvedUrl: string;
    apiOrigin: string;
    product: string;
    retrievedAt: string;
    formUri: string;
    metadata: Record<string, string | undefined>;
  };
}

export async function loadRemoteForm(url: string): Promise<RemoteFormResult> {
  const response = await fetch(`/api/resolve-public?url=${encodeURIComponent(url)}`, {
    headers: { accept: "application/json" },
  });
  const body = (await response.json()) as
    | { root: FormTree["root"]; subforms: FormTree["subforms"]; warnings?: string[]; provenance: RemoteFormResult["provenance"]; error?: undefined }
    | { error: string };
  if (!response.ok || "error" in body) {
    throw new Error("error" in body ? body.error : `Request failed with HTTP ${response.status}.`);
  }
  return {
    tree: { root: body.root, subforms: body.subforms },
    warnings: body.warnings ?? [],
    provenance: body.provenance,
  };
}

export function hostLabel(sourceUrl: string): string {
  try {
    return new URL(sourceUrl).hostname.replace(/^www\./, "");
  } catch {
    return sourceUrl;
  }
}

export function countConditions(tree: FormTree): number {
  // Quick client-side count of the conditional expressions users care about.
  let count = 0;
  for (const model of [tree.root, ...Object.values(tree.subforms)]) {
    for (const section of model.sections ?? []) {
      if (section.props?.displayCondition?.trim()) count += 1;
      if (section.props?.validation?.trim()) count += 1;
      for (const field of section.fields ?? []) {
        for (const key of ["displayCondition", "mandatoryCondition", "readonlyCondition", "validationCondition"] as const) {
          if (field.props?.[key]?.trim()) count += 1;
        }
      }
    }
  }
  return count;
}
