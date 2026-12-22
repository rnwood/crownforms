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
    try {
      await host.close();
    } catch {
      // Ignore cleanup failures after intentional close.
    }
  }
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

async function startHost(options: { basePath?: string } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-embed-"));
  directories.push(directory);
  const host = createCrownFormsHost({
    databasePath: path.join(directory, "host.sqlite"),
    backupDirectory: path.join(directory, "backups"),
    outbox: false,
    retention: false,
    ...(options.basePath ? { basePath: options.basePath } : {}),
  });
  host.auth.addGrant({
    scopeType: "global",
    scopeId: "global",
    subjectType: "team",
    subjectId: "anonymous",
    permission: "forms.complete",
  });
  hosts.push(host);
  await host.publishForm(sampleForm(), { version: "v1" });
  const listening = await host.listen(0, "127.0.0.1");
  return { baseUrl: `http://127.0.0.1:${listening.port}` };
}

function cookiePair(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected a Set-Cookie header.");
  return setCookie.split(";")[0]!;
}

describe("form embedding", () => {
  it("serves a chrome-free embed page and web component script", async () => {
    const { baseUrl } = await startHost();

    const page = await fetch(`${baseUrl}/embed/forms/benefits`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("content-security-policy")).toBe("frame-ancestors *");
    const html = await page.text();
    expect(html).toContain("cf-embed-page");
    expect(html).toContain("<title>Benefits application - CrownForms</title>");
    expect(html).toContain("crownforms-bootstrap");
    expect(html).toContain('"basePath":""');
    expect(html).toContain('"formId":"benefits"');
    expect(html).toContain('"embed":true');

    const script = await fetch(`${baseUrl}/embed/crownforms-form.js`);
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toContain("text/javascript");
    expect(script.headers.get("access-control-allow-origin")).toBe("*");
    const source = await script.text();
    expect(source).toContain('customElements.define("crownforms-form"');
    expect(source).toContain("crownforms:embed:resize");
  });

  it("creates and resumes anonymous sessions through the embed API", async () => {
    const { baseUrl } = await startHost();

    const created = await fetch(`${baseUrl}/embed/api/v1/forms/benefits/sessions`, { method: "POST" });
    expect(created.status).toBe(201);
    const setCookie = created.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("crownforms_user_embed=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    const cookie = cookiePair(created);
    const createdBody = (await created.json()) as { view: { sessionId: string; revision: number } };

    const updated = await fetch(`${baseUrl}/embed/api/v1/sessions/${createdBody.view.sessionId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ revision: createdBody.view.revision, changes: { name: "Embedded" } }),
    });
    expect(updated.status).toBe(200);
    const updatedBody = (await updated.json()) as {
      view: { revision: number; sections: Array<{ fields: Array<{ key: string; value?: unknown }> }> };
    };
    expect(updatedBody.view.revision).toBe(createdBody.view.revision + 1);
    expect(updatedBody.view.sections[0]?.fields.find((field) => field.key === "name")?.value).toBe("Embedded");
  });

  it("uses cross-site cookies on HTTPS embed requests and honours basePath", async () => {
    const { baseUrl } = await startHost({ basePath: "/crownforms" });

    const page = await fetch(`${baseUrl}/crownforms/embed/forms/benefits`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('"embed":true');

    const script = await fetch(`${baseUrl}/crownforms/embed/crownforms-form.js`);
    expect(script.status).toBe(200);

    const created = await fetch(`${baseUrl}/crownforms/embed/api/v1/forms/benefits/sessions`, {
      method: "POST",
      headers: { "x-forwarded-proto": "https" },
    });
    expect(created.status).toBe(201);
    const setCookie = created.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("crownforms_user_embed=");
    expect(setCookie).toContain("Path=/crownforms");
    expect(setCookie).toContain("SameSite=None");
    expect(setCookie).toContain("Secure");
  });
});
