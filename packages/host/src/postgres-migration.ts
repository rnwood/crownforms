import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type * as NodeSqlite from "node:sqlite";
import {
  PostgresSyncDatabase,
  type PostgresSyncDatabaseOptions,
} from "./postgres-database";
import type { SqliteCompatibleDatabase } from "./sqlite-store";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as typeof NodeSqlite;

export interface SqliteHostToPostgresOptions {
  /** Path to the SQLite host database (or compact `host.backup()` copy). */
  sqlitePath: string;
  /** PostgreSQL connection string; required unless `target` is supplied. */
  connectionString?: string;
  ssl?: boolean;
  rejectUnauthorized?: boolean;
  /** Pre-created target bridge (tests/advanced integrations). Left open by this function. */
  target?: SqliteCompatibleDatabase;
  /** Worker timeout used when creating the target bridge (default 30 000 ms). */
  timeoutMs?: number;
  /** `merge` (default) inserts missing rows; `replace` truncates target tables first. */
  mode?: "merge" | "replace";
  /** Skip post-migration content parity verification (default false). */
  skipVerify?: boolean;
}

export interface HostTableMigrationCount {
  table: string;
  sourceRows: number;
  targetRows: number;
}

export interface HostMigrationVerification {
  ok: boolean;
  sourceRows: number;
  targetRows: number;
  mismatches: string[];
}

export interface SqliteHostToPostgresResult {
  mode: "merge" | "replace";
  tables: HostTableMigrationCount[];
  totalRows: number;
  verification: HostMigrationVerification;
}

interface SourceTable {
  name: string;
  sql: string;
}

interface SourceDatabase {
  database: NodeSqlite.DatabaseSync;
  tables: SourceTable[];
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function openSource(sqlitePathInput: string): SourceDatabase {
  if (typeof sqlitePathInput !== "string" || sqlitePathInput.trim() === "") {
    throw new Error("sqlitePath is required.");
  }
  const sqlitePath = sqlitePathInput === ":memory:" ? sqlitePathInput : path.resolve(sqlitePathInput);
  if (sqlitePath !== ":memory:" && !fs.existsSync(sqlitePath)) {
    throw new Error(`SQLite database not found: ${sqlitePath}`);
  }
  const database = new DatabaseSync(sqlitePath, { readOnly: sqlitePath !== ":memory:" });
  const tables = (
    database
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY name",
      )
      .all() as unknown as SourceTable[]
  ).filter((table) => table.sql !== null && table.sql !== "");
  if (tables.length === 0) {
    database.close();
    throw new Error(`SQLite database has no application tables: ${sqlitePath}`);
  }
  return { database, tables };
}

function tableColumns(source: SourceDatabase, table: string): string[] {
  return (
    source.database.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all() as unknown as Array<{ name: string }>
  ).map((column) => column.name);
}

function topologicalTableOrder(source: SourceDatabase): SourceTable[] {
  const names = new Set(source.tables.map((table) => table.name));
  const dependencies = new Map<string, Set<string>>();
  for (const table of source.tables) {
    const parents = new Set<string>();
    const rows = source.database
      .prepare(`PRAGMA foreign_key_list(${quoteIdentifier(table.name)})`)
      .all() as unknown as Array<{ table?: string }>;
    for (const row of rows) {
      if (row.table && row.table !== table.name && names.has(row.table)) parents.add(row.table);
    }
    dependencies.set(table.name, parents);
  }
  const ordered: SourceTable[] = [];
  const emitted = new Set<string>();
  while (ordered.length < source.tables.length) {
    let progressed = false;
    for (const table of source.tables) {
      if (emitted.has(table.name)) continue;
      const parents = dependencies.get(table.name) ?? new Set<string>();
      const ready = [...parents].every((parent) => emitted.has(parent));
      if (ready) {
        ordered.push(table);
        emitted.add(table.name);
        progressed = true;
      }
    }
    if (!progressed) {
      // Foreign-key cycle: append remaining tables so PostgreSQL reports the
      // concrete constraint failure rather than looping forever.
      for (const table of source.tables) {
        if (!emitted.has(table.name)) {
          ordered.push(table);
          emitted.add(table.name);
        }
      }
    }
  }
  return ordered;
}

function canonicalValue(value: unknown): unknown {
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Uint8Array) return Buffer.from(value).toString("base64");
  return value;
}

function canonicalRow(row: Record<string, unknown>): string {
  return JSON.stringify(
    Object.keys(row)
      .sort()
      .map((key) => [key, canonicalValue(row[key])]),
  );
}

function readRows(target: SqliteCompatibleDatabase, table: string): Array<Record<string, unknown>> {
  return target.prepare(`SELECT * FROM ${quoteIdentifier(table)}`).all() as Array<Record<string, unknown>>;
}

function readSourceRows(source: SourceDatabase, table: string): Array<Record<string, unknown>> {
  return source.database.prepare(`SELECT * FROM ${quoteIdentifier(table)}`).all() as Array<Record<string, unknown>>;
}

function identityColumns(createSql: string): string[] {
  const columns: string[] = [];
  const pattern = /"?([A-Za-z_][A-Za-z0-9_]*)"?\s+INTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(createSql)) !== null) {
    if (match[1]) columns.push(match[1]);
  }
  return columns;
}

/**
 * Copy every application table (authority + auth/access/theme/payment/resume/
 * audit/designer-draft/oauth2/MFA/passkey/SCIM operational tables) from a
 * SQLite host database into PostgreSQL, then verify content parity.
 */
export function migrateSqliteHostToPostgres(options: SqliteHostToPostgresOptions): SqliteHostToPostgresResult {
  const mode = options.mode ?? "merge";
  if (mode !== "merge" && mode !== "replace") {
    throw new Error('mode must be "merge" or "replace".');
  }
  const ownsTarget = !options.target;
  if (ownsTarget && !options.connectionString) {
    throw new Error("migrateSqliteHostToPostgres requires connectionString or target.");
  }
  const source = openSource(options.sqlitePath);
  let target: SqliteCompatibleDatabase | null = null;
  try {
    target =
      options.target ??
      new PostgresSyncDatabase({
        ...(options.connectionString ? { connectionString: options.connectionString } : {}),
        ...(options.ssl !== undefined ? { ssl: options.ssl } : {}),
        ...(options.rejectUnauthorized !== undefined ? { rejectUnauthorized: options.rejectUnauthorized } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        applicationName: "crownforms-host-migration",
      });

    const ordered = topologicalTableOrder(source);
    const indexStatements = (
      source.database
        .prepare(
          "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY name",
        )
        .all() as unknown as Array<{ sql: string }>
    ).map((row) => row.sql);

    // Create tables first (IF NOT EXISTS), then replace or copy rows in FK order.
    for (const table of ordered) target.exec(table.sql);
    if (mode === "replace") {
      const tableList = source.tables.map((table) => quoteIdentifier(table.name)).join(", ");
      target.exec(`TRUNCATE ${tableList} RESTART IDENTITY CASCADE`);
    }
    const counts: HostTableMigrationCount[] = [];
    let totalRows = 0;
    for (const table of ordered) {
      const columns = tableColumns(source, table.name);
      const rows = readSourceRows(source, table.name);
      const columnList = columns.map(quoteIdentifier).join(", ");
      const placeholders = columns.map(() => "?").join(", ");
      const insert = target.prepare(
        `INSERT INTO ${quoteIdentifier(table.name)} (${columnList}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`,
      );
      for (const row of rows) {
        insert.run(...columns.map((column) => row[column] ?? null));
      }
      for (const column of identityColumns(table.sql)) {
        try {
          target
            .prepare(
              `SELECT setval(pg_get_serial_sequence(?, ?), COALESCE((SELECT MAX(${quoteIdentifier(column)}) FROM ${quoteIdentifier(table.name)}), 0) + 1, false) AS value`,
            )
            .get(table.name, column);
        } catch (error) {
          throw new Error(
            `Could not reset identity sequence for ${table.name}.${column}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      counts.push({
        table: table.name,
        sourceRows: rows.length,
        targetRows: Number(
          (target.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table.name)}`).get() as { count?: number } | undefined)
            ?.count ?? 0,
        ),
      });
      totalRows += rows.length;
    }

    for (const statement of indexStatements) target.exec(statement);

    const mismatches: string[] = [];
    let targetRows = 0;
    if (!options.skipVerify) {
      for (const table of ordered) {
        const sourceRows = readSourceRows(source, table.name).map(canonicalRow).sort();
        const targetTableRows = readRows(target, table.name).map(canonicalRow).sort();
        targetRows += targetTableRows.length;
        if (sourceRows.length !== targetTableRows.length) {
          mismatches.push(
            `table ${table.name}: source has ${sourceRows.length} row(s), PostgreSQL has ${targetTableRows.length}`,
          );
          continue;
        }
        const sourceHash = crypto.createHash("sha256").update(sourceRows.join("\n")).digest("hex");
        const targetHash = crypto.createHash("sha256").update(targetTableRows.join("\n")).digest("hex");
        if (sourceHash !== targetHash) {
          mismatches.push(`table ${table.name}: row content differs between SQLite and PostgreSQL`);
        }
      }
    } else {
      targetRows = totalRows;
    }
    const verification: HostMigrationVerification = {
      ok: mismatches.length === 0,
      sourceRows: totalRows,
      targetRows,
      mismatches,
    };
    if (!verification.ok) {
      throw new Error(`PostgreSQL host migration verification failed: ${mismatches.join("; ")}`);
    }
    return { mode, tables: counts, totalRows, verification };
  } finally {
    source.database.close();
    if (ownsTarget && target) target.close();
  }
}

/** Verify an existing SQLite host database matches the PostgreSQL target table-by-table. */
export function verifySqliteHostPostgresParity(
  sqlitePath: string,
  target: SqliteCompatibleDatabase,
): HostMigrationVerification {
  const source = openSource(sqlitePath);
  try {
    const mismatches: string[] = [];
    let sourceRows = 0;
    let targetRows = 0;
    for (const table of source.tables) {
      const left = readSourceRows(source, table.name).map(canonicalRow).sort();
      const right = readRows(target, table.name).map(canonicalRow).sort();
      sourceRows += left.length;
      targetRows += right.length;
      if (left.length !== right.length) {
        mismatches.push(`table ${table.name}: source has ${left.length} row(s), PostgreSQL has ${right.length}`);
        continue;
      }
      const leftHash = crypto.createHash("sha256").update(left.join("\n")).digest("hex");
      const rightHash = crypto.createHash("sha256").update(right.join("\n")).digest("hex");
      if (leftHash !== rightHash) mismatches.push(`table ${table.name}: row content differs between SQLite and PostgreSQL`);
    }
    return { ok: mismatches.length === 0, sourceRows, targetRows, mismatches };
  } finally {
    source.database.close();
  }
}

export type { PostgresSyncDatabaseOptions };
