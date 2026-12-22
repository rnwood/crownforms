# Neutral format, Crown Expression and vendor adapters

CrownForms now has a vendor-neutral canonical model (`crownforms/neutral` v1),
a neutral formula language (Crown Expression), and converters that run on
load/import for AchieveForms, GOSS iCM and Jadu XFP definitions. The existing
AchieveForms runtime and designer remain in place as a compatibility adapter
while neutral authoring moves fully into the UI.

The implementation lives in [`packages/core/src/neutral/`](../packages/core/src/neutral):

| File | Purpose |
| --- | --- |
| `types.ts` | `NeutralForm`, sections, fields, validation, extension metadata and identifier helpers |
| `formula.ts` | Crown Expression lexer, parser, formatter, evaluator and built-in functions |
| `achieve-expression.ts` | Semantic translation of AchieveForms formulas into Crown Expression |
| `achieve.ts` | AchieveForms definition tree → neutral form |
| `goss.ts` / `goss-handler.ts` | GOSS iCM XML export → neutral form, including symbolic translation of JavaScript show/hide handlers |
| `jadu.ts` | Unpacked Jadu XFP package → neutral form |
| `engine.ts` | Framework-neutral `NeutralFormEngine` runtime |
| `index.ts` | `convertToNeutral`, `detectFormFormat`, re-exports |

The renderer package adds `NeutralFormRenderer` (GOV.UK Design System) and the
playground renders converted GOSS/Jadu fixtures at `/?form=neutral:<id>`.

## Neutral form model (`crownforms/neutral` v1)

A neutral form has:

- `format: "crownforms/neutral"` and `version: "1.0"`;
- `id`, `name`, optional `title`/`description`, and `sections[]`;
- optional `submission` (`message`, `continueLabel`, `redirectUrl`, `api`,
  `emailRecipients`, `replyTo`);
- `metadata.source` (vendor, form id/name, version, retrieval time/URL),
  `metadata.tags`, `metadata.conversion[].issues` and vendor `extensions`.

Each section has an `id`, `title`, optional `description`, `visibleWhen`,
`validation`/`validationMessage`, and `fields[]`. Fields have a globally unique
identifier `key` (usable in Crown Expression) and a `type`:

```
text, textarea, number, date, datetime, time, richText,
radio, checkboxes, checkbox, select, file, hidden,
html, static, heading, divider, calculated,
group, repeater, map, button, lookup, unknown
```

Common field properties include `label`, `hint`, `placeholder`, `defaultValue`,
`required`, `requiredWhen`, `requiredMessage`, `readOnly`, `readOnlyWhen`,
`visibleWhen`, `formula` (calculated fields), `summary`, `options`, `multiple`,
`selectLabel`, `content`, `validation`, `layout` and vendor `extensions`.
`group` and `repeater` fields contain nested `children`.

`NeutralFormEngine` is framework-neutral and handles:

- default values (including checkbox/checkbox-list/file/repeater defaults);
- reactive `visibleWhen`, `requiredWhen` and `readOnlyWhen` evaluation in Crown
  Expression, with scoped resolution inside repeater instances;
- validation for required fields, patterns, length, numeric/date bounds,
  selected-option counts, custom formula conditions and uploaded-file
  constraints;
- calculated fields, repeaters (`addRepeaterItem`/`removeRepeaterItem`),
  visible sections, summary rows and submission payloads;
- subscribe/version notifications for React or any other host.

`NeutralFormRenderer` renders the model with GOV.UK Frontend markup and classes:
one-section-per-page wizard steps, error summary and focus management, hints,
error messages, radios, checkboxes, selects, file uploads, repeaters, check
your answers, confirmation panel and optional page chrome.

## Crown Expression

Crown Expression is deliberately independent of AchieveForms conventions.
It is a typed, infix expression language with conventional precedence:

| Level | Operators |
| ---: | --- |
| 5 | `test ? consequent : alternate` (right associative) |
| 10 | `or`, `||` |
| 20 | `and`, `&&` |
| 25 | `not`, `!` |
| 30 | `==`, `!=`, `=`, `<>`, `<`, `<=`, `>`, `>=`, `in`, `not in`, `contains`, `matches` |
| 40 | `+`, `-` |
| 50 | `*`, `/`, `%` |
| 60 | unary `-`, `+` |
| 80 | function calls |
| 90 | literals, identifiers, lists, `( … )` |

Syntax and semantics:

- Literals: strings in single or double quotes with `\\`, `\'`, `\"`, `\n`
  and `\t` escapes; numbers; `true`, `false`, `null`; lists `[1, 2, 3]`.
- Identifiers are case-sensitive dotted paths such as `contact` or
  `landlord.postcode`. Keywords (`and`, `or`, `not`, `in`, `contains`,
  `matches`, `true`, `false`, `null`) are case-insensitive.
- Equality `==` / `!=` is typed and predictable: `1 == '1'` is `false`.
  `=` and `<>` are accepted as spelling aliases. Use `text()`, `number()` and
  `boolean()` for explicit casts.
- `and`/`or` follow conventional precedence (`and` binds tighter than `or`).
- Relational comparisons use numeric comparison when both operands are
  numeric, then date/timestamp comparison, otherwise string comparison.
- `in` / `not in` accept a list (`status in ['open', 'pending']`) or a
  comma-separated string. `contains` is case-sensitive infix containment;
  `matches` tests a regular expression.
- Truthiness: `false`, `null`, `undefined`, `0`, `NaN`, whitespace-only
  strings and empty arrays are falsey.
- Built-ins: `if`, `coalesce`, `empty`, `notEmpty`, `length`, `count`,
  `text`/`string`, `number`, `boolean`, `upper`, `lower`, `trim`, `ucfirst`,
  `substr`, `substring`, `replace`, `replaceAll`, `contains(text, needle, ignoreCase?)`,
  `startsWith`, `endsWith`, `matches(text, pattern)`, `add` (numeric add with
  text fallback), `sum`/`total`, `avg`, `min`, `max`, `round`, `floor`, `ceil`,
  `abs`, `concat`, `join`, `today`, `now`, `formatDate`/`dateFormat`,
  `dateDiff`, `dayName`, `token`, `display`, `label`.
- Hosts can supply extra functions, tokens and display/label resolvers in the
  evaluation context. `if` is lazy, so an unused branch is not evaluated.
- `compileCrownFormula(source)` returns `{ ast, identifiers, functions, error }`;
  syntax errors are `CrownFormulaError` with a source position. The formatter
  emits canonical source, adding parentheses whenever precedence or
  associativity requires them.

## Converters

All converters return `{ form, sourceFormat, issues }`. Issues are
`warning`/`error` records with a stable `code`, message and path; they are also
copied to `form.metadata.conversion` when a form is saved.

### AchieveForms → neutral

`convertToNeutral(achieveTree)` converts root forms and recursively expands
referenced subforms into `group`/`repeater` fields. Vendor field types map to
neutral types (`upload → file`, `staticText → static`, `line → divider`,
`mapSingle`/`mapMultiple → map`, `autoLookup → lookup`, single-choice
`checkbox → checkbox`, multi-choice checkbox → `checkboxes`, etc.).
`listOfValues` becomes `options`, mandatory/read-only/display conditions become
neutral expressions, validation props map to `validation`, layout hints are
kept where meaningful, and unresolved lookup-backed choice sets are reported
as `achieve-dynamic-choices` warnings while lookup details are preserved.

Expression translation is semantic rather than textual:

- AchieveForms gives `and` and `or` the same precedence; the AST is translated
  with explicit grouping so Crown's conventional precedence produces the same
  evaluation.
- Stringified equality (`is`, `isnt`, `=`, `==`, `!=`) becomes
  `text(a) == text(b)` / `text(a) != text(b)`.
- `contains` / `icontains` / negations map to `contains(...)` with the
  case-insensitivity argument; `matches` guards nullish left operands as
  AchieveForms does.
- `+` becomes `add(a, b)` (numeric add, text fallback); division and modulo
  preserve AchieveForms' zero-divisor result of `0`.
- `in`, `notin`, `instring`, `inarray`, `hasvaluelist` and `hasnovaluelist` map
  to `in`/`not in`, `contains(..., true)`, `notEmpty` and `empty`.
- Function names map to Crown names (`lowerstr` → `lower`, `dateformat` →
  `formatDate`, `count`, `trim`, `dayName`, numeric/date helpers, etc.).
  `and(...)`/`or(...)`/`any(...)` calls become logical expressions.
- AchieveForms tokens `{field}` become identifiers. `{field:display}` and
  `{field:label}` become `display(field)` / `label(field)`;
  `{querystring:name}` and `{token:name}` become `token('name')`.
- Nested vendor token paths containing `/` or non-display `:` suffixes are
  flattened with `toNeutralIdentifier`; if an alias is needed in a custom
  form, add it explicitly. This is a known gap for rare subform path tokens.

`apps/playground/test/formula-builder.test.ts` (legacy Achieve syntax) and
[`packages/core/test/neutral-convert.test.ts`](../packages/core/test/neutral-convert.test.ts)
cover the adapter. Across all 17 public corpus trees:

- 2,830 neutral fields (subforms expanded) are produced;
- **1,072 formulas** (1,033 conditionals plus section validations) convert and
  compile in Crown Expression with 0 errors;
- 67 `achieve-dynamic-choices` warnings record lookup-backed choices that need
  a neutral data source.

### GOSS iCM → neutral

`convertToNeutral(gossXml)` parses `<icm><form …><data><![CDATA[JSON]]>` and
converts the native GOSS `FORM` model:

- Pages become sections (`PROPERTIES.TITLE`), and page/field metadata,
  unknown properties, actions, skipped controls and handler provenance are
  preserved under `metadata.extensions.goss`.
- `VERT`/`HORZ` containers become neutral `group` fields (or `heading` when an
  empty labelled container is encountered); `GUIDANCETEXT` becomes `static` or
  `html` depending on `ALLOWHTML`; `HTML` becomes `html`;
  `HORIZONTALRULE` becomes `divider`; `CHECKBOX` becomes boolean `checkbox`
  with `extensions.goss.tickedValue`; `TEXT`/`TEXTAREA`/`SELECT`/`RADIOGROUP`/
  `HIDDEN` map to their neutral equivalents.
- `OPTIONS` JSON `fixed` lists become `options`; the empty first option becomes
  `selectLabel`. `REQUIRED`/`CHECKREQUIRED`, `ERRMSG`, `MAXLENGTH`,
  `PREDEFREGEX`/`REGEX` map to neutral validation; `ROWS`/`COLUMNS` go to
  `layout`.
- `ACTIONMESSAGE` becomes `submission.message`; `ACTIONEMAIL` contributes
  recipient/reply-to hints and is preserved in metadata. `WIZARD.FINISHLABEL`
  or a submit `BUTTON` sets `continueLabel`. `WIZARD`, `VALERRORS` and
  database actions are not rendered as fields.
- JavaScript `HANDLERS` (field-level) and `PAGEINITHANDLER` (page-level) are
  translated by a small JS subset parser and symbolic executor in
  `goss-handler.ts`:
  - supported statements: `var`/`let`/`const`, `if`/`else`, blocks,
    `helper.showField("X")`, `helper.hideField("X")`; DOM-blur housekeeping is
    ignored;
  - supported expressions: string/number/boolean literals, string variables,
    `helper.queryFieldValue(page?, "FIELD")`, `value` (the field whose handler
    is running), `===`, `!==`, `==`, `!=`, comparisons, `!`, `&&`, `||` and
    ternary expressions;
  - execution tracks each target field's resulting visibility as a boolean
    Crown expression, including nested paths and `else` branches. Checkbox
    comparisons against their `TICKEDVALUE` (for example `MQ1 === "Yes"`) are
    normalised to the neutral boolean value;
  - rules for the same target from multiple handlers are combined with `or`
    (a handler that hides a target without showing it contributes nothing);
  - anything outside the subset (for example `helper.updateFieldValue`) is
    left untouched in `extensions.goss.handlerUnsupported` and reported as
    `goss-handler-unsupported`. References to fields missing from the export
    are reported as `goss-handler-target-missing`.
- `FORMINITHANDLER`/`VALFUNC`/`DEFFUNC` JavaScript and `SCRIPTBUTTON`s are not
  executed; they are preserved in metadata/extensions with `goss-*` warnings.

Both public GOSS exports convert cleanly:

| Export | Sections | Neutral fields | Input fields | Visibility formulas | Issues |
| --- | ---: | ---: | ---: | ---: | --- |
| `CCHSONLINEASSESMENTV2.xml` | 2 | 134 | 42 | 48 | `goss-script-button`, `goss-form-init-script` |
| `form_RWRBINORDERV2.xml` | 3 | 81 | 37 | 17 | `goss-handler-target-missing`, `goss-handler-unsupported`, `goss-script-button`, `goss-form-init-script` |

24 of the 25 JavaScript handlers across these two exports translate to neutral
visibility formulas; the remaining handler calls `helper.updateFieldValue`,
which has no generic neutral equivalent yet.

### Jadu XFP → neutral

The core converter takes an unpacked package as a `Record<path, content>` (for
example read from a zip or a browser directory input with
`readJaduFilesFromInput`):

- `structure/pages.json` and `page-templates/*.json` become neutral sections;
  `pageSections` with a non-`main` name/title become nested `group` fields;
  question order follows the page section `structure` JSON where present.
- `componentGUID` maps `TextField → text`, `TextArea → textarea`,
  `TextBlock → html`, `RadioButtons → radio`, `Dropdown → select`,
  `Checkboxes → checkboxes`, `Date → date`, `FileUpload → file`,
  `Hidden → hidden`; unknown/integrated components become `unknown` with a
  warning.
- `answers` JSON becomes `options`; `empty_option` becomes `selectLabel`;
  `help` becomes `hint`; `required: "true"` becomes `required`; `rows`/`cols`
  become layout hints. Validation code `4` maps to an email pattern and `7` to
  a phone pattern (the codes documented by the public generator used to create
  the fixture); other codes are preserved with `jadu-validation-code-unknown`.
- `structure/branching.json` is used to order sections only when it forms a
  single unconditional chain. Non-linear branching or `clause` conditions are
  reported and preserved in metadata rather than guessed.
- On-submit rules/actions provide `submission.message` (CompletePage action),
  `emailRecipients` and `replyTo`; rule/action JSON is preserved. Repeatable
  page sections are reported (`jadu-repeatable-section`) and preserved, not
  expanded.

The checked-in Jadu package converts to 3 sections, 10 fields, 0 formulas and
0 warnings.

## Neutral corpus and vendor fixtures

- `corpus/vendor/goss/` holds the two public GOSS iCM XML exports (one from
  `master`, one from `icm_v10`) from
  [`west-berkshire-council/goss-icm-forms`](https://github.com/west-berkshire-council/goss-icm-forms).
- `corpus/vendor/jadu/blue-badge/` is a complete Jadu XFP package generated by
  [`rf00132/JaduAutomatedFormBuilder`](https://github.com/rf00132/JaduAutomatedFormBuilder)
  from the committed `blue-badge-source.request.json`; no real Jadu export was
  found publicly on GitHub.
- `corpus/vendor/sources.json` records repositories, branches, commits,
  source URLs and licence notes. `corpus/vendor/README.md` describes the
  search results, fixture provenance and regeneration steps.

`pnpm neutral:build` runs `scripts/build-neutral-corpus.mjs`, which converts
every checked-in fixture and writes deterministic snapshots plus
`corpus/neutral/manifest.json`:

| Vendor | Forms | Snapshot location |
| --- | ---: | --- |
| AchieveForms | 17 | `corpus/neutral/achieve/*.neutral.json` |
| GOSS iCM | 2 | `corpus/neutral/goss/*.neutral.json` |
| Jadu XFP | 1 | `corpus/neutral/jadu/blue-badge.neutral.json` |

Manifest totals at this revision: **20 forms, 92 sections, 3,055 fields
(2,351 input fields), 1,137 formulas, 0 formula compilation errors, 73
conversion issues**.

## Playground

- The landing page lists the GOSS and Jadu fixtures under *GOSS and Jadu
  imports through the neutral model* and links to
  `/?form=neutral:<entry-id>`.
- `NeutralFormPage` loads the bundled neutral snapshot, renders it with
  `NeutralFormRenderer`, uses the browser-only mock submit handler and exposes
  the neutral submission payload in a details panel.
- Playground E2E covers the full Jadu wizard (validation, steps, summary,
  confirmation, axe scan) and GOSS handler-derived visibility. Older
  AchieveForms previews and the designer continue to use the AchieveForms
  compatibility runtime.

## Known limitations / next work

- The Fluent designer still authors AchieveForms trees; neutral-native
  authoring and neutral export back to AchieveForms/Jadu/GOSS are not yet
  implemented in the playground.
- GOSS script buttons, form/init handlers, validation scripts and arbitrary
  JavaScript handler statements are preserved but not executed. `updateFieldValue`
  is unsupported.
- AchieveForms lookup-backed choice sets remain dynamic; neutral forms have no
  lookup adapter in the neutral engine/renderer yet.
- Rare nested subform token paths with `/` or non-display `:` suffixes are
  flattened and may need aliases.
- The Jadu converter consumes an unpacked package; zip extraction is a host
  concern. Jadu rules/clauses, repeatable page sections and non-linear
  branching are preserved but not executed.
- Neutral repeaters validate within each instance and resolve child identifiers
  in instance scope; cross-repeater aggregate expressions and calculated
  fields in repeaters remain to be hardened.
- Jadu fixture coverage is based on a synthetic package generated by the
  public tool because no public real-world exports were found.
