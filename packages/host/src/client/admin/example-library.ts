import type { FormDefinition, FormTree } from "@crownforms/core";
import type { CorpusManifest, FormCorpusManifest } from "../../examples-types";
import { adminApi } from "../api";

export interface ExampleLibrary {
  manifest: CorpusManifest;
  formManifest: FormCorpusManifest;
}

export interface ResolvedPublicExample {
  root: FormTree["root"];
  subforms: FormTree["subforms"];
  warnings?: string[];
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

export const EXAMPLE_VENDOR_LABELS: Record<string, string> = {
  achieveforms: "Service Designer",
  goss: "GOSS iCM",
  jadu: "Jadu XFP",
  powerpages: "Power Pages",
  crownforms: "CrownForms format",
};

export function loadExampleLibrary(basePath: string): Promise<ExampleLibrary> {
  return adminApi<ExampleLibrary>(basePath, "/examples/manifest");
}

export function loadConvertedExample(basePath: string, id: string): Promise<FormDefinition> {
  return adminApi<FormDefinition>(basePath, `/examples/form/${encodeURIComponent(id)}`);
}

export function loadAchieveExample(basePath: string, slug: string): Promise<FormTree> {
  return adminApi<FormTree>(basePath, `/examples/achieve/${encodeURIComponent(slug)}`);
}

export function loadPublicExample(basePath: string, url: string): Promise<ResolvedPublicExample> {
  return adminApi<ResolvedPublicExample>(basePath, "/examples/resolve-public", {
    method: "POST",
    json: { url },
  });
}
