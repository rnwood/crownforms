/**
 * Wire types for Granicus Service Designer definition documents.
 *
 * These intentionally describe the raw documents closely. Service Designer props are
 * loosely typed and vary by field type, so every props object carries an index
 * signature and values are narrowed by the runtime where they are used.
 */

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type AchieveFieldType =
  | "text"
  | "textarea"
  | "richText"
  | "html"
  | "staticText"
  | "radio"
  | "checkbox"
  | "select"
  | "date"
  | "datetime"
  | "time"
  | "number"
  | "upload"
  | "subform"
  | "autoLookup"
  | "button"
  | "line"
  | "mapSingle"
  | "mapMultiple"
  | (string & {});

export interface AchieveChoice {
  label: string;
  value: string | number | boolean | null;
  [key: string]: unknown;
}

export interface AchieveSubmissionProps {
  message?: string | null;
  api?: string | null;
  download?: string | null;
  cancel_redirect?: string | null;
  continue?: string | null;
  conditionInputs?: unknown;
  showDownload?: boolean;
  showMessage?: boolean;
  serverSubmit?: boolean;
  redirect?: string | null;
  condition?: string | null;
  printableIntegrationId?: string | null;
  newPaymentMethod?: boolean;
  [key: string]: unknown;
}

export interface AchieveFormProps {
  id?: string;
  category?: string;
  saveSubmissionData?: boolean;
  tags?: string;
  navigateAwayWarning?: string | null;
  navigateAwayWarn?: boolean;
  validateOnInit?: boolean;
  stopOnFailure?: boolean | string;
  stickyError?: boolean;
  showFormReference?: boolean;
  mustBeValid?: boolean;
  hideHeader?: boolean;
  isSubform?: boolean;
  isPublished?: boolean;
  integrations?: AchieveIntegration[];
  notes?: boolean;
  submission?: AchieveSubmissionProps;
  save?: Record<string, unknown>;
  hideSaveUrl?: boolean;
  secureField?: boolean;
  requireRecaptcha?: boolean;
  requireRecaptchaNotice?: string;
  recaptchaSubmitNotice?: string;
  [key: string]: unknown;
}

export interface AchieveIntegration {
  id: string;
  condition?: string | null;
  repeat_against?: string | null;
  type_condition?: string | null;
  conditionInputs?: unknown[];
  [key: string]: unknown;
}

/** Loose, raw field props. Use helper functions in `props.ts` for typed reads. */
export interface AchieveFieldProps {
  label?: string | null;
  dataName?: string | null;
  displayName?: boolean | string | null;
  hidden?: boolean | string | null;
  labelPosition?: string | null;
  labelClass?: string | null;
  inputClass?: string | null;
  outerClass?: string | null;
  width?: string | number | null;
  helpText?: string | null;
  readOnly?: boolean | string | null;
  mandatory?: boolean | string | null;
  mandatoryMessage?: string | null;
  mandatoryCondition?: string | null;
  readonlyCondition?: string | null;
  displayCondition?: string | null;
  validationCondition?: string | null;
  validationConditionMessage?: string | null;
  validationMask?: string | null;
  validationMaskMessage?: string | null;
  validationMaskMessageValue?: string | null;
  _custom_regex_?: string | null;
  defaultValue?: unknown;
  defaultValueText?: string | null;
  defaultType?: string | null;
  minimumLength?: string | number | null;
  maximumLength?: string | number | null;
  minimumLengthMessage?: string | null;
  maximumLengthMessage?: string | null;
  lengthCount?: boolean | string | null;
  minimumValue?: string | number | null;
  maximumValue?: string | number | null;
  minimumValueMessage?: string | null;
  maximumValueMessage?: string | null;
  summaryField?: boolean | string | null;
  showInSummary?: boolean | string | null;
  hideWhenBlank?: boolean | string | null;
  displayStyle?: string | null;
  styleAsButton?: boolean | string | null;
  content?: string | null;

  // Choice fields
  listSource?: string | null;
  listOfValues?: AchieveChoice[] | null;
  selectLabel?: string | null;
  allowMultiple?: boolean | string | null;
  allowOther?: boolean | string | null;
  enableFilter?: boolean | string | null;
  disableEmptyValue?: boolean | string | null;
  selectCondition?: string | null;
  minimumChoices?: string | number | null;
  maximumChoices?: string | number | null;
  minimumChoicesMessage?: string | null;
  maximumChoicesMessage?: string | null;
  tokenName?: string | null;

  /** Property keys whose stored value is an expression (fx) rather than a static value. */
  crownExpressionProps?: string[];
  // Lookups and buttons
  lookup?: string | null;
  /** CrownForms host lookup editor settings stored alongside Service Designer lookup props. */
  crownLookup?: Record<string, unknown> | null;
  lookupCondition?: string | null;
  lookupButton?: string | null;
  noResultsMessage?: string | null;
  preventRunningOnInitialisation?: boolean | string | null;
  noRetryOnIntegrationFailure?: boolean | string | null;
  action?: string | null;
  buttonText?: string | null;

  // Dates and times
  dateFormat?: string | null;
  dateFormatMessage?: string | null;
  displayAsSeparated?: boolean | string | null;
  showSeconds?: boolean | string | null;
  timeFormat?: string | null;
  timeFormatMessage?: string | null;
  separatedDateDefaultValue?: unknown;

  // Numbers
  prefix?: string | null;
  suffix?: string | null;
  decimalPlaces?: string | number | null;
  numberToText?: boolean | string | null;

  // Uploads
  maximumNumberOfFiles?: string | number | null;
  maximumFileSize?: string | number | null;
  fileType?: string[] | null;
  otherExtensions?: string | null;
  fileTypeMessage?: string | null;
  maximumFileSizeMessage?: string | null;
  maximumNumberOfFilesMessage?: string | null;
  launchCamera?: boolean | string | null;

  // Subforms
  formId?: string | null;
  formName?: string | null;
  form?: string | null;
  repeatable?: boolean | string | null;
  minimumRepeats?: string | number | null;
  maximumRepeats?: string | number | null;
  minimumRepeatsMessage?: string | null;
  maximumRepeatsMessage?: string | null;
  totalColumn?: string[] | null;
  tablePosition?: string | null;
  disableAdd?: boolean | string | null;
  disableEdit?: boolean | string | null;
  disableDelete?: boolean | string | null;
  disableAddOnCalculations?: boolean | string | null;
  popupTitle?: string | null;

  // Rich text
  richMode?: string | null;
  richType?: string | null;
  richTheme?: string | null;
  noHTMLTags?: boolean | string | null;
  richModeCalculation?: unknown;

  // Maps
  initialZoom?: string | number | null;
  initialViewCentre?: string | null;
  mapTileService?: string | null;
  customBasemapLayer?: string | null;
  customLayers?: unknown;
  boundaryLayer?: string | null;
  staticMap?: boolean | string | null;
  showControls?: boolean | string | null;
  allowOutside?: boolean | string | null;
  showInitialMarker?: boolean | string | null;
  informationBubble?: unknown;
  disableAutoPan?: boolean | string | null;
  listOfPoints?: unknown;
  popupFields?: unknown;
  clustered?: boolean | string | null;
  height?: string | number | null;

  [key: string]: unknown;
}

export interface AchieveField {
  type: AchieveFieldType;
  props: AchieveFieldProps;
  id?: string;
  conditionInputs?: unknown[];
  [key: string]: unknown;
}

export interface AchieveSectionProps {
  hideCancel?: boolean;
  displayCondition?: string | null;
  validation?: string | null;
  validationMessage?: string | null;
  validationInputs?: unknown;
  conditionInputs?: unknown;
  validationLookup?: Record<string, unknown>;
  /** Field/section property keys whose stored value is an expression rather than static text. */
  crownExpressionProps?: string[];
  [key: string]: unknown;
}

export interface AchieveSection {
  name: string;
  id?: string;
  url?: string;
  props: AchieveSectionProps;
  fields: AchieveField[];
  [key: string]: unknown;
}

export interface AchieveForm {
  formName: string;
  formDescription?: string;
  props: AchieveFormProps;
  sections: AchieveSection[];
  [key: string]: unknown;
}

/** A loaded form and the referenced subforms, keyed by `AF-Form-*` id. */
export interface FormTree {
  root: AchieveForm;
  subforms: Record<string, AchieveForm>;
}

/** Runtime value for a field. */
export type FieldValue = string | number | boolean | string[] | File[] | null | undefined | unknown;

export type ValueMap = Record<string, unknown>;
