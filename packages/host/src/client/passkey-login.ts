import {
  browserSupportsWebAuthn,
  startAuthentication,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";

async function readJsonObject(response: Response): Promise<Record<string, unknown>> {
  try {
    const parsed = (await response.json()) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function errorMessageFrom(body: Record<string, unknown>, fallback: string): string {
  const error = body.error;
  if (error && typeof error === "object" && !Array.isArray(error)) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return fallback;
}

/**
 * Complete a discoverable-credential passkey sign-in using the public host
 * endpoints. On success the host sets the normal HttpOnly session cookie.
 */
export async function signInWithPasskey(basePath: string): Promise<void> {
  if (!browserSupportsWebAuthn()) {
    throw new Error("This browser does not support passkeys (WebAuthn). Use a modern browser over HTTPS or localhost.");
  }
  const optionsResponse = await fetch(`${basePath}/auth/passkeys/options`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: "{}",
    credentials: "same-origin",
  });
  const optionsBody = await readJsonObject(optionsResponse);
  if (!optionsResponse.ok) {
    throw new Error(errorMessageFrom(optionsBody, "Could not start passkey sign-in."));
  }
  const requestId = typeof optionsBody.requestId === "string" ? optionsBody.requestId : "";
  const options = optionsBody.options as PublicKeyCredentialRequestOptionsJSON | undefined;
  if (!requestId || !options) {
    throw new Error("The host returned an invalid passkey sign-in request.");
  }
  let response;
  try {
    response = await startAuthentication({ optionsJSON: options });
  } catch (reason: unknown) {
    throw new Error(
      reason instanceof Error && reason.name === "NotAllowedError"
        ? "Passkey sign-in was cancelled or timed out."
        : reason instanceof Error
          ? reason.message
          : "Passkey sign-in failed.",
    );
  }
  const callbackResponse = await fetch(`${basePath}/auth/passkeys/callback`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ requestId, response }),
    credentials: "same-origin",
  });
  const callbackBody = await readJsonObject(callbackResponse);
  if (!callbackResponse.ok) {
    throw new Error(errorMessageFrom(callbackBody, "Passkey sign-in failed."));
  }
}
