import type { DesignerNode } from "./designer-model";
import { CHOICE_TYPES, CONTENT_TYPES } from "./constants";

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
  if (type === "button") return { label: "Button", buttonText: "Continue", action: "" };
  if (type === "subform") return { label: "Subform", repeatable: false, buttonText: "Add another" };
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
