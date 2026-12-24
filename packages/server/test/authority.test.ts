import { describe, expect, it, vi } from "vitest";
import type {
  AuthoritativeFieldView,
  AuthoritativeViewState,
  FormAction,
  FormDefinition,
} from "@crownforms/core";
import {
  FormAuthorityError,
  FormAuthorityService,
  MemoryFormAuthorityStore,
  createFormAuthorityFetchHandler,
  createStructuredLogger,
  hashFormDefinition,
  type FormAuthoritySubmitContext,
  type StructuredLogEntry,
} from "../src";

function sampleForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "benefits",
    name: "benefits",
    title: "Benefits application",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [
          { key: "name", type: "text", label: "Name", required: true },
          { key: "amount", type: "number", label: "Amount", defaultValue: "10" },
          { key: "newsletter", type: "checkbox", label: "Newsletter" },
          { key: "extra", type: "text", label: "Extra details", visibleWhen: "newsletter == true" },
          { key: "total", type: "calculated", label: "Total", formula: "number(amount) * 2" },
          { key: "ref", type: "calculated", label: "Case ref", formula: "token('caseRef')" },
          { key: "secret", type: "hidden", label: "Secret", hidden: true, defaultValue: "hidden-value" },
          { key: "auto", type: "text", label: "Auto" },
          {
            key: "country",
            type: "select",
            label: "Country",
            lookup: { source: "countries", displayField: "label", valueField: "value" },
          },
        ],
      },
      {
        id: "confirm",
        title: "Confirm",
        fields: [{ key: "agree", type: "checkbox", label: "I agree", required: true }],
      },
    ],
    flow: {
      start: "step-details",
      stages: [
        { id: "step-details", title: "Details", type: "form", sectionId: "details", next: "step-confirm" },
        { id: "step-confirm", title: "Confirm", type: "form", sectionId: "confirm", next: "done" },
        {
          id: "done",
          title: "Done",
          type: "confirmation",
          actions: [{ type: "email", title: "Notify team", config: { to: "team@example.gov.uk" } }],
        },
      ],
    },
    metadata: {
      scripts: [
        {
          language: "crownforms/form-script/1",
          source: { vendor: "goss", scriptName: "init" },
          trigger: "load",
          autoRun: true,
          statements: [
            {
              kind: "call",
              method: "setFieldValue",
              args: [
                { kind: "literal", value: "auto" },
                { kind: "literal", value: "from-script" },
              ],
            },
          ],
          unmapped: [],
          issues: [],
        },
      ],
    },
  };
}

function fieldView(view: AuthoritativeViewState, key: string): AuthoritativeFieldView | undefined {
  const all: AuthoritativeFieldView[] = [];
  const visit = (fields: AuthoritativeFieldView[]): void => {
    for (const field of fields) {
      all.push(field);
      if (field.children?.length) visit(field.children);
      for (const instance of field.instances ?? []) visit(instance.fields);
    }
  };
  for (const section of view.sections) visit(section.fields);
  return all.find((field) => field.key === key);
}

function createService(overrides: Partial<ConstructorParameters<typeof FormAuthorityService>[0]> = {}) {
  const onAction = vi.fn(async (_action: FormAction, _context: FormAuthoritySubmitContext) => undefined);
  const onSubmit = vi.fn(async (_context: FormAuthoritySubmitContext) => ({ reference: "SRV-123", message: "Server accepted" }));
  const lookupAdapter = vi.fn(async ({ query }: { query: Record<string, unknown> }) => [
    { label: "United Kingdom", value: "uk" },
    { label: "France", value: "fr" },
    ...(query.only ? [{ label: String(query.only), value: String(query.only) }] : []),
  ]);
  const service = new FormAuthorityService({
    store: new MemoryFormAuthorityStore(),
    lookupAdapter,
    onSubmit,
    onAction,
    now: () => new Date("2026-12-22T12:00:00.000Z"),
    idGenerator: (() => {
      let count = 0;
      return () => `session-${++count}`;
    })(),
    context: (_session, principal) => ({ tokens: { caseRef: `CASE-${principal.id}` } }),
    ...overrides,
  });
  return { service, onAction, onSubmit, lookupAdapter };
}

const alice = { id: "alice" };
const bob = { id: "bob" };

describe("authoritative form service", () => {
  it("publishes immutable versions and returns a stripped public definition", async () => {
    const { service } = createService();
    const definition = sampleForm();
    const published = await service.publishForm(definition, { version: "v1" });
    expect(published.hash).toBe(hashFormDefinition(definition));

    const publicDefinition = await service.getPublicDefinition("benefits");
    expect(publicDefinition.version).toBe("v1");
    const nameField = publicDefinition.definition.sections[0]!.fields.find((field) => field.key === "name")!;
    expect(nameField.required).toBe(true);
    const totalField = publicDefinition.definition.sections[0]!.fields.find((field) => field.key === "total")!;
    expect(totalField.formula).toBeUndefined();
    expect(totalField.type).toBe("calculated");
    const extraField = publicDefinition.definition.sections[0]!.fields.find((field) => field.key === "extra")!;
    expect(extraField.visibleWhen).toBeUndefined();
    expect((publicDefinition.definition as unknown as Record<string, unknown>).metadata).toBeUndefined();
    expect(publicDefinition.definition.flow?.stages.find((stage) => stage.id === "done")?.actions).toBeUndefined();
    expect(publicDefinition.definition.sections[0]!.fields.find((field) => field.key === "country")?.lookup).toEqual({ source: "server" });
    expect(JSON.stringify(publicDefinition.definition)).not.toContain("hidden-value");
    expect(publicDefinition.definition.sections[0]!.fields.some((field) => field.key === "secret")).toBe(false);

    await service.publishForm({ ...definition, title: "Benefits v2" }, { version: "v2" });
    const session = await service.createSession("benefits", alice);
    expect(session.version).toBe("v2");
    await service.publishForm({ ...definition, title: "Benefits v3" }, { version: "v3" });
    // The session stays pinned to v2.
    const loaded = await service.getSession(session.view.sessionId, alice);
    expect(loaded.version).toBe("v2");
    expect(loaded.definition.title).toBe("Benefits v2");
    await expect(
      service.publishForm({ ...definition, title: "Different" }, { version: "v1" }),
    ).rejects.toMatchObject({ code: "version_exists", status: 409 });
  });

  it("creates a session with server defaults, tokens, calculated values and load scripts", async () => {
    const { service } = createService();
    await service.publishForm(sampleForm(), { version: "v1" });
    const created = await service.createSession("benefits", alice);
    const view = created.view;
    expect(view.revision).toBe(1);
    expect(view.phase).toBe("form");
    expect(view.stageId).toBe("step-details");
    expect(view.sectionId).toBe("details");
    expect(view.values.amount).toBe("10");
    expect(view.values.total).toBe(20);
    expect(view.values.ref).toBe("CASE-alice");
    expect(view.values.auto).toBe("from-script");
    expect(view.values.secret).toBeUndefined();
    expect(fieldView(view, "secret")?.visible).toBe(false);
    expect(fieldView(view, "secret")?.value).toBeUndefined();
    expect(fieldView(view, "extra")?.visible).toBe(false);
    // Internal state is not in the public definition.
    expect(JSON.stringify(created.definition)).not.toContain("from-script");
    expect(JSON.stringify(created.definition)).not.toContain("caseRef");
  });

  it("rejects calculated, read-only, hidden, unknown and stale-Revision inputs", async () => {
    const { service } = createService();
    await service.publishForm(sampleForm(), { version: "v1" });
    const created = await service.createSession("benefits", alice);
    const sessionId = created.view.sessionId;

    const rejected = await service.applyInputs(sessionId, alice, created.view.revision, {
      total: 999,
      secret: "tamper",
      extra: "hidden input",
      nonexistent: "x",
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.rejected?.map((entry) => `${entry.fieldKey}:${entry.code}`)).toEqual([
      "total:field_not_writable",
      "secret:field_not_writable",
      "extra:field_hidden",
      "nonexistent:unknown_field",
    ]);
    // Nothing applied; revision unchanged.
    const afterReject = await service.getSession(sessionId, alice);
    expect(afterReject.view.revision).toBe(1);
    expect(afterReject.view.values.total).toBe(20);

    // Fields belonging to later flow steps cannot be sent early.
    const futureField = await service.applyInputs(sessionId, alice, 1, { agree: true });
    expect(futureField.ok).toBe(false);
    expect(futureField.rejected?.[0]?.code).toBe("field_not_on_current_step");

    // Controlling field makes the conditional field visible; calculated values update server-side.
    const applied = await service.applyInputs(sessionId, alice, 1, { newsletter: true, amount: "25" });
    expect(applied.ok).toBe(true);
    expect(applied.view.values.newsletter).toBe(true);
    expect(applied.view.values.total).toBe(50);
    expect(fieldView(applied.view, "extra")?.visible).toBe(true);

    const appliedExtra = await service.applyInputs(sessionId, alice, applied.view.revision, { extra: "visible now" });
    expect(appliedExtra.ok).toBe(true);
    expect(appliedExtra.view.values.extra).toBe("visible now");

    // Stale revision is rejected with the current revision/view.
    await expect(service.applyInputs(sessionId, alice, 1, { amount: "1" })).rejects.toMatchObject({
      status: 409,
      code: "revision_conflict",
    });
    await expect(service.applyInputs(sessionId, bob, appliedExtra.view.revision, { amount: "1" })).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
    });

    // Hiding the controlling field removes the hidden value from returned view and submission payload.
    const hiddenAgain = await service.applyInputs(sessionId, alice, appliedExtra.view.revision, { newsletter: false });
    expect(hiddenAgain.ok).toBe(true);
    expect(hiddenAgain.view.values.extra).toBeUndefined();
    expect(fieldView(hiddenAgain.view, "extra")?.value).toBeUndefined();
    expect(fieldView(hiddenAgain.view, "extra")?.visible).toBe(false);
  });

  it("enforces validation and server-controlled flow navigation", async () => {
    const { service } = createService();
    await service.publishForm(sampleForm(), { version: "v1" });
    const created = await service.createSession("benefits", alice);
    const sessionId = created.view.sessionId;

    // Missing required name blocks next; validation errors are returned with the updated view.
    const blocked = await service.navigate(sessionId, alice, 1, "next");
    expect(blocked.ok).toBe(false);
    expect(blocked.errors?.some((error) => error.fieldKey === "name")).toBe(true);
    expect(blocked.view.sectionId).toBe("details");
    expect(blocked.session.revision).toBe(2);

    // Skipping forward to a later stage is rejected even after the current step is valid.
    const fixed = await service.applyInputs(sessionId, alice, 2, { name: "Ada" });
    expect(fixed.ok).toBe(true);
    const skipped = await service.navigate(sessionId, alice, fixed.view.revision, "goToStage", "step-confirm");
    expect(skipped.ok).toBe(false);
    expect(skipped.rejected?.[0]?.code).toBe("stage_not_available");
    // Validation failure advanced the revision count for the failed navigation attempt.
    const revised = await service.getSession(sessionId, alice);
    const next = await service.navigate(sessionId, alice, revised.view.revision, "next");
    expect(next.ok).toBe(true);
    expect(next.view.stageId).toBe("step-confirm");
    expect(next.view.sectionId).toBe("confirm");

    // Going back is allowed; forward skipping remains impossible.
    const back = await service.navigate(sessionId, alice, next.view.revision, "previous");
    expect(back.ok).toBe(true);
    expect(back.view.sectionId).toBe("details");
    const forwardAgain = await service.navigate(sessionId, alice, back.view.revision, "next");
    expect(forwardAgain.ok).toBe(true);
    const revisit = await service.navigate(sessionId, alice, forwardAgain.view.revision, "goToStage", "step-details");
    expect(revisit.ok).toBe(true);
    expect(revisit.view.sectionId).toBe("details");
  });

  it("walks parallel branches in declared order and exposes branch progress and payload paths", async () => {
    const onSubmit = vi.fn(async (_context: FormAuthoritySubmitContext) => ({ reference: "PAR-1" }));
    const { service } = createService({ onSubmit });
    const parallelForm: FormDefinition = {
      format: "crownforms/form",
      version: "1.0",
      id: "parallel",
      name: "parallel",
      title: "Parallel application",
      sections: [
        { id: "a", title: "Team A", fields: [{ key: "a", type: "text", label: "A", required: true }] },
        { id: "b", title: "Team B", fields: [{ key: "b", type: "text", label: "B", required: true }] },
        { id: "join", title: "Join", fields: [{ key: "joined", type: "text", label: "Joined" }] },
      ],
      flow: {
        start: "parallel",
        stages: [
          {
            id: "parallel",
            title: "Both teams",
            type: "parallel",
            branches: [
              { id: "ba", title: "Branch A", start: "sa" },
              { id: "bb", title: "Branch B", start: "sb" },
            ],
            next: "sjoin",
          },
          { id: "sa", title: "Team A", type: "form", sectionId: "a", next: "sjoin" },
          {
            id: "sb",
            title: "Team B",
            type: "form",
            sectionId: "b",
            next: "sjoin",
            actions: [{ type: "message", title: "Branch B message" }],
          },
          { id: "sjoin", title: "Join", type: "form", sectionId: "join", next: "done" },
          { id: "done", title: "Done", type: "confirmation", next: null },
        ],
      },
    };
    await service.publishForm(parallelForm, { version: "v1" });
    const created = await service.createSession("parallel", alice);
    const sessionId = created.view.sessionId;
    expect(created.view.stageId).toBe("sa");
    expect(created.view.step).toBe(1);
    expect(created.view.totalSteps).toBe(3);
    expect(created.view.progress?.formStageIds).toEqual(["sa", "sb", "sjoin"]);
    expect(created.view.progress?.parallelBranches).toEqual([
      { parallelStageId: "parallel", branchId: "ba", title: "Branch A", startStageId: "sa", path: ["sa"], formStageIds: ["sa"] },
      { parallelStageId: "parallel", branchId: "bb", title: "Branch B", startStageId: "sb", path: ["sb"], formStageIds: ["sb"] },
    ]);

    const appliedA = await service.applyInputs(sessionId, alice, created.view.revision, { a: "A value" });
    const toB = await service.navigate(sessionId, alice, appliedA.view.revision, "next");
    expect(toB.ok).toBe(true);
    expect(toB.view.stageId).toBe("sb");
    expect(toB.view.sectionId).toBe("b");
    expect(toB.view.step).toBe(2);
    expect(toB.view.progress?.parallelBranches).toHaveLength(2);

    const back = await service.navigate(sessionId, alice, toB.view.revision, "previous");
    expect(back.ok).toBe(true);
    expect(back.view.stageId).toBe("sa");
    const forward = await service.navigate(sessionId, alice, back.view.revision, "next");
    expect(forward.ok).toBe(true);
    expect(forward.view.stageId).toBe("sb");

    const appliedB = await service.applyInputs(sessionId, alice, forward.view.revision, { b: "B value" });
    const joined = await service.navigate(sessionId, alice, appliedB.view.revision, "next");
    expect(joined.view.stageId).toBe("sjoin");
    expect(joined.view.step).toBe(3);
    const check = await service.navigate(sessionId, alice, joined.view.revision, "next");
    expect(check.ok).toBe(true);
    expect(check.view.phase).toBe("check");

    const submitted = await service.submit(sessionId, alice, check.session.revision, "parallel-idem");
    expect(submitted.session.status).toBe("submitted");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const payload = onSubmit.mock.calls[0]![0].payload;
    expect(payload.flow).toEqual({
      path: ["parallel", "sa", "sb", "sjoin", "done"],
      branches: [
        { stageId: "parallel", branchId: "ba", title: "Branch A", path: ["sa"] },
        { stageId: "parallel", branchId: "bb", title: "Branch B", path: ["sb"] },
      ],
    });
    expect(payload.actions).toEqual([expect.objectContaining({ type: "message", title: "Branch B message" })]);
  });

  it("runs server lookups with principal/context and blocks hidden lookup fields", async () => {
    const { service, lookupAdapter } = createService();
    await service.publishForm(sampleForm(), { version: "v1" });
    const created = await service.createSession("benefits", alice);
    const sessionId = created.view.sessionId;
    const response = await service.lookup(sessionId, alice, "country", { only: "uk" });
    expect(response.status).toBe("loaded");
    expect(response.choices).toEqual([
      { label: "United Kingdom", value: "uk" },
      { label: "France", value: "fr" },
      { label: "uk", value: "uk" },
    ]);
    expect(lookupAdapter).toHaveBeenCalledTimes(1);
    expect(lookupAdapter.mock.calls[0]![0]).toMatchObject({
      session: expect.objectContaining({ id: sessionId }),
      principal: alice,
      query: { only: "uk" },
    });
    const view = await service.getSession(sessionId, alice);
    expect(fieldView(view.view, "country")?.options).toHaveLength(3);
    await expect(service.lookup(sessionId, bob, "country")).rejects.toMatchObject({ status: 403 });
    await expect(service.lookup(sessionId, alice, "name")).rejects.toMatchObject({ code: "not_a_lookup", status: 400 });
  });

  it("submits authoritatively with server actions, confirmation, idempotency and no hidden values", async () => {
    const { service, onAction, onSubmit } = createService();
    await service.publishForm(sampleForm(), { version: "v1" });
    const created = await service.createSession("benefits", alice);
    const sessionId = created.view.sessionId;
    let response = created;

    // Make the conditional field visible and filled, then hide it before submission.
    let applied = await service.applyInputs(sessionId, alice, response.view.revision, {
      name: "Ada",
      newsletter: true,
      amount: "25",
    });
    expect(applied.ok).toBe(true);
    applied = await service.applyInputs(sessionId, alice, applied.view.revision, { extra: "temporary" });
    expect(applied.ok).toBe(true);
    applied = await service.applyInputs(sessionId, alice, applied.view.revision, { newsletter: false });
    expect(applied.ok).toBe(true);
    let navigated = await service.navigate(sessionId, alice, applied.view.revision, "next");
    expect(navigated.ok).toBe(true);
    expect(navigated.view.sectionId).toBe("confirm");

    // Submitting (or advancing) from the confirm step requires the required agree field.
    const blocked = await service.submit(sessionId, alice, navigated.view.revision, "idem-1");
    expect(blocked.ok).toBe(false);
    expect(blocked.errors?.some((error) => error.fieldKey === "agree")).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
    await expect(service.submit(sessionId, alice, navigated.view.revision, "idem-1")).rejects.toMatchObject({
      status: 409,
      code: "revision_conflict",
    });
    // Failed validation advanced the revision; apply agree on this step and advance to check answers.
    const agreed = await service.applyInputs(sessionId, alice, blocked.session.revision, { agree: true });
    expect(agreed.ok).toBe(true);
    const check = await service.navigate(sessionId, alice, agreed.view.revision, "next");
    expect(check.ok).toBe(true);
    expect(check.view.phase).toBe("check");
    expect(check.view.summary?.some((row) => row.label === "Total" && row.value === "50")).toBe(true);

    const submitted = await service.submit(sessionId, alice, check.view.revision, "idem-1");
    expect(submitted.ok).toBe(true);
    expect(submitted.view.status).toBe("submitted");
    expect(submitted.view.phase).toBe("success");
    expect(submitted.view.confirmation?.reference).toBe("SRV-123");
    expect(submitted.view.confirmation?.message).toBe("Server accepted");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction.mock.calls[0]![0]).toMatchObject({ type: "email", title: "Notify team" });
    expect(onSubmit.mock.calls[0]![0].payload.reference).toBeUndefined();
    expect(onSubmit.mock.calls[0]![0].payload.submittedAt).toBe("2026-12-22T12:00:00.000Z");
    expect(onSubmit.mock.calls[0]![0].payload.values).toMatchObject({
      name: "Ada",
      amount: "25",
      total: 50,
      ref: "CASE-alice",
      newsletter: false,
      agree: true,
      auto: "from-script",
    });
    expect(onSubmit.mock.calls[0]![0].payload.values.extra).toBeUndefined();
    expect(onSubmit.mock.calls[0]![0].payload.values.secret).toBeUndefined();
    expect(onSubmit.mock.calls[0]![0].payload.actions).toHaveLength(1);
    expect(submitted.session.payload?.reference).toBe("SRV-123");

    // Same idempotency key replays the original result without re-running side effects.
    const replay = await service.submit(sessionId, alice, check.view.revision, "idem-1");
    expect(replay.ok).toBe(true);
    expect(replay.view.confirmation?.reference).toBe("SRV-123");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledTimes(1);
    // Different key or further input is rejected after submission.
    await expect(service.submit(sessionId, alice, check.view.revision, "different-key")).rejects.toMatchObject({
      status: 409,
      code: "already_submitted",
    });
    await expect(
      service.applyInputs(sessionId, alice, submitted.session.revision, { name: "Grace" }),
    ).rejects.toMatchObject({ status: 409, code: "session_submitted" });
    await expect(service.navigate(sessionId, alice, submitted.session.revision, "previous")).rejects.toMatchObject({
      status: 409,
      code: "session_submitted",
    });
  });

  it("serves the API through the authenticated fetch handler with correct status codes", async () => {
    const { service } = createService();
    await service.publishForm(sampleForm(), { version: "v1" });
    const handler = createFormAuthorityFetchHandler(service, {
      principal: (request) => {
        const user = request.headers.get("x-user");
        return user ? { id: user } : null;
      },
    });
    const call = async (path: string, init: RequestInit = {}, user = "alice") => {
      const headers = new Headers(init.headers);
      if (user) headers.set("x-user", user);
      if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
      return handler.fetch(new Request(`https://api.test${path}`, { ...init, headers }));
    };

    expect((await call("/v1/forms/benefits/current", {}, "")).status).toBe(401);
    expect((await call("/v1/forms/missing/current")).status).toBe(404);
    const definitionResponse = await call("/v1/forms/benefits/versions/v1");
    expect(definitionResponse.status).toBe(200);
    expect(definitionResponse.headers.get("cache-control")).toBe("no-store");

    const createResponse = await call("/v1/forms/benefits/sessions", { method: "POST", body: "{}" });
    expect(createResponse.status).toBe(201);
    const created = (await createResponse.json()) as { view: AuthoritativeViewState; definition: unknown };
    expect(created.view.sessionId).toBe("session-1");
    expect(JSON.stringify(created.definition)).not.toContain("visibleWhen");

    const patchResponse = await call("/v1/sessions/session-1", {
      method: "PATCH",
      body: JSON.stringify({ revision: 1, changes: { name: "Ada" } }),
    });
    expect(patchResponse.status).toBe(200);
    const patched = (await patchResponse.json()) as { view: AuthoritativeViewState };
    expect(patched.view.revision).toBe(2);
    expect(patched.view.values.name).toBe("Ada");

    const forbiddenInput = await call(
      "/v1/sessions/session-1",
      { method: "PATCH", body: JSON.stringify({ revision: 2, changes: { total: 90 } }) },
      "bob",
    );
    expect(forbiddenInput.status).toBe(403);

    const rejectedInput = await call("/v1/sessions/session-1", {
      method: "PATCH",
      body: JSON.stringify({ revision: 2, changes: { total: 90 } }),
    });
    expect(rejectedInput.status).toBe(422);
    const rejectionBody = (await rejectedInput.json()) as { error: { code: string }; view: AuthoritativeViewState };
    expect(rejectionBody.error.code).toBe("input_rejected");
    expect(rejectionBody.view.values.total).toBe(20);

    const stale = await call("/v1/sessions/session-1", {
      method: "PATCH",
      body: JSON.stringify({ revision: 1, changes: { name: "Stale" } }),
    });
    expect(stale.status).toBe(409);
    const staleBody = (await stale.json()) as { error: { code: string }; view: AuthoritativeViewState };
    expect(staleBody.error.code).toBe("revision_conflict");
    expect(staleBody.view.revision).toBe(2);

    const badJson = await call("/v1/sessions/session-1", { method: "PATCH", body: "{" });
    expect(badJson.status).toBe(400);

    const lookupResponse = await call("/v1/sessions/session-1/lookups/country", { method: "POST", body: '{"only":"fr"}' });
    expect(lookupResponse.status).toBe(200);
    const lookupBody = (await lookupResponse.json()) as { choices: Array<{ value: string }>; status: string };
    expect(lookupBody.status).toBe("loaded");
    expect(lookupBody.choices.map((choice) => choice.value)).toEqual(["uk", "fr", "fr"]);

    const navResponse = await call("/v1/sessions/session-1/navigation", {
      method: "POST",
      body: JSON.stringify({ revision: 2, action: "next" }),
    });
    expect(navResponse.status).toBe(200);
    const afterNav = (await navResponse.json()) as { view: AuthoritativeViewState };
    expect(afterNav.view.stageId).toBe("step-confirm");

    const missingRevision = await call("/v1/sessions/session-1/submit", { method: "POST", body: "{}" });
    expect(missingRevision.status).toBe(400);
    const submitResponse = await call("/v1/sessions/session-1/submit", {
      method: "POST",
      body: JSON.stringify({ revision: afterNav.view.revision, idempotencyKey: "http-key" }),
    });
    expect(submitResponse.status).toBe(422);
    // Same session can be completed through the service then fetched.
    expect((await call("/v1/sessions/session-1")).status).toBe(200);
    expect((await call("/v1/unknown")).status).toBe(404);
  });

  it("traces fetch-handler requests with W3C headers and structured request spans", async () => {
    const { service } = createService();
    await service.publishForm(sampleForm(), { version: "v1" });
    const entries: StructuredLogEntry[] = [];
    const logger = createStructuredLogger({
      level: "debug",
      service: "authority-test",
      sink: (_line, entry) => entries.push(entry),
    });
    const handler = createFormAuthorityFetchHandler(service, {
      principal: (request) => {
        const user = request.headers.get("x-user");
        return user ? { id: user } : null;
      },
      logger,
    });
    const traceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    const response = await handler.fetch(
      new Request("https://api.test/v1/forms/benefits/current", {
        headers: { "x-user": "alice", traceparent, "x-request-id": "req-server-1" },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("x-crownforms-trace-id")).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    const responseTraceparent = response.headers.get("traceparent") ?? "";
    expect(responseTraceparent).toMatch(/^00-4bf92f3577b34da6a3ce929d0e0e4736-[0-9a-f]{16}-01$/);
    const responseSpanId = responseTraceparent.split("-")[2];
    expect(responseSpanId).not.toBe("00f067aa0ba902b7");
    expect(entries.some((entry) => entry.message === "span.start" && entry.operation === "http.request")).toBe(true);
    expect(entries.find((entry) => entry.message === "span.end" && entry.operation === "http.request")).toMatchObject({
      service: "authority-test",
      operation: "http.request",
      kind: "server",
      method: "GET",
      path: "/v1/forms/benefits/current",
      status: 200,
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      parentSpanId: "00f067aa0ba902b7",
      spanId: responseSpanId,
      requestId: "req-server-1",
    });

    const unauthenticated = await handler.fetch(
      new Request("https://api.test/v1/forms/benefits/current"),
    );
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get("x-crownforms-trace-id")).toMatch(/^[0-9a-f]{32}$/);
    expect(entries.find((entry) => entry.path === "/v1/forms/benefits/current" && entry.status === 401)).toMatchObject({
      level: "warn",
      status: 401,
      method: "GET",
    });
  });
});
