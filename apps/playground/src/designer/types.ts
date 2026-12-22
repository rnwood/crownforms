import type { FormTree, RendererMode } from "@crownforms/core";
import type { RemoteFormResult } from "../corpus";

export type { DesignerNotice, DesignerView, InspectorTab } from "@crownforms/designer";

export interface DesignerPageProps {
  slug: string;
  tree: FormTree;
  mode: RendererMode;
  sourceUrl: string | null;
  remote: { result: RemoteFormResult; sourceUrl: string } | null;
  onSelectCorpusForm: (slug: string) => void;
  onPreviewSavedDraft: (slug: string) => void;
  onModeChange: (mode: RendererMode) => void;
  onViewChange: (view: "preview" | "designer") => void;
  onExit: () => void;
}
