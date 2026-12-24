import { describe, expect, it, vi } from "vitest";
import {
  OfflineSubmissionQueue,
  clearOfflineDraft,
  collectOfflineAttachments,
  createMemoryOfflineStorage,
  loadOfflineDraft,
  replaceOfflineAttachments,
  saveOfflineDraft,
  syncOfflineQueue,
  type FormFileValue,
  type OfflineAttachmentRef,
} from "../src";

function queueFixture() {
  const storage = createMemoryOfflineStorage();
  const queue = new OfflineSubmissionQueue(storage);
  return { storage, queue };
}

describe("offline submission queue", () => {
  it("enqueues idempotently, tracks retry backoff, conflicts and synced cleanup", () => {
    const { storage, queue } = queueFixture();
    const now = new Date("2026-12-24T10:00:00.000Z");
    const first = queue.enqueue({
      id: "client-1",
      formId: "benefits",
      sessionId: "session-1",
      values: { name: "Ada" },
      formVersion: "v1",
      definitionHash: "hash-1",
      queuedAt: now.toISOString(),
      deviceId: "device-1",
      now,
    });
    expect(first).toMatchObject({
      id: "client-1",
      formId: "benefits",
      sessionId: "session-1",
      status: "pending",
      attempts: 0,
      formVersion: "v1",
      definitionHash: "hash-1",
      deviceId: "device-1",
    });
    expect(queue.pendingCount()).toBe(1);

    // Re-enqueueing the same client id updates rather than duplicating.
    const updated = queue.enqueue({ id: "client-1", formId: "benefits", values: { name: "Ada Lovelace" }, now: new Date("2026-12-24T10:01:00.000Z") });
    expect(queue.list()).toHaveLength(1);
    expect(updated.createdAt).toBe(first.createdAt);
    expect(updated.values).toEqual({ name: "Ada Lovelace" });

    queue.markSyncing("client-1", now);
    expect(queue.get("client-1")?.status).toBe("syncing");

    const failed = queue.markFailed("client-1", "Network down", { now, baseDelayMs: 1000, maxDelayMs: 5000 });
    expect(failed).toMatchObject({ status: "failed", attempts: 1, lastError: "Network down" });
    expect(failed?.nextAttemptAt).toBe("2026-12-24T10:00:01.000Z");
    const failedAgain = queue.markFailed("client-1", "Still down", { now, baseDelayMs: 1000, maxDelayMs: 5000 });
    expect(failedAgain?.attempts).toBe(2);
    expect(failedAgain?.nextAttemptAt).toBe("2026-12-24T10:00:02.000Z");

    const conflict = queue.markConflict("client-1", { code: "form_version_conflict", message: "Version changed" }, now);
    expect(conflict).toMatchObject({
      status: "conflict",
      conflict: { code: "form_version_conflict", message: "Version changed" },
      lastError: "Version changed",
    });
    expect(queue.retry("client-1", now)).toMatchObject({ status: "pending", conflict: undefined });
    queue.markSynced("client-1", { reference: "REF-1", replayed: false }, now);
    expect(queue.get("client-1")).toMatchObject({
      status: "synced",
      reference: "REF-1",
      replayed: false,
      syncedAt: now.toISOString(),
    });
    expect(queue.pendingCount()).toBe(0);
    expect(queue.clearSynced()).toBe(1);
    expect(queue.list()).toEqual([]);

    // Corrupt storage is tolerated instead of throwing.
    storage.setItem(queue.storageKey, "not json");
    expect(queue.list()).toEqual([]);
  });

  it("collects and replaces local attachment references without losing value shape", () => {
    const values = {
      name: "Ada",
      photo: [{ id: "offline:file-1", name: "photo.png", size: 12, type: "image/png" }],
      nested: {
        docs: [
          { id: "offline:file-2", name: "evidence.pdf", size: 34, type: "application/pdf" },
          { id: "uploaded-1", name: "already.pdf", size: 5, type: "application/pdf" },
        ],
      },
    };
    const attachments = collectOfflineAttachments(values);
    expect(attachments).toEqual([
      { id: "offline:file-1", name: "photo.png", size: 12, type: "image/png", fieldKey: "photo" },
      { id: "offline:file-2", name: "evidence.pdf", size: 34, type: "application/pdf", fieldKey: "docs" },
    ]);
    const replacements: Record<string, FormFileValue> = {
      "offline:file-1": { id: "srv-1", name: "photo.png", size: 12, type: "image/png" },
      "offline:file-2": { id: "srv-2", name: "evidence.pdf", size: 34, type: "application/pdf" },
    };
    const replaced = replaceOfflineAttachments(values, replacements) as typeof values;
    expect(replaced.photo).toEqual([{ id: "srv-1", name: "photo.png", size: 12, type: "image/png" }]);
    expect(replaced.nested.docs).toEqual([
      { id: "srv-2", name: "evidence.pdf", size: 34, type: "application/pdf" },
      { id: "uploaded-1", name: "already.pdf", size: 5, type: "application/pdf" },
    ]);
    // Original structure is untouched.
    expect(values.photo[0]?.id).toBe("offline:file-1");
  });

  it("persists local drafts by form id and clears them", () => {
    const storage = createMemoryOfflineStorage();
    const saved = saveOfflineDraft(storage, {
      formId: "benefits",
      sessionId: "session-1",
      formVersion: "v1",
      definitionHash: "hash",
      values: { name: "Ada" },
      savedAt: "2026-12-24T10:00:00.000Z",
    });
    expect(saved.savedAt).toBe("2026-12-24T10:00:00.000Z");
    expect(loadOfflineDraft(storage, "benefits")).toMatchObject({
      formId: "benefits",
      sessionId: "session-1",
      values: { name: "Ada" },
    });
    clearOfflineDraft(storage, "benefits");
    expect(loadOfflineDraft(storage, "benefits")).toBeUndefined();
  });
});

describe("offline sync", () => {
  function queuedWithAttachment() {
    const storage = createMemoryOfflineStorage();
    const queue = new OfflineSubmissionQueue(storage);
    const item = queue.enqueue({
      id: "client-1",
      formId: "benefits",
      sessionId: "session-1",
      formVersion: "v1",
      definitionHash: "hash-1",
      values: {
        name: "Ada",
        photo: [{ id: "offline:file-1", name: "photo.png", size: 4, type: "image/png" }],
      },
      queuedAt: "2026-12-24T10:00:00.000Z",
      deviceId: "device-1",
    });
    return { storage, queue, item };
  }

  it("uploads attachments, replaces local refs and marks the submission synced", async () => {
    const { queue } = queuedWithAttachment();
    const blobs = new Map<string, Uint8Array>([["offline:file-1", new Uint8Array([1, 2, 3, 4])]]);
    const uploadAttachment = vi.fn(async (_attachment: OfflineAttachmentRef, _data: Uint8Array): Promise<FormFileValue> => ({
      id: "srv-1",
      name: "photo.png",
      size: 4,
      type: "image/png",
    }));
    const submitOffline = vi.fn(async (input) => ({
      reference: "REF-1",
      replayed: false,
      _input: input,
    }));
    const deleteAttachment = vi.fn(async () => undefined);
    const summary = await syncOfflineQueue({
      queue,
      isOnline: () => true,
      now: () => new Date("2026-12-24T10:05:00.000Z"),
      loadAttachment: async (id) => blobs.get(id),
      uploadAttachment,
      submitOffline,
      deleteAttachment,
    });
    expect(summary).toMatchObject({ synced: 1, conflicts: 0, failed: 0, skipped: 0 });
    expect(summary.items[0]).toMatchObject({ id: "client-1", status: "synced", reference: "REF-1" });
    expect(uploadAttachment).toHaveBeenCalledWith(
      { id: "offline:file-1", name: "photo.png", size: 4, type: "image/png", fieldKey: "photo" },
      new Uint8Array([1, 2, 3, 4]),
    );
    const submitted = submitOffline.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(submitted).toMatchObject({
      clientSubmissionId: "client-1",
      formId: "benefits",
      formVersion: "v1",
      definitionHash: "hash-1",
      queuedAt: "2026-12-24T10:00:00.000Z",
      deviceId: "device-1",
      values: {
        name: "Ada",
        photo: [{ id: "srv-1", name: "photo.png", size: 4, type: "image/png" }],
      },
    });
    expect(deleteAttachment).toHaveBeenCalledWith("offline:file-1");
    expect(queue.get("client-1")).toMatchObject({ status: "synced", reference: "REF-1", replayed: false });
  });

  it("keeps conflicts and transient failures without overwriting queued data", async () => {
    const { queue } = queuedWithAttachment();
    const submitOffline = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("Form version changed"), { status: 409, code: "form_version_conflict", details: { currentVersion: "v2" } }))
      .mockRejectedValueOnce(Object.assign(new Error("Network down"), { status: 0, code: "network_error" }));
    const common = {
      queue,
      isOnline: () => true,
      loadAttachment: async () => new Uint8Array([1, 2, 3, 4]),
      uploadAttachment: async (): Promise<FormFileValue> => ({ id: "srv-1", name: "photo.png", size: 4, type: "image/png" }),
      submitOffline,
      now: () => new Date("2026-12-24T10:05:00.000Z"),
    };
    const conflicted = await syncOfflineQueue(common);
    expect(conflicted).toMatchObject({ synced: 0, conflicts: 1, failed: 0 });
    expect(queue.get("client-1")).toMatchObject({
      status: "conflict",
      conflict: { code: "form_version_conflict", details: { currentVersion: "v2" } },
    });
    // A conflict is not retried automatically on the next pass.
    const secondPass = await syncOfflineQueue(common);
    expect(secondPass.items).toEqual([]);

    queue.retry("client-1");
    const failed = await syncOfflineQueue(common);
    expect(failed).toMatchObject({ synced: 0, conflicts: 0, failed: 1 });
    expect(queue.get("client-1")).toMatchObject({ status: "failed", attempts: 1, lastError: "Network down" });
    // Backoff prevents immediate retry.
    const tooSoon = await syncOfflineQueue(common);
    expect(tooSoon.items).toEqual([]);
  });

  it("skips while offline and reports missing local attachments as conflicts", async () => {
    const { queue } = queuedWithAttachment();
    const offline = await syncOfflineQueue({
      queue,
      isOnline: () => false,
      loadAttachment: async () => undefined,
      uploadAttachment: async (): Promise<FormFileValue> => ({ id: "srv-1", name: "photo.png", size: 4, type: "image/png" }),
      submitOffline: async () => ({ reference: "REF" }),
    });
    expect(offline).toEqual({ synced: 0, conflicts: 0, failed: 0, skipped: 1, items: [] });

    const missing = await syncOfflineQueue({
      queue,
      isOnline: () => true,
      loadAttachment: async () => undefined,
      uploadAttachment: async (): Promise<FormFileValue> => ({ id: "srv-1", name: "photo.png", size: 4, type: "image/png" }),
      submitOffline: async () => ({ reference: "REF" }),
    });
    expect(missing).toMatchObject({ synced: 0, conflicts: 1 });
    expect(queue.get("client-1")).toMatchObject({
      status: "conflict",
      conflict: { code: "offline_attachment_missing" },
    });
  });
});
