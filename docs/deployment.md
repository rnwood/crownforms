# Deployment, health checks, backup and restore

This guide covers container, Docker Compose and Kubernetes/Helm deployment of the default CrownForms host. SQLite remains the zero-config single-node default; PostgreSQL is required for multiple replicas.

## Container image

The root `Dockerfile` builds a Debian slim Node 24 runtime image:

```bash
docker build -t crownforms/host:local .
docker run --rm -p 3000:3000 \
  -v crownforms-data:/data \
  -e CROWN_FORMS_GLOBAL_ADMIN_EMAILS=admin@example.gov.uk \
  crownforms/host:local
```

- Runs as the non-root `node` user (uid/gid 1000).
- Exposes port `3000`; `/data` is the persistent volume (`VOLUME ["/data"]`).
- Default environment: `CROWN_FORMS_DATABASE=/data/crownforms.sqlite`, `CROWN_FORMS_UPLOADS_DIR=/data/uploads`, `CROWN_FORMS_SCHEDULED_EXPORTS_DIR=/data/exports`, `CROWN_FORMS_HOST=0.0.0.0`, `CROWN_FORMS_PORT=3000`.
- Container `HEALTHCHECK` probes `GET /readyz`.
- `pnpm build` (including the admin/public browser bundle) runs during the image build.
- For persistent data, mount a volume at `/data` or configure PostgreSQL + shared/S3 upload storage.

### Relevant environment variables

| Variable | Purpose |
| --- | --- |
| `CROWN_FORMS_DATABASE` | SQLite path (default `/data/crownforms.sqlite` in the image) |
| `CROWN_FORMS_POSTGRES_URL` | Run the full host on PostgreSQL instead of SQLite (overrides `--database`) |
| `CROWN_FORMS_POSTGRES_SSL=1` | Enable TLS for PostgreSQL |
| `CROWN_FORMS_HOST` / `CROWN_FORMS_PORT` | Bind address and port |
| `CROWN_FORMS_LOG_FORMAT` | Structured log output: `json` (default), `pretty` or `silent` |
| `CROWN_FORMS_LOG_LEVEL` | Minimum log level: `debug`, `info` (default), `warn` or `error` |
| `CROWN_FORMS_LOG_REDACT` | Extra comma-separated field names/patterns to redact in addition to built-in secret keys |
| `CROWN_FORMS_BASE_PATH` | URL prefix (for example `/forms`) |
| `CROWN_FORMS_DIR` | Directory of `*.form.json` files to publish at startup |
| `CROWN_FORMS_UPLOADS_DIR` | Local upload storage directory |
| `CROWN_FORMS_SCHEDULED_EXPORTS_DIR` | Scheduled/saved export output directory |
| `CROWN_FORMS_GLOBAL_ADMIN_EMAILS` | Comma-separated global-admin bootstrap emails (keep in a Secret) |
| `CROWN_FORMS_SCIM_TOKEN` | SCIM bearer token (Secret) |
| `CROWN_FORMS_DATABASE` / `DATABASE_URL` | Migration CLI defaults (`pnpm postgres:migrate-host`) |

Provider/CAPTCHA/MFA/SAML/SCIM configuration is documented in [host.md](host.md); CLI flags such as `--auth-config`, `--captcha-provider`, `--mfa-require-global-admin`, `--scim-token` and `--postgres-url` are passed as container args or wired through `extraEnv` in Helm.

## Docker Compose reference

`compose.yaml` starts PostgreSQL 17 and the host wired to it:

```bash
POSTGRES_PASSWORD='change-me' docker compose up --build -d
curl http://127.0.0.1:3000/readyz
docker compose logs -f crownforms
docker compose down            # add -v only when intentionally deleting data
```

- `postgres` waits on `pg_isready`; `crownforms` waits on the healthy PostgreSQL service.
- Volumes: `postgres-data` (`/var/lib/postgresql/data`) and `crownforms-data` (`/data` for local uploads and export artifacts).
- Set a strong `POSTGRES_PASSWORD`; for production, keep credentials in a secret manager and run PostgreSQL as a managed service rather than in the same Compose project.
- Default Compose runs one host container. PostgreSQL permits multiple replicas, but uploads (`/data/uploads`) and scheduled export downloads (`/data/exports` on local disk) must be on shared storage if requests can reach different replicas. The CLI uses local upload storage; S3-compatible upload storage requires embedding the host programmatically with `uploads.storage` (`UploadObjectStore`).

## Kubernetes / Helm reference

The chart lives at `deploy/helm/crownforms`:

```bash
helm lint deploy/helm/crownforms
helm template crownforms deploy/helm/crownforms > rendered.yaml

# SQLite single-replica install (PVC + /data):
helm upgrade --install crownforms deploy/helm/crownforms \
  --namespace crownforms --create-namespace \
  --set image.repository=registry.example.gov.uk/crownforms/host \
  --set image.tag=2.0.0-alpha.0 \
  --set config.globalAdminEmails=admin@example.gov.uk

# PostgreSQL multi-replica install using an existing Secret:
kubectl -n crownforms create secret generic crownforms-database \
  --from-literal=database-url='postgres://user:pass@db.example.gov.uk:5432/crownforms?sslmode=require'

helm upgrade --install crownforms deploy/helm/crownforms \
  --namespace crownforms --create-namespace \
  --set image.repository=registry.example.gov.uk/crownforms/host \
  --set image.tag=2.0.0-alpha.0 \
  --set replicaCount=2 \
  --set database.existingSecret=crownforms-database \
  --set persistence.accessModes[0]=ReadWriteMany

helm test crownforms --namespace crownforms   # runs /readyz connectivity pod
```

Key values (`values.yaml`):

- `replicaCount` (default `1`), `image.*`, `imagePullSecrets`, `serviceAccount.*`.
- `database.url` (creates a Secret when set) or prefer `database.existingSecret` + `database.existingSecretKey` (default `database-url`). If neither is set, the chart sets `CROWN_FORMS_DATABASE=/data/crownforms.sqlite`.
- `persistence`: PVC size/accessModes/storageClass/existingClaim; mounted at `/data`. When `persistence.enabled=false`, an `emptyDir` is used (not durable; only for demos). **SQLite requires `replicaCount: 1` and durable storage.** `NOTES.txt` warns when multiple replicas are configured without PostgreSQL.
- `config`: `basePath`, `formsDirectory`, `uploadsDirectory`, `scheduledExportsDirectory`, `globalAdminEmails`, `extraEnv` (placed in the ConfigMap).
- `extraEnv` / `extraEnvFrom`: raw container env entries/valueFrom and Secret/ConfigMap refs for provider tokens, SMTP, CAPTCHA, SCIM, SAML, MFA and webhook settings without baking secrets into values.
- `ingress.enabled/className/annotations/hosts/tls`, `service.type/port`, `resources`, `autoscaling.*` (HPA on CPU), `podDisruptionBudget.*`, `nodeSelector`, `tolerations`, `affinity`, pod/container security contexts (non-root uid/gid 1000, drop all capabilities, no privilege escalation).
- Probes: liveness `GET /healthz`, readiness `GET /readyz` on the named `http` port.
- The chart's `helm test` pod uses the application image and Node `fetch` against the Service `/readyz`.
- **Scheduled exports and multi-replica routing:** the export worker claims due schedules safely across replicas, but downloaded files are read from the local `/data/exports` directory. For multi-replica deployments use a `ReadWriteMany` volume for `/data` (or per-replica storage with external routing/object storage once supported) so any pod can serve `/admin/api/exports/runs/:id/download`. Local upload storage has the same multi-replica sharing requirement.

## Health, readiness and observability

| Endpoint | Semantics |
| --- | --- |
| `GET /healthz` | Liveness: process is serving; returns `200 {"status":"ok","forms":N}`. It does **not** query the database. |
| `GET /readyz` | Readiness: queries the store (`getAdminCounts`). Returns `200 {"status":"ready","database":"ok","forms":N}` or `503 {"status":"not_ready","database":"error"}` without leaking error details; supports `HEAD`. |
| `GET /metrics` | Prometheus text gauges for forms, sessions, submissions, outbox status, audit count and uptime. Protect/scrape at the cluster network layer; it is not authenticated. |

Use `/healthz` for liveness and `/readyz` for readiness/load-balancer checks. The host emits structured JSON log lines to stdout/stderr by default (`level=info` and below to stdout; `warn`/`error` to stderr), suitable for container log collectors; audit events remain available through `GET /admin/api/audit` and the admin UI. Each HTTP response carries `traceparent` and `X-CrownForms-Trace-Id`; incoming W3C `traceparent` headers are propagated, and `/v1` authority spans and background worker spans (`outbox`, `scheduled_exports`, `event_deliveries`, `email_outbox`, `case_sla`, `retention`) are linked to the same trace id. Sensitive keys (`authorization`, `cookie`, `password`, `secret`, `token`, API keys, signatures, credentials) are redacted, query strings are never logged and resume-token paths are masked. Configure with `--log-format json|pretty|silent`, `--log-level debug|info|warn|error`, `--log-redact` or `CROWN_FORMS_LOG_*`; ship lines with your platform log collector and retain the audit trail separately for compliance. See [host.md](host.md#structured-logging-and-tracing) for programmatic options and examples. Prometheus metrics replace per-process scraping; multi-replica metrics should be aggregated by your monitoring system. Use the [load and soak harness](#load-and-soak-testing) to validate capacity before release.

## Load and soak testing

CrownForms includes a reproducible HTTP load/soak harness in `scripts/load-soak.mjs` (backed by the exported `@crownforms/host` helpers `runLoadSoak`, `startLoadSoakHost`, `createLoadTestForm` and report formatters). It starts the built default host by default, publishes a synthetic `load-test` public form, grants Anonymous Users `forms.complete`, drives real HTTP journeys, and writes JSON/Markdown reports with latency percentiles, status/step breakdowns, errors and target verdicts. Run `pnpm build` before using the script.

### Scenarios and workload controls

| Scenario | Each journey does | HTTP requests |
| --- | --- | ---: |
| `health` | `GET /healthz` | 1 |
| `form` | `GET /v1/forms/<formId>/current`, create session, patch details, navigate, patch confirm, navigate, submit (fresh anonymous cookie and idempotency key per journey) | 7 |
| `mixed` | 25% health checks and 75% form journeys | 1 or 7 |

| Option | Environment/notes | Default |
| --- | --- | --- |
| `--scenario health|form|mixed` | Workload shape | `form` |
| `--concurrency <n>` | Concurrent virtual users | `8` |
| `--duration <duration>` | Measured duration (`30s`, `5m`, `500ms` or bare ms) | `30s` |
| `--warmup <duration>` | Unrecorded warmup before measurement (counts toward `--max-journeys` if set) | `0` |
| `--think-time <duration>` | Pause after each journey per virtual user | `0` |
| `--max-journeys <n>` | Stop early after n journeys (useful for CI smoke/verification) | none |
| `--timeout <duration>` | Per-request timeout | `15s` |
| `--label <text>` | Label embedded in reports | none |
| `--report <file>` / `--markdown <file>` | Write full JSON report and/or Markdown summary | none |
| `--json` | Print the full JSON report to stdout instead of the text summary | text summary |

### Host and PostgreSQL targets

- **Spawned SQLite host (default):** `pnpm load:soak -- --scenario form --concurrency 8 --duration 30s --label sqlite-soak --report reports/sqlite-load.json --markdown reports/sqlite-load.md` starts `packages/host/dist/cli.js` on a temporary SQLite database and port, publishes the synthetic load form, grants anonymous completion through the development admin login, runs the workload and removes the temporary directory afterward. Use `--database <path>` to keep SQLite data at a known path or `--keep-data` to retain the temporary directory/logs.
- **Spawned PostgreSQL host:** pass `--postgres-url <url>` (or set `CROWN_FORMS_POSTGRES_URL`), optionally with `--postgres-ssl` and `--postgres-no-verify` (testing only). The harness passes the URL to the default host CLI, which creates/migrates the full host schema on PostgreSQL (including the authority tables, auth, grants, cases and audit), publishes the load form and runs the same HTTP workload. Example: `pnpm load:soak -- --postgres-url "$CROWN_FORMS_TEST_DATABASE_URL" --postgres-ssl --scenario form --concurrency 16 --duration 5m --report reports/pg-soak.json --markdown reports/pg-soak.md`. Use a dedicated load-test database: submissions from the synthetic form accumulate there and are not automatically deleted.
- **Existing deployment via `--base-url`:** point at an already running host with `--base-url https://forms.example.gov.uk` (no host is spawned). Publish an equivalent public synthetic form with `--form-id` (or the built-in `load-test` definition) and grant Anonymous Users `forms.complete` beforehand; `--bootstrap` can perform the fake-admin login and anonymous grant against a non-production target. For realistic capacity tests run the harness from a separate load-generator machine/container against a staging deployment; local runs share CPU with the host and measure both together.
- The harness supports SQLite and PostgreSQL through the same HTTP surface. `packages/host/test/load-soak.test.ts` exercises it against the default host on SQLite and on PostgreSQL using PGlite's PostgreSQL engine; live PostgreSQL capacity numbers depend on your database/network and should be captured in deployment records with the report JSON/Markdown artifacts.

### Reference targets and gating

Default reference targets are deliberately conservative starting points, not guarantees: `health` requires error rate ≤ 0.1% and request p95 ≤ 250 ms; `form`/`mixed` require error rate ≤ 1%, request p95 ≤ 1500 ms and complete-journey p95 ≤ 5000 ms. Override them with `--target-p95-ms`, `--target-journey-p95-ms`, `--min-rps` and `--max-error-rate-pct`, or disable evaluation with `--no-targets`. Target failures cause exit code `1` unless `--no-enforce` is used; harness/setup/usage errors exit `2`; a completed passing/disabled run exits `0`. Percentiles use the nearest-rank method over recorded samples; the JSON report includes per-step and overall latencies, request/journey rates, HTTP status counts, per-step errors, environment details and the exact target checks.

```bash
# CI smoke (fast, bounded journeys)
pnpm build
pnpm load:soak -- --scenario form --concurrency 4 --duration 30s --max-journeys 8 --label ci-smoke --report reports/ci-load.json --markdown reports/ci-load.md

# Health soak against a staging URL (load generator separate from host)
pnpm load:soak -- --base-url https://forms.staging.example.gov.uk --scenario health --concurrency 20 --duration 10m --min-rps 50 --report reports/staging-health-soak.json
```

Tests cover percentile/target calculations, failure reporting, duration/concurrency loops, health/form/mixed scenarios, report formatting, PostgreSQL host execution via PGlite, and host CLI argument construction for `--postgres-url`/SQLite.

## Backup and restore

### SQLite (single node)

1. Create a compact consistent backup using the admin API `POST /admin/api/maintenance/backup` (requires an admin session with `operations.manage`) or `host.backup(path)`; SQLite `VACUUM INTO` writes a self-contained `.sqlite` file. `GET /admin/api/overview` reports the database driver/path.
2. Back up `/data/uploads` and `/data/exports` (or the configured directories) alongside the database snapshot. For an offline copy, stop the host first so WAL files are not changing.
3. Restore: stop the host/container, replace `/data/crownforms.sqlite` (remove stale `-wal`/`-shm` files) and restore uploads/exports, fix ownership (`node:node`, mode `0600`), then start and verify `GET /readyz` plus `/admin/api/overview`.
4. **Restore drill (recommended):** restore the backup into a disposable container/volume, confirm `/readyz` is `200`, sign in, check forms/submissions/cases, then discard. Do not overwrite production during a drill.

### PostgreSQL

1. Use PostgreSQL-native tooling or managed snapshots: `pg_dump -Fc -h HOST -U USER -d crownforms -f crownforms-$(date +%F).dump` (or `pg_basebackup`).
2. Back up the `/data/uploads` and `/data/exports` volumes separately.
3. Restore into an empty database: create a fresh database, `pg_restore --clean --if-exists -h HOST -U USER -d crownforms_new crownforms.dump`, point `CROWN_FORMS_POSTGRES_URL` at it, start one host replica, verify readiness and data. Scale remaining replicas after verification.
4. **Restore drill:** restore the dump into a disposable database and start a temporary host against it; run smoke checks (`/readyz`, admin overview, a sample public form). Alternatively migrate a SQLite `host.backup()` copy into a disposable PostgreSQL database with `pnpm postgres:migrate-host --sqlite ./crownforms.sqlite --database-url postgres://... --mode replace`, which verifies per-table row counts and hashes before reporting success.
5. **Move from SQLite to PostgreSQL:** stop SQLite host writers, run `pnpm postgres:migrate-host --sqlite <path> --database-url <url> --mode merge`, then start the host/Helm release with `CROWN_FORMS_POSTGRES_URL`/`database.existingSecret`. See [postgres.md](postgres.md).

### Upgrade procedure

1. Back up the database and `/data` volumes first.
2. Publish/select the new immutable image tag (do not rely on `latest`).
3. Apply schema migrations automatically on startup (`PostgresFormAuthorityStore` advisory-locked migrations; default-host SQLite/PostgreSQL `CREATE TABLE IF NOT EXISTS`/`ALTER TABLE` checks).
4. Roll out with `helm upgrade --install ...` (or `kubectl rollout status deployment/...`); Kubernetes waits for readiness `/readyz`.
5. Verify `/readyz`, `/metrics`, admin sign-in, a public form, outbox/case/email workers and scheduled exports.
6. Rollback: redeploy the previous image tag only if the new version did not make incompatible schema changes; restore the pre-upgrade backup when needed. Migrations are forward-only, so always keep a tested backup.

## Deployment boundaries and validation

- Render/lint checks performed for this reference: `helm lint deploy/helm/crownforms`, `helm template` with default and PostgreSQL/Ingress/HPA values, and `docker compose config`. A live Docker image build/run requires a Docker daemon and is not executed in this environment.
- Multi-replica workers: outbox, scheduled exports, webhook deliveries, email outbox, case SLA escalation and startup migrations use PostgreSQL advisory locks/optimistic claims/leases so duplicate work is avoided across hosts.
- `PostgresFormAuthorityStore`, full default-host PostgreSQL mode and the SQLite→PostgreSQL migration tooling are described in [postgres.md](postgres.md).
- Live CAPTCHA/payment provider contracts, external SMTP/PG infrastructure and manual accessibility/pen-test certification remain deployment acceptance activities outside the reference files.
