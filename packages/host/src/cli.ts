#!/usr/bin/env node
import fs from "node:fs";
import { parseArgs } from "node:util";
import { createCrownFormsHost } from "./host";

const HELP = `Usage: crownforms-host [options]

Options:
  --port <number>        Port to listen on (default: 3000, env CROWN_FORMS_PORT)
  --host <hostname>      Hostname to bind (default: 127.0.0.1, env CROWN_FORMS_HOST)
  --database <path>      SQLite database file (default: ./crownforms.sqlite, env CROWN_FORMS_DATABASE)
  --forms <directory>    Publish every *.form.json in this directory (default: ./forms, env CROWN_FORMS_DIR)
  --base-path <path>     URL prefix for pages and /v1 API (default: "", env CROWN_FORMS_BASE_PATH)
  --corpus <directory>   Sample library directory for admin Examples (default: auto-detected corpus, env CROWN_FORMS_CORPUS_DIR)
  --auth-config <file>   JSON file configuring identity providers, cookie name/session TTL (env CROWN_FORMS_AUTH_CONFIG)
  --uploads-dir <dir>    Enable file uploads storing bytes in this directory (env CROWN_FORMS_UPLOADS_DIR)
  --uploads-max-bytes <n> Maximum upload size per file in bytes (default 10485760, env CROWN_FORMS_UPLOADS_MAX_BYTES)
  --no-ui                Do not serve the built-in browser application
  --no-outbox            Run flow actions inline instead of using the durable outbox worker
  -h, --help             Show this help
`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      port: { type: "string" },
      host: { type: "string" },
      database: { type: "string" },
      forms: { type: "string" },
      "base-path": { type: "string" },
      corpus: { type: "string" },
      "auth-config": { type: "string" },
      "uploads-dir": { type: "string" },
      "uploads-max-bytes": { type: "string" },
      "no-ui": { type: "boolean" },
      "no-outbox": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: false,
  });
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  const portValue = values.port ?? process.env.CROWN_FORMS_PORT ?? "3000";
  const port = Number(portValue);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid port "${portValue}".`);
  const hostname = values.host ?? process.env.CROWN_FORMS_HOST ?? "127.0.0.1";
  const databasePath = values.database ?? process.env.CROWN_FORMS_DATABASE ?? "./crownforms.sqlite";
  const formsDirectory = values.forms ?? process.env.CROWN_FORMS_DIR ?? "./forms";
  const basePath = values["base-path"] ?? process.env.CROWN_FORMS_BASE_PATH ?? "";
  const corpusDirectory = values.corpus ?? process.env.CROWN_FORMS_CORPUS_DIR;
  const authConfigPath = values["auth-config"] ?? process.env.CROWN_FORMS_AUTH_CONFIG;
  const uploadsDirectory = values["uploads-dir"] ?? process.env.CROWN_FORMS_UPLOADS_DIR;
  const uploadMaxBytesValue = values["uploads-max-bytes"] ?? process.env.CROWN_FORMS_UPLOADS_MAX_BYTES;
  let uploadMaxBytes: number | undefined;
  if (uploadMaxBytesValue !== undefined) {
    const parsed = Number(uploadMaxBytesValue);
    if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`Invalid upload max bytes "${uploadMaxBytesValue}".`);
    uploadMaxBytes = parsed;
  }
  let authConfig: Record<string, unknown> | undefined;
  if (authConfigPath) {
    const parsed = JSON.parse(fs.readFileSync(authConfigPath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Auth config ${authConfigPath} must be a JSON object.`);
    }
    authConfig = parsed as Record<string, unknown>;
  }
  const globalAdminEmails = [
    ...(Array.isArray(authConfig?.globalAdminEmails)
      ? authConfig.globalAdminEmails.filter((item): item is string => typeof item === "string")
      : []),
    ...(process.env.CROWN_FORMS_GLOBAL_ADMIN_EMAILS ?? "").split(","),
  ]
    .map((email) => email.trim())
    .filter(Boolean);

  const host = createCrownFormsHost({
    databasePath,
    basePath,
    ui: !values["no-ui"],
    ...(authConfig
      ? {
          auth: {
            ...(typeof authConfig.cookieName === "string" ? { cookieName: authConfig.cookieName } : {}),
            ...(typeof authConfig.sessionTtlMs === "number" ? { sessionTtlMs: authConfig.sessionTtlMs } : {}),
            ...(Array.isArray(authConfig.providers)
              ? { providers: authConfig.providers as import("./auth-types").IdentityProviderInput[] }
              : {}),
            ...(globalAdminEmails.length > 0 ? { globalAdminEmails } : {}),
          },
        }
      : globalAdminEmails.length > 0
        ? { auth: { globalAdminEmails } }
        : {}),
    ...(corpusDirectory ? { examples: { corpusDirectory } } : {}),
    ...(uploadsDirectory
      ? {
          uploads: {
            enabled: true,
            ...(uploadsDirectory ? { directory: uploadsDirectory } : {}),
            ...(uploadMaxBytes !== undefined ? { maxBytes: uploadMaxBytes } : {}),
          },
        }
      : {}),
    ...(values["no-outbox"] ? { outbox: false as const } : {}),
    onAction: async (action, context) => {
      console.log(
        `[crownforms] action ${action.type}${action.id ? ` (${action.id})` : ""} for session ${context.session.id}`,
      );
    },
    service: {
      onSubmit: async (context) => {
        console.log(`[crownforms] submission for session ${context.session.id} from ${context.principal.id}`);
        return context.definition.submission?.message ? { message: context.definition.submission.message } : undefined;
      },
    },
  });

  if (fs.existsSync(formsDirectory) && fs.statSync(formsDirectory).isDirectory()) {
    const published = await host.publishFormsFromDirectory(formsDirectory);
    console.log(`[crownforms] published ${published.length} form file(s) from ${formsDirectory}`);
  } else {
    console.warn(`[crownforms] forms directory not found: ${formsDirectory} (starting with no forms)`);
  }

  const listening = await host.listen(port, hostname);
  console.log(`[crownforms] host ready at ${listening.url}`);
  console.log(`[crownforms] database: ${databasePath}`);

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.log(`[crownforms] ${signal} received, shutting down`);
    await host.close();
  };
  process.once("SIGINT", () => {
    void shutdown("SIGINT").then(() => process.exit(0));
  });
  process.once("SIGTERM", () => {
    void shutdown("SIGTERM").then(() => process.exit(0));
  });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
