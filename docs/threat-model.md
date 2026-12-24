# CrownForms threat model and security test plan

Snapshot: **24 December 2026**. Scope: default `@crownforms/host` (Node HTTP server, admin console, public/embed forms, SQLite store, upload routes, payment routes, save/resume links, outbox) and the `@crownforms/server` authority service. This document is a working threat model and test plan, not a third-party penetration-test certificate.

## Assets and trust boundaries

| Asset | Protection goal | Where it lives |
| --- | --- | --- |
| Published form definitions | Integrity; no unauthorised publish or version switch; no executable vendor JavaScript | `form_versions` / `form_current`, admin API |
| Session drafts and submissions | Confidentiality/integrity; owner-scoped access; tamper-resistant optimistic revisions | `sessions`, `submissions`, authoritative service |
| Uploaded files | Confidentiality/integrity; owner-scoped download/delete; malware cannot be accepted; retention is enforceable | Local uploads directory or S3-compatible `UploadObjectStore`; `uploads/` + `quarantine/` keys |
| Identity/auth sessions | Session theft/cross-site request forgery resistance; admin authorization | Auth cookies, `auth_sessions`, scoped grants, CSRF origin checks |
| Connector/lookup config | Secrets stay server-side; SSRF blocked by default; admin-only changes | `lookup_sources`, `action_connectors`, env secrets |
| Payment intents/webhooks | Idempotent creation; provider webhook authenticity; replay/tamper rejection; refund authorization | `payment_intents`, `payment_events`, provider adapters |
| Resume links | Single-use, expiring, unguessable, ownership checked, hashed at rest | `resume_tokens` (SHA-256 hashes only) |
| Audit trail | Administrative mutations and security events are attributable and durable | `host_audit_log` |
| Themes/settings | Only authorised admins can edit custom themes; built-in GDS theme protected; CSS sanitised | `auth_themes`, form/container assignments |

Trust boundaries: browser/untrusted internet → host HTTP server; signed-in admin browser → admin API; public/embed browser → `/v1` and `/embed/api`; host → configured external identity/payment/HTTP/SMTP/object-storage endpoints; host → SQLite file.

## Threats and controls

| ID | Threat | Existing controls | Evidence / tests | Residual risk / follow-up |
| --- | --- | --- | --- | --- |
| T1 | Cross-site request forgery on cookie-authenticated mutations | Same-origin `Origin`/`Referer` validation, `Sec-Fetch-Site: cross-site` rejection, HttpOnly SameSite cookies, CORS limited to embed assets | `packages/host/test/security.test.ts` (cross-site rejected, same-origin accepted) | Add double-submit CSRF token if deploying with permissive proxy origin rewriting; keep `security.csrf.allowedOrigins` minimal |
| T2 | Credential stuffing / API flooding | Per-IP fixed-window limits for auth, admin, upload and API buckets; `Retry-After`; body limits on JSON/multipart/upload routes | `security.test.ts` rate-limit test; `packages/server/test/uploads.test.ts` size limits | Tune limits per deployment; rate limiter is in-memory per process, so use an edge limiter with multiple replicas |
| T3 | XSS / HTML injection in form labels/content/themes | Vendor JavaScript never executed; HTML sanitised in renderers; theme CSS sanitised; React escaping; CSP-friendly static assets | Renderer accessibility/unit tests; `theme.test.ts` sanitisation tests | Manual CSP deployment review; current host does not yet emit a strict nonce-based CSP for all pages |
| T4 | Malicious or abusive uploads | Size/type limits, principal ownership, random server ids, sanitised filenames, optional scanner hook, quarantine storage, retention pruning, download `nosniff` + sandbox CSP + attachment disposition | `packages/server/test/uploads.test.ts`, `upload-storage.test.ts`, `packages/host/test/uploads.test.ts`, `uploads-object-storage.test.ts`, `security.test.ts` | Integrate a real AV/ClamAV scanner via `uploads.scanner`; scan object storage asynchronously if required by policy |
| T5 | Direct object URL guessing | Upload ids are random UUIDs; object keys are prefixed and only served through the host's owned `/uploads/:id` route | `uploads-object-storage.test.ts`, `uploads.test.ts` | Keep buckets private; use least-privilege bucket credentials limited to the configured prefix |
| T6 | Upload metadata/ownership tampering | Authority canonicalises file values from server-side metadata and rejects unknown/unowned ids | `packages/server/test/upload-storage.test.ts`, `packages/core/test/extended-fields.test.ts` | None identified |
| T7 | Resume-link replay or forwarding | 256-bit random tokens, only SHA-256 hashes stored, single-use atomic update, expiry, draft/owner validation, audit of request/consume | `packages/host/test/resume.test.ts` | Link is a bearer credential until first use; keep TTL short where policy requires and deliver only to verified email |
| T8 | Staff abuse via resume links | Scoped `submissions.read` permission on the draft's form, attribution (`createdBy`/audit), JSON-only API | `resume.test.ts` staff-attributed test | Add explicit 4-eyes approval if policy requires |
| T9 | Payment webhook forgery/replay | HMAC-SHA-256 signature verification (Stripe timestamp tolerance 5 minutes; GOV.UK Pay/Pay-Signature; GoCardless; sandbox), raw-body verification, unique `(provider, event_id)` ledger, audit of rejected webhooks | `packages/core/test/payment-documents.test.ts`, `packages/host/test/payments.test.ts` | Verify live provider header/schema versions with contract tests before production; add payload replay cache if providers reuse event ids |
| T10 | Payment/refund privilege abuse | Default sandbox only; real provider credentials supplied server-side; refund requires global `operations.manage`; amount bounds; audit entries | `payments.test.ts` | Add per-form payment limits/quotas and approval workflows for refunds |
| T11 | SSRF via lookups/connectors/URL import | Private/loopback/link-local address and redirect blocking unless `allowPrivate` is explicit for trusted on-prem connectors | `packages/host/test/resources.test.ts`, examples public URL tests | Keep `allowPrivate` off for internet-facing deployments; review DNS rebinding protections as infrastructure evolves |
| T12 | Secret leakage | Provider/SMTP/connector secrets stay server-side or `env:` references; admin responses mask secret fields; public payment responses omit `clientSecret` | `auth.test.ts`, `resources.test.ts`, `payments.test.ts` | Use a secret manager and rotate credentials; audit `env:` resolution logs |
| T13 | Unauthorised admin change / tampering | Scoped permission checks on every admin route; append-only SQLite `host_audit_log`; fake provider disabled in production config | `packages/host/test/admin.test.ts`, `security.test.ts`, `themes.test.ts` | Ship audit log to append-only external storage for high-assurance environments |
| T14 | Expression/script code execution | No vendor JavaScript execution; AST/script plans mapped to safe API; formula evaluation is pure/synchronous; unknown constructs preserved with warnings | `packages/core/test/achieve-script*.test.ts`, importer tests | Continue fuzzing expression parser/evaluator on new importer output |
| T15 | Session/revision tampering | Optimistic concurrency, server-side validation and recomputation of calculated/hidden fields, owner checks | `packages/server/test/*`, `packages/host/test/host.test.ts` | None identified |
| T16 | Data minimisation/erasure misuse | Erasure requires `submissions.manage`; audit records erasure count; retention hooks prune drafts/uploads/audit | `security.test.ts`, `uploads-object-storage.test.ts` | Add scheduled retention jobs and legal-hold override policy per deployment |
| T17 | SQL injection | Parameterised SQLite statements throughout host stores; no dynamic SQL interpolation of user input | Store/unit tests; code review | Add dependency/SAST scanning to CI |
| T18 | Dependency/supply chain | Lockfile committed; runtime Node >=24; minimal runtime dependencies | `pnpm-lock.yaml` | Add `pnpm audit`/SBOM generation in CI |

## Security verification plan

Automated checks already in the repository:

- `pnpm test` — all package unit/integration tests (core, server, renderer, designer, host), including CSRF, rate limiting, audit, payments, uploads, resume, SSRF, permissions and scoping.
- `pnpm test:corpus` — 42 corpus checks over converted Service Designer/GOSS/Jadu/Power Pages samples.
- `pnpm test:e2e` — Playwright admin/public/accessibility journeys (requires Chromium; the opt-in live public network import test is skipped in CI).
- `pnpm --filter @crownforms/host exec playwright test e2e/accessibility.spec.ts` and `e2e/visual.spec.ts` — axe WCAG 2.2 AA scans and visual baselines.

Manual/pre-production gates:

1. Run the host with HTTPS and production identity providers; confirm fake login is disabled.
2. Verify CSRF/Origin behaviour behind the real reverse proxy (`x-forwarded-host`/`x-forwarded-proto`), and tune rate limits.
3. Configure real upload scanning, private S3-compatible bucket, least-privilege keys, retention and backups; perform a restore drill (`host.backup` → restore into a new database, verify forms/sessions/submissions).
4. Configure payment provider sandbox credentials and webhook secrets; replay/tamper negative tests against staging endpoints; verify refunds with least-privilege staff.
5. Review audit log export, retention and alerting; run dependency/SAST scanning and an independent penetration test before a high-assurance launch.
6. Execute the manual WCAG 2.2 AA checklist in `docs/accessibility-audit.md`.

## Known limitations to track

- Rate limiting and upload/audit retention are single-process by default; production multi-replica deployments need an edge/distributed limiter and PostgreSQL/object-storage migration.
- No SAML/SCIM/MFA/CAPTCHA integration yet.
- Audit log is SQLite-backed and not yet streamed to an append-only external sink.
- Visual snapshot baselines are platform-specific (`win32` baselines committed); generate matching baselines in CI images or run the visual suite in a pinned container.
