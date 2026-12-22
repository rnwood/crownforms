# Architecture

CrownForms is a pnpm/TypeScript monorepo with three packages. It centres on a
single common form/service format, Crown Expression, a general multi-stage flow
model and converters that read other platforms' definitions on load or import.

The detailed format, converter and flow-designer reference is
[form-format.md](form-format.md). The feature-by-feature comparison against each
platform's documentation is [compatibility.md](compatibility.md).

## Packages

| Package | Responsibility |
| --- | --- |
| `@crownforms/core` (`packages/core`) | AchieveForms types and runtime (`FormEngine`, expression engine), the common form/flow model, Crown Expression, converters (AchieveForms, GOSS iCM, Jadu XFP, Power Pages), reverse exporters, lookup adapter contract, public form resolver and the runtime support registry. No React dependency. |
| `@crownforms/renderer` (`packages/renderer`) | GOV.UK Frontend 6.6.0 React renderer: page chrome, GDS wizard, error summary, check-your-answers, confirmation, file/date/choice controls, HTML sanitising, AchieveForms renderer (GDS or compatibility layout) and `NeutralFormRenderer` for common-format forms and flows. Server-renderable. |
| `@crownforms/playground` (`apps/playground`) | Landing page, previews (GDS, compatibility and converted), state inspectors, Fluent UI v9 AchieveForms designer, React Flow flow designer, local drafts and live public-form retrieval middleware. |

Supporting folders:

- `corpus/` — real public AchieveForms definitions, GOSS iCM exports, Jadu
  packages, Power Pages ALM files, converted examples and manifests.
- `scripts/` — refresh/sample scripts, `build-neutral-corpus.mjs`,
  `generate-matrix.mjs`, screenshot capture.
- `docs/` — this file, `form-format.md`, `designer.md`, generated
  `compatibility.md` / `compatibility.json` and screenshots.

## Common form and flow model

The canonical JSON format (`crownforms/neutral` v1) and engine live in
`packages/core/src/neutral/`:

- **`types.ts`** — forms, sections, typed fields (`text`, `textarea`, `number`,
  `date`, `datetime`, `time`, `richText`, `radio`, `checkboxes`, `checkbox`,
  `select`, `file`, `hidden`, `html`, `static`, `heading`, `divider`,
  `calculated`, `group`, `repeater`, `map`, `button`, `lookup`, `unknown`),
  choices, validation, lookup descriptors, submission config, flows
  (`NeutralFlow`: `form`/`condition`/`redirect`/`action`/`confirmation` stages,
  conditional/default routes and actions) and vendor extensions.
- **`formula.ts`** — Crown Expression: lexer, parser, canonical formatter,
  typed evaluator, lazy `if`, lists, casts, regex/text/number/date/collection
  built-ins and cross-instance aggregates (`sumBy`, `avgBy`, `minBy`, `maxBy`,
  `countBy`, `joinBy`, `valuesBy`). Hosts can supply functions and tokens.
- **`engine.ts`** — `NeutralFormEngine`: seeded values, reactive
  visibility/required/read-only conditions, validation, calculated and hidden
  formula fields (including inside repeaters), repeaters, dynamic lookup
  loading/status, summary rows, flow traversal (`getInitialFormStageId`,
  `getNextFormStageId`, `resolveFlowPath`, `getFlowProgress`,
  `getActiveFlowActions`) and payload building with active flow actions.
- **Converters** — `achieve.ts` + `achieve-expression.ts`; `goss.ts` +
  `goss-handler.ts`; `jadu.ts`; `powerpages.ts` + `powerpages-condition.ts`.
  `export.ts` writes AchieveForms trees and Power Pages packages (classic or
  modern). `index.ts` detects input formats and unpacks ZIP archives.
- **Lookup adapter** — `NeutralLookupAdapter` is a host callback receiving the
  field, lookup descriptor, form, current values and a resolver, and returning
  choices. The engine caches choices per field and exposes idle/loading/loaded/
  error status to the renderer.

See [form-format.md](form-format.md) for the full format and per-converter
details.

## Crown Expression and AchieveForms expressions

Crown Expression uses conventional precedence (`or` < `and` < `not` <
comparisons < `+ -` < `* / %` < unary < calls < primary) and typed equality.
AchieveForms expressions are translated by `achieve-expression.ts` with
AchieveForms' own semantics: shared `and`/`or` precedence with explicit
parentheses, string-coerced equality, case-sensitive and case-insensitive
`contains`, null-safe `matches`, division/modulo-by-zero handling,
`hasvaluelist`/`hasnovaluelist`, membership operators, `{subform/field}` token
paths, `{field:display}`, `{field:label}` and `{querystring:name}`. The
AchieveForms runtime's own JS interpreter (`expressions.ts`) remains for the
AchieveForms renderer and engine; both dialects are exercised by the test
suites. Supported and unsupported functions are listed in
[compatibility.md](compatibility.md#achieveforms).

## Rendering

- **`CrownForm` / `FormRenderer`** render AchieveForms trees. GDS mode shows one
  section per step with GOV.UK components, error summary and check-your-answers;
  compatibility mode shows all sections on one page and applies AchieveForms
  layout hints. Validation and logic behaviour are shared.
- **`NeutralFormRenderer`** renders common-format forms and flows. It follows
  the flow: skips condition/action/redirect stages when displaying steps, shows
  one visible form section per step, includes flow progress and back
  navigation, renders check-your-answers and the confirmation panel (with
  message interpolation), handles repeaters, groups and lookup-backed choices,
  and exposes the active flow actions to `onSubmit`. It is server-renderable
  (no browser globals during render). Each mounted renderer binds a
  `NeutralFormApi` (`@crownforms/core`) for scripting: `onReady` / `apiRef`
  props, a `neutralFormApi` DOM property on `[data-neutral-form-id]` and
  `getNeutralFormApi()`, with values, field/section state overrides, repeaters,
  validation/script errors, variables, custom functions, flow navigation,
  submission and events. See
  [form-format.md](form-format.md#javascript-api).
- **Sanitising** — vendor HTML (AchieveForms HTML fields, GOSS guidance,
  Jadu instructions, Power Pages instructions, confirmation messages) is
  sanitised before rendering with `dangerouslySetInnerHTML`.
- **Accessibility** — GOV.UK markup, labels/legends, hints, error linking and
  focus management; automated axe scans run in Playwright for landing, form
  stages, compatibility mode, neutral previews, flow designer and a new form.

## Designers

- **AchieveForms designer** (`DesignerPage.tsx`, Fluent UI v9): tree view of
  the working form, structured field/section/choice editing, JSON export,
  import, drafts in `localStorage`, and an expression editor with highlighting,
  autocomplete, live validation/preview, formula help and a visual builder.
  Details: [designer.md](designer.md).
- **React Flow flow designer** (`FlowDesignerPage.tsx`, lazy-loaded at
  `?view=flow`): layered flow layout (`flow-layout.ts`), separate handles for
  default and conditional routes, inspector for stages/routes/actions/fields and
  service details, Crown Expression editor wired to all conditions and field
  expressions, drafts in `localStorage`, import/export of common-format JSON,
  AchieveForms JSON and Power Pages ZIPs (classic or modern), and live preview.
  Details: [form-format.md](form-format.md#react-flow-flow-designer).

## Converter architecture

Every converter reads a source definition and produces a common-format form
plus `issues` (warnings and errors) and metadata about the source. Key design
rules:

- **Canonical field keys and expressions.** Each adapter assigns stable,
  expression-safe field keys once and maps all source references (subform
  tokens, answer identifiers, placeholders, trigger questions, branch targets)
  onto those keys.
- **Adapters do not execute vendor code.** GOSS JavaScript and Jadu handlers
  are parsed as text/AST and symbolically interpreted for a documented subset;
  no vendor script is run at any point.
- **Lossy or unsupported constructs are preserved, not dropped.** Source
  metadata, unknown fields, rules, prefills, scripts and clauses are kept in
  `extensions` with conversion warnings where they cannot be executed.
- **Flow extraction.** Every adapter emits a flow: linear page/section flows for
  AchieveForms/GOSS, Jadu branching rules as conditional/default routes, Power
  Pages condition/redirect steps as condition/redirect stages, and submission
  messages/emails/integrations as actions on the confirmation or end stage.
- **Power Pages dual schema.** `powerpages.ts` normalises classic `adx_*`
  records and modern enhanced-data-model records (flat unprefixed keys, `content`
  wrappers, embedded `webFormSteps`/metadata) into one canonical shape before
  conversion. `export.ts` emits either shape.

## Security and trust boundaries

- No vendor JavaScript is executed by converters, the engine or the renderer.
  GOSS handlers outside the supported subset, script buttons, form-init scripts
  and validation scripts, AchieveForms button actions/custom scripts, Jadu
  button/integration code and Power Pages client JavaScript are preserved as
  inert metadata. HTML content is sanitised before display.
- Uploaded files, submissions and drafts stay in the browser. The playground's
  mock submit handler returns a local reference and sends nothing. Actions
  (email/webhook/database/redirect) in converted flows are data for the host to
  execute.
- Live public-form retrieval runs only through the playground server middleware
  and fetches public URLs; nothing is written back.
- React Flow designer drafts and neutral previews are stored only in browser
  `localStorage`.

## Verification

- **Core unit tests** cover the AchieveForms expression engine and engine, Crown
  Expression, AchieveForms translation and reverse export, all converters (with
  real Jadu Library packages, real GOSS/GOSS-like handler cases, Power Pages
  classic and modern schemas, flow actions, ZIPs), lookup adapters, computed
  fields, repeater aggregates and the common-format flow runtime.
- **Sample-library suite** (`pnpm test:corpus`) compiles every conditional
  expression, resolves every subform and instantiates, validates and
  representative-values every AchieveForms form in the sample library.
- **Renderer tests** cover page chrome, wizard navigation, error focus, check
  answers, compatibility mode, submission errors, conditional reveal, choices,
  dates/times/numbers, countdown, sanitised HTML, maps, repeaters, lookup
  errors, common-format flow rendering and server rendering of the sample forms.
- **Playwright E2E** covers the landing page, SPA navigation/deep links, a full
  public AchieveForms journey, compatibility mode, mobile overflow, live
  retrieval, converted Jadu/GOSS/Power Pages previews, the React Flow designer
  (layout, expression editing, building a new service, preview/submit),
  common-format import/export, AchieveForms designer authoring/drafts/formula
  builder and axe accessibility scans.
- **Corpus build** (`pnpm neutral:build`) regenerates all converted examples
  and the manifest with hashes, counts and warnings; `pnpm matrix` regenerates
  the compatibility documentation.
