import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compileExpression, type AchieveForm, type FormTree } from "@crownforms/core";
import { nodeToExpression, parseFormulaForBuilder } from "../src";

const CORPUS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../corpus");
const manifest = JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, "manifest.json"), "utf8")) as {
  forms: Array<{ slug: string; file: string }>;
};

function parseAndRender(source: string, defaultToken?: string): { supported: boolean; expression: string } {
  const parsed = parseFormulaForBuilder(source, defaultToken ?? "contact");
  return { supported: parsed.supported, expression: nodeToExpression(parsed.root) };
}

describe("visual formula builder parsing and round-tripping", () => {
  it.each([
    ["{contact} is 'yes'", "{contact} is 'yes'"],
    ["({contact} is 'no' and count({contact}) > '0' and ({occupant} icontains 'child' or startsWith({landlordDetails/postcode}, 'CH')))",
      "({contact} is 'no' and count({contact}) > '0' and ({occupant} icontains 'child' or startsWith({landlordDetails/postcode}, 'CH')))"],
    ["{a} icontains 'x' and {b} noticontains 'y' or {c} is ''", "(({a} icontains 'x' and {b} noticontains 'y') or {c} is '')"],
    ["1 = 2", "'1' is '2'"],
    ["not ({submitted} is 'yes')", "not ({submitted} is 'yes')"],
    ["!{submitted}", "not ({submitted})"],
    ["count({items}) > 2", "count({items}) > '2'"],
    ["({amount} + 10) > 100 and ({total} * 2) <= 500", "(({amount} + '10') > '100' and ({total} * '2') <= '500')"],
    ["{name} in 'a,b,c'", "{name} in 'a,b,c'"],
    ["dayName({today}) icontains 'Saturday'", "dayName({today}) icontains 'Saturday'"],
    ["startsWith({postcode}, 'CH')", "startsWith({postcode}, 'CH')"],
    ["if({a} is 'x', 'yes', 'no') is 'yes'", "if({a} is 'x', 'yes', 'no') is 'yes'"],
  ])("parses %s and regenerates canonical syntax", (source, expected) => {
    const rendered = parseAndRender(source);
    expect(rendered.supported, `expected supported parse for ${source}`).toBe(true);
    expect(rendered.expression).toBe(expected);
    expect(compileExpression(rendered.expression).error).toBeUndefined();
    // Re-parsing the generated expression is stable.
    const again = parseAndRender(rendered.expression);
    expect(again.supported).toBe(true);
    expect(again.expression).toBe(rendered.expression);
  });

  it("warns and falls back for genuinely unsupported syntax while leaving source intact", () => {
    const parsed = parseFormulaForBuilder("{a} + 1", "contact");
    expect(parsed.supported).toBe(false);
    expect(parsed.root.children.length).toBe(1);
    expect(nodeToExpression(parsed.root)).toBe("{contact} is ''");
  });

  it("covers the conditional expressions across the public corpus", () => {
    let total = 0;
    let supported = 0;
    const unsupported: string[] = [];
    const invalidOutput: string[] = [];
    const notStable: string[] = [];
    const collect = (form: AchieveForm): void => {
      for (const section of form.sections ?? []) {
        for (const source of [section.props?.displayCondition, section.props?.validation]) {
          examine(source);
        }
        for (const field of section.fields ?? []) {
          for (const key of ["displayCondition", "mandatoryCondition", "readonlyCondition", "validationCondition"] as const) {
            examine(field.props?.[key]);
          }
        }
      }
    };
    const examine = (source: unknown): void => {
      if (typeof source !== "string" || !source.trim()) return;
      total += 1;
      const rendered = parseAndRender(source);
      if (!rendered.supported) {
        unsupported.push(source);
        return;
      }
      supported += 1;
      const compiled = compileExpression(rendered.expression);
      if (compiled.error) {
        invalidOutput.push(`${source} => ${rendered.expression} :: ${compiled.error.message}`);
        return;
      }
      const again = parseAndRender(rendered.expression);
      if (!again.supported || again.expression !== rendered.expression) {
        notStable.push(`${source} => ${rendered.expression} => ${again.expression}`);
      }
    };
    for (const form of manifest.forms) {
      const tree = JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, form.file), "utf8")) as FormTree;
      collect(tree.root);
      for (const subform of Object.values(tree.subforms)) collect(subform);
    }
    expect(invalidOutput).toEqual([]);
    expect(notStable).toEqual([]);
    expect(total).toBeGreaterThanOrEqual(1000);
    // Every conditional expression in the public corpus can be opened, edited,
    // regenerated and re-parsed by the visual builder.
    expect(unsupported).toEqual([]);
    expect(supported).toBe(total);
  });
});

describe("visual builder in Crown Expression mode", () => {
  it.each([
    ["status == 'open' and amount > 100", "(status == 'open' and amount > 100)"],
    ["notEmpty(email) and contains(email, '@example.gov.uk', true)", "(notEmpty(email) and contains(email, '@example.gov.uk', true))"],
    ["status in 'open, pending'", "status in 'open, pending'"],
    ["status in ['open', 'pending']", "status in ['open', 'pending']"],
    ["inArray(status, ['open', 'pending'])", "inArray(status, ['open', 'pending'])"],
    ["(a == 1 or b != 'x') and not (c < 3)", "((a == 1 or b != 'x') and not (c < 3))"],
    ["sumBy(items, 'amount') > 500", "sumBy(items, 'amount') > 500"],
    ["notEmpty(items) and dueDate >= today()", "(notEmpty(items) and dueDate >= today())"],
  ])("parses %s and regenerates Crown Expression", (source, expected) => {
    const parsed = parseFormulaForBuilder(source, "status", "crown");
    expect(parsed.supported, `expected supported parse for ${source}`).toBe(true);
    const expression = nodeToExpression(parsed.root, "crown");
    expect(expression).toBe(expected);
    const again = parseFormulaForBuilder(expression, "status", "crown");
    expect(again.supported).toBe(true);
    expect(nodeToExpression(again.root, "crown")).toBe(expression);
  });

  it("falls back safely for syntax the Crown visual builder cannot represent yet", () => {
    const parsed = parseFormulaForBuilder("status == 'open' ? 1 : 2", "status", "crown");
    expect(parsed.supported).toBe(false);
    expect(parsed.root.children.length).toBe(1);
    expect(nodeToExpression(parsed.root, "crown")).toBe("status == ''");
  });
});
