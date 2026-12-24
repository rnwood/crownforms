import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  PostgresSyncDatabase,
  createCrownFormsHost,
  migrateSqliteHostToPostgres,
  verifySqliteHostPostgresParity,
  type CrownFormsHost,
} from "../src";
import type { AdminTheme } from "../src/auth-types";
import { sampleForm } from "./fixtures";

const hosts: CrownFormsHost[] = [];
const databases: PostgresSyncDatabase[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-pg-migration-host-"));
  directories.push(directory);
  return directory;
}

function cookiePair(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected a Set-Cookie header.");
  return setCookie.split(";")[0]!;
}

async function jsonRequest(
  baseUrl: string,
  pathname: string,
  options: { method?: string; cookie?: string; body?: unknown } = {},
): Promise<{ response: Response; body: Record<string, unknown> }> {
  const headers = new Headers();
  if (options.cookie) headers.set("cookie", options.cookie);
  if (options.body !== undefined) headers.set("content-type", "application/json");
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await response.text();
  return { response, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

async function adminLogin(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/admin/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: "Migration Admin" }),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

function bootstrapFromHtml(html: string): Record<string, unknown> {
  const match = /<script id="crownforms-bootstrap" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  if (!match) throw new Error("Bootstrap script not found.");
  return JSON.parse(match[1]!) as Record<string, unknown>;
}

async function pageBootstrap(baseUrl: string, pathname: string, cookie: string) {
  const response = await fetch(`${baseUrl}${pathname}`, { headers: { cookie } });
  expect(response.status).toBe(200);
  return bootstrapFromHtml(await response.text());
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    await host.close().catch(() => undefined);
  }
  for (const db of databases.splice(0).reverse()) {
    try {
      db.close();
    } catch {
      // Ignore cleanup failures.
    }
  }
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("full default-host SQLite to PostgreSQL migration", () => {
  it("migrates authority and all operational tables, verifies parity and supports a restored PG host", async () => {
    const directory = tempDirectory();
    const sqlitePath = path.join(directory, "source.sqlite");
    const pgData = path.join(directory, "pgdata");
    const backupDirectory = path.join(directory, "backups");

    // Build a realistic SQLite host source with authority + operational rows.
    const sourceHost = createCrownFormsHost({
      databasePath: sqlitePath,
      backupDirectory,
      outbox: false,
      retention: false,
    });
    hosts.push(sourceHost);
    await sourceHost.publishForm(sampleForm(), { version: "v1" });
    const sourceListening = await sourceHost.listen(0, "127.0.0.1");
    const sourceUrl = `http://127.0.0.1:${sourceListening.port}`;
    const sourceAdmin = await adminLogin(sourceUrl);
    const createTheme = await jsonRequest(sourceUrl, "/admin/api/themes", {
      method: "POST",
      cookie: sourceAdmin,
      body: {
        name: "Migration Council",
        tokens: { colors: { brand: "#005a9c", headerBackground: "#ffffff", headerText: "#102a43" } },
        text: { serviceName: "{{organisationName}} - {{serviceName}}", organisationName: "{{organisationName}}" },
      },
    });
    expect(createTheme.response.status).toBe(201);
    const theme = createTheme.body.theme as AdminTheme;
    const createContainer = await jsonRequest(sourceUrl, "/admin/api/containers", {
      method: "POST",
      cookie: sourceAdmin,
      body: {
        name: "Migration group",
        themeId: theme.id,
        themePlaceholders: { organisationName: "Migrated Council" },
      },
    });
    expect(createContainer.response.status).toBe(201);
    const container = createContainer.body.container as { id: string };
    expect(
      (
        await jsonRequest(sourceUrl, "/admin/api/forms/benefits/access", {
          method: "PATCH",
          cookie: sourceAdmin,
          body: { containerId: container.id },
        })
      ).response.status,
    ).toBe(200);
    expect(
      (
        await jsonRequest(sourceUrl, "/admin/api/designer/drafts/form%3Abenefits%3Av2", {
          method: "PUT",
          cookie: sourceAdmin,
          body: {
            tree: { root: { id: "root", type: "root", children: [] }, subforms: {} },
            flow: { stages: [{ id: "draft-stage", name: "Draft", sections: [] }] },
          },
        })
      ).response.status,
    ).toBe(200);
    sourceHost.payments.saveIntent({
      id: "intent-migrate-1",
      provider: "sandbox",
      amount: 2500,
      currency: "GBP",
      status: "created",
      reference: "MIG-REF-1",
      description: "Migration payment",
      createdAt: "2026-12-24T10:00:00.000Z",
      updatedAt: "2026-12-24T10:00:00.000Z",
      metadata: {},
    });
    expect(
      sourceHost.payments.recordEvent(
        "sandbox",
        { id: "evt-migrate-1", provider: "sandbox", type: "payment.paid", intentId: "intent-migrate-1" },
        { raw: true },
        "2026-12-24T10:01:00.000Z",
      ),
    ).toBe(true);
    const resume = sourceHost.resumeTokens.create({
      formId: "benefits",
      sessionId: "session-migrate",
      email: "migrated@example.gov.uk",
      now: new Date("2026-12-24T10:00:00.000Z"),
      ttlMs: 60_000,
    });
    const sourceCounts = {
      users: sourceHost.auth.listUsersDetailed().length,
      themes: sourceHost.auth.listThemes().length,
      drafts: 1,
      payments: 1,
      events: 1,
    };
    await sourceHost.close();
    hosts.splice(hosts.indexOf(sourceHost), 1);

    // Migrate the whole SQLite database into PostgreSQL (PGlite) and verify.
    const target = new PostgresSyncDatabase({ pglite: true, pgliteDataDir: pgData });
    databases.push(target);
    const result = migrateSqliteHostToPostgres({ sqlitePath, target });
    expect(result.mode).toBe("merge");
    expect(result.verification).toMatchObject({ ok: true, mismatches: [] });
    const migratedTables = result.tables.map((table) => table.table);
    expect(migratedTables).toEqual(
      expect.arrayContaining([
        "form_versions",
        "form_current",
        "sessions",
        "submissions",
        "outbox_events",
        "auth_users",
        "auth_teams",
        "auth_sessions",
        "auth_containers",
        "auth_themes",
        "auth_form_settings",
        "auth_grants",
        "host_audit_log",
        "designer_drafts",
        "payment_intents",
        "payment_events",
        "resume_tokens",
      ]),
    );
    // FK-dependent tables are copied after their parents.
    expect(migratedTables.indexOf("auth_users")).toBeLessThan(migratedTables.indexOf("auth_team_members"));
    expect(migratedTables.indexOf("form_versions")).toBeLessThan(migratedTables.indexOf("form_current"));
    expect(result.tables.find((table) => table.table === "payment_events")?.sourceRows).toBe(1);
    expect(verifySqliteHostPostgresParity(sqlitePath, target)).toMatchObject({ ok: true, mismatches: [] });

    // Identity sequence was advanced past explicit migrated ids.
    target
      .prepare(
        `INSERT INTO payment_events (provider, event_id, type, intent_id, payload_json, signature_valid, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("sandbox", "evt-migrate-2", "payment.paid", "intent-migrate-1", "{}", 1, "2026-12-24T10:02:00.000Z");
    const events = target.prepare("SELECT id FROM payment_events ORDER BY id").all() as Array<{ id: number }>;
    expect(events.map((event) => Number(event.id))).toEqual([1, 2]);

    // Merge re-run is idempotent (the target-only event fails parity unless replace is used).
    expect(() => migrateSqliteHostToPostgres({ sqlitePath, target })).toThrow(/verification failed/i);
    const replaced = migrateSqliteHostToPostgres({ sqlitePath, target, mode: "replace" });
    expect(replaced.mode).toBe("replace");
    expect(replaced.verification.ok).toBe(true);
    expect((target.prepare("SELECT COUNT(*) AS count FROM payment_events").get() as { count: number }).count).toBe(1);

    // Close the migration bridge and boot a default host on the migrated data.
    target.close();
    databases.splice(databases.indexOf(target), 1);

    const restoredHost = createCrownFormsHost({
      postgres: { pglite: true, pgliteDataDir: pgData },
      backupDirectory,
      outbox: false,
      retention: false,
    });
    hosts.push(restoredHost);
    const restoredListening = await restoredHost.listen(0, "127.0.0.1");
    const restoredUrl = `http://127.0.0.1:${restoredListening.port}`;
    const restoredAdmin = await adminLogin(restoredUrl);
    const restoredThemes = await jsonRequest(restoredUrl, "/admin/api/themes", { cookie: restoredAdmin });
    expect(restoredThemes.response.status).toBe(200);
    expect((restoredThemes.body.themes as AdminTheme[]).some((item) => item.id === theme.id && item.name === "Migration Council")).toBe(true);
    const bootstrap = await pageBootstrap(restoredUrl, "/forms/benefits", restoredAdmin);
    expect((bootstrap.theme as Record<string, any>).text.serviceName).toBe("Migrated Council - Benefits application");
    const draft = await jsonRequest(restoredUrl, "/admin/api/designer/drafts/form%3Abenefits%3Av2", { cookie: restoredAdmin });
    expect((draft.body.draft as Record<string, any>).flow.stages[0].id).toBe("draft-stage");
    expect(restoredHost.payments.getIntent("intent-migrate-1")?.reference).toBe("MIG-REF-1");
    expect(restoredHost.payments.listEvents({ provider: "sandbox" })).toHaveLength(1);
    expect(restoredHost.resumeTokens.peek(resume.token)?.sessionId).toBe("session-migrate");
    expect(restoredHost.auth.listUsersDetailed().length).toBe(sourceCounts.users);
    expect(restoredHost.auth.listThemes().length).toBe(sourceCounts.themes);
  }, 90_000);

  it("rejects missing/empty sources and reports parity drift", () => {
    const directory = tempDirectory();
    const target = new PostgresSyncDatabase({ pglite: true });
    databases.push(target);
    expect(() => migrateSqliteHostToPostgres({ sqlitePath: path.join(directory, "missing.sqlite"), target })).toThrow(
      /not found/i,
    );
    expect(() => migrateSqliteHostToPostgres({ sqlitePath: path.join(directory, "missing.sqlite") })).toThrow(
      /requires connectionString or target/i,
    );
    const emptyPath = path.join(directory, "empty.sqlite");
    const empty = new DatabaseSync(emptyPath);
    empty.exec("CREATE TABLE unrelated (id TEXT PRIMARY KEY)");
    empty.close();
    // A database with only `unrelated` is still a valid source; an actually empty
    // database is rejected before any target work.
    const trulyEmptyPath = path.join(directory, "truly-empty.sqlite");
    const trulyEmpty = new DatabaseSync(trulyEmptyPath);
    trulyEmpty.close();
    expect(() => migrateSqliteHostToPostgres({ sqlitePath: trulyEmptyPath, target })).toThrow(/no application tables/i);
    expect(() =>
      migrateSqliteHostToPostgres({ sqlitePath: emptyPath, target, mode: "invalid" as "merge" }),
    ).toThrow(/mode must be/);

    const sqlitePath = path.join(directory, "small.sqlite");
    const source = new DatabaseSync(sqlitePath);
    source.exec("CREATE TABLE items (id TEXT PRIMARY KEY, label TEXT NOT NULL)");
    source.prepare("INSERT INTO items (id, label) VALUES (?, ?)").run("one", "Original");
    source.close();
    const migrated = migrateSqliteHostToPostgres({ sqlitePath, target });
    expect(migrated.totalRows).toBe(1);
    expect(verifySqliteHostPostgresParity(sqlitePath, target)).toMatchObject({ ok: true, mismatches: [] });

    target.prepare("UPDATE items SET label = ? WHERE id = ?").run("Drifted", "one");
    const drift = verifySqliteHostPostgresParity(sqlitePath, target);
    expect(drift.ok).toBe(false);
    expect(drift.mismatches).toEqual(["table items: row content differs between SQLite and PostgreSQL"]);
    expect(() => migrateSqliteHostToPostgres({ sqlitePath, target })).toThrow(/verification failed/i);

    // Replace mode restores the source snapshot exactly.
    const restored = migrateSqliteHostToPostgres({ sqlitePath, target, mode: "replace" });
    expect(restored.verification.ok).toBe(true);
    expect(target.prepare("SELECT label FROM items WHERE id = ?").get("one")).toEqual({ label: "Original" });
  });
});
