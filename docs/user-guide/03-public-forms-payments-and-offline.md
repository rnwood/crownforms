# 03 - Public forms, payments and offline

This guide covers the applicant-facing experience: opening a public form, saving and resuming, checking answers, submitting and confirmation, paying, uploading files, embedding the form, tracking a case, working offline, and survey capabilities.

| Capture | Area of interest |
| --- | --- |
| ![Public form](../screenshots/27-host-public-form.png) | GDS public form with fields, hints, Continue and Save and come back later. |
| ![Check your answers](../screenshots/28b-host-public-check-answers.png) | Read-only check answers before submission. |
| ![Confirmation](../screenshots/28-host-public-confirmation.png) | Standard GDS confirmation. |
| ![White-label confirmation](../screenshots/82-public-white-label-custom-confirmation.png) | White-label custom confirmation with references, case details, sections, next steps, actions and footer. |
| ![Map and rich text](../screenshots/83-public-map-rich-text-white-label.png) | Accessible map field and WYSIWYG rich-text input. |
| ![Lookup example](../screenshots/69-example-bin-collection-public-lookup.png) | Public form populated from host lookup sources. |
| ![Survey quota authoring](../screenshots/87-admin-designer-survey-quotas.png) | Designer Form details: grouped quota operators, adaptive value help, numeric-only weight fields and inline validation. |

## 1. The public journey

1. **Open the service** at `/forms/<formId>` (or through an embed). Depending on access settings, the form is open to anonymous users or requires sign-in (OIDC/SAML or the development fake login). Anonymous completion is controlled by permissions/grants; form settings also expose whether anonymous completion is allowed.
2. **Complete each step.** With the server-authoritative renderer, every input/navigation is validated by the authority service; visibility, required rules, calculations and flow branching are recomputed server-side. Validation summaries link to the fields with errors and focus the first error.
3. **Check your answers** lists the summary rows you are about to submit, with Change links back to steps.
4. **Submit** creates/updates the submission, runs flow actions, assigns a reference, applies case automation and returns the confirmation view. Idempotency keys prevent duplicate submissions on retry/double-click.
5. **Confirmation** displays the resolved template (or GDS default) plus any host case reference/status link. See [02 - Presentation, theming and confirmation](02-presentation-theming-and-confirmation.md#4-confirmation-page-templates).

The library renderer (`FormRenderer`) supports the same fields/flow without a server; the default host uses `ServerFormRenderer` against the authoritative API. Both share confirmation rendering, map, rich-text, uploads, payments and accessibility components.

## 2. Save and resume

- On a public form, expand **Save and come back later**, enter an email address and choose **Create resume link**. The host creates a single-use, hashed magic link (default TTL configurable) and returns/copies the link; if a custom `resume.onResumeRequest` hook is not set (or fails), a `resume_link` email is queued through the SMTP email outbox when configured.
- Opening the link restores the draft in another browser; the token is consumed once and audited (`resume.request`, `resume.consume`). Expired/invalid links show a safe message.
- Drafts are also saved locally/recoverable via the session; staff can generate **staff-assisted resume links** from the admin Sessions/submission tools with attribution/audit.
- **Sessions** in the admin lists draft and submitted sessions; retention can prune old drafts/sessions (see [04 - Operations, cases and analytics](04-operations-cases-analytics.md#10-retention-backups-and-maintenance)).

## 3. Case status portal

When a submission creates a case, the confirmation shows the case reference and **Track your case** link (`/case-status`). The applicant enters the case reference and their email address. The portal:

- Verifies the pair timing-safely, returns a generic "not found" response otherwise and is rate-limited/audited.
- Shows only public status/timeline events and aggregate task counts — never internal notes, assignees, SLA/queue fields or PII from other people.
- Supports `GET/POST /case-status` (and `/v1/case-status` API) and reflects staff status/public-message updates made in **Cases**.

## 4. CAPTCHA and bot protection

The host can enforce a CAPTCHA on session creation and/or submission (`captcha` configuration). Supported providers include Turnstile, reCAPTCHA and hCaptcha (site key + server-side verification secret). The public UI renders `CaptchaGate` (session gate) or `CaptchaWidget` (submit gate); tokens are single-use per session and verified server-side. Admin form/security settings configure per-form requirements and provider keys; missing/invalid tokens block with accessible errors. Live provider verification requires external accounts/credentials (see [05 - Access, security and deployment](05-access-security-and-deployment.md#7-external-integrations-and-live-verification)).

## 5. Payments

Payment fields create a host-managed payment intent through an adapter (`sandbox`, GOV.UK Pay, Stripe, GoCardless or a custom adapter). The public flow supports:

- Inline hosted checkout/redirect and return recovery, pending checks, local cancel and failed/cancelled retry.
- Amount in minor units/currency validation; the authoritative service scopes intents to the session/field and validates required payment before submit.
- Signed webhook verification (timestamp + signature, replay/tamper rejection) updating payment status idempotently; immediate-paid flow actions; provider refunds.
- Receipt/failure/refund emails via the email outbox with built-in templates and dry-run previews; PDF receipts and SHA-256 evidence on submissions.
- Public embed cookies and ownership checks for embedded payment returns.

Sandbox usage is documented in the admin/test journey; live provider contract tests require provider credentials (see [05 - Access, security and deployment](05-access-security-and-deployment.md#7-external-integrations-and-live-verification)).

## 6. File uploads

- File fields accept one or multiple files (drag/drop or picker) with type/size/max-file validation; uploads are stored by the host and referenced by id in values.
- Host upload security includes scanner hook/quarantine, size/type limits, retention pruning and optional S3-compatible object storage with SigV4 signing.
- Submission export as **manifest** or **ZIP** finds file references recursively (including repeaters/groups), deduplicates uploads, reports missing/pruned files without failing the export, and audits counts.
- Admin submission detail downloads/links uploaded files where permitted; object storage/multi-replica deployments should configure shared object storage rather than local ephemeral disks.

## 7. Embedding

Open a service's **Embed** tab for the `/embed/forms/<formId>` URL, iframe snippet and web-component script (`/embed.js`). Embedded forms:

- Receive the same resolved theme (including white-label where configured) and `lang`/`dir`.
- Use the embed session/cookie flow for anonymous completion and return paths (including payment redirects).
- Use the compact white-label shell (`cf-wl--embed`) when white-label is enabled, or standard GDS markup otherwise.

See [`packages/host/test/embed.test.ts`](../../packages/host/test/embed.test.ts) and the embed journey in `packages/host/e2e/host.spec.ts`.

## 8. Offline PWA runtime and sync

Public forms can be used with intermittent connectivity:

- The host serves an app shell `/sw.js` and `/manifest.webmanifest`; `createOfflineCapableClient` caches the session and queues inputs/navigations locally (localStorage) with optimistic validation and summaries.
- Attachments are stored in IndexedDB and replaced with real upload references on sync.
- While offline, the client validates optimistically and queues the submit command. On reconnect it auto-syncs (with backoff) through `POST /v1/forms/:formId/offline-submissions`.
- The server revalidates the payload, uses deterministic owner + `clientSubmissionId` sessions, returns `replayed: true` for idempotent repeats, rejects payload mismatches with `offline_conflict` and stale form version/hash with `form_version_conflict`.
- `OfflineStatusBanner` shows offline/pending/sync/conflict state and retry controls.

Conflict policy, API shape and test coverage are documented in [`docs/host.md`](../host.md); the browser journey is covered by `packages/host/e2e/offline.spec.ts` (offline edit + attachment + submit + reconnect sync verified in admin). Background sync while the browser is closed and native camera capture UI are not implemented.

- **Authoring survey question banks and quotas** happens in the designer's **Form details** tab (Survey question bank and Survey quotas panels):
  - **Add question bank item** authors reusable questions with ID, label, type (text/textarea/email/phone/url/number/range/radio/checkboxes/checkbox/select/ranking/rating/matrix/date/time/datetime/password/map/richText/html/static), optional default key, hint, placeholder, required, choices (`label|value` per line), range min/max/step or rating maximum, HTML/static content and optional validation JSON. Saved items are listed with summary metadata and can be edited or deleted (Undo/Redo covers changes). **Add to form** instantiates the item as a normal field in the first section with a unique field key while leaving the bank item reusable.
  - **Add quota** authors quota ID, label, field, operator, value(s), limit, enabled toggle and full message. Operators are grouped in the dropdown: **Auto** (infer all/in/equals from the value), **value matching** (`equals`, `notEquals`, comma-separated `in`/`notIn`, case-insensitive `contains`/`notContains`), **presence** (`exists`, `notExists`, `all`) and **numeric comparison** (`greaterThan`, `greaterOrEqual`, `lessThan`, `lessOrEqual`, inclusive `between` entered as `min, max`). The value label, placeholder and help text adapt to the operator; values are disabled for presence operators and the field is cleared for all-responses quotas. **Weight per response** multiplies each matching response (default 1 counts responses as one unit); **Weight field** lists only numeric/range/rating/calculated fields and sums a numeric answer per matching response - useful for household, seat or capacity quotas. Quota rows show a plain-language summary (for example `age between 18 and 65 (inclusive) - limit 25 - counts responses`, `comment contains "pothole"`, or `weighted by sum of households`). Missing fields/values, non-numeric comparison values, invalid between ranges and duplicate quota/question-bank IDs are rejected inline; configured warnings also appear in the designer issues panel and publish confirmation, and the admin publish API returns `surveyWarnings`.
  - Other survey capabilities (piping, randomisation, scoring, NPS, benchmarks) are preserved unchanged while editing bank/quotas, and the full survey configuration round-trips through Service Designer `crownFormsSurvey` root props into `metadata.extensions.survey`.

## 9. Survey capability pack

Survey-specific behaviour is configured under `metadata.extensions.survey` and understood by qualifying importers (Qualtrics, SurveyMonkey, Formbricks, LimeSurvey, Tally, Fillout, Cognito Forms, etc.):

- **Question bank** expansion/creation (and designer authoring UI/Add to form), **piping** (`{{fieldKey}}`, `{{field:key}}`, `{{score:id}}`, `{{nps:field}}`) applied to labels/options in authoritative views, and deterministic seeded **choice randomisation**.
- **Quotas** with `equals`/`notEquals`/`in`/`notIn`/`exists`/`notExists`/`contains`/`notContains`/`greaterThan`/`greaterOrEqual`/`lessThan`/`lessOrEqual`/`between`/`all` matching and summaries, plus **weighted quotas** (`weight` multiplies each matching response; `weightField` sums a numeric answer per response, e.g. household size) with non-overshooting capacity checks; enforced on normal and offline submissions (409 `quota_exceeded`, including `weighted`/`weight` details for weighted quotas, idempotent offline replay still succeeds). Author quotas and question-bank items in the designer **Form details** tab.
- **Scoring** (choice/numeric with bands/percentages), **NPS** computation/benchmarks and survey results reporting (`summariseSurveyResults`: per-question distributions/averages, NPS, scores, quota usage, benchmarks, warnings).
- **Cross-form benchmarks and export reporting:** survey reports compare the same metric across forms (`responses`, `nps:<field>`, `score:<id>`, `question:<field>:average`) with cohort averages, deltas, direction-aware ranks and metric min/max; the admin Analytics **Cross-form benchmarks** tables show benchmark vs cohort and metric cohorts. **Export survey CSV/JSON** downloads (or `GET /admin/api/analytics/survey/export?format=json|csv`) produce tidy survey-specific export rows including summary/NPS/score/quota/benchmark/question/cross-form metric and benchmark rows for spreadsheet/BI use; exports are permission-scoped and audited.
- Admin **Analytics** returns `survey.forms` and `survey.crossForm`; the **Survey results** panel renders per-form reports, cross-form benchmark/metric tables and export buttons.

Survey authoring includes grouped operator choices, adaptive value hints/labels, numeric-only weight-field options, duplicate-ID checks and inline range/value validation. See [`docs/form-format.md`](../form-format.md) and `packages/core/test/survey-capability.test.ts`, `packages/server/test/survey-capability.test.ts`, `packages/host/test/survey-report.test.ts`, `packages/host/e2e/survey-authoring.spec.ts`, `packages/host/e2e/survey-results.spec.ts`.

## 10. Accessibility, RTL and mobile behaviour

- GDS pages include skip link, landmarks, labelled controls, error summary/focus management and axe-tested markup; map, WYSIWYG, CAPTCHA and payment controls have keyboard paths and accessible status text.
- RTL languages set `dir="rtl"` from the resolved locale/theme; check layout with your translation pack.
- Offline banner, uploads and dialogs are responsive and touch-friendly; embedded forms use the compact shell.
- Manual WCAG 2.2 AA certification and a penetration test remain human sign-off tasks; automated axe checks run in CI/tests and the visual regression spec covers key public states (`pnpm test:visual`).
