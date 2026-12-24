import { describe, expect, it, vi } from "vitest";
import { withSurveyCapabilityConfig, type FormDefinition } from "@crownforms/core";
import {
  FormAuthorityError,
  FormAuthorityService,
  MemoryFormAuthorityStore,
  type FormAuthoritySubmitContext,
} from "../src";

function quotaForm(): FormDefinition {
  return withSurveyCapabilityConfig(
    {
      format: "crownforms/form",
      version: "1.0",
      id: "quota-survey",
      name: "quota-survey",
      title: "Quota survey",
      sections: [
        {
          id: "details",
          title: "Details",
          fields: [
            { key: "name", type: "text", label: "Name", required: true },
            {
              key: "service",
              type: "radio",
              label: "Service",
              required: true,
              options: [
                { label: "Bins", value: "bins" },
                { label: "Roads", value: "roads" },
              ],
            },
          ],
        },
      ],
      submission: { message: "Thanks" },
    },
    {
      quotas: [
        { id: "bins", label: "Bins quota", fieldKey: "service", value: "bins", limit: 2, message: "Bins quota is full." },
        { id: "roads", fieldKey: "service", value: "roads", limit: 1 },
        { id: "disabled", fieldKey: "service", value: "bins", limit: 0, enabled: false },
        { id: "global", operator: "all", limit: 10 },
      ],
    },
  );
}

function createFixture() {
  const store = new MemoryFormAuthorityStore();
  const onSubmit = vi.fn(async (_context: FormAuthoritySubmitContext) => ({ reference: "Q-1" }));
  const service = new FormAuthorityService({
    store,
    onSubmit,
    now: () => new Date("2026-12-24T12:00:00.000Z"),
    idGenerator: (() => {
      let count = 0;
      return () => `session-${++count}`;
    })(),
  });
  return { store, service, onSubmit };
}

const alice = { id: "alice" };

async function submitNormal(service: FormAuthorityService, serviceValue: string, key: string) {
  const created = await service.createSession("quota-survey", alice);
  const sessionId = created.view.sessionId;
  const applied = await service.applyInputs(sessionId, alice, created.view.revision, { name: "Ada", service: serviceValue });
  expect(applied.ok).toBe(true);
  const navigated = await service.navigate(sessionId, alice, applied.view.revision, "next");
  expect(navigated.ok).toBe(true);
  return service.submit(sessionId, alice, navigated.view.revision, key);
}

describe("survey quota enforcement", () => {
  it("rejects submissions when a matched quota is full (normal and offline) without calling onSubmit", async () => {
    const { store, service, onSubmit } = createFixture();
    await service.publishForm(quotaForm(), { version: "v1" });

    const firstOffline = await service.submitOffline("quota-survey", alice, {
      clientSubmissionId: "offline-bins",
      values: { name: "Ada", service: "bins" },
      formVersion: "v1",
    });
    expect(firstOffline.ok).toBe(true);
    expect(onSubmit).toHaveBeenCalledTimes(1);

    const second = await submitNormal(service, "bins", "normal-bins-2");
    expect(second.ok).toBe(true);
    expect(onSubmit).toHaveBeenCalledTimes(2);

    // Same offline client id + payload replays even though the quota is now full.
    const replay = await service.submitOffline("quota-survey", alice, {
      clientSubmissionId: "offline-bins",
      values: { name: "Ada", service: "bins" },
      formVersion: "v1",
    });
    expect(replay.ok).toBe(true);
    expect(replay.replayed).toBe(true);
    expect(onSubmit).toHaveBeenCalledTimes(2);

    // New normal submission for the full quota is rejected.
    const normalCreated = await service.createSession("quota-survey", alice);
    const applied = await service.applyInputs(normalCreated.view.sessionId, alice, normalCreated.view.revision, {
      name: "Ada",
      service: "bins",
    });
    expect(applied.ok).toBe(true);
    const navigated = await service.navigate(normalCreated.view.sessionId, alice, applied.view.revision, "next");
    expect(navigated.ok).toBe(true);
    await expect(
      service.submit(normalCreated.view.sessionId, alice, navigated.view.revision, "normal-bins-3"),
    ).rejects.toMatchObject({
      status: 409,
      code: "quota_exceeded",
      message: "Bins quota is full.",
      details: { quotaId: "bins", label: "Bins quota", limit: 2, used: 2, remaining: 0, fieldKey: "service" },
    });
    expect(onSubmit).toHaveBeenCalledTimes(2);

    // New offline submission for the full quota is rejected too.
    await expect(
      service.submitOffline("quota-survey", alice, {
        clientSubmissionId: "offline-bins-2",
        values: { name: "Ada", service: "bins" },
        formVersion: "v1",
      }),
    ).rejects.toMatchObject({ status: 409, code: "quota_exceeded", details: { quotaId: "bins", used: 2, limit: 2 } });
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect((await store.listSubmissions({ formId: "quota-survey" }))?.total).toBe(2);

    // A different quota branch still has capacity.
    const roads = await service.submitOffline("quota-survey", alice, {
      clientSubmissionId: "offline-roads",
      values: { name: "Ada", service: "roads" },
      formVersion: "v1",
    });
    expect(roads.ok).toBe(true);
    expect(onSubmit).toHaveBeenCalledTimes(3);
    await expect(submitNormal(service, "roads", "normal-roads-2")).rejects.toMatchObject({
      status: 409,
      code: "quota_exceeded",
      details: { quotaId: "roads", limit: 1, used: 1, remaining: 0 },
    });
    expect((await store.listSubmissions({ formId: "quota-survey" }))?.total).toBe(3);
  });

  it("enforces weighted quotas with weight fields and static weights without overshooting capacity", async () => {
    const { store, service, onSubmit } = createFixture();
    const form = quotaForm();
    form.sections[0]!.fields.push({ key: "households", type: "number", label: "Households" });
    form.metadata = {
      ...(form.metadata ?? {}),
      extensions: {
        ...(form.metadata?.extensions ?? {}),
        survey: {
          quotas: [
            {
              id: "households",
              label: "Household capacity",
              fieldKey: "service",
              value: "bins",
              limit: 10,
              weightField: "households",
              message: "Household quota is full.",
            },
            { id: "roads-seats", fieldKey: "service", value: "roads", limit: 5, weight: 2 },
          ],
        },
      },
    };
    await service.publishForm(form, { version: "v1" });
    const submit = (id: string, serviceValue: string, households?: number) =>
      service.submitOffline("quota-survey", alice, {
        clientSubmissionId: id,
        values: { name: "Ada", service: serviceValue, ...(households !== undefined ? { households } : {}) },
        formVersion: "v1",
      });

    // First 6-household response fits; a 5-household response would exceed 10 and is rejected.
    expect((await submit("bins-6", "bins", 6)).ok).toBe(true);
    await expect(submit("bins-5", "bins", 5)).rejects.toMatchObject({
      status: 409,
      code: "quota_exceeded",
      message: "Household quota is full.",
      details: { quotaId: "households", label: "Household capacity", limit: 10, used: 6, weight: 5, weighted: true, remaining: 4 },
    });
    // A 4-household response exactly fills capacity; another is rejected.
    expect((await submit("bins-4", "bins", 4)).ok).toBe(true);
    await expect(submit("bins-1", "bins", 1)).rejects.toMatchObject({
      status: 409,
      code: "quota_exceeded",
      details: { quotaId: "households", used: 10, limit: 10, remaining: 0, weighted: true },
    });
    // Static weight 2 per roads match allows 2 responses (4 units) and rejects the third (6 > 5).
    expect((await submit("roads-1", "roads")).ok).toBe(true);
    expect((await submit("roads-2", "roads")).ok).toBe(true);
    await expect(submit("roads-3", "roads")).rejects.toMatchObject({
      status: 409,
      code: "quota_exceeded",
      details: { quotaId: "roads-seats", limit: 5, used: 4, weight: 2, weighted: true, remaining: 1 },
    });
    expect(onSubmit).toHaveBeenCalledTimes(4);
    expect((await store.listSubmissions({ formId: "quota-survey" }))?.total).toBe(4);
  });

  it("enforces range, exclusion, substring and comparison quota operators on offline submissions", async () => {
    const { store, service, onSubmit } = createFixture();
    const form = quotaForm();
    form.sections[0]!.fields.push(
      { key: "age", type: "number", label: "Age" },
      { key: "comment", type: "text", label: "Comment" },
    );
    form.metadata = {
      ...(form.metadata ?? {}),
      extensions: {
        ...(form.metadata?.extensions ?? {}),
        survey: {
          quotas: [
            {
              id: "middle-aged",
              label: "Middle-aged quota",
              fieldKey: "age",
              operator: "between",
              value: ["30", "39"],
              limit: 1,
              message: "Middle-aged quota full.",
            },
            { id: "adults", fieldKey: "age", operator: "greaterOrEqual", value: "18", limit: 1, message: "Adults quota full." },
            { id: "non-bins", fieldKey: "service", operator: "notIn", value: ["bins"], limit: 2, message: "Only two non-bins responses." },
            { id: "pothole", fieldKey: "comment", operator: "contains", value: "pothole", limit: 1, message: "Pothole quota full." },
          ],
        },
      },
    };
    await service.publishForm(form, { version: "v1" });
    const submit = (id: string, values: Record<string, unknown>) =>
      service.submitOffline("quota-survey", alice, {
        clientSubmissionId: id,
        values: { name: "Ada", ...values },
        formVersion: "v1",
      });

    // First non-bins response has capacity for non-bins but no numeric/pothole quotas.
    expect((await submit("op-1", { service: "roads", age: 17, comment: "clean" })).ok).toBe(true);
    // 35 is inside between [30,39], >= 18 and matches the case-insensitive pothole substring.
    expect((await submit("op-2", { service: "bins", age: 35, comment: "A Pothole on the road" })).ok).toBe(true);
    await expect(submit("op-3", { service: "bins", age: 31, comment: "clean" })).rejects.toMatchObject({
      status: 409,
      code: "quota_exceeded",
      message: "Middle-aged quota full.",
      details: { quotaId: "middle-aged", used: 1, limit: 1, remaining: 0 },
    });
    await expect(submit("op-4", { service: "bins", age: 25, comment: "clean" })).rejects.toMatchObject({
      status: 409,
      code: "quota_exceeded",
      message: "Adults quota full.",
      details: { quotaId: "adults", used: 1, limit: 1, remaining: 0 },
    });
    await expect(submit("op-5", { service: "bins", age: 10, comment: "POTHOLE again" })).rejects.toMatchObject({
      status: 409,
      code: "quota_exceeded",
      message: "Pothole quota full.",
      details: { quotaId: "pothole", used: 1, limit: 1, remaining: 0 },
    });
    // Second non-bins response exactly fills its capacity; the next is rejected.
    expect((await submit("op-6", { service: "roads", age: 17, comment: "clean" })).ok).toBe(true);
    await expect(submit("op-7", { service: "roads", age: 17, comment: "clean" })).rejects.toMatchObject({
      status: 409,
      code: "quota_exceeded",
      message: "Only two non-bins responses.",
      details: { quotaId: "non-bins", used: 2, limit: 2, remaining: 0 },
    });
    expect(onSubmit).toHaveBeenCalledTimes(3);
    expect((await store.listSubmissions({ formId: "quota-survey" }))?.total).toBe(3);
  });

  it("does not enforce quotas when no quota matches and supports legacy stores without listSubmissions", async () => {
    const store = new MemoryFormAuthorityStore();
    const service = new FormAuthorityService({
      store,
      onSubmit: async () => ({ reference: "Q-2" }),
      now: () => new Date("2026-12-24T12:00:00.000Z"),
    });
    await service.publishForm(
      withSurveyCapabilityConfig(
        {
          ...quotaForm(),
          metadata: undefined,
        },
        { quotas: [{ id: "roads", fieldKey: "service", value: "roads", limit: 1 }] },
      ),
      { version: "v1" },
    );
    // First submission matching quota fills it.
    expect((await service.submitOffline("quota-survey", alice, { clientSubmissionId: "a", values: { name: "Ada", service: "roads" }, formVersion: "v1" })).ok).toBe(true);
    await expect(
      service.submitOffline("quota-survey", alice, { clientSubmissionId: "b", values: { name: "Ada", service: "roads" }, formVersion: "v1" }),
    ).rejects.toBeInstanceOf(FormAuthorityError);
    // Non-matching value is unaffected.
    expect(
      (await service.submitOffline("quota-survey", alice, { clientSubmissionId: "c", values: { name: "Ada", service: "bins" }, formVersion: "v1" })).ok,
    ).toBe(true);
  });
});
