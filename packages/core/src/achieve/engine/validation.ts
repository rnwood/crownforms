import { compileExpression, evaluateNode, interpolateString, toComparableString } from "../expressions";
import { isEmptyValue } from "./choices";
import type { EngineHost } from "./host";
import { isValidDateInput, parseNonNegativeInt, propValueMode, regexFromMask, toFiniteNumber, type PropertyValueMode } from "./model";
import type { ChoiceView, FieldDescriptor, FieldView, ValidationError } from "./types";

export function evaluateSelectCondition(host: EngineHost, source: string, scope: string): boolean {
  const trimmed = source.trim();
  // AchieveForms select conditions look like `{'fieldName':['Option A','Option B']}`.
  const mapping = /^\{\s*(['"])([^'"]+)\1\s*:\s*\[([^\]]*)\]\s*\}$/.exec(trimmed);
  if (mapping) {
    const fieldName = mapping[2]!;
    const values = [...mapping[3]!.matchAll(/(['"])(.*?)\1/g)].map((match) => match[2]!);
    const current = host.resolveToken(fieldName, scope);
    const selected = Array.isArray(current) ? current.map(toComparableString) : [toComparableString(current)];
    if (values.length === 0) return selected.some((value) => value !== "");
    return values.some((value) => selected.includes(value));
  }
  return host.evaluate(trimmed, scope, true);
}

export function validateField(
  host: EngineHost,
  descriptor: FieldDescriptor,
  key: string,
  scope: string,
  value: unknown,
  required: boolean,
  choices: ChoiceView[],
): string | undefined {
  const field = descriptor.field;
  const props = field.props;
  const type = field.type;
  if (type === "autoLookup") return undefined;
  const interpolate = (template: string | null | undefined, fallback: string): string =>
    interpolateString(template && template.trim() ? template : fallback, (path) => host.resolveToken(path, scope));

  if (required && isEmptyValue(field, value)) {
    return interpolate(props.mandatoryMessage, "This field is required");
  }
  // Choice-count rules apply to optional fields too (for example "select at
  // least one" on a field that is not otherwise mandatory).
  if (type === "checkbox" || type === "select") {
    const count = Array.isArray(value) ? value.length : isEmptyValue(field, value) ? 0 : 1;
    const minChoices = parseNonNegativeInt(props.minimumChoices);
    const maxChoices = parseNonNegativeInt(props.maximumChoices);
    if (minChoices !== undefined && count < minChoices) {
      return interpolate(props.minimumChoicesMessage || "Select at least _min_value_ choices", "Select at least _min_value_ choices").replaceAll(
        "_min_value_",
        String(minChoices),
      );
    }
    if (maxChoices !== undefined && count > maxChoices) {
      return interpolate(props.maximumChoicesMessage || "Select no more than _max_value_ choices", "Select no more than _max_value_ choices").replaceAll(
        "_max_value_",
        String(maxChoices),
      );
    }
  }
  if (isEmptyValue(field, value)) {
    // Masks and length checks skip blank optional values.
    return undefined;
  }

  const text = toComparableString(value);

  // Length rules (text-like fields).
  if (["text", "textarea", "richText"].includes(type) || typeof props.minimumLength === "number" || typeof props.maximumLength === "number") {
    if (Array.isArray(value)) {
      // No length validation for arrays.
    } else {
      const min = parseNonNegativeInt(props.minimumLength);
      const max = parseNonNegativeInt(props.maximumLength);
      if (min !== undefined && min > 0 && text.length < min) {
        return interpolate(props.minimumLengthMessage || "Enter at least _min_length_ characters", "Enter at least _min_length_ characters").replaceAll(
          "_min_length_",
          String(min),
        ).replaceAll("_min_", String(min));
      }
      if (max !== undefined && max > 0 && text.length > max) {
        return interpolate(props.maximumLengthMessage || "Enter no more than _max_length_ characters", "Enter no more than _max_length_ characters").replaceAll(
          "_max_length_",
          String(max),
        ).replaceAll("_max_", String(max));
      }
    }
  }

  // Regex validation masks.
  const rawMask = props.validationMask === "_custom_regex_" ? props._custom_regex_ : props.validationMask;
  if (typeof rawMask === "string" && rawMask.trim() !== "") {
    const regex = regexFromMask(rawMask);
    if (regex) {
      if (!regex.test(text)) {
        const maskValue =
          props.validationMaskMessageValue && props.validationMaskMessageValue !== "Select..."
            ? props.validationMaskMessageValue
            : rawMask;
        const template = props.validationMaskMessage || "Please input text of the format: _validation_mask_";
        const message = interpolate(template, template).replaceAll("_validation_mask_", toComparableString(maskValue));
        return message;
      }
    } else {
      host.addDiagnostic({ code: "expression-error", fieldKey: descriptor.key, message: `Invalid validation mask "${rawMask}"` });
    }
  }

  // Numeric bounds.
  if (type === "number") {
    const numeric = typeof value === "number" ? value : toFiniteNumber(value);
    if (numeric !== null) {
      const minMode = propValueMode(props, "minimumValue");
      const maxMode = propValueMode(props, "maximumValue");
      const min = evaluateBound(host, props.minimumValue, scope, minMode);
      const max = evaluateBound(host, props.maximumValue, scope, maxMode);
      if (min !== undefined && numeric < min) {
        return interpolate(props.minimumValueMessage || "The value must be _min_value_ or more", "The value must be _min_value_ or more").replaceAll(
          "_min_value_",
          toComparableString(evaluatedBoundLabel(host, props.minimumValue, scope, minMode)),
        );
      }
      if (max !== undefined && numeric > max) {
        return interpolate(props.maximumValueMessage || "The value must be _max_value_ or less", "The value must be _max_value_ or less").replaceAll(
          "_max_value_",
          toComparableString(evaluatedBoundLabel(host, props.maximumValue, scope, maxMode)),
        );
      }
    }
  }

  // Date and time bounds.
  if (type === "date" || type === "datetime") {
    if (!isValidDateInput(text, type)) {
      return interpolate(
        props.dateFormatMessage || (type === "datetime" ? "Enter a valid date and time" : "Enter a valid date"),
        type === "datetime" ? "Enter a valid date and time" : "Enter a valid date",
      );
    }
    const comparable = comparableDate(value, type);
    const minMode = propValueMode(props, "minimumValue");
    const maxMode = propValueMode(props, "maximumValue");
    const min = evaluateComparableBound(host, props.minimumValue, scope, type, minMode);
    const max = evaluateComparableBound(host, props.maximumValue, scope, type, maxMode);
    if (comparable !== null) {
      if (min !== null && comparable < min) {
        return interpolate(
          props.minimumValueMessage || "Enter a date on or after _min_value_",
          "Enter a date on or after _min_value_",
        ).replaceAll("_min_value_", toComparableString(evaluatedBoundLabel(host, props.minimumValue, scope, minMode)));
      }
      if (max !== null && comparable > max) {
        return interpolate(
          props.maximumValueMessage || "Enter a date on or before _max_value_",
          "Enter a date on or before _max_value_",
        ).replaceAll("_max_value_", toComparableString(evaluatedBoundLabel(host, props.maximumValue, scope, maxMode)));
      }
    }
  }
  if (type === "time") {
    const timeMatch = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text);
    const validTime =
      timeMatch !== null && Number(timeMatch[1]) <= 23 && Number(timeMatch[2]) <= 59 && Number(timeMatch[3] ?? 0) <= 59;
    if (!validTime) {
      return interpolate(props.timeFormatMessage || "Enter a valid time", "Enter a valid time");
    }
  }

  // Upload rules.
  if (type === "upload") {
    const files = Array.isArray(value) ? value : [];
    const maxCount = parseNonNegativeInt(props.maximumNumberOfFiles);
    if (maxCount !== undefined && files.length > maxCount) {
      return interpolate(props.maximumNumberOfFilesMessage || "You can upload a maximum of _max_files_ files", "You can upload a maximum of _max_files_ files").replaceAll(
        "_max_files_",
        String(maxCount),
      );
    }
    // AchieveForms stores maximumFileSize in KB (for example "10240" = 10 MB).
    const maxSizeKb = parseNonNegativeInt(props.maximumFileSize);
    if (maxSizeKb !== undefined && maxSizeKb > 0) {
      const maxSizeBytes = maxSizeKb * 1024;
      const maxSizeMb = maxSizeKb / 1024;
      for (const file of files) {
        const size = (file as { size?: unknown })?.size;
        if (typeof size === "number" && size > maxSizeBytes) {
          return interpolate(
            props.maximumFileSizeMessage || "Each file must be smaller than _max_size_ MB",
            "Each file must be smaller than _max_size_ MB",
          ).replaceAll("_max_size_", String(maxSizeMb));
        }
      }
    }
    // fileType entries may themselves contain comma/whitespace separated lists,
    // for example [".doc, .docx", ".jpeg, .jpg, .jpe", ".pdf"].
    const extensions = (Array.isArray(props.fileType) ? props.fileType : [])
      .flatMap((entry) => String(entry).split(/[,\s]+/))
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean)
      .map((entry) => (entry.startsWith(".") ? entry : `.${entry}`));
    if (extensions.length > 0) {
      for (const file of files) {
        const name = (file as { name?: unknown })?.name;
        if (typeof name === "string") {
          const leaf = name.toLowerCase();
          const accepted = extensions.some((extension) => leaf.endsWith(extension));
          if (!accepted) {
            return interpolate(props.fileTypeMessage || "The selected file must be a _file_type_", "The selected file must be a _file_type_").replaceAll(
              "_file_type_",
              extensions.join(", "),
            );
          }
        }
      }
    }
  }

  // Custom validation expression: the field is valid when the expression is true.
  if (typeof props.validationCondition === "string" && props.validationCondition.trim() !== "") {
    host.warnExpression(props.validationCondition, descriptor.key);
    if (!host.evaluate(props.validationCondition, scope, true)) {
      return interpolate(props.validationConditionMessage || "This field is invalid", "This field is invalid");
    }
  }

  return undefined;
}

export function evaluateBound(host: EngineHost, value: unknown, scope: string, mode: PropertyValueMode = "legacy"): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  const evaluate = mode === "expression" || (mode === "legacy" && host.looksLikeExpression(trimmed));
  if (evaluate) {
    const compiled = compileExpression(trimmed);
    if (compiled.ast) {
      try {
        const evaluated = evaluateNode(compiled.ast, host.expressionContext(scope));
        const numeric = toFiniteNumber(evaluated);
        if (numeric !== null) return numeric;
      } catch {
        // fall through to literal parsing for legacy values
      }
    }
    if (mode === "expression") return undefined;
  }
  return toFiniteNumber(trimmed) ?? undefined;
}

export function comparableDate(value: unknown, type: string): number | null {
  const text = toComparableString(value).trim();
  if (!text) return null;
  if (type === "datetime") {
    const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(text);
    if (match) return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6] ?? 0));
    return null;
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const uk = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (uk) return Date.UTC(Number(uk[3]), Number(uk[2]) - 1, Number(uk[1]));
  return null;
}

export function evaluateComparableBound(
  host: EngineHost,
  value: unknown,
  scope: string,
  type: string,
  mode: PropertyValueMode = "legacy",
): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") return comparableDate(value, type);
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const evaluate = mode === "expression" || (mode === "legacy" && (trimmed.includes("{") || trimmed.includes("(")));
  if (evaluate) {
    const compiled = compileExpression(trimmed);
    if (compiled.ast) {
      try {
        const evaluated = evaluateNode(compiled.ast, host.expressionContext(scope));
        const comparable = comparableDate(evaluated, type);
        if (comparable !== null) return comparable;
      } catch {
        // fall through to literal parsing for legacy values
      }
    }
    if (mode === "expression") return null;
  }
  return comparableDate(trimmed, type);
}

export function evaluatedBoundLabel(
  host: EngineHost,
  value: unknown,
  scope: string,
  mode: PropertyValueMode = "legacy",
): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  const evaluate = mode === "expression" || (mode === "legacy" && (trimmed.includes("{") || trimmed.includes("(")));
  if (evaluate) {
    const compiled = compileExpression(trimmed);
    if (compiled.ast) {
      try {
        return evaluateNode(compiled.ast, host.expressionContext(scope));
      } catch {
        return value;
      }
    }
  }
  return value;
}

export function validateAll(host: EngineHost): ValidationError[] {
  host.submitAttempted = true;
  host.validationActive = true;
  host.rebuild(false);
  return host.snapshot.errorList;
}

export function validateSection(host: EngineHost, sectionKey: string): ValidationError[] {
  const section = host.snapshot.sections.find((candidate) => candidate.key === sectionKey);
  if (!section) return [];
  host.touched.add(section.key);
  const markFields = (fields: FieldView[]): void => {
    for (const field of fields) {
      host.touched.add(field.key);
      if (field.instances) {
        for (const instance of field.instances) {
          for (const childSection of instance.sections) {
            host.touched.add(childSection.key);
            markFields(childSection.fields);
          }
        }
      }
    }
  };
  markFields(section.fields);
  host.rebuild(false);
  return host.snapshot.errorList.filter((error) => error.topSectionKey === sectionKey);
}

export function clearValidation(host: EngineHost): void {
  host.submitAttempted = false;
  host.validationActive = false;
  host.touched.clear();
  host.rebuild(false);
}

export function errorsForSection(host: EngineHost, sectionKey: string): ValidationError[] {
  return host.snapshot.errorList.filter((error) => error.topSectionKey === sectionKey);
}
