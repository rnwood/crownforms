import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import forge from "node-forge";
import { SignedXml } from "xml-crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCrownFormsHost, type CrownFormsHost, type CrownFormsHostOptions } from "../src";

const hosts: CrownFormsHost[] = [];

function createHost(overrides: Partial<CrownFormsHostOptions> = {}) {
  const host = createCrownFormsHost({
    databasePath: ":memory:",
    outbox: false,
    retention: false,
    ...overrides,
  });
  hosts.push(host);
  return host;
}

function createIdpMaterial() {
  const keys = forge.pki.rsa.generateKeyPair(1024);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01";
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  const attrs = [
    { name: "commonName", value: "idp.example.test" },
    { name: "organizationName", value: "CrownForms Test IdP" },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return {
    privateKey: forge.pki.privateKeyToPem(keys.privateKey),
    certPem: forge.pki.certificateToPem(cert),
  };
}

interface SamlResponseOptions {
  privateKey: string;
  certPem: string;
  audience: string;
  destination: string;
  issuer?: string;
  now?: Date;
  nameId?: string;
  email?: string;
  displayName?: string;
  roles?: string[];
  signResponseInstead?: boolean;
}

function buildSamlResponseXml(options: SamlResponseOptions): { xml: string; encoded: string } {
  const now = options.now ?? new Date();
  const issueInstant = now.toISOString();
  const notBefore = new Date(now.getTime() - 60_000).toISOString();
  const notOnOrAfter = new Date(now.getTime() + 5 * 60_000).toISOString();
  const issuer = options.issuer ?? "https://idp.example/metadata";
  const nameId = options.nameId ?? "ada@example.gov.uk";
  const email = options.email ?? "ada@example.gov.uk";
  const displayName = options.displayName ?? "Ada Lovelace";
  const roles = options.roles ?? ["caseworker", "admin"];
  const assertionId = `_assert-${crypto.randomUUID()}`;
  const responseId = `_response-${crypto.randomUUID()}`;
  const assertion = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${assertionId}" Version="2.0" IssueInstant="${issueInstant}">
  <saml:Issuer>${issuer}</saml:Issuer>
  <saml:Subject>
    <saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${nameId}</saml:NameID>
    <saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">
      <saml:SubjectConfirmationData NotOnOrAfter="${notOnOrAfter}" Recipient="${options.destination}"/>
    </saml:SubjectConfirmation>
  </saml:Subject>
  <saml:Conditions NotBefore="${notBefore}" NotOnOrAfter="${notOnOrAfter}">
    <saml:AudienceRestriction><saml:Audience>${options.audience}</saml:Audience></saml:AudienceRestriction>
  </saml:Conditions>
  <saml:AuthnStatement AuthnInstant="${issueInstant}" SessionIndex="_session-e2e-1">
    <saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext>
  </saml:AuthnStatement>
  <saml:AttributeStatement>
    <saml:Attribute Name="email"><saml:AttributeValue>${email}</saml:AttributeValue></saml:Attribute>
    <saml:Attribute Name="displayName"><saml:AttributeValue>${displayName}</saml:AttributeValue></saml:Attribute>
    <saml:Attribute Name="roles">${roles.map((role) => `<saml:AttributeValue>${role}</saml:AttributeValue>`).join("")}</saml:Attribute>
  </saml:AttributeStatement>
</saml:Assertion>`;
  const signer = new SignedXml({
    privateKey: options.privateKey,
    publicCert: options.certPem,
    signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
    canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#",
  });
  signer.addReference({
    xpath: "/*[local-name(.)='Assertion']",
    digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
    transforms: [
      "http://www.w3.org/2000/09/xmldsig#enveloped-signature",
      "http://www.w3.org/2001/10/xml-exc-c14n#",
    ],
  });
  signer.computeSignature(assertion, {
    location: { reference: "//*[local-name(.)='Issuer']", action: "after" },
  });
  const signedAssertion = signer.getSignedXml();
  const response = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${responseId}" Version="2.0" IssueInstant="${issueInstant}" Destination="${options.destination}">
  <saml:Issuer>${issuer}</saml:Issuer>
  <samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>
  ${signedAssertion}
</samlp:Response>`;
  return { xml: response, encoded: Buffer.from(response, "utf8").toString("base64") };
}

function buildSignedSamlXml(xml: string, xpath: string, privateKey: string, certPem: string): string {
  const signer = new SignedXml({
    privateKey,
    publicCert: certPem,
    signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
    canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#",
  });
  signer.addReference({
    xpath,
    digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
    transforms: [
      "http://www.w3.org/2000/09/xmldsig#enveloped-signature",
      "http://www.w3.org/2001/10/xml-exc-c14n#",
    ],
  });
  signer.computeSignature(xml, {
    location: { reference: "//*[local-name(.)='Issuer']", action: "after" },
  });
  return signer.getSignedXml();
}

function buildSamlLogoutRequestBase64(options: {
  privateKey: string;
  certPem: string;
  issuer: string;
  destination: string;
  nameId: string;
  id?: string;
}): string {
  const id = options.id ?? `_logout-request-${crypto.randomUUID()}`;
  const xml = `<samlp:LogoutRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}" Version="2.0" IssueInstant="${new Date().toISOString()}" Destination="${options.destination}">
  <saml:Issuer>${options.issuer}</saml:Issuer>
  <saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${options.nameId}</saml:NameID>
</samlp:LogoutRequest>`;
  const signed = buildSignedSamlXml(xml, "/*[local-name(.)='LogoutRequest']", options.privateKey, options.certPem);
  return Buffer.from(signed, "utf8").toString("base64");
}

function buildSamlLogoutResponseBase64(options: {
  privateKey: string;
  certPem: string;
  issuer: string;
  destination: string;
  inResponseTo?: string;
}): string {
  const xml = `<samlp:LogoutResponse xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_logout-response-${crypto.randomUUID()}" Version="2.0" IssueInstant="${new Date().toISOString()}" Destination="${options.destination}"${options.inResponseTo ? ` InResponseTo="${options.inResponseTo}"` : ""}>
  <saml:Issuer>${options.issuer}</saml:Issuer>
  <samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>
</samlp:LogoutResponse>`;
  const signed = buildSignedSamlXml(xml, "/*[local-name(.)='LogoutResponse']", options.privateKey, options.certPem);
  return Buffer.from(signed, "utf8").toString("base64");
}

function samlIdpMetadataXml(options: {
  entityId: string;
  certPem: string;
  ssoUrl?: string;
  postSsoUrl?: string;
  sloUrl?: string;
}): string {
  const certBody = options.certPem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  return `<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="${options.entityId}">
  <md:IDPSSODescriptor WantAuthnRequestsSigned="false" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:KeyDescriptor use="signing">
      <ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certBody}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>
    </md:KeyDescriptor>
    ${options.sloUrl ? `<md:SingleLogoutService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${options.sloUrl}"/>` : ""}
    ${options.postSsoUrl ? `<md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${options.postSsoUrl}"/>` : ""}
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${options.ssoUrl ?? "https://idp.example/sso"}"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`;
}

afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) {
    try {
      await host.close();
    } catch {
      // Ignore cleanup failures after intentional close.
    }
  }
});

describe("SAML 2.0 identity provider", () => {
  it("validates provider configuration, generates AuthnRequest redirects and SP metadata", async () => {
    const idp = createIdpMaterial();
    const host = createHost();
    expect(() =>
      host.auth.upsertProvider({
        id: "saml-idp",
        type: "saml",
        label: "Test SAML IdP",
        enabled: true,
      }),
    ).toThrow(/entryPoint/i);
    expect(() =>
      host.auth.upsertProvider({
        id: "saml-idp",
        type: "saml",
        label: "Test SAML IdP",
        enabled: true,
        entryPoint: "https://idp.example/sso",
      }),
    ).toThrow(/idpCert/i);

    const provider = host.auth.upsertProvider({
      id: "saml-idp",
      type: "saml",
      label: "Test SAML IdP",
      enabled: true,
      entryPoint: "https://idp.example/sso",
      idpCert: idp.certPem,
      idpIssuer: "https://idp.example/metadata",
      sloUrl: "https://idp.example/slo",
      issuer: "https://sp.example/metadata",
      audience: "https://sp.example/metadata",
      roleAttribute: "roles",
    });
    expect(provider.type).toBe("saml");
    expect(provider.enabled).toBe(true);
    expect(provider.idpCert?.trim()).toBe(idp.certPem.trim());

    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const providers = (await (await fetch(`${baseUrl}/auth/providers`)).json()) as {
      providers: Array<{ id: string; type: string }>;
    };
    expect(providers.providers).toEqual(expect.arrayContaining([expect.objectContaining({ id: "saml-idp", type: "saml" })]));

    const login = await fetch(`${baseUrl}/auth/login/saml-idp?returnTo=${encodeURIComponent("/forms/benefits")}`, {
      redirect: "manual",
    });
    expect(login.status).toBe(302);
    const location = login.headers.get("location") ?? "";
    expect(location.startsWith("https://idp.example/sso?")).toBe(true);
    const authorizeUrl = new URL(location);
    expect(authorizeUrl.searchParams.get("SAMLRequest")).toBeTruthy();
    expect(authorizeUrl.searchParams.get("RelayState")).toBeTruthy();

    const metadata = await fetch(`${baseUrl}/auth/saml/saml-idp/metadata`);
    expect(metadata.status).toBe(200);
    expect(metadata.headers.get("content-type")).toContain("application/samlmetadata+xml");
    const xml = await metadata.text();
    expect(xml).toContain("EntityDescriptor");
    expect(xml).toContain("https://sp.example/metadata");
    expect(xml).toContain("AssertionConsumerService");
    expect(xml).toContain("urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST");
    expect(xml).toContain(`${baseUrl}/auth/callback/saml-idp`);
    expect(xml).toContain("SingleLogoutService");
    expect(xml).toContain(`${baseUrl}/auth/saml/saml-idp/slo`);
    expect((await fetch(`${baseUrl}/auth/saml/unknown/metadata`)).status).toBe(404);
  });

  it("imports and refreshes IdP metadata from XML or a metadata URL", async () => {
    const idp = createIdpMaterial();
    const refreshedIdp = createIdpMaterial();
    const metadataXml = samlIdpMetadataXml({
      entityId: "https://idp.example/metadata",
      certPem: idp.certPem,
      ssoUrl: "https://idp.example/sso",
      postSsoUrl: "https://idp.example/sso-post",
      sloUrl: "https://idp.example/slo",
    });
    let payload = metadataXml;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, initWith?: RequestInit) => {
      expect(initWith?.method).toBe("GET");
      return new Response(payload, { status: 200, headers: { "content-type": "application/xml" } });
    });
    const host = createHost({ auth: { fetch: fetchMock as unknown as typeof fetch } });
    host.auth.upsertProvider({ id: "saml-import", type: "saml", label: "Imported SAML", enabled: false });

    const imported = await host.auth.importSamlMetadata("saml-import", { xml: metadataXml });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(imported).toMatchObject({
      id: "saml-import",
      type: "saml",
      entryPoint: "https://idp.example/sso",
      idpIssuer: "https://idp.example/metadata",
      sloUrl: "https://idp.example/slo",
    });
    expect(imported.idpCert).toContain("-----BEGIN CERTIFICATE-----");
    expect(imported.idpCert).toContain("-----END CERTIFICATE-----");

    const fromUrl = await host.auth.importSamlMetadata("saml-import", {
      url: "https://idp.example/metadata.xml",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("https://idp.example/metadata.xml");
    expect(fromUrl.metadataUrl).toBe("https://idp.example/metadata.xml");
    expect(fromUrl.entryPoint).toBe("https://idp.example/sso");

    // Refresh uses the stored metadata URL and updates endpoints/certificate.
    payload = samlIdpMetadataXml({
      entityId: "https://idp2.example/metadata",
      certPem: refreshedIdp.certPem,
      ssoUrl: "https://idp2.example/sso",
      sloUrl: "https://idp2.example/slo",
    });
    const refreshed = await host.auth.importSamlMetadata("saml-import", {});
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(refreshed).toMatchObject({
      entryPoint: "https://idp2.example/sso",
      idpIssuer: "https://idp2.example/metadata",
      sloUrl: "https://idp2.example/slo",
      metadataUrl: "https://idp.example/metadata.xml",
    });
    expect(refreshed.idpCert).toContain(refreshedIdp.certPem.split("\n")[1]!.slice(0, 24));

    await expect(
      host.auth.importSamlMetadata("saml-import", { xml: "<not-a-descriptor/>" }),
    ).rejects.toMatchObject({ code: "invalid_saml_metadata" });
    await expect(
      host.auth.importSamlMetadata("saml-import", { url: "file:///etc/passwd" }),
    ).rejects.toMatchObject({ code: "invalid_metadata_url" });
    fetchMock.mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
    await expect(
      host.auth.importSamlMetadata("saml-import", { url: "https://idp2.example/metadata.xml" }),
    ).rejects.toMatchObject({ code: "metadata_fetch_failed" });
  });

  it("supports SP-initiated and IdP-initiated SAML Single Logout", async () => {
    const idp = createIdpMaterial();
    const sp = createIdpMaterial();
    const host = createHost();
    host.auth.upsertProvider({
      id: "saml-slo",
      type: "saml",
      label: "SAML SLO",
      enabled: true,
      entryPoint: "https://idp.example/sso",
      idpCert: idp.certPem,
      idpIssuer: "https://idp.example/metadata",
      sloUrl: "https://idp.example/slo",
      issuer: "https://sp.example/metadata",
      audience: "https://sp.example/metadata",
      privateKey: sp.privateKey,
      signingCert: sp.certPem,
      wantAssertionsSigned: true,
    });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const destination = `${baseUrl}/auth/callback/saml-slo`;
    const sloDestination = `${baseUrl}/auth/saml/saml-slo/slo`;

    const signIn = async (): Promise<string> => {
      const start = await fetch(`${baseUrl}/auth/login/saml-slo?returnTo=${encodeURIComponent("/forms/benefits")}`, {
        redirect: "manual",
      });
      expect(start.status).toBe(302);
      const relayState = new URL(start.headers.get("location") ?? "").searchParams.get("RelayState") ?? "";
      const samlResponse = buildSamlResponseXml({
        privateKey: idp.privateKey,
        certPem: idp.certPem,
        audience: "https://sp.example/metadata",
        destination,
        nameId: "ada@example.gov.uk",
      });
      const response = await fetch(destination, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ RelayState: relayState, SAMLResponse: samlResponse.encoded }).toString(),
        redirect: "manual",
      });
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/forms/benefits");
      return (response.headers.get("set-cookie") ?? "").split(";")[0]!;
    };

    // SP-initiated logout redirects to the IdP SLO endpoint with a signed LogoutRequest and clears the session.
    const cookie = await signIn();
    const logout = await fetch(`${baseUrl}/auth/logout?returnTo=${encodeURIComponent("/forms/benefits")}`, {
      headers: { cookie },
      redirect: "manual",
    });
    expect(logout.status).toBe(302);
    const logoutLocation = logout.headers.get("location") ?? "";
    expect(logoutLocation.startsWith("https://idp.example/slo?")).toBe(true);
    const logoutUrl = new URL(logoutLocation);
    expect(logoutUrl.searchParams.get("SAMLRequest")).toBeTruthy();
    expect(logoutUrl.searchParams.get("RelayState")).toBeTruthy();
    expect(logoutUrl.searchParams.get("Signature")).toBeTruthy();
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    const sessionAfterLogout = (await (
      await fetch(`${baseUrl}/auth/session`, { headers: { cookie } })
    ).json()) as { authenticated: boolean };
    expect(sessionAfterLogout.authenticated).toBe(false);

    // IdP LogoutResponse over POST completes Single Logout and returns to the stored return path.
    const logoutResponse = buildSamlLogoutResponseBase64({
      privateKey: idp.privateKey,
      certPem: idp.certPem,
      issuer: "https://idp.example/metadata",
      destination: sloDestination,
    });
    const sloResponse = await fetch(sloDestination, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        SAMLResponse: logoutResponse,
        RelayState: logoutUrl.searchParams.get("RelayState") ?? "",
      }).toString(),
      redirect: "manual",
    });
    expect(sloResponse.status).toBe(302);
    expect(sloResponse.headers.get("location")).toBe("/forms/benefits");
    expect(sloResponse.headers.get("set-cookie")).toContain("Max-Age=0");

    // IdP-initiated LogoutRequest (signed POST from the IdP; CSRF exemption) revokes sessions and returns a LogoutResponse.
    const cookie2 = await signIn();
    const logoutRequest = buildSamlLogoutRequestBase64({
      privateKey: idp.privateKey,
      certPem: idp.certPem,
      issuer: "https://idp.example/metadata",
      destination: sloDestination,
      nameId: "ada@example.gov.uk",
    });
    const idpLogout = await fetch(sloDestination, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://idp.example",
        "sec-fetch-site": "cross-site",
      },
      body: new URLSearchParams({
        SAMLRequest: logoutRequest,
        RelayState: "idp-relay-state",
      }).toString(),
      redirect: "manual",
    });
    expect(idpLogout.status).toBe(302);
    const idpLogoutLocation = idpLogout.headers.get("location") ?? "";
    expect(idpLogoutLocation.startsWith("https://idp.example/slo?")).toBe(true);
    const idpLogoutUrl = new URL(idpLogoutLocation);
    expect(idpLogoutUrl.searchParams.get("SAMLResponse")).toBeTruthy();
    expect(idpLogoutUrl.searchParams.get("RelayState")).toBe("idp-relay-state");
    expect(idpLogout.headers.get("set-cookie")).toContain("Max-Age=0");
    const sessionAfterIdpLogout = (await (
      await fetch(`${baseUrl}/auth/session`, { headers: { cookie: cookie2 } })
    ).json()) as { authenticated: boolean };
    expect(sessionAfterIdpLogout.authenticated).toBe(false);

    // Unsigned redirect-binding logout messages are rejected.
    const unsigned = await fetch(`${sloDestination}?SAMLRequest=not-signed`, { redirect: "manual" });
    expect(unsigned.status).toBe(302);
    expect(decodeURIComponent(unsigned.headers.get("location") ?? "")).toContain("must be signed");

    // Tampered POST LogoutRequest signatures fail verification.
    const tamperedXml = Buffer.from(logoutRequest, "base64").toString("utf8").replace("ada@example.gov.uk", "mallory@example.gov.uk");
    const tampered = await fetch(sloDestination, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        SAMLRequest: Buffer.from(tamperedXml, "utf8").toString("base64"),
      }).toString(),
      redirect: "manual",
    });
    expect(tampered.status).toBe(302);
    expect(decodeURIComponent(tampered.headers.get("location") ?? "")).toContain("SAML logout could not be verified");
    expect(host.audit?.list({ action: "auth.saml_logout" }).length).toBe(2);
  });

  it("completes SP-initiated SAML sign-in from a signed assertion, rejects replay and tampering", async () => {
    const idp = createIdpMaterial();
    const host = createHost();
    host.auth.upsertProvider({
      id: "saml-idp",
      type: "saml",
      label: "Test SAML IdP",
      enabled: true,
      entryPoint: "https://idp.example/sso",
      idpCert: idp.certPem,
      idpIssuer: "https://idp.example/metadata",
      issuer: "https://sp.example/metadata",
      audience: "https://sp.example/metadata",
      wantAssertionsSigned: true,
    });
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const destination = `${baseUrl}/auth/callback/saml-idp`;

    const startLogin = async (): Promise<string> => {
      const response = await fetch(`${baseUrl}/auth/login/saml-idp?returnTo=${encodeURIComponent("/forms/benefits")}`, {
        redirect: "manual",
      });
      expect(response.status).toBe(302);
      const url = new URL(response.headers.get("location") ?? "");
      return url.searchParams.get("RelayState") ?? "";
    };

    const state = await startLogin();
    const signed = buildSamlResponseXml({
      privateKey: idp.privateKey,
      certPem: idp.certPem,
      audience: "https://sp.example/metadata",
      destination,
      now: new Date(),
    });
    const postResponse = (relayState: string | undefined, samlResponse: string) =>
      fetch(destination, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          ...(relayState ? { RelayState: relayState } : {}),
          SAMLResponse: samlResponse,
        }).toString(),
        redirect: "manual",
      });

    // Tampered assertion bytes fail signature verification and do not issue a session.
    const tamperedXml = signed.xml.replace("Ada Lovelace", "Mallory Impostor");
    const tampered = await postResponse(state, Buffer.from(tamperedXml, "utf8").toString("base64"));
    expect(tampered.status).toBe(302);
    expect(decodeURIComponent(tampered.headers.get("location") ?? "")).toContain("SAML sign-in could not be verified");
    expect(tampered.headers.get("set-cookie")).toBeNull();

    // Missing RelayState is rejected.
    const noState = await postResponse(undefined, signed.encoded);
    expect(noState.status).toBe(302);
    expect(noState.headers.get("location")).toContain("RelayState");

    // Wrong audience is rejected by the SAML validator.
    const badAudienceState = await startLogin();
    const badAudience = buildSamlResponseXml({
      privateKey: idp.privateKey,
      certPem: idp.certPem,
      audience: "https://other.example/metadata",
      destination,
    });
    const audienceResponse = await postResponse(badAudienceState, badAudience.encoded);
    expect(audienceResponse.headers.get("location")).toContain("/login?error=");
    expect(audienceResponse.headers.get("set-cookie")).toBeNull();

    // A valid signed response creates/signs in the user and redirects to the requested return path.
    const goodState = await startLogin();
    const good = await postResponse(goodState, signed.encoded);
    expect(good.status).toBe(302);
    expect(good.headers.get("location")).toBe("/forms/benefits");
    const sessionCookie = (good.headers.get("set-cookie") ?? "").split(";")[0]!;
    expect(sessionCookie).toMatch(/^crownforms_session=/);
    const sessionInfo = (await (
      await fetch(`${baseUrl}/auth/session`, { headers: { cookie: sessionCookie } })
    ).json()) as { authenticated: boolean; user?: { displayName: string; email?: string; providerId?: string } };
    expect(sessionInfo).toMatchObject({
      authenticated: true,
      user: { displayName: "Ada Lovelace", email: "ada@example.gov.uk", providerId: "saml-idp" },
    });
    const stored = host.auth.listUsersDetailed().find((user) => user.email === "ada@example.gov.uk");
    expect(stored).toMatchObject({
      providerId: "saml-idp",
      providerSubject: "ada@example.gov.uk",
      displayName: "Ada Lovelace",
      providerRoles: ["caseworker", "admin"],
    });

    // Replaying the same RelayState/response is rejected because the login state was consumed.
    const replay = await postResponse(goodState, signed.encoded);
    expect(replay.status).toBe(302);
    expect(replay.headers.get("location")).toContain("/login?error=");
    expect(replay.headers.get("set-cookie")).toBeNull();

    // Presenting the captured assertion with a freshly obtained RelayState is rejected by the
    // durable assertion-ID replay cache (not merely by RelayState consumption).
    const freshReplayState = await startLogin();
    const replayFreshState = await postResponse(freshReplayState, signed.encoded);
    expect(replayFreshState.status).toBe(302);
    expect(decodeURIComponent(replayFreshState.headers.get("location") ?? "")).toContain("already been received");
    expect(replayFreshState.headers.get("set-cookie")).toBeNull();

    // A fresh response can sign in again and updates claims.
    const secondState = await startLogin();
    const second = buildSamlResponseXml({
      privateKey: idp.privateKey,
      certPem: idp.certPem,
      audience: "https://sp.example/metadata",
      destination,
      displayName: "Ada Byron",
      roles: ["auditor"],
    });
    const secondGood = await postResponse(secondState, second.encoded);
    expect(secondGood.status).toBe(302);
    expect(secondGood.headers.get("location")).toBe("/forms/benefits");
    const updated = host.auth.listUsersDetailed().find((user) => user.email === "ada@example.gov.uk");
    expect(updated).toMatchObject({ displayName: "Ada Byron", providerRoles: ["auditor"] });
    expect(host.auth.listUsersDetailed().filter((user) => user.email === "ada@example.gov.uk")).toHaveLength(1);
  });

  it("persists SAML assertion replay protection across host restarts", async () => {
    const idp = createIdpMaterial();
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "crownforms-saml-replay-"));
    const databasePath = path.join(directory, "host.sqlite");
    const configure = (host: CrownFormsHost) =>
      host.auth.upsertProvider({
        id: "saml-idp",
        type: "saml",
        label: "Durable SAML IdP",
        enabled: true,
        entryPoint: "https://idp.example/sso",
        idpCert: idp.certPem,
        idpIssuer: "https://idp.example/metadata",
        issuer: "https://sp.example/metadata",
        audience: "https://sp.example/metadata",
      });
    const request = new Request("https://sp.example/auth/login/saml-idp");
    const callbackUrl = "https://sp.example/auth/callback/saml-idp";
    const signed = buildSamlResponseXml({
      privateKey: idp.privateKey,
      certPem: idp.certPem,
      audience: "https://sp.example/metadata",
      destination: callbackUrl,
    });
    try {
      const first = createHost({ databasePath });
      configure(first);
      const relayState = new URL(await first.auth.startLogin("saml-idp", request, "/after")).searchParams.get("RelayState")!;
      const result = await first.auth.completeLogin("saml-idp", request, { samlResponse: signed.encoded, relayState });
      expect(result.user.email).toBe("ada@example.gov.uk");
      await first.close();

      const second = createHost({ databasePath });
      const freshRelayState = new URL(await second.auth.startLogin("saml-idp", request, "/after")).searchParams.get("RelayState")!;
      await expect(
        second.auth.completeLogin("saml-idp", request, { samlResponse: signed.encoded, relayState: freshRelayState }),
      ).rejects.toMatchObject({ code: "saml_validation_failed" });
      await second.close();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("configures SAML providers through the admin API without exposing private keys", async () => {
    const idp = createIdpMaterial();
    const host = createHost();
    const listening = await host.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${listening.port}`;
    const login = await fetch(`${baseUrl}/admin/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "Ada Admin" }),
    });
    const adminCookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;

    const types = (await (
      await fetch(`${baseUrl}/admin/api/providers`, { headers: { cookie: adminCookie } })
    ).json()) as { types: string[] };
    expect(types.types).toContain("saml");

    const invalid = await fetch(`${baseUrl}/admin/api/providers`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ id: "saml-admin", type: "saml", label: "SAML Admin", enabled: true }),
    });
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as { error: { code: string } }).error.code).toBe("provider_incomplete");

    const created = await fetch(`${baseUrl}/admin/api/providers`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        id: "saml-admin",
        type: "saml",
        label: "SAML Admin",
        enabled: true,
        entryPoint: "https://idp.example/sso",
        issuer: "https://sp.example/metadata",
        idpCert: idp.certPem,
        idpIssuer: "https://idp.example/metadata",
        audience: "https://sp.example/metadata",
        privateKey: idp.privateKey,
        decryptionPvk: idp.privateKey,
        wantAssertionsSigned: true,
        wantAuthnResponseSigned: false,
        roleAttribute: "roles",
        emailAttribute: "email",
        displayNameAttribute: "displayName",
      }),
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as {
      provider: Record<string, unknown> & { id: string; type: string; privateKeySet: boolean; decryptionPvkSet: boolean };
    };
    expect(body.provider).toMatchObject({
      id: "saml-admin",
      type: "saml",
      enabled: true,
      entryPoint: "https://idp.example/sso",
      privateKeySet: true,
      decryptionPvkSet: true,
      roleAttribute: "roles",
    });
    expect(body.provider.privateKey).toBeUndefined();
    expect(body.provider.decryptionPvk).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("PRIVATE KEY");

    const list = await fetch(`${baseUrl}/admin/api/providers`, { headers: { cookie: adminCookie } });
    const listBody = await list.text();
    expect(listBody).not.toContain("PRIVATE KEY");
    const listed = JSON.parse(listBody) as { providers: Array<{ id: string; privateKeySet?: boolean }> };
    expect(listed.providers.find((provider) => provider.id === "saml-admin")).toMatchObject({ privateKeySet: true });

    const importedMetadata = await fetch(`${baseUrl}/admin/api/providers/saml-admin/saml/metadata`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        xml: samlIdpMetadataXml({
          entityId: "https://idp2.example/metadata",
          certPem: idp.certPem,
          ssoUrl: "https://idp2.example/sso",
          sloUrl: "https://idp2.example/slo",
        }),
      }),
    });
    expect(importedMetadata.status).toBe(200);
    const imported = (await importedMetadata.json()) as {
      provider: { entryPoint: string; sloUrl: string; idpIssuer: string; privateKeySet: boolean; privateKey?: string };
    };
    expect(imported.provider).toMatchObject({
      entryPoint: "https://idp2.example/sso",
      sloUrl: "https://idp2.example/slo",
      idpIssuer: "https://idp2.example/metadata",
      privateKeySet: true,
    });
    expect(imported.provider.privateKey).toBeUndefined();
    const missingImport = await fetch(`${baseUrl}/admin/api/providers/missing/saml/metadata`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ xml: "<EntityDescriptor/>" }),
    });
    expect(missingImport.status).toBe(404);
  });
});
