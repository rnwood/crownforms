import { describe, expect, it, vi } from "vitest";
import type { FormDefinition } from "@crownforms/core";
import {
  FormAuthorityError,
  FormAuthorityService,
  MemoryFormAuthorityStore,
  createFormAuthorityFetchHandler,
  type FormAuthoritySubmitContext,
} from "../src";

function offlineForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "offline-form",
    name: "offline-form",
    title: "Offline field form",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [
          { key: "fullName", type: "text", label: "Full name", required: true },
          { key: "email", type: "email", label: "Email", required: true },
          {
            key: "services",
            type: "checkboxes",
            label: "Services",
            options: [
              { label: "Bins", value: "bins" },
              { label: "Roads", value: "roads" },
            ],
          },
          { key: "notes", type: "textarea", label: "Notes" },
          { key: "photo", type: "file", label: "Photo" },
        ],
      },
    ],
    submission: { message: "Thanks, reference {{0}}." },
  };
}

function createFixture() {
  const store = new MemoryFormAuthorityStore();
  const onSubmit = vi.fn(async (_context: FormAuthoritySubmitContext) => ({
    reference: "SRV-OFFLINE-1",
    message: "Server accepted offline submission",
  }));
  const onSubmitted = vi.fn();
  const service = new FormAuthorityService({
    store,
    uploads: { enabled: true },
    onSubmit,
    onSubmitted,
    now: () => new Date("2026-12-24T12:00:00.000Z"),
  });
  return { store, service, onSubmit, onSubmitted };
}

const alice = { id: "alice" };
const bob = { id: "bob" };

const validValues = {
  fullName: "Ada Lovelace",
  email: "ada@example.gov.uk",
  services: ["bins", "roads"],
  notes: "Captured in the field",
};

describe("authoritative offline submissions", () => {
  it("validates, commits and idempotently replays a complete offline payload", async () => {
    const { store, service, onSubmit, onSubmitted } = createFixture();
    const published = await service.publishForm(offlineForm(), { version: "v1" });
    const input = {
      clientSubmissionId: "offline-client-1",
      values: validValues,
      formVersion: "v1",
      definitionHash: published.hash,
      queuedAt: "2026-12-24T09:00:00.000Z",
      deviceId: "field-tablet-1",
    };
    const result = await service.submitOffline("offline-form", alice, input);
    expect(result.ok).toBe(true);
    expect(result.replayed).toBe(false);
    expect(result.session.status).toBe("submitted");
    expect(result.view.phase).toBe("success");
    expect(result.view.confirmation).toMatchObject({
      reference: "SRV-OFFLINE-1",
      offlineClientSubmissionId: "offline-client-1",
      offlineQueuedAt: "2026-12-24T09:00:00.000Z",
      offlineDeviceId: "field-tablet-1",
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]?.[0].payload.values).toMatchObject(validValues);
    expect(onSubmitted).toHaveBeenCalledTimes(1);
    const listed = await store.listSubmissions({ formId: "offline-form" });
    expect(listed?.total).toBe(1);
    expect(listed?.items[0]).toMatchObject({
      reference: "SRV-OFFLINE-1",
      idempotencyKey: "offline-client-1",
      ownerId: "alice",
    });

    // Same client id + same payload replays the committed result.
    const replay = await service.submitOffline("offline-form", alice, input);
    expect(replay.ok).toBe(true);
    expect(replay.replayed).toBe(true);
    expect(replay.session.id).toBe(result.session.id);
    expect(replay.view.confirmation?.reference).toBe("SRV-OFFLINE-1");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmitted).toHaveBeenCalledTimes(1);
    expect((await store.listSubmissions({ formId: "offline-form" }))?.total).toBe(1);

    // Same client id with different answers is a conflict, never an overwrite.
    await expect(
      service.submitOffline("offline-form", alice, { ...input, values: { ...validValues, notes: "Changed offline" } }),
    ).rejects.toMatchObject({
      status: 409,
      code: "offline_conflict",
      details: { reason: "payload_mismatch", existingReference: "SRV-OFFLINE-1" },
    });

    // A different principal using the same client id is isolated and can submit.
    const bobResult = await service.submitOffline("offline-form", bob, { ...input, values: { ...validValues, fullName: "Bob" } });
    expect(bobResult.ok).toBe(true);
    expect(bobResult.session.id).not.toBe(result.session.id);
    expect((await store.listSubmissions({ formId: "offline-form" }))?.total).toBe(2);
  });

  it("rejects stale form versions/hashes and returns validation errors without committing", async () => {
    const { store, service, onSubmit } = createFixture();
    const published = await service.publishForm(offlineForm(), { version: "v1" });
    await service.publishForm(
      { ...offlineForm(), title: "Offline field form v2" },
      { version: "v2" },
    );
    await expect(
      service.submitOffline("offline-form", alice, {
        clientSubmissionId: "stale-version",
        values: validValues,
        formVersion: "v1",
        definitionHash: published.hash,
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "form_version_conflict",
      details: { currentVersion: "v2", queuedVersion: "v1" },
    });
    await expect(
      service.submitOffline("offline-form", alice, {
        clientSubmissionId: "stale-hash",
        values: validValues,
        definitionHash: "wrong-hash",
      }),
    ).rejects.toMatchObject({ status: 409, code: "form_version_conflict" });

    const invalid = await service.submitOffline("offline-form", alice, {
      clientSubmissionId: "invalid-payload",
      values: { fullName: "Ada" },
      formVersion: "v2",
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.errors?.some((error) => error.fieldKey === "email")).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
    expect((await store.listSubmissions({ formId: "offline-form" }))?.total ?? 0).toBe(0);

    // Correcting the same clientSubmissionId after a validation failure succeeds.
    const corrected = await service.submitOffline("offline-form", alice, {
      clientSubmissionId: "invalid-payload",
      values: validValues,
      formVersion: "v2",
    });
    expect(corrected.ok).toBe(true);
    expect((await store.listSubmissions({ formId: "offline-form" }))?.total).toBe(1);
  });

  it("enforces upload ownership for offline attachment metadata", async () => {
    const { service } = createFixture();
    await service.publishForm(offlineForm(), { version: "v1" });
    const upload = await service.storeUpload(alice, {
      name: "photo.png",
      type: "image/png",
      data: new Uint8Array([1, 2, 3]),
    });
    const ok = await service.submitOffline("offline-form", alice, {
      clientSubmissionId: "with-upload",
      values: { ...validValues, photo: [upload] },
      formVersion: "v1",
    });
    expect(ok.ok).toBe(true);
    expect(ok.session.payload?.values.photo).toEqual([upload]);

    await expect(
      service.submitOffline("offline-form", bob, {
        clientSubmissionId: "stolen-upload",
        values: { ...validValues, photo: [upload] },
        formVersion: "v1",
      }),
    ).rejects.toMatchObject({ status: 422, code: "input_rejected" });
  });

  it("exposes the idempotent offline endpoint through the fetch handler", async () => {
    const { service } = createFixture();
    await service.publishForm(offlineForm(), { version: "v1" });
    const handler = createFormAuthorityFetchHandler(service, {
      principal: (request) => {
        const id = request.headers.get("x-test-principal");
        return id ? { id } : null;
      },
    });
    const post = (body: unknown, principal = "alice") =>
      handler.fetch(
        new Request("https://host.example/v1/forms/offline-form/offline-submissions", {
          method: "POST",
          headers: { "content-type": "application/json", "x-test-principal": principal },
          body: JSON.stringify(body),
        }),
      );

    const missing = await post({ values: validValues });
    expect(missing.status).toBe(400);
    expect((await missing.json()).error.code).toBe("invalid_body");

    const invalid = await post({ clientSubmissionId: "http-invalid", values: { fullName: "Ada" }, formVersion: "v1" });
    expect(invalid.status).toBe(422);
    const invalidBody = await invalid.json();
    expect(invalidBody.error.code).toBe("validation_failed");
    expect(invalidBody.view.errors.some((error: { fieldKey: string }) => error.fieldKey === "email")).toBe(true);

    const created = await post({ clientSubmissionId: "http-1", values: validValues, formVersion: "v1" });
    expect(created.status).toBe(200);
    const createdBody = await created.json();
    expect(createdBody.replayed).toBeUndefined();
    expect(createdBody.view.phase).toBe("success");
    expect(createdBody.view.confirmation.reference).toBe("SRV-OFFLINE-1");

    const replay = await post({ clientSubmissionId: "http-1", values: validValues, formVersion: "v1" });
    expect(replay.status).toBe(200);
    const replayBody = await replay.json();
    expect(replayBody.replayed).toBe(true);
    expect(replayBody.view.confirmation.reference).toBe("SRV-OFFLINE-1");

    const conflict = await post({ clientSubmissionId: "http-1", values: { ...validValues, notes: "Different" }, formVersion: "v1" });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe("offline_conflict");

    const stale = await post({ clientSubmissionId: "http-stale", values: validValues, formVersion: "v0" });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error.code).toBe("form_version_conflict");
  });

  it("rejects malformed identifiers and unknown forms", async () => {
    const { service } = createFixture();
    await service.publishForm(offlineForm(), { version: "v1" });
    await expect(
      service.submitOffline("offline-form", alice, { clientSubmissionId: "", values: validValues }),
    ).rejects.toMatchObject({ status: 400, code: "invalid_body" });
    await expect(
      service.submitOffline("offline-form", alice, {
        clientSubmissionId: "x",
        values: [] as unknown as Record<string, unknown>,
      }),
    ).rejects.toMatchObject({ status: 400, code: "invalid_body" });
    await expect(
      service.submitOffline("missing-form", alice, { clientSubmissionId: "missing", values: validValues }),
    ).rejects.toMatchObject({ status: 404, code: "form_not_found" });
    expect(new FormAuthorityError(409, "x", "y").code).toBe("x");
  });
});
