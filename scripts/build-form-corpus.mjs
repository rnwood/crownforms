// Build form-format snapshots and a manifest from the checked-in vendor and
// Service Designer fixtures. Requires packages/core/dist (run the core build first).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { convertAllToForm, convertToForm, countFormFields, compileCrownFormula, walkFormFields } from "../packages/core/dist/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS = path.join(ROOT, "corpus");
const OUT = path.join(CORPUS, "converted");

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function readTree(dir) {
  const files = {};
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else files[path.relative(dir, full).replace(/\\/g, "/")] = fs.readFileSync(full, "utf8");
    }
  };
  walk(dir);
  return files;
}

function collectFormulas(form) {
  const formulas = [];
  const add = (source) => {
    if (typeof source === "string" && source.trim() !== "") formulas.push(source);
  };
  for (const section of form.sections) {
    add(section.visibleWhen);
    add(section.validation);
    walkFormFields(section.fields, (field) => {
      add(field.visibleWhen);
      add(field.requiredWhen);
      add(field.readOnlyWhen);
      add(field.formula);
      add(field.validation?.custom);
    });
  }
  for (const stage of form.flow?.stages ?? []) {
    add(stage.condition);
    for (const route of stage.routes ?? []) add(route.when);
    for (const action of stage.actions ?? []) add(action.when);
  }
  return formulas;
}

function summarise(entry, result) {
  const counts = countFormFields(result.form);
  const formulas = collectFormulas(result.form);
  const formulaErrors = formulas
    .map((source) => compileCrownFormula(source))
    .filter((compiled) => compiled.error)
    .map((compiled) => `${compiled.source}: ${compiled.error.message}`);
  const issueCounts = {};
  for (const issue of result.issues) issueCounts[issue.code] = (issueCounts[issue.code] ?? 0) + 1;
  return {
    ...entry,
    name: result.form.name,
    title: result.form.title ?? result.form.name,
    sections: counts.sections,
    fields: counts.fields,
    inputFields: counts.inputFields,
    fieldsByType: counts.fieldsByType,
    formulas: formulas.length,
    formulaErrors,
    stages: result.form.flow?.stages.length ?? 0,
    actions: (result.form.flow?.stages ?? []).reduce((total, stage) => total + (stage.actions?.length ?? 0), 0),
    issueCounts,
    issues: result.issues,
  };
}

function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  for (const dir of ["achieve", "goss", "jadu", "powerpages", "drupal", "jquery-form-builder", "formidable-forms", "orbeon-forms", "typebot"]) {
    fs.mkdirSync(path.join(OUT, dir), { recursive: true });
  }
  const entries = [];

  const achieveManifest = JSON.parse(fs.readFileSync(path.join(CORPUS, "manifest.json"), "utf8"));
  const vendorSources = JSON.parse(fs.readFileSync(path.join(CORPUS, "vendor", "sources.json"), "utf8"));
  const retrievedAt = vendorSources.capturedAt ?? "2026-12-22";
  const vendorSourceFor = (predicate) => vendorSources.sources.find(predicate);
  const achieveSources = achieveManifest.forms ?? [];

  // Service Designer corpus
  for (const file of fs.readdirSync(path.join(CORPUS, "forms")).filter((name) => name.endsWith(".tree.json")).sort()) {
    const rawPath = path.join(CORPUS, "forms", file);
    const buffer = fs.readFileSync(rawPath);
    const tree = JSON.parse(buffer.toString("utf8"));
    const slug = file.replace(".tree.json", "");
    const sourceEntry = achieveSources.find((entry) => entry.slug === slug);
    const result = convertToForm(tree, { sourceUrl: sourceEntry?.sourceUrl, retrievedAt });
    const outRel = `achieve/${file.replace(".tree.json", "")}.form.json`;
    fs.writeFileSync(path.join(OUT, outRel), `${JSON.stringify(result.form, null, 2)}\n`);
    entries.push(
      summarise(
        {
          id: file.replace(".tree.json", ""),
          vendor: "achieveforms",
          kind: "public-corpus",
          raw: `forms/${file}`,
          form: outRel,
          rawSha256: sha256(buffer),
          formSha256: sha256(fs.readFileSync(path.join(OUT, outRel))),
        },
        result,
      ),
    );
  }

  // GOSS exports
  for (const file of fs.readdirSync(path.join(CORPUS, "vendor", "goss", "forms")).filter((name) => name.endsWith(".xml")).sort()) {
    const rawRel = `vendor/goss/forms/${file}`;
    const buffer = fs.readFileSync(path.join(CORPUS, rawRel));
    const sourceEntry = vendorSourceFor((entry) => entry.file === `goss/forms/${file}`);
    const result = convertToForm(buffer.toString("utf8"), {
      sourceUrl: sourceEntry?.sourceUrl,
      retrievedAt,
    });
    const outRel = `goss/${file.replace(/^form_/, "").replace(/\.xml$/i, "")}.form.json`;
    fs.writeFileSync(path.join(OUT, outRel), `${JSON.stringify(result.form, null, 2)}\n`);
    entries.push(
      summarise(
        {
          id: `goss-${file.replace(/^form_/, "").replace(/\.xml$/i, "").toLowerCase()}`,
          vendor: "goss",
          kind: "vendor-fixture",
          raw: rawRel,
          form: outRel,
          rawSha256: sha256(buffer),
          formSha256: sha256(fs.readFileSync(path.join(OUT, outRel))),
        },
        result,
      ),
    );
  }

  // Jadu packages: the generated builder sample plus real Jadu Library exports (CC BY-SA 4.0).
  const jaduPackages = [
    {
      id: "jadu-blue-badge",
      dir: path.join(CORPUS, "vendor", "jadu", "blue-badge"),
      raw: "vendor/jadu/blue-badge",
      out: "jadu/blue-badge.form.json",
      kind: "generated-vendor-fixture",
    },
    ...fs
      .readdirSync(path.join(CORPUS, "vendor", "jadu", "library"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(CORPUS, "vendor", "jadu", "library", entry.name, "form.json")))
      .map((entry) => ({
        id: `jadu-${entry.name}`,
        dir: path.join(CORPUS, "vendor", "jadu", "library", entry.name),
        raw: `vendor/jadu/library/${entry.name}`,
        out: `jadu/${entry.name}.form.json`,
        kind: "library-export",
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  ];
  for (const pkg of jaduPackages) {
    const jaduFiles = readTree(pkg.dir);
    const jaduSource = vendorSourceFor((entry) => entry.id === pkg.id);
    const jaduResult = convertToForm(jaduFiles, {
      sourceUrl: jaduSource?.sourceUrl ?? jaduSource?.repositoryUrl,
      retrievedAt,
    });
    if (jaduResult.issues.some((issue) => issue.severity === "error")) {
      throw new Error(`Jadu package ${pkg.id} produced conversion errors: ${JSON.stringify(jaduResult.issues)}`);
    }
    fs.writeFileSync(path.join(OUT, pkg.out), `${JSON.stringify(jaduResult.form, null, 2)}\n`);
    entries.push(
      summarise(
        {
          id: pkg.id,
          vendor: "jadu",
          kind: pkg.kind,
          raw: pkg.raw,
          form: pkg.out,
          rawSha256: sha256(JSON.stringify(jaduFiles)),
          formSha256: sha256(fs.readFileSync(path.join(OUT, pkg.out))),
        },
        jaduResult,
      ),
    );
  }

  // Power Pages portal packages (starter portal has several forms; synthetic metadata fixture adds fields)
  const powerPagesSource = vendorSourceFor((entry) => entry.id === "powerpages-starter-portal");
  for (const packageDir of ["starter-portal", "synthetic-metadata"]) {
    const packageRoot = path.join(CORPUS, "vendor", "power-pages", packageDir);
    if (!fs.existsSync(packageRoot)) continue;
    const files = readTree(packageRoot);
    const results = convertAllToForm(files, { sourceUrl: powerPagesSource?.sourceUrl, retrievedAt });
    const usedIds = new Set();
    for (const result of results) {
      const baseId = `powerpages-${result.form.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "form"}`;
      let entryId = baseId;
      let suffix = 2;
      while (usedIds.has(entryId)) {
        entryId = `${baseId}-${suffix}`;
        suffix += 1;
      }
      usedIds.add(entryId);
      const outRel = `powerpages/${entryId.replace(/^powerpages-/, "")}.form.json`;
      fs.writeFileSync(path.join(OUT, outRel), `${JSON.stringify(result.form, null, 2)}\n`);
      entries.push(
        summarise(
          {
            id: entryId,
            vendor: "powerpages",
            kind: packageDir === "starter-portal" ? "vendor-fixture" : "synthetic-metadata-fixture",
            raw: `vendor/power-pages/${packageDir}`,
            form: outRel,
            rawSha256: sha256(JSON.stringify(files)),
            formSha256: sha256(fs.readFileSync(path.join(OUT, outRel))),
          },
          result,
        ),
      );
    }
  }

  // Drupal Webform YAML fixtures (authored for the CMS importer slice).
  const drupalDir = path.join(CORPUS, "vendor", "drupal", "webform");
  if (fs.existsSync(drupalDir)) {
    for (const file of fs.readdirSync(drupalDir).filter((name) => /\.ya?ml$/i.test(name)).sort()) {
      const rawRel = `vendor/drupal/webform/${file}`;
      const buffer = fs.readFileSync(path.join(CORPUS, rawRel));
      const sourceEntry = vendorSourceFor((entry) => entry.file === `drupal/webform/${file}`);
      const result = convertToForm(buffer.toString("utf8"), {
        sourceUrl: sourceEntry?.sourceUrl,
        retrievedAt,
      });
      if (result.issues.some((issue) => issue.severity === "error")) {
        throw new Error(`Drupal Webform fixture ${file} produced conversion errors: ${JSON.stringify(result.issues)}`);
      }
      const outRel = `drupal/${file.replace(/\.ya?ml$/i, "")}.form.json`;
      fs.writeFileSync(path.join(OUT, outRel), `${JSON.stringify(result.form, null, 2)}\n`);
      entries.push(
        summarise(
          {
            id: `drupal-${file.replace(/\.ya?ml$/i, "").toLowerCase()}`,
            vendor: "drupalwebform",
            kind: "authored-vendor-fixture",
            raw: rawRel,
            form: outRel,
            rawSha256: sha256(buffer),
            formSha256: sha256(fs.readFileSync(path.join(OUT, outRel))),
          },
          result,
        ),
      );
    }
  }

  // jQuery formBuilder JSON fixtures (authored for the CMS importer slice).
  const formBuilderDir = path.join(CORPUS, "vendor", "jquery-form-builder");
  if (fs.existsSync(formBuilderDir)) {
    for (const file of fs.readdirSync(formBuilderDir).filter((name) => name.endsWith(".json")).sort()) {
      const rawRel = `vendor/jquery-form-builder/${file}`;
      const buffer = fs.readFileSync(path.join(CORPUS, rawRel));
      const sourceEntry = vendorSourceFor((entry) => entry.file === `jquery-form-builder/${file}`);
      const result = convertToForm(JSON.parse(buffer.toString("utf8")), {
        sourceUrl: sourceEntry?.sourceUrl,
        retrievedAt,
      });
      if (result.issues.some((issue) => issue.severity === "error")) {
        throw new Error(`jQuery formBuilder fixture ${file} produced conversion errors: ${JSON.stringify(result.issues)}`);
      }
      const outRel = `jquery-form-builder/${file.replace(/\.json$/i, "")}.form.json`;
      fs.writeFileSync(path.join(OUT, outRel), `${JSON.stringify(result.form, null, 2)}\n`);
      entries.push(
        summarise(
          {
            id: `jquery-form-builder-${file.replace(/\.json$/i, "").toLowerCase()}`,
            vendor: "jqueryformbuilder",
            kind: "authored-vendor-fixture",
            raw: rawRel,
            form: outRel,
            rawSha256: sha256(buffer),
            formSha256: sha256(fs.readFileSync(path.join(OUT, outRel))),
          },
          result,
        ),
      );
    }
  }

  // Formidable Forms JSON fixtures (authored for the CMS importer slice).
  const formidableDir = path.join(CORPUS, "vendor", "formidable-forms");
  if (fs.existsSync(formidableDir)) {
    for (const file of fs.readdirSync(formidableDir).filter((name) => name.endsWith(".json")).sort()) {
      const rawRel = `vendor/formidable-forms/${file}`;
      const buffer = fs.readFileSync(path.join(CORPUS, rawRel));
      const sourceEntry = vendorSourceFor((entry) => entry.file === `formidable-forms/${file}`);
      const result = convertToForm(JSON.parse(buffer.toString("utf8")), {
        sourceUrl: sourceEntry?.sourceUrl,
        retrievedAt,
      });
      if (result.issues.some((issue) => issue.severity === "error")) {
        throw new Error(`Formidable Forms fixture ${file} produced conversion errors: ${JSON.stringify(result.issues)}`);
      }
      const outRel = `formidable-forms/${file.replace(/\.json$/i, "")}.form.json`;
      fs.writeFileSync(path.join(OUT, outRel), `${JSON.stringify(result.form, null, 2)}\n`);
      entries.push(
        summarise(
          {
            id: `formidable-forms-${file.replace(/\.json$/i, "").toLowerCase()}`,
            vendor: "formidableforms",
            kind: "authored-vendor-fixture",
            raw: rawRel,
            form: outRel,
            rawSha256: sha256(buffer),
            formSha256: sha256(fs.readFileSync(path.join(OUT, outRel))),
          },
          result,
        ),
      );
    }
  }

  // Orbeon Forms XForms XHTML fixtures (authored for the CMS importer slice).
  const orbeonDir = path.join(CORPUS, "vendor", "orbeon-forms");
  if (fs.existsSync(orbeonDir)) {
    for (const file of fs.readdirSync(orbeonDir).filter((name) => /\.(?:xhtml|xml)$/i.test(name)).sort()) {
      const rawRel = `vendor/orbeon-forms/${file}`;
      const buffer = fs.readFileSync(path.join(CORPUS, rawRel));
      const sourceEntry = vendorSourceFor((entry) => entry.file === `orbeon-forms/${file}`);
      const result = convertToForm(buffer.toString("utf8"), {
        sourceUrl: sourceEntry?.sourceUrl,
        retrievedAt,
      });
      if (result.issues.some((issue) => issue.severity === "error")) {
        throw new Error(`Orbeon Forms fixture ${file} produced conversion errors: ${JSON.stringify(result.issues)}`);
      }
      const outRel = `orbeon-forms/${file.replace(/\.(?:xhtml|xml)$/i, "")}.form.json`;
      fs.writeFileSync(path.join(OUT, outRel), `${JSON.stringify(result.form, null, 2)}\n`);
      entries.push(
        summarise(
          {
            id: `orbeon-forms-${file.replace(/\.(?:xhtml|xml)$/i, "").toLowerCase()}`,
            vendor: "orbeonforms",
            kind: "authored-vendor-fixture",
            raw: rawRel,
            form: outRel,
            rawSha256: sha256(buffer),
            formSha256: sha256(fs.readFileSync(path.join(OUT, outRel))),
          },
          result,
        ),
      );
    }
  }

  // Typebot JSON fixtures (authored for the CMS/long-tail importer slice).
  const typebotDir = path.join(CORPUS, "vendor", "typebot");
  if (fs.existsSync(typebotDir)) {
    for (const file of fs.readdirSync(typebotDir).filter((name) => name.endsWith(".json")).sort()) {
      const rawRel = `vendor/typebot/${file}`;
      const buffer = fs.readFileSync(path.join(CORPUS, rawRel));
      const sourceEntry = vendorSourceFor((entry) => entry.file === `typebot/${file}`);
      const result = convertToForm(JSON.parse(buffer.toString("utf8")), {
        sourceUrl: sourceEntry?.sourceUrl,
        retrievedAt,
      });
      if (result.issues.some((issue) => issue.severity === "error")) {
        throw new Error(`Typebot fixture ${file} produced conversion errors: ${JSON.stringify(result.issues)}`);
      }
      const outRel = `typebot/${file.replace(/\.json$/i, "")}.form.json`;
      fs.writeFileSync(path.join(OUT, outRel), `${JSON.stringify(result.form, null, 2)}\n`);
      entries.push(
        summarise(
          {
            id: `typebot-${file.replace(/\.json$/i, "").toLowerCase()}`,
            vendor: "typebot",
            kind: "authored-vendor-fixture",
            raw: rawRel,
            form: outRel,
            rawSha256: sha256(buffer),
            formSha256: sha256(fs.readFileSync(path.join(OUT, outRel))),
          },
          result,
        ),
      );
    }
  }

  const totals = {
    forms: entries.length,
    byVendor: {},
    sections: 0,
    fields: 0,
    inputFields: 0,
    formulas: 0,
    stages: 0,
    actions: 0,
    formulaErrors: 0,
    issues: 0,
  };
  for (const entry of entries) {
    totals.byVendor[entry.vendor] = (totals.byVendor[entry.vendor] ?? 0) + 1;
    totals.sections += entry.sections;
    totals.fields += entry.fields;
    totals.inputFields += entry.inputFields;
    totals.formulas += entry.formulas;
    totals.stages += entry.stages;
    totals.actions += entry.actions;
    totals.formulaErrors += entry.formulaErrors.length;
    totals.issues += entry.issues.length;
  }
  const manifest = {
    schemaVersion: 1,
    format: "crownforms/form",
    version: "1.0",
    generatedAt: new Date().toISOString(),
    totals,
    entries,
  };
  fs.writeFileSync(path.join(OUT, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Wrote ${entries.length} converted forms to corpus/converted (${totals.fields} fields, ${totals.formulas} formulas, ${totals.formulaErrors} formula errors, ${totals.issues} conversion issues).`);
  if (totals.formulaErrors > 0) process.exitCode = 1;
}

main();
