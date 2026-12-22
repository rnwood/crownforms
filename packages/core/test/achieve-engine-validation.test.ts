import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AchieveField, FormTree } from "../src";
import type { EngineHost } from "../src/achieve/engine/host";
import type { FieldDescriptor } from "../src/achieve/engine/types";
import { validateField } from "../src/achieve/engine/validation";

const CORPUS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../corpus");

function findField(tree: FormTree, dataName: string): AchieveField {
  const forms = [tree.root, ...Object.values(tree.subforms ?? {})];
  for (const form of forms) {
    for (const section of form.sections ?? []) {
      for (const field of section.fields ?? []) {
        if (field.props?.dataName === dataName) return field;
      }
    }
  }
  throw new Error(`Field ${dataName} not found in corpus tree`);
}

function loadField(file: string, dataName: string): AchieveField {
  const tree = JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, file), "utf8")) as FormTree;
  return findField(tree, dataName);
}

function makeHost(): EngineHost {
  return {
    resolveToken: () => "",
    addDiagnostic: () => undefined,
    evaluate: () => true,
    warnExpression: () => undefined,
    looksLikeExpression: () => false,
    expressionContext: () => ({ resolveToken: () => "" }),
    evaluateBound: () => undefined,
    evaluatedBoundLabel: (value: unknown) => value,
    comparableDate: () => null,
    evaluateComparableBound: () => null,
  } as unknown as EngineHost;
}

function descriptorFor(field: AchieveField): FieldDescriptor {
  return {
    key: field.props.dataName ?? "field",
    dataName: field.props.dataName ?? "field",
    field,
    parent: null,
    owner: null,
    depth: 0,
    children: [],
    sections: [],
  };
}

function validateFieldValue(field: AchieveField, value: unknown): string | undefined {
  const descriptor = descriptorFor(field);
  return validateField(makeHost(), descriptor, descriptor.key, "", value, false, []);
}

describe("AchieveForms upload validation", () => {
  it("treats maximumFileSize as KB (form-004 ctrDocument)", () => {
    const field = loadField("forms/form-004.tree.json", "ctrDocument");
    const tenMb = 10240 * 1024;
    expect(validateFieldValue(field, [{ name: "bill.pdf", size: fiveMbInBytes() }])).toBeUndefined();
    expect(validateFieldValue(field, [{ name: "bill.pdf", size: tenMb }])).toBeUndefined();
    const error = validateFieldValue(field, [{ name: "bill.pdf", size: tenMb + 1 }]);
    expect(error).toContain("10");
  });

  it("splits comma-separated fileType entries and matches extensions case-insensitively (form-017 closuremap)", () => {
    const field = loadField("forms/form-017.tree.json", "closuremap");
    expect(validateFieldValue(field, [{ name: "plan.PDF", size: 100 }])).toBeUndefined();
    expect(validateFieldValue(field, [{ name: "photo.JpEg", size: 100 }])).toBeUndefined();
    expect(validateFieldValue(field, [{ name: "certificate.docx", size: 100 }])).toBeUndefined();
    expect(validateFieldValue(field, [{ name: "legacy.doc", size: 100 }])).toBeUndefined();
    const error = validateFieldValue(field, [{ name: "notes.txt", size: 100 }]);
    expect(error).toContain(".docx");
    expect(error).toContain(".pdf");
    expect(validateFieldValue(field, [{ name: "plan.pdf", size: 10240 * 1024 + 1 }])).toContain("10");
  });
});

function fiveMbInBytes(): number {
  return 5 * 1024 * 1024;
}
