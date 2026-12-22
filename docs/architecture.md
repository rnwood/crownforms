# CrownForms v2 architecture

CrownForms v2 is a ground-up successor to the original CrownForms proof of concept, hosted on the `v2` branch of `rnwood/crownforms`. It renders Granicus AchieveForms definitions with the UK Government Design System (GOV.UK Frontend 6.6.0) by default, and includes a Fluent UI 9 designer for inspecting, editing and creating AchieveForms-style form definitions.

## Workspace layout

```
CrownForms/
  packages/
    core/        @crownforms/core      — types, expression engine, form runtime, public-source loader, support registry
    renderer/    @crownforms/renderer  — GOV.UK page chrome, GDS component renderer, React 19 bindings
  apps/
    playground/  @crownforms/playground — landing corpus browser, GDS preview, state inspector, Fluent UI designer
  corpus/        checked-in public definitions + manifest + provenance
  scripts/       corpus refresh, compatibility matrix generation, playground screenshot capture
  docs/          architecture, designer guide, generated compatibility matrix, screenshots
```

The engine packages are private workspace packages with no runtime dependency on the playground or on Fluent UI.

## Core (`@crownforms/core`)

### Types (`src/types.ts`)

`AchieveForm`, `AchieveSection`, `AchieveField`, `AchieveFieldProps`, `AchieveChoice` and `FormTree` describe the raw wire format. AchieveForms property bags are loosely typed, so the raw types intentionally keep an index signature. `FormTree` is `{ root, subforms }` where `subforms` is keyed by `AF-Form-*` id.

### Expression engine (`src/expressions.ts`)

A hand-written lexer, precedence-climbing parser and evaluator covering the AchieveForms formula language:

- curly-brace tokens (`{field}`, `{subform/field}`, `{field:display}`, `{querystring:name}`), string/number literals and function calls;
- logical `and`/`or` with AchieveForms' **shared precedence (30) and left associativity**, not JavaScript precedence;
- string-coercing equality (`is`, `isnt`, `=`, `==`, `!=`, `===`, `!==`), relational numeric/date comparisons, `contains`/`icontains` and negations, `matches`/`notmatches`, arithmetic, unary `not`/`!`;
- AchieveForms extensions observed in the corpus: `hasnovaluelist`/`hasvaluelist`, vendor typo `isn't` normalised to `isnt`, and array-aware `contains`;
- common functions: `if` (lazy), `count`, `dayName`, `startsWith`, `endsWith`, `trim`, `upperstr`, `lowerstr`, `ucfirst`, `replaceAll`, `replace`, `concat`, `sum`, `round`, `floor`, `ceil`, `abs`, `min`, `max`, `length`, `dateFormat`, `datediff`, plus host functions.

`compileExpression` returns `{ ast, tokens, functions, error }` without throwing. Invalid conditions degrade safely in the UI while being reported as diagnostics.

### Runtime (`src/engine.ts`)

`FormEngine` is framework-neutral and deterministic when given a fixed `now`.

- **Descriptors**: the root and every resolved subform are walked once into field/section descriptors keyed by stable template paths. Missing subforms and cycles become diagnostics rather than runtime crashes.
- **Values**: flat value map keyed by runtime field key. Top-level fields use `dataName`; subform children use `parent/child`; repeatable instances use `parent#instanceId/child`. Repeatable instances have stable generated ids and explicit add/remove methods.
- **Defaults**: literal, `today`, host tokens, query-string tokens and expression defaults. Literal defaults are applied first, then expression defaults are refined for a few rounds so defaults that reference other expression defaults settle regardless of field order. Malformed vendor defaults are reported and degrade to literal text.
- **Token resolution**: root fields, relative subform fields, repeatable subform paths (first instance for scalar tokens, row arrays for `count`), `:display`/`:label` modifiers, derived tokens and host/built-in tokens. Subform rows are exposed as arrays/objects so `count({items}) > 0` works.
- **View snapshot**: each rebuild computes section/field visibility, effective required/read-only state, choice lists, conditional errors, repeat-count errors, check-answers summary, diagnostics, submission state and a flat list of all field instances. React reads this snapshot through `useSyncExternalStore`.
- **Validation**: required, lengths, regex masks (custom regex masks supported), numeric/date/time bounds, calendar validity, choice counts, file count/size/type, custom validation expressions, section validation expressions, nested subform and repeat limits. Errors are revealed on touch or validation. Vendor `validateOnInit` does not show errors before interaction; hosts can force that with engine option `validateOnInit`.
- **Lookups**: automatic lookups run when a field becomes visible or its signature changes; explicit button lookups call `runLookup(fieldKey)`. Choice results and loading/error states are part of the snapshot. Provider lookup logic is injected through a `LookupAdapter`.
- **Submission**: `validateAll` → host handler → success/error state. The payload is an AchieveForms-shaped envelope with `formDefinition`, `formValues`, tokens and creation time. Without a host `onSubmit` handler, nothing leaves the browser.

### Public source resolver (`src/source.ts`)

The Node-facing helper `resolvePublicForm(pageUrl)` implements the same protocol used to build the corpus: fetch host page with cookies, read `FS.FormDefinition`, call `/api/get-document/json`, decode base64 JSON, recursively resolve subforms via `sandbox://<formId>`. Only GET requests are made. The Vite playground middleware and `scripts/refresh-corpus.mjs` reuse it.

## Renderer (`@crownforms/renderer`)

- **GOV.UK chrome** (`layout/GovUkPage.tsx`): v6 header with inline logotype, service navigation, phase banner, `govuk-width-container` / `govuk-main-wrapper`, skip link and v6 footer. Markup was checked against the `govuk-frontend` 6.6.0 component fixtures.
- **Components**: canonical GOV.UK classes and attributes for error summary, panel, summary list, error messages, hints, labels, fieldsets, character count (React-managed live message), radios, checkboxes (single and multiple), selects, date inputs, time inputs, file upload, buttons, inset text and warning text.
- **GDS-first mode** (`mode="gds"`, default): one visible section per page with Continue, error summary focus management, check-your-answers, Change links that return to the owning section, Submit, and a confirmation panel. Flow state lives in the renderer; the core remains UI-agnostic.
- **Compatibility mode** (`mode="compatibility"`): all sections on one page, source label position/width/class hints honoured through a bounded compatibility stylesheet, GDS controls and validation retained. Vendor CSS, popup dialogs and legacy widgets are not reproduced.
- **Fields**: every corpus type has a renderer path. Rich text falls back to a textarea; maps use an accessible coordinate fallback and an optional host `renderMap`; autoLookup fields are engine plumbing and are not shown to citizens; unknown types render an explicit warning rather than disappearing.
- **Sanitisation**: HTML/static content goes through `sanitize-html` with scripts, event handlers, styles and `javascript:` URLs stripped. Labels and hints are rendered as text.
- **Accessibility**: focus stays on form-level error summaries, inputs point to hints/errors with `aria-describedby`, invalid controls use `aria-invalid`, `Change` and `Remove` controls include visually hidden context, and wide mobile layouts were fixed by keeping the GOV.UK container auto-width within the flex column.

## Playground (`@crownforms/playground`)

- **Landing**: corpus statistics, filterable table with provenance, live public URL loader through Vite dev/preview middleware, links to open forms or inspect them in the designer.
- **Preview workspace**: full GDS page, playground control strip (GDS default / Compatibility layout / Restart / Open designer), live mock submission, and a collapsible state inspector. The corpus is bundled lazily per form via `import.meta.glob`.
- **Designer workspace**: lazy-loaded (so Fluent UI is not in the citizen-facing preview bundle) and wrapped in `FluentProvider` with `webLightTheme`.

See [`designer.md`](./designer.md) for the designer architecture and formula tooling.

## Corpus and evidence

- `corpus/manifest.json` is generated from checked-in trees and `sources.json`; every file has a SHA-256 and source/provenance metadata.
- `docs/compatibility.md` and `compatibility.json` are generated from the runtime support registry plus the corpus manifest.
- Core tests cover expressions, defaults, conditions, validation, repeatables, token paths, lookups, payloads, summaries and reset. Corpus tests compile every conditional expression, resolve every subform, instantiate every form, validate it and feed representative values to every visible field type.
- Renderer tests cover chrome, wizard navigation, error focus, check answers, compatibility mode, submission errors, conditional reveal, choice handling, dates/times, numbers, character count, sanitised HTML, maps, repeatable subforms and lookup errors, plus server rendering every corpus form in both modes.
- Playwright E2E covers the landing page, SPA navigation/deep links, a full three-section real public form including conditional fields and subforms, compatibility mode, mobile overflow, live public retrieval, and the designer: editing, formula highlighting, autocomplete, formula help, nested visual builder with function calls, draft save/reload, export, new form creation and preview.

## Security and operations

- No cookies or credentials are included in checked-in corpus files.
- Live URL retrieval is performed only by the Node middleware, with `http`/`https` URL validation. It is a development/preview convenience, not a hardened production proxy; put authentication, allow-listing and rate limits in front of any public deployment.
- Designer drafts and imported definitions are stored only in browser `localStorage`; the playground never uploads them.
- The client bundle has no third-party analytics, remote scripts or fonts.
- The repository has no open-source licence (see root README). Third-party dependencies and GOV.UK Frontend retain their own licences.
