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

Or run the development host with hot reload (watches the host server/client and designer sources, restarts the host on server changes and reloads open pages on client changes):

```sh
pnpm dev   # http://127.0.0.1:3000 with CROWN_FORMS_DEV_RELOAD live reload
```

Then open `http://127.0.0.1:3000/` for the built-in forms list, or `/forms/<form-id>` for a form. Forms require sign-in with a configured identity provider by default; grant `forms.complete` to the built-in **Anonymous Users** team (top level, container or form scope) to make forms public. The admin console is at `http://127.0.0.1:3000/admin` and public sign-in is at `/login`. The same server exposes the authoritative `/v1/...` API and serves its own JS/CSS/font assets.

The admin console and the public fake development provider are **development placeholders**. The admin fake login lets you choose a display name and whether the fake user joins the built-in Global Admin team; configure external identity providers (OIDC, Google, Microsoft consumer, Entra ID, Apple), Global Admin email addresses and scoped grants before production.

CLI options can also be set with environment variables:

| Option | Environment | Default |
| --- | --- | --- |
| `--port <number>` | `CROWN_FORMS_PORT` | `3000` |
| `--host <hostname>` | `CROWN_FORMS_HOST` | `127.0.0.1` |
| `--database <path>` | `CROWN_FORMS_DATABASE` | `./crownforms.sqlite` |
| `--forms <directory>` | `CROWN_FORMS_DIR` | `./forms` |
| `--base-path <path>` | `CROWN_FORMS_BASE_PATH` | `""` |
| `--corpus <directory>` | `CROWN_FORMS_CORPUS_DIR` | auto-detected `corpus/` |
| `--auth-config <file>` | `CROWN_FORMS_AUTH_CONFIG` | - |
| - | `CROWN_FORMS_GLOBAL_ADMIN_EMAILS` (comma-separated) | none |
| `--no-ui` | - | UI enabled |
| `--no-outbox` | - | outbox enabled |

`--auth-config` points at a JSON file such as:

```json
{
  "cookieName": "crownforms_session",
  "sessionTtlMs": 604800000,
  "globalAdminEmails": ["admin@example.gov.uk"],
  "providers": [
    {
      "id": "google",
      "type": "google",
      "label": "Google",
      "enabled": true,
      "clientId": "…",
      "clientSecret": "…"
    },
    {
      "id": "partner-oidc",
      "type": "oidc",
      "label": "Partner portal",
      "enabled": true,
      "issuer": "https://idp.example.gov.uk",
      "clientId": "crownforms",
      "clientSecret": "…"
    }
  ]
}
```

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
  // Built-in admin console; set false to disable /admin (public login still works).
  admin: { sessionTtlMs: 12 * 60 * 60 * 1000 },
  // Login and identity providers. Providers do not assign default roles.
  auth: {
    cookieName: "crownforms_session",
    globalAdminEmails: ["admin@example.gov.uk"],
    providers: [
      { id: "partner", type: "oidc", label: "Partner", enabled: true, issuer: "https://idp.example.gov.uk", clientId: "crownforms", clientSecret: "..." },
    ],
  },
  backupDirectory: "./data/backups",
});

await host.publishForm(formDefinition, { version: "2026-12-22" });
// or: await host.publishFormsFromDirectory("./forms");

const { url } = await host.listen(3000);
console.log(`CrownForms listening at ${url}`);
```

Returned handles:

- `host.service` / `host.handler` - authority service and Fetch API handler for mounting in your own router.
- `host.auth` - login, built-in principals (Global Admin, All Authenticated Users, Anonymous Users), teams with implicit IdP membership rules, containers, scoped permission, provider and form-access service.
- `host.nodeHandler` / `host.createServer()` - full host listener (`/v1` API, `/auth`, built-in UI, `/assets`, `/healthz`).
- `host.listen(port?, hostname?)` - start and return `{ port, hostname, url, server }`.
- `host.publishForm(definition, { version? })` / `host.publishFormsFromDirectory(dir)` - publish immutable form versions and initialise their form settings.
- `host.processOutboxOnce()` / `startOutbox()` / `stopOutbox()` — outbox worker control.
- `host.pruneSessions()` — retention cleanup.
- `host.backup(path)` — consistent SQLite `VACUUM INTO` backup (fails if the destination exists).
- `host.createBackup()` — create a timestamped backup in the configured backup directory.
- `host.close()` — stop workers/listener and close SQLite.

## SQLite store

`SqliteFormAuthorityStore` uses Node's built-in `node:sqlite` with:

- `journal_mode = WAL`, `synchronous = FULL`, `foreign_keys = ON`, configurable `busy_timeout`.
- Schema migrations tracked with `PRAGMA user_version` (current schema version `1`).
- File permissions restricted to `0600` on POSIX platforms and parent directories created with `0700`.
- Tables: `form_versions` + `form_current` (immutable versions and current pointer), `sessions` (JSON records plus indexed ownership/status/revision/timestamps), `submissions` (payload/confirmation/idempotency), and `outbox_events`.
- Auth/access tables (created alongside): `auth_users`, `auth_teams`, `auth_team_members`, `auth_containers`, `auth_grants`, `auth_form_settings`, `auth_sessions`, `auth_providers` and `auth_login_states`. Legacy role/group tables are dropped on startup when opening an older database.
- **Optimistic concurrency**: `saveSession(record, { expectedRevision })` returns `false` when another request has changed the session; the service turns this into `409 revision_conflict` with the current view.
- **Atomic submission finalisation**: `commitSubmission` updates the submitted session with its revision check, inserts the submission and idempotency key, and inserts all outbox events in one transaction. Failed writes roll back completely.
- **Outbox lifecycle**: claim due events with lease recovery, increment attempts, mark delivered, retry with backoff/`available_at`, or mark failed after `maxAttempts`.
- **Retention**: `deleteSessionsBefore(cutoff, { status })`. The host defaults to pruning draft sessions older than 7 days and keeping submitted sessions; configure with `retention` or disable with `retention: false`. Submission records survive session pruning.

- **Admin queries** for the built-in console: list versions, switch the current version pointer, list submissions/sessions/outbox events, retry failed outbox events and aggregate counts.

SQLite is the default for a single host process. Do not share the database file across multiple app processes or put it on a network filesystem; implement the same `FormAuthorityStore` contract with PostgreSQL for horizontally scaled deployments. DuckDB is not used for the transactional store; it is only suitable for optional reporting/analytics later.

## Built-in admin console

`/admin` serves a complete administration UI built with React, Fluent UI v9 native components (`NavDrawer`/`NavItem`, `Toolbar`, `Table`, `Card`, `Dialog`, `Field`/`Input`/`Select`/`Checkbox`, `TabList`, `MessageBar`, `Menu`) and the host's `/admin/api/...` endpoints. The Fluent theme uses a GDS blue brand ramp and the v1 CrownForms crown logo. The sidebar groups navigation into Build, Operate, Access and System sections and collapses to an icon rail with tooltips:

- **Sign-in** (`/admin/login`): the fake development login lets you choose a display name and whether the fake user joins the built-in Global Admin team when the fake provider is enabled; every other enabled identity provider appears as a **Continue with …** button that starts the real OIDC flow and returns to the admin console.
- **Overview**: published form count, submission count, draft/submitted sessions, outbox pending/processing/delivered/failed counts, database path/size, Node version and uptime.
- **Forms & containers** (`/admin/forms`): a single treeview grid showing containers (expandable/collapsible rows) and forms (nested under their container, or top level when unassigned). Clicking a form row opens it in the designer by default; clicking a container row toggles it. Each row has a **…** actions menu with the complete action list — forms: Open in designer, Embed, Versions, Access & settings, Move to container, Open public form; containers: Container permissions, Edit container, Delete container. Forms can be dragged onto container rows (or moved with the Move dialog). Buttons create containers, start a blank form in the designer and open the **Import an example** dialog.
- **Examples import dialog:** filters the sample library (17 AchieveForms samples and 28 converted GOSS/Jadu/Power Pages samples) or fetches a live public AchieveForms URL. Selecting a sample or fetching the URL loads it into the designer as an unpublished new form; samples are no longer exposed as live preview/example routes and do not become live forms until published.
- **Form designer** (`/admin/designer?form=…`, `/admin/designer?new=1`, `/admin/designer?import=1`): the embedded Fluent UI form designer (`@crownforms/designer` `FormDesignerWorkspace`) edits the AchieveForms representation with a structure tree, node properties, compact conditions list and focused edit dialog (Formula editor and Visual builder modes, autocomplete, syntax highlighting, validation/result preview and formula help), choices, raw JSON and live preview. Fields and sections can be moved up/down. The header has one compact title/back row and a toolbar with **Preview**, Import JSON, Export tree, Reset and **Publish new version**. Below it, tabs separate **Designer** (structure/fields/preview), **Form details** (ID, name, description, version label, status and current version), **Versions** (open an older version or make it current), **Access & settings** (container assignment, inherited permissions and per-form grants) and **Embed** (iframe and web component snippets).
- **Form detail** (`/admin/forms/<id>`): direct access settings, version history list, definition JSON and embed instructions for a single form. Access & settings shows inherited top-level and container permissions (with links to their editors) alongside per-form grants.
- **Submissions**: filter by form, paginate, inspect confirmation, submitted field values and the full raw authoritative payload; lists are filtered by scoped `submissions.read` grants.
- **Outbox**, **Sessions**, **Maintenance**: outbox status/counts/retry/process, draft/submitted sessions, backups, prune sessions and system information. These require global `operations.read`/`operations.manage` permissions.
- **Permissions & access** (`/admin/access`): explains the built-in Global Admin, All Authenticated Users and Anonymous Users principals and manages top-level (global) grants to users and teams. Container and form pages host their own scoped grant editors.
- **People & teams**: users are created by sign-in; toggle Global Admin and disable users; create custom teams with explicit membership and implicit membership rules from selected identity providers, optionally requiring a role claim; edit Global Admin membership.
- **Identity providers**: seed/edit/disable/delete providers and configure OIDC endpoints/client credentials/scopes/response mode. Providers do not assign default roles.
- **Shared grid behaviour:** every admin grid opens a row's default action when clicked outside its controls and places the complete action list behind a **…** menu button at the end of the row.
- **Collapsible sidebar:** the admin navigation collapses to a narrow icon rail (56px) with the CrownForms mark at the top; selecting an item in the expanded navigation collapses it automatically. The collapsed rail omits the account footer and sign-out action.

Admin pages and APIs are enabled by default; `admin: false` disables `/admin` and `/admin/api/...` but leaves public form sign-in available. Admin APIs require an authenticated user with `admin.access` plus the relevant permission or scoped form/submission grant, returning `401`/`403` otherwise.

## Authentication, identity providers and access control

### Sessions and sign-in

- The host keeps a **unified session cookie** (`crownforms_session`, configurable via `auth.cookieName` or the legacy `admin.cookieName`), stored as a SHA-256 token hash in the `auth_sessions` table with a default 7-day TTL. Over HTTPS it is `SameSite=None; Secure` so authenticated sessions also work in third-party iframes; over plain HTTP it falls back to `SameSite=Lax`. The admin console and public forms share the session.
- Public routes: `/login` (sign-in page), `/auth/providers`, `/auth/session`, `/auth/login/:provider` (OIDC code + PKCE redirect), `/auth/callback/:provider` (GET and POST/`form_post`), `/auth/fake` (fake development sign-in), `/auth/logout`.
- Admin routes: `/admin/api/login` (fake provider with display name/email and optional `globalAdmin`), `/admin/api/logout`, `/admin/api/session` (returns user with `globalAdmin` and effective global permissions, enabled providers).
- The `principal` option for the `/v1` API still overrides authentication for custom integrations; when omitted, signed-in users get principal `user:<id>` and anonymous requests use the random `crownforms_user` cookie (or `crownforms_user_embed` inside the embed API). Anonymous API access is only allowed for forms where the built-in **Anonymous Users** team holds a covering `forms.complete` grant.

### Form access

- Every published form has host settings `{ containerId }`. **New forms require sign-in by default.**
- Anonymous completion is allowed only when the built-in **Anonymous Users** team holds a `forms.complete` grant covering the form (top-level, container or form scope). There is no per-form anonymous option; assign the form to a container with `PATCH /admin/api/forms/:id/access` with `{ containerId }`.
- Protected public pages redirect to `/login?returnTo=…`; protected API requests return `401` with `error.code = "login_required"`; protected embeds render a sign-in prompt. Anonymous forms continue to work with the anonymous cookie principal.

### Identity providers

- Built-in templates are seeded: `fake`, `google`, `microsoft-consumer`, `entra-id`, `apple` and generic `oidc`. Multiple providers of any type can be enabled with custom IDs.
- Configure providers in the admin **Identity providers** screen, via `createCrownFormsHost({ auth: { providers } })`, or with `--auth-config <json-file>` (`CROWN_FORMS_AUTH_CONFIG`). Client secrets are write-only: the admin API reports `clientSecretSet` and never returns the secret.
- OIDC providers support issuer discovery or explicit endpoints; client ID/secret; scopes; query or `form_post` response mode (Apple); PKCE; ID token signature verification against the provider JWKS (RS256/384/512, ES256/384/512); issuer, audience, expiry and nonce validation; and a userinfo fallback when only an access token is returned.
- Providers do not assign default roles. Role, group and `role` claims from ID tokens or userinfo are stored (up to 120 display characters plus provider role claims) and exposed as `providerRoles` on users for matching team implicit-membership rules. Provider users are keyed by `(provider_id, provider_subject)` and refresh email/display name on each login.
- The **fake** provider is a development placeholder. Public fake sign-in creates a normal user with no privileges by default; admin fake login can toggle membership of the Global Admin team for testing.

### Built-in principals, teams, containers and scoped grants

- **Global Admin** (`global-admin`) is a built-in team that implicitly has every permission at every scope. Membership is explicit (managed per user or on the team) or automatic for configured email addresses (`auth.globalAdminEmails` / `CROWN_FORMS_GLOBAL_ADMIN_EMAILS`) on sign-in. Global Admin cannot be a grant subject.
- **All Authenticated Users** (`authenticated`) implicitly contains every signed-in user and starts with **no privileges**; grant it permissions at top level, container scope or form scope as needed.
- **Anonymous Users** (`anonymous`) represents visitors who are not signed in. It is the only subject evaluated for anonymous principals; grant it `forms.complete` at top level/container/form scope to allow public completion. It starts with no privileges.
- **Custom teams** have explicit members and optional implicit membership: enable implicit membership, optionally choose identity providers (none selected means any provider), and optionally enter an exact role claim value matched against the provider claims. Effective team membership is recomputed on each request, so rule changes apply immediately. Built-in `authenticated` and `anonymous` teams are managed automatically and cannot be edited or deleted.
- **Permissions:** `admin.access`, `access.manage`, `forms.read`, `forms.write`, `forms.publish`, `forms.complete`, `submissions.read`, `submissions.manage`, `operations.read`, `operations.manage`. `admin.access` and operations are global-only; the others are valid at global, container and form scope. Grants are additive across direct user grants, team grants (explicit or implicit membership, including built-ins), and matching top-level, container and form scopes. The admin area requires a signed-in user with global `admin.access`; form lists/details enforce scoped `forms.read`, access edits require `forms.write`, publishing requires `forms.publish`, submissions require scoped `submissions.read`, and access management requires `access.manage` at the relevant scope.
- Admin endpoints: `/admin/api/users`, `/admin/api/teams`, `/admin/api/containers`, `/admin/api/permissions`, `/admin/api/providers`, `/admin/api/access/meta`, `/admin/api/forms/:id/access`, plus `/admin/api/examples/{manifest,form/:id,achieve/:slug,resolve-public}` for the import dialog.

## Embedding forms

- **Iframe embed:** `/embed/forms/<form-id>` serves a chrome-free form page with its own `/embed/api/v1/...` authority endpoints. It sends `Content-Security-Policy: frame-ancestors *` and posts `crownforms:embed:resize` messages with its content height to the parent. Sessions use the embed anonymous cookie (`crownforms_user_embed`, `SameSite=None; Secure` on HTTPS) or a signed-in user session.
- **Web component:** `/embed/crownforms-form.js` (with CORS enabled) defines `<crownforms-form form-id="..." title="...">`. It renders a shadow-DOM iframe pointing at the embed page, resizes automatically from the resize messages and supports optional `height`, `base-url` and `src` attributes. The HTML script derives the host base URL from its own `src`.
- **Admin instructions:** selecting **Embed** from a form row's **…** actions menu or the form detail page opens a dialog, while the designer's **Embed** tab shows the instructions inline; both provide **Iframe embed** and **Web component** tabs, copyable snippets and links to the embed page/script.

## Development hot reload

`pnpm dev` runs the host dev script (`packages/host/scripts/dev.mjs`), which:

- prebuilds the lower-level packages and watches the host server (`src/index.ts`, `src/cli.ts`) and client (`src/client/main.tsx`, with `@crownforms/designer` aliased to source) plus the standalone embed script;
- restarts the host child process on server rebuilds and copies the embed script on change;
- writes a reload token after each client rebuild. When `CROWN_FORMS_DEV_RELOAD=1` (set by the dev script), host HTML includes a small polling script for `/__dev/token`; open browser pages reload when the client token or host boot ID changes.

The production build does not include the reload script or `/__dev/token` route.

## Outbox and side effects

With the default `actionMode: "outbox"`:

- On successful submission the authoritative service writes the submitted session, submission record, idempotency key and queued flow-action events in one SQLite transaction.
- `onAction` is not called before commit. The host worker claims due events (`processOutboxOnce` runs on an interval, default 2s), dispatches them through `FormAuthorityService.dispatchOutboxEvent`, and marks them delivered.
- Failures are retried with exponential backoff (defaults: 5 attempts, 1s base delay, 60s cap). Stale `processing` leases are returned to `pending`.
- Idempotent re-submission with the same `idempotencyKey` replays the original confirmation without creating more outbox events or re-running confirmation hooks.
- `onSubmit` builds the immediate confirmation (reference/message/redirect) and should be side-effect free; do durable side effects in `onAction` or your own outbox consumer. `outbox: false` (or `--no-outbox`) runs `onAction` inline before commit for simple embedded use.

Action dispatch reconstructs the service context using the session owner principal (`{ id: session.ownerId }`); context callbacks that need richer principal data should load it from server-side state using that id.

## Built-in UI

The host serves a browser application built on `ServerFormRenderer`, `createFormAuthorityClient` and the admin console screens:

- `/` - lists published forms with titles/descriptions, sign-in state and access badges, linking to `/forms/<id>`.
- `/forms/<id>` - creates a new server session for that form when access allows (signed-in user by default, or anonymous when enabled) and renders only the authoritative view state.
- `/login` - public sign-in page listing enabled external providers and the fake development provider.
- `/embed/forms/<id>` and `/embed/crownforms-form.js` - chrome-free embeddable form page and web component.
- `/admin` (and deep links such as `/admin/forms`, `/admin/forms/<id>`, `/admin/designer`, `/admin/access`, `/admin/people`, `/admin/providers`, `/admin/submissions`, `/admin/outbox`, `/admin/sessions`, `/admin/maintenance`) - Fluent UI admin console behind the unified login session. Legacy `/admin/containers` and `/admin/examples` URLs render the combined Forms & containers page (the latter opens the import dialog); legacy `/admin/roles` aliases Permissions & access.
- `/admin/api/...` - session, overview, forms/version publishing/activation, form access, submissions, sessions, outbox, maintenance, users, teams, containers, permissions, providers and examples endpoints.
- `/auth/providers`, `/auth/session`, `/auth/login/:provider`, `/auth/callback/:provider`, `/auth/fake`, `/auth/logout` - public sign-in and session endpoints.
- `/healthz` - `{ status: "ok", forms: <count> }`.
- `/assets/host-client.js`, `/assets/host-client.css`, `/assets/fonts/*`, `/assets/images/*` - bundled UI, GOV.UK Frontend CSS/fonts/images.
- `basePath` prefixes all of the above and the API (`/crownforms/v1/...`, `/crownforms/admin...`), with cookies scoped to that path.

The browser bundle contains no rules, formulas or trusted calculations; the engine packages remain available separately for embedding the form runtime into other contexts.

## Deployment notes

- Configure real external identity providers (OIDC/Google/Microsoft/Apple), Global Admin email addresses and scoped grants, and disable the fake development provider, before production. Manage teams, implicit membership rules, containers and grants in the admin console or via `auth.providers`/`auth.globalAdminEmails`/`--auth-config`.
- Run behind HTTPS so session cookies are `Secure` and `SameSite=None` for cross-site embedded sign-in; put a reverse proxy in front if needed and set `x-forwarded-proto` (and `x-forwarded-host` when rewriting the public host). The unified session cookie is HttpOnly; add CSRF protections at the edge for cookie-authenticated state-changing requests if exposing admin mutations beyond trusted users.
- Back up SQLite regularly with `host.backup(path)` (or `VACUUM INTO`); test restores. Do not copy a live WAL database file without its companion files.
- Keep the SQLite file outside the web root with OS permissions restricted to the service user.
- Enforce rate limits and request body limits at the HTTP edge; configure an external lookup/action worker if side effects are heavy.
- For multi-replica/HA deployments, move to PostgreSQL rather than sharing SQLite.
- `ServerFormRenderer` currently renders file fields as host-managed (no signed upload endpoint yet) and does not call a server endpoint for `button` field actions (use the `onAction` prop for host UI actions).

## Tests

`packages/host/test/sqlite-store.test.ts` covers migrations, WAL, immutable version publication, optimistic revision checks, transactional submission/outbox commits, rollback on outbox failure, lease/retry/failure state transitions, retention pruning and backups. `packages/host/test/host.test.ts` covers the HTTP API + cookie principal + built-in UI bootstrap, basePath mounting, SQLite persistence across host restarts, outbox retries/failure, concurrent stale-input rejection, retention, backups and custom principal/inline mode. `packages/host/test/admin.test.ts` covers login/logout and TTL expiry, admin SPA routes, disabled admin mode, form/version publishing and activation, submissions/sessions listings, outbox retry/process actions, maintenance pruning/backups and basePath-scoped cookies. `packages/host/test/auth.test.ts` covers login-required defaults, anonymous opt-in and Anonymous Users `forms.complete` grants, public/admin fake login, built-in Global Admin / All Authenticated Users / Anonymous Users principals, implicit IdP team membership with role claims, containers, scoped grants, provider configuration with write-only secrets, and a full mock OIDC authorization-code + signed ID token flow. `packages/host/test/embed.test.ts` covers embed pages, the web component script and embed session API. `packages/host/e2e/host.spec.ts` covers the combined tree grid, row actions menus, examples import dialog, designer publishing/version switching/section reordering, form moving and containment, permissions, embedding and accessibility.
