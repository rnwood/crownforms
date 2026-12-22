import type { ReactNode, RefObject } from "react";
import type {
  FormApi,
  FormDefinition,
  FormEngine,
  FormEngineOptions,
  FormField,
  FormFileValue,
  FormSubmitPayload,
  ScriptProvider,
} from "@crownforms/core";
import type { GovUkPageProps } from "../layout/GovUkPage";

/** Host-supplied upload adapter used by the library `FormRenderer`. */
export interface FormUploadsAdapter {
  /** Set false to display the unavailable hint instead of the control. */
  enabled?: boolean;
  /** Optional client-side size limit in bytes (server limits always apply too). */
  maxBytes?: number;
  upload(file: File): Promise<FormFileValue>;
  remove?(file: FormFileValue): Promise<void> | void;
}

export interface FormSubmitContext {
  payload: FormSubmitPayload;
  engine: FormEngine;
  form: FormDefinition;
}

export interface FormSubmitResult {
  reference?: string;
  message?: string;
  redirectUrl?: string;
  [key: string]: unknown;
}

export interface FormRendererProps {
  form: FormDefinition;
  engineOptions?: Omit<FormEngineOptions, "now"> & { now?: Date | string };
  /** Render the GOV.UK page chrome. Defaults to true. */
  chrome?: boolean;
  /** Props for the GOV.UK page chrome. */
  page?: Partial<Omit<GovUkPageProps, "children">>;
  /** Show the check-your-answers step before submitting. Defaults to true. */
  showSummary?: boolean;
  /** Skip straight to confirmation (useful in tests/storybook). */
  initialPhase?: "form" | "check";
  onSubmit?: (context: FormSubmitContext) => Promise<FormSubmitResult | void> | FormSubmitResult | void;
  onSubmitted?: (context: FormSubmitContext, result: FormSubmitResult) => void;
  onBackToStart?: () => void;
  backHref?: string;
  beforeForm?: ReactNode;
  afterForm?: ReactNode;
  /** Called when a converted `button` field is activated. */
  onAction?: (field: FormField, engine: FormEngine) => void;
  /** Called once per engine with the bound JavaScript API (`FormApi`). */
  onReady?: (api: FormApi) => void;
  /** Receives the bound JavaScript API; cleared when the renderer unmounts. */
  apiRef?: RefObject<FormApi | null>;
  /**
   * Automatically run mapped `form.metadata.scripts` plans on their triggers
   * (load/ready/change/click/validate/submit). Defaults to true; plans with
   * `autoRun: false` are never auto-run. Set false for manual host control.
   */
  autoRunScripts?: boolean;
  /** Opt-in implementations for exotic platform calls exposed as provider calls in plans. */
  scriptProviders?: Record<string, ScriptProvider>;
  /** Upload endpoint adapter enabling `file` fields. */
  uploads?: FormUploadsAdapter | null;
  /** Alias for `uploads`. */
  uploadAdapter?: FormUploadsAdapter | null;
}

/** DOM root carrying the bound `formApi` property. */
export interface FormElement extends HTMLElement {
  formApi?: FormApi;
}

export type Phase = "form" | "check" | "success";
