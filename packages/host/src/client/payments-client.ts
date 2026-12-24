import type { FormPaymentsAdapter, PaymentIntentView } from "@crownforms/renderer";

async function errorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const text = await response.text();
    if (text) {
      const parsed = JSON.parse(text) as { error?: { message?: unknown } };
      if (typeof parsed?.error?.message === "string" && parsed.error.message.trim() !== "") return parsed.error.message;
    }
  } catch {
    // Ignore body parsing errors and use the fallback.
  }
  return fallback;
}

/**
 * Browser checkout adapter for the host's session-scoped payment intent API.
 * The host derives provider, amount and currency from the server-side form
 * definition, so the client only sends the session, field key and optional
 * return URL/idempotency key.
 */
export function createPaymentsAdapter(options: {
  baseUrl: string;
  enabled?: boolean;
  fetchImpl?: typeof fetch;
}): FormPaymentsAdapter | null {
  if (options.enabled !== true) return null;
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));

  const requestJson = async <T>(path: string, init: RequestInit): Promise<T> => {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        credentials: "same-origin",
        ...init,
        headers: { Accept: "application/json", ...(init.headers as Record<string, string> | undefined) },
      });
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : "The payment service could not be reached.");
    }
    if (!response.ok) {
      throw new Error(await errorMessage(response, `Payment request failed with status ${response.status}`));
    }
    return (await response.json()) as T;
  };

  return {
    enabled: true,
    async createIntent(request) {
      const body = await requestJson<{ intent?: PaymentIntentView }>(
        `/v1/sessions/${encodeURIComponent(request.sessionId)}/payment-intents`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fieldKey: request.fieldKey,
            ...(request.returnUrl ? { returnUrl: request.returnUrl } : {}),
            ...(request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : {}),
          }),
        },
      );
      if (!body.intent || typeof body.intent.id !== "string") {
        throw new Error("The payment service did not return a payment intent.");
      }
      return body.intent;
    },
    async getIntent(intentId) {
      const body = await requestJson<{ intent?: PaymentIntentView }>(
        `/v1/payments/${encodeURIComponent(intentId)}`,
        { method: "GET" },
      );
      if (!body.intent || typeof body.intent.id !== "string") {
        throw new Error("The payment status response was incomplete.");
      }
      return body.intent;
    },
  };
}
