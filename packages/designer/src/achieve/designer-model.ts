import type { AchieveField, AchieveForm, AchieveSection, FormTree } from "@crownforms/core";

export type DesignerNodeKind = "section" | "field" | "subform";

export interface DesignerNode {
  id: string;
  kind: DesignerNodeKind;
  label: string;
  dataName?: string;
  type?: string;
  /** Path shown in the inspector header, e.g. `Enquiry details / occupant`. */
  path: string;
  children: DesignerNode[];
  raw: unknown;
  field?: AchieveField;
  section?: AchieveSection;
  formName: string;
  formRef?: string | null;
  sectionIndex?: number;
  fieldIndex?: number;
  /** Root form metadata copied onto every node for convenience in editors. */
  rootFormName?: string;
  rootFormDescription?: string;
  subformId?: string;
  repeatable?: boolean;
  flags: string[];
  issues: string[];
}

export interface DesignerModel {
  nodes: DesignerNode[];
  flat: Map<string, DesignerNode>;
  stats: {
    sections: number;
    fields: number;
    subformReferences: number;
    loadedSubforms: number;
    types: Record<string, number>;
    expressions: number;
  };
}

export function fieldTypeLabel(type: string | undefined): string {
  if (!type) return "Field";
  const labels: Record<string, string> = {
    text: "Text",
    textarea: "Textarea",
    richText: "Rich text",
    html: "HTML",
    staticText: "Static text",
    radio: "Radio",
    checkbox: "Checkbox",
    select: "Select",
    date: "Date",
    datetime: "Date/time",
    time: "Time",
    number: "Number",
    upload: "Upload",
    subform: "Subform",
    autoLookup: "Auto lookup",
    button: "Button",
    line: "Divider",
    spacer: "Spacer",
    hidden: "Hidden",
    password: "Password",
    range: "Range",
    mapSingle: "Map",
    mapMultiple: "Map (multiple)",
  };
  return labels[type] ?? type;
}

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function fieldFlags(field: AchieveField): string[] {
  const props = field.props;
  const flags: string[] = [];
  if (props.mandatory === true || props.mandatory === "true") flags.push("Required");
  if (hasText(props.mandatoryCondition)) flags.push("Conditionally required");
  if (hasText(props.displayCondition)) flags.push("Conditional visibility");
  if (hasText(props.selectCondition)) flags.push("Select condition");
  if (props.readOnly === true || hasText(props.readonlyCondition)) flags.push("Read only");
  if (hasText(props.validationCondition)) flags.push("Custom validation");
  if (hasText(props.validationMask)) flags.push("Pattern mask");
  if (hasText(props.lookup)) flags.push("Lookup");
  if (props.repeatable === true || props.repeatable === "true") flags.push("Repeatable");
  if (props.summaryField === true || props.summaryField === "true") flags.push("In summary");
  if (props.hidden === true || props.hidden === "true") flags.push("Initially hidden");
  return flags;
}

function fieldIssues(field: AchieveField): string[] {
  const issues: string[] = [];
  const label = (field.props.label ?? "").trim();
  const dataName = (field.props.dataName ?? "").trim();
  if (!label && !["html", "staticText", "line", "subform", "autoLookup"].includes(field.type)) {
    issues.push("This field has no visible label.");
  }
  if (label && /^[a-z][A-Za-z0-9_]*$/.test(label) && /[A-Z]/.test(label)) {
    issues.push("Label looks like an internal data name (camelCase); check whether it is authored copy.");
  }
  if (!dataName) issues.push("No dataName is defined, so the value cannot be addressed by tokens.");
  if (field.type === "html" || field.type === "staticText") {
    const content = typeof field.props.content === "string" ? field.props.content : "";
    if (/<script|on\w+\s*=|javascript:/i.test(content)) {
      issues.push("Source HTML contains active content. The renderer sanitises it before display.");
    }
  }
  return issues;
}

function countExpressions(field: AchieveField): number {
  const props = field.props;
  let count = 0;
  for (const key of ["displayCondition", "mandatoryCondition", "readonlyCondition", "validationCondition", "selectCondition", "lookupCondition"] as const) {
    if (hasText(props[key])) count += 1;
  }
  return count;
}

export function buildDesignerModel(tree: FormTree): DesignerModel {
  const flat = new Map<string, DesignerNode>();
  const types: Record<string, number> = {};
  const stats = {
    sections: 0,
    fields: 0,
    subformReferences: 0,
    loadedSubforms: Object.keys(tree.subforms ?? {}).length,
    types,
    expressions: 0,
  };

  const buildForm = (
    form: AchieveForm,
    idPrefix: string,
    pathPrefix: string,
    formChain: string[],
    formRef: string | null,
  ): DesignerNode[] => {
    const nodes: DesignerNode[] = [];
    form.sections.forEach((section, sectionIndex) => {
      const sectionId = `${idPrefix}/s${sectionIndex}`;
      const sectionPath = pathPrefix ? `${pathPrefix} / ${section.name}` : section.name;
      const sectionNode: DesignerNode = {
        id: sectionId,
        kind: "section",
        label: section.name || `Section ${sectionIndex + 1}`,
        path: sectionPath,
        children: [],
        raw: section,
        section,
        formName: form.formName,
        formRef,
        sectionIndex,
        flags: [],
        issues: [],
      };
      if (hasText(section.props?.displayCondition)) {
        sectionNode.flags.push("Conditional visibility");
        stats.expressions += 1;
      }
      if (hasText(section.props?.validation)) {
        sectionNode.flags.push("Section validation");
        stats.expressions += 1;
      }
      const sectionFields = section.fields ?? [];
      // Hide implementation-only content fields from the section count noise but keep them inspectable.
      sectionNode.children = sectionFields.map((field, fieldIndex) => {
        const fieldId = `${sectionId}/f${fieldIndex}`;
        const dataName = (field.props.dataName ?? "").trim();
        const label = (field.props.label ?? "").trim() || dataName || `Field ${fieldIndex + 1}`;
        const fieldPath = `${sectionPath} / ${label}`;
        stats.fields += 1;
        const type = field.type || "unknown";
        types[type] = (types[type] ?? 0) + 1;
        stats.expressions += countExpressions(field);

        const isSubform = type === "subform";
        const formId = isSubform ? String(field.props.formId ?? "").trim() : undefined;
        const flags = fieldFlags(field);
        const issues = fieldIssues(field);
        let children: DesignerNode[] = [];
        let repeatable = false;

        if (isSubform) {
          stats.subformReferences += 1;
          repeatable = field.props.repeatable === true || field.props.repeatable === "true";
          const subform = formId ? tree.subforms?.[formId] : undefined;
          if (!formId || !subform) {
            issues.push(`Referenced subform ${formId || "(missing formId)"} is not loaded.`);
          } else if (formChain.includes(formId) || formChain.length >= 8) {
            issues.push("Subform nesting forms a cycle or exceeds the inspection depth.");
          } else {
            children = buildForm(
              subform,
              `${fieldId}/sub`,
              `${fieldPath} › ${subform.formName}`,
              [...formChain, formId],
              formId,
            );
          }
        }

        const node: DesignerNode = {
          id: fieldId,
          kind: isSubform ? "subform" : "field",
          label,
          dataName: dataName || undefined,
          type,
          path: fieldPath,
          children,
          raw: field,
          field,
          formName: form.formName,
          formRef,
          sectionIndex,
          fieldIndex,
          subformId: formId,
          repeatable,
          flags,
          issues,
        };
        return node;
      });
      sectionNode.children.forEach(function register(child) {
        const registerNode = (candidate: DesignerNode): void => {
          flat.set(candidate.id, candidate);
          candidate.children.forEach(registerNode);
        };
        registerNode(child);
      });
      flat.set(sectionNode.id, sectionNode);
      stats.sections += 1;
      nodes.push(sectionNode);
    });
    return nodes;
  };

  const nodes = buildForm(tree.root, "form", "", [tree.root.props?.id ?? "root"], null);
  const annotateRootForm = (list: DesignerNode[]): void => {
    for (const node of list) {
      node.rootFormName = tree.root.formName;
      node.rootFormDescription = tree.root.formDescription ?? "";
      annotateRootForm(node.children);
    }
  };
  annotateRootForm(nodes);
  return { nodes, flat, stats };
}

const NON_TOKEN_TYPES = new Set(["html", "staticText", "line", "button", "subform"]);
const CHOICE_TYPES = new Set(["radio", "checkbox", "select"]);

/** Build the token menu used by formula autocomplete, help and the visual builder. */
export function collectFormulaTokens(tree: FormTree): Array<{ path: string; label: string; kind: "field" | "builtin" | "query" }> {
  const output: Array<{ path: string; label: string; kind: "field" | "builtin" | "query" }> = [];
  const seen = new Set<string>();
  const add = (path: string, label: string, kind: "field" | "builtin" | "query") => {
    if (!path || seen.has(path)) return;
    seen.add(path);
    output.push({ path, label, kind });
  };

  add("today", "Today's date (YYYY-MM-DD)", "builtin");
  add("now", "Current date and time", "builtin");
  add("current_time", "Current time (HH:mm:ss)", "builtin");
  add("current_date", "Current date (YYYY-MM-DD)", "builtin");
  add("current_datetime", "Current date and time", "builtin");
  add("current_day", "Current weekday name", "builtin");
  add("product1", "Product context (self/service)", "builtin");
  add("form_name", "Current form name", "builtin");
  add("querystring:ref", "Query parameter: ref", "query");
  add("querystring:subject", "Query parameter: subject", "query");

  const visitedForms = new Set<string>();
  const walkForm = (form: AchieveForm, prefix: string, formKey: string, depth: number): void => {
    if (depth > 8) return;
    const chainKey = `${formKey}:${prefix}`;
    if (visitedForms.has(chainKey)) return;
    visitedForms.add(chainKey);
    for (const section of form.sections ?? []) {
      for (const field of section.fields ?? []) {
        const dataName = (field.props.dataName ?? "").trim();
        if (!dataName) continue;
        const path = prefix ? `${prefix}/${dataName}` : dataName;
        const label = (field.props.label ?? dataName).trim();
        if (field.type === "subform") {
          const subformId = String(field.props.formId ?? "").trim();
          const subform = subformId ? tree.subforms?.[subformId] : undefined;
          if (subform) walkForm(subform, path, subformId, depth + 1);
          continue;
        }
        if (NON_TOKEN_TYPES.has(field.type)) continue;
        add(path, label, "field");
        if (CHOICE_TYPES.has(field.type)) {
          add(`${path}:display`, `${label} (display text)`, "field");
          add(`${path}:label`, `${label} (label)`, "field");
        }
      }
    }
  };
  walkForm(tree.root, "", tree.root.props?.id ?? "root", 0);
  return output;
}

/** Filter the inspection tree while keeping ancestors of matching nodes. */
export function filterDesignerNodes(nodes: DesignerNode[], rawQuery: string): DesignerNode[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return nodes;
  const matches = (node: DesignerNode): boolean =>
    [node.label, node.dataName ?? "", node.type ?? "", node.subformId ?? "", node.path].some((value) => value.toLowerCase().includes(query));
  const filterNode = (node: DesignerNode): DesignerNode | null => {
    if (matches(node)) return node;
    const children = node.children.map(filterNode).filter((child): child is DesignerNode => child !== null);
    if (children.length === 0) return null;
    return { ...node, children };
  };
  return nodes.map(filterNode).filter((node): node is DesignerNode => node !== null);
}

/** All branch ids, used to open the whole tree by default. */
export function collectBranchIds(nodes: DesignerNode[]): string[] {
  const ids: string[] = [];
  const walk = (list: DesignerNode[]): void => {
    for (const node of list) {
      if (node.children.length > 0) {
        ids.push(node.id);
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return ids;
}

export function countTreeNodes(nodes: DesignerNode[]): number {
  return nodes.reduce((total, node) => total + 1 + countTreeNodes(node.children), 0);
}
