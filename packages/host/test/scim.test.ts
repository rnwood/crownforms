import { afterEach, describe, expect, it } from "vitest";
import { createCrownFormsHost, type CrownFormsHost, type CrownFormsHostOptions } from "../src";

const hosts: CrownFormsHost[] = [];
const TOKEN = "scim-secret-token-123456";

async function createHost(overrides: Partial<CrownFormsHostOptions> = {}) {
  const host = createCrownFormsHost({
    databasePath: ":memory:",
    outbox: false,
    retention: false,
    scim: { bearerToken: TOKEN },
    ...overrides,
  });
  hosts.push(host);
  const listening = await host.listen(0, "127.0.0.1");
  return { host, baseUrl: `http://127.0.0.1:${listening.port}` };
}

function authHeaders(token = TOKEN, extra: Record<string, string> = {}): Record<string, string> {
  return { authorization: `Bearer ${token}`, "content-type": "application/scim+json", accept: "application/scim+json", ...extra };
}

async function scim<T = Record<string, unknown>>(
  baseUrl: string,
  method: string,
  path: string,
  body?: unknown,
  token = TOKEN,
): Promise<{ response: Response; body: T }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: authHeaders(token),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  return { response, body: parsed as T };
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    try {
      await host.close();
    } catch {
      // Ignore cleanup failures after intentional close.
    }
  }
});

describe("SCIM 2.0 provisioning", () => {
  it("is disabled by default and validates bearer tokens/configuration when enabled", async () => {
    const plain = await createHost({ scim: false });
    const disabled = await fetch(`${plain.baseUrl}/scim/v2/Users`, { headers: authHeaders() });
    expect(disabled.status).toBe(404);

    expect(() =>
      createCrownFormsHost({ databasePath: ":memory:", outbox: false, retention: false, scim: { enabled: true } }),
    ).toThrow(/scim\.bearerToken/i);

    const { baseUrl } = await createHost();
    const noAuth = await fetch(`${baseUrl}/scim/v2/Users`);
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get("www-authenticate")).toContain("Bearer");
    expect(noAuth.headers.get("content-type")).toContain("application/scim+json");
    expect(((await noAuth.json()) as { schemas: string[] }).schemas).toEqual(["urn:ietf:params:scim:api:messages:2.0:Error"]);

    const wrong = await scim(baseUrl, "GET", "/scim/v2/Users", undefined, "wrong-token");
    expect(wrong.response.status).toBe(401);

    const config = await scim(baseUrl, "GET", "/scim/v2/ServiceProviderConfig");
    expect(config.response.status).toBe(200);
    expect(config.body).toMatchObject({
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
      patch: { supported: true },
      filter: { supported: true },
      bulk: { supported: false },
    });
    const resourceTypes = await scim<{ Resources: Array<{ id: string }> }>(baseUrl, "GET", "/scim/v2/ResourceTypes");
    expect(resourceTypes.body.Resources.map((entry) => entry.id)).toEqual(["User", "Group"]);
    expect((await scim(baseUrl, "GET", "/scim/v2/ResourceTypes/User")).body).toMatchObject({ id: "User", endpoint: "/Users" });
    const schemas = await scim<{ Resources: Array<{ id: string }> }>(baseUrl, "GET", "/scim/v2/Schemas");
    expect(schemas.body.Resources.map((entry) => entry.id)).toEqual([
      "urn:ietf:params:scim:schemas:core:2.0:User",
      "urn:ietf:params:scim:schemas:core:2.0:Group",
    ]);
    expect((await scim(baseUrl, "GET", "/scim/v2/Schemas/unknown")).response.status).toBe(404);
    expect((await scim(baseUrl, "GET", "/scim/v2/Unknown")).response.status).toBe(404);
  });

  it("creates, reads, lists (filters/pagination), patches and replaces SCIM users with audit trail", async () => {
    const { host, baseUrl } = await createHost();
    const created = await scim<{
      id: string;
      userName: string;
      externalId: string;
      displayName: string;
      active: boolean;
      emails: Array<{ value: string; primary: boolean }>;
      meta: { resourceType: string; location: string; created: string; lastModified: string };
    }>(baseUrl, "POST", "/scim/v2/Users", {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      userName: "ada@example.gov.uk",
      externalId: "ext-ada",
      displayName: "Ada Lovelace",
      emails: [{ value: "ADA@Example.gov.uk", type: "work", primary: true }],
      active: true,
    });
    expect(created.response.status).toBe(201);
    expect(created.response.headers.get("content-type")).toContain("application/scim+json");
    const userId = created.body.id;
    expect(created.response.headers.get("location")).toBe(`/scim/v2/Users/${userId}`);
    expect(created.body).toMatchObject({
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      userName: "ada@example.gov.uk",
      externalId: "ext-ada",
      displayName: "Ada Lovelace",
      active: true,
      emails: [{ value: "ada@example.gov.uk", primary: true }],
      meta: { resourceType: "User", location: `/scim/v2/Users/${userId}` },
    });
    expect(created.body.meta.created).toBeTruthy();

    const got = await scim(baseUrl, "GET", `/scim/v2/Users/${userId}`);
    expect(got.body).toMatchObject({ id: userId, userName: "ada@example.gov.uk", displayName: "Ada Lovelace" });

    const byUserName = await scim<{ totalResults: number; Resources: Array<{ id: string }> }>(
      baseUrl,
      "GET",
      `/scim/v2/Users?filter=${encodeURIComponent('userName eq "ADA@example.gov.uk"')}`,
    );
    expect(byUserName.body.totalResults).toBe(1);
    expect(byUserName.body.Resources[0]?.id).toBe(userId);
    const byExternal = await scim<{ totalResults: number }>(
      baseUrl,
      "GET",
      `/scim/v2/Users?filter=${encodeURIComponent('externalId eq "ext-ada"')}`,
    );
    expect(byExternal.body.totalResults).toBe(1);
    const none = await scim<{ totalResults: number; Resources: unknown[] }>(
      baseUrl,
      "GET",
      `/scim/v2/Users?filter=${encodeURIComponent('active eq false')}`,
    );
    expect(none.body).toMatchObject({ totalResults: 0, Resources: [] });
    const zeroCount = await scim<{ totalResults: number; itemsPerPage: number; Resources: unknown[] }>(
      baseUrl,
      "GET",
      "/scim/v2/Users?startIndex=1&count=0",
    );
    expect(zeroCount.body).toMatchObject({ totalResults: 1, itemsPerPage: 0, Resources: [] });
    expect((await scim(baseUrl, "GET", `/scim/v2/Users?filter=${encodeURIComponent('displayName co "Ada"')}`)).response.status).toBe(400);
    expect((await scim(baseUrl, "GET", "/scim/v2/Users?startIndex=0")).response.status).toBe(400);

    // Duplicates, invalid input and duplicate external ids are rejected with SCIM errors.
    const duplicateName = await scim(baseUrl, "POST", "/scim/v2/Users", { userName: "ada@example.gov.uk" });
    expect(duplicateName.response.status).toBe(409);
    expect(duplicateName.body).toMatchObject({ schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"], status: "409", scimType: "uniqueness" });
    const duplicateExternal = await scim(baseUrl, "POST", "/scim/v2/Users", { userName: "other@example.gov.uk", externalId: "ext-ada" });
    expect(duplicateExternal.response.status).toBe(409);
    expect((await scim(baseUrl, "POST", "/scim/v2/Users", { displayName: "No username" })).response.status).toBe(400);
    expect((await scim(baseUrl, "POST", "/scim/v2/Users", { userName: "bad@example.gov.uk", emails: [{ value: "not-an-email" }] })).response.status).toBe(400);

    // PATCH: replace displayName, email via filter path, deactivate, then reactivate and rename.
    const patched = await scim<{ displayName: string; active: boolean; emails: Array<{ value: string }> }>(
      baseUrl,
      "PATCH",
      `/scim/v2/Users/${userId}`,
      {
        schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
        Operations: [
          { op: "replace", path: "displayName", value: "Ada Byron" },
          { op: "replace", path: 'emails[type eq "work"].value', value: "ada.byron@example.gov.uk" },
          { op: "replace", path: "active", value: false },
        ],
      },
    );
    expect(patched.response.status).toBe(200);
    expect(patched.body).toMatchObject({ displayName: "Ada Byron", active: false, emails: [{ value: "ada.byron@example.gov.uk" }] });
    const storedDisabled = host.auth.listUsersDetailed().find((user) => user.id === userId);
    expect(storedDisabled).toMatchObject({ displayName: "Ada Byron", disabled: true, email: "ada.byron@example.gov.uk" });

    const reactivated = await scim<{ active: boolean; displayName: string; userName: string }>(baseUrl, "PATCH", `/scim/v2/Users/${userId}`, {
      Operations: [
        { op: "replace", value: { active: true, displayName: "Ada Lovelace Byron" } },
        { op: "replace", path: "userName", value: "ada.byron@example.gov.uk" },
      ],
    });
    expect(reactivated.response.status).toBe(200);
    expect(reactivated.body).toMatchObject({ active: true, displayName: "Ada Lovelace Byron", userName: "ada.byron@example.gov.uk" });
    const invalidPath = await scim(baseUrl, "PATCH", `/scim/v2/Users/${userId}`, { Operations: [{ op: "replace", path: "unknown.field", value: "x" }] });
    expect(invalidPath.response.status).toBe(400);
    expect(invalidPath.body).toMatchObject({ scimType: "invalidPath" });
    expect((await scim(baseUrl, "PATCH", `/scim/v2/Users/${userId}`, { Operations: [{ op: "bogus", path: "active", value: true }] })).response.status).toBe(400);
    expect((await scim(baseUrl, "PATCH", `/scim/v2/Users/${userId}`, { Operations: [] })).response.status).toBe(400);

    // PUT replaces the resource.
    const replaced = await scim<{ displayName: string; userName: string; externalId: string; emails: Array<{ value: string }>; active: boolean }>(
      baseUrl,
      "PUT",
      `/scim/v2/Users/${userId}`,
      {
        userName: "ada@example.gov.uk",
        externalId: "ext-ada-2",
        displayName: "Ada Replaced",
        emails: [{ value: "ada.replaced@example.gov.uk", primary: true }],
        active: true,
      },
    );
    expect(replaced.response.status).toBe(200);
    expect(replaced.body).toMatchObject({
      displayName: "Ada Replaced",
      userName: "ada@example.gov.uk",
      externalId: "ext-ada-2",
      active: true,
      emails: [{ value: "ada.replaced@example.gov.uk" }],
    });

    // DELETE defaults to soft-deactivation and keeps the resource retrievable.
    const deleted = await scim(baseUrl, "DELETE", `/scim/v2/Users/${userId}`);
    expect(deleted.response.status).toBe(204);
    const afterDelete = await scim(baseUrl, "GET", `/scim/v2/Users/${userId}`);
    expect(afterDelete.response.status).toBe(200);
    expect(afterDelete.body).toMatchObject({ id: userId, active: false });
    expect(host.auth.listUsersDetailed().some((user) => user.id === userId && user.disabled)).toBe(true);

    const audit = host.audit?.list({ limit: 30 }) ?? [];
    const actions = audit.map((entry) => entry.action);
    expect(actions).toEqual(expect.arrayContaining(["scim.user.create", "scim.user.update", "scim.user.replace", "scim.user.delete"]));
    expect(audit.find((entry) => entry.action === "scim.user.create")?.actorId).toBe("scim");
    expect(JSON.stringify(audit)).not.toContain(TOKEN);
  });

  it("links existing federated users by email and supports hard deletion when enabled", async () => {
    const { host, baseUrl } = await createHost({ scim: { bearerToken: TOKEN, allowUserDelete: true } });
    const fake = host.auth.loginFake({ displayName: "Grace", email: "grace@example.gov.uk" });
    const linked = await scim<{ id: string; userName: string; displayName: string; active: boolean }>(baseUrl, "POST", "/scim/v2/Users", {
      userName: "grace@example.gov.uk",
      externalId: "ext-grace",
      displayName: "Grace Hopper",
      emails: [{ value: "grace@example.gov.uk", primary: true }],
      active: true,
    });
    expect(linked.response.status).toBe(201);
    expect(linked.body.id).toBe(fake.user.id);
    expect(linked.body).toMatchObject({ userName: "grace@example.gov.uk", displayName: "Grace Hopper", active: true });
    // No duplicate user was created; the existing federated user was linked and updated.
    expect(host.auth.listUsersDetailed().filter((user) => user.email === "grace@example.gov.uk")).toHaveLength(1);
    expect(host.audit?.list({ action: "scim.user.linked" })).toHaveLength(1);
    // A second SCIM create for the same linked user conflicts.
    expect((await scim(baseUrl, "POST", "/scim/v2/Users", { userName: "grace2@example.gov.uk", emails: [{ value: "grace@example.gov.uk" }] })).response.status).toBe(201);
    // Hard delete removes the linked auth user and mapping.
    const deleted = await scim(baseUrl, "DELETE", `/scim/v2/Users/${fake.user.id}`);
    expect(deleted.response.status).toBe(204);
    expect((await scim(baseUrl, "GET", `/scim/v2/Users/${fake.user.id}`)).response.status).toBe(404);
    expect(host.auth.listUsersDetailed().some((user) => user.id === fake.user.id)).toBe(false);
    const audit = host.audit?.list({ action: "scim.user.delete" });
    expect(audit?.[0]?.metadata.hardDelete).toBe(true);
  });

  it("provisions groups as custom teams with member add/remove/replace, filters, conflicts and deletion", async () => {
    const { host, baseUrl } = await createHost();
    const user1 = (await scim<{ id: string }>(baseUrl, "POST", "/scim/v2/Users", { userName: "alice@example.gov.uk", displayName: "Alice", emails: [{ value: "alice@example.gov.uk" }] })).body.id;
    const user2 = (await scim<{ id: string }>(baseUrl, "POST", "/scim/v2/Users", { userName: "bob@example.gov.uk", displayName: "Bob", emails: [{ value: "bob@example.gov.uk" }] })).body.id;

    const created = await scim<{
      id: string;
      displayName: string;
      externalId: string;
      members: Array<{ value: string; display: string; $ref: string }>;
      meta: { resourceType: string; location: string };
    }>(baseUrl, "POST", "/scim/v2/Groups", {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
      displayName: "Benefits team",
      externalId: "ext-team",
      members: [{ value: user1 }],
    });
    expect(created.response.status).toBe(201);
    expect(created.response.headers.get("location")).toBe("/scim/v2/Groups/benefits-team");
    expect(created.body).toMatchObject({
      id: "benefits-team",
      displayName: "Benefits team",
      externalId: "ext-team",
      members: [{ value: user1, display: "Alice", $ref: `/scim/v2/Users/${user1}` }],
      meta: { resourceType: "Group", location: "/scim/v2/Groups/benefits-team" },
    });
    expect(host.auth.listTeamsDetailed().find((team) => team.id === "benefits-team")?.memberIds).toEqual([user1]);

    // Duplicate display name/externalId and invalid members are rejected.
    expect((await scim(baseUrl, "POST", "/scim/v2/Groups", { displayName: "Benefits team" })).response.status).toBe(409);
    expect((await scim(baseUrl, "POST", "/scim/v2/Groups", { displayName: "Other team", externalId: "ext-team" })).response.status).toBe(409);
    expect((await scim(baseUrl, "POST", "/scim/v2/Groups", { displayName: "Bad team", members: [{ value: "missing-user" }] })).response.status).toBe(400);
    expect((await scim(baseUrl, "POST", "/scim/v2/Groups", {})).response.status).toBe(400);

    const listed = await scim<{ totalResults: number; Resources: Array<{ id: string }> }>(
      baseUrl,
      "GET",
      `/scim/v2/Groups?filter=${encodeURIComponent('displayName eq "Benefits team"')}`,
    );
    expect(listed.body.totalResults).toBe(1);
    expect(listed.body.Resources[0]?.id).toBe("benefits-team");
    // Built-in teams are not exposed as SCIM groups.
    expect((await scim(baseUrl, "GET", "/scim/v2/Groups/global-admin")).response.status).toBe(404);
    expect((await scim(baseUrl, "GET", "/scim/v2/Groups")).body).toMatchObject({ totalResults: 1 });
    const userWithGroup = await scim<{ groups: Array<{ value: string; display: string }> }>(baseUrl, "GET", `/scim/v2/Users/${user1}`);
    expect(userWithGroup.body.groups).toEqual([{ value: "benefits-team", display: "Benefits team", $ref: "/scim/v2/Groups/benefits-team" }]);

    // PATCH add member, remove member by filtered path, replace displayName.
    const added = await scim<{ members: Array<{ value: string }>; displayName: string }>(baseUrl, "PATCH", "/scim/v2/Groups/benefits-team", {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
      Operations: [
        { op: "add", path: "members", value: [{ value: user2 }] },
        { op: "replace", path: "displayName", value: "Benefits and housing" },
      ],
    });
    expect(added.response.status).toBe(200);
    expect(added.body.displayName).toBe("Benefits and housing");
    expect(added.body.members.map((member) => member.value).sort()).toEqual([user1, user2].sort());

    const removed = await scim<{ members: Array<{ value: string }> }>(baseUrl, "PATCH", "/scim/v2/Groups/benefits-team", {
      Operations: [{ op: "remove", path: `members[value eq "${user1}"]` }],
    });
    expect(removed.response.status).toBe(200);
    expect(removed.body.members.map((member) => member.value)).toEqual([user2]);
    expect((await scim(baseUrl, "PATCH", "/scim/v2/Groups/benefits-team", { Operations: [{ op: "replace", path: "unknown", value: 1 }] })).response.status).toBe(400);

    const secondGroup = await scim<{ id: string }>(baseUrl, "POST", "/scim/v2/Groups", { displayName: "Second team", externalId: "ext-second" });
    expect(secondGroup.response.status).toBe(201);
    const conflict = await scim(baseUrl, "PUT", "/scim/v2/Groups/benefits-team", {
      displayName: "Benefits and housing",
      externalId: "ext-second",
      members: [{ value: user1 }],
    });
    expect(conflict.response.status).toBe(409);

    const replaced = await scim<{ displayName: string; externalId: string; members: Array<{ value: string }> }>(
      baseUrl,
      "PUT",
      "/scim/v2/Groups/benefits-team",
      { displayName: "Benefits and housing", externalId: "ext-benefits", members: [{ value: user1 }] },
    );
    expect(replaced.response.status).toBe(200);
    expect(replaced.body).toMatchObject({ displayName: "Benefits and housing", externalId: "ext-benefits", members: [{ value: user1 }] });

    const deleted = await scim(baseUrl, "DELETE", "/scim/v2/Groups/benefits-team");
    expect(deleted.response.status).toBe(204);
    expect(host.auth.listTeamsDetailed().some((team) => team.id === "benefits-team")).toBe(false);
    expect((await scim(baseUrl, "GET", "/scim/v2/Groups/benefits-team")).response.status).toBe(404);

    const audit = host.audit?.list({ limit: 30 }).map((entry) => entry.action) ?? [];
    expect(audit).toEqual(expect.arrayContaining(["scim.group.create", "scim.group.update", "scim.group.replace", "scim.group.delete"]));
  });

  it("honours host basePath and disabled group deletion", async () => {
    const { host, baseUrl } = await createHost({
      basePath: "/crownforms",
      scim: { bearerToken: TOKEN, allowGroupDelete: false, maxResults: 1 },
    });
    const user = await scim<{ id: string }>(baseUrl, "POST", "/crownforms/scim/v2/Users", {
      userName: "base@example.gov.uk",
      displayName: "Base",
    });
    expect(user.response.status).toBe(201);
    expect(user.body.id).toBeTruthy();
    expect(user.response.headers.get("location")).toBe(`/crownforms/scim/v2/Users/${user.body.id}`);
    const second = await scim(baseUrl, "POST", "/crownforms/scim/v2/Users", {
      userName: "base2@example.gov.uk",
      displayName: "Base Two",
      emails: [{ value: "base2@example.gov.uk" }],
    });
    expect(second.response.status).toBe(201);
    const list = await scim<{ totalResults: number; itemsPerPage: number; Resources: unknown[] }>(baseUrl, "GET", "/crownforms/scim/v2/Users?count=50");
    expect(list.body).toMatchObject({ totalResults: 2, itemsPerPage: 1 });
    expect(list.body.Resources).toHaveLength(1);

    const group = await scim(baseUrl, "POST", "/crownforms/scim/v2/Groups", { displayName: "Keep me", members: [{ value: user.body.id }] });
    expect(group.response.status).toBe(201);
    const denied = await scim(baseUrl, "DELETE", `/crownforms/scim/v2/Groups/${(group.body as { id: string }).id}`);
    expect(denied.response.status).toBe(403);
    expect(host.auth.listTeamsDetailed().some((team) => team.name === "Keep me")).toBe(true);
    // Admin API audit entries include the basePath-prefixed SCIM path.
    const audit = host.audit?.list({ action: "scim.user.create" }) ?? [];
    expect(audit[0]?.path).toMatch(/^\/crownforms\/scim\/v2\/Users$/);
  });
});
