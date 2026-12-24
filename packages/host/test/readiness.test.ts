import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCrownFormsHost, type CrownFormsHost } from "../src";
import { sampleForm } from "./fixtures";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    await host.close().catch(() => undefined);
  }
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("deployment probes", () => {
  it("reports readiness with database/forms and returns 503 without leaking errors when the store is unavailable", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-readyz-"));
    directories.push(directory);
    const host = createCrownFormsHost({
      databasePath: path.join(directory, "host.sqlite"),
      outbox: false,
      retention: false,
      scheduledExports: { autoStart: false },
      webhooks: { autoStart: false },
      email: { autoStart: false },
      caseAutomation: { autoStart: false },
    });
    hosts.push(host);
    await host.publishForm(sampleForm(), { version: "v1" });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;

    const ready = await fetch(`${baseUrl}/readyz`);
    expect(ready.status).toBe(200);
    expect(ready.headers.get("content-type")).toContain("application/json");
    expect(ready.headers.get("cache-control")).toBe("no-store");
    expect(await ready.json()).toEqual({ status: "ready", database: "ok", forms: 1 });

    const head = await fetch(`${baseUrl}/readyz`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");

    const liveness = await fetch(`${baseUrl}/healthz`);
    expect(liveness.status).toBe(200);
    expect(await liveness.json()).toMatchObject({ status: "ok", forms: 1 });

    // Simulate a broken database connection: readiness must fail closed with no error details.
    host.store.close();
    const notReady = await fetch(`${baseUrl}/readyz`);
    expect(notReady.status).toBe(503);
    const body = (await notReady.json()) as Record<string, unknown>;
    expect(body).toEqual({ status: "not_ready", database: "error" });
    expect(JSON.stringify(body)).not.toContain("closed");
  });
});
