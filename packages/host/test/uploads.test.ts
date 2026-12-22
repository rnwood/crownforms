import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFormAuthorityClient, type FormDefinition, type FormFileValue } from "@crownforms/core";
import { createCrownFormsHost, type CrownFormsHost } from "../src";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-host-uploads-"));
  directories.push(directory);
  return directory;
}

function cookiePair(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected a Set-Cookie header.");
  return setCookie.split(";")[0]!;
}

function clientWithCookie(baseUrl: string, cookie: string) {
  const fetchWithCookie: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("cookie", cookie);
    return fetch(input, { ...init, headers });
  };
  return createFormAuthorityClient({ baseUrl, fetch: fetchWithCookie });
}

function uploadForm(): FormDefinition {
  return {
    format: "crownforms/form",
    version: "1.0",
    id: "upload-host",
    name: "upload-host",
    sections: [
      {
        id: "one",
        title: "Upload",
        fields: [
          {
            key: "evidence",
            type: "file",
            label: "Evidence",
            required: true,
            validation: { maxFiles: 2, maxFileSizeMb: 1, accept: [".txt"] },
          },
          {
            key: "reason",
            type: "select",
            label: "Reason",
            required: true,
            allowOther: true,
            otherLabel: "Another reason",
            options: [{ value: "a", label: "A" }],
          },
        ],
      },
    ],
  };
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    try {
      await host.close();
    } catch {
      // Ignore cleanup failures after intentional close.
    }
  }
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("host uploads and allowOther", () => {
  it("advertises uploads in bootstrap when configured and runs the full upload/session/submission flow", async () => {
    const directory = tempDirectory();
    const uploadsDirectory = path.join(directory, "uploads");
    const onSubmit = vi.fn(async () => ({ reference: "UPL-HOST-1", message: "Received." }));
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      uploads: { enabled: true, directory: uploadsDirectory, maxBytes: 64, allowedTypes: [".txt"] },
      outbox: false,
      retention: false,
      service: { onSubmit, now: () => new Date("2026-12-22T12:00:00.000Z") },
    });
    hosts.push(host);
    host.auth.addGrant({
      scopeType: "global",
      scopeId: "global",
      subjectType: "team",
      subjectId: "anonymous",
      permission: "forms.complete",
    });
    await host.publishForm(uploadForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;

    const home = await fetch(`${baseUrl}/`);
    const html = await home.text();
    expect(html).toContain('"uploads":{"enabled":true');
    const cookie = cookiePair(home);
    const otherCookie = cookiePair(await fetch(`${baseUrl}/`));

    // multipart upload through the host with the anonymous cookie principal
    const formData = new FormData();
    formData.append("file", new File(["host upload"], "evidence.txt", { type: "text/plain" }));
    const uploaded = await fetch(`${baseUrl}/v1/uploads`, {
      method: "POST",
      headers: { cookie },
      body: formData,
    });
    expect(uploaded.status).toBe(201);
    const metadata = (await uploaded.json()) as FormFileValue;
    expect(metadata).toMatchObject({ name: "evidence.txt", size: 11, type: "text/plain" });
    expect(fs.existsSync(path.join(uploadsDirectory, `${metadata.id}.bin`))).toBe(true);

    const download = await fetch(`${baseUrl}/v1/uploads/${metadata.id}`, { headers: { cookie } });
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("host upload");
    const forbidden = await fetch(`${baseUrl}/v1/uploads/${metadata.id}`, { headers: { cookie: otherCookie } });
    expect(forbidden.status).toBe(403);

    // short /uploads alias is also served by the host
    const aliasDownload = await fetch(`${baseUrl}/uploads/${metadata.id}`, { headers: { cookie } });
    expect(aliasDownload.status).toBe(200);

    const client = clientWithCookie(baseUrl, cookie);
    const created = await client.createSession("upload-host");
    expect(created.definition.sections[0]!.fields[1]).toMatchObject({
      allowOther: true,
      otherLabel: "Another reason",
    });
    const sessionId = created.view.sessionId;
    const saved = await client.applyInputs(sessionId, created.view.revision, {
      evidence: [metadata],
      reason: "Other",
      reason__other: "A poster",
    });
    expect(saved.view.values.evidence).toEqual([metadata]);
    expect(saved.view.values.reason).toBe("A poster");
    expect(saved.view.sections[0]!.fields[1]?.otherValue).toBe("A poster");

    const check = await client.navigate(sessionId, saved.view.revision, "next");
    expect(check.view.phase).toBe("check");
    expect(check.view.summary?.find((row) => row.key === "reason")?.value).toBe("Another reason: A poster");
    const submitted = await client.submit(sessionId, check.view.revision, "host-upload-1");
    expect(submitted.view.phase).toBe("success");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const call = (onSubmit.mock.calls as unknown as Array<[{ payload: { values: Record<string, unknown> } }]>)[0]![0];
    const payload = call.payload;
    expect(payload.values.evidence).toEqual([metadata]);
    expect(payload.values.reason).toBe("A poster");
    expect(JSON.stringify(payload.values)).not.toContain("__other");
  });

  it("keeps uploads disabled when not configured and returns uploads_disabled", async () => {
    const directory = tempDirectory();
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
    });
    hosts.push(host);
    await host.publishForm(uploadForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const home = await fetch(`${baseUrl}/`);
    const html = await home.text();
    expect(html).not.toContain('"uploads":');
    const cookie = cookiePair(home);
    const response = await fetch(`${baseUrl}/v1/uploads`, {
      method: "POST",
      headers: { cookie, "x-file-name": "a.txt", "x-file-type": "text/plain" },
      body: new Uint8Array(4),
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "uploads_disabled" } });
  });
});
