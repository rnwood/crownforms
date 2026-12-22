# The CrownForms format, flows and platform adapters

CrownForms runs on one **common form format**, one **expression language** (Crown
Expression) and one **multi-stage flow model**. Definitions from other platforms
are converted into that format when they are loaded or imported; the original
definition is never modified.

The full, linked feature-by-feature comparison against each platform's own
documentation is in [compatibility.md](compatibility.md).

## Quick glossary

| Plain term | What it means in this repository |
| --- | --- |
| Common format / CrownForms format | The canonical JSON shape for forms and flows. Its format id is `crownforms/neutral` (version `1.0`); the id is only a technical string. |
| Converted form | A form that was read from a source definition (AchieveForms, GOSS, Jadu or Power Pages) and turned into the common format. |
| Source definition | The file(s) exported by the original platform. |
| Sample library | The checked-in public definitions, converted examples and manifest under `corpus/`. |
| Flow | A general multi-stage service: form steps, conditions, redirects, actions and confirmation. |

The implementation is in [`packages/core/src/neutral/`](../packages/core/src/neutral):

| File | Purpose |
| --- | --- |
| `types.ts` | Form, sections, fields, choices, validation, lookup descriptors, stages, routes, actions, flows and identifiers |
| `formula.ts` | Crown Expression lexer, parser, formatter, evaluator and built-ins |
| `engine.ts` | Framework-neutral `NeutralFormEngine`: validation, visibility, calculations, repeaters, lookup loading, flow traversal, summaries and submission payloads |
| `achieve.ts`, `achieve-expression.ts` | AchieveForms definitions and formulas → common format |
| `goss.ts`, `goss-handler.ts` | GOSS iCM XML → common format; symbolic translation of JavaScript handlers |
| `jadu.ts` | Jadu XFP packages (builder shape and real Jadu Library exports) → common format |
| `powerpages.ts`, `powerpages-condition.ts` | Power Pages ALM YAML (classic and enhanced layouts) → common format; condition translator |
| `export.ts` | Common format → AchieveForms trees and Power Pages packages (classic or modern) |
| `index.ts` | `convertToNeutral`, `convertAllToNeutral`, `detectFormFormat`, ZIP handling and re-exports |

The renderer adds `NeutralFormRenderer` (GOV.UK Design System, flow-aware and
lookup-aware), and the playground adds converted previews plus the React Flow
flow designer.

## The common form format

A converted form is a JSON document with:

- `format: "crownforms/neutral"`, `version: "1.0"`, `id` and `name`, optional
  `title` and `description`;
- `sections[]`: each with `id`, `title`, optional `description`, `visibleWhen`,
  `validation` / `validationMessage` and `fields[]`;
- optional `submission`: `message`, `continueLabel`, `redirectUrl`, `api`,
  `emailRecipients`, `replyTo`;
- optional `flow`: a general multi-stage flow (see below);
- `metadata`: source platform, source id/name, version, retrieval date and URL,
  tags, conversion warnings and source-platform extras (`extensions`).

Field keys are stable identifiers and may be used directly in expressions. A
field has `key`, `type`, `label`, and any of `hint`, `placeholder`,
`defaultValue`, `required`, `requiredWhen`, `requiredMessage`, `readOnly`,
`readOnlyWhen`, `visibleWhen`, `formula`, `summary`, `options`, `multiple`,
`selectLabel`, `content`, `allowOther`, `minItems`/`maxItems`,
`minItemsMessage`/`maxItemsMessage`, `addLabel`/`removeLabel`, `layout`,
`lookup` and source extras.

Field types:

```text
text, textarea, number, date, datetime, time, richText,
radio, checkboxes, checkbox, select, file, hidden,
html, static, heading, divider, calculated,
group, repeater, map, button, lookup, unknown
```

`group` and `repeater` fields contain nested `children`. A `lookup` descriptor is
`{ source, displayField?, valueField?, parameters? }`; the host supplies a
`NeutralLookupAdapter` that returns choices for it. Validation covers required
fields, patterns and flags (including regular-expression flags), length, numeric
and date bounds, selected-choice counts, custom expressions and file
count/size/type limits.

### Engine capabilities

`NeutralFormEngine` is the framework-neutral runtime:

- reactive `visibleWhen`, `requiredWhen` and `readOnlyWhen` (including inside
  repeater instances);
- validation, calculated/read-only/hidden formula fields, and formula fields
  inside repeaters;
- repeaters with add/remove, minimum/maximum counts, and cross-instance
  aggregates: `sumBy(items, 'field')`, `avgBy`, `minBy`, `maxBy`, `countBy`,
  `joinBy`, `valuesBy`;
- dynamic choices loaded through a lookup adapter with loading/loaded/error
  status;
- flow traversal: `getInitialFormStageId`, `getNextFormStageId`,
  `getPreviousFormStageId`, `getNextStageId`, `resolveFlowPath`,
  `getFlowProgress`, `getActiveFlowActions`;
- flow-aware `validate()`, `getSummary()` and `buildPayload()`. The payload
  includes the active `flow.path` and the active `actions`.

### JavaScript API

`NeutralFormApi` in `@crownforms/core` is the documented JavaScript API for
forms. It wraps a `NeutralFormEngine` (and, when rendered, a host bridge for
navigation and submission) so plain browser scripts or host integrations can
read and drive a form without touching React internals or vendor APIs.

```ts
import { NeutralFormRenderer, getNeutralFormApi } from "@crownforms/renderer";
import type { NeutralFormApi } from "@crownforms/core";

<NeutralFormRenderer
  form={form}
  onReady={(api) => {
    api.on("change", ({ changed, values }) => console.log(changed, values));
    api.setVariable("caseType", "housing");
    api.setFieldVisible("otherDetails", api.getFieldValue("topic") === "other");
  }}
  onSubmit={handleSubmit}
/>;

// From non-React code once the form is mounted:
const api = getNeutralFormApi(); // or document.querySelector("[data-neutral-form-id]") as NeutralFormElement
api?.setFieldValue("fullName", "Ada Lovelace");
```

The renderer creates the API per engine and exposes it in three ways:

- the `onReady(api)` callback (called once when the API is bound);
- an `apiRef` holding the current `NeutralFormApi` (cleared on unmount);
- a `neutralFormApi` property on the DOM root
  (`[data-neutral-form-id="<form id>"]`), retrieved with
  `getNeutralFormApi(elementOrSelector?)`. In the playground preview the bound
  API is also available as `window.crownForms` for console experiments.

Headless use (`new NeutralFormApi(engine)` or
`createNeutralFormApi(engine, host?)`) provides everything except flow
navigation/submission, which needs the renderer host. A bound renderer also
accepts `engineOptions.functions` for custom Crown Expression functions.

| Area | Members |
| --- | --- |
| Form and runtime | `form`, `engine`, `version`, `phase`, `currentStageId`, `getField`, `getSection`, `getSections`, `getStage`, `getFlowProgress`, `getResult` |
| Values | `getFieldValue` / `getValue` (optional repeater instance index), `getFieldValues`, `setFieldValue` / `setValue`, `clearFieldValue`, `getValues` / `getPageValues` (calculated fields resolved), `getRawValues`, `getSectionValues`, `setValues` / `setPageValues`, `resetValues` |
| Field state | `getFieldState`, `isFieldVisible`, `isFieldRequired`, `isFieldReadOnly`, `getFieldOverrides`, `setFieldState`, `setFieldVisible`, `showField`, `hideField`, `setFieldRequired`, `showFieldRequired`, `hideFieldRequired`, `setFieldReadOnly`, `disableField`, `enableField`, `setFieldHint`, `clearFieldState` |
| Sections | `getVisibleSections`, `isSectionVisible`, `setSectionVisible`, `showSection`, `hideSection`, `clearSectionState` |
| Repeaters | `getRepeaterCount`, `getRepeaterItems`, `getRepeaterItem`, `addRepeaterItem`, `removeRepeaterItem`, `setRepeaterItems`, `clearRepeater` |
| Validation | `validate`, `getErrors` (alias), `validateField`, `validateSection`, `setError`, `clearError`, `clearErrors`, `getFieldErrors`, `addValidator`, `removeValidator`, `clearValidators`, `getValidatorIds` |
| Expressions and state | `evaluateExpression`, `evaluateCondition`, `getVariable`, `getVariables`, `setVariable`, `setVariables`, `deleteVariable`, `clearVariables`, `registerFunction`, `unregisterFunction`, `getFunctionNames` |
| Navigation | `goToStage`, `next`, `previous`, `submit` (these return `false`/no-op without a bound renderer host) |
| Events | `on`, `once`, `off`, `notify`, `dispose` |

State overrides (`hideField`, `setFieldRequired`, `disableField`, `setFieldHint`,
section visibility and `setError`) take precedence over declarative rules until
cleared with `undefined`/`clearFieldState`/`clearSectionState`/`clearError`.
Setting a value clears stale renderer validation errors for the changed field;
script errors stay visible until cleared by the script. Custom validators return
`true`/`null`/`undefined` to pass, `false` (uses the registered message) or a
message string/array; thrown errors become validation messages. Script errors
are included in `validate()`, the error summary and field errors immediately.

Events and payloads (`api.on(event, listener)` returns an unsubscribe function):

| Event | Payload |
| --- | --- |
| `change` | `{ values, changed: string[] }` (`values` has calculated fields resolved) |
| `fieldChange` | `{ fieldKey, value, values }` per changed top-level field |
| `stateChange` | `{ version, values }` on every engine update (values, visibility, overrides, errors, variables) |
| `variableChange` | `{ name, value, variables }` |
| `stageChange` | `{ stageId, previousStageId, progress }` for flow stages |
| `phaseChange` | `{ phase, previousPhase }` |
| `validation` | `{ errors }` whenever displayed validation errors change |
| `submit` / `submitted` | `{ payload }` / `{ payload, result }` |
| `action` | `{ field, stageId }` when a neutral `button` field is activated |

Listeners are isolated (one throwing listener does not break the engine or
other listeners) and unknown event names may be used for host-defined events
via `notify(event, payload)`. The API never executes vendor JavaScript; it is
the scripting target that host adapters and translated vendor rules bind to.
The per-platform [compatibility notes](compatibility.md) map vendor helper and
client APIs onto these members.

## Flows: general multi-stage services

A flow is `{ id?, name?, start, stages[], metadata? }`. Each stage has:

- `id`, `title` and `type`: `form | condition | redirect | action | confirmation`;
- for form stages, `sectionId` referring to a section of the same form;
- optional `condition` and ordered `routes[]`. A route has `when` (Crown
  Expression; omitted means the fallback route), `next` (stage id), optional
  `label`;
- optional `next` (default next stage id; absent/null ends the flow);
- optional `actions[]`. An action has `type`, `title`, optional `when` and
  `config`. Action types include `message`, `redirect`, `email`, `webhook`,
  `database`, `save`, `integration`, `setValue` and `custom`;
- optional `config`, source extras and canvas `layout` (`{x, y}`).

How routes resolve: routes are checked in order and the first matching `when`
wins (a route without `when` always matches). If no route matches, the stage's
`next` is used. Condition stages are display-less: the runtime evaluates them
and moves on. Redirect stages and confirmation stages end the visible journey;
confirmation stage actions are included in the submission payload for the
active path.

Actions are declarative data. The standalone runtime does **not** send email,
call webhooks or write to databases itself; `onSubmit` receives the active
actions in `payload.actions` so the host application can perform them.

`NeutralFormRenderer` shows one visible form stage per page, keeps
check-your-answers and back navigation working across skipped condition/action
stages, shows flow progress from `getFlowProgress`, and reveals the confirmation
panel at the end.

## Crown Expression

Crown Expression is the expression language used by the common format. It is
typed, infix and conventional.

Precedence, low to high:

| Precedence | Construct |
| --- | --- |
| 5 | `a ? b : c` (conditional) |
| 10 | `or`, `||` |
| 20 | `and`, `&&` |
| 25 | `not`, `!` |
| 30 | `==`, `!=`, `<`, `<=`, `>`, `>=`, `in`, `not in`, `contains`, `matches` |
| 40 | `+`, `-` |
| 50 | `*`, `/`, `%` |
| 60 | unary `+`, `-` |
| 80 | function calls |
| 90 | literals, identifiers, lists, parentheses |

Syntax and semantics:

- Strings use single or double quotes with `\\`, `\'`, `\"`, `\n`, `\t`
  escapes. Numbers, `true`, `false`, `null` and lists (`[1, 2]`) are supported.
  Identifiers are case-sensitive dotted paths; keywords are case-insensitive.
- `==` and `!=` are typed: `1 == '1'` is false. `=` and `<>` are accepted
  spellings. Use `text()`, `number()` or `boolean()` for explicit casts.
- Relational comparisons compare numbers first, then dates, then text.
- `in` / `not in` accept a list or comma-separated text. `contains` is
  case-sensitive on text; `contains(text, part, true)` ignores case; on a list,
  `contains(list, value)` tests membership.
- `matches(text, pattern)` tests a regular expression. A `/pattern/flags`
  string is accepted as a regular-expression literal.
- Falsy values: `false`, `null`, `undefined`, `0`, `NaN`, whitespace-only text
  and empty lists.
- `if(condition, a, b)` is lazy: only the chosen branch is evaluated.

Built-in functions:

| Group | Functions |
| --- | --- |
| Condition / emptiness | `if`, `coalesce`, `empty`, `notEmpty` |
| Conversion | `text` / `string`, `number`, `boolean` |
| Text | `upper`, `lower`, `ucfirst`, `trim`, `substr`, `substring`, `replace`, `replaceAll`, `contains`, `startsWith`, `endsWith`, `matches`, `length`, `concat`, `join`, `pad`, `toCamelCase`, `fromCamelCase`, `toUnderScore`, `instr`, `inString`, `inArray`, `entry`, `split`, `array` |
| Numbers | `add`, `sum` / `total`, `avg`, `min`, `max`, `round`, `floor`, `ceil`, `abs`, `n`, `decimal`, `roundUsingExponent` |
| Dates and times | `today`, `now`, `formatDate` / `dateFormat`, `timeFormat`, `dateDiff`, `addDays`, `addWeeks`, `addWorkdays`, `addWorkweeks`, `addMonths`, `addYears`, `addHours`, `addMinutes`, `addSeconds`, `addMilliseconds`, `getDay`, `getWeek`, `getMonth`, `getYear`, `dayofweek`, `dayofyear`, `weekofyear`, `dow`, `dayName`, `monthName`, `isLeapYear` |
| Lists and repeaters | `count`, `sumBy`, `avgBy`, `minBy`, `maxBy`, `countBy`, `joinBy`, `valuesBy` |
| Host-aware | `token(name)`, `variable(name, fallback?)`, `display(field)`, `label(field)` |

Hosts can inject more functions and tokens through the evaluation context, as
well as display/label resolvers, variables through `NeutralFormApi` and lookup
adapters.
`compileCrownFormula(source)` returns `{ ast, identifiers, functions, error }`;
errors carry a position. `formatCrownFormulaSource` prints canonical source with
only the parentheses needed to preserve meaning.

### The expression editor

The playground's expression editor (`apps/playground/src/ExpressionEditor.tsx`)
supports two dialects:

- **AchieveForms** (used in the AchieveForms designer): `{field}` tokens,
  AchieveForms functions and operators, including its shared `and`/`or`
  precedence.
- **Crown Expression** (used in the flow designer): plain identifiers,
  `==`/`!=`, `and`/`or`/`not`, lists and the Crown functions above.

In both modes it provides syntax highlighting, autocomplete for fields,
functions and operators, live validation with an error message, a live "currently"
result when preview values exist, formula help tabs (fields, functions,
operators, examples) and a visual builder for comparisons, nested AND/OR/NOT
groups, calculations and function calls. The builder opens with the current
expression parsed; anything it cannot represent is flagged and left untouched
unless you apply the builder. In the flow designer it is wired to stage
conditions, route conditions, action guards, field visibility, required-when and
calculated-value expressions.

## Importing and conversion

All converters return `{ form, sourceFormat, issues }`. Power Pages packages can
contain several forms and use `convertAllToNeutral`. `detectFormFormat` detects
the input shape; ZIP archives are unpacked automatically when relevant.

### AchieveForms

`convertToNeutral(achieveTree)` expands referenced subforms into `group` and
`repeater` fields, mapping field types, choices, validation, layout hints and
conditional logic. Lookup-backed choices and `autoLookup` fields receive lookup
descriptors instead of being dropped. A linear flow is emitted (one form stage
per section plus a confirmation stage) with message, redirect and integration
actions derived from the submission settings. Subform token paths and
display/label/query-string tokens are mapped to Crown Expression.

AchieveForms expressions are translated semantically: shared `and`/`or`
precedence, string-coerced equality, `+` → `add`, case-sensitive and
case-insensitive `contains`, `matches`, division/modulo-by-zero handling,
membership, `hasvaluelist` and `{field:display}`/`{field:label}`/`{querystring:x}`.
The complete list of AchieveForms field types, operators, functions and
properties and how each is handled is in
[compatibility.md](compatibility.md#achieveforms).

`exportNeutralToAchieveTree(form)` converts a form back into an AchieveForms
`FormTree`, including fields, choices, conditions, validation (regex masks),
layout, groups/repeaters as generated subforms, subform lookup descriptors and
submission settings. The exported tree is accepted by the AchieveForms
`FormEngine`.

### GOSS iCM

`convertToNeutral(gossXml)` parses `<icm><form…><data><![CDATA[JSON]]>` and
converts pages, containers, guidance, fields, choices, validation and actions.
Each page becomes a form stage, followed by a confirmation stage carrying
message/email/database/custom actions.

GOSS JavaScript handlers are parsed by a subset parser and symbolically
executed. Supported statements include show/hide statements, nested
`if`/`else`/blocks, `helper.queryFieldValue(...)`, value comparisons, boolean
operators, ternaries, and `helper.updateFieldValue("FIELD", value)` /
`setFieldValue` assignments. Visibility and assignment rules become Crown
Expression conditions; computed assignments become read-only calculated fields
(including the `EMAILCCTO` rule in the sample exports). Arbitrary JavaScript
(script buttons, form-init scripts, validation scripts and unsupported
statements) is never executed and is preserved as inert metadata with warnings.
The full field/function inventory with GOSS documentation links is in
[compatibility.md](compatibility.md#goss-icm).

### Jadu XFP

`convertToNeutral(jaduFiles)` accepts an unpacked package; `convertToNeutral(zipBytes)` /
`jaduZipToNeutral(zipBytes)` unpacks a Jadu ZIP archive first. Two public export
generations are supported:

- **Real Jadu Library exports** (`version.sections`, hashed or class-name
  `guid`, `text` labels, flat `field`/`type`/`value` action mappings, external
  `misc/placeholders.json`), and
- **The JaduAutomatedFormBuilder shape** (`liveVersion.pageSections`,
  `componentGUID`, `title`, nested `source` mappings, inline placeholders).

Pages and page templates become form stages and sections. Nested sections in the
page structure are expanded, conditional sections become `visibleWhen` on their
group/repeater, and repeatable sections become repeaters with their repeat
limits. Questions become fields: `guid` hashes and class names for text,
textarea, text block, radio, checkbox, dropdown, date, file upload, hidden,
location, event booking and integrated components are mapped; unknown
components are preserved with their settings and a warning. Choice settings,
validation codes (email/phone translated; other codes preserved with warnings),
defaults, lengths and file restrictions are mapped.

Branching (`structure/branching.json`) is converted into flow routes:
unconditional rows supply the default next page, conditional rows are grouped by
rule and target (conditions in the same rule are alternatives), and questions,
logic values and the documented comparison operators are translated to Crown
Expression. An untranslatable condition (for example channel, user type or
page-visited clauses) is kept as a disabled route with a warning so nothing is
silently dropped.

Jadu logics of type `maths` and `literal` become hidden calculated fields, and
`conditional` logics become `if(...)` formulas. Predefined logics (GUID-based
calculations) are preserved in metadata and flagged because their
implementations are not public. Action templates and rules become flow actions
on the confirmation stage: completion messages, emails, Jadu Connect case
creation and booking updates are recognised, placeholders are resolved to field
keys where possible, and rule conditions guard their actions. Prefills, data
retention, integrated-component inputs and other platform data are preserved in
metadata. The legacy PHP-serialised `.tar` export is out of scope.

### Power Pages

Power Pages forms are supported in both the classic and the modern layout:

- **Classic / standard data model ALM YAML** (`adx_*` keys): `.basicform.yml`
  with `.basicform.basicformmetadata.yml`; `.advancedform.yml` with
  `.advancedformstep.yml` and `.advancedformstep.advancedformmetadata.yml`.
  Normal `pac pages download --modelVersion 2` output uses this same `adx_*`
  YAML layout, because the enhanced data model changes Dataverse storage, not
  the downloaded file shape.
- **Modern / enhanced data model layouts**:
  - flat records whose keys are the content property names without the `adx_`
    prefix (`id`, `name`, `entityname`, `formname`, …), as used by the Git
    integration / `.powerpages-site` download format and raw
    `powerpagecomponent.content` objects; or
  - records that wrap properties in a `content` object or JSON string; and
  - advanced forms whose steps are nested under `webFormSteps`, with metadata
    either embedded in the form/step or in companion metadata files.

The converter accepts `.yml` or `.yaml`, metadata files named with either the
`.basicform.basicformmetadata.yml` or `.basicformmetadata.yml` style, optional
`entity-schema.json` for Dataverse attribute types/choices, and string or numeric
step types and metadata types. Metadata that omits the parent lookup is linked
by folder when the layout allows it. Unknown or retired step types are preserved
as action stages with warnings.

Basic forms produce one section and a form → confirmation flow, with message and
redirect actions from the success settings. Multistep forms convert Load
Form/Load Tab, Condition and Redirect steps, link them by next/default-next
steps, and attach metadata-derived fields to each form step. Condition
expressions are translated to Crown Expression, including `=`, `==`, `!=`, `>`,
`<`, `>=`, `<=`, `&`, `|`, `!`, parentheses, `and`/`or`/`not`, `&&`/`||`, and
LIKE forms (`=*`, `==*`, `~=`, `!=*` with `*` wildcards, case-insensitive).
Undocumented function-style conditions that older releases accepted
(`contains()`, `isnull()`, `isnotnull()`) are also accepted. Anything else is
preserved with a warning and the affected route is disabled.

The full Power Pages property and feature lists with Microsoft Learn links are
in [compatibility.md](compatibility.md#power-pages).

## Reverse export

- `exportNeutralToAchieveTree(form)` - AchieveForms tree.
- `exportNeutralToPowerPages(form, { schema: "classic" | "modern" })` - returns
  `{ files, issues, schema }` with deterministic ids. `classic` writes `adx_*`
  keys for the standard data model; `modern` writes flat unprefixed keys with
  `id`/`name` for the enhanced-data-model layout. Basic forms become
  `.basicform.yml`, `.basicform.basicformmetadata.yml` and `entity-schema.json`;
  multistep flows become `.advancedform.yml`, per-step `.advancedformstep.yml`
  and metadata files, plus the schema. `exportNeutralToPowerPagesZip` wraps the
  package in a ZIP. Both shapes are accepted again by the Power Pages converter.
- `exportNeutralToGoss(form, { pretty? })` - returns `{ xml, issues }`;
  `exportNeutralToGossXml(form, options)` returns the GOSS iCM XML string
  (`<icm><form><description><data><![CDATA[JSON]]>`). Pages, native field
  typenames, validation properties, choices, simple visibility handlers,
  calculated-field assignments and submission actions are written in the
  subset accepted again by the GOSS converter.
- `exportNeutralToJaduFiles(form, { shape?: "builder" })` - returns
  `{ files, issues }` for the builder-shape Jadu package (`form.json`,
  `structure/pages.json`, page templates, `structure/branching.json`,
  `actions/rules/*.json`, `actions/templates/*.json` and `misc/logics/*.json`
  where applicable); `exportNeutralToJaduZip(form, options)` returns ZIP bytes.
  Ids/GUIDs are deterministic and the supported subset round-trips through the
  Jadu converter.
- Shared export limits: condition steps in Power Pages have one true/false
  branch, so a condition stage with more than two routes is truncated with a
  warning; action-only stages have no Power Pages step and are skipped with a
  warning (redirect actions become Redirect steps); nested group/repeater
  fields are omitted from Power Pages metadata with a warning. GOSS and Jadu
  exports cover the documented subset only: features their formats cannot
  represent (for example conditional required/read-only or section visibility
  in GOSS; complex formulas or platform-only clauses in Jadu) are reported in
  `issues` and either simplified or omitted. Some source-specific flow steps,
  platform integrations and non-field metadata do not round-trip.

## React Flow flow designer

The playground route `/?form=neutral:<id>&view=flow` (or
`/?form=neutral:new&view=flow`) opens the lazy-loaded flow designer
(`apps/playground/src/FlowDesignerPage.tsx`). It is built with Fluent UI v9
controls and `@xyflow/react` (React Flow).

- **Canvas**: stages are laid out top-to-bottom by a layered layout
  (`flow-layout.ts`): rows follow the longest path from predecessors (loops are
  detected and ignored for layering), rows are ordered by barycentre sweeps to
  reduce crossings and centred under the flow above them. Each stage card shows
  its type, title, a Start badge, field/section info, a condition preview and
  action badges.
- **Connectors**: a top target handle, a bottom source handle for the default
  next step, and separate right-edge source handles for each conditional route.
  Route edges are colour-coded and labelled with their condition (shortened on
  the canvas, full in the inspector); the default edge is grey. Edges are
  selected independently, so a route can be edited from either its edge or the
  source stage. Dragging from the bottom handle sets the default next step;
  dragging from a route handle sets or adds that route.
- **Inspector**: edit the stage title, form section and section title, fields
  (label, type, required, plus visibility/required-when/calculated expressions),
  stage condition, default next step, conditional routes (expression, label,
  target), actions (type, title, type-specific settings such as redirect URL,
  message, recipient or JSON config, plus an optional run-only-when guard) and
  delete stages. Service title/name/description and the stage list are edited
  from the empty-selection view. Saved drafts from this browser can be loaded
  from the inspector.
- **Expressions**: every condition, route, action guard and field expression uses
  the Crown Expression mode of the expression editor, with live values from a
  preview engine for field names.
- **Toolbar**: Save draft, Preview flow, Add form step / condition / redirect /
  action, Auto layout, New flow, Import JSON, Export form JSON, Export
  AchieveForms JSON, and Export Power Pages ZIP in either classic or modern
  schema. Exports download files; imports accept a common-format JSON file.
- **Drafts**: drafts are stored in browser `localStorage`
  (`crownforms.flow.drafts.v1`) and can be previewed at
  `/?form=neutral:local:<draftId>`.

Known limits: the field editor is deliberately compact (basic properties); for
complex choices or validation, edit the form JSON and re-import. The canvas
layout is automatic when flows are loaded/imported or when Auto layout is used,
and manual positions are kept otherwise.

## Sample library and evidence

`pnpm neutral:build` converts everything under `corpus/` and writes JSON
examples plus `corpus/neutral/manifest.json`. Current totals: **28 forms**
(17 AchieveForms, 2 GOSS iCM, 4 Jadu XFP, 5 Power Pages), **109 sections**,
**3,146 fields** (2,431 input fields), **1,156 Crown Expression formulas**,
**140 flow stages**, **72 actions**, **0 formula compilation errors** and
**77 conversion issues**. Every formula compiles and every converted form is
instantiated, validated and rendered in tests.

Source examples include:

- 17 real public AchieveForms definitions (two live-retrieval samples plus
  saved definitions);
- 2 real GOSS iCM XML exports from West Berkshire Council;
- 4 Jadu packages: 3 real exports from the CC BY-SA 4.0
  [Jadu Library](https://github.com/jadu/Library) (Basic Complaints, Antisocial
  Behaviour Nuisance Report and Coronavirus business grant) plus the generated
  Blue Badge builder sample;
- 5 Power Pages forms: 3 from the real MIT-licensed starter-portal ALM sample
  and 2 from an authored metadata/entity-schema example.

Provenance and licences are recorded in `corpus/vendor/sources.json`,
`corpus/README.md` and `corpus/vendor/README.md`.

## Known limitations and boundaries

- **JavaScript execution:** GOSS handlers are translated symbolically for the
  documented subset only; no source JavaScript is ever executed. Script buttons,
  form-init scripts, validation scripts and unknown statements are preserved as
  metadata with warnings. AchieveForms button actions/custom JavaScript and
  Power Pages client JavaScript (`entityFormClientValidate`, `$pages`) are not
  executed; Power Pages preserved web scripts stay as source metadata.
- **Jadu:** section-level and branching clauses that depend on runtime concepts
  not available in the common format (submission channel, user type, page
  visited, date/time) are preserved but not executed. Predefined (GUID)
  logics, prefills, PDFs, payments, data retention and many integration action
  types are preserved as metadata, not run. Legacy `.tar` exports are out of
  scope.
- **Power Pages:** fields for forms whose Dataverse form metadata is not exported
  depend on a companion entity schema or metadata. Custom JavaScript, Liquid/web
  templates, web roles, table permissions, plug-ins, Power Automate flows,
  server logic and Dataverse forms themselves are outside the converter.
  Subgrids, notes, tabs and other non-field metadata are preserved as metadata.
  The `modern` YAML export follows the documented enhanced-data-model file shape
  described in [compatibility.md](compatibility.md#power-pages); ordinary
  `pac pages download --modelVersion 2` also accepts the classic shape.
- **Lookups and choices:** lookup data sources are supplied by the host through a
  lookup adapter; no external service is called by the runtime.
- **Actions:** message/redirect/email/webhook/database/integration actions are
  declarative payload data; the host performs them.
- **Reverse export:** only AchieveForms and Power Pages are implemented. Some
  source-specific flow steps and non-field metadata do not round-trip.
- **Expression coverage:** a handful of documented AchieveForms functions are
  carried through by name without a built-in implementation (`getDay`,
  `monthName`, `pad`, `entry`, `format`, `toCamelCase`, and similar); they can
  be supplied as host functions or reported as unsupported at evaluation time.
  See the AchieveForms function table in
  [compatibility.md](compatibility.md#achieveforms).
- **Flow designer field editing:** compact field authoring on the canvas;
  advanced validation/choice properties are edited through form JSON import.
- **Validation evidence:** automated tests and axe accessibility scans are
  extensive but do not replace a manual accessibility audit before live use.
