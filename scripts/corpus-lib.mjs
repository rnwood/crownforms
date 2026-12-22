import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CORPUS_DIR = path.join(ROOT, 'corpus');
export const FORMS_DIR = path.join(CORPUS_DIR, 'forms');

export function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function analyseTree(tree) {
  const models = [tree.root, ...Object.values(tree.subforms ?? {}).filter((value) => value && !value.error)];
  const fieldTypes = {};
  let sections = 0;
  let fields = 0;
  for (const model of models) {
    for (const section of model.sections ?? []) {
      sections += 1;
      for (const field of section.fields ?? []) {
        fields += 1;
        fieldTypes[field.type] = (fieldTypes[field.type] ?? 0) + 1;
      }
    }
  }
  return {
    rootSections: tree.root.sections?.length ?? 0,
    models: models.length,
    subforms: Object.keys(tree.subforms ?? {}).length,
    sections,
    fields,
    fieldTypes: Object.fromEntries(Object.entries(fieldTypes).sort((a, b) => b[1] - a[1])),
  };
}

export function treeHash(tree) {
  return sha256(JSON.stringify(tree));
}

export async function buildManifest() {
  const sources = JSON.parse(await fs.readFile(path.join(CORPUS_DIR, 'sources.json'), 'utf8'));
  const forms = [];
  const totals = { rootForms: 0, subforms: 0, models: 0, sections: 0, fields: 0, byFieldType: {} };
  for (const source of sources) {
    const filePath = path.join(FORMS_DIR, `${source.slug}.tree.json`);
    const raw = await fs.readFile(filePath, 'utf8');
    const tree = JSON.parse(raw);
    const stats = analyseTree(tree);
    forms.push({
      slug: source.slug,
      formName: source.formName || tree.root.formName,
      stageName: source.stageName ?? null,
      processName: source.processName ?? null,
      sourceUrl: source.sourceUrl,
      provenance: source.provenance ?? null,
      retrievedAt: source.retrievedAt ?? '2026-12-22T06:00:00.000Z',
      file: `forms/${source.slug}.tree.json`,
      sha256: sha256(raw),
      bytes: Buffer.byteLength(raw, 'utf8'),
      ...stats,
    });
    totals.rootForms += 1;
    totals.subforms += stats.subforms;
    totals.models += stats.models;
    totals.sections += stats.sections;
    totals.fields += stats.fields;
    for (const [type, count] of Object.entries(stats.fieldTypes)) {
      totals.byFieldType[type] = (totals.byFieldType[type] ?? 0) + count;
    }
  }
  totals.byFieldType = Object.fromEntries(Object.entries(totals.byFieldType).sort((a, b) => b[1] - a[1]));
  return {
    schemaVersion: 1,
    description: 'Public Service Designer definitions retrieved for compatibility testing. See README.md for provenance and licensing notes.',
    generatedAt: new Date().toISOString(),
    totals,
    forms,
  };
}

export async function writeManifest() {
  const manifest = await buildManifest();
  await fs.writeFile(path.join(CORPUS_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = await writeManifest();
  console.log(`Wrote corpus/manifest.json: ${manifest.totals.rootForms} forms, ${manifest.totals.subforms} subforms, ${manifest.totals.fields} fields.`);
}
