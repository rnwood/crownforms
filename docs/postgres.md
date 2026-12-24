# PostgreSQL FormAuthorityStore and multi-worker outbox leases

`PostgresFormAuthorityStore` in `@crownforms/server` is a production-oriented `FormAuthorityStore` implementation backed by PostgreSQL. It shares the same record shapes and contract as `SqliteFormAuthorityStore` (which remains the zero-config default host store). The default host can also run all of its authority and operational tables on PostgreSQL via `createCrownFormsHost({ postgres: ... })` / `--postgres-url` (see below).

## Usage

```ts
import { PostgresFormAuthorityStore, FormAuthorityService } from "@crownforms/server";

// Connection string (creates and owns a pg Pool):
const store = await new PostgresFormAuthorityStore({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  // ssl: { rejectUnauthorized: true },
}).initialize();

// Or supply your own pg.Pool / client-like queryable:
// new PostgresFormAuthorityStore({ pool: yourPool })
// new PostgresFormAuthorityStore({ client: yourClient }) // tests/embedded only

const service = new FormAuthorityService({ store, uploads: { enabled: true, storage: s3Store } });
// Mount createFormAuthorityFetchHandler(service, ...) on every stateless worker.
```

`createPostgresFormAuthorityStore(options)` is a convenience that constructs and initialises the store before resolving.

## Default host on PostgreSQL (all tables)

The default `createCrownFormsHost` can run its **whole** SQLite-compatible schema on PostgreSQL, including the authoritative store and every operational table (identity providers/users/sessions/teams/grants, containers/themes/form access settings/CAPTCHA settings, audit log, resume tokens, payment intents/events, OAuth2 connections, MFA factors/assertions/recovery codes, passkeys/WebAuthn challenges, SCIM mappings, lookup sources/action connectors, designer drafts, and saved export schedules/run history, case records/events/tasks, webhook event subscriptions/deliveries, and the automatic email outbox):

```ts
const host = createCrownFormsHost({
  postgres: {
    connectionString: process.env.DATABASE_URL,
    ssl: true, // optional; rejectUnauthorized defaults to true
  },
  // uploads: { storage: s3Store }, // use S3-compatible storage for multi-worker uploads
});
```

or from the CLI:

```bash
pnpm --filter @crownforms/host build
CROWN_FORMS_POSTGRES_URL=postgres://user:pass@db/crownforms \
  node packages/host/dist/cli.js --postgres-url "$CROWN_FORMS_POSTGRES_URL"
```

How it works: `PostgresSyncDatabase` (exported from `@crownforms/host`) keeps one PostgreSQL connection (or embedded PGlite database in tests) in a worker thread and serves synchronous requests. The existing synchronous host stores keep their API and SQL; a small dialect translator maps `?` placeholders, `INSERT OR IGNORE`, `COLLATE NOCASE`, `rowid`, `AUTOINCREMENT`, `PRAGMA user_version`/`table_info`, and idempotent `CREATE TABLE`/`CREATE INDEX`. `BEGIN IMMEDIATE` is mapped to `BEGIN` plus `pg_advisory_xact_lock(734001234567890)`, preserving SQLite-style writer serialisation across workers for read-modify-write transactions (login-state consumption, team/theme updates, authority session commits and outbox claims). `PostgresFormAuthorityStore` and the default host share the same table names, so a database initialised by either can be used by the other (the host's migration checks are idempotent).

Notes and limits:

- Each host process uses one dedicated PostgreSQL connection for its stores. The server package's `PostgresFormAuthorityStore` remains the async/pooled option when embedding the authority service directly.
- `host.backup()` / `createBackup()` use SQLite `VACUUM INTO` and are not available in PostgreSQL mode; use `pg_dump`, `pg_basebackup` or managed snapshots. The admin overview reports `database.driver: "postgres"`.
- `postgres.pglite: true` is for tests/embedded use only; production should pass a `connectionString`.
- SQLite remains the zero-config single-node default. Omitting `postgres` uses the SQLite file at `databasePath` exactly as before.

## Migrations

- Versioned migrations live in `POSTGRES_MIGRATIONS` and are applied automatically on first use (`initialize()` / first operation), recorded in `crownforms_schema_migrations`.
- `useAdvisoryLock` (default true) takes `pg_advisory_xact_lock(941733512)` inside the migration transaction so multiple workers starting simultaneously do not race DDL. `INSERT ... ON CONFLICT (version) DO NOTHING` provides extra idempotency.
- `appliedMigrations()` lists applied versions/names/timestamps; `ping()` runs `SELECT 1`.
- Schema tables mirror SQLite: `form_versions`, `form_current`, `sessions`, `submissions`, `outbox_events` with indexes and foreign keys. Timestamps are ISO-8601 TEXT for consistent lexical ordering; JSON documents are stored as TEXT and parsed/serialised by the store.
- For production changes, run migrations once as a deployment step (or call `initialize()` during startup); `migrate: false` skips automatic migration.

## Optimistic concurrency and atomic submission commits

- `saveSession(record, { expectedRevision })` updates only when the stored revision matches and returns false otherwise.
- `commitSubmission(record, commit)` runs in one transaction: conditional session update (`revision = expectedRevision AND status = 'draft'`), submission insert (including idempotency key), and outbox event inserts. Any failure (for example duplicate outbox id) rolls back the session, submission and events together.
- Identical `saveFormVersion` content is idempotent; differing content for an existing `(formId, version)` throws `FormAuthorityVersionConflictError`.

## Multi-worker outbox leases

`claimOutboxEvents({ limit, now, leaseMs })` is safe for multiple host workers against the same database:

1. Expired `processing` leases (`locked_at <= now - leaseMs`) are returned to `pending`.
2. Due pending events are selected inside a transaction with `ORDER BY available_at, created_at, id` and `FOR UPDATE SKIP LOCKED`, so concurrent workers skip rows locked by another claim transaction instead of double-claiming.
3. Each selected row is updated to `processing`, `locked_at = now`, `attempts = attempts + 1`, and returned.
4. Workers call `completeOutboxEvent` on success or `failOutboxEvent` with retry delay/max attempts; exhausted events become `failed` and can be reset with `retryOutboxEvent`.

If a worker crashes while holding a lease, another worker reclaims the event after `leaseMs` expires and increments `attempts`; delivery handlers should therefore be idempotent (for example using the event id as an idempotency key). `useSkipLocked: false` exists only for SQL emulators; keep it enabled with real PostgreSQL.

## SQLite → PostgreSQL migration and restore drill

`migrateSqliteAuthorityToPostgres` (in `@crownforms/server`) copies the SQLite authoritative tables (`form_versions`, `form_current`, `sessions`, `submissions`, `outbox_events`) into PostgreSQL in a single transaction, preserves outbox status/attempts/locks/errors, and verifies parity with `verifySqlitePostgresParity`:

```ts
import { migrateSqliteAuthorityToPostgres } from "@crownforms/server";

const result = await migrateSqliteAuthorityToPostgres({
  sqlitePath: "./crownforms.sqlite", // or a host.backup() compact copy
  connectionString: process.env.DATABASE_URL,
  mode: "merge", // "replace" clears target authority tables first (destructive)
});
console.log(result.verification); // { ok, sourceCounts, targetCounts, mismatches }
await result.target.close();
```

`PostgresFormAuthorityStore.importAuthoritySnapshot(snapshot, { mode })` exposes the transactional import directly; identical form versions are idempotent while a same `(form_id, version)` with a different hash raises `FormAuthorityVersionConflictError` and rolls back. Re-running merge is safe, and restoring a SQLite backup into a fresh/empty PostgreSQL database doubles as a restore drill (the same command verifies row parity before reporting success).

CLI wrapper:

```bash
# Requires a built server package (`pnpm --filter @crownforms/server build`).
CROWN_FORMS_POSTGRES_URL=postgres://user:pass@db/crownforms \
  pnpm postgres:migrate --sqlite ./crownforms.sqlite --mode merge
```

The CLI prints the verification summary and exits non-zero on source/conflict/parity failure. Tests: `packages/server/test/postgres-migration.test.ts` uses PGlite to cover form/session/submission/outbox migration, preserved outbox states (pending/delivered/failed/processing), idempotent re-runs, `replace` mode, drift detection and conflict rollback. The script accepts `--mode replace` only for disposable targets; stop SQLite host writers before cut-over. This server helper migrates authoritative rows only for custom integrations that mount their own authority service.

### Full default-host migration (authority + operational tables)

To move an existing default-host SQLite database to PostgreSQL (including auth/access, themes, audit, payments, resume, OAuth2, MFA/passkeys, SCIM, lookup sources/connectors and designer drafts), use the host helper or CLI:

```ts
import { migrateSqliteHostToPostgres } from "@crownforms/host";

const result = migrateSqliteHostToPostgres({
  sqlitePath: "./crownforms.sqlite", // or a host.backup() compact copy
  connectionString: process.env.DATABASE_URL,
  mode: "merge", // "replace" truncates the target's source tables first (destructive)
});
console.log(result.totalRows, result.verification); // every table's count + content hash verified
```

```bash
# Requires a built host package (`pnpm --filter @crownforms/host build`).
CROWN_FORMS_POSTGRES_URL=postgres://user:pass@db/crownforms \
  pnpm postgres:migrate-host --sqlite ./crownforms.sqlite --mode merge
```

The helper discovers every application table, copies DDL with PostgreSQL translations, inserts rows in foreign-key dependency order, resets `AUTOINCREMENT` identity sequences (for example `payment_events.id`), recreates indexes idempotently and then verifies per-table row counts and SHA-256 content hashes. `verifySqliteHostPostgresParity(sqlitePath, target)` can run the same parity check separately. `mode: "merge"` inserts missing rows via `ON CONFLICT DO NOTHING` and fails verification if the target already has extra/differing rows; `"replace"` is intended for restore drills or a stopped, disposable target. After cut-over, start the host with `postgres: { connectionString }` or `--postgres-url`. The full-host test `packages/host/test/postgres-migration.test.ts` builds a populated SQLite host, migrates it into PGlite, verifies parity/idempotency/replace/sequence reset, then boots a default host against the migrated PostgreSQL data directory and checks themes, public bootstrap, designer drafts, payments, resume tokens, audit and auth users.

## Verification

- `packages/server/test/postgres-store.test.ts` runs the store contract against **PGlite** (real PostgreSQL compiled to WASM) covering migrations, immutable publishing, optimistic revisions, atomic submission/outbox rollback, leases/retries/failure/retry, multi-store claims, list filters/pagination/admin counts and full `FormAuthorityService` publish/session/input/submit flow.
- `packages/server/test/postgres-live.test.ts` is an opt-in live PostgreSQL test for real concurrent connections (`FOR UPDATE SKIP LOCKED` with parallel worker pools and concurrent startup migrations). Run against a dedicated ephemeral database only:

```bash
CROWN_FORMS_TEST_DATABASE_URL=postgres://user:pass@localhost:5432/crownforms_test \
  pnpm --filter @crownforms/server test -- --run test/postgres-live.test.ts
```

The live test truncates the authority data tables before and after the run; never point it at production data.

## Deployment notes and current boundaries

- Use a connection pool sized for workers and enable TLS (`ssl`) in managed PostgreSQL environments. Each authority call is one or a small number of parameterised queries; transactions hold a single client connection.
- Run the application behind HTTPS, configure `uploads.storage` with S3-compatible storage, and keep secrets in your platform secret manager.
- The **default `CrownFormsHost`** uses SQLite when `postgres` is omitted (zero-config single-node default) and PostgreSQL for authority + all operational tables when `postgres: { connectionString }` / `--postgres-url` is supplied. For multi-worker uploads configure `uploads.storage` with S3-compatible object storage because the default local upload directory is per process/node.
- Backup/restore in SQLite mode uses `host.backup()` (`VACUUM INTO`); in PostgreSQL mode use PostgreSQL-native tooling (`pg_dump`/`pg_basebackup` or managed snapshots). Restore drills can migrate a SQLite backup with `pnpm postgres:migrate-host --mode replace` into a disposable PostgreSQL target, or restore a `pg_dump` into an empty database and run the host against it.
- The host's synchronous PostgreSQL bridge uses one worker thread/connection per host process. The server's `PostgresFormAuthorityStore` remains available for async/pooled custom integrations and uses the same authority table layout.
