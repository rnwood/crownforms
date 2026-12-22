import type {
  AchieveChoice,
  AchieveField,
  AchieveFieldProps,
  AchieveForm,
  AchieveSection,
  FormTree,
  ValueMap,
} from "../types";

export type RendererMode = "gds" | "compatibility";

export interface LookupRequest {
  lookupId: string;
  fieldKey: string;
  templateKey: string;
  fieldType: string;
  value: unknown;
  values: ValueMap;
  resolveToken: (path: string) => unknown;
}

export interface LookupAdapter {
  lookup(request: LookupRequest): Promise<AchieveChoice[]>;
}

export interface LookupState {
  status: "idle" | "loading" | "loaded" | "error";
  choices: AchieveChoice[];
  error?: string;
}

export interface EngineDiagnostic {
  code:
    | "expression-error"
    | "unsupported-field"
    | "missing-subform"
    | "missing-lookup-adapter"
    | "lookup-error"
    | "default-error"
    | "subform-cycle";
  message: string;
  fieldKey?: string;
}

export interface EngineOptions {
  initialValues?: ValueMap;
  /** External tokens such as product1, case_ref, user_fullname. */
  tokens?: Record<string, unknown>;
  /** Query-string style tokens accessed as `{querystring:name}`. */
  query?: Record<string, string>;
  /** Fixed clock for deterministic tests and server rendering. */
  now?: Date | string;
  lookupAdapter?: LookupAdapter;
  mode?: RendererMode;
  validateOnInit?: boolean;
  /** Called whenever values, visibility, errors or submission state changes. */
  onChange?: (snapshot: FormSnapshot) => void;
}

export interface ChoiceView {
  label: string;
  /** String form value used by inputs and bound to token comparisons. */
  value: string;
}

export interface SubformInstanceView {
  /** Empty string for non-repeatable subforms. */
  id: string;
  scope: string;
  sections: SectionView[];
}

export interface FieldView {
  key: string;
  templateKey: string;
  domId: string;
  focusTargetId: string;
  dataName: string;
  type: string;
  label: string;
  rawLabel: string;
  hint: string;
  visible: boolean;
  /** Human-readable explanation when the field is hidden at runtime. */
  hiddenReason?: string;
  required: boolean;
  readOnly: boolean;
  value: unknown;
  error?: string;
  choices: ChoiceView[];
  props: AchieveFieldProps;
  sectionKey: string;
  topSectionKey: string;
  depth: number;
  /** For subform fields. */
  instances?: SubformInstanceView[];
  repeatable?: boolean;
  minimumRepeats?: number;
  maximumRepeats?: number;
  canAdd?: boolean;
  canRemove?: boolean;
  lookupStatus?: LookupState["status"];
  lookupError?: string;
  lookupTrigger?: string;
  missingSubform?: string;
}

export interface SectionView {
  key: string;
  templateKey: string;
  title: string;
  visible: boolean;
  /** Human-readable explanation when the section is hidden at runtime. */
  hiddenReason?: string;
  fields: FieldView[];
  error?: string;
  errorDomId: string;
  topSectionKey: string;
  depth: number;
}

export interface ValidationError {
  key: string;
  message: string;
  targetId: string;
  sectionKey: string;
  topSectionKey: string;
}

export interface SummaryItem {
  key: string;
  label: string;
  value: string;
  sectionKey: string;
  topSectionKey: string;
  targetId: string;
}

export type SubmissionStatus = "idle" | "submitting" | "success" | "error";

export interface SubmissionResult {
  reference?: string;
  message?: string;
  redirectUrl?: string;
  [key: string]: unknown;
}

export interface SubmissionState {
  status: SubmissionStatus;
  result?: SubmissionResult;
  error?: string;
}

export interface SubmissionPayload {
  submission: {
    formId?: string;
    formName: string;
    formDefinition: AchieveForm;
    formValues: ValueMap;
    tokens: Record<string, unknown>;
    created: string;
    product: "CrownForms";
    mode: RendererMode;
  };
}

export interface SubmitContext {
  values: ValueMap;
  tokens: Record<string, unknown>;
  payload: SubmissionPayload;
  snapshot: FormSnapshot;
}

export interface FormSnapshot {
  version: number;
  formId?: string;
  name: string;
  description: string;
  mode: RendererMode;
  sections: SectionView[];
  values: ValueMap;
  errors: Record<string, string>;
  errorList: ValidationError[];
  summary: SummaryItem[];
  submission: SubmissionState;
  diagnostics: EngineDiagnostic[];
  /** Visible sections in document order. */
  visibleSections: SectionView[];
  /** Whether `validateAll` or `validateSection` has revealed errors. */
  validationActive: boolean;
}

export interface SectionDescriptor {
  key: string;
  section: AchieveSection;
  fields: FieldDescriptor[];
  owner: FieldDescriptor | null;
}

export interface FieldDescriptor {
  key: string;
  dataName: string;
  field: AchieveField;
  parent: FieldDescriptor | null;
  owner: FieldDescriptor | null;
  depth: number;
  children: FieldDescriptor[];
  sections: SectionDescriptor[];
}

export type { FormTree };
