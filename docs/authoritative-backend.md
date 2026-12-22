# Authoritative backend and frontend split

`@crownforms/server` is the new server-side authority for common-format forms.
The browser is treated as untrusted: it renders an authoritative **view state**
and sends commands, while every condition, calculation, flow transition,
lookup, validation and submission is evaluated on the server using the shared
`@crownforms/core` engine and script-plan interpreter.

> Running production forms? Use the [default host](host.md)
> (`@crownforms/host`), which wires this service to a SQLite store, built-in
> `ServerFormRenderer` UI, optimistic concurrency, transactional submissions,
> durable outbox actions, retention and backups. The lower-level packages stay
> storage-agnostic for embedding in other applications.

```text
Published form versions (immutable) ──▶ @crownforms/server
                                        FormAuthorityService / HTTP handler
                                        FormEngine + attachScriptPlans + executeScriptPlan
                                        session store + lookup adapter + onSubmit/onAction
                                                    │
                                         JSON command / view API
                                                    │
Browser frontend                         FormAuthorityClient (core)
                                         ServerFormRenderer (renderer)
                                         no trusted calculations or rules
```

## Backend package

```ts
import http from "node:http";
import {
  FormAuthorityService,
  MemoryFormAuthorityStore,
  createFormAuthorityFetchHandler,
  createFormAuthorityNodeHandler,
} from "@crownforms/server";

const service = new FormAuthorityService({
  store: new MemoryFormAuthorityStore(), // replace with a database-backed store in production
  context: async (session, principal) => ({
    tokens: { caseRef: await loadCaseRef(principal), userId: principal.id },
    // now defaults to the server clock; functions can supply host expression functions
  }),
  lookupAdapter: async ({ lookup, values, principal, query }) => {
    // Server-side data lookup with authorization and filtering.
    return queryCountries({ source: lookup.source, values, principal, query });
  },
  onSubmit: async ({ payload, principal }) => {
    // Build the confirmation returned to the browser; reference is generated if omitted.
    return { reference: await allocateReference(payload, principal), message: "Application received." };
  },
  onAction: async (action, { payload, principal }) => {
    // With actionMode "outbox" (used by @crownforms/host) active flow actions
    // are written to the store transactionally and dispatched by a retrying worker.
  },
  authorize: async (action, principal, context) => {
    // Optional extra role/tenant checks; ownership is always enforced.
  },
  // Optional: "inline" (default) or "outbox" (requires store.commitSubmission).
  actionMode: "outbox",
});

await service.publishForm(formDefinition, { version: "2026-12-22" });

const handler = createFormAuthorityFetchHandler(service, {
  principal: async (request) => authenticate(request), // return { id, ... } or null → 401
});

// Node http directly:
http.createServer(createFormAuthorityNodeHandler(handler)).listen(3000);
```

For a complete HTTP host with persistence and browser UI, use
`createCrownFormsHost` from `@crownforms/host` (`docs/host.md`).

### API routes

All routes require a valid principal and return `Cache-Control: no-store`.
Requests are limited to 1 MiB JSON (configurable via `maxBodyBytes`).

| Method and path | Body | Purpose |
| --- | --- | --- |
| `GET /v1/forms/{id}/current` | — | Latest public definition (rules/scripts stripped) |
| `GET /v1/forms/{id}/versions/{version}` | — | Specific public definition + version/hash |
| `POST /v1/forms/{id}/sessions` | `{}` | Create session pinned to the current version |
| `GET /v1/sessions/{id}` | — | Current `{ definition, version, hash, view }` |
| `PATCH /v1/sessions/{id}` | `{ revision, changes }` | Apply input deltas; server re-evaluates |
| `POST /v1/sessions/{id}/navigation` | `{ revision, action, targetStageId? }` | `next`, `previous` or `goToStage` (revisit only) |
| `POST /v1/sessions/{id}/lookups/{fieldKey}` | query object | Server-proxied lookup for a visible field |
| `POST /v1/sessions/{id}/submit` | `{ revision, idempotencyKey? }` | Validate, finalise submission and queue/run actions |

Error responses use `{ error: { code, message, details? }, view? }`. `409`
revision conflicts include the current `view`; `422` validation/input failures
include the rejected fields and current view.

### Server-side guarantees

- **Pinned versions.** Sessions store `formId`, `formVersion` and definition
  SHA-256; publishing a new version does not change an existing session.
- **Server-only rules.** Public definitions remove `visibleWhen`,
  `requiredWhen`, `readOnlyWhen`, formulas, validation expressions, script
  plans, action configs, lookup sources and metadata. Clients receive computed
  field visibility/required/read-only/value state instead.
- **Input policy.** Only writable fields on the **active form step** are
  accepted. Unknown, calculated, hidden, read-only, display and future-step
  fields are rejected atomically with a deterministic code; nothing from a
  rejected request is applied. Repeater entries ignore known calculated/
  read-only children and reject unknown keys.
- **Calculations and scripts run on the server.** `evaluateAuthoritativeSubmission`
  and session operations hydrate `FormEngine` from the stored snapshot; mapped
  `ScriptPlan`s run through `executeScriptPlan`/`attachScriptPlans` on the
  server only. Client-side auto-run is not used for authority.
- **Flow enforcement.** `next` validates the current section on the server;
  `goToStage` can only revisit a visible form stage earlier on the active flow
  path; required fields/conditions/actions on skipped steps cannot be bypassed.
- **Hidden values.** Hidden fields are omitted from returned views and
  submission payloads and calculated/read-only fields are never accepted from
  the client.
- **Submission.** Server validates, calls `onSubmit` for the confirmation
  (reference/message), pins confirmation and marks the session submitted.
  `actionMode: "inline"` calls `onAction` before save; `actionMode: "outbox"`
  writes the submitted session, submission/idempotency record and action events
  in one transaction for a retrying worker. `idempotencyKey` replays the
  original result without re-running side effects; a different key after
  submission is `409`.
- **Optimistic concurrency.** Stores that implement `expectedRevision` reject
  stale `applyInputs`, navigation, lookup and submission saves; the service
  reloads the winner and returns `409 revision_conflict` with its view, so
  concurrent requests cannot silently overwrite each other.
- **Persistence hooks.** `FormAuthorityStore` is async-capable and
  storage-agnostic. `MemoryFormAuthorityStore` implements submissions,
  outbox and revision checks for tests/embedded single-process use; the default
  host ships `SqliteFormAuthorityStore` (WAL, `node:sqlite`, migrations,
  transactional outbox, retention, backups). Session snapshots include values,
  overrides, variables, script errors and lookup state for deterministic
  rehydration.
- **Server context.** `tokens`, `now`, host functions and `lookupAdapter` data
  come from server callbacks; client-supplied tokens are ignored.

## Frontend package pieces

`@crownforms/core` exports `createFormAuthorityClient({ baseUrl, fetch?, headers?, credentials? })`
implementing `FormAuthorityClient`. `@crownforms/renderer` exports
`ServerFormRenderer`, a controlled GOV.UK renderer for the authoritative view:

```tsx
import { createFormAuthorityClient } from "@crownforms/core";
import { ServerFormRenderer } from "@crownforms/renderer";

const client = createFormAuthorityClient({
  baseUrl: "https://api.example.gov.uk",
  headers: () => ({ "X-CSRF-Token": readCsrfToken() }),
});

<ServerFormRenderer
  client={client}
  formId="benefits"
  onSubmitted={(response) => console.log(response.view.confirmation)}
  page={{ serviceName: "Benefits" }}
/>;
```

`ServerFormRenderer`:
- creates or resumes a server session (`formId` / `sessionId` / `initialResponse`);
- renders labels, hints, options, current values, visibility, required/read-only
  state, errors, step progress, check-your-answers summary and confirmation;
- queues rapid input edits, shows optimistic values only until the server
  response arrives, and submits input deltas/navigation/submit commands;
- never evaluates formulas or conditions for trust decisions and never builds a
  trusted submission payload.

`ServerFormRenderer` currently renders file fields as host-managed (the backend
has no signed upload endpoint yet) and does not call a server endpoint for
`button` field actions (use the `onAction` prop for host UI actions).

## Security deployment checklist

- Authenticate every request in the `principal` callback and bind sessions to
  the principal; configure `authorize` for any role/tenant rules.
- If cookies are used cross-site, enable CSRF protection in the host web layer
  and send credentials/headers from `createFormAuthorityClient`.
- Use a persistent transactional `FormAuthorityStore` for sessions, published
  definitions and submission records; enforce session expiry and retention.
  `@crownforms/host` provides the SQLite default store and host lifecycle.
- Run side effects in a durable outbox/queue where possible; `actionMode:
  "outbox"` queues flow actions transactionally for a retrying worker, while
  inline mode (and `onSubmit`) run in-process before the session is stored.
- For SQLite hosting keep the database single-process, offline from the web
  root, restricted to `0600` file permissions and backed up with
  `host.backup()`/`VACUUM INTO`; use PostgreSQL for multiple replicas.
- Keep `lookupAdapter` filters and data access checks on the server; never
  expose privileged source credentials to the browser.
- Add server-side rate limiting/abuse controls at the HTTP edge.
- Do not use the client-side `FormRenderer`/`FormEngine` as an authority in
  production; they remain for standalone previews, tests and non-sensitive use.

## Tests

`packages/server/test/authority.test.ts` covers version pinning, public
definition stripping, server defaults/tokens/calculated fields/load scripts,
input rejection (calculated, hidden, read-only, unknown, future-step, stale
revision, wrong owner), navigation/validation and stage-skip prevention,
server lookups, hidden-value removal from payloads, server action/onSubmit
execution, idempotent resubmission and the authenticated HTTP handler.
`packages/renderer/test/server-form-renderer.test.tsx` covers the client +
HTTP handler + `ServerFormRenderer` round-trip, server validation errors,
optimistic input queuing and authoritative calculated values.
`packages/host/test/sqlite-store.test.ts` and `packages/host/test/host.test.ts`
cover the default SQLite host: migrations/WAL, immutable versions, revision
conflicts, transactional submission/outbox/rollback, outbox retries/failure,
the built-in UI bootstrap and cookie principal, basePath mounting, persistence
across restarts, retention pruning and backups.
