/**
 * Bot-protection / CAPTCHA verification adapters.
 *
 * Server-side token verification for Cloudflare Turnstile, Google reCAPTCHA
 * and hCaptcha, plus a deterministic mock provider for tests and local demos.
 * Verification uses injectable fetch and never exposes provider secrets.
 */

export type CaptchaProviderId = "turnstile" | "recaptcha" | "hcaptcha" | "mock" | (string & {});

export interface CaptchaVerifyConfig {
  secret: string;
  /** Override the provider verification endpoint (proxies/tests). */
  verifyUrl?: string;
  /** Reject tokens issued for a different hostname (hostname response field). */
  expectedHostname?: string;
  /** Reject tokens with a different action (Turnstile/reCAPTCHA v3). */
  expectedAction?: string;
  /** Minimum score for score-based providers such as reCAPTCHA v3. */
  minScore?: number;
  /** Verification request timeout in milliseconds (default 8000). */
  timeoutMs?: number;
}

export interface CaptchaVerifyInput {
  token: string;
  remoteIp?: string;
  config: CaptchaVerifyConfig;
  fetchImpl?: typeof fetch;
}

export interface CaptchaVerifyResult {
  success: boolean;
  provider: string;
  skipped?: boolean;
  score?: number;
  action?: string;
  hostname?: string;
  challengeTs?: string;
  errorCodes?: string[];
}

const BUILT_IN_VERIFY_URLS: Record<string, string> = {
  turnstile: "https://challenges.cloudflare.com/turnstile/v0/siteverify",
  recaptcha: "https://www.google.com/recaptcha/api/siteverify",
  hcaptcha: "https://hcaptcha.com/siteverify",
  mock: "",
};

export function captchaProviderScriptUrl(provider: CaptchaProviderId): string | undefined {
  switch (String(provider).toLowerCase()) {
    case "turnstile":
      return "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    case "recaptcha":
      return "https://www.google.com/recaptcha/api.js?render=explicit";
    case "hcaptcha":
      return "https://js.hcaptcha.com/1/api.js?render=explicit";
    default:
      return undefined;
  }
}

export function normalizeCaptchaProvider(provider: CaptchaProviderId | undefined): string {
  const raw = String(provider ?? "mock").trim().toLowerCase();
  if (raw === "recaptcha-v2" || raw === "recaptcha-v3" || raw === "google-recaptcha") return "recaptcha";
  if (raw === "cloudflare-turnstile" || raw === "cf-turnstile") return "turnstile";
  if (raw === "h-captcha") return "hcaptcha";
  return raw || "mock";
}

function failure(provider: string, errorCodes: string[]): CaptchaVerifyResult {
  return { success: false, provider, errorCodes };
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function applyPolicyChecks(
  provider: string,
  result: {
    success: boolean;
    score?: number;
    action?: string;
    hostname?: string;
    challengeTs?: string;
    errorCodes: string[];
  },
  config: CaptchaVerifyConfig,
): CaptchaVerifyResult {
  const errorCodes = [...result.errorCodes];
  if (result.success) {
    if (config.expectedHostname && result.hostname && result.hostname.toLowerCase() !== config.expectedHostname.toLowerCase()) {
      errorCodes.push("hostname-mismatch");
    }
    if (config.expectedAction && result.action && result.action !== config.expectedAction) {
      errorCodes.push("action-mismatch");
    }
    if (config.minScore !== undefined && result.score !== undefined && result.score < config.minScore) {
      errorCodes.push("score-below-threshold");
    }
  }
  const success = result.success && errorCodes.length === 0;
  return {
    success,
    provider,
    ...(result.score !== undefined ? { score: result.score } : {}),
    ...(result.action ? { action: result.action } : {}),
    ...(result.hostname ? { hostname: result.hostname } : {}),
    ...(result.challengeTs ? { challengeTs: result.challengeTs } : {}),
    ...(errorCodes.length > 0 ? { errorCodes } : {}),
  };
}

/**
 * Verify a CAPTCHA response token with the configured provider. Always resolves
 * to a result (network failures/timeouts become unsuccessful results); secrets
 * are only sent in the server-to-provider POST body.
 */
export async function verifyCaptchaToken(
  providerInput: CaptchaProviderId,
  input: CaptchaVerifyInput,
): Promise<CaptchaVerifyResult> {
  const provider = normalizeCaptchaProvider(providerInput);
  const token = typeof input.token === "string" ? input.token.trim() : "";
  if (!token) return failure(provider, ["missing-input-response"]);
  if (token.length > 4096) return failure(provider, ["invalid-input-response"]);

  if (provider === "mock") {
    // Deterministic local/test provider. Tokens: "pass"/"pass:score=0.9:host=...:action=..." or "fail".
    if (/^pass\b/i.test(token)) {
      const result = { success: true, errorCodes: [] as string[], score: undefined as number | undefined, hostname: undefined as string | undefined, action: undefined as string | undefined };
      for (const part of token.split(":").slice(1)) {
        const [key, value] = part.split("=");
        if (key === "score") result.score = readNumber(Number(value));
        else if (key === "host" || key === "hostname") result.hostname = value;
        else if (key === "action") result.action = value;
      }
      return applyPolicyChecks(provider, result, input.config);
    }
    if (/^score\s*=/i.test(token)) {
      const score = Number(token.split("=")[1]);
      return applyPolicyChecks(
        provider,
        { success: true, errorCodes: [], score: Number.isFinite(score) ? score : undefined },
        input.config,
      );
    }
    return failure(provider, ["mock-failed"]);
  }

  const verifyUrl = input.config.verifyUrl ?? BUILT_IN_VERIFY_URLS[provider];
  if (!verifyUrl) return failure(provider, ["unsupported-provider"]);
  if (!input.config.secret) return failure(provider, ["missing-input-secret"]);

  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  if (!fetchImpl) return failure(provider, ["verification-unavailable"]);

  const body = new URLSearchParams();
  body.set("secret", input.config.secret);
  body.set("response", token);
  if (input.remoteIp) body.set("remoteip", input.remoteIp);

  const controller = new AbortController();
  const timeoutMs = Math.max(100, input.config.timeoutMs ?? 8000);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let payload: Record<string, unknown>;
  try {
    const response = await fetchImpl(verifyUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: body.toString(),
      signal: controller.signal,
    });
    if (!response.ok) {
      return failure(provider, [`http-${response.status}`]);
    }
    const parsed = (await response.json()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return failure(provider, ["invalid-provider-response"]);
    }
    payload = parsed as Record<string, unknown>;
  } catch (error) {
    const aborted = error instanceof Error && (error.name === "AbortError" || /abort/i.test(error.message));
    return failure(provider, [aborted ? "verification-timeout" : "verification-request-failed"]);
  } finally {
    clearTimeout(timer);
  }

  const errorCodes = readStringArray(payload["error-codes"]);
  const success = payload.success === true;
  const result = {
    success,
    score: readNumber(payload.score),
    action: readString(payload.action),
    hostname: readString(payload.hostname) ?? readString(payload.cdata),
    challengeTs: readString(payload.challenge_ts),
    errorCodes,
  };
  return applyPolicyChecks(provider, result, input.config);
}

/** Convenience boolean wrapper around verifyCaptchaToken. */
export async function isCaptchaValid(
  provider: CaptchaProviderId,
  input: CaptchaVerifyInput,
): Promise<boolean> {
  return (await verifyCaptchaToken(provider, input)).success;
}
