import { strFromU8, unzipSync } from "fflate";
import { compileCrownFormula, isCrownBuiltinFunction } from "../../expression/formula";
import type { ConversionResult, FormChoice, FormDefinition, FormField, FormSection } from "../../model/types";
import {
  asRecord,
  baseField,
  createImporterContext,
  finalizeImportedForm,
  finiteNumber,
  importerIssue,
  isRecord,
  makeBaseForm,
  makeFieldKey,
  makeSection,
  safeSlug,
  text,
  type ImporterContext,
} from "./common";

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      try {
        return String.fromCodePoint(Number.parseInt(hex, 16));
      } catch {
        return "";
      }
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      try {
        return String.fromCodePoint(Number.parseInt(dec, 10));
      } catch {
        return "";
      }
    });
}

function plainText(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return decodeXmlEntities(
    String(value)
      .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

/* -------------------------------------------------------------------------- */
/* Minimal XML parser (XForm XML)                                              */
/* -------------------------------------------------------------------------- */

interface XmlNode {
  name: string;
  local: string;
  attrs: Record<string, string>;
  children: Array<XmlNode | string>;
}

function localName(name: string): string {
  const index = name.lastIndexOf(":");
  return (index >= 0 ? name.slice(index + 1) : name).toLowerCase();
}

function parseXmlAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(raw)) !== null) {
    attrs[match[1]!] = decodeXmlEntities(match[2] ?? match[3] ?? "");
  }
  return attrs;
}

function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: "#document", local: "#document", attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  const source = xml.replace(/^\uFEFF/, "");
  let index = 0;
  const pushText = (value: string): void => {
    const decoded = decodeXmlEntities(value);
    if (decoded.trim() === "") return;
    stack[stack.length - 1]!.children.push(decoded);
  };
  while (index < source.length) {
    const lt = source.indexOf("<", index);
    if (lt < 0) {
      pushText(source.slice(index));
      break;
    }
    if (lt > index) pushText(source.slice(index, lt));
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", lt)) {
      const end = source.indexOf("]]>", lt + 9);
      const raw = source.slice(lt + 9, end < 0 ? source.length : end);
      stack[stack.length - 1]!.children.push(raw);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<?", lt) || source.startsWith("<!", lt)) {
      const end = source.indexOf(">", lt + 2);
      index = end < 0 ? source.length : end + 1;
      continue;
    }
    let gt = lt + 1;
    let quote: string | null = null;
    while (gt < source.length) {
      const char = source[gt]!;
      if (quote) {
        if (char === quote) quote = null;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === ">") {
        break;
      }
      gt += 1;
    }
    if (gt >= source.length) break;
    const tag = source.slice(lt + 1, gt).trim();
    index = gt + 1;
    if (!tag) continue;
    if (tag.startsWith("/")) {
      const closing = localName(tag.slice(1).trim().split(/\s+/)[0] ?? "");
      for (let depth = stack.length - 1; depth > 0; depth -= 1) {
        if (stack[depth]!.local === closing) {
          stack.length = depth;
          break;
        }
      }
      continue;
    }
    const selfClosing = tag.endsWith("/");
    const content = selfClosing ? tag.slice(0, -1).trim() : tag;
    const nameMatch = /^([^\s/>]+)([\s\S]*)$/.exec(content);
    if (!nameMatch) continue;
    const name = nameMatch[1]!;
    const node: XmlNode = {
      name,
      local: localName(name),
      attrs: parseXmlAttributes(nameMatch[2] ?? ""),
      children: [],
    };
    stack[stack.length - 1]!.children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return root;
}

function xmlElements(node: XmlNode | undefined): XmlNode[] {
  if (!node) return [];
  return node.children.filter((child): child is XmlNode => typeof child !== "string");
}

function xmlFindFirst(node: XmlNode | undefined, local: string): XmlNode | undefined {
  if (!node) return undefined;
  const wanted = local.toLowerCase();
  for (const child of xmlElements(node)) {
    if (child.local === wanted) return child;
    const nested = xmlFindFirst(child, wanted);
    if (nested) return nested;
  }
  return undefined;
}

function xmlChildren(node: XmlNode | undefined, local: string): XmlNode[] {
  if (!node) return [];
  const wanted = local.toLowerCase();
  return xmlElements(node).filter((child) => child.local === wanted);
}

function xmlText(node: XmlNode | undefined): string {
  if (!node) return "";
  const parts: string[] = [];
  const visit = (current: XmlNode | string): void => {
    if (typeof current === "string") {
      parts.push(current);
      return;
    }
    for (const child of current.children) visit(child);
  };
  for (const child of node.children) visit(child);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function xmlAttr(node: XmlNode | undefined, ...names: string[]): string {
  if (!node) return "";
  for (const name of names) {
    if (node.attrs[name] !== undefined) return node.attrs[name]!;
    const found = Object.entries(node.attrs).find(([key]) => key.toLowerCase() === name.toLowerCase());
    if (found) return found[1];
    const localFound = Object.entries(node.attrs).find(([key]) => localName(key) === localName(name));
    if (localFound) return localFound[1];
  }
  return "";
}

/* -------------------------------------------------------------------------- */
/* XLSX workbook reader                                                       */
/* -------------------------------------------------------------------------- */

function normalizeKey(key: string): string {
  return key.trim().toLowerCase();
}

function normalizeRow(row: unknown): Record<string, string> {
  if (!isRecord(row)) return {};
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(row)) {
    const normalized = normalizeKey(key);
    if (!normalized) continue;
    output[normalized] =
      value === null || value === undefined ? "" : typeof value === "string" ? value : String(value);
  }
  return output;
}

function normalizeRows(rows: unknown): Array<Record<string, string>> {
  return (Array.isArray(rows) ? rows : []).map(normalizeRow);
}

function excelColumnIndex(ref: string): number {
  const letters = /^([A-Z]+)/i.exec(ref)?.[1]?.toUpperCase() ?? "";
  let index = 0;
  for (const char of letters) index = index * 26 + (char.charCodeAt(0) - 64);
  return Math.max(0, index - 1);
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let match: RegExpExecArray | null;
  while ((match = siRe.exec(xml)) !== null) {
    const inner = match[1] ?? "";
    const parts: string[] = [];
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let textMatch: RegExpExecArray | null;
    while ((textMatch = tRe.exec(inner)) !== null) parts.push(decodeXmlEntities(textMatch[1] ?? ""));
    strings.push(parts.join(""));
  }
  return strings;
}

function parseWorksheetRows(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;
  let nextRowIndex = 0;
  while ((rowMatch = rowRe.exec(xml)) !== null) {
    const rowAttrs = parseXmlAttributes(rowMatch[1] ?? "");
    const rowIndex = finiteNumber(rowAttrs.r) !== undefined ? Number(rowAttrs.r) - 1 : nextRowIndex;
    nextRowIndex = rowIndex + 1;
    const cells: string[] = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;
    let nextCol = 0;
    while ((cellMatch = cellRe.exec(rowMatch[2] ?? "")) !== null) {
      const attrs = parseXmlAttributes(cellMatch[1] ?? "");
      const col = attrs.r ? excelColumnIndex(attrs.r) : nextCol;
      nextCol = col + 1;
      const inner = cellMatch[2] ?? "";
      const type = (attrs.t ?? "").toLowerCase();
      let value = "";
      if (type === "s") {
        const index = finiteNumber(/<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? "") ?? -1;
        value = sharedStrings[index] ?? "";
      } else if (type === "inlinestr") {
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tMatch: RegExpExecArray | null;
        while ((tMatch = tRe.exec(inner)) !== null) value += decodeXmlEntities(tMatch[1] ?? "");
      } else if (type === "str") {
        value = decodeXmlEntities(/<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? "");
      } else if (type === "b") {
        value = /<v\b[^>]*>\s*1\s*<\/v>/.test(inner) ? "1" : "0";
      } else {
        const cached = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        const formula = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(inner)?.[1];
        value = decodeXmlEntities(cached ?? formula ?? "");
      }
      if (value !== "") cells[col] = value;
    }
    rows[rowIndex] = Array.from(cells, (cell) => cell ?? "");
  }
  return Array.from(rows, (row) => row ?? []);
}

function findZipText(files: Record<string, Uint8Array>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [path, content] of Object.entries(files)) {
    if (path.toLowerCase() === lower) return strFromU8(content);
  }
  return undefined;
}

function readXlsxSheets(input: Uint8Array): Record<string, string[][]> | null {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(input);
  } catch {
    return null;
  }
  const workbook = findZipText(files, "xl/workbook.xml");
  if (!workbook) return null;
  const rels = findZipText(files, "xl/_rels/workbook.xml.rels") ?? "";
  const sharedStrings = parseSharedStrings(findZipText(files, "xl/sharedStrings.xml") ?? "");
  const relTargets = new Map<string, string>();
  const relRe = /<(?:[A-Za-z0-9]+:)?Relationship\b([^>]*)\/?>/g;
  let relMatch: RegExpExecArray | null;
  while ((relMatch = relRe.exec(rels)) !== null) {
    const attrs = parseXmlAttributes(relMatch[1] ?? "");
    if (attrs.Id && attrs.Target) relTargets.set(attrs.Id, attrs.Target);
  }
  const sheets: Record<string, string[][]> = {};
  const sheetRe = /<(?:[A-Za-z0-9]+:)?sheet\b([^>]*)\/?>/g;
  let sheetMatch: RegExpExecArray | null;
  while ((sheetMatch = sheetRe.exec(workbook)) !== null) {
    const attrs = parseXmlAttributes(sheetMatch[1] ?? "");
    const name = attrs.name ?? "";
    const relId = attrs["r:id"] ?? Object.entries(attrs).find(([key]) => localName(key) === "id")?.[1];
    const target = relId ? relTargets.get(relId) : undefined;
    if (!name || !target) continue;
    let zipPath = target.startsWith("/") ? target.slice(1) : target.startsWith("xl/") ? target : `xl/${target}`;
    zipPath = zipPath.replace(/\/\.\//g, "/").replace(/^\.\//, "");
    const sheetXml = findZipText(files, zipPath);
    if (!sheetXml) continue;
    sheets[normalizeKey(name)] = parseWorksheetRows(sheetXml, sharedStrings);
  }
  return sheets;
}

function rowsToObjects(rows: string[][]): Array<Record<string, string>> {
  if (rows.length === 0) return [];
  const headers = (rows[0] ?? []).map(normalizeKey);
  const result: Array<Record<string, string>> = [];
  for (const row of rows.slice(1)) {
    const obj: Record<string, string> = {};
    let hasValue = false;
    for (let index = 0; index < headers.length; index += 1) {
      const key = headers[index];
      if (!key) continue;
      const value = (row[index] ?? "").trim();
      obj[key] = value;
      if (value !== "") hasValue = true;
    }
    if (hasValue) result.push(obj);
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/* Detection                                                                  */
/* -------------------------------------------------------------------------- */

function isXlsxBytes(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array || value instanceof ArrayBuffer;
}

export function looksLikeXFormXml(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith("<")) return false;
  return (
    /<(?:[a-z0-9]+:)?html\b/i.test(trimmed) &&
    /<(?:[a-z0-9]+:)?body\b/i.test(trimmed) &&
    /<(?:[a-z0-9]+:)?model\b/i.test(trimmed) &&
    (/<(?:[a-z0-9]+:)?instance\b/i.test(trimmed) || /<(?:[a-z0-9]+:)?bind\b/i.test(trimmed))
  );
}

export function looksLikeXlsForm(value: unknown): boolean {
  if (typeof value === "string") return looksLikeXFormXml(value);
  if (isXlsxBytes(value)) {
    const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
    const sheets = readXlsxSheets(bytes);
    return Boolean(sheets && Object.keys(sheets).some((name) => name.trim() === "survey"));
  }
  if (!isRecord(value)) return false;
  const survey = Array.isArray(value.survey)
    ? value.survey
    : Array.isArray(value.Survey)
      ? value.Survey
      : null;
  if (!survey || survey.length === 0) return false;
  return survey.some((row) => isRecord(row) && ("type" in row || "name" in row));
}

/** True for any readable XLSX workbook (used to avoid misclassifying non-XLSForm workbooks as Jadu ZIPs). */
export function looksLikeXlsxWorkbook(value: unknown): boolean {
  if (!isXlsxBytes(value)) return false;
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  return readXlsxSheets(bytes) !== null;
}

/* -------------------------------------------------------------------------- */
/* ODK expression translation                                                 */
/* -------------------------------------------------------------------------- */

function translateOdkExpression(
  raw: unknown,
  currentKey: string,
  resolveRef: (token: string) => string | undefined,
): string | undefined {
  const source = typeof raw === "string" ? raw.trim() : typeof raw === "number" ? String(raw) : "";
  if (!source) return undefined;
  if (/^(?:true|false|yes|no|1|0)$/i.test(source)) return source.toLowerCase() === "no" ? undefined : source;
  let expr = source;
  expr = expr.replace(/\$\{([^}]+)\}/g, (_match, name: string) => resolveRef(name.trim()) ?? name.trim());
  expr = expr.replace(/(?:\/[A-Za-z_][\w.-]*){2,}/g, (match) => resolveRef(match) ?? match);
  expr = expr.replace(/\btrue\s*\(\s*\)/gi, "true").replace(/\bfalse\s*\(\s*\)/gi, "false");
  expr = expr.replace(/\bselected\s*\(\s*([^,()]+(?:\([^()]*\))?[^,()]*)\s*,\s*([^,()]+(?:\([^()]*\))?[^,()]*)\s*\)/gi, "contains($1, $2)");
  expr = expr.replace(/\bnot\s*\(/gi, "!(");
  expr = expr.replace(/(^|[\s(,])(\.)(?=$|[\s),<>=!+\-*/])/g, (_match, prefix: string) => `${prefix}${currentKey}`);
  expr = expr.replace(/"([^"]*)"/g, (_match, inner: string) => `'${inner.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`);
  expr = expr.replace(/\bdiv\b/gi, "/").replace(/\bmod\b/gi, "%");
  expr = expr.replace(/(?<![<>=!])=(?!=)/g, "==");
  expr = expr.replace(/\s+/g, " ").trim();
  if (
    /\b(?:instance|pulldata|once|choice-name|random|format-date|format-date-time|format-number)\s*\(/i.test(expr) ||
    /\bjr:|\bselected\s*\(/i.test(expr)
  ) {
    return undefined;
  }
  const compiled = compileCrownFormula(expr);
  if (compiled.error) return undefined;
  for (const fn of compiled.functions) {
    if (!isCrownBuiltinFunction(fn)) return undefined;
  }
  return expr;
}

function rowLabel(row: Record<string, string>, base: string, language?: string): string {
  if (language) {
    const preferred = row[`${base}::${language.toLowerCase()}`];
    if (preferred && preferred.trim() !== "") return plainText(preferred);
    const preferredKey = Object.keys(row).find((key) => {
      const match = /^([^:]+)::(.+)$/.exec(key);
      return match && match[1] === base && match[2]!.toLowerCase().split(/\s+/).includes(language.toLowerCase());
    });
    if (preferredKey && row[preferredKey]) return plainText(row[preferredKey]!);
  }
  const direct = row[base];
  if (direct && direct.trim() !== "") return plainText(direct);
  const firstColumn = Object.keys(row).find((key) => key.startsWith(`${base}::`));
  return firstColumn ? plainText(row[firstColumn]) : "";
}

function parseBooleanCell(value: string): boolean | undefined {
  const normalized = value.trim().toLowerCase();
  if (["yes", "true", "1", "on"].includes(normalized)) return true;
  if (["no", "false", "0", "off", ""].includes(normalized)) return false;
  return undefined;
}

function choiceRowsToMap(
  rows: Array<Record<string, string>>,
  ctx: ImporterContext,
  language?: string,
): { map: Map<string, FormChoice[]>; hasFilter: boolean } {
  const map = new Map<string, FormChoice[]>();
  let hasFilter = false;
  for (const [index, row] of rows.entries()) {
    const listName = text(row.list_name ?? row.list);
    if (!listName) continue;
    const value = text(row.name);
    const label = rowLabel(row, "label", language) || value;
    if (!value && !label) continue;
    const choice: FormChoice = { label: label || value, value: value || label };
    const fields: Record<string, unknown> = {};
    for (const [key, rawValue] of Object.entries(row)) {
      if (["list_name", "name", "label", "list", "filter"].includes(key) || key.startsWith("label::")) continue;
      if (rawValue !== "") fields[key] = rawValue;
    }
    if (Object.keys(fields).length > 0) choice.fields = fields;
    if (text(row.filter) !== "") hasFilter = true;
    const list = map.get(listName) ?? [];
    list.push(choice);
    map.set(listName, list);
  }
  void ctx;
  return { map, hasFilter };
}

function lookupChoiceList(map: Map<string, FormChoice[]>, listName: string): { list?: FormChoice[]; key?: string } {
  if (map.has(listName)) return { list: map.get(listName)!, key: listName };
  const lower = listName.toLowerCase();
  for (const [key, value] of map) {
    if (key.toLowerCase() === lower) return { list: value, key };
  }
  return {};
}

interface PendingBind {
  field: FormField;
  bind: Record<string, string>;
  relativePath: string;
}

function applyBindAttributes(
  ctx: ImporterContext,
  pending: PendingBind,
  resolveRef: (token: string) => string | undefined,
  path: string,
): void {
  const { field, bind } = pending;
  const requiredRaw = text(bind.required);
  if (requiredRaw) {
    const normalizedRequired = /^true\s*\(\s*\)$/i.test(requiredRaw)
      ? "true"
      : /^false\s*\(\s*\)$/i.test(requiredRaw)
        ? "false"
        : requiredRaw;
    const bool = parseBooleanCell(normalizedRequired);
    if (bool !== undefined) field.required = bool;
    else {
      const translated = translateOdkExpression(requiredRaw, field.key, resolveRef);
      if (translated) field.requiredWhen = translated;
      else {
        importerIssue(ctx, "xlsform-expression-untranslated", `Required expression on "${field.label}" could not be translated; preserved in extensions.`, `${path}.required`);
      }
    }
  }
  const relevantRaw = text(bind.relevant);
  if (relevantRaw) {
    const translated = translateOdkExpression(relevantRaw, field.key, resolveRef);
    if (translated) field.visibleWhen = translated;
    else {
      importerIssue(ctx, "xlsform-expression-untranslated", `Relevant expression on "${field.label}" could not be translated; preserved in extensions.`, `${path}.relevant`);
    }
  }
  const constraintRaw = text(bind.constraint);
  if (constraintRaw) {
    const translated = translateOdkExpression(constraintRaw, field.key, resolveRef);
    if (translated) {
      const constraintMessage =
        text(bind.constraint_message) ||
        text(
          Object.entries(bind).find(([key]) => /^(?:[a-z0-9]+:)?constraint_?msg$/i.test(key))?.[1] ?? "",
        );
      field.validation = {
        ...(field.validation ?? {}),
        custom: translated,
        ...(constraintMessage ? { customMessage: plainText(constraintMessage) } : {}),
      };
    } else {
      importerIssue(ctx, "xlsform-expression-untranslated", `Constraint expression on "${field.label}" could not be translated; preserved in extensions.`, `${path}.constraint`);
    }
  }
  const readonlyRaw = text(bind.readonly ?? bind.read_only);
  if (readonlyRaw) {
    const normalizedReadonly = /^true\s*\(\s*\)$/i.test(readonlyRaw)
      ? "true"
      : /^false\s*\(\s*\)$/i.test(readonlyRaw)
        ? "false"
        : readonlyRaw;
    const bool = parseBooleanCell(normalizedReadonly);
    if (bool === true) field.readOnly = true;
  }
  const calculateRaw = text(bind.calculation ?? bind.calculate);
  if (calculateRaw) {
    const translated = translateOdkExpression(calculateRaw, field.key, resolveRef);
    if (translated) {
      if (field.type === "calculated") field.formula = translated;
      else if (!field.defaultValueExpression) field.defaultValueExpression = translated;
    } else {
      importerIssue(ctx, "xlsform-expression-untranslated", `Calculation expression on "${field.label}" could not be translated; preserved in extensions.`, `${path}.calculation`);
    }
  }
  const defaultRaw = text(bind.default);
  if (defaultRaw) {
    if (defaultRaw.includes("${") || defaultRaw.startsWith("/") || /[()=<>]/.test(defaultRaw)) {
      const translated = translateOdkExpression(defaultRaw, field.key, resolveRef);
      if (translated) field.defaultValueExpression = translated;
    } else if (field.defaultValue === undefined) {
      field.defaultValue = defaultRaw;
    }
  }
}

/* -------------------------------------------------------------------------- */
/* XLSForm workbook / JSON sheet converter                                    */
/* -------------------------------------------------------------------------- */

interface ParsedWorkbook {
  survey: Array<Record<string, string>>;
  choices: Array<Record<string, string>>;
  settings: Record<string, string>;
  sheetNames: string[];
}

function parsedWorkbook(input: unknown): ParsedWorkbook {
  if (isXlsxBytes(input)) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const sheets = readXlsxSheets(bytes);
    if (!sheets) throw new Error("The XLSForm file is not a readable .xlsx workbook.");
    const names = Object.keys(sheets);
    const findSheet = (wanted: string): string[][] | undefined =>
      sheets[wanted] ?? sheets[names.find((name) => name.trim() === wanted)?.[0] ?? ""];
    const surveyRows = findSheet("survey");
    if (!surveyRows) throw new Error("The XLSForm workbook does not contain a survey sheet.");
    const choicesRows = findSheet("choices");
    const settingsRows = findSheet("settings");
    return {
      survey: rowsToObjects(surveyRows),
      choices: choicesRows ? rowsToObjects(choicesRows) : [],
      settings: settingsRows ? (rowsToObjects(settingsRows)[0] ?? {}) : {},
      sheetNames: names,
    };
  }
  if (isRecord(input)) {
    const surveyRaw = Array.isArray(input.survey) ? input.survey : Array.isArray(input.Survey) ? input.Survey : null;
    if (!surveyRaw) throw new Error("XLSForm JSON must include a survey array.");
    const choicesRaw = Array.isArray(input.choices)
      ? input.choices
      : Array.isArray(input.Choices)
        ? input.Choices
        : [];
    const settingsRaw = isRecord(input.settings) ? input.settings : isRecord(input.Settings) ? input.Settings : {};
    return {
      survey: normalizeRows(surveyRaw),
      choices: normalizeRows(choicesRaw),
      settings: normalizeRow(settingsRaw),
      sheetNames: ["survey", "choices", "settings"],
    };
  }
  throw new Error("XLSForm imports must be .xlsx workbook bytes or a JSON object with survey/choices/settings sheets.");
}

function buildXlsFormField(
  ctx: ImporterContext,
  row: Record<string, string>,
  key: string,
  choiceLists: Map<string, FormChoice[]>,
  resolveRef: (token: string) => string | undefined,
  language: string | undefined,
  rowIndex: number,
): FormField {
  const path = `survey[${rowIndex}]`;
  const typeRaw = text(row.type).trim();
  const label = rowLabel(row, "label", language) || key;
  const hint = rowLabel(row, "hint", language);
  const appearance = text(row.appearance).toLowerCase();
  const match = /^([A-Za-z_][\w]*)(?:\s+([\s\S]+))?$/.exec(typeRaw);
  const kind = (match?.[1] ?? typeRaw).toLowerCase();
  const listName = (match?.[2] ?? "").trim();
  let type: FormField["type"] = "text";
  const extra: Partial<FormField> = {};
  if (["select_one", "select_one_external"].includes(kind)) {
    type = appearance.includes("minimal") ? "select" : "radio";
    const found = lookupChoiceList(choiceLists, listName);
    if (!found.list) {
      importerIssue(ctx, "xlsform-missing-choices", `Choice list "${listName}" for "${label}" was not found in the choices sheet; an empty option list was imported.`, path);
    }
    extra.options = found.list ?? [];
  } else if (["select_multiple", "select_multiple_from_file"].includes(kind)) {
    type = "checkboxes";
    const found = lookupChoiceList(choiceLists, listName);
    if (!found.list) {
      importerIssue(ctx, "xlsform-missing-choices", `Choice list "${listName}" for "${label}" was not found in the choices sheet; an empty option list was imported.`, path);
    }
    extra.options = found.list ?? [];
  } else if (kind === "rank") {
    type = "ranking";
    const found = lookupChoiceList(choiceLists, listName);
    if (!found.list) {
      importerIssue(ctx, "xlsform-missing-choices", `Ranking list "${listName}" for "${label}" was not found in the choices sheet.`, path);
    }
    extra.options = found.list ?? [];
  } else if (kind === "note") {
    type = "static";
    extra.content = label;
  } else if (kind === "calculate") {
    type = "calculated";
  } else if (kind === "image" || kind === "photo") {
    type = "image";
  } else if (["file", "audio", "video", "binary"].includes(kind)) {
    type = "file";
  } else if (["geopoint", "geotrace", "geoshape", "gps"].includes(kind)) {
    if (kind === "geopoint" || kind === "gps") type = "map";
    else {
      type = "textarea";
      importerIssue(ctx, "xlsform-geo-type-approximated", `${kind} on "${label}" was converted to a textarea; raw type and constraints are preserved in extensions.`, path);
    }
  } else if (kind === "barcode") {
    type = "text";
    importerIssue(ctx, "xlsform-barcode-type-approximated", `Barcode question "${label}" was converted to text; raw type is preserved in extensions.`, path);
  } else if (kind === "date") type = "date";
  else if (kind === "datetime") type = "datetime";
  else if (kind === "time") type = "time";
  else if (kind === "integer" || kind === "decimal" || kind === "number") type = "number";
  else if (kind === "range") {
    type = "range";
    const params = Object.fromEntries(
      text(row.parameters)
        .split(/\s+/)
        .map((part) => part.split("="))
        .filter((pair) => pair.length === 2)
        .map(([name, value]) => [name!.toLowerCase(), value!]),
    );
    const min = finiteNumber(params.start ?? params.min) ?? 0;
    const max = finiteNumber(params.end ?? params.max) ?? 100;
    const step = finiteNumber(params.step) ?? 1;
    extra.range = { min, max, step: step > 0 ? step : 1, showValue: true };
    extra.validation = { min, max };
  } else if (kind === "text" || kind === "string") {
    type = ["multiline", "textarea"].some((token) => appearance.includes(token)) ? "textarea" : "text";
  } else if (["acknowledge", "trigger", "xml-external"].includes(kind)) {
    importerIssue(ctx, "xlsform-type-unsupported", `ODK type "${typeRaw}" on "${label}" has no direct equivalent; converted to text with raw metadata preserved.`, path);
    type = "text";
  } else if (kind === "select_one_from_file" || kind === "select_multiple_from_file_advanced") {
    importerIssue(ctx, "xlsform-type-unsupported", `ODK type "${typeRaw}" on "${label}" has no direct equivalent; converted to text with raw metadata preserved.`, path);
    type = "text";
  } else {
    importerIssue(ctx, "xlsform-type-unsupported", `ODK type "${typeRaw || "unknown"}" on "${label}" is not mapped natively; converted to text with raw metadata preserved.`, path);
    type = "text";
  }
  const field = baseField(key, type, label, {
    ...(hint ? { hint } : {}),
    ...extra,
    extensions: {
      xlsform: {
        type: typeRaw,
        ...(listName ? { listName } : {}),
        ...(appearance ? { appearance } : {}),
        raw: row,
      },
    },
  });
  applyBindAttributes(
    ctx,
    {
      field,
      relativePath: key,
      bind: {
        required: text(row.required),
        relevant: text(row.relevant),
        constraint: text(row.constraint),
        constraint_message: text(row.constraint_message),
        calculation: text(row.calculation),
        readonly: text(row.read_only),
        ...(text(row.default) ? { default: text(row.default) } : {}),
      },
    },
    resolveRef,
    path,
  );
  const choiceFilter = text(row.choice_filter);
  if (choiceFilter) {
    importerIssue(ctx, "xlsform-choice-filter-preserved", `Choice filter "${choiceFilter}" on "${label}" was preserved in extensions; CrownForms uses static choices unless a lookup is configured.`, `${path}.choice_filter`);
  }
  return field;
}

function emptyForm(ctx: ImporterContext, title: string, id: string, sectionTitle = "Questions"): FormDefinition {
  void ctx;
  return makeBaseForm({
    id: safeSlug(id, "xlsform"),
    name: title || safeSlug(id, "xlsform"),
    title: title || "Imported XLSForm",
    sections: [makeSection("questions", sectionTitle, [])],
  });
}

function convertXlsFormWorkbook(
  ctx: ImporterContext,
  workbook: ParsedWorkbook,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date },
): ConversionResult<FormDefinition> {
  const language = text(workbook.settings.default_language) || undefined;
  const title = text(workbook.settings.form_title ?? workbook.settings.title) || "Imported XLSForm";
  const formId = text(workbook.settings.form_id ?? workbook.settings.id) || safeSlug(title, "xlsform");
  const hasTranslations = [...workbook.survey, ...workbook.choices].some((row) =>
    Object.keys(row).some((key) => /^(?:label|hint|constraint_message)::/i.test(key)),
  );
  if (hasTranslations) {
    importerIssue(ctx, "xlsform-translations-preserved", "Multiple language label/hint columns were preserved in extensions; the default-language label is used on the form.");
  }
  const choices = choiceRowsToMap(workbook.choices, ctx, language);
  const usedKeys = new Set<string>();
  const keyByName = new Map<string, string>();
  const rowKeys = new Map<number, string>();
  const resolveRef = (token: string): string | undefined => {
    const normalized = token.replace(/^\$\{|\}$/g, "").trim();
    if (keyByName.has(normalized)) return keyByName.get(normalized);
    const parts = normalized.split(/[\/]/).filter(Boolean);
    const last = parts[parts.length - 1];
    if (last && keyByName.has(last)) return keyByName.get(last);
    return undefined;
  };
  void options;
  for (const [index, row] of workbook.survey.entries()) {
    const typeRaw = text(row.type).trim();
    if (!typeRaw || /^end[\s_]/.test(typeRaw.toLowerCase())) continue;
    const name = text(row.name) || text(row.type).split(/\s+/).slice(1).join(" ") || `field_${index + 1}`;
    const key = makeFieldKey(name, usedKeys, "field");
    rowKeys.set(index, key);
    if (text(row.name) && !keyByName.has(text(row.name))) keyByName.set(text(row.name), key);
  }
  const fields: FormField[] = [];
  const stack: Array<{ kind: "group" | "repeater"; field: FormField }> = [];
  const append = (field: FormField): void => {
    if (stack.length > 0) {
      const parent = stack[stack.length - 1]!.field;
      parent.children = [...(parent.children ?? []), field];
    } else {
      fields.push(field);
    }
  };
  for (const [index, row] of workbook.survey.entries()) {
    const typeRaw = text(row.type).trim();
    if (!typeRaw) continue;
    const normalizedType = typeRaw.toLowerCase().replace(/_/g, " ").replace(/\s+/g, " ").trim();
    const begin = /^begin (group|repeat)(?:\s+(.*))?$/.exec(normalizedType);
    if (begin) {
      const kind = begin[1] === "repeat" ? "repeater" : "group";
      const key = rowKeys.get(index)!;
      const name = text(row.name) || begin[2] || `group_${index + 1}`;
      const label = rowLabel(row, "label", language) || name;
      const hint = rowLabel(row, "hint", language);
      const field = baseField(key, kind, label, {
        ...(hint ? { hint } : {}),
        ...(kind === "repeater" ? { children: [] } : { children: [] }),
        extensions: { xlsform: { type: typeRaw, raw: row } },
      });
      applyBindAttributes(
        ctx,
        {
          field,
          relativePath: key,
          bind: {
            relevant: text(row.relevant),
            readonly: text(row.read_only),
            ...(text(row.required) ? { required: text(row.required) } : {}),
          },
        },
        (token) => keyByName.get(token.replace(/^\$\{|\}$/g, "").trim()) ?? keyByName.get(token.split("/").pop() ?? "") ?? undefined,
        `survey[${index}]`,
      );
      if (kind === "repeater") {
        const repeatCount = text(row.repeat_count);
        if (repeatCount) {
          const fixed = finiteNumber(repeatCount);
          if (fixed !== undefined && Number.isInteger(fixed) && fixed >= 0) {
            field.minItems = fixed;
            field.maxItems = fixed;
          } else {
            importerIssue(ctx, "xlsform-repeat-count-preserved", `Dynamic repeat_count "${repeatCount}" on "${label}" was preserved in extensions; fixed repeat counts map to min/max items.`, `survey[${index}].repeat_count`);
          }
        }
      }
      append(field);
      stack.push({ kind, field });
      continue;
    }
    const end = /^end (group|repeat)$/.exec(normalizedType);
    if (end) {
      const expected = end[1] === "repeat" ? "repeater" : "group";
      if (stack.length === 0) {
        importerIssue(ctx, "xlsform-unbalanced-block", `Unexpected "${typeRaw}" at survey row ${index + 1}.`, `survey[${index}]`);
      } else if (stack[stack.length - 1]!.kind !== expected) {
        importerIssue(ctx, "xlsform-unbalanced-block", `"${typeRaw}" at survey row ${index + 1} does not match the open ${stack[stack.length - 1]!.kind}.`, `survey[${index}]`);
        stack.pop();
      } else {
        stack.pop();
      }
      continue;
    }
    const key = rowKeys.get(index)!;
    const field = buildXlsFormField(ctx, row, key, choices.map, resolveRef, language, index);
    append(field);
  }
  if (stack.length > 0) {
    importerIssue(ctx, "xlsform-unbalanced-block", `${stack.length} group/repeat block(s) were not closed; fields remain nested in the open groups.`);
  }
  const hasChoiceFilter = choices.hasFilter || workbook.survey.some((row) => text(row.choice_filter) !== "");
  if (choices.hasFilter && !workbook.survey.some((row) => text(row.choice_filter) !== "")) {
    importerIssue(ctx, "xlsform-choice-filter-preserved", "Choice rows include filter columns; filters were preserved in choice fields/extensions.");
  }
  void hasChoiceFilter;
  const form = makeBaseForm({
    id: safeSlug(formId, "xlsform"),
    name: title,
    title,
    sections: [makeSection("questions", "Questions", fields)],
  });
  const result = finalizeImportedForm(ctx, form, {
    sourceId: formId,
    sourceName: title,
    extensionKey: "xlsform",
  });
  const existingExtensions = isRecord(result.form.metadata?.extensions) ? result.form.metadata!.extensions! : {};
  const existing = isRecord(existingExtensions.xlsform) ? existingExtensions.xlsform : {};
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      xlsform: {
        ...existing,
        format: "xlsform",
        sheetNames: workbook.sheetNames,
        settings: workbook.settings,
        ...(language ? { defaultLanguage: language } : {}),
        ...(text(workbook.settings.version) ? { version: text(workbook.settings.version) } : {}),
        choiceLists: Object.fromEntries(choices.map.entries()),
        rawChoiceRows: workbook.choices,
        rawSurveyRows: workbook.survey,
      },
    },
  };
  return result;
}

/* -------------------------------------------------------------------------- */
/* XForm XML converter                                                        */
/* -------------------------------------------------------------------------- */

function normalizeInstancePath(raw: string, rootName: string): string {
  const trimmed = raw.replace(/^\$\{|\}$/g, "").trim();
  if (!trimmed) return "";
  const parts = trimmed.replace(/^\/+/, "").split("/").filter(Boolean);
  if (parts[0] === rootName || parts[0] === "data") parts.shift();
  return parts.join("/");
}

function convertXFormXml(
  ctx: ImporterContext,
  xml: string,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date },
): ConversionResult<FormDefinition> {
  const document = parseXml(xml);
  const html = xmlFindFirst(document, "html");
  if (!html) throw new Error("XForm XML must contain an html root element.");
  const head = xmlChildren(html, "head")[0];
  const body = xmlChildren(html, "body")[0];
  const model = xmlFindFirst(head, "model");
  const instance = xmlFindFirst(model, "instance");
  const instanceRoot = xmlElements(instance)[0];
  if (!model || !instanceRoot) throw new Error("XForm XML must contain a model/instance definition.");
  const rootName = instanceRoot.local || "data";
  const headTitle = plainText(xmlText(xmlChildren(head, "title")[0]));
  const formId = xmlAttr(instanceRoot, "id") || safeSlug(headTitle, "xform");
  const title = headTitle || formId;
  const binds = new Map<string, Record<string, string>>();
  for (const bind of xmlChildren(model, "bind")) {
    const nodeset = xmlAttr(bind, "nodeset", "ref");
    if (!nodeset) continue;
    const relative = normalizeInstancePath(nodeset, rootName);
    if (relative) binds.set(relative, bind.attrs);
  }
  const usedKeys = new Set<string>();
  const pathToKey = new Map<string, string>();
  const keyByLast = new Map<string, string>();
  const pending: PendingBind[] = [];
  const fields: FormField[] = [];
  const createdPaths = new Set<string>();
  void options;

  const resolveRef = (token: string): string | undefined => {
    if (pathToKey.has(token)) return pathToKey.get(token);
    const relative = normalizeInstancePath(token, rootName);
    if (relative && pathToKey.has(relative)) return pathToKey.get(relative);
    const last = (relative || token).split("/").filter(Boolean).pop();
    if (last && keyByLast.has(last)) return keyByLast.get(last);
    return undefined;
  };

  const controlTypeFromBind = (bind: Record<string, string> | undefined, tag: string, mediatype: string): { type: FormField["type"]; warning?: string } => {
    if (tag === "select1") return { type: "radio" };
    if (tag === "select") return { type: "checkboxes" };
    if (tag === "rank") return { type: "ranking" };
    if (tag === "upload") return { type: mediatype.toLowerCase().startsWith("image/") ? "image" : "file" };
    if (tag === "range") return { type: "range" };
    if (tag === "note") return { type: "static" };
    const bindType = text(bind?.type).toLowerCase().split(/\s+/)[0] ?? "";
    if (["int", "integer", "decimal", "double", "float", "number"].includes(bindType)) return { type: "number" };
    if (bindType === "date") return { type: "date" };
    if (bindType === "datetime") return { type: "datetime" };
    if (bindType === "time") return { type: "time" };
    if (bindType === "binary") return { type: "file" };
    if (bindType === "geopoint") return { type: "map" };
    if (bindType === "geotrace" || bindType === "geoshape") return { type: "textarea", warning: `ODK ${bindType} was converted to a textarea.` };
    if (bindType === "barcode") return { type: "text", warning: "ODK barcode was converted to text." };
    if (bindType === "select1") return { type: "radio" };
    if (bindType === "select") return { type: "checkboxes" };
    return { type: "text" };
  };

  const choicesFromNode = (node: XmlNode): FormChoice[] => {
    const items = xmlChildren(node, "item");
    const choices: FormChoice[] = [];
    for (const item of items) {
      const label = plainText(xmlText(xmlChildren(item, "label")[0] ?? xmlFindFirst(item, "label")));
      const value = plainText(xmlText(xmlChildren(item, "value")[0] ?? xmlFindFirst(item, "value")));
      if (!label && !value) continue;
      choices.push({ label: label || value, value: value || label });
    }
    if (items.length === 0 && xmlChildren(node, "itemset").length > 0) {
      importerIssue(ctx, "xform-itemset-unresolved", "Dynamic itemset choices were preserved in extensions but could not be resolved statically; options are empty.");
    }
    return choices;
  };

  const visit = (node: XmlNode, parentPath: string): FormField | undefined => {
    const tag = node.local;
    const refAttr = xmlAttr(node, "ref", "nodeset");
    if (["group", "repeat"].includes(tag)) {
      const relative = normalizeInstancePath(refAttr, rootName) || `${parentPath ? `${parentPath}/` : ""}${tag}_${fields.length + 1}`;
      const last = relative.split("/").filter(Boolean).pop() || tag;
      const key = makeFieldKey(last, usedKeys, tag);
      pathToKey.set(relative, key);
      keyByLast.set(last, key);
      createdPaths.add(relative);
      const label = plainText(xmlText(xmlChildren(node, "label")[0])) || last;
      const hint = plainText(xmlText(xmlChildren(node, "hint")[0]));
      const field = baseField(key, tag === "repeat" ? "repeater" : "group", label, {
        ...(hint ? { hint } : {}),
        children: [],
        extensions: { xform: { tag, ref: refAttr } },
      });
      for (const child of xmlElements(node)) {
        if (["label", "hint", "help", "media"].includes(child.local)) continue;
        const childField = visit(child, relative);
        if (childField) field.children!.push(childField);
      }
      const bind = binds.get(relative);
      if (bind) pending.push({ field, bind, relativePath: relative });
      return field;
    }
    if (!refAttr) return undefined;
    const relative = normalizeInstancePath(refAttr, rootName);
    if (!relative) return undefined;
    const last = relative.split("/").filter(Boolean).pop() || "field";
    const key = makeFieldKey(last, usedKeys, "field");
    pathToKey.set(relative, key);
    keyByLast.set(last, key);
    createdPaths.add(relative);
    const bind = binds.get(relative);
    const label = plainText(xmlText(xmlChildren(node, "label")[0])) || key;
    const hint = plainText(xmlText(xmlChildren(node, "hint")[0]));
    const appearance = xmlAttr(node, "appearance").toLowerCase();
    const mapped = controlTypeFromBind(bind, tag, xmlAttr(node, "mediatype"));
    let type = mapped.type;
    if (mapped.warning) {
      importerIssue(ctx, "xform-type-approximated", `Question "${label}": ${mapped.warning}`, relative);
    }
    if (tag === "select1" && appearance.includes("minimal")) type = "select";
    const extra: Partial<FormField> = {};
    if (["select1", "select", "rank"].includes(tag)) {
      extra.options = choicesFromNode(node);
      if (tag === "select1" && extra.options.length === 0) {
        const found = xmlChildren(node, "itemset");
        if (found.length === 0) {
          importerIssue(ctx, "xform-select-without-choices", `Select question "${label}" has no static items; an empty option list was imported.`, relative);
        }
      }
    }
    if (tag === "range") {
      const min = finiteNumber(xmlAttr(node, "start", "min")) ?? 0;
      const max = finiteNumber(xmlAttr(node, "end", "max")) ?? 100;
      const step = finiteNumber(xmlAttr(node, "step")) ?? 1;
      extra.range = { min, max, step: step > 0 ? step : 1, showValue: true };
      extra.validation = { min, max };
    }
    if (type === "static") extra.content = label;
    if (tag === "input" && (appearance.includes("multiline") || appearance.includes("textarea"))) type = "textarea";
    const field = baseField(key, type, label, {
      ...(hint ? { hint } : {}),
      ...extra,
      extensions: { xform: { tag, ref: refAttr, bind: bind ?? {}, ...(appearance ? { appearance } : {}) } },
    });
    if (bind) pending.push({ field, bind, relativePath: relative });
    return field;
  };

  for (const child of xmlElements(body)) {
    const field = visit(child, "");
    if (field) fields.push(field);
  }
  if (!body) importerIssue(ctx, "xform-missing-body", "XForm XML did not contain an h:body; only calculated/bind fields were imported.");
  // Bind-only calculate fields (no body control) are common in ODK XForms.
  for (const [relative, bind] of binds.entries()) {
    if (createdPaths.has(relative)) continue;
    const calculation = text(bind.calculation ?? bind.calculate);
    if (!calculation) {
      importerIssue(ctx, "xform-bind-without-control", `Bind "${relative}" has no body control and no calculation; preserved in extensions.`, relative);
      continue;
    }
    const last = relative.split("/").filter(Boolean).pop() || "calculated";
    const key = makeFieldKey(last, usedKeys, "calculated");
    pathToKey.set(relative, key);
    keyByLast.set(last, key);
    createdPaths.add(relative);
    const field = baseField(key, "calculated", key, {
      hidden: true,
      extensions: { xform: { tag: "bind", ref: relative, bind } },
    });
    fields.push(field);
    pending.push({ field, bind, relativePath: relative });
  }
  for (const item of pending) {
    applyBindAttributes(ctx, item, resolveRef, item.relativePath);
  }
  const form = makeBaseForm({
    id: safeSlug(formId, "xform"),
    name: title,
    title,
    sections: [makeSection("questions", "Questions", fields)],
  });
  const result = finalizeImportedForm(ctx, form, {
    sourceId: formId,
    sourceName: title,
    extensionKey: "xlsform",
  });
  const existingExtensions = isRecord(result.form.metadata?.extensions) ? result.form.metadata!.extensions! : {};
  const existing = isRecord(existingExtensions.xlsform) ? existingExtensions.xlsform : {};
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      xlsform: {
        ...existing,
        format: "xform",
        instanceRoot: rootName,
        instanceAttributes: instanceRoot.attrs,
        bindCount: binds.size,
      },
    },
  };
  return result;
}

export function convertXlsForm(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("xlsform", options);
  if (typeof input === "string") {
    if (looksLikeXFormXml(input)) return convertXFormXml(ctx, input, options);
    if (input.trim().startsWith("<")) {
      throw new Error("XForm XML must contain an html root and a model/instance definition.");
    }
  }
  return convertXlsFormWorkbook(ctx, parsedWorkbook(input), options);
}
