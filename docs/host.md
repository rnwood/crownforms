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
| `--uploads-dir <dir>` | `CROWN_FORMS_UPLOADS_DIR` | uploads disabled |
| `--uploads-max-bytes <n>` | `CROWN_FORMS_UPLOADS_MAX_BYTES` | `10485760` (10 MiB) |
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
  // Optional file uploads. Omit (or false) to disable uploads in the UI/API.
  uploads: { enabled: true, directory: "./data/uploads", maxBytes: 10 * 1024 * 1024, allowedTypes: [".pdf", "image/*"] },
});

await host.publishForm(formDefinition, { version: "2026-12-22" });
// or: await host.publishFormsFromDirectory("./forms");

const { url } = await host.listen(3000);
console.log(`CrownForms listening at ${url}`);
```

Returned handles:

- `host.service` / `host.handler` - authority service and Fetch API handler for mounting in your own router.
- `host.resources` - `HostResourceStore` for the host lookup data sources (`lookup_sources`) and action connectors (`action_connectors`), stored alongside forms in SQLite. Action configurations and lookup `inputs` use literal static values by default; explicit expression metadata (`valueModes` on actions, `inputModes` on lookups) selects Crown Expression evaluation.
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
- **Overview**: published service count, submission count, draft/submitted sessions, outbox pending/processing/delivered/failed counts, database path/size, Node version and uptime.
- **Services & flows** (`/admin/forms`): a single treeview grid showing containers (expandable/collapsible rows) and services/forms (nested under their container, or top level when unassigned). Each service row shows a **Flow** column with flow stage/route/action counts and **Multi-stage** / **Branching** badges; a flow filter narrows the list to all, multi-stage, branching, single-stage or no-flow services, and search matches flow stage titles/IDs too. Clicking a service row or its name opens its **flow editor first**; clicking a container row toggles it. Each row has a **…** actions menu with the complete action list — services: Open flow editor, Embed, Versions, Service details & access, Move to container, Open public form; containers: Container permissions, Edit container, Delete container. Services can be dragged onto container rows (or moved with the Move dialog). Buttons create containers, start a blank service in the flow editor and open the **Import an example** dialog.
- **Examples import dialog:** filters the sample library (17 Service Designer samples and 28 converted GOSS/Jadu/Power Pages samples) or fetches a live public Service Designer URL. Selecting a sample or fetching the URL loads it into the flow editor as an unpublished new form; samples are no longer exposed as live preview/example routes and do not become live forms until published.
- **Flow editor and form editor** (`/admin/designer?form=…`, `/admin/designer?new=1`, `/admin/designer?import=1`): the embedded editor opens on the **Flow** tab first. The flow editor is a React Flow (`@xyflow/react`) node canvas: each flow stage is a draggable node showing its type, title, ID, section, condition, action badges and route count, with **Edit form** (form steps), **Edit step**, **Add route** and **Add action** buttons on the node; handles and edges connect stages and conditional routes, with canvas zoom/fit controls (minimum zoom preserves usable touch targets), a minimap and **Auto layout**. The step inspector edits titles, Crown Expression conditions/guards, fallback next stages, ordered flow routes (label, condition, target) and flow actions. Each action has a connector picker (email, HTTP or submit), phase (`submit` for synchronous submit connectors, otherwise `afterSubmit`), and typed configuration edited with static-by-default property controls: each suitable field (email recipients/cc/bcc/reply-to/from/subject/body/HTML, HTTP/submit path/method/query or payload fields, and built-in redirect URL/message) is plain text first and uses the split formula button: the highlighted main **fx** segment enables/edits the existing CodeMirror Crown Expression editor, and the adjacent **X** segment appears only while active to revert that property to static mode. Response mapping and policy settings remain static, while action guards and stage/route conditions use the same expression-only active **fx** segment with no revert X. Connector/action warnings flag missing, disabled or unassigned connectors; **Dry-run action** renders the email or HTTP request from sample values without sending it. **Add condition/redirect/action stage** adds stages after the selected step. **Edit form** opens the **Form editor** tab with that section selected and a **Back to flow** control returns to the flow editor; form section additions/removals update form stages while preserving custom stages, routes and actions. The form editor embeds `@crownforms/designer` `FormDesignerWorkspace`: structure tree, node properties, compact conditions list and focused edit dialog (Formula editor and Visual builder modes, autocomplete, syntax highlighting, validation/result preview and formula help), choices, raw JSON and live preview. Field **Logic & validation** includes the host lookup editor: data source picker (showing unmapped imported IDs), run policy, display/value fields, limit, cache TTL, no-results message, lookup input rows (static values by default with the split **fx**/X formula control per row for Crown Expressions), static result mapping rows and **Test lookup with current values** against the selected host data source. Fields and sections can be moved up/down. The header has one compact title/back row and a toolbar with **Preview**, Import JSON, Export tree, Reset and **Publish new version**; publishing saves the edited flow and form together and warns about unmapped lookups or unconfigured actions. Tabs separate **Flow**, **Form editor** (structure/fields/preview), **Form details** (ID, name, description, version label, status, current version and flow stage count), **Versions** (sections/fields and flow counts; open a version in the flow editor or make it current), **Access & settings** (container assignment, inherited permissions and per-form grants) and **Embed** (iframe and web component snippets).
- **Form detail** (`/admin/forms/<id>`): service summary (sections + flow counts), access settings, a read-only **Flow** tab listing stages/routes/conditions/actions with an **Open flow editor** action, version history (each row shows sections/fields and flow stages/routes/actions), definition JSON and embed instructions. Access & settings shows inherited top-level and container permissions (with links to their editors) alongside per-form grants.
- **Submissions**: filter by form, paginate, inspect confirmation, submitted field values and the full raw authoritative payload; lists are filtered by scoped `submissions.read` grants.
- **Outbox**, **Sessions**, **Maintenance**: outbox flow-action events (status/counts/retry/process), draft/submitted sessions, backups, prune sessions and system information. These require global `operations.read`/`operations.manage` permissions.
- **Permissions & access** (`/admin/access`): explains the built-in Global Admin, All Authenticated Users and Anonymous Users principals and manages top-level (global) grants to users and teams. Container and form pages host their own scoped grant editors.
- **People & teams**: users are created by sign-in; toggle Global Admin and disable users; create custom teams with explicit membership and implicit membership rules from selected identity providers, optionally requiring a role claim; edit Global Admin membership.
- **Identity providers**: seed/edit/disable/delete providers and configure OIDC endpoints/client credentials/scopes/response mode. Providers do not assign default roles.
- **Data sources** (`/admin/data-sources`): CRUD for host lookup sources. Static sources hold a `rows` array; SQLite sources run a single read-only `SELECT`/`WITH` query with named `:param` bindings from lookup inputs; HTTP sources call a JSON API (GET query string or JSON POST), map a response path/display/value field, support caching and timeout, resolve `env:VAR` header secrets and block private/loopback/link-local SSRF targets unless `allowPrivate: true` is set. The page shows usage by published forms, an **Unmapped imported lookups** panel (legacy IDs referenced by published forms with **Map to existing** / **Create mock source** / **Create mock sources** actions), alias editing and a test dialog with sample inputs/lookup options. The mock source dialog derives property names from the imported lookup/field metadata (defaulting to `label` and `value`), suggests a type per property name (text, name, organisation, code, email, phone, address, town, postcode, date, number, boolean, URL, sentence) and lets admins change names/types, row count and inclusion; rows are generated with `@faker-js/faker` (en-GB, deterministic seed) as a preview and saved as a standard editable static source with the imported lookup ID as an alias. **Import an example** shows the same mock-source dialog automatically before opening the designer when the sample references unmapped lookups, with **Skip for now** to continue without creating them.
- **Connectors** (`/admin/connectors`): CRUD for action connectors. Email connectors use SMTP (host/port/secure/starttls/username/password with `env:VAR` support); HTTP connectors send webhook/API requests; submit connectors run synchronously during submission and can map response fields back to `reference`, `message`, `redirectUrl`, tokens or values. Config validation, usage tracking, **Unmapped or unconfigured flow actions** warnings with links to the flow editor, and a dry-run dialog that renders messages/requests without sending them (static config values are used literally; properties marked `valueModes: "expression"` are evaluated with the sample values).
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
- **Permissions:** `admin.access`, `access.manage`, `forms.read`, `forms.write`, `forms.publish`, `data.manage`, `integrations.manage`, `forms.complete`, `submissions.read`, `submissions.manage`, `operations.read`, `operations.manage`. `admin.access`, `data.manage`, `integrations.manage` and operations are global-only; the others are valid at global, container and form scope. Grants are additive across direct user grants, team grants (explicit or implicit membership, including built-ins), and matching top-level, container and form scopes. The admin area requires a signed-in user with global `admin.access`; form lists/details enforce scoped `forms.read`, access edits require `forms.write`, publishing requires `forms.publish`, submissions require scoped `submissions.read`, and access management requires `access.manage` at the relevant scope.
- Admin endpoints: `/admin/api/users`, `/admin/api/teams`, `/admin/api/containers`, `/admin/api/permissions`, `/admin/api/providers`, `/admin/api/access/meta`, `/admin/api/forms/:id/access`, `/admin/api/lookups` (GET list with usage/unmapped aliases, PUT/DELETE `/:id`, POST `/:id/test`), `/admin/api/connectors` (GET list with usage/unmapped actions, PUT/DELETE `/:id`, POST `/:id/test` dry-run), plus `/admin/api/examples/{manifest,form/:id,achieve/:slug,resolve-public}` for the import dialog. Lookup edits require global `data.manage`; connector edits require global `integrations.manage`.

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
- Actions with `phase: "submit"` run synchronously **before** confirmation through the host `submitActions` executor (normally a submit connector). Their response mapping can override the confirmation `reference`/`message`/`redirectUrl` and merge additional tokens/values into the submitted payload; failures return `502 submit_action_failed` unless the action sets `onError: "continue"`.
- Actions with phase `afterSubmit` (or no phase) are queued in the outbox and never run before commit. `onAction` is not called before commit. The host worker claims due events (`processOutboxOnce` runs on an interval, default 2s), dispatches them through `FormAuthorityService.dispatchOutboxEvent`, and marks them delivered. Outbox and inline dispatch fail clearly when an external action has no connector and no custom `onAction` handler; built-in `message`/`redirect`/`save`/`setValue` actions are no-ops in the host executor. The Outbox screen resolves connector names and shows action phase and connector configuration errors.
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
- `/admin` (and deep links such as `/admin/forms`, `/admin/forms/<id>`, `/admin/designer`, `/admin/data-sources`, `/admin/connectors`, `/admin/access`, `/admin/people`, `/admin/providers`, `/admin/submissions`, `/admin/outbox`, `/admin/sessions`, `/admin/maintenance`) - Fluent UI admin console behind the unified login session. Legacy `/admin/containers` and `/admin/examples` URLs render the combined Services & flows page (the latter opens the import dialog); legacy `/admin/roles` aliases Permissions & access, and `/admin/lookups` aliases Data sources.
- `/admin/api/...` - session, overview, forms/version publishing/activation, form access, lookups/connectors CRUD and tests, submissions, sessions, outbox, maintenance, users, teams, containers, permissions, providers and examples endpoints.
- `/auth/providers`, `/auth/session`, `/auth/login/:provider`, `/auth/callback/:provider`, `/auth/fake`, `/auth/logout` - public sign-in and session endpoints.
- `/healthz` - `{ status: "ok", forms: <count> }`.
- `/assets/host-client.js`, `/assets/host-client.css`, `/assets/fonts/*`, `/assets/images/*` - bundled UI, GOV.UK Frontend CSS/fonts/images.
- `basePath` prefixes all of the above and the API (`/crownforms/v1/...`, `/crownforms/admin...`), with cookies scoped to that path.

The browser bundle contains no rules, formulas or trusted calculations; the engine packages remain available separately for embedding the form runtime into other contexts.

## File uploads

The default host supports `file` fields through a configurable upload capability:

- Configure `createCrownFormsHost({ uploads: { enabled: true, directory?, maxBytes?, allowedTypes? } })` or pass `--uploads-dir <dir>` / `CROWN_FORMS_UPLOADS_DIR` (and optional `--uploads-max-bytes` / `CROWN_FORMS_UPLOADS_MAX_BYTES`). `uploads` defaults to disabled: the UI shows **"File uploads are not available in this service"** instead of a dead control, and upload requests return `503 uploads_disabled`. When `directory` is omitted for a file-backed database the host uses an `uploads/` directory beside the SQLite file; `:memory:` databases use an in-memory store.
- Endpoints under `basePath`: `POST /v1/uploads` (also `/uploads`) accepts `multipart/form-data` with a `file` part (optional `name`/`type` fields) or raw binary with `x-file-name`/`x-file-type` headers (or `filename`/`type` query parameters); `GET /v1/uploads/:id` downloads the bytes; `DELETE /v1/uploads/:id` deletes them. Uploads and downloads are bound to the authenticated principal (cookie/signed-in user/custom principal); another principal receives `403`. Downloads are served with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store` and a sandbox CSP. Identifiers are generated server-side and filenames are sanitised; bytes never use user-provided paths.
- Limits: `maxBytes` (default 10 MiB per file) returns `413 upload_too_large`; optional `allowedTypes` (MIME types, `type/*`, or extensions like `.pdf`) returns `415 file_type_not_allowed`.
- **Value contract:** a file field's value is an array of metadata references `{ id, name, size, type }` (also exported as `FormFileValue`). Raw bytes are never put into form values, session snapshots or submission payloads. `PATCH /v1/sessions/:id` accepts these metadata arrays for `file` fields (and inside repeater entries) and replaces them with the server-side stored metadata; unknown, raw or unowned upload references are rejected with `422 input_rejected`. The renderer's file control calls the upload endpoint, lists uploaded files with accessible Remove buttons, and validates required/multiple/type/size rules on the client and server.
- Host bootstrap advertises `uploads: { enabled, maxBytes, allowedTypes }`; `PublicApp`/`EmbeddedFormApp` construct a cookie-authenticated `FormUploadsAdapter` for `ServerFormRenderer`. Embedded forms use `/embed/api/v1/uploads`. Custom hosts can mount the authority handler directly or pass their own `uploads`/`uploadAdapter` prop to `ServerFormRenderer` or `FormRenderer`.
- For production, put upload storage outside the web root with restricted permissions, consider virus scanning/quarantine and rate limiting, and add CSRF protection at the edge for cookie-authenticated state-changing requests (including uploads and deletes).

## allowOther value semantics

Choice fields (`radio`, `checkboxes`, `select`, and single `checkbox` with `allowOther`) may set `allowOther: true` and optional `otherLabel` (default `"Other"`). The model/converter preserves the flag and choice `disabled` flags; Service Designer conversion maps `props.allowOther` / other label and round-trips them.

- The engine appends an extra choice with value `"Other"` (constant `OTHER_CHOICE_VALUE`) and the configured label when not already present. A companion text input is revealed only while the Other choice is selected, with `aria-controls`/`aria-expanded` and a labelled input ("Enter other details" by default).
- The companion text is stored internally under `otherFieldKey(key)` (`${key}__other`). UI/session commands may send changes for that companion key; authoritative input handling accepts it only for visible, writable `allowOther` fields on the active step (including inside repeaters).
- Validation: when a required `allowOther` field has Other selected, the companion text is required (message `Enter <other label> details`); for optional fields blank companion text is allowed.
- **Summary:** check-your-answers shows the typed text, e.g. `Other: A poster` (or `<otherLabel>: <text>`), and `Other` when blank.
- **Submission payload/tokens:** `getResolvedValues`, `buildPayload`, session payloads and authoritative `collectAuthoritativeValues` replace the `"Other"` sentinel in the field's value with the typed text (or the other label when blank). For checkbox groups the Other entry is replaced in the array (e.g. `["Asthma", "Long Covid"]`). Companion `__other` keys are removed from output values, so payloads contain no stray companion keys. Visibility/display helpers resolve the typed text or `"Other"`, while expression conditions can still test the selected `"Other"` choice.
- Disabled choices are preserved through conversion and rendered disabled in the common and Achieve renderers.

## Deployment notes

- Configure real external identity providers (OIDC/Google/Microsoft/Apple), Global Admin email addresses and scoped grants, and disable the fake development provider, before production. Manage teams, implicit membership rules, containers and grants in the admin console or via `auth.providers`/`auth.globalAdminEmails`/`--auth-config`.
- Run behind HTTPS so session cookies are `Secure` and `SameSite=None` for cross-site embedded sign-in; put a reverse proxy in front if needed and set `x-forwarded-proto` (and `x-forwarded-host` when rewriting the public host). The unified session cookie is HttpOnly; add CSRF protections at the edge for cookie-authenticated state-changing requests if exposing admin mutations beyond trusted users.
- Back up SQLite regularly with `host.backup(path)` (or `VACUUM INTO`); test restores. Do not copy a live WAL database file without its companion files.
- Keep the SQLite file outside the web root with OS permissions restricted to the service user.
- Enforce rate limits and request body limits at the HTTP edge; configure an external lookup/action worker if side effects are heavy. Keep `env:VAR` secrets for SMTP passwords and HTTP connector/lookup headers out of stored config; `allowPrivate: true` is intended only for trusted on-premise connectors, otherwise private/loopback/metadata addresses and redirects are blocked.
- For multi-replica/HA deployments, move to PostgreSQL rather than sharing SQLite.
- `ServerFormRenderer` supports file fields when an upload adapter/configuration is supplied (see **File uploads** above) and does not call a server endpoint for `button` field actions (use the `onAction` prop for host UI actions).

## Accessibility (WCAG 2.2 AA)

CrownForms renderers and host pages are GOV.UK Design System first. The public form paths (`FormRenderer`, `ServerFormRenderer`, `AchieveForm`, host public pages, embeds and login) aim to meet WCAG 2.2 AA by default and include automated checks for the recurring failures seen in legacy Service Designer deployments:

- **Autofill:** identity, contact and address controls infer `autocomplete` tokens (`given-name`, `family-name`, `name`, `email`, `tel`, `postal-code`, `address-line1/2`, `street-address`, `address-level1/2`, `organization`, `country`, `bday`, `url`, `username`, `current-password`/`new-password`, `one-time-code`). Explicit `autocomplete`/`autoComplete` props or extensions override inference; `autocomplete="off"` is ignored for identity/contact/address fields and password fields always use a password token. Password inputs never use `off`.
- **Errors and focus:** validation errors are rendered in a GOV.UK error summary with `tabIndex={-1}` and `role="alert"`, focused after failed navigation/submission, and each summary link focuses its matching control (including scoped repeater instance ids). Inline errors and hints have unique ids referenced by `aria-describedby`, and invalid controls set `aria-invalid="true"`. Error summaries and non-blocking alerts can be dismissed with Escape or a named close button. Radio/checkbox groups, repeaters, file uploads and `allowOther` companion inputs use fieldsets/legends (or labelled groups) and correct `aria-controls`/`aria-expanded` wiring.
- **Structure:** every page has one logical `h1`, semantic headings, skip link (when the page has chrome), header/main/footer landmarks, lists (`ul`/`dl`) rather than presentational placeholder elements, and repeated remove buttons are described by their item heading. Check-your-answers sections carry headings and `aria-labelledby` only when the target exists. Hidden labels (`labelPosition: "hidden"` / Achieve `hideLabel`) remain available to assistive technology via `govuk-visually-hidden`.
- **Focus visible:** GOV.UK components keep their native focus styles; custom links/buttons/dismiss controls have a high-contrast `:focus-visible` treatment and no `outline: none`/`outline: 0` resets. Admin sticky chrome sets `scroll-margin-top` on focus targets so focused controls are not obscured.
- **Touch and reflow:** controls activate on click/change/blur (no pointer-down side effects), error/alert close controls meet a 44px target where custom, and form/embed pages wrap long text and constrain media/tables at 320px. The manual checklist below covers 200% text zoom and pinch zoom because automated CSS checks cannot prove reflow in every browser.
- **Automated evidence:** `packages/renderer/test/accessibility.test.tsx` covers autocomplete inference/override, hidden labels, error summary focus/linking/dismissal, group/ARIA wiring and landmarks. `packages/host/test/accessibility.test.ts` guards focus-visible/outline/reflow CSS regressions. `packages/host/e2e/accessibility.spec.ts` runs axe (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`) over public form states (initial form, validation errors, check answers, confirmation), the embedded form, a designer dialog and mobile 320px reflow, plus keyboard/focus assertions.

### Manual accessibility audit checklist

Use this checklist before publishing a new host theme or form template (and at least each release). Automated axe runs are necessary but not sufficient.

1. **Keyboard only:** Tab through the whole public form, embed and `/login`; every control, summary link, close button, upload remove button and `allowOther` companion input is reachable and operable with Enter/Space, and focus order follows reading order (no row-first table traps).
2. **Focus visibility:** at every stop, the focus indicator is clearly visible against the background, including buttons, links, inputs, summary links, error close controls, admin sidebar/top bar and dialogs; sticky headers/sidebars never cover the focused element.
3. **Errors:** submit empty required fields; focus moves to "There is a problem"; each summary link moves focus to the named field; inline errors are announced via `aria-describedby`; Escape and the close button dismiss non-blocking alerts without removing inline errors; re-submitting shows the summary again.
4. **Zoom and reflow:** at 200% browser zoom and at a 320px viewport (and 400% zoom on desktop), no horizontal scrolling appears on the public form, check answers, confirmation, embed, login or admin pages; text is not clipped; buttons and labels remain usable.
5. **Screen reader spot check:** confirm each field has a programmatic name (including visually hidden labels), grouped radios/checkboxes announce their legend, hints/errors are read with the control, the confirmation panel is announced as the page heading, and landmarks/skip link work.
6. **Autofill:** in a browser with autofill, check name, email, phone, address, postcode, date of birth and password fields receive sensible suggestions; never confirm an `autocomplete="off"` on those fields.
7. **Touch/mobile:** tap controls on a real touch device; actions fire on release (not touch-down), targets are comfortably sized, uploads/choices remain reachable, and orientation changes do not break layout.
8. **Contrast and non-colour cues:** verify normal text ≥ 4.5:1, large text ≥ 3:1, UI/focus indicators ≥ 3:1; links are underlined or otherwise distinguishable without colour; statuses include text labels.
9. **Content structure:** one `h1` per page/section, headings descend logically, lists are semantic, no empty headings/landmarks, and embedded forms keep a clear page title/frame title.

## Tests

`packages/host/test/sqlite-store.test.ts` covers migrations, WAL, immutable version publication, optimistic revision checks, transactional submission/outbox commits, rollback on outbox failure, lease/retry/failure state transitions, retention pruning and backups. `packages/host/test/host.test.ts` covers the HTTP API + cookie principal + built-in UI bootstrap, basePath mounting, SQLite persistence across host restarts, outbox retries/failure, concurrent stale-input rejection, retention, backups and custom principal/inline mode. `packages/host/test/admin.test.ts` covers login/logout and TTL expiry, admin SPA routes, disabled admin mode, form/version publishing and activation, submissions/sessions listings, outbox retry/process actions, maintenance pruning/backups and basePath-scoped cookies. `packages/host/test/resources.test.ts` covers the host resource store, alias resolution, static/SQLite/HTTP lookup execution, rich rows, caching, SSRF blocking, expression action execution, SMTP/HTTP/submit connectors, dry-run previews, submit-phase/outbox behaviour and the lookup/connector admin APIs. `packages/host/test/auth.test.ts` covers login-required defaults, anonymous opt-in and Anonymous Users `forms.complete` grants, public/admin fake login, built-in Global Admin / All Authenticated Users / Anonymous Users principals, implicit IdP team membership with role claims, containers, scoped grants, provider configuration with write-only secrets, and a full mock OIDC authorization-code + signed ID token flow. `packages/host/test/embed.test.ts` covers embed pages, the web component script and embed session API. `packages/host/e2e/host.spec.ts` covers the combined tree grid, row actions menus, examples import dialog, designer publishing/version switching/section reordering, form moving and containment, permissions, embedding and accessibility. Uploads, upload authorisation/limits, Allow Other payload semantics and the host bootstrap capability are covered by `packages/host/test/uploads.test.ts`, `packages/server/test/uploads.test.ts`, `packages/core/test/form-allow-other.test.ts` and the renderer upload/Allow Other tests.
