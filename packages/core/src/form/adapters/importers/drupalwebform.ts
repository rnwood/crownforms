import { parse as parseYaml } from "yaml";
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

const DRUPAL_CONTAINER_TYPES = new Set([
  "container",
  "fieldset",
  "details",
  "webform_section",
  "webform_flexbox",
]);
const DRUPAL_SKIP_TYPES = new Set(["webform_actions", "actions", "captcha", "recaptcha", "webform_captcha"]);

function drupalRootFrom(input: unknown): Record<string, unknown> | undefined {
  if (isRecord(input)) {
    if (isRecord(input.drupal_webform)) return input.drupal_webform;
    return input;
  }
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed || trimmed.startsWith("<") || trimmed.startsWith("{") || trimmed.startsWith("[")) return undefined;
    try {
      const parsed = parseYaml(input) as unknown;
      return isRecord(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function drupalElements(value: unknown): Record<string, unknown> | undefined {
  if (isRecord(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    try {
      const parsed = parseYaml(value) as unknown;
      return isRecord(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function looksLikeDrupalElementMap(elements: unknown): boolean {
  const map = drupalElements(elements);
  if (!map) return false;
  return Object.values(map).some(
    (element) =>
      isRecord(element) &&
      (typeof element["#type"] === "string" ||
        typeof element["#title"] === "string" ||
        element["#type"] !== undefined),
  );
}

function drupalRootLooksValid(root: Record<string, unknown>): boolean {
  if (!("elements" in root)) return false;
  if (Array.isArray(root.elements)) return false;
  const hasElements = looksLikeDrupalElementMap(root.elements);
  const hasDrupalKeys =
    typeof root.id === "string" ||
    typeof root.title === "string" ||
    typeof root.langcode === "string" ||
    typeof root.category === "string" ||
    typeof root.status === "string" ||
    root.handlers !== undefined ||
    root.settings !== undefined ||
    root.dependencies !== undefined;
  return hasElements && hasDrupalKeys;
}

/** Looks like a Drupal Webform config export (YAML or already parsed object). */
export function looksLikeDrupalWebform(value: unknown): boolean {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || trimmed.startsWith("<") || trimmed.startsWith("{") || trimmed.startsWith("[")) return false;
    if (!trimmed.includes("#type") || !trimmed.includes("elements")) return false;
  }
  const root = drupalRootFrom(value);
  return root ? drupalRootLooksValid(root) : false;
}

function mapDrupalType(typeRaw: string): FormField["type"] {
  const type = typeRaw.trim().toLowerCase();
  switch (type) {
    case "textfield":
    case "text":
    case "string":
    case "color":
      return "text";
    case "email":
    case "confirm_email":
      return "email";
    case "tel":
    case "telephone":
    case "phone":
      return "phone";
    case "textarea":
      return "textarea";
    case "number":
    case "integer":
    case "decimal":
    case "float":
      return "number";
    case "range":
      return "range";
    case "url":
    case "link":
      return "url";
    case "password":
      return "password";
    case "date":
      return "date";
    case "datetime":
    case "datelist":
      return "datetime";
    case "time":
    case "webform_time":
      return "time";
    case "select":
    case "webform_select_other":
      return "select";
    case "radios":
    case "webform_radios_other":
      return "radio";
    case "checkboxes":
    case "webform_checkboxes_other":
      return "checkboxes";
    case "checkbox":
    case "toggle":
    case "switch":
    case "webform_terms_of_service":
      return "checkbox";
    case "hidden":
    case "value":
      return "hidden";
    case "managed_file":
    case "document_file":
    case "file":
    case "webform_document_file":
    case "webform_audio_file":
    case "webform_video_file":
      return "file";
    case "image_file":
    case "webform_image_file":
      return "image";
    case "signature":
    case "webform_signature":
      return "signature";
    case "address":
      return "address";
    case "rating":
    case "webform_rating":
      return "rating";
    case "geolocation":
    case "webform_map":
      return "map";
    case "webform_rich_text":
    case "rich_text":
      return "richText";
    case "markup":
    case "processed_text":
    case "webform_message":
    case "webform_more":
      return "html";
    case "item":
      return "static";
    case "webform_heading":
    case "heading":
      return "heading";
    case "webform_computed_twig":
    case "webform_computed":
    case "computed":
      return "hidden";
    default:
      return "unknown";
  }
}

function drupalOptionLabel(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  if (isRecord(value) && typeof value.label === "string") return value.label;
  return "";
}

function drupalChoices(
  raw: unknown,
  ctx: ImporterContext,
  path: string,
): { choices: FormChoice[]; placeholder?: string } {
  const choices: FormChoice[] = [];
  let placeholder: string | undefined;
  const addOption = (value: string, labelValue: unknown, group?: string): void => {
    const label = drupalOptionLabel(labelValue);
    if (value === "" && !group) {
      if (label) placeholder = label;
      return;
    }
    const trimmedValue = value.trim();
    const trimmedLabel = label.trim();
    if (!trimmedValue && !trimmedLabel) return;
    choices.push({
      label: trimmedLabel || trimmedValue,
      value: trimmedValue || trimmedLabel,
      ...(group ? { fields: { group } } : {}),
    });
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isRecord(item)) continue;
      const value = text(item.value ?? item.key ?? item.id ?? item.label ?? item.text);
      const label = item.label ?? item.text ?? item.title ?? item.value ?? value;
      addOption(value, label);
    }
    return { choices, ...(placeholder ? { placeholder } : {}) };
  }
  if (!isRecord(raw)) {
    if (raw !== undefined && raw !== null && raw !== "") {
      importerIssue(ctx, "drupalwebform-options-unparsed", "Webform #options could not be parsed.", path);
    }
    return { choices };
  }
  for (const [key, value] of Object.entries(raw)) {
    if (isRecord(value) || Array.isArray(value)) {
      const children: Array<readonly [string, unknown]> = isRecord(value)
        ? Object.entries(value)
        : value.map((item) => [text(asRecord(item).value), item] as const);
      if (isRecord(value)) {
        importerIssue(
          ctx,
          "drupalwebform-optgroup-flattened",
          `Nested option group "${key}" was flattened into choices; group name preserved on each choice.`,
          path,
        );
      }
      for (const [childKey, childValue] of children) addOption(childKey, childValue, key);
      continue;
    }
    addOption(key, value);
  }
  return { choices, ...(placeholder ? { placeholder } : {}) };
}

function drupalLiteral(value: unknown): string {
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null || value === undefined) return "null";
  return JSON.stringify(String(value));
}

function drupalConditionOperator(fieldKey: string, operator: string, value: unknown): string | undefined {
  switch (operator) {
    case "value":
      return `${fieldKey} == ${drupalLiteral(value)}`;
    case "!value":
      return `${fieldKey} != ${drupalLiteral(value)}`;
    case "checked":
      return value === false ? `not (${fieldKey} == true)` : `${fieldKey} == true`;
    case "unchecked":
      return `${fieldKey} != true`;
    case "filled":
      return value === false ? `empty(${fieldKey})` : `notEmpty(${fieldKey})`;
    case "unfilled":
      return `empty(${fieldKey})`;
    case "empty":
      return value === false ? `notEmpty(${fieldKey})` : `empty(${fieldKey})`;
    case "!empty":
      return `notEmpty(${fieldKey})`;
    default:
      return undefined;
  }
}

function drupalStatesExpression(
  raw: unknown,
  keyBySource: Map<string, string>,
  ctx: ImporterContext,
  path: string,
): string | undefined {
  if (!isRecord(raw)) return undefined;
  const translateCondition = (selector: string, constraints: unknown): string | undefined => {
    const match = /\[name=["']?([^"'\]\\]+)["']?\]/.exec(selector);
    const sourceName = match?.[1]?.trim();
    if (!sourceName) return undefined;
    const fieldKey = keyBySource.get(sourceName);
    if (!fieldKey) return undefined;
    const conditionRecord = isRecord(constraints) ? constraints : { value: constraints };
    const parts: string[] = [];
    for (const [operator, value] of Object.entries(conditionRecord)) {
      const translated = drupalConditionOperator(fieldKey, operator, value);
      if (!translated) return undefined;
      parts.push(translated);
    }
    return parts.length > 0 ? parts.join(" and ") : undefined;
  };
  const translateState = (stateValue: unknown): string | undefined => {
    if (isRecord(stateValue)) {
      const parts: string[] = [];
      for (const [selector, constraints] of Object.entries(stateValue)) {
        const translated = translateCondition(selector, constraints);
        if (!translated) return undefined;
        parts.push(translated);
      }
      return parts.length > 0 ? parts.join(" and ") : undefined;
    }
    if (Array.isArray(stateValue)) {
      const parts: string[] = [];
      for (const item of stateValue) {
        const part = translateState(item);
        if (!part) return undefined;
        parts.push(part);
      }
      return parts.length > 0 ? parts.join(" and ") : undefined;
    }
    return undefined;
  };
  const visible = translateState(raw.visible);
  if (visible) return visible;
  const invisible = translateState(raw.invisible);
  if (invisible) return `not (${invisible})`;
  importerIssue(
    ctx,
    "drupalwebform-states-preserved",
    "Drupal Webform #states conditions were preserved in extensions but could not be translated safely.",
    path,
  );
  return undefined;
}

function drupalStatesRequired(raw: unknown, keyBySource: Map<string, string>): string | undefined {
  if (!isRecord(raw)) return undefined;
  const translate = (stateValue: unknown): string | undefined => {
    if (isRecord(stateValue)) {
      const parts: string[] = [];
      for (const [selector, constraints] of Object.entries(stateValue)) {
        const match = /\[name=["']?([^"'\]\\]+)["']?\]/.exec(selector);
        const fieldKey = match ? keyBySource.get(match[1]!.trim()) : undefined;
        if (!fieldKey) return undefined;
        const record = isRecord(constraints) ? constraints : { value: constraints };
        for (const [operator, value] of Object.entries(record)) {
          const translated = drupalConditionOperator(fieldKey, operator, value);
          if (!translated) return undefined;
          parts.push(translated);
        }
      }
      return parts.length > 0 ? parts.join(" and ") : undefined;
    }
    if (Array.isArray(stateValue)) {
      const parts = stateValue.map(translate);
      return parts.every(Boolean) ? parts.join(" and ") : undefined;
    }
    return undefined;
  };
  return translate(raw.required) ?? translate(raw["!required"]);
}

function mapDrupalField(
  sourceKey: string,
  rawValue: unknown,
  ctx: ImporterContext,
  usedKeys: Set<string>,
  path: string,
  options: { nested?: boolean } = {},
): FormField | null {
  const raw = isRecord(rawValue) ? rawValue : {};
  const typeRaw = text(raw["#type"]).toLowerCase();
  if (DRUPAL_SKIP_TYPES.has(typeRaw)) {
    if (typeRaw.includes("captcha")) {
      importerIssue(
        ctx,
        "drupalwebform-captcha-skipped",
        `Drupal CAPTCHA element "${sourceKey}" was skipped; configure host CAPTCHA protection instead.`,
        path,
      );
    }
    return null;
  }
  const key = makeFieldKey(sourceKey, usedKeys, "field");
  const title = text(raw["#title"]) || sourceKey;
  const description = text(raw["#description"]) || text(raw["#help"]);
  const vendorPreserve = (field: FormField, extra: Record<string, unknown> = {}): void => {
    field.extensions = {
      ...(field.extensions ?? {}),
      drupalWebform: {
        sourceKey,
        elementType: typeRaw,
        raw,
        ...extra,
      },
    };
  };

  // Composite containers.
  if (DRUPAL_CONTAINER_TYPES.has(typeRaw) || typeRaw === "webform_custom_composite" || typeRaw === "webform_table") {
    const composite = typeRaw === "webform_custom_composite";
    const children: FormField[] = [];
    for (const [childKey, childValue] of Object.entries(raw)) {
      if (childKey.startsWith("#")) continue;
      if (!isRecord(childValue)) continue;
      const child = mapDrupalField(childKey, childValue, ctx, usedKeys, `${path}.${childKey}`, { nested: true });
      if (child) children.push(child);
    }
    const field = baseField(key, composite ? "repeater" : "group", title, {
      ...(description ? { hint: description } : {}),
      ...(children.length > 0 ? { children } : {}),
      extensions: { drupalWebform: { sourceKey, elementType: typeRaw, raw } },
    });
    if (composite) {
      const min = finiteNumber(raw["#min_items"] ?? raw["#min_items_count"]);
      const max = finiteNumber(raw["#max_items"] ?? raw["#max_items_count"]);
      if (min !== undefined) field.minItems = Math.max(0, Math.floor(min));
      if (max !== undefined) field.maxItems = Math.max(1, Math.floor(max));
      importerIssue(
        ctx,
        "drupalwebform-composite-approximated",
        `Drupal webform_custom_composite "${title}" was mapped to a repeater; child elements were preserved.`,
        path,
      );
    }
    return field;
  }

  const mappedType = mapDrupalType(typeRaw);
  const field = baseField(key, mappedType, title, {
    extensions: { drupalWebform: { sourceKey, elementType: typeRaw, raw } },
  });

  if (mappedType === "html" || mappedType === "static") {
    const content =
      text(raw["#markup"]) ||
      text(raw["#value"]) ||
      text(raw["#text"]) ||
      text(raw["#title"]) ||
      description;
    field.content = content;
    if (mappedType === "static") {
      field.label = text(raw["#title"]) || "";
      if (description) field.description = description;
    } else {
      field.label = "";
    }
    return field;
  }
  if (mappedType === "heading") {
    field.label = title;
    return field;
  }
  if (mappedType === "hidden" && ["webform_computed_twig", "webform_computed", "computed"].includes(typeRaw)) {
    importerIssue(
      ctx,
      "drupalwebform-computed-preserved",
      `Drupal computed element "${title}" was preserved as a hidden field; translate Twig/computed logic to a Crown Expression or host calculation.`,
      path,
    );
  }
  if (mappedType === "unknown") {
    importerIssue(
      ctx,
      "drupalwebform-field-unsupported",
      `Drupal Webform element type "${typeRaw || "unknown"}" ("${title}") is not supported natively and was preserved as an unknown field.`,
      path,
    );
    field.label = title || sourceKey;
    return field;
  }

  if (description) field.hint = description;
  if (text(raw["#placeholder"])) field.placeholder = text(raw["#placeholder"]);
  if (text(raw["#field_prefix"])) field.prefix = text(raw["#field_prefix"]);
  if (text(raw["#field_suffix"])) field.suffix = text(raw["#field_suffix"]);
  if (bool(raw["#required"])) field.required = true;
  if (text(raw["#required_error"])) field.requiredMessage = text(raw["#required_error"]);
  if (bool(raw["#readonly"]) || bool(raw["#disabled"])) field.readOnly = true;
  const defaultSource = raw["#default_value"] ?? (mappedType === "hidden" ? raw["#value"] : undefined);
  if (defaultSource !== undefined) {
    const defaultValue = defaultSource;
    if (Array.isArray(defaultValue)) {
      field.defaultValue = mappedType === "checkbox" ? defaultValue[0] ?? true : defaultValue;
    } else if (typeof defaultValue === "string" || typeof defaultValue === "number" || typeof defaultValue === "boolean") {
      field.defaultValue = defaultValue;
    } else if (isRecord(defaultValue)) {
      field.defaultValue = defaultValue;
    }
  }
  if (text(raw["#prefix"])) field.prefix = text(raw["#prefix"]);
  if (text(raw["#suffix"])) field.suffix = text(raw["#suffix"]);

  // Date/time hints.
  if (mappedType === "date") {
    const format = text(raw["#date_date_format"] ?? raw["#format"]);
    if (format) field.dateFormat = format;
  }
  if (mappedType === "time" || mappedType === "datetime") {
    const format = text(raw["#time_format"]);
    if (format) field.timeFormat = format;
  }

  // Validation.
  const validation: NonNullable<FormField["validation"]> = {};
  const minLength = finiteNumber(raw["#minlength"]);
  const maxLength = finiteNumber(raw["#maxlength"]);
  const min = finiteNumber(raw["#min"]);
  const max = finiteNumber(raw["#max"]);
  const step = finiteNumber(raw["#step"]);
  if (minLength !== undefined) validation.minLength = Math.max(0, Math.floor(minLength));
  if (maxLength !== undefined) validation.maxLength = Math.max(0, Math.floor(maxLength));
  if (min !== undefined) validation.min = min;
  if (max !== undefined) validation.max = max;
  if (text(raw["#min_error"])) validation.minMessage = text(raw["#min_error"]);
  if (text(raw["#max_error"])) validation.maxMessage = text(raw["#max_error"]);
  if (text(raw["#pattern"])) validation.pattern = text(raw["#pattern"]);
  if (text(raw["#pattern_error"])) validation.patternMessage = text(raw["#pattern_error"]);
  if (Object.keys(validation).length > 0) field.validation = validation;

  if (mappedType === "range") {
    field.range = {
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(step !== undefined ? { step } : {}),
    };
  }
  if (mappedType === "number") field.multiple = false;
  if (mappedType === "rating") {
    field.rating = {
      min: 1,
      max: max !== undefined ? Math.max(1, Math.floor(max)) : 5,
      icon: "star",
    };
  }
  if (mappedType === "richText") field.richText = { editor: "plain" };

  // Choices and multiple/other flags.
  if (["select", "radio", "checkboxes", "ranking"].includes(mappedType)) {
    const parsedChoices = drupalChoices(raw["#options"], ctx, `${path}.#options`);
    if (parsedChoices.choices.length > 0) field.options = parsedChoices.choices;
    if (parsedChoices.placeholder && !field.placeholder) field.placeholder = parsedChoices.placeholder;
    if (mappedType === "checkboxes" || bool(raw["#multiple"])) field.multiple = true;
    if (typeRaw.endsWith("_other")) {
      field.allowOther = true;
      const otherLabel = text(raw["#other_label"] ?? raw["#other__title"]);
      if (otherLabel) field.otherLabel = otherLabel;
    }
    if (raw["#multiple"] !== undefined && mappedType !== "checkboxes") field.multiple = bool(raw["#multiple"]);
  }
  if (mappedType === "checkbox" && raw["#return_value"] !== undefined && bool(raw["#multiple"])) {
    field.multiple = true;
  }
  if (mappedType === "checkbox") {
    const fieldExtensions = field.extensions?.drupalWebform as Record<string, unknown> | undefined;
    if (fieldExtensions) {
      field.extensions = {
        ...(field.extensions ?? {}),
        drupalWebform: { ...fieldExtensions, returnValue: raw["#return_value"] ?? true },
      };
    }
  }

  // Files/images.
  if (mappedType === "file" || mappedType === "image") {
    if (bool(raw["#multiple"]) || /multiple/i.test(text(raw["#upload_validators"]))) field.multiple = true;
    if (mappedType === "image") field.image = { multiple: field.multiple === true };
    const accept = raw["#upload_validators"] ?? raw["#accept"];
    if (typeof accept === "string" && accept.trim()) {
      const extensions = accept
        .split(/[\s,]+/)
        .map((item) => item.trim().replace(/^\./, "").toLowerCase())
        .filter((item) => /^[a-z0-9*]+$/.test(item));
      if (extensions.length > 0) {
        field.validation = { ...(field.validation ?? {}), accept: extensions.map((ext) => `.${ext}`) };
      }
    }
  }

  if (mappedType === "map") {
    field.map = { height: 240 };
  }

  // Read-only/condition/validation hooks preserved with warnings; #states are translated in a second pass once all keys exist.
  if (raw["#validate"] !== undefined || raw["#element_validate"] !== undefined) {
    importerIssue(
      ctx,
      "drupalwebform-validation-preserved",
      `Drupal custom validation on "${title}" was preserved in extensions; recreate it with Crown validation/conditions.`,
      path,
    );
    vendorPreserve(field, { validate: raw["#validate"], elementValidate: raw["#element_validate"] });
  }
  if (options.nested && !field.label) field.label = title || sourceKey;

  return field;
}

/**
 * Convert a Drupal Webform config export (YAML or object). Supports `elements`
 * as a YAML block scalar or mapping, common element types, containers,
 * options, validation, simple #states and confirmation settings. Handlers,
 * composite/entity/widget specifics and custom validation are preserved with
 * warnings; no Drupal/Twig/PHP code is executed.
 */
export function convertDrupalWebform(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("drupalwebform", options);
  const root = drupalRootFrom(input);
  if (!root) throw new Error("Drupal Webform input must be a YAML config export or parsed config object.");
  const elements = drupalElements(root.elements);
  if (!elements) throw new Error("Drupal Webform config is missing a valid `elements` map.");

  const id = text(root.id) || text(root.form_id) || `drupal-webform-${safeSlug(text(root.title) || "form")}`;
  const title = text(root.title) || id;
  const usedKeys = new Set<string>();
  const sections: FormSection[] = [];
  let defaultSection: FormSection | null = null;
  let submitLabel = "";
  const submitLabels: Record<string, unknown> = {};

  const ensureDefaultSection = (): FormSection => {
    if (!defaultSection) {
      defaultSection = makeSection("form", "Form", []);
      sections.push(defaultSection);
    }
    return defaultSection;
  };

  for (const [sourceKey, rawValue] of Object.entries(elements)) {
    if (sourceKey.startsWith("#")) continue;
    const raw = isRecord(rawValue) ? rawValue : {};
    const typeRaw = text(raw["#type"]).toLowerCase();
    if (typeRaw === "webform_actions" || typeRaw === "actions") {
      submitLabel =
        text(raw["#submit__label"]) ||
        text(raw["#submit_label"]) ||
        text(raw["#submit"]) ||
        submitLabel;
      submitLabels[sourceKey] = raw;
      continue;
    }
    if (DRUPAL_SKIP_TYPES.has(typeRaw) && typeRaw !== "webform_actions" && typeRaw !== "actions") {
      mapDrupalField(sourceKey, rawValue, ctx, usedKeys, `elements.${sourceKey}`);
      continue;
    }
    if (DRUPAL_CONTAINER_TYPES.has(typeRaw) || typeRaw === "webform_section") {
      const sectionTitle = text(raw["#title"]) || sourceKey;
      const sectionFields: FormField[] = [];
      for (const [childKey, childValue] of Object.entries(raw)) {
        if (childKey.startsWith("#") || !isRecord(childValue)) continue;
        const child = mapDrupalField(childKey, childValue, ctx, usedKeys, `elements.${sourceKey}.${childKey}`, {
          nested: true,
        });
        if (child) sectionFields.push(child);
      }
      sections.push(
        makeSection(
          `section-${safeSlug(sourceKey)}`,
          sectionTitle,
          sectionFields,
          text(raw["#description"]) ? { description: text(raw["#description"]) } : {},
        ),
      );
      continue;
    }
    const field = mapDrupalField(sourceKey, rawValue, ctx, usedKeys, `elements.${sourceKey}`, { nested: false });
    if (field) ensureDefaultSection().fields.push(field);
  }

  if (sections.length === 0) {
    sections.push(makeSection("form", title, []));
  }

  // Second pass: translate simple #states referencing other fields now that all keys exist.
  const keyBySource = new Map<string, string>();
  for (const section of sections) {
    const visit = (fields: FormField[]): void => {
      for (const field of fields) {
        const drupal = isRecord(field.extensions?.drupalWebform) ? field.extensions.drupalWebform : undefined;
        const sourceKey = text(drupal?.sourceKey);
        if (sourceKey) keyBySource.set(sourceKey, field.key);
        if (field.children?.length) visit(field.children);
      }
    };
    visit(section.fields);
  }
  const applyStates = (fields: FormField[]): void => {
    for (const field of fields) {
      const drupal = isRecord(field.extensions?.drupalWebform) ? field.extensions.drupalWebform : undefined;
      const raw = isRecord(drupal?.raw) ? drupal.raw : undefined;
      if (raw?.["#states"] !== undefined) {
        const states = raw["#states"];
        if (isRecord(states) && (states.visible !== undefined || states.invisible !== undefined)) {
          const visible = drupalStatesExpression(states, keyBySource, ctx, `elements.${text(drupal?.sourceKey)}.#states`);
          if (visible) field.visibleWhen = visible;
        }
        const requiredStates = drupalStatesRequired(states, keyBySource);
        if (requiredStates && !field.required) field.requiredWhen = requiredStates;
      }
      if (field.children?.length) applyStates(field.children);
    }
  };
  applyStates(sections.flatMap((section) => section.fields));

  const settings = asRecord(root.settings);
  const confirmationMessage =
    text(settings.confirmation_message) ||
    text(root.confirmation_message) ||
    text(settings.confirmation_body);
  const confirmationUrl =
    text(settings.confirmation_url) ||
    text(settings.redirection_url) ||
    text(root.confirmation_url) ||
    text(settings.redirect_url);
  const continueLabel =
    submitLabel ||
    text(settings.submit_label) ||
    text(settings.submit_button_label) ||
    text(settings.confirmation_submit_label);
  const submission: NonNullable<FormDefinition["submission"]> = {
    ...(continueLabel ? { continueLabel } : {}),
  };
  if (confirmationMessage) {
    if (/<[a-z][\s\S]*>/i.test(confirmationMessage)) {
      submission.confirmationPage = { body: confirmationMessage };
    } else {
      submission.message = confirmationMessage;
    }
  }
  if (confirmationUrl) submission.redirectUrl = confirmationUrl;

  const form = makeBaseForm({
    id,
    name: title,
    title,
    ...(text(root.description) ? { description: text(root.description) } : {}),
    sections,
    ...(Object.keys(submission).length > 0 ? { submission } : {}),
  });

  const handlers = root.handlers ?? root.webform_handlers;
  if (handlers !== undefined) {
    const handlerEntries = isRecord(handlers) ? Object.entries(handlers) : asArray(handlers).map((item, index) => [String(index), item] as const);
    for (const [handlerKey, handlerValue] of handlerEntries) {
      const handler = asRecord(handlerValue);
      const handlerId = text(handler.id) || text(handler.handler_id) || handlerKey;
      importerIssue(
        ctx,
        "drupalwebform-handler-preserved",
        `Drupal Webform handler "${handlerId}" was preserved in extensions; configure a host action connector or webhook for delivery.`,
        `handlers.${handlerKey}`,
      );
    }
  }
  if (root.access !== undefined) {
    importerIssue(
      ctx,
      "drupalwebform-access-preserved",
      "Drupal Webform access rules were preserved in extensions; configure CrownForms permissions/grants instead.",
      "access",
    );
  }
  if (text(root.category)) {
    importerIssue(
      ctx,
      "drupalwebform-category-preserved",
      `Drupal Webform category "${text(root.category)}" was preserved in metadata; group/container assignment is the CrownForms equivalent.`,
      "category",
    );
  }

  form.metadata = {
    ...(form.metadata ?? {}),
    extensions: {
      drupalWebform: {
        id,
        ...(text(root.langcode) ? { langcode: text(root.langcode) } : {}),
        ...(root.status !== undefined ? { status: root.status } : {}),
        ...(root.category !== undefined ? { category: root.category } : {}),
        ...(root.dependencies !== undefined ? { dependencies: root.dependencies } : {}),
        ...(root.access !== undefined ? { access: root.access } : {}),
        ...(root.handlers !== undefined ? { handlers: root.handlers } : {}),
        ...(root.settings !== undefined ? { settings: root.settings } : {}),
        ...(Object.keys(submitLabels).length > 0 ? { actionElements: submitLabels } : {}),
        raw: root,
      },
    },
  };

  return finalizeImportedForm(ctx, form, {
    sourceId: id,
    sourceName: title,
    extensionKey: "drupalWebform",
  });
}
