# Public AchieveForms compatibility corpus

This directory contains **17 complete public AchieveForms definition trees** retrieved on **22 December 2026** for compatibility testing:

- **64 referenced subforms** (81 form models when root forms and referenced subforms are counted separately)
- **148 sections**
- **2,385 fields**
- **19 distinct field types**
- **1,033 conditional expressions** across display, mandatory, read-only, validation and section rules

Each `forms/<id>.tree.json` file has the shape:

```json
{
  "root": { "formName": "...", "props": {}, "sections": [] },
  "subforms": { "AF-Form-...": { "formName": "...", "props": {}, "sections": [] } }
}
```

`manifest.json` records the source URL, retrieval time, SHA-256 of the checked-in file, byte size, section/field counts and field-type census for every form. `sources.json` is the editable input list used by `scripts/refresh-corpus.mjs`.

## Neutral and vendor corpus

The same directory also holds the multi-vendor corpus used by the neutral platform layer (see [`vendor/README.md`](vendor/README.md)):

- **2 real GOSS iCM XML exports** from `west-berkshire-council/goss-icm-forms` (`master` and `icm_v10`), with public GOSS form structure, guidance, choices, validation and JavaScript show/hide handlers.
- **1 generated Jadu XFP package** from `rf00132/JaduAutomatedFormBuilder` (no public real-world Jadu exports were found on GitHub), generated from a committed sample request.
- **`neutral/`** contains the generated `crownforms/neutral v1` snapshots for all 20 forms (17 AchieveForms, 2 GOSS, 1 Jadu) and `neutral/manifest.json` with field/formula counts, issues and SHA-256 hashes. Regenerate with `pnpm neutral:build`; mapping details and limitations are in [`../docs/neutral.md`](../docs/neutral.md).

Vendor fixtures are kept in their original formats; convert on load with `convertToNeutral` from `@crownforms/core`.

## Forms

| Corpus ID | Form | Source host | Referenced subforms | Fields |
| --- | --- | --- | ---: | ---: |
| `form-001` | Submit a new Highways request | forms.nottinghamshire.gov.uk | 16 | 573 |
| `form-002` | Enquire about special educational needs travel assistance | forms.nottinghamshire.gov.uk | 12 | 362 |
| `form-003` | Your bin collection | my.cheshirewestandchester.gov.uk | 2 | 41 |
| `form-004` | Request a new or replacement bin | my.cheshirewestandchester.gov.uk | 2 | 167 |
| `form-005` | Apply for free school meals | my.cheshirewestandchester.gov.uk | 3 | 69 |
| `form-006` | Housing disrepair enquiry | my.cheshirewestandchester.gov.uk | 2 | 41 |
| `form-007` | CLAS Application form | my.cheshirewestandchester.gov.uk | 4 | 97 |
| `form-008` | CLAS application for letting agents | my.cheshirewestandchester.gov.uk | 2 | 36 |
| `form-009` | Membership renewal form | my.cheshirewestandchester.gov.uk | 5 | 59 |
| `form-010` | Report fly tipping, litter, overgrown grass, dog fouling and abandoned vehicles | qwest-self.achieveservice.com | 3 | 107 |
| `form-011` | Housing disrepair enquiry | my.cheshirewestandchester.gov.uk | 2 | 41 |
| `form-015` | One You Kent | kentcc-self.achieveservice.com | 1 | 80 |
| `form-016` | Accessibility statement for Achieve forms | form.education.gov.uk | 0 | 1 |
| `form-017` | Events - full application form | my.portsmouth.gov.uk | 2 | 333 |
| `form-019` | Change into Action - Funding application | myaccount.coventry.gov.uk | 1 | 42 |
| `form-020` | Service request | customer.nuneatonandbedworth.gov.uk | 2 | 86 |
| `form-021` | Apply for an In Year Admission | kentcc-dash.achieveservice.com | 5 | 250 |

The full source URL for each form is in `manifest.json` and `sources.json`.

## How the snapshots were retrieved

Only public **GET** requests were made. No form was filled in, submitted, or modified on its host.

1. The public AchieveForms host page was fetched and `FS.FormDefinition` was read from the page. If the first request returned a login/consent interstitial, the documented `noLoginPrompt=1` or `mode=fill` query variant was tried.
2. The page's session metadata was used to call the host's `/api/get-document/json` endpoint for the published `definition.json` URI. The API returns base64-encoded JSON.
3. Every subform field's `formId` was resolved recursively from the same host using the `sandbox://<AF-Form id>` document URI. The page form's `props.id` is not reused as the root model key; its application id remains in the document.
4. The root form and all resolved subforms were written to `forms/<id>.tree.json`. No session ids, cookies or API responses were saved.

Some forms (for example `form-001`, `form-015` and `form-021`) have entry sections guarded by query-string values or flags that are not present in the public page URL alone. They are still valid definitions and are tested for parsing, subform resolution and engine behaviour; their initial entry visibility depends on the query parameters supplied by the embedding service.

## Refresh

The published forms are owned by their originating organisations and can change or disappear. To refresh the snapshots (requires network access):

```sh
pnpm --filter @crownforms/core build
pnpm corpus:refresh
# or refresh one form:
node scripts/refresh-corpus.mjs --slug form-006
```

A failed fetch keeps the previous snapshot and reports the failure. The manifest is regenerated afterwards. Review diffs before committing refreshed snapshots, and run `pnpm test:corpus` and `pnpm matrix`.

## Provenance and licensing

These definitions were publicly published by the named government organisations for use by the public. They are included here as **test fixtures with attribution** so compatibility results are reproducible. They are **not** covered by any licence that may apply to the CrownForms codebase, and the repository's own licensing position does not grant rights in these third-party definitions. If a source organisation asks for a fixture to be removed, delete its `forms/<id>.tree.json`, remove its entry from `sources.json`, and regenerate the manifest and matrix.

Known diagnostic baseline at snapshot time: 12 malformed vendor default-value expressions (for example stray closing parentheses or a stray `days`/`workdays` suffix) are reported as non-fatal diagnostics and degrade to literal text. All 1,033 conditional expressions compile.
