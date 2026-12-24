# 04 - Operations, cases and analytics

This guide covers day-to-day host operations after services go live: reviewing submissions, running case queues and SLAs, monitoring outboxes and webhooks, reading analytics, exporting data, protecting PII, and retaining/backing up data.

| Capture | Area of interest |
| --- | --- |
| ![Admin overview](../screenshots/30-host-admin-overview.png) | Operational summary cards. |
| ![Submissions](../screenshots/38-host-admin-submissions.png) | Searchable/filterable submission list. |
| ![Submission detail](../screenshots/39-host-admin-submission-detail.png) | Answers, attachments, Print summary / Download PDF and audit metadata. |
| ![Cases](../screenshots/78-admin-case-detail-process-tasks.png) | Case detail: queue, priority, SLA, generated tasks and timeline. |
| ![Analytics queue dashboard](../screenshots/75-admin-analytics-queue-dashboard.png) | Open/unassigned/SLA-overdue cards and call-centre queue dashboard. |
| ![Queue and assignee tables](../screenshots/79-admin-analytics-queue-tables.png) | Queue SLA/priority breakdown, queue/assignee workload tables. |
| ![SLA and assignee workload](../screenshots/76-admin-analytics-sla-assignee-workload.png) | SLA/priority counts and assignee deadlines. |
| ![Event dead-letter bulk](../screenshots/85-admin-events-dead-letter-bulk.png) | Failed delivery selection, retry selected/all and delete selected (highlighted). |
| ![PII policies](../screenshots/84-admin-maintenance-pii-policies.png) | PII policy scope, strategies, scan patterns and field rules (highlighted). |
| ![Maintenance](../screenshots/42-host-admin-maintenance.png) | Backups, retention, outbox/export tools. |

## 1. Submissions

**Submissions** (`/admin/submissions`) lists submissions with form/date filters and permission scoping (`submissions.read` globally or per form). Open a submission to see **Answers**, attachments, reference, session/form version, owner, timestamps and actions:

- **Print summary** opens the printable HTML summary (`/admin/api/submissions/:id/summary`).
- **Download PDF** streams the templated PDF (`/admin/api/submissions/:id/pdf`), applying `metadata.extensions.pdfSummary`/`documents.summaryPdf` when present and recording audit metadata.
- **Erase** removes the submission/session data for that submission with `submissions.manage` and audit.
- Bulk **Export** offers CSV, JSON, attachment manifest and ZIP evidence archive, with form/date filters. CSV cells that look like spreadsheet formulas are neutralised. Exports apply effective PII policies (section 6) and audit the action.

Saved export presets and scheduled exports live under **Maintenance → Saved exports and schedules**: choose CSV/JSON/manifest/ZIP, frequency (manual/daily/weekly/monthly), optional UTC hour/day, and download/run/delete runs. Scheduled runs write files to the configured export directory with restricted permissions and publish an `export.run` event.

## 2. Sessions, outbox and email outbox

- **Sessions** shows draft/submitted sessions and supports staff inspection with `submissions.read`; retention removes old drafts/submitted sessions according to host configuration.
- **Outbox** shows action events created by submissions (pending/processing/delivered/failed) and exposes retry/process controls. Delivery workers claim rows with leases, apply retry/backoff and record failures; bulk/CSV/JSON/manifest/ZIP exports and case notifications can also be driven through actions/connectors.
- **Automatic email outbox** (`EmailOutboxStore`, shown in Maintenance and via `/admin/api/email/outbox`) queues resume links, case-received notifications, case updates and case assignment emails. Staff can inspect status (bodies omitted) and retry failed sends (`operations.manage`). SMTP is configured via an email action connector (`host`, `port`, `starttls`, `from`, `replyTo`, credentials `env:` references). Internal-only case notes do not send email.

## 3. Analytics dashboard

**Analytics** (`/admin/analytics`) queries `GET /admin/api/analytics?days=&formId=&from=&to=` with permission scoping. It includes:

- **Submissions**: daily zero-filled UTC buckets, by-form breakdown, totals with `rolledUpSubmissions` and a `rollups` summary.
- **Cases/tasks**: totals, open/unassigned counts, status counts (received/in_progress/awaiting_information/decision/completed/rejected/closed), priority counts (low/normal/high/urgent), SLA metrics (`withSla`, `active`, `overdue`, `dueSoon`, `openWithoutSla`, `completedOnTime`, `breached`, `metRate`), task counts (open/in-progress/done/cancelled/overdue).
- **Call-centre queue dashboard**: per-queue total/open/unassigned counts, status/priority breakdown, SLA counters, open/overdue task counts and per-queue assignee workload; assignee workload lists queues, case/task counts, overdue cases, priority mix and next task/SLA deadlines.
- **Survey results** panel when forms carry survey configuration (NPS, scoring, quotas, benchmarks, question distributions and warnings). Quota tables show weighted used usage, matching response count, limit and remaining, with a `(weighted)` marker for weighted quotas. **Cross-form benchmarks** compares identical metrics across forms (cohort average, difference, cohort status, direction-aware rank) and lists metric cohorts (forms/responses/average/lowest/highest). **Export survey CSV/JSON** downloads survey-specific reports from `/admin/api/analytics/survey/export`, including cross-form metric and benchmark rows and audit logging. Survey question-bank items and weighted quotas are authored in the designer **Form details** tab; publish warnings are returned as `surveyWarnings` by the admin publish API and shown in the designer issues panel.
- **System health** for operators with `operations.read`: outbox counts and audit event total.

## 4. Cases, tasks, queues and SLAs

Submitting a form idempotently creates a case (`CASE-XXXXXXXX`) per session and adds `caseReference`, `caseStatus` and `caseStatusUrl` to the confirmation. The admin **Cases** page (`/admin/cases`) provides:

- Filters for queue, assignee, priority and `overdue=true`; status/priority/queue/assignee/SLA fields on case detail.
- Case detail with public status/message timeline (public events are shown in the applicant portal), internal notes/events, and tasks (create/update status/assignee/due date).
- **Process automation from Service Designer process/case exports**: `metadata.extensions.caseAutomation` supplies case type/queue/priority/SLA minutes, initial task definitions, due offsets and escalation steps. The host applies queue/priority/SLA/initial tasks on submission and uses per-form escalation steps ahead of the global policy. Hosted Service Designer Task API / FillTask API endpoints are not called: staff use the CrownForms **Cases** workspace/admin APIs (or the public case-status portal for applicants), and unsupported vendor constructs are preserved with warnings during import.
- **Multi-step escalation**: `caseAutomation.escalationSteps` (or host CLI/config) triggers ordered escalation steps at offsets before/after SLA due time: raise priority (never lower), reassign queue/owner, suppress/override notifications, add notes and optional follow-up tasks. Applied steps persist (`host_case_escalations`), are exposed on case detail/API, audited/published as `case.escalated`, emailed with per-step dedupe keys, and reset if the SLA due date changes. Legacy single-step escalation remains the default without a policy.
- **Parallel branches** in flows are handled by the engine/authority (section ordering, validation/actions across branches) and shown in the flow editor; cases/tasks are generated from the resulting submission actions.

Public case status is available at `/case-status` (see [03 - Public forms, payments and offline](03-public-forms-payments-and-offline.md#3-case-status-portal)).

## 5. Event subscriptions, webhooks and dead-letter bulk actions

**Event subscriptions** (`/admin/events`, formerly `/webhooks`) manages signed webhook subscriptions:

- Create a subscription with name, endpoint URL and event filters (`*` or specific events: `submission.created`, `case.created`, `case.updated`, `case.assigned`, `case.escalated`, `export.run`). URL targets are SSRF-validated (`webhooks.allowPrivate` for private networks/tests).
- Signing secrets are generated/returned once and never listed again; rotate via PATCH. Deliveries send `X-CrownForms-Event`, `X-CrownForms-Event-Id`, `X-CrownForms-Delivery`, `X-CrownForms-Timestamp` and `X-CrownForms-Signature: sha256=<HMAC-SHA256(timestamp.body)>`.
- The delivery worker claims due rows with leases, treats only 2xx as success, retries with exponential backoff until max attempts, marks exhausted deliveries `failed` (dead letters), records response status/error/attempts, audits `events.delivery.failed` and supports single retry for failed rows.

**Dead-letter bulk actions** (highlighted in capture 85):

- In the **Recent deliveries** panel, failed deliveries show a checkbox; use **Select all failed** to toggle all visible failed rows.
- **Retry selected (n)** and **Retry all failed** call `POST /admin/api/events/deliveries/bulk-retry` with `{ ids?: string[], subscriptionId?: string }`. Only `failed` rows are reset to `pending` with `attempts = 0` and `nextAttemptAt = now`; non-failed rows selected accidentally are skipped and reported in the `skipped` count. Omitting `ids` retries all failed rows (optionally scoped to one subscription, up to 500).
- **Delete selected (n)** calls `POST /admin/api/events/deliveries/bulk-delete` with `{ ids: string[] }` (default `status: "failed"`), removing only the selected failed rows. Omitting `ids` with `status: "failed"` deletes failed rows in bulk; non-failed statuses require explicit ids and are intended for maintenance tooling.
- Responses return counts/ids (`{ retried, skipped, ids }` / `{ deleted, ids }`); actions require `operations.manage`, reject invalid ids/statuses (400), unknown subscriptions (404) and audit `events.delivery.bulk_retry` / `events.delivery.bulk_delete` with scope and counts. The UI refreshes after each action and shows a notice.

## 6. PII redaction, audit export and privacy report

**Maintenance → PII redaction policies** manages `PiiPolicyStore` (`host_pii_policies`):

- **Policy scope**: global `*` (default for forms without their own policy) or a specific form ID (overrides global). Save with **Save PII policy**; **Delete policy** removes a form-specific policy so it falls back to global.
- **Default strategy for unmatched fields**: `redact`, `mask`, `hash` or `remove`; **Redact submission exports automatically** toggles whether exports apply the policy.
- **Free-text scan patterns**: `email`, `phone`, `postcode`, `nino`, `card` applied to free-text values, tokens, confirmations and audit metadata.
- **Field rules**: match a field key anywhere (`email`), a dotted path (`applicant.email`) or glob (`contact.*`); choose strategy (`redact` replacing with `[REDACTED]` unless a replacement/category is given, `mask` keeping trailing visible characters, `hash` using a SHA-256 prefix, `remove` deleting the value), optional category/replacement/visible chars/regex pattern/reason.
- **Audit export and privacy report**: download structured audit JSON/CSV (`/admin/api/audit/export?format=json|csv`, global policy applied, audited `audit.export` with PII-safe `pii` summary). `GET /admin/api/pii/report?formId=&days=&from=&to=` returns policy coverage, strategy/category/scan summaries, submissions in scope, export redaction aggregation and audit usage without raw PII.
- Submission exports add PII-safe `pii` metadata and an `X-CrownForms-PII-Redacted` header; bypassing redaction requires global `operations.manage` and is audited as `pii.redaction_bypassed`.
- Admin API: `GET /admin/api/pii/policies`, `PUT/DELETE /admin/api/pii/policies/:formId`, `GET /admin/api/pii/report`, `GET /admin/api/audit/export`.

## 7. Analytics retention rollups

Analytics normally derives counts from current submissions. To keep historical aggregate analytics when raw submission records are pruned:

1. Configure `retention.submissionsMaxAgeMs` on the host (default `false` keeps submission history). Existing session retention (`draftMaxAgeMs`, `submittedMaxAgeMs`) still controls sessions.
2. During `host.pruneSessions()` (or the retention interval), submissions older than the configured age are summarised by submitted day and form into `analytics_daily_rollups`, then deleted. Repeated prunes do not double count.
3. `GET /admin/api/analytics` merges rollups in the requested date range (honouring the form filter and the caller's allowed forms) into `submissionsByDay`, `submissionsByForm`, `totals.submissions` and `totals.rolledUpSubmissions`; it returns `rollups: { submissions, days }`.
4. Inspect rollups with `GET /admin/api/analytics/rollups?from=YYYY-MM-DD&to=YYYY-MM-DD&formId=`. Prune old rollups with `POST /admin/api/analytics/rollups/prune` (`{ before?: "YYYY-MM-DD", retentionDays?: number }`, default 365 days relative to host clock); the action requires `operations.manage` and audits `analytics.rollups.prune`. In code use `host.analyticsRollups` and `host.pruneAnalyticsRollups(beforeDay)`.
5. Rollups store only day/form/count, never submitted values, so survey distributions and PII-sensitive reporting apply only to raw submissions still retained.

Tests: `packages/host/test/analytics-events.test.ts` (retention rollup capture, merge, listing, pruning and default retention-days window).

## 8. Audit log and metrics

- **Audit log** (`security.audit`, default on) stores an append-only SQLite trail (`host_audit_log`): admin login/logout, form/publish/access/theme/connector/data-source/operations mutations, public sign-in/out, resume requests/consumption, exports/erasure, PII policy/export changes, event delivery actions and rollup pruning. `GET /admin/api/audit?limit=&action=&actorId=&since=` requires `operations.read`; retention is suggested by `security.auditRetentionMs` (default 365 days) and `host.audit.prune(cutoffIso)` removes old entries.
- **Metrics**: `GET /metrics` exposes Prometheus gauges/counters for submissions, sessions, outbox, cases and audit totals; `/healthz` is liveness-only and `/readyz` checks database readiness without leaking details.
- **Structured logs and tracing**: the host emits JSON lines and W3C trace context by default for HTTP requests, `/v1` authority handling and background workers; configure with `--log-format`, `--log-level`, `--log-redact` or `CROWN_FORMS_LOG_*` (see [05 - Access, security and deployment](05-access-security-and-deployment.md#6-health-readiness-metrics-logs-and-tracing)). Request lines include `method`, sanitised `path`, `status`, `durationMs` and `traceId`; responses include `traceparent` and `X-CrownForms-Trace-Id`; secret-like fields and resume-token path segments are redacted. Audit exports apply PII policies and record their own safe summaries (section 6).

## 9. Backups and restore

**Maintenance → Backups** creates a consistent compact SQLite copy via `VACUUM INTO` (or `host.createBackup()` / admin backup endpoint). Backups are written to the configured directory; restore by stopping the host and replacing the database file while preserving file permissions. Use `pg_dump`/`pg_basebackup` in PostgreSQL mode. See [`docs/deployment.md`](../deployment.md) and [`docs/postgres.md`](../postgres.md) for drill procedures and SQLite→PostgreSQL cut-over.

## 10. Retention, backups and maintenance

**Maintenance** (`/admin/maintenance`) collects the operational controls in one place:

- **Backups** - create/list backups.
- **Session retention** - prune expired drafts/submitted sessions now (uses configured retention; rollups are captured before configured submission pruning).
- **Outbox worker / email outbox** - process pending action events and inspect auto-email status.
- **Submission export / saved exports and schedules** - filters, formats, presets, schedules and recent runs.
- **Upload retention** - prune expired/orphaned uploads and quarantined files.
- **PII redaction policies / audit export and privacy report** - section 6.
- **Recent audit events / system information** - recent trail and runtime details.

## 11. Verification

- `packages/host/test/analytics-events.test.ts`: aggregate analytics, case/task/queue/SLA/assignee summaries, survey reports hook, event subscriptions/retries, bulk dead-letter retry/delete, analytics retention rollups.
- `packages/host/test/pii-audit.test.ts`: PII policy engine/store, redacted submission/audit exports, privacy report, bypass/permission flow, scheduled export redaction.
- `packages/host/test/case-operations.test.ts`, `multi-step-escalation.test.ts`, `process-case.test.ts`, `queue-dashboard.test.ts`: case operations, escalation, process conversion, queue dashboards.
- `packages/host/test/security.test.ts`, `export-schedules.test.ts`, `email-outbox.test.ts`, `designer-drafts.test.ts`: security/exports/schedules/email/drafts.
- `packages/host/test/logging.test.ts`, `packages/server/test/logging.test.ts`, `packages/server/test/authority.test.ts`: JSON/pretty/silent logs, levels/redaction/error serialisation, W3C traceparent propagation, host/server request trace linking and all worker spans.
- `packages/host/test/load-soak.test.ts`: nearest-rank latency/target evaluation, failure reporting, health/form/mixed workload scenarios, JSON/Markdown report formatting and SQLite + PostgreSQL (PGlite) host runs; CLI recipes are in [`docs/deployment.md`](../deployment.md#load-and-soak-testing).
- Playwright: `analytics.spec.ts`, `cases.spec.ts`, `payments.spec.ts`, `offline.spec.ts`, `designer-drafts.spec.ts`, `captcha.spec.ts`, `survey-results.spec.ts`.
