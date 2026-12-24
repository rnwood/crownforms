## Service Designer (Granicus)

### Where the information comes from

Service Designer documentation is split between official Granicus training material
and support articles (most support articles are behind a customer login; links
below are the official pages), the shipped Service Designer client runtime, and real
published form definitions. No public JSON Schema exists for the definition
JSON.

| Source | What it covers | Link |
| --- | --- | --- |
| Granicus Service Request Management – UK training syllabus | Official overview: fields, subforms, display conditions, calculations, tokens, processes, integrations | [UK govService Training Syllabus (PDF)](https://granicus.uk/wp-content/uploads/application/pdf/UK-govService-Training-Syllabus.pdf) |
| Calculations and form functions | Official function, operator and keyword list, subform functions, regex notes | [support.granicus.com/s/article/calculations-form-functions](https://support.granicus.com/s/article/calculations-form-functions) |
| Validation | Mandatory/conditional mandatory, validation masks, validation conditions, section validation | [support.granicus.com/s/article/validation](https://support.granicus.com/s/article/validation) |
| Display conditions | Field/section/subform display conditions | [support.granicus.com/s/article/display-conditions](https://support.granicus.com/s/article/display-conditions) |
| Field help: basic settings, text, number, date/time, select, content, special fields, uploads, maps | Property lists for each field family | [basic settings](https://support.granicus.com/s/article/basic-field-settings), [text](https://support.granicus.com/s/article/text-fields), [number](https://support.granicus.com/s/article/number-fields), [date/time](https://support.granicus.com/s/article/date-time-fields), [select/radio/checkbox](https://support.granicus.com/s/article/select-fields), [content](https://support.granicus.com/s/article/content-fields), [special fields](https://support.granicus.com/s/article/special-fields), [uploads](https://support.granicus.com/s/article/uploads), [maps](https://support.granicus.com/s/article/using-maps-in-a-process) |
| Lookups and auto-lookups | Lookup sources, run conditions, subform lookups | [lookup-and-autolookup-forms](https://support.granicus.com/s/article/lookup-and-autolookup-forms) |
| Subforms and summary fields | Repeatable subforms, repeat limits, summary mode, table columns | [subforms](https://support.granicus.com/s/article/subforms), [summary fields](https://support.granicus.com/s/article/guide-using-summary-fields) |
| Field evaluation and tokens | Value precedence, defaults, query strings, reserved names | [field-evaluation](https://support.granicus.com/s/article/field-evaluation), [form/process/subform tokens](https://support.granicus.com/s/article/form-process-subform-tokens), [other tokens](https://support.granicus.com/s/article/other-tokens), [user tokens](https://support.granicus.com/s/article/user-information-tokens), [date/time tokens](https://support.granicus.com/s/article/date-time-escalation-tokens), [case/task tokens](https://support.granicus.com/s/article/case-task-tokens) |
| Form settings, export/import | Submission, save-and-return, export limits | [form-settings](https://support.granicus.com/s/article/form-settings), [exporting-importing-forms-processes](https://support.granicus.com/s/article/exporting-importing-forms-processes) |
| Integrations and processes | Email, printable/PDF, HTTP, database, file and payment integrations; route conditions; escalations | [integrations manager](https://support.granicus.com/s/article/integrations-manager), [adding an integration to a process](https://support.granicus.com/s/article/guide-adding-an-integration-to-a-process), [email](https://support.granicus.com/s/article/How-to-Create-an-Email-Integration), [printable](https://support.granicus.com/s/article/printable-integrations), [HTTP](https://support.granicus.com/s/article/http-integrations), [database](https://support.granicus.com/s/article/database-integrations), [file](https://support.granicus.com/s/article/file-integrations-uploads), [payments](https://support.granicus.com/s/article/payment-integrations-introduction), [process best practice](https://support.granicus.com/s/article/guide-building-a-process-best-practice), [timed conditions](https://support.granicus.com/s/article/timed-conditions-escalations) |
| Shipped client runtime | Actual field registry, parser, operator/function table, validation and submission behaviour | [legacy client runtime script](https://my.cheshirewestandchester.gov.uk/fillform/scripts/AchieveForms.min.js) |
| Real public definitions | 17 saved definitions used as the sample evidence | [`corpus/forms/`](../corpus/README.md) |

### Support model: Service Designer runtime vs published common format

Two runtimes consume Service Designer material, and support can differ between them:

- **Service Designer runtime support** — the raw definition tree is run directly by
  `AchieveFormEngine` / `evaluateExpression`. This keeps Service Designer semantics
  such as string-coercing equality, equal `and`/`or` precedence and conservative
  runtime-only helpers.
- **Published common-format support** — the definition is converted to the
  common CrownForms format and run by `FormEngine` / `FormRenderer` with Crown
  Expression. Converted formulas preserve Service Designer semantics through the
  translator, but runtime-only validation, visibility, geolocation and
  label/display lookups need host functions or resolvers (see the tables and
  boundaries below).

The support matrix in `docs/compatibility.md` / `.json` is generated from the
same model; run `pnpm matrix` after changing support data or this document.

### Field types

The shipped runtime registers 21 field types; `line` and `spacer` are two
additional layout types. (An older “Lesson 3” article describes a different
legacy field set such as payment fields, composite Full Name/Address fields and
page breaks; those are not in the Service Designer runtime registry and are not
converted.)

| Service Designer type | UI name | Handling in CrownForms |
| --- | --- | --- |
| `text` | Single Line Text | **Converted and runs** → `text`. Length, mask, validation condition, default and label position supported. |
| `textarea` | Paragraph Text | **Converted and runs** → `textarea`; rows/cols layout, length limits and character counting metadata. |
| `password` | Password | **Converted** → `text` with an Service Designer password marker; the standard renderer does not mask input. |
| `richText` | Rich Text | **Converted** → `richText` (renderer uses a plain text area; rich WYSIWYG toolbars are not reproduced). |
| `html` | HTML | **Converted and runs** → `html`; content is sanitised before rendering. |
| `staticText` | Static Text | **Converted and runs** → `static`. |
| `line` | Line | **Converted and runs** → `divider`. |
| `spacer` | Spacer | **Converted** → `divider`; original type and height are preserved. |
| `radio` | Radio Button List | **Converted and runs** → `radio` with choices, “Other”, conditions. |
| `checkbox` | Check Box List | **Converted and runs** → `checkboxes`; a single-option list becomes a single `checkbox` with the original ticked value preserved. |
| `select` | Select / Dropdown | **Converted and runs** → `select`; multi-select, placeholder (`selectLabel`), “Other” and choices. |
| `number` | Number | **Converted and runs** → `number`; bounds, decimal places metadata, prefixes preserved. |
| `range` | Range slider | **Converted** → `number` with min/max/step and range message; rendered as a number input. |
| `date` | Date | **Converted and runs** → `date`; bounds, default; format hints preserved. |
| `time` | Time | **Converted and runs** → `time`. |
| `datetime` | Date and Time | **Converted and runs** → `datetime`. |
| `upload` | Upload / Attachment | **Converted and runs** → `file` with maximum files, file size and accepted types. Antivirus scanning and server storage are host concerns. |
| `subform` | Subform | **Converted and runs** → `group` or `repeater`; nested subforms, repeat limits/messages and references resolved. Table/popup/summary presentation options are preserved or not carried (see below). |
| `autoLookup` | Auto Lookup | **Converted, host adapter** → `lookup`; the host supplies choices via a lookup adapter. Lookup run conditions are preserved. |
| `button` | Button | **Converted, not executed** → `button`; custom JavaScript `action` and lookup reference are preserved in metadata, never executed. |
| `mapSingle` / `mapMultiple` | Map Single / Map Multiple | **Converted** → `map` (multiple marker); map configuration is preserved. The GDS renderer provides latitude/longitude inputs, not an embedded map. |
| `hidden` | Hidden | **Converted and runs** → `hidden` (type or `hidden` property). |

### Field and section properties

| Property / capability | Handling | Notes |
| --- | --- | --- |
| `label`, `dataName`, `helpText`, `inputMaskPlaceholder` | **Converted and runs** | Label, key, hint and placeholder. `dataName` also drives expression tokens. |
| `displayCondition` (field, section, subform) | **Converted and runs** | Translated to Crown Expression `visibleWhen`, including cross-section/sibling references. |
| `mandatory`, `mandatoryMessage`, `mandatoryCondition` | **Converted and runs** | Required flag, message and conditional requirement. |
| `readOnly`, `readonlyCondition` | **Converted and runs** | Static and conditional read-only state. |
| `validationCondition`, `validationConditionMessage` | **Converted and runs** | Custom expression validation on the field. |
| Section `validation`, `validationMessage` | **Converted and runs** | Section-level validation. Lookup-backed section validation (`validationLookup`) is preserved only. |
| `hidden`, `summaryField`, `showInSummary` | **Converted and runs** | Hidden flag and summary/table column selection. |
| `labelPosition`, `width`, `displayStyle` | **Converted** | Layout hints mapped to the common layout model; compatibility mode honours them, GDS mode keeps GDS layout. |
| Label/input/outer CSS classes (`labelClass`, `inputClass`, `outerClass`) | **Not converted** | GDS styling takes precedence; not carried. |
| `displayName`, `tokenName`, `defaultType`, `disableInitialTokenPopulation`, `conditionInputs` | **Preserved only** | Authoring/runtime hints without a common-format equivalent. |

### Validation properties

| Service Designer property | Handling |
| --- | --- |
| `validationMask`, `_custom_regex_`, `validationMaskMessage` | **Converted and runs** — `/pattern/flags` or plain pattern becomes a validated regular expression. |
| `minimumLength`, `maximumLength`, `minimumLengthMessage`, `maximumLengthMessage` | **Converted and runs**. |
| `minimumValue`, `maximumValue`, `minimumValueMessage`, `maximumValueMessage` | **Converted and runs** for numeric and date fields. |
| `minimumChoices`, `maximumChoices`, `minimumChoicesMessage`, `maximumChoicesMessage` | **Converted and runs** for choice fields. |
| `maximumNumberOfFiles`, `maximumFileSize`, `maximumNumberOfFilesMessage`, `maximumFileSizeMessage`, `fileType`, `fileTypeMessage`, `otherExtensions` | **Converted and runs** for upload fields (size converted from KB to MB). |
| `minimumRepeats`, `maximumRepeats`, `minimumRepeatsMessage`, `maximumRepeatsMessage` | **Converted and runs** on repeatable subforms. |
| `minimum`, `maximum`, `stepValue`, `rangeMessage`, `decimalPlaces`, `decimalPlacesMessage` | **Partially converted** — range bounds/messages map to number validation; step and decimal places are preserved as metadata. |
| `dateFormat`, `timeFormat`, `showSeconds`, `dateFormatMessage`, `timeFormatMessage` | **Preserved only** — rendering uses GDS date/time inputs; format hints do not change input parsing. |
| `lengthCount`, `notANumberMessage`, `geolocation*` validation messages | **Not converted** — GDS error messages are used. |

### Choices, lookups and subforms

| Feature | Handling |
| --- | --- |
| `listOfValues`, `allowOther`, `allowMultiple`, `selectLabel` | **Converted and runs**. |
| `lookup`, `listSource`, form-level `submission.integrations` | Lookup-backed choice fields become lookup descriptors (**host adapter required**); static choices still render immediately. |
| Lookup run conditions (`lookupCondition`, `lookupButton`, `noResultsMessage`, `preventRunningOnInitialisation`, `noRetryOnIntegrationFailure`) | **Preserved only** — the host lookup adapter decides when and how to query. |
| `enableFilter`, `selectCondition`, `hideWhenBlank`, `styleAsButton`, `disableEmptyValue` | **Preserved only** or **not converted** — no direct common-format behaviour. |
| Subform `repeatable`, `minimumRepeats`, `maximumRepeats`, repeat messages | **Converted and runs**. |
| Nested subforms and subform tokens (`{subform/field}`, `{subform:field}`) | **Converted and runs** — nested models are expanded and token aliases resolved. |
| Subform table/popup/summary display, `tablePosition`, `totalColumn`, `disableAdd`, `disableEdit`, `disableDelete`, popup/modal titles, `repeat_against` | **Preserved or not carried** — the GDS renderer always uses GDS group/repeater presentation; integration repeat-against is outside the form runtime. |
| Button `action` JavaScript, lookups on buttons | **Preserved only** — never executed. |
| Map layers, points, popups, clustering (`mapSingle`/`mapMultiple` options) | **Preserved only** — no map widget is bundled; the GDS renderer edits coordinates as text. |

### Expression operators

| Service Designer syntax | Handling in Crown Expression |
| --- | --- |
| `and`, `&&`, `or`, `\|\|`, `!`, `not` | **Converted and runs** — Service Designer gives `and`/`or` equal precedence; translation adds explicit grouping so the meaning is preserved. |
| `is`, `is not`, `=`, `==`, `===`, `isnt`, `!=`, `!==`, `<>` | **Converted and runs** — translated to a typed comparison of both sides as text, matching Service Designer' string-coercing equality. `is not` is parsed as the two-word not-equal operator. |
| `>`, `>=`, `<`, `<=`, `gt`, `gte`, `lt`, `lte` | **Converted and runs**. |
| `+`, `-`, `*`, `/`, `%`, `mod`, unary `+`/`-` | **Converted and runs** — `+` becomes `add` (numeric add or text join); subtraction of two dates returns milliseconds; division/modulo by zero yield 0 as in Service Designer (including string field values of `"0"`). |
| `contains`, `notcontains`, `icontains`, `noticontains` | **Converted and runs** — case-sensitive/insensitive text containment and list membership. |
| `match`, `matches`, `notmatch`, `notmatches` | **Converted and runs** — null inputs evaluate false. |
| `in`, `notin`, `instring`, `inarray` | **Converted and runs**. |
| `hasvaluelist`, `hasnovaluelist` (postfix) | **Converted and runs** — `notEmpty(...)` / `empty(...)`. |
| Date-unit postfix expressions (`{date}+7 days`, `-3 workdays`, `+1 month`, `+2 years`, `hours`/`minutes`/`seconds`/`weeks` and abbreviations) | **Converted and runs** - translated to `addDays`, `addWeeks`, `addWorkdays`, `addWorkweeks`, `addMonths`, `addYears`, `addHours`, `addMinutes`, `addSeconds` or `addMilliseconds`; works in conditions and calculated formulas (including nested/parenthesised amounts). The Service Designer expression parser and designer accept the same syntax. |
| Ternary `a ? b : c` | **Not an Service Designer operator** — CrownForms-only syntax. The Service Designer parser rejects it; reverse export lowers Crown ternaries to nested `if(...)` calls. |

### Functions

“Converted and runs” means the function is translated to a Crown Expression
built-in with equivalent semantics. “Carried by name” means the call is
preserved in converted formulas, but the common runtime has no built-in
implementation: evaluating it requires a host function with that name
(`CrownFormulaContext.functions`), otherwise evaluation reports an unknown
function and the condition/validation fails.

| Service Designer function (official/runtime) | Handling |
| --- | --- |
| `if(condition, a, b)` | **Converted and runs** — lazy `if`. |
| `not(condition, falseValue, trueValue)` | **Converted and runs** — one argument negates; two or three arguments lazily return the false/true branch values. The Service Designer parser accepts both the unary keyword and the call form. |
| `valid()`, `invalid()`, `isValid(field)`, `isInvalid(field)` | **Converted and runs** in the Service Designer engine (host-token/derived-token lookup, neutral values when absent). In published common-format formulas all four are carried by name and require host functions because validation state is not part of expression scope. |
| `count(value)` | **Converted and runs**. |
| `length(value)` | **Converted and runs**. |
| `sum(...)`, `total(...)` | **Converted and runs** (arrays flattened). |
| `min(...)`, `max(...)`, `round(value, places)`, `floor(...)`, `ceil(...)` | **Converted and runs**. |
| `number(value)` | **Converted and runs** (`number` cast). |
| `n(value)`, `decimal(value, places)`, `pad(string, count)`, `roundUsingExponent(value, places)` | **Converted and runs**. `pad` repeats the entire first string `count` times (`pad('ab', 3)` is `'ababab'`), using `*` for an empty string; it is not width padding. |
| `concat(a, b, …)`, `trim(text)`, `ucfirst(text)` | **Converted and runs**. |
| `lowerstr`, `upperstr` (and case aliases) | **Converted and runs**. |
| `toCamelCase`, `fromCamelCase`, `toUnderScore`, `fromUnderScore` | **Converted and runs**. |
| `startsWith`, `endsWith`, `replace`, `replaceAll`, `substr`, `substring` | **Converted and runs**. |
| `contains(array, text)` / `contains(text, part)` | **Converted and runs** via the `contains` built-in (array containment differences are listed below). |
| `instr`, `inString`, `inArray` | **Converted and runs** in both binary operator and function-call forms. |
| `entry(subformField, rowNumber)` | **Converted and runs** (1-based over flattened arguments). |
| `getDay`, `getWeek`, `getMonth`, `getYear`, `dayofweek`, `dayofyear`, `weekofyear`, `dow`, `monthName`, `isLeapYear`, `dayName` | **Converted and runs**. |
| `datediff(unit, from, to)` | **Converted and runs** - argument order rewritten to Crown `dateDiff(to, from, unit)`; supports day/week/hour/minute/second/millisecond, month, year, full-month (`fm`) and full-year (`fy`) units and abbreviations. Reverse export restores the unit-first order and canonical unit tokens. |
| `timediff(unit, from, to)` | **Converted and runs** - mapped to `dateDiff` for time units (`h`, `min`, `s`, `ms`, `fh`, `fm`, `fs`); reverse export restores `timediff`. |
| `dateFormat(date, format)` / `timeFormat(time, format)` | **Converted and runs** via `formatDate`; supports `yyyy`, `yy`, `MMMM`, `MMM`, `MM`, `M`, `dddd`, `ddd`, `dd`, `d`, `HH`, `H`, `hh`, `h`, `mm`, `m`, `ss`, `s`, `SSS`, `tt`, `t`. |
| `format(value, format, type)`, `split`, `array` | **Converted and runs** (`format` handles `{0}` placeholders and date/time formats when the third argument is `date`/`time`/`datetime`). |
| `coords`, `hidden` | **Converted and runs** conservatively in the Service Designer engine (reads derived `<field>:coords`/`:hidden` tokens or host values and returns a neutral value when absent); hosts can supply the values through tokens. In published common-format formulas they are carried by name and require host functions. |
| `abs(value)` | **Converted and runs** (also a Crown Forms built-in). |
| `and(...)`, `or(...)`, `any(...)` | **Converted and runs** as logical AND/OR. |
| `add(a, b)` | **Converted and runs**. |

### CrownForms list extensions (both dialects)

CrownForms adds first-class list helpers to both expression evaluators: raw
Service Designer trees (`AchieveFormEngine`/`evaluateExpression`) and converted
Crown Expression formulas. These are **CrownForms extensions** and are not part of the 67 documented Service Designer functions, nor shown in the Service Designer
67-function completion inventory.

| Function | Semantics |
| --- | --- |
| `filterBy(items, field, opOrValue, value?)`, `where(...)` | Returns items whose field (dot paths supported) or scalar value matches a predicate (`==`, `!=`, `>`, `>=`, `<`, `<=`, `contains`, `icontains`, `matches`, `in`, `notin`, `empty`, `notEmpty`) or equality value. |
| `mapBy(items, field)`, `pluck(items, field)` | Projects a field value across rows. |
| `sumWhere`, `countWhere`, `avgWhere`, `minWhere`, `maxWhere` | Aggregates matching rows/scalars; numeric aggregates return `0` when nothing matches. |
| `sortBy(items, field?, direction?)`, `sort(...)` | Stable sorted copy (numeric, date then case-insensitive text); direction `asc`/`ascending`/`desc`/`descending`. |
| `distinctBy(items, field)`, `unique(list)`, `distinct(list)` | Keeps first occurrence using text keys (`1` and `'1'` deduplicate together). |
| `firstWhere`, `someBy`, `everyBy`, `noneBy` | First match (or `null`) and quantifiers (`some` false, `every`/`none` true for an empty list). |
| `groupBy(items, field)` | Groups items into arrays keyed by the field's text value. |
| `slice(list, start, length?)`, `first(list)`, `last(list)`, `reverse(list)`, `flatten(list)`, `compact(list)`, `removeEmpty(list)` | List utilities; `compact`/`removeEmpty` drop only `null`, `undefined` and `""` (keeping `0` and `false`). |
| `join(list, separator?, dropBlanks?)` | Joins as text (default separator `", "`); the optional third argument omits blank items. |
| `append(list, ...items)`, `prepend(list, ...items)`, `merge(list1, list2, ...)` | Return new lists without mutating inputs. |
| `range(start, end?, step?)` | Builds numeric ranges, guarded for zero steps and capped at 10,000 items. |
| `indexOfValue(list, value)`, `lastIndexOfValue(list, value)` | 0-based first/last index using typed equality, or `-1`. |

Lambda/arrow syntax and `reduce` are not part of this extension.

### Tokens

| Token family | Handling |
| --- | --- |
| `{field}`, `{subform/field}`, `{subform:field}` | **Converted and runs** — field references with subform aliases resolved per subform instance (duplicate instances no longer share the first instance's fields). Comparing a subform container with empty (`{Subform} isnt ''`) becomes `notEmpty(Subform)` / `empty(Subform)` and tests whether any child is populated. |
| `{field:display}`, `{field:label}` | **Converted and runs** - translated to `display(field)` / `label(field)` and restored on reverse export. In the raw Service Designer engine the host resolves derived `field:display` / `field:label` tokens. In converted common-format formulas `display(field)`/`label(field)` pass the field path (identifier or string) to the context's display/label resolver; the common `FormEngine` resolves the chosen option label and field label respectively. Hosts that supply custom resolvers receive the path. |
| `{field:value}`, `{field:select}`, `{field:text}` | **Converted and runs** — treated as the base field value. Other unknown colon modifiers (for example `{photo:value_label}`) are preserved as host tokens `token('field:modifier')` instead of fabricating a field identifier. |
| `{querystring:name}` | **Converted to** `token('name')` in both conditions and default expressions; the host supplies token values. |
| `{today}`, `{now}`, `{current_date}`, `{current_time}`, `{current_datetime}`, `{current_day}` | **Converted and runs** — mapped to `today()`, `now()`, `timeFormat(now(), 'HH:mm:ss')` and `dayName(today())`, with a same-named form field taking precedence. Reverse export restores the date tokens. |
| `{#name}` section/formatting tokens | **Preserved as** `token('#name')`; hosts supply the values, and reverse export restores the original token text. |
| Date/time, escalation, form/process, case/task, user/profile and other tokens (hundreds of names) | **Not automatically populated** — provide them through the evaluation context's tokens/functions; token names are otherwise carried as identifiers. Derived colon lookup tokens (for example `{photo:value_label}`) also need host/adapter values. |
| `AF-Lang-*` translations, `props.languages` | **Preserved only** — no built-in localisation runtime. |

### Cross-dialect semantic differences and boundaries

The conformance tests in `packages/core/test/interop-conformance.test.ts`
evaluate the same source in the raw Service Designer evaluator and in the
translated Crown Expression formula. The remaining differences are intentional
or bounded:

- **Date/time handling is UTC-only.** ISO dates/datetimes and UK `dd/mm/yyyy`
  date-only input are parsed as UTC; date tokens (`{today}`, `{now}`, etc.) use
  the host clock in UTC and there is no IANA timezone conversion. Crown also
  accepts broader `Date.parse` fallback strings for comparison/subtraction,
  whereas the Service Designer relational timestamp helper accepts ISO/UK forms
  only.
- **Number parsing breadth.** Crown uses `Number()`, so strings like `0x10`
  parse as `16`; the Service Designer numeric helper rejects them (`number('0x10')`
  is `0`). This affects arithmetic and relational comparison of such strings.
- **Array containment coercion.** Service Designer `contains`/`icontains` on lists
  stringifies items and substring-matches (with `icontains` lower-casing);
  Crown `contains` on lists uses exact typed membership (`icontains` exact
  case-insensitive equality). Equality, `in`/`notin`/`inarray` translation
  applies text coercion to preserve Service Designer semantics for normal values.
- **`pad` repeats text.** `pad(text, count)` repeats the whole string `count`
  times and uses `*` when `text` is empty; it does not pad to a width.
- **Unary `not` precedence.** Service Designer binds unary `not` tighter than
  comparisons (`not {a} is 'false'` is `(not {a}) is 'false'`), and the parser
  retains that tree; translation preserves its meaning. Crown's own grammar
  binds `not` more loosely than comparisons, so use `not(...)` or parentheses
  when writing Crown Expression directly.
- **Runtime-only helpers need hosts in common format.** `valid`, `invalid`,
  `isValid`, `isInvalid`, `coords` and `hidden` have conservative built-ins in
  the Service Designer engine; converted formulas carry them by name and require
  host functions. Derived colon tokens (for example `{photo:value_label}`) and
  display/label lookups for host-derived values are likewise host/adapter
  responsibilities; `{field:display}`/`{field:label}` resolve through the
  formula context's display/label resolvers.
- **Custom flow publishing.** Preserving custom flow stages when a designer
  user changes a section count is handled by the host publish path, not by the
  expression runtime or standalone converter.
- **List helpers.** The CrownForms list extensions above are available to both
  engines with aligned semantics, but are not Service Designer official functions
  and are not in the 67-function Service Designer inventory.

### Form, submission, save and integrations

| Feature | Handling |
| --- | --- |
| Form `formName`, `formDescription`, `props.id`, `category`, `tags` | **Converted** to name/title/description/source id and metadata. Raw root props are preserved for reverse export. |
| Field `defaultValue`, `defaultValueText`, `defaultType`, read-only/calculated formulas | **Converted and runs** — expression defaults and calculations are translated to Crown Expression, evaluated and recomputed when dependencies change (defaults from `today()`, query-string and host tokens included); reverse export writes them back as `defaultValue` expressions. |
| Single checkbox ticked values, `allowOther`, disabled choices, lookups and `selectCondition` | **Converted** — ticked value and original choice label preserved; lookup descriptors and run hints retained; `selectCondition` mappings become target field visibility conditions. |
| `props.submission`: `message`, `continue`, `redirect`, `api` | **Converted** to submission settings and flow actions (`message`, `redirect`, `integration` with API endpoint). |
| `submission.showMessage`, `showDownload`, `download`, `cancel_redirect`, `serverSubmit`, `condition`, `conditionInputs`, `printableIntegrationId`, `newPaymentMethod`, `prefix`, `alert_message` | **Preserved only** — visible text policies and printable/payment/server submission are host or process concerns. |
| `props.save` (save-and-return: `allow`, `mail`, `from`, `subject`, `redirect`, `displayCondition`, `lim`, messages) | **Preserved as a `save` flow action** and in submission metadata; save-and-return is not executed by the common runtime. |
| `props.integrations[]` (id, condition, repeat_against, type_condition, timed_condition) | **Preserved as flow actions/metadata**; integrations themselves are performed by the host, not the standalone runtime. |
| Email/printable/HTTP/database/file integrations, PDFs, payment gateways (PayBridge-style) | **Host adapters / out of scope** — never called by the runtime. |
| Custom JavaScript (`entityFormClientValidate`, field `action`, form init scripts, custom HTML scripts) | **Never executed**. HTML content is sanitised before display. |
| reCAPTCHA (`requireRecaptcha`, messages), geolocation, ClamAV upload scanning, server-side lookup validation | **Preserved or out of scope** — host/platform concerns. |
| Process/stage routing (`AF-Process-…`, `AF-Stage-…`), route conditions, escalations/timers, parallel routing, case/task statuses, Task API/FillTask API | **Converted** for process/case exports by `convertAchieveProcess` (also detected by `convertToForm`): stages map to common flow stages (`form`/`condition`/`parallel`/`action`/`redirect`/`confirmation`), routes and conditions are translated to Crown Expression, and case settings, task definitions, timer/escalation steps and source status mappings are written to `metadata.extensions.caseAutomation` for the host case/task store. Parallel branches, nested/missing targets and untranslatable conditions are preserved with deterministic warnings; scripts, integrations, permissions, Task/FillTask API settings, data sources and the raw process are preserved under `metadata.extensions.achieveProcess` and never executed. The standalone runtime does not call Service Designer Task/FillTask APIs; the default host applies case/task automation and SLA escalation steps. |

### Scripting with the JavaScript API

Service Designer definitions carry declarative rules, lookups and custom script/permission
settings. The common runtime exposes the equivalent of its client-side scripting
surface through [`FormApi`](form-format.md#javascript-api), bound to
`FormRenderer` (`onReady`, `apiRef`, DOM `formApi` /
`getFormApi()`):

| Service Designer capability | Common-format equivalent |
| --- | --- |
| Show/hide, required and read-only rules from field/section definitions | Evaluated declaratively by `FormEngine`; scripts can read `isFieldVisible` / `isFieldRequired` / `isFieldReadOnly` / `getFieldState` or override with `showField`, `hideField`, `setFieldRequired`, `disableField`, `enableField`, `setFieldVisible`, `setFieldState` |
| Calculated fields and expression logic | `getFieldValue` resolves formulas automatically; `evaluateExpression` / `evaluateCondition` evaluate ad-hoc Crown Expression with current values |
| Lookup choice loading and filtering (`enableFilter`, lookup conditions, `autoLookup`) | Host `lookupAdapter` (engine option) / `engine.loadFieldLookup` supplies choices for lookup descriptors; values are read with `getFieldValue`, validation messages with `setError` |
| Custom button `action` JavaScript and custom HTML scripts | Button `action` scripts are **parsed with Acorn and mapped** to `FormApi` plans (DOM `getElementById`/`querySelector` reads/writes and jQuery `.val()`/`.trigger()` become `getFieldValue`/`setFieldValue`, functions are mapped, `.trim()`/safe value methods are evaluated); mapped plans run automatically on click after resolving raw names to field keys. Unmapped statements are reported with `achieve-action-script-unmapped` warnings and shown in the designer. No raw vendor JavaScript is executed; HTML content is sanitised |
| Custom validation messages and client validation hooks | `addValidator(fieldKey, id, validator, message?)`, `setError` / `clearError`, `validateField` / `validateSection` / `validate`, and the `validation` event |
| URL/query-string tokens, form tokens and host values | `getVariable` / `setVariable` / `setVariables` and `variable("name")` in Crown Expression; `token("NAME")` resolves tokens supplied through `engineOptions.tokens` |
| Submission, messages, redirects and integration hooks | `onSubmit` receives the typed payload (including flow `actions`); `submit` / `submitted` events and `getResult()` expose lifecycle state; integrations, email, PDFs, payments and reCAPTCHA remain host responsibilities |
| Save/resume/session and process/task APIs | Out of scope in the standalone runtime; hosts persist `getValues()` and restore via `engineOptions.initialValues` / `setValues`. Converted process exports instead carry `metadata.extensions.caseAutomation`, which the default host applies to its case/task store and per-form SLA escalation policy |

### Reverse export (common format → Service Designer)

| Supported | Notes / limits |
| --- | --- |
| Form title/description, sections, fields, choices, required/read-only/display conditions, validation (regex masks, lengths, bounds, choice counts, file limits), layout hints, groups/repeaters as generated subforms, lookup descriptors, submission message/continue/redirect/API | Exported tree is accepted by the Service Designer `AchieveFormEngine`. |
| Crown Expression → Service Designer syntax | Common comparisons/booleans/strings/lists/functions are printed in Service Designer syntax; Crown-only features (for example `sumBy` aggregates, conditionals on exported routes) have no native Service Designer equivalent. |
| Flow stages and actions | A single Service Designer form definition has no native multi-stage workflow; reverse export produces the form definition and submission settings only. |
| Process/case conversion | Process exports are converted on import to sections, flow stages and `metadata.extensions.caseAutomation`; the AchieveForms tree export contains sections/fields plus `crownFormsCaseAutomation` root props and emits `achieve-export-process-preserved` (the full flow stays in CrownForms/designer). Source-specific process stages, lookup/data adapters, custom JavaScript, printable/payment integrations, table/popup subform presentation and localisation resources are not round-trippable. |
