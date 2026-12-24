import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { createCrownFormsHost } from "../dist/index.js";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(APP_DIR, "../..");
const OUT_DIR = path.join(ROOT, "docs", "screenshots");
await fs.mkdir(OUT_DIR, { recursive: true });
const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "crownforms-guide-shots-"));

const host = createCrownFormsHost({
  databasePath: path.join(tempDir, "host.sqlite"),
  outbox: false,
  retention: false,
  webhooks: { autoStart: false, allowPrivate: true },
  scheduledExports: { autoStart: false, directory: path.join(tempDir, "exports") },
  mfa: { issuer: "Acme Council" },
});
host.auth.addGrant({
  scopeType: "global",
  scopeId: "global",
  subjectType: "team",
  subjectId: "anonymous",
  permission: "forms.complete",
});

const guideForm = {
  format: "crownforms/form",
  version: "1.0",
  id: "guide-demo",
  name: "guide-demo",
  title: "Street works permit",
  description: "Demo service for the CrownForms user guide screenshots.",
  sections: [
    {
      id: "details",
      title: "Your details",
      fields: [
        { key: "name", type: "text", label: "Full name", required: true, autocomplete: "name" },
        { key: "email", type: "email", label: "Email address", required: true, autocomplete: "email" },
        {
          key: "location",
          type: "map",
          label: "Pin the works location",
          hint: "Use the map buttons or enter coordinates if you know them.",
          map: { center: { lat: 51.5074, lng: -0.1278 }, zoom: 12, height: 210 },
        },
        {
          key: "description",
          type: "richText",
          label: "Describe the works",
          hint: "Use the toolbar to add emphasis, lists or links.",
          richText: { editor: "wysiwyg", toolbar: ["bold", "italic", "underline", "bulletList", "link"] },
        },
      ],
    },
  ],
  flow: {
    start: "step-details",
    stages: [
      { id: "step-details", title: "Your details", type: "form", sectionId: "details", next: "done" },
      { id: "done", title: "Done", type: "confirmation" },
    ],
  },
  submission: {
    message: "We received your permit request {{0}}.",
    confirmationPage: {
      title: "Thanks, {{field:name}}",
      referenceLabel: "Your permit reference",
      panelStyle: "plain",
      message: "We have your application {{reference}} and will email {{field:email}}.",
      body: "<p>Keep this reference safe. You can use it when contacting the street works team.</p>",
      sections: [
        {
          heading: "What you told us",
          content: "Works location: {{field:location}}. Description: {{field:description}}.",
        },
      ],
      nextSteps: ["We will check your details.", "A permit officer will contact you within 5 working days."],
      nextStepsHeading: "What happens next",
      actions: [
        { label: "Read the permit guidance", href: "https://example.org/street-works-guidance", appearance: "primary" },
        { label: "Return to the service list", action: "backToStart", appearance: "secondary" },
      ],
      showSubmittedAt: true,
      submittedAtLabel: "Submitted at",
      footer: "Street works team - reference {{reference}} ({{year}})",
    },
  },
};

const guideConfirmationForm = {
  ...guideForm,
  id: "guide-confirm",
  name: "guide-confirm",
  title: "Street works permit",
  sections: [
    {
      id: "details",
      title: "Your details",
      fields: [
        { key: "name", type: "text", label: "Full name", required: true, autocomplete: "name" },
        { key: "email", type: "email", label: "Email address", required: true, autocomplete: "email" },
      ],
    },
  ],
  submission: {
    ...guideForm.submission,
    confirmationPage: {
      ...guideForm.submission.confirmationPage,
      sections: [
        {
          heading: "What you told us",
          content: "We will contact you at {{field:email}}.",
        },
      ],
    },
  },
};

const guideSurveyForm = {
  format: "crownforms/form",
  version: "1.0",
  id: "guide-survey",
  name: "guide-survey",
  title: "Resident survey",
  description: "Survey authoring demo for the CrownForms user guide screenshots.",
  sections: [
    {
      id: "questions",
      title: "Questions",
      fields: [
        {
          key: "service",
          type: "radio",
          label: "Service",
          options: [
            { label: "Bins", value: "bins" },
            { label: "Roads", value: "roads" },
          ],
        },
        { key: "households", type: "number", label: "Households" },
        { key: "age", type: "number", label: "Age" },
        { key: "comment", type: "textarea", label: "Comment" },
      ],
    },
  ],
  metadata: {
    extensions: {
      survey: {
        quotas: [
          {
            id: "households",
            label: "Household capacity",
            fieldKey: "service",
            operator: "equals",
            value: "bins",
            limit: 100,
            weightField: "households",
            message: "Household quota is full.",
          },
          {
            id: "working-age",
            label: "Working-age capacity",
            fieldKey: "age",
            operator: "between",
            value: ["18", "65"],
            limit: 250,
            message: "Working-age quota is full.",
          },
        ],
      },
    },
  },
};

await host.publishForm(guideForm, { version: "v1" });
await host.publishForm(guideConfirmationForm, { version: "v1" });
await host.publishForm(guideSurveyForm, { version: "v1" });
const listening = await host.listen(0, "127.0.0.1");
const baseUrl = `http://127.0.0.1:${listening.port}`;
const browser = await chromium.launch();

async function capture(page, name, options = {}) {
  const file = path.join(OUT_DIR, name);
  await page.screenshot({ path: file, ...options });
  console.log("captured", path.relative(ROOT, file));
}

async function adminLogin(page) {
  await page.goto(`${baseUrl}/admin`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { level: 1, name: "Sign in" }).waitFor();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Overview" }).waitFor();
}

try {
  const adminContext = await browser.newContext({ viewport: { width: 1600, height: 1100 }, locale: "en-GB" });
  const admin = await adminContext.newPage();
  await adminLogin(admin);

  const seeded = await admin.evaluate(async () => {
    const post = async (url, method, body) => {
      const response = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: response.status === 200 || response.status === 201 ? await response.json() : await response.text() };
    };
    const put = async (url, body) => {
      const response = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: response.status === 200 || response.status === 201 ? await response.json() : await response.text() };
    };
    const theme = await post("/admin/api/themes", "POST", {
      name: "Acme Council white label",
      description: "Non-GDS white-label theme with token-driven shell and custom confirmation",
      tokens: {
        colors: {
          brand: "#0f766e",
          brandDark: "#115e59",
          buttonBackground: "#0f766e",
          headerBackground: "#0f172a",
          headerText: "#ffffff",
          footerBackground: "#f1f5f9",
        },
        appearance: { headerStyle: "plain", rendererStyle: "white-label", showPhaseBanner: false },
      },
      text: {
        organisationName: "Acme Council",
        serviceName: "{{serviceName}} - Acme Council",
        footerText: "Acme digital services",
      },
    });
    const themeId = theme.body?.theme?.id;
    if (themeId) {
      await post(`/admin/api/forms/guide-demo/access`, "PATCH", { themeId, themePlaceholders: {} });
      await post(`/admin/api/forms/guide-confirm/access`, "PATCH", { themeId, themePlaceholders: {} });
    }
    await post("/admin/api/pii/policies/%2A", "PUT", {
      rules: [
        { field: "email", strategy: "mask", visibleChars: 2 },
        { field: "name", strategy: "redact" },
      ],
      scanPatterns: ["email", "phone"],
      redactExports: true,
      defaultStrategy: "redact",
    });
    const lookupSeeds = {
      "guide-graphql": {
        name: "Guide GraphQL directory",
        type: "http",
        enabled: true,
        config: {
          url: "https://api.example.gov.uk/graphql",
          displayField: "label",
          valueField: "id",
          graphql: {
            query: "query Search($q: String!) { search(q: $q) { items { id label } } }",
            operationName: "Search",
            variables: { q: "{{inputs.q}}" },
            responsePath: "search.items",
            schema: "type Query { search(q: String!): SearchResult! } type SearchResult { items: [Item!]! } type Item { id: ID! label: String! }",
          },
        },
      },
      "guide-odata": {
        name: "Guide OData customers",
        type: "http",
        enabled: true,
        config: {
          url: "https://api.example.gov.uk/odata",
          displayField: "Name",
          valueField: "Id",
          odata: {
            entitySet: "Customers",
            query: { $top: 20, $orderby: "Name" },
            filters: [{ field: "Name", operator: "eq", value: "{{inputs.q}}" }],
            metadataUrl: "https://api.example.gov.uk/odata/$metadata",
          },
        },
      },
      "guide-soap": {
        name: "Guide SOAP customer service",
        type: "http",
        enabled: true,
        config: {
          url: "https://api.example.gov.uk/soap",
          displayField: "Name",
          valueField: "Id",
          soap: {
            envelope: '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><GetCustomers xmlns="urn:demo"><Name>{{inputs.q}}</Name></GetCustomers></soap:Body></soap:Envelope>',
            action: "urn:demo/GetCustomers",
            responsePath: "Envelope.Body.GetCustomersResponse.GetCustomersResult.Customer",
            wsAddressing: { from: "https://forms.example.gov.uk", replyTo: false },
            wsSecurity: {
              usernameToken: { username: "svc-forms", password: "guide-soap-ws-secret", passwordType: "PasswordText" },
              timestamp: true,
            },
          },
        },
      },
      "guide-ldap": {
        name: "Guide LDAP people directory",
        type: "ldap",
        enabled: true,
        config: {
          url: "ldaps://ldap.example.gov.uk",
          bindDn: "cn=svc-forms,dc=example,dc=gov",
          bindPassword: "guide-ldap-bind-secret",
          baseDn: "ou=people,dc=example,dc=gov",
          filter: "(cn=*{{inputs.q}}*)",
          displayAttribute: "cn",
          valueAttribute: "uid",
          paging: { pageSize: 50, maxPages: 4 },
          sort: [{ attribute: "cn" }],
        },
      },
    };
    for (const [id, body] of Object.entries(lookupSeeds)) await put(`/admin/api/lookups/${id}`, body);
    const connectorSeeds = {
      "guide-soap-submit": {
        name: "Guide SOAP submit",
        type: "submit",
        enabled: true,
        config: {
          baseUrl: "https://api.example.gov.uk/soap",
          soap: {
            envelope: '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><CreateCase xmlns="urn:demo"><Reference>{{reference}}</Reference><Name>{{payload.values.fullName}}</Name></CreateCase></soap:Body></soap:Envelope>',
            action: "urn:demo/CreateCase",
            soapVersion: "1.2",
            responsePath: "Body.CreateCaseResponse.CreateCaseResult",
            wsAddressing: {
              from: "https://forms.example.gov.uk",
              replyTo: "https://forms.example.gov.uk/callbacks",
              mustUnderstand: true,
            },
            wsSecurity: {
              usernameToken: { username: "svc-forms", password: "guide-soap-submit-secret", passwordType: "PasswordText" },
              timestamp: true,
            },
          },
        },
      },
      "guide-oauth2": {
        name: "Guide OAuth2 case API",
        type: "http",
        enabled: true,
        config: {
          baseUrl: "https://api.example.gov.uk/cases",
          auth: {
            type: "oauth2",
            grantType: "authorization_code",
            responseMode: "form_post",
            authorizationUrl: "https://auth.example.gov.uk/authorize",
            tokenUrl: "https://auth.example.gov.uk/token",
            clientId: "crownforms-guide",
            clientSecret: "guide-oauth-client-secret",
            scope: "cases.write",
          },
        },
      },
      "guide-aws": {
        name: "Guide S3 evidence bucket",
        type: "http",
        enabled: true,
        config: {
          baseUrl: "https://evidence-bucket.s3.eu-west-2.amazonaws.com",
          auth: {
            type: "awsSigV4",
            credentialProvider: "chain",
            region: "eu-west-2",
            service: "s3",
            presign: true,
            presignExpiresSeconds: 300,
          },
        },
      },
      "guide-ldap-write": {
        name: "Guide LDAP directory write",
        type: "ldap",
        enabled: true,
        config: {
          url: "ldaps://ldap.example.gov.uk",
          sasl: { mechanism: "PLAIN", password: "guide-ldap-sasl-secret" },
          timeoutMs: 4000,
        },
      },
    };
    for (const [id, body] of Object.entries(connectorSeeds)) await put(`/admin/api/connectors/${id}`, body);
    return { themeId, theme: theme.status };
  });
  console.log("seeded", seeded);

  // Admin Themes: edit the white-label theme and focus the Renderer style selector.
  await admin.goto(`${baseUrl}/admin/themes`, { waitUntil: "domcontentloaded" });
  await admin.getByRole("heading", { level: 1, name: "Themes" }).waitFor();
  const acmeCard = admin.locator("[class*='themeCard']").filter({ hasText: "Acme Council white label" }).first();
  const editButton = (await acmeCard.count()) > 0 ? acmeCard.getByRole("button", { name: "Edit" }) : admin.getByRole("button", { name: "Edit" }).first();
  await editButton.click();
  const themeDialog = admin.getByRole("dialog");
  const rendererSelect = themeDialog.locator("select").filter({ has: admin.locator('option[value="white-label"]') }).first();
  await rendererSelect.waitFor();
  await rendererSelect.scrollIntoViewIfNeeded();
  await admin.waitForTimeout(300);
  await capture(admin, "80-admin-themes-white-label-renderer.png");
  await themeDialog.getByRole("button", { name: "Close dialog" }).click();
  await admin.waitForTimeout(200);

  // Designer details tab: confirmation page JSON template editor.
  await admin.goto(`${baseUrl}/admin/designer?form=guide-demo`, { waitUntil: "domcontentloaded" });
  await admin.getByRole("tab", { name: /Details/i }).click();
  const confirmationBox = admin.locator("#cf-designer-confirmation-page");
  await confirmationBox.waitFor();
  await confirmationBox.scrollIntoViewIfNeeded();
  await admin.waitForTimeout(350);
  await capture(admin, "81-admin-designer-confirmation-template.png");

  // Designer details tab: survey question bank + quota authoring with grouped operators.
  await admin.goto(`${baseUrl}/admin/designer?form=guide-survey`, { waitUntil: "domcontentloaded" });
  await admin.getByRole("tab", { name: /Details/i }).click();
  const surveyEditor = admin.getByTestId("admin-survey-editor");
  await surveyEditor.waitFor();
  await surveyEditor.getByRole("button", { name: "Add quota" }).scrollIntoViewIfNeeded();
  await surveyEditor.getByRole("button", { name: "Add quota" }).click();
  await admin.getByLabel("Quota ID").fill("pothole-comments");
  await admin.getByLabel("Quota label").fill("Pothole comments");
  await admin.getByLabel("Quota limit").fill("25");
  await admin.getByLabel("Quota field").selectOption("comment");
  await admin.getByLabel("Quota operator").selectOption("contains");
  await admin.getByLabel("Quota value").fill("pothole");
  const quotaEditor = admin.locator('[aria-label="New quota"]');
  await quotaEditor.scrollIntoViewIfNeeded();
  await admin.waitForTimeout(350);
  const quotaBox = await quotaEditor.boundingBox();
  if (quotaBox) {
    console.log(
      "survey quota editor highlight",
      JSON.stringify({
        x: Number(((quotaBox.x / 1600) * 100).toFixed(1)),
        y: Number(((quotaBox.y / 1100) * 100).toFixed(1)),
        w: Number(((quotaBox.width / 1600) * 100).toFixed(1)),
        h: Number(((quotaBox.height / 1100) * 100).toFixed(1)),
      }),
    );
  }
  await capture(admin, "87-admin-designer-survey-quotas.png");

  // Protocol data sources catalogue (GraphQL, OData, SOAP, LDAP) for integration recipes.
  await admin.goto(`${baseUrl}/admin/data-sources`, { waitUntil: "domcontentloaded" });
  await admin.getByRole("heading", { level: 1, name: "Data sources" }).waitFor();
  await admin.waitForTimeout(350);
  await capture(admin, "88-guide-admin-data-sources-protocols.png");

  // Connector catalogue and SOAP dry-run preview showing WS-Addressing and redacted WS-Security.
  await admin.goto(`${baseUrl}/admin/connectors`, { waitUntil: "domcontentloaded" });
  await admin.getByRole("heading", { level: 1, name: "Connectors" }).waitFor();
  await admin.waitForTimeout(350);
  await capture(admin, "89-guide-admin-connectors-auth-protocols.png");
  await admin.getByRole("button", { name: "Actions for Guide SOAP submit" }).click();
  await admin.getByRole("menuitem", { name: "Dry-run connector", exact: true }).click();
  const guideDryRunDialog = admin.getByRole("dialog");
  await guideDryRunDialog.getByRole("heading", { name: "Dry-run Guide SOAP submit" }).waitFor();
  await guideDryRunDialog.getByRole("button", { name: "Run dry-run" }).click();
  const guidePreview = guideDryRunDialog.getByLabel("Dry-run preview");
  await guidePreview.waitFor();
  await admin.waitForTimeout(250);
  const previewBox = await guidePreview.boundingBox();
  if (previewBox) {
    console.log(
      "soap preview highlight",
      JSON.stringify({
        x: Number(((previewBox.x / 1600) * 100).toFixed(1)),
        y: Number(((previewBox.y / 1100) * 100).toFixed(1)),
        w: Number(((previewBox.width / 1600) * 100).toFixed(1)),
        h: Number(((previewBox.height / 1100) * 100).toFixed(1)),
      }),
    );
  }
  await capture(admin, "90-guide-connector-dry-run-soap-ws.png");
  await guideDryRunDialog.getByRole("button", { name: "Close", exact: true }).click();
  await guideDryRunDialog.waitFor({ state: "detached" });

  // Designer vendor import: Contact Form 7 template with preserved issues.
  const cf7File = path.join(tempDir, "street-works-contact-form.txt");
  await fs.writeFile(
    cf7File,
    `<h1>Report a street problem</h1>
<p><label> Your name [text* your-name autocomplete:name] </label></p>
<p><label> Your email [email* your-email] </label></p>
<p><label> Issue type [select* issue-type include_blank "Pothole|pothole" "Street light|light" "Fly tipping"] </label></p>
<p><label> Extra details [textarea details] </label></p>
<p>[checkbox services "Roads" "Lighting" "Waste"]</p>
<p>[acceptance* terms] I accept the privacy notice [/acceptance]</p>
<p>[file photo limit:5mb]</p>
<p>[quiz quiz-1 "What colour is the sky?" "Blue"]</p>
<p>[recaptcha]</p>
<p>[submit "Send report"]</p>`,
    "utf8",
  );
  await admin.goto(`${baseUrl}/admin/designer?new=1`, { waitUntil: "domcontentloaded" });
  await admin.getByRole("heading", { level: 2, name: "Flow editor" }).waitFor();
  await admin.locator('input[type="file"]').setInputFiles(cf7File);
  await admin.getByText(/Imported street-works-contact-form\.txt/).waitFor();
  await admin.getByRole("tab", { name: "Form editor", exact: true }).click();
  await admin.getByRole("button", { name: "Show structure" }).waitFor();
  await admin.waitForTimeout(500);
  await capture(admin, "91-guide-designer-import-contact-form7-issues.png");

  // Maintenance: PII redaction policies + audit export/privacy report.
  await admin.goto(`${baseUrl}/admin/maintenance`, { waitUntil: "domcontentloaded" });
  await admin.getByRole("heading", { level: 1, name: "Maintenance" }).waitFor();
  await admin.getByText("PII redaction policies", { exact: true }).scrollIntoViewIfNeeded();
  await admin.waitForTimeout(400);
  await capture(admin, "84-admin-maintenance-pii-policies.png");

  // Security/MFA admin page.
  await admin.goto(`${baseUrl}/admin/security`, { waitUntil: "domcontentloaded" });
  await admin.waitForTimeout(500);
  await capture(admin, "86-admin-security-mfa.png");

  // Webhook event subscriptions with dead-letter deliveries and bulk actions.
  const subscription = host.eventSubscriptions.createSubscription(
    { name: "Case management webhook", url: "https://example.org/hooks/cases", events: ["*"] },
    new Date().toISOString(),
    "admin",
  );
  const nowIso = new Date().toISOString();
  for (let index = 0; index < 3; index += 1) {
    host.eventSubscriptions.publishEvent("submission.created", { formId: "guide-demo", index }, nowIso);
  }
  const claimed = host.eventSubscriptions.claimDueDeliveries({ limit: 10, now: nowIso, leaseMs: 30_000 });
  for (const delivery of claimed) {
    host.eventSubscriptions.failDelivery(delivery.id, {
      attempts: 5,
      failed: true,
      responseStatus: delivery === claimed[0] ? 503 : 500,
      lastError: delivery === claimed[0] ? "Endpoint unavailable (HTTP 503)." : "Webhook endpoint returned HTTP 500.",
      now: nowIso,
    });
  }
  host.eventSubscriptions.publishEvent("case.updated", { caseId: "CASE-DEMO", status: "in_progress" }, nowIso);
  const delivered = host.eventSubscriptions.claimDueDeliveries({ limit: 10, now: nowIso, leaseMs: 30_000 });
  if (delivered[0]) {
    host.eventSubscriptions.completeDelivery(delivered[0].id, { deliveredAt: nowIso, responseStatus: 200 });
  }
  await admin.goto(`${baseUrl}/admin/events`, { waitUntil: "domcontentloaded" });
  await admin.getByRole("heading", { level: 1, name: "Event subscriptions" }).waitFor();
  await admin.getByRole("button", { name: "Retry all failed" }).scrollIntoViewIfNeeded();
  await admin.waitForTimeout(350);
  await capture(admin, "85-admin-events-dead-letter-bulk.png");

  await adminContext.close();

  // Public white-label journey with the custom confirmation template, map and WYSIWYG fields.
  const publicContext = await browser.newContext({ viewport: { width: 1440, height: 1200 }, locale: "en-GB" });
  const publicPage = await publicContext.newPage();
  await publicPage.goto(`${baseUrl}/forms/guide-demo`, { waitUntil: "domcontentloaded" });
  await publicPage.getByRole("heading", { level: 1, name: "Your details" }).waitFor();
  await publicPage.getByLabel("Full name").fill("Ada Lovelace");
  await publicPage.getByLabel("Email address").fill("ada@example.org");
  const rich = publicPage.locator("[contenteditable='true']").first();
  if (await rich.count()) {
    await rich.click();
    await publicPage.keyboard.type("Resurfacing the footway outside 12 High Street.");
  }
  await publicPage.waitForTimeout(400);
  await capture(publicPage, "83-public-map-rich-text-white-label.png", { fullPage: true });
  await publicContext.close();

  const confirmationContext = await browser.newContext({ viewport: { width: 1440, height: 1100 }, locale: "en-GB" });
  const confirmationPage = await confirmationContext.newPage();
  await confirmationPage.goto(`${baseUrl}/forms/guide-confirm`, { waitUntil: "domcontentloaded" });
  await confirmationPage.getByRole("heading", { level: 1, name: "Your details" }).waitFor();
  await confirmationPage.getByLabel("Full name").fill("Ada Lovelace");
  await confirmationPage.getByLabel("Email address").fill("ada@example.org");
  await confirmationPage.getByRole("button", { name: /Continue/i }).click();
  await confirmationPage.getByRole("heading", { level: 1, name: "Check your answers" }).waitFor();
  await confirmationPage.getByRole("button", { name: /Submit|Send/i }).last().click();
  await confirmationPage.getByRole("heading", { level: 1, name: "Thanks, Ada Lovelace" }).waitFor();
  await confirmationPage.waitForTimeout(450);
  await capture(confirmationPage, "82-public-white-label-custom-confirmation.png", { fullPage: true });
  await confirmationContext.close();
} finally {
  await browser.close();
  await host.close().catch(() => undefined);
  await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
}
