import { FormAuthorityError, type FormAuthorityService } from "./service";
import type { Principal } from "./store";

export interface FormAuthorityHttpOptions {
  /**
   * Authenticate the request and return the server-side principal (from your
   * session/cookie/JWT integration). Return null to send 401.
   */
  principal: (request: Request) => Promise<Principal | null> | Principal | null;
  /** URL prefix before /v1 (default ""). */
  basePath?: string;
}

export interface FormAuthorityHttpHandler {
  fetch(request: Request): Promise<Response>;
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
}

function errorResponse(
  status: number,
  code: string,
  message: string,
  extras: { details?: unknown; view?: unknown; errors?: unknown } = {},
): Response {
  return jsonResponse(status, {
    error: { code, message, ...(extras.details !== undefined ? { details: extras.details } : {}) },
    ...(extras.view !== undefined ? { view: extras.view } : {}),
    ...(extras.errors !== undefined ? { errors: extras.errors } : {}),
  });
}

async function readJson(request: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const contentLength = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new FormAuthorityError(413, "payload_too_large", "The request body is too large.");
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new FormAuthorityError(413, "payload_too_large", "The request body is too large.");
  }
  if (text.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new FormAuthorityError(400, "invalid_json", "The request body must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new FormAuthorityError(400, "invalid_body", "The request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new FormAuthorityError(400, "invalid_path", "Invalid URL encoding in path.");
  }
}

/**
 * Framework-neutral Fetch API handler for the authoritative form backend.
 * Mount `handler.fetch` in Node/edge/serverless environments; requests without
 * a valid principal are rejected with 401.
 */
export function createFormAuthorityFetchHandler(
  service: FormAuthorityService,
  options: FormAuthorityHttpOptions,
): FormAuthorityHttpHandler {
  const basePath = (options.basePath ?? "").replace(/\/+$/, "");

  return {
    async fetch(request: Request): Promise<Response> {
      try {
        const principal = await options.principal(request);
        if (!principal || typeof principal.id !== "string" || principal.id.trim() === "") {
          return errorResponse(401, "unauthenticated", "Authentication is required.");
        }
        const url = new URL(request.url);
        let pathname = url.pathname;
        if (basePath) {
          if (!pathname.startsWith(`${basePath}/`) && pathname !== basePath) {
            return errorResponse(404, "not_found", "Route not found.");
          }
          pathname = pathname.slice(basePath.length) || "/";
        }
        const method = request.method.toUpperCase();

        let match = /^\/v1\/forms\/([^/]+)\/current$/.exec(pathname);
        if (match && method === "GET") {
          const definition = await service.getPublicDefinition(decodeSegment(match[1]!));
          return jsonResponse(200, definition);
        }
        match = /^\/v1\/forms\/([^/]+)\/versions\/([^/]+)$/.exec(pathname);
        if (match && method === "GET") {
          const definition = await service.getPublicDefinition(decodeSegment(match[1]!), decodeSegment(match[2]!));
          return jsonResponse(200, definition);
        }
        match = /^\/v1\/forms\/([^/]+)\/sessions$/.exec(pathname);
        if (match && method === "POST") {
          await readJson(request, service.maxBodyBytes);
          const response = await service.createSession(decodeSegment(match[1]!), principal);
          return jsonResponse(201, response, { Location: `/v1/sessions/${encodeURIComponent(response.view.sessionId)}` });
        }
        match = /^\/v1\/sessions\/([^/]+)$/.exec(pathname);
        if (match && method === "GET") {
          return jsonResponse(200, await service.getSession(decodeSegment(match[1]!), principal));
        }
        if (match && method === "PATCH") {
          const body = await readJson(request, service.maxBodyBytes);
          const revision = body.revision;
          const changes = body.changes;
          if (typeof revision !== "number" || !changes || typeof changes !== "object" || Array.isArray(changes)) {
            return errorResponse(400, "invalid_body", "Expected { revision: number, changes: object }.");
          }
          const result = await service.applyInputs(
            decodeSegment(match[1]!),
            principal,
            revision,
            changes as Record<string, unknown>,
          );
          if (!result.ok) {
            return errorResponse(422, "input_rejected", "One or more inputs were rejected.", {
              details: { rejected: result.rejected ?? [] },
              view: result.view,
            });
          }
          return jsonResponse(200, await service.sessionResponseFor(result.session, principal));
        }
        match = /^\/v1\/sessions\/([^/]+)\/navigation$/.exec(pathname);
        if (match && method === "POST") {
          const body = await readJson(request, service.maxBodyBytes);
          if (typeof body.revision !== "number" || typeof body.action !== "string") {
            return errorResponse(400, "invalid_body", "Expected { revision: number, action: string }.");
          }
          const result = await service.navigate(
            decodeSegment(match[1]!),
            principal,
            body.revision,
            body.action,
            typeof body.targetStageId === "string" ? body.targetStageId : undefined,
          );
          if (!result.ok) {
            const rejected = result.rejected?.[0];
            return errorResponse(422, rejected?.code ?? "validation_failed", rejected?.message ?? "Validation failed.", {
              details: { errors: result.errors ?? [], rejected: result.rejected ?? [] },
              view: result.view,
              errors: result.errors ?? [],
            });
          }
          return jsonResponse(200, await service.sessionResponseFor(result.session, principal));
        }
        match = /^\/v1\/sessions\/([^/]+)\/lookups\/([^/]+)$/.exec(pathname);
        if (match && method === "POST") {
          const body = await readJson(request, service.maxBodyBytes);
          const response = await service.lookup(decodeSegment(match[1]!), principal, decodeSegment(match[2]!), body);
          return jsonResponse(200, response);
        }
        match = /^\/v1\/sessions\/([^/]+)\/submit$/.exec(pathname);
        if (match && method === "POST") {
          const body = await readJson(request, service.maxBodyBytes);
          if (typeof body.revision !== "number") {
            return errorResponse(400, "invalid_body", "Expected { revision: number }.");
          }
          const result = await service.submit(
            decodeSegment(match[1]!),
            principal,
            body.revision,
            typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined,
          );
          if (!result.ok) {
            return errorResponse(422, "validation_failed", "The form has validation errors.", {
              details: { errors: result.errors ?? [] },
              view: result.view,
              errors: result.errors ?? [],
            });
          }
          return jsonResponse(200, await service.sessionResponseFor(result.session, principal));
        }
        return errorResponse(404, "not_found", "Route not found.");
      } catch (error) {
        if (error instanceof FormAuthorityError) {
          return errorResponse(error.status, error.code, error.message, {
            ...(error.details !== undefined ? { details: error.details } : {}),
            ...(error.view !== undefined ? { view: error.view } : {}),
          });
        }
        return errorResponse(500, "internal_error", "An unexpected server error occurred.");
      }
    },
  };
}
