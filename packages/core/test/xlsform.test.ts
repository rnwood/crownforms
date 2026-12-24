import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import {
  convertToForm,
  detectFormFormat,
  exportToJsonForms,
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

function allFields(form: ReturnType<typeof convertToForm>["form"]): FormField[] {
  return form.sections.flatMap((section) => flatten(section.fields));
}

const SURVEY_ROWS: Array<Record<string, string>> = [
  {
    type: "begin_group",
    name: "household",
    label: "Household details",
    relevant: "${consent} = 'yes'",
    appearance: "field-list",
  },
  {
    type: "text",
    name: "name",
    label: "Full name",
    "label::French": "Nom complet",
    hint: "As printed on your letter",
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
    constraint_message: "Enter an age from 18 to 120",
  },
  { type: "select_one yesno", name: "consent", label: "Do you consent?", required: "yes" },
  {
    type: "select_multiple services",
    name: "services",
    label: "Services used",
    choice_filter: "selected(${consent}, 'yes')",
    appearance: "minimal",
  },
  { type: "decimal", name: "income", label: "Income", relevant: "${services} = 'benefits'" },
  { type: "date", name: "visit", label: "Visit date" },
  { type: "datetime", name: "appointment", label: "Appointment" },
  { type: "time", name: "preferredTime", label: "Preferred time" },
  { type: "image", name: "photo", label: "Photo" },
  { type: "geopoint", name: "location", label: "Location" },
  { type: "note", name: "intro", label: "<p>Please answer carefully.</p>" },
  { type: "calculate", name: "doubleAge", label: "Double age", calculation: "${age} * 2" },
  { type: "end_group" },
  { type: "begin_repeat", name: "members", label: "Household members", repeat_count: "3" },
  { type: "text", name: "memberName", label: "Member name", required: "yes" },
  { type: "end_repeat" },
  { type: "future_type", name: "mystery", label: "Mystery question" },
  { type: "acknowledge", name: "ack", label: "Acknowledge" },
];

const CHOICE_ROWS: Array<Record<string, string>> = [
  { list_name: "yesno", name: "yes", label: "Yes" },
  { list_name: "yesno", name: "no", label: "No" },
  { list_name: "services", name: "benefits", label: "Benefits" },
  { list_name: "services", name: "bins", label: "Bins", image: "bins.png" },
];

const SETTINGS_ROW: Record<string, string> = {
  form_title: "Household survey",
  form_id: "household-survey",
  version: "2026.1",
  default_language: "English (en)",
};

function objectsToRows(rows: Array<Record<string, string>>): string[][] {
  const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return [headers, ...rows.map((row) => headers.map((header) => row[header] ?? ""))];
}

function buildXlsx(sheets: Record<string, string[][]>): Uint8Array {
  const sharedStrings: string[] = [];
  const sharedIndex = (value: string): number => {
    const existing = sharedStrings.indexOf(value);
    if (existing >= 0) return existing;
    sharedStrings.push(value);
    return sharedStrings.length - 1;
  };
  const sheetNames = Object.keys(sheets);
  const escape = (value: string): string =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const columnName = (index: number): string => {
    let value = index + 1;
    let name = "";
    while (value > 0) {
      const remainder = (value - 1) % 26;
      name = String.fromCharCode(65 + remainder) + name;
      value = Math.floor((value - 1) / 26);
    }
    return name;
  };
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheetNames
        .map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
        .join("")}<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetNames
        .map((name, index) => `<sheet name="${escape(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
        .join("")}</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetNames
        .map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`)
        .join("")}</Relationships>`,
    ),
  };
  for (const [sheetIndex, sheetName] of sheetNames.entries()) {
    const rows = sheets[sheetName]!;
    const rowXml = rows
      .map((row, rowIndex) => {
        const cells = row
          .map((value, colIndex) => {
            if (value === "") return "";
            return `<c r="${columnName(colIndex)}${rowIndex + 1}" t="s"><v>${sharedIndex(value)}</v></c>`;
          })
          .join("");
        return `<row r="${rowIndex + 1}">${cells}</row>`;
      })
      .join("");
    files[`xl/worksheets/sheet${sheetIndex + 1}.xml`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`,
    );
  }
  files["xl/sharedStrings.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">${sharedStrings
      .map((value) => `<si><t>${escape(value)}</t></si>`)
      .join("")}</sst>`,
  );
  return zipSync(files);
}

const XFORM_XML = `<?xml version="1.0" encoding="UTF-8"?>
<h:html xmlns:h="http://www.w3.org/1999/xhtml" xmlns="http://www.w3.org/2002/xforms" xmlns:jr="http://openrosa.org/javarosa">
  <h:head>
    <h:title>ODK household form</h:title>
    <model>
      <instance>
        <data id="odk-household" version="1">
          <name/><age/><consent/><services/><members><memberName/></members><doubleAge/><note/>
        </data>
      </instance>
      <bind nodeset="/data/name" type="string" required="true()" constraint=". != ''" jr:constraintMsg="Enter your name"/>
      <bind nodeset="/data/age" type="int" relevant="/data/consent = 'yes'" constraint=". &gt;= 18 and . &lt;= 120"/>
      <bind nodeset="/data/consent" type="select1"/>
      <bind nodeset="/data/services" type="select"/>
      <bind nodeset="/data/members/memberName" type="string" required="true()"/>
      <bind nodeset="/data/doubleAge" type="int" calculate="/data/age * 2"/>
      <bind nodeset="/data/photo" type="binary"/>
      <bind nodeset="/data/future" type="string" relevant="instance('geo')/root/ok = 'yes'"/>
    </model>
  </h:head>
  <h:body>
    <input ref="/data/name"><label>Full name</label><hint>As printed</hint></input>
    <select1 ref="/data/consent" appearance="minimal">
      <label>Do you consent?</label>
      <item><label>Yes</label><value>yes</value></item>
      <item><label>No</label><value>no</value></item>
    </select1>
    <input ref="/data/age"><label>Age</label></input>
    <select ref="/data/services">
      <label>Services used</label>
      <item><label>Benefits</label><value>benefits</value></item>
      <item><label>Bins</label><value>bins</value></item>
    </select>
    <repeat ref="/data/members">
      <label>Household members</label>
      <input ref="/data/members/memberName"><label>Member name</label></input>
    </repeat>
    <upload ref="/data/photo" mediatype="image/*"><label>Photo</label></upload>
    <range ref="/data/score" start="1" end="5" step="1"><label>Score</label></range>
    <note ref="/data/note"><label>Please answer carefully</label></note>
    <input ref="/data/future"><label>Future logic</label></input>
  </h:body>
</h:html>`;

describe("XLSForm and ODK XForm importer", () => {
  it("converts XLSForm sheets with groups, repeats, choices, constraints, calculations and warnings", () => {
    const source = { survey: SURVEY_ROWS, choices: CHOICE_ROWS, settings: SETTINGS_ROW };
    expect(detectFormFormat(source)).toBe("xlsform");
    const result = convertToForm(source);
    expect(result.sourceFormat).toBe("xlsform");
    expect(result.form.id).toBe("household-survey");
    expect(result.form.title).toBe("Household survey");
    expect(result.form.sections.map((section) => section.title)).toEqual(["Questions"]);
    expect(result.form.metadata?.source).toMatchObject({
      vendor: "xlsform",
      formId: "household-survey",
      formName: "Household survey",
    });
    expect(result.form.metadata?.extensions?.xlsform).toMatchObject({
      format: "xlsform",
      defaultLanguage: "English (en)",
      version: "2026.1",
      settings: SETTINGS_ROW,
    });

    const top = result.form.sections[0]!.fields;
    const household = top.find((field) => field.key === "household")!;
    expect(household).toMatchObject({
      type: "group",
      label: "Household details",
      visibleWhen: "consent == 'yes'",
    });
    expect(household.children?.map((field) => field.key)).toEqual([
      "name",
      "age",
      "consent",
      "services",
      "income",
      "visit",
      "appointment",
      "preferredTime",
      "photo",
      "location",
      "intro",
      "doubleAge",
    ]);

    const fields = allFields(result.form);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    expect(byKey.get("name")).toMatchObject({
      type: "text",
      label: "Full name",
      hint: "As printed on your letter",
      required: true,
      defaultValue: "Ada",
      validation: { custom: "name != ''", customMessage: "Enter your name" },
    });
    expect(byKey.get("name")?.extensions?.xlsform).toMatchObject({
      type: "text",
      raw: expect.objectContaining({ "label::french": "Nom complet" }),
    });
    expect(byKey.get("age")).toMatchObject({
      type: "number",
      requiredWhen: "consent == 'yes'",
      visibleWhen: "name != ''",
      validation: { custom: "age >= 18 and age <= 120", customMessage: "Enter an age from 18 to 120" },
    });
    expect(byKey.get("consent")).toMatchObject({ type: "radio", required: true });
    expect(byKey.get("consent")?.options?.map((option) => option.label)).toEqual(["Yes", "No"]);
    expect(byKey.get("services")).toMatchObject({ type: "checkboxes", label: "Services used" });
    expect(byKey.get("services")?.options?.map((option) => option.label)).toEqual(["Benefits", "Bins"]);
    expect(byKey.get("services")?.options?.[1]?.fields).toEqual({ image: "bins.png" });
    expect(byKey.get("income")).toMatchObject({ type: "number", visibleWhen: "services == 'benefits'" });
    expect(byKey.get("visit")?.type).toBe("date");
    expect(byKey.get("appointment")?.type).toBe("datetime");
    expect(byKey.get("preferredTime")?.type).toBe("time");
    expect(byKey.get("photo")?.type).toBe("image");
    expect(byKey.get("location")?.type).toBe("map");
    expect(byKey.get("intro")).toMatchObject({ type: "static", content: "Please answer carefully." });
    expect(byKey.get("doubleAge")).toMatchObject({ type: "calculated", formula: "age * 2" });
    expect(byKey.get("members")).toMatchObject({ type: "repeater", minItems: 3, maxItems: 3 });
    expect(byKey.get("memberName")).toMatchObject({ type: "text", required: true });
    expect(byKey.get("mystery")?.type).toBe("text");
    expect(byKey.get("ack")?.type).toBe("text");

    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toContain("xlsform-translations-preserved");
    expect(codes).toContain("xlsform-choice-filter-preserved");
    expect(codes).toContain("xlsform-type-unsupported");
  });

  it("reads real .xlsx workbook bytes (shared strings, sheets, rels) and round-trips via JSON Forms", () => {
    const workbook = buildXlsx({
      survey: objectsToRows(SURVEY_ROWS),
      choices: objectsToRows(CHOICE_ROWS),
      settings: objectsToRows([SETTINGS_ROW]),
    });
    expect(detectFormFormat(workbook)).toBe("xlsform");
    const result = convertToForm(workbook);
    expect(result.sourceFormat).toBe("xlsform");
    expect(result.form.title).toBe("Household survey");
    expect(result.form.id).toBe("household-survey");
    expect(result.form.metadata?.extensions?.xlsform).toMatchObject({
      sheetNames: ["survey", "choices", "settings"],
    });
    const byKey = new Map(allFields(result.form).map((field) => [field.key, field]));
    expect(byKey.get("services")?.options?.map((option) => option.label)).toEqual(["Benefits", "Bins"]);
    expect(byKey.get("doubleAge")).toMatchObject({ type: "calculated", formula: "age * 2" });
    expect(byKey.get("memberName")).toMatchObject({ type: "text", required: true });

    const exported = exportToJsonForms(result.form);
    const reimported = convertToForm({ schema: exported.schema, uischema: exported.uischema });
    expect(reimported.sourceFormat).toBe("jsonforms");
    expect(reimported.form.title).toBe("Household survey");
    const reKeys = allFields(reimported.form).map((field) => field.key);
    expect(reKeys).toEqual(expect.arrayContaining(["name", "age", "consent", "services", "doubleAge", "memberName"]));
  });

  it("converts ODK XForm XML controls, binds, repeats, calculations and unsupported expressions", () => {
    expect(detectFormFormat(XFORM_XML)).toBe("xlsform");
    const result = convertToForm(XFORM_XML);
    expect(result.sourceFormat).toBe("xlsform");
    expect(result.form.id).toBe("odk-household");
    expect(result.form.title).toBe("ODK household form");
    expect(result.form.metadata?.extensions?.xlsform).toMatchObject({
      format: "xform",
      instanceRoot: "data",
      instanceAttributes: { id: "odk-household", version: "1" },
    });
    const fields = allFields(result.form);
    const byKey = new Map(fields.map((field) => [field.key, field]));
    expect(byKey.get("name")).toMatchObject({
      type: "text",
      label: "Full name",
      hint: "As printed",
      required: true,
      validation: { custom: "name != ''", customMessage: "Enter your name" },
    });
    expect(byKey.get("consent")).toMatchObject({ type: "select", label: "Do you consent?" });
    expect(byKey.get("consent")?.options?.map((option) => option.value)).toEqual(["yes", "no"]);
    expect(byKey.get("age")).toMatchObject({
      type: "number",
      label: "Age",
      visibleWhen: "consent == 'yes'",
      validation: { custom: "age >= 18 and age <= 120" },
    });
    expect(byKey.get("services")).toMatchObject({ type: "checkboxes", label: "Services used" });
    expect(byKey.get("services")?.options?.map((option) => option.label)).toEqual(["Benefits", "Bins"]);
    expect(byKey.get("members")).toMatchObject({ type: "repeater", label: "Household members" });
    expect(byKey.get("memberName")).toMatchObject({ type: "text", label: "Member name", required: true });
    expect(byKey.get("photo")).toMatchObject({ type: "image", label: "Photo" });
    expect(byKey.get("score")).toMatchObject({
      type: "range",
      range: { min: 1, max: 5, step: 1, showValue: true },
    });
    expect(byKey.get("note")).toMatchObject({ type: "static", label: "Please answer carefully" });
    expect(byKey.get("doubleAge")).toMatchObject({
      type: "calculated",
      hidden: true,
      formula: "age * 2",
    });
    expect(byKey.get("future")?.visibleWhen).toBeUndefined();
    expect(result.issues.some((issue) => issue.code === "xlsform-expression-untranslated")).toBe(true);
  });

  it("rejects unreadable workbooks, missing survey sheets and malformed XML clearly", () => {
    expect(() => convertToForm(new Uint8Array([1, 2, 3]), { format: "xlsform" })).toThrow(/readable \.xlsx workbook/i);
    expect(() => convertToForm({ foo: "bar" }, { format: "xlsform" })).toThrow(/survey array/i);
    const workbook = buildXlsx({ choices: [["list_name", "name", "label"], ["yesno", "yes", "Yes"]] });
    expect(detectFormFormat(workbook)).toBe("unknown");
    expect(() => convertToForm(workbook, { format: "xlsform" })).toThrow(/survey sheet/i);
    expect(() => convertToForm("<h:html><h:head/></h:html>", { format: "xlsform" })).toThrow(/html root|model\/instance/i);
  });
});
