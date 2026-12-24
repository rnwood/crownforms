import { useState } from "react";
import { Button, Checkbox, Field, Input, Text, Textarea, makeStyles, tokens } from "@fluentui/react-components";
import type {
  FormChoice,
  FormField,
  SurveyCapabilityConfig,
  SurveyQuestionBankItem,
  SurveyQuotaOperator,
  SurveyQuotaRule,
} from "@crownforms/core";
import { Panel } from "../components";

export interface SurveyEditorFieldOption {
  key: string;
  label: string;
  type: string;
}

export interface AdminSurveyEditorProps {
  config: SurveyCapabilityConfig;
  fields: SurveyEditorFieldOption[];
  onChange: (next: SurveyCapabilityConfig) => void;
  onAddQuestionToForm?: (item: SurveyQuestionBankItem) => void;
}

const QUESTION_TYPES: Array<{ value: FormField["type"]; label: string }> = [
  { value: "text", label: "Short text" },
  { value: "textarea", label: "Long text" },
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone" },
  { value: "url", label: "URL" },
  { value: "number", label: "Number" },
  { value: "range", label: "Slider / range" },
  { value: "radio", label: "Radio group" },
  { value: "checkboxes", label: "Checkbox group" },
  { value: "checkbox", label: "Single checkbox" },
  { value: "select", label: "Dropdown" },
  { value: "ranking", label: "Ranking" },
  { value: "rating", label: "Rating" },
  { value: "matrix", label: "Matrix / grid" },
  { value: "date", label: "Date" },
  { value: "time", label: "Time" },
  { value: "datetime", label: "Date and time" },
  { value: "password", label: "Password" },
  { value: "map", label: "Map" },
  { value: "richText", label: "Rich text" },
  { value: "html", label: "HTML content" },
  { value: "static", label: "Static content" },
];

const CHOICE_TYPES = new Set<FormField["type"]>(["radio", "checkboxes", "select", "ranking"]);
const NUMERIC_FIELD_TYPES = new Set<FormField["type"]>(["number", "range", "rating", "calculated"]);

type QuotaValueKind = "none" | "text" | "list" | "number" | "range" | "auto";

interface QuotaOperatorMeta {
  label: string;
  help: string;
  placeholder: string;
  valueKind: Exclude<QuotaValueKind, "auto">;
}

const QUOTA_OPERATOR_META: Record<SurveyQuotaOperator, QuotaOperatorMeta> = {
  equals: {
    label: "Equals",
    help: "Matches when the answer equals this value.",
    placeholder: "bins",
    valueKind: "text",
  },
  notEquals: {
    label: "Does not equal",
    help: "Matches when the field is answered and none of its answers equals this value.",
    placeholder: "bins",
    valueKind: "text",
  },
  in: {
    label: "In (comma-separated values)",
    help: "Matches when any answer is one of these comma-separated values.",
    placeholder: "bins, roads",
    valueKind: "list",
  },
  notIn: {
    label: "Not in (comma-separated values)",
    help: "Matches when the field is answered and none of its answers is in this list.",
    placeholder: "bins, roads",
    valueKind: "list",
  },
  contains: {
    label: "Contains text",
    help: "Matches when any answer contains this text (case-insensitive substring).",
    placeholder: "pothole",
    valueKind: "text",
  },
  notContains: {
    label: "Does not contain text",
    help: "Matches when the field is answered and no answer contains this text (case-insensitive).",
    placeholder: "pothole",
    valueKind: "text",
  },
  exists: {
    label: "Is answered",
    help: "Matches when the field has any answer.",
    placeholder: "",
    valueKind: "none",
  },
  notExists: {
    label: "Is not answered",
    help: "Matches when the field is blank or unanswered.",
    placeholder: "",
    valueKind: "none",
  },
  all: {
    label: "All responses",
    help: "Matches every response; no field or value is required.",
    placeholder: "",
    valueKind: "none",
  },
  greaterThan: {
    label: "Greater than (>)",
    help: "Matches when the numeric answer is greater than this value.",
    placeholder: "18",
    valueKind: "number",
  },
  greaterOrEqual: {
    label: "Greater than or equal (>=)",
    help: "Matches when the numeric answer is greater than or equal to this value.",
    placeholder: "18",
    valueKind: "number",
  },
  lessThan: {
    label: "Less than (<)",
    help: "Matches when the numeric answer is less than this value.",
    placeholder: "65",
    valueKind: "number",
  },
  lessOrEqual: {
    label: "Less than or equal (<=)",
    help: "Matches when the numeric answer is less than or equal to this value.",
    placeholder: "65",
    valueKind: "number",
  },
  between: {
    label: "Between (min, max inclusive)",
    help: "Matches when the numeric answer is between the minimum and maximum inclusive. Enter min, max.",
    placeholder: "18, 65",
    valueKind: "range",
  },
};

const QUOTA_OPERATOR_GROUPS: Array<{
  label: string;
  options: Array<{ value: SurveyQuotaOperator; label: string }>;
}> = [
  {
    label: "Value matching",
    options: ["equals", "notEquals", "in", "notIn", "contains", "notContains"].map((value) => ({
      value: value as SurveyQuotaOperator,
      label: QUOTA_OPERATOR_META[value as SurveyQuotaOperator].label,
    })),
  },
  {
    label: "Presence",
    options: ["exists", "notExists", "all"].map((value) => ({
      value: value as SurveyQuotaOperator,
      label: QUOTA_OPERATOR_META[value as SurveyQuotaOperator].label,
    })),
  },
  {
    label: "Numeric comparison",
    options: ["greaterThan", "greaterOrEqual", "lessThan", "lessOrEqual", "between"].map((value) => ({
      value: value as SurveyQuotaOperator,
      label: QUOTA_OPERATOR_META[value as SurveyQuotaOperator].label,
    })),
  },
];

function quotaValueKind(operator: "" | SurveyQuotaOperator | undefined): QuotaValueKind {
  if (!operator) return "auto";
  return QUOTA_OPERATOR_META[operator]?.valueKind ?? "text";
}

function effectiveQuotaOperator(operator: "" | SurveyQuotaOperator | undefined, value: string): SurveyQuotaOperator {
  if (operator) return operator;
  const trimmed = value.trim();
  if (trimmed === "") return "all";
  return trimmed.includes(",") ? "in" : "equals";
}

function quotaValueLabel(operator: "" | SurveyQuotaOperator | undefined): string {
  const kind = quotaValueKind(operator);
  if (kind === "list") return "Values (comma-separated)";
  if (kind === "range") return "Range (min, max)";
  if (kind === "number") return "Numeric value";
  if (kind === "none") return "Value(s)";
  return "Value(s)";
}

function quotaValueHint(operator: "" | SurveyQuotaOperator | undefined): string {
  if (!operator) return "Auto infers All, In or Equals from the value(s): blank = all, comma-separated = In, otherwise Equals.";
  return QUOTA_OPERATOR_META[operator]?.help ?? "";
}

interface QuestionDraft {
  id: string;
  label: string;
  type: FormField["type"];
  key: string;
  hint: string;
  placeholder: string;
  required: boolean;
  content: string;
  optionsText: string;
  rangeMin: string;
  rangeMax: string;
  rangeStep: string;
  validationJson: string;
}

interface QuotaDraft {
  id: string;
  label: string;
  fieldKey: string;
  operator: "" | SurveyQuotaOperator;
  value: string;
  limit: string;
  weight: string;
  weightField: string;
  enabled: boolean;
  message: string;
}

function formatOptions(options: FormChoice[] | undefined): string {
  return (options ?? []).map((choice) => `${choice.label}|${choice.value}`).join("\n");
}

function parseOptions(raw: string): FormChoice[] {
  const choices: FormChoice[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [rawLabel, ...rest] = trimmed.split("|");
    const label = (rawLabel ?? "").trim();
    const explicitValue = rest.join("|").trim();
    const value =
      explicitValue ||
      label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
    if (!label) continue;
    choices.push({ label, value: value || label });
  }
  return choices;
}

function questionToDraft(item: SurveyQuestionBankItem): QuestionDraft {
  return {
    id: item.id,
    label: item.label,
    type: item.type,
    key: item.key ?? "",
    hint: item.hint ?? "",
    placeholder: item.placeholder ?? "",
    required: item.required === true,
    content: item.content ?? "",
    optionsText: formatOptions(item.options),
    rangeMin: item.range?.min !== undefined ? String(item.range.min) : "",
    rangeMax: item.range?.max !== undefined ? String(item.range.max) : "",
    rangeStep: item.range?.step !== undefined ? String(item.range.step) : "",
    validationJson: item.validation ? JSON.stringify(item.validation, null, 2) : "",
  };
}

function draftToQuestion(draft: QuestionDraft): SurveyQuestionBankItem {
  const id = draft.id.trim();
  const label = draft.label.trim();
  if (!id) throw new Error("Enter a question ID.");
  if (!label) throw new Error("Enter a question label.");
  const item: SurveyQuestionBankItem = { id, label, type: draft.type };
  const key = draft.key.trim();
  if (key) item.key = key;
  if (draft.hint.trim()) item.hint = draft.hint.trim();
  if (draft.placeholder.trim()) item.placeholder = draft.placeholder.trim();
  if (draft.required) item.required = true;
  if (draft.content.trim()) item.content = draft.content.trim();
  if (CHOICE_TYPES.has(draft.type)) {
    const options = parseOptions(draft.optionsText);
    if (options.length > 0) item.options = options;
  }
  if (draft.type === "range") {
    const range: NonNullable<SurveyQuestionBankItem["range"]> = {};
    if (draft.rangeMin.trim() !== "" && Number.isFinite(Number(draft.rangeMin))) range.min = Number(draft.rangeMin);
    if (draft.rangeMax.trim() !== "" && Number.isFinite(Number(draft.rangeMax))) range.max = Number(draft.rangeMax);
    if (draft.rangeStep.trim() !== "" && Number.isFinite(Number(draft.rangeStep))) range.step = Number(draft.rangeStep);
    if (Object.keys(range).length > 0) item.range = range;
  }
  if (draft.type === "rating") {
    const max = draft.rangeMax.trim() !== "" && Number.isFinite(Number(draft.rangeMax)) ? Number(draft.rangeMax) : 5;
    item.rating = { min: 1, max: Math.max(1, max), icon: "star" };
  }
  if (draft.validationJson.trim() !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(draft.validationJson);
    } catch {
      throw new Error("Validation JSON is not valid JSON.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Validation JSON must be an object.");
    }
    item.validation = parsed as SurveyQuestionBankItem["validation"];
  }
  return item;
}

function quotaToDraft(rule: SurveyQuotaRule): QuotaDraft {
  return {
    id: rule.id,
    label: rule.label ?? "",
    fieldKey: rule.fieldKey ?? "",
    operator: rule.operator ?? "",
    value: Array.isArray(rule.value) ? rule.value.join(", ") : rule.value !== undefined ? String(rule.value) : "",
    limit: String(rule.limit ?? ""),
    weight: rule.weight !== undefined ? String(rule.weight) : "1",
    weightField: rule.weightField ?? "",
    enabled: rule.enabled !== false,
    message: rule.message ?? "",
  };
}

function draftToQuota(draft: QuotaDraft): SurveyQuotaRule {
  const id = draft.id.trim();
  if (!id) throw new Error("Enter a quota ID.");
  const limit = Number(draft.limit);
  if (!Number.isFinite(limit) || limit <= 0) throw new Error("Quota limit must be a positive number.");
  const weight = draft.weight.trim() === "" ? 1 : Number(draft.weight);
  if (!Number.isFinite(weight) || weight <= 0) throw new Error("Quota weight must be a positive number.");
  const operator = draft.operator === "" ? undefined : draft.operator;
  const effectiveOperator = effectiveQuotaOperator(operator, draft.value);
  if (effectiveOperator !== "all" && !draft.fieldKey.trim()) {
    throw new Error("Select the field this quota applies to.");
  }
  if (effectiveOperator === "between") {
    const parts = draft.value.split(",").map((part) => part.trim());
    if (parts.length !== 2 || parts.some((part) => part === "")) {
      throw new Error("Enter a between range as minimum, maximum (for example 18, 65).");
    }
    const min = Number(parts[0]);
    const max = Number(parts[1]);
    if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
      throw new Error("Between range values must be numbers with minimum <= maximum.");
    }
  }
  if (
    ["greaterThan", "greaterOrEqual", "lessThan", "lessOrEqual"].includes(effectiveOperator) &&
    (draft.value.trim() === "" || !Number.isFinite(Number(draft.value.trim())))
  ) {
    throw new Error("Enter a numeric value for this quota operator.");
  }
  if (
    ["equals", "notEquals", "contains", "notContains"].includes(effectiveOperator) &&
    draft.value.trim() === ""
  ) {
    throw new Error("Enter a value for this quota operator.");
  }
  if (["in", "notIn"].includes(effectiveOperator)) {
    const values = draft.value.split(",").map((item) => item.trim()).filter(Boolean);
    if (values.length === 0) throw new Error("Enter at least one comma-separated value for this quota operator.");
  }
  const rule: SurveyQuotaRule = {
    id,
    ...(draft.label.trim() ? { label: draft.label.trim() } : {}),
    ...(effectiveOperator !== "all" && draft.fieldKey.trim() ? { fieldKey: draft.fieldKey.trim() } : {}),
    operator: effectiveOperator,
    limit,
    enabled: draft.enabled,
  };
  const valueKind = quotaValueKind(effectiveOperator);
  if (valueKind !== "none") {
    if (valueKind === "list") {
      rule.value = draft.value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    } else if (valueKind === "range") {
      rule.value = draft.value.split(",").map((item) => item.trim());
    } else {
      rule.value = draft.value.trim();
    }
  }
  if (draft.weightField.trim()) rule.weightField = draft.weightField.trim();
  if (weight !== 1) rule.weight = weight;
  if (draft.message.trim()) rule.message = draft.message.trim();
  return rule;
}

function quotaSummary(rule: SurveyQuotaRule): string {
  const operator = rule.operator ?? (rule.value === undefined ? "all" : Array.isArray(rule.value) ? "in" : "equals");
  const field = rule.fieldKey ?? "?";
  const valueText = Array.isArray(rule.value) ? rule.value.join(", ") : String(rule.value ?? "");
  let scope: string;
  switch (operator) {
    case "all":
      scope = "all responses";
      break;
    case "exists":
      scope = `${field} is answered`;
      break;
    case "notExists":
      scope = `${field} is not answered`;
      break;
    case "equals":
      scope = `${field} equals ${valueText}`;
      break;
    case "notEquals":
      scope = `${field} does not equal ${valueText}`;
      break;
    case "in":
      scope = `${field} is one of ${valueText}`;
      break;
    case "notIn":
      scope = `${field} is none of ${valueText}`;
      break;
    case "contains":
      scope = `${field} contains "${valueText}"`;
      break;
    case "notContains":
      scope = `${field} does not contain "${valueText}"`;
      break;
    case "greaterThan":
      scope = `${field} > ${valueText}`;
      break;
    case "greaterOrEqual":
      scope = `${field} >= ${valueText}`;
      break;
    case "lessThan":
      scope = `${field} < ${valueText}`;
      break;
    case "lessOrEqual":
      scope = `${field} <= ${valueText}`;
      break;
    case "between":
      scope = `${field} between ${valueText.replace(/\s*,\s*/g, " and ")} (inclusive)`;
      break;
    default:
      scope = `${field} ${String(operator)} ${valueText}`;
  }
  const weighting = rule.weightField
    ? `weighted by sum of ${rule.weightField}${rule.weight !== undefined && rule.weight !== 1 ? ` (fallback ${rule.weight})` : ""}`
    : rule.weight !== undefined && rule.weight !== 1
      ? `${rule.weight} units per response`
      : "counts responses";
  return `${scope} - limit ${rule.limit} - ${weighting}${rule.enabled === false ? " - disabled" : ""}`;
}

const useStyles = makeStyles({
  stack: { display: "grid", gap: "12px" },
  list: { display: "grid", gap: "8px" },
  item: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: "10px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    padding: "10px 12px",
    background: tokens.colorNeutralBackground1,
  },
  itemMeta: { display: "grid", gap: "2px", flex: "1 1 320px" },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  actions: { display: "flex", flexWrap: "wrap", gap: "6px" },
  editor: {
    display: "grid",
    gap: "10px",
    padding: "12px",
    border: `1px dashed ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusMedium,
    background: tokens.colorNeutralBackground2,
  },
  row: { display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "flex-end" },
  field: { minWidth: "180px", flex: "1 1 180px" },
  error: { color: tokens.colorPaletteRedForeground1, fontSize: tokens.fontSizeBase200 },
  help: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, margin: 0 },
});

export function AdminSurveyEditor({ config, fields, onChange, onAddQuestionToForm }: AdminSurveyEditorProps) {
  const styles = useStyles();
  const questionBank = config.questionBank ?? [];
  const quotas = config.quotas ?? [];
  const [editingQuestion, setEditingQuestion] = useState<number | "new" | null>(null);
  const [questionDraft, setQuestionDraft] = useState<QuestionDraft | null>(null);
  const [questionError, setQuestionError] = useState<string | null>(null);
  const [editingQuota, setEditingQuota] = useState<number | "new" | null>(null);
  const [quotaDraft, setQuotaDraft] = useState<QuotaDraft | null>(null);
  const [quotaError, setQuotaError] = useState<string | null>(null);

  const beginNewQuestion = (): void => {
    setEditingQuestion("new");
    setQuestionError(null);
    setQuestionDraft({
      id: "",
      label: "",
      type: "text",
      key: "",
      hint: "",
      placeholder: "",
      required: false,
      content: "",
      optionsText: "",
      rangeMin: "",
      rangeMax: "",
      rangeStep: "",
      validationJson: "",
    });
  };
  const beginEditQuestion = (index: number): void => {
    const item = questionBank[index];
    if (!item) return;
    setEditingQuestion(index);
    setQuestionError(null);
    setQuestionDraft(questionToDraft(item));
  };
  const updateQuestionDraft = (patch: Partial<QuestionDraft>): void => {
    setQuestionDraft((current) => (current ? { ...current, ...patch } : current));
  };
  const saveQuestion = (): void => {
    if (!questionDraft) return;
    try {
      const item = draftToQuestion(questionDraft);
      if (questionBank.some((existing, index) => existing.id === item.id && index !== editingQuestion)) {
        throw new Error(`A question-bank item with ID "${item.id}" already exists.`);
      }
      const nextBank = [...questionBank];
      if (editingQuestion === "new") nextBank.push(item);
      else if (typeof editingQuestion === "number") nextBank[editingQuestion] = item;
      else return;
      onChange({ ...config, questionBank: nextBank });
      setEditingQuestion(null);
      setQuestionDraft(null);
      setQuestionError(null);
    } catch (reason: unknown) {
      setQuestionError(reason instanceof Error ? reason.message : String(reason));
    }
  };
  const deleteQuestion = (index: number): void => {
    const nextBank = questionBank.filter((_item, itemIndex) => itemIndex !== index);
    onChange({ ...config, questionBank: nextBank });
    if (editingQuestion === index) {
      setEditingQuestion(null);
      setQuestionDraft(null);
      setQuestionError(null);
    }
  };

  const beginNewQuota = (): void => {
    setEditingQuota("new");
    setQuotaError(null);
    setQuotaDraft({
      id: "",
      label: "",
      fieldKey: "",
      operator: "",
      value: "",
      limit: "100",
      weight: "1",
      weightField: "",
      enabled: true,
      message: "",
    });
  };
  const beginEditQuota = (index: number): void => {
    const rule = quotas[index];
    if (!rule) return;
    setEditingQuota(index);
    setQuotaError(null);
    setQuotaDraft(quotaToDraft(rule));
  };
  const updateQuotaDraft = (patch: Partial<QuotaDraft>): void => {
    setQuotaDraft((current) => (current ? { ...current, ...patch } : current));
  };
  const saveQuota = (): void => {
    if (!quotaDraft) return;
    try {
      const rule = draftToQuota(quotaDraft);
      if (quotas.some((existing, index) => existing.id === rule.id && index !== editingQuota)) {
        throw new Error(`A quota with ID "${rule.id}" already exists.`);
      }
      const nextQuotas = [...quotas];
      if (editingQuota === "new") nextQuotas.push(rule);
      else if (typeof editingQuota === "number") nextQuotas[editingQuota] = rule;
      else return;
      onChange({ ...config, quotas: nextQuotas });
      setEditingQuota(null);
      setQuotaDraft(null);
      setQuotaError(null);
    } catch (reason: unknown) {
      setQuotaError(reason instanceof Error ? reason.message : String(reason));
    }
  };
  const deleteQuota = (index: number): void => {
    const nextQuotas = quotas.filter((_rule, ruleIndex) => ruleIndex !== index);
    onChange({ ...config, quotas: nextQuotas });
    if (editingQuota === index) {
      setEditingQuota(null);
      setQuotaDraft(null);
      setQuotaError(null);
    }
  };
  const isChoiceDraft = questionDraft ? CHOICE_TYPES.has(questionDraft.type) : false;
  const quotaKind = quotaValueKind(quotaDraft?.operator);
  const quotaMeta = quotaDraft?.operator ? QUOTA_OPERATOR_META[quotaDraft.operator] : undefined;
  const quotaValueDisabled = quotaKind === "none";
  const numericFields = fields.filter((field) => NUMERIC_FIELD_TYPES.has(field.type as FormField["type"]));
  const weightFieldOptions =
    quotaDraft?.weightField && !numericFields.some((field) => field.key === quotaDraft.weightField)
      ? [...numericFields, ...fields.filter((field) => field.key === quotaDraft.weightField)]
      : numericFields;
  const otherSurveyKeys = Object.keys(config).filter((key) => key !== "questionBank" && key !== "quotas" && Array.isArray((config as Record<string, unknown>)[key]) && ((config as Record<string, unknown>)[key] as unknown[]).length > 0);

  return (
    <div data-testid="admin-survey-editor">
      <Panel
        title="Survey question bank"
        description="Reusable survey questions that can be added to this form. Adding a question creates a normal form field in the first section using the item's label, options, range and validation settings."
      >
        <div className={styles.stack}>
          <div className={styles.actions}>
            <Button appearance="primary" size="small" onClick={beginNewQuestion} disabled={editingQuestion !== null}>
              Add question bank item
            </Button>
          </div>
          {questionBank.length === 0 && editingQuestion !== "new" ? (
            <Text className={styles.muted}>No question-bank items yet. Add reusable questions such as an NPS scale, satisfaction rating or standard demographic question.</Text>
          ) : null}
          {questionBank.length > 0 ? (
            <ul className={styles.list} aria-label="Survey question bank items">
              {questionBank.map((item, index) => (
                <li key={`${item.id}-${index}`} className={styles.item}>
                  <div className={styles.itemMeta}>
                    <Text weight="semibold">
                      {item.label} <span className={styles.muted}>({item.type})</span>
                    </Text>
                    <Text className={styles.muted}>
                      ID: {item.id}
                      {item.key ? ` · key: ${item.key}` : ""}
                      {item.required ? " · required" : ""}
                      {item.options?.length ? ` · ${item.options.length} choices` : ""}
                      {item.range ? ` · range ${item.range.min ?? "?"}–${item.range.max ?? "?"}` : ""}
                      {item.rating ? ` · rating 1–${item.rating.max ?? 5}` : ""}
                    </Text>
                  </div>
                  <div className={styles.actions}>
                    {onAddQuestionToForm ? (
                      <Button size="small" appearance="secondary" onClick={() => onAddQuestionToForm(item)}>
                        Add to form
                      </Button>
                    ) : null}
                    <Button size="small" appearance="secondary" onClick={() => beginEditQuestion(index)} disabled={editingQuestion !== null}>
                      Edit
                    </Button>
                    <Button size="small" appearance="subtle" onClick={() => deleteQuestion(index)} disabled={editingQuestion !== null}>
                      Delete
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          {questionDraft && editingQuestion !== null ? (
            <div className={styles.editor} aria-label={editingQuestion === "new" ? "New question bank item" : "Edit question bank item"}>
              <Text weight="semibold">{editingQuestion === "new" ? "New question bank item" : `Edit ${questionDraft.label || questionDraft.id}`}</Text>
              <div className={styles.row}>
                <Field label="Question ID" required className={styles.field}>
                  <Input aria-label="Question ID" value={questionDraft.id} onChange={(_event, data) => updateQuestionDraft({ id: data.value })} placeholder="e.g. satisfaction" />
                </Field>
                <Field label="Label" required className={styles.field}>
                  <Input aria-label="Question label" value={questionDraft.label} onChange={(_event, data) => updateQuestionDraft({ label: data.value })} placeholder="How satisfied are you?" />
                </Field>
                <Field label="Type" className={styles.field}>
                  <select
                    aria-label="Question type"
                    className="cf-admin-select"
                    value={questionDraft.type}
                    onChange={(event) => updateQuestionDraft({ type: event.currentTarget.value as FormField["type"] })}
                  >
                    {QUESTION_TYPES.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className={styles.row}>
                <Field label="Default field key (optional)" className={styles.field}>
                  <Input aria-label="Question key" value={questionDraft.key} onChange={(_event, data) => updateQuestionDraft({ key: data.value })} placeholder="defaults to question ID" />
                </Field>
                <Field label="Hint (optional)" className={styles.field}>
                  <Input aria-label="Question hint" value={questionDraft.hint} onChange={(_event, data) => updateQuestionDraft({ hint: data.value })} />
                </Field>
                <Field label="Placeholder (optional)" className={styles.field}>
                  <Input aria-label="Question placeholder" value={questionDraft.placeholder} onChange={(_event, data) => updateQuestionDraft({ placeholder: data.value })} />
                </Field>
              </div>
              <Checkbox
                label="Required"
                checked={questionDraft.required}
                onChange={(_event, data) => updateQuestionDraft({ required: Boolean(data.checked) })}
              />
              {isChoiceDraft ? (
                <Field label="Choices (one per line: label|value)" hint="Leave |value off to generate a value from the label.">
                  <Textarea
                    aria-label="Question choices"
                    value={questionDraft.optionsText}
                    rows={4}
                    resize="vertical"
                    onChange={(event) => updateQuestionDraft({ optionsText: event.currentTarget.value })}
                    placeholder={"Poor|poor\nNeutral|neutral\nGreat|great"}
                  />
                </Field>
              ) : null}
              {questionDraft.type === "range" || questionDraft.type === "rating" ? (
                <div className={styles.row}>
                  {questionDraft.type === "range" ? (
                    <Field label="Minimum" className={styles.field}>
                      <Input aria-label="Range minimum" type="number" value={questionDraft.rangeMin} onChange={(_event, data) => updateQuestionDraft({ rangeMin: data.value })} placeholder="0" />
                    </Field>
                  ) : null}
                  <Field label={questionDraft.type === "rating" ? "Maximum rating" : "Maximum"} className={styles.field}>
                    <Input aria-label={questionDraft.type === "rating" ? "Rating maximum" : "Range maximum"} type="number" value={questionDraft.rangeMax} onChange={(_event, data) => updateQuestionDraft({ rangeMax: data.value })} placeholder={questionDraft.type === "rating" ? "5" : "10"} />
                  </Field>
                  {questionDraft.type === "range" ? (
                    <Field label="Step" className={styles.field}>
                      <Input aria-label="Range step" type="number" value={questionDraft.rangeStep} onChange={(_event, data) => updateQuestionDraft({ rangeStep: data.value })} placeholder="1" />
                    </Field>
                  ) : null}
                </div>
              ) : null}
              {questionDraft.type === "html" || questionDraft.type === "static" ? (
                <Field label="Content">
                  <Textarea aria-label="Question content" value={questionDraft.content} rows={3} resize="vertical" onChange={(event) => updateQuestionDraft({ content: event.currentTarget.value })} />
                </Field>
              ) : null}
              <Field label="Validation JSON (optional)" hint='For example {"minLength":2,"maxLength":200}. Leave blank for none.'>
                <Textarea
                  aria-label="Question validation JSON"
                  value={questionDraft.validationJson}
                  rows={3}
                  resize="vertical"
                  onChange={(event) => updateQuestionDraft({ validationJson: event.currentTarget.value })}
                  placeholder='{"min":0,"max":10}'
                />
              </Field>
              {questionError ? <Text role="alert" className={styles.error}>{questionError}</Text> : null}
              <div className={styles.actions}>
                <Button appearance="primary" size="small" onClick={saveQuestion}>
                  Save question
                </Button>
                <Button
                  size="small"
                  appearance="secondary"
                  onClick={() => {
                    setEditingQuestion(null);
                    setQuestionDraft(null);
                    setQuestionError(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </Panel>

      <Panel
        title="Survey quotas (including weighted quotas)"
        description="Quotas cap matching responses by value, exclusion, presence, text contains, numeric comparison or all responses. Weight multiplies each matching response (default 1 counts responses). Optionally pick a numeric weight field to sum an answer per response - for example household size or seats - against the limit."
      >
        <div className={styles.stack}>
          <div className={styles.actions}>
            <Button appearance="primary" size="small" onClick={beginNewQuota} disabled={editingQuota !== null}>
              Add quota
            </Button>
          </div>
          {quotas.length === 0 && editingQuota !== "new" ? (
            <Text className={styles.muted}>No quotas configured. Add a quota to cap responses by answer, whole survey or weighted units.</Text>
          ) : null}
          {quotas.length > 0 ? (
            <ul className={styles.list} aria-label="Survey quotas">
              {quotas.map((rule, index) => (
                <li key={`${rule.id}-${index}`} className={styles.item}>
                  <div className={styles.itemMeta}>
                    <Text weight="semibold">
                      {rule.label ?? rule.id} <span className={styles.muted}>({rule.id})</span>
                    </Text>
                    <Text className={styles.muted}>{quotaSummary(rule)}</Text>
                    {rule.message ? <Text className={styles.muted}>Full message: {rule.message}</Text> : null}
                  </div>
                  <div className={styles.actions}>
                    <Button size="small" appearance="secondary" onClick={() => beginEditQuota(index)} disabled={editingQuota !== null}>
                      Edit
                    </Button>
                    <Button size="small" appearance="subtle" onClick={() => deleteQuota(index)} disabled={editingQuota !== null}>
                      Delete
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          {quotaDraft && editingQuota !== null ? (
            <div className={styles.editor} aria-label={editingQuota === "new" ? "New quota" : "Edit quota"}>
              <Text weight="semibold">{editingQuota === "new" ? "New quota" : `Edit ${quotaDraft.label || quotaDraft.id}`}</Text>
              <div className={styles.row}>
                <Field label="Quota ID" required className={styles.field}>
                  <Input aria-label="Quota ID" value={quotaDraft.id} onChange={(_event, data) => updateQuotaDraft({ id: data.value })} placeholder="e.g. bins-capacity" />
                </Field>
                <Field label="Label (optional)" className={styles.field}>
                  <Input aria-label="Quota label" value={quotaDraft.label} onChange={(_event, data) => updateQuotaDraft({ label: data.value })} placeholder="Bins capacity" />
                </Field>
                <Field label="Limit (weighted units)" required className={styles.field}>
                  <Input aria-label="Quota limit" type="number" min={0} value={quotaDraft.limit} onChange={(_event, data) => updateQuotaDraft({ limit: data.value })} />
                </Field>
              </div>
              <div className={styles.row}>
                <Field label="Field (optional for 'all')" className={styles.field}>
                  <select
                    aria-label="Quota field"
                    className="cf-admin-select"
                    value={quotaDraft.fieldKey}
                    disabled={quotaDraft.operator === "all"}
                    onChange={(event) => updateQuotaDraft({ fieldKey: event.currentTarget.value })}
                  >
                    <option value="">- None (all responses) -</option>
                    {fields.map((field) => (
                      <option key={field.key} value={field.key}>
                        {field.label} ({field.key}, {field.type})
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Operator" className={styles.field}>
                  <select
                    aria-label="Quota operator"
                    className="cf-admin-select"
                    value={quotaDraft.operator}
                    onChange={(event) => {
                      const operator = event.currentTarget.value as QuotaDraft["operator"];
                      const kind = quotaValueKind(operator);
                      updateQuotaDraft({
                        operator,
                        ...(kind === "none" ? { value: "" } : {}),
                        ...(operator === "all" ? { fieldKey: "" } : {}),
                      });
                    }}
                  >
                    <option value="">Auto (based on value)</option>
                    {QUOTA_OPERATOR_GROUPS.map((group) => (
                      <optgroup key={group.label} label={group.label}>
                        {group.options.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </Field>
                <Field label={quotaValueLabel(quotaDraft.operator)} hint={quotaValueHint(quotaDraft.operator)} className={styles.field}>
                  <Input
                    aria-label="Quota value"
                    value={quotaDraft.value}
                    onChange={(_event, data) => updateQuotaDraft({ value: data.value })}
                    placeholder={quotaMeta?.placeholder ?? "bins (or bins, roads for In)"}
                    inputMode={quotaKind === "number" ? "decimal" : undefined}
                    disabled={quotaValueDisabled}
                  />
                </Field>
              </div>
              <div className={styles.row}>
                <Field label="Weight per response" className={styles.field} hint="Default 1 counts each matching response as one unit.">
                  <Input aria-label="Quota weight" type="number" min={0} step="any" value={quotaDraft.weight} onChange={(_event, data) => updateQuotaDraft({ weight: data.value })} />
                </Field>
                <Field label="Weight field (optional)" className={styles.field} hint="Sum this numeric answer for each matching response instead of counting responses. Only numeric fields are listed.">
                  <select
                    aria-label="Quota weight field"
                    className="cf-admin-select"
                    value={quotaDraft.weightField}
                    onChange={(event) => updateQuotaDraft({ weightField: event.currentTarget.value })}
                  >
                    <option value="">- Count responses (use weight above) -</option>
                    {weightFieldOptions.map((field) => (
                      <option key={field.key} value={field.key}>
                        {field.label} ({field.key}, {field.type})
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <Checkbox
                label="Enabled"
                checked={quotaDraft.enabled}
                onChange={(_event, data) => updateQuotaDraft({ enabled: Boolean(data.checked) })}
              />
              <Field label="Message when full (optional)">
                <Input aria-label="Quota message" value={quotaDraft.message} onChange={(_event, data) => updateQuotaDraft({ message: data.value })} placeholder="This quota is full." />
              </Field>
              {quotaError ? <Text role="alert" className={styles.error}>{quotaError}</Text> : null}
              <div className={styles.actions}>
                <Button appearance="primary" size="small" onClick={saveQuota}>
                  Save quota
                </Button>
                <Button
                  size="small"
                  appearance="secondary"
                  onClick={() => {
                    setEditingQuota(null);
                    setQuotaDraft(null);
                    setQuotaError(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : null}
          {otherSurveyKeys.length > 0 ? (
            <Text className={styles.help}>
              Other survey settings are preserved unchanged: {otherSurveyKeys.join(", ")}.
            </Text>
          ) : null}
        </div>
      </Panel>
    </div>
  );
}
