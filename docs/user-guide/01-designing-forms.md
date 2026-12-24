# 01 - Designing forms and flows

The admin designer at `/admin/forms` (also reachable as **Services & flows**) is the authoring workspace for forms, flow stages and publishing. It works with the canonical `crownforms/form` model described in [`docs/form-format.md`](../form-format.md).

| Capture | Area of interest |
| --- | --- |
| ![Services & flows](../screenshots/31-host-admin-forms-containers.png) | List of services and groups with status, theme and actions. |
| ![Form editor](../screenshots/32-host-admin-form-designer.png) | Visual tree, property panel and live preview. |
| ![Flow editor](../screenshots/32a-host-admin-flow-editor.png) | Multi-stage canvas (opens first for existing forms). |
| ![Form details](../screenshots/37-host-admin-form-details.png) | Identity, description, confirmation page template and version metadata. |
| ![Confirmation template editor](../screenshots/81-admin-designer-confirmation-template.png) | JSON template editor on the Form details tab (highlighted). |
| ![Importer issues](../screenshots/91-guide-designer-import-contact-form7-issues.png) | Contact Form 7 template imported into the designer with conversion issues preserved in the notice/issues panel and imported fields in the live preview. |

## 1. Finding, importing and creating services

- **Services & flows** lists services and groups (containers). Use the row menu (`...`) for edit, duplicate, move, publish or delete actions, and use the **Collapse navigation** control for a compact rail.
- **Import example** loads a bundled example (including lookup sources when needed). **Import JSON** / **Import** accepts recognised vendor exports and converted `crownforms/form` definitions; choose a sample file or paste JSON. Conversion warnings and unsupported features are listed as issues so you can review them before publishing.
- **New form** creates a draft with a service name (and optional ID). The ID becomes the stable form identifier used in URLs and permissions.
- Supported import formats include **CrownForms JSON** (`crownforms/form`), **Service Designer** forms and process/case bundles, **GOSS iCM XML**, **Jadu** packages/ZIPs, **Power Pages** YAML, **SurveyJS**, **Form.io**, **Typeform**, **Jotform**, **Google Forms API JSON**, **JSON Schema / JSON Forms**, **WPForms**, **Gravity Forms**, **Open Forms**, **Microsoft Forms**, **Ninja Forms**, **Fluent Forms**, **Qualtrics QSF**, **SurveyMonkey**, **Formbricks**, **LimeSurvey `.lss`**, **Tally**, **Fillout**, **Cognito Forms**, **ServiceNow**, **Salesforce Flow/OmniScript**, **FormAssembly**, **Formstack**, **Jira Service Management**, **Dynamics 365 Customer Voice**, **Drupal Webform YAML**, **jQuery formBuilder JSON**, **Formidable Forms JSON**, **Orbeon Forms XForms XML**, **Typebot JSON**, **Contact Form 7 template text**, **HubSpot Forms JSON**, **XLSForm/XForm** (ODK/KoboToolbox JSON, `.xlsx`, XML) and **ODK XForm XML**. The designer import accepts `.json`, `.yml`, `.yaml`, `.xml`, `.xhtml`, `.xlsx` and `.txt`; see [`docs/compatibility.md`](../compatibility.md) and [`docs/form-format.md`](../form-format.md) for field fidelity, warnings and exporter details.

| Import family | Accepted inputs | What maps / what is preserved |
| --- | --- | --- |
| **CrownForms JSON** | `crownforms/form` JSON | Native definitions load directly; conversion issues stored in metadata are shown in the designer. |
| **Service Designer** | Public form trees (`{ root, subforms }`), standalone tree JSON, process/case bundles | Sections, fields, options, conditions/calculations, lookups/actions, confirmation settings, flow stages and process/case automation metadata (`convertAchieveProcess`); unsupported constructs and server-side vendor scripts are preserved with warnings and never executed. |
| **GOSS iCM / Jadu / Power Pages** | GOSS XML, Jadu unpacked package or ZIP, Power Pages ALM YAML/portal map | Fields/sections/choices, handlers, branching/logic where safely translatable, uploads/payment/PDF metadata; reverse export is available for these platforms (subset). |
| **Orbeon Forms / XLSForm / XForm** | Orbeon `.xhtml`/`.xml`, XLSForm `.xlsx`/JSON, ODK XForm XML | XForms metadata/resources/binds/instance/body, repeats, calculated/constraint expressions, XLSForm survey/choices/settings/relevant/constraint/calculation and repeats; unsupported controls preserved with warnings. XLSForm/XForm supports reverse export. |
| **JSON form builders** | SurveyJS, Form.io, Typeform, Jotform, Google Forms API, JSON Schema/JSON Forms, WPForms, Gravity Forms, Open Forms, Microsoft Forms, Ninja Forms, Fluent Forms, Tally, Fillout, Cognito Forms, Formidable Forms, jQuery formBuilder, Typebot, HubSpot Forms | Sections/pages, fields, choices, defaults, validation, repeaters/lookups where mapped, confirmation/notification metadata; vendor JavaScript and unsupported question types are preserved with warnings. **HubSpot Forms** uses `fieldGroups[].fields[]` (or flat `fields[]`), maps groups to sections and displayOrder-sorted options, and preserves validation/calculation/consent/portal metadata in `metadata.extensions.hubspot`. |
| **Survey specialists** | Qualtrics QSF, SurveyMonkey, Formbricks, LimeSurvey `.lss`, Tally, Fillout, Cognito Forms | Pages/blocks/questions, display/skip logic, quotas, randomisation, scoring/NPS and embedded data map into the survey capability pack where supported; unsupported logic is preserved with warnings. |
| **Enterprise / ITSM** | ServiceNow catalog/flow, Salesforce Flow/OmniScript, FormAssembly XML/JSON, Formstack API JSON, Jira Service Management request type/ProForma JSON, Dynamics 365 Customer Voice JSON | Request/flow fields, choices, validation and actions; workflows, approvals, routing and provider-specific metadata are preserved with warnings. |
| **WordPress / CMS and long-tail** | Drupal Webform YAML, Contact Form 7 `.txt` templates, Typebot, jQuery formBuilder, Formidable Forms | No WordPress/PHP code is executed. **Contact Form 7** parses WPCF7 shortcodes (text/email/url/tel/number/range/date/textarea/select/checkbox/radio/acceptance/file/hidden, `*` required, placeholder/limit/readonly/multiple flags, quoted/piped choices, `<label>`/heading fallbacks); quiz, reCAPTCHA, dynamic hidden defaults and unknown shortcodes become issues (unknown shortcodes become unknown fields) and the original template is kept in `metadata.extensions.contactform7`. |
| **Reverse export** | Service Designer, Power Pages, GOSS XML, Jadu packages, XLSForm/XForm | Unsupported constructs are preserved in metadata/root props and reported as export issues; vendor JavaScript is never executed. |

### Reviewing converted forms and issues

Every importer returns conversion issues (`{ severity, code, message, path? }`) and finalises them into `metadata.conversion`; provider-specific details live under `metadata.extensions.<vendor>` (and per-field `extensions`) so nothing is silently dropped. When you import through the designer, a notice reports the format and count of conversion issues ("Imported <file> (<format>). N conversion issues ... were preserved in the export/issue panel"), and the export/publish flow lists the individual warnings/errors. The example below shows a Contact Form 7 template imported as **Report a street problem**: the quiz/reCAPTCHA/unknown shortcodes produced three warnings while the seven supported fields rendered in preview.

| Capture | Area of interest |
| --- | --- |
| ![Importer issues](../screenshots/91-guide-designer-import-contact-form7-issues.png) | Import notice with conversion-issue count (highlighted) and the imported fields rendered in live preview. |

- Review warnings before publishing; fix or remove unsupported fields if needed, then **Publish new version**. Export warnings ask for confirmation; export errors block publishing until resolved.
- **Reverse export** is available for Service Designer trees, Power Pages, GOSS XML, Jadu packages and XLSForm/XForm. Unsupported constructs are preserved in metadata/root props and reported as export issues; vendor JavaScript is never executed.

## 2. Designer tabs

The designer header includes **Preview**, **Import JSON**, **Export tree**, **Undo**/_Redo_/Reset_, **Publish new version**, and tabs:

- **Flow** - stage canvas and inspectors for multi-step services (see section 3).
- **Form editor** - section/field tree, property inspector, conditions and live preview. Selecting a field highlights and scrolls to it in the preview. A structure overlay shows sections/fields over the preview.
- **Form details** - form ID, service name, description, version label/current version, the **Confirmation page template (JSON, optional)** editor, plus the **Survey question bank** and **Survey quotas (including weighted quotas)** panels. Leave the template blank for the GDS default. Invalid JSON or non-object values show a validation message and are not applied. The template supports title, reference label, panel style, messages, body, sections, next steps, safe actions, submitted date and footer - see [02 - Presentation, theming and confirmation](02-presentation-theming-and-confirmation.md#4-confirmation-page-templates). The survey panels let you author reusable questions (with **Add to form**), configure quotas with a per-response weight or weight field, and preserve other survey settings untouched; changes round-trip through the Service Designer tree and publish warnings appear in the issues panel. See [03 - Public forms, payments and offline](03-public-forms-payments-and-offline.md#9-survey-capability-pack).
- **Versions** - published version history, active version, activation and rollback controls.
- **Access & settings** - form access, anonymous completion, assigned group/container, theme and per-service theme placeholder values.
- **Embed** - embed URL, iframe snippet and web-component instructions.

| Capture | Area of interest |
| --- | --- |
| ![Structure overlay](../screenshots/32c-host-admin-designer-structure.png) | Section/field structure overlay on the preview. |
| ![Conditions summary](../screenshots/33-host-admin-designer-conditions.png) | Visible condition expressions for the selected field. |
| ![Condition dialog](../screenshots/34-host-admin-designer-condition-dialog.png) | Guided condition builder dialog. |
| ![Visual expression builder](../screenshots/35-host-admin-designer-visual-builder.png) | Visual builder for Crown Expression formulas. |
| ![Versions tab](../screenshots/37d-host-admin-form-versions.png) | Published versions and activation controls. |
| ![Access & settings tab](../screenshots/37c-host-admin-designer-access.png) | Access, container, theme and placeholder settings. |
| ![Embed tab](../screenshots/37b-host-admin-designer-embed.png) | Embed snippets and configuration. |

## 3. Building flows

A service can be a simple sequence of sections or a flow of stages. The flow model supports:

- **Form stages** pointing at a section, with `next` links and optional routes/actions.
- **Condition stages** with Crown Expression routes.
- **Action / integration stages** (email, HTTP, connector, save, payment or custom host actions).
- **Redirect and confirmation stages**; a confirmation stage may carry actions that run on submit.
- **Parallel stages** with ordered branches (`branches[]` starting at a stage). Branches render on the canvas side by side, validate/collect actions in declared order, and expose branch progress to the authority service; vendor exporters warn if they cannot represent them.

Flow editor workflow:

1. Use the toolbar to add stages, including a **Parallel** stage. Select a stage to edit its title, section, routes and actions.
2. For a parallel stage, add branches, choose each branch's start stage, reorder/edit/remove branches in the branch inspector. Branch steps are reconciled with sections on publish and layout places branches side by side.
3. Use **Preview** to step through the flow. Conditions and routes are Crown Expressions; use the expression editor completions/help rather than vendor JavaScript.
4. **Publish new version** reconciles the converted designer tree with the published definition, preserving original section IDs, custom flow stages and submission configuration (including the confirmation template). The new version becomes active; draft checkpoints and local recovery state are cleared.

Imported Service Designer process/case exports are converted into a flow plus `metadata.extensions.caseAutomation` (queues, priorities, SLA minutes, initial tasks, escalation steps). The converted flow can include parallel branches; the case automation is applied by the host when a submission creates a case. See [04 - Operations, cases and analytics](04-operations-cases-analytics.md#4-cases-tasks-queues-and-slas).

| Capture | Area of interest |
| --- | --- |
| ![Flow step inspector](../screenshots/32e-host-admin-flow-step-editor.png) | Stage title, section and transition inspector. |
| ![Flow action connector](../screenshots/54-host-admin-flow-action-connector.png) | Connector-backed action configuration on a stage. |
| ![Parallel branches](../screenshots/77-admin-flow-editor-parallel-branches.png) | Converted process flow with parallel branch stage and branch inspector. |

## 4. Fields, validation and conditions

The editor supports the common field types: text, textarea, number, date, datetime, time, email, phone, URL, password, range, radio, checkboxes, checkbox, select, ranking, rating, matrix/grid, address, signature, map, rich text, file upload, payment, image, hidden, calculated, static/HTML, heading, divider, group, repeater, lookup, button and preserved unknown types. Field-level options include hint, placeholder, default, required/requiredWhen, readOnly/readOnlyWhen, visibleWhen, validation bounds/messages, options and `allowOther` free-text companion, summary inclusion and layout.

- **Conditions** use Crown Expressions over field keys and functions. The condition dialog offers guided building for common comparisons; the visual builder helps compose expressions; the editor provides field/function/operator completion, signature help and caret diagnostics.
- **Calculated fields** use Crown Expressions, including 67 documented Service Designer functions plus Crown list/string/maths/date helpers and IANA time-zone functions (`formatDateInZone`, `formatTimeInZone`, `timeZoneOffset`).
- **Repeaters/groups** support nested children, min/max items and repeat summaries; values are available under their field keys/paths.
- **Static HTML** content is sanitised before rendering; scripts/event handlers are removed.

## 5. Static and `fx` property authoring

Property controls are static by default. Formula-capable properties use a split control:

- The main **fx** segment switches the property to expression mode and opens the CodeMirror-based Crown Expression editor (highlighted while active).
- The adjacent **X** segment appears only in expression mode and reverts the property to static.
- Expression-only properties (for example a validation condition) use the same highlighted **fx** control without a duplicate static switch.
- Combined controls (Required, Read only, Initially hidden, Include in summary) place the static switch and condition under one control.
- The same pattern covers section validation messages and flow action config fields (email recipients, HTTP path/method, query/payload values, redirect URL/message).

| Capture | Area of interest |
| --- | --- |
| ![Static text property](../screenshots/56-property-static-text.png) | Default static text property. |
| ![Static and fx controls](../screenshots/59-property-static-with-fx.png) | Static value with the fx toggle. |
| ![Expression mode](../screenshots/60-property-fx-expression.png) | Highlighted expression mode. |
| ![Lookup inputs](../screenshots/64-property-lookup-inputs-static-and-fx.png) | Lookup arguments in static or fx mode. |
| ![Flow action fields](../screenshots/65-property-action-static-and-fx.png) | Action config values in static or fx mode. |

Expression editor captures: [field completion](../screenshots/46-expression-field-completion.png), [function completion](../screenshots/47-expression-function-completion.png), [signature help](../screenshots/48-expression-signature-help.png), [caret help](../screenshots/49-expression-caret-help.png), [operator completion](../screenshots/50-expression-operator-completion.png), [field caret help](../screenshots/51-expression-field-caret-help.png).

## 6. Lookups and action connectors in the designer

- **Lookup fields** can target any enabled host lookup source: static rows, SQLite, HTTP JSON, GraphQL, OData, SOAP or LDAP. The lookup editor chooses the source, maps dependencies/inputs (static or `fx` expressions) and runs **Test lookup with current values** through the host's dry-run endpoint.
- **Flow actions** use configured connectors (email/SMTP, HTTP/webhook, submit/integration or LDAP directory) or host-specific actions. Connector actions can be dry-run from **Connectors** to inspect the rendered request/email without sending it.
- Lookup and action inputs use static/fx controls. URL templates, query strings, headers, payload fields, recipients, subjects, bodies and action config values can reference submitted values/reference/form fields; use the host lookup editor's input mapping rather than hard-coding endpoints.
- Authentication, signing, encryption and protocol options are configured once on the **Data sources** or **Connectors** entry, never embedded in the form. Admin responses, dry-run previews and audit metadata redact secrets as `***` (while `env:VAR` references stay visible); saving a redacted config restores stored secrets.

| Capture | Area of interest |
| --- | --- |
| ![Lookup editor](../screenshots/55-host-admin-lookup-editor.png) | Lookup field editor with source selector, input mapping and test results. |
| ![Protocol data sources](../screenshots/88-guide-admin-data-sources-protocols.png) | Data sources page with GraphQL, OData, SOAP and LDAP protocol sources. |
| ![Data source test](../screenshots/52b-host-admin-data-source-test.png) | Dry-run lookup results dialog. |
| ![Auth and protocol connectors](../screenshots/89-guide-admin-connectors-auth-protocols.png) | Connectors page with OAuth2, AWS SigV4, SOAP and LDAP directory connectors. |
| ![SOAP connector preview](../screenshots/90-guide-connector-dry-run-soap-ws.png) | Dry-run preview showing SOAP headers/body with WS-Addressing and a redacted WS-Security password (highlighted preview). |
| ![Connector dry-run](../screenshots/53b-host-admin-connector-dry-run.png) | Generic connector dry-run payload/result dialog. |

### 6.1 Testing lookups and connectors before publishing

1. Open **Data sources** or **Connectors** (`/admin/data-sources`, `/admin/connectors`) and create/edit the resource. Choose the type (`static`, `sqlite`, `http`, `ldap` for lookups; `email`, `http`, `submit`, `ldap` for connectors) and edit the JSON configuration. The editor shows protocol/auth hints and validates configuration on save (invalid JSON, XML envelopes, schemas or protocol options return a clear error).
2. For a lookup, open the row menu and choose **Test data source**, enter input values and choose **Run test**. Results list label/value pairs mapped by `displayField`/`valueField`; protocol errors (GraphQL errors, SOAP faults, LDAP bind errors, OData failures) are surfaced in the dialog.
3. For a connector, choose **Dry-run connector**, edit the sample action JSON/values if needed and choose **Run dry-run**. The preview shows method, URL, redacted headers, auth description and rendered JSON/XML/MTOM body (for SOAP, WS-Addressing and WS-Security fields are shown with Password/Nonce/private keys redacted). Nothing is sent.
4. For OAuth2 authorization-code profiles, use **Connect OAuth2** on the row menu, complete provider consent and return to the admin page. **Status**/row UI shows connected/expired/refresh-token state without exposing tokens; **Disconnect OAuth2** removes the grant.

### 6.2 Protocol and integration recipes

The JSON below can be pasted into the resource editor (or supplied through the admin API). Field references in lookup configs use `{{inputs.field}}`/`{{query.field}}`; SOAP/HTTP action payloads use `{{reference}}`, `{{payload.values.field}}`, `{{values.field}}`, `{{tokens.field}}` and `{{formId}}`. Full key lists and error semantics are in [`docs/host.md`](../host.md).

#### GraphQL lookups and actions

```json
{
  "url": "https://api.example.gov.uk/graphql",
  "displayField": "label",
  "valueField": "id",
  "graphql": {
    "query": "query Search($q: String!) { search(q: $q) { items { id label } } }",
    "operationName": "Search",
    "variables": { "q": "{{inputs.q}}" },
    "responsePath": "search.items",
    "schema": "type Query { search(q: String!): SearchResult! } type SearchResult { items: [Item!]! } type Item { id: ID! label: String! }"
  }
}
```

- **Schema introspection import:** save the HTTP source with its `url` (and headers/auth/OAuth2), then call `POST /admin/api/lookups/<id>/graphql-introspection` (requires `data.manage`). The response `introspection.schema` is SDL you can paste into `graphql.schema`; `operations` lists query/mutation/subscription names, arguments and return types. Queries are validated at save and runtime when a schema is supplied.
- **Transport options:** `method: "GET"` sends query/operationName/variables/extensions as URL parameters for query operations; `persistedQueries` maps SHA-256 hashes (`graphQLQueryHash(query)`) to query text and `persistedQueryHash`/`persistedQueryOnly: true` send only the allow-listed hash; `batch: [{ query?, operationName?, variables?, responsePath? }]` appends operations in one POST JSON array. Action connectors override the connector's query/operationName/variables/method/batch under `action.config`.
- **Subscriptions:** GraphQL-over-SSE subscriptions are consumed in custom host code via `collectGraphQLSubscriptionEvents({ url, query, operationName?, variables?, headers?, auth?, maxEvents?, timeoutMs? })` from `@crownforms/host`; the helper validates a subscription operation, posts with `Accept: text/event-stream`, returns `next` payloads and stops on `complete`. There is no managed background subscription worker.

#### OData lookups, metadata and writes

```json
{
  "url": "https://api.example.gov.uk/odata",
  "displayField": "Name",
  "valueField": "Id",
  "odata": {
    "entitySet": "Customers",
    "query": { "$top": 20, "$orderby": "Name" },
    "filters": [{ "field": "Name", "operator": "eq", "value": "{{inputs.q}}" }],
    "metadataUrl": "https://api.example.gov.uk/odata/$metadata"
  }
}
```

- Supported `filters` operators include equality/comparison and string functions; values are escaped. `followNextLink: true` with `maxPages` follows same-origin next links for paginated results (cached and capped).
- **Metadata discovery:** `POST /admin/api/lookups/<id>/metadata` fetches the XML CSDL `$metadata` (using `metadataUrl` when relative/configured) and returns entity sets, types, keys, properties, navigation properties, actions/functions and warnings.
- **Action writes:** configure `odata` on an `http`/`submit` connector with `method` (`PATCH`/`PUT`/`POST`/`DELETE`), `entitySet`/path, `ifMatch` (ETag token from the lookup or values), payload fields and optional `batch` (atomic `atomicityGroup` or non-atomic `$batch`). Preview shows the resolved URL/method/headers/body including `If-Match`.

#### SOAP lookups and actions

```json
{
  "url": "https://api.example.gov.uk/soap",
  "displayField": "Name",
  "valueField": "Id",
  "soap": {
    "wsdl": "<wsdl:definitions ...>...</wsdl:definitions>",
    "operation": "GetCustomers",
    "responsePath": "Envelope.Body.GetCustomersResponse.GetCustomersResult.Customer",
    "wsAddressing": { "from": "https://forms.example.gov.uk", "replyTo": "https://forms.example.gov.uk/callbacks", "mustUnderstand": true },
    "wsSecurity": {
      "usernameToken": { "username": "svc-forms", "password": "env:SOAP_PASSWORD", "passwordType": "PasswordDigest" },
      "timestamp": true
    }
  }
}
```

- **Envelopes and WSDL:** omit `envelope` and provide `wsdl` + `operation` to generate the envelope and `SOAPAction` from WSDL 1.1 (document/rpc, SOAP 1.1/1.2, inline XSD fields). Or paste an inline `envelope` using `{{inputs.field}}`/`{{query.field}}` (lookups) or `{{reference}}`/`{{payload.values.field}}` (actions). Set `action` and `soapVersion` to override WSDL metadata.
- **MTOM attachments:** add `"mtom": { "enabled": true, "attachments": [{ "contentId": "doc1", "contentType": "application/pdf", "filename": "permit.pdf", "content": "{{payload.values.fileBase64}}" }] }` and reference `cid:doc1@crownforms` with `<xop:Include xmlns:xop="http://www.w3.org/2004/08/xop/include" href="cid:doc1@crownforms"/>` in the envelope. Content accepts base64 or `data:*;base64,...`.
- **WS-Security:** `usernameToken` (`PasswordText` or `PasswordDigest`), `timestamp`, `sign` (XMLDSig over the Body; key/certificate inline, file path or `env:`; RSA-SHA256 default) and `verify` (response signature checked against configured certificate/public key). `encrypt`/`decrypt` support AES-256-CBC/GCM with a shared `symmetricKey` (`base64:`/`hex:`/`env:VAR`/passphrase) or RSA-OAEP/RSA-1.5 `EncryptedKey` (`recipientPublicKey` for encrypt, `privateKey` for decrypt). Credentials support `env:VAR`; signing happens after encryption, and responses are verified before decryption.
- **WS-Addressing:** `wsAddressing: true` or an object with `to`, `action`, `from`, `replyTo` (or `false`), `faultTo`, `relatesTo`, `namespace` (`1.0`/`submission`), `mustUnderstand` and `verifyRelatesTo`. When `verifyRelatesTo: true` the response `wsa:RelatesTo` must match the request `wsa:MessageID`.

#### LDAP lookups, sorting/VLV, SASL and writes

```json
{
  "url": "ldaps://ldap.example.gov.uk",
  "bindDn": "cn=svc-forms,dc=example,dc=gov",
  "bindPassword": "env:LDAP_BIND_PASSWORD",
  "baseDn": "ou=people,dc=example,dc=gov",
  "filter": "(cn=*{{inputs.q}}*)",
  "displayAttribute": "cn",
  "valueAttribute": "uid",
  "paging": { "pageSize": 50, "maxPages": 4 },
  "sort": [{ "attribute": "cn" }]
}
```

- **Paging/sorting/VLV:** `paging` uses RFC 2696 paged results. `sort` adds RFC 2891 server-side sorting (attribute string or objects with `orderingRule`/`reverseOrder`). For a VLV window use sort plus `"vlv": { "offset": 1, "beforeCount": 0, "afterCount": 9, "contentCount": 100 }` (or `"assertionValue": "Smith"`); VLV requires `sort` and cannot be combined with `paging`.
- **SASL:** replace `bindDn`/`bindPassword` with `"sasl": { "mechanism": "PLAIN", "password": "env:LDAP_SASL_PASSWORD" }` (or `EXTERNAL`, `DIGEST-MD5`, `SCRAM-SHA-1`; `EXTERNAL` takes no password). Kerberos/GSSAPI is rejected with a clear message.
- **Write actions:** create an `ldap` connector with the shared connection/SASL config, then configure the flow action with `operation: "add" | "modify" | "delete"`, a `dn` template (e.g. `uid={{values.uid}},ou=people,dc=example,dc=gov`) and either `attributes` (for add) or `changes` (`[{ "operation": "replace", "attribute": "mail", "values": ["{{values.email}}"] }]`). Dry-run preview shows the resolved command without secrets.

#### Auth profiles and secrets

```json
{
  "baseUrl": "https://api.example.gov.uk",
  "auth": { "type": "apiKey", "header": "X-API-Key", "value": "env:API_KEY" }
}
```

- **API key / bearer / basic / mTLS:** `auth.type` is `apiKey` (`header` or `queryParam`, `value`), `bearer` (`token`, optional `prefix`), `basic` (`username`/`password`), `mtls` (`certPem`/`certPath`, `keyPem`/`keyPath`, optional `caPem`/`caPath`, `passphrase`, `rejectUnauthorized`) or `none`. All secrets accept `env:VAR`.
- **OAuth2 authorization code:** `{ "type": "oauth2", "grantType": "authorization_code", "authorizationUrl": "...", "tokenUrl": "...", "clientId": "...", "clientSecret": "env:...", "scope": "...", "responseMode": "form_post", "usePkce": true }`. Use **Connect OAuth2**; PKCE S256 and single-use state are automatic. Client credentials use `grantType: "client_credentials"` (token cached/refreshed on 401). Choose `tokenAuthMethod: "body"` or `"basic"` for the token endpoint.
- **AWS SigV4:** `{ "type": "awsSigV4", "region": "eu-west-2", "service": "s3", "credentialProvider": "chain", "presign": true, "presignExpiresSeconds": 300 }` (or static `accessKeyId`/`secretAccessKey`/`sessionToken` with `env:`). Providers: `env`, `sharedFile`, `ecs`, `imds`, `chain`; `presign: true` sends a presigned URL instead of an Authorization header. Streaming/chunked uploads and SSO/assume-role providers remain open.
- **Where secrets live:** admin responses/audits never return secrets; redaction/restore covers auth secrets, HTTP headers marked secret by preview logic (`authorization`/`token`/`secret`/`password`/`key`), LDAP `bindPassword`/`sasl.password`/`tls.key`/`tls.passphrase` and SOAP `wsSecurity.usernameToken.password`/`sign.privateKey`/`sign.passphrase`. Host OAuth2 token/PKCE encryption uses `oauth2EncryptionKey` / `--oauth2-encryption-key` / `CROWNFORMS_OAUTH2_ENCRYPTION_KEY`.

### 6.3 Verification references for editors and admins

Connector and importer behaviour is covered by unit and Playwright suites; run the relevant ones after changing a source/connector or importer:

```sh
pnpm --filter @crownforms/core exec vitest run test/longtail-importers.test.ts
pnpm --filter @crownforms/host exec vitest run test/graphql.test.ts test/odata.test.ts test/soap.test.ts test/ldap.test.ts test/connector-auth.test.ts test/oauth2.test.ts
pnpm --filter @crownforms/host exec playwright test e2e/graphql.spec.ts e2e/odata.spec.ts e2e/soap.spec.ts e2e/ldap.spec.ts e2e/oauth2.spec.ts e2e/sigv4.spec.ts
```

See [05 - Access, security and deployment](05-access-security-and-deployment.md#4-host-security-controls) for admin-side security/OAuth2/SigV4/SOAP/LDAP details and remaining limitations.

## 7. Drafts, undo/redo and versions

- **Undo/Redo** keeps up to 50 snapshots across flow, form-tree and form-details edits (`Ctrl+Z`, `Ctrl+Shift+Z`, `Ctrl+Y` outside text inputs).
- Unpublished changes autosave after a short debounce to browser `localStorage` and per-user server checkpoints (`designer_drafts`). On reopening, recover the browser or server draft from the notice; **Reset** discards it.
- **Versions** shows published versions and lets you activate an earlier version. Publishing validates and stores an immutable version; public forms keep serving the active version until switched.

## 8. Confirmation page template editor (quick reference)

On **Form details**, paste a JSON object such as:

```json
{
  "title": "Thanks, {{field:name}}",
  "referenceLabel": "Your application reference",
  "panelStyle": "plain",
  "message": "We have your application {{reference}}.",
  "body": "<p>Keep this reference safe.</p>",
  "sections": [
    { "heading": "What you told us", "content": "We will email {{field:email}}." }
  ],
  "nextSteps": ["We will review your application within 5 working days."],
  "nextStepsHeading": "What happens next",
  "actions": [
    { "label": "Read the guidance", "href": "https://example.org/guidance", "appearance": "primary" },
    { "label": "Return to the service list", "action": "backToStart", "appearance": "secondary" }
  ],
  "showSubmittedAt": true,
  "submittedAtLabel": "Submitted at",
  "footer": "Reference {{reference}} ({{year}})"
}
```

Leave the box blank to remove the template and return to the GDS default. Full key/placeholder semantics are in [02 - Presentation, theming and confirmation](02-presentation-theming-and-confirmation.md#4-confirmation-page-templates).
