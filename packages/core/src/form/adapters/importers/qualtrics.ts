import { withSurveyNpsFields } from "../../survey";
import type { ConversionResult, FormChoice, FormDefinition, FormField, FormSection } from "../../model/types";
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
  safeSlug,
  text,
  type ImporterContext,
} from "./common";

function decodeEntities(value: string): string {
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
  return decodeEntities(
    String(value)
      .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

interface QsfRoot {
  entry: Record<string, unknown>;
  elements: Array<Record<string, unknown>>;
}

function qsfRoot(input: unknown): QsfRoot | null {
  let candidate: unknown = input;
  if (Array.isArray(candidate)) {
    candidate = candidate.find((item) => isRecord(item) && isRecord(item.SurveyEntry)) ?? candidate[0];
  }
  if (isRecord(candidate) && isRecord(candidate.result)) candidate = candidate.result;
  if (!isRecord(candidate)) return null;
  if (isRecord(candidate.SurveyEntry) && Array.isArray(candidate.SurveyElements)) {
    return {
      entry: candidate.SurveyEntry,
      elements: candidate.SurveyElements.filter(isRecord),
    };
  }
  return null;
}

export function looksLikeQualtrics(value: unknown): boolean {
  return qsfRoot(value) !== null;
}

function qualtricsChoiceLabel(raw: unknown): string {
  if (typeof raw === "string" || typeof raw === "number") return plainText(raw);
  if (!isRecord(raw)) return "";
  return plainText(raw.Display ?? raw.display ?? raw.Text ?? raw.Label ?? raw.text ?? "");
}

function qualtricsChoices(payload: Record<string, unknown>): { choices: FormChoice[]; allowOther: boolean } {
  const rawChoices = asRecord(payload.Choices ?? payload.ChoicesMap);
  const orderRaw = asArray(payload.ChoiceOrder);
  const keys =
    orderRaw.length > 0
      ? orderRaw.map((item) => text(item)).filter(Boolean)
      : Object.keys(rawChoices);
  const choices: FormChoice[] = [];
  let allowOther = false;
  for (const key of keys) {
    const raw = rawChoices[key];
    if (isRecord(raw) && raw.Display === undefined && raw.Text === undefined && raw.TextEntry === true) {
      allowOther = true;
      continue;
    }
    const label = qualtricsChoiceLabel(raw) || key;
    if (isRecord(raw) && bool(raw.TextEntry)) allowOther = true;
    choices.push({ label, value: key });
  }
  if (choices.length === 0) {
    for (const [key, raw] of Object.entries(rawChoices)) {
      const label = qualtricsChoiceLabel(raw);
      if (label || key) choices.push({ label: label || key, value: key });
    }
  }
  return { choices, allowOther };
}

function qualtricsAnswers(payload: Record<string, unknown>): FormChoice[] {
  const rawAnswers = asRecord(payload.Answers);
  const orderRaw = asArray(payload.AnswerOrder);
  const keys =
    orderRaw.length > 0 ? orderRaw.map((item) => text(item)).filter(Boolean) : Object.keys(rawAnswers);
  const rows: FormChoice[] = [];
  for (const key of keys) {
    const label = qualtricsChoiceLabel(rawAnswers[key]) || key;
    rows.push({ label, value: key });
  }
  if (rows.length === 0) {
    for (const [key, raw] of Object.entries(rawAnswers)) {
      rows.push({ label: qualtricsChoiceLabel(raw) || key, value: key });
    }
  }
  return rows;
}

function qsfRequired(payload: Record<string, unknown>): boolean {
  if (payload.Required === true) return true;
  const validation = asRecord(payload.Validation);
  const settings = asRecord(validation.Settings);
  return (
    text(settings.ForceResponse).toUpperCase() === "ON" ||
    text(validation.ForceResponse).toUpperCase() === "ON" ||
    bool(settings.ForceResponse)
  );
}

function xpathLiteral(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

function operandExpression(value: string, keyByQid: Map<string, string>): string {
  const trimmed = value.trim();
  if (keyByQid.has(trimmed)) return keyByQid.get(trimmed)!;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return trimmed;
  if (["true", "false"].includes(trimmed.toLowerCase())) return trimmed.toLowerCase();
  return xpathLiteral(trimmed);
}

/**
 * Translate the commonly exported Qualtrics DisplayLogic condition subset to
 * Crown Expression. Unsupported operators return undefined so the caller can
 * preserve the raw logic and add a warning.
 */
export function translateQualtricsDisplayLogic(
  displayLogic: unknown,
  keyByQid: Map<string, string>,
  multipleByQid: Map<string, boolean>,
): string | undefined {
  if (!isRecord(displayLogic)) return undefined;
  const conditions: string[] = [];
  const entries = Object.entries(displayLogic)
    .filter(([key]) => /^\d+$/.test(key))
    .sort(([a], [b]) => Number(a) - Number(b));
  for (const [, raw] of entries) {
    if (!isRecord(raw)) return undefined;
    const leftQid = text(raw.LeftOperand ?? raw.QuestionID ?? raw.QuestionId);
    const left = keyByQid.get(leftQid);
    if (!left) return undefined;
    const operator = text(raw.Operator ?? raw.operator).toLowerCase();
    const rightRaw = raw.RightOperand ?? raw.RightOperandValue ?? raw.Value ?? "";
    const right = text(rightRaw);
    const rightExpr = operandExpression(right, keyByQid);
    const selectedValueExpr = keyByQid.has(right.trim()) ? keyByQid.get(right.trim())! : xpathLiteral(right);
    const isMulti = multipleByQid.get(leftQid) === true;
    let condition: string | undefined;
    switch (operator) {
      case "selected":
      case "selectedanswer":
        condition = isMulti ? `contains(${left}, ${selectedValueExpr})` : `(${left} == ${selectedValueExpr})`;
        break;
      case "notselected":
      case "notselectedanswer":
        condition = isMulti ? `!contains(${left}, ${selectedValueExpr})` : `(${left} != ${selectedValueExpr})`;
        break;
      case "equalto":
      case "isequalto":
      case "is":
        condition = `(${left} == ${rightExpr})`;
        break;
      case "notequalto":
      case "isnotequalto":
      case "isnot":
        condition = `(${left} != ${rightExpr})`;
        break;
      case "greaterthan":
        condition = `(${left} > ${rightExpr})`;
        break;
      case "greaterthanorequal":
      case "greaterthanorequalto":
        condition = `(${left} >= ${rightExpr})`;
        break;
      case "lessthan":
        condition = `(${left} < ${rightExpr})`;
        break;
      case "lessthanorequal":
      case "lessthanorequalto":
        condition = `(${left} <= ${rightExpr})`;
        break;
      case "contains":
        condition = `contains(${left}, ${rightExpr})`;
        break;
      case "doesnotcontain":
        condition = `!contains(${left}, ${rightExpr})`;
        break;
      case "isempty":
        condition = `empty(${left})`;
        break;
      case "isnotempty":
        condition = `notEmpty(${left})`;
        break;
      default:
        return undefined;
    }
    if (!condition) return undefined;
    const negate = text(raw.Type ?? raw.LogicType).toLowerCase() === "unless";
    conditions.push(negate ? `!(${condition})` : condition);
  }
  if (conditions.length === 0) return undefined;
  const conjunction = text(displayLogic.Conjunction ?? displayLogic.Type).toLowerCase();
  const joiner = conjunction === "any" || conjunction === "or" ? " or " : " and ";
  return conditions.length === 1 ? conditions[0] : `(${conditions.join(joiner)})`;
}

function mapQualtricsQuestion(
  ctx: ImporterContext,
  qid: string,
  payload: Record<string, unknown>,
  key: string,
  path: string,
): FormField {
  const questionType = text(payload.QuestionType).toLowerCase();
  const selector = text(payload.Selector).toUpperCase();
  const label =
    plainText(payload.QuestionText) || text(payload.SecondaryAttribute) || qid;
  const description = plainText(payload.QuestionDescription);
  const required = qsfRequired(payload);
  const { choices, allowOther } = qualtricsChoices(payload);
  const rows = qualtricsAnswers(payload);
  const rawExtension = {
    qid,
    questionType: text(payload.QuestionType),
    selector,
    dataExportTag: text(payload.DataExportTag) || undefined,
    raw: payload,
  };
  const common = {
    ...(description ? { hint: description } : {}),
    required,
    extensions: { qualtrics: rawExtension },
  };
  if (questionType === "mc") {
    if (selector === "DL") {
      return baseField(key, "select", label, { ...common, options: choices });
    }
    const multiple = selector.includes("MA") || /multi/i.test(selector);
    return baseField(key, multiple ? "checkboxes" : "radio", label, {
      ...common,
      options: choices,
      ...(allowOther ? { allowOther: true } : {}),
    });
  }
  if (questionType === "dd") {
    return baseField(key, "select", label, { ...common, options: choices });
  }
  if (questionType === "te") {
    const multiline = ["ML", "ESTB", "ESSAY"].includes(selector);
    return baseField(key, multiline ? "textarea" : "text", label, common);
  }
  if (questionType === "tx") {
    return baseField(key, "static", label, { ...common, content: plainText(payload.QuestionText) || label });
  }
  if (questionType === "likert" || questionType === "matrix") {
    if (rows.length === 0 || choices.length === 0) {
      importerIssue(
        ctx,
        "qualtrics-matrix-incomplete",
        `Matrix/Likert question "${label}" did not include both rows and columns; converted to text with raw payload preserved.`,
        path,
      );
      return baseField(key, "text", label, common);
    }
    const multiple = selector.startsWith("M") && /MA/i.test(selector);
    return baseField(key, "matrix", label, {
      ...common,
      matrix: { rows, columns: choices, multiple },
    });
  }
  if (questionType === "ro" || questionType === "rankorder") {
    return baseField(key, "ranking", label, { ...common, options: choices });
  }
  if (questionType === "slider") {
    const min = finiteNumber(payload.MinValue ?? payload.Min ?? asRecord(payload.Validation).Min) ?? 0;
    const max = finiteNumber(payload.MaxValue ?? payload.Max ?? asRecord(payload.Validation).Max) ?? 100;
    const step = finiteNumber(payload.StepSize ?? payload.Step) ?? 1;
    return baseField(key, "range", label, {
      ...common,
      range: { min, max, step: step > 0 ? step : 1, showValue: true },
      validation: { min, max },
    });
  }
  if (questionType === "nps") {
    return baseField(key, "rating", label, {
      ...common,
      rating: { min: 0, max: 10, icon: "number" },
    });
  }
  if (questionType === "signature") return baseField(key, "signature", label, common);
  if (questionType === "fileupload" || questionType === "file") return baseField(key, "file", label, common);
  if (questionType === "geolocation" || questionType === "geo") return baseField(key, "map", label, common);
  if (questionType === "cs") {
    importerIssue(
      ctx,
      "qualtrics-constant-sum-preserved",
      `Constant-sum question "${label}" was converted to a number; total validation and raw choices are preserved in extensions.`,
      path,
    );
    return baseField(key, "number", label, common);
  }
  if (questionType === "db") {
    importerIssue(
      ctx,
      "qualtrics-drilldown-preserved",
      `Drill-down question "${label}" was converted to a select/radio using its choices; dependent lists are preserved in extensions.`,
      path,
    );
    return baseField(key, choices.length > 0 ? "select" : "text", label, {
      ...common,
      ...(choices.length > 0 ? { options: choices } : {}),
    });
  }
  if (questionType === "hl" || questionType === "captcha") {
    importerIssue(
      ctx,
      "qualtrics-special-question-preserved",
      `Qualtrics ${questionType === "hl" ? "hot-spot" : "CAPTCHA"} question "${label}" is represented as a static block with raw payload preserved.`,
      path,
    );
    return baseField(key, "static", label, { ...common, content: label });
  }
  importerIssue(
    ctx,
    "qualtrics-question-type-unmapped",
    `Qualtrics question type "${text(payload.QuestionType) || questionType || "unknown"}" on "${label}" is not mapped natively; converted to a text field with raw payload preserved.`,
    path,
  );
  return baseField(key, "text", label, common);
}

export function convertQualtrics(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("qualtrics", options);
  const root = qsfRoot(input);
  if (!root) {
    throw new Error("Qualtrics imports must be a QSF export array/object containing SurveyEntry and SurveyElements.");
  }
  const entry = root.entry;
  const elements = root.elements;
  const surveyId = text(entry.SurveyID ?? entry.SurveyId) || "qualtrics-survey";
  const title = plainText(entry.SurveyName) || "Imported Qualtrics survey";
  const description = plainText(entry.SurveyDescription);
  const language = text(entry.SurveyLanguage);

  const questionPayloads = new Map<string, { payload: Record<string, unknown>; secondary: string }>();
  for (const element of elements) {
    if (text(element.Element).toUpperCase() !== "SQ") continue;
    const qid = text(element.PrimaryAttribute);
    if (!qid || !isRecord(element.Payload)) continue;
    questionPayloads.set(qid, {
      payload: element.Payload,
      secondary: text(element.SecondaryAttribute),
    });
  }
  if (questionPayloads.size === 0) {
    importerIssue(ctx, "qualtrics-no-questions", "The QSF export did not contain any SQ question elements.");
  }

  const usedKeys = new Set<string>();
  const keyByQid = new Map<string, string>();
  const multipleByQid = new Map<string, boolean>();
  for (const [qid, { payload }] of questionPayloads) {
    const rawKey = text(payload.DataExportTag) || qid;
    const key = makeFieldKey(rawKey, usedKeys, "question");
    keyByQid.set(qid, key);
    const qtype = text(payload.QuestionType).toLowerCase();
    const selector = text(payload.Selector).toUpperCase();
    multipleByQid.set(qid, qtype === "mc" && (selector.includes("MA") || /multi/i.test(selector)));
  }

  const fieldsByQid = new Map<string, FormField>();
  for (const [qid, { payload, secondary }] of questionPayloads) {
    const key = keyByQid.get(qid)!;
    const withSecondary =
      payload.QuestionText === undefined && payload.SecondaryAttribute === undefined && secondary
        ? { ...payload, QuestionText: secondary }
        : payload;
    const field = mapQualtricsQuestion(ctx, qid, withSecondary, key, `SurveyElements.${qid}`);
    const displayLogic = payload.DisplayLogic;
    if (isRecord(displayLogic) && Object.keys(displayLogic).some((keyName) => /^\d+$/.test(keyName))) {
      const expression = translateQualtricsDisplayLogic(displayLogic, keyByQid, multipleByQid);
      if (expression) {
        field.visibleWhen = expression;
      } else {
        importerIssue(
          ctx,
          "qualtrics-display-logic-untranslated",
          `Display logic on "${field.label}" uses an unsupported Qualtrics condition and was preserved in extensions.`,
          `SurveyElements.${qid}.Payload.DisplayLogic`,
        );
      }
    }
    if (payload.Validation !== undefined && isRecord(payload.Validation)) {
      const validation = asRecord(payload.Validation);
      const settings = asRecord(validation.Settings);
      const min = finiteNumber(settings.Min ?? validation.Min);
      const max = finiteNumber(settings.Max ?? validation.Max);
      const minLength = finiteNumber(settings.MinLength ?? validation.MinLength);
      const maxLength = finiteNumber(settings.MaxLength ?? validation.MaxLength);
      field.validation = {
        ...(field.validation ?? {}),
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        ...(minLength !== undefined ? { minLength } : {}),
        ...(maxLength !== undefined ? { maxLength } : {}),
      };
      if (Object.keys(field.validation).length === 0) delete field.validation;
    }
    const choiceLogicPreserved =
      isRecord(payload.Choices) &&
      Object.values(payload.Choices).some((choice) => isRecord(choice) && choice.DisplayLogic !== undefined);
    if (choiceLogicPreserved) {
      importerIssue(
        ctx,
        "qualtrics-choice-logic-preserved",
        `Choice-level display logic on "${field.label}" was preserved in extensions; recreate it in CrownForms if needed.`,
        `SurveyElements.${qid}.Payload.Choices`,
      );
    }
    fieldsByQid.set(qid, field);
  }

  // Build sections from blocks, falling back to question order or question map order.
  const blockElement = elements.find((element) => text(element.Element).toUpperCase() === "BL");
  const blocksPayload = isRecord(blockElement?.Payload) ? blockElement!.Payload : {};
  const blocks = asArray(blocksPayload.Blocks).filter(isRecord);
  const blockFieldLists: Array<{ id: string; title: string; fields: FormField[] }> = [];
  const placed = new Set<string>();
  for (const [blockIndex, block] of blocks.entries()) {
    const blockElements = asArray(block.BlockElements).filter(isRecord);
    const fields: FormField[] = [];
    for (const element of blockElements) {
      const type = text(element.Type).toLowerCase();
      if (!type.includes("question")) continue;
      const qid = text(element.QuestionID ?? element.ID ?? element.QuestionId);
      const field = fieldsByQid.get(qid);
      if (field && !placed.has(qid)) {
        fields.push(field);
      }
      placed.add(qid);
    }
    blockFieldLists.push({
      id: safeSlug(text(block.ID) || `block-${blockIndex + 1}`, `block-${blockIndex + 1}`),
      title: plainText(block.Description) || `Page ${blockIndex + 1}`,
      fields,
    });
  }
  const remainingQids = Array.from(questionPayloads.keys()).filter((qid) => !placed.has(qid));
  if (remainingQids.length > 0) {
    const orderRaw = asArray(blocksPayload.QuestionOrder).map((item) => text(item));
    const ordered = [
      ...orderRaw.filter((qid) => remainingQids.includes(qid)),
      ...remainingQids.filter((qid) => !orderRaw.includes(qid)),
    ];
    const fields = ordered.map((qid) => fieldsByQid.get(qid)!).filter(Boolean);
    if (fields.length > 0) {
      if (blockFieldLists.length === 0) {
        blockFieldLists.push({ id: "page-1", title: "Questions", fields });
      } else {
        blockFieldLists.push({ id: "unassigned-questions", title: "Other questions", fields });
      }
    }
  }
  if (blockFieldLists.length === 0) {
    blockFieldLists.push({
      id: "page-1",
      title: "Questions",
      fields: Array.from(fieldsByQid.values()),
    });
  }
  const sections: FormSection[] = blockFieldLists
    .filter((block) => block.fields.length > 0)
    .map((block) => makeSection(block.id, block.title, block.fields));

  const flowElement = elements.find((element) => text(element.Element).toUpperCase() === "FL");
  const flowPayload = isRecord(flowElement?.Payload) ? flowElement!.Payload : undefined;
  const flowItems = asArray(flowPayload?.Flow).filter(isRecord);
  const hasComplexFlow = flowItems.some((item) => !["block", "standard"].includes(text(item.Type).toLowerCase()));
  if (hasComplexFlow) {
    importerIssue(
      ctx,
      "qualtrics-flow-preserved",
      "Qualtrics branch/embedded-data flow logic was preserved in extensions; the imported flow follows survey block order.",
      "SurveyElements.FL",
    );
  }
  for (const element of elements) {
    const kind = text(element.Element).toUpperCase();
    if (["FL", "BL", "SQ"].includes(kind)) continue;
    importerIssue(
      ctx,
      "qualtrics-element-preserved",
      `Qualtrics survey element "${kind || "unknown"}" was preserved in extensions.`,
      `SurveyElements.${kind || "unknown"}`,
    );
  }

  const form = makeBaseForm({
    id: safeSlug(surveyId, "qualtrics-survey"),
    name: text(entry.SurveyName) || safeSlug(surveyId, "qualtrics-survey"),
    title,
    ...(description ? { description } : {}),
    sections,
  });
  const result = finalizeImportedForm(ctx, form, {
    sourceId: surveyId,
    sourceName: title,
    extensionKey: "qualtrics",
  });
  const existingExtensions = isRecord(result.form.metadata?.extensions)
    ? result.form.metadata!.extensions!
    : {};
  const existingQualtrics = isRecord(existingExtensions.qualtrics) ? existingExtensions.qualtrics : {};
  result.form.metadata = {
    ...(result.form.metadata ?? {}),
    extensions: {
      ...existingExtensions,
      qualtrics: {
        ...existingQualtrics,
        surveyId,
        ...(language ? { language } : {}),
        ...(flowPayload ? { flow: flowPayload } : {}),
        ...(blocksPayload.QuestionOrder ? { questionOrder: blocksPayload.QuestionOrder } : {}),
        elements: elements
          .filter((element) => !["SQ"].includes(text(element.Element).toUpperCase()))
          .map((element) => ({ element: element.Element, primaryAttribute: element.PrimaryAttribute, payload: element.Payload })),
      },
    },
  };
  const npsFields: Array<{ fieldKey: string; label?: string }> = [];
  const collectNps = (fields: FormField[]): void => {
    for (const field of fields) {
      const ext = field.extensions?.qualtrics;
      if (isRecord(ext) && text(ext.questionType).toUpperCase() === "NPS") {
        npsFields.push({ fieldKey: field.key, label: field.label });
      }
      if (field.children?.length) collectNps(field.children);
    }
  };
  for (const section of result.form.sections) collectNps(section.fields);
  result.form = withSurveyNpsFields(result.form, npsFields);
  return result;
}
