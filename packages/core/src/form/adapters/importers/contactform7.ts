import type { ConversionResult, FormChoice, FormDefinition, FormField } from "../../model/types";
import {
  baseField,
  createImporterContext,
  finalizeImportedForm,
  importerIssue,
  isRecord,
  makeBaseForm,
  makeFieldKey,
  makeSection,
  safeSlug,
  text,
} from "./common";

const CF7_FIELD_TYPES = new Set([
  "text",
  "text*",
  "email",
  "email*",
  "url",
  "url*",
  "tel",
  "tel*",
  "number",
  "number*",
  "range",
  "range*",
  "date",
  "date*",
  "textarea",
  "textarea*",
  "select",
  "select*",
  "checkbox",
  "checkbox*",
  "radio",
  "radio*",
  "acceptance",
  "acceptance*",
  "file",
  "file*",
  "hidden",
  "quiz",
]);

function contactForm7Content(value: unknown): { content: string; title?: string } | undefined {
  if (typeof value === "string") return { content: value };
  if (isRecord(value)) {
    const content =
      typeof value.content === "string"
        ? value.content
        : typeof value.form === "string"
          ? value.form
          : typeof value.template === "string"
            ? value.template
            : undefined;
    if (content === undefined) return undefined;
    const title = typeof value.title === "string" && value.title.trim() ? value.title.trim() : undefined;
    return { content, ...(title ? { title } : {}) };
  }
  return undefined;
}

/** Detect Contact Form 7 shortcode templates (text, or `{ content, title? }`). */
export function looksLikeContactForm7(value: unknown): boolean {
  const parsed = contactForm7Content(value);
  if (!parsed) return false;
  const content = parsed.content.trim();
  if (!content || content.startsWith("{") || content.startsWith("[")) return false;
  if (/^<\?xml|<!DOCTYPE\s+html/i.test(content)) return false;
  if (/<form[\s>]/i.test(content) && !/\[[a-z][a-z0-9_-]*\*?(?:\s|\])/i.test(content)) return false;
  const tags = [...content.matchAll(/\[([a-z][a-z0-9_-]*)(\*?)(?:\s+([^\]]*))?\]/gi)];
  let supported = 0;
  for (const match of tags) {
    const type = `${match[1]!.toLowerCase()}${match[2] ?? ""}`;
    const hasName = Boolean(match[2] === "*" || (match[3] && match[3].trim()));
    if (CF7_FIELD_TYPES.has(type) && hasName) supported += 1;
  }
  return supported > 0;
}

function stripHtml(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** Tokenize Contact Form 7 tag options, respecting quoted strings (`\"` escapes a quote). */
function tokenizeCf7Args(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote = false;
  let started = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]!;
    if (quote) {
      if (char === "\\" && index + 1 < input.length) {
        current += input[index + 1]!;
        index += 1;
      } else if (char === '"') {
        quote = false;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"') {
      quote = true;
      started = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (started || current !== "") {
        tokens.push(current);
        current = "";
        started = false;
      }
      continue;
    }
    current += char;
    started = true;
  }
  if (started || current !== "") tokens.push(current);
  return tokens;
}

function humanizeCf7Name(name: string): string {
  const cleaned = name.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return "Field";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function parseCf7Choices(args: string[], ctx: ReturnType<typeof createImporterContext>, path: string): FormChoice[] {
  const choices: FormChoice[] = [];
  for (const raw of args) {
    const value = raw.trim();
    if (!value) continue;
    if (
      /^(include_blank|first_as_label|multiple|autocomplete|class:|id:|size:|maxlength:|minlength:|placeholder|data-)/i.test(
        value,
      )
    ) {
      if (value === "include_blank" || value === "first_as_label") {
        importerIssue(ctx, "cf7-option-flag", `Contact Form 7 "${value}" option flag was not imported as a choice.`, path);
      }
      continue;
    }
    const pipe = value.indexOf("|");
    if (pipe >= 0) {
      const label = value.slice(0, pipe).trim() || value.slice(pipe + 1).trim();
      const optionValue = value.slice(pipe + 1).trim() || label;
      choices.push({ label, value: optionValue });
    } else {
      choices.push({ label: value, value });
    }
  }
  return choices;
}

/**
 * Convert a Contact Form 7 template (WPCF7 shortcode text) into a CrownForms
 * definition. Shortcodes are parsed without executing any WordPress/PHP code;
 * labels come from wrapping `<label>` markup or preceding text.
 */
export function convertContactForm7(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; title?: string } = {},
): ConversionResult<FormDefinition> {
  const parsed = contactForm7Content(input);
  if (!parsed || !parsed.content.trim()) {
    throw new Error("Contact Form 7 imports must be a non-empty form template string or { content, title? } object.");
  }
  const ctx = createImporterContext("contactform7", options);
  const content = parsed.content;
  const usedKeys = new Set<string>();

  // Labels wrapped in <label>...</label> around a shortcode.
  const labelByIndex = new Map<number, string>();
  for (const labelMatch of content.matchAll(/<label[^>]*>([\s\S]*?)<\/label>/gi)) {
    const inner = labelMatch[1] ?? "";
    const tagMatch = /\[[a-z][a-z0-9_-]*\*?(?:\s+[^\]]*)?\]/i.exec(inner);
    if (!tagMatch) continue;
    const absoluteIndex = (labelMatch.index ?? 0) + labelMatch[0].indexOf(inner) + tagMatch.index;
    const labelText = stripHtml(inner.replace(tagMatch[0], " "));
    if (labelText) labelByIndex.set(absoluteIndex, labelText);
  }
  // Any wrapping label markup is removed from fallback preceding-text inspection.
  const contentWithoutLabels = content.replace(/<label[^>]*>[\s\S]*?<\/label>/gi, " ");
  const labelsFromSegments = new Map<number, string>();
  {
    let labelOffset = 0;
    // Map indices of tags in label-stripped content back to original indices where possible.
    const tagRegex = /\[[a-z][a-z0-9_-]*\*?(?:\s+[^\]]*)?\]/gi;
    for (const match of contentWithoutLabels.matchAll(tagRegex)) {
      labelsFromSegments.set(labelOffset, stripHtml(contentWithoutLabels.slice(0, match.index ?? 0).split(/\n/).pop() ?? ""));
      labelOffset += 1;
    }
  }

  const fields: FormField[] = [];
  const tagRegex = /\[([a-z][a-z0-9_-]*)(\*?)(?:\s+([^\]]*))?\]/gi;
  let fieldTagCounter = 0;
  let index = 0;
  while (index < content.length) {
    tagRegex.lastIndex = index;
    const match = tagRegex.exec(content);
    if (!match) break;
    index = tagRegex.lastIndex;
    const baseTag = match[1]!.toLowerCase();
    const required = match[2] === "*";
    const typeTag = `${baseTag}${required ? "*" : ""}`;
    const shortcode = match[0];
    const matchIndex = match.index;
    if (baseTag === "submit" || baseTag === "recaptcha" || baseTag === "response" || baseTag === "step") {
      if (baseTag === "recaptcha") {
        importerIssue(
          ctx,
          "cf7-recaptcha-preserved",
          "Contact Form 7 reCAPTCHA shortcode was preserved as metadata; configure host CAPTCHA or Turnstile separately.",
        );
      }
      continue;
    }
    if (baseTag === "quiz") {
      importerIssue(ctx, "cf7-quiz-unsupported", "Contact Form 7 quiz shortcodes are not supported natively and were preserved as metadata.");
      continue;
    }
    const args = tokenizeCf7Args(match[3] ?? "");
    const sourceName = args[0] ?? `${baseTag}-${fields.length + 1}`;
    const fieldTypeArgs = args.slice(1);
    const key = makeFieldKey(sourceName, usedKeys, baseTag);
    const label =
      labelByIndex.get(matchIndex) ||
      labelsFromSegments.get(fieldTagCounter) ||
      humanizeCf7Name(sourceName);
    fieldTagCounter += 1;
    const extensions: Record<string, unknown> = {
      cf7: {
        tag: baseTag,
        shortcode,
        ...(args.length > 0 ? { name: sourceName } : {}),
      },
    };
    let field: FormField;
    switch (baseTag) {
      case "text":
        field = baseField(key, "text", label, { extensions });
        break;
      case "email":
        field = baseField(key, "email", label, { extensions });
        break;
      case "url":
        field = baseField(key, "url", label, { extensions });
        break;
      case "tel":
        field = baseField(key, "phone", label, { extensions });
        break;
      case "number":
      case "range":
        field = baseField(key, "number", label, { extensions });
        break;
      case "date":
        field = baseField(key, "date", label, { extensions });
        break;
      case "textarea":
        field = baseField(key, "textarea", label, { extensions });
        break;
      case "select": {
        const multiple = args.some((arg) => arg.toLowerCase() === "multiple");
        const choices = parseCf7Choices(fieldTypeArgs, ctx, `${sourceName}.options`);
        field = baseField(key, "select", label, {
          extensions,
          ...(choices.length > 0 ? { options: choices } : {}),
          ...(multiple ? { multiple: true } : {}),
        });
        break;
      }
      case "checkbox": {
        const choices = parseCf7Choices(fieldTypeArgs, ctx, `${sourceName}.options`);
        field =
          choices.length > 0
            ? baseField(key, "checkboxes", label, { extensions, options: choices, multiple: true })
            : baseField(key, "checkbox", label, { extensions });
        break;
      }
      case "radio": {
        const choices = parseCf7Choices(fieldTypeArgs, ctx, `${sourceName}.options`);
        field = baseField(key, "radio", label, { extensions, ...(choices.length > 0 ? { options: choices } : {}) });
        break;
      }
      case "acceptance":
        field = baseField(key, "checkbox", label, { extensions });
        break;
      case "file":
        field = baseField(key, "file", label, { extensions });
        break;
      case "hidden": {
        const defaultValue =
          fieldTypeArgs[0] && !["get", "post", "default_get"].includes(fieldTypeArgs[0].toLowerCase())
            ? fieldTypeArgs[0]
            : undefined;
        field = baseField(key, "hidden", label, {
          extensions,
          ...(defaultValue ? { defaultValue } : {}),
        });
        if (!defaultValue) {
          importerIssue(ctx, "cf7-hidden-dynamic", `Contact Form 7 hidden field "${sourceName}" uses a dynamic default (${fieldTypeArgs[0] ?? "none"}); no default was imported.`, sourceName);
        }
        break;
      }
      default:
        field = baseField(key, "unknown", label, { extensions });
        importerIssue(
          ctx,
          "cf7-shortcode-unsupported",
          `Contact Form 7 shortcode "${shortcode.slice(0, 80)}" is not supported natively and was preserved as an unknown field.`,
          sourceName,
        );
    }
    if (required) field.required = true;
    if (fieldTypeArgs.includes("readonly")) field.readOnly = true;
    const placeholderIndex = fieldTypeArgs.findIndex((arg) => arg === "placeholder");
    if (placeholderIndex >= 0 && fieldTypeArgs[placeholderIndex + 1]) {
      field.placeholder = fieldTypeArgs[placeholderIndex + 1];
    }
    if (baseTag === "file") {
      const limitArg = fieldTypeArgs.find((arg) => arg.startsWith("limit:"));
      if (limitArg) {
        const limit = Number.parseInt(limitArg.slice("limit:".length), 10);
        if (Number.isFinite(limit) && limit > 0) {
          field.extensions = { ...(field.extensions ?? {}), cf7: { ...(extensions.cf7 as Record<string, unknown>), fileLimit: limit } };
        }
      }
    }
    fields.push(field);
  }
  if (fields.length === 0) {
    throw new Error("Contact Form 7 template did not contain any supported form fields.");
  }
  const titleFromContent = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(content);
  const title =
    options.title?.trim() ||
    parsed.title ||
    (titleFromContent ? stripHtml(titleFromContent[1] ?? "") : "") ||
    "Contact form";
  const slug = safeSlug(title, "contact-form-7");
  const form = makeBaseForm({
    id: slug,
    name: slug,
    title,
    sections: [makeSection("contact-form-7", "Form fields", fields)],
  });
  const result = finalizeImportedForm(ctx, form, {
    sourceId: slug,
    sourceName: title,
    extensionKey: "contactform7",
  });
  const extensions = result.form.metadata?.extensions;
  if (extensions && isRecord(extensions)) {
    extensions.contactform7 = {
      ...(isRecord(extensions.contactform7) ? extensions.contactform7 : {}),
      template: content,
    };
  }
  return result;
}
