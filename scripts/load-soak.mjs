#!/usr/bin/env node
// Reproducible CrownForms load/soak harness.
// Run after `pnpm build`: pnpm load:soak -- --scenario form --concurrency 8 --duration 30s
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  DEFAULT_LOAD_SOAK_TARGETS,
  LOAD_SOAK_DEFAULT_CONCURRENCY,
  LOAD_SOAK_DEFAULT_DURATION_MS,
  LOAD_TEST_FORM_ID,
  bootstrapLoadSoakTarget,
  createLoadTestForm,
  formatLoadSoakMarkdown,
  formatLoadSoakSummary,
  parseLoadSoakDuration,
  runLoadSoak,
  startLoadSoakHost,
} from "../packages/host/dist/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI_PATH = path.join(ROOT, "packages", "host", "dist", "cli.js");

const HELP = `Usage: node scripts/load-soak.mjs [options]

Runs a reproducible load or soak scenario against a CrownForms host.
By default it starts the built default host on SQLite with the built-in
"load-test" public form and grants Anonymous Users forms.complete.

Target:
  --base-url <url>              Target an already running host (no spawn; publish load-test form first)
  --bootstrap                   With --base-url, log in as fake admin and grant anonymous forms.complete
  --postgres-url <url>          Spawn the host on PostgreSQL instead of SQLite (env CROWN_FORMS_POSTGRES_URL)
  --postgres-ssl                Use TLS for the spawned PostgreSQL connection
  --postgres-no-verify          Do not verify the spawned PostgreSQL TLS certificate
  --database <path>             SQLite path for the spawned host (default temporary file)
  --keep-data                   Keep the temporary spawned host/data directory
  --host-log-level <level>      Spawned host log level: debug|info|warn|error|silent (default warn)

Workload:
  --scenario <name>             health | form | mixed (default form)
  --form-id <id>                Form id used by form/mixed scenarios (default ${LOAD_TEST_FORM_ID})
  --concurrency <n>             Concurrent virtual users (default ${LOAD_SOAK_DEFAULT_CONCURRENCY})
  --duration <duration>         Measured duration: e.g. 30s, 5m, 500ms (default ${LOAD_SOAK_DEFAULT_DURATION_MS}ms)
  --warmup <duration>           Optional unrecorded warmup (default 0)
  --think-time <duration>       Pause after each journey per worker (default 0)
  --max-journeys <n>            Stop after n journeys (smoke/CI cap; includes warmup journeys)
  --timeout <duration>          Per-request timeout (default 15s)
  --label <text>                Label stored in reports

Targets (reference defaults are per scenario):
  --target-p95-ms <n>           Override request p95 target
  --target-journey-p95-ms <n>   Override complete-journey p95 target
  --min-rps <n>                 Require minimum HTTP requests/second
  --max-error-rate-pct <n>      Override maximum error percentage (0-100)
  --no-targets                  Disable target evaluation
  --no-enforce                  Evaluate targets but exit 0 even when they fail

Reporting:
  --report <file>               Write full JSON report
  --markdown <file>             Write Markdown summary report
  --json                        Print the full JSON report to stdout (instead of text summary)
  -h, --help                    Show this help

Scenarios:
  health  GET /healthz per journey (cheap liveness/readiness load)
  form    GET definition, create session, patch details, navigate, patch confirm,
          navigate, submit a fresh anonymous session (7 HTTP requests per journey)
  mixed   25% health checks and 75% form journeys

Exit codes: 0 = completed and targets passed/disabled; 1 = target failures; 2 = harness/setup failure.
`;

function numberOption(value, name, { min = 0, integer = false } = {}) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || (integer && !Number.isInteger(parsed))) {
    throw new Error(`Invalid ${name} "${value}".`);
  }
  return parsed;
}

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      "base-url": { type: "string" },
      bootstrap: { type: "boolean" },
      "postgres-url": { type: "string" },
      "postgres-ssl": { type: "boolean" },
      "postgres-no-verify": { type: "boolean" },
      database: { type: "string" },
      "keep-data": { type: "boolean" },
      "host-log-level": { type: "string" },
      scenario: { type: "string" },
      "form-id": { type: "string" },
      concurrency: { type: "string" },
      duration: { type: "string" },
      warmup: { type: "string" },
      "think-time": { type: "string" },
      "max-journeys": { type: "string" },
      timeout: { type: "string" },
      label: { type: "string" },
      "target-p95-ms": { type: "string" },
      "target-journey-p95-ms": { type: "string" },
      "min-rps": { type: "string" },
      "max-error-rate-pct": { type: "string" },
      "no-targets": { type: "boolean" },
      "no-enforce": { type: "boolean" },
      report: { type: "string" },
      markdown: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: false,
  });
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const scenario = (values.scenario ?? "form").toLowerCase();
  if (scenario !== "health" && scenario !== "form" && scenario !== "mixed") {
    throw new Error(`Invalid --scenario "${values.scenario}". Expected health, form or mixed.`);
  }
  const formId = values["form-id"] ?? LOAD_TEST_FORM_ID;
  const concurrency = values.concurrency
    ? numberOption(values.concurrency, "--concurrency", { min: 1, integer: true })
    : LOAD_SOAK_DEFAULT_CONCURRENCY;
  const durationMs = parseLoadSoakDuration(values.duration ?? LOAD_SOAK_DEFAULT_DURATION_MS, "--duration");
  if (durationMs <= 0) throw new Error("--duration must be greater than zero.");
  const warmupMs = parseLoadSoakDuration(values.warmup ?? 0, "--warmup");
  const thinkTimeMs = parseLoadSoakDuration(values["think-time"] ?? 0, "--think-time");
  const requestTimeoutMs = parseLoadSoakDuration(values.timeout ?? "15s", "--timeout");
  if (requestTimeoutMs <= 0) throw new Error("--timeout must be greater than zero.");
  const maxJourneys = values["max-journeys"]
    ? numberOption(values["max-journeys"], "--max-journeys", { min: 1, integer: true })
    : undefined;
  const hostLogLevel = (values["host-log-level"] ?? "warn").toLowerCase();
  if (!["debug", "info", "warn", "error", "silent"].includes(hostLogLevel)) {
    throw new Error(`Invalid --host-log-level "${values["host-log-level"]}".`);
  }
  const postgresUrl = values["postgres-url"] ?? process.env.CROWN_FORMS_POSTGRES_URL;
  if (values["base-url"] && postgresUrl) {
    throw new Error("Use either --base-url or --postgres-url (the PostgreSQL URL is for spawning a host), not both.");
  }
  if (values["base-url"] && values.database) {
    throw new Error("--database only applies when spawning a host; remove it with --base-url.");
  }

  let targets = null;
  if (!values["no-targets"]) {
    targets = { ...DEFAULT_LOAD_SOAK_TARGETS[scenario] };
    if (values["target-p95-ms"] !== undefined) {
      targets.p95Ms = numberOption(values["target-p95-ms"], "--target-p95-ms");
    }
    if (values["target-journey-p95-ms"] !== undefined) {
      targets.journeyP95Ms = numberOption(values["target-journey-p95-ms"], "--target-journey-p95-ms");
    }
    if (values["min-rps"] !== undefined) {
      targets.minRps = numberOption(values["min-rps"], "--min-rps");
    }
    if (values["max-error-rate-pct"] !== undefined) {
      const pct = numberOption(values["max-error-rate-pct"], "--max-error-rate-pct");
      if (pct > 100) throw new Error("--max-error-rate-pct must be between 0 and 100.");
      targets.maxErrorRate = pct / 100;
    }
  }

  let managed;
  let baseUrl = values["base-url"];
  try {
    if (baseUrl) {
      const parsed = new URL(baseUrl);
      baseUrl = parsed.toString().replace(/\/+$/, "");
      if (values.bootstrap) {
        await bootstrapLoadSoakTarget(baseUrl);
      }
    } else {
      managed = await startLoadSoakHost({
        cliPath: CLI_PATH,
        formId,
        formDefinition: createLoadTestForm(formId),
        ...(postgresUrl ? { postgresUrl } : {}),
        ...(values["postgres-ssl"] ? { postgresSsl: true } : {}),
        ...(values["postgres-no-verify"] ? { postgresNoVerify: true } : {}),
        ...(values.database ? { databasePath: path.resolve(values.database) } : {}),
        hostLogLevel,
        ...(values["keep-data"] ? { keepData: true } : {}),
        cwd: ROOT,
      });
      baseUrl = managed.baseUrl;
    }
    if (!values.json) {
      process.stdout.write(
        `Starting CrownForms load/soak: scenario=${scenario} target=${baseUrl} concurrency=${concurrency} duration=${durationMs}ms${maxJourneys ? ` maxJourneys=${maxJourneys}` : ""}\n`,
      );
    }
    const report = await runLoadSoak({
      baseUrl,
      scenario,
      formId,
      concurrency,
      durationMs,
      warmupMs,
      thinkTimeMs,
      ...(maxJourneys !== undefined ? { maxJourneys } : {}),
      requestTimeoutMs,
      ...(values.label ? { label: values.label } : {}),
      targets,
    });
    if (values.report) {
      const reportPath = path.resolve(values.report);
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    }
    if (values.markdown) {
      const markdownPath = path.resolve(values.markdown);
      fs.mkdirSync(path.dirname(markdownPath), { recursive: true });
      fs.writeFileSync(markdownPath, formatLoadSoakMarkdown(report), "utf8");
    }
    if (values.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else {
      process.stdout.write(formatLoadSoakSummary(report));
      if (values.report) process.stdout.write(`JSON report: ${path.resolve(values.report)}\n`);
      if (values.markdown) process.stdout.write(`Markdown report: ${path.resolve(values.markdown)}\n`);
    }
    if (report.targets.status === "failed" && !values["no-enforce"]) return 1;
    return 0;
  } finally {
    if (managed) {
      if (values["keep-data"]) {
        process.stdout.write(`Spawned host directory kept at: ${managed.tempDirectory}\n`);
        process.stdout.write(`Spawned host logs tail:\n${managed.logs().slice(-10).join("\n")}\n`);
      }
      await managed.stop();
    }
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    process.stderr.write(`load-soak: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  });
