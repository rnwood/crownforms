import { toComparableString } from "../expressions";
import type { EngineHost } from "./host";
import { TOKEN_RE } from "./model";
import type { FieldView, SectionView } from "./types";

export function invalidateDependentLookups(host: EngineHost, changedKey: string): void {
  if (!host.options.lookupAdapter) return;
  for (const descriptor of host.allFields) {
    if (descriptor.field.type !== "subform" && descriptor.field.props.lookup) {
      const condition = (descriptor.field.props.lookupCondition || "").toLowerCase();
      if (condition === "once" || condition === "onbutton") continue;
      // Clear signatures so candidates are re-evaluated after rebuild.
      for (const key of [...host.lookupSignatures.keys()]) {
        if (key === changedKey || key.startsWith(`${changedKey}#`) || key.includes(descriptor.dataName)) {
          host.lookupSignatures.delete(key);
        }
      }
    }
  }
}

export function lookupSignature(host: EngineHost, view: FieldView): string {
  const parts: unknown[] = [];
  if (typeof view.value === "string" || typeof view.value === "number") parts.push(view.value);
  const condition = view.props.displayCondition || "";
  for (const match of condition.matchAll(TOKEN_RE)) parts.push(host.resolveToken(match[1]!, view.key.split("/").slice(0, -1).join("/")));
  const tokens = view.props.lookupDependencies ?? view.props.conditionInputs ?? null;
  if (tokens) parts.push(JSON.stringify(tokens));
  return JSON.stringify(parts);
}

export function triggerAutomaticLookups(host: EngineHost): void {
  if (!host.options.lookupAdapter || host.destroyed) return;
  const adapter = host.options.lookupAdapter;
  const candidates: Array<{ view: FieldView; scope: string }> = [];
  const collect = (sections: SectionView[], scope: string): void => {
    for (const section of sections) {
      if (!section.visible) continue;
      for (const field of section.fields) {
        if (!field.visible) continue;
        if (field.type === "subform" && field.instances) {
          for (const instance of field.instances) collect(instance.sections, instance.scope);
          continue;
        }
        if (field.props.lookup) candidates.push({ view: field, scope });
      }
    }
  };
  collect(host.snapshot.sections, "");
  for (const { view, scope } of candidates) {
    const lookupId = toComparableString(view.props.lookup).trim();
    if (!lookupId) continue;
    const trigger = (view.props.lookupCondition || "").trim().toLowerCase();
    if (trigger === "onbutton") continue;
    const existing = host.lookupStates[view.key];
    const signature = host.lookupSignature(view);
    const previousSignature = host.lookupSignatures.get(view.key);
    const shouldConsult =
      (view.type === "autoLookup" || view.props.listSource === "lookup" || view.type === "radio" || view.type === "checkbox" || view.type === "select") &&
      (trigger !== "oninputchange" || view.type === "autoLookup");
    const needsLookup = !existing || (existing.status === "idle" && previousSignature !== signature);
    const retryOnChange = previousSignature !== undefined && previousSignature !== signature && trigger !== "once" && trigger !== "onbutton";
    if (!shouldConsult || (!needsLookup && !retryOnChange)) continue;
    if (existing && existing.status === "loading") continue;
    host.lookupSignatures.set(view.key, signature);
    host.lookupStates[view.key] = { status: "loading", choices: existing?.choices ?? [] };
    void adapter
      .lookup({
        lookupId,
        fieldKey: view.key,
        templateKey: view.templateKey,
        fieldType: view.type,
        value: view.value,
        values: host.allValues(),
        resolveToken: (path) => host.resolveToken(path, scope),
      })
      .then((choices) => {
        host.lookupStates[view.key] = {
          status: "loaded",
          choices: Array.isArray(choices) ? choices : [],
        };
        host.rebuild(true);
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        host.lookupStates[view.key] = { status: "error", choices: existing?.choices ?? [], error: message };
        host.addDiagnostic({ code: "lookup-error", fieldKey: view.key, message: `Lookup "${lookupId}" failed: ${message}` });
        host.rebuild(false);
      });
  }
}

/** Manually run the lookup attached to a field (button/lookup trigger). */
export async function runLookup(host: EngineHost, fieldKey: string): Promise<boolean> {
  if (!host.options.lookupAdapter) return false;
  const descriptor = host.allFields.find((candidate) => candidate.key === fieldKey);
  if (!descriptor || !descriptor.field.props.lookup) return false;
  const view = host.findFieldView(fieldKey);
  const scope = host.scopeForRuntimeKey(fieldKey);
  if (!view) return false;
  const existing = host.lookupStates[fieldKey];
  if (existing?.status === "loading") return false;
  host.lookupSignatures.set(fieldKey, host.lookupSignature(view));
  host.lookupStates[fieldKey] = { status: "loading", choices: existing?.choices ?? [] };
  host.rebuild(false);
  try {
    const choices = await host.options.lookupAdapter.lookup({
      lookupId: toComparableString(descriptor.field.props.lookup),
      fieldKey,
      templateKey: descriptor.key,
      fieldType: descriptor.field.type,
      value: host.values[fieldKey],
      values: host.allValues(),
      resolveToken: (path) => host.resolveToken(path, scope),
    });
    host.lookupStates[fieldKey] = { status: "loaded", choices: choices ?? [] };
    host.rebuild(false);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    host.lookupStates[fieldKey] = { status: "error", choices: existing?.choices ?? [], error: message };
    host.addDiagnostic({ code: "lookup-error", fieldKey, message: `Lookup "${descriptor.field.props.lookup}" failed: ${message}` });
    host.rebuild(false);
    return false;
  }
}

export function findFieldView(
  host: EngineHost,
  key: string,
  sections: SectionView[] = host.snapshot.sections,
): FieldView | undefined {
  for (const section of sections) {
    for (const field of section.fields) {
      if (field.key === key) return field;
      if (field.instances) {
        for (const instance of field.instances) {
          const found = findFieldView(host, key, instance.sections);
          if (found) return found;
        }
      }
    }
  }
  return undefined;
}
