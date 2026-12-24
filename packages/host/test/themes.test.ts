import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCrownFormsHost, type CrownFormsHost } from "../src";
import type { AdminTheme } from "../src/auth-types";
import { sampleForm } from "./fixtures";

const hosts: CrownFormsHost[] = [];
const directories: string[] = [];
const servers: Array<{ close: (callback: (error?: Error) => void) => void }> = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-themes-"));
  directories.push(directory);
  return directory;
}

async function setup() {
  const directory = tempDirectory();
  const host = createCrownFormsHost({
    databasePath: path.join(directory, "host.sqlite"),
    backupDirectory: path.join(directory, "backups"),
    outbox: false,
    retention: false,
  });
  hosts.push(host);
  await host.publishForm(sampleForm(), { version: "v1" });
  const listening = await host.listen(0, "127.0.0.1");
  return { host, baseUrl: `http://127.0.0.1:${listening.port}` };
}

function cookiePair(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("Expected a Set-Cookie header.");
  return setCookie.split(";")[0]!;
}

async function jsonRequest(
  baseUrl: string,
  pathname: string,
  options: { method?: string; cookie?: string; body?: unknown } = {},
): Promise<{ response: Response; body: Record<string, unknown> }> {
  const headers = new Headers();
  if (options.cookie) headers.set("cookie", options.cookie);
  if (options.body !== undefined) headers.set("content-type", "application/json");
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await response.text();
  return { response, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

async function adminLogin(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/admin/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: "Theme Admin" }),
  });
  expect(response.status).toBe(200);
  return cookiePair(response);
}

function bootstrapFromHtml(html: string): Record<string, unknown> {
  const match = /<script id="crownforms-bootstrap" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  if (!match) throw new Error("Bootstrap script not found.");
  return JSON.parse(match[1]!) as Record<string, unknown>;
}

async function pageBootstrap(baseUrl: string, pathname: string, cookie?: string) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    headers: cookie ? { cookie } : {},
    redirect: "manual",
  });
  expect(response.status).toBe(200);
  const html = await response.text();
  return { html, bootstrap: bootstrapFromHtml(html) };
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    try {
      await host.close();
    } catch {
      // Ignore cleanup failures.
    }
  }
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe("flexible themes in the default host", () => {
  it("manages themes, assigns them to groups and services, and renders placeholders on public pages", async () => {
    const { baseUrl } = await setup();
    const admin = await adminLogin(baseUrl);

    // Built-in GDS default is listed and protected.
    const initial = await jsonRequest(baseUrl, "/admin/api/themes", { cookie: admin });
    expect(initial.response.status).toBe(200);
    const initialThemes = initial.body.themes as AdminTheme[];
    expect(initialThemes.some((theme) => theme.id === "gds" && theme.builtIn === true)).toBe(true);
    expect(initialThemes.find((theme) => theme.id === "gds")?.tokens.colors.brand).toBe("#1d70b8");
    const editDefault = await jsonRequest(baseUrl, "/admin/api/themes/gds", {
      method: "PATCH",
      cookie: admin,
      body: { name: "Hacked GDS" },
    });
    expect(editDefault.response.status).toBe(400);
    expect(JSON.stringify(editDefault.body)).toContain("built_in_theme");

    // Create a custom theme containing placeholders and custom CSS.
    const createTheme = await jsonRequest(baseUrl, "/admin/api/themes", {
      method: "POST",
      cookie: admin,
      body: {
        name: "Example Council",
        description: "Council brand with placeholders",
        tokens: {
          colors: { brand: "#005a9c", headerBackground: "#ffffff", headerText: "#102a43", buttonBackground: "#b45309" },
          appearance: { headerStyle: "plain", logoAlt: "Example Council logo" },
          layout: { buttonRadius: "4px" },
        },
        text: {
          lang: "cy",
          serviceName: "{{directorate}} — {{serviceName}}",
          organisationName: "{{organisationName}}",
          titleTemplate: "{{serviceName}} | {{organisationName}}",
          footerText: "{{organisationName}} · {{year}}",
          phaseText: "{{organisationName}} beta",
        },
        customCss: ".govuk-button { letter-spacing: 0.02em; } @import url('https://evil.test/x.css');",
      },
    });
    expect(createTheme.response.status).toBe(201);
    const council = createTheme.body.theme as AdminTheme;
    expect(council.id).not.toBe("gds");
    expect(council.tokens.colors.brand).toBe("#005a9c");
    expect(council.customCss).not.toContain("@import");
    expect(council.usage).toEqual({ forms: 0, groups: 0 });

    // Create a second custom theme for a service override.
    const createServiceTheme = await jsonRequest(baseUrl, "/admin/api/themes", {
      method: "POST",
      cookie: admin,
      body: {
        name: "Service override",
        tokens: { colors: { brand: "#7c2d12", headerBackground: "#111827", headerText: "#f9fafb" } },
        text: { serviceName: "{{directorate}} service: {{serviceName}}", organisationName: "{{organisationName}}" },
        customCss: ".govuk-header { border-bottom: 4px solid #7c2d12; }",
      },
    });
    expect(createServiceTheme.response.status).toBe(201);
    const serviceTheme = createServiceTheme.body.theme as AdminTheme;

    // Create a group (container) with the council theme and group placeholders.
    const createContainer = await jsonRequest(baseUrl, "/admin/api/containers", {
      method: "POST",
      cookie: admin,
      body: {
        name: "Housing group",
        description: "Housing services",
        themeId: council.id,
        themePlaceholders: { organisationName: "Example Council", directorate: "Group housing" },
      },
    });
    expect(createContainer.response.status).toBe(201);
    const container = createContainer.body.container as { id: string; themeId: string; themePlaceholders: Record<string, string> };
    expect(container.themeId).toBe(council.id);
    expect(container.themePlaceholders.directorate).toBe("Group housing");

    // Assign the form to the group; it inherits the group theme and placeholders.
    const assignGroup = await jsonRequest(baseUrl, "/admin/api/forms/benefits/access", {
      method: "PATCH",
      cookie: admin,
      body: { containerId: container.id },
    });
    expect(assignGroup.response.status).toBe(200);
    const groupSettings = assignGroup.body.settings as Record<string, unknown>;
    expect(groupSettings.themeId).toBeNull();
    expect(groupSettings.themePlaceholders).toEqual({});

    const groupPage = await pageBootstrap(baseUrl, "/forms/benefits", admin);
    expect(groupPage.html).toContain('lang="cy"');
    expect(groupPage.html).toContain('dir="ltr"');
    const groupTheme = groupPage.bootstrap.theme as Record<string, any>;
    expect(groupTheme.id).toBe(council.id);
    expect(groupTheme.context.inherited).toBe("group");
    expect(groupTheme.text.serviceName).toBe("Group housing — Benefits application");
    expect(groupTheme.text.organisationName).toBe("Example Council");
    expect(groupTheme.text.footerText).toContain("Example Council");
    expect(groupTheme.text.phaseText).toBe("Example Council beta");
    expect(groupTheme.documentTitle).toContain("Group housing — Benefits application | Example Council");
    expect(groupTheme.css).toContain("--cf-color-brand: #005a9c");
    expect(groupTheme.css).toContain("letter-spacing: 0.02em");
    expect(groupTheme.css).not.toContain("@import");
    expect(groupTheme.tokens.appearance.headerStyle).toBe("plain");

    // Embedded form gets the same theme in its bootstrap and page language.
    const embedPage = await pageBootstrap(baseUrl, "/embed/forms/benefits", admin);
    expect((embedPage.bootstrap.theme as Record<string, any>).text.serviceName).toBe("Group housing — Benefits application");
    expect(embedPage.html).toContain('lang="cy"');

    // Assign a service theme and service placeholders; service overrides group.
    const assignService = await jsonRequest(baseUrl, "/admin/api/forms/benefits/access", {
      method: "PATCH",
      cookie: admin,
      body: {
        themeId: serviceTheme.id,
        themePlaceholders: { directorate: "Benefits", organisationName: "Service Org" },
      },
    });
    expect(assignService.response.status).toBe(200);
    const serviceSettings = assignService.body.settings as Record<string, unknown>;
    expect(serviceSettings.themeId).toBe(serviceTheme.id);
    expect(serviceSettings.themePlaceholders).toEqual({ directorate: "Benefits", organisationName: "Service Org" });

    const servicePage = await pageBootstrap(baseUrl, "/forms/benefits", admin);
    const resolvedService = servicePage.bootstrap.theme as Record<string, any>;
    expect(resolvedService.id).toBe(serviceTheme.id);
    expect(resolvedService.context.inherited).toBe("service");
    expect(resolvedService.text.serviceName).toBe("Benefits service: Benefits application");
    expect(resolvedService.text.organisationName).toBe("Service Org");
    expect(resolvedService.css).toContain("border-bottom: 4px solid #7c2d12");

    // Admin form list/detail expose the assigned theme + usage counts.
    const formList = await jsonRequest(baseUrl, "/admin/api/forms", { cookie: admin });
    const formItem = (formList.body.forms as Array<Record<string, unknown>>).find((item) => item.id === "benefits")!;
    expect(formItem.themeId).toBe(serviceTheme.id);
    expect(formItem.themeName).toBe("Service override");
    const details = await jsonRequest(baseUrl, "/admin/api/forms/benefits", { cookie: admin });
    expect((details.body.settings as Record<string, unknown>).themeId).toBe(serviceTheme.id);
    const themesAfter = await jsonRequest(baseUrl, "/admin/api/themes", { cookie: admin });
    const listedThemes = themesAfter.body.themes as AdminTheme[];
    expect(listedThemes.find((theme) => theme.id === council.id)?.usage).toEqual({ forms: 0, groups: 1 });
    expect(listedThemes.find((theme) => theme.id === serviceTheme.id)?.usage).toEqual({ forms: 1, groups: 0 });

    // Invalid theme IDs are rejected.
    const invalid = await jsonRequest(baseUrl, "/admin/api/forms/benefits/access", {
      method: "PATCH",
      cookie: admin,
      body: { themeId: "does-not-exist" },
    });
    expect(invalid.response.status).toBe(400);

    // Deleting the service theme clears the assignment and falls back to the group theme.
    const deleteServiceTheme = await jsonRequest(baseUrl, `/admin/api/themes/${serviceTheme.id}`, {
      method: "DELETE",
      cookie: admin,
    });
    expect(deleteServiceTheme.response.status).toBe(200);
    const fallbackPage = await pageBootstrap(baseUrl, "/forms/benefits", admin);
    const fallbackTheme = fallbackPage.bootstrap.theme as Record<string, any>;
    expect(fallbackTheme.id).toBe(council.id);
    expect(fallbackTheme.context.inherited).toBe("group");
    const fallbackSettings = await jsonRequest(baseUrl, "/admin/api/forms/benefits", { cookie: admin });
    expect((fallbackSettings.body.settings as Record<string, unknown>).themeId).toBeNull();
  });

  it("validates placeholder values and allows group theme edits", async () => {
    const { baseUrl } = await setup();
    const admin = await adminLogin(baseUrl);
    const created = await jsonRequest(baseUrl, "/admin/api/containers", {
      method: "POST",
      cookie: admin,
      body: { name: "Group" },
    });
    expect(created.response.status).toBe(201);
    const container = created.body.container as { id: string };
    const badTheme = await jsonRequest(baseUrl, `/admin/api/containers/${container.id}`, {
      method: "PATCH",
      cookie: admin,
      body: { name: "Group", themeId: "missing" },
    });
    expect(badTheme.response.status).toBe(400);
    const badPlaceholders = await jsonRequest(baseUrl, `/admin/api/containers/${container.id}`, {
      method: "PATCH",
      cookie: admin,
      body: { name: "Group", themePlaceholders: { "bad key!": "value" } },
    });
    expect(badPlaceholders.response.status).toBe(400);
    const badJson = await jsonRequest(baseUrl, "/admin/api/forms/benefits/access", {
      method: "PATCH",
      cookie: admin,
      body: { themePlaceholders: { valid: 42 } },
    });
    expect(badJson.response.status).toBe(400);
    const defaultPage = await pageBootstrap(baseUrl, "/forms/benefits", admin);
    const defaultTheme = defaultPage.bootstrap.theme as Record<string, any>;
    expect(defaultTheme.id).toBe("gds");
    expect(defaultTheme.context.inherited).toBe("default");
    expect(defaultTheme.text.serviceName).toBe("Benefits application");
  });
});
