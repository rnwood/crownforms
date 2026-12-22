# Sample library

This directory holds the real public form definitions and converted examples used for compatibility testing.

## Public Service Designer forms

`forms/` contains **17 complete public Service Designer definition trees** retrieved on **22 December 2026**:

- **64 referenced subforms** (81 form models when root forms and referenced subforms are counted separately)
- **148 sections**, **2,385 fields**, **19 distinct field types** and **1,033 conditional expressions**

Each `forms/<id>.tree.json` file has the shape `{ "root": {…}, "subforms": { "AF-Form-…": {…} } }`. `manifest.json` records source URLs, retrieval times, SHA-256 hashes, counts and the field-type census; `sources.json` is the input list for `scripts/refresh-corpus.mjs`.

### How these forms were retrieved

Only public **GET** requests were made; no form was submitted or changed on its host. The host page's `FS.FormDefinition` was read, then its `/api/get-document/json` endpoint was called for the published `definition.json` URI (base64 JSON). Subforms referenced by `sandbox://<AF-Form id>` were resolved recursively. No session ids, cookies or API responses are saved.

Some forms (for example `form-001`, `form-015` and `form-021`) have entry sections guarded by query-string values or flags not present in the public page URL alone. They are valid definitions and are tested for parsing, subform resolution and engine behaviour; their initial visibility depends on parameters supplied by the embedding service.

### Refreshing

Forms are owned by their originating organisations and can change or disappear. With network access:

```sh
pnpm --filter @crownforms/core build
pnpm corpus:refresh
# or one form:
node scripts/refresh-corpus.mjs --slug form-006
```

A failed fetch keeps the previous file and reports the failure. Review diffs, then run `pnpm test:corpus` and `pnpm matrix`.

## Definitions from other platforms

The directory also holds definitions from other platforms (details and provenance in [`vendor/README.md`](vendor/README.md)):

- **2 real GOSS iCM XML exports** from `west-berkshire-council/goss-icm-forms`;
- **4 Jadu packages**: 3 real exports from [Jadu Library](https://github.com/jadu/Library) (CC BY-SA 4.0) plus 1 generated builder package;
- **5 Power Pages forms**: 3 real starter-portal ALM forms (MIT) plus 2 authored metadata/entity-schema examples.

### Converted examples

`converted/` contains generated common-format JSON for all **28 forms** (17 Service Designer, 2 GOSS, 4 Jadu, 5 Power Pages) and `converted/manifest.json` with field/formula/flow/action counts, warnings and SHA-256 hashes. Totals: 109 sections, 3,146 fields, 1,156 Crown Expression formulas, 140 flow stages, 72 actions, 77 conversion warnings, 0 formula compilation errors. Regenerate with `pnpm form:build`. Mapping details and limitations are in [`../docs/form-format.md`](../docs/form-format.md) and [`../docs/compatibility.md`](../docs/compatibility.md).

Source definitions are kept in their original formats; convert on load with `convertToForm` / `convertAllToForm` from `@crownforms/core`.

## Service Designer forms

| Sample ID | Form | Source host | Referenced subforms | Fields |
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

## Provenance and licensing

The Service Designer definitions were publicly published by the named organisations for public use. They are included as test inputs with attribution so compatibility results are reproducible. They are **not** covered by any licence that may apply to the CrownForms codebase, and the repository's licensing position does not grant rights in third-party definitions. If a source organisation asks for a form to be removed, delete its `forms/<id>.tree.json`, remove its entry from `sources.json`, and regenerate the manifest and matrix.

Diagnostic baseline at capture: 12 malformed vendor default-value expressions (stray parentheses or a stray `days`/`workdays` suffix) are reported as non-fatal diagnostics and degrade to literal text. All 1,033 conditional expressions compile.
