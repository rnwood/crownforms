import type {
  AchieveChoice,
  AchieveField,
  AchieveFieldProps,
  AchieveFieldType,
  AchieveForm,
  AchieveSection,
  FormTree,
} from "../../achieve/types";
import { parseCrownFormula, type CrownFormulaNode } from "../expression/formula";
import type { FormChoice, FormField, FormFieldType, FormDefinition, FormSection } from "../model/types";
import { toFieldIdentifier, walkFormFields } from "../model/types";

/* -------------------------------------------------------------------------- */
/* Crown Expression → AchieveForms expression syntax                          */
/* -------------------------------------------------------------------------- */

function unwrapText(node: CrownFormulaNode): CrownFormulaNode {
  if (node.type === "call" && node.callee === "text" && node.arguments.length === 1) return unwrapText(node.arguments[0]!);
  return node;
}

function quoteString(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\t/g, "\\t")}'`;
}

/** Print a Crown AST in the AchieveForms expression dialect. */
export function formatAchieveExpression(node: CrownFormulaNode): string {
  switch (node.type) {
    case "literal":
      if (node.value === null) return "null";
      return typeof node.value === "string" ? quoteString(node.value) : String(node.value);
    case "identifier":
      return `{${node.path.join(".")}}`;
    case "list":
      return node.items.map((item) => formatAchieveExpression(item)).join(", ");
    case "unary": {
      if (node.operator === "not") return `not (${formatAchieveExpression(node.argument)})`;
      return `${node.operator}(${formatAchieveExpression(node.argument)})`;
    }
    case "logical":
      return `(${formatAchieveExpression(node.left)}) ${node.operator === "and" ? "and" : "or"} (${formatAchieveExpression(node.right)})`;
    case "conditional":
      return `(${formatAchieveExpression(node.test)}) ? (${formatAchieveExpression(node.consequent)}) : (${formatAchieveExpression(node.alternate)})`;
    case "binary": {
      const left = formatAchieveExpression(node.left);
      const right = formatAchieveExpression(node.right);
      switch (node.operator) {
        case "==":
        case "!=": {
          const a = formatAchieveExpression(unwrapText(node.left));
          const b = formatAchieveExpression(unwrapText(node.right));
          return `(${a}) ${node.operator === "==" ? "is" : "isnt"} (${b})`;
        }
        case "contains":
          return `(${left}) contains (${right})`;
        case "matches":
          return `(${left}) matches (${right})`;
        case "in":
          return `(${left}) in (${right})`;
        case "not in":
          return `(${left}) notin (${right})`;
        default:
          return `(${left}) ${node.operator} (${right})`;
      }
    }
    case "call": {
      const args = node.arguments;
      if (node.callee === "text" && args.length === 1) return formatAchieveExpression(args[0]!);
      if (node.callee === "notEmpty" && args.length === 1) return `(${formatAchieveExpression(args[0]!)}) hasvaluelist`;
      if (node.callee === "empty" && args.length === 1) return `not ((${formatAchieveExpression(args[0]!)}) hasvaluelist)`;
      if (node.callee === "add" && args.length === 2) {
        return `(${formatAchieveExpression(args[0]!)}) + (${formatAchieveExpression(args[1]!)})`;
      }
      if (node.callee === "contains" && (args.length === 2 || args.length === 3)) {
        const infix = args.length === 3 ? "icontains" : "contains";
        return `(${formatAchieveExpression(args[0]!)}) ${infix} (${formatAchieveExpression(args[1]!)})`;
      }
      const alias: Record<string, string> = {
        lower: "lowerstr",
        upper: "upperstr",
        formatDate: "dateFormat",
        dateDiff: "datediff",
        sum: "sum",
      };
      const callee = alias[node.callee] ?? node.callee;
      return `${callee}(${args.map((arg) => formatAchieveExpression(arg)).join(", ")})`;
    }
    default:
      return "";
  }
}

/* -------------------------------------------------------------------------- */
/* Converted → AchieveForms tree                                                */
/* -------------------------------------------------------------------------- */

const FIELD_TYPE_TO_ACHIEVE: Record<FormFieldType, AchieveFieldType> = {
  text: "text",
  textarea: "textarea",
  number: "number",
  date: "date",
  datetime: "datetime",
  time: "time",
  radio: "radio",
  checkboxes: "checkbox",
  checkbox: "checkbox",
  select: "select",
  file: "upload",
  hidden: "text",
  html: "html",
  static: "staticText",
  heading: "staticText",
  divider: "line",
  calculated: "text",
  group: "subform",
  repeater: "subform",
  richText: "richText",
  map: "mapSingle",
  button: "button",
  lookup: "autoLookup",
  unknown: "text",
};

function maybeCondition(source: string | undefined): string | undefined {
  if (!source) return undefined;
  try {
    return formatAchieveExpression(parseCrownFormula(source));
  } catch {
    return undefined;
  }
}

function choicesToAchieve(options: FormChoice[] | undefined): AchieveChoice[] | undefined {
  if (!options?.length) return undefined;
  return options.map((option) => ({ label: option.label, value: option.value }));
}

function formFieldToAchieve(field: FormField, tree: FormTree, parentKey: string, usedFormIds: Set<string>): AchieveField {
  const props: AchieveFieldProps = {
    label: field.label,
    dataName: field.key,
    helpText: field.hint,
    mandatory: field.required === true,
    mandatoryMessage: field.requiredMessage,
    mandatoryCondition: maybeCondition(field.requiredWhen),
    readOnly: field.readOnly === true,
    readonlyCondition: maybeCondition(field.readOnlyWhen),
    displayCondition: maybeCondition(field.visibleWhen),
    summaryField: field.summary,
    hidden: field.hidden,
    defaultValue: field.defaultValue,
  };
  if (field.requiredWhen) props.mandatory = false;
  if (field.validation) {
    props.validationCondition = maybeCondition(field.validation.custom);
    props.validationConditionMessage = field.validation.customMessage;
    props.minimumLength = field.validation.minLength;
    props.minimumLengthMessage = field.validation.minLengthMessage;
    props.maximumLength = field.validation.maxLength;
    props.maximumLengthMessage = field.validation.maxLengthMessage;
    props.minimumValue = field.validation.min;
    props.minimumValueMessage = field.validation.minMessage;
    props.maximumValue = field.validation.max;
    props.maximumValueMessage = field.validation.maxMessage;
    props.minimumChoices = field.validation.minSelected;
    props.minimumChoicesMessage = field.validation.minSelectedMessage;
    props.maximumChoices = field.validation.maxSelected;
    props.maximumChoicesMessage = field.validation.maxSelectedMessage;
    props.fileType = field.validation.accept;
    props.fileTypeMessage = field.validation.fileTypeMessage;
    props.maximumNumberOfFiles = field.validation.maxFiles;
    props.maximumNumberOfFilesMessage = field.validation.maxFilesMessage;
    props.maximumFileSize = field.validation.maxFileSizeMb !== undefined ? field.validation.maxFileSizeMb * 1024 : undefined;
    props.maximumFileSizeMessage = field.validation.maxFileSizeMessage;
    if (field.validation.pattern) {
      const flags = (field.validation.patternFlags ?? "").replace(/[gy]/g, "");
      props.validationMask = `/${field.validation.pattern}/${flags}`;
      props.validationMaskMessage = field.validation.patternMessage;
    }
  }
  if (field.layout?.labelPosition) {
    props.labelPosition =
      field.layout.labelPosition === "hidden"
        ? "hideLabel"
        : field.layout.labelPosition === "inline"
          ? "alignLeft"
          : "alignAbove";
  }
  if (field.layout?.width) props.width = field.layout.width;
  if (field.layout?.displayStyle) props.displayStyle = field.layout.displayStyle;
  if (field.placeholder) props.inputMaskPlaceholder = field.placeholder;

  let type = FIELD_TYPE_TO_ACHIEVE[field.type] ?? "text";
  if (field.type === "radio" || field.type === "select" || field.type === "checkboxes") {
    props.listOfValues = choicesToAchieve(field.options);
    props.allowOther = field.allowOther === true;
    if (field.type === "select") {
      props.selectLabel = field.selectLabel;
      props.allowMultiple = field.multiple === true;
    }
  } else if (field.type === "checkbox") {
    const ticked = (field.extensions?.goss as Record<string, unknown> | undefined)?.tickedValue;
    props.label = field.label;
    props.listOfValues = [{ label: field.label || "Yes", value: ticked === undefined ? "true" : String(ticked) }];
  } else if (field.type === "map") {
    type = field.multiple ? "mapMultiple" : "mapSingle";
    const map = field.extensions?.achieve as Record<string, unknown> | undefined;
    if (map) Object.assign(props, map);
  } else if (field.type === "html" || field.type === "static" || field.type === "heading") {
    props.content = field.content ?? field.label;
    props.showInSummary = field.summary;
  } else if (field.type === "divider") {
    type = "line";
    props.label = "";
  } else if (field.type === "button") {
    type = "button";
    props.buttonText = field.label;
  } else if (field.type === "hidden") {
    props.hidden = true;
  } else if (field.type === "calculated") {
    props.readOnly = true;
  } else if (field.type === "file") {
    type = "upload";
  }

  if (field.type === "group" || field.type === "repeater") {
    let formId = `AF-Form-export-${toFieldIdentifier(parentKey ? `${parentKey}_${field.key}` : field.key, "subform")}`;
    let suffix = 2;
    while (usedFormIds.has(formId)) {
      formId = `${formId}_${suffix}`;
      suffix += 1;
    }
    usedFormIds.add(formId);
    const childFields = (field.children ?? []).map((child) => formFieldToAchieve(child, tree, `${parentKey}_${field.key}`, usedFormIds));
    const subform: AchieveForm = {
      formName: field.label || field.key,
      formDescription: "",
      props: { id: formId, isSubform: true } as AchieveForm["props"],
      sections: [{ name: field.label || field.key, props: {}, fields: childFields }],
    };
    tree.subforms[formId] = subform;
    type = "subform";
    props.formId = formId;
    props.formName = subform.formName;
    props.repeatable = field.type === "repeater";
    if (field.minItems !== undefined) props.minimumRepeats = field.minItems;
    if (field.maxItems !== undefined) props.maximumRepeats = field.maxItems;
    props.minimumRepeatsMessage = field.minItemsMessage;
    props.maximumRepeatsMessage = field.maxItemsMessage;
    props.buttonText = field.addLabel ?? (field.type === "repeater" ? "Add" : undefined);
    props.listOfValues = undefined;
  }

  return { type, props } as AchieveField;
}

/** Convert a converted form back into an AchieveForms definition tree. */
export function exportToAchieveTree(form: FormDefinition): FormTree {
  const safeFormId = toFieldIdentifier(form.id || form.name, "form");
  const root: AchieveForm = {
    formName: form.title ?? form.name,
    formDescription: form.description ?? "",
    props: {
      id: `AF-Form-${safeFormId}`,
      submission: form.submission
        ? {
            message: form.submission.message,
            continue: form.submission.continueLabel,
            redirect: form.submission.redirectUrl,
            api: form.submission.api,
          }
        : undefined,
    } as AchieveForm["props"],
    sections: [],
  };
  const tree: FormTree = { root, subforms: {} };
  const usedFormIds = new Set<string>();
  root.sections = form.sections.map((section) => {
    const achieveSection: AchieveSection = {
      name: section.title || section.id,
      props: {
        displayCondition: maybeCondition(section.visibleWhen),
        validation: maybeCondition(section.validation),
        validationMessage: section.validationMessage,
      },
      fields: section.fields.map((field) => formFieldToAchieve(field, tree, safeFormId, usedFormIds)),
    };
    return achieveSection;
  });
  return tree;
}

/** Collect converted field keys for callers that need a flat list. */
export function listFormFields(form: FormDefinition): FormField[] {
  const fields: FormField[] = [];
  for (const section of form.sections) {
    walkFormFields(section.fields, (field) => {
      fields.push(field);
    });
  }
  return fields;
}

export type { FormSection };
