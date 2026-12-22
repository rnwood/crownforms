import type { AchieveSection } from "../types";
import { emptyValueFor, getFieldDataName, getFieldLabel, normalizeFieldValue } from "./choices";
import type { EngineHost } from "./host";
import { KNOWN_FIELD_TYPES, parseBooleanProp, parseNonNegativeInt, slugify } from "./model";
import type { FieldDescriptor, SectionDescriptor } from "./types";

export function buildSectionDescriptor(
  host: EngineHost,
  section: AchieveSection,
  keySuffix: string,
  owner: FieldDescriptor | null,
  depth: number,
  formChain: string[],
): SectionDescriptor {
  const key = owner ? `${owner.key}/${keySuffix}` : keySuffix;
  const descriptor: SectionDescriptor = { key, section, fields: [], owner };
  host.sectionsByTemplate.set(key, descriptor);
  const fields = Array.isArray(section.fields) ? section.fields : [];
  for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex += 1) {
    const field = fields[fieldIndex]!;
    const dataName = getFieldDataName(field) || `field${fieldIndex + 1}`;
    const fieldKey = owner ? `${owner.key}/${dataName}` : dataName;
    const fieldDescriptor: FieldDescriptor = {
      key: fieldKey,
      dataName,
      field,
      parent: owner,
      owner,
      depth,
      children: [],
      sections: [],
    };
    descriptor.fields.push(fieldDescriptor);
    host.allFields.push(fieldDescriptor);
    host.descriptorsByTemplate.set(fieldKey, fieldDescriptor);
    if (field.type === "subform") {
      const formId = String(field.props.formId ?? "").trim();
      const subform = formId ? host.tree.subforms?.[formId] : undefined;
      if (!subform) {
        host.addDiagnostic({
          code: "missing-subform",
          fieldKey,
          message: `Subform ${formId || "(no form id)"} for "${getFieldLabel(field)}" is not available.`,
        });
        continue;
      }
      if (formChain.includes(formId) || depth >= 12) {
        host.addDiagnostic({
          code: "subform-cycle",
          fieldKey,
          message: `Subform ${formId} forms a cycle or exceeds the nesting limit.`,
        });
        continue;
      }
      const nextChain = [...formChain, formId];
      for (let subIndex = 0; subIndex < (subform.sections ?? []).length; subIndex += 1) {
        const subSection = subform.sections[subIndex]!;
        const subDescriptor = host.buildSectionDescriptor(
          subSection,
          `s${subIndex + 1}-${slugify(subSection.name)}`,
          fieldDescriptor,
          depth + 1,
          nextChain,
        );
        fieldDescriptor.sections.push(subDescriptor);
        fieldDescriptor.children.push(...subDescriptor.fields);
      }
    }
    if (field.type !== "subform" && !KNOWN_FIELD_TYPES.has(field.type)) {
      host.addDiagnostic({
        code: "unsupported-field",
        fieldKey,
        message: `Field type "${field.type}" has no native GDS renderer; it will render as an unsupported field.`,
      });
    }
  }
  return descriptor;
}

export function isRepeatable(descriptor: FieldDescriptor): boolean {
  return descriptor.field.type === "subform" && parseBooleanProp(descriptor.field.props.repeatable);
}

export function minRepeats(descriptor: FieldDescriptor): number {
  if (!isRepeatable(descriptor)) return 1;
  const explicit = parseNonNegativeInt(descriptor.field.props.minimumRepeats);
  if (explicit !== undefined) return explicit;
  return parseBooleanProp(descriptor.field.props.mandatory) ? 1 : 0;
}

export function maxRepeats(descriptor: FieldDescriptor): number {
  if (!isRepeatable(descriptor)) return 1;
  return parseNonNegativeInt(descriptor.field.props.maximumRepeats) ?? Number.POSITIVE_INFINITY;
}

export function newInstanceId(host: EngineHost): string {
  host.instanceCounter += 1;
  return String(host.instanceCounter);
}

export function subformScope(
  host: EngineHost,
  descriptor: FieldDescriptor,
  parentScope: string,
  instanceId: string,
): string {
  const key = host.runtimeKey(descriptor, parentScope);
  return host.isRepeatable(descriptor) ? `${key}#${instanceId}` : key;
}

/** Extract repeatable instance ids present in initialValues for any subform. */
export function prepareInstances(host: EngineHost): void {
  for (const descriptor of host.allFields) {
    if (descriptor.field.type !== "subform" || !host.isRepeatable(descriptor)) continue;
    const ids = new Set<string>();
    // Scan initial value keys for `<runtimeKey>#<id>/...`.
    const keys = Object.keys(host.initialValues);
    for (const key of keys) {
      // The runtime key has `#id` immediately after the subform's dataName.
      const marker = `${descriptor.key}#`;
      // Runtime keys inside repeatable ancestors include #ids, which do not
      // appear in template keys. Check both direct and instance-bearing keys.
      if (key === descriptor.key || key.startsWith(`${descriptor.key}/`) || key.startsWith(marker)) {
        const rest = key.slice(descriptor.key.length);
        const match = /^#([^/]+)/.exec(rest);
        if (match) ids.add(match[1]!);
      } else if (descriptor.parent && descriptor.parent.key !== descriptor.key) {
        const idx = key.indexOf(`/${descriptor.dataName}#`);
        const parentPart = descriptor.parent.key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const pattern = new RegExp(`(?:^|/)${parentPart}(?:#[^/]+)?/${descriptor.dataName}#([^/]+)`);
        const match = pattern.exec(key);
        if (match) ids.add(match[1]!);
        void parentPart;
      }
    }
    const existing = host.instances[descriptor.key] ?? [];
    existing.push(...ids);
    host.instances[descriptor.key] = [...new Set(existing)];
  }
  // Initialise runtime paths recursively so nested repeatables discovered from
  // initial values get their instance lists too.
  const seed = (
    sections: SectionDescriptor[],
    scope: string,
    parentRepeatableTemplate: string | null,
  ): void => {
    void parentRepeatableTemplate;
    for (const section of sections) {
      for (const field of section.fields) {
        if (field.field.type !== "subform") continue;
        const runtimeKey = host.runtimeKey(field, scope);
        if (host.isRepeatable(field)) {
          const ids = new Set<string>(host.instances[runtimeKey] ?? host.instances[field.key] ?? []);
          const preferredOrder: string[] = [];
          for (const key of Object.keys(host.initialValues)) {
            const idx = key.indexOf(`${field.dataName}#`);
            if (idx >= 0 && (idx === 0 || key[idx - 1] === "/")) {
              const match = /^#([^/]+)/.exec(key.slice(idx + field.dataName.length));
              if (match) preferredOrder.push(match[1]!);
            }
          }
          for (const id of preferredOrder) ids.add(id);
          const min = host.minRepeats(field);
          while (ids.size < min) ids.add(host.newInstanceId());
          host.instances[runtimeKey] = [...ids];
          for (const id of host.instances[runtimeKey]!) {
            seed(field.sections, `${runtimeKey}#${id}`, field.key);
          }
        } else {
          seed(field.sections, runtimeKey, field.key);
        }
      }
    }
  };
  seed(host.rootSections, "", null);
}

export function runtimeKey(descriptor: FieldDescriptor, scope: string): string {
  return scope ? `${scope}/${descriptor.dataName}` : descriptor.dataName;
}

export function initialValueFor(host: EngineHost, key: string): { has: boolean; value: unknown } {
  if (Object.prototype.hasOwnProperty.call(host.values, key)) {
    return { has: true, value: host.values[key] };
  }
  return { has: false, value: undefined };
}

export function initializeScopeValues(
  host: EngineHost,
  sections: SectionDescriptor[],
  scope: string,
  depth: number,
): void {
  if (depth > 12) return;
  for (const section of sections) {
    for (const descriptor of section.fields) {
      const key = host.runtimeKey(descriptor, scope);
      if (descriptor.field.type === "subform") {
        if (!host.tree.subforms?.[descriptor.field.props.formId ?? ""] && !descriptor.sections.length) continue;
        if (host.isRepeatable(descriptor)) {
          const ids = host.instances[key] ?? [];
          const min = host.minRepeats(descriptor);
          while (ids.length < min) ids.push(host.newInstanceId());
          host.instances[key] = ids;
          for (const id of ids) {
            host.initializeScopeValues(descriptor.sections, `${key}#${id}`, depth + 1);
          }
        } else {
          host.initializeScopeValues(descriptor.sections, key, depth + 1);
        }
        continue;
      }
      const initial = host.initialValueFor(key);
      if (initial.has) {
        host.values[key] = normalizeFieldValue(descriptor.field, initial.value);
      } else {
        const defaultValue = host.computeDefaultValue(descriptor, scope, key);
        if (defaultValue !== undefined) host.values[key] = defaultValue;
        else {
          const emptyValue = emptyValueFor(descriptor.field);
          if (emptyValue !== undefined) host.values[key] = emptyValue;
        }
      }
    }
  }
}

/**
 * Expression defaults are evaluated once all literal defaults exist, then
 * recomputed for a few rounds so defaults that reference other expression
 * defaults (for example `{first} + ' ' + {last}`) settle regardless of field
 * order.
 */
export function refineExpressionDefaults(
  host: EngineHost,
  sections: SectionDescriptor[],
  scope: string,
  depth: number,
): void {
  if (depth > 12) return;
  for (let round = 0; round < 4; round += 1) {
    let changed = false;
    const visit = (list: SectionDescriptor[], currentScope: string, currentDepth: number): void => {
      if (currentDepth > 12) return;
      for (const section of list) {
        for (const descriptor of section.fields) {
          const key = host.runtimeKey(descriptor, currentScope);
          if (descriptor.field.type === "subform") {
            if (host.isRepeatable(descriptor)) {
              for (const id of host.instances[key] ?? []) visit(descriptor.sections, `${key}#${id}`, currentDepth + 1);
            } else {
              visit(descriptor.sections, key, currentDepth + 1);
            }
            continue;
          }
          if (!host.expressionDefaultKeys.has(key)) continue;
          if (host.expressionDefaultOverrides.has(key)) continue;
          const next = host.computeDefaultValue(descriptor, currentScope, key);
          const nextValue = next === undefined ? emptyValueFor(descriptor.field) : next;
          if (JSON.stringify(nextValue) !== JSON.stringify(host.values[key])) {
            host.values[key] = nextValue;
            changed = true;
          }
        }
      }
    };
    visit(sections, scope, depth);
    if (!changed) break;
  }
}

export function descriptorForRuntimeKey(host: EngineHost, key: string): FieldDescriptor | undefined {
  // Repeatable subform runtime keys are `.../name#id`; their descriptor key
  // is the same without `#id`.
  const templateKey = key.replace(/#[^/]+/g, "");
  const descriptor = host.descriptorsByTemplate.get(templateKey);
  if (descriptor) return descriptor;
  // A runtime key may include a repeatable ancestor and a non-subform child.
  // Resolve the nearest ancestor subform by trimming trailing segments.
  const segments = templateKey.split("/");
  while (segments.length > 0) {
    const candidate = host.descriptorsByTemplate.get(segments.join("/"));
    if (candidate?.field.type === "subform") return candidate;
    segments.pop();
  }
  return undefined;
}

export function canAddInstance(host: EngineHost, key: string): boolean {
  const descriptor = host.descriptorForRuntimeKey(key);
  if (!descriptor || !host.isRepeatable(descriptor)) return false;
  if (parseBooleanProp(descriptor.field.props.disableAdd)) return false;
  const ids = host.instances[key] ?? [];
  return ids.length < host.maxRepeats(descriptor);
}

export function canRemoveInstance(host: EngineHost, key: string): boolean {
  const descriptor = host.descriptorForRuntimeKey(key);
  if (!descriptor || !host.isRepeatable(descriptor)) return false;
  if (parseBooleanProp(descriptor.field.props.disableDelete)) return false;
  const ids = host.instances[key] ?? [];
  return ids.length > host.minRepeats(descriptor);
}

export function addInstance(host: EngineHost, key: string): string | null {
  if (!host.canAddInstance(key)) return null;
  const descriptor = host.descriptorForRuntimeKey(key);
  if (!descriptor) return null;
  const id = host.newInstanceId();
  const ids = host.instances[key] ?? (host.instances[key] = []);
  ids.push(id);
  const scope = `${key}#${id}`;
  host.initializeScopeValues(descriptor.sections, scope, descriptor.depth + 1);
  host.refineExpressionDefaults(host.rootSections, "", 0);
  host.touched.add(key);
  host.touched.add(scope);
  host.rebuild(true);
  return id;
}

export function removeInstance(host: EngineHost, key: string, id: string): boolean {
  if (!host.canRemoveInstance(key)) return false;
  const ids = host.instances[key];
  if (!ids || !ids.includes(id)) return false;
  const scope = `${key}#${id}`;
  host.instances[key] = ids.filter((candidate) => candidate !== id);
  host.deleteScopeValues(scope);
  host.refineExpressionDefaults(host.rootSections, "", 0);
  host.touched.add(key);
  host.rebuild(true);
  return true;
}

export function deleteScopeValues(host: EngineHost, scope: string): void {
  const prefix = `${scope}/`;
  const hashPrefix = `${scope}#`;
  for (const key of Object.keys(host.values)) {
    if (key === scope || key.startsWith(prefix) || key.startsWith(hashPrefix)) delete host.values[key];
  }
  for (const key of Object.keys(host.instances)) {
    if (key === scope || key.startsWith(prefix) || key.startsWith(hashPrefix)) delete host.instances[key];
  }
  for (const key of Object.keys(host.lookupStates)) {
    if (key === scope || key.startsWith(prefix) || key.startsWith(hashPrefix)) delete host.lookupStates[key];
  }
  for (const key of [...host.touched]) {
    if (key === scope || key.startsWith(prefix) || key.startsWith(hashPrefix)) host.touched.delete(key);
  }
  for (const key of [...host.expressionDefaultKeys]) {
    if (key === scope || key.startsWith(prefix) || key.startsWith(hashPrefix)) host.expressionDefaultKeys.delete(key);
  }
  for (const key of [...host.expressionDefaultOverrides]) {
    if (key === scope || key.startsWith(prefix) || key.startsWith(hashPrefix)) host.expressionDefaultOverrides.delete(key);
  }
}

export function scopeForRuntimeKey(key: string): string {
  const index = key.lastIndexOf("/");
  return index < 0 ? "" : key.slice(0, index);
}
