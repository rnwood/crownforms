import type { FormTree, RendererMode } from "@crownforms/core";
import type { RemoteFormResult } from "../corpus";

export type InspectorTab = "overview" | "logic" | "choices" | "json";
export type DesignerView = "preview" | "designer";

export interface DesignerNotice {
  intent: "success" | "warning" | "error" | "info";
  title: string;
  body: string;
}

export interface DesignerPageProps {
  slug: string;
  tree: FormTree;
  mode: RendererMode;
  sourceUrl: string | null;
  remote: { result: RemoteFormResult; sourceUrl: string } | null;
  onSelectCorpusForm: (slug: string) => void;
  onPreviewSavedDraft: (slug: string) => void;
  onModeChange: (mode: RendererMode) => void;
  onViewChange: (view: DesignerView) => void;
  onExit: () => void;
}
