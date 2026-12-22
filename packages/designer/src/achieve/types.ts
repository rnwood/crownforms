export type InspectorTab = "overview" | "logic" | "choices" | "json";
export type DesignerView = "preview" | "designer";

export interface DesignerNotice {
  intent: "success" | "warning" | "error" | "info";
  title: string;
  body: string;
}
