import crypto from "node:crypto";
import http from "node:http";
import { expect, test } from "@playwright/test";

const BASE_URL = "http://127.0.0.1:3102";

test.describe("Admin OAuth2 authorization-code connection flow", () => {
  test("connects and disconnects an OAuth2 connector and HTTP lookup source through a mock IdP", async ({ page }) => {
    let expectedChallenge = "";
    let tokenRequests = 0;
    const idp = http.createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method === "GET" && url.pathname === "/authorize") {
        const redirectUri = url.searchParams.get("redirect_uri") ?? "";
        const state = url.searchParams.get("state") ?? "";
        expectedChallenge = url.searchParams.get("code_challenge") ?? "";
        if (
          url.searchParams.get("client_id") !== "e2e-client" ||
          url.searchParams.get("response_type") !== "code" ||
          url.searchParams.get("scope") !== "forms:read" ||
          !state ||
          !expectedChallenge ||
          !redirectUri
        ) {
          response.writeHead(400, { "content-type": "text/plain" });
          response.end("bad authorize request");
          return;
        }
        const target = new URL(redirectUri);
        target.searchParams.set("code", "e2e-code");
        target.searchParams.set("state", state);
        response.writeHead(302, { location: target.toString() });
        response.end();
        return;
      }
      if (request.method === "POST" && url.pathname === "/token") {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          const body = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
          const verifier = body.get("code_verifier") ?? "";
          const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
          const ok =
            body.get("grant_type") === "authorization_code" &&
            body.get("code") === "e2e-code" &&
            body.get("client_id") === "e2e-client" &&
            body.get("client_secret") === "e2e-secret" &&
            challenge === expectedChallenge;
          if (!ok) {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(JSON.stringify({ error: "invalid_grant" }));
            return;
          }
          tokenRequests += 1;
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              access_token: "e2e-access-token",
              refresh_token: "e2e-refresh-token",
              token_type: "Bearer",
              expires_in: 3600,
              scope: "forms:read",
            }),
          );
        });
        return;
      }
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found");
    });
    await new Promise<void>((resolve) => idp.listen(0, "127.0.0.1", resolve));
    const address = idp.address();
    if (!address || typeof address === "string") throw new Error("Mock IdP did not bind a port.");
    const idpBase = `http://127.0.0.1:${address.port}`;
    try {
      await page.goto("/admin", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();

      const auth = {
        type: "oauth2",
        grantType: "authorization_code",
        authorizationUrl: `${idpBase}/authorize`,
        tokenUrl: `${idpBase}/token`,
        clientId: "e2e-client",
        clientSecret: "e2e-secret",
        scope: "forms:read",
      };
      const connectorSave = await page.request.put(`${BASE_URL}/admin/api/connectors/e2e-oauth-connector`, {
        data: {
          name: "OAuth E2E Connector",
          type: "http",
          enabled: true,
          config: { baseUrl: `${idpBase}`, allowPrivate: true, auth },
        },
      });
      expect(connectorSave.status()).toBe(200);
      const lookupSave = await page.request.put(`${BASE_URL}/admin/api/lookups/e2e-oauth-lookup`, {
        data: {
          name: "OAuth E2E Lookup",
          type: "http",
          enabled: true,
          config: { url: `${idpBase}/authorize`, allowPrivate: true, auth },
        },
      });
      expect(lookupSave.status()).toBe(200);

      // ---- Connector connect through the admin UI ----
      await page.goto("/admin/connectors", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Actions for OAuth E2E Connector" }).click();
      await page.getByRole("menuitem", { name: "Connect OAuth2", exact: true }).click();
      await expect(page.getByText(/OAuth2 connection authorized\./)).toBeVisible({ timeout: 15_000 });
      expect(tokenRequests).toBe(1);
      expect(page.url()).not.toContain("oauth2=connected");

      const connectorStatus = await page.request.get(
        `${BASE_URL}/admin/api/oauth2/status?resourceType=connector&resourceId=e2e-oauth-connector`,
      );
      expect(connectorStatus.status()).toBe(200);
      const connectorStatusText = await connectorStatus.text();
      expect(JSON.parse(connectorStatusText)).toMatchObject({
        configured: true,
        connected: true,
        tokenType: "Bearer",
        refreshTokenSet: true,
        scope: "forms:read",
        expired: false,
      });
      expect(connectorStatusText).not.toContain("e2e-access-token");
      expect(connectorStatusText).not.toContain("e2e-refresh-token");
      expect(connectorStatusText).not.toContain("e2e-secret");

      // ---- Lookup connect through the admin UI ----
      await page.goto("/admin/data-sources", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Actions for OAuth E2E Lookup" }).click();
      await page.getByRole("menuitem", { name: "Connect OAuth2", exact: true }).click();
      await expect(page.getByText(/OAuth2 connection authorized\./)).toBeVisible({ timeout: 15_000 });
      expect(tokenRequests).toBe(2);
      const lookupStatus = await page.request.get(
        `${BASE_URL}/admin/api/oauth2/status?resourceType=lookup&resourceId=e2e-oauth-lookup`,
      );
      expect(await lookupStatus.json()).toMatchObject({ configured: true, connected: true, refreshTokenSet: true });

      // ---- Disconnect through the admin UI ----
      await page.getByRole("button", { name: "Actions for OAuth E2E Lookup" }).click();
      await page.getByRole("menuitem", { name: "Disconnect OAuth2", exact: true }).click();
      await expect(page.getByText('Disconnected OAuth2 for "OAuth E2E Lookup".')).toBeVisible();
      const lookupAfter = await page.request.get(
        `${BASE_URL}/admin/api/oauth2/status?resourceType=lookup&resourceId=e2e-oauth-lookup`,
      );
      expect(await lookupAfter.json()).toMatchObject({ configured: true, connected: false });
    } finally {
      await new Promise<void>((resolve) => idp.close(() => resolve()));
    }
  });

  test("completes a response_mode=form_post callback with a urlencoded provider POST", async ({ page }) => {
    let expectedChallenge = "";
    const idp = http.createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method === "POST" && url.pathname === "/token") {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          const body = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
          const verifier = body.get("code_verifier") ?? "";
          const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
          if (body.get("code") !== "form-post-code" || challenge !== expectedChallenge) {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(JSON.stringify({ error: "invalid_grant" }));
            return;
          }
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ access_token: "form-post-token", refresh_token: "form-post-refresh", token_type: "Bearer", expires_in: 3600 }));
        });
        return;
      }
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found");
    });
    await new Promise<void>((resolve) => idp.listen(0, "127.0.0.1", resolve));
    const address = idp.address();
    if (!address || typeof address === "string") throw new Error("Mock IdP did not bind a port.");
    const idpBase = `http://127.0.0.1:${address.port}`;
    try {
      await page.goto("/admin", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
      const auth = {
        type: "oauth2",
        grantType: "authorization_code",
        responseMode: "form_post",
        authorizationUrl: `${idpBase}/authorize`,
        tokenUrl: `${idpBase}/token`,
        clientId: "e2e-form-client",
        clientSecret: "e2e-form-secret",
      };
      const save = await page.request.put(`${BASE_URL}/admin/api/connectors/e2e-oauth-form-post`, {
        data: { name: "OAuth Form Post E2E", type: "http", enabled: true, config: { baseUrl: idpBase, allowPrivate: true, auth } },
      });
      expect(save.status()).toBe(200);
      const authorize = await page.request.post(`${BASE_URL}/admin/api/oauth2/authorize`, {
        data: { resourceType: "connector", resourceId: "e2e-oauth-form-post" },
      });
      expect(authorize.status()).toBe(200);
      const { authorizationUrl, state } = (await authorize.json()) as { authorizationUrl: string; state: string };
      const authorizeUrl = new URL(authorizationUrl);
      expect(authorizeUrl.searchParams.get("response_mode")).toBe("form_post");
      expectedChallenge = authorizeUrl.searchParams.get("code_challenge") ?? "";
      expect(expectedChallenge).not.toBe("");

      // Simulate the provider's auto-submitting form POST (cookie comes from the Playwright context).
      const callback = await page.request.post(`${BASE_URL}/admin/api/oauth2/callback`, {
        form: { code: "form-post-code", state },
        headers: { origin: "https://idp.example" },
        maxRedirects: 0,
      });
      expect(callback.status()).toBe(302);
      expect(callback.headers()["location"] ?? "").toContain("oauth2=connected");
      const status = await page.request.get(
        `${BASE_URL}/admin/api/oauth2/status?resourceType=connector&resourceId=e2e-oauth-form-post`,
      );
      expect(await status.json()).toMatchObject({ configured: true, connected: true, refreshTokenSet: true });
    } finally {
      await new Promise<void>((resolve) => idp.close(() => resolve()));
    }
  });
});