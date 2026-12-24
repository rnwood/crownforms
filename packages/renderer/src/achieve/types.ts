import type { ReactNode } from "react";
import type {
  AchieveFormEngine,
  EngineOptions,
  FieldView,
  FormTree,
  RendererMode,
  ResolvedTheme,
  SubmissionResult,
  SubmitContext,
} from "@crownforms/core";
import type { GovUkPageProps } from "../layout/GovUkPage";

export interface AchieveRenderMapContext {
  field: FieldView;
  engine: AchieveFormEngine;
  mode: RendererMode;
  setValue: (value: unknown) => void;
}

export interface AchieveFormProps {
  tree: FormTree;
  /**
   * Options passed to the core engine. Memoise this object (or omit it) to
   * avoid rebuilding form state on every render.
   */
  engineOptions?: Omit<EngineOptions, "onChange" | "mode">;
  /** GDS-first rendering (default) or source-layout compatibility rendering. */
  mode?: RendererMode;
  /** Render the full GOV.UK page chrome. Defaults to true. */
  chrome?: boolean;
  /** Props for the default GOV.UK page chrome. */
  page?: Partial<Omit<GovUkPageProps, "children">>;
  /** Resolved flexible theme; defaults to the standard GOV.UK page chrome. */
  theme?: ResolvedTheme;
  /**
   * Optional handler for the final submission. Without it, CrownForms does not
   * send any data anywhere; it completes locally and returns the payload.
   */
  onSubmit?: (context: SubmitContext) => Promise<SubmissionResult | void> | SubmissionResult | void;
  onSubmitted?: (context: SubmitContext, result: SubmissionResult) => void;
  /** Called for `button` action fields; lookup buttons without onAction call runLookup. */
  onAction?: (action: string, field: FieldView, engine: AchieveFormEngine) => void;
  /** Replace the accessible GDS coordinate fallback for map fields. */
  renderMap?: (context: AchieveRenderMapContext) => ReactNode;
  wizard?: boolean;
  showSummary?: boolean;
  /** Preview aid: render sections and fields hidden at runtime with clear markers and control their visibility. */
  showHidden?: boolean;
  /** Preview aid: add data attributes to sections and fields so clicks map back to a designer structure tree. */
  previewSelection?: boolean;
  /** Preview aid: highlight the designer-selected field in the rendered form. */
  previewSelectedField?: string;
  /** Preview aid: highlight the designer-selected section in the rendered form. */
  previewSelectedSection?: string;
  backHref?: string;
  onRestart?: () => void;
  /** Receive the live engine instance (for custom inspectors or integrations). Use a stable callback. */
  onEngineCreated?: (engine: AchieveFormEngine) => void;
  /** Optional content rendered above the form (inside main). */
  beforeForm?: ReactNode;
  /** Optional content rendered after the form (inside main), including on the confirmation stage. */
  afterForm?: ReactNode;
  className?: string;
}

export interface AchieveFormRendererProps extends AchieveFormProps {
  /** Optional external engine. When provided, `tree`/`engineOptions` are ignored. */
  engine?: AchieveFormEngine;
}

export interface ControlProps {
  field: FieldView;
  engine: AchieveFormEngine;
  mode: RendererMode;
  renderMap?: (context: AchieveRenderMapContext) => ReactNode;
  onAction?: AchieveFormProps["onAction"];
  headingLevel?: number;
  /** Preview aid: render fields/sections that are hidden at runtime with markers. */
  showHidden?: boolean;
  /** Preview aid: annotate fields/sections for click-to-select mapping. */
  previewSelection?: boolean;
  /** Preview aid: highlight the designer-selected field. */
  previewSelectedField?: string;
  /** Preview aid: highlight the designer-selected section. */
  previewSelectedSection?: string;
}
