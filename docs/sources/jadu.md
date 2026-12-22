## Jadu XFP (Jadu Central / Jadu Forms)

### Where the information comes from

No official public JSON Schema or format specification exists for Jadu XFP
exports. The compatibility table below is built from official Jadu Central
documentation, the public Jadu Library of real form packages, and the public
JaduAutomatedFormBuilder generator.

| Source | What it covers | Link |
| --- | --- | --- |
| Jadu Central documentation | Forms, templates, elements, logic, prefills, rules and actions, payments, bookings, publishing, variables | [docs.jadu.net/central](https://docs.jadu.net/central/), [Forms](https://docs.jadu.net/central/form-management/forms/) |
| Jadu Central export/import | What an export contains, health checks, version compatibility | [Exporting a form](https://docs.jadu.net/central/form-management/forms/export), [Importing a form](https://docs.jadu.net/central/form-management/forms/import) |
| Jadu Library (GitHub) | 51 real public form packages (the main public export evidence) | [github.com/jadu/Library](https://github.com/jadu/Library), [LICENSE.md (CC BY-SA 4.0)](https://github.com/jadu/Library/blob/master/LICENSE.md) |
| Jadu Form Builder FAQs and XFP upgrade notes | Export generations (ZIP vs legacy TAR), internal model and field names | [Form Builder FAQs](https://docs.jadu.net/central/blog/form-builder-faqs), [XFP 8.0.0 upgrade guidance](https://docs.jadu.net/central/developer/upgrades/guidance/xfp-8) |
| JaduAutomatedFormBuilder | A second, builder-only export shape (`liveVersion`, `componentGUID`, inline placeholders) and generator limits | [github.com/rf00132/JaduAutomatedFormBuilder](https://github.com/rf00132/JaduAutomatedFormBuilder) |
| Jadu Central 4/8 fields, branching, rules and actions | Feature lists and settings | [Fields and sections](https://docs.jadu.net/central/form-management/forms/templates/elements/sections), [Branching](https://docs.jadu.net/central/form-management/forms/branching), [Logic](https://docs.jadu.net/central/form-management/forms/logic/), [Rules and actions](https://docs.jadu.net/central/form-management/forms/rules_and_actions/), [Prefills](https://docs.jadu.net/central/form-management/forms/prefills/), [Variables](https://docs.jadu.net/central/form-management/forms/variables/) |

### Export package layouts

A Jadu XFP form export is a ZIP archive (modern) or TAR archive (legacy). The
ZIP contains `form.json`, `structure/pages.json`, `structure/branching.json`,
one JSON file per page template under `page-templates/`, optional action
templates/rules under `actions/`, and optional files under `misc/`.

| Package part | Real Jadu Library generation (observed in 51 packages) | Builder generation (`JaduAutomatedFormBuilder`) | Handling |
| --- | --- | --- | --- |
| `form.json` | `title`, `instructions`, `progressBar` (`"0"`/`"1"` strings), `allowUnregistered`, `resumeAtStart`, `reCaptcha`, `internalOnly`, `metadata`, `categories` | Same fields with booleans, plus `embeddable`, `contentPlaceholders` | **Converted** to title/description/instructions and preserved metadata. |
| `structure/pages.json` | Array of `{id, templateID, metadata:{id,title,instructions}}` | Same | **Converted** — page titles/instructions become sections/stages. |
| `page-templates/*.json` (library generation) | `id`, `isFormSpecific`, `version.metadata`, `version.sections[{name,title,questions,structure,…}]` | — | **Converted**. |
| `page-templates/*.json` (builder generation) | — | `id`, `liveVersion.pageSections`, `formID`, `componentGUID` | **Converted**. |
| `structure/branching.json` | Rows with `pageID`, `questionName`, `questionPageID`, `sectionName`, `logicID`, `ruleNumber`, `conditionNumber`, `conditionOperator`, `conditionLiteralValue`, `goToPageID`, `clauseType`, `data` | Linear `{pageID, clause, ruleNumber, conditionNumber, goToPageID}` only | **Converted** to flow default next steps and conditional routes (see Branching). |
| `actions/templates/*.json` | `id`, `actionType` (hash or class name), `title`, `mappings[{field,type,value,secondaryValue,label}]` | `id`, `actionType`, `title`, `mappings[{destination,source:{value,type,…},contentPlaceholders}]` | **Converted** to confirmation flow actions where recognised; otherwise preserved as `custom` actions. |
| `actions/rules/*.json` | `clauseStructure`, `actions[{actionType, data}]`, `title`, `runTime`, `enabled` | `actions[{id,actionType,template,inputs}]`, `title`, `runtime`, `enabled`, `clauseGroups` | Enabled rules are followed; question-clause conditions become action guards; unsupported clauses are preserved with warnings. |
| `misc/placeholders.json` | Records `{contentIdentifier:"<templateId>_<field>", field, type, value, secondaryValue}` | Inline `contentPlaceholders` | **Converted** into action `placeholders` metadata with field keys resolved for answer/logic placeholders where possible. |
| `misc/logics/*.json` | `id`, `name`, `type` (`maths`, `literal`, `predefined`, `conditional`), `formula`, `decimalPlaces`, `inputs`, `conditional` | Not generated | **Converted** to hidden calculated fields for `maths`, `literal` and `conditional`; `predefined` preserved. |
| `misc/prefills.json` | Array `{pageID, sectionName, questionName, sourceType, sourceValue}` | Not generated (real packages may contain it) | **Converted** into field formula/defaults or token formulas where resolvable (raw records preserved in metadata); see Prefills and variables below. |
| `misc/logic_definitions.json`, `misc/pdfs.json`, `misc/ic_inputs.json`, `misc/data-retention.json`, `misc/images.json` | Reusable definitions, PDF mappings, integrated input mappings, retention policy, image metadata | Not generated | **Preserved only** in metadata. |
| `checksums.json`, `version.json` | Library packages contain `checksums.json` (SHA-1 per file) and no `version.json`. Builder adds placeholder `version.json`. | — | **Not needed for conversion**; preserved as package files in metadata. |
| Legacy `.tar` export | PHP-serialised `forms/form_structure.txt` etc. | — | **Out of scope** (no public schema and superseded by the ZIP format). |

### Pages, sections and page templates

| Feature | Handling | Jadu docs |
| --- | --- | --- |
| Pages and page order | **Converted** — each page becomes a form stage and section; order follows `pages.json` and the Start branch. | [Forms](https://docs.jadu.net/central/form-management/forms/), [Flow and structure](https://docs.jadu.net/central/form-management/forms/templates/structure) |
| Page title and instructions | **Converted** — page title and instructions (HTML) become section title/description. | [Page instructions](https://docs.jadu.net/central/form-management/forms/templates/instructions) |
| Page template vs form-specific template (`isFormSpecific`) | **Converted** implicitly by resolving `templateID`; value preserved. | [Visibility of a page](https://docs.jadu.net/central/form-management/forms/templates/shared-specific) |
| Nested sections (`structure` nodes of type `section`) | **Converted** — nested sections become `group`/`repeater` fields in display order, with structure order honoured; `questions` may be an array or an object. | [Sections](https://docs.jadu.net/central/form-management/forms/templates/elements/sections) |
| Conditional sections (question trigger: `hideInitially`, `triggerQuestionName`, `triggerQuestionSection`, `triggerOperator`, `triggerAnswerValue`) | **Converted and runs** for question triggers (`equal`, `not equal`, `contains`, `selection contains`, `was answered`, comparisons, etc.) as `visibleWhen` on the group/repeater; `hideInitially: false` negates the condition. | [Sections](https://docs.jadu.net/central/form-management/forms/templates/elements/sections) |
| Conditional sections using a clause (`clauseType`/`data`, e.g. channel `front-end`/`internal`) | **Preserved only** — runtime concepts such as submission channel are not available; warning emitted. | [Sections](https://docs.jadu.net/central/form-management/forms/templates/elements/sections) |
| Repeatable sections (`isRepeatableQuestion`, `repeatableQuestionSettings`: `required-count`, `max-answer-count`, `button_label`) | **Converted and runs** — repeaters with minimum/maximum counts and add label. | [Repeatable questions](https://docs.jadu.net/central/form-management/forms/templates/elements/repeatable) |
| Page versioning, approval workflow for shared templates | **Not represented** in exports / out of scope. | [Page versioning](https://docs.jadu.net/central/form-management/forms/templates/versioning) |

### Question components

Question type is read from `guid` or `componentGUID`, which may be a 40-character
SHA-1 hash of the class name, a full class path, or a legacy hash. Known hashes
and class names are mapped below; unrecognised components become `unknown`
fields with all settings preserved and a conversion warning.

| Component | What it is | Handling |
| --- | --- | --- |
| `TextFieldComponent` | Single-line text | **Converted and runs** → `text`. Validation/length/placeholder/hint mapped. |
| `TextAreaComponent` | Multi-line text | **Converted and runs** → `textarea`; rows/cols preserved in layout. |
| `TextBlockComponent` | Static HTML content (not an answer) | **Converted and runs** → `html` with `value` content. |
| `RadioButtonsComponent` | Single choice | **Converted and runs** → `radio` with `answers` choices and placeholder. |
| `CheckboxesComponent` | Multiple choice | **Converted and runs** → `checkboxes`. |
| `DropdownComponent` | Select list | **Converted and runs** → `select`; `empty_option` becomes placeholder; `default` mapped. |
| `DateComponent` | Date picker | **Converted and runs** → `date`; range/past-date settings mapped where possible. |
| `FileUploadComponent` | File upload | **Converted** → `file`; `restrict-number-count` and `restrict-types` map to file validation; server storage/scanning out of scope. |
| `HiddenFieldComponent` | Hidden/value field | **Converted and runs** → `hidden` with `value` as default. |
| `LocationComponent` | Map pin | **Converted** → `map` with provider hints preserved; GDS renderer uses coordinate inputs. |
| `EventBookingComponent` | Office 365 calendar slot picker | **Preserved only** → `unknown` field with booking settings (`calendar`, `configuration`, `concurrency_weighting`). |
| `IntegratedComponent` (address lookup, LLPG, Bartec, Blue Badge, PayBridge check digit, OnBase, etc.) | External data-backed compound answer, provider identified by the `type` setting | **Preserved only** → `unknown` field with settings; `type` kept in metadata. Lookup behaviour is not executed. |
| Matrix, Datasets Autocomplete, Flexible Event Booking, Flexible Existing Bookings, Pricing Summary | Documented components with no public export examples found in Jadu Library | **Not mapped** (would become `unknown` preserving settings if encountered). |
| Legacy table, password and PHP calculation components | Retired in Jadu Central 3 | **Out of scope**. |

### Question settings and validation

| Setting / capability | Handling |
| --- | --- |
| `required`, `help`, `placeholder`, `rows`, `cols`, `default`, `answers`, `empty_option`, `value` | **Converted and runs**. |
| `validation` = `4` (email) and `7` (phone) | **Converted and runs** as validation patterns with `validation_message` or default message. |
| Other numeric validation codes (`1`, `2`, `3`, `6`, `16`, `17`, …) | **Preserved with warning** — the numeric code is not publicly enumerated; no pattern is invented. |
| `validation_message`, `answer_length` | **Converted** to pattern/max-length messages. |
| `value` / static HTML on TextBlock and `internal_only`, `public_only`, `input_purpose` | Content converted; internal/public flags and input purpose preserved in metadata. |
| `details-column-title`, `type` (integrated provider), `mapType`, `accept_only_past_dates*`, `accept_only_dates_in_range*`, `default_to_specific_date*`, `calendar`, `configuration`, `concurrency_weighting`, `restrict-number-count`, `restrict-types` | Mapped where a common field exists (file limits, date range/default, past-date marker); otherwise preserved in metadata. |
| Documented settings with unconfirmed serialized names (textarea word count, checkbox min/max checked, matrix settings, dataset selector ID, repeatable prefill tags, flexible booking pricing, hidden/text-block visibility flags) | **Not specifically mapped**; unknown settings remain in the preserved Jadu metadata for unknown components. |

### Branching

Jadu branching is stored as rows in `structure/branching.json` and evaluated in
rule order; a rule with matching condition(s) sends the user to its target page.
Unconditional rows form the default next page. Multiple condition rows with the
same source page, rule number and target are treated as alternatives (OR).

| Branching type / operator | Serialized form | Handling |
| --- | --- | --- |
| Unconditional `Start` → first page | `pageID: "Start"`, `conditionOperator: null` | **Converted** → flow start stage. |
| Unconditional page → next page / `Confirmation` | `conditionOperator: null`, no question/logic/clause | **Converted** → default `next`; `Confirmation` targets the confirmation stage. |
| Question `equal`, `not equal`, `selection contains`, `contains`, `greater equal` | `questionName`, `sectionName`, `questionPageID`/`conditionNumber`, `conditionLiteralValue` | **Converted and runs** as Crown Expression route conditions (typed comparison for text, numeric comparison for ordering). |
| Question `greater than`, `less than`, `less or equal` and `was answered` / `was not answered` | Same row shape | **Converted and runs**. |
| Logic value branching | `logicID` + operator/literal | **Converted** when the logic field has a translated formula; operators compare the calculated hidden field. |
| Legacy/preserved clause field (`clause`) | Builder/generated fixture uses plain expression text | **Converted and runs** via the simple condition translator. |
| Clause-based question branching (`clauseType` + `data` JSON) | Question clause payload `{question, action, answer}` | **Converted and runs** for question clauses. |
| Page-visited clause | `PageClauseType` / legacy hash `fb0627…`, `{page, action}` | **Preserved only** — no page-visit state in the common runtime; disabled route with warning. |
| Submission-channel clause | `ChannelClauseType` / legacy hash `66d319…`, `{channel}` | **Preserved only** — disabled route with warning. |
| Date, day-of-week and time clauses (`clauseType` + `data`) | Date/day/time clause payloads | **Converted and runs** where they compare a question/today: date comparisons wrap `formatDate(..., 'yyyy-MM-dd')`, day clauses use `lower(dayName(...))` (full/short names, comma lists, numeric weekdays), time clauses use `formatDate(now(), 'HH:mm')`; section clauses reuse the same translator. |
| User type, signed-in/administrator/on-behalf conditions | Documented in branching UI | **Preserved only** if an export contains them (no standard neutral user-identity concept); disabled route/section with a warning. |
| Repeatable answers | Docs: only `IS ANSWERED` supported | **Converted** via `was answered`/`notEmpty` when present. |

### Logic

| Logic type (`type`) | Serialized shape | Handling |
| --- | --- | --- |
| `maths` | `formula` is a JSON-array string of tokens (`#0`, `+`, `-`, `*`, `/`, `%`, parentheses, numbers) referencing `inputs[]`; `decimalPlaces` | **Converted and runs** — becomes a hidden calculated field; answer inputs use `number(key)`, static numbers are literals, `round(..., places)` is applied when decimal places are set. |
| `literal` | `formula` JSON array of text tokens and `#n` inputs | **Converted and runs** via `concat(...)`; inputs become `text(key)` or quoted text. |
| `conditional` | `conditional.statements[]` with `conditions[]` (nested `conditions` for AND/OR), `clauseA`/`clauseB` (`questionresponseclause`, `logicclause`, `staticvalueclause`), `operator`, `return`, `else` | **Converted and runs** when all clauses are recognised — becomes a nested `if(test, return, else)` formula. |
| `predefined` | `formula` is a GUID of a built-in/custom calculation; `inputs` use named parameters | **Preserved only** — the calculation implementations are not public; hidden field has no formula and a warning is emitted. |
| Logic definitions (`misc/logic_definitions.json`: Constant, Specific Date, Date Calculation) | Empty array in every public sample | **Preserved only** — serialised shape is not publicly documented. |
| Logic operators: `is equal to`, `is not equal to`, `is greater than`, `is greater than or equal to`, `is less than`, `is less than or equal to`, `is empty`, `is not empty`, `contains`, `does not contain` | `conditional` clauses | **Converted and runs** in conditional logics. |
| Predefined logic catalogue (current date/time, compare, date add/minus, substring, Connect/OnBase/Esri/Bartec/Echo/Northgate/Whitespace calculations…) | Documented per integration | **Not evaluated** without a host adapter for predefined logic ids. |

### Prefills and variables

| Feature | Handling | Jadu docs |
| --- | --- | --- |
| Prefills (`misc/prefills.json`: source types `answer`, `logic`, `variable`; optional secondary field) | **Converted**: `answer`/`logic` prefills become a `formula` reference (and static source answers become `defaultValue`); `variable` prefills become a `token('...')` formula. Targets are resolved by `pageID`/`sectionName`/`questionName` to field keys; all raw records and `clearable`/page-load flags are preserved in field and form metadata. Conditional prefills, secondary-field targets/sources and unknown source types stay metadata-only; missing/unsupported targets emit a warning. | [Prefills](https://docs.jadu.net/central/form-management/forms/prefills/) |
| URL parameter injection, previous answer/repeatable/matrix prefills, Jadu Connect value prefills | **Preserved only** (their serialized `sourceType` values are not fully documented publicly). | [URL injection](https://docs.jadu.net/central/form-management/forms/prefills/url-prefill), [Repeatable prefills](https://docs.jadu.net/central/form-management/forms/prefills/prefill-repeatables) |
| Variables (answer/label, metadata, user, form, case/task, PayBridge, OnBase, etc.) | **Preserved in formulas/placeholders where present**; runtime metadata variables (`Form - Reference No`, `User - *`, etc.) are not populated automatically. | [Variables](https://docs.jadu.net/central/form-management/forms/variables/) |

### Rules, actions and action templates

| Action template / type | Handling |
| --- | --- |
| Show content on completion (`CompletePageActionType`; legacy hash `f7df023a…`) | **Converted and runs** — `content` becomes the submission message and a `message` flow action. Placeholders are preserved; the renderer interpolates `{{0}}` as the reference, `{{1}}` as the service title and `{{5}}` as the submission date. |
| Send an email (`EmailActionType`; legacy hash `be4e8e2d…`) | **Converted, host adapter** — `template-to`, `template-from`, `template-subject`, `content`, `format`, attachment mappings and placeholders become an `email` action; static addresses populate `submission.emailRecipients`/`replyTo`. No email is sent by the runtime. |
| Create case (`CXM\CreateCaseActionType`; likely legacy hash `1add4331…`) | **Converted, host adapter** → `integration` action with mappings; not executed. |
| Amend booking details (`EventBooking\AmendBookingDetailsActionType`; legacy hash `767441aa…`) | **Converted, host adapter** → `integration` action with mappings; not executed. |
| Other documented actions: PDF of submission, export as file, webhooks, directory entry, PayBridge card/direct-debit payments, move/delete booking, flexible booking actions, Jadu Connect edit/transition/attach/create-person actions, Hyland OnBase actions, AssureSign e-signature, Bartec service request, Perceptive Content, MyAccount registration, Echo/Northgate/Whitespace integrations | **Preserved as `custom`/`integration` actions with the original `actionType` and mappings** (not executed; their serialized export shapes are not publicly documented). |
| Action chaining and failure notifications | **Preserved only** — chain references/inputs and notification settings are kept in raw rule metadata; not executed. |
| Rule conditions (`clauseStructure` with question/page/channel clauses; outer blocks AND, clauses inside a block OR) | **Question clauses converted** into the action's `when` guard (for example `notEmpty(Email)`); untranslatable page/channel conditions are preserved and the action is left unguarded with a warning. |
| Rule runtimes: `on-submit`; pre-submission / review-time actions (payments, e-signature) | **Not distinguished at runtime** — all enabled rules become actions on the confirmation stage; host decides when/what to run. |
| Enabled flag | Disabled rules (`enabled: false`) are skipped. |

### Payments, CRM, data retention and platform features

| Feature | Handling | Jadu docs |
| --- | --- | --- |
| PayBridge card payments and direct debit actions | **Preserved only** (action templates are kept if exported); payment services are host concerns. | [Payments](https://docs.jadu.net/central/form-management/payments/) |
| Jadu Connect CRM/case management | Create-case actions are converted as host actions; other Connect actions preserved. Case records themselves are outside the form format. | [Create case](https://docs.jadu.net/central/form-management/forms/rules_and_actions/actions/integrations/connect/create-case) |
| Data retention policy (`misc/data-retention.json`) | **Preserved only** in metadata. | [Data retention](https://docs.jadu.net/central/form-management/data-retention) |
| Notifications / failure notifications | **Preserved only** in rule metadata. | [Failure notifications](https://docs.jadu.net/central/form-management/forms/rules_and_actions/actions/failure_notifications) |
| Publishing (live, visible, internal only, embeddable), URL parameters, resume-at-start, reCAPTCHA, progress bar | Flags preserved in `form.json` metadata; resume/reCAPTCHA/server settings are host concerns. | [Publishing](https://docs.jadu.net/central/form-management/forms/publish) |
| Shared page approval workflow, page versioning, datasets, data export, connectors | **Out of scope** — platform features not part of the converter's form model. | [Visibility of a page](https://docs.jadu.net/central/form-management/forms/templates/shared-specific) |
| Integrated components (address/LLPG lookups, Bartec, Blue Badge, OnBase, PayBridge check digit, etc.) | **Preserved only** in field metadata; lookup execution is not implemented. | [Integrated components](https://docs.jadu.net/central/form-management/forms/templates/elements/integrated-components/) |

### Scripting with the JavaScript API

Jadu exports describe questions, logics, branching, prefills and actions rather
than shipping executable client script. Hosts that need equivalent in-browser
behaviour can use [`NeutralFormApi`](form-format.md#javascript-api):

| Jadu capability | Common-format equivalent |
| --- | --- |
| Question and section visibility (`triggerQuestion*`, `hideInitially`, conditional sections, repeatable sections) | Declarative `visibleWhen` on groups/repeaters and flow routes; runtime overrides with `showField` / `hideField` / `showSection` / `hideSection`; state via `getFieldState` |
| Maths, literal, conditional and predefined logics | Maths/literal logics become calculated fields, conditional logics become `if(...)` formulas; read with `getFieldValue` / `getValues`, extend with `registerFunction` and `evaluateExpression`; predefined (GUID) logics remain metadata and can be supplied as host functions |
| Prefills (answer/logic/variable sources) | Static answer/logic prefills map to defaults/formulas (or preserved metadata where conditional); hosts can apply runtime prefills with `setFieldValue` / `setValues` and store settings with `getVariable` / `setVariable` |
| Branching rules and page routing | Flow stages/routes; navigate or inspect with `getFlowProgress`, `getStage`, `goToStage`, `next`, `previous`, `currentStageId`, `stageChange` |
| Rule conditions, action templates, notifications, payments and CRM integrations | Rule guards become action `when` expressions; actions are declarative `payload.actions` performed by the host via `onSubmit`; lifecycle via `submit` / `submitted` events and `getResult()`; payment/CRM/PDF integrations remain host adapters |
| Variables, placeholders and data retention | Placeholders resolve through values/formulas and `getVariables`; host variables via `setVariable` / `variable("name")`; retention policies remain metadata (host storage concern) |
| Page-visited, channel, user-type and date/time clauses | Field/date clauses translate to Crown Expression where supported; runtime-only clauses stay disabled/preserved metadata and can be enforced by host scripts using state/variables |

### Reverse export (common format → Jadu)

Not implemented. There is no public XFP schema or official writer to validate
against, and the two observed generations differ in structure.

`exportNeutralToJaduFiles(form, { shape?: "builder" })` returns `{ files, issues }`;
`exportNeutralToJaduZip(form, options)` returns ZIP bytes. The writer emits the
builder package layout accepted by `jaduFilesToNeutral`:

- `form.json` with title, form id and description;
- `structure/pages.json` and `page-templates/<id>-<slug>.json` with page
  sections/questions, nested sections for groups, repeatable sections for
  repeaters and section triggers for simple conditional visibility;
- `structure/branching.json` for page order, the start page and route
  conditions;
- `actions/rules/*.json` and `actions/templates/*.json` with inline
  `contentPlaceholders` for supported action mappings (completion message,
  email, create-case/integration and custom actions);
- `misc/logics/*.json` for calculated fields whose formulas fit the Jadu logic
  subset.

All template/rule/action/logic ids and component GUIDs are deterministic
functions of the form id and field/action keys. Unsupported features are
reported as conversion issues; the supported subset round-trips through
`jaduFilesToNeutral`. The legacy PHP `.tar` layout is not exported.
