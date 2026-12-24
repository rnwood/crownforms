import { convertToForm, type ConversionResult, type FormDefinition } from "@crownforms/core";
import { fetchWithAuthProfile, validateAuthProfileConfig } from "./connector-auth";

export type OdkPlatform = "odk-central" | "kobo";

export interface OdkConnectorConfig {
  platform: OdkPlatform;
  /** Base URL of ODK Central (for example https://central.example.org) or KoboToolbox. */
  baseUrl: string;
  /** ODK Central project id (default "1"). Ignored for Kobo. */
  projectId?: string | number;
  /** API token. Sent as Bearer (ODK Central) or Token (Kobo) unless an auth profile is set. */
  token?: string;
  /** Optional connector auth profile (bearer/apiKey/basic/oauth2/etc.) evaluated via connector-auth. */
  auth?: unknown;
  /** Additional request headers. */
  headers?: Record<string, string>;
  /** Allow private/self-hosted network addresses for auth profile requests. */
  allowPrivate?: boolean;
  /** Request timeout in milliseconds (default 15000). */
  timeoutMs?: number;
  /** Optional custom fetch for tests/proxies. */
  fetch?: typeof fetch;
  /** Optional custom path for downloading the XForm XML; `{formId}` is replaced. */
  xformPath?: string;
}

export interface OdkFormSummary {
  id: string;
  name: string;
  version?: string;
  xmlFormId?: string;
  projectId?: string;
  raw: unknown;
}

export interface OdkSubmissionRecord {
  id: string;
  formId: string;
  instanceId?: string;
  submittedAt?: string;
  submitterId?: string;
  status?: string;
  values: Record<string, unknown>;
  raw: unknown;
}

export interface OdkSubmissionPage {
  submissions: OdkSubmissionRecord[];
  total?: number;
  nextSkip?: number;
}

export interface OdkPushInput {
  instanceId?: string;
  values: Record<string, unknown>;
  submittedAt?: string;
  deviceId?: string;
}

export interface OdkPushResult {
  accepted: true;
  id: string;
  instanceId: string;
  raw?: unknown;
}

export interface OdkConnector {
  readonly platform: OdkPlatform;
  readonly baseUrl: string;
  listForms(): Promise<OdkFormSummary[]>;
  getFormXml(formId: string, options?: { version?: string }): Promise<{ xml: string; formId: string; version?: string }>;
  importForm(
    formId: string,
    options?: { version?: string; retrievedAt?: string },
  ): Promise<ConversionResult<FormDefinition>>;
  listSubmissions(formId: string, options?: { top?: number; skip?: number }): Promise<OdkSubmissionPage>;
  pushSubmission(formId: string, input: OdkPushInput): Promise<OdkPushResult>;
}

export class OdkConnectorError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body?: unknown;

  constructor(status: number, code: string, message: string, body?: unknown) {
    super(message);
    this.name = "OdkConnectorError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function textValue(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function trimSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

export function validateOdkConnectorConfig(config: unknown): asserts config is OdkConnectorConfig {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("ODK/Kobo connector configuration must be an object.");
  }
  const record = config as Record<string, unknown>;
  const platform = textValue(record.platform);
  if (platform !== "odk-central" && platform !== "kobo") {
    throw new Error('ODK/Kobo connector platform must be "odk-central" or "kobo".');
  }
  const rawUrl = textValue(record.baseUrl);
  if (!rawUrl) throw new Error("ODK/Kobo connector requires a baseUrl.");
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("ODK/Kobo connector baseUrl is invalid.");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("ODK/Kobo connector baseUrl must use http or https.");
  }
  if (platform === "odk-central") {
    const projectId = record.projectId;
    if (projectId !== undefined && textValue(projectId) === "") {
      throw new Error("ODK Central connector projectId must be a non-empty string or number.");
    }
  }
  const token = record.token;
  if (token !== undefined && typeof token !== "string") throw new Error("ODK/Kobo connector token must be a string.");
  if (record.auth !== undefined && record.auth !== null) validateAuthProfileConfig(record.auth);
  if (record.timeoutMs !== undefined && (typeof record.timeoutMs !== "number" || !Number.isFinite(record.timeoutMs) || record.timeoutMs <= 0)) {
    throw new Error("ODK/Kobo connector timeoutMs must be a positive number.");
  }
  if (record.headers !== undefined && !asRecord(record.headers)) {
    throw new Error("ODK/Kobo connector headers must be an object.");
  }
}

function odataSubmissionValues(row: Record<string, unknown>, platform: OdkPlatform): OdkSubmissionRecord {
  if (platform === "odk-central") {
    const system = asRecord(row.__system);
    const values: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) {
      if (key.startsWith("__") || key === "@odata.etag" || key === "instanceID") continue;
      values[key] = value;
    }
    const instanceId = textValue(row.instanceID ?? row.instanceId ?? asRecord(row.meta).instanceID) || undefined;
    const id = textValue(row.__id ?? row.instanceID ?? instanceId) || instanceId || "";
    return {
      id,
      formId: textValue(row.formId),
      ...(instanceId ? { instanceId } : {}),
      ...(textValue(system.submissionDate ?? row.submissionDate)
        ? { submittedAt: textValue(system.submissionDate ?? row.submissionDate) }
        : {}),
      ...(textValue(system.submitterId ?? row.submitterId)
        ? { submitterId: textValue(system.submitterId ?? row.submitterId) }
        : {}),
      ...(textValue(system.reviewState ?? row.reviewState)
        ? { status: textValue(system.reviewState ?? row.reviewState) }
        : {}),
      values,
      raw: row,
    };
  }
  const values: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (["_id", "_uuid", "_submission_time", "_submitted_by", "_status"].includes(key)) continue;
    values[key] = value;
  }
  const instanceId = textValue(row._uuid) || undefined;
  const id = textValue(row._id ?? row._uuid) || instanceId || "";
  return {
    id,
    formId: "",
    ...(instanceId ? { instanceId } : {}),
    ...(textValue(row._submission_time) ? { submittedAt: textValue(row._submission_time) } : {}),
    ...(textValue(row._submitted_by) ? { submitterId: textValue(row._submitted_by) } : {}),
    ...(textValue(row._status) ? { status: textValue(row._status) } : {}),
    values,
    raw: row,
  };
}

export function createOdkConnector(config: OdkConnectorConfig): OdkConnector {
  validateOdkConnectorConfig(config);
  const platform = config.platform;
  const baseUrl = trimSlash(config.baseUrl);
  const projectId = textValue(config.projectId) || "1";
  const fetchImpl = config.fetch ?? globalThis.fetch?.bind(globalThis);
  if (!fetchImpl) throw new Error("A fetch implementation is required for the ODK/Kobo connector.");
  const timeoutMs = config.timeoutMs ?? 15_000;
  const baseHeaders: Record<string, string> = {
    Accept: "application/json",
    ...(config.headers ?? {}),
  };

  const request = async (
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: unknown; accept?: string; raw?: boolean } = {},
  ): Promise<unknown> => {
    const url = new URL(`${baseUrl}${path}`);
    const headers = new Headers({ ...baseHeaders, ...(init.headers ?? {}) });
    if (init.accept) headers.set("accept", init.accept);
    let body: string | undefined;
    if (init.body !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(init.body);
    }
    if (!config.auth && config.token) {
      headers.set("authorization", platform === "kobo" ? `Token ${config.token}` : `Bearer ${config.token}`);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = config.auth
        ? await fetchWithAuthProfile(
            url,
            { method: init.method ?? "GET", headers, ...(body !== undefined ? { body } : {}), signal: controller.signal },
            config.auth,
            {
              fetchImpl,
              timeoutMs,
              allowPrivate: config.allowPrivate === true,
              signal: controller.signal,
            },
          )
        : await fetchImpl(url, {
            method: init.method ?? "GET",
            headers,
            ...(body !== undefined ? { body } : {}),
            signal: controller.signal,
          });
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
        const record = asRecord(parsed);
        const message =
          textValue(record.message) ||
          textValue(asRecord(record.error).message) ||
          textValue(record.error) ||
          `${platform === "kobo" ? "KoboToolbox" : "ODK Central"} request failed with status ${response.status}.`;
        throw new OdkConnectorError(response.status, `odk_http_${response.status}`, message, parsed);
      }
      if (init.raw || init.accept?.includes("xml")) {
        return typeof parsed === "string" ? parsed : text;
      }
      return parsed;
    } catch (error) {
      if (error instanceof OdkConnectorError) throw error;
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new OdkConnectorError(0, "odk_timeout", `The ${platform === "kobo" ? "KoboToolbox" : "ODK Central"} request timed out after ${timeoutMs} ms.`);
      }
      throw new OdkConnectorError(0, "odk_network_error", error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  };

  const centralFormPath = (formId: string, suffix = ""): string =>
    `/v1/projects/${encodeURIComponent(projectId)}/forms/${encodeURIComponent(formId)}${suffix}`;

  return {
    platform,
    baseUrl,
    async listForms() {
      if (platform === "odk-central") {
        const parsed = await request(`/v1/projects/${encodeURIComponent(projectId)}/forms`);
        const rows = Array.isArray(parsed) ? parsed : Array.isArray(asRecord(parsed).data) ? (asRecord(parsed).data as unknown[]) : [];
        return rows.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object" && !Array.isArray(row)).map((row) => {
          const xmlFormId = textValue(row.xmlFormId) || textValue(row.id);
          const id = xmlFormId || textValue(row.projectId);
          return {
            id,
            name: textValue(row.name) || xmlFormId || id,
            ...(textValue(row.version) ? { version: textValue(row.version) } : {}),
            ...(xmlFormId ? { xmlFormId } : {}),
            projectId,
            raw: row,
          };
        });
      }
      const parsed = await request(`/api/v2/assets?asset_type=survey&limit=100`);
      const rows = Array.isArray(parsed) ? parsed : Array.isArray(asRecord(parsed).results) ? (asRecord(parsed).results as unknown[]) : [];
      return rows.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object" && !Array.isArray(row)).map((row) => {
        const id = textValue(row.uid) || textValue(row.id);
        const version = textValue(row.version_id) || textValue(row.version) || textValue(row.deployment__version);
        return {
          id,
          name: textValue(row.name) || id,
          ...(version ? { version } : {}),
          raw: row,
        };
      });
    },
    async getFormXml(formId, options = {}) {
      const id = formId.trim();
      if (!id) throw new Error("ODK/Kobo form id is required.");
      const path =
        platform === "odk-central"
          ? `${centralFormPath(id, ".xml")}${options.version ? `?version=${encodeURIComponent(options.version)}` : ""}`
          : (config.xformPath
              ? config.xformPath.replace("{formId}", encodeURIComponent(id))
              : `/api/v2/assets/${encodeURIComponent(id)}.xform`) +
            (options.version ? `${config.xformPath ? "&" : "?"}version=${encodeURIComponent(options.version)}` : "");
      const xml = String(await request(path, { accept: "application/xml, text/xml, */*", raw: true }));
      if (!xml.trim()) throw new OdkConnectorError(502, "odk_empty_xform", "The ODK/Kobo server returned an empty XForm document.");
      return { xml, formId: id, ...(options.version ? { version: options.version } : {}) };
    },
    async importForm(formId, options = {}) {
      const { xml, version } = await this.getFormXml(formId, options);
      const sourceUrl = `${baseUrl}${
        platform === "odk-central" ? centralFormPath(formId, options.version ? `/versions/${encodeURIComponent(options.version)}` : "") : `/api/v2/assets/${encodeURIComponent(formId)}`
      }`;
      const result = convertToForm(xml, {
        format: "xlsform",
        sourceUrl,
        ...(options.retrievedAt ? { retrievedAt: options.retrievedAt } : {}),
      });
      const existingExtensions = asRecord(result.form.metadata?.extensions);
      result.form.metadata = {
        ...(result.form.metadata ?? {}),
        extensions: {
          ...existingExtensions,
          odk: {
            platform,
            baseUrl,
            ...(platform === "odk-central" ? { projectId } : {}),
            formId,
            ...(version ? { version } : {}),
          },
        },
      };
      return result;
    },
    async listSubmissions(formId, options = {}) {
      const id = formId.trim();
      if (!id) throw new Error("ODK/Kobo form id is required.");
      const top = Math.max(1, Math.min(options.top ?? 100, 1000));
      const skip = Math.max(0, options.skip ?? 0);
      if (platform === "odk-central") {
        const parsed = await request(
          `${centralFormPath(id, ".svc/Submissions")}?$top=${top}&$skip=${skip}&$count=true`,
        );
        const record = asRecord(parsed);
        const rows = Array.isArray(record.value) ? record.value : [];
        const total = typeof record["@odata.count"] === "number" ? (record["@odata.count"] as number) : undefined;
        const submissions = rows
          .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object" && !Array.isArray(row))
          .map((row) => {
            const mapped = odataSubmissionValues(row, platform);
            return { ...mapped, formId: mapped.formId || id };
          });
        const nextSkip = total === undefined ? (rows.length === top ? skip + top : undefined) : skip + rows.length < total ? skip + rows.length : undefined;
        return {
          submissions,
          ...(total !== undefined ? { total } : {}),
          ...(nextSkip !== undefined ? { nextSkip } : {}),
        };
      }
      const parsed = await request(
        `/api/v2/assets/${encodeURIComponent(id)}/submissions/?format=json&limit=${top}&start=${skip}`,
      );
      const record = asRecord(parsed);
      const rows = Array.isArray(parsed) ? parsed : Array.isArray(record.results) ? record.results : [];
      const total = typeof record.count === "number" ? record.count : undefined;
      const submissions = rows
        .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object" && !Array.isArray(row))
        .map((row) => ({ ...odataSubmissionValues(row, platform), formId: id }));
      const nextSkip = total === undefined ? (rows.length === top ? skip + top : undefined) : skip + rows.length < total ? skip + rows.length : undefined;
      return {
        submissions,
        ...(total !== undefined ? { total } : {}),
        ...(nextSkip !== undefined ? { nextSkip } : {}),
      };
    },
    async pushSubmission(formId, input) {
      const id = formId.trim();
      if (!id) throw new Error("ODK/Kobo form id is required.");
      const values = asRecord(input.values);
      const instanceId =
        textValue(input.instanceId) ||
        `uuid:${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`;
      const submittedAt = textValue(input.submittedAt) || new Date().toISOString();
      if (platform === "odk-central") {
        const parsed = await request(centralFormPath(id, "/submissions"), {
          method: "POST",
          body: {
            submission: {
              xmlFormId: id,
              instanceId,
              submittedAt,
              fields: values,
              ...(input.deviceId ? { deviceId: input.deviceId } : {}),
            },
          },
        });
        const record = asRecord(parsed);
        return {
          accepted: true,
          id: textValue(record.id ?? record.instanceId) || instanceId,
          instanceId: textValue(record.instanceId) || instanceId,
          ...(parsed !== null ? { raw: parsed } : {}),
        };
      }
      const parsed = await request(`/api/v2/assets/${encodeURIComponent(id)}/submissions/`, {
        method: "POST",
        body: {
          submission: {
            ...values,
            meta: {
              instanceID: instanceId,
              ...(input.deviceId ? { deviceId: input.deviceId } : {}),
            },
            ...(input.submittedAt ? { _submission_time: submittedAt } : {}),
          },
        },
      });
      const record = asRecord(parsed);
      return {
        accepted: true,
        id: textValue(record.id ?? record._id ?? record._uuid) || instanceId,
        instanceId: textValue(record._uuid ?? record.instanceId) || instanceId,
        ...(parsed !== null ? { raw: parsed } : {}),
      };
    },
  };
}
