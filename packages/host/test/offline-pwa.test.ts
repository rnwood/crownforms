import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCrownFormsHost, type CrownFormsHost } from "../src";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) {
    try {
      await host.close();
    } catch {
      // Ignore already-closed hosts.
    }
  }
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("offline PWA host assets", () => {
  it("serves the manifest, service worker and manifest link on public pages", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-pwa-"));
    directories.push(directory);
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      backupDirectory: path.join(directory, "backups"),
      outbox: false,
      retention: false,
      uploads: { enabled: true },
    });
    hosts.push(host);
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;

    const page = await fetch(`${baseUrl}/`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"');

    const manifestResponse = await fetch(`${baseUrl}/manifest.webmanifest`);
    expect(manifestResponse.status).toBe(200);
    expect(manifestResponse.headers.get("content-type")).toContain("application/manifest+json");
    const manifest = (await manifestResponse.json()) as { name: string; display: string; start_url: string; icons: unknown[] };
    expect(manifest).toMatchObject({ name: "CrownForms", display: "standalone", start_url: "/" });
    expect(manifest.icons.length).toBeGreaterThan(0);

    const swResponse = await fetch(`${baseUrl}/sw.js`);
    expect(swResponse.status).toBe(200);
    expect(swResponse.headers.get("content-type")).toContain("text/javascript");
    expect(swResponse.headers.get("service-worker-allowed")).toBe("/");
    const sw = await swResponse.text();
    expect(sw).toContain("crownforms-shell-v1");
    expect(sw).toContain("/admin/api/");
    expect(sw).toContain("request.method !== \"GET\"");
  });
});
