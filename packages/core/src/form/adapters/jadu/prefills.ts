import type { ConversionIssue, FormField, FormSection } from "../../model/types";
import { walkFormFields } from "../../model/types";
import {
  asRecord,
  lookupAnswerReference,
  lookupQuestionKey,
  parseJsonValue,
  quoteCrown,
  textValue,
  type JaduPrefill,
  type JaduRegistry,
} from "./model";

/* -------------------------------------------------------------------------- */
/* Prefills                                                                   */
/* -------------------------------------------------------------------------- */
export const JADU_VARIABLE_TOKEN_NAMES: Record<string, string> = {
  // Observed serialized hashes in public Jadu Library exports.
  a57daf39a46f4e0062d06271b372c8e195977ff0: "User - Forename",
  f2032940399e78947c863625cb1326567310e5b1: "User - Surname",
  a51f75f842295797c320f63e990e72bbc67368cf: "User - Email",
  "55c7b79927bc4a011da91c6b69d1b085132def5e": "User - Telephone",
  "570e97f69b2e66c8536da63466516add4774b0ef": "User - Postcode",
  "13bb4271358dcb41630d1f0874e317ecef3b3cfc": "User - Address Line 1",
  // Full class names seen in other public exports.
  useraccountforenamedefinition: "User - Forename",
  useraccountsurnamedefinition: "User - Surname",
  useraccountemaildefinition: "User - Email",
  useraccounttelephonedefinition: "User - Telephone",
  useraccountpostcodedefinition: "User - Postcode",
  useraccountaddressline1definition: "User - Address Line 1",
  useraccountaddress1definition: "User - Address Line 1",
  useraccountaddressline2definition: "User - Address Line 2",
  useraccountaddress2definition: "User - Address Line 2",
};

export function jaduVariableTokenName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (JADU_VARIABLE_TOKEN_NAMES[lower]) return JADU_VARIABLE_TOKEN_NAMES[lower]!;
  const last = trimmed.split(/[\\/]/).pop() ?? trimmed;
  const lastLower = last.toLowerCase();
  if (JADU_VARIABLE_TOKEN_NAMES[lastLower]) return JADU_VARIABLE_TOKEN_NAMES[lastLower]!;
  if (/^useraccount.+definition$/i.test(last)) {
    const derived = last
      .replace(/Definition$/i, "")
      .replace(/^UserAccount/i, "")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .trim();
    if (derived) return `User - ${derived}`;
  }
  return trimmed;
}

export function parsePrefillSource(prefill: JaduPrefill): { type: string; value: string; secondary?: string } {
  let type = textValue(prefill.sourceType) ?? "";
  let rawValue: unknown = prefill.sourceValue;
  if (typeof rawValue === "string") {
    const parsed = asRecord(parseJsonValue(rawValue));
    if (parsed) {
      const innerType = textValue(parsed.type);
      if (innerType) type = innerType;
      const innerValue = parsed.value ?? parsed.guid ?? parsed.name ?? parsed.id;
      if (innerValue !== undefined) rawValue = innerValue;
    }
  }
  let value = textValue(rawValue) ?? "";
  if (!value && rawValue && typeof rawValue === "object") {
    const record = asRecord(rawValue);
    if (record) value = textValue(record.value) ?? textValue(record.id) ?? textValue(record.name) ?? "";
  }
  const secondary = textValue(prefill.sourceSecondaryField)?.trim() || undefined;
  return { type, value: value.trim(), secondary };
}

export function normalizePrefillSourceType(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (!lower) return "";
  if (lower === "answer" || lower === "previousanswer" || lower === "previous" || lower.includes("answer")) return "answer";
  if (lower === "logic" || lower.includes("logic")) return "logic";
  if (lower === "variable" || lower.includes("variable")) return "variable";
  return lower;
}

export function prefillIsConditional(prefill: JaduPrefill): boolean {
  const conditionalKeys = new Set([
    "condition",
    "conditional",
    "clause",
    "clausetype",
    "data",
    "when",
    "if",
    "dependson",
    "trigger",
    "triggerquestionname",
    "triggeroperator",
    "triggeranswervalue",
  ]);
  for (const [key, value] of Object.entries(prefill)) {
    if (!conditionalKeys.has(key.toLowerCase())) continue;
    if (value === null || value === undefined || value === false || value === "") continue;
    if (Array.isArray(value) && value.length === 0) continue;
    if (typeof value === "object" && !Array.isArray(value) && Object.keys(value as object).length === 0) continue;
    return true;
  }
  return false;
}

export function cloneDefaultValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    return value;
  }
}

export function applyJaduPrefills(
  prefills: JaduPrefill[],
  sections: FormSection[],
  registry: JaduRegistry,
  issues: ConversionIssue[],
): Array<Record<string, unknown>> {
  const resolutions: Array<Record<string, unknown>> = [];
  if (!Array.isArray(prefills) || prefills.length === 0) return resolutions;
  const fieldsByKey = new Map<string, FormField>();
  for (const section of sections) {
    walkFormFields(section.fields, (field) => {
      if (!fieldsByKey.has(field.key)) fieldsByKey.set(field.key, field);
    });
  }
  prefills.forEach((rawPrefill, index) => {
    if (!rawPrefill || typeof rawPrefill !== "object" || Array.isArray(rawPrefill)) return;
    const prefill = rawPrefill as JaduPrefill;
    const path = `misc/prefills.json[${index}]`;
    const questionName = textValue(prefill.questionName);
    const targetKey = questionName
      ? lookupQuestionKey(registry, {
          questionName,
          pageId: prefill.pageID,
          sectionName: textValue(prefill.sectionName),
        })
      : undefined;
    const targetField = targetKey ? fieldsByKey.get(targetKey) : undefined;
    const targetSecondaryField = textValue(prefill.questionSecondaryField)?.trim() || undefined;
    const source = parsePrefillSource(prefill);
    const sourceType = normalizePrefillSourceType(source.type);
    const resolution: Record<string, unknown> = {
      ...prefill,
      index,
      raw: prefill,
      pageID: prefill.pageID,
      sectionName: prefill.sectionName,
      questionName,
      questionSecondaryField: prefill.questionSecondaryField ?? undefined,
      sourceType: source.type,
      sourceValue: prefill.sourceValue,
      sourceSecondaryField: prefill.sourceSecondaryField ?? undefined,
      clearable: prefill.clearable,
      applied: "metadata",
    };
    if (!targetKey || !targetField) {
      resolution.reason = "target-missing";
      issues.push({
        severity: "warning",
        code: "jadu-prefill-target-missing",
        message: `Prefill targets unknown question "${questionName ?? "(none)"}" on page ${String(prefill.pageID ?? "(none)")}; it is preserved in metadata only.`,
        path,
      });
      resolutions.push(resolution);
      return;
    }
    resolution.targetKey = targetKey;
    const finish = (extra: Record<string, unknown> = {}): void => {
      Object.assign(resolution, extra);
      const existingExtensions = targetField.extensions ?? {};
      const jaduExt = asRecord(existingExtensions.jadu) ?? {};
      const existingList = Array.isArray(jaduExt.prefills) ? jaduExt.prefills : [];
      jaduExt.prefills = [...existingList, { ...resolution }];
      targetField.extensions = { ...existingExtensions, jadu: jaduExt };
      resolutions.push(resolution);
    };
    if (targetSecondaryField) {
      issues.push({
        severity: "warning",
        code: "jadu-prefill-secondary-field",
        message: `Prefill on "${targetKey}" targets secondary field "${targetSecondaryField}"; sub-field prefills are preserved in metadata only.`,
        path,
      });
      finish({ applied: "metadata", reason: "target-secondary-field" });
      return;
    }
    if (!sourceType) {
      issues.push({
        severity: "warning",
        code: "jadu-prefill-source-missing",
        message: `Prefill on "${targetKey}" has no source type or value.`,
        path,
      });
      finish({ applied: "metadata", reason: "source-missing" });
      return;
    }
    if (sourceType !== "answer" && sourceType !== "logic" && sourceType !== "variable") {
      issues.push({
        severity: "warning",
        code: "jadu-prefill-source-unsupported",
        message: `Prefill on "${targetKey}" uses source type "${source.type}", which is preserved in metadata only.`,
        path,
      });
      finish({ applied: "metadata", reason: "source-unsupported" });
      return;
    }
    if (!source.value) {
      issues.push({
        severity: "warning",
        code: "jadu-prefill-source-missing",
        message: `Prefill on "${targetKey}" has no source value.`,
        path,
      });
      finish({ applied: "metadata", reason: "source-missing" });
      return;
    }
    if (source.secondary) {
      issues.push({
        severity: "warning",
        code: "jadu-prefill-secondary-field",
        message: `Prefill on "${targetKey}" reads secondary field "${source.secondary}" from its source; it is preserved in metadata only.`,
        path,
      });
      finish({ applied: "metadata", reason: "source-secondary-field" });
      return;
    }
    let sourceKey: string | undefined;
    let sourceToken: string | undefined;
    let expression: string | undefined;
    if (sourceType === "answer") {
      sourceKey = lookupAnswerReference(registry, source.value) ?? lookupQuestionKey(registry, { questionName: source.value });
      if (!sourceKey) {
        issues.push({
          severity: "warning",
          code: "jadu-prefill-source-missing",
          message: `Prefill on "${targetKey}" references answer "${source.value}", which was not found in the form.`,
          path,
        });
        finish({ applied: "metadata", reason: "source-missing" });
        return;
      }
      expression = sourceKey;
    } else if (sourceType === "logic") {
      sourceKey = registry.logicById.get(source.value) ?? registry.logicByName.get(source.value);
      if (!sourceKey) {
        issues.push({
          severity: "warning",
          code: "jadu-prefill-source-missing",
          message: `Prefill on "${targetKey}" references logic "${source.value}", which was not found in misc/logics.`,
          path,
        });
        finish({ applied: "metadata", reason: "source-missing" });
        return;
      }
      expression = sourceKey;
    } else {
      sourceToken = jaduVariableTokenName(source.value);
      if (!sourceToken) {
        issues.push({
          severity: "warning",
          code: "jadu-prefill-source-missing",
          message: `Prefill on "${targetKey}" references an empty variable source.`,
          path,
        });
        finish({ applied: "metadata", reason: "source-missing" });
        return;
      }
      expression = `token(${quoteCrown(sourceToken)})`;
    }
    resolution.sourceKey = sourceKey;
    resolution.sourceToken = sourceToken;
    resolution.expression = expression;
    if (prefillIsConditional(prefill)) {
      finish({ applied: "metadata", reason: "conditional" });
      return;
    }
    let applied: "defaultValue" | "formula" | "metadata" = "metadata";
    if (sourceType === "answer" && sourceKey) {
      const sourceField = fieldsByKey.get(sourceKey);
      if (
        sourceField &&
        sourceField.defaultValue !== undefined &&
        sourceField.formula === undefined &&
        targetField.defaultValue === undefined
      ) {
        targetField.defaultValue = cloneDefaultValue(sourceField.defaultValue);
        applied = "defaultValue";
      }
    }
    if (applied === "metadata" && targetField.formula === undefined) {
      targetField.formula = expression;
      applied = "formula";
    }
    finish({ applied, ...(applied === "metadata" ? { reason: "target-has-formula" } : {}) });
  });
  return resolutions;
}
