import type { AchieveChoice, AchieveField, AchieveForm, FormTree } from "@crownforms/core";
import { CHOICE_TYPES, CONTENT_TYPES, DEFAULT_VALUE_TYPES, LAYOUT_TYPES, type DefaultValueTypeOption } from "./constants";
import { cloneTree, createBlankTree, newAchieveId, newSection, newTextField } from "./designer-store";

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function fieldDataName(field: AchieveField | undefined): string {
  return asTrimmedString(field?.props?.dataName);
}

export function fieldLabel(field: AchieveField | undefined): string {
  return asTrimmedString(field?.props?.label) || fieldDataName(field) || "Field";
}

/* -------------------------------------------------------------------------- */
/* Subform definitions                                                        */
/* -------------------------------------------------------------------------- */

function collectUsedSubformIds(tree: FormTree): Set<string> {
  const used = new Set<string>();
  const add = (value: unknown) => {
    const text = asTrimmedString(value);
    if (text) used.add(text);
  };
  add(tree.root.props?.id);
  for (const [id, form] of Object.entries(tree.subforms ?? {})) {
    add(id);
    add(form.props?.id);
  }
  const scanForm = (form: AchieveForm): void => {
    for (const section of form.sections ?? []) {
      for (const field of section.fields ?? []) {
        if (field.type === "subform") {
          add(field.props.formId);
          add(field.props.form);
        }
      }
    }
  };
  scanForm(tree.root);
  for (const subform of Object.values(tree.subforms ?? {})) scanForm(subform);
  return used;
}

export function uniqueSubformId(tree: FormTree, preferred?: string): string {
  const used = collectUsedSubformIds(tree);
  const wanted = asTrimmedString(preferred);
  if (wanted && !used.has(wanted)) return wanted;
  if (wanted) {
    let suffix = 2;
    let candidate = `${wanted}-${suffix}`;
    while (used.has(candidate)) {
      suffix += 1;
      candidate = `${wanted}-${suffix}`;
    }
    return candidate;
  }
  let id = newAchieveId("AF-Form");
  while (used.has(id)) id = newAchieveId("AF-Form");
  return id;
}

function regenerateIdsInForm(form: AchieveForm): void {
  const visitField = (field: AchieveField): void => {
    if (isPlainObject(field) && "id" in field) field.id = newAchieveId("AF-Field");
    if (field.type === "subform") return;
    // Raw Achieve fields do not normally carry nested fields, but preserve any custom nesting.
    const nested = (field as { fields?: AchieveField[] }).fields;
    if (Array.isArray(nested)) nested.forEach(visitField);
  };
  for (const section of form.sections ?? []) {
    section.id = newAchieveId("AF-Section");
    for (const field of section.fields ?? []) visitField(field);
  }
}

export interface CreateSubformInput {
  name?: string;
  description?: string;
  /** Existing subform id to deep-clone as the starting point. */
  cloneFrom?: string;
  /** Optional preferred id; adjusted to stay unique. */
  id?: string;
}

/** Create a new subform definition in `tree.subforms` and return its generated id. */
export function createSubform(tree: FormTree, input: CreateSubformInput = {}): { tree: FormTree; id: string } {
  const next = cloneTree(tree);
  next.subforms = next.subforms ?? {};
  const id = uniqueSubformId(next, input.id);
  const source = input.cloneFrom ? next.subforms[input.cloneFrom] : undefined;
  let form: AchieveForm;
  if (source) {
    form = deepClone(source);
    const name = asTrimmedString(input.name);
    form.formName = name || `${source.formName || "Subform"} (copy)`;
    form.formDescription = input.description !== undefined ? input.description : source.formDescription ?? "";
    form.props = { ...(form.props ?? {}), id, isSubform: true };
    regenerateIdsInForm(form);
  } else {
    const name = asTrimmedString(input.name) || "Subform";
    const base = createBlankTree(name, input.description ?? "").root;
    base.props = { ...(base.props ?? {}), id, isSubform: true };
    const firstSection = base.sections[0] ?? newSection("Section 1");
    base.sections = [{ ...firstSection, name: firstSection.name || "Section 1", fields: [] }];
    form = base;
  }
  next.subforms[id] = form;
  return { tree: next, id };
}

/** Clone an existing subform definition under a new id. */
export function cloneSubform(
  tree: FormTree,
  sourceId: string,
  name?: string,
): { tree: FormTree; id: string | null } {
  const source = tree.subforms?.[sourceId];
  if (!source) return { tree, id: null };
  const result = createSubform(tree, {
    cloneFrom: sourceId,
    name: name && name.trim() ? name : `${source.formName || "Subform"} (copy)`,
    description: source.formDescription ?? "",
  });
  return { tree: result.tree, id: result.id };
}

export function updateSubformMeta(
  tree: FormTree,
  subformId: string,
  patch: { formName?: string; formDescription?: string },
): FormTree {
  if (!tree.subforms?.[subformId]) return tree;
  const next = cloneTree(tree);
  const form = next.subforms[subformId]!;
  if (patch.formName !== undefined) form.formName = patch.formName;
  if (patch.formDescription !== undefined) form.formDescription = patch.formDescription;
  return next;
}

/* -------------------------------------------------------------------------- */
/* Sections and fields on the owning form                                     */
/* -------------------------------------------------------------------------- */

export function getFormByRef(tree: FormTree, formRef: string | null | undefined): AchieveForm | undefined {
  return formRef ? tree.subforms?.[formRef] : tree.root;
}

export function addSectionToForm(
  tree: FormTree,
  formRef: string | null | undefined,
  name?: string,
): { tree: FormTree; sectionIndex: number; name: string } {
  const target = getFormByRef(tree, formRef);
  if (!target) return { tree, sectionIndex: -1, name: "" };
  const next = cloneTree(tree);
  const form = getFormByRef(next, formRef)!;
  form.sections = form.sections ?? [];
  const sectionName = (name ?? "").trim() || `Section ${form.sections.length + 1}`;
  form.sections.push(newSection(sectionName));
  return { tree: next, sectionIndex: form.sections.length - 1, name: sectionName };
}

/** Every dataName declared anywhere in a single form definition (root or one subform). */
export function collectFormDataNames(form: AchieveForm | undefined): Set<string> {
  const names = new Set<string>();
  for (const section of form?.sections ?? []) {
    for (const field of section.fields ?? []) {
      const name = fieldDataName(field);
      if (name) names.add(name);
    }
  }
  return names;
}

/** Generate a dataName that does not collide anywhere in the owning form. */
export function uniqueFieldDataName(form: AchieveForm | undefined, preferred = "newField"): string {
  const used = collectFormDataNames(form);
  const base = preferred.trim() || "newField";
  if (!used.has(base)) return base;
  const match = /^(.*?)(\d+)$/.exec(base);
  const stem = match ? match[1]! : base;
  let suffix = match ? Number(match[2]) + 1 : 2;
  let candidate = `${stem}${suffix}`;
  while (used.has(candidate)) {
    suffix += 1;
    candidate = `${stem}${suffix}`;
  }
  return candidate;
}

export function addFieldToFormSection(
  tree: FormTree,
  formRef: string | null | undefined,
  sectionIndex: number,
  options: { label?: string; preferredDataName?: string; summary?: boolean } = {},
): { tree: FormTree; dataName: string; fieldIndex: number } {
  const target = getFormByRef(tree, formRef);
  const targetSection = target?.sections?.[sectionIndex];
  if (!target || !targetSection) return { tree, dataName: "", fieldIndex: -1 };
  const next = cloneTree(tree);
  const form = getFormByRef(next, formRef)!;
  const section = form.sections[sectionIndex]!;
  section.fields = section.fields ?? [];
  const dataName = uniqueFieldDataName(form, options.preferredDataName ?? `newField${section.fields.length + 1}`);
  const field = newTextField(options.label ?? "New question", dataName, 0);
  field.props.dataName = dataName;
  if (options.summary !== false) field.props.summaryField = true;
  section.fields.push(field);
  return { tree: next, dataName, fieldIndex: section.fields.length - 1 };
}

/* -------------------------------------------------------------------------- */
/* Reference-aware rename                                                     */
/* -------------------------------------------------------------------------- */

export interface FieldLocation {
  formRef: string | null;
  sectionIndex: number;
  fieldIndex: number;
}

const REFERENCE_PROP_KEYS = new Set([
  "displayCondition",
  "mandatoryCondition",
  "readonlyCondition",
  "validationCondition",
  "selectCondition",
  "lookupCondition",
  "visibilityCondition",
  "validation",
  "defaultValue",
  "defaultValueText",
  "calculation",
  "formula",
  "condition",
  "when",
  "richModeCalculation",
]);

function isReferencePropKey(key: string): boolean {
  if (REFERENCE_PROP_KEYS.has(key)) return true;
  if (/(?:condition|formula|calculation|expression)$/i.test(key)) return true;
  return false;
}

function joinChainVariants(chain: string[]): string[] {
  if (chain.length === 0) return [];
  let variants: string[] = [chain[0]!];
  for (let index = 1; index < chain.length; index += 1) {
    const segment = chain[index]!;
    const next: string[] = [];
    for (const prefix of variants) {
      next.push(`${prefix}/${segment}`, `${prefix}:${segment}`);
    }
    variants = next;
  }
  return variants;
}

/** Find chains of subform field dataNames that lead from the root to a form reference. */
function findSubformParentChains(tree: FormTree, formRef: string, depth = 0): string[][] {
  const chains: string[][] = [];
  const visited = new Set<string>();
  const walkForm = (form: AchieveForm, chain: string[], currentDepth: number): void => {
    if (currentDepth > 8) return;
    for (const section of form.sections ?? []) {
      for (const field of section.fields ?? []) {
        if (field.type !== "subform") continue;
        const ref = asTrimmedString(field.props.formId) || asTrimmedString(field.props.form);
        const dataName = fieldDataName(field);
        const nextChain = dataName ? [...chain, dataName] : chain;
        if (ref === formRef) {
          chains.push(nextChain);
          continue;
        }
        if (!ref || visited.has(ref) || currentDepth >= 8) continue;
        const target = tree.subforms?.[ref];
        if (!target) continue;
        visited.add(ref);
        walkForm(target, nextChain, currentDepth + 1);
        visited.delete(ref);
      }
    }
  };
  walkForm(tree.root, [], depth);
  return chains;
}

function renameTokenPath(
  path: string,
  oldName: string,
  newName: string,
  prefixCandidates: string[],
  renameSubformPrefix: boolean,
): string {
  if (path === oldName) return newName;
  if (renameSubformPrefix && (path.startsWith(`${oldName}/`) || path.startsWith(`${oldName}:`))) {
    return `${newName}${path.slice(oldName.length)}`;
  }
  for (const prefix of prefixCandidates) {
    for (const separator of ["/", ":"]) {
      const candidate = `${prefix}${separator}${oldName}`;
      if (path === candidate) return `${prefix}${separator}${newName}`;
      if (path.startsWith(`${candidate}/`) || path.startsWith(`${candidate}:`)) {
        return `${prefix}${separator}${newName}${path.slice(candidate.length)}`;
      }
    }
  }
  return path;
}

function transformTokenContent(
  token: string,
  oldName: string,
  newName: string,
  prefixCandidates: string[],
  renameSubformPrefix: boolean,
): string {
  const leading = token.match(/^\s*/)?.[0] ?? "";
  const trailing = token.match(/\s*$/)?.[0] ?? "";
  const core = token.trim();
  if (!core) return token;
  const suffixMatch = /^(.*?)(:(?:display|label))$/i.exec(core);
  const path = suffixMatch ? suffixMatch[1]! : core;
  const suffix = suffixMatch ? suffixMatch[2]! : "";
  const renamed = renameTokenPath(path, oldName, newName, prefixCandidates, renameSubformPrefix);
  if (renamed === path) return token;
  return `${leading}${renamed}${suffix}${trailing}`;
}

function rewriteAchieveTokens(
  source: string,
  oldName: string,
  newName: string,
  prefixCandidates: string[],
  renameSubformPrefix: boolean,
): string {
  let output = "";
  let index = 0;
  while (index < source.length) {
    const char = source[index]!;
    if (char === "'" || char === '"') {
      const quote = char;
      output += char;
      index += 1;
      while (index < source.length) {
        const current = source[index]!;
        output += current;
        index += 1;
        if (current === "\\" && index < source.length) {
          output += source[index]!;
          index += 1;
          continue;
        }
        if (current === quote) {
          // SQL-style doubled quotes stay inside the literal.
          if (source[index] === quote) {
            output += source[index]!;
            index += 1;
            continue;
          }
          break;
        }
      }
      continue;
    }
    if (char === "{") {
      const close = source.indexOf("}", index + 1);
      if (close === -1) {
        output += source.slice(index);
        break;
      }
      const token = source.slice(index + 1, close);
      output += `{${transformTokenContent(token, oldName, newName, prefixCandidates, renameSubformPrefix)}}`;
      index = close + 1;
      continue;
    }
    output += char;
    index += 1;
  }
  return output;
}

function isIdentifierStart(char: string): boolean {
  return /[A-Za-z_]/.test(char);
}

function isIdentifierPart(char: string): boolean {
  return /[A-Za-z0-9_]/.test(char);
}

function rewriteCrownIdentifiers(source: string, oldName: string, newName: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(oldName)) return source;
  let output = "";
  let index = 0;
  while (index < source.length) {
    const char = source[index]!;
    if (char === "'" || char === '"') {
      const quote = char;
      output += char;
      index += 1;
      while (index < source.length) {
        const current = source[index]!;
        output += current;
        index += 1;
        if (current === "\\" && index < source.length) {
          output += source[index]!;
          index += 1;
          continue;
        }
        if (current === quote) {
          if (source[index] === quote) {
            output += source[index]!;
            index += 1;
            continue;
          }
          break;
        }
      }
      continue;
    }
    if (char === "{") {
      const close = source.indexOf("}", index + 1);
      if (close === -1) {
        output += source.slice(index);
        break;
      }
      output += source.slice(index, close + 1);
      index = close + 1;
      continue;
    }
    if (isIdentifierStart(char)) {
      let end = index + 1;
      while (end < source.length && isIdentifierPart(source[end]!)) end += 1;
      const identifier = source.slice(index, end);
      output += identifier === oldName ? newName : identifier;
      index = end;
      continue;
    }
    output += char;
    index += 1;
  }
  return output;
}

function rewriteReferenceString(
  source: string,
  oldName: string,
  newName: string,
  prefixCandidates: string[],
  renameSubformPrefix: boolean,
): string {
  const withTokens = rewriteAchieveTokens(source, oldName, newName, prefixCandidates, renameSubformPrefix);
  return rewriteCrownIdentifiers(withTokens, oldName, newName);
}

function renameReferenceInRecord(
  record: unknown,
  oldName: string,
  newName: string,
  prefixCandidates: string[],
  renameSubformPrefix: boolean,
  seen = new Set<unknown>(),
): void {
  if (!record || typeof record !== "object") return;
  if (seen.has(record)) return;
  seen.add(record);
  if (Array.isArray(record)) {
    for (const item of record) renameReferenceInRecord(item, oldName, newName, prefixCandidates, renameSubformPrefix, seen);
    return;
  }
  const object = record as Record<string, unknown>;
  for (const [key, value] of Object.entries(object)) {
    if (typeof value === "string" && isReferencePropKey(key)) {
      object[key] = rewriteReferenceString(value, oldName, newName, prefixCandidates, renameSubformPrefix);
    } else if (value && typeof value === "object") {
      renameReferenceInRecord(value, oldName, newName, prefixCandidates, renameSubformPrefix, seen);
    }
  }
}

function renameAliasKeyOrValue(
  value: string,
  oldName: string,
  newName: string,
  prefixCandidates: string[],
  renameSubformPrefix: boolean,
): string {
  // Alias maps use normalized identifiers with separators such as `_` or `/`.
  if (value === oldName) return newName;
  if (renameSubformPrefix && (value.startsWith(`${oldName}/`) || value.startsWith(`${oldName}:`))) {
    return `${newName}${value.slice(oldName.length)}`;
  }
  for (const prefix of prefixCandidates) {
    for (const separator of ["/", ":", "_"]) {
      const prefixWithSeparator = prefix.replace(/[/:]/g, separator);
      const candidate = `${prefixWithSeparator}${separator}${oldName}`;
      if (value === candidate) return `${prefixWithSeparator}${separator}${newName}`;
      if (value.startsWith(`${candidate}${separator}`)) {
        return `${prefixWithSeparator}${separator}${newName}${value.slice(candidate.length)}`;
      }
    }
  }
  return value;
}

function renameAliasesDeep(
  record: unknown,
  oldName: string,
  newName: string,
  prefixCandidates: string[],
  renameSubformPrefix: boolean,
  seen = new Set<unknown>(),
): void {
  if (!record || typeof record !== "object") return;
  if (seen.has(record)) return;
  seen.add(record);
  if (Array.isArray(record)) {
    for (const item of record) renameAliasesDeep(item, oldName, newName, prefixCandidates, renameSubformPrefix, seen);
    return;
  }
  const object = record as Record<string, unknown>;
  for (const key of ["aliases", "fieldAliases", "tokenPaths"]) {
    const map = object[key];
    if (!isPlainObject(map)) continue;
    const updated: Record<string, unknown> = {};
    for (const [aliasKey, aliasValue] of Object.entries(map)) {
      const nextKey = renameAliasKeyOrValue(aliasKey, oldName, newName, prefixCandidates, renameSubformPrefix);
      const nextValue = typeof aliasValue === "string"
        ? renameAliasKeyOrValue(aliasValue, oldName, newName, prefixCandidates, renameSubformPrefix)
        : aliasValue;
      updated[nextKey] = nextValue;
    }
    object[key] = updated;
  }
  for (const value of Object.values(object)) {
    if (value && typeof value === "object") {
      renameAliasesDeep(value, oldName, newName, prefixCandidates, renameSubformPrefix, seen);
    }
  }
}

function renameExtensionMetadata(
  record: unknown,
  oldName: string,
  newName: string,
  isTargetField: boolean,
  prefixCandidates: string[],
  renameSubformPrefix: boolean,
  seen = new Set<unknown>(),
): void {
  if (!record || typeof record !== "object") return;
  if (seen.has(record)) return;
  seen.add(record);
  if (Array.isArray(record)) {
    for (const item of record) {
      renameExtensionMetadata(item, oldName, newName, false, prefixCandidates, renameSubformPrefix, seen);
    }
    return;
  }
  const object = record as Record<string, unknown>;
  const updateTargetExtension = (container: Record<string, unknown> | null): void => {
    if (!container || !isPlainObject(container.extensions)) return;
    const achieve = isPlainObject(container.extensions.achieve) ? container.extensions.achieve : null;
    if (!achieve) return;
    if (achieve.sourceName === oldName) achieve.sourceName = newName;
    if (isPlainObject(achieve.properties) && achieve.properties.dataName === oldName) {
      achieve.properties.dataName = newName;
    }
    if (isPlainObject(achieve.properties)) {
      renameReferenceInRecord(achieve.properties, oldName, newName, prefixCandidates, renameSubformPrefix);
      renameAliasesDeep(achieve.properties, oldName, newName, prefixCandidates, renameSubformPrefix);
    }
  };
  if (isTargetField) {
    updateTargetExtension(object);
    if (isPlainObject(object.props)) updateTargetExtension(object.props);
  }
  if (isTargetField && object.sourceName === oldName) object.sourceName = newName;
  if (typeof object.sourcePath === "string") {
    const path = object.sourcePath;
    const segments = path.split("/");
    if (segments[segments.length - 1] === oldName && (isTargetField || path === oldName)) {
      segments[segments.length - 1] = newName;
      object.sourcePath = segments.join("/");
    } else if (renameSubformPrefix && path.startsWith(`${oldName}/`)) {
      object.sourcePath = `${newName}${path.slice(oldName.length)}`;
    }
  }
  if (isTargetField && isPlainObject(object.properties)) {
    if (object.properties.dataName === oldName) object.properties.dataName = newName;
  }
  for (const [key, value] of Object.entries(object)) {
    if (key === "properties" && isTargetField && isPlainObject(value)) {
      renameReferenceInRecord(value, oldName, newName, prefixCandidates, renameSubformPrefix);
      renameAliasesDeep(value, oldName, newName, prefixCandidates, renameSubformPrefix);
    }
    if (value && typeof value === "object" && key !== "properties") {
      renameExtensionMetadata(value, oldName, newName, false, prefixCandidates, renameSubformPrefix, seen);
    }
  }
}

export function renameFieldDataName(tree: FormTree, location: FieldLocation, rawNewName: string): FormTree {
  const newName = rawNewName.trim();
  if (!newName) return tree;
  const targetForm = getFormByRef(tree, location.formRef);
  const targetField = targetForm?.sections?.[location.sectionIndex]?.fields?.[location.fieldIndex];
  if (!targetField) return tree;
  const oldName = fieldDataName(targetField);
  if (!oldName || oldName === newName) {
    if (oldName !== newName) {
      const next = cloneTree(tree);
      const form = getFormByRef(next, location.formRef)!;
      form.sections[location.sectionIndex]!.fields![location.fieldIndex]!.props.dataName = newName;
      return next;
    }
    return tree;
  }

  const next = cloneTree(tree);
  const chains = location.formRef ? findSubformParentChains(next, location.formRef) : [[]];
  const prefixSet = new Set<string>();
  for (const chain of chains) {
    for (const variant of joinChainVariants(chain)) {
      if (variant) prefixSet.add(variant);
    }
  }
  const prefixCandidates = [...prefixSet];
  const renameSubformPrefix = targetField.type === "subform";

  const form = getFormByRef(next, location.formRef)!;
  const field = form.sections[location.sectionIndex]!.fields![location.fieldIndex]!;
  field.props.dataName = newName;
  renameExtensionMetadata(field, oldName, newName, true, prefixCandidates, renameSubformPrefix);
  renameAliasesDeep(field, oldName, newName, prefixCandidates, renameSubformPrefix);

  const allForms = [next.root, ...Object.values(next.subforms ?? {})];
  for (const candidate of allForms) {
    renameReferenceInRecord(candidate.props, oldName, newName, prefixCandidates, renameSubformPrefix);
    renameAliasesDeep(candidate, oldName, newName, prefixCandidates, renameSubformPrefix);
    for (const section of candidate.sections ?? []) {
      renameReferenceInRecord(section.props, oldName, newName, prefixCandidates, renameSubformPrefix);
      renameAliasesDeep(section, oldName, newName, prefixCandidates, renameSubformPrefix);
      renameExtensionMetadata(section, oldName, newName, false, prefixCandidates, renameSubformPrefix);
      for (const candidateField of section.fields ?? []) {
        renameReferenceInRecord(candidateField.props, oldName, newName, prefixCandidates, renameSubformPrefix);
        renameAliasesDeep(candidateField, oldName, newName, prefixCandidates, renameSubformPrefix);
        renameExtensionMetadata(candidateField, oldName, newName, false, prefixCandidates, renameSubformPrefix);
      }
    }
  }
  return next;
}

/* -------------------------------------------------------------------------- */
/* Field type changes                                                         */
/* -------------------------------------------------------------------------- */

const SUBFORM_ONLY_PROPS = [
  "formId",
  "formName",
  "form",
  "repeatable",
  "minimumRepeats",
  "maximumRepeats",
  "minimumRepeatsMessage",
  "maximumRepeatsMessage",
  "totalColumn",
  "tablePosition",
  "disableAdd",
  "disableEdit",
  "disableDelete",
  "disableAddOnCalculations",
  "popupTitle",
  "buttonText",
];

const CHOICE_ONLY_PROPS = [
  "listOfValues",
  "selectLabel",
  "allowMultiple",
  "allowOther",
  "enableFilter",
  "disableEmptyValue",
  "selectCondition",
  "minimumChoices",
  "maximumChoices",
  "minimumChoicesMessage",
  "maximumChoicesMessage",
  "tokenName",
  "listSource",
];

const UPLOAD_ONLY_PROPS = [
  "maximumNumberOfFiles",
  "maximumFileSize",
  "fileType",
  "otherExtensions",
  "fileTypeMessage",
  "maximumFileSizeMessage",
  "maximumNumberOfFilesMessage",
  "fileTypeHelpText",
  "launchCamera",
];

const LOOKUP_PROPS = ["lookup", "lookupCondition", "lookupButton", "noResultsMessage", "preventRunningOnInitialisation", "noRetryOnIntegrationFailure"];
const LOOKUP_TYPES = new Set(["autoLookup", "button", "radio", "select", "checkbox", "range"]);
const UPLOAD_TYPES = new Set(["upload"]);
const NUMBER_TYPES = new Set(["number", "range"]);
const DATE_TYPES = new Set(["date", "datetime"]);
const TIME_TYPES = new Set(["time", "datetime"]);
const RICH_CONTENT_TYPES = new Set(["html", "staticText", "richText"]);

/** List the properties that would be removed when changing a field to another type. */
export function incompatiblePropsForType(field: AchieveField, nextType: string): string[] {
  const props = field.props ?? {};
  const removed: string[] = [];
  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(props, key);
  const maybeRemove = (keys: string[], keep: boolean): void => {
    if (keep) return;
    for (const key of keys) {
      if (has(key) && !removed.includes(key)) removed.push(key);
    }
  };
  if (nextType !== "subform") {
    if (Array.isArray((field as { children?: unknown }).children) || (field as { children?: unknown }).children !== undefined) {
      removed.push("children");
    }
    if (has("children")) removed.push("children");
    maybeRemove(SUBFORM_ONLY_PROPS, false);
  }
  maybeRemove(CHOICE_ONLY_PROPS, CHOICE_TYPES.has(nextType));
  maybeRemove(UPLOAD_ONLY_PROPS, UPLOAD_TYPES.has(nextType));
  maybeRemove(LOOKUP_PROPS, LOOKUP_TYPES.has(nextType));
  if (has("listSource") && !CHOICE_TYPES.has(nextType) && nextType !== "autoLookup") {
    if (!removed.includes("listSource")) removed.push("listSource");
  }
  maybeRemove(["decimalPlaces"], NUMBER_TYPES.has(nextType));
  maybeRemove(["dateFormat", "dateFormatMessage", "displayAsSeparated", "separatedDateDefaultValue"], DATE_TYPES.has(nextType));
  maybeRemove(["timeFormat", "timeFormatMessage", "showSeconds"], TIME_TYPES.has(nextType));
  maybeRemove(["content"], RICH_CONTENT_TYPES.has(nextType));
  maybeRemove(
    ["initialZoom", "initialViewCentre", "mapTileService", "customBasemapLayer", "customLayers", "boundaryLayer", "staticMap", "showControls", "allowOutside", "showInitialMarker", "informationBubble", "disableAutoPan", "listOfPoints", "popupFields", "clustered"],
    nextType === "mapSingle" || nextType === "mapMultiple",
  );
  maybeRemove(["action"], nextType === "button");
  maybeRemove(["height"], nextType === "spacer" || nextType === "mapSingle" || nextType === "mapMultiple");
  if (LAYOUT_TYPES.has(nextType) && has("helpText")) removed.push("helpText");
  return removed;
}

/** Mutate a field to its new type, clearing properties that no longer apply. Returns removed keys. */
export function applyFieldTypeChange(field: AchieveField, nextType: string): string[] {
  const removed = incompatiblePropsForType(field, nextType);
  field.type = nextType;
  field.props = field.props ?? {};
  for (const key of removed) {
    if (key === "children") {
      delete (field as { children?: unknown }).children;
      delete field.props.children;
      continue;
    }
    delete field.props[key];
  }
  return removed;
}

/* -------------------------------------------------------------------------- */
/* Choices                                                                    */
/* -------------------------------------------------------------------------- */

export function patchChoice(choices: AchieveChoice[], index: number, patch: Partial<AchieveChoice>): AchieveChoice[] {
  if (index < 0 || index >= choices.length) return choices;
  return choices.map((choice, candidateIndex) =>
    candidateIndex === index ? { ...choice, ...patch } : choice,
  );
}

export function moveChoice(choices: AchieveChoice[], index: number, delta: -1 | 1): AchieveChoice[] {
  const target = index + delta;
  if (index < 0 || index >= choices.length || target < 0 || target >= choices.length) return choices;
  const next = [...choices];
  const current = next[index]!;
  const other = next[target]!;
  next[index] = other;
  next[target] = current;
  return next;
}

export function generateChoiceValue(label: string, usedValues?: Iterable<string>): string {
  const used = new Set<string>();
  for (const value of usedValues ?? []) used.add(String(value));
  const base =
    label
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 60) || "option";
  if (!used.has(base)) return base;
  let suffix = 2;
  let candidate = `${base}_${suffix}`;
  while (used.has(candidate)) {
    suffix += 1;
    candidate = `${base}_${suffix}`;
  }
  return candidate;
}

/**
 * Parse one choice per line. Each line is `label|value` or a plain label whose
 * value is generated from the label. Blank lines are ignored.
 */
export function parseBulkChoices(text: string, existingValues?: Iterable<string>): AchieveChoice[] {
  const values = new Set<string>();
  for (const value of existingValues ?? []) values.add(String(value));
  const result: AchieveChoice[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const pipe = line.indexOf("|");
    let label: string;
    let value: string;
    if (pipe >= 0) {
      label = line.slice(0, pipe).trim();
      value = line.slice(pipe + 1).trim();
    } else {
      label = line;
      value = "";
    }
    if (!label && !value) continue;
    if (!label) label = value;
    if (!value) {
      value = generateChoiceValue(label, values);
    }
    values.add(value);
    result.push({ label, value });
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/* Advanced properties JSON                                                   */
/* -------------------------------------------------------------------------- */

export type AdvancedPropertiesParseResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: string };

export function parseAdvancedPropertiesJson(text: string): AdvancedPropertiesParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (reason: unknown) {
    const message = reason instanceof Error ? reason.message : String(reason);
    return { ok: false, error: `Invalid JSON: ${message}` };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: "Properties must be a JSON object, for example { \"label\": \"Your name\" }." };
  }
  return { ok: true, value: parsed };
}

export function formatPropertiesJson(properties: unknown): string {
  if (!isPlainObject(properties)) return "{}";
  return JSON.stringify(properties, null, 2);
}

/* -------------------------------------------------------------------------- */
/* Default values                                                             */
/* -------------------------------------------------------------------------- */

const DEFAULT_VALUE_TYPES_SET = new Set<string>(["text", "textarea", "richText", "number", "date", "datetime", "time", "select", "radio", "checkbox", "password", "hidden", "range"]);

export function supportsDefaultValue(type: string | undefined): boolean {
  if (!type) return false;
  if (CONTENT_TYPES.has(type) || LAYOUT_TYPES.has(type)) return false;
  return DEFAULT_VALUE_TYPES_SET.has(type);
}

export function defaultTypeOption(props: Record<string, unknown> | undefined): DefaultValueTypeOption {
  const raw = typeof props?.defaultType === "string" ? props.defaultType.trim().toLowerCase() : "";
  return (DEFAULT_VALUE_TYPES as string[]).includes(raw) ? (raw as DefaultValueTypeOption) : "specific";
}

export function defaultValuePatchForType(type: DefaultValueTypeOption, value: string): Record<string, unknown> {
  switch (type) {
    case "text":
      return { defaultType: "text", defaultValueText: value };
    case "today":
      return { defaultType: "today" };
    case "expression":
      return { defaultType: "expression", defaultValue: value };
    case "specific":
    default:
      return { defaultType: "specific", defaultValue: value };
  }
}

export function defaultTypeSwitchPatch(props: Record<string, unknown> | undefined, nextType: DefaultValueTypeOption): Record<string, unknown> {
  switch (nextType) {
    case "text": {
      const currentText =
        typeof props?.defaultValueText === "string"
          ? props.defaultValueText
          : typeof props?.defaultValue === "string"
            ? props.defaultValue
            : "";
      return { defaultType: "text", ...(currentText ? { defaultValueText: currentText } : {}) };
    }
    case "today":
      return { defaultType: "today" };
    case "expression": {
      const currentExpression =
        typeof props?.defaultValue === "string"
          ? props.defaultValue
          : typeof props?.defaultValueText === "string"
            ? props.defaultValueText
            : "";
      return { defaultType: "expression", ...(currentExpression ? { defaultValue: currentExpression } : {}) };
    }
    case "specific":
    default:
      return { defaultType: "specific" };
  }
}

