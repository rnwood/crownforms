import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePublicForm } from "@crownforms/core/source";
import type { FormDefinition, FormTree } from "@crownforms/core";
import type { CorpusManifest, FormCorpusManifest } from "./examples-types";

export interface ResolvedPublicForm {
  root: FormTree["root"];
  subforms: FormTree["subforms"];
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

export interface ExamplesCorpus {
  readonly directory: string;
  loadManifests(): { manifest: CorpusManifest; formManifest: FormCorpusManifest };
  loadTree(slug: string): FormTree;
  loadForm(id: string): FormDefinition;
  resolvePublic(url: string): Promise<ResolvedPublicForm>;
}

export interface ExamplesCorpusOptions {
  directory?: string;
}

const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function findCorpusDirectory(explicit?: string): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    explicit,
    process.env.CROWN_FORMS_CORPUS_DIR,
    path.resolve(here, "../../../corpus"),
    path.resolve(process.cwd(), "corpus"),
  ].filter((candidate): candidate is string => typeof candidate === "string" && candidate.trim() !== "");
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (
      fs.existsSync(path.join(resolved, "manifest.json")) &&
      fs.existsSync(path.join(resolved, "converted", "manifest.json")) &&
      fs.existsSync(path.join(resolved, "forms"))
    ) {
      return resolved;
    }
  }
  return null;
}

/**
 * Read-only access to the checked-in sample library for the admin Examples
 * section. Loads the manifest/tree/converted-form JSON from disk on demand.
 */
export function createExamplesCorpus(options: ExamplesCorpusOptions = {}): ExamplesCorpus | null {
  const directory = findCorpusDirectory(options.directory);
  if (!directory) return null;
  const convertedDirectory = path.join(directory, "converted");
  const formsDirectory = path.join(directory, "forms");
  let manifests: { manifest: CorpusManifest; formManifest: FormCorpusManifest } | null = null;

  const loadManifests = (): { manifest: CorpusManifest; formManifest: FormCorpusManifest } => {
    if (!manifests) {
      const manifest = JSON.parse(fs.readFileSync(path.join(directory, "manifest.json"), "utf8")) as CorpusManifest;
      const formManifest = JSON.parse(
        fs.readFileSync(path.join(convertedDirectory, "manifest.json"), "utf8"),
      ) as FormCorpusManifest;
      manifests = { manifest, formManifest };
    }
    return manifests;
  };

  return {
    directory,
    loadManifests,
    loadTree(slug) {
      if (!SLUG_PATTERN.test(slug)) throw new Error(`Invalid example form slug "${slug}".`);
      const file = path.join(formsDirectory, `${slug}.tree.json`);
      if (!fs.existsSync(file)) throw new Error(`No example form named "${slug}" was found in the sample library.`);
      return JSON.parse(fs.readFileSync(file, "utf8")) as FormTree;
    },
    loadForm(id) {
      const { formManifest } = loadManifests();
      const entry = formManifest.entries.find((candidate) => candidate.id === id);
      if (!entry) throw new Error(`No converted example form named "${id}" was found in the sample library.`);
      const file = path.resolve(convertedDirectory, entry.form);
      const root = path.resolve(convertedDirectory);
      if (!file.startsWith(`${root}${path.sep}`) && file !== root) {
        throw new Error(`Invalid converted example form path for "${id}".`);
      }
      if (!fs.existsSync(file)) throw new Error(`Converted example file for "${id}" is missing.`);
      return JSON.parse(fs.readFileSync(file, "utf8")) as FormDefinition;
    },
    async resolvePublic(url) {
      const resolved = await resolvePublicForm(url);
      return {
        root: resolved.root,
        subforms: resolved.subforms,
        warnings: resolved.warnings,
        provenance: resolved.provenance,
      };
    },
  };
}
