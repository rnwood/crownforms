import type { DesignerNode } from "./designer-model";
import { CHOICE_TYPES, CONTENT_TYPES } from "./constants";

export * from "./authoring";
export * from "./publish-helpers";

export function nodeBadgeColor(node: DesignerNode): "brand" | "important" | "informative" {
  if (node.kind === "section") return "brand";
  if (node.kind === "subform") return "important";
  return "informative";
}

export function nodeAside(node: DesignerNode): string {
  if (node.kind === "section") return `${node.children.length}`;
  if (node.kind === "subform") return "subform";
  return node.type ?? "field";
}

export function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value, null, 2);
}

export function asBoolean(value: unknown): boolean {
  return value === true || value === "true";
}

export function expressionPropsOf(props: Record<string, unknown> | undefined): string[] {
  const raw = props?.crownExpressionProps;
  return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
}

export function isExpressionProp(props: Record<string, unknown> | undefined, key: string): boolean {
  return expressionPropsOf(props).includes(key);
}

export function expressionModePatch(
  props: Record<string, unknown> | undefined,
  key: string,
  enabled: boolean,
): { crownExpressionProps: string[] } {
  const current = expressionPropsOf(props);
  const next = enabled ? [...new Set([...current, key])] : current.filter((item) => item !== key);
  return { crownExpressionProps: next };
}

/** Heuristic used only to migrate legacy default values into expression mode. */
export function isExpressionLikeValue(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.includes("{")) return true;
  return /^(?:if|count|dayname|startswith|endswith|trim|upperstr|lowerstr|replaceall|replace|concat|sum|round|floor|ceil|abs|min|max|length|dateformat|datediff|substr|substring|today|now)\s*\(/i.test(
    trimmed,
  );
}

export function findOwningSection(nodes: DesignerNode[], id: string, current: DesignerNode | null = null): DesignerNode | null {
  for (const node of nodes) {
    if (node.id === id) return node.kind === "section" ? node : current;
    if (id.startsWith(`${node.id}/`)) {
      const next = node.kind === "section" ? node : current;
      const found = findOwningSection(node.children, id, next);
      if (found) return found;
    }
  }
  return null;
}

export function blankPropsForType(type: string): Record<string, any> {
  if (CONTENT_TYPES.has(type)) return { content: "<p>Add your content here.</p>", label: type === "html" ? "HTML content" : "Static text" };
  if (type === "line") return { label: "Divider", width: "" };
  if (type === "spacer") return { label: "Spacer", height: "24px" };
  if (type === "button") return { label: "Button", buttonText: "Continue", action: "" };
  if (type === "subform") return { label: "Subform", repeatable: false, buttonText: "Add another" };
  if (type === "hidden") return { label: "Hidden field", hidden: true };
  if (type === "password") return { label: "Password", helpText: "" };
  if (type === "range") return { label: "Range", minimum: 0, maximum: 100, stepValue: 1 };
  if (CHOICE_TYPES.has(type)) {
    return {
      label: "New question",
      listSource: "one-time-list",
      allowOther: false,
      listOfValues: [
        { label: "Option 1", value: "option1" },
        { label: "Option 2", value: "option2" },
      ],
    };
  }
  if (type === "upload") return { label: "Upload a file", maximumNumberOfFiles: "1", maximumFileSize: "5", fileType: [".pdf"] };
  return { label: "New question", helpText: "" };
}
