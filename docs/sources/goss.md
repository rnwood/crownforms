## GOSS iCM (GOSS Digital Platform forms)

### Where the information comes from

GOSS publishes form documentation at
[docs.gossinteractive.com](https://docs.gossinteractive.com/forms) (Forms and
Workflow). The converter is exercised against two real GOSS iCM XML exports
published by West Berkshire Council under the Open Government Licence v2.0.

| Source | What it covers | Link |
| --- | --- | --- |
| Forms documentation home | Form fields, pages, options, handlers and workflow | [docs.gossinteractive.com/forms](https://docs.gossinteractive.com/forms) |
| Form Helper Functions | Index of all `helper.*` functions | [docs.gossinteractive.com/formhelperfunctions](https://docs.gossinteractive.com/formhelperfunctions) |
| The Form Helper Library | Handlers, helper functions and when they run | [article 3099](https://docs.gossinteractive.com/article/3099/The-Form-Helper-Library) |
| Function signatures and parameters | Parameters passed to handlers, validation and navigation functions | [article 10765](https://docs.gossinteractive.com/article/10765/Function-Signature-Parameters) |
| Common Field Properties | Label, hint, default, validators, help text, handlers and validation functions | [article 6631](https://docs.gossinteractive.com/article/6631/Common-Field-Properties) |
| Form Fields index | Input, display, layout and extra field categories | [article 6624](https://docs.gossinteractive.com/article/6624/Form-Fields) |
| Input Fields | Text, textarea, checkbox, checkbox group, drop-down, radio, date, date input, upload, address lookup, passwords, signature, reCAPTCHA, location | [article 6636](https://docs.gossinteractive.com/article/6636/Input-Fields) |
| Display and layout fields | Guidance text, HTML, horizontal rule, vertical/horizontal containers | [display fields](https://docs.gossinteractive.com/article/6634/Display-Fields), [layout fields](https://docs.gossinteractive.com/article/6637/Layout-Fields) |
| Options and list fields | How radio/checkbox/drop-down options and option groups are stored | [How options work](https://docs.gossinteractive.com/article/9003/How-Options-Work) |
| Individual fields | Checkbox, drop-down, radio group, date input, guidance text | [checkbox](https://docs.gossinteractive.com/defaultv2/checkbox), [select](https://docs.gossinteractive.com/defaultv2/select), [radio](https://docs.gossinteractive.com/defaultv2/radiogroup), [date input](https://docs.gossinteractive.com/article/7715/Date-Input), [guidance text](https://docs.gossinteractive.com/article/6817/Guidance-Text) |
| Repeating pages | Repeating pages, instances, min/max instances, wizard buttons | [Repeating pages](https://docs.gossinteractive.com/article/9802/Repeating-Pages), [Before you start](https://docs.gossinteractive.com/article/9830/Before-you-start) |
| Helper functions | `showField`, `hideField`, `queryFieldValue`, `updateFieldValue`, `setFieldValue`, `getFieldValue`, `getFieldValues`, `getPageValues`, `setPageValues`, focus/disable/enable, variables, button functions | [showField](https://docs.gossinteractive.com/article/6973/helper-showField-fieldName), [hideField](https://docs.gossinteractive.com/article/6918/helper-hideField-fieldName), [queryFieldValue](https://docs.gossinteractive.com/article/6935/helper-queryFieldValue-pageName-fieldName-defaultValue), [updateFieldValue](https://docs.gossinteractive.com/article/6981/helper-updateFieldValue-pageName-fieldName-value), [setFieldValue](https://docs.gossinteractive.com/article/9220/helper-setFieldValue-fieldName-fieldValue-pageInstance), [getFieldValue](https://docs.gossinteractive.com/article/9221/helper.getFieldValuefieldName-pageInstance), [getPageValues](https://docs.gossinteractive.com/article/9865/helper.getPageValuespageNamepageInstance), [setPageValues](https://docs.gossinteractive.com/article/12324/helper-setPageValues-pageName-pageData), [Form Field Functions](https://docs.gossinteractive.com/article/8994/Form-Field-Functions), [Form Button Functions](https://docs.gossinteractive.com/article/8995/Form-Button-Functions) |
| Release notes | Deprecation of `queryFieldValue`/`updateFieldValue` in favour of `getFieldValue`/`setFieldValue` (10.1.0.7) | [Update 10.1.0.7](https://docs.gossinteractive.com/article/9222/Update-10.1.0.7) |

### Export format

GOSS XML exports have the shape
`<icm version="…"><form id="…" name="…"><description>…</description><data><![CDATA[{…}]]></data></form></icm>`.
The CDATA JSON contains `FORM` with `NAME`, `TITLE`, `PROPERTIES`, `PAGES[]`
(each with `NAME`, `ID`, `PROPERTIES`, `FIELDS[]`). Fields have `TYPENAME`,
`NAME`, `ID`, `CONTAINEDFIELDS[]` and `PROPERTIES` where each property is
`{NAME, TYPE, VALUE}`. Form and page properties include `WIZARD`, `BUTTON`,
`ACTIONEMAIL`, `ACTIONMESSAGE`, `ACTIONDATABASE`, `ACTIONCUSTOM`,
`ACTIONMESSAGE`, `SCRIPTBUTTON`, `VALERRORS` and layout containers (`VERT`,
`HORZ`). The two real exports are `CCHSONLINEASSESMENTV2` (10.0.1.0 family
DEFAULTV2, 2 pages, 134 fields, 42 input fields) and `RWRBINORDERV2` (3 pages,
81 fields, 37 input fields).

### Field types

Component type names in the exports that the converter maps:

| GOSS `TYPENAME` | UI field | Handling |
| --- | --- | --- |
| `TEXT` | Text Input | **Converted and runs** → `text`; max length, width, validation (required, regex, length) and hints. |
| `TEXTAREA` | Text Area | **Converted and runs** → `textarea`; rows/columns, max length, validation and hints. |
| `CHECKBOX` | Checkbox | **Converted and runs** → `checkbox` with `TICKEDVALUE` preserved (used when normalising handler comparisons); default false/true mapped. |
| `CHECKBOXGROUP` / `CHECKGROUP` | Checkbox Group | **Converted** where present as a choice field (options parsed from `OPTIONS`); see option format below. |
| `SELECT` | Drop-down List | **Converted and runs** → `select` with choice groups flattened and empty option label. |
| `RADIOGROUP` | Radio Button Group | **Converted and runs** → `radio`, `TYPE` display style preserved in layout. |
| `DATE` / `DATEINPUT` | Date picker / Date Input (day/month/year boxes) | **Unknown field with properties preserved** (`FORMAT`, `AFTERDATE`, `BEFOREDATE`, `RANGE`, `VALIDDAYS`). |
| `HIDDEN` | Hidden field | **Converted** → `hidden` with its `VALUE` as default. |
| `GUIDANCETEXT` | Guidance Text | **Converted** → `html` when `ALLOWHTML` is true, otherwise `static`; `SHOW`/`JUSTIFICATION` preserved. |
| `HTML` | HTML content | **Converted and runs** → `html` (sanitised before rendering). |
| `HORIZONTALRULE` | Horizontal rule | **Converted and runs** → `divider`. |
| `VERT` / `HORZ` (or `ISCONTAINERFIELD`) | Layout containers | **Converted** — children converted recursively; containers with a title become a `group`, untitled containers become a section heading field. |
| `BUTTON` | Normal button | **Skipped** — label used for the Continue/Finish button where available; raw field preserved in metadata. |
| `WIZARD` | Wizard page controls | **Not a field** — `FINISHLABEL` used for the submit button label. |
| `VALERRORS` | Validation summary block | **Not a field** — handled by the GDS error summary. |
| `SCRIPTBUTTON` | Script button (custom JavaScript) | **Preserved only** with a warning; script never executed. |
| `ACTIONEMAIL`, `ACTIONMESSAGE`, `ACTIONDATABASE`, `ACTIONCUSTOM` | Submission actions | **Converted** — email/message become flow actions; database/custom become `database`/`custom` actions with raw type/properties preserved. |
| `UPLOAD` | File Upload | **Converted as unknown fields** with all properties preserved and a warning (no dedicated upload mapping). Properties include `REQUIRED`, `UPLOADLIMIT`, `ACCEPT`, `ACCEPTVALIDATED`, `MULTIUPLOADTOZIP`, `MULTIUPLOADFILES`, `MULTIUPLOADLIMIT`, `CAPTURE`. |
| `NUMBER` | Number Input | **Unknown field with all properties preserved** and a warning (properties include `NUMBERTYPE`, `MINVAL`, `MAXVAL`, `PREFIX`, `SUFFIX`, `REGEX`, `MAXLENGTH`). |
| `MULTISELECT` | List Box (multi-select) | **Unknown field with properties preserved**; value is a comma-separated string, `MINREQUIRED`/`MAXREQUIRED`, `OPTIONS`. |
| `COND` | Conditional Fields layout | **Not executed** — server-side `CONDFUNCTION` controls whether contained fields exist at all; the container becomes an unknown field with properties (`SHOW`, `CONDFUNCTION`) and its children preserved in metadata if not handled as a container. |
| `VERTACCORDION`, `CHECKGROUPACCORDION`, `RADIOGROUPACCORDION` | Accordion layouts / option accordions | **Unknown field with properties preserved**. |
| `ALERTBOX`, `HTMLTEMPLATE`, `HTMLSERVERTEMPLATE`, `HTMLAJAXTEMPLATE`, `D3CHART`, `DIMPLECHART`, `CHARTJSCHART`, `PASSWORDGUIDANCETEXT` | Display/content fields | **Unknown field with properties preserved** and a warning; Handlebars/chart content is not rendered. |
| `HELPERVARIABLE`, `HELPERVARIABLELOOKUP`, `VALIDATOR`, `TIMER`, `FORMMESSAGE`, `GOOGLEANALYTICEVENT`, `USERPROFILE`, `USERPROFILESAVE`, `APISERVERAJAX` | Miscellaneous fields / helper variables / validators | **Unknown field with properties preserved** and a warning; not executed. |
| `LOCATION`, `CLIENTLOCATION`, `HIDDENLOCATION`, `LOCATIONPICKER`, `ADDRESSLOOKUP`, `PASSWORD`, `PASSWORDNOSTORE`, `TEXTNOSTORE`, `SIGNATURE`, `RECAPTCHA`, `RECAPTCHAV2`, `WYSIWYG`, `CODEEDITOR` and any other type | — | **Unknown field with all properties preserved** and a `goss-field-type-unsupported` warning. |

`TYPENAME` strings for types not seen in the two seed exports are the upper-case
form of the documented designer slug and are treated as inferred; any type name
the converter does not recognise is preserved as an unknown field rather than
dropped.

Options for `SELECT`/`RADIOGROUP`/checkbox groups are stored as nested arrays
(option groups and `[value, label]` pairs); the converter flattens groups,
reads value/display pairs and picks up an empty first option as the select
placeholder. Empty option lists produce a warning.

### Field properties and validation

| Property / feature | Handling |
| --- | --- |
| `LABEL`, `HINT`/`HELPTEXT`, `SHOWLABEL`, `READONLY`, `ERRMSG` | **Converted** — label, hint, hidden label layout, read-only, required message. |
| `CHECKREQUIRED`, `REQUIRED` | **Converted** to required flag. |
| `DEFAULT` (string, boolean) | **Converted** to `defaultValue`. |
| `TICKEDVALUE` | **Preserved** and used to translate checkbox comparisons correctly to neutral booleans. |
| `MAXLENGTH`, `ROWS`, `COLUMNS`, `WIDTH`, `TYPE` (radio display style) | **Converted** to validation/layout/extensions. |
| `VALIDATION`/`PATTERN`/regex and `VALIDATIONMESSAGE` (text/textarea) | **Converted** for documented text/textarea properties; see `buildValidation` in `goss.ts`. |
| `VALFUNC` (validation script) | **Preserved only** with `goss-validation-script` warning; never executed. |
| `DEFFUNC` (default-value script) | **Preserved only** with `goss-script-unsupported` warning; never executed. |
| `PAGEINITHANDLER` (page handler) | **Symbolically translated** where it fits the supported subset; otherwise preserved with a warning. |
| `HANDLERS` (field handler), `changing`/`change` event code | **Symbolically translated** for supported statements; unsupported scripts preserved with a `goss-handler-*` warning. |
| Page `OPTIONAL`, title, name, id | Preserved in section metadata; title becomes the section title. |
| Form `TITLE`, `NAME`, `FORMINITHANDLER`, form `PROPERTIES` | Title/name converted; form init handler preserved with `goss-form-init-script`; all other form properties preserved. |
| Repeating pages (page repeat setting, min/max instances, repeating wizard buttons) | **Preserved in page metadata**; not expanded into repeaters. |
| Conditional page display/navigation (wizard button handlers returning pages) | **Not converted** into flow routes; preserved as script metadata. |

### JavaScript handlers and the helper library

GOSS forms use JavaScript handlers on fields and pages, validation/default
scripts, button scripts and initialisation scripts. CrownForms parses
JavaScript as data and symbolically executes a documented subset; **no
JavaScript is ever run**.

| Helper / feature | Docs | Handling |
| --- | --- | --- |
| `helper.showField(fieldName)` | [showField](https://docs.gossinteractive.com/article/6973/helper-showField-fieldName) | **Translated** into visibility conditions for the target field (combined across `if`/`else` branches). |
| `helper.hideField(fieldName)` | [hideField](https://docs.gossinteractive.com/article/6918/helper-hideField-fieldName) | **Translated** into negated visibility conditions. |
| `helper.queryFieldValue([pageName,] fieldName [, defaultValue])` | [queryFieldValue](https://docs.gossinteractive.com/article/6935/helper-queryFieldValue-pageName-fieldName-defaultValue) | **Translated** in handler expressions to the referenced field's value (deprecated in GOSS 10.1 in favour of `getFieldValue`). |
| `helper.getFieldValue(fieldName [, pageInstance])` | [getFieldValue](https://docs.gossinteractive.com/article/9221/helper.getFieldValuefieldName-pageInstance) | **Translated** as a value reference in simple expressions (repeating page instance argument not supported). |
| `helper.updateFieldValue([pageName,] fieldName, value)` | [updateFieldValue](https://docs.gossinteractive.com/article/6981/helper-updateFieldValue-pageName-fieldName-value) | **Translated** into a hidden read-only calculated field formula (`field.formula`) when the assignment can be expressed symbolically; otherwise preserved with a warning. |
| `helper.setFieldValue(fieldName, value [, pageInstance])` | [setFieldValue](https://docs.gossinteractive.com/article/9220/helper-setFieldValue-fieldName-fieldValue-pageInstance) | **Translated** the same way as `updateFieldValue`. |
| `helper.disableField` / `enableField` | [Form Field Functions](https://docs.gossinteractive.com/article/8994/Form-Field-Functions) | **Not translated** (no conditional read-only from handlers); script preserved if present. |
| `helper.focusField` | [Form Field Functions](https://docs.gossinteractive.com/article/8994/Form-Field-Functions) | **Not translated**; script preserved. |
| `helper.getFieldValues`, `getPageValues`, `setPageValues` | [getPageValues](https://docs.gossinteractive.com/article/9865/helper.getPageValuespageNamepageInstance), [setPageValues](https://docs.gossinteractive.com/article/12324/helper-setPageValues-pageName-pageData) | **Preserved only** (page-array data not modelled). |
| `helper.getVariable` and other variable helpers | [formhelperfunctions](https://docs.gossinteractive.com/formhelperfunctions) | **Preserved only** (no runtime variable store). |
| Button helpers (`showButton`, `hideButton`, `enableButton`, `disableButton`, `triggerButton`, etc.) | [Form Button Functions](https://docs.gossinteractive.com/article/8995/Form-Button-Functions) | **Not translated**; script buttons are preserved as metadata. |
| `if`/`else`, blocks, local `var` declarations, ternary `?:`, `&&`/`||`/`!`, comparisons, arithmetic, string/number/boolean literals, field comparisons against `TICKEDVALUE` | [Function signature parameters](https://docs.gossinteractive.com/article/10765/Function-Signature-Parameters), [Common Field Properties](https://docs.gossinteractive.com/article/6631/Common-Field-Properties) | **Translated** symbolically to Crown Expression for visibility; checkbox comparisons normalised to neutral booleans. |
| Any other statement or helper call | — | **Preserved only** with a warning; handler ignored for runtime logic. |

Example translated from `RWRBINORDERV2`: a checkbox handler in
`FIELD143` calls `helper.updateFieldValue("EMAILCCTO", helper.queryFieldValue("EMAIL"))`;
the converter emits a computed read-only `EMAILCCTO` field with formula
`FIELD143 == true ? text(EMAIL) : text('')`.

### Complete documented helper function inventory

GOSS documents roughly 150 `helper.*` functions; the ones CrownForms
symbolically executes are the five listed above (`showField`, `hideField`,
`queryFieldValue`/`getFieldValue`, `updateFieldValue`/`setFieldValue`). Every
other helper call is preserved as part of its handler script and is not
executed. Reference pages follow the pattern
`https://docs.gossinteractive.com/article/<id>/…` and the index is
[formhelperfunctions](https://docs.gossinteractive.com/formhelperfunctions).

| Family | Documented functions | Handling |
| --- | --- | --- |
| Field visibility and state | `showField` ([6973](https://docs.gossinteractive.com/article/6973)), `hideField` ([6918](https://docs.gossinteractive.com/article/6918)), `disableField` ([6893](https://docs.gossinteractive.com/article/6893)), `enableField` ([6896](https://docs.gossinteractive.com/article/6896)), `focusField`, `canFocusField`, `disableAutoFocus`, `enableAutoFocus`, `filterOptions`, `getDisplayedOptions` | `showField`/`hideField` **translated**; others **preserved only**. |
| Hints, markers and required state | `showFieldHint`, `hideFieldHint`, `showFieldHints`, `hideFieldHints`, `updateFieldHint`, `showFieldRequired`, `hideFieldRequired`, `showFieldOptional`, `hideFieldOptional`, `showFieldWhen`, `hideFieldWhen`, `showFieldRequiredWhen`, `showFieldOptionalWhen`, `validateRequiredWhen` (2026 conditional helpers) | **Preserved only** — no dynamic hint/marker state in the common runtime. |
| Field values and identity | `getFieldValue` ([9221](https://docs.gossinteractive.com/article/9221)), `setFieldValue` ([9220](https://docs.gossinteractive.com/article/9220)), `getFieldValues`, `getPageValues` ([9865](https://docs.gossinteractive.com/article/9865)), `setPageValues` ([12324](https://docs.gossinteractive.com/article/12324)), `getCurrentFieldName`, `getCurrentFieldID`, `getFieldID`, `getFieldIDOuter`, `getFieldsIDOuter`, `getFormID`, `getFormName`, `getFormDescription`, `getVersion`, deprecated `queryFieldValue` ([6935](https://docs.gossinteractive.com/article/6935)) and `updateFieldValue` ([6981](https://docs.gossinteractive.com/article/6981)) | Getters used in expressions and simple `updateFieldValue`/`setFieldValue` assignments **translated**; page-array and set-all (`setPageValues`) helpers **preserved only**. |
| Validation and errors | `errorDisplay`, `errorClear`, `errorClearAll`, `validateField`, `validatePage`, `isAsYouTypeValidation`, `isSubmitOnlyValidation`, `isHighlightValidFields`, `isInFormSubmission` | **Preserved only** — custom validation scripts are never run; static validation properties are converted where documented. |
| Variables and custom functions | `getVariable`, `setVariable`, `createPersistentVariable`, `deleteVariable`, `createCustomFn`, `invokeCustomFn`, `getCallableCustomFnNames`, `registerCustomFieldFn`, `invokeCustomFieldFn`, `getOptionVariableDisplayValue`, `getSiteVariable` | **Preserved only**. |
| Buttons, submission and action introspection | `triggerActionButton`, `showActionButton`, `hideActionButton`, `enableActionButton`, `disableActionButton`, `focusActionButton`, `querySubmissionAction`, `querySubmissionActionLabel`, `querySubmissionActionFieldName`, `querySubmissionActionIdentifier`, `getSubmissionHistory` | **Preserved only**. |
| Pages, navigation and repeating pages | `getPageName`, `getPageTitle`, `getPageNames`, `getPageInstance`, `getPageInstanceDisplay`, `getPageInstanceCount`, `getPageInstanceMin`, `getPageInstanceMax`, `validatePageInstanceCount`, `isPageRepeatable`, `isPageInstanceCountValidated`, `getRepeatingPageState`, `isFirstTimeOnCurrentPage`, `isFirstTimeOnCurrentPageInstance`, `getPreviousPageName`, `getPreviousPageInstance`, `getPreviousNavigablePageInstance`, `getPageMode`, `utilAddNewPageInstance`, `utilRemovePageData` | **Preserved only** — repeating pages are not converted to repeaters and navigation scripts are not executed. |
| Actions and API Server | `utilCreateAction`, `utilAddAction`, `utilAddActionProperty`, `utilCreateConfMessageAction`, `utilRemoveAction`, `utilRemoveAllActions`, `utilRemoveActionProperty`, `utilQueryActions`, `utilQueryActionProperties`, `utilQueryActionExecuteSkeleton`, `utilRemoveActionExecuteSkeleton`, `utilSetActionExecuteSkeleton`, `utilSetNotificationActionExecuteSkeleton`, `utilGetActionResults`, `utilGetActionFailure`, `utilSetActionFailure`, `utilSetActionResults`, `utilCreateAPIServer`, `utilInvokeAPIServer`, `utilServerAPIServerCall`, `utilGetFieldNames` | **Preserved only**; server-side scripts and endpoint definitions are not run. |
| Runtime state and DOM utilities | `isClient`, `isServer`, `isSkeleton`, `isRenderedInIcm`, `isAssisted`, `getServerid`, `trace`, `showBusy`, `hideBusy`, `isBusyDisplayed`, `setBusyOptions`, `setSubmissionBusyField`, `utilFieldSizeChanged`, `utilHash`, `utilHtmlEsc`, `utilEscValueSelector`, `utilArrayToList`, `utilListToArray`, `utilExpandTemplate`, `utilExpandJSONTemplate`, `utilExpandFieldVariableTemplate`, `utilLoadCSS`, `utilLoadScript`, `utilLoadScripts`, and the low-level jQuery DOM wrappers (`utilShowHideField`, `utilEnableDisableField`, `utilEnableDisableButtonField`, `utilMakeReadOnlyField`, `utilFocusField`, `utilFocusCheckedField`, `utilClearErrorBlock`, `utilDisplayErrorBlock`, `utilGetInputValue`, `utilSetInputValue`, `utilGetCheckedInputValue`, `utilSetCheckedInputValue`, `utilGetSelectedInputValue`, `utilSetSelectedInputValue`, `utilRefreshSelectOptions`, `utilFilterSelectOptions`, `utilShowHideActionButtonField`, `utilTriggerClickEvent`) | **Preserved only**. |

Template hooks that can be attached to fields/pages/forms (handlers, default
functions `DEFFUNC`, validation `VALFUNC`, error message functions `ERRMSGFUNC`,
form/page init handlers, wizard navigation functions, button functions, `COND`
layout `CONDFUNCTION`, options functions `OPTIONSFUNC`, email data functions)
are all preserved as script metadata when present; only the documented subset
inside handlers is symbolically translated.

### Platform features outside the field model

| Feature | Handling | Docs |
| --- | --- | --- |
| Form families and skeletons (DEFAULTV2, runtime/HTML/control/validation skeletons), custom properties and field types | **Out of scope** — preserved in metadata where exported | [Form families](https://docs.gossinteractive.com/article/3094/An-Introduction-to-Form-Families-and-Skeletons) |
| Publishing, version history, form groups, blueprints, snippets and smart snippets | **Out of scope** | [Publishing](https://docs.gossinteractive.com/article/6598/Publishing-Forms), [Version history](https://docs.gossinteractive.com/article/6601/Form-Version-History) |
| Export/import XML format; external types (`FORM_<NAME>`) | **Read for conversion**; external type names and iCM attributes preserved in metadata | [Exporting forms](https://docs.gossinteractive.com/article/6594/Copy-Create-Edit-Delete-and-Export-Forms), [Importing forms](https://docs.gossinteractive.com/article/6597/Importing-Forms), [External types](https://docs.gossinteractive.com/article/2989/Forms-and-External-Type-Definitions) |
| Handlebars templates and custom helpers (`FIELD`, `VARIABLE`, `RENDEREDFORM`, `DOCFIELD`, `IMAGEFIELD`, `UPLOADFIELD`, `NAVIGATIONBUTTON`, `INSTANCES`, `SCRIPTBUTTON`, `SIGNATUREFIELD`) | **Preserved only** — template content is not rendered | [Handlebars editors](https://docs.gossinteractive.com/handlebarseditors), [custom helpers](https://docs.gossinteractive.com/article/6610/Custom-Handlebars-Helpers) |
| Workflow actions, History/LogEvent, payments (Adelante, Bottomline, Capita, Civica, Gov.UK Pay, Paris, PayPal, Realex, SecureTrading, Worldpay), user account actions, XML over HTTP, script actions, Talend upload | **Preserved as flow actions/metadata** where exported; never executed by the runtime | [Action fields](https://docs.gossinteractive.com/article/6632/Action-Fields), [lifecycle](https://docs.gossinteractive.com/article/4495/The-Form-Lifecycle-Control-and-Action-Processing), [payments](https://docs.gossinteractive.com/article/3009/Using-the-Form-Payment-Fields) |
| Server-side validation repetition, API Server workers, Form Service sessions, iCM Form Apps, read-only rendering modes (`ROTEMPLATE`, `CALCFUNCTION`) | **Out of scope / host concern** | [Form service worker](https://docs.gossinteractive.com/apiserver/workers/formsservice), [read-only forms](https://docs.gossinteractive.com/article/9899/Read-Only-Forms) |

### Actions and pages

| Export item | Handling |
| --- | --- |
| Pages (`PAGES[]`) | **Converted** — each page with at least one converted question becomes a form stage/section in order; pages with no fields are omitted with a warning. |
| Confirmation / submission message (`ACTIONMESSAGE` or handler-assigned message) | **Converted** to `submission.message` and a `message` flow action. |
| Email action (`ACTIONEMAIL`: to, from, subject, body, etc.) | **Converted, host adapter** — becomes an `email` flow action and populates `submission.emailRecipients`/`replyTo` when static addresses exist. No email is sent by the runtime. |
| Database action (`ACTIONDATABASE`) | **Converted, host adapter** — becomes a `database` flow action with raw type/properties preserved. |
| Custom/other action (`ACTIONCUSTOM`, unknown `ACTION*`) | **Preserved** as a `custom` action with raw properties. |
| Page order / conditional navigation / wizard handlers | **Converted as a linear flow** in page order (form stages then confirmation); conditional page branching implemented in JavaScript is preserved as script metadata, not as routes. |
| Form/page access, external types, workflow/case integration, session data, iCM article extras | **Preserved in metadata or out of scope**. |

### Reverse export (common format → GOSS)

Not implemented; there is no public XSD or schema for the full JSON inside the
XML wrapper.
