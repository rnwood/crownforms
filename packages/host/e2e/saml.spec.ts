import forge from "node-forge";
import { expect, test } from "@playwright/test";

function testCertificate(): string {
  const keys = forge.pki.rsa.generateKeyPair(1024);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "02";
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  const attrs = [
    { name: "commonName", value: "idp-ui.example.test" },
    { name: "organizationName", value: "CrownForms UI Test IdP" },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return forge.pki.certificateToPem(cert);
}

test.describe("SAML metadata import admin UI", () => {
  test("creates a SAML provider and imports IdP metadata XML from the identity provider modal", async ({ page }) => {
    const certPem = testCertificate();
    const certBody = certPem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
    const metadataXml = `<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="https://idp-ui.example/metadata">
  <md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certBody}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>
    <md:SingleLogoutService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp-ui.example/slo"/>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp-ui.example/sso"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`;
    const login = await page.request.post("/admin/api/login", {
      data: { displayName: "SAML UI e2e", globalAdmin: true },
    });
    expect(login.ok()).toBeTruthy();
    try {
      await page.goto("/admin/providers", { waitUntil: "networkidle" });
      await expect(page.getByRole("heading", { level: 1, name: "Identity providers" })).toBeVisible();
      await page.getByRole("button", { name: "Add provider" }).click();
      const addDialog = page.getByRole("dialog");
      await expect(addDialog.getByRole("heading", { name: "Add identity provider" })).toBeVisible();
      await addDialog.getByLabel("Provider type").selectOption("saml");
      await addDialog.getByLabel("Label shown on sign-in").fill("SAML UI import");
      await addDialog.getByLabel("Provider ID (optional)").fill("saml-ui-e2e");
      await addDialog.getByRole("button", { name: "Save provider" }).click();
      await expect(addDialog).toHaveCount(0);

      const row = page.getByRole("table", { name: "Identity providers" }).getByRole("row").filter({ hasText: "SAML UI import" });
      await expect(row).toBeVisible();
      await row.getByRole("button", { name: /^Actions for / }).click();
      await page.getByRole("menuitem", { name: "Edit provider" }).click();
      const editDialog = page.getByRole("dialog");
      await expect(editDialog.getByRole("heading", { name: "Edit SAML UI import" })).toBeVisible();
      await editDialog.getByLabel("IdP metadata XML").fill(metadataXml);
      await editDialog.getByRole("button", { name: "Import metadata XML" }).click();
      await expect(editDialog.getByText("Imported IdP metadata for https://idp-ui.example/metadata.")).toBeVisible();
      await expect(editDialog.getByLabel("IdP SSO URL")).toHaveValue("https://idp-ui.example/sso");
      await expect(editDialog.getByLabel("IdP Single Logout URL")).toHaveValue("https://idp-ui.example/slo");
      await expect(editDialog.getByLabel("IdP entity ID")).toHaveValue("https://idp-ui.example/metadata");
      await expect(editDialog.getByLabel("IdP signing certificate (PEM)")).toHaveValue(/BEGIN CERTIFICATE/);
      await editDialog.getByRole("button", { name: "Save provider" }).click();
      await expect(editDialog).toHaveCount(0);
      await expect(row).toContainText("IdP SLO: https://idp-ui.example/slo");

      const providers = await page.request.get("/admin/api/providers");
      expect(providers.ok()).toBeTruthy();
      const body = (await providers.json()) as {
        providers: Array<{ id: string; entryPoint?: string; sloUrl?: string; idpIssuer?: string }>;
      };
      expect(body.providers.find((provider) => provider.id === "saml-ui-e2e")).toMatchObject({
        entryPoint: "https://idp-ui.example/sso",
        sloUrl: "https://idp-ui.example/slo",
        idpIssuer: "https://idp-ui.example/metadata",
      });
    } finally {
      await page.request.delete("/admin/api/providers/saml-ui-e2e");
    }
  });
});
