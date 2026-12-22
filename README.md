# CrownForms

A GDS-first e-forms platform built on one **common form format**, one **expression language (Crown Expression)**, and converters for **AchieveForms**, **GOSS iCM**, **Jadu XFP** and **Power Pages** definitions.

- **Common form format:** `crownforms/form v1` is the canonical model, with typed fields, repeaters, lookups, validation, submission settings, Crown Expression formulas and general multi-stage flows (form steps, conditions, redirects, actions and confirmation). Source definitions are converted when loaded or imported; platform quirks stay in the converters.
- **Converters:** AchieveForms JSON trees; GOSS iCM XML exports (including symbolic translation of JavaScript handlers and `updateFieldValue` assignments); Jadu XFP packages from both the real Jadu Library exports and the builder format, including ZIP archives; Power Pages ALM YAML for the classic/standard data model and the modern/enhanced-data-model layouts (simple and multistep forms, metadata, optional entity schema).
- **Reverse export:** common-format forms can be exported as AchieveForms trees or as Power Pages packages in classic or modern layout (ZIP or files).
- **Default rendering:** GOV.UK Design System / GOV.UK Frontend 6.6.0 — one-thing-per-page flow, GDS error summary, check-your-answers, confirmation panel and canonical components. `FormRenderer` renders converted forms and flows, including lookup-backed choices; the AchieveForms renderer keeps GDS and an opt-in **compatibility layout**.
- **Designers:** a Fluent UI v9 workspace to inspect and edit AchieveForms definitions, and a **React Flow flow designer** for common-format services: tidy layered layout, separate handles for default and conditional routes, the syntax-highlighted Crown Expression editor for conditions/routes/field logic, field editing, local drafts, import/export, live preview and live form-state inspection in the preview panel.
- **Default host:** `@crownforms/host` runs production-ready public forms with a SQLite authoritative store, built-in `ServerFormRenderer` UI, admin console with fake role login, outbox worker, retention, backups and CLI; the common engine and renderer packages remain optional for embedding into other contexts.
- **Evidence:** a sample library of real public AchieveForms forms, GOSS iCM exports, Jadu Library exports and Power Pages ALM forms, verified by core, sample-library, renderer, host, accessibility and Playwright tests.

> This repository is a re-imagining and extension of the original CrownForms proof of concept. Legacy code remains in git history (master through October 2022). **No open-source licence applies to this repository**; see [Licence](#licence).

## Screenshots

| GDS preview of a real public form | Check your answers |
| --- | --- |
| ![Housing disrepair enquiry — GDS preview](docs/screenshots/03-gds-wizard-step-2.png) | ![Check your answers](docs/screenshots/06-gds-check-answers.png) |

| Designer with Fluent UI 9 | Expression editor and formula help |
| --- | --- |
| ![Designer overview](docs/screenshots/10-designer-overview.png) | ![Expression editor](docs/screenshots/12-designer-logic.png) |

| Visual expression builder | New form in the designer |
| --- | --- |
| ![Visual expression builder](docs/screenshots/14-designer-visual-builder.png) | ![New form live preview](docs/screenshots/16-designer-new-form.png) |

| Imports from other platforms | Converted Jadu Library form in the common renderer |
| --- | --- |
| ![Imports from other platforms](docs/screenshots/17-form-vendor-imports.png) | ![Converted Jadu form preview](docs/screenshots/18-form-jadu-preview.png) |

| GOSS conditional fields derived from handlers | Confirmation |
| --- | --- |
| ![GOSS converted preview](docs/screenshots/19-form-goss-visibility.png) | ![Check answers and confirmation](docs/screenshots/20-form-confirmation.png) |

| Converted Power Pages multistep flow in React Flow | Converted Power Pages form in the common renderer |
| --- | --- |
| ![React Flow flow designer for a converted Power Pages multistep form](docs/screenshots/21-flow-designer-powerpages.png) | ![Converted Power Pages multistep form preview](docs/screenshots/22-form-powerpages-flow.png) |

| Power Pages condition branch (eligible step) | New service in the React Flow designer |
| --- | --- |
| ![Converted form after taking the Power Pages condition branch](docs/screenshots/23-form-powerpages-eligible-step.png) | ![React Flow designer for a new service](docs/screenshots/24-flow-designer-new-service.png) |

| Flow designer condition with the expression editor | Modern Power Pages export option |
| --- | --- |
| ![Flow designer layout and Crown Expression editor](docs/screenshots/25-flow-designer-expression.png) | ![Landing page converted totals and imports](docs/screenshots/26-landing-imports.png) |

More captures (validation, confirmation, compatibility layout, mobile) are in [`docs/screenshots`](docs/screenshots).

## Compatibility and documentation

- **[docs/compatibility.md](docs/compatibility.md)** — feature-by-feature compatibility for each platform, with links to its own documentation: every AchieveForms field type, operator and function; the GOSS field and helper-function library; Jadu XFP components, logic, branching, rules, actions and prefills; and Power Pages classic and enhanced data model properties, step types and condition operators.
- **[docs/form-format.md](docs/form-format.md)** — the common form format, flow model, Crown Expression, converter/exporter behaviour, flow designer and remaining boundaries.
- **[docs/architecture.md](docs/architecture.md)** - repository design, runtime rendering rules, security notes and verification.
- **[docs/authoritative-backend.md](docs/authoritative-backend.md)** - server-authoritative API, store contract, outbox, client and `ServerFormRenderer`.
- **[docs/host.md](docs/host.md)** - default host: SQLite store, built-in UI, CLI, outbox worker, retention, backups and deployment notes.
- **[docs/designer.md](docs/designer.md)** - using the AchieveForms designer.

## Sample library

The checked-in sample library in [`corpus/`](corpus) has two parts.

### Public AchieveForms forms

**17 public root forms**, **64 referenced subforms**, **148 sections**, **2,385 fields**, **19 field types** and **1,033 conditional expressions**, saved from public page requests on 22 December 2026. All conditional expressions compile, every subform resolves, and every form is instantiated, validated and rendered in both GDS and compatibility modes.

### Other platform imports

[`corpus/vendor/`](corpus/vendor) holds public definitions from other platforms:

- **2 real GOSS iCM XML exports** from `west-berkshire-council/goss-icm-forms` (`master` and `icm_v10`), including pages, guidance, checkboxes, selects, validation, actions and JavaScript handlers.
- **4 Jadu packages**: **3 real exports from the Jadu Library** ([jadu/Library](https://github.com/jadu/Library), CC BY-SA 4.0) — Basic Complaints Form, Antisocial Behaviour Nuisance Report and Coronavirus business grant — covering hashed component ids, nested and conditional sections, a repeatable section, maths logic, rule conditions, placeholders and action templates; plus **1 generated package** from `rf00132/JaduAutomatedFormBuilder` covering the builder export shape.
- **5 Power Pages forms**: **3 real forms from the ALM starter-portal sample** in `sundayaz400/az400additionalfiles` (MIT) — two basic forms (`Job posting`, `New ticket`) and one multistep `Application` form with a conditional branch — plus **2 authored examples** (`Contact Us`, `Service Application`) that add metadata, entity schema, typed fields, conditions, redirects and success messages. The starter portal references Dataverse forms by name and contains no field metadata, so those three forms convert with flow but zero fields.

`pnpm form:build` converts everything into `corpus/converted/` and writes a manifest. Current totals: **28 forms** (17 AchieveForms, 2 GOSS, 4 Jadu, 5 Power Pages), **109 sections**, **3,146 fields** (2,431 input fields), **1,156 Crown Expression formulas**, **140 flow stages**, **72 actions**, **77 conversion warnings** and **0 formula compilation errors**. See [`docs/form-format.md`](docs/form-format.md) and [`corpus/vendor/README.md`](corpus/vendor/README.md).

## Quick start

Requires Node.js 24+ and pnpm 10.18.3.

```sh
pnpm install
pnpm dev               # playground at http://localhost:5173
```

```sh
pnpm build             # build core, server, renderer, host and playground
pnpm preview           # serve production playground at http://localhost:4173
pnpm host -- --database ./crownforms.sqlite --forms ./forms --port 3000  # default host
pnpm test              # core, server, renderer, host, formula-builder and playground tests
pnpm test:corpus       # public AchieveForms sample suite
pnpm test:e2e          # Playwright journeys + axe scans (run pnpm build first)
pnpm form:build        # convert all source definitions into corpus/converted/ + manifest
pnpm matrix            # regenerate docs/compatibility.md and docs/compatibility.json
pnpm corpus:refresh    # re-fetch public AchieveForms definitions (network)
```

## Playground

`http://localhost:5173` offers:

- **Landing** — sample library statistics, filterable AchieveForms list, a table of GOSS/Jadu/Power Pages imports with conversion totals and warnings, live public URL loader, and a **New service flow (React Flow)** button.
- **Preview** — full GOV.UK page chrome, GDS wizard or compatibility layout, mock submission and a collapsible live-state inspector. Nothing is sent to the original service.
- **Converted preview** — GOSS, Jadu and Power Pages forms (plus all converted examples and local drafts) render through `FormRenderer` at `/?form=form:<id>`, with flow steps, lookup choices and a submission-payload inspector.
- **Flow designer** - `/?form=form:<id>&view=flow` (or `/?form=form:new&view=flow`) opens the React Flow designer: drag stages, connect default and conditional routes, edit conditions and field logic with the expression editor, edit fields and actions, save drafts, import/export JSON, export AchieveForms JSON or a Power Pages ZIP (classic or modern), and preview the live flow. Imported forms with unimplemented functions or unmapped scripts show an Implementation warnings banner; each warning jumps to and highlights its stage, field, route or action in the designer.
- **AchieveForms designer** — `Inspect` from the landing table, `Open designer` from preview, or `/?form=form-006&view=designer`.

### AchieveForms designer capabilities

- Inspect sections, fields and loaded subform children in a filterable structure tree.
- Edit section names, form name and description, labels, data names, field types, help text, defaults, mandatory/read-only/hidden/summary flags, choices, lookup settings and subform references/repeat settings.
- Add/delete fields and sections, move fields, add/delete choices.
- Edit conditions in the expression editor with syntax highlighting, context-aware completion, live validation/result preview, formula help and an inline visual builder for nested ALL/ANY/NOT groups, function calls, calculations and operands - covering all 1,033 AchieveForms conditional expressions in the sample library. Conditions show a compact current-formula summary; editing and details open in a focused dialog.
- Create a new form definition, keep local drafts, export JSON and import a form tree or single definition.

See [`docs/designer.md`](docs/designer.md) for the AchieveForms designer and [`docs/form-format.md`](docs/form-format.md) for the React Flow flow designer.

## Repository layout

```text
packages/core       @crownforms/core      - AchieveForms runtime, common format, Crown Expression, converters, script plans, FormEngine/FormApi and authority session logic
packages/server     @crownforms/server    - authoritative backend service, HTTP handler, sessions, server lookups/actions/submissions, store contract and outbox types
packages/host       @crownforms/host      - default host: SQLite store, built-in ServerFormRenderer UI, cookie/pluggable auth, outbox worker, retention, backups, CLI
packages/renderer   @crownforms/renderer  - GOV.UK components, page chrome, AchieveForms renderer, FormRenderer and ServerFormRenderer
apps/playground     @crownforms/playground - landing, previews, state inspector, Fluent UI designer, React Flow flow designer
corpus/             public AchieveForms definitions, platform examples (GOSS/Jadu/Power Pages), converted examples + manifests
scripts/            refresh sample sources, convert the sample library, generate compatibility matrix, capture screenshots
docs/               architecture, format/adapters, designer guide, generated compatibility notes, screenshots
```

## Use as a library

```tsx
import { AchieveForm } from "@crownforms/renderer";
import type { FormTree } from "@crownforms/core";

const tree: FormTree = await fetch("/my-form.tree.json").then((response) => response.json());

<AchieveForm
  tree={tree}
  mode="gds" // or "compatibility"
  onSubmit={async ({ payload }) => {
    // Send payload.submission to your own backend, then return { reference, message }.
    return { reference: "ABC-123" };
  }}
  page={{ serviceName: "Apply for a thing", phase: "beta" }}
/>
```

`AchieveForm` renders the full GOV.UK page. Use `AchieveFormRenderer` with `chrome={false}` to embed the form without page chrome. `AchieveFormEngine` and the expression helpers can be used without React. No data leaves the browser unless you provide `onSubmit` (and a lookup adapter for lookup-backed fields).

Common-format forms (from JSON, an AchieveForms tree, GOSS XML, a Jadu package or Power Pages files) use `convertToForm` / `convertAllToForm` and `FormRenderer`:

```tsx
import { convertAllToForm, convertToForm, exportToPowerPagesZip } from "@crownforms/core";
import { FormRenderer } from "@crownforms/renderer";

// Accepts common-format JSON, an AchieveForms tree, GOSS XML text, an unpacked
// or zipped Jadu package, or an unpacked Power Pages source map.
const { form, issues } = convertToForm(achieveTreeOrGossXmlOrJaduFilesOrPowerPagesFiles);
console.warn(`${issues.length} conversion warning(s)`);

<FormRenderer
  form={form}
  engineOptions={{ lookupAdapter: async ({ lookup }) => loadChoices(lookup.source) }}
  onSubmit={async ({ payload }) => {
    // payload.values is keyed by field identifiers; payload.actions lists the
    // flow actions on the active path for the host to perform.
    return { reference: "ABC-123", message: "Thanks - your request was received." };
  }}
  page={{ serviceName: form.title ?? form.name, phase: "beta" }}
/>
```

Power Pages packages can contain several forms: use `convertAllToForm(files)`. Reverse export functions are `exportToAchieveTree(form)`, `exportToPowerPages(form, { schema: "classic" | "modern" })` / `exportToPowerPagesZip(...)`, `exportToGoss(form)` / `exportToGossXml(form)`, and `exportToJaduFiles(form)` / `exportToJaduZip(form)`. See [`docs/form-format.md`](docs/form-format.md) for Crown Expression, flows, the JavaScript API, converters and export details.

### Scripting a rendered form

`FormRenderer` binds a framework-independent `FormApi` from `@crownforms/core` (values, field state, repeaters, validation, variables, custom functions, flow navigation, events and submission):

```tsx
import { getFormApi, FormRenderer } from "@crownforms/renderer";

<FormRenderer
  form={form}
  onReady={(api) => {
    api.on("change", ({ changed }) => console.log("changed", changed));
    api.setFieldHint("fullName", "As shown on your ID");
  }}
  onSubmit={handleSubmit}
/>;

// Later, outside React:
const api = getFormApi(); // reads the formApi property on [data-form-id]
api?.setFieldValue("fullName", "Ada Lovelace");
api?.on("submitted", ({ result }) => console.log(result));
```

The same API is available through the `onReady` prop, an `apiRef`, and the DOM `formApi` property; the playground exposes it as `window.crownForms`. The full method, state and event list, plus vendor API mappings, is in [`docs/form-format.md`](docs/form-format.md#javascript-api) and [`docs/compatibility.md`](docs/compatibility.md).

## Verification

```sh
pnpm test                    # core, authoritative server, formula-builder and renderer tests
pnpm test:corpus             # all public AchieveForms forms: expressions, subforms, instantiation, validation, values
pnpm build && pnpm test:e2e  # browser journeys, converted imports, flow designer, visual builder, drafts, axe WCAG 2.2 AA scans
```

For production forms where users must not bypass conditions, calculations or flow steps, use the [default host](docs/host.md) (`@crownforms/host`): SQLite persistence, built-in `ServerFormRenderer` UI and the authoritative `/v1` API. For embedding into an existing app, see [`docs/authoritative-backend.md`](docs/authoritative-backend.md): run `@crownforms/server` as the authority and render with `ServerFormRenderer` plus `createFormAuthorityClient`.

Automated evidence does not replace a manual accessibility and content audit before live use. [`docs/compatibility.md`](docs/compatibility.md) lists supported features and deliberate gaps for each source platform.

## Licence

This repository has **no open-source licence**. All rights are reserved by the repository owner. The original MIT licence was removed in v2 and no licence is granted for the new codebase. Third-party dependencies (including GOV.UK Frontend, Fluent UI and React Flow) remain under their own licences. Public form definitions and platform examples in `corpus/` remain subject to their source organisations' rights; see [`corpus/README.md`](corpus/README.md) and [`corpus/vendor/README.md`](corpus/vendor/README.md). The GOSS examples are published by West Berkshire Council under the Open Government Licence v2.0; the Power Pages starter-portal files are from the MIT-licensed `sundayaz400/az400additionalfiles` repository; the Jadu Library examples are under CC BY-SA 4.0 ([attribution](corpus/vendor/jadu/library/README.md)); the Power Pages `synthetic-metadata` files and the generated Jadu package are synthetic test data.
