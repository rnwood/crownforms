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
| Common format / CrownForms format | The canonical JSON shape for forms and flows. Its format id is `crownforms/form` (version `1.0`); the id is only a technical string. |
| Converted form | A form that was read from a source definition (Service Designer, GOSS, Jadu or Power Pages) and turned into the common format. |
| Source definition | The file(s) exported by the original platform. |
| Sample library | The checked-in public definitions, converted examples and manifest under `corpus/`. |
| Flow | A general multi-stage service: form steps, conditions, redirects, actions and confirmation. |

The implementation is in [`packages/core/src/form/model/`](../packages/core/src/form/model):

| File | Purpose |
| --- | --- |
| `types.ts` | Form, sections, fields, choices, validation, lookup descriptors, stages, routes, actions, flows and identifiers |
| `formula.ts` | Crown Expression lexer, parser, formatter, evaluator and built-ins |
| `engine.ts` | Framework-independent `FormEngine`: validation, visibility, calculations, repeaters, lookup loading, flow traversal, summaries and submission payloads |
| `achieve.ts`, `achieve-expression.ts` | Service Designer definitions and formulas → common format |
| `goss.ts`, `goss-handler.ts` | GOSS iCM XML → common format; symbolic translation of JavaScript handlers |
| `jadu.ts` | Jadu XFP packages (builder shape and real Jadu Library exports) → common format |
| `powerpages.ts`, `powerpages-condition.ts` | Power Pages ALM YAML (classic and enhanced layouts) → common format; condition translator |
| `export.ts` | Common format → Service Designer trees and Power Pages packages (classic or modern) |
| `index.ts` | `convertToForm`, `convertAllToForm`, `detectFormFormat`, ZIP handling and re-exports |

The renderer adds `FormRenderer` (GOV.UK Design System, flow-aware and
lookup-aware), and the default host renders published forms through
`ServerFormRenderer`; the admin designer edits Service Designer trees and examples
are imported through the **Import example** dialog.

## The common form format

A converted form is a JSON document with:

- `format: "crownforms/form"`, `version: "1.0"`, `id` and `name`, optional
  `title` and `description`;
- `sections[]`: each with `id`, `title`, optional `description`, `visibleWhen`,
  `validation` / `validationMessage` and `fields[]`;
- optional `submission`: `message`, `continueLabel`, `redirectUrl`, `api`,
  `emailRecipients`, `replyTo`, optional `confirmationPage` template (see
  below);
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
`{ source, displayField?, valueField?, trigger?, inputs?, inputModes?, dependsOn?, resultMapping?, limit?, cacheSeconds?, noResultsMessage?, parameters? }`; the host supplies a
`FormLookupAdapter` that returns choices for it. `FormChoice` items have `label` and `value`
plus optional `disabled` and `fields` (the full rich row), so selected-row data can drive
`resultMapping: { targetFieldOrVariable: "rowField" }` (use `"label"`/`"value"` for the
choice itself) and `field:modifier` tokens. `inputs` maps input names to values: every
input is a literal static value by default, and `inputModes[name] === "expression"` marks
that input as a Crown Expression evaluated against current form values (the host editor
shows a static control with an **fx** switch per input); `trigger` is `initial`, `onChange`,
`manual` or `once`, and `cacheSeconds`/`limit` apply to host HTTP/static/SQLite sources.
Imported Service Designer lookup/autoLookup fields keep their legacy `lookup`/`listSource`
props and host-only editor settings round-trip under `props.crownLookup`. Validation covers required
fields, patterns and flags (including regular-expression flags), length, numeric
and date bounds (`min`/`max` static values, or `minExpression`/`maxExpression` Crown
Expressions), selected-choice counts, custom expressions and file
count/size/type limits.

Fields with `allowOther: true` (radio, checkboxes, select and single checkbox)
gain an "Other" choice (`OTHER_CHOICE_VALUE = "Other"`, label configurable with
`otherLabel`). Selecting it reveals a companion text input whose value is held
under `${key}__other`; a required field requires that text when Other is
selected. Summary/display renders `Other: <text>`, and resolved values,
authoritative values, summaries and submission payloads replace the Other
sentinel with the typed text and omit the internal companion key.

File fields hold arrays of `FormFileValue = { id, name, size, type }`. File
bytes are stored by the host and referenced by id; hosts configure an upload
adapter/endpoints (see [host.md](host.md)). When uploads are not configured the
renderer shows that uploads are unavailable instead of a disabled input.

### Engine capabilities

`FormEngine` is the framework-independent runtime:

- reactive `visibleWhen`, `requiredWhen` and `readOnlyWhen` (including inside
  repeater instances);
- validation, calculated/read-only/hidden formula fields, and formula fields
  inside repeaters;
- repeaters with add/remove, minimum/maximum counts, and cross-instance
  aggregates: `sumBy(items, 'field')`, `avgBy`, `minBy`, `maxBy`, `countBy`,
  `joinBy`, `valuesBy`;
- dynamic choices loaded through a lookup adapter with loading/loaded/error
  status, Crown Expression `inputs`, rich row `fields`, `resultMapping` updates
  and `field:display` / `field:label` / `field:<rowField>` token resolution;
- flow traversal: `getInitialFormStageId`, `getNextFormStageId`,
  `getPreviousFormStageId`, `getNextStageId`, `resolveFlowPath`,
  `getFlowProgress`, `getActiveFlowActions`, `getFlowSummary`;
- flow-aware `validate()`, `getSummary()` and `buildPayload()`. The payload
  includes the active `flow.path`, active `flow.branches` (for parallel
  branches) and the active `actions`.

### JavaScript API

`FormApi` in `@crownforms/core` is the documented JavaScript API for
forms. It wraps a `FormEngine` (and, when rendered, a host bridge for
navigation and submission) so plain browser scripts or host integrations can
read and drive a form without touching React internals or vendor APIs.

```ts
import { FormRenderer, getFormApi } from "@crownforms/renderer";
import type { FormApi } from "@crownforms/core";

<FormRenderer
  form={form}
  onReady={(api) => {
    api.on("change", ({ changed, values }) => console.log(changed, values));
    api.setVariable("caseType", "housing");
    api.setFieldVisible("otherDetails", api.getFieldValue("topic") === "other");
  }}
  onSubmit={handleSubmit}
/>;

// From non-React code once the form is mounted:
const api = getFormApi(); // or document.querySelector("[data-form-id]") as FormElement
api?.setFieldValue("fullName", "Ada Lovelace");
```

The renderer creates the API per engine and exposes it in three ways:

- the `onReady(api)` callback (called once when the API is bound);
- an `apiRef` holding the current `FormApi` (cleared on unmount);
- a `formApi` property on the DOM root
  (`[data-form-id="<form id>"]`), retrieved with
  `getFormApi(elementOrSelector?)`. In the admin Examples preview the bound
  API is also available as `window.crownForms` for console experiments.

Headless use (`new FormApi(engine)` or
`createFormApi(engine, host?)`) provides everything except flow
navigation/submission, which needs the renderer host. A bound renderer also
accepts `engineOptions.functions` for custom Crown Expression functions.

| Area | Members |
| --- | --- |
| Form and runtime | `form`, `engine`, `version`, `phase`, `currentStageId`, `getField`, `getSection`, `getSections`, `getStage`, `getFlowProgress`, `getResult` |
| Values | `getFieldValue` / `getValue` (optional repeater instance index), `getFieldValues`, `setFieldValue` / `setValue`, `clearFieldValue`, `getValues` / `getPageValues` (calculated fields resolved), `getRawValues`, `getSectionValues`, `setValues` / `setPageValues`, `resetValues` |
| Field state | `getFieldState`, `isFieldVisible`, `isFieldRequired`, `isFieldReadOnly`, `getFieldOverrides`, `setFieldState`, `setFieldVisible`, `showField`, `hideField`, `setFieldRequired`, `showFieldRequired`, `hideFieldRequired`, `setFieldReadOnly`, `disableField`, `enableField`, `setFieldHint`, `clearFieldHint`, `clearFieldState` |
| Sections | `getVisibleSections`, `isSectionVisible`, `setSectionVisible`, `showSection`, `hideSection`, `clearSectionState` |
| Repeaters | `getRepeaterCount`, `getRepeaterItems`, `getRepeaterItem`, `addRepeaterItem`, `removeRepeaterItem`, `setRepeaterItems`, `clearRepeater` |
| Validation | `validate`, `getErrors` (alias), `validateField`, `validateSection`, `setError`, `clearError`, `clearErrors`, `getFieldErrors`, `addValidator`, `removeValidator`, `clearValidators`, `getValidatorIds` |
| Expressions and state | `evaluateExpression`, `evaluateCondition`, `getVariable`, `getVariables`, `setVariable`, `setVariables`, `deleteVariable`, `clearVariables`, `registerFunction`, `unregisterFunction`, `getFunctionNames` |
| Script providers | `registerScriptProvider`, `unregisterScriptProvider`, `getScriptProviderNames`, `callScriptProvider` (opt-in host operations for exotic platform script calls) |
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
| `action` | `{ field, stageId }` when a common `button` field is activated |
| `scriptExecuted` | `{ plan, trigger, results, errors }` after a mapped script plan runs |

Listeners are isolated (one throwing listener does not break the engine or
other listeners) and unknown event names may be used for host-defined events
via `notify(event, payload)`. The API never executes vendor JavaScript; it is
the scripting target that host adapters and translated vendor rules bind to.
The per-platform [compatibility notes](compatibility.md) map vendor helper and
client APIs onto these members. For production services where users must not be
able to bypass conditions, calculations or flow steps, use the
[authoritative backend](authoritative-backend.md): `@crownforms/server` evaluates
everything server-side and `ServerFormRenderer` renders only the returned view
state.

### Vendor JavaScript and AST mapping

Converters never evaluate vendor JavaScript. Any JavaScript found in a source
definition (GOSS handlers, validation/default/button/init scripts, Power Pages
startup/custom scripts and sidecars, Service Designer button `action` scripts) is
parsed with the real ECMAScript parser Acorn (`acorn`, through
`packages/core/src/form/script/ast.ts`) and translated into a serialisable
**script plan**:

```ts
interface ScriptPlan {
  language: "crownforms/form-script/1";
  source: { vendor: string; scriptName?: string; fieldKey?: string; sectionId?: string; stageId?: string; path?: string };
  trigger?: "load" | "change" | "click" | "validate" | "submit" | "ready" | "custom";
  /** Defaults to true; false keeps a plan available for manual execution only. */
  autoRun?: boolean;
  statements: ScriptStatement[]; // FormApi calls, provider calls, locals, if/return blocks
  functions?: { name: string; params: string[]; body: ScriptStatement[] }[];
  unmapped: string[]; // source snippets that could not be mapped safely
  issues: ScriptParseIssue[]; // Acorn syntax errors, when parsing failed
}
```

Known vendor helper calls are mapped onto [`FormApi`](#javascript-api) method
names in the plan (for example a GOSS `helper.showField("x")` becomes
`api.showField("x")`, a Power Pages
`formContext.getAttribute("x").getValue()` becomes `api.getFieldValue("x")`,
`formContext.data.entity.save()` / `$pages.entityForm.data.entity.save()`
becomes `api.submit()`, Power Pages `addOnChange`/`addOnSave` registrations
become field `change` / form `submit` plan triggers, and Service Designer
DOM/jQuery value assignments become `api.setFieldValue(...)` where the field
can be resolved). Safe value methods such as `.trim()` are represented as
`method` expressions and evaluated with a fixed whitelist. Plans are stored in
`form.metadata.scripts` (and vendor metadata where useful), with deterministic
warnings for unmapped statements or parse errors.

`FormRenderer` automatically runs mapped plans (unless `autoRun: false`) when
attached and on their trigger:

- `load` / `ready` plans run once when the renderer binds (after `onReady`);
- `change` plans are queued when matching fields change (field-scoped plans run
  only for their `source.fieldKey`; form-level plans run for any change);
- `click` plans run when a button `action` event fires for their field;
- `validate` plans run before section/full validation on Continue/Submit;
- `submit` plans run after validation passes and before `onSubmit`.

Each execution emits `scriptExecuted`. Set `autoRunScripts={false}` on
`FormRenderer` to disable automatic execution for manual host control. Hosts
can also attach plans directly with `attachScriptPlans(api, plans)` (which
returns a runner with `run(trigger)` and `dispose()`) or run one plan with
`executeScriptPlan(plan, api)`. The executor interprets only whitelisted plan
operations, safe value methods and `FormApi` calls — no `eval`, `Function` or
DOM access.

Most vendor operations map to existing common `FormApi` methods. A genuinely
platform-only operation with no engine equivalent (currently Power Pages
external URL navigation) can be represented as a `provider` / `providerCall`
plan entry with a namespace and method; the host opts in by registering a
provider (`scriptProviders` prop on `FormRenderer` or
`api.registerScriptProvider(namespace, provider)`). Without a provider the
executor records an error for that call and continues with the rest of the
plan. GOSS handler scripts whose effects are already converted to declarative
visibility/required/read-only/formula rules carry `autoRun: false`; their plans
remain available in metadata for hosts that want to run them directly.

**Implementation warnings.** `collectFormImplementationWarnings(form, { knownFunctions? })`
from `@crownforms/core` lists every unimplemented formula function and every
unmapped script snippet. The Service Designer UI surfaces these as per-node
issues in the inspector; hosts can use the same helper for their own warnings UI.

Features outside the mapped subset remain inert metadata rather than executable
code.

## Flows: general multi-stage services

A flow is `{ id?, name?, start, stages[], metadata? }`. Each stage has:

- `id`, `title` and `type`: `form | condition | redirect | action | confirmation | parallel`;
- for form stages, `sectionId` referring to a section of the same form;
- optional `condition` and ordered `routes[]`. A route has `when` (Crown
  Expression; omitted means the fallback route), `next` (stage id), optional
  `label`;
- for `parallel` stages, `branches[]`: ordered `{ id, title?, start }` entries
  whose `start` is the first stage of that branch. Branch stages are regular
  stages (normally form steps) that follow their own `next`/`routes` until they
  reach the parallel stage's join target — its `next` or first matching route
  target. Branches are expanded in declared order for rendering, validation,
  actions, progress and payloads, and nested parallel stages are supported.
  Each branch stage is visited once; missing or self-referencing branch starts
  are ignored and branch cycles are broken safely. The join stage is visited
  once after the last branch. `getFlowProgress()` returns `parallelBranches`
  (`parallelStageId`, `branchId`, `title?`, `startStageId`, `path` and visible
  `formStageIds`), and `payload.flow.branches` lists active branch paths;
- optional `next` (default next stage id; absent/null ends the flow);
- optional `actions[]`. An action has `type`, `title`, optional Crown Expression
  `when`, optional host `connector` ID/alias, optional `trigger` (`submit`
  default, or `payment.paid`, `payment.failed`, `payment.cancelled`,
  `payment.refunded` for webhook/refund-driven outbox actions), optional
  `phase` (`submit`, `afterSubmit` or `interactive`, ignored for payment
  triggers) and `config`. Action types include `message`,
  `redirect`, `email`, `webhook`, `database`, `save`, `integration`, `setValue`
  and `custom`. Connector-backed action `config` properties use static values by
  default: every value is sent as plain text (numbers stay numeric) unless the
  matching entry in `action.valueModes` is `"expression"` (`to`, `cc`, `bcc`,
  `replyTo`, `from`, `subject`, `body`, `html`, `path`, `method`, plus legacy
  built-in `url`/`message` and individual `payloadFields.<key>` /
  `queryFields.<key>` keys). Expression-marked values use Crown Expression and
  are evaluated against submission values/tokens, so text concatenation uses
  `concat(...)` (`+` is numeric addition). `bodyExpression` remains an
  expression-only property for compatibility. Action `when` guards, stage/route
  conditions and task/dry-run rules are always expression-only. Response mapping
  values remain static JSON paths into the response, not formulas.
- optional `config`, source extras and canvas `layout` (`{x, y}`).

How routes resolve: routes are checked in order and the first matching `when`
wins (a route without `when` always matches). If no route matches, the stage's
`next` is used. Condition stages are display-less: the runtime evaluates them
and moves on. Redirect stages and confirmation stages end the visible journey;
confirmation stage actions are included in the submission payload for the
active path. Parallel stages have no visible page of their own: the renderer
walks each branch step in declared order and then continues to the join stage,
with progress spanning the linearised branch path. Authoritative sessions
enforce the same order server-side, expose `progress.parallelBranches` in the
view and include `flow.branches` plus branch actions in the submission payload.
Vendor exporters that cannot represent parallel branches (Achieve, GOSS, Jadu,
Power Pages) emit explicit warnings (`*-export-parallel-flow-unsupported`,
`goss-export-flow-stage-unsupported`, `jadu-export-flow-stage-unsupported`)
rather than dropping them silently.

Actions are declarative data. Payment-triggered actions (`trigger: "payment.*"`) are skipped during normal submission and are queued by the host's payment webhook/refund lifecycle with `payment` and `event` expression context. The standalone runtime does **not** send email,
call webhooks or write to databases itself; `onSubmit` receives the active
actions in `payload.actions` so the host application can perform them. The
default host executes connector-backed actions: `phase: "submit"` actions run
synchronously before confirmation and can override reference/message/redirect
and merge tokens/values from a submit API response; other actions are queued in
the durable outbox. Unconfigured external actions fail clearly instead of being
silently delivered; built-in `message`/`redirect`/`save`/`setValue` actions are
no-ops in the host executor.

`FormRenderer` shows one visible form stage per page, keeps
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
  `ifError(expression, fallback)` / `try` and `switch(value, case, result, ...,
  default?)` are lazy too.
- `-` subtracts two numbers, or returns the millisecond difference when both
  operands are dates (matching Service Designer date arithmetic). `+` adds numbers
  or, when either operand is not numeric, joins text.
- A group/subform container identifier resolves to an object of its populated
  children (`{}` when every child is blank), so `empty(container)` and
  `notEmpty(container)` test whether the subform has any content.
- Functions are case-sensitive and use the exact spelling below.

Built-in functions:

| Group | Functions |
| --- | --- |
| Condition / logic / types | `if`, `coalesce` / `default`, `ifError` / `try`, `switch`, `empty`, `notEmpty`, `isBlank`, `isNull`, `isNumber`, `isText`, `isBoolean`, `isArray`, `typeOf`, `between` / `inRange` |
| Conversion | `text` / `string`, `number`, `boolean` |
| Text | `upper`, `lower`, `ucfirst`, `trim`, `trimStart`, `trimEnd`, `substr`, `substring`, `left`, `right`, `replace`, `replaceAll`, `replaceFirst`, `contains`, `startsWith`, `endsWith`, `matches`, `regexExtract`, `indexOf`, `lastIndexOf`, `length`, `wordCount`, `concat`, `join`, `pad`, `padStart`, `padEnd`, `toCamelCase`, `fromCamelCase`, `toUnderScore`, `fromUnderScore`, `titleCase`, `normalizeWhitespace`, `instr`, `inString`, `inArray`, `entry`, `split`, `array`, `urlEncode`, `urlDecode`, `base64Encode`, `base64Decode`, `htmlEscape`, `stripHtml`, `slugify` |
| Numbers | `add`, `sum` / `total`, `avg`, `min`, `max`, `product`, `median`, `mode`, `percentage`, `round`, `floor`, `ceil`, `trunc`, `abs`, `sign`, `clamp`, `pow` / `power`, `sqrt`, `log`, `log10`, `ln`, `exp`, `gcd`, `lcm`, `n`, `decimal`, `roundUsingExponent` |
| Dates and times | `today`, `now`, `parseDate`, `dateOnly`, `formatDate` / `dateFormat`, `timeFormat`, `dateDiff`, `addDays`, `addWeeks`, `addWorkdays`, `addWorkweeks`, `addMonths`, `addYears`, `addHours`, `addMinutes`, `addSeconds`, `addMilliseconds`, `addBusinessDays`, `startOfDay`, `endOfDay`, `startOfWeek`, `endOfWeek`, `startOfMonth`, `endOfMonth`, `startOfYear`, `endOfYear`, `isBefore`, `isAfter`, `isBetween`, `isWeekend`, `age`, `getDay`, `getWeek`, `getMonth`, `getYear`, `dayofweek`, `dayofyear`, `weekofyear`, `dow`, `dayName`, `monthName`, `isLeapYear` |
| Lists and repeaters | `count`, `sumBy`, `avgBy`, `minBy`, `maxBy`, `countBy`, `joinBy`, `valuesBy`, `filterBy` / `where`, `mapBy` / `pluck`, `sumWhere`, `countWhere`, `avgWhere`, `minWhere`, `maxWhere`, `sortBy` / `sort`, `distinctBy`, `unique` / `distinct`, `firstWhere`, `someBy`, `everyBy`, `noneBy`, `groupBy`, `slice`, `first`, `last`, `reverse`, `flatten`, `compact` / `removeEmpty`, `join`, `append`, `prepend`, `merge`, `range`, `indexOfValue`, `lastIndexOfValue` |
| Host-aware | `token(name)`, `variable(name, fallback?)`, `display(field)`, `label(field)` |

Date helpers work in UTC and return `yyyy-MM-dd` (or `yyyy-MM-ddTHH:mm:ss` for
datetimes). Invalid date inputs return empty text or `0`/`false`; `sqrt` of a
negative number and logarithms of non-positive numbers return `0`. `pow`,
`sqrt`, `log`, `median`, `switch`, `ifError`, `addBusinessDays` and the other
extended helpers above are Crown Expression extensions: they are available in
Crown-dialect forms and converted common-format expressions, while the
Service Designer's expression dialect stays limited to the documented
Service Designer function inventory. Host-specific async services (lookups,
payments, integrations) remain outside the expression language; see the
remaining limitations below.

Hosts can inject more functions and tokens through the evaluation context, as
well as display/label resolvers, variables through `FormApi` and lookup
adapters.
`compileCrownFormula(source)` returns `{ ast, identifiers, functions, error }`;
errors carry a position. `formatCrownFormulaSource` prints canonical source with
only the parentheses needed to preserve meaning.

### The expression editor

The expression editor (`packages/designer/src/expression-editor/ExpressionEditor.tsx`,
with shared logic split into dialect, parser, highlighting, builder and style modules)
supports two dialects:

- **Service Designer** (used in Service Designer): `{field}` tokens,
  Service Designer functions and operators, including its shared `and`/`or`
  precedence.
- **Crown Expression** (available through the expression engine and for
  common-format flows): plain identifiers, `==`/`!=`, `and`/`or`/`not`, lists
  and the Crown functions above.

The formula editor is built on CodeMirror 6 with dialect-aware highlighting,
inline error linting, undo/redo and caret-anchored, context-sensitive
completion. Completion ranks field/token paths (including nested subform paths
and `:display`/`:label` modifiers), functions (with their parameters and
descriptions), operators (including `is not` completed as a two-word operator)
and literals; accepting a function inserts balanced brackets and moves into the
first argument. A signature tooltip shows the enclosing call and active
parameter, and a caret-help bar below the editor explains the field, function,
operator or literal under the insertion point with the live value where
available. Live validation shows an error message and a "currently" result when
preview values exist; formula help tabs list fields, functions, operators and
examples. The visual builder edits comparisons, nested AND/OR/NOT groups,
calculations, function calls and, in Crown mode, list literals. It opens with
the current expression parsed; anything it cannot represent is flagged and left
untouched unless you apply the builder. In Service Designer it edits
field and section display, required, read-only and validation conditions.

## Importing and conversion

All converters return `{ form, sourceFormat, issues }`. Power Pages packages can
contain several forms and use `convertAllToForm`. `detectFormFormat` detects
the input shape; ZIP archives are unpacked automatically when relevant.

### Service Designer

`convertToForm(achieveTree)` expands referenced subforms into `group` and
`repeater` fields, mapping field types, choices, validation, layout hints and
conditional logic. Lookup-backed choices and `autoLookup` fields receive lookup
descriptors instead of being dropped, `selectCondition` mappings become target
visibility conditions, checkbox ticked values and original choice labels are
preserved, and expression `defaultValue`/`defaultValueText` values become
evaluated Crown defaults (including `{today}`, `{now}`, `{current_time}`,
query-string and `#` tokens). A linear flow is emitted (one form stage per
section plus a confirmation stage) with message, redirect and integration
actions derived from the submission settings. Subform token paths and
display/label/query-string tokens are mapped to Crown Expression, including
per-instance subform aliases and `{Subform} isnt ''` → `notEmpty(Subform)`.
Complete raw source properties are retained under `extensions.achieve` so
fields, sections, subforms and form settings can be re-exported losslessly.
Host lookup editor settings (`props.crownLookup`: display/value fields,
trigger, inputs, inputModes, resultMapping, limit, cacheSeconds, noResultsMessage) are kept
alongside the Service Designer lookup props and re-exported unchanged. Service
Designer properties marked in `props.crownExpressionProps` (validation bounds,
default values, conditional summary `summaryField`, section `validationMessage`)
are converted as Crown Expressions; unmarked values stay literal static text,
while legacy trees without the metadata keep the existing heuristic. Reverse
export writes the metadata back so expression bounds, defaults, summary
conditions and section error messages stay explicit across a round-trip.
Conditional summary expressions become `summaryExpression` on the common field
and section message expressions become `validationMessageExpression`; the
runtime evaluates both against current values. The authoring UI combines each field switch with
its condition property: Required uses `mandatory` or `mandatoryCondition`, Read
only uses `readOnly` or `readonlyCondition`, and Initially hidden uses `hidden`
or a `displayCondition` (visible when true), with the switch/fx mode recorded in
`props.crownExpressionProps`.

**Service Designer processes and cases:** `convertToForm` also accepts Service Designer process/case exports (a `process` wrapper object, or a document with `kind: "process"`, `AF-Process-…` id, or `stages` plus `processName`/`processId`/`case`/`tasks`/`forms` markers; bundle `forms`/`formDefinitions`/`trees` maps may hold referenced form definitions). Each process stage is converted into common flow stages: `form` stages use inline `form`/`formDefinition`/`definition`/`tree`/`sections`/`fields` or a `formId`/`formName` reference (multi-section forms become consecutive form stages), `condition`/`decision`/gateway stages become `condition` stages with translated Crown Expression conditions and routes, `parallel`/`split`/`fork` stages become `parallel` stages with ordered `branches[]`, `redirect` stages become `redirect` stages/actions, `confirmation`/`end` stages become confirmation stages (a synthetic confirmation is appended when missing), and `task`/`review`/`assessment` stages become display-less `action` flow stages carrying their task definition. Action/integration stages become display-less `action` stages with their raw config preserved; timers map to SLA escalation steps. Stage links come from `next`/`nextStage`/`defaultNext`/`goto`, ordered `routes`/`transitions`/`links` (Service Designer conditions translated with `translateAchieveExpressionWithKeys`; untranslatable conditions are kept verbatim with `achieve-process-condition-untranslated`), top-level `routes` with a `from` stage, and parallel `branches`/`paths` (including inline branch stage objects). Duplicate field keys across embedded forms are renamed with deterministic warnings and their expressions rewritten. Field and section ids are preserved for designer round trips.

Process case constructs are mapped into `metadata.extensions.caseAutomation` (normalised by `getCaseAutomationConfig`): `case`/`caseManagement`/`caseSettings`/`caseConfig` or top-level `caseType`, `queue`, `priority`, `slaMinutes`/`sla` durations (numbers, `"2 days 3 hours"`, ISO 8601 `PT2H`, or `{ days, hours, minutes }`), `statuses`/`statusMapping` (source names mapped to canonical `received`/`in_progress`/`awaiting_information`/`decision`/`closed`), `tasks`/`caseTasks` plus task stages (mapped to `{ id, title, description?, assignedTo?, queue?, priority?, dueOffsetMinutes?, dueAt? }`), and `escalations`/`timers`/`slaRules` plus timer stages and task overdue escalations (mapped to `{ id, label?, dueOffsetMinutes, note?, priority?, queue?, assignedTo?, email?, notify?, createTask?: { title, description?, assignedTo?, dueOffsetMinutes?, dueAt? } }`). Escalation offsets can use `dueOffsetMinutes`/`offsetMinutes`, `beforeMinutes` (negative), `afterMinutes`/`afterCreatedMinutes` (converted relative to the process SLA), or duration strings; steps are sorted by offset. A `stageMap` records each source stage's first flow stage id, sections, task ids and mapped case status. The default host applies these case defaults and initial tasks when a submission creates a case and uses the form's escalation policy for that case's SLA checks (see [host.md](host.md)). Raw process data is preserved under `metadata.extensions.achieveProcess`; scripts, integrations, permissions/roles, Task/FillTask API settings and process data sources emit warnings (`achieve-process-script-preserved`, `achieve-process-integration-preserved`, `achieve-process-permissions-preserved`, `achieve-process-task-api-preserved`, `achieve-process-data-preserved`) and are never executed. Other deterministic process warnings include `achieve-process-stage-type-unsupported`, `achieve-process-stage-form-empty`, `achieve-process-condition-untranslated`, `achieve-process-route-target-missing`, `achieve-process-stage-target-missing`, `achieve-process-branch-target-missing`, `achieve-process-parallel-no-branches`, `achieve-process-task-title-missing`, `achieve-process-task-due-invalid`, `achieve-process-task-status-preserved`, `achieve-process-escalation-invalid`, `achieve-process-case-status-unmapped`, `achieve-process-priority-unmapped` and `achieve-process-field-key-renamed`. Designer imports return the converted flow as the editable flow draft alongside the designer tree, and store case automation in root props (`crownFormsCaseAutomation`) so designer publish/re-import preserves it; Achieve tree export emits `achieve-export-process-preserved` and keeps the case automation prop.

Service Designer expressions are translated semantically: shared `and`/`or`
precedence, string-coerced equality including the two-word `is not` operator,
`+` → `add`, case-sensitive and case-insensitive `contains`, `matches`,
division/modulo-by-zero handling for numeric and string zero, membership,
`hasvaluelist`, date-unit postfix expressions (`{today} + 7 days`, workdays,
months and so on), `not(condition, falseValue, trueValue)`, `datediff`/`timediff`
unit-first arguments, date/time tokens, `{field:display}`/`{field:label}`/
`{querystring:x}` and unknown modifiers preserved as host tokens. The complete
list of Service Designer field types, operators, functions and properties and how
each is handled is in [compatibility.md](compatibility.md#service-designer-granicus).

`exportToAchieveTree(form)` converts a form back into an Service Designer
`FormTree`, including fields, choices, conditions, validation (regex masks),
layout, groups/repeaters as generated subforms, subform lookup descriptors,
data defaults/calculated formulas, ticked values and submission settings.
`exportToAchieveTreeWithIssues(form)` returns `{ tree, issues }` (process conversions emit `achieve-export-process-preserved`, keep `crownFormsCaseAutomation` in root props and leave the full process flow in CrownForms; the convenience
wrapper attaches the issues as a non-enumerable `tree.issues`). Crown-only
constructs are lowered where Service Designer has an equivalent (`today()`/`now()`,
`display`/`label`/`token`, date-add helpers, `coalesce`, ternaries, list
membership arguments) and anything that cannot be represented is reported
instead of emitting invalid syntax. The exported tree is accepted by the
Service Designer `AchieveFormEngine`.

### GOSS iCM

`convertToForm(gossXml)` parses `<icm><form…><data><![CDATA[JSON]]>` and
converts pages, containers, guidance, fields, choices, validation and actions.
Each page becomes a form stage, followed by a confirmation stage carrying
message/email/database/custom actions.

GOSS JavaScript handlers are parsed with Acorn (`form/script/`) and
symbolically interpreted for a documented subset. Supported statements include
show/hide/required/read-only statements, nested `if`/`else`/blocks,
`helper.queryFieldValue(...)`, value comparisons, boolean operators, ternaries,
and `helper.updateFieldValue("FIELD", value)` / `setFieldValue` assignments.
Visibility, required/read-only and assignment rules become Crown Expression
conditions; computed assignments become read-only calculated fields (including
the `EMAILCCTO` rule in the sample exports). AST mapping also produces a
vendor-independent `ScriptPlan` of `FormApi` calls (`setFieldValue`,
`getFieldValue`, `showField`, `setFieldHint`, variables, validation helpers and
so on) stored in `form.metadata.scripts`. Unmapped statements and other
JavaScript (script buttons, form-init scripts, validation scripts) are never
executed and are preserved as inert metadata and plan `unmapped` entries with
warnings. The full field/function inventory with GOSS documentation links is in
[compatibility.md](compatibility.md#goss-icm).

### Jadu XFP

`convertToForm(jaduFiles)` accepts an unpacked package; `convertToForm(zipBytes)` /
`convertJaduZip(zipBytes)` unpacks a Jadu ZIP archive first. Two public export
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

### Additional common field types, localisation and JSON importers

- **Extended field types:** `FormFieldType` includes `email`, `phone`, `url`, `password`, `range`, `ranking`, `rating`, `matrix`, `address`, `signature`, `payment` and `image` alongside the original types. Configs live on the field (`range`, `rating`, `matrix`, `address`, `signature`, `payment`, `image`) and are validated by `FormEngine`, normalised by the authoritative session layer and rendered by `FormRenderer`, `ServerFormRenderer` and `AchieveFormRenderer`. Password values are masked (`••••••••`) in summaries; signatures store image data URLs; payment sandbox values use `provider:test:amount:CURRENCY`; address/matrix values are structured objects. Unknown vendor types remain `unknown` with warning codes.
- **Localisation and RTL metadata:** `form.i18n` (`locale`, `timeZone`, `dateFormat`, `timeFormat`) and `form.translations` (`{ defaultLocale, locales: { cy: { title, description, sections, stages, fields, messages, submission, direction } } }`) ship inside the form definition and in public authoritative definitions. `applyFormLocale(form, locale)` overlays translated titles, section/stage labels, field labels/hints/placeholders/required messages/options, submission messages and validation message packs without changing keys or rules. `FormEngine` accepts `locale`/`timeZone`, uses translated labels/messages, and `availableLocales`, `resolveLocale`, `localeDirection` (RTL detection) and `translateMessage` support locale switchers. Default English/GDS output is unchanged when no locale is selected. `FormRenderer` forwards `engineOptions.locale`/`timeZone`.
- **IANA time zones:** `formatDateInTimeZone` pattern formatting, `getZonedDateParts`, `zonedDateTimeToUtc` (rejects nonexistent DST-gap wall times) and `timeZoneOffsetMinutes` cover DST boundaries and IANA zones. Crown Expression adds `formatDateInZone(value, timeZone?, format?)`, `formatTimeInZone(value, timeZone?, format?)` and `timeZoneOffset(date?, timeZone?)`, defaulting to the form/engine time zone, then UTC. Existing UTC date helpers remain compatible.
- **Survey capability pack:** survey-specific features are configured on any form under `metadata.extensions.survey` (`SurveyCapabilityConfig`) and exposed by `packages/core/src/form/survey.ts`: `getSurveyCapabilityConfig`/`withSurveyCapabilityConfig`; `questionBank` with `expandSurveyQuestionBank` + `createFieldFromSurveyQuestionBankItem` for reusable questions (placeholder fields reference `extensions.survey.bankItemId`, with duplicate/missing item warnings); `piping` rules interpolating `{{fieldKey}}`/`{{field:key}}`/`{{score:ruleId}}`/`{{nps:fieldKey}}`/`{{score:ruleId:percentage}}` (`interpolateSurveyText`, `applySurveyPiping`), applied automatically to field labels/hints/placeholders/static content in authoritative server views; `randomisation` option shuffling (`seededShuffle`, `randomiseSurveyChoices`, `applySurveyRandomisation`) deterministic per rule seed or session id, applied automatically to authoritative field option order; `quotas` (`valuesMatchSurveyQuota`, `evaluateSurveyQuotas`, `summariseSurveyQuotas`, `surveyQuotaWeight`, `isWeightedSurveyQuota`) with operators `equals`/`notEquals`/`in`/`notIn` (value membership; negative variants require an answered field), `exists`/`notExists` (presence), `contains`/`notContains` (case-insensitive substring; negative variants require an answered field), `greaterThan`/`greaterOrEqual`/`lessThan`/`lessOrEqual` (numeric comparison), `between` (inclusive numeric min/max as `["min","max"]` or `"min, max"`) and `all` (exported via `SURVEY_QUOTA_OPERATORS`/`isSurveyQuotaOperator`) plus optional weighting: `weight` (static units contributed by each matching response, default 1) and `weightField` (sum a numeric answer field per matching response, falling back to `weight`/1 when missing or non-numeric; negative values contribute 0). Limits compare against the weighted sum (for default weight 1 this is identical to counting responses) and candidates that would overshoot capacity are rejected immediately; outcomes/statuses expose `weighted`, `weight`, `responses` (matching response count) and weighted `used`/`remaining`. Quotas are enforced server-side before submission commit for normal and offline endpoints, returning `409 quota_exceeded` with `{ quotaId, label?, limit, used, remaining, weighted?, weight?, fieldKey? }` and configured `message` while idempotent offline replays still succeed. Configuration warnings include `survey-quota-invalid-weight`, `survey-quota-weight-field-missing`, `survey-quota-operator-unsupported`, `survey-quota-value-missing`, `survey-quota-value-invalid` and `survey-quota-range-invalid`. Survey configuration round-trips through Service Designer root props `crownFormsSurvey` (exported/imported as `metadata.extensions.survey`, merged over original extensions on publish). **Cross-form benchmarks and survey export reporting:** `summariseCrossFormSurveyBenchmarks(reports, { generatedAt? })` builds metric cohorts across forms (`responses`, `nps:<field>`, `score:<id>`, `score:<id>:percentage`, `question:<field>:average` plus benchmark metrics) with `formsWithValue`, `totalResponses`, `average`, lowest/highest form and per-form values, and returns benchmark rows containing `cohortAverage`, `deltaFromCohort`, `cohortMet` and direction-aware `rank` (1 = best; ties share rank; `formsInCohort`). `buildSurveyResultsExport` produces `{ generatedAt, formCount, responseCount, forms, crossForm }`; `buildSurveyResultsCsv` flattens summary/NPS/score/quota/benchmark/question plus `cross_form_metric`/`cross_form_benchmark` rows into tidy CSV (`recordType,formId,formTitle,metric,itemId,label,value,target,direction,met,responses,details`) with CSV quoting and spreadsheet-formula neutralisation. `GET /admin/api/analytics` includes `survey.crossForm`; `GET /admin/api/analytics/survey/export?format=json|csv&days=&formId=&from=&to=` (also shown as **Export survey CSV/JSON** on the Analytics Survey results panel) returns downloadable survey-specific reports for permission-scoped forms with matching cohort metrics/ranks and audits `analytics.survey.export`. The designer **Form details** tab includes a survey question-bank authoring UI (add/edit/delete bank items with id/label/type/key/hint/placeholder/required/content/choices/range or rating bounds/validation JSON and **Add to form** to instantiate a concrete field in the first section via `appendSurveyQuestionBankItemToTree`) and a quota editor with grouped operator choices (value matching, presence, numeric comparison), dynamic value labels/help/placeholders, numeric-only weight-field options, duplicate-ID checks and inline value/range/between validation, plus static/weight-field quotas; the admin publish API returns `surveyWarnings` for configured issues. Tests: `packages/core/test/survey-capability.test.ts`, `packages/core/test/survey-roundtrip.test.ts`, `packages/server/test/survey-capability.test.ts`, `packages/designer/test/survey-bank.test.ts`, `packages/host/test/survey-report.test.ts` and Playwright `e2e/survey-authoring.spec.ts`/`e2e/survey-results.spec.ts`. `scoring` choice/numeric rules with weights, max/percentage and bands (`computeSurveyScores`); `nps` config (promoters >= 9, passives, detractors <= 6, score/average/benchmark, `computeSurveyNps`); and `benchmarks` (`responses`, `nps:<field>`, `score:<id>`, `score:<id>:percentage`, `question:<field>:average`). `summariseSurveyResults` produces question distributions/averages, NPS, score summaries/bands, quota usage and benchmark comparisons plus configuration warnings (`collectSurveyCapabilityWarnings`, including unresolved fields/metrics, duplicate ids, invalid limits and unsupported randomisation modes). Importers auto-register NPS fields in `extensions.survey.nps` for Formbricks, Qualtrics, Microsoft Forms, Tally, Fillout, Cognito Forms, FormAssembly, Salesforce and Dynamics 365 Customer Voice; unsupported vendor survey concepts remain preserved with importer warnings. Tests: `packages/core/test/survey-capability.test.ts`, `packages/server/test/survey-capability.test.ts`, `packages/host/test/survey-report.test.ts`.
- **Builder importers:** `detectFormFormat`/`convertToForm` recognise and convert SurveyJS (`surveyjs`), Form.io (`formio`), Typeform (`typeform`), Jotform (`jotform`), Google Forms API JSON (`googleforms`), JSON Schema / JSON Forms + RJSF UI schema (`jsonforms`), WPForms (`wpforms`), Gravity Forms (`gravityforms`), Open Forms (`openforms`), Microsoft Forms API/authored JSON (`microsoftforms`), Ninja Forms (`ninjaforms`), Fluent Forms (`fluentforms`), Qualtrics QSF (`qualtrics`) and SurveyMonkey survey details JSON (`surveymonkey`) exports via the shared adapter framework in `packages/core/src/form/adapters/importers/`. Converters preserve raw vendor data under `metadata.extensions` and emit deterministic `ConversionIssue` warnings for unsupported/custom JavaScript, logic and widgets; no vendor JavaScript is executed. Open Forms supports steps/configuration components, nested fieldsets/columns/edit grids, validators, dynamic lookup sources, prefill metadata and a JSON Logic subset translated to Crown conditions; Microsoft Forms maps Choice/Text/Rating/NPS/Likert/Ranking/FileUpload/Matrix and sectioned or flat exports; Ninja Forms and Fluent Forms map common field types, options, validation, repeaters and payment metadata while preserving condition/calculation/notification metadata with warnings. Qualtrics QSF maps blocks to sections and TE/MC/DD/Likert/Matrix/RO/Slider/NPS/Signature/FileUpload/Geolocation question types, choices/answers, required/validation settings, choice text-entry (`allowOther`) and a DisplayLogic subset (Selected/NotSelected/comparisons/empty with `and`/`or` and `contains` for multi-select) to Crown conditions; unsupported question types become text fields with raw payload extension and warnings, and flow/other elements are preserved under `metadata.extensions.qualtrics`. SurveyMonkey maps pages to sections and single/multiple choice, dropdown, open-ended (text/textarea/email/url/phone/number via subtype/validation), boolean, datetime, rating (star/heart/number), matrix, ranking, slider, file upload, presentation and demographic families, preserving display logic, randomisation, forced-ranking, media and collectors in extensions with warnings. Formbricks survey JSON (`formbricks`, including `{data:...}` envelopes and block-based `blocks[].elements[]` exports) maps question types (`openText`, `multipleChoiceSingle`/`multipleChoiceMulti`, `rating`, `nps`, `cta`, `consent`, `pictureSelection`, `fileUpload`, `date`, `matrix`, `ranking`, `address`, `contactInfo`, hidden/calculated) with localised headlines/choices/placeholders, validation, choices, ratings, contact-info groups and multi-section blocks; display logic, triggers, segments/targeting, recall, hidden fields and multi-language content are preserved in extensions with warnings. Tally form JSON (`tally`, `{data:...}` envelopes and `blocks` with `type`/`payload`) maps `FORM_TITLE` to the form title, `PAGE_BREAK` to sections, text/heading/divider blocks to static content, input blocks (`INPUT_TEXT`/`INPUT_EMAIL`/`INPUT_NUMBER`/`INPUT_PHONE_NUMBER`/`INPUT_LINK`/`INPUT_DATE`/`INPUT_TIME`/`TEXTAREA`) to form fields, `MULTIPLE_CHOICE`/`CHECKBOXES`/`DROPDOWN`/`MULTIPLE_SELECT` choices (including extra choice columns and `allowOther`), `RATING`/`LINEAR_SCALE`/`NPS` scales, `FILE_UPLOAD` validation, signatures, hidden-field blocks, calculated fields (braced expressions translated and validated with Crown formulas or preserved with warnings), payment, matrix and ranking blocks; `QUESTION_GROUP` blocks group related blocks sharing `questionGroupUuid`, unknown block types become text with warnings, conditional logic/settings/raw blocks are preserved under `extensions.tally`, and NPS blocks register `extensions.survey.nps`. Fillout form JSON (`fillout`, `{data/form:...}` envelopes, `steps`/`pages`/flat `elements`) maps ShortAnswer/LongAnswer/Email/PhoneNumber/Website/Number/Date/DateTime/Time, MultipleChoice/Dropdown/Checkboxes/Checkbox/YesNo, StarRating/OpinionScale/Slider/NPS, FileUpload (image-only accepts become image fields), Signature, Address, Map, Matrix, Ranking, Payment/Product, Calculation and static elements, with step/page sections, validation/options, logic/settings/calculation metadata preserved with warnings and unknown elements converted to text with raw payloads; NPS elements register `extensions.survey.nps`. Cognito Forms JSON (`cognitoforms`, PascalCase or camelCase, `Fields` or `Sections`/`Pages`) maps Text/Textarea/Email/Phone/Website/Number/Date/Time/DateTime, Choice/Dropdown/Checkboxes/Checkbox/YesNo, Rating/Scale/NPS, FileUpload/Signature/Address/Name/Image/Map, Calculation, Content/HTML, Matrix/Table/Likert, Ranking, Payment/Product/Donation, Section/Page groups and RepeatingSection repeaters (min/max items), with options, validation, required/defaults, confirmation message/submit label, and visibility/rules/calculations/settings preserved in extensions with warnings; unknown field types become text with raw payloads, and NPS fields register `extensions.survey.nps`. ServiceNow catalog item JSON (`servicenow`, REST `{result:...}`/`{catalogItem:...}` envelopes and `variables`/`item_option_new`) maps `sys_id`/title/description, variable ordering, text/textarea/email/phone/url/number/date/datetime/time, multiple choice/select box/multi-select/checkbox/attachment/signature/password/rating/numeric scale, label/break blocks and `container_start`/`container_end` groups; reference variables become select/text with preserved reference metadata and warnings, `ip_address`/future types are approximated/preserved, and client scripts, UI policies, approvals and workflow references are preserved under `extensions.servicenow` with warnings. Flow Designer JSON exports (`actions`/`trigger`/`stages`) are preserved as metadata with an explanatory static block and flow/script warnings. Salesforce Screen Flow JSON (`salesforce`, `screens` + `start`/`variables`/`formulas`/`decisions`/`assignments`/`actionCalls`/`recordUpdates`/`loops`) maps screen fields from `fieldType`/`dataType` (InputField/String/Email/Phone/Number/Date/DateTime, LargeTextArea, Dropdown, RadioButton, MultiSelectCheckboxes, Checkbox, FileUpload, Signature, Rating, Slider/Scale, Matrix, Address, Lookup/TypeAhead, DisplayText, NPS and future/unmapped types), options/choice references, validation and visibility rules; start triggers, variables, formulas, decisions, assignments, loops, action calls, record updates/creates/deletes/lookups, subflows and scripts are preserved with warnings. Salesforce OmniStudio OmniScript JSON (`elements`/`omniProcessElements`, PascalCase/camelCase) maps Step sections, Block groups, Text/Text Area/Email/Telephone/URL/Number/Currency/Date/Date-Time/Time, Single Select/Multi Select/Dropdown/Radio/Checkbox/Yes-No, Range/Rating/NPS, File/Image/Signature/Address/Map/Ranking/Matrix/Payment, static content, approximate Lookup/Type-Ahead fields, Approval steps (preserved static + warning) and Set Values/Remote Action/Data Mapper/Integration Procedure/Aggregate/Formula/Calculation logic elements (hidden calculated fields + preserved raw metadata/warnings); root script/custom JavaScript and approval configuration are preserved without execution. NPS fields from both Salesforce kinds register `extensions.survey.nps`. FormAssembly (`formassembly`) accepts its XML form export (`<form version=\"3\">` pages/fields/options, or JSON objects with `xml_data`/`formXml`) and JSON form exports (`formAssembly: true`/`form_id` + `fields`/`pages`); it maps XML pages to sections and text/textarea/email/phone/URL/number/date/datetime/time, select/radio/checkboxes/checkbox/yes-no, rating/scale/NPS, file upload validation, signature, address, name (first/last group), matrix, payment/credit-card (mapped to host payment field with warning), calculated fields (preserved formula metadata), hidden/honeypot fields and static HTML content; conditional logic, prefill mappings, connector mappings and raw XML/JSON are preserved under `extensions.formassembly` with warnings, unknown types become text with raw payloads and NPS fields register `extensions.survey.nps`. Formstack (`formstack`) accepts Formstack API v2 form/field JSON (including `{data/form:...}` envelopes, `submit_button_title`/`use_ssl`/field attributes for detection): `section` fields split sections (heading/text as section title/description); maps text/textarea/email/phone/URL/number (with `use_slider` as range), date/datetime (respecting `show_time: false` as date), select/radio/checkbox/singlecheckbox/yes-no, matrix from newline `rowchoices`/`columnchoices`, file upload with `types`/max size/multiple, signature, address, name (prefix/first/middle/last/suffix group), product/creditcard/payment, richtext/description/static HTML, embed (raw code preserved and never executed; safe static placeholder + warning), calculated and hidden fields; option_other maps to allowOther, option_rand maps to `extensions.survey.randomisation` with a warning, matrix row randomisation and conditionals are preserved with warnings, unknown types become text with raw payloads, form notifications/confirmations/integrations/permissions/theme are preserved in `extensions.formstack`, and submit/success text maps to submission labels/messages. Jira Service Management (`jiraservicemanagement`) accepts request-type JSON (`requestTypeId`/`requestTypeName` with a `fields` array or fieldId map) and ProForma form JSON (`form.sections`/`fields` or flat fields); maps Jira field types and customfield schemas to text, textarea, select, checkboxes, radio, number, date/datetime/time, file upload, signature, email/phone/URL and static content, with options from `validValues`/`options`, required/metadata, defaults and validation; reference/system/unknown fields are mapped with warnings (user pickers/labels/system fields to select/text, cascading select, unknown field types to text with raw payloads); workflow/automations, approvals, portal/request-type settings and raw fields are preserved under `extensions.jiraservicemanagement` with warnings. Dynamics 365 Customer Voice (`dynamicscustomervoice`) accepts Dataverse-style `msfp_*` exports and authored JSON with `customerVoice`/`dynamicsCustomerVoice` markers, flat `questions` or `pages`/`sections`; maps Text (short/long/restriction number/email/URL/phone), Choice (single radio/select, dropdown, multiple answers checkboxes), Rating (levels/symbol/labels with smiley approximated to numeric), Date, Ranking, Likert/Matrix, File upload (files/size/types), NPS (0-10 range registered in `extensions.survey.nps`), number/email/URL/time/boolean/address/static/image and future/unmapped types; branching/logic, distribution/branding/personalization/variables/settings and scoring are preserved under `extensions.dynamicscustomervoice` with warnings. LimeSurvey `.lss` XML (`limesurvey`) uses a tolerant XML reader to import surveys/language settings, groups to sections and the questions/answers/subquestions/question_attributes/conditions tables, mapping short/long text, numeric, date, list radio/dropdown/list-with-comment, multiple choice/with-comments, yes/no, gender, ranking, arrays/matrices (including dual-scale), multi-part K/Q groups, display text, equation, file upload and signature types; `mandatory` maps to required, relevance and simple condition rows translate to Crown `visibleWhen` (`Q1 == 'Y'`, `.NAOK`, `!is_empty`, `and`/`or`, comparisons) with untranslatable logic preserved; assessments, quotas, welcome/end texts, extra languages and auxiliary attributes are preserved with warnings. XLSForm (`xlsform`) accepts `.xlsx` workbook bytes (reads workbook/relationships/shared strings/worksheet rows), JSON `{survey, choices, settings}` sheets, and ODK XForm XML (`<h:html>/<h:model>/<h:body>`); it maps groups/repeats (children, fixed repeat_count to min/max items), common ODK types (`text`, `integer`/`decimal`, `date`/`time`/`dateTime`, `select_one`/`select_multiple`/`rank`, `image`/`file`/`audio`/`video`, `geopoint`/`geotrace`/`geoshape`, `note`, `calculate`, `range`, barcode/future types), choices with extra columns, required/relevant/constraint/constraint_message/calculation/read_only/default expressions via an XPath-to-Crown subset translator ( `${field}` and `/data/...` refs, `selected()` → `contains()`, comparisons, boolean operators; unsupported functions such as `instance()`/`pulldata()` are preserved with `xlsform-expression-untranslated` warnings and raw rows under `extensions.xlsform`). Translations, choice filters, dynamic repeat counts, missing choices and unsupported ODK types emit deterministic issues; ODK XForm XML additionally preserves bind-only calculated fields as hidden `calculated` fields, item sets, unsupported controls and bind attributes in extensions. Round-trip tests convert imported XLSForm/XForm forms through `exportToJsonForms`/`convertToForm`. **ODK/XLSForm export:** `exportToXlsForm`/`exportToXlsFormWithIssues` produce `{survey, choices, settings}` sheets, `exportToXlsFormXlsx` writes real `.xlsx` bytes (survey/choices/settings with shared strings), and `exportToXFormXml`/`exportToXFormXmlWithIssues` produce ODK XForm XML with instance/binds/body controls, groups/repeats, choices/items, uploads, ranges, constraints/custom messages and bind-only calculations; Crown expressions are rewritten to XPath (`${field}` or `/data/path`, `==`→`=`, `contains`→`selected`, `empty`/`notEmpty`, boolean operators). Lossy mappings emit issues (multi-section forms exported as top-level groups/flattened for XForm, signature exported as image/upload, non-equal repeat bounds, unsupported field types). `exportToJsonForms(form)` produces JSON Schema + a simple UI schema for the common subset. The designer's Import JSON action uses `parseImportedTreeWithIssues` so any recognised export becomes an editable designer tree with its conversion issues surfaced.
- **CMS and long-tail importers (P2-5 partial):** Drupal Webform config YAML (`drupalwebform`, also accepted as a parsed object) and jQuery formBuilder/formRender JSON (`jqueryformbuilder`, `{ formData: [...] }` wrapper or raw field array) are supported. Drupal conversion parses the top-level YAML config and `elements` as either a YAML block scalar or mapping: top-level container/fieldset/details/section elements become sections and nested containers become `group` fields; fields map common Drupal element types (`textfield`, `email`, `tel`, `textarea`, `number`/`integer`/`decimal`/`float`, `range`, `url`, `password`, `date`, `datetime`/`datelist`, `time`/`webform_time`, `select`/`webform_select_other`, `radios`/`webform_radios_other`, `checkboxes`/`webform_checkboxes_other`, `checkbox`/`toggle`/`switch`/`webform_terms_of_service`, `hidden`/`value`, file/image element types, `signature`, `address`, `rating`/`webform_rating`, `geolocation`/`webform_map`, `webform_rich_text`, `markup`/`processed_text`/`webform_message`/`webform_more`, `item`, `heading`, and computed Twig elements preserved as hidden fields) with `#title`, `#description`/`#help`, `#placeholder`, `#field_prefix`/`#field_suffix`, `#required`, `#readonly`/`#disabled`, `#default_value`/hidden `#value`, `#minlength`/`#maxlength`/`#min`/`#max`/`#pattern` validation, `#options` (including placeholder empty option, nested option groups flattened with group metadata and a warning), `#multiple`, `*_other` allow-other, file upload validator extensions, date/time format hints and `webform_actions` submit labels. A simple `#states` subset (`visible`/`invisible`/`required` with `value`, `checked`, `filled`, `empty` and negations) translates to Crown `visibleWhen`/`requiredWhen` in a second pass once all field keys are known; untranslatable states and custom `#validate`/`#element_validate` rules are preserved in `extensions.drupalWebform` with warnings. Webform confirmation settings map to `submission.message`/`confirmationPage.body`/`redirectUrl`; handlers, access rules, category, settings and raw config are preserved with warnings; `webform_custom_composite` maps to a repeater and unsupported widgets become `unknown` fields with warnings. jQuery formBuilder maps headers, paragraphs, text/textarea/email/tel/url/password/color/number/range/date/datetime/time/select/radio-group/checkbox-group/checkbox/file/hidden/autocomplete/button/unknown types, choice `values` arrays or objects (including optgroup flattening with warnings), selected defaults, `other`/`otherLabel` allow-other, multiple/accept/min/max/step/rows/required/maxlength/placeholder/description, and preserves unknown widgets, button/autocomplete/colour metadata and raw items in `extensions.formBuilder` with warnings. Designer import accepts `.yml`/`.yaml` files alongside JSON/XML/XLSX and decodes text formats before format detection. Corpus fixtures `corpus/vendor/drupal/webform/street-works-permit.yml` and `corpus/vendor/jquery-form-builder/contact-us.json` are converted by `pnpm form:build` into `corpus/converted/drupal/` and `corpus/converted/jquery-form-builder/` and listed in the manifest. Tests: `packages/core/test/cms-importers.test.ts` and `packages/designer/test/import-export.test.ts`.
- **Formidable Forms JSON importer (P2-5 partial):** `formidableforms` accepts Formidable REST API v2 form+fields JSON shapes: `{ form, fields }` wrappers, single form records with embedded `fields` arrays/keyed maps, REST keyed forms maps (`{ "<form_key>": { ... } }`), `forms` arrays/maps (first form with `formidableforms-multiple-forms` warning) and keyed fields objects. Fields are ordered by `field_order`, use `field_key`/`id` for stable keys, `name` as label and `description`/`field_options.description` as hint; maps text/textarea/email/phone/url/website/password/number/quantity/total/numeric/range/slider/date/time/datetime/select/dropdown/radio/checkbox/single_checkbox/toggle/hidden/html/divider/heading/section/file/upload/image/signature/address/rating/star/geolocation/map/rich_text/payment/product/credit_card/repeater/name/search/autocomplete/color and unknown types; maps `options` arrays/objects (blank placeholder option stripped), selected defaults, `field_options.other`/`other_label` allow-other, multiple selects/files, `placeholder`, `blank` required message, `read_only`/`admin_only`, `rows`/`size`, validation (`maxlength`/`max` lengths, `minnum`/`maxnum`/`min`/`max`, `step`, `pattern`, `invalid`), date/time formats, file `ftypes`/accept/size, range/rating configs, address subfields, and payment sandbox fields with `formidableforms-payment-approximated`. Conditional logic (`hide_field` controlling IDs/keys, `hide_field_cond` `==`/`!=`/`>`/`<`/`>=`/`<=`/`LIKE`/`not LIKE`/`empty`/`not empty`, `hide_opt`, `any_all`/`hide_field_logic`, `show_hide`) is translated in a second pass after all field keys are known; compound logic with unresolved references is preserved with `formidableforms-conditional-preserved`. Form options map `submit_value`/`success_action`/`success_msg`/`success_url` to submission continue label, message/confirmation body and redirect URL; calculations/`use_calc`/`dyn_default_value`, unique, confirmation fields, lookups (`form_select`/`autopopulate_value`/`watch_lookup`), repeat metadata, post/taxonomy fields, admin-only, CAPTCHA skipping, repeater/embed approximation, colour/autocomplete/composite approximations, actions and unsupported fields emit deterministic `formidableforms-*` warnings and preserve raw data under `extensions.formidableForms` (form) / field `extensions.formidableForms` (field). Authored corpus fixture `corpus/vendor/formidable-forms/street-works-enquiry.json` is converted into `corpus/converted/formidable-forms/`, listed in `sources.json` and included in the generated compatibility reports; tests are in `packages/core/test/cms-importers.test.ts` (3 Formidable tests) and `packages/designer/test/import-export.test.ts`. Remaining after the Formidable slice were Orbeon Forms and Typebot.
- **Orbeon Forms XForms XML importer (P2-5 partial):** `orbeonforms` detects and imports Orbeon Forms Form Builder/Form Runner XHTML/XML exports (`xh:html` with `xf:model`, `fr-form-instance`/`fr-form-metadata`/`fr-form-resources`, `xh:body`/`fr:view`/`fr:body`/`fr:section` or `fr:...`/`xf:...` markers). It reads metadata (form-name/application-name/title/description/wizard settings), resource packs per language (selecting the metadata/en language, warning `orbeonforms-translations-preserved` and preserving every language when more than one exists), bind definitions (`fr-form-binds` and nested `xf:bind`s with `name`/`ref`/`type`/`required`/`relevant`/`readonly`/`constraint`/`calculate`/`format`/`appearance`), main-instance defaults, and body controls: `fr:section` top-level sections and nested sections as `group` fields; `fr:grid`/`fr:c`/`xh:tr`/`xh:td`/`xf:group` containers; `xf:input` (XSD/XForms string/email/phone/url/password/integer/decimal/double/float/date/dateTime/time/boolean/anyURI/base64Binary types and hidden/email/phone/url/password appearances), `xf:textarea`, `fr:tinymce`/rich-text as richText, `xf:select1` (dropdown appearance -> select, otherwise radio), `xf:select` -> checkboxes, `fr:yesno-input` -> radio/select/checkbox with Yes/No choices, `xf:upload` -> file/image (multiple appearance), `fr:explanation` -> sanitised HTML content, `xf:output` -> read-only text with warning, `fr:repeat`/`xf:repeat` -> repeaters with child controls, `fr:datatable` -> repeater with approximation warning, `xf:trigger` skipped with warning, and unknown `fr:`/`xf:` controls preserved as unknown fields with warnings. Choices come from resource `<item><label/><value/></item>` entries or inline `xf:item` elements; unresolvable dynamic itemsets emit `orbeonforms-dynamic-options-preserved` and keep the control. A conservative XPath-to-Crown translator converts bind `relevant`/`required`/`readonly`/`constraint`/`calculate` expressions (`$field`, `.`, `true()`/`false()`, `and`/`or`, `not()`, comparisons, `contains`, `starts-with`, `ends-with`, `string-length`, `matches`, `empty`, `exists`, `normalize-space`, lower/upper, abs/round/floor/ceiling, arithmetic) in a second pass once all field keys are known; required `true()` maps to `required`, relevant to `visibleWhen`, required/readonly expressions to `requiredWhen`/`readOnlyWhen`, constraint to `validation.custom` with alert custom message, and simple calculate expressions to `calculated` fields. Untranslatable expressions emit `orbeonforms-relevant-preserved`/`orbeonforms-expression-preserved`/`orbeonforms-calculation-preserved`; bind-only data is preserved as hidden/stored or calculated fields (`orbeonforms-bind-only-preserved`). Raw metadata, resources, bindings, instance defaults and the complete original XML are stored under `metadata.extensions.orbeonForms`; field raw bind/control metadata is under `extensions.orbeonForms`. Authored corpus fixture `corpus/vendor/orbeon-forms/street-works-permit.xhtml` (20 fields, 4 translated formulas, 4 warnings) is converted into `corpus/converted/orbeon-forms/`, listed in `sources.json` and included in generated compatibility reports; designer import accepts `.xhtml` files; tests in `packages/core/test/cms-importers.test.ts` (3 Orbeon tests) and `packages/designer/test/import-export.test.ts`. This completes the named P2-5 CMS/long-tail importers (Formidable Forms, Orbeon Forms and Typebot; later watchlist products remain P3/P4).
- **Typebot JSON importer (P2-5):** `typebot` detects Typebot v5/v6/v7 exports (direct or `{ typebot }` wrapped) from `groups[].blocks[]` with Typebot markers/blocks. Parses start events, groups, blocks, edges (top-level or per-group), ordered groups via start-event and edge traversal (BFS with original-order fallback), variables, theme and settings. Maps each group to a section in graph order and builds a linear `form` flow stage chain (one stage per section plus a final confirmation stage) with the full graph preserved. Maps conversational blocks: `start` (skipped), `text` bubbles to HTML content fields using plainText (escaped) or html/richText, image/video/embed/audio bubbles to safe link/placeholder HTML with `typebot-media-preserved`; text/email/phone/url/number/date/time inputs with variable-based keys, humanised labels, placeholder/required/default variable values, inputMode/isLong mappings, number min/max validation, date/time format/hasTime/range handling and attachment/audio preservation; `rating input` to rating fields (length/startsAt/customIcon/labels preserved); `payment input` to sandbox payment fields with warning; `file input` to file/image with multiple/accept/validation/capture/visibility metadata; `choice input` to radio/checkboxes with item values/ids and dynamic/display-condition warnings; `picture choice input` and `cards` to radio/checkboxes with image/description/card metadata and approximation warnings. Branching/condition/AB test/Jump/Return graphs are detected and mapped to a linear stage order with `typebot-branching-preserved`; `Condition`, `Set variable`, `Redirect`, `Code` (never executed), `Webhook`/HTTP request and other integration/wait/logic blocks are preserved in `metadata.extensions.typebot` with specific warnings, and unknown block types emit `typebot-block-unsupported`. Block summary, ordered group ids, complete raw root/groups/edges/events/variables/theme/settings are preserved under `extensions.typebot`; field raw block/options/variable metadata under `extensions.typebot` on each field. Authored corpus fixture `corpus/vendor/typebot/street-works-chatbot.json` (19 fields, 4 stages, 12 warnings) is converted into `corpus/converted/typebot/`, listed in `sources.json` and included in generated compatibility reports; tests in `packages/core/test/cms-importers.test.ts` (3 Typebot tests) and `packages/designer/test/import-export.test.ts`; docs updated in `docs/form-format.md`, `corpus/vendor/README.md`, `docs/designer.md`, `docs/user-guide/01-designing-forms.md`, `docs/user-guide/feature-matrix.md`, README and ROADMAP.
- **Contact Form 7 template importer (P3 long-tail):** `contactform7` detects WPCF7 shortcode templates (text or `{ content, title? }` objects) without executing WordPress/PHP; maps `text`/`email`/`url`/`tel`/`number`/`range`/`date`/`textarea`/`select`/`checkbox`/`radio`/`acceptance`/`file`/`hidden` shortcodes (required `*`, `autocomplete:`, `placeholder`, `limit:`, `multiple`, `readonly` flags), quoted/piped choice values, `<label>` and heading/name label fallbacks, and preserves original template + shortcodes in `metadata.extensions.contactform7` / field extensions with issues for quiz, reCAPTCHA, dynamic hidden defaults, option flags and unknown shortcodes (preserved as unknown fields).
- **HubSpot Forms JSON importer (P3 long-tail):** `hubspotforms` detects Forms API v3 `fieldGroups[].fields[]` definitions (direct, `{ form }` wrapped or flat `fields[]`); maps field groups to sections and text/textarea/email/phonenumber/number/url/date/dropdown/radio/checkboxes/booleancheckbox/consent/file/hidden/calculation field types, required/placeholder/description/hint/default values and displayOrder-sorted options; preserves validation/calculation/portal/configuration/legal-consent metadata in extensions with warnings for mapped/unknown types and skipped empty groups.
- **Accessible map and WYSIWYG rich-text fields:** `map` fields accept `field.map = { center?: { lat, lng }, zoom?: 1-20, height?: 160-600, step?: degrees, geocodeLabel?: string }` (helpers `fieldMapConfig`, `parseMapCoordinates`, `formatMapCoordinates`; values stay `"latitude, longitude"` strings). `FormRenderer` and `ServerFormRenderer` render a native dependency-free `MapFieldControl`: an SVG coordinate picker with arrow-key movement (Shift = 10x step, Home resets), pointer click placement, an accessible live status region, **Use my location** geolocation with an explained fallback, a labelled address/postcode search that uses the optional `geocode` renderer prop (`FormGeocodeAdapter = (query) => Promise<{ lat, lng, label? }[]>`) and a fallback message when no adapter, no result or a rejected request occurs, plus the always-available labelled **Latitude, longitude** text input. Authoritative field views include the resolved `map` config. Achieve `mapSingle`/`mapMultiple` conversion populates `field.map` from `initialViewCentre`/`initialZoom`/`height` and preserves `mapTileService` metadata. `richText` fields accept `field.richText = { editor?: "plain" | "wysiwyg", toolbar?: ["bold","italic","underline","bulletList","numberList","clear"], maxLength?, sanitize? }` (helper `fieldRichTextConfig`). `plain` keeps the existing textarea; `wysiwyg` renders `RichTextControl` with an accessible `role="toolbar"` formatting toolbar, a `contentEditable` `role="textbox"` value stored as sanitised HTML (`sanitizeFormHtml`, scripts/handlers stripped), a live sanitised preview, plain-text-only paste handling, optional plain-text `maxLength` enforcement with an accessible error and read-only support; plain-text values are escaped and newlines preserved on first render. Service Designer `richText` fields with `richMode` `html`/`full`/`rich` opt into WYSIWYG. Authoritative field views include the resolved `richText` config. Tests: `packages/renderer/test/presentation-fields.test.tsx`.
- **Printable summary templates:** `packages/core/src/form/documents.ts` adds configurable summary templates under `form.metadata.extensions.pdfSummary` (or `extensions.documents.summaryPdf`): `{ title?, subtitle?, intro?, footer?, showFormTitle?, includeReference?, includeSubmittedAt?, includeEvidenceHash?, dateFormat?: "iso"|"uk", fields?: Array<string | { key, label?, format?: "text"|"date"|"yesno"|"map"|"html"|"number" }>, excludeFields?: string[], sections?: Array<{ heading, text?, fields? }>, groupBySection?, includeBlank?, stripHtml? }`. Placeholders `{{formTitle}}`, `{{reference}}`, `{{submittedAt}}`, `{{date}}`, `{{year}}`, `{{payloadHash}}` and `{{field:key}}` interpolate into title/subtitle/intro/footer/section text. `getPdfSummaryTemplate(definition)`, `buildCrownPdfSummary(input)` and `buildSubmissionSummaryHtml(input)` share one model: default layout remains `"<formTitle> - submission summary"` with Form/Reference/Submitted lines, template-selected ordered fields (with label overrides and date/yes-no/map/HTML formats), `groupBySection` headings from `SubmissionDocumentRow.section`, explicit ordered `sections` (with optional intro text, unassigned rows appended), `includeBlank` `(blank)` rows, footer/evidence-hash rules and `stripHtml` conversion of rich-text HTML to readable text (scripts/styles removed, lists to `- ` lines). `htmlToSummaryText` exposes the safe HTML-to-text conversion. `buildSubmissionSummaryHtml` escapes every title/meta/row/footer value, renders `<h1>`/`<h2>`/`<dl>` rows and includes `@media print` styling; tests in `packages/core/test/documents-templates.test.ts`.
- **Payments, documents and e-signature foundations:** `packages/core/src/form/payment.ts` defines the payment adapter contract, minor-unit/currency helpers, field value parsing/building, payment field config/`amountExpression` resolution, HMAC verification and built-in `sandbox`, `govuk-pay`, `stripe` and `gocardless` adapters. `packages/core/src/form/documents.ts` generates dependency-free PDF 1.4 documents and printable submission summaries, including configurable `pdfSummary` templates for PDF and printable HTML (placeholders, selected/formatted fields, sections, exclusions and evidence-hash/footer options). Host payment routes, session-scoped field checkout intents, public/embed hosted-checkout UI wiring in `ServerFormRenderer`, SQLite intent/event storage, webhook verification/de-duplication, refunds, PDF downloads and SHA-256 signature evidence are documented in [host.md](host.md#payments-documents-and-e-signature-evidence).

## Reverse export

- `exportToAchieveTree(form)` - Service Designer tree (with non-enumerable
  `tree.issues`); `exportToAchieveTreeWithIssues(form)` returns
  `{ tree, issues }`. Unsupported Crown-only constructs are reported instead of
  writing invalid Service Designer syntax.
- `exportToPowerPages(form, { schema: "classic" | "modern" })` - returns
  `{ files, issues, schema }` with deterministic ids. `classic` writes `adx_*`
  keys for the standard data model; `modern` writes flat unprefixed keys with
  `id`/`name` for the enhanced-data-model layout. Basic forms become
  `.basicform.yml`, `.basicform.basicformmetadata.yml` and `entity-schema.json`;
  multistep flows become `.advancedform.yml`, per-step `.advancedformstep.yml`
  and metadata files, plus the schema. `exportToPowerPagesZip` wraps the
  package in a ZIP. Both shapes are accepted again by the Power Pages converter.
- `exportToGoss(form, { pretty? })` - returns `{ xml, issues }`;
  `exportToGossXml(form, options)` returns the GOSS iCM XML string
  (`<icm><form><description><data><![CDATA[JSON]]>`). Pages, native field
  typenames, validation properties, choices, simple visibility handlers,
  calculated-field assignments and submission actions are written in the
  subset accepted again by the GOSS converter.
- `exportToJaduFiles(form, { shape?: "builder" })` - returns
  `{ files, issues }` for the builder-shape Jadu package (`form.json`,
  `structure/pages.json`, page templates, `structure/branching.json`,
  `actions/rules/*.json`, `actions/templates/*.json` and `misc/logics/*.json`
  where applicable); `exportToJaduZip(form, options)` returns ZIP bytes.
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

## Sample library and evidence

`pnpm form:build` converts everything under `corpus/` and writes JSON
examples plus `corpus/converted/manifest.json`. Current totals: **33 forms**
(17 Service Designer, 2 GOSS iCM, 4 Jadu XFP, 5 Power Pages, 1 Drupal Webform,
1 jQuery formBuilder, 1 Formidable Forms, 1 Orbeon Forms, 1 Typebot),
**118 sections**, **3,234 fields** (2,504 input fields), **1,165 Crown
Expression formulas**, **144 flow stages**, **72 actions**, **0 formula
compilation errors** and **118 conversion issues**. Every formula compiles and
every converted form is instantiated, validated and rendered in tests.

Source examples include:

- 17 real public Service Designer definitions (two live-retrieval samples plus
  saved definitions);
- 2 real GOSS iCM XML exports from West Berkshire Council;
- 4 Jadu packages: 3 real exports from the CC BY-SA 4.0
  [Jadu Library](https://github.com/jadu/Library) (Basic Complaints, Antisocial
  Behaviour Nuisance Report and Coronavirus business grant) plus the generated
  Blue Badge builder sample;
- 5 Power Pages forms: 3 from the real MIT-licensed starter-portal ALM sample
  and 2 from an authored metadata/entity-schema example;
- 1 authored Drupal Webform config YAML fixture (`corpus/vendor/drupal/webform/street-works-permit.yml`);
- 1 authored jQuery formBuilder JSON fixture (`corpus/vendor/jquery-form-builder/contact-us.json`);
- 1 authored Formidable Forms JSON fixture (`corpus/vendor/formidable-forms/street-works-enquiry.json`);
- 1 authored Orbeon Forms XForms XHTML fixture (`corpus/vendor/orbeon-forms/street-works-permit.xhtml`);
- 1 authored Typebot JSON fixture (`corpus/vendor/typebot/street-works-chatbot.json`).

Provenance and licences are recorded in `corpus/vendor/sources.json`,
`corpus/README.md` and `corpus/vendor/README.md`.

## Confirmation page templates and optional white-label rendering

`submission.confirmationPage` (or `metadata.extensions.confirmationPage`)
customises the post-submission screen without changing the GDS default when
omitted. Available keys: `title` (default `Application complete`),
`referenceLabel` (default `Your reference number`), `showReference`,
`panelStyle` (`confirmation` default, `plain` or `none`), `message`, `body`,
`sections[]` (`{ heading?, content?, items? }`), `nextSteps[]`,
`nextStepsHeading`, `actions[]` (`{ label, href?, action?: "link" |
"backToStart", appearance?: "primary" | "secondary" | "link" }`),
`showSubmittedAt`, `submittedAtLabel`, `showCaseDetails` (default `true`),
and `footer`. Text fields support placeholders `{{0}}`/`{{reference}}`/
`#HIDDENUNQFORMREFNO#`, `{{1}}`/`{{formTitle}}`, `{{5}}`/`{{date}}`,
`{{year}}`, `{{submittedAt}}`, `{{caseReference}}`, `{{caseStatus}}`,
`{{caseStatusUrl}}` and `{{field:key}}`; `body`/section content accept safe
HTML sanitised by the renderer. Link actions allow relative, `http(s)`,
`mailto:` and `#` URLs only (`isSafeConfirmationHref`); unsafe targets are
dropped. `resolveConfirmationPage` in `@crownforms/core` resolves defaults,
the form message and server/result message (deduplicated; server-first for
`ServerFormRenderer`), plus host case reference/status link. Both
`FormRenderer` and `ServerFormRenderer` render the shared `ConfirmationPage`
component, and `toPublicFormDefinition` includes the template so authoritative
sessions receive it.

Themes may set `tokens.appearance.rendererStyle` to `"gds"` (default) or
`"white-label"`; renderers also accept a `rendererStyle` prop and the
package exports `WhiteLabelFormRenderer`, `WhiteLabelServerFormRenderer`,
`WhiteLabelPage` and `ConfirmationPage`. White-label rendering uses the
neutral `.cf-wl` shell (header/main/footer from theme tokens, logo,
organisation/service names and footer text, optional skip link) and
token-driven control styles instead of GOV.UK chrome, while the GDS path is
unchanged. `renderThemeCss` always scopes white-label CSS to `.cf-wl`.

## Known limitations and boundaries

- **JavaScript execution:** no vendor JavaScript is ever executed. GOSS, Power
  Pages and Service Designer scripts are parsed with Acorn and mapped to
  `FormApi` script plans; only the mapped subset runs automatically via the
  plan interpreter. Unmapped statements, arbitrary custom scripts, DOM/timers,
  SDK calls without a common engine operation and complex JavaScript remain
  inert metadata with warnings exposed through
  `collectFormImplementationWarnings`. Power Pages external navigation uses an
  optional host provider; server logic, plug-ins, Web API/Dataverse writes and
  plug-ins remain host concerns.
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
  lookup adapter; no external service is called by the runtime. The default host
  catalogs static (`rows`), read-only SQLite (`SELECT`/`WITH` with `:name`
  bindings) and SSRF-safe HTTP JSON sources in its `lookup_sources` table, maps
  legacy Service Designer lookup IDs as aliases, and caches/timeouts HTTP lookups.
- **Actions:** message/redirect/email/webhook/database/integration actions are
  declarative payload data; the host performs them. The default host catalogs
  SMTP email, HTTP and synchronous submit connectors in its `action_connectors`
  table (with `env:VAR` secrets and outbound URL validation) and provides
  dry-run previews, outbox visibility/retries and submit-phase response mapping.
  The standalone runtime and renderer still only emit the actions to the host.
- **Reverse export:** Service Designer, Power Pages (classic or modern), GOSS XML
  and Jadu builder-shape packages/ZIPs are implemented for their documented
  subsets. Some source-specific flow steps, platform integrations and
  non-field metadata do not round-trip and are reported in export issues.
- **Expression coverage:** the documented Service Designer operators, date/string/
  formatting functions, date arithmetic and date-diff units are built into
  Crown Expression, together with Crown extensions for maths (powers, roots,
  logarithms, median/mode/product/percentage), text utilities (padding,
  indexing, extraction, escaping, slugs, base64/URL), date helpers (start/end
  of periods, business days, comparisons, age) and logic/types (`switch`,
  `ifError`, `default`, `between`, type checks). The runtime-only Service Designer
  helpers (`coords`, `hidden`, `valid`, `invalid`, `isValid`, `isInvalid`) are
  implemented conservatively in the Service Designer engine using host tokens and
  return neutral values when no derived token is supplied; `valid()`/`invalid()`
  are validation-context helpers and need host support in common-format forms.
  See the Service Designer function table in
  [compatibility.md](compatibility.md#service-designer-granicus).
- **Expression language boundaries:** expressions are synchronous and
  side-effect free, so lookups, payments and integrations are not callable from
  a formula. Existing date helpers operate in UTC; zone-aware helpers
  (`formatDateInZone`, `formatTimeInZone`, `timeZoneOffset`) and engine
  `timeZone` provide IANA-aware display and calculations.
  Service Designer array containment coerces values as text while Crown `contains`
  on lists uses exact typed membership; tests document this difference.
  List helpers work on scalar lists and arrays of row objects (subform/repeater
  rows) using dot-separated field paths. Predicate helpers (`filterBy`/`where`,
  `sumWhere`, `countWhere`, `avgWhere`, `minWhere`, `maxWhere`, `firstWhere`,
  `someBy`, `everyBy`, `noneBy`) accept either a predicate operator (`==`, `=`,
  `!=`, `>`, `>=`, `<`, `<=`, `contains`, `icontains`, `matches`, `in`,
  `notin`, `empty`, `notEmpty`) or an equality value as shorthand; strings are
  case-sensitive except `icontains`. Projection, sorting, grouping and
  deduplication helpers (`mapBy`/`pluck`, `sortBy`/`sort`, `distinctBy`,
  `unique`/`distinct`, `groupBy`) and list utilities (`slice`, `first`, `last`,
  `reverse`, `flatten`, `compact`/`removeEmpty`, `append`, `prepend`, `merge`,
  `range`, `indexOfValue`, `lastIndexOfValue`, `join` with optional blank
  dropping) always return new arrays without mutating their inputs. Lambda or
  arrow-function syntax (`filter(x => ...)`, arbitrary `map`/`reduce`) remains
  future work; the `*Where` and `*By` helpers cover the common cases without
  user-defined functions.
- **Expressions and calculation warnings:** `FormRenderer`/`FormEngine` evaluate
  Crown Expression formulas; functions outside the built-in set require host
  functions. `collectFormImplementationWarnings(form)` lists every unknown
  function in section/field/stage/route/action expressions and every unmapped
  vendor script snippet for hosts and tests to surface. The Service Designer engine
  reports invalid display/mandatory/read-only/validation expressions and
  unknown functions as diagnostics instead of failing silently.
- **Host-side follow-ups:** preserving custom flow stages/routes/actions when a
  flow editor or form editor user changes a form's section count is handled by
  the host publish path, and the runtime evaluation of vendor-derived colon
  lookup tokens (for example `{photo:value_label}`) remains a host/adapter
  responsibility even though the tokens round-trip.
- **Designer scope:** the embedded editor opens on a flow editor for
  common-format flow stages, routes, conditions and flow actions (Crown
  Expression), and switches to the Service Designer form editor for sections,
  fields, conditions, choices, lookups and form metadata. Imported Service
  Designer process/stage documents, integrations and server-side scripts still
  require raw definition JSON or source files.
- **Validation evidence:** automated tests and axe accessibility scans are
  extensive but do not replace a manual accessibility audit before live use.
