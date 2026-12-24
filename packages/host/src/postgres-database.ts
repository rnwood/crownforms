import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  MessageChannel,
  Worker,
  receiveMessageOnPort,
  type MessagePort,
} from "node:worker_threads";
import type { SqliteCompatibleDatabase, SqliteCompatibleStatement } from "./sqlite-store";

const require = createRequire(import.meta.url);

export interface PostgresSyncDatabaseOptions {
  /** PostgreSQL connection string (ignored when `pglite` is true). */
  connectionString?: string;
  ssl?: boolean;
  rejectUnauthorized?: boolean;
  /** Use an embedded PGlite database (tests/development only). */
  pglite?: boolean;
  /** Optional PGlite data directory; defaults to in-memory. */
  pgliteDataDir?: string;
  /** Override the PGlite module URL (defaults to resolving `@electric-sql/pglite`). */
  pgliteModuleUrl?: string;
  /** Per-request synchronous wait timeout in milliseconds (default 30 000). */
  timeoutMs?: number;
  applicationName?: string;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  rows?: Array<Record<string, unknown>>;
  rowCount?: number;
  error?: { message: string; code?: string; detail?: string; constraint?: string };
}

interface WorkerConfig {
  kind: "pg" | "pglite";
  anchor: string;
  connectionString?: string;
  ssl?: boolean;
  rejectUnauthorized?: boolean;
  pgliteUrl?: string;
  pgliteDataDir?: string;
  applicationName?: string;
}

/**
 * Worker body. Runs one PostgreSQL (or PGlite) connection in a worker thread
 * and serves synchronous requests from the main thread via SharedArrayBuffer
 * notifications. This lets the default host's synchronous stores run on
 * PostgreSQL without rewriting every call site.
 */
const WORKER_SOURCE = String.raw`
import { createRequire } from "node:module";
const { parentPort, workerData } = await import("node:worker_threads");
const { port, signal, config } = workerData;
const require = createRequire(config.anchor || import.meta.url);
const signalView = new Int32Array(signal);

let backend = null;
let initError = null;
let closed = false;

async function initBackend() {
  if (config.kind === "pglite") {
    const module = await import(config.pgliteUrl);
    const PGlite = module.PGlite ?? module.default;
    const db = config.pgliteDataDir ? new PGlite(config.pgliteDataDir) : new PGlite();
    await db.waitReady;
    backend = {
      async exec(sql) {
        await db.exec(sql);
      },
      async query(sql, params) {
        const result = await db.query(sql, params);
        return {
          rows: result.rows ?? [],
          rowCount: result.affectedRows ?? result.rowCount ?? 0,
        };
      },
      async close() {
        await db.close();
      },
    };
    return;
  }
  const pg = require("pg");
  pg.types.setTypeParser(20, (value) => Number(value));
  pg.types.setTypeParser(1700, (value) => Number(value));
  const client = new pg.Client({
    connectionString: config.connectionString,
    application_name: config.applicationName || "crownforms-host",
    ...(config.ssl ? { ssl: { rejectUnauthorized: config.rejectUnauthorized !== false } } : {}),
  });
  await client.connect();
  backend = {
    async exec(sql) {
      await client.query(sql);
    },
    async query(sql, params) {
      const result = await client.query(sql, params);
      return { rows: result.rows ?? [], rowCount: result.rowCount ?? 0 };
    },
    async close() {
      await client.end();
    },
  };
}

const ready = initBackend().catch((error) => {
  initError = error;
});

function notify(payload) {
  port.postMessage(payload);
  Atomics.store(signalView, 0, 1);
  Atomics.notify(signalView, 0);
}

port.on("message", async (message) => {
  await ready;
  if (initError) {
    const error = initError;
    notify({
      id: message.id,
      ok: false,
      error: {
        message: error && error.message ? String(error.message) : String(error),
        code: error && error.code ? String(error.code) : undefined,
      },
    });
    return;
  }
  try {
    if (message.kind === "init") {
      notify({ id: message.id, ok: true });
      return;
    }
    if (message.kind === "exec") {
      await backend.exec(message.sql);
      notify({ id: message.id, ok: true, rowCount: 0, rows: [] });
      return;
    }
    if (message.kind === "query") {
      const result = await backend.query(message.sql, message.params || []);
      notify({ id: message.id, ok: true, rows: result.rows, rowCount: result.rowCount });
      return;
    }
    if (message.kind === "close") {
      if (!closed) {
        closed = true;
        await backend.close();
      }
      notify({ id: message.id, ok: true });
      port.close();
      return;
    }
    notify({ id: message.id, ok: false, error: { message: "Unknown request kind: " + String(message.kind) } });
  } catch (error) {
    notify({
      id: message.id,
      ok: false,
      error: {
        message: error && error.message ? String(error.message) : String(error),
        code: error && error.code ? String(error.code) : undefined,
        detail: error && error.detail ? String(error.detail) : undefined,
        constraint: error && error.constraint ? String(error.constraint) : undefined,
      },
    });
  }
});
`;

function workerError(error: NonNullable<WorkerResponse["error"]>): Error {
  const result = new Error(error.message) as Error & {
    code?: string;
    detail?: string;
    constraint?: string;
  };
  if (error.code) result.code = error.code;
  if (error.detail) result.detail = error.detail;
  if (error.constraint) result.constraint = error.constraint;
  return result;
}

function normalizeParams(params: unknown[]): unknown[] {
  return params.map((value) => {
    if (value === undefined) return null;
    if (typeof value === "boolean") return value ? 1 : 0;
    if (typeof value === "bigint") return Number(value);
    return value;
  });
}

function normalizeRows(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  for (const row of rows) {
    for (const [key, value] of Object.entries(row)) {
      if (typeof value === "bigint") row[key] = Number(value);
    }
  }
  return rows;
}

/** Convert SQLite `?` placeholders to PostgreSQL `$1..$n` outside quoted strings. */
function convertPlaceholders(sql: string): string {
  let output = "";
  let index = 1;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i]!;
    if (quote) {
      output += char;
      if (char === quote) {
        if (sql[i + 1] === quote) {
          output += sql[i + 1];
          i += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      output += char;
      continue;
    }
    if (char === "?") {
      output += `$${index}`;
      index += 1;
      continue;
    }
    output += char;
  }
  return output;
}

/**
 * Translate the SQLite dialect used by the default-host stores into
 * PostgreSQL-compatible SQL. Covers the constructs present in this codebase:
 * placeholders, `INSERT OR IGNORE`, `COLLATE NOCASE`, `rowid` tie-breaking,
 * `INTEGER PRIMARY KEY AUTOINCREMENT` and `CREATE INDEX` idempotency.
 */
export function translateSqliteToPostgres(sql: string): string {
  let text = sql.trim();
  if (/^BEGIN\s+IMMEDIATE\b/i.test(text)) {
    text = text.replace(/^BEGIN\s+IMMEDIATE\b/i, "BEGIN");
  }
  text = text.replace(
    /\bCREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS\b)/gi,
    "CREATE TABLE IF NOT EXISTS ",
  );
  text = text.replace(
    /\bCREATE\s+(UNIQUE\s+)?INDEX\s+(?!IF\s+NOT\s+EXISTS\b)/gi,
    (_match, unique: string | undefined) => `CREATE ${unique ?? ""}INDEX IF NOT EXISTS `,
  );
  text = text.replace(
    /\bINTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b/gi,
    "INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY",
  );
  text = text.replace(/([A-Za-z_][A-Za-z0-9_.]*)\s+COLLATE\s+NOCASE/gi, "lower($1)");
  text = text.replace(/\browid\b/gi, "ctid");
  const hadInsertOrIgnore = /\bINSERT\s+OR\s+IGNORE\s+INTO\b/i.test(text);
  if (hadInsertOrIgnore) {
    text = text.replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/gi, "INSERT INTO");
    if (!/\bON\s+CONFLICT\b/i.test(text)) {
      text = `${text.replace(/;\s*$/, "")} ON CONFLICT DO NOTHING`;
    }
  }
  return convertPlaceholders(text);
}

function resolvePgliteModuleUrl(): string {
  const meta = import.meta as ImportMeta & { resolve?: (specifier: string) => string };
  if (typeof meta.resolve === "function") {
    try {
      return new URL(meta.resolve("@electric-sql/pglite")).href;
    } catch {
      // Fall through to createRequire resolution.
    }
  }
  return pathToFileURL(require.resolve("@electric-sql/pglite")).href;
}

/**
 * Synchronous SQLite-compatible database backed by PostgreSQL via a dedicated
 * worker thread. Intended for the default host so its existing synchronous
 * authority/operational stores can share a PostgreSQL database across workers.
 */
export class PostgresSyncDatabase implements SqliteCompatibleDatabase {
  private readonly port: MessagePort;
  private readonly worker: Worker;
  private readonly signal: Int32Array;
  private readonly timeoutMs: number;
  private nextId = 0;
  private closed = false;
  private metaReady = false;

  constructor(options: PostgresSyncDatabaseOptions) {
    const pglite = options.pglite === true;
    if (!pglite && !options.connectionString) {
      throw new Error("PostgresSyncDatabase requires a connectionString or pglite: true.");
    }
    this.timeoutMs = Math.max(1_000, Math.floor(options.timeoutMs ?? 30_000));
    const signalBuffer = new SharedArrayBuffer(4);
    this.signal = new Int32Array(signalBuffer);
    const channel = new MessageChannel();
    this.port = channel.port1;
    const config: WorkerConfig = {
      kind: pglite ? "pglite" : "pg",
      anchor: import.meta.url,
      ...(options.connectionString ? { connectionString: options.connectionString } : {}),
      ...(pglite
        ? {
            pgliteUrl: options.pgliteModuleUrl ?? resolvePgliteModuleUrl(),
            ...(options.pgliteDataDir ? { pgliteDataDir: options.pgliteDataDir } : {}),
          }
        : {}),
      ...(options.ssl !== undefined ? { ssl: options.ssl } : {}),
      ...(options.rejectUnauthorized !== undefined ? { rejectUnauthorized: options.rejectUnauthorized } : {}),
      ...(options.applicationName ? { applicationName: options.applicationName } : {}),
    };
    this.worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { port: channel.port2, signal: signalBuffer, config },
      transferList: [channel.port2],
    });
    this.worker.unref();
    this.worker.on("error", () => undefined);
    try {
      // Wait for the backend connection to become ready before returning.
      this.request({ kind: "init" });
      this.ensureMeta();
    } catch (error) {
      this.closed = true;
      this.port.close();
      void this.worker.terminate();
      throw error;
    }
  }

  private request(message: Record<string, unknown>): WorkerResponse {
    if (this.closed) throw new Error("PostgresSyncDatabase is closed.");
    const id = ++this.nextId;
    Atomics.store(this.signal, 0, 0);
    this.port.postMessage({ ...message, id });
    const status = Atomics.wait(this.signal, 0, 0, this.timeoutMs);
    if (status === "timed-out") {
      throw new Error(`PostgreSQL request timed out after ${this.timeoutMs}ms.`);
    }
    for (let attempt = 0; attempt < 1_000; attempt += 1) {
      let item = receiveMessageOnPort(this.port);
      while (item) {
        const response = item.message as WorkerResponse;
        if (response.id === id) {
          if (!response.ok) throw workerError(response.error ?? { message: "PostgreSQL request failed." });
          return response;
        }
        item = receiveMessageOnPort(this.port);
      }
      // Extremely defensive: wait briefly for the queued response to surface.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
    }
    throw new Error("PostgreSQL worker did not return a response.");
  }

  private ensureMeta(): void {
    if (this.metaReady) return;
    this.request({
      kind: "exec",
      sql: "CREATE TABLE IF NOT EXISTS crownforms_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    });
    this.metaReady = true;
  }

  exec(sql: string): void {
    const trimmed = sql.trim();
    if (trimmed === "") return;
    const lines = trimmed.split(/;\s*(?:\r?\n|$)/).map((part) => part.trim()).filter(Boolean);
    const pragmaOnly = lines.length > 0 && lines.every((part) => /^PRAGMA\b/i.test(part));
    if (pragmaOnly) {
      for (const line of lines) this.execPragma(line);
      return;
    }
    if (/\bVACUUM\s+INTO\b/i.test(trimmed)) {
      throw new Error(
        "VACUUM INTO SQLite backups are not available for the PostgreSQL host. Use pg_dump/pg_basebackup or the offline SQLite backup path.",
      );
    }
    if (/^PRAGMA\b/i.test(trimmed)) {
      this.execPragma(trimmed);
      return;
    }
    // SQLite's BEGIN IMMEDIATE serialises writers. Emulate that across
    // PostgreSQL workers with a transaction-scoped advisory lock.
    if (/^BEGIN\s+IMMEDIATE\s*;?$/i.test(trimmed)) {
      this.request({ kind: "exec", sql: "BEGIN" });
      this.request({ kind: "query", sql: "SELECT pg_advisory_xact_lock($1)", params: [734001234567890] });
      return;
    }
    this.request({ kind: "exec", sql: translateSqliteToPostgres(trimmed) });
  }

  private execPragma(statement: string): void {
    const normalized = statement.replace(/;\s*$/, "").trim();
    const setUserVersion = /^PRAGMA\s+user_version\s*=\s*(\d+)$/i.exec(normalized);
    if (setUserVersion) {
      this.ensureMeta();
      this.request({
        kind: "query",
        sql: "INSERT INTO crownforms_meta (key, value) VALUES ('user_version', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params: [setUserVersion[1]],
      });
      return;
    }
    if (/^PRAGMA\s+(busy_timeout|foreign_keys|synchronous|journal_mode)\b/i.test(normalized)) {
      return;
    }
    if (/^PRAGMA\s+user_version\b/i.test(normalized)) return;
    throw new Error(`Unsupported PRAGMA for PostgreSQL host: ${normalized}`);
  }

  prepare(sql: string): SqliteCompatibleStatement {
    const trimmed = sql.trim();
    const tableInfo = /^PRAGMA\s+table_info\s*\(\s*([^)]+?)\s*\)\s*;?$/i.exec(trimmed);
    if (tableInfo) {
      const table = tableInfo[1]!.replace(/^["'`]|["'`]$/g, "");
      return {
        get: () => this.request({
          kind: "query",
          sql: "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position",
          params: [table],
        }).rows?.[0],
        all: () => normalizeRows(
          this.request({
            kind: "query",
            sql: "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position",
            params: [table],
          }).rows ?? [],
        ),
        run: () => ({ changes: 0, lastInsertRowid: 0 }),
      };
    }
    if (/^PRAGMA\s+user_version\s*;?$/i.test(trimmed)) {
      return {
        get: () => {
          this.ensureMeta();
          const row = this.request({
            kind: "query",
            sql: "SELECT value AS user_version FROM crownforms_meta WHERE key = 'user_version'",
            params: [],
          }).rows?.[0];
          return { user_version: Number(row?.user_version ?? 0) };
        },
        all: () => {
          this.ensureMeta();
          const row = this.request({
            kind: "query",
            sql: "SELECT value AS user_version FROM crownforms_meta WHERE key = 'user_version'",
            params: [],
          }).rows?.[0];
          return [{ user_version: Number(row?.user_version ?? 0) }];
        },
        run: () => ({ changes: 0, lastInsertRowid: 0 }),
      };
    }
    if (/^PRAGMA\b/i.test(trimmed)) {
      return {
        get: () => undefined,
        all: () => [],
        run: () => ({ changes: 0, lastInsertRowid: 0 }),
      };
    }
    const translated = translateSqliteToPostgres(trimmed);
    return {
      get: (...params: unknown[]) => {
        const rows = this.request({ kind: "query", sql: translated, params: normalizeParams(params) }).rows ?? [];
        return rows.length > 0 ? normalizeRows(rows)[0] : undefined;
      },
      all: (...params: unknown[]) => {
        const rows = this.request({ kind: "query", sql: translated, params: normalizeParams(params) }).rows ?? [];
        return normalizeRows(rows);
      },
      run: (...params: unknown[]) => {
        const response = this.request({ kind: "query", sql: translated, params: normalizeParams(params) });
        return { changes: Number(response.rowCount ?? 0), lastInsertRowid: 0 };
      },
    };
  }

  close(): void {
    if (this.closed) return;
    try {
      this.request({ kind: "close" });
    } catch {
      // The connection may already be broken; still tear down the worker.
    }
    this.closed = true;
    this.port.close();
    void this.worker.terminate();
  }
}

/** Convenience factory for a PostgreSQL-backed default-host database. */
export function createPostgresSyncDatabase(options: PostgresSyncDatabaseOptions): PostgresSyncDatabase {
  return new PostgresSyncDatabase(options);
}

/** Resolve the local file URL for `@electric-sql/pglite` (used by tests). */
export function resolvePgliteUrl(): string {
  return resolvePgliteModuleUrl();
}

/** Exposed for tests that need the absolute worker entry anchor. */
export function postgresDatabaseAnchor(): string {
  return fileURLToPath(import.meta.url);
}
