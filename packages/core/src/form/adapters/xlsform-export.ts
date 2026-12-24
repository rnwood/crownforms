import { strToU8, zipSync } from "fflate";
import type { ConversionIssue, FormChoice, FormDefinition, FormField } from "../model/types";

export interface XlsFormSheets {
  survey: Array<Record<string, string>>;
  choices: Array<Record<string, string>>;
  settings: Record<string, string>;
}

export interface XlsFormExportResult extends XlsFormSheets {
  issues: ConversionIssue[];
}

const EXPRESSION_KEYWORDS = new Set([
  "and",
  "or",
  "not",
  "true",
  "false",
  "div",
  "mod",
  "in",
  "contains",
  "empty",
  "notEmpty",
  "selected",
]);

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Rewrite Crown Expression identifiers to XLSForm `${key}` or XForm
 * `/data/path` references, converting the common operators/functions to XPath.
 */
export function toOdkExpression(
  expression: string,
  fieldRef: (key: string) => string | undefined,
  options: { xform?: boolean } = {},
): string {
  let source = expression.trim();
  source = source.replace(/\bnotEmpty\s*\(([^()]+)\)/g, "($1 != '')");
  source = source.replace(/\bempty\s*\(([^()]+)\)/g, "($1 = '')");
  source = source.replace(/\bcontains\s*\(([^,()]+)\s*,\s*([^()]+)\)/g, "selected($1, $2)");
  let output = "";
  let index = 0;
  while (index < source.length) {
    const char = source[index]!;
    if (char === "'") {
      let end = index + 1;
      while (end < source.length) {
        if (source[end] === "\\") {
          end += 2;
          continue;
        }
        if (source[end] === "'") break;
        end += 1;
      }
      output += source.slice(index, Math.min(source.length, end + 1));
      index = end + 1;
      continue;
    }
    if (source.startsWith("==", index)) {
      output += "=";
      index += 2;
      continue;
    }
    if (source.startsWith("&&", index)) {
      output += " and ";
      index += 2;
      continue;
    }
    if (source.startsWith("||", index)) {
      output += " or ";
      index += 2;
      continue;
    }
    if (source.startsWith("!(", index)) {
      output += "not(";
      index += 2;
      continue;
    }
    if (char === "%") {
      output += " mod ";
      index += 1;
      continue;
    }
    const identMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(index));
    if (identMatch) {
      const identifier = identMatch[0];
      let after = index + identifier.length;
      while (after < source.length && /\s/.test(source[after]!)) after += 1;
      const isCall = source[after] === "(";
      let replacement = identifier;
      if ((identifier === "true" || identifier === "false") && !isCall) {
        replacement = `${identifier}()`;
      } else if (!isCall && !EXPRESSION_KEYWORDS.has(identifier)) {
        replacement = fieldRef(identifier) ?? identifier;
      }
      output += replacement;
      index += identifier.length;
      continue;
    }
    output += char;
    index += 1;
  }
  void options;
  return output.replace(/\s+/g, " ").trim();
}

function rawXlsform(field: FormField): Record<string, unknown> {
  const ext = field.extensions?.xlsform;
  if (!ext || typeof ext !== "object" || Array.isArray(ext)) return {};
  const raw = (ext as Record<string, unknown>).raw;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function extensionString(field: FormField, key: string): string | undefined {
  const ext = field.extensions?.xlsform;
  if (ext && typeof ext === "object" && !Array.isArray(ext)) {
    const value = (ext as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  const raw = rawXlsform(field)[key];
  return typeof raw === "string" && raw.trim() !== "" ? raw : undefined;
}

function expressionColumns(
  field: FormField,
  fieldRef: (key: string) => string | undefined,
): Record<string, string> {
  const columns: Record<string, string> = {};
  if (field.requiredWhen) columns.required = toOdkExpression(field.requiredWhen, fieldRef);
  else if (field.required) columns.required = "yes";
  if (field.visibleWhen) columns.relevant = toOdkExpression(field.visibleWhen, fieldRef);
  if (field.validation?.custom) columns.constraint = toOdkExpression(field.validation.custom, fieldRef);
  if (field.validation?.customMessage) columns.constraint_message = field.validation.customMessage;
  if (field.type === "calculated" && field.formula) columns.calculation = toOdkExpression(field.formula, fieldRef);
  if (field.readOnly) columns.read_only = "yes";
  if (field.defaultValue !== undefined && field.defaultValue !== null && typeof field.defaultValue !== "object") {
    columns.default = String(field.defaultValue);
  } else if (field.defaultValueExpression) {
    columns.calculation = toOdkExpression(field.defaultValueExpression, fieldRef);
  }
  return columns;
}

function fieldName(value: string, used: Set<string>): string {
  const cleaned = value.replace(/[^A-Za-z0-9_]/g, "_").replace(/^(\d)/, "_$1") || "field";
  let name = cleaned;
  let suffix = 2;
  while (used.has(name)) {
    name = `${cleaned}_${suffix}`;
    suffix += 1;
  }
  used.add(name);
  return name;
}

function addChoiceRows(
  rows: Array<Record<string, string>>,
  listName: string,
  choices: FormChoice[] | undefined,
  issues: ConversionIssue[],
  field: FormField,
): void {
  for (const choice of choices ?? []) {
    const row: Record<string, string> = {
      list_name: listName,
      name: String(choice.value),
      label: choice.label,
    };
    if (choice.fields) {
      for (const [key, value] of Object.entries(choice.fields)) {
        if (value === null || value === undefined || typeof value === "object") continue;
        row[key.toLowerCase().replace(/[^a-z0-9_]+/g, "_")] = String(value);
      }
    }
    rows.push(row);
  }
  if (field.allowOther) {
    issues.push({
      severity: "warning",
      code: "xlsform-export-allow-other",
      message: `allowOther on "${field.label}" was exported as a regular choice list; add an "Other" choice manually in ODK if required.`,
      path: `survey.${field.key}`,
    });
  }
}

function mapFieldToRows(
  field: FormField,
  survey: Array<Record<string, string>>,
  choices: Array<Record<string, string>>,
  settingsNames: Set<string>,
  issues: ConversionIssue[],
  fieldRef: (key: string) => string | undefined,
  parentPath = "",
): void {
  const name = field.key;
  const path = parentPath ? `${parentPath}.${name}` : name;
  if (field.type === "group" || field.type === "repeater") {
    const beginType = field.type === "repeater" ? "begin_repeat" : "begin_group";
    const row: Record<string, string> = {
      type: beginType,
      name,
      label: field.label,
    };
    if (field.hint) row.hint = field.hint;
    Object.assign(row, expressionColumns(field, fieldRef));
    if (field.type === "repeater") {
      const rawRepeatCount = rawXlsform(field).repeat_count;
      if (typeof rawRepeatCount === "string" && rawRepeatCount.trim() !== "") {
        row.repeat_count = rawRepeatCount;
      } else if (field.minItems !== undefined && field.maxItems !== undefined && field.minItems === field.maxItems) {
        row.repeat_count = String(field.minItems);
      } else if (field.minItems !== undefined || field.maxItems !== undefined) {
        issues.push({
          severity: "warning",
          code: "xlsform-export-repeat-bounds",
          message: `Repeat bounds on "${field.label}" (min ${field.minItems ?? "none"}, max ${field.maxItems ?? "none"}) have no direct XLSForm equivalent unless they are fixed and equal; add a repeat_count or enforce bounds in ODK logic.`,
          path: `survey.${path}`,
        });
      }
    }
    const appearance = extensionString(field, "appearance");
    if (appearance) row.appearance = appearance;
    survey.push(row);
    for (const child of field.children ?? []) {
      mapFieldToRows(child, survey, choices, settingsNames, issues, fieldRef, path);
    }
    survey.push({ type: field.type === "repeater" ? "end_repeat" : "end_group" });
    return;
  }
  const row: Record<string, string> = { type: "text", name, label: field.label };
  if (field.hint) row.hint = field.hint;
  const appearance = extensionString(field, "appearance");
  const baseRow = expressionColumns(field, fieldRef);
  switch (field.type) {
    case "text":
      row.type = "text";
      break;
    case "textarea":
      row.type = "text";
      row.appearance = appearance ?? "multiline";
      break;
    case "number": {
      const rawType = (extensionString(field, "type") ?? "").toLowerCase();
      row.type = rawType === "integer" ? "integer" : "decimal";
      break;
    }
    case "date":
      row.type = "date";
      break;
    case "datetime":
      row.type = "dateTime";
      break;
    case "time":
      row.type = "time";
      break;
    case "radio":
    case "select": {
      const listName = fieldName(extensionString(field, "listName") ?? name, settingsNames);
      row.type = `select_one ${listName}`;
      if (field.type === "select" && !appearance) row.appearance = "minimal";
      if (appearance) row.appearance = appearance;
      addChoiceRows(choices, listName, field.options, issues, field);
      break;
    }
    case "checkboxes": {
      const listName = fieldName(extensionString(field, "listName") ?? name, settingsNames);
      row.type = `select_multiple ${listName}`;
      addChoiceRows(choices, listName, field.options, issues, field);
      break;
    }
    case "ranking": {
      const listName = fieldName(extensionString(field, "listName") ?? name, settingsNames);
      row.type = `rank ${listName}`;
      addChoiceRows(choices, listName, field.options, issues, field);
      break;
    }
    case "image":
      row.type = "image";
      break;
    case "file": {
      const rawType = (extensionString(field, "type") ?? "").toLowerCase().split(/\s+/)[0] ?? "";
      row.type = ["audio", "video"].includes(rawType) ? rawType : "file";
      break;
    }
    case "map":
      row.type = "geopoint";
      break;
    case "range": {
      row.type = "range";
      const min = field.range?.min ?? (typeof field.validation?.min === "number" ? field.validation.min : 0);
      const max = field.range?.max ?? (typeof field.validation?.max === "number" ? field.validation.max : 100);
      const step = field.range?.step ?? 1;
      row.parameters = `start=${min} end=${max} step=${step}`;
      break;
    }
    case "static":
      row.type = "note";
      if (field.content && field.content !== field.label) row.label = field.content;
      break;
    case "calculated":
      row.type = "calculate";
      if (!row.calculation && field.formula) row.calculation = toOdkExpression(field.formula, fieldRef);
      break;
    case "signature":
      row.type = "image";
      issues.push({
        severity: "warning",
        code: "xlsform-export-signature-as-image",
        message: `Signature field "${field.label}" was exported as an image capture in ODK/XLSForm.`,
        path: `survey.${name}`,
      });
      break;
    default: {
      row.type = "text";
      const mappedType = extensionString(field, "type");
      if (mappedType && !["text", "textarea", "string"].includes(mappedType.toLowerCase())) {
        row.type = mappedType;
      } else {
        issues.push({
          severity: "warning",
          code: "xlsform-export-type-unsupported",
          message: `Field type "${field.type}" on "${field.label}" has no native XLSForm equivalent; exported as text with metadata preserved in extensions.`,
          path: `survey.${path}`,
        });
      }
      break;
    }
  }
  if (appearance && !row.appearance) row.appearance = appearance;
  Object.assign(row, baseRow);
  if (field.type === "calculated" && field.formula) {
    row.calculation = toOdkExpression(field.formula, fieldRef);
  }
  survey.push(row);
}

export function exportToXlsFormWithIssues(form: FormDefinition): XlsFormExportResult {
  const issues: ConversionIssue[] = [];
  const survey: Array<Record<string, string>> = [];
  const choices: Array<Record<string, string>> = [];
  const usedNames = new Set<string>();
  const listNames = new Set<string>();
  const pathByKey = new Map<string, string>();
  const collectPaths = (fields: FormField[], prefix = ""): void => {
    for (const field of fields) {
      const path = prefix ? `${prefix}.${field.key}` : field.key;
      pathByKey.set(field.key, path);
      if (field.children) collectPaths(field.children, path);
    }
  };
  for (const section of form.sections) collectPaths(section.fields);
  const fieldRef = (key: string): string | undefined => (pathByKey.has(key) ? `\${${key}}` : undefined);
  void usedNames;
  const multiSection = form.sections.length > 1;
  for (const section of form.sections) {
    if (multiSection) {
      const sectionName = fieldName(`section_${section.id}`, usedNames);
      survey.push({
        type: "begin_group",
        name: sectionName,
        label: section.title || section.id,
        ...(section.description ? { hint: section.description } : {}),
        ...(section.visibleWhen ? { relevant: toOdkExpression(section.visibleWhen, fieldRef) } : {}),
      });
    }
    for (const field of section.fields) {
      mapFieldToRows(field, survey, choices, listNames, issues, fieldRef);
    }
    if (multiSection) survey.push({ type: "end_group" });
  }
  if (multiSection) {
    issues.push({
      severity: "warning",
      code: "xlsform-export-sections-as-groups",
      message: "CrownForms sections were exported as top-level groups because XLSForm has no native section sheet.",
    });
  }
  const extXls = form.metadata?.extensions?.xlsform;
  const extSettings =
    extXls && typeof extXls === "object" && !Array.isArray(extXls)
      ? (extXls as Record<string, unknown>).settings
      : undefined;
  const versionValue =
    extXls && typeof extXls === "object" && !Array.isArray(extXls) && typeof (extXls as Record<string, unknown>).version === "string"
      ? String((extXls as Record<string, unknown>).version)
      : "1";
  const defaultLanguage =
    extXls && typeof extXls === "object" && !Array.isArray(extXls) && typeof (extXls as Record<string, unknown>).defaultLanguage === "string"
      ? String((extXls as Record<string, unknown>).defaultLanguage)
      : "English (en)";
  const settings: Record<string, string> = {
    ...(extSettings && typeof extSettings === "object" && !Array.isArray(extSettings)
      ? Object.fromEntries(
          Object.entries(extSettings as Record<string, unknown>)
            .filter((entry): entry is [string, string] => typeof entry[1] === "string")
            .map(([key, value]) => [key.toLowerCase(), value]),
        )
      : {}),
    form_title: form.title ?? form.name,
    form_id: form.id,
    version: versionValue,
    default_language: defaultLanguage,
  };
  return { survey, choices, settings, issues };
}

export function exportToXlsForm(form: FormDefinition): XlsFormSheets {
  const exported = exportToXlsFormWithIssues(form);
  return { survey: exported.survey, choices: exported.choices, settings: exported.settings };
}

function rowsToSheetXml(rows: Array<Record<string, string>>, sharedIndex: (value: string) => number): string {
  const headers: string[] = [];
  for (const row of rows) for (const key of Object.keys(row)) if (!headers.includes(key)) headers.push(key);
  const aoa = [headers, ...rows.map((row) => headers.map((header) => row[header] ?? ""))];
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
  const rowXml = aoa
    .map((cells, rowIndex) => {
      const cellXml = cells
        .map((value, colIndex) => {
          if (value === "") return "";
          return `<c r="${columnName(colIndex)}${rowIndex + 1}" t="s"><v>${sharedIndex(value)}</v></c>`;
        })
        .join("");
      return `<row r="${rowIndex + 1}">${cellXml}</row>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`;
}

/** Write an XLSForm workbook as real .xlsx bytes with survey/choices/settings sheets. */
export function exportToXlsFormXlsx(form: FormDefinition): Uint8Array {
  const { survey, choices, settings } = exportToXlsForm(form);
  const sheets: Array<{ name: string; rows: Array<Record<string, string>> }> = [
    { name: "survey", rows: survey },
    { name: "choices", rows: choices },
    { name: "settings", rows: [settings] },
  ];
  const sharedStrings: string[] = [];
  const sharedIndex = (value: string): number => {
    const existing = sharedStrings.indexOf(value);
    if (existing >= 0) return existing;
    sharedStrings.push(value);
    return sharedStrings.length - 1;
  };
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets
        .map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
        .join("")}<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
        .map((sheet, index) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
        .join("")}</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
        .map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`)
        .join("")}</Relationships>`,
    ),
  };
  for (const [index, sheet] of sheets.entries()) {
    files[`xl/worksheets/sheet${index + 1}.xml`] = strToU8(rowsToSheetXml(sheet.rows, sharedIndex));
  }
  files["xl/sharedStrings.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">${sharedStrings
      .map((value) => `<si><t xml:space="preserve">${escapeXml(value)}</t></si>`)
      .join("")}</sst>`,
  );
  return zipSync(files);
}

/* -------------------------------------------------------------------------- */
/* ODK XForm XML export                                                       */
/* -------------------------------------------------------------------------- */

function xformBindType(field: FormField): string | undefined {
  if (field.type === "group" || field.type === "repeater" || field.type === "static") return undefined;
  switch (field.type) {
    case "number": {
      const rawType = (extensionString(field, "type") ?? "").toLowerCase();
      return rawType === "integer" ? "int" : "decimal";
    }
    case "date":
      return "date";
    case "datetime":
      return "dateTime";
    case "time":
      return "time";
    case "radio":
    case "select":
      return "select1";
    case "checkboxes":
      return "select";
    case "ranking":
      return "select1";
    case "image":
    case "file":
      return "binary";
    case "map":
      return "geopoint";
    case "range":
      return "int";
    case "calculated":
      return "decimal";
    case "text":
    case "textarea":
    default:
      return "string";
  }
}

function xformFieldType(field: FormField): string {
  return (extensionString(field, "type") ?? "").toLowerCase().split(/\s+/)[0] ?? "";
}

/** Export a CrownForms form as ODK XForm XML plus any conversion warnings. */
export function exportToXFormXmlWithIssues(form: FormDefinition): { xml: string; issues: ConversionIssue[] } {
  const instances: string[] = [];
  const binds: string[] = [];
  const body: string[] = [];
  const issueList: ConversionIssue[] = [];
  if (form.sections.length > 1) {
    issueList.push({
      severity: "warning",
      code: "xform-export-sections-flattened",
      message: "Multiple CrownForms sections were flattened into one XForm body because XForm has no section element.",
    });
  }
  const pathByKey = new Map<string, string>();
  const collectPaths = (fields: FormField[], prefix = ""): void => {
    for (const field of fields) {
      const path = prefix ? `${prefix}/${field.key}` : field.key;
      pathByKey.set(field.key, path);
      if (field.children) collectPaths(field.children, path);
    }
  };
  for (const section of form.sections) collectPaths(section.fields);
  const fieldRef = (key: string): string | undefined => (pathByKey.has(key) ? `/data/${pathByKey.get(key)}` : undefined);

  const renderInstance = (fields: FormField[]): string =>
    fields
      .map((field) => {
        if (field.type === "group" || field.type === "repeater") {
          return `<${field.key}>${renderInstance(field.children ?? [])}</${field.key}>`;
        }
        return `<${field.key}/>`;
      })
      .join("");

  const renderBind = (field: FormField, relativePath: string): void => {
    if (field.type === "static") return;
    const nodeset = `/data/${relativePath}`;
    const attrs: Record<string, string> = { nodeset };
    const bindType = xformBindType(field);
    if (bindType) attrs.type = bindType;
    if (field.requiredWhen) attrs.required = toOdkExpression(field.requiredWhen, fieldRef, { xform: true });
    else if (field.required) attrs.required = "true()";
    if (field.visibleWhen) attrs.relevant = toOdkExpression(field.visibleWhen, fieldRef, { xform: true });
    if (field.validation?.custom) {
      attrs.constraint = toOdkExpression(field.validation.custom, fieldRef, { xform: true });
    } else if (
      typeof field.validation?.min === "number" ||
      typeof field.validation?.max === "number"
    ) {
      const constraints: string[] = [];
      if (typeof field.validation?.min === "number") constraints.push(`. >= ${field.validation.min}`);
      if (typeof field.validation?.max === "number") constraints.push(`. <= ${field.validation.max}`);
      attrs.constraint = constraints.join(" and ");
    }
    if (field.validation?.customMessage) attrs["jr:constraintMsg"] = field.validation.customMessage;
    else if (field.validation?.minMessage || field.validation?.maxMessage) {
      attrs["jr:constraintMsg"] = field.validation.minMessage ?? field.validation.maxMessage ?? "";
    }
    if (field.type === "calculated" && field.formula) attrs.calculate = toOdkExpression(field.formula, fieldRef, { xform: true });
    else if (field.defaultValueExpression) attrs.calculate = toOdkExpression(field.defaultValueExpression, fieldRef, { xform: true });
    if (field.readOnly) attrs.readonly = "true()";
    if (field.defaultValue !== undefined && field.defaultValue !== null && typeof field.defaultValue !== "object") {
      attrs.default = String(field.defaultValue);
    }
    const attrText = Object.entries(attrs)
      .map(([key, value]) => `${key}="${escapeXml(value)}"`)
      .join(" ");
    binds.push(`<bind ${attrText}/>`);
  };

  const renderBody = (fields: FormField[], parentPath = ""): void => {
    for (const field of fields) {
      const relative = parentPath ? `${parentPath}/${field.key}` : field.key;
      if (field.type === "group" || field.type === "repeater") {
        renderBind(field, relative);
        const tag = field.type === "repeater" ? "repeat" : "group";
        const label = `<label>${escapeXml(field.label)}</label>${field.hint ? `<hint>${escapeXml(field.hint)}</hint>` : ""}`;
        body.push(`<${tag} ref="/data/${relative}">${label}${renderBodyInline(field.children ?? [], relative)}</${tag}>`);
        continue;
      }
      renderBind(field, relative);
      if (field.type === "calculated") continue;
      const labelText = field.type === "static" ? field.content || field.label : field.label;
      const label = `<label>${escapeXml(labelText)}</label>${field.hint ? `<hint>${escapeXml(field.hint)}</hint>` : ""}`;
      if (field.type === "static") {
        body.push(`<note ref="/data/${relative}">${label}</note>`);
        continue;
      }
      const refAttr = `ref="/data/${relative}"`;
      if (field.type === "radio" || field.type === "select" || field.type === "checkboxes" || field.type === "ranking") {
        const tag = field.type === "checkboxes" ? "select" : field.type === "ranking" ? "rank" : "select1";
        const appearance = field.type === "select" ? ' appearance="minimal"' : "";
        const items = (field.options ?? [])
          .map(
            (option) =>
              `<item><label>${escapeXml(option.label)}</label><value>${escapeXml(String(option.value))}</value></item>`,
          )
          .join("");
        body.push(`<${tag} ${refAttr}${appearance}>${label}${items}</${tag}>`);
        continue;
      }
      if (field.type === "image" || field.type === "file") {
        const rawType = xformFieldType(field);
        const media = field.type === "image" || ["image", "photo"].includes(rawType) ? "image/*" : "application/octet-stream";
        body.push(`<upload ${refAttr} mediatype="${media}">${label}</upload>`);
        continue;
      }
      if (field.type === "range") {
        const min = field.range?.min ?? (typeof field.validation?.min === "number" ? field.validation.min : 0);
        const max = field.range?.max ?? (typeof field.validation?.max === "number" ? field.validation.max : 100);
        const step = field.range?.step ?? 1;
        body.push(`<range ${refAttr} start="${min}" end="${max}" step="${step}">${label}</range>`);
        continue;
      }
      if (field.type === "signature") {
        body.push(`<upload ${refAttr} mediatype="image/*">${label}</upload>`);
        issueList.push({
          severity: "warning",
          code: "xform-export-signature-as-image",
          message: `Signature field "${field.label}" was exported as an image upload in XForm XML.`,
          path: relative,
        });
        continue;
      }
      if (!["text", "textarea", "number", "date", "datetime", "time", "map", "calculated", "email", "url", "phone", "password"].includes(field.type)) {
        issueList.push({
          severity: "warning",
          code: "xform-export-type-unsupported",
          message: `Field type "${field.type}" on "${field.label}" was exported as an XForm input with bind metadata preserved.`,
          path: relative,
        });
      }
      const appearance = field.type === "textarea" ? ' appearance="multiline"' : "";
      body.push(`<input ${refAttr}${appearance}>${label}</input>`);
    }
  };
  const renderBodyInline = (fields: FormField[], parentPath: string): string => {
    const start = body.length;
    renderBody(fields, parentPath);
    return body.splice(start).join("");
  };

  const rootFields = form.sections.flatMap((section) => section.fields);
  renderBody(rootFields);
  const instanceXml = `<data id="${escapeXml(form.id)}" version="1">${renderInstance(rootFields)}</data>`;
  const title = form.title ?? form.name;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<h:html xmlns:h="http://www.w3.org/1999/xhtml" xmlns="http://www.w3.org/2002/xforms" xmlns:jr="http://openrosa.org/javarosa">
  <h:head>
    <h:title>${escapeXml(title)}</h:title>
    <model>
      <instance>
        ${instanceXml}
      </instance>
      ${binds.join("\n      ")}
    </model>
  </h:head>
  <h:body>
    ${body.join("\n    ")}
  </h:body>
</h:html>`;
  return { xml, issues: issueList };
}

/** Export a CrownForms form as an ODK XForm XML document. */
export function exportToXFormXml(form: FormDefinition): string {
  return exportToXFormXmlWithIssues(form).xml;
}
