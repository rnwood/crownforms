import type { ConversionIssue, ConversionResult, FormDefinition, FormField, FormSection } from "../../model/types";
import { FORM_FORMAT, FORM_VERSION, toFieldIdentifier, uniqueFieldIdentifier } from "../../model/types";
import type { ScriptPlan } from "../../script";
import { convertField, type GossFieldConversionContext } from "./fields";
import { buildGossFlow } from "./flow";
import {
  parseGossXml,
  propValue,
  stringValue,
  walkFields,
  type GossActions,
  type GossField,
  type GossPage,
  type ParsedGossXml,
} from "./model";
import { planGossScript, translateGossHandler } from "./script";

/** Convert a parsed GOSS document into a converted form. */
export function convertGossDocument(
  parsed: ParsedGossXml,
  options: { sourceUrl?: string; retrievedAt?: string } = {},
): ConversionResult<FormDefinition> {
  const formRaw = parsed.document.FORM!;
  const issues: ConversionIssue[] = [];
  const pages = formRaw.PAGES ?? [];
  const usedKeys = new Set<string>();
  const keys = new Map<GossField, string>();
  const rawToKey = new Map<string, string>();
  const checkboxValues = new Map<string, string>();
  const fieldByKey = new Map<string, GossField>();

  // Script plans collected from every GOSS script property (never executed).
  const allScripts: ScriptPlan[] = [];
  const pageScripts = new Map<GossPage, ScriptPlan[]>();
  const pageOwnScripts = new Map<GossPage, ScriptPlan[]>();
  const fieldScripts = new WeakMap<GossField, ScriptPlan[]>();
  const formScripts: ScriptPlan[] = [];
  const registerPlan = (plan: ScriptPlan, target: { page?: GossPage; field?: GossField; scope: "page" | "field" | "form" }): void => {
    allScripts.push(plan);
    if (target.page) {
      const list = pageScripts.get(target.page) ?? [];
      list.push(plan);
      pageScripts.set(target.page, list);
    }
    if (target.scope === "page" && target.page) {
      const list = pageOwnScripts.get(target.page) ?? [];
      list.push(plan);
      pageOwnScripts.set(target.page, list);
    }
    if (target.field) {
      const list = fieldScripts.get(target.field) ?? [];
      list.push(plan);
      fieldScripts.set(target.field, list);
    }
    if (target.scope === "form") formScripts.push(plan);
  };

  // Pass 1: stable field keys and raw-name lookup for handlers and actions.
  for (const page of pages) {
    walkFields(page.FIELDS, (field) => {
      const rawName = stringValue(field.NAME) ?? stringValue(field.ID) ?? stringValue(propValue(field.PROPERTIES, "LABEL")) ?? field.TYPENAME ?? "field";
      const key = uniqueFieldIdentifier(rawName, usedKeys, field.TYPENAME ? field.TYPENAME.toLowerCase() : "field");
      keys.set(field, key);
      if (!rawToKey.has(rawName)) rawToKey.set(rawName, key);
      fieldByKey.set(key, field);
      if (field.TYPENAME === "CHECKBOX") {
        checkboxValues.set(key, stringValue(propValue(field.PROPERTIES, "TICKEDVALUE")) ?? "Yes");
      }
    });
  }
  const resolveField = (rawName: string): string => rawToKey.get(rawName) ?? toFieldIdentifier(rawName);

  // Pass 2: translate handlers symbolically into visibility/value expressions.
  const visibility = new Map<string, string>();
  const requiredRules = new Map<string, string>();
  const readOnlyRules = new Map<string, string>();
  const valueAssignments = new Map<string, string>();
  const fieldHandlersUnsupported = new WeakMap<GossField, string>();
  const pageHandlersTranslated = new WeakMap<GossPage, boolean>();
  const applyRulesTo = (state: Map<string, string>, rules: Array<{ field: string; expression: string }>, label: string, pageOrFieldPath: string): void => {
    for (const rule of rules) {
      if (rule.expression.trim() === "false") continue;
      if (!fieldByKey.has(rule.field)) {
        issues.push({
          severity: "warning",
          code: "goss-handler-target-missing",
          message: `Handler on ${label} targets "${rule.field}", which is not a field in the converted form.`,
          path: pageOrFieldPath,
        });
        continue;
      }
      const existing = state.get(rule.field);
      state.set(rule.field, existing ? `(${existing}) or (${rule.expression})` : rule.expression);
    }
  };
  const applyRules = (rules: Array<{ field: string; expression: string }>, label: string, pageOrFieldPath: string): void => {
    applyRulesTo(visibility, rules, label, pageOrFieldPath);
  };
  const applyAssignments = (rules: Array<{ field: string; expression: string }>, label: string, pageOrFieldPath: string): void => {
    for (const rule of rules) {
      if (!fieldByKey.has(rule.field)) {
        issues.push({
          severity: "warning",
          code: "goss-assignment-target-missing",
          message: `Handler on ${label} sets "${rule.field}", which is not a field in the converted form.`,
          path: pageOrFieldPath,
        });
        continue;
      }
      if (valueAssignments.has(rule.field)) {
        issues.push({
          severity: "warning",
          code: "goss-assignment-conflict",
          message: `Multiple handlers set "${rule.field}"; the later assignment (${label}) was kept.`,
          path: pageOrFieldPath,
        });
      }
      valueAssignments.set(rule.field, rule.expression);
    }
  };

  for (const page of pages) {
    const pageName = stringValue(page.NAME) ?? stringValue(page.ID) ?? "page";
    const pageHandler = stringValue(propValue(page.PROPERTIES, "PAGEINITHANDLER"));
    if (pageHandler && pageHandler.trim() !== "") {
      const result = translateGossHandler(pageHandler, {
        label: `${pageName}.PAGEINITHANDLER`,
        resolveField,
        checkboxValues,
        trigger: "load",
        scriptName: "PAGEINITHANDLER",
        path: `${pageName}.PAGEINITHANDLER`,
      });
      issues.push(...result.issues);
      registerPlan(result.plan, { page, scope: "page" });
      const failed = result.issues.some((entry) => entry.code === "goss-handler-unsupported");
      pageHandlersTranslated.set(page, !failed);
      if (!failed) {
        applyRules(result.visibility, `${pageName}.PAGEINITHANDLER`, `${pageName}.PAGEINITHANDLER`);
        applyRulesTo(requiredRules, result.required, `${pageName}.PAGEINITHANDLER`, `${pageName}.PAGEINITHANDLER`);
        applyRulesTo(readOnlyRules, result.readOnly, `${pageName}.PAGEINITHANDLER`, `${pageName}.PAGEINITHANDLER`);
        applyAssignments(result.assignments, `${pageName}.PAGEINITHANDLER`, `${pageName}.PAGEINITHANDLER`);
      }
    }
    walkFields(page.FIELDS, (field) => {
      const handler = stringValue(propValue(field.PROPERTIES, "HANDLERS"));
      if (!handler || handler.trim() === "") return;
      const fieldName = stringValue(field.NAME) ?? keys.get(field) ?? "field";
      const result = translateGossHandler(handler, {
        fieldKey: stringValue(field.NAME),
        label: `${pageName}/${fieldName}.HANDLERS`,
        resolveField,
        checkboxValues,
        trigger: "change",
        scriptName: "HANDLERS",
        path: `${pageName}.${fieldName}.HANDLERS`,
      });
      issues.push(...result.issues);
      registerPlan(result.plan, { page, field, scope: "field" });
      const failed = result.issues.some((entry) => entry.code === "goss-handler-unsupported");
      if (failed) {
        fieldHandlersUnsupported.set(field, handler);
      } else {
        applyRules(result.visibility, `${pageName}/${fieldName}.HANDLERS`, `${pageName}.${fieldName}.HANDLERS`);
        applyRulesTo(requiredRules, result.required, `${pageName}/${fieldName}.HANDLERS`, `${pageName}.${fieldName}.HANDLERS`);
        applyRulesTo(readOnlyRules, result.readOnly, `${pageName}/${fieldName}.HANDLERS`, `${pageName}.${fieldName}.HANDLERS`);
        applyAssignments(result.assignments, `${pageName}/${fieldName}.HANDLERS`, `${pageName}.${fieldName}.HANDLERS`);
      }
    });
  }

  const actions: GossActions = { messages: [], emails: [], skipped: [] };
  const skippedTypes = new Set<string>();

  const usedSections = new Set<string>();
  const sections: FormSection[] = [];
  const pageSectionIds = new Map<GossPage, string>();
  let continueLabel: string | undefined;
  for (const page of pages) {
    const pageName = stringValue(page.NAME) ?? stringValue(page.ID) ?? `page_${sections.length + 1}`;
    const title = stringValue(propValue(page.PROPERTIES, "TITLE")) ?? pageName;
    const fields: FormField[] = [];
    walkFields(page.FIELDS, (rawField) => {
      if (rawField.TYPENAME === "WIZARD") {
        const finish = stringValue(propValue(rawField.PROPERTIES, "FINISHLABEL"));
        if (finish) continueLabel = finish;
      }
      if (rawField.TYPENAME === "BUTTON") {
        const buttonLabel = stringValue(propValue(rawField.PROPERTIES, "LABEL"));
        if (buttonLabel && buttonLabel.toLowerCase() !== "back" && !continueLabel) continueLabel = buttonLabel;
      }
    });
    const pageContext: GossFieldConversionContext = {
      issues,
      actions,
      skippedTypes,
      keys,
      visibility,
      requiredRules,
      readOnlyRules,
      fieldHandlersUnsupported,
      resolveField,
      checkboxValues,
      fieldScripts,
      registerScript: (plan, field) => registerPlan(plan, { page, field, scope: "field" }),
    };
    for (const rawField of page.FIELDS ?? []) {
      const converted = convertField(rawField, pageName, pageContext);
      if (converted) fields.push(converted);
    }
    if (fields.length === 0) {
      issues.push({ severity: "warning", code: "goss-page-empty", message: `Page "${pageName}" has no convertible questions and was omitted.`, path: pageName });
      continue;
    }
    const idBase = toFieldIdentifier(stringValue(page.ID) ?? pageName, `page_${sections.length + 1}`);
    let id = idBase;
    let suffix = 2;
    while (usedSections.has(id)) {
      id = `${idBase}_${suffix}`;
      suffix += 1;
    }
    usedSections.add(id);
    pageSectionIds.set(page, id);
    for (const plan of pageScripts.get(page) ?? []) plan.source.sectionId = id;
    const ownScripts = pageOwnScripts.get(page) ?? [];
    sections.push({
      id,
      title,
      fields,
      extensions: {
        goss: {
          pageId: page.ID,
          pageName: page.NAME,
          optional: propValue(page.PROPERTIES, "OPTIONAL"),
          ...(pageHandlersTranslated.has(page) && pageHandlersTranslated.get(page) === false
            ? { pageInitHandler: propValue(page.PROPERTIES, "PAGEINITHANDLER") }
            : {}),
          ...(ownScripts.length > 0 ? { scripts: ownScripts } : {}),
        },
      },
    });
  }

  // Handler assignments (for example updateFieldValue) become computed fields.
  const applyAssignmentsToFields = (fields: FormField[]): void => {
    for (const field of fields) {
      const expression = valueAssignments.get(field.key);
      if (expression) {
        field.formula = expression;
        field.readOnly = true;
        field.extensions = {
          ...(field.extensions ?? {}),
          goss: { ...((field.extensions?.goss as Record<string, unknown> | undefined) ?? {}), computedByHandler: true },
        };
      }
      if (field.children?.length) applyAssignmentsToFields(field.children);
    }
  };
  for (const section of sections) applyAssignmentsToFields(section.fields);

  const pageProps: Record<string, unknown> = {};
  for (const [name, property] of Object.entries(formRaw.PROPERTIES ?? {})) {
    if (name === "FORMINITHANDLER") continue;
    pageProps[name] = property.VALUE;
  }
  const initHandler = stringValue(formRaw.PROPERTIES?.FORMINITHANDLER?.VALUE);
  if (initHandler && initHandler.trim() !== "") {
    issues.push({
      severity: "warning",
      code: "goss-form-init-script",
      message: "GOSS form init handler is JavaScript and was preserved in metadata rather than converted.",
      path: "FORM.FORMINITHANDLER",
    });
    const plan = planGossScript(initHandler, {
      trigger: "load",
      scriptName: "FORMINITHANDLER",
      path: "FORM.FORMINITHANDLER",
      resolveField,
      checkboxValues,
    });
    registerPlan(plan, { scope: "form" });
  }

  const title = stringValue(formRaw.TITLE) ?? stringValue(propValue(formRaw.PROPERTIES, "TITLE")) ?? stringValue(parsed.attributes.name) ?? stringValue(formRaw.NAME) ?? "Untitled GOSS form";
  const name = stringValue(formRaw.NAME) ?? stringValue(parsed.attributes.name) ?? title;
  const form: FormDefinition = {
    format: FORM_FORMAT,
    version: FORM_VERSION,
    id: stringValue(parsed.attributes.id) ?? stringValue(formRaw.ID) ?? name,
    name,
    title,
    sections,
  };
  if (parsed.description && parsed.description !== title) form.description = parsed.description;
  const emailAction = actions.emails.find((email) => stringValue(email.to));
  const to = emailAction ? stringValue(emailAction.to) : undefined;
  if (actions.messages.length > 0 || continueLabel || to) {
    form.submission = {};
    if (actions.messages.length > 0) form.submission.message = actions.messages[actions.messages.length - 1];
    if (continueLabel) form.submission.continueLabel = continueLabel;
    if (to) {
      form.submission.emailRecipients = to
        .split(/[;,]/)
        .map((value) => value.trim())
        .filter(Boolean);
    }
    const from = emailAction ? stringValue(emailAction.from) : undefined;
    if (from) form.submission.replyTo = from;
    if (!form.submission.continueLabel) form.submission.continueLabel = "Submit";
  }
  form.metadata = {
    source: {
      vendor: "goss",
      formId: stringValue(parsed.attributes.id) ?? stringValue(formRaw.ID) ?? name,
      formName: name,
      version: parsed.icmVersion,
      sourceUrl: options.sourceUrl,
      retrievedAt: options.retrievedAt,
    },
    extensions: {
      goss: {
        attributes: parsed.attributes,
        icmVersion: parsed.icmVersion,
        description: parsed.description,
        family: formRaw.FAMILY,
        familyId: formRaw.FAMILYID,
        access: formRaw.ACCESS,
        properties: pageProps,
        ...(initHandler && initHandler.trim() !== "" ? { formInitHandler: initHandler } : {}),
        ...(formScripts.length > 0 ? { scripts: formScripts } : {}),
        actions,
        skippedTypes: [...skippedTypes],
        checkboxValues: Object.fromEntries(checkboxValues),
      },
    },
    scripts: allScripts,
    ...(issues.length ? { conversion: issues } : {}),
  };
  form.flow = buildGossFlow(pages, pageSectionIds, actions, form);
  return { form, sourceFormat: "goss", issues };
}

/** Parse a GOSS XML export and convert it to a converted form. */
export function convertGossXml(source: string, options: { sourceUrl?: string; retrievedAt?: string } = {}): ConversionResult<FormDefinition> {
  let parsed: ParsedGossXml;
  try {
    parsed = parseGossXml(source);
  } catch (error) {
    throw new Error(`Could not parse GOSS form: ${error instanceof Error ? error.message : String(error)}`);
  }
  return convertGossDocument(parsed, options);
}

/** Cheap content sniff used by the unified importer. */
export function looksLikeGossXml(value: unknown): boolean {
  return typeof value === "string" && /^\s*<\?xml[\s\S]*?<icm\b|<icm\b/i.test(value) && /FORM/.test(value);
}
