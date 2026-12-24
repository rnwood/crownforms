import { describe, expect, it } from "vitest";
import type { FormDefinition } from "@crownforms/core";
import { MemoryObjectStore } from "@crownforms/server";
import { createCrownFormsHost, type CrownFormsHost } from "../src";

function cookiePair(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected a Set-Cookie header.");
  return setCookie.split(";")[0]!;
}

function uploadForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "object-host-upload",
    name: "object-host-upload",
    sections: [
      {
        id: "upload",
        title: "Upload",
        fields: [{ key: "evidence", type: "file", label: "Evidence", required: true }],
      },
    ],
  };
}

describe("host uploads with object storage", () => {
  it("stores and downloads uploads in object storage, quarantines rejected files and prunes asynchronously via the admin API", async () => {
    const storage = new MemoryObjectStore();
    let now = new Date("2026-12-24T12:00:00.000Z");
    const host: CrownFormsHost = createCrownFormsHost({
      databasePath: ":memory:",
      outbox: false,
      retention: false,
      uploads: {
        enabled: true,
        storage,
        maxBytes: 128,
        allowedTypes: [".txt"],
        retentionMs: 1000,
        scanner: ({ data }) => {
          const value = new TextDecoder().decode(data);
          return value.includes("BAD")
            ? { clean: false, code: "malware_detected", reason: "Signature detected." }
            : { clean: true };
        },
      },
      service: { now: () => now },
    });
    try {
      host.auth.addGrant({
        scopeType: "global",
        scopeId: "global",
        subjectType: "team",
        subjectId: "anonymous",
        permission: "forms.complete",
      });
      await host.publishForm(uploadForm(), { version: "v1" });
      const listening = await host.listen(0, "127.0.0.1");
      const baseUrl = `http://127.0.0.1:${listening.port}`;
      const cookie = cookiePair(await fetch(`${baseUrl}/`));

      const goodForm = new FormData();
      goodForm.append("file", new File(["object storage bytes"], "evidence.txt", { type: "text/plain" }));
      const uploaded = await fetch(`${baseUrl}/v1/uploads`, { method: "POST", headers: { cookie }, body: goodForm });
      expect(uploaded.status).toBe(201);
      const metadata = (await uploaded.json()) as { id: string; name: string; size: number; type: string };
      expect(metadata).toMatchObject({ name: "evidence.txt", size: 20, type: "text/plain" });
      expect((await storage.list("uploads/")).length).toBe(2);
      expect(await storage.get(`uploads/${metadata.id}.bin`)).not.toBeNull();
      expect(await host.service.readStoredUploadMetadata(metadata.id)).toMatchObject({
        id: metadata.id,
        name: "evidence.txt",
        size: 20,
        type: "text/plain",
      });
      const storedExportBytes = await host.service.readStoredUpload(metadata.id);
      expect(new TextDecoder().decode(storedExportBytes!.data)).toBe("object storage bytes");
      expect(await host.service.readStoredUpload("missing-upload-id")).toBeUndefined();

      const downloaded = await fetch(`${baseUrl}/v1/uploads/${metadata.id}`, { headers: { cookie } });
      expect(downloaded.status).toBe(200);
      expect(await downloaded.text()).toBe("object storage bytes");
      expect(downloaded.headers.get("content-type")).toContain("text/plain");

      const badForm = new FormData();
      badForm.append("file", new File(["BAD bytes"], "bad.txt", { type: "text/plain" }));
      const rejected = await fetch(`${baseUrl}/v1/uploads`, { method: "POST", headers: { cookie }, body: badForm });
      expect(rejected.status).toBe(422);
      expect(((await rejected.json()) as { error: { code: string } }).error.code).toBe("malware_detected");
      expect((await storage.list("quarantine/")).length).toBe(2);
      expect(await host.service.listQuarantinedUploadsAsync()).toHaveLength(1);
      expect(host.service.listQuarantinedUploads()).toEqual([]);

      // Retention is not applied before the cutoff; sync pruning cannot act on object storage.
      expect(host.pruneUploads()).toBe(0);
      expect(await host.pruneUploadsAsync()).toBe(0);
      now = new Date("2026-12-24T12:00:02.000Z");

      const adminResponse = await fetch(`${baseUrl}/admin/api/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ displayName: "Ada Admin" }),
      });
      expect(adminResponse.status).toBe(200);
      const adminCookie = cookiePair(adminResponse);
      const pruned = await fetch(`${baseUrl}/admin/api/maintenance/prune-uploads`, {
        method: "POST",
        headers: { cookie: adminCookie },
      });
      expect(pruned.status).toBe(200);
      const prunedBody = (await pruned.json()) as { removed: number };
      expect(prunedBody.removed).toBeGreaterThanOrEqual(2);
      expect(await storage.list("uploads/")).toEqual([]);
      expect(await storage.list("quarantine/")).toEqual([]);
      expect(await host.service.listQuarantinedUploadsAsync()).toEqual([]);
      const audit = await fetch(`${baseUrl}/admin/api/audit?action=maintenance.prune-uploads.post`, { headers: { cookie: adminCookie } });
      // The maintenance endpoint is an admin mutation and is captured by the generic audit wrapper.
      expect(audit.status).toBe(200);
    } finally {
      await host.close();
    }
  });
});
