import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormDefinition } from "@crownforms/core";
import { createCrownFormsHost, type CrownFormsHost, type CrownFormsHostOptions } from "../src";

const hosts: CrownFormsHost[] = [];

function cookiePair(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected a Set-Cookie header.");
  return setCookie.split(";")[0]!;
}

function simpleForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "captcha-form",
    name: "captcha-form",
    title: "Captcha protected form",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [{ key: "name", type: "text", label: "Your name", required: true }],
      },
    ],
  };
}

async function createHost(overrides: Partial<CrownFormsHostOptions> = {}) {
  const host = createCrownFormsHost({
    databasePath: ":memory:",
    outbox: false,
    retention: false,
    ...overrides,
  });
  hosts.push(host);
  host.auth.addGrant({
    scopeType: "global",
    scopeId: "global",
    subjectType: "team",
    subjectId: "anonymous",
    permission: "forms.complete",
  });
  await host.publishForm(simpleForm(), { version: "v1" });
  const listening = await host.listen(0, "127.0.0.1");
  return { host, baseUrl: `http://127.0.0.1:${listening.port}` };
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

describe("host CAPTCHA / bot protection", () => {
  it("advertises CAPTCHA in bootstrap and enforces tokens on session creation and embed API with the mock provider", async () => {
    const { host, baseUrl } = await createHost({
      captcha: { provider: "mock", siteKey: "mock-site", expectedHostname: "forms.example", protect: ["session"] },
    });

    const home = await fetch(`${baseUrl}/`);
    const html = await home.text();
    expect(html).toContain('"captcha":{"provider":"mock","siteKey":"mock-site","required":true,"protect":["session"],"tokenHeader":"x-crownforms-captcha"}');
    const cookie = cookiePair(home);

    const createSession = (headers: Record<string, string> = {}, cookieHeader = cookie) =>
      fetch(`${baseUrl}/v1/forms/captcha-form/sessions`, {
        method: "POST",
        headers: { cookie: cookieHeader, "content-type": "application/json", ...headers },
        body: "{}",
      });

    const missing = await createSession();
    expect(missing.status).toBe(403);
    const missingBody = (await missing.json()) as { error: { code: string; message: string } };
    expect(missingBody.error.code).toBe("captcha_required");
    expect(missingBody.error.message).toMatch(/CAPTCHA/i);

    const failed = await createSession({ "x-crownforms-captcha": "fail" });
    expect(failed.status).toBe(403);
    const failedBody = (await failed.json()) as { error: { code: string; details?: { errorCodes?: string[] } } };
    expect(failedBody.error.code).toBe("captcha_failed");
    expect(failedBody.error.details?.errorCodes).toEqual(["mock-failed"]);

    // Wrong hostname fails when expectedHostname is configured.
    const wrongHost = await createSession({ "x-crownforms-captcha": "pass:host=evil.example" });
    expect(wrongHost.status).toBe(403);
    expect(((await wrongHost.json()) as { error: { details?: { errorCodes?: string[] } } }).error.details?.errorCodes).toEqual(["hostname-mismatch"]);

    const created = await createSession({ "x-crownforms-captcha": "pass:host=forms.example" });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { view: { sessionId: string; revision: number } };
    expect(createdBody.view.sessionId).toBeTruthy();

    const audit = host.audit?.list({ limit: 20 }) ?? [];
    expect(audit.some((entry) => entry.action === "captcha.required" && entry.status === 403)).toBe(true);
    expect(audit.some((entry) => entry.action === "captcha.failed" && entry.status === 403 && entry.metadata.errorCodes != null)).toBe(true);
    expect(audit.some((entry) => entry.action === "captcha.verified" && entry.status === 200)).toBe(true);
    // Tokens are never written to the audit log.
    expect(JSON.stringify(audit)).not.toContain("pass:host=forms.example");

    // Embedded form API is protected too (same host gate).
    const embedPage = await fetch(`${baseUrl}/embed/forms/captcha-form`);
    expect(embedPage.status).toBe(200);
    const embedHtml = await embedPage.text();
    expect(embedHtml).toContain('"captcha":{"provider":"mock"');
    const embedMissing = await fetch(`${baseUrl}/embed/api/v1/forms/captcha-form/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(embedMissing.status).toBe(403);
    expect(((await embedMissing.json()) as { error: { code: string } }).error.code).toBe("captcha_required");
    const embedCreated = await fetch(`${baseUrl}/embed/api/v1/forms/captcha-form/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-crownforms-captcha": "pass:embed" },
      body: "{}",
    });
    expect(embedCreated.status).toBe(201);
  });

  it("can protect submission separately and enforces custom token headers", async () => {
    const { host, baseUrl } = await createHost({
      captcha: { provider: "mock", siteKey: "mock-site", protect: ["submit"], tokenHeader: "x-bot-check" },
    });
    const home = await fetch(`${baseUrl}/`);
    expect(await home.text()).toContain('"tokenHeader":"x-bot-check"');
    const cookie = cookiePair(home);

    // Session creation is not protected in submit-only mode.
    const created = await fetch(`${baseUrl}/v1/forms/captcha-form/sessions`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: "{}",
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { view: { sessionId: string; revision: number } };
    const sessionId = createdBody.view.sessionId;
    const applied = await fetch(`${baseUrl}/v1/sessions/${sessionId}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ revision: createdBody.view.revision, changes: { name: "Ada" } }),
    });
    expect(applied.status).toBe(200);
    const appliedBody = (await applied.json()) as { view: { revision: number } };
    const revision = appliedBody.view.revision;

    const submit = (headers: Record<string, string> = {}) =>
      fetch(`${baseUrl}/v1/sessions/${sessionId}/submit`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json", ...headers },
        body: JSON.stringify({ revision }),
      });

    const missing = await submit();
    expect(missing.status).toBe(403);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("captcha_required");
    const staleHeader = await submit({ "x-captcha": "pass:wrong-header" });
    expect(staleHeader.status).toBe(403);
    const failed = await submit({ "x-bot-check": "fail" });
    expect(failed.status).toBe(403);
    expect(((await failed.json()) as { error: { code: string } }).error.code).toBe("captcha_failed");
    const succeeded = await submit({ "x-bot-check": "pass:submit" });
    expect(succeeded.status).toBe(200);
    const submittedBody = (await succeeded.json()) as { view: { phase: string; sessionId: string } };
    expect(submittedBody.view.phase).toBe("success");
    expect(await host.service.getSession(sessionId, { id: cookie.split("=")[1]! })).toBeTruthy();
  });

  it("verifies real provider tokens via injected fetch with configured hostname/minScore and handles provider failures", async () => {
    const responses: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://captcha.mock/turnstile");
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("secret")).toBe("turnstile-secret");
      expect(body.get("response")).toBe("token-abc");
      const next = responses.shift() ?? { success: true };
      return new Response(JSON.stringify(next), { status: 200, headers: { "content-type": "application/json" } });
    });
    const { host, baseUrl } = await createHost({
      captcha: {
        provider: "turnstile",
        siteKey: "site-key",
        secret: "turnstile-secret",
        verifyUrl: "https://captcha.mock/turnstile",
        expectedHostname: "forms.example.gov.uk",
        expectedAction: "session",
        minScore: 0.5,
        fetch: fetchMock as unknown as typeof fetch,
      },
    });
    const home = await fetch(`${baseUrl}/`);
    const cookie = cookiePair(home);
    const create = (token: string) =>
      fetch(`${baseUrl}/v1/forms/captcha-form/sessions`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json", "x-crownforms-captcha": token },
        body: "{}",
      });

    responses.push({ success: true, hostname: "forms.example.gov.uk", action: "session", score: 0.9, "challenge_ts": "2026-12-24T10:00:00Z" });
    expect((await create("token-abc")).status).toBe(201);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    responses.push({ success: true, hostname: "evil.example", action: "other", score: 0.2 });
    const mismatch = await create("token-abc");
    expect(mismatch.status).toBe(403);
    const mismatchBody = (await mismatch.json()) as { error: { code: string; details?: { errorCodes?: string[] } } };
    expect(mismatchBody.error.code).toBe("captcha_failed");
    expect(mismatchBody.error.details?.errorCodes).toEqual(["hostname-mismatch", "action-mismatch", "score-below-threshold"]);

    responses.push({ success: false, "error-codes": ["invalid-input-response"] });
    const providerRejected = await create("token-abc");
    expect(providerRejected.status).toBe(403);
    expect(((await providerRejected.json()) as { error: { code: string } }).error.code).toBe("captcha_failed");

    // Network failure fails closed (no session created) unless a custom verify is used.
    fetchMock.mockRejectedValueOnce(new TypeError("network down"));
    const networkError = await create("token-abc");
    expect(networkError.status).toBe(403);
    expect(((await networkError.json()) as { error: { code: string } }).error.code).toBe("captcha_failed");

    const audit = host.audit?.list({ limit: 20 }) ?? [];
    expect(audit.filter((entry) => entry.action === "captcha.failed").length).toBeGreaterThanOrEqual(3);
  });

  it("supports custom verification hooks and rejects unsafe provider configuration", async () => {
    expect(() =>
      createCrownFormsHost({
        databasePath: ":memory:",
        outbox: false,
        retention: false,
        captcha: { provider: "turnstile", siteKey: "key" },
      }),
    ).toThrow(/captcha\.secret/);

    const verify = vi.fn(async ({ token }: { token: string }) => token === "custom-good");
    const { host, baseUrl } = await createHost({
      captcha: {
        provider: "turnstile",
        siteKey: "key",
        secret: "unused",
        verify,
        protect: ["session"],
        required: true,
      },
    });
    const cookie = cookiePair(await fetch(`${baseUrl}/`));
    const create = (token: string) =>
      fetch(`${baseUrl}/v1/forms/captcha-form/sessions`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json", "x-crownforms-captcha": token },
        body: "{}",
      });
    const bad = await create("custom-bad");
    expect(bad.status).toBe(403);
    const good = await create("custom-good");
    expect(good.status).toBe(201);
    expect(verify).toHaveBeenCalledWith(expect.objectContaining({ token: "custom-good", action: "session", formId: "captcha-form" }));
    expect(host.audit?.list({ action: "captcha.verified" }).length).toBe(1);
  });

  it("supports per-form CAPTCHA overrides, submission-only protection, optional host defaults, validation and admin metadata", async () => {
    const { baseUrl } = await createHost({
      captcha: { provider: "mock", siteKey: "mock-site", protect: ["session"] },
    });
    const adminLoginResponse = await fetch(`${baseUrl}/admin/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "Ada Admin", email: "ada@example.gov.uk" }),
    });
    expect(adminLoginResponse.status).toBe(200);
    const adminCookie = cookiePair(adminLoginResponse);
    const patchAccess = (baseUrlForHost: string, cookie: string, body: unknown) =>
      fetch(`${baseUrlForHost}/admin/api/forms/captcha-form/access`, {
        method: "PATCH",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const meta = (await (
      await fetch(`${baseUrl}/admin/api/access/meta`, { headers: { cookie: adminCookie } })
    ).json()) as { captcha?: Record<string, unknown> };
    expect(meta.captcha).toEqual({ available: true, provider: "mock", required: true, protect: ["session"] });
    const detail = (await (
      await fetch(`${baseUrl}/admin/api/forms/captcha-form`, { headers: { cookie: adminCookie } })
    ).json()) as { settings: { captcha: unknown } };
    expect(detail.settings.captcha).toEqual({ mode: "inherit", protect: [] });

    // Inherit uses the host global gate.
    let publicHtml = await (await fetch(`${baseUrl}/forms/captcha-form`)).text();
    expect(publicHtml).toContain('"captcha":{"provider":"mock","siteKey":"mock-site","required":true,"protect":["session"]');
    const cookie = cookiePair(await fetch(`${baseUrl}/`));

    // Turn CAPTCHA off for this service only.
    const offPatch = await patchAccess(baseUrl, adminCookie, { captcha: { mode: "off" } });
    expect(offPatch.status).toBe(200);
    expect(((await offPatch.json()) as { settings: { captcha: unknown } }).settings.captcha).toEqual({
      mode: "off",
      protect: [],
    });
    publicHtml = await (await fetch(`${baseUrl}/forms/captcha-form`)).text();
    expect(publicHtml).not.toContain('"captcha":');
    const offSession = await fetch(`${baseUrl}/v1/forms/captcha-form/sessions`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: "{}",
    });
    expect(offSession.status).toBe(201);

    // Require CAPTCHA on final submission only: sessions are open, submission needs a token.
    const submitOnlyPatch = await patchAccess(baseUrl, adminCookie, { captcha: { mode: "on", protect: ["submit"] } });
    expect(submitOnlyPatch.status).toBe(200);
    expect(((await submitOnlyPatch.json()) as { settings: { captcha: unknown } }).settings.captcha).toEqual({
      mode: "on",
      protect: ["submit"],
    });
    publicHtml = await (await fetch(`${baseUrl}/forms/captcha-form`)).text();
    expect(publicHtml).toContain('"required":true,"protect":["submit"]');
    const sessionResponse = await fetch(`${baseUrl}/v1/forms/captcha-form/sessions`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: "{}",
    });
    expect(sessionResponse.status).toBe(201);
    const sessionBody = (await sessionResponse.json()) as { view: { sessionId: string; revision: number } };
    const sessionId = sessionBody.view.sessionId;
    const updatedSession = await fetch(`${baseUrl}/v1/sessions/${sessionId}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ revision: sessionBody.view.revision, changes: { name: "Ada" } }),
    });
    expect(updatedSession.status).toBe(200);
    const updatedBody = (await updatedSession.json()) as { view: { revision: number } };
    const submit = (headers: Record<string, string> = {}) =>
      fetch(`${baseUrl}/v1/sessions/${sessionId}/submit`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json", ...headers },
        body: JSON.stringify({ revision: updatedBody.view.revision }),
      });
    const missingSubmit = await submit();
    expect(missingSubmit.status).toBe(403);
    expect(((await missingSubmit.json()) as { error: { code: string } }).error.code).toBe("captcha_required");
    const goodSubmit = await submit({ "x-crownforms-captcha": "pass:submit" });
    expect(goodSubmit.status).toBe(200);

    // Mode "on" without an explicit protect list defaults to protecting session creation.
    const defaultProtectPatch = await patchAccess(baseUrl, adminCookie, { captcha: { mode: "on" } });
    expect(defaultProtectPatch.status).toBe(200);
    expect(((await defaultProtectPatch.json()) as { settings: { captcha: unknown } }).settings.captcha).toEqual({
      mode: "on",
      protect: ["session"],
    });
    const gatedSession = await fetch(`${baseUrl}/v1/forms/captcha-form/sessions`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: "{}",
    });
    expect(gatedSession.status).toBe(403);
    const solvedSession = await fetch(`${baseUrl}/v1/forms/captcha-form/sessions`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", "x-crownforms-captcha": "pass:session" },
      body: "{}",
    });
    expect(solvedSession.status).toBe(201);

    // Invalid settings are rejected; null resets to inherit.
    for (const invalid of [{ mode: "always" }, { mode: "on", protect: "session" }, { mode: "on", protect: ["other"] }]) {
      const bad = await patchAccess(baseUrl, adminCookie, { captcha: invalid });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: { code: string } }).error.code).toBe("invalid_captcha_settings");
    }
    const reset = await patchAccess(baseUrl, adminCookie, { captcha: null });
    expect(reset.status).toBe(200);
    expect(((await reset.json()) as { settings: { captcha: unknown } }).settings.captcha).toEqual({
      mode: "inherit",
      protect: [],
    });

    // Hosts without CAPTCHA report it unavailable and reject enabling per form.
    const plain = await createHost();
    const plainLogin = await fetch(`${plain.baseUrl}/admin/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "Plain Admin", email: "plain@example.gov.uk" }),
    });
    const plainCookie = cookiePair(plainLogin);
    const plainMeta = (await (
      await fetch(`${plain.baseUrl}/admin/api/access/meta`, { headers: { cookie: plainCookie } })
    ).json()) as { captcha?: Record<string, unknown> };
    expect(plainMeta.captcha).toEqual({ available: false, required: false, protect: ["session"] });
    const rejectEnable = await patchAccess(plain.baseUrl, plainCookie, { captcha: { mode: "on" } });
    expect(rejectEnable.status).toBe(400);
    expect(((await rejectEnable.json()) as { error: { code: string } }).error.code).toBe("captcha_unavailable");

    // A host configured with optional CAPTCHA can still be overridden to enforce per form.
    const optional = await createHost({
      captcha: { provider: "mock", siteKey: "mock-site", required: false },
    });
    const optionalLogin = await fetch(`${optional.baseUrl}/admin/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "Optional Admin", email: "optional@example.gov.uk" }),
    });
    const optionalCookie = cookiePair(optionalLogin);
    const optionalPatch = await patchAccess(optional.baseUrl, optionalCookie, {
      captcha: { mode: "on", protect: ["submit"] },
    });
    expect(optionalPatch.status).toBe(200);
    expect(((await optionalPatch.json()) as { settings: { captcha: unknown } }).settings.captcha).toEqual({
      mode: "on",
      protect: ["submit"],
    });
    const optionalHtml = await (await fetch(`${optional.baseUrl}/forms/captcha-form`)).text();
    expect(optionalHtml).toContain('"required":true,"protect":["submit"]');
    const optionalAnonymousCookie = cookiePair(await fetch(`${optional.baseUrl}/`));
    const optionalSession = await fetch(`${optional.baseUrl}/v1/forms/captcha-form/sessions`, {
      method: "POST",
      headers: { cookie: optionalAnonymousCookie, "content-type": "application/json" },
      body: "{}",
    });
    expect(optionalSession.status).toBe(201);
  });

  it("does not advertise or require CAPTCHA when omitted; optional required=false only advertises the widget", async () => {
    const plain = await createHost();
    const html = await (await fetch(`${plain.baseUrl}/`)).text();
    expect(html).not.toContain('"captcha":');
    const cookie = cookiePair(await fetch(`${plain.baseUrl}/`));
    const created = await fetch(`${plain.baseUrl}/v1/forms/captcha-form/sessions`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: "{}",
    });
    expect(created.status).toBe(201);
    await plain.host.close();

    const optional = await createHost({
      captcha: { provider: "mock", siteKey: "mock-site", required: false },
    });
    const optionalHtml = await (await fetch(`${optional.baseUrl}/`)).text();
    expect(optionalHtml).toContain('"captcha":{"provider":"mock","siteKey":"mock-site","required":false');
    const optionalCookie = cookiePair(await fetch(`${optional.baseUrl}/`));
    const optionalCreated = await fetch(`${optional.baseUrl}/v1/forms/captcha-form/sessions`, {
      method: "POST",
      headers: { cookie: optionalCookie, "content-type": "application/json" },
      body: "{}",
    });
    expect(optionalCreated.status).toBe(201);
  });
});
