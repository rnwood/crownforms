export const FIELD_TYPE_OPTIONS = [
  "text",
  "textarea",
  "richText",
  "html",
  "staticText",
  "radio",
  "checkbox",
  "select",
  "date",
  "datetime",
  "time",
  "number",
  "range",
  "password",
  "hidden",
  "upload",
  "subform",
  "autoLookup",
  "button",
  "line",
  "spacer",
  "mapSingle",
  "mapMultiple",
];

export const TEXT_LIKE_TYPES = new Set([
  "text",
  "textarea",
  "richText",
  "number",
  "date",
  "datetime",
  "time",
  "password",
  "hidden",
  "range",
]);
export const CHOICE_TYPES = new Set(["radio", "checkbox", "select"]);
export const CONTENT_TYPES = new Set(["html", "staticText"]);
export const LAYOUT_TYPES = new Set(["line", "spacer", "button"]);

export type DefaultValueTypeOption = "specific" | "text" | "today" | "expression";
export const DEFAULT_VALUE_TYPES: DefaultValueTypeOption[] = ["specific", "text", "today", "expression"];
export const DEFAULT_VALUE_TYPE_OPTIONS: Array<{ value: DefaultValueTypeOption; text: string; description: string }> = [
  { value: "specific", text: "Specific value", description: "A fixed value entered below." },
  { value: "text", text: "Default text", description: "Stored as defaultValueText; Service Designer may treat it as text or an expression." },
  { value: "today", text: "Today's date", description: "Today's date at runtime (today())." },
  { value: "expression", text: "Expression", description: "An Service Designer expression evaluated at runtime." },
];
export const LOOKUP_TRIGGERS = ["", "once", "onDisplay", "onDisplayInputChange", "onInputChange", "onButton"];

export interface TextPropSpec {
  key: string;
  label: string;
  multiline?: boolean;
}

export const COMMON_TEXT_PROPS: TextPropSpec[] = [
  { key: "mandatoryMessage", label: "Required error message" },
  { key: "validationConditionMessage", label: "Validation condition error message" },
];

export const LENGTH_PROPS: TextPropSpec[] = [
  { key: "validationMask", label: "Validation mask (regex or pattern)" },
  { key: "validationMaskMessage", label: "Validation mask error message" },
  { key: "validationMaskMessageValue", label: "Validation mask description" },
  { key: "minimumLength", label: "Minimum length" },
  { key: "maximumLength", label: "Maximum length" },
  { key: "minimumLengthMessage", label: "Minimum length error message" },
  { key: "maximumLengthMessage", label: "Maximum length error message" },
];

export const BOUND_PROPS: Array<{ key: string; label: string }> = [
  { key: "minimumValue", label: "Minimum value" },
  { key: "maximumValue", label: "Maximum value" },
];

export const NUMBER_DATE_PROPS: TextPropSpec[] = [
  { key: "minimumValueMessage", label: "Minimum value error message" },
  { key: "maximumValueMessage", label: "Maximum value error message" },
];

export const CHOICE_PROPS: TextPropSpec[] = [
  { key: "minimumChoices", label: "Minimum choices" },
  { key: "maximumChoices", label: "Maximum choices" },
  { key: "minimumChoicesMessage", label: "Minimum choices error message" },
  { key: "maximumChoicesMessage", label: "Maximum choices error message" },
];

export const UPLOAD_PROPS: TextPropSpec[] = [
  { key: "maximumNumberOfFiles", label: "Maximum number of files" },
  { key: "maximumFileSize", label: "Maximum file size (MB)" },
  { key: "maximumNumberOfFilesMessage", label: "Maximum files error message" },
  { key: "maximumFileSizeMessage", label: "Maximum file size error message" },
  { key: "fileTypeMessage", label: "File type error message" },
  { key: "fileTypeHelpText", label: "File type help text" },
];

export const SUBFORM_PROPS: TextPropSpec[] = [
  { key: "minimumRepeats", label: "Minimum repeats" },
  { key: "maximumRepeats", label: "Maximum repeats" },
  { key: "minimumRepeatsMessage", label: "Minimum repeats error message" },
  { key: "maximumRepeatsMessage", label: "Maximum repeats error message" },
  { key: "buttonText", label: "Add button text" },
];

export const CONDITION_FIELDS: Array<{ key: string; label: string; help: string }> = [
  { key: "displayCondition", label: "Display condition", help: "The field is shown when this expression is true." },
  { key: "mandatoryCondition", label: "Mandatory condition", help: "The field becomes required when this expression is true." },
  { key: "readonlyCondition", label: "Read-only condition", help: "The field becomes read-only when this expression is true." },
  { key: "validationCondition", label: "Custom validation condition", help: "The field is valid when this expression is true. Use the validation message below for the error." },
];
