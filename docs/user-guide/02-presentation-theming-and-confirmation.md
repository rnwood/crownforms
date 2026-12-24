# 02 - Presentation, theming and confirmation

CrownForms is GDS-first: the GOV.UK Design System rendering is the default and needs no configuration. On top of that baseline, services and groups can use flexible themes, an optional non-GDS/white-label shell, custom confirmation page templates, accessible map and rich-text inputs, printable summary templates, and localisation/RTL/time-zone settings.

| Capture | Area of interest |
| --- | --- |
| ![Theme renderer style](../screenshots/80-admin-themes-white-label-renderer.png) | Themes editor with the Renderer style selector (highlighted) and placeholder fields. |
| ![White-label confirmation](../screenshots/82-public-white-label-custom-confirmation.png) | White-label shell, custom confirmation panel, case details, actions and footer. |
| ![Map and WYSIWYG](../screenshots/83-public-map-rich-text-white-label.png) | Map picker (top highlight) and WYSIWYG rich-text editor with preview (bottom highlight). |
| ![Confirmation template editor](../screenshots/81-admin-designer-confirmation-template.png) | Designer Form details confirmation template JSON editor (highlighted). |
| ![Submission detail](../screenshots/39-host-admin-submission-detail.png) | Submission detail with Print summary / Download PDF actions. |

## 1. Flexible theming on top of GDS

Open **Themes** (`/admin/themes`). Every theme is validated and merged onto the built-in protected `gds` theme, so any field left empty or invalid falls back to GDS. The built-in `gds` theme cannot be edited or deleted; clone it (or create a new theme) to customise.

Theme sections in the editor:

- **Titles and placeholders** - service/product title template, product name, organisation name, document title template, phase/phase text, service/homepage URLs, skip-link text, footer text/copyright/licence.
- **Branding and layout** - logo URL/alt, favicon, header style (`gds` dark, `plain` light or `hidden`), **Renderer style** (`GDS` or `White label / non-GDS`), fonts, heading font/weight, base size, content max width, corner/button radii.
- **Colours** - brand, brand dark, header background/text, link/hover, focus/focus text, text, muted text, page/input/surface/background, border, button background/text/shadow, success, error, footer background/text.
- **Custom CSS** - validated/sanitised; `@import`, scripts and dangerous constructs are stripped.

### Placeholders

Plain text fields support `{{placeholder}}` values. Built-ins include `{{serviceName}}`, `{{formTitle}}`, `{{formName}}`, `{{groupName}}`, `{{organisationName}}`, `{{phase}}` and `{{year}}`. When assigning a theme you can add or override arbitrary values such as `{{directorate}}` or `{{teamName}}`; those values are available in text fields (for example `{{directorate}} - {{serviceName}}`) and in theme text.

### Assignment and inheritance

- Open a service's **Access & settings** tab to assign a **theme** and service-specific placeholder values.
- Edit a **group/container** to assign a group theme and placeholders.
- Resolution order is **service → group/container → built-in GDS**. A service without its own theme inherits its group's theme and placeholders; a service theme and service placeholders override the group.
- Theme resolution is injected into the public page and embed bootstrap, so `GovUkPage`, `FormRenderer`, `ServerFormRenderer` and `AchieveFormRenderer` all receive the same resolved tokens, CSS, text, `lang`/`dir` and `rendererStyle`.

## 2. Optional white-label / non-GDS renderer

The default renderer style is `gds`; the existing GOV.UK markup and styling are unchanged. To use the optional non-GDS presentation:

1. In **Themes**, edit/create a theme and set **Renderer style** to **White label / non-GDS**. Optionally set **Header style** to `plain` or `hidden`, add a logo/organisation, and choose brand colours.
2. Assign that theme to the service or group.
3. Or, in a custom integration, pass `rendererStyle="white-label"` to `FormRenderer` / `ServerFormRenderer`, or use the exported `WhiteLabelFormRenderer` / `WhiteLabelServerFormRenderer` convenience components.

The white-label shell (`WhiteLabelPage`, exported from `@crownforms/renderer`) renders a neutral header/main/footer driven entirely by theme tokens: organisation/product/service name, optional logo, optional skip link, service navigation and footer links/text. It does **not** render GOV.UK crest/header/phase banner/footer classes. Control styling is provided by token-driven `.cf-wl` CSS (buttons, inputs, error summary/messages, hints, labels, summary lists, radios/checkboxes, panels, actions); `renderThemeCss` always scopes this CSS under `.cf-wl`, so it cannot affect the GDS default. Embedded forms use the compact `cf-wl--embed` shell.

`achievement` note: white-label is a presentation option, not a separate form model. Keep the GDS path for public-sector accessibility expectations unless your organisation has its own tested design system.

## 3. Confirmation page defaults

With no template configured (`submission.confirmationPage` and `metadata.extensions.confirmationPage` absent), the confirmation screen behaves as before:

- A GDS confirmation panel titled **Application complete** with label **Your reference number** and the bold reference.
- The form submission message and/or server result message, deduplicated in display order (form message first in the library renderer; server message first in `ServerFormRenderer`).
- On server-authoritative journeys, host case details when present: *Your case reference is …* and a **Track your case** link (only when `caseStatusUrl` is a relative `/` path or `http(s)://` URL).

`resolveConfirmationPage` in `@crownforms/core` resolves these defaults and returns a `ResolvedConfirmationPage` consumed by the shared `ConfirmationPage` component in both renderers.

## 4. Confirmation page templates

Configure `submission.confirmationPage` (or `metadata.extensions.confirmationPage`, and the designer's Form details JSON editor). The template is preserved in the public authoritative definition and in Service Designer export/import (`crownFormsConfirmationPage` root prop).

| Key | Type / values | Purpose |
| --- | --- | --- |
| `title` | string | Heading. Default `Application complete`. |
| `referenceLabel` | string | Reference caption. Default `Your reference number`. |
| `showReference` | boolean (default `true`) | Hide the reference block. |
| `panelStyle` | `confirmation` (default) \| `plain` \| `none` | GDS coloured panel, neutral panel, or heading only. |
| `message` | string | Template message shown before form/server messages; placeholders supported. |
| `body` | string (safe HTML or plain text) | Content below the panel/reference/messages. Sanitised HTML is allowed. |
| `sections[]` | `{ heading?, content?, items? }[]` | Additional detail sections with safe HTML content and/or bullet items. Empty sections are dropped. |
| `nextSteps[]`, `nextStepsHeading` | string[], string | Bulleted next steps; heading defaults to `What happens next`. |
| `actions[]` | `{ label, href?, action?, appearance? }[]` | Links/buttons. `action` is `link` (default) or `backToStart`; `appearance` is `primary`, `secondary` or `link`. |
| `showSubmittedAt`, `submittedAtLabel` | boolean, string | Show submission timestamp (default label `Submitted`). |
| `showCaseDetails` | boolean (default `true`) | Show host case reference and Track your case link when present. |
| `footer` | string | Closing text under the actions. |

### Placeholders

| Placeholder | Resolves to |
| --- | --- |
| `{{0}}`, `{{reference}}`, `#HIDDENUNQFORMREFNO#` | Submission reference |
| `{{1}}`, `{{formTitle}}` | Form/service title |
| `{{5}}`, `{{date}}` | Submission date (`YYYY-MM-DD` host/UTC timestamp) |
| `{{year}}` | Submission year |
| `{{submittedAt}}` | Submission timestamp |
| `{{caseReference}}`, `{{caseStatus}}`, `{{caseStatusUrl}}` | Host case fields when present |
| `{{field:key}}` or `{{fields.key}}` | Submitted visible value for field `key` (booleans become Yes/No, arrays are joined) |

`{{field:key}}` uses values the applicant can see: in the library renderer these come from the engine's resolved values; in `ServerFormRenderer` the authority deliberately returns no values on the success view, so the renderer retains the last visible (check-answer) values for placeholder interpolation without exposing hidden fields.

### Safety rules

- Link actions and `href` values are accepted only for relative single-slash `/…`, `http://`, `https://`, `#…` and `mailto:` URLs. Protocol-relative `//…`, `javascript:`, `data:` and other schemes are dropped (`isSafeConfirmationHref`).
- `body`, section content and messages containing HTML are rendered through the sanitising HTML sanitiser; scripts and event handlers are removed. Plain text is rendered as paragraphs.
- Arrays are capped defensively (sections/actions/items) and empty values are omitted; the resolver never throws on malformed template JSON.

### Server vs library message ordering

- `FormRenderer` resolves template/form message first, then any result message (`messagePriority: "form"`, the default).
- `ServerFormRenderer` uses `messagePriority: "context"` so the server/result message appears before the form message (preserving previous server confirmation behaviour), with duplicates removed.
- `submittedAt` is included in authoritative confirmation responses so `showSubmittedAt` and `{{year}}` work on server journeys.

The designer editor example and a full JSON sample are in [01 - Designing forms and flows](01-designing-forms.md#8-confirmation-page-template-editor-quick-reference).

## 5. Accessible map fields

Set a field's type to `map` (designer/JSON or converted from supported vendor map fields). The native `MapFieldControl` provides:

- A keyboard-operable and pointer-operable coordinate picker with a visible marker, arrow-key movement (Shift for larger steps, Home to reset) and live status/region text.
- Coordinate input (`latitude, longitude`) always available as a fallback, plus "Use my location" where the browser supports geolocation.
- Optional address/postcode search when the host supplies a `geocode` adapter (`FormRendererProps.geocode` / `ServerFormRendererProps.geocode`). Without an adapter the search field is not offered and the coordinate picker remains fully usable; missing/empty/error adapter results fall back gracefully.
- Configurable `field.map` (`center`, `zoom`, `height`, `step`, geocode label); authoritative views include the map config.

## 6. WYSIWYG rich text

Rich-text fields default to an accessible plain textarea. Set `field.richText = { editor: "wysiwyg", toolbar?, maxLength?, sanitize? }` to enable `RichTextControl`:

- Accessible formatting toolbar (bold, italic, underline, bullet/numbered lists, link and others as configured) over a `contentEditable` surface.
- Sanitised HTML value (scripts/handlers stripped) with live safe preview.
- Plain-text paste, max-length enforcement/hint and read-only support.
- The mobile/non-JS fallback remains a labelled control, and the entered value is included in check answers/submission payloads as HTML text.

## 7. Printable PDF and HTML summary templates

Summary templates are configured under `metadata.extensions.pdfSummary` (also `documents.summaryPdf`). The core helpers `buildCrownPdfSummary`, `buildSubmissionSummaryHtml` and `getPdfSummaryTemplate` support:

- Title, subtitle/intro and footer text with placeholders.
- Ordered and formatted fields, exclusions, sections/grouping.
- Date, yes/no, map and HTML formats; evidence-hash option.
- Escaped printable HTML with `@media print` styles.

Example `metadata.extensions.pdfSummary` template (also shown as an editor example in [01 - Designing forms and flows](01-designing-forms.md#8-confirmation-page-template-editor-quick-reference)):

```json
{
  "title": "{{formTitle}} summary for {{field:fullName}}",
  "subtitle": "Reference {{reference}}",
  "intro": "Submitted {{submittedAt}}",
  "dateFormat": "uk",
  "fields": [
    { "key": "fullName", "label": "Applicant" },
    { "key": "dob", "format": "date" },
    { "key": "location", "format": "map" },
    { "key": "notes", "format": "html" }
  ],
  "excludeFields": ["internalNotes"],
  "footer": "Custom footer {{year}} ({{payloadHash}})"
}
```

Templates support `title`, `subtitle`, `intro`, `footer`, `showFormTitle`, `includeReference`, `includeSubmittedAt`, `includeEvidenceHash`, `dateFormat`, `fields`, `excludeFields`, `sections`, `groupBySection`, `includeBlank` and `stripHtml`; placeholders include `{{formTitle}}`, `{{reference}}`, `{{submittedAt}}`, `{{date}}`, `{{year}}`, `{{payloadHash}}` and `{{field:key}}`. Rich-text/HTML is converted to safe plain text in PDF/print output; configured field rules/exclusions are applied before visible values.

From **Submissions**, open a submission and use **Print summary** (`/admin/api/submissions/:id/summary` HTML) or **Download PDF** (`/admin/api/submissions/:id/pdf`, generated by the host PDF renderer). Both record audit metadata (`submissions.summary` / `submissions.pdf` with `templateApplied`). The same helpers are available to custom host integrations via `buildCrownPdfSummary`, `buildSubmissionSummaryHtml` and `getPdfSummaryTemplate`.

## 8. Localisation, RTL and time zones

- `form.i18n` configures locale, time zone, date/time formats and messages; `form.translations` holds translation packs. `applyFormLocale`, `availableLocales`, `resolveLocale` and `localeDirection` resolve language and direction; engine labels/messages/options/submission text are translated.
- Renderers accept `engineOptions.locale` / `engineOptions.timeZone`; authoritative sessions apply the same locale resolution. Theme `text.lang` / `direction` and document title templates are resolved alongside the theme.
- IANA time-zone helpers and Crown Expression functions handle DST; date/time format hints are shown in the renderer.
- The UI is RTL-aware; verify your specific language pack visually and with axe when adding translations.

## 9. Verification and boundaries

- Confirmation templates, defaults and the white-label option are covered by `packages/core/test/confirmation-page.test.ts`, `packages/core/test/theme.test.ts`, `packages/host/test/themes.test.ts` and `packages/renderer/test/confirmation-white-label.test.tsx`.
- Presentation fields, summary templates and PII/PDF endpoints are covered by `packages/renderer/test/presentation-fields.test.tsx`, `packages/core/test/documents-templates.test.ts` and `packages/host/test/pdf-summary-template.test.ts`.
- Manual WCAG 2.2 AA sign-off and Linux CI visual baselines remain human/CI tasks (see [05 - Access, security and deployment](05-access-security-and-deployment.md#8-accessibility-and-quality-gates)).
