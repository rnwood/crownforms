import type { CrownFormulaFunction } from "../expression/formula";
import type { FormChoice, FormDefinition, FormFieldType, FormValidation } from "../model/types";
import type {
  FormEngineSnapshot,
  FormFlowProgress,
  FormSubmitPayload,
  FormSummaryRow,
  FormValidationError,
} from "../runtime/engine";

export type AuthoritativeSessionStatus = "draft" | "submitted";
export type AuthoritativePhase = "form" | "check" | "success";

export interface AuthoritativeConfirmation {
  reference: string;
  message?: string;
  redirectUrl?: string;
  [key: string]: unknown;
}

export interface AuthoritativeContext {
  /** Server-derived values available to `token("...")` in expressions. Never trust client tokens. */
  tokens?: Record<string, unknown>;
  /** Fixed evaluation time (server clock). */
  now?: Date | string;
  /** Optional host functions available to Crown Expression. */
  functions?: Record<string, CrownFormulaFunction>;
}

export interface AuthoritativeFieldView {
  key: string;
  type: FormFieldType;
  label: string;
  hint?: string;
  content?: string;
  description?: string;
  placeholder?: string;
  visible: boolean;
  required: boolean;
  readOnly: boolean;
  value?: unknown;
  errors: string[];
  /** True when the field's choices come from a server lookup endpoint. */
  lookup?: boolean;
  /** Safe lookup execution hints for the renderer (no source or input expressions). */
  lookupTrigger?: "initial" | "onChange" | "manual" | "once";
  lookupDependencyKey?: string;
  lookupNoResultsMessage?: string;
  options?: FormChoice[];
  multiple?: boolean;
  allowOther?: boolean;
  otherLabel?: string;
  /** Companion free-text value for an `allowOther` field. */
  otherValue?: string;
  validation?: FormValidation;
  selectLabel?: string;
  addLabel?: string;
  removeLabel?: string;
  minItems?: number;
  maxItems?: number;
  layout?: { width?: string; labelPosition?: string; displayStyle?: string; rows?: number; columns?: number };
  /** Repeater instances with their own field-view tree. */
  instances?: Array<{ index: number; fields: AuthoritativeFieldView[] }>;
  /** Group children (or repeater children as a schema hint). */
  children?: AuthoritativeFieldView[];
}

export interface AuthoritativeSectionView {
  id: string;
  title: string;
  description?: string;
  visible: boolean;
  fields: AuthoritativeFieldView[];
}

/** Authoritative view returned to untrusted clients. Contains computed state, not raw rules. */
export interface AuthoritativeViewState {
  sessionId: string;
  revision: number;
  status: AuthoritativeSessionStatus;
  formId: string;
  formVersion: string;
  definitionHash: string;
  phase: AuthoritativePhase;
  stageId: string | null;
  sectionId: string | null;
  step: number;
  totalSteps: number;
  progress: FormFlowProgress | null;
  sections: AuthoritativeSectionView[];
  /** Visible, server-resolved values only (hidden field values are never returned). */
  values: Record<string, unknown>;
  errors: FormValidationError[];
  summary?: FormSummaryRow[];
  confirmation?: AuthoritativeConfirmation;
}

/** Server-side session record. Never send the engine snapshot or raw inputs to a client. */
export interface AuthoritativeSessionRecord {
  id: string;
  formId: string;
  formVersion: string;
  definitionHash: string;
  ownerId: string;
  revision: number;
  status: AuthoritativeSessionStatus;
  phase: AuthoritativePhase;
  stageId: string | null;
  step: number;
  engineState: FormEngineSnapshot;
  /** Raw user inputs accepted from client commands (no calculated/read-only fields). */
  inputs: Record<string, unknown>;
  errors: FormValidationError[];
  createdAt: string;
  updatedAt: string;
  submittedAt?: string;
  confirmation?: AuthoritativeConfirmation;
  idempotencyKey?: string;
  payload?: FormSubmitPayload;
}

export interface AuthoritativeRejection {
  fieldKey: string;
  code: string;
  message: string;
}

export interface AuthoritativeMutationResult {
  ok: boolean;
  session: AuthoritativeSessionRecord;
  view: AuthoritativeViewState;
  rejected?: AuthoritativeRejection[];
  errors?: FormValidationError[];
}

export interface AuthoritativeLookupResponse {
  fieldKey: string;
  choices: FormChoice[];
  status: "idle" | "loading" | "loaded" | "error";
  error?: string;
}

/** Public definition sent to the browser: rules, scripts, formulas and private metadata removed. */
export interface PublicFormDefinition {
  format: FormDefinition["format"];
  version: FormDefinition["version"];
  id: string;
  name: string;
  title?: string;
  description?: string;
  submission?: FormDefinition["submission"];
  sections: FormDefinition["sections"];
  flow?: FormDefinition["flow"];
}

export interface AuthoritativeSessionResponse {
  definition: PublicFormDefinition;
  version: string;
  hash: string;
  view: AuthoritativeViewState;
}

export interface AuthoritativeErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
  view?: AuthoritativeViewState;
}

export interface AuthoritativeDefinitionResponse {
  definition: PublicFormDefinition;
  version: string;
  hash: string;
}

/** Untrusted frontend client contract for the authoritative backend. */
export interface FormAuthorityClient {
  getDefinition(formId: string, version?: string): Promise<AuthoritativeDefinitionResponse>;
  createSession(formId: string): Promise<AuthoritativeSessionResponse>;
  getSession(sessionId: string): Promise<AuthoritativeSessionResponse>;
  applyInputs(
    sessionId: string,
    revision: number,
    changes: Record<string, unknown>,
  ): Promise<AuthoritativeSessionResponse>;
  navigate(
    sessionId: string,
    revision: number,
    action: "next" | "previous" | "goToStage",
    targetStageId?: string,
  ): Promise<AuthoritativeSessionResponse>;
  lookup(sessionId: string, fieldKey: string, query?: Record<string, unknown>): Promise<AuthoritativeLookupResponse>;
  submit(sessionId: string, revision: number, idempotencyKey?: string): Promise<AuthoritativeSessionResponse>;
}
