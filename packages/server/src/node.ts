import http from "node:http";
import { Readable } from "node:stream";
import type { FormAuthorityHttpHandler } from "./http";

/**
 * Adapt the Fetch API authority handler to a Node `http` request listener.
 * Mount it directly with `http.createServer(listener)` or in a Node framework.
 */
export function createFormAuthorityNodeHandler(handler: FormAuthorityHttpHandler): http.RequestListener {
  return (request, response) => {
    void (async () => {
      try {
        const host = request.headers.host ?? "localhost";
        const url = new URL(request.url ?? "/", `http://${host}`);
        const headers = new Headers();
        for (const [name, value] of Object.entries(request.headers)) {
          if (value === undefined) continue;
          headers.set(name, Array.isArray(value) ? value.join(", ") : value);
        }
        const method = request.method ?? "GET";
        const init: RequestInit & { duplex?: "half" } = { method, headers };
        if (method !== "GET" && method !== "HEAD") {
          init.body = Readable.toWeb(request) as unknown as BodyInit;
          init.duplex = "half";
        }
        const fetchRequest = new Request(url, init);
        const fetchResponse = await handler.fetch(fetchRequest);
        response.statusCode = fetchResponse.status;
        fetchResponse.headers.forEach((value, name) => response.setHeader(name, value));
        response.end(Buffer.from(await fetchResponse.arrayBuffer()));
      } catch {
        if (!response.headersSent) {
          response.statusCode = 500;
          response.setHeader("Content-Type", "application/json; charset=utf-8");
        }
        response.end(JSON.stringify({ error: { code: "internal_error", message: "An unexpected server error occurred." } }));
      }
    })();
  };
}
