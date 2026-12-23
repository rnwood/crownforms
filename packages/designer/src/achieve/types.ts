export type InspectorTab = "overview" | "logic" | "choices" | "json";
export type DesignerView = "preview" | "designer";

export interface DesignerLookupSourceOption {
  id: string;
  name: string;
  type: string;
  aliases: string[];
  enabled: boolean;
}

export interface DesignerLookupChoice {
  label: string;
  value: string;
  disabled?: boolean;
  fields?: Record<string, unknown>;
}

export type DesignerLookupTester = (
  source: string,
  inputs: Record<string, unknown>,
  lookup: {
    displayField?: string;
    valueField?: string;
    limit?: number;
    trigger?: string;
  },
) => Promise<DesignerLookupChoice[]>;

export interface DesignerNotice {
  intent: "success" | "warning" | "error" | "info";
  title: string;
  body: string;
}
