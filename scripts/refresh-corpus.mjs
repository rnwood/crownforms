import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { writeManifest } from "./corpus-lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS_DIR = path.join(ROOT, "corpus");
const FORMS_DIR = path.join(CORPUS_DIR, "forms");
const sourceModulePath = path.join(ROOT, "packages/core/dist/source.js");

let resolvePublicForm;
try {
  ({ resolvePublicForm } = await import(pathToFileURL(sourceModulePath).href));
} catch {
  console.error("Build @crownforms/core first: pnpm --filter @crownforms/core build");
  process.exit(1);
}

const args = process.argv.slice(2);
const only = new Set();
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--slug" && args[index + 1]) {
    only.add(args[index + 1]);
    index += 1;
  }
}

const sources = JSON.parse(await fs.readFile(path.join(CORPUS_DIR, "sources.json"), "utf8"));
let updated = 0;
let failed = 0;
for (const source of sources) {
  if (only.size > 0 && !only.has(source.slug)) continue;
  process.stdout.write(`${source.slug} ${source.formName} ... `);
  try {
    const resolved = await resolvePublicForm(source.sourceUrl);
    const tree = { root: resolved.root, subforms: resolved.subforms };
    await fs.writeFile(path.join(FORMS_DIR, `${source.slug}.tree.json`), JSON.stringify(tree, null, 1) + "\n", "utf8");
    source.formName = resolved.root.formName || source.formName;
    source.stageName = resolved.provenance.metadata.stageName || source.stageName;
    source.processName = resolved.provenance.metadata.processName || source.processName;
    source.apiOrigin = resolved.provenance.apiOrigin;
    source.retrievedAt = resolved.provenance.retrievedAt;
    source.provenance = {
      method: "scripts/refresh-corpus.mjs: public page FS.FormDefinition + /api/get-document/json; GET only; no submissions",
      resolvedUrl: resolved.provenance.resolvedUrl,
      product: resolved.provenance.product,
    };
    updated += 1;
    console.log(`ok (${Object.keys(resolved.subforms).length} subforms)${resolved.warnings.length ? ` warnings: ${resolved.warnings.join("; ")}` : ""}`);
  } catch (error) {
    failed += 1;
    console.log(`FAILED — kept the previous snapshot (${error instanceof Error ? error.message : String(error)})`);
  }
}

await fs.writeFile(path.join(CORPUS_DIR, "sources.json"), JSON.stringify(sources, null, 2) + "\n", "utf8");
const manifest = await writeManifest();
console.log(`\nRefreshed ${updated} form(s); ${failed} failed and kept prior snapshots. Manifest now lists ${manifest.totals.rootForms} forms.`);
