import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import type { FormDefinition } from "@crownforms/core";
import {
  FormAuthorityService,
  MemoryFormAuthorityStore,
  MemoryObjectStore,
  S3ObjectStore,
  type UploadObjectStore,
} from "../src";

function sha256Hex(data: string | Uint8Array): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function uploadForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "object-upload",
    name: "object-upload",
    sections: [
      {
        id: "upload",
        title: "Upload",
        fields: [{ key: "evidence", type: "file", label: "Evidence", required: true }],
      },
    ],
  };
}

describe("object storage uploads", () => {
  it("stores, reads, deletes and lists objects with the in-memory object store", async () => {
    const store = new MemoryObjectStore();
    await store.put("uploads/a.bin", new TextEncoder().encode("hello"), "text/plain");
    await store.put("uploads/a.json", new TextEncoder().encode('{"id":"a"}'), "application/json");
    await store.put("other/b.bin", new Uint8Array([1, 2, 3]));
    expect(await store.list("uploads/")).toHaveLength(2);
    expect(new TextDecoder().decode((await store.get("uploads/a.bin"))!)).toBe("hello");
    expect(await store.get("missing")).toBeNull();
    await store.delete("uploads/a.bin");
    expect(await store.get("uploads/a.bin")).toBeNull();
    expect((await store.list("uploads/")).map((entry) => entry.key)).toEqual(["uploads/a.json"]);
    expect(await store.list("other/")).toEqual([expect.objectContaining({ key: "other/b.bin", size: 3 })]);
  });

  it("signs S3-compatible requests with SigV4 and handles pagination and errors", async () => {
    const fixedNow = new Date("2026-12-24T12:00:00.000Z");
    const bucket = "crownforms-test";
    const prefix = "tenant/";
    const accessKeyId = "AKIDEXAMPLE";
    const secretAccessKey = "SECRETEXAMPLE";
    const objects = new Map<string, Uint8Array>();
    const requests: Array<{ method: string; url: string; headers: Record<string, string>; body?: Uint8Array }> = [];
    let failPut = false;
    let listCalls = 0;

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const url = new URL(String(input));
      const headers = Object.fromEntries(
        Object.entries((init?.headers ?? {}) as Record<string, string>).map(([key, value]) => [key.toLowerCase(), value]),
      );
      const body =
        init?.body instanceof Uint8Array
          ? new Uint8Array(init.body)
          : init?.body
            ? new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer())
            : undefined;
      requests.push({ method, url: url.toString(), headers, ...(body ? { body } : {}) });

      // Every request must be an AWS SigV4 request.
      expect(headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261224\/eu-west-2\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[a-f0-9]{64}$/);
      expect(headers["x-amz-date"]).toBe("20261224T120000Z");
      expect(headers["x-amz-content-sha256"]).toBe(sha256Hex(body ?? new Uint8Array()));

      const objectKey = url.pathname.startsWith(`/${bucket}/`) ? url.pathname.slice(bucket.length + 2) : null;
      if (method === "PUT" && objectKey) {
        if (failPut) {
          return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
        }
        objects.set(objectKey, body ?? new Uint8Array());
        return new Response(null, { status: 200 });
      }
      if (method === "GET" && objectKey) {
        const stored = objects.get(objectKey);
        return stored ? new Response(stored as unknown as BodyInit, { status: 200 }) : new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
      }
      if (method === "DELETE" && objectKey) {
        objects.delete(objectKey);
        return new Response(null, { status: 204 });
      }
      if (method === "GET" && url.pathname === `/${bucket}`) {
        listCalls += 1;
        expect(url.searchParams.get("list-type")).toBe("2");
        expect(url.searchParams.get("prefix")).toBe(`${prefix}uploads/`);
        const token = url.searchParams.get("continuation-token");
        if (!token) {
          return new Response(
            `<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>page-2</NextContinuationToken><Contents><Key>${prefix}uploads/a.bin</Key><Size>5</Size><LastModified>2026-12-24T10:00:00.000Z</LastModified></Contents></ListBucketResult>`,
            { status: 200 },
          );
        }
        expect(token).toBe("page-2");
        return new Response(
          `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>${prefix}uploads/b.bin</Key><Size>3</Size></Contents></ListBucketResult>`,
          { status: 200 },
        );
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;

    const store = new S3ObjectStore({
      bucket,
      region: "eu-west-2",
      endpoint: "https://s3.mock",
      accessKeyId,
      secretAccessKey,
      prefix,
      fetchImpl,
      now: () => fixedNow,
    });
    const payload = new TextEncoder().encode("hello");
    await store.put("uploads/a.bin", payload, "text/plain");
    expect(objects.get("tenant/uploads/a.bin")).toEqual(payload);
    const putRequest = requests[0]!;
    expect(putRequest.method).toBe("PUT");
    expect(putRequest.url).toBe("https://s3.mock/crownforms-test/tenant/uploads/a.bin");
    expect(putRequest.headers.host).toBe("s3.mock");
    expect(putRequest.headers["content-type"]).toBe("text/plain");
    expect(putRequest.headers["x-amz-content-sha256"]).toBe(sha256Hex(payload));

    // Independently verify the SigV4 Authorization signature against the captured canonical request.
    const canonicalHeaders = Object.keys(putRequest.headers)
      .filter((name) => ["content-type", "host", "x-amz-content-sha256", "x-amz-date"].includes(name))
      .sort()
      .map((name) => `${name}:${putRequest.headers[name]!.trim()}\n`)
      .join("");
    const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date";
    const canonicalRequest = `PUT\n/crownforms-test/tenant/uploads/a.bin\n\n${canonicalHeaders}\n${signedHeaders}\n${sha256Hex(payload)}`;
    const scope = "20261224/eu-west-2/s3/aws4_request";
    const stringToSign = `AWS4-HMAC-SHA256\n20261224T120000Z\n${scope}\n${sha256Hex(canonicalRequest)}`;
    const hmac = (key: Buffer | string, data: string): Buffer => crypto.createHmac("sha256", key).update(data).digest();
    const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, "20261224"), "eu-west-2"), "s3"), "aws4_request");
    const expectedSignature = crypto.createHmac("sha256", signingKey).update(stringToSign).digest("hex");
    expect(putRequest.headers.authorization).toContain(`Signature=${expectedSignature}`);

    expect(await store.get("uploads/a.bin")).toEqual(payload);
    expect(await store.get("uploads/missing.bin")).toBeNull();
    const listed = await store.list("uploads/");
    expect(listed).toEqual([
      { key: "uploads/a.bin", size: 5, lastModified: "2026-12-24T10:00:00.000Z" },
      { key: "uploads/b.bin", size: 3 },
    ]);
    expect(listCalls).toBe(2);
    expect(requests.some((request) => request.method === "GET" && request.url.includes("continuation-token=page-2"))).toBe(true);

    await store.delete("uploads/a.bin");
    expect(objects.has("tenant/uploads/a.bin")).toBe(false);
    await store.delete("uploads/does-not-exist.bin");

    failPut = true;
    await expect(store.put("uploads/a.bin", payload)).rejects.toThrow(/S3 PUT failed \(403\): AccessDenied/);
    expect(() => new S3ObjectStore({ bucket: "", accessKeyId: "a", secretAccessKey: "b" })).toThrow(/bucket/i);
    expect(() => new S3ObjectStore({ bucket: "b", accessKeyId: "", secretAccessKey: "" })).toThrow(/accessKeyId/);
  });

  it("serves uploads through S3-compatible storage without local files, including scan quarantine and pruning", async () => {
    const storage = new MemoryObjectStore();
    let now = new Date("2026-12-24T12:00:00.000Z");
    const store = new MemoryFormAuthorityStore();
    const service = new FormAuthorityService({
      store,
      now: () => now,
      uploads: {
        enabled: true,
        storage,
        maxBytes: 64,
        allowedTypes: [".txt"],
        retentionMs: 60_000,
        scanner: ({ data }) => {
          const text = new TextDecoder().decode(data);
          return text.includes("EICAR") ? { clean: false, code: "malware_detected", reason: "Malware detected." } : { clean: true };
        },
      },
    });
    expect(service.uploadsEnabled).toBe(true);
    expect(service.uploadCapabilities).toMatchObject({ enabled: true, allowedTypes: [".txt"] });
    const alice = { id: "alice" };
    const bob = { id: "bob" };

    const good = await service.storeUpload(alice, { data: new TextEncoder().encode("clean content"), name: "note.txt", type: "text/plain" });
    expect(good).toMatchObject({ name: "note.txt", size: 13, type: "text/plain" });
    expect((await storage.list("uploads/")).map((entry) => entry.key).sort()).toEqual([`uploads/${good.id}.bin`, `uploads/${good.id}.json`].sort());
    expect(await storage.get(`uploads/${good.id}.bin`)).not.toBeNull();
    expect((await storage.list("quarantine/")).length).toBe(0);

    expect(await service.getUpload(alice, good.id)).toMatchObject({ metadata: { id: good.id, name: "note.txt" }, data: expect.any(Uint8Array) });
    expect(new TextDecoder().decode((await service.getUpload(alice, good.id)).data)).toBe("clean content");
    await expect(service.getUpload(bob, good.id)).rejects.toMatchObject({ status: 403, code: "forbidden" });
    await expect(service.deleteUpload(bob, good.id)).rejects.toMatchObject({ status: 403 });
    await expect(service.getUpload(alice, "missing")).rejects.toMatchObject({ status: 404 });

    // Rejected uploads are quarantined in object storage, not accepted for storage.
    await expect(
      service.storeUpload(alice, { data: new TextEncoder().encode("EICAR test"), name: "bad.txt", type: "text/plain" }),
    ).rejects.toMatchObject({ status: 422, code: "malware_detected" });
    const quarantine = await service.listQuarantinedUploadsAsync();
    expect(quarantine).toHaveLength(1);
    expect(quarantine[0]).toMatchObject({ name: "bad.txt", code: "malware_detected", reason: "Malware detected." });
    expect((await storage.list("quarantine/")).length).toBe(2);

    // Authoritative upload input validation reads metadata asynchronously from object storage.
    await service.publishForm(uploadForm(), { version: "v1" });
    const session = await service.createSession("object-upload", alice);
    const accepted = await service.applyInputs(session.view.sessionId, alice, session.view.revision, {
      evidence: [{ id: good.id, name: "spoofed.txt", size: 1, type: "text/plain" }],
    });
    expect(accepted.ok).toBe(true);
    expect(accepted.view.values.evidence).toEqual([{ id: good.id, name: "note.txt", size: 13, type: "text/plain" }]);

    // Retention pruning works through the async object-storage path.
    now = new Date("2026-12-24T12:02:00.000Z");
    expect(service.pruneUploads()).toBe(0);
    const removed = await service.pruneUploadsAsync();
    expect(removed).toBeGreaterThanOrEqual(2);
    expect(await storage.list("uploads/")).toEqual([]);
    expect(await storage.list("quarantine/")).toEqual([]);
    expect(await service.listQuarantinedUploadsAsync()).toEqual([]);

    await service.storeUpload(alice, { data: new TextEncoder().encode("delete me"), name: "note.txt", type: "text/plain" });
    const [remaining] = await storage.list("uploads/");
    const id = remaining!.key.split("/").pop()!.replace(/\.(bin|json)$/, "");
    await service.deleteUpload(alice, id);
    expect(await storage.list("uploads/")).toEqual([]);
  });

  it("supports S3 storage configured directly on the authority service", async () => {
    const storage: UploadObjectStore = new MemoryObjectStore();
    const service = new FormAuthorityService({
      uploads: { enabled: true, storage },
      now: () => new Date("2026-12-24T12:00:00.000Z"),
    });
    const principal = { id: "p1" };
    const stored = await service.storeUpload(principal, { data: new Uint8Array([1, 2, 3]), name: "file.bin" });
    expect(stored.size).toBe(3);
    expect(await storage.get(`uploads/${stored.id}.bin`)).toEqual(new Uint8Array([1, 2, 3]));
    expect(await service.pruneUploadsAsync()).toBe(0);
  });
});
