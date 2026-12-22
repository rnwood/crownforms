# Architecture

CrownForms is a pnpm/TypeScript monorepo with six workspace packages. It centres on a
single common form/service format, Crown Expression, a general multi-stage flow
model and converters that read other platforms' definitions on load or import.

The detailed format, converter and flow-designer reference is
[form-format.md](form-format.md). The feature-by-feature comparison against each
platform's documentation is [compatibility.md](compatibility.md).

## Packages

| Package | Responsibility |
| --- | --- |
| `@crownforms/core` (`packages/core`) | AchieveForms types and runtime (`AchieveFormEngine`, expression engine), the common form/flow model, Crown Expression, converters (AchieveForms, GOSS iCM, Jadu XFP, Power Pages), reverse exporters, lookup adapter contract, public form resolver and the runtime support registry. No React dependency. |
| `@crownforms/server` (`packages/server`) | Authoritative backend service: immutable form versions, server sessions/revisions, server-only rules/calculations/script plans, authenticated Fetch/Node handlers, lookup adapter, server actions, idempotent submissions, optimistic concurrency, transactional submission/outbox extension and store contract. |
| `@crownforms/host` (`packages/host`) | Default host: SQLite store (`node:sqlite`, WAL, migrations, `0600` file), built-in `ServerFormRenderer` browser UI, admin console with fake role login (admin), overview/forms/versions/submissions/outbox/sessions/maintenance screens, anonymous cookie or pluggable auth, outbox worker with retries, session retention cleanup, backups, health endpoint and CLI. |
| `@crownforms/renderer` (`packages/renderer`) | GOV.UK Frontend 6.6.0 React renderer: page chrome, GDS wizard, error summary, check-your-answers, confirmation, file/date/choice controls, HTML sanitising, AchieveForms renderer (GDS or compatibility layout), `FormRenderer` for common-format forms and flows and `ServerFormRenderer` for authoritative view state. Server-renderable. |
| `@crownforms/designer` (`packages/designer`) | Shared designer workspace and expression editor: Fluent UI v9 AchieveForms form designer (structure tree, node details, compact conditions list with focused edit dialog and inline visual expression builder, choices, JSON, live preview), controlled `FormDesignerWorkspace` for embedding (used by playground and admin console), local draft helpers and import/export. |
| `@crownforms/playground` (`apps/playground`) | Landing page, previews (GDS, compatibility and converted), state inspectors, Fluent UI v9 AchieveForms designer, React Flow flow designer, local drafts and live public-form retrieval middleware. |

Supporting folders:

- `corpus/` — real public AchieveForms definitions, GOSS iCM exports, Jadu
  packages, Power Pages ALM files, converted examples and manifests.
- `scripts/` — refresh/sample scripts, `build-form-corpus.mjs`,
  `generate-matrix.mjs`, screenshot capture.
- `docs/` - this file, `form-format.md`, `authoritative-backend.md`, `host.md`,
  `designer.md`, generated `compatibility.md` / `compatibility.json` and
  screenshots.

## Source layout

```text
packages/core/src/
  achieve/        legacy AchieveForms runtime: engine, expressions, source resolver, types
  form/
    model/        common form/flow model types and helpers (crownforms/form v1)
    expression/   Crown Expression (formula parser/evaluator/functions) and AchieveForms translation
    runtime/      FormEngine and FormApi (values, state, validation, flows, events)
    script/       Acorn AST parsing, FormApi script plans, mapper and safe plan executor
    adapters/     AchieveForms, GOSS, Jadu and Power Pages converters/exporters + format detection
  compatibility.ts  runtime support registry
packages/server/src/
  store / service / http / node   authoritative sessions, evaluation, API handler and Node listener
packages/host/src/
  sqlite-store.ts         SQLite FormAuthorityStore + migrations/outbox/backup/retention/admin queries
  host.ts                 createCrownFormsHost: host lifecycle, cookie/pluggable auth, UI/API/asset server, outbox and retention workers
  admin-auth.ts           fake role login/session manager and admin cookie handling
  admin-api.ts            admin endpoints: session, overview, forms/versions, submissions, sessions, outbox, maintenance
  admin-types.ts          shared admin API response types
  client/                 built-in public UI + admin console, bundled to dist/client
  cli.ts                  crownforms-host CLI
packages/designer/src/
  achieve/                AchieveForms form designer panels, conditions list/dialog, workspace, model, drafts and styles
  expression-editor/      Crown/Achieve expression editor, visual builder, highlighting, autocomplete and help
  FluentSelect.tsx        shared Fluent UI menu-select
packages/renderer/src/
  achieve/        AchieveForms renderer modules (fields, summary, submission, sanitising)
  form/           common-format FormRenderer, FormField, validation and FormApi host binding
  server/         ServerFormRenderer for authoritative view state
  components/     GOV.UK components
  layout/         GOV.UK page chrome
apps/playground/src/
  expression-editor/  Crown/Achieve expression editor modules
  designer/           Fluent UI AchieveForms designer modules
  flow-designer/      React Flow flow designer modules
  AchieveFormPage.tsx / FormPage.tsx / LandingPage.tsx / App.tsx
```

## Common form and flow model

The canonical JSON format (`crownforms/form` v1), expression language, runtime,
script bridge and adapters live under `packages/core/src/form/`:

- **`model/types.ts`** - `FormDefinition`, sections, typed fields (`text`, `textarea`, `number`,
  `date`, `datetime`, `time`, `richText`, `radio`, `checkboxes`, `checkbox`,
  `select`, `file`, `hidden`, `html`, `static`, `heading`, `divider`,
  `calculated`, `group`, `repeater`, `map`, `button`, `lookup`, `unknown`),
  choices, validation, lookup descriptors, submission config, flows
  (`FormFlow`: `form`/`condition`/`redirect`/`action`/`confirmation` stages,
  conditional/default routes and actions), metadata and vendor extensions.
- **`expression/`** - Crown Expression: lexer, parser, canonical formatter,
  typed evaluator, lazy `if`, lists, casts, regex/text/number/date/collection
  built-ins and cross-instance aggregates (`sumBy`, `avgBy`, `minBy`, `maxBy`,
  `countBy`, `joinBy`, `valuesBy`). Hosts can supply functions and tokens.
  `achieve-translation.ts` translates AchieveForms expressions into Crown
  Expression ASTs with AchieveForms semantics.
- **`runtime/engine.ts`** - `FormEngine`: seeded values, reactive
  visibility/required/read-only conditions, validation, calculated and hidden
  formula fields (including inside repeaters), repeaters, dynamic lookup
  loading/status, summary rows, flow traversal (`getInitialFormStageId`,
  `getNextFormStageId`, `resolveFlowPath`, `getFlowProgress`,
  `getActiveFlowActions`) and payload building with active flow actions.
- **`runtime/api.ts`** - `FormApi`: scripting interface for values, field/section
  state overrides, repeaters, validation and script errors, variables, custom
  functions, flow navigation, submission and events. `FormRenderer` binds it
  through `onReady`/`apiRef`/`getFormApi()`.
- **`script/`** - Acorn AST parsing (`ast.ts`), serialisable `FormApi` script
  plans (`plan.ts`), AST-to-plan mapper helpers (`mapper.ts`) and safe plan
  execution (`execute.ts`). Vendor adapters map recognised JavaScript calls to
  `FormApi` methods; unmapped statements stay inert metadata.
- **`adapters/`** - modular adapters: `achieve/` (conversion, action scripts),
  `goss/` (conversion, AST script translation, XML export), `jadu/` (conversion,
  logic/branching/prefills/actions, package/ZIP export), `powerpages/`
  (classic/modern records, fields, flows, AST custom scripts, classic/modern
  YAML/ZIP export), `achieve-export.ts`, `export.ts` (compatibility re-exports)
  and `index.ts` (format detection, ZIP unpacking and `convertToForm` /
  `convertAllToForm`).
- **`achieve/` (legacy)** - the original AchieveForms runtime
  (`AchieveFormEngine`, `expressions.ts`, `source.ts`, `types.ts`) retained for
  the AchieveForms designer/renderer and expression dialect.
- **Lookup adapter** - `FormLookupAdapter` is a host callback receiving the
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

- **`AchieveForm` / `AchieveFormRenderer`** render AchieveForms trees. GDS mode shows one
  section per step with GOV.UK components, error summary and check-your-answers;
  compatibility mode shows all sections on one page and applies AchieveForms
  layout hints. Validation and logic behaviour are shared.
- **`FormRenderer`** renders common-format forms and flows. It follows
  the flow: skips condition/action/redirect stages when displaying steps, shows
  one visible form section per step, includes flow progress and back
  navigation, renders check-your-answers and the confirmation panel (with
  message interpolation), handles repeaters, groups and lookup-backed choices,
  and exposes the active flow actions to `onSubmit`. It is server-renderable
  (no browser globals during render). Each mounted renderer binds a
  `FormApi` (`@crownforms/core`) for scripting: `onReady` / `apiRef`
  props, a `formApi` DOM property on `[data-form-id]` and
  `getFormApi()`, with values, field/section state overrides, repeaters,
  validation/script errors, variables, custom functions, flow navigation,
  submission and events. See
  [form-format.md](form-format.md#javascript-api).
- **Sanitising** — vendor HTML (AchieveForms HTML fields, GOSS guidance,
  Jadu instructions, Power Pages instructions, confirmation messages) is
  sanitised before rendering with `dangerouslySetInnerHTML`.
- **Designer warnings:** imported forms list unimplemented formula functions
  and unmapped vendor script functions in an Implementation warnings banner
  above the flow canvas; each warning jumps to its stage/route and scrolls to
  and highlights the affected field, route or action card.

- **Accessibility** - GOV.UK markup, labels/legends, hints, error linking and
  focus management; automated axe scans run in Playwright for landing, form
  stages, compatibility mode, common previews, flow designer (including the
  warnings banner and jump targets) and a new form.

## Designers

- **AchieveForms designer** (`apps/playground/src/designer/DesignerPage.tsx`, Fluent UI v9): tree view of
  the working form, structured field/section/choice editing, JSON export,
  import, drafts in `localStorage`, and an expression editor with highlighting,
  autocomplete, live validation/preview, formula help and a visual builder.
  Details: [designer.md](designer.md).
- **React Flow flow designer** (`apps/playground/src/flow-designer/FlowDesignerPage.tsx`, lazy-loaded at
  `?view=flow`): layered flow layout (`flow-designer/layout.ts`), separate handles for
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
- **JavaScript is parsed, never executed.** GOSS, Power Pages and
  AchieveForms scripts are parsed with Acorn (`form/script/`) and recognised
  calls are mapped to `FormApi` script plans; unmapped statements are preserved
  as inert metadata and reported. No vendor script is run at any point.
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
  GOSS, Power Pages and AchieveForms scripts are parsed with Acorn and mapped to
  vendor-independent `FormApi` script plans (`form/script/`); unmapped
  statements, script buttons, form-init scripts, validation scripts, Jadu
  button/integration code and other unsupported scripts are preserved as inert
  metadata. Plans can be run by hosts with `executeScriptPlan` (whitelisted
  plan operations and `FormApi` calls only, no `eval`/`Function`/DOM access).
  HTML content is sanitised before display.
- Uploaded files, submissions and drafts stay in the browser. The playground's
  mock submit handler returns a local reference and sends nothing. Actions
  (email/webhook/database/redirect) in converted flows are data for the host to
  execute.
- Live public-form retrieval runs only through the playground server middleware
  and fetches public URLs; nothing is written back.
- React Flow designer drafts and common previews are stored only in browser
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
- **Corpus build** (`pnpm form:build`) regenerates all converted examples
  and the manifest with hashes, counts and warnings; `pnpm matrix` regenerates
  the compatibility documentation.
