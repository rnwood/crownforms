import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FormEngine,
  compileCrownFormula,
  compileExpression,
  convertToForm,
  evaluateCrownFormula,
  exportToAchieveTree,
  exportToAchieveTreeWithIssues,
  formatAchieveExpression,
  parseCrownFormula,
  walkFormFields,
  type AchieveField,
  type CrownFormulaContext,
  type FormDefinition,
  type FormField,
  type FormTree,
} from "../src";
import { translateAchieveExpression } from "../src/form/expression/achieve-translation";

const CORE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS_DIR = path.resolve(CORE_DIR, "../../corpus");

function loadTree(slug: string): FormTree {
  return JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, "forms", `${slug}.tree.json`), "utf8")) as FormTree;
}

function allFields(form: FormDefinition): FormField[] {
  const fields: FormField[] = [];
  for (const section of form.sections) {
    walkFormFields(section.fields, (field) => fields.push(field));
  }
  return fields;
}

function field(form: FormDefinition, key: string): FormField {
  const found = allFields(form).find((candidate) => candidate.key === key);
  if (!found) throw new Error(`Missing field ${key}`);
  return found;
}

function converted(slug: string): FormDefinition {
  return convertToForm(loadTree(slug)).form;
}

function achieveExtension(fieldValue: FormField): Record<string, unknown> {
  return (fieldValue.extensions?.achieve as Record<string, unknown> | undefined) ?? {};
}

function findExportedField(tree: FormTree, dataName: string): AchieveField | undefined {
  const visited = new Set<string>();
  const visit = (model: FormTree["root"]): AchieveField | undefined => {
    for (const section of model.sections ?? []) {
      for (const candidate of section.fields ?? []) {
        if (candidate.props.dataName === dataName) return candidate;
        if (candidate.type === "subform") {
          const subformId = String(candidate.props.formId ?? "");
          if (subformId && !visited.has(subformId)) {
            visited.add(subformId);
            const subform = tree.subforms[subformId];
            if (subform) {
              const nested = visit(subform);
              if (nested) return nested;
            }
          }
        }
      }
    }
    return undefined;
  };
  return visit(tree.root);
}

describe("AchieveForms defaults and calculated values", () => {
  it("evaluates today, expression and query-string defaults from converted corpus forms", () => {
    const form005 = converted("form-005");
    const date = field(form005, "date");
    expect(date.defaultValueExpression).toBe("today()");
    expect(achieveExtension(date)).toMatchObject({ defaultType: "today" });
    const engine005 = new FormEngine(structuredClone(form005), { now: "2026-12-22T10:30:00Z" });
    expect(engine005.getValue("date")).toBe("2026-12-22");
    expect(engine005.getValues().date).toBe("2026-12-22");

    const form004 = converted("form-004");
    const total = field(form004, "total");
    expect(total.defaultValueExpression).toBe("costTotal - RepairCodeDiscount");
    const engine004 = new FormEngine(structuredClone(form004));
    engine004.setValue("costTotal", 100);
    expect(engine004.getValue("total")).toBe(100);
    engine004.setValue("BinRepair", "Yes");
    engine004.setValue("validReference", "True");
    engine004.setValue("RepairCodeUsed", "False");
    engine004.setValue("discountAmount", 10);
    expect(engine004.getValue("RepairCodeDiscount")).toBe(10);
    expect(engine004.getValue("total")).toBe(90);
    expect(engine004.getResolvedValues().total).toBe(90);
    const initialEngine004 = new FormEngine(structuredClone(form004), {
      initialValues: {
        costTotal: 50,
        BinRepair: "Yes",
        validReference: "True",
        RepairCodeUsed: "False",
        discountAmount: 5,
      },
    });
    expect(initialEngine004.getValues().total).toBe(45);
    expect(initialEngine004.getResolvedValues().total).toBe(45);

    const form001 = converted("form-001");
    const product1 = field(form001, "product1");
    expect(product1.defaultValueExpression).toContain("empty(selectProduct)");
    const productEngine = new FormEngine(structuredClone(form001), { tokens: { product: "crownforms" } });
    expect(productEngine.getValue("product1")).toBe("crownforms");
    productEngine.setValue("selectProduct", "Dash forms");
    expect(productEngine.getValue("product1")).toBe("Dash forms");

    const whatWouldYouLike = field(form001, "whatWouldYouLike");
    expect(whatWouldYouLike.defaultValueExpression).toBe("token('whichService')");
    expect(achieveExtension(whatWouldYouLike)).toMatchObject({ defaultType: "text", defaultValueText: "{querystring:whichService}" });
    const queryEngine = new FormEngine(structuredClone(form001), {
      query: { whichService: "Flooding and drains" },
    });
    expect(queryEngine.getValues().whatWouldYouLike).toBe("Flooding and drains");
    const tokenEngine = new FormEngine(structuredClone(form001), {
      tokens: { whichService: "Make a new highways request" },
    });
    expect(tokenEngine.getValues().whatWouldYouLike).toBe("Make a new highways request");

    const literalForm: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "literal-defaults",
      name: "Literal defaults",
      sections: [
        {
          id: "main",
          title: "Main",
          fields: [
            { key: "literal", type: "text", label: "Literal", defaultValue: "Some literal text" },
            { key: "expression", type: "text", label: "Expression", defaultValueExpression: "upper(literal)" },
          ],
        },
      ],
    };
    const literalEngine = new FormEngine(literalForm);
    expect(literalEngine.getValues()).toMatchObject({ literal: "Some literal text", expression: "SOME LITERAL TEXT" });
  });

  it("preserves default props for reverse export", () => {
    const form005 = converted("form-005");
    const exported005 = exportToAchieveTree(structuredClone(form005));
    const exportedDate = findExportedField(exported005, "date");
    expect(exportedDate?.props).toMatchObject({
      defaultValue: "{today}",
      defaultType: "today",
      dateFormat: "dd/MM/yyyy",
    });

    const form001 = converted("form-001");
    const exported001 = exportToAchieveTree(structuredClone(form001));
    expect(findExportedField(exported001, "whatWouldYouLike")?.props).toMatchObject({
      defaultValueText: "{querystring:whichService}",
      defaultType: "text",
    });
    expect(findExportedField(exported001, "product1")?.props).toMatchObject({
      defaultValue: "if({productConfig/selectProduct} is '',{product},{productConfig/selectProduct})",
    });
  });
});

describe("AchieveForms reverse-export fidelity", () => {
  it("round-trips single-checkbox ticked values and original choice labels", () => {
    const form001 = converted("form-001");
    const isThisATest = field(form001, "isThisATest");
    expect(isThisATest.type).toBe("checkbox");
    expect(achieveExtension(isThisATest)).toMatchObject({
      tickedValue: "Is this a test?",
      originalChoiceLabel: "Click here if this is a test (only used for Service Design Request)",
    });
    const exported = exportToAchieveTree(structuredClone(form001));
    const exportedField = findExportedField(exported, "isThisATest");
    expect(exportedField?.props.listOfValues).toEqual([
      {
        label: "Click here if this is a test (only used for Service Design Request)",
        value: "Is this a test?",
      },
    ]);
    const reconverted = convertToForm(exported).form;
    expect(achieveExtension(field(reconverted, "isThisATest"))).toMatchObject({ tickedValue: "Is this a test?" });
  });

  it("retains lookup source and lookup run hints on export", () => {
    const form001 = converted("form-001");
    const getMessages = field(form001, "getMessages");
    expect(getMessages.lookup).toMatchObject({
      source: "6790b4c370c5e",
      parameters: { lookupCondition: "onDisplayInputChange", preventRunningOnInitialisation: false },
    });
    const exported = exportToAchieveTree(structuredClone(form001));
    const exportedField = findExportedField(exported, "getMessages");
    expect(exportedField?.type).toBe("autoLookup");
    expect(exportedField?.props).toMatchObject({
      lookup: "6790b4c370c5e",
      lookupCondition: "onDisplayInputChange",
      noResultsMessage: "",
      preventRunningOnInitialisation: false,
    });

    const dynamic = field(form001, "whatWouldYouLike");
    expect(dynamic.lookup?.parameters).toMatchObject({
      listSource: "lookup",
      lookupCondition: "onDisplayInputChange",
      preventRunningOnInitialisation: true,
    });
    const exportedDynamic = findExportedField(exported, "whatWouldYouLike");
    expect(exportedDynamic?.props).toMatchObject({
      lookup: "640a02eb6a28e",
      listSource: "lookup",
      lookupCondition: "onDisplayInputChange",
      preventRunningOnInitialisation: true,
    });

    const synthetic: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "lookup-export",
      name: "Lookup export",
      sections: [
        {
          id: "main",
          title: "Main",
          fields: [
            {
              key: "district",
              type: "select",
              label: "District",
              lookup: {
                source: "districts-lookup",
                parameters: {
                  lookupCondition: "onInputChange",
                  lookupButton: "searchAddress",
                  listSource: "lookup",
                  noResultsMessage: "No districts",
                  preventRunningOnInitialisation: true,
                  enableFilter: true,
                  disableEmptyValue: true,
                  retire: false,
                },
              },
            },
          ],
        },
      ],
    };
    const syntheticExported = exportToAchieveTree(synthetic);
    const district = findExportedField(syntheticExported, "district");
    expect(district?.props).toMatchObject({
      lookup: "districts-lookup",
      lookupCondition: "onInputChange",
      lookupButton: "searchAddress",
      listSource: "lookup",
      noResultsMessage: "No districts",
      preventRunningOnInitialisation: true,
      enableFilter: true,
      disableEmptyValue: true,
      retire: false,
    });
  });

  it("converts selectCondition mappings to visibility and preserves the mapping", () => {
    const form017 = converted("form-017");
    const otherActivities = field(form017, "otherActivities");
    const pleaseSpecify = field(form017, "pleaseSpecify");
    const need = field(form017, "need");
    const furtherDetails = field(form017, "furtherDetails");
    const tempStructure = field(form017, "tempStructure");
    expect(achieveExtension(otherActivities).selectCondition).toEqual({ pleaseSpecify: ["Other"] });
    expect(achieveExtension(need).selectCondition).toEqual({ furtherDetails: ["Other"] });
    expect(achieveExtension(tempStructure).selectCondition).toEqual({ tempstructure: ["Other"] });
    expect(pleaseSpecify.visibleWhen).toBe("contains(otherActivities, 'Other', true)");
    expect(furtherDetails.visibleWhen).toBe("contains(need, 'Other', true)");
    expect(tempStructure.visibleWhen).toBe("contains(tempStructure, 'Other', true)");

    const engine = new FormEngine(structuredClone(form017));
    expect(engine.isFieldVisible(pleaseSpecify)).toBe(false);
    engine.setValue("otherActivities", ["Other"]);
    expect(engine.isFieldVisible(pleaseSpecify)).toBe(true);
    expect(engine.isFieldVisible(furtherDetails)).toBe(false);
    engine.setValue("need", ["Other"]);
    expect(engine.isFieldVisible(furtherDetails)).toBe(true);
    const exported = exportToAchieveTree(structuredClone(form017));
    expect(findExportedField(exported, "otherActivities")?.props.selectCondition).toBe("{'pleaseSpecify':['Other']}");
  });

  it("preserves form-level props, submission flags, save config, sections and subform ids", () => {
    const tree = loadTree("form-001");
    const form = convertToForm(tree).form;
    const exported = exportToAchieveTree(structuredClone(form));
    expect(exported.root.props.id).toBe(tree.root.props.id);
    expect(exported.root.props.save).toEqual(tree.root.props.save);
    expect(exported.root.props.integrations).toEqual(tree.root.props.integrations);
    expect(exported.root.props.tags).toBe(tree.root.props.tags);
    expect(exported.root.props.category).toBe(tree.root.props.category);
    expect(exported.root.props.submission).toMatchObject({
      message: tree.root.props.submission?.message,
      continue: tree.root.props.submission?.continue,
      api: tree.root.props.submission?.api,
      condition: tree.root.props.submission?.condition,
      showDownload: tree.root.props.submission?.showDownload,
      showMessage: tree.root.props.submission?.showMessage,
      serverSubmit: tree.root.props.submission?.serverSubmit,
      newPaymentMethod: tree.root.props.submission?.newPaymentMethod,
      prefix: tree.root.props.submission?.prefix,
    });
    const rawSection = tree.root.sections[0]!;
    const exportedSection = exported.root.sections[0]!;
    expect(exportedSection.id).toBe(rawSection.id);
    expect(exportedSection.url).toBe(rawSection.url);
    expect(exportedSection.props).toMatchObject({
      hideCancel: rawSection.props.hideCancel,
      validationLookup: rawSection.props.validationLookup,
      validationInputs: rawSection.props.validationInputs,
    });

    const rawSubformField = tree.root.sections
      .flatMap((section) => section.fields)
      .find((candidate) => candidate.type === "subform")!;
    const rawFormId = String(rawSubformField.props.formId ?? rawSubformField.props.form);
    const reconverted = convertToForm(exported).form;
    const subformField = allFields(reconverted).find((candidate) => candidate.type === "group" || candidate.type === "repeater");
    expect(subformField).toBeDefined();
    expect(typeof achieveExtension(subformField!).formId).toBe("string");
    expect(achieveExtension(subformField!).formId).toBe(rawFormId);
    expect(exported.subforms[rawFormId]).toBeDefined();
    expect(exported.subforms[rawFormId]!.props).toMatchObject({ id: rawFormId, isSubform: true });

    const form002 = converted("form-002");
    const exported002 = exportToAchieveTree(structuredClone(form002));
    expect(exported002.root.props.save).toEqual(loadTree("form-002").root.props.save);
    expect(exported002.root.props.submission).toMatchObject(
      loadTree("form-002").root.props.submission as Record<string, unknown>,
    );
  });

  it("emits mandatory AND mandatoryCondition instead of dropping mandatory", () => {
    const form001 = converted("form-001");
    const telephoneInsurance = field(form001, "telephoneInsurance");
    expect(telephoneInsurance.required).toBe(true);
    expect(telephoneInsurance.requiredWhen).toBeDefined();
    const exported = exportToAchieveTree(structuredClone(form001));
    const exportedField = findExportedField(exported, "telephoneInsurance");
    expect(exportedField?.props.mandatory).toBe(true);
    expect(exportedField?.props.mandatoryCondition).toBeDefined();
    const reconverted = convertToForm(exported).form;
    const round = field(reconverted, "telephoneInsurance");
    expect(round.required).toBe(true);
    expect(round.requiredWhen).toBeDefined();
    const engine = new FormEngine(structuredClone(reconverted));
    expect(engine.isFieldRequired(round)).toBe(true);
  });

  it("restores Achieve field types and type-specific props on export", () => {
    const form: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "field-types",
      name: "Field types",
      sections: [
        {
          id: "main",
          title: "Main",
          fields: [
            {
              key: "password1",
              type: "text",
              label: "Password",
              extensions: { achieve: { type: "password" } },
            },
            {
              key: "spacer1",
              type: "divider",
              label: "",
              extensions: { achieve: { type: "spacer", height: 48 } },
            },
            {
              key: "range1",
              type: "number",
              label: "Range",
              validation: { min: 1, max: 10 },
              extensions: { achieve: { type: "range", stepValue: 2, decimalPlaces: 1 } },
            },
            {
              key: "secret",
              type: "hidden",
              label: "Secret",
              extensions: { achieve: { type: "hidden" } },
            },
          ],
        },
      ],
    };
    const exported = exportToAchieveTree(form);
    const fields = Object.fromEntries(exported.root.sections[0]!.fields.map((entry) => [entry.props.dataName, entry]));
    expect(fields.password1?.type).toBe("password");
    expect(fields.spacer1?.type).toBe("spacer");
    expect(fields.spacer1?.props.height).toBe(48);
    expect(fields.range1?.type).toBe("range");
    expect(fields.range1?.props).toMatchObject({ minimum: 1, maximum: 10, stepValue: 2, decimalPlaces: 1 });
    expect(fields.secret?.type).toBe("hidden");
    expect(fields.secret?.props.hidden).toBe(true);

    const reconverted = convertToForm(exported).form;
    expect(field(reconverted, "password1").extensions?.achieve).toMatchObject({ type: "password" });
    expect(field(reconverted, "spacer1").extensions?.achieve).toMatchObject({ type: "spacer", height: 48 });
    expect(field(reconverted, "range1").validation).toMatchObject({ min: 1, max: 10 });
    expect(field(reconverted, "range1").extensions?.achieve).toMatchObject({ type: "range", stepValue: 2, decimalPlaces: 1 });
    expect(field(reconverted, "secret").type).toBe("hidden");
  });

  it("preserves raw field, section and subform properties across convert/export", () => {
    const form004 = converted("form-004");
    const total = field(form004, "total");
    expect(total.prefix).toBe("£");
    expect(achieveExtension(total).properties).toMatchObject({
      prefix: "£",
      decimalPlaces: "2",
      numberToText: false,
      separatedDateDefaultValue: { day: "", month: "", year: "" },
    });
    const exported004 = exportToAchieveTree(structuredClone(form004));
    const exportedTotal = findExportedField(exported004, "total");
    expect(exportedTotal?.props).toMatchObject({
      prefix: "£",
      decimalPlaces: "2",
      numberToText: false,
      separatedDateDefaultValue: { day: "", month: "", year: "" },
    });

    const form001 = converted("form-001");
    const rawTree = loadTree("form-001");
    const rawValues = new Map<string, Record<string, unknown>>();
    const collectRaw = (model: FormTree["root"], prefix: string): void => {
      for (const section of model.sections ?? []) {
        for (const entry of section.fields ?? []) {
          const name = entry.props?.dataName;
          if (typeof name === "string") rawValues.set(`${prefix}/${name}`, entry.props as Record<string, unknown>);
          if (entry.type === "subform") {
            const subId = String(entry.props.formId ?? entry.props.form ?? "");
            const subform = rawTree.subforms[subId];
            if (subform) collectRaw(subform, `${prefix}/${subId}`);
          }
        }
      }
    };
    collectRaw(rawTree.root, "root");
    const exported001 = exportToAchieveTree(structuredClone(form001));
    const exportedByName = new Map<string, Record<string, unknown>>();
    const collectExported = (model: FormTree["root"], prefix: string): void => {
      for (const section of model.sections ?? []) {
        for (const entry of section.fields ?? []) {
          const name = entry.props?.dataName;
          if (typeof name === "string") exportedByName.set(`${prefix}/${name}`, entry.props as Record<string, unknown>);
          if (entry.type === "subform") {
            const subId = String(entry.props.formId ?? "");
            const subform = exported001.subforms[subId];
            if (subform) collectExported(subform, `${prefix}/${subId}`);
          }
        }
      }
    };
    collectExported(exported001.root, "root");
    const preservedKeys = [
      "dateFormat",
      "timeFormat",
      "displayAsSeparated",
      "separatedDateDefaultValue",
      "richMode",
      "richType",
      "richTheme",
      "launchCamera",
      "fileTypeHelpText",
      "otherExtensions",
      "tablePosition",
      "totalColumn",
      "disableAdd",
      "disableEdit",
      "disableDelete",
      "disableAddOnCalculations",
      "popupTitle",
      "styleAsButton",
      "hideWhenBlank",
      "enableFilter",
      "outputFormat",
      "currencyPrefix",
      "lengthCount",
      "decimalPlaces",
      "numberToText",
      "showSeconds",
      "prefix",
      "suffix",
    ];
    let checked = 0;
    for (const [name, rawProps] of rawValues) {
      const exportedProps = exportedByName.get(name);
      if (!exportedProps) continue;
      for (const key of preservedKeys) {
        if (!(key in rawProps)) continue;
        expect(exportedProps[key], `${name}.${key}`).toEqual(rawProps[key]);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(50);

    const synthetic: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "raw-props",
      name: "Raw props",
      sections: [
        {
          id: "main",
          title: "Main",
          fields: [
            {
              key: "custom",
              type: "text",
              label: "Custom",
              extensions: {
                achieve: {
                  type: "text",
                  properties: {
                    customVendorFlag: true,
                    dateFormat: "dd/MM/yyyy",
                    styleAsButton: true,
                    richMode: "html",
                    popupTitle: "Popup",
                    mapTileService: "google",
                  },
                },
              },
            },
          ],
        },
      ],
    };
    const exportedSynthetic = exportToAchieveTree(synthetic);
    expect(exportedSynthetic.root.sections[0]!.fields[0]!.props).toMatchObject({
      customVendorFlag: true,
      dateFormat: "dd/MM/yyyy",
      styleAsButton: true,
      richMode: "html",
      popupTitle: "Popup",
      mapTileService: "google",
    });
  });

  it("round-trips dateDiff/timeDiff export order and units with equal evaluation", () => {
    expect(formatAchieveExpression(parseCrownFormula("dateDiff(a, b, 'days')"))).toBe("datediff(d, {b}, {a})");
    expect(formatAchieveExpression(parseCrownFormula("dateDiff(a, b, 'fullYears')"))).toBe("datediff(fy, {b}, {a})");
    expect(formatAchieveExpression(parseCrownFormula("timeDiff(a, b, 'hours')"))).toBe("timediff(h, {b}, {a})");
    const translated = translateAchieveExpression("datediff(fy, {today}, {dob})").expression!;
    expect(translated).toBe("dateDiff(dob, today(), 'fullYears')");
    const context: CrownFormulaContext = {
      resolve: (key) => (key === "dob" ? "2000-12-22" : undefined),
      now: new Date("2026-12-22T10:30:00Z"),
    };
    expect(evaluateCrownFormula(translated, context)).toBe(26);
    expect(evaluateCrownFormula(translateAchieveExpression("datediff(d, {later}, {earlier})").expression!, {
      resolve: (key) => (key === "later" ? "2026-12-22" : key === "earlier" ? "2026-12-20" : undefined),
    })).toBe(2);
    const roundTrip = translateAchieveExpression(
      formatAchieveExpression(parseCrownFormula("dateDiff(start, end, 'days')")),
    ).expression!;
    expect(
      evaluateCrownFormula(roundTrip, {
        resolve: (key) => (key === "start" ? "2026-12-01" : key === "end" ? "2026-12-22" : undefined),
      }),
    ).toBe(21);
  });

  it("exports calculated formulas as defaultValue expressions and reports invalid export expressions", () => {
    const form: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "calculated-export",
      name: "Calculated export",
      sections: [
        {
          id: "main",
          title: "Main",
          fields: [
            { key: "start", type: "date", label: "Start" },
            { key: "end", type: "date", label: "End" },
            { key: "days", type: "calculated", label: "Days", formula: "dateDiff(start, end, 'days')", readOnly: true },
            {
              key: "broken",
              type: "calculated",
              label: "Broken",
              formula: "sumBy(items, 'amount')",
              readOnly: true,
            },
            { key: "invalid", type: "text", label: "Invalid", visibleWhen: "start ==" },
          ],
        },
      ],
    };
    const detailed = exportToAchieveTreeWithIssues(form);
    expect(detailed.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["achieve-export-unsupported-expression", "achieve-export-formula"]),
    );
    const days = findExportedField(detailed.tree, "days");
    expect(days?.props.readOnly).toBe(true);
    expect(days?.props.defaultValue).toBe("datediff(d, {end}, {start})");
    const broken = findExportedField(detailed.tree, "broken");
    expect(broken?.props.defaultValue).toBeUndefined();
    const invalid = findExportedField(detailed.tree, "invalid");
    expect(invalid?.props.displayCondition).toBeUndefined();

    const exported = exportToAchieveTree(form);
    const exportedIssues = (exported as FormTree & { issues?: unknown[] }).issues;
    expect(exportedIssues?.length ?? 0).toBeGreaterThan(0);
    expect(Object.keys(exported)).toEqual(["root", "subforms"]);
    const reconverted = convertToForm(exported).form;
    const roundDays = field(reconverted, "days");
    expect(roundDays.readOnly).toBe(true);
    expect(roundDays.defaultValueExpression).toBe("dateDiff(start, end, 'days')");
    const engine = new FormEngine(structuredClone(reconverted), { initialValues: { start: "2026-12-01", end: "2026-12-22" } });
    expect(engine.getResolvedValues().days).toBe(21);
  });

  it("preserves nested subform paths and colon tokens when exporting", () => {
    const form006 = converted("form-006");
    const flatField = field(form006, "flat_2");
    expect(flatField.visibleWhen).toContain("token('Choose_Address:flat')");
    expect(achieveExtension(flatField).sourcePath).toBe("customerDetails/flat");
    const exported = exportToAchieveTree(structuredClone(form006));
    const allExportedFields = Object.values(exported.subforms).flatMap((subform) =>
      subform.sections.flatMap((section) => section.fields),
    );
    const customerGroup = allFields(form006).find(
      (candidate) => candidate.type === "group" && (candidate.children ?? []).some((child) => child.key === "flat_2"),
    );
    const customerFormId = String(achieveExtension(customerGroup!).formId ?? "");
    const customerForm = exported.subforms[customerFormId];
    const exportedFlat = customerForm?.sections
      .flatMap((section) => section.fields)
      .find((candidate) => candidate.props.dataName === "flat");
    expect(exportedFlat?.props.displayCondition).toContain("{Choose_Address:flat}");
    expect(allExportedFields.some((candidate) => candidate.props.dataName === "flat")).toBe(true);

    const form001 = converted("form-001");
    expect(achieveExtension(field(form001, "product1"))).toBeDefined();
    const exported001 = exportToAchieveTree(structuredClone(form001));
    const product1 = findExportedField(exported001, "product1");
    expect(product1?.props.defaultValue).toContain("{productConfig/selectProduct}");
    const productConfig = findExportedField(exported001, "productConfig");
    expect(productConfig?.props.formId).toBeDefined();
  });
});

describe("AchieveForms expression follow-up", () => {
  function translate(source: string): string {
    const result = translateAchieveExpression(source);
    expect(result.issues, source).toEqual([]);
    return result.expression!;
  }

  function context(values: Record<string, unknown> = {}): CrownFormulaContext {
    return {
      resolve: (name) => values[name],
      now: new Date("2026-12-22T10:30:00Z"),
    };
  }

  it("maps date/time tokens to Crown functions and preserves field precedence", () => {
    expect(translate("{today}")).toBe("today()");
    expect(translate("{current_date}")).toBe("today()");
    expect(translate("{now}")).toBe("now()");
    expect(translate("{current_datetime}")).toBe("now()");
    expect(translate("{current_time}")).toBe("timeFormat(now(), 'HH:mm:ss')");
    expect(translate("{current_day}")).toBe("dayName(today())");
    expect(translateAchieveExpression("{today}", undefined, { fieldTokens: ["today"] }).expression).toBe("today");
    expect(translateAchieveExpression("{current_time}", undefined, { fieldTokens: ["current_time"] }).expression).toBe(
      "current_time",
    );

    const form010 = converted("form-010");
    const statictext4 = field(form010, "statictext4");
    expect(statictext4.visibleWhen).toContain("timeFormat(now(), 'HH:mm:ss') >= '17:00:00'");
    expect(compileCrownFormula(statictext4.visibleWhen!).error).toBeUndefined();
    const evening = new FormEngine(structuredClone(form010), {
      now: "2026-12-22T18:30:00Z",
      initialValues: { Issue: "Sandbags" },
    });
    expect(evening.isFieldVisible(statictext4)).toBe(true);
    const midday = new FormEngine(structuredClone(form010), {
      now: "2026-12-22T12:00:00Z",
      initialValues: { Issue: "Sandbags" },
    });
    expect(midday.isFieldVisible(statictext4)).toBe(false);

    const form001 = converted("form-001");
    const dateHtml = allFields(form001).find((candidate) => candidate.visibleWhen?.includes("today() >="));
    expect(dateHtml).toBeDefined();
    expect(compileCrownFormula(dateHtml!.visibleWhen!).error).toBeUndefined();
    expect(
      evaluateCrownFormula(dateHtml!.visibleWhen!, context({ gStart: "2026-12-01", gEnd: "2026-12-31" })),
    ).toBe(true);
  });

  it("maps token modifiers and special prefixes, not fabricating field_modifier names", () => {
    expect(translate("{a:value}")).toBe("a");
    expect(translate("{a:select}")).toBe("a");
    expect(translate("{a:text}")).toBe("a");
    expect(translate("{a:display}")).toBe("display(a)");
    expect(translate("{a:label}")).toBe("label(a)");
    expect(translate("{a:unknown}")).toBe("token('a:unknown')");
    expect(translate("{#TTS}")).toBe("token('#TTS')");
    expect(translate("{querystring:whichService}")).toBe("token('whichService')");
    expect(formatAchieveExpression(parseCrownFormula("token('#TTS')"))).toBe("{#TTS}");
    expect(formatAchieveExpression(parseCrownFormula("token('a:unknown')"))).toBe("{a:unknown}");
    expect(formatAchieveExpression(parseCrownFormula("token('whichService')"))).toBe("{querystring:whichService}");
  });

  it("emits valid AchieveForms lists, special functions and validates exported expressions", () => {
    const inExpression = formatAchieveExpression(parseCrownFormula("status in ['open', 'pending']"));
    expect(inExpression).toBe("({status}) in ('open, pending')");
    expect(compileExpression(inExpression).error).toBeUndefined();
    const notInExpression = formatAchieveExpression(parseCrownFormula("status not in ['closed']"));
    expect(notInExpression).toBe("({status}) notin ('closed')");
    expect(compileExpression(notInExpression).error).toBeUndefined();
    const mixedInExpression = formatAchieveExpression(parseCrownFormula("status in [other, 'closed']"));
    expect(compileExpression(mixedInExpression).error).toBeUndefined();

    expect(formatAchieveExpression(parseCrownFormula("today()"))).toBe("{today}");
    expect(formatAchieveExpression(parseCrownFormula("now()"))).toBe("{now}");
    expect(formatAchieveExpression(parseCrownFormula("timeFormat(now(), 'HH:mm:ss')"))).toBe("{current_time}");
    expect(formatAchieveExpression(parseCrownFormula("dayName(today())"))).toBe("{current_day}");
    expect(formatAchieveExpression(parseCrownFormula("display(choice)"))).toBe("{choice:display}");
    expect(formatAchieveExpression(parseCrownFormula("label(choice)"))).toBe("{choice:label}");
    expect(formatAchieveExpression(parseCrownFormula("token('ref')"))).toBe("{querystring:ref}");
    expect(formatAchieveExpression(parseCrownFormula("addDays(d, 7)"))).toBe("({d}) + (7) days");
    expect(formatAchieveExpression(parseCrownFormula("addWorkdays(d, -2)"))).toBe("({d}) + (-2) workdays");
    expect(formatAchieveExpression(parseCrownFormula("coalesce(a, b, c)"))).toBe(
      "if(({a}) is (''), if(({b}) is (''), {c}, {b}), {a})",
    );
    expect(formatAchieveExpression(parseCrownFormula("flag ? 'yes' : 'no'"))).toBe("if({flag}, 'yes', 'no')");
    for (const source of [
      "status in ['open', 'pending']",
      "coalesce(a, b, c)",
      "flag ? 'yes' : 'no'",
      "addDays(d, 7) > today()",
    ]) {
      const formatted = formatAchieveExpression(parseCrownFormula(source));
      expect(compileExpression(formatted).error, formatted).toBeUndefined();
    }

    const form: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "export-specials",
      name: "Export specials",
      sections: [
        {
          id: "main",
          title: "Main",
          fields: [
            { key: "start", type: "date", label: "Start" },
            { key: "future", type: "text", label: "Future", visibleWhen: "addDays(start, 7) > today()" },
            {
              key: "coalesced",
              type: "text",
              label: "Coalesced",
              defaultValueExpression: "coalesce(start, 'fallback')",
            },
          ],
        },
      ],
    };
    const detailed = exportToAchieveTreeWithIssues(form);
    expect(detailed.issues).toEqual([]);
    expect(findExportedField(detailed.tree, "future")?.props.displayCondition).toBe(
      "(({start}) + (7) days) > ({today})",
    );
    expect(findExportedField(detailed.tree, "coalesced")?.props.defaultValue).toBe(
      "if(({start}) is (''), 'fallback', {start})",
    );
  });

  it("exports subform child identifiers as token paths", () => {
    const form: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "subform-paths",
      name: "Subform paths",
      sections: [
        {
          id: "main",
          title: "Main",
          fields: [
            {
              key: "items",
              type: "group",
              label: "Items",
              children: [{ key: "name", type: "text", label: "Name" }],
            },
            { key: "summary", type: "text", label: "Summary", visibleWhen: "name == 'x'" },
          ],
        },
      ],
    };
    const exported = exportToAchieveTree(form);
    const summary = findExportedField(exported, "summary");
    expect(summary?.props.displayCondition).toBe("({items/name}) is ('x')");
    expect(compileExpression(String(summary?.props.displayCondition)).error).toBeUndefined();
    const reconverted = convertToForm(exported).form;
    expect(field(reconverted, "summary").visibleWhen).toBe("text(name) == text('x')");
  });

  it("guards division and modulo by string zero and normalizes empty comparisons", () => {
    expect(translate("{a} / {b}")).toBe("if(number(b) == 0, 0, a / b)");
    expect(translate("{a} % {b}")).toBe("if(number(b) == 0, 0, a % b)");
    expect(translate("{a} is ''")).toBe("empty(a)");
    expect(translate("{a} isnt ''")).toBe("notEmpty(a)");

    expect(
      evaluateCrownFormula(translate("{a} / {b}"), context({ a: 10, b: "0" })),
    ).toBe(0);
    expect(
      evaluateCrownFormula(translate("{a} % {b}"), context({ a: 10, b: "0" })),
    ).toBe(0);
    expect(
      evaluateCrownFormula(translate("{a} / {b}"), context({ a: 10, b: "2" })),
    ).toBe(5);

    expect(evaluateCrownFormula(translate("{a} is ''"), context({ a: [] }))).toBe(true);
    expect(evaluateCrownFormula(translate("{a} is ''"), context({ a: {} }))).toBe(true);
    expect(evaluateCrownFormula(translate("{a} is ''"), context({ a: " " }))).toBe(true);
    expect(evaluateCrownFormula(translate("{a} isnt ''"), context({ a: ["x"] }))).toBe(true);
    // Array containment uses exact item matching in Crown Expression; substring
    // matching applies to scalar strings. This documents the chosen behavior.
    expect(evaluateCrownFormula(translate("{a} contains 'Other'"), context({ a: ["Other"] }))).toBe(true);
    expect(evaluateCrownFormula(translate("{a} contains 'Other'"), context({ a: ["Something else"] }))).toBe(false);
    expect(evaluateCrownFormula(translate("{a} icontains 'other'"), context({ a: "Something Other" }))).toBe(true);
  });
});
