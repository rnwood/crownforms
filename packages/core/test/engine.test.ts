import { describe, expect, it, vi } from "vitest";
import { AchieveFormEngine, type AchieveField, type AchieveForm, type AchieveSection, type FormTree } from "../src";

function field(type: string, dataName: string, props: Record<string, unknown> = {}): AchieveField {
  return { type, props: { dataName, label: dataName, ...props } } as AchieveField;
}

function section(name: string, fields: AchieveField[], props: Record<string, unknown> = {}): AchieveSection {
  return { name, props: props as AchieveSection["props"], fields };
}

function form(name: string, sections: AchieveSection[], props: Record<string, unknown> = {}): AchieveForm {
  return { formName: name, props: { id: `AF-Form-${name.replace(/\W+/g, "-").toLowerCase()}`, ...props } as AchieveForm["props"], sections };
}

function tree(sections: AchieveSection[], subforms: Record<string, AchieveForm> = {}, props: Record<string, unknown> = {}): FormTree {
  return { root: form("Test form", sections, props), subforms };
}

function setup(sections: AchieveSection[], options: ConstructorParameters<typeof AchieveFormEngine>[1] = {}, subforms: Record<string, AchieveForm> = {}) {
  return new AchieveFormEngine(tree(sections, subforms), { now: "2026-12-22T10:30:45Z", ...options });
}

function visibleFields(engine: AchieveFormEngine) {
  const result: ReturnType<AchieveFormEngine["getSnapshot"]>["sections"][number]["fields"] = [];
  const walk = (sections: ReturnType<AchieveFormEngine["getSnapshot"]>["sections"]) => {
    for (const s of sections) {
      if (!s.visible) continue;
      for (const f of s.fields) {
        if (!f.visible) continue;
        if (f.instances) for (const i of f.instances) walk(i.sections);
        else result.push(f);
      }
    }
  };
  walk(engine.getSnapshot().sections);
  return result;
}

describe("AchieveFormEngine defaults and visibility", () => {
  it("applies literal, token, today and expression defaults", () => {
    const engine = setup(
      [
        section("One", [
          field("text", "literal", { defaultValue: "Hello", defaultType: "specific" }),
          field("text", "fromQuery", { defaultValueText: "{querystring:ref}", defaultType: "text" }),
          field("date", "date", { defaultValue: "{today}", defaultType: "today" }),
          field("text", "combined", { defaultValue: "{first} + ' ' + {last}" }),
          field("number", "number", { defaultValue: "42" }),
          field("checkbox", "single", { listOfValues: [{ label: "I agree", value: "yes" }], defaultValue: false, defaultType: "specific" }),
          field("checkbox", "multi", { listOfValues: [{ label: "A", value: "a" }, { label: "B", value: "b" }], defaultValue: [] }),
          field("text", "first", { defaultValue: "Ada" }),
          field("text", "last", { defaultValue: "Lovelace" }),
        ]),
      ],
      { query: { ref: "REF-9" }, tokens: { case_ref: "CASE-1" } },
    );
    const snap = engine.getSnapshot();
    expect(snap.values.literal).toBe("Hello");
    expect(snap.values.fromQuery).toBe("REF-9");
    expect(snap.values.date).toBe("2026-12-22");
    expect(snap.values.combined).toBe("Ada Lovelace");
    expect(snap.values.number).toBe(42);
    expect(snap.values.single).toBe(false);
    expect(snap.values.multi).toEqual([]);
    expect(engine.resolveToken("today")).toBe("2026-12-22");
    expect(engine.resolveToken("current_time")).toBe("10:30:45");
    expect(engine.resolveToken("case_ref")).toBe("CASE-1");
    expect(engine.resolveToken("querystring:ref")).toBe("REF-9");
  });

  it("interpolates tokens in labels and hints", () => {
    const engine = setup([
      section("One", [
        field("text", "name", { label: "Your name" }),
        field("text", "greeting", { label: "Hello {name}", helpText: "Signed in as {name}" }),
      ]),
    ]);
    engine.setValue("name", "Sam");
    const [greeting] = visibleFields(engine).filter((f) => f.key === "greeting");
    expect(greeting?.label).toBe("Hello Sam");
    expect(greeting?.hint).toBe("Signed in as Sam");
  });

  it("evaluates conditional display, required and read-only rules", () => {
    const engine = setup([
      section("One", [
        field("radio", "choice", { listOfValues: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }] }),
        field("text", "details", { displayCondition: "{choice} is 'yes'", mandatoryCondition: "{choice} is 'yes'" }),
        field("text", "readOnlyWhenNo", { readonlyCondition: "{choice} is 'no'" }),
        field("text", "alwaysReadOnly", { readOnly: true }),
        field("text", "hidden", { hidden: true }),
      ]),
      section("Hidden section", [field("text", "inside", {})], { displayCondition: "1 = 2" }),
    ]);
    expect(visibleFields(engine).map((f) => f.key)).toEqual(["choice", "readOnlyWhenNo", "alwaysReadOnly"]);
    expect(visibleFields(engine).find((f) => f.key === "readOnlyWhenNo")?.readOnly).toBe(false);
    expect(engine.getSnapshot().visibleSections.map((s) => s.title)).toEqual(["One"]);

    engine.setValue("choice", "yes", { touch: true });
    const detail = visibleFields(engine).find((f) => f.key === "details")!;
    expect(detail.required).toBe(true);
    expect(visibleFields(engine).find((f) => f.key === "readOnlyWhenNo")?.readOnly).toBe(false);
    expect(engine.validateAll().map((e) => e.key)).toEqual(["details"]);

    engine.setValue("choice", "no", { touch: true });
    expect(visibleFields(engine).some((f) => f.key === "details")).toBe(false);
    expect(visibleFields(engine).find((f) => f.key === "readOnlyWhenNo")?.readOnly).toBe(true);
    expect(engine.validateAll().some((e) => e.key === "details")).toBe(false);
  });

  it("supports AchieveForms selectCondition object syntax", () => {
    const engine = setup([
      section("One", [
        field("checkbox", "activities", {
          listOfValues: [{ label: "Other", value: "Other" }, { label: "Something else", value: "Something else" }],
        }),
        field("text", "otherActivities", { selectCondition: "{'activities':['Other']}" }),
      ]),
    ]);
    expect(visibleFields(engine).some((f) => f.key === "otherActivities")).toBe(false);
    engine.setValue("activities", ["Other"], { touch: true });
    expect(visibleFields(engine).some((f) => f.key === "otherActivities")).toBe(true);
    engine.setValue("activities", [], { touch: true });
    expect(visibleFields(engine).some((f) => f.key === "otherActivities")).toBe(false);
  });

  it("drops malformed defaults back to literal text or empty without throwing", () => {
    const engine = setup([
      section("One", [
        field("text", "url", { defaultValue: "https://example.test/a?b=1" }),
        field("text", "plain", { defaultValue: "Some plain text", defaultType: "text" }),
        field("text", "broken", { defaultValue: "if({missing} is 'x'", defaultType: "text" }),
      ]),
    ]);
    const snap = engine.getSnapshot();
    expect(snap.values.url).toBe("https://example.test/a?b=1");
    expect(snap.values.plain).toBe("Some plain text");
    expect(snap.values.broken).toContain("if({missing}");
    expect(snap.diagnostics.some((d) => d.code === "expression-error")).toBe(true);
  });
});

describe("AchieveFormEngine validation", () => {
  it("does not reveal errors until a field is touched or validation runs", () => {
    const engine = setup([section("One", [field("text", "name", { mandatory: true, mandatoryMessage: "Enter your name" })])]);
    expect(engine.getSnapshot().errorList).toEqual([]);
    engine.setValue("name", "A");
    expect(engine.getSnapshot().errorList).toEqual([]);
    engine.setValue("name", "");
    expect(engine.getSnapshot().errorList).toEqual([]);
    engine.touch("name");
    expect(engine.getSnapshot().errorList).toEqual([
      { key: "name", message: "Enter your name", targetId: "cf-name", sectionKey: "s1-one", topSectionKey: "s1-one" },
    ]);
  });

  it("validates required fields, lengths, masks and custom conditions", () => {
    const engine = setup([
      section("One", [
        field("text", "required", { mandatory: true, mandatoryMessage: "Required!" }),
        field("text", "min", { minimumLength: "3", minimumLengthMessage: "At least _min_length_ characters" }),
        field("text", "max", { maximumLength: "5", maximumLengthMessage: "No more than _max_length_ characters" }),
        field("text", "email", {
          validationMask: "/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/i",
          validationMaskMessage: "Enter a valid _validation_mask_",
          validationMaskMessageValue: "email address",
        }),
        field("text", "custom", { validationCondition: "{custom} != 'bad'", validationConditionMessage: "That value is not allowed" }),
      ]),
    ]);
    engine.setValue("min", "ab");
    engine.setValue("max", "abcdef");
    engine.setValue("email", "not-an-email");
    engine.setValue("custom", "bad");
    const errors = Object.fromEntries(engine.validateAll().map((error) => [error.key, error.message]));
    expect(errors).toEqual({
      required: "Required!",
      min: "At least 3 characters",
      max: "No more than 5 characters",
      email: "Enter a valid email address",
      custom: "That value is not allowed",
    });
    engine.setValue("required", "ok");
    engine.setValue("min", "abc");
    engine.setValue("max", "abcde");
    engine.setValue("email", "a@b.co");
    engine.setValue("custom", "good");
    expect(engine.validateAll()).toEqual([]);
  });

  it("validates numeric, date and time bounds", () => {
    const engine = setup([
      section("One", [
        field("number", "age", { minimumValue: "0", maximumValue: "120", minimumValueMessage: "Min _min_value_", maximumValueMessage: "Max _max_value_" }),
        field("number", "count", { minimumValue: "{minCount}", maximumValue: "5" }),
        field("date", "past", { maximumValue: "{today}", maximumValueMessage: "Must be on or before _max_value_" }),
        field("date", "future", { minimumValue: "{today}", minimumValueMessage: "Must be on or after _min_value_" }),
        field("date", "invalidDate", {}),
        field("datetime", "dt", {}),
        field("time", "time", {}),
        field("text", "minCount", { defaultValue: "2", hidden: true }),
      ]),
    ]);
    engine.setValue("age", -1);
    engine.setValue("count", 1);
    engine.setValue("past", "2026-12-23");
    engine.setValue("future", "2026-12-21");
    engine.setValue("invalidDate", "2026-02-31");
    engine.setValue("dt", "2026-12-22T25:00");
    engine.setValue("time", "24:00");
    const errors = Object.fromEntries(engine.validateAll().map((error) => [error.key, error.message]));
    expect(errors.age).toBe("Min 0");
    expect(errors.count).toBe("The value must be 2 or more");
    expect(errors.past).toBe("Must be on or before 2026-12-22");
    expect(errors.future).toBe("Must be on or after 2026-12-22");
    expect(errors.invalidDate).toBe("Enter a valid date");
    expect(errors.dt).toBe("Enter a valid date and time");
    expect(errors.time).toBe("Enter a valid time");

    engine.setValue("age", 37);
    engine.setValue("count", 3);
    engine.setValue("past", "2026-12-22");
    engine.setValue("future", "2026-12-22");
    engine.setValue("invalidDate", "2024-02-29");
    engine.setValue("dt", "2026-12-22T23:59");
    engine.setValue("time", "23:59");
    expect(engine.validateAll()).toEqual([]);
  });

  it("validates choice counts, single checkboxes and uploads", () => {
    const file = (name: string, size: number) => ({ name, size });
    const engine = setup([
      section("One", [
        field("checkbox", "agree", { mandatory: true, listOfValues: [{ label: "I agree", value: "yes" }], mandatoryMessage: "You must agree" }),
        field("checkbox", "choices", {
          listOfValues: [{ label: "A", value: "a" }, { label: "B", value: "b" }, { label: "C", value: "c" }],
          minimumChoices: "1",
          maximumChoices: "2",
          minimumChoicesMessage: "Choose at least _min_value_",
          maximumChoicesMessage: "Choose no more than _max_value_",
        }),
        field("upload", "files", {
          maximumNumberOfFiles: "2",
          maximumFileSize: "1",
          fileType: [".pdf", ".docx"],
          maximumNumberOfFilesMessage: "Too many files",
          maximumFileSizeMessage: "Too big",
          fileTypeMessage: "Wrong type",
        }),
      ]),
    ]);
    engine.setValue("choices", []);
    engine.setValue("files", [file("a.pdf", 10), file("b.pdf", 10), file("c.pdf", 10)]);
    let errors = Object.fromEntries(engine.validateAll().map((error) => [error.key, error.message]));
    expect(errors.agree).toBe("You must agree");
    expect(errors.choices).toBe("Choose at least 1");
    expect(errors.files).toBe("Too many files");

    engine.setValue("agree", true);
    engine.setValue("choices", ["a", "b", "c"]);
    engine.setValue("files", [file("a.pdf", 2 * 1024 * 1024)]);
    errors = Object.fromEntries(engine.validateAll().map((error) => [error.key, error.message]));
    expect(errors.choices).toBe("Choose no more than 2");
    expect(errors.files).toBe("Too big");

    engine.setValue("choices", ["a"]);
    engine.setValue("files", [file("a.exe", 10)]);
    errors = Object.fromEntries(engine.validateAll().map((error) => [error.key, error.message]));
    expect(errors.files).toBe("Wrong type");
    engine.setValue("files", [file("a.pdf", 10), file("b.docx", 20)]);
    expect(engine.validateAll()).toEqual([]);
  });

  it("evaluates section-level validation expressions", () => {
    const engine = setup([
      section(
        "One",
        [field("text", "a"), field("text", "b")],
        { validation: "{a} = {b}", validationMessage: "Values must match" },
      ),
    ]);
    engine.setValue("a", "one");
    engine.setValue("b", "two");
    const errors = engine.validateSection("s1-one");
    expect(errors.map((e) => e.message)).toEqual(["Values must match"]);
    expect(errors[0]?.targetId).toBe("cf-s1-one-section-error");
    engine.setValue("b", "one");
    expect(engine.validateSection("s1-one")).toEqual([]);
  });

  it("validates only the selected section until all fields are validated", () => {
    const engine = setup([
      section("One", [field("text", "one", { mandatory: true })]),
      section("Two", [field("text", "two", { mandatory: true })]),
    ]);
    const sectionOneErrors = engine.validateSection("s1-one");
    expect(sectionOneErrors.map((e) => e.key)).toEqual(["one"]);
    expect(engine.getSnapshot().errorList.map((e) => e.key)).toEqual(["one"]);
    const allErrors = engine.validateAll();
    expect(allErrors.map((e) => e.key)).toEqual(["one", "two"]);
    engine.clearValidation();
    expect(engine.getSnapshot().errorList).toEqual([]);
  });
});

describe("AchieveFormEngine subforms and tokens", () => {
  const addressForm = form("Address", [
    section("Address details", [
      field("text", "line1", { mandatory: true }),
      field("text", "town", { defaultValue: "Defaulttown" }),
      field("select", "country", { listOfValues: [{ label: "England", value: "england" }, { label: "Wales", value: "wales" }] }),
    ]),
  ]);
  const itemForm = form("Item", [
    section("Item details", [
      field("text", "name", { mandatory: true }),
      field("number", "quantity", { defaultValue: "1" }),
      field("number", "cost", { defaultValue: "10" }),
    ]),
  ]);

  function subformTree(): FormTree {
    return tree(
      [
        section("Start", [
          field("subform", "home", { formId: "AF-Form-address", formName: "Address", repeatable: false, label: "Home address" }),
          field("checkbox", "separate", {
            listOfValues: [{ label: "No separate address", value: "no" }, { label: "Separate delivery address", value: "yes" }],
          }),
          field(
            "subform",
            "delivery",
            {
              formId: "AF-Form-address",
              formName: "Address",
              repeatable: false,
              label: "Delivery address",
              displayCondition: "{separate} contains 'yes'",
            },
          ),
          field("subform", "items", {
            formId: "AF-Form-item",
            formName: "Item",
            repeatable: true,
            label: "Items",
            mandatory: true,
            minimumRepeats: "1",
            maximumRepeats: "3",
            minimumRepeatsMessage: "Add at least _min_ items",
            maximumRepeatsMessage: "Too many items",
          }),
          field("text", "summary", { defaultValue: "count({items}) + ' items to ' + {home/town}" }),
          field("text", "firstItem", { defaultValue: "{items/name} + ' x ' + {items/quantity}" }),
          field("text", "townDisplay", { defaultValue: "{home/country:display}" }),
        ]),
      ],
      { "AF-Form-address": addressForm, "AF-Form-item": itemForm },
    );
  }

  it("initializes nested subforms, repeatable instances and tokens", () => {
    const engine = new AchieveFormEngine(subformTree(), { now: "2026-12-22T12:00:00Z" });
    const snap = engine.getSnapshot();
    expect(snap.values["home/town"]).toBe("Defaulttown");
    expect(snap.values["delivery/town"]).toBe("Defaulttown");
    expect(snap.values["items#1/quantity"]).toBe(1);
    expect(snap.values["items#1/cost"]).toBe(10);
    expect(snap.values.summary).toBe("1 items to Defaulttown");
    expect(snap.values.firstItem).toBe(" x 1");
    expect(engine.resolveToken("home/country:display")).toBe("");
    engine.setValue("home/country", "england");
    expect(engine.resolveToken("home/country:display")).toBe("England");
    const home = snap.sections[0]!.fields.find((f) => f.key === "home")!;
    expect(home.instances).toHaveLength(1);
    expect(home.instances![0]!.sections[0]!.fields.map((f) => f.key)).toEqual(["home/line1", "home/town", "home/country"]);
    expect(snap.sections[0]!.fields.find((f) => f.key === "delivery")!.visible).toBe(false);
    expect(snap.sections[0]!.fields.find((f) => f.key === "items")!.instances).toHaveLength(1);
    expect(snap.diagnostics).toEqual([]);
  });

  it("resolves tokens relative to the current subform instance", () => {
    const inner = form("Inner", [section("Inner", [field("text", "child", {}), field("text", "mirror", { defaultValue: "{child}" })])]);
    const t = tree([
      section("Start", [
        field("subform", "outer", { formId: "AF-Form-inner", formName: "Inner", repeatable: false }),
        field("text", "top", { defaultValue: "TOP" }),
      ]),
    ], { "AF-Form-inner": inner });
    const engine = new AchieveFormEngine(t, { now: "2026-12-22T12:00:00Z", initialValues: { "outer/child": "INITIAL" } });
    expect(engine.getValue("outer/mirror")).toBe("INITIAL");
    engine.setValue("outer/child", "VALUE");
    expect(engine.resolveToken("child", "outer")).toBe("VALUE");
  });

  it("adds and removes repeatable instances with min/max enforcement and cleans values", () => {
    const engine = new AchieveFormEngine(subformTree(), { now: "2026-12-22T12:00:00Z" });
    expect(engine.canRemoveInstance("items")).toBe(false); // minimumRepeats = 1
    expect(engine.canAddInstance("items")).toBe(true);
    const id2 = engine.addInstance("items");
    expect(id2).toBeTruthy();
    expect(engine.getValue(`items#${id2}/quantity`)).toBe(1);
    expect(engine.resolveToken("items")).toHaveLength(2);
    const id3 = engine.addInstance("items");
    expect(id3).toBeTruthy();
    expect(engine.canAddInstance("items")).toBe(false);
    expect(engine.addInstance("items")).toBeNull();
    engine.setValue("items#1/name", "Widget");
    expect(engine.resolveToken("items/name")).toBe("Widget");

    expect(engine.removeInstance("items", id2!)).toBe(true);
    expect(engine.getValue(`items#${id2}/quantity`)).toBeUndefined();
    expect(engine.resolveToken("items")).toHaveLength(2);
    expect(engine.removeInstance("items", id3!)).toBe(true);
    expect(engine.removeInstance("items", "1")).toBe(false); // at minimum
    expect(engine.getSnapshot().values.firstItem).toBe(" x 1");
  });

  it("validates subform children, required repeat counts and conditional sibling subforms", () => {
    const engine = new AchieveFormEngine(subformTree(), { now: "2026-12-22T12:00:00Z" });
    engine.setValue("separate", ["yes"], { touch: true });
    expect(engine.getSnapshot().sections[0]!.fields.find((f) => f.key === "delivery")!.visible).toBe(true);

    const requiredItemsTree = tree(
      [
        section("Start", [
          field("subform", "items", {
            formId: "AF-Form-item",
            formName: "Item",
            repeatable: true,
            label: "Items",
            mandatory: true,
            minimumRepeats: "2",
            maximumRepeats: "2",
            minimumRepeatsMessage: "Add at least _min_ items",
            maximumRepeatsMessage: "No more than _max_ items",
          }),
        ]),
      ],
      { "AF-Form-item": itemForm },
    );
    const requiredEngine = new AchieveFormEngine(requiredItemsTree, { now: "2026-12-22T12:00:00Z" });
    // Minimum repeat count is enforced by the runtime, including the cap.
    expect(requiredEngine.resolveToken("items")).toHaveLength(2);
    expect(requiredEngine.canRemoveInstance("items")).toBe(false);
    expect(requiredEngine.removeInstance("items", "1")).toBe(false);
    expect(requiredEngine.addInstance("items")).toBeNull();

    let errors = requiredEngine.validateAll();
    expect(errors.map((e) => e.key)).toEqual(["items#1/name", "items#2/name"]);
    requiredEngine.setValue("items#1/name", "Widget");
    errors = requiredEngine.validateAll();
    expect(errors.map((e) => e.key)).toEqual(["items#2/name"]);
    requiredEngine.setValue("items#2/name", "Sprocket");
    expect(requiredEngine.validateAll()).toEqual([]);

    // A form with too few instances can still occur if the definition changes
    // after values are restored, so the count rule is still checked directly.
    const lowMinTree = tree(
      [
        section("Start", [
          field("subform", "items", {
            formId: "AF-Form-item",
            formName: "Item",
            repeatable: true,
            label: "Items",
            minimumRepeats: "0",
            minimumRepeatsMessage: "Add at least _min_ items",
          }),
        ]),
      ],
      { "AF-Form-item": itemForm },
    );
    const lowMinEngine = new AchieveFormEngine(lowMinTree, { now: "2026-12-22T12:00:00Z" });
    lowMinTree.root.sections[0]!.fields[0]!.props.minimumRepeats = "3";
    const countErrors = lowMinEngine.validateAll();
    expect(countErrors.some((e) => e.key === "items" && e.message === "Add at least 3 items")).toBe(true);
  });

  it("renders a diagnostic rather than crashing when a subform is missing", () => {
    const engine = setup([section("One", [field("subform", "missing", { formId: "AF-Form-nope", label: "Missing", mandatory: true })])]);
    const snap = engine.getSnapshot();
    expect(snap.diagnostics.some((d) => d.code === "missing-subform")).toBe(true);
    const view = snap.sections[0]!.fields[0]!;
    expect(view.instances).toEqual([]);
    expect(view.missingSubform).toBe("AF-Form-nope");
  });
});

describe("AchieveFormEngine summary, lookups and submission", () => {
  it("uses explicit summary fields when present and falls back to all visible answerable fields", () => {
    const explicit = setup([
      section("One", [
        field("text", "name", { label: "Name", summaryField: true }),
        field("text", "secret", { label: "Secret" }),
        field("checkbox", "agree", { label: "Agree", listOfValues: [{ label: "I agree", value: "yes" }], summaryField: true }),
        field("radio", "colour", { label: "Colour", listOfValues: [{ label: "Red", value: "r", }, { label: "Blue", value: "b" }], summaryField: true }),
      ]),
    ]);
    explicit.setValue("name", "Sam");
    explicit.setValue("secret", "hidden from summary");
    explicit.setValue("agree", true);
    explicit.setValue("colour", "b");
    const summary = explicit.getSnapshot().summary;
    expect(summary.map((item) => [item.label, item.value])).toEqual([
      ["Name", "Sam"],
      ["Agree", "Yes"],
      ["Colour", "Blue"],
    ]);

    const fallback = setup([
      section("One", [
        field("text", "name", { label: "Name" }),
        field("html", "intro", { content: "<p>Hello</p>" }),
        field("checkbox", "tags", { label: "Tags", listOfValues: [{ label: "One", value: "1" }, { label: "Two", value: "2" }] }),
        field("number", "amount", { label: "Amount", prefix: "£", decimalPlaces: "2" }),
      ]),
    ]);
    fallback.setValue("name", "Sam");
    fallback.setValue("tags", ["1", "2"]);
    fallback.setValue("amount", 12.5);
    expect(fallback.getSnapshot().summary.map((item) => [item.label, item.value])).toEqual([
      ["Name", "Sam"],
      ["Tags", "One, Two"],
      ["Amount", "£12.50"],
    ]);
  });

  it("runs automatic lookups once and exposes choices, loading and error states", async () => {
    const lookup = vi.fn(async ({ lookupId }: { lookupId: string }) => {
      if (lookupId === "broken") throw new Error("lookup offline");
      return [{ label: "Loaded A", value: "a" }, { label: "Loaded B", value: "b" }];
    });
    const engine = setup(
      [
        section("One", [
          field("select", "district", { listSource: "lookup", lookup: "districts", lookupCondition: "once", listOfValues: [] }),
          field("autoLookup", "auto", { lookup: "auto-id", lookupCondition: "once" }),
          field("autoLookup", "broken", { lookup: "broken", lookupCondition: "once" }),
        ]),
      ],
      { lookupAdapter: { lookup } },
    );
    await vi.waitFor(() => {
      const fields = engine.getSnapshot().sections[0]!.fields;
      expect(fields.find((f) => f.key === "district")?.lookupStatus).toBe("loaded");
      expect(fields.find((f) => f.key === "auto")?.lookupStatus).toBe("loaded");
      expect(fields.find((f) => f.key === "broken")?.lookupStatus).toBe("error");
    });
    const fields = engine.getSnapshot().sections[0]!.fields;
    expect(fields.find((f) => f.key === "district")?.choices).toEqual([
      { label: "Loaded A", value: "a" },
      { label: "Loaded B", value: "b" },
    ]);
    expect(fields.find((f) => f.key === "broken")?.lookupError).toBe("lookup offline");
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  it("runs lookups on demand and exposes the display label through :display tokens", async () => {
    const lookup = vi.fn(async ({ lookupId }: { lookupId: string }) => {
      if (lookupId === "address") return [{ label: "10 Downing Street", value: "10" }];
      return [{ label: "Second lookup result", value: "2" }];
    });
    const engine = setup(
      [
        section("One", [
          field("text", "postcode"),
          field("button", "search", { lookup: "address", action: "search", label: "Find address" }),
          field("select", "address", {
            listSource: "lookup",
            lookup: "address",
            lookupCondition: "once",
            noResultsMessage: "Nothing found",
          }),
          field("text", "out", { defaultValue: "{address:display}" }),
        ]),
      ],
      { lookupAdapter: { lookup } },
    );
    await vi.waitFor(() => {
      expect(engine.getSnapshot().sections[0]!.fields.find((f) => f.key === "address")?.lookupStatus).toBe("loaded");
    });
    engine.setValue("address", "10");
    expect(engine.resolveToken("address:display")).toBe("10 Downing Street");
    // Dotted/default-value fields are not recomputed after initialisation; the
    // expression is evaluated directly through resolveToken instead.
    expect(engine.getValue("out")).toBe("");

    expect(await engine.runLookup("search")).toBe(true);
    expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ fieldKey: "search", lookupId: "address" }));
  });

  it("submits a well-formed payload, records success, and reports handler errors", async () => {
    const engine = setup([
      section("One", [field("text", "name", { mandatory: true, label: "Your name" }), field("text", "email", { label: "Email" })]),
    ]);
    engine.setValue("name", "Sam");
    const seen: unknown[] = [];
    const result = await engine.submit(async (context) => {
      seen.push(context.payload.submission.formValues);
      return { reference: "CF-123", message: "Done" };
    });
    expect(result.ok).toBe(true);
    expect(seen[0]).toEqual({ name: "Sam", email: "" });
    expect(engine.getSnapshot().submission).toEqual({ status: "success", result: { reference: "CF-123", message: "Done" } });
    const payload = engine.buildSubmissionPayload().submission;
    expect(payload.formName).toBe("Test form");
    expect(payload.formId).toBe("AF-Form-test-form");
    expect(payload.tokens.name).toBe("Sam");
    expect(payload.product).toBe("CrownForms");
    expect(payload.created).toMatch(/^2026-12-22 /);

    const failing = setup([section("One", [field("text", "name", { mandatory: true })])]);
    const blocked = await failing.submit(() => ({ reference: "never" }));
    expect(blocked.ok).toBe(false);
    expect(blocked.errors).toHaveLength(1);
    failing.setValue("name", "Sam");
    const failed = await failing.submit(async () => {
      throw new Error("Backend unavailable");
    });
    expect(failed.ok).toBe(false);
    expect(failing.getSnapshot().submission).toEqual({ status: "error", error: "Backend unavailable" });
  });

  it("resets values, touched state, submission state and repeatables", async () => {
    const engine = setup(
      [
        section("One", [
          field("text", "name", { mandatory: true, defaultValue: "Initial" }),
          field("subform", "items", { formId: "AF-Form-item", repeatable: true, label: "Items" }),
        ]),
      ],
      {},
      { "AF-Form-item": form("Item", [section("Item", [field("text", "label", {})])]) },
    );
    engine.setValue("name", "Changed");
    engine.addInstance("items");
    engine.validateAll();
    await engine.submit(() => ({ reference: "R" }));
    engine.reset();
    const snap = engine.getSnapshot();
    expect(snap.values.name).toBe("Initial");
    expect(engine.canAddInstance("items")).toBe(true);
    expect(engine.getValue("items#1/label")).toBeUndefined();
    expect(snap.submission).toEqual({ status: "idle" });
    expect(snap.errorList).toEqual([]);
  });
});
