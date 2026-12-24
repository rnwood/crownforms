import { DatabaseSync } from "node:sqlite";
import { Ber, BerReader, BerWriter, ControlParser, ServerSideSortingRequestControl } from "ldapts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormAction } from "@crownforms/core";
import {
  LdapVlvRequestControl,
  bindLdapClient,
  buildLdapModifyChanges,
  buildLdapSearchControls,
  buildLdapTlsOptions,
  escapeLdapFilterValue,
  renderLdapFilter,
  resolveLdapEnvValue,
  validateLdapConfig,
  validateLdapConnectionConfig,
  type LdapClientFactory,
  type LdapClientLike,
} from "../src/ldap";
import { createCrownFormsHost, type CrownFormsHost } from "../src";
import {
  HostResourceStore,
  createHostActionExecutor,
  executeLookupSource,
  validateActionConnectorConfig,
  validateLookupSourceConfig,
} from "../src/resources";

const hosts: CrownFormsHost[] = [];
const originalEnv = { ...process.env };

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    try {
      await host.close();
    } catch {
      // Ignore cleanup failures after intentional close.
    }
  }
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key];
  }
  Object.assign(process.env, originalEnv);
});

function encodeDirectoryValue(value: string): string {
  return Buffer.from(value, "utf8").toString("base64");
}

describe("LDAP config validation and helpers", () => {
  it("validates LDAP URLs/config/TLS, escapes RFC 4515 filter values and resolves env secrets", () => {
    const minimal = validateLdapConfig({ url: "ldaps://ldap.mock:636", baseDn: "dc=example,dc=gov" });
    expect(minimal).toEqual({
      url: "ldaps://ldap.mock:636",
      baseDn: "dc=example,dc=gov",
      filter: "(objectClass=*)",
      scope: "sub",
      displayAttribute: "cn",
      valueAttribute: "uid",
      timeoutMs: 5000,
    });

    const full = validateLdapConfig({
      url: "ldap://ldap.mock:389",
      bindDn: " cn=svc,dc=example ",
      bindPassword: "env:LDAP_PASSWORD",
      baseDn: " ou=people,dc=example ",
      filter: " (&(objectClass=person)(cn=*{{inputs.q}}*)) ",
      scope: "one",
      attributes: ["uid", "displayName", "uid"],
      displayAttribute: "displayName",
      valueAttribute: "sAMAccountName",
      timeoutMs: 2500,
      startTls: true,
      tls: { rejectUnauthorized: false, servername: "ldap.mock" },
    });
    expect(full).toEqual({
      url: "ldap://ldap.mock:389",
      bindDn: "cn=svc,dc=example",
      bindPassword: "env:LDAP_PASSWORD",
      baseDn: "ou=people,dc=example",
      filter: "(&(objectClass=person)(cn=*{{inputs.q}}*))",
      scope: "one",
      attributes: ["uid", "displayName"],
      displayAttribute: "displayName",
      valueAttribute: "sAMAccountName",
      timeoutMs: 2500,
      startTls: true,
      tls: { rejectUnauthorized: false, servername: "ldap.mock" },
    });

    expect(() => validateLdapConfig(null)).toThrow(/JSON object/);
    expect(() => validateLdapConfig({})).toThrow(/requires a url/);
    expect(() => validateLdapConfig({ url: "not a url", baseDn: "dc=x" })).toThrow(/URL is invalid/);
    expect(() => validateLdapConfig({ url: "https://ldap.mock", baseDn: "dc=x" })).toThrow(/ldap:\/\/ or ldaps:\/\//);
    expect(() => validateLdapConfig({ url: "ldap://user:pass@ldap.mock", baseDn: "dc=x" })).toThrow(/must not include credentials/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock/ou=people", baseDn: "dc=x" })).toThrow(/scheme, host and optional port/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "" })).toThrow(/requires a baseDn/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", bindDn: 5 })).toThrow(/bindDn must be a string/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", bindPassword: 5 })).toThrow(/bindPassword must be a string/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", filter: "   " })).toThrow(/filter must not be empty/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", filter: "(cn=x" })).toThrow(/unbalanced/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", filter: "cn='x)" })).toThrow(/unterminated quote/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", scope: "everything" })).toThrow(/scope/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", attributes: "uid" })).toThrow(/attributes must be an array/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", attributes: ["bad attr"] })).toThrow(/invalid attribute/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", displayAttribute: "bad attr" })).toThrow(/displayAttribute/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", timeoutMs: 10 })).toThrow(/timeoutMs/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", startTls: "yes" })).toThrow(/startTls/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", startTls: true })).toThrow(/only valid with ldap/);
    expect(() => validateLdapConfig({ url: "ldap://ldap.mock", baseDn: "dc=x", tls: { ca: "x" } })).toThrow(/require ldaps/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", tls: "yes" })).toThrow(/tls must be a JSON object/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", tls: { cert: 1 } })).toThrow(/tls\.cert/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", tls: { rejectUnauthorized: "no" } })).toThrow(/rejectUnauthorized/);

    expect(escapeLdapFilterValue("a\\b*c(d)e\0")).toBe("a\\5cb\\2ac\\28d\\29e\\00");
    expect(
      renderLdapFilter("(&(cn=*{{inputs.q}}*)(uid={{query.uid}})(mail={{missing}}))", {
        inputs: { q: "a*b(c)" },
        query: { uid: "ada" },
      }),
    ).toBe("(&(cn=*a\\2ab\\28c\\29*)(uid=ada)(mail=))");
    expect(renderLdapFilter("(cn={{name}})", { name: ["a", "b"] })).toBe("(cn=ab)");

    process.env.CF_LDAP_SECRET = "s3cret";
    expect(resolveLdapEnvValue("env:CF_LDAP_SECRET", "bindPassword")).toBe("s3cret");
    expect(resolveLdapEnvValue("literal", "bindPassword")).toBe("literal");
    expect(() => resolveLdapEnvValue("env:CF_LDAP_MISSING", "bindPassword")).toThrow(
      /Environment variable "CF_LDAP_MISSING" for LDAP bindPassword is not set/,
    );
    const tlsOptions = buildLdapTlsOptions({
      ca: "inline-ca",
      cert: "inline-cert",
      key: "inline-key",
      passphrase: "env:CF_LDAP_SECRET",
      servername: "ldap.mock",
      rejectUnauthorized: true,
    });
    expect(tlsOptions).toEqual({
      ca: "inline-ca",
      cert: "inline-cert",
      key: "inline-key",
      passphrase: "s3cret",
      servername: "ldap.mock",
      rejectUnauthorized: true,
    });
    expect(buildLdapTlsOptions(undefined)).toBeUndefined();

    // Paged results configuration and shared connection validation.
    expect(validateLdapConfig({ url: "ldaps://ldap.mock:636", baseDn: "dc=x", paging: true })).toMatchObject({
      paging: { pageSize: 100, maxPages: 10 },
    });
    expect(
      validateLdapConfig({
        url: "ldaps://ldap.mock:636",
        baseDn: "dc=x",
        paging: { pageSize: 50, maxPages: 4 },
      }),
    ).toMatchObject({ paging: { pageSize: 50, maxPages: 4 } });
    expect(validateLdapConfig({ url: "ldaps://ldap.mock:636", baseDn: "dc=x", paging: false })).not.toHaveProperty(
      "paging",
    );
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock:636", baseDn: "dc=x", paging: { pageSize: 0 } })).toThrow(
      /pageSize/,
    );
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock:636", baseDn: "dc=x", paging: { pageSize: 1001 } })).toThrow(
      /pageSize/,
    );
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock:636", baseDn: "dc=x", paging: { maxPages: 0 } })).toThrow(
      /maxPages/,
    );
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock:636", baseDn: "dc=x", paging: { maxPages: 51 } })).toThrow(
      /maxPages/,
    );
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock:636", baseDn: "dc=x", paging: "yes" })).toThrow(/paging/);
    const connection = validateLdapConnectionConfig(
      { url: "ldaps://ldap.mock:636", bindDn: " cn=svc,dc=x ", bindPassword: "env:CF_LDAP_SECRET", timeoutMs: 1500 },
      "LDAP connector",
    );
    expect(connection).toEqual({
      url: "ldaps://ldap.mock:636",
      bindDn: "cn=svc,dc=x",
      bindPassword: "env:CF_LDAP_SECRET",
      timeoutMs: 1500,
    });
    expect(() => validateLdapConnectionConfig({}, "LDAP connector")).toThrow(/LDAP connector requires a url/);
    expect(() => validateActionConnectorConfig("ldap", { ...connection })).not.toThrow();
    expect(() => validateActionConnectorConfig("ldap", { url: "https://ldap.mock" })).toThrow(/ldap:\/\/ or ldaps:\/\//);
  });
});

describe("LDAP lookup runtime", () => {
  const directoryEntries = [
    { dn: "uid=ada,ou=people,dc=example", uid: "ada", displayName: "Ada Lovelace", mail: ["ada@example.gov.uk"] },
    { dn: "uid=grace,ou=people,dc=example", uid: ["grace"], displayName: "Grace Hopper", mail: "grace@example.gov.uk" },
  ];

  function makeFactory(overrides: { failBind?: boolean; failSearch?: boolean; entries?: unknown[] } = {}) {
    const calls = {
      clientOptions: [] as Array<Record<string, unknown>>,
      bind: [] as Array<{ dn: string; password: string | undefined }>,
      search: [] as Array<{ baseDN: string; options: Record<string, unknown> }>,
      startTls: [] as Array<unknown>,
      unbind: 0,
    };
    const factory: LdapClientFactory = (clientOptions) => {
      calls.clientOptions.push(clientOptions as unknown as Record<string, unknown>);
      return {
        async bind(dn, password) {
          calls.bind.push({ dn, password });
          if (overrides.failBind) throw new Error("Invalid credentials");
        },
        async search(baseDN, options) {
          calls.search.push({ baseDN, options: options ?? {} });
          if (overrides.failSearch) throw new Error("Search failed");
          return { searchEntries: (overrides.entries ?? directoryEntries) as Array<Record<string, unknown>> };
        },
        async startTLS(options) {
          calls.startTls.push(options);
        },
        async unbind() {
          calls.unbind += 1;
        },
      };
    };
    return { factory, calls };
  }

  it("binds, startTLS, renders/escapes the filter, searches with limits/attributes, maps entries, caches and unbinds on errors", async () => {
    process.env.CF_LDAP_PASSWORD = "bind-secret";
    const config = {
      url: "ldap://ldap.mock:389",
      bindDn: "cn=svc,dc=example",
      bindPassword: "env:CF_LDAP_PASSWORD",
      baseDn: "ou=people,dc=example",
      filter: "(&(objectClass=person)(cn=*{{inputs.q}}*))",
      scope: "sub",
      attributes: ["mail"],
      displayAttribute: "displayName",
      valueAttribute: "uid",
      timeoutMs: 3000,
      maxRows: 5,
      cacheSeconds: 60,
      startTls: true,
      tls: { rejectUnauthorized: true, servername: "ldap.mock" },
    };
    expect(() => validateLdapConfig(config)).not.toThrow();
    const { factory, calls } = makeFactory();
    const cache = new Map();
    const source = {
      id: "ldap-users",
      name: "LDAP users",
      type: "ldap" as const,
      aliases: [],
      config,
      enabled: true,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    };
    const choices = await executeLookupSource(
      source,
      { inputs: { q: "bri)(uid=*)" }, query: { limit: 5 } },
      { db: undefined, cache, ldapClientFactory: factory },
    );
    expect(choices).toMatchObject([
      { label: "Ada Lovelace", value: "ada" },
      { label: "Grace Hopper", value: "grace" },
    ]);
    expect(calls.clientOptions[0]).toMatchObject({
      timeout: 3000,
      connectTimeout: 3000,
      tlsOptions: { rejectUnauthorized: true, servername: "ldap.mock" },
    });
    expect(calls.startTls).toEqual([{ rejectUnauthorized: true, servername: "ldap.mock" }]);
    expect(calls.bind).toEqual([{ dn: "cn=svc,dc=example", password: "bind-secret" }]);
    expect(calls.search[0]).toMatchObject({
      baseDN: "ou=people,dc=example",
      options: {
        scope: "sub",
        filter: "(&(objectClass=person)(cn=*bri\\29\\28uid=\\2a\\29*))",
        attributes: ["mail", "displayName", "uid"],
        sizeLimit: 5,
        timeLimit: 3,
      },
    });
    expect(calls.unbind).toBe(1);

    // Same filter/limit is served from the lookup cache.
    await executeLookupSource(source, { inputs: { q: "bri)(uid=*)" }, query: { limit: 5 } }, { db: undefined, cache, ldapClientFactory: factory });
    expect(calls.clientOptions).toHaveLength(1);
    await executeLookupSource(source, { inputs: { q: "ada" }, query: { limit: 5 } }, { db: undefined, cache, ldapClientFactory: factory });
    expect(calls.clientOptions).toHaveLength(2);
    expect(calls.search[1]?.options.filter).toBe("(&(objectClass=person)(cn=*ada*))");

    const bindFailure = makeFactory({ failBind: true });
    await expect(
      executeLookupSource(source, { inputs: { q: "x" }, query: { limit: 5 } }, { db: undefined, ldapClientFactory: bindFailure.factory }),
    ).rejects.toThrow(/LDAP lookup failed: Invalid credentials/);
    expect(bindFailure.calls.unbind).toBe(1);

    const searchFailure = makeFactory({ failSearch: true });
    await expect(
      executeLookupSource(source, { inputs: { q: "x" }, query: { limit: 5 } }, { db: undefined, ldapClientFactory: searchFailure.factory }),
    ).rejects.toThrow(/LDAP lookup failed: Search failed/);
    expect(searchFailure.calls.unbind).toBe(1);

    delete process.env.CF_LDAP_PASSWORD;
    const missingEnv = makeFactory();
    await expect(
      executeLookupSource(source, { inputs: { q: "x" }, query: { limit: 5 } }, { db: undefined, ldapClientFactory: missingEnv.factory }),
    ).rejects.toThrow(/Environment variable "CF_LDAP_PASSWORD" for LDAP bindPassword is not set/);
    expect(missingEnv.calls.unbind).toBe(1);
  });
});

describe("LDAP paged results and write action connectors", () => {
  it("uses searchPaginated with pageSize/maxPages and enforces result limits", async () => {
    const calls: {
      clientOptions: Array<Record<string, unknown>>;
      paginated: Array<{ baseDN: string; options: Record<string, unknown> }>;
      search: number;
      unbind: number;
    } = { clientOptions: [], paginated: [], search: 0, unbind: 0 };
    const pages = [
      [
        { uid: "a", cn: "Ada" },
        { uid: "b", cn: "Bob" },
      ],
      [
        { uid: "c", cn: "Cy" },
        { uid: "d", cn: "Dee" },
      ],
      [
        { uid: "e", cn: "Eve" },
        { uid: "f", cn: "Fay" },
      ],
    ];
    const factory: LdapClientFactory = (clientOptions) => {
      calls.clientOptions.push(clientOptions as unknown as Record<string, unknown>);
      return {
        async bind() {},
        async search() {
          calls.search += 1;
          return { searchEntries: [] };
        },
        async *searchPaginated(baseDN, options) {
          calls.paginated.push({ baseDN, options: options ?? {} });
          for (const page of pages) {
            yield { searchEntries: page };
          }
        },
        async unbind() {
          calls.unbind += 1;
        },
      };
    };
    const source = {
      id: "ldap-paged",
      name: "LDAP paged",
      type: "ldap" as const,
      aliases: [],
      config: {
        url: "ldaps://ldap.mock:636",
        baseDn: "ou=people,dc=example",
        filter: "(objectClass=person)",
        displayAttribute: "cn",
        valueAttribute: "uid",
        attributes: ["uid", "cn"],
        maxRows: 5,
        paging: { pageSize: 2, maxPages: 2 },
        timeoutMs: 2000,
      },
      enabled: true,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    };
    const choices = await executeLookupSource(
      source,
      { inputs: {}, query: { limit: 5 } },
      { db: undefined, ldapClientFactory: factory },
    );
    expect(choices.map((choice) => choice.value)).toEqual(["a", "b", "c", "d"]);
    expect(calls.search).toBe(0);
    expect(calls.paginated).toHaveLength(1);
    expect(calls.paginated[0]).toMatchObject({
      baseDN: "ou=people,dc=example",
      options: { sizeLimit: 5, paged: { pageSize: 2 } },
    });
    expect(calls.unbind).toBe(1);

    const noPagingFactory: LdapClientFactory = () => ({
      async bind() {},
      async search() {
        return { searchEntries: [] };
      },
      async unbind() {},
    });
    await expect(
      executeLookupSource(source, { inputs: {}, query: { limit: 5 } }, { db: undefined, ldapClientFactory: noPagingFactory }),
    ).rejects.toThrow(/LDAP lookup failed: LDAP client does not support paged searches/);
  });

  it("executes LDAP add, modify and delete actions with templates, env secrets, previews and error handling", async () => {
    process.env.CF_LDAP_ACTION_PASSWORD = "action-secret";
    const db = new DatabaseSync(":memory:");
    try {
      const now = "2026-12-24T00:00:00.000Z";
      const resources = new HostResourceStore(db);
      const connectorConfig = {
        url: "ldaps://ldap.mock:636",
        bindDn: "cn=svc,dc=example,dc=gov",
        bindPassword: "env:CF_LDAP_ACTION_PASSWORD",
        timeoutMs: 2000,
        tls: { rejectUnauthorized: true, servername: "ldap.mock" },
      };
      expect(() => validateActionConnectorConfig("ldap", connectorConfig)).not.toThrow();
      resources.saveActionConnector(
        { id: "ldap-write", name: "LDAP write", type: "ldap", aliases: [], config: connectorConfig, enabled: true },
        now,
      );
      const calls = {
        clientOptions: [] as Array<Record<string, unknown>>,
        bind: [] as Array<{ dn: string; password: string | undefined }>,
        add: [] as Array<{ dn: string; attributes: Record<string, string[]> }>,
        modify: [] as Array<{ dn: string; changes: unknown[] }>,
        del: [] as string[],
        unbind: 0,
      };
      let failAdd = false;
      const factory: LdapClientFactory = (clientOptions) => {
        calls.clientOptions.push(clientOptions as unknown as Record<string, unknown>);
        return {
          async bind(dn, password) {
            calls.bind.push({ dn, password });
          },
          async add(dn, attributes) {
            if (failAdd) throw new Error("Entry already exists");
            calls.add.push({ dn, attributes: attributes as Record<string, string[]> });
          },
          async modify(dn, changes) {
            calls.modify.push({ dn, changes: changes as unknown[] });
          },
          async del(dn) {
            calls.del.push(dn);
          },
          async search() {
            return { searchEntries: [] };
          },
          async unbind() {
            calls.unbind += 1;
          },
        };
      };
      const executor = createHostActionExecutor({ resources, ldapClientFactory: factory });
      const context = {
        definition: { format: "crownforms/form" as const, version: "1.0" as const, id: "f", name: "f", title: "Form", sections: [] },
        payload: {
          formId: "f",
          name: "f",
          title: "Form",
          values: { uid: "ada", name: "Ada Lovelace", email: "ada@example.gov.uk" },
          tokens: { caseRef: "CASE-1" },
          valid: true,
          submittedAt: now,
          reference: "REF-9",
        },
      };
      const addAction: FormAction = {
        id: "ldap-add",
        type: "http",
        title: "Add LDAP entry",
        connector: "ldap-write",
        config: {
          operation: "add",
          dn: "uid={{payload.values.uid}},ou=people,dc=example",
          attributes: {
            objectClass: ["person"],
            cn: "{{payload.values.name}}",
            mail: ["{{payload.values.email}}"],
          },
        },
      };
      await executor.executeActionWithConnector(addAction, context);
      expect(calls.clientOptions[0]).toMatchObject({
        url: "ldaps://ldap.mock:636",
        timeout: 2000,
        connectTimeout: 2000,
        tlsOptions: { rejectUnauthorized: true, servername: "ldap.mock" },
      });
      expect(calls.bind).toEqual([{ dn: "cn=svc,dc=example,dc=gov", password: "action-secret" }]);
      expect(calls.add[0]).toEqual({
        dn: "uid=ada,ou=people,dc=example",
        attributes: {
          objectClass: ["person"],
          cn: ["Ada Lovelace"],
          mail: ["ada@example.gov.uk"],
        },
      });
      expect(calls.unbind).toBe(1);

      const modifyAction: FormAction = {
        ...addAction,
        config: {
          operation: "modify",
          dn: "uid={{payload.values.uid}},ou=people,dc=example",
          changes: [
            { operation: "replace", attribute: "mail", values: ["{{payload.values.email}}"] },
            { operation: "add", attribute: "description", values: ["Updated by CrownForms"] },
            { operation: "delete", attribute: "telephoneNumber" },
          ],
        },
      };
      await executor.executeActionWithConnector(modifyAction, context);
      expect(calls.modify).toHaveLength(1);
      expect(calls.modify[0]!.dn).toBe("uid=ada,ou=people,dc=example");
      expect(calls.modify[0]!.changes[0]).toMatchObject({
        operation: "replace",
        modification: { type: "mail", values: ["ada@example.gov.uk"] },
      });
      expect(calls.modify[0]!.changes[2]).toMatchObject({
        operation: "delete",
        modification: { type: "telephoneNumber", values: [] },
      });
      expect(
        buildLdapModifyChanges([{ operation: "replace", attribute: "cn", values: ["Ada"] }])[0]?.modification,
      ).toMatchObject({ type: "cn", values: ["Ada"] });

      const deleteAction: FormAction = {
        ...addAction,
        config: { operation: "delete", dn: "uid={{payload.values.uid}},ou=people,dc=example" },
      };
      await executor.executeActionWithConnector(deleteAction, context);
      expect(calls.del).toEqual(["uid=ada,ou=people,dc=example"]);

      const preview = executor.previewAction(resources.getActionConnector("ldap-write")!, modifyAction, {
        values: context.payload.values,
        reference: "REF-9",
      });
      expect(preview.preview).toEqual({
        operation: "modify",
        url: "ldaps://ldap.mock:636",
        bindDn: "cn=svc,dc=example,dc=gov",
        bindPassword: "***",
        dn: "uid=ada,ou=people,dc=example",
        changes: [
          { operation: "replace", attribute: "mail", values: ["ada@example.gov.uk"] },
          { operation: "add", attribute: "description", values: ["Updated by CrownForms"] },
          { operation: "delete", attribute: "telephoneNumber", values: [] },
        ],
      });
      expect(JSON.stringify(preview)).not.toContain("action-secret");

      // LDAP actions are allowed in submit action lists as well as regular flow actions.
      const submitResult = await executor.executeSubmitActions([addAction], context as never);
      expect(submitResult).toEqual({ tokens: {}, values: {}, confirmation: {} });

      await expect(
        executor.executeActionWithConnector(
          { ...addAction, config: { operation: "add", dn: "uid=x", attributes: {} } },
          context,
        ),
      ).rejects.toThrow(/LDAP add actions require at least one attribute/);
      await expect(
        executor.executeActionWithConnector(
          { ...addAction, config: { operation: "add", dn: "uid=x", attributes: { cn: " " } } },
          context,
        ),
      ).rejects.toThrow(/requires at least one non-empty value/);
      await expect(
        executor.executeActionWithConnector(
          {
            ...addAction,
            config: {
              operation: "modify",
              dn: "uid=x",
              changes: [{ operation: "replace", attribute: "cn", values: [] }],
            },
          },
          context,
        ),
      ).rejects.toThrow(/requires at least one value/);
      await expect(
        executor.executeActionWithConnector(
          { ...addAction, config: { operation: "upsert", dn: "uid=x" } },
          context,
        ),
      ).rejects.toThrow(/requires operation/);
      await expect(
        executor.executeActionWithConnector({ ...addAction, config: { operation: "add", dn: "" } }, context),
      ).rejects.toThrow(/requires a dn template/);
      failAdd = true;
      await expect(executor.executeActionWithConnector(addAction, context)).rejects.toThrow(
        /LDAP action failed: Entry already exists/,
      );
    } finally {
      db.close();
      delete process.env.CF_LDAP_ACTION_PASSWORD;
    }
  });
});


describe("LDAP SASL bind, server-side sort and VLV controls", () => {
  it("validates SASL/sort/VLV configs, binds via bindSASL and builds sort/VLV controls", async () => {
    expect(
      validateLdapConnectionConfig({
        url: "ldaps://ldap.mock",
        sasl: { mechanism: "plain", password: "env:LDAP_SASL_PASSWORD" },
        timeoutMs: 5000,
      }),
    ).toMatchObject({ sasl: { mechanism: "PLAIN", password: "env:LDAP_SASL_PASSWORD" } });
    expect(
      validateLdapConnectionConfig({ url: "ldaps://ldap.mock", sasl: { mechanism: "EXTERNAL" } }),
    ).toMatchObject({ sasl: { mechanism: "EXTERNAL" } });
    expect(() => validateLdapConnectionConfig({ url: "ldaps://ldap.mock", sasl: "PLAIN" })).toThrow(/sasl must be a JSON object/);
    expect(() => validateLdapConnectionConfig({ url: "ldaps://ldap.mock", sasl: { mechanism: "" } })).toThrow(/requires a mechanism/);
    expect(() =>
      validateLdapConnectionConfig({ url: "ldaps://ldap.mock", sasl: { mechanism: "GSSAPI", password: "x" } }),
    ).toThrow(/Kerberos\/GSSAPI.*not supported/);
    expect(() =>
      validateLdapConnectionConfig({ url: "ldaps://ldap.mock", sasl: { mechanism: "NTLM", password: "x" } }),
    ).toThrow(/must be one of EXTERNAL/);
    expect(() =>
      validateLdapConnectionConfig({ url: "ldaps://ldap.mock", sasl: { mechanism: "PLAIN", password: " " } }),
    ).toThrow(/requires sasl.password/);
    expect(() =>
      validateLdapConnectionConfig({ url: "ldaps://ldap.mock", sasl: { mechanism: "SCRAM-SHA-1" } }),
    ).toThrow(/requires sasl.password/);
    expect(() =>
      validateLdapConnectionConfig({ url: "ldaps://ldap.mock", sasl: { mechanism: "PLAIN", password: 5 } }),
    ).toThrow(/sasl.password must be a string/);
    expect(() =>
      validateLdapConnectionConfig({ url: "ldaps://ldap.mock", sasl: { mechanism: "EXTERNAL", password: "secret" } }),
    ).toThrow(/EXTERNAL authentication does not take a password/);
    expect(() =>
      validateLdapConnectionConfig({
        url: "ldaps://ldap.mock",
        bindDn: "cn=svc,dc=x",
        sasl: { mechanism: "EXTERNAL" },
      }),
    ).toThrow(/cannot combine sasl/);

    const sorted = validateLdapConfig({
      url: "ldaps://ldap.mock",
      baseDn: "dc=example",
      sort: [{ attribute: "cn", orderingRule: "caseIgnoreOrderingMatch", reverseOrder: true }, "uid"],
      vlv: { beforeCount: 2, afterCount: 8, offset: 10, contentCount: 200 },
    });
    expect(sorted.sort).toEqual([
      { attribute: "cn", orderingRule: "caseIgnoreOrderingMatch", reverseOrder: true },
      { attribute: "uid" },
    ]);
    expect(sorted.vlv).toEqual({
      beforeCount: 2,
      afterCount: 8,
      offset: 10,
      contentCount: 200,
      critical: true,
    });
    const assertion = validateLdapConfig({
      url: "ldaps://ldap.mock",
      baseDn: "dc=example",
      sort: "sn",
      vlv: { assertionValue: "Smith", critical: false, contextId: "ctx-1" },
    });
    expect(assertion.vlv).toEqual({
      beforeCount: 0,
      afterCount: 0,
      assertionValue: "Smith",
      contextId: "ctx-1",
      critical: false,
    });
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", sort: [] })).toThrow(/at least one attribute/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", sort: { attribute: "bad attr" } })).toThrow(/valid attribute/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", sort: 5 })).toThrow(/sort entries/);
    expect(() =>
      validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", sort: { attribute: "cn", orderingRule: "bad rule" } }),
    ).toThrow(/orderingRule/);
    expect(() =>
      validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", sort: { attribute: "cn", reverseOrder: "yes" } }),
    ).toThrow(/reverseOrder/);
    expect(() => validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", vlv: { offset: 1 } })).toThrow(/requires a sort/);
    expect(() =>
      validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", sort: "cn", vlv: true }),
    ).toThrow(/vlv must be a JSON object/);
    expect(() =>
      validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", sort: "cn", vlv: {} }),
    ).toThrow(/exactly one of offset or assertionValue/);
    expect(() =>
      validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", sort: "cn", vlv: { offset: 1, assertionValue: "a" } }),
    ).toThrow(/exactly one/);
    expect(() =>
      validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", sort: "cn", vlv: { offset: 0 } }),
    ).toThrow(/offset must be a positive integer/);
    expect(() =>
      validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", sort: "cn", vlv: { offset: 1, beforeCount: 1001 } }),
    ).toThrow(/beforeCount/);
    expect(() =>
      validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", sort: "cn", vlv: { offset: 1, afterCount: -1 } }),
    ).toThrow(/afterCount/);
    expect(() =>
      validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", sort: "cn", vlv: { offset: 1, contentCount: -1 } }),
    ).toThrow(/contentCount/);
    expect(() =>
      validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", sort: "cn", vlv: { assertionValue: "" } }),
    ).toThrow(/assertionValue/);
    expect(() =>
      validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", sort: "cn", vlv: { offset: 1, critical: "yes" } }),
    ).toThrow(/critical/);
    expect(() =>
      validateLdapConfig({ url: "ldaps://ldap.mock", baseDn: "dc=x", sort: "cn", paging: true, vlv: { offset: 1 } }),
    ).toThrow(/cannot be combined with paging/);

    // SASL binding resolves env secrets and calls bindSASL (or falls back to bind for clients without bindSASL).
    process.env.CF_LDAP_SASL_SECRET = "sasl-secret";
    const calls: Array<{ kind: string; mechanism?: string; password?: string; dn?: string }> = [];
    const saslClient: LdapClientLike = {
      bind: vi.fn(async (dn: string, password?: string) => {
        calls.push({ kind: "bind", dn, password: password ?? "" });
      }),
      bindSASL: vi.fn(async (mechanism: string, password?: string) => {
        calls.push({ kind: "sasl", mechanism, password: password ?? "" });
      }),
      search: vi.fn(async () => ({ searchEntries: [] })),
      unbind: vi.fn(async () => {}),
    };
    await bindLdapClient(saslClient, { sasl: { mechanism: "PLAIN", password: "env:CF_LDAP_SASL_SECRET" } });
    await bindLdapClient(saslClient, { sasl: { mechanism: "EXTERNAL" } });
    await bindLdapClient(saslClient, { bindDn: "cn=svc", bindPassword: "pw" });
    await bindLdapClient(saslClient, {});
    expect(calls).toEqual([
      { kind: "sasl", mechanism: "PLAIN", password: "sasl-secret" },
      { kind: "sasl", mechanism: "EXTERNAL", password: "" },
      { kind: "bind", dn: "cn=svc", password: "pw" },
      { kind: "bind", dn: "", password: "" },
    ]);
    const fallbackClient: LdapClientLike = {
      bind: vi.fn(async () => {}),
      search: vi.fn(async () => ({ searchEntries: [] })),
      unbind: vi.fn(async () => {}),
    };
    await bindLdapClient(fallbackClient, { sasl: { mechanism: "DIGEST-MD5", password: "pw" } });
    expect(fallbackClient.bind).toHaveBeenCalledWith("DIGEST-MD5", "pw");
    delete process.env.CF_LDAP_SASL_SECRET;
    await expect(
      bindLdapClient(saslClient, { sasl: { mechanism: "PLAIN", password: "env:CF_LDAP_SASL_SECRET" } }),
    ).rejects.toThrow(/CF_LDAP_SASL_SECRET/);

    // Control construction: sort control values plus VLV request/response encoding.
    const built = buildLdapSearchControls({
      sort: [{ attribute: "cn", reverseOrder: true }, { attribute: "uid", orderingRule: "1.2.3" }],
      vlv: { beforeCount: 1, afterCount: 3, offset: 5, contentCount: 50, critical: true },
    });
    expect(built.controls).toHaveLength(2);
    const sortControl = built.sortControl as ServerSideSortingRequestControl;
    expect(sortControl).toBeInstanceOf(ServerSideSortingRequestControl);
    expect(sortControl.values).toEqual([
      { attributeType: "cn", reverseOrder: true },
      { attributeType: "uid", orderingRule: "1.2.3" },
    ]);
    const vlvControl = built.vlvControl as LdapVlvRequestControl;
    expect(vlvControl).toBeInstanceOf(LdapVlvRequestControl);
    expect(vlvControl.critical).toBe(true);
    expect(vlvControl.type).toBe("2.16.840.1.113730.3.4.9");
    expect(vlvControl.responseType).toBe("2.16.840.1.113730.3.4.10");
    expect(vlvControl.value).toEqual({
      beforeCount: 1,
      afterCount: 3,
      target: { type: "byOffset", offset: 5, contentCount: 50 },
    });

    const encodeVlvValue = (control: LdapVlvRequestControl): Buffer => {
      const valueWriter = new BerWriter();
      control.writeControl(valueWriter);
      // writeControl writes the value as an OCTET STRING wrapper; unwrap for a response control value.
      const reader = new BerReader(valueWriter.buffer);
      return reader.readString(Ber.OctetString, true) ?? Buffer.alloc(0);
    };
    const assertionControl = buildLdapSearchControls({
      sort: [{ attribute: "cn" }],
      vlv: { beforeCount: 0, afterCount: 2, assertionValue: "Smith", contextId: "ctx-9", critical: false },
    }).vlvControl!;
    expect(assertionControl.value.target).toEqual({ type: "greaterThanOrEqual", assertionValue: "Smith" });
    expect(assertionControl.value.contextId).toBe("ctx-9");
    const responseWriter = new BerWriter();
    const responseValue = new BerWriter();
    responseValue.startSequence();
    responseValue.writeInt(7);
    responseValue.writeInt(120);
    responseValue.writeEnumeration(0);
    responseValue.writeString("next-ctx");
    responseValue.endSequence();
    responseWriter.startSequence();
    responseWriter.writeString("2.16.840.1.113730.3.4.10");
    responseWriter.writeBoolean(false);
    responseWriter.writeBuffer(responseValue.buffer, Ber.OctetString);
    responseWriter.endSequence();
    const parsed = ControlParser.parse(new BerReader(responseWriter.buffer), [assertionControl]);
    expect(parsed).toBe(assertionControl);
    expect(assertionControl.result).toEqual({
      targetPosition: 7,
      contentCount: 120,
      virtualListViewResult: 0,
      contextId: "next-ctx",
    });
    const offsetResponse = new BerWriter();
    const offsetValue = new BerWriter();
    offsetValue.startSequence();
    offsetValue.writeInt(1);
    offsetValue.writeInt(10);
    offsetValue.writeEnumeration(32);
    offsetValue.endSequence();
    offsetResponse.startSequence();
    offsetResponse.writeString("2.16.840.1.113730.3.4.10");
    offsetResponse.writeBoolean(false);
    offsetResponse.writeBuffer(offsetValue.buffer, Ber.OctetString);
    offsetResponse.endSequence();
    ControlParser.parse(new BerReader(offsetResponse.buffer), [vlvControl]);
    expect(vlvControl.result).toEqual({ targetPosition: 1, contentCount: 10, virtualListViewResult: 32 });
    expect(encodeVlvValue(vlvControl).length).toBeGreaterThan(0);
  });

  it("runs SASL lookups, sorted paged searches and VLV searches with error handling", async () => {
    const lookupBase = (config: Record<string, unknown>) => ({
      id: "ldap-adv",
      name: "LDAP advanced",
      type: "ldap" as const,
      aliases: [],
      config: {
        url: "ldaps://ldap.mock",
        baseDn: "ou=people,dc=example",
        displayAttribute: "cn",
        valueAttribute: "uid",
        ...config,
      },
      enabled: true,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    });

    // SASL bind + sorted paged search: controls are passed to searchPaginated and sort failures surface.
    process.env.CF_LDAP_SASL = "sasl-pass";
    const saslBind = vi.fn(async () => {});
    const pagedCalls: Array<{ options?: Record<string, unknown>; controls?: unknown[] }> = [];
    let sortFailure = false;
    const pagedFactory: LdapClientFactory = () => ({
      bind: vi.fn(async () => {}),
      bindSASL: saslBind,
      search: vi.fn(async () => ({ searchEntries: [] })),
      async *searchPaginated(_base, options, controls) {
        const controlList = Array.isArray(controls) ? controls : controls ? [controls] : [];
        pagedCalls.push({ ...(options ? { options } : {}), controls: controlList });
        const sortControl = controlList.find((control) => control instanceof ServerSideSortingRequestControl) as
          | ServerSideSortingRequestControl
          | undefined;
        if (sortControl) sortControl.result = sortFailure ? { sortResult: 16, attributeType: "cn" } : { sortResult: 0 };
        yield { searchEntries: [{ dn: "uid=ada,ou=people", cn: "Ada", uid: "ada" }] };
        yield { searchEntries: [{ dn: "uid=grace,ou=people", cn: "Grace", uid: "grace" }] };
      },
      unbind: vi.fn(async () => {}),
    });
    const saslChoices = await executeLookupSource(
      lookupBase({
        sasl: { mechanism: "PLAIN", password: "env:CF_LDAP_SASL" },
        paging: { pageSize: 2, maxPages: 1 },
        sort: { attribute: "cn" },
      }),
      { inputs: {}, lookup: { source: "ldap-adv", limit: 10 } } as never,
      { db: undefined, ldapClientFactory: pagedFactory },
    );
    expect(saslBind).toHaveBeenCalledWith("PLAIN", "sasl-pass");
    expect(pagedCalls).toHaveLength(1);
    expect(pagedCalls[0]?.options).toMatchObject({ paged: { pageSize: 2 } });
    expect(pagedCalls[0]?.controls?.[0]).toBeInstanceOf(ServerSideSortingRequestControl);
    expect((pagedCalls[0]?.controls?.[0] as ServerSideSortingRequestControl).values).toEqual([
      { attributeType: "cn" },
    ]);
    expect(saslChoices).toMatchObject([{ label: "Ada", value: "ada" }]);

    sortFailure = true;
    await expect(
      executeLookupSource(
        lookupBase({
          sasl: { mechanism: "PLAIN", password: "env:CF_LDAP_SASL" },
          paging: { pageSize: 2, maxPages: 1 },
          sort: { attribute: "cn" },
        }),
        { inputs: {}, lookup: { source: "ldap-adv", limit: 10 } } as never,
        { db: undefined, ldapClientFactory: pagedFactory },
      ),
    ).rejects.toThrow(/server-side sort failed \(result 16 for cn\)/);
    delete process.env.CF_LDAP_SASL;

    // VLV search receives sort + VLV controls, reads the response control and rejects missing/error results.
    let vlvMode: "ok" | "error" | "missing" = "ok";
    const searchCalls: Array<{ options?: Record<string, unknown>; controls?: unknown[] }> = [];
    const vlvFactory: LdapClientFactory = () => ({
      bind: vi.fn(async () => {}),
      async search(_base, options, controls) {
        const controlList = Array.isArray(controls) ? controls : controls ? [controls] : [];
        searchCalls.push({ ...(options ? { options } : {}), controls: controlList });
        const vlvControl = controlList.find((control) => control instanceof LdapVlvRequestControl) as
          | LdapVlvRequestControl
          | undefined;
        if (vlvControl) {
          if (vlvMode === "ok") {
            vlvControl.result = { targetPosition: 5, contentCount: 100, virtualListViewResult: 0, contextId: "ctx-2" };
          } else if (vlvMode === "error") {
            vlvControl.result = { targetPosition: 0, contentCount: 0, virtualListViewResult: 60 };
          }
        }
        return { searchEntries: [{ dn: "uid=ada,ou=people", cn: "Ada", uid: "ada" }] };
      },
      unbind: vi.fn(async () => {}),
    });
    const vlvChoices = await executeLookupSource(
      lookupBase({
        sort: [{ attribute: "cn", orderingRule: "caseIgnoreOrderingMatch", reverseOrder: false }],
        vlv: { beforeCount: 1, afterCount: 3, offset: 5, contentCount: 100 },
      }),
      { inputs: {}, lookup: { source: "ldap-adv", limit: 10 } } as never,
      { db: undefined, ldapClientFactory: vlvFactory },
    );
    expect(vlvChoices).toMatchObject([{ label: "Ada", value: "ada" }]);
    expect(searchCalls).toHaveLength(1);
    expect(searchCalls[0]?.controls).toHaveLength(2);
    expect(searchCalls[0]?.controls?.[0]).toBeInstanceOf(ServerSideSortingRequestControl);
    const sentVlv = searchCalls[0]?.controls?.[1] as LdapVlvRequestControl;
    expect(sentVlv).toBeInstanceOf(LdapVlvRequestControl);
    expect(sentVlv.critical).toBe(true);
    expect(sentVlv.value).toEqual({
      beforeCount: 1,
      afterCount: 3,
      target: { type: "byOffset", offset: 5, contentCount: 100 },
    });

    vlvMode = "error";
    await expect(
      executeLookupSource(
        lookupBase({ sort: "cn", vlv: { offset: 1, afterCount: 1 } }),
        { inputs: {}, lookup: { source: "ldap-adv", limit: 10 } } as never,
        { db: undefined, ldapClientFactory: vlvFactory },
      ),
    ).rejects.toThrow(/VLV search failed \(result 60\)/);
    vlvMode = "missing";
    await expect(
      executeLookupSource(
        lookupBase({ sort: "cn", vlv: { offset: 1, afterCount: 1 } }),
        { inputs: {}, lookup: { source: "ldap-adv", limit: 10 } } as never,
        { db: undefined, ldapClientFactory: vlvFactory },
      ),
    ).rejects.toThrow(/did not include a VLV result control/);
  });

  it("uses SASL bind for LDAP action connectors and reports SASL metadata in previews", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const resources = new HostResourceStore(db);
      process.env.CF_LDAP_ACTION_SASL = "action-sasl-pass";
      resources.saveActionConnector(
        {
          id: "ldap-sasl-write",
          name: "LDAP SASL write",
          type: "ldap",
          aliases: [],
          enabled: true,
          config: {
            url: "ldaps://ldap.mock",
            sasl: { mechanism: "SCRAM-SHA-1", password: "env:CF_LDAP_ACTION_SASL" },
          },
        },
        "2026-12-24T00:00:00.000Z",
      );
      const bindSASL = vi.fn(async () => {});
      const add = vi.fn(async () => {});
      const factory: LdapClientFactory = () => ({
        bind: vi.fn(async () => {}),
        bindSASL,
        search: vi.fn(async () => ({ searchEntries: [] })),
        add,
        unbind: vi.fn(async () => {}),
      });
      const executor = createHostActionExecutor({ resources, ldapClientFactory: factory });
      const context = {
        definition: { format: "crownforms/form" as const, version: "1.0" as const, id: "f", name: "f", title: "Form", sections: [] },
        payload: {
          formId: "f",
          name: "f",
          title: "Form",
          values: { uid: "ada", sn: "Lovelace" },
          tokens: {},
          valid: true,
          submittedAt: "2026-12-24T00:00:00.000Z",
          reference: "REF-1",
        },
      };
      await executor.executeActionWithConnector(
        {
          id: "add",
          type: "http",
          title: "Add person",
          connector: "ldap-sasl-write",
          config: {
            operation: "add",
            dn: "uid={{values.uid}},ou=people,dc=example",
            attributes: { uid: "{{values.uid}}", sn: "{{values.sn}}" },
          },
        },
        context,
      );
      expect(bindSASL).toHaveBeenCalledWith("SCRAM-SHA-1", "action-sasl-pass");
      expect(add).toHaveBeenCalledWith(
        "uid=ada,ou=people,dc=example",
        { uid: ["ada"], sn: ["Lovelace"] },
      );
      expect(() =>
        validateActionConnectorConfig("ldap", {
          url: "ldaps://ldap.mock",
          sasl: { mechanism: "GSSAPI", password: "x" },
        }),
      ).toThrow(/Kerberos\/GSSAPI/);
      delete process.env.CF_LDAP_ACTION_SASL;
      await expect(
        executor.executeActionWithConnector(
          {
            id: "add",
            type: "http",
            title: "Add person",
            connector: "ldap-sasl-write",
            config: { operation: "add", dn: "uid={{values.uid}},ou=people,dc=example", attributes: { uid: "x" } },
          },
          context,
        ),
      ).rejects.toThrow(/CF_LDAP_ACTION_SASL/);
    } finally {
      db.close();
    }
  });
});

describe("LDAP admin API integration and secret redaction", () => {
  it("validates LDAP configs, redacts/restores bind and TLS secrets and runs lookups with the injected LDAP client", async () => {
    const searchedFilters: string[] = [];
    const factory: LdapClientFactory = () => ({
      async bind() {
        // anonymous/literal bind accepted by the mock
      },
      async search(_baseDN, options) {
        searchedFilters.push(String(options?.filter ?? ""));
        return {
          searchEntries: [{ uid: "ada", displayName: "Ada Lovelace", mail: "ada@example.gov.uk" }],
        };
      },
      async unbind() {},
    });
    const host = createCrownFormsHost({
      databasePath: ":memory:",
      outbox: false,
      retention: false,
      resources: { ldapClientFactory: factory },
    });
    hosts.push(host);
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const login = await fetch(`${baseUrl}/admin/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "LDAP Admin", email: "ldap@example.gov.uk" }),
    });
    const adminCookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
    const config = {
      url: "ldaps://ldap.mock:636",
      bindDn: "cn=svc,dc=example",
      bindPassword: "literal-bind-secret",
      baseDn: "ou=people,dc=example",
      filter: "(&(objectClass=person)(uid={{inputs.uid}}))",
      displayAttribute: "displayName",
      valueAttribute: "uid",
      tls: { key: "inline-private-key-material", passphrase: "secret-passphrase", rejectUnauthorized: true },
    };
    const save = await fetch(`${baseUrl}/admin/api/lookups/ldap-users`, {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "LDAP users", type: "ldap", enabled: true, config }),
    });
    expect(save.status).toBe(200);
    const saveText = await save.text();
    expect(saveText).not.toContain("literal-bind-secret");
    expect(saveText).not.toContain("inline-private-key-material");
    expect(saveText).not.toContain("secret-passphrase");
    const savedBody = JSON.parse(saveText) as { source: { config: Record<string, unknown> } };
    expect(savedBody.source.config).toMatchObject({ bindPassword: "***", tls: { key: "***", passphrase: "***" } });
    const rawConfig = host.resources.getLookupSource("ldap-users")!.config;
    expect(rawConfig.bindPassword).toBe("literal-bind-secret");
    expect(rawConfig.tls).toMatchObject({ key: "inline-private-key-material", passphrase: "secret-passphrase" });

    const testLookup = await fetch(`${baseUrl}/admin/api/lookups/ldap-users/test`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ inputs: { uid: "ada*" } }),
    });
    expect(testLookup.status).toBe(200);
    expect(await testLookup.json()).toMatchObject({
      choices: [{ label: "Ada Lovelace", value: "ada" }],
    });
    expect(searchedFilters).toEqual(["(&(objectClass=person)(uid=ada\\2a))"]);

    // Saving the redacted config back preserves the stored secrets.
    const resave = await fetch(`${baseUrl}/admin/api/lookups/ldap-users`, {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        name: "LDAP users",
        type: "ldap",
        enabled: true,
        config: { ...savedBody.source.config, timeoutMs: 4000 },
      }),
    });
    expect(resave.status).toBe(200);
    expect(await resave.text()).not.toContain("literal-bind-secret");
    const resavedConfig = host.resources.getLookupSource("ldap-users")!.config;
    expect(resavedConfig.bindPassword).toBe("literal-bind-secret");
    expect(resavedConfig.tls).toMatchObject({ key: "inline-private-key-material", passphrase: "secret-passphrase" });
    expect(resavedConfig.timeoutMs).toBe(4000);

    const invalid = await fetch(`${baseUrl}/admin/api/lookups/ldap-bad`, {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        name: "Bad LDAP",
        type: "ldap",
        enabled: true,
        config: { url: "ldaps://ldap.mock", baseDn: "dc=example", filter: "(uid=x" },
      }),
    });
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as { error: { code: string } }).error.code).toBe("invalid_config");
  });
});
