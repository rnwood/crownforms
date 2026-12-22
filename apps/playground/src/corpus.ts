import manifestJson from "../../../corpus/manifest.json";
import type { FormTree } from "@crownforms/core";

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
