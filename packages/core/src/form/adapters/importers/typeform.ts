import type { ConversionResult, FormChoice, FormDefinition, FormField } from "../../model/types";
import {
  asArray,
  asRecord,
  baseField,
  bool,
  createImporterContext,
  finalizeImportedForm,
  finiteNumber,
  importerIssue,
  isRecord,
  makeBaseForm,
  makeFieldKey,
  makeSection,
  normalizeChoices,
  safeSlug,
  text,
  type ImporterContext,
} from "./common";

const TYPEFORM_FIELD_TYPES = new Set([
  "short_text",
  "long_text",
  "email",
  "phone_number",
  "number",
  "website",
  "date",
  "dropdown",
  "multiple_choice",
  "picture_choice",
  "yes_no",
  "rating",
  "opinion_scale",
  "ranking",
  "file_upload",
  "signature",
  "payment",
  "legal",
  "matrix",
  "group",
  "hidden",
]);

function looksLikeTypeform(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const candidate = isRecord(value.form) ? value.form : value;
  if (!Array.isArray(candidate.fields)) return false;
  const fields = candidate.fields.filter(isRecord);
  return fields.length > 0 && fields.every((field) => TYPEFORM_FIELD_TYPES.has(text(field.type).toLowerCase()));
}

export { looksLikeTypeform };

function typeformChoices(rawProperties: Record<string, unknown>, ctx: ImporterContext, path: string): FormChoice[] {
  return normalizeChoices(rawProperties.choices, ctx, `${path}.properties.choices`);
}

function mapTypeformType(type: string, properties: Record<string, unknown>): FormField["type"] {
  switch (type) {
    case "short_text":
      return "text";
    case "long_text":
      return "textarea";
    case "email":
      return "email";
    case "phone_number":
      return "phone";
    case "number":
      return "number";
    case "website":
      return "url";
    case "date":
      return "date";
    case "dropdown":
      return "select";
    case "multiple_choice":
      return bool(properties.allow_multiple_selection) ? "checkboxes" : "radio";
    case "picture_choice":
      return bool(properties.allow_multiple_selection) ? "checkboxes" : "radio";
    case "yes_no":
      return "radio";
    case "rating":
      return "rating";
    case "opinion_scale":
      return "rating";
    case "ranking":
      return "ranking";
    case "file_upload":
      return "file";
    case "signature":
      return "signature";
    case "payment":
      return "payment";
    case "legal":
      return "checkbox";
    case "matrix":
      return "matrix";
    case "group":
      return "group";
    default:
      return "unknown";
  }
}

function convertTypeformField(raw: Record<string, unknown>, ctx: ImporterContext, usedKeys: Set<string>, path: string): FormField | null {
  const sourceType = text(raw.type).toLowerCase();
  const properties = asRecord(raw.properties);
  const validations = asRecord(raw.validations);
  const ref = text(raw.ref) || text(raw.id) || text(raw.title) || "field";
  const key = makeFieldKey(ref, usedKeys, "field");
  const mappedType = mapTypeformType(sourceType, properties);
  if (mappedType === "unknown") {
    importerIssue(ctx, "typeform-field-unsupported", `Typeform field type "${sourceType}" is not supported natively and was preserved as an unknown field.`, path);
  }
  const title = text(raw.title) || ref;
  const field = baseField(key, mappedType, title, {
    extensions: { typeform: { type: sourceType, ...(ref ? { ref } : {}), ...(text(raw.id) ? { id: text(raw.id) } : {}) } },
  });
  if (text(properties.description)) field.hint = text(properties.description);
  if (text(properties.placeholder)) field.placeholder = text(properties.placeholder);
  if (bool(validations.required)) field.required = true;
  if (text(validations.required)) field.required = bool(validations.required);
  if (text(raw.required)) field.required = bool(raw.required);
  const validation: NonNullable<FormField["validation"]> = {};
  const minLength = finiteNumber(validations.min_length);
  const maxLength = finiteNumber(validations.max_length);
  const minValue = finiteNumber(validations.min_value);
  const maxValue = finiteNumber(validations.max_value);
  if (minLength !== undefined) validation.minLength = minLength;
  if (maxLength !== undefined) validation.maxLength = maxLength;
  if (minValue !== undefined) validation.min = minValue;
  if (maxValue !== undefined) validation.max = maxValue;
  if (text(validations.format)) {
    const format = text(validations.format).toLowerCase();
    if (format === "email" && field.type === "text") field.type = "email";
    else if (format === "url" && field.type === "text") field.type = "url";
    else if (format === "phone" && field.type === "text") field.type = "phone";
  }
  if (Object.keys(validation).length > 0) field.validation = validation;

  if (mappedType === "radio" || mappedType === "checkboxes" || mappedType === "select" || mappedType === "ranking") {
    let choices: FormChoice[] = typeformChoices(properties, ctx, path);
    if (sourceType === "yes_no" && choices.length === 0) {
      choices = [
        { label: "Yes", value: "yes" },
        { label: "No", value: "no" },
      ];
    }
    if (choices.length > 0) field.options = choices;
    if (bool(properties.allow_other_choice)) field.allowOther = true;
    if (sourceType === "picture_choice") {
      field.extensions = {
        ...(field.extensions ?? {}),
        typeform: { ...(isRecord(field.extensions?.typeform) ? field.extensions.typeform : {}), pictureChoice: true },
      };
    }
    if (mappedType === "checkboxes") field.multiple = true;
  }
  if (mappedType === "rating") {
    const steps = finiteNumber(properties.steps) ?? finiteNumber(properties.scale_max) ?? 5;
    const scaleMin = finiteNumber(properties.scale_min);
    const min = scaleMin ?? (finiteNumber(properties.start_at_zero) === 0 ? 0 : 1);
    const labels = asArray(properties.labels).map((item) => text(item)).filter(Boolean);
    field.rating = {
      min,
      max: Math.max(min, steps),
      icon: sourceType === "opinion_scale" ? "number" : "star",
      ...(labels.length > 0 ? { labels } : {}),
    };
  }
  if (mappedType === "matrix") {
    const rows = normalizeChoices(properties.rows ?? properties.choices, ctx, `${path}.properties.rows`);
    const columns = normalizeChoices(properties.columns ?? properties.choices, ctx, `${path}.properties.columns`);
    field.matrix = { rows, columns, multiple: bool(properties.allow_multiple_selection) };
  }
  if (mappedType === "file") {
    if (bool(properties.allow_multiple_uploads)) field.multiple = true;
  }
  if (mappedType === "payment") {
    const amount = properties.amount ?? properties.price ?? properties.value;
    const currency = text(properties.currency).toUpperCase() || "GBP";
    field.payment = {
      provider: text(properties.provider) || "sandbox",
      ...(amount !== undefined && amount !== null ? { amount: typeof amount === "number" ? amount : text(amount) } : {}),
      currency,
      ...(text(properties.description) ? { description: text(properties.description) } : {}),
      testMode: true,
    };
  }
  if (mappedType === "group") {
    const nestedProperties = asRecord(properties.properties);
    const children = asArray(properties.fields ?? nestedProperties.fields)
      .filter(isRecord)
      .map((child, index) => convertTypeformField(child, ctx, usedKeys, `${path}.properties.fields[${index}]`))
      .filter((child): child is FormField => child !== null);
    field.children = children;
  }
  if (mappedType === "unknown") {
    field.extensions = { ...(field.extensions ?? {}), typeform: { ...(isRecord(field.extensions?.typeform) ? field.extensions.typeform : {}), raw } };
  }
  return field;
}

export function convertTypeform(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("typeform", options);
  const source = isRecord(input) && isRecord(input.form) ? input.form : asRecord(input);
  const rawFields = asArray(source.fields).filter(isRecord);
  const usedKeys = new Set<string>();
  const fields = rawFields
    .map((field, index) => convertTypeformField(field, ctx, usedKeys, `fields[${index}]`))
    .filter((field): field is FormField => field !== null);
  const title = text(source.title) || "Imported Typeform";
  const id = text(source.id) || `typeform-${safeSlug(title)}`;
  const answerFields = fields.filter((field) => !field.hidden);
  const thankyou = asArray(source.thankyou_screens).filter(isRecord);
  const message = thankyou[0] ? text(thankyou[0].title) : "";
  const form = makeBaseForm({
    id,
    name: text(source.name) || title,
    title,
    sections: [makeSection("form", "Form", answerFields)],
    ...(message || thankyou.length > 0
      ? {
          submission: {
            ...(message ? { message } : {}),
            ...(text(asRecord(source.settings).redirect_url) ? { redirectUrl: text(asRecord(source.settings).redirect_url) } : {}),
          },
        }
      : {}),
  });
  const hiddenFields = asArray(source.hidden).filter(isRecord).map((field) => ({
    ref: text(field.ref) || text(field.name),
    title: text(field.title),
  }));
  form.metadata = {
    ...(form.metadata ?? {}),
    extensions: {
      typeform: {
        ...(hiddenFields.length > 0 ? { hidden: hiddenFields } : {}),
        ...(asArray(source.logic).length > 0 ? { logic: source.logic } : {}),
        ...(asArray(source.welcome_screens).length > 0 ? { welcomeScreens: source.welcome_screens } : {}),
        ...(thankyou.length > 0 ? { thankyouScreens: source.thankyou_screens } : {}),
        ...(source.settings ? { settings: source.settings } : {}),
        ...(source.variables ? { variables: source.variables } : {}),
      },
    },
  };
  if (asArray(source.logic).length > 0) {
    importerIssue(ctx, "typeform-logic-preserved", "Typeform logic (jumps, variables, piping) was preserved in extensions; convert branches to flow stages as needed.");
  }
  if (hiddenFields.length > 0) {
    importerIssue(ctx, "typeform-hidden-preserved", "Typeform hidden fields were preserved in extensions; map them to host tokens or hidden fields as needed.");
  }
  if (asArray(source.variables).length > 0) {
    importerIssue(ctx, "typeform-variables-preserved", "Typeform score/price variables were preserved in extensions and are not evaluated automatically.");
  }
  return finalizeImportedForm(ctx, form, { sourceId: id, sourceName: title, extensionKey: "typeform" });
}
