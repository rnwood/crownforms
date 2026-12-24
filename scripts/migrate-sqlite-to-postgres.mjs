#!/usr/bin/env node
import { parseArgs } from "node:util";
import { migrateSqliteAuthorityToPostgres } from "../packages/server/dist/index.js";

const HELP = `Usage: node scripts/migrate-sqlite-to-postgres.mjs --sqlite <path> --database-url <postgres-url> [options]

Migrates CrownForms authoritative SQLite tables (form versions, sessions,
submissions, outbox events) into PostgreSQL in one transaction, then verifies
parity. Safe to re-run (idempotent merge).

Options:
  --sqlite <path>         Source SQLite host database or host.backup() copy
  --database-url <url>    PostgreSQL connection string (env CROWN_FORMS_POSTGRES_URL / DATABASE_URL)
  --mode <merge|replace>  merge (default) or replace authority tables (destructive)
  --max <n>               Maximum pg pool connections (default 5)
  --ssl                   Use TLS for the PostgreSQL connection
  --skip-verify           Skip post-migration parity verification
  -h, --help              Show this help

After migration, close existing SQLite-host processes before pointing workers
at Postgres. The default host still keeps auth/access/theme/payment/resume/audit
operational tables in SQLite until those stores are migrated separately.
`;

async function main() {
  const { values } = parseArgs({
    options: {
      sqlite: { type: "string" },
      "database-url": { type: "string" },
      mode: { type: "string" },
      max: { type: "string" },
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
  const sqlitePath = values.sqlite ?? process.env.CROWN_FORMS_SQLITE_DATABASE;
  const databaseUrl =
    values["database-url"] ?? process.env.CROWN_FORMS_POSTGRES_URL ?? process.env.DATABASE_URL;
  if (!sqlitePath) throw new Error("Missing --sqlite <path> (or CROWN_FORMS_SQLITE_DATABASE).");
  if (!databaseUrl) throw new Error("Missing --database-url <url> (or CROWN_FORMS_POSTGRES_URL/DATABASE_URL).");
  const mode = (values.mode ?? "merge").toLowerCase();
  if (mode !== "merge" && mode !== "replace") throw new Error('--mode must be "merge" or "replace".');
  const max = values.max !== undefined ? Number(values.max) : 5;
  if (!Number.isInteger(max) || max < 1 || max > 100) throw new Error("--max must be an integer between 1 and 100.");
  const result = await migrateSqliteAuthorityToPostgres({
    sqlitePath,
    connectionString: databaseUrl,
    max,
    ...(values.ssl ? { ssl: true } : {}),
    mode,
    ...(values["skip-verify"] ? { skipVerify: true } : {}),
  });
  try {
    process.stdout.write(
      `${JSON.stringify(
        {
          migrated: true,
          sqlitePath,
          mode,
          verification: result.verification,
        },
        null,
        2,
      )}\n`,
    );
  } finally {
    await result.target.close();
  }
}

main().catch((error) => {
  process.stderr.write(`Migration failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
