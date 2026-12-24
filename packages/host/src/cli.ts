#!/usr/bin/env node
import fs from "node:fs";
import { parseArgs } from "node:util";
import { createStructuredLogger } from "@crownforms/server";
import { createCrownFormsHost } from "./host";

const HELP = `Usage: crownforms-host [options]

Options:
  --port <number>        Port to listen on (default: 3000, env CROWN_FORMS_PORT)
  --host <hostname>      Hostname to bind (default: 127.0.0.1, env CROWN_FORMS_HOST)
  --log-format <format>  Structured log output: json | pretty | silent (default json, env CROWN_FORMS_LOG_FORMAT)
  --log-level <level>    Minimum log level: debug | info | warn | error (default info, env CROWN_FORMS_LOG_LEVEL)
  --log-redact <list>    Extra comma-separated field names/regex patterns to redact in logs (env CROWN_FORMS_LOG_REDACT)
  --database <path>      SQLite database file (default: ./crownforms.sqlite, env CROWN_FORMS_DATABASE)
  --postgres-url <url>   Run the whole default host on PostgreSQL (env CROWN_FORMS_POSTGRES_URL; overrides --database)
  --postgres-ssl         Use TLS for PostgreSQL (env CROWN_FORMS_POSTGRES_SSL=1)
  --postgres-no-verify   Do not verify the PostgreSQL TLS certificate (testing only)
  --forms <directory>    Publish every *.form.json in this directory (default: ./forms, env CROWN_FORMS_DIR)
  --base-path <path>     URL prefix for pages and /v1 API (default: "", env CROWN_FORMS_BASE_PATH)
  --corpus <directory>   Sample library directory for admin Examples (default: auto-detected corpus, env CROWN_FORMS_CORPUS_DIR)
  --exports-dir <dir>    Directory for saved/scheduled export files (env CROWN_FORMS_SCHEDULED_EXPORTS_DIR)
  --no-scheduled-exports Disable the automatic scheduled-export worker (saved filters and manual runs still work)
  --auth-config <file>   JSON file configuring identity providers, cookie name/session TTL (env CROWN_FORMS_AUTH_CONFIG)
  --uploads-dir <dir>    Enable file uploads storing bytes in this directory (env CROWN_FORMS_UPLOADS_DIR)
  --uploads-max-bytes <n> Maximum upload size per file in bytes (default 10485760, env CROWN_FORMS_UPLOADS_MAX_BYTES)
  --captcha-provider <p> Enable CAPTCHA: turnstile | recaptcha | hcaptcha | mock (env CROWN_FORMS_CAPTCHA_PROVIDER)
  --captcha-site-key <key> Public CAPTCHA site key (env CROWN_FORMS_CAPTCHA_SITE_KEY)
  --captcha-secret <s>    Server-side CAPTCHA secret (env CROWN_FORMS_CAPTCHA_SECRET)
  --captcha-protect <list> Comma-separated actions: session,submit (default session, env CROWN_FORMS_CAPTCHA_PROTECT)
  --captcha-expected-hostname <host> Reject tokens for other hostnames (env CROWN_FORMS_CAPTCHA_EXPECTED_HOSTNAME)
  --captcha-expected-action <action> Reject tokens for another action (env CROWN_FORMS_CAPTCHA_EXPECTED_ACTION)
  --captcha-min-score <n> Minimum score for score-based providers (env CROWN_FORMS_CAPTCHA_MIN_SCORE)
  --scim-token <token>    Enable SCIM 2.0 provisioning at /scim/v2 using this bearer token (env CROWN_FORMS_SCIM_TOKEN)
  --case-escalation-policy <json> JSON array of multi-step case SLA escalation steps (env CROWN_FORMS_CASE_ESCALATION_POLICY)
  --mfa-require-permissions <list> Require TOTP step-up for these admin permissions (env CROWN_FORMS_MFA_REQUIRE_PERMISSIONS)
  --mfa-require-global-admin Require TOTP/passkey step-up for global administrators (env CROWN_FORMS_MFA_REQUIRE_GLOBAL_ADMIN)
  --mfa-issuer <issuer>   Issuer label shown in authenticator apps (default CrownForms, env CROWN_FORMS_MFA_ISSUER)
  --oauth2-encryption-key <key> Encrypt stored OAuth2 tokens/PKCE verifiers with AES-256-GCM (env CROWN_FORMS_OAUTH2_ENCRYPTION_KEY)
  --mfa-passkey-rp-id <id> WebAuthn relying party ID for passkeys (default admin request hostname, env CROWN_FORMS_MFA_PASSKEY_RP_ID)
  --mfa-passkey-rp-name <name> WebAuthn relying party name (env CROWN_FORMS_MFA_PASSKEY_RP_NAME)
  --mfa-passkey-origin <url> Expected WebAuthn origin (env CROWN_FORMS_MFA_PASSKEY_ORIGIN)
  --mfa-passkey-attestation <mode> none|direct|enterprise attestation conveyance (default none, env CROWN_FORMS_MFA_PASSKEY_ATTESTATION)
  --mfa-passkey-allowed-aaguids <list> Comma-separated allowed authenticator AAGUIDs (env CROWN_FORMS_MFA_PASSKEY_ALLOWED_AAGUIDS)
  --mfa-passkey-allowed-formats <list> Comma-separated allowed attestation formats, e.g. packed,tpm,none (env CROWN_FORMS_MFA_PASSKEY_ALLOWED_FORMATS)
  --no-ui                Do not serve the built-in browser application
  --no-outbox            Run flow actions inline instead of using the durable outbox worker
  -h, --help             Show this help
`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      port: { type: "string" },
      host: { type: "string" },
      "log-format": { type: "string" },
      "log-level": { type: "string" },
      "log-redact": { type: "string" },
      database: { type: "string" },
      "postgres-url": { type: "string" },
      "postgres-ssl": { type: "boolean" },
      "postgres-no-verify": { type: "boolean" },
      forms: { type: "string" },
      "base-path": { type: "string" },
      corpus: { type: "string" },
      "exports-dir": { type: "string" },
      "no-scheduled-exports": { type: "boolean" },
      "auth-config": { type: "string" },
      "uploads-dir": { type: "string" },
      "uploads-max-bytes": { type: "string" },
      "captcha-provider": { type: "string" },
      "captcha-site-key": { type: "string" },
      "captcha-secret": { type: "string" },
      "captcha-protect": { type: "string" },
      "captcha-expected-hostname": { type: "string" },
      "captcha-expected-action": { type: "string" },
      "captcha-min-score": { type: "string" },
      "scim-token": { type: "string" },
      "case-escalation-policy": { type: "string" },
      "mfa-require-permissions": { type: "string" },
      "mfa-require-global-admin": { type: "boolean" },
      "mfa-issuer": { type: "string" },
  "oauth2-encryption-key": { type: "string" },
      "mfa-passkey-rp-id": { type: "string" },
      "mfa-passkey-rp-name": { type: "string" },
      "mfa-passkey-origin": { type: "string" },
      "mfa-passkey-attestation": { type: "string" },
      "mfa-passkey-allowed-aaguids": { type: "string" },
      "mfa-passkey-allowed-formats": { type: "string" },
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
  const logFormatRaw = (
    values["log-format"] ??
    process.env.CROWN_FORMS_LOG_FORMAT ??
    "json"
  ).toLowerCase();
  if (logFormatRaw !== "json" && logFormatRaw !== "pretty" && logFormatRaw !== "silent") {
    throw new Error(`Invalid log format "${logFormatRaw}". Expected json, pretty or silent.`);
  }
  const logLevelRaw = (
    values["log-level"] ??
    process.env.CROWN_FORMS_LOG_LEVEL ??
    "info"
  ).toLowerCase();
  if (logLevelRaw !== "debug" && logLevelRaw !== "info" && logLevelRaw !== "warn" && logLevelRaw !== "error") {
    throw new Error(`Invalid log level "${logLevelRaw}". Expected debug, info, warn or error.`);
  }
  const logRedactRaw = values["log-redact"] ?? process.env.CROWN_FORMS_LOG_REDACT;
  const logRedactKeys = logRedactRaw
    ? logRedactRaw.split(",").map((entry) => entry.trim()).filter(Boolean)
    : undefined;
  const logger = createStructuredLogger({
    format: logFormatRaw,
    level: logLevelRaw,
    ...(logRedactKeys && logRedactKeys.length > 0 ? { redactKeys: logRedactKeys } : {}),
  });
  const portValue = values.port ?? process.env.CROWN_FORMS_PORT ?? "3000";
  const port = Number(portValue);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid port "${portValue}".`);
  const hostname = values.host ?? process.env.CROWN_FORMS_HOST ?? "127.0.0.1";
  const databasePath = values.database ?? process.env.CROWN_FORMS_DATABASE ?? "./crownforms.sqlite";
  const postgresUrl = values["postgres-url"] ?? process.env.CROWN_FORMS_POSTGRES_URL;
  const postgresSsl = Boolean(values["postgres-ssl"]) || process.env.CROWN_FORMS_POSTGRES_SSL === "1";
  const postgresNoVerify = Boolean(values["postgres-no-verify"]);
  const formsDirectory = values.forms ?? process.env.CROWN_FORMS_DIR ?? "./forms";
  const basePath = values["base-path"] ?? process.env.CROWN_FORMS_BASE_PATH ?? "";
  const corpusDirectory = values.corpus ?? process.env.CROWN_FORMS_CORPUS_DIR;
  const scheduledExportsDirectory =
    values["exports-dir"] ?? process.env.CROWN_FORMS_SCHEDULED_EXPORTS_DIR;
  const disableScheduledExports = Boolean(values["no-scheduled-exports"]);
  const authConfigPath = values["auth-config"] ?? process.env.CROWN_FORMS_AUTH_CONFIG;
  const uploadsDirectory = values["uploads-dir"] ?? process.env.CROWN_FORMS_UPLOADS_DIR;
  const uploadMaxBytesValue = values["uploads-max-bytes"] ?? process.env.CROWN_FORMS_UPLOADS_MAX_BYTES;
  let uploadMaxBytes: number | undefined;
  if (uploadMaxBytesValue !== undefined) {
    const parsed = Number(uploadMaxBytesValue);
    if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`Invalid upload max bytes "${uploadMaxBytesValue}".`);
    uploadMaxBytes = parsed;
  }
  const captchaProviderValue = values["captcha-provider"] ?? process.env.CROWN_FORMS_CAPTCHA_PROVIDER;
  const captchaSiteKeyValue = values["captcha-site-key"] ?? process.env.CROWN_FORMS_CAPTCHA_SITE_KEY;
  const captchaSecretValue = values["captcha-secret"] ?? process.env.CROWN_FORMS_CAPTCHA_SECRET;
  const captchaProtectValue = values["captcha-protect"] ?? process.env.CROWN_FORMS_CAPTCHA_PROTECT;
  const captchaExpectedHostnameValue =
    values["captcha-expected-hostname"] ?? process.env.CROWN_FORMS_CAPTCHA_EXPECTED_HOSTNAME;
  const captchaExpectedActionValue =
    values["captcha-expected-action"] ?? process.env.CROWN_FORMS_CAPTCHA_EXPECTED_ACTION;
  const captchaMinScoreValue = values["captcha-min-score"] ?? process.env.CROWN_FORMS_CAPTCHA_MIN_SCORE;
  let captchaMinScore: number | undefined;
  if (captchaMinScoreValue !== undefined && captchaMinScoreValue !== "") {
    const parsed = Number(captchaMinScoreValue);
    if (!Number.isFinite(parsed)) throw new Error(`Invalid captcha min score "${captchaMinScoreValue}".`);
    captchaMinScore = parsed;
  }
  const captchaProtect = captchaProtectValue
    ? captchaProtectValue
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry): entry is "session" | "submit" => entry === "session" || entry === "submit")
    : undefined;
  const captcha =
    captchaProviderValue && captchaSiteKeyValue
      ? {
          provider: captchaProviderValue,
          siteKey: captchaSiteKeyValue,
          ...(captchaSecretValue ? { secret: captchaSecretValue } : {}),
          ...(captchaProtect && captchaProtect.length > 0 ? { protect: captchaProtect } : {}),
          ...(captchaExpectedHostnameValue ? { expectedHostname: captchaExpectedHostnameValue } : {}),
          ...(captchaExpectedActionValue ? { expectedAction: captchaExpectedActionValue } : {}),
          ...(captchaMinScore !== undefined ? { minScore: captchaMinScore } : {}),
        }
      : undefined;
  const scimToken = values["scim-token"] ?? process.env.CROWN_FORMS_SCIM_TOKEN;
  const caseEscalationPolicyRaw =
    values["case-escalation-policy"] ?? process.env.CROWN_FORMS_CASE_ESCALATION_POLICY;
  let caseEscalationSteps: import("./cases").CaseEscalationStep[] | undefined;
  if (caseEscalationPolicyRaw !== undefined && caseEscalationPolicyRaw !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(caseEscalationPolicyRaw) as unknown;
    } catch {
      throw new Error("Invalid --case-escalation-policy: expected a JSON array.");
    }
    if (!Array.isArray(parsed)) throw new Error("Invalid --case-escalation-policy: expected a JSON array.");
    caseEscalationSteps = parsed as import("./cases").CaseEscalationStep[];
  }
  const mfaPermissionsValue = values["mfa-require-permissions"] ?? process.env.CROWN_FORMS_MFA_REQUIRE_PERMISSIONS;
  const mfaPermissions = mfaPermissionsValue
    ? mfaPermissionsValue.split(",").map((entry) => entry.trim()).filter(Boolean)
    : [];
  const mfaRequireGlobalAdmin =
    values["mfa-require-global-admin"] === true ||
    ["1", "true", "yes"].includes(String(process.env.CROWN_FORMS_MFA_REQUIRE_GLOBAL_ADMIN ?? "").toLowerCase());
  const mfaIssuer = values["mfa-issuer"] ?? process.env.CROWN_FORMS_MFA_ISSUER;
  const oauth2EncryptionKey =
    values["oauth2-encryption-key"] ?? process.env.CROWNFORMS_OAUTH2_ENCRYPTION_KEY ?? process.env.CROWN_FORMS_OAUTH2_ENCRYPTION_KEY;
  const passkeyRpId = values["mfa-passkey-rp-id"] ?? process.env.CROWN_FORMS_MFA_PASSKEY_RP_ID;
  const passkeyRpName = values["mfa-passkey-rp-name"] ?? process.env.CROWN_FORMS_MFA_PASSKEY_RP_NAME;
  const passkeyOrigin = values["mfa-passkey-origin"] ?? process.env.CROWN_FORMS_MFA_PASSKEY_ORIGIN;
  const passkeyAttestationValue = values["mfa-passkey-attestation"] ?? process.env.CROWN_FORMS_MFA_PASSKEY_ATTESTATION;
  const passkeyAllowedAaguidsValue =
    values["mfa-passkey-allowed-aaguids"] ?? process.env.CROWN_FORMS_MFA_PASSKEY_ALLOWED_AAGUIDS;
  const passkeyAllowedFormatsValue =
    values["mfa-passkey-allowed-formats"] ?? process.env.CROWN_FORMS_MFA_PASSKEY_ALLOWED_FORMATS;
  const passkeyAllowedAaguids = passkeyAllowedAaguidsValue
    ? passkeyAllowedAaguidsValue.split(",").map((entry) => entry.trim()).filter(Boolean)
    : [];
  const passkeyAllowedFormats = passkeyAllowedFormatsValue
    ? passkeyAllowedFormatsValue.split(",").map((entry) => entry.trim()).filter(Boolean)
    : [];
  const passkeyConfigured = Boolean(
    passkeyRpId || passkeyRpName || passkeyOrigin || passkeyAttestationValue || passkeyAllowedAaguids.length > 0 || passkeyAllowedFormats.length > 0,
  );
  const mfa =
    mfaPermissions.length > 0 ||
    mfaRequireGlobalAdmin ||
    Boolean(mfaIssuer) ||
    passkeyConfigured ||
    process.env.CROWN_FORMS_MFA_ENABLED === "true"
      ? {
          ...(mfaPermissions.length > 0 ? { requiredForPermissions: mfaPermissions } : {}),
          ...(mfaRequireGlobalAdmin ? { requiredForGlobalAdmin: true } : {}),
          ...(mfaIssuer ? { issuer: mfaIssuer } : {}),
          ...(passkeyRpId ? { passkeyRpId: passkeyRpId } : {}),
          ...(passkeyRpName ? { passkeyRpName: passkeyRpName } : {}),
          ...(passkeyOrigin ? { passkeyOrigin: passkeyOrigin } : {}),
          ...(passkeyAttestationValue
            ? { passkeyAttestationType: passkeyAttestationValue.trim().toLowerCase() as "none" | "direct" | "enterprise" }
            : {}),
          ...(passkeyAllowedAaguids.length > 0 ? { passkeyAllowedAaguids: passkeyAllowedAaguids } : {}),
          ...(passkeyAllowedFormats.length > 0 ? { passkeyAllowedAttestationFormats: passkeyAllowedFormats } : {}),
        }
      : undefined;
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
    ...(postgresUrl
      ? {
          postgres: {
            connectionString: postgresUrl,
            ...(postgresSsl ? { ssl: true } : {}),
            ...(postgresNoVerify ? { rejectUnauthorized: false } : {}),
          },
        }
      : {}),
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
    ...(scheduledExportsDirectory || disableScheduledExports
      ? {
          scheduledExports: {
            ...(scheduledExportsDirectory ? { directory: scheduledExportsDirectory } : {}),
            ...(disableScheduledExports ? { autoStart: false } : {}),
          },
        }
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
    ...(captcha ? { captcha } : {}),
    ...(scimToken ? { scim: { bearerToken: scimToken } } : {}),
    ...(mfa ? { mfa } : {}),
    ...(oauth2EncryptionKey ? { oauth2EncryptionKey } : {}),
    ...(caseEscalationSteps ? { caseAutomation: { escalationSteps: caseEscalationSteps } } : {}),
    ...(values["no-outbox"] ? { outbox: false as const } : {}),
    logger,
    service: {
      onSubmit: async (context) => {
        logger.info("submission received", {
          sessionId: context.session.id,
          principalId: context.principal.id,
          formId: context.definition.id,
          formVersion: context.definition.version,
        });
        return context.definition.submission?.message ? { message: context.definition.submission.message } : undefined;
      },
    },
  });

  if (fs.existsSync(formsDirectory) && fs.statSync(formsDirectory).isDirectory()) {
    const published = await host.publishFormsFromDirectory(formsDirectory);
    logger.info("forms published", { count: published.length, directory: formsDirectory });
  } else {
    logger.warn("forms directory not found; starting with no forms", { directory: formsDirectory });
  }

  const listening = await host.listen(port, hostname);
  logger.info("host ready", {
    url: listening.url,
    port: listening.port,
    hostname: listening.hostname,
    database: postgresUrl ? "PostgreSQL" : databasePath,
  });

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    logger.info("shutdown signal received", { signal });
    await host.close();
    logger.info("shutdown complete", { signal });
  };
  process.once("SIGINT", () => {
    void shutdown("SIGINT").then(() => process.exit(0));
  });
  process.once("SIGTERM", () => {
    void shutdown("SIGTERM").then(() => process.exit(0));
  });
}

main().catch((error: unknown) => {
  const rawFormat = String(process.env.CROWN_FORMS_LOG_FORMAT ?? "json").toLowerCase();
  const format = rawFormat === "pretty" || rawFormat === "silent" ? rawFormat : "json";
  const rawLevel = String(process.env.CROWN_FORMS_LOG_LEVEL ?? "error").toLowerCase();
  const level =
    rawLevel === "debug" || rawLevel === "info" || rawLevel === "warn" || rawLevel === "error"
      ? rawLevel
      : "error";
  createStructuredLogger({ format, level }).error("host startup failed", error);
  process.exitCode = 1;
});
