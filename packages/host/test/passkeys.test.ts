import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  PasskeyService,
  checkPasskeyAttestationPolicy,
  createCrownFormsHost,
  type CrownFormsHost,
} from "../src";

const hosts: CrownFormsHost[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    try {
      await host.close();
    } catch {
      // Ignore cleanup failures after intentional close.
    }
  }
});

async function createHost(mfa?: { issuer?: string }) {
  const host = createCrownFormsHost({
    databasePath: ":memory:",
    outbox: false,
    retention: false,
    ...(mfa ? { mfa } : {}),
  });
  hosts.push(host);
  const listening = await host.listen(0, "127.0.0.1");
  return { host, baseUrl: `http://127.0.0.1:${listening.port}` };
}

describe("PasskeyService login options and attestation policy", () => {
  it("validates attestation configuration, builds direct-attestation options and enforces AAGUID/format policy", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      expect(() => new PasskeyService(db, { attestationType: "bogus" as "none" })).toThrow(/attestationType/);
      const now = new Date("2026-12-24T12:00:00.000Z");
      const service = new PasskeyService(db, {
        now: () => now,
        rpName: "Test RP",
        attestationType: "direct",
        allowedAaguids: ["11111111-1111-1111-1111-111111111111"],
        allowedAttestationFormats: ["Packed"],
      });
      const options = await service.registrationOptions("user-1", "ada@example.gov.uk", "localhost");
      expect(options.rp).toMatchObject({ id: "localhost", name: "Test RP" });
      expect(options.user.name).toBe("ada@example.gov.uk");
      expect(options.attestation).toBe("direct");
      expect(options.challenge).toBeTruthy();

      const login = await service.loginOptions("localhost");
      expect(login.requestId).toMatch(/^[A-Za-z0-9_-]{32,}$/);
      expect(login.options.rpId).toBe("localhost");
      expect(login.options.challenge).toBeTruthy();
      expect(login.options.allowCredentials).toBeUndefined();
      const context = { expectedOrigin: "http://localhost", rpID: "localhost" };
      await expect(service.verifyLogin("bad", {}, context)).rejects.toMatchObject({
        code: "passkey_challenge_expired",
      });
      await expect(service.verifyLogin(login.requestId, {}, context)).rejects.toMatchObject({
        code: "passkey_invalid_response",
      });

      expect(() =>
        checkPasskeyAttestationPolicy(
          { fmt: "Packed", aaguid: "11111111-1111-1111-1111-111111111111" },
          {
            allowedAaguids: ["11111111-1111-1111-1111-111111111111"],
            allowedAttestationFormats: ["packed"],
          },
        ),
      ).not.toThrow();
      expect(() =>
        checkPasskeyAttestationPolicy(
          { fmt: "none", aaguid: "11111111-1111-1111-1111-111111111111" },
          { allowedAttestationFormats: ["packed"] },
        ),
      ).toThrowError(/attestation format/i);
      expect(() =>
        checkPasskeyAttestationPolicy(
          { fmt: "packed", aaguid: "22222222-2222-2222-2222-222222222222" },
          { allowedAaguids: ["11111111-1111-1111-1111-111111111111"] },
        ),
      ).toThrowError(/authenticator model/i);
      expect(() => checkPasskeyAttestationPolicy({ fmt: "none", aaguid: "any" }, {})).not.toThrow();
    } finally {
      db.close();
    }
  });

  it("advertises passkey sign-in on public/admin login bootstrap and exposes login options endpoints only when enabled", async () => {
    const disabled = await createHost();
    const disabledOptions = await fetch(`${disabled.baseUrl}/auth/passkeys/options`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(disabledOptions.status).toBe(404);
    expect(((await disabledOptions.json()) as { error: { code: string } }).error.code).toBe("passkey_unavailable");
    const disabledHtml = await (await fetch(`${disabled.baseUrl}/login`)).text();
    expect(disabledHtml).not.toContain('"passkeyLogin":true');

    const enabled = await createHost({ issuer: "Passkey Test" });
    const loginHtml = await (await fetch(`${enabled.baseUrl}/login`)).text();
    expect(loginHtml).toContain('"passkeyLogin":true');
    const adminSession = await fetch(`${enabled.baseUrl}/admin/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "Admin", globalAdmin: true }),
    });
    expect(await adminSession.json()).toMatchObject({ authenticated: true, passkeyLogin: true });

    const optionsResponse = await fetch(`${enabled.baseUrl}/auth/passkeys/options`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(optionsResponse.status).toBe(200);
    const optionsBody = (await optionsResponse.json()) as {
      requestId: string;
      options: { rpId: string; challenge: string; allowCredentials?: unknown };
    };
    expect(optionsBody.requestId).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(optionsBody.options.rpId).toBe("127.0.0.1");
    expect(optionsBody.options.challenge).toBeTruthy();
    expect(optionsBody.options.allowCredentials).toBeUndefined();

    const invalidCallback = await fetch(`${enabled.baseUrl}/auth/passkeys/callback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId: "invalid", response: {} }),
    });
    expect(invalidCallback.status).toBe(400);
    expect(((await invalidCallback.json()) as { error: { code: string } }).error.code).toBe(
      "passkey_challenge_expired",
    );
  });
});
