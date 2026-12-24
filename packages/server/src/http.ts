import { attachTraceHeaders, type CrownFormsLogger } from "./logging";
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
  /**
   * Optional structured logger. When provided, /v1 requests are traced with a
   * `http.request` span and `X-CrownForms-Trace-Id` / `traceparent` response
   * headers unless `logRequests: false`.
   */
  logger?: CrownFormsLogger;
  /** Emit request spans/logs when `logger` is provided (default true). */
  logRequests?: boolean;
  /** Optional incoming trace-id header name in addition to W3C traceparent (default "x-crownforms-trace-id"). */
  traceHeader?: string;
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

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

async function parseUploadRequest(
  request: Request,
  maxBytes: number,
): Promise<{ data: Uint8Array; name: string; type: string }> {
  const contentType = request.headers.get("content-type") ?? "";
  const contentLength = Number(request.headers.get("content-length") ?? "");
  const isMultipart = /^multipart\/form-data/i.test(contentType);
  if (Number.isFinite(contentLength) && contentLength > maxBytes + (isMultipart ? 256 * 1024 : 0)) {
    throw new FormAuthorityError(413, "upload_too_large", "The file is larger than the maximum allowed size.");
  }
  if (isMultipart) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      throw new FormAuthorityError(400, "invalid_multipart", "The multipart upload could not be read.");
    }
    const named = form.get("file");
    let file: File | Blob | null = named && typeof named !== "string" ? named : null;
    if (!file) {
      for (const value of form.values()) {
        if (typeof value !== "string") {
          file = value;
          break;
        }
      }
    }
    if (!file) throw new FormAuthorityError(400, "upload_missing_file", 'The upload must include a "file" part.');
    if (typeof file.size === "number" && file.size > maxBytes) {
      throw new FormAuthorityError(413, "upload_too_large", "The file is larger than the maximum allowed size.");
    }
    const nameField = form.get("name");
    const typeField = form.get("type");
    const fileName = typeof (file as File).name === "string" && (file as File).name.trim() !== "" ? (file as File).name : "file";
    const name = typeof nameField === "string" && nameField.trim() !== "" ? nameField : fileName;
    const type = typeof typeField === "string" && typeField.trim() !== "" ? typeField : file.type || "";
    const data = new Uint8Array(await file.arrayBuffer());
    if (data.byteLength > maxBytes) {
      throw new FormAuthorityError(413, "upload_too_large", "The file is larger than the maximum allowed size.");
    }
    return { data, name, type };
  }
  const buffer = await request.arrayBuffer();
  const data = new Uint8Array(buffer);
  if (data.byteLength > maxBytes) {
    throw new FormAuthorityError(413, "upload_too_large", "The file is larger than the maximum allowed size.");
  }
  const url = new URL(request.url);
  const rawName =
    request.headers.get("x-file-name") ??
    url.searchParams.get("filename") ??
    url.searchParams.get("name") ??
    "file";
  const rawType =
    request.headers.get("x-file-type") ??
    url.searchParams.get("type") ??
    (request.headers.get("content-type") && !/^application\/x-www-form-urlencoded/i.test(contentType)
      ? contentType
      : "application/octet-stream");
  return { data, name: safeDecode(rawName), type: rawType };
}

function contentDisposition(name: string): string {
  const safe = name.replace(/[\\"\r\n]/g, "_");
  return `attachment; filename="${safe.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`;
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
  const traceHeaderName = (options.traceHeader ?? "x-crownforms-trace-id").toLowerCase();

  const handle = async (request: Request): Promise<Response> => {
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

        if (method === "POST" && (pathname === "/v1/uploads" || pathname === "/uploads")) {
          const parsed = await parseUploadRequest(request, service.maxUploadBytes);
          const metadata = await service.storeUpload(principal, parsed);
          return jsonResponse(201, metadata, {
            Location: `${basePath}/v1/uploads/${encodeURIComponent(metadata.id)}`,
          });
        }
        let match = /^\/(?:v1\/)?uploads\/([^/]+)$/.exec(pathname);
        if (match && method === "GET") {
          const download = await service.getUpload(principal, decodeSegment(match[1]!));
          return new Response(download.data as unknown as BodyInit, {
            status: 200,
            headers: {
              "Content-Type": download.metadata.type || "application/octet-stream",
              "Content-Length": String(download.data.byteLength),
              "Content-Disposition": contentDisposition(download.metadata.name),
              "Cache-Control": "private, no-store",
              "X-Content-Type-Options": "nosniff",
              "Content-Security-Policy": "sandbox",
            },
          });
        }
        if (match && method === "DELETE") {
          await service.deleteUpload(principal, decodeSegment(match[1]!));
          return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
        }
        match = /^\/v1\/forms\/([^/]+)\/current$/.exec(pathname);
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
        match = /^\/v1\/forms\/([^/]+)\/offline-submissions$/.exec(pathname);
        if (match && method === "POST") {
          const body = await readJson(request, service.maxBodyBytes);
          if (typeof body.clientSubmissionId !== "string" || body.clientSubmissionId.trim() === "") {
            return errorResponse(400, "invalid_body", "Expected { clientSubmissionId: string, values: object }.");
          }
          if (!body.values || typeof body.values !== "object" || Array.isArray(body.values)) {
            return errorResponse(400, "invalid_body", "Expected { clientSubmissionId: string, values: object }.");
          }
          const result = await service.submitOffline(decodeSegment(match[1]!), principal, {
            clientSubmissionId: body.clientSubmissionId,
            values: body.values as Record<string, unknown>,
            ...(typeof body.formVersion === "string" ? { formVersion: body.formVersion } : {}),
            ...(typeof body.definitionHash === "string" ? { definitionHash: body.definitionHash } : {}),
            ...(typeof body.queuedAt === "string" ? { queuedAt: body.queuedAt } : {}),
            ...(typeof body.deviceId === "string" ? { deviceId: body.deviceId } : {}),
          });
          if (!result.ok) {
            return errorResponse(422, "validation_failed", "The form has validation errors.", {
              details: { errors: result.errors ?? [], rejected: result.rejected ?? [] },
              view: result.view,
              errors: result.errors ?? [],
            });
          }
          const response = await service.sessionResponseFor(result.session, principal);
          return jsonResponse(200, { ...response, ...(result.replayed ? { replayed: true } : {}) });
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
  };

  if (!options.logger || options.logRequests === false) {
    return { fetch: handle };
  }
  const logger = options.logger;
  return {
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      const method = request.method.toUpperCase();
      const path = url.pathname;
      const traceparent = request.headers.get("traceparent");
      const traceId =
        request.headers.get(traceHeaderName) ??
        request.headers.get("x-crownforms-trace-id") ??
        request.headers.get("x-request-id");
      const requestId = request.headers.get("x-request-id")?.trim() || undefined;
      const span = logger.startSpan("http.request", {
        kind: "server",
        ...(traceparent ? { traceparent } : {}),
        ...(traceId ? { traceId } : {}),
        fields: { method, path },
      });
      try {
        const response = await handle(request);
        attachTraceHeaders(response, span);
        const status = response.status;
        span.end(
          { method, path, status, ...(requestId ? { requestId } : {}) },
          status >= 500 ? "error" : status >= 400 ? "warn" : "info",
        );
        return response;
      } catch (error) {
        span.fail(error, { method, path });
        span.end({ method, path, status: 500 }, "error");
        throw error;
      }
    },
  };
}
