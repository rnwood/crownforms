# CrownForms v2

A GDS-first e-forms engine, designer and compatibility lab for public Granicus **AchieveForms** definitions.

- **Default rendering:** GOV.UK Design System / GOV.UK Frontend 6.6.0 — one-thing-per-page flow, GDS error summary, check-your-answers, confirmation panel and canonical components.
- **Compatibility:** imports the AchieveForms JSON definition format (sections, fields, conditional rules, validation, repeatable subforms, lookups and submissions) with an opt-in **compatibility layout** mode.
- **Designer:** Fluent UI React Components v9 workspace to inspect, edit and create forms/services, including drafts, import/export, a syntax-highlighted formula editor with context-aware autocomplete, integrated formula help and a visual builder for nested conditions and function calls.
- **Evidence:** a versioned corpus of real public forms is verified by core, corpus, renderer, accessibility and Playwright end-to-end tests.

> This repository is a re-imagining and extension of the original CrownForms proof of concept, hosted on the `v2` branch. Legacy code remains in git history (master through October 2022). **No open-source licence applies to this repository**; see [Licence](#licence).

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

More captures (validation, confirmation, compatibility layout, mobile) are in [`docs/screenshots`](docs/screenshots).

## Public compatibility corpus

The corpus in [`corpus/`](corpus) contains **17 public root forms**, **64 referenced subforms**, **148 sections**, **2,385 fields**, **19 field types** and **1,033 conditional expressions** retrieved by public GET requests on 22 December 2026.

- All 1,033 conditional expressions compile with the CrownForms expression engine.
- Every referenced subform resolves from the definition tree.
- Every form is instantiated, validated with empty and representative values, and server-rendered in GDS and compatibility modes.
- The full support and known-gaps declaration is generated as [`docs/compatibility.md`](docs/compatibility.md).

## Quick start

Requirements: Node.js 22+ and pnpm 10.18.3.

```sh
pnpm install
pnpm dev          # playground at http://localhost:5173
```

```sh
pnpm build        # build core, renderer and playground
pnpm preview      # serve production playground at http://localhost:4173
pnpm test         # core unit tests + renderer tests
pnpm test:corpus  # public corpus suite
pnpm test:e2e     # Playwright flows + axe scans (run pnpm build first)
pnpm matrix       # regenerate docs/compatibility.md from code + corpus
pnpm corpus:refresh  # re-fetch public definitions (network)
```

## Playground

`http://localhost:5173` offers:

- **Landing** — corpus statistics, filterable list with provenance and source links, live public URL loader.
- **Preview** — full GOV.UK chrome, GDS wizard or compatibility layout, mock submission, collapsible live-state inspector. Nothing is submitted to the original service.
- **Designer** — `Inspect` from the landing table, `Open designer` from preview, or `/?form=form-006&view=designer`.

### Designer capabilities

- Inspect sections, fields and loaded subform children in a filterable structure tree.
- Edit section names, root form/service name and description, labels, data names, field types, help text, defaults, mandatory/read-only/hidden/summary flags, choices, lookup settings and subform references/repeat settings.
- Add and delete fields/sections, move fields, add/delete choices.
- Edit existing formulas in a syntax-highlighted editor with context-aware identifier/function/operator completion, live syntax and result validation and tabbed formula help. Every one of the 1,033 conditional expressions in the corpus can be parsed into the recursive visual builder (shown here with a nested ANY group and function calls). The builder supports nested ALL/ANY/NOT groups, function calls as operands, condition operands, arithmetic calculations, boolean/negated operands and `is true`/`is false`/postfix operators, then regenerates valid AchieveForms syntax. See the [formula builder tests](apps/playground/test/formula-builder.test.ts).
- Create a new form/service from a generated AchieveForms definition, save drafts in browser storage, reload them, export JSON and import trees or single definitions.
- Live no-chrome preview updates from the working copy; previewing a dirty definition auto-saves a draft.

See [`docs/designer.md`](docs/designer.md) for details and current limits.

### Next platform milestone

The current v2 branch is deliberately AchieveForms-compatible all the way through its authoring model. The next milestone moves CrownForms onto:

- a **neutral, best-of-breed form definition format** as the canonical authoring/runtime model;
- a **neutral formula language and runtime**, designed on its own merits rather than inheriting AchieveForms conventions (including its unusual `and`/`or` precedence);
- **converters on load/import** for AchieveForms, Jadu Forms and GOSS iCM forms, so all three become adapters into the neutral model rather than dialects the runtime has to speak.

Existing AchieveForms import/edit behaviour remains covered by the tests while that work lands.

## Repository layout

```
packages/core       @crownforms/core      — types, expression engine, runtime, public resolver, support registry
packages/renderer   @crownforms/renderer  — GOV.UK components, page chrome, React 19 form renderer
apps/playground     @crownforms/playground — landing, GDS preview, state inspector, Fluent UI designer
corpus/             checked-in public definitions + manifest + provenance
scripts/            refresh corpus, generate compatibility matrix, capture screenshots
docs/               architecture, designer guide, generated compatibility matrix, screenshots
```

Read [`docs/architecture.md`](docs/architecture.md) for the design, expression semantics, rendering rules, security notes and verification approach.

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

## Verification

```sh
pnpm test             # expression, engine and renderer unit/integration tests
pnpm test:corpus      # all public forms: expressions, subforms, instantiation, validation, values
pnpm build && pnpm test:e2e  # browser flows, visual builder, draft persistence, axe WCAG 2.2 AA scans
```

Evidence is automated; it does not replace a manual accessibility and content audit before live use. See [`docs/compatibility.md`](docs/compatibility.md) for supported features and deliberate gaps (multi-stage processes, auth, payments, reCAPTCHA, file persistence, provider-specific integrations).

## Licence

This repository has **no open-source licence**. All rights are reserved by the repository owner. The original MIT licence was removed in v2 and no licence is granted for the new codebase. Third-party dependencies (including GOV.UK Frontend and Fluent UI) remain under their own licences. Public form definitions in `corpus/` remain subject to their source organisations' rights; see [`corpus/README.md`](corpus/README.md).
