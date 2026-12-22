import manifestJson from "../../../corpus/manifest.json";
import neutralManifestJson from "../../../corpus/neutral/manifest.json";
import type { FormTree, NeutralForm } from "@crownforms/core";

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

export interface NeutralCorpusEntry {
  id: string;
  vendor: "achieveforms" | "goss" | "jadu" | "powerpages" | "crownforms";
  kind: string;
  name: string;
  title: string;
  raw: string;
  neutral: string;
  rawSha256: string;
  neutralSha256: string;
  sections: number;
  fields: number;
  inputFields: number;
  fieldsByType: Record<string, number>;
  formulas: number;
  formulaErrors: string[];
  issueCounts: Record<string, number>;
  issues: Array<{ severity: string; code: string; message: string; path?: string }>;
}

export interface NeutralCorpusManifest {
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
  entries: NeutralCorpusEntry[];
}

export const neutralManifest = neutralManifestJson as unknown as NeutralCorpusManifest;

/** URL slug for a neutral-format snapshot, e.g. `neutral:jadu-blue-badge`. */
export function neutralSlug(id: string): string {
  return `neutral:${id}`;
}

export function isNeutralSlug(slug: string): boolean {
  return slug.startsWith("neutral:");
}

export function neutralIdFromSlug(slug: string): string {
  return slug.slice("neutral:".length);
}

const neutralModules = import.meta.glob<NeutralForm>("../../../corpus/neutral/**/*.neutral.json", { import: "default" });

export async function loadNeutralCorpusForm(id: string): Promise<NeutralForm> {
  const entry = neutralManifest.entries.find((candidate) => candidate.id === id);
  if (!entry) throw new Error(`No neutral form named "${id}".`);
  const suffix = `/${entry.neutral}`;
  const match = Object.entries(neutralModules).find(([key]) => key.replaceAll("\\", "/").endsWith(suffix));
  if (!match) throw new Error(`Neutral snapshot "${entry.neutral}" is not bundled in this build.`);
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
