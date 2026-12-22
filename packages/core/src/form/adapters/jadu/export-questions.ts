import type { ConversionIssue, FormField } from "../../model/types";
import {
  asRecord,
  COMPONENT_PATHS,
  COMPONENT_PREFIX,
  EMAIL_PATTERN,
  PHONE_PATTERN,
  jaduExtension,
  type JaduQuestionOut,
  type JaduSettingOut,
} from "./export-model";

/* -------------------------------------------------------------------------- */
/* Form fields → Jadu questions/components                                    */
/* -------------------------------------------------------------------------- */

export function buildJaduQuestion(field: FormField, rawName: string, path: string, issues: ConversionIssue[]): JaduQuestionOut {
    const extJadu = jaduExtension(field);
    let component: string;
    let rawGuid: string | undefined;
    let degraded: string | undefined;
    switch (field.type) {
      case "text":
        component = "TextField";
        break;
      case "textarea":
        component = "TextArea";
        break;
      case "number":
        component = "TextField";
        degraded = "number";
        break;
      case "date":
        component = "Date";
        break;
      case "datetime":
        component = "Date";
        degraded = "datetime";
        break;
      case "time":
        component = "TextField";
        degraded = "time";
        break;
      case "radio":
        component = "RadioButtons";
        break;
      case "checkboxes":
        component = "Checkboxes";
        break;
      case "checkbox":
        component = "Checkboxes";
        degraded = "checkbox";
        break;
      case "select":
        component = "Dropdown";
        break;
      case "file":
        component = "FileUpload";
        break;
      case "hidden":
        component = "HiddenField";
        break;
      case "html":
      case "static":
        component = "TextBlock";
        break;
      case "heading":
        component = "TextBlock";
        degraded = "heading";
        break;
      case "richText":
        component = "TextArea";
        degraded = "richText";
        break;
      case "calculated":
        component = "HiddenField";
        break;
      case "map":
        component = "Location";
        break;
      case "lookup":
      case "unknown":
      default:
        component = typeof extJadu.component === "string" && extJadu.component ? extJadu.component : "Unknown";
        rawGuid = typeof extJadu.componentGUID === "string" && extJadu.componentGUID ? extJadu.componentGUID : "UnknownComponent";
        if (field.type === "lookup") degraded = "lookup";
        break;
    }
    if (degraded) {
      issues.push({
        severity: "warning",
        code: "jadu-export-field-type-degraded",
        message: `Field "${field.key}" of type "${degraded}" has no native Jadu component mapping and was exported as "${component}".`,
        path,
      });
    }
    const componentGUID = rawGuid ?? COMPONENT_PATHS[component] ?? `${COMPONENT_PREFIX}\\${component}\\${component}Component`;
    const settings: JaduSettingOut[] = [];
    const settingNames = new Set<string>();
    const addSetting = (name: string, value: unknown): void => {
      if (value === undefined || value === null || settingNames.has(name)) return;
      settingNames.add(name);
      if (typeof value === "boolean" || typeof value === "number") {
        settings.push({ name, value: String(value) });
      } else {
        settings.push({ name, value });
      }
    };

    // Component-specific content/choices.
    if (component === "TextBlock") {
      addSetting("value", field.content ?? field.description ?? "");
    }
    const choiceField = field.type === "radio" || field.type === "checkboxes" || field.type === "select" || field.type === "checkbox";
    if (choiceField) {
      let options = field.options ?? [];
      if (field.type === "checkbox" && options.length === 0) {
        const ticked = typeof extJadu.tickedValue === "string" && extJadu.tickedValue ? extJadu.tickedValue : "true";
        options = [{ value: ticked, label: field.label || "Yes" }];
      }
      if (options.length > 0) {
        addSetting(
          "answers",
          JSON.stringify(
            options.map((option) => ({
              value: String(option.value),
              text: option.label,
              data: "",
              internal: false,
            })),
          ),
        );
      }
      if ((field.type === "select" || field.type === "radio") && field.selectLabel) addSetting("empty_option", field.selectLabel);
      if (options.some((option) => option.disabled)) {
        issues.push({
          severity: "warning",
          code: "jadu-export-choice-disabled-unsupported",
          message: `Disabled choices on "${field.key}" are not represented in Jadu answer settings and were exported as enabled.`,
          path,
        });
      }
    }

    // Validation settings.
    const validation = field.validation;
    const extValidationCode = typeof extJadu.validationCode === "string" ? extJadu.validationCode : undefined;
    let validationEmitted = false;
    if (validation?.pattern) {
      const flags = (validation.patternFlags ?? "").replace(/[gy]/g, "");
      if (!flags && validation.pattern === EMAIL_PATTERN) {
        addSetting("validation", "4");
        validationEmitted = true;
        if (validation.patternMessage && validation.patternMessage !== "Enter a valid email address") addSetting("validation_message", validation.patternMessage);
      } else if (!flags && validation.pattern === PHONE_PATTERN) {
        addSetting("validation", "7");
        validationEmitted = true;
        if (validation.patternMessage && validation.patternMessage !== "Enter a valid phone number") addSetting("validation_message", validation.patternMessage);
      } else {
        issues.push({
          severity: "warning",
          code: "jadu-export-validation-unsupported",
          message: `Regex validation on "${field.key}" is not representable as a Jadu validation code and was dropped.`,
          path,
        });
      }
    } else if (extValidationCode) {
      addSetting("validation", extValidationCode);
      validationEmitted = true;
      if (validation?.patternMessage) addSetting("validation_message", validation.patternMessage);
    }
    if (validation?.maxLength !== undefined && validation.maxLength > 0) {
      addSetting("answer_length", validation.maxLength);
      if (validation.maxLengthMessage) addSetting("answer_length_message", validation.maxLengthMessage);
    }
    if (validation?.minLength !== undefined) {
      issues.push({
        severity: "warning",
        code: "jadu-export-validation-unsupported",
        message: `Minimum length on "${field.key}" is not representable in Jadu validation settings and was dropped.`,
        path,
      });
    }
    if (validation && (validation.min !== undefined || validation.max !== undefined)) {
      if (field.type === "date" && validation.min !== undefined && validation.max !== undefined) {
        addSetting("accept_only_dates_in_range", true);
        addSetting("accept_only_dates_in_range_start", String(validation.min));
        addSetting("accept_only_dates_in_range_end", String(validation.max));
      } else {
        issues.push({
          severity: "warning",
          code: "jadu-export-validation-unsupported",
          message: `Range validation on "${field.key}" is not representable in Jadu validation settings and was dropped.`,
          path,
        });
      }
    }
    if (validation?.minSelected !== undefined || validation?.maxSelected !== undefined) {
      issues.push({
        severity: "warning",
        code: "jadu-export-validation-unsupported",
        message: `Selection count validation on "${field.key}" is not representable in Jadu validation settings and was dropped.`,
        path,
      });
    }
    if (validation?.custom) {
      issues.push({
        severity: "warning",
        code: "jadu-export-validation-unsupported",
        message: `Custom validation expression on "${field.key}" is not representable in Jadu validation settings and was dropped.`,
        path,
      });
    }
    if (validation?.maxFiles !== undefined && validation.maxFiles > 0) addSetting("restrict-number-count", validation.maxFiles);
    if (validation?.accept?.length) addSetting("restrict-types", validation.accept.join(","));
    if (validation && (validation.maxFileSizeMb !== undefined || validation.fileTypeMessage || validation.maxFilesMessage)) {
      issues.push({
        severity: "warning",
        code: "jadu-export-validation-unsupported",
        message: `Some file validation settings on "${field.key}" are not representable in Jadu and were dropped.`,
        path,
      });
    }
    if (field.type === "date" && extJadu.dateRestriction === "past") addSetting("accept_only_past_dates", true);

    // Basic question settings.
    if (field.required === true) {
      addSetting("required", true);
      if (field.requiredMessage) addSetting("required_message", field.requiredMessage);
    }
    if (field.hint) addSetting("help", field.hint);
    if (field.placeholder) addSetting("placeholder", field.placeholder);
    if (field.layout?.rows !== undefined) addSetting("rows", field.layout.rows);
    if (field.layout?.columns !== undefined) addSetting("cols", field.layout.columns);
    if (field.layout?.labelPosition === "hidden") addSetting("hide_label", true);
    if (field.readOnly === true) addSetting("readonly", true);
    if (field.defaultValue !== undefined && field.defaultValue !== null && field.defaultValue !== "") {
      const stored =
        typeof field.defaultValue === "string" || typeof field.defaultValue === "number" || typeof field.defaultValue === "boolean"
          ? String(field.defaultValue)
          : JSON.stringify(field.defaultValue);
      addSetting("default_value", stored);
      if (field.type === "hidden") addSetting("value", stored);
    }
    if (extJadu.internalOnly === true) addSetting("internal_only", true);
    if (extJadu.publicOnly === true) addSetting("public_only", true);
    if (typeof extJadu.inputPurpose === "string" && extJadu.inputPurpose) addSetting("input_purpose", extJadu.inputPurpose);

    // Preserve unknown component settings captured on import.
    const extSettings = asRecord(extJadu.settings);
    if (extSettings) {
      for (const [key, value] of Object.entries(extSettings)) addSetting(key, value);
    }
    void validationEmitted;

    return {
      componentGUID,
      settings,
      name: rawName,
      title: field.label ?? "",
      discr: "question",
    };
}
