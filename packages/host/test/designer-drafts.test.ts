import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createCrownFormsHost, DesignerDraftStore, type CrownFormsHost } from "../src";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-designer-drafts-"));
  directories.push(directory);
  return directory;
}

function cookiePair(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected a Set-Cookie header.");
  return setCookie.split(";")[0]!;
}

const tree = {
  root: { formName: "Draft form", formDescription: "", sections: [] },
  subforms: {},
};
const flow = {
  start: "details",
  stages: [{ id: "details", title: "Details", type: "form", sectionId: "details" }],
};

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    try {
      await host.close();
    } catch {
      // Ignore cleanup failures after intentional close.
    }
  }
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("designer draft checkpoints", () => {
  it("stores per-user drafts with validation and deletion", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const store = new DesignerDraftStore(db);
      const saved = store.saveDraft("user-a", "form:benefits:v1", { tree, flow }, "2026-12-24T10:00:00.000Z");
      expect(saved).toMatchObject({ key: "form:benefits:v1", tree, flow, updatedAt: "2026-12-24T10:00:00.000Z" });
      expect(store.getDraft("user-a", "form:benefits:v1")).toEqual(saved);
      expect(store.getDraft("user-b", "form:benefits:v1")).toBeUndefined();

      const updated = store.saveDraft(
        "user-a",
        "form:benefits:v1",
        { tree: { ...tree, root: { ...tree.root, formName: "Updated" } }, flow },
        "2026-12-24T10:05:00.000Z",
      );
      expect(updated.tree.root.formName).toBe("Updated");
      expect(updated.updatedAt).toBe("2026-12-24T10:05:00.000Z");

      expect(() => store.saveDraft("user-a", "bad key", { tree, flow }, "2026-12-24T10:06:00.000Z")).toThrow(/Draft keys/);
      expect(() => store.saveDraft("user-a", "key", { tree: {}, flow }, "2026-12-24T10:06:00.000Z")).toThrow(/tree/);
      expect(() => store.saveDraft("user-a", "key", { tree, flow: {} }, "2026-12-24T10:06:00.000Z")).toThrow(/flow/);

      expect(store.deleteDraft("user-b", "form:benefits:v1")).toBe(false);
      expect(store.deleteDraft("user-a", "form:benefits:v1")).toBe(true);
      expect(store.getDraft("user-a", "form:benefits:v1")).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("exposes authenticated, per-user designer draft endpoints", async () => {
    const directory = tempDirectory();
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
    });
    hosts.push(host);
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const login = async (displayName: string): Promise<string> => {
      const response = await fetch(`${baseUrl}/admin/api/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ displayName, globalAdmin: true }),
      });
      expect(response.status).toBe(200);
      return cookiePair(response);
    };
    const alice = await login("Alice Admin");
    const bob = await login("Bob Admin");

    const unauthenticated = await fetch(`${baseUrl}/admin/api/designer/drafts/form:benefits:v1`);
    expect(unauthenticated.status).toBe(401);

    const saved = await fetch(`${baseUrl}/admin/api/designer/drafts/form:benefits:v1`, {
      method: "PUT",
      headers: { cookie: alice, "content-type": "application/json" },
      body: JSON.stringify({ tree, flow }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      draft: { key: "form:benefits:v1", tree: { root: { formName: "Draft form" } }, flow: { start: "details" } },
    });

    const aliceDraft = await fetch(`${baseUrl}/admin/api/designer/drafts/form:benefits:v1`, {
      headers: { cookie: alice },
    });
    expect(aliceDraft.status).toBe(200);
    expect(await aliceDraft.json()).toMatchObject({ draft: { key: "form:benefits:v1" } });

    const bobDraft = await fetch(`${baseUrl}/admin/api/designer/drafts/form:benefits:v1`, {
      headers: { cookie: bob },
    });
    expect(await bobDraft.json()).toEqual({ draft: null });

    const invalid = await fetch(`${baseUrl}/admin/api/designer/drafts/bad%20key`, {
      method: "PUT",
      headers: { cookie: alice, "content-type": "application/json" },
      body: JSON.stringify({ tree, flow }),
    });
    expect(invalid.status).toBe(400);
    const invalidBody = await fetch(`${baseUrl}/admin/api/designer/drafts/form:benefits:v1`, {
      method: "PUT",
      headers: { cookie: alice, "content-type": "application/json" },
      body: JSON.stringify({ tree: {}, flow }),
    });
    expect(invalidBody.status).toBe(400);

    const deleted = await fetch(`${baseUrl}/admin/api/designer/drafts/form:benefits:v1`, {
      method: "DELETE",
      headers: { cookie: alice },
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true, deleted: true });
    const after = await fetch(`${baseUrl}/admin/api/designer/drafts/form:benefits:v1`, {
      headers: { cookie: alice },
    });
    expect(await after.json()).toEqual({ draft: null });
  });
});
