import type { FormFileValue } from "@crownforms/core";

interface UploadsAdapter {
  enabled?: boolean;
  maxBytes?: number;
  upload(file: File): Promise<FormFileValue>;
  remove?(file: FormFileValue): Promise<void> | void;
}

async function errorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const text = await response.text();
    if (text) {
      const parsed = JSON.parse(text) as { error?: { message?: unknown } };
      if (typeof parsed?.error?.message === "string" && parsed.error.message.trim() !== "") return parsed.error.message;
    }
  } catch {
    // Ignore body parsing errors and use the fallback.
  }
  return fallback;
}

/**
 * Cookie-authenticated browser upload adapter for the host's `/v1/uploads`
 * endpoint (or the embed API equivalent). Returns null when uploads are
 * disabled so `ServerFormRenderer` shows its unavailable hint.
 */
export function createUploadsAdapter(options: {
  baseUrl: string;
  enabled?: boolean;
  maxBytes?: number;
}): UploadsAdapter | null {
  if (options.enabled !== true) return null;
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const endpoint = `${baseUrl}/v1/uploads`;
  return {
    enabled: true,
    ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
    async upload(file: File): Promise<FormFileValue> {
      const body = new FormData();
      body.append("file", file, file.name);
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: "POST",
          body,
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        });
      } catch (error) {
        throw new Error(error instanceof Error ? error.message : "The file could not be uploaded.");
      }
      if (!response.ok) {
        throw new Error(await errorMessage(response, `Upload failed with status ${response.status}`));
      }
      const parsed = (await response.json()) as Partial<FormFileValue>;
      return {
        id: typeof parsed.id === "string" ? parsed.id : "",
        name: typeof parsed.name === "string" ? parsed.name : file.name,
        size: typeof parsed.size === "number" ? parsed.size : file.size,
        type: typeof parsed.type === "string" ? parsed.type : file.type,
      };
    },
    async remove(file: FormFileValue): Promise<void> {
      if (!file.id) return;
      let response: Response;
      try {
        response = await fetch(`${endpoint}/${encodeURIComponent(file.id)}`, {
          method: "DELETE",
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        });
      } catch {
        return;
      }
      if (!response.ok && response.status !== 404) {
        throw new Error(await errorMessage(response, `Delete failed with status ${response.status}`));
      }
    },
  };
}
