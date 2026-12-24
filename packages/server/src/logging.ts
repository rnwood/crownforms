import crypto from "node:crypto";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFormat = "json" | "pretty" | "silent";

export interface LogFields {
  [key: string]: unknown;
}

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  service: string;
  message: string;
  [key: string]: unknown;
}

export interface TraceContext {
  /** W3C trace id (32 lowercase hex characters). */
  traceId: string;
  /** Current span id (16 lowercase hex characters). */
  spanId: string;
  /** Parent span id when this span was created from an incoming trace header or parent span. */
  parentSpanId?: string;
  sampled: boolean;
}

export interface ParsedTraceparent {
  traceId: string;
  parentSpanId: string;
  sampled: boolean;
}

export interface CrownFormsLoggingOptions {
  /** Minimum level to emit (default "info"). */
  level?: LogLevel;
  /** Output format: structured JSON lines (default), human-readable pretty lines, or silent. */
  format?: LogFormat;
  /** Service name included in every structured entry (default "crownforms"). */
  service?: string;
  /** Include error stack traces when serialising Error objects (default true). */
  includeStack?: boolean;
  /** Additional field names/patterns (case-insensitive) to redact. */
  redactKeys?: string[];
  /** Custom line sink (for tests, log shippers or custom transports). */
  sink?: (line: string, entry: StructuredLogEntry) => void;
  /** Base fields attached to every log entry and child logger. */
  context?: LogFields;
  /** Emit debug span.start / info span.end records for traced operations (default true). */
  logSpans?: boolean;
}

export interface TraceSpanOptions {
  kind?: string;
  fields?: LogFields;
  /** Incoming W3C traceparent header (preserves trace id and sets parent span id). */
  traceparent?: string | null;
  /** Incoming trace id header when no W3C traceparent is present. */
  traceId?: string | null;
  /** Explicit parent span id. */
  parentSpanId?: string | null;
  /** Optional sampling flag propagated into child spans and traceparent headers. */
  sampled?: boolean;
  /** Emit a debug span.start record (defaults to logger logSpans). */
  logStart?: boolean;
  /** Level for the span.end record (default "info"). */
  endLevel?: LogLevel;
}

export interface TraceSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly sampled: boolean;
  readonly operation: string;
  readonly kind?: string;
  readonly startTime: string;
  setFields(fields: LogFields): void;
  log(level: LogLevel, message: string, fields?: LogFields): void;
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, error?: unknown, fields?: LogFields): void;
  child(operation: string, options?: TraceSpanOptions): TraceSpan;
  /** Record an error on this span; the next end() is marked as failed/error. */
  fail(error: unknown, fields?: LogFields): void;
  /** Complete the span, logging duration/status and returning the emitted entry (if any). */
  end(fields?: LogFields, level?: LogLevel): StructuredLogEntry | undefined;
}

export interface CrownFormsLogger {
  readonly level: LogLevel;
  readonly format: LogFormat;
  readonly service: string;
  log(level: LogLevel, message: string, ...args: unknown[]): void;
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
  child(fields: LogFields): CrownFormsLogger;
  startSpan(operation: string, options?: TraceSpanOptions): TraceSpan;
  traceContext(options?: { traceparent?: string | null; traceId?: string | null; parentSpanId?: string | null; sampled?: boolean }): TraceContext;
}

const LEVEL_WEIGHT: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const DEFAULT_REDACT_PATTERN =
  /authorization|cookie|password|passwd|secret|token|api[-_]?key|signature|private[-_]?key|credential/i;

function normalizeLevel(value: unknown, fallback: LogLevel = "info"): LogLevel {
  return value === "debug" || value === "info" || value === "warn" || value === "error" ? value : fallback;
}

function normalizeFormat(value: unknown, fallback: LogFormat = "json"): LogFormat {
  return value === "json" || value === "pretty" || value === "silent" ? value : fallback;
}

function randomHex(bytes: number): string {
  return crypto.randomBytes(bytes).toString("hex");
}

function isAllZeroHex(value: string): boolean {
  return /^0+$/.test(value);
}

/** Parse a W3C traceparent header (`version-traceid-parentspanid-flags`). */
export function parseTraceparent(value: string | null | undefined): ParsedTraceparent | undefined {
  if (!value || typeof value !== "string") return undefined;
  const match = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i.exec(value.trim());
  if (!match) return undefined;
  const version = match[1]!.toLowerCase();
  if (version === "ff") return undefined;
  const traceId = match[2]!.toLowerCase();
  const parentSpanId = match[3]!.toLowerCase();
  if (isAllZeroHex(traceId) || isAllZeroHex(parentSpanId)) return undefined;
  const flags = Number.parseInt(match[4]!, 16);
  return { traceId, parentSpanId, sampled: (flags & 1) === 1 };
}

/** Format a W3C traceparent header for the supplied trace context. */
export function formatTraceparent(context: Pick<TraceContext, "traceId" | "spanId" | "sampled">): string {
  const traceId = /^[0-9a-f]{32}$/i.test(context.traceId) && !isAllZeroHex(context.traceId)
    ? context.traceId.toLowerCase()
    : randomHex(16);
  const spanId = /^[0-9a-f]{16}$/i.test(context.spanId) && !isAllZeroHex(context.spanId)
    ? context.spanId.toLowerCase()
    : randomHex(8);
  return `00-${traceId}-${spanId}-${context.sampled === false ? "00" : "01"}`;
}

/** Create a new trace/span context, reusing a valid incoming W3C traceparent when present. */
export function createTraceContext(options: {
  traceparent?: string | null;
  traceId?: string | null;
  parentSpanId?: string | null;
  sampled?: boolean;
} = {}): TraceContext {
  const parsed = parseTraceparent(options.traceparent);
  const suppliedTraceId = typeof options.traceId === "string" ? options.traceId.trim().toLowerCase() : "";
  const traceId =
    parsed?.traceId ??
    (/^[0-9a-f]{32}$/.test(suppliedTraceId) && !isAllZeroHex(suppliedTraceId) ? suppliedTraceId : randomHex(16));
  const parentSpanId =
    options.parentSpanId && /^[0-9a-f]{16}$/i.test(options.parentSpanId) && !isAllZeroHex(options.parentSpanId)
      ? options.parentSpanId.toLowerCase()
      : parsed?.parentSpanId;
  const sampled = options.sampled ?? parsed?.sampled ?? true;
  return {
    traceId,
    spanId: randomHex(8),
    ...(parentSpanId ? { parentSpanId } : {}),
    sampled,
  };
}

export function serializeLogError(error: unknown, includeStack = true): Record<string, unknown> {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      ...(includeStack && error.stack ? { stack: error.stack } : {}),
      ...(error.cause !== undefined ? { cause: serializeLogError(error.cause, includeStack) } : {}),
    };
  }
  if (typeof error === "string") return { message: error };
  return { message: String(error) };
}

function sanitizeLogValue(
  value: unknown,
  options: { includeStack: boolean; redactPatterns: RegExp[]; depth?: number; seen?: WeakSet<object> },
): unknown {
  const depth = options.depth ?? 0;
  if (value === null || value === undefined) return value;
  if (value instanceof Error) return serializeLogError(value, options.includeStack);
  if (typeof value === "string") return value.length > 4000 ? `${value.slice(0, 4000)}…` : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") return String(value);
  if (depth >= 5) return "[MaxDepth]";
  if (typeof value === "object") {
    const seen = options.seen ?? new WeakSet<object>();
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    if (Array.isArray(value)) {
      return value.slice(0, 100).map((item) =>
        sanitizeLogValue(item, { ...options, depth: depth + 1, seen }),
      );
    }
    if (value instanceof Date) return value.toISOString();
    if (value instanceof Map) {
      const mapObject: Record<string, unknown> = {};
      for (const [key, entry] of [...value.entries()].slice(0, 50)) {
        const keyName = String(key);
        mapObject[keyName] = options.redactPatterns.some((pattern) => pattern.test(keyName))
          ? "[REDACTED]"
          : sanitizeLogValue(entry, { ...options, depth: depth + 1, seen });
      }
      return mapObject;
    }
    if (value instanceof Set) {
      return [...value.values()].slice(0, 100).map((entry) =>
        sanitizeLogValue(entry, { ...options, depth: depth + 1, seen }),
      );
    }
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, 100)) {
      if (options.redactPatterns.some((pattern) => pattern.test(key))) {
        output[key] = "[REDACTED]";
      } else {
        output[key] = sanitizeLogValue(entry, { ...options, depth: depth + 1, seen });
      }
    }
    return output;
  }
  return String(value);
}

function safePatterns(extra?: string[]): RegExp[] {
  const patterns = [DEFAULT_REDACT_PATTERN];
  for (const value of extra ?? []) {
    if (typeof value !== "string" || value.trim() === "") continue;
    try {
      patterns.push(new RegExp(value, "i"));
    } catch {
      patterns.push(new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
    }
  }
  return patterns;
}

function prettyValue(value: unknown): string {
  if (typeof value === "string") return /\s|=|"/.test(value) ? JSON.stringify(value) : value;
  if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function normalizeArgs(args: unknown[], redactPatterns: RegExp[], includeStack: boolean): LogFields {
  const fields: LogFields = {};
  for (const arg of args) {
    if (arg === undefined || arg === null) continue;
    if (arg instanceof Error) {
      fields.error = serializeLogError(arg, includeStack);
    } else if (typeof arg === "object" && !Array.isArray(arg)) {
      Object.assign(fields, sanitizeLogValue(arg, { includeStack, redactPatterns }) as LogFields);
    } else if (fields.detail === undefined) {
      fields.detail = sanitizeLogValue(arg, { includeStack, redactPatterns });
    } else {
      fields.detail = `${String(fields.detail)} ${String(arg)}`;
    }
  }
  return fields;
}

class StructuredLogger implements CrownFormsLogger {
  readonly level: LogLevel;
  readonly format: LogFormat;
  readonly service: string;
  private readonly options: CrownFormsLoggingOptions;
  private readonly context: LogFields;
  private readonly redactPatterns: RegExp[];
  private readonly includeStack: boolean;

  constructor(options: CrownFormsLoggingOptions = {}, context?: LogFields) {
    this.options = options;
    this.level = normalizeLevel(options.level, "info");
    this.format = normalizeFormat(options.format, "json");
    this.service = options.service?.trim() || "crownforms";
    this.context = context ?? options.context ?? {};
    this.redactPatterns = safePatterns(options.redactKeys);
    this.includeStack = options.includeStack !== false;
  }

  private emit(level: LogLevel, message: string, fields: LogFields = {}): StructuredLogEntry | undefined {
    if (this.format === "silent") return undefined;
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.level]) return undefined;
    const timestamp = new Date().toISOString();
    const merged = sanitizeLogValue(
      { ...this.context, ...fields, timestamp, level, service: this.service, message },
      { includeStack: this.includeStack, redactPatterns: this.redactPatterns },
    ) as StructuredLogEntry;
    // Keep the canonical top-level ordering stable for JSON lines.
    const { timestamp: ts, level: lv, service: sv, message: msg, ...rest } = merged;
    const ordered: StructuredLogEntry = {
      timestamp: ts,
      level: lv,
      service: sv,
      message: msg,
      ...rest,
    };
    const line =
      this.format === "pretty"
        ? [
            `[${ordered.timestamp}]`,
            ordered.level.toUpperCase().padEnd(5),
            ordered.service,
            ordered.message,
            ...Object.entries(ordered)
              .filter(([key]) => !["timestamp", "level", "service", "message"].includes(key))
              .map(([key, value]) => `${key}=${prettyValue(value)}`),
          ].join(" ")
        : JSON.stringify(ordered);
    if (this.options.sink) {
      this.options.sink(line, ordered);
    } else if (this.format === "json") {
      const stream = level === "error" || level === "warn" ? process.stderr : process.stdout;
      stream.write(`${line}\n`);
    } else {
      const stream = level === "error" || level === "warn" ? process.stderr : process.stdout;
      stream.write(`${line}\n`);
    }
    return ordered;
  }

  log(level: LogLevel, message: string, ...args: unknown[]): void {
    const normalized = normalizeLevel(level, "info");
    const fields = normalizeArgs(args, this.redactPatterns, this.includeStack);
    this.emit(normalized, message, fields);
  }
  debug(message: string, ...args: unknown[]): void {
    this.log("debug", message, ...args);
  }
  info(message: string, ...args: unknown[]): void {
    this.log("info", message, ...args);
  }
  warn(message: string, ...args: unknown[]): void {
    this.log("warn", message, ...args);
  }
  error(message: string, ...args: unknown[]): void {
    this.log("error", message, ...args);
  }

  child(fields: LogFields): CrownFormsLogger {
    const sanitized = sanitizeLogValue(fields, {
      includeStack: this.includeStack,
      redactPatterns: this.redactPatterns,
    }) as LogFields;
    return new StructuredLogger(this.options, { ...this.context, ...sanitized });
  }

  traceContext(options: {
    traceparent?: string | null;
    traceId?: string | null;
    parentSpanId?: string | null;
    sampled?: boolean;
  } = {}): TraceContext {
    return createTraceContext(options);
  }

  startSpan(operation: string, options: TraceSpanOptions = {}): TraceSpan {
    const context = createTraceContext({
      traceparent: options.traceparent,
      traceId: options.traceId,
      parentSpanId: options.parentSpanId,
      sampled: options.sampled,
    });
    const logger = this;
    const includeStack = this.includeStack;
    let fields: LogFields = {
      operation,
      ...(options.kind ? { kind: options.kind } : {}),
      ...(options.fields ? (sanitizeLogValue(options.fields, { includeStack, redactPatterns: this.redactPatterns }) as LogFields) : {}),
    };
    let failed = false;
    let failure: unknown;
    let hasFailure = false;
    let ended = false;
    const startMs = Date.now();
    const embedded = {
      traceId: context.traceId,
      spanId: context.spanId,
      ...(context.parentSpanId ? { parentSpanId: context.parentSpanId } : {}),
      sampled: context.sampled,
    } satisfies LogFields;
    const span: TraceSpan = {
      traceId: context.traceId,
      spanId: context.spanId,
      ...(context.parentSpanId ? { parentSpanId: context.parentSpanId } : {}),
      sampled: context.sampled,
      operation,
      ...(options.kind ? { kind: options.kind } : {}),
      startTime: new Date(startMs).toISOString(),
      setFields(extra) {
        fields = { ...fields, ...extra };
      },
      log(level, message, extra) {
        logger.log(level, message, { ...embedded, ...fields, ...(extra ?? {}) });
      },
      debug(message, extra) {
        span.log("debug", message, extra);
      },
      info(message, extra) {
        span.log("info", message, extra);
      },
      warn(message, extra) {
        span.log("warn", message, extra);
      },
      error(message, error, extra) {
        failed = true;
        logger.error(message, { ...embedded, ...fields, ...(extra ?? {}), ...(error !== undefined ? { error } : {}) });
      },
      fail(error, extra) {
        failed = true;
        failure = error;
        hasFailure = true;
        if (extra) fields = { ...fields, ...extra };
      },
      child(childOperation, childOptions = {}) {
        return logger.startSpan(childOperation, {
          ...childOptions,
          traceId: context.traceId,
          parentSpanId: context.spanId,
          sampled: context.sampled,
          ...(childOptions.fields ? { fields: childOptions.fields } : {}),
        });
      },
      end(endFields = {}, level) {
        if (ended) return undefined;
        ended = true;
        const durationMs = Date.now() - startMs;
        const status = endFields.status ?? (failed ? "error" : "ok");
        const endLevel: LogLevel = level ?? options.endLevel ?? (failed || status === "error" ? "error" : "info");
        const fieldsToLog: LogFields = {
          ...embedded,
          ...fields,
          ...endFields,
          ...(failed ? { failed: true } : {}),
          ...(hasFailure ? { error: failure } : {}),
          durationMs,
          status,
        };
        if (logger.options.logSpans === false) return undefined;
        return logger.emit(endLevel, "span.end", fieldsToLog);
      },
    };
    if (this.options.logSpans !== false && options.logStart !== false) {
      this.emit("debug", "span.start", {
        ...embedded,
        ...fields,
        startTime: span.startTime,
      });
    }
    return span;
  }
}

/** Create a configured CrownForms logger (structured JSON lines by default). */
export function createStructuredLogger(options: CrownFormsLoggingOptions = {}): CrownFormsLogger {
  return new StructuredLogger(options);
}

/** Log field redaction helper (exposed for tests/custom transports). */
export function sanitizeLogFields(fields: LogFields, options: { redactKeys?: string[]; includeStack?: boolean } = {}): LogFields {
  return sanitizeLogValue(fields, {
    includeStack: options.includeStack !== false,
    redactPatterns: safePatterns(options.redactKeys),
  }) as LogFields;
}

/** Helper to attach trace headers to an outgoing/incoming Fetch Response. */
export function attachTraceHeaders(response: Response, span: Pick<TraceSpan, "traceId" | "spanId" | "sampled">): void {
  try {
    response.headers.set("X-CrownForms-Trace-Id", span.traceId);
    response.headers.set("traceparent", formatTraceparent({ traceId: span.traceId, spanId: span.spanId, sampled: span.sampled }));
  } catch {
    // Some immutable response headers (for example proxied responses) may reject additional headers.
  }
}
