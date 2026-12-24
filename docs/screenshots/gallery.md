# Screenshot gallery

Generated from [`manifest.json`](manifest.json) by `pnpm docs:gallery`. Open [`index.html`](index.html) for the interactive gallery with numbered highlight overlays and filtering.

**78 captures · 4 feature groups · 18 highlighted hotspots · updated 2026-12-24**

## How to refresh

Run `pnpm screenshots` against a seeded default host for the core admin/public captures, `pnpm screenshots:expression` for expression editor captures, and `pnpm screenshots:guide` for the dedicated user-guide captures (themes, white-label confirmation, map/WYSIWYG, survey quotas, protocol data sources/connectors, SOAP WS-Security/WS-Addressing dry-run preview, Contact Form 7 import issues, PII, dead-letter delivery bulk actions, MFA). Then run `pnpm docs:gallery`.

## Public forms, GDS rendering and case journeys

Server-authoritative public journeys rendered through ServerFormRenderer: GDS form steps, check-your-answers, confirmation, lookup-backed examples and case tracking.

| Screenshot | Area of interest | Covers |
| --- | --- | --- |
| [Public form (GDS default)](27-host-public-form.png) | GOV.UK chrome, form heading, fields and hints, Continue action and Save and come back later. | ServerFormRenderer, GDS default, public forms, save and resume |
| [Check your answers](28b-host-public-check-answers.png) | Read-only summary rows before submission. | check answers, summary |
| [Default confirmation page](28-host-public-confirmation.png) | GDS confirmation panel, reference number and submission message. | confirmation, reference number |
| [Imported example: public start](68-example-bin-collection-public-start.png) | Converted example form start step. | imported examples, GDS rendering |
| [Lookup-backed public field](69-example-bin-collection-public-lookup.png) | Lookup values generated from mock data sources. | lookups, mock data sources |
| [Imported example: check answers](70-example-bin-collection-check-answers.png) | Summary of lookup-backed answers. | check answers, lookups |
| [Imported example: confirmation](71-example-bin-collection-confirmation.png) | Completion panel for the imported example. | confirmation, imported examples |
| [Jadu Blue Badge public form](72-example-blue-badge-public.png) | Converted Jadu form rendered in the public host. | Jadu import, public forms |
| [Blue Badge check your answers](73-example-blue-badge-check-answers.png) | Converted sections and summary rows. | Jadu import, summary |
| [Blue Badge confirmation](74-example-blue-badge-confirmation.png) | Completed journey confirmation. | Jadu import, confirmation |

## Presentation, theming, confirmation templates and white-label

Flexible GDS-default theming, optional non-GDS/white-label shell, custom confirmation page templates, accessible map fields and WYSIWYG rich text. Captured with `pnpm screenshots:guide`.

| Screenshot | Area of interest | Covers |
| --- | --- | --- |
| [Admin Themes: white-label renderer style](80-admin-themes-white-label-renderer.png) | Theme editing dialog with the Renderer style selector set to White label / non-GDS, alongside header style, placeholders and branding tokens. Highlights: 1. Renderer style: GDS or white-label; 2. Placeholders and brand text | flexible theming, rendererStyle, white-label, theme placeholders |
| [Designer: confirmation page template editor](81-admin-designer-confirmation-template.png) | Form details tab with the validated JSON confirmation page template (title, reference label, panel style, messages, sections, next steps, actions and footer). Highlights: 1. Confirmation template JSON | confirmation page template, form designer, form details |
| [White-label custom confirmation page](82-public-white-label-custom-confirmation.png) | Neutral white-label shell with a plain confirmation panel, reference label, case reference and Track your case link, templated messages, sections, next steps, primary/secondary actions and footer placeholders. Highlights: 1. Templated title and reference panel; 2. Case details, messages, body and sections; 3. Configured actions; 4. Footer with reference/year placeholders | white-label renderer, confirmation template, placeholders, case status portal |
| [Accessible map field and WYSIWYG rich text](83-public-map-rich-text-white-label.png) | Native keyboard/pointer map picker with coordinates and geocode fallback, plus the sanitised WYSIWYG editor with formatting toolbar and live preview, in the white-label theme. Highlights: 1. Map picker; 2. Formatting toolbar, editor and preview | map field, geocode adapter fallback, WYSIWYG rich text, white-label |

## Form editor, flow editor and authoring tools

Services & flows list, designer tabs, flow editor, conditions and visual expression builder, lookup/action editors, static/fx property authoring and operator-only expression fields.

| Screenshot | Area of interest | Covers |
| --- | --- | --- |
| [Import example dialog](31b-host-admin-import-example.png) | Importing bundled examples into the editor. | import examples, designer |
| [Suggested mock data sources](66-host-admin-import-mock-sources.png) | Generating lookup sources while importing an example. | imports, mock lookups |
| [Form editor and live preview](32-host-admin-form-designer.png) | Visual form tree, property inspector and live preview. | form editor, live preview |
| [Flow editor opens first](32a-host-admin-flow-editor.png) | Stage canvas for multi-step services. | flow editor |
| [Flow step inspector](32e-host-admin-flow-step-editor.png) | Editing stage titles, sections and transitions. | flow editor, stages |
| [Connector-backed flow action](54-host-admin-flow-action-connector.png) | Action configuration on a flow stage. | flow actions, connectors |
| [Lookup field editor and test](55-host-admin-lookup-editor.png) | Lookup mapping and test results in the designer. | lookup fields, lookup editor |
| [Selected field highlighted](32b-host-admin-form-designer-field.png) | Tree selection synced with preview scroll/highlight. | form editor, selection |
| [Structure overlay](32c-host-admin-designer-structure.png) | Section and field structure shown over the preview. | form editor, structure overlay |
| [Conditions summary](33-host-admin-designer-conditions.png) | Visible condition expressions on the selected field. | conditions, validation |
| [Condition dialog](34-host-admin-designer-condition-dialog.png) | Guided condition builder. | conditions, validation |
| [Visual expression builder](35-host-admin-designer-visual-builder.png) | Building Crown Expression formulas without leaving the property panel. | Crown Expression, visual builder |
| [Form details tab](37-host-admin-form-details.png) | Form identity, description and publish metadata. | form details, publishing |
| [Versions tab](37d-host-admin-form-versions.png) | Published versions and activation controls. | versions, publishing |
| [Embed tab](37b-host-admin-designer-embed.png) | Embed snippet and web-component configuration. | embed, web component |
| [Access & settings tab](37c-host-admin-designer-access.png) | Service theme, placeholders, container and access settings. | access settings, theme assignment, containers |
| [Expression field completion](46-expression-field-completion.png) | Field path autocomplete in the expression editor. | Crown Expression, editor completion |
| [Expression function completion](47-expression-function-completion.png) | Built-in function autocomplete. | Crown Expression, functions |
| [Expression signature help](48-expression-signature-help.png) | Function argument hints. | Crown Expression, signature help |
| [Expression caret help](49-expression-caret-help.png) | Diagnostics and help at the caret. | Crown Expression, diagnostics |
| [Operator completion](50-expression-operator-completion.png) | Operator suggestions while typing. | Crown Expression, operators |
| [Field caret help](51-expression-field-caret-help.png) | Type and field information at the caret. | Crown Expression, field help |
| [Static text property](56-property-static-text.png) | Default plain property value before switching to expression mode. | static/fx properties |
| [Static select property](57-property-static-select.png) | Plain select control for static values. | static/fx properties |
| [Combined switch and fx controls](58-property-static-switches.png) | Static switch values with expression toggle. | static/fx properties, conditions |
| [Static value with fx button](59-property-static-with-fx.png) | Split static/fx control in static mode. | static/fx properties |
| [Property in fx expression mode](60-property-fx-expression.png) | Highlighted fx mode with expression editor. | static/fx properties, Crown Expression |
| [Static and fx number bounds](61-property-number-bound-static-and-fx.png) | Number validation bounds in both modes. | validation, static/fx properties |
| [Condition-only property](62-property-condition-fx-only.png) | Expression-only condition control. | conditions, Crown Expression |
| [Condition editor formula mode](63-property-condition-editor-fx.png) | Editing a condition as a Crown Expression. | conditions, Crown Expression |
| [Lookup inputs static and fx](64-property-lookup-inputs-static-and-fx.png) | Static or expression-driven lookup arguments. | lookups, static/fx properties |
| [Flow action static and fx fields](65-property-action-static-and-fx.png) | Static or expression values in action config. | flow actions, static/fx properties |
| [Designer: Contact Form 7 import with preserved conversion issues](91-guide-designer-import-contact-form7-issues.png) | Form editor after importing a Contact Form 7 .txt template: the notice reports the detected format and 3 conversion issues (quiz, reCAPTCHA and an unknown shortcode), while the supported fields render in live preview. Highlights: 1. Import notice with conversion issue count | importers, Contact Form 7, conversion issues, form editor, live preview |

## Host administration, operations and security

Default host admin console: authentication, services, submissions, outbox, sessions, maintenance, permissions, identity, data sources, connectors, cases, analytics, event subscriptions, PII/audit, MFA and process/flow operations.

| Screenshot | Area of interest | Covers |
| --- | --- | --- |
| [Admin sign-in](29-host-admin-login.png) | Fake development sign-in or configured identity provider. | admin login |
| [Admin overview](30-host-admin-overview.png) | Operational summary cards and navigation. | overview, admin console |
| [Services & flows tree grid](31-host-admin-forms-containers.png) | Forms, groups/containers, status and actions. | services, containers, groups |
| [Row actions menu](31c-host-admin-row-actions.png) | Publish, edit, duplicate, move and related row actions. | services, row actions |
| [Collapsed navigation rail](31d-host-admin-sidebar-collapsed.png) | Compact icon rail with tooltips. | admin navigation |
| [Submissions list](38-host-admin-submissions.png) | Searchable, permission-scoped submission records. | submissions |
| [Submission detail](39-host-admin-submission-detail.png) | Answers, attachment links, summary/PDF actions and audit metadata. | submissions, printable summary, PDF summary |
| [Outbox monitor](40-host-admin-outbox.png) | Pending/processing/failed action events with retry. | outbox, actions |
| [Sessions monitor](41-host-admin-sessions.png) | Draft and submitted sessions. | sessions, save and resume |
| [Maintenance: backup and retention](42-host-admin-maintenance.png) | Backups, session retention, outbox processing and exports. | maintenance, backups, retention |
| [Permissions & access](43-host-admin-permissions.png) | Scoped grants for users, teams and anonymous access. | permissions, access control |
| [People & teams](44-host-admin-people-teams.png) | Staff directory and team membership. | people, teams |
| [Teams and implicit membership](44b-host-admin-teams.png) | Team editing and identity-provider claims. | teams, identity providers |
| [Identity providers](45-host-admin-identity-providers.png) | OIDC/SAML provider configuration and discovery. | identity providers, OIDC, SAML |
| [Data sources](52-host-admin-data-sources.png) | Static/SQLite/HTTP/GraphQL/OData/SOAP/LDAP lookup sources and aliases. | lookups, data sources |
| [Data source test](52b-host-admin-data-source-test.png) | Dry-run lookup results. | lookups, testing |
| [Action connectors](53-host-admin-connectors.png) | Email, HTTP, webhook and submit connectors. | connectors, integrations |
| [Connector dry-run](53b-host-admin-connector-dry-run.png) | Previewing action payloads without side effects. | connectors, dry-run |
| [Generated mock lookup sources](67-example-demo-bin-collection-mock-sources.png) | Data sources created for an imported example. | imports, mock lookups |
| [Analytics: call-centre queue dashboard](75-admin-analytics-queue-dashboard.png) | Open/unassigned/SLA-overdue cards and queue table. | analytics, queues, SLA |
| [Analytics: queue and assignee tables](79-admin-analytics-queue-tables.png) | Queue SLA/priority breakdown and queue/assignee workload. | analytics, queues, assignees, SLA |
| [Analytics: SLA, priority and assignee workload](76-admin-analytics-sla-assignee-workload.png) | SLA/priority counts and next due/SLA deadlines per assignee. | analytics, SLA, assignment |
| [Flow editor: parallel branches](77-admin-flow-editor-parallel-branches.png) | Parallel branch stage, branch connectors and branch inspector. | flow editor, parallel branches, process conversion |
| [Case detail: process tasks and SLA](78-admin-case-detail-process-tasks.png) | Queue, priority, SLA, generated tasks and timeline. | cases, tasks, SLA, process automation |
| [Maintenance: PII redaction policies](84-admin-maintenance-pii-policies.png) | Global/per-form policy scope, default strategy, export redaction toggle, free-text scan patterns and field rules for exports, audit exports and privacy reports. Highlights: 1. PII redaction policy editor | PII redaction, audit export, privacy report, maintenance |
| [Event subscriptions: dead-letter bulk actions](85-admin-events-dead-letter-bulk.png) | Failed webhook deliveries can be selected individually or all at once, retried in bulk, or deleted; single-delivery Retry remains available and delivered rows stay visible. Highlights: 1. Select all / retry selected / retry all / delete selected; 2. Failed delivery rows with selection checkboxes | event subscriptions, webhooks, dead-letter, bulk retry, bulk delete |
| [MFA & security](86-admin-security-mfa.png) | TOTP MFA enrollment/status, passkeys and step-up policy state for the signed-in administrator. Highlights: 1. MFA, passkey and step-up status | MFA, passkeys, step-up |
| [Designer: survey quotas and operator authoring](87-admin-designer-survey-quotas.png) | Grouped quota operators (value matching, presence, numeric comparison), adaptive value labels/help, numeric-only weight-field options, duplicate-ID checks and inline range/value validation. Highlights: 1. Quota editor: grouped operators and adaptive value help | survey, quotas, weighted quotas, designer |
| [Admin Data sources: GraphQL, OData, SOAP and LDAP sources](88-guide-admin-data-sources-protocols.png) | Data source catalogue showing GraphQL and OData HTTP sources plus SOAP and LDAP directory sources ready for lookup mapping and dry-run testing. Highlights: 1. Protocol-backed lookup sources | data sources, GraphQL, OData, SOAP, LDAP, lookup recipes |
| [Admin Connectors: OAuth2, AWS SigV4, SOAP and LDAP profiles](89-guide-admin-connectors-auth-protocols.png) | Action connector catalogue with OAuth2 case API, AWS SigV4 S3 evidence bucket, SOAP submit and LDAP directory write connectors configured and enabled. Highlights: 1. Configured action connectors | action connectors, OAuth2, AWS SigV4, SOAP, LDAP, auth profiles |
| [SOAP connector dry-run with WS-Addressing and redacted WS-Security](90-guide-connector-dry-run-soap-ws.png) | Dry-run preview of a SOAP 1.2 action connector: resolved URL/headers, WS-Addressing headers (To, Action, MessageID, ReplyTo), UsernameToken/Timestamp with the password shown as ***, and the rendered body without sending it. Highlights: 1. Rendered SOAP preview (secrets redacted) | SOAP, WS-Addressing, WS-Security, dry-run preview, secret redaction |
