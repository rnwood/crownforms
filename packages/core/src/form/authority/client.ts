import type {
  AuthoritativeDefinitionResponse,
  AuthoritativeErrorBody,
  AuthoritativeLookupResponse,
  AuthoritativeOfflineSubmissionInput,
  AuthoritativeOfflineSubmissionResponse,
  AuthoritativeSessionResponse,
  FormAuthorityClient,
} from "./types";

export class FormAuthorityClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  /** Parsed response body (may include an authoritative `view` for 409/422 responses). */
  readonly body?: AuthoritativeErrorBody | unknown;

  constructor(status: number, code: string, message: string, details?: unknown, body?: unknown) {
    super(message);
    this.name = "FormAuthorityClientError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.body = body;
  }
}

export interface FormAuthorityClientOptions {
  /** Base URL of the backend service (empty string for same-origin). */
  baseUrl?: string;
  fetch?: typeof fetch;
  credentials?: RequestCredentials;
  /** Static headers or callback evaluated per request (e.g. auth/CSRF tokens). */
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * Fetch-based client for the authoritative form backend. The browser client
 * only sends commands (input deltas, navigation, lookup queries, submit); it
 * never sends calculated values, tokens or trusted state.
 */
export function createFormAuthorityClient(options: FormAuthorityClientOptions = {}): FormAuthorityClient {
  const baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
  const fetchImpl = options.fetch ?? globalThis.fetch?.bind(globalThis);
  if (!fetchImpl) throw new Error("A fetch implementation is required for FormAuthorityClient.");

  const request = async <T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> => {
    const extraHeaders = typeof options.headers === "function" ? await options.headers() : options.headers ?? {};
    const headers: Record<string, string> = { Accept: "application/json", ...extraHeaders };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers,
        credentials: options.credentials ?? "same-origin",
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (error) {
      throw new FormAuthorityClientError(0, "network_error", error instanceof Error ? error.message : String(error));
    }
    const parsed = await readBody(response);
    if (!response.ok) {
      const errorBody = parsed && typeof parsed === "object" ? (parsed as Partial<AuthoritativeErrorBody>) : undefined;
      const error = errorBody?.error;
      throw new FormAuthorityClientError(
        response.status,
        error?.code ?? `http_${response.status}`,
        error?.message ?? `Request failed with status ${response.status}`,
        error?.details,
        parsed,
      );
    }
    return parsed as T;
  };

  return {
    getDefinition(formId: string, version?: string): Promise<AuthoritativeDefinitionResponse> {
      const suffix = version ? `/versions/${encodeURIComponent(version)}` : "/current";
      return request("GET", `/v1/forms/${encodeURIComponent(formId)}${suffix}`);
    },
    createSession(formId: string): Promise<AuthoritativeSessionResponse> {
      return request("POST", `/v1/forms/${encodeURIComponent(formId)}/sessions`, {});
    },
    getSession(sessionId: string): Promise<AuthoritativeSessionResponse> {
      return request("GET", `/v1/sessions/${encodeURIComponent(sessionId)}`);
    },
    applyInputs(sessionId: string, revision: number, changes: Record<string, unknown>): Promise<AuthoritativeSessionResponse> {
      return request("PATCH", `/v1/sessions/${encodeURIComponent(sessionId)}`, { revision, changes });
    },
    navigate(
      sessionId: string,
      revision: number,
      action: "next" | "previous" | "goToStage",
      targetStageId?: string,
    ): Promise<AuthoritativeSessionResponse> {
      return request("POST", `/v1/sessions/${encodeURIComponent(sessionId)}/navigation`, {
        revision,
        action,
        ...(targetStageId ? { targetStageId } : {}),
      });
    },
    lookup(sessionId: string, fieldKey: string, query?: Record<string, unknown>): Promise<AuthoritativeLookupResponse> {
      return request(
        "POST",
        `/v1/sessions/${encodeURIComponent(sessionId)}/lookups/${encodeURIComponent(fieldKey)}`,
        query ?? {},
      );
    },
    submit(sessionId: string, revision: number, idempotencyKey?: string): Promise<AuthoritativeSessionResponse> {
      return request("POST", `/v1/sessions/${encodeURIComponent(sessionId)}/submit`, {
        revision,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },
    submitOffline(formId: string, input: AuthoritativeOfflineSubmissionInput): Promise<AuthoritativeOfflineSubmissionResponse> {
      return request("POST", `/v1/forms/${encodeURIComponent(formId)}/offline-submissions`, input);
    },
  };
}
