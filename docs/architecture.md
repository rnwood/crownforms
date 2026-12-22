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
| `@crownforms/core` (`packages/core`) | Service Designer types and runtime (`AchieveFormEngine`, expression engine), the common form/flow model, Crown Expression, converters (Service Designer, GOSS iCM, Jadu XFP, Power Pages), reverse exporters, lookup adapter contract, public form resolver and the runtime support registry. No React dependency. |
| `@crownforms/server` (`packages/server`) | Authoritative backend service: immutable form versions, server sessions/revisions, server-only rules/calculations/script plans, authenticated Fetch/Node handlers, lookup adapter, server actions, idempotent submissions, optimistic concurrency, transactional submission/outbox extension and store contract. |
| `@crownforms/host` (`packages/host`) | Default host: SQLite store (`node:sqlite`, WAL, migrations, `0600` file), built-in `ServerFormRenderer` browser UI, admin Examples/previews/designers, configurable identity providers (fake, OIDC, Google, Microsoft consumer/Entra ID, Apple), unified sessions, roles, teams, containers, scoped per-container/per-form grants, embeddable iframe/web-component forms, overview/forms/versions/submissions/outbox/sessions/access/maintenance screens, outbox worker with retries, session retention cleanup, backups, health endpoint, CLI and hot-reload dev script. |
| `@crownforms/renderer` (`packages/renderer`) | GOV.UK Frontend 6.6.0 React renderer: page chrome, GDS wizard, error summary, check-your-answers, confirmation, file/date/choice controls, HTML sanitising, Service Designer renderer (GDS or compatibility layout), `FormRenderer` for common-format forms and flows and `ServerFormRenderer` for authoritative view state. Server-renderable. |
| `@crownforms/designer` (`packages/designer`) | Shared designer workspace and expression editor: Fluent UI v9 Service Designer (structure tree, node details, compact conditions list with focused edit dialog and Formula editor/Visual builder modes, choices, JSON, live preview), controlled `FormDesignerWorkspace` for embedding (used by admin Examples and the admin form designer), local draft helpers and import/export. |


Supporting folders:

- `corpus/` — real public Service Designer definitions, GOSS iCM exports, Jadu
  packages, Power Pages ALM files, converted examples and manifests.
- `scripts/` — refresh/sample scripts, `build-form-corpus.mjs`,
  `generate-matrix.mjs`, screenshot capture.
- `docs/` - this file, `form-format.md`, `authoritative-backend.md`, `host.md`,
  `designer.md`, generated `compatibility.md` / `compatibility.json` and
  screenshots.

## Source layout

```text
packages/core/src/
  achieve/        legacy Service Designer runtime: engine, expressions, source resolver, types
  form/
    model/        common form/flow model types and helpers (crownforms/form v1)
    expression/   Crown Expression (formula parser/evaluator/functions) and Service Designer translation
    runtime/      FormEngine and FormApi (values, state, validation, flows, events)
    script/       Acorn AST parsing, FormApi script plans, mapper and safe plan executor
    adapters/     Service Designer, GOSS, Jadu and Power Pages converters/exporters + format detection
  compatibility.ts  runtime support registry
packages/server/src/
  store / service / http / node   authoritative sessions, evaluation, API handler and Node listener
packages/host/src/
  sqlite-store.ts         SQLite FormAuthorityStore + migrations/outbox/backup/retention/admin queries
  host.ts                 createCrownFormsHost: host lifecycle, login/embed/API/UI server, access enforcement, outbox and retention workers
  auth-store.ts           SQLite auth tables: users, teams, team members, containers, grants, form settings, sessions, providers, login states
  auth-service.ts         login/session, built-in principals and teams, containers, scoped permissions, providers and OIDC/fake flows
  auth-providers.ts       identity provider presets, OIDC discovery/token/JWKS validation and PKCE
  auth-permissions.ts     admin permission catalogue and built-in team definitions
  admin-api.ts            admin endpoints: session, overview, forms/versions, form access, submissions, sessions, outbox, maintenance, users/teams/containers/permissions/providers, examples
  admin-types.ts          shared admin API response types
  client/                 built-in public UI, login, embed page, admin console and embedded designer, bundled to dist/client
  embed/                  standalone crownforms-form web component script
  cli.ts                  crownforms-host CLI
packages/designer/src/
  achieve/                Service Designer panels, conditions list/dialog, workspace, model, drafts and styles
  expression-editor/      Crown/Achieve expression editor, visual builder, highlighting, autocomplete and help
  FluentSelect.tsx        shared Fluent UI menu-select
packages/renderer/src/
  achieve/        Service Designer renderer modules (fields, summary, submission, sanitising)
  form/           common-format FormRenderer, FormField, validation and FormApi host binding
  server/         ServerFormRenderer for authoritative view state
  components/     GOV.UK components
  layout/         GOV.UK page chrome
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
  `achieve-translation.ts` translates Service Designer expressions into Crown
  Expression ASTs with Service Designer semantics.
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
- **`achieve/` (legacy)** - the original Service Designer runtime
  (`AchieveFormEngine`, `expressions.ts`, `source.ts`, `types.ts`) retained for
  the designer/renderer and expression dialect.
- **Lookup adapter** - `FormLookupAdapter` is a host callback receiving the
  field, lookup descriptor, form, current values and a resolver, and returning
  choices. The engine caches choices per field and exposes idle/loading/loaded/
  error status to the renderer.

See [form-format.md](form-format.md) for the full format and per-converter
details.

## Crown Expression and Service Designer expressions

Crown Expression uses conventional precedence (`or` < `and` < `not` <
comparisons < `+ -` < `* / %` < unary < calls < primary) and typed equality.
Service Designer expressions are translated by `achieve-expression.ts` with
Service Designer' own semantics: shared `and`/`or` precedence with explicit
parentheses, string-coerced equality, case-sensitive and case-insensitive
`contains`, null-safe `matches`, division/modulo-by-zero handling,
`hasvaluelist`/`hasnovaluelist`, membership operators, `{subform/field}` token
paths, `{field:display}`, `{field:label}` and `{querystring:name}`. The
Service Designer runtime's own JS interpreter (`expressions.ts`) remains for the
Service Designer renderer and engine; both dialects are exercised by the test
suites. Supported and unsupported functions are listed in
[compatibility.md](compatibility.md#service-designer-granicus).

## Rendering

- **`AchieveForm` / `AchieveFormRenderer`** render Service Designer trees. GDS mode shows one
  section per step with GOV.UK components, error summary and check-your-answers;
  compatibility mode shows all sections on one page and applies Service Designer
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
- **Sanitising** — vendor HTML (Service Designer HTML fields, GOSS guidance,
  Jadu instructions, Power Pages instructions, confirmation messages) is
  sanitised before rendering with `dangerouslySetInnerHTML`.
- **Designer warnings:** imported forms surface unimplemented formula
  functions and unmapped vendor script functions as per-node issues in the
  designer and through `collectFormImplementationWarnings(form)` for hosts.

- **Accessibility** - GOV.UK markup, labels/legends, hints, error linking and
  focus management; automated axe scans run in Playwright for the public site,
  admin console, combined tree grid, designer preview and a new form.

## Designers

- **Service Designer** (`@crownforms/designer`, embedded at
  `/admin/designer` and in the combined `/admin/forms` grid): a full-width live
  preview beside the selected item's inspector, a filterable floating
  structure overlay, structured field/section/choice editing, conditions and
  formulas with the unified expression dialog and visual builder, hidden-at-
  runtime preview markers, click-to-select, selected-item highlight/scroll and
  JSON import/export plus immutable version publishing.
  Details: [designer.md](designer.md).

## Converter architecture

Every converter reads a source definition and produces a common-format form
plus `issues` (warnings and errors) and metadata about the source. Key design
rules:

- **Canonical field keys and expressions.** Each adapter assigns stable,
  expression-safe field keys once and maps all source references (subform
  tokens, answer identifiers, placeholders, trigger questions, branch targets)
  onto those keys.
- **JavaScript is parsed, never executed.** GOSS, Power Pages and
  Service Designer scripts are parsed with Acorn (`form/script/`) and recognised
  calls are mapped to `FormApi` script plans; unmapped statements are preserved
  as inert metadata and reported. No vendor script is run at any point.
- **Lossy or unsupported constructs are preserved, not dropped.** Source
  metadata, unknown fields, rules, prefills, scripts and clauses are kept in
  `extensions` with conversion warnings where they cannot be executed.
- **Flow extraction.** Every adapter emits a flow: linear page/section flows for
  Service Designer/GOSS, Jadu branching rules as conditional/default routes, Power
  Pages condition/redirect steps as condition/redirect stages, and submission
  messages/emails/integrations as actions on the confirmation or end stage.
- **Power Pages dual schema.** `powerpages.ts` normalises classic `adx_*`
  records and modern enhanced-data-model records (flat unprefixed keys, `content`
  wrappers, embedded `webFormSteps`/metadata) into one canonical shape before
  conversion. `export.ts` emits either shape.

## Security and trust boundaries

- No vendor JavaScript is executed by converters, the engine or the renderer.
  GOSS, Power Pages and Service Designer scripts are parsed with Acorn and mapped to
  vendor-independent `FormApi` script plans (`form/script/`); unmapped
  statements, script buttons, form-init scripts, validation scripts, Jadu
  button/integration code and other unsupported scripts are preserved as inert
  metadata. Plans can be run by hosts with `executeScriptPlan` (whitelisted
  plan operations and `FormApi` calls only, no `eval`/`Function`/DOM access).
  HTML content is sanitised before display.
- Uploaded files, drafts and unpublished example imports live in the browser
  until published; the default host's published forms use the authoritative
  backend. Actions (email/webhook/database/redirect) in converted flows are
  data for the host to execute.
- Live public-form retrieval in the **Import example** dialog runs only through
  the host admin API, which fetches public URLs; nothing is written back.
- Unsaved designer working definitions stay in browser memory until published.

## Verification

- **Core unit tests** cover the Service Designer expression engine and engine, Crown
  Expression, Service Designer translation and reverse export, all converters (with
  real Jadu Library packages, real GOSS/GOSS-like handler cases, Power Pages
  classic and modern schemas, flow actions, ZIPs), lookup adapters, computed
  fields, repeater aggregates and the common-format flow runtime.
- **Sample-library suite** (`pnpm test:corpus`) compiles every conditional
  expression, resolves every subform and instantiates, validates and
  representative-values every Service Designer form in the sample library.
- **Renderer tests** cover page chrome, wizard navigation, error focus, check
  answers, compatibility mode, submission errors, conditional reveal, choices,
  dates/times/numbers, countdown, sanitised HTML, maps, repeaters, lookup
  errors, common-format flow rendering and server rendering of the sample forms.
- **Playwright E2E** covers the public form journey, combined containers/forms
  tree grid, example import dialog, admin designer preview/selection/highlight/
  scroll, expression editing and visual builder, access/permissions/provider
  management, embedding, mobile layout and axe accessibility scans.
- **Corpus build** (`pnpm form:build`) regenerates all converted examples
  and the manifest with hashes, counts and warnings; `pnpm matrix` regenerates
  the compatibility documentation.
