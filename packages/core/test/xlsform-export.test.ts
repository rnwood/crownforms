import { describe, expect, it } from "vitest";
import {
  convertToForm,
  detectFormFormat,
  exportToXFormXml,
  exportToXFormXmlWithIssues,
  exportToXlsForm,
  exportToXlsFormWithIssues,
  exportToXlsFormXlsx,
  type FormDefinition,
  type FormField,
} from "../src";

function flatten(fields: FormField[]): FormField[] {
  const all: FormField[] = [];
  for (const field of fields) {
    all.push(field);
    if (field.children) all.push(...flatten(field.children));
  }
  return all;
}

function allFields(form: FormDefinition): FormField[] {
  return form.sections.flatMap((section) => flatten(section.fields));
}

const SOURCE_SHEETS = {
  survey: [
    { type: "begin_group", name: "household", label: "Household details", relevant: "${consent} = 'yes'" },
    {
      type: "text",
      name: "name",
      label: "Full name",
      hint: "As printed",
      required: "yes",
      constraint: ". != ''",
      constraint_message: "Enter your name",
      default: "Ada",
    },
    {
      type: "integer",
      name: "age",
      label: "Age",
      required: "${consent} = 'yes'",
      relevant: "${name} != ''",
      constraint: ". >= 18 and . <= 120",
    },
    { type: "select_one yesno", name: "consent", label: "Do you consent?" },
    { type: "select_multiple services", name: "services", label: "Services used" },
    { type: "decimal", name: "income", label: "Income", relevant: "selected(${services}, 'benefits')" },
    { type: "note", name: "intro", label: "<p>Please answer carefully.</p>" },
    { type: "calculate", name: "doubleAge", label: "Double age", calculation: "${age} * 2" },
    { type: "end_group" },
    { type: "begin_repeat", name: "members", label: "Household members", repeat_count: "2" },
    { type: "text", name: "memberName", label: "Member name", required: "yes" },
    { type: "end_repeat" },
  ],
  choices: [
    { list_name: "yesno", name: "yes", label: "Yes" },
    { list_name: "yesno", name: "no", label: "No" },
    { list_name: "services", name: "benefits", label: "Benefits" },
    { list_name: "services", name: "bins", label: "Bins", image: "bins.png" },
  ],
  settings: { form_title: "Household survey", form_id: "household-survey", version: "2026.1", default_language: "English (en)" },
};

function freshForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "export-sample",
    name: "export-sample",
    title: "Export sample",
    description: "Form used to test ODK export.",
    sections: [
      {
        id: "about",
        title: "About you",
        fields: [
          { key: "fullName", type: "text", label: "Full name", hint: "As printed", required: true },
          { key: "notes", type: "textarea", label: "Notes" },
          { key: "age", type: "number", label: "Age", validation: { min: 18, max: 120 } },
          { key: "visitDate", type: "date", label: "Visit date" },
          { key: "appointment", type: "datetime", label: "Appointment" },
          { key: "preferredTime", type: "time", label: "Preferred time" },
          {
            key: "consent",
            type: "radio",
            label: "Do you consent?",
            required: true,
            options: [
              { label: "Yes", value: "yes" },
              { label: "No", value: "no" },
            ],
          },
          {
            key: "district",
            type: "select",
            label: "District",
            options: [
              { label: "North", value: "north" },
              { label: "South", value: "south" },
            ],
          },
          {
            key: "services",
            type: "checkboxes",
            label: "Services used",
            options: [
              { label: "Benefits", value: "benefits" },
              { label: "Bins", value: "bins" },
            ],
          },
          {
            key: "priority",
            type: "ranking",
            label: "Priority order",
            options: [
              { label: "Bins", value: "bins" },
              { label: "Roads", value: "roads" },
            ],
          },
          { key: "score", type: "range", label: "Score", range: { min: 1, max: 5, step: 1, showValue: true } },
          { key: "location", type: "map", label: "Location" },
          { key: "photo", type: "image", label: "Photo" },
          { key: "evidence", type: "file", label: "Evidence" },
          {
            key: "doubleAge",
            type: "calculated",
            label: "Double age",
            formula: "age * 2",
          },
          { key: "intro", type: "static", label: "Intro", content: "Please answer carefully." },
          { key: "signature", type: "signature", label: "Signature" },
        ],
      },
      {
        id: "household",
        title: "Household",
        fields: [
          {
            key: "members",
            type: "repeater",
            label: "Household members",
            minItems: 1,
            maxItems: 3,
            children: [
              { key: "memberName", type: "text", label: "Member name", required: true },
              { key: "memberAge", type: "number", label: "Member age" },
            ],
          },
        ],
      },
    ],
  };
}

describe("XLSForm and ODK XForm exporter", () => {
  it("round-trips XLSForm JSON sheets through export and re-import", () => {
    const original = convertToForm(SOURCE_SHEETS).form;
    const exported = exportToXlsFormWithIssues(original);
    expect(exported.survey.map((row) => row.type)).toEqual(
      expect.arrayContaining(["begin_group", "end_group", "begin_repeat", "end_repeat", "select_one yesno", "select_multiple services", "calculate", "note"]),
    );
    expect(exported.choices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ list_name: "yesno", name: "yes", label: "Yes" }),
        expect.objectContaining({ list_name: "services", name: "bins", label: "Bins", image: "bins.png" }),
      ]),
    );
    expect(exported.settings).toMatchObject({
      form_title: "Household survey",
      form_id: "household-survey",
      version: "2026.1",
      default_language: "English (en)",
    });
    expect(detectFormFormat(exported)).toBe("xlsform");
    const reimported = convertToForm(exported).form;
    expect(reimported.title).toBe("Household survey");
    expect(reimported.id).toBe("household-survey");
    const fields = allFields(reimported);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    expect(byKey.get("household")).toMatchObject({
      type: "group",
      label: "Household details",
      visibleWhen: "consent == 'yes'",
    });
    expect(byKey.get("name")).toMatchObject({
      type: "text",
      label: "Full name",
      hint: "As printed",
      required: true,
      defaultValue: "Ada",
      validation: { custom: "name != ''", customMessage: "Enter your name" },
    });
    expect(byKey.get("age")).toMatchObject({
      type: "number",
      requiredWhen: "consent == 'yes'",
      visibleWhen: "name != ''",
      validation: { custom: "age >= 18 and age <= 120" },
    });
    expect(byKey.get("consent")).toMatchObject({ type: "radio" });
    expect(byKey.get("consent")?.options?.map((option) => option.value)).toEqual(["yes", "no"]);
    expect(byKey.get("services")).toMatchObject({ type: "checkboxes" });
    expect(byKey.get("services")?.options?.[1]?.fields).toEqual({ image: "bins.png" });
    expect(byKey.get("income")).toMatchObject({ type: "number", visibleWhen: "contains(services, 'benefits')" });
    expect(byKey.get("intro")).toMatchObject({ type: "static", content: "Please answer carefully." });
    expect(byKey.get("doubleAge")).toMatchObject({ type: "calculated", formula: "age * 2" });
    expect(byKey.get("members")).toMatchObject({ type: "repeater", minItems: 2, maxItems: 2 });
    expect(byKey.get("memberName")).toMatchObject({ type: "text", required: true });
  });

  it("exports multi-section forms to real .xlsx bytes with warnings for lossy mappings", () => {
    const form = freshForm();
    const exported = exportToXlsFormWithIssues(form);
    const codes = exported.issues.map((issue) => issue.code);
    expect(codes).toContain("xlsform-export-sections-as-groups");
    expect(codes).toContain("xlsform-export-signature-as-image");
    expect(codes).toContain("xlsform-export-repeat-bounds");
    const sheets = exportToXlsForm(form);
    expect(sheets.survey[0]).toMatchObject({ type: "begin_group", name: "section_about", label: "About you" });
    expect(sheets.survey.some((row) => row.type === "select_multiple services")).toBe(true);
    expect(sheets.survey.some((row) => row.type === "range" && row.parameters === "start=1 end=5 step=1")).toBe(true);
    expect(sheets.survey.some((row) => row.type === "calculate" && row.calculation === "${age} * 2")).toBe(true);

    const workbook = exportToXlsFormXlsx(form);
    expect(detectFormFormat(workbook)).toBe("xlsform");
    const reimported = convertToForm(workbook).form;
    expect(reimported.title).toBe("Export sample");
    expect(reimported.id).toBe("export-sample");
    const byKey = new Map(allFields(reimported).map((field) => [field.key, field]));
    expect(byKey.get("section_about")).toMatchObject({ type: "group", label: "About you" });
    expect(byKey.get("section_household")).toMatchObject({ type: "group", label: "Household" });
    expect(byKey.get("fullName")).toMatchObject({ type: "text", label: "Full name", required: true });
    expect(byKey.get("notes")).toMatchObject({ type: "textarea", label: "Notes" });
    expect(byKey.get("age")).toMatchObject({ type: "number", label: "Age" });
    expect(byKey.get("visitDate")?.type).toBe("date");
    expect(byKey.get("appointment")?.type).toBe("datetime");
    expect(byKey.get("preferredTime")?.type).toBe("time");
    expect(byKey.get("consent")).toMatchObject({ type: "radio", required: true });
    expect(byKey.get("district")).toMatchObject({ type: "select", label: "District" });
    expect(byKey.get("district")?.options?.map((option) => option.label)).toEqual(["North", "South"]);
    expect(byKey.get("services")).toMatchObject({ type: "checkboxes" });
    expect(byKey.get("priority")).toMatchObject({ type: "ranking" });
    expect(byKey.get("score")).toMatchObject({
      type: "range",
      range: { min: 1, max: 5, step: 1, showValue: true },
    });
    expect(byKey.get("location")?.type).toBe("map");
    expect(byKey.get("photo")?.type).toBe("image");
    expect(byKey.get("evidence")?.type).toBe("file");
    expect(byKey.get("doubleAge")).toMatchObject({ type: "calculated", formula: "age * 2" });
    expect(byKey.get("intro")).toMatchObject({ type: "static", content: "Please answer carefully." });
    expect(byKey.get("signature")?.type).toBe("image");
    expect(byKey.get("members")).toMatchObject({ type: "repeater", label: "Household members" });
    expect(byKey.get("memberName")).toMatchObject({ type: "text", required: true });
  });

  it("round-trips ODK XForm XML including groups, repeats, binds, calculations and warnings", () => {
    const form = freshForm();
    const exported = exportToXFormXmlWithIssues(form);
    const codes = exported.issues.map((issue) => issue.code);
    expect(codes).toContain("xform-export-sections-flattened");
    expect(codes).toContain("xform-export-signature-as-image");
    const xml = exportToXFormXml(form);
    expect(xml).toContain("<h:title>Export sample</h:title>");
    expect(xml).toContain('id="export-sample"');
    expect(xml).toContain('bind nodeset="/data/age"');
    expect(xml).toContain('calculate="/data/age * 2"');
    expect(xml).toContain('<repeat ref="/data/members">');
    expect(xml).toContain('<upload ref="/data/photo" mediatype="image/*">');
    expect(xml).toContain('<range ref="/data/score" start="1" end="5" step="1">');
    expect(detectFormFormat(xml)).toBe("xlsform");
    const reimported = convertToForm(xml).form;
    expect(reimported.title).toBe("Export sample");
    expect(reimported.id).toBe("export-sample");
    expect(reimported.metadata?.extensions?.xlsform).toMatchObject({ format: "xform", instanceRoot: "data" });
    const byKey = new Map(allFields(reimported).map((field) => [field.key, field]));
    expect(byKey.get("fullName")).toMatchObject({ type: "text", label: "Full name", required: true });
    expect(byKey.get("notes")).toMatchObject({ type: "textarea", label: "Notes" });
    expect(byKey.get("age")).toMatchObject({
      type: "number",
      label: "Age",
      validation: { custom: "age >= 18 and age <= 120" },
    });
    expect(byKey.get("visitDate")?.type).toBe("date");
    expect(byKey.get("appointment")?.type).toBe("datetime");
    expect(byKey.get("preferredTime")?.type).toBe("time");
    expect(byKey.get("consent")).toMatchObject({ type: "radio", required: true });
    expect(byKey.get("consent")?.options?.map((option) => option.value)).toEqual(["yes", "no"]);
    expect(byKey.get("district")).toMatchObject({ type: "select", label: "District" });
    expect(byKey.get("services")).toMatchObject({ type: "checkboxes" });
    expect(byKey.get("priority")).toMatchObject({ type: "ranking" });
    expect(byKey.get("score")).toMatchObject({ type: "range", range: { min: 1, max: 5, step: 1 } });
    expect(byKey.get("location")?.type).toBe("map");
    expect(byKey.get("photo")?.type).toBe("image");
    expect(byKey.get("evidence")?.type).toBe("file");
    expect(byKey.get("doubleAge")).toMatchObject({ type: "calculated", hidden: true, formula: "age * 2" });
    expect(byKey.get("intro")).toMatchObject({ type: "static", label: "Please answer carefully." });
    expect(byKey.get("members")).toMatchObject({ type: "repeater", label: "Household members" });
    expect(byKey.get("memberName")).toMatchObject({ type: "text", required: true });
    expect(byKey.get("memberAge")?.type).toBe("number");
  });
});
