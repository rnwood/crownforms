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
  normalizeChoices,
  safeSlug,
  text,
  type ImporterContext,
} from "./common";

function formRoot(input: unknown): Record<string, unknown> {
  const record = asRecord(input);
  if (isRecord(record.form)) return record.form;
  if (isRecord(record.formDefinition)) return record.formDefinition;
  return record;
}

function stepComponents(step: Record<string, unknown>): unknown[] {
  for (const candidate of [
    step.components,
    asRecord(step.configuration).components,
    asRecord(step.formDefinition).components,
    asRecord(asRecord(step.literals).formDefinition).components,
    asRecord(asRecord(step.formDefinition).configuration).components,
  ]) {
    if (Array.isArray(candidate)) return candidate;
  }
  return [];
}

/** Does this look like an Open Forms (Maykin) form/form-definition export? */
export function looksLikeOpenForms(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const root = formRoot(value);
  if (root.display === "form" || root.display === "wizard") return false; // Form.io
  if (Array.isArray(root.pages) || Array.isArray(root.elements)) return false;
  const steps = asArray(root.steps).filter(isRecord);
  if (
    steps.length > 0 &&
    steps.some((step) => step.formDefinition !== undefined || step.literals !== undefined || step.components !== undefined || step.slug !== undefined)
  ) {
    return true;
  }
  if (isRecord(root.configuration) && Array.isArray(asRecord(root.configuration).components)) return true;
  if (
    Array.isArray(root.components) &&
    (typeof root.slug === "string" || typeof root.internalName === "string" || typeof root.uuid === "string" || isRecord(root.literals))
  ) {
    return true;
  }
  return false;
}

function openFormsChoices(raw: unknown, ctx: ImporterContext, path: string): FormChoice[] {
  if (isRecord(raw) && !Array.isArray(raw)) {
    const mapped = Object.entries(raw).map(([value, label]) => ({
      value,
      label: isRecord(label) ? text(label.label ?? label.value) || value : text(label) || value,
    }));
    return normalizeChoices(mapped, ctx, path);
  }
  if (Array.isArray(raw) && raw.every((item) => typeof item === "string" || typeof item === "number")) {
    return raw.map((item) => ({ label: String(item), value: String(item) }));
  }
  return normalizeChoices(raw, ctx, path);
}

/** Translate a useful JSON Logic subset used by Open Forms component logic to Crown Expression. */
export function translateJsonLogic(raw: unknown, keyBySource: Map<string, string>): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === "boolean") return raw ? "true" : "false";
  if (typeof raw === "number") return Number.isFinite(raw) ? String(raw) : undefined;
  if (typeof raw === "string") {
    return `'${raw.replace(/'/g, "\\'")}'`;
  }
  if (Array.isArray(raw)) {
    return raw.map((item) => translateJsonLogic(item, keyBySource) ?? "''").join(", ");
  }
  if (!isRecord(raw)) return undefined;
  const entries = Object.entries(raw);
  if (entries.length !== 1) return undefined;
  const [op, operand] = entries[0]!;
  const args = Array.isArray(operand) ? operand : [operand];
  const arg = (index: number): string => translateJsonLogic(args[index], keyBySource) ?? "''";
  switch (op) {
    case "var": {
      const path = text(operand);
      if (!path) return "true";
      const clean = path.replace(/^data\./, "").split(".")[0]!.replace(/[^A-Za-z0-9_]/g, "_");
      return keyBySource.get(path) ?? keyBySource.get(clean) ?? clean;
    }
    case "and":
      return args.length === 0 ? "true" : `(${args.map((item) => translateJsonLogic(item, keyBySource) ?? "true").join(" and ")})`;
    case "or":
      return args.length === 0 ? "false" : `(${args.map((item) => translateJsonLogic(item, keyBySource) ?? "false").join(" or ")})`;
    case "!":
      return `!(${arg(0)})`;
    case "!!":
      return `notEmpty(${arg(0)})`;
    case "==":
      return `(${arg(0)} == ${arg(1)})`;
    case "!=":
      return `(${arg(0)} != ${arg(1)})`;
    case "===":
      return `(${arg(0)} == ${arg(1)})`;
    case "!==":
      return `(${arg(0)} != ${arg(1)})`;
    case ">":
    case ">=":
    case "<":
    case "<=":
      return `(${arg(0)} ${op} ${arg(1)})`;
    case "in":
      return `contains(${arg(1)}, ${arg(0)})`;
    case "cat":
      return `concat(${args.map((_item, index) => arg(index)).join(", ")})`;
    case "+":
      return `(${args.map((_item, index) => arg(index)).join(" + ")})`;
    case "-":
      return `(${args.map((_item, index) => arg(index)).join(" - ")})`;
    case "*":
      return `(${args.map((_item, index) => arg(index)).join(" * ")})`;
    case "/":
      return `(${args.map((_item, index) => arg(index)).join(" / ")})`;
    default:
      return undefined;
  }
}

interface OpenFormsLogicExpectation {
  action?: string;
  jsonLogic: unknown;
}

function collectOpenFormsLogic(component: Record<string, unknown>): OpenFormsLogicExpectation[] {
  const expectations: OpenFormsLogicExpectation[] = [];
  for (const raw of asArray(component.logic)) {
    const rule = asRecord(raw);
    const logic = rule.jsonLogic ?? rule.json_logic ?? rule.trigger ?? rule.condition;
    const action = text(rule.action).toLowerCase();
    if (logic !== undefined) {
      // Open Forms trigger format: { type: "json", jsonLogic: {...}, values: { ... } }
      if (isRecord(logic) && (logic as Record<string, unknown>).type === "json" && (logic as Record<string, unknown>).jsonLogic !== undefined) {
        expectations.push({ action, jsonLogic: (logic as Record<string, unknown>).jsonLogic });
      } else {
        expectations.push({ action, jsonLogic: logic });
      }
    } else if (isRecord(rule) && Object.keys(rule).length === 1) {
      expectations.push({ action, jsonLogic: rule });
    }
  }
  if (isRecord(component.conditional) && component.conditional.when !== undefined) {
    expectations.push({ action: component.conditional.show === false ? "hide" : "show", jsonLogic: component.conditional.when });
  }
  return expectations;
}

function mapOpenFormsType(rawType: string): FormField["type"] {
  switch (rawType.toLowerCase()) {
    case "textfield":
    case "text":
    case "string":
      return "text";
    case "textarea":
    case "longtext":
      return "textarea";
    case "email":
      return "email";
    case "phonenumber":
    case "phone":
      return "phone";
    case "url":
    case "uri":
      return "url";
    case "password":
      return "password";
    case "number":
    case "integer":
    case "float":
      return "number";
    case "currency":
      return "number";
    case "range":
    case "slider":
      return "range";
    case "date":
      return "date";
    case "datetime":
    case "datetimefield":
      return "datetime";
    case "time":
      return "time";
    case "radio":
      return "radio";
    case "select":
    case "dropdown":
      return "select";
    case "selectboxes":
    case "checkboxes":
      return "checkboxes";
    case "checkbox":
      return "checkbox";
    case "file":
    case "fileupload":
      return "file";
    case "image":
    case "photo":
      return "image";
    case "signature":
      return "signature";
    case "address":
    case "addressnl":
      return "address";
    case "map":
    case "location":
    case "coordinate":
      return "map";
    case "rating":
    case "starrating":
      return "rating";
    case "editgrid":
    case "repeater":
      return "repeater";
    case "fieldset":
    case "columns":
    case "group":
      return "group";
    case "content":
    case "alert":
    case "wysiwyg":
      return "static";
    case "hidden":
      return "hidden";
    case "postcode":
    case "bsn":
    case "iban":
    case "licenseplate":
      return "text";
    default:
      return "unknown";
  }
}

function convertOpenFormsComponent(
  raw: Record<string, unknown>,
  ctx: ImporterContext,
  usedKeys: Set<string>,
  keyBySource: Map<string, string>,
  path: string,
): FormField | null {
  const rawType = text(raw.type).toLowerCase();
  if (["content", "alert", "wysiwyg"].includes(rawType)) {
    const label = text(raw.label) || text(raw.type) || "Content";
    const key = makeFieldKey(text(raw.key) || label, usedKeys, "content");
    const html = text(raw.html) || text(raw.content) || text(asRecord(raw.literals).content);
    const field = baseField(key, rawType === "wysiwyg" ? "html" : "static", label, {
      content: html || `<p>${label}</p>`,
      extensions: { openforms: { type: rawType, ...(text(raw.key) ? { key: text(raw.key) } : {}) } },
    });
    if (text(raw.key)) keyBySource.set(text(raw.key), key);
    return field;
  }
  const type = mapOpenFormsType(rawType);
  const keySource = text(raw.key) || text(raw.id) || text(raw.label) || "field";
  const key = makeFieldKey(keySource, usedKeys, "field");
  if (text(raw.key)) keyBySource.set(text(raw.key), key);
  const label = text(raw.label) || text(raw.name) || text(raw.title) || keySource;
  const field = baseField(key, type, label, {
    extensions: { openforms: { type: rawType, ...(text(raw.key) ? { key: text(raw.key) } : {}), ...(text(raw.id) ? { id: text(raw.id) } : {}) } },
  });
  if (text(raw.description)) field.hint = text(raw.description);
  else if (text(raw.hint)) field.hint = text(raw.hint);
  else if (text(raw.tooltip)) field.hint = text(raw.tooltip);
  if (text(raw.placeholder)) field.placeholder = text(raw.placeholder);
  if (bool(raw.hidden)) field.hidden = true;
  if (bool(raw.disabled)) field.readOnly = true;
  if (raw.defaultValue !== undefined && (typeof raw.defaultValue === "string" || typeof raw.defaultValue === "number" || typeof raw.defaultValue === "boolean")) {
    field.defaultValue = raw.defaultValue;
  }
  if (bool(raw.multiple)) field.multiple = true;
  if (bool(raw.allowOther) || bool(raw.allowOtherOption)) field.allowOther = true;
  if (text(raw.otherLabel)) field.otherLabel = text(raw.otherLabel);

  const validate = asRecord(raw.validate);
  const validation: NonNullable<FormField["validation"]> = {};
  if (bool(validate.required) || bool(raw.required)) field.required = true;
  const minLength = finiteNumber(validate.minLength ?? validate.min_length ?? raw.minLength);
  const maxLength = finiteNumber(validate.maxLength ?? validate.max_length ?? raw.maxLength);
  const min = finiteNumber(validate.min ?? validate.minimum ?? raw.min);
  const max = finiteNumber(validate.max ?? validate.maximum ?? raw.max);
  if (minLength !== undefined) validation.minLength = minLength;
  if (maxLength !== undefined) validation.maxLength = maxLength;
  if (min !== undefined) validation.min = min;
  if (max !== undefined) validation.max = max;
  if (text(validate.pattern)) validation.pattern = text(validate.pattern);
  if (text(validate.patternMessage)) validation.patternMessage = text(validate.patternMessage);
  if (text(validate.requiredMessage)) field.requiredMessage = text(validate.requiredMessage);
  const maxFiles = finiteNumber(validate.maxFiles ?? validate.max_files ?? raw.maxFiles);
  const maxFileSize = finiteNumber(validate.maxFileSize ?? validate.max_file_size ?? raw.maxFileSize);
  if (maxFiles !== undefined) validation.maxFiles = maxFiles;
  if (maxFileSize !== undefined) {
    const mb = maxFileSize > 1024 * 1024 ? maxFileSize / (1024 * 1024) : maxFileSize > 1024 ? maxFileSize / 1024 : maxFileSize;
    validation.maxFileSizeMb = Math.max(1, Math.round(mb));
  }
  const acceptRaw = validate.allowedExtensions ?? validate.allowed_extensions ?? raw.allowedExtensions;
  if (Array.isArray(acceptRaw) && acceptRaw.length > 0) {
    validation.accept = acceptRaw.map((item) => text(item)).filter(Boolean).map((item) => (/^\./.test(item) || !item.includes(".") ? `.${item.replace(/^\./, "")}` : item));
  } else if (typeof acceptRaw === "string" && acceptRaw.trim() !== "") {
    validation.accept = acceptRaw.split(",").map((item) => item.trim()).filter(Boolean).map((item) => `.${item.replace(/^\./, "")}`);
  }
  if (Object.keys(validation).length > 0) field.validation = validation;

  const choicesSource = raw.values ?? raw.options ?? raw.choices;
  if (["radio", "select", "checkboxes", "ranking"].includes(type)) {
    const choices = openFormsChoices(choicesSource, ctx, `${path}.values`);
    if (choices.length > 0) field.options = choices;
    if (type === "checkboxes") field.multiple = true;
  }
  if (type === "select" && raw.dataSrc !== undefined) {
    const dataSrc = text(raw.dataSrc).toLowerCase();
    if (dataSrc && dataSrc !== "manual" && dataSrc !== "values") {
      const data = asRecord(raw.data);
      const source = text(data.url) || text(data.url ?? data.service) || text(raw.url) || dataSrc;
      field.lookup = { source };
      importerIssue(ctx, "openforms-dynamic-options", `Dynamic options from "${source}" were mapped to a host lookup source.`, `${path}.dataSrc`);
    }
  }
  if (type === "range") {
    field.range = {
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(finiteNumber(raw.step ?? raw.stepSize) !== undefined ? { step: finiteNumber(raw.step ?? raw.stepSize) } : {}),
      ...(text(raw.suffix) ? { suffix: text(raw.suffix) } : {}),
    };
  }
  if (type === "rating") {
    field.rating = {
      min: finiteNumber(raw.min ?? validate.min) ?? 1,
      max: finiteNumber(raw.max ?? validate.max) ?? 5,
      icon: text(raw.icon) === "star" ? "star" : "number",
      ...(Array.isArray(raw.labels) ? { labels: raw.labels.map((label) => text(label)).filter(Boolean) } : {}),
    };
  }
  if (type === "matrix") {
    field.matrix = {
      rows: openFormsChoices(raw.rows ?? raw.statements ?? raw.questions, ctx, `${path}.rows`),
      columns: openFormsChoices(raw.columns ?? raw.scale ?? raw.values, ctx, `${path}.columns`),
      multiple: bool(raw.multiple),
    };
  }
  if (type === "address") {
    field.address = {
      fields: [
        { key: "line1", label: "Address line 1", required: field.required, autocomplete: "address-line1" },
        { key: "line2", label: "Address line 2", autocomplete: "address-line2" },
        { key: "city", label: "Town or city", required: field.required, autocomplete: "address-level2" },
        { key: "postcode", label: "Postcode", required: field.required, autocomplete: "postal-code" },
        { key: "country", label: "Country", autocomplete: "country-name" },
      ],
    };
  }
  if (type === "repeater" || type === "group") {
    const childSources = asArray(raw.components ?? raw.fields).filter(isRecord);
    const children: FormField[] = [];
    for (const [index, childRaw] of childSources.entries()) {
      const child = convertOpenFormsComponent(childRaw, ctx, usedKeys, keyBySource, `${path}.components[${index}]`);
      if (!child) continue;
      if (rawType === "columns" && child.type === "group") {
        children.push(...(child.children ?? []));
      } else {
        children.push(child);
      }
    }
    field.children = children;
    if (type === "repeater") {
      field.addLabel = text(raw.addLabel) || "Add another";
      field.removeLabel = text(raw.removeLabel) || "Remove";
      const minItems = finiteNumber(raw.minItems ?? validate.minItems);
      const maxItems = finiteNumber(raw.maxItems ?? validate.maxItems);
      if (minItems !== undefined) field.minItems = minItems;
      if (maxItems !== undefined) field.maxItems = maxItems;
    }
    if (type === "group" && rawType === "columns") {
      // Flatten columns to one group of all nested controls (common layout preservation).
      const hasLayoutMeta = text(raw.label) || text(raw.key);
      if (!hasLayoutMeta && children.length > 0) return null;
    }
  }
  if (type === "file" && raw.multiple === undefined) field.multiple = bool(raw.multiple, false) || false;
  if (type === "file" && raw.multiple !== undefined) field.multiple = bool(raw.multiple);
  if (type === "unknown") {
    importerIssue(
      ctx,
      "openforms-component-unsupported",
      `Open Forms component type "${rawType || "unknown"}" is not supported natively and was preserved as an unknown field.`,
      path,
    );
    field.extensions = { openforms: { ...(isRecord(field.extensions?.openforms) ? field.extensions.openforms : {}), raw } };
  }

  // Prefill metadata is preserved for host adapters (no network during conversion).
  if (raw.prefill !== undefined) {
    const prefill = asRecord(raw.prefill);
    field.extensions = {
      ...(field.extensions ?? {}),
      openforms: {
        ...(isRecord(field.extensions?.openforms) ? field.extensions.openforms : {}),
        prefill: raw.prefill,
      },
    };
    if (text(prefill.plugin) || text(prefill.attribute)) {
      importerIssue(ctx, "openforms-prefill-preserved", `Prefill configuration for "${field.key}" was preserved; map it to a host default or token.`, `${path}.prefill`);
    }
  }

  const logic = collectOpenFormsLogic(raw);
  if (logic.length > 0) {
    const expressions: string[] = [];
    for (const rule of logic) {
      const expression = translateJsonLogic(rule.jsonLogic, keyBySource);
      if (!expression) {
        importerIssue(ctx, "openforms-logic-untranslated", `Open Forms logic rule on "${field.key}" uses JSON Logic outside the translated subset; preserved in extensions.`, `${path}.logic`);
        continue;
      }
      if (rule.action === "hide" || rule.action === "disable") expressions.push(`!(${expression})`);
      else if (rule.action === "require" || rule.action === "requireTrue") field.requiredWhen = expression;
      else expressions.push(expression);
    }
    if (expressions.length > 0) field.visibleWhen = expressions.length === 1 ? expressions[0] : `(${expressions.join(" or ")})`;
    field.extensions = {
      ...(field.extensions ?? {}),
      openforms: { ...(isRecord(field.extensions?.openforms) ? field.extensions.openforms : {}), logic: raw.logic },
    };
  }
  return field;
}

export function convertOpenForms(
  input: unknown,
  options: { sourceUrl?: string; retrievedAt?: string; now?: Date } = {},
): ConversionResult<FormDefinition> {
  const ctx = createImporterContext("openforms", options);
  const root = formRoot(input);
  const usedKeys = new Set<string>();
  const keyBySource = new Map<string, string>();
  const sections: FormSection[] = [];
  const rawSteps = asArray(root.steps).filter(isRecord);
  if (rawSteps.length > 0) {
    for (const [stepIndex, step] of rawSteps.entries()) {
      const style = asRecord(step.configuration).display;
      const title =
        text(step.title) ||
        text(step.name) ||
        text(asRecord(step.literals).title) ||
        text(asRecord(asRecord(step.literals).formDefinition).name) ||
        text(asRecord(step.formDefinition).name) ||
        text(step.slug) ||
        `Step ${stepIndex + 1}`;
      const components = stepComponents(step);
      if (components.length === 0) {
        importerIssue(ctx, "openforms-step-empty", `Open Forms step "${title}" has no inline components; referenced form definitions must be resolved before import.`, `steps[${stepIndex}]`);
      }
      const fields: FormField[] = [];
      for (const [componentIndex, rawComponent] of components.entries()) {
        if (!isRecord(rawComponent)) continue;
        const field = convertOpenFormsComponent(
          rawComponent,
          ctx,
          usedKeys,
          keyBySource,
          `steps[${stepIndex}].components[${componentIndex}]`,
        );
        if (field) fields.push(field);
      }
      sections.push(
        makeSection(
          text(step.slug) || text(step.uuid) || `step-${stepIndex + 1}`,
          title,
          fields,
          {
            ...(text(step.description) || text(asRecord(step.literals).description)
              ? { description: text(step.description) || text(asRecord(step.literals).description) }
              : {}),
            extensions: { openforms: { step: stepIndex + 1, ...(style ? { display: style } : {}), ...(text(step.slug) ? { slug: text(step.slug) } : {}) } },
          },
        ),
      );
    }
  } else {
    const components = Array.isArray(root.components)
      ? root.components
      : asArray(asRecord(root.configuration).components);
    const fields: FormField[] = [];
    for (const [index, rawComponent] of components.entries()) {
      if (!isRecord(rawComponent)) continue;
      const field = convertOpenFormsComponent(rawComponent, ctx, usedKeys, keyBySource, `components[${index}]`);
      if (field) fields.push(field);
    }
    sections.push(makeSection("form", text(root.name) || text(root.title) || "Form", fields));
  }
  if (sections.length === 0) sections.push(makeSection("form", "Form", []));
  const title = text(root.name) || text(root.title) || text(root.internalName) || "Imported Open Forms form";
  const id = text(root.uuid) || text(root.id) || text(root.slug) || `openforms-${safeSlug(title)}`;
  const form = makeBaseForm({
    id,
    name: text(root.internalName) || text(root.slug) || title,
    title,
    ...(text(root.description) ? { description: text(root.description) } : {}),
    sections,
  });
  const confirmation = root.confirmation ?? root.successMessage ?? root.submission;
  if (text(confirmation)) form.submission = { message: text(confirmation).replace(/<[^>]+>/g, "").trim() };
  else if (isRecord(confirmation) && text(confirmation.message)) {
    form.submission = { message: text(confirmation.message).replace(/<[^>]+>/g, "").trim() };
  }
  form.metadata = {
    ...(form.metadata ?? {}),
    extensions: {
      openforms: {
        uuid: text(root.uuid) || id,
        slug: text(root.slug),
        ...(root.product ? { product: root.product } : {}),
        ...(root.category ? { category: root.category } : {}),
        ...(root.literals ? { literals: root.literals } : {}),
        ...(root.registration ? { registration: root.registration } : {}),
        ...(root.payment ? { payment: root.payment } : {}),
        ...(root.confirmation ? { confirmation: root.confirmation } : {}),
      },
    },
  };
  if (root.registration) importerIssue(ctx, "openforms-registration-preserved", "Open Forms registration/plugin settings were preserved in extensions; configure a host submit action connector.", "registration");
  if (root.payment) importerIssue(ctx, "openforms-payment-preserved", "Open Forms payment configuration was preserved in extensions; configure host payment adapters.", "payment");
  return finalizeImportedForm(ctx, form, { sourceId: id, sourceName: title, extensionKey: "openforms" });
}
