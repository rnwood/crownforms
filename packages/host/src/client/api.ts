export class AdminApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AdminApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface AdminApiRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  json?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

function readErrorBody(parsed: unknown): { code?: string; message?: string; details?: unknown } {
  if (!parsed || typeof parsed !== "object") return {};
  const error = (parsed as { error?: unknown }).error;
  if (!error || typeof error !== "object") return {};
  const record = error as { code?: unknown; message?: unknown; details?: unknown };
  return {
    ...(typeof record.code === "string" ? { code: record.code } : {}),
    ...(typeof record.message === "string" ? { message: record.message } : {}),
    ...(record.details !== undefined ? { details: record.details } : {}),
  };
}

export async function adminApi<T>(
  basePath: string,
  path: string,
  options: AdminApiRequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json", ...(options.headers ?? {}) };
  let body: string | undefined;
  if (options.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.json);
  }
  let response: Response;
  try {
    response = await fetch(`${basePath}/admin/api${path}`, {
      method: options.method ?? "GET",
      headers,
      credentials: "same-origin",
      ...(body !== undefined ? { body } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new AdminApiError(0, "network_error", error instanceof Error ? error.message : "The admin API could not be reached.");
  }
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = text;
    }
  }
  if (!response.ok) {
    const error = readErrorBody(parsed);
    if (error.code === "mfa_required" && typeof window !== "undefined") {
      try {
        window.dispatchEvent(
          new CustomEvent("crownforms:mfa-required", {
            detail: { details: error.details, message: error.message },
          }),
        );
      } catch {
        // Ignore event dispatch failures.
      }
    }
    throw new AdminApiError(
      response.status,
      error.code ?? `http_${response.status}`,
      error.message ?? `Request failed with status ${response.status}.`,
      error.details,
    );
  }
  return parsed as T;
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof AdminApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}
