import ldap from "ldapjs";
import { expect, test } from "@playwright/test";

const BASE_URL = "http://127.0.0.1:3102";

test.describe("LDAP lookup adapter", () => {
  test("executes a real LDAP search through the admin test endpoint, redacts bind/TLS secrets and escapes filters", async ({
    page,
  }) => {
    const server = ldap.createServer();
    const entries = [
      {
        dn: "uid=ada,ou=people,dc=example,dc=gov",
        attributes: {
          uid: ["ada"],
          cn: ["ada"],
          displayname: ["Ada Lovelace"],
          mail: ["ada@example.gov.uk"],
          objectClass: ["person"],
        },
      },
      {
        dn: "uid=grace,ou=people,dc=example,dc=gov",
        attributes: {
          uid: ["grace"],
          cn: ["grace"],
          displayname: ["Grace Hopper"],
          mail: ["grace@example.gov.uk"],
          objectClass: ["person"],
        },
      },
    ];
    let searchCount = 0;
    server.bind("dc=example,dc=gov", (req, res, next) => {
      if (req.dn.toString() !== "cn=svc,dc=example,dc=gov" || req.credentials !== "bind-secret") {
        return next(new ldap.InvalidCredentialsError());
      }
      res.end();
      return next();
    });
    server.search("dc=example,dc=gov", (req, res, next) => {
      searchCount += 1;
      for (const entry of entries) {
        if (req.filter.matches(entry.attributes)) {
          res.send({ dn: entry.dn, attributes: entry.attributes });
        }
      }
      res.end();
      return next();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Mock LDAP server did not bind a port.");
    const ldapUrl = `ldap://127.0.0.1:${address.port}`;
    try {
      const login = await page.request.post(`${BASE_URL}/admin/api/login`, {
        data: { displayName: "LDAP e2e", globalAdmin: true },
      });
      expect(login.ok()).toBeTruthy();

      const config = {
        url: ldapUrl,
        bindDn: "cn=svc,dc=example,dc=gov",
        bindPassword: "bind-secret",
        baseDn: "dc=example,dc=gov",
        filter: "(&(objectClass=person)(cn=*{{inputs.q}}*))",
        scope: "sub",
        attributes: ["uid", "cn", "displayname", "mail"],
        displayAttribute: "displayname",
        valueAttribute: "uid",
        timeoutMs: 3000,
      };
      const save = await page.request.put(`${BASE_URL}/admin/api/lookups/ldap-e2e`, {
        data: { name: "LDAP E2E Lookup", type: "ldap", enabled: true, config },
      });
      expect(save.status()).toBe(200);
      const saveText = await save.text();
      expect(saveText).not.toContain("bind-secret");
      expect(saveText).toContain('"bindPassword":"***"');

      const result = await page.request.post(`${BASE_URL}/admin/api/lookups/ldap-e2e/test`, {
        data: { inputs: { q: "ada" } },
      });
      expect(result.status()).toBe(200);
      expect(await result.json()).toMatchObject({
        choices: [{ label: "Ada Lovelace", value: "ada" }],
      });
      expect(searchCount).toBe(1);

      // Filter values are RFC 4515 escaped, so wildcard/close-parenthesis injection returns no entries.
      const escaped = await page.request.post(`${BASE_URL}/admin/api/lookups/ldap-e2e/test`, {
        data: { inputs: { q: "*)(uid=*" } },
      });
      expect(escaped.status()).toBe(200);
      expect(await escaped.json()).toEqual({ choices: [] });
      expect(searchCount).toBe(2);

      // Invalid credentials surface as a lookup failure.
      const badBindSave = await page.request.put(`${BASE_URL}/admin/api/lookups/ldap-bad-bind`, {
        data: {
          name: "LDAP bad bind",
          type: "ldap",
          enabled: true,
          config: { ...config, bindPassword: "wrong-secret" },
        },
      });
      expect(badBindSave.status()).toBe(200);
      const badBindTest = await page.request.post(`${BASE_URL}/admin/api/lookups/ldap-bad-bind/test`, {
        data: { inputs: { q: "ada" } },
      });
      expect(badBindTest.status()).toBe(502);
      expect(((await badBindTest.json()) as { error: { message: string } }).error.message).toMatch(
        /LDAP lookup failed/i,
      );

      const invalidFilter = await page.request.put(`${BASE_URL}/admin/api/lookups/ldap-bad-filter`, {
        data: {
          name: "LDAP bad filter",
          type: "ldap",
          enabled: true,
          config: { ...config, filter: "(cn=x" },
        },
      });
      expect(invalidFilter.status()).toBe(400);
      expect(((await invalidFilter.json()) as { error: { code: string } }).error.code).toBe("invalid_config");

      const invalidUrl = await page.request.put(`${BASE_URL}/admin/api/lookups/ldap-bad-url`, {
        data: {
          name: "LDAP bad URL",
          type: "ldap",
          enabled: true,
          config: { ...config, url: "https://ldap.example" },
        },
      });
      expect(invalidUrl.status()).toBe(400);
      expect(((await invalidUrl.json()) as { error: { message: string } }).error.message).toMatch(/ldap:\/\/ or ldaps:\/\//);

      // LDAP paged-lookup configuration validates before saving; paging execution uses searchPaginated.
      const pagedSave = await page.request.put(`${BASE_URL}/admin/api/lookups/ldap-paged`, {
        data: {
          name: "LDAP paged lookup",
          type: "ldap",
          enabled: true,
          config: { ...config, paging: { pageSize: 1, maxPages: 2 } },
        },
      });
      expect(pagedSave.status()).toBe(200);
      const badPaging = await page.request.put(`${BASE_URL}/admin/api/lookups/ldap-bad-paging`, {
        data: {
          name: "LDAP bad paging",
          type: "ldap",
          enabled: true,
          config: { ...config, paging: { pageSize: 0 } },
        },
      });
      expect(badPaging.status()).toBe(400);
      expect(((await badPaging.json()) as { error: { message: string } }).error.message).toMatch(/pageSize/);

      // SASL, server-side sort and VLV configs validate at save, redact sasl passwords and reject Kerberos/GSSAPI.
      const saslConfig = {
        url: ldapUrl,
        sasl: { mechanism: "PLAIN", password: "sasl-bind-secret" },
        baseDn: "dc=example,dc=gov",
        filter: "(objectClass=person)",
        sort: [{ attribute: "uid", orderingRule: "caseIgnoreOrderingMatch" }],
        vlv: { beforeCount: 1, afterCount: 5, offset: 2, contentCount: 10 },
      };
      const saveSaslLookup = await page.request.put(`${BASE_URL}/admin/api/lookups/ldap-sasl`, {
        data: { name: "LDAP SASL lookup", type: "ldap", enabled: true, config: saslConfig },
      });
      expect(saveSaslLookup.status()).toBe(200);
      const saslSaveText = await saveSaslLookup.text();
      expect(saslSaveText).not.toContain("sasl-bind-secret");
      expect(saslSaveText).toContain('"password":"***"');
      expect(saslSaveText).toContain('"offset":2');
      // Saving the redacted config back keeps the stored SASL secret.
      const savedSasl = JSON.parse(saslSaveText) as { source: { config: Record<string, unknown> } };
      const resaveSasl = await page.request.put(`${BASE_URL}/admin/api/lookups/ldap-sasl`, {
        data: { name: "LDAP SASL lookup", type: "ldap", enabled: true, config: savedSasl.source.config },
      });
      expect(resaveSasl.status()).toBe(200);
      expect(await resaveSasl.text()).not.toContain("sasl-bind-secret");
      const gssapiLookup = await page.request.put(`${BASE_URL}/admin/api/lookups/ldap-gssapi`, {
        data: {
          name: "LDAP GSSAPI lookup",
          type: "ldap",
          enabled: true,
          config: { ...saslConfig, sasl: { mechanism: "GSSAPI", password: "x" } },
        },
      });
      expect(gssapiLookup.status()).toBe(400);
      expect(((await gssapiLookup.json()) as { error: { message: string } }).error.message).toMatch(
        /Kerberos\/GSSAPI.*not supported/,
      );

      // LDAP connector dry-run previews show SASL metadata without the password.
      const saveSaslConnector = await page.request.put(`${BASE_URL}/admin/api/connectors/ldap-sasl-write`, {
        data: {
          name: "LDAP SASL write connector",
          type: "ldap",
          enabled: true,
          config: {
            url: ldapUrl,
            sasl: { mechanism: "SCRAM-SHA-1", password: "connector-sasl-secret" },
            timeoutMs: 3000,
          },
        },
      });
      expect(saveSaslConnector.status()).toBe(200);
      expect(await saveSaslConnector.text()).not.toContain("connector-sasl-secret");
      const saslPreview = await page.request.post(`${BASE_URL}/admin/api/connectors/ldap-sasl-write/test`, {
        data: {
          action: {
            type: "integration",
            config: { operation: "delete", dn: "uid=ada,ou=people,dc=example,dc=gov" },
          },
        },
      });
      expect(saslPreview.status()).toBe(200);
      const saslPreviewBody = (await saslPreview.json()) as { preview: Record<string, unknown> };
      expect(saslPreviewBody.preview).toMatchObject({
        operation: "delete",
        sasl: { mechanism: "SCRAM-SHA-1", passwordSet: true },
      });
      expect(JSON.stringify(saslPreviewBody.preview)).not.toContain("connector-sasl-secret");

      // LDAP write action connectors validate connection config, redact bind secrets and preview add/modify/delete.
      const saveWriteConnector = await page.request.put(`${BASE_URL}/admin/api/connectors/ldap-e2e-write`, {
        data: {
          name: "LDAP E2E write connector",
          type: "ldap",
          enabled: true,
          config: {
            url: ldapUrl,
            bindDn: "cn=svc,dc=example,dc=gov",
            bindPassword: "bind-secret",
            timeoutMs: 3000,
          },
        },
      });
      expect(saveWriteConnector.status()).toBe(200);
      const writeSaveText = await saveWriteConnector.text();
      expect(writeSaveText).not.toContain("bind-secret");
      expect(writeSaveText).toContain('"bindPassword":"***"');
      const writePreview = await page.request.post(`${BASE_URL}/admin/api/connectors/ldap-e2e-write/test`, {
        data: {
          action: {
            type: "integration",
            config: {
              operation: "modify",
              dn: "uid={{payload.values.uid}},ou=people,dc=example,dc=gov",
              changes: [
                {
                  operation: "replace",
                  attribute: "mail",
                  values: ["{{payload.values.email}}"],
                },
              ],
            },
          },
          sample: { values: { uid: "ada", email: "ada@example.gov.uk" }, reference: "REF-E2E" },
        },
      });
      expect(writePreview.status()).toBe(200);
      const writePreviewText = await writePreview.text();
      expect(writePreviewText).not.toContain("bind-secret");
      expect(JSON.parse(writePreviewText)).toMatchObject({
        preview: {
          operation: "modify",
          url: ldapUrl,
          bindDn: "cn=svc,dc=example,dc=gov",
          bindPassword: "***",
          dn: "uid=ada,ou=people,dc=example,dc=gov",
          changes: [
            {
              operation: "replace",
              attribute: "mail",
              values: ["ada@example.gov.uk"],
            },
          ],
        },
      });
      const badLdapConnector = await page.request.put(`${BASE_URL}/admin/api/connectors/ldap-bad`, {
        data: {
          name: "Bad LDAP connector",
          type: "ldap",
          enabled: true,
          config: { url: "https://ldap.example" },
        },
      });
      expect(badLdapConnector.status()).toBe(400);
      expect(((await badLdapConnector.json()) as { error: { message: string } }).error.message).toMatch(
        /ldap:\/\/ or ldaps:\/\//,
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
