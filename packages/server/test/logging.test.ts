import { describe, expect, it } from "vitest";
import {
  attachTraceHeaders,
  createStructuredLogger,
  createTraceContext,
  formatTraceparent,
  parseTraceparent,
  sanitizeLogFields,
  serializeLogError,
  type StructuredLogEntry,
} from "../src";

function collector() {
  const lines: string[] = [];
  const entries: StructuredLogEntry[] = [];
  return {
    lines,
    entries,
    sink: (line: string, entry: StructuredLogEntry) => {
      lines.push(line);
      entries.push(entry);
    },
  };
}

describe("structured logging", () => {
  it("emits JSON lines with stable fields, child context, level filtering and redaction", () => {
    const capture = collector();
    const logger = createStructuredLogger({
      level: "debug",
      service: "crownforms-test",
      context: { component: "host" },
      redactKeys: ["customSecret"],
      sink: capture.sink,
    });
    const child = logger.child({
      requestId: "req-1",
      nested: { password: "p@ss", ok: true },
    });
    child.info("request handled", {
      authorization: "Bearer top-secret",
      token: "tok-123",
      customSecret: "hidden",
      count: 2,
      nested: { apiKey: "key-456", safe: "visible" },
    });
    child.debug("low level");
    const entry = capture.entries.find((item) => item.message === "request handled")!;
    expect(capture.entries.some((item) => item.message === "low level" && item.level === "debug")).toBe(true);

    const captureWarn = collector();
    const warnLogger = createStructuredLogger({ level: "warn", sink: captureWarn.sink });
    warnLogger.info("filtered out");
    warnLogger.warn("kept warning", { code: "W1" });
    expect(captureWarn.entries).toHaveLength(1);
    expect(captureWarn.entries[0]).toMatchObject({ level: "warn", message: "kept warning", code: "W1" });

    expect(entry.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(entry).toMatchObject({
      level: "info",
      service: "crownforms-test",
      message: "request handled",
      component: "host",
      requestId: "req-1",
      authorization: "[REDACTED]",
      token: "[REDACTED]",
      customSecret: "[REDACTED]",
      count: 2,
      nested: { apiKey: "[REDACTED]", safe: "visible" },
    });
    const line = capture.lines.find((item) => JSON.parse(item).message === "request handled")!;
    expect(JSON.parse(line)).toEqual(entry);
    expect(Object.keys(JSON.parse(line) as object).slice(0, 4)).toEqual([
      "timestamp",
      "level",
      "service",
      "message",
    ]);
    expect(line).not.toContain("top-secret");
    expect(line).not.toContain("key-456");
    expect(line).not.toContain("p@ss");
  });

  it("serialises errors, sanitises circular data and supports pretty/silent formats", () => {
    const capture = collector();
    const logger = createStructuredLogger({ sink: capture.sink });
    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    logger.info("circular", circular);
    expect(capture.entries[0]).toMatchObject({ a: 1, self: "[Circular]" });

    const cause = new Error("root cause");
    const error = new Error("boom", { cause });
    logger.error("failed", error, { authorization: "secret" });
    const errorEntry = capture.entries.at(-1)!;
    expect(errorEntry).toMatchObject({
      level: "error",
      message: "failed",
      authorization: "[REDACTED]",
      error: { name: "Error", message: "boom" },
    });
    expect((errorEntry.error as { stack?: string }).stack).toContain("Error: boom");
    expect((errorEntry.error as { cause?: { message?: string } }).cause?.message).toBe("root cause");
    expect(serializeLogError("plain", false)).toEqual({ message: "plain" });

    const pretty = collector();
    const prettyLogger = createStructuredLogger({ format: "pretty", service: "svc", sink: pretty.sink });
    prettyLogger.info("pretty line", { authorization: "secret", count: 3 });
    expect(pretty.lines[0]).toContain("INFO  svc pretty line");
    expect(pretty.lines[0]).toContain("authorization=[REDACTED]");
    expect(pretty.lines[0]).toContain("count=3");

    const silent = collector();
    const silentLogger = createStructuredLogger({ format: "silent", level: "debug", sink: silent.sink });
    silentLogger.error("nothing", new Error("hidden"));
    expect(silent.lines).toEqual([]);

    expect(sanitizeLogFields({ password: "secret", nested: { token: "abc" }, ok: true })).toEqual({
      password: "[REDACTED]",
      nested: { token: "[REDACTED]" },
      ok: true,
    });
  });
});

describe("trace context and spans", () => {
  it("parses/formats W3C traceparent and preserves incoming trace context", () => {
    const traceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    expect(parseTraceparent(traceparent)).toEqual({
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      parentSpanId: "00f067aa0ba902b7",
      sampled: true,
    });
    expect(parseTraceparent("ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01")).toBeUndefined();
    expect(parseTraceparent("00-00000000000000000000000000000000-00f067aa0ba902b7-01")).toBeUndefined();
    expect(parseTraceparent("00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01")).toBeUndefined();
    expect(parseTraceparent("not-a-traceparent")).toBeUndefined();

    expect(formatTraceparent({
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7",
      sampled: false,
    })).toBe("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00");
    expect(formatTraceparent({ traceId: "bad", spanId: "bad", sampled: true })).toMatch(
      /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/,
    );

    const context = createTraceContext({ traceparent });
    expect(context.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    expect(context.parentSpanId).toBe("00f067aa0ba902b7");
    expect(context.sampled).toBe(true);
    expect(context.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(context.spanId).not.toBe("00f067aa0ba902b7");

    const unsampled = createTraceContext({ traceparent: traceparent.replace(/-01$/, "-00") });
    expect(unsampled.sampled).toBe(false);
    const byTraceId = createTraceContext({ traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });
    expect(byTraceId.traceId).toBe("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(createTraceContext({ traceId: "not-hex" }).traceId).toMatch(/^[0-9a-f]{32}$/);
  });

  it("starts, nests, completes and fails spans with shared trace ids and structured fields", () => {
    const capture = collector();
    const logger = createStructuredLogger({ level: "debug", sink: capture.sink });
    const parent = logger.startSpan("http.request", {
      kind: "server",
      traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      fields: { method: "GET", path: "/healthz" },
    });
    const child = parent.child("worker.outbox", { kind: "internal", fields: { worker: "outbox" } });
    expect(child.traceId).toBe(parent.traceId);
    expect(child.parentSpanId).toBe(parent.spanId);
    child.setFields({ batch: 3 });
    child.debug("worker tick", { extra: true });
    const childEnd = child.end({ processed: 2 });
    expect(childEnd).toMatchObject({
      level: "info",
      message: "span.end",
      operation: "worker.outbox",
      kind: "internal",
      traceId: parent.traceId,
      spanId: child.spanId,
      parentSpanId: parent.spanId,
      worker: "outbox",
      batch: 3,
      processed: 2,
      status: "ok",
    });
    expect(typeof childEnd?.durationMs).toBe("number");
    expect(child.end({ processed: 99 })).toBeUndefined();
    expect(parent.end({ status: 200 })).toMatchObject({
      operation: "http.request",
      kind: "server",
      method: "GET",
      path: "/healthz",
      status: 200,
    });
    expect(capture.entries.some((entry) => entry.message === "span.start" && entry.operation === "http.request")).toBe(true);
    expect(capture.entries.some((entry) => entry.message === "worker tick" && entry.spanId === child.spanId)).toBe(true);
    expect(capture.entries[0]).toMatchObject({
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      parentSpanId: "00f067aa0ba902b7",
    });

    const failed = logger.startSpan("job.run", { logStart: false });
    failed.fail(new Error("nope"), { job: "sync" });
    const failure = failed.end();
    expect(failure).toMatchObject({
      level: "error",
      operation: "job.run",
      failed: true,
      status: "error",
      job: "sync",
      error: { name: "Error", message: "nope" },
    });

    const quiet = collector();
    const quietLogger = createStructuredLogger({ level: "debug", logSpans: false, sink: quiet.sink });
    const span = quietLogger.startSpan("silent.span");
    span.end();
    expect(quiet.entries).toEqual([]);

    const response = new Response("ok");
    attachTraceHeaders(response, parent);
    expect(response.headers.get("x-crownforms-trace-id")).toBe(parent.traceId);
    expect(response.headers.get("traceparent")).toBe(
      `00-${parent.traceId}-${parent.spanId}-01`,
    );
  });
});
