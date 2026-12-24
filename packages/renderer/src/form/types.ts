import type { ReactNode, RefObject } from "react";
import type {
  FormApi,
  FormDefinition,
  FormEngine,
  FormEngineOptions,
  FormField,
  FormFileValue,
  FormSubmitPayload,
  ResolvedTheme,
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

export interface FormGeocodeResult {
  lat: number;
  lng: number;
  label?: string;
}

/** Host-supplied geocoding adapter for native map fields (address/postcode → coordinates). */
export type FormGeocodeAdapter = (query: string) => Promise<FormGeocodeResult[]>;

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

export type PaymentIntentStatus = "created" | "pending" | "paid" | "failed" | "cancelled" | "refunded";

/** Public payment intent shape returned by host payment endpoints (never includes clientSecret). */
export interface PaymentIntentView {
  id: string;
  provider: string;
  /** Integer amount in minor units (for example pence). */
  amount: number;
  currency: string;
  status: PaymentIntentStatus | string;
  reference?: string;
  description?: string;
  redirectUrl?: string;
  testMode?: boolean;
  [key: string]: unknown;
}

export interface PaymentCheckoutRequest {
  sessionId: string;
  fieldKey: string;
  provider?: string;
  /** Resolved major-unit amount displayed/charged for the field. */
  amount?: number | string;
  currency?: string;
  description?: string;
  testMode?: boolean;
  returnUrl?: string;
  idempotencyKey?: string;
}

/**
 * Host-supplied checkout adapter for payment fields. The default host wires
 * this to server-authoritative intent creation and public status polling; it
 * never loads vendor checkout JavaScript.
 */
export interface FormPaymentsAdapter {
  /** Set false to display the unavailable hint instead of the pay control. */
  enabled?: boolean;
  createIntent(request: PaymentCheckoutRequest): Promise<PaymentIntentView>;
  getIntent(intentId: string): Promise<PaymentIntentView>;
  /** Optional redirect implementation; defaults to assigning `window.location`. */
  redirect?(url: string): void;
  /** Poll interval for pending intents in ms (0 disables polling; default 2500). */
  pollIntervalMs?: number;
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
  /** Optional host geocoding adapter for `map` fields. Without it the map picker falls back to coordinates. */
  geocode?: FormGeocodeAdapter | null;
  /** Force the GDS or optional non-GDS/white-label presentation. Defaults to theme.tokens.appearance.rendererStyle or "gds". */
  rendererStyle?: "gds" | "white-label";
  /** Resolved flexible theme; defaults to the standard GOV.UK page chrome. */
  theme?: ResolvedTheme;
}

/** DOM root carrying the bound `formApi` property. */
export interface FormElement extends HTMLElement {
  formApi?: FormApi;
}

export type Phase = "form" | "check" | "success";
