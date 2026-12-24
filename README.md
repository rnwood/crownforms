# CrownForms

A GDS-first e-forms platform built on one **common form format**, one **expression language (Crown Expression)**, and converters for **Service Designer** (Granicus **Service Request Management – UK**), **GOSS iCM**, **Jadu XFP** and **Power Pages** definitions.

> **Granicus naming:** Granicus now calls its UK service-request platform **Service Request Management – UK** (formerly govService/Firmstep) and its form builder and forms **Service Designer** (previously Forms). This documentation and the UI use the current names; internal code identifiers, the `achieveforms` format key, filenames and legacy Granicus page URL paths keep their historical spelling for compatibility.

- **Common form format:** `crownforms/form v1` is the canonical model, with typed fields, repeaters, lookups, validation, submission settings, Crown Expression formulas and general multi-stage flows (form steps, conditions, redirects, actions and confirmation). Source definitions are converted when loaded or imported; platform quirks stay in the converters.
- **Converters:** Service Designer JSON trees; GOSS iCM XML exports (including symbolic translation of JavaScript handlers and `updateFieldValue` assignments); Jadu XFP packages from both the real Jadu Library exports and the builder format, including ZIP archives; Power Pages ALM YAML for the classic/standard data model and the modern/enhanced-data-model layouts (simple and multistep forms, metadata, optional entity schema).
- **Reverse export:** common-format forms can be exported as Service Designer trees or as Power Pages packages in classic or modern layout (ZIP or files).
- **Default rendering:** GOV.UK Design System / GOV.UK Frontend 6.6.0 — one-thing-per-page flow, GDS error summary, check-your-answers, confirmation panel and canonical components. `FormRenderer` renders converted forms and flows, including lookup-backed choices; the Service Designer renderer keeps GDS and an opt-in **compatibility layout**.
- **Designer and flow editor:** reusable `@crownforms/designer` workspace with a Fluent UI v9 Service Designer: a full-width live preview beside the selected item's inspector, a filterable floating structure tree, form/section/field editing, move fields and sections, the unified condition dialog with CodeMirror 6 syntax-highlighted Crown Expression editor and visual builder, choices editor, host lookup editor (data source picker, run policy, static-or-`fx` input rows, result mapping, cache/no-results and test lookup), hidden-at-runtime preview markers, click-to-select and selected-item highlighting/scrolling. Every suitable property is a static value by default with a universal split formula control: the main **fx** segment enables/edits the existing expression editor (highlighted while active), and the adjacent **X** segment appears only while active to revert that property to static mode; expression-only properties use the same active **fx** segment with no extra badges. The default host opens each service on its **Flow** editor first: a React Flow (`@xyflow/react`) node canvas with draggable stages, connection handles, obvious Edit form / Edit step / Add route / Add action node buttons, a step inspector for routes, conditions and connector-backed flow actions (Email/HTTP/submit connector picker, phase, static-or-`fx` config and dry-run preview), auto-layout and Back to flow navigation; **Edit form** jumps from a form step into the form editor. Examples can be imported into it.
- **Default host:** `@crownforms/host` runs production-ready public forms with a SQLite authoritative store, built-in `ServerFormRenderer` UI, configurable login and external identity providers, embeddable iframe/web-component forms, a Fluent UI v9 admin console with fake development login, a combined services-and-flows tree grid with flow columns/filters, example import dialog, flow editor first with the integrated form editor (embed, access, versions), host **Data sources** and **Connectors** catalogues (static/SQLite/HTTP JSON/GraphQL/OData/SOAP/LDAP lookup sources with rich rows, caching, SSRF protection, metadata/introspection discovery, WSDL/MTOM/WS-Security/WS-Addressing, LDAP paging/sort/VLV/SASL, legacy alias mapping and generated mock static sources with editable per-property type suggestions using Faker; SMTP email, HTTP/webhook, synchronous submit and LDAP directory action connectors with outbox execution, dry-run previews, OAuth2 API-key/basic/mTLS/AWS SigV4 auth profiles, presigned URLs and credential-provider chains, guardrails and secret redaction), built-in Global Admin / All Authenticated Users / Anonymous Users principals with additive top-level, container and form grants, explicit and implicit IdP team membership, identity provider management, submissions/outbox/sessions/maintenance screens, outbox worker, retention, backups and CLI; the common engine, renderer, designer and server packages remain optional for embedding into other contexts.
- **Evidence:** a sample library of real public Service Designer forms, GOSS iCM exports, Jadu Library exports and Power Pages ALM forms, verified by core, sample-library, renderer, host, accessibility and Playwright tests.

> This repository is a re-imagining and extension of the original CrownForms proof of concept. Legacy code remains in git history (master through October 2022). **No open-source licence applies to this repository**; see [Licence](#licence).

## Screenshots

The captures below are refreshed from the default host with `pnpm screenshots` (set `HOST_URL` to target another running host). For the complete, filterable, annotated gallery with highlight overlays and maintenance instructions, open **[docs/screenshots/index.html](docs/screenshots/index.html)** (markdown index: [docs/screenshots/gallery.md](docs/screenshots/gallery.md)); it is generated from [`docs/screenshots/manifest.json`](docs/screenshots/manifest.json) with `pnpm docs:gallery`. Dedicated user-guide captures are refreshed with `pnpm screenshots:guide`.

### Public forms and GOV.UK rendering

| Server-authoritative public form | Check your answers |
| --- | --- |
| ![Default host public form](docs/screenshots/27-host-public-form.png) | ![Default host check your answers](docs/screenshots/28b-host-public-check-answers.png) |

| Submitted confirmation |
| --- |
| ![Default host confirmation](docs/screenshots/28-host-public-confirmation.png) |

### Default host admin console

| Fake development sign-in | Overview dashboard |
| --- | --- |
| ![Host admin login](docs/screenshots/29-host-admin-login.png) | ![Host admin overview](docs/screenshots/30-host-admin-overview.png) |

| Services & flows tree grid | Complete row action list |
| --- | --- |
| ![Host admin services and flows](docs/screenshots/31-host-admin-forms-containers.png) | ![Host admin row actions](docs/screenshots/31c-host-admin-row-actions.png) |

| Collapsed sidebar rail | Import example dialog |
| --- | --- |
| ![Collapsed host admin sidebar](docs/screenshots/31d-host-admin-sidebar-collapsed.png) | ![Import example dialog](docs/screenshots/31b-host-admin-import-example.png) |

| Suggested mock data sources on example import |
| --- |
| ![Create mock data sources dialog](docs/screenshots/66-host-admin-import-mock-sources.png) |

| Flow editor opens first | Flow editor step editor |
| --- | --- |
| ![Host admin flow editor](docs/screenshots/32a-host-admin-flow-editor.png) | ![Host admin flow step editor](docs/screenshots/32e-host-admin-flow-step-editor.png) |

| Connector-backed flow action | Lookup field editor and test |
| --- | --- |
| ![Host admin flow action connector](docs/screenshots/54-host-admin-flow-action-connector.png) | ![Host admin lookup editor](docs/screenshots/55-host-admin-lookup-editor.png) |

| Data sources and alias mapping | Data source test |
| --- | --- |
| ![Host admin data sources](docs/screenshots/52-host-admin-data-sources.png) | ![Host admin data source test](docs/screenshots/52b-host-admin-data-source-test.png) |

| Action connectors | Connector dry-run |
| --- | --- |
| ![Host admin connectors](docs/screenshots/53-host-admin-connectors.png) | ![Host admin connector dry-run](docs/screenshots/53b-host-admin-connector-dry-run.png) |

| Form editor and live preview | Structure overlay |
| --- | --- |
| ![Host admin form editor](docs/screenshots/32-host-admin-form-designer.png) | ![Host admin structure overlay](docs/screenshots/32c-host-admin-designer-structure.png) |

| Selected field highlighted and scrolled into view | Conditions summary |
| --- | --- |
| ![Host admin designer field selected](docs/screenshots/32b-host-admin-form-designer-field.png) | ![Host admin designer conditions](docs/screenshots/33-host-admin-designer-conditions.png) |

| Condition dialog | Visual expression builder |
| --- | --- |
| ![Host admin condition dialog](docs/screenshots/34-host-admin-designer-condition-dialog.png) | ![Host admin visual builder](docs/screenshots/35-host-admin-designer-visual-builder.png) |

### Example forms end-to-end

Imported examples exercised through the full admin and public journeys: generated mock lookup sources, public lookup selection, check your answers and confirmation.

| Imported mock lookup sources | Generated mock values in the public form |
| --- | --- |
| ![Mock data sources for imported bin collection example](docs/screenshots/67-example-demo-bin-collection-mock-sources.png) | ![Bin collection public lookup with generated values](docs/screenshots/69-example-bin-collection-public-lookup.png) |

| Check your answers | Confirmation |
| --- | --- |
| ![Bin collection check your answers](docs/screenshots/70-example-bin-collection-check-answers.png) | ![Bin collection confirmation](docs/screenshots/71-example-bin-collection-confirmation.png) |

| Jadu Blue Badge public form | Blue Badge check your answers | Blue Badge confirmation |
| --- | --- | --- |
| ![Blue Badge public form](docs/screenshots/72-example-blue-badge-public.png) | ![Blue Badge check your answers](docs/screenshots/73-example-blue-badge-check-answers.png) | ![Blue Badge confirmation](docs/screenshots/74-example-blue-badge-confirmation.png) |

### User-guide integration, importer and admin captures

Refreshed with `pnpm screenshots:guide`. These illustrate the user-guide recipes in [docs/user-guide/01-designing-forms.md](docs/user-guide/01-designing-forms.md) and [docs/user-guide/05-access-security-and-deployment.md](docs/user-guide/05-access-security-and-deployment.md).

| Protocol data sources (GraphQL, OData, SOAP, LDAP) | Connectors: OAuth2, AWS SigV4, SOAP, LDAP |
| --- | --- |
| ![Protocol data sources](docs/screenshots/88-guide-admin-data-sources-protocols.png) | ![Auth and protocol connectors](docs/screenshots/89-guide-admin-connectors-auth-protocols.png) |

| SOAP connector dry-run: WS-Addressing and redacted WS-Security | Designer: Contact Form 7 import with conversion issues |
| --- | --- |
| ![SOAP connector dry-run](docs/screenshots/90-guide-connector-dry-run-soap-ws.png) | ![Contact Form 7 import issues](docs/screenshots/91-guide-designer-import-contact-form7-issues.png) |

### Recent flow, process-case and call-centre dashboard features

Captured from the default host using the authored Service Designer process/case fixture.

| Admin Analytics queue dashboard | Queue and assignee workload tables | SLA, priority and assignee workload |
| --- | --- | --- |
| ![Admin Analytics queue dashboard](docs/screenshots/75-admin-analytics-queue-dashboard.png) | ![Queue dashboard tables](docs/screenshots/79-admin-analytics-queue-tables.png) | ![SLA priority and assignee workload](docs/screenshots/76-admin-analytics-sla-assignee-workload.png) |

| Flow editor with parallel branches | Process case detail with generated tasks and SLA |
| --- | --- |
| ![Flow editor parallel branches](docs/screenshots/77-admin-flow-editor-parallel-branches.png) | ![Case detail process tasks](docs/screenshots/78-admin-case-detail-process-tasks.png) |

### Expression editor

Refreshed with `pnpm screenshots:expression` against a running host.

| Field path completion | Function completion |
| --- | --- |
| ![Expression field completion](docs/screenshots/46-expression-field-completion.png) | ![Expression function completion](docs/screenshots/47-expression-function-completion.png) |

| Signature help | Caret help on a function |
| --- | --- |
| ![Expression signature help](docs/screenshots/48-expression-signature-help.png) | ![Expression caret help](docs/screenshots/49-expression-caret-help.png) |

| Operator completion | Caret help on a field |
| --- | --- |
| ![Expression operator completion](docs/screenshots/50-expression-operator-completion.png) | ![Expression field caret help](docs/screenshots/51-expression-field-caret-help.png) |

| Form details tab | Versions tab |
| --- | --- |
| ![Host admin form details](docs/screenshots/37-host-admin-form-details.png) | ![Host admin form versions](docs/screenshots/37d-host-admin-form-versions.png) |

| Embed tab | Access & settings tab |
| --- | --- |
| ![Host admin designer embed](docs/screenshots/37b-host-admin-designer-embed.png) | ![Host admin designer access](docs/screenshots/37c-host-admin-designer-access.png) |

| Permissions & access | People & teams |
| --- | --- |
| ![Host admin permissions](docs/screenshots/43-host-admin-permissions.png) | ![Host admin people and teams](docs/screenshots/44-host-admin-people-teams.png) |

| Teams and implicit membership | Identity providers |
| --- | --- |
| ![Host admin teams](docs/screenshots/44b-host-admin-teams.png) | ![Host admin identity providers](docs/screenshots/45-host-admin-identity-providers.png) |

| Submissions | Submission detail |
| --- | --- |
| ![Host admin submissions](docs/screenshots/38-host-admin-submissions.png) | ![Host admin submission detail](docs/screenshots/39-host-admin-submission-detail.png) |

| Outbox monitor | Sessions |
| --- | --- |
| ![Host admin outbox](docs/screenshots/40-host-admin-outbox.png) | ![Host admin sessions](docs/screenshots/41-host-admin-sessions.png) |

### Static and `fx` property authoring

Property controls are static values by default. Every formula-capable property uses the same split button: the main **fx** segment enables and edits the existing CodeMirror expression editor (highlighted while active), and the adjacent **X** segment appears only while active to revert that property to static mode. Expression-only properties use the same highlighted **fx** control with no duplicate badge. Required, Read only, Initially hidden and Include in summary each combine their static switch with a condition under the same control. Section validation messages and flow action config values (email fields, HTTP path/method, query/payload values, redirect URL/message) use the same split static/fx control.

| Static text property | Static select property | Combined switch and fx controls |
| --- | --- | --- |
| ![Static text property](docs/screenshots/56-property-static-text.png) | ![Static select property](docs/screenshots/57-property-static-select.png) | ![Static switch properties](docs/screenshots/58-property-static-switches.png) |

| Static text with fx button | Switched to fx expression |
| --- | --- |
| ![Static property with fx](docs/screenshots/59-property-static-with-fx.png) | ![Property in fx expression mode](docs/screenshots/60-property-fx-expression.png) |

| Static and fx number/date bounds | Expression-only validation condition |
| --- | --- |
| ![Static and fx bounds](docs/screenshots/61-property-number-bound-static-and-fx.png) | ![Condition editor formula mode](docs/screenshots/63-property-condition-editor-fx.png) |

| Lookup input static and fx rows | Flow action static and fx fields |
| --- | --- |
| ![Lookup inputs static and fx](docs/screenshots/64-property-lookup-inputs-static-and-fx.png) | ![Flow action static and fx](docs/screenshots/65-property-action-static-and-fx.png) |

| Maintenance, backup and retention | |
| --- | --- |
| ![Host admin maintenance](docs/screenshots/42-host-admin-maintenance.png) | |

## Compatibility and documentation

- **[docs/user-guide/README.md](docs/user-guide/README.md)** - task-oriented user guide for form editors, case/operations teams, administrators and platform engineers, with a [feature coverage matrix](docs/user-guide/feature-matrix.md) and annotated [screenshot gallery](docs/screenshots/index.html): designing forms and flows, presentation/theming/confirmation templates, public forms/payments/offline, operations/cases/analytics, and access/security/deployment.
- **[docs/compatibility.md](docs/compatibility.md)** - feature-by-feature compatibility for each platform, with links to its own documentation: every Service Designer field type, operator and function; the GOSS field and helper-function library; Jadu XFP components, logic, branching, rules, actions and prefills; and Power Pages classic and enhanced data model properties, step types and condition operators.
- **[docs/form-format.md](docs/form-format.md)** - the common form format, flow model, Crown Expression, converter/exporter behaviour and remaining boundaries.
- **[docs/architecture.md](docs/architecture.md)** - repository design, runtime rendering rules, security notes and verification.
- **[docs/authoritative-backend.md](docs/authoritative-backend.md)** - server-authoritative API, store contract, outbox, client and `ServerFormRenderer`.
- **[docs/host.md](docs/host.md)** - default host: SQLite store, built-in UI, CLI, outbox worker, retention, backups and deployment notes.
- **[docs/designer.md](docs/designer.md)** - using Service Designer.
- **[ROADMAP.md](ROADMAP.md)** - catalog of popular form/service builders, remaining source-platform and runtime gaps, and the prioritised delivery plan.

## Sample library

The checked-in sample library in [`corpus/`](corpus) has two parts.

### Public Service Designer forms

**17 public root forms**, **64 referenced subforms**, **148 sections**, **2,385 fields**, **19 field types** and **1,033 conditional expressions**, saved from public page requests on 22 December 2026. All conditional expressions compile, every subform resolves, and every form is instantiated, validated and rendered in both GDS and compatibility modes.

### Other platform imports

[`corpus/vendor/`](corpus/vendor) holds public definitions from other platforms:

- **2 real GOSS iCM XML exports** from `west-berkshire-council/goss-icm-forms` (`master` and `icm_v10`), including pages, guidance, checkboxes, selects, validation, actions and JavaScript handlers.
- **4 Jadu packages**: **3 real exports from the Jadu Library** ([jadu/Library](https://github.com/jadu/Library), CC BY-SA 4.0) — Basic Complaints Form, Antisocial Behaviour Nuisance Report and Coronavirus business grant — covering hashed component ids, nested and conditional sections, a repeatable section, maths logic, rule conditions, placeholders and action templates; plus **1 generated package** from `rf00132/JaduAutomatedFormBuilder` covering the builder export shape.
- **5 Power Pages forms**: **3 real forms from the ALM starter-portal sample** in `sundayaz400/az400additionalfiles` (MIT) - two basic forms (`Job posting`, `New ticket`) and one multistep `Application` form with a conditional branch - plus **2 authored examples** (`Contact Us`, `Service Application`) that add metadata, entity schema, typed fields, conditions, redirects and success messages. The starter portal references Dataverse forms by name and contains no field metadata, so those three forms convert with flow but zero fields.
- **1 Drupal Webform YAML fixture**: authored `corpus/vendor/drupal/webform/street-works-permit.yml` covering a real Drupal config export shape (`elements` YAML block scalar, containers, options, simple `#states`, managed file, computed Twig preservation, custom composite, handlers, access rules and confirmation settings).
- **1 jQuery formBuilder JSON fixture**: authored `corpus/vendor/jquery-form-builder/contact-us.json` covering `formData` fields, choices/selected defaults, allow-other, validation/layout hints, static/header/button/autocomplete/unknown widgets and raw export preservation.
- **1 Formidable Forms JSON fixture**: authored `corpus/vendor/formidable-forms/street-works-enquiry.json` covering the REST v2 form+fields shape, options/actions, keyed fields with `field_options`, conditional logic, calculations, unique/lookup metadata, repeater approximation and unsupported/captcha warnings.
- **1 Orbeon Forms XForms fixture**: authored `corpus/vendor/orbeon-forms/street-works-permit.xhtml` covering a Form Builder XHTML export (instance/binds/resources/body), nested sections, repeats, choices, conditional/required/readonly expressions, calculated bind-only fields, multiple languages and unsupported control preservation.
- **1 Typebot JSON fixture**: authored `corpus/vendor/typebot/street-works-chatbot.json` covering a v6 graph (groups, blocks, edges, events, variables, theme, settings), input blocks, bubbles/media, choice/picture/card blocks, payment/file/rating/date inputs, linear stage mapping, branching analysis and preserved logic/integration blocks.

`pnpm form:build` converts everything into `corpus/converted/` and writes a manifest. Current totals: **33 forms** (17 Service Designer, 2 GOSS, 4 Jadu, 5 Power Pages, 1 Drupal Webform, 1 jQuery formBuilder, 1 Formidable Forms, 1 Orbeon Forms, 1 Typebot), **118 sections**, **3,234 fields** (2,504 input fields), **1,165 Crown Expression formulas**, **144 flow stages**, **72 actions**, **118 conversion warnings** and **0 formula compilation errors**. See [`docs/form-format.md`](docs/form-format.md) and [`corpus/vendor/README.md`](corpus/vendor/README.md).

## Quick start

Requires Node.js 24+ and pnpm 10.18.3.

```sh
pnpm install
pnpm dev               # hot-reloading default host at http://localhost:3000 (admin console at /admin)
```

```sh
pnpm build             # build core, server, renderer, designer and host
pnpm host -- --database ./crownforms.sqlite --forms ./forms --port 3000  # default host
pnpm test              # core, server, renderer, designer and host tests (includes auth, built-in principals and scoped grants)
pnpm test:corpus       # public Service Designer sample suite
pnpm test:e2e          # Playwright journeys + axe scans (run pnpm build first)
pnpm form:build        # convert all source definitions into corpus/converted/ + manifest
pnpm matrix            # regenerate docs/compatibility.md and docs/compatibility.json
pnpm corpus:refresh    # re-fetch public Service Designer definitions (network)
pnpm screenshots       # capture public site, admin console and designer screenshots against a running host
```

## Admin services, flows, containers, examples and editors

The default host consolidates building and browsing services into one **Services & flows** view (`/admin/forms`):

- **Single containers and services tree grid:** containers and services (forms) appear together in one tabular tree view with clear indentation for container rows and their services. Container rows expand and collapse; unassigned services sit at the top level. Each service row has a **Flow** column showing flow stage/route/action counts and **Multi-stage** / **Branching** badges, and the flow filter narrows the grid to all, multi-stage, branching, single-stage or no-flow services. Clicking a service row or its name opens its **flow editor first**; clicking a container row expands or collapses it. The Access column uses icons to show that signed-in users (All Authenticated Users) can complete the service and, when granted, that anonymous users (Anonymous Users) can also complete it. Each row has a **…** actions menu with the complete action list (the same pattern is used by every grid in the admin console).
- **Service actions:** the grid row **…** menu provides **Open flow editor**, **Embed**, **Versions**, **Service details & access**, **Move to container** and **Open public form**. Services can also be dragged onto a container row to move them. Opening a service shows tabs with icons for **Flow** (first/default), **Form editor**, **Form details** (ID, name, description, version label, status and flow stage count), **Versions** (with flow counts), **Access & settings** and **Embed**; tab labels are compact and wrap when needed, and the header actions (Preview, Import JSON, Export tree, Reset, Publish new version) sit in one compact toolbar.
- **Flow editor first (React Flow):** each flow stage is a draggable React Flow (`@xyflow/react`) node with its type, title, ID, section, condition, action badges and routes, plus obvious node actions: **Edit form** on form steps, **Edit step**, **Add route** and **Add action**. Handles and edges connect stages and conditional routes; the canvas has zoom/fit controls, a minimap and **Auto layout**. Selecting a node or connector opens the inspector for titles, Crown Expression conditions/guards, next/fallback stages, ordered routes and flow actions (including JSON configuration, and **Set as start** / **Delete step** on non-form steps). **Add condition/redirect/action stage** adds stages after the selected step. Flow actions select a host connector (email, HTTP or synchronous submit) and phase, edit configuration with static values by default using the split **fx**/X formula control per formula-capable field, show missing/disabled connector warnings and offer a **Dry-run action** preview. **Edit form** opens the **Form editor** tab at that step's section, and **Back to flow** returns with the step still selected. Publishing reconciles and saves the edited flow and form together.
- **Data sources and connectors:** **Data sources** (`/admin/data-sources`) manages static, read-only SQLite and HTTP JSON lookup catalogues with aliases, usage, unmapped imported-ID mapping and test panels. **Connectors** (`/admin/connectors`) manages SMTP email, HTTP and submit API connectors with usage, unmapped flow-action warnings and dry-run previews. Form fields choose and test lookup sources in the **Logic & validation** tab using static input values by default with the split **fx**/X formula control per input for the shared Crown Expression editor; public forms show rich-row results, trigger-aware loading and result-mapping updates.
- **Container actions:** create, edit and delete containers, and manage container-scoped grants in the container permissions dialog. A container's **…** menu lists its complete actions.
- **Examples import dialog:** **Import example** opens a dialog with the filterable sample library (Service Designer samples and converted GOSS/Jadu/Power Pages samples) and a **Public URL** tab for fetching a live Service Designer page. Selecting a sample or fetching a URL imports it into the flow editor as an unpublished new form; examples are not browsing/live routes and do not become live forms until published.
- **Versions:** switching to an older version or making it current happens from the **Versions** tab in the editor and from each service row's actions menu. Published versions are immutable and sessions stay pinned to their original version.
- **Service detail page:** `/admin/forms/<id>` provides service summary, a read-only **Flow** tab, version history with flow counts, definition JSON, embed instructions and access settings.

### Service Designer capabilities

- **Structure and inspector:** the **Form editor** tab has a full-width **Live preview** beside the selected item's **inspector**. The inspector header shows `Section:`, `Field:` or `Subform:` with the item name and an outlined **Show structure** icon; the icon opens a floating structure tree over the same space as the inspector, with filtering, expand/collapse and section/field/subform inspection. Selecting in the structure closes the overlay and shows the item's properties. Fields and sections can be moved up and down.
- **Live preview:** renders every section and field, including elements hidden at runtime, each marked with a subtle eye-off icon at its top right; hovering, focusing or clicking the icon shows a tooltip with the reason or failing condition. A **Show hidden fields** toggle in the preview toolbar (on by default) hides or restores them. Clicking a preview field or section selects it in the inspector/structure; the selected field or section is highlighted in the preview, and selecting from the structure scrolls it into view. The preview toolbar also has **Inspect live form state**, a split **Add field** / **Add section** dropdown, and an icon-only **Reset preview** button. Newly added fields and sections are selected automatically, highlighted and scrolled into view with no follow-up notice. Hidden elements become normal preview content as soon as their condition is satisfied.
- Edit conditions in the unified condition dialog with **Formula editor** and **Visual builder** modes: syntax highlighting, context-aware completion, live validation/result preview, formula help, and a nested ALL/ANY/NOT visual builder for operands and function calls. Conditions show a compact current-formula summary.
- Create a new blank form, import an example or JSON file, export the tree, and publish immutable `crownforms/form` versions with optional labels.
- Embed the published form or adjust its access and container settings without leaving the designer.

See [`docs/designer.md`](docs/designer.md) for the Service Designer and [`docs/form-format.md`](docs/form-format.md) for the common format.

## Default host, login and access control

`@crownforms/host` is the runnable default host for common-format forms. It combines the authoritative `@crownforms/server` service with SQLite persistence, a built-in public `ServerFormRenderer` UI, configurable login, an admin console and the shared `@crownforms/designer` form designer:

```sh
pnpm build
pnpm host -- --database ./crownforms.sqlite --forms ./forms --port 3000
```

- **Public site and embedding:** `/` lists published forms with access badges; `/forms/<id>` renders the server-authoritative form through `ServerFormRenderer`; `/embed/forms/<id>` is a chrome-free embeddable page; `/embed/crownforms-form.js` defines the `<crownforms-form>` web component. Forms require login by default. Grant `forms.complete` to the built-in **Anonymous Users** team at top level, container or form scope to let anyone complete a form without signing in.
- **Login and identity providers:** configure the fake development provider plus OpenID Connect, Google, Microsoft consumer, Microsoft Entra ID or Apple providers (multiple providers of any type are supported). Providers do not assign default roles. Provider settings live in the admin **Identity providers** screen, in `createCrownFormsHost({ auth: { providers } })`, or through `--auth-config <file>`. Public sign-in is at `/login` and `/auth/...`; admin sign-in is at `/admin/login`.
- **Built-in principals and scoped grants:** permissions are additive and come from **Global Admin** (built-in team whose members implicitly have every permission at every scope), **All Authenticated Users** (built-in team containing every signed-in user, with no privileges by default) and **Anonymous Users** (built-in team for visitors who are not signed in), plus explicit grants to users and teams at **top level** (`global`), **container** scope or **form** scope. There are no editable roles. Permissions cover `admin.access`, `access.manage`, `forms.read/write/publish/complete`, `submissions.read/manage` and `operations.read/manage`.
- **Teams and implicit IdP membership:** custom teams have explicit members and can optionally include users implicitly from selected identity providers, optionally requiring a matching role claim returned by the provider. Global Admin membership can be toggled per user or managed on the built-in team; configured Global Admin email addresses (`auth.globalAdminEmails` / `--auth-config` / `CROWN_FORMS_GLOBAL_ADMIN_EMAILS`) are added automatically on sign-in.
- **Admin console:** `/admin` is a Fluent UI v9 admin experience using native components throughout — `NavDrawer`/`NavItem` grouped sidebar with a collapsible 56px icon rail, `Toolbar`, `Table`/tree grid, `Card`, `Dialog`, `Field`/`Input`/`Select`/`Checkbox`, `TabList`, `MessageBar` and `Menu` — with the v1 CrownForms crown logo. The desktop console uses one compact header (top bar only on mobile) with the signed-in user shown once; selecting a navigation item collapses an expanded sidebar. It includes Overview, **Services & flows** (combined tree grid with flow column/filter, examples import dialog, flow editor first and form editor), **Data sources**, **Connectors**, Submissions, Outbox, Sessions, **Permissions & access** (top-level grants and built-in principals), People & teams (users and teams with implicit IdP rules), Identity providers and Maintenance. Grid rows click through to their default action and expose the complete action list behind a **…** menu. Admins can publish immutable versions, inspect submissions and raw payloads, retry failed outbox events, prune sessions, create SQLite backups and view system information.
- **Development hot reload:** `pnpm dev` builds the lower-level packages, watches the host server/client and designer sources, restarts the host on server changes and live-reloads open browser pages on client changes (via `/__dev/token`).
- **Security note:** the fake login (admin Global Admin toggle and public fake provider) is a development placeholder. Configure real external identity providers, Global Admin email addresses and scoped grants before production, or disable the admin UI/API with `admin: false`. See [`docs/host.md`](docs/host.md) for configuration, provider setup, deployment and security notes.

The admin editor opens on the service's flow and edits the Service Designer form tree behind each form step, saving the flow and converted form together as `crownforms/form` on publish. Existing forms preserve original section ids, custom flow stages/routes/actions and metadata while reconciling section changes; new forms and blank designs get a new flow. Full details, CLI options, API endpoints and limits are in [`docs/host.md`](docs/host.md).

## Repository layout

```text
packages/core       @crownforms/core      - Service Designer runtime, common format, Crown Expression, converters, script plans, FormEngine/FormApi and authority session logic
packages/server     @crownforms/server    - authoritative backend service, HTTP handler, sessions, server lookups/actions/submissions, store contract and outbox types
packages/renderer   @crownforms/renderer  - GOV.UK components, page chrome, Service Designer renderer, FormRenderer and ServerFormRenderer
packages/designer   @crownforms/designer  - reusable expression editor, Fluent UI Service Designer workspace, panels, preview and draft helpers
packages/host       @crownforms/host      - default host: SQLite store, built-in public UI, built-in principals/teams/containers/providers, services & flows tree grid, flow editor first and form editor, lookup/connector catalogues and runtime, examples import dialog, admin console, embedding, outbox worker, retention, backups, CLI and hot-reload dev script
corpus/             public Service Designer definitions, platform examples (GOSS/Jadu/Power Pages), converted examples + manifests
scripts/            refresh sample sources, convert the sample library, generate compatibility matrix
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

Common-format forms (from JSON, an Service Designer tree, GOSS XML, a Jadu package or Power Pages files) use `convertToForm` / `convertAllToForm` and `FormRenderer`:

```tsx
import { convertAllToForm, convertToForm, exportToPowerPagesZip } from "@crownforms/core";
import { FormRenderer } from "@crownforms/renderer";

// Accepts common-format JSON, an Service Designer tree, GOSS XML text, an unpacked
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

The same API is available through the `onReady` prop, an `apiRef`, and the DOM `formApi` property; the full method, state and event list, plus vendor API mappings, is in [`docs/form-format.md`](docs/form-format.md#javascript-api) and [`docs/compatibility.md`](docs/compatibility.md).

## Verification

```sh
pnpm test                    # core, authoritative server, formula-builder and renderer tests
pnpm test:corpus             # all public Service Designer forms: expressions, subforms, instantiation, validation, values
pnpm build && pnpm test:e2e  # browser journeys, combined tree grid, designer preview/selection, visual builder, axe WCAG 2.2 AA scans
```

For production forms where users must not bypass conditions, calculations or flow steps, use the [default host](docs/host.md) (`@crownforms/host`): SQLite persistence, built-in `ServerFormRenderer` UI and the authoritative `/v1` API. For embedding into an existing app, see [`docs/authoritative-backend.md`](docs/authoritative-backend.md): run `@crownforms/server` as the authority and render with `ServerFormRenderer` plus `createFormAuthorityClient`.

Automated evidence does not replace a manual accessibility and content audit before live use. [`docs/compatibility.md`](docs/compatibility.md) lists supported features and deliberate gaps for each source platform.

## Licence

This repository has **no open-source licence**. All rights are reserved by the repository owner. The original MIT licence was removed in v2 and no licence is granted for the new codebase. Third-party dependencies (including GOV.UK Frontend and Fluent UI) remain under their own licences. Public form definitions and platform examples in `corpus/` remain subject to their source organisations' rights; see [`corpus/README.md`](corpus/README.md) and [`corpus/vendor/README.md`](corpus/vendor/README.md). The GOSS examples are published by West Berkshire Council under the Open Government Licence v2.0; the Power Pages starter-portal files are from the MIT-licensed `sundayaz400/az400additionalfiles` repository; the Jadu Library examples are under CC BY-SA 4.0 ([attribution](corpus/vendor/jadu/library/README.md)); the Power Pages `synthetic-metadata` files and the generated Jadu package are synthetic test data.
