import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  MfaError,
  MfaService,
  base32Decode,
  base32Encode,
  buildOtpauthUrl,
  createCrownFormsHost,
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  totpCode,
  verifyTotpCode,
  type CrownFormsHost,
  type CrownFormsHostOptions,
} from "../src";

const hosts: CrownFormsHost[] = [];

function cookiePair(response: Response, name?: string): string {
  const setCookie = response.headers.getSetCookie?.() ?? [response.headers.get("set-cookie") ?? ""];
  const found = name ? setCookie.find((cookie) => cookie.startsWith(`${name}=`)) : setCookie.find((cookie) => cookie.includes("="));
  if (!found) throw new Error(`Expected a Set-Cookie header${name ? ` for ${name}` : ""}.`);
  return found.split(";")[0]!;
}

async function adminLogin(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/admin/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: "Ada Admin", email: "ada@example.gov.uk" }),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

async function createHost(overrides: Partial<CrownFormsHostOptions> = {}) {
  const host = createCrownFormsHost({
    databasePath: ":memory:",
    outbox: false,
    retention: false,
    ...overrides,
  });
  hosts.push(host);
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

describe("TOTP helpers", () => {
  it("matches RFC 6238 SHA-1 test vectors and verifies within the time window", () => {
    // RFC 6238 Appendix B SHA-1 secret: ASCII "12345678901234567890".
    const secret = base32Encode(Buffer.from("12345678901234567890", "ascii"));
    expect(secret).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(base32Decode(secret).toString("ascii")).toBe("12345678901234567890");
    const vectors: Array<[number, string]> = [
      [59, "94287082"],
      [1111111109, "07081804"],
      [1111111111, "14050471"],
      [1234567890, "89005924"],
      [2000000000, "69279037"],
      [20000000000, "65353130"],
    ];
    for (const [seconds, expected] of vectors) {
      expect(totpCode(secret, seconds * 1000, { digits: 8 })).toBe(expected);
      expect(verifyTotpCode(secret, expected, seconds * 1000, { digits: 8, window: 0 })).toBe(true);
    }
    // Window accepts adjacent steps but rejects codes outside it.
    const now = 1111111111 * 1000;
    const previous = totpCode(secret, now - 30_000, { digits: 8 });
    expect(verifyTotpCode(secret, previous, now, { digits: 8, window: 1 })).toBe(true);
    expect(verifyTotpCode(secret, previous, now, { digits: 8, window: 0 })).toBe(false);
    expect(verifyTotpCode(secret, "00000000", now, { digits: 8, window: 1 })).toBe(false);
    expect(verifyTotpCode(secret, "not-a-code", now, { digits: 8 })).toBe(false);
    const six = totpCode(secret, now);
    expect(six).toMatch(/^\d{6}$/);
    expect(verifyTotpCode(secret, `${six.slice(0, 3)} ${six.slice(3)}`, now)).toBe(true);

    const generated = generateTotpSecret();
    expect(generated).toMatch(/^[A-Z2-7]+$/);
    expect(generated.length).toBe(32);
    const url = buildOtpauthUrl({ secret: generated, issuer: "CrownForms Test", accountName: "ada@example.gov.uk" });
    expect(url).toMatch(/^otpauth:\/\/totp\/CrownForms%20Test:ada%40example.gov.uk\?/);
    expect(url).toContain(`secret=${generated}`);
    expect(url).toContain("issuer=CrownForms+Test");
    expect(url).toContain("algorithm=SHA1");
    expect(url).toContain("digits=6");
    expect(url).toContain("period=30");
    const recovery = generateRecoveryCodes(8);
    expect(new Set(recovery).size).toBe(8);
    expect(recovery.every((code) => /^[A-Z2-7]{5}-[A-Z2-7]{5}$/.test(code))).toBe(true);
    expect(normalizeRecoveryCode(recovery[0]!.toLowerCase().replace("-", " "))).toBe(recovery[0]!.replace("-", ""));
  });
});

describe("MfaService", () => {
  it("enrolls, confirms, verifies TOTP and recovery codes, locks out and manages assertions", () => {
    const db = new DatabaseSync(":memory:");
    let now = new Date("2026-12-24T12:00:00.000Z");
    try {
      const service = new MfaService(db, {
        now: () => now,
        issuer: "Test Issuer",
        window: 1,
        stepUpTtlMs: 60_000,
        maxFailedAttempts: 3,
        lockoutMs: 30_000,
        recoveryCodeCount: 3,
      });
      expect(service.status("user-1")).toEqual({ enrolled: false, confirmed: false });
      expect(() => service.verify("user-1", "123456")).toThrowError(MfaError);
      expect(() => service.confirm("user-1", "123456")).toThrowError(/not set up/i);

      const enrollment = service.enroll("user-1", "ada@example.gov.uk");
      expect(enrollment.secret).toMatch(/^[A-Z2-7]+$/);
      expect(enrollment.otpauthUrl).toContain("issuer=Test+Issuer");
      expect(enrollment.recoveryCodes).toHaveLength(3);
      expect(service.status("user-1")).toEqual({ enrolled: true, confirmed: false });
      expect(() => service.enroll("user-1", "ada@example.gov.uk")).not.toThrow();
      // Re-enrolling replaces the pending secret and recovery codes.
      const pendingAgain = service.enroll("user-1", "ada@example.gov.uk");
      expect(pendingAgain.secret).toBeTruthy();

      // Confirmation requires a valid TOTP code; failures count towards lockout.
      let secret = pendingAgain.secret;
      let code = totpCode(secret, now.getTime());
      expect(() => service.confirm("user-1", "000000")).toThrowError(/invalid/i);
      expect(service.status("user-1").confirmed).toBe(false);
      const confirmed = service.confirm("user-1", code);
      expect(confirmed).toEqual({ enrolled: true, confirmed: true });
      expect(() => service.enroll("user-1")).toThrowError(/already enabled/i);

      // Verify TOTP, including the +/-1 step window.
      expect(service.verify("user-1", totpCode(secret, now.getTime()))).toEqual({ ok: true, method: "totp" });
      expect(service.verify("user-1", totpCode(secret, now.getTime() - 30_000))).toEqual({ ok: true, method: "totp" });
      expect(service.recoveryCodesRemaining("user-1")).toBe(3);

      // Recovery codes are single-use and case/format insensitive.
      const recovery = pendingAgain.recoveryCodes[0]!;
      expect(service.verify("user-1", recovery.toLowerCase().replace("-", " "))).toEqual({ ok: true, method: "recovery" });
      expect(service.recoveryCodesRemaining("user-1")).toBe(2);
      expect(() => service.verify("user-1", recovery)).toThrowError(/invalid/i);

      // Repeated failures lock the factor temporarily.
      now = new Date(now.getTime() + 60_000);
      expect(() => service.verify("user-1", "000000")).toThrowError(/invalid/i);
      expect(() => service.verify("user-1", "000000")).toThrowError(/too many/i);
      const locked = service.status("user-1");
      expect(locked.lockedUntil).toBeTruthy();
      expect(() => service.verify("user-1", totpCode(secret, now.getTime()))).toThrowError(/too many/i);
      now = new Date(Date.parse(locked.lockedUntil!) + 1000);
      expect(service.verify("user-1", totpCode(secret, now.getTime()))).toEqual({ ok: true, method: "totp" });
      expect(service.status("user-1").lockedUntil).toBeUndefined();

      // Step-up assertions are user-bound, expiring and revocable.
      const assertion = service.createAssertion("user-1");
      expect(service.verifyAssertion("user-1", assertion.token)).toBe(true);
      expect(service.verifyAssertion("other-user", assertion.token)).toBe(false);
      expect(service.verifyAssertion("user-1", "wrong-token")).toBe(false);
      service.revokeAssertion(assertion.token);
      expect(service.verifyAssertion("user-1", assertion.token)).toBe(false);
      const expiring = service.createAssertion("user-1");
      expect(service.verifyAssertion("user-1", expiring.token)).toBe(true);
      now = new Date(Date.parse(expiring.expiresAt) + 1000);
      expect(service.verifyAssertion("user-1", expiring.token)).toBe(false);
      const prunable = service.createAssertion("user-1");
      now = new Date(Date.parse(prunable.expiresAt) + 1000);
      expect(service.pruneExpired()).toBeGreaterThanOrEqual(1);

      // Disable clears factor, recovery codes and assertions.
      const activeAssertion = service.createAssertion("user-1");
      expect(service.disable("user-1")).toBe(true);
      expect(service.status("user-1")).toEqual({ enrolled: false, confirmed: false });
      expect(service.recoveryCodesRemaining("user-1")).toBe(0);
      expect(service.verifyAssertion("user-1", activeAssertion.token)).toBe(false);
      expect(service.disable("user-1")).toBe(false);
      void code;
    } finally {
      db.close();
    }
  });
});

describe("host MFA endpoints and step-up policy", () => {
  it("gates global admins, supports enrollment/confirmation/verification, recovery codes and disable", async () => {
    let now = new Date("2026-12-24T12:00:00.000Z");
    const { host, baseUrl } = await createHost({
      service: { now: () => now },
      mfa: {
        issuer: "Crown Host",
        requiredForGlobalAdmin: true,
        stepUpTtlMs: 60_000,
        maxFailedAttempts: 3,
        lockoutMs: 30_000,
        recoveryCodeCount: 3,
      },
    });
    expect(host.mfa).not.toBeNull();
    const adminCookie = await adminLogin(baseUrl);

    const statusBefore = await fetch(`${baseUrl}/admin/api/mfa/status`, { headers: { cookie: adminCookie } });
    expect(statusBefore.status).toBe(200);
    expect(await statusBefore.json()).toMatchObject({
      available: true,
      enabled: false,
      enrolled: false,
      confirmed: false,
      required: true,
      verified: false,
      policy: { requiredForGlobalAdmin: true },
    });

    // All non-MFA admin endpoints require step-up when requiredForGlobalAdmin is on.
    const gatedOverview = await fetch(`${baseUrl}/admin/api/overview`, { headers: { cookie: adminCookie } });
    expect(gatedOverview.status).toBe(403);
    const gatedBody = (await gatedOverview.json()) as { error: { code: string; details: { enrolled: boolean; confirmed: boolean; verified: boolean } } };
    expect(gatedBody.error.code).toBe("mfa_required");
    expect(gatedBody.error.details).toMatchObject({ enrolled: false, confirmed: false, verified: false });

    const enroll = await fetch(`${baseUrl}/admin/api/mfa/enroll`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ accountName: "ada@example.gov.uk" }),
    });
    expect(enroll.status).toBe(200);
    const enrolled = (await enroll.json()) as { secret: string; otpauthUrl: string; recoveryCodes: string[] };
    expect(enrolled.otpauthUrl).toContain("issuer=Crown+Host");
    expect(enrolled.otpauthUrl).toContain("ada%40example.gov.uk");
    expect(enrolled.recoveryCodes).toHaveLength(3);

    // Pending enrollment is advertised but does not satisfy the policy.
    const pendingOverview = await fetch(`${baseUrl}/admin/api/overview`, { headers: { cookie: adminCookie } });
    expect(pendingOverview.status).toBe(403);
    expect(((await pendingOverview.json()) as { error: { details: { enrolled: boolean; confirmed: boolean } } }).error.details).toMatchObject({
      enrolled: true,
      confirmed: false,
    });

    const wrongConfirm = await fetch(`${baseUrl}/admin/api/mfa/confirm`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ code: "000000" }),
    });
    expect(wrongConfirm.status).toBe(401);
    expect(((await wrongConfirm.json()) as { error: { code: string } }).error.code).toBe("mfa_invalid_code");

    const confirm = await fetch(`${baseUrl}/admin/api/mfa/confirm`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ code: totpCode(enrolled.secret, now.getTime()) }),
    });
    expect(confirm.status).toBe(200);
    const confirmed = (await confirm.json()) as { ok: boolean; enabled: boolean; verified: boolean; expiresAt: string };
    expect(confirmed).toMatchObject({ ok: true, enabled: true, verified: true });
    const mfaCookie = cookiePair(confirm, "crownforms_mfa");
    expect(mfaCookie).toMatch(/^crownforms_mfa=/);

    const allowedOverview = await fetch(`${baseUrl}/admin/api/overview`, {
      headers: { cookie: `${adminCookie}; ${mfaCookie}` },
    });
    expect(allowedOverview.status).toBe(200);
    const missingAssertion = await fetch(`${baseUrl}/admin/api/overview`, { headers: { cookie: adminCookie } });
    expect(missingAssertion.status).toBe(403);

    // Verify with a recovery code yields a fresh assertion; the same code cannot be reused.
    const verifyRecovery = await fetch(`${baseUrl}/admin/api/mfa/verify`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ code: enrolled.recoveryCodes[0] }),
    });
    expect(verifyRecovery.status).toBe(200);
    expect(await verifyRecovery.json()).toMatchObject({ ok: true, verified: true, method: "recovery" });
    const reusedRecovery = await fetch(`${baseUrl}/admin/api/mfa/verify`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ code: enrolled.recoveryCodes[0] }),
    });
    expect(reusedRecovery.status).toBe(401);

    // Advance beyond assertion/step TTL: old assertion expires but current TOTP still works.
    now = new Date(now.getTime() + 60_000);
    const expiredAssertion = await fetch(`${baseUrl}/admin/api/overview`, { headers: { cookie: `${adminCookie}; ${mfaCookie}` } });
    expect(expiredAssertion.status).toBe(403);

    // Wrong codes lock the factor after 3 failures (one failure came from the reused recovery code).
    for (const [attempt, expected] of ([401, 429, 429] as const).entries()) {
      const bad = await fetch(`${baseUrl}/admin/api/mfa/verify`, {
        method: "POST",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({ code: "000000" }),
      });
      expect(bad.status, `attempt ${attempt + 1}`).toBe(expected);
    }
    const lockedStatus = await (await fetch(`${baseUrl}/admin/api/mfa/status`, { headers: { cookie: adminCookie } })).json() as { lockedUntil?: string };
    expect(lockedStatus.lockedUntil).toBeTruthy();
    now = new Date(Date.parse(lockedStatus.lockedUntil!) + 1000);

    const verifyGood = await fetch(`${baseUrl}/admin/api/mfa/verify`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ code: totpCode(enrolled.secret, now.getTime()) }),
    });
    expect(verifyGood.status).toBe(200);
    expect(await verifyGood.json()).toMatchObject({ ok: true, verified: true, method: "totp" });
    const freshCookie = cookiePair(verifyGood, "crownforms_mfa");

    // Disable requires a code (or existing assertion) and clears the cookie.
    const disableNoCodeNoAssertion = await fetch(`${baseUrl}/admin/api/mfa/disable`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: "{}",
    });
    expect(disableNoCodeNoAssertion.status).toBe(403);
    const disable = await fetch(`${baseUrl}/admin/api/mfa/disable`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ code: enrolled.recoveryCodes[1] }),
    });
    expect(disable.status).toBe(200);
    expect(await disable.json()).toMatchObject({ ok: true, removed: true });
    expect(disable.headers.get("set-cookie")).toContain("Max-Age=0");
    const statusAfter = await (await fetch(`${baseUrl}/admin/api/mfa/status`, { headers: { cookie: adminCookie } })).json() as { enabled: boolean; recoveryCodesRemaining: number };
    expect(statusAfter).toMatchObject({ enabled: false, recoveryCodesRemaining: 0 });
    expect((await fetch(`${baseUrl}/admin/api/overview`, { headers: { cookie: adminCookie } })).status).toBe(403);
    void freshCookie;

    const audit = host.audit?.list({ limit: 30 }).map((entry) => entry.action) ?? [];
    expect(audit).toEqual(expect.arrayContaining(["mfa.enroll", "mfa.confirm", "mfa.verify", "mfa.disable"]));
    expect(JSON.stringify(host.audit?.list({ limit: 30 }))).not.toContain(enrolled.secret);
  });

  it("regenerates recovery codes only after step-up and validates passkey MFA requests", async () => {
    let now = new Date("2026-12-24T12:00:00.000Z");
    const { host, baseUrl } = await createHost({
      service: { now: () => now },
      mfa: {
        requiredForGlobalAdmin: true,
        stepUpTtlMs: 60_000,
        recoveryCodeCount: 4,
      },
    });
    expect(host.mfa).not.toBeNull();
    expect(host.passkeys).not.toBeNull();
    const adminCookie = await adminLogin(baseUrl);
    const post = (path: string, cookie: string, body: unknown = {}) =>
      fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const initialStatus = (await (
      await fetch(`${baseUrl}/admin/api/mfa/status`, { headers: { cookie: adminCookie } })
    ).json()) as { enabled: boolean; passkeyCount: number; passkeys: unknown[] };
    expect(initialStatus).toMatchObject({ enabled: false, passkeyCount: 0, passkeys: [] });

    // Passkey verification requires an existing passkey and a valid response object.
    const noPasskey = await post("/admin/api/mfa/passkeys/verify/options", adminCookie);
    expect(noPasskey.status).toBe(400);
    expect(((await noPasskey.json()) as { error: { code: string } }).error.code).toBe("passkey_not_enrolled");
    const invalidVerify = await post("/admin/api/mfa/passkeys/verify", adminCookie, { response: {} });
    expect(invalidVerify.status).toBe(400);
    expect(((await invalidVerify.json()) as { error: { code: string } }).error.code).toBe("passkey_invalid_response");
    const invalidRegistration = await post("/admin/api/mfa/passkeys/registration/verify", adminCookie, { response: {} });
    expect(invalidRegistration.status).toBe(400);
    expect(((await invalidRegistration.json()) as { error: { code: string } }).error.code).toBe("passkey_invalid_response");

    const registrationOptions = await post("/admin/api/mfa/passkeys/registration/options", adminCookie);
    expect(registrationOptions.status).toBe(200);
    const creation = (await registrationOptions.json()) as {
      options: { challenge: string; rp: { id: string; name: string }; user: { name: string } };
    };
    expect(creation.options.challenge).toBeTruthy();
    expect(creation.options.rp.id).toBe("127.0.0.1");
    expect(creation.options.rp.name).toBe("CrownForms");
    expect(creation.options.user.name).toBe("ada@example.gov.uk");

    // A well-formed-looking response without a stored challenge is rejected as expired.
    const expiredChallenge = await post("/admin/api/mfa/passkeys/registration/verify", adminCookie, {
      response: {
        id: "abc",
        rawId: "abc",
        type: "public-key",
        response: { clientDataJSON: "e30", attestationObject: "e30" },
      },
    });
    expect(expiredChallenge.status).toBe(400);

    const enrolled = (await (await post("/admin/api/mfa/enroll", adminCookie)).json()) as {
      secret: string;
      recoveryCodes: string[];
    };
    const confirm = await post("/admin/api/mfa/confirm", adminCookie, { code: totpCode(enrolled.secret, now.getTime()) });
    expect(confirm.status).toBe(200);
    const mfaCookie = cookiePair(confirm, "crownforms_mfa");
    const withStepUp = `${adminCookie}; ${mfaCookie}`;

    const regenerateNoStepUp = await post("/admin/api/mfa/recovery-codes/regenerate", adminCookie);
    expect(regenerateNoStepUp.status).toBe(403);
    expect(((await regenerateNoStepUp.json()) as { error: { code: string } }).error.code).toBe("mfa_required");
    const regenerate = await post("/admin/api/mfa/recovery-codes/regenerate", withStepUp);
    expect(regenerate.status).toBe(200);
    const regenerated = (await regenerate.json()) as { ok: boolean; recoveryCodes: string[]; recoveryCodesRemaining: number };
    expect(regenerated.ok).toBe(true);
    expect(regenerated.recoveryCodes).toHaveLength(4);
    expect(regenerated.recoveryCodesRemaining).toBe(4);
    expect(new Set(regenerated.recoveryCodes).size).toBe(4);
    for (const oldCode of enrolled.recoveryCodes) {
      expect(regenerated.recoveryCodes).not.toContain(oldCode);
    }

    // Old codes are invalid immediately; a new code still satisfies step-up once.
    now = new Date(now.getTime() + 60_000);
    const oldCode = await post("/admin/api/mfa/verify", adminCookie, { code: enrolled.recoveryCodes[0] });
    expect(oldCode.status).toBe(401);
    const newCode = await post("/admin/api/mfa/verify", adminCookie, { code: regenerated.recoveryCodes[0] });
    expect(newCode.status).toBe(200);
    expect(await newCode.json()).toMatchObject({ ok: true, verified: true, method: "recovery" });
    const reused = await post("/admin/api/mfa/verify", adminCookie, { code: regenerated.recoveryCodes[0] });
    expect(reused.status).toBe(401);

    const audit = host.audit?.list({ limit: 30 }).map((entry) => entry.action) ?? [];
    expect(audit).toContain("mfa.recovery_codes.regenerate");
    expect(JSON.stringify(host.audit?.list({ limit: 30 }))).not.toContain(regenerated.recoveryCodes[0]!);
  });

  it("supports per-permission step-up policy, custom cookie names, revoke, and disabled MFA status", async () => {
    let now = new Date("2026-12-24T12:00:00.000Z");
    const { host, baseUrl } = await createHost({
      service: { now: () => now },
      mfa: {
        requiredForPermissions: ["operations.manage"],
        cookieName: "custom_mfa",
        stepUpTtlMs: 60_000,
      },
    });
    const adminCookie = await adminLogin(baseUrl);

    // Non-privileged admin reads remain available without step-up.
    expect((await fetch(`${baseUrl}/admin/api/overview`, { headers: { cookie: adminCookie } })).status).toBe(200);
    expect((await fetch(`${baseUrl}/admin/api/audit`, { headers: { cookie: adminCookie } })).status).toBe(200);

    const gatedMutation = await fetch(`${baseUrl}/admin/api/maintenance/prune-sessions`, {
      method: "POST",
      headers: { cookie: adminCookie },
    });
    expect(gatedMutation.status).toBe(403);
    const gatedBody = (await gatedMutation.json()) as { error: { code: string; details: { enrolled: boolean; verified: boolean } } };
    expect(gatedBody.error.code).toBe("mfa_required");
    expect(gatedBody.error.details).toMatchObject({ enrolled: false, verified: false });

    const enrolled = (await (
      await fetch(`${baseUrl}/admin/api/mfa/enroll`, {
        method: "POST",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: "{}",
      })
    ).json()) as { secret: string };
    const confirm = await fetch(`${baseUrl}/admin/api/mfa/confirm`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ code: totpCode(enrolled.secret, now.getTime()) }),
    });
    expect(confirm.status).toBe(200);
    const mfaCookie = cookiePair(confirm, "custom_mfa");
    // Custom cookie name is respected; default cookie is not used.
    expect(confirm.headers.get("set-cookie")).toContain("custom_mfa=");
    expect(confirm.headers.get("set-cookie")).not.toContain("crownforms_mfa=");
    const allowedMutation = await fetch(`${baseUrl}/admin/api/maintenance/prune-sessions`, {
      method: "POST",
      headers: { cookie: `${adminCookie}; ${mfaCookie}` },
    });
    expect(allowedMutation.status).toBe(200);
    expect(await allowedMutation.json()).toMatchObject({ removed: expect.any(Number) });

    // Revoking the assertion cookie removes access to privileged operations.
    const revoke = await fetch(`${baseUrl}/admin/api/mfa/revoke`, {
      method: "POST",
      headers: { cookie: `${adminCookie}; ${mfaCookie}` },
    });
    expect(revoke.status).toBe(200);
    expect(revoke.headers.get("set-cookie")).toContain("custom_mfa=");
    const afterRevoke = await fetch(`${baseUrl}/admin/api/maintenance/prune-sessions`, {
      method: "POST",
      headers: { cookie: `${adminCookie}; ${mfaCookie}` },
    });
    expect(afterRevoke.status).toBe(403);
    // Enrolling is still allowed while MFA is not yet enabled; confirmed enrollment rejects re-enroll.
    const reenroll = await fetch(`${baseUrl}/admin/api/mfa/enroll`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: "{}",
    });
    expect(reenroll.status).toBe(409);
    expect(((await reenroll.json()) as { error: { code: string } }).error.code).toBe("mfa_already_enrolled");
    expect(host.mfa?.status((await fetch(`${baseUrl}/admin/api/session`, { headers: { cookie: adminCookie } }).then((r) => r.json()) as { user: { id: string } }).user.id).confirmed).toBe(true);

    // Disabled host: status reports unavailable and MFA mutations return 404.
    const disabled = await createHost();
    const disabledCookie = await adminLogin(disabled.baseUrl);
    expect(await (await fetch(`${disabled.baseUrl}/admin/api/mfa/status`, { headers: { cookie: disabledCookie } })).json()).toMatchObject({
      available: false,
      enabled: false,
      required: false,
      verified: false,
    });
    const unavailable = await fetch(`${disabled.baseUrl}/admin/api/mfa/enroll`, {
      method: "POST",
      headers: { cookie: disabledCookie, "content-type": "application/json" },
      body: "{}",
    });
    expect(unavailable.status).toBe(404);
    expect(((await unavailable.json()) as { error: { code: string } }).error.code).toBe("mfa_unavailable");
  });
});
