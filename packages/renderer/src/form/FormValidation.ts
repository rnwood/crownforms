import type { FormValidationError } from "@crownforms/core";

export function mergeValidationErrors(primary: FormValidationError[], secondary: FormValidationError[]): FormValidationError[] {
  if (secondary.length === 0) return primary;
  const seen = new Set(primary.map((error) => `${error.fieldKey}|${error.path ?? ""}|${error.message}`));
  const merged = [...primary];
  for (const error of secondary) {
    const key = `${error.fieldKey}|${error.path ?? ""}|${error.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(error);
    }
  }
  return merged;
}

export function findFieldError(
  errors: FormValidationError[],
  key: string,
  fieldKey: string,
  scopePrefix?: string,
): FormValidationError | undefined {
  const expected = scopePrefix ? `${scopePrefix}.${key}` : key;
  return errors.find((error) => error.key === expected) ?? errors.find((error) => error.fieldKey === fieldKey && (scopePrefix ? error.path === scopePrefix : !error.path));
}

export function filterErrorsForChangedValues(
  current: FormValidationError[],
  changed: string[],
): FormValidationError[] {
  if (changed.length === 0) return current;
  const next = current.filter(
    (error) => !changed.some((key) => error.key === key || error.fieldKey === key || error.key.startsWith(`${key}[`) || error.key.startsWith(`${key}.`)),
  );
  return next.length === current.length ? current : next;
}

export function removeFieldErrors(
  current: FormValidationError[],
  fieldKey: string,
  scopePrefix?: string,
): FormValidationError[] {
  const expectedKey = scopePrefix ? `${scopePrefix}.${fieldKey}` : fieldKey;
  return current.filter(
    (candidate) => !(candidate.key === expectedKey || (candidate.fieldKey === fieldKey && (scopePrefix ? candidate.path === scopePrefix : !candidate.path))),
  );
}
