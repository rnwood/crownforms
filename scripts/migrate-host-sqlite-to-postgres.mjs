#!/usr/bin/env node
import { parseArgs } from "node:util";
import { migrateSqliteHostToPostgres } from "../packages/host/dist/index.js";

const HELP = `Usage: node scripts/migrate-host-sqlite-to-postgres.mjs --sqlite <path> --database-url <postgres-url> [options]

Migrates a complete default-host SQLite database (authoritative forms/sessions/
submissions/outbox plus auth, teams, grants, containers, themes, captcha/form
settings, audit log, resume tokens, payment intents/events, OAuth2 tokens,
MFA/passkeys, SCIM mappings, lookup sources/connectors and designer drafts)
into PostgreSQL, then verifies every table's row count and content hash.

Options:
  --sqlite <path>         Source SQLite host database or host.backup() copy
  --database-url <url>    PostgreSQL connection string (env CROWN_FORMS_POSTGRES_URL / DATABASE_URL)
  --mode <merge|replace>  merge (default) inserts missing rows; replace truncates target tables first
  --ssl                   Use TLS for the PostgreSQL connection
  --skip-verify           Skip post-migration table parity verification
  -h, --help              Show this help

After migration, start the host with --postgres-url or
CROWN_FORMS_POSTGRES_URL. Stop SQLite host writers before cut-over. Back up
PostgreSQL with pg_dump/pg_basebackup; SQLite VACUUM INTO backups are not
available in PostgreSQL mode.
`;

async function main() {
  const { values } = parseArgs({
    options: {
      sqlite: { type: "string" },
      "database-url": { type: "string" },
      mode: { type: "string" },
      ssl: { type: "boolean" },
      "skip-verify": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: false,
  });
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  const sqlitePath = values.sqlite ?? process.env.CROWN_FORMS_SQLITE_DATABASE ?? process.env.CROWN_FORMS_DATABASE;
  const databaseUrl =
    values["database-url"] ?? process.env.CROWN_FORMS_POSTGRES_URL ?? process.env.DATABASE_URL;
  if (!sqlitePath) throw new Error("Missing --sqlite <path> (or CROWN_FORMS_DATABASE).");
  if (!databaseUrl) throw new Error("Missing --database-url <url> (or CROWN_FORMS_POSTGRES_URL/DATABASE_URL).");
  const mode = (values.mode ?? "merge").toLowerCase();
  if (mode !== "merge" && mode !== "replace") throw new Error('--mode must be "merge" or "replace".');
  const result = migrateSqliteHostToPostgres({
    sqlitePath,
    connectionString: databaseUrl,
    mode,
    ...(values.ssl ? { ssl: true } : {}),
    ...(values["skip-verify"] ? { skipVerify: true } : {}),
  });
  process.stdout.write(
    `${JSON.stringify(
      {
        migrated: true,
        sqlitePath,
        mode: result.mode,
        totalRows: result.totalRows,
        tables: result.tables,
        verification: result.verification,
      },
      null,
      2,
    )}\n`,
  );
}

try {
  await main();
} catch (error) {
  process.stderr.write(`Migration failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
