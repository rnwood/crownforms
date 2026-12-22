import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  SUPPORT_MATRIX,
  AchieveFormEngine,
  KNOWN_FIELD_TYPES,
  compileExpression,
  supportForFieldType,
  type AchieveField,
  type AchieveForm,
  type FieldView,
  type FormSnapshot,
  type FormTree,
  type SectionView,
} from "../src";

const CORPUS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../corpus");
const MANIFEST = JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, "manifest.json"), "utf8")) as {
  totals: { rootForms: number; subforms: number; models: number; sections: number; fields: number; byFieldType: Record<string, number> };
  forms: Array<{
    slug: string;
    formName: string;
    sourceUrl: string;
    file: string;
    subforms: number;
    models: number;
    sections: number;
    fields: number;
    fieldTypes: Record<string, number>;
  }>;
};

function loadTree(file: string): FormTree {
  return JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, file), "utf8")) as FormTree;
}

function queryFromSource(sourceUrl: string): Record<string, string> {
  try {
    return Object.fromEntries(new URL(sourceUrl).searchParams.entries());
  } catch {
    return {};
  }
}

function flattenFields(sections: SectionView[], includeHidden = true): FieldView[] {
  const output: FieldView[] = [];
  const walk = (list: SectionView[]): void => {
    for (const section of list) {
      if (!includeHidden && !section.visible) continue;
      for (const field of section.fields) {
        if (!includeHidden && !field.visible) continue;
        output.push(field);
        if (field.instances) for (const instance of field.instances) walk(instance.sections);
      }
    }
  };
  walk(sections);
  return output;
}

function allModelPairs(tree: FormTree): AchieveForm[] {
  return [tree.root, ...Object.values(tree.subforms)];
}

function sampleValueFor(field: FieldView): unknown {
  switch (field.type) {
    case "text":
    case "textarea":
    case "richText":
      return "Test";
    case "number":
      return 1;
    case "radio":
    case "select":
      return field.choices[0]?.value ?? "Test";
    case "checkbox":
      return field.choices.length === 1 && field.choices[0]?.value !== undefined
        ? true
        : field.choices[0]
          ? [field.choices[0].value]
          : [];
    case "date":
      return "2026-12-22";
    case "datetime":
      return "2026-12-22T10:30";
    case "time":
      return "10:30";
    case "upload":
      return [{ name: "evidence.pdf", size: 128 }];
    case "mapSingle":
      return "53.0, -2.0";
    case "mapMultiple":
      return "53.0, -2.0\n53.1, -2.1";
    default:
      return undefined;
  }
}

describe("public AchieveForms corpus", () => {
  it("contains a broad, versioned set of forms and subforms", () => {
    expect(MANIFEST.totals.rootForms).toBeGreaterThanOrEqual(15);
    expect(MANIFEST.totals.subforms).toBeGreaterThanOrEqual(40);
    expect(MANIFEST.totals.fields).toBeGreaterThanOrEqual(2000);
    expect(Object.keys(MANIFEST.totals.byFieldType).length).toBeGreaterThanOrEqual(19);
    expect(MANIFEST.forms.every((form) => fs.existsSync(path.join(CORPUS_DIR, form.file)))).toBe(true);
  });

  it("lists every observed field type in the published support matrix", () => {
    const observed = Object.keys(MANIFEST.totals.byFieldType);
    const listed = SUPPORT_MATRIX.fieldTypes.map((entry) => entry.id);
    for (const type of observed) {
      expect(listed, `field type ${type} should be documented`).toContain(type);
      expect(KNOWN_FIELD_TYPES.has(type), `field type ${type} should be known to the runtime`).toBe(true);
      expect(supportForFieldType(type).level, `field type ${type} should have a v1 implementation`).not.toBe("out-of-scope");
    }
    // Documented field types that do not appear in this snapshot are allowed,
    // but the matrix should stay focused on real types.
    expect(listed.filter((type) => !observed.includes(type))).toEqual([]);
  });

  it("compiles every conditional expression in every root form and subform", () => {
    let expressions = 0;
    const failures: string[] = [];
    for (const form of MANIFEST.forms) {
      const tree = loadTree(form.file);
      for (const model of allModelPairs(tree)) {
        for (const section of model.sections ?? []) {
          for (const source of [section.props?.displayCondition, section.props?.validation]) {
            if (typeof source !== "string" || source.trim() === "") continue;
            expressions += 1;
            const compiled = compileExpression(source);
            if (compiled.error) failures.push(`${form.slug} section "${section.name}": ${compiled.error.message}`);
          }
          for (const field of section.fields ?? []) {
            for (const key of ["displayCondition", "mandatoryCondition", "readonlyCondition", "validationCondition"] as const) {
              const source = field.props?.[key];
              if (typeof source !== "string" || source.trim() === "") continue;
              expressions += 1;
              const compiled = compileExpression(source);
              if (compiled.error) failures.push(`${form.slug} ${field.props.dataName}.${key}: ${compiled.error.message}`);
            }
          }
        }
      }
    }
    expect(expressions).toBeGreaterThanOrEqual(1000);
    expect(failures).toEqual([]);
  });

  it("finds every referenced subform in the tree", () => {
    let missing = 0;
    let references = 0;
    for (const form of MANIFEST.forms) {
      const tree = loadTree(form.file);
      for (const model of allModelPairs(tree)) {
        for (const section of model.sections ?? []) {
          for (const field of section.fields ?? []) {
            if (field.type !== "subform") continue;
            references += 1;
            const id = String((field.props as Record<string, unknown>).formId ?? "");
            if (!id || !tree.subforms[id]) missing += 1;
          }
        }
      }
    }
    expect(references).toBeGreaterThanOrEqual(80);
    expect(missing).toBe(0);
  });

  describe.each(MANIFEST.forms.map((form) => [form.slug, form] as const))("%s can be instantiated", (_slug, form) => {
    const tree = loadTree(form.file);

    it("builds a complete snapshot without missing subforms or unsupported fields", () => {
      const engine = new AchieveFormEngine(tree, {
        now: "2026-12-22T12:00:00Z",
        query: queryFromSource(form.sourceUrl),
        tokens: { product1: "self" },
      });
      const snapshot = engine.getSnapshot();
      expect(snapshot.name).toBe(form.formName);
      expect(snapshot.sections.length).toBeGreaterThan(0);
      expect(snapshot.sections.length).toBe(tree.root.sections.length);
      expect(snapshot.diagnostics.filter((d) => d.code === "missing-subform")).toEqual([]);
      expect(snapshot.diagnostics.filter((d) => d.code === "unsupported-field")).toEqual([]);
      expect(snapshot.diagnostics.filter((d) => d.code === "subform-cycle")).toEqual([]);

      const fields = flattenFields(snapshot.sections, true);
      for (const field of fields.filter((candidate) => candidate.type === "subform")) {
        expect(field.missingSubform, `subform ${field.templateKey} should be loaded`).toBeUndefined();
      }
      // Every field rendered must have a stable key and unique DOM id per instance.
      const keys = fields.map((field) => field.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const field of fields) {
        expect(field.domId).toMatch(/^cf-[A-Za-z0-9_-]+$/);
        expect(field.focusTargetId).toMatch(/^cf-[A-Za-z0-9_-]+$/);
      }
      // Snapshot generation is pure: rebuilding after validation reveals errors.
      const errors = engine.validateAll();
      expect(Array.isArray(errors)).toBe(true);
      for (const error of errors) {
        expect(error.message.length).toBeGreaterThan(0);
        expect(error.targetId.length).toBeGreaterThan(0);
        expect(snapshot.visibleSections.some((section) => section.key === error.topSectionKey)).toBe(true);
      }
    });

    it("accepts representative values for every visible field type without throwing", () => {
      const engine = new AchieveFormEngine(tree, {
        now: "2026-12-22T12:00:00Z",
        query: queryFromSource(form.sourceUrl),
        tokens: { product1: "self" },
      });
      const before: FormSnapshot = engine.getSnapshot();
      const fields = flattenFields(before.sections, false).filter(
        (field) => !["html", "staticText", "line", "button", "subform", "autoLookup"].includes(field.type),
      );
      for (const field of fields) {
        engine.setValue(field.key, sampleValueFor(field), { touch: true });
      }
      const after = engine.getSnapshot();
      if (fields.length > 0) {
        expect(after.version).toBeGreaterThan(before.version);
        expect(Object.keys(after.values).length).toBeGreaterThanOrEqual(Object.keys(before.values).length);
      }
      // Validate after filling: the call must never throw even when values
      // trigger new conditions or repeat-count rules.
      expect(() => engine.validateAll()).not.toThrow();
    });
  });

  it("keeps known diagnostic totals within the documented baseline", () => {
    let syntaxErrors = 0;
    let defaultErrors = 0;
    let lookupErrors = 0;
    for (const form of MANIFEST.forms) {
      const engine = new AchieveFormEngine(loadTree(form.file), {
        now: "2026-12-22T12:00:00Z",
        query: queryFromSource(form.sourceUrl),
      });
      for (const diagnostic of engine.getSnapshot().diagnostics) {
        if (diagnostic.code === "expression-error" && diagnostic.message.startsWith("Default value")) defaultErrors += 1;
        else if (diagnostic.code === "expression-error") syntaxErrors += 1;
        if (diagnostic.code === "lookup-error") lookupErrors += 1;
      }
    }
    // Condition expressions should be clean. Malformed vendor defaults are
    // tolerated, reported to the host, and never crash rendering.
    expect(syntaxErrors).toBe(0);
    expect(defaultErrors).toBeLessThanOrEqual(20);
    expect(lookupErrors).toBe(0);
  });
});

describe("corpus interactions", () => {
  it("reveals and fills conditional fields in a real public form", () => {
    const manifestForm = MANIFEST.forms.find((form) => form.slug === "form-004");
    expect(manifestForm).toBeTruthy();
    const tree = loadTree(manifestForm!.file);
    const engine = new AchieveFormEngine(tree, { now: "2026-12-22T12:00:00Z" });
    const firstValues = engine.getSnapshot().values;
    expect(Object.keys(firstValues).length).toBeGreaterThan(0);

    // Fill every currently visible field with a plausible answer, then ensure
    // conditional sections and fields still produce a valid snapshot.
    let guard = 0;
    let progressed = true;
    while (progressed && guard < 4) {
      guard += 1;
      progressed = false;
      const visible = flattenFields(engine.getSnapshot().sections, false).filter(
        (field) => field.visible && !["html", "staticText", "line", "button", "subform", "autoLookup", "upload", "mapSingle", "mapMultiple"].includes(field.type),
      );
      for (const field of visible) {
        const sample = sampleValueFor(field);
        if (sample === undefined) continue;
        const previous = JSON.stringify(engine.getValue(field.key));
        engine.setValue(field.key, sample, { touch: true });
        if (JSON.stringify(engine.getValue(field.key)) !== previous) progressed = true;
      }
      const errors = engine.validateAll();
      if (errors.length === 0) break;
    }
    expect(() => engine.getSnapshot()).not.toThrow();
    expect(engine.getSnapshot().visibleSections.length).toBeGreaterThan(0);
  });
});

describe("corpus type census", () => {
  it("matches the independently computed type counts", () => {
    const counts: Record<string, number> = {};
    for (const form of MANIFEST.forms) {
      const tree = loadTree(form.file);
      for (const model of allModelPairs(tree)) {
        for (const section of model.sections ?? []) {
          for (const field of section.fields ?? []) {
            counts[field.type] = (counts[field.type] ?? 0) + 1;
          }
        }
      }
    }
    const sortedCounts = Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
    expect(sortedCounts).toEqual(MANIFEST.totals.byFieldType);
  });

  it("does not rely on any field type missing from the matrix", () => {
    const matrixIds = new Set(SUPPORT_MATRIX.fieldTypes.map((entry) => entry.id));
    for (const type of Object.keys(MANIFEST.totals.byFieldType)) {
      expect(matrixIds.has(type)).toBe(true);
    }
    const levelCounts = SUPPORT_MATRIX.fieldTypes.reduce<Record<string, number>>((acc, entry) => {
      acc[entry.level] = (acc[entry.level] ?? 0) + 1;
      return acc;
    }, {});
    expect(levelCounts.supported).toBeGreaterThanOrEqual(12);
  });
});

// Keep imported types referenced for documentation clarity.
export type _CorpusTypes = [AchieveField, FieldView];
