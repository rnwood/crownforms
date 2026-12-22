import type { FormDefinition } from "@crownforms/core";

export function localReference(): string {
  return `CF-${Date.now().toString().slice(-6)}`;
}

export function readValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

export function interpolateMessage(template: string, form: FormDefinition, reference: string, submittedAt: string): string {
  return template
    .replaceAll("{{0}}", reference)
    .replaceAll("#HIDDENUNQFORMREFNO#", reference)
    .replaceAll("{{1}}", form.title ?? form.name)
    .replaceAll("{{5}}", submittedAt.slice(0, 10));
}

export function messageHasMarkup(message: string): boolean {
  return /<\/?[a-z][\s\S]*>/i.test(message);
}

export function describedBy(id: string, hint?: string, error?: string): string | undefined {
  const ids = [hint ? `${id}-hint` : "", error ? `${id}-error` : ""].filter(Boolean);
  return ids.length ? ids.join(" ") : undefined;
}

export function scrollToTop(): void {
  if (typeof window !== "undefined") window.scrollTo(0, 0);
}
