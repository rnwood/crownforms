# Default host

`@crownforms/host` is the batteries-included backend and browser UI for running CrownForms forms with server-side authority. It combines the authoritative `@crownforms/server` service with a SQLite store, a built-in `ServerFormRenderer` application, a durable outbox worker, session retention, backups and a CLI.

The lower-level packages remain embeddable and storage-agnostic:

- `@crownforms/core` — common model, expressions, converters, `FormEngine`/`FormApi` and authority session logic (optional in-browser engine for embedding/standalone previews).
- `@crownforms/server` — `FormAuthorityService`, HTTP handler, `FormAuthorityStore` contract, session evaluation, lookups and submissions.
- `@crownforms/host` — default host wiring for Node: SQLite store, server, UI and workers.

## Quick start

Requires Node.js 24+ (for built-in `node:sqlite`).

```sh
pnpm install
pnpm build

mkdir forms
# Put one or more common-format *.form.json definitions in ./forms
pnpm host -- --database ./crownforms.sqlite --forms ./forms --port 3000
```

Then open `http://127.0.0.1:3000/` for the built-in forms list, or `/forms/<form-id>` for a form. The same server exposes the authoritative `/v1/...` API and serves its own JS/CSS/font assets.

CLI options can also be set with environment variables:

| Option | Environment | Default |
| --- | --- | --- |
| `--port <number>` | `CROWN_FORMS_PORT` | `3000` |
| `--host <hostname>` | `CROWN_FORMS_HOST` | `127.0.0.1` |
| `--database <path>` | `CROWN_FORMS_DATABASE` | `./crownforms.sqlite` |
| `--forms <directory>` | `CROWN_FORMS_DIR` | `./forms` |
| `--base-path <path>` | `CROWN_FORMS_BASE_PATH` | `""` |
| `--no-ui` | — | UI enabled |
| `--no-outbox` | — | outbox enabled |

`--forms` recursively publishes every file ending in `.form.json`; the version defaults to the content hash prefix, so restarting with an unchanged file is idempotent and editing a file publishes a new immutable version. Existing sessions stay pinned to the version they started on.

## Programmatic use

```ts
import { createCrownFormsHost } from "@crownforms/host";

const host = createCrownFormsHost({
  databasePath: "./data/crownforms.sqlite",
  // Optional custom authentication; omit for anonymous cookie principals on public forms.
  // principal: async (request) => verifySessionCookie(request),
  service: {
    context: async (_session, principal) => ({
      tokens: { caseRef: await lookupCaseReference(principal.id) },
    }),
    lookupAdapter: async ({ lookup, query, principal }) => {
      return loadAuthoritativeChoices(lookup.source, query, principal);
    },
    onSubmit: async ({ payload, principal }) => {
      return { reference: await saveSubmission(payload, principal), message: "Application received." };
    },
    authorize: async (action, principal, context) => {
      return canUseForm(principal, context);
    },
  },
  onAction: async (action, context) => {
    // Runs from the durable outbox worker with retries.
    await performServerAction(action, context.payload, context.principal);
  },
});

await host.publishForm(formDefinition, { version: "2026-12-22" });
// or: await host.publishFormsFromDirectory("./forms");

const { url } = await host.listen(3000);
console.log(`CrownForms listening at ${url}`);
```

Returned handles:

- `host.service` / `host.handler` — authority service and Fetch API handler for mounting in your own router.
- `host.nodeHandler` / `host.createServer()` — full host listener (`/v1` API, built-in UI, `/assets`, `/healthz`).
- `host.listen(port?, hostname?)` — start and return `{ port, hostname, url, server }`.
- `host.publishForm(...)` / `host.publishFormsFromDirectory(dir)` — publish immutable form versions.
- `host.processOutboxOnce()` / `startOutbox()` / `stopOutbox()` — outbox worker control.
- `host.pruneSessions()` — retention cleanup.
- `host.backup(path)` — consistent SQLite `VACUUM INTO` backup (fails if the destination exists).
- `host.close()` — stop workers/listener and close SQLite.

## SQLite store

`SqliteFormAuthorityStore` uses Node's built-in `node:sqlite` with:

- `journal_mode = WAL`, `synchronous = FULL`, `foreign_keys = ON`, configurable `busy_timeout`.
- Schema migrations tracked with `PRAGMA user_version` (current schema version `1`).
- File permissions restricted to `0600` on POSIX platforms and parent directories created with `0700`.
- Tables: `form_versions` + `form_current` (immutable versions and current pointer), `sessions` (JSON records plus indexed ownership/status/revision/timestamps), `submissions` (payload/confirmation/idempotency), and `outbox_events`.
- **Optimistic concurrency**: `saveSession(record, { expectedRevision })` returns `false` when another request has changed the session; the service turns this into `409 revision_conflict` with the current view.
- **Atomic submission finalisation**: `commitSubmission` updates the submitted session with its revision check, inserts the submission and idempotency key, and inserts all outbox events in one transaction. Failed writes roll back completely.
- **Outbox lifecycle**: claim due events with lease recovery, increment attempts, mark delivered, retry with backoff/`available_at`, or mark failed after `maxAttempts`.
- **Retention**: `deleteSessionsBefore(cutoff, { status })`. The host defaults to pruning draft sessions older than 7 days and keeping submitted sessions; configure with `retention` or disable with `retention: false`. Submission records survive session pruning.

SQLite is the default for a single host process. Do not share the database file across multiple app processes or put it on a network filesystem; implement the same `FormAuthorityStore` contract with PostgreSQL for horizontally scaled deployments. DuckDB is not used for the transactional store; it is only suitable for optional reporting/analytics later.

## Authentication model

- **Default (public forms):** the host issues an `HttpOnly`, `SameSite=Lax` anonymous cookie (`crownforms_user`) containing a random 128-bit token. Sessions are bound to that principal token; another browser cookie gets `403` on those sessions. `Secure` is set automatically when `x-forwarded-proto: https` is received (or set `secureCookies: true`).
- **Existing authenticated services:** pass `principal: (request) => ...` to map your own OIDC/session/SSO identity to `{ id, ... }`. The host does not issue anonymous cookies in that mode. Add CSRF protection in your web layer for cookie-authenticated mutations and use `createFormAuthorityClient({ headers: ... })` with a CSRF token.
- Form publishing is in-process/CLI only; there is no unauthenticated admin HTTP endpoint.

## Outbox and side effects

With the default `actionMode: "outbox"`:

- On successful submission the authoritative service writes the submitted session, submission record, idempotency key and queued flow-action events in one SQLite transaction.
- `onAction` is not called before commit. The host worker claims due events (`processOutboxOnce` runs on an interval, default 2s), dispatches them through `FormAuthorityService.dispatchOutboxEvent`, and marks them delivered.
- Failures are retried with exponential backoff (defaults: 5 attempts, 1s base delay, 60s cap). Stale `processing` leases are returned to `pending`.
- Idempotent re-submission with the same `idempotencyKey` replays the original confirmation without creating more outbox events or re-running confirmation hooks.
- `onSubmit` builds the immediate confirmation (reference/message/redirect) and should be side-effect free; do durable side effects in `onAction` or your own outbox consumer. `outbox: false` (or `--no-outbox`) runs `onAction` inline before commit for simple embedded use.

Action dispatch reconstructs the service context using the session owner principal (`{ id: session.ownerId }`); context callbacks that need richer principal data should load it from server-side state using that id.

## Built-in UI

The host serves a small browser application built on `ServerFormRenderer` and `createFormAuthorityClient`:

- `/` — lists published forms with titles/descriptions and links to `/forms/<id>`.
- `/forms/<id>` — creates a new server session for that form and renders only the authoritative view state; all conditions, calculations, validation, flow navigation, lookups and submission happen on the backend.
- `/healthz` — `{ status: "ok", forms: <count> }`.
- `/assets/host-client.js`, `/assets/host-client.css`, `/assets/fonts/*`, `/assets/images/*` — bundled UI, GOV.UK Frontend CSS/fonts/images.
- `basePath` prefixes all of the above and the API (`/crownforms/v1/...`).

The browser bundle contains no rules, formulas or trusted calculations; the engine packages remain available separately for embedding the form runtime into other contexts.

## Deployment notes

- Run behind HTTPS so cookies are `Secure`; put a reverse proxy in front if needed and set `x-forwarded-proto`.
- Back up SQLite regularly with `host.backup(path)` (or `VACUUM INTO`); test restores. Do not copy a live WAL database file without its companion files.
- Keep the SQLite file outside the web root with OS permissions restricted to the service user.
- Enforce rate limits and request body limits at the HTTP edge; configure an external lookup/action worker if side effects are heavy.
- For multi-replica/HA deployments, move to PostgreSQL rather than sharing SQLite.
- `ServerFormRenderer` currently renders file fields as host-managed (no signed upload endpoint yet) and does not call a server endpoint for `button` field actions (use the `onAction` prop for host UI actions).

## Tests

`packages/host/test/sqlite-store.test.ts` covers migrations, WAL, immutable version publication, optimistic revision checks, transactional submission/outbox commits, rollback on outbox failure, lease/retry/failure state transitions, retention pruning and backups. `packages/host/test/host.test.ts` covers the HTTP API + cookie principal + built-in UI bootstrap, basePath mounting, SQLite persistence across host restarts, outbox retries/failure, concurrent stale-input rejection, retention, backups and custom principal/inline mode.
