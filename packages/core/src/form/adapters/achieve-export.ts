import type {
  AchieveChoice,
  AchieveField,
  AchieveFieldProps,
  AchieveFieldType,
  AchieveForm,
  AchieveSection,
  FormTree,
} from "../../achieve/types";
import { compileExpression } from "../../achieve/expressions";
import { rewriteDateUnitPostfix } from "../expression/achieve-translation";
import { parseCrownFormula, type CrownFormulaNode } from "../expression/formula";
import type { ConversionIssue, FormChoice, FormField, FormFieldType, FormDefinition, FormSection } from "../model/types";
import { toFieldIdentifier, walkFormFields } from "../model/types";

/* -------------------------------------------------------------------------- */
/* Crown Expression → AchieveForms expression syntax                          */
/* -------------------------------------------------------------------------- */

export interface AchieveExpressionFormatOptions {
  /** Resolve a converted field/token identifier back to its original vendor token path. */
  resolveIdentifier?: (identifier: string) => string | undefined;
}

function unwrapText(node: CrownFormulaNode): CrownFormulaNode {
  if (node.type === "call" && node.callee === "text" && node.arguments.length === 1) return unwrapText(node.arguments[0]!);
  return node;
}

function quoteString(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\t/g, "\\t")}'`;
}

const ACHIEVE_DATE_UNITS_OUT: Record<string, string> = {
  milliseconds: "ms",
  ms: "ms",
  mis: "ms",
  millisecond: "ms",
  seconds: "s",
  s: "s",
  sec: "s",
  second: "s",
  minutes: "min",
  min: "min",
  minute: "min",
  fmin: "min",
  fullminute: "min",
  fullminutes: "min",
  hours: "h",
  h: "h",
  hr: "h",
  hour: "h",
  fh: "h",
  fullhour: "h",
  fullhours: "h",
  days: "d",
  d: "d",
  dy: "d",
  day: "d",
  fd: "d",
  fullday: "d",
  fulldays: "d",
  weeks: "w",
  w: "w",
  wk: "w",
  week: "w",
  fw: "w",
  fullweek: "w",
  fullweeks: "w",
  months: "m",
  m: "m",
  mo: "m",
  mon: "m",
  month: "m",
  fm: "fm",
  fullmonth: "fm",
  fullmonths: "fm",
  "full-month": "fm",
  "full-months": "fm",
  years: "y",
  y: "y",
  yr: "y",
  year: "y",
  fy: "fy",
  fullyear: "fy",
  fullyears: "fy",
  "full-year": "fy",
  "full-years": "fy",
};

function dateUnitOutput(node: CrownFormulaNode | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === "literal" && typeof node.value === "string") {
    return ACHIEVE_DATE_UNITS_OUT[node.value.trim().toLowerCase()];
  }
  if (node.type === "identifier" && node.path.length === 1) {
    return ACHIEVE_DATE_UNITS_OUT[node.path[0]!.trim().toLowerCase()];
  }
  return undefined;
}

export class AchieveExportFormatError extends Error {
  readonly code: string;
  constructor(message: string, code = "achieve-export-unsupported-expression") {
    super(message);
    this.name = "AchieveExportFormatError";
    this.code = code;
  }
}

const ADD_DATE_FUNCTIONS: Record<string, string> = {
  addDays: "days",
  addWeeks: "weeks",
  addWorkdays: "workdays",
  addWorkweeks: "workweeks",
  addMonths: "months",
  addYears: "years",
  addHours: "hours",
  addMinutes: "minutes",
  addSeconds: "seconds",
  addMilliseconds: "milliseconds",
};

const UNSUPPORTED_EXPORT_FUNCTIONS = new Set([
  "string",
  "sumBy",
  "avgBy",
  "minBy",
  "maxBy",
  "countBy",
  "joinBy",
  "valuesBy",
]);

function identifierTokenText(node: CrownFormulaNode, options: AchieveExpressionFormatOptions): string | undefined {
  if (node.type !== "identifier") return undefined;
  const identifier = node.path.join(".");
  return options.resolveIdentifier?.(identifier) ?? identifier;
}

function formatMembership(
  operator: "in" | "not in",
  left: CrownFormulaNode,
  items: CrownFormulaNode[],
  options: AchieveExpressionFormatOptions,
): string {
  const format = (child: CrownFormulaNode): string => formatNode(child, options);
  const primitives = items.every((item) => item.type === "literal");
  if (primitives) {
    const joined = items
      .map((item) => {
        if (item.type !== "literal") return "";
        if (item.value === null || item.value === undefined) return "";
        return String(item.value);
      })
      .join(", ");
    return `(${format(left)}) ${operator === "not in" ? "notin" : "in"} (${quoteString(joined)})`;
  }
  const comparisons = items.map((item) => `(${format(left)}) is (${format(item)})`).join(" or ");
  return operator === "not in" ? `not (${comparisons})` : `(${comparisons})`;
}

function coalesceToAchieve(args: CrownFormulaNode[], options: AchieveExpressionFormatOptions): string {
  const format = (child: CrownFormulaNode): string => formatNode(child, options);
  if (args.length === 0) return "''";
  if (args.length === 1) return format(args[0]!);
  return `if((${format(args[0]!)}) is (''), ${coalesceToAchieve(args.slice(1), options)}, ${format(args[0]!)})`;
}

function formatNode(node: CrownFormulaNode, options: AchieveExpressionFormatOptions): string {
  const format = (child: CrownFormulaNode): string => formatNode(child, options);
  switch (node.type) {
    case "literal":
      if (node.value === null) return "null";
      return typeof node.value === "string" ? quoteString(node.value) : String(node.value);
    case "identifier": {
      const identifier = node.path.join(".");
      const resolved = options.resolveIdentifier?.(identifier);
      return `{${resolved ?? identifier}}`;
    }
    case "list":
      return `array(${node.items.map((item) => format(item)).join(", ")})`;
    case "unary": {
      if (node.operator === "not") return `not (${format(node.argument)})`;
      if ((node.operator === "-" || node.operator === "+") && node.argument.type === "literal" && typeof node.argument.value === "number") {
        return `${node.operator}${node.argument.value}`;
      }
      return `${node.operator}(${format(node.argument)})`;
    }
    case "logical":
      return `(${format(node.left)}) ${node.operator === "and" ? "and" : "or"} (${format(node.right)})`;
    case "conditional":
      return `if(${format(node.test)}, ${format(node.consequent)}, ${format(node.alternate)})`;
    case "binary": {
      if ((node.operator === "in" || node.operator === "not in") && node.right.type === "list") {
        return formatMembership(node.operator, node.left, node.right.items, options);
      }
      const left = format(node.left);
      const right = format(node.right);
      switch (node.operator) {
        case "==":
        case "!=": {
          const a = format(unwrapText(node.left));
          const b = format(unwrapText(node.right));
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
      const calleeName = node.callee;
      if (calleeName === "text" && args.length === 1) return format(args[0]!);
      if (calleeName === "notEmpty" && args.length === 1) return `(${format(args[0]!)}) hasvaluelist`;
      if (calleeName === "empty" && args.length === 1) return `not ((${format(args[0]!)}) hasvaluelist)`;
      if (calleeName === "add" && args.length === 2) {
        return `(${format(args[0]!)}) + (${format(args[1]!)})`;
      }
      if (calleeName === "today" && args.length === 0) return "{today}";
      if (calleeName === "now" && args.length === 0) return "{now}";
      if (calleeName === "dayName" && args.length === 1 && args[0]?.type === "call" && args[0].callee === "today" && args[0].arguments.length === 0) {
        return "{current_day}";
      }
      if (
        calleeName === "timeFormat" &&
        args.length === 2 &&
        args[0]?.type === "call" &&
        args[0].callee === "now" &&
        args[0].arguments.length === 0 &&
        args[1]?.type === "literal" &&
        args[1].value === "HH:mm:ss"
      ) {
        return "{current_time}";
      }
      if (calleeName === "display" && args.length === 1) {
        const token = identifierTokenText(args[0]!, options);
        if (token) return `{${token}:display}`;
        throw new AchieveExportFormatError("display() requires a field identifier for Service Designer export");
      }
      if (calleeName === "label" && args.length === 1) {
        const token = identifierTokenText(args[0]!, options);
        if (token) return `{${token}:label}`;
        throw new AchieveExportFormatError("label() requires a field identifier for Service Designer export");
      }
      if (calleeName === "token" && args.length === 1 && args[0]?.type === "literal" && typeof args[0].value === "string") {
        const name = args[0].value;
        if (name.startsWith("#") || name.includes(":")) return `{${name}}`;
        return `{querystring:${name}}`;
      }
      if (calleeName === "coalesce") return coalesceToAchieve(args, options);
      if (calleeName in ADD_DATE_FUNCTIONS && args.length >= 2) {
        const unit = ADD_DATE_FUNCTIONS[calleeName]!;
        return `(${format(args[0]!)}) + (${format(args[1]!)}) ${unit}`;
      }
      if (calleeName === "contains" && (args.length === 2 || args.length === 3)) {
        const infix = args.length === 3 ? "icontains" : "contains";
        return `(${format(args[0]!)}) ${infix} (${format(args[1]!)})`;
      }
      if ((calleeName === "dateDiff" || calleeName === "timeDiff") && args.length >= 3) {
        const unit = dateUnitOutput(args[2]);
        if (unit) {
          const functionName = calleeName === "timeDiff" ? "timediff" : "datediff";
          // AchieveForms datediff(unit, first, second) returns first - second,
          // while Crown dateDiff(from, to, unit) returns to - from.
          return `${functionName}(${unit}, ${format(args[1]!)}, ${format(args[0]!)})`;
        }
      }
      if (UNSUPPORTED_EXPORT_FUNCTIONS.has(calleeName) || /^(?:sum|avg|min|max|count|join|values)By$/.test(calleeName)) {
        throw new AchieveExportFormatError(`Function "${calleeName}" has no Service Designer expression equivalent`);
      }
      const alias: Record<string, string> = {
        lower: "lowerstr",
        upper: "upperstr",
        formatDate: "dateFormat",
        timeFormat: "timeFormat",
        dateDiff: "datediff",
        timeDiff: "timediff",
        sum: "sum",
      };
      const callee = alias[calleeName] ?? calleeName;
      return `${callee}(${args.map((arg) => format(arg)).join(", ")})`;
    }
    default:
      return "";
  }
}

/** Print a Crown AST in the AchieveForms expression dialect. */
export function formatAchieveExpression(node: CrownFormulaNode, options: AchieveExpressionFormatOptions = {}): string {
  return formatNode(node, options);
}

/* -------------------------------------------------------------------------- */
/* Converted → AchieveForms tree                                              */
/* -------------------------------------------------------------------------- */

const FIELD_TYPE_TO_ACHIEVE: Record<FormFieldType, AchieveFieldType> = {
  text: "text",
  textarea: "textarea",
  email: "text",
  phone: "text",
  url: "text",
  password: "text",
  number: "number",
  range: "number",
  date: "date",
  datetime: "datetime",
  time: "time",
  radio: "radio",
  checkboxes: "checkbox",
  checkbox: "checkbox",
  select: "select",
  ranking: "checkbox",
  rating: "radio",
  matrix: "text",
  address: "text",
  signature: "upload",
  payment: "text",
  file: "upload",
  image: "upload",
  hidden: "hidden",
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function choicesToAchieve(options: FormChoice[] | undefined): AchieveChoice[] | undefined {
  if (!options?.length) return undefined;
  return options.map((option) => ({
    label: option.label,
    value: option.value,
    ...(option.disabled ? { disabled: true } : {}),
  }));
}

interface ExportContext {
  issues: ConversionIssue[];
  tokenPaths: Record<string, string>;
  fieldPaths: Map<string, string>;
}

function exportedDataName(field: FormField): string {
  const achieve = isRecord(field.extensions?.achieve) ? field.extensions.achieve : undefined;
  return typeof achieve?.sourceName === "string" && achieve.sourceName.trim() !== "" ? achieve.sourceName : field.key;
}

function collectFieldPaths(form: FormDefinition): Map<string, string> {
  const fieldPaths = new Map<string, string>();
  const visit = (fields: FormField[], parentPaths: string[]): void => {
    for (const field of fields) {
      const achieve = isRecord(field.extensions?.achieve) ? field.extensions.achieve : undefined;
      const dataName = exportedDataName(field);
      const path =
        typeof achieve?.sourcePath === "string" && achieve.sourcePath.trim() !== ""
          ? achieve.sourcePath
          : [...parentPaths, dataName].join("/");
      fieldPaths.set(field.key, path);
      if (field.children?.length) visit(field.children, path.split("/").filter(Boolean));
    }
  };
  for (const section of form.sections) visit(section.fields, []);
  return fieldPaths;
}

function createIdentifierResolver(exportContext: ExportContext, contextPath: string[]): (identifier: string) => string | undefined {
  return (identifier: string) => {
    const fieldPath = exportContext.fieldPaths.get(identifier);
    if (fieldPath) {
      const segments = fieldPath.split("/").filter(Boolean);
      if (
        contextPath.length > 0 &&
        segments.length > contextPath.length &&
        contextPath.every((segment, index) => segments[index] === segment)
      ) {
        return segments.slice(contextPath.length).join("/");
      }
      return fieldPath;
    }
    return exportContext.tokenPaths[identifier];
  };
}

function formatFormula(
  source: string | undefined,
  exportContext: ExportContext,
  contextPath: string[],
  issuePath: string,
): string | undefined {
  if (!source) return undefined;
  try {
    const formatted = formatAchieveExpression(parseCrownFormula(source), {
      resolveIdentifier: createIdentifierResolver(exportContext, contextPath),
    });
    let compiled = compileExpression(formatted);
    if (compiled.error) {
      // Date-unit postfix syntax is translated before the Achieve parser sees
      // it in the runtime adapter; validate that equivalent form as well.
      try {
        compiled = compileExpression(rewriteDateUnitPostfix(formatted));
      } catch {
        // Keep the original parse error below.
      }
    }
    if (compiled.error) {
      exportContext.issues.push({
        severity: "warning",
        code: "achieve-export-invalid-expression",
        message: `Exported expression "${formatted}" from "${source}" is not valid Service Designer syntax: ${compiled.error.message}`,
        path: issuePath,
      });
      return undefined;
    }
    return formatted;
  } catch (error) {
    const code = error instanceof AchieveExportFormatError ? error.code : "achieve-export-formula";
    exportContext.issues.push({
      severity: "warning",
      code,
      message: `Could not format Crown Expression "${source}" for Service Designer: ${error instanceof Error ? error.message : String(error)}`,
      path: issuePath,
    });
    return undefined;
  }
}

const MAP_PROP_KEYS = [
  "initialZoom",
  "initialViewCentre",
  "mapTileService",
  "customBasemapLayer",
  "customLayers",
  "boundaryLayer",
  "staticMap",
  "showControls",
  "allowOutside",
  "showInitialMarker",
  "informationBubble",
  "disableAutoPan",
  "listOfPoints",
  "popupFields",
  "clustered",
  "height",
] as const;

const LOOKUP_HINT_KEYS = [
  "lookupCondition",
  "lookupButton",
  "listSource",
  "noResultsMessage",
  "preventRunningOnInitialisation",
  "noRetryOnIntegrationFailure",
  "enableFilter",
  "disableEmptyValue",
  "retire",
  "tokenName",
] as const;

const CROWN_LOOKUP_KEYS = [
  "displayField",
  "valueField",
  "trigger",
  "inputs",
  "inputModes",
  "dependsOn",
  "resultMapping",
  "limit",
  "cacheSeconds",
  "noResultsMessage",
] as const;

function formFieldToAchieve(
  field: FormField,
  tree: FormTree,
  parentKey: string,
  usedFormIds: Set<string>,
  exportContext: ExportContext,
): AchieveField {
  const achieveExt = isRecord(field.extensions?.achieve) ? field.extensions.achieve : {};
  const rawProps = isRecord(achieveExt.properties) ? cloneValue(achieveExt.properties) : {};
  const props: AchieveFieldProps = { ...rawProps };
  const rawExpressionProps = Array.isArray(rawProps.crownExpressionProps) ? (rawProps.crownExpressionProps as unknown[]) : [];
  const hadExpressionProps = Array.isArray(rawProps.crownExpressionProps);
  const expressionProps = new Set<string>(rawExpressionProps.filter((key): key is string => typeof key === "string"));
  const setExpressionProp = (key: string, enabled: boolean): void => {
    if (enabled) expressionProps.add(key);
    else expressionProps.delete(key);
  };
  const sourcePath =
    typeof achieveExt.sourcePath === "string" && achieveExt.sourcePath.trim() !== ""
      ? achieveExt.sourcePath
      : exportContext.fieldPaths.get(field.key);
  const contextPath = sourcePath ? sourcePath.split("/").filter(Boolean).slice(0, -1) : [];
  const sitePath = sourcePath ?? field.key;
  const format = (source: string | undefined, property: string): string | undefined =>
    formatFormula(source, exportContext, contextPath, `${sitePath}.${property}`);
  const set = <K extends keyof AchieveFieldProps>(key: K, value: AchieveFieldProps[K] | undefined): void => {
    if (value !== undefined) props[key] = value;
  };

  props.label = field.label;
  props.dataName =
    typeof achieveExt.sourceName === "string" && achieveExt.sourceName.trim() !== "" ? achieveExt.sourceName : field.key;
  props.mandatory = field.required === true;
  props.readOnly = field.readOnly === true;
  if (field.hint !== undefined) props.helpText = field.hint;
  if (field.requiredMessage !== undefined) props.mandatoryMessage = field.requiredMessage;
  if (field.requiredWhen !== undefined) {
    const condition = format(field.requiredWhen, "requiredWhen");
    if (condition !== undefined) props.mandatoryCondition = condition;
  }
  if (field.readOnlyWhen !== undefined) {
    const condition = format(field.readOnlyWhen, "readOnlyWhen");
    if (condition !== undefined) props.readonlyCondition = condition;
  }
  if (field.visibleWhen !== undefined) {
    const condition = format(field.visibleWhen, "visibleWhen");
    if (condition !== undefined) props.displayCondition = condition;
  }
  if (field.summaryExpression !== undefined) {
    const summaryCondition = format(field.summaryExpression, "summaryField");
    if (summaryCondition !== undefined) {
      props.summaryField = summaryCondition;
      setExpressionProp("summaryField", true);
    } else {
      set("summaryField", field.summary);
      setExpressionProp("summaryField", false);
    }
  } else {
    set("summaryField", field.summary);
    setExpressionProp("summaryField", false);
  }
  if (field.hidden !== undefined) props.hidden = field.hidden;
  if (field.defaultValue !== undefined) props.defaultValue = cloneValue(field.defaultValue);
  if (field.placeholder !== undefined) props.inputMaskPlaceholder = field.placeholder;
  if (field.prefix !== undefined) props.prefix = field.prefix;
  if (field.suffix !== undefined) props.suffix = field.suffix;

  if (field.validation) {
    const validation = field.validation;
    if (validation.custom !== undefined) {
      const condition = format(validation.custom, "validationCondition");
      if (condition !== undefined) props.validationCondition = condition;
    }
    set("validationConditionMessage", validation.customMessage);
    set("minimumLength", validation.minLength);
    set("minimumLengthMessage", validation.minLengthMessage);
    set("maximumLength", validation.maxLength);
    set("maximumLengthMessage", validation.maxLengthMessage);
    if (validation.minExpression !== undefined) {
      const formattedMin = format(validation.minExpression, "minimumValue");
      if (formattedMin !== undefined) {
        props.minimumValue = formattedMin;
        setExpressionProp("minimumValue", true);
      } else {
        set("minimumValue", validation.min);
        setExpressionProp("minimumValue", false);
      }
    } else {
      set("minimumValue", validation.min);
      setExpressionProp("minimumValue", false);
    }
    set("minimumValueMessage", validation.minMessage);
    if (validation.maxExpression !== undefined) {
      const formattedMax = format(validation.maxExpression, "maximumValue");
      if (formattedMax !== undefined) {
        props.maximumValue = formattedMax;
        setExpressionProp("maximumValue", true);
      } else {
        set("maximumValue", validation.max);
        setExpressionProp("maximumValue", false);
      }
    } else {
      set("maximumValue", validation.max);
      setExpressionProp("maximumValue", false);
    }
    set("maximumValueMessage", validation.maxMessage);
    set("minimumChoices", validation.minSelected);
    set("minimumChoicesMessage", validation.minSelectedMessage);
    set("maximumChoices", validation.maxSelected);
    set("maximumChoicesMessage", validation.maxSelectedMessage);
    set("fileType", validation.accept);
    set("fileTypeMessage", validation.fileTypeMessage);
    set("maximumNumberOfFiles", validation.maxFiles);
    set("maximumNumberOfFilesMessage", validation.maxFilesMessage);
    set("maximumFileSize", validation.maxFileSizeMb !== undefined ? validation.maxFileSizeMb * 1024 : undefined);
    set("maximumFileSizeMessage", validation.maxFileSizeMessage);
    if (validation.pattern) {
      const flags = (validation.patternFlags ?? "").replace(/[gy]/g, "");
      props.validationMask = `/${validation.pattern}/${flags}`;
      if (validation.patternMessage !== undefined) props.validationMaskMessage = validation.patternMessage;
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
  if (field.layout?.width !== undefined) props.width = field.layout.width;
  if (field.layout?.displayStyle !== undefined) props.displayStyle = field.layout.displayStyle;
  if (field.dateFormat !== undefined) props.dateFormat = field.dateFormat;
  if (field.timeFormat !== undefined) props.timeFormat = field.timeFormat;

  let type: AchieveFieldType = FIELD_TYPE_TO_ACHIEVE[field.type] ?? "text";
  const originalType =
    typeof achieveExt.type === "string" && achieveExt.type.trim() !== "" ? (achieveExt.type as AchieveFieldType) : undefined;
  if (originalType) type = originalType;
  if (originalType === "spacer") {
    const height = achieveExt.height !== undefined ? achieveExt.height : props.height;
    if (height !== undefined) props.height = height as never;
  }
  if (originalType === "range") {
    if (field.validation?.min !== undefined) props.minimum = field.validation.min as never;
    if (field.validation?.max !== undefined) props.maximum = field.validation.max as never;
    if (achieveExt.stepValue !== undefined) props.stepValue = achieveExt.stepValue as never;
    if (achieveExt.decimalPlaces !== undefined) props.decimalPlaces = achieveExt.decimalPlaces as never;
  }

  if (field.type === "radio" || field.type === "select" || field.type === "checkboxes") {
    if (field.options?.length) props.listOfValues = choicesToAchieve(field.options);
    if (field.allowOther !== undefined) props.allowOther = field.allowOther === true;
    if (field.otherLabel !== undefined) props.otherLabel = field.otherLabel;
    if (field.type === "select") {
      if (field.selectLabel !== undefined) props.selectLabel = field.selectLabel;
      if (field.multiple !== undefined) props.allowMultiple = field.multiple === true;
    }
  } else if (field.type === "checkbox") {
    const goss = isRecord(field.extensions?.goss) ? field.extensions.goss : undefined;
    const ticked = achieveExt.tickedValue ?? goss?.tickedValue;
    const originalLabel =
      typeof achieveExt.originalChoiceLabel === "string" && achieveExt.originalChoiceLabel !== ""
        ? achieveExt.originalChoiceLabel
        : undefined;
    props.label = field.label;
    props.listOfValues = [
      { label: originalLabel ?? (field.label || "Yes"), value: ticked === undefined ? "true" : String(ticked) },
    ];
    if (field.allowOther !== undefined) props.allowOther = field.allowOther === true;
    if (field.otherLabel !== undefined) props.otherLabel = field.otherLabel;
  } else if (field.type === "map") {
    if (!originalType) type = field.multiple ? "mapMultiple" : "mapSingle";
    for (const mapKey of MAP_PROP_KEYS) {
      const value = achieveExt[mapKey];
      if (value !== undefined && props[mapKey] === undefined) props[mapKey] = value as never;
    }
  } else if (field.type === "html" || field.type === "static" || field.type === "heading") {
    props.content = field.content ?? field.label;
    if (field.summary !== undefined) props.showInSummary = field.summary;
  } else if (field.type === "divider") {
    if (!originalType) type = "line";
    props.label = typeof rawProps.label === "string" ? rawProps.label : field.label;
  } else if (field.type === "button") {
    if (!originalType) type = "button";
    props.buttonText = field.label;
  } else if (field.type === "hidden") {
    if (!originalType) type = "hidden";
    props.hidden = true;
  } else if (field.type === "calculated") {
    props.readOnly = true;
  } else if (field.type === "file") {
    if (!originalType) type = "upload";
  }

  if (field.lookup) {
    if (typeof field.lookup.source === "string" && field.lookup.source.trim() !== "") props.lookup = field.lookup.source;
    if (field.type === "lookup" && !originalType) type = "autoLookup";
    const parameters = isRecord(field.lookup.parameters) ? field.lookup.parameters : {};
    for (const [key, value] of Object.entries(parameters)) {
      if (value !== undefined) props[key] = value as never;
    }
    for (const key of LOOKUP_HINT_KEYS) {
      const value = achieveExt[key];
      if (value !== undefined && props[key] === undefined) props[key] = value as never;
    }
    const crownLookup: Record<string, unknown> = {};
    for (const key of CROWN_LOOKUP_KEYS) {
      const value = field.lookup[key];
      if (value !== undefined) crownLookup[key] = cloneValue(value);
    }
    if (Object.keys(crownLookup).length > 0) props.crownLookup = crownLookup;
    else delete props.crownLookup;
  } else if (field.type === "lookup") {
    if (!originalType) type = "autoLookup";
    if (props.lookup === undefined && typeof achieveExt.lookup === "string") props.lookup = achieveExt.lookup;
    for (const key of LOOKUP_HINT_KEYS) {
      const value = achieveExt[key];
      if (value !== undefined && props[key] === undefined) props[key] = value as never;
    }
  }

  if (field.formula && (field.readOnly || field.type === "calculated" || field.type === "hidden")) {
    const formatted = format(field.formula, "formula");
    if (formatted !== undefined) {
      props.defaultValue = formatted;
      props.defaultType = "expression";
      setExpressionProp("defaultValue", true);
    }
  } else if (field.defaultValueExpression) {
    if (field.defaultValueExpression.trim() === "today()") {
      if (props.defaultValue === undefined) props.defaultValue = "{today}";
      props.defaultType = "today";
    } else {
      if (props.defaultValue === undefined) {
        const formatted = format(field.defaultValueExpression, "defaultValueExpression");
        if (formatted !== undefined) props.defaultValue = formatted;
      }
      props.defaultType = rawProps.defaultType === "text" ? "text" : "expression";
      setExpressionProp("defaultValue", true);
    }
  } else if (field.defaultValue !== undefined) {
    if (props.defaultType !== "text") props.defaultType = "specific";
    setExpressionProp("defaultValue", false);
  }

  if (field.type === "group" || field.type === "repeater") {
    const originalFormId =
      typeof achieveExt.formId === "string" && achieveExt.formId.trim() !== "" ? achieveExt.formId : undefined;
    const existingSubform = originalFormId ? tree.subforms[originalFormId] : undefined;
    let formId = originalFormId ?? `AF-Form-export-${toFieldIdentifier(parentKey ? `${parentKey}_${field.key}` : field.key, "subform")}`;
    if (!existingSubform) {
      let suffix = 2;
      while (usedFormIds.has(formId)) {
        formId = `${originalFormId ?? formId}_${suffix}`;
        suffix += 1;
      }
      usedFormIds.add(formId);
    }
    let subform = existingSubform;
    if (!subform) {
      const childFields = (field.children ?? []).map((child) =>
        formFieldToAchieve(child, tree, `${parentKey}_${field.key}`, usedFormIds, exportContext),
      );
      const subformProps = isRecord(achieveExt.subformProperties) ? cloneValue(achieveExt.subformProperties) : {};
      subform = {
        formName:
          typeof achieveExt.formName === "string" && achieveExt.formName.trim() !== ""
            ? achieveExt.formName
            : field.label || field.key,
        ...(typeof achieveExt.formDescription === "string" ? { formDescription: achieveExt.formDescription } : {}),
        props: { ...subformProps, id: formId, isSubform: true } as AchieveForm["props"],
        sections: [],
      };
      const rawSections = Array.isArray(achieveExt.subformSections) ? achieveExt.subformSections.filter(isRecord) : [];
      const expectedFields = rawSections.reduce((total, section) => {
        return total + (Array.isArray(section.fieldNames) ? section.fieldNames.length : 0);
      }, 0);
      if (rawSections.length > 0 && expectedFields === childFields.length) {
        let offset = 0;
        for (const rawSection of rawSections) {
          const names = Array.isArray(rawSection.fieldNames) ? rawSection.fieldNames : [];
          const fields = childFields.slice(offset, offset + names.length);
          offset += names.length;
          subform.sections.push({
            name: typeof rawSection.name === "string" ? rawSection.name : field.label || field.key,
            ...(typeof rawSection.id === "string" ? { id: rawSection.id } : {}),
            ...(typeof rawSection.url === "string" ? { url: rawSection.url } : {}),
            props: isRecord(rawSection.props) ? (cloneValue(rawSection.props) as AchieveSection["props"]) : {},
            fields,
          });
        }
      }
      if (subform.sections.length === 0) {
        subform.sections = [{ name: field.label || field.key, props: {}, fields: childFields }];
      }
      tree.subforms[formId] = subform;
    }
    type = "subform";
    props.formId = formId;
    props.formName = subform.formName;
    props.repeatable = field.type === "repeater";
    if (field.minItems !== undefined) props.minimumRepeats = field.minItems;
    if (field.maxItems !== undefined) props.maximumRepeats = field.maxItems;
    if (field.minItemsMessage !== undefined) props.minimumRepeatsMessage = field.minItemsMessage;
    if (field.maxItemsMessage !== undefined) props.maximumRepeatsMessage = field.maxItemsMessage;
    if (field.addLabel !== undefined) props.buttonText = field.addLabel;
    else if (field.type === "repeater" && props.buttonText === undefined) props.buttonText = "Add";
  }

  if (hadExpressionProps || expressionProps.size > 0) props.crownExpressionProps = [...expressionProps];
  else delete props.crownExpressionProps;

  return { type, props } as AchieveField;
}

function sectionToAchieve(
  section: FormSection,
  tree: FormTree,
  parentKey: string,
  usedFormIds: Set<string>,
  exportContext: ExportContext,
): AchieveSection {
  const sectionExt = isRecord(section.extensions?.achieve) ? section.extensions.achieve : {};
  const rawProps = isRecord(sectionExt.properties) ? cloneValue(sectionExt.properties) : {};
  const props: AchieveSection["props"] = { ...rawProps };
  const rawExpressionProps = Array.isArray(rawProps.crownExpressionProps) ? (rawProps.crownExpressionProps as unknown[]) : [];
  const hadExpressionProps = Array.isArray(rawProps.crownExpressionProps);
  const expressionProps = new Set<string>(rawExpressionProps.filter((key): key is string => typeof key === "string"));
  const setExpressionProp = (key: string, enabled: boolean): void => {
    if (enabled) expressionProps.add(key);
    else expressionProps.delete(key);
  };
  const set = <K extends keyof typeof props>(key: K, value: (typeof props)[K] | undefined): void => {
    if (value !== undefined) props[key] = value;
  };
  const format = (source: string | undefined, property: string): string | undefined =>
    formatFormula(source, exportContext, [], `${section.id}.${property}`);
  if (section.visibleWhen !== undefined) {
    const condition = format(section.visibleWhen, "visibleWhen");
    if (condition !== undefined) props.displayCondition = condition;
  }
  if (section.validation !== undefined) {
    const condition = format(section.validation, "validation");
    if (condition !== undefined) props.validation = condition;
  }
  if (section.validationMessageExpression !== undefined) {
    const messageCondition = format(section.validationMessageExpression, "validationMessage");
    if (messageCondition !== undefined) {
      props.validationMessage = messageCondition;
      setExpressionProp("validationMessage", true);
    } else {
      set("validationMessage", section.validationMessage);
      setExpressionProp("validationMessage", false);
    }
  } else {
    set("validationMessage", section.validationMessage);
    setExpressionProp("validationMessage", false);
  }
  if (hadExpressionProps || expressionProps.size > 0) props.crownExpressionProps = [...expressionProps];
  else delete props.crownExpressionProps;
  return {
    name: section.title || section.id,
    ...(typeof sectionExt.id === "string" ? { id: sectionExt.id } : {}),
    ...(typeof sectionExt.url === "string" ? { url: sectionExt.url } : {}),
    props,
    fields: section.fields.map((field) => formFieldToAchieve(field, tree, parentKey, usedFormIds, exportContext)),
  };
}

export interface AchieveExportResult {
  tree: FormTree;
  issues: ConversionIssue[];
}

/** Convert a converted form back into an AchieveForms definition tree plus export issues. */
export function exportToAchieveTreeWithIssues(form: FormDefinition): AchieveExportResult {
  const safeFormId = toFieldIdentifier(form.id || form.name, "form");
  const achieveMeta = isRecord(form.metadata?.extensions?.achieve) ? form.metadata.extensions.achieve : {};
  const rawRootProps = isRecord(achieveMeta.props) ? cloneValue(achieveMeta.props) : {};
  const tokenPaths: Record<string, string> = {};
  if (isRecord(achieveMeta.tokenPaths)) {
    for (const [identifier, original] of Object.entries(achieveMeta.tokenPaths)) {
      if (typeof original === "string" && original !== "") tokenPaths[identifier] = original;
    }
  }
  const exportContext: ExportContext = {
    issues: [],
    tokenPaths,
    fieldPaths: collectFieldPaths(form),
  };
  const originalFormId =
    (form.metadata?.source?.formId && form.metadata.source.formId.trim() !== "" ? form.metadata.source.formId : undefined) ??
    (typeof rawRootProps.id === "string" && rawRootProps.id.trim() !== "" ? rawRootProps.id : undefined) ??
    `AF-Form-${safeFormId}`;
  const props: AchieveForm["props"] = {
    ...rawRootProps,
    id: originalFormId,
  } as AchieveForm["props"];
  const embeddedCaseAutomation = form.metadata?.extensions?.caseAutomation;
  if (isRecord(embeddedCaseAutomation)) {
    props.crownFormsCaseAutomation = cloneValue(embeddedCaseAutomation);
  }
  const embeddedPdfSummary = form.metadata?.extensions?.pdfSummary;
  if (isRecord(embeddedPdfSummary)) {
    props.crownFormsPdfSummary = cloneValue(embeddedPdfSummary);
  }
  const embeddedSurvey = form.metadata?.extensions?.survey;
  if (isRecord(embeddedSurvey)) {
    props.crownFormsSurvey = cloneValue(embeddedSurvey);
  }
  if (form.submission?.confirmationPage) {
    props.crownFormsConfirmationPage = cloneValue(form.submission.confirmationPage);
  }
  if (isRecord(form.metadata?.extensions?.achieveProcess)) {
    exportContext.issues.push({
      severity: "warning",
      code: "achieve-export-process-preserved",
      message:
        "Service Designer process/case constructs were converted to CrownForms sections, flow stages and case automation. AchieveForms export contains the form sections/fields only and stores the case automation in root props; use CrownForms to keep the full process flow.",
      path: "flow",
    });
  }

  const rawSubmission = isRecord(rawRootProps.submission) ? cloneValue(rawRootProps.submission) : undefined;
  let submission: Record<string, unknown> | undefined = rawSubmission;
  let hasSubmission = Boolean(rawSubmission);
  if (form.submission && !submission) {
    submission = {};
    hasSubmission = true;
  }
  if (submission && form.submission) {
    if (form.submission.message !== undefined) submission.message = form.submission.message;
    if (form.submission.continueLabel !== undefined) submission.continue = form.submission.continueLabel;
    if (form.submission.redirectUrl !== undefined) submission.redirect = form.submission.redirectUrl;
    if (form.submission.api !== undefined) submission.api = form.submission.api;
  }

  let save: unknown = rawRootProps.save !== undefined ? cloneValue(rawRootProps.save) : undefined;
  let savedFromFlow = false;
  let integrations: unknown = rawRootProps.integrations !== undefined ? cloneValue(rawRootProps.integrations) : undefined;
  const flowIntegrations: Record<string, unknown>[] = [];
  let flowHasIntegrations = false;
  for (const stage of form.flow?.stages ?? []) {
    if (stage.type === "parallel" || (stage.branches?.length ?? 0) > 0) {
      exportContext.issues.push({
        severity: "warning",
        code: "achieve-export-parallel-flow-unsupported",
        message: `Parallel branch stage "${stage.title || stage.id}" is not representable in AchieveForms; its branches were flattened in declaration order.`,
        path: `flow.stages.${stage.id}`,
      });
    }
    for (const action of stage.actions ?? []) {
      const config = isRecord(action.config) ? action.config : undefined;
      if (action.type === "save" || action.id === "achieve-save") {
        if (config) {
          save = { ...(isRecord(save) ? save : {}), ...cloneValue(config) };
          savedFromFlow = true;
        }
      } else if (action.type === "integration") {
        if (
          action.id === "achieve-api" ||
          (config && typeof config.api === "string" && Object.keys(config).length === 1)
        ) {
          if (config && typeof config.api === "string") {
            submission = submission ?? {};
            submission.api = config.api;
            hasSubmission = true;
          }
        } else {
          flowHasIntegrations = true;
          flowIntegrations.push(config ? cloneValue(config) : {});
        }
      } else if (action.type === "message") {
        if (config && typeof config.message === "string") {
          submission = submission ?? {};
          submission.message = config.message;
          hasSubmission = true;
        }
      } else if (action.type === "redirect") {
        const url = config?.url;
        if (typeof url === "string") {
          submission = submission ?? {};
          submission.redirect = url;
          hasSubmission = true;
        }
      }
    }
  }
  if (flowHasIntegrations) integrations = flowIntegrations;

  if (hasSubmission && submission) props.submission = submission as AchieveForm["props"]["submission"];
  if (savedFromFlow || rawRootProps.save !== undefined) props.save = save as Record<string, unknown>;
  if (flowHasIntegrations || rawRootProps.integrations !== undefined) {
    props.integrations = integrations as AchieveForm["props"]["integrations"];
  }

  const root: AchieveForm = {
    formName: form.title ?? form.name,
    formDescription: form.description ?? "",
    props,
    sections: [],
  };
  const tree: FormTree = { root, subforms: {} };
  const usedFormIds = new Set<string>();
  root.sections = form.sections.map((section) => sectionToAchieve(section, tree, safeFormId, usedFormIds, exportContext));
  return { tree, issues: exportContext.issues };
}

/** Convert a converted form back into an AchieveForms definition tree. */
export function exportToAchieveTree(form: FormDefinition): FormTree {
  const { tree, issues } = exportToAchieveTreeWithIssues(form);
  Object.defineProperty(tree, "issues", {
    value: issues,
    enumerable: false,
    configurable: true,
    writable: true,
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
