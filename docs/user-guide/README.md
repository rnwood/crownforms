# CrownForms user guide

This guide is written for the people who build, publish, operate and support forms and services: form editors, service managers, case-handling teams, administrators and deployment engineers. It explains the user-facing workflows in the default host and the options available when embedding CrownForms in another application.

> **Screenshot convention:** every feature area links to captures in the [annotated screenshot gallery](../screenshots/index.html) (also available as markdown in [gallery.md](../screenshots/gallery.md)). The gallery is generated from one [`manifest.json`](../screenshots/manifest.json); yellow numbered frames mark the area of interest in each screenshot, with a legend beneath the image.

## Guide contents

| Guide | Audience | What it covers |
| --- | --- | --- |
| [01 - Designing forms and flows](01-designing-forms.md) | Form editors, service designers | Services & flows, form editor, flow editor, conditions, Crown Expression, static/fx properties, all importer families with issue review, lookup/action test + dry-run flows, GraphQL/OData/SOAP/LDAP/auth recipes and limitations, confirmation template editor, versions, drafts, imports/exports |
| [02 - Presentation, theming and confirmation](02-presentation-theming-and-confirmation.md) | Form editors, brand/service owners | GDS default, flexible themes, placeholders, per-service/group assignment, white-label renderer, custom confirmation templates, map fields, WYSIWYG rich text, printable PDF/HTML summaries, localisation/RTL |
| [03 - Public forms, payments and offline](03-public-forms-payments-and-offline.md) | Service teams, support staff | Public journey, check your answers, confirmation, save & resume, case status portal, CAPTCHA, payments, uploads, embedding, offline PWA/sync, surveys |
| [04 - Operations, cases and analytics](04-operations-cases-analytics.md) | Case teams, operations, administrators | Submissions, summary/PDF, sessions, outbox/email outbox, cases, tasks, queues, SLAs and escalation, analytics dashboards, event subscriptions and dead-letter bulk actions, analytics rollups, exports, PII/audit, retention and backups |
| [05 - Access, security and deployment](05-access-security-and-deployment.md) | Administrators, security and platform engineers | People, teams, permissions, containers, identity providers, MFA/passkeys/step-up, SCIM, CAPTCHA, detailed data source/connector protocol + auth/OAuth2 storage/SigV4/SOAP/LDAP/security controls, PostgreSQL, Docker/Compose/Helm, backups/restore, observability, load/soak testing and verification |
| [Feature coverage matrix](feature-matrix.md) | Everyone | Every major feature mapped to its guide section, screenshots and implementation notes, including items that require external accounts or manual sign-off |

## Five-minute orientation

1. **Sign in to `/admin`** (fake development sign-in by default, or your configured OIDC/SAML provider).
2. **Build or import a service** from **Services & flows**. The designer opens on the **Flow** tab; use **Import example** or **Import JSON** to bring in an existing form, or start a new form.
3. **Edit fields and logic** in **Form editor**, configure conditions with the visual builder or Crown Expression, and map lookups/actions to host data sources and connectors.
4. **Customise the ending** in **Form details**: add a confirmation page template (or keep the GDS default) and summary/PDF template configuration.
5. **Brand it** in **Themes**: create a theme with placeholders, optionally switch the renderer style to **White label / non-GDS**, then assign it to a group (container) or service in **Access & settings**.
6. **Publish a version** and open the public form. Public submissions appear in **Submissions** and are linked to a case in **Cases**; queue, SLA and assignee views are in **Analytics**.
7. **Operate it** with **Event subscriptions**, the **Outbox**, **Maintenance** (backups, retention, exports, PII policies, audit export and privacy reports) and **MFA & security**.

## Screenshot gallery and maintenance

- Open [`docs/screenshots/index.html`](../screenshots/index.html) for the filterable gallery with highlight overlays, or [`gallery.md`](../screenshots/gallery.md) for a markdown index.
- To add or relabel a screenshot, edit [`docs/screenshots/manifest.json`](../screenshots/manifest.json) and run `pnpm docs:gallery`. The generator validates that every file exists, rejects duplicates and invalid highlight rectangles, and reports any unannotated image.
- Capture scripts:
  - `pnpm screenshots` - core admin and public host captures against a seeded running host (`HOST_URL`, default `http://127.0.0.1:3000`).
  - `pnpm screenshots:expression` - expression editor captures.
  - `pnpm screenshots:guide` - standalone reproducible captures for theming/white-label, custom confirmation templates, map + WYSIWYG fields, survey quotas, protocol data sources and connectors, SOAP WS-Security/WS-Addressing dry-run preview, Contact Form 7 import issues, PII policy editor, event dead-letter bulk actions and MFA/security.
- Each guide page lists the captures that illustrate its workflows. New features should add (or update) a manifest entry, a capture (or reuse an existing accurate one) and a feature-matrix row.

## Conventions used in this guide

- **GDS** means the GOV.UK Design System presentation, which remains the default everywhere.
- **Service** means a published form definition; **group/container** is a folder used to organise services and share a theme.
- **Host** means the built-in Node/SQLite (or PostgreSQL) server and admin console in `@crownforms/host`.
- **Server-authoritative** means validation, visibility, values, summaries and submission are recomputed by the authority service and rendered by `ServerFormRenderer`.
- Paths such as `/admin/themes` are relative to the host base path (default `/`).

## Keeping this documentation accurate

When changing behaviour:

1. Update the relevant guide page (and `feature-matrix.md` if coverage or status changes).
2. Refresh or add screenshots and manifest entries; run `pnpm docs:gallery`.
3. Update the technical references in [`docs/form-format.md`](../form-format.md), [`docs/host.md`](../host.md), [`docs/designer.md`](../designer.md), [`ROADMAP.md`](../../ROADMAP.md) and the README where contracts or test inventories change.
4. Run `pnpm typecheck`, `pnpm build`, `pnpm test`, `pnpm test:corpus` and the relevant Playwright specs before finishing.
