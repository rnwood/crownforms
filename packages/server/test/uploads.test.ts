import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FormDefinition } from "@crownforms/core";
import {
  FormAuthorityService,
  MemoryFormAuthorityStore,
  createFormAuthorityFetchHandler,
  type FormUploadOptions,
} from "../src";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-uploads-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function createStack(uploads: false | FormUploadOptions = {}) {
  const store = new MemoryFormAuthorityStore();
  const service = new FormAuthorityService({
    store,
    now: () => new Date("2026-12-22T12:00:00.000Z"),
    uploads,
  });
  const handler = createFormAuthorityFetchHandler(service, {
    principal: (request) => {
      const id = request.headers.get("x-user");
      return id ? { id } : null;
    },
  });
  const as = (user: string) => async (request: Request): Promise<Response> => {
    const headers = new Headers(request.headers);
    headers.set("x-user", user);
    const body = request.method === "GET" || request.method === "DELETE" ? undefined : await request.arrayBuffer();
    return handler.fetch(new Request(request.url, { method: request.method, headers, body }));
  };
  return { service, store, handler, as };
}

function uploadForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "upload-form",
    name: "upload-form",
    sections: [
      {
        id: "one",
        title: "Upload",
        fields: [
          {
            key: "evidence",
            type: "file",
            label: "Evidence",
            required: true,
            validation: { maxFiles: 2, maxFileSizeMb: 1, accept: [".txt", "application/pdf"] },
          },
          { key: "reason", type: "radio", label: "Reason", required: true, allowOther: true, options: [{ value: "a", label: "A" }] },
        ],
      },
    ],
  };
}

describe("authoritative uploads", () => {
  it("accepts multipart and raw uploads, serves owned downloads and rejects unauthorised access", async () => {
    const dir = tempDir();
    const { as } = createStack({ directory: dir, maxBytes: 32, allowedTypes: ["text/*", ".pdf"] });
    const alice = as("alice");
    const bob = as("bob");

    const form = new FormData();
    form.append("file", new File(["hello"], "note.txt", { type: "text/plain" }));
    const uploaded = await alice(new Request("https://api.test/v1/uploads", { method: "POST", body: form }));
    expect(uploaded.status).toBe(201);
    const metadata = (await uploaded.json()) as { id: string; name: string; size: number; type: string };
    expect(metadata).toMatchObject({ name: "note.txt", size: 5, type: "text/plain" });
    expect(metadata.id).toMatch(/[A-Za-z0-9_-]+/);
    expect(fs.existsSync(path.join(dir, `${metadata.id}.bin`))).toBe(true);

    const download = await alice(new Request(`https://api.test/v1/uploads/${metadata.id}`));
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("hello");
    expect(download.headers.get("content-type")).toBe("text/plain");
    expect(download.headers.get("content-disposition")).toContain("attachment");
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");

    const forbidden = await bob(new Request(`https://api.test/v1/uploads/${metadata.id}`));
    expect(forbidden.status).toBe(403);
    const forbiddenDelete = await bob(new Request(`https://api.test/v1/uploads/${metadata.id}`, { method: "DELETE" }));
    expect(forbiddenDelete.status).toBe(403);

    const raw = await alice(
      new Request("https://api.test/uploads?filename=report.pdf", {
        method: "POST",
        headers: { "content-type": "application/pdf" },
        body: new Uint8Array([1, 2, 3]),
      }),
    );
    expect(raw.status).toBe(201);
    expect(await raw.json()).toMatchObject({ name: "report.pdf", size: 3, type: "application/pdf" });

    const deleted = await alice(new Request(`https://api.test/v1/uploads/${metadata.id}`, { method: "DELETE" }));
    expect(deleted.status).toBe(204);
    expect((await alice(new Request(`https://api.test/v1/uploads/${metadata.id}`))).status).toBe(404);
  });

  it("rejects too large and disallowed file types, and disabled uploads", async () => {
    const { as } = createStack({ maxBytes: 8, allowedTypes: ["text/plain"] });
    const alice = as("alice");
    const tooLarge = await alice(
      new Request("https://api.test/v1/uploads", {
        method: "POST",
        headers: { "x-file-name": "big.txt", "x-file-type": "text/plain" },
        body: new Uint8Array(9),
      }),
    );
    expect(tooLarge.status).toBe(413);
    const wrongType = await alice(
      new Request("https://api.test/v1/uploads", {
        method: "POST",
        headers: { "x-file-name": "evil.exe", "x-file-type": "application/octet-stream" },
        body: new Uint8Array(2),
      }),
    );
    expect(wrongType.status).toBe(415);

    const disabled = createStack(false);
    const response = await disabled.as("alice")(
      new Request("https://api.test/v1/uploads", {
        method: "POST",
        headers: { "x-file-name": "a.txt", "x-file-type": "text/plain" },
        body: new Uint8Array(2),
      }),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "uploads_disabled" } });
  });

  it("retains validated file metadata in sessions and payloads, rejecting unknown or unowned references", async () => {
    const { service, as } = createStack();
    await service.publishForm(uploadForm(), { version: "v1" });
    const alice = as("alice");
    const bob = as("bob");
    const upload = async (user: (request: Request) => Promise<Response>, text: string) => {
      const response = await user(
        new Request("https://api.test/v1/uploads", {
          method: "POST",
          headers: { "x-file-name": "evidence.txt", "x-file-type": "text/plain" },
          body: new TextEncoder().encode(text),
        }),
      );
      expect(response.status).toBe(201);
      return (await response.json()) as { id: string; name: string; size: number; type: string };
    };
    const aliceFile = await upload(alice, "alice evidence");
    const bobFile = await upload(bob, "bob evidence");

    const created = await service.createSession("upload-form", { id: "alice" });
    const sessionId = created.view.sessionId;
    let revision = created.view.revision;

    await expect(
      service.applyInputs(sessionId, { id: "alice" }, revision, { evidence: [aliceFile] }),
    ).resolves.toMatchObject({ ok: true });
    const afterValid = await service.getSession(sessionId, { id: "alice" });
    expect(afterValid.view.values.evidence).toEqual([aliceFile]);
    expect(afterValid.view.sections[0]!.fields[0]!.value).toEqual([aliceFile]);
    revision = afterValid.view.revision;

    await expect(
      service.applyInputs(sessionId, { id: "alice" }, revision, {
        evidence: [{ id: "does-not-exist", name: "x.txt", size: 1, type: "text/plain" }],
      }),
    ).rejects.toMatchObject({ status: 422, code: "input_rejected" });
    await expect(
      service.applyInputs(sessionId, { id: "alice" }, revision, { evidence: [bobFile] }),
    ).rejects.toMatchObject({ status: 422, code: "input_rejected" });

    const withReason = await service.applyInputs(sessionId, { id: "alice" }, revision, {
      reason: "Other",
      reason__other: "A poster",
    });
    expect(withReason.ok).toBe(true);
    revision = withReason.session.revision;
    const check = await service.navigate(sessionId, { id: "alice" }, revision, "next");
    expect(check.ok).toBe(true);
    expect(check.view.summary?.find((row) => row.key === "reason")?.value).toBe("Other: A poster");
    revision = check.session.revision;
    const submitted = await service.submit(sessionId, { id: "alice" }, revision);
    expect(submitted.ok).toBe(true);
    const payload = submitted.session.payload!;
    expect(payload.values.evidence).toEqual([aliceFile]);
    expect(payload.values.reason).toBe("A poster");
    expect(JSON.stringify(payload.values)).not.toContain("__other");
  });

  it("requires companion text with allowOther on the authoritative server and strips companion keys from values", async () => {
    const { service } = createStack(false);
    await service.publishForm(uploadForm(), { version: "v1" });
    const principal = { id: "alice" };
    const created = await service.createSession("upload-form", principal);
    expect(created.definition.sections[0]!.fields[1]).toMatchObject({ allowOther: true, otherLabel: "Other" });
    const sessionId = created.view.sessionId;
    let revision = created.view.revision;

    const selected = await service.applyInputs(sessionId, principal, revision, { reason: "Other" });
    expect(selected.ok).toBe(true);
    revision = selected.session.revision;
    const blocked = await service.navigate(sessionId, principal, revision, "next");
    expect(blocked.ok).toBe(false);
    expect(blocked.errors?.some((error) => error.fieldKey === "reason")).toBe(true);

    const other = await service.applyInputs(sessionId, principal, blocked.session.revision, {
      reason__other: "A poster",
      evidence: [],
    });
    expect(other.ok).toBe(true);
    expect(other.view.values.reason).toBe("A poster");
    expect(other.view.sections[0]!.fields[1]?.otherValue).toBe("A poster");
    expect(JSON.stringify(other.view.values)).not.toContain("__other");
  });
});
