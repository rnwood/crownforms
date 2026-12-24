/**
 * Dependency-free PDF document generation for submission summaries,
 * confirmation letters and staff downloads. Produces valid PDF 1.4 bytes,
 * supports configurable printable summary templates (PDF and HTML) and
 * converts rich-text/HTML field values to plain text safely.
 */
import { formatMapCoordinates, parseMapCoordinates, type FormDefinition } from "./model/types";

export interface SubmissionDocumentRow {
  label: string;
  value: string;
  /** Source field key when the row came from a submitted field. */
  key?: string;
  /** Form section title for grouping when the summary template opts into section headings. */
  section?: string;
}

export interface SubmissionDocumentInput {
  title: string;
  reference?: string;
  submittedAt?: string;
  formTitle?: string;
  rows?: SubmissionDocumentRow[];
  lines?: string[];
  footer?: string;
}

export interface SubmissionDocumentResult {
  filename: string;
  bytes: Uint8Array;
  text: string;
  pageCount: number;
}

function asciiText(value: string): string {
  return value
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u00a3/g, "GBP ")
    .replace(/\u20ac/g, "EUR ")
    .replace(/\u2026/g, "...")
    .replace(/[^\x20-\x7e]/g, "?");
}

function pdfString(value: string): string {
  return asciiText(value).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function wrapLine(value: string, width = 92): string[] {
  const clean = asciiText(value).replace(/\r?\n/g, " ");
  if (clean === "") return [""];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (word.length > width) {
      if (current) {
        lines.push(current);
        current = "";
      }
      for (let index = 0; index < word.length; index += width) lines.push(word.slice(index, index + width));
      continue;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length > width) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [""];
}

/** Build a printable text representation for PDF output or plain-text downloads. */
export function buildSubmissionDocumentText(input: SubmissionDocumentInput): string {
  const lines: string[] = [input.title];
  if (input.formTitle) lines.push(`Form: ${input.formTitle}`);
  if (input.reference) lines.push(`Reference: ${input.reference}`);
  if (input.submittedAt) lines.push(`Submitted: ${input.submittedAt}`);
  lines.push("");
  for (const row of input.rows ?? []) lines.push(`${row.label}: ${row.value}`);
  for (const line of input.lines ?? []) lines.push(line);
  if (input.footer) {
    lines.push("");
    lines.push(input.footer);
  }
  return lines.join("\n");
}

/** Encode a text-only document as PDF 1.4 bytes with basic word wrapping and pagination. */
export function renderPdfDocument(input: {
  title: string;
  lines: string[];
  footer?: string;
}): { bytes: Uint8Array; pageCount: number } {
  const encoder = new TextEncoder();
  const titleLines = wrapLine(input.title, 72).flatMap((line) => wrapLine(line, 72));
  const bodyLines: string[] = [];
  for (const line of input.lines) {
    if (line === "") {
      bodyLines.push("");
      continue;
    }
    bodyLines.push(...wrapLine(line, 96));
  }
  if (input.footer) {
    bodyLines.push("", ...wrapLine(input.footer, 96));
  }
  const bodyPerPage = 50;
  const pages: Array<{ title: string[]; body: string[] }> = [];
  if (bodyLines.length === 0) {
    pages.push({ title: titleLines, body: [] });
  } else {
    for (let index = 0; index < bodyLines.length; index += bodyPerPage) {
      pages.push({
        title: index === 0 ? titleLines : [`${input.title} (continued)`],
        body: bodyLines.slice(index, index + bodyPerPage),
      });
    }
  }
  const pageCount = pages.length;
  const fontRegularId = 3 + pageCount * 2;
  const fontBoldId = fontRegularId + 1;
  const objects: string[] = [];
  const pageKids = pages.map((_page, index) => `${3 + index * 2} 0 R`).join(" ");
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageKids}] /Count ${pageCount} >>`;
  pages.forEach((page, index) => {
    const pageId = 3 + index * 2;
    const contentId = pageId + 1;
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`;
    const streamLines: string[] = ["BT", "/F2 16 Tf", "50 790 Td"];
    page.title.forEach((line, lineIndex) => {
      if (lineIndex > 0) streamLines.push("0 -20 Td");
      streamLines.push(`(${pdfString(line)}) Tj`);
    });
    streamLines.push("0 -28 Td", "/F1 11 Tf", "14 TL");
    for (const line of page.body) {
      streamLines.push(`(${pdfString(line)}) Tj T*`);
    }
    streamLines.push("ET");
    const content = streamLines.join("\n");
    objects[contentId] = `<< /Length ${encoder.encode(content).byteLength} >>\nstream\n${content}\nendstream`;
  });
  objects[fontRegularId] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  objects[fontBoldId] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>";

  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  const push = (part: string | Uint8Array): void => {
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    chunks.push(bytes);
    byteLength += bytes.byteLength;
  };
  push("%PDF-1.4\n%CFPDF\n");
  const offsets: number[] = [];
  const objectCount = fontBoldId;
  for (let id = 1; id <= objectCount; id += 1) {
    offsets[id] = byteLength;
    push(`${id} 0 obj\n${objects[id] ?? "<< >>"}\nendobj\n`);
  }
  const xrefOffset = byteLength;
  let xref = `xref\n0 ${objectCount + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= objectCount; id += 1) {
    xref += `${String(offsets[id] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  push(xref);
  push(`trailer\n<< /Size ${objectCount + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  const bytes = new Uint8Array(byteLength);
  let cursor = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return { bytes, pageCount };
}

/** Build a submission summary PDF and suggested filename from structured rows. */
export function buildSubmissionPdf(input: SubmissionDocumentInput): SubmissionDocumentResult {
  const text = buildSubmissionDocumentText(input);
  const lines = text.split("\n");
  const title = lines[0] ?? input.title;
  const body = lines.slice(1);
  const pdf = renderPdfDocument({
    title: title || input.title,
    lines: body,
    ...(input.footer ? {} : { footer: "Generated by CrownForms" }),
  });
  const referencePart = (input.reference ?? "submission").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "submission";
  return {
    filename: `crownforms-${referencePart}.pdf`,
    bytes: pdf.bytes,
    text,
    pageCount: pdf.pageCount,
  };
}

/* -------------------------------------------------------------------------- */
/* Configurable printable summary templates (PDF and HTML)                    */
/* -------------------------------------------------------------------------- */

export type PdfSummaryFieldFormat = "text" | "date" | "yesno" | "map" | "html" | "number";

export interface PdfSummaryFieldTemplate {
  key: string;
  label?: string;
  format?: PdfSummaryFieldFormat;
}

export interface PdfSummarySectionTemplate {
  heading: string;
  /** Optional interpolated paragraph printed before the section rows. */
  text?: string;
  /** Field keys/labels in this section; omitted/empty means any remaining eligible rows. */
  fields?: string[];
}

export interface PdfSummaryTemplate {
  /** Supports `{{formTitle}}`, `{{reference}}`, `{{submittedAt}}`, `{{date}}`, `{{year}}`, `{{payloadHash}}` and `{{field:key}}`. */
  title?: string;
  subtitle?: string;
  intro?: string;
  footer?: string;
  showFormTitle?: boolean;
  includeReference?: boolean;
  includeSubmittedAt?: boolean;
  includeEvidenceHash?: boolean;
  dateFormat?: "iso" | "uk";
  /** Ordered field selection/overrides; omitted renders eligible rows in submission order. */
  fields?: Array<string | PdfSummaryFieldTemplate>;
  excludeFields?: string[];
  sections?: PdfSummarySectionTemplate[];
  groupBySection?: boolean;
  includeBlank?: boolean;
  /** Convert rich-text/HTML values to plain text in PDF/print output (default true). */
  stripHtml?: boolean;
}

export interface PdfSummaryBuildInput {
  definition?: FormDefinition | null;
  formTitle: string;
  reference?: string;
  submittedAt?: string;
  rows?: SubmissionDocumentRow[];
  payloadHash?: string;
  template?: PdfSummaryTemplate;
  generatedAt?: string;
}

export interface SubmissionPdfSummaryResult extends SubmissionDocumentResult {
  title: string;
  templateApplied: boolean;
}

export interface SubmissionSummaryHtmlResult {
  filename: string;
  html: string;
  text: string;
  title: string;
  templateApplied: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Read the printable summary template from `metadata.extensions.pdfSummary` (or `documents.summaryPdf`). */
export function getPdfSummaryTemplate(definition: FormDefinition | null | undefined): PdfSummaryTemplate | undefined {
  const extensions = definition?.metadata?.extensions;
  const documents = extensions && isPlainRecord(extensions.documents) ? extensions.documents : undefined;
  const raw = extensions?.pdfSummary ?? documents?.summaryPdf;
  if (!isPlainRecord(raw)) return undefined;
  try {
    const cloned = JSON.parse(JSON.stringify(raw)) as PdfSummaryTemplate;
    return isPlainRecord(cloned) ? cloned : undefined;
  } catch {
    return undefined;
  }
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    });
}

/** Convert limited rich-text HTML to readable plain text (blocks to newlines, lists to bullets). */
export function htmlToSummaryText(value: string): string {
  if (!/<\/?[a-z][^>]*>/i.test(value)) return value;
  let text = value;
  text = text.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<li[^>]*>/gi, "\n- ");
  text = text.replace(/<\/(p|div|li|h[1-6]|tr|blockquote|section|article)>/gi, "\n");
  text = text.replace(/<(h[1-6])[^>]*>/gi, "\n");
  text = text.replace(/<[^>]+>/g, "");
  text = decodeHtmlEntities(text);
  return text
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function formatSummaryDate(value: string, includeTime: boolean): string {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return value;
  const date = new Date(ms);
  const pad = (part: number): string => String(part).padStart(2, "0");
  const day = `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`;
  if (!includeTime) return day;
  return `${day} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

function formatYesNo(value: string): string {
  const lower = value.trim().toLowerCase();
  if (["true", "yes", "1", "on", "ticked", "checked"].includes(lower)) return "Yes";
  if (["false", "no", "0", "off", "unticked", "unchecked"].includes(lower)) return "No";
  return value;
}

function normalizeSummaryTemplateFields(
  fields: Array<string | PdfSummaryFieldTemplate> | undefined,
): PdfSummaryFieldTemplate[] | undefined {
  if (!Array.isArray(fields) || fields.length === 0) return undefined;
  const output: PdfSummaryFieldTemplate[] = [];
  for (const entry of fields) {
    if (typeof entry === "string" && entry.trim()) {
      output.push({ key: entry.trim() });
    } else if (isPlainRecord(entry) && typeof entry.key === "string" && entry.key.trim()) {
      output.push({
        key: entry.key.trim(),
        ...(typeof entry.label === "string" && entry.label.trim() ? { label: entry.label.trim() } : {}),
        ...(typeof entry.format === "string" ? { format: entry.format as PdfSummaryFieldFormat } : {}),
      });
    }
  }
  return output.length > 0 ? output : undefined;
}

function formatSummaryRowValue(
  row: SubmissionDocumentRow,
  field: PdfSummaryFieldTemplate | undefined,
  options: { template?: PdfSummaryTemplate; defaultDateFormat: "iso" | "uk" },
): string {
  let value = row.value;
  const stripHtml = options.template?.stripHtml !== false;
  const format = field?.format;
  if (format === "html") value = htmlToSummaryText(value);
  else if (format === "date") value = formatSummaryDate(value, /T|\d:\d/.test(value));
  else if (format === "yesno") value = formatYesNo(value);
  else if (format === "map") {
    const coords = parseMapCoordinates(value);
    if (coords) value = formatMapCoordinates(coords);
  } else if (stripHtml) {
    value = htmlToSummaryText(value);
  }
  if (format !== "date" && options.defaultDateFormat === "uk") {
    // Explicit field templates only use UK date formatting for date fields; headers handle submittedAt.
  }
  return value;
}

function interpolateSummaryTemplate(
  source: string | undefined,
  vars: Record<string, string>,
  rows: SubmissionDocumentRow[],
): string | undefined {
  if (source === undefined) return undefined;
  return source.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, rawToken: string) => {
    const token = rawToken.trim();
    const lower = token.toLowerCase();
    if (lower.startsWith("field:") || lower.startsWith("fields.")) {
      const key = token.slice(lower.startsWith("field:") ? "field:".length : "fields.".length).trim();
      const found = rows.find(
        (row) =>
          row.key?.toLowerCase() === key.toLowerCase() || row.label.trim().toLowerCase() === key.toLowerCase(),
      );
      return found ? found.value : match;
    }
    if (Object.prototype.hasOwnProperty.call(vars, token)) return vars[token] ?? "";
    if (Object.prototype.hasOwnProperty.call(vars, lower)) return vars[lower] ?? "";
    return match;
  });
}

function findSummaryRow(rows: SubmissionDocumentRow[], key: string): SubmissionDocumentRow | undefined {
  const needle = key.trim().toLowerCase();
  return (
    rows.find((row) => row.key?.toLowerCase() === needle) ??
    rows.find((row) => row.label.trim().toLowerCase() === needle)
  );
}

interface SummaryBlock {
  heading?: string;
  lines: string[];
}

interface SummaryModel {
  title: string;
  subtitle?: string;
  headerLines: string[];
  introLines: string[];
  blocks: SummaryBlock[];
  footer?: string;
  text: string;
  displayRows: SubmissionDocumentRow[];
  templateApplied: boolean;
}

function buildSummaryModel(input: PdfSummaryBuildInput): SummaryModel {
  const template = input.template ?? getPdfSummaryTemplate(input.definition);
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  const templateFields = normalizeSummaryTemplateFields(template?.fields);
  const exclude = new Set((template?.excludeFields ?? []).map((entry) => entry.trim().toLowerCase()).filter(Boolean));
  const rows = input.rows ?? [];
  const defaultDateFormat = template?.dateFormat === "uk" ? "uk" : "iso";
  const submittedAtDisplay =
    input.submittedAt && defaultDateFormat === "uk" ? formatSummaryDate(input.submittedAt, true) : (input.submittedAt ?? "");
  const vars: Record<string, string> = {
    formTitle: input.formTitle,
    formtitle: input.formTitle,
    reference: input.reference ?? "",
    submittedAt: submittedAtDisplay,
    submittedat: submittedAtDisplay,
    date: generatedAt.slice(0, 10),
    year: generatedAt.slice(0, 4),
    payloadHash: input.payloadHash ?? "",
    payloadhash: input.payloadHash ?? "",
  };
  const title =
    interpolateSummaryTemplate(template?.title, vars, rows)?.trim() || `${input.formTitle} - submission summary`;
  const subtitle = interpolateSummaryTemplate(template?.subtitle, vars, rows)?.trim();
  const intro = interpolateSummaryTemplate(template?.intro, vars, rows)?.trim();

  const fieldTemplateByKey = new Map<string, PdfSummaryFieldTemplate>();
  for (const item of templateFields ?? []) fieldTemplateByKey.set(item.key.toLowerCase(), item);
  const eligibleRows = rows.filter(
    (row) =>
      !exclude.has((row.key ?? "").toLowerCase()) &&
      !exclude.has(row.label.trim().toLowerCase()) &&
      !fieldsExcludeRow(templateFields, row),
  );
  const formattedFor = (row: SubmissionDocumentRow, field?: PdfSummaryFieldTemplate): SubmissionDocumentRow => ({
    ...row,
    label: field?.label ?? row.label,
    value: formatSummaryRowValue(row, field, { ...(template ? { template } : {}), defaultDateFormat }),
  });

  let displayRows: SubmissionDocumentRow[] = [];
  if (templateFields) {
    for (const field of templateFields) {
      const source = findSummaryRow(rows, field.key);
      if (source) displayRows.push(formattedFor(source, field));
      else if (template?.includeBlank) {
        displayRows.push({
          key: field.key,
          label: field.label ?? field.key,
          value: "(blank)",
        });
      }
    }
  } else {
    displayRows = eligibleRows.map((row) => formattedFor(row, fieldTemplateByKey.get((row.key ?? row.label).toLowerCase())));
  }

  // Ensure interpolation can resolve field placeholders from formatted/raw rows.
  const interpolationRows = displayRows.length > 0 ? displayRows : rows;
  const resolvedTitle = interpolateSummaryTemplate(template?.title, vars, interpolationRows)?.trim() || title;
  const resolvedSubtitle = interpolateSummaryTemplate(template?.subtitle, vars, interpolationRows)?.trim();
  const resolvedIntro = interpolateSummaryTemplate(template?.intro, vars, interpolationRows)?.trim();

  const headerLines: string[] = [];
  if (template?.showFormTitle !== false) headerLines.push(`Form: ${input.formTitle}`);
  if (template?.includeReference !== false && input.reference) headerLines.push(`Reference: ${input.reference}`);
  if (template?.includeSubmittedAt !== false && input.submittedAt) {
    headerLines.push(`Submitted: ${submittedAtDisplay}`);
  }
  const introLines = resolvedIntro ? resolvedIntro.split(/\r?\n/) : [];

  const blocks: SummaryBlock[] = [];
  const usedKeys = new Set<string>();
  const rowKey = (row: SubmissionDocumentRow): string => `${row.key ?? row.label}`.toLowerCase();
  if (Array.isArray(template?.sections) && template.sections.length > 0) {
    for (const section of template.sections) {
      if (!isPlainRecord(section) || typeof section.heading !== "string") continue;
      const lines: string[] = [];
      const sectionText = interpolateSummaryTemplate(section.text, vars, interpolationRows)?.trim();
      if (sectionText) lines.push(...sectionText.split(/\r?\n/));
      const fieldKeys = Array.isArray(section.fields)
        ? section.fields.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
        : [];
      const sectionRows: SubmissionDocumentRow[] = [];
      if (fieldKeys.length > 0) {
        for (const key of fieldKeys) {
          const source = displayRows.find(
            (row) => (row.key ?? "").toLowerCase() === key.toLowerCase() || row.label.toLowerCase() === key.toLowerCase(),
          );
          if (source && !usedKeys.has(rowKey(source))) {
            sectionRows.push(source);
            usedKeys.add(rowKey(source));
          }
        }
      } else {
        for (const row of displayRows) {
          if (!usedKeys.has(rowKey(row))) {
            sectionRows.push(row);
            usedKeys.add(rowKey(row));
          }
        }
      }
      for (const row of sectionRows) lines.push(`${row.label}: ${row.value}`);
      if (lines.length > 0) {
        blocks.push({ heading: interpolateSummaryTemplate(section.heading, vars, interpolationRows) ?? section.heading, lines });
      }
    }
    const remaining = displayRows.filter((row) => !usedKeys.has(rowKey(row)));
    if (remaining.length > 0) blocks.push({ lines: remaining.map((row) => `${row.label}: ${row.value}`) });
  } else if (template?.groupBySection) {
    const groups = new Map<string, SubmissionDocumentRow[]>();
    for (const row of displayRows) {
      const key = row.section?.trim() || "Details";
      const list = groups.get(key) ?? [];
      list.push(row);
      groups.set(key, list);
    }
    for (const [heading, groupRows] of groups) {
      blocks.push({ heading, lines: groupRows.map((row) => `${row.label}: ${row.value}`) });
    }
  } else {
    blocks.push({ lines: displayRows.map((row) => `${row.label}: ${row.value}`) });
  }

  let footer: string | undefined;
  if (template && template.footer !== undefined) {
    const interpolated = interpolateSummaryTemplate(template.footer, vars, interpolationRows)?.trim();
    footer = interpolated ? interpolated : undefined;
  } else if (template?.includeEvidenceHash === true && input.payloadHash) {
    footer = `Payload SHA-256: ${input.payloadHash}`;
  } else if (template?.includeEvidenceHash === false) {
    footer = undefined;
  } else if (input.payloadHash) {
    footer = `Payload SHA-256: ${input.payloadHash}`;
  } else if (!template) {
    footer = "Generated by CrownForms";
  }

  const textLines: string[] = [resolvedTitle];
  if (resolvedSubtitle) textLines.push(resolvedSubtitle);
  textLines.push(...headerLines);
  if (introLines.length > 0) {
    if (textLines.length > 0) textLines.push("");
    textLines.push(...introLines);
  }
  const blocksWithContent = blocks.filter((block) => block.lines.length > 0 || block.heading);
  blocksWithContent.forEach((block, index) => {
    if (index > 0 || textLines.length > 0) textLines.push("");
    if (block.heading) textLines.push(block.heading);
    textLines.push(...block.lines);
  });
  if (footer) {
    textLines.push("", footer);
  }
  return {
    title: resolvedTitle,
    ...(resolvedSubtitle ? { subtitle: resolvedSubtitle } : {}),
    headerLines,
    introLines,
    blocks: blocksWithContent,
    ...(footer ? { footer } : {}),
    text: textLines.join("\n"),
    displayRows: displayRows.map((row) => ({ ...row })),
    templateApplied: Boolean(template),
  };
}

function fieldsExcludeRow(fields: PdfSummaryFieldTemplate[] | undefined, row: SubmissionDocumentRow): boolean {
  if (!fields) return false;
  const keys = new Set(fields.map((field) => field.key.toLowerCase()));
  return !keys.has((row.key ?? "").toLowerCase()) && !keys.has(row.label.trim().toLowerCase());
}

/** Build a templated submission summary PDF (falls back to the standard summary layout with no template). */
export function buildCrownPdfSummary(input: PdfSummaryBuildInput): SubmissionPdfSummaryResult {
  const model = buildSummaryModel(input);
  const bodyLines: string[] = [];
  if (model.subtitle) bodyLines.push(model.subtitle);
  bodyLines.push(...model.headerLines);
  if (model.introLines.length > 0) {
    if (bodyLines.length > 0) bodyLines.push("");
    bodyLines.push(...model.introLines);
  }
  model.blocks.forEach((block, index) => {
    if (index > 0 || bodyLines.length > 0) bodyLines.push("");
    if (block.heading) bodyLines.push(block.heading);
    bodyLines.push(...block.lines);
  });
  const pdf = renderPdfDocument({
    title: model.title,
    lines: bodyLines,
    ...(model.footer ? { footer: model.footer } : {}),
  });
  const referencePart =
    (input.reference ?? "submission").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "submission";
  return {
    filename: `crownforms-${referencePart}.pdf`,
    bytes: pdf.bytes,
    text: model.text,
    pageCount: pdf.pageCount,
    title: model.title,
    templateApplied: model.templateApplied,
  };
}

function escapeSummaryHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Build a printable, sanitised HTML summary page using the same template model as the PDF. */
export function buildSubmissionSummaryHtml(input: PdfSummaryBuildInput): SubmissionSummaryHtmlResult {
  const model = buildSummaryModel(input);
  const rowsHtml = model.blocks
    .map((block) => {
      const heading = block.heading ? `<h2>${escapeSummaryHtml(block.heading)}</h2>` : "";
      const items = block.lines
        .map((line) => {
          const separator = line.indexOf(": ");
          if (separator > 0) {
            return `<div class="row"><dt>${escapeSummaryHtml(line.slice(0, separator))}</dt><dd>${escapeSummaryHtml(line.slice(separator + 2)).replace(/\n/g, "<br>")}</dd></div>`;
          }
          return `<p>${escapeSummaryHtml(line).replace(/\n/g, "<br>")}</p>`;
        })
        .join("");
      return `<section>${heading}<dl>${items}</dl></section>`;
    })
    .join("");
  const headerHtml = model.headerLines.map((line) => `<p class="meta">${escapeSummaryHtml(line)}</p>`).join("");
  const introHtml =
    model.introLines.length > 0
      ? `<div class="intro">${model.introLines.map((line) => `<p>${escapeSummaryHtml(line)}</p>`).join("")}</div>`
      : "";
  const footerHtml = model.footer ? `<footer>${escapeSummaryHtml(model.footer)}</footer>` : "";
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeSummaryHtml(model.title)}</title>
<style>
  body { font-family: Arial, Helvetica, sans-serif; color: #0b0c0c; background: #ffffff; margin: 0; padding: 24px; line-height: 1.45; }
  main { max-width: 800px; margin: 0 auto; }
  h1 { font-size: 24px; margin: 0 0 12px; }
  h2 { font-size: 18px; margin: 20px 0 8px; border-bottom: 1px solid #b1b4b6; padding-bottom: 4px; }
  .meta { margin: 2px 0; color: #505a5f; font-size: 14px; }
  .intro { margin: 16px 0; }
  dl { margin: 0; }
  .row { display: grid; grid-template-columns: minmax(160px, 40%) 1fr; gap: 12px; padding: 6px 0; border-bottom: 1px solid #e6e6e6; }
  dt { font-weight: 600; } dd { margin: 0; overflow-wrap: anywhere; }
  footer { margin-top: 24px; padding-top: 8px; border-top: 1px solid #b1b4b6; color: #505a5f; font-size: 12px; overflow-wrap: anywhere; }
  @media print { body { padding: 0; } main { max-width: none; } section { break-inside: avoid-page; } }
</style>
</head>
<body>
<main>
<h1>${escapeSummaryHtml(model.title)}</h1>
${model.subtitle ? `<p class="meta">${escapeSummaryHtml(model.subtitle)}</p>` : ""}
${headerHtml}
${introHtml}
${rowsHtml}
${footerHtml}
</main>
</body>
</html>`;
  const referencePart =
    (input.reference ?? "submission").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "submission";
  return {
    filename: `crownforms-${referencePart}.html`,
    html,
    text: model.text,
    title: model.title,
    templateApplied: model.templateApplied,
  };
}
