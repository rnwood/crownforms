# CrownForms

A GDS-first e-forms platform with a **neutral form model**, a **neutral formula language (Crown Expression)** and adapters for public **AchieveForms**, **GOSS iCM** and **Jadu XFP** definitions.

- **Neutral core:** `crownforms/neutral v1` is the canonical model, with Crown Expression formulas and a framework-neutral `NeutralFormEngine`. Vendor definitions are converted on load/import; the source-specific quirks stay in adapters.
- **Vendor adapters:** AchieveForms JSON trees, GOSS iCM XML exports (including symbolic translation of JavaScript show/hide handlers) and unpacked Jadu XFP packages convert into neutral forms and are exercised against real checked-in fixtures.
- **Default rendering:** GOV.UK Design System / GOV.UK Frontend 6.6.0 - one-thing-per-page flow, GDS error summary, check-your-answers, confirmation panel and canonical components. `NeutralFormRenderer` renders neutral forms; the existing AchieveForms renderer keeps GDS and an opt-in **compatibility layout**.
- **Designer:** Fluent UI React Components v9 workspace to inspect, edit and create AchieveForms forms/services, including drafts, import/export, a syntax-highlighted formula editor with context-aware autocomplete, integrated formula help and a visual builder for nested conditions and function calls.
- **Evidence:** a versioned corpus of real public forms, vendor fixtures and generated neutral snapshots is verified by core, corpus, renderer, accessibility and Playwright end-to-end tests.

> This repository is a re-imagining and extension of the original CrownForms proof of concept. Legacy code remains in git history (master through October 2022). **No open-source licence applies to this repository**; see [Licence](#licence).

## Screenshots

| GDS preview of a real public form | Check your answers |
| --- | --- |
| ![Housing disrepair enquiry — GDS preview](docs/screenshots/03-gds-wizard-step-2.png) | ![Check your answers](docs/screenshots/06-gds-check-answers.png) |

| Designer with Fluent UI 9 | Formula editor and help |
| --- | --- |
| ![Designer overview](docs/screenshots/10-designer-overview.png) | ![Expression editor](docs/screenshots/12-designer-logic.png) |

| Visual expression builder | New form/service in the designer |
| --- | --- |
| ![Visual expression builder](docs/screenshots/14-designer-visual-builder.png) | ![New form live preview](docs/screenshots/16-designer-new-form.png) |

| GOSS and Jadu vendor imports | Neutral renderer (converted Jadu package) |
| --- | --- |
| ![Vendor imports in the neutral corpus](docs/screenshots/17-neutral-vendor-imports.png) | ![Neutral GDS preview of the Jadu fixture](docs/screenshots/18-neutral-jadu-preview.png) |

| Handler-derived GOSS conditional fields | Neutral confirmation |
| --- | --- |
| ![GOSS neutral preview](docs/screenshots/19-neutral-goss-visibility.png) | ![Neutral check answers and confirmation](docs/screenshots/20-neutral-confirmation.png) |

More captures (validation, confirmation, compatibility layout, mobile) are in [`docs/screenshots`](docs/screenshots).

## Public compatibility corpus

The AchieveForms corpus in [`corpus/`](corpus) contains **17 public root forms**, **64 referenced subforms**, **148 sections**, **2,385 fields**, **19 field types** and **1,033 conditional expressions** retrieved by public GET requests on 22 December 2026.

- All 1,033 conditional expressions compile with the CrownForms expression engine.
- Every referenced subform resolves from the definition tree.
- Every form is instantiated, validated with empty and representative values, and server-rendered in GDS and compatibility modes.
- The full support and known-gaps declaration is generated as [`docs/compatibility.md`](docs/compatibility.md).

### Neutral and vendor corpus

[`corpus/vendor/`](corpus/vendor) holds additional GitHub-sourced fixtures:

- **2 real GOSS iCM XML exports** from `west-berkshire-council/goss-icm-forms` (`master` and `icm_v10`), containing pages, guidance, checkboxes, selects, regex validation, actions and JavaScript show/hide handlers.
- **1 generated Jadu XFP package** from `rf00132/JaduAutomatedFormBuilder` (no real Jadu exports were found publicly on GitHub), with pages, typed questions, choices, validation codes and submit/email actions.

`pnpm neutral:build` converts every fixture into `corpus/neutral/` and writes a manifest. Current totals: **20 neutral forms** (17 AchieveForms, 2 GOSS, 1 Jadu), **92 sections**, **3,055 fields**, **1,137 Crown Expression formulas** and **0 formula compilation errors**. Details, mappings, provenance and limitations are in [`docs/neutral.md`](docs/neutral.md) and [`corpus/vendor/README.md`](corpus/vendor/README.md).

## Quick start

Requirements: Node.js 22+ and pnpm 10.18.3.

```sh
pnpm install
pnpm dev          # playground at http://localhost:5173
```

```sh
pnpm build        # build core, renderer and playground
pnpm preview      # serve production playground at http://localhost:4173
pnpm test         # core, corpus/formula-builder, renderer tests
pnpm test:corpus  # public AchieveForms corpus suite
pnpm test:e2e     # Playwright flows + axe scans (run pnpm build first)
pnpm neutral:build   # convert all fixtures into corpus/neutral/ + manifest
pnpm matrix       # regenerate docs/compatibility.md from code + corpus
pnpm corpus:refresh  # re-fetch public AchieveForms definitions (network)
```

## Playground

`http://localhost:5173` offers:

- **Landing** - corpus statistics, filterable AchieveForms list, GOSS/Jadu neutral-import table, live public URL loader.
- **Preview** - full GOV.UK chrome, GDS wizard or compatibility layout, mock submission, collapsible live-state inspector. Nothing is submitted to the original service.
- **Neutral preview** - converted GOSS/Jadu (and all neutral snapshots) render through `NeutralFormRenderer` at `/?form=neutral:<id>`, with a neutral submission payload inspector.
- **Designer** - `Inspect` from the landing table, `Open designer` from preview, or `/?form=form-006&view=designer`.

### Designer capabilities

- Inspect sections, fields and loaded subform children in a filterable structure tree.
- Edit section names, root form/service name and description, labels, data names, field types, help text, defaults, mandatory/read-only/hidden/summary flags, choices, lookup settings and subform references/repeat settings.
- Add and delete fields/sections, move fields, add/delete choices.
- Edit existing formulas in a syntax-highlighted editor with context-aware identifier/function/operator completion, live syntax and result validation and tabbed formula help. Every one of the 1,033 conditional expressions in the corpus can be parsed into the recursive visual builder (shown here with a nested ANY group and function calls). The builder supports nested ALL/ANY/NOT groups, function calls as operands, condition operands, arithmetic calculations, boolean/negated operands and `is true`/`is false`/postfix operators, then regenerates valid AchieveForms syntax. See the [formula builder tests](apps/playground/test/formula-builder.test.ts).
- Create a new form/service from a generated AchieveForms definition, save drafts in browser storage, reload them, export JSON and import trees or single definitions.
- Live no-chrome preview updates from the working copy; previewing a dirty definition auto-saves a draft.

See [`docs/designer.md`](docs/designer.md) for details and current limits.

### Neutral platform (this milestone)

- **Neutral form model:** `crownforms/neutral v1` in `@crownforms/core`, with sections, groups/repeaters, choices, validation, submission config and vendor extensions.
- **Neutral formula language:** Crown Expression is typed and conventional (`and` binds tighter than `or`, `==` does not coerce), with a parser, formatter, evaluator, lazy `if`, dates, lists, casts, regex/string/collection built-ins and host functions/tokens. AchieveForms conditions are translated semantically, including its unusual equal `and`/`or` precedence.
- **Vendor converters on load/import:** `convertToNeutral()` accepts a neutral JSON document, an AchieveForms tree, GOSS iCM XML text or an unpacked Jadu XFP package path→content map. GOSS JavaScript handlers in a documented subset are symbolically translated into visibility formulas; unsupported JavaScript is preserved with warnings.
- **Neutral runtime and renderer:** `NeutralFormEngine` (validation, visibility, calculations, repeaters, summaries, payloads) and `NeutralFormRenderer` (GOV.UK wizard, error summary, check answers, confirmation).
- **Evidence:** 2 real GOSS exports and 1 Jadu package alongside the 17 AchieveForms trees; 20 neutral snapshots, 1,137 formulas all compiling, unit/SSR/E2E tests and axe scans. See [`docs/neutral.md`](docs/neutral.md).

The Fluent designer and AchieveForms compatibility preview still operate on the AchieveForms adapter; neutral-native designer authoring and vendor export are next steps.

## Repository layout

```
packages/core       @crownforms/core      - Achieve runtime, neutral model, Crown Expression, converters, neutral runtime, public resolver, support registry
packages/renderer   @crownforms/renderer  - GOV.UK components, page chrome, Achieve renderer and NeutralFormRenderer
apps/playground     @crownforms/playground - landing, GDS/neutral previews, state inspector, Fluent UI designer
corpus/             public AchieveForms definitions, vendor fixtures and generated neutral snapshots + manifests
scripts/            refresh corpus, build neutral corpus, generate compatibility matrix, capture screenshots
docs/               architecture, neutral format/adapters, designer guide, generated compatibility matrix, screenshots
```

Read [`docs/neutral.md`](docs/neutral.md) for the neutral model, Crown Expression, converter mappings, corpus evidence and limitations, and [`docs/architecture.md`](docs/architecture.md) for the overall design, expression semantics, rendering rules, security notes and verification approach.

## Use as a library

```tsx
import { CrownForm } from "@crownforms/renderer";
import type { FormTree } from "@crownforms/core";

const tree: FormTree = await fetch("/my-form.tree.json").then((response) => response.json());

<CrownForm
  tree={tree}
  mode="gds" // or "compatibility"
  onSubmit={async ({ payload }) => {
    // Send payload.submission to your own backend, then return { reference, message }.
    return { reference: "ABC-123" };
  }}
  page={{ serviceName: "Apply for a thing", phase: "beta" }}
/>
```

`CrownForm` renders the full GOV.UK page. Use `FormRenderer` with `chrome={false}` to embed the form without page chrome. `FormEngine` and the expression helpers can be used without React. No data leaves the browser unless you provide `onSubmit` (and a lookup adapter for lookup-backed fields).

Neutral forms (neutral JSON, AchieveForms trees, GOSS XML or an unpacked Jadu package) use `convertToNeutral` and `NeutralFormRenderer`:

```tsx
import { convertToNeutral } from "@crownforms/core";
import { NeutralFormRenderer } from "@crownforms/renderer";

const { form, issues } = convertToNeutral(achieveTreeOrGossXmlOrJaduFiles);
console.warn(`${issues.length} conversion warning(s)`);

<NeutralFormRenderer
  form={form}
  onSubmit={async ({ payload }) => {
    // payload.values is keyed by neutral field identifiers.
    return { reference: "ABC-123", message: "Thanks - your request was received." };
  }}
  page={{ serviceName: form.title ?? form.name, phase: "beta" }}
/>
```

See [`docs/neutral.md`](docs/neutral.md) for Crown Expression, the neutral model and converter details.

## Verification

```sh
pnpm test             # core unit, neutral formula/converter, builder and renderer tests
pnpm test:corpus      # all public AchieveForms forms: expressions, subforms, instantiation, validation, values
pnpm build && pnpm test:e2e  # browser flows, neutral imports, visual builder, drafts, axe WCAG 2.2 AA scans
```

Evidence is automated; it does not replace a manual accessibility and content audit before live use. See [`docs/compatibility.md`](docs/compatibility.md) for supported features and deliberate gaps (multi-stage processes, auth, payments, reCAPTCHA, file persistence, provider-specific integrations).

## Licence

This repository has **no open-source licence**. All rights are reserved by the repository owner. The original MIT licence was removed in v2 and no licence is granted for the new codebase. Third-party dependencies (including GOV.UK Frontend and Fluent UI) remain under their own licences. Public form definitions and vendor fixtures in `corpus/` remain subject to their source organisations' rights; see [`corpus/README.md`](corpus/README.md) and [`corpus/vendor/README.md`](corpus/vendor/README.md). The GOSS fixtures are published by West Berkshire Council under the Open Government Licence v2.0; the Jadu package is synthetic output generated for tests.
