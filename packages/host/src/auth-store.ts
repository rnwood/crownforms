import crypto from "node:crypto";
import type * as NodeSqlite from "node:sqlite";
import type { CrownFormsTheme } from "@crownforms/core";
import type {
  BuiltInTeamKey,
  FormCaptchaSettings,
  IdentityProviderRecord,
  IdentityProviderType,
  PermissionScopeType,
  PermissionSubjectType,
} from "./auth-types";

export interface AuthUserRow {
  id: string;
  providerId: string;
  providerSubject: string;
  email?: string;
  displayName: string;
  providerRoles: string[];
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
  disabled: boolean;
}

export interface TeamRow {
  id: string;
  name: string;
  description: string;
  builtIn: BuiltInTeamKey | null;
  implicitEnabled: boolean;
  implicitProviderIds: string[];
  implicitRoleClaim?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ContainerRow {
  id: string;
  name: string;
  description: string;
  themeId: string | null;
  themePlaceholders: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface GrantRow {
  id: string;
  scopeType: PermissionScopeType;
  scopeId: string;
  subjectType: PermissionSubjectType;
  subjectId: string;
  permission: string;
  createdAt: string;
}

export interface FormSettingsRow {
  formId: string;
  containerId: string | null;
  themeId: string | null;
  themePlaceholders: Record<string, string>;
  captcha: FormCaptchaSettings;
  updatedAt?: string;
}

export interface ThemeRow {
  id: string;
  name: string;
  description: string;
  theme: CrownFormsTheme;
  createdAt: string;
  updatedAt: string;
}

export interface AuthSessionRow {
  tokenHash: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
}

export interface LoginStateRow {
  state: string;
  providerId: string;
  nonce?: string;
  codeVerifier?: string;
  returnTo: string;
  createdAt: string;
  expiresAt: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS auth_users (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  provider_subject TEXT NOT NULL,
  email TEXT,
  display_name TEXT NOT NULL,
  provider_roles_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT,
  disabled INTEGER NOT NULL DEFAULT 0,
  UNIQUE (provider_id, provider_subject)
);

CREATE TABLE IF NOT EXISTS auth_teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  built_in TEXT,
  implicit_enabled INTEGER NOT NULL DEFAULT 0,
  implicit_provider_ids_json TEXT NOT NULL DEFAULT '[]',
  implicit_role_claim TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_team_members (
  team_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (team_id, user_id),
  FOREIGN KEY (team_id) REFERENCES auth_teams (id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES auth_users (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS auth_containers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  theme_id TEXT,
  theme_placeholders_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_themes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  config_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_grants (
  id TEXT PRIMARY KEY,
  scope_type TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  permission TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (scope_type, scope_id, subject_type, subject_id, permission)
);

CREATE TABLE IF NOT EXISTS auth_form_settings (
  form_id TEXT PRIMARY KEY,
  container_id TEXT,
  theme_id TEXT,
  theme_placeholders_json TEXT NOT NULL DEFAULT '{}',
  captcha_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (container_id) REFERENCES auth_containers (id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES auth_users (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS auth_providers (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  label TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  config_json TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_login_states (
  state TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  nonce TEXT,
  code_verifier TEXT,
  return_to TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_saml_replay (
  cache_key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
`;

interface UserDbRow {
  id: string;
  provider_id: string;
  provider_subject: string;
  email: string | null;
  display_name: string;
  provider_roles_json: string | null;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
  disabled: number;
}

interface TeamDbRow {
  id: string;
  name: string;
  description: string;
  built_in: string | null;
  implicit_enabled: number;
  implicit_provider_ids_json: string;
  implicit_role_claim: string | null;
  created_at: string;
  updated_at: string;
}

interface ContainerDbRow {
  id: string;
  name: string;
  description: string;
  theme_id: string | null;
  theme_placeholders_json: string | null;
  created_at: string;
  updated_at: string;
}

interface ThemeDbRow {
  id: string;
  name: string;
  description: string;
  config_json: string;
  created_at: string;
  updated_at: string;
}

interface GrantDbRow {
  id: string;
  scope_type: string;
  scope_id: string;
  subject_type: string;
  subject_id: string;
  permission: string;
  created_at: string;
}

interface FormSettingsDbRow {
  form_id: string;
  container_id: string | null;
  theme_id: string | null;
  theme_placeholders_json: string | null;
  captcha_json: string | null;
  updated_at: string;
}

interface ProviderDbRow {
  id: string;
  type: string;
  label: string;
  enabled: number;
  config_json: string;
  sort_order: number;
}

interface SessionDbRow {
  token_hash: string;
  user_id: string;
  created_at: string;
  expires_at: string;
}

interface LoginStateDbRow {
  state: string;
  provider_id: string;
  nonce: string | null;
  code_verifier: string | null;
  return_to: string;
  created_at: string;
  expires_at: string;
}

function parseStringArray(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function parsePlaceholderValues(value: string | null | undefined): Record<string, string> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const output: Record<string, string> = {};
    for (const [key, item] of Object.entries(parsed)) {
      if (typeof item === "string" && /^[a-zA-Z0-9_.-]+$/.test(key)) output[key] = item.slice(0, 500);
    }
    return output;
  } catch {
    return {};
  }
}

function parseCaptchaSettings(value: string | null | undefined): FormCaptchaSettings {
  if (!value) return { mode: "inherit", protect: [] };
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { mode: "inherit", protect: [] };
    const record = parsed as Record<string, unknown>;
    const mode = record.mode === "on" || record.mode === "off" || record.mode === "inherit" ? record.mode : "inherit";
    const protect: Array<"session" | "submit"> = [];
    if (Array.isArray(record.protect)) {
      for (const entry of record.protect) {
        if ((entry === "session" || entry === "submit") && !protect.includes(entry)) protect.push(entry);
      }
    }
    if (mode === "on") return { mode, protect: protect.length > 0 ? protect : ["session"] };
    return { mode, protect: [] };
  } catch {
    return { mode: "inherit", protect: [] };
  }
}

function normalisePlaceholderValues(value: Record<string, string> | undefined): Record<string, string> {
  const output: Record<string, string> = {};
  if (!value) return output;
  for (const [key, item] of Object.entries(value)) {
    const normalizedKey = key.trim();
    if (!/^[a-zA-Z0-9_.-]+$/.test(normalizedKey)) continue;
    if (typeof item !== "string") continue;
    output[normalizedKey] = item.slice(0, 500);
  }
  return output;
}

function toUser(row: UserDbRow): AuthUserRow {
  return {
    id: row.id,
    providerId: row.provider_id,
    providerSubject: row.provider_subject,
    ...(row.email !== null ? { email: row.email } : {}),
    displayName: row.display_name,
    providerRoles: parseStringArray(row.provider_roles_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.last_login_at !== null ? { lastLoginAt: row.last_login_at } : {}),
    disabled: row.disabled === 1,
  };
}

function toTeam(row: TeamDbRow): TeamRow {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    builtIn: (row.built_in as BuiltInTeamKey | null) ?? null,
    implicitEnabled: row.implicit_enabled === 1,
    implicitProviderIds: parseStringArray(row.implicit_provider_ids_json),
    ...(row.implicit_role_claim ? { implicitRoleClaim: row.implicit_role_claim } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toContainer(row: ContainerDbRow): ContainerRow {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    themeId: row.theme_id ?? null,
    themePlaceholders: parsePlaceholderValues(row.theme_placeholders_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toTheme(row: ThemeDbRow): ThemeRow {
  let parsed: Partial<CrownFormsTheme> = {};
  try {
    const raw = JSON.parse(row.config_json) as unknown;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) parsed = raw as Partial<CrownFormsTheme>;
  } catch {
    parsed = {};
  }
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    theme: {
      ...(parsed as CrownFormsTheme),
      id: row.id,
      name: row.name,
      description: row.description,
      builtIn: false,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toGrant(row: GrantDbRow): GrantRow {
  return {
    id: row.id,
    scopeType: row.scope_type as PermissionScopeType,
    scopeId: row.scope_id,
    subjectType: row.subject_type as PermissionSubjectType,
    subjectId: row.subject_id,
    permission: row.permission,
    createdAt: row.created_at,
  };
}

function toProvider(row: ProviderDbRow): IdentityProviderRecord {
  const config = JSON.parse(row.config_json) as Partial<IdentityProviderRecord>;
  return {
    id: row.id,
    type: row.type as IdentityProviderType,
    label: row.label,
    enabled: row.enabled === 1,
    sortOrder: row.sort_order,
    system: false,
    ...config,
  };
}

function toSession(row: SessionDbRow): AuthSessionRow {
  return {
    tokenHash: row.token_hash,
    userId: row.user_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

/**
 * SQLite-backed store for users, teams (including implicit IdP membership),
 * containers, scoped permission grants, identity providers, form access
 * settings and login sessions. Shares the default host's `node:sqlite`
 * connection.
 */
export class SqliteAuthStore {
  private readonly db: NodeSqlite.DatabaseSync;

  constructor(database: NodeSqlite.DatabaseSync) {
    this.db = database;
    this.db.exec(SCHEMA);
    this.ensureColumn("auth_users", "provider_roles_json", "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn("auth_containers", "theme_id", "TEXT");
    this.ensureColumn("auth_containers", "theme_placeholders_json", "TEXT NOT NULL DEFAULT '{}'");
    this.ensureColumn("auth_form_settings", "theme_id", "TEXT");
    this.ensureColumn("auth_form_settings", "theme_placeholders_json", "TEXT NOT NULL DEFAULT '{}'");
    this.ensureColumn("auth_form_settings", "captcha_json", "TEXT NOT NULL DEFAULT '{}'");
    // Roles and separate groups were replaced by one team model with built-in
    // teams and scoped grants.
    this.db.exec(`
      UPDATE auth_grants SET subject_type = 'team' WHERE subject_type = 'group';
      DELETE FROM auth_grants WHERE subject_type NOT IN ('user', 'team');
      DROP TABLE IF EXISTS auth_user_roles;
      DROP TABLE IF EXISTS auth_roles;
      DROP TABLE IF EXISTS auth_group_members;
      DROP TABLE IF EXISTS auth_groups;
    `);
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>;
    if (!columns.some((item) => item.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
    }
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // Preserve the original failure.
      }
      throw error;
    }
  }

  // ---- Users ----

  findUserByProvider(providerId: string, providerSubject: string): AuthUserRow | undefined {
    const row = this.db
      .prepare("SELECT * FROM auth_users WHERE provider_id = ? AND provider_subject = ?")
      .get(providerId, providerSubject) as UserDbRow | undefined;
    return row ? toUser(row) : undefined;
  }

  getUser(id: string): AuthUserRow | undefined {
    const row = this.db.prepare("SELECT * FROM auth_users WHERE id = ?").get(id) as UserDbRow | undefined;
    return row ? toUser(row) : undefined;
  }

  listUsers(): AuthUserRow[] {
    return (
      this.db.prepare("SELECT * FROM auth_users ORDER BY display_name COLLATE NOCASE, id").all() as unknown as UserDbRow[]
    ).map(toUser);
  }

  createUser(input: {
    providerId: string;
    providerSubject: string;
    displayName: string;
    email?: string;
    providerRoles?: string[];
    now: string;
  }): AuthUserRow {
    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO auth_users (id, provider_id, provider_subject, email, display_name, provider_roles_json, created_at, updated_at, last_login_at, disabled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0)`,
      )
      .run(
        id,
        input.providerId,
        input.providerSubject,
        input.email ?? null,
        input.displayName,
        JSON.stringify(input.providerRoles ?? []),
        input.now,
        input.now,
      );
    return this.getUser(id)!;
  }

  updateUser(
    id: string,
    patch: {
      displayName?: string;
      email?: string | null;
      providerRoles?: string[];
      lastLoginAt?: string;
      disabled?: boolean;
    },
    now: string,
  ): void {
    const current = this.getUser(id);
    if (!current) throw new Error(`User "${id}" was not found.`);
    this.db
      .prepare(
        `UPDATE auth_users
         SET display_name = ?, email = ?, provider_roles_json = ?, disabled = ?, last_login_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.displayName ?? current.displayName,
        patch.email !== undefined ? patch.email : current.email ?? null,
        JSON.stringify(patch.providerRoles ?? current.providerRoles),
        (patch.disabled ?? current.disabled) ? 1 : 0,
        patch.lastLoginAt ?? current.lastLoginAt ?? null,
        now,
        id,
      );
  }

  deleteUser(id: string): void {
    this.transaction(() => {
      this.db.prepare("DELETE FROM auth_grants WHERE subject_type = 'user' AND subject_id = ?").run(id);
      this.db.prepare("DELETE FROM auth_users WHERE id = ?").run(id);
    });
  }

  // ---- Teams ----

  listTeams(): TeamRow[] {
    return (
      this.db.prepare("SELECT * FROM auth_teams ORDER BY built_in IS NULL, name COLLATE NOCASE, id").all() as unknown as TeamDbRow[]
    ).map(toTeam);
  }

  getTeam(id: string): TeamRow | undefined {
    const row = this.db.prepare("SELECT * FROM auth_teams WHERE id = ?").get(id) as TeamDbRow | undefined;
    return row ? toTeam(row) : undefined;
  }

  ensureBuiltInTeams(
    seeds: ReadonlyArray<{ id: BuiltInTeamKey; name: string; description: string }>,
    now: string,
  ): void {
    for (const seed of seeds) {
      const existing = this.getTeam(seed.id);
      if (!existing) {
        this.db
          .prepare(
            `INSERT INTO auth_teams (id, name, description, built_in, implicit_enabled, implicit_provider_ids_json, implicit_role_claim, created_at, updated_at)
             VALUES (?, ?, ?, ?, 0, '[]', NULL, ?, ?)`,
          )
          .run(seed.id, seed.name, seed.description, seed.id, now, now);
      }
    }
  }

  createTeam(input: {
    id?: string;
    name: string;
    description: string;
    builtIn?: BuiltInTeamKey | null;
    implicitEnabled: boolean;
    implicitProviderIds: string[];
    implicitRoleClaim?: string;
    now: string;
  }): TeamRow {
    const id = input.id ?? crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO auth_teams (id, name, description, built_in, implicit_enabled, implicit_provider_ids_json, implicit_role_claim, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.description,
        input.builtIn ?? null,
        input.implicitEnabled ? 1 : 0,
        JSON.stringify(input.implicitProviderIds),
        input.implicitRoleClaim?.trim() || null,
        input.now,
        input.now,
      );
    return this.getTeam(id)!;
  }

  updateTeam(
    id: string,
    input: {
      name: string;
      description: string;
      implicitEnabled: boolean;
      implicitProviderIds: string[];
      implicitRoleClaim?: string;
      now: string;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE auth_teams
         SET name = ?, description = ?, implicit_enabled = ?, implicit_provider_ids_json = ?, implicit_role_claim = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.name,
        input.description,
        input.implicitEnabled ? 1 : 0,
        JSON.stringify(input.implicitProviderIds),
        input.implicitRoleClaim?.trim() || null,
        input.now,
        id,
      );
  }

  deleteTeam(id: string): void {
    this.transaction(() => {
      this.db.prepare("DELETE FROM auth_grants WHERE subject_type = 'team' AND subject_id = ?").run(id);
      this.db.prepare("DELETE FROM auth_teams WHERE id = ?").run(id);
    });
  }

  getTeamMemberIds(teamId: string): string[] {
    return (
      this.db
        .prepare("SELECT user_id FROM auth_team_members WHERE team_id = ? ORDER BY user_id")
        .all(teamId) as unknown as Array<{ user_id: string }>
    ).map((row) => row.user_id);
  }

  getUserTeamIds(userId: string): string[] {
    return (
      this.db
        .prepare("SELECT team_id FROM auth_team_members WHERE user_id = ? ORDER BY team_id")
        .all(userId) as unknown as Array<{ team_id: string }>
    ).map((row) => row.team_id);
  }

  setTeamMembers(teamId: string, userIds: string[]): void {
    this.transaction(() => {
      this.db.prepare("DELETE FROM auth_team_members WHERE team_id = ?").run(teamId);
      for (const userId of [...new Set(userIds)]) {
        this.db.prepare("INSERT OR IGNORE INTO auth_team_members (team_id, user_id) VALUES (?, ?)").run(teamId, userId);
      }
    });
  }

  addTeamMember(teamId: string, userId: string): void {
    this.db.prepare("INSERT OR IGNORE INTO auth_team_members (team_id, user_id) VALUES (?, ?)").run(teamId, userId);
  }

  removeTeamMember(teamId: string, userId: string): void {
    this.db.prepare("DELETE FROM auth_team_members WHERE team_id = ? AND user_id = ?").run(teamId, userId);
  }

  // ---- Containers ----

  listContainers(): ContainerRow[] {
    return (
      this.db.prepare("SELECT * FROM auth_containers ORDER BY name COLLATE NOCASE, id").all() as unknown as ContainerDbRow[]
    ).map(toContainer);
  }

  getContainer(id: string): ContainerRow | undefined {
    const row = this.db.prepare("SELECT * FROM auth_containers WHERE id = ?").get(id) as ContainerDbRow | undefined;
    return row ? toContainer(row) : undefined;
  }

  createContainer(input: {
    name: string;
    description: string;
    themeId?: string | null;
    themePlaceholders?: Record<string, string>;
    now: string;
  }): ContainerRow {
    const id = crypto.randomUUID();
    this.db
      .prepare(
        "INSERT INTO auth_containers (id, name, description, theme_id, theme_placeholders_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        input.name,
        input.description,
        input.themeId ?? null,
        JSON.stringify(normalisePlaceholderValues(input.themePlaceholders)),
        input.now,
        input.now,
      );
    return this.getContainer(id)!;
  }

  updateContainer(
    id: string,
    input: {
      name: string;
      description: string;
      themeId?: string | null;
      themePlaceholders?: Record<string, string>;
      now: string;
    },
  ): void {
    const current = this.getContainer(id);
    if (!current) throw new Error(`Container "${id}" was not found.`);
    this.db
      .prepare(
        "UPDATE auth_containers SET name = ?, description = ?, theme_id = ?, theme_placeholders_json = ?, updated_at = ? WHERE id = ?",
      )
      .run(
        input.name,
        input.description,
        input.themeId !== undefined ? input.themeId : current.themeId,
        JSON.stringify(
          input.themePlaceholders !== undefined ? normalisePlaceholderValues(input.themePlaceholders) : current.themePlaceholders,
        ),
        input.now,
        id,
      );
  }

  deleteContainer(id: string): void {
    this.transaction(() => {
      this.db.prepare("UPDATE auth_form_settings SET container_id = NULL WHERE container_id = ?").run(id);
      this.db.prepare("DELETE FROM auth_grants WHERE scope_type = 'container' AND scope_id = ?").run(id);
      this.db.prepare("DELETE FROM auth_containers WHERE id = ?").run(id);
    });
  }

  countFormsInContainer(containerId: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM auth_form_settings WHERE container_id = ?").get(containerId) as
      | { count: number }
      | undefined;
    return Number(row?.count ?? 0);
  }

  // ---- Permission grants ----

  listGrants(): GrantRow[] {
    return (this.db.prepare("SELECT * FROM auth_grants ORDER BY created_at, id").all() as unknown as GrantDbRow[]).map(toGrant);
  }

  listGrantsForScope(scopeType: PermissionScopeType, scopeId: string): GrantRow[] {
    return (
      this.db
        .prepare("SELECT * FROM auth_grants WHERE scope_type = ? AND scope_id = ? ORDER BY created_at, id")
        .all(scopeType, scopeId) as unknown as GrantDbRow[]
    ).map(toGrant);
  }

  getGrant(id: string): GrantRow | undefined {
    const row = this.db.prepare("SELECT * FROM auth_grants WHERE id = ?").get(id) as GrantDbRow | undefined;
    return row ? toGrant(row) : undefined;
  }

  addGrant(input: {
    scopeType: PermissionScopeType;
    scopeId: string;
    subjectType: PermissionSubjectType;
    subjectId: string;
    permission: string;
    now: string;
  }): GrantRow {
    const existing = this.db
      .prepare(
        "SELECT * FROM auth_grants WHERE scope_type = ? AND scope_id = ? AND subject_type = ? AND subject_id = ? AND permission = ?",
      )
      .get(input.scopeType, input.scopeId, input.subjectType, input.subjectId, input.permission) as GrantDbRow | undefined;
    if (existing) return toGrant(existing);
    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO auth_grants (id, scope_type, scope_id, subject_type, subject_id, permission, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.scopeType, input.scopeId, input.subjectType, input.subjectId, input.permission, input.now);
    return this.getGrant(id)!;
  }

  deleteGrant(id: string): boolean {
    const result = this.db.prepare("DELETE FROM auth_grants WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // ---- Themes ----

  listThemes(): ThemeRow[] {
    return (
      this.db.prepare("SELECT * FROM auth_themes ORDER BY created_at, id").all() as unknown as ThemeDbRow[]
    ).map(toTheme);
  }

  getTheme(id: string): ThemeRow | undefined {
    const row = this.db.prepare("SELECT * FROM auth_themes WHERE id = ?").get(id) as ThemeDbRow | undefined;
    return row ? toTheme(row) : undefined;
  }

  upsertTheme(theme: CrownFormsTheme, now: string): ThemeRow {
    const existing = this.getTheme(theme.id);
    const createdAt = existing?.createdAt ?? now;
    const stored: CrownFormsTheme = {
      ...theme,
      id: theme.id,
      name: theme.name,
      description: theme.description ?? "",
      builtIn: false,
      createdAt,
      updatedAt: now,
    };
    this.db
      .prepare(
        `INSERT INTO auth_themes (id, name, description, config_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           config_json = excluded.config_json,
           updated_at = excluded.updated_at`,
      )
      .run(theme.id, theme.name, theme.description ?? "", JSON.stringify(stored), createdAt, now);
    return this.getTheme(theme.id)!;
  }

  deleteTheme(id: string): boolean {
    return this.transaction(() => {
      const result = this.db.prepare("DELETE FROM auth_themes WHERE id = ?").run(id);
      if (Number(result.changes) > 0) {
        this.db.prepare("UPDATE auth_form_settings SET theme_id = NULL WHERE theme_id = ?").run(id);
        this.db.prepare("UPDATE auth_containers SET theme_id = NULL WHERE theme_id = ?").run(id);
        return true;
      }
      return false;
    });
  }

  // ---- Form access settings ----

  getFormSettings(formId: string): FormSettingsRow {
    const row = this.db.prepare("SELECT * FROM auth_form_settings WHERE form_id = ?").get(formId) as
      | FormSettingsDbRow
      | undefined;
    if (!row) return { formId, containerId: null, themeId: null, themePlaceholders: {}, captcha: { mode: "inherit", protect: [] } };
    return {
      formId: row.form_id,
      containerId: row.container_id,
      themeId: row.theme_id ?? null,
      themePlaceholders: parsePlaceholderValues(row.theme_placeholders_json),
      captcha: parseCaptchaSettings(row.captcha_json),
      updatedAt: row.updated_at,
    };
  }

  listFormSettings(): FormSettingsRow[] {
    return (this.db.prepare("SELECT * FROM auth_form_settings").all() as unknown as FormSettingsDbRow[]).map((row) => ({
      formId: row.form_id,
      containerId: row.container_id,
      themeId: row.theme_id ?? null,
      themePlaceholders: parsePlaceholderValues(row.theme_placeholders_json),
      captcha: parseCaptchaSettings(row.captcha_json),
      updatedAt: row.updated_at,
    }));
  }

  ensureFormSettings(formId: string, now: string): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO auth_form_settings (form_id, container_id, theme_id, theme_placeholders_json, captcha_json, updated_at)
         VALUES (?, NULL, NULL, '{}', '{}', ?)`,
      )
      .run(formId, now);
  }

  setFormSettings(
    formId: string,
    settings: {
      containerId: string | null;
      themeId?: string | null;
      themePlaceholders?: Record<string, string>;
      captcha?: FormCaptchaSettings;
      now: string;
    },
  ): void {
    const current = this.getFormSettings(formId);
    const themeId = settings.themeId !== undefined ? settings.themeId : current.themeId;
    const placeholders =
      settings.themePlaceholders !== undefined
        ? normalisePlaceholderValues(settings.themePlaceholders)
        : current.themePlaceholders;
    const captcha = settings.captcha !== undefined ? settings.captcha : current.captcha;
    this.db
      .prepare(
        `INSERT INTO auth_form_settings (form_id, container_id, theme_id, theme_placeholders_json, captcha_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(form_id) DO UPDATE SET
           container_id = excluded.container_id,
           theme_id = excluded.theme_id,
           theme_placeholders_json = excluded.theme_placeholders_json,
           captcha_json = excluded.captcha_json,
           updated_at = excluded.updated_at`,
      )
      .run(formId, settings.containerId, themeId, JSON.stringify(placeholders), JSON.stringify(captcha), settings.now);
  }

  // ---- Identity providers ----

  listProviders(): IdentityProviderRecord[] {
    return (
      this.db.prepare("SELECT * FROM auth_providers ORDER BY sort_order, label COLLATE NOCASE, id").all() as unknown as ProviderDbRow[]
    ).map(toProvider);
  }

  getProvider(id: string): IdentityProviderRecord | undefined {
    const row = this.db.prepare("SELECT * FROM auth_providers WHERE id = ?").get(id) as ProviderDbRow | undefined;
    return row ? toProvider(row) : undefined;
  }

  upsertProvider(record: IdentityProviderRecord, now: string): IdentityProviderRecord {
    const { id, type, label, enabled, sortOrder, system: _system, ...config } = record;
    this.db
      .prepare(
        `INSERT INTO auth_providers (id, type, label, enabled, config_json, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           type = excluded.type,
           label = excluded.label,
           enabled = excluded.enabled,
           config_json = excluded.config_json,
           sort_order = excluded.sort_order,
           updated_at = excluded.updated_at`,
      )
      .run(id, type, label, enabled ? 1 : 0, JSON.stringify(config), sortOrder, now, now);
    return this.getProvider(id)!;
  }

  deleteProvider(id: string): boolean {
    const result = this.db.prepare("DELETE FROM auth_providers WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // ---- Login sessions ----

  createSession(input: { tokenHash: string; userId: string; createdAt: string; expiresAt: string }): void {
    this.db
      .prepare("INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(input.tokenHash, input.userId, input.createdAt, input.expiresAt);
  }

  getSession(tokenHash: string): AuthSessionRow | undefined {
    const row = this.db.prepare("SELECT * FROM auth_sessions WHERE token_hash = ?").get(tokenHash) as
      | SessionDbRow
      | undefined;
    return row ? toSession(row) : undefined;
  }

  deleteSession(tokenHash: string): void {
    this.db.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").run(tokenHash);
  }

  deleteSessionsForUser(userId: string): number {
    const result = this.db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(userId);
    return Number(result.changes);
  }

  deleteExpiredSessions(now: string): number {
    const result = this.db.prepare("DELETE FROM auth_sessions WHERE expires_at <= ?").run(now);
    return Number(result.changes);
  }

  // ---- OIDC login state ----

  createLoginState(record: LoginStateRow): void {
    this.db
      .prepare(
        `INSERT INTO auth_login_states (state, provider_id, nonce, code_verifier, return_to, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.state,
        record.providerId,
        record.nonce ?? null,
        record.codeVerifier ?? null,
        record.returnTo,
        record.createdAt,
        record.expiresAt,
      );
  }

  consumeLoginState(state: string): LoginStateRow | undefined {
    return this.transaction(() => {
      const row = this.db.prepare("SELECT * FROM auth_login_states WHERE state = ?").get(state) as
        | LoginStateDbRow
        | undefined;
      if (!row) return undefined;
      this.db.prepare("DELETE FROM auth_login_states WHERE state = ?").run(state);
      return {
        state: row.state,
        providerId: row.provider_id,
        ...(row.nonce !== null ? { nonce: row.nonce } : {}),
        ...(row.code_verifier !== null ? { codeVerifier: row.code_verifier } : {}),
        returnTo: row.return_to,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
      };
    });
  }

  deleteExpiredLoginStates(now: string): number {
    const result = this.db.prepare("DELETE FROM auth_login_states WHERE expires_at <= ?").run(now);
    return Number(result.changes);
  }

  // ---- SAML assertion replay protection (atomic, durable across restarts/processes) ----

  claimSamlReplay(cacheKey: string, value: string, expiresAtMs: number): boolean {
    const nowMs = Date.now();
    this.db.prepare("DELETE FROM auth_saml_replay WHERE expires_at <= ?").run(nowMs);
    const result = this.db
      .prepare("INSERT OR IGNORE INTO auth_saml_replay (cache_key, value, expires_at) VALUES (?, ?, ?)")
      .run(cacheKey, value, expiresAtMs);
    return Number(result.changes) > 0;
  }

  deleteExpiredSamlReplay(nowMs: number): number {
    const result = this.db.prepare("DELETE FROM auth_saml_replay WHERE expires_at <= ?").run(nowMs);
    return Number(result.changes);
  }
}
