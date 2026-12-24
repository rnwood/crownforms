import crypto from "node:crypto";
import type { AuthService } from "./auth-service";
import type { SqliteAuthStore } from "./auth-store";
import type { AdminTeam, AdminUserDetail } from "./auth-types";
import { AuthServiceError } from "./auth-service";

interface MinimalDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

export interface ScimOptions {
  enabled?: boolean;
  /** Bearer token required in `Authorization: Bearer <token>`. */
  bearerToken?: string;
  /** Maximum page size for SCIM list endpoints (default 200). */
  maxResults?: number;
  /** Physically delete users on DELETE /Users/:id. Default false (soft-deactivate: active=false). */
  allowUserDelete?: boolean;
  /** Allow DELETE /Groups/:id to delete custom teams. Default true. */
  allowGroupDelete?: boolean;
}

export interface ScimAuditEvent {
  actorId?: string;
  method?: string;
  path?: string;
  target?: string;
  status?: number;
  metadata?: Record<string, unknown>;
}

export interface ScimHandlerDeps {
  auth: AuthService;
  authStore: SqliteAuthStore;
  database: unknown;
  now: () => Date;
  basePath: string;
  audit?: (action: string, event: ScimAuditEvent) => void;
  logger?: Pick<Console, "error">;
}

export interface ScimHandler {
  fetch(request: Request, relativePath: string): Promise<Response>;
}

interface ScimUserMapping {
  userId: string;
  userName: string;
  externalId?: string;
  createdAt: string;
  updatedAt: string;
}

interface ScimGroupMapping {
  teamId: string;
  externalId?: string;
  createdAt: string;
  updatedAt: string;
}

const SCHEMA_USER = "urn:ietf:params:scim:schemas:core:2.0:User";
const SCHEMA_GROUP = "urn:ietf:params:scim:schemas:core:2.0:Group";
const SCHEMA_LIST = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
const SCHEMA_ERROR = "urn:ietf:params:scim:api:messages:2.0:Error";
const SCHEMA_PATCH = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
const SCHEMA_CONFIG = "urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig";
const SCHEMA_RESOURCE_TYPE = "urn:ietf:params:scim:schemas:core:2.0:ResourceType";
const SCHEMA_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Schema";
const SCIM_BASE = "/scim/v2";

class ScimError extends Error {
  constructor(
    readonly status: number,
    readonly scimType: string | undefined,
    message: string,
  ) {
    super(message);
    this.name = "ScimError";
  }
}

function scimJson(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/scim+json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

function scimErrorBody(status: number, detail: string, scimType?: string): Record<string, unknown> {
  return {
    schemas: [SCHEMA_ERROR],
    status: String(status),
    ...(scimType ? { scimType } : {}),
    detail,
  };
}

function errorResponse(error: ScimError): Response {
  return scimJson(scimErrorBody(error.status, error.message, error.scimType), error.status);
}

async function readJson(request: Request, maxBytes = 128 * 1024): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new ScimError(413, undefined, "The request body is too large.");
  }
  if (text.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new ScimError(400, "invalidSyntax", "The request body must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ScimError(400, "invalidSyntax", "The request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function boolValue(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
  }
  return fallback;
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new ScimError(400, "invalidValue", "Invalid identifier encoding.");
  }
}

function extractEmail(body: Record<string, unknown>, fallback?: string): string | undefined {
  const emails = body.emails;
  if (Array.isArray(emails)) {
    const entries = emails.filter((entry): entry is Record<string, unknown> => Boolean(record(entry)));
    const primary = entries.find((entry) => boolValue(entry.primary, false)) ?? entries[0];
    const value = asString(primary?.value)?.trim();
    if (value) return value;
  } else if (typeof emails === "string" && emails.trim()) {
    return emails.trim();
  }
  return fallback;
}

function extractDisplayName(body: Record<string, unknown>, fallback: string): string {
  const direct = asString(body.displayName)?.trim();
  if (direct) return direct;
  const name = record(body.name);
  const formatted = asString(name?.formatted)?.trim();
  if (formatted) return formatted;
  const given = asString(name?.givenName)?.trim() ?? "";
  const family = asString(name?.familyName)?.trim() ?? "";
  const combined = [given, family].filter(Boolean).join(" ");
  return combined || fallback;
}

function validateEmail(email: string | undefined): void {
  if (email !== undefined && email !== "" && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320)) {
    throw new ScimError(400, "invalidValue", "emails.value must be a valid email address.");
  }
}

function parseEqFilter(filter: string | null, allowed: string[]): { attr: string; value: string | boolean } | undefined {
  if (!filter || filter.trim() === "") return undefined;
  const quoted = /^\s*([A-Za-z][A-Za-z0-9_.]*)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i.exec(filter);
  if (quoted && allowed.includes(quoted[1]!)) {
    return { attr: quoted[1]!, value: quoted[2]!.replace(/\\"/g, '"').replace(/\\\\/g, "\\") };
  }
  const boolean = /^\s*([A-Za-z][A-Za-z0-9_.]*)\s+eq\s+(true|false)\s*$/i.exec(filter);
  if (boolean && allowed.includes(boolean[1]!)) {
    return { attr: boolean[1]!, value: boolean[2]!.toLowerCase() === "true" };
  }
  throw new ScimError(400, "invalidFilter", "Unsupported or invalid SCIM filter.");
}

function parsePaging(url: URL, maxResults: number): { startIndex: number; count: number } {
  const startRaw = url.searchParams.get("startIndex");
  const countRaw = url.searchParams.get("count");
  const startIndex = startRaw === null ? 1 : Number(startRaw);
  const count = countRaw === null ? 50 : Number(countRaw);
  if (!Number.isInteger(startIndex) || startIndex < 1) throw new ScimError(400, "invalidValue", "startIndex must be an integer >= 1.");
  if (!Number.isInteger(count) || count < 0) throw new ScimError(400, "invalidValue", "count must be an integer >= 0.");
  return { startIndex, count: Math.min(count, maxResults) };
}

function memberValues(value: unknown): string[] {
  if (typeof value === "string" && value.trim()) return [value.trim()];
  if (Array.isArray(value)) {
    const ids: string[] = [];
    for (const item of value) {
      if (typeof item === "string" && item.trim()) ids.push(item.trim());
      else {
        const entry = record(item);
        const id = asString(entry?.value)?.trim();
        if (id) ids.push(id);
      }
    }
    return [...new Set(ids)];
  }
  if (record(value)) {
    const id = asString((value as Record<string, unknown>).value)?.trim();
    if (id) return [id];
  }
  return [];
}

/** SQLite mappings between SCIM resources and local auth users/custom teams. */
class ScimMappingStore {
  constructor(private readonly db: MinimalDb) {
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS scim_users (
          user_id TEXT PRIMARY KEY,
          user_name TEXT NOT NULL UNIQUE,
          external_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`,
      )
      .run();
    this.db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS scim_users_external_id ON scim_users (external_id) WHERE external_id IS NOT NULL").run();
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS scim_groups (
          team_id TEXT PRIMARY KEY,
          external_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )`,
      )
      .run();
    this.db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS scim_groups_external_id ON scim_groups (external_id) WHERE external_id IS NOT NULL").run();
  }

  getUserByUserId(userId: string): ScimUserMapping | undefined {
    const row = this.db.prepare("SELECT * FROM scim_users WHERE user_id = ?").get(userId) as Record<string, unknown> | undefined;
    return row ? this.userFromRow(row) : undefined;
  }

  getUserByUserName(userName: string): ScimUserMapping | undefined {
    const row = this.db.prepare("SELECT * FROM scim_users WHERE lower(user_name) = lower(?)").get(userName) as Record<string, unknown> | undefined;
    return row ? this.userFromRow(row) : undefined;
  }

  getUserByExternalId(externalId: string): ScimUserMapping | undefined {
    const row = this.db.prepare("SELECT * FROM scim_users WHERE external_id = ?").get(externalId) as Record<string, unknown> | undefined;
    return row ? this.userFromRow(row) : undefined;
  }

  listUserMappings(): ScimUserMapping[] {
    const rows = this.db.prepare("SELECT * FROM scim_users").all() as unknown as Array<Record<string, unknown>>;
    return rows.map((row) => this.userFromRow(row));
  }

  createUserMapping(input: { userId: string; userName: string; externalId?: string; now: string }): ScimUserMapping {
    this.db
      .prepare("INSERT INTO scim_users (user_id, user_name, external_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(input.userId, input.userName, input.externalId ?? null, input.now, input.now);
    return this.getUserByUserId(input.userId)!;
  }

  updateUserMapping(userId: string, patch: { userName?: string; externalId?: string | null; now: string }): ScimUserMapping | undefined {
    const existing = this.getUserByUserId(userId);
    if (!existing) return undefined;
    this.db
      .prepare("UPDATE scim_users SET user_name = ?, external_id = ?, updated_at = ? WHERE user_id = ?")
      .run(
        patch.userName ?? existing.userName,
        patch.externalId === undefined ? (existing.externalId ?? null) : patch.externalId,
        patch.now,
        userId,
      );
    return this.getUserByUserId(userId);
  }

  deleteUserMapping(userId: string): void {
    this.db.prepare("DELETE FROM scim_users WHERE user_id = ?").run(userId);
  }

  getGroup(teamId: string): ScimGroupMapping | undefined {
    const row = this.db.prepare("SELECT * FROM scim_groups WHERE team_id = ?").get(teamId) as Record<string, unknown> | undefined;
    return row ? this.groupFromRow(row) : undefined;
  }

  getGroupByExternalId(externalId: string): ScimGroupMapping | undefined {
    const row = this.db.prepare("SELECT * FROM scim_groups WHERE external_id = ?").get(externalId) as Record<string, unknown> | undefined;
    return row ? this.groupFromRow(row) : undefined;
  }

  listGroupMappings(): ScimGroupMapping[] {
    const rows = this.db.prepare("SELECT * FROM scim_groups").all() as unknown as Array<Record<string, unknown>>;
    return rows.map((row) => this.groupFromRow(row));
  }

  createGroupMapping(input: { teamId: string; externalId?: string; now: string }): ScimGroupMapping {
    this.db
      .prepare("INSERT INTO scim_groups (team_id, external_id, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .run(input.teamId, input.externalId ?? null, input.now, input.now);
    return this.getGroup(input.teamId)!;
  }

  updateGroupMapping(teamId: string, patch: { externalId?: string | null; now: string }): ScimGroupMapping | undefined {
    const existing = this.getGroup(teamId);
    if (!existing) return undefined;
    this.db
      .prepare("UPDATE scim_groups SET external_id = ?, updated_at = ? WHERE team_id = ?")
      .run(patch.externalId === undefined ? (existing.externalId ?? null) : patch.externalId, patch.now, teamId);
    return this.getGroup(teamId);
  }

  deleteGroupMapping(teamId: string): void {
    this.db.prepare("DELETE FROM scim_groups WHERE team_id = ?").run(teamId);
  }

  private userFromRow(row: Record<string, unknown>): ScimUserMapping {
    return {
      userId: String(row.user_id),
      userName: String(row.user_name),
      ...(typeof row.external_id === "string" ? { externalId: row.external_id } : {}),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private groupFromRow(row: Record<string, unknown>): ScimGroupMapping {
    return {
      teamId: String(row.team_id),
      ...(typeof row.external_id === "string" ? { externalId: row.external_id } : {}),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }
}

/**
 * SCIM 2.0 provisioning handler (Users and Groups) for the default host.
 * - Bearer-token authenticated (`scim.bearerToken`); disabled unless configured.
 * - Users map to `auth_users` (providerId "scim") with a SCIM mapping table for
 *   userName/externalId; existing users with the same email are linked rather
 *   than duplicated.
 * - Groups map to custom auth teams (`auth_teams`) with SCIM externalId mapping;
 *   built-in teams are not exposed or editable.
 * - DELETE user soft-deactivates by default (active=false).
 */
export function createScimHandler(deps: ScimHandlerDeps, options: ScimOptions = {}): ScimHandler {
  const mappings = new ScimMappingStore(deps.database as MinimalDb);
  const maxResults = Math.max(1, Math.min(1000, Math.floor(options.maxResults ?? 200)));
  const bearerToken = options.bearerToken ?? "";

  const authorize = (request: Request): void => {
    const header = request.headers.get("authorization") ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    const token = match?.[1] ?? "";
    if (!bearerToken || token.length !== bearerToken.length) {
      throw new ScimError(401, undefined, "A valid SCIM bearer token is required.");
    }
    const left = Buffer.from(token);
    const right = Buffer.from(bearerToken);
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
      throw new ScimError(401, undefined, "A valid SCIM bearer token is required.");
    }
  };

  const audit = (
    action: string,
    request: Request,
    relativePath: string,
    details: ScimAuditEvent,
  ): void => {
    try {
      deps.audit?.(action, {
        actorId: "scim",
        method: request.method,
        path: `${deps.basePath}${relativePath}`,
        ...details,
      });
    } catch {
      // Audit failures never break SCIM provisioning.
    }
  };

  const userLocation = (id: string): string => `${deps.basePath}${SCIM_BASE}/Users/${encodeURIComponent(id)}`;
  const groupLocation = (id: string): string => `${deps.basePath}${SCIM_BASE}/Groups/${encodeURIComponent(id)}`;

  const teamNameMap = (): Map<string, string> =>
    new Map(deps.auth.listTeamsDetailed().filter((team) => !team.builtIn).map((team) => [team.id, team.name]));

  const toUserResource = (user: AdminUserDetail, mapping: ScimUserMapping): Record<string, unknown> => {
    const teamNames = teamNameMap();
    return {
      schemas: [SCHEMA_USER],
      id: user.id,
      ...(mapping.externalId ? { externalId: mapping.externalId } : {}),
      userName: mapping.userName,
      name: { formatted: user.displayName },
      displayName: user.displayName,
      ...(user.email ? { emails: [{ value: user.email, type: "work", primary: true }] } : {}),
      active: !user.disabled,
      ...(user.teams.some((teamId) => teamNames.has(teamId))
        ? {
            groups: user.teams
              .filter((teamId) => teamNames.has(teamId))
              .map((teamId) => ({
                value: teamId,
                display: teamNames.get(teamId) ?? teamId,
                $ref: groupLocation(teamId),
              })),
          }
        : {}),
      meta: {
        resourceType: "User",
        created: user.createdAt,
        lastModified: user.updatedAt,
        location: userLocation(user.id),
      },
    };
  };

  const toGroupResource = (team: AdminTeam, mapping: ScimGroupMapping | undefined): Record<string, unknown> => {
    const users = new Map(deps.auth.listUsersDetailed().map((user) => [user.id, user]));
    return {
      schemas: [SCHEMA_GROUP],
      id: team.id,
      ...(mapping?.externalId ? { externalId: mapping.externalId } : {}),
      displayName: team.name,
      members: team.memberIds
        .filter((id) => users.has(id))
        .map((id) => {
          const user = users.get(id)!;
          return { value: id, display: user.displayName, $ref: userLocation(id) };
        }),
      meta: {
        resourceType: "Group",
        created: team.createdAt,
        lastModified: team.updatedAt,
        location: groupLocation(team.id),
      },
    };
  };

  const findUser = (id: string): { user: AdminUserDetail; mapping: ScimUserMapping } | undefined => {
    const mapping = mappings.getUserByUserId(id);
    if (!mapping) return undefined;
    const user = deps.auth.listUsersDetailed().find((candidate) => candidate.id === id);
    return user ? { user, mapping } : undefined;
  };

  const findUserByScimId = (id: string): { user: AdminUserDetail; mapping: ScimUserMapping } => {
    const found = findUser(id);
    if (!found) throw new ScimError(404, undefined, "User not found.");
    return found;
  };

  const findGroup = (id: string): { team: AdminTeam; mapping?: ScimGroupMapping } | undefined => {
    const team = deps.auth.listTeamsDetailed().find((candidate) => candidate.id === id && !candidate.builtIn);
    return team ? { team, mapping: mappings.getGroup(team.id) } : undefined;
  };

  const requireGroup = (id: string): { team: AdminTeam; mapping?: ScimGroupMapping } => {
    const group = findGroup(id);
    if (!group) throw new ScimError(404, undefined, "Group not found.");
    return group;
  };

  const ensureUniqueUserFields = (userName: string, externalId: string | undefined, exceptUserId?: string): void => {
    const existingName = mappings.getUserByUserName(userName);
    if (existingName && existingName.userId !== exceptUserId) {
      throw new ScimError(409, "uniqueness", "A user with this userName already exists.");
    }
    if (externalId) {
      const existingExternal = mappings.getUserByExternalId(externalId);
      if (existingExternal && existingExternal.userId !== exceptUserId) {
        throw new ScimError(409, "uniqueness", "A user with this externalId already exists.");
      }
    }
  };

  const applyUserFields = (found: { user: AdminUserDetail; mapping: ScimUserMapping }, body: Record<string, unknown>, replace: boolean): void => {
    const now = deps.now().toISOString();
    const submittedUserName = replace ? asString(body.userName)?.trim() : asString(body.userName)?.trim();
    const userName = submittedUserName || found.mapping.userName;
    if (!userName || userName.length > 255) throw new ScimError(400, "invalidValue", "userName is required and must be at most 255 characters.");
    const externalId = replace
      ? (asString(body.externalId)?.trim() || undefined)
      : (asString(body.externalId)?.trim() ?? found.mapping.externalId);
    ensureUniqueUserFields(userName, externalId, found.user.id);
    const hasDisplayName = typeof body.displayName === "string" || record(body.name) !== undefined;
    const displayName = hasDisplayName ? extractDisplayName(body, found.user.displayName) : found.user.displayName;
    const email = replace ? extractEmail(body, undefined) : extractEmail(body, found.user.email);
    validateEmail(email);
    const active = body.active === undefined ? (replace ? true : !found.user.disabled) : boolValue(body.active, !found.user.disabled);
    deps.auth.updateUser(found.user.id, {
      displayName: displayName.slice(0, 120),
      email: email?.toLowerCase() ?? null,
      disabled: !active,
    });
    mappings.updateUserMapping(found.user.id, { userName, externalId: externalId ?? null, now });
  };

  const patchUser = (found: { user: AdminUserDetail; mapping: ScimUserMapping }, body: Record<string, unknown>): void => {
    const rawOps = Array.isArray(body.Operations) ? body.Operations : Array.isArray(body.operations) ? body.operations : null;
    if (!rawOps || rawOps.length === 0) throw new ScimError(400, "invalidValue", "PATCH body requires a non-empty Operations array.");
    const ops: Array<{ op: string; path?: string; value?: unknown }> = [];
    for (const raw of rawOps) {
      const entry = record(raw);
      if (!entry) throw new ScimError(400, "invalidValue", "Each PATCH operation must be an object.");
      const op = (asString(entry.op) ?? "").toLowerCase();
      if (!["add", "replace", "remove"].includes(op)) throw new ScimError(400, "invalidValue", `Unsupported PATCH op "${op}".`);
      ops.push({
        op,
        ...(typeof entry.path === "string" && entry.path.trim() !== "" ? { path: entry.path.trim() } : {}),
        ...(entry.value !== undefined ? { value: entry.value } : {}),
      });
    }
    const now = deps.now().toISOString();
    let displayName = found.user.displayName;
    let email: string | undefined = found.user.email;
    let active = !found.user.disabled;
    let userName = found.mapping.userName;
    let externalId: string | undefined = found.mapping.externalId;
    let nameParts: { givenName: string; familyName: string } | undefined;

    const splitName = (): { givenName: string; familyName: string } => {
      if (nameParts) return nameParts;
      const parts = displayName.trim().split(/\s+/).filter(Boolean);
      nameParts = parts.length <= 1 ? { givenName: parts[0] ?? "", familyName: "" } : { givenName: parts[0]!, familyName: parts.slice(1).join(" ") };
      return nameParts;
    };
    const setDisplayName = (value: string): void => {
      const trimmed = value.trim();
      if (!trimmed) throw new ScimError(400, "invalidValue", "displayName cannot be empty.");
      displayName = trimmed;
    };
    const applyAttribute = (key: string, value: unknown, op: string): void => {
      const attr = key.toLowerCase();
      if (attr === "displayname") {
        if (op === "remove") return;
        if (typeof value !== "string") throw new ScimError(400, "invalidValue", "displayName must be a string.");
        setDisplayName(value);
      } else if (attr === "active") {
        active = op === "remove" ? false : boolValue(value, active);
      } else if (attr === "username") {
        if (typeof value !== "string" || value.trim() === "") throw new ScimError(400, "invalidValue", "userName must be a non-empty string.");
        userName = value.trim();
      } else if (attr === "externalid") {
        externalId = op === "remove" ? undefined : asString(value)?.trim() || undefined;
      } else if (attr === "emails") {
        if (op === "remove") email = undefined;
        else if (typeof value === "string") email = value.trim();
        else {
          const extracted = extractEmail({ emails: value }, undefined);
          if (!extracted) throw new ScimError(400, "invalidValue", "emails value must contain an email address.");
          email = extracted;
        }
      } else if (attr === "name") {
        const name = record(value);
        if (op !== "remove" && name) {
          if (typeof name.formatted === "string" && name.formatted.trim()) setDisplayName(name.formatted);
          else {
            const parts = splitName();
            if (typeof name.givenName === "string") parts.givenName = name.givenName.trim();
            if (typeof name.familyName === "string") parts.familyName = name.familyName.trim();
            nameParts = parts;
            setDisplayName([parts.givenName, parts.familyName].filter(Boolean).join(" ") || displayName);
          }
        }
      } else if (attr === "name.formatted") {
        if (op !== "remove" && typeof value === "string") setDisplayName(value);
      } else if (attr === "name.givenname") {
        const parts = splitName();
        parts.givenName = op === "remove" ? "" : String(value ?? "").trim();
        nameParts = parts;
        setDisplayName([parts.givenName, parts.familyName].filter(Boolean).join(" ") || displayName);
      } else if (attr === "name.familyname") {
        const parts = splitName();
        parts.familyName = op === "remove" ? "" : String(value ?? "").trim();
        nameParts = parts;
        setDisplayName([parts.givenName, parts.familyName].filter(Boolean).join(" ") || displayName);
      } else {
        throw new ScimError(400, "invalidPath", `Unsupported User PATCH path "${key}".`);
      }
    };

    for (const op of ops) {
      const path = op.path ?? "";
      if (!path) {
        const value = record(op.value);
        if (!value) throw new ScimError(400, "invalidValue", "PATCH operations without a path require an object value.");
        for (const [key, entryValue] of Object.entries(value)) applyAttribute(key, entryValue, op.op);
        continue;
      }
      if (/^emails(\[.*\])?\.value$/i.test(path)) {
        if (op.op === "remove") email = undefined;
        else if (typeof op.value !== "string") throw new ScimError(400, "invalidValue", "emails[...].value must be a string.");
        else email = op.value.trim();
        continue;
      }
      if (/^members\[/i.test(path)) {
        throw new ScimError(400, "invalidPath", `Unsupported User PATCH path "${path}".`);
      }
      applyAttribute(path, op.value, op.op);
    }
    ensureUniqueUserFields(userName, externalId, found.user.id);
    validateEmail(email);
    deps.auth.updateUser(found.user.id, {
      displayName: displayName.slice(0, 120),
      email: email?.toLowerCase() ?? null,
      disabled: !active,
    });
    mappings.updateUserMapping(found.user.id, { userName, externalId: externalId ?? null, now });
  };

  const patchGroup = (group: { team: AdminTeam; mapping?: ScimGroupMapping }, body: Record<string, unknown>): void => {
    const rawOps = Array.isArray(body.Operations) ? body.Operations : Array.isArray(body.operations) ? body.operations : null;
    if (!rawOps || rawOps.length === 0) throw new ScimError(400, "invalidValue", "PATCH body requires a non-empty Operations array.");
    const now = deps.now().toISOString();
    let displayName = group.team.name;
    let externalId: string | undefined = group.mapping?.externalId;
    let memberIds = [...group.team.memberIds];
    const setMembers = (ids: string[]): void => {
      memberIds = [...new Set(ids)];
    };
    for (const raw of rawOps) {
      const entry = record(raw);
      if (!entry) throw new ScimError(400, "invalidValue", "Each PATCH operation must be an object.");
      const op = (asString(entry.op) ?? "").toLowerCase();
      if (!["add", "replace", "remove"].includes(op)) throw new ScimError(400, "invalidValue", `Unsupported PATCH op "${op}".`);
      const path = (asString(entry.path) ?? "").trim();
      const value = entry.value;
      const lower = path.toLowerCase();
      if (lower === "displayname" || lower === "") {
        if (lower === "") {
          const payload = record(value);
          if (!payload) throw new ScimError(400, "invalidValue", "PATCH operations without a path require an object value.");
          for (const [key, entryValue] of Object.entries(payload)) {
            const k = key.toLowerCase();
            if (k === "displayname") {
              if (typeof entryValue !== "string" || !entryValue.trim()) throw new ScimError(400, "invalidValue", "displayName must be a non-empty string.");
              displayName = entryValue.trim();
            } else if (k === "externalid") externalId = op === "remove" ? undefined : asString(entryValue)?.trim() || undefined;
            else if (k === "members") {
              if (op === "remove") setMembers(memberIds.filter((id) => !memberValues(entryValue).includes(id)));
              else setMembers(op === "add" ? [...memberIds, ...memberValues(entryValue)] : memberValues(entryValue));
            } else throw new ScimError(400, "invalidPath", `Unsupported Group PATCH path "${key}".`);
          }
          continue;
        }
        if (op === "remove") throw new ScimError(400, "invalidValue", "Group displayName cannot be removed.");
        if (typeof value !== "string" || !value.trim()) throw new ScimError(400, "invalidValue", "displayName must be a non-empty string.");
        displayName = value.trim();
      } else if (lower === "externalid") {
        externalId = op === "remove" ? undefined : asString(value)?.trim() || undefined;
      } else if (lower === "members") {
        if (op === "replace") setMembers(memberValues(value));
        else if (op === "add") setMembers([...memberIds, ...memberValues(value)]);
        else setMembers(memberIds.filter((id) => !memberValues(value).includes(id)));
      } else {
        const memberMatch = /^members\[value\s+eq\s+"((?:[^"\\]|\\.)*)"\]$/i.exec(path);
        if (memberMatch) {
          const targetId = memberMatch[1]!.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
          if (op === "remove") setMembers(memberIds.filter((id) => id !== targetId));
          else setMembers(op === "add" ? [...memberIds, targetId] : [targetId]);
        } else if (/^members\[/i.test(path)) {
          throw new ScimError(400, "invalidPath", `Unsupported Group PATCH path "${path}".`);
        } else {
          throw new ScimError(400, "invalidPath", `Unsupported Group PATCH path "${path}".`);
        }
      }
    }
    if (externalId) {
      const existing = mappings.getGroupByExternalId(externalId);
      if (existing && existing.teamId !== group.team.id) throw new ScimError(409, "uniqueness", "A group with this externalId already exists.");
    }
    try {
      deps.auth.upsertTeam({ id: group.team.id, name: displayName, memberIds, description: group.team.description });
    } catch (error) {
      throw mapAuthError(error);
    }
    if (group.mapping) mappings.updateGroupMapping(group.team.id, { externalId: externalId ?? null, now });
    else mappings.createGroupMapping({ teamId: group.team.id, ...(externalId ? { externalId } : {}), now });
  };

  const mapAuthError = (error: unknown): ScimError => {
    if (error instanceof AuthServiceError) {
      if (error.status === 404) return new ScimError(404, undefined, error.message);
      if (error.code === "invalid_member") return new ScimError(400, "invalidValue", error.message);
      if (error.code === "invalid_team" || error.code === "invalid_team_id" || error.code === "invalid_member") {
        return new ScimError(400, "invalidValue", error.message);
      }
      if (error.status === 400) return new ScimError(400, "invalidValue", error.message);
    }
    return new ScimError(400, "invalidValue", error instanceof Error ? error.message : String(error));
  };

  const handleUsers = async (request: Request, url: URL, method: string, segments: string[]): Promise<Response> => {
    const relativePath = `${SCIM_BASE}/Users${segments.length > 0 ? `/${segments.join("/")}` : ""}`;
    if (segments.length === 0) {
      if (method === "GET") {
        const filter = parseEqFilter(url.searchParams.get("filter"), ["userName", "externalId", "id", "active"]);
        const { startIndex, count } = parsePaging(url, maxResults);
        const allUsers = new Map(deps.auth.listUsersDetailed().map((user) => [user.id, user]));
        let resources = mappings
          .listUserMappings()
          .map((mapping) => ({ mapping, user: allUsers.get(mapping.userId) }))
          .filter((entry): entry is { mapping: ScimUserMapping; user: AdminUserDetail } => Boolean(entry.user))
          .map(({ mapping, user }) => ({ mapping, user, resource: toUserResource(user, mapping) }));
        if (filter) {
          resources = resources.filter(({ mapping, user }) => {
            if (filter.attr.toLowerCase() === "username") return mapping.userName.toLowerCase() === String(filter.value).toLowerCase();
            if (filter.attr.toLowerCase() === "externalid") return (mapping.externalId ?? "").toLowerCase() === String(filter.value).toLowerCase();
            if (filter.attr.toLowerCase() === "id") return user.id === String(filter.value);
            if (filter.attr.toLowerCase() === "active") return !user.disabled === Boolean(filter.value);
            return false;
          });
        }
        const sorted = resources.sort((a, b) => a.user.displayName.localeCompare(b.user.displayName) || a.user.id.localeCompare(b.user.id));
        const page = sorted.slice(startIndex - 1, startIndex - 1 + count).map((entry) => entry.resource);
        return scimJson({
          schemas: [SCHEMA_LIST],
          totalResults: sorted.length,
          startIndex,
          itemsPerPage: page.length,
          Resources: page,
        });
      }
      if (method === "POST") {
        const body = await readJson(request);
        const userName = asString(body.userName)?.trim();
        if (!userName || userName.length > 255) throw new ScimError(400, "invalidValue", "userName is required and must be at most 255 characters.");
        if (userName.includes(" ")) throw new ScimError(400, "invalidValue", "userName must not contain spaces.");
        const externalId = asString(body.externalId)?.trim() || undefined;
        ensureUniqueUserFields(userName, externalId);
        const email = extractEmail(body, undefined)?.toLowerCase();
        validateEmail(email);
        const displayName = extractDisplayName(body, userName).slice(0, 120);
        const active = body.active === undefined ? true : boolValue(body.active, true);
        const now = deps.now().toISOString();
        // Link an existing federated user when the email matches and no SCIM mapping exists yet.
        const existingByEmail = email
          ? deps.auth.listUsersDetailed().find((candidate) => candidate.email?.toLowerCase() === email && !mappings.getUserByUserId(candidate.id))
          : undefined;
        if (existingByEmail) {
          deps.auth.updateUser(existingByEmail.id, { displayName, email, disabled: !active });
          const mapping = mappings.createUserMapping({ userId: existingByEmail.id, userName, ...(externalId ? { externalId } : {}), now });
          const updated = deps.auth.listUsersDetailed().find((candidate) => candidate.id === existingByEmail.id)!;
          audit("scim.user.linked", request, relativePath, { status: 201, target: updated.id, metadata: { userName, externalId } });
          return scimJson(toUserResource(updated, mapping), 201, { location: userLocation(updated.id) });
        }
        let created;
        try {
          created = deps.authStore.createUser({
            providerId: "scim",
            providerSubject: externalId || userName,
            displayName,
            ...(email ? { email } : {}),
            now,
          });
        } catch {
          throw new ScimError(409, "uniqueness", "A user with this userName or externalId already exists.");
        }
        if (!active) deps.auth.updateUser(created.id, { disabled: true });
        const mapping = mappings.createUserMapping({ userId: created.id, userName, ...(externalId ? { externalId } : {}), now });
        const user = deps.auth.listUsersDetailed().find((candidate) => candidate.id === created.id)!;
        audit("scim.user.create", request, relativePath, { status: 201, target: user.id, metadata: { userName, externalId, active } });
        return scimJson(toUserResource(user, mapping), 201, { location: userLocation(user.id) });
      }
      throw new ScimError(405, undefined, "Method not allowed.");
    }
    const id = decodeSegment(segments[0]!);
    if (segments.length > 1) throw new ScimError(404, undefined, "SCIM endpoint not found.");
    if (method === "GET") {
      const found = findUserByScimId(id);
      return scimJson(toUserResource(found.user, found.mapping));
    }
    if (method === "PUT") {
      const found = findUserByScimId(id);
      const body = await readJson(request);
      applyUserFields(found, body, true);
      const updated = findUserByScimId(id);
      audit("scim.user.replace", request, relativePath, { status: 200, target: id, metadata: { userName: updated.mapping.userName, active: !updated.user.disabled } });
      return scimJson(toUserResource(updated.user, updated.mapping));
    }
    if (method === "PATCH") {
      const found = findUserByScimId(id);
      const body = await readJson(request);
      patchUser(found, body);
      const updated = findUserByScimId(id);
      audit("scim.user.update", request, relativePath, { status: 200, target: id, metadata: { userName: updated.mapping.userName, active: !updated.user.disabled } });
      return scimJson(toUserResource(updated.user, updated.mapping));
    }
    if (method === "DELETE") {
      const found = findUserByScimId(id);
      if (options.allowUserDelete === true) {
        deps.authStore.deleteUser(found.user.id);
        mappings.deleteUserMapping(found.user.id);
      } else {
        // SCIM provisioning commonly deprovisions by DELETE; keep the record but deactivate it.
        deps.auth.updateUser(found.user.id, { disabled: true });
      }
      audit("scim.user.delete", request, relativePath, { status: 204, target: id, metadata: { hardDelete: options.allowUserDelete === true } });
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    }
    throw new ScimError(405, undefined, "Method not allowed.");
  };

  const handleGroups = async (request: Request, url: URL, method: string, segments: string[]): Promise<Response> => {
    const relativePath = `${SCIM_BASE}/Groups${segments.length > 0 ? `/${segments.join("/")}` : ""}`;
    if (segments.length === 0) {
      if (method === "GET") {
        const filter = parseEqFilter(url.searchParams.get("filter"), ["displayName", "externalId", "id"]);
        const { startIndex, count } = parsePaging(url, maxResults);
        const groupMappings = new Map(mappings.listGroupMappings().map((mapping) => [mapping.teamId, mapping]));
        let teams = deps.auth.listTeamsDetailed().filter((team) => !team.builtIn).map((team) => ({ team, mapping: groupMappings.get(team.id) }));
        if (filter) {
          teams = teams.filter(({ team, mapping }) => {
            if (filter.attr.toLowerCase() === "displayname") return team.name.toLowerCase() === String(filter.value).toLowerCase();
            if (filter.attr.toLowerCase() === "externalid") return (mapping?.externalId ?? "").toLowerCase() === String(filter.value).toLowerCase();
            if (filter.attr.toLowerCase() === "id") return team.id === String(filter.value);
            return false;
          });
        }
        teams.sort((a, b) => a.team.name.localeCompare(b.team.name) || a.team.id.localeCompare(b.team.id));
        const page = teams.slice(startIndex - 1, startIndex - 1 + count).map(({ team, mapping }) => toGroupResource(team, mapping));
        return scimJson({
          schemas: [SCHEMA_LIST],
          totalResults: teams.length,
          startIndex,
          itemsPerPage: page.length,
          Resources: page,
        });
      }
      if (method === "POST") {
        const body = await readJson(request);
        const displayName = asString(body.displayName)?.trim();
        if (!displayName) throw new ScimError(400, "invalidValue", "displayName is required.");
        const externalId = asString(body.externalId)?.trim() || undefined;
        if (externalId && mappings.getGroupByExternalId(externalId)) {
          throw new ScimError(409, "uniqueness", "A group with this externalId already exists.");
        }
        const memberIds = memberValues(body.members);
        const existingIds = new Set(deps.auth.listTeamsDetailed().map((team) => team.id));
        let team: AdminTeam;
        try {
          // UpdsertTeam slugifies the name; check collisions before creating.
          const slug = displayName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "group";
          if (existingIds.has(slug)) throw new ScimError(409, "uniqueness", "A group with this displayName already exists.");
          if (memberIds.some((memberId) => !deps.auth.listUsersDetailed().some((user) => user.id === memberId))) {
            throw new ScimError(400, "invalidValue", "One or more members do not exist.");
          }
          team = deps.auth.upsertTeam({ name: displayName, memberIds });
        } catch (error) {
          if (error instanceof ScimError) throw error;
          throw mapAuthError(error);
        }
        const now = deps.now().toISOString();
        const mapping = mappings.createGroupMapping({ teamId: team.id, ...(externalId ? { externalId } : {}), now });
        audit("scim.group.create", request, relativePath, { status: 201, target: team.id, metadata: { displayName, externalId, memberCount: memberIds.length } });
        return scimJson(toGroupResource(team, mapping), 201, { location: groupLocation(team.id) });
      }
      throw new ScimError(405, undefined, "Method not allowed.");
    }
    const id = decodeSegment(segments[0]!);
    if (segments.length > 1) throw new ScimError(404, undefined, "SCIM endpoint not found.");
    if (method === "GET") {
      const group = requireGroup(id);
      return scimJson(toGroupResource(group.team, group.mapping));
    }
    if (method === "PUT") {
      const group = requireGroup(id);
      const body = await readJson(request);
      const displayName = asString(body.displayName)?.trim();
      if (!displayName) throw new ScimError(400, "invalidValue", "displayName is required.");
      const externalId = asString(body.externalId)?.trim() || undefined;
      if (externalId) {
        const existing = mappings.getGroupByExternalId(externalId);
        if (existing && existing.teamId !== id) throw new ScimError(409, "uniqueness", "A group with this externalId already exists.");
      }
      const memberIds = memberValues(body.members);
      if (memberIds.some((memberId) => !deps.auth.listUsersDetailed().some((user) => user.id === memberId))) {
        throw new ScimError(400, "invalidValue", "One or more members do not exist.");
      }
      let team: AdminTeam;
      try {
        team = deps.auth.upsertTeam({ id, name: displayName, memberIds, description: group.team.description });
      } catch (error) {
        throw mapAuthError(error);
      }
      const now = deps.now().toISOString();
      const mapping = group.mapping
        ? mappings.updateGroupMapping(id, { externalId: externalId ?? null, now })
        : mappings.createGroupMapping({ teamId: id, ...(externalId ? { externalId } : {}), now });
      audit("scim.group.replace", request, relativePath, { status: 200, target: id, metadata: { displayName, externalId, memberCount: memberIds.length } });
      return scimJson(toGroupResource(team, mapping));
    }
    if (method === "PATCH") {
      const group = requireGroup(id);
      const body = await readJson(request);
      patchGroup(group, body);
      const updated = requireGroup(id);
      audit("scim.group.update", request, relativePath, { status: 200, target: id, metadata: { displayName: updated.team.name, memberCount: updated.team.memberIds.length } });
      return scimJson(toGroupResource(updated.team, updated.mapping));
    }
    if (method === "DELETE") {
      if (options.allowGroupDelete === false) throw new ScimError(403, undefined, "Group deletion is disabled.");
      const group = requireGroup(id);
      try {
        deps.auth.deleteTeam(id);
      } catch (error) {
        throw mapAuthError(error);
      }
      mappings.deleteGroupMapping(id);
      audit("scim.group.delete", request, relativePath, { status: 204, target: id, metadata: { displayName: group.team.name } });
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    }
    throw new ScimError(405, undefined, "Method not allowed.");
  };

  const handleDiscovery = (request: Request, relativePath: string, method: string, path: string): Response => {
    if (method !== "GET") throw new ScimError(405, undefined, "Method not allowed.");
    if (path === "/ServiceProviderConfig") {
      return scimJson({
        schemas: [SCHEMA_CONFIG],
        documentationUri: "https://crownforms.example/docs/scim",
        patch: { supported: true },
        bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
        filter: { supported: true, maxResults },
        changePassword: { supported: false },
        sort: { supported: false },
        etag: { supported: false },
        authenticationSchemes: [
          { type: "oauthbearertoken", name: "Bearer token", description: "Static SCIM provisioning bearer token configured on the host." },
        ],
        meta: { resourceType: "ServiceProviderConfig", location: `${deps.basePath}${relativePath}` },
      });
    }
    if (path === "/ResourceTypes") {
      const types = [
        {
          schemas: [SCHEMA_RESOURCE_TYPE],
          id: "User",
          name: "User",
          endpoint: "/Users",
          description: "CrownForms auth user (SCIM-provisioned or linked by email)",
          schema: SCHEMA_USER,
          meta: { resourceType: "ResourceType", location: `${deps.basePath}${SCIM_BASE}/ResourceTypes/User` },
        },
        {
          schemas: [SCHEMA_RESOURCE_TYPE],
          id: "Group",
          name: "Group",
          endpoint: "/Groups",
          description: "CrownForms custom team",
          schema: SCHEMA_GROUP,
          meta: { resourceType: "ResourceType", location: `${deps.basePath}${SCIM_BASE}/ResourceTypes/Group` },
        },
      ];
      return scimJson({ schemas: [SCHEMA_LIST], totalResults: types.length, startIndex: 1, itemsPerPage: types.length, Resources: types });
    }
    if (path.startsWith("/ResourceTypes/")) {
      const id = path.slice("/ResourceTypes/".length);
      const found = id === "User" || id === "Group";
      if (!found) throw new ScimError(404, undefined, "Resource type not found.");
      return scimJson({
        schemas: [SCHEMA_RESOURCE_TYPE],
        id,
        name: id,
        endpoint: `/${id === "User" ? "Users" : "Groups"}`,
        description: id === "User" ? "CrownForms auth user" : "CrownForms custom team",
        schema: id === "User" ? SCHEMA_USER : SCHEMA_GROUP,
        meta: { resourceType: "ResourceType", location: `${deps.basePath}${relativePath}` },
      });
    }
    if (path === "/Schemas") {
      const schemas = [SCHEMA_USER, SCHEMA_GROUP].map((id) => ({
        id,
        name: id.endsWith(":User") ? "User" : "Group",
        description: id.endsWith(":User") ? "SCIM core User schema" : "SCIM core Group schema",
        attributes: [],
        meta: { resourceType: "Schema", location: `${deps.basePath}${SCIM_BASE}/Schemas/${encodeURIComponent(id)}` },
      }));
      return scimJson({ schemas: [SCHEMA_LIST], totalResults: schemas.length, startIndex: 1, itemsPerPage: schemas.length, Resources: schemas });
    }
    if (path.startsWith("/Schemas/")) {
      const id = decodeSegment(path.slice("/Schemas/".length));
      if (id !== SCHEMA_USER && id !== SCHEMA_GROUP) throw new ScimError(404, undefined, "Schema not found.");
      return scimJson({
        schemas: [SCHEMA_SCHEMA],
        id,
        name: id === SCHEMA_USER ? "User" : "Group",
        description: id === SCHEMA_USER ? "SCIM core User schema" : "SCIM core Group schema",
        attributes: [],
        meta: { resourceType: "Schema", location: `${deps.basePath}${relativePath}` },
      });
    }
    throw new ScimError(404, undefined, "SCIM endpoint not found.");
  };

  return {
    async fetch(request, relativePath) {
      let url: URL;
      try {
        url = new URL(request.url);
      } catch {
        return errorResponse(new ScimError(400, undefined, "Invalid request URL."));
      }
      const method = request.method.toUpperCase();
      try {
        authorize(request);
        let path = relativePath;
        if (path.startsWith(SCIM_BASE)) path = path.slice(SCIM_BASE.length) || "/";
        if (path.length > 1) path = path.replace(/\/+$/, "") || "/";
        const segments = path.split("/").filter(Boolean).map((segment) => decodeSegment(segment));
        if (segments.length === 0) {
          return scimJson({
            schemas: [SCHEMA_LIST],
            totalResults: 3,
            startIndex: 1,
            itemsPerPage: 3,
            Resources: [
              { id: "ServiceProviderConfig", name: "ServiceProviderConfig", endpoint: "/ServiceProviderConfig" },
              { id: "Users", name: "Users", endpoint: "/Users" },
              { id: "Groups", name: "Groups", endpoint: "/Groups" },
            ],
          });
        }
        const root = segments[0]!;
        if (root === "Users") return await handleUsers(request, url, method, segments.slice(1));
        if (root === "Groups") return await handleGroups(request, url, method, segments.slice(1));
        if (["ServiceProviderConfig", "ResourceTypes", "Schemas"].includes(root)) {
          return handleDiscovery(request, relativePath, method, path);
        }
        throw new ScimError(404, undefined, "SCIM endpoint not found.");
      } catch (error) {
        if (error instanceof ScimError) {
          if (error.status === 401) {
            return scimJson(scimErrorBody(401, error.message), 401, { "www-authenticate": 'Bearer realm="crownforms-scim"' });
          }
          return errorResponse(error);
        }
        deps.logger?.error?.("[crownforms] SCIM request failed", error);
        return errorResponse(new ScimError(500, undefined, "An unexpected SCIM server error occurred."));
      }
    },
  };
}
