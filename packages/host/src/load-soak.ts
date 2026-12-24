import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { FormDefinition } from "@crownforms/core";

export const LOAD_SOAK_SCHEMA_VERSION = 1 as const;
export const LOAD_TEST_FORM_ID = "load-test";
export const LOAD_SOAK_DEFAULT_CONCURRENCY = 8;
export const LOAD_SOAK_DEFAULT_DURATION_MS = 30_000;

export type LoadSoakScenario = "health" | "form" | "mixed";

export interface LoadSoakThresholds {
  /** Maximum failed request fraction (0..1). */
  maxErrorRate?: number;
  /** Maximum p95 latency per HTTP request in milliseconds. */
  p95Ms?: number;
  /** Maximum p95 latency per complete journey in milliseconds. */
  journeyP95Ms?: number;
  /** Minimum overall HTTP requests per second. */
  minRps?: number;
}

/** Starting reference targets; override for your deployment/hardware. */
export const DEFAULT_LOAD_SOAK_TARGETS: Record<LoadSoakScenario, LoadSoakThresholds> = {
  health: { maxErrorRate: 0.001, p95Ms: 250 },
  form: { maxErrorRate: 0.01, p95Ms: 1500, journeyP95Ms: 5000 },
  mixed: { maxErrorRate: 0.01, p95Ms: 1500, journeyP95Ms: 5000 },
};

export interface LoadSoakLatencyStats {
  count: number;
  minMs: number;
  meanMs: number;
  p50Ms: number;
  p90Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

export interface LoadSoakStepStats extends LoadSoakLatencyStats {
  step: string;
  ok: number;
  failed: number;
  errorRate: number;
  rps: number;
  statuses: Record<string, number>;
}

export interface LoadSoakErrorSummary {
  step: string;
  status?: number;
  message: string;
  count: number;
}

export interface LoadSoakTargetCheck {
  metric: "errorRate" | "rps" | "p95Ms" | "journeyP95Ms";
  operator: "<=" | ">=";
  actual: number;
  target: number;
  passed: boolean;
  description: string;
}

export interface LoadSoakTargetsReport {
  status: "disabled" | "passed" | "failed";
  configured: LoadSoakThresholds;
  checks: LoadSoakTargetCheck[];
  failures: string[];
}

export interface LoadSoakReport {
  schemaVersion: typeof LOAD_SOAK_SCHEMA_VERSION;
  kind: "crownforms.load-soak";
  label?: string;
  scenario: LoadSoakScenario;
  formId: string;
  baseUrl: string;
  startedAt: string;
  endedAt: string;
  /** Actual wall-clock runtime in milliseconds (includes warmup). */
  durationMs: number;
  config: {
    concurrency: number;
    durationMs: number;
    warmupMs: number;
    thinkTimeMs: number;
    maxJourneys?: number;
    requestTimeoutMs: number;
  };
  requests: {
    total: number;
    ok: number;
    failed: number;
    errorRate: number;
    rps: number;
    byStatus: Record<string, number>;
    byStep: Record<string, LoadSoakStepStats>;
  };
  journeys: {
    total: number;
    completed: number;
    failed: number;
    rps: number;
    formCompleted: number;
    formFailed: number;
    healthCompleted: number;
    healthFailed: number;
  };
  latencyMs: LoadSoakLatencyStats;
  journeyLatencyMs: LoadSoakLatencyStats;
  formJourneyLatencyMs: LoadSoakLatencyStats;
  healthJourneyLatencyMs: LoadSoakLatencyStats;
  errors: LoadSoakErrorSummary[];
  targets: LoadSoakTargetsReport;
  environment: {
    node: string;
    platform: string;
    arch: string;
    cpuCount: number;
    totalMemoryMb: number;
  };
}

export interface LoadSoakOptions {
  /** Running host URL, for example `http://127.0.0.1:3000`. */
  baseUrl: string;
  scenario?: LoadSoakScenario;
  /** Form used by the `form`/`mixed` scenarios (default `load-test`). */
  formId?: string;
  concurrency?: number;
  /** Measured workload duration in milliseconds (default 30s). */
  durationMs?: number;
  /** Optional warmup before recording samples (default 0). */
  warmupMs?: number;
  /** Optional pause between journeys per worker (default 0). */
  thinkTimeMs?: number;
  /** Stop after this many journeys (smoke/CI runs); includes warmup journeys. */
  maxJourneys?: number;
  requestTimeoutMs?: number;
  label?: string;
  /** Override/merge reference targets; pass `null` to disable target checks. */
  targets?: LoadSoakThresholds | null;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export interface LoadSoakTargetMetrics {
  errorRate: number;
  rps: number;
  p95Ms: number;
  journeyP95Ms: number;
}

export interface LoadSoakManagedHost {
  baseUrl: string;
  port: number;
  database: "sqlite" | "postgres";
  /** Temporary directory used for generated forms and (unless supplied) SQLite data. */
  tempDirectory: string;
  pid?: number;
  logs(): string[];
  stop(): Promise<void>;
}

export interface LoadSoakHostArgsInput {
  formsDirectory: string;
  port: number;
  hostname?: string;
  databasePath?: string;
  postgresUrl?: string;
  postgresSsl?: boolean;
  postgresNoVerify?: boolean;
  hostLogLevel?: "debug" | "info" | "warn" | "error" | "silent";
}

export interface StartLoadSoakHostOptions extends Omit<LoadSoakHostArgsInput, "formsDirectory" | "port"> {
  /** Absolute path to `packages/host/dist/cli.js`. */
  cliPath: string;
  port?: number;
  formId?: string;
  formDefinition?: FormDefinition;
  startupTimeoutMs?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  /** Login as the fake admin and grant Anonymous Users forms.complete (default true). */
  bootstrap?: boolean;
  /** Keep the temporary forms/database directory after stopping the host. */
  keepData?: boolean;
}

class LoadSoakRequestError extends Error {
  constructor(
    readonly step: string,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "LoadSoakRequestError";
  }
}

class LoadSoakJourneyError extends Error {
  constructor(
    readonly step: string,
    message: string,
  ) {
    super(message);
    this.name = "LoadSoakJourneyError";
  }
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function clampDigits(value: number, digits = 4): number {
  return round(value, digits);
}

function sortedLatencyStats(values: number[]): LoadSoakLatencyStats & { sorted: number[]; mean: number } {
  if (values.length === 0) {
    return {
      count: 0,
      minMs: 0,
      meanMs: 0,
      p50Ms: 0,
      p90Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      maxMs: 0,
      sorted: [],
      mean: 0,
    };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const count = sorted.length;
  const sum = sorted.reduce((total, value) => total + value, 0);
  const pick = (percentile: number): number => {
    const index = Math.min(
      count - 1,
      Math.max(0, Math.ceil((percentile / 100) * count) - 1),
    );
    return sorted[index] ?? 0;
  };
  return {
    count,
    minMs: sorted[0] ?? 0,
    meanMs: sum / count,
    p50Ms: pick(50),
    p90Ms: pick(90),
    p95Ms: pick(95),
    p99Ms: pick(99),
    maxMs: sorted[count - 1] ?? 0,
    sorted,
    mean: sum / count,
  };
}

/** Nearest-rank percentile summary (p50/p90/p95/p99); empty input returns zeros. */
export function summarizeLatencies(values: number[]): LoadSoakLatencyStats {
  const stats = sortedLatencyStats(values);
  return {
    count: stats.count,
    minMs: round(stats.minMs),
    meanMs: round(stats.meanMs),
    p50Ms: round(stats.p50Ms),
    p90Ms: round(stats.p90Ms),
    p95Ms: round(stats.p95Ms),
    p99Ms: round(stats.p99Ms),
    maxMs: round(stats.maxMs),
  };
}

/** Evaluate target checks against observed metrics. */
export function evaluateLoadSoakTargets(
  metrics: LoadSoakTargetMetrics,
  thresholds: LoadSoakThresholds | null | undefined,
): LoadSoakTargetsReport {
  if (thresholds === null || thresholds === undefined) {
    return { status: "disabled", configured: {}, checks: [], failures: [] };
  }
  const checks: LoadSoakTargetCheck[] = [];
  const add = (
    metric: LoadSoakTargetCheck["metric"],
    operator: "<=" | ">=",
    actual: number,
    target: number,
    description: string,
  ): void => {
    const passed = operator === "<=" ? actual <= target : actual >= target;
    checks.push({ metric, operator, actual: clampDigits(actual), target, passed, description });
  };
  if (thresholds.maxErrorRate !== undefined) {
    add(
      "errorRate",
      "<=",
      metrics.errorRate,
      thresholds.maxErrorRate,
      `error rate <= ${round(thresholds.maxErrorRate * 100, 3)}%`,
    );
  }
  if (thresholds.p95Ms !== undefined) {
    add("p95Ms", "<=", metrics.p95Ms, thresholds.p95Ms, `request p95 <= ${thresholds.p95Ms} ms`);
  }
  if (thresholds.journeyP95Ms !== undefined) {
    add(
      "journeyP95Ms",
      "<=",
      metrics.journeyP95Ms,
      thresholds.journeyP95Ms,
      `journey p95 <= ${thresholds.journeyP95Ms} ms`,
    );
  }
  if (thresholds.minRps !== undefined) {
    add("rps", ">=", metrics.rps, thresholds.minRps, `throughput >= ${thresholds.minRps} req/s`);
  }
  const failures = checks
    .filter((check) => !check.passed)
    .map(
      (check) =>
        `${check.metric}: actual ${check.actual} ${check.operator} target ${check.target} (failed)`,
    );
  return {
    status: failures.length > 0 ? "failed" : "passed",
    configured: { ...thresholds },
    checks,
    failures,
  };
}

/** Built-in public form used by the form and mixed scenarios. */
export function createLoadTestForm(formId = LOAD_TEST_FORM_ID): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: formId,
    name: formId,
    title: "Load test form",
    description: "Synthetic public form used by the CrownForms load and soak harness.",
    sections: [
      {
        id: "details",
        title: "Details",
        fields: [
          { key: "name", type: "text", label: "Name", required: true },
          {
            key: "service",
            type: "radio",
            label: "Service",
            required: true,
            options: [
              { label: "Bins", value: "bins" },
              { label: "Roads", value: "roads" },
            ],
          },
          { key: "amount", type: "number", label: "Amount", defaultValue: "10" },
        ],
      },
      {
        id: "confirm",
        title: "Confirm",
        fields: [{ key: "agree", type: "checkbox", label: "I agree", required: true }],
      },
    ],
    flow: {
      start: "step-details",
      stages: [
        { id: "step-details", title: "Details", type: "form", sectionId: "details", next: "step-confirm" },
        { id: "step-confirm", title: "Confirm", type: "form", sectionId: "confirm", next: "done" },
        { id: "done", title: "Done", type: "confirmation" },
      ],
    },
    submission: { message: "Load test submission received." },
  };
}

/** Parse `500ms`, `30s`, `5m`, `1h` or a bare millisecond number. */
export function parseLoadSoakDuration(value: string | number, name = "duration"): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) throw new Error(`Invalid ${name}: ${value}`);
    return value;
  }
  const raw = value.trim().toLowerCase();
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const ms = Number(raw);
    if (!Number.isFinite(ms) || ms < 0) throw new Error(`Invalid ${name}: ${value}`);
    return ms;
  }
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)$/.exec(raw);
  if (!match) throw new Error(`Invalid ${name} "${value}". Use ms, s, m or h (for example 500ms, 30s, 5m).`);
  const amount = Number(match[1]);
  const unit = match[2];
  const multiplier =
    unit === "ms" ? 1 : unit === "s" ? 1_000 : unit === "m" ? 60_000 : 3_600_000;
  return amount * multiplier;
}

function validateOptions(options: LoadSoakOptions): {
  baseUrl: string;
  scenario: LoadSoakScenario;
  formId: string;
  concurrency: number;
  durationMs: number;
  warmupMs: number;
  thinkTimeMs: number;
  maxJourneys?: number;
  requestTimeoutMs: number;
  thresholds: LoadSoakThresholds | null;
  fetchImpl: typeof fetch;
  signal?: AbortSignal;
  label?: string;
} {
  if (!options || typeof options !== "object") throw new Error("runLoadSoak requires options.");
  if (typeof options.baseUrl !== "string" || options.baseUrl.trim() === "") {
    throw new Error("runLoadSoak requires baseUrl.");
  }
  let parsed: URL;
  try {
    parsed = new URL(options.baseUrl);
  } catch {
    throw new Error(`Invalid baseUrl "${options.baseUrl}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`baseUrl must use http or https, got "${parsed.protocol}".`);
  }
  const scenario = options.scenario ?? "form";
  if (scenario !== "health" && scenario !== "form" && scenario !== "mixed") {
    throw new Error(`Invalid scenario "${String(scenario)}". Expected health, form or mixed.`);
  }
  const formId = options.formId?.trim() || LOAD_TEST_FORM_ID;
  const concurrency = options.concurrency ?? LOAD_SOAK_DEFAULT_CONCURRENCY;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 1024) {
    throw new Error(`Invalid concurrency "${String(concurrency)}". Expected an integer between 1 and 1024.`);
  }
  const durationMs = options.durationMs ?? LOAD_SOAK_DEFAULT_DURATION_MS;
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new Error(`Invalid durationMs "${String(durationMs)}". Expected a positive number.`);
  }
  const warmupMs = options.warmupMs ?? 0;
  if (!Number.isFinite(warmupMs) || warmupMs < 0) {
    throw new Error(`Invalid warmupMs "${String(warmupMs)}". Expected a non-negative number.`);
  }
  const thinkTimeMs = options.thinkTimeMs ?? 0;
  if (!Number.isFinite(thinkTimeMs) || thinkTimeMs < 0) {
    throw new Error(`Invalid thinkTimeMs "${String(thinkTimeMs)}". Expected a non-negative number.`);
  }
  const maxJourneys = options.maxJourneys;
  if (
    maxJourneys !== undefined &&
    (!Number.isInteger(maxJourneys) || maxJourneys < 1)
  ) {
    throw new Error(`Invalid maxJourneys "${String(maxJourneys)}". Expected a positive integer.`);
  }
  const requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
  if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs <= 0) {
    throw new Error(`Invalid requestTimeoutMs "${String(requestTimeoutMs)}". Expected a positive number.`);
  }
  const thresholds =
    options.targets === null
      ? null
      : { ...DEFAULT_LOAD_SOAK_TARGETS[scenario], ...(options.targets ?? {}) };
  return {
    baseUrl: parsed.toString().replace(/\/+$/, ""),
    scenario,
    formId,
    concurrency,
    durationMs,
    warmupMs,
    thinkTimeMs,
    ...(maxJourneys !== undefined ? { maxJourneys } : {}),
    requestTimeoutMs,
    thresholds,
    fetchImpl: options.fetchImpl ?? fetch,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.label ? { label: options.label } : {}),
  };
}

function getSetCookieHeaders(headers: Headers): string[] {
  const candidate = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof candidate.getSetCookie === "function") {
    return candidate.getSetCookie();
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

function cookiePairsFromResponse(response: Response): string[] {
  return getSetCookieHeaders(response.headers)
    .map((raw) => raw.split(";")[0]?.trim() ?? "")
    .filter((pair) => pair.length > 0 && pair.includes("="));
}

function mergeCookies(jar: string[], response: Response): void {
  for (const pair of cookiePairsFromResponse(response)) {
    const name = pair.slice(0, pair.indexOf("="));
    if (!name) continue;
    const existingIndex = jar.findIndex((entry) => entry.startsWith(`${name}=`));
    if (existingIndex >= 0) jar[existingIndex] = pair;
    else jar.push(pair);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    timer.unref?.();
    signal?.addEventListener("abort", finish, { once: true });
  });
}

function requestSignal(parent: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`request timed out after ${timeoutMs}ms`)), timeoutMs);
  timer.unref?.();
  const onAbort = (): void => controller.abort(parent?.reason);
  if (parent) {
    if (parent.aborted) controller.abort(parent.reason);
    else parent.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cancel: () => {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onAbort);
    },
  };
}

function viewRevision(body: unknown, step: string): number {
  const revision = (body as { view?: { revision?: unknown } } | undefined)?.view?.revision;
  if (typeof revision !== "number") throw new LoadSoakJourneyError(step, "response did not include view.revision");
  return revision;
}

function viewSessionId(body: unknown): string {
  const sessionId = (body as { view?: { sessionId?: unknown } } | undefined)?.view?.sessionId;
  if (typeof sessionId !== "string" || sessionId.trim() === "") {
    throw new LoadSoakJourneyError("form:createSession", "response did not include view.sessionId");
  }
  return sessionId;
}

/** Run a configured load/soak workload against a CrownForms host and return a detailed report. */
export async function runLoadSoak(options: LoadSoakOptions): Promise<LoadSoakReport> {
  const config = validateOptions(options);
  const startedAt = new Date().toISOString();
  const runTag = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const start = performance.now();
  const warmupEnd = start + config.warmupMs;
  const endAt = start + config.warmupMs + config.durationMs;
  const signal = config.signal;

  let claimedJourneys = 0;
  const requestLatencies: number[] = [];
  const journeyLatencies: number[] = [];
  const formJourneyLatencies: number[] = [];
  const healthJourneyLatencies: number[] = [];
  const stepMap = new Map<string, { latencies: number[]; ok: number; failed: number; statuses: Record<string, number> }>();
  const statusCounts: Record<string, number> = {};
  const errors = new Map<string, LoadSoakErrorSummary>();
  let requestsTotal = 0;
  let requestsOk = 0;
  let requestsFailed = 0;
  let formCompleted = 0;
  let formFailed = 0;
  let healthCompleted = 0;
  let healthFailed = 0;

  const recordError = (step: string, message: string, status?: number): void => {
    const key = `${step}|${status ?? "network"}|${message}`;
    const existing = errors.get(key);
    if (existing) existing.count += 1;
    else {
      errors.set(key, {
        step,
        ...(status !== undefined ? { status } : {}),
        message,
        count: 1,
      });
    }
  };

  const recordRequest = (
    step: string,
    durationMs: number,
    status: number | undefined,
    errorMessage: string | undefined,
    record: boolean,
  ): void => {
    if (!record) return;
    const statusKey = status === undefined ? "network_error" : String(status);
    statusCounts[statusKey] = (statusCounts[statusKey] ?? 0) + 1;
    requestsTotal += 1;
    if (errorMessage === undefined) requestsOk += 1;
    else {
      requestsFailed += 1;
      recordError(step, errorMessage, status);
    }
    requestLatencies.push(durationMs);
    let accumulator = stepMap.get(step);
    if (!accumulator) {
      accumulator = { latencies: [], ok: 0, failed: 0, statuses: {} };
      stepMap.set(step, accumulator);
    }
    accumulator.latencies.push(durationMs);
    if (errorMessage === undefined) accumulator.ok += 1;
    else accumulator.failed += 1;
    accumulator.statuses[statusKey] = (accumulator.statuses[statusKey] ?? 0) + 1;
  };

  const recordJourney = (kind: "form" | "health", ok: boolean, durationMs: number, record: boolean): void => {
    if (!record) return;
    journeyLatencies.push(durationMs);
    if (kind === "form") {
      formJourneyLatencies.push(durationMs);
      if (ok) formCompleted += 1;
      else formFailed += 1;
    } else {
      healthJourneyLatencies.push(durationMs);
      if (ok) healthCompleted += 1;
      else healthFailed += 1;
    }
  };

  const request = async (
    step: string,
    pathname: string,
    init: { method: string; body?: unknown; cookie?: string; expected: number[] },
    record: boolean,
  ): Promise<{ response: Response; body: unknown }> => {
    const url = `${config.baseUrl}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
    const headers = new Headers();
    if (init.cookie) headers.set("cookie", init.cookie);
    if (init.body !== undefined) headers.set("content-type", "application/json");
    const started = performance.now();
    let status: number | undefined;
    let response: Response | undefined;
    let body: unknown;
    let errorMessage: string | undefined;
    const timeout = requestSignal(signal, config.requestTimeoutMs);
    try {
      response = await config.fetchImpl(url, {
        method: init.method,
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        redirect: "manual",
        signal: timeout.signal,
      });
      status = response.status;
      const text = await response.text();
      if (!init.expected.includes(status)) {
        errorMessage = `expected HTTP ${init.expected.join("/")}, got ${status}`;
      } else {
        try {
          body = text.trim() === "" ? {} : (JSON.parse(text) as unknown);
        } catch {
          errorMessage = "response was not valid JSON";
        }
      }
    } catch (error) {
      errorMessage = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    } finally {
      timeout.cancel();
    }
    const durationMs = Math.max(0, performance.now() - started);
    recordRequest(step, durationMs, status, errorMessage, record);
    if (errorMessage !== undefined || !response) {
      throw new LoadSoakRequestError(step, errorMessage ?? "request failed", status);
    }
    return { response, body };
  };

  const runHealthJourney = async (record: boolean): Promise<void> => {
    const result = await request("health:healthz", "/healthz", { method: "GET", expected: [200] }, record);
    const status = (result.body as { status?: unknown } | undefined)?.status;
    if (status !== "ok") {
      throw new LoadSoakJourneyError("health:healthz", `expected health status ok, got ${String(status)}`);
    }
  };

  const runFormJourney = async (seq: number, record: boolean, cookieJar: string[]): Promise<void> => {
    const formPath = encodeURIComponent(config.formId);
    const call = async (
      step: string,
      method: string,
      pathname: string,
      body: unknown | undefined,
      expected: number[],
    ) => {
      const result = await request(
        step,
        pathname,
        {
          method,
          ...(body !== undefined ? { body } : {}),
          ...(cookieJar.length > 0 ? { cookie: cookieJar.join("; ") } : {}),
          expected,
        },
        record,
      );
      mergeCookies(cookieJar, result.response);
      return result;
    };

    await call("form:definition", "GET", `/v1/forms/${formPath}/current`, undefined, [200]);
    const created = await call("form:createSession", "POST", `/v1/forms/${formPath}/sessions`, {}, [201]);
    const sessionId = viewSessionId(created.body);
    let revision = viewRevision(created.body, "form:createSession");
    const sessionPath = `/v1/sessions/${encodeURIComponent(sessionId)}`;

    const patch = async (step: string, changes: Record<string, unknown>): Promise<void> => {
      const result = await call(step, "PATCH", sessionPath, { revision, changes }, [200]);
      revision = viewRevision(result.body, step);
    };
    const navigate = async (step: string): Promise<void> => {
      const result = await call(step, "POST", `${sessionPath}/navigation`, { revision, action: "next" }, [200]);
      revision = viewRevision(result.body, step);
    };

    await patch("form:patchDetails", {
      name: `Load User ${seq + 1}`,
      service: seq % 2 === 0 ? "bins" : "roads",
      amount: String(10 + (seq % 50)),
    });
    await navigate("form:navigateDetails");
    await patch("form:patchConfirm", { agree: true });
    await navigate("form:navigateCheck");
    const submitted = await call(
      "form:submit",
      "POST",
      `${sessionPath}/submit`,
      { revision, idempotencyKey: `load-${runTag}-${seq}` },
      [200],
    );
    const phase = (submitted.body as { view?: { phase?: unknown } } | undefined)?.view?.phase;
    if (phase !== "success") {
      throw new LoadSoakJourneyError("form:submit", `expected success phase, got ${String(phase)}`);
    }
  };

  const claim = (): { seq: number; inWarmup: boolean } | undefined => {
    if (signal?.aborted) return undefined;
    if (config.maxJourneys !== undefined && claimedJourneys >= config.maxJourneys) return undefined;
    const current = performance.now();
    if (current >= endAt) return undefined;
    const seq = claimedJourneys;
    claimedJourneys += 1;
    return { seq, inWarmup: config.warmupMs > 0 && current < warmupEnd };
  };

  const worker = async (): Promise<void> => {
    for (;;) {
      const claimed = claim();
      if (!claimed) return;
      const record = !claimed.inWarmup;
      const kind: "form" | "health" =
        config.scenario === "health"
          ? "health"
          : config.scenario === "form"
            ? "form"
            : claimed.seq % 4 === 0
              ? "health"
              : "form";
      const journeyStart = performance.now();
      let ok = true;
      try {
        if (kind === "health") await runHealthJourney(record);
        else await runFormJourney(claimed.seq, record, []);
      } catch (error) {
        ok = false;
        if (record && !(error instanceof LoadSoakRequestError)) {
          if (error instanceof LoadSoakJourneyError) {
            recordError(error.step, error.message);
          } else {
            recordError(
              `journey:${kind}`,
              error instanceof Error ? error.message : String(error),
            );
          }
        }
      }
      recordJourney(kind, ok, Math.max(0, performance.now() - journeyStart), record);
      if (config.thinkTimeMs > 0) {
        const remaining = endAt - performance.now();
        if (remaining <= 0) return;
        await sleep(Math.min(config.thinkTimeMs, remaining), signal);
      }
    }
  };

  await Promise.all(Array.from({ length: config.concurrency }, () => worker()));
  const measuredEnd = performance.now();
  const endedAt = new Date().toISOString();
  const actualDurationMs = Math.max(1, measuredEnd - start);
  const seconds = actualDurationMs / 1_000;
  const requestStats = sortedLatencyStats(requestLatencies);
  const overallLatency = summarizeLatencies(requestLatencies);
  const journeyLatency = summarizeLatencies(journeyLatencies);
  const byStep: Record<string, LoadSoakStepStats> = {};
  for (const step of [...stepMap.keys()].sort()) {
    const accumulator = stepMap.get(step)!;
    const stats = summarizeLatencies(accumulator.latencies);
    const count = accumulator.ok + accumulator.failed;
    byStep[step] = {
      step,
      ok: accumulator.ok,
      failed: accumulator.failed,
      errorRate: count > 0 ? clampDigits(accumulator.failed / count) : 0,
      rps: round(count / seconds),
      ...stats,
      statuses: { ...accumulator.statuses },
    };
  }
  const byStatus: Record<string, number> = {};
  for (const key of Object.keys(statusCounts).sort((a, b) => {
    if (a === "network_error") return 1;
    if (b === "network_error") return -1;
    return Number(a) - Number(b);
  })) {
    byStatus[key] = statusCounts[key] ?? 0;
  }
  const totalJourneys = formCompleted + formFailed + healthCompleted + healthFailed;
  const errorRate = requestsTotal > 0 ? requestsFailed / requestsTotal : 0;
  const rps = requestsTotal / seconds;
  const targetsReport = evaluateLoadSoakTargets(
    {
      errorRate,
      rps,
      p95Ms: requestStats.p95Ms,
      journeyP95Ms: journeyLatency.p95Ms,
    },
    config.thresholds,
  );
  return {
    schemaVersion: LOAD_SOAK_SCHEMA_VERSION,
    kind: "crownforms.load-soak",
    ...(config.label ? { label: config.label } : {}),
    scenario: config.scenario,
    formId: config.formId,
    baseUrl: config.baseUrl,
    startedAt,
    endedAt,
    durationMs: Math.round(actualDurationMs),
    config: {
      concurrency: config.concurrency,
      durationMs: config.durationMs,
      warmupMs: config.warmupMs,
      thinkTimeMs: config.thinkTimeMs,
      ...(config.maxJourneys !== undefined ? { maxJourneys: config.maxJourneys } : {}),
      requestTimeoutMs: config.requestTimeoutMs,
    },
    requests: {
      total: requestsTotal,
      ok: requestsOk,
      failed: requestsFailed,
      errorRate: clampDigits(errorRate),
      rps: round(rps),
      byStatus,
      byStep,
    },
    journeys: {
      total: totalJourneys,
      completed: formCompleted + healthCompleted,
      failed: formFailed + healthFailed,
      rps: round(totalJourneys / seconds),
      formCompleted,
      formFailed,
      healthCompleted,
      healthFailed,
    },
    latencyMs: overallLatency,
    journeyLatencyMs: journeyLatency,
    formJourneyLatencyMs: summarizeLatencies(formJourneyLatencies),
    healthJourneyLatencyMs: summarizeLatencies(healthJourneyLatencies),
    errors: [...errors.values()].sort(
      (a, b) => b.count - a.count || a.step.localeCompare(b.step) || a.message.localeCompare(b.message),
    ),
    targets: targetsReport,
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpuCount: typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length,
      totalMemoryMb: Math.round(os.totalmem() / 1_048_576),
    },
  };
}

function formatNumber(value: number, digits = 2): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "0";
}

function markdownCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/** Concise plain-text report suitable for terminals and CI logs. */
export function formatLoadSoakSummary(report: LoadSoakReport): string {
  const targetStatus = report.targets.status.toUpperCase();
  const lines: string[] = [];
  lines.push(
    `CrownForms load/soak — ${report.scenario}${report.label ? ` [${report.label}]` : ""} — targets ${targetStatus}`,
  );
  lines.push(
    `Target ${report.baseUrl} | concurrency ${report.config.concurrency} | configured ${formatNumber(
      report.config.durationMs / 1000,
      1,
    )}s | actual ${formatNumber(report.durationMs / 1000, 2)}s${report.config.maxJourneys !== undefined ? ` | max journeys ${report.config.maxJourneys}` : ""}`,
  );
  lines.push(
    `Requests ${report.requests.total} total, ${report.requests.ok} ok, ${report.requests.failed} failed (${formatNumber(
      report.requests.errorRate * 100,
      2,
    )}%), ${formatNumber(report.requests.rps, 2)} req/s`,
  );
  lines.push(
    `Journeys ${report.journeys.total} total, ${report.journeys.completed} completed, ${report.journeys.failed} failed, ${formatNumber(
      report.journeys.rps,
      2,
    )}/s (form ${report.journeys.formCompleted}/${report.journeys.formFailed}, health ${report.journeys.healthCompleted}/${report.journeys.healthFailed})`,
  );
  lines.push(
    `Request latency ms: min ${formatNumber(report.latencyMs.minMs, 1)} mean ${formatNumber(
      report.latencyMs.meanMs,
      1,
    )} p50 ${formatNumber(report.latencyMs.p50Ms, 1)} p90 ${formatNumber(report.latencyMs.p90Ms, 1)} p95 ${formatNumber(
      report.latencyMs.p95Ms,
      1,
    )} p99 ${formatNumber(report.latencyMs.p99Ms, 1)} max ${formatNumber(report.latencyMs.maxMs, 1)}`,
  );
  lines.push(
    `Journey latency ms: mean ${formatNumber(report.journeyLatencyMs.meanMs, 1)} p50 ${formatNumber(
      report.journeyLatencyMs.p50Ms,
      1,
    )} p95 ${formatNumber(report.journeyLatencyMs.p95Ms, 1)} p99 ${formatNumber(
      report.journeyLatencyMs.p99Ms,
      1,
    )} max ${formatNumber(report.journeyLatencyMs.maxMs, 1)}`,
  );
  lines.push("Steps:");
  for (const step of Object.values(report.requests.byStep)) {
    lines.push(
      `  ${step.step} count=${step.count} ok=${step.ok} failed=${step.failed} mean=${formatNumber(
        step.meanMs,
        1,
      )}ms p95=${formatNumber(step.p95Ms, 1)}ms p99=${formatNumber(step.p99Ms, 1)}ms rps=${formatNumber(step.rps, 2)}`,
    );
  }
  lines.push(`Targets: ${targetStatus}`);
  for (const check of report.targets.checks) {
    lines.push(
      `  ${check.passed ? "PASS" : "FAIL"} ${check.description} (actual ${check.actual})`,
    );
  }
  if (report.errors.length > 0) {
    lines.push("Errors:");
    for (const error of report.errors.slice(0, 20)) {
      lines.push(
        `  ${error.step}${error.status !== undefined ? ` [${error.status}]` : ""} x${error.count}: ${error.message}`,
      );
    }
  } else {
    lines.push("Errors: none");
  }
  return `${lines.join("\n")}\n`;
}

/** Markdown report suitable for build artifacts or documentation attachments. */
export function formatLoadSoakMarkdown(report: LoadSoakReport): string {
  const lines: string[] = [];
  lines.push(`# CrownForms load/soak report — ${report.scenario}${report.label ? ` (${report.label})` : ""}`);
  lines.push("");
  lines.push(`**Target verdict:** ${report.targets.status.toUpperCase()}`);
  lines.push("");
  lines.push("| Field | Value |");
  lines.push("| --- | --- |");
  lines.push(`| Target URL | ${markdownCell(report.baseUrl)} |`);
  lines.push(`| Scenario | ${report.scenario} (${markdownCell(report.formId)}) |`);
  lines.push(`| Window | ${report.startedAt} to ${report.endedAt} |`);
  lines.push(`| Concurrency | ${report.config.concurrency} |`);
  lines.push(`| Configured duration | ${formatNumber(report.config.durationMs / 1000, 1)} s (actual ${formatNumber(report.durationMs / 1000, 2)} s) |`);
  lines.push(`| Warmup / think time | ${report.config.warmupMs} ms / ${report.config.thinkTimeMs} ms |`);
  if (report.config.maxJourneys !== undefined) lines.push(`| Max journeys | ${report.config.maxJourneys} |`);
  lines.push(`| Requests | ${report.requests.total} total, ${report.requests.ok} ok, ${report.requests.failed} failed (${formatNumber(report.requests.errorRate * 100, 2)}%), ${formatNumber(report.requests.rps, 2)} req/s |`);
  lines.push(`| Journeys | ${report.journeys.completed} completed, ${report.journeys.failed} failed (form ${report.journeys.formCompleted}/${report.journeys.formFailed}, health ${report.journeys.healthCompleted}/${report.journeys.healthFailed}) |`);
  lines.push(`| Request latency | mean ${formatNumber(report.latencyMs.meanMs, 1)} ms, p50 ${formatNumber(report.latencyMs.p50Ms, 1)}, p95 ${formatNumber(report.latencyMs.p95Ms, 1)}, p99 ${formatNumber(report.latencyMs.p99Ms, 1)}, max ${formatNumber(report.latencyMs.maxMs, 1)} ms |`);
  lines.push(`| Journey latency | mean ${formatNumber(report.journeyLatencyMs.meanMs, 1)} ms, p50 ${formatNumber(report.journeyLatencyMs.p50Ms, 1)}, p95 ${formatNumber(report.journeyLatencyMs.p95Ms, 1)}, p99 ${formatNumber(report.journeyLatencyMs.p99Ms, 1)}, max ${formatNumber(report.journeyLatencyMs.maxMs, 1)} ms |`);
  lines.push(`| Environment | Node ${report.environment.node}, ${report.environment.platform}/${report.environment.arch}, ${report.environment.cpuCount} CPUs, ${report.environment.totalMemoryMb} MiB RAM |`);
  lines.push("");
  lines.push("## Steps");
  lines.push("");
  lines.push("| Step | Count | OK | Failed | Error rate | RPS | Mean ms | P50 ms | P95 ms | P99 ms | Max ms |");
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const step of Object.values(report.requests.byStep)) {
    lines.push(
      `| ${markdownCell(step.step)} | ${step.count} | ${step.ok} | ${step.failed} | ${formatNumber(step.errorRate * 100, 2)}% | ${formatNumber(step.rps, 2)} | ${formatNumber(step.meanMs, 1)} | ${formatNumber(step.p50Ms, 1)} | ${formatNumber(step.p95Ms, 1)} | ${formatNumber(step.p99Ms, 1)} | ${formatNumber(step.maxMs, 1)} |`,
    );
  }
  lines.push("");
  lines.push("## Targets");
  lines.push("");
  if (report.targets.checks.length === 0) {
    lines.push("Target checks were disabled for this run (`--no-targets` or `targets: null`).");
  } else {
    lines.push("| Check | Operator | Target | Actual | Result |");
    lines.push("| --- | --- | ---: | ---: | --- |");
    for (const check of report.targets.checks) {
      lines.push(
        `| ${markdownCell(check.description)} | ${check.operator} | ${check.target} | ${check.actual} | ${check.passed ? "PASS" : "FAIL"} |`,
      );
    }
  }
  lines.push("");
  lines.push("## Errors");
  lines.push("");
  if (report.errors.length === 0) {
    lines.push("None.");
  } else {
    lines.push("| Step | Status | Count | Message |");
    lines.push("| --- | ---: | ---: | --- |");
    for (const error of report.errors) {
      lines.push(
        `| ${markdownCell(error.step)} | ${error.status ?? "network"} | ${error.count} | ${markdownCell(error.message)} |`,
      );
    }
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

/** Build the argument list used to spawn the default host CLI for a managed load run. */
export function buildLoadSoakHostArgs(input: LoadSoakHostArgsInput): string[] {
  const args = [
    "--port",
    String(input.port),
    "--host",
    input.hostname ?? "127.0.0.1",
    "--forms",
    input.formsDirectory,
  ];
  const logLevel = input.hostLogLevel ?? "warn";
  if (logLevel === "silent") args.push("--log-format", "silent", "--log-level", "error");
  else args.push("--log-format", "json", "--log-level", logLevel);
  if (input.postgresUrl) {
    args.push("--postgres-url", input.postgresUrl);
    if (input.postgresSsl) args.push("--postgres-ssl");
    if (input.postgresNoVerify) args.push("--postgres-no-verify");
  } else {
    if (!input.databasePath) throw new Error("buildLoadSoakHostArgs requires databasePath when postgresUrl is omitted.");
    args.push("--database", input.databasePath);
  }
  return args;
}

async function reserveFreePort(hostname: string): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, hostname, () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      server.close((error) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

/** Login to a target host as the development admin and grant Anonymous Users forms.complete. */
export async function bootstrapLoadSoakTarget(
  baseUrl: string,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<{ cookie: string; grantCreated: boolean }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const base = baseUrl.replace(/\/+$/, "");
  const login = await fetchImpl(`${base}/admin/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: "Load soak harness" }),
  });
  if (!login.ok) {
    throw new Error(`Load soak bootstrap admin login failed (${login.status}): ${(await login.text()).slice(0, 300)}`);
  }
  const cookie = cookiePairsFromResponse(login).join("; ");
  if (!cookie) throw new Error("Load soak bootstrap login did not return an admin session cookie.");
  const grantResponse = await fetchImpl(`${base}/admin/api/permissions`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      scopeType: "global",
      scopeId: "global",
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    }),
  });
  if (grantResponse.ok) return { cookie, grantCreated: true };
  const listing = await fetchImpl(`${base}/admin/api/permissions?scopeType=global&scopeId=global`, {
    headers: { cookie },
  });
  if (listing.ok) {
    const body = (await listing.json()) as { grants?: Array<Record<string, unknown>> };
    const existing = (body.grants ?? []).some(
      (grant) =>
        grant.subjectType === "team" &&
        grant.subjectId === "anonymous" &&
        grant.permission === "forms.complete",
    );
    if (existing) return { cookie, grantCreated: false };
  }
  throw new Error(
    `Load soak bootstrap could not grant Anonymous Users forms.complete (${grantResponse.status}): ${(await grantResponse.text()).slice(0, 300)}`,
  );
}

/**
 * Spawn the built default host with the synthetic load-test form, wait for
 * readiness and (by default) grant anonymous completion. Supports SQLite or
 * PostgreSQL via `postgresUrl`; temporary form/data directories are cleaned on stop.
 */
export async function startLoadSoakHost(options: StartLoadSoakHostOptions): Promise<LoadSoakManagedHost> {
  if (!options?.cliPath) throw new Error("startLoadSoakHost requires cliPath.");
  if (!fs.existsSync(options.cliPath)) {
    throw new Error(`Host CLI not found at ${options.cliPath}. Run \`pnpm build\` first.`);
  }
  if (!options.postgresUrl && options.postgresSsl) {
    throw new Error("postgresSsl requires postgresUrl.");
  }
  const hostname = options.hostname ?? "127.0.0.1";
  const port = options.port && options.port > 0 ? options.port : await reserveFreePort(hostname);
  const cwd = options.cwd ?? process.cwd();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-load-soak-host-"));
  const formsDirectory = path.join(tempRoot, "forms");
  fs.mkdirSync(formsDirectory, { recursive: true });
  const formId = options.formId?.trim() || LOAD_TEST_FORM_ID;
  const form = options.formDefinition ?? createLoadTestForm(formId);
  fs.writeFileSync(path.join(formsDirectory, "load-test.form.json"), JSON.stringify(form, null, 2), "utf8");
  const databasePath = options.postgresUrl
    ? undefined
    : options.databasePath
      ? options.databasePath === ":memory:"
        ? ":memory:"
        : path.resolve(cwd, options.databasePath)
      : path.join(tempRoot, "load-soak.sqlite");
  if (databasePath && databasePath !== ":memory:") {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  }
  const args = buildLoadSoakHostArgs({
    formsDirectory,
    port,
    hostname,
    ...(databasePath ? { databasePath } : {}),
    ...(options.postgresUrl ? { postgresUrl: options.postgresUrl } : {}),
    ...(options.postgresSsl ? { postgresSsl: true } : {}),
    ...(options.postgresNoVerify ? { postgresNoVerify: true } : {}),
    ...(options.hostLogLevel ? { hostLogLevel: options.hostLogLevel } : {}),
  });
  const fetchImpl = options.fetchImpl ?? fetch;
  const child: ChildProcess = spawn(process.execPath, [options.cliPath, ...args], {
    cwd,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logs: string[] = [];
  const appendLog = (chunk: Buffer): void => {
    for (const line of chunk.toString().split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      logs.push(trimmed.length > 2000 ? `${trimmed.slice(0, 2000)}…` : trimmed);
      if (logs.length > 200) logs.shift();
    }
  };
  child.stdout?.on("data", appendLog);
  child.stderr?.on("data", appendLog);
  let exited = false;
  let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  const exitedPromise = new Promise<void>((resolve) => {
    child.once("exit", (code, signal) => {
      exited = true;
      exitInfo = { code, signal };
      resolve();
    });
  });
  const baseUrl = `http://${hostname.includes(":") ? `[${hostname}]` : hostname}:${port}`;
  const startupTimeoutMs = options.startupTimeoutMs ?? 30_000;
  const deadline = Date.now() + startupTimeoutMs;
  let ready = false;
  while (Date.now() < deadline) {
    if (exited) break;
    try {
      const response = await fetchImpl(`${baseUrl}/readyz`, {
        signal: AbortSignal.timeout(1500),
      });
      if (response.status === 200) {
        ready = true;
        break;
      }
    } catch {
      // Host is still starting.
    }
    await sleep(100);
  }
  const stop = async (): Promise<void> => {
    if (!exited) {
      child.kill();
      await Promise.race([exitedPromise, sleep(5000)]);
    }
    if (!options.keepData) {
      try {
        fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // Best effort cleanup of the temporary host directory.
      }
    }
  };
  if (!ready) {
    await stop();
    const detail = logs.slice(-20).join("\n");
    throw new Error(
      `Load soak host did not become ready within ${startupTimeoutMs}ms${exitInfo ? ` (exit code ${exitInfo.code ?? "null"}, signal ${exitInfo.signal ?? "none"})` : ""}.${detail ? `\nHost logs:\n${detail}` : ""}`,
    );
  }
  try {
    if (options.bootstrap !== false) await bootstrapLoadSoakTarget(baseUrl, { fetchImpl });
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    baseUrl,
    port,
    database: options.postgresUrl ? "postgres" : "sqlite",
    tempDirectory: tempRoot,
    ...(child.pid ? { pid: child.pid } : {}),
    logs: () => [...logs],
    stop,
  };
}
