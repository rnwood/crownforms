import { describe, expect, it, vi } from "vitest";
import {
  captchaProviderScriptUrl,
  isCaptchaValid,
  normalizeCaptchaProvider,
  verifyCaptchaToken,
} from "../src";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("CAPTCHA verification adapters", () => {
  it("supports the deterministic mock provider and policy checks", async () => {
    expect(normalizeCaptchaProvider("recaptcha-v3")).toBe("recaptcha");
    expect(normalizeCaptchaProvider("cloudflare-turnstile")).toBe("turnstile");
    expect(normalizeCaptchaProvider(undefined)).toBe("mock");
    expect(captchaProviderScriptUrl("turnstile")).toContain("challenges.cloudflare.com/turnstile");
    expect(captchaProviderScriptUrl("recaptcha")).toContain("google.com/recaptcha");
    expect(captchaProviderScriptUrl("hcaptcha")).toContain("hcaptcha.com");
    expect(captchaProviderScriptUrl("mock")).toBeUndefined();

    expect(await verifyCaptchaToken("mock", { token: "pass", config: { secret: "" } })).toMatchObject({
      success: true,
      provider: "mock",
    });
    expect(await verifyCaptchaToken("mock", { token: "fail", config: { secret: "" } })).toMatchObject({
      success: false,
      errorCodes: ["mock-failed"],
    });
    expect(await verifyCaptchaToken("mock", { token: "", config: { secret: "" } })).toMatchObject({
      success: false,
      errorCodes: ["missing-input-response"],
    });
    expect(await verifyCaptchaToken("mock", { token: "x".repeat(5000), config: { secret: "" } })).toMatchObject({
      success: false,
      errorCodes: ["invalid-input-response"],
    });

    // Deterministic mock tokens can carry score/hostname/action for policy tests.
    const policyToken = "pass:score=0.4:host=forms.example:action=submit";
    expect(
      await verifyCaptchaToken("mock", {
        token: policyToken,
        config: { secret: "", expectedHostname: "forms.example", expectedAction: "submit", minScore: 0.5 },
      }),
    ).toMatchObject({ success: false, errorCodes: ["score-below-threshold"], score: 0.4, hostname: "forms.example", action: "submit" });
    expect(
      await verifyCaptchaToken("mock", {
        token: policyToken,
        config: { secret: "", expectedHostname: "other.example", expectedAction: "other", minScore: 0.3 },
      }),
    ).toMatchObject({ success: false, errorCodes: ["hostname-mismatch", "action-mismatch"] });
    expect(
      await isCaptchaValid("mock", {
        token: "pass:score=0.9",
        config: { secret: "", minScore: 0.5 },
      }),
    ).toBe(true);
  });

  it("verifies Cloudflare Turnstile tokens with secret/remoteip and enforces hostname/action", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
      expect(init?.method).toBe("POST");
      expect((init?.headers as Record<string, string>)["content-type"]).toBe("application/x-www-form-urlencoded");
      const body = new URLSearchParams(String(init?.body));
      expect(body.get("secret")).toBe("turnstile-secret");
      expect(body.get("response")).toBe("turnstile-token");
      expect(body.get("remoteip")).toBe("203.0.113.5");
      return jsonResponse({
        success: true,
        "challenge_ts": "2026-12-24T10:00:00Z",
        hostname: "forms.example.gov.uk",
        action: "session",
        score: 0.9,
        "error-codes": [],
      });
    });
    const result = await verifyCaptchaToken("turnstile", {
      token: "turnstile-token",
      remoteIp: "203.0.113.5",
      config: {
        secret: "turnstile-secret",
        expectedHostname: "forms.example.gov.uk",
        expectedAction: "session",
        minScore: 0.7,
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(result).toMatchObject({
      success: true,
      provider: "turnstile",
      hostname: "forms.example.gov.uk",
      action: "session",
      score: 0.9,
      challengeTs: "2026-12-24T10:00:00Z",
    });
    expect(result.errorCodes).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects score/hostname/action mismatches and provider errors", async () => {
    const baseResponse = {
      success: true,
      hostname: "forms.example.gov.uk",
      action: "session",
      score: 0.3,
    };
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(baseResponse));
    const result = await verifyCaptchaToken("recaptcha-v3", {
      token: "recaptcha-token",
      config: {
        secret: "recaptcha-secret",
        expectedHostname: "other.example.gov.uk",
        expectedAction: "submit",
        minScore: 0.5,
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(result.success).toBe(false);
    expect(result.errorCodes).toEqual(["hostname-mismatch", "action-mismatch", "score-below-threshold"]);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://www.google.com/recaptcha/api/siteverify");

    const httpError = await verifyCaptchaToken("hcaptcha", {
      token: "hc-token",
      config: { secret: "hc-secret" },
      fetchImpl: vi.fn(async () => new Response("unavailable", { status: 503 })) as unknown as typeof fetch,
    });
    expect(httpError).toMatchObject({ success: false, provider: "hcaptcha", errorCodes: ["http-503"] });

    const providerFailure = await verifyCaptchaToken("turnstile", {
      token: "bad-token",
      config: { secret: "s" },
      fetchImpl: vi.fn(async () => jsonResponse({ success: false, "error-codes": ["invalid-input-response"] })) as unknown as typeof fetch,
    });
    expect(providerFailure).toMatchObject({ success: false, errorCodes: ["invalid-input-response"] });

    const networkFailure = await verifyCaptchaToken("turnstile", {
      token: "token",
      config: { secret: "s" },
      fetchImpl: vi.fn(async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
    });
    expect(networkFailure).toMatchObject({ success: false, errorCodes: ["verification-request-failed"] });

    const timeoutFailure = await verifyCaptchaToken("turnstile", {
      token: "token",
      config: { secret: "s" },
      fetchImpl: vi.fn(async () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        throw error;
      }) as unknown as typeof fetch,
    });
    expect(timeoutFailure).toMatchObject({ success: false, errorCodes: ["verification-timeout"] });

    const missingSecret = await verifyCaptchaToken("turnstile", { token: "token", config: { secret: "" } });
    expect(missingSecret).toMatchObject({ success: false, errorCodes: ["missing-input-secret"] });

    const customEndpoint = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse({ success: true, hostname: "custom.example" }),
    );
    const custom = await verifyCaptchaToken("recaptcha", {
      token: "t",
      config: { secret: "s", verifyUrl: "https://captcha-proxy.example/verify" },
      fetchImpl: customEndpoint as unknown as typeof fetch,
    });
    expect(custom.success).toBe(true);
    expect(String(customEndpoint.mock.calls[0]?.[0])).toBe("https://captcha-proxy.example/verify");

    const unsupported = await verifyCaptchaToken("unknown-provider", { token: "t", config: { secret: "s" } });
    expect(unsupported).toMatchObject({ success: false, errorCodes: ["unsupported-provider"] });
  });
});
